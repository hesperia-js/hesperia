import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";
import type { ClosedClosureBindingsV1 } from "hesperia/runtime";
import type { RouteManifest, RouteNode } from "../../packages/hesperia/src/routing/manifest.ts";
import { startStaticProviderRender } from "../../packages/hosting/src/server-render.ts";
import {
  createFilesystemStaticServerEntry,
  filesystemStaticRouteSettingsSource,
  filesystemStaticServerEntryOwner,
  startFilesystemStaticBuildDocument,
  type FilesystemStaticBootstrapPlanV1,
  type FilesystemStaticBuildServerEntryInputV1,
  type FilesystemStaticRequestComposition,
} from "../../packages/hosting/src/server-request.ts";

type Outcome =
  | { readonly kind: "fulfilled" }
  | { readonly kind: "rejected"; readonly reason: unknown };
type CompositionResult = Awaited<
  ReturnType<FilesystemStaticRequestComposition["renderComposition"]>
>;

type StaticBuildPublicRuntimeModule = Pick<
  typeof import("hesperia/runtime"),
  "createNativeModuleRuntime" | "projectPolicyFor"
>;
type StaticBuildNativeOwnerModule = Pick<
  typeof import("../../packages/hesperia/dist/runtime/native-owner.js"),
  "createNativeModuleRuntime" | "createNativeModuleEntryBridge"
>;
type StaticBuildProjectPolicyModule = Pick<
  typeof import("../../packages/hesperia/dist/runtime/project-policy.js"),
  "projectPolicyFor" | "projectPolicyForDefinition"
>;
type StaticBuildRetirementModule = Pick<
  typeof import("../../packages/hesperia/dist/runtime/retirement.js"),
  "physicalNativeExecutionForOwner"
>;
type StaticBuildServerPolicyModule = Pick<
  typeof import("../../packages/hesperia/dist/runtime/server-policy.js"),
  "assertServerExecutionOwner" | "readServerSourceOwnerDataIdentity"
>;

function hasStaticBuildRuntimeFunctions(value: unknown, names: readonly string[]): boolean {
  if (typeof value !== "object" || value === null) return false;

  return names.every((name) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);

    return (
      descriptor !== undefined && "value" in descriptor && typeof descriptor.value === "function"
    );
  });
}

function isStaticBuildPublicRuntimeModule(value: unknown): value is StaticBuildPublicRuntimeModule {
  return hasStaticBuildRuntimeFunctions(value, ["createNativeModuleRuntime", "projectPolicyFor"]);
}
function isStaticBuildNativeOwnerModule(value: unknown): value is StaticBuildNativeOwnerModule {
  return hasStaticBuildRuntimeFunctions(value, [
    "createNativeModuleRuntime",
    "createNativeModuleEntryBridge",
  ]);
}
function isStaticBuildProjectPolicyModule(value: unknown): value is StaticBuildProjectPolicyModule {
  return hasStaticBuildRuntimeFunctions(value, ["projectPolicyFor", "projectPolicyForDefinition"]);
}
function isStaticBuildRetirementModule(value: unknown): value is StaticBuildRetirementModule {
  return hasStaticBuildRuntimeFunctions(value, ["physicalNativeExecutionForOwner"]);
}
function isStaticBuildServerPolicyModule(value: unknown): value is StaticBuildServerPolicyModule {
  return hasStaticBuildRuntimeFunctions(value, [
    "assertServerExecutionOwner",
    "readServerSourceOwnerDataIdentity",
  ]);
}

