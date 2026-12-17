import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";
import type { NativeModuleRuntimeV1, StaticProviderCommandMap } from "hesperia/runtime";
import { StaticDurableAuthorityPort } from "../../packages/hosting/src/static-authority.ts";
import { ConfiguredProviderJobReceiver } from "../../packages/hosting/src/static-provider-job.ts";

type NativeOwnerModule = Pick<
  typeof import("../../packages/hesperia/dist/runtime/native-owner.js"),
  "createNativeModuleRuntime" | "createNativeModuleEntryBridge"
>;
type RuntimeModule = Pick<typeof import("hesperia/runtime"), "createNativeModuleRuntime">;
type Configuration = Parameters<NativeModuleRuntimeV1["issueConfiguredProviderInstallation"]>[2];
type Driver = Parameters<NativeModuleRuntimeV1["issueConfiguredProviderInstallation"]>[3];
type ReadResult = StaticProviderCommandMap["authorityRead"]["result"];

function hasFunction(value: unknown, name: string): boolean {
  if (typeof value !== "object" || value === null) return false;
  const field = Object.getOwnPropertyDescriptor(value, name);

  return field !== undefined && "value" in field && typeof field.value === "function";
}

function isNativeOwnerModule(value: unknown): value is NativeOwnerModule {
  return (
    hasFunction(value, "createNativeModuleRuntime") &&
    hasFunction(value, "createNativeModuleEntryBridge")
  );
}

function isRuntimeModule(value: unknown): value is RuntimeModule {
  return hasFunction(value, "createNativeModuleRuntime");
}

