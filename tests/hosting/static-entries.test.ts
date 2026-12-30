import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";
import type {
  ClosedClosureBindingV2,
  ClosedClosureBindingsV1,
  ServerRenderSession,
} from "hesperia/runtime";
import {
  createFilesystemStaticEntriesEntry,
  createFilesystemStaticEntriesOperation,
  filesystemStaticEntriesCallbackSource,
  filesystemStaticEntriesEntryOwner,
  startFilesystemStaticEntries,
  type FilesystemStaticEntriesCallbackV1,
  type FilesystemStaticEntriesEntryInputV1,
  type FilesystemStaticEntriesImporterNamespaceV1,
  type FilesystemStaticEntriesRouteConfigurationV1,
  type FilesystemStaticEntriesRouteNamespaceV1,
} from "../../packages/hosting/src/static-entries.ts";
type StaticEntriesPublicRuntimeModule = Pick<
  typeof import("hesperia/runtime"),
  "createNativeModuleRuntime" | "projectPolicyFor"
>;
type StaticEntriesNativeOwnerModule = Pick<
  typeof import("../../packages/hesperia/dist/runtime/native-owner.js"),
  "createNativeModuleRuntime" | "createNativeModuleEntryBridge"
>;
type StaticEntriesProjectPolicyModule = Pick<
  typeof import("../../packages/hesperia/dist/runtime/project-policy.js"),
  "projectPolicyFor" | "projectPolicyForDefinition"
>;

function hasStaticEntriesRuntimeFunctions(value: unknown, names: readonly string[]): boolean {
  if (typeof value !== "object" || value === null) return false;

  return names.every((name) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);

    return (
      descriptor !== undefined && "value" in descriptor && typeof descriptor.value === "function"
    );
  });
}

function isStaticEntriesPublicRuntimeModule(
  value: unknown,
): value is StaticEntriesPublicRuntimeModule {
  return hasStaticEntriesRuntimeFunctions(value, ["createNativeModuleRuntime", "projectPolicyFor"]);
}
function isStaticEntriesNativeOwnerModule(value: unknown): value is StaticEntriesNativeOwnerModule {
  return hasStaticEntriesRuntimeFunctions(value, [
    "createNativeModuleRuntime",
    "createNativeModuleEntryBridge",
  ]);
}
function isStaticEntriesProjectPolicyModule(
  value: unknown,
): value is StaticEntriesProjectPolicyModule {
  return hasStaticEntriesRuntimeFunctions(value, [
    "projectPolicyFor",
    "projectPolicyForDefinition",
  ]);
}

async function loadStaticEntriesRuntimeModules() {
  const hostingModule = new URL("../../packages/hosting/src/static-entries.ts", import.meta.url);
  const runtimeSpecifier = import.meta.resolve("hesperia/runtime", fileURLToPath(hostingModule));
  const runtimeEntry = new URL(runtimeSpecifier);

  if (runtimeEntry.protocol !== "file:" || !runtimeEntry.pathname.endsWith("/runtime/index.js"))
    throw new TypeError(
      "Static entries fixtures require the active Hesperia Runtime package entry",
    );

  const publicRuntimeValue: unknown = await import(runtimeSpecifier);
  const nativeOwnerValue: unknown = await import(new URL("native-owner.js", runtimeEntry).href);
  const projectPolicyValue: unknown = await import(new URL("project-policy.js", runtimeEntry).href);

  if (!isStaticEntriesPublicRuntimeModule(publicRuntimeValue))
    throw new TypeError(
      "Static entries fixtures could not load the Hosting-selected Runtime entry",
    );

  if (!isStaticEntriesNativeOwnerModule(nativeOwnerValue))
    throw new TypeError("Static entries fixtures could not load the Hosting-selected native owner");

  if (!isStaticEntriesProjectPolicyModule(projectPolicyValue))
    throw new TypeError(
      "Static entries fixtures could not load the Hosting-selected project policy",
    );

  if (
    nativeOwnerValue.createNativeModuleRuntime !== publicRuntimeValue.createNativeModuleRuntime ||
    projectPolicyValue.projectPolicyFor !== publicRuntimeValue.projectPolicyFor
  )
    throw new TypeError(
      "Static entries fixtures did not join the Hosting-selected Runtime modules",
    );

  return {
    createNativeModuleEntryBridge: nativeOwnerValue.createNativeModuleEntryBridge,
    projectPolicyForDefinition: projectPolicyValue.projectPolicyForDefinition,
  };
}

