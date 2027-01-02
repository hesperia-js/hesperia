import {
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  statSync,
  watch,
  writeSync,
  type FSWatcher,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import {
  createHost,
  createTargetedHost,
  type ApplicationHost,
  type BrowserStaticBinding,
  type CapturedBuild,
  type HostingAssetRecord,
  type HostingPublicFileRecord,
  type HostingRecordV1,
  type HostingRecordV2,
  type HostSelection,
  type TargetedCapturedBuild,
  type TargetedStaticCapturedBuildV1,
  type TargetedHostResource,
} from "@hesperia/hosting";
import { readResolvedGeneratedAssets, DEVELOPMENT_UPDATE_PROTOCOL_VERSION } from "hesperia/runtime";
import {
  DEVELOPMENT_CONTROL_ACK_MAX_BYTES,
  DEVELOPMENT_CONTROL_POST_MAX_BYTES,
  decodeDevelopmentControlObservationBytes,
} from "hesperia/internal/compiler-runtime";
import type {
  DevelopmentControlAckV6,
  DevelopmentControlObservationV6,
} from "hesperia/internal/compiler-runtime";
import type {
  CompiledRootPolicyEvidence,
  DevPublicationId,
  DevelopmentOfferV5,
  DevelopmentRootInitialization,
  ResolvedGeneratedAssets,
} from "hesperia/runtime";
import type { StaticProjectPolicyEvidence } from "@hesperia/compiler/tooling";
import {
  createDevelopmentSsrHost,
  createNativeLoadHolder,
  AmbiguousGeneratedDestinationError,
  BROWSER_STATIC_ROUTING_ASSET,
  BROWSER_MODULE_PRELOADS_ASSET,
  createRetainedManagedHost,
  readBrowserStaticRouting,
  relativeGeneratedRequestPath,
  createHostForManagedBrowserDevelopment,
  readManagedBrowserDevelopmentArtifacts,
  readCompletedBuildDirectory,
  resolveCapturedDeployment,
  resolveCapturedProductionTarget,
  snapshotHostSelection,
  type DevelopmentSsrHost,
  type ManagedBrowserDevelopmentHostArtifacts,
  type ManagedHostingDevelopmentOutputObservationV1,
} from "@hesperia/hosting/internal";
import { compareManagedDevelopmentOutputs } from "@hesperia/compiler/tooling";
import type {
  IssueCompiledUpdateFactsResult,
  ManagedDevelopmentOutputObservation,
} from "@hesperia/compiler/tooling";
import {
  developmentUpdateCapture,
  developmentUpdateProvenance,
  developmentBuildSourceCapture,
  prepareBuildLocal,
  prepareDevelopmentProjectLocal,
  readDevelopmentBrowserPreparation,
  snapshotDevelopmentStaticProjectPolicy,
  finalizeLocalManagedDevelopmentBrowserBuild,
  developmentSsrDeploymentFromInputCut,
  issueDevelopmentSsrSelection,
  ProjectError,
  type BrowserBuild,
  type DevelopmentBuild,
  type DevelopmentBuildSourceCaptureV2,
  type ProjectManagedBrowserPreparationV1,
  type ManagedDevelopmentBrowserFinalizationV1,
  type PreparedBuild,
  type DevelopmentSsrBuildResultV1,
  type DevelopmentSsrPreparedFrameV1,
} from "./project.ts";
import { isMissingFile, sourceKey } from "./utils.ts";
import { capturePublicFiles } from "./public-files.ts";
import {
  assertRetainedBrowserAssetDestination,
  readRetainedManagedHistory,
} from "./targeted-publication.ts";
import { prepareWorkerdPackage } from "./workerd-package.ts";
import { startWorkerdPreview } from "./workerd-preview.ts";
import type { PluginWatch } from "./plugins.ts";

const LEGACY_DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION = 5 as const;
const LOCAL_MANAGED_BROWSER_FINALIZATION_DEADLINE_MS = 60_000;

type CheckedStaticProjectPolicy = Extract<
  StaticProjectPolicyEvidence,
  { readonly kind: "checked" }
>;
type WorkerUpdateReader =
  typeof import("./project-worker-client.ts").developmentWorkerUpdateCapture;
type WorkerUpdateProvenance = NonNullable<ReturnType<WorkerUpdateReader>>;
type DevelopmentDefinitionsAssociationV1 =
  import("./project-worker-client.ts").DevelopmentDefinitionsAssociationV1;
type DevelopmentSsrSelection = Awaited<
  ReturnType<typeof issueDevelopmentSsrSelection>
>["selection"];
type DevelopmentSsrWorkerLease =
  import("./project-worker-client.ts").DevelopmentProjectWorkerLeaseV1;
type DevelopmentBrowserPreparedInput =
  import("./project-worker-client.ts").DevelopmentBrowserPreparedInputV1;
type DevelopmentBrowserPreparedOutput =
  import("./project-worker-client.ts").DevelopmentBrowserPreparedOutputV1;
type DevelopmentBrowserWorkerFinalization =
  import("./project-worker-client.ts").DevelopmentBrowserWorkerFinalizationV1;
type DevelopmentBrowserWorkerFinalizedResult =
  import("./project-worker-client.ts").DevelopmentBrowserWorkerFinalizedResultV1;

interface ManagedBrowserLocalBudget {
  readonly signal: AbortSignal;
  close(): void;
}

function createManagedBrowserLocalBudget(parentSignal?: AbortSignal): ManagedBrowserLocalBudget {
  const controller = new AbortController();
  let closed = false;
  const onAbort = (): void => {
    controller.abort(
      parentSignal?.reason ?? new Error("Local managed browser preparation was cancelled"),
    );
  };
  const timer = setTimeout(
    () =>
      controller.abort(
        new ProjectError("Local managed browser finalization exceeded its selected deadline"),
      ),
    LOCAL_MANAGED_BROWSER_FINALIZATION_DEADLINE_MS,
  );

  if (parentSignal) {
    if (parentSignal.aborted) onAbort();
    else parentSignal.addEventListener("abort", onAbort, { once: true });
  }

  return Object.freeze({
    signal: controller.signal,
    close(): void {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onAbort);
    },
  });
}

interface DevelopmentSsrWatchOwnerResult {
  readonly changed: boolean;
  readonly failures: readonly unknown[];
}

interface DevelopmentSsrWatchOwner {
  readonly watches: readonly PluginWatch[];
  enroll(watch: PluginWatch): Promise<void>;
  setOnChange(onChange: () => void): void;
  inspect(): DevelopmentSsrWatchOwnerResult;
  close(): DevelopmentSsrWatchOwnerResult;
}

interface DevelopmentSsrAttemptLease {
  readonly watches: readonly PluginWatch[];
  acquireNativeLoadHolder(): ReturnType<typeof createNativeLoadHolder>;
  setOnChange(onChange: () => void): void;
  retain(watches: readonly PluginWatch[]): Promise<DevelopmentSsrWatchOwnerResult>;
  finish(mode: "handoff" | "cancel"): Promise<DevelopmentSsrWatchOwnerResult>;
}

const developmentSsrAttemptLeases = new WeakMap<object, DevelopmentSsrAttemptLease>();

function attachDevelopmentSsrAttemptLease(error: unknown, lease: DevelopmentSsrAttemptLease): void {
  if ((typeof error === "object" && error !== null) || typeof error === "function")
    developmentSsrAttemptLeases.set(error as object, lease);
}

function takeDevelopmentSsrAttemptLease(error: unknown): DevelopmentSsrAttemptLease | undefined {
  if (!((typeof error === "object" && error !== null) || typeof error === "function"))
    return undefined;

  const lease = developmentSsrAttemptLeases.get(error as object);

  developmentSsrAttemptLeases.delete(error as object);
  return lease;
}

type PreparedDevelopmentRevision =
  | {
      readonly kind: "browser";
      readonly build: BrowserBuild;
      readonly requestId: string;
      readonly workerUpdateReader?: WorkerUpdateReader;
      readonly managedBrowserFinalization?: DevelopmentBrowserWorkerFinalization;
      readonly managedBrowserReceipt?: ManagedBrowserMainReceipt;
      readonly managedBrowserUnprovedReceipt?: ManagedBrowserMainReceipt;
      readonly lease: DevelopmentSsrAttemptLease;
    }
  | {
      readonly kind: "server";
      readonly build: DevelopmentSsrBuildResultV1;
      readonly selection: DevelopmentSsrSelection;
      readonly lease: DevelopmentSsrAttemptLease;
    };

interface ManagedBrowserHostStage {
  readonly build: BrowserBuild;
  readonly requestId: string;
  readonly input?: DevelopmentBrowserPreparedInput;
  readonly hostArtifactsBundle: ManagedBrowserDevelopmentHostArtifacts;
  readonly host: ApplicationHost;
  readonly hostingObservation: ManagedHostingDevelopmentOutputObservationV1;
  readonly generatedAssets: ResolvedGeneratedAssets;
  readonly deploymentBase: string;
  readonly entryUrl: string;
  readonly finalizationData: Readonly<Record<string, unknown>>;
}

interface ManagedBrowserMainReceipt {
  readonly kind: "worker" | "local";
  readonly build: BrowserBuild;
  readonly requestId: string;
  readonly assetAttemptId: string;
  readonly host: ApplicationHost;
  readonly workerFinalization?: DevelopmentBrowserWorkerFinalization;
  readonly localFinalization?: ManagedDevelopmentBrowserFinalizationV1;
  readonly localBudget?: ManagedBrowserLocalBudget;
  readonly workerResult?: DevelopmentBrowserWorkerFinalizedResult;
  readonly hostingObservation: ManagedHostingDevelopmentOutputObservationV1;
  readonly legacyResult: IssueCompiledUpdateFactsResult;
  readonly workerObservation?: ManagedDevelopmentOutputObservation;
  readonly nativeImportSites?: readonly ManagedRuntimeNativeImportSite[];
}

interface ManagedBrowserBuildSelection {
  readonly build: BrowserBuild;
  readonly managedBrowserUnprovedReceipt?: ManagedBrowserMainReceipt;
}

interface ManagedBrowserAttemptServing {
  readonly assetAttemptId: string;
  readonly receipt: ManagedBrowserMainReceipt;
  readonly host: ApplicationHost;
  readonly resourcesByHref: ReadonlyMap<
    string,
    ManagedDevelopmentOutputObservation["resources"][number]
  >;
  readonly roots: Set<string>;
  current: boolean;
}

interface ManagedRuntimeNativeImportSite {
  readonly siteId: string;
  readonly href: string;
  readonly assetAttemptId: string;
}

type ManagedCompatibleDevelopmentInitialization = Omit<
  Extract<DevelopmentRootInitialization, { readonly kind: "compatible" }>,
  "capabilities"
>;
type ManagedPendingDevelopmentOffer = Extract<
  DevelopmentOfferV5,
  { readonly kind: "candidate" | "reload-only" }
>;
type ManagedPendingDevelopmentRevoke = Omit<
  Extract<DevelopmentOfferV5, { readonly kind: "revoke" }>,
  "protocolVersion" | "root" | "connection"
>;

type ManagedDevelopmentStylePlan = NonNullable<DevelopmentCapture["styleRevision"]>["plan"];

interface ManagedDevelopmentOfferState {
  readonly offer: string;
  readonly base: DevPublicationId;
  readonly candidate: DevPublicationId;
  readonly assetAttemptId: string;
  readonly nativeImportSites?: readonly ManagedRuntimeNativeImportSite[];
  readonly stylePlan?: ManagedDevelopmentStylePlan;
  outcome?: "installed" | "will-not-install";
  installedPublication?: DevPublicationId;
}

interface ManagedDevelopmentDocumentRoot {
  readonly root: string;
  readonly assetRoot: string;
  initialization?: ManagedCompatibleDevelopmentInitialization;
  readonly initialAssetAttemptId: string;
  readonly initialPublication: DevPublicationId;
  readonly offers: Map<string, ManagedDevelopmentOfferState>;
  readonly attempts: Set<string>;
  readonly attemptPublications: Map<string, DevPublicationId>;
  acceptedAttemptId: string;
  readonly imports: Map<
    number,
    {
      readonly assetAttemptId: string;
      readonly siteId: string;
      settled: boolean;
    }
  >;
  readonly owners: Map<
    number,
    {
      readonly ownerKind: "owner" | "compatible-controller";
      readonly memberships: Map<
        string,
        {
          disposition?: "not-started" | "pending" | "settled" | "incomplete";
          retired: boolean;
        }
      >;
    }
  >;
  readonly controlTail: { current: Promise<void> };
  acceptedPublication: DevPublicationId;
  serverPublication: DevPublicationId;
  connection?: string;
  eventController?: ReadableStreamDefaultController<Uint8Array>;
  registered: boolean;
  ended: boolean;
  lastSequence: number;
  lastObservationBytes?: Uint8Array;
  pendingOffer?: ManagedPendingDevelopmentOffer;
  pendingRevoke?: ManagedPendingDevelopmentRevoke;
  nextFence: number;
}

const managedBrowserHostStages = new WeakMap<object, ManagedBrowserHostStage>();
const managedBrowserMainReceipts = new WeakMap<object, ManagedBrowserMainReceipt>();
const managedBrowserUnprovedFallbackReceipts = new WeakMap<object, ManagedBrowserMainReceipt>();

function isDevelopmentSsrBuildResult(
  value: PreparedBuild | DevelopmentSsrBuildResultV1,
): value is DevelopmentSsrBuildResultV1 {
  return "kind" in value && value.kind === "development-ssr-build-v1";
}

function isDevelopmentBuild(build: BrowserBuild | PreparedBuild): build is DevelopmentBuild {
  return (
    build.hosting.mode === "development" &&
    (!("buildKind" in build) || build.buildKind === undefined) &&
    (!("control" in build) || build.control === undefined)
  );
}

async function readBoundedDevelopmentControlBody(
  request: Request,
  maximumBytes: number,
): Promise<Uint8Array | undefined> {
  const body = request.body;

  if (!body) return new Uint8Array();

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const result = await reader.read();

      if (result.done) break;
      if (!(result.value instanceof Uint8Array)) return undefined;

      total += result.value.byteLength;

      if (total > maximumBytes) {
        try {
          await reader.cancel();
        } catch {
          // The request body may already have been cancelled by the peer.
        }

        return undefined;
      }

      if (result.value.byteLength > 0) chunks.push(result.value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // A failed body stream is rejected by its caller without acknowledging it.
    }
  }

  const bytes = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

function managedBrowserAssetUrl(
  artifactPath: string,
  generatedAssets: ResolvedGeneratedAssets,
  deploymentBase: string,
): string | undefined {
  if (
    !artifactPath.startsWith("/assets/") ||
    artifactPath.endsWith("/") ||
    artifactPath.includes("?") ||
    artifactPath.includes("#") ||
    artifactPath.includes("\\") ||
    hasAsciiControlCharacter(artifactPath)
  )
    return undefined;

  try {
    const logical = new URL(artifactPath, "https://hesperia.invalid");

    if (logical.pathname !== artifactPath) return undefined;

    const deployment = new URL(deploymentBase);
    const root =
      generatedAssets.root.kind === "path"
        ? new URL(generatedAssets.root.pathname, deployment.origin)
        : new URL(generatedAssets.root.href);
    const resolved = new URL(artifactPath.slice(1), root);

    if (!resolved.href.startsWith(root.href) || resolved.search || resolved.hash) return undefined;

    return resolved.href;
  } catch {
    return undefined;
  }
}

function hasAsciiControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);

    if (code <= 0x1f || code === 0x7f) return true;
  }

  return false;
}

function managedRuntimeNativeImportSites(
  observation: ManagedDevelopmentOutputObservation | undefined,
): readonly ManagedRuntimeNativeImportSite[] | undefined {
  if (
    !observation ||
    observation.kind !== "managed-worker-development-output" ||
    observation.version !== 1 ||
    observation.complete !== true ||
    observation.unprovedReasons.length !== 0 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      observation.assetAttemptId,
    )
  )
    return undefined;

  const rowsByEmission = new Map<
    number,
    ManagedDevelopmentOutputObservation["sourceRows"][number][]
  >();

  for (const row of observation.sourceRows) {
    if (row.emissionIndex === undefined) continue;
    const rows = rowsByEmission.get(row.emissionIndex) ?? [];

    rows.push(row);
    rowsByEmission.set(row.emissionIndex, rows);
  }

  const emittedSiteIds = new Set<string>();

  for (let emissionIndex = 0; emissionIndex < observation.emissions.length; emissionIndex++) {
    const emission = observation.emissions[emissionIndex]!;
    const shape = emission.nativeUseShape;

    if (!shape) continue;
    if (!shape.complete || shape.unprovedReasons.length !== 0) return undefined;
    if (shape.nativeSites.length === 0) continue;

    const producerRows = rowsByEmission.get(emissionIndex) ?? [];

    if (
      producerRows.length !== 1 ||
      producerRows[0]!.producerKind !== "compiler-emission" ||
      producerRows[0]!.filename !== emission.filename
    )
      return undefined;

    const producerRow = producerRows[0]!;

    for (const nativeSite of shape.nativeSites) {
      if (
        !/^[0-9a-f]{64}$/u.test(nativeSite.siteId) ||
        nativeSite.assetAttemptId !== observation.assetAttemptId ||
        emittedSiteIds.has(nativeSite.siteId)
      )
        return undefined;

      const matchingSites = producerRow.sites.filter(
        (site) =>
          site.nativeSiteId === nativeSite.siteId &&
          site.decodedValue === nativeSite.specifier &&
          site.nativeImportSpan?.start === nativeSite.sourceSpan.start &&
          site.nativeImportSpan?.end === nativeSite.sourceSpan.end,
      );

      if (matchingSites.length !== 1) return undefined;
      emittedSiteIds.add(nativeSite.siteId);
    }
  }

  const result: ManagedRuntimeNativeImportSite[] = [];
  const seenSiteIds = new Set<string>();

  for (const row of observation.sourceRows) {
    for (const site of row.sites) {
      if (site.role === "native-site-id") continue;
      if (site.nativeSiteId === undefined) continue;

      if (
        !/^[0-9a-f]{64}$/u.test(site.nativeSiteId) ||
        seenSiteIds.has(site.nativeSiteId) ||
        !Number.isSafeInteger(site.resourceIndex) ||
        site.resourceIndex < 0
      )
        return undefined;

      const resource = observation.resources[site.resourceIndex];

      if (
        !resource ||
        resource.resourceOriginKey !== site.resourceOriginKey ||
        !resource.url ||
        resource.assetAttemptId !== observation.assetAttemptId
      )
        return undefined;

      if (row.producerKind === "compiler-emission" && !emittedSiteIds.has(site.nativeSiteId))
        return undefined;

      seenSiteIds.add(site.nativeSiteId);
      result.push(
        Object.freeze({
          siteId: site.nativeSiteId,
          href: resource.url,
          assetAttemptId: resource.assetAttemptId,
        }),
      );
    }
  }

  if (
    emittedSiteIds.size !== result.filter((site) => emittedSiteIds.has(site.siteId)).length ||
    result.some((site) => site.assetAttemptId !== observation.assetAttemptId) ||
    !observation.definitionsImportSiteId ||
    !seenSiteIds.has(observation.definitionsImportSiteId)
  )
    return undefined;

  return Object.freeze(result);
}

async function sameDevelopmentBuildSourceCapture(
  left: DevelopmentBuildSourceCaptureV2 | undefined,
  right: DevelopmentBuildSourceCaptureV2 | undefined,
): Promise<boolean> {
  if (!left || !right) return false;

  const leftData = snapshotDevelopmentData({
    version: left.version,
    configuration: left.configuration,
    pluginCaptureDigest: left.pluginCaptureDigest,
    pluginCaptureUses: left.pluginCaptureUses,
    originalInputWitness: left.originalInputWitness,
  });
  const rightData = snapshotDevelopmentData({
    version: right.version,
    configuration: right.configuration,
    pluginCaptureDigest: right.pluginCaptureDigest,
    pluginCaptureUses: right.pluginCaptureUses,
    originalInputWitness: right.originalInputWitness,
  });

  if (
    !leftData ||
    !rightData ||
    !sameDevelopmentDataValues(leftData, rightData) ||
    left.pluginFiles.length !== right.pluginFiles.length
  )
    return false;

  for (let index = 0; index < left.pluginFiles.length; index++) {
    const before = left.pluginFiles[index]!;
    const after = right.pluginFiles[index]!;

    if (
      before.filename !== after.filename ||
      before.digest !== after.digest ||
      before.blob.size !== after.blob.size
    )
      return false;

    const [beforeBytes, afterBytes] = await Promise.all([
      before.blob.arrayBuffer(),
      after.blob.arrayBuffer(),
    ]);
    const leftBytes = new Uint8Array(beforeBytes);
    const rightBytes = new Uint8Array(afterBytes);

    if (
      leftBytes.byteLength !== rightBytes.byteLength ||
      !leftBytes.every((byte, byteIndex) => byte === rightBytes[byteIndex])
    )
      return false;
  }

  return true;
}

// Only the owned Golden child runs this development entry against this fixture.
interface GoldenStartupTrace {
  count: number;
  boundaries: number;
  retirements: number;
  startedAt: number;
  admitted: boolean;
  isClosing?: () => boolean;
}

function goldenStartupTrace(root: string): GoldenStartupTrace | undefined {
  if (
    !root.endsWith(`${sep}golden${sep}fixtures${sep}optional-styling`) ||
    process.env.HESPERIA_GOLDEN_OWNER_PIPE !== "1"
  )
    return undefined;

  const enabled =
    process.env.HESPERIA_GOLDEN_STARTUP_TRACE === "1" ||
    (process.env.HESPERIA_GOLDEN_STARTUP_TRACE === undefined &&
      process.env.GITHUB_ACTIONS === "true" &&
      Boolean(process.env.GOLDEN_PROJECT));

  if (!enabled) return undefined;

  const golden = dirname(dirname(root));

  if (
    process.argv[1] !== join(golden, "optional-styling-development.ts") ||
    import.meta.dir !== join(dirname(golden), "packages", "tooling", "dist", "development")
  )
    return undefined;

  return { count: 0, boundaries: 0, retirements: 0, startedAt: performance.now(), admitted: false };
}

function traceGoldenWorker(
  startup: GoldenStartupTrace | undefined,
  attempt: number,
  phase: string,
  detail?: Readonly<Record<string, unknown>>,
  lane: "startup" | "boundary" | "retirement" = "startup",
): void {
  if (!startup || (startup.admitted && lane !== "retirement")) return;

  if (lane === "startup" && startup.count - startup.boundaries - startup.retirements >= 4) return;
  if (lane === "boundary" && startup.boundaries >= 2) return;
  // Keep two retirement records available for listener close.
  if (lane === "retirement" && startup.retirements >= (detail?.closing === true ? 4 : 2)) return;

  try {
    if (lane === "boundary") startup.boundaries++;
    if (lane === "retirement") startup.retirements++;
    const record = {
      pid: process.pid,
      sequence: ++startup.count,
      elapsedMs: Math.round(performance.now() - startup.startedAt),
      attempt,
      phase,
      ...detail,
    };

    writeSync(2, "[hesperia-golden-development-worker] " + JSON.stringify(record) + "\n");
  } catch {
    // An unavailable diagnostic sink must not alter worker ownership or cleanup.
  }
}

