import { createHash } from "node:crypto";
import { lstat, mkdir, open, readFile, readdir, rmdir, stat, unlink } from "node:fs/promises";
import { basename, dirname, join, parse, resolve, sep } from "node:path";
import { creatorTemplateRoot } from "#hesperia-package-resources";
import { elysiaTemplate } from "./templates/elysia.ts";
import { frontendTemplate } from "./templates/frontend.ts";
import {
  startCreatorInstaller,
  type CreatorInstallerOperation,
  type CreatorInstallerOutputMode,
  type CreatorInstallerResourceSnapshot,
  type CreatorInstallerRetirement,
  type CreatorInstallerStop,
  type CreatorOutputChunk,
} from "./installer.ts";

/** Host integrations included in a generated application. */
export type HostIntegration = "elysia" | "none";

/** Development runtime choices accepted by the Creator. */
export type CreatorDevelopmentRuntime = "bun" | "deployment";

/** Untrusted input used to resolve an application-creation plan. */
export interface CreatorRequest {
  /** Nonempty filesystem destination supplied by the caller. */
  readonly destination: string;

  /** Host template to include in the generated project. */
  readonly hostIntegration: HostIntegration;

  /** Development runtime selected for the generated application. Omission defaults to Bun. */
  readonly developmentRuntime?: CreatorDevelopmentRuntime;

  /** Whether to run Bun's installer after writing the template. */
  readonly install: boolean;
}

/** A validated, absolute destination and the options selected for its scaffold. */
export interface CreatorPlan {
  /** Lowercase npm package name derived from the destination's final segment. */
  readonly packageName: string;

  /** Normalized absolute destination path. */
  readonly projectRoot: string;

  /** Host template selected for the generated project. */
  readonly hostIntegration: HostIntegration;

  /** Validated development runtime selected for the generated application. */
  readonly developmentRuntime: CreatorDevelopmentRuntime;

  /** Whether dependency installation was requested. */
  readonly install: boolean;
}

interface ValidatedCreatorRequest extends CreatorRequest {
  readonly developmentRuntime: CreatorDevelopmentRuntime;
}

/** Synchronous progress notifications emitted during creator execution. */
export type CreatorProgress =
  | {
      readonly kind: "scaffold";
      /** Template path relative to the destination. */
      readonly relativePath: string;
      /** Number of template files written so far. */
      readonly completedFiles: number;
      /** Total number of selected template files. */
      readonly totalFiles: number;
    }
  | {
      readonly kind: "created";
      /** Package name derived from the destination. */
      readonly packageName: string;
      /** Normalized absolute destination path. */
      readonly projectRoot: string;
    }
  | {
      readonly kind: "install";
      /** Whether installation has started or completed successfully. */
      readonly status: "started" | "completed";
    };

/** Cleanup outcome for generated project output after cancellation or failure. */
export interface CreatorCleanup {
  /** Whether cleanup was unnecessary, complete, or output was retained. */
  readonly status: "not-needed" | "complete" | "retained";

  /** Creator-owned paths retained after cleanup, including completed scaffolds. */
  readonly retainedPaths: readonly string[];

  /** Why the generated output was retained, when a reason is available. */
  readonly reason?: string;
}

/**
 * Operational outcome from creator execution.
 *
 * Filesystem and installer failures are returned as a result. Invalid runtime
 * requests, plans, and options throw before filesystem work.
 */
export type CreatorResult =
  | {
      /** The full scaffold exists and the requested installation was skipped or succeeded. */
      readonly status: "created";
      /** Package name derived from the destination. */
      readonly packageName: string;
      /** Normalized absolute destination path. */
      readonly projectRoot: string;
      /** Whether dependency installation was skipped or completed. */
      readonly installation: "skipped" | "installed";
      /** No cleanup is needed after a completed scaffold. */
      readonly cleanup: CreatorCleanup;
    }
  | {
      /** Execution was cancelled; cleanup records partial-file ownership outcomes. */
      readonly status: "cancelled";
      /** Normalized absolute destination path. */
      readonly projectRoot: string;
      /** Partial paths removed or retained after cancellation. */
      readonly cleanup: CreatorCleanup;
      /** Present when cancellation interrupted installation. */
      readonly installer?: CreatorInstallerStop;
      /** Resources whose retirement remains pending or failed. */
      readonly resources: CreatorResourceSnapshot;
    }
  | {
      /** Filesystem, progress observer, or installer operation failed. */
      readonly status: "failed";
      /** Human-readable operational failure. */
      readonly message: string;
      /** Original error value when the failure came from an observer or operation. */
      readonly cause?: unknown;
      /** Bounded installer stop evidence when installation was being stopped. */
      readonly installer?: CreatorInstallerStop;
      /** Normalized absolute destination path. */
      readonly projectRoot: string;
      /** Cleanup outcome; a completed scaffold is retained. */
      readonly cleanup: CreatorCleanup;
      /** Resources whose retirement remains pending or failed. */
      readonly resources: CreatorResourceSnapshot;
    };