type PromiseOutcome =
  | { readonly kind: "fulfilled" }
  | { readonly kind: "rejected"; readonly reason: unknown };

function deferred<T>() {
  let resolveOriginal: ((value: T | PromiseLike<T>) => void) | undefined;
  let rejectOriginal: ((reason: unknown) => void) | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolveOriginal = resolve;
    rejectOriginal = (reason: unknown) => reject(reason);
  });

  return {
    promise,
    resolve(value: T | PromiseLike<T>): void {
      if (!resolveOriginal) throw new Error("The deferred Promise has no resolver");

      resolveOriginal(value);
    },
    reject(reason: unknown): void {
      if (!rejectOriginal) throw new Error("The deferred Promise has no rejecter");

      rejectOriginal(reason);
    },
  };
}

function observePromise(promise: Promise<unknown>): Promise<PromiseOutcome> {
  return promise.then(
    (): PromiseOutcome => Object.freeze({ kind: "fulfilled" }),
    (reason: unknown): PromiseOutcome => Object.freeze({ kind: "rejected", reason }),
  );
}

function trackSettlement(promise: Promise<unknown>) {
  let settled = false;
  const markSettled = () => {
    settled = true;
  };

  void promise.then(markSettled, markSettled);

  return () => settled;
}

function containsReason(value: unknown, expected: unknown): boolean {
  if (Object.is(value, expected)) return true;
  if (value === null || typeof value !== "object") return false;

  const cause = Object.getOwnPropertyDescriptor(value, "cause");

  if (cause && "value" in cause && containsReason(cause.value, expected)) return true;
  if (!(value instanceof AggregateError)) return false;

  const errors = Object.getOwnPropertyDescriptor(value, "errors");

  if (!errors || !("value" in errors) || !Array.isArray(errors.value)) return false;

  const nestedErrors: readonly unknown[] = errors.value;

  for (const nested of nestedErrors) if (containsReason(nested, expected)) return true;

  return false;
}

function createClosureBindings(buildIdentity: string): ClosedClosureBindingsV1 {
  const digest = "sha256-" + "0".repeat(64);
  const serverClosure: ClosedClosureBindingV2 = {
    version: 2,
    buildIdentity,
    target: "server",
    evidenceRef: "static-entries-server",
    resolverGraphDigest: digest,
  };
  const resumeClosure: ClosedClosureBindingV2 = {
    version: 2,
    buildIdentity,
    target: "resume",
    evidenceRef: "static-entries-resume",
    resolverGraphDigest: digest,
  };

  Object.freeze(serverClosure);
  Object.freeze(resumeClosure);

  const bindings: ClosedClosureBindingsV1 = {
    version: 1,
    buildIdentity,
    serverClosure,
    resumeClosure,
  };

  return Object.freeze(bindings);
}