async function loadStaticBuildRuntimeModules() {
  const hostingModule = new URL("../../packages/hosting/src/server-request.ts", import.meta.url);
  const runtimeSpecifier = import.meta.resolve("hesperia/runtime", fileURLToPath(hostingModule));
  const runtimeEntry = new URL(runtimeSpecifier);

  if (runtimeEntry.protocol !== "file:" || !runtimeEntry.pathname.endsWith("/runtime/index.js"))
    throw new TypeError("Static build fixtures require the active Hesperia Runtime package entry");

  const publicRuntimeValue: unknown = await import(runtimeSpecifier);
  const nativeOwnerValue: unknown = await import(new URL("native-owner.js", runtimeEntry).href);
  const projectPolicyValue: unknown = await import(new URL("project-policy.js", runtimeEntry).href);
  const retirementValue: unknown = await import(new URL("retirement.js", runtimeEntry).href);
  const serverPolicyValue: unknown = await import(new URL("server-policy.js", runtimeEntry).href);

  if (!isStaticBuildPublicRuntimeModule(publicRuntimeValue))
    throw new TypeError("Static build fixtures could not load the Hosting-selected Runtime entry");

  if (!isStaticBuildNativeOwnerModule(nativeOwnerValue))
    throw new TypeError("Static build fixtures could not load the Hosting-selected native owner");

  if (!isStaticBuildProjectPolicyModule(projectPolicyValue))
    throw new TypeError("Static build fixtures could not load the Hosting-selected project policy");

  if (
    !isStaticBuildRetirementModule(retirementValue) ||
    !isStaticBuildServerPolicyModule(serverPolicyValue)
  )
    throw new TypeError(
      "Static build fixtures could not load the Hosting-selected owner observers",
    );

  if (
    nativeOwnerValue.createNativeModuleRuntime !== publicRuntimeValue.createNativeModuleRuntime ||
    projectPolicyValue.projectPolicyFor !== publicRuntimeValue.projectPolicyFor
  )
    throw new TypeError("Static build fixtures did not join the Hosting-selected Runtime modules");

  return {
    createNativeModuleEntryBridge: nativeOwnerValue.createNativeModuleEntryBridge,
    projectPolicyForDefinition: projectPolicyValue.projectPolicyForDefinition,
    physicalNativeExecutionForOwner: retirementValue.physicalNativeExecutionForOwner,
    assertServerExecutionOwner: serverPolicyValue.assertServerExecutionOwner,
    readServerSourceOwnerDataIdentity: serverPolicyValue.readServerSourceOwnerDataIdentity,
  };
}

function observe(promise: Promise<unknown>): Promise<Outcome> {
  return promise.then(
    (): Outcome => ({ kind: "fulfilled" }),
    (reason: unknown): Outcome => ({ kind: "rejected", reason }),
  );
}

function containsReason(value: unknown, expected: unknown): boolean {
  if (Object.is(value, expected)) return true;
  if (value === null || typeof value !== "object") return false;

  const cause = Object.getOwnPropertyDescriptor(value, "cause");

  if (cause && "value" in cause && containsReason(cause.value, expected)) return true;
  if (!(value instanceof AggregateError)) return false;

  const errors = Object.getOwnPropertyDescriptor(value, "errors");

  return Boolean(
    errors &&
    "value" in errors &&
    Array.isArray(errors.value) &&
    errors.value.some((error: unknown) => containsReason(error, expected)),
  );
}