async function prepareDevelopmentRevision(
  root: string,
  signal?: AbortSignal,
  onWatchChange: () => void = () => undefined,
  usedAssetAttemptIds?: Set<string>,
  prepareManagedBrowser?: (
    input: DevelopmentBrowserPreparedInput,
    signal?: AbortSignal,
  ) => Promise<DevelopmentBrowserPreparedOutput>,
  joinManagedBrowserPreparation?: (requestId: string) => Promise<unknown[]>,
  startup?: GoldenStartupTrace,
): Promise<PreparedDevelopmentRevision> {
  const requestId = randomUUID();

  if (usedAssetAttemptIds) {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(requestId) ||
      usedAssetAttemptIds.has(requestId)
    )
      throw new TypeError("Development asset attempt identity was invalid or already used");

    usedAssetAttemptIds.add(requestId);
  }

  const watchOwner = createDevelopmentSsrWatchOwner(onWatchChange);

  let workerLease: DevelopmentSsrWorkerLease | undefined;
  let workerFinished = false;
  const finishWorker = async (mode: "handoff" | "cancel"): Promise<void> => {
    const failures: unknown[] = [];

    if (workerLease && !workerFinished) {
      workerFinished = true;

      try {
        await workerLease.finish(mode);
      } catch (error) {
        failures.push(error);
      }
    }

    if (joinManagedBrowserPreparation)
      failures.push(...(await joinManagedBrowserPreparation(requestId)));

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(
        failures,
        "Development worker retirement and Host preparation join failed",
      );
  };
  let nativeLoadHolder: ReturnType<typeof createNativeLoadHolder> | undefined;
  let nativeLoadHolderRelease: Promise<void> | undefined;
  let nativeLoadHolderTransferred = false;
  let nativeLoadHolderCancelled = false;
  let removeNativeLoadAbort: (() => void) | undefined;
  let finishedMode: "handoff" | "cancel" | undefined;
  let finishPromise: Promise<DevelopmentSsrWatchOwnerResult> | undefined;
  const releaseNativeLoadHolder = (): Promise<void> => {
    if (!nativeLoadHolder || nativeLoadHolderTransferred) return Promise.resolve();
    if (nativeLoadHolderRelease) return nativeLoadHolderRelease;

    const holder = nativeLoadHolder;
    let resolveRelease!: () => void;
    let rejectRelease!: (error: unknown) => void;

    nativeLoadHolderRelease = new Promise<void>((resolve, reject) => {
      resolveRelease = resolve;
      rejectRelease = reject;
    });

    const failures: unknown[] = [];

    try {
      holder.beginClose();
    } catch (error) {
      failures.push(error);
    }

    void (async () => {
      try {
        try {
          await holder.release();
        } catch (error) {
          failures.push(error);
        }

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(failures, "Development SSR native load retirement failed");

        resolveRelease();
      } catch (error) {
        rejectRelease(error);
      }
    })();

    return nativeLoadHolderRelease;
  };
  const onNativeLoadAbort = (): void => {
    nativeLoadHolderCancelled = true;
    let release: Promise<void>;

    try {
      release = releaseNativeLoadHolder();
    } catch {
      return;
    }

    void (async () => {
      try {
        await release;
      } catch {
        // The attempt's terminal cleanup joins this exact cached release promise.
      }
    })();
  };
  const lease: DevelopmentSsrAttemptLease = {
    get watches() {
      return watchOwner.watches;
    },
    acquireNativeLoadHolder() {
      if (finishedMode) {
        const error = new Error("Development SSR attempt finished before native host loading");

        error.name = "AbortError";
        throw error;
      }

      if (nativeLoadHolderCancelled || signal?.aborted) {
        nativeLoadHolderCancelled = true;
        const error = new Error("Development SSR attempt was aborted before native host loading");

        error.name = "AbortError";
        throw error;
      }

      if (!nativeLoadHolder) {
        nativeLoadHolder = createNativeLoadHolder();

        if (signal) {
          signal.addEventListener("abort", onNativeLoadAbort, { once: true });
          removeNativeLoadAbort = () => signal.removeEventListener("abort", onNativeLoadAbort);

          if (signal.aborted) onNativeLoadAbort();
        }
      }

      return nativeLoadHolder;
    },
    setOnChange(onChange) {
      watchOwner.setOnChange(onChange);
    },
    async retain(watches) {
      const failures: unknown[] = [];

      for (const item of watches) {
        try {
          await watchOwner.enroll(item);
        } catch {
          // The watch owner retains the original enrollment failure.
        }
      }

      try {
        await finishWorker("handoff");
      } catch (error) {
        failures.push(error);
      }

      const result = watchOwner.inspect();

      failures.unshift(...result.failures);

      return Object.freeze({ changed: result.changed, failures: Object.freeze(failures) });
    },
    finish(mode) {
      if (finishPromise) return finishPromise;

      let resolveFinish!: (result: DevelopmentSsrWatchOwnerResult) => void;
      let rejectFinish!: (error: unknown) => void;

      finishPromise = new Promise<DevelopmentSsrWatchOwnerResult>((resolve, reject) => {
        resolveFinish = resolve;
        rejectFinish = reject;
      });

      finishedMode =
        mode === "cancel" || signal?.aborted || nativeLoadHolderCancelled ? "cancel" : "handoff";
      void (async () => {
        try {
          const failures: unknown[] = [];

          try {
            removeNativeLoadAbort?.();
          } catch (error) {
            failures.push(error);
          }

          removeNativeLoadAbort = undefined;

          if (finishedMode === "handoff") {
            nativeLoadHolderTransferred = true;
            nativeLoadHolder = undefined;
          }

          if (finishedMode === "cancel")
            try {
              await releaseNativeLoadHolder();
            } catch (error) {
              failures.push(error);
            }

          try {
            await finishWorker(finishedMode!);
          } catch (error) {
            failures.push(error);
          }

          const local = watchOwner.close();

          failures.push(...local.failures);

          resolveFinish(
            Object.freeze({
              changed: local.changed,
              failures: Object.freeze(failures),
            }),
          );
        } catch (error) {
          rejectFinish(error);
        }
      })();

      return finishPromise;
    },
  };
  const continueWithSelection = async (
    frame: DevelopmentSsrPreparedFrameV1,
    attempt: Parameters<typeof issueDevelopmentSsrSelection>[0]["attempt"],
  ) => {
    const deployment = developmentSsrDeploymentFromInputCut(frame.inputCut);

    return issueDevelopmentSsrSelection({ root, preparedFrame: frame, deployment, attempt });
  };

  if (existsSync(join(root, "hesperia.config.ts"))) {
    const worker = await import("./project-worker-client.ts");
    let result: Awaited<ReturnType<typeof worker.runDevelopmentProjectWorker>>;
    const attempt = startup ? (usedAssetAttemptIds?.size ?? 0) : 0;
    let prepared: DevelopmentBrowserPreparedInput | undefined;

    if (startup) traceGoldenWorker(startup, attempt, signal ? "watch" : "initial");

    try {
      result = await worker.runDevelopmentProjectWorker(
        root,
        requestId,
        continueWithSelection,
        signal,
        watchOwner.enroll,
        prepareManagedBrowser
          ? (input) => {
              if (startup && !startup.admitted) {
                prepared = input;
                const owned = input.requestId === requestId && input.signal !== undefined;

                traceGoldenWorker(startup, attempt, owned ? "browser-budget" : "unmatched");
              }

              return prepareManagedBrowser(input, signal);
            }
          : undefined,
        undefined,
        undefined,
        startup
          ? (event) => {
              const { phase, ...observation } = event;
              const closing = startup.isClosing?.() === true;

              if (event.phase === "worker-stop" || event.phase === "worker-joined") {
                if (
                  closing ||
                  event.phase === "worker-stop" ||
                  event.stop !== null ||
                  event.exitCode !== 0
                )
                  traceGoldenWorker(
                    startup,
                    attempt,
                    phase,
                    { ...observation, scheduler: signal ? "watch" : "initial", closing },
                    "retirement",
                  );
              } else if (!signal) {
                traceGoldenWorker(startup, attempt, phase, observation, "boundary");
              }
            }
          : undefined,
      );
    } catch (error) {
      workerLease = worker.takeDevelopmentProjectWorkerLease(error);
      attachDevelopmentSsrAttemptLease(error, lease);
      throw error;
    }

    let managedBrowserFinalization: DevelopmentBrowserWorkerFinalization | undefined;
    let managedBrowserReceipt: ManagedBrowserMainReceipt | undefined;

    if (result.kind === "browser-worker-finalized")
      managedBrowserFinalization = worker.developmentBrowserWorkerFinalization(result);

    try {
      const preparationFailures = joinManagedBrowserPreparation
        ? await joinManagedBrowserPreparation(requestId)
        : [];

      if (preparationFailures.length)
        throw new AggregateError(
          preparationFailures,
          "Managed browser Host preparation did not settle cleanly",
        );

      managedBrowserFinalization?.budget.signal.throwIfAborted();

      if (result.kind === "server") {
        workerLease = result.lease;
        return Object.freeze({ ...result, lease });
      }

      if (result.kind === "browser-worker-finalized") {
        const stage = managedBrowserHostStages.get(result.build);
        const hostingObservation = readManagedBrowserDevelopmentArtifacts(
          result.hostArtifactsBundle,
        );

        if (
          !managedBrowserFinalization ||
          managedBrowserFinalization.result !== result ||
          !stage ||
          stage.build !== result.build ||
          stage.requestId !== result.requestId ||
          stage.input !== worker.readDevelopmentWorkerBrowserPreparation(result.build) ||
          stage.input?.preparation !== result.preparation ||
          stage.hostArtifactsBundle !== result.hostArtifactsBundle ||
          !hostingObservation ||
          hostingObservation.hostArtifactsBundle !== result.hostArtifactsBundle ||
          hostingObservation.host !== stage.host ||
          hostingObservation.assetAttemptId !== result.preparation.assetAttemptId ||
          hostingObservation.startupAsset !== result.preparation.startupAsset
        )
          throw new ProjectError(
            "Managed browser result did not join its exact worker and Hosting observations",
          );

        const nativeImportSites = managedRuntimeNativeImportSites(result.managedOutputObservation);

        managedBrowserReceipt = Object.freeze({
          kind: "worker",
          build: result.build,
          requestId: result.requestId,
          assetAttemptId: result.preparation.assetAttemptId,
          workerFinalization: managedBrowserFinalization,
          workerResult: result,
          host: stage.host,
          hostingObservation,
          legacyResult: result.legacyResult,
          ...(result.managedOutputObservation
            ? { workerObservation: result.managedOutputObservation }
            : {}),
          ...(nativeImportSites ? { nativeImportSites } : {}),
        });
        managedBrowserMainReceipts.set(result.build, managedBrowserReceipt);
      } else if (
        prepareManagedBrowser &&
        worker.readDevelopmentWorkerBrowserPreparation(result.build) !== undefined
      ) {
        throw new ProjectError(
          "A managed browser build completed without its sealed finalization receipt",
        );
      }

      let selectedBuild = result.build;
      let managedBrowserUnprovedReceipt: ManagedBrowserMainReceipt | undefined;

      if (managedBrowserReceipt?.legacyResult.kind === "unproved") {
        if (!managedBrowserFinalization)
          throw new ProjectError(
            "An unproved managed browser result has no authenticated finalization budget",
          );

        const before = worker.developmentWorkerSourceCapture(result.build);

        if (!before)
          throw new ProjectError(
            "The unproved managed browser result lost its exact captured source inputs",
          );

        const budgetSignal = managedBrowserFinalization.budget.signal;

        if (startup && !startup.admitted) {
          const matched =
            result.kind === "browser-worker-finalized" &&
            result.requestId === requestId &&
            prepared?.requestId === requestId &&
            prepared === managedBrowserHostStages.get(result.build)?.input &&
            prepared.signal === budgetSignal;

          traceGoldenWorker(startup, attempt, matched ? "unproved-fallback" : "unmatched", {
            reasons: matched ? managedBrowserReceipt.legacyResult.reasons.slice(0, 11) : undefined,
          });
        }

        const ordinaryBuild = await worker.buildInProjectProcess(root, true, budgetSignal);

        if (startup) traceGoldenWorker(startup, attempt, "fallback-returned");

        managedBrowserFinalization.budget.signal.throwIfAborted();

        if (!isDevelopmentBuild(ordinaryBuild))
          throw new ProjectError(
            "The sequential legacy browser build did not retain its browser target",
          );

        const after = worker.developmentWorkerSourceCapture(ordinaryBuild);

        if (!(await sameDevelopmentBuildSourceCapture(before, after)))
          throw new ProjectError(
            "Project source or configuration changed before the legacy browser build completed",
          );

        managedBrowserFinalization.budget.signal.throwIfAborted();

        selectedBuild = ordinaryBuild;
        managedBrowserUnprovedReceipt = managedBrowserReceipt;
        managedBrowserUnprovedFallbackReceipts.set(ordinaryBuild, managedBrowserReceipt);
      }

      return Object.freeze({
        kind: "browser",
        build: selectedBuild,
        requestId,
        workerUpdateReader: worker.developmentWorkerUpdateCapture,
        ...(managedBrowserFinalization ? { managedBrowserFinalization } : {}),
        ...(managedBrowserReceipt ? { managedBrowserReceipt } : {}),
        ...(managedBrowserUnprovedReceipt ? { managedBrowserUnprovedReceipt } : {}),
        lease,
      });
    } catch (error) {
      managedBrowserFinalization?.budget.close();
      throw error;
    }
  }

  const localOwner = Object.freeze({ requestId, root: resolve(root) });
  const localAttempt: Parameters<typeof issueDevelopmentSsrSelection>[0]["attempt"] = Object.freeze(
    {
      kind: "local",
      owner: localOwner,
    },
  );
  let selection: DevelopmentSsrSelection | undefined;
  let build: PreparedBuild | DevelopmentSsrBuildResultV1;

  try {
    build = await prepareDevelopmentProjectLocal(
      root,
      {
        requestId,
        enrollPluginWatch: watchOwner.enroll,
        async continueWithSelection(frame) {
          const issued = await continueWithSelection(frame, localAttempt);

          selection = issued.selection;
          return issued.continuation;
        },
      },
      signal,
    );
  } catch (error) {
    attachDevelopmentSsrAttemptLease(error, lease);
    throw error;
  }

  if (isDevelopmentSsrBuildResult(build)) {
    if (!selection) {
      const error = new ProjectError(
        "The local development SSR build completed without its original main-issued selection",
      );

      attachDevelopmentSsrAttemptLease(error, lease);
      throw error;
    }

    return Object.freeze({ kind: "server", build, selection, lease });
  }

  if (!isDevelopmentBuild(build)) {
    const error = new ProjectError(
      "The development project worker returned a non-development browser build",
    );

    attachDevelopmentSsrAttemptLease(error, lease);
    throw error;
  }

  return Object.freeze({ kind: "browser", build, requestId, lease });
}

/** A local server handle owns its file watchers and connected development clients. */
export interface ProjectServer {
  /** Loopback origin and selected port; valid while the server remains open. */
  readonly url: URL;

  /** Stop the listener and release its owned streams, watchers or captured-host resource. */
  close(): Promise<void>;
}

/**
 * Preview an admitted browser/static capture without reading application sources.
 * Legacy and unavailable targets reject before host construction. The returned server owns
 * listener shutdown and the targeted resource's response drain.
 * @param root - Project whose completed `.hesperia/build` capture is read without recompilation.
 * @param port - Loopback port; zero selects an available port.
 * @param selection - Optional canonical mount selection forwarded to the captured host.
 * @returns The listener address and its cached shutdown operation.
 * @throws ProjectError through rejection for legacy or unavailable production targets.
 * Capture, host and listener failures retain their cause; cleanup failures are aggregated.
 */
export async function previewProject(
  root: string,
  port = 4173,
  selection?: HostSelection,
): Promise<ProjectServer> {
  const selected = snapshotHostSelection(selection);
  const output = join(resolve(root), ".hesperia", "build");
  const build = await readCompletedBuildDirectory(output);

  if (!("control" in build))
    throw new ProjectError(
      "missing-production-target: This legacy targetless build requires an explicit production target and a rebuild before preview.",
    );

  const target = resolveCapturedProductionTarget(build.control.productionTarget);

  if (target.kind === "unavailable")
    throw new ProjectError(
      `production-target-unavailable: ${target.binding.descriptorIdentity}: ${target.missingImplementation}`,
    );

  if (
    build.control.productionTarget.descriptorIdentity === "hesperia.target/workerd-module-worker/1"
  ) {
    if (!("version" in build) || build.version !== 4)
      throw new ProjectError(
        "workerd-preview-unavailable: Workerd preview requires a completed V4 deployment capture",
      );

    if (selected?.applicationOrigin !== undefined)
      throw new ProjectError("Application origin requires a browser deployment");

    const deployment = resolveCapturedDeployment(build.inventory, selected, build.deployment);
    const captured = {
      version: 4 as const,
      control: build.control,
      inventory: build.inventory,
      deployment,
    };
    const pkg = await prepareWorkerdPackage(captured, dirname(output), resolve(root));
    const preview = await startWorkerdPreview(pkg, resolve(root), port);

    return {
      url: preview.origin,
      close: () => preview.stop(),
    };
  }

  if (!isBrowserArtifactPreviewBuild(build))
    throw new ProjectError(
      `production-target-unavailable: No owned preview implementation is available for ${target.binding.descriptorIdentity}`,
    );

  const resources: TargetedHostResource[] = [];
  let stopping = false;
  let server: ReturnType<typeof Bun.serve> | undefined;

  try {
    let handle: ((request: Request) => Response | Promise<Response> | undefined) | undefined;

    server = Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch(request) {
        if (stopping) throw new TypeError("The preview server is closing");
        if (!handle) return new Response(null, { status: 503 });

        return handle(request) ?? new Response(null, { status: 404 });
      },
    });

    if (build.control.kind === "static") {
      const resource = await createTargetedHost(build, selected);

      resources.push(resource);

      if (resource.kind !== "server")
        throw new TypeError("Preview resource does not match its captured target kind");

      handle = async (request) =>
        (await resource.host.handle(request)) ??
        new Response(null, {
          status: 404,
          headers: { vary: "Accept" },
        });
    } else {
      const previewOrigin = server.url.origin;
      const previewSelection = { ...selected, applicationOrigin: previewOrigin };
      const hasBoundOrigin =
        selected?.applicationOrigin !== undefined ||
        ("deployment" in build && build.deployment.version === 2);
      let resource: TargetedHostResource;

      try {
        resource = await createTargetedHost(build, hasBoundOrigin ? previewSelection : selected);
      } catch (cause) {
        if (hasBoundOrigin || !(cause instanceof AmbiguousGeneratedDestinationError)) throw cause;

        resource = await createTargetedHost(build, previewSelection);
      }

      resources.push(resource);

      if (resource.kind !== "browser" || "serverFiles" in build.inventory)
        throw new TypeError("Preview resource does not match its captured target kind");

      handle = await previewWithRetainedAssets(
        output,
        {
          host: resource.host,
          inventory: build.inventory,
          routingInventory: build.inventory,
        },
        resources,
        previewOrigin,
      );
    }

    const activeServer = server;
    let closing: Promise<void> | undefined;

    return {
      url: activeServer.url,
      close() {
        stopping = true;
        return (closing ??= closePreview(activeServer, resources));
      },
    };
  } catch (cause) {
    try {
      await closePreview(server, resources);
    } catch (cleanup) {
      throw new AggregateError(
        [cause, cleanup],
        "Preview startup and target resource cleanup failed",
      );
    }

    throw cause;
  }
}

async function closePreview(
  server: ReturnType<typeof Bun.serve> | undefined,
  resources: readonly TargetedHostResource[],
): Promise<void> {
  const failures: unknown[] = [];

  try {
    if (server) await server.stop(true);
  } catch (cause) {
    failures.push(cause);
  }

  try {
    await closePreviewResources(resources);
  } catch (cause) {
    failures.push(cause);
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Preview listener and target resource shutdown failed");
}

interface RetainedPreviewAsset {
  readonly host: ApplicationHost;
  readonly sha256: string;
  readonly contentType: string;
}

interface PreviewInventory {
  readonly files: ReadonlyMap<string, Blob>;
  readonly publicFiles?: ReadonlyMap<string, Blob>;
}

interface PreviewCapture {
  readonly host: ApplicationHost;
  readonly inventory: PreviewInventory;
  readonly routingInventory?: CapturedBuild;
}

async function previewWithRetainedAssets(
  output: string,
  { host: current, inventory, routingInventory }: PreviewCapture,
  resources: TargetedHostResource[],
  previewOrigin: string,
): Promise<ApplicationHost["handle"]> {
  const retained = new Map<string, Map<string, RetainedPreviewAsset>>();
  const currentRoot = current.generatedAssets.root;
  const history = await readRetainedManagedHistory(output);
  const routing =
    routingInventory && history.length > 0
      ? await readBrowserStaticRouting(routingInventory)
      : undefined;

  for (const capture of history) {
    const resource = await createRetainedManagedHost(
      capture.inventory,
      capture.deployment?.version === 2 ? { applicationOrigin: previewOrigin } : undefined,
      capture.deployment,
    );

    resources.push(resource);

    const root = resource.host.generatedAssets.root;
    const absolute = root.kind === "url" ? new URL(root.href) : undefined;
    const origin = absolute?.origin ?? "";
    const directory = root.kind === "path" ? root.pathname : absolute!.pathname;
    const sameRoot =
      root.kind === "path"
        ? currentRoot.kind === "path" && root.pathname === currentRoot.pathname
        : currentRoot.kind === "url" && root.href === currentRoot.href;

    for (const asset of capture.inventory.hosting.assets) {
      if (
        asset.path === BROWSER_STATIC_ROUTING_ASSET ||
        asset.path === BROWSER_MODULE_PRELOADS_ASSET ||
        (sameRoot && inventory.files.has(asset.path))
      )
        continue;

      const pathname = directory + asset.path.slice(1);

      assertRetainedBrowserAssetDestination(
        routing,
        current.mount,
        { pathname, origin: absolute?.origin ?? previewOrigin },
        previewOrigin,
      );

      let origins = retained.get(pathname);

      if (!origins) {
        origins = new Map();
        retained.set(pathname, origins);
      }

      const prior = origins.get(origin);

      if (prior && (prior.sha256 !== asset.sha256 || prior.contentType !== asset.contentType))
        throw new ProjectError(
          `Retained generated URL has conflicting bytes or media type: ${origin}${pathname}`,
        );

      origins.set(origin, {
        host: resource.host,
        sha256: asset.sha256,
        contentType: asset.contentType,
      });
    }
  }

  return (request) => {
    const url = new URL(request.url);
    const origins = retained.get(url.pathname);
    const original = origins?.get(url.origin) ?? origins?.get("");

    if (!original) return current.handle(request);

    const path = relativeGeneratedRequestPath(url, current.generatedAssets);
    const mount = current.mount.pathname;
    const publicPath =
      mount === "/"
        ? url.pathname
        : url.pathname.startsWith(mount + "/")
          ? url.pathname.slice(mount.length)
          : undefined;

    if (
      (path !== undefined && inventory.files.has("/" + path)) ||
      (publicPath !== undefined && inventory.publicFiles?.has(publicPath))
    )
      return current.handle(request);

    return original.host.handle(request);
  };
}

async function closePreviewResources(resources: readonly TargetedHostResource[]): Promise<void> {
  const closing: Promise<void>[] = [];

  for (const resource of resources) {
    try {
      closing.push(resource.close());
    } catch (cause) {
      closing.push(Promise.reject(cause));
    }
  }

  const results = await Promise.allSettled(closing);
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Preview target resources failed to close");
}

function isBrowserArtifactPreviewBuild<
  Build extends TargetedCapturedBuild | TargetedStaticCapturedBuildV1,
>(
  build: Build,
): build is Build & (TargetedCapturedBuild<BrowserStaticBinding> | TargetedStaticCapturedBuildV1) {
  return (
    build.control.kind === "static" ||
    (build.control.kind === "browser" &&
      build.control.productionTarget.descriptorIdentity === "hesperia.target/browser-static/1")
  );
}

/** Development reports compilation failures without replacing the last successful application. */
export interface DevelopmentOptions {
  /** Loopback port; defaults to 5173, while 0 asks the operating system for a free port. */
  readonly port?: number;
  /** Receives compile failures and forwarded browser development warnings. */
  readonly report?: (message: string) => void;
}

interface DevelopmentCaptureMetadata {
  readonly files: ReadonlyMap<string, Blob>;
  readonly sourceFiles: readonly string[];
  readonly dependencies?: BrowserBuild["developmentDependencies"];
  readonly styleRevision?: BrowserBuild["styleRevision"];
  readonly update: {
    readonly kind: "reload-only";
    readonly reason:
      | "unknown-types"
      | "project-policy"
      | "incomplete-evidence"
      | "unsafe-evaluation"
      | "definitions-unavailable";
    /** Checked compiler values awaiting a separate binding to this capture's returned Host. */
    readonly staticProjectPolicy?: CheckedStaticProjectPolicy;
    /** Candidate-owned output graph, still inert until this exact Host publication is bound. */
    readonly definitionsAssociation?: DevelopmentDefinitionsAssociationV1;
  };
  readonly workerRequestId?: string;
}

type DevelopmentCapture = DevelopmentCaptureMetadata &
  (
    | { readonly hosting: HostingRecordV1 }
    | {
        readonly hosting: HostingRecordV2;
        readonly publicFiles: ReadonlyMap<string, Blob>;
      }
  );

type PublishedDevelopmentRevision = DevelopmentCapture & {
  readonly host: ApplicationHost;
  readonly fingerprint: string;
  readonly publication: DevPublicationId;
  readonly projectPolicy: CompiledRootPolicyEvidence;
  readonly managedBrowserReceipt?: ManagedBrowserMainReceipt;
  readonly definitions?: {
    readonly association: DevelopmentDefinitionsAssociationV1;
    readonly host: ApplicationHost;
    readonly generatedAssets: ResolvedGeneratedAssets;
    readonly publication: DevPublicationId;
  };
};

interface DevelopmentCaptureMapSnapshot {
  readonly field: "files" | "publicFiles";
  readonly map: ReadonlyMap<string, Blob>;
  readonly prototype: object;
  readonly ownKeys: readonly PropertyKey[];
  readonly entries: readonly (readonly [string, Blob])[];
}

interface DevelopmentCaptureSnapshot {
  readonly keys: readonly PropertyKey[];
  readonly values: readonly (readonly [string, unknown])[];
  readonly metadata: readonly (readonly [string, DevelopmentDataSnapshot])[];
  readonly maps: readonly DevelopmentCaptureMapSnapshot[];
}

type DevelopmentDataSnapshot =
  | {
      readonly kind: "primitive";
      readonly value: null | undefined | string | number | boolean | bigint;
    }
  | {
      readonly kind: "object";
      readonly source: object;
      readonly prototype: object | null;
      readonly properties: readonly {
        readonly key: string;
        readonly enumerable: boolean;
        readonly configurable: boolean;
        readonly writable: boolean;
        readonly value: DevelopmentDataSnapshot;
      }[];
    };

interface DevelopmentCaptureHostBinding {
  readonly host: ApplicationHost;
  readonly capture: DevelopmentCaptureSnapshot;
  readonly generatedAssetsReference: unknown;
  readonly generatedAssets: ResolvedGeneratedAssets;
  readonly buildIdentity: DevPublicationId["buildIdentity"];
  readonly definitionsAssociation?: DevelopmentDefinitionsAssociationV1;
}

const developmentCaptureHosts = new WeakMap<DevelopmentCapture, DevelopmentCaptureHostBinding>();

function snapshotDevelopmentData(
  value: unknown,
  ancestors: WeakSet<object> = new WeakSet(),
): DevelopmentDataSnapshot | undefined {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  )
    return Object.freeze({ kind: "primitive" as const, value });

  if (typeof value !== "object") return undefined;

  try {
    if (ancestors.has(value)) return undefined;
    ancestors.add(value);

    const prototype = Reflect.getPrototypeOf(value);

    if (
      prototype !== null &&
      prototype !== Object.prototype &&
      !(Array.isArray(value) && prototype === Array.prototype)
    ) {
      ancestors.delete(value);
      return undefined;
    }

    const properties: {
      key: string;
      enumerable: boolean;
      configurable: boolean;
      writable: boolean;
      value: DevelopmentDataSnapshot;
    }[] = [];

    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") {
        ancestors.delete(value);
        return undefined;
      }

      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

      if (!descriptor || !("value" in descriptor)) {
        ancestors.delete(value);
        return undefined;
      }

      const nested = snapshotDevelopmentData(descriptor.value, ancestors);

      if (!nested) {
        ancestors.delete(value);
        return undefined;
      }

      properties.push(
        Object.freeze({
          key,
          enumerable: descriptor.enumerable === true,
          configurable: descriptor.configurable === true,
          writable: descriptor.writable === true,
          value: nested,
        }),
      );
    }

    ancestors.delete(value);

    return Object.freeze({
      kind: "object" as const,
      source: value,
      prototype,
      properties: Object.freeze(properties),
    });
  } catch {
    return undefined;
  }
}

function sameDevelopmentDataSnapshot(
  left: DevelopmentDataSnapshot,
  right: DevelopmentDataSnapshot,
): boolean {
  if (left.kind !== right.kind) return false;

  if (left.kind === "primitive" && right.kind === "primitive")
    return Object.is(left.value, right.value);

  if (left.kind !== "object" || right.kind !== "object") return false;

  return (
    left.source === right.source &&
    left.prototype === right.prototype &&
    left.properties.length === right.properties.length &&
    left.properties.every((property, index) => {
      const current = right.properties[index];

      return Boolean(
        current &&
        property.key === current.key &&
        property.enumerable === current.enumerable &&
        property.configurable === current.configurable &&
        property.writable === current.writable &&
        sameDevelopmentDataSnapshot(property.value, current.value),
      );
    })
  );
}

function sameDevelopmentDataValues(
  left: DevelopmentDataSnapshot,
  right: DevelopmentDataSnapshot,
): boolean {
  if (left.kind !== right.kind) return false;

  if (left.kind === "primitive" && right.kind === "primitive")
    return Object.is(left.value, right.value);

  if (left.kind !== "object" || right.kind !== "object") return false;

  const prototypeKind = (prototype: object | null): "null" | "array" | "object" | undefined =>
    prototype === null
      ? "null"
      : prototype === Array.prototype
        ? "array"
        : prototype === Object.prototype
          ? "object"
          : undefined;
  const leftPrototypeKind = prototypeKind(left.prototype);
  const rightPrototypeKind = prototypeKind(right.prototype);

  return (
    leftPrototypeKind !== undefined &&
    leftPrototypeKind === rightPrototypeKind &&
    left.properties.length === right.properties.length &&
    left.properties.every((property, index) => {
      const current = right.properties[index];

      return Boolean(
        current &&
        property.key === current.key &&
        property.enumerable === current.enumerable &&
        property.configurable === current.configurable &&
        property.writable === current.writable &&
        sameDevelopmentDataValues(property.value, current.value),
      );
    })
  );
}

type DevelopmentWatchEntry = NonNullable<BrowserBuild["watch"]>[number];

function uniqueDevelopmentWatchEntries(
  watches: readonly DevelopmentWatchEntry[],
): DevelopmentWatchEntry[] {
  const keys = new Set<string>();
  const unique: DevelopmentWatchEntry[] = [];

  for (const item of watches) {
    const key =
      item.kind === "file"
        ? JSON.stringify([item.kind, sourceKey(resolve(item.file))])
        : JSON.stringify([
            item.kind,
            sourceKey(resolve(item.dir)),
            Object.hasOwn(item, "glob") ? ["present", item.glob] : ["absent"],
          ]);

    if (keys.has(key)) continue;

    keys.add(key);
    unique.push(item);
  }

  return unique;
}

function uniqueDevelopmentSourcePaths(sources: readonly string[]): string[] {
  const keys = new Set<string>();
  const unique: string[] = [];

  for (const source of sources) {
    const key = sourceKey(resolve(source));

    if (keys.has(key)) continue;

    keys.add(key);
    unique.push(source);
  }

  return unique;
}

interface WatchTarget {
  readonly kind: "file" | "directory";
  readonly path: string;
  readonly identityPath?: string;
}