async function createEntriesFixture(
  createCallback: (requestScope: AsyncLocalStorage<object>) => FilesystemStaticEntriesCallbackV1,
  projectPolicy?: FilesystemStaticEntriesEntryInputV1["projectPolicy"],
  routeSettings?: Pick<
    FilesystemStaticEntriesRouteConfigurationV1,
    "freshness" | "staleRetentionMs"
  >,
) {
  const runtimeModules = await loadStaticEntriesRuntimeModules();
  const selectedProjectPolicy =
    projectPolicy === undefined
      ? runtimeModules.projectPolicyForDefinition(() => undefined)
      : projectPolicy;
  const buildIdentity = "static-entries-test-build";
  const requestScope = new AsyncLocalStorage<object>();
  const entriesCallback = createCallback(requestScope);
  const routeConfiguration: FilesystemStaticEntriesRouteConfigurationV1 = {
    entries: entriesCallback,
    ...routeSettings,
  };
  const routeImporterNamespace: FilesystemStaticEntriesImporterNamespaceV1 = {
    entries: entriesCallback,
  };
  const routeNamespace: FilesystemStaticEntriesRouteNamespaceV1 = {
    default: routeConfiguration,
  };
  const maxBoundaryCount = 1;
  const bridge = runtimeModules.createNativeModuleEntryBridge(buildIdentity);

  bridge.admitRequestScope(() => requestScope);
  bridge.admitClosureBindings(createClosureBindings(buildIdentity));
  Object.freeze(routeConfiguration);
  Object.freeze(routeImporterNamespace);
  Object.freeze(routeNamespace);

  const deferredInput: Omit<
    FilesystemStaticEntriesEntryInputV1,
    "nativeRuntime" | "moduleCustody" | "closureBindings"
  > = Object.freeze({
    buildIdentity,
    projectPolicy: selectedProjectPolicy,
    maxBoundaryCount,
    routeImporterNamespace,
    routeNamespace,
  });
  const entry = await bridge.createEntry(
    () => Promise.resolve(deferredInput),
    bridge.entryCapability,
    async (input, closureBindings) => {
      const createdEntry = createFilesystemStaticEntriesEntry({
        ...input,
        nativeRuntime: bridge.nativeRuntime,
        moduleCustody: bridge.moduleCustody,
        closureBindings,
      });

      return {
        entry: createdEntry,
        companion: filesystemStaticEntriesEntryOwner(createdEntry),
      };
    },
  );
  const owner = filesystemStaticEntriesEntryOwner(entry);
  const callbackSource = filesystemStaticEntriesCallbackSource(entry);

  return {
    buildIdentity,
    bridge,
    callbackSource,
    entry,
    maxBoundaryCount,
    owner,
    projectPolicy: selectedProjectPolicy,
    requestScope,
    routeConfiguration,
    routeImporterNamespace,
    routeNamespace,
  };
}

async function closeEntriesFixture(
  fixture: Awaited<ReturnType<typeof createEntriesFixture>>,
  expectedNativeDrainReasons: readonly unknown[] = [],
): Promise<void> {
  fixture.owner.beginClose();
  await fixture.owner.drain();
  fixture.bridge.nativeRuntime.beginClose();
  const drain = await observePromise(fixture.bridge.nativeRuntime.drain());

  if (expectedNativeDrainReasons.length === 0) {
    if (drain.kind === "rejected") throw drain.reason;

    return;
  }

  if (drain.kind !== "rejected")
    throw new Error("The expected Native drain failures were not retained");

  for (const reason of expectedNativeDrainReasons)
    if (!containsReason(drain.reason, reason))
      throw new Error("The Native drain omitted an expected cleanup failure");
}

function startOperationWithSession(
  fixture: Awaited<ReturnType<typeof createEntriesFixture>>,
  onSession: (session: ServerRenderSession) => void,
) {
  const execution = fixture.bridge.nativeRuntime.beginStaticBuildExecution(fixture.entry);
  const lifetime =
    fixture.bridge.nativeRuntime.acquireExecutionServerRenderSessionLifetime(execution);

  return fixture.bridge.nativeRuntime.runServerExecution(execution, (executionContext) => {
    expect(executionContext.execution).toBe(execution);
    expect(executionContext.actual.binding).toBeUndefined();

    const session = lifetime.create("static-entries-test-session", {
      executionContext: executionContext.policyContext,
      projectPolicy: fixture.projectPolicy,
      maxBoundaryCount: fixture.maxBoundaryCount,
    });

    onSession(session);

    return createFilesystemStaticEntriesOperation(
      fixture.entry,
      fixture.callbackSource.entriesCallback,
      session,
      lifetime,
    );
  });
}

