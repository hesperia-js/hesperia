import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { WORKERD_OUTPUT_COHORT } from "@hesperia/hosting/internal";
import {
  acquireWorkerdPackageForPreview,
  disposePreparedWorkerdPackage,
  type WorkerdLaunchLease,
  type WorkerdPackage,
} from "./workerd-package.ts";

const WORKERD_VERSION = WORKERD_OUTPUT_COHORT.platformVersion;
const STARTUP_TIMEOUT_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;
const MAX_STARTUP_OUTPUT_BYTES = 1024 * 1024;
const MAX_DIAGNOSTIC_CHARACTERS = 32 * 1024;
const MAX_CONTROL_LINE_CHARACTERS = 64 * 1024;

/** A native Workerd preview whose process and staged package have one owner. */
export interface RunningWorkerdPreview {
  /** Distinguishes native Workerd from an in-process host resource. */
  readonly kind: "external-workerd-preview";

  /** The actual loopback address Workerd reported after binding its configured socket. */
  readonly origin: URL;

  /**
   * Stop the native process, await its exit, then release the verified package staging tree.
   * Repeated calls return the same promise. If process exit cannot be confirmed, staging is kept.
   */
  stop(): Promise<void>;
}

interface PackageManifest extends Record<string, unknown> {
  readonly name?: unknown;
  readonly version?: unknown;
}

interface FileFingerprint {
  readonly path: string;
  readonly realPath: string;
  readonly sha256: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly mode: number;
  readonly device: number;
  readonly inode: number;
}

interface InstalledWorkerd {
  readonly executablePath: string;
  readonly wrapperManifest: FileFingerprint;
  readonly platformManifest: FileFingerprint;
  readonly executable: FileFingerprint;
  readonly platformRoot: string;
}

interface Diagnostics {
  stdout: string;
  stderr: string;
  truncated: boolean;
  startupBytes: number;
}

type WorkerdSubprocess = Bun.Subprocess<"ignore", "pipe", "pipe">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function appendDiagnostic(
  diagnostics: Diagnostics,
  channel: "stdout" | "stderr",
  text: string,
): void {
  if (text.length === 0) return;

  const combined = diagnostics[channel] + text;

  if (combined.length > MAX_DIAGNOSTIC_CHARACTERS) {
    diagnostics[channel] = combined.slice(-MAX_DIAGNOSTIC_CHARACTERS);
    diagnostics.truncated = true;
  } else {
    diagnostics[channel] = combined;
  }
}

function errorWithDiagnostics(message: string, diagnostics: Diagnostics, cause?: unknown): Error {
  const error = new Error(message, cause === undefined ? undefined : { cause });

  Object.defineProperties(error, {
    workerdStdout: { value: diagnostics.stdout, enumerable: false },
    workerdStderr: { value: diagnostics.stderr, enumerable: false },
    workerdDiagnosticsTruncated: { value: diagnostics.truncated, enumerable: false },
  });

  return error;
}

function packageVersionError(packageName: string, details: string, cause?: unknown): Error {
  return new Error(
    `workerd-preview-unavailable: ${packageName} ${details}`,
    cause === undefined ? undefined : { cause },
  );
}

function packageJsonRequire(projectRoot: string): NodeRequire {
  return createRequire(pathToFileURL(join(resolve(projectRoot), "package.json")));
}

async function readPackageManifest(
  path: string,
  expectedName: string,
): Promise<{
  readonly manifest: PackageManifest;
  readonly fingerprint: FileFingerprint;
}> {
  const fingerprint = await fingerprintFile(path, false);
  const source = await readFile(path);
  const sha256 = createHash("sha256").update(source).digest("hex");

  if (sha256 !== fingerprint.sha256)
    throw new Error(`The installed ${expectedName} manifest changed while it was read`);

  let parsed: unknown;

  try {
    parsed = JSON.parse(source.toString("utf8"));
  } catch (cause) {
    throw new Error(`The installed ${expectedName} manifest is invalid JSON`, { cause });
  }

  if (!isRecord(parsed) || parsed.name !== expectedName)
    throw packageVersionError(expectedName, "resolved to a different package manifest");

  return { manifest: parsed, fingerprint };
}