function withDeadline<T>(original: Promise<T>, description: string): Promise<T> {
  let timer!: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${description} did not settle`)), 3_000);
  });

  return Promise.race([original, deadline]).finally(() => clearTimeout(timer));
}

test("Hosting provider jobs retain pending alarm work and retire a failed admission", async () => {
  const hostingSource = new URL("../../packages/hosting/src/static-authority.ts", import.meta.url);
  const runtimeSpecifier = import.meta.resolve("hesperia/runtime", fileURLToPath(hostingSource));
  const runtimeEntry = new URL(runtimeSpecifier);

  if (runtimeEntry.protocol !== "file:" || !runtimeEntry.pathname.endsWith("/runtime/index.js"))
    throw new TypeError("The Hosting receiver control requires its selected Runtime entry");

  const runtime: unknown = await import(runtimeSpecifier);
  const nativeOwner: unknown = await import(new URL("native-owner.js", runtimeEntry).href);

  if (
    !isRuntimeModule(runtime) ||
    !isNativeOwnerModule(nativeOwner) ||
    runtime.createNativeModuleRuntime !== nativeOwner.createNativeModuleRuntime
  )
    throw new TypeError("The receiver and physical owner must use the same Runtime instance");

  const configuration: Configuration = Object.freeze({
    schemaVersion: 1,
    applicationId: "hosting-provider-job-admission",
    publicationId: "publication",
    partitionId: "partition",
    publicationRevision: "revision",
    resources: Object.freeze({
      provider: "cloudflare",
      accountId: "account",
      workerName: "worker",
      durableObjectClassName: "Authority",
      durableObjectNamespaceId: "namespace",
      r2BucketName: "bucket",
    }),
  });
  const read = Promise.withResolvers<ReadResult>();
  let actualQuery: StaticProviderCommandMap["authorityRead"]["input"]["plan"]["query"] | undefined;
  let authorityReads = 0;
  const unused = (): never => {
    throw new Error("Unexpected provider command");
  };
  const driver: Driver = Object.freeze({
    configuration,
    authorityRead(input: StaticProviderCommandMap["authorityRead"]["input"]) {
      authorityReads++;
      actualQuery = input.plan.query;
      return read.promise;
    },
    authorityTransition: unused,
    admitOperation: unused,
    payloadWrite: unused,
    payloadRead: unused,
    queueSend: unused,
    deliveryFinish: unused,
    doAlarmTransaction: unused,
    artifactUpload: unused,
    providerPurge: unused,
  });
  const bridge = nativeOwner.createNativeModuleEntryBridge("hosting-provider-job-admission");

  bridge.admitRequestScope(() => new AsyncLocalStorage<object>());
  const construction = bridge.nativeRuntime.consumeEntryCapability(bridge.entryCapability);
  const entry = Object.freeze({ buildIdentity: "hosting-provider-job-admission" });

  bridge.nativeRuntime.completeEntryConstruction(
    construction,
    entry,
    Object.freeze({
      version: 1,
      entry,
      buildIdentity: "hosting-provider-job-admission",
      beginClose() {},
      drain: () => Promise.resolve(),
    }),
  );
  const installation = bridge.nativeRuntime.issueConfiguredProviderInstallation(
    entry,
    bridge.moduleCustody,
    configuration,
    driver,
  );
  const binding = bridge.nativeRuntime.bindConfiguredProvider(
    entry,
    bridge.moduleCustody,
    installation,
  );
  const authority = new StaticDurableAuthorityPort(bridge.nativeRuntime, entry, configuration);
  const receiver = new ConfiguredProviderJobReceiver(
    bridge.nativeRuntime,
    authority,
    configuration,
  );
  const unavailable: ReadResult = { result: { kind: "unavailable" } };
  let primaryFailure: { readonly error: unknown } | undefined;
  let admissionRequest: Request | undefined;
  const cleanupFailures: unknown[] = [];

  try {
    const started = receiver.startCloudflareAlarm(entry, binding);

    if (started.kind !== "started")
      throw new Error("The actual provider job did not start", { cause: started.cause });

    expect(actualQuery).toEqual({ kind: "publication-revision", scopeKey: authority.scopeKey });
    let resultSettled = false;
    let childSettled = false;

    void started.operation.result.then(
      () => {
        resultSettled = true;
      },
      () => {
        resultSettled = true;
      },
    );
    void started.executionRetired.then(
      () => {
        childSettled = true;
      },
      () => {
        childSettled = true;
      },
    );
    await Promise.resolve();
    expect(resultSettled).toBe(false);
    expect(childSettled).toBe(false);
    read.resolve(unavailable);
    expect(await withDeadline(started.operation.result, "provider job result")).toEqual({
      kind: "retry-alarm",
      reason: "unavailable",
    });
    await withDeadline(started.operation.settled, "provider job settlement");
    await withDeadline(started.operation.retired, "provider job retirement");
    await withDeadline(started.executionRetired, "provider child retirement");

    const listenerFailure = new Error("original admission abort-listener failure");

    admissionRequest = new Request(
      "https://hesperia.internal/__hesperia/static-generation-admission",
      { method: "POST", headers: { "content-length": "2" }, body: "{}" },
    );
    let listenerCalls = 0;

    Object.defineProperty(admissionRequest.signal, "addEventListener", {
      configurable: true,
      value: () => {
        listenerCalls++;
        throw listenerFailure;
      },
    });
    const readsBeforeAdmission = authorityReads;
    const failed = receiver.startCloudflareStaticAdmission(entry, binding, admissionRequest);

    expect(failed.kind).toBe("producer-threw");

    if (failed.kind !== "producer-threw")
      throw new Error("The fixed admission producer did not preserve its start failure");

    expect(failed.cause).toBe(listenerFailure);
    expect(listenerCalls).toBe(1);
    expect(authorityReads).toBe(readsBeforeAdmission);
    await withDeadline(failed.executionRetired, "failed admission execution and Owner retirement");
    await withDeadline(
      admissionRequest.body!.cancel(listenerFailure),
      "failed admission body cleanup",
    );
    bridge.nativeRuntime.beginClose();
    await withDeadline(bridge.nativeRuntime.drain(), "provider module retirement");
  } catch (error) {
    primaryFailure = { error };
  } finally {
    try {
      if (admissionRequest?.body && !admissionRequest.body.locked)
        await withDeadline(admissionRequest.body.cancel(), "admission test body cleanup");
    } catch (error) {
      cleanupFailures.push(error);
    }

    try {
      read.resolve(unavailable);
    } catch (error) {
      cleanupFailures.push(error);
    }

    try {
      bridge.nativeRuntime.beginClose();
    } catch (error) {
      cleanupFailures.push(error);
    }

    try {
      await withDeadline(
        bridge.nativeRuntime.drain().then(
          () => undefined,
          () => undefined,
        ),
        "provider test cleanup",
      );
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  if (primaryFailure && cleanupFailures.length)
    throw new AggregateError(
      [primaryFailure.error, ...cleanupFailures],
      "Provider job control and cleanup failed",
    );

  if (primaryFailure) throw primaryFailure.error;
  if (cleanupFailures.length === 1) throw cleanupFailures[0];

  if (cleanupFailures.length > 1)
    throw new AggregateError(cleanupFailures, "Provider job cleanup failed");
}, 20_000);
