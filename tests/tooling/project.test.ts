import { afterEach, describe, expect, mock, test } from "bun:test";
import {
  emittedToolingExecutable,
  startEmittedServer,
  stopEmittedServer,
  waitForEmittedExit,
  waitForEmittedServerURL,
  waitWithin,
} from "./emitted-server.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, watch } from "node:fs";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";
import {
  checkSources,
  initProject,
  prepareBuild,
  ProjectError,
  readProject,
  writeBuild,
} from "../../packages/tooling/src/project.ts";
import { devProject, previewProject } from "../../packages/tooling/src/server.ts";
import { createBunHostServer } from "../../packages/hosting/src/adapters/bun.ts";
import {
  createHost,
  createTargetedHost,
  readBuild,
  readTargetedBuild,
} from "../../packages/hosting/src/index.ts";
import { readRetainedManagedBuild } from "../../packages/hosting/src/read-build.ts";
import { parseSync } from "oxc-parser";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import {
  assertNodeRuntimeEmission,
  resolveProductionTarget,
  snapshotTargetedControl,
} from "../../packages/hosting/src/internal/index.ts";
import {
  classifyBrowserStaticPath,
  readBrowserStaticRouting,
} from "../../packages/hosting/src/static-routing.ts";
import { startProcessDiagnostics } from "./fixtures/drivers/process-diagnostics.mjs";
import { captureRejection } from "./capture-rejection.ts";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";
import { identityMappings, pluginSourceMap } from "./plugin-source-map-fixture.ts";
import type { Plugin } from "../../packages/tooling/src/plugins.ts";

type CompilerToolingModule = typeof import("@hesperia/compiler/tooling");
type PreparedNativeOptions = Parameters<CompilerToolingModule["prepareNativeEmission"]>[1];
type PreparedNativeResult = ReturnType<CompilerToolingModule["prepareNativeEmission"]>;
type PreparedNativeHandle = Parameters<CompilerToolingModule["preparedNativeImportEdges"]>[1];
type PreparedNativeEdges = ReturnType<CompilerToolingModule["preparedNativeImportEdges"]>;
type CapturedPreparedNativeResolution = ReturnType<
  CompilerToolingModule["capturePreparedNativeResolution"]
>;

type PreparedStaticEntriesCaptureArguments = Parameters<
  CompilerToolingModule["capturePreparedStaticEntries"]
>;
type StaticEntriesNamespaceCheckArguments = Parameters<
  CompilerToolingModule["assertCapturedStaticEntriesNamespaces"]
>;
type StaticEntriesEmissionArguments = Parameters<
  CompilerToolingModule["capturedStaticEntriesEmission"]
>;

type CapturePreparedStaticEntriesInterceptor = (
  original: CompilerToolingModule["capturePreparedStaticEntries"],
  arguments_: PreparedStaticEntriesCaptureArguments,
) => ReturnType<CompilerToolingModule["capturePreparedStaticEntries"]>;

type AssertCapturedStaticEntriesNamespacesInterceptor = (
  original: CompilerToolingModule["assertCapturedStaticEntriesNamespaces"],
  arguments_: StaticEntriesNamespaceCheckArguments,
) => ReturnType<CompilerToolingModule["assertCapturedStaticEntriesNamespaces"]>;

type CapturedStaticEntriesEmissionInterceptor = (
  original: CompilerToolingModule["capturedStaticEntriesEmission"],
  arguments_: StaticEntriesEmissionArguments,
) => ReturnType<CompilerToolingModule["capturedStaticEntriesEmission"]>;

type ObservedNativeCompilation = ReturnType<CompilerToolingModule["emitPreparedNativeEmission"]>;
type ResumeBundleArguments = Parameters<CompilerToolingModule["assertPreparedNativeRenderPair"]>;

type CheckingArguments = Parameters<CompilerToolingModule["openCheckingProject"]>;
type OpenedSession = Awaited<ReturnType<CompilerToolingModule["openCheckingProject"]>>;
type ConfiguredDiscovery = Awaited<
  ReturnType<CompilerToolingModule["openConfiguredNativeCheckingProject"]>
>;

interface ObservedCheckingCall {
  readonly authoredDiagnostic: boolean;
  readonly session: OpenedSession | undefined;
  readonly configuredDiscovery: PreparedNativeHandle | undefined;
  readonly browserTarget: boolean;
  readonly compositionDigests: readonly { readonly filename: string; readonly digest: string }[];
  readonly resumeExpectation: ResumeBundleArguments[3];
}

interface ObservedNativePreparation {
  readonly session: PreparedStaticEntriesCaptureArguments[0];
  readonly options: PreparedNativeOptions;
  readonly result: PreparedNativeResult;
}

interface ObservedNativePass {
  readonly session: PreparedStaticEntriesCaptureArguments[0];
  readonly options: PreparedNativeOptions;
  readonly handle: PreparedNativeHandle;
  edges?: PreparedNativeEdges;
  resolution?: CapturedPreparedNativeResolution;
  compilation?: ObservedNativeCompilation;
  emitterCalls: number;
}

interface ObservedStaticEntriesCapture {
  readonly session: PreparedStaticEntriesCaptureArguments[0];
  readonly prepared: PreparedStaticEntriesCaptureArguments[1];
  readonly input: PreparedStaticEntriesCaptureArguments[2];
}

interface ConfiguredAttempt {
  readonly discovery: PreparedNativeHandle;
  copiedWalk?: unknown;
  copiedOptions?: unknown;
  copiedModules?: unknown;
  replay?: unknown;
}

interface NativeEmissionObservation {
  readonly checkingCalls: ObservedCheckingCall[];
  configuredAttempts?: ConfiguredAttempt[];
  readonly resumeBundles: ResumeBundleArguments[];
  readonly preparations: ObservedNativePreparation[];
  readonly passes: ObservedNativePass[];
  readonly emitted: PreparedNativeHandle[];
  readonly staticEntriesCaptures: ObservedStaticEntriesCapture[];
  capturePreparedStaticEntriesInterceptor?: CapturePreparedStaticEntriesInterceptor;
  assertCapturedStaticEntriesNamespacesInterceptor?: AssertCapturedStaticEntriesNamespacesInterceptor;
  capturedStaticEntriesEmissionInterceptor?: CapturedStaticEntriesEmissionInterceptor;
  reset(): void;
}

async function captureConfiguredOpenRefusal(
  operation: Promise<OpenedSession>,
  original?: OpenedSession,
): Promise<unknown> {
  let unexpected: OpenedSession;

  try {
    unexpected = await operation;
  } catch (cause) {
    return cause;
  }

  if (unexpected !== original) await unexpected.dispose();

  throw new Error("Configured checking admitted copied or spent inputs");
}

function observeConfiguredDiscovery(
  graph: ConfiguredDiscovery,
  refusals: ConfiguredAttempt | undefined,
  record: (args: CheckingArguments, session: OpenedSession) => void,
): ConfiguredDiscovery {
  const seal: typeof graph.seal = (server, resume, completed) => {
    if (refusals) {
      let unexpected: ReturnType<typeof graph.seal> | undefined;

      try {
        unexpected = graph.seal(server, resume, Object.freeze({ ...completed }));
      } catch (cause) {
        refusals.copiedWalk = cause;
      }

      if (unexpected) {
        unexpected.cancel();
        throw new Error("Configured discovery admitted a copied walk");
      }
    }

    const continuation = graph.seal(server, resume, completed);
    const reserve: typeof continuation.reserve = (ingredients) => {
      const reservation = continuation.reserve(ingredients);
      const arm: typeof reservation.arm = (modules, selection) => {
        const open = reservation.arm(modules, selection);

        return async (presented, options) => {
          if (refusals) {
            refusals.copiedOptions = await captureConfiguredOpenRefusal(
              open(presented, Object.freeze({ ...options })),
            );
            refusals.copiedModules = await captureConfiguredOpenRefusal(
              open([...presented], options),
            );
          }

          const session = await open(presented, options);

          try {
            // Replay before Tooling can cancel the reservation or dispose the session.
            if (refusals)
              refusals.replay = await captureConfiguredOpenRefusal(
                open(presented, options),
                session,
              );

            record([presented, options], session);

            return session;
          } catch (cause) {
            try {
              await session.dispose();
            } catch (cleanup) {
              throw new AggregateError([cause, cleanup], "Configured open observation failed");
            }

            throw cause;
          }
        };
      };

      return Object.freeze({ ...reservation, arm });
    };

    return Object.freeze({ ...continuation, reserve });
  };

  return Object.freeze({ ...graph, seal });
}

async function withNativeEmissionObservation<Result>(
  run: (observation: NativeEmissionObservation) => Promise<Result>,
): Promise<Result> {
  const compiler = { ...(await import("@hesperia/compiler/tooling")) };
  const originalOpenCheckingProject = compiler.openCheckingProject;
  const originalCheckProjectModules = compiler.checkProjectModules;
  const authoredCheckingOptions = new WeakSet<object>();
  const originalAssertPreparedNativeRenderPair = compiler.assertPreparedNativeRenderPair;
  const originalPrepareNativeEmission = compiler.prepareNativeEmission;
  const originalPreparedNativeImportEdges = compiler.preparedNativeImportEdges;
  const originalCapturePreparedNativeResolution = compiler.capturePreparedNativeResolution;
  const originalEmitPreparedNativeEmission = compiler.emitPreparedNativeEmission;
  const originalCapturePreparedStaticEntries = compiler.capturePreparedStaticEntries;
  const originalAssertCapturedStaticEntriesNamespaces =
    compiler.assertCapturedStaticEntriesNamespaces;
  const originalCapturedStaticEntriesEmission = compiler.capturedStaticEntriesEmission;
  const checkingCalls: ObservedCheckingCall[] = [];
  const resumeBundles: ResumeBundleArguments[] = [];
  const preparations: ObservedNativePreparation[] = [];
  const passes: ObservedNativePass[] = [];
  const emitted: PreparedNativeHandle[] = [];
  const staticEntriesCaptures: ObservedStaticEntriesCapture[] = [];
  const passesByHandle = new Map<PreparedNativeHandle, ObservedNativePass>();
  const observation: NativeEmissionObservation = {
    checkingCalls,
    resumeBundles,
    preparations,
    passes,
    emitted,
    staticEntriesCaptures,
    reset() {
      checkingCalls.length = 0;
      delete observation.configuredAttempts;
      resumeBundles.length = 0;
      preparations.length = 0;
      passes.length = 0;
      emitted.length = 0;
      staticEntriesCaptures.length = 0;
      passesByHandle.clear();
    },
  };

  function recordCheck(
    [modules, options]: CheckingArguments,
    session?: OpenedSession,
    configuredDiscovery?: PreparedNativeHandle,
  ): void {
    checkingCalls.push({
      session,
      authoredDiagnostic: session === undefined,
      configuredDiscovery,
      browserTarget: options?.browserTarget === true,
      compositionDigests: modules
        .filter(({ filename }) =>
          filename.replaceAll("\\", "/").includes("/.hesperia/generated/route-compositions/"),
        )
        .map(({ filename, source }) => ({
          filename,
          digest: `sha256-${createHash("sha256").update(source).digest("hex")}`,
        }))
        .sort((left, right) => left.filename.localeCompare(right.filename)),
      resumeExpectation: options?.resolution?.resumeCheckingExpectation,
    });
  }

  mock.module("@hesperia/compiler/tooling", () => ({
    ...compiler,
    async openConfiguredNativeCheckingProject(
      ...args: Parameters<typeof compiler.openConfiguredNativeCheckingProject>
    ) {
      const attempts = observation.configuredAttempts;
      let attempt: ConfiguredAttempt | undefined;

      if (attempts) {
        attempt = { discovery: args[1] };
        attempts.push(attempt);
      }

      const graph = await compiler.openConfiguredNativeCheckingProject(...args);

      return observeConfiguredDiscovery(graph, attempt, (inputs, session) => {
        recordCheck(inputs, session, args[1]);
      });
    },
    async checkProjectModules(...args: Parameters<typeof compiler.checkProjectModules>) {
      const options = args[1];

      if (options) authoredCheckingOptions.add(options);

      try {
        const result = await originalCheckProjectModules(...args);

        recordCheck(args);

        return result;
      } finally {
        if (options) authoredCheckingOptions.delete(options);
      }
    },
    async openCheckingProject(...args: Parameters<typeof compiler.openCheckingProject>) {
      const session = await originalOpenCheckingProject(...args);
      const options = args[1];

      if (!options || !authoredCheckingOptions.has(options)) recordCheck(args, session);

      return session;
    },
    assertPreparedNativeRenderPair(...args: ResumeBundleArguments) {
      originalAssertPreparedNativeRenderPair(...args);
      resumeBundles.push(args);
    },
    prepareNativeEmission(...args: Parameters<typeof compiler.prepareNativeEmission>) {
      const result = originalPrepareNativeEmission(...args);
      const options = args[1];

      if (options.renderTarget === "server" && options.browserTarget === false) {
        preparations.push({ session: args[0], options, result });

        if (result.kind === "ready") {
          const pass: ObservedNativePass = {
            session: args[0],
            options,
            handle: result.prepared,
            emitterCalls: 0,
          };

          passes.push(pass);
          passesByHandle.set(result.prepared, pass);
        }
      }

      return result;
    },
    preparedNativeImportEdges(...args: Parameters<typeof compiler.preparedNativeImportEdges>) {
      const edges = originalPreparedNativeImportEdges(...args);
      const pass = passesByHandle.get(args[1]);

      if (pass) pass.edges = edges;

      return edges;
    },
    capturePreparedNativeResolution(
      ...args: Parameters<typeof compiler.capturePreparedNativeResolution>
    ) {
      const resolution = originalCapturePreparedNativeResolution(...args);
      const pass = passesByHandle.get(args[1]);

      if (pass) pass.resolution = resolution;

      return resolution;
    },
    capturePreparedStaticEntries(
      ...args: Parameters<typeof compiler.capturePreparedStaticEntries>
    ) {
      staticEntriesCaptures.push({ session: args[0], prepared: args[1], input: args[2] });
      const interceptor = observation.capturePreparedStaticEntriesInterceptor;

      return interceptor
        ? interceptor(originalCapturePreparedStaticEntries, args)
        : originalCapturePreparedStaticEntries(...args);
    },
    assertCapturedStaticEntriesNamespaces(
      ...args: Parameters<typeof compiler.assertCapturedStaticEntriesNamespaces>
    ) {
      const interceptor = observation.assertCapturedStaticEntriesNamespacesInterceptor;

      return interceptor
        ? interceptor(originalAssertCapturedStaticEntriesNamespaces, args)
        : originalAssertCapturedStaticEntriesNamespaces(...args);
    },
    capturedStaticEntriesEmission(
      ...args: Parameters<typeof compiler.capturedStaticEntriesEmission>
    ) {
      const interceptor = observation.capturedStaticEntriesEmissionInterceptor;

      return interceptor
        ? interceptor(originalCapturedStaticEntriesEmission, args)
        : originalCapturedStaticEntriesEmission(...args);
    },
    emitPreparedNativeEmission(...args: Parameters<typeof compiler.emitPreparedNativeEmission>) {
      const pass = passesByHandle.get(args[1]);

      if (pass) pass.emitterCalls++;
      emitted.push(args[1]);
      const compilation = originalEmitPreparedNativeEmission(...args);

      if (pass) pass.compilation = compilation;

      return compilation;
    },
  }));

  try {
    return await run(observation);
  } finally {
    mock.module("@hesperia/compiler/tooling", () => compiler);
  }
}

function expectNativeCompositionPhases(
  observation: NativeEmissionObservation,
  rechecksCompositions: boolean,
): ObservedNativePass {
  const ordinary = observation.passes.filter(
    (pass) => pass.options.requestImportRoots === undefined,
  );
  const [discovery, recheck] = ordinary;
  const final = ordinary.at(-1);

  if (!discovery || !final) throw new Error("The native build lost its original checking passes");

  const phases = ordinary.map((pass, index) =>
    pass.options.nativeGraphBridgeSpecifier
      ? "final"
      : index === 0
        ? "discovery"
        : "composition recheck",
  );

  expect(phases).toStrictEqual(
    rechecksCompositions ? ["discovery", "composition recheck", "final"] : ["discovery", "final"],
  );

  const finalChecking = observation.checkingCalls.find((open) => open.session === final.session);
  const discoveryChecking = observation.checkingCalls.find(
    (open) => open.session === discovery.session,
  );

  if (!discoveryChecking || !finalChecking)
    throw new Error("The native preparations did not belong to their original checking sessions");

  const authoritativeHandles = new Set(ordinary.map((pass) => pass.handle));

  expect(authoritativeHandles.size).toBe(ordinary.length);
  expect(new Set(ordinary.map((pass) => pass.session)).size).toBe(ordinary.length);

  const lastPreparation = observation.preparations[ordinary.length];

  expect(observation.preparations).toHaveLength(ordinary.length + (lastPreparation ? 1 : 0));

  for (const [index, pass] of ordinary.entries()) {
    const preparation = observation.preparations[index];

    if (!preparation || preparation.result.kind !== "ready")
      throw new Error("A native pass lost its successful preparation");

    expect(preparation.session).toBe(pass.session);
    expect(preparation.result.prepared).toBe(pass.handle);
    expect(pass.edges).toBeDefined();
    expect(pass.emitterCalls).toBe(1);
  }

  const expectedEmissions = ordinary.map((pass) => pass.handle);

  if (lastPreparation) {
    expect(rechecksCompositions).toBe(true);
    expect(lastPreparation.session).toBe(final.session);
    expect(lastPreparation.options.nativeGraphBridgeSpecifier).toBe(
      final.options.nativeGraphBridgeSpecifier,
    );
    expect(lastPreparation.options.requestImportRoots?.length).toBeGreaterThan(0);
    expect(lastPreparation.options.nativeRequestImportCarrierSpecifier).toBeDefined();

    if (lastPreparation.result.kind === "ready") {
      const candidateHandle = lastPreparation.result.prepared;
      const candidate = observation.passes[ordinary.length];

      if (!candidate) throw new Error("The private request-import preparation lost its handle");

      expect(candidate.handle).toBe(candidateHandle);
      expect(authoritativeHandles.has(candidateHandle)).toBe(false);
      expect([0, 1]).toContain(candidate.emitterCalls);

      if (candidate.emitterCalls === 1) expectedEmissions.push(candidateHandle);
    }
  }

  expect(observation.passes).toHaveLength(
    ordinary.length + (lastPreparation?.result.kind === "ready" ? 1 : 0),
  );
  expect(observation.emitted).toHaveLength(expectedEmissions.length);

  for (const [index, handle] of expectedEmissions.entries()) {
    expect(observation.emitted[index]).toBe(handle);
  }

  expect(final.resolution).toBeDefined();

  const resumeOpens = observation.checkingCalls.filter(
    (open) => open.resumeExpectation !== undefined,
  );

  if (rechecksCompositions) {
    const replacement = observation.checkingCalls.find((open) => open.session === recheck?.session);
    const bundle = observation.resumeBundles[0];

    if (!bundle || !replacement || !recheck?.compilation || !final.compilation)
      throw new Error("The final resume bundle lost its composition recheck or sealed pair");

    const [handle, server, , expectation] = bundle;

    if (!expectation) throw new Error("The final resume bundle lost its checking expectation");

    expect(observation.resumeBundles).toHaveLength(1);
    expect(handle).toBe(final.handle);
    expect(server).toBe(final.compilation);
    expect(expectation.pair.server).toBe(recheck.compilation);
    expect(expectation.modules.length).toBeGreaterThan(0);
    expect(expectation.generatedIssuers.length).toBeGreaterThan(0);
    expect(resumeOpens.map((open) => [open.authoredDiagnostic, open.browserTarget])).toStrictEqual([
      [true, false],
      [false, true],
      [false, false],
    ]);

    const [authoredCheck, browserCheck, nativeCheck] = resumeOpens;

    if (!authoredCheck || !browserCheck || !nativeCheck)
      throw new Error("The final resume check lost a checking session");

    expect(authoredCheck.compositionDigests).toStrictEqual([]);
    expect(authoredCheck.resumeExpectation).toBe(expectation);
    expect(nativeCheck.session).toBe(final.session);

    for (const open of [browserCheck, nativeCheck]) {
      expect(open.resumeExpectation).toBe(expectation);
      expect(open.compositionDigests).toStrictEqual(replacement.compositionDigests);
    }

    expect(replacement.compositionDigests.length).toBeGreaterThan(0);
    expect(replacement.compositionDigests.map(({ filename }) => filename)).toStrictEqual(
      discoveryChecking.compositionDigests.map(({ filename }) => filename),
    );
    expect(replacement.compositionDigests).not.toStrictEqual(discoveryChecking.compositionDigests);

    for (const { filename, digest } of replacement.compositionDigests) {
      expect(recheck.session.analyses.get(filename)?.authoredSourceDigest).toBe(digest);
    }
  } else {
    expect(discoveryChecking.compositionDigests).toStrictEqual(finalChecking.compositionDigests);
    expect(resumeOpens).toStrictEqual([]);
    expect(observation.resumeBundles).toStrictEqual([]);
  }

  return final;
}

const roots: string[] = [];
const extraFixtureLinks = new Map<string, string[]>();

async function writeBrowserStaticPolicy(root: string): Promise<void> {
  await writeFile(
    join(root, "src/routes/+route.ts"),
    `import { route } from "hesperia/routing";
export default route({ render: {
  clientRender: "required", ssr: "forbidden", stream: "forbidden",
  ssg: "forbidden", hydration: "forbidden",
} });`,
  );
}

async function browserStaticProject(directory: "src/routes" | "src/routes/child") {
  const root = await temporaryProject();

  await mkdir(join(root, directory), { recursive: true });
  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
  );
  await writeFile(
    join(root, "app.tsx"),
    "export default function App(props: { children: () => unknown }) { return <html><head></head><body>{props.children()}</body></html>; }",
  );
  await writeFile(
    join(root, directory, "+page.tsx"),
    "export default function Page() { return <main>Page</main>; }",
  );

  return root;
}

async function temporaryProject(linkPackages = true): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "hesperia-tooling-"));

  if (linkPackages) await linkFrameworkPackages(root);

  roots.push(root);

  return root;
}

type TargetedReadback = Awaited<ReturnType<typeof readTargetedBuild>>;

function isTargetedBrowserReadback(
  value: TargetedReadback,
): value is Extract<TargetedReadback, { readonly control: { readonly kind: "browser" } }> {
  return value.control.kind === "browser" && !("serverFiles" in value.inventory);
}

function isTargetedServerReadback(
  value: TargetedReadback,
): value is Extract<TargetedReadback, { readonly control: { readonly kind: "server" } }> {
  return (
    value.control.kind === "server" &&
    value.inventory.hosting.version === 3 &&
    "serverFiles" in value.inventory
  );
}

// Disk storage may compress the logical artifact. Mutate the representation the reader selected.
async function writeClosureEvidence(filename: string, logical: Uint8Array): Promise<void> {
  const compressed = join(dirname(filename), "closure-evidence.v1.json.br");
  const plain = existsSync(filename);
  const encoded = existsSync(compressed);

  if (plain === encoded) throw new Error("Expected a single stored closure evidence artifact");

  if (plain) {
    await writeFile(filename, logical);
    return;
  }

  await writeFile(
    compressed,
    brotliCompressSync(logical, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }),
  );
}

async function expectNativeAdmissionRefusal(directory: string, expected: RegExp): Promise<void> {
  const reopened = await readTargetedBuild(directory);

  if (!isTargetedServerReadback(reopened)) throw new Error("Expected a reopened server capture");

  let unexpected: Awaited<ReturnType<typeof createTargetedHost>> | undefined;
  let rejection: unknown;

  try {
    unexpected = await createTargetedHost(reopened);
  } catch (cause) {
    rejection = cause;
  } finally {
    await unexpected?.close();
  }

  expect(rejection).toBeInstanceOf(TypeError);
  expect(rejection).toHaveProperty("message", expect.stringMatching(expected));
}

type ObservedServerPlan = {
  readonly view: "page" | "not-found";
  readonly routePlan: { readonly routeId: string };
  readonly composition: {
    readonly page: { readonly moduleId: string };
    readonly layouts: readonly unknown[];
    readonly errors: readonly {
      readonly moduleId: string;
      readonly componentId: string;
      readonly styleCompositionId?: string;
    }[];
  };
};

function isObservedServerPlan(value: unknown): value is ObservedServerPlan {
  if (
    typeof value !== "object" ||
    value === null ||
    !("view" in value) ||
    (value.view !== "page" && value.view !== "not-found") ||
    !("routePlan" in value) ||
    typeof value.routePlan !== "object" ||
    value.routePlan === null ||
    !("routeId" in value.routePlan) ||
    typeof value.routePlan.routeId !== "string" ||
    !("composition" in value) ||
    typeof value.composition !== "object" ||
    value.composition === null
  )
    return false;

  const composition = value.composition;

  if (
    !("page" in composition) ||
    typeof composition.page !== "object" ||
    composition.page === null ||
    !("moduleId" in composition.page) ||
    typeof composition.page.moduleId !== "string" ||
    !("layouts" in composition) ||
    !Array.isArray(composition.layouts) ||
    !("errors" in composition) ||
    !Array.isArray(composition.errors)
  )
    return false;

  const errors: readonly unknown[] = composition.errors;

  return errors.every(
    (error) =>
      typeof error === "object" &&
      error !== null &&
      "moduleId" in error &&
      typeof error.moduleId === "string" &&
      "componentId" in error &&
      typeof error.componentId === "string" &&
      (!("styleCompositionId" in error) || typeof error.styleCompositionId === "string"),
  );
}

async function readTargetedBrowserCapture(output: string) {
  const capture = await readTargetedBuild(output);

  if (!isTargetedBrowserReadback(capture))
    throw new Error("Completed build is not a targeted browser capture");

  expect(capture.control.productionTarget.descriptorIdentity).toBe(
    "hesperia.target/browser-static/1",
  );

  return capture;
}

const emittedToolingServer = resolve(
  import.meta.dir,
  "../../packages/tooling/dist/development/server.js",
);
const nativeSsrFixture = resolve(import.meta.dir, "fixtures/applications/development-native-ssr");
const nativeSsrFixtureFiles = [
  "hesperia.config.ts",
  "tsconfig.json",
  "app.tsx",
  "src/routes/+route.ts",
  "src/routes/+page.tsx",
  "public/ssr-proof.txt",
  "plugin.ts",
  "server-data-binding.ts",
  "pipe-holder.ts",
] as const;

type NativeSsrTestTarget =
  | { readonly version: 1; readonly runtime: "node"; readonly profile: "fetch" }
  | { readonly version: 1; readonly runtime: "bun"; readonly profile: "hono" | "h3" };

const nativeSsrBunHonoTarget = { version: 1, runtime: "bun", profile: "hono" } as const;
const nativeSsrBunH3Target = { version: 1, runtime: "bun", profile: "h3" } as const;
const nativeSsrNodeFetchTarget = { version: 1, runtime: "node", profile: "fetch" } as const;

interface NativeLoadHolderObservation {
  readonly specifier: string;
  readonly filename: string;
  readonly stageDirectory: string;
  readonly sha256: string;
  readonly byteLength: number;
}

const nativeLoadHolderObserverSource = String.raw`
import { createHash, randomUUID } from "node:crypto";
import { existsSync, watch } from "node:fs";
import { access, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const controlDirectory = process.env.HESPERIA_NATIVE_SSR_CONTROL_DIRECTORY;
const stageRootValue = process.env.HESPERIA_NATIVE_SSR_STAGE_ROOT;

if (!controlDirectory || !stageRootValue)
  throw new Error("The native load holder fixture is missing its owned directories");

const stageRoot = resolve(stageRootValue);
const armedPath = join(controlDirectory, "native-load-holder-armed");
const startedPath = join(controlDirectory, "native-load-holder-started.json");
const releasePath = join(controlDirectory, "native-load-holder-release");
const resumedPath = join(controlDirectory, "native-load-holder-resumed");
const entryStartedPath = join(controlDirectory, "native-load-holder-b-entry-started.json");
let held = false;
let heldStageDirectory;

function resolvedFilename(specifier) {
  return resolve(specifier.startsWith("file:") ? fileURLToPath(specifier) : specifier);
}

function isStagedNativeBridge(filename) {
  const stagedPath = relative(stageRoot, filename).replaceAll("\\", "/");
  const segments = stagedPath.split("/");

  return (
    segments.length === 2 &&
    /^hesperia-native-host-.+$/u.test(segments[0]) &&
    segments[1] === "__hesperia_native_owner_v1.mjs"
  );
}

async function writeReceipt(path, value) {
  const temporaryPath = path + "." + randomUUID() + ".tmp";

  await writeFile(temporaryPath, typeof value === "string" ? value : JSON.stringify(value));
  await rename(temporaryPath, path);
}

async function waitForFile(path) {
  try {
    await access(path);

    return;
  } catch {}

  await new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const watcher = watch(dirname(path), () => {
      void access(path).then(
        () => finish(),
        () => undefined,
      );
    });
    const finish = (error) => {
      if (settled) return;
      settled = true;
      watcher.close();

      if (error === undefined) resolvePromise();
      else rejectPromise(error);
    };

    watcher.on("error", finish);
    void access(path).then(
      () => finish(),
      () => undefined,
    );
  });
}

function stagePathPattern(path) {
  return path
    .replaceAll("\\", "/")
    .split("/")
    .map((part) => part.replace(/[.*+?^$(){}|[\]\\]/gu, "\\$&"))
    .join("[/\\\\]");
}

const stagedModuleFilter = new RegExp(
  "^(?:" +
    stagePathPattern(stageRoot) +
    "|" +
    stagePathPattern(pathToFileURL(stageRoot).href) +
    ")[/\\\\]hesperia-native-host-[^/\\\\]+[/\\\\](?:__hesperia_native_owner_v1|entry)[.]mjs$",
  process.platform === "win32" ? "iu" : "u",
);

export function installNativeLoadHolder() {
  Bun.plugin({
    name: "hesperia-native-load-holder-test",
    setup(builder) {
      builder.onLoad({ filter: stagedModuleFilter }, async (args) => {
        const filename = resolvedFilename(args.path);

        if (heldStageDirectory && filename === join(heldStageDirectory, "entry.mjs"))
          await writeReceipt(entryStartedPath, { specifier: args.path, filename });

        if (!held && existsSync(armedPath) && isStagedNativeBridge(filename)) {
          held = true;
          heldStageDirectory = dirname(filename);
          const bytes = await readFile(filename);
          await writeReceipt(startedPath, {
            specifier: args.path,
            filename,
            stageDirectory: heldStageDirectory,
            sha256: createHash("sha256").update(bytes).digest("hex"),
            byteLength: bytes.byteLength,
          });
          await waitForFile(releasePath);
          await writeReceipt(resumedPath, "released");
        }

        return { contents: await readFile(filename), loader: "js" };
      });
    },
  });
}
`;

function nativeLoadHolderServerHarnessSource(serverModuleURL: string): string {
  return String.raw`
import { installNativeLoadHolder } from "./native-load-holder-observer.mjs";
import { existsSync, watch } from "node:fs";
import { randomUUID } from "node:crypto";
import { rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const controlDirectory = process.env.HESPERIA_NATIVE_SSR_CONTROL_DIRECTORY;

if (!controlDirectory)
  throw new Error("The native load holder server is missing its control directory");

const serverReadyPath = join(controlDirectory, "native-load-holder-server-ready.json");
const bridgeArmedPath = join(controlDirectory, "native-load-holder-armed");
const bridgeArmedAckPath = join(controlDirectory, "native-load-holder-armed-ack");
const serverCloseRequestPath = join(controlDirectory, "native-load-holder-server-close-request");
const serverCloseCalledPath = join(controlDirectory, "native-load-holder-server-close-called");
const serverCloseProbePath = join(controlDirectory, "native-load-holder-server-close-probe");
const serverCloseProbeResultPath = join(controlDirectory, "native-load-holder-server-close-probe-result.json");
const serverCloseOutcomePath = join(controlDirectory, "native-load-holder-server-close-outcome.json");
const serverFailurePath = join(controlDirectory, "native-load-holder-server-failure.json");

async function writeReceipt(path, value) {
  const temporaryPath = path + "." + randomUUID() + ".tmp";

  await writeFile(temporaryPath, typeof value === "string" ? value : JSON.stringify(value));
  await rename(temporaryPath, path);
}

async function waitForFile(path, alternative) {
  const requestedPath = () => {
    if (existsSync(path)) return path;
    if (alternative && existsSync(alternative)) return alternative;
  };
  const current = requestedPath();

  if (current !== undefined) return current;

  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const inspect = () => {
      const requested = requestedPath();

      if (requested !== undefined) finish(undefined, requested);
    };
    const watcher = watch(dirname(path), inspect);
    const finish = (error, requested) => {
      if (settled) return;
      settled = true;
      watcher.close();

      if (error === undefined) resolvePromise(requested);
      else rejectPromise(error);
    };

    watcher.on("error", finish);
    inspect();
  });
}

function describeError(error) {
  if (error instanceof AggregateError)
    return {
      name: error.name,
      message: error.message,
      errors: Array.from(error.errors, describeError),
    };
  if (error instanceof Error)
    return {
      name: error.name,
      message: error.message,
      cause: error.cause === undefined ? undefined : describeError(error.cause),
    };

  return { name: typeof error, message: String(error) };
}

async function startNativeSsrServer() {
  console.error("Native load holder phase: importing emitted development server");
  const { devProject } = await import(${JSON.stringify(serverModuleURL)});
  console.error("Native load holder phase: preparing initial server");
  const server = await devProject(process.cwd(), { port: 0 });

  await writeReceipt(serverReadyPath, { url: server.url.href });
  console.error("Native load holder phase: ready for revision A");
  if ((await waitForFile(serverCloseRequestPath, bridgeArmedPath)) === bridgeArmedPath) {
    installNativeLoadHolder();
    await writeReceipt(bridgeArmedAckPath, "armed");
    console.error("Native load holder phase: observer armed for revision B");
    await waitForFile(serverCloseRequestPath);
  }

  const closing = server.close();
  const closeOutcome = closing.then(
    () => ({ kind: "fulfilled" }),
    (error) => ({ kind: "rejected", error: describeError(error) }),
  );
  const closeProbe = waitForFile(serverCloseProbePath).then(() => ({ kind: "probe" }));

  await writeReceipt(serverCloseCalledPath, "called");

  const firstOutcome = await Promise.race([closeOutcome, closeProbe]);

  if (firstOutcome.kind === "probe")
    await writeReceipt(serverCloseProbeResultPath, { kind: "pending" });
  else
    await writeReceipt(serverCloseProbeResultPath, {
      kind: "settled-before-probe",
      outcome: firstOutcome,
    });

  const outcome = firstOutcome.kind === "probe" ? await closeOutcome : firstOutcome;

  await writeReceipt(serverCloseOutcomePath, outcome);

  if (outcome.kind === "rejected") process.exitCode = 1;
}

void startNativeSsrServer().catch(async (error) => {
  await writeReceipt(serverFailurePath, describeError(error));
  process.exitCode = 1;
});
`;
}

async function createNativeSsrProject(
  target: NativeSsrTestTarget = nativeSsrBunHonoTarget,
): Promise<string> {
  const root = await temporaryProject(false);

  await linkFrameworkPackages(root, { hosting: true });

  for (const filename of nativeSsrFixtureFiles) {
    const destination = join(root, filename);

    await mkdir(dirname(destination), { recursive: true });

    let contents = await readFile(join(nativeSsrFixture, filename), "utf8");

    if (target.runtime === "node" && filename === "server-data-binding.ts") {
      const requestMarker = "  const url = new URL(request.url);";
      const requestObservation = [
        "  const url = new URL(request.url);",
        "",
        '  if (request.headers.get("accept") === "text/html" && url.pathname === "/") {',
        "    const controlDirectory = process.env.HESPERIA_NATIVE_SSR_CONTROL_DIRECTORY;",
        "",
        "    if (!controlDirectory)",
        '      throw new Error("The native SSR fixture process-control directory is missing");',
        "",
        "    await writeControlFile(",
        '      join(controlDirectory, "executor-observation.json"),',
        "      JSON.stringify({",
        "        pid: process.pid,",
        "        execPath: process.execPath,",
        "        bun: process.versions.bun,",
        "        node: process.versions.node,",
        "      }),",
        "    );",
        "  }",
      ].join("\n");

      if (!contents.includes(requestMarker))
        throw new Error("The native SSR data-binding fixture has no request observation point");

      contents = contents.replace(requestMarker, requestObservation);
    }

    await writeFile(destination, contents);
  }

  if (target.runtime === "node") {
    const configPath = join(root, "hesperia.config.ts");
    const config = await readFile(configPath, "utf8");
    const bunHonoTarget = 'target: { version: 1, runtime: "bun", profile: "hono" }';

    if (!config.includes(bunHonoTarget))
      throw new Error("The native SSR fixture has no Bun/Hono target to replace");

    await writeFile(configPath, config.replace(bunHonoTarget, "target: " + JSON.stringify(target)));
  } else if (target.profile === "h3") {
    const configPath = join(root, "hesperia.config.ts");
    const config = await readFile(configPath, "utf8");
    const honoTarget = 'profile: "hono"';

    if (!config.includes(honoTarget))
      throw new Error("The native SSR fixture has no Bun/Hono target to replace");

    await writeFile(configPath, config.replace(honoTarget, 'profile: "h3"'));
  }

  await writeNativeSsrState(root, "A", "healthy");
  await mkdir(join(root, "native-ssr-new-dependency"), { recursive: true });
  await writeFile(join(root, "native-ssr-new-dependency", "value.txt"), "invalid\n");

  const nodeTypes = resolve(import.meta.dir, "../../node_modules/@types/node");

  if (!existsSync(join(nodeTypes, "package.json")))
    throw new Error(
      `The native SSR fixture needs the installed workspace Node declarations at ${nodeTypes}`,
    );

  const nodeTypesLink = join(root, "node_modules/@types/node");

  await mkdir(dirname(nodeTypesLink), { recursive: true });
  await symlink(nodeTypes, nodeTypesLink, "junction");
  extraFixtureLinks.set(root, [nodeTypesLink]);

  return root;
}