async function fingerprintFile(
  path: string,
  requireRegularFile: boolean,
): Promise<FileFingerprint> {
  const filePath = resolve(path);
  const fileRealPath = await realpath(filePath);
  const [pathInfo, fileInfo] = await Promise.all([lstat(filePath), stat(fileRealPath)]);

  if (requireRegularFile && (!pathInfo.isFile() || pathInfo.isSymbolicLink()))
    throw new Error(`The selected Workerd executable is not a regular file: ${filePath}`);

  if (!fileInfo.isFile()) throw new Error(`The selected Workerd file is not regular: ${filePath}`);

  const hash = createHash("sha256");

  for await (const chunk of createReadStream(fileRealPath)) hash.update(chunk);

  const [afterPathInfo, afterFileInfo, afterRealPath] = await Promise.all([
    lstat(filePath),
    stat(fileRealPath),
    realpath(filePath),
  ]);

  if (
    afterRealPath !== fileRealPath ||
    pathInfo.size !== afterPathInfo.size ||
    pathInfo.mtimeMs !== afterPathInfo.mtimeMs ||
    fileInfo.size !== afterFileInfo.size ||
    fileInfo.mtimeMs !== afterFileInfo.mtimeMs ||
    fileInfo.ctimeMs !== afterFileInfo.ctimeMs
  )
    throw new Error(`The selected Workerd file changed while it was fingerprinted: ${filePath}`);

  return Object.freeze({
    path: filePath,
    realPath: fileRealPath,
    sha256: hash.digest("hex"),
    size: fileInfo.size,
    mtimeMs: fileInfo.mtimeMs,
    ctimeMs: fileInfo.ctimeMs,
    mode: fileInfo.mode,
    device: fileInfo.dev,
    inode: fileInfo.ino,
  });
}

function sameFingerprint(left: FileFingerprint, right: FileFingerprint): boolean {
  return (
    left.path === right.path &&
    left.realPath === right.realPath &&
    left.sha256 === right.sha256 &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs &&
    left.mode === right.mode &&
    left.device === right.device &&
    left.inode === right.inode
  );
}

function singletonMatches(value: unknown, expected: string): boolean {
  return Array.isArray(value) && value.length === 1 && value[0] === expected;
}

function packageBinaryPath(packageRoot: string, expectedOs: string): string {
  const relativeBinary = expectedOs === "win32" ? "bin/workerd.exe" : "bin/workerd";
  const binaryPath = resolve(packageRoot, relativeBinary);
  const pathFromPackage = relative(packageRoot, binaryPath);

  if (
    pathFromPackage === ".." ||
    pathFromPackage.startsWith(`..${sep}`) ||
    isAbsolute(pathFromPackage)
  )
    throw new Error("The selected Workerd executable path escapes its platform package");

  return binaryPath;
}