interface BigIntWatchStats {
  readonly dev: bigint;
  readonly ino: bigint;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

interface WatcherRegistration {
  readonly watcher: FSWatcher;
  readonly recursive: boolean;
  readonly device: bigint;
  readonly inode: bigint;
  readonly parentDevice: bigint;
  readonly parentInode: bigint;
  readonly identityAvailable: boolean;
  targets: readonly WatchTarget[];
}

interface WatchInstallResult {
  readonly installed: boolean;
  readonly coverageExpanded: boolean;
}

function isDevelopmentDocument(
  request: Request,
  response: Response,
  pathname: string,
  mount: ApplicationHost["mount"],
  publicFiles: ReadonlyMap<string, Blob> | undefined,
): boolean {
  if (request.method !== "GET" || !response.headers.get("content-type")?.startsWith("text/html"))
    return false;

  if (pathname === mount.assetPath || pathname.startsWith(mount.assetPath + "/")) return false;

  if (
    mount.pathname !== "/" &&
    pathname !== mount.pathname &&
    !pathname.startsWith(mount.pathname + "/")
  )
    return false;

  const publicPath = mount.pathname === "/" ? pathname : pathname.slice(mount.pathname.length);

  return !publicFiles?.has(publicPath);
}

/** Build before listening, rebuild serially, and notify connected browsers only when served bytes change. Reload streams remain connected across rebuilds. The optional preparation function is a test seam for revision races. */
export async function devProject(
  root: string,
  options: DevelopmentOptions = {},
  prepareRevision?: (root: string, signal?: AbortSignal) => Promise<BrowserBuild>,
): Promise<ProjectServer> {
  root = resolve(root);
  const report = options.report ?? console.warn;

  type DevelopmentServerFetch = (
    request: Request,
    connection: ReturnType<typeof Bun.serve>,
  ) => Response | Promise<Response>;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let developmentFetch: DevelopmentServerFetch | undefined;
  const dispatchDevelopmentRequest: DevelopmentServerFetch = (request, connection) =>
    developmentFetch
      ? developmentFetch(request, connection)
      : new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
  const bindDevelopmentListener = (): ReturnType<typeof Bun.serve> => {
    if (server) return server;

    server = Bun.serve({
      hostname: "127.0.0.1",
      port: options.port ?? 5173,
      fetch: dispatchDevelopmentRequest,
    });

    return server;
  };
  const boundDevelopmentBase = (): string => {
    const origin = bindDevelopmentListener().url;

    if (
      origin.protocol !== "http:" ||
      origin.username ||
      origin.password ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash
    )
      throw new TypeError(
        "The bound development listener did not retain its permitted canonical origin",
      );

    return new URL("/", origin).href;
  };

  const managedBrowserPreparationTasks = new Map<
    string,
    Set<
      Promise<
        | { readonly kind: "fulfilled" | "cancelled" }
        | { readonly kind: "rejected"; readonly cause: unknown }
      >
    >
  >();
  const settleManagedBrowserPreparationTasks = async (requestId: string): Promise<unknown[]> => {
    const tasks = managedBrowserPreparationTasks.get(requestId);

    if (!tasks) return [];

    const outcomes = await Promise.all(tasks);

    managedBrowserPreparationTasks.delete(requestId);
    return outcomes.flatMap((outcome) => (outcome.kind === "rejected" ? [outcome.cause] : []));
  };
  const settleAllManagedBrowserPreparationTasks = async (): Promise<unknown[]> => {
    const failures: unknown[] = [];

    for (const requestId of Array.from(managedBrowserPreparationTasks.keys()))
      failures.push(...(await settleManagedBrowserPreparationTasks(requestId)));

    return failures;
  };
  const createManagedBrowserHostStage = async (input: {
    readonly build: DevelopmentBuild;
    readonly preparation: ProjectManagedBrowserPreparationV1;
    readonly requestId: string;
    readonly sourceProjectPolicy?: CheckedStaticProjectPolicy;
    readonly readCurrentPreparation: () => ProjectManagedBrowserPreparationV1 | undefined;
    readonly assertCurrent: () => void;
    readonly workerInput?: DevelopmentBrowserPreparedInput;
  }): Promise<ManagedBrowserHostStage> => {
    input.assertCurrent();

    if (managedBrowserHostStages.has(input.build))
      throw new ProjectError("Managed browser build already has a main Host preparation");

    const hostArtifactsBundle = await createManagedDevelopmentHost(
      input.build,
      input.preparation,
      (build) => (build === input.build ? input.readCurrentPreparation() : undefined),
    );

    input.assertCurrent();

    const hostingObservation = readManagedBrowserDevelopmentArtifacts(hostArtifactsBundle);

    if (
      !hostingObservation ||
      hostingObservation.hostArtifactsBundle !== hostArtifactsBundle ||
      hostingObservation.assetAttemptId !== input.preparation.assetAttemptId ||
      hostingObservation.startupAsset !== input.preparation.startupAsset ||
      hostingObservation.runtimeEntry.artifactPath !==
        input.preparation.runtimeEntry.artifactPath ||
      hostingObservation.runtimeEntry.mediaType !== input.preparation.runtimeEntry.mediaType ||
      hostingObservation.runtimeEntry.sha256 !== input.preparation.runtimeEntry.sha256 ||
      hostingObservation.runtimeEntry.source.filename !==
        input.preparation.runtimeEntry.source.filename ||
      hostingObservation.runtimeEntry.source.digest !== input.preparation.runtimeEntry.source.digest
    )
      throw new ProjectError("Managed browser Host did not retain the exact project preparation");

    const generatedAssets = readResolvedGeneratedAssets(hostingObservation.host.generatedAssets);

    if (!generatedAssets)
      throw new ProjectError("Managed browser Host did not retain its resolved generated assets");

    const deploymentBase = boundDevelopmentBase();
    const entryUrl = managedBrowserAssetUrl(
      input.preparation.startupAsset,
      generatedAssets,
      deploymentBase,
    );

    if (!entryUrl)
      throw new ProjectError(
        "Managed browser startup asset has no canonical URL in its actual Host",
      );

    const projectPolicy = snapshotDevelopmentStaticProjectPolicy(input.sourceProjectPolicy);
    const hostedAssets: {
      readonly artifactPath: string;
      readonly url: string;
      readonly bytes: Uint8Array;
    }[] = [];
    const artifactPaths = new Set<string>();
    const assetUrls = new Set<string>();

    for (const asset of input.build.hosting.assets) {
      input.assertCurrent();

      if (artifactPaths.has(asset.path))
        throw new ProjectError("Managed browser Host contains a duplicate asset path");

      const blob = input.build.files.get(asset.path);

      if (!(blob instanceof Blob))
        throw new ProjectError(`Managed browser Host omitted the original bytes for ${asset.path}`);

      const url = managedBrowserAssetUrl(asset.path, generatedAssets, deploymentBase);

      if (!url || assetUrls.has(url))
        throw new ProjectError("Managed browser Host asset URLs are missing or ambiguous");

      const bytes = new Uint8Array(await blob.arrayBuffer());

      input.assertCurrent();

      if (input.build.files.get(asset.path) !== blob)
        throw new ProjectError(
          "Managed browser Host bytes changed during finalization preparation",
        );

      artifactPaths.add(asset.path);
      assetUrls.add(url);
      hostedAssets.push(Object.freeze({ artifactPath: asset.path, url, bytes }));
    }

    if (
      !artifactPaths.has(input.preparation.startupAsset) ||
      !artifactPaths.has(input.preparation.runtimeEntry.artifactPath)
    )
      throw new ProjectError("Managed browser Host omitted its startup or Runtime entry asset");

    const finalizationData = Object.freeze({
      projectPolicy: projectPolicy ?? null,
      generatedAssets,
      entryUrl,
      deploymentBase,
      hostedAssets: Object.freeze(hostedAssets),
    });
    const confirmedHostingObservation = readManagedBrowserDevelopmentArtifacts(hostArtifactsBundle);

    if (
      !confirmedHostingObservation ||
      confirmedHostingObservation.hostArtifactsBundle !== hostArtifactsBundle ||
      confirmedHostingObservation.host !== hostingObservation.host ||
      confirmedHostingObservation.artifacts !== hostingObservation.artifacts ||
      confirmedHostingObservation.assetAttemptId !== hostingObservation.assetAttemptId ||
      confirmedHostingObservation.startupAsset !== hostingObservation.startupAsset
    )
      throw new ProjectError("Managed browser Host artifacts changed before finalization");

    input.assertCurrent();

    const stage: ManagedBrowserHostStage = Object.freeze({
      build: input.build,
      requestId: input.requestId,
      ...(input.workerInput ? { input: input.workerInput } : {}),
      hostArtifactsBundle,
      host: hostingObservation.host,
      hostingObservation,
      generatedAssets,
      deploymentBase,
      entryUrl,
      finalizationData,
    });

    managedBrowserHostStages.set(input.build, stage);
    return stage;
  };
  const prepareManagedBrowser = (
    input: DevelopmentBrowserPreparedInput,
    operationSignal?: AbortSignal,
  ): Promise<DevelopmentBrowserPreparedOutput> => {
    const ownerCancellation = {};
    const throwIfOwnerCancelled = (): void => {
      if (
        operationSignal?.aborted &&
        input.signal?.aborted &&
        Object.is(input.signal.reason, operationSignal.reason)
      )
        throw ownerCancellation;
    };
    const task = (async (): Promise<DevelopmentBrowserPreparedOutput> => {
      const worker = await import("./project-worker-client.ts");
      const signal = input.signal ?? operationSignal;

      const assertCurrent = (): void => {
        throwIfOwnerCancelled();
        signal?.throwIfAborted();

        if (worker.readDevelopmentWorkerBrowserPreparation(input.build) !== input)
          throw new ProjectError("Managed browser Host preparation lost its exact worker input");
      };

      assertCurrent();
      const workerInput = worker.readDevelopmentWorkerBrowserPreparation(input.build);

      if (!workerInput || workerInput !== input || workerInput.preparation !== input.preparation)
        throw new ProjectError("Managed browser Host preparation crossed its worker build");

      const preparation = workerInput.preparation;

      const workerUpdate = worker.developmentWorkerUpdateCapture(input.build);
      const stage = await createManagedBrowserHostStage({
        build: input.build,
        preparation,
        requestId: input.requestId,
        sourceProjectPolicy: workerUpdate?.capture.staticProjectPolicy,
        readCurrentPreparation: () => {
          // Hosting calls again after awaiting asset validation. Keep owner cancellation
          // distinct from a live preparation whose worker ownership was genuinely lost.
          throwIfOwnerCancelled();

          const current = worker.readDevelopmentWorkerBrowserPreparation(input.build);

          return current === workerInput ? current.preparation : undefined;
        },
        assertCurrent,
        workerInput: input,
      });

      return Object.freeze({
        hostArtifactsBundle: stage.hostArtifactsBundle,
        finalizationData: stage.finalizationData,
      });
    })();

    const tasks = managedBrowserPreparationTasks.get(input.requestId) ?? new Set();

    tasks.add(
      task.then(
        () => Object.freeze({ kind: "fulfilled" as const }),
        (cause) =>
          cause === ownerCancellation
            ? Object.freeze({ kind: "cancelled" as const })
            : Object.freeze({ kind: "rejected" as const, cause }),
      ),
    );
    managedBrowserPreparationTasks.set(input.requestId, tasks);

    return task.catch((cause: unknown) => {
      if (cause === ownerCancellation) operationSignal?.throwIfAborted();

      throw cause;
    });
  };

  const finalizeLocalManagedBrowserRevision = async (
    revision: Extract<PreparedDevelopmentRevision, { readonly kind: "browser" }>,
    signal?: AbortSignal,
  ): Promise<ManagedBrowserBuildSelection> => {
    const existing = managedBrowserMainReceipts.get(revision.build);

    if (existing) return { build: revision.build };
    if (!isDevelopmentBuild(revision.build)) return { build: revision.build };

    const preparation = readDevelopmentBrowserPreparation(revision.build, revision.requestId);

    if (!preparation) return { build: revision.build };
    const localBudget = createManagedBrowserLocalBudget(signal);
    let budgetRetained = false;

    try {
      const assertCurrent = (): void => {
        localBudget.signal.throwIfAborted();

        if (readDevelopmentBrowserPreparation(revision.build, revision.requestId) !== preparation)
          throw new ProjectError("Local managed browser preparation lost its exact project build");
      };
      const update = developmentUpdateCapture(revision.build);
      const stage = await createManagedBrowserHostStage({
        build: revision.build,
        preparation,
        requestId: revision.requestId,
        sourceProjectPolicy: update?.staticProjectPolicy,
        readCurrentPreparation: () =>
          readDevelopmentBrowserPreparation(revision.build, revision.requestId),
        assertCurrent,
      });

      assertCurrent();

      const finalization = await finalizeLocalManagedDevelopmentBrowserBuild(
        revision.build,
        revision.requestId,
        stage.hostArtifactsBundle,
        stage.hostingObservation,
        stage.finalizationData,
      );

      assertCurrent();

      const nativeImportSites = managedRuntimeNativeImportSites(
        finalization.managedOutputObservation,
      );
      const receipt: ManagedBrowserMainReceipt = Object.freeze({
        kind: "local",
        build: revision.build,
        requestId: revision.requestId,
        assetAttemptId: preparation.assetAttemptId,
        localFinalization: finalization,
        localBudget,
        host: stage.host,
        hostingObservation: stage.hostingObservation,
        legacyResult: finalization.legacyResult,
        ...(finalization.managedOutputObservation
          ? { workerObservation: finalization.managedOutputObservation }
          : {}),
        ...(nativeImportSites ? { nativeImportSites } : {}),
      });

      managedBrowserMainReceipts.set(revision.build, receipt);

      if (receipt.legacyResult.kind !== "unproved") {
        budgetRetained = true;
        return { build: revision.build };
      }

      const before = developmentBuildSourceCapture(revision.build);

      if (!before)
        throw new ProjectError(
          "The unproved local browser result lost its exact captured source inputs",
        );

      assertCurrent();

      const ordinaryBuild = await prepareBuildLocal(root, true, undefined, localBudget.signal);

      localBudget.signal.throwIfAborted();

      if (!isDevelopmentBuild(ordinaryBuild))
        throw new ProjectError(
          "The sequential local legacy build did not retain its browser target",
        );

      const after = developmentBuildSourceCapture(ordinaryBuild);

      if (!(await sameDevelopmentBuildSourceCapture(before, after)))
        throw new ProjectError(
          "Project source or configuration changed before the local legacy build completed",
        );

      localBudget.signal.throwIfAborted();
      managedBrowserUnprovedFallbackReceipts.set(ordinaryBuild, receipt);
      budgetRetained = true;

      return {
        build: ordinaryBuild,
        managedBrowserUnprovedReceipt: receipt,
      };
    } finally {
      if (!budgetRetained) localBudget.close();
    }
  };

  let workerUpdateReader: WorkerUpdateReader | undefined;
  let preparedBrowserLease: DevelopmentSsrAttemptLease | undefined;
  const usedAssetAttemptIds = new Set<string>();
  const startup = prepareRevision ? undefined : goldenStartupTrace(root);
  const prepare = async (signal?: AbortSignal): Promise<BrowserBuild> => {
    if (prepareRevision) {
      workerUpdateReader = undefined;
      preparedBrowserLease = undefined;
      return prepareRevision(root, signal);
    }

    const revision = await prepareDevelopmentRevision(
      root,
      signal,
      () => {
        if (!closed) rebuild();
      },
      usedAssetAttemptIds,
      prepareManagedBrowser,
      settleManagedBrowserPreparationTasks,
      startup,
    );

    if (revision.kind !== "browser") {
      const error = new ProjectError(
        "The project now selects the server target; the existing browser development server cannot publish this target change",
        [],
        { watch: revision.lease.watches },
      );

      attachDevelopmentSsrAttemptLease(error, revision.lease);
      throw error;
    }

    preparedBrowserLease = revision.lease;
    const selected = await finalizeLocalManagedBrowserRevision(revision, signal);

    workerUpdateReader = revision.workerUpdateReader;

    return selected.build;
  };

  let build: BrowserBuild;
  let initialAttemptLease: DevelopmentSsrAttemptLease | undefined;
  let initialWatcherChanged = false;

  if (prepareRevision) {
    build = await prepare();
  } else {
    let initial: PreparedDevelopmentRevision;
    let initialBrowserBuild: BrowserBuild | undefined;

    try {
      initial = await prepareDevelopmentRevision(
        root,
        undefined,
        undefined,
        usedAssetAttemptIds,
        prepareManagedBrowser,
        settleManagedBrowserPreparationTasks,
        startup,
      );

      if (initial.kind === "browser") {
        try {
          initialBrowserBuild = (await finalizeLocalManagedBrowserRevision(initial)).build;
        } catch (error) {
          attachDevelopmentSsrAttemptLease(error, initial.lease);
          throw error;
        }
      }
    } catch (error) {
      const lease = takeDevelopmentSsrAttemptLease(error);
      const failures: unknown[] = [error];

      if (lease) {
        try {
          const cleanup = await lease.finish("cancel");

          failures.push(...cleanup.failures);
        } catch (cleanup) {
          failures.push(cleanup);
        }
      }

      if (server && !developmentFetch) {
        try {
          await server.stop(true);
        } catch (cleanup) {
          failures.push(cleanup);
        }

        server = undefined;
      }

      if (failures.length > 1)
        throw new AggregateError(
          failures,
          "Development initial preparation and listener cleanup failed",
          {
            cause: error,
          },
        );

      throw error;
    }

    if (initial.kind === "server")
      return startDevelopmentSsrProject(root, options, initial, usedAssetAttemptIds);

    build = initialBrowserBuild ?? initial.build;
    initialAttemptLease = initial.lease;
    workerUpdateReader = initial.workerUpdateReader;
  }

  const initialSetup = await (async () => {
    try {
      const capture = await developmentCapture(
        build,
        undefined,
        undefined,
        workerUpdateReader?.(build),
      );
      const managedStage = managedBrowserHostStages.get(build);
      const host = await createDevelopmentHost(capture, managedStage?.host);

      return { capture, host };
    } catch (error) {
      const failures: unknown[] = [error];

      for (const cleanup of await settleAllManagedBrowserPreparationTasks())
        if (cleanup !== error) failures.push(cleanup);

      if (initialAttemptLease) {
        try {
          const cleanup = await initialAttemptLease.finish("cancel");

          failures.push(...cleanup.failures);
        } catch (cleanup) {
          failures.push(cleanup);
        }

        initialAttemptLease = undefined;
      }

      closeManagedBrowserBudget(build, true);

      if (server && !developmentFetch) {
        try {
          await server.stop(true);
        } catch (cleanup) {
          failures.push(cleanup);
        }

        server = undefined;
      }

      if (failures.length > 1)
        throw new AggregateError(
          failures,
          "Development browser initial capture and listener cleanup failed",
          {
            cause: error,
          },
        );

      throw error;
    }
  })();
  const initialCapture = initialSetup.capture;
  const { host: initialHost, buildIdentity: initialBuildIdentity } = initialSetup.host;
  const publicationEpoch = randomUUID();
  const initialPublication: DevPublicationId = Object.freeze({
    epoch: publicationEpoch,
    sequence: 0,
    buildIdentity: initialBuildIdentity,
  });
  let published = publishDevelopmentCapture(
    initialCapture,
    initialHost,
    developmentFingerprint(build, initialCapture.hosting),
    initialPublication,
    undefined,
    managedBrowserMainReceipts.get(build),
  );
  let closed = false;

  if (startup) startup.isClosing = () => closed;

  let pending = false;
  let building: Promise<void> | undefined;
  let buildAbort: AbortController | undefined;
  const dependencyWatchers = new Map<string, WatcherRegistration>();
  const browserShutdownFailures: unknown[] = [];
  const recoveryAttemptLeases = new Set<DevelopmentSsrAttemptLease>();
  const finishRecoveryAttempts = async (
    mode: "handoff" | "cancel",
  ): Promise<{ readonly changed: boolean; readonly failures: readonly unknown[] }> => {
    const failures: unknown[] = [];
    let changed = false;

    for (const lease of Array.from(recoveryAttemptLeases)) {
      try {
        const result = await lease.finish(mode);

        failures.push(...result.failures);
        changed ||= result.changed;
      } catch (error) {
        failures.push(error);
      } finally {
        recoveryAttemptLeases.delete(lease);
      }
    }

    return Object.freeze({ changed, failures: Object.freeze(failures) });
  };
  const missingDirectories = new Set<string>();
  let failedWatchSources: readonly string[] = [];
  let failedWatchDependencies: readonly DevelopmentWatchEntry[] = [];
  const clients = new Map<ReadableStreamDefaultController<Uint8Array>, string>();
  const activeConnections = new Set<string>();
  const encoder = new TextEncoder();
  const developmentRoots = new Map<string, Blob>();
  const managedDocumentRoots = new Map<string, ManagedDevelopmentDocumentRoot>();
  const usedManagedDocumentRootIds = new Set<string>();
  const managedConnectionRoots = new Map<string, ManagedDevelopmentDocumentRoot>();
  const managedBrowserAttemptServings = new Map<string, ManagedBrowserAttemptServing>();

  function closeManagedBrowserBudget(build: BrowserBuild, force = false): void {
    const receipt =
      managedBrowserMainReceipts.get(build) ?? managedBrowserUnprovedFallbackReceipts.get(build);

    if (force || receipt?.legacyResult.kind === "issued") {
      receipt?.workerFinalization?.budget.close();
      receipt?.localBudget?.close();
    }
  }

  function assertManagedBrowserBudgetCurrent(build: BrowserBuild): void {
    const receipt =
      managedBrowserMainReceipts.get(build) ?? managedBrowserUnprovedFallbackReceipts.get(build);

    receipt?.workerFinalization?.budget.signal.throwIfAborted();
    receipt?.localBudget?.signal.throwIfAborted();
  }

  function canonicalDirectoryPath(path: string): string {
    let current = resolve(path);
    const suffix: string[] = [];

    for (;;) {
      try {
        const canonical = realpathSync(current);

        if (lstatSync(canonical, { bigint: true }).isDirectory())
          return resolve(canonical, ...suffix);
      } catch (error) {
        if (!isMissingWatchPath(error)) throw error;
      }

      const parent = dirname(current);

      if (parent === current) return resolve(current, ...suffix);

      let segment = basename(current);

      try {
        lstatSync(current, { bigint: true });
        segment = basename(canonicalWatchPath(current, "file"));
      } catch (error) {
        if (!isMissingWatchPath(error)) throw error;
      }

      suffix.unshift(segment);
      current = parent;
    }
  }

  function nativeEntryName(directory: string, name: string): string {
    let entries: string[];

    try {
      entries = readdirSync(directory);
    } catch (error) {
      if (isMissingWatchPath(error)) return name;

      throw error;
    }

    const exact = entries.find((entry) => entry === name);

    if (exact !== undefined) return exact;

    let requested: Pick<BigIntWatchStats, "dev" | "ino">;

    try {
      requested = lstatSync(join(directory, name), { bigint: true });
    } catch (error) {
      if (isMissingWatchPath(error)) return name;

      throw error;
    }

    const parent = lstatSync(directory, { bigint: true });

    if (sameFileIdentity(requested, parent)) return name;

    const matches: string[] = [];

    for (const entry of entries) {
      try {
        const candidate = lstatSync(join(directory, entry), { bigint: true });

        if (sameFileIdentity(candidate, requested) && !sameFileIdentity(candidate, parent))
          matches.push(entry);
      } catch (error) {
        if (!isMissingWatchPath(error)) throw error;
      }
    }

    return matches.length === 1 ? matches[0]! : name;
  }

  function canonicalWatchPath(path: string, kind: WatchTarget["kind"]): string {
    const absolute = resolve(path);

    if (kind === "file") {
      const directory = canonicalDirectoryPath(dirname(absolute));

      return resolve(directory, nativeEntryName(directory, basename(absolute)));
    }

    try {
      const canonical = realpathSync(absolute);

      if (lstatSync(canonical, { bigint: true }).isDirectory()) return canonical;

      return canonicalWatchPath(absolute, "file");
    } catch (error) {
      if (!isMissingWatchPath(error)) throw error;

      try {
        if (lstatSync(absolute, { bigint: true }).isSymbolicLink())
          return canonicalWatchPath(absolute, "file");
      } catch (entryError) {
        if (!isMissingWatchPath(entryError)) throw entryError;
      }

      return canonicalDirectoryPath(absolute);
    }
  }

  function pathParts(path: string): {
    readonly root: string;
    readonly segments: readonly string[];
  } {
    const absolute = resolve(path);
    const parsed = parse(absolute);

    return {
      root: parsed.root,
      segments: absolute.slice(parsed.root.length).split(sep).filter(Boolean),
    };
  }

  function isWithin(parent: string, child: string): boolean {
    const parentParts = pathParts(parent);
    const childParts = pathParts(child);

    return (
      parentParts.root === childParts.root &&
      parentParts.segments.length <= childParts.segments.length &&
      parentParts.segments.every((segment, index) => segment === childParts.segments[index])
    );
  }

  function sameFileIdentity(
    left: { readonly dev: bigint; readonly ino: bigint },
    right: { readonly dev: bigint; readonly ino: bigint },
  ): boolean {
    return left.dev === right.dev && left.ino === right.ino;
  }

  const canonicalProjectRoot = canonicalDirectoryPath(root);
  const canonicalProjectRootStats = statSync(canonicalProjectRoot, { bigint: true });
  const canonicalProjectRootParentStats = statSync(dirname(canonicalProjectRoot), { bigint: true });

  function projectRelativeSegments(path: string): readonly string[] | undefined {
    const absolute = resolve(path);
    const targetParts = pathParts(absolute);

    for (const boundary of [root, canonicalProjectRoot]) {
      const boundaryParts = pathParts(boundary);
      const exactPrefix =
        boundaryParts.root === targetParts.root &&
        boundaryParts.segments.length <= targetParts.segments.length &&
        boundaryParts.segments.every((segment, index) => segment === targetParts.segments[index]);

      if (exactPrefix) return targetParts.segments.slice(boundaryParts.segments.length);

      const relativePath = relative(boundary, absolute);

      if (
        !relativePath ||
        isAbsolute(relativePath) ||
        relativePath === ".." ||
        relativePath.startsWith(`..${sep}`)
      )
        continue;

      const segments = relativePath.split(sep).filter(Boolean);
      const targetPrefix = resolve(
        targetParts.root,
        ...targetParts.segments.slice(0, boundaryParts.segments.length),
      );

      try {
        const prefixStats = statSync(targetPrefix, { bigint: true });
        const prefixParentStats = statSync(dirname(targetPrefix), { bigint: true });

        if (
          !sameFileIdentity(prefixStats, prefixParentStats) &&
          !sameFileIdentity(canonicalProjectRootStats, canonicalProjectRootParentStats) &&
          sameFileIdentity(prefixStats, canonicalProjectRootStats) &&
          sameFileIdentity(prefixParentStats, canonicalProjectRootParentStats)
        )
          return segments;
      } catch {
        continue;
      }
    }

    return undefined;
  }

  function scopedWatchTargets(target: WatchTarget): readonly WatchTarget[] {
    const segments = projectRelativeSegments(target.path);

    if (segments === undefined) return [target];

    if (segments.length === 0)
      return [{ ...target, path: canonicalProjectRoot, identityPath: canonicalProjectRoot }];

    const entries: WatchTarget[] = [];
    let current = canonicalProjectRoot;
    let currentStats: BigIntWatchStats = lstatSync(current, { bigint: true });

    for (let index = 0; index < segments.length; index++) {
      const entryPath = resolve(current, segments[index]!);
      let entryStats: BigIntWatchStats;

      try {
        entryStats = lstatSync(entryPath, { bigint: true });
      } catch (error) {
        if (isMissingWatchPath(error))
          return uniqueWatchTargets([
            ...entries,
            {
              kind: target.kind,
              path: resolve(current, ...segments.slice(index)),
              identityPath: resolve(current, ...segments.slice(index)),
            },
          ]);

        return uniqueWatchTargets([
          ...entries,
          {
            kind: "file",
            path: canonicalWatchPath(entryPath, "file"),
            identityPath: canonicalWatchPath(entryPath, "file"),
          },
        ]);
      }

      const entryIdentityPath = canonicalWatchPath(entryPath, "file");
      const entryTarget: WatchTarget = {
        kind: "file",
        path: entryIdentityPath,
        identityPath: entryIdentityPath,
      };

      if (sameFileIdentity(entryStats, currentStats))
        return uniqueWatchTargets([...entries, entryTarget]);

      if (entryStats.isSymbolicLink()) entries.push(entryTarget);

      if (index < segments.length - 1 && !entryStats.isSymbolicLink() && !entryStats.isDirectory())
        return uniqueWatchTargets([...entries, entryTarget]);

      let resolvedEntry: string;

      try {
        resolvedEntry = realpathSync(entryPath);
      } catch {
        return uniqueWatchTargets([
          ...entries,
          { kind: "file", path: entryIdentityPath, identityPath: entryIdentityPath },
        ]);
      }

      if (!isWithin(canonicalProjectRoot, resolvedEntry))
        return uniqueWatchTargets([...entries, entryTarget]);

      let stableEntry: BigIntWatchStats;
      let stableParent: BigIntWatchStats;
      let resolvedStats: BigIntWatchStats;

      try {
        stableEntry = lstatSync(entryPath, { bigint: true });
        stableParent = lstatSync(current, { bigint: true });
        resolvedStats = lstatSync(resolvedEntry, { bigint: true });

        if (
          realpathSync(entryPath) !== resolvedEntry ||
          !sameFileIdentity(entryStats, stableEntry) ||
          !sameFileIdentity(currentStats, stableParent) ||
          (!entryStats.isSymbolicLink() &&
            (!sameFileIdentity(entryStats, resolvedStats) ||
              !sameFileIdentity(currentStats, lstatSync(dirname(resolvedEntry), { bigint: true }))))
        )
          return uniqueWatchTargets([...entries, entryTarget]);
      } catch {
        return uniqueWatchTargets([...entries, entryTarget]);
      }

      if (
        index === segments.length - 1 &&
        target.kind === "directory" &&
        !resolvedStats.isDirectory()
      )
        return uniqueWatchTargets([...entries, entryTarget]);

      if (index < segments.length - 1 && !resolvedStats.isDirectory())
        return uniqueWatchTargets([...entries, entryTarget]);

      current = resolvedEntry;
      currentStats = resolvedStats;

      if (index === segments.length - 1)
        return uniqueWatchTargets([
          ...entries,
          {
            kind: target.kind,
            path: target.kind === "file" ? entryIdentityPath : resolvedEntry,
            identityPath: target.kind === "file" ? entryIdentityPath : resolvedEntry,
          },
        ]);
    }

    return uniqueWatchTargets([...entries, target]);
  }

  function uniqueWatchTargets(targets: readonly WatchTarget[]): readonly WatchTarget[] {
    const unique: WatchTarget[] = [];

    for (const target of targets) {
      const path = resolve(target.path);
      const identityPath =
        target.identityPath !== undefined ? resolve(target.identityPath) : undefined;
      const existing = unique.find(
        (current) => current.kind === target.kind && resolve(current.path) === path,
      );

      if (existing) continue;

      unique.push({
        ...target,
        path,
        ...(identityPath !== undefined ? { identityPath } : {}),
      });
    }

    return unique;
  }

  function targetMatches(target: WatchTarget, changed: string): boolean {
    const targetPaths = new Set([
      ...(target.identityPath !== undefined ? [target.identityPath] : []),
      canonicalWatchPath(target.path, target.kind),
    ]);

    if (target.kind === "file")
      return [...targetPaths].some(
        (targetPath) => changed === targetPath || isWithin(changed, targetPath),
      );

    return [...targetPaths].some(
      (targetPath) => isWithin(targetPath, changed) || isWithin(changed, targetPath),
    );
  }

  function isMissingWatchPath(error: unknown): boolean {
    return (
      isMissingFile(error) ||
      (typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error.code === "ENOTDIR" || error.code === "ENOENT"))
    );
  }