async function writeNativeSsrMarker(path: string, contents: string): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;

  await writeFile(temporaryPath, contents);
  await rename(temporaryPath, path);
}

async function writeNativeSsrState(root: string, revision: string, mode: string): Promise<void> {
  const path = join(root, "native-ssr-state.ts");

  await writeNativeSsrMarker(
    path,
    `export const nativeSsrState = Object.freeze({ revision: ${JSON.stringify(revision)}, mode: ${JSON.stringify(mode)} });\n`,
  );
}

async function createNativeRouteLoadProject(
  routeSource: string,
  targetProfile: "hono" | "h3" = "hono",
): Promise<{ readonly root: string; readonly routeFilename: string }> {
  const root = await temporaryProject(false);

  await linkFrameworkPackages(root, { hosting: true });
  await mkdir(join(root, "src/routes"), { recursive: true });

  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({ target: { version: 1, runtime: "bun", profile: targetProfile } }),
  );

  for (const filename of ["app.tsx", "src/routes/+page.tsx"]) {
    await writeFile(join(root, filename), await readFile(join(nativeSsrFixture, filename)));
  }

  await writeNativeSsrState(root, "A", "healthy");

  const routeFilename = join(root, "src/routes/+route.ts");

  await writeFile(routeFilename, routeSource);

  return { root, routeFilename };
}

interface NativeStaticFixtureFile {
  readonly path: string;
  readonly source: string;
}

function staticSsgRouteMembers(): string[] {
  return [
    "  render: {",
    '    clientRender: "forbidden",',
    '    ssr: "forbidden",',
    '    stream: "forbidden",',
    '    ssg: "required",',
    '    hydration: "forbidden",',
    "  },",
  ];
}

async function createNativeStaticFixture(
  rootRouteSource: string,
  rootPageSource: string,
  files: readonly NativeStaticFixtureFile[] = [],
): Promise<string> {
  const project = await createNativeRouteLoadProject(rootRouteSource);

  await writeFile(join(project.root, "src/routes/+page.tsx"), rootPageSource);

  for (const file of files) {
    const destination = join(project.root, file.path);

    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, file.source);
  }

  return project.root;
}

function findNativeStaticPlansModuleSource(
  observation: NativeEmissionObservation,
  expectedHref: string,
): string | undefined {
  let source: string | undefined;

  for (const pass of observation.passes) {
    const compilation = pass.compilation;

    if (compilation === undefined) continue;

    for (const [filename, module] of compilation.modules)
      if (
        filename.replaceAll("\\", "/").endsWith("/static-plans.mts") &&
        module.code.includes(expectedHref)
      )
        source = module.code;
  }

  return source;
}

async function createDeclaredStaticEntriesProject(): Promise<{
  readonly root: string;
  readonly routeFilename: string;
}> {
  const routeSource = [
    'import { route } from "hesperia/routing";',
    'import { staticEntryMessage } from "./static-entry-message";',
    "",
    "export default route({",
    "  render: {",
    '    clientRender: "forbidden",',
    '    ssr: "forbidden",',
    '    stream: "forbidden",',
    '    ssg: "required",',
    '    hydration: "forbidden",',
    "  },",
    "  entries: async () => [",
    "    {",
    "      params: {},",
    "      search: {},",
    '      inputs: { message: staticEntryMessage("captured-helper") },',
    "    },",
    "  ],",
    "});",
    "",
  ].join("\n");
  const project = await createNativeRouteLoadProject(routeSource);
  const helperSource = [
    "export function staticEntryMessage(value: string): string {",
    '  return "message-from-" + value;',
    "}",
    "",
  ].join("\n");
  const pageSource = [
    'import type { StaticPage } from "hesperia";',
    "",
    'export default function Page(props: StaticPage.Props<"/", { readonly message: string }>) {',
    '  return <main id="declared-static-entry">{props.inputs.message}</main>;',
    "}",
    "",
  ].join("\n");

  await writeFile(join(project.root, "src/routes/static-entry-message.ts"), helperSource);
  await writeFile(join(project.root, "src/routes/+page.tsx"), pageSource);

  return project;
}

function addRouteLoadMember(routeSource: string, expression: string): string {
  const closing = "\n});\n";

  if (!routeSource.endsWith(closing))
    throw new Error("The native route fixture no longer ends with its checked route call");

  return routeSource.slice(0, -closing.length) + "\n  load: " + expression + "," + closing;
}

async function createNativeSsrControlDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "hesperia-native-ssr-control-"));

  roots.push(directory);

  return directory;
}

async function waitForEmittedListenerClose(url: URL): Promise<void> {
  const deadline = Date.now() + 2_000;
  const isConnectionRefused = (error: unknown) => {
    if (!(error instanceof Error)) return false;

    const isRefusalCode = (code: unknown) =>
      code === "ECONNREFUSED" || code === "ConnectionRefused";

    if ("code" in error && isRefusalCode(error.code)) return true;

    return (
      "cause" in error &&
      error.cause !== null &&
      typeof error.cause === "object" &&
      "code" in error.cause &&
      isRefusalCode(error.cause.code)
    );
  };

  while (Date.now() < deadline) {
    try {
      const remaining = Math.max(1, deadline - Date.now());
      const response = await fetch(url, { signal: AbortSignal.timeout(Math.min(500, remaining)) });

      await response.body?.cancel().catch(() => undefined);
      await Bun.sleep(50);
    } catch (error) {
      if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) {
        await Bun.sleep(50);

        continue;
      }

      if (isConnectionRefused(error)) return;

      throw error;
    }
  }

  throw new Error(`Hesperia server still accepted HTTP at ${url} after process exit`);
}

async function waitForControlFile(path: string, timeoutMs = 10_000): Promise<void> {
  if (existsSync(path)) return;

  let closeWatcher: (() => void) | undefined;
  const changed = new Promise<void>((resolve, reject) => {
    let settled = false;

    const finish = (error?: unknown): void => {
      if (settled) return;
      settled = true;
      closeWatcher?.();

      if (error === undefined) resolve();
      else reject(error);
    };

    const watcher = watch(dirname(path), () => {
      if (existsSync(path)) finish();
    });

    closeWatcher = () => watcher.close();
    watcher.on("error", finish);

    if (existsSync(path)) finish();
  });

  try {
    await waitWithin(changed, timeoutMs, `Timed out waiting for fixture control file ${path}`);
  } finally {
    closeWatcher?.();
  }
}

async function waitForProcessGone(pid: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH")
        return;

      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "EPERM"
      ) {
        await Bun.sleep(20);

        continue;
      }

      throw error;
    }

    await Bun.sleep(20);
  }

  throw new Error(`Fixture process ${pid} remained alive after its release gate`);
}

function assertFixtureProcessAlive(pid: number, label: string): void {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "EPERM")
      return;

    throw new Error(`The ${label} process ${pid} was not alive at its release gate`, {
      cause: error,
    });
  }
}

function retainFixtureRoot(root: string): void {
  const index = roots.indexOf(root);

  if (index !== -1) roots.splice(index, 1);
}

function decodeHtmlAttribute(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function readHtmlMetaContent(html: string, name: string): string {
  const value = html.match(new RegExp(`<meta name="${name}" content="([^"]*)"`, "u"))?.[1];

  if (value === undefined) throw new Error(`The native SSR page omitted its ${name} metadata`);

  return decodeHtmlAttribute(value);
}

function developmentEventsUrl(
  html: string,
  base: URL,
): { readonly endpoint: URL; readonly connection: string } {
  const endpoint = new URL(readHtmlMetaContent(html, "hesperia-development-events"), base);
  const connection = randomUUID();

  endpoint.searchParams.set("protocol", "5");
  endpoint.searchParams.set("connection", connection);

  return { endpoint, connection };
}

function developmentControlClientUrl(html: string, base: URL): URL {
  const endpoint = new URL(readHtmlMetaContent(html, "hesperia-development-events"), base);

  if (!endpoint.pathname.endsWith("/events"))
    throw new TypeError("The emitted event metadata did not identify its control endpoint");

  endpoint.pathname = `${endpoint.pathname.slice(0, -"/events".length)}/client.js`;
  endpoint.search = "";
  endpoint.hash = "";

  return endpoint;
}

async function cancelFailedResponse(response: Response, failure: Error): Promise<never> {
  try {
    await response.body?.cancel();
  } catch (cleanupError) {
    throw new AggregateError([failure, cleanupError], failure.message, { cause: failure });
  }

  throw failure;
}

async function openDevelopmentEvents(html: string, base: URL) {
  const { endpoint, connection } = developmentEventsUrl(html, base);
  const response = await fetch(endpoint, {
    headers: { accept: "text/event-stream" },
    signal: AbortSignal.timeout(90_000),
  });

  if (
    response.status !== 200 ||
    !response.headers.get("content-type")?.startsWith("text/event-stream")
  ) {
    return cancelFailedResponse(
      response,
      new Error(
        `GET ${endpoint} did not open the emitted development event stream: ${response.status}`,
      ),
    );
  }

  if (!response.body) throw new Error(`GET ${endpoint} returned no event stream body`);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let closed = false;

  return {
    connection,
    async next(timeoutMs = 15_000): Promise<Readonly<Record<string, unknown>>> {
      const deadline = Date.now() + timeoutMs;

      while (true) {
        const separator = /\r?\n\r?\n/u.exec(buffer);

        if (separator) {
          const frame = buffer.slice(0, separator.index);

          buffer = buffer.slice(separator.index + separator[0].length);
          const data = frame
            .split(/\r?\n/u)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice("data:".length).trimStart())
            .join("\n");

          if (!data) continue;

          const value: unknown = JSON.parse(data);

          if (value === null || typeof value !== "object" || Array.isArray(value))
            throw new TypeError("The emitted development event was not a JSON record");

          return value as Readonly<Record<string, unknown>>;
        }

        const result = await waitWithin(
          reader.read(),
          Math.max(1, deadline - Date.now()),
          "Timed out waiting for an emitted development SSE frame",
        );

        if (result.done)
          throw new Error("The emitted development event stream closed before its next frame");

        buffer += decoder.decode(result.value, { stream: true });
      }
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      let cancelFailed = false;
      let cancelFailure: unknown;

      try {
        await reader.cancel();
      } catch (error) {
        cancelFailed = true;
        cancelFailure = error;
      }

      try {
        reader.releaseLock();
      } catch (releaseFailure) {
        if (cancelFailed)
          throw new AggregateError(
            [cancelFailure, releaseFailure],
            "Could not close the emitted development stream",
            {
              cause: cancelFailure,
            },
          );

        throw releaseFailure;
      }

      if (cancelFailed) throw cancelFailure;
    },
  };
}

async function fetchNativeSsrHtml(url: URL): Promise<string> {
  const response = await fetch(url, {
    headers: { accept: "text/html" },
    signal: AbortSignal.timeout(10_000),
  });

  if (response.status !== 200) {
    return cancelFailedResponse(
      response,
      new Error(`GET ${url} returned ${response.status} instead of the published SSR document`),
    );
  }

  return response.text();
}

async function nativeSsrGuardRouteSource(): Promise<string> {
  const routePath = join(nativeSsrFixture, "src/routes/+route.ts");
  const source = await readFile(routePath, "utf8");
  const importLine = 'import { route } from "hesperia/routing";';
  const sourceWithImports = source.replace(
    importLine,
    'import { route, type Route } from "hesperia/routing";',
  );

  if (sourceWithImports === source)
    throw new Error("The native SSR guard fixture no longer has its route import");

  const routeStart = "export default route({";
  const guardedSource = sourceWithImports.replace(
    routeStart,
    'const browserGuard: Route.Guard<"/"> = ({ url }) => {\n' +
      '  if (typeof window === "undefined") throw new Error("Development browser guard ran during a server Request");\n' +
      '  return url.pathname !== "/guard-denied";\n' +
      "};\n\n" +
      "const loadNativeRoute = async ({ request }: Route.LoadContext) => ({\n" +
      "  pathname: new URL(request.url).pathname,\n" +
      "});\n\n" +
      "export default route({\n" +
      "  guard: browserGuard,\n" +
      '  headers: { "x-development-guard": "captured" },\n' +
      "  load: loadNativeRoute,",
  );

  if (guardedSource === sourceWithImports)
    throw new Error("The native SSR guard fixture lost its route declaration");

  return guardedSource;
}