/** Snapshot of owned work; borrowed command descriptors are not attributed to the operation. */
export interface CreatorResourceSnapshot {
  readonly acquisitionClosed: boolean;
  readonly execution: "scheduled" | "running" | "finished";
  readonly callerSignalListener: "not-added" | "registered" | "removed" | "unknown";
  readonly openFileHandles: number;
  readonly fileHandleFailures: readonly string[];
  readonly installer: CreatorInstallerResourceSnapshot | null;
  readonly failures: readonly string[];
}

/** Positive evidence that the operation has stopped acquiring resources and retired them. */
export interface CreatorRetirement {
  readonly acquisitionClosed: true;
  readonly executionFinished: true;
  readonly installer: CreatorInstallerRetirement | null;
}

/** A bounded stop observation; a pending report remains historical after late retirement. */
export interface CreatorStopReport {
  readonly status: "retired" | "pending";
  readonly reason?: string;
  readonly installer?: CreatorInstallerStop;
  readonly resources: CreatorResourceSnapshot;
}

/** The private operation handle returned synchronously by {@link executeCreator}. */
export interface CreatorOperation {
  readonly result: Promise<CreatorResult>;
  readonly retired: Promise<CreatorRetirement>;
  /**
   * Close acquisition and share one bounded cancellation stop. The optional reason is
   * diagnostic context; operation failures use the private failure path.
   */
  readonly requestStop: (reason?: unknown) => Promise<CreatorStopReport>;
}

export type CreatorInstallerOutput =
  | {
      /** Caller-owned descriptors used by terminal-free command execution. */
      readonly kind: "descriptors";
      readonly stdout: number;
      readonly stderr: number;
    }
  | {
      /** Engine-owned pipes for an interactive caller. */
      readonly kind: "capture";
      /** Synchronous observer for channel-tagged installer bytes. */
      readonly onChunk: (chunk: CreatorOutputChunk) => void;
    };

/** Caller-owned cancellation, output, and synchronous progress callbacks. */
export interface CreatorExecutionOptions {
  /** Abort signal for scaffold and installer cancellation. */
  readonly signal: AbortSignal;

  /** Output ownership selected by the real caller when installation is enabled. */
  readonly installerOutput?: CreatorInstallerOutput;

  /** Synchronous observer; it is never awaited and may throw to fail execution. */
  readonly onProgress?: (progress: CreatorProgress) => void;
}

interface PathIdentity {
  readonly device: bigint;
  readonly inode: bigint;
}

interface OwnedFile extends PathIdentity {
  readonly contentDigest: string;
}

interface ExecutionResourceState {
  readonly openFileHandles: Set<string>;
  readonly fileHandleFailures: string[];
}

interface TemplateFile {
  readonly relativePath: string;
  readonly variant: "frontend" | "elysia";
  readonly assetPath: string;
}

interface ValidatedExecutionOptions {
  readonly signal: AbortSignal;
  readonly installerOutputMode: CreatorInstallerOutputMode | undefined;
  readonly onChunk: ((chunk: CreatorOutputChunk) => void) | undefined;
  readonly onProgress: ((progress: CreatorProgress) => void) | undefined;
}

interface CreatorOperationState extends ExecutionResourceState {
  readonly signal: AbortSignal;
  readonly failures: string[];
  readonly outputMode: CreatorInstallerOutputMode | undefined;
  acquisitionClosed: boolean;
  execution: CreatorResourceSnapshot["execution"];
  callerSignalListener: CreatorResourceSnapshot["callerSignalListener"];
  onChunk: ((chunk: CreatorOutputChunk) => void) | undefined;
  onProgress: ((progress: CreatorProgress) => void) | undefined;
  installer: CreatorInstallerOperation | undefined;
  installerRetirement: CreatorInstallerRetirement | undefined;
  installerStop: CreatorInstallerStop | undefined;
  installerStopAttempt: Promise<CreatorInstallerStop> | undefined;
  stopKind: "cancelled" | "failed" | undefined;
  stopReason: unknown;
  retirement: CreatorRetirement | undefined;
  stopReport: Promise<CreatorStopReport> | undefined;
  removeSignalListener: (() => void) | undefined;
}