async function resolveInstalledWorkerd(projectRoot: string): Promise<InstalledWorkerd> {
  const currentPlatform = process.platform;
  const currentArchitecture = process.arch;
  let platformPackage: string;
  let expectedOs: string;

  if (currentPlatform === "win32" && currentArchitecture === "x64") {
    platformPackage = "@cloudflare/workerd-windows-64";
    expectedOs = "win32";
  } else if (currentPlatform === "linux" && currentArchitecture === "x64") {
    platformPackage = "@cloudflare/workerd-linux-64";
    expectedOs = "linux";
  } else {
    throw packageVersionError(
      "workerd",
      `has no selected native package for ${currentPlatform}/${currentArchitecture}`,
    );
  }

  const projectRequire = packageJsonRequire(projectRoot);
  let wrapperManifestPath: string;

  try {
    wrapperManifestPath = projectRequire.resolve("workerd/package.json");
  } catch (cause) {
    throw packageVersionError("workerd", `@${WORKERD_VERSION} is not installed`, cause);
  }

  const wrapperResult = await readPackageManifest(wrapperManifestPath, "workerd");

  if (wrapperResult.manifest.version !== WORKERD_VERSION)
    throw packageVersionError("workerd", `must be exactly ${WORKERD_VERSION}`);

  const optionalDependencies = wrapperResult.manifest.optionalDependencies;

  if (!isRecord(optionalDependencies) || optionalDependencies[platformPackage] !== WORKERD_VERSION)
    throw packageVersionError(
      "workerd",
      `does not pin ${platformPackage}@${WORKERD_VERSION} as an installed optional dependency`,
    );

  const wrapperRequire = createRequire(wrapperManifestPath);
  let platformManifestPath: string;

  try {
    platformManifestPath = wrapperRequire.resolve(`${platformPackage}/package.json`);
  } catch (cause) {
    throw packageVersionError(`${platformPackage}@${WORKERD_VERSION}`, "is not installed", cause);
  }

  const platformResult = await readPackageManifest(platformManifestPath, platformPackage);

  if (
    platformResult.manifest.version !== WORKERD_VERSION ||
    !singletonMatches(platformResult.manifest.os, expectedOs) ||
    !singletonMatches(platformResult.manifest.cpu, "x64")
  )
    throw packageVersionError(
      platformPackage,
      `must declare version ${WORKERD_VERSION}, os ${expectedOs}, and cpu x64`,
    );

  const platformRoot = dirname(platformResult.fingerprint.realPath);
  const executablePath = packageBinaryPath(platformRoot, expectedOs);
  const executable = await fingerprintFile(executablePath, true);

  if (currentPlatform === "win32" && !executable.path.toLowerCase().endsWith(".exe"))
    throw packageVersionError(platformPackage, "does not resolve to a Windows executable");

  if (currentPlatform === "linux" && executable.path.toLowerCase().endsWith(".exe"))
    throw packageVersionError(platformPackage, "does not resolve to a Linux executable");

  if (!isWithinDirectory(platformRoot, executable.realPath))
    throw new Error("The selected Workerd executable resolves outside its platform package");

  if (currentPlatform === "linux" && ((await lstat(executablePath)).mode & 0o111) === 0)
    throw new Error("The selected Linux Workerd executable is not marked executable");

  return Object.freeze({
    executablePath: executable.path,
    wrapperManifest: wrapperResult.fingerprint,
    platformManifest: platformResult.fingerprint,
    executable,
    platformRoot,
  });
}

function isWithinDirectory(directory: string, filePath: string): boolean {
  const pathFromDirectory = relative(directory, filePath);

  return (
    pathFromDirectory === "" ||
    (pathFromDirectory !== ".." &&
      !pathFromDirectory.startsWith(`..${sep}`) &&
      !isAbsolute(pathFromDirectory))
  );
}

async function verifyInstalledWorkerd(workerd: InstalledWorkerd): Promise<void> {
  const [wrapperManifest, platformManifest, executable] = await Promise.all([
    fingerprintFile(workerd.wrapperManifest.path, false),
    fingerprintFile(workerd.platformManifest.path, false),
    fingerprintFile(workerd.executablePath, true),
  ]);

  if (
    !sameFingerprint(workerd.wrapperManifest, wrapperManifest) ||
    !sameFingerprint(workerd.platformManifest, platformManifest) ||
    !sameFingerprint(workerd.executable, executable)
  )
    throw new Error("The selected Workerd installation changed before process startup");
}