async function readDevelopmentGuardAsset(
  html: string,
  baseURL: URL,
): Promise<{ readonly url: string; readonly code: string; readonly map: string }> {
  const controlURL = developmentControlClientUrl(html, baseURL);
  const queue: URL[] = Array.from(
    html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/giu),
    (match) => new URL(decodeHtmlAttribute(match[1]!), baseURL),
  ).filter(
    (url) =>
      url.origin === baseURL.origin &&
      url.pathname.startsWith("/_hesperia/") &&
      url.href !== controlURL.href,
  );
  const visited = new Set<string>();

  while (queue.length) {
    const moduleURL = queue.shift()!;

    if (visited.has(moduleURL.href)) continue;

    visited.add(moduleURL.href);
    const moduleResponse = await fetch(moduleURL, { signal: AbortSignal.timeout(10_000) });

    if (moduleResponse.status !== 200)
      throw new Error(
        "The emitted development module returned " + moduleResponse.status + ": " + moduleURL.href,
      );

    const moduleSource = await moduleResponse.text();
    const guardImport = moduleSource.match(
      /\bimport\s*\(\s*(["'])([^"']*guard-[^"']+\.m?js)\1\s*\)/u,
    );

    if (guardImport?.[2]) {
      const guardURL = new URL(guardImport[2], moduleURL);
      const guardResponse = await fetch(guardURL, { signal: AbortSignal.timeout(10_000) });

      if (guardResponse.status !== 200)
        throw new Error(
          "The emitted development guard returned " + guardResponse.status + ": " + guardURL.href,
        );

      const code = await guardResponse.text();
      const mapURL = new URL(guardURL.href + ".map");
      const mapResponse = await fetch(mapURL, { signal: AbortSignal.timeout(10_000) });

      if (mapResponse.status !== 200)
        throw new Error(
          "The emitted development guard map returned " + mapResponse.status + ": " + mapURL.href,
        );

      const map = await mapResponse.text();
      const parsedMap = JSON.parse(map) as Record<string, unknown>;

      if (Object.hasOwn(parsedMap, "sourcesContent"))
        throw new Error("The emitted development guard map contains source content");

      return { url: guardURL.href, code, map };
    }

    for (const match of moduleSource.matchAll(/(?:\bimport\s*\(|\bfrom\s*)\s*(["'])([^"']+)\1/gu)) {
      const specifier = match[2]!;

      if (!specifier.startsWith(".") && !specifier.startsWith("/")) continue;

      const childURL = new URL(specifier, moduleURL);

      if (
        childURL.origin === baseURL.origin &&
        childURL.pathname.startsWith("/_hesperia/") &&
        /\.m?js$/u.test(childURL.pathname) &&
        !visited.has(childURL.href)
      )
        queue.push(childURL);
    }
  }

  throw new Error("The served development browser module graph has no separate route guard import");
}

const publicSsrHtml = new Uint8Array([
  ...new TextEncoder().encode(
    '<!doctype html><head></head><script type="module" src="/authored.js"></script>',
  ),
  0xff,
  0x80,
]);

async function withNativeSsrServer(
  run: (context: {
    readonly root: string;
    readonly controlDirectory: string;
    readonly url: URL;
    readonly running: ReturnType<typeof startEmittedServer>;
    openEvents(html: string): Promise<Awaited<ReturnType<typeof openDevelopmentEvents>>>;
    release(stage: "B" | "C" | "shutdown"): Promise<void>;
    releaseRequest(): Promise<void>;
    holder(
      stage: "B" | "C" | "shutdown",
    ): Promise<{ readonly pid: number; readonly workerPid: number }>;
    holderExited(
      stage: "B" | "C" | "shutdown",
    ): Promise<{ readonly pid: number; readonly workerPid: number }>;
  }) => Promise<void>,
  routeSource?: string,
  target: NativeSsrTestTarget = nativeSsrBunHonoTarget,
  publicHtml?: Uint8Array,
): Promise<void> {
  const root = await createNativeSsrProject(target);

  if (publicHtml) await writeFile(join(root, "public", "café #%.html"), publicHtml);

  if (routeSource) await writeFile(join(root, "src/routes/+route.ts"), routeSource);

  const controlDirectory = await createNativeSsrControlDirectory();
  const running = startEmittedServer(root, "dev", ["--conditions=development"], {
    ...Bun.env,
    HESPERIA_NATIVE_SSR_CONTROL_DIRECTORY: controlDirectory,
  });
  const events: Awaited<ReturnType<typeof openDevelopmentEvents>>[] = [];
  let url: URL | undefined;
  let bodyFailed = false;
  let bodyFailure: unknown;

  const release = async (stage: "B" | "C" | "shutdown"): Promise<void> => {
    await writeNativeSsrMarker(join(controlDirectory, `${stage}.release`), "release");
  };
  const releaseRequest = async (): Promise<void> => {
    await writeNativeSsrMarker(join(controlDirectory, "request-release"), "release");
  };
  const readHolder = async (
    stage: "B" | "C" | "shutdown",
    suffix: "worker-started" | "worker-exited",
  ) => {
    const path = join(controlDirectory, `${stage}.${suffix}.json`);

    await waitForControlFile(path);

    const data: unknown = JSON.parse(await readFile(path, "utf8"));

    if (
      data === null ||
      typeof data !== "object" ||
      !("pid" in data) ||
      typeof data.pid !== "number" ||
      !Number.isSafeInteger(data.pid) ||
      data.pid <= 0 ||
      !("workerPid" in data) ||
      typeof data.workerPid !== "number" ||
      !Number.isSafeInteger(data.workerPid) ||
      data.workerPid <= 0 ||
      data.pid === data.workerPid ||
      data.pid === process.pid ||
      data.workerPid === process.pid ||
      data.pid === running.pid ||
      data.workerPid === running.pid ||
      (suffix === "worker-exited" && (!("exitCode" in data) || data.exitCode !== 0))
    ) {
      throw new Error(`The ${stage} pipe holder reported invalid process IDs`);
    }

    if (suffix === "worker-exited")
      return { pid: data.pid, workerPid: data.workerPid, exitCode: 0 };

    return { pid: data.pid, workerPid: data.workerPid };
  };

  try {
    const serverURL = await waitForEmittedServerURL(running, "dev");

    url = serverURL;

    await run({
      root,
      controlDirectory,
      url: serverURL,
      running,
      async openEvents(html) {
        const stream = await openDevelopmentEvents(html, serverURL);

        events.push(stream);

        return stream;
      },
      release,
      releaseRequest,
      holder: (stage) => readHolder(stage, "worker-started"),
      async holderExited(stage) {
        const record = await readHolder(stage, "worker-exited");
        const statusPath = join(controlDirectory, `${stage}.worker-exit-status.json`);
        const status: unknown = JSON.parse(await readFile(statusPath, "utf8"));

        if (
          status === null ||
          typeof status !== "object" ||
          !("pid" in status) ||
          status.pid !== record.workerPid ||
          !("exitCode" in status) ||
          status.exitCode !== 0
        )
          throw new Error(`The ${stage} native worker did not record a successful actual exit`);

        await waitForProcessGone(record.workerPid);
        assertFixtureProcessAlive(record.pid, `${stage} pipe holder`);

        return record;
      },
    });
  } catch (error) {
    bodyFailed = true;
    bodyFailure = error;
  }

  const cleanupFailures: unknown[] = [];

  for (const stage of ["B", "C", "shutdown"] as const) {
    try {
      await release(stage);
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  try {
    await releaseRequest();
  } catch (error) {
    cleanupFailures.push(error);
  }

  for (const stream of events) {
    try {
      await waitWithin(
        stream.close(),
        5_000,
        "Native SSR event-stream cancellation did not settle",
      );
    } catch (error) {
      retainFixtureRoot(root);
      retainFixtureRoot(controlDirectory);
      cleanupFailures.push(error);
    }
  }

  let shutdown: Awaited<ReturnType<typeof stopEmittedServer>> | undefined;

  try {
    shutdown = await stopEmittedServer(running.child);
  } catch (error) {
    cleanupFailures.push(error);

    try {
      shutdown = await stopEmittedServer(running.child);
    } catch (retryError) {
      cleanupFailures.push(retryError);
    }
  }

  if (shutdown?.signalRequestError)
    cleanupFailures.push(
      new Error("Could not request native SSR CLI shutdown", {
        cause: shutdown.signalRequestError,
      }),
    );

  if (shutdown?.forcedCleanup)
    cleanupFailures.push(new Error("Native SSR CLI required forced process termination"));

  const childExitCode = shutdown?.exitCode ?? running.child.exitCode;

  if (childExitCode === null) {
    retainFixtureRoot(root);
    retainFixtureRoot(controlDirectory);
    running.child.unref();
    cleanupFailures.push(
      new Error(`Native SSR CLI child ${running.pid} remained active after forced cleanup`),
    );
  }

  const holderRecords = new Map<number, string>();

  for (const stage of ["B", "C", "shutdown"] as const) {
    const launchingPath = join(controlDirectory, `${stage}.worker-launching.json`);
    const startedPath = join(controlDirectory, `${stage}.worker-started.json`);
    let launchingWorkerPid: number | undefined;

    if (existsSync(launchingPath)) {
      try {
        const launching: unknown = JSON.parse(await readFile(launchingPath, "utf8"));

        if (
          launching === null ||
          typeof launching !== "object" ||
          !("workerPid" in launching) ||
          typeof launching.workerPid !== "number" ||
          !Number.isSafeInteger(launching.workerPid) ||
          launching.workerPid <= 0 ||
          launching.workerPid === process.pid ||
          launching.workerPid === running.pid
        )
          throw new Error(
            `The ${stage} pipe-holder launch record had an invalid worker process ID`,
          );

        launchingWorkerPid = launching.workerPid;
      } catch (error) {
        retainFixtureRoot(root);
        retainFixtureRoot(controlDirectory);
        cleanupFailures.push(error);
      }
    }

    if (!existsSync(startedPath)) {
      if (launchingWorkerPid !== undefined) {
        retainFixtureRoot(root);
        retainFixtureRoot(controlDirectory);
        cleanupFailures.push(
          new Error(`The ${stage} pipe holder launch has no completed process record`),
        );
      }

      continue;
    }

    try {
      const started: unknown = JSON.parse(await readFile(startedPath, "utf8"));

      if (
        started === null ||
        typeof started !== "object" ||
        !("pid" in started) ||
        typeof started.pid !== "number" ||
        !Number.isSafeInteger(started.pid) ||
        started.pid <= 0 ||
        !("workerPid" in started) ||
        typeof started.workerPid !== "number" ||
        !Number.isSafeInteger(started.workerPid) ||
        started.workerPid <= 0 ||
        started.pid === started.workerPid ||
        started.pid === process.pid ||
        started.workerPid === process.pid ||
        started.pid === running.pid ||
        started.workerPid === running.pid ||
        (launchingWorkerPid !== undefined && started.workerPid !== launchingWorkerPid)
      )
        throw new Error(`The ${stage} pipe-holder cleanup record had invalid process IDs`);

      holderRecords.set(started.pid, stage);
      holderRecords.set(started.workerPid, `${stage} worker`);
    } catch (error) {
      retainFixtureRoot(root);
      retainFixtureRoot(controlDirectory);
      cleanupFailures.push(error);
    }
  }

  for (const [pid, label] of holderRecords) {
    try {
      await waitForProcessGone(pid);
    } catch (error) {
      retainFixtureRoot(root);
      retainFixtureRoot(controlDirectory);
      cleanupFailures.push(
        new Error(`Could not confirm ${label} process ${pid} exited after its release gate`, {
          cause: error,
        }),
      );
    }
  }

  if (childExitCode !== null) {
    try {
      const [, stderr] = await waitWithin(
        Promise.all([running.stdoutTask, running.stderrTask]),
        10_000,
        "Native SSR CLI stdio did not reach EOF after process and holder retirement",
      );

      if (running.stdoutError) cleanupFailures.push(running.stdoutError);
      if (running.stderrError) cleanupFailures.push(running.stderrError);

      if (typeof stderr !== "string")
        cleanupFailures.push(new Error("Native SSR CLI stdio readers returned invalid outcomes"));
    } catch (error) {
      retainFixtureRoot(root);
      retainFixtureRoot(controlDirectory);
      cleanupFailures.push(error);
    }

    if (url) {
      try {
        await waitForEmittedListenerClose(url);
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    if (childExitCode !== 0)
      cleanupFailures.push(
        new Error(
          `Native SSR CLI exited with code ${childExitCode}\nstdout:\n${running.stdout}\nstderr:\n${running.stderr}`,
        ),
      );
  }

  if (bodyFailed && cleanupFailures.length)
    throw new AggregateError(
      [bodyFailure, ...cleanupFailures],
      "Native SSR test and cleanup failed",
      { cause: bodyFailure },
    );

  if (bodyFailed) throw bodyFailure;

  if (cleanupFailures.length)
    throw new AggregateError(cleanupFailures, "Native SSR test cleanup failed");

  expect(childExitCode).not.toBeNull();
}

async function withNativeLoadHolderProjectServer(
  run: (context: {
    readonly root: string;
    readonly controlDirectory: string;
    readonly stageRoot: string;
    readonly url: URL;
    arm(): Promise<void>;
    waitForBridge(): Promise<NativeLoadHolderObservation>;
    requestClose(): Promise<void>;
    waitForCloseCalled(): Promise<void>;
    probeClose(): Promise<void>;
    waitForCloseProbeResult(): Promise<unknown>;
    waitForCloseOutcome(): Promise<unknown>;
    release(): Promise<void>;
  }) => Promise<void>,
  expectedExitCode = 0,
): Promise<void> {
  const root = await createNativeSsrProject(nativeSsrBunHonoTarget);
  const controlDirectory = await createNativeSsrControlDirectory();
  const stageRoot = join(controlDirectory, "native-load-staging");
  const observerPath = join(controlDirectory, "native-load-holder-observer.mjs");
  const harnessPath = join(controlDirectory, "native-load-holder-server.mjs");

  await mkdir(stageRoot);
  await writeFile(observerPath, nativeLoadHolderObserverSource);
  await writeFile(
    harnessPath,
    nativeLoadHolderServerHarnessSource(pathToFileURL(emittedToolingServer).href),
  );

  const child = Bun.spawn([process.execPath, "--conditions=development", harnessPath], {
    cwd: root,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...Bun.env,
      HESPERIA_NATIVE_SSR_CONTROL_DIRECTORY: controlDirectory,
      HESPERIA_NATIVE_SSR_STAGE_ROOT: stageRoot,
      TEMP: stageRoot,
      TMP: stageRoot,
      TMPDIR: stageRoot,
      BUN_TMPDIR: stageRoot,
    },
  });
  const stdoutTask = new Response(child.stdout).text();
  const stderrTask = new Response(child.stderr).text();
  const readyPath = join(controlDirectory, "native-load-holder-server-ready.json");
  const failurePath = join(controlDirectory, "native-load-holder-server-failure.json");
  const closeRequestPath = join(controlDirectory, "native-load-holder-server-close-request");
  const closeCalledPath = join(controlDirectory, "native-load-holder-server-close-called");
  const closeProbePath = join(controlDirectory, "native-load-holder-server-close-probe");
  const closeProbeResultPath = join(
    controlDirectory,
    "native-load-holder-server-close-probe-result.json",
  );
  const closeOutcomePath = join(controlDirectory, "native-load-holder-server-close-outcome.json");
  const bridgeArmedPath = join(controlDirectory, "native-load-holder-armed");
  const bridgeArmedAckPath = join(controlDirectory, "native-load-holder-armed-ack");
  const bridgeStartedPath = join(controlDirectory, "native-load-holder-started.json");
  const bridgeReleasePath = join(controlDirectory, "native-load-holder-release");
  const bridgeResumedPath = join(controlDirectory, "native-load-holder-resumed");
  let bodyFailed = false;
  let bodyFailure: unknown;
  let startupFailureReported = false;

  const writeOnce = async (path: string, contents: string): Promise<void> => {
    if (!existsSync(path)) await writeNativeSsrMarker(path, contents);
  };
  const release = async (): Promise<void> => {
    await writeOnce(bridgeReleasePath, "released");

    if (existsSync(bridgeStartedPath) && !existsSync(bridgeResumedPath))
      await waitForControlFile(bridgeResumedPath);
  };
  const requestClose = async (): Promise<void> => {
    await writeOnce(closeRequestPath, "close");
  };
  const probeClose = async (): Promise<void> => {
    await writeOnce(closeProbePath, "probe");
  };
  const readJson = async (path: string): Promise<unknown> => {
    await waitForControlFile(path);

    return JSON.parse(await readFile(path, "utf8")) as unknown;
  };

  try {
    try {
      await waitForControlFile(readyPath);
    } catch (error) {
      if (existsSync(failurePath)) {
        startupFailureReported = true;
        throw new Error(
          `Native load holder server failed to start: ${await readFile(failurePath, "utf8")}`,
          {
            cause: error,
          },
        );
      }

      throw error;
    }

    const ready: unknown = JSON.parse(await readFile(readyPath, "utf8"));

    if (
      ready === null ||
      typeof ready !== "object" ||
      Array.isArray(ready) ||
      !("url" in ready) ||
      typeof ready.url !== "string"
    )
      throw new Error("The native load holder server wrote an invalid ready receipt");

    await run({
      root,
      controlDirectory,
      stageRoot,
      url: new URL(ready.url),
      async arm() {
        await writeOnce(bridgeArmedPath, "armed");
        await waitForControlFile(bridgeArmedAckPath);
      },
      async waitForBridge() {
        await waitForControlFile(bridgeStartedPath);
        retainFixtureRoot(controlDirectory);
        retainFixtureRoot(root);

        const value: unknown = JSON.parse(await readFile(bridgeStartedPath, "utf8")) as unknown;

        if (
          value === null ||
          typeof value !== "object" ||
          Array.isArray(value) ||
          !("specifier" in value) ||
          typeof value.specifier !== "string" ||
          !("filename" in value) ||
          typeof value.filename !== "string" ||
          !("stageDirectory" in value) ||
          typeof value.stageDirectory !== "string" ||
          !("sha256" in value) ||
          typeof value.sha256 !== "string" ||
          !("byteLength" in value) ||
          typeof value.byteLength !== "number"
        )
          throw new Error("The native load holder observer wrote an invalid bridge receipt");

        return value as NativeLoadHolderObservation;
      },
      requestClose,
      async waitForCloseCalled() {
        await waitForControlFile(closeCalledPath);
      },
      probeClose,
      waitForCloseProbeResult: () => readJson(closeProbeResultPath),
      waitForCloseOutcome: () => readJson(closeOutcomePath),
      release,
    });
  } catch (error) {
    bodyFailed = true;
    bodyFailure = error;
  }

  const cleanupFailures: unknown[] = [];

  for (const operation of [release, requestClose, probeClose])
    try {
      await operation();
    } catch (error) {
      cleanupFailures.push(error);
    }

  if (child.exitCode === null && !existsSync(closeOutcomePath) && !existsSync(failurePath))
    try {
      await waitForControlFile(closeOutcomePath, 15_000);
    } catch (error) {
      cleanupFailures.push(error);
    }

  const hasRetainedNativeLifetimeError = (value: unknown): boolean => {
    if (value === null || typeof value !== "object") return false;

    if (
      "name" in value &&
      value.name === "NativeModuleLifetimeError" &&
      "message" in value &&
      value.message === "Captured native module ownership is incomplete; staging is retained"
    )
      return true;

    if ("cause" in value && hasRetainedNativeLifetimeError(value.cause)) return true;

    if ("errors" in value && Array.isArray(value.errors))
      return value.errors.some(hasRetainedNativeLifetimeError);

    return false;
  };

  if (existsSync(closeOutcomePath))
    try {
      const closeOutcome: unknown = JSON.parse(await readFile(closeOutcomePath, "utf8"));

      if (
        closeOutcome !== null &&
        typeof closeOutcome === "object" &&
        "error" in closeOutcome &&
        hasRetainedNativeLifetimeError(closeOutcome.error)
      ) {
        retainFixtureRoot(controlDirectory);
        retainFixtureRoot(root);
      }
    } catch (error) {
      retainFixtureRoot(controlDirectory);
      retainFixtureRoot(root);
      cleanupFailures.push(error);
    }

  let childExitCode = child.exitCode;

  if (childExitCode === null) {
    try {
      const outcome = await waitForEmittedExit(child.exited, 15_000);

      if (outcome.kind === "exit") childExitCode = outcome.exitCode;
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  if (childExitCode === null) {
    retainFixtureRoot(root);
    retainFixtureRoot(controlDirectory);
    cleanupFailures.push(new Error("The native load holder child did not exit after release"));

    try {
      child.kill("SIGKILL");
    } catch (error) {
      cleanupFailures.push(error);
    }

    try {
      const forcedOutcome = await waitForEmittedExit(child.exited, 5_000);

      if (forcedOutcome.kind === "exit") childExitCode = forcedOutcome.exitCode;
      else
        try {
          child.unref();
        } catch (error) {
          cleanupFailures.push(error);
        }
    } catch (error) {
      cleanupFailures.push(error);

      try {
        child.unref();
      } catch (unrefError) {
        cleanupFailures.push(unrefError);
      }
    }
  }

  let output: readonly [string, string] | undefined;

  try {
    output = await waitWithin(
      Promise.all([stdoutTask, stderrTask]),
      10_000,
      "Native load holder child stdio did not reach EOF",
    );
  } catch (error) {
    cleanupFailures.push(error);
  }

  if (bodyFailed) {
    const phases = output?.[1]
      .split(/\r?\n/u)
      .filter((line) => line.startsWith("Native load holder phase: "));

    if (phases?.length) cleanupFailures.push(new Error(phases[phases.length - 1]));

    if (!startupFailureReported && existsSync(failurePath))
      try {
        const lateFailure = (await readFile(failurePath, "utf8")).slice(0, 4_096);

        cleanupFailures.push(new Error("Native load holder child reported: " + lateFailure));
      } catch (error) {
        cleanupFailures.push(error);
      }
  }

  if (childExitCode !== expectedExitCode) {
    cleanupFailures.push(
      new Error(
        `Native load holder child exited with code ${childExitCode}; expected ${expectedExitCode}\nstdout:\n${output?.[0] ?? ""}\nstderr:\n${output?.[1] ?? ""}`,
      ),
    );
  }

  if (bodyFailed && cleanupFailures.length)
    throw new AggregateError(
      [bodyFailure, ...cleanupFailures],
      "Native load holder assertion and child cleanup failed",
      { cause: bodyFailure },
    );

  if (bodyFailed) throw bodyFailure;

  if (cleanupFailures.length)
    throw new AggregateError(cleanupFailures, "Native load holder child cleanup failed");
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await unlinkFrameworkPackages(root);

    for (const path of extraFixtureLinks.get(root) ?? []) await unlink(path);

    extraFixtureLinks.delete(root);

    await rm(root, { recursive: true, force: true });
  }
});

describe("project commands", () => {
  test.each([
    ["hesperia.config.json", "{}"],
    ["hesperia.config.ts", "export default {};"],
  ])("targetless production rejects %s before touching a capture", async (filename, config) => {
    const root = await temporaryProject();
    const output = join(root, ".hesperia", "build");
    const capture = "33333333-3333-3333-3333-333333333333";
    const assets = join(output, ".captures", capture, "assets");
    const asset = join(assets, "retained.bin");
    const retained = new Uint8Array([0, 255, 13, 10, 42]);

    await mkdir(assets, { recursive: true });
    await writeFile(asset, retained);
    await writeFile(join(root, filename), config);

    const projectApi =
      filename === "hesperia.config.ts"
        ? await import("@hesperia/tooling")
        : { prepareBuild, ProjectError };
    const error = await captureRejection(projectApi.prepareBuild(root));

    expect(error).toBeInstanceOf(projectApi.ProjectError);
    expect((error as ProjectError).message).toContain(
      "Production builds require an explicit target",
    );
    expect(new Uint8Array(await readFile(asset))).toStrictEqual(retained);
    expect(existsSync(join(output, "hesperia-build.json"))).toBe(false);
  });

  test("browser/static admission distinguishes missing constraints from an unsupported plan", async () => {
    const root = await browserStaticProject("src/routes");
    const missing = await captureRejection(prepareBuild(root));

    expect(missing).toBeInstanceOf(ProjectError);
    expect(missing).toMatchObject({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "HES-ROUTE-PLAN",
          filename: join(root, "src/routes/+page.tsx"),
          message: expect.stringContaining("missing-constraint (clientRender)"),
        }),
      ]),
    });

    const route = join(root, "src/routes/+route.ts");

    await writeFile(
      route,
      `import { route } from "hesperia/routing";
export default route({ render: {
  clientRender: "required", ssr: "forbidden", stream: "forbidden",
  ssg: "required", hydration: "forbidden",
} });`,
    );
    const unsupported = await captureRejection(prepareBuild(root));

    expect(unsupported).toBeInstanceOf(ProjectError);
    expect(unsupported).toMatchObject({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "HES-ROUTE-PLAN",
          filename: route,
          message: expect.stringContaining("no-supported-plan"),
        }),
      ]),
    });
  });

  test("browser/static admission rejects conflicting inherited route constraints", async () => {
    const root = await browserStaticProject("src/routes/child");
    const parent = join(root, "src/routes/+route.ts");
    const nested = join(root, "src/routes/child/+route.ts");
    const child = `import { route } from "hesperia/routing"; export default route({ render: { clientRender: "forbidden" } });`;

    await writeBrowserStaticPolicy(root);
    await writeFile(nested, child);
    const failure = await captureRejection(prepareBuild(root));

    if (!(failure instanceof ProjectError)) throw failure;
    const conflict = failure.diagnostics.find(
      (item) => item.code === "HES-ROUTE-PLAN" && item.filename === nested,
    );
    const required = (await readFile(parent, "utf8")).indexOf('"required"');
    const forbidden = child.indexOf('"forbidden"');

    expect(conflict?.message).toContain("required-forbidden-conflict (clientRender)");
    expect(conflict?.message).toContain(
      `required at ${parent}:${required}-${required + '"required"'.length}`,
    );
    expect(conflict?.message).toContain(
      `forbidden at ${nested}:${forbidden}-${forbidden + '"forbidden"'.length}`,
    );

    await writeFile(nested, child.replace('"forbidden"', '"required"'));
    const repaired = await prepareBuild(root);

    expect(repaired.diagnostics).toStrictEqual([]);
    expect(repaired.control.productionTarget.descriptorIdentity).toBe(
      "hesperia.target/browser-static/1",
    );
  });

  test.each(
    ["json", "ts"].flatMap((format) =>
      [
        {
          name: "missing target",
          target: undefined,
          message: "missing-production-target:",
        },
        {
          name: "browser/static app-only output",
          target: { version: 1, runtime: "browser", profile: "static" },
          message: "Production route admission failed",
          appOnly: true,
        },
      ].map((entry) => ({ ...entry, format })),
    ),
  )("refuses $name before capture cleanup through $format configuration", async (entry) => {
    const root = await temporaryProject();
    const output = join(root, ".hesperia", "build");
    const capture = "33333333-3333-3333-3333-333333333333";
    const assets = join(output, ".captures", capture, "assets");
    const retained = new Uint8Array([0, 255, 13, 10, 42]);
    const configuration = entry.target === undefined ? {} : { target: entry.target };
    const source = JSON.stringify(configuration);

    await mkdir(assets, { recursive: true });

    await writeFile(join(assets, "retained.bin"), retained);

    await writeFile(
      join(root, `hesperia.config.${entry.format}`),
      entry.format === "ts" ? `export default ${source};` : source,
    );

    if ("appOnly" in entry && entry.appOnly) {
      await mkdir(join(root, "src/routes"), { recursive: true });

      await writeFile(
        join(root, "app.tsx"),
        "export default function App() { return <html><head></head><body>App only</body></html>; }",
      );

      await writeFile(
        join(root, "src/routes/+route.ts"),
        'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
      );
    }

    const projectApi =
      entry.format === "ts" ? await import("@hesperia/tooling") : { prepareBuild, ProjectError };
    const error = await captureRejection(projectApi.prepareBuild(root));

    expect(error).toBeInstanceOf(projectApi.ProjectError);

    expect(error).toMatchObject({ message: expect.stringContaining(entry.message) });

    if ("appOnly" in entry && entry.appOnly)
      expect(error).toMatchObject({
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "HES-ROUTE-PLAN",
            filename: join(root, "app.tsx"),
            message: expect.stringContaining("app-only document routing is not implemented"),
          }),
        ]),
      });

    expect(new Uint8Array(await readFile(join(assets, "retained.bin")))).toStrictEqual(retained);

    expect(await readdir(join(output, ".captures"))).toStrictEqual([capture]);

    expect(existsSync(join(output, "hesperia-build.json"))).toBe(false);
  });

  test.each([
    {
      name: "Node/fetch",
      format: "json",
      target: { version: 1, runtime: "node", profile: "fetch" },
      descriptorIdentity: "hesperia.target/node-fetch/1",
      delivery: "complete",
      stream: "forbidden",
      pageVersion: 1,
    },
    {
      name: "Node/fetch",
      format: "ts",
      target: { version: 1, runtime: "node", profile: "fetch" },
      descriptorIdentity: "hesperia.target/node-fetch/1",
      delivery: "progressive",
      stream: "optional",
      pageVersion: 2,
    },
    {
      name: "Bun/Hono",
      format: "json",
      target: { version: 1, runtime: "bun", profile: "hono" },
      descriptorIdentity: "hesperia.target/bun-hono/1",
      delivery: "complete",
      stream: "forbidden",
      pageVersion: 1,
    },
    {
      name: "Bun/H3",
      format: "json",
      target: { version: 1, runtime: "bun", profile: "h3" },
      descriptorIdentity: "hesperia.target/bun-h3/1",
      delivery: "complete",
      stream: "forbidden",
      pageVersion: 1,
    },
    {
      name: "Bun/Hono",
      format: "ts",
      target: { version: 1, runtime: "bun", profile: "hono" },
      descriptorIdentity: "hesperia.target/bun-hono/1",
      delivery: "progressive",
      stream: "optional",
      pageVersion: 2,
    },
    {
      name: "Bun/H3",
      format: "ts",
      target: { version: 1, runtime: "bun", profile: "h3" },
      descriptorIdentity: "hesperia.target/bun-h3/1",
      delivery: "progressive",
      stream: "optional",
      pageVersion: 2,
    },
  ])("captures $name $delivery output from public $format configuration", async (entry) => {
    const root = await temporaryProject(false);

    await linkFrameworkPackages(root, { hosting: true });

    await mkdir(join(root, "src/routes"), { recursive: true });

    const config = JSON.stringify({ target: entry.target });

    await writeFile(
      join(root, `hesperia.config.${entry.format}`),
      entry.format === "ts" ? `export default ${config};` : config,
    );

    await writeFile(
      join(root, "app.tsx"),
      `import type { Component, Rendered } from "hesperia";

export default function App(props: Component.Props<{ children: Rendered }>) {
  return (
    <html lang="en">
      <head><title>Captured server route</title></head>
      <body>{props.children()}</body>
    </html>
  );
}`,
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      `import { route } from "hesperia/routing";

export default route({
  render: {
    clientRender: "required",
    ssr: "required",
    stream: ${JSON.stringify(entry.stream)},
    ssg: "forbidden",
    hydration: "required",
  },
});`,
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Captured server route</main>; }",
    );

    const projectApi =
      entry.format === "ts" ? await import("@hesperia/tooling") : { prepareBuild, writeBuild };
    const prepared = await projectApi.prepareBuild(root);

    if (prepared.buildKind !== "production-server-v3" || prepared.control.kind !== "server")
      throw new Error("The native target must produce a captured server build");

    expect(prepared.control.productionTarget.descriptorIdentity).toBe(entry.descriptorIdentity);
    expect(prepared.control.productionTarget.declaration).toStrictEqual(entry.target);
    expect(prepared.hosting.serverPages).toHaveLength(1);
    expect(prepared.hosting.serverPages[0]).toMatchObject({
      version: entry.pageVersion,
      projection: {
        producer: "ssr",
        activation: "hydrate",
        delivery: entry.delivery,
        hydrationMismatch: "client-remount",
      },
    });
    expect(Object.hasOwn(prepared.hosting.serverPages[0]!, "progressivePolicy")).toBe(
      entry.delivery === "progressive",
    );

    const output = await projectApi.writeBuild(root, prepared);
    const captured = await readTargetedBuild(output);

    if (!isTargetedServerReadback(captured))
      throw new Error("The public reader must return the captured server target");

    expect(captured.control.productionTarget.descriptorIdentity).toBe(entry.descriptorIdentity);
    expect(captured.control.productionTarget.declaration).toStrictEqual(entry.target);
    expect(captured.inventory.hosting.serverPages).toHaveLength(1);
    expect(captured.inventory.hosting.serverPages[0]).toMatchObject({
      version: entry.pageVersion,
      projection: {
        producer: "ssr",
        activation: "hydrate",
        delivery: entry.delivery,
        hydrationMismatch: "client-remount",
      },
    });
    expect(Object.hasOwn(captured.inventory.hosting.serverPages[0]!, "progressivePolicy")).toBe(
      entry.delivery === "progressive",
    );
  });

  test("checks own entries without selecting SSG or trusting assertions", async () => {
    const routeSource = await readFile(join(nativeSsrFixture, "src/routes/+route.ts"), "utf8");
    const closing = "\n});\n";

    if (!routeSource.endsWith(closing))
      throw new Error("The native route fixture no longer ends with its checked route call");

    const withEntries = (expression: string): string =>
      routeSource.slice(0, -closing.length) + "\n  entries: " + expression + "," + closing;

    await withNativeEmissionObservation(async (observation) => {
      const ordinary = await createNativeRouteLoadProject(
        withEntries(
          'async (): Promise<readonly { params: {}; search: {}; inputs: {} }[]> => { throw new Error("SSR must not enumerate entries"); }',
        ),
      );
      const prepared = await prepareBuild(ordinary.root);

      if (prepared.buildKind !== "production-server-v3")
        throw new Error("An entries declaration must preserve the actual SSR producer selection");

      expect(prepared.hosting.serverPages[0]).toMatchObject({
        projection: { producer: "ssr", activation: "hydrate", delivery: "complete" },
      });

      observation.reset();

      const asserted = await createNativeRouteLoadProject(withEntries("(() => []) as never"));
      const failure = await captureRejection(prepareBuild(asserted.root));

      if (!(failure instanceof ProjectError))
        throw new Error(
          "An asserted synchronous entries callback must fail native declaration qualification",
        );

      expect(failure.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: expect.stringMatching(/^HES-(?:ROUTE|STATIC)-ENTRIES$/u),
            severity: "error",
            filename: asserted.routeFilename,
          }),
        ]),
      );
      expect(observation.preparations).toHaveLength(0);
      expect(observation.passes).toHaveLength(0);
      expect(observation.emitted).toHaveLength(0);
    });
  }, 240_000);

  test("Bun/H3 rejects an SSG-only route under its request-time target", async () => {
    const routeSource = [
      'import { route } from "hesperia/routing";',
      "",
      "export default route({",
      "  render: {",
      '    clientRender: "forbidden",',
      '    ssr: "forbidden",',
      '    stream: "forbidden",',
      '    ssg: "required",',
      '    hydration: "forbidden",',
      "  },",
      "});",
      "",
    ].join("\n");
    const { root, routeFilename } = await createNativeRouteLoadProject(routeSource, "h3");
    const error = await captureRejection(prepareBuild(root));

    expect(error).toBeInstanceOf(ProjectError);
    expect(error).toMatchObject({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "HES-ROUTE-PLAN",
          severity: "error",
          filename: routeFilename,
        }),
      ]),
    });
  });

  test.each([{ configurationKind: "json" as const }, { configurationKind: "typescript" as const }])(
    "publishes a static page through the public build reader with $configurationKind configuration",
    async ({ configurationKind }) => {
      const routeSource = [
        'import { route } from "hesperia/routing";',
        "",
        "export default route({",
        "  render: {",
        '    clientRender: "forbidden",',
        '    ssr: "forbidden",',
        '    stream: "forbidden",',
        '    ssg: "required",',
        '    hydration: "forbidden",',
        "  },",
        "});",
        "",
      ].join("\n");
      const project = await createNativeRouteLoadProject(routeSource);

      const configurationPath = join(
        project.root,
        configurationKind === "json" ? "hesperia.config.json" : "hesperia.config.ts",
      );

      if (configurationKind === "typescript") {
        await rm(join(project.root, "hesperia.config.json"), { force: true });
        await writeFile(
          configurationPath,
          'export default { target: { version: 1, runtime: "bun", profile: "hono" } };\n',
        );
      }

      const configurationBytes = await readFile(configurationPath);
      const configurationText = configurationBytes.toString("utf8");
      const configurationBytesBase64 = configurationBytes.toString("base64");
      const configurationSha256 = createHash("sha256").update(configurationBytes).digest("hex");
      const pageSource = [
        'import type { StaticPage } from "hesperia";',
        'import { nativeSsrState } from "../../native-ssr-state";',
        "",
        "function isPlainDataRecord(value: unknown): boolean {",
        '  if (typeof value !== "object" || value === null) return false;',
        "",
        "  const prototype = Object.getPrototypeOf(value);",
        "  if (prototype !== Object.prototype && prototype !== null) return false;",
        "",
        "  return Reflect.ownKeys(value).every((key) => {",
        '    if (typeof key !== "string") return false;',
        "",
        "    const descriptor = Object.getOwnPropertyDescriptor(value, key);",
        '    return descriptor !== undefined && "value" in descriptor;',
        "  });",
        "}",
        "",
        'export default function Page(props: StaticPage.Props<"/", {}>) {',
        "  const plainParams = isPlainDataRecord(props.params);",
        "  const plainInputs = isPlainDataRecord(props.inputs);",
        '  const hasQueryParams = "queryParams" in props;',
        "",
        "  return (",
        "    <main>",
        "      Static {nativeSsrState.revision};paramsPlain={String(plainParams)};inputsPlain={String(plainInputs)};queryParams={String(hasQueryParams)}",
        "    </main>",
        "  );",
        "}",
        "",
      ].join("\n");

      await writeFile(join(project.root, "src/routes/+page.tsx"), pageSource);

      const tooling = await import("@hesperia/tooling");
      const hosting = await import("@hesperia/hosting");
      const prepared = await tooling.prepareBuild(project.root);

      if (prepared.buildKind !== "production-static-v1")
        throw new Error("The Bun/Hono static target must produce the static build arm");

      expect(prepared.hosting.staticPages).toHaveLength(1);

      expect(prepared.hosting).not.toHaveProperty("startupAsset");

      const staticPage = prepared.hosting.staticPages[0];

      if (!staticPage) throw new Error("The static build has no selected page record");

      const path = "pages/" + staticPage.variantId + ".html";

      expect(staticPage).toMatchObject({
        logicalPathname: "/",
        path,
      });

      expect(staticPage).not.toHaveProperty("resumeAsset");

      const blob = prepared.staticFiles.get(path);

      if (!blob) throw new Error("The static build has no bytes for its selected page record");

      const html = await blob.text();

      expect(staticPage.sha256).toBe(createHash("sha256").update(html, "utf8").digest("hex"));

      expect(html).toContain("Static A");

      expect(html).toContain("paramsPlain=true");

      expect(html).toContain("inputsPlain=true");

      expect(html).toContain("queryParams=false");

      expect(html).not.toContain("data-hesperia-resume");

      expect(html).not.toContain("/_hesperia/startup.js");

      const qualification = prepared.hosting.privateQualification;

      expect(qualification.serverClosure.target).toBe("server");

      expect(qualification.resumeClosure.target).toBe("resume");

      expect(qualification.resumeClosure.evidenceRef).toBe(qualification.serverClosure.evidenceRef);

      const evidencePath = qualification.serverClosure.evidenceRef;

      expect(prepared.hosting.serverArtifacts).toContainEqual(
        expect.objectContaining({ path: evidencePath }),
      );

      const evidenceBlob = prepared.serverFiles.get(evidencePath);

      if (!evidenceBlob) throw new Error("The private qualification evidence bytes are missing");

      const evidenceText = await evidenceBlob.text();

      expect(evidenceText.length).toBeGreaterThan(0);

      expect(prepared.publicFiles.has("/" + evidencePath)).toBe(false);

      expect(prepared.staticFiles.has(evidencePath)).toBe(false);

      type CapturedConfigurationSourceText = {
        readonly filename: string;
        readonly source: string;
        readonly sourceDigest: string;
        readonly bytesBase64: string;
        readonly importObservation?: {
          readonly url: string;
          readonly firstReadByProjectGuard: boolean;
          readonly bytesUnchangedAfterImport: boolean;
          readonly evaluatedModuleBytes: "unobserved";
          readonly transitiveImportGraph: "not-captured";
        };
      };
      type CapturedConfigurationSource = {
        readonly kind: "json" | "typescript";
        readonly source?: CapturedConfigurationSourceText;
      };
      type CapturedConfigurationSourceProjection = CapturedConfigurationSourceText & {
        readonly kind: "json" | "typescript";
      };
      const evidence = JSON.parse(evidenceText) as {
        readonly inputSelection: {
          readonly configurationSource: CapturedConfigurationSource;
          readonly configSources: readonly CapturedConfigurationSourceProjection[];
          readonly inputSelectionEvidence: {
            readonly configurationSource: CapturedConfigurationSource;
          };
        };
        readonly targets: {
          readonly server: unknown;
          readonly resume: unknown;
        };
      };
      const configurationSource = evidence.inputSelection.configurationSource;

      expect(configurationSource.kind).toBe(configurationKind);

      const capturedSource = configurationSource.source;

      if (!capturedSource)
        throw new Error("The generated native input selection has no configuration source bytes");

      expect(resolve(project.root, capturedSource.filename)).toBe(configurationPath);

      expect(capturedSource.source).toBe(configurationText);

      expect(capturedSource.bytesBase64).toBe(configurationBytesBase64);

      expect(capturedSource.sourceDigest).toBe(configurationSha256);

      expect(evidence.inputSelection.inputSelectionEvidence.configurationSource).toStrictEqual(
        configurationSource,
      );

      expect(evidence.inputSelection.configSources).toStrictEqual([
        { ...capturedSource, kind: configurationKind },
      ]);

      if (configurationKind === "typescript") {
        const importObservation = capturedSource.importObservation;

        if (!importObservation)
          throw new Error("The TypeScript source capture has no import observation");

        expect(typeof importObservation.firstReadByProjectGuard).toBe("boolean");

        expect(importObservation.bytesUnchangedAfterImport).toBe(true);

        expect(importObservation.evaluatedModuleBytes).toBe("unobserved");

        expect(importObservation.transitiveImportGraph).toBe("not-captured");
      }

      const digest = (value: unknown): string => {
        const serialized = JSON.stringify(value);

        if (serialized === undefined)
          throw new Error("The private closure target is not JSON data");

        return "sha256-" + createHash("sha256").update(serialized).digest("hex");
      };

      expect(qualification.serverClosure.resolverGraphDigest).toBe(digest(evidence.targets.server));

      expect(qualification.resumeClosure.resolverGraphDigest).toBe(digest(evidence.targets.resume));

      const output = await tooling.writeBuild(project.root, prepared);
      const captured = await hosting.readTargetedBuild(output);

      if (!("staticFiles" in captured.inventory))
        throw new Error("The public Hosting reader did not return static page bytes");

      expect(captured.inventory.hosting.staticPages).toStrictEqual(prepared.hosting.staticPages);

      expect(captured.inventory.hosting.privateQualification).toStrictEqual(qualification);

      expect(await captured.inventory.serverFiles.get(evidencePath)!.text()).toBe(evidenceText);

      expect([...captured.inventory.staticFiles.keys()]).toStrictEqual([path]);

      expect(await captured.inventory.staticFiles.get(path)!.text()).toBe(html);
    },
    240_000,
  );

  test("publishes one declared SSG entry through the public build reader", async () => {
    const project = await createDeclaredStaticEntriesProject();

    const prepared = await prepareBuild(project.root);

    if (prepared.buildKind !== "production-static-v1")
      throw new Error("The declared one-row route must produce the static build arm");

    expect(prepared.hosting.staticPages).toHaveLength(1);

    const staticPage = prepared.hosting.staticPages[0];

    if (!staticPage) throw new Error("The static build has no declared page record");

    const path = "pages/" + staticPage.variantId + ".html";

    expect(staticPage).toMatchObject({
      logicalPathname: "/",
      path,
    });

    const htmlBlob = prepared.staticFiles.get(path);

    if (!htmlBlob) throw new Error("The declared static page has no output bytes");

    const html = await htmlBlob.text();

    expect(staticPage.sha256).toBe(createHash("sha256").update(html, "utf8").digest("hex"));

    expect(html).toContain("message-from-captured-helper");

    expect(html).not.toContain("data-hesperia-resume");

    expect(html).not.toContain("/_hesperia/startup.js");

    const qualification = prepared.hosting.privateQualification;

    expect(qualification.serverClosure.target).toBe("server");

    expect(qualification.resumeClosure.target).toBe("resume");

    expect(qualification.resumeClosure.evidenceRef).toBe(qualification.serverClosure.evidenceRef);

    const evidencePath = qualification.serverClosure.evidenceRef;

    expect(prepared.hosting.serverArtifacts).toContainEqual(
      expect.objectContaining({ path: evidencePath }),
    );

    const evidenceBlob = prepared.serverFiles.get(evidencePath);

    if (!evidenceBlob) throw new Error("The private qualification evidence bytes are missing");

    const evidenceText = await evidenceBlob.text();

    expect(evidenceText.length).toBeGreaterThan(0);

    expect(prepared.publicFiles.has("/" + evidencePath)).toBe(false);

    expect(prepared.staticFiles.has(evidencePath)).toBe(false);

    const output = await writeBuild(project.root, prepared);
    const captured = await readTargetedBuild(output);

    if (!("staticFiles" in captured.inventory) || !("serverFiles" in captured.inventory))
      throw new Error(
        "The public Hosting reader did not return static page and private evidence bytes",
      );

    expect(captured.inventory.hosting.staticPages).toStrictEqual(prepared.hosting.staticPages);

    expect(captured.inventory.hosting.privateQualification).toStrictEqual(qualification);

    const capturedEvidence = captured.inventory.serverFiles.get(evidencePath);

    if (!capturedEvidence) throw new Error("The public reader omitted private qualification bytes");

    expect(await capturedEvidence.text()).toBe(evidenceText);

    expect([...captured.inventory.staticFiles.keys()]).toStrictEqual([path]);

    const capturedHtml = captured.inventory.staticFiles.get(path);

    if (!capturedHtml) throw new Error("The public reader omitted the declared page bytes");

    expect(await capturedHtml.text()).toBe(html);
  }, 240_000);

  test("rejects entries capture joined to the first discovery session", async () => {
    const project = await createDeclaredStaticEntriesProject();

    await withNativeEmissionObservation(async (observation) => {
      let interceptionCount = 0;
      let captureFailure: unknown;

      observation.capturePreparedStaticEntriesInterceptor = async (original, arguments_) => {
        interceptionCount += 1;
        const discovery = observation.passes[0];
        const preRow = observation.passes[1];

        if (!discovery || !preRow)
          throw new Error(
            "The actual static Project did not retain discovery and pre-row emissions",
          );

        if (arguments_[0] !== preRow.session || arguments_[1] !== preRow.handle)
          throw new Error("The entries capture did not receive its actual pre-row prepared handle");

        if (discovery.session === preRow.session || discovery.handle === preRow.handle)
          throw new Error("The discovery and pre-row prepared emissions are not distinct");

        try {
          return await original(discovery.session, arguments_[1], arguments_[2]);
        } catch (reason) {
          captureFailure = reason;
          throw reason;
        }
      };

      const failure = await captureRejection(prepareBuild(project.root));

      expect(interceptionCount).toBe(1);

      expect(captureFailure).toMatchObject({
        message: "Prepared native emission is invalid, inactive, changed, or consumed",
      });

      expect(failure).toBeInstanceOf(Error);

      expect(existsSync(join(project.root, ".hesperia", "build"))).toBe(false);
    });
  }, 240_000);

  test.each([
    { name: "importer namespace", target: "importer" },
    { name: "callback pointer", target: "callback" },
  ])(
    "rejects a substituted entries $name before starting the public build",
    async ({ target }) => {
      const project = await createDeclaredStaticEntriesProject();

      await withNativeEmissionObservation(async (observation) => {
        let interceptionCount = 0;
        let guardFailure: unknown;
        const replacementCallback = (): unknown => Promise.resolve([]);

        observation.assertCapturedStaticEntriesNamespacesInterceptor = (original, arguments_) => {
          const [compilation, capture, source] = arguments_;
          const changedSource =
            target === "importer"
              ? {
                  ...source,
                  routeImporterNamespace: {
                    ...source.routeImporterNamespace,
                    entries: replacementCallback,
                  },
                }
              : { ...source, entriesCallback: replacementCallback };

          interceptionCount += 1;

          try {
            return original(compilation, capture, changedSource);
          } catch (reason) {
            guardFailure = reason;
            throw reason;
          }
        };

        const failure = await captureRejection(prepareBuild(project.root));

        expect(interceptionCount).toBe(1);

        expect(guardFailure).toMatchObject({
          message: "The loaded entries namespaces do not retain the actual own callback",
        });

        expect(failure).toBeInstanceOf(Error);

        expect(existsSync(join(project.root, ".hesperia", "build"))).toBe(false);
      });
    },
    240_000,
  );

  test("rejects a changed pre-row importer CompileResult before public build publication", async () => {
    const project = await createDeclaredStaticEntriesProject();

    await withNativeEmissionObservation(async (observation) => {
      let interceptionCount = 0;
      let guardFailure: unknown;

      observation.capturedStaticEntriesEmissionInterceptor = (original, arguments_) => {
        const [compilation, capture] = arguments_;
        const captureCall = observation.staticEntriesCaptures[0];

        if (!captureCall) throw new Error("The actual prepared entries capture was not retained");

        const preRow = observation.passes[1];

        if (!preRow || captureCall.prepared !== preRow.handle)
          throw new Error(
            "The emitted entries source does not belong to the pre-row prepared handle",
          );

        const modules = compilation.modules;

        if (!(modules instanceof Map))
          throw new Error("The actual emitted CompileResult map is not Map storage");

        const importerResult = modules.get(captureCall.input.importerFilename);

        if (!importerResult)
          throw new Error("The actual emitted entries importer CompileResult is absent");

        modules.set(captureCall.input.importerFilename, {
          ...importerResult,
          code: importerResult.code + "\n",
        });
        interceptionCount += 1;

        try {
          return original(compilation, capture);
        } catch (reason) {
          guardFailure = reason;
          throw reason;
        }
      };

      const failure = await captureRejection(prepareBuild(project.root));

      expect(interceptionCount).toBe(1);

      expect(guardFailure).toMatchObject({
        message: "The captured entries emission or original native owner changed",
      });

      expect(failure).toBeInstanceOf(Error);

      expect(existsSync(join(project.root, ".hesperia", "build"))).toBe(false);
    });
  }, 240_000);

  test("does not render static layouts from transport queries outside canonical inputs", async () => {
    const rootRouteSource = [
      'import { route } from "hesperia/routing";',
      "export default route({",
      ...staticSsgRouteMembers(),
      "});",
    ].join("\n");
    const rootPageSource = [
      'import type { StaticPage } from "hesperia";',
      'export default function Page(props: StaticPage.Props<"/", {}>) {',
      "  return <main>{String(props.inputs)}</main>;",
      "}",
    ].join("\n");
    const itemsRouteSource = [
      'import { route } from "hesperia/routing";',
      "export default route({",
      ...staticSsgRouteMembers(),
      '  inputs: { locale: { query: "locale" } },',
      "  entries: async () => [",
      '    { params: { id: "first" }, search: { locale: "en", mode: "first" }, inputs: { locale: "en" } },',
      '    { params: { id: "second" }, search: { locale: "en", mode: "second" }, inputs: { locale: "en" } },',
      "  ],",
      "});",
    ].join("\n");
    const itemsLayoutSource = [
      'import type { Page, Rendered } from "hesperia";',
      "",
      "export default function Layout(",
      "  props: Page.Props<{ queryParams: { mode?: string }; children: Rendered }>,",
      ") {",
      '  const mode = props.queryParams().get("mode") ?? "missing";',
      "  return <section data-mode={mode}>{props.children}</section>;",
      "}",
    ].join("\n");
    const itemsPageSource = [
      'import type { StaticPage } from "hesperia";',
      'export default function Page(props: StaticPage.Props<"/items/[id]", { readonly locale: string }>) {',
      "  return <main>{props.params.id}:{props.inputs.locale}</main>;",
      "}",
    ].join("\n");
    const root = await createNativeStaticFixture(rootRouteSource, rootPageSource, [
      { path: "src/routes/items/[id]/+route.ts", source: itemsRouteSource },
      { path: "src/routes/items/[id]/+page.tsx", source: itemsPageSource },
      { path: "src/routes/items/+layout.tsx", source: itemsLayoutSource },
    ]);

    await unlink(join(root, "src/routes/+page.tsx"));

    const failure = await captureRejection(prepareBuild(root));

    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({
      message: "A live query is not available during static generation",
    });
    expect(existsSync(join(root, ".hesperia", "build"))).toBe(false);
  }, 240_000);

  test("publishes a qualified empty capture for a zero-row static route population", async () => {
    const rootRouteSource = [
      'import { route } from "hesperia/routing";',
      "export default route({",
      ...staticSsgRouteMembers(),
      "});",
    ].join("\n");
    const rootPageSource = [
      'import type { StaticPage } from "hesperia";',
      'export default function Page(props: StaticPage.Props<"/", {}>) {',
      "  return <main>{String(props.inputs)}</main>;",
      "}",
    ].join("\n");
    const childRouteSource = [
      'import { route } from "hesperia/routing";',
      "export default route({",
      ...staticSsgRouteMembers(),
      "  entries: async () => [],",
      "});",
    ].join("\n");
    const childPageSource = [
      'import type { StaticPage } from "hesperia";',
      'export default function Page(props: StaticPage.Props<"/no-rows/[id]", {}>) {',
      "  return <main>{props.params.id}</main>;",
      "}",
    ].join("\n");
    const root = await createNativeStaticFixture(rootRouteSource, rootPageSource, [
      { path: "src/routes/empty/+route.ts", source: childRouteSource },
      {
        path: "src/routes/empty/+page.tsx",
        source: [
          'import type { StaticPage } from "hesperia";',
          'export default function Page(props: StaticPage.Props<"/empty", {}>) {',
          "  return <main>{String(props.inputs)}</main>;",
          "}",
        ].join("\n"),
      },
      { path: "src/routes/no-rows/[id]/+route.ts", source: childRouteSource },
      { path: "src/routes/no-rows/[id]/+page.tsx", source: childPageSource },
    ]);

    await unlink(join(root, "src/routes/+page.tsx"));
    const prepared = await prepareBuild(root);

    if (prepared.buildKind !== "production-static-v1")
      throw new Error("A completed empty entries population must produce a static build");

    expect(prepared.hosting.staticPages).toStrictEqual([]);
    expect(prepared.staticFiles.size).toBe(0);
    const qualification = prepared.hosting.privateQualification;

    expect(qualification.serverClosure.target).toBe("server");
    expect(qualification.resumeClosure.target).toBe("resume");
    expect(qualification.resumeClosure.evidenceRef).toBe(qualification.serverClosure.evidenceRef);

    const evidencePath = qualification.serverClosure.evidenceRef;
    const evidence = prepared.serverFiles.get(evidencePath);

    if (!evidence) throw new Error("The zero-page build has no private qualification evidence");

    const evidenceText = await evidence.text();

    expect(evidenceText.length).toBeGreaterThan(0);
    expect(prepared.publicFiles.has("/" + evidencePath)).toBe(false);
    expect(prepared.staticFiles.has(evidencePath)).toBe(false);

    const output = await writeBuild(root, prepared);
    const captured = await readTargetedBuild(output);

    if (captured.control.kind !== "static")
      throw new Error("The public reader must retain the zero-page static control");

    const inventory = captured.inventory;

    if (!("staticFiles" in inventory) || !("serverFiles" in inventory))
      throw new Error("The public reader must retain all zero-page build inventories");

    expect(inventory.hosting.staticPages).toStrictEqual([]);
    expect(inventory.hosting.privateQualification).toStrictEqual(qualification);
    expect(inventory.staticFiles.size).toBe(0);
    expect([...inventory.staticFiles.keys()]).toStrictEqual([]);

    const capturedEvidence = inventory.serverFiles.get(evidencePath);

    if (!capturedEvidence)
      throw new Error("The public reader omitted qualification for a zero-page build");

    expect(await capturedEvidence.text()).toBe(evidenceText);
  }, 240_000);

  test("builds a complete finite static population through compiled pages and readback", async () => {
    const rootRouteSource = [
      'import { route } from "hesperia/routing";',
      "export default route({",
      ...staticSsgRouteMembers(),
      "});",
    ].join("\n");
    const rootPageSource = [
      'import type { StaticPage } from "hesperia";',
      'export default function Page(props: StaticPage.Props<"/", {}>) {',
      '  return <main id="implicit-static-root">{String(props.inputs)}</main>;',
      "}",
    ].join("\n");
    const graphHelperSource = [
      "export interface StaticGraphPayload {",
      "  readonly marker: string;",
      "  alias: StaticGraphPayload | undefined;",
      "  cycle: StaticGraphPayload | undefined;",
      "  readonly sparse: unknown[];",
      "  readonly explicitUndefined: undefined;",
      "  readonly hidden: string;",
      "  readonly ordinary: { readonly value: string };",
      "  readonly nullPrototype: Record<string, string>;",
      "  readonly fixed: { readonly value: string };",
      "  readonly map: Map<string, string>;",
      "  readonly set: Set<string>;",
      "  readonly date: Date;",
      "  readonly negativeZero: number;",
      "  readonly nan: number;",
      "  readonly positiveInfinity: number;",
      "  readonly negativeInfinity: number;",
      "  readonly largeInteger: bigint;",
      "}",
      "",
      "export type StaticGraphInput = {",
      "  readonly label: string;",
      "  readonly graph: StaticGraphPayload;",
      "};",
      "",
      "export function createStaticGraphInput(label: string): StaticGraphInput {",
      "  const sparse: unknown[] = new Array<unknown>(3);",
      '  sparse[0] = "first";',
      "  sparse[2] = undefined;",
      "  const graph: StaticGraphPayload = {",
      '    marker: "cycle-root",',
      "    alias: undefined,",
      "    cycle: undefined,",
      "    sparse,",
      "    explicitUndefined: undefined,",
      '    hidden: "hidden-value",',
      '    ordinary: { value: "ordinary-value" },',
      '    nullPrototype: Object.setPrototypeOf({ value: "null-value" }, null),',
      '    fixed: Object.preventExtensions({ value: "fixed-value" }),',
      '    map: new Map<string, string>([["second", "2"], ["first", "1"]]),',
      '    set: new Set<string>(["second", "first"]),',
      '    date: new Date("2026-11-02T12:30:00.000Z"),',
      "    negativeZero: -0,",
      "    nan: Number.NaN,",
      "    positiveInfinity: Number.POSITIVE_INFINITY,",
      "    negativeInfinity: Number.NEGATIVE_INFINITY,",
      "    largeInteger: 9007199254740993n,",
      "  };",
      "  graph.alias = graph;",
      "  graph.cycle = graph;",
      '  Object.defineProperty(graph, "hidden", {',
      '    value: "hidden-value",',
      "    enumerable: false,",
      "    configurable: false,",
      "    writable: false,",
      "  });",
      "",
      "  return { label, graph };",
      "}",
      "",
      "export function createFrozenStaticGraphInput(label: string): StaticGraphInput {",
      "  const input = createStaticGraphInput(label);",
      "  Object.freeze(input.graph);",
      "  return Object.freeze(input);",
      "}",
    ].join("\n");
    const emptyRouteSource = [
      'import { route } from "hesperia/routing";',
      "export default route({",
      ...staticSsgRouteMembers(),
      "  entries: async () => [],",
      "});",
    ].join("\n");
    const emptyPageSource = [
      'import type { StaticPage } from "hesperia";',
      'export default function Page(props: StaticPage.Props<"/empty", {}>) {',
      '  return <main id="empty-static-page">{String(props.inputs)}</main>;',
      "}",
    ].join("\n");
    const itemsRouteSource = [
      'import { route } from "hesperia/routing";',
      'import { createFrozenStaticGraphInput, createStaticGraphInput } from "./graph-input.ts";',
      "export default route({",
      ...staticSsgRouteMembers(),
      "  entries: async () => [",
      '    { params: { id: "alpha" }, search: { topic: "intro" }, inputs: createStaticGraphInput("alpha") },',
      '    { params: { id: "beta" }, search: { topic: "advanced" }, inputs: createStaticGraphInput("beta") },',
      '    { params: { id: "frozen" }, search: { topic: "frozen" }, inputs: createFrozenStaticGraphInput("frozen") },',
      "  ],",
      "});",
    ].join("\n");
    const itemsPageSource = [
      'import type { StaticPage } from "hesperia";',
      'import type { StaticGraphInput } from "./graph-input.ts";',
      "",
      'export default function Page(props: StaticPage.Props<"/items/[id]", StaticGraphInput>) {',
      "  const graph = props.inputs.graph;",
      '  const expectedExtensible = props.params.id !== "frozen";',
      '  const labelDescriptor = Object.getOwnPropertyDescriptor(props.inputs, "label");',
      "  const labelValue: unknown = labelDescriptor?.value;",
      '  const graphInputDescriptor = Object.getOwnPropertyDescriptor(props.inputs, "graph");',
      "  const graphInputValue: unknown = graphInputDescriptor?.value;",
      "  const rootChecks = [",
      "    Object.getPrototypeOf(props.inputs) === Object.prototype,",
      "    Object.isExtensible(props.inputs) === expectedExtensible,",
      "    Object.isFrozen(props.inputs) === !expectedExtensible,",
      '    Reflect.ownKeys(props.inputs).map((key) => String(key)).join(",") === "label,graph",',
      '    Object.hasOwn(props.inputs, "label"),',
      '    Object.hasOwn(props.inputs, "graph"),',
      "    labelValue === props.inputs.label,",
      "    graphInputValue === graph,",
      "    labelDescriptor?.enumerable === true,",
      "    labelDescriptor?.configurable === expectedExtensible,",
      "    labelDescriptor?.writable === expectedExtensible,",
      "    graphInputDescriptor?.enumerable === true,",
      "    graphInputDescriptor?.configurable === expectedExtensible,",
      "    graphInputDescriptor?.writable === expectedExtensible,",
      "  ].every(Boolean);",
      '  const markerDescriptor = Object.getOwnPropertyDescriptor(graph, "marker");',
      "  const markerValue: unknown = markerDescriptor?.value;",
      '  const hiddenDescriptor = Object.getOwnPropertyDescriptor(graph, "hidden");',
      "  const hiddenValue: unknown = hiddenDescriptor?.value;",
      "  const graphChecks = [",
      "    graph.alias === graph,",
      "    graph.cycle === graph,",
      "    graph.alias === graph.cycle,",
      '    graph.marker === "cycle-root",',
      "    Object.isExtensible(graph) === expectedExtensible,",
      "    Object.isFrozen(graph) === !expectedExtensible,",
      "    markerValue === graph.marker &&",
      "      markerDescriptor?.enumerable === true &&",
      "      markerDescriptor.configurable === expectedExtensible &&",
      "      markerDescriptor.writable === expectedExtensible,",
      "    graph.sparse.length === 3 &&",
      '      graph.sparse[0] === "first" &&',
      "      !Object.hasOwn(graph.sparse, 1) &&",
      "      Object.hasOwn(graph.sparse, 2) &&",
      "      graph.sparse[2] === undefined,",
      '    Object.hasOwn(graph, "explicitUndefined") && graph.explicitUndefined === undefined,',
      "    hiddenValue === graph.hidden &&",
      "      hiddenDescriptor?.enumerable === false &&",
      "      hiddenDescriptor.configurable === false &&",
      "      hiddenDescriptor.writable === false,",
      '    graph.hidden === "hidden-value",',
      "    Object.getPrototypeOf(graph.ordinary) === Object.prototype,",
      "    Object.isExtensible(graph.ordinary),",
      "    Object.getPrototypeOf(graph.nullPrototype) === null,",
      "    Object.isExtensible(graph.nullPrototype),",
      "    !Object.isExtensible(graph.fixed),",
      '    [...graph.map.keys()].join(",") === "second,first",',
      '    [...graph.map.values()].join(",") === "2,1",',
      '    [...graph.set.values()].join(",") === "second,first",',
      '    graph.date.toISOString() === "2026-11-02T12:30:00.000Z",',
      "    Object.is(graph.negativeZero, -0),",
      "    Number.isNaN(graph.nan),",
      "    graph.positiveInfinity === Number.POSITIVE_INFINITY,",
      "    graph.negativeInfinity === Number.NEGATIVE_INFINITY,",
      "    graph.largeInteger === 9007199254740993n,",
      '    Reflect.ownKeys(graph).map((key) => String(key)).join(",") ===',
      '      "marker,alias,cycle,sparse,explicitUndefined,hidden,ordinary,nullPrototype,fixed,map,set,date,negativeZero,nan,positiveInfinity,negativeInfinity,largeInteger",',
      "  ].every(Boolean);",
      "",
      '  return <main id="complex-static-item">{props.params.id}|{props.inputs.label}|{rootChecks ? "root-ok" : "root-failed"}|{graphChecks ? "graph-ok" : "graph-failed"}</main>;',
      "}",
    ].join("\n");
    const docsRouteSource = [
      'import { route } from "hesperia/routing";',
      "export default route({",
      ...staticSsgRouteMembers(),
      "  entries: async () => [",
      '    { params: {}, search: {}, inputs: { label: "index" } },',
      '    { params: { slug: "guide" }, search: {}, inputs: { label: "guide" } },',
      "  ],",
      "});",
    ].join("\n");
    const docsPageSource = [
      'import type { StaticPage } from "hesperia";',
      'export default function Page(props: StaticPage.Props<"/docs/[[slug]]", { readonly label: string }>) {',
      '  return <main>docs:{props.params.slug ?? "index"}|{props.inputs.label}</main>;',
      "}",
    ].join("\n");
    const filesRouteSource = [
      'import { route } from "hesperia/routing";',
      "export default route({",
      ...staticSsgRouteMembers(),
      "  entries: async () => [",
      '    { params: { parts: ["guide", "start"] }, search: {}, inputs: { label: "guide" } },',
      '    { params: { parts: ["api", "reference"] }, search: {}, inputs: { label: "api" } },',
      "  ],",
      "});",
    ].join("\n");
    const filesPageSource = [
      'import type { StaticPage } from "hesperia";',
      'export default function Page(props: StaticPage.Props<"/files/[...parts]", { readonly label: string }>) {',
      '  return <main>files:{props.params.parts.join("/")}|{props.inputs.label}</main>;',
      "}",
    ].join("\n");

    await withNativeEmissionObservation(async (observation) => {
      const root = await createNativeStaticFixture(rootRouteSource, rootPageSource, [
        { path: "src/routes/empty/+route.ts", source: emptyRouteSource },
        { path: "src/routes/empty/+page.tsx", source: emptyPageSource },
        { path: "src/routes/items/[id]/+route.ts", source: itemsRouteSource },
        { path: "src/routes/items/[id]/+page.tsx", source: itemsPageSource },
        { path: "src/routes/items/[id]/graph-input.ts", source: graphHelperSource },
        { path: "src/routes/docs/[[slug]]/+route.ts", source: docsRouteSource },
        { path: "src/routes/docs/[[slug]]/+page.tsx", source: docsPageSource },
        { path: "src/routes/files/[...parts]/+route.ts", source: filesRouteSource },
        { path: "src/routes/files/[...parts]/+page.tsx", source: filesPageSource },
      ]);
      const prepared = await prepareBuild(root);

      if (prepared.buildKind !== "production-static-v1")
        throw new Error("The mixed finite static population must produce a static build");

      const expectedRoutePaths = [
        "/|/",
        "/items/[id]|/items/alpha",
        "/items/[id]|/items/beta",
        "/items/[id]|/items/frozen",
        "/docs/[[slug]]|/docs",
        "/docs/[[slug]]|/docs/guide",
        "/files/[...parts]|/files/guide/start",
        "/files/[...parts]|/files/api/reference",
      ].sort();
      const actualRoutePaths = prepared.hosting.staticPages
        .map((page) => page.routeId + "|" + page.logicalPathname)
        .sort();

      expect(actualRoutePaths).toStrictEqual(expectedRoutePaths);
      expect(prepared.hosting.staticPages).toHaveLength(8);
      expect(prepared.staticFiles.size).toBe(8);
      expect(
        prepared.hosting.staticPages
          .filter((page) => page.routeId === "/items/[id]")
          .map((page) => page.logicalPathname),
      ).toStrictEqual(["/items/alpha", "/items/beta", "/items/frozen"]);

      const plansSource = findNativeStaticPlansModuleSource(
        observation,
        "/items/alpha?topic=intro",
      );

      if (!plansSource)
        throw new Error("The actual native compilation omitted the generated static plans module");

      expect(plansSource).toMatch(/["']?href["']?\s*:\s*["']\/items\/alpha\?topic=intro["']/u);
      expect(plansSource).toMatch(/["']?querySearch["']?\s*:\s*["']\?topic=intro["']/u);
      expect(plansSource).toMatch(/["']?href["']?\s*:\s*["']\/items\/beta\?topic=advanced["']/u);
      expect(plansSource).toMatch(/["']?querySearch["']?\s*:\s*["']\?topic=advanced["']/u);
      expect(plansSource).toMatch(/["']?href["']?\s*:\s*["']\/items\/frozen\?topic=frozen["']/u);
      expect(plansSource).toMatch(/["']?querySearch["']?\s*:\s*["']\?topic=frozen["']/u);

      const htmlByPath = new Map<string, string>();

      for (const page of prepared.hosting.staticPages) {
        const html = prepared.staticFiles.get(page.path);

        if (!html) throw new Error("The complete static population omitted one page file");

        const htmlText = await html.text();

        htmlByPath.set(page.path, htmlText);

        if (page.routeId === "/") expect(htmlText).toContain("implicit-static-root");

        if (page.routeId === "/items/[id]") {
          expect(htmlText).toContain("root-ok");
          expect(htmlText).toContain("graph-ok");
          const rowLabel = page.logicalPathname.slice("/items/".length);

          expect(htmlText).toContain(rowLabel + "|" + rowLabel + "|");
        }

        if (page.routeId === "/docs/[[slug]]") {
          const expected =
            page.logicalPathname === "/docs" ? "docs:index|index" : "docs:guide|guide";

          expect(htmlText).toContain(expected);
        }

        if (page.routeId === "/files/[...parts]") {
          const expected = page.logicalPathname.endsWith("start")
            ? "files:guide/start|guide"
            : "files:api/reference|api";

          expect(htmlText).toContain(expected);
        }
      }

      const qualification = prepared.hosting.privateQualification;
      const evidencePath = qualification.serverClosure.evidenceRef;
      const evidence = prepared.serverFiles.get(evidencePath);

      if (!evidence) throw new Error("The finite static population lost its private qualification");

      const evidenceText = await evidence.text();
      const output = await writeBuild(root, prepared);
      const captured = await readTargetedBuild(output);

      if (captured.control.kind !== "static")
        throw new Error("The public reader must retain the finite static control");

      const inventory = captured.inventory;

      if (!("staticFiles" in inventory) || !("serverFiles" in inventory))
        throw new Error("The public reader must return all four finite build inventories");

      expect(inventory.hosting.staticPages).toStrictEqual(prepared.hosting.staticPages);
      expect(inventory.hosting.privateQualification).toStrictEqual(qualification);
      expect([...inventory.staticFiles.keys()].sort()).toStrictEqual(
        [...prepared.staticFiles.keys()].sort(),
      );

      for (const page of prepared.hosting.staticPages) {
        const html = inventory.staticFiles.get(page.path);
        const expected = htmlByPath.get(page.path);

        if (!html || expected === undefined)
          throw new Error("The public reader omitted one generated static row");

        expect(await html.text()).toBe(expected);
      }

      const capturedEvidence = inventory.serverFiles.get(evidencePath);

      if (!capturedEvidence)
        throw new Error("The public reader omitted finite population qualification bytes");

      expect(await capturedEvidence.text()).toBe(evidenceText);
    });
  }, 240_000);

  test("rejects a later static row render without replacing the published build", async () => {
    const renderSequenceKey = "__hesperia_static_render_" + randomUUID();
    const rootRouteSource = [
      'import { route } from "hesperia/routing";',
      "export default route({",
      ...staticSsgRouteMembers(),
      "});",
    ].join("\n");
    const rootPageSource = [
      'import type { StaticPage } from "hesperia";',
      'export default function Page(props: StaticPage.Props<"/", {}>) {',
      "  return <main>{String(props.inputs)}</main>;",
      "}",
    ].join("\n");
    const batchRouteSource = [
      'import { route } from "hesperia/routing";',
      "export default route({",
      ...staticSsgRouteMembers(),
      "  entries: async () => [",
      '    { params: { id: "first" }, search: {}, inputs: { label: "first" } },',
      '    { params: { id: "second" }, search: {}, inputs: { label: "second" } },',
      "  ],",
      "});",
    ].join("\n");
    const recorderSource = [
      "export function recordStaticRender(key: string, value: string): string {",
      "  const previous: unknown = Reflect.get(globalThis, key);",
      '  const next = typeof previous === "string" ? previous + "," + value : value;',
      "  Reflect.set(globalThis, key, next);",
      "  return value;",
      "}",
    ].join("\n");
    const pageSource = [
      'import type { StaticPage } from "hesperia";',
      'import { recordStaticRender } from "./render-sequence.ts";',
      'export default function Page(props: StaticPage.Props<"/batch/[id]", { readonly label: string }>) {',
      "  const rendered = recordStaticRender(" +
        JSON.stringify(renderSequenceKey) +
        ", props.params.id);",
      "  return <main>{rendered}|{props.inputs.label}</main>;",
      "}",
    ].join("\n");
    const lateFailurePageSource = [
      'import type { StaticPage } from "hesperia";',
      'import { recordStaticRender } from "./render-sequence.ts";',
      'export default function Page(props: StaticPage.Props<"/batch/[id]", { readonly label: string }>) {',
      "  const rendered = recordStaticRender(" +
        JSON.stringify(renderSequenceKey) +
        ", props.params.id);",
      '  if (props.params.id === "second") throw new Error("late static row render failure");',
      "  return <main>{rendered}|{props.inputs.label}</main>;",
      "}",
    ].join("\n");
    const root = await createNativeStaticFixture(rootRouteSource, rootPageSource, [
      { path: "src/routes/batch/[id]/+route.ts", source: batchRouteSource },
      { path: "src/routes/batch/[id]/+page.tsx", source: pageSource },
      { path: "src/routes/batch/[id]/render-sequence.ts", source: recorderSource },
    ]);

    try {
      Reflect.deleteProperty(globalThis, renderSequenceKey);
      const prepared = await prepareBuild(root);

      if (prepared.buildKind !== "production-static-v1")
        throw new Error("The ordered static rows must produce a static build");

      const output = await writeBuild(root, prepared);
      const initialCapture = await readTargetedBuild(output);

      if (initialCapture.control.kind !== "static" || !("staticFiles" in initialCapture.inventory))
        throw new Error("The initial finite build must be fully readable");

      expect(Reflect.get(globalThis, renderSequenceKey)).toBe("first,second");
      const existingDirectoryEntries = (await readdir(output)).sort();
      const priorHtml = new Map<string, string>();

      for (const page of prepared.hosting.staticPages) {
        const html = initialCapture.inventory.staticFiles.get(page.path);

        if (!html) throw new Error("The initial build omitted an earlier static row");

        priorHtml.set(page.path, await html.text());
      }

      Reflect.deleteProperty(globalThis, renderSequenceKey);
      await writeFile(join(root, "src/routes/batch/[id]/+page.tsx"), lateFailurePageSource);
      const failure = await captureRejection(prepareBuild(root));

      expect(failure).toBeInstanceOf(Error);
      expect(Reflect.get(globalThis, renderSequenceKey)).toBe("first,second");
      expect((await readdir(output)).sort()).toStrictEqual(existingDirectoryEntries);

      const retainedCapture = await readTargetedBuild(output);

      if (
        retainedCapture.control.kind !== "static" ||
        !("staticFiles" in retainedCapture.inventory)
      )
        throw new Error("The previously published build must remain fully readable");

      expect(retainedCapture.inventory.hosting.staticPages).toStrictEqual(
        prepared.hosting.staticPages,
      );

      for (const page of prepared.hosting.staticPages) {
        const html = retainedCapture.inventory.staticFiles.get(page.path);
        const expected = priorHtml.get(page.path);

        if (!html || expected === undefined)
          throw new Error("The previous complete page inventory lost a file");

        expect(await html.text()).toBe(expected);
      }
    } finally {
      Reflect.deleteProperty(globalThis, renderSequenceKey);
    }
  }, 240_000);

  test("emits paired route views, root-to-leaf loader metadata, and exact error roles", async () => {
    const routeSource = await readFile(join(nativeSsrFixture, "src/routes/+route.ts"), "utf8");
    const project = await createNativeRouteLoadProject(
      addRouteLoadMember(routeSource, "async () => ({ root: true as const })"),
    );
    const rootPageFilename = join(project.root, "src/routes/+page.tsx");
    const rootNotFoundFilename = join(project.root, "src/routes/+not-found.tsx");
    const rootErrorFilename = join(project.root, "src/routes/+error.tsx");
    const childRouteFilename = join(project.root, "src/routes/shop/[id]/+route.ts");
    const childNotFoundFilename = join(project.root, "src/routes/shop/[id]/+not-found.tsx");
    const childErrorFilename = join(project.root, "src/routes/shop/[id]/+error.tsx");
    const rootNotFoundSource =
      "export default function RootNotFound() { return <main>Root not-found</main>; }";
    const rootErrorCssFilename = join(project.root, "src/routes/+error.css");
    const childErrorCssFilename = join(project.root, "src/routes/shop/[id]/+error.css");
    const rootErrorCssSource = ".root-error { color: red; }";
    const childErrorCssSource = ".shop-error { color: blue; }";
    const rootErrorSource =
      'import "./+error.css"; export default function RootError() { return <main>Root error</main>; }';
    const childRouteSource = [
      'import { route } from "hesperia/routing";',
      "export default route({ load: () => ({ shop: true as const }) });",
    ].join("\n");
    const childNotFoundSource =
      "export default function ShopNotFound() { return <main>Shop not-found</main>; }";
    const childErrorSource =
      'import "./+error.css"; export default function ShopError() { return <main>Shop error</main>; }';

    await mkdir(dirname(childRouteFilename), { recursive: true });
    await writeFile(rootNotFoundFilename, rootNotFoundSource);
    await writeFile(rootErrorFilename, rootErrorSource);
    await writeFile(rootErrorCssFilename, rootErrorCssSource);
    await writeFile(childRouteFilename, childRouteSource);
    await writeFile(childNotFoundFilename, childNotFoundSource);
    await writeFile(childErrorFilename, childErrorSource);
    await writeFile(childErrorCssFilename, childErrorCssSource);

    await withNativeEmissionObservation(async (observation) => {
      const prepared = await prepareBuild(project.root);

      if (prepared.buildKind !== "production-server-v3" || prepared.control.kind !== "server")
        throw new Error(
          "Checked page and not-found views must use the existing native server producer",
        );

      expect(prepared.hosting.routeLoadPrograms).toStrictEqual([
        { view: "page", routeId: "/", actionRouteIds: ["/"] },
        { view: "not-found", routeId: "/", actionRouteIds: ["/"] },
        { view: "not-found", routeId: "/shop/[id]", actionRouteIds: ["/", "/shop/[id]"] },
      ]);

      const pages = prepared.hosting.serverPages;
      const identities = pages.map((plan) => JSON.stringify([plan.view, plan.routeId])).sort();

      expect(identities).toStrictEqual(
        [
          JSON.stringify(["page", "/"]),
          JSON.stringify(["not-found", "/"]),
          JSON.stringify(["not-found", "/shop/[id]"]),
        ].sort(),
      );
      expect(pages.every((plan) => Object.hasOwn(plan, "view"))).toBe(true);

      const output = await writeBuild(project.root, prepared);
      const captured = await readTargetedBuild(output);

      if (!isTargetedServerReadback(captured))
        throw new Error("The public reader must retain the checked native page and boundary roles");

      const publication: unknown = JSON.parse(
        await readFile(join(output, "hesperia-build.json"), "utf8"),
      );

      if (
        typeof publication !== "object" ||
        publication === null ||
        !("serverDirectory" in publication) ||
        typeof publication.serverDirectory !== "string" ||
        !/^\.captures\/[0-9a-f-]{36}\/server$/u.test(publication.serverDirectory)
      )
        throw new Error("The published native capture has no canonical server directory");

      const privateRoot = join(output, publication.serverDirectory);
      const stored = await readFile(join(privateRoot, "closure-evidence.v1.json.br"));
      const evidenceBytes = captured.inventory.serverFiles.get("closure-evidence.json")!.size;

      expect(existsSync(join(privateRoot, "closure-evidence.json"))).toBe(false);
      expect(stored.byteLength).toBeGreaterThan(0);
      expect(stored.byteLength).toBeLessThan(evidenceBytes);

      const planPath = join(output, publication.serverDirectory, "server-plans.mjs");
      const planBytes = await readFile(planPath);
      const capturedPlan = captured.inventory.serverFiles.get("server-plans.mjs");
      const planRecord = captured.control.hosting.serverArtifacts.find(
        (artifact) => artifact.path === "server-plans.mjs",
      );
      const preparedPlanRecord = prepared.hosting.serverArtifacts.find(
        (artifact) => artifact.path === "server-plans.mjs",
      );

      if (!capturedPlan || !planRecord || !preparedPlanRecord)
        throw new Error("The checked native capture has no generated server plans artifact");

      expect(planRecord.sha256).toBe(preparedPlanRecord.sha256);

      if (planRecord.sha256 !== preparedPlanRecord.sha256)
        throw new Error("The published server plans do not match the prepared build");

      const planDigest = createHash("sha256").update(planBytes).digest("hex");
      const capturedPlanDigest = createHash("sha256")
        .update(new Uint8Array(await capturedPlan.arrayBuffer()))
        .digest("hex");

      expect(planDigest).toBe(planRecord.sha256);
      expect(capturedPlanDigest).toBe(planRecord.sha256);

      if (planDigest !== planRecord.sha256 || capturedPlanDigest !== planRecord.sha256)
        throw new Error("The generated server plans do not match the verified capture");

      const namespace: unknown = await import(pathToFileURL(planPath).href);

      if (
        typeof namespace !== "object" ||
        namespace === null ||
        !("plans" in namespace) ||
        !Array.isArray(namespace.plans)
      )
        throw new Error("The generated server plans module has no plan array");

      const plans: readonly unknown[] = namespace.plans;

      if (!plans.every(isObservedServerPlan))
        throw new Error("The generated server plans omit a checked route or composition");

      expect(
        plans.map((plan) => JSON.stringify([plan.view, plan.routePlan.routeId])).sort(),
      ).toStrictEqual(identities);

      const rootPage = plans.find((plan) => plan.view === "page" && plan.routePlan.routeId === "/");
      const rootNotFound = plans.find(
        (plan) => plan.view === "not-found" && plan.routePlan.routeId === "/",
      );
      const childNotFound = plans.find(
        (plan) => plan.view === "not-found" && plan.routePlan.routeId === "/shop/[id]",
      );

      expect(rootPage?.composition.page.moduleId).toBe(rootPageFilename);
      expect(rootPage?.composition.errors?.[0]?.styleCompositionId).toBe(
        JSON.stringify(["route", "/", "page", "error", "/"]),
      );
      expect(rootNotFound?.composition.page.moduleId).toBe(rootNotFoundFilename);
      expect(rootNotFound?.composition.errors?.map((error) => error.moduleId)).toStrictEqual([
        rootErrorFilename,
      ]);
      expect(rootNotFound?.composition.errors?.[0]?.styleCompositionId).toBe(
        JSON.stringify(["route", "/", "notFound", "error", "/"]),
      );
      expect(childNotFound?.composition.page.moduleId).toBe(childNotFoundFilename);
      expect(childNotFound?.composition.layouts).toStrictEqual([]);
      expect(childNotFound?.composition.errors?.map((error) => error.moduleId)).toStrictEqual([
        rootErrorFilename,
        childErrorFilename,
      ]);
      expect(
        childNotFound?.composition.errors?.map((error) => error.styleCompositionId),
      ).toStrictEqual([
        JSON.stringify(["route", "/shop/[id]", "notFound", "error", "/"]),
        JSON.stringify(["route", "/shop/[id]", "notFound", "error", "/shop/[id]"]),
      ]);
      expect(
        childNotFound?.composition.errors?.every(
          (error) => error.componentId.length > 0 && error.moduleId.length > 0,
        ),
      ).toBe(true);

      expectNativeCompositionPhases(observation, true);

      const evidence = captured.inventory.serverFiles.get("closure-evidence.json");

      if (!evidence) throw new Error("The paired route-view build has no closure evidence");
      const closure = JSON.parse(await evidence.text());
      const nativeGraph = closure.targets.server.checked.nativeRequestGraph.graph;
      const compositionSources = nativeGraph.sources.filter(
        (source: { readonly filename: string }) =>
          source.filename
            .replaceAll("\\", "/")
            .includes("/.hesperia/generated/route-compositions/"),
      );

      expect(compositionSources).toHaveLength(3);
      const compositionFilenames = new Set(
        compositionSources.map((source: { readonly filename: string }) => source.filename),
      );
      const roleTargets = nativeGraph.edges.flatMap(
        (edge: {
          readonly observed: { readonly from: unknown; readonly outcome: unknown };
          readonly result: { readonly kind: unknown; readonly filename?: unknown };
        }) =>
          compositionFilenames.has(edge.observed.from as string) &&
          edge.observed.outcome === "resolved" &&
          edge.result.kind === "resolved" &&
          typeof edge.result.filename === "string"
            ? [edge.result.filename]
            : [],
      );

      expect(roleTargets).toEqual(
        expect.arrayContaining([
          rootPageFilename,
          rootNotFoundFilename,
          rootErrorFilename,
          childNotFoundFilename,
          childErrorFilename,
        ]),
      );
      expect(
        nativeGraph.sources.find(
          (source: { readonly filename: string }) => source.filename === rootErrorFilename,
        )?.source,
      ).toBe(rootErrorSource);
      expect(
        nativeGraph.sources.find(
          (source: { readonly filename: string }) => source.filename === childErrorFilename,
        )?.source,
      ).toBe(childErrorSource);
    });
  }, 240_000);

  test("emits a data-only Host entry for browser-rendered route loaders", async () => {
    const routeSource = await readFile(join(nativeSsrFixture, "src/routes/+route.ts"), "utf8");
    const browserRouteSource = routeSource
      .replace('ssr: "required",', 'ssr: "forbidden",')
      .replace('hydration: "required",', 'hydration: "forbidden",');
    const project = await createNativeRouteLoadProject(
      addRouteLoadMember(browserRouteSource, 'async () => ({ marker: "browser-data" })'),
    );

    await withNativeEmissionObservation(async (observation) => {
      const prepared = await prepareBuild(project.root);

      if (prepared.buildKind !== "production-server-v3" || prepared.control.kind !== "server")
        throw new Error("The selected backend must capture a data-only server entry");

      expect(prepared.hosting.serverPages).toStrictEqual([]);
      expect(prepared.hosting.routeLoadPrograms).toStrictEqual([
        { view: "page", routeId: "/", actionRouteIds: ["/"] },
      ]);

      const routeData = prepared.hosting.routeData;

      if (!routeData)
        throw new Error("The browser-only build has no selected route-data Host entry");

      expect(typeof prepared.hosting.buildIdentity).toBe("string");
      expect(routeData.renderIdentity).toBeTruthy();
      expect(routeData.serverEntry.exportName).toBe("default");
      expect(
        prepared.hosting.serverArtifacts.some(
          (artifact) => artifact.path === routeData.serverEntry.path,
        ),
      ).toBe(true);

      expectNativeCompositionPhases(observation, false);
    });
  }, 240_000);

  test("emits checked native route-loader dependencies in the final server closure", async () => {
    type Readback = Awaited<ReturnType<typeof readTargetedBuild>>;
    const isNativeReadback = (
      value: Readback,
    ): value is Extract<Readback, { readonly control: { readonly kind: "server" } }> =>
      value.control.kind === "server" &&
      value.inventory.hosting.version === 3 &&
      "serverFiles" in value.inventory;
    const routeSource = await readFile(join(nativeSsrFixture, "src/routes/+route.ts"), "utf8");

    await withNativeEmissionObservation(async (observation) => {
      const ordinary = await createNativeRouteLoadProject(routeSource);
      const prepared = await prepareBuild(ordinary.root);

      if (prepared.buildKind !== "production-server-v3" || prepared.control.kind !== "server")
        throw new Error("The no-loader control must produce the ordinary native server build");

      expect(prepared.hosting.routeLoadPrograms).toStrictEqual([
        { view: "page", routeId: "/", actionRouteIds: [] },
      ]);

      expectNativeCompositionPhases(observation, true);

      const output = await writeBuild(ordinary.root, prepared);
      const captured = await readTargetedBuild(output);

      if (!isNativeReadback(captured))
        throw new Error("The no-loader control must remain a readable native server build");

      expect(captured.control.productionTarget.descriptorIdentity).toBe(
        "hesperia.target/bun-hono/1",
      );

      const ordinaryAdmission = await createTargetedHost(captured);

      try {
        expect(ordinaryAdmission.kind).toBe("server");
      } finally {
        await ordinaryAdmission.close();
      }

      observation.reset();

      const guardedRouteSource = routeSource
        .replace(
          'import { route } from "hesperia/routing";',
          'import { route } from "hesperia/routing";\nimport { browserGuard } from "./guard-helper.ts";',
        )
        .replace(
          "export default route({",
          "export default route({\n" +
            "  guard: browserGuard,\n" +
            '  headers: { "x-route-root": "root" },',
        );

      const safeRouteSource = addRouteLoadMember(
        guardedRouteSource,
        'async () => ({ marker: "safe" })',
      );
      const safe = await createNativeRouteLoadProject(safeRouteSource);
      const safeGuardFilename = join(safe.root, "src/routes/guard-helper.ts");

      await writeFile(
        safeGuardFilename,
        'import type { Route } from "hesperia/routing";\n' +
          'export const browserGuard: Route.Guard<"/"> = () => {\n' +
          '  if (typeof window === "undefined") throw new Error("The browser guard ran during a server Request");\n' +
          "  return false;\n" +
          "};\n",
      );

      const safePageFilename = join(safe.root, "src/routes/+page.tsx");
      const staticBridgeFilename = join(safe.root, "src/routes/static-bridge.mjs");
      const staticBridgeTypesFilename = join(safe.root, "src/routes/static-bridge.d.mts");
      const staticChildFilename = join(safe.root, "src/routes/static-nested-child.tsx");
      const lazyTargetFilename = join(safe.root, "src/routes/lazy-target.tsx");

      const safePageSource =
        'import { nativeSsrState } from "../../native-ssr-state";\n' +
        'import { StaticNestedChild } from "./static-bridge.mjs";\n' +
        "export default function Page() {\n" +
        '  void import("./lazy-target.tsx");\n' +
        '  return <main id="native-ssr-page">NATIVE_SSR_REVISION_<i>{nativeSsrState.revision}</i><StaticNestedChild /></main>;\n' +
        "}\n";
      const staticBridgeSource = 'export { StaticNestedChild } from "./static-nested-child.tsx";\n';
      const staticBridgeTypesSource =
        'export { StaticNestedChild } from "./static-nested-child";\n';
      const staticChildSource =
        "export function StaticNestedChild() {\n" +
        '  return <strong id="static-nested-child">STATIC_NESTED_CHILD</strong>;\n' +
        "}\n";
      const lazyTargetSource =
        "export function LazyTarget() {\n" +
        '  return <aside id="lazy-target">LAZY_TARGET</aside>;\n' +
        "}\n";

      await writeFile(safePageFilename, safePageSource);
      await writeFile(staticBridgeFilename, staticBridgeSource);
      await writeFile(staticBridgeTypesFilename, staticBridgeTypesSource);
      await writeFile(staticChildFilename, staticChildSource);
      await writeFile(lazyTargetFilename, lazyTargetSource);

      const attempts: ConfiguredAttempt[] = [];

      observation.configuredAttempts = attempts;
      const safePrepared = await prepareBuild(safe.root);

      if (
        safePrepared.buildKind !== "production-server-v3" ||
        safePrepared.control.kind !== "server"
      )
        throw new Error("The checked native route loader must produce a server build");

      expect(safePrepared.hosting.routeLoadPrograms).toStrictEqual([
        { view: "page", routeId: "/", actionRouteIds: ["/"] },
      ]);

      const finalServerPass = expectNativeCompositionPhases(observation, true);
      const configured = observation.checkingCalls.filter((call) => call.configuredDiscovery);

      expect(attempts).toHaveLength(1);
      expect(configured).toHaveLength(1);

      const refusals = attempts[0]!;

      expect(refusals.discovery).toBe(observation.passes[0]!.handle);
      expect(configured[0]!.configuredDiscovery).toBe(refusals.discovery);
      expect(configured[0]!.session).toBe(finalServerPass.session);
      expect(refusals.copiedWalk).toBeInstanceOf(TypeError);
      expect(refusals.copiedWalk).toMatchObject({
        message: "Configured discovery requires its completed Native walk",
      });

      for (const refusal of [refusals.copiedOptions, refusals.copiedModules, refusals.replay]) {
        expect(refusal).toBeInstanceOf(TypeError);
        expect(refusal).toMatchObject({
          message: "Configured final checking requires its unspent original inputs",
        });
      }

      const finalLoaderEdges = finalServerPass.edges ?? [];
      const requestLoaderCandidates = finalLoaderEdges.filter(
        (edge) =>
          edge.kind === "static" &&
          edge.importer.replaceAll("\\", "/").endsWith("/.hesperia/generated/server-request.ts") &&
          edge.specifier.includes("route-load-"),
      );

      expect(requestLoaderCandidates).toHaveLength(1);

      const requestLoaderEdge = requestLoaderCandidates[0];

      if (!requestLoaderEdge || requestLoaderEdge.kind !== "static")
        throw new Error("The final request Program must contain one generated route-loader import");

      const finalResolution = finalServerPass.resolution;

      if (!finalResolution || !finalServerPass.edges)
        throw new Error(
          "The final native request pass must retain its resolution and exact import edges",
        );

      expect(finalServerPass.edges.some((edge) => edge.importer === staticBridgeFilename)).toBe(
        false,
      );

      const pageDynamicImport = finalServerPass.edges.find(
        (edge) =>
          edge.importer === safePageFilename &&
          edge.kind === "dynamic-finite" &&
          edge.specifiers.includes("./lazy-target.tsx"),
      );

      if (!pageDynamicImport || pageDynamicImport.kind !== "dynamic-finite")
        throw new Error("The page must retain its original finite dynamic import edge");

      const capturedLoaderImport = finalResolution.edges.find(
        (edge) =>
          edge.from === requestLoaderEdge.importer &&
          edge.specifier === requestLoaderEdge.specifier,
      );

      if (!capturedLoaderImport || capturedLoaderImport.outcome !== "resolved")
        throw new Error("The final resolution must resolve the exact prepared route-loader import");

      const generatedLoaderSource = finalResolution.sources.find(
        (source) => source.filename === capturedLoaderImport.resolvedFilename,
      );

      if (!generatedLoaderSource)
        throw new Error(
          "The final resolution must capture the generated route-loader module source",
        );

      expect(generatedLoaderSource.digest).toBe(capturedLoaderImport.resolvedDigest);

      const authoredRouteImport = finalResolution.edges.find(
        (edge) =>
          edge.from === generatedLoaderSource.filename &&
          edge.outcome === "resolved" &&
          edge.resolvedFilename === safe.routeFilename,
      );

      if (!authoredRouteImport || authoredRouteImport.outcome !== "resolved")
        throw new Error(
          "The captured route-loader module must resolve the authored safe route source",
        );

      const authoredRouteSource = finalResolution.sources.find(
        (source) => source.filename === safe.routeFilename,
      );

      if (!authoredRouteSource)
        throw new Error("The final resolution must capture the authored safe route source");

      expect(authoredRouteSource.source).toBe(safeRouteSource);
      expect(authoredRouteSource.digest).toBe(authoredRouteImport.resolvedDigest);

      const safeOutput = await writeBuild(safe.root, safePrepared);
      const safeCaptured = await readTargetedBuild(safeOutput);

      if (!isNativeReadback(safeCaptured))
        throw new Error("The checked loader must survive in the captured server build");

      const closureBlob = safeCaptured.inventory.serverFiles.get("closure-evidence.json");

      if (!closureBlob) throw new Error("The checked loader build has no closure evidence");

      const originalClosureText = await closureBlob.text();
      const closure = JSON.parse(originalClosureText);
      const browserRouteGuards = closure.outputCapture.browser.bundle.routeGuards;

      if (!Array.isArray(browserRouteGuards) || browserRouteGuards.length !== 1)
        throw new Error("The captured guarded route has no exact separate guard producer record");

      const browserGuard = browserRouteGuards[0];
      const guardSpecifier =
        "./routes/" + browserGuard.entryOutput.slice(browserGuard.entryOutput.lastIndexOf("/") + 1);
      const declarationRoute = resolve(
        dirname(resolve(safe.root, browserGuard.declaration.filename)),
        browserGuard.declaration.routeSpecifier,
      );
      const declarationTables = new Set(
        browserGuard.declaration.imports.map(
          (item: { readonly filename: string }) => item.filename,
        ),
      );

      expect(browserGuard.entry.name).toBe("browserGuard");
      expect(declarationRoute).toBe(safe.routeFilename);
      expect(browserGuard.declaration.imports).toHaveLength(2);
      expect(declarationTables.size).toBe(2);
      expect(
        browserGuard.declaration.imports.every(
          (item: { readonly specifier: string }) => item.specifier === guardSpecifier,
        ),
      ).toBe(true);

      const nativeGraph = closure.targets.server.checked.nativeRequestGraph.graph;
      const actualPageSource = nativeGraph.sources.find(
        (source: { readonly filename: unknown }) => source.filename === safePageFilename,
      );
      const actualBridgeSource = nativeGraph.sources.find(
        (source: { readonly filename: unknown }) => source.filename === staticBridgeFilename,
      );
      const actualChildSource = nativeGraph.sources.find(
        (source: { readonly filename: unknown }) => source.filename === staticChildFilename,
      );
      const actualLazySource = nativeGraph.sources.find(
        (source: { readonly filename: unknown }) => source.filename === lazyTargetFilename,
      );

      if (!actualPageSource || !actualBridgeSource || !actualChildSource || !actualLazySource)
        throw new Error(
          "The final native graph must retain exact Page, bridge, static child and lazy bytes",
        );

      expect(actualPageSource.source).toBe(safePageSource);
      expect(actualBridgeSource.source).toBe(staticBridgeSource);
      expect(actualChildSource.source).toBe(staticChildSource);
      expect(actualLazySource.source).toBe(lazyTargetSource);

      const capturedBridgeReexport = nativeGraph.edges.find(
        (edge: { readonly observed: { readonly from: unknown; readonly specifier: unknown } }) =>
          edge.observed.from === staticBridgeFilename &&
          edge.observed.specifier === "./static-nested-child.tsx",
      );

      expect(capturedBridgeReexport).toMatchObject({
        observed: {
          outcome: "resolved",
          resolvedFilename: staticChildFilename,
          resolvedDigest: actualChildSource.digest,
        },
        result: {
          kind: "resolved",
          filename: staticChildFilename,
          digest: actualChildSource.digest,
        },
      });

      const capturedDynamicTarget = nativeGraph.edges.find(
        (edge: { readonly observed: { readonly from: unknown; readonly specifier: unknown } }) =>
          edge.observed.from === safePageFilename &&
          edge.observed.specifier === "./lazy-target.tsx",
      );

      expect(capturedDynamicTarget).toMatchObject({
        observed: {
          outcome: "resolved",
          resolvedFilename: lazyTargetFilename,
        },
        result: { kind: "resolved", filename: lazyTargetFilename },
      });

      const compositionSource = nativeGraph.sources.find((source: { readonly filename: string }) =>
        source.filename.replaceAll("\\", "/").includes("/.hesperia/generated/route-compositions/"),
      );

      if (!compositionSource)
        throw new Error(
          "The emitted native resolver graph must retain the generated route composition",
        );

      const descriptorNamespaceTargets = nativeGraph.edges.flatMap(
        (edge: {
          readonly observed: { readonly from: unknown; readonly outcome: unknown };
          readonly result: { readonly kind: unknown; readonly filename?: unknown };
        }) =>
          edge.observed.from === compositionSource.filename &&
          edge.observed.outcome === "resolved" &&
          edge.result.kind === "resolved" &&
          typeof edge.result.filename === "string"
            ? [edge.result.filename]
            : [],
      );

      expect(descriptorNamespaceTargets).toContain(safePageFilename);
      expect(descriptorNamespaceTargets).not.toContain(staticChildFilename);
      expect(descriptorNamespaceTargets).not.toContain(staticBridgeFilename);
      expect(descriptorNamespaceTargets).not.toContain(lazyTargetFilename);
      const emittedLoaderImport =
        closure.targets.server.checked.nativeRequestGraph.graph.edges.find(
          (edge: { readonly observed: { readonly from: unknown; readonly specifier: unknown } }) =>
            edge.observed.from === requestLoaderEdge.importer &&
            edge.observed.specifier === requestLoaderEdge.specifier,
        );

      expect(emittedLoaderImport).toMatchObject({
        observed: {
          outcome: "resolved",
          resolvedFilename: generatedLoaderSource.filename,
          resolvedDigest: capturedLoaderImport.resolvedDigest,
        },
        result: {
          kind: "resolved",
          filename: generatedLoaderSource.filename,
          digest: capturedLoaderImport.resolvedDigest,
        },
      });

      const recordPath = join(safeOutput, "hesperia-build.json");
      const originalRecordText = await readFile(recordPath, "utf8");
      const serverRecord = JSON.parse(originalRecordText);
      const serverEvidencePath = join(
        safeOutput,
        serverRecord.serverDirectory,
        "closure-evidence.json",
      );
      const admitted = await createTargetedHost(safeCaptured);

      try {
        expect(admitted.kind).toBe("server");
      } finally {
        await admitted.close();
      }

      const rejectResealedNativeEvidence = async (
        mutate: (value: typeof closure, assets: Map<string, Buffer>) => void | Promise<void>,
        expected: RegExp,
      ): Promise<void> => {
        const value = JSON.parse(originalClosureText);
        const record = JSON.parse(originalRecordText);
        const assets = new Map<string, Buffer>();
        const originals = new Map<string, Buffer>();
        let unexpected: Awaited<ReturnType<typeof createTargetedHost>> | undefined;
        const failures: unknown[] = [];

        try {
          await mutate(value, assets);

          for (const [path, bytes] of assets) {
            const filename = join(
              safeOutput,
              ...record.assetDirectory.split("/"),
              path.slice("/assets/".length),
            );

            originals.set(filename, await readFile(filename));
            const digest = createHash("sha256").update(bytes).digest("hex");
            const rows = [
              value.outputCapture.browser.bundle.outputDigests,
              value.outputCapture.browser.assets,
              record.control.hosting.assets,
              ...(value.outputCapture.browser.bundle.routeGuards ?? []).map(
                (guard: typeof browserGuard) => guard.outputs,
              ),
            ];

            for (const population of rows) {
              for (const item of population)
                if (item.path === path && typeof item.sha256 === "string") item.sha256 = digest;
            }

            await writeFile(filename, bytes);
          }

          const evidenceBytes = Buffer.from(JSON.stringify(value) + "\n");
          const artifact = record.control.hosting.serverArtifacts.find(
            (item: { readonly path: string }) => item.path === "closure-evidence.json",
          );

          if (!artifact)
            throw new Error("The native control has no captured closure evidence artifact");

          artifact.sha256 = createHash("sha256").update(evidenceBytes).digest("hex");

          await writeClosureEvidence(serverEvidencePath, evidenceBytes);
          await writeFile(recordPath, JSON.stringify(record, null, 2) + "\n");

          const resealed = await readTargetedBuild(safeOutput);

          if (!isNativeReadback(resealed))
            throw new Error("The resealed control did not retain its public native server capture");

          let rejection: unknown;

          try {
            unexpected = await createTargetedHost(resealed);
          } catch (cause) {
            rejection = cause;
          }

          expect(rejection).toBeInstanceOf(TypeError);
          expect(rejection).toHaveProperty("message", expect.stringMatching(expected));
        } catch (cause) {
          failures.push(cause);
        } finally {
          if (unexpected) {
            try {
              await unexpected.close();
            } catch (cause) {
              failures.push(cause);
            }
          }

          for (const [filename, bytes] of originals) {
            try {
              await writeFile(filename, bytes);
            } catch (cause) {
              failures.push(cause);
            }
          }

          try {
            await writeClosureEvidence(serverEvidencePath, Buffer.from(originalClosureText));
          } catch (cause) {
            failures.push(cause);
          }

          try {
            await writeFile(recordPath, originalRecordText);
          } catch (cause) {
            failures.push(cause);
          }
        }

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(
            failures,
            "Native closure evidence admission control and restoration failed",
          );
      };

      await rejectResealedNativeEvidence((value) => {
        value.outputCapture.browser.bundle.routeGuards[0].declaration.routeSpecifier += ".crossed";
      }, /guard checking declaration/iu);

      await rejectResealedNativeEvidence((value) => {
        const guard = value.outputCapture.browser.bundle.routeGuards[0];
        const entry = guard.modules.find(
          (module: { readonly filename: string }) => module.filename === guard.entry.filename,
        );

        if (!entry)
          throw new Error("The actual guard control has no selected emitted entry module");

        const previousName = guard.entry.name;
        const changedName = "crossedGuardReference";
        const code = entry.code.replace(
          new RegExp("\\b" + previousName + "\\b", "gu"),
          changedName,
        );

        if (code === entry.code)
          throw new Error("The guard control did not substitute its actual emitted local binding");

        guard.entry.name = changedName;

        for (const binding of entry.bindings)
          if (binding.id === guard.entry.bindingId) binding.name = changedName;

        entry.code = code;

        for (const callback of guard.callbacks)
          if (
            callback.kind === "load" &&
            callback.namespace === "hesperia-route" &&
            callback.filename === entry.moduleId
          ) {
            callback.source = code;
            callback.sha256 = createHash("sha256").update(code).digest("hex");
          }
      }, /authored guard selection/iu);

      await rejectResealedNativeEvidence((value) => {
        const guard = value.outputCapture.browser.bundle.routeGuards[0];
        const links = value.outputCapture.browser.bundle.routeGuardLinks;
        const browserTable = resolve(safe.root, guard.declaration.imports[0].filename);
        const resumeTable = resolve(safe.root, guard.declaration.imports[1].filename);
        const callback = links.resolves.find(
          (item: { readonly importer: string; readonly specifier: string }) =>
            resolve(safe.root, item.importer) === browserTable && item.specifier === guardSpecifier,
        );

        if (!callback) throw new Error("The actual browser table has no captured guard callback");

        callback.importer = resumeTable;
      }, /main guard table.*actual Bun externalization/iu);

      await rejectResealedNativeEvidence((value) => {
        const bundle = value.outputCapture.browser.bundle;
        const graphs = new Map(
          value.outputCapture.browser.outputGraph.map((row: { readonly path: string }) => [
            row.path,
            row,
          ]),
        );

        for (const guard of bundle.routeGuards) {
          for (const row of guard.outputGraph)
            graphs.set(row.path, { path: row.path, imports: row.imports, inputs: {} });

          graphs.set(guard.map.path, { path: guard.map.path, imports: [], inputs: {} });
        }

        const outputs = [...graphs.values()].sort((left, right) =>
          String((left as { path: string }).path).localeCompare(
            String((right as { path: string }).path),
          ),
        );

        value.outputCapture.browser.outputGraph = outputs;
        bundle.outputs = outputs;

        delete bundle.routeGuards;
        delete bundle.routeGuardLinks;
      }, /guard producer collection.*actual selected guarded route population/iu);

      await rejectResealedNativeEvidence((value, assets) => {
        const guard = value.outputCapture.browser.bundle.routeGuards[0];
        const map = JSON.parse(guard.map.source);

        if (typeof map.mappings !== "string" || !/[A-Za-z0-9+/]/u.test(map.mappings))
          throw new Error("The real composed guard map has no mapping segment to cross");

        map.mappings = map.mappings.replace(/[A-Za-z0-9+/]/u, (value: string) =>
          value === "A" ? "C" : "A",
        );
        guard.map.source = JSON.stringify(map);
        guard.map.sha256 = createHash("sha256").update(guard.map.source).digest("hex");

        assets.set(guard.map.path, Buffer.from(guard.map.source));
      }, /deterministic raw\/emitted\/composed source map/iu);

      await rejectResealedNativeEvidence(async (value, assets) => {
        const guard = value.outputCapture.browser.bundle.routeGuards[0];
        let changed = false;

        for (const output of value.outputCapture.browser.outputGraph) {
          if (!/\.(?:m?js)$/iu.test(output.path)) continue;

          const filename = join(
            safeOutput,
            ...serverRecord.assetDirectory.split("/"),
            output.path.slice("/assets/".length),
          );
          const source = await readFile(filename, "utf8");
          const parsed = parseSync(filename, source, {
            lang: "js",
            sourceType: "module",
            range: false,
          });

          if (parsed.errors.length)
            throw new Error("The actual main browser control has invalid JavaScript");

          const candidates: string[] = [];
          const visit = (input: unknown): void => {
            if (!input || typeof input !== "object") return;

            if (Array.isArray(input)) {
              for (const item of input) visit(item);

              return;
            }

            const node = input as Record<string, unknown>;

            if (
              node.type === "ImportExpression" ||
              node.type === "ImportDeclaration" ||
              node.type === "ExportAllDeclaration" ||
              node.type === "ExportNamedDeclaration"
            ) {
              const literal = node.source as { value?: unknown; raw?: unknown } | undefined;

              if (
                literal?.value ===
                "./routes/" + guard.entryOutput.slice(guard.entryOutput.lastIndexOf("/") + 1)
              ) {
                const token =
                  typeof literal.raw === "string" ? literal.raw : JSON.stringify(literal.value);

                if (typeof token !== "string" || !source.includes(token))
                  throw new Error("The actual guard import has no original literal token");

                candidates.push(token);
              }
            }

            for (const item of Object.values(node)) visit(item);
          };

          visit(parsed.program);

          if (!candidates.length) continue;

          const self = "./" + output.path.slice(output.path.lastIndexOf("/") + 1);
          let changedSource = source;

          for (const token of new Set(candidates))
            changedSource = changedSource.split(token).join(JSON.stringify(self));

          assets.set(output.path, Buffer.from(changedSource));
          changed = true;
          break;
        }

        if (!changed)
          throw new Error("The actual main browser output has no guard import to retarget");
      }, /actual main browser syntax.*captured import metadata/iu);

      await rejectResealedNativeEvidence(async (value, assets) => {
        const guard = value.outputCapture.browser.bundle.routeGuards[0];
        const filename = join(
          safeOutput,
          ...serverRecord.assetDirectory.split("/"),
          guard.entryOutput.slice("/assets/".length),
        );
        const bytes = await readFile(filename);
        const marker = Buffer.from("sourceMappingURL=");
        const offset = bytes.indexOf(marker);

        if (offset < 0) throw new Error("The guarded entry has no rewritten source map comment");

        const changed = Buffer.from(bytes);

        changed[offset + marker.length] = (changed[offset + marker.length] ?? 0) ^ 1;

        assets.set(guard.entryOutput, changed);
      }, /guard.*(?:output|entry|map)|(?:output|entry|map).*guard/iu);

      await rejectResealedNativeEvidence((value) => {
        const selection = value.inputSelection;
        const configurationSource = selection.configurationSource;

        if (!configurationSource.source)
          throw new Error("The actual server control has no captured configuration bytes");

        const malformedBytesBase64 = Buffer.from(
          configurationSource.source.source + "\n",
          "utf8",
        ).toString("base64");

        configurationSource.source.bytesBase64 = malformedBytesBase64;

        const configSources = selection.configSources;

        if (!Array.isArray(configSources) || configSources.length !== 1)
          throw new Error("The actual server control has no single source projection");

        configSources[0].bytesBase64 = malformedBytesBase64;
        selection.inputSelectionEvidence.configurationSource.source.bytesBase64 =
          malformedBytesBase64;
      }, /input selection configuration source bytes, UTF-8 text, or digest differ/iu);

      await rejectResealedNativeEvidence((value) => {
        const configSources = value.inputSelection.configSources;

        if (!Array.isArray(configSources) || configSources.length !== 1)
          throw new Error("The actual server control has no single source projection");

        configSources[0].source += "\n";
      }, /input selection configuration source projection does not match/iu);

      observation.reset();

      const unsafeRoute = routeSource.replace(
        'import { route } from "hesperia/routing";',
        'import { route } from "hesperia/routing";\nimport { loadUnsafe } from "./unsafe-load.ts";',
      );

      if (unsafeRoute === routeSource)
        throw new Error("The unbounded loader dependency was not added to the route source");

      const unsafe = await createNativeRouteLoadProject(
        addRouteLoadMember(unsafeRoute, '() => loadUnsafe("./unbounded")'),
      );
      const dependencyFilename = join(unsafe.root, "src/routes/unsafe-load.ts");
      const dependencySource =
        "export async function loadUnsafe(specifier: string): Promise<{ marker: string }> {\n" +
        "  await import(specifier);\n" +
        '  return { marker: "unsafe" };\n' +
        "}\n";

      await writeFile(dependencyFilename, dependencySource);

      const unsafeFailure = await captureRejection(prepareBuild(unsafe.root));

      if (!(unsafeFailure instanceof ProjectError))
        throw new Error(
          "An unbounded loader dependency must fail through native request admission",
        );

      const dynamicImport = "import(specifier)";
      const dynamicImportStart = dependencySource.indexOf(dynamicImport);
      const dynamicImportSpan = {
        start: dynamicImportStart,
        end: dynamicImportStart + dynamicImport.length,
      };
      const requestDiagnostic = unsafeFailure.diagnostics.find(
        (item) => item.code === "HES-SERVER-REQUEST",
      );
      const initialEdges = observation.passes[0]?.edges ?? [];
      const unboundedEdge = initialEdges.find(
        (edge) => edge.kind === "dynamic-unbounded" && edge.importer === dependencyFilename,
      );

      expect(observation.preparations).toHaveLength(1);
      expect(observation.passes).toHaveLength(1);
      expect(requestDiagnostic).toMatchObject({
        code: "HES-SERVER-REQUEST",
        severity: "error",
        filename: dependencyFilename,
        span: dynamicImportSpan,
      });
      expect(unboundedEdge).toMatchObject({
        kind: "dynamic-unbounded",
        importer: dependencyFilename,
        authoredLocation: {
          filename: dependencyFilename,
          span: dynamicImportSpan,
        },
      });
      const requestFailure = unsafeFailure.cause;

      if (!(requestFailure instanceof ProjectError))
        throw new Error(
          "The native request graph refusal must retain its original compiler failure",
        );

      expect(requestFailure.cause).toBe(unboundedEdge);
      expect(observation.emitted).toHaveLength(0);
      expect(observation.passes[0]?.emitterCalls).toBe(0);

      observation.reset();

      const invalid = await createNativeRouteLoadProject(addRouteLoadMember(routeSource, "7"));
      const invalidFailure = await captureRejection(prepareBuild(invalid.root));

      if (!(invalidFailure instanceof ProjectError))
        throw new Error("A non-callable native route loader must retain its source diagnostic");

      expect(invalidFailure.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "HES-ROUTE-LOAD",
            severity: "error",
            filename: invalid.routeFilename,
          }),
        ]),
      );
      expect(observation.preparations).toHaveLength(0);
      expect(observation.passes).toHaveLength(0);
      expect(observation.emitted).toHaveLength(0);
    });
  }, 240_000);

  test("serves one native V4 loader and resume asset at two mounts", async () => {
    const routeSource = await readFile(join(nativeSsrFixture, "src/routes/+route.ts"), "utf8");
    const guardedRouteSource = routeSource
      .replace(
        'import { route } from "hesperia/routing";',
        'import { route } from "hesperia/routing";\nimport { browserGuard } from "./guard-helper.ts";',
      )
      .replace(
        "export default route({",
        "export default route({\n" +
          "  guard: browserGuard,\n" +
          '  headers: { "x-route-root": "root" },',
      );

    if (
      !guardedRouteSource.includes('import { browserGuard } from "./guard-helper.ts";') ||
      !guardedRouteSource.includes("guard: browserGuard,")
    )
      throw new Error("The guarded native route fixture lost its browser guard");

    const project = await createNativeRouteLoadProject(
      addRouteLoadMember(guardedRouteSource, 'async () => ({ marker: "safe" })'),
    );

    await writeFile(
      join(project.root, "src/routes/guard-helper.ts"),
      'import type { Route } from "hesperia/routing";\n' +
        'export const browserGuard: Route.Guard<"/"> = () => {\n' +
        '  if (typeof window === "undefined") throw new Error("The browser guard ran during a server Request");\n' +
        "  return false;\n" +
        "};\n",
    );
    const packageRoot = join(project.root, "node_modules/page-selection");

    await mkdir(packageRoot, { recursive: true });
    await writeFile(
      join(packageRoot, "package.json"),
      JSON.stringify({
        name: "page-selection",
        version: "1.0.0",
        module: "./entry.mjs",
        main: "./legacy.cjs",
        types: "./index.d.ts",
      }),
    );
    await writeFile(join(packageRoot, "entry.mjs"), 'export const packageLabel = "esm";');
    await writeFile(join(packageRoot, "legacy.cjs"), 'exports.packageLabel = "legacy";');
    await writeFile(join(packageRoot, "index.d.ts"), "export declare const packageLabel: string;");
    const cjsPackageRoot = join(project.root, "node_modules/page-selection-cjs");

    await mkdir(join(cjsPackageRoot, "dist/cjs/helpers"), { recursive: true });
    await mkdir(join(cjsPackageRoot, "dist/esm"), { recursive: true });
    await writeFile(
      join(cjsPackageRoot, "package.json"),
      JSON.stringify({
        name: "page-selection-cjs",
        version: "1.0.0",
        type: "commonjs",
        types: "./index.d.ts",
        exports: {
          ".": {
            types: "./index.d.ts",
            node: "./dist/cjs/index.js",
            default: "./dist/esm/index.mjs",
          },
        },
      }),
    );
    await writeFile(
      join(cjsPackageRoot, "index.d.ts"),
      "export declare const packageLabel: string;",
    );
    await writeFile(
      join(cjsPackageRoot, "dist/cjs/index.js"),
      [
        'const first = require("./nested");',
        'const repeated = require("./nested");',
        'exports.packageLabel = [first.value, repeated.value].join("|");',
        "",
      ].join("\n"),
    );
    await writeFile(
      join(cjsPackageRoot, "dist/cjs/nested.js"),
      [
        'const first = require("./helpers/leaf");',
        'const repeated = require("./helpers/leaf");',
        'exports.value = [first.value, repeated.value].join("+");',
        "",
      ].join("\n"),
    );
    await writeFile(join(cjsPackageRoot, "dist/cjs/helpers/leaf.js"), 'exports.value = "leaf";\n');
    await writeFile(
      join(cjsPackageRoot, "dist/esm/index.mjs"),
      'export const packageLabel = "default-branch";\n',
    );
    await writeFile(
      join(project.root, "src/routes/+page.tsx"),
      [
        'import { packageLabel } from "page-selection";',
        'import { packageLabel as cjsPackageLabel } from "page-selection-cjs";',
        'import type { Page as HesperiaPage } from "hesperia";',
        'import { nativeSsrState } from "../../native-ssr-state";',
        "export default function Page(props: HesperiaPage.Props) {",
        '  const marker: string = props.routeData["/"]().marker;',
        '  return <main id="native-typed-page">NATIVE_SSR_REVISION_{nativeSsrState.revision}<output id="native-typed-route-data" data-entry={packageLabel} data-cjs-entry={cjsPackageLabel}>{marker}</output></main>;',
        "}",
        "",
      ].join("\n"),
    );

    const prepared = await prepareBuild(project.root);

    if (prepared.buildKind !== "production-server-v3" || prepared.control.kind !== "server")
      throw new Error("The typed guarded loader must produce an ordinary native server build");

    expect(prepared.hosting.routeLoadPrograms).toStrictEqual([
      { view: "page", routeId: "/", actionRouteIds: ["/"] },
    ]);

    const captured = await readTargetedBuild(await writeBuild(project.root, prepared));

    if (
      !("version" in captured) ||
      captured.version !== 4 ||
      captured.control.kind !== "server" ||
      captured.inventory.hosting.version !== 3
    )
      throw new Error("The typed guarded loader must retain its native V4 server capture");

    expect(captured.control.productionTarget.descriptorIdentity).toBe("hesperia.target/bun-hono/1");

    const page = captured.inventory.hosting.serverPages.find(
      (plan) => plan.routeId === "/" && (plan.view ?? "page") === "page",
    );
    const asset = page?.resumeAsset;

    if (!asset) throw new Error("The captured page has no resume asset");

    const blob = captured.inventory.files.get(asset);
    const contentType = captured.inventory.hosting.assets.find(
      (record) => record.path === asset,
    )?.contentType;

    if (!blob || !contentType)
      throw new Error("The captured resume asset is missing its bytes or content type");

    const expectedBytes = new Uint8Array(await blob.arrayBuffer());
    const mounts = [
      { mountURL: "/", assetRoot: "/_hesperia/" },
      { mountURL: "/shop", assetRoot: "/shop/_hesperia/" },
    ] as const;

    for (const { mountURL, assetRoot } of mounts) {
      const resource = await createTargetedHost(captured, {
        mountURL,
        generatedAssets: { baseURL: assetRoot },
      });
      let listener: Awaited<ReturnType<typeof createBunHostServer>> | undefined;
      const failures: unknown[] = [];

      try {
        if (resource.kind !== "server") throw new Error("The captured target has no server Host");

        expect(resource.host.mount.pathname).toBe(mountURL);
        expect(resource.host.generatedAssets.root).toEqual({ kind: "path", pathname: assetRoot });
        listener = await createBunHostServer(resource, { hostname: "127.0.0.1", port: 0 });

        const response = await fetch(new URL(mountURL, listener.server.url), {
          headers: { accept: "text/html" },
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        const html = await response.text();

        expect(response.status).toBe(200);
        expect(response.headers.get("x-route-root")).toBe("root");

        const pending: DefaultTreeAdapterMap["node"][] = [parse(html)];
        const outputs: DefaultTreeAdapterMap["element"][] = [];
        const resumeCarriers: DefaultTreeAdapterMap["element"][] = [];
        const resumeEntries: DefaultTreeAdapterMap["element"][] = [];

        while (pending.length > 0) {
          const node = pending.pop()!;

          if ("tagName" in node) {
            const attribute = (name: string) =>
              node.attrs.find((item) => item.name === name)?.value;

            if (node.tagName === "output" && attribute("id") === "native-typed-route-data")
              outputs.push(node);

            if (
              node.tagName === "script" &&
              attribute("type") === "application/json" &&
              attribute("data-hesperia-resume") !== undefined
            )
              resumeCarriers.push(node);

            if (
              node.tagName === "script" &&
              attribute("type") === "module" &&
              attribute("data-hesperia-resume-entry") !== undefined
            )
              resumeEntries.push(node);
          }

          if ("childNodes" in node) pending.push(...node.childNodes);
        }

        expect(outputs).toHaveLength(1);
        expect(outputs[0]!.attrs.find((item) => item.name === "data-entry")?.value).toBe("esm");
        expect(outputs[0]!.attrs.find((item) => item.name === "data-cjs-entry")?.value).toBe(
          "leaf+leaf|leaf+leaf",
        );
        expect(
          outputs[0]!.childNodes
            .filter((node) => node.nodeName === "#text" && "value" in node)
            .map((node) => ("value" in node ? node.value : ""))
            .join(""),
        ).toBe("safe");
        expect(resumeCarriers).toHaveLength(1);
        expect(resumeEntries).toHaveLength(1);

        const src = resumeEntries[0]!.attrs.find((attribute) => attribute.name === "src")?.value;
        const expectedPath = assetRoot + asset.slice(1);

        expect(src).toBe(expectedPath);

        const moduleResponse = await fetch(new URL(expectedPath, listener.server.url), {
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        const moduleBytes = new Uint8Array(await moduleResponse.arrayBuffer());

        expect(moduleResponse.status).toBe(200);
        expect(moduleResponse.headers.get("content-type")).toBe(contentType);
        expect(moduleBytes).toEqual(expectedBytes);
      } catch (cause) {
        failures.push(cause);
      }

      try {
        if (listener) await listener.close();
        else await resource.close();
      } catch (cause) {
        failures.push(cause);
      }

      if (failures.length > 1)
        throw new AggregateError(failures, "The native HTTP request and Host close both failed", {
          cause: failures[0],
        });

      if (failures.length) throw failures[0];
    }
  }, 240_000);

  test("reopens the Node Bun runtime import census and refuses a changed census use", async () => {
    const root = await temporaryProject(false);
    const fixture = resolve(import.meta.dir, "../package/fixtures/applications/hosting-node");

    await linkFrameworkPackages(root, { hosting: true });

    for (const name of [
      "hesperia.config.json",
      "app.tsx",
      "server-data-binding.ts",
      "src/routes/+page.tsx",
      "src/routes/+route.ts",
      "src/routes/fault/+page.tsx",
    ]) {
      const destination = join(root, name);

      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, await readFile(join(fixture, name)));
    }

    const prepared = await prepareBuild(root);

    if (prepared.buildKind !== "production-server-v3" || prepared.control.kind !== "server")
      throw new Error("The Node fixture must produce a production server build");

    expect(prepared.control.productionTarget.descriptorIdentity).toBe(
      "hesperia.target/node-fetch/1",
    );
    expect(prepared.control.productionTarget.declaration).toMatchObject({
      version: 1,
      runtime: "node",
      profile: "fetch",
    });

    const directory = await writeBuild(root, prepared);
    const captured = await readTargetedBuild(directory);

    if (
      !("control" in captured) ||
      captured.control.kind !== "server" ||
      !("serverFiles" in captured.inventory)
    )
      throw new Error("The public reader must reopen the Node server inventory");

    expect(captured.control.productionTarget.descriptorIdentity).toBe(
      "hesperia.target/node-fetch/1",
    );

    const host = await createTargetedHost(captured);

    try {
      expect(host.kind).toBe("server");
    } finally {
      await host.close();
    }

    const evidence = captured.inventory.serverFiles.get("closure-evidence.json");

    if (!evidence) throw new Error("The reopened inventory must contain closure evidence");

    const closure = JSON.parse(await evidence.text());
    const emission = closure.outputCapture.native.bundle.sourceEmission;

    if (!emission) throw new Error("The real build must retain native source emission");

    expect(emission.invocation).toMatchObject({ runtime: "node", target: "node", format: "esm" });

    type Output = { path: string; bytes: string; sha256: string };
    type Request = {
      importer: string;
      namespace: string;
      kind: string;
      specifier: string;
      resolveDir?: ".";
      selection: unknown;
      returned: unknown;
    };
    const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    const runtimeOutput = (phase: { requests: Request[]; outputs: Output[] }): Output => {
      expect(phase.requests.filter((row) => row.specifier === "node:module")).toEqual([
        {
          importer: "runtime",
          namespace: "file",
          kind: "import-statement",
          specifier: "node:module",
          resolveDir: ".",
          selection: null,
          returned: null,
        },
      ]);

      const outputs = phase.outputs.filter((output) => {
        const source = Buffer.from(output.bytes, "base64").toString("utf8");

        return source.startsWith('import { createRequire } from "node:module";');
      });

      expect(outputs).toHaveLength(1);
      const output = outputs[0]!;
      const bytes = Buffer.from(output.bytes, "base64");
      const source = bytes.toString("utf8");
      const parsed = parseSync(output.path, source, {
        lang: "js",
        sourceType: "module",
        range: false,
      });

      expect(parsed.errors).toEqual([]);
      expect(parsed.program.body[0]).toMatchObject({
        type: "ImportDeclaration",
        source: { value: "node:module" },
        specifiers: [
          {
            type: "ImportSpecifier",
            imported: { name: "createRequire" },
            local: { name: "createRequire" },
          },
        ],
      });
      expect(digest(bytes)).toBe(output.sha256);
      return output;
    };

    const censusOutput = runtimeOutput(emission.census);
    const finalOutput = runtimeOutput(emission.final);
    const finalBytes = Buffer.from(finalOutput.bytes, "base64");
    const reopenedChunk = captured.inventory.serverFiles.get(finalOutput.path);

    if (!reopenedChunk) throw new Error("Missing the exact final Node runtime chunk");

    expect(Buffer.from(await reopenedChunk.arrayBuffer()).equals(finalBytes)).toBe(true);

    const recordPath = join(directory, "hesperia-build.json");
    const record = JSON.parse(await readFile(recordPath, "utf8"));
    const evidencePath = join(directory, record.serverDirectory, "closure-evidence.json");
    const artifact = record.control.hosting.serverArtifacts.find(
      (row: { path: string }) => row.path === "closure-evidence.json",
    );

    if (!artifact) throw new Error("The hosting record must contain the evidence digest");

    // Keep the original capture intact and change just the selected evidence row.
    const refuse = async (change: object, expected: RegExp) => {
      const native = closure.outputCapture.native;
      const bundle = { ...native.bundle, sourceEmission: { ...emission, ...change } };
      const outputCapture = { ...closure.outputCapture, native: { ...native, bundle } };
      const bytes = Buffer.from(JSON.stringify({ ...closure, outputCapture }) + "\n");

      artifact.sha256 = digest(bytes);
      await writeClosureEvidence(evidencePath, bytes);
      await writeFile(recordPath, JSON.stringify(record, null, 2) + "\n");
      await expectNativeAdmissionRefusal(directory, expected);
    };
    const withoutRuntime = (requests: Request[]) =>
      requests.filter((row) => row.specifier !== "node:module");
    const { census, final } = emission;
    const noFinal = { ...final, requests: withoutRuntime(final.requests) };

    await refuse({ final: noFinal }, /Unpaired or source-owned Bun runtime import/u);
    await refuse(
      { final: noFinal, census: { ...census, requests: withoutRuntime(census.requests) } },
      /Missing or repeated Bun runtime import evidence/u,
    );

    const callback = census.requests.find((row: Request) => row.specifier === "node:module");

    await refuse(
      { census: { ...census, requests: [...census.requests, callback] } },
      /A source owner competes with Bun's Node runtime callback/u,
    );

    const wrongDirectory = census.requests.map((row: Request) =>
      row === callback ? { ...row, resolveDir: "./sources" } : row,
    );

    await refuse(
      { census: { ...census, requests: wrongDirectory } },
      /unexpected runtime callback directory/u,
    );

    const changedMetadata = structuredClone(census.metafile);
    const inputs = Object.values(changedMetadata.inputs) as {
      imports: { path: string; original?: string }[];
    }[];
    const sourceEdge = inputs.flatMap((input) => input.imports).find((edge) => edge.path);

    if (!sourceEdge) throw new Error("The real Node fixture has no captured input import");

    sourceEdge.original = "node:module";

    await refuse(
      { census: { ...census, metafile: changedMetadata } },
      /A Node metadata edge competes with Bun's runtime import/u,
    );

    const withStatement = (statement: string) => {
      const bytes = Buffer.concat([
        Buffer.from(censusOutput.bytes, "base64"),
        Buffer.from("\n" + statement + "\n"),
      ]);

      return census.outputs.map((row: Output) =>
        row === censusOutput
          ? { ...row, bytes: bytes.toString("base64"), sha256: digest(bytes) }
          : row,
      );
    };

    // A property key and a local parameter do not refer to the imported binding.
    const local = withStatement("void ((createRequire) => ({ createRequire }));");

    expect(() =>
      assertNodeRuntimeEmission({ ...emission, census: { ...census, outputs: local } }),
    ).not.toThrow();

    for (const statement of [
      "void createRequire;",
      'import(("node:module"));',
      'require(("module"));',
      "import(`node:module`);",
    ]) {
      const outputs = withStatement(statement);

      await refuse(
        { census: { ...census, outputs } },
        /The Node output contains an unproven Bun runtime import or use/u,
      );
    }
  }, 240_000);

  test("persists native source-emission callback evidence and rejects a changed return", async () => {
    const routeSource = await readFile(join(nativeSsrFixture, "src/routes/+route.ts"), "utf8");
    const project = await createNativeRouteLoadProject(
      addRouteLoadMember(routeSource, 'async () => ({ marker: "source-emission" })'),
    );
    const pageFilename = join(project.root, "src/routes/+page.tsx");
    const tsconfigFilename = join(project.root, "tsconfig.json");
    const bridgeFilename = join(project.root, "src/routes/static-bridge.mjs");
    const bridgeTypesFilename = join(project.root, "src/routes/static-bridge.d.mts");
    const childFilename = join(project.root, "src/routes/static-nested-child.tsx");
    const lazyFilename = join(project.root, "src/routes/lazy-target.tsx");
    const sharedFilename = join(project.root, "src/routes/shared-source.tsx");
    const plainParentFilename = join(project.root, "src/routes/captured-plain-type-parent.cts");
    const plainParentModuleFilename = join(project.root, "src/routes/plain-type-parent.mjs");
    const plainParentTypesFilename = join(project.root, "src/routes/plain-type-parent.d.mts");
    const explicitParentFilename = join(
      project.root,
      "src/routes/captured-explicit-type-parent.cts",
    );
    const explicitParentModuleFilename = join(project.root, "src/routes/explicit-type-parent.mjs");
    const explicitParentTypesFilename = join(project.root, "src/routes/explicit-type-parent.d.mts");
    const runtimeParentFilename = join(project.root, "src/routes/runtime-parent.mjs");
    const runtimeParentTypesFilename = join(project.root, "src/routes/runtime-parent.d.mts");
    const pageSource =
      'import { PlainShape, plainMarker } from "./plain-type-parent.mjs";\n' +
      'import type { ExplicitShape } from "./explicit-type-parent.mjs";\n' +
      'import { explicitMarker } from "./explicit-type-parent.mjs";\n' +
      'import { SharedSource, runtimeValue } from "./runtime-parent.mjs";\n' +
      'import { nativeSsrState } from "../../native-ssr-state";\n' +
      'import { StaticNestedChild } from "./static-bridge.mjs";\n' +
      "type CombinedShape = PlainShape & ExplicitShape;\n" +
      "const combinedShape: CombinedShape = { label: runtimeValue };\n" +
      "export default function Page() {\n" +
      '  void import("./lazy-target.tsx");\n' +
      '  return <main id="source-emission-page">NATIVE_SSR_REVISION_<i>{nativeSsrState.revision}</i><small>{combinedShape.label}:{plainMarker}:{explicitMarker}</small><StaticNestedChild /><SharedSource /></main>;\n' +
      "}\n";
    const bridgeSource = 'export { StaticNestedChild } from "./static-nested-child.tsx";\n';
    const bridgeTypesSource = 'export { StaticNestedChild } from "./static-nested-child";\n';
    const childSource =
      'import { state } from "hesperia/client";\n' +
      "export function StaticNestedChild() {\n" +
      "  const value = state(7);\n" +
      '  return <strong id="static-nested-child">STATIC_NESTED_CHILD_{value()}</strong>;\n' +
      "}\n";
    const lazySource =
      'import { state } from "hesperia/client";\n' +
      "export function LazyTarget() {\n" +
      "  const value = state(1);\n" +
      '  return <aside id="lazy-target">LAZY_TARGET_{value()}</aside>;\n' +
      "}\n";
    const sharedSource =
      'import * as client from "hesperia/client";\n' +
      "export interface SharedShape { readonly label: string; }\n" +
      'export const runtimeValue = "shared-runtime-value";\n' +
      "export function SharedSource() {\n" +
      "  const value = client.state(3);\n" +
      "  client.effect(() => { void value(); });\n" +
      '  return <aside id="shared-source">SHARED_SOURCE_{value()}</aside>;\n' +
      "}\n";
    const plainParentSource =
      'import { SharedShape } from "./shared-source.tsx";\n' +
      "export type PlainShape = SharedShape;\n" +
      'export const plainMarker = "plain-parent";\n';
    const plainParentModuleSource =
      'export { plainMarker } from "./captured-plain-type-parent.cts";\n';
    const plainParentTypesSource =
      'import type { SharedShape } from "./shared-source";\n' +
      "export type PlainShape = SharedShape;\n" +
      "export declare const plainMarker: string;\n";
    const explicitParentSource =
      'import type { SharedShape } from "./shared-source.tsx";\n' +
      "export type ExplicitShape = SharedShape;\n" +
      'export const explicitMarker = "explicit-parent";\n';
    const explicitParentModuleSource =
      'export { explicitMarker } from "./captured-explicit-type-parent.cts";\n';
    const explicitParentTypesSource =
      'import type { SharedShape } from "./shared-source";\n' +
      "export type ExplicitShape = SharedShape;\n" +
      "export declare const explicitMarker: string;\n";
    const runtimeParentSource =
      'export { SharedSource, runtimeValue } from "./shared-source.tsx";\n';
    const runtimeParentTypesSource =
      'export { SharedSource, runtimeValue } from "./shared-source";\n';

    await writeFile(
      tsconfigFilename,
      JSON.stringify({ compilerOptions: { verbatimModuleSyntax: false } }),
    );
    await writeFile(pageFilename, pageSource);
    await writeFile(bridgeFilename, bridgeSource);
    await writeFile(bridgeTypesFilename, bridgeTypesSource);
    await writeFile(childFilename, childSource);
    await writeFile(lazyFilename, lazySource);
    await writeFile(sharedFilename, sharedSource);
    await writeFile(plainParentFilename, plainParentSource);
    await writeFile(plainParentModuleFilename, plainParentModuleSource);
    await writeFile(plainParentTypesFilename, plainParentTypesSource);
    await writeFile(explicitParentFilename, explicitParentSource);
    await writeFile(explicitParentModuleFilename, explicitParentModuleSource);
    await writeFile(explicitParentTypesFilename, explicitParentTypesSource);
    await writeFile(runtimeParentFilename, runtimeParentSource);
    await writeFile(runtimeParentTypesFilename, runtimeParentTypesSource);

    const prepared = await prepareBuild(project.root);

    if (prepared.buildKind !== "production-server-v3" || prepared.control.kind !== "server")
      throw new Error("The normal native source-emission fixture must produce a server build");

    const buildDirectory = await writeBuild(project.root, prepared);
    const captured = await readTargetedBuild(buildDirectory);

    if (
      !("control" in captured) ||
      captured.control.kind !== "server" ||
      !("serverFiles" in captured.inventory)
    )
      throw new Error("The public Hosting reader must return verified native server artifacts");

    const evidenceBlob = captured.inventory.serverFiles.get("closure-evidence.json");

    if (!evidenceBlob) throw new Error("The verified server inventory has no closure evidence");

    const closure = JSON.parse(await evidenceBlob.text());
    const nativeGraph = closure.targets.server.checked.nativeRequestGraph.graph;
    const sourceEmission = closure.outputCapture.native.bundle.sourceEmission;

    if (!sourceEmission)
      throw new Error("The checked native bundle must retain its actual source-emission capture");

    expect(sourceEmission.version).toBe(1);
    expect(sourceEmission.invocation).toMatchObject({
      runtime: "bun",
      target: "bun",
      format: "esm",
      splitting: true,
      metafile: true,
      tsconfig: null,
    });
    expect(sourceEmission.census.requests.length).toBeGreaterThan(0);
    expect(sourceEmission.census.loads.length).toBeGreaterThan(0);
    expect(sourceEmission.final.outputs.length).toBeGreaterThan(0);

    const normalize = (value: string) => value.replaceAll("\\", "/");
    const endsAt = (value: unknown, suffix: string) =>
      typeof value === "string" && normalize(value).endsWith(suffix);
    const childOrigin = sourceEmission.origins.find((row: { filename: string }) =>
      endsAt(row.filename, "src/routes/static-nested-child.tsx"),
    );

    if (!childOrigin)
      throw new Error("The final checked pair must retain the nested child's descriptor origin");

    expect(childOrigin.sourceDigest).toBe(
      nativeGraph.sources.find((source: { filename: string }) => source.filename === childFilename)
        ?.digest,
    );
    expect(childOrigin.componentIds.length).toBeGreaterThan(0);

    const childRoute = sourceEmission.routes.find(
      (row: { filename: string; alias: string }) =>
        row.alias === childOrigin.alias &&
        endsAt(row.filename, "src/routes/static-nested-child.tsx"),
    );
    const bridgeRoute = sourceEmission.routes.find(
      (row: { filename: string; alias: string }) =>
        row.alias === childOrigin.alias && endsAt(row.filename, "src/routes/static-bridge.mjs"),
    );
    const pageRoute = sourceEmission.routes.find(
      (row: { filename: string; alias: string }) =>
        row.alias === childOrigin.alias && endsAt(row.filename, "src/routes/+page.tsx"),
    );

    expect(childRoute).toMatchObject({
      alias: childOrigin.alias,
      exportName: childOrigin.descriptorExport,
      distance: 0,
    });
    expect(bridgeRoute).toMatchObject({
      alias: childOrigin.alias,
      exportName: childOrigin.alias,
      distance: 1,
      specifier: "./static-nested-child.tsx",
    });
    expect(endsAt(bridgeRoute?.target, "src/routes/static-nested-child.tsx")).toBe(true);
    expect(pageRoute).toMatchObject({
      alias: childOrigin.alias,
      exportName: childOrigin.alias,
      distance: 2,
      specifier: "./static-bridge.mjs",
    });
    expect(endsAt(pageRoute?.target, "src/routes/static-bridge.mjs")).toBe(true);

    const sameRequest = (
      row: { importer: string; kind: string; namespace: string; specifier: string },
      importer: string,
      specifier: string,
    ) => normalize(row.importer).endsWith(importer) && row.specifier === specifier;

    const bridgeRequest = sourceEmission.census.requests.find(
      (row: { importer: string; kind: string; namespace: string; specifier: string }) =>
        sameRequest(row, "src/routes/static-bridge.mjs", "./static-nested-child.tsx"),
    );

    if (!bridgeRequest)
      throw new Error("The source barrel must have a real native resolver callback");

    const graphBridgeEdge = nativeGraph.edges.find(
      (edge: {
        observed: { from: string; specifier: string };
        result: { kind: string; filename?: string; digest?: string };
      }) =>
        edge.observed.from === bridgeFilename &&
        edge.observed.specifier === "./static-nested-child.tsx",
    );

    if (!graphBridgeEdge)
      throw new Error("The checked native graph must retain the selected source-barrel edge");

    expect(bridgeRequest.selection).toStrictEqual(graphBridgeEdge.result);

    if (!bridgeRequest.returned)
      throw new Error("The successful source-barrel request must retain its exact callback return");

    expect(endsAt(bridgeRequest.returned.path, "src/routes/static-nested-child.tsx")).toBe(true);
    expect(typeof bridgeRequest.kind).toBe("string");
    expect(typeof bridgeRequest.namespace).toBe("string");

    const bridgeFinalRequest = sourceEmission.final.requests.find(
      (row: { importer: string; kind: string; namespace: string; specifier: string }) =>
        sameRequest(row, "src/routes/static-bridge.mjs", "./static-nested-child.tsx"),
    );

    expect(bridgeFinalRequest).toStrictEqual(bridgeRequest);

    const originalBridge = sourceEmission.originals.find((row: { filename: string }) =>
      endsAt(row.filename, "src/routes/static-bridge.mjs"),
    );

    expect(originalBridge).toMatchObject({
      origin: "captured",
      code: bridgeSource,
      sourceDigest: nativeGraph.sources.find(
        (source: { filename: string }) => source.filename === bridgeFilename,
      )?.digest,
    });

    const censusBridgeLoad = sourceEmission.census.loads.find((row: { filename: string }) =>
      endsAt(row.filename, "src/routes/static-bridge.mjs"),
    );
    const finalBridgeLoad = sourceEmission.final.loads.find((row: { filename: string }) =>
      endsAt(row.filename, "src/routes/static-bridge.mjs"),
    );

    expect(censusBridgeLoad?.contents).toBe(bridgeSource);
    expect(finalBridgeLoad?.contents.startsWith(bridgeSource)).toBe(true);
    expect(finalBridgeLoad?.contents).toContain(childOrigin.alias);

    const censusInputs = sourceEmission.census.metafile.inputs as
      | Record<
          string,
          {
            readonly imports?: readonly { readonly path: string; readonly external?: boolean }[];
          }
        >
      | undefined;

    if (!censusInputs) throw new Error("The native census must preserve Bun's full input metadata");

    const findInput = (suffix: string) =>
      Object.entries(censusInputs).find(([filename]) => normalize(filename).endsWith(suffix))?.[1];
    const censusOutputs = sourceEmission.census.metafile.outputs as
      | Record<
          string,
          {
            readonly inputs?: Record<string, { readonly bytesInOutput: number }>;
          }
        >
      | undefined;

    if (!censusOutputs) throw new Error("The native census must retain output input contributions");

    const bridgeContributions = Object.values(censusOutputs).flatMap((output) =>
      Object.entries(output.inputs ?? {})
        .filter(([filename]) => endsAt(filename, "src/routes/static-bridge.mjs"))
        .map(([, input]) => input.bytesInOutput),
    );

    expect(bridgeContributions.length).toBeGreaterThan(0);
    expect(bridgeContributions.every((bytes) => bytes === 0)).toBe(true);

    const plainParentInput = findInput("src/routes/captured-plain-type-parent.cts");
    const explicitParentInput = findInput("src/routes/captured-explicit-type-parent.cts");

    if (!plainParentInput || !explicitParentInput)
      throw new Error("The native input table must retain both captured type-parent modules");

    const plainSharedRow = plainParentInput.imports?.find((row) =>
      row.path.endsWith("shared-source.tsx"),
    );
    const explicitSharedRow = explicitParentInput.imports?.find((row) =>
      row.path.endsWith("shared-source.tsx"),
    );

    expect(plainSharedRow?.external).toBe(true);
    expect(explicitSharedRow).toBeUndefined();
    expect(
      sourceEmission.census.requests.some(
        (row: { importer: string; specifier: string }) =>
          normalize(row.importer).endsWith("src/routes/captured-plain-type-parent.cts") &&
          row.specifier === "./shared-source.tsx",
      ),
    ).toBe(false);
    expect(
      sourceEmission.census.requests.some(
        (row: { importer: string; specifier: string }) =>
          normalize(row.importer).endsWith("src/routes/captured-explicit-type-parent.cts") &&
          row.specifier === "./shared-source.tsx",
      ),
    ).toBe(false);

    const plainOriginal = sourceEmission.originals.find((row: { filename: string }) =>
      endsAt(row.filename, "src/routes/captured-plain-type-parent.cts"),
    );
    const explicitOriginal = sourceEmission.originals.find((row: { filename: string }) =>
      endsAt(row.filename, "src/routes/captured-explicit-type-parent.cts"),
    );

    expect(plainOriginal).toMatchObject({
      origin: "captured",
      loader: "ts",
      code: plainParentSource,
    });
    expect(explicitOriginal).toMatchObject({
      origin: "captured",
      loader: "ts",
      code: explicitParentSource,
    });

    const plainParentLoad = sourceEmission.census.loads.find((row: { filename: string }) =>
      endsAt(row.filename, "src/routes/captured-plain-type-parent.cts"),
    );
    const explicitParentLoad = sourceEmission.census.loads.find((row: { filename: string }) =>
      endsAt(row.filename, "src/routes/captured-explicit-type-parent.cts"),
    );

    expect(plainParentLoad).toMatchObject({
      loader: "ts",
      contents: plainParentSource,
    });
    expect(explicitParentLoad).toMatchObject({
      loader: "ts",
      contents: explicitParentSource,
    });

    const sharedOrigin = sourceEmission.origins.find((row: { filename: string }) =>
      endsAt(row.filename, "src/routes/shared-source.tsx"),
    );
    const originalShared = sourceEmission.originals.find((row: { filename: string }) =>
      endsAt(row.filename, "src/routes/shared-source.tsx"),
    );

    if (!sharedOrigin || !originalShared)
      throw new Error("The shared runtime target must remain bound to its actual compiler origin");

    const sharedSourceEvidence = nativeGraph.sources.find(
      (source: { filename: string }) => source.filename === sharedFilename,
    );

    expect(sharedOrigin.sourceDigest).toBe(sharedSourceEvidence?.digest);
    expect(sharedOrigin.componentIds.length).toBeGreaterThan(0);
    expect(originalShared).toMatchObject({
      origin: "compiler",
      sourceDigest: sharedSourceEvidence?.digest,
    });
    expect(
      sourceEmission.census.loads.find((row: { filename: string }) =>
        endsAt(row.filename, "src/routes/shared-source.tsx"),
      )?.contents,
    ).toBe(originalShared.code);

    const runtimeSharedRequest = sourceEmission.census.requests.find(
      (row: { importer: string; kind: string; namespace: string; specifier: string }) =>
        sameRequest(row, "src/routes/runtime-parent.mjs", "./shared-source.tsx"),
    );

    if (!runtimeSharedRequest)
      throw new Error("The runtime parent must retain its own real request to the shared source");

    const graphRuntimeEdge = nativeGraph.edges.find(
      (edge: {
        observed: { from: string; specifier: string };
        result: { kind: string; filename?: string; digest?: string };
      }) =>
        edge.observed.from === runtimeParentFilename &&
        edge.observed.specifier === "./shared-source.tsx",
    );

    if (!graphRuntimeEdge)
      throw new Error(
        "The checked compiler pair must retain the runtime parent's shared-source edge",
      );

    expect(runtimeSharedRequest.selection).toStrictEqual(graphRuntimeEdge.result);

    if (!runtimeSharedRequest.returned)
      throw new Error("The successful runtime request must retain its exact callback return");

    expect(endsAt(runtimeSharedRequest.returned.path, "src/routes/shared-source.tsx")).toBe(true);

    const sharedOriginRoute = sourceEmission.routes.find(
      (row: { filename: string; alias: string }) =>
        row.alias === sharedOrigin.alias && endsAt(row.filename, "src/routes/shared-source.tsx"),
    );
    const runtimeParentRoute = sourceEmission.routes.find(
      (row: { filename: string; alias: string }) =>
        row.alias === sharedOrigin.alias && endsAt(row.filename, "src/routes/runtime-parent.mjs"),
    );

    expect(sharedOriginRoute).toMatchObject({
      alias: sharedOrigin.alias,
      exportName: sharedOrigin.descriptorExport,
      distance: 0,
    });
    expect(runtimeParentRoute).toMatchObject({
      alias: sharedOrigin.alias,
      exportName: sharedOrigin.alias,
      distance: 1,
      specifier: "./shared-source.tsx",
    });
    expect(endsAt(runtimeParentRoute?.target, "src/routes/shared-source.tsx")).toBe(true);
    expect(
      sourceEmission.routes.some(
        (row: { filename: string; alias: string }) =>
          row.alias === sharedOrigin.alias &&
          (endsAt(row.filename, "src/routes/captured-plain-type-parent.cts") ||
            endsAt(row.filename, "src/routes/captured-explicit-type-parent.cts")),
      ),
    ).toBe(false);

    const pageDynamicRequest = sourceEmission.census.requests.find(
      (row: { importer: string; kind: string; namespace: string; specifier: string }) =>
        sameRequest(row, "src/routes/+page.tsx", "./lazy-target.tsx"),
    );

    if (!pageDynamicRequest)
      throw new Error("The original finite dynamic import must retain its native callback");

    expect(pageDynamicRequest.kind).toMatch(/dynamic/iu);
    const lazyOrigin = sourceEmission.origins.find((row: { filename: string }) =>
      endsAt(row.filename, "src/routes/lazy-target.tsx"),
    );

    if (!lazyOrigin)
      throw new Error("The dynamic component must retain its own compiled source origin");

    expect(
      sourceEmission.routes.find(
        (row: { filename: string; alias: string }) =>
          row.alias === lazyOrigin.alias && endsAt(row.filename, "src/routes/lazy-target.tsx"),
      ),
    ).toMatchObject({
      alias: lazyOrigin.alias,
      exportName: lazyOrigin.descriptorExport,
      distance: 0,
    });
    expect(
      sourceEmission.routes.some(
        (row: { filename: string; alias: string }) =>
          row.alias === lazyOrigin.alias && endsAt(row.filename, "src/routes/+page.tsx"),
      ),
    ).toBe(false);

    const verifiedOutputDigests = new Set<string>();

    for (const blob of captured.inventory.serverFiles.values()) {
      verifiedOutputDigests.add(
        createHash("sha256")
          .update(new Uint8Array(await blob.arrayBuffer()))
          .digest("hex"),
      );
    }

    for (const output of sourceEmission.final.outputs as {
      readonly path: string;
      readonly bytes: string;
      readonly sha256: string;
    }[]) {
      const bytes = Buffer.from(output.bytes, "base64");

      expect(createHash("sha256").update(bytes).digest("hex")).toBe(output.sha256);
      expect(verifiedOutputDigests.has(output.sha256)).toBe(true);
    }

    const recordPath = join(buildDirectory, "hesperia-build.json");
    const record = JSON.parse(await readFile(recordPath, "utf8"));
    const serverEvidencePath = join(
      buildDirectory,
      record.serverDirectory,
      "closure-evidence.json",
    );
    const changedClosure = JSON.parse(await evidenceBlob.text());
    const changedEmission = changedClosure.outputCapture.native.bundle.sourceEmission;
    const changedRequest = changedEmission.census.requests.find(
      (row: { importer: string; kind: string; namespace: string; specifier: string }) =>
        sameRequest(row, "src/routes/static-bridge.mjs", "./static-nested-child.tsx"),
    );

    if (!changedRequest)
      throw new Error("The persisted source-emission evidence must retain the original request");

    if (!changedRequest.returned)
      throw new Error("The selected mutation control must have an original callback return");

    changedRequest.returned.path += ".changed";
    const changedEvidenceBytes = Buffer.from(JSON.stringify(changedClosure) + "\n");
    const artifact = record.control.hosting.serverArtifacts.find(
      (row: { path: string; sha256: string }) => row.path === "closure-evidence.json",
    );

    if (!artifact)
      throw new Error("The outer hosting record must retain the evidence artifact digest");

    artifact.sha256 = createHash("sha256").update(changedEvidenceBytes).digest("hex");
    await writeClosureEvidence(serverEvidencePath, changedEvidenceBytes);
    await writeFile(recordPath, JSON.stringify(record, null, 2) + "\n");

    await expectNativeAdmissionRefusal(
      buildDirectory,
      /source[- ]?emission|native resolver|callback return|original\/final actual native request\/return/iu,
    );
  }, 240_000);

  test("captures V2 package-import graphs with each target's actual resolver lineage", async () => {
    const root = await temporaryProject(false);

    await linkFrameworkPackages(root, { hosting: true });

    await mkdir(join(root, "src/routes"), { recursive: true });

    const manifestFilename = join(root, "package.json");
    const pageFilename = join(root, "src/routes/+page.tsx");
    const nodeFilename = join(root, "src/routes/node-choice.js");
    const browserFilename = join(root, "src/routes/browser-choice.js");
    const defaultFilename = join(root, "src/routes/default-choice.js");
    const overrideFilename = join(root, "src/routes/browser-override.ts");
    const browserOverride = "./src/routes/browser-override.ts";

    await writeFile(
      manifestFilename,
      JSON.stringify(
        {
          name: "hesperia-native-package-import-fixture",
          private: true,
          type: "module",
          imports: {
            "#choice": {
              node: "./src/routes/node-choice.js",
              browser: "./src/routes/browser-choice.js",
              default: "./src/routes/default-choice.js",
            },
          },
        },
        null,
        2,
      ),
    );

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({
        target: { version: 1, runtime: "node", profile: "fetch" },
        resolutionOverrides: { browser: { "#choice": browserOverride } },
      }),
    );

    await writeFile(
      join(root, "app.tsx"),
      `import type { Component, Rendered } from "hesperia";

export default function App(props: Component.Props<{ children: Rendered }>) {
  return <html><head></head><body>{props.children()}</body></html>;
}`,
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "required", stream: "forbidden", ssg: "forbidden", hydration: "required" } });',
    );

    await writeFile(
      pageFilename,
      'import { choice } from "#choice"; export default function Page() { return <main>{choice}</main>; }',
    );

    await writeFile(nodeFilename, 'export const choice = "node";');
    await writeFile(browserFilename, 'export const choice = "browser";');
    await writeFile(defaultFilename, 'export const choice = "default";');
    await writeFile(overrideFilename, 'export const choice = "browser override";');

    const prepared = await prepareBuild(root);
    const output = await writeBuild(root, prepared);
    const captured = await readTargetedBuild(output);

    if (
      !("control" in captured) ||
      captured.control.kind !== "server" ||
      !("serverFiles" in captured.inventory)
    )
      throw new Error("The package-import fixture must produce a captured server build");

    const closureBlob = captured.inventory.serverFiles.get("closure-evidence.json");

    if (!closureBlob) throw new Error("The captured server build has no closure evidence");

    const closure = JSON.parse(await closureBlob.text());
    const serverCheckedGraph = closure.targets.server.checked.resolverGraph;
    const serverNativeRequestGraph = closure.targets.server.checked.nativeRequestGraph.graph;
    const serverDeliveredGraph = closure.targets.server.delivered.resolverGraph;
    const resumeCheckedGraph = closure.targets.resume.checked.resolverGraph;
    const resumeDeliveredGraph = closure.targets.resume.delivered.resolverGraph;
    const graphs = [
      serverCheckedGraph,
      serverNativeRequestGraph,
      serverDeliveredGraph,
      resumeCheckedGraph,
      resumeDeliveredGraph,
    ];

    expect(graphs.map((graph) => graph.version)).toStrictEqual([2, 2, 2, 2, 2]);

    const edgeForPage = (graph: typeof serverCheckedGraph) => {
      const edges = graph.edges.filter(
        (edge: { readonly observed: { readonly from: unknown; readonly specifier: unknown } }) =>
          edge.observed.from === pageFilename && edge.observed.specifier === "#choice",
      );

      expect(edges).toHaveLength(1);

      return edges[0]!;
    };
    const nativeEdges = [
      edgeForPage(serverCheckedGraph),
      edgeForPage(serverNativeRequestGraph),
      edgeForPage(serverDeliveredGraph),
    ];
    const browserEdges = [edgeForPage(resumeCheckedGraph), edgeForPage(resumeDeliveredGraph)];

    for (const edge of nativeEdges) {
      expect(edge).toMatchObject({
        observed: {
          outcome: "resolved",
          resolvedFilename: nodeFilename,
          packageImportScope: {
            issuer: { canonical: pageFilename },
            kind: "walked",
            terminal: {
              kind: "manifest",
              path: { canonical: manifestFilename },
            },
            selection: {
              kind: "target",
              key: "#choice",
              targetPath: { canonical: nodeFilename },
            },
          },
          provenance: {
            packageImport: "#choice",
            packageManifest: manifestFilename,
          },
        },
        result: {
          kind: "resolved",
          filename: nodeFilename,
          provenance: {
            packageImport: "#choice",
            packageManifest: manifestFilename,
          },
        },
      });

      expect(edge.observed.conditionPath).toContain("node");

      expect(edge.observed.packageImportScope.issuer.requested).toBe(pageFilename);

      expect(edge.observed.packageImportScope.selection.conditionPath).toContain("node");

      expect(edge.observed.packageImportScope.selection.targetPath.requested).toBe(nodeFilename);

      expect(edge.observed.provenance.conditionPath).toStrictEqual(
        edge.result.provenance.conditionPath,
      );

      expect(edge.observed.resolvedDigest).toBe(edge.result.digest);

      expect(Object.hasOwn(edge.observed.provenance, "packageSubpath")).toBe(false);

      expect(Object.hasOwn(edge.result.provenance, "packageSubpath")).toBe(false);
    }

    const nativeManifest = serverNativeRequestGraph.manifests.find(
      (item: { readonly filename: string }) => item.filename === manifestFilename,
    );

    expect(nativeManifest).toMatchObject({
      packageName: "hesperia-native-package-import-fixture",
      exportsPresent: false,
      importsPresent: true,
    });

    for (const edge of browserEdges) {
      expect(edge).toMatchObject({
        observed: {
          outcome: "resolved",
          resolvedFilename: overrideFilename,
          packageImportScope: {
            issuer: { canonical: pageFilename },
            kind: "not-walked",
            reason: "explicit-override",
          },
        },
        result: {
          kind: "resolved",
          filename: overrideFilename,
        },
      });

      expect(Object.hasOwn(edge.observed.packageImportScope, "absent")).toBe(false);

      expect(Object.hasOwn(edge.observed.packageImportScope, "terminal")).toBe(false);

      expect(Object.hasOwn(edge.observed.packageImportScope, "selection")).toBe(false);

      expect(Object.hasOwn(edge.observed.provenance, "packageImport")).toBe(false);

      expect(Object.hasOwn(edge.result.provenance, "packageImport")).toBe(false);
    }

    const serverLineage = closure.targets.server.checked.resolverInvocations;
    const resumeLineage = closure.targets.resume.checked.resolverInvocations;
    const serverConstruction = serverLineage.find(
      (item: { readonly operation: string }) => item.operation === "construct",
    );
    const resumeConstruction = resumeLineage.find(
      (item: { readonly operation: string }) => item.operation === "construct",
    );

    expect(serverLineage[0]?.operation).toBe("construct");

    expect(resumeLineage[0]?.operation).toBe("construct");

    expect(
      serverLineage
        .slice(1)
        .every(
          (item: { readonly operation: string }) => item.operation === "forkWithGeneratedSources",
        ),
    ).toBe(true);

    expect(
      resumeLineage
        .slice(1)
        .every(
          (item: { readonly operation: string }) => item.operation === "forkWithGeneratedSources",
        ),
    ).toBe(true);

    expect(serverConstruction).toMatchObject({
      conditionsArgument: serverNativeRequestGraph.conditions,
      effectiveConditions: serverCheckedGraph.effectiveConditions,
      overrides: {},
    });

    expect(resumeConstruction).toMatchObject({
      conditionsArgument: null,
      effectiveConditions: resumeCheckedGraph.effectiveConditions,
      overrides: { "#choice": browserOverride },
    });

    expect(serverLineage).not.toStrictEqual(resumeLineage);

    expect(serverCheckedGraph.overrides).toStrictEqual({});

    expect(serverNativeRequestGraph.overrides).toStrictEqual({});

    expect(serverDeliveredGraph.overrides).toStrictEqual({});

    expect(resumeCheckedGraph.overrides).toStrictEqual({ "#choice": browserOverride });

    expect(resumeDeliveredGraph.overrides).toStrictEqual({ "#choice": browserOverride });
  });

  test("an unmarked V4 rebuild keeps its previous mount and asset binding", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src/routes"), { recursive: true });
    await writeBrowserStaticPolicy(root);
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({
        mountURL: "/",
        target: { version: 1, runtime: "browser", profile: "static" },
      }),
    );
    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Legacy V4 binding</main>; }",
    );
    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body>Built once</body></html>; }",
    );

    const first = await prepareBuild(root);
    const output = await writeBuild(root, first);
    const recordPath = join(output, "hesperia-build.json");
    const legacyRecord = JSON.parse(await readFile(recordPath, "utf8")) as {
      control: { hosting: { standaloneMountURL: string } };
      deploymentOrigin?: unknown;
    };

    expect(legacyRecord.control.hosting.standaloneMountURL).toBe("/");
    expect(Object.hasOwn(legacyRecord, "deploymentOrigin")).toBe(true);

    // Keep the real V4 capture and remove only the additive key emitted by the newer writer.
    delete legacyRecord.deploymentOrigin;

    const legacyBytes = JSON.stringify(legacyRecord, null, 2) + "\n";

    await writeFile(recordPath, legacyBytes);

    const legacy = await readTargetedBrowserCapture(output);

    if (!("deployment" in legacy)) throw new Error("Expected unmarked V4 deployment");

    expect(await readFile(recordPath, "utf8")).toBe(legacyBytes);
    expect(Object.hasOwn(JSON.parse(legacyBytes), "deploymentOrigin")).toBe(false);
    expect(legacy.deployment.mountPathname).toBe("/");
    expect(legacy.deployment.generatedAssets.root).toEqual({
      kind: "path",
      pathname: "/_hesperia/",
    });
    const previousAssets = legacy.deployment.generatedAssets;

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({
        mountURL: "/dashboard",
        target: { version: 1, runtime: "browser", profile: "static" },
      }),
    );

    const second = await prepareBuild(root);

    if ("serverFiles" in second) throw new Error("Expected a browser build");

    expect(second.hosting.standaloneMountURL).toBe("/dashboard");
    await writeBuild(root, second);

    const rebuilt = await readTargetedBrowserCapture(output);

    if (!("deployment" in rebuilt)) throw new Error("Expected rebuilt V4 deployment");

    expect(rebuilt.control.hosting.standaloneMountURL).toBe("/dashboard");
    expect(rebuilt.deployment.mountPathname).toBe("/");
    expect(rebuilt.deployment.generatedAssets).toEqual(previousAssets);

    const preview = await previewProject(root, 0);

    try {
      const rootDocument = await fetch(new URL("/", preview.url), {
        headers: { accept: "text/html" },
        signal: AbortSignal.timeout(10_000),
      });

      expect(rootDocument.status).toBe(200);
      await rootDocument.arrayBuffer();

      const changedMount = await fetch(new URL("/dashboard", preview.url), {
        headers: { accept: "text/html" },
        signal: AbortSignal.timeout(10_000),
      });

      expect(changedMount.status).toBe(404);
      await changedMount.arrayBuffer();
    } finally {
      await preview.close();
    }

    const rebuiltRecord = JSON.parse(await readFile(recordPath, "utf8")) as {
      deploymentOrigin?: unknown;
    };

    expect(rebuiltRecord.deploymentOrigin).toEqual({
      mount: "unknown",
      generatedAssetRoot: "unknown",
    });
  });

  test("keeps public, routed and generated responses distinct at a shared pathname", async () => {
    const root = await temporaryProject();
    const route = join(root, "src", "routes", "[prefix]", "[file]");
    const output = join(root, ".hesperia", "build");
    const recordPath = join(output, "hesperia-build.json");
    const applicationOrigin = "https://app.example.test";
    const assetOrigin = "https://static.example.test";
    const pathname = "/shop/deploy/startup.js";
    const applicationURL = applicationOrigin + pathname;
    const startupURL = assetOrigin + pathname;
    const neighboringURL = applicationOrigin + "/shop/deploy/neighbor";
    const publicBytes = "// captured public startup file";

    await mkdir(route, { recursive: true });
    await mkdir(join(root, "public", "deploy"), { recursive: true });
    await writeFile(join(root, "public", "deploy", "startup.js"), publicBytes);
    await writeBrowserStaticPolicy(root);
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({
        mountURL: "/shop",
        target: { version: 1, runtime: "browser", profile: "static" },
      }),
    );
    await writeFile(
      join(root, "app.tsx"),
      "export default function App(props: { children: () => unknown }) { return <html><head></head><body>{props.children()}</body></html>; }",
    );
    await writeFile(
      join(route, "+page.tsx"),
      "export default function Page() { return <main>Authored asset-like route</main>; }",
    );

    const built = await prepareBuild(root);

    await writeBuild(root, built);
    const previous = await readFile(recordPath);
    const overlapping = { baseURL: applicationOrigin + "/shop/deploy/" };

    await expect(writeBuild(root, built, { generatedAssets: overlapping })).rejects.toThrow(
      `applicationOrigin is required for ambiguous generated destination: ${pathname}`,
    );
    expect(await readFile(recordPath)).toEqual(previous);

    await expect(
      writeBuild(root, built, { applicationOrigin, generatedAssets: overlapping }),
    ).rejects.toThrow(`Generated resource collides with captured public file: ${pathname}`);
    expect(await readFile(recordPath)).toEqual(previous);

    await expect(
      writeBuild(root, built, {
        applicationOrigin,
        generatedAssets: { baseURL: applicationOrigin + "/shop/routes-only/" },
      }),
    ).rejects.toThrow(
      "Generated resource collides with captured page: /shop/routes-only/startup.js",
    );
    expect(await readFile(recordPath)).toEqual(previous);

    await writeBuild(root, built, {
      applicationOrigin,
      generatedAssets: { baseURL: assetOrigin + "/shop/deploy/" },
    });

    const captured = await readTargetedBuild(output);

    if (
      !("deployment" in captured) ||
      captured.control.kind !== "browser" ||
      "serverFiles" in captured.inventory
    ) {
      throw new Error("Expected a browser/static V4 deployment record");
    }

    expect(captured.deployment).toMatchObject({
      version: 2,
      applicationOrigin,
      mountPathname: "/shop",
    });
    const routing = await readBrowserStaticRouting(captured.inventory);

    expect(classifyBrowserStaticPath(routing, new URL(applicationURL))).toEqual({
      kind: "public",
      urlPath: "/deploy/startup.js",
    });
    expect(classifyBrowserStaticPath(routing, new URL(neighboringURL))).toEqual({
      kind: "page",
      routeId: "/[prefix]/[file]",
      status: 200,
    });

    const resource = await createTargetedHost(captured);

    try {
      const headers = { accept: "text/html" };
      const publicFile = await resource.host.handle(new Request(applicationURL, { headers }));
      const contents = await publicFile?.text();

      expect(publicFile?.status).toBe(200);
      expect(contents).toBe(publicBytes);

      const page = await resource.host.handle(new Request(neighboringURL, { headers }));
      const html = await page?.text();

      expect(page?.status).toBe(200);
      expect(page?.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(html).toContain(`src="${startupURL}"`);

      const startup = await resource.host.handle(new Request(startupURL, { headers }));
      const javascript = await startup?.text();

      expect(startup?.status).toBe(200);
      expect(startup?.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(javascript).toContain('await start("/shop",');

      for (const [url, get] of [
        [applicationURL, publicFile],
        [neighboringURL, page],
        [startupURL, startup],
      ] as const) {
        const head = await resource.host.handle(new Request(url, { method: "HEAD", headers }));

        await head?.text();
        expect(head?.status).toBe(200);
        expect(head?.body).toBeNull();
        expect(head?.headers.get("content-type")).toBe(get?.headers.get("content-type"));
        expect(head?.headers.get("content-length")).toBe(get?.headers.get("content-length"));
      }
    } finally {
      await resource.close();
    }
  });

  test("browser preview serves retained assets at their published paths", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src/routes"), { recursive: true });
    await writeBrowserStaticPolicy(root);
    await mkdir(join(root, "public"));
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );
    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body></body></html>; }",
    );
    const page = join(root, "src/routes/+page.tsx");
    const robots = join(root, "public/robots.txt");

    await writeFile(page, "export default function Page() { return <main>Original page</main>; }");
    await writeFile(robots, "original public file");

    const first = await prepareBuild(root);

    if (first.buildKind !== "production-browser-v2")
      throw new Error("The first preview must include the public file inventory");

    await writeBuild(root, first, { generatedAssets: { baseURL: "/first-assets" } });
    await writeFile(
      page,
      "export default function Page() { return <main>Replacement page</main>; }",
    );
    await writeFile(robots, "replacement public file");

    const second = await prepareBuild(root);

    if (second.buildKind !== "production-browser-v2")
      throw new Error("The replacement preview must include the public file inventory");

    const earlierModule = first.hosting.assets.find(
      ({ path }) => path.endsWith(".js") && !second.files.has(path),
    );

    if (!earlierModule) throw new Error("Expected a JavaScript module unique to the first build");

    const original = await previewProject(root, 0);
    const earlierPath = "/first-assets" + earlierModule.path;

    try {
      const response = await fetch(new URL(earlierPath, original.url));

      expect(response.status).toBe(200);
      expect(await response.arrayBuffer()).toEqual(
        await first.files.get(earlierModule.path)!.arrayBuffer(),
      );
    } finally {
      await original.close();
    }

    await writeBuild(root, second, { generatedAssets: { baseURL: "/second-assets" } });
    const replacement = await previewProject(root, 0);

    try {
      const response = await fetch(
        new URL("/second-assets" + second.hosting.startupAsset, replacement.url),
      );

      expect(response.status).toBe(200);
      expect(await response.arrayBuffer()).toEqual(
        await second.files.get(second.hosting.startupAsset)!.arrayBuffer(),
      );
      expect(await (await fetch(new URL("/robots.txt", replacement.url))).text()).toBe(
        "replacement public file",
      );
      expect((await fetch(new URL("/first-assets/startup.js", replacement.url))).status).toBe(404);
      expect(
        (await fetch(new URL("/second-assets" + earlierModule.path, replacement.url))).status,
      ).toBe(404);

      const retained = await fetch(new URL(earlierPath, replacement.url));
      const retainedBytes = await retained.arrayBuffer();

      expect(retained.status).toBe(200);
      expect(retained.headers.get("content-type")).toBe(earlierModule.contentType);
      expect(retainedBytes).toEqual(await first.files.get(earlierModule.path)!.arrayBuffer());
    } finally {
      await replacement.close();
    }

    const collidingRoute = join(root, "src/routes", earlierPath.slice(1));

    await mkdir(collidingRoute, { recursive: true });
    await writeFile(
      join(collidingRoute, "+page.tsx"),
      "export default function Page() { return <main>Authored route</main>; }",
    );
    const colliding = await prepareBuild(root);
    const recordPath = join(root, ".hesperia/build/hesperia-build.json");
    const previous = await readFile(recordPath);

    await expect(
      writeBuild(root, colliding, { generatedAssets: { baseURL: "/second-assets" } }),
    ).rejects.toThrow(`Retained generated asset collides with application path: ${earlierPath}`);
    expect(await readFile(recordPath)).toEqual(previous);

    const overlappingPreview = await captureRejection(
      previewProject(root, 0, { mountURL: earlierPath }).then((preview) => preview.close()),
    );

    expect(overlappingPreview).toMatchObject({
      message: `Retained generated asset collides with application path: ${earlierPath}`,
    });

    const retainedPreview = await previewProject(root, 0);

    try {
      const response = await fetch(new URL(earlierPath, retainedPreview.url));

      expect(response.status).toBe(200);
      expect(await response.arrayBuffer()).toEqual(
        await first.files.get(earlierModule.path)!.arrayBuffer(),
      );
    } finally {
      await retainedPreview.close();
    }

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );
    const sameMount = await prepareBuild(root);

    await expect(writeBuild(root, sameMount)).rejects.toThrow(
      "Retained generated asset collides with application path",
    );
    expect(await readFile(recordPath)).toEqual(previous);

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({
        mountURL: "/legacy-next",
        target: { version: 1, runtime: "browser", profile: "static" },
      }),
    );
    const movedMount = await prepareBuild(root);

    await writeBuild(root, movedMount);
    const movedPreview = await previewProject(root, 0);

    try {
      const page = await fetch(new URL("/legacy-next", movedPreview.url), {
        headers: { accept: "text/html" },
      });

      await page.text();
      expect(page.status).toBe(200);
      expect(page.headers.get("content-type")).toContain("text/html");

      const retained = await fetch(new URL(earlierPath, movedPreview.url));

      expect(retained.status).toBe(200);
      expect(await retained.arrayBuffer()).toEqual(
        await first.files.get(earlierModule.path)!.arrayBuffer(),
      );
    } finally {
      await movedPreview.close();
    }

    const overlappingLegacyPreview = await captureRejection(
      previewProject(root, 0, { mountURL: "/" }).then((preview) => preview.close()),
    );

    expect(overlappingLegacyPreview).toMatchObject({
      message: expect.stringContaining("Retained generated asset collides with application path"),
    });
  });

  test("checks imported modules outside src in the same source snapshot", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      'import { api } from "../../api.ts"; export default function Page() { return <main>{api}</main>; }',
    );

    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body></body></html>; }",
    );

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
    );

    await writeFile(join(root, "api.ts"), 'export { api } from "./backend.ts";');

    await writeFile(join(root, "backend.ts"), "export const api: string = 42;");

    const sources = await readProject(root);

    expect(sources.get(join(root, "api.ts"))).toContain('"./backend.ts"');

    expect(sources.get(join(root, "backend.ts"))).toContain("42");

    const diagnostics = await checkSources(sources, root);

    expect(
      diagnostics.some(
        (item) => item.code === "TS2322" && item.filename === join(root, "backend.ts"),
      ),
    ).toBe(true);

    expect(await captureRejection(prepareBuild(root))).toMatchObject({
      message: expect.stringContaining("checking failed"),
    });
  });

  test("browser builds accept generic dynamic execution in an imported JavaScript module", async () => {
    const root = await temporaryProject();
    const helper = join(root, "ordinary.js");
    const helperSource = `const run = eval;
export const value = [
  eval('"d308-eval-value"'),
  Function('return "d308-function-value"')(),
  (0, eval)('"d308-sequence-value"'),
  eval?.('"d308-optional-value"'),
  run('"d308-alias-value"'),
  Function.call(null, 'return "d308-call-value"')(),
  Function.apply(null, ['return "d308-apply-value"'])(),
  Function.bind(null, 'return "d308-bind-value"')()(),
];`;
    const pageSource = `import { value } from "../../ordinary.js";
export default function Page() { return <main>{value.join(",")}</main>; }`;

    await mkdir(join(root, "src/routes"), { recursive: true });
    await writeBrowserStaticPolicy(root);
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );
    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body></body></html>; }",
    );
    await writeFile(join(root, "src/routes/+page.tsx"), pageSource);
    await writeFile(helper, helperSource);
    await writeFile(join(root, "ordinary.d.ts"), "export declare const value: string[];");

    const built = await prepareBuild(root);
    const scripts = await Promise.all(
      [...built.files.entries()]
        .filter(([filename]) => filename.endsWith(".js"))
        .map(([, file]) => file.text()),
    );
    const emitted = scripts.join("\n");

    expect(emitted).toContain("d308-eval-value");
    expect(emitted).toContain("d308-function-value");
    expect(emitted).toContain("d308-sequence-value");
    expect(emitted).toContain("d308-optional-value");
    expect(emitted).toContain("d308-alias-value");
    expect(emitted).toContain("d308-call-value");
    expect(emitted).toContain("d308-apply-value");
    expect(emitted).toContain("d308-bind-value");
  });

  test("maps transformed diagnostics to the mapped source and its captured text", async () => {
    const root = await temporaryProject();
    const filename = join(root, "author.ts");
    const vendor = join(root, "vendor.ts");
    const authored = "export const authored: string = 1;\nexport const retained = true;";
    const injected = 'export const fromVendor: number = "wrong";';
    const authoredLines = authored.split("\n");
    const plugin: Plugin = {
      name: "mapped-diagnostic-fixture",

      transformSource(input) {
        if (input.filename !== filename) return undefined;

        return {
          code: `${injected}\n${input.current}`,
          map: pluginSourceMap(
            [
              { filename: vendor, content: injected },
              { filename, content: input.current },
            ],
            identityMappings([
              { generatedLine: 0, sourceIndex: 0, originalLine: 0, text: injected },
              ...authoredLines.map((text, originalLine) => ({
                generatedLine: originalLine + 1,
                sourceIndex: 1,
                originalLine,
                text,
              })),
            ]),
          ),
        };
      },
    };

    const diagnostics = await checkSources(new Map([[filename, authored]]), root, {
      allowUnsafeHTML: false,
      channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
      mountURL: "/",
      developmentRuntime: "bun",
      resolutionOverrides: { browser: {} },
      plugins: [plugin],
    });
    const authorDiagnostics = diagnostics.filter(
      (item) => item.code === "TS2322" && item.filename === filename,
    );
    const vendorDiagnostic = diagnostics.find(
      (item) => item.code === "TS2322" && item.filename === vendor,
    );

    const authoredSpan = {
      start: authored.indexOf("authored"),
      end: authored.indexOf("authored") + "authored".length,
    };

    expect(authorDiagnostics).toHaveLength(1);

    expect(authorDiagnostics.map((item) => item.span)).toStrictEqual([authoredSpan]);

    expect(vendorDiagnostic?.span).toStrictEqual({
      start: injected.indexOf("fromVendor"),
      end: injected.indexOf("fromVendor") + "fromVendor".length,
    });
  });

  test("the emitted CLI preserves help, command, and port contracts", async () => {
    const root = await temporaryProject();
    const executable = resolve(import.meta.dir, "../../packages/tooling/dist/cli.js");

    const invoke = async (...arguments_: string[]) => {
      const child = Bun.spawn([process.execPath, executable, ...arguments_], {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);

      return { code, stdout, stderr };
    };

    for (const arguments_ of [[], ["--help"], ["help"], ["--help", "extra"], ["help", "extra"]]) {
      const help = await invoke(...arguments_);

      expect(help.code).toBe(0);

      expect(help.stdout).toBe(
        "hesperia init\nhesperia check [--fix]\nhesperia build\nhesperia dev [--port <number>]\nhesperia preview [--port <number>]\n",
      );

      expect(help.stderr).toBe("");
    }

    const noBuild = await invoke("init");

    expect(noBuild.code).toBe(1);

    expect(noBuild.stderr).toContain("No completed browser build");

    const unknown = await invoke("invented-command");

    expect(unknown.code).toBe(1);

    expect(unknown.stderr).toContain("Unknown Hesperia command");

    for (const [arguments_, diagnostic] of [
      [["build", "extra"], "Usage: hesperia build"],
      [["check", "--bogus"], "Usage: hesperia check [--fix]"],
      [["check", "--fix", "--fix"], "Usage: hesperia check [--fix]"],
      [["check", "--no-fix"], "Usage: hesperia check [--fix]"],
      [["check", "--fix=false"], "Usage: hesperia check [--fix]"],
      [["dev", "--port"], "Usage: hesperia dev [--port <number>]"],
      [["dev", "--port=0"], "Usage: hesperia dev [--port <number>]"],
      [["dev", "--help"], "Usage: hesperia dev [--port <number>]"],
    ] as const) {
      const invalid = await invoke(...arguments_);

      expect(invalid.code).toBe(1);

      expect(invalid.stderr).toContain(diagnostic);

      expect(invalid.stdout).toBe("");
    }

    for (const [command, port, diagnostic] of [
      ["preview", "65536", "Port must be between 0 and 65535"],
      ["dev", "12abc", "Usage: hesperia dev [--port <number>]"],
    ] as const) {
      const invalid = await invoke(command, "--port", port);

      expect(invalid.code).toBe(1);

      expect(invalid.stderr).toContain(diagnostic);

      expect(invalid.stdout).not.toContain(`Hesperia ${command}:`);
    }
  });

  test("the emitted dev and preview commands bind port zero and stop their listeners", async () => {
    const executable = emittedToolingExecutable;

    const retainRootForActiveProcess = (root: string) => {
      retainFixtureRoot(root);
    };

    const waitForExit = waitForEmittedExit;

    let pendingChildPid: number | null = null;
    let activePendingResource: string | null = null;

    const runCli = async (root: string, ...arguments_: string[]) => {
      const child = Bun.spawn([process.execPath, executable, ...arguments_], {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
      });
      const stdout = new Response(child.stdout)
        .text()
        .catch((error) => `[stdout capture failed: ${String(error)}]`);
      const stderr = new Response(child.stderr)
        .text()
        .catch((error) => `[stderr capture failed: ${String(error)}]`);
      const outcome = await waitForExit(child.exited, 30_000);

      if (outcome.kind === "timeout") {
        child.kill("SIGKILL");

        const cleanup = await waitForExit(child.exited, 5_000);

        if (cleanup.kind !== "exit") {
          retainRootForActiveProcess(root);
          pendingChildPid = child.pid;
          activePendingResource = `CLI ${arguments_[0] ?? "CLI"} child ${child.pid} remains active in ${root}`;
          child.unref();

          throw new Error(
            `Hesperia ${arguments_[0] ?? "CLI"} process ${child.pid} remains active after forced cleanup; retained fixture ${root}`,
          );
        }

        const [capturedStdout, capturedStderr] = await Promise.all([stdout, stderr]);

        throw new Error(
          `Hesperia ${arguments_[0] ?? "CLI"} timed out\n${capturedStdout}\n${capturedStderr}`,
        );
      }

      const [capturedStdout, capturedStderr] = await Promise.all([stdout, stderr]);

      return { exitCode: outcome.exitCode, stdout: capturedStdout, stderr: capturedStderr };
    };

    const startServer = (root: string, command: "dev" | "preview") =>
      startEmittedServer(root, command);

    const waitForServerURL = (running: ReturnType<typeof startServer>, command: string) =>
      waitForEmittedServerURL(running, command);

    const expectServedMarker = async (url: URL, marker: string) => {
      const deadline = Date.now() + 10_000;
      let html: string | undefined;
      let lastError: unknown;

      while (!html && Date.now() < deadline) {
        try {
          const remaining = Math.max(1, deadline - Date.now());
          const response = await fetch(url, {
            headers: { accept: "text/html" },
            signal: AbortSignal.timeout(Math.min(2_000, remaining)),
          });

          if (response.status !== 200)
            throw new Error(`GET ${url} returned ${response.status} during server readiness`);

          html = await response.text();
        } catch (error) {
          lastError = error;
          await Bun.sleep(50);
        }
      }

      if (!html)
        throw new Error(`GET ${url} was not ready within 10 seconds: ${String(lastError)}`);

      const startupPath = html.match(/src="(\/_hesperia\/startup\.js)"/u)?.[1];

      if (!startupPath) throw new Error(`GET ${url} omitted the Hesperia startup module`);

      const pending = [new URL(startupPath, url)];
      const visited = new Set<string>();
      const scanner = new Bun.Transpiler({ loader: "js" });

      while (pending.length > 0) {
        if (Date.now() >= deadline)
          throw new Error("Served startup module graph exceeded 10 seconds");

        if (visited.size >= 128)
          throw new Error("Served startup module graph exceeded 128 modules");

        const moduleURL = pending.shift()!;

        if (moduleURL.origin !== url.origin || visited.has(moduleURL.href)) continue;

        visited.add(moduleURL.href);

        const remaining = Math.max(1, deadline - Date.now());
        const response = await fetch(moduleURL, {
          signal: AbortSignal.timeout(Math.min(2_000, remaining)),
        });

        if (response.status !== 200)
          throw new Error(`GET ${moduleURL} returned ${response.status} in the startup graph`);

        const source = await response.text();

        if (source.includes(marker)) return;

        for (const dependency of scanner.scanImports(source)) {
          const target = new URL(dependency.path, moduleURL);

          if (target.origin === url.origin && !visited.has(target.href)) pending.push(target);
        }
      }

      throw new Error(`Served startup module graph did not contain fixture marker ${marker}`);
    };

    const waitForListenerClose = waitForEmittedListenerClose;

    const stopServer = async (identity: { pid: number; handle: ReturnType<typeof Bun.spawn> }) =>
      stopEmittedServer(identity.handle);

    for (const command of ["dev", "preview"] as const) {
      const root = await temporaryProject();
      const marker = `hesperia-${command}-${randomUUID()}`;

      await mkdir(join(root, "src"), { recursive: true });
      pendingChildPid = null;
      activePendingResource = null;
      let buildExitCode: number | null = null;
      let running: ReturnType<typeof startServer> | undefined;
      let identity: { pid: number; handle: ReturnType<typeof Bun.spawn> } | undefined;
      let url: URL | undefined;
      let probeError: unknown;
      let shutdown: Awaited<ReturnType<typeof stopServer>> | undefined;
      let listenerClosed = false;
      let capturedStdout = "";
      let capturedStderr = "";

      try {
        await writeFile(
          join(root, "app.tsx"),
          `export default function App() { return <html><head><title>${marker}</title></head><body><main>${marker}</main></body></html>; }\n`,
        );

        if (command === "preview") {
          const built = await runCli(root, "build");

          buildExitCode = built.exitCode;
          expect(built.exitCode).toBe(0);
          expect(built.stdout).toContain("Built browser application");
        }

        running = startServer(root, command);
        identity = { pid: running.pid, handle: running.child };

        expect(identity.pid).toBeGreaterThan(0);

        url = await waitForServerURL(running, command);

        expect(url.hostname).toBe("127.0.0.1");
        expect(Number(url.port)).toBeGreaterThan(0);

        await expectServedMarker(url, marker);
      } catch (error) {
        probeError = error;
      } finally {
        if (identity && running) {
          try {
            shutdown = await stopServer(identity);

            if (shutdown.exitCode === null && identity.handle.exitCode !== null) {
              shutdown.exitCode = identity.handle.exitCode;
              shutdown.signalCode = identity.handle.signalCode;
            }

            if (shutdown.exitCode === null) {
              retainRootForActiveProcess(root);
              pendingChildPid = identity.pid;
              activePendingResource = `Hesperia ${command} child ${identity.pid} remains active in ${root}`;
              identity.handle.unref();
              probeError ??= new Error(activePendingResource);
            } else {
              const [, stderr] = await Promise.all([running.stdoutTask, running.stderrTask]);

              capturedStdout = running.stdout;
              capturedStderr = stderr;
            }

            if (running.stdoutError) probeError ??= running.stdoutError;

            if (url) {
              try {
                await waitForListenerClose(url);
                listenerClosed = true;
              } catch (error) {
                probeError ??= error;
              }
            }
          } catch (error) {
            probeError ??= error;

            if (identity.handle.exitCode === null) {
              try {
                identity.handle.kill("SIGKILL");
              } catch {}

              const reaped = await waitForExit(identity.handle.exited, 5_000);

              if (reaped.kind === "exit") {
                shutdown = {
                  signalRequested: shutdown?.signalRequested ?? false,
                  signalRequestError: shutdown?.signalRequestError,
                  exitCode: reaped.exitCode,
                  signalCode: identity.handle.signalCode,
                  forcedCleanup: true,
                };
              }
            }

            if (identity.handle.exitCode === null) {
              retainRootForActiveProcess(root);
              pendingChildPid = identity.pid;
              activePendingResource = `Hesperia ${command} child ${identity.pid} remains active in ${root}`;
              identity.handle.unref();
            }
          }
        }

        console.log(
          `HESPERIA_CLI_PORT_PROBE ${JSON.stringify({
            command,
            fixtureRoot: root,
            marker,
            buildExitCode,
            retainedChildPid: identity?.pid ?? pendingChildPid,
            actualUrl: url?.href ?? null,
            signalRequested: shutdown?.signalRequested ? "SIGINT" : null,
            signalRequestError: shutdown?.signalRequestError ?? null,
            exitCode: shutdown?.exitCode ?? null,
            signalCode: shutdown?.signalCode ?? null,
            forcedCleanup: shutdown?.forcedCleanup ?? false,
            listenerClosed,
            pendingResource: activePendingResource,
          })}`,
        );
      }

      if (!identity || !shutdown)
        throw new Error(
          `Hesperia ${command} probe failed before listener startup: ${String(probeError)}\n${activePendingResource ?? ""}`,
          { cause: probeError },
        );

      if (!shutdown.signalRequested)
        probeError ??= new Error(`Hesperia ${command} exited before SIGINT was requested`);

      if (shutdown.signalRequestError)
        probeError ??= new Error(`Could not request SIGINT: ${shutdown.signalRequestError}`);

      if (shutdown.forcedCleanup)
        probeError ??= new Error(`Hesperia ${command} required forced cleanup after SIGINT`);

      if (shutdown.exitCode === null)
        probeError ??= new Error(`Hesperia ${command} did not report an exit code`);

      if (probeError)
        throw new Error(
          `Hesperia ${command} port-zero probe failed (pid=${identity.pid}, shutdown=${JSON.stringify(shutdown)}, listenerClosed=${listenerClosed}, pendingResource=${JSON.stringify(activePendingResource)})\n${capturedStdout}\n${capturedStderr}`,
          { cause: probeError },
        );

      expect(shutdown.signalRequested).toBe(true);
      expect(shutdown.forcedCleanup).toBe(false);
      expect(shutdown.exitCode).not.toBeNull();
      expect(listenerClosed).toBe(true);
    }
  }, 90_000);

  test("the emitted development output accepts a captured Bun/H3 target", async () => {
    await withNativeSsrServer(
      async ({ url }) => {
        const html = await fetchNativeSsrHtml(url);

        expect(html).toContain("NATIVE_SSR_REVISION_A");
      },
      undefined,
      nativeSsrBunH3Target,
    );
  }, 90_000);

  test.each([
    {
      description: "Bun/Hono development profile",
      target: nativeSsrBunHonoTarget,
    },
    {
      description: "Node/fetch development target under the selected Bun launcher",
      target: nativeSsrNodeFetchTarget,
    },
  ] as const)(
    "the emitted $description serves initial SSR, route guards, public assets, and a resynchronization event",
    async ({ target }) => {
      await withNativeSsrServer(
        async ({ url, openEvents, controlDirectory, running }) => {
          const response = await fetch(url, {
            headers: { accept: "text/html" },
            signal: AbortSignal.timeout(10_000),
          });

          expect(response.status).toBe(200);
          expect(response.headers.get("x-development-guard")).toBe("captured");

          const html = await response.text();

          if (target.runtime === "node") {
            const executorObservation: unknown = JSON.parse(
              await readFile(join(controlDirectory, "executor-observation.json"), "utf8"),
            );

            if (
              executorObservation === null ||
              typeof executorObservation !== "object" ||
              !("pid" in executorObservation) ||
              typeof executorObservation.pid !== "number" ||
              !("execPath" in executorObservation) ||
              typeof executorObservation.execPath !== "string" ||
              !("bun" in executorObservation) ||
              typeof executorObservation.bun !== "string" ||
              !("node" in executorObservation) ||
              typeof executorObservation.node !== "string"
            )
              throw new Error("The initial SSR request omitted its actual executor observation");

            expect(executorObservation).toMatchObject({
              pid: running.pid,
              execPath: running.selectedLauncherEvidence.executable,
              bun: running.selectedLauncherEvidence.version,
            });
          }

          const guard = await readDevelopmentGuardAsset(html, url);

          expect(new URL(guard.url).pathname).toMatch(/\/assets\/routes\/guard-[^/]+\.js$/u);
          expect(guard.code).toContain("/guard-denied");
          const publication: unknown = JSON.parse(
            readHtmlMetaContent(html, "hesperia-development-publication"),
          );

          if (publication === null || typeof publication !== "object" || Array.isArray(publication))
            throw new TypeError("The SSR publication metadata was not a JSON record");

          expect(html).toContain("NATIVE_SSR_REVISION_A");

          const controlClient = developmentControlClientUrl(html, url);
          const referencedModulePath = Array.from(html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/giu))
            .map((match) => match[1])
            .filter((path): path is string => path !== undefined)
            .map((path) => new URL(decodeHtmlAttribute(path), url))
            .find(
              (candidate) =>
                candidate.origin === url.origin &&
                candidate.pathname.startsWith("/_hesperia/") &&
                candidate.href !== controlClient.href,
            );

          if (!referencedModulePath)
            throw new Error("The SSR document omitted a non-control managed module script");

          const moduleResponse = await fetch(referencedModulePath, {
            signal: AbortSignal.timeout(10_000),
          });

          expect(moduleResponse.status).toBe(200);
          expect(moduleResponse.headers.get("content-type")).toMatch(/javascript/iu);
          expect((await moduleResponse.text()).length).toBeGreaterThan(0);

          const asset = await fetch(new URL("/ssr-proof.txt", url), {
            signal: AbortSignal.timeout(10_000),
          });

          expect(asset.status).toBe(200);
          expect(await asset.text()).toBe("NATIVE_SSR_PUBLIC_ASSET\n");

          for (const method of ["GET", "HEAD"]) {
            const file = await fetch(new URL("/caf%C3%A9%20%23%25.html?request=one", url), {
              method,
              headers: { accept: "text/html" },
              signal: AbortSignal.timeout(10_000),
            });

            expect(file.status).toBe(200);
            expect(file.headers.get("content-type")).toMatch(/^text\/html\b/u);
            expect(file.headers.get("content-length")).toBe(String(publicSsrHtml.length));
            expect(new Uint8Array(await file.arrayBuffer())).toStrictEqual(
              method === "GET" ? publicSsrHtml : new Uint8Array(),
            );
          }

          const events = await openEvents(html);

          const initialFrame = await events.next();

          expect(initialFrame).toMatchObject({
            protocolVersion: 5,
            connection: events.connection,
            kind: "resynchronize",
            current: { sequence: 0 },
          });
          expect(initialFrame.current).toStrictEqual(publication);
        },
        await nativeSsrGuardRouteSource(),
        target,
        publicSsrHtml,
      );
    },
    90_000,
  );

  test("a failed emitted SSR rebuild retains the last page and watches its new dependency for recovery", async () => {
    await withNativeSsrServer(async ({ root, controlDirectory, url, openEvents, running }) => {
      const initialHtml = await fetchNativeSsrHtml(url);
      const events = await openEvents(initialHtml);
      const dependencyFile = join(root, "native-ssr-new-dependency", "value.txt");

      expect(await events.next()).toMatchObject({
        protocolVersion: 5,
        connection: events.connection,
        kind: "resynchronize",
        current: { sequence: 0 },
      });

      await writeNativeSsrState(root, "B", "fail");
      await waitForControlFile(join(controlDirectory, "dependency-failure-observed"));

      const reported = await running.waitForStderr(
        (text) => text.includes("Hesperia checking failed"),
        "the failed new-dependency rebuild",
        20_000,
      );

      expect(reported).toContain("Hesperia checking failed");
      expect(await readFile(join(controlDirectory, "dependency-failure-observed"), "utf8")).toBe(
        dependencyFile,
      );
      expect(await fetchNativeSsrHtml(url)).toContain("NATIVE_SSR_REVISION_A");

      await writeNativeSsrMarker(dependencyFile, "repaired\n");

      expect(await events.next()).toMatchObject({
        protocolVersion: 5,
        connection: events.connection,
        kind: "reload-only",
        base: { sequence: 0 },
        candidate: { sequence: 1 },
      });
      expect(await fetchNativeSsrHtml(url)).toContain("NATIVE_SSR_REVISION_B");
    });
  }, 90_000);

  test("development SSR accepts the captured native policy and refuses changed or misordered policy", async () => {
    const signal = AbortSignal.timeout(45_000);
    const root = await createNativeSsrProject(nativeSsrBunHonoTarget);
    const control = await createNativeSsrControlDirectory();
    const harness = join(control, "native-policy.mjs");
    const receipt = join(control, "native-policy-receipt.json");
    const toolingModule = pathToFileURL(
      resolve(import.meta.dir, "../../packages/tooling/src/project.ts"),
    );
    const hostingModule = pathToFileURL(
      resolve(import.meta.dir, "../../packages/hosting/src/internal/index.ts"),
    );
    const runtimeReferenceModule = pathToFileURL(
      resolve(import.meta.dir, "../../packages/hosting/src/development-runtime-reference.ts"),
    );

    await writeFile(
      join(root, "src/routes/+error.tsx"),
      "export default function RootError() { return <main>Root error</main>; }",
    );
    await writeFile(
      harness,
      `import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import {
  developmentFrameworkRoleFilenamesFromInputCut,
  prepareDevelopmentProjectLocal,
  validateDevelopmentSsrInputCutResolverGraphs,
} from ${JSON.stringify(toolingModule.href)};
import { resolveDevelopmentNativeTargetPolicy } from ${JSON.stringify(hostingModule.href)};
import {
  assertDevelopmentRuntimeLeafBindings,
  assertDevelopmentRuntimeLeafNamespace,
  assertDevelopmentRuntimeLeafReference,
  assertDevelopmentRuntimeReference,
} from ${JSON.stringify(runtimeReferenceModule.href)};
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const expectedPolicy = resolveDevelopmentNativeTargetPolicy(${JSON.stringify(nativeSsrBunHonoTarget)});
const completed = new Error("Native resolver policy checks completed");
const assertDevelopmentOwnerReference = (reference, source) =>
  assertDevelopmentRuntimeLeafReference("Owner", reference, source);

await assert.rejects(
  prepareDevelopmentProjectLocal(root, {
    requestId: randomUUID(),
    async continueWithSelection({ inputCut }) {
      const { browser, server } = validateDevelopmentSsrInputCutResolverGraphs(root, inputCut, expectedPolicy);
      const policy = inputCut.resolvers.server.nativePolicy;

      assert.equal(browser.mode, "development");
      assert.equal(server.mode, "development");
      assert.deepEqual(server.policy, policy);
      assert.deepEqual(Object.keys(policy), [
        "version", "binding", "moduleABI", "runtimeVersion", "conditions", "externalModules", "provenance",
      ]);
      assert.ok(policy.externalModules.includes("bun"));

      const [composition, ...otherCompositions] = inputCut.routes.compositions;

      assert.equal(composition.view, "page");
      assert.equal(composition.errors.length, 1);
      assert.equal(composition.errors[0].routeNodeId, "/");
      assert.equal(composition.errors[0].filename, "src/routes/+error.tsx");
      const roles = developmentFrameworkRoleFilenamesFromInputCut(root, inputCut, server);
      const sourceFor = (selected) => {
        const filename = resolve(root, selected);
        const captured = server.sources.find((source) => resolve(root, source.filename) === filename);
        assert.ok(captured);
        return {
          filename,
          moduleURL: pathToFileURL(filename).href,
          packageName: "hesperia",
          bytes: new Blob([captured.source]),
          sha256: captured.digest.slice("sha256-".length),
        };
      };
      const runtimeSource = sourceFor(roles.runtime);
      const ownerSource = sourceFor(roles.owner);
      const runtimeNamespace = await import(runtimeSource.moduleURL);
      const ownerNamespace = await import(ownerSource.moduleURL);

      assertDevelopmentRuntimeReference(
        { filename: runtimeSource.filename, moduleURL: runtimeSource.moduleURL, namespace: runtimeNamespace },
        runtimeSource,
      );
      assert.throws(
        () => assertDevelopmentRuntimeReference(
          { filename: ownerSource.filename, moduleURL: ownerSource.moduleURL, namespace: runtimeNamespace },
          ownerSource,
        ),
        { name: "TypeError", message: "Development SSR Runtime source is not the executing Hosting package entry" },
      );
      assert.throws(
        () => assertDevelopmentRuntimeReference(
          { filename: runtimeSource.filename, moduleURL: runtimeSource.moduleURL, namespace: ownerNamespace },
          runtimeSource,
        ),
        { name: "TypeError", message: "Development SSR Runtime reference is not the exact live Hosting namespace" },
      );

      const ownerReference = {
        filename: ownerSource.filename, moduleURL: ownerSource.moduleURL, namespace: ownerNamespace,
      };
      await assertDevelopmentOwnerReference(ownerReference, ownerSource);

      const copiedOwner = Object.freeze(
        Object.defineProperties({}, Object.getOwnPropertyDescriptors(ownerNamespace)),
      );
      await assert.rejects(
        assertDevelopmentOwnerReference({ ...ownerReference, namespace: copiedOwner }, ownerSource),
        { name: "TypeError", message: "Development SSR Owner reference is not the exact live Hosting namespace" },
      );

      const alternateOwnerPath = resolve(import.meta.dir, "alternate-owner.mjs");
      await writeFile(
        alternateOwnerPath,
        "export { Owner, RenderFault } from " + JSON.stringify(ownerSource.moduleURL) + ";",
        { flag: "wx" },
      );
      const alternateOwner = await import(pathToFileURL(alternateOwnerPath).href);
      assert.notEqual(alternateOwner, ownerNamespace);
      assert.equal(alternateOwner.Owner, ownerNamespace.Owner);
      assert.equal(alternateOwner.RenderFault, ownerNamespace.RenderFault);
      await assert.rejects(
        assertDevelopmentOwnerReference({ ...ownerReference, namespace: alternateOwner }, ownerSource),
        { name: "TypeError", message: "Development SSR Owner reference is not the exact live Hosting namespace" },
      );
      await assert.rejects(
        assertDevelopmentOwnerReference(
          { filename: runtimeSource.filename, moduleURL: runtimeSource.moduleURL, namespace: ownerNamespace },
          runtimeSource,
        ),
        { name: "TypeError", message: "Development SSR Owner source is not the executing Hosting package leaf" },
      );

      const nativeOwnerSource = sourceFor(roles.nativeOwner);
      const nativeOwnerNamespace = await import(nativeOwnerSource.moduleURL);
      const nativeOwnerReference = {
        filename: nativeOwnerSource.filename,
        moduleURL: nativeOwnerSource.moduleURL,
        namespace: nativeOwnerNamespace,
      };

      assertDevelopmentRuntimeLeafNamespace(nativeOwnerNamespace, "native-owner");
      await assertDevelopmentRuntimeLeafReference("native-owner", nativeOwnerReference, nativeOwnerSource);
      assert.throws(
        () => assertDevelopmentRuntimeLeafNamespace(
          Object.freeze(Object.defineProperties({}, Object.getOwnPropertyDescriptors(nativeOwnerNamespace))),
          "native-owner",
        ),
        { name: "TypeError", message: "Development SSR native-owner reference must retain a live module namespace" },
      );

      const foreignFactoryPath = resolve(import.meta.dir, "foreign-native-factory.mjs");
      await writeFile(
        foreignFactoryPath,
        "export function createNativeModuleRuntime() {} export { createNativeModuleEntryBridge } from " +
          JSON.stringify(nativeOwnerSource.moduleURL) + ";",
        { flag: "wx" },
      );
      const foreignFactory = await import(pathToFileURL(foreignFactoryPath).href);

      assertDevelopmentRuntimeLeafNamespace(foreignFactory, "native-owner");
      assert.notEqual(foreignFactory.createNativeModuleRuntime, nativeOwnerNamespace.createNativeModuleRuntime);
      assert.equal(foreignFactory.createNativeModuleEntryBridge, nativeOwnerNamespace.createNativeModuleEntryBridge);
      assert.throws(
        () => assertDevelopmentRuntimeLeafBindings(foreignFactory, "native-owner"),
        { name: "TypeError", message: "Development SSR native-owner exports do not match the executing Hosting Runtime" },
      );
      await assert.rejects(
        assertDevelopmentRuntimeLeafReference("Owner", nativeOwnerReference, nativeOwnerSource),
        { name: "TypeError", message: "Development SSR Owner source is not the executing Hosting package leaf" },
      );

      const withComposition = (selected) => ({
        ...inputCut,
        routes: { ...inputCut.routes, compositions: [selected, ...otherCompositions] },
      });

      assert.throws(
        () => developmentFrameworkRoleFilenamesFromInputCut(
          root, withComposition({ ...composition, unknownField: true }), server,
        ),
        { name: "ProjectError", message: "development SSR framework role composition has unknown or missing fields" },
      );
      assert.throws(
        () => developmentFrameworkRoleFilenamesFromInputCut(
          root,
          withComposition({
            ...composition,
            errors: [{ ...composition.errors[0], routeNodeId: 0 }],
          }),
          server,
        ),
        { name: "ProjectError", message: "development SSR framework role composition.errors[0].routeNodeId must be a nonempty string" },
      );

      const withPolicy = (nativePolicy) => ({
        ...inputCut,
        resolvers: {
          ...inputCut.resolvers,
          server: { ...inputCut.resolvers.server, nativePolicy },
        },
      });
      const externalModules = policy.externalModules.filter((name) => name !== "bun");

      assert.equal(externalModules.includes("bun"), false);
      assert.throws(
        () => validateDevelopmentSsrInputCutResolverGraphs(
          root, withPolicy({ ...policy, externalModules }), expectedPolicy,
        ),
        { name: "ProjectError", message: "The development SSR native resolver cut differs from the actual captured native policy" },
      );

      const { runtimeVersion, ...policyFields } = policy;
      const reordered = { runtimeVersion, ...policyFields };

      assert.deepEqual(reordered, policy);
      assert.equal(Object.keys(reordered)[0], "runtimeVersion");
      assert.throws(
        () => validateDevelopmentSsrInputCutResolverGraphs(root, withPolicy(reordered), expectedPolicy),
        { name: "TypeError", message: "development native resolver cut.policy has unexpected, missing or misordered own fields" },
      );

      return Promise.reject(completed);
    },
  }),
  { name: "ProjectError", message: completed.message },
);

await writeFile(
  ${JSON.stringify(receipt)},
  JSON.stringify([
    "captured-cut-accepted",
    "composition-accepted",
    "runtime-entry-accepted",
    "wrong-runtime-source-refused",
    "unequal-runtime-namespace-refused",
    "canonical-owner-accepted",
    "copied-owner-refused",
    "same-exports-owner-refused",
    "wrong-owner-source-refused",
    "canonical-native-owner-accepted",
    "copied-native-owner-refused",
    "wrong-native-owner-binding-refused",
    "wrong-runtime-leaf-role-refused",
    "unknown-composition-field-refused",
    "malformed-error-role-refused",
    "missing-bun-refused",
    "misordered-policy-refused",
  ]),
  { flag: "wx" },
);
`,
    );
    signal.throwIfAborted();

    const child = Bun.spawn([process.execPath, "--conditions=development", harness], {
      cwd: root,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      signal,
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    if (code !== 0)
      throw new Error(
        "Native resolver policy fixture exited with code " + code + "\n" + stdout + stderr,
      );

    expect(JSON.parse(await readFile(receipt, "utf8"))).toEqual([
      "captured-cut-accepted",
      "composition-accepted",
      "runtime-entry-accepted",
      "wrong-runtime-source-refused",
      "unequal-runtime-namespace-refused",
      "canonical-owner-accepted",
      "copied-owner-refused",
      "same-exports-owner-refused",
      "wrong-owner-source-refused",
      "canonical-native-owner-accepted",
      "copied-native-owner-refused",
      "wrong-native-owner-binding-refused",
      "wrong-runtime-leaf-role-refused",
      "unknown-composition-field-refused",
      "malformed-error-role-refused",
      "missing-bun-refused",
      "misordered-policy-refused",
    ]);
  });

  test("ProjectServer.close joins a held bridge before the staged entry import", async () => {
    await withNativeLoadHolderProjectServer(
      async ({
        root,
        controlDirectory,
        stageRoot,
        url,
        arm,
        waitForBridge,
        requestClose,
        waitForCloseCalled,
        probeClose,
        waitForCloseProbeResult,
        waitForCloseOutcome,
        release,
      }) => {
        const initialHtml = await fetchNativeSsrHtml(url);

        expect(initialHtml).toContain("NATIVE_SSR_REVISION_A");
        await arm();

        await writeNativeSsrState(root, "B", "healthy");

        const observation = await waitForBridge();
        const stagedPath = relative(stageRoot, observation.filename)
          .replaceAll("\\", "/")
          .split("/");
        const stagedEntryPath = join(observation.stageDirectory, "entry.mjs");

        expect(observation.specifier).toContain("__hesperia_native_owner_v1.mjs");
        expect(stagedPath).toHaveLength(2);
        expect(stagedPath[0]?.startsWith("hesperia-native-host-")).toBe(true);
        expect(stagedPath[1]).toBe("__hesperia_native_owner_v1.mjs");
        expect(observation.stageDirectory).toBe(dirname(observation.filename));
        expect(observation.byteLength).toBeGreaterThan(0);
        expect(observation.sha256).toMatch(/^[0-9a-f]{64}$/u);
        expect(existsSync(stagedEntryPath)).toBe(true);
        expect((await readFile(stagedEntryPath)).byteLength).toBeGreaterThan(0);

        const stagedBytes = await readFile(observation.filename);

        expect(stagedBytes.byteLength).toBe(observation.byteLength);
        expect(createHash("sha256").update(stagedBytes).digest("hex")).toBe(observation.sha256);
        expect(await fetchNativeSsrHtml(url)).toContain("NATIVE_SSR_REVISION_A");

        await requestClose();
        await waitForCloseCalled();
        await probeClose();

        const probeResult: unknown = await waitForCloseProbeResult();

        if (
          probeResult === null ||
          typeof probeResult !== "object" ||
          !("kind" in probeResult) ||
          probeResult.kind !== "pending"
        )
          throw new Error("ProjectServer.close settled before the held import was released");

        await release();

        const closeOutcome: unknown = await waitForCloseOutcome();

        if (
          closeOutcome === null ||
          typeof closeOutcome !== "object" ||
          !("kind" in closeOutcome) ||
          closeOutcome.kind !== "rejected" ||
          !("error" in closeOutcome)
        )
          throw new Error("ProjectServer.close did not retain its incomplete native retirement");

        const errorTree = (
          value: unknown,
        ): { readonly name?: string; readonly message?: string }[] => {
          if (value === null || typeof value !== "object") return [];

          const errors: { name?: string; message?: string }[] = [{}];

          if ("name" in value && typeof value.name === "string") errors[0]!.name = value.name;

          if ("message" in value && typeof value.message === "string")
            errors[0]!.message = value.message;

          if ("cause" in value) errors.push(...errorTree(value.cause));

          if ("errors" in value && Array.isArray(value.errors))
            for (const error of value.errors) errors.push(...errorTree(error));

          return errors;
        };

        const closeErrors = errorTree(closeOutcome.error);

        expect(closeErrors[0]?.name).toBe("AggregateError");
        expect(
          closeErrors
            .slice(1)
            .some(
              (error) =>
                error.name === "AbortError" &&
                error.message ===
                  "Native entry loading closed after bridge evaluation; staged files are retained",
            ),
        ).toBe(true);
        expect(closeErrors.map((error) => error.message)).toContain(
          "Native entry loading failed after staged evaluation; staging is retained",
        );
        expect(closeErrors.map((error) => error.message)).toContain(
          "Captured native module ownership is incomplete; staging is retained",
        );
        expect(existsSync(join(controlDirectory, "native-load-holder-b-entry-started.json"))).toBe(
          false,
        );
        expect(existsSync(observation.stageDirectory)).toBe(true);
      },
      1,
    );
  }, 90_000);

  test("an emitted SSR candidate with superseded inputs cannot publish after worker handoff", async () => {
    await withNativeSsrServer(async ({ root, url, openEvents, release, holder, holderExited }) => {
      const initialHtml = await fetchNativeSsrHtml(url);
      const events = await openEvents(initialHtml);

      expect(await events.next()).toMatchObject({
        protocolVersion: 5,
        connection: events.connection,
        kind: "resynchronize",
        current: { sequence: 0 },
      });

      await writeNativeSsrState(root, "B", "hold-B");
      const holderB = await holder("B");
      const exitedB = await holderExited("B");

      expect(exitedB).toMatchObject({ pid: holderB.pid, workerPid: holderB.workerPid });

      await writeNativeSsrState(root, "C", "hold-C");
      await release("B");
      await waitForProcessGone(holderB.pid);

      const holderC = await holder("C");
      const exitedC = await holderExited("C");

      expect(exitedC).toMatchObject({ pid: holderC.pid, workerPid: holderC.workerPid });

      expect(await fetchNativeSsrHtml(url)).toContain("NATIVE_SSR_REVISION_A");

      await release("C");
      await waitForProcessGone(holderC.pid);

      expect(await events.next()).toMatchObject({
        protocolVersion: 5,
        connection: events.connection,
        kind: "reload-only",
        base: { sequence: 0 },
        candidate: { sequence: 1 },
      });
      expect(await fetchNativeSsrHtml(url)).toContain("NATIVE_SSR_REVISION_C");
    });
  }, 90_000);

  test("emitted SSR shutdown with a real supplier request and held worker pipes", async () => {
    await withNativeSsrServer(
      async ({
        root,
        controlDirectory,
        url,
        running,
        release,
        releaseRequest,
        holder,
        holderExited,
      }) => {
        const requestUrl = new URL(url);

        requestUrl.searchParams.set("native-ssr-hold", "shutdown");

        let requestOutcome:
          | Promise<
              | { readonly kind: "response"; readonly response: Response }
              | { readonly kind: "rejected"; readonly error: unknown }
            >
          | undefined;
        let holderRecord: { readonly pid: number; readonly workerPid: number } | undefined;
        let signalRequested = false;
        let requestBodyCancelled = false;
        let bodyFailed = false;
        let bodyFailure: unknown;

        try {
          const request = fetch(requestUrl, {
            headers: { accept: "text/html" },
            signal: AbortSignal.timeout(60_000),
          });

          requestOutcome = request.then(
            (response) => ({ kind: "response" as const, response }),
            (error: unknown) => ({ kind: "rejected" as const, error }),
          );

          await waitForControlFile(join(controlDirectory, "request-started.json"));
          const requestStarted: unknown = JSON.parse(
            await readFile(join(controlDirectory, "request-started.json"), "utf8"),
          );

          expect(requestStarted).toMatchObject({ method: "GET" });

          if (
            requestStarted === null ||
            typeof requestStarted !== "object" ||
            !("url" in requestStarted) ||
            typeof requestStarted.url !== "string" ||
            !requestStarted.url.includes("native-ssr-hold=shutdown")
          )
            throw new Error("The fixture supplier did not record the held shutdown request");

          await writeNativeSsrState(root, "A", "hold-shutdown");
          holderRecord = await holder("shutdown");
          const exited = await holderExited("shutdown");

          expect(exited).toMatchObject({
            pid: holderRecord.pid,
            workerPid: holderRecord.workerPid,
          });

          running.child.kill("SIGINT");
          signalRequested = true;
          await waitForEmittedListenerClose(url);

          expect(running.child.exitCode).toBeNull();
          expect(existsSync(join(controlDirectory, "request-returned"))).toBe(false);

          await releaseRequest();
          await waitForControlFile(join(controlDirectory, "request-returned"));

          const settledRequest = await waitWithin(
            requestOutcome,
            10_000,
            "The real SSR request did not settle after its supplier returned",
          );

          if (settledRequest.kind === "response") {
            await settledRequest.response.body?.cancel();
            requestBodyCancelled = true;
          }

          assertFixtureProcessAlive(holderRecord.pid, "shutdown pipe holder");
          expect(running.child.exitCode).toBeNull();

          await release("shutdown");
          await waitForProcessGone(holderRecord.pid);

          const outcome = await waitForEmittedExit(running.child.exited, 15_000);

          expect(outcome).toMatchObject({ kind: "exit", exitCode: 0 });
        } catch (error) {
          bodyFailed = true;
          bodyFailure = error;
        }

        const cleanupFailures: unknown[] = [];

        try {
          await release("shutdown");
        } catch (error) {
          cleanupFailures.push(error);
        }

        if (holderRecord) {
          try {
            await waitForProcessGone(holderRecord.pid, 5_000);
          } catch (error) {
            cleanupFailures.push(error);
          }
        }

        try {
          await releaseRequest();
        } catch (error) {
          cleanupFailures.push(error);
        }

        if (requestOutcome) {
          try {
            const outcome = await waitWithin(
              requestOutcome,
              5_000,
              "The held SSR request remained unsettled during cleanup",
            );

            if (outcome.kind === "response" && !requestBodyCancelled) {
              await outcome.response.body?.cancel();
              requestBodyCancelled = true;
            }
          } catch (error) {
            cleanupFailures.push(error);
          }
        }

        if (!signalRequested && running.child.exitCode === null) {
          try {
            running.child.kill("SIGINT");
          } catch (error) {
            cleanupFailures.push(error);
          }
        }

        if (bodyFailed && cleanupFailures.length)
          throw new AggregateError(
            [bodyFailure, ...cleanupFailures],
            "Native SSR shutdown assertion and cleanup failed",
            {
              cause: bodyFailure,
            },
          );

        if (bodyFailed) throw bodyFailure;

        if (cleanupFailures.length)
          throw new AggregateError(cleanupFailures, "Native SSR shutdown cleanup failed");
      },
    );
  }, 90_000);

  test("the emitted build command reports retained warnings without running lint", async () => {
    const root = await temporaryProject();
    const image = join(root, "photo.jpg");
    const app = join(root, "app.tsx");

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>CLI warning build</main>; }",
    );

    await writeFile(image, new Uint8Array([0, 255, 1, 2]));

    await writeFile(
      app,
      `import photo from "./photo.jpg" with { type: "image/png" };
export default function App() {
  return <html><head></head><body><span>{photo.type}</span></body></html>;
}`,
    );

    const lintSource = join(root, "src", "lint-only.ts");
    const lintConfiguration = join(root, ".oxlintrc.json");

    await writeFile(lintSource, "const lintOnlyBuildProbe = 1;\n");

    await writeFile(
      lintConfiguration,
      JSON.stringify({ plugins: ["typescript"], rules: { "no-unused-vars": "error" } }),
    );

    const run = async (executable: string, arguments_: string[], cwd: string) => {
      const child = Bun.spawn([executable, ...arguments_], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);

      return { code, stdout, stderr };
    };

    const built = await run(
      process.execPath,
      [resolve(import.meta.dir, "../../packages/tooling/dist/cli.js"), "build"],
      root,
    );

    expect(built.code).toBe(0);

    expect(built.stdout).toContain("Built browser application");

    expect(built.stderr).toContain(
      `${app}: HES-PLUGIN: Declared MIME type image/png differs from image/jpeg for ${image}; bytes are not converted.`,
    );

    expect(built.stderr).not.toContain("lint-only.ts");

    expect(built.stderr).not.toContain("lintOnlyBuildProbe");

    const linted = await run(
      process.execPath,
      ["run", "lint", "--", "--config", lintConfiguration, lintSource],
      resolve(import.meta.dir, "../.."),
    );

    expect(linted.code).toBe(1);

    expect(`${linted.stdout}\n${linted.stderr}`).toContain("lintOnlyBuildProbe");

    expect(`${linted.stdout}\n${linted.stderr}`).toContain("no-unused-vars");
  });

  test("creates the starter and refuses to overwrite a nonempty destination", async () => {
    const root = await temporaryProject(false);

    await initProject(root);

    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));

    expect(manifest.dependencies).toStrictEqual({
      hesperia: "1.0.0-alpha.3",
      aeolia: "1.0.0-alpha.2",
    });
    expect(manifest.scripts).toStrictEqual({
      dev: "hesperia dev",
      build: "hesperia build",
      preview: "hesperia preview",
      check: "hesperia check",
    });

    const sources = await readProject(root);

    expect(
      [...sources.keys()].map((path) => path.slice(root.length).replaceAll("\\", "/")),
    ).toStrictEqual(["/app.tsx", "/app.config.ts", "/src/routes/+page.tsx"]);

    await writeFile(join(root, "notes.txt"), "keep me");

    await expect(initProject(root)).rejects.toThrow("empty destination");

    expect(await readFile(join(root, "notes.txt"), "utf8")).toBe("keep me");
  });

  test("type failures prevent publishing any build, including unreachable author modules", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src"));

    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }),
    );

    await writeFile(
      join(root, "app.tsx"),
      'console.log("app"); export default function App() { return <html><head></head><body></body></html>; }',
    );

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Type failure fixture</main>; }",
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
    );

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(join(root, "src/unreachable.ts"), "const value: string = 1;");

    const diagnostics = await checkSources(await readProject(root));

    expect(
      diagnostics.some(
        (item) =>
          item.code === "TS2322" &&
          item.filename !== undefined &&
          item.filename.endsWith("unreachable.ts"),
      ),
    ).toBe(true);

    expect(await captureRejection(prepareBuild(root))).toMatchObject({
      message: expect.stringContaining("checking failed"),
    });

    expect(await readdir(root)).not.toContain(".hesperia");
  });

  test("project checking includes the root app shell and restricts document roots to that file", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src"));

    const shell = join(root, "app.tsx");
    const source =
      "export default function App() { return <html><head><title>Hesperia</title></head><body><main>Ready</main></body></html>; }";

    await writeFile(shell, source);

    const snapshot = await readProject(root);

    expect(snapshot.get(shell)).toBe(source);

    expect(await checkSources(snapshot, root)).toEqual([]);

    await writeFile(shell, source.replace("<head><title>Hesperia</title></head>", ""));

    expect(
      (await checkSources(await readProject(root), root)).some(
        (item) => item.filename === shell && item.severity === "error",
      ),
    ).toBe(true);

    expect(await checkSources(snapshot, root)).toEqual([]);

    await writeFile(shell, source);

    await writeFile(join(root, "src/nested.tsx"), source);

    expect(
      (await checkSources(await readProject(root), root)).some(
        (item) =>
          item.filename !== undefined &&
          item.filename.endsWith("nested.tsx") &&
          item.severity === "error",
      ),
    ).toBe(true);
  });

  test("the check command rejects compiler-invalid unreachable TSX before a build", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src"));

    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body></body></html>; }",
    );

    await writeFile(
      join(root, "src/unreachable.tsx"),
      "export function Unreachable() { return <table><tr><td>invalid</td></tr></table>; }",
    );

    const child = Bun.spawn(
      [process.execPath, resolve(import.meta.dir, "../../packages/tooling/dist/cli.js"), "check"],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    expect(code).toBe(1);

    expect(stderr).toContain("unreachable.tsx: HES-HTML-CONTEXT:");

    expect(stdout).not.toContain("Hesperia checking passed");

    expect(await readdir(root)).not.toContain(".hesperia");
  });

  test("a missing root shell reports the required-shell build error", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src", "routes"), { recursive: true });

    await writeFile(
      join(root, "src", "routes", "+page.tsx"),
      "export default function Page() { return <h1>Page</h1>; }",
    );

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "src", "routes", "+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
    );

    const error = await captureRejection(prepareBuild(root));

    expect(error).toBeInstanceOf(ProjectError);

    expect(error).toMatchObject({
      message: "The browser application requires a root app.tsx shell",
    });

    const child = Bun.spawn(
      [process.execPath, resolve(import.meta.dir, "../../packages/tooling/dist/cli.js"), "build"],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    expect(code).toBe(1);

    expect(stdout).not.toContain("Built browser application");

    expect(stderr).toContain("The browser application requires a root app.tsx shell");

    expect(stderr).not.toContain("Missing stylesheet entry");

    expect(existsSync(join(root, ".hesperia", "build"))).toBe(false);
  });

  test("route collisions fail the emitted check command and prevent browser build preparation", async () => {
    const root = await temporaryProject();

    for (const group of ["(first)", "(second)"]) {
      const directory = join(root, "src/routes", group);

      await mkdir(directory, { recursive: true });

      await writeFile(
        join(directory, "+page.tsx"),
        "export default function Page() { return <main>page</main>; }",
      );
    }

    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body></body></html>; }",
    );

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
    );

    const child = Bun.spawn(
      [process.execPath, resolve(import.meta.dir, "../../packages/tooling/dist/cli.js"), "check"],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    expect(code).toBe(1);

    expect(stdout).not.toContain("Hesperia checking passed");

    expect(stderr.match(/HES-ROUTE-SCAN:/gu)).toHaveLength(2);

    expect(stderr).toContain("(first)");

    expect(stderr).toContain("(second)");

    expect(await captureRejection(prepareBuild(root))).toMatchObject({
      message: expect.stringContaining("checking failed"),
    });

    expect(await readdir(root)).not.toContain(".hesperia");
  });

  test("legacy captures remain readable while normal preview requires a production target", async () => {
    const root = await temporaryProject();
    const startup = new Blob(["export async function start() {}"], {
      type: "text/javascript; charset=utf-8",
    });
    const hosting = {
      version: 1 as const,
      mode: "production" as const,
      standaloneMountURL: "/",
      startupAsset: "/assets/team%20docs/caf%C3%A9.js",
      assets: [
        {
          path: "/assets/team%20docs/caf%C3%A9.js",
          sha256: new Bun.CryptoHasher("sha256")
            .update(new Uint8Array(await startup.arrayBuffer()))
            .digest("hex"),
          contentType: startup.type,
        },
      ],
    };

    let recordReads = 0;

    class LegacyControlBlob extends Blob {
      override async text(): Promise<string> {
        recordReads++;
        return super.text();
      }
    }

    const legacyBuild = {
      hosting,
      diagnostics: [],
      sources: [],
      files: new Map([
        ["/assets/team%20docs/caf%C3%A9.js", startup],
        ["/hesperia-build.json", new LegacyControlBlob([JSON.stringify({ version: 1, hosting })])],
        ["/index.html", new Blob(["<!doctype html><title>Preview</title>"])],
      ]),
    };

    await expect(
      writeBuild(root, legacyBuild as unknown as Parameters<typeof writeBuild>[1]),
    ).rejects.toThrow("missing-production-target");

    expect(recordReads).toBe(0);

    expect(existsSync(join(root, ".hesperia", "build"))).toBe(false);

    const output = join(root, ".hesperia", "build");
    const assetDirectory = ".captures/33333333-3333-3333-3333-333333333333/assets";
    const startupDirectory = join(output, assetDirectory, "team%20docs");

    await mkdir(startupDirectory, { recursive: true });

    await writeFile(
      join(startupDirectory, "caf%C3%A9.js"),
      new Uint8Array(await startup.arrayBuffer()),
    );

    await writeFile(
      join(output, "hesperia-build.json"),
      JSON.stringify({ version: 1, hosting, assetDirectory }, null, 2) + "\n",
    );

    await expect(previewProject(root, 0)).rejects.toThrow("missing-production-target");

    const host = await createHost(await readBuild(join(root, ".hesperia", "build")));
    const request = (path: string, init?: RequestInit) =>
      new Request(new URL(path, "https://fixture.invalid"), init);
    const page = host.handle(
      request("/people/42?tab=details", { headers: { accept: "text/html" } }),
    )!;

    expect(page.status).toBe(200);

    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");

    expect(await page.text()).toContain(
      '<script type="module" crossorigin="anonymous" src="/_hesperia/startup.js">',
    );

    const script = host.handle(request("/_hesperia/assets/team%20docs/caf%C3%A9.js"))!;

    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");

    expect(await script.text()).toContain("function start");

    expect(host.handle(request("/_hesperia/assets/missing.js"))!.status).toBe(404);

    const head = host.handle(
      request("/_hesperia/assets/team%20docs/caf%C3%A9.js", { method: "HEAD" }),
    )!;

    expect(head.headers.get("content-type")).toBe("text/javascript; charset=utf-8");

    const post = host.handle(
      request("/_hesperia/assets/team%20docs/caf%C3%A9.js", { method: "POST" }),
    )!;

    expect(post.status).toBe(405);

    const recordPath = join(root, ".hesperia", "build", "hesperia-build.json");
    const record = JSON.parse(await readFile(recordPath, "utf8"));
    const control = snapshotTargetedControl({
      version: 3,
      kind: "browser",
      productionTarget: resolveProductionTarget({
        version: 1,
        runtime: "browser",
        profile: "static",
      }).binding,
      hosting,
      target: "browser",
      resolution: {
        mode: "production",
        activeConditions: [],
        overrides: { browser: {} },
        runtimeKeyRegistry: { source: "fixture-registry", revision: "fixture", digest: "fixture" },
        capturedSources: [],
        capturedManifests: [],
        edges: [],
        generatedSources: [],
      },
      checkingInputs: [],
      configuration: {},
      modules: [],
      routeGuards: {},
      routeTable: hosting.startupAsset,
    });

    await writeFile(
      recordPath,
      JSON.stringify({ ...control, assetDirectory: record.assetDirectory }, null, 2) + "\n",
    );
    await expect(previewProject(root, 0)).rejects.toThrow("missing its static routing asset");
  });

  test("browser/static preview serves deep links and encoded assets from the published build", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeFile(
      join(root, "src/routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Native CSS fixture</main>; }",
    );

    const people = join(root, "src/routes/people/[id]");

    await mkdir(people, { recursive: true });
    await writeFile(
      join(people, "+page.tsx"),
      "export default function Person() { return <main>Person</main>; }",
    );

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({
        allowUnsafeHTML: true,
        target: { version: 1, runtime: "browser", profile: "static" },
      }),
    );

    await writeFile(
      join(root, "app.tsx"),
      'import Fragment from "./src/fragment.html" with { type: "html" }; export default function App(props: { children: () => unknown }) { return <html><head></head><body><Fragment />{props.children()}</body></html>; }',
    );

    await writeFile(
      join(root, "src", "fragment.html"),
      '<section><link rel="stylesheet" href="./native.css" referrerpolicy="no-referrer"><p>Native CSS filenames</p></section>',
    );

    await writeFile(
      join(root, "src", "native.css"),
      '.native { background-image: url("./native%20pic%20%23%25.png"); mask-image: url("./image%2520name.png"); }',
    );

    const image = new Uint8Array([1, 2, 3, 4]);

    await writeFile(join(root, "src", "native pic #%.png"), image);

    await writeFile(join(root, "src", "image%20name.png"), image);

    const built = await prepareBuild(root);

    if ("serverFiles" in built)
      throw new Error("The asset-serving fixture requires a browser build");

    const capturedFiles = new Map(
      built.hosting.assets.map((asset) => [asset.path, built.files.get(asset.path)!]),
    );
    const captured =
      "publicFiles" in built
        ? { hosting: built.hosting, files: capturedFiles, publicFiles: built.publicFiles }
        : { hosting: built.hosting, files: capturedFiles };
    const imagePaths = ["native%20pic%20%23%25.png", "image%2520name.png"].map((name) => {
      const path = built.hosting.assets.find((asset) => asset.path.endsWith(`/${name}`))?.path;

      expect(path).toBeDefined();

      return path!;
    });
    const host = await createHost(captured);

    for (const path of imagePaths) {
      const response = host.handle(new Request(`https://fixture.invalid/_hesperia${path}`))!;

      expect(response.status).toBe(200);

      expect(new Uint8Array(await response.arrayBuffer())).toEqual(image);
    }

    await writeBuild(root, built);

    const loaded = await readTargetedBrowserCapture(join(root, ".hesperia", "build"));

    for (const path of imagePaths)
      expect(new Uint8Array(await loaded.inventory.files.get(path)!.arrayBuffer())).toEqual(image);

    const nativePreview = await previewProject(root, 0);
    const request = async (path: string, method = "GET") => {
      const response = await fetch(new URL(path, nativePreview.url), {
        method,
        headers: { accept: "text/html" },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });

      return {
        status: response.status,
        headers: response.headers,
        bytes: new Uint8Array(await response.arrayBuffer()),
      };
    };
    const failures: unknown[] = [];

    try {
      const page = await request("/people/42?tab=details");

      expect(page.status).toBe(200);
      expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(new TextDecoder().decode(page.bytes)).toContain(
        '<script type="module" crossorigin="anonymous" src="/_hesperia/startup.js">',
      );

      for (const path of [built.hosting.startupAsset, ...imagePaths]) {
        const asset = built.hosting.assets.find((item) => item.path === path);

        if (!asset) throw new Error("Missing published asset " + path);
        const url = "/_hesperia" + path;
        const response = await request(url);
        const expected =
          path === built.hosting.startupAsset
            ? new Uint8Array(await built.files.get(path)!.arrayBuffer())
            : image;

        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe(asset.contentType);
        expect(response.bytes).toEqual(expected);
        const head = await request(url, "HEAD");

        expect(head.status).toBe(200);
        expect(head.headers.get("content-type")).toBe(asset.contentType);
        expect(head.bytes.byteLength).toBe(0);
        const post = await request(url, "POST");

        expect(post.status).toBe(405);
        expect(post.headers.get("allow")).toBe("GET, HEAD");
      }

      expect((await request("/_hesperia/assets/missing.js")).status).toBe(404);
    } catch (error) {
      failures.push(error);
    } finally {
      try {
        await waitWithin(nativePreview.close(), 10_000, "Browser preview did not close");
      } catch (error) {
        retainFixtureRoot(root);
        failures.push(error);
      }
    }

    if (failures.length) throw new AggregateError(failures, "Published browser preview failed");
  });

  test("builds browser assets with maps and publishes the rewritten entry after checking", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Checked browser route</main>; }",
    );

    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }),
    );

    await writeFile(
      join(root, "app.tsx"),
      'document.body.setAttribute("data-application", "ready"); export default function App() { return <html><head></head><body></body></html>; }',
    );

    const built = await prepareBuild(root);

    if (built.buildKind !== "production-browser-v1")
      throw new Error("The browser build fixture must produce browser assets");

    expect(built.diagnostics).toStrictEqual([]);

    expect(built.buildKind).toBe("production-browser-v1");

    expect(built.control.hosting).toBe(built.hosting);

    expect(Object.hasOwn(built, "publicFiles")).toBe(false);

    expect(Object.hasOwn(built, "serverFiles")).toBe(false);

    const scriptPath = built.hosting.startupAsset;

    expect(scriptPath).toMatch(/^\/assets\/main-.*\.js$/);

    expect([...built.files.keys()].some((path) => path.endsWith(".js.map"))).toBe(true);

    expect(built.files.has("/index.html")).toBe(false);

    const scripts = await Promise.all(
      [...built.files].filter(([path]) => path.endsWith(".js")).map(([, file]) => file.text()),
    );

    expect(
      scripts.some((script) => script.includes('setAttribute("data-application", "ready")')),
    ).toBe(true);

    expect(scripts.some((script) => script.includes("oxc-parser"))).toBe(false);

    const record = JSON.parse(await built.files.get("/hesperia-build.json")!.text());

    expect(record.version).toBe(3);

    expect(record.kind).toBe("browser");

    expect(record.productionTarget.descriptorIdentity).toBe("hesperia.target/browser-static/1");

    expect(await built.files.get("/hesperia-build.json")!.text()).toBe(
      JSON.stringify(built.control, null, 2) + "\n",
    );

    expect(record.hosting).toStrictEqual(built.hosting);

    expect(built.hosting.assets.map((asset) => asset.path)).toStrictEqual(
      [...built.files.keys()].filter((path) => path.startsWith("/assets/")).sort(),
    );

    expect(record.routeTable).toMatch(/^\/assets\/route-table-.*\.js$/u);

    expect(await built.files.get(record.routeTable)!.text()).toContain("routeTable");

    const routingSource = await built.files.get("/assets/static-routing.json")!.text();
    const routing = JSON.parse(routingSource);

    expect(routing).toMatchObject({
      version: 1,
      kind: "browser-static-routing",
      mountURL: "/",
      publicFiles: [],
      outcomes: { page: 200, missingPage: 404, missingManaged: 404 },
    });

    expect(routing.pages.map((page: { pattern: string }) => page.pattern)).toStrictEqual(["/"]);

    expect(routing.pages[0].segments).toStrictEqual([]);

    expect(routingSource).not.toContain("+page.tsx");

    expect(routingSource).not.toContain(root);

    const output = await writeBuild(root, built);

    expect(existsSync(join(root, ".hesperia/build/index.html"))).toBe(false);

    const persisted = JSON.parse(await readFile(join(output, "hesperia-build.json"), "utf8"));
    const staticRoot = join(output, ...persisted.assetDirectory.split("/").slice(0, -1), "static");

    expect(await readFile(join(staticRoot, "index.html"), "utf8")).toContain(
      'src="/_hesperia/startup.js"',
    );

    expect(await readFile(join(staticRoot, "_hesperia", "startup.js"), "utf8")).toContain(
      'await start("/")',
    );

    expect(
      await readFile(join(staticRoot, "_hesperia", "assets", "static-routing.json"), "utf8"),
    ).toBe(routingSource);

    const completed = await readFile(join(output, "hesperia-build.json"));

    await writeFile(
      join(root, "src/routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" }, load: () => { throw new Error("static producer evaluated a request loader"); } });',
    );

    expect(await captureRejection(prepareBuild(root))).toMatchObject({
      diagnostics: expect.arrayContaining([
        {
          code: "HES-STATIC-REQUEST",
          severity: "error",
          filename: join(root, "src/routes/+route.ts"),
          span: expect.objectContaining({ start: expect.any(Number), end: expect.any(Number) }),
          message: expect.stringContaining("load request declaration"),
        },
      ]),
    });

    expect(await readFile(join(output, "hesperia-build.json"))).toEqual(completed);
  });

  test("keeps the previous record-listed asset capture valid when later publication fails", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src", "routes"), { recursive: true });

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Hello</main>; }",
    );

    const source =
      "export default function App() { return <html><head></head><body>Hello</body></html>; }";

    await writeFile(join(root, "app.tsx"), source);

    const first = await prepareBuild(root);

    if ("serverFiles" in first) throw new Error("The publication fixture requires a browser build");

    await writeBuild(root, first);

    const recordPath = join(root, ".hesperia/build/hesperia-build.json");
    const previousRecord = await readFile(recordPath);

    await writeFile(join(root, "app.tsx"), `${source}\n// only source-map metadata changes`);

    const second = await prepareBuild(root);

    if ("serverFiles" in second)
      throw new Error("The publication fixture requires a browser build");

    const firstDigests = new Map(first.hosting.assets.map((asset) => [asset.path, asset.sha256]));
    const changedSharedMaps = second.hosting.assets.filter(
      (asset) => asset.path.endsWith(".map") && firstDigests.get(asset.path) !== asset.sha256,
    );

    expect(changedSharedMaps.length).toBeGreaterThan(0);

    class UnreadableBlob extends Blob {
      override async arrayBuffer(): Promise<ArrayBuffer> {
        throw new Error("fixture artifact unavailable");
      }
    }

    const failed = { ...second, files: new Map(second.files) };

    failed.files.set(second.hosting.startupAsset, new UnreadableBlob());

    await expect(writeBuild(root, failed)).rejects.toThrow("fixture artifact unavailable");

    expect(await readFile(recordPath)).toEqual(previousRecord);

    const previousCapture = await readTargetedBrowserCapture(join(root, ".hesperia/build"));

    expect(previousCapture.inventory.hosting).toStrictEqual(first.hosting);

    for (const asset of previousCapture.inventory.hosting.assets) {
      const file = previousCapture.inventory.files.get(asset.path)!;
      const digest = new Bun.CryptoHasher("sha256")
        .update(new Uint8Array(await file.arrayBuffer()))
        .digest("hex");

      expect(digest).toBe(asset.sha256);
    }
  });

  test("targeted production retains earlier captures without an explicit retirement policy", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Retained route</main>; }",
    );

    const app = join(root, "app.tsx");

    await writeFile(
      app,
      "export default function App() { return <html><head></head><body>Old</body></html>; }",
    );

    const first = await prepareBuild(root);

    if ("serverFiles" in first) throw new Error("The publication fixture requires a browser build");

    const output = await writeBuild(root, first);
    const recordPath = join(output, "hesperia-build.json");
    const oldRecord = await readFile(recordPath, "utf8");
    const old = JSON.parse(oldRecord) as { assetDirectory: string };
    const oldCaptureId = old.assetDirectory.split("/")[1]!;
    const unknownBytes = new Uint8Array([0, 255, 13, 10, 42]);
    const unpublished = join(output, ".captures", "33333333-3333-3333-3333-333333333333");

    await mkdir(join(unpublished, "assets"), { recursive: true });
    const unknownFile = join(unpublished, "assets", "retained.bin");

    await writeFile(unknownFile, unknownBytes);

    await writeFile(
      app,
      "export default function App() { const broken: string = 42; return <html><head></head><body>{broken}</body></html>; }",
    );

    expect(await captureRejection(prepareBuild(root))).toMatchObject({
      message: expect.stringContaining("checking failed"),
    });

    expect(existsSync(unpublished)).toBe(true);
    expect(new Uint8Array(await readFile(unknownFile))).toStrictEqual(unknownBytes);

    expect(await readFile(recordPath, "utf8")).toBe(oldRecord);

    expect((await readTargetedBrowserCapture(output)).inventory.hosting).toStrictEqual(
      first.hosting,
    );

    await writeFile(
      app,
      "export default function App() { return <html><head></head><body>New</body></html>; }",
    );

    const second = await prepareBuild(root);

    if ("serverFiles" in second)
      throw new Error("The publication fixture requires a browser build");

    await writeBuild(root, second);

    expect(existsSync(join(output, old.assetDirectory))).toBe(true);

    expect(await readdir(join(output, ".captures"))).toHaveLength(3);

    expect(new Uint8Array(await readFile(unknownFile))).toStrictEqual(unknownBytes);
    expect(await readFile(recordPath, "utf8")).not.toBe(oldRecord);
    expect(
      await readFile(join(output, ".captures", oldCaptureId, "hesperia-build.json"), "utf8"),
    ).toBe(oldRecord);

    const retained = await readRetainedManagedBuild(output, oldCaptureId);

    expect(await retained.files.get(first.hosting.startupAsset)?.arrayBuffer()).toEqual(
      await first.files.get(first.hosting.startupAsset)!.arrayBuffer(),
    );

    const oldStartup = join(
      output,
      ...old.assetDirectory.split("/"),
      ...first.hosting.startupAsset.slice("/assets/".length).split("/"),
    );

    expect(new Uint8Array(await readFile(oldStartup))).toStrictEqual(
      new Uint8Array(await first.files.get(first.hosting.startupAsset)!.arrayBuffer()),
    );

    expect((await readTargetedBrowserCapture(output)).inventory.hosting).toStrictEqual(
      second.hosting,
    );
  });

  test("disk hosting rejects a missing captured asset and preview rejects development builds", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Hosted route</main>; }",
    );

    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body>Hosted</body></html>; }",
    );

    const production = await prepareBuild(root);

    if (
      production.buildKind !== "production-browser-v1" &&
      production.buildKind !== "production-browser-v2"
    )
      throw new Error("The disk asset fixture requires a production browser build");

    await writeBuild(root, production);

    const asset = production.hosting.assets[0]!;
    const record = JSON.parse(
      await readFile(join(root, ".hesperia", "build", "hesperia-build.json"), "utf8"),
    ) as { assetDirectory: string };
    const assetPath = join(
      root,
      ".hesperia",
      "build",
      ...record.assetDirectory.split("/"),
      asset.path.slice("/assets/".length),
    );
    const original = production.files.get(asset.path)!;

    await writeFile(
      assetPath,
      new Uint8Array(await original.arrayBuffer()).map((byte) => byte ^ 0xff),
    );

    expect(await captureRejection(previewProject(root, 0))).toMatchObject({
      message: expect.stringContaining("digest"),
    });

    await rm(assetPath);

    expect(await captureRejection(readTargetedBuild(join(root, ".hesperia/build")))).toMatchObject({
      message: expect.stringContaining("asset is missing"),
    });

    await writeFile(assetPath, new Uint8Array(await original.arrayBuffer()));

    const development = await prepareBuild(root, true);

    await writeBuild(root, development);

    expect(await captureRejection(previewProject(root, 0))).toMatchObject({
      message: expect.stringContaining("Cannot serve a development build as production"),
    });
  });

  test("development reload follows a successful rebuild and warnings reach its console", async () => {
    const tryDiagnostics = <T>(run: () => T): T | undefined => {
      try {
        return run();
      } catch {
        return undefined;
      }
    };
    const diagnostics = tryDiagnostics(() =>
      startProcessDiagnostics({
        directory: resolve(
          import.meta.dir,
          "../../.hesperia/browser-diagnostics",
          `project-development-reload-${randomUUID()}`,
        ),
        label: "bun-parent",
      }),
    );

    const mark = (phase: string, detail?: unknown): void => {
      tryDiagnostics(() => diagnostics?.mark(phase, detail));
    };

    mark("case-start");

    try {
      mark("fixture-start");

      const root = await temporaryProject();

      await mkdir(join(root, "src"));

      await writeFile(
        join(root, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }),
      );

      await writeFile(
        join(root, "app.tsx"),
        'document.body.setAttribute("data-version", "first"); export default function App() { return <html><head></head><body></body></html>; }',
      );

      mark("fixture-complete");

      const reports: string[] = [];

      mark("initial-build-start");

      const server = await devProject(root, {
        port: 0,
        report: (message) => reports.push(message),
      });

      mark("initial-build-complete");

      const abort = new AbortController();
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      const failures: unknown[] = [];
      const endpoint = new URL("/_hesperia/events", server.url);

      endpoint.searchParams.set("protocol", "5");
      endpoint.searchParams.set("connection", randomUUID());

      try {
        mark("events-connect-start");

        const events = await fetch(endpoint, {
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]),
        });

        mark("events-connect-complete");

        expect(events.status).toBe(200);
        reader = events.body!.getReader();

        mark("connected-read-start");

        expect(new TextDecoder().decode((await reader.read()).value)).toContain(": connected");

        mark("connected-read-complete");

        const waitForEvent = async (message: string) => {
          mark("event-wait-start", { message });

          let received = "";

          while (!received.includes(message)) {
            mark("event-read-start", { message });

            const next = await reader!.read();

            mark("event-read-complete", { message, done: next.done, bytes: next.value?.length });

            if (next.done) throw new Error("Reload stream ended before rebuild");

            received += new TextDecoder().decode(next.value);
          }

          mark("event-wait-complete", { message });
        };

        mark("edit-second-start");

        await writeFile(
          join(root, "app.tsx"),
          'document.body.setAttribute("data-version", "second"); export default function App() { return <html><head></head><body></body></html>; }',
        );

        mark("edit-second-complete");

        await waitForEvent('"kind":"reload-only"');

        mark("html-fetch-start");

        const html = await (await fetch(server.url, { headers: { accept: "text/html" } })).text();

        mark("html-fetch-complete");

        expect(html.indexOf("/_hesperia/client.js")).toBeLessThan(
          html.indexOf("/_hesperia/startup.js"),
        );

        const path = html.match(/src="(\/_hesperia\/startup\.js)"/)![1]!;
        const urls = new Set([new URL(path, server.url).href]);
        const scripts = new Map<string, string>();
        const scanner = new Bun.Transpiler({ loader: "js" });

        for (const url of urls) {
          mark("module-fetch-start", { url });

          const response = await fetch(url);

          expect(response.status).toBe(200);

          const source = await response.text();

          mark("module-fetch-complete", { url });

          scripts.set(url, source);

          for (const dependency of scanner.scanImports(source)) {
            const target = new URL(dependency.path, url);

            expect(target.origin).toBe(server.url.origin);

            urls.add(target.href);
          }
        }

        const shell = [...scripts].find(([, source]) =>
          source.includes('setAttribute("data-version", "second")'),
        );

        expect(shell).toBeDefined();

        if (!shell) throw new Error("The rebuilt shell was absent from the served module graph");

        mark("warnings-post-start");

        expect(
          (
            await fetch(new URL("/_hesperia/warnings", server.url), {
              method: "POST",
              headers: { origin: server.url.origin },
              body: "unsafeBind was used",
            })
          ).status,
        ).toBe(204);

        mark("warnings-post-complete");

        expect(reports).toStrictEqual(["unsafeBind was used"]);

        mark("edit-invalid-start");

        await writeFile(
          join(root, "app.tsx"),
          "export default function App() { return <html><body>missing head</body></html>; }",
        );

        mark("edit-invalid-complete");

        await waitForEvent("Hesperia checking failed");

        mark("retained-module-fetch-start");

        expect(await (await fetch(shell[0])).text()).toBe(shell[1]);

        mark("retained-module-fetch-complete");

        mark("edit-ready-start");

        await writeFile(
          join(root, "app.tsx"),
          "export default function App() { return <html><head><title>App</title></head><body>ready</body></html>; }",
        );

        mark("edit-ready-complete");

        await waitForEvent('"kind":"reload-only"');

        for (const path of ["/hesperia-build.json", "/src/app.tsx", "/package.json"]) {
          mark("private-path-fetch-start", { path });

          const response = await fetch(new URL(path, server.url), {
            headers: { accept: "application/json" },
          });

          expect(response.status).toBe(404);

          mark("private-path-fetch-complete", { path });
        }
      } catch (error) {
        failures.push(error);
      } finally {
        try {
          mark("abort-start");

          abort.abort();

          mark("abort-complete");
        } catch (error) {
          failures.push(error);
        }

        try {
          mark("reader-cancel-start");

          await reader?.cancel();

          mark("reader-cancel-complete");
        } catch (error) {
          mark("reader-cancel-rejected", { error });

          if (error !== abort.signal.reason && !failures.includes(error)) failures.push(error);
        } finally {
          try {
            mark("server-close-start");

            await server.close();

            mark("server-close-complete");
          } catch (error) {
            failures.push(error);
          }
        }
      }

      if (failures.length === 1) throw failures[0];

      if (failures.length > 1)
        throw new AggregateError(failures, "Development reload case and cleanup failed", {
          cause: failures[0],
        });

      mark("case-complete");
    } catch (error) {
      mark("case-failed", { error });

      throw error;
    } finally {
      tryDiagnostics(() => diagnostics?.dispose());
    }
  }, 20_000);

  test("development checks changes in imported backend modules outside src", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src"));

    await mkdir(join(root, "backend"));

    await writeFile(
      join(root, "app.tsx"),
      'import { label } from "./api.ts"; export default function App() { return <html><head><title>{label}</title></head><body></body></html>; }',
    );

    await writeFile(join(root, "api.ts"), 'export { label } from "./backend/operation.ts";');

    const operation = join(root, "backend/operation.ts");

    await writeFile(operation, 'export const label: string = "Backend";');

    const server = await devProject(root, { port: 0, report: () => undefined });
    const abort = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const failures: unknown[] = [];
    const endpoint = new URL("/_hesperia/events", server.url);

    endpoint.searchParams.set("protocol", "5");
    endpoint.searchParams.set("connection", randomUUID());

    try {
      const events = await fetch(endpoint, {
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
      });

      expect(events.status).toBe(200);
      reader = events.body!.getReader();

      await reader.read();

      await writeFile(operation, "export const label: string = 42;");

      let received = "";

      while (!received.includes("Hesperia checking failed")) {
        const chunk = await reader.read();

        if (chunk.done)
          throw new Error("Development events ended before the dependency diagnostic");

        received += new TextDecoder().decode(chunk.value);
      }

      expect(received).toContain("Hesperia checking failed");
    } catch (error) {
      failures.push(error);
    } finally {
      try {
        abort.abort();
      } catch (error) {
        failures.push(error);
      }

      try {
        await reader?.cancel();
      } catch (error) {
        if (error !== abort.signal.reason && !failures.includes(error)) failures.push(error);
      } finally {
        try {
          await server.close();
        } catch (error) {
          failures.push(error);
        }
      }
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Backend watch case and cleanup failed", {
        cause: failures[0],
      });
  }, 15000);
});
