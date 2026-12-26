#!/usr/bin/env bun
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  creatorCliHelp,
  preflightCreatorArguments,
  type CreatorCliJsonResult,
  type CreatorCliMainInput,
} from "./cli-arguments.ts";

type JsonRecord = Record<string, unknown>;

interface PackageManifest extends JsonRecord {
  readonly imports?: unknown;
  readonly name?: unknown;
  readonly version?: unknown;
}

interface CreatorMainModule {
  runCreatorMain(input: CreatorCliMainInput): Promise<CreatorCliJsonResult | void>;
}

interface PackageMetadata {
  readonly root: string;
  readonly manifest: PackageManifest;
}

interface CreatorMainTargets {
  readonly development: string;
  readonly default: string;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function samePath(left: string, right: string): boolean {
  const resolvedLeft = resolve(left);
  const resolvedRight = resolve(right);

  return process.platform === "win32"
    ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
    : resolvedLeft === resolvedRight;
}

function isInside(parent: string, child: string): boolean {
  const path = relative(resolve(parent), resolve(child));

  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function hasUsableTerminal(): boolean {
  return (
    process.stdin.isTTY === true &&
    typeof process.stdin.setRawMode === "function" &&
    process.stdout.isTTY === true &&
    process.stdin.destroyed !== true &&
    process.stdout.destroyed !== true &&
    process.stdout.writable !== false
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;

  try {
    return String(error);
  } catch {
    return "An unexpected creator error occurred.";
  }
}

function cancellationExitCode(signal: AbortSignal): number {
  return signal.reason instanceof Error && signal.reason.name === "SIGTERM" ? 143 : 130;
}

function isCreatorMainModule(value: unknown): value is CreatorMainModule {
  return isRecord(value) && typeof value.runCreatorMain === "function";
}

async function readPackageMetadata(): Promise<PackageMetadata> {
  const manifestPath = await realpath(fileURLToPath(new URL("../package.json", import.meta.url)));
  const manifestText = await readFile(manifestPath, "utf8");
  const parsed: unknown = JSON.parse(manifestText);

  if (!isRecord(parsed) || parsed.name !== "create-hesperia") {
    throw new Error("The create-hesperia package manifest is invalid.");
  }

  return {
    root: dirname(manifestPath),
    manifest: parsed,
  };
}

async function readPackageVersion(): Promise<string> {
  const { manifest } = await readPackageMetadata();

  if (typeof manifest.version !== "string" || manifest.version.length === 0) {
    throw new Error("Unable to read the create-hesperia package version.");
  }

  return manifest.version;
}

async function canonicalPackageTarget(
  packageRoot: string,
  distRoot: string,
  target: string,
): Promise<string> {
  if (!target.startsWith("./dist/") || target.includes("*")) {
    throw new Error(`Creator command route target is outside the admitted dist paths: ${target}`);
  }

  const declaredPath = resolve(packageRoot, target.slice(2));

  if (!isInside(packageRoot, declaredPath)) {
    throw new Error(`Creator command route target escapes its package: ${target}`);
  }

  const canonicalPath = await realpath(declaredPath);
  const information = await stat(canonicalPath);

  if (
    !isInside(packageRoot, canonicalPath) ||
    !isInside(distRoot, canonicalPath) ||
    !information.isFile()
  ) {
    throw new Error(`Creator command route target is not a package-owned file: ${target}`);
  }

  return canonicalPath;
}

async function resolveCreatorMainTarget(metadata: PackageMetadata): Promise<string> {
  const imports = metadata.manifest.imports;

  if (!isRecord(imports)) throw new Error("The private Creator command route is not configured.");

  const route = imports["#hesperia-cli-main"];
  const expectedKeys = ["types", "development", "default"];

  if (!isRecord(route)) throw new Error("The private Creator command route is not configured.");

  const actualKeys = Object.keys(route);

  if (
    actualKeys.length !== expectedKeys.length ||
    actualKeys.some((key, index) => key !== expectedKeys[index]) ||
    route.types !== "./dist/cli-main.d.ts" ||
    route.development !== "./dist/development/cli-main.js" ||
    route.default !== "./dist/cli-main.js"
  ) {
    throw new Error(
      "The private Creator command route does not match the admitted package targets.",
    );
  }

  const distRoot = await realpath(resolve(metadata.root, "dist"));

  if (!isInside(metadata.root, distRoot) || !(await stat(distRoot)).isDirectory()) {
    throw new Error("The private Creator command output directory is not package-owned.");
  }

  const [typesTarget, developmentTarget, defaultTarget] = await Promise.all([
    canonicalPackageTarget(metadata.root, distRoot, route.types),
    canonicalPackageTarget(metadata.root, distRoot, route.development),
    canonicalPackageTarget(metadata.root, distRoot, route.default),
  ]);

  if (!typesTarget.endsWith(".d.ts")) {
    throw new Error("The private Creator command type target is not a declaration file.");
  }

  if (samePath(developmentTarget, defaultTarget)) {
    throw new Error("The Creator command runtime targets do not identify distinct profiles.");
  }

  const resolvedSpecifier = import.meta.resolve("#hesperia-cli-main");
  const resolvedUrl = new URL(resolvedSpecifier);

  if (
    resolvedUrl.protocol !== "file:" ||
    resolvedUrl.search.length > 0 ||
    resolvedUrl.hash.length > 0
  ) {
    throw new Error("The private Creator command route did not resolve to a local file.");
  }

  const resolvedPath = await realpath(fileURLToPath(resolvedUrl));

  if (!isInside(metadata.root, resolvedPath)) {
    throw new Error("The private Creator command route resolved outside its package.");
  }

  const targets: CreatorMainTargets = {
    development: developmentTarget,
    default: defaultTarget,
  };

  if (samePath(resolvedPath, targets.development)) return targets.development;

  if (samePath(resolvedPath, targets.default)) return targets.default;

  throw new Error("The resolved Creator command route is not one of its admitted runtime targets.");
}

function installSignalOwner(): {
  readonly signal: AbortSignal;
  remove(): void;
} {
  const controller = new AbortController();
  let receivedSignal: "SIGINT" | "SIGTERM" | undefined;

  const stop = (name: "SIGINT" | "SIGTERM"): void => {
    if (receivedSignal !== undefined) return;

    receivedSignal = name;
    const reason = new Error("Creation cancelled.");

    reason.name = name;
    controller.abort(reason);
  };

  const onInterrupt = (): void => stop("SIGINT");
  const onTerminate = (): void => stop("SIGTERM");

  try {
    process.once("SIGINT", onInterrupt);
    process.once("SIGTERM", onTerminate);
  } catch (error) {
    const cleanupErrors: unknown[] = [];

    for (const [name, listener] of [
      ["SIGTERM", onTerminate],
      ["SIGINT", onInterrupt],
    ] as const) {
      try {
        process.removeListener(name, listener);
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
    }

    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [error, ...cleanupErrors],
        "Signal ownership setup failed and partial listener cleanup was incomplete.",
      );
    }

    throw error;
  }

  let removed = false;

  return {
    signal: controller.signal,
    remove() {
      if (removed) return;

      removed = true;
      const cleanupErrors: unknown[] = [];

      for (const [name, listener] of [
        ["SIGTERM", onTerminate],
        ["SIGINT", onInterrupt],
      ] as const) {
        try {
          process.removeListener(name, listener);
        } catch (error) {
          cleanupErrors.push(error);
        }
      }

      if (cleanupErrors.length === 1) throw cleanupErrors[0];

      if (cleanupErrors.length > 1) {
        throw new AggregateError(cleanupErrors, "Signal listeners could not all be removed.");
      }
    },
  };
}

async function runAdmittedCreator(
  input: CreatorCliMainInput,
): Promise<CreatorCliJsonResult | void> {
  const metadata = await readPackageMetadata();

  if (input.signal.aborted) throw input.signal.reason ?? new Error("Creation cancelled.");

  const mainTarget = await resolveCreatorMainTarget(metadata);

  if (input.signal.aborted) throw input.signal.reason ?? new Error("Creation cancelled.");

  const mainUrl = pathToFileURL(mainTarget).href;
  const loaded: unknown = await import(mainUrl);

  if (input.signal.aborted) throw input.signal.reason ?? new Error("Creation cancelled.");

  if (!isCreatorMainModule(loaded)) {
    throw new Error("The private Creator command module has no runCreatorMain entry point.");
  }

  const result = await loaded.runCreatorMain(input);

  if (input.json) {
    if (!isCreatorCliJsonResult(result)) {
      throw new Error("The Creator command did not return one valid JSON result.");
    }

    return result;
  }

  if (result !== undefined) {
    throw new Error("The Creator command returned a JSON result outside JSON mode.");
  }

  return undefined;
}

function isCreatorCliJsonResult(value: unknown): value is CreatorCliJsonResult {
  if (!isRecord(value)) return false;

  const allowedKeys = new Set([
    "schemaVersion",
    "status",
    "projectRoot",
    "packageName",
    "installation",
    "message",
    "cleanup",
    "retirement",
  ]);

  if (
    Object.keys(value).some((key) => !allowedKeys.has(key)) ||
    value.schemaVersion !== 1 ||
    (value.status !== "created" && value.status !== "failed" && value.status !== "cancelled") ||
    (value.retirement !== "not-started" &&
      value.retirement !== "complete" &&
      value.retirement !== "incomplete")
  ) {
    return false;
  }

  if (
    (value.projectRoot !== undefined && typeof value.projectRoot !== "string") ||
    (value.packageName !== undefined && typeof value.packageName !== "string") ||
    (value.installation !== undefined &&
      value.installation !== "installed" &&
      value.installation !== "skipped") ||
    (value.message !== undefined && typeof value.message !== "string")
  ) {
    return false;
  }

  if (value.cleanup !== undefined) {
    if (!isRecord(value.cleanup)) return false;

    if (
      Object.keys(value.cleanup).some(
        (key) => key !== "status" && key !== "retainedPaths" && key !== "reason",
      ) ||
      (value.cleanup.status !== "not-needed" &&
        value.cleanup.status !== "complete" &&
        value.cleanup.status !== "retained") ||
      !Array.isArray(value.cleanup.retainedPaths) ||
      value.cleanup.retainedPaths.some((path) => typeof path !== "string") ||
      (value.cleanup.reason !== undefined && typeof value.cleanup.reason !== "string")
    ) {
      return false;
    }
  }

  return value.status !== "created" || value.retirement === "complete";
}

function failureResult(status: "failed" | "cancelled", message?: string): CreatorCliJsonResult {
  return {
    schemaVersion: 1,
    status,
    ...(message === undefined ? {} : { message }),
    retirement: "not-started",
  };
}

async function writeJsonResult(result: CreatorCliJsonResult): Promise<void> {
  const frame = `${JSON.stringify(result)}\n`;

  await new Promise<void>((resolveWrite, rejectWrite) => {
    process.stdout.write(frame, (error?: Error | null) => {
      if (error !== undefined && error !== null) rejectWrite(error);
      else resolveWrite();
    });
  });
}

async function main(): Promise<void> {
  const parsed = preflightCreatorArguments(process.argv.slice(2), hasUsableTerminal());

  if (parsed.kind === "help") {
    console.log(creatorCliHelp);
    return;
  }

  if (parsed.kind === "version") {
    console.log(await readPackageVersion());
    return;
  }

  if (parsed.kind === "invalid") {
    console.error(parsed.message);
    process.exitCode = 1;

    if (parsed.json) {
      await writeJsonResult(failureResult("failed", parsed.message));
    }

    return;
  }

  let signalOwner: ReturnType<typeof installSignalOwner> | undefined;
  let jsonResult: CreatorCliJsonResult | undefined;
  let runError: unknown;
  let hasRunError = false;
  let signalCleanupError: unknown;

  try {
    signalOwner = installSignalOwner();
    const result = await runAdmittedCreator({
      rawArgs: parsed.rawArgs,
      destination: parsed.destination,
      hostIntegration: parsed.hostIntegration,
      developmentRuntime: parsed.developmentRuntime,
      install: parsed.install,
      json: parsed.json,
      mode: parsed.mode,
      interactivePreference: parsed.interactivePreference,
      signal: signalOwner.signal,
      stdin: process.stdin,
      stdout: process.stdout,
    });

    if (parsed.json) {
      if (result === undefined) {
        throw new Error("The Creator command did not produce a JSON result.");
      }

      jsonResult = result;
    }
  } catch (error) {
    runError = error;
    hasRunError = true;
  } finally {
    try {
      signalOwner?.remove();
    } catch (error) {
      signalCleanupError = error;
    }
  }

  if (parsed.json) {
    if (jsonResult === undefined) {
      const cancelled =
        signalOwner !== undefined &&
        signalOwner.signal.aborted &&
        hasRunError &&
        runError === signalOwner.signal.reason;
      const message = cancelled
        ? "Creation cancelled."
        : hasRunError
          ? errorMessage(runError)
          : "The Creator command did not produce a JSON result.";

      console.error(message);
      jsonResult = failureResult(
        cancelled ? "cancelled" : "failed",
        cancelled ? undefined : message,
      );
    }

    if (signalCleanupError !== undefined) {
      const cleanupMessage = `Signal listener cleanup failed: ${errorMessage(signalCleanupError)}`;

      console.error(cleanupMessage);
      jsonResult = {
        ...jsonResult,
        status: jsonResult.status === "created" ? "failed" : jsonResult.status,
        message:
          jsonResult.message === undefined
            ? cleanupMessage
            : `${jsonResult.message} ${cleanupMessage}`,
      };
    }

    process.exitCode =
      jsonResult.status === "created"
        ? 0
        : jsonResult.status === "cancelled"
          ? signalOwner === undefined
            ? 130
            : cancellationExitCode(signalOwner.signal)
          : 1;
    await writeJsonResult(jsonResult);
    return;
  }

  if (hasRunError) {
    if (signalOwner?.signal.aborted && runError === signalOwner.signal.reason) {
      console.error("Creation cancelled.");
      process.exitCode = cancellationExitCode(signalOwner.signal);
    } else {
      console.error(errorMessage(runError));
      process.exitCode = 1;
    }
  }

  if (signalCleanupError !== undefined) {
    console.error(`Signal listener cleanup failed: ${errorMessage(signalCleanupError)}`);
    process.exitCode = 1;
  }
}

await main();