test("static entries preserves the callback Promise and fences a pending operation during early close", async () => {
  const rows = Object.freeze([{ slug: "current" }]);
  const returned = deferred<readonly { readonly slug: string }[]>();
  let callbackCount = 0;
  let callbackScope: object | undefined;
  const fixture = await createEntriesFixture(
    (requestScope) => () => {
      callbackCount++;
      callbackScope = requestScope.getStore();

      return returned.promise;
    },
    undefined,
    { freshness: "retain", staleRetentionMs: 5000 },
  );

  try {
    const outerContext = Object.freeze({});
    const operation = fixture.requestScope.run(outerContext, () =>
      startFilesystemStaticEntries(fixture.entry, fixture.callbackSource.entriesCallback),
    );

    expect(operation.result).toBe(returned.promise);
    expect(callbackCount).toBe(1);
    expect(callbackScope).not.toBeUndefined();
    expect(callbackScope).not.toBe(outerContext);
    expect(fixture.callbackSource.routeImporterNamespace).toBe(fixture.routeImporterNamespace);
    expect(fixture.callbackSource.routeNamespace).toBe(fixture.routeNamespace);
    expect(fixture.callbackSource.routeConfiguration).toBe(fixture.routeConfiguration);
    expect(fixture.callbackSource.entriesCallback).toBe(fixture.routeImporterNamespace.entries);
    expect(fixture.callbackSource.routeSettings).toStrictEqual({
      freshness: "retain",
      staleRetentionMs: 5000,
    });
    expect(Object.isFrozen(fixture.callbackSource.routeSettings)).toBe(true);

    fixture.owner.beginClose();
    fixture.bridge.nativeRuntime.beginClose();
    const drain = fixture.owner.drain();
    const nativeDrain = observePromise(fixture.bridge.nativeRuntime.drain());
    let drained = false;
    let nativeDrained = false;

    void drain.then(() => {
      drained = true;
    });
    void nativeDrain.then(() => {
      nativeDrained = true;
    });
    await Promise.resolve();

    expect(drained).toBe(false);
    expect(nativeDrained).toBe(false);
    expect(() =>
      startFilesystemStaticEntries(fixture.entry, fixture.callbackSource.entriesCallback),
    ).toThrow(TypeError);
    expect(callbackCount).toBe(1);

    returned.resolve(rows);

    const settlement = await operation.settled;

    expect(settlement.callback.kind).toBe("fulfilled");
    expect(settlement.disposal.kind).toBe("fulfilled");
    expect(await operation.result).toBe(rows);

    await operation.retired;
    await drain;
    expect(drained).toBe(true);
    expect((await nativeDrain).kind).toBe("fulfilled");
  } finally {
    returned.resolve(rows);
    await closeEntriesFixture(fixture);
  }
}, 20_000);

test("static entries observes the original callback Promise when its own then method changes", async () => {
  const rows = Object.freeze(["row"]);
  const returned = Promise.resolve(rows);
  const fixture = await createEntriesFixture(() => () => {
    // oxlint-disable-next-line unicorn/no-thenable -- This test changes a genuine Promise's then method.
    Object.defineProperty(returned, "then", {
      configurable: true,
      writable: true,
      value: (): never => {
        throw new Error("the callback changed its Promise then method");
      },
    });

    return returned;
  });

  try {
    const operation = startFilesystemStaticEntries(
      fixture.entry,
      fixture.callbackSource.entriesCallback,
    );

    expect(operation.result).toBe(returned);
    const settlement = await operation.settled;

    expect(settlement.callback.kind).toBe("fulfilled");
    expect(settlement.disposal.kind).toBe("fulfilled");
    await operation.retired;
  } finally {
    await closeEntriesFixture(fixture);
  }
}, 20_000);

