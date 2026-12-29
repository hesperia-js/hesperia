import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";
import {
  staticAuthorityPayloadCodec,
  type NativeModuleRuntimeV1,
  type StaticProviderCommandMap,
} from "hesperia/runtime";
import { StaticDurableAuthorityPort } from "../../packages/hosting/src/static-authority.ts";

type NativeOwnerModule = Pick<
  typeof import("../../packages/hesperia/dist/runtime/native-owner.js"),
  "createNativeModuleRuntime" | "createNativeModuleEntryBridge"
>;
type RuntimeModule = Pick<typeof import("hesperia/runtime"), "createNativeModuleRuntime">;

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

function withDeadline<T>(promise: Promise<T>, description: string): Promise<T> {
  let timer!: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${description} did not settle`)), 3_000);
  });

  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

test("static generation admission accepts only the minimized canonical row request", () => {
  const request = {
    version: 1,
    buildIdentity: "build",
    renderIdentity: "render",
    routeTreeIdentity: "tree",
    routeId: "page",
    routeNodeId: "page-node",
    routeAncestorIds: ["root", "page-node"],
    canonicalPathname: "/docs",
    variantId: "variant",
    rowGraph: [["null"], []],
  } as const;

  expect(staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1(request)).toEqual(
    request,
  );
  expect(
    staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1({
      ...request,
      requestUrl: "https://example.test/docs?token=private",
    }),
  ).toBeUndefined();
  expect(
    staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1({
      ...request,
      query: "token=private",
    }),
  ).toBeUndefined();

  for (const canonicalPathname of [
    "//example.test/docs",
    "/docs?token=private",
    "/docs#fragment",
    "/docs\\admin",
    "/docs/%2fadmin",
    "/docs/../admin",
  ])
    expect(
      staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1({
        ...request,
        canonicalPathname,
      }),
    ).toBeUndefined();

  expect(
    staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1({
      ...request,
      rowGraph: [["bigint", 1], []],
    }),
  ).toBeUndefined();
});

test("history inspection retains the plan actually sent to the configured provider", async () => {
  const hostingSource = new URL("../../packages/hosting/src/static-authority.ts", import.meta.url);
  const runtimeSpecifier = import.meta.resolve("hesperia/runtime", fileURLToPath(hostingSource));
  const runtimeEntry = new URL(runtimeSpecifier);

  if (runtimeEntry.protocol !== "file:" || !runtimeEntry.pathname.endsWith("/runtime/index.js"))
    throw new TypeError("History custody requires the Hosting-selected Runtime entry");

  const runtime: unknown = await import(runtimeSpecifier);
  const nativeOwner: unknown = await import(new URL("native-owner.js", runtimeEntry).href);

  if (
    !isRuntimeModule(runtime) ||
    !isNativeOwnerModule(nativeOwner) ||
    runtime.createNativeModuleRuntime !== nativeOwner.createNativeModuleRuntime
  )
    throw new TypeError("History custody requires the same Runtime and native owner");

  type Configuration = Parameters<NativeModuleRuntimeV1["issueConfiguredProviderInstallation"]>[2];
  type Driver = Parameters<NativeModuleRuntimeV1["issueConfiguredProviderInstallation"]>[3];
  type PayloadResult = StaticProviderCommandMap["payloadRead"]["result"];
  const configuration: Configuration = Object.freeze({
    schemaVersion: 1,
    applicationId: "history-custody",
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
  let resolveRead!: (result: PayloadResult) => void;
  const originalRead = new Promise<PayloadResult>((resolve) => {
    resolveRead = resolve;
  });
  let observedPlan: StaticProviderCommandMap["payloadRead"]["input"]["plan"] | undefined;
  const unused = (): never => {
    throw new Error("Unexpected provider command");
  };
  const driver: Driver = Object.freeze({
    configuration,
    authorityRead: unused,
    authorityTransition: unused,
    admitOperation: unused,
    payloadWrite: unused,
    payloadRead(input: StaticProviderCommandMap["payloadRead"]["input"]) {
      observedPlan = input.plan;
      return originalRead;
    },
    queueSend: unused,
    deliveryFinish: unused,
    doAlarmTransaction: unused,
    artifactUpload: unused,
    providerPurge: unused,
  });

  const bridge = nativeOwner.createNativeModuleEntryBridge("history-custody-build");

  bridge.admitRequestScope(() => new AsyncLocalStorage<object>());
  const construction = bridge.nativeRuntime.consumeEntryCapability(bridge.entryCapability);
  const entry = Object.freeze({ buildIdentity: "history-custody-build" });
  const companion = Object.freeze({
    version: 1,
    entry,
    buildIdentity: "history-custody-build",
    beginClose() {},
    drain: () => Promise.resolve(),
  });

  bridge.nativeRuntime.completeEntryConstruction(construction, entry, companion);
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
  const plan: { phase: "inspect-commit-plan"; scopeKey: string; commitAttemptId: string } = {
    phase: "inspect-commit-plan",
    scopeKey: authority.scopeKey,
    commitAttemptId: "original",
  };
  const response: PayloadResult = { result: { kind: "absent" } };
  let failure: { readonly error: unknown } | undefined;
  let cleanupFailure: { readonly error: unknown } | undefined;

  try {
    const execution = bridge.nativeRuntime.beginProviderJobExecution(entry, binding);
    const operation = bridge.nativeRuntime.runServerExecution(execution, ({ actual }) => {
      const invocation = authority.readPayload(actual, plan);

      expect(observedPlan).toEqual({ ...plan });
      plan.commitAttemptId = "substituted";
      const checked = invocation.result.then(async (value) => {
        if (value.result.kind !== "absent") throw new Error("Expected the original absence result");
        const captured = await authority.captureCandidateHistoryPlan(
          actual,
          "original",
          value.result,
        );

        expect(captured).toEqual({ kind: "absent" });
        expect(Object.isFrozen(captured)).toBe(true);
        expect(
          await authority.captureCandidateHistoryPlan(actual, "substituted", value.result),
        ).toBeNull();
      });

      void checked.catch(() => undefined);
      return {
        result: checked,
        settled: checked.then(() => undefined),
        retired: invocation.retired,
      };
    });

    resolveRead(response);
    await operation.result;
    await operation.settled;
    await operation.retired;
  } catch (error) {
    failure = { error };
  } finally {
    try {
      resolveRead(response);
      bridge.nativeRuntime.beginClose();
      await withDeadline(bridge.nativeRuntime.drain(), "history custody cleanup");
    } catch (error) {
      cleanupFailure = { error };
    }
  }

  if (failure && cleanupFailure)
    throw new AggregateError(
      [failure.error, cleanupFailure.error],
      "History custody and cleanup failed",
    );

  if (failure) throw failure.error;
  if (cleanupFailure) throw cleanupFailure.error;
}, 20_000);