  function closeDependencyWatchers(): readonly unknown[] {
    const registrations = [...dependencyWatchers.values()];
    const failures: unknown[] = [];

    dependencyWatchers.clear();

    for (const registration of registrations) {
      try {
        registration.watcher.close();
      } catch (error) {
        failures.push(error);
      }
    }

    return Object.freeze(failures);
  }

  function closeWatcher(registration: WatcherRegistration): void {
    try {
      registration.watcher.close();
    } catch {
      // A retired watcher must not interrupt replacement or shutdown.
    }
  }

  function reportWatchError(error: unknown): void {
    try {
      report(String(error));
    } catch {
      // A reporting callback must not change which watch set is active.
    }
  }

  function rememberDevelopmentRoot(host: ApplicationHost): void {
    const root = host.mount.assetPath;

    developmentRoots.set(
      root,
      new Blob([developmentClientSource(root)], { type: "text/javascript; charset=utf-8" }),
    );
  }

  rememberDevelopmentRoot(published.host);

  function publish(message: unknown): void {
    for (const [client, connection] of clients) {
      try {
        // EventSource retains the previous ID unless this frame explicitly clears it.
        const prefix = managedConnectionRoots.has(connection) ? "" : "id:\n";

        client.enqueue(encoder.encode(prefix + "data: " + JSON.stringify(message) + "\n\n"));
      } catch {
        closeClient(client);
      }
    }
  }

  function publishPerConnection(
    message: (connection: string) => unknown,
    styleTransition?: { readonly base: DevPublicationId; readonly candidate: DevPublicationId },
  ): void {
    for (const [client, connection] of clients) {
      if (managedConnectionRoots.has(connection)) continue;

      try {
        const id = styleTransition
          ? "id: " +
            JSON.stringify({
              protocolVersion: LEGACY_DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION,
              connection,
              ...styleTransition,
            }) +
            "\n"
          : "id:\n";

        client.enqueue(
          encoder.encode(id + "data: " + JSON.stringify(message(connection)) + "\n\n"),
        );
      } catch {
        closeClient(client);
      }
    }
  }

  function closeClient(client: ReadableStreamDefaultController<Uint8Array>): void {
    const connection = clients.get(client);

    clients.delete(client);

    if (connection !== undefined) activeConnections.delete(connection);

    for (const root of managedDocumentRoots.values())
      if (root.connection === connection && root.eventController === client)
        root.eventController = undefined;
  }

  function sameManagedResourceBytes(
    left: ManagedDevelopmentOutputObservation["resources"][number],
    right: ManagedDevelopmentOutputObservation["resources"][number],
  ): boolean {
    return (
      left.url === right.url &&
      left.artifactPath === right.artifactPath &&
      left.mediaType === right.mediaType &&
      left.servedBytes.byteLength === right.servedBytes.byteLength &&
      left.servedBytes.every((byte, index) => byte === right.servedBytes[index])
    );
  }

  function createManagedBrowserAttemptServing(
    receipt: ManagedBrowserMainReceipt,
    host: ApplicationHost,
  ): ManagedBrowserAttemptServing | undefined {
    const observation = receipt.workerObservation;
    const attemptId = receipt.assetAttemptId;
    const sites = receipt.nativeImportSites;

    if (!observation || !sites?.length || observation.assetAttemptId !== attemptId)
      return undefined;

    const resourcesByHref = new Map<
      string,
      ManagedDevelopmentOutputObservation["resources"][number]
    >();

    for (const site of sites) {
      const matches = observation.sourceRows.flatMap((row) =>
        row.sites.filter((sourceSite) => sourceSite.nativeSiteId === site.siteId),
      );

      if (matches.length !== 1) return undefined;

      const sourceSite = matches[0]!;
      const resource = observation.resources[sourceSite.resourceIndex];

      if (
        !resource ||
        resource.url !== site.href ||
        resource.assetAttemptId !== attemptId ||
        sourceSite.resourceOriginKey !== resource.resourceOriginKey
      )
        return undefined;

      const previous = resourcesByHref.get(site.href);

      if (previous && !sameManagedResourceBytes(previous, resource)) return undefined;
      resourcesByHref.set(site.href, resource);
    }

    return {
      assetAttemptId: attemptId,
      receipt,
      host,
      resourcesByHref,
      roots: new Set(),
      current: false,
    };
  }

  function managedBrowserAttemptServingFor(
    receipt: ManagedBrowserMainReceipt,
    host: ApplicationHost,
  ): ManagedBrowserAttemptServing | undefined {
    const attemptId = receipt.assetAttemptId;
    const existing = managedBrowserAttemptServings.get(attemptId);

    if (existing) {
      if (existing.receipt !== receipt || existing.host !== host) return undefined;
      existing.current = true;
      return existing;
    }

    const serving = createManagedBrowserAttemptServing(receipt, host);

    if (!serving) return undefined;
    serving.current = true;
    managedBrowserAttemptServings.set(attemptId, serving);
    return serving;
  }

  function rootHasManagedAttemptWork(
    root: ManagedDevelopmentDocumentRoot,
    attemptId: string,
  ): boolean {
    if (root.ended) return false;
    if (root.acceptedAttemptId === attemptId) return true;

    if (
      [...root.offers.values()].some(
        (offer) => offer.assetAttemptId === attemptId && offer.outcome === undefined,
      )
    )
      return true;

    if ([...root.imports.values()].some((use) => use.assetAttemptId === attemptId && !use.settled))
      return true;

    return [...root.owners.values()].some((owner) => {
      const membership = owner.memberships.get(attemptId);

      return Boolean(
        membership &&
        (!membership.retired ||
          (membership.disposition !== "not-started" && membership.disposition !== "settled")),
      );
    });
  }

  function releaseManagedAttemptIfUnowned(
    root: ManagedDevelopmentDocumentRoot,
    attemptId: string,
  ): void {
    if (rootHasManagedAttemptWork(root, attemptId)) return;

    root.attempts.delete(attemptId);
    root.attemptPublications.delete(attemptId);
    const serving = managedBrowserAttemptServings.get(attemptId);

    if (!serving) return;
    serving.roots.delete(root.root);

    if (!serving.current && serving.roots.size === 0)
      managedBrowserAttemptServings.delete(attemptId);
  }

  function retainedManagedImportSites(
    root: ManagedDevelopmentDocumentRoot,
    attemptId: string,
  ): readonly ManagedRuntimeNativeImportSite[] | undefined {
    if (attemptId === root.initialAssetAttemptId) return root.initialization?.nativeImportSites;
    return [...root.offers.values()].find((offer) => offer.assetAttemptId === attemptId)
      ?.nativeImportSites;
  }

  async function serveManagedBrowserImport(request: Request): Promise<Response | undefined> {
    const href = new URL(request.url).href;
    const pending: {
      readonly attemptId: string;
      readonly resource: ManagedDevelopmentOutputObservation["resources"][number];
    }[] = [];

    for (const root of managedDocumentRoots.values()) {
      if (root.ended) continue;

      for (const use of root.imports.values()) {
        if (use.settled) continue;
        const site = retainedManagedImportSites(root, use.assetAttemptId)?.find(
          (candidate) =>
            candidate.siteId === use.siteId &&
            candidate.href === href &&
            candidate.assetAttemptId === use.assetAttemptId,
        );

        if (!site) continue;

        const serving = managedBrowserAttemptServings.get(use.assetAttemptId);
        const resource = serving?.resourcesByHref.get(href);

        if (!serving || !resource || !serving.roots.has(root.root))
          return new Response(null, { status: 409, headers: { "cache-control": "no-store" } });

        pending.push({ attemptId: use.assetAttemptId, resource });
      }
    }

    if (pending.length === 0) return undefined;
    const expected = pending[0]!.resource;

    if (pending.some(({ resource }) => !sameManagedResourceBytes(expected, resource)))
      return new Response(null, { status: 409, headers: { "cache-control": "no-store" } });

    if (request.method !== "GET" && request.method !== "HEAD")
      return (
        managedBrowserAttemptServings.get(pending[0]!.attemptId)?.host.handle(request) ??
        new Response(null, { status: 409, headers: { "cache-control": "no-store" } })
      );

    const serving = managedBrowserAttemptServings.get(pending[0]!.attemptId);
    const response = serving?.host.handle(request);

    if (!response)
      return new Response(null, { status: 409, headers: { "cache-control": "no-store" } });

    if (
      response.headers.get("content-type") !== expected.mediaType ||
      response.headers.get("content-length") !== String(expected.servedBytes.byteLength)
    )
      return new Response(null, { status: 409, headers: { "cache-control": "no-store" } });

    return response;
  }

  function createManagedDocumentRoot(
    current: PublishedDevelopmentRevision,
    assetRoot: string,
    documentOrigin: string,
  ): ManagedDevelopmentDocumentRoot | undefined {
    const receipt = current.managedBrowserReceipt;
    const observation = receipt?.workerObservation;
    const attemptId = observation?.assetAttemptId;
    const nativeImportSites = receipt?.nativeImportSites;

    if (
      !receipt ||
      receipt.legacyResult.kind !== "issued" ||
      !observation ||
      !nativeImportSites ||
      nativeImportSites.length === 0 ||
      !attemptId ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(attemptId) ||
      receipt.assetAttemptId !== attemptId ||
      receipt.hostingObservation.assetAttemptId !== attemptId ||
      receipt.hostingObservation.host !== current.host ||
      !nativeImportSites.some((site) => site.siteId === observation.definitionsImportSiteId) ||
      nativeImportSites.some((site) => site.assetAttemptId !== attemptId)
    )
      return undefined;

    const rootId = randomUUID();

    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(rootId) ||
      usedManagedDocumentRootIds.has(rootId)
    )
      throw new TypeError("Managed development document root identity was invalid or already used");

    usedManagedDocumentRootIds.add(rootId);
    const documentBase = new URL("/", documentOrigin).href;
    const eventsURL = new URL(`${assetRoot}/events`, documentBase);

    eventsURL.searchParams.set("root", rootId);
    const controlURL = new URL(`${assetRoot}/control`, documentBase);

    controlURL.searchParams.set("root", rootId);

    if (eventsURL.origin !== controlURL.origin || eventsURL.origin !== new URL(documentBase).origin)
      return undefined;

    const serving = managedBrowserAttemptServingFor(receipt, current.host);

    if (!serving) return undefined;

    const initialization: ManagedCompatibleDevelopmentInitialization = Object.freeze({
      kind: "compatible",
      root: rootId,
      initialAssetAttemptId: attemptId,
      nativeImportSites: Object.freeze(nativeImportSites.map((site) => Object.freeze({ ...site }))),
      eventsURL: eventsURL.href,
      controlURL: controlURL.href,
      publication: current.publication,
      facts: receipt.legacyResult.facts,
      runtimeEntry: Object.freeze({
        asset: receipt.legacyResult.runtimeClosure.entry.artifactPath,
        closureHash: receipt.legacyResult.runtimeClosure.closureHash,
      }),
    });

    const root: ManagedDevelopmentDocumentRoot = {
      root: rootId,
      assetRoot,
      initialization,
      initialAssetAttemptId: attemptId,
      initialPublication: current.publication,
      offers: new Map(),
      attempts: new Set([attemptId]),
      attemptPublications: new Map([[attemptId, current.publication]]),
      acceptedAttemptId: attemptId,
      imports: new Map(),
      owners: new Map(),
      controlTail: { current: Promise.resolve() },
      acceptedPublication: current.publication,
      serverPublication: current.publication,
      registered: false,
      ended: false,
      lastSequence: 0,
      nextFence: 0,
    };