const projectNamePlaceholder = "HESPERIA_PROJECT_NAME";
const projectNameFiles = new Set(["package.json", "app.tsx", "README.md"]);
const installerStopTimeoutMs = 5_000;

class CreatorCancellation extends Error {
  readonly installer: CreatorInstallerStop | undefined;
  readonly reason: unknown;

  constructor(installer?: CreatorInstallerStop, reason?: unknown) {
    super("Creator execution was cancelled.");
    this.installer = installer;
    this.reason = reason;
  }
}

class CreatorFailure extends Error {
  readonly value: unknown;

  constructor(value: unknown, message = errorMessage(value)) {
    super(message, { cause: value });
    this.value = value;
  }
}

function packageNameFor(destination: string): string {
  const name = basename(destination)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^-|-$/gu, "");

  return name || "hesperia-app";
}

function assertRecord(
  value: unknown,
  description: string,
): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${description} must be an object.`);
  }
}

function isHostIntegration(value: unknown): value is HostIntegration {
  return value === "elysia" || value === "none";
}

const unavailableDevelopmentRuntimeMessage =
  'The deployment runtime is unavailable for this starter. Choose "bun".';

function validateCreatorDevelopmentRuntime(
  value: unknown,
  description: "Creator request" | "Creator plan",
  optional: boolean,
): CreatorDevelopmentRuntime {
  if (optional && value === undefined) return "bun";

  if (value !== "bun" && value !== "deployment") {
    throw new TypeError(description + ' development runtime must be "bun" or "deployment".');
  }

  if (value === "deployment") throw new Error(unavailableDevelopmentRuntimeMessage);

  return value;
}

function validateCreatorRequest(request: CreatorRequest): ValidatedCreatorRequest {
  assertRecord(request, "Creator request");
  const {
    destination,
    hostIntegration,
    install,
    developmentRuntime: requestedDevelopmentRuntime,
  } = request;

  if (typeof destination !== "string" || destination.length === 0) {
    throw new TypeError("Destination must be a nonempty path string.");
  }

  if (!isHostIntegration(hostIntegration)) {
    throw new TypeError('Host integration must be "elysia" or "none".');
  }

  if (typeof install !== "boolean") {
    throw new TypeError("Install must be a boolean.");
  }

  const developmentRuntime = validateCreatorDevelopmentRuntime(
    requestedDevelopmentRuntime,
    "Creator request",
    true,
  );

  return Object.freeze({ destination, hostIntegration, developmentRuntime, install });
}

function validateCreatorPlan(plan: CreatorPlan): CreatorPlan {
  assertRecord(plan, "Creator plan");
  const {
    packageName,
    projectRoot: requestedProjectRoot,
    hostIntegration,
    developmentRuntime: requestedDevelopmentRuntime,
    install,
  } = plan;

  if (typeof requestedProjectRoot !== "string" || requestedProjectRoot.length === 0) {
    throw new TypeError("Creator plan destination must be a nonempty path string.");
  }

  if (!isHostIntegration(hostIntegration)) {
    throw new TypeError('Creator plan host integration must be "elysia" or "none".');
  }

  if (typeof install !== "boolean") {
    throw new TypeError("Creator plan install must be a boolean.");
  }

  const developmentRuntime = validateCreatorDevelopmentRuntime(
    requestedDevelopmentRuntime,
    "Creator plan",
    false,
  );
  const projectRoot = resolve(requestedProjectRoot);

  if (projectRoot !== requestedProjectRoot) {
    throw new TypeError("Creator plan destination must be normalized and absolute.");
  }

  const expectedPackageName = packageNameFor(projectRoot);

  if (packageName !== expectedPackageName) {
    throw new TypeError("Creator plan package name does not match its destination.");
  }

  return Object.freeze({
    packageName: expectedPackageName,
    projectRoot,
    hostIntegration,
    developmentRuntime,
    install,
  });
}

function validateExecutionOptions(
  options: CreatorExecutionOptions,
  installationRequested: boolean,
): ValidatedExecutionOptions {
  assertRecord(options, "Creator execution options");
  const { signal, installerOutput: requestedOutput, onProgress } = options;

  if (!(signal instanceof AbortSignal)) {
    throw new TypeError("Creator execution requires an AbortSignal.");
  }

  let installerOutputMode: CreatorInstallerOutputMode | undefined;
  let onChunk: ((chunk: CreatorOutputChunk) => void) | undefined;

  if (requestedOutput !== undefined) {
    assertRecord(requestedOutput, "Installer output");

    switch (requestedOutput.kind) {
      case "descriptors": {
        const { stdout, stderr } = requestedOutput;

        if (
          typeof stdout !== "number" ||
          !Number.isSafeInteger(stdout) ||
          stdout < 0 ||
          typeof stderr !== "number" ||
          !Number.isSafeInteger(stderr) ||
          stderr < 0
        ) {
          throw new TypeError("Installer output descriptors must be nonnegative safe integers.");
        }

        installerOutputMode = Object.freeze({ kind: "descriptors", stdout, stderr });
        break;
      }

      case "capture": {
        const requestedOnChunk = requestedOutput.onChunk;

        if (typeof requestedOnChunk !== "function") {
          throw new TypeError("Captured installer output requires a synchronous observer.");
        }

        installerOutputMode = Object.freeze({ kind: "capture" });
        onChunk = requestedOnChunk;
        break;
      }

      default:
        throw new TypeError('Installer output kind must be "descriptors" or "capture".');
    }
  }

  if (onProgress !== undefined && typeof onProgress !== "function") {
    throw new TypeError("Creator progress observer must be a function.");
  }

  if (installationRequested && installerOutputMode === undefined) {
    throw new TypeError("Dependency installation requires an output mode.");
  }

  return Object.freeze({
    signal,
    installerOutputMode,
    onChunk,
    onProgress,
  });
}

/**
 * Resolve creator input without reading or writing the filesystem.
 *
 * @param request - Destination, template, runtime, and install choices from the caller.
 * @returns A frozen plan with a normalized absolute destination.
 * @throws {TypeError} If any runtime value does not match the request contract.
 */
export function resolveCreator(request: CreatorRequest): CreatorPlan {
  const validatedRequest = validateCreatorRequest(request);

  const projectRoot = resolve(validatedRequest.destination);

  return Object.freeze({
    packageName: packageNameFor(projectRoot),
    projectRoot,
    hostIntegration: validatedRequest.hostIntegration,
    developmentRuntime: validatedRequest.developmentRuntime,
    install: validatedRequest.install,
  });
}

function templateFilesFor(hostIntegration: HostIntegration): TemplateFile[] {
  const files = new Map<string, TemplateFile>();

  for (const [relativePath, assetPath] of frontendTemplate) {
    files.set(relativePath, { relativePath, variant: "frontend", assetPath });
  }

  if (hostIntegration === "elysia") {
    for (const [relativePath, assetPath] of elysiaTemplate) {
      files.set(relativePath, { relativePath, variant: "elysia", assetPath });
    }
  }

  return [...files.values()];
}

function errorMessage(error: unknown): string {
  try {
    const message = error instanceof Error ? error.message : String(error);

    return typeof message === "string" ? message : "Creator operation failed.";
  } catch {
    return "Creator operation failed.";
  }
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;

  return typeof error.code === "string" ? error.code : undefined;
}

type CloseAdmission = (kind: "cancelled" | "failed", reason?: unknown) => void;

function checkOperation(state: CreatorOperationState, closeAdmission: CloseAdmission): void {
  if (state.signal.aborted && !state.acquisitionClosed) {
    closeAdmission("cancelled", state.signal.reason);
  }

  if (!state.acquisitionClosed) return;

  if (state.stopKind === "failed") {
    throw new CreatorFailure(state.stopReason);
  }

  if (state.stopKind === "cancelled") {
    throw new CreatorCancellation(state.installerStop, state.stopReason);
  }
}

function emitProgress(
  state: CreatorOperationState,
  closeAdmission: CloseAdmission,
  progress: CreatorProgress,
): void {
  try {
    state.onProgress?.(progress);
  } catch (error) {
    if (!state.acquisitionClosed) closeAdmission("failed", error);

    throw new CreatorFailure(error);
  }

  checkOperation(state, closeAdmission);
}

async function ensureDirectoryChain(
  directory: string,
  ownedDirectories: Map<string, PathIdentity | undefined>,
  checkActive: () => void,
): Promise<void> {
  const target = resolve(directory);
  const { root } = parse(target);
  let current = root;

  for (const segment of target.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, segment);
    checkActive();

    try {
      await mkdir(current);
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;

      checkActive();
      const existing = await stat(current, { bigint: true });

      if (!existing.isDirectory()) throw error;

      continue;
    }

    try {
      const created = await lstat(current, { bigint: true });

      if (!created.isDirectory()) {
        throw new Error(`Created directory changed before use: ${current}`);
      }

      ownedDirectories.set(current, { device: created.dev, inode: created.ino });
    } catch (error) {
      ownedDirectories.set(current, undefined);
      throw error;
    }

    checkActive();
  }
}

async function writeOwnedFile(
  filename: string,
  contents: string | Uint8Array,
  ownedFiles: Map<string, OwnedFile | undefined>,
  resources: ExecutionResourceState,
  checkActive: () => void,
): Promise<void> {
  const file = await open(filename, "wx");

  resources.openFileHandles.add(filename);

  let identity: PathIdentity | undefined;
  let operationError: unknown;
  let operationFailed = false;

  try {
    const created = await file.stat({ bigint: true });

    identity = { device: created.dev, inode: created.ino };
    ownedFiles.set(filename, {
      ...identity,
      contentDigest: createHash("sha256").update("").digest("hex"),
    });
    checkActive();
    await file.writeFile(contents);
    ownedFiles.set(filename, {
      ...identity,
      contentDigest: createHash("sha256").update(contents).digest("hex"),
    });
  } catch (error) {
    if (identity === undefined) ownedFiles.set(filename, undefined);
    operationError = error;
    operationFailed = true;
  }

  try {
    await file.close();
    resources.openFileHandles.delete(filename);
  } catch (error) {
    resources.fileHandleFailures.push(errorMessage(error));

    if (!operationFailed) {
      operationError = error;
      operationFailed = true;
    }
  }

  if (operationFailed) throw operationError;
}

function directoryDepth(path: string): number {
  return resolve(path).split(sep).length;
}

async function cleanupOwnedPaths(
  ownedFiles: Map<string, OwnedFile | undefined>,
  ownedDirectories: Map<string, PathIdentity | undefined>,
): Promise<CreatorCleanup> {
  const retainedPaths = new Set<string>();

  for (const [filename, ownedFile] of [...ownedFiles.entries()].reverse()) {
    if (ownedFile === undefined) {
      retainedPaths.add(filename);
      continue;
    }

    try {
      const current = await lstat(filename, { bigint: true });

      if (!current.isFile() || !matchesIdentity(ownedFile, current)) {
        retainedPaths.add(filename);
        continue;
      }

      const contents = await readFile(filename);

      if (createHash("sha256").update(contents).digest("hex") !== ownedFile.contentDigest) {
        retainedPaths.add(filename);
        continue;
      }

      const verified = await lstat(filename, { bigint: true });

      if (!verified.isFile() || !matchesIdentity(ownedFile, verified)) {
        retainedPaths.add(filename);
        continue;
      }

      await unlink(filename);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") retainedPaths.add(filename);
    }
  }

  const directories = [...ownedDirectories.entries()].sort(
    ([left], [right]) => directoryDepth(right) - directoryDepth(left),
  );

  for (const [directory, ownedDirectory] of directories) {
    if (ownedDirectory === undefined) {
      retainedPaths.add(directory);
      continue;
    }

    try {
      const current = await lstat(directory, { bigint: true });

      if (!current.isDirectory() || !matchesIdentity(ownedDirectory, current)) {
        retainedPaths.add(directory);
        continue;
      }

      await rmdir(directory);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") retainedPaths.add(directory);
    }
  }

  return {
    status: retainedPaths.size === 0 ? "complete" : "retained",
    retainedPaths: [...retainedPaths],
  };
}

function matchesIdentity(
  identity: PathIdentity,
  stats: { readonly dev: bigint; readonly ino: bigint },
): boolean {
  return identity.device === stats.dev && identity.inode === stats.ino;
}

function resourceSnapshot(state: CreatorOperationState): CreatorResourceSnapshot {
  return Object.freeze({
    acquisitionClosed: state.acquisitionClosed,
    execution: state.execution,
    callerSignalListener: state.callerSignalListener,
    openFileHandles: state.openFileHandles.size,
    fileHandleFailures: Object.freeze([...state.fileHandleFailures]),
    installer: state.installer?.snapshot() ?? null,
    failures: Object.freeze([...state.failures]),
  });
}

function waitForCompletion(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolveTimeout) => {
    timer = setTimeout(() => resolveTimeout(false), timeoutMs);
  });

  return Promise.race([promise.then(() => true), timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function retainedCompletedProject(projectRoot: string, reason: string): CreatorCleanup {
  return { status: "retained", retainedPaths: [projectRoot], reason };
}

/**
 * Create the selected scaffold and optionally run Bun's installer.
 *
 * The operation handle is returned synchronously after runtime validation. Its
 * result may be reported while owned resources remain pending; retirement is
 * a separate positive-evidence promise.
 *
 * @param plan - A plan previously resolved by {@link resolveCreator}.
 * @param options - Cancellation and caller-owned output/progress callbacks.
 * @returns The operation's result, retirement, and shared stop handle.
 * @throws {TypeError} If the plan or execution options violate their runtime contract.
 */
export function executeCreator(
  plan: CreatorPlan,
  options: CreatorExecutionOptions,
): CreatorOperation {
  const validatedPlan = validateCreatorPlan(plan);
  const validatedOptions = validateExecutionOptions(options, validatedPlan.install);
  const state: CreatorOperationState = {
    signal: validatedOptions.signal,
    failures: [],
    openFileHandles: new Set(),
    fileHandleFailures: [],
    outputMode: validatedOptions.installerOutputMode,
    acquisitionClosed: false,
    execution: "scheduled",
    callerSignalListener: "not-added",
    onChunk: validatedOptions.onChunk,
    onProgress: validatedOptions.onProgress,
    installer: undefined,
    installerRetirement: undefined,
    installerStop: undefined,
    installerStopAttempt: undefined,
    stopKind: undefined,
    stopReason: undefined,
    retirement: undefined,
    stopReport: undefined,
    removeSignalListener: undefined,
  };
  let resolveRetirement!: (retirement: CreatorRetirement) => void;
  const retired = new Promise<CreatorRetirement>((resolveRetired) => {
    resolveRetirement = resolveRetired;
  });
  let resolveExecutionFinished!: () => void;
  const executionFinished = new Promise<void>((resolveFinished) => {
    resolveExecutionFinished = resolveFinished;
  });

  function maybeRetire(): void {
    if (state.retirement !== undefined) return;
    if (!state.acquisitionClosed || state.execution !== "finished") return;

    if (state.callerSignalListener !== "not-added" && state.callerSignalListener !== "removed")
      return;

    if (state.openFileHandles.size > 0 || state.fileHandleFailures.length > 0) return;
    if (state.installer !== undefined && state.installerRetirement === undefined) return;

    state.retirement = Object.freeze({
      acquisitionClosed: true,
      executionFinished: true,
      installer: state.installerRetirement ?? null,
    });
    resolveRetirement(state.retirement);
  }

  function closeAcquisition(): void {
    if (state.acquisitionClosed) return;

    state.acquisitionClosed = true;
    state.onChunk = undefined;
    state.onProgress = undefined;
  }

  function trackInstallerStop(
    installer: CreatorInstallerOperation,
    kind: "cancelled" | "failed",
    reason: unknown,
  ): void {
    if (state.installerStopAttempt !== undefined) return;

    const attempt = kind === "cancelled" ? installer.requestStop(reason) : installer.fail(reason);

    state.installerStopAttempt = attempt;
    void attempt.then(
      (stop) => {
        state.installerStop = stop;
        maybeRetire();
      },
      (error: unknown) => {
        state.failures.push(errorMessage(error));
      },
    );
  }

  function closeAdmission(kind: "cancelled" | "failed", reason?: unknown): void {
    if (state.acquisitionClosed) return;

    state.stopKind = kind;
    state.stopReason = reason;
    closeAcquisition();

    const installer = state.installer;

    if (installer === undefined) return;

    trackInstallerStop(installer, kind, reason);
  }

  async function perform(): Promise<CreatorResult> {
    const ownedFiles = new Map<string, OwnedFile | undefined>();
    const ownedDirectories = new Map<string, PathIdentity | undefined>();
    let scaffoldComplete = false;
    const onAbort = (): void => closeAdmission("cancelled", state.signal.reason);

    try {
      checkOperation(state, closeAdmission);

      if (!state.signal.aborted) {
        state.callerSignalListener = "unknown";
        state.removeSignalListener = () => state.signal.removeEventListener("abort", onAbort);
        state.signal.addEventListener("abort", onAbort, { once: true });
        state.callerSignalListener = "registered";
      }

      checkOperation(state, closeAdmission);
      await ensureDirectoryChain(validatedPlan.projectRoot, ownedDirectories, () =>
        checkOperation(state, closeAdmission),
      );
      checkOperation(state, closeAdmission);

      if ((await readdir(validatedPlan.projectRoot)).length > 0) {
        throw new Error("Destination must be empty: " + validatedPlan.projectRoot);
      }

      const templateFiles = templateFilesFor(validatedPlan.hostIntegration);

      for (const [index, template] of templateFiles.entries()) {
        checkOperation(state, closeAdmission);

        const filename = join(validatedPlan.projectRoot, template.relativePath);

        await ensureDirectoryChain(dirname(filename), ownedDirectories, () =>
          checkOperation(state, closeAdmission),
        );
        checkOperation(state, closeAdmission);

        const source = join(creatorTemplateRoot, template.variant, template.assetPath);
        const sourceContents = await readFile(source);

        checkOperation(state, closeAdmission);
        let contents: string | Uint8Array = sourceContents;

        if (projectNameFiles.has(template.relativePath)) {
          contents = sourceContents
            .toString("utf8")
            .replaceAll(projectNamePlaceholder, validatedPlan.packageName);
        }

        await writeOwnedFile(filename, contents, ownedFiles, state, () =>
          checkOperation(state, closeAdmission),
        );

        emitProgress(state, closeAdmission, {
          kind: "scaffold",
          relativePath: template.relativePath,
          completedFiles: index + 1,
          totalFiles: templateFiles.length,
        });
      }

      scaffoldComplete = true;

      emitProgress(state, closeAdmission, {
        kind: "created",
        packageName: validatedPlan.packageName,
        projectRoot: validatedPlan.projectRoot,
      });

      if (!validatedPlan.install) {
        return {
          status: "created",
          packageName: validatedPlan.packageName,
          projectRoot: validatedPlan.projectRoot,
          installation: "skipped",
          cleanup: { status: "not-needed", retainedPaths: [] },
        };
      }

      checkOperation(state, closeAdmission);
      emitProgress(state, closeAdmission, { kind: "install", status: "started" });
      checkOperation(state, closeAdmission);

      const outputMode = state.outputMode;

      if (outputMode === undefined) {
        throw new TypeError("Dependency installation requires an output mode.");
      }

      const installer = startCreatorInstaller(
        validatedPlan.projectRoot,
        outputMode,
        state.onChunk,
        (reason) => closeAdmission("failed", reason),
      );

      state.installer = installer;

      if (state.acquisitionClosed && state.stopKind !== undefined) {
        trackInstallerStop(installer, state.stopKind, state.stopReason);
      }

      void installer.result.catch((error: unknown) => closeAdmission("failed", error));
      void installer.retired.then(
        (retirement) => {
          state.installerRetirement = retirement;
          maybeRetire();
        },
        (error: unknown) => {
          state.failures.push(errorMessage(error));
        },
      );

      const installation = await installer.result;

      if (installation.status === "cancelled") {
        state.installerStop = installation.stop;

        return {
          status: "cancelled",
          projectRoot: validatedPlan.projectRoot,
          cleanup: retainedCompletedProject(
            validatedPlan.projectRoot,
            installation.stop.pendingResource || installation.stop.outputPendingResource
              ? "The installer or its captured output remained active; project files were retained."
              : "The scaffold completed before cancellation, so it was kept.",
          ),
          installer: installation.stop,
          resources: resourceSnapshot(state),
        };
      }

      if (installation.status === "failed") {
        if (installation.stop !== undefined) state.installerStop = installation.stop;

        return {
          status: "failed",
          message: installation.message,
          ...(installation.cause === undefined ? {} : { cause: installation.cause }),
          ...(installation.stop === undefined ? {} : { installer: installation.stop }),
          projectRoot: validatedPlan.projectRoot,
          cleanup: retainedCompletedProject(
            validatedPlan.projectRoot,
            "The scaffold was complete and remains available after installation failed.",
          ),
          resources: resourceSnapshot(state),
        };
      }

      emitProgress(state, closeAdmission, { kind: "install", status: "completed" });

      return {
        status: "created",
        packageName: validatedPlan.packageName,
        projectRoot: validatedPlan.projectRoot,
        installation: "installed",
        cleanup: { status: "not-needed", retainedPaths: [] },
      };
    } catch (error) {
      if (state.stopKind === undefined) {
        const cancelled = state.signal.aborted || error instanceof CreatorCancellation;

        closeAdmission(
          cancelled ? "cancelled" : "failed",
          cancelled ? state.signal.reason : error instanceof CreatorFailure ? error.value : error,
        );
      }

      const cancelled = state.stopKind === "cancelled";
      const reason = state.stopReason;
      let cleanup: CreatorCleanup;

      if (scaffoldComplete) {
        cleanup = retainedCompletedProject(
          validatedPlan.projectRoot,
          cancelled
            ? "The scaffold completed before cancellation, so it was kept."
            : "The scaffold was complete and remains available after a later operation failed.",
        );
      } else {
        try {
          cleanup = await cleanupOwnedPaths(ownedFiles, ownedDirectories);
        } catch (cleanupError) {
          state.failures.push(errorMessage(cleanupError));
          cleanup = {
            status: "retained",
            retainedPaths: [validatedPlan.projectRoot],
            reason: "Creator cleanup could not confirm every owned path.",
          };
        }
      }

      if (cancelled) {
        return {
          status: "cancelled",
          projectRoot: validatedPlan.projectRoot,
          cleanup,
          ...(state.installerStop === undefined ? {} : { installer: state.installerStop }),
          resources: resourceSnapshot(state),
        };
      }

      const cause = state.stopKind === "failed" ? reason : error;

      return {
        status: "failed",
        message: state.stopKind === "failed" ? errorMessage(reason) : errorMessage(error),
        ...(cause === undefined ? {} : { cause }),
        projectRoot: validatedPlan.projectRoot,
        cleanup,
        resources: resourceSnapshot(state),
      };
    }
  }

  async function run(): Promise<CreatorResult> {
    state.execution = "running";
    let result: CreatorResult;

    try {
      result = await perform();
    } catch (error) {
      if (state.stopKind === undefined) {
        closeAdmission(
          state.signal.aborted ? "cancelled" : "failed",
          state.signal.aborted ? state.signal.reason : error,
        );
      }

      const cancelled = state.stopKind === "cancelled";

      result = cancelled
        ? {
            status: "cancelled",
            projectRoot: validatedPlan.projectRoot,
            cleanup: {
              status: "retained",
              retainedPaths: [validatedPlan.projectRoot],
              reason: "Creator execution ended before cleanup could be confirmed.",
            },
            ...(state.installerStop === undefined ? {} : { installer: state.installerStop }),
            resources: resourceSnapshot(state),
          }
        : {
            status: "failed",
            message: errorMessage(state.stopReason ?? error),
            ...(state.stopReason === undefined ? { cause: error } : { cause: state.stopReason }),
            projectRoot: validatedPlan.projectRoot,
            cleanup: {
              status: "retained",
              retainedPaths: [validatedPlan.projectRoot],
              reason: "Creator execution ended before cleanup could be confirmed.",
            },
            resources: resourceSnapshot(state),
          };
    } finally {
      if (state.removeSignalListener !== undefined) {
        try {
          state.removeSignalListener();
          state.callerSignalListener = "removed";
        } catch (error) {
          state.callerSignalListener = "unknown";
          state.failures.push(errorMessage(error));
        }
      }

      closeAcquisition();
      state.execution = "finished";
      resolveExecutionFinished();
      maybeRetire();
    }

    if (
      result.status === "created" &&
      (state.callerSignalListener === "unknown" ||
        state.openFileHandles.size > 0 ||
        state.fileHandleFailures.length > 0)
    ) {
      return {
        status: "failed",
        message: "Creator could not confirm that all local resources were closed.",
        projectRoot: validatedPlan.projectRoot,
        cleanup: retainedCompletedProject(
          validatedPlan.projectRoot,
          "The scaffold completed, but local resource retirement remains unconfirmed.",
        ),
        resources: resourceSnapshot(state),
      };
    }

    if (result.status === "cancelled" || result.status === "failed") {
      return { ...result, resources: resourceSnapshot(state) };
    }

    return result;
  }

  const result = Promise.resolve().then(run);

  void result.catch(() => undefined);

  function requestStop(reason?: unknown): Promise<CreatorStopReport> {
    if (state.stopReport !== undefined) return state.stopReport;

    closeAdmission("cancelled", reason);
    const report = (async (): Promise<CreatorStopReport> => {
      const stopAttempt = state.installerStopAttempt;

      if (stopAttempt !== undefined) {
        try {
          state.installerStop = await stopAttempt;
        } catch (error) {
          state.failures.push(errorMessage(error));
        }
      }

      await waitForCompletion(executionFinished, installerStopTimeoutMs);
      maybeRetire();

      return Object.freeze({
        status: state.retirement === undefined ? "pending" : "retired",
        ...(state.retirement === undefined
          ? { reason: "One or more operation resources have not been confirmed retired." }
          : {}),
        ...(state.installerStop === undefined ? {} : { installer: state.installerStop }),
        resources: resourceSnapshot(state),
      });
    })();

    state.stopReport = report;
    void report.catch(() => undefined);

    return report;
  }

  return Object.freeze({
    result,
    retired,
    requestStop,
  });
}