async function staticFixture(
  ids: readonly string[],
  renderComposition: FilesystemStaticRequestComposition["renderComposition"],
  routeNamespace?: object,
  staticLoadProgram?: FilesystemStaticRequestComposition["staticLoadProgram"],
  invalidEvidenceFor?: "server" | "resume",
) {
  const buildIdentity = "finite-static-build-lifetime";
  const renderIdentity = "finite-static-build-render";
  const requestScope = new AsyncLocalStorage<object>();
  const runtimeModules = await loadStaticBuildRuntimeModules();
  const bridge = runtimeModules.createNativeModuleEntryBridge(buildIdentity);
  const digest = "sha256-" + "0".repeat(64);
  const serverClosure = Object.freeze({
    version: 2 as const,
    buildIdentity,
    target: "server" as const,
    evidenceRef: invalidEvidenceFor === "server" ? "finite-static-server" : "closure-evidence.json",
    resolverGraphDigest: digest,
  });
  const resumeClosure = Object.freeze({
    version: 2 as const,
    buildIdentity,
    target: "resume" as const,
    evidenceRef: invalidEvidenceFor === "resume" ? "finite-static-resume" : "closure-evidence.json",
    resolverGraphDigest: digest,
  });
  const closureBindings: ClosedClosureBindingsV1 = Object.freeze({
    version: 1,
    buildIdentity,
    serverClosure,
    resumeClosure,
  });
  const leaf: RouteNode = {
    id: "products/[id]",
    pattern: "/products/[id]",
    segments: [
      { kind: "static", value: "products" },
      { kind: "param", value: "id" },
    ],
    files: {
      page: "/src/routes/products/[id]/+page.ts",
      ...(routeNamespace === undefined ? {} : { route: "/src/routes/products/[id]/+route.ts" }),
    },
    children: [],
  };
  const manifest: RouteManifest = {
    root: { id: "", pattern: "/", segments: [], files: {}, children: [leaf] },
    routes: [leaf],
  };
  const projection = Object.freeze({
    producer: "ssg" as const,
    activation: "none" as const,
    delivery: "complete" as const,
    hydrationMismatch: "client-remount" as const,
  });
  const plans: FilesystemStaticBootstrapPlanV1[] = ids.map((id) => ({
    version: 1,
    buildIdentity,
    renderIdentity,
    target: { version: 1, runtime: "bun", profile: "hono" },
    projection,
    routePlan: {
      version: 1,
      routeId: leaf.id,
      variantId: id,
      logicalPathname: "/products/" + id,
      path: "pages/" + id + ".html",
      resumeAsset: null,
    },
    routeRequest: {
      routeId: leaf.id,
      href: "/shop/products/" + id + "?locale=en",
      mountPath: "/shop",
      params: { id },
      querySearch: "?locale=en",
      inputs: { label: id },
    },
    routeLoadProgram: { version: 1, actions: [] },
    ...(staticLoadProgram
      ? { staticLoadRouteIds: staticLoadProgram.actions.map((action) => action.producingRouteId) }
      : {}),
    compositionPlan: {
      version: 1,
      buildIdentity,
      renderIdentity,
      routeId: leaf.id,
      logicalPathname: "/products/" + id,
      projection,
      composition: {
        application: { moduleId: "application", componentId: "application-component" },
        layouts: [],
        page: { moduleId: "page", componentId: "page-component", routeNodeId: leaf.id },
        guardModuleIds: [],
      },
    },
    closureReferences: {
      version: 1,
      buildIdentity,
      serverClosure: {
        version: 2,
        buildIdentity,
        target: "server",
        evidenceRef: serverClosure.evidenceRef,
      },
      resumeClosure: {
        version: 2,
        buildIdentity,
        target: "resume",
        evidenceRef: resumeClosure.evidenceRef,
      },
    },
  }));
  let imports = 0;
  const scopes: (object | undefined)[] = [];
  const input: Omit<
    FilesystemStaticBuildServerEntryInputV1,
    "nativeRuntime" | "moduleCustody" | "closureBindings"
  > = {
    manifest,
    population: {
      version: 1,
      buildIdentity,
      renderIdentity,
      routes: [{ routeId: leaf.id, rowCount: ids.length }],
      plans,
    },
    projectPolicy: runtimeModules.projectPolicyForDefinition(() => undefined),
    maxBoundaryCount: 1,
    routeModules: [
      routeNamespace === undefined
        ? { routeId: leaf.id, kind: "scanner-absent" }
        : { routeId: leaf.id, kind: "route", routeNamespace },
    ],
    loadComposition: () => {
      imports++;

      return Promise.resolve({
        staticLoadProgram: staticLoadProgram ?? {
          version: 1,
          actions: [],
          literalTags: [],
        },
        renderComposition(
          ...args: Parameters<FilesystemStaticRequestComposition["renderComposition"]>
        ) {
          scopes.push(requestScope.getStore());

          return renderComposition(...args);
        },
      });
    },
  };

  bridge.admitRequestScope(() => requestScope);
  bridge.admitClosureBindings(closureBindings);

  const creation = bridge.createEntry(
    () => Promise.resolve(input),
    bridge.entryCapability,
    async (captured, admittedBindings) => {
      const entry = createFilesystemStaticServerEntry({
        ...captured,
        nativeRuntime: bridge.nativeRuntime,
        moduleCustody: bridge.moduleCustody,
        closureBindings: admittedBindings,
      });

      return { entry, companion: filesystemStaticServerEntryOwner(entry) };
    },
  );

  const entry = await creation.catch(async (reason: unknown) => {
    bridge.nativeRuntime.beginClose();
    const drain = await observe(bridge.nativeRuntime.drain());

    if (drain.kind !== "rejected" || !containsReason(drain.reason, reason))
      throw new Error("Native drain omitted the original static entry construction failure");

    throw reason;
  });

  return {
    bridge,
    entry,
    owner: filesystemStaticServerEntryOwner(entry),
    plans,
    requestScope,
    runtimeModules,
    scopes,
    imports: () => imports,
  };
}