function createWorkerdEnvironment(
  executablePath: string,
  stagingDirectory: string,
): Record<string, string> {
  const environment: Record<string, string> = {};
  const executableDirectory = dirname(executablePath);
  const pathEntries = [executableDirectory];

  if (process.env.PATH) pathEntries.push(process.env.PATH);

  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;

    if (systemRoot) {
      environment.SystemRoot = systemRoot;
      environment.WINDIR = process.env.WINDIR ?? systemRoot;
      pathEntries.push(join(systemRoot, "System32"));
    }
  }

  environment.PATH = pathEntries.join(delimiter);
  environment.TEMP = stagingDirectory;
  environment.TMP = stagingDirectory;
  environment.TMPDIR = stagingDirectory;

  return environment;
}

function validatePort(port: number): void {
  if (!Number.isInteger(port) || port < 0 || port > 65_535)
    throw new RangeError("Workerd preview port must be an integer from 0 through 65535");
}

function validateLease(lease: WorkerdLaunchLease): void {
  if (!isAbsolute(lease.directory) || !isAbsolute(lease.configPath))
    throw new Error("The Workerd package lease must provide absolute staging and config paths");

  if (!isWithinDirectory(resolve(lease.directory), resolve(lease.configPath)))
    throw new Error("The Workerd config path escapes its leased staging directory");

  if (!/^[A-Za-z][A-Za-z0-9_-]*$/u.test(lease.socketName))
    throw new Error("The Workerd package lease has an invalid socket name");
}

function formatListenAddress(port: number): URL {
  return new URL(`http://127.0.0.1:${port}`);
}

function controlListenPort(line: string, expectedSocket: string): number | undefined {
  let value: unknown;

  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }

  if (!isRecord(value) || value.event !== "listen" || value.socket !== expectedSocket)
    return undefined;

  if (
    !Number.isInteger(value.port) ||
    (value.port as number) < 1 ||
    (value.port as number) > 65_535
  )
    throw new Error("Workerd reported an invalid bound port for its preview socket");

  return value.port as number;
}

function timeout<T>(promise: Promise<T>, durationMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), durationMs);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * Start a native Workerd preview from an opaque, owner-verified package.
 *
 * The launcher resolves only the pinned installed platform package; it never imports the wrapper,
 * invokes an installer, accepts command overrides, or evaluates captured application modules in
 * this process. Workerd's own control event supplies the selected port after its socket is bound.
 *
 * @param pkg - Opaque package prepared by the tooling-owned Workerd packager.
 * @param projectRoot - Project root used to resolve the already-installed Workerd cohort.
 * @param port - Requested loopback port; zero asks Workerd to select an ephemeral port.
 * @returns The reported loopback origin and cached process/staging shutdown owner.
 * @throws If the pinned platform package is absent or mismatched, readiness fails, or shutdown
 * cannot confirm child exit. If exit is uncertain, the staged package is retained.
 */
