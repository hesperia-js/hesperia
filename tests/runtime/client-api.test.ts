import { afterEach, expect, test } from "bun:test";
import { createGraph, createMutation, createQuery, defineContract } from "aeolia";
import { Window } from "happy-dom";
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { withAeolia } from "../../packages/hesperia/src/aeolia/index.ts";
import { bindImported } from "../../packages/hesperia/src/data/api.ts";
import type { HesperiaContractApi } from "../../packages/hesperia/src/data/contract.ts";
import { client } from "../../packages/hesperia/src/client.ts";
import * as navigationApi from "../../packages/hesperia/src/navigation.ts";
import * as routingApi from "../../packages/hesperia/src/routing/index.ts";
import { element, defineComponent, mount } from "../../packages/hesperia/src/runtime/dom.ts";

const windows: Window[] = [];

afterEach(() => {
  for (const window of windows.splice(0)) window.close();
});

test("departure authoring stays on the navigation entry while route exports remain", () => {
  expect("navigation" in client).toBe(false);

  expect("beforeLeave" in routingApi).toBe(false);

  expect(typeof navigationApi.beforeLeave).toBe("function");

  expect("route" in routingApi).toBe(true);
});

function target(): Element {
  const window = new Window();

  windows.push(window);

  return window.document.body as unknown as Element;
}

test("a direct imported API is owner-bound when a compiled component reads it", async () => {
  const responses: Array<(value: { name: string }) => void> = [];
  const query = createQuery({
    name: "imported-api.user",
    key: (id: string) => id,
    fetch: (id: string) =>
      new Promise<{ name: string }>((resolve) => {
        responses.push(() => resolve({ name: id }));
      }),
  });
  const mutation = createMutation({
    name: "imported-api.save",
    run: async (name: string) => ({ saved: name }),
    affects: [],
  });
  const contract = defineContract({
    namespace: "imported-api",
    operations: { user: { get: query }, save: mutation },
  });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);
  let api!: HesperiaContractApi<typeof contract>;
  const App = defineComponent((owner) => {
    api = bindImported(owner, imported) as HesperiaContractApi<typeof contract>;
    return element(owner, "main");
  });

  const app = mount(target(), App, {});
  const view = api.user.get("ada");
  const ready = view.revalidate();

  for (const resolve of responses.splice(0)) resolve({ name: "Ada" });

  await ready;

  expect(view.value()).toStrictEqual({ name: "ada" });

  await expect(api.save().run("Ada")).resolves.toStrictEqual({ saved: "Ada" });

  app.dispose();

  expect(() => api.user.get("after-disposal")).toThrow("no longer active");

  expect(graph.api.user.get("ada")).toBeDefined();

  graph.dispose();
});

test("separate component roots receive isolated imported API projections over one graph", () => {
  const contract = defineContract({ namespace: "imported-api-isolation", operations: {} });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);
  const apis: unknown[] = [];
  const App = defineComponent((owner) => {
    apis.push(bindImported(owner, imported));

    return element(owner, "main");
  });

  const first = mount(target(), App, {});
  const second = mount(target(), App, {});

  expect(apis).toHaveLength(2);

  expect(apis[0]).not.toBe(apis[1]);

  first.dispose();

  second.dispose();

  expect(graph.api).toBeDefined();

  graph.dispose();
});

function isInside(parent: string, child: string): boolean {
  const relativePath = relative(resolve(parent), resolve(child));

  return (
    relativePath !== "" &&
    relativePath !== ".." &&
    !relativePath.startsWith(".." + sep) &&
    !isAbsolute(relativePath)
  );
}

function describeThrown(value: unknown): string {
  if (value instanceof Error) return value.name + ": " + value.message;
  if (value === undefined) return "undefined";
  if (typeof value === "object" && value !== null) return "object (original value retained)";

  return typeof value + ": " + String(value);
}

function errorWithCause(message: string, cause: unknown): Error {
  const error = new Error(message);

  Object.defineProperty(error, "cause", { value: cause });

  return error;
}

function isMissingPath(value: unknown): boolean {
  return typeof value === "object" && value !== null && "code" in value && value.code === "ENOENT";
}

interface ConsumerRecord {
  readonly profile?: unknown;
  readonly ok?: unknown;
  readonly cleanupComplete?: unknown;
  readonly hasPrimaryFailure?: unknown;
  readonly clientSha256?: unknown;
  readonly runtimeSha256?: unknown;
  readonly resolvedOwner?: unknown;
  readonly ownerSha256?: unknown;
  readonly sameOwnerConstructor?: unknown;
  readonly packageRoot?: unknown;
  readonly resolvedAeolia?: unknown;
  readonly nativePackageRoot?: unknown;
  readonly nativePackageManifestPath?: unknown;
  readonly nativePackageVersion?: unknown;
  readonly nativeManifestSha256?: unknown;
  readonly nativeProfile?: unknown;
  readonly nativeRouteTarget?: unknown;
  readonly nativeEntrySha256?: unknown;
  readonly sameNativeRegistry?: unknown;
  readonly activeInvalidUpdateType?: unknown;
  readonly activeInvalidUpdateMessage?: unknown;
  readonly readOnlyFaultIsPublic?: unknown;
  readonly readOnlyFaultKind?: unknown;
  readonly disposedStateUpdateKind?: unknown;
}

interface ProfileCapture {
  readonly exitCode: number | undefined;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly retired: boolean;
  readonly failures: readonly unknown[];
}

type BoundedResult<Value> =
  | { readonly done: true; readonly value: Value }
  | { readonly done: false };

