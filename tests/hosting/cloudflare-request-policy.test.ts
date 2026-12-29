import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath } from "node:url";
import { expect, mock, test } from "bun:test";
import type { PayloadContentMap, PayloadKind } from "hesperia/runtime";

mock.module("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));

test("Worker authority reads recheck serving state and compare the request policy", async () => {
  const workerSource = new URL("../../packages/hosting-cloudflare/src/worker.ts", import.meta.url);
  const issuer = fileURLToPath(workerSource);
  const runtimeSpecifier = import.meta.resolve("hesperia/runtime", issuer);
  const providerSpecifier = import.meta.resolve(
    "@hesperia/hosting/internal/provider-runtime",
    issuer,
  );
  const hostingSpecifier = import.meta.resolve("@hesperia/hosting/internal", issuer);
  const runtimeUrl = new URL(runtimeSpecifier);
  const providerUrl = new URL(providerSpecifier);
  const hostingUrl = new URL(hostingSpecifier);
  const serverRequestUrl = new URL("../server-request.js", hostingUrl);

  if (
    runtimeUrl.protocol !== "file:" ||
    !runtimeUrl.pathname.endsWith("/runtime/index.js") ||
    providerUrl.protocol !== "file:" ||
    !providerUrl.pathname.endsWith("/internal/provider-runtime.js") ||
    hostingUrl.protocol !== "file:" ||
    !hostingUrl.pathname.endsWith("/internal/index.js") ||
    new URL(".", providerUrl).href !== new URL(".", hostingUrl).href ||
    import.meta.resolve("hesperia/runtime", fileURLToPath(providerUrl)) !== runtimeSpecifier ||
    import.meta.resolve("hesperia/runtime", fileURLToPath(hostingUrl)) !== runtimeSpecifier ||
    import.meta.resolve("hesperia/runtime", fileURLToPath(serverRequestUrl)) !== runtimeSpecifier
  )
    throw new TypeError(
      "Worker policy fixture requires the Worker's emitted Hosting and Runtime graph",
    );

  const runtime = (await import(runtimeSpecifier)) as typeof import("hesperia/runtime");
  const native = (await import(
    new URL("native-owner.js", runtimeUrl).href
  )) as typeof import("../../packages/hesperia/dist/runtime/native-owner.js");
  const policyRuntime = (await import(
    new URL("project-policy.js", runtimeUrl).href
  )) as typeof import("../../packages/hesperia/dist/runtime/project-policy.js");
  const provider = (await import(
    providerSpecifier
  )) as typeof import("../../packages/hosting/src/internal/provider-runtime.ts");
  const hosting = (await import(
    hostingSpecifier
  )) as typeof import("../../packages/hosting/src/internal/index.ts");
  const serverRequest = (await import(
    serverRequestUrl.href
  )) as typeof import("../../packages/hosting/src/server-request.ts");
  const { manifestRouteTreeIdentity } = (await import(
    new URL("../static-selection.js", hostingUrl).href
  )) as typeof import("../../packages/hosting/src/static-selection.ts");

  if (
    native.createNativeModuleRuntime !== runtime.createNativeModuleRuntime ||
    hosting.createFilesystemServerEntry !== serverRequest.createFilesystemServerEntry ||
    hosting.filesystemServerEntryOwner !== serverRequest.filesystemServerEntryOwner ||
    provider.captureFilesystemRequestRevisionPolicy !==
      serverRequest.captureFilesystemRequestRevisionPolicy
  )
    throw new TypeError("Worker policy fixture lost its shared emitted entry ownership");

  const { staticAuthorityPayloadCodec, staticAuthorityPolicy } = runtime;
  const {
    StaticDurableAuthorityPort,
    captureFilesystemRequestRevisionPolicy,
    captureStaticProjectPolicy,
  } = provider;
  const { captureStaticIdentityGraphV1, createFilesystemServerEntry, filesystemServerEntryOwner } =
    hosting;
  const { bindCloudflareWorkerReadProvider } = await import(workerSource.href);
  const buildIdentity = "worker-policy-build",
    renderIdentity = "worker-policy-render";
  const leaf = {
    id: "products",
    pattern: "/products",
    segments: [{ kind: "static" as const, value: "products" }],
    files: { page: "/src/products/+page.ts", route: "/src/products/+route.ts" },
    children: [],
  };
  const manifest = {
    root: { id: "root", pattern: "/", segments: [], files: {}, children: [leaf] },
    routes: [leaf],
  };
  const routeTreeIdentity = await manifestRouteTreeIdentity(manifest);
  const renderTarget = {
    producer: "ssg" as const,
    activation: "none" as const,
    delivery: "complete" as const,
    hydrationMismatch: "client-remount" as const,
  };
  const plans = [
    { version: 1 as const, routeId: "products", routeTreeIdentity, buildIdentity, renderTarget },
  ];
  const digest = "sha256-" + "0".repeat(64);
  const closures = Object.freeze({
    version: 1 as const,
    buildIdentity,
    serverClosure: Object.freeze({
      version: 2 as const,
      buildIdentity,
      target: "server" as const,
      evidenceRef: "server",
      resolverGraphDigest: digest,
    }),
    resumeClosure: Object.freeze({
      version: 2 as const,
      buildIdentity,
      target: "resume" as const,
      evidenceRef: "resume",
      resolverGraphDigest: digest,
    }),
  });
  const config = Object.freeze({
    schemaVersion: 1 as const,
    applicationId: "worker-policy-app",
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
  const budgets = Object.freeze({
    initialDeadlineMs: 1000,
    recoveryAttemptMs: 200,
    recoveryAdmissionRetentionMs: 3000,
    latestLookupGraceMs: 10,
  });
  const build = Object.freeze({
    kind: "build-observed" as const,
    version: 2 as const,
    configurationKind: "json" as const,
    configurationSourceDigest: "a".repeat(64),
    capture: Object.freeze({
      kind: "present" as const,
      value: Object.freeze({ deadlineMs: 42, publicationRetryLimit: 2, revalidateAfterMs: 4_000 }),
    }),
  });
  const project = captureStaticProjectPolicy(
    { freshness: "revoke", staleRetentionMs: 900 },
    build,
    { kind: "present", value: { regeneration: { publicationRetryLimit: 0 } } },
  );
  const modules = [
    {
      routeId: "products",
      kind: "route" as const,
      routeNamespace: {
        default: {
          freshness: "retain",
          staleRetentionMs: 700,
          regeneration: { deadlineMs: 60, revalidateAfterMs: false },
        },
      },
    },
  ];
  const bridge = native.createNativeModuleEntryBridge(buildIdentity);
  const scope = new AsyncLocalStorage<object>();

  bridge.admitRequestScope(() => scope);
  bridge.admitClosureBindings(closures);
  const entry = await bridge.createEntry(
    async () => ({}),
    bridge.entryCapability,
    async (_input, pair) => {
      const result = createFilesystemServerEntry({
        buildIdentity,
        manifest,
        plans: [],
        routeData: {
          renderIdentity,
          serverEntry: { path: "server/dispatcher.mjs", exportName: "default" },
        },
        routeHeaderPrograms: [{ routeId: "products", program: { version: 1, layers: [] } }],
        routeLoadPrograms: [{ routeId: "products", program: { version: 1, actions: [] } }],
        staticSelectionPlans: plans,
        staticSelectionRenderIdentity: renderIdentity,
        staticPolicyRouteModules: modules,
        closureBindings: pair,
        nativeRuntime: bridge.nativeRuntime,
        moduleCustody: bridge.moduleCustody,
        runRequestSessionLifetime: bridge.runRequestSessionLifetime,
        projectPolicy: policyRuntime.projectPolicyForDefinition(() => undefined),
        maxBoundaryCount: 1,
      });

      return { entry: result, companion: filesystemServerEntryOwner(result) };
    },
  );
  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(config);
  const requestInput = {
    entry,
    companion: bridge.nativeRuntime.ownerForEntry(entry),
    nativeRuntime: bridge.nativeRuntime,
    moduleCustody: bridge.moduleCustody,
    configuration: config,
    project,
    invalidationBudgets: budgets,
  };
  const local = await captureFilesystemRequestRevisionPolicy(requestInput);

  if (local.kind !== "captured") throw new Error("Expected the actual request-entry candidate");
  const passiveSelectionBytes = staticAuthorityPayloadCodec.canonicalBytes({
    domain: "hesperia-static-selection-plan/v1",
    version: 1,
    buildIdentity,
    renderIdentity,
    routeTreeIdentity,
    routeId: "products",
    renderTarget,
  });
  const rosterDigest = await staticAuthorityPayloadCodec.digestValue({
    domain: "hesperia-static-revision-roster/v1",
    version: 1,
    buildIdentity,
    renderIdentity,
    routeTreeIdentity,
    routes: [{ routeId: "products", passiveSelectionBytes }],
  });
  const policy = {
    version: 1 as const,
    scopeKey,
    applicationId: config.applicationId,
    publicationId: config.publicationId,
    partitionId: config.partitionId,
    revision: config.publicationRevision,
    buildIdentity,
    renderIdentity,
    routeTreeIdentity,
    rosterDigest,
    projectFreshness: "revoke" as const,
    projectStaleRetentionMs: 900,
    invalidationBudgets: budgets,
    invalidationFreshness: { mode: "revoke" as const },
    projectGenerationOverride: { kind: "present" as const, durationMs: 42 },
    projectRetryOverride: { kind: "present" as const, additionalAttempts: 0 },
    projectAgeSetting: { mode: "finite" as const, intervalMs: 4_000 },
    routes: [
      {
        routeId: "products",
        passiveSelectionBytes,
        freshness: "retain" as const,
        staleRetentionMs: 700,
        pageOverride: { kind: "present" as const, durationMs: 60 },
        resolved: { source: "page" as const, durationMs: 60 },
        pageRetryOverride: { kind: "absent" as const },
        resolvedRetry: { source: "project" as const, additionalAttempts: 0 },
        pageAgeSetting: { mode: "disabled" as const },
        resolvedAgePolicy: { mode: "disabled" as const },
      },
    ],
  };
  const capturedWithoutAge = Object.freeze({
    kind: "present" as const,
    value: Object.freeze({ deadlineMs: 42, publicationRetryLimit: 2 }),
  });
  const legacyBuild = {
    kind: "build-observed" as const,
    configurationKind: "json" as const,
    configurationSourceDigest: build.configurationSourceDigest,
    capture: capturedWithoutAge,
  };
  const ageCases = [
    {
      build: legacyBuild,
      override: { publicationRetryLimit: 0 },
      expected: undefined,
    },
    {
      build: { ...build, version: 2 as const, capture: capturedWithoutAge },
      override: { publicationRetryLimit: 0 },
      expected: { mode: "inherit" as const },
    },
    {
      build: { ...build, version: 1 as const, capture: capturedWithoutAge },
      override: { publicationRetryLimit: 0 },
      expected: undefined,
    },
    {
      build: {
        ...build,
        capture: {
          kind: "present" as const,
          value: { ...capturedWithoutAge.value, revalidateAfterMs: false as const },
        },
      },
      override: { publicationRetryLimit: 0 },
      expected: { mode: "disabled" as const },
    },
    {
      build: { ...build, version: 1 as const, capture: capturedWithoutAge },
      override: { publicationRetryLimit: 0, revalidateAfterMs: false as const },
      expected: { mode: "disabled" as const },
    },
    {
      build: { ...build, version: 1 as const, capture: capturedWithoutAge },
      override: { publicationRetryLimit: 0, revalidateAfterMs: 5_000 },
      expected: { mode: "finite" as const, intervalMs: 5_000 },
    },
  ];

  for (const ageCase of ageCases) {
    const project = captureStaticProjectPolicy(
      { freshness: "revoke", staleRetentionMs: 900 },
      ageCase.build,
      { kind: "present", value: { regeneration: ageCase.override } },
    );
    const result = await captureFilesystemRequestRevisionPolicy({ ...requestInput, project });

    if (ageCase.expected === undefined) {
      expect(result.kind).toBe("unavailable");
      continue;
    }

    if (result.kind !== "captured") throw new Error("Expected a proven age policy");
    const expected = await staticAuthorityPayloadCodec.encode("static-revision-policy", {
      ...policy,
      projectAgeSetting: ageCase.expected,
    });

    expect(result.digest).toBe(expected.digest);
  }

  const absentProject = captureStaticProjectPolicy(
    { freshness: "revoke", staleRetentionMs: 900 },
    { ...build, capture: { kind: "absent" } },
    { kind: "present", value: { regeneration: { publicationRetryLimit: 0 } } },
  );
  const absentResult = await captureFilesystemRequestRevisionPolicy({
    ...requestInput,
    project: absentProject,
  });

  if (absentResult.kind !== "captured") throw new Error("Expected a proven absent group");
  const absentExpected = await staticAuthorityPayloadCodec.encode("static-revision-policy", {
    ...policy,
    projectGenerationOverride: { kind: "absent" },
    projectAgeSetting: { mode: "inherit" },
  });

  expect(absentResult.digest).toBe(absentExpected.digest);

  const unavailableProject = captureStaticProjectPolicy(
    { freshness: "revoke", staleRetentionMs: 900 },
    { kind: "unavailable", version: 2 },
    { kind: "present", value: { regeneration: { revalidateAfterMs: false } } },
  );

  expect(
    (await captureFilesystemRequestRevisionPolicy({ ...requestInput, project: unavailableProject }))
      .kind,
  ).toBe("unavailable");

  const policyBytes = await staticAuthorityPayloadCodec.encode("static-revision-policy", policy);
  const policyRef = {
    kind: "static-revision-policy" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "static-revision-policy",
      policyBytes.digest,
    ),
    digest: policyBytes.digest,
    byteLength: policyBytes.bytes.byteLength,
  };

  expect(local.digest).toBe(policyRef.digest);
  const activation = {
    scopeKey,
    activatedIdentity: config.publicationRevision,
    previousActivation: null,
    sharedAuthorityVersion: 1,
    sourceEvidenceDigest: "sha256:" + "1".repeat(64),
    cloudflareVersionId: "fixture-version",
  };
  const activationBytes = await staticAuthorityPayloadCodec.encode(
    "shared-live-activation",
    activation,
  );
  const activationRef = {
    kind: "shared-live-activation" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "shared-live-activation",
      activationBytes.digest,
    ),
    digest: activationBytes.digest,
    byteLength: activationBytes.bytes.byteLength,
  };
  const transitionId = staticAuthorityPolicy.deriveStaticRevisionPolicyTransitionId(
    scopeKey,
    config.publicationRevision,
  );
  const commitAttemptId = staticAuthorityPolicy.deriveAuthorityCommitAttemptId(
    scopeKey,
    transitionId,
  );
  const sealed = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey,
    plan: {
      kind: "bind-static-revision-policy",
      transitionId,
      scopeKey,
      revision: config.publicationRevision,
      activationEvidence: activationRef,
      expectedAuthorityVersion: 1,
      expectedRevisionRowVersion: 1,
      expectedFence: 3,
      policy: policyRef,
      commitAttemptId,
    },
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });
  const receipt = {
    transitionId,
    commitAttemptId,
    plan: sealed.ref,
    exactPlanDigest: sealed.ref.digest,
    status: "applied" as const,
    resultingFence: 3,
    rowVersion: 1,
    operationId: null,
    candidateMutation: null,
  };
  const marker = {
    scopeKey,
    commitAttemptId,
    transitionId,
    plan: sealed.ref,
    exactPlanDigest: sealed.ref.digest,
    expectedConditionsDigest: sealed.content.expectedConditionsDigest,
    expectedFence: 3,
    status: "applied" as const,
    positiveReceipt: receipt,
    negativeReceipt: null,
    rowVersion: 1,
  };
  const revision = {
    scopeKey,
    currentRevision: config.publicationRevision,
    authorityVersion: 1,
    activationEvidence: activationRef,
    staticPolicy: { version: 1 as const, policy: policyRef, commitAttemptId },
    rowVersion: 2,
  };
  const objects = new Map<string, Uint8Array>([
    [activationRef.objectKey, activationBytes.bytes],
    [policyRef.objectKey, policyBytes.bytes],
    [sealed.ref.objectKey, sealed.bytes],
  ]);
  const store = async <K extends PayloadKind>(kind: K, content: PayloadContentMap[K]) => {
    const encoded = await staticAuthorityPayloadCodec.encode(kind, content);
    const ref = {
      kind,
      objectKey: staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, kind, encoded.digest),
      digest: encoded.digest,
      byteLength: encoded.bytes.byteLength,
    };

    objects.set(ref.objectKey, encoded.bytes);
    return ref;
  };
  const startedAt = { epochMs: 1000, observationId: "start" };
  const generatedAt = { epochMs: 1001, observationId: "generated" };
  const start = {
    scopeKey,
    publicationRevision: config.publicationRevision,
    generationId: "generation",
    generationOrdinal: 1,
    passId: "pass",
    attemptId: "attempt",
    variantId: "variant",
    variantVersion: 1,
    scopeFenceAtStart: 3,
    ageStalePolicy: { mode: "finite" as const, intervalMs: 1, source: "page" as const },
    oldOutputFreshness: { mode: "revoke" as const },
    pageId: "page",
    routeId: "products",
    routeNodeId: "products",
    routeAncestorIds: ["root", "products"],
    routeTreeIdentity,
    buildIdentity,
    startedAt,
  };
  const metadata = {
    version: 1 as const,
    bytes: new TextEncoder().encode("metadata"),
    generatedAt,
    bodyCompletedAt: generatedAt,
    artifactKind: "server-only-document" as const,
    responseStatus: 200,
    responseHeaders: [],
    terminalResponse: null,
    ageStalePolicy: start.ageStalePolicy,
    oldOutputFreshness: start.oldOutputFreshness,
    configuredStaleAt: { epochMs: 1002, observationId: "generated" },
    generationId: start.generationId,
    generationOrdinal: start.generationOrdinal,
    passId: start.passId,
    attemptId: start.attemptId,
    variantId: start.variantId,
    variantVersion: start.variantVersion,
    scopeFenceAtStart: start.scopeFenceAtStart,
    pageId: start.pageId,
    routeId: start.routeId,
    routeNodeId: start.routeNodeId,
    routeAncestorIds: start.routeAncestorIds,
    routeTreeIdentity: start.routeTreeIdentity,
    buildIdentity: start.buildIdentity,
    publicationRevision: start.publicationRevision,
  };
  const documentBody = new TextEncoder().encode("<main>old</main>");
  const tags = { variantId: "variant", pageId: "page", tags: [] };
  const startRef = await store("generation-start", start);
  const bodyRef = await store("document-body", documentBody);
  const metadataRef = await store("producer-metadata", metadata);

  await store("raw-finalized-tags", tags);
  const originKey = staticAuthorityPolicy.deriveArtifactOriginKey(scopeKey, bodyRef, metadataRef);
  const upload = {
    kind: "r2-put-confirmed" as const,
    bucket: config.resources.r2BucketName,
    objectKey: originKey,
    etag: "etag",
    version: "version",
    byteLength: bodyRef.byteLength,
    digest: bodyRef.digest,
  };
  const readback = {
    kind: "r2-read-verified" as const,
    bucket: config.resources.r2BucketName,
    objectKey: originKey,
    byteLength: bodyRef.byteLength,
    digest: bodyRef.digest,
  };
  const uploadRef = await store("provider-receipt", upload);
  const readbackRef = await store("provider-receipt", readback);
  const prepared = await staticAuthorityPolicy.prepareProducerOutputs(config, {
    start,
    documentBody,
    navigationBody: null,
    metadata,
    tags,
    artifactKind: "server-only-document",
    documentWrite: {
      originKey,
      uploadReceipt: uploadRef,
      uploadReceiptContent: upload,
      readbackReceipt: readbackRef,
      readbackReceiptContent: readback,
    },
    navigationWrite: null,
  });

  if (prepared.kind !== "complete") throw new Error("Expected complete fixture outputs");
  await store("producer-association", prepared.associationContent);
  const generationRow = {
    scopeKey,
    variantId: start.variantId,
    pageId: start.pageId,
    currentGenerationId: start.generationId,
    currentGenerationOrdinal: start.generationOrdinal,
    currentPassId: start.passId,
    currentAttemptId: start.attemptId,
    currentGenerationStart: startRef,
    scopeFenceAtStart: start.scopeFenceAtStart,
    rowVersion: 1,
  };
  const pointerRow = {
    scopeKey,
    variantId: start.variantId,
    pageId: start.pageId,
    generationId: start.generationId,
    generationStart: startRef,
    generationOrdinal: start.generationOrdinal,
    variantVersion: start.variantVersion,
    finalizedTags: prepared.outputs.finalizedTags,
    artifacts: prepared.outputs.artifactSet,
    rowVersion: 1,
  };
  const freshStart = { ...start, ageStalePolicy: { mode: "disabled" as const } };
  const freshMetadata = {
    ...metadata,
    ageStalePolicy: freshStart.ageStalePolicy,
    configuredStaleAt: null,
  };
  const freshStartRef = await store("generation-start", freshStart);
  const freshMetadataRef = await store("producer-metadata", freshMetadata);
  const freshOrigin = staticAuthorityPolicy.deriveArtifactOriginKey(
    scopeKey,
    bodyRef,
    freshMetadataRef,
  );
  const freshUpload = { ...upload, objectKey: freshOrigin };
  const freshReadback = { ...readback, objectKey: freshOrigin };
  const freshUploadRef = await store("provider-receipt", freshUpload);
  const freshReadbackRef = await store("provider-receipt", freshReadback);
  const freshPrepared = await staticAuthorityPolicy.prepareProducerOutputs(config, {
    start: freshStart,
    documentBody,
    navigationBody: null,
    metadata: freshMetadata,
    tags,
    artifactKind: "server-only-document",
    documentWrite: {
      originKey: freshOrigin,
      uploadReceipt: freshUploadRef,
      uploadReceiptContent: freshUpload,
      readbackReceipt: freshReadbackRef,
      readbackReceiptContent: freshReadback,
    },
    navigationWrite: null,
  });

  if (freshPrepared.kind !== "complete") throw new Error("Expected complete fresh fixture outputs");
  await store("producer-association", freshPrepared.associationContent);
  const freshGeneration = { ...generationRow, currentGenerationStart: freshStartRef };
  const freshPointer = {
    ...pointerRow,
    generationStart: freshStartRef,
    finalizedTags: freshPrepared.outputs.finalizedTags,
    artifacts: freshPrepared.outputs.artifactSet,
  };
  const selector = {
    kind: "variant" as const,
    variantId: "variant",
    pageId: "page",
    variantVersion: 1,
  };
  const selectorRef = await store("selector-entry", selector);
  const manifestBody = { selectorSetId: "old-invalidation", entries: [selectorRef], count: 1 };
  const manifestRef = await store("selector-manifest", {
    ...manifestBody,
    canonicalDigest: await staticAuthorityPayloadCodec.digestValue(manifestBody),
  });
  const priorIntent = {
    operationId: "old-invalidation",
    operationKind: "invalidate" as const,
    freshness: { mode: "revoke" as const },
    requiredPurge: "required" as const,
    manifest: manifestRef,
    acceptedAt: { epochMs: 1003, observationId: "invalidation" },
    effectiveAt: { epochMs: 1003, observationId: "invalidation" },
    cutoffFence: 3,
    indexState: "pending" as const,
    rowVersion: 1,
  };
  let mode:
    | "match"
    | "unbound"
    | "prepared"
    | "receipt-mismatch"
    | "changed"
    | "missing-payload"
    | "fence-shift" = "match";
  let revisionReads = 0;
  const queries: string[] = [];
  let servingMode:
    | "stable"
    | "revision-race"
    | "generation-race"
    | "fence-race"
    | "pointer-unavailable"
    | "pointer-race"
    | "fresh"
    | "expired"
    | "expired-fence-race"
    | "expired-intent-unavailable"
    | "expired-existing-intent"
    | "expired-intent-race"
    | "expired-pointer-race"
    | "expired-generation-race" = "stable";
  const servingReads = new Map<string, number>();
  const namespace = {
    getByName(actual: string) {
      expect(actual).toBe(scopeKey);
      return {
        async fetch(url: string, options: { body: string }) {
          expect(url).toBe("https://hesperia.internal/__hesperia/authority-read");
          const { query } = JSON.parse(options.body) as { query: { kind: string } };

          queries.push(query.kind);
          const count = (servingReads.get(query.kind) ?? 0) + 1;

          servingReads.set(query.kind, count);
          let rows: object[] = [];

          if (query.kind === "publication-revision") {
            revisionReads++;

            if (mode === "unbound") {
              const { staticPolicy: _ignored, ...unbound } = revision;

              rows = [unbound];
            } else
              rows = [
                (mode === "changed" && revisionReads >= 2) ||
                (servingMode === "revision-race" && count >= 2)
                  ? { ...revision, rowVersion: 3 }
                  : revision,
              ];
          } else if (query.kind === "commit-attempt")
            rows = [
              mode === "prepared"
                ? { ...marker, status: "prepared", positiveReceipt: null }
                : mode === "receipt-mismatch"
                  ? { ...marker, positiveReceipt: { ...receipt, commitAttemptId: "other" } }
                  : marker,
            ];
          else if (query.kind === "scope-fence")
            rows = [
              {
                scopeKey,
                fence:
                  (servingMode === "fence-race" || servingMode === "expired-fence-race") &&
                  count >= 2
                    ? 4
                    : 3,
                rowVersion: 1,
              },
            ];
          else if (query.kind === "variant-generation" && servingMode === "fresh")
            rows = [freshGeneration];
          else if (query.kind === "variant" && servingMode === "fresh") rows = [freshPointer];
          else if (query.kind === "variant-generation" && servingMode.startsWith("expired"))
            rows = [
              servingMode === "expired-generation-race" && count >= 2
                ? { ...generationRow, rowVersion: 2 }
                : generationRow,
            ];
          else if (query.kind === "variant" && servingMode.startsWith("expired"))
            rows = [
              servingMode === "expired-pointer-race" && count >= 2
                ? { ...pointerRow, rowVersion: 2 }
                : pointerRow,
            ];
          else if (query.kind === "variant" && servingMode === "pointer-race" && count >= 2)
            rows = [pointerRow];
          else if (
            query.kind === "pending-intents" &&
            (servingMode === "expired-existing-intent" || servingMode === "expired-intent-race")
          )
            rows = [
              servingMode === "expired-intent-race" && count >= 2
                ? { ...priorIntent, rowVersion: 2 }
                : priorIntent,
            ];
          else if (
            query.kind === "variant-generation" &&
            servingMode === "generation-race" &&
            count >= 2
          )
            rows = [
              {
                scopeKey,
                variantId: "variant",
                pageId: "page",
                currentGenerationId: "generation",
                currentGenerationOrdinal: 1,
                currentPassId: "pass",
                currentAttemptId: "attempt",
                currentGenerationStart: {
                  kind: "generation-start",
                  objectKey: "generation",
                  digest: policyRef.digest,
                  byteLength: 1,
                },
                scopeFenceAtStart: 3,
                rowVersion: 1,
              },
            ];
          else if (
            query.kind !== "variant" &&
            query.kind !== "variant-generation" &&
            query.kind !== "pending-intents" &&
            query.kind !== "active-intents"
          )
            throw new Error("Unexpected query " + query.kind);

          const bytes = new TextEncoder().encode(
            JSON.stringify({
              result:
                ((servingMode === "pointer-unavailable" && query.kind === "variant") ||
                  (servingMode === "expired-intent-unavailable" &&
                    query.kind === "active-intents")) &&
                count >= 2
                  ? { kind: "unavailable" }
                  : {
                      kind: "page",
                      page: {
                        rows,
                        nextCursor: null,
                        fence:
                          (mode === "fence-shift" && query.kind === "commit-attempt") ||
                          ((servingMode === "fence-race" || servingMode === "expired-fence-race") &&
                            query.kind === "scope-fence" &&
                            count >= 2)
                            ? 4
                            : 3,
                        consistency: "single-region-strong",
                      },
                    },
            }),
          );

          return new Response(bytes, { headers: { "content-length": String(bytes.length) } });
        },
      };
    },
  };
  const bucket = {
    async get(key: string) {
      if (mode === "missing-payload" && key === policyRef.objectKey) return null;
      const bytes = objects.get(key);

      return bytes
        ? { key, size: bytes.length, body: new Blob([bytes as Uint8Array<ArrayBuffer>]).stream() }
        : null;
    },
  };
  const retirements: Promise<unknown>[] = [];
  const resources = Object.freeze({
    namespace,
    bucket,
    artifactCache: {
      fetch() {
        throw new Error("Unexpected cache call");
      },
    },
    platformContext: {
      waitUntil(promise: Promise<unknown>) {
        retirements.push(promise);
      },
    },
  });
  const startup = {
    invalidationPolicy: Object.freeze({
      freshness: "revoke" as const,
      invalidationFreshness: Object.freeze({ mode: "revoke" as const }),
      staleRetentionMs: 900,
      invalidationBudgets: budgets,
    }),
    regenerationBuildObservation: build,
    deployedOverrides: {
      kind: "present" as const,
      value: { regeneration: { publicationRetryLimit: 0 } },
    },
  };
  const installed = bindCloudflareWorkerReadProvider(
    bridge.nativeRuntime,
    entry,
    bridge.moduleCustody,
    config,
    () => resources,
    startup,
  );

  expect(retirements).toHaveLength(1);
  await Promise.all(retirements);
  const port = new StaticDurableAuthorityPort(bridge.nativeRuntime, entry, config);
  const request = new Request("https://example.test/products");
  const observation = bridge.observeSelectedRequest(entry, request);

  if (!observation) throw new Error("Expected the original request observation");
  const use = bridge.nativeRuntime.acquireHttpRequestUse(entry, request);

  bridge.nativeRuntime.claimHttpRequestUse(entry, request);

  try {
    const operation = bridge.runRequestSessionLifetime(
      bridge.moduleCustody,
      entry,
      request,
      use,
      (lifetime, requestExecutionContext, actual) => {
        const session = lifetime.create("worker-policy", { requestExecutionContext });
        const arrival = bridge.nativeRuntime.issueVisitorSelectedArrival(actual, request);

        if (!arrival) throw new Error("Expected the actual visitor arrival");
        bridge.nativeRuntime.captureRequestStaticCacheAssociation(actual, session.owner, null);
        const result = (async () => {
          for (const [scenario, expected] of [
            ["stable", "no-current-artifact"],
            ["revision-race", "changed-during-read"],
            ["generation-race", "changed-during-read"],
            ["fence-race", "unavailable"],
            ["pointer-unavailable", "unavailable"],
            ["pointer-race", "changed-during-read"],
            ["fresh", "complete"],
            ["expired", "cutoff"],
            ["expired-fence-race", "unavailable"],
            ["expired-intent-unavailable", "unavailable"],
            ["expired-existing-intent", "cutoff"],
            ["expired-intent-race", "changed-during-read"],
            ["expired-pointer-race", "changed-during-read"],
            ["expired-generation-race", "changed-during-read"],
          ] as const) {
            servingMode = scenario;
            servingReads.clear();
            revisionReads = 0;
            const before = Date.now();
            const view = await port.readServingView(actual, scopeKey, "variant");

            expect(view.kind).toBe(expected);

            if (view.kind === "no-current-artifact") {
              expect(view.fence).toBe(3);
              expect(view.observedAt.epochMs).toBeGreaterThanOrEqual(before);
              expect(servingReads.get("variant")).toBe(2);
              expect(servingReads.get("variant-generation")).toBe(2);
              expect(servingReads.get("publication-revision")).toBe(2);
            }

            if (view.kind === "cutoff") {
              expect(view.fence).toBe(3);
              expect(view.observedAt.epochMs).toBeGreaterThanOrEqual(before);
              expect(servingReads.get("active-intents")).toBe(2);
            }

            if (view.kind === "complete")
              expect((await port.decideServing(actual, view.view, view.token)).kind).toBe("serve");
          }

          servingMode = "stable";
          servingReads.clear();
          revisionReads = 0;
          mode = "match";
          const match = await port.compareCloudflareRequestRevisionPolicy(
            actual,
            session.owner,
            installed.binding,
            local,
          );

          expect(match.kind).toBe("match");
          if (match.kind === "match") expect(match.fence).toBe(3);
          const changedProject = captureStaticProjectPolicy(
            { freshness: "revoke", staleRetentionMs: 900 },
            build,
            { kind: "present", value: { regeneration: { publicationRetryLimit: 3 } } },
          );
          const mismatch = await captureFilesystemRequestRevisionPolicy({
            ...requestInput,
            project: changedProject,
          });

          if (mismatch.kind !== "captured") throw new Error("Expected a distinct candidate");
          revisionReads = 0;
          expect(
            (
              await port.compareCloudflareRequestRevisionPolicy(
                actual,
                session.owner,
                installed.binding,
                mismatch,
              )
            ).kind,
          ).toBe("mismatch");
          const unknownAgeProject = captureStaticProjectPolicy(
            { freshness: "revoke", staleRetentionMs: 900 },
            {
              ...build,
              version: 1,
              capture: {
                kind: "present",
                value: { deadlineMs: 42, publicationRetryLimit: 2 },
              },
            },
            { kind: "present", value: { regeneration: { publicationRetryLimit: 0 } } },
          );
          const unknownAge = await captureFilesystemRequestRevisionPolicy({
            ...requestInput,
            project: unknownAgeProject,
          });

          expect(unknownAge.kind).toBe("unavailable");

          const changedAgeProject = captureStaticProjectPolicy(
            { freshness: "revoke", staleRetentionMs: 900 },
            build,
            {
              kind: "present",
              value: { regeneration: { publicationRetryLimit: 0, revalidateAfterMs: 5_000 } },
            },
          );
          const changedAge = await captureFilesystemRequestRevisionPolicy({
            ...requestInput,
            project: changedAgeProject,
          });

          if (changedAge.kind !== "captured") throw new Error("Expected an age policy candidate");
          revisionReads = 0;
          expect(
            (
              await port.compareCloudflareRequestRevisionPolicy(
                actual,
                session.owner,
                installed.binding,
                changedAge,
              )
            ).kind,
          ).toBe("mismatch");

          for (const scenario of [
            "unbound",
            "prepared",
            "receipt-mismatch",
            "changed",
            "missing-payload",
            "fence-shift",
          ] as const) {
            mode = scenario;
            revisionReads = 0;
            expect(
              (
                await port.compareCloudflareRequestRevisionPolicy(
                  actual,
                  session.owner,
                  installed.binding,
                  local,
                )
              ).kind,
            ).toBe("unavailable");
          }

          mode = "match";
          revisionReads = 0;
          queries.length = 0;
          const row = {
            version: 1 as const,
            buildIdentity,
            renderIdentity,
            routeTreeIdentity,
            routeId: "products",
            routeNodeId: "products",
            routeAncestorIds: ["root", "products"],
            canonicalPathname: "/products",
            variantId: "variant",
            rowGraph: captureStaticIdentityGraphV1({ params: {}, inputs: {} }),
          };
          const encodeKeyPart = (value: Uint8Array): number[] => {
            const length = value.byteLength;

            return [
              length >>> 24,
              (length >>> 16) & 255,
              (length >>> 8) & 255,
              length & 255,
              ...value,
            ];
          };
          const encoder = new TextEncoder();
          const rawKeyBytes = [
            ...encodeKeyPart(encoder.encode("hesperia:selected-regeneration:submission:v1")),
            ...encodeKeyPart(encoder.encode(scopeKey)),
            ...encodeKeyPart(encoder.encode(config.publicationRevision)),
            ...encodeKeyPart(Uint8Array.from([255, ...Array.from({ length: 32 }, () => 7)])),
          ];
          const transport = {
            version: 3,
            scopeKey,
            applicationId: config.applicationId,
            publicationId: config.publicationId,
            partitionId: config.partitionId,
            publicationRevision: config.publicationRevision,
            originalObservation: { epochMs: 100, observationId: "visitor-arrival" },
            selectedRow: {
              version: 1,
              row,
              request: {
                kind: "visitor",
                rawKeyBytes,
                freshness: { mode: "retain-old", finiteStaleWindowMs: 700 },
                requiredPurge: "not-required",
              },
              routePolicy: {
                routeId: "products",
                policy: policyRef,
                bindingCommitAttemptId: revision.staticPolicy.commitAttemptId,
                budget: { source: "page", durationMs: 60 },
              },
            },
          };

          expect(
            staticAuthorityPayloadCodec.readCloudflareStaticAdmissionRequestV3(transport),
          ).toBeDefined();

          for (const routePolicy of [
            undefined,
            { ...transport.selectedRow.routePolicy, routeId: "other" },
            { ...transport.selectedRow.routePolicy, extra: true },
            { ...transport.selectedRow.routePolicy, budget: { source: "page", durationMs: 0 } },
          ]) {
            expect(
              staticAuthorityPayloadCodec.readCloudflareStaticAdmissionRequestV3({
                ...transport,
                selectedRow: { ...transport.selectedRow, routePolicy },
              }),
            ).toBeUndefined();
          }

          const heldAdmission = bridge.nativeRuntime.admitStaticGeneration(
            actual,
            session.owner,
            row,
          );

          expect((await heldAdmission.result).kind).toBe("unavailable");
          await heldAdmission.settled;
          await heldAdmission.retired;
          const serving = bridge.nativeRuntime.serveStaticRequest(
            actual,
            session.owner,
            "GET",
            row,
            arrival,
          );

          expect((await serving.result).kind).toBe("unavailable");
          await serving.settled;
          await serving.retired;
          expect(queries).not.toContain("commit-attempt");
          mode = "unbound";
          revisionReads = 0;
          queries.length = 0;
          const unbound = bridge.nativeRuntime.serveStaticRequest(
            actual,
            session.owner,
            "GET",
            row,
            arrival,
          );

          expect((await unbound.result).kind).toBe("unavailable");
          await unbound.settled;
          await unbound.retired;
          expect(queries).not.toContain("commit-attempt");
        })();
        const settled = result.then(
          () => undefined,
          () => undefined,
        );
        const retired = settled.then(() => lifetime.retire());

        return { result, settled, retired };
      },
    );

    await operation.result;
    await operation.retired;
    mode = "match";
    revisionReads = 0;
    queries.length = 0;
    const selectedRequest = new Request("https://example.test/products");
    const selectedObservation = bridge.observeSelectedRequest(entry, selectedRequest);

    if (!selectedObservation) throw new Error("Expected the selected request observation");
    const selectedUse = bridge.nativeRuntime.acquireHttpRequestUse(entry, selectedRequest);
    const hostingContext = {
      mountPath: "/",
      buildIdentity,
      generatedAssets: {} as never,
      serverPages: [],
      staticServingPages: [
        {
          version: 1 as const,
          routeId: "products",
          buildIdentity,
          renderIdentity,
          routeTreeIdentity,
          projection: renderTarget,
          serverEntry: { path: "server/dispatcher.mjs", exportName: "default" as const },
        },
      ],
    };

    try {
      await expect(entry.renderRequest(selectedRequest, hostingContext)).rejects.toThrow(
        "Static serving is unavailable",
      );
      expect(queries).toContain("commit-attempt");
      expect(revisionReads).toBeGreaterThanOrEqual(3);
    } finally {
      selectedUse.failDispatch(new Error("Selected request fixture finished"));
      await selectedUse.retired.catch(() => undefined);
      selectedObservation.release();
    }

    queries.length = 0;
    revisionReads = 0;
    const unobservedRequest = new Request("https://example.test/products");
    const unobservedUse = bridge.nativeRuntime.acquireHttpRequestUse(entry, unobservedRequest);

    try {
      await expect(entry.renderRequest(unobservedRequest, hostingContext)).rejects.toThrow(
        "Static serving is unavailable",
      );
      expect(queries).not.toContain("commit-attempt");
    } finally {
      unobservedUse.failDispatch(new Error("Unobserved request fixture finished"));
      await unobservedUse.retired.catch(() => undefined);
    }
  } finally {
    const completed = new Error("Worker policy fixture finished without response handoff");

    use.failDispatch(completed);
    await use.retired.catch(() => undefined);
    observation.release();
    bridge.nativeRuntime.beginClose();
    const failure = await bridge.nativeRuntime.drain().then(
      () => null,
      (reason: unknown) => reason,
    );

    expect(
      failure === completed ||
        (failure instanceof AggregateError && failure.errors.includes(completed)),
    ).toBe(true);
  }
}, 20_000);