export async function startWorkerdPreview(
  pkg: WorkerdPackage,
  projectRoot: string,
  port: number,
): Promise<RunningWorkerdPreview> {
  let workerd: InstalledWorkerd;

  try {
    validatePort(port);
    workerd = await resolveInstalledWorkerd(projectRoot);
  } catch (cause) {
    try {
      await disposePreparedWorkerdPackage(pkg);
    } catch (cleanupCause) {
      throw new AggregateError(
        [cause, cleanupCause],
        "Workerd installation resolution and unclaimed package cleanup both failed",
        { cause },
      );
    }

    throw cause;
  }

  let lease: WorkerdLaunchLease;

  // Acquisition may have claimed the package before verification failed; retain it for review.
  lease = await acquireWorkerdPackageForPreview(pkg);

  let child: WorkerdSubprocess | undefined;
  let stdoutPump: Promise<void> | undefined;
  let stderrPump: Promise<void> | undefined;
  let stopPromise: Promise<void> | undefined;
  let readinessState: "pending" | "ready" | "failed" = "pending";
  let pumpFailure: unknown;
  let terminationRequested = false;
  let terminationFailure: unknown;
  const diagnostics: Diagnostics = { stdout: "", stderr: "", truncated: false, startupBytes: 0 };
  let resolveReadiness!: (port: number) => void;
  let resolvePumpFailure!: (cause: unknown) => void;
  const readiness = new Promise<number>((resolveReadinessPromise) => {
    resolveReadiness = resolveReadinessPromise;
  });
  const failedPump = new Promise<unknown>((resolveFailurePromise) => {
    resolvePumpFailure = resolveFailurePromise;
  });

  const requestTermination = (): void => {
    if (!child || child.exitCode !== null || terminationRequested) return;

    terminationRequested = true;

    try {
      child.kill();
    } catch (cause) {
      terminationFailure = cause;
    }
  };

  const failReadiness = (cause: unknown): void => {
    if (pumpFailure === undefined) {
      pumpFailure = cause;
      resolvePumpFailure(cause);
    }

    if (readinessState === "pending") {
      readinessState = "failed";
      return;
    }

    if (readinessState === "ready") requestTermination();
  };

  const acceptReadiness = (actualPort: number): void => {
    if (readinessState !== "pending") return;

    readinessState = "ready";
    resolveReadiness(actualPort);
  };

  const stopProcess = async (): Promise<void> => {
    if (!child) return;

    if (!stopPromise) {
      stopPromise = (async () => {
        requestTermination();

        const exited = child!.exited.then(async () => {
          await Promise.all([stdoutPump, stderrPump]);
        });

        try {
          await timeout(exited, SHUTDOWN_TIMEOUT_MS, "Timed out waiting for Workerd process exit");
        } catch (cause) {
          throw new Error("Could not confirm Workerd process exit; package staging is retained", {
            cause: terminationFailure ?? cause,
          });
        }
      })();
    }

    await stopPromise;
  };

  const releaseAfterConfirmedExit = async (): Promise<void> => {
    await stopProcess();
    await lease.release();
  };

  try {
    validateLease(lease);

    const args = [
      workerd.executablePath,
      "serve",
      "--control-fd=1",
      `--socket-addr=${lease.socketName}=127.0.0.1:${port}`,
      lease.configPath,
    ];
    const env = createWorkerdEnvironment(workerd.executablePath, lease.directory);

    await verifyInstalledWorkerd(workerd);

    child = Bun.spawn(args, {
      cwd: lease.directory,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });

    if (!child.stdout || !child.stderr)
      throw new Error("Bun did not provide the requested Workerd diagnostic pipes");

    stdoutPump = drainWorkerdOutput(
      child.stdout,
      "stdout",
      diagnostics,
      () => readinessState === "pending",
      (line) => {
        if (readinessState !== "pending") return;

        const actualPort = controlListenPort(line, lease.socketName);

        if (actualPort === undefined) return;

        if (port !== 0 && actualPort !== port) {
          failReadiness(new Error(`Workerd bound port ${actualPort}; requested ${port}`));
          return;
        }

        acceptReadiness(actualPort);
      },
      failReadiness,
    );
    stderrPump = drainWorkerdOutput(
      child.stderr,
      "stderr",
      diagnostics,
      () => readinessState === "pending",
      undefined,
      failReadiness,
    );

    const processExit = child.exited.then(async (exitCode) => {
      await Promise.all([stdoutPump, stderrPump]);

      return exitCode;
    });
    let startupTimer: ReturnType<typeof setTimeout> | undefined;
    const startupTimeout = new Promise<"timeout">((resolveTimeout) => {
      startupTimer = setTimeout(() => resolveTimeout("timeout"), STARTUP_TIMEOUT_MS);
    });
    const race = Promise.race([
      readiness.then((actualPort) => ({ kind: "ready" as const, actualPort })),
      processExit.then((exitCode) => ({ kind: "exit" as const, exitCode })),
      failedPump.then((cause) => ({ kind: "failure" as const, cause })),
      startupTimeout.then(() => ({ kind: "timeout" as const })),
    ]);
    let outcome: Awaited<typeof race>;

    try {
      outcome = await race;
    } finally {
      if (startupTimer !== undefined) clearTimeout(startupTimer);
    }

    if (outcome.kind !== "ready" || child.exitCode !== null || pumpFailure !== undefined) {
      const cause =
        pumpFailure !== undefined
          ? pumpFailure
          : outcome.kind === "failure"
            ? outcome.cause
            : outcome.kind === "exit"
              ? new Error(`Workerd exited before preview readiness with code ${outcome.exitCode}`)
              : outcome.kind === "timeout"
                ? new Error(
                    `Workerd did not report preview readiness within ${STARTUP_TIMEOUT_MS} ms`,
                  )
                : new Error("Workerd exited immediately after reporting preview readiness");
      const failure = errorWithDiagnostics("Workerd preview startup failed", diagnostics, cause);

      throw failure;
    }

    let closing: Promise<void> | undefined;

    return Object.freeze({
      kind: "external-workerd-preview" as const,
      origin: formatListenAddress(outcome.actualPort),
      stop(): Promise<void> {
        if (!closing) {
          closing = (async () => {
            await releaseAfterConfirmedExit();

            if (pumpFailure !== undefined)
              throw errorWithDiagnostics(
                "Workerd preview output could not be drained",
                diagnostics,
                pumpFailure,
              );
          })().catch((cause) => {
            throw errorWithDiagnostics(
              "Workerd preview shutdown failed; staging is retained if process exit was not confirmed",
              diagnostics,
              cause,
            );
          });
        }

        return closing;
      },
    });
  } catch (cause) {
    if (!child) {
      try {
        await lease.release();
      } catch (cleanupCause) {
        throw new AggregateError(
          [cause, cleanupCause],
          "Workerd preview could not start and its unstarted package lease could not be released",
          { cause },
        );
      }

      throw cause;
    }

    try {
      await releaseAfterConfirmedExit();
    } catch (cleanupCause) {
      throw new AggregateError(
        [cause, cleanupCause],
        "Workerd preview failed and process/staging cleanup did not complete",
        { cause },
      );
    }

    throw cause;
  }
}