async function settleWithin<Value>(
  promise: Promise<Value>,
  timeoutMs: number,
): Promise<BoundedResult<Value>> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<{ readonly done: false }>((resolveTimeout) => {
    timer = setTimeout(() => resolveTimeout({ done: false }), timeoutMs);
  });
  const completion = promise.then((value) => ({ done: true as const, value }));

  try {
    return await Promise.race([completion, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface OutputCapture {
  text: string;
  eof: boolean;
  failed: boolean;
  failureValue: unknown;
}

async function drainOutput(
  stream: ReadableStream<Uint8Array>,
  capture: OutputCapture,
): Promise<void> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const decoder = new TextDecoder();

  try {
    reader = stream.getReader();

    while (true) {
      const result = await reader.read();

      if (result.done) {
        capture.text += decoder.decode();
        capture.eof = true;

        return;
      }

      if (result.value !== undefined)
        capture.text += decoder.decode(result.value, { stream: true });
    }
  } catch (value) {
    capture.failed = true;
    capture.failureValue = value;

    throw value;
  } finally {
    reader?.releaseLock();
  }
}

async function captureProfileChild(
  repositoryRoot: string,
  consumerPath: string,
  profile: "default/off" | "development",
): Promise<ProfileCapture> {
  const profileArguments = profile === "development" ? ["--conditions=development"] : [];
  const child = Bun.spawn(
    [process.execPath, "--no-env-file", "--no-install", ...profileArguments, consumerPath, profile],
    {
      cwd: repositoryRoot,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const stdoutCapture: OutputCapture = {
    text: "",
    eof: false,
    failed: false,
    failureValue: undefined,
  };
  const stderrCapture: OutputCapture = {
    text: "",
    eof: false,
    failed: false,
    failureValue: undefined,
  };
  const stdout = Promise.resolve().then(() => drainOutput(child.stdout, stdoutCapture));
  const stderr = Promise.resolve().then(() => drainOutput(child.stderr, stderrCapture));
  const completion = Promise.allSettled([child.exited, stdout, stderr] as const);

  type Completion = Awaited<typeof completion>;
  type CaptureEvent =
    | { readonly kind: "complete"; readonly value: Completion }
    | {
        readonly kind: "stream-error";
        readonly channel: "stdout" | "stderr";
        readonly value: unknown;
      }
    | { readonly kind: "exit-error"; readonly value: unknown };
  const neverSettles = <Value>(): Promise<Value> => new Promise(() => {});
  const stdoutError = stdout.then(
    () => neverSettles<CaptureEvent>(),
    (value) => ({ kind: "stream-error" as const, channel: "stdout" as const, value }),
  );
  const stderrError = stderr.then(
    () => neverSettles<CaptureEvent>(),
    (value) => ({ kind: "stream-error" as const, channel: "stderr" as const, value }),
  );
  const exitError = child.exited.then(
    () => neverSettles<CaptureEvent>(),
    (value) => ({ kind: "exit-error" as const, value }),
  );
  const firstEvent = Promise.race([
    completion.then((value) => ({ kind: "complete" as const, value })),
    stdoutError,
    stderrError,
    exitError,
  ]);
  const first = await settleWithin(firstEvent, 10_000);
  let timedOut = false;
  const failures: unknown[] = [];
  let completionResults: Completion | undefined;
  let terminationIssued = false;

  const killOwnedChild = (reason: unknown): void => {
    terminationIssued = true;

    try {
      child.kill("SIGKILL");
    } catch (value) {
      failures.push({ kind: "child-kill-failure", reason, value });
    }
  };

  if (!first.done) {
    timedOut = true;
    const deadlineFailure = new Error("Child run deadline expired");

    failures.push({ kind: "child-run-timeout", value: deadlineFailure });
    killOwnedChild(deadlineFailure);

    const reap = await settleWithin(completion, 5_000);

    if (reap.done) completionResults = reap.value;
  } else if (first.value.kind === "complete") {
    completionResults = first.value.value;
  } else {
    const postSpawnFailure = {
      kind: "post-spawn-capture-failure",
      source: first.value.kind === "stream-error" ? first.value.channel : "child-exit",
      value: first.value.value,
    };

    failures.push(postSpawnFailure);
    killOwnedChild(postSpawnFailure);

    const reap = await settleWithin(completion, 5_000);

    if (reap.done) completionResults = reap.value;
  }

  if (!completionResults) {
    failures.push({
      kind: "child-reap-timeout",
      value: new Error(
        "Child exit and both stdout/stderr EOFs were not observed within the reap bound",
      ),
    });

    return {
      exitCode: undefined,
      stdout: stdoutCapture.text,
      stderr: stderrCapture.text,
      timedOut,
      retired: false,
      failures,
    };
  }

  const [exitResult, stdoutResult, stderrResult] = completionResults;

  if (exitResult.status === "rejected") {
    failures.push({ kind: "child-exit-rejection", value: exitResult.reason });
  }

  if (stdoutResult.status === "rejected" || stdoutCapture.failed) {
    failures.push({
      kind: "child-stdout-read-failure",
      value: stdoutResult.status === "rejected" ? stdoutResult.reason : stdoutCapture.failureValue,
    });
  }

  if (stderrResult.status === "rejected" || stderrCapture.failed) {
    failures.push({
      kind: "child-stderr-read-failure",
      value: stderrResult.status === "rejected" ? stderrResult.reason : stderrCapture.failureValue,
    });
  }

  if (
    !terminationIssued &&
    (exitResult.status === "rejected" ||
      stdoutResult.status === "rejected" ||
      stderrResult.status === "rejected" ||
      stdoutCapture.failed ||
      stderrCapture.failed)
  ) {
    killOwnedChild(new Error("A post-spawn exit or stream read failed"));
  }

  const retired =
    exitResult.status === "fulfilled" &&
    stdoutResult.status === "fulfilled" &&
    stderrResult.status === "fulfilled" &&
    stdoutCapture.eof &&
    stderrCapture.eof &&
    !stdoutCapture.failed &&
    !stderrCapture.failed;

  return {
    exitCode: exitResult.status === "fulfilled" ? exitResult.value : undefined,
    stdout: stdoutCapture.text,
    stderr: stderrCapture.text,
    timedOut,
    retired,
    failures,
  };
}

function parseConsumerRecord(stdout: string): ConsumerRecord | undefined {
  const text = stdout.trim();

  if (text.length === 0) return undefined;

  try {
    const value: unknown = JSON.parse(text);

    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;

    return value as ConsumerRecord;
  } catch {
    return undefined;
  }
}

function describeProfileCapture(profile: string, capture: ProfileCapture): string {
  return [
    "profile " + profile,
    "exit=" + (capture.exitCode === undefined ? "unobserved" : String(capture.exitCode)),
    "timedOut=" + String(capture.timedOut),
    "retired=" + String(capture.retired),
    "errors=" + capture.failures.map(describeThrown).join(" | "),
    "stdout=" + capture.stdout,
    "stderr=" + capture.stderr,
  ].join("\n");
}

test("emitted public Client profiles bind diagnostics to a mounted Owner", async () => {
  const failures: string[] = [];
  const cleanupFailures: unknown[] = [];
  const parentFailures: unknown[] = [];
  let hasPrimaryFailure = false;
  let primaryFailure: unknown;
  let mayRemoveRunRoot = true;
  let realRunRoot: string | undefined;
  let realOutputRoot: string | undefined;

  try {
    const repositoryRoot = await realpath(resolve(import.meta.dir, "../.."));
    const hiddenRoot = resolve(repositoryRoot, ".hesperia");

    if (!isInside(repositoryRoot, hiddenRoot)) {
      throw new Error("The generated consumer root escaped the bound repository");
    }

    let hiddenRootInfo: Awaited<ReturnType<typeof lstat>> | undefined;

    try {
      hiddenRootInfo = await lstat(hiddenRoot);
    } catch (error) {
      if (!isMissingPath(error)) throw error;
    }

    if (hiddenRootInfo?.isSymbolicLink()) {
      throw new Error("The generated consumer root must not be a .hesperia symlink");
    }

    if (!hiddenRootInfo) await mkdir(hiddenRoot);

    hiddenRootInfo = await lstat(hiddenRoot);

    if (!hiddenRootInfo.isDirectory() || hiddenRootInfo.isSymbolicLink()) {
      throw new Error("The generated consumer root is not a physical .hesperia directory");
    }

    const realHiddenRoot = await realpath(hiddenRoot);

    if (!isInside(repositoryRoot, realHiddenRoot)) {
      throw new Error("The physical .hesperia directory escaped the bound repository");
    }

    const outputRoot = resolve(realHiddenRoot, "emitted-client-proof-r1");

    if (!isInside(realHiddenRoot, outputRoot)) {
      throw new Error("The profile output directory escaped .hesperia");
    }

    let outputRootInfo: Awaited<ReturnType<typeof lstat>> | undefined;

    try {
      outputRootInfo = await lstat(outputRoot);
    } catch (error) {
      if (!isMissingPath(error)) throw error;
    }

    if (outputRootInfo?.isSymbolicLink()) {
      throw new Error("The profile output directory must not be a symlink");
    }

    if (!outputRootInfo) await mkdir(outputRoot);

    outputRootInfo = await lstat(outputRoot);

    if (!outputRootInfo.isDirectory() || outputRootInfo.isSymbolicLink()) {
      throw new Error("The profile output path is not a physical directory");
    }

    realOutputRoot = await realpath(outputRoot);

    if (!isInside(realHiddenRoot, realOutputRoot)) {
      throw new Error("The physical profile output directory escaped .hesperia");
    }

    const runRoot = await mkdtemp(join(realOutputRoot, "run-"));

    realRunRoot = await realpath(runRoot);

    if (!isInside(realOutputRoot, realRunRoot)) {
      throw new Error("The generated consumer run directory escaped its owned root");
    }

    const consumerPath = resolve(realRunRoot, "consumer.mjs");

    if (!isInside(realRunRoot, consumerPath)) {
      throw new Error("The generated consumer file escaped its run directory");
    }

    const consumerSource = [
      "const profile = process.argv[2];",
      'const development = profile === "development";',
      "let hasPrimaryFailure = false;",
      "let primaryFailure;",
      "const cleanupFailures = [];",
      "const ownerErrors = [];",
      "const observations = [];",
      "let updateCalls = 0;",
      'let activeInvalidUpdateType = "";',
      'let activeInvalidUpdateMessage = "";',
      "let readOnlyFaultIsPublic = false;",
      'let readOnlyFaultKind = "";',
      'let disposedStateUpdateKind = "";',
      "let sameNativeRegistry = false;",
      "let derivedInvocations = 0;",
      "let cleanupCount = 0;",
      "let releaseCount = 0;",
      "const releaseOrder = [];",
      "const releaseCleanupCounts = [];",
      "const commitObservations = [];",
      "let immediateCommitCount = 0;",
      "const cleanupOrder = [];",
      "let releaseCleanupPromise;",
      "let signalCleanupStart;",
      "let cleanupGateReleased = false;",
      "const cleanupStarted = new Promise((resolve) => {",
      "  signalCleanupStart = resolve;",
      "});",
      "const pendingCleanup = new Promise((resolve) => {",
      "  releaseCleanupPromise = resolve;",
      "});",
      "function releasePendingCleanup() {",
      "  if (cleanupGateReleased) return;",
      "  cleanupGateReleased = true;",
      "  releaseCleanupPromise();",
      "}",
      "let childWindow;",
      "let windowClosed = true;",
      "let mountAttempted = false;",
      "let app;",
      "let disposeAttempted = false;",
      "let appDisposed = true;",
      "let appRetirementSettled = false;",
      "let boundClient;",
      "let boundOwner;",
      "let state;",
      "let derived;",
      "let finalStateValue;",
      "let finalDerivedValue;",
      "let sameClientConstructor = false;",
      "let sameOwnerConstructor = false;",
      'let resolvedAeolia = "";',
      'let nativePackageRoot = "";',
      'let nativePackageManifestPath = "";',
      'let nativePackageVersion = "";',
      'let nativeManifestSha256 = "";',
      'let nativeProfile = "";',
      'let nativeRouteTarget = "";',
      'let nativeEntrySha256 = "";',
      'let packageRoot = "";',
      'let resolvedClient = "";',
      'let resolvedRuntime = "";',
      'let resolvedOwner = "";',
      'let clientSha256 = "";',
      'let runtimeSha256 = "";',
      'let ownerSha256 = "";',
      "function verify(condition, message) {",
      "  if (!condition) throw new Error(message);",
      "}",
      "function describeThrown(value) {",
      '  if (value !== null && typeof value === "object" && "threw" in value) {',
      "    return {",
      '      type: "captured",',
      "      threw: value.threw,",
      '      hasValue: "value" in value,',
      '      value: "value" in value ? describeThrown(value.value) : undefined,',
      "    };",
      "  }",
      "  if (value instanceof Error) {",
      '    const summary = { type: "Error", name: value.name, message: value.message };',
      '    if (typeof value === "object" && value !== null && "kind" in value) summary.kind = value.kind;',
      '    if (Object.prototype.hasOwnProperty.call(value, "cause")) summary.cause = describeThrown(value.cause);',
      "    return summary;",
      "  }",
      '  if (value === undefined) return { type: "undefined", message: "undefined" };',
      "  return { type: typeof value, message: String(value) };",
      "}",
      "function verificationError(message, cause) {",
      "  const error = new Error(message);",
      "  error.cause = cause;",
      "  return error;",
      "}",
      "function verifyCaptured(condition, message, captured) {",
      "  if (!condition) throw verificationError(message, captured);",
      "}",
      "function captureThrown(action) {",
      "  try {",
      "    action();",
      "    return { threw: false };",
      "  } catch (value) {",
      "    return { threw: true, value };",
      "  }",
      "}",
      "async function disposeApplication() {",
      "  if (!app || disposeAttempted) return;",
      "  disposeAttempted = true;",
      "  appDisposed = false;",
      "  let retirement;",
      "  let retirementSettlement;",
      "  let hasRetirementPromise = false;",
      "  let hasPrimaryFailure = false;",
      "  let primaryFailure;",
      "  try {",
      "    retirement = app.dispose();",
      '    if (!retirement || typeof retirement.then !== "function") {',
      '      throw new Error("Mounted application did not return its disposal Promise");',
      "    }",
      "    hasRetirementPromise = true;",
      "    retirementSettlement = retirement.then(",
      "      () => {",
      "        appRetirementSettled = true;",
      '        return { kind: "fulfilled" };',
      "      },",
      "      (value) => {",
      "        appRetirementSettled = true;",
      '        return { kind: "rejected", value };',
      "      },",
      "    );",
      "    let cleanupStartedObserved = false;",
      "    const cleanupStartObservation = cleanupStarted.then(() => {",
      "      cleanupStartedObserved = true;",
      '      return { kind: "started" };',
      "    });",
      '    const retirementObservation = retirementSettlement.then((outcome) => ({ kind: "retirement", outcome }));',
      "    const first = await Promise.race([cleanupStartObservation, retirementObservation]);",
      '    if (first.kind === "retirement") {',
      '      if (first.outcome.kind === "rejected") throw first.outcome.value;',
      '      throw new Error("Owner retirement settled before the pending cleanup Promise was released");',
      "    }",
      "    if (!cleanupStartedObserved || appRetirementSettled) {",
      '      throw new Error("Owner retirement did not remain pending while the cleanup Promise was held");',
      "    }",
      "  } catch (value) {",
      "    hasPrimaryFailure = true;",
      "    primaryFailure = value;",
      '    console.error("original disposal primary failure value:");',
      "    console.error(value);",
      "  } finally {",
      "    releasePendingCleanup();",
      "  }",
      "  if (hasRetirementPromise) {",
      "    try {",
      "      await retirement;",
      "      appRetirementSettled = true;",
      "      appDisposed = true;",
      "    } catch (value) {",
      "      cleanupFailures.push(value);",
      '      console.error("original Owner retirement failure value:");',
      "      console.error(value);",
      "      appRetirementSettled = true;",
      "      appDisposed = false;",
      "      if (!hasPrimaryFailure) {",
      "        hasPrimaryFailure = true;",
      "        primaryFailure = value;",
      "      }",
      "    }",
      "  }",
      "  if (hasPrimaryFailure) throw primaryFailure;",
      "}",
      "try {",
      '  verify(profile === "default/off" || profile === "development", "Unknown expected profile argument");',
      '  const clientUrl = import.meta.resolve("hesperia/client");',
      '  const runtimeUrl = import.meta.resolve("hesperia/runtime");',
      '  const ownerUrl = new URL("./owner.js", runtimeUrl);',
      '  const aeoliaUrl = import.meta.resolve("aeolia");',
      '  const fs = await import("node:fs/promises");',
      '  const path = await import("node:path");',
      '  const url = await import("node:url");',
      '  const crypto = await import("node:crypto");',
      '  const aeoliaModule = await import("aeolia");',
      "  const clientPath = await fs.realpath(url.fileURLToPath(clientUrl));",
      "  const runtimePath = await fs.realpath(url.fileURLToPath(runtimeUrl));",
      "  const ownerPath = await fs.realpath(url.fileURLToPath(ownerUrl));",
      '  const normalizedClientPath = clientPath.replaceAll("\\\\", "/");',
      '  const normalizedRuntimePath = runtimePath.replaceAll("\\\\", "/");',
      '  const normalizedOwnerPath = ownerPath.replaceAll("\\\\", "/");',
      '  const clientSuffix = development ? "/dist/development/client.js" : "/dist/client.js";',
      '  const runtimeSuffix = development ? "/dist/development/runtime/index.js" : "/dist/runtime/index.js";',
      '  const ownerSuffix = development ? "/dist/development/runtime/owner.js" : "/dist/runtime/owner.js";',
      '  verify(normalizedClientPath.endsWith(clientSuffix), "hesperia/client resolved the wrong profile target: " + clientPath);',
      '  verify(normalizedRuntimePath.endsWith(runtimeSuffix), "hesperia/runtime resolved the wrong profile target: " + runtimePath);',
      '  verify(normalizedOwnerPath.endsWith(ownerSuffix), "The runtime Owner leaf resolved the wrong profile target: " + ownerPath);',
      "  packageRoot = development",
      '    ? path.resolve(clientPath, "..", "..", "..")',
      '    : path.resolve(clientPath, "..", "..");',
      '  const boundPackageRoot = await fs.realpath(path.resolve(process.cwd(), "packages", "hesperia"));',
      '  verify(packageRoot === boundPackageRoot, "The public profile did not resolve to the bound workspace package");',
      '  const expectedClientPath = path.resolve(packageRoot, "dist", ...(development ? ["development"] : []), "client.js");',
      '  const expectedRuntimePath = path.resolve(packageRoot, "dist", ...(development ? ["development"] : []), "runtime", "index.js");',
      '  const expectedOwnerPath = path.resolve(packageRoot, "dist", ...(development ? ["development"] : []), "runtime", "owner.js");',
      '  verify(clientPath === expectedClientPath, "The client target is not the expected bound public route");',
      '  verify(runtimePath === expectedRuntimePath, "The runtime target is not the expected bound public route");',
      '  verify(ownerPath === expectedOwnerPath, "The Owner leaf is not the expected leaf of the admitted public runtime directory");',
      "  const aeoliaEntry = await fs.realpath(url.fileURLToPath(aeoliaUrl));",
      "  let packageCursor = path.dirname(aeoliaEntry);",
      "  let aeoliaManifest;",
      "  let aeoliaManifestBytes;",
      "  while (!aeoliaManifest) {",
      '    const manifestPath = path.join(packageCursor, "package.json");',
      "    try {",
      "      const candidateBytes = await fs.readFile(manifestPath);",
      '      const candidateManifest = JSON.parse(candidateBytes.toString("utf8"));',
      '      if (candidateManifest.name === "aeolia") {',
      "        nativePackageRoot = await fs.realpath(packageCursor);",
      "        nativePackageManifestPath = await fs.realpath(manifestPath);",
      "        aeoliaManifest = candidateManifest;",
      "        aeoliaManifestBytes = candidateBytes;",
      "      }",
      "    } catch (error) {",
      '      if (error === null || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw error;',
      "    }",
      "    if (!aeoliaManifest) {",
      "      const parent = path.dirname(packageCursor);",
      '      verify(parent !== packageCursor, "The resolved public Aeolia entry has no containing aeolia package manifest");',
      "      packageCursor = parent;",
      "    }",
      "  }",
      "  nativePackageVersion = aeoliaManifest.version;",
      '  verify(typeof nativePackageVersion === "string" && nativePackageVersion.length > 0, "The resolved public Aeolia package manifest has no version");',
      '  nativeManifestSha256 = crypto.createHash("sha256").update(aeoliaManifestBytes).digest("hex").toUpperCase();',
      '  const realNodeModules = await fs.realpath(path.resolve(process.cwd(), "node_modules"));',
      "  const packageRelativePath = path.relative(realNodeModules, nativePackageRoot);",
      '  verify(packageRelativePath !== "" && packageRelativePath !== ".." && !packageRelativePath.startsWith(".." + path.sep) && !path.isAbsolute(packageRelativePath), "The public Aeolia import did not resolve to a physical installed package");',
      '  const rootExport = aeoliaManifest.exports?.["."];',
      "  const offRoute = rootExport?.import;",
      "  const developmentRoute = rootExport?.development;",
      '  const sharedEntry = nativePackageVersion === "1.0.0-alpha.2";',
      '  const workspaceSdk = await fs.realpath(path.resolve(realNodeModules, "aeolia"));',
      '  verify(nativePackageRoot === workspaceSdk, "The profile must use the workspace Aeolia package");',
      "  if (sharedEntry) {",
      '    verify(offRoute === "./dist/index.js" && rootExport.default === offRoute && !Object.hasOwn(rootExport, "development"), "The reviewed Aeolia package must use one public import for both profiles");',
      "  } else {",
      '    verify(typeof offRoute === "string" && typeof developmentRoute === "string" && offRoute !== developmentRoute, "The installed Aeolia root export does not expose distinct import and development import targets");',
      "  }",
      '  nativeProfile = development ? "development" : "default/off";',
      "  nativeRouteTarget = development && !sharedEntry ? developmentRoute : offRoute;",
      "  const manifestSelectedEntry = await fs.realpath(path.resolve(nativePackageRoot, nativeRouteTarget));",
      "  const routeRelativePath = path.relative(nativePackageRoot, manifestSelectedEntry);",
      '  verify(routeRelativePath !== "" && routeRelativePath !== ".." && !routeRelativePath.startsWith(".." + path.sep) && !path.isAbsolute(routeRelativePath), "The selected Aeolia root export target escapes its installed package");',
      '  verify(aeoliaEntry === manifestSelectedEntry, "The public Aeolia import did not resolve to its selected manifest route");',
      "  resolvedAeolia = aeoliaEntry;",
      "  const nativeEntryBytes = await fs.readFile(aeoliaEntry);",
      '  nativeEntrySha256 = crypto.createHash("sha256").update(nativeEntryBytes).digest("hex").toUpperCase();',
      "  resolvedClient = clientPath;",
      "  resolvedRuntime = runtimePath;",
      "  resolvedOwner = ownerPath;",
      "  const clientBytes = await fs.readFile(clientPath);",
      "  const runtimeBytes = await fs.readFile(runtimePath);",
      "  const ownerBytes = await fs.readFile(ownerPath);",
      '  const clientSource = clientBytes.toString("utf8");',
      '  const ownerSource = ownerBytes.toString("utf8");',
      '  clientSha256 = crypto.createHash("sha256").update(clientBytes).digest("hex").toUpperCase();',
      '  runtimeSha256 = crypto.createHash("sha256").update(runtimeBytes).digest("hex").toUpperCase();',
      '  ownerSha256 = crypto.createHash("sha256").update(ownerBytes).digest("hex").toUpperCase();',
      '  verify(!clientSource.includes("__HESPERIA_DEV__"), "The selected client output retained the reserved profile marker");',
      "  if (!development) {",
      '    for (const diagnostic of ["HES-DEV-CLIENT-DERIVED", "HES-DEV-CLIENT-EFFECT"]) {',
      '      verify(!clientSource.includes(diagnostic), "The selected off client output retained " + diagnostic);',
      "    }",
      '    verify(!ownerSource.includes("HES-DEV-OWNER-CLEANUP"), "The selected off Owner output retained the development cleanup diagnostic");',
      '    verify(!ownerSource.includes("HES-DEV-OWNER-RELEASE"), "The selected off Owner output retained the release diagnostic");',
      '    verify(!ownerSource.includes("HES-DEV-OWNER-COMMIT"), "The selected off Owner output retained the commit diagnostic");',
      '    verify(!ownerSource.includes("typeof release !== \\"function\\""), "The selected off Owner output retained the release callability predicate");',
      '    verify(!ownerSource.includes("typeof run !== \\"function\\""), "The selected off Owner output retained the commit callability predicate");',
      '    verify(!ownerSource.includes("__HESPERIA_DEV__"), "The selected off Owner output retained the reserved profile marker");',
      '    verify(!ownerSource.includes("typeof cleanup !== \\"function\\""), "The selected off Owner output retained the cleanup callability predicate");',
      "  }",
      '  const clientModule = await import("hesperia/client");',
      '  const runtimeModule = await import("hesperia/runtime");',
      "  const ownerModule = await import(ownerUrl.href);",
      '  verify(typeof clientModule.createClient === "function", "hesperia/client did not export createClient");',
      "  sameClientConstructor = clientModule.createClient === runtimeModule.createClient;",
      '  verify(typeof runtimeModule.Owner === "function", "hesperia/runtime did not export Owner");',
      "  sameOwnerConstructor = runtimeModule.Owner === ownerModule.Owner;",
      '  verify(sameOwnerConstructor, "hesperia/runtime and its admitted Owner leaf did not share Owner identity");',
      '  verify(sameClientConstructor, "The public client/runtime entries did not share createClient identity");',
      '  verify(typeof runtimeModule.RenderFault === "function", "hesperia/runtime did not export RenderFault");',
      '  const { Window } = await import("happy-dom");',
      "  childWindow = new Window();",
      "  windowClosed = false;",
      "  const App = runtimeModule.defineComponent((owner) => {",
      "    boundClient = runtimeModule.createClient(owner);",
      "    boundOwner = owner;",
      '    verify(boundOwner instanceof runtimeModule.Owner, "The component factory did not receive the public Runtime Owner");',
      "    if (development) {",
      "      const releaseFailure = captureThrown(() => boundOwner.onRelease(0));",
      '      verifyCaptured(releaseFailure.threw, "The building Owner release guard did not throw at registration", releaseFailure);',
      "      verifyCaptured(",
      "        releaseFailure.value instanceof TypeError &&",
      '          releaseFailure.value.message === "HES-DEV-OWNER-RELEASE: onRelease() expects release to be a function",',
      '        "The building Owner release guard returned the wrong TypeError",',
      "        releaseFailure,",
      "      );",
      "      const commitFailure = captureThrown(() => boundOwner.onCommit(0));",
      '      verifyCaptured(commitFailure.threw, "The building Owner commit guard did not throw at registration", commitFailure);',
      "      verifyCaptured(",
      "        commitFailure.value instanceof TypeError &&",
      '          commitFailure.value.message === "HES-DEV-OWNER-COMMIT: onCommit() expects run to be a function",',
      '        "The building Owner commit guard returned the wrong TypeError",',
      "        commitFailure,",
      "      );",
      "    }",
      "    boundOwner.onCommit(() => {",
      '      commitObservations.push("queued-first");',
      "    });",
      "    boundOwner.onCommit(() => {",
      '      commitObservations.push("queued-second");',
      "    });",
      '    verify(commitObservations.length === 0, "Queued Owner commits ran during registration");',
      "    state = boundClient.state(1);",
      "    derived = boundClient.derived(() => {",
      "      derivedInvocations += 1;",
      "      return state() * 2;",
      "    });",
      '    verify(derivedInvocations === 0, "derived compute ran during derived registration");',
      "    boundClient.effect(() => {",
      "      observations.push(derived());",
      "    });",
      '    verify(observations.length === 0, "effect ran before mount installation");',
      "    boundClient.cleanup(() => {",
      "      cleanupCount += 1;",
      '      cleanupOrder.push("first");',
      "      return 0;",
      "    });",
      "    boundClient.cleanup(() => {",
      "      cleanupCount += 1;",
      '      cleanupOrder.push("second");',
      "      signalCleanupStart();",
      "      return pendingCleanup;",
      "    });",
      "    boundOwner.onRelease(() => {",
      "      releaseCount += 1;",
      '      releaseOrder.push("first");',
      "      releaseCleanupCounts.push(cleanupCount);",
      "    });",
      "    boundOwner.onRelease(() => {",
      "      releaseCount += 1;",
      '      releaseOrder.push("second");',
      "      releaseCleanupCounts.push(cleanupCount);",
      "    });",
      "    verify(",
      "      releaseCount === 0 && releaseOrder.length === 0 && releaseCleanupCounts.length === 0,",
      '      "Owner release callbacks ran during registration",',
      "    );",
      '    return runtimeModule.element(owner, "main");',
      "  });",
      "  appDisposed = false;",
      "  mountAttempted = true;",
      "  app = runtimeModule.mount(childWindow.document.body, App, {}, { onError: (error) => ownerErrors.push(error) });",
      "  await app.settled();",
      '  verifyCaptured(ownerErrors.length === 0, "The mounted component reported an initial unhandled Owner fault", ownerErrors);',
      "  verify(",
      "    commitObservations.length === 2 &&",
      '      commitObservations[0] === "queued-first" &&',
      '      commitObservations[1] === "queued-second",',
      '    "Queued Owner commits did not run in registration order after mount",',
      "  );",
      "  verify(",
      "    releaseCount === 0 && releaseOrder.length === 0 && releaseCleanupCounts.length === 0,",
      '    "Owner release callbacks ran before disposal",',
      "  );",
      "  boundOwner.onCommit(() => {",
      "    immediateCommitCount += 1;",
      '    commitObservations.push("immediate");',
      "  });",
      "  verify(",
      "    immediateCommitCount === 1 &&",
      "      commitObservations.length === 3 &&",
      '      commitObservations[2] === "immediate",',
      '    "Mounted Owner.onCommit did not run synchronously exactly once",',
      "  );",
      '  verify(state() === 1, "The mounted Client state did not retain its initial value");',
      '  verify(derived() === 2, "The mounted Client derived value was not 2");',
      '  verify(observations.length === 1 && observations[0] === 2, "The initial effect did not observe derived value 2");',
      "  sameNativeRegistry = aeoliaModule.Signal.isState(state.source);",
      '  verify(sameNativeRegistry, "The mounted Hesperia Client state was not recognized by the installed public Aeolia registry");',
      "  state.update((current) => {",
      "    updateCalls += 1;",
      "    return current + 1;",
      "  });",
      "  await app.settled();",
      '  verifyCaptured(ownerErrors.length === 0, "The mounted component reported an unhandled Owner fault after update", ownerErrors);',
      "  finalStateValue = state();",
      "  finalDerivedValue = derived();",
      '  verify(updateCalls === 1, "The valid State.update callback did not run once");',
      '  verify(finalStateValue === 2, "The mounted Client state did not update to 2");',
      '  verify(finalDerivedValue === 4, "The mounted Client derived value was not 4 after update");',
      '  verify(observations.length === 2 && observations[0] === 2 && observations[1] === 4, "The effect did not observe the settled values [2, 4]");',
      '  const stateUpdateDiagnostic = "AEOLIA-DEV-STATE-UPDATE: update() expects next to be a function";',
      "  const invalidUpdateFailure = captureThrown(() => state.update(undefined));",
      '  activeInvalidUpdateType = invalidUpdateFailure.value instanceof Error ? invalidUpdateFailure.value.name : "";',
      '  activeInvalidUpdateMessage = invalidUpdateFailure.value instanceof Error ? invalidUpdateFailure.value.message : "";',
      "  if (sharedEntry) {",
      "    const reference = aeoliaModule.signal(2);",
      "    const direct = captureThrown(() => reference.update(undefined));",
      '    verifyCaptured(direct.threw && direct.value instanceof TypeError && reference.get() === 2, "The public SDK must reject an invalid update without writing", direct);',
      '    verifyCaptured(invalidUpdateFailure.threw && invalidUpdateFailure.value instanceof TypeError && activeInvalidUpdateMessage === direct.value.message, "The mounted state must preserve the public SDK error", invalidUpdateFailure);',
      "  } else if (development) {",
      '    verifyCaptured(invalidUpdateFailure.threw && invalidUpdateFailure.value instanceof TypeError && activeInvalidUpdateMessage === stateUpdateDiagnostic, "Development State.update did not emit the selected public Native TypeError", invalidUpdateFailure);',
      "  } else {",
      '    verifyCaptured(invalidUpdateFailure.threw && invalidUpdateFailure.value instanceof TypeError && !activeInvalidUpdateMessage.startsWith("AEOLIA-DEV-STATE-UPDATE:"), "Off-profile State.update did not retain an ordinary TypeError", invalidUpdateFailure);',
      "  }",
      '  verify(state() === 2 && derived() === 4, "A rejected malformed updater changed the state or derived value");',
      '  verify(observations.length === 2 && observations[0] === 2 && observations[1] === 4, "A rejected malformed updater changed effect observations");',
      '  verify(updateCalls === 1, "A rejected malformed updater changed the valid callback count");',
      "  const readOnlyFailure = captureThrown(() => aeoliaModule.withoutWrites(() => state.update(undefined)));",
      "  readOnlyFaultIsPublic = readOnlyFailure.value instanceof aeoliaModule.Fault;",
      '  readOnlyFaultKind = readOnlyFailure.value !== null && typeof readOnlyFailure.value === "object" && "kind" in readOnlyFailure.value ? String(readOnlyFailure.value.kind) : "";',
      '  verifyCaptured(readOnlyFailure.threw && readOnlyFaultIsPublic && readOnlyFaultKind === "write-forbidden", "The public withoutWrites scope did not retain Native write-forbidden Fault precedence", readOnlyFailure);',
      '  verify(state() === 2 && derived() === 4, "The read-only malformed updater changed the state or derived value");',
      '  verify(observations.length === 2 && observations[0] === 2 && observations[1] === 4, "The read-only malformed updater changed effect observations");',
      '  verify(updateCalls === 1, "The read-only malformed updater changed the valid callback count");',
      "  if (development) {",
      "    const derivedFailure = captureThrown(() => {",
      "      boundClient.derived(0);",
      "    });",
      '    verifyCaptured(derivedFailure.threw, "The development derived guard did not throw for an invalid callback", derivedFailure);',
      "    verifyCaptured(",
      "      derivedFailure.value instanceof TypeError &&",
      '        derivedFailure.value.message === "HES-DEV-CLIENT-DERIVED: derived() expects compute to be a function",',
      '      "The development derived guard returned the wrong TypeError",',
      "      derivedFailure,",
      "    );",
      "    const effectFailure = captureThrown(() => {",
      "      boundClient.effect(0);",
      "    });",
      '    verifyCaptured(effectFailure.threw, "The development effect guard did not throw for an invalid callback", effectFailure);',
      "    verifyCaptured(",
      "      effectFailure.value instanceof TypeError &&",
      '        effectFailure.value.message === "HES-DEV-CLIENT-EFFECT: effect() expects run to be a function",',
      '      "The development effect guard returned the wrong TypeError",',
      "      effectFailure,",
      "    );",
      "    const cleanupFailure = captureThrown(() => boundClient.cleanup(0));",
      '    verifyCaptured(cleanupFailure.threw, "The active development cleanup guard did not throw at registration", cleanupFailure);',
      "    verifyCaptured(",
      "      cleanupFailure.value instanceof TypeError &&",
      '        cleanupFailure.value.message === "HES-DEV-OWNER-CLEANUP: onCleanup() expects cleanup to be a function",',
      '      "The active development cleanup guard returned the wrong TypeError",',
      "      cleanupFailure,",
      "    );",
      "    const mountedCommitFailure = captureThrown(() => boundOwner.onCommit(0));",
      '    verifyCaptured(mountedCommitFailure.threw, "The mounted Owner commit guard did not throw before immediate invocation", mountedCommitFailure);',
      "    verifyCaptured(",
      "      mountedCommitFailure.value instanceof TypeError &&",
      '        mountedCommitFailure.value.message === "HES-DEV-OWNER-COMMIT: onCommit() expects run to be a function",',
      '      "The mounted Owner commit guard returned the wrong TypeError",',
      "      mountedCommitFailure,",
      "    );",
      "    verify(",
      '      immediateCommitCount === 1 && commitObservations.length === 3 && commitObservations[2] === "immediate",',
      '      "Invalid mounted commit altered the valid immediate callback observation",',
      "    );",
      "  }",
      "  await disposeApplication();",
      '  verifyCaptured(ownerErrors.length === 0, "The mounted component reported an unhandled Owner fault during disposal", ownerErrors);',
      "  verify(",
      "    cleanupCount === 2 &&",
      "      cleanupOrder.length === 2 &&",
      '      cleanupOrder[0] === "second" &&',
      '      cleanupOrder[1] === "first",',
      '    "Valid cleanup callbacks did not run exactly once in reverse registration order on disposal",',
      "  );",
      "  verify(",
      "    releaseCount === 2 &&",
      "      releaseOrder.length === 2 &&",
      '      releaseOrder[0] === "second" &&',
      '      releaseOrder[1] === "first" &&',
      "      releaseCleanupCounts.length === 2 &&",
      "      releaseCleanupCounts[0] === 2 &&",
      "      releaseCleanupCounts[1] === 2,",
      '    "Valid Owner releases did not run exactly once in reverse order after cleanup callbacks",',
      "  );",
      "  for (const [name, invoke] of [",
      '    ["derived", () => boundClient.derived(0)],',
      '    ["effect", () => boundClient.effect(0)],',
      '    ["cleanup", () => boundClient.cleanup(0)],',
      '    ["release", () => boundOwner.onRelease(0)],',
      '    ["commit", () => boundOwner.onCommit(0)],',
      '    ["state.update", () => state.update(undefined)],',
      "  ]) {",
      "    const disposedFailure = captureThrown(invoke);",
      '    if (name === "state.update" && disposedFailure.value !== null && typeof disposedFailure.value === "object" && "kind" in disposedFailure.value) disposedStateUpdateKind = String(disposedFailure.value.kind);',
      "    verifyCaptured(",
      "      disposedFailure.threw &&",
      "        disposedFailure.value instanceof runtimeModule.RenderFault &&",
      '        disposedFailure.value.kind === "disposed",',
      '      "Disposed Client " + name + " did not report the real Runtime RenderFault kind disposed",',
      "      disposedFailure,",
      "    );",
      "  }",
      "  verify(",
      "    immediateCommitCount === 1 &&",
      "      commitObservations.length === 3 &&",
      '      commitObservations[0] === "queued-first" &&',
      '      commitObservations[1] === "queued-second" &&',
      '      commitObservations[2] === "immediate",',
      '    "Owner commit callbacks did not rerun during update, disposal, or disposed-owner checks",',
      "  );",
      "} catch (value) {",
      "  hasPrimaryFailure = true;",
      "  primaryFailure = value;",
      "} finally {",
      "  if (app && !disposeAttempted) {",
      "    try {",
      "      await disposeApplication();",
      "    } catch (value) {",
      "      if (!hasPrimaryFailure) {",
      "        hasPrimaryFailure = true;",
      "        primaryFailure = value;",
      "      }",
      "    }",
      "  }",
      "  if (!app) releasePendingCleanup();",
      "  if (childWindow && !windowClosed && (!mountAttempted || appRetirementSettled)) {",
      "    try {",
      "      childWindow.close();",
      "      windowClosed = true;",
      "    } catch (value) {",
      "      cleanupFailures.push(value);",
      "    }",
      "  }",
      "}",
      "for (const error of ownerErrors) {",
      '  console.error("original Owner onError value:");',
      "  console.error(error);",
      "}",
      "if (hasPrimaryFailure) {",
      '  console.error("original consumer failure value:");',
      "  console.error(primaryFailure);",
      "}",
      "for (const failure of cleanupFailures) {",
      '  console.error("original child cleanup failure value:");',
      "  console.error(failure);",
      "}",
      "const cleanupComplete =",
      "  (!mountAttempted || appDisposed) &&",
      "  windowClosed &&",
      "  cleanupFailures.length === 0;",
      "const record = {",
      "  profile,",
      "  ok: !hasPrimaryFailure && cleanupComplete && ownerErrors.length === 0,",
      "  cleanupComplete,",
      "  hasPrimaryFailure,",
      "  primaryFailure: hasPrimaryFailure ? describeThrown(primaryFailure) : undefined,",
      "  cleanupFailures: cleanupFailures.map(describeThrown),",
      "  ownerErrors: ownerErrors.map(describeThrown),",
      "  packageRoot,",
      "  resolvedClient,",
      "  resolvedRuntime,",
      "  resolvedOwner,",
      "  resolvedAeolia,",
      "  nativePackageRoot,",
      "  nativePackageManifestPath,",
      "  nativePackageVersion,",
      "  nativeManifestSha256,",
      "  nativeProfile,",
      "  nativeRouteTarget,",
      "  nativeEntrySha256,",
      "  sameNativeRegistry,",
      "  activeInvalidUpdateType,",
      "  activeInvalidUpdateMessage,",
      "  readOnlyFaultIsPublic,",
      "  readOnlyFaultKind,",
      "  disposedStateUpdateKind,",
      "  clientSha256,",
      "  runtimeSha256,",
      "  ownerSha256,",
      "  sameClientConstructor,",
      "  sameOwnerConstructor,",
      "  finalStateValue,",
      "  finalDerivedValue,",
      "  derivedInvocations,",
      "  observations,",
      "  updateCalls,",
      "  cleanupCount,",
      "  cleanupOrder,",
      "  releaseCount,",
      "  releaseOrder,",
      "  releaseCleanupCounts,",
      "  commitObservations,",
      "  immediateCommitCount,",
      "};",
      'process.stdout.write(JSON.stringify(record) + "\\n");',
      "if (!record.ok) process.exitCode = 1;",
    ].join("\n");

    await writeFile(consumerPath, consumerSource, "utf8");

    const profiles = ["default/off", "development"] as const;
    const workspace = (await Bun.file(resolve(repositoryRoot, "package.json")).json()) as {
      devDependencies: { aeolia: string };
    };
    const sdkVersion = workspace.devDependencies.aeolia;
    const sharedEntry = sdkVersion === "1.0.0-alpha.2";
    const sha256Pattern = /^[A-F0-9]{64}$/u;
    const stateUpdateDiagnostic = "AEOLIA-DEV-STATE-UPDATE: update() expects next to be a function";

    for (const profile of profiles) {
      const capture = await captureProfileChild(repositoryRoot, consumerPath, profile);

      if (!capture.retired) {
        mayRemoveRunRoot = false;
        const failure = errorWithCause(
          "Child did not retire within its deadline/reap bounds for " + profile,
          { profile, capture },
        );

        parentFailures.push(failure);
        failures.push(failure.message + "\n" + describeProfileCapture(profile, capture));
        break;
      }

      const record = parseConsumerRecord(capture.stdout);

      if (!record) {
        mayRemoveRunRoot = false;
        const failure = errorWithCause("Child returned no valid profile record for " + profile, {
          profile,
          capture,
        });

        parentFailures.push(failure);
        failures.push(failure.message + "\n" + describeProfileCapture(profile, capture));
        continue;
      }

      if (record.cleanupComplete !== true || capture.timedOut) mayRemoveRunRoot = false;

      const hashesValid =
        typeof record.clientSha256 === "string" &&
        sha256Pattern.test(record.clientSha256) &&
        typeof record.runtimeSha256 === "string" &&
        sha256Pattern.test(record.runtimeSha256) &&
        typeof record.ownerSha256 === "string" &&
        sha256Pattern.test(record.ownerSha256);
      const nativeHashesValid =
        typeof record.nativeManifestSha256 === "string" &&
        sha256Pattern.test(record.nativeManifestSha256) &&
        typeof record.nativeEntrySha256 === "string" &&
        sha256Pattern.test(record.nativeEntrySha256);
      const nativeIdentityValid =
        typeof record.resolvedAeolia === "string" &&
        record.resolvedAeolia.length > 0 &&
        typeof record.nativePackageRoot === "string" &&
        record.nativePackageRoot.length > 0 &&
        typeof record.nativePackageManifestPath === "string" &&
        record.nativePackageManifestPath.length > 0 &&
        typeof record.nativePackageVersion === "string" &&
        record.nativePackageVersion === sdkVersion &&
        (!sharedEntry || record.nativeRouteTarget === "./dist/index.js") &&
        record.nativeProfile === profile &&
        typeof record.nativeRouteTarget === "string" &&
        record.nativeRouteTarget.length > 0;
      const nativeBehaviorValid =
        record.sameNativeRegistry === true &&
        record.activeInvalidUpdateType === "TypeError" &&
        typeof record.activeInvalidUpdateMessage === "string" &&
        (profile === "development" && !sharedEntry
          ? record.activeInvalidUpdateMessage === stateUpdateDiagnostic
          : !record.activeInvalidUpdateMessage.startsWith("AEOLIA-DEV-STATE-UPDATE:")) &&
        record.readOnlyFaultIsPublic === true &&
        record.readOnlyFaultKind === "write-forbidden" &&
        record.disposedStateUpdateKind === "disposed";
      const validated =
        capture.exitCode === 0 &&
        !capture.timedOut &&
        record.profile === profile &&
        record.ok === true &&
        record.cleanupComplete === true &&
        typeof record.resolvedOwner === "string" &&
        record.resolvedOwner.length > 0 &&
        record.sameOwnerConstructor === true &&
        hashesValid &&
        nativeHashesValid &&
        nativeIdentityValid &&
        nativeBehaviorValid;

      if (validated) {
        process.stdout.write(
          JSON.stringify({ kind: "hesperia-emitted-client-profile-r1", ...record }) + "\n",
        );
      } else {
        const failure = errorWithCause("Emitted profile contract failed for " + profile, {
          profile,
          record,
          capture,
        });

        parentFailures.push(failure);
        failures.push(
          failure.message +
            "\n" +
            JSON.stringify(record) +
            "\n" +
            describeProfileCapture(profile, capture),
        );
      }
    }
  } catch (value) {
    hasPrimaryFailure = true;
    primaryFailure = value;
  } finally {
    if (realRunRoot && mayRemoveRunRoot && realOutputRoot) {
      try {
        const currentRunRoot = await realpath(realRunRoot);

        if (currentRunRoot !== realRunRoot || !isInside(realOutputRoot, currentRunRoot)) {
          cleanupFailures.push(new Error("The generated consumer root changed before cleanup"));
        } else {
          await rm(currentRunRoot, { recursive: true, force: false });
        }
      } catch (value) {
        cleanupFailures.push(value);
      }
    }
  }

  if (hasPrimaryFailure || failures.length > 0 || cleanupFailures.length > 0) {
    const details = [];

    if (hasPrimaryFailure)
      details.push("test setup/run failure: " + describeThrown(primaryFailure));

    details.push(...failures);

    if (cleanupFailures.length > 0) {
      details.push("parent cleanup failures: " + cleanupFailures.map(describeThrown).join(" | "));
    }

    const rawFailures: unknown[] = [];

    if (hasPrimaryFailure) rawFailures.push(primaryFailure);

    rawFailures.push(...parentFailures, ...cleanupFailures);

    const aggregate = new AggregateError(
      rawFailures,
      "Emitted public Client profile proof failed:\n" + details.join("\n"),
    );

    if (hasPrimaryFailure) {
      Object.defineProperty(aggregate, "cause", { value: primaryFailure });
    } else if (parentFailures.length > 0) {
      Object.defineProperty(aggregate, "cause", { value: parentFailures[0] });
    } else if (cleanupFailures.length > 0) {
      Object.defineProperty(aggregate, "cause", { value: cleanupFailures[0] });
    }

    throw aggregate;
  }
});