test("rejected callback still joins a held failing Host cleanup after synchronous disposal fails", async () => {
  const callbackFailure = new Error("entries callback rejected");
  const cleanupFailure = new Error("Host owner cleanup rejected");
  const disposalFailure = new Error("Host owner synchronous cleanup failed");
  const returned = deferred<readonly string[]>();
  const cleanup = deferred<void>();
  let cleanupStarted = false;
  const fixture = await createEntriesFixture(() => () => returned.promise);

  try {
    const operation = startOperationWithSession(fixture, (session) => {
      session.owner.onCleanup(() => {
        throw disposalFailure;
      });
      session.owner.onCleanup(() => {
        cleanupStarted = true;

        return cleanup.promise;
      });
    });
    const originalResult = operation.result;
    const originalRetirement = observePromise(operation.retired);
    const retired = trackSettlement(operation.retired);

    expect(originalResult).toBe(returned.promise);

    fixture.owner.beginClose();
    const entryDrain = fixture.owner.drain();
    const drained = trackSettlement(entryDrain);

    returned.reject(callbackFailure);

    const callbackOutcome = await observePromise(originalResult);
    const settlement = await operation.settled;

    expect(callbackOutcome.kind).toBe("rejected");

    if (callbackOutcome.kind === "rejected") expect(callbackOutcome.reason).toBe(callbackFailure);

    expect(settlement.callback.kind).toBe("rejected");

    if (settlement.callback.kind === "rejected")
      expect(settlement.callback.reason).toBe(callbackFailure);

    expect(settlement.disposal.kind).toBe("rejected");

    if (settlement.disposal.kind === "rejected")
      expect(containsReason(settlement.disposal.reason, disposalFailure)).toBe(true);

    expect(cleanupStarted).toBe(true);
    await Promise.resolve();
    expect(retired()).toBe(false);
    expect(drained()).toBe(false);

    cleanup.reject(cleanupFailure);

    const retirementOutcome = await originalRetirement;

    expect(retirementOutcome.kind).toBe("rejected");

    if (retirementOutcome.kind === "rejected") {
      expect(containsReason(retirementOutcome.reason, cleanupFailure)).toBe(true);
      expect(containsReason(retirementOutcome.reason, disposalFailure)).toBe(true);
      expect(containsReason(retirementOutcome.reason, callbackFailure)).toBe(false);
    }

    await entryDrain;
    fixture.bridge.nativeRuntime.beginClose();
    const drain = await observePromise(fixture.bridge.nativeRuntime.drain());

    expect(drain.kind).toBe("rejected");

    if (drain.kind === "rejected") {
      expect(containsReason(drain.reason, cleanupFailure)).toBe(true);
      expect(containsReason(drain.reason, disposalFailure)).toBe(true);
      expect(containsReason(drain.reason, callbackFailure)).toBe(false);
    }
  } finally {
    returned.reject(callbackFailure);
    cleanup.reject(cleanupFailure);
    await closeEntriesFixture(fixture, [cleanupFailure, disposalFailure]);
  }
}, 20_000);

test("a callback rejection alone leaves Host retirement and Native drain successful", async () => {
  const failure = new Error("entries callback rejected without cleanup failures");
  const returned = deferred<readonly string[]>();
  const fixture = await createEntriesFixture(() => () => returned.promise);

  try {
    const operation = startFilesystemStaticEntries(
      fixture.entry,
      fixture.callbackSource.entriesCallback,
    );

    expect(operation.result).toBe(returned.promise);
    returned.reject(failure);
    await expect(operation.result).rejects.toBe(failure);

    const settlement = await operation.settled;

    expect(settlement.callback.kind).toBe("rejected");

    if (settlement.callback.kind === "rejected") expect(settlement.callback.reason).toBe(failure);

    expect(settlement.disposal.kind).toBe("fulfilled");
    await operation.retired;
  } finally {
    returned.reject(failure);
    await closeEntriesFixture(fixture);
  }
}, 20_000);

test("expected callback identity is checked before Native execution", async () => {
  const returned = Promise.resolve(Object.freeze(["slug"]));
  let callbackCount = 0;
  const fixture = await createEntriesFixture(() => () => {
    callbackCount++;

    return returned;
  });

  try {
    const wrongCallback: FilesystemStaticEntriesCallbackV1 = () => Promise.resolve([]);

    expect(() => startFilesystemStaticEntries(fixture.entry, wrongCallback)).toThrow(TypeError);
    expect(callbackCount).toBe(0);

    const operation = startFilesystemStaticEntries(
      fixture.entry,
      fixture.callbackSource.entriesCallback,
    );

    expect(operation.result).toBe(returned);
    expect(callbackCount).toBe(1);

    await operation.settled;
    await operation.retired;
  } finally {
    await closeEntriesFixture(fixture);
  }
}, 20_000);