async function closeFixture(
  fixture: Awaited<ReturnType<typeof staticFixture>>,
  expectedFailures: readonly unknown[] = [],
): Promise<void> {
  fixture.owner.beginClose();
  await fixture.owner.drain();
  fixture.bridge.nativeRuntime.beginClose();
  const outcome = await observe(fixture.bridge.nativeRuntime.drain());

  if (expectedFailures.length === 0) {
    if (outcome.kind === "rejected") throw outcome.reason;

    return;
  }

  if (outcome.kind !== "rejected") throw new Error("Native drain omitted its original failures");

  for (const failure of expectedFailures)
    expect(containsReason(outcome.reason, failure)).toBe(true);
}

test("a nonempty static population admits the shared evidence file for both targets", async () => {
  const fixture = await staticFixture(["verified"], () => {
    throw new Error("Admission must not render a document");
  });

  try {
    const references = fixture.plans[0]?.closureReferences;

    expect(references?.serverClosure.evidenceRef).toBe("closure-evidence.json");
    expect(references?.resumeClosure.evidenceRef).toBe("closure-evidence.json");
    expect(fixture.imports()).toBe(0);
  } finally {
    await closeFixture(fixture);
  }
});

for (const target of ["server", "resume"] as const) {
  test(`matching noncanonical ${target} evidence fails static admission`, async () => {
    const creation = staticFixture(
      ["verified"],
      () => {
        throw new Error("Invalid evidence must not render a document");
      },
      undefined,
      undefined,
      target,
    );

    const outcome = await observe(creation.then((fixture) => closeFixture(fixture)));

    expect(outcome.kind).toBe("rejected");

    if (outcome.kind === "rejected") {
      expect(outcome.reason).toBeInstanceOf(TypeError);
      expect(outcome.reason).toHaveProperty(
        "message",
        "The static bootstrap references a different verified server/resume closure pair",
      );
    }
  });
}

test("an empty final static population closes without a document or composition import", async () => {
  let renders = 0;
  const fixture = await staticFixture([], () => {
    renders++;

    throw new Error("An empty population cannot render");
  });

  try {
    expect(filesystemStaticRouteSettingsSource(fixture.entry)).toStrictEqual([
      { routeId: "products/[id]", kind: "scanner-absent" },
    ]);
    expect(() => startFilesystemStaticBuildDocument(fixture.entry)).toThrow(
      "exact selected variant",
    );
    expect(() => startFilesystemStaticBuildDocument(fixture.entry, "unknown")).toThrow(
      "not in the admitted build population",
    );
    expect(fixture.imports()).toBe(0);
    expect(renders).toBe(0);
    fixture.owner.beginClose();
    expect(fixture.owner.drain()).toBe(fixture.owner.drain());
    await fixture.owner.drain();
  } finally {
    await closeFixture(fixture);
  }
});

