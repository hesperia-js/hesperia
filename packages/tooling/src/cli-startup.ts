import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isHelpRequest, usage, validateCommandArguments } from "./cli-arguments.ts";

type StartupEntry = "bin" | "child";
type RuntimeProfile = "development" | "default";
type EnvironmentSnapshot = Readonly<Record<string, string>>;

interface StartupSnapshot {
  readonly execPath: string;
  readonly cwd: string;
  readonly execArgv: readonly string[];
  readonly applicationArguments: readonly string[];
  readonly environment: EnvironmentSnapshot;
}

interface RuntimeRoute {
  readonly packageRoot: string;
  readonly developmentPath: string;
  readonly defaultPath: string;
  readonly profile: RuntimeProfile;
  readonly selectedPath: string;
}

interface RuntimeArgumentTransfer {
  readonly arguments: readonly string[];
}

interface LocalConfigSnapshot {
  readonly path: string;
  readonly canonicalPath?: string;
  readonly bytes?: Uint8Array;
}

type ChildExitObservation =
  | { readonly kind: "exited"; readonly code: number }
  | { readonly kind: "unknown"; readonly error: unknown };

type BoundedExitObservation =
  | { readonly kind: "exited"; readonly code: number }
  | { readonly kind: "pending"; readonly error?: unknown };

function snapshotEnvironment(): EnvironmentSnapshot {
  const values: Record<string, string> = Object.create(null);

  for (const [name, value] of Object.entries(process.env))
    if (typeof value === "string") values[name] = value;

  return Object.freeze(values);
}

function captureStartupSnapshot(): StartupSnapshot {
  return Object.freeze({
    execPath: process.execPath,
    cwd: process.cwd(),
    execArgv: Object.freeze([...process.execArgv]),
    applicationArguments: Object.freeze(process.argv.slice(2)),
    environment: snapshotEnvironment(),
  });
}

function commandName(arguments_: readonly string[]): string | undefined {
  const first = arguments_[0];

  return first && first !== "--help" && first !== "help" ? first : undefined;
}

function requiredProfile(arguments_: readonly string[]): RuntimeProfile | undefined {
  switch (commandName(arguments_)) {
    case "dev":
      return "development";
    case "init":
    case "preview":
      return "default";
    default:
      return undefined;
  }
}

function describeFailure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function reportStartupFailure(error: unknown, seen: Set<object> = new Set()): void {
  if (typeof error === "object" && error !== null) {
    if (seen.has(error)) return;
    seen.add(error);
  }

  if (error instanceof AggregateError) {
    for (const nested of error.errors) reportStartupFailure(nested, seen);

    return;
  }

  console.error(describeFailure(error));
  process.exitCode = 1;

  if (error instanceof Error && "cause" in error) reportStartupFailure(error.cause, seen);
}

function combineFailures(failures: readonly unknown[], message: string): unknown {
  if (failures.length === 1) return failures[0];

  return new AggregateError(failures, message);
}

function normalizedPath(path: string): string {
  const normalized = resolve(path).replaceAll("\\", "/");

  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isContainedPath(root: string, target: string): boolean {
  const relativePath = relative(root, target);

  return relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath);
}