test("synchronous entries callback throws use Native failed-start retirement", async () => {
  const invocationFailure = new Error("entries callback threw synchronously");
  let callbackCount = 0;
  const fixture = await createEntriesFixture(() => () => {
    callbackCount++;

    throw invocationFailure;
  });

  try {
    let caught: unknown;

    try {
      startFilesystemStaticEntries(fixture.entry, fixture.callbackSource.entriesCallback);
    } catch (reason) {
      caught = reason;
    }

    expect(caught).toBe(invocationFailure);
    expect(callbackCount).toBe(1);
  } finally {
    await closeEntriesFixture(fixture);
  }
}, 20_000);

test("a synchronous throw escapes while Native waits for failed-start cleanup", async () => {
  const invocationFailure = new Error("entries callback threw before returning a Promise");
  const cleanupFailure = new Error("failed-start cleanup rejected");
  const cleanup = deferred<void>();
  let cleanupStarted = false;
  const fixture = await createEntriesFixture(() => () => {
    throw invocationFailure;
  });

  try {
    let caught: unknown;

    try {
      startOperationWithSession(fixture, (session) => {
        session.owner.onCleanup(() => {
          cleanupStarted = true;

          return cleanup.promise;
        });
      });
    } catch (reason) {
      caught = reason;
    }

    expect(caught).toBe(invocationFailure);
    fixture.owner.beginClose();
    fixture.bridge.nativeRuntime.beginClose();
    const nativeDrain = fixture.bridge.nativeRuntime.drain();
    const outcome = observePromise(nativeDrain);
    const drained = trackSettlement(nativeDrain);

    await fixture.owner.drain();
    expect(cleanupStarted).toBe(true);
    expect(drained()).toBe(false);
    cleanup.reject(cleanupFailure);
    const result = await outcome;

    expect(result.kind).toBe("rejected");

    if (result.kind === "rejected") {
      expect(containsReason(result.reason, cleanupFailure)).toBe(true);
      expect(containsReason(result.reason, invocationFailure)).toBe(false);
    }
  } finally {
    cleanup.reject(cleanupFailure);
    await closeEntriesFixture(fixture, [cleanupFailure]);
  }
}, 20_000);

test("Host construction failure retains its original cause through Native partial retirement", async () => {
  const runtimeModules = await loadStaticEntriesRuntimeModules();
  const builtinPolicy = runtimeModules.projectPolicyForDefinition(() => undefined);
  let policyGetterReads = 0;
  let callbackCount = 0;
  const invalidPolicy: FilesystemStaticEntriesEntryInputV1["projectPolicy"] = Object.freeze({
    get allowUnsafeEmbed(): boolean {
      policyGetterReads++;

      return false;
    },
    channelDefaults: builtinPolicy.channelDefaults,
  });
  const fixture = await createEntriesFixture(
    () => () => {
      callbackCount++;

      return Promise.resolve([]);
    },
    invalidPolicy,
  );
  let constructionFailure: { readonly reason: unknown } | undefined;

  try {
    try {
      startFilesystemStaticEntries(fixture.entry, fixture.callbackSource.entriesCallback);
    } catch (reason) {
      constructionFailure = { reason };
    }

    if (!constructionFailure)
      throw new Error("The invalid Host policy did not reject construction");

    expect(constructionFailure.reason).toMatchObject({ kind: "project-policy-value" });
    expect(policyGetterReads).toBe(0);
    expect(callbackCount).toBe(0);
  } finally {
    await closeEntriesFixture(fixture, constructionFailure ? [constructionFailure.reason] : []);
  }
}, 20_000);