test("a static build terminal keeps literal tags when its loader clears dynamic tags", async () => {
  const fixture = await staticFixture(
    ["tagged"],
    () => {
      throw new Error("A terminal response must not render a document");
    },
    { default: {} },
    {
      version: 1,
      literalTags: ["catalog", "shared"],
      actions: [
        {
          producingRouteId: "products/[id]",
          load: ({ tags }) => {
            tags.set(["temporary", "shared"]);
            tags.set([]);
            tags.update((current) => [...current, "product:tagged"]);

            return new Response("terminal body");
          },
        },
      ],
    },
  );

  try {
    const operation = fixture.requestScope.run(Object.freeze({}), () =>
      startFilesystemStaticBuildDocument(fixture.entry, "tagged"),
    );
    const result = await operation.result;

    expect(result.kind).toBe("terminal-response");
    if (result.kind !== "terminal-response") throw new Error("Expected the loader's response");

    expect(new TextDecoder().decode(result.body)).toBe("terminal body");
    expect(result.tags).toEqual(["catalog", "shared", "product:tagged"]);
    await operation.settled;
    await operation.retired;
  } finally {
    await closeFixture(fixture);
  }
});

test("a failed static loader does not publish its accumulated tags", async () => {
  const failure = new Error("loader failed after declaring tags");
  const fixture = await staticFixture(
    ["failed"],
    () => {
      throw new Error("A failed loader must not render a document");
    },
    { default: {} },
    {
      version: 1,
      literalTags: ["catalog"],
      actions: [
        {
          producingRouteId: "products/[id]",
          load: ({ tags }) => {
            tags.set(["product:failed"]);
            throw failure;
          },
        },
      ],
    },
  );

  try {
    const operation = fixture.requestScope.run(Object.freeze({}), () =>
      startFilesystemStaticBuildDocument(fixture.entry, "failed"),
    );

    await expect(operation.result).rejects.toBe(failure);
    await operation.settled;
    await operation.retired;
  } finally {
    await closeFixture(fixture);
  }
});

test("finite variants use distinct actual executions and Owners and reject repeat selection", async () => {
  const failures = [new Error("first variant stopped"), new Error("second variant stopped")];
  const owners = new Set<object>();
  const reservations = new Set<object>();
  const contexts = new Set<object>();
  const inputs: Parameters<FilesystemStaticRequestComposition["renderComposition"]>[2][] = [];
  const outerScope = Object.freeze({});
  const routeConfiguration = {
    freshness: "retain" as const,
    staleRetentionMs: 5000,
    regeneration: { deadlineMs: 1234, publicationRetryLimit: 0 },
  };
  const routeNamespace = { default: routeConfiguration };
  let fixtureRuntimeModules: Awaited<ReturnType<typeof loadStaticBuildRuntimeModules>> | undefined;
  const fixture = await staticFixture(
    ["first", "second"],
    (session, plan, resolvedInputs, signal, bindings, loads) => {
      const runtimeModules = fixtureRuntimeModules;

      if (!runtimeModules)
        throw new Error("The static build fixture did not bind its returned Runtime modules");

      const reservation = runtimeModules.physicalNativeExecutionForOwner(session.owner);

      if (!reservation) throw new Error("Static rendering has no actual Native execution");
      runtimeModules.assertServerExecutionOwner(plan.executionContext, reservation, session.owner);
      expect(runtimeModules.readServerSourceOwnerDataIdentity(session.owner)).toEqual({
        kind: "unbound",
      });
      expect(signal).toBe(session.owner.signal);
      expect(bindings.buildIdentity).toBe(plan.buildIdentity);
      expect(loads).toEqual([]);
      const expectedPlan = fixture.plans[inputs.length];

      if (!expectedPlan) throw new Error("The static rendering has no selected fixture plan");

      expect(plan.staticResumeBinding.params).toBe(expectedPlan.routeRequest.params);
      owners.add(session.owner);
      reservations.add(reservation);
      contexts.add(plan.executionContext);
      inputs.push(resolvedInputs);

      return { kind: "failure", error: failures[inputs.length - 1] };
    },
    routeNamespace,
  );

  fixtureRuntimeModules = fixture.runtimeModules;
  routeConfiguration.staleRetentionMs = 9000;
  routeConfiguration.regeneration.deadlineMs = 9999;

  try {
    expect(filesystemStaticRouteSettingsSource(fixture.entry)).toStrictEqual([
      {
        routeId: "products/[id]",
        kind: "route",
        routeNamespace,
        routeConfiguration,
        settings: {
          freshness: "retain",
          staleRetentionMs: 5000,
          regeneration: { deadlineMs: 1234, publicationRetryLimit: 0 },
        },
      },
    ]);
    expect(() => startFilesystemStaticBuildDocument(fixture.entry)).toThrow(
      "exact selected variant",
    );
    expect(() => startFilesystemStaticBuildDocument(fixture.entry, "unknown")).toThrow(
      "not in the admitted build population",
    );
    expect(fixture.imports()).toBe(0);

    for (const [index, id] of ["first", "second"].entries()) {
      const operation = fixture.requestScope.run(outerScope, () =>
        startFilesystemStaticBuildDocument(fixture.entry, id),
      );
      const result = await observe(operation.result);
      const settlement = await operation.settled;

      expect(result.kind).toBe("rejected");
      if (result.kind === "rejected") expect(result.reason).toBe(failures[index]);
      expect(settlement.production.kind).toBe("rejected");

      if (settlement.production.kind === "rejected")
        expect(settlement.production.reason).toBe(failures[index]);

      await operation.retired;
      expect(() => startFilesystemStaticBuildDocument(fixture.entry, id)).toThrow(
        "already started",
      );
    }

    expect(owners.size).toBe(2);
    expect(reservations.size).toBe(2);
    expect(contexts.size).toBe(2);
    expect(new Set(fixture.scopes).size).toBe(2);

    for (const scope of fixture.scopes) {
      expect(scope).not.toBeUndefined();
      expect(scope).not.toBe(outerScope);
    }

    expect(fixture.imports()).toBe(2);

    for (const [index, resolvedInputs] of inputs.entries()) {
      const plan = fixture.plans[index];

      if (!plan) throw new Error("The expected finite plan is absent");
      expect(resolvedInputs).toBe(plan.routeRequest.inputs);
      expect(Object.isExtensible(resolvedInputs)).toBe(true);
    }
  } finally {
    await closeFixture(fixture);
  }
});