    return root;
  }

  function controlBytesEqual(left: Uint8Array, right: Uint8Array): boolean {
    if (left.byteLength !== right.byteLength) return false;

    for (let index = 0; index < left.byteLength; index++)
      if (left[index] !== right[index]) return false;

    return true;
  }

  function sendManagedRootEvent(
    root: ManagedDevelopmentDocumentRoot,
    payload: object,
    stylePlan?: ManagedDevelopmentStylePlan,
  ): boolean {
    const controller = root.eventController;
    const connection = root.connection;

    if (!controller || !connection || root.ended) return false;

    try {
      const message = {
        ...payload,
        protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
        root: root.root,
        connection,
      };
      const event =
        stylePlan === undefined
          ? message
          : { type: "style-revision", plan: stylePlan, hotUpdate: message };

      controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      return true;
    } catch {
      closeClient(controller);
      return false;
    }
  }

  function replayManagedRootEvents(root: ManagedDevelopmentDocumentRoot): void {
    if (!root.registered || root.ended) return;

    if (root.pendingRevoke) {
      sendManagedRootEvent(root, root.pendingRevoke);
      return;
    }

    if (
      root.pendingOffer &&
      sameDevelopmentPublication(root.pendingOffer.base, root.acceptedPublication) &&
      sameDevelopmentPublication(root.pendingOffer.candidate, root.serverPublication)
    ) {
      const retainedOffer = root.offers.get(root.pendingOffer.offer);
      const stylePlan =
        root.pendingOffer.kind === "candidate" ? retainedOffer?.stylePlan : undefined;

      if (root.pendingOffer.kind === "candidate" && stylePlan === undefined) return;

      sendManagedRootEvent(root, root.pendingOffer, stylePlan);
    }
  }

  function publishManagedDevelopmentRevision(
    priorPublication: DevPublicationId,
    nextPublication: DevPublicationId,
    epochChanged: boolean,
    capture: DevelopmentCapture,
    host: ApplicationHost,
    receipt: ManagedBrowserMainReceipt | undefined,
  ): void {
    const currentAttemptId = receipt?.assetAttemptId;

    for (const [attemptId, serving] of managedBrowserAttemptServings) {
      serving.current = attemptId === currentAttemptId;

      if (!serving.current && serving.roots.size === 0)
        managedBrowserAttemptServings.delete(attemptId);
    }

    for (const root of managedDocumentRoots.values()) {
      if (root.ended) continue;
      root.serverPublication = nextPublication;

      if (root.pendingOffer) {
        const previous = root.offers.get(root.pendingOffer.offer);

        root.pendingOffer = undefined;

        if (
          previous &&
          previous.outcome === undefined &&
          root.nextFence < Number.MAX_SAFE_INTEGER
        ) {
          root.nextFence++;
          root.pendingRevoke = Object.freeze({
            kind: "revoke",
            offer: previous.offer,
            base: previous.base,
            candidate: previous.candidate,
            fence: root.nextFence,
          });
        }
      }

      if (root.pendingRevoke !== undefined) {
        root.pendingOffer = undefined;
        replayManagedRootEvents(root);
        continue;
      }

      if (
        epochChanged ||
        !sameDevelopmentPublication(root.acceptedPublication, priorPublication) ||
        [...root.offers.values()].some((offer) => offer.outcome === undefined)
      ) {
        root.pendingOffer = undefined;

        if (root.registered)
          sendManagedRootEvent(root, { kind: "resynchronize", current: nextPublication });

        continue;
      }

      const assetAttemptId = receipt?.assetAttemptId;

      if (
        !assetAttemptId ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
          assetAttemptId,
        )
      ) {
        root.pendingOffer = undefined;

        if (root.registered)
          sendManagedRootEvent(root, { kind: "resynchronize", current: nextPublication });

        continue;
      }

      const definitions = capture.update.definitionsAssociation;
      const sites = receipt?.nativeImportSites;
      const observation = receipt?.workerObservation;
      const issued = receipt?.legacyResult;
      const candidateServing = receipt ? managedBrowserAttemptServingFor(receipt, host) : undefined;
      const generatedAssets = readResolvedGeneratedAssets(host.generatedAssets);
      const definitionsAsset = definitions?.entry;
      const definitionsImportSiteId = observation?.definitionsImportSiteId;
      const styleRevision = generatedAssets
        ? bindDevelopmentStyleRevision(capture.styleRevision, generatedAssets)
        : undefined;
      const completeCandidate = Boolean(
        styleRevision &&
        receipt &&
        receipt.hostingObservation.host === host &&
        issued?.kind === "issued" &&
        observation?.complete === true &&
        observation.unprovedReasons.length === 0 &&
        observation.assetAttemptId === assetAttemptId &&
        candidateServing &&
        ![...root.attempts].some((existingAttemptId) => {
          const existing = managedBrowserAttemptServings.get(existingAttemptId);

          if (!existing || !existing.roots.has(root.root)) return false;

          for (const [href, resource] of candidateServing.resourcesByHref) {
            const previous = existing.resourcesByHref.get(href);

            if (previous && !sameManagedResourceBytes(previous, resource)) return true;
          }

          return false;
        }) &&
        sites?.length &&
        definitionsAsset &&
        generatedAssets &&
        managedBrowserAssetUrl(definitionsAsset, generatedAssets, boundDevelopmentBase()) &&
        definitionsImportSiteId &&
        sites.some(
          (site) =>
            site.siteId === definitionsImportSiteId && site.assetAttemptId === assetAttemptId,
        ) &&
        sites.every((site) => site.assetAttemptId === assetAttemptId),
      );

      const base = root.acceptedPublication;
      let message: ManagedPendingDevelopmentOffer;

      if (
        completeCandidate &&
        candidateServing &&
        receipt?.legacyResult.kind === "issued" &&
        definitionsAsset &&
        observation?.definitionsImportSiteId &&
        sites &&
        styleRevision
      ) {
        const offer: ManagedDevelopmentOfferState = {
          offer: assetAttemptId,
          base,
          candidate: nextPublication,
          assetAttemptId,
          nativeImportSites: sites,
          stylePlan: styleRevision.plan,
        };

        if (root.offers.has(offer.offer)) {
          root.pendingOffer = undefined;

          if (root.registered)
            sendManagedRootEvent(root, { kind: "resynchronize", current: nextPublication });

          continue;
        }

        root.offers.set(offer.offer, offer);
        root.attempts.add(assetAttemptId);
        root.attemptPublications.set(assetAttemptId, nextPublication);
        candidateServing.roots.add(root.root);
        message = Object.freeze({
          protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
          root: root.root,
          connection: root.connection ?? "",
          offer: offer.offer,
          kind: "candidate",
          base,
          candidate: nextPublication,
          facts: receipt.legacyResult.facts,
          definitionsAsset,
          definitionsImportSiteId: observation.definitionsImportSiteId,
          nativeImportSites: sites,
        });
      } else {
        message = Object.freeze({
          protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
          root: root.root,
          connection: root.connection ?? "",
          offer: assetAttemptId,
          kind: "reload-only",
          base,
          candidate: nextPublication,
          reason: capture.update.reason,
        });
        root.offers.set(assetAttemptId, {
          offer: assetAttemptId,
          base,
          candidate: nextPublication,
          assetAttemptId,
          outcome: undefined,
        });
      }

      root.pendingOffer = message;
      if (root.registered) replayManagedRootEvents(root);
    }
  }

  function managedMembershipAttempt(
    root: ManagedDevelopmentDocumentRoot,
    membership: {
      readonly kind: "initial" | "offer";
      readonly assetAttemptId?: string;
      readonly installedPublication?: DevPublicationId;
      readonly offer?: string;
      readonly base?: DevPublicationId;
      readonly candidate?: DevPublicationId;
    },
  ): string | undefined {
    if (membership.kind === "initial") {
      const attemptId = membership.assetAttemptId;
      const publication = attemptId ? root.attemptPublications.get(attemptId) : undefined;

      return attemptId &&
        publication &&
        membership.installedPublication &&
        sameDevelopmentPublication(publication, membership.installedPublication)
        ? attemptId
        : undefined;
    }

    const offer = membership.offer ? root.offers.get(membership.offer) : undefined;

    return offer &&
      membership.base &&
      membership.candidate &&
      sameDevelopmentPublication(offer.base, membership.base) &&
      sameDevelopmentPublication(offer.candidate, membership.candidate)
      ? offer.assetAttemptId
      : undefined;
  }

  function applyManagedControlObservation(
    root: ManagedDevelopmentDocumentRoot,
    observation: DevelopmentControlObservationV6,
  ): boolean {
    if (root.ended) return false;

    if (!root.registered && observation.kind !== "root-mounted") return false;

    if (observation.kind === "root-mounted") {
      if (
        root.registered ||
        observation.assetAttemptId !== root.initialAssetAttemptId ||
        !sameDevelopmentPublication(observation.installedPublication, root.initialPublication)
      )
        return false;

      root.registered = true;
      replayManagedRootEvents(root);
      return true;
    }

    if (observation.kind === "offer-result") {
      const offer = root.offers.get(observation.offer);
      const pendingRevoke = root.pendingRevoke;
      const matchesPendingRevoke =
        pendingRevoke !== undefined &&
        pendingRevoke.offer === observation.offer &&
        sameDevelopmentPublication(pendingRevoke.base, observation.base) &&
        sameDevelopmentPublication(pendingRevoke.candidate, observation.candidate) &&
        Number.isSafeInteger(pendingRevoke.fence) &&
        pendingRevoke.fence > 0 &&
        observation.fence !== undefined &&
        Number.isSafeInteger(observation.fence) &&
        observation.fence > 0 &&
        pendingRevoke.fence === observation.fence;

      if (
        !offer ||
        !offer.nativeImportSites ||
        !sameDevelopmentPublication(offer.base, observation.base) ||
        !sameDevelopmentPublication(offer.candidate, observation.candidate) ||
        (observation.fence !== undefined && !matchesPendingRevoke)
      )
        return false;

      if (offer.outcome !== undefined) {
        if (
          !matchesPendingRevoke ||
          offer.outcome !== observation.decision ||
          offer.installedPublication === undefined ||
          !sameDevelopmentPublication(offer.installedPublication, observation.installedPublication)
        )
          return false;

        root.pendingRevoke = undefined;

        if (
          !sameDevelopmentPublication(root.acceptedPublication, root.serverPublication) &&
          root.registered
        )
          sendManagedRootEvent(root, { kind: "resynchronize", current: root.serverPublication });

        return true;
      }

      if (
        (observation.decision === "installed" &&
          !sameDevelopmentPublication(observation.installedPublication, offer.candidate)) ||
        (!sameDevelopmentPublication(observation.installedPublication, offer.base) &&
          !sameDevelopmentPublication(observation.installedPublication, offer.candidate))
      )
        return false;

      const previousAttemptId = root.acceptedAttemptId;

      offer.outcome = observation.decision;
      offer.installedPublication = observation.installedPublication;
      root.acceptedPublication = observation.installedPublication;

      if (sameDevelopmentPublication(observation.installedPublication, offer.candidate))
        root.acceptedAttemptId = offer.assetAttemptId;

      if (root.pendingOffer?.offer === offer.offer) root.pendingOffer = undefined;
      if (matchesPendingRevoke) root.pendingRevoke = undefined;

      if (
        root.pendingRevoke === undefined &&
        !sameDevelopmentPublication(root.acceptedPublication, root.serverPublication) &&
        root.registered
      )
        sendManagedRootEvent(root, { kind: "resynchronize", current: root.serverPublication });

      releaseManagedAttemptIfUnowned(root, offer.assetAttemptId);
      releaseManagedAttemptIfUnowned(root, previousAttemptId);
      return true;
    }

    if (observation.kind === "import-started") {
      if (!root.attempts.has(observation.assetAttemptId) || root.imports.has(observation.importId))
        return false;

      const sites =
        observation.assetAttemptId === root.initialAssetAttemptId
          ? root.initialization?.nativeImportSites
          : [...root.offers.values()].find(
              (offer) => offer.assetAttemptId === observation.assetAttemptId,
            )?.nativeImportSites;
      const matches =
        sites?.filter(
          (site) =>
            site.siteId === observation.siteId &&
            site.href === observation.href &&
            site.assetAttemptId === observation.assetAttemptId,
        ) ?? [];

      if (matches.length !== 1) return false;
      const serving = managedBrowserAttemptServings.get(observation.assetAttemptId);

      if (
        !serving ||
        !serving.roots.has(root.root) ||
        !serving.resourcesByHref.has(observation.href)
      )
        return false;

      root.imports.set(observation.importId, {
        assetAttemptId: observation.assetAttemptId,
        siteId: observation.siteId,
        settled: false,
      });
      return true;
    }

    if (observation.kind === "import-settled") {
      const use = root.imports.get(observation.importId);

      if (!use || use.settled || use.assetAttemptId !== observation.assetAttemptId) return false;
      use.settled = true;
      releaseManagedAttemptIfUnowned(root, use.assetAttemptId);
      return true;
    }

    if (observation.kind === "owner-register") {
      const attemptId = managedMembershipAttempt(root, observation.membership);
      const serving = attemptId ? managedBrowserAttemptServings.get(attemptId) : undefined;

      if (!attemptId || !serving?.roots.has(root.root) || root.owners.has(observation.ownerId))
        return false;

      root.owners.set(observation.ownerId, {
        ownerKind: observation.ownerKind,
        memberships: new Map([[attemptId, { retired: false }]]),
      });
      return true;
    }

    if (observation.kind === "owner-membership") {
      const owner = root.owners.get(observation.ownerId);
      const attemptId = managedMembershipAttempt(root, observation.membership);
      const serving = attemptId ? managedBrowserAttemptServings.get(attemptId) : undefined;

      if (
        !owner ||
        owner.ownerKind !== observation.ownerKind ||
        !attemptId ||
        !serving?.roots.has(root.root) ||
        owner.memberships.has(attemptId)
      )
        return false;

      owner.memberships.set(attemptId, { retired: false });
      return true;
    }

    if (observation.kind === "cleanup-disposition") {
      const owner = root.owners.get(observation.ownerId);
      const membership = owner?.memberships.get(observation.assetAttemptId);

      if (!owner || owner.ownerKind !== observation.ownerKind || !membership || membership.retired)
        return false;

      if (
        membership.disposition === "settled" ||
        membership.disposition === "incomplete" ||
        (membership.disposition === "pending" && observation.disposition === "not-started")
      )
        return false;

      membership.disposition = observation.disposition;
      return true;
    }

    if (observation.kind === "membership-retired") {
      const owner = root.owners.get(observation.ownerId);
      const membership = owner?.memberships.get(observation.assetAttemptId);

      if (
        !owner ||
        owner.ownerKind !== observation.ownerKind ||
        !membership ||
        membership.retired ||
        (membership.disposition !== "not-started" && membership.disposition !== "settled")
      )
        return false;

      membership.retired = true;
      releaseManagedAttemptIfUnowned(root, observation.assetAttemptId);
      return true;
    }

    if (observation.kind === "root-ended") {
      if (
        observation.initialAssetAttemptId !== root.initialAssetAttemptId ||
        (observation.installedPublication !== null &&
          !sameDevelopmentPublication(
            observation.installedPublication,
            root.acceptedPublication,
          )) ||
        [...root.imports.values()].some((use) => !use.settled) ||
        [...root.owners.values()].some((owner) =>
          [...owner.memberships.values()].some(
            (membership) =>
              !membership.retired ||
              (membership.disposition !== "not-started" && membership.disposition !== "settled"),
          ),
        ) ||
        [...root.offers.values()].some(
          (offer) => offer.nativeImportSites !== undefined && offer.outcome === undefined,
        )
      )
        return false;

      root.ended = true;

      for (const attemptId of Array.from(root.attempts))
        releaseManagedAttemptIfUnowned(root, attemptId);

      root.pendingOffer = undefined;
      root.pendingRevoke = undefined;
      root.eventController = undefined;
      root.initialization = undefined;
      root.offers.clear();
      root.attempts.clear();
      root.attemptPublications.clear();
      root.imports.clear();
      root.owners.clear();
      if (root.connection) activeConnections.delete(root.connection);
      return true;
    }

    return false;
  }

  async function acceptManagedControlPost(
    request: Request,
    url: URL,
    assetRoot: string,
  ): Promise<Response> {
    if (request.headers.get("origin") !== url.origin)
      return new Response("Forbidden origin", { status: 403 });

    const rootIds = url.searchParams.getAll("root");
    const rootId = rootIds[0];
    const root = rootId ? managedDocumentRoots.get(rootId) : undefined;

    if (!root || rootIds.length !== 1 || root.assetRoot !== assetRoot)
      return new Response("Unknown managed development root", { status: 404 });

    let bytes: Uint8Array | undefined;

    try {
      bytes = await readBoundedDevelopmentControlBody(request, DEVELOPMENT_CONTROL_POST_MAX_BYTES);
    } catch {
      return new Response("Invalid development control body", { status: 400 });
    }

    if (!bytes) return new Response("Development control body is too large", { status: 413 });

    const observation = decodeDevelopmentControlObservationBytes(bytes);

    if (
      !observation ||
      observation.root !== root.root ||
      !root.connection ||
      observation.connection !== root.connection ||
      managedConnectionRoots.get(observation.connection) !== root
    )
      return new Response("Invalid managed development observation", { status: 400 });

    const acknowledgement = {
      protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
      root: root.root,
      connection: observation.connection,
      acknowledgedSequence: observation.sequence,
    } satisfies DevelopmentControlAckV6;
    const acknowledgementBytes = encoder.encode(JSON.stringify(acknowledgement));

    if (acknowledgementBytes.byteLength > DEVELOPMENT_CONTROL_ACK_MAX_BYTES)
      return new Response("Development control acknowledgement is too large", { status: 413 });

    const replayRecord: Record<string, unknown> = { ...observation };

    delete replayRecord.connection;
    const replayBytes = encoder.encode(JSON.stringify(replayRecord));

    const prior = root.controlTail.current;
    const operation = prior.then(() => {
      if (observation.sequence === root.lastSequence) {
        return (
          root.lastObservationBytes !== undefined &&
          controlBytesEqual(root.lastObservationBytes, replayBytes)
        );
      }

      if (root.ended) return false;
      if (observation.sequence !== root.lastSequence + 1) return false;
      if (!applyManagedControlObservation(root, observation)) return false;

      root.lastSequence = observation.sequence;
      root.lastObservationBytes = new Uint8Array(replayBytes);
      return true;
    });

    root.controlTail.current = operation.then(
      () => undefined,
      () => undefined,
    );

    let accepted = false;

    try {
      accepted = await operation;
    } catch {
      accepted = false;
    }

    if (!accepted)
      return new Response("Managed development observation was not admitted", { status: 409 });

    return new Response(acknowledgementBytes, {
      headers: { "cache-control": "no-store", "content-type": "application/json; charset=utf-8" },
    });
  }

  function watchDependencies(
    candidate: Pick<BrowserBuild, "sources" | "watch">,
    failed: readonly DevelopmentWatchEntry[],
    isCurrent: () => boolean = () => !closed,
  ): WatchInstallResult {
    if (!isCurrent()) return { installed: false, coverageExpanded: false };

    const sourceRoot = join(root, "src");
    const publicRoot = join(root, "public");
    const directories = new Map<
      string,
      {
        recursive: boolean;
        device: bigint;
        inode: bigint;
        parentDevice: bigint;
        parentInode: bigint;
        identityAvailable: boolean;
        targets: WatchTarget[];
      }
    >();
    const nextMissing = new Set<string>();
    const newlyMissing = new Set<string>();

    for (const target of scopedWatchTargets({ kind: "directory", path: publicRoot }))
      addWatchTarget(target, target.kind === "directory", false);

    const sourceTargets = scopedWatchTargets({ kind: "directory", path: sourceRoot });

    for (const target of sourceTargets) addWatchTarget(target, target.kind === "directory", false);

    const sourceRootContent = sourceTargets.find((target) => target.kind === "directory");
    const sourceRootIdentity = sourceRootContent?.identityPath;
    const sourceRootCovered =
      sourceRootIdentity !== undefined && directories.get(sourceRootIdentity)?.recursive === true;

    for (const directory of candidate.sources.map(dirname)) {
      const targets = scopedWatchTargets({ kind: "directory", path: directory });
      const coveredBySourceWatcher =
        sourceRootCovered &&
        sourceRootIdentity !== undefined &&
        targets.every((target) =>
          isWithin(
            sourceRootIdentity,
            target.identityPath ?? canonicalWatchPath(target.path, target.kind),
          ),
        );

      if (coveredBySourceWatcher) continue;

      for (const target of targets) {
        if (target.kind === "directory" && target.identityPath === canonicalProjectRoot) continue;

        addWatchTarget(target, false);
      }
    }

    for (const item of [...(candidate.watch ?? []), ...failed]) {
      const target: WatchTarget =
        item.kind === "file"
          ? { kind: "file", path: item.file }
          : { kind: "directory", path: item.dir };

      for (const scopedTarget of scopedWatchTargets(target))
        addWatchTarget(scopedTarget, scopedTarget.kind === "directory");
    }

    function addWatchTarget(target: WatchTarget, recursive: boolean, reportMissing = true): void {
      const scopedTargets = scopedWatchTargets(target);
      const currentTarget = scopedTargets.find(
        (scoped) => scoped.kind === target.kind && resolve(scoped.path) === resolve(target.path),
      );

      if (!currentTarget) {
        for (const scoped of scopedTargets)
          addScopedWatchTarget(scoped, scoped.kind === "directory", reportMissing);

        return;
      }

      addScopedWatchTarget(currentTarget, recursive, reportMissing);
    }

    function addScopedWatchTarget(
      target: WatchTarget,
      recursive: boolean,
      reportMissing: boolean,
    ): void {
      if (target.kind === "file") {
        const identityPath = target.identityPath ?? canonicalWatchPath(target.path, "file");

        addDirectory(
          dirname(identityPath),
          false,
          { ...target, path: identityPath, identityPath },
          reportMissing,
        );
        return;
      }

      const identityPath = target.identityPath ?? canonicalWatchPath(target.path, "directory");

      if (identityPath !== canonicalProjectRoot) {
        const entryPath = target.path;
        const entryIdentityPath = canonicalWatchPath(entryPath, "file");

        addDirectory(
          dirname(entryIdentityPath),
          false,
          { kind: "file", path: entryIdentityPath, identityPath: entryIdentityPath },
          reportMissing,
        );
      }

      addDirectory(
        identityPath,
        recursive && identityPath !== canonicalProjectRoot,
        { ...target, path: identityPath, identityPath },
        reportMissing,
      );
    }

    function addDirectory(
      directory: string,
      recursive: boolean,
      target: WatchTarget,
      reportMissing = true,
    ): void {
      const safeTarget = scopedWatchTargets(target).some(
        (scoped) => scoped.kind === target.kind && resolve(scoped.path) === resolve(target.path),
      );

      if (!safeTarget) return;

      let ancestor = resolve(directory);
      const requestedDirectory = resolve(directory);

      for (;;) {
        let canonical: string | undefined;

        try {
          const resolvedAncestor = realpathSync(ancestor);

          const stats = lstatSync(resolvedAncestor, { bigint: true });

          if (stats.isDirectory()) {
            canonical = resolvedAncestor;
            const parentStats = lstatSync(dirname(canonical), { bigint: true });
            const targets = directories.get(canonical)?.targets ?? [];
            const targetPath = resolve(target.path);
            const targetIdentity =
              target.identityPath ?? canonicalWatchPath(targetPath, target.kind);

            const existingTarget = targets.find(
              (current) => current.kind === target.kind && resolve(current.path) === targetPath,
            );

            if (existingTarget) {
              const index = targets.indexOf(existingTarget);

              targets[index] = { ...target, path: targetPath, identityPath: targetIdentity };
            } else targets.push({ ...target, path: targetPath, identityPath: targetIdentity });

            directories.set(canonical, {
              recursive:
                (ancestor === requestedDirectory && recursive) ||
                directories.get(canonical)?.recursive === true,
              device: stats.dev,
              inode: stats.ino,
              parentDevice: parentStats.dev,
              parentInode: parentStats.ino,
              identityAvailable: !sameFileIdentity(stats, parentStats),
              targets,
            });
          }
        } catch (error) {
          if (!isMissingWatchPath(error)) throw error;
        }

        if (canonical !== undefined) {
          if (ancestor === requestedDirectory) nextMissing.delete(requestedDirectory);
          else {
            nextMissing.add(requestedDirectory);

            if (reportMissing && !missingDirectories.has(requestedDirectory))
              newlyMissing.add(requestedDirectory);
          }

          return;
        }

        const parent = dirname(ancestor);

        if (parent === ancestor)
          throw new Error(`Unable to find a directory to watch for ${directory}`);

        ancestor = parent;
      }
    }

    function sameWatchIdentity(
      existing: WatcherRegistration,
      requested: {
        device: bigint;
        inode: bigint;
        parentDevice: bigint;
        parentInode: bigint;
        identityAvailable: boolean;
      },
    ): boolean {
      return (
        existing.identityAvailable === requested.identityAvailable &&
        existing.device === requested.device &&
        existing.inode === requested.inode &&
        existing.parentDevice === requested.parentDevice &&
        existing.parentInode === requested.parentInode
      );
    }

    function targetIsDirectory(target: WatchTarget): boolean {
      if (target.kind !== "directory") return false;

      try {
        return statSync(target.identityPath ?? target.path, { bigint: true }).isDirectory();
      } catch (error) {
        if (isMissingWatchPath(error)) return false;

        throw error;
      }
    }

    function targetEntryExists(target: WatchTarget): boolean {
      try {
        lstatSync(target.identityPath ?? target.path, { bigint: true });

        return true;
      } catch (error) {
        if (isMissingWatchPath(error)) return false;

        throw error;
      }
    }

    function registrationCoversTarget(
      directory: string,
      registration: WatcherRegistration,
      requestedDirectory: string,
      target: WatchTarget,
      recursive: boolean,
    ): boolean {
      const targetPath = resolve(target.identityPath ?? target.path);
      const targetIsPresentDirectory = targetIsDirectory(target);
      const filterCoversTarget = registration.targets.some((current) => {
        const currentPath = resolve(current.identityPath ?? current.path);

        return current.kind === "file"
          ? target.kind === "file" && currentPath === targetPath
          : isWithin(currentPath, targetPath);
      });

      if (!filterCoversTarget) return false;
      if (registration.recursive && isWithin(directory, targetPath)) return true;

      if (
        !targetEntryExists(target) &&
        directory === requestedDirectory &&
        (!recursive || registration.recursive) &&
        registration.targets.some(
          (current) =>
            current.kind === target.kind &&
            resolve(current.identityPath ?? current.path) === targetPath,
        )
      )
        return true;

      if (target.kind === "file") return dirname(targetPath) === directory;

      if (targetIsPresentDirectory)
        return directory === targetPath && (!recursive || registration.recursive);

      return directory === dirname(targetPath);
    }

    let coverageExpanded = false;

    for (const [directory, requested] of directories) {
      const existing = dependencyWatchers.get(directory);

      if (existing && !sameWatchIdentity(existing, requested)) coverageExpanded = true;

      for (const target of requested.targets) {
        const targetRecursive =
          target.kind === "directory" && requested.recursive && targetIsDirectory(target);
        const alreadyCovered = [...dependencyWatchers].some(([activeDirectory, registration]) =>
          registrationCoversTarget(
            activeDirectory,
            registration,
            directory,
            target,
            targetRecursive,
          ),
        );

        if (!alreadyCovered) coverageExpanded = true;
      }
    }

    const nextWatchers = new Map<string, WatcherRegistration>();
    const additions = new Set<WatcherRegistration>();

    try {
      for (const [directory, requested] of directories) {
        const existing = dependencyWatchers.get(directory);

        if (
          existing &&
          existing.recursive === requested.recursive &&
          existing.identityAvailable &&
          requested.identityAvailable &&
          sameWatchIdentity(existing, requested)
        ) {
          nextWatchers.set(directory, existing);
          continue;
        }

        let registration: WatcherRegistration | undefined;
        const watcher = watch(directory, { recursive: requested.recursive }, (_event, filename) => {
          if (!registration || dependencyWatchers.get(directory) !== registration) return;

          if (filename === null) {
            rebuild();
            return;
          }

          try {
            const changed = canonicalWatchPath(resolve(directory, filename.toString()), "file");

            if (registration.targets.some((target) => targetMatches(target, changed))) rebuild();
          } catch {
            rebuild();
          }
        });

        registration = {
          watcher,
          recursive: requested.recursive,
          device: requested.device,
          inode: requested.inode,
          parentDevice: requested.parentDevice,
          parentInode: requested.parentInode,
          identityAvailable: requested.identityAvailable,
          targets: requested.targets,
        };
        additions.add(registration);
        nextWatchers.set(directory, registration);
      }

      for (const directory of newlyMissing) {
        try {
          report(`Development watch directory is missing: ${directory}; watching for its creation`);
        } catch {
          // Reporting a missing directory must not invalidate the installed watch set.
        }
      }

      if (!isCurrent()) {
        for (const registration of additions) closeWatcher(registration);

        return { installed: false, coverageExpanded: false };
      }

      for (const [directory, requested] of directories) {
        const registration = nextWatchers.get(directory)!;

        registration.targets = requested.targets;
      }

      const previousWatchers = [...dependencyWatchers.values()];

      dependencyWatchers.clear();

      for (const [directory, registration] of nextWatchers)
        dependencyWatchers.set(directory, registration);

      const retainedWatchers = new Set(nextWatchers.values());

      for (const registration of previousWatchers)
        if (!retainedWatchers.has(registration)) closeWatcher(registration);

      missingDirectories.clear();

      for (const directory of nextMissing) missingDirectories.add(directory);

      return { installed: true, coverageExpanded };
    } catch (error) {
      for (const registration of additions) closeWatcher(registration);

      throw error;
    }
  }

  function rebuild(): void {
    if (closed) return;

    pending = true;

    if (building) {
      buildAbort?.abort();

      return;
    }

    building = (async () => {
      while (pending && !closed) {
        pending = false;
        const controller = new AbortController();

        buildAbort = controller;
        let candidateLease: DevelopmentSsrAttemptLease | undefined;
        let candidateBuildForBudget: BrowserBuild | undefined;
        let candidateWatchPlan: Pick<BrowserBuild, "sources"> & {
          readonly watch: readonly DevelopmentWatchEntry[];
        } = {
          sources: uniqueDevelopmentSourcePaths([...build.sources, ...failedWatchSources]),
          watch: uniqueDevelopmentWatchEntries([
            ...(build.watch ?? []),
            ...failedWatchDependencies,
          ]),
        };
        let candidateAttemptWatches = uniqueDevelopmentWatchEntries([
          ...failedWatchDependencies,
          ...[...recoveryAttemptLeases].flatMap((lease) => lease.watches),
        ]);
        let candidateWatchCoverageInstalled = false;
        const candidateRecoveryWatches = (
          declared: readonly DevelopmentWatchEntry[] = [],
        ): {
          readonly sources: readonly string[];
          readonly watches: readonly DevelopmentWatchEntry[];
        } => ({
          sources: uniqueDevelopmentSourcePaths(candidateWatchPlan.sources),
          watches: uniqueDevelopmentWatchEntries([
            ...candidateWatchPlan.watch,
            ...candidateAttemptWatches,
            ...[...recoveryAttemptLeases].flatMap((lease) => lease.watches),
            ...declared,
          ]),
        });

        try {
          const candidate = await prepare(controller.signal);

          candidateBuildForBudget = candidate;
          candidateLease = preparedBrowserLease;
          preparedBrowserLease = undefined;
          candidateWatchPlan = {
            sources: uniqueDevelopmentSourcePaths([
              ...candidateWatchPlan.sources,
              ...candidate.sources,
            ]),
            watch: uniqueDevelopmentWatchEntries([
              ...candidateWatchPlan.watch,
              ...(candidate.watch ?? []),
            ]),
          };
          const attemptWatches = uniqueDevelopmentWatchEntries([
            ...candidateAttemptWatches,
            ...[...recoveryAttemptLeases].flatMap((lease) => lease.watches),
            ...(candidateLease?.watches ?? []),
          ]);

          candidateAttemptWatches = attemptWatches;
          const removed = new Set(published.sourceFiles.filter((source) => !existsSync(source)));
          const ownership = published.dependencies;
          const reloadAll = ownership?.shared.some((source) => removed.has(source)) ?? false;
          const routeIds =
            ownership?.routes
              .filter((route) => route.sources.some((source) => removed.has(source)))
              .map((route) => route.routeId) ?? [];
          const retainedSources = new Set([
            ...(reloadAll ? [] : (ownership?.shared ?? [])),
            ...(ownership?.routes
              .filter((route) => !reloadAll && !routeIds.includes(route.routeId))
              .flatMap((route) => route.sources) ?? []),
          ]);
          const retire = new Set(
            Object.entries(ownership?.assets ?? {})
              .filter(
                ([, sources]) =>
                  sources.some((source) => removed.has(source)) &&
                  !sources.some((source) => retainedSources.has(source)),
              )
              .map(([path]) => path),
          );
          const styleOnly =
            build.styleRevision &&
            candidate.styleRevision &&
            build.styleRevision.semanticKey === candidate.styleRevision.semanticKey;
          const capture = await developmentCapture(
            candidate,
            styleOnly ? published : undefined,
            retire,
            workerUpdateReader?.(candidate),
          );
          const managedStage = managedBrowserHostStages.get(candidate);
          const { host, buildIdentity } = await createDevelopmentHost(capture, managedStage?.host);
          const fingerprint = developmentFingerprint(candidate, capture.hosting);
          const candidateReceipt = managedBrowserMainReceipts.get(candidate);
          const previousReceipt = published.managedBrowserReceipt;
          let completeManagedObservationMatch = false;

          if (
            candidateReceipt?.legacyResult.kind === "issued" &&
            candidateReceipt.workerObservation?.complete === true &&
            candidateReceipt.workerObservation.unprovedReasons.length === 0 &&
            previousReceipt?.legacyResult.kind === "issued" &&
            previousReceipt.workerObservation?.complete === true &&
            previousReceipt.workerObservation.unprovedReasons.length === 0
          ) {
            try {
              const comparison = await compareManagedDevelopmentOutputs({
                previous: {
                  worker: previousReceipt.workerObservation,
                  hosting: previousReceipt.hostingObservation,
                },
                candidate: {
                  worker: candidateReceipt.workerObservation,
                  hosting: candidateReceipt.hostingObservation,
                },
              });

              completeManagedObservationMatch = comparison.kind === "equivalent";
            } catch {
              completeManagedObservationMatch = false;
            }
          }

          if (!closed && !controller.signal.aborted && !pending) {
            if (
              fingerprint === published.fingerprint &&
              buildIdentity === published.publication.buildIdentity &&
              completeManagedObservationMatch &&
              !routeIds.length &&
              !reloadAll
            ) {
              let watchInstall: WatchInstallResult;

              try {
                watchInstall = watchDependencies(
                  candidateWatchPlan,
                  attemptWatches,
                  () => !closed && !controller.signal.aborted && !pending,
                );

                if (!watchInstall.installed) {
                  if (candidateLease) {
                    recoveryAttemptLeases.add(candidateLease);
                    candidateLease = undefined;
                  }

                  continue;
                }

                candidateWatchCoverageInstalled = true;
              } catch (watchError) {
                if (candidateLease) {
                  recoveryAttemptLeases.add(candidateLease);
                  candidateLease = undefined;
                }

                reportWatchError(watchError);
                continue;
              }

              if (candidateLease) {
                recoveryAttemptLeases.add(candidateLease);
                candidateLease = undefined;
              }

              const handoff = await finishRecoveryAttempts("handoff");

              if (handoff.failures.length)
                throw new AggregateError(
                  handoff.failures,
                  "Development browser watcher handoff failed",
                );

              if (handoff.changed || closed || controller.signal.aborted || pending) {
                if (!closed) {
                  const recovery = candidateRecoveryWatches();

                  failedWatchSources = recovery.sources;
                  failedWatchDependencies = recovery.watches;
                }

                if (!closed && !pending && handoff.changed) {
                  pending = true;
                  controller.abort();
                }

                continue;
              }

              assertManagedBrowserBudgetCurrent(candidate);
              closeManagedBrowserBudget(candidate, true);
              managedBrowserHostStages.delete(candidate);
              managedBrowserMainReceipts.delete(candidate);
              build = candidate;
              failedWatchSources = [];
              failedWatchDependencies = [];

              if (
                watchInstall.coverageExpanded &&
                !closed &&
                !controller.signal.aborted &&
                !pending
              )
                rebuild();

              continue;
            }

            if (!closed && !controller.signal.aborted && !pending) {
              let watchInstall: WatchInstallResult;

              try {
                watchInstall = watchDependencies(
                  candidateWatchPlan,
                  attemptWatches,
                  () => !closed && !controller.signal.aborted && !pending,
                );

                if (!watchInstall.installed) {
                  if (candidateLease) {
                    recoveryAttemptLeases.add(candidateLease);
                    candidateLease = undefined;
                  }

                  continue;
                }

                candidateWatchCoverageInstalled = true;
              } catch (watchError) {
                if (candidateLease) {
                  recoveryAttemptLeases.add(candidateLease);
                  candidateLease = undefined;
                }

                reportWatchError(watchError);
                continue;
              }

              if (candidateLease) {
                recoveryAttemptLeases.add(candidateLease);
                candidateLease = undefined;
              }

              const handoff = await finishRecoveryAttempts("handoff");

              if (handoff.failures.length)
                throw new AggregateError(
                  handoff.failures,
                  "Development browser watcher handoff failed",
                );

              if (handoff.changed || closed || controller.signal.aborted || pending) {
                if (!closed) {
                  const recovery = candidateRecoveryWatches();

                  failedWatchSources = recovery.sources;
                  failedWatchDependencies = recovery.watches;
                }

                if (!closed && !pending && handoff.changed) {
                  pending = true;
                  controller.abort();
                }

                continue;
              }

              assertManagedBrowserBudgetCurrent(candidate);
              const priorPublication = published.publication;
              const next = advanceDevelopmentPublication(priorPublication, buildIdentity);

              published = publishDevelopmentCapture(
                capture,
                host,
                fingerprint,
                next.publication,
                undefined,
                candidateReceipt,
              );

              rememberDevelopmentRoot(host);
              publishManagedDevelopmentRevision(
                priorPublication,
                next.publication,
                next.epochChanged,
                capture,
                host,
                candidateReceipt,
              );

              build = candidate;
              failedWatchSources = [];
              failedWatchDependencies = [];

              if (routeIds.length || reloadAll)
                publish({ type: "source-removal", routeIds, reloadAll });

              if (styleOnly && !next.epochChanged) {
                const styleRevision = bindDevelopmentStyleRevision(
                  capture.styleRevision,
                  host.generatedAssets,
                );

                if (!styleRevision)
                  throw new TypeError(
                    "A style-only development update requires its captured revision",
                  );

                publishPerConnection(
                  () => ({
                    type: "style-revision",
                    plan: styleRevision.plan,
                  }),
                  { base: priorPublication, candidate: next.publication },
                );
              } else if (next.epochChanged)
                publishPerConnection((connection) => ({
                  protocolVersion: LEGACY_DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION,
                  connection,
                  kind: "resynchronize",
                  current: next.publication,
                }));
              else
                publishPerConnection((connection) => ({
                  protocolVersion: LEGACY_DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION,
                  connection,
                  kind: "reload-only",
                  base: priorPublication,
                  candidate: next.publication,
                  reason: capture.update.reason,
                }));

              if (
                watchInstall.coverageExpanded &&
                !closed &&
                !controller.signal.aborted &&
                !pending
              )
                rebuild();
            }
          }
        } catch (error) {
          if (
            closed &&
            (error instanceof AggregateError ||
              (error instanceof ProjectError && error.cause instanceof AggregateError))
          )
            browserShutdownFailures.push(error);

          const attemptLease =
            takeDevelopmentSsrAttemptLease(error) ?? candidateLease ?? preparedBrowserLease;

          candidateLease = undefined;
          preparedBrowserLease = undefined;
          if (attemptLease) recoveryAttemptLeases.add(attemptLease);
          const attempted = candidateRecoveryWatches(
            error instanceof ProjectError ? (error.watch ?? []) : [],
          );

          if (!closed && candidateWatchCoverageInstalled) {
            failedWatchSources = attempted.sources;
            failedWatchDependencies = attempted.watches;
          }

          if (!closed && !controller.signal.aborted) {
            let watchInstall: WatchInstallResult = {
              installed: candidateWatchCoverageInstalled,
              coverageExpanded: false,
            };
            let installedRecoveryCoverage = false;

            if (!candidateWatchCoverageInstalled) {
              try {
                watchInstall = watchDependencies(
                  candidateWatchPlan,
                  attempted.watches,
                  () => !closed && !controller.signal.aborted && !pending,
                );

                if (watchInstall.installed) {
                  candidateWatchCoverageInstalled = true;
                  failedWatchSources = attempted.sources;
                  failedWatchDependencies = attempted.watches;
                  installedRecoveryCoverage = true;
                }
              } catch (watchError) {
                reportWatchError(watchError);
              }
            }

            if (installedRecoveryCoverage) {
              const handoff = await finishRecoveryAttempts("handoff");

              if (handoff.failures.length)
                reportWatchError(
                  new AggregateError(
                    handoff.failures,
                    "Development browser watcher handoff failed",
                  ),
                );

              if (handoff.changed && !pending) rebuild();
            }

            report(String(error));

            publish(String(error));

            if (
              watchInstall.installed &&
              watchInstall.coverageExpanded &&
              !closed &&
              !controller.signal.aborted &&
              !pending
            )
              rebuild();
          }
        } finally {
          if (candidateLease) {
            const cleanup = await candidateLease.finish("cancel");

            if (cleanup.failures.length)
              reportWatchError(
                new AggregateError(cleanup.failures, "Development browser attempt cleanup failed"),
              );
          }

          if (candidateBuildForBudget) closeManagedBrowserBudget(candidateBuildForBudget, true);

          if (buildAbort === controller) buildAbort = undefined;
        }
      }
    })().finally(() => {
      building = undefined;
    });
  }

  const createServer = (): ReturnType<typeof Bun.serve> => {
    developmentFetch = async (request, connection) => {
      const url = new URL(request.url);

      for (const [assetRoot, client] of developmentRoots) {
        if (url.pathname === `${assetRoot}/control` && request.method === "POST")
          return acceptManagedControlPost(request, url, assetRoot);

        if (url.pathname === `${assetRoot}/events` && request.method === "GET") {
          const protocol = url.searchParams.getAll("protocol");
          const connectionIds = url.searchParams.getAll("connection");
          const connectionId = connectionIds[0];

          if (
            protocol.length === 1 &&
            protocol[0] === String(DEVELOPMENT_UPDATE_PROTOCOL_VERSION)
          ) {
            const rootIds = url.searchParams.getAll("root");
            const rootId = rootIds[0];
            const managedRoot = rootId ? managedDocumentRoots.get(rootId) : undefined;
            const representableAck = connectionId
              ? encoder.encode(
                  JSON.stringify({
                    protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
                    root: rootId,
                    connection: connectionId,
                    acknowledgedSequence: Number.MAX_SAFE_INTEGER,
                  }),
                ).byteLength <= DEVELOPMENT_CONTROL_ACK_MAX_BYTES
              : false;

            if (
              rootIds.length !== 1 ||
              !rootId ||
              !managedRoot ||
              managedRoot.assetRoot !== assetRoot ||
              managedRoot.ended ||
              protocol.length !== 1 ||
              connectionIds.length !== 1 ||
              !connectionId ||
              !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
                connectionId,
              ) ||
              !representableAck
            )
              return new Response("Invalid managed development connection", { status: 400 });

            if (
              activeConnections.has(connectionId) ||
              (managedConnectionRoots.has(connectionId) &&
                managedConnectionRoots.get(connectionId) !== managedRoot) ||
              (managedRoot.eventController && managedRoot.connection !== connectionId)
            )
              return new Response("Managed development connection already active", { status: 409 });

            if (
              managedRoot.connection &&
              managedRoot.connection !== connectionId &&
              managedConnectionRoots.get(managedRoot.connection) === managedRoot
            )
              managedConnectionRoots.delete(managedRoot.connection);

            managedRoot.connection = connectionId;
            managedRoot.serverPublication = published.publication;
            managedConnectionRoots.set(connectionId, managedRoot);
            activeConnections.add(connectionId);
            connection.timeout(request, 0);

            let controller: ReadableStreamDefaultController<Uint8Array>;
            const stream = new ReadableStream<Uint8Array>({
              start(value) {
                controller = value;
                managedRoot.eventController = value;
                clients.set(value, connectionId);
                value.enqueue(encoder.encode(": connected\n\n"));
                value.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({
                      protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
                      root: rootId,
                      connection: connectionId,
                      kind: "resynchronize",
                      current: published.publication,
                    })}\n\n`,
                  ),
                );
                replayManagedRootEvents(managedRoot);
              },
              cancel() {
                closeClient(controller);
              },
            });

            return new Response(stream, {
              headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
            });
          }

          if (
            protocol.length !== 1 ||
            protocol[0] !== String(LEGACY_DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION) ||
            url.searchParams.has("root") ||
            connectionIds.length !== 1 ||
            !connectionId ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
              connectionId,
            )
          )
            return new Response("Invalid development connection", { status: 400 });

          if (activeConnections.has(connectionId))
            return new Response("Development connection already active", { status: 409 });

          activeConnections.add(connectionId);
          const currentPublication = published.publication;

          connection.timeout(request, 0);

          let controller: ReadableStreamDefaultController<Uint8Array>;
          const stream = new ReadableStream<Uint8Array>({
            start(value) {
              controller = value;

              clients.set(value, connectionId);

              value.enqueue(encoder.encode(": connected\n\n"));
              value.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    protocolVersion: LEGACY_DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION,
                    connection: connectionId,
                    kind: "resynchronize",
                    current: currentPublication,
                  })}\n\n`,
                ),
              );
            },

            cancel() {
              closeClient(controller);
            },
          });

          return new Response(stream, {
            headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
          });
        }

        if (url.pathname === `${assetRoot}/warnings` && request.method === "POST") {
          if (request.headers.get("origin") !== url.origin)
            return new Response("Forbidden origin", { status: 403 });

          const message = await request.text();

          if (message.length > 16_384) return new Response("Warning too long", { status: 413 });

          report(message);

          return new Response(null, { status: 204 });
        }

        if (url.pathname === `${assetRoot}/client.js` && request.method === "GET")
          return new Response(client, {
            headers: { "cache-control": "no-cache", "x-content-type-options": "nosniff" },
          });
      }

      const current = published;
      const managedImportResponse = await serveManagedBrowserImport(request);

      if (managedImportResponse) return managedImportResponse;
      const response = current.host.handle(request);

      if (!response) return new Response(null, { status: 404 });

      if (
        !isDevelopmentDocument(
          request,
          response,
          url.pathname,
          current.host.mount,
          "publicFiles" in current ? current.publicFiles : undefined,
        )
      )
        return response;

      const body = await response.text();
      const clientPath = `${current.host.mount.assetPath}/client.js`;
      const assetRoot = current.host.mount.assetPath;
      const managedDocumentRoot = createManagedDocumentRoot(current, assetRoot, url.origin);
      const initialization = managedDocumentRoot?.initialization;
      const eventsURL = initialization?.eventsURL ?? `${assetRoot}/events`;
      const metadata =
        (initialization
          ? `<meta name="hesperia-development-initialization" content="${escapeHtmlAttribute(JSON.stringify(initialization))}">`
          : "") +
        `<meta name="hesperia-development-publication" content="${escapeHtmlAttribute(JSON.stringify(current.publication))}">` +
        `<meta name="hesperia-development-events" content="${escapeHtmlAttribute(eventsURL)}">`;
      const head = /<head(?:\s[^>]*)?>/iu;

      if (!head.test(body))
        throw new TypeError("Development document has no metadata insertion point");

      let moduleTagStart = -1;
      const observedDocument = current.managedBrowserReceipt?.hostingObservation.document;

      if (observedDocument && observedDocument.source === body) {
        const [site] = observedDocument.scriptAttributeSites;

        if (
          observedDocument.scriptAttributeSites.length !== 1 ||
          !site ||
          site.attribute !== "src" ||
          body.slice(site.valueStart, site.valueEnd) !== site.escapedValue
        )
          throw new TypeError("Managed Hosting document lost its exact startup-script source site");

        moduleTagStart = body.lastIndexOf("<script", site.start);
      } else {
        const prefix = '<script type="module" crossorigin="';

        moduleTagStart = body.indexOf(prefix);

        if (moduleTagStart >= 0 && body.indexOf(prefix, moduleTagStart + prefix.length) >= 0)
          moduleTagStart = -1;
      }

      const withClient =
        moduleTagStart < 0
          ? body
          : `${body.slice(0, moduleTagStart)}<script type="module" src="${escapeHtmlAttribute(clientPath)}"></script>${body.slice(moduleTagStart)}`;
      const withMetadata = withClient.replace(head, (opening) => `${opening}${metadata}`);
      const html = withMetadata;
      const headers = new Headers(response.headers);

      headers.delete("content-length");

      const documentResponse = new Response(html, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });

      if (managedDocumentRoot) {
        const serving = managedBrowserAttemptServings.get(
          managedDocumentRoot.initialAssetAttemptId,
        );

        if (!serving)
          throw new TypeError("Managed development document lost its original asset serving owner");

        serving.roots.add(managedDocumentRoot.root);
        managedDocumentRoots.set(managedDocumentRoot.root, managedDocumentRoot);
      }

      return documentResponse;
    };

    return bindDevelopmentListener();
  };
  const watchers: FSWatcher[] = [];
  let initialWatchInstall: WatchInstallResult;

  try {
    initialAttemptLease?.setOnChange(() => {
      initialWatcherChanged = true;
    });
    initialWatchInstall = watchDependencies(build, failedWatchDependencies);

    if (!initialWatchInstall.installed)
      throw new Error("Development dependency watches could not be installed");

    watchers.push(
      watch(root, (_event, filename) => {
        if (filename === null) {
          rebuild();
          return;
        }

        try {
          const changed = filename.toString();
          const checkingInput = build.sources.some(
            (source) =>
              canonicalWatchPath(dirname(source), "directory") ===
                canonicalWatchPath(root, "directory") &&
              canonicalWatchPath(source, "file") ===
                canonicalWatchPath(resolve(root, changed), "file"),
          );
          const rootDirectoryWatch =
            build.watch?.some(
              (item) =>
                item.kind === "directory" &&
                canonicalWatchPath(item.dir, "directory") === canonicalWatchPath(root, "directory"),
            ) === true;

          if (
            changed &&
            changed !== "hesperia.d.ts" &&
            (/\.(?:ts|tsx|mts)$/u.test(changed) ||
              ["tsconfig.json", "hesperia.config.json"].includes(changed) ||
              checkingInput ||
              rootDirectoryWatch)
          )
            rebuild();
        } catch {
          rebuild();
        }
      }),
    );

    if (initialAttemptLease) {
      const stagedHandoff = await initialAttemptLease.retain(initialAttemptLease.watches);

      if (stagedHandoff.failures.length)
        throw new AggregateError(
          stagedHandoff.failures,
          "Development browser initial preparation handoff failed",
        );

      if (stagedHandoff.changed) initialWatcherChanged = true;
    }

    while (initialWatcherChanged) {
      initialWatcherChanged = false;
      const priorBuild = build;

      closeManagedBrowserBudget(priorBuild, true);
      if (!building) rebuild();
      await building;

      if (build === priorBuild)
        throw new ProjectError(
          "Development browser inputs changed before initial watcher handoff completed",
        );
    }

    if (initialAttemptLease) {
      const handoff = await initialAttemptLease.finish("handoff");

      initialAttemptLease = undefined;

      if (handoff.failures.length)
        throw new AggregateError(
          handoff.failures,
          "Development browser initial watcher handoff failed",
        );
    }

    while (initialWatcherChanged) {
      initialWatcherChanged = false;
      const priorBuild = build;

      closeManagedBrowserBudget(priorBuild, true);
      if (!building) rebuild();
      await building;

      if (build === priorBuild)
        throw new ProjectError("Development browser inputs changed during initial watcher handoff");
    }

    assertManagedBrowserBudgetCurrent(build);
    closeManagedBrowserBudget(build, true);

    if (initialWatchInstall.coverageExpanded)
      queueMicrotask(() => {
        if (!closed && !pending) rebuild();
      });
  } catch (error) {
    closed = true;
    buildAbort?.abort();
    const failures: unknown[] = [error];

    for (const cleanup of await settleAllManagedBrowserPreparationTasks())
      if (cleanup !== error) failures.push(cleanup);

    if (initialAttemptLease) {
      try {
        const cleanup = await initialAttemptLease.finish("cancel");

        failures.push(...cleanup.failures);
      } catch (cleanup) {
        failures.push(cleanup);
      }

      initialAttemptLease = undefined;
    }

    for (const watcher of watchers) {
      try {
        watcher.close();
      } catch (cleanup) {
        failures.push(cleanup);
      }
    }

    failures.push(...closeDependencyWatchers());

    if (building) {
      try {
        await building;
      } catch (cleanup) {
        failures.push(cleanup);
      }
    }

    const leaseCleanup = await finishRecoveryAttempts("cancel");

    failures.push(...browserShutdownFailures, ...leaseCleanup.failures);

    if (preparedBrowserLease) {
      try {
        const cleanup = await preparedBrowserLease.finish("cancel");

        failures.push(...cleanup.failures);
      } catch (cleanup) {
        failures.push(cleanup);
      }

      preparedBrowserLease = undefined;
    }

    closeManagedBrowserBudget(build, true);

    if (server && !developmentFetch) {
      try {
        await server.stop(true);
      } catch (cleanup) {
        failures.push(cleanup);
      }

      server = undefined;
    }

    throw failures.length === 1
      ? error
      : new AggregateError(failures, "Development browser startup and watcher cleanup failed", {
          cause: error,
        });
  }

  let runningServer: ReturnType<typeof Bun.serve>;

  try {
    runningServer = createServer();
  } catch (error) {
    closed = true;
    buildAbort?.abort();
    const failures: unknown[] = [error];

    if (server) {
      try {
        await server.stop(true);
      } catch (cleanup) {
        failures.push(cleanup);
      }

      server = undefined;
    }

    for (const cleanup of await settleAllManagedBrowserPreparationTasks())
      if (cleanup !== error) failures.push(cleanup);

    for (const watcher of watchers) {
      try {
        watcher.close();
      } catch (cleanup) {
        failures.push(cleanup);
      }
    }

    failures.push(...closeDependencyWatchers());

    if (building) {
      try {
        await building;
      } catch (cleanup) {
        failures.push(cleanup);
      }
    }

    const leaseCleanup = await finishRecoveryAttempts("cancel");

    failures.push(...browserShutdownFailures, ...leaseCleanup.failures);

    if (preparedBrowserLease) {
      try {
        const cleanup = await preparedBrowserLease.finish("cancel");

        failures.push(...cleanup.failures);
      } catch (cleanup) {
        failures.push(cleanup);
      }

      preparedBrowserLease = undefined;
    }

    closeManagedBrowserBudget(build, true);

    throw failures.length === 1
      ? error
      : new AggregateError(failures, "Development browser listener and watcher cleanup failed", {
          cause: error,
        });
  }

  if (startup) startup.admitted = true;

  return {
    url: runningServer.url,

    async close() {
      closed = true;

      buildAbort?.abort();

      const failures: unknown[] = [];

      for (const watcher of watchers) {
        try {
          watcher.close();
        } catch (error) {
          failures.push(error);
        }
      }

      failures.push(...closeDependencyWatchers());

      for (const client of clients.keys()) {
        try {
          client.close();
        } catch {
          /* The browser may already have disconnected. */
        }
      }

      clients.clear();
      activeConnections.clear();

      try {
        await runningServer.stop(true);
      } catch (error) {
        failures.push(error);
      }

      try {
        await building;
      } catch (error) {
        failures.push(error);
      }

      const recoveryCleanup = await finishRecoveryAttempts("cancel");

      failures.push(...browserShutdownFailures, ...recoveryCleanup.failures);

      if (initialAttemptLease) {
        try {
          const cleanup = await initialAttemptLease.finish("cancel");

          failures.push(...cleanup.failures);
        } catch (error) {
          failures.push(error);
        }

        initialAttemptLease = undefined;
      }

      if (preparedBrowserLease) {
        try {
          const cleanup = await preparedBrowserLease.finish("cancel");

          failures.push(...cleanup.failures);
        } catch (error) {
          failures.push(error);
        }

        preparedBrowserLease = undefined;
      }

      failures.push(...(await settleAllManagedBrowserPreparationTasks()));

      if (failures.length)
        throw new AggregateError(
          failures,
          "Development browser shutdown and resource cleanup failed",
        );
    },
  };
}