async function packageRootFromModule(): Promise<string> {
  const moduleDirectory = await realpath(dirname(fileURLToPath(import.meta.url)));
  const outputDirectory = basename(moduleDirectory);

  if (outputDirectory !== "src" && outputDirectory !== "dist")
    throw new Error("The neutral Tooling startup helper is outside its admitted package directory");

  const packageRoot = await realpath(dirname(moduleDirectory));
  const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as unknown;

  if (!isRecord(manifest) || manifest.name !== "@hesperia/tooling")
    throw new Error("The neutral Tooling startup helper has no owning Tooling package manifest");

  return packageRoot;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

async function requirePackageFile(packageRoot: string, target: string): Promise<string> {
  if (typeof target !== "string" || !target.startsWith("./") || isAbsolute(target))
    throw new Error("The Tooling private implementation route has an invalid package target");

  const expected = await realpath(resolve(packageRoot, target));
  const information = await stat(expected);

  if (!information.isFile() || !isContainedPath(packageRoot, expected))
    throw new Error("The Tooling private implementation route leaves its package or is not a file");

  return expected;
}

async function resolveRuntimeRoute(): Promise<RuntimeRoute> {
  const packageRoot = await packageRootFromModule();
  const manifestPath = join(packageRoot, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
  const imports = isRecord(manifest) && isRecord(manifest.imports) ? manifest.imports : undefined;
  const route = imports?.["#hesperia-cli-main"];

  if (!isRecord(route))
    throw new Error("The Tooling package is missing its selected #hesperia-cli-main route");

  const routeKeys = Object.keys(route);

  if (
    routeKeys.length !== 3 ||
    routeKeys[0] !== "types" ||
    routeKeys[1] !== "development" ||
    routeKeys[2] !== "default" ||
    route.types !== "./dist/cli-main.d.ts" ||
    route.development !== "./dist/development/cli-main.js" ||
    route.default !== "./dist/cli-main.js"
  )
    throw new Error("The Tooling #hesperia-cli-main route differs from the selected profile map");

  const [typesPath, developmentPath, defaultPath, resolvedRoute] = await Promise.all([
    requirePackageFile(packageRoot, route.types),
    requirePackageFile(packageRoot, route.development),
    requirePackageFile(packageRoot, route.default),
    import.meta.resolve("#hesperia-cli-main"),
  ]);
  const runtimeURL = new URL(resolvedRoute);

  if (runtimeURL.protocol !== "file:" || runtimeURL.search || runtimeURL.hash)
    throw new Error("The Tooling private implementation route did not resolve to a plain file");

  const selectedPath = await realpath(fileURLToPath(runtimeURL));
  const typesKey = normalizedPath(typesPath);
  const developmentKey = normalizedPath(developmentPath);
  const defaultKey = normalizedPath(defaultPath);

  if (developmentKey === defaultKey)
    throw new Error("The Tooling development and default implementation targets must be distinct");

  if (typesKey === developmentKey || typesKey === defaultKey)
    throw new Error("The Tooling declaration target cannot serve as a runtime implementation");

  if (normalizedPath(selectedPath) === developmentKey)
    return Object.freeze({
      packageRoot,
      developmentPath,
      defaultPath,
      profile: "development",
      selectedPath: developmentPath,
    });

  if (normalizedPath(selectedPath) === defaultKey)
    return Object.freeze({
      packageRoot,
      developmentPath,
      defaultPath,
      profile: "default",
      selectedPath: defaultPath,
    });

  throw new Error(
    "The Tooling private implementation resolved outside its admitted runtime targets",
  );
}

async function resolveProjectWorkerRoute(actualClientURL: string): Promise<RuntimeRoute> {
  const mainRoute = await resolveRuntimeRoute();
  const packageRoot = mainRoute.packageRoot;
  const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as unknown;
  const imports = isRecord(manifest) && isRecord(manifest.imports) ? manifest.imports : undefined;
  const route = imports?.["#hesperia-project-worker"];

  if (!isRecord(route))
    throw new Error("The Tooling package is missing its selected #hesperia-project-worker route");

  const routeKeys = Object.keys(route);

  if (
    routeKeys.length !== 3 ||
    routeKeys[0] !== "types" ||
    routeKeys[1] !== "development" ||
    routeKeys[2] !== "default" ||
    route.types !== "./dist/project-worker.d.ts" ||
    route.development !== "./dist/development/project-worker.js" ||
    route.default !== "./dist/project-worker.js"
  )
    throw new Error(
      "The Tooling #hesperia-project-worker route differs from the selected profile map",
    );

  const [typesPath, developmentPath, defaultPath, resolvedRoute] = await Promise.all([
    requirePackageFile(packageRoot, route.types),
    requirePackageFile(packageRoot, route.development),
    requirePackageFile(packageRoot, route.default),
    import.meta.resolve("#hesperia-project-worker"),
  ]);
  const runtimeURL = new URL(resolvedRoute);

  if (runtimeURL.protocol !== "file:" || runtimeURL.search || runtimeURL.hash)
    throw new Error("The Tooling project worker route did not resolve to a plain file");

  const selectedPath = await realpath(fileURLToPath(runtimeURL));
  const typesKey = normalizedPath(typesPath);
  const developmentKey = normalizedPath(developmentPath);
  const defaultKey = normalizedPath(defaultPath);

  if (developmentKey === defaultKey)
    throw new Error("The Tooling project worker profiles must use distinct implementation targets");

  if (typesKey === developmentKey || typesKey === defaultKey)
    throw new Error(
      "The Tooling project worker declaration cannot serve as a runtime implementation",
    );

  let profile: RuntimeProfile;

  if (normalizedPath(selectedPath) === developmentKey) profile = "development";
  else if (normalizedPath(selectedPath) === defaultKey) profile = "default";
  else throw new Error("The Tooling project worker resolved outside its admitted runtime targets");

  if (profile !== mainRoute.profile)
    throw new Error("The selected Tooling main and project worker profiles differ");

  let clientURL: URL;

  try {
    clientURL = new URL(actualClientURL);
  } catch {
    throw new Error("The project worker launcher requires its evaluated client module URL");
  }

  if (clientURL.protocol !== "file:" || clientURL.search || clientURL.hash)
    throw new Error("The evaluated project worker client must be a plain file URL");

  const clientTarget =
    profile === "development"
      ? "./dist/development/project-worker-client.js"
      : "./dist/project-worker-client.js";
  const [expectedClientPath, actualClientPath] = await Promise.all([
    requirePackageFile(packageRoot, clientTarget),
    realpath(fileURLToPath(clientURL)),
  ]);

  if (normalizedPath(actualClientPath) !== normalizedPath(expectedClientPath))
    throw new Error("The project worker profile differs from the evaluated client module");

  return Object.freeze({
    packageRoot,
    developmentPath,
    defaultPath,
    profile,
    selectedPath,
  });
}

async function assertPhysicalEntry(entry: StartupEntry, packageRoot: string): Promise<void> {
  const expected = await requirePackageFile(
    packageRoot,
    entry === "bin" ? "./dist/cli.js" : "./dist/cli-child.js",
  );
  const actualArgument = process.argv[1];

  if (!actualArgument) throw new Error("Tooling must start from its installed physical entry");

  let actual: string;

  try {
    actual = await realpath(resolve(actualArgument));
  } catch {
    throw new Error("Tooling must start from its installed physical entry");
  }

  if (normalizedPath(actual) !== normalizedPath(expected))
    throw new Error("Tooling must start from its installed physical entry");
}

function runtimeOptionName(token: string): string {
  const longOption = /^--[A-Za-z0-9][A-Za-z0-9-]*/u.exec(token)?.[0];

  if (longOption) return longOption;
  if (/^-[A-Za-z]/u.test(token)) return token.slice(0, 2);

  return token.startsWith("-") ? "short runtime option" : "positional runtime token";
}

function directProfileInstruction(required: RuntimeProfile, arguments_: readonly string[]): string {
  const condition = required === "development" ? "development" : "production";
  const command = commandName(arguments_) ?? "<command>";

  return `Start the physical Tooling bin directly under the required profile, for example: bun --conditions=${condition} <physical-neutral-bin.js> ${command}.`;
}

function transitionAdmissionError(
  error: unknown,
  required: RuntimeProfile,
  arguments_: readonly string[],
): Error {
  return new Error(`${describeFailure(error)} ${directProfileInstruction(required, arguments_)}`, {
    cause: error,
  });
}

function projectWorkerAdmissionError(error: unknown): Error {
  return new Error(
    `Project worker admission failed: ${describeFailure(error)}. Use the genuine emitted/installed @hesperia/tooling project-service under the native condition matching its graph, selected before its first import.`,
    { cause: error },
  );
}

function classifyRuntimeArguments(arguments_: readonly string[]): RuntimeArgumentTransfer {
  const forwarded: string[] = [];

  for (let index = 0; index < arguments_.length; index += 1) {
    const token = arguments_[index]!;

    if (token === "--conditions" || token === "--disable-warning")
      throw new Error(
        `${token} requires the selected attached =value form for a profile transition`,
      );

    if (token.startsWith("--conditions=")) {
      const value = token.slice("--conditions=".length);

      if (!value)
        throw new Error("--conditions requires a nonempty value for a profile transition");

      if (value !== "development" && value !== "production") forwarded.push(token);
      continue;
    }

    if (token.startsWith("--disable-warning=")) {
      if (!token.slice("--disable-warning=".length))
        throw new Error("--disable-warning requires a nonempty value for a profile transition");

      forwarded.push(token);
      continue;
    }

    // Captured execPath supplies runner selection; replaying --bun would select it twice.
    if (token === "--bun" || token === "-b") {
      continue;
    }

    // Captured cwd is already effective; reapplying a relative --cwd would resolve it twice.
    if (token.startsWith("--cwd=")) {
      if (!token.slice("--cwd=".length)) throw new Error("--cwd requires a nonempty value");
      continue;
    }

    if (token === "--cwd") {
      const value = arguments_[index + 1];

      if (value === undefined || value.length === 0) throw new Error("--cwd requires a value");
      index += 1;
      continue;
    }

    if (
      token === "--smol" ||
      token === "--no-install" ||
      token === "--no-env-file" ||
      token === "--expose-gc" ||
      token === "--no-warnings" ||
      token === "--trace-warnings"
    ) {
      forwarded.push(token);
      continue;
    }

    throw new Error(
      `Unsupported runtime input ${runtimeOptionName(token)} for a profile transition`,
    );
  }

  return Object.freeze({
    arguments: Object.freeze(forwarded),
  });
}

function validateTransitionEnvironment(environment: EnvironmentSnapshot): void {
  if (environmentValue(environment, "BUN_OPTIONS"))
    throw new Error("BUN_OPTIONS is unsupported during a profile transition");

  for (const key of ["BUN_INSPECT", "BUN_INSPECT_CONNECT_TO", "BUN_INSPECT_PRELOAD"])
    if (environmentKey(environment, key))
      throw new Error(`${key} is unsupported during a profile transition`);
}

function environmentKey(environment: EnvironmentSnapshot, name: string): string | undefined {
  if (process.platform !== "win32") return Object.hasOwn(environment, name) ? name : undefined;

  return Object.keys(environment).find((key) => key.toLowerCase() === name.toLowerCase());
}

function environmentValue(environment: EnvironmentSnapshot, name: string): string | undefined {
  const key = environmentKey(environment, name);

  return key === undefined ? undefined : environment[key];
}

function hasRuntimePreload(config: unknown): boolean {
  if (!isRecord(config) || !Object.hasOwn(config, "preload")) return false;

  const preload = config.preload;

  if (typeof preload === "string") return preload.length > 0;

  if (Array.isArray(preload)) {
    for (const item of preload) {
      if (typeof item !== "string")
        throw new Error("The local Bun runtime preload setting is malformed");

      if (item.length) return true;
    }

    return false;
  }

  throw new Error("The local Bun runtime preload setting is malformed");
}

async function captureLocalConfig(cwd: string): Promise<LocalConfigSnapshot> {
  // Bun's automatic RunCommand config is cwd-local; unreadable files are skipped by Bun.
  const path = resolve(cwd, "bunfig.toml");
  let canonicalPath: string;

  try {
    canonicalPath = await realpath(path);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return Object.freeze({ path });
    throw new Error(
      "Bun skips unreadable automatic bunfig.toml files, but this launcher cannot pin that skip for a profile transition",
    );
  }

  let information;
  let bytes: Uint8Array;

  try {
    [information, bytes] = await Promise.all([stat(canonicalPath), readFile(canonicalPath)]);
  } catch {
    throw new Error(
      "Bun skips unreadable automatic bunfig.toml files, but this launcher cannot pin that skip for a profile transition",
    );
  }

  if (!information.isFile())
    throw new Error("The applicable local Bun configuration is not a regular file");

  let text: string;

  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("The applicable local Bun configuration is not valid UTF-8");
  }

  let parsed: unknown;

  try {
    parsed = Bun.TOML.parse(text);
  } catch {
    throw new Error("The applicable local Bun configuration cannot be parsed");
  }

  if (hasRuntimePreload(parsed))
    throw new Error("A local Bun runtime preload is unsupported during a profile transition");

  return Object.freeze({ path, canonicalPath, bytes: new Uint8Array(bytes) });
}

async function revalidateLocalConfig(snapshot: LocalConfigSnapshot): Promise<void> {
  if (!snapshot.canonicalPath || !snapshot.bytes) {
    try {
      await realpath(snapshot.path);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return;
      throw new Error("The applicable local Bun configuration changed before child launch");
    }

    throw new Error("The applicable local Bun configuration appeared before child launch");
  }

  let currentPath: string;
  let information;
  let currentBytes: Uint8Array;

  try {
    currentPath = await realpath(snapshot.path);
    [information, currentBytes] = await Promise.all([stat(currentPath), readFile(currentPath)]);
  } catch {
    throw new Error("The applicable local Bun configuration changed before child launch");
  }

  if (
    normalizedPath(currentPath) !== normalizedPath(snapshot.canonicalPath) ||
    !information.isFile() ||
    currentBytes.byteLength !== snapshot.bytes.byteLength ||
    currentBytes.some((byte, index) => byte !== snapshot.bytes![index])
  )
    throw new Error("The applicable local Bun configuration changed before child launch");
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameEnvironment(left: EnvironmentSnapshot, right: EnvironmentSnapshot): boolean {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();

  return sameStringArray(leftKeys, rightKeys) && leftKeys.every((key) => left[key] === right[key]);
}

function revalidateStartupSnapshot(snapshot: StartupSnapshot): void {
  if (
    process.execPath !== snapshot.execPath ||
    process.cwd() !== snapshot.cwd ||
    !sameStringArray(process.execArgv, snapshot.execArgv) ||
    !sameStringArray(process.argv.slice(2), snapshot.applicationArguments) ||
    !sameEnvironment(snapshotEnvironment(), snapshot.environment)
  )
    throw new Error("The captured Tooling startup context changed before child launch");
}

function spawnFixedProjectWorker(
  execPath: string,
  arguments_: readonly string[],
  cwd: string,
  environment: EnvironmentSnapshot,
) {
  return Bun.spawn([execPath, ...arguments_], {
    cwd,
    env: { ...environment },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
}

function spawnFixedDevelopmentProjectWorker(
  execPath: string,
  arguments_: readonly string[],
  cwd: string,
  environment: EnvironmentSnapshot,
  ipc: (message: unknown, child: ReturnType<typeof spawnFixedProjectWorker>) => void,
  onDisconnect: () => void,
) {
  return Bun.spawn([execPath, ...arguments_], {
    cwd,
    env: { ...environment },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    ipc,
    onDisconnect,
  });
}

interface DevelopmentWorkerMessageQueue {
  push(message: unknown, lane: DevelopmentWorkerIpcMessageLane): boolean;
  close(error?: unknown): void;
  discardQueuedMessages(): number;
  receiveFrame(): Promise<unknown | undefined>;
  receiveAcknowledgement(): Promise<unknown | undefined>;
}

export type DevelopmentWorkerIpcMessageLane = "frame" | "acknowledgement";

/** @internal Validate the closed native IPC envelope before retaining it in an application queue. */
export function validateDevelopmentWorkerIpcMessage(
  value: unknown,
): DevelopmentWorkerIpcMessageLane {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("Development worker IPC message must be a record");

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("Development worker IPC message must be a plain record");

  const keys = Reflect.ownKeys(value);

  if (keys.some((key) => typeof key !== "string"))
    throw new TypeError("Development worker IPC message cannot contain symbol fields");

  const kindDescriptor = Object.getOwnPropertyDescriptor(value, "kind");

  if (!kindDescriptor || !("value" in kindDescriptor) || !kindDescriptor.enumerable)
    throw new TypeError("Development worker IPC message kind must be an enumerable data field");

  const kind = kindDescriptor.value;
  const schemas: Readonly<
    Record<string, { readonly required: readonly string[]; readonly optional?: readonly string[] }>
  > = {
    "development-worker-wire-ack-v1": {
      required: ["kind", "requestId", "frameId", "phase", "bodyId", "sequence"],
    },
    "development-worker-wire-begin-v1": {
      required: [
        "kind",
        "requestId",
        "frameId",
        "bodyCount",
        "metadataByteLength",
        "metadataSha256",
      ],
    },
    "development-worker-wire-body-reference-v1": {
      required: [
        "kind",
        "requestId",
        "frameId",
        "bodyId",
        "sourceDirection",
        "sourceFrameId",
        "sourceBodyId",
        "encoding",
        "byteLength",
        "sha256",
      ],
    },
    "development-worker-wire-body-begin-v1": {
      required: ["kind", "requestId", "frameId", "bodyId", "encoding", "byteLength", "sha256"],
    },
    "development-worker-wire-body-chunk-v1": {
      required: ["kind", "requestId", "frameId", "bodyId", "sequence", "bytes"],
    },
    "development-worker-wire-body-seal-v1": {
      required: ["kind", "requestId", "frameId", "bodyId", "byteLength", "sha256"],
    },
    "development-worker-wire-metadata-chunk-v1": {
      required: ["kind", "requestId", "frameId", "sequence", "bytes"],
    },
    "development-worker-wire-metadata-seal-v1": {
      required: ["kind", "requestId", "frameId", "byteLength", "sha256"],
    },
    "development-worker-wire-frame-end-v1": { required: ["kind", "requestId", "frameId"] },
  };

  if (typeof kind !== "string" || kind.length > 64 || !Object.hasOwn(schemas, kind))
    throw new TypeError("Development worker IPC message has an unknown protocol kind");

  const schema = schemas[kind]!;
  const expected = [...schema.required, ...(schema.optional ?? [])];

  if (
    keys.length < schema.required.length ||
    keys.length > expected.length ||
    schema.required.some((key) => !keys.includes(key)) ||
    keys.some((key) => !expected.includes(key as string))
  )
    throw new TypeError("Development worker IPC message has unknown or missing fields");

  const fields = new Map<string, unknown>();

  for (const key of keys as string[]) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
      throw new TypeError(`Development worker IPC message ${key} must be an enumerable data field`);

    fields.set(key, descriptor.value);
  }

  const requestId = fields.get("requestId");

  if (
    typeof requestId !== "string" ||
    requestId.length !== 36 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(requestId)
  )
    throw new TypeError("Development worker IPC message has an invalid request identity");

  const safeInteger = (name: string, minimum = 0): boolean => {
    const number = fields.get(name);

    return typeof number === "number" && Number.isSafeInteger(number) && number >= minimum;
  };

  if (!safeInteger("frameId"))
    throw new TypeError("Development worker IPC message has an invalid frame identity");

  const digest = (name: string): boolean => {
    const string = fields.get(name);

    return typeof string === "string" && string.length === 64 && /^[0-9a-f]{64}$/u.test(string);
  };
  const encoding = fields.get("encoding");

  if (kind === "development-worker-wire-ack-v1") {
    const phase = fields.get("phase");
    const bodyId = fields.get("bodyId");
    const sequence = fields.get("sequence");
    const metadataPhase =
      phase === "metadata-chunk" || phase === "metadata-seal" || phase === "frame-end";

    if (
      typeof phase !== "string" ||
      phase.length > 24 ||
      ![
        "body-reference",
        "body-chunk",
        "body-seal",
        "metadata-chunk",
        "metadata-seal",
        "frame-end",
      ].includes(phase) ||
      !safeInteger("bodyId", -1) ||
      !safeInteger("sequence", -1) ||
      (metadataPhase ? bodyId !== -1 : bodyId === -1) ||
      (phase === "body-chunk" || phase === "metadata-chunk"
        ? !safeInteger("sequence")
        : sequence !== -1)
    )
      throw new TypeError(
        "Development worker IPC acknowledgment has invalid phase or sequence fields",
      );

    return "acknowledgement";
  }

  if (kind === "development-worker-wire-begin-v1") {
    if (
      !safeInteger("bodyCount") ||
      !safeInteger("metadataByteLength") ||
      !digest("metadataSha256")
    )
      throw new TypeError("Development worker IPC frame header has invalid counts or digest");
  } else if (kind === "development-worker-wire-body-reference-v1") {
    if (
      !safeInteger("bodyId") ||
      (fields.get("sourceDirection") !== "parent" && fields.get("sourceDirection") !== "worker") ||
      !safeInteger("sourceFrameId") ||
      !safeInteger("sourceBodyId") ||
      (encoding !== "bytes" && encoding !== "utf16le") ||
      !safeInteger("byteLength") ||
      !digest("sha256") ||
      (encoding === "utf16le" && Number(fields.get("byteLength")) % 2 !== 0)
    )
      throw new TypeError("Development worker IPC body reference has invalid source fields");
  } else if (kind === "development-worker-wire-body-begin-v1") {
    if (
      !safeInteger("bodyId") ||
      (encoding !== "bytes" && encoding !== "utf16le") ||
      !safeInteger("byteLength") ||
      !digest("sha256") ||
      (encoding === "utf16le" && Number(fields.get("byteLength")) % 2 !== 0)
    )
      throw new TypeError("Development worker IPC body header has invalid fields");
  } else if (
    kind === "development-worker-wire-body-chunk-v1" ||
    kind === "development-worker-wire-metadata-chunk-v1"
  ) {
    const bytes = fields.get("bytes");

    if (
      (kind === "development-worker-wire-body-chunk-v1" && !safeInteger("bodyId")) ||
      !safeInteger("sequence") ||
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength === 0 ||
      bytes.byteLength > 256 * 1024
    )
      throw new TypeError("Development worker IPC chunk exceeds its bounded shape");
  } else if (kind === "development-worker-wire-body-seal-v1") {
    if (!safeInteger("bodyId") || !safeInteger("byteLength") || !digest("sha256"))
      throw new TypeError("Development worker IPC body seal has invalid fields");
  } else if (kind === "development-worker-wire-metadata-seal-v1") {
    if (!safeInteger("byteLength") || !digest("sha256"))
      throw new TypeError("Development worker IPC metadata seal has invalid fields");
  }

  return "frame";
}

function createDevelopmentWorkerMessageQueue(capacity: number): DevelopmentWorkerMessageQueue {
  const messages: Record<DevelopmentWorkerIpcMessageLane, unknown[]> = {
    frame: [],
    acknowledgement: [],
  };
  const receivers: Record<
    DevelopmentWorkerIpcMessageLane,
    ((result: { readonly value?: unknown; readonly error?: unknown }) => void)[]
  > = {
    frame: [],
    acknowledgement: [],
  };
  let queued = 0;
  let closed = false;
  let failure: unknown;

  return {
    push(message, lane) {
      if (closed) return false;
      const receiver = receivers[lane].shift();

      if (receiver) receiver({ value: message });
      else if (queued < capacity) {
        messages[lane].push(message);
        queued++;
      } else return false;

      return true;
    },
    discardQueuedMessages() {
      const discarded = queued;

      for (const lane of ["frame", "acknowledgement"] as const) messages[lane].length = 0;
      queued = 0;
      return discarded;
    },
    close(error) {
      if (closed) return;
      closed = true;
      failure = error;

      if (error !== undefined) {
        for (const lane of ["frame", "acknowledgement"] as const) messages[lane].length = 0;
        queued = 0;
      }

      for (const lane of ["frame", "acknowledgement"] as const)
        for (const receive of receivers[lane].splice(0))
          receive(error === undefined ? {} : { error });
    },
    receiveFrame() {
      return receive("frame");
    },
    receiveAcknowledgement() {
      return receive("acknowledgement");
    },
  };

  function receive(lane: DevelopmentWorkerIpcMessageLane): Promise<unknown | undefined> {
    const message = messages[lane].shift();

    if (message !== undefined) {
      queued--;
      return Promise.resolve(message);
    }

    if (failure !== undefined) return Promise.reject(failure);
    if (closed) return Promise.resolve(undefined);

    return new Promise((resolve, reject) => {
      receivers[lane].push(({ value, error }) =>
        error === undefined ? resolve(value) : reject(error),
      );
    });
  }
}

/** @internal Private message path retained with one exact Bun development-worker child. */
export interface DevelopmentProjectWorkerIpcV1 {
  /** Observe the exact child and channel before requesting termination. */
  isOpen(): boolean;
  /** Classify a refusal minted by this channel before an actual send. */
  isClosedSendRefusal(error: unknown): boolean;
  /** Send one structured-clone message to this exact Bun child. */
  send(message: unknown): void;
  /** Receive the next validated non-ACK transport frame from this exact channel. */
  receiveFrame(): Promise<unknown | undefined>;
  /** Receive the next validated wire ACK from this exact channel. */
  receiveAcknowledgement(): Promise<unknown | undefined>;
  /** Discard unread messages after this exact child and its readers have retired. */
  retireAfterChildExit(): void;
  /** Resolve when Bun reports the exact child IPC channel disconnected. */
  readonly disconnected: Promise<void>;
  frameStateAfter(completed: number): "pending" | "received" | "closed" | "failed";
}

interface ProjectWorkerProcess {
  readonly pid: number;
  readonly stdin: {
    write(chunk: string): number | Promise<number>;
    flush(): number | Promise<number>;
    end(): number | Promise<number>;
  };
  readonly stdout: ReadableStream<Uint8Array<ArrayBuffer>>;
  readonly stderr: ReadableStream<Uint8Array<ArrayBuffer>>;
  readonly exited: Promise<number>;
  readonly exitCode: number | null;
  readonly signalCode: string | null;
  readonly killed: boolean;
  kill(): void;
}

/** @internal Original subprocess identity and its sole inbound/outbound IPC owner. */
export interface DevelopmentProjectWorkerLaunchV1 {
  readonly child: ProjectWorkerProcess;
  readonly ipc: DevelopmentProjectWorkerIpcV1;
}

/** @internal Private capability for admitting a project worker before caller-owned lifecycle handling. */
export interface ProjectWorkerLauncher {
  /**
   * Admit the project cwd and start the selected worker with fixed executable, arguments and piped
   * stdio.
   *
   * @param projectRoot - Project directory used as the worker cwd and automatic-config location.
   * @param signal - Optional cancellation signal checked before launch; this method installs no
   *   listener.
   * @returns The actual Bun subprocess after asynchronous admission; the caller owns its streams,
   *   abort handling and retirement.
   * @throws If admission fails or the signal is aborted before the subprocess is created.
   */
  spawn(projectRoot: string, signal?: AbortSignal): Promise<ProjectWorkerProcess>;

  /**
   * Start the same selected Bun worker with its private IPC path enabled.
   * The returned child remains the exact subprocess identity; this paired channel owns its one
   * ordered message dispatcher and disconnect observation.
   * @param projectRoot - Project directory used as the worker cwd and automatic-config location.
   * @param signal - Optional cancellation signal checked before launch; this method installs no
   *   listener.
   * @param observeIpcStop - Optional observation immediately before the queue-failure stop request.
   * @returns The actual Bun subprocess and its private IPC dispatcher.
   * @throws If admission fails or the signal is aborted before the subprocess is created.
   */
  spawnDevelopment(
    projectRoot: string,
    signal?: AbortSignal,
    observeIpcStop?: (pid: number) => void,
  ): Promise<DevelopmentProjectWorkerLaunchV1>;
}

/**
 * Admit the genuine profile-specific project-worker client and return its private launch capability.
 *
 * Direct project-service callers do not need to invoke the CLI, but the emitted client and worker
 * routes must agree with the native condition selected before the client was first imported.
 * Source-tree clients, mixed profiles, unsupported runtime inputs and local runtime preloads are
 * refused. This admission does not attest to every evaluated transitive module.
 *
 * @param actualClientURL - The evaluated client's literal `import.meta.url`.
 * @returns A nonserializable launcher retaining the admitted route and process observations.
 * @throws If the client, private routes, runtime context or startup configuration cannot be admitted.
 */
export async function createProjectWorkerLauncher(
  actualClientURL: string,
): Promise<ProjectWorkerLauncher> {
  const snapshot = captureStartupSnapshot();

  validateTransitionEnvironment(snapshot.environment);

  const transfer = classifyRuntimeArguments(snapshot.execArgv);
  let route: RuntimeRoute;

  try {
    route = await resolveProjectWorkerRoute(actualClientURL);
  } catch (error) {
    throw projectWorkerAdmissionError(error);
  }

  const startupConfig = await captureLocalConfig(snapshot.cwd);
  const workerArguments = Object.freeze([
    ...transfer.arguments,
    `--conditions=${route.profile === "development" ? "development" : "production"}`,
    route.selectedPath,
  ]);

  return Object.freeze({
    async spawn(projectRoot: string, signal?: AbortSignal) {
      signal?.throwIfAborted();

      const workerCwd = resolve(snapshot.cwd, projectRoot);
      const projectConfig = await captureLocalConfig(workerCwd);
      let currentRoute: RuntimeRoute;

      try {
        currentRoute = await resolveProjectWorkerRoute(actualClientURL);
      } catch (error) {
        throw projectWorkerAdmissionError(error);
      }

      if (
        normalizedPath(currentRoute.packageRoot) !== normalizedPath(route.packageRoot) ||
        normalizedPath(currentRoute.developmentPath) !== normalizedPath(route.developmentPath) ||
        normalizedPath(currentRoute.defaultPath) !== normalizedPath(route.defaultPath) ||
        currentRoute.profile !== route.profile ||
        normalizedPath(currentRoute.selectedPath) !== normalizedPath(route.selectedPath)
      )
        throw projectWorkerAdmissionError(
          new Error("The selected Tooling project worker route changed before child launch"),
        );

      await revalidateLocalConfig(startupConfig);
      await revalidateLocalConfig(projectConfig);
      revalidateStartupSnapshot(snapshot);
      signal?.throwIfAborted();

      return spawnFixedProjectWorker(
        snapshot.execPath,
        workerArguments,
        workerCwd,
        snapshot.environment,
      );
    },
    async spawnDevelopment(
      projectRoot: string,
      signal?: AbortSignal,
      observeIpcStop?: (pid: number) => void,
    ) {
      signal?.throwIfAborted();

      const workerCwd = resolve(snapshot.cwd, projectRoot);
      const projectConfig = await captureLocalConfig(workerCwd);
      let currentRoute: RuntimeRoute;

      try {
        currentRoute = await resolveProjectWorkerRoute(actualClientURL);
      } catch (error) {
        throw projectWorkerAdmissionError(error);
      }

      if (
        normalizedPath(currentRoute.packageRoot) !== normalizedPath(route.packageRoot) ||
        normalizedPath(currentRoute.developmentPath) !== normalizedPath(route.developmentPath) ||
        normalizedPath(currentRoute.defaultPath) !== normalizedPath(route.defaultPath) ||
        currentRoute.profile !== route.profile ||
        normalizedPath(currentRoute.selectedPath) !== normalizedPath(route.selectedPath)
      )
        throw projectWorkerAdmissionError(
          new Error("The selected Tooling project worker route changed before child launch"),
        );

      await revalidateLocalConfig(startupConfig);
      await revalidateLocalConfig(projectConfig);
      revalidateStartupSnapshot(snapshot);
      signal?.throwIfAborted();

      const queue = createDevelopmentWorkerMessageQueue(4);
      let child: ReturnType<typeof spawnFixedProjectWorker> | undefined;
      let channelClosed = false;
      let channelRequestId: string | undefined;
      let frameHeaders = 0;
      let failureStarted = false;
      let failureRecorded = false;
      let channelFailure: unknown;
      let resolveDisconnected!: () => void;
      const disconnected = new Promise<void>((resolve) => {
        resolveDisconnected = resolve;
      });
      const failQueue = (error: unknown): void => {
        if (failureStarted) return;
        failureStarted = true;
        const originalFailure =
          error === undefined
            ? new Error("Development worker IPC failed without an error cause")
            : error;

        if (observeIpcStop && child) {
          try {
            observeIpcStop(child.pid);
          } catch {
            // The observer cannot replace the transport failure or the original stop.
          }
        }

        let failure = originalFailure;

        try {
          child?.kill();
        } catch (killError) {
          failure = new AggregateError(
            [originalFailure, killError],
            "Development worker IPC failure and exact-child shutdown both failed",
            { cause: originalFailure },
          );
        }

        failureRecorded = true;
        channelFailure = failure;
        queue.close(failure);
      };

      child = spawnFixedDevelopmentProjectWorker(
        snapshot.execPath,
        workerArguments,
        workerCwd,
        snapshot.environment,
        (message, sender) => {
          if (sender !== child) {
            failQueue(
              new TypeError("Development worker IPC message came from a different subprocess"),
            );
            return;
          }

          try {
            const lane = validateDevelopmentWorkerIpcMessage(message);
            const fields = message as Record<string, unknown>;
            const requestId = fields.requestId as string;

            if (channelRequestId === undefined) {
              if (lane !== "frame" || fields.kind !== "development-worker-wire-begin-v1")
                throw new TypeError(
                  "Development worker IPC channel did not begin with its first frame header",
                );

              channelRequestId = requestId;
            } else if (channelRequestId !== requestId)
              throw new TypeError(
                "Development worker IPC message crossed its retained request identity",
              );

            const kind = fields.kind;

            if (lane === "frame" && kind === "development-worker-wire-begin-v1") frameHeaders++;

            const isChunk =
              kind === "development-worker-wire-body-chunk-v1" ||
              kind === "development-worker-wire-metadata-chunk-v1";
            const retainedMessage = isChunk
              ? { ...fields, bytes: new Uint8Array(fields.bytes as Uint8Array) }
              : message;

            if (!queue.push(retainedMessage, lane))
              failQueue(
                new TypeError("Development worker exceeded its bounded IPC receive window"),
              );
          } catch (error) {
            failQueue(error);
          }
        },
        () => {
          channelClosed = true;
          resolveDisconnected();
          if (!failureStarted) queue.close();
        },
      ) as ReturnType<typeof spawnFixedProjectWorker>;

      const isOpen = () => !channelClosed && child!.exitCode === null && child!.signalCode === null;
      const closedSendRefusals = new WeakSet<Error>();

      const ipc: DevelopmentProjectWorkerIpcV1 = Object.freeze({
        isOpen,
        isClosedSendRefusal(error: unknown) {
          return error instanceof Error && closedSendRefusals.has(error);
        },
        send(message: unknown) {
          if (!isOpen()) {
            const error = new Error("Development worker IPC channel is closed");

            closedSendRefusals.add(error);
            throw error;
          }

          validateDevelopmentWorkerIpcMessage(message);

          try {
            child!.send(message);
          } catch (error) {
            failQueue(error);
            throw error;
          }
        },
        receiveFrame: () => queue.receiveFrame(),
        receiveAcknowledgement: () => queue.receiveAcknowledgement(),
        frameStateAfter(completed: number): "pending" | "received" | "closed" | "failed" {
          if (failureStarted) return "failed";
          if (frameHeaders !== completed) return "received";

          return channelClosed ? "closed" : "pending";
        },
        retireAfterChildExit() {
          if ((child!.exitCode === null && child!.signalCode === null) || !channelClosed)
            throw new Error(
              "Development worker IPC cannot retire before exact child and channel shutdown",
            );

          const discarded = queue.discardQueuedMessages();

          if (discarded > 0)
            throw new TypeError("Development worker retired with unread validated IPC messages");

          if (failureRecorded) throw channelFailure;
        },
        disconnected,
      });

      return Object.freeze({ child, ipc });
    },
  });
}

function createSignalOwner(): {
  readonly requestedSignal: Promise<NodeJS.Signals>;
  readonly requested: () => NodeJS.Signals | undefined;
  readonly stop: (
    child: ReturnType<typeof Bun.spawn>,
    signal: NodeJS.Signals,
    observation: Promise<ChildExitObservation>,
    state: ChildObservationState,
  ) => Promise<ChildStopResult>;
  readonly dispose: () => unknown[];
} {
  let requestedSignal: NodeJS.Signals | undefined;
  let resolveRequested!: (signal: NodeJS.Signals) => void;
  const requested = new Promise<NodeJS.Signals>((resolve) => {
    resolveRequested = resolve;
  });
  const onInterrupt = () => {
    if (requestedSignal) return;
    requestedSignal = "SIGINT";
    resolveRequested(requestedSignal);
  };
  const onTerminate = () => {
    if (requestedSignal) return;
    requestedSignal = "SIGTERM";
    resolveRequested(requestedSignal);
  };
  const failures: unknown[] = [];

  try {
    process.on("SIGINT", onInterrupt);
    process.on("SIGTERM", onTerminate);
  } catch (error) {
    failures.push(error);

    for (const [signal, listener] of [
      ["SIGINT", onInterrupt],
      ["SIGTERM", onTerminate],
    ] as const) {
      try {
        process.removeListener(signal, listener);
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
    }

    throw combineFailures(failures, "Could not install Tooling child signal ownership");
  }

  let disposed = false;
  let stopPromise: Promise<ChildStopResult> | undefined;

  return {
    requestedSignal: requested,
    requested: () => requestedSignal,
    stop(child, signal, observation, state) {
      if (!stopPromise) {
        stopPromise = stopChild(child, signal, observation, state).catch((error: unknown) => ({
          observation: { kind: "pending" as const, error },
          failures: Object.freeze([error]),
        }));
      }

      return stopPromise;
    },
    dispose() {
      if (disposed) return [];
      disposed = true;
      const cleanupFailures: unknown[] = [];

      for (const [signal, listener] of [
        ["SIGINT", onInterrupt],
        ["SIGTERM", onTerminate],
      ] as const) {
        try {
          process.removeListener(signal, listener);
        } catch (error) {
          cleanupFailures.push(error);
        }
      }

      return cleanupFailures;
    },
  };
}

interface ChildObservationState {
  value?: ChildExitObservation;
}

function observeChildExit(
  child: ReturnType<typeof Bun.spawn>,
  state: ChildObservationState,
): Promise<ChildExitObservation> {
  let exited: Promise<number>;

  try {
    exited = Promise.resolve(child.exited);
  } catch (error) {
    exited = Promise.reject(error);
  }

  return exited.then(
    (code) => {
      const value = { kind: "exited" as const, code };

      state.value = value;
      return value;
    },
    (error: unknown) => {
      const value = { kind: "unknown" as const, error };

      state.value = value;
      return value;
    },
  );
}

async function waitForPositiveExit(
  observation: Promise<ChildExitObservation>,
  durationMs: number,
): Promise<BoundedExitObservation> {
  const deadline = performance.now() + durationMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ readonly kind: "timeout" }>((resolveTimeout) => {
    timer = setTimeout(() => resolveTimeout({ kind: "timeout" }), durationMs);
  });

  try {
    const result = await Promise.race([observation, timeout]);

    if (result.kind === "exited") return result;

    if (result.kind === "unknown") {
      const remaining = Math.max(0, deadline - performance.now());

      if (remaining) await new Promise<void>((resolveTimer) => setTimeout(resolveTimer, remaining));

      return { kind: "pending", error: result.error };
    }

    return { kind: "pending" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface ChildStopResult {
  readonly observation: BoundedExitObservation;
  readonly failures: readonly unknown[];
}

async function stopChild(
  child: ReturnType<typeof Bun.spawn>,
  signal: NodeJS.Signals,
  observation: Promise<ChildExitObservation>,
  state: ChildObservationState,
): Promise<ChildStopResult> {
  const failures: unknown[] = [];

  await Promise.resolve();

  if (
    state.value?.kind !== "exited" &&
    typeof child.exitCode !== "number" &&
    child.signalCode === null
  ) {
    try {
      child.kill(signal);
    } catch (error) {
      if (typeof child.exitCode !== "number" && child.signalCode === null) failures.push(error);
    }
  }

  let result = await waitForPositiveExit(observation, 5000);

  if (result.kind !== "exited") {
    if (
      state.value?.kind !== "exited" &&
      typeof child.exitCode !== "number" &&
      child.signalCode === null
    ) {
      try {
        child.kill("SIGKILL");
      } catch (error) {
        if (typeof child.exitCode !== "number" && child.signalCode === null) failures.push(error);
      }
    }

    result = await waitForPositiveExit(observation, 5000);
  }

  return { observation: result, failures: Object.freeze(failures) };
}

function childExitStatus(child: ReturnType<typeof Bun.spawn>, code: number): number {
  if (child.signalCode === "SIGINT") return 130;
  if (child.signalCode === "SIGTERM") return 143;
  if (Number.isInteger(code)) return code;

  return 1;
}

function reportChildFailures(
  failures: readonly unknown[],
  child: ReturnType<typeof Bun.spawn>,
  pending: boolean,
): void {
  for (const failure of failures)
    console.error(`Tooling child cleanup failed: ${describeFailure(failure)}`);

  if (pending)
    console.error(
      `Tooling child process ${child.pid} has not confirmed exit; child cleanup remains pending.`,
    );
}

async function runTransitionChild(
  snapshot: StartupSnapshot,
  transfer: RuntimeArgumentTransfer,
  childPath: string,
  required: RuntimeProfile,
  signalOwner: ReturnType<typeof createSignalOwner>,
): Promise<NodeJS.Signals | undefined> {
  const beforeSpawnSignal = signalOwner.requested();

  if (beforeSpawnSignal) return beforeSpawnSignal;

  const childArguments = [
    snapshot.execPath,
    ...transfer.arguments,
    `--conditions=${required === "development" ? "development" : "production"}`,
    childPath,
    ...snapshot.applicationArguments,
  ];
  const observationState: ChildObservationState = {};
  let observation: Promise<ChildExitObservation> | undefined;
  let stopResult: ChildStopResult | undefined;
  let failures: unknown[] = [];
  let exitCode: number | undefined;
  let primaryFailure: unknown;
  let hasPrimaryFailure = false;
  let pendingWasReported = false;
  const child = Bun.spawn(childArguments, {
    cwd: snapshot.cwd,
    env: { ...snapshot.environment },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });

  try {
    observation = observeChildExit(child, observationState);
    const first = await Promise.race([
      observation.then((value) => ({ kind: "exit" as const, value })),
      signalOwner.requestedSignal.then((signal) => ({ kind: "signal" as const, signal })),
    ]);

    if (first.kind === "signal") {
      stopResult = await signalOwner.stop(child, first.signal, observation, observationState);
    } else if (first.value.kind === "unknown") {
      failures.push(first.value.error);
      stopResult = await signalOwner.stop(child, "SIGINT", observation, observationState);
    } else {
      exitCode = childExitStatus(child, first.value.code);
    }

    if (stopResult) {
      failures.push(...stopResult.failures);

      if (stopResult.observation.kind === "exited") {
        exitCode = childExitStatus(child, stopResult.observation.code);
      } else if (
        stopResult.observation.error !== undefined &&
        !failures.includes(stopResult.observation.error)
      ) {
        failures.push(stopResult.observation.error);
      }
    }

    if (stopResult?.observation.kind === "pending") {
      reportChildFailures(failures, child, true);
      pendingWasReported = true;
      process.exitCode = 1;
    } else if (failures.length) {
      reportChildFailures(failures, child, false);
      process.exitCode = 1;
    } else if (exitCode !== undefined) {
      process.exitCode = exitCode;
    }
  } catch (error) {
    primaryFailure = error;
    hasPrimaryFailure = true;
  } finally {
    if (hasPrimaryFailure && observationState.value?.kind !== "exited") {
      if (!observation) {
        const unknown = { kind: "unknown" as const, error: primaryFailure };

        observationState.value = unknown;
        observation = Promise.resolve(unknown);
      }

      try {
        stopResult = await signalOwner.stop(
          child,
          signalOwner.requested() ?? "SIGINT",
          observation,
          observationState,
        );
        failures.push(...stopResult.failures);

        if (
          stopResult.observation.kind === "pending" &&
          stopResult.observation.error !== undefined &&
          !failures.includes(stopResult.observation.error)
        )
          failures.push(stopResult.observation.error);
      } catch (error) {
        failures.push(error);
      }
    }
  }

  if (hasPrimaryFailure) {
    if (stopResult?.observation.kind === "pending" && !pendingWasReported) {
      try {
        reportChildFailures([], child, true);
      } catch (error) {
        failures.push(error);
      }
    }

    process.exitCode = 1;
    const combined = [primaryFailure, ...failures].filter(
      (failure, index, all) => all.indexOf(failure) === index,
    );

    throw combineFailures(combined, "Tooling child handling failed");
  }

  return undefined;
}

async function invokeMain(route: RuntimeRoute, arguments_: readonly string[]): Promise<void> {
  const admittedMainURL = pathToFileURL(route.selectedPath).href;
  const implementation: unknown = await import(admittedMainURL);

  if (!isToolingMainPort(implementation))
    throw new Error("The admitted Tooling implementation has no explicit run entry");

  await implementation.runToolingMain([...arguments_]);
}

function isToolingMainPort(
  value: unknown,
): value is { readonly runToolingMain: (arguments_: readonly string[]) => Promise<void> } {
  return isRecord(value) && typeof value.runToolingMain === "function";
}

/**
 * Handles the neutral `bin` shim or internal `child` from captured process arguments. It reports
 * admission failures through stderr and `process.exitCode`, then resolves after neutral
 * help/validation or the one admitted main. An unconfirmed child stop is reported as pending.
 */
export async function runToolingStartup(entry: StartupEntry): Promise<void> {
  // Public process snapshots do not attest to arbitrary code that ran before this entry.
  const snapshot = captureStartupSnapshot();
  let signalOwner: ReturnType<typeof createSignalOwner> | undefined;
  let failure: unknown;
  let hasFailure = false;

  try {
    if (isHelpRequest(snapshot.applicationArguments)) {
      console.log(usage);
      return;
    }

    validateCommandArguments(snapshot.applicationArguments);

    const packageRoot = await packageRootFromModule();
    const route = await resolveRuntimeRoute();
    const required = requiredProfile(snapshot.applicationArguments);

    if (entry === "child") {
      await assertPhysicalEntry(entry, packageRoot);

      if (!required)
        throw new Error(
          "The Tooling child entry requires a command with a selected runtime profile",
        );

      if (route.profile !== required)
        throw new Error(`The Tooling child selected ${route.profile}; ${required} is required`);

      classifyRuntimeArguments(snapshot.execArgv);

      validateTransitionEnvironment(snapshot.environment);
      const config = await captureLocalConfig(snapshot.cwd);

      await revalidateLocalConfig(config);
      revalidateStartupSnapshot(snapshot);
      await invokeMain(route, snapshot.applicationArguments);
      return;
    }

    if (!required || route.profile === required) {
      await invokeMain(route, snapshot.applicationArguments);
      return;
    }

    try {
      await assertPhysicalEntry(entry, packageRoot);
    } catch (error) {
      throw transitionAdmissionError(error, required, snapshot.applicationArguments);
    }

    const owner = createSignalOwner();

    signalOwner = owner;
    let childStarted = false;

    try {
      const transfer = classifyRuntimeArguments(snapshot.execArgv);

      validateTransitionEnvironment(snapshot.environment);

      if (!owner.requested()) {
        const config = await captureLocalConfig(snapshot.cwd);

        if (!owner.requested()) {
          const childRoute = await resolveRuntimeRoute();

          if (!owner.requested()) {
            if (
              childRoute.profile !== route.profile ||
              normalizedPath(childRoute.packageRoot) !== normalizedPath(route.packageRoot)
            )
              throw new Error("The Tooling private runtime route changed before child launch");

            const childPath = await requirePackageFile(
              childRoute.packageRoot,
              "./dist/cli-child.js",
            );

            if (!owner.requested()) {
              revalidateStartupSnapshot(snapshot);
              await revalidateLocalConfig(config);

              if (!owner.requested()) {
                revalidateStartupSnapshot(snapshot);
                const interrupted = await runTransitionChild(
                  snapshot,
                  transfer,
                  childPath,
                  required,
                  owner,
                );

                if (interrupted) process.exitCode = interrupted === "SIGINT" ? 130 : 143;
                else childStarted = true;
              }
            }
          }
        }
      }

      const requestedSignal = owner.requested();

      if (requestedSignal && !childStarted)
        process.exitCode = requestedSignal === "SIGINT" ? 130 : 143;
    } catch (error) {
      throw transitionAdmissionError(error, required, snapshot.applicationArguments);
    }
  } catch (error) {
    failure = error;
    hasFailure = true;
  } finally {
    if (signalOwner) {
      const cleanupFailures = signalOwner.dispose();

      if (cleanupFailures.length) {
        failure = combineFailures(
          hasFailure ? [failure, ...cleanupFailures] : cleanupFailures,
          "Tooling startup cleanup failed",
        );
        hasFailure = true;
      }
    }
  }

  if (hasFailure) reportStartupFailure(failure);
}