test("early close joins a pending variant render and the original held cleanup", async () => {
  const render = Promise.withResolvers<CompositionResult>();
  const renderStarted = Promise.withResolvers<void>();
  const cleanup = Promise.withResolvers<void>();
  const cleanupStarted = Promise.withResolvers<void>();
  const renderFailure = new Error("held variant render rejected");
  const cleanupFailure = new Error("held variant cleanup rejected");
  const fixture = await staticFixture(["held"], (session) => {
    session.owner.onCleanup(() => {
      cleanupStarted.resolve();

      return cleanup.promise;
    });
    renderStarted.resolve();

    return render.promise;
  });

  try {
    const operation = startFilesystemStaticBuildDocument(fixture.entry, "held");
    const result = observe(operation.result);
    const retirement = observe(operation.retired);

    await renderStarted.promise;
    fixture.owner.beginClose();
    fixture.bridge.nativeRuntime.beginClose();
    const drain = fixture.owner.drain();
    const nativeDrain = observe(fixture.bridge.nativeRuntime.drain());
    let drained = false;
    let nativeDrained = false;

    void drain.then(() => {
      drained = true;
    });
    void nativeDrain.then(() => {
      nativeDrained = true;
    });
    expect((await result).kind).toBe("rejected");
    await cleanupStarted.promise;
    expect(drained).toBe(false);
    expect(nativeDrained).toBe(false);
    expect(() => startFilesystemStaticBuildDocument(fixture.entry, "held")).toThrow("closed");
    render.resolve({ kind: "failure", error: renderFailure });
    const settlement = await operation.settled;

    expect(settlement.production.kind).toBe("rejected");

    if (settlement.production.kind === "rejected")
      expect(settlement.production.reason).toBe(renderFailure);

    expect(drained).toBe(false);
    expect(nativeDrained).toBe(false);
    cleanup.reject(cleanupFailure);
    const retired = await retirement;

    expect(retired.kind).toBe("rejected");

    if (retired.kind === "rejected")
      expect(containsReason(retired.reason, cleanupFailure)).toBe(true);

    await drain;
    const native = await nativeDrain;

    expect(native.kind).toBe("rejected");

    if (native.kind === "rejected") {
      expect(containsReason(native.reason, cleanupFailure)).toBe(true);
    }
  } finally {
    render.resolve({ kind: "failure", error: renderFailure });
    cleanup.reject(cleanupFailure);
    await closeFixture(fixture, [cleanupFailure]);
  }
}, 20_000);