async function drainWorkerdOutput(
  stream: ReadableStream<Uint8Array>,
  channel: "stdout" | "stderr",
  diagnostics: Diagnostics,
  shouldObserveStartup: () => boolean,
  onLine: ((line: string) => void) | undefined,
  onFailure: (cause: unknown) => void,
): Promise<void> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const decoder = new TextDecoder();
  let pending = "";

  try {
    reader = stream.getReader();

    while (true) {
      const result = await reader.read();

      if (result.done) {
        const finalText = decoder.decode();

        appendDiagnostic(diagnostics, channel, finalText);
        pending += finalText;

        if (onLine && pending.length > 0) onLine(pending.replace(/\r$/u, ""));

        return;
      }

      const text = decoder.decode(result.value, { stream: true });

      appendDiagnostic(diagnostics, channel, text);

      if (shouldObserveStartup()) {
        diagnostics.startupBytes += result.value.byteLength;

        if (diagnostics.startupBytes > MAX_STARTUP_OUTPUT_BYTES)
          onFailure(
            new Error(
              `Workerd emitted more than ${MAX_STARTUP_OUTPUT_BYTES} bytes before readiness`,
            ),
          );
      }

      if (!onLine || !shouldObserveStartup()) continue;

      pending += text;
      let newline = pending.indexOf("\n");

      while (newline >= 0) {
        const line = pending.slice(0, newline).replace(/\r$/u, "");

        pending = pending.slice(newline + 1);
        onLine(line);
        newline = pending.indexOf("\n");
      }

      if (pending.length > MAX_CONTROL_LINE_CHARACTERS) {
        onFailure(new Error("Workerd control output exceeded the maximum line length"));
        pending = pending.slice(-MAX_CONTROL_LINE_CHARACTERS);
      }
    }
  } catch (cause) {
    onFailure(cause);
  } finally {
    try {
      reader?.releaseLock();
    } catch (cause) {
      onFailure(cause);
    }
  }
}