const developmentSsrCorrelationFields = new Set([
  "attempt",
  "attemptId",
  "continuationDigest",
  "cutDigest",
  "frameDigest",
  "preparedFrame",
  "requestId",
  "transactionId",
  "workerRequestId",
]);

async function developmentSsrSemanticSnapshot(value: unknown): Promise<unknown> {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (value === undefined) return Object.freeze({ kind: "undefined" });

  if (typeof value === "number")
    return Number.isFinite(value) ? value : Object.freeze({ kind: "number", value: String(value) });

  if (typeof value === "bigint") return Object.freeze({ kind: "bigint", value: value.toString() });

  if (typeof value !== "object")
    throw new TypeError("Development SSR semantic content contains a non-data value");

  if (value instanceof Blob) {
    const bytes = new Uint8Array(await value.arrayBuffer());
    const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

    return Object.freeze({ kind: "blob", type: value.type, size: value.size, sha256: digest });
  }

  if (value instanceof Map) {
    const entries = [...value.entries()];

    if (entries.some(([key]) => typeof key !== "string"))
      throw new TypeError("Development SSR semantic maps require string keys");

    entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    const projected: (readonly [string, unknown])[] = [];

    for (const [key, entry] of entries)
      projected.push(Object.freeze([key, await developmentSsrSemanticSnapshot(entry)] as const));

    return Object.freeze({ kind: "map", entries: Object.freeze(projected) });
  }

  if (Array.isArray(value)) {
    const projected: unknown[] = [];

    for (const entry of value) projected.push(await developmentSsrSemanticSnapshot(entry));
    return Object.freeze(projected);
  }

  const prototype = Reflect.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("Development SSR semantic content contains an unsupported object");

  const projected: Record<string, unknown> = Object.create(null);

  for (const key of Object.keys(value).sort()) {
    if (developmentSsrCorrelationFields.has(key)) continue;
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new TypeError(`Development SSR semantic content contains an accessor at ${key}`);

    projected[key] = await developmentSsrSemanticSnapshot(descriptor.value);
  }

  return Object.freeze(projected);
}

async function developmentSsrFinalContentIdentity(host: DevelopmentSsrHost): Promise<string> {
  const verified = host.verifiedCapture;
  const selection = verified.selectionSnapshot;

  if (
    verified.version !== 1 ||
    verified.buildIdentity !== verified.capture.inputSelectionIdentity ||
    verified.deployment !== verified.issuedSelection.deployment ||
    verified.deployment !== selection.deployment ||
    verified.issuedSelection.inputSelectionIdentity !== verified.buildIdentity ||
    selection.inputSelectionIdentity !== verified.buildIdentity
  )
    throw new TypeError("Development SSR final capture lost its original main-issued selection");

  const frameworkImports = [...verified.capture.serverOutput.bundle.frameworkImports].sort(
    (left, right) => {
      const leftKey = JSON.stringify([
        left.importer,
        left.specifier,
        left.resolvedFilename,
        left.resolvedDigest,
        left.moduleURL,
      ]);
      const rightKey = JSON.stringify([
        right.importer,
        right.specifier,
        right.resolvedFilename,
        right.resolvedDigest,
        right.moduleURL,
      ]);

      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    },
  );
  const captureForIdentity = Object.freeze({
    ...verified.capture,
    serverOutput: Object.freeze({
      ...verified.capture.serverOutput,
      bundle: Object.freeze({
        ...verified.capture.serverOutput.bundle,
        frameworkImports: Object.freeze(frameworkImports),
      }),
    }),
  });
  const framework = selection.framework;
  const semantic = await developmentSsrSemanticSnapshot({
    version: 1,
    inputSelectionIdentity: verified.buildIdentity,
    inputCut: selection.inputCut,
    projectRoot: selection.projectRoot,
    nativePolicy: selection.nativePolicy,
    deployment: verified.deployment,
    frameworkSources: [...selection.frameworkSources.values()].sort((left, right) =>
      left.filename < right.filename ? -1 : left.filename > right.filename ? 1 : 0,
    ),
    frameworkManifests: [...selection.frameworkManifests.values()].sort((left, right) =>
      left.filename < right.filename ? -1 : left.filename > right.filename ? 1 : 0,
    ),
    frameworkRoles: {
      runtime: framework.runtime.filename,
      owner: { filename: framework.owner.filename, exportName: framework.owner.exportName },
      nativeOwner: framework.nativeOwner.filename,
      scheduler: {
        filename: framework.scheduler.filename,
        exportName: framework.scheduler.exportName,
      },
      aeolia: framework.aeolia.filename,
      hosting: framework.hosting.filename,
    },
    hosting: verified.hosting,
    serverPages: verified.serverPages,
    serverArtifacts: verified.serverArtifacts,
    files: verified.files,
    publicFiles: verified.publicFiles,
    serverFiles: verified.serverFiles,
    nativeOwnerBridge: verified.nativeOwnerBridge,
    capture: captureForIdentity,
  });
  const encoded = JSON.stringify(semantic);

  return `sha256-${new Bun.CryptoHasher("sha256").update(encoded).digest("hex")}`;
}

interface PublishedDevelopmentSsrRevision {
  readonly host: DevelopmentSsrHost;
  readonly issuedSelection: DevelopmentSsrSelection;
  readonly deployment: DevelopmentSsrSelection["deployment"];
  readonly verifiedCapture: DevelopmentSsrHost["verifiedCapture"];
  readonly inputSelectionIdentity: string;
  readonly publication: DevPublicationId;
}

function createPublishedDevelopmentSsrRevision(
  host: DevelopmentSsrHost,
  selection: DevelopmentSsrSelection,
  publication: DevPublicationId,
): PublishedDevelopmentSsrRevision {
  if (
    host.verifiedCapture.issuedSelection !== selection ||
    host.verifiedCapture.deployment !== selection.deployment ||
    host.verifiedCapture.buildIdentity !== selection.inputSelectionIdentity ||
    !/^sha256-[0-9a-f]{64}$/u.test(publication.buildIdentity)
  )
    throw new TypeError("Development SSR Host does not retain the selected main-owned revision");

  return Object.freeze({
    host,
    issuedSelection: selection,
    deployment: selection.deployment,
    verifiedCapture: host.verifiedCapture,
    inputSelectionIdentity: selection.inputSelectionIdentity,
    publication,
  });
}

function developmentSsrWatchFiles(selection: DevelopmentSsrSelection): readonly string[] {
  const cut = selection.inputCut;
  const files = new Set<string>();
  const add = (filename: string): void => {
    files.add(
      isAbsolute(filename) ? resolve(filename) : resolve(cut.projectRoot.physical, filename),
    );
  };

  for (const filename of ["hesperia.config.json", "hesperia.config.ts"]) add(filename);

  for (const source of [
    ...cut.configuration.files,
    ...cut.authoredSources,
    ...cut.projectSources,
    ...cut.pluginInputs.transformedSources,
    ...cut.routes.compositions,
    cut.routes.requestSource,
    ...cut.routes.requestArtifacts,
    ...cut.routes.routeLoadArtifacts,
    ...cut.resolvers.browser.sources,
    ...cut.resolvers.browser.manifests,
    ...cut.resolvers.server.sources,
    ...cut.resolvers.server.manifests,
  ])
    add(source.filename);

  for (const file of cut.pluginInputs.files) add(file.filename);

  for (const use of cut.pluginInputs.observedConsumers) {
    add(use.filename);
    if (use.importer !== undefined) add(use.importer);
  }

  for (const source of cut.routes.routeLoadSources) add(source.sourceFilename);
  for (const filename of selection.frameworkSources.keys()) add(filename);
  for (const filename of selection.frameworkManifests.keys()) add(filename);

  return Object.freeze([...files].sort((left, right) => left.localeCompare(right)));
}

interface DevelopmentSsrWatcherSet {
  readonly isCurrent: () => Promise<boolean>;
  close(): readonly unknown[];
}

function developmentSsrGeneratedPath(root: string, filename: string): boolean {
  const generatedRoot = resolve(root, ".hesperia", "generated");
  const path = resolve(filename);
  const fromGenerated = relative(generatedRoot, path);

  return (
    fromGenerated === "" ||
    (fromGenerated !== ".." && !fromGenerated.startsWith(`..${sep}`) && !isAbsolute(fromGenerated))
  );
}

function createDevelopmentSsrWatchOwner(initialOnChange: () => void): DevelopmentSsrWatchOwner {
  interface Registration {
    readonly directory: string;
    readonly watcher: FSWatcher;
    readonly files: Set<string>;
    readonly recursive: boolean;
    readonly unfiltered: boolean;
  }

  const watches: PluginWatch[] = [];
  const watchKeys = new Set<string>();
  const registrations = new Map<string, Registration>();
  const failures: unknown[] = [];
  let onChange = initialOnChange;
  let changed = false;
  let closed = false;

  const notify = (error?: unknown): void => {
    if (closed) return;
    if (error !== undefined) failures.push(error);
    changed = true;

    try {
      onChange();
    } catch (cause) {
      failures.push(cause);
    }
  };

  const open = (directory: string, recursive: boolean, unfiltered: boolean): Registration => {
    const files = new Set<string>();
    const registration: Registration = {
      directory,
      watcher: watch(directory, recursive ? { recursive: true } : {}, (_event, filename) => {
        if (
          unfiltered ||
          filename === null ||
          files.has(sourceKey(resolve(directory, filename.toString())))
        )
          notify();
      }),
      files,
      recursive,
      unfiltered,
    };

    registration.watcher.on("error", (error) => notify(error));
    return registration;
  };

  function registerDirectory(directory: string): void {
    const path = resolve(directory);

    if (existsSync(path) && statSync(path).isDirectory()) {
      const key = sourceKey(path);
      const existing = registrations.get(key);

      if (existing?.recursive) return;

      const next = open(path, true, true);

      registrations.set(key, next);

      if (existing) {
        try {
          existing.watcher.close();
        } catch (error) {
          notify(error);
        }
      }

      return;
    }

    registerFile(path);
  }

  function registerFile(filename: string): void {
    const path = resolve(filename);

    let directory = dirname(path);

    while (!existsSync(directory) && dirname(directory) !== directory)
      directory = dirname(directory);

    const missingAncestor = directory !== dirname(path);
    const key = sourceKey(directory);
    let registration = registrations.get(key);

    if (registration?.recursive || registration?.unfiltered) return;

    if (!registration) {
      registration = open(directory, false, missingAncestor);
      registrations.set(key, registration);
    }

    if (missingAncestor) {
      if (!registration.unfiltered) {
        const next = open(directory, false, true);

        registrations.set(key, next);

        try {
          registration.watcher.close();
        } catch (error) {
          notify(error);
        }
      }

      return;
    }

    registration.files.add(sourceKey(path));
  }

  const snapshot = (watchValue: PluginWatch): PluginWatch =>
    watchValue.kind === "file"
      ? Object.freeze({ kind: "file", file: watchValue.file })
      : Object.freeze({
          kind: "directory",
          dir: watchValue.dir,
          ...(Object.hasOwn(watchValue, "glob") ? { glob: watchValue.glob } : {}),
        });

  const keyOf = (watchValue: PluginWatch): string =>
    watchValue.kind === "file"
      ? JSON.stringify([watchValue.kind, sourceKey(resolve(watchValue.file))])
      : JSON.stringify([
          watchValue.kind,
          sourceKey(resolve(watchValue.dir)),
          Object.hasOwn(watchValue, "glob") ? ["present", watchValue.glob] : ["absent"],
        ]);

  const inspect = (): DevelopmentSsrWatchOwnerResult =>
    Object.freeze({ changed, failures: Object.freeze([...failures]) });

  return {
    get watches() {
      return Object.freeze([...watches]);
    },
    async enroll(watchValue) {
      if (closed) {
        const error = new Error("Development SSR watch owner is already closed");

        failures.push(error);
        throw error;
      }

      const item = snapshot(watchValue);
      const key = keyOf(item);

      if (watchKeys.has(key)) return;

      watchKeys.add(key);
      watches.push(item);

      try {
        if (item.kind === "directory") registerDirectory(item.dir);
        else registerFile(item.file);
      } catch (error) {
        notify(error);
        throw error;
      }
    },
    setOnChange(next) {
      onChange = next;
      if (changed || failures.length) notify();
    },
    inspect,
    close() {
      if (closed) return inspect();
      closed = true;

      for (const registration of registrations.values()) {
        try {
          registration.watcher.close();
        } catch (error) {
          failures.push(error);
        }
      }

      registrations.clear();
      return inspect();
    },
  };
}

function developmentSsrExpectedFiles(selection: DevelopmentSsrSelection): ReadonlyMap<
  string,
  {
    readonly filename: string;
    readonly digest?: string;
  }
> {
  const cut = selection.inputCut;
  const expected = new Map<string, { filename: string; digest?: string }>();
  const absent = new Map<string, string>();
  const add = (filename: string, digest?: string): void => {
    const path = isAbsolute(filename)
      ? resolve(filename)
      : resolve(selection.projectRoot.physical, filename);

    if (developmentSsrGeneratedPath(selection.projectRoot.physical, path)) return;
    const key = sourceKey(path);
    const normalized =
      digest === undefined ? undefined : digest.startsWith("sha256-") ? digest : `sha256-${digest}`;
    const prior = expected.get(key);

    if (prior?.digest !== undefined && normalized !== undefined && prior.digest !== normalized)
      throw new TypeError(`Development SSR captured source digests disagree for ${path}`);

    if (!prior || (prior.digest === undefined && normalized !== undefined))
      expected.set(
        key,
        Object.freeze({
          filename: path,
          ...(normalized === undefined ? {} : { digest: normalized }),
        }),
      );

    if (normalized === undefined) absent.set(key, path);
  };
  const addText = (row: {
    readonly filename: string;
    readonly bytes: { readonly sha256: string };
  }): void => add(row.filename, row.bytes.sha256);

  for (const row of cut.configuration.files) addText(row);
  for (const row of cut.authoredSources) addText(row);
  for (const row of cut.projectSources) addText(row);
  for (const row of cut.pluginInputs.files) add(row.filename, row.bytes.sha256);
  for (const row of cut.routes.compositions) addText(row);
  addText(cut.routes.requestSource);
  for (const row of cut.routes.requestArtifacts) addText(row);
  for (const row of cut.routes.routeLoadArtifacts) addText(row);
  for (const row of cut.resolvers.browser.sources) addText(row);
  for (const row of cut.resolvers.browser.manifests) addText(row);
  for (const row of cut.resolvers.server.sources) addText(row);
  for (const row of cut.resolvers.server.manifests) addText(row);
  for (const row of cut.routes.routeLoadSources) add(row.sourceFilename, row.sourceDigest);
  for (const row of selection.frameworkSources.values()) add(row.filename, row.sha256);
  for (const row of selection.frameworkManifests.values()) add(row.filename, row.sha256);

  for (const [key, filename] of absent) {
    if (!expected.has(key)) expected.set(key, Object.freeze({ filename }));
  }

  return expected;
}

async function developmentSsrBlobInventory(
  files: ReadonlyMap<string, Blob>,
): Promise<readonly unknown[]> {
  const rows: [string, string, number, string][] = [];

  for (const [path, blob] of files) {
    const digest = new Bun.CryptoHasher("sha256")
      .update(new Uint8Array(await blob.arrayBuffer()))
      .digest("hex");

    rows.push([path, blob.type, blob.size, digest]);
  }

  rows.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return Object.freeze(rows.map((row) => Object.freeze(row)));
}

async function developmentSsrFilesystemMatches(
  root: string,
  selection: DevelopmentSsrSelection,
  host: DevelopmentSsrHost,
): Promise<boolean> {
  try {
    const expected = developmentSsrExpectedFiles(selection);

    for (const { filename, digest } of expected.values()) {
      if (digest === undefined) {
        if (existsSync(filename)) return false;
        continue;
      }

      const bytes = await readFile(filename);
      const actual = `sha256-${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`;

      if (actual !== digest) return false;
    }

    const configurationRows = selection.inputCut.configuration.files;
    const selectedConfiguration = new Set(
      configurationRows.map((row) =>
        sourceKey(isAbsolute(row.filename) ? row.filename : resolve(root, row.filename)),
      ),
    );

    for (const filename of [
      resolve(root, "hesperia.config.json"),
      resolve(root, "hesperia.config.ts"),
    ])
      if (existsSync(filename) !== selectedConfiguration.has(sourceKey(filename))) return false;

    if (!("publicFiles" in host.verifiedCapture.hosting)) return true;

    const current = await capturePublicFiles(root, host.verifiedCapture.capture.primary.manifest);
    const expectedRecords = host.verifiedCapture.hosting.publicFiles;
    const [actualRecordSnapshot, expectedRecordSnapshot] = await Promise.all([
      developmentSsrSemanticSnapshot(current.records),
      developmentSsrSemanticSnapshot(expectedRecords),
    ]);

    if (JSON.stringify(actualRecordSnapshot) !== JSON.stringify(expectedRecordSnapshot))
      return false;

    const [actualPublicFiles, expectedPublicFiles] = await Promise.all([
      developmentSsrBlobInventory(current.files),
      developmentSsrBlobInventory(host.verifiedCapture.publicFiles),
    ]);

    return JSON.stringify(actualPublicFiles) === JSON.stringify(expectedPublicFiles);
  } catch {
    return false;
  }
}