test("static owner cancels a terminal body returned after abort and joins its cancellation", async () => {
  for (const rejects of [false, true]) {
    const load = Promise.withResolvers<unknown>();
    const started = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const cancelFinished = Promise.withResolvers<void>();
    const cancelFailure = new Error("late terminal cancellation rejected");
    let cancelCount = 0;
    let renderCount = 0;
    const fixture = await staticFixture(
      ["held"],
      () => {
        renderCount++;
        throw new Error("A terminal loader must not render the page");
      },
      { default: {} },
      {
        version: 1,
        literalTags: [],
        actions: [
          {
            producingRouteId: "products/[id]",
            load() {
              started.resolve();
              return load.promise;
            },
          },
        ],
      },
    );

    try {
      const operation = startFilesystemStaticBuildDocument(fixture.entry, "held");
      const result = observe(operation.result);
      const retirement = observe(operation.retired);

      await started.promise;
      fixture.owner.beginClose();
      fixture.bridge.nativeRuntime.beginClose();
      expect((await result).kind).toBe("rejected");

      const body = new ReadableStream<Uint8Array>({
        cancel() {
          cancelCount++;
          cancelled.resolve();
          return cancelFinished.promise;
        },
      });

      load.resolve(new Response(body, { status: 403 }));
      await cancelled.promise;
      let retired = false;

      void retirement.then(() => {
        retired = true;
      });
      expect(retired).toBe(false);
      expect(cancelCount).toBe(1);
      expect(renderCount).toBe(0);

      if (rejects) cancelFinished.reject(cancelFailure);
      else cancelFinished.resolve();

      const outcome = await retirement;

      expect(outcome.kind).toBe(rejects ? "rejected" : "fulfilled");

      if (outcome.kind === "rejected")
        expect(containsReason(outcome.reason, cancelFailure)).toBe(true);

      expect(cancelCount).toBe(1);
    } finally {
      load.resolve(new Response(null, { status: 403 }));
      cancelFinished.resolve();
      await closeFixture(fixture, rejects ? [cancelFailure] : []);
    }
  }
}, 20_000);