async function createDevelopmentSsrWatcherSet(
  root: string,
  selection: DevelopmentSsrSelection,
  host: DevelopmentSsrHost,
  onChange: () => void,
): Promise<DevelopmentSsrWatcherSet> {
  const fileGroups = new Map<string, Set<string>>();
  const watchedDirectories = new Set<string>();
  const recursiveDirectories = new Set<string>();
  const watchers = new Set<FSWatcher>();
  let changed = false;
  let watcherFailure: unknown;
  let disposed = false;
  const changedDuringCapture = (): void => {
    if (disposed) return;
    changed = true;
    onChange();
  };
  const addFile = (filename: string, declaredPluginWatch = false): void => {
    const path = resolve(filename);

    if (!declaredPluginWatch && developmentSsrGeneratedPath(root, path)) return;
    let directory = dirname(path);

    while (!existsSync(directory) && dirname(directory) !== directory)
      directory = dirname(directory);

    if (directory !== dirname(path)) {
      watchedDirectories.add(directory);
      return;
    }

    const entries = fileGroups.get(directory) ?? new Set<string>();

    entries.add(sourceKey(path));
    fileGroups.set(directory, entries);
  };
  const addDirectory = (directory: string, declaredPluginWatch = false): void => {
    const path = resolve(directory);

    if (!declaredPluginWatch && developmentSsrGeneratedPath(root, path)) return;

    if (existsSync(path) && statSync(path).isDirectory()) {
      watchedDirectories.add(path);
      recursiveDirectories.add(path);
    } else addFile(path, declaredPluginWatch);
  };

  for (const filename of developmentSsrWatchFiles(selection)) addFile(filename);

  for (const dependency of selection.inputCut.pluginInputs.watch) {
    if (dependency.kind === "directory") addDirectory(dependency.dir, true);
    else addFile(dependency.file, true);
  }

  if ("publicFiles" in host.verifiedCapture.hosting) {
    const currentPublic = await capturePublicFiles(
      root,
      host.verifiedCapture.capture.primary.manifest,
      (dependency) => {
        if (dependency.kind === "directory") addDirectory(dependency.dir);
        else addFile(dependency.file);
      },
    );

    for (const filename of currentPublic.sources.values()) addFile(filename);
  }

  const openWatcher = (directory: string, files?: ReadonlySet<string>, recursive = false): void => {
    if (!existsSync(directory) || !statSync(directory).isDirectory()) return;
    const onEvent = (_event: string, filename: string | Buffer | null): void => {
      if (
        files === undefined ||
        filename === null ||
        files.has(sourceKey(resolve(directory, filename.toString())))
      )
        changedDuringCapture();
    };
    const watcher = recursive
      ? watch(directory, { recursive: true }, onEvent)
      : watch(directory, onEvent);

    watcher.on("error", (error) => {
      watcherFailure ??= error;
      changedDuringCapture();
    });
    watchers.add(watcher);
  };

  const routeRoot = resolve(root, "src", "routes");
  const sourceRoot = resolve(root, "src");
  const routeWatchRoot = existsSync(routeRoot)
    ? routeRoot
    : existsSync(sourceRoot)
      ? sourceRoot
      : undefined;

  if (routeWatchRoot === undefined) addFile(sourceRoot);

  try {
    for (const directory of watchedDirectories)
      openWatcher(directory, undefined, recursiveDirectories.has(directory));

    for (const [directory, files] of fileGroups)
      if (!watchedDirectories.has(directory)) openWatcher(directory, files);

    if (routeWatchRoot !== undefined) openWatcher(routeWatchRoot, undefined, true);
  } catch (error) {
    const failures: unknown[] = [error];

    for (const watcher of watchers) {
      try {
        watcher.close();
      } catch (cleanup) {
        failures.push(cleanup);
      }
    }

    watchers.clear();

    throw failures.length === 1
      ? error
      : new AggregateError(failures, "Development SSR watcher setup and cleanup failed");
  }

  return Object.freeze({
    async isCurrent(): Promise<boolean> {
      if (changed || watcherFailure !== undefined || disposed) return false;
      const current = await developmentSsrFilesystemMatches(root, selection, host);

      return current && !changed && watcherFailure === undefined && !disposed;
    },
    close(): readonly unknown[] {
      if (disposed) return Object.freeze([]);
      disposed = true;
      const failures: unknown[] = [];

      for (const watcher of watchers) {
        try {
          watcher.close();
        } catch (error) {
          failures.push(error);
        }
      }

      watchers.clear();
      return Object.freeze(failures);
    },
  });
}

async function startDevelopmentSsrProject(
  root: string,
  options: DevelopmentOptions,
  initial: Extract<PreparedDevelopmentRevision, { readonly kind: "server" }>,
  usedAssetAttemptIds: Set<string>,
): Promise<ProjectServer> {
  const report = options.report ?? console.warn;
  let initialHost: DevelopmentSsrHost;

  try {
    const nativeLoadHolder = initial.lease.acquireNativeLoadHolder();

    initialHost = await createDevelopmentSsrHost(
      {
        issuedSelection: initial.selection,
        capture: initial.build.capture,
        deployment: initial.selection.deployment,
      },
      undefined,
      nativeLoadHolder,
    );
  } catch (error) {
    const cleanup = await initial.lease.finish("cancel");

    if (cleanup.failures.length)
      throw new AggregateError(
        [error, ...cleanup.failures],
        "Development SSR initial host creation and handoff failed",
        {
          cause: error,
        },
      );

    throw error;
  }

  let initialBuildIdentity: string;

  try {
    initialBuildIdentity = await developmentSsrFinalContentIdentity(initialHost);
  } catch (error) {
    try {
      await initialHost.resource.close();
    } catch (cleanup) {
      const leaseCleanup = await initial.lease.finish("cancel");

      throw new AggregateError(
        [error, cleanup, ...leaseCleanup.failures],
        "Development SSR initial identity and host cleanup failed",
        {
          cause: error,
        },
      );
    }

    const leaseCleanup = await initial.lease.finish("cancel");

    if (leaseCleanup.failures.length)
      throw new AggregateError(
        [error, ...leaseCleanup.failures],
        "Development SSR initial identity and handoff failed",
        {
          cause: error,
        },
      );

    throw error;
  }

  const epoch = randomUUID();
  let published = createPublishedDevelopmentSsrRevision(
    initialHost,
    initial.selection,
    Object.freeze({ epoch, sequence: 0, buildIdentity: initialBuildIdentity }),
  );
  let closed = false;
  let pending = false;
  let building: Promise<void> | undefined;
  let buildAbort: AbortController | undefined;
  let closing: Promise<void> | undefined;
  const watcherSets = new Set<DevelopmentSsrWatcherSet>();
  const recoveryWatcherSets = new Set<DevelopmentSsrWatcherSet>();
  const watcherCleanupFailures: unknown[] = [];
  const shutdownFailures: unknown[] = [];
  const recoveryLeases = new Set<DevelopmentSsrAttemptLease>();
  let activeWatcherSet: DevelopmentSsrWatcherSet | undefined;
  const retiredHosts = new WeakSet<DevelopmentSsrHost>();
  const retirements = new Map<DevelopmentSsrHost, Promise<void>>();
  const retireHost = (host: DevelopmentSsrHost): Promise<void> => {
    if (retiredHosts.has(host)) return Promise.resolve();

    const existing = retirements.get(host);

    if (existing) return existing;
    const retirement = Promise.resolve().then(() => host.resource.close());

    retirements.set(host, retirement);
    void retirement.then(
      () => {
        if (retirements.get(host) === retirement) retirements.delete(host);
        retiredHosts.add(host);
      },
      () => undefined,
    );
    return retirement;
  };
  const closeWatcherSet = (watcherSet: DevelopmentSsrWatcherSet): readonly unknown[] => {
    const failures = watcherSet.close();

    watcherCleanupFailures.push(...failures);
    watcherSets.delete(watcherSet);
    if (activeWatcherSet === watcherSet) activeWatcherSet = undefined;
    return failures;
  };
  const closeRecoveryLeases = async (): Promise<unknown[]> => {
    const failures: unknown[] = [];

    for (const lease of Array.from(recoveryLeases)) {
      try {
        const result = await lease.finish("cancel");

        failures.push(...result.failures);
      } catch (error) {
        failures.push(error);
      } finally {
        recoveryLeases.delete(lease);
      }
    }

    return failures;
  };
  const retainRecoveryLease = async (
    lease: DevelopmentSsrAttemptLease,
    watches: readonly PluginWatch[],
  ): Promise<DevelopmentSsrWatchOwnerResult> => {
    const previous = [...recoveryLeases].filter((item) => item !== lease);
    const retainedWatches = [...previous.flatMap((item) => item.watches), ...watches];
    const result = await lease.retain(retainedWatches);
    const failures = [...result.failures];

    recoveryLeases.add(lease);

    if (!result.failures.length) {
      for (const item of previous) {
        const priorResult = await item.finish("cancel");

        failures.push(...priorResult.failures);
        watcherCleanupFailures.push(...priorResult.failures);
        recoveryLeases.delete(item);
      }
    }

    return Object.freeze({ changed: result.changed, failures: Object.freeze(failures) });
  };
  const clients = new Map<ReadableStreamDefaultController<Uint8Array>, string>();
  const activeConnections = new Set<string>();
  const roots = new Map<string, string>();
  const encoder = new TextEncoder();
  const rememberRoot = (host: DevelopmentSsrHost): void => {
    const assetRoot = host.resource.host.mount.assetPath;

    roots.set(assetRoot, developmentClientSource(assetRoot));
  };
  const closeClient = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
    const connectionId = clients.get(controller);

    if (connectionId) activeConnections.delete(connectionId);
    clients.delete(controller);

    try {
      controller.close();
    } catch {
      // The client may already have disconnected.
    }
  };
  const sendRevision = (base: DevPublicationId, candidate: DevPublicationId): void => {
    for (const [controller, connection] of clients) {
      try {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              protocolVersion: LEGACY_DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION,
              connection,
              kind: "reload-only",
              base,
              candidate,
              reason: "incomplete-evidence",
            })}\n\n`,
          ),
        );
      } catch {
        closeClient(controller);
      }
    }
  };

  rememberRoot(initialHost);
  let unobservedStaleRetry = false;

  function queueRebuild(): void {
    if (closed) return;
    pending = true;
    unobservedStaleRetry = false;
    buildAbort?.abort();

    if (building) return;

    building = (async () => {
      while (pending && !closed) {
        pending = false;
        const controller = new AbortController();

        buildAbort = controller;

        let candidateHost: DevelopmentSsrHost | undefined;
        let candidateWatcherSet: DevelopmentSsrWatcherSet | undefined;
        let candidateLease: DevelopmentSsrAttemptLease | undefined;
        const disposeCandidate = async (): Promise<unknown[]> => {
          const failures: unknown[] = [];

          if (candidateWatcherSet) {
            failures.push(...closeWatcherSet(candidateWatcherSet));
            candidateWatcherSet = undefined;
          }

          if (candidateHost) {
            try {
              await retireHost(candidateHost);
            } catch (error) {
              failures.push(error);
            }

            candidateHost = undefined;
          }

          if (candidateLease) {
            const result = await candidateLease.finish("cancel");

            failures.push(...result.failures);
            candidateLease = undefined;
          }

          return failures;
        };

        try {
          const candidate = await prepareDevelopmentRevision(
            root,
            controller.signal,
            queueRebuild,
            usedAssetAttemptIds,
          );

          candidateLease = candidate.lease;

          if (candidate.kind !== "server")
            throw new ProjectError(
              "The changed project no longer selects its explicit development server target",
              [],
              { watch: candidate.build.watch ?? [] },
            );

          if (closed || controller.signal.aborted || pending) {
            const cleanup = await disposeCandidate();

            if (cleanup.length)
              throw new AggregateError(cleanup, "Development SSR stale candidate cleanup failed");

            continue;
          }

          const nativeLoadHolder = candidate.lease.acquireNativeLoadHolder();
          const nextHost = await createDevelopmentSsrHost(
            {
              issuedSelection: candidate.selection,
              capture: candidate.build.capture,
              deployment: candidate.selection.deployment,
            },
            undefined,
            nativeLoadHolder,
          );

          candidateHost = nextHost;

          if (closed || controller.signal.aborted || pending) {
            const cleanup = await disposeCandidate();

            if (cleanup.length)
              throw new AggregateError(cleanup, "Development SSR stale candidate cleanup failed");

            continue;
          }

          const finalContentIdentity = await developmentSsrFinalContentIdentity(nextHost);

          candidateWatcherSet = await createDevelopmentSsrWatcherSet(
            root,
            candidate.selection,
            nextHost,
            queueRebuild,
          );
          watcherSets.add(candidateWatcherSet);

          const candidateIsCurrent = await candidateWatcherSet.isCurrent();

          if (!candidateIsCurrent || closed || controller.signal.aborted || pending) {
            const alreadyQueued = pending || controller.signal.aborted;

            if (!closed && !alreadyQueued && !candidateIsCurrent) {
              if (unobservedStaleRetry) {
                const cleanup = await disposeCandidate();

                if (cleanup.length)
                  throw new AggregateError(
                    cleanup,
                    "Development SSR stale candidate cleanup failed",
                  );

                throw new ProjectError(
                  "Development SSR inputs changed repeatedly without a watcher event",
                );
              }

              unobservedStaleRetry = true;
              pending = true;
              controller.abort();
            }

            if (candidateWatcherSet && !closed) {
              recoveryWatcherSets.add(candidateWatcherSet);
              candidateWatcherSet = undefined;
            }

            const cleanup = await disposeCandidate();

            if (cleanup.length)
              throw new AggregateError(cleanup, "Development SSR stale candidate cleanup failed");

            continue;
          }

          const retained = await candidate.lease.retain(candidate.lease.watches);

          if (retained.failures.length)
            throw new AggregateError(
              retained.failures,
              "Development SSR candidate preparation handoff failed",
            );

          if (retained.changed)
            throw new ProjectError(
              "Development SSR candidate changed during preparation handoff",
              [],
              { watch: candidate.lease.watches },
            );

          const handoff = await candidate.lease.finish("handoff");

          if (handoff.failures.length) {
            if (candidateWatcherSet) {
              recoveryWatcherSets.add(candidateWatcherSet);
              candidateWatcherSet = undefined;
            }

            candidateLease = undefined;
            throw new AggregateError(
              handoff.failures,
              "Development SSR candidate watcher handoff failed",
            );
          }

          candidateLease = undefined;

          if (!candidateWatcherSet)
            throw new Error("Development SSR candidate watcher set was not installed");

          const currentAfterHandoff = await candidateWatcherSet.isCurrent();

          if (
            handoff.changed ||
            !currentAfterHandoff ||
            closed ||
            controller.signal.aborted ||
            pending
          ) {
            if (!closed && !pending && handoff.changed) {
              pending = true;
              controller.abort();
            }

            if (!closed && !pending && !currentAfterHandoff) {
              pending = true;
              controller.abort();
            }

            if (candidateWatcherSet && !closed) {
              recoveryWatcherSets.add(candidateWatcherSet);
              candidateWatcherSet = undefined;
            }

            const cleanup = await disposeCandidate();

            if (cleanup.length)
              throw new AggregateError(
                cleanup,
                "Development SSR changed candidate handoff cleanup failed",
              );

            continue;
          }

          const recoveryCleanup = await closeRecoveryLeases();

          if (recoveryCleanup.length)
            throw new AggregateError(
              recoveryCleanup,
              "Development SSR recovery watcher handoff failed",
            );

          const recoveryWatcherCleanup: unknown[] = [];

          for (const watcherSet of Array.from(recoveryWatcherSets)) {
            recoveryWatcherCleanup.push(...closeWatcherSet(watcherSet));
            recoveryWatcherSets.delete(watcherSet);
          }

          if (recoveryWatcherCleanup.length)
            throw new AggregateError(
              recoveryWatcherCleanup,
              "Development SSR recovery watcher cleanup failed",
            );

          if (closed || controller.signal.aborted || pending) {
            const cleanup = await disposeCandidate();

            if (cleanup.length)
              throw new AggregateError(
                cleanup,
                "Development SSR candidate became stale during recovery handoff",
              );

            continue;
          }

          unobservedStaleRetry = false;

          if (finalContentIdentity === published.publication.buildIdentity) {
            const unchangedHost = candidateHost;
            const unchangedWatcherSet = candidateWatcherSet;
            const previousWatcherSet = activeWatcherSet;

            candidateHost = undefined;
            candidateWatcherSet = undefined;
            activeWatcherSet = unchangedWatcherSet;
            const cleanup: unknown[] = [];

            if (previousWatcherSet && previousWatcherSet !== unchangedWatcherSet)
              cleanup.push(...closeWatcherSet(previousWatcherSet));

            if (unchangedHost) {
              try {
                await retireHost(unchangedHost);
              } catch (error) {
                cleanup.push(error);
              }
            }

            if (cleanup.length)
              throw new AggregateError(
                cleanup,
                "Development SSR unchanged candidate handoff failed",
              );

            continue;
          }

          const previous = published;
          const nextPublication = advanceDevelopmentPublication(
            previous.publication,
            finalContentIdentity,
          ).publication;
          const nextPublished = createPublishedDevelopmentSsrRevision(
            nextHost,
            candidate.selection,
            nextPublication,
          );
          const previousWatcherSet = activeWatcherSet;

          published = nextPublished;
          activeWatcherSet = candidateWatcherSet;
          candidateHost = undefined;
          candidateWatcherSet = undefined;
          rememberRoot(published.host);
          sendRevision(previous.publication, published.publication);

          if (previousWatcherSet) {
            const watcherFailures = closeWatcherSet(previousWatcherSet);

            if (watcherFailures.length)
              report(
                String(
                  new AggregateError(watcherFailures, "Development SSR old watcher cleanup failed"),
                ),
              );
          }

          try {
            await retireHost(previous.host);
          } catch (cleanup) {
            report(
              `Development SSR replaced the old host but could not fully retire it: ${String(cleanup)}`,
            );
          }
        } catch (error) {
          const failedLease = candidateLease ?? takeDevelopmentSsrAttemptLease(error);

          candidateLease = undefined;
          const declaredWatches = error instanceof ProjectError ? (error.watch ?? []) : [];
          const recoveryWatches = [...declaredWatches, ...(failedLease?.watches ?? [])];
          const recoveryFailures: unknown[] = [];

          if (candidateWatcherSet && !closed) {
            recoveryWatcherSets.add(candidateWatcherSet);
            candidateWatcherSet = undefined;
          }

          if (failedLease) {
            if (!closed && recoveryWatches.length) {
              try {
                const result = await retainRecoveryLease(failedLease, recoveryWatches);

                recoveryFailures.push(...result.failures);

                if (result.changed && !pending) {
                  pending = true;
                  controller.abort();
                }
              } catch (failure) {
                recoveryFailures.push(failure);
              }
            } else {
              const result = await failedLease.finish("cancel");

              recoveryFailures.push(...result.failures);
            }
          }

          const cleanup = await disposeCandidate();

          recoveryFailures.push(...cleanup);
          const aborted =
            (closed || controller.signal.aborted || pending) &&
            error instanceof Error &&
            error.name === "AbortError";

          if (closed && (!aborted || recoveryFailures.length)) {
            for (const failure of [error, ...recoveryFailures])
              if (!shutdownFailures.includes(failure)) shutdownFailures.push(failure);
          }

          if (!aborted || recoveryFailures.length) {
            const failure = recoveryFailures.length
              ? new AggregateError(
                  [error, ...recoveryFailures],
                  "Development SSR rebuild and candidate cleanup failed",
                  {
                    cause: error,
                  },
                )
              : error;

            report(String(failure));
          }
        } finally {
          if (buildAbort === controller) buildAbort = undefined;
        }
      }
    })().finally(() => {
      building = undefined;
    });
  }

  let initialWatcherReady = false;
  let initialWatcherChanged = false;

  initial.lease.setOnChange(() => {
    if (initialWatcherReady) queueRebuild();
    else initialWatcherChanged = true;
  });

  let server: ReturnType<typeof Bun.serve> | undefined;
  const createServer = (): ReturnType<typeof Bun.serve> =>
    Bun.serve({
      hostname: "127.0.0.1",
      port: options.port ?? 5173,
      async fetch(request, connection) {
        const url = new URL(request.url);

        for (const [assetRoot, client] of roots) {
          if (url.pathname === `${assetRoot}/events` && request.method === "GET") {
            const protocols = url.searchParams.getAll("protocol");
            const connectionIds = url.searchParams.getAll("connection");
            const connectionId = connectionIds[0];

            if (
              protocols.length !== 1 ||
              protocols[0] !== String(LEGACY_DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION) ||
              url.searchParams.has("root") ||
              connectionIds.length !== 1 ||
              !connectionId ||
              !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
                connectionId,
              )
            )
              return new Response("Invalid development connection", { status: 400 });

            if (activeConnections.has(connectionId))
              return new Response("Development connection already active", { status: 409 });

            activeConnections.add(connectionId);
            const current = published.publication;

            connection.timeout(request, 0);
            let controller: ReadableStreamDefaultController<Uint8Array>;
            const stream = new ReadableStream<Uint8Array>({
              start(value) {
                controller = value;
                clients.set(value, connectionId);
                value.enqueue(encoder.encode(": connected\n\n"));
                value.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({
                      protocolVersion: LEGACY_DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION,
                      connection: connectionId,
                      kind: "resynchronize",
                      current,
                    })}\n\n`,
                  ),
                );
              },
              cancel() {
                closeClient(controller);
              },
            });

            return new Response(stream, {
              headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
            });
          }

          if (url.pathname === `${assetRoot}/warnings` && request.method === "POST") {
            if (request.headers.get("origin") !== url.origin)
              return new Response("Forbidden origin", { status: 403 });

            const message = await request.text();

            if (message.length > 16_384) return new Response("Warning too long", { status: 413 });
            report(message);
            return new Response(null, { status: 204 });
          }

          if (url.pathname === `${assetRoot}/client.js` && request.method === "GET")
            return new Response(client, {
              headers: { "cache-control": "no-cache", "x-content-type-options": "nosniff" },
            });
        }

        const current = published;
        const response = await current.host.resource.host.handle(request);

        if (!response) return new Response(null, { status: 404 });

        if (
          !isDevelopmentDocument(
            request,
            response,
            url.pathname,
            current.host.resource.host.mount,
            current.host.verifiedCapture.publicFiles,
          )
        )
          return response;

        const body = await response.text();
        const assetRoot = current.host.resource.host.mount.assetPath;
        const metadata =
          `<meta name="hesperia-development-publication" content="${escapeHtmlAttribute(JSON.stringify(current.publication))}">` +
          `<meta name="hesperia-development-events" content="${escapeHtmlAttribute(`${assetRoot}/events`)}">`;

        if (!/<head(?:\s[^>]*)?>/iu.test(body))
          throw new TypeError("Development SSR document has no metadata insertion point");

        const withMetadata = body.replace(
          /<head(?:\s[^>]*)?>/iu,
          (opening) => `${opening}${metadata}`,
        );
        const html = withMetadata.replace(
          '<script type="module" src=',
          `<script type="module" src="${escapeHtmlAttribute(`${assetRoot}/client.js`)}"></script><script type="module" src=`,
        );
        const headers = new Headers(response.headers);

        headers.delete("content-length");

        return new Response(html, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      },
    });

  try {
    activeWatcherSet = await createDevelopmentSsrWatcherSet(
      root,
      initial.selection,
      initialHost,
      () => {
        if (initialWatcherReady) queueRebuild();
        else initialWatcherChanged = true;
      },
    );
    watcherSets.add(activeWatcherSet);

    const stagedHandoff = await initial.lease.retain(initial.lease.watches);

    if (stagedHandoff.failures.length)
      throw new AggregateError(
        stagedHandoff.failures,
        "Development SSR initial preparation handoff failed",
      );

    let initialIsCurrent = await activeWatcherSet.isCurrent();
    let initialNeedsRebuild = stagedHandoff.changed || initialWatcherChanged || !initialIsCurrent;

    while (initialNeedsRebuild) {
      initialWatcherChanged = false;
      const previousWatcherSet: DevelopmentSsrWatcherSet | undefined = activeWatcherSet;

      queueRebuild();
      await building;

      if (
        closed ||
        !activeWatcherSet ||
        activeWatcherSet === previousWatcherSet ||
        !(await activeWatcherSet.isCurrent())
      )
        throw new ProjectError(
          "Development SSR initial inputs changed without a current replacement",
        );

      initialIsCurrent = await activeWatcherSet.isCurrent();
      initialNeedsRebuild = initialWatcherChanged || !initialIsCurrent;
    }

    const handoff = await initial.lease.finish("handoff");

    if (handoff.failures.length)
      throw new AggregateError(handoff.failures, "Development SSR initial watcher handoff failed");

    if (initialWatcherChanged || !(await activeWatcherSet.isCurrent())) {
      initialWatcherChanged = false;
      const previousWatcherSet = activeWatcherSet;

      queueRebuild();
      await building;

      if (
        closed ||
        !activeWatcherSet ||
        activeWatcherSet === previousWatcherSet ||
        !(await activeWatcherSet.isCurrent())
      )
        throw new ProjectError("Development SSR initial inputs changed during watcher handoff");
    }

    initialWatcherReady = true;
    server = createServer();
  } catch (error) {
    closed = true;
    pending = false;
    buildAbort?.abort();
    const failures: unknown[] = [error];

    if (server) {
      try {
        await server.stop(true);
      } catch (cleanup) {
        failures.push(cleanup);
      }
    }

    if (building) {
      try {
        await building;
      } catch (cleanup) {
        failures.push(cleanup);
      }
    }

    failures.push(...shutdownFailures);

    try {
      const leaseCleanup = await initial.lease.finish("cancel");

      failures.push(...leaseCleanup.failures);
    } catch (cleanup) {
      failures.push(cleanup);
    }

    failures.push(...(await closeRecoveryLeases()));

    for (const watcherSet of Array.from(recoveryWatcherSets)) {
      closeWatcherSet(watcherSet);
      recoveryWatcherSets.delete(watcherSet);
    }

    for (const watcherSet of Array.from(watcherSets)) closeWatcherSet(watcherSet);
    recoveryWatcherSets.clear();
    failures.push(...watcherCleanupFailures);

    void retireHost(published.host);
    const retired = await Promise.allSettled(retirements.values());

    for (const result of retired) if (result.status === "rejected") failures.push(result.reason);

    throw failures.length === 1
      ? error
      : new AggregateError(failures, "Development SSR startup and initial watcher cleanup failed");
  }

  if (!server) throw new Error("Development SSR listener was not created after watcher handoff");
  const runningServer = server;

  return {
    url: runningServer.url,
    close(): Promise<void> {
      if (closing) return closing;
      closed = true;

      let resolveClosing!: () => void;
      let rejectClosing!: (error: unknown) => void;

      closing = new Promise<void>((resolve, reject) => {
        resolveClosing = resolve;
        rejectClosing = reject;
      });

      void (async () => {
        try {
          const failures: unknown[] = [];

          try {
            buildAbort?.abort();
          } catch (error) {
            failures.push(error);
          }

          for (const watcherSet of watcherSets) closeWatcherSet(watcherSet);
          for (const client of clients.keys()) closeClient(client);
          clients.clear();
          activeConnections.clear();

          try {
            await runningServer.stop(true);
          } catch (error) {
            failures.push(error);
          }

          try {
            await building;
          } catch (error) {
            failures.push(error);
          }

          failures.push(...shutdownFailures);

          failures.push(...(await closeRecoveryLeases()));
          failures.push(...watcherCleanupFailures);

          try {
            await retireHost(published.host);
          } catch (error) {
            failures.push(error);
          }

          for (const watcherSet of watcherSets) failures.push(...closeWatcherSet(watcherSet));
          recoveryWatcherSets.clear();

          const retired = await Promise.allSettled(retirements.values());

          for (const result of retired)
            if (result.status === "rejected") failures.push(result.reason);

          roots.clear();

          if (failures.length)
            throw new AggregateError(failures, "Development SSR server shutdown failed");

          resolveClosing();
        } catch (error) {
          rejectClosing(error);
        }
      })();

      return closing;
    },
  };
}

async function developmentCapture(
  build: BrowserBuild,
  previous?: DevelopmentCapture,
  retired: ReadonlySet<string> = new Set(),
  workerUpdate?: WorkerUpdateProvenance,
): Promise<DevelopmentCapture> {
  if (build.hosting.mode !== "development")
    throw new TypeError("The development server requires a development build");

  const styleRevision = build.styleRevision ? structuredClone(build.styleRevision) : undefined;
  const provenance = developmentUpdateProvenance(build);
  const update = provenance?.requestId
    ? workerUpdate?.requestId === provenance.requestId
      ? workerUpdate.capture
      : undefined
    : developmentUpdateCapture(build);
  const updateFields = update
    ? developmentOwnDataFields(update, "Development update capture")
    : undefined;
  const definitionsAssociation =
    updateFields && Object.hasOwn(updateFields, "definitionsAssociation")
      ? snapshotDevelopmentDefinitionsAssociation(updateFields.definitionsAssociation)
      : undefined;

  if (definitionsAssociation)
    await verifyDevelopmentDefinitionsAssets(definitionsAssociation, build);

  if (
    definitionsAssociation &&
    (provenance
      ? developmentUpdateProvenance(build) !== provenance
      : developmentUpdateCapture(build) !== update)
  )
    throw new TypeError(
      "Development definitions association lost its exact candidate-build custody",
    );

  const assets = new Map<string, HostingAssetRecord>();
  const files = new Map<string, Blob>();

  for (const asset of build.hosting.assets) {
    assets.set(asset.path, asset);

    const blob = build.files.get(asset.path);

    if (!blob)
      throw new TypeError(
        `Development build omitted ${asset.path}; captured assets: ${[...build.files.keys()]
          .filter((path) => path.startsWith("/assets/"))
          .join(", ")}`,
      );

    files.set(asset.path, blob);
  }

  if (previous) {
    for (const asset of previous.hosting.assets) {
      if (assets.has(asset.path) || retired.has(asset.path)) continue;

      assets.set(asset.path, asset);

      const blob = previous.files.get(asset.path);

      if (blob) files.set(asset.path, blob);
    }
  }

  const managedAssets = [...assets.values()].sort((left, right) =>
    left.path.localeCompare(right.path),
  );
  const metadata: DevelopmentCaptureMetadata = {
    files,
    ...(styleRevision ? { styleRevision } : {}),
    update: Object.freeze({
      kind: "reload-only" as const,
      reason: update?.kind === "reload-only" ? update.reason : ("incomplete-evidence" as const),
      ...(!previous && update?.kind === "reload-only" && update.staticProjectPolicy
        ? { staticProjectPolicy: update.staticProjectPolicy }
        : {}),
      ...(definitionsAssociation ? { definitionsAssociation } : {}),
    }),
    ...(provenance?.requestId ? { workerRequestId: provenance.requestId } : {}),
    sourceFiles: [
      ...new Set([
        ...build.sources.filter((source) => existsSync(source)).map(canonicalSource),
        ...(previous?.sourceFiles.filter((source) => existsSync(source)) ?? []),
      ]),
    ],
    ...(build.developmentDependencies
      ? {
          dependencies: {
            ...build.developmentDependencies,
            shared: [
              ...new Set([
                ...build.developmentDependencies.shared,
                ...(previous?.dependencies?.shared ?? []),
              ]),
            ],
            routes: build.developmentDependencies.routes.map((route) => ({
              routeId: route.routeId,
              sources: [
                ...new Set([
                  ...route.sources,
                  ...(previous?.dependencies?.routes.find(
                    (prior) => prior.routeId === route.routeId,
                  )?.sources ?? []),
                ]),
              ],
            })),
            assets: Object.fromEntries([
              ...Object.entries(previous?.dependencies?.assets ?? {}).filter(([path]) =>
                files.has(path),
              ),
              ...Object.entries(build.developmentDependencies.assets),
            ]),
          },
        }
      : {}),
  };

  if ("publicFiles" in build) {
    const currentHosting = snapshotDevelopmentHosting(build.hosting);

    if (currentHosting.version !== 2)
      throw new TypeError("A version 2 build must include its public-file hosting record");

    return {
      ...metadata,
      hosting: { ...currentHosting, assets: managedAssets },
      publicFiles: new Map(build.publicFiles),
    };
  }

  const currentHosting = snapshotDevelopmentHosting(build.hosting);

  if (currentHosting.version !== 1)
    throw new TypeError("A version 1 build cannot include a public-file hosting record");

  return { ...metadata, hosting: { ...currentHosting, assets: managedAssets } };
}

function developmentOwnDataFields(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`${label} must be a data record`);

  const prototype = Reflect.getPrototypeOf(value);

  if (prototype !== null && prototype !== Object.prototype)
    throw new TypeError(`${label} must be plain data`);

  const fields: Record<string, unknown> = Object.create(null);

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw new TypeError(`${label} cannot contain symbol keys`);

    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new TypeError(`${label}.${key} must be an own data property`);

    fields[key] = descriptor.value;
  }

  return fields;
}

function developmentOwnDataArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value) || Reflect.getPrototypeOf(value) !== Array.prototype)
    throw new TypeError(`${label} must be an ordinary array`);

  const keys = Reflect.ownKeys(value);
  const keySet = new Set(keys);

  if (keys.length !== value.length + 1 || !keySet.has("length"))
    throw new TypeError(`${label} must be a dense array without extra properties`);

  const result: unknown[] = [];

  for (let index = 0; index < value.length; index++) {
    const key = String(index);
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor) || !keySet.has(key))
      throw new TypeError(`${label}[${index}] must be an own data element`);

    result.push(descriptor.value);
  }

  return result;
}

function snapshotDevelopmentDefinitionsAssociation(
  value: unknown,
): DevelopmentDefinitionsAssociationV1 {
  const fields = developmentOwnDataFields(value, "Development definitions association");
  const version = fields.version;
  const entry = fields.entry;
  const rawOutputs = fields.outputs;
  const rawImports = fields.imports;
  const graphDigest = fields.graphDigest;

  if (
    Reflect.ownKeys(fields).length !== 5 ||
    version !== 1 ||
    typeof entry !== "string" ||
    !isCanonicalDevelopmentAssetKey(entry) ||
    !Array.isArray(rawOutputs) ||
    rawOutputs.length === 0 ||
    !Array.isArray(rawImports) ||
    typeof graphDigest !== "string" ||
    !/^[0-9a-f]{64}$/u.test(graphDigest)
  )
    throw new TypeError("Development definitions association has invalid identity fields");

  const outputValues = developmentOwnDataArray(rawOutputs, "Development definitions outputs");
  const importValues = developmentOwnDataArray(rawImports, "Development definitions imports");
  const outputKeys = new Set<string>();
  let previousOutput: string | undefined;
  const outputs = outputValues.map((value, index) => {
    const output = developmentOwnDataFields(value, `Development definitions output[${index}]`);

    if (
      Reflect.ownKeys(output).length !== 3 ||
      typeof output.key !== "string" ||
      !isCanonicalDevelopmentAssetKey(output.key) ||
      typeof output.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/u.test(output.sha256) ||
      typeof output.mediaType !== "string" ||
      output.mediaType.length === 0 ||
      output.mediaType.trim() !== output.mediaType ||
      hasAsciiControlCharacter(output.mediaType) ||
      outputKeys.has(output.key) ||
      (previousOutput !== undefined && previousOutput >= output.key)
    )
      throw new TypeError(`Development definitions output[${index}] is invalid or noncanonical`);

    outputKeys.add(output.key);
    previousOutput = output.key;

    return Object.freeze({ key: output.key, sha256: output.sha256, mediaType: output.mediaType });
  });

  if (!outputKeys.has(entry))
    throw new TypeError("Development definitions entry is absent from its output closure");

  const imports = importValues.map((value, index) => {
    const edge = developmentOwnDataFields(value, `Development definitions import[${index}]`);

    if (
      Reflect.ownKeys(edge).length !== 4 ||
      typeof edge.from !== "string" ||
      !outputKeys.has(edge.from) ||
      typeof edge.specifier !== "string" ||
      edge.specifier.length === 0 ||
      hasAsciiControlCharacter(edge.specifier) ||
      (edge.kind !== "static" && edge.kind !== "dynamic") ||
      typeof edge.to !== "string" ||
      !outputKeys.has(edge.to)
    )
      throw new TypeError(`Development definitions import[${index}] is unresolved or invalid`);

    return Object.freeze({
      from: edge.from,
      specifier: edge.specifier,
      kind: edge.kind,
      to: edge.to,
    });
  });

  for (let index = 1; index < imports.length; index++) {
    const previous = imports[index - 1]!;
    const current = imports[index]!;

    if (compareDevelopmentDefinitionsImport(previous, current) >= 0)
      throw new TypeError("Development definitions imports are not uniquely ordered");

    if (
      previous.from === current.from &&
      previous.specifier === current.specifier &&
      previous.kind === current.kind &&
      previous.to !== current.to
    )
      throw new TypeError("Development definitions import identity has ambiguous targets");
  }

  const reachable = new Set<string>();
  const pending = [entry];

  while (pending.length) {
    const key = pending.pop()!;

    if (reachable.has(key)) continue;
    reachable.add(key);

    for (const edge of imports)
      if (edge.from === key && !reachable.has(edge.to)) pending.push(edge.to);
  }

  if (reachable.size !== outputs.length)
    throw new TypeError("Development definitions outputs include unreachable files");

  const association: DevelopmentDefinitionsAssociationV1 = Object.freeze({
    version,
    entry,
    outputs: Object.freeze(outputs),
    imports: Object.freeze(imports),
    graphDigest,
  });
  const digestSource = JSON.stringify([
    "hesperia-development-definitions-graph-v1",
    association.entry,
    association.outputs.map((output) => [output.key, output.sha256, output.mediaType]),
    association.imports.map((edge) => [edge.from, edge.specifier, edge.kind, edge.to]),
  ]);
  const computedGraphDigest = new Bun.CryptoHasher("sha256").update(digestSource).digest("hex");

  if (computedGraphDigest !== association.graphDigest)
    throw new TypeError("Development definitions graph digest does not match its output closure");

  return association;
}

function isCanonicalDevelopmentAssetKey(value: string): boolean {
  if (
    !value.startsWith("/assets/") ||
    value.includes("?") ||
    value.includes("#") ||
    value.includes("\\") ||
    hasAsciiControlCharacter(value)
  )
    return false;

  try {
    const segments = value
      .slice(1)
      .split("/")
      .map((segment) => {
        const decoded = decodeURIComponent(segment);

        if (
          !decoded ||
          decoded === "." ||
          decoded === ".." ||
          decoded.includes("/") ||
          decoded.includes("\\") ||
          hasAsciiControlCharacter(decoded)
        )
          return undefined;

        return decoded.replaceAll("%", "%25");
      });

    if (segments.some((segment) => segment === undefined)) return false;
    const url = new URL("https://hesperia.invalid");

    url.pathname = `/${segments.join("/")}`;

    return url.pathname === value;
  } catch {
    return false;
  }
}

function compareDevelopmentDefinitionsImport(
  left: DevelopmentDefinitionsAssociationV1["imports"][number],
  right: DevelopmentDefinitionsAssociationV1["imports"][number],
): number {
  const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

  return (
    compare(left.from, right.from) ||
    compare(left.specifier, right.specifier) ||
    compare(left.kind, right.kind) ||
    compare(left.to, right.to)
  );
}

async function verifyDevelopmentDefinitionsAssets(
  association: DevelopmentDefinitionsAssociationV1,
  build: BrowserBuild,
): Promise<void> {
  if (
    !(build.files instanceof Map) ||
    Reflect.getPrototypeOf(build.files) !== Map.prototype ||
    Reflect.ownKeys(build.files).length !== 0
  )
    throw new TypeError("Development build files are not a canonical captured map");

  const assets = new Map<string, HostingAssetRecord>();

  for (const asset of build.hosting.assets) {
    if (assets.has(asset.path))
      throw new TypeError("Development build has duplicate managed asset keys");

    assets.set(asset.path, asset);
  }

  for (const output of association.outputs) {
    const asset = assets.get(output.key);
    const blob = Map.prototype.get.call(build.files, output.key) as Blob | undefined;

    if (
      !asset ||
      !blob ||
      asset.sha256 !== output.sha256 ||
      asset.contentType !== output.mediaType ||
      blob.type !== output.mediaType
    )
      throw new TypeError(
        `Development definitions output does not match candidate-owned bytes: ${output.key}`,
      );

    const digest = new Bun.CryptoHasher("sha256")
      .update(new Uint8Array(await blob.arrayBuffer()))
      .digest("hex");

    if (digest !== output.sha256)
      throw new TypeError(
        `Development definitions bytes changed before Host creation: ${output.key}`,
      );
  }
}

function snapshotDevelopmentHosting(
  hosting: HostingRecordV1 | HostingRecordV2,
): HostingRecordV1 | HostingRecordV2 {
  const assets = Object.freeze(hosting.assets.map((asset) => Object.freeze({ ...asset })));

  if (hosting.version === 2) {
    const publicFiles: readonly HostingPublicFileRecord[] = Object.freeze(
      hosting.publicFiles.map((file) => Object.freeze({ ...file })),
    );

    return Object.freeze({ ...hosting, assets, publicFiles });
  }

  return Object.freeze({ ...hosting, assets });
}

function developmentHostInput(capture: CapturedBuild, files = capture.files): CapturedBuild {
  if ("publicFiles" in capture)
    return { hosting: capture.hosting, files, publicFiles: capture.publicFiles };

  return { hosting: capture.hosting, files };
}

export async function createManagedDevelopmentHost(
  build: DevelopmentBuild,
  preparation: ProjectManagedBrowserPreparationV1,
  readPreparation: (actual: DevelopmentBuild) => ProjectManagedBrowserPreparationV1 | undefined,
): Promise<ManagedBrowserDevelopmentHostArtifacts> {
  const files = new Map(build.files);

  if (!files.delete("/hesperia-build.json"))
    throw new ProjectError("Managed browser build omitted its control record");

  const inventory = developmentHostInput(build, files);

  return createHostForManagedBrowserDevelopment(inventory, (candidate) =>
    candidate === inventory && readPreparation(build) === preparation ? preparation : undefined,
  );
}

function snapshotDevelopmentCapture(
  capture: DevelopmentCapture,
): DevelopmentCaptureSnapshot | undefined {
  try {
    const keys = Reflect.ownKeys(capture);
    const values: (readonly [string, unknown])[] = [];
    const metadata: (readonly [string, DevelopmentDataSnapshot])[] = [];

    for (const key of keys) {
      if (typeof key !== "string") return undefined;
      const descriptor = Reflect.getOwnPropertyDescriptor(capture, key);

      if (!descriptor || !("value" in descriptor)) return undefined;

      values.push(Object.freeze([key, descriptor.value] as const));

      if (key !== "files" && key !== "publicFiles") {
        const value = snapshotDevelopmentData(descriptor.value);

        if (!value) return undefined;
        metadata.push(Object.freeze([key, value] as const));
      }
    }

    const maps: DevelopmentCaptureMapSnapshot[] = [];

    for (const field of ["files", "publicFiles"] as const) {
      const descriptor = Reflect.getOwnPropertyDescriptor(capture, field);

      if (!descriptor || !("value" in descriptor)) continue;
      if (!(descriptor.value instanceof Map)) return undefined;

      const prototype = Reflect.getPrototypeOf(descriptor.value);

      if (prototype !== Map.prototype) return undefined;

      const ownKeys = Reflect.ownKeys(descriptor.value);

      if (ownKeys.length) return undefined;

      const entries: (readonly [string, Blob])[] = [];

      for (const [key, blob] of Map.prototype.entries.call(descriptor.value)) {
        if (typeof key !== "string" || !(blob instanceof Blob)) return undefined;
        entries.push(Object.freeze([key, blob] as const));
      }

      maps.push(
        Object.freeze({
          field,
          map: descriptor.value,
          prototype,
          ownKeys: Object.freeze(ownKeys),
          entries: Object.freeze(entries),
        }),
      );
    }

    if (!maps.some(({ field }) => field === "files")) return undefined;

    return Object.freeze({
      keys: Object.freeze(keys),
      values: Object.freeze(values),
      metadata: Object.freeze(metadata),
      maps: Object.freeze(maps),
    });
  } catch {
    return undefined;
  }
}

function developmentCaptureMatchesSnapshot(
  capture: DevelopmentCapture,
  snapshot: DevelopmentCaptureSnapshot,
): boolean {
  const current = snapshotDevelopmentCapture(capture);

  return Boolean(
    current &&
    current.keys.length === snapshot.keys.length &&
    current.keys.every((key, index) => key === snapshot.keys[index]) &&
    current.values.length === snapshot.values.length &&
    current.values.every(
      ([key, value], index) =>
        key === snapshot.values[index]?.[0] && value === snapshot.values[index]?.[1],
    ) &&
    current.metadata.length === snapshot.metadata.length &&
    current.metadata.every(([key, value], index) => {
      const previous = snapshot.metadata[index];

      return Boolean(
        previous && key === previous[0] && sameDevelopmentDataSnapshot(value, previous[1]),
      );
    }) &&
    current.maps.length === snapshot.maps.length &&
    current.maps.every((map, index) => {
      const previous = snapshot.maps[index];

      return Boolean(
        previous &&
        map.field === previous.field &&
        map.map === previous.map &&
        map.prototype === previous.prototype &&
        map.ownKeys.length === previous.ownKeys.length &&
        map.ownKeys.every((key, keyIndex) => key === previous.ownKeys[keyIndex]) &&
        map.entries.length === previous.entries.length &&
        map.entries.every(
          ([key, blob], entryIndex) =>
            key === previous.entries[entryIndex]?.[0] && blob === previous.entries[entryIndex]?.[1],
        ),
      );
    }),
  );
}

async function createDevelopmentHost(
  capture: DevelopmentCapture,
  retainedHost?: ApplicationHost,
): Promise<{
  readonly host: ApplicationHost;
  readonly buildIdentity: DevPublicationId["buildIdentity"];
}> {
  const initialCaptureSnapshot = snapshotDevelopmentCapture(capture);
  const host = retainedHost ?? (await createHost(developmentHostInput(capture)));
  const generatedAssets = readResolvedGeneratedAssets(host.generatedAssets);
  const buildIdentity = await developmentBuildIdentity(capture, host.generatedAssets);

  if (
    initialCaptureSnapshot &&
    generatedAssets &&
    developmentCaptureMatchesSnapshot(capture, initialCaptureSnapshot)
  )
    developmentCaptureHosts.set(
      capture,
      Object.freeze({
        host,
        capture: initialCaptureSnapshot,
        generatedAssetsReference: host.generatedAssets,
        generatedAssets,
        buildIdentity,
        ...(capture.update.definitionsAssociation
          ? { definitionsAssociation: capture.update.definitionsAssociation }
          : {}),
      }),
    );

  return Object.freeze({ host, buildIdentity });
}

function publishDevelopmentCapture(
  capture: DevelopmentCapture,
  host: ApplicationHost,
  fingerprint: string,
  publication: DevPublicationId,
  reusedPublication?: PublishedDevelopmentRevision,
  managedBrowserReceipt?: ManagedBrowserMainReceipt,
): PublishedDevelopmentRevision {
  const projectPolicy = resolvedDevelopmentProjectPolicy(capture, host, publication);
  const binding = developmentCaptureHosts.get(capture);
  const candidateAssociation = binding?.definitionsAssociation;
  const previousDefinitions = reusedPublication?.definitions;
  const candidateBindingIsCurrent = Boolean(
    binding &&
    candidateAssociation &&
    binding.buildIdentity === publication.buildIdentity &&
    developmentCaptureMatchesSnapshot(capture, binding.capture) &&
    capture.update.definitionsAssociation === candidateAssociation,
  );
  const currentGeneratedAssets = readResolvedGeneratedAssets(host.generatedAssets);
  const hostAssociationIsCurrent = Boolean(
    candidateBindingIsCurrent &&
    binding &&
    binding.host === host &&
    host.generatedAssets === binding.generatedAssetsReference &&
    currentGeneratedAssets &&
    sameResolvedGeneratedAssets(currentGeneratedAssets, binding.generatedAssets),
  );
  const reusedHostAssociationIsCurrent = Boolean(
    candidateBindingIsCurrent &&
    binding &&
    candidateAssociation &&
    reusedPublication?.host === host &&
    reusedPublication.publication === publication &&
    previousDefinitions?.host === host &&
    previousDefinitions.publication === publication &&
    previousDefinitions.association.entry === candidateAssociation.entry &&
    previousDefinitions.association.graphDigest === candidateAssociation.graphDigest &&
    currentGeneratedAssets &&
    sameResolvedGeneratedAssets(currentGeneratedAssets, binding.generatedAssets) &&
    sameResolvedGeneratedAssets(currentGeneratedAssets, previousDefinitions.generatedAssets),
  );
  const definitionsAssociation =
    binding && candidateAssociation && (hostAssociationIsCurrent || reusedHostAssociationIsCurrent)
      ? Object.freeze({
          association: candidateAssociation,
          host,
          generatedAssets: binding.generatedAssets,
          publication,
        })
      : undefined;
  const update =
    capture.update.definitionsAssociation && !definitionsAssociation
      ? Object.freeze({
          kind: "reload-only" as const,
          reason: capture.update.reason,
          ...(capture.update.staticProjectPolicy
            ? { staticProjectPolicy: capture.update.staticProjectPolicy }
            : {}),
        })
      : capture.update;

  return {
    ...capture,
    update,
    host,
    fingerprint,
    publication,
    projectPolicy,
    ...(managedBrowserReceipt ? { managedBrowserReceipt } : {}),
    ...(definitionsAssociation ? { definitions: definitionsAssociation } : {}),
  };
}

function resolvedDevelopmentProjectPolicy(
  capture: DevelopmentCapture,
  host: ApplicationHost,
  publication: DevPublicationId,
): CompiledRootPolicyEvidence {
  const binding = developmentCaptureHosts.get(capture);

  if (
    !binding ||
    binding.host !== host ||
    binding.buildIdentity !== publication.buildIdentity ||
    !developmentCaptureMatchesSnapshot(capture, binding.capture) ||
    host.generatedAssets !== binding.generatedAssetsReference
  )
    return Object.freeze({ kind: "unproved" as const, reason: "policy-join" as const });

  const policy = snapshotDevelopmentStaticProjectPolicy(capture.update.staticProjectPolicy);
  const generatedAssets = readResolvedGeneratedAssets(host.generatedAssets);

  if (
    !policy ||
    !generatedAssets ||
    !sameResolvedGeneratedAssets(generatedAssets, binding.generatedAssets)
  )
    return Object.freeze({ kind: "unproved" as const, reason: "missing-policy" as const });

  return Object.freeze({ kind: "resolved" as const, policy, generatedAssets });
}

function sameResolvedGeneratedAssets(
  left: ResolvedGeneratedAssets,
  right: ResolvedGeneratedAssets,
): boolean {
  return (
    left.root.kind === right.root.kind &&
    (left.root.kind === "path"
      ? right.root.kind === "path" && left.root.pathname === right.root.pathname
      : right.root.kind === "url" && left.root.href === right.root.href) &&
    left.moduleCredentials === right.moduleCredentials &&
    left.credentials === right.credentials
  );
}

async function developmentBuildIdentity(
  capture: DevelopmentCapture,
  generatedAssets: ResolvedGeneratedAssets,
): Promise<DevPublicationId["buildIdentity"]> {
  const digestBlob = async (blob: Blob): Promise<string> =>
    new Bun.CryptoHasher("sha256").update(new Uint8Array(await blob.arrayBuffer())).digest("hex");
  const assets = await Promise.all(
    [...capture.hosting.assets]
      .sort((left, right) => left.path.localeCompare(right.path))
      .map(async (asset) => {
        const blob = capture.files.get(asset.path);

        if (!blob) throw new TypeError(`Development publication omitted ${asset.path}`);

        const sha256 = await digestBlob(blob);

        if (sha256 !== asset.sha256)
          throw new TypeError(`Development publication bytes do not match ${asset.path}`);

        return [asset.path, asset.contentType, sha256] as const;
      }),
  );
  const publicFiles =
    "publicFiles" in capture
      ? await Promise.all(
          [...capture.hosting.publicFiles]
            .sort((left, right) => left.urlPath.localeCompare(right.urlPath))
            .map(async (file) => {
              const blob = capture.publicFiles.get(file.urlPath);

              if (!blob)
                throw new TypeError(`Development publication omitted public file ${file.urlPath}`);

              const sha256 = await digestBlob(blob);

              if (sha256 !== file.sha256)
                throw new TypeError(`Development public bytes do not match ${file.urlPath}`);

              return [file.urlPath, file.contentType, sha256] as const;
            }),
        )
      : [];
  const styleRevision = bindDevelopmentStyleRevision(capture.styleRevision, generatedAssets);
  const source = JSON.stringify({
    hosting: capture.hosting,
    assets,
    publicFiles,
    generatedAssets,
    staticProjectPolicy: capture.update.staticProjectPolicy ?? {
      kind: "unproved",
      reason: "missing-policy",
    },
    definitionsGraph: capture.update.definitionsAssociation
      ? {
          entry: capture.update.definitionsAssociation.entry,
          graphDigest: capture.update.definitionsAssociation.graphDigest,
        }
      : { kind: "unproved" },
    styleRevision,
  });

  return `sha256-${new Bun.CryptoHasher("sha256").update(source).digest("hex")}`;
}

function bindDevelopmentStyleRevision(
  styleRevision: DevelopmentCapture["styleRevision"],
  generatedAssets: ResolvedGeneratedAssets,
): DevelopmentCapture["styleRevision"] {
  if (!styleRevision) return undefined;

  return Object.freeze({
    semanticKey: styleRevision.semanticKey,
    plan: Object.freeze({
      ...styleRevision.plan,
      assets: Object.freeze(
        styleRevision.plan.assets.map((asset) =>
          Object.freeze({
            ...asset,
            path: generatedStyleAddress(asset.path, generatedAssets),
          }),
        ),
      ),
    }),
  });
}

function generatedStyleAddress(path: string, generatedAssets: ResolvedGeneratedAssets): string {
  if (!path.startsWith("./") && !path.startsWith("../")) return path;

  if (generatedAssets.root.kind === "url") {
    const assetsRoot = new URL("assets/", generatedAssets.root.href);
    const resolved = new URL(path, assetsRoot);

    if (resolved.origin !== assetsRoot.origin || !resolved.href.startsWith(assetsRoot.href))
      throw new TypeError("A generated stylesheet escaped its selected asset directory");

    return resolved.href;
  }

  const assetsRoot = new URL(
    "assets/",
    new URL(generatedAssets.root.pathname, "https://hesperia.invalid"),
  );
  const resolved = new URL(path, assetsRoot);

  if (resolved.origin !== assetsRoot.origin || !resolved.pathname.startsWith(assetsRoot.pathname))
    throw new TypeError("A generated stylesheet escaped its selected asset directory");

  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}

function sameDevelopmentPublication(left: DevPublicationId, right: DevPublicationId): boolean {
  return (
    left.epoch === right.epoch &&
    left.sequence === right.sequence &&
    left.buildIdentity === right.buildIdentity
  );
}

function advanceDevelopmentPublication(
  prior: DevPublicationId,
  buildIdentity: DevPublicationId["buildIdentity"],
): { readonly publication: DevPublicationId; readonly epochChanged: boolean } {
  const epochChanged = prior.sequence === Number.MAX_SAFE_INTEGER;
  const publication: DevPublicationId = Object.freeze({
    epoch: epochChanged ? randomUUID() : prior.epoch,
    sequence: epochChanged ? 0 : prior.sequence + 1,
    buildIdentity,
  });

  return { publication, epochChanged };
}

function canonicalSource(filename: string): string {
  const path = resolve(filename).replaceAll("\\", "/");

  return process.platform === "win32" ? path.toLowerCase() : path;
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function developmentFingerprint(
  build: BrowserBuild,
  hosting: HostingRecordV1 | HostingRecordV2,
): string {
  const publicFiles =
    hosting.version === 2
      ? hosting.publicFiles
          .map((file) => [file.urlPath, file.contentType, file.sha256] as const)
          .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
      : [];

  return JSON.stringify({
    hostingVersion: hosting.version,
    mount: hosting.standaloneMountURL,
    startup: hosting.startupAsset,
    assets: hosting.assets,
    publicFiles,
    styleRevision: build.styleRevision
      ? { semanticKey: build.styleRevision.semanticKey, plan: build.styleRevision.plan }
      : null,
  });
}

function developmentClientSource(assetRoot: string): string {
  const warningsURL = JSON.stringify(`${assetRoot}/warnings`);

  return `const warningsURL = ${warningsURL};
addEventListener("hesperia:warning", event => { if (typeof event.detail === "string") void fetch(warningsURL, { method: "POST", body: event.detail }).catch(() => {}); });
`;
}