test.each([false, true])(
  "a late static loader Response retains body cancellation through provider retirement (reject=%s)",
  async (rejectCancellation) => {
    const fixture = await staticFixture(["one"], () => {
      throw new Error("A terminal loader response must not render the composition");
    });
    const runtime = fixture.bridge.nativeRuntime;
    const configuration = Object.freeze({
      schemaVersion: 1 as const,
      applicationId: "static-terminal-custody",
      publicationId: "publication",
      partitionId: "partition",
      publicationRevision: "revision",
      resources: Object.freeze({
        provider: "cloudflare" as const,
        accountId: "account",
        workerName: "worker",
        durableObjectClassName: "Authority",
        durableObjectNamespaceId: "namespace",
        r2BucketName: "bucket",
      }),
    });
    const unused = (): never => {
      throw new Error("The render test does not issue provider commands");
    };
    const driver = Object.freeze({ configuration, authorityRead: unused, payloadRead: unused });
    const started = Promise.withResolvers<void>();
    const loader = Promise.withResolvers<Response>();
    const cancellationStarted = Promise.withResolvers<void>();
    const cancellation = Promise.withResolvers<void>();
    const abortReason = new Error("generation stopped");
    const cancellationFailure = new Error("body cancellation failed");
    let cancelCalls = 0;
    let cancelReason: unknown;
    const body = new ReadableStream<Uint8Array>({
      cancel(reason) {
        cancelCalls++;
        cancelReason = reason;
        cancellationStarted.resolve();
        return cancellation.promise;
      },
    });
    const response = new Response(body, { status: 202 });

    void cancellation.promise.catch(() => undefined);
    let lifetime:
      | ReturnType<typeof runtime.acquireExecutionServerRenderSessionLifetime>
      | undefined;
    let operation: ReturnType<typeof startStaticProviderRender> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = async <T>(promise: Promise<T>, label: string): Promise<T> => {
      try {
        return await Promise.race([
          promise,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Timed out waiting for " + label)), 5000);
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
      }
    };

    let testFailure: { readonly reason: unknown } | undefined;

    try {
      const installation = runtime.issueCloudflareWorkerReadProviderInstallation(
        fixture.entry,
        fixture.bridge.moduleCustody,
        configuration,
        driver,
      );
      const binding = runtime.bindConfiguredProvider(
        fixture.entry,
        fixture.bridge.moduleCustody,
        installation,
      );
      const job = runtime.beginProviderJobExecution(fixture.entry, binding);

      operation = runtime.runServerExecution(job, ({ actual }) => {
        const child = runtime.beginStaticRenderExecution(actual);
        const childLifetime = runtime.acquireExecutionServerRenderSessionLifetime(child);

        lifetime = childLifetime;
        return runtime.runServerExecution(child, (context) =>
          startStaticProviderRender({
            lifetime: childLifetime,
            identity: "late-static-response",
            projectPolicy: fixture.runtimeModules.projectPolicyForDefinition(() => undefined),
            maxBoundaryCount: 1,
            executionContext: context.policyContext,
            canonicalMount: "/shop",
            generation: {
              nativeRuntime: runtime,
              executionContext: context,
              routeId: "products/[id]",
              params: { id: "one" },
              inputs: {},
            },
            loadComposition: () =>
              Promise.resolve({
                staticLoadProgram: {
                  version: 1 as const,
                  literalTags: Object.freeze([]),
                  actions: [
                    {
                      producingRouteId: "products/[id]",
                      load: () => {
                        started.resolve();
                        return loader.promise;
                      },
                    },
                  ],
                },
                render: () => {
                  throw new Error("A terminal response cannot render");
                },
              }),
          }),
        );
      });
      const result = observe(operation.result);
      let retired = false;
      const retirement = observe(operation.retired).then((outcome) => {
        retired = true;
        return outcome;
      });

      await deadline(started.promise, "static loader start");
      if (!lifetime) throw new Error("The native generation lifetime was not acquired");
      lifetime.dispose(abortReason);
      expect(await deadline(result, "prompt aborted result")).toEqual({
        kind: "rejected",
        reason: abortReason,
      });
      loader.resolve(response);
      await deadline(cancellationStarted.promise, "late response body cancellation");
      expect(cancelCalls).toBe(1);
      expect(cancelReason).toBe(abortReason);
      expect(retired).toBe(false);

      if (rejectCancellation) cancellation.reject(cancellationFailure);
      else cancellation.resolve();

      const outcome = await deadline(retirement, "provider retirement");

      if (rejectCancellation) {
        expect(outcome.kind).toBe("rejected");
        if (outcome.kind !== "rejected") throw new Error("Cancellation failure was not retained");
        expect(containsReason(outcome.reason, cancellationFailure)).toBe(true);
      } else expect(outcome).toEqual({ kind: "fulfilled" });

      expect(cancelCalls).toBe(1);
    } catch (reason) {
      testFailure = { reason };
    }

    const cleanupFailures: unknown[] = [];
    const cleanup = async (action: () => void | Promise<void>): Promise<void> => {
      try {
        await action();
      } catch (reason) {
        if (!(rejectCancellation && containsReason(reason, cancellationFailure)))
          cleanupFailures.push(reason);
      }
    };

    loader.resolve(response);
    cancellation.resolve();
    await cleanup(async () => {
      if (!body.locked) await body.cancel();
    });
    await cleanup(() => fixture.owner.beginClose());
    await cleanup(() => fixture.owner.drain());
    await cleanup(() => runtime.beginClose());
    await cleanup(() => runtime.drain());

    if (testFailure && cleanupFailures.length)
      throw new AggregateError(
        [testFailure.reason, ...cleanupFailures],
        "Static response test and cleanup failed",
      );

    if (testFailure) throw testFailure.reason;

    if (cleanupFailures.length)
      throw new AggregateError(cleanupFailures, "Static response cleanup failed");
  },
  20000,
);
