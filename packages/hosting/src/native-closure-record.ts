import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, posix, resolve, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync } from "oxc-parser";
import {
  readClosedClosureBindingsV1,
  type ClosedClosureBindingsV1,
  type FreshnessChoice,
  type ResolvedInvalidationBudgets,
} from "hesperia/runtime";
import { digestNativeClosureTarget } from "./native-closure-canonical.ts";
import {
  OrdinaryNativeClosureRead,
  readCanonicalClosureEvidence,
} from "./native-closure-projection.ts";
import type {
  FilesystemStaticBootstrapPlanV1,
  FilesystemStaticBuildPopulationV1,
} from "./server-request.ts";
import type {
  NativeStaticEntriesCompilerRuntimeImportV1,
  NativeStaticEntriesPreRowEvidenceV1,
  NativeStaticPrivateQualificationV1,
  VerifiedNativeStaticEntriesFrameworkCaptureV1,
  VerifiedNativeStaticFrameworkCaptureV1,
} from "./native-framework-capture.ts";
import type { HostingAssetRecord, HostingPublicFileRecord, HostingRecordV3 } from "./index.ts";
import { captureStaticIdentityGraphV1 } from "./static-identity.ts";
import {
  captureRegenerationSettings,
  type RegenerationBuildObservation,
} from "./static-route-settings.ts";
import {
  verifyNativeCloudflareFrameworkCapture,
  type VerifiedNativeFrameworkCaptureV1,
} from "./native-framework-capture.ts";
import {
  resolveCloudflareNativeTargetPolicy,
  type NativeTargetPolicyV1,
} from "./native-target-policy.ts";
import {
  readEnrolledWorkerdRuntimeAlias,
  readNativeClosureTargets,
  readNativeStaticClosureReferencePair,
  type NativeClosureTargetsV2,
  type NativeFinalServerClosureV2,
} from "./native-closure-record-data.ts";
import {
  verifyNativeClosureOutputCapture,
  verifyNativeStaticManagedResumeCapture,
  assertNativeSourceEmissionCompilerInputs,
  packageNameFromArtifact,
  sourceMetadataFilename,
  snapshotNativeSourceEmission,
  validateNativeSourceEmission,
  type NativeSourceEmissionV1,
  type NativeCompilerModuleV1,
  type GeneratedNativeArtifactV1,
  type NativeStagedFileV1,
  type VerifiedNativeStaticProviderRoleV1,
} from "./native-closure-output.ts";
import {
  assertNativeModuleSpecifierRewrite,
  inspectNativeModule,
  assertNativeStaticEntryProgram,
  assertNativeStaticBuildEntryProgram,
  assertNativeStaticBuildInputFactory,
  assertNativeStaticBuildPlanModuleValue,
  assertNativeStaticCompositionFrame,
  assertNativeStaticInputFactory,
  assertNativeStaticInputFactoryEmission,
  assertNativeStaticLoadArtifact,
  assertNativeStaticTagProjection,
  assertNativeStaticRouteHeaderArtifact,
  assertNativeStaticRowPlanModuleValue,
  nativeDynamicModuleSpecifiers,
  nativeModuleSpecifiers,
  validateNativePairedModuleClosure,
  readNativeStaticInputFactoryValue,
  readNativeStaticPlanModuleValue,
  type VerifiedBunRuntimeImport,
  type NativeStaticRouteHeaderCaptureV1,
  type NativeStaticLoadCaptureV1,
} from "./native-module-closure.ts";

const evidencePath = "closure-evidence.json";
const bootstrapPrefix = "__hesperia_native_bootstrap_v1/node_modules/";
const digestPattern = /^sha256-[0-9a-f]{64}$/u;
const hexPattern = /^[0-9a-f]{64}$/u;

type Data = Readonly<Record<string, unknown>>;

interface SourceData {
  readonly filename: string;
  readonly source: string;
  readonly digest: string;
}

interface RawArtifact {
  readonly filename: string;
  readonly packageName: string;
  readonly artifactPath: string;
  readonly sha256: string;
}

interface RawArtifactMap {
  readonly runtimeFilename: string;
  readonly ownerFilename: string;
  readonly ownerArtifactPath: string;
  readonly internalFilename: string;
  readonly internalArtifactPath: string;
  readonly factoryFilename: string;
  readonly factoryArtifactPath: string;
  readonly sources: readonly RawArtifact[];
  readonly manifests: readonly RawArtifact[];
  readonly redirections: readonly Data[];
  readonly edges: readonly unknown[];
}

interface NativeOwnerBridgeAssociationV1 {
  readonly bridgeFilename: string;
  readonly specifier: string;
  readonly ownerFilename: string;
  readonly ownerArtifactPath: string;
  readonly ownerPackageName: string;
  readonly ownerManifestFilename: string;
  readonly ownerSha256: string;
}

interface StaticRuntimeRedirectsV1 {
  readonly runtimeSpecifier: string;
  readonly ownerAssociation: NativeOwnerBridgeAssociationV1;
}

/** Already verified browser bytes and the same selected Hosting inventory. */
export interface NativeClosureBrowserCapture {
  readonly files: ReadonlyMap<string, Blob>;
  readonly hosting: HostingRecordV3;
}

/**
 * Reconstruct final target bindings only after joining their complete records to actual capture bytes.
 * Installed source authority comes from the independent framework capture, never the submitted hashes.
 * Constructor paths are correlation labels and are never read from disk by this function.
 * @internal
 */
export async function verifyNativeClosureRecords(
  files: ReadonlyMap<string, Uint8Array>,
  framework: VerifiedNativeFrameworkCaptureV1,
  policy: NativeTargetPolicyV1,
  expectedBuildIdentity: string,
  browserCapture: NativeClosureBrowserCapture,
  replayScope?: "standalone-workerd",
): Promise<ClosedClosureBindingsV1> {
  const verified = await verifyNativeClosureRecordsCore(
    files,
    framework,
    policy,
    expectedBuildIdentity,
    browserCapture,
    false,
    undefined,
    replayScope,
  );

  return verified.closureBindings;
}

/** Complete verification for the ordinary Host's already selected stage. */
export async function verifyOrdinaryNativeClosureRecords(
  files: ReadonlyMap<string, Uint8Array>,
  framework: VerifiedNativeFrameworkCaptureV1,
  policy: NativeTargetPolicyV1,
  expectedBuildIdentity: string,
  browserCapture: NativeClosureBrowserCapture,
  closureRead: OrdinaryNativeClosureRead | undefined,
): Promise<{
  readonly closureBindings: ClosedClosureBindingsV1;
  readonly bunRuntimeImport?: VerifiedBunRuntimeImport;
}> {
  return verifyNativeClosureRecordsCore(
    files,
    framework,
    policy,
    expectedBuildIdentity,
    browserCapture,
    false,
    closureRead,
  );
}

/** Private adapter setup reconstructed from the verified build binding. @internal */
export interface VerifiedCloudflareAdapterSetupV1 {
  readonly version: 1;
  readonly provider: "cloudflare";
  readonly scope: Readonly<{ applicationId: string; publicationId: string; partitionId: string }>;
  readonly resources: Readonly<{
    accountId: string;
    workerName: string;
    durableObjectNamespaceId: string;
    r2BucketName: string;
  }>;
}

/** Private same-verifier result; paths name authenticated staged artifacts. @internal */
export type VerifiedNativePairedClosureV1 =
  | Readonly<{
      readonly kind: "request";
      readonly closureBindings: ClosedClosureBindingsV1;
      readonly perOwnerInputPath: string;
      readonly ownerPath: string;
      readonly cloudflareSetup: VerifiedCloudflareAdapterSetupV1;
      readonly invalidationPolicy: Readonly<{
        readonly invalidationBudgets: ResolvedInvalidationBudgets;
        readonly freshness?: "revoke" | "retain";
        readonly invalidationFreshness?: FreshnessChoice;
        readonly staleRetentionMs?: number;
      }>;
      readonly anchorPaths: readonly string[];
      readonly providerDurableObjectPath: string;
      readonly providerWorkerPath: string;
    }>
  | Readonly<{
      readonly kind: "static-provider";
      readonly requestClosureBindings: ClosedClosureBindingsV1;
      readonly staticClosureBindings: ClosedClosureBindingsV1;
      readonly staticProviderInputPath: string;
      readonly staticOwnerPath: string;
      readonly staticRoleProof: VerifiedNativeStaticProviderRoleV1;
      readonly regenerationBuildObservation: RegenerationBuildObservation;
      readonly cloudflareSetup: VerifiedCloudflareAdapterSetupV1;
      readonly invalidationPolicy: Readonly<{
        readonly invalidationBudgets: ResolvedInvalidationBudgets;
        readonly freshness?: "revoke" | "retain";
        readonly invalidationFreshness?: FreshnessChoice;
        readonly staleRetentionMs?: number;
      }>;
      readonly anchorPaths: readonly string[];
      readonly providerDurableObjectPath: string;
      readonly providerWorkerPath: string;
    }>;

/** Verify the same closure and both actual Workerd roots before returning creator paths. @internal */
export async function verifyNativePairedClosureRecords(
  files: ReadonlyMap<string, Uint8Array>,
  stagingDirectory: string,
  entryPath: string,
  policy: NativeTargetPolicyV1,
  expectedBuildIdentity: string,
  browserCapture: NativeClosureBrowserCapture,
  applicationRoot: string,
): Promise<VerifiedNativePairedClosureV1> {
  if (!isAbsolute(applicationRoot))
    throw new TypeError("Paired verification requires an absolute caller-owned application root");

  const callerRoot = resolve(applicationRoot);

  await realpath(callerRoot);

  if (!(await stat(callerRoot)).isDirectory())
    throw new TypeError("Paired application root must be a directory");

  const evidenceBytes = files.get(evidencePath);

  if (!evidenceBytes) throw new TypeError("The native capture has no final closure evidence");
  const evidenceText = new TextDecoder("utf-8", { fatal: true }).decode(evidenceBytes);
  const parsedEvidence: unknown = JSON.parse(evidenceText);

  if (JSON.stringify(parsedEvidence) + "\n" !== evidenceText)
    throw new TypeError("Final closure evidence must retain its exact JSON encoding");

  const evidence = asData(parsedEvidence, "final closure evidence");
  const targets = readNativeClosureTargets(evidence.targets, expectedBuildIdentity, policy);

  if (
    filenameKey(callerRoot, targets.projectRoot.constructorPath) !==
    filenameKey(callerRoot, callerRoot)
  )
    throw new TypeError(
      "Paired closure project root differs from the caller-owned application root",
    );

  assertSameData(
    policy,
    resolveCloudflareNativeTargetPolicy(policy.binding.declaration),
    "paired Cloudflare native policy",
  );
  const framework = await verifyNativeCloudflareFrameworkCapture(
    stagingDirectory,
    entryPath,
    files,
    policy,
    expectedBuildIdentity,
    callerRoot,
  );
  const verified = await verifyNativeClosureRecordsCore(
    files,
    framework,
    policy,
    expectedBuildIdentity,
    browserCapture,
    true,
  );

  if (!verified.paired) throw new TypeError("The verified Workerd closure has no paired input");

  return verified.paired;
}

async function verifyNativeClosureRecordsCore(
  files: ReadonlyMap<string, Uint8Array>,
  framework: VerifiedNativeFrameworkCaptureV1,
  policy: NativeTargetPolicyV1,
  expectedBuildIdentity: string,
  browserCapture: NativeClosureBrowserCapture,
  paired: boolean,
  closureRead?: OrdinaryNativeClosureRead,
  replayScope?: "standalone-workerd",
): Promise<{
  readonly closureBindings: ClosedClosureBindingsV1;
  readonly paired?: VerifiedNativePairedClosureV1;
  readonly bunRuntimeImport?: VerifiedBunRuntimeImport;
}> {
  const bytes = files.get(evidencePath);

  if (!bytes) throw new TypeError("The native capture has no final closure evidence");

  const encodingError = "Final closure evidence must retain its exact single-line JSON encoding";
  const parsed =
    closureRead === undefined
      ? readCanonicalClosureEvidence(bytes, encodingError)
      : OrdinaryNativeClosureRead.readQualified(
          closureRead,
          files,
          framework,
          policy,
          expectedBuildIdentity,
          bytes,
          encodingError,
        );

  const evidence = fields(
    parsed,
    "final closure evidence",
    [
      "version",
      "kind",
      "buildIdentity",
      "evidenceRef",
      "bindings",
      "targets",
      "inputSelection",
      "nativePolicy",
      "pairedEmission",
      "rawNativeArtifactMap",
      "generatedNativeArtifactMap",
      "markupResources",
      "outputCapture",
    ],
    ["staticProviderTargets", "staticProviderBindings"],
  );

  if (
    Object.hasOwn(evidence, "staticProviderTargets") !==
    Object.hasOwn(evidence, "staticProviderBindings")
  )
    throw new TypeError("STATIC closure targets and bindings must be captured together");

  if (
    evidence.version !== 2 ||
    evidence.kind !== "hesperia-final-closure-evidence" ||
    evidence.buildIdentity !== expectedBuildIdentity ||
    evidence.evidenceRef !== evidencePath
  )
    throw new TypeError("Final closure evidence does not belong to the selected native build");

  assertSameData(evidence.nativePolicy, policy, "final native policy");
  const submittedBindings = readClosedClosureBindingsV1(evidence.bindings);

  if (!submittedBindings || submittedBindings.buildIdentity !== expectedBuildIdentity)
    throw new TypeError("Final closure evidence has no exact binding pair for this build");

  const targets = readNativeClosureTargets(
    evidence.targets,
    expectedBuildIdentity,
    policy,
    replayScope,
  );
  const staticProviderTargets = Object.hasOwn(evidence, "staticProviderTargets")
    ? readNativeClosureTargets(evidence.staticProviderTargets, expectedBuildIdentity, policy)
    : undefined;

  if (staticProviderTargets)
    assertSameData(staticProviderTargets.projectRoot, targets.projectRoot, "STATIC project root");

  assertNativePackageImportGraphCohort(targets);
  const root = targets.projectRoot.constructorPath;
  const raw = readRawArtifactMap(evidence.rawNativeArtifactMap);
  const rawByPath = authenticateRawArtifacts(raw, framework, files, root);
  const targetData = [
    asData(targets.server, "server target"),
    asData(targets.resume, "resume target"),
  ];

  bindNativeCheckingInputs(
    targets.server.checked.sources.inputs,
    targets.server.checked.nativeRequestGraph.graph.sources,
    root,
  );

  for (const target of targetData) {
    const checked = asData(target.checked, "checked target");
    const delivered = asData(target.delivered, "delivered target");

    bindRawGraph(checked.resolverGraph, raw, rawByPath, framework, root);
    bindRawGraph(
      delivered.resolverGraph,
      raw,
      rawByPath,
      framework,
      root,
      target.target === "server",
    );

    if (checked.nativeRequestGraph !== null) {
      const request = asData(checked.nativeRequestGraph, "native request graph");

      bindRawGraph(request.graph, raw, rawByPath, framework, root, true);
      bindInstalledImports(request.graph, raw, framework, policy, root);
      const graph = asData(request.graph, "native request resolver graph");
      const rawNames = new Set(raw.sources.map((item) => filenameKey(root, item.filename)));
      const expectedEdges = array(graph.edges, "native request edges").filter((edge) => {
        const observed = asData(asData(edge, "native edge").observed, "native observed edge");

        return (
          rawNames.has(filenameKey(root, string(observed.from, "native edge importer"))) ||
          (typeof observed.resolvedFilename === "string" &&
            rawNames.has(filenameKey(root, observed.resolvedFilename)))
        );
      });

      assertSameData(raw.edges, expectedEdges, "raw native edge population");
    }
  }

  validateInputSelection(
    evidence.inputSelection,
    evidence.markupResources,
    browserCapture.hosting,
    policy,
    expectedBuildIdentity,
    root,
    framework.entryPath,
  );
  const outputs = await verifyNativeClosureOutputCapture(
    evidence.outputCapture,
    evidence.generatedNativeArtifactMap,
    {
      framework,
      nativeBootstrapCapture: raw,
      nativeFiles: files,
      browserFiles: browserCapture.files,
      hosting: browserCapture.hosting,
      buildIdentity: expectedBuildIdentity,
      targets,
      ...(staticProviderTargets ? { staticProviderTargets } : {}),
      ...(staticProviderTargets
        ? {
            staticProviderTargetEvidence: asData(
              evidence.staticProviderTargets,
              "STATIC target preimages",
            ),
          }
        : {}),
    },
  );

  if (
    Boolean(staticProviderTargets) !==
    (outputs.nativeSourceEmission.staticProvider !== undefined)
  )
    throw new TypeError("STATIC target preimages differ from the selected native role");

  if (
    paired &&
    (!framework.cloudflareProvider ||
      !outputs.guardRoutePopulation.firstCompositionFilename ||
      filenameKey(root, framework.cloudflareProvider.issuer) !==
        filenameKey(root, outputs.guardRoutePopulation.firstCompositionFilename))
  )
    throw new TypeError(
      "Cloudflare provider issuer differs from the actual checked and emitted first composition",
    );

  assertSameData(
    asData(evidence.inputSelection, "immutable input selection").routeManifest,
    outputs.guardRoutePopulation.manifest,
    "discovery manifest and actual native factory population",
  );

  bindStagedOrigins(outputs.nativeStagedFiles, raw, root, framework);
  bindNativeGraphBridgeAlias(
    targets.server,
    outputs.nativeStagedFiles,
    outputs.generatedNativeArtifactMap,
    expectedBuildIdentity,
    root,
  );
  const runtimeSpecifier = outputs.compilerRuntimeRedirections[0]!.sourceSpecifier;
  const ownerAssociation = reconstructNativeOwnerBridgeAssociation(
    outputs.nativeCompilerModules,
    outputs.nativeStagedFiles,
    framework,
    raw,
    targets,
    root,
  );

  bindNativeBootstrapSelection(
    asData(evidence.inputSelection, "immutable input selection").nativeTrustedClosure,
    raw,
    targets.server,
    ownerAssociation,
    runtimeSpecifier,
    root,
  );

  bindCompilerRuntimeEntries(
    targets.server.checked.nativeRequestGraph.graph,
    runtimeSpecifier,
    raw,
    root,
    ownerAssociation,
  );
  bindCompilerRuntimeEntries(
    targets.server.delivered.resolverGraph,
    runtimeSpecifier,
    raw,
    root,
    ownerAssociation,
  );
  bindNativeOwnerBridgeCompilerEntry(
    targets.server.checked.resolverGraph,
    ownerAssociation,
    root,
    "checked compiler bridge creator request",
  );
  bindNativeOwnerBridgeCompilerEntry(
    targets.server.delivered.resolverGraph,
    ownerAssociation,
    root,
    "delivered compiler bridge creator request",
  );
  bindPairedEmission(
    evidence.pairedEmission,
    targetData,
    outputs.nativeCompilerModules,
    outputs.browserCompilerModules,
    evidence.inputSelection,
    expectedBuildIdentity,
    runtimeSpecifier,
    root,
  );

  if (
    targets.resume.checked.enrolledWorkerdReplay &&
    readEnrolledWorkerdRuntimeAlias(targets.resume.checked.resolverInvocations) !== runtimeSpecifier
  )
    throw new TypeError("The enrolled Workerd Runtime alias differs from paired emission");

  bindNativeSourceEmissionPair(
    evidence.pairedEmission,
    outputs.nativeSourceEmission,
    root,
    "worker-request",
  );

  if (outputs.nativeSourceEmission.staticProviderRole)
    bindNativeSourceEmissionPair(
      outputs.nativeSourceEmission.staticProviderRole.pair,
      outputs.nativeSourceEmission,
      root,
      "static-provider-input",
    );

  if (
    outputs.nativeSourceEmission.selection?.routeData &&
    outputs.nativeSourceEmission.selection.routeData.renderIdentity !==
      asData(evidence.inputSelection, "immutable input selection").renderIdentity
  )
    throw new TypeError("Per-owner route data differs from the verified render identity");

  await bindMarkupResources(
    evidence.markupResources,
    targetData,
    {
      files: browserCapture.files,
      assets: browserCapture.hosting.assets,
    },
    root,
  );

  // Hash reconstructed complete records only after their source, resolver and output relations agree.
  const digestTarget = closureRead === undefined ? digestJson : digestNativeClosureTarget;
  const reconstructed: ClosedClosureBindingsV1 = Object.freeze({
    version: 1,
    buildIdentity: expectedBuildIdentity,
    serverClosure: Object.freeze({
      version: 2,
      buildIdentity: expectedBuildIdentity,
      target: "server",
      evidenceRef: evidencePath,
      resolverGraphDigest: digestTarget(targets.server),
    }),
    resumeClosure: Object.freeze({
      version: 2,
      buildIdentity: expectedBuildIdentity,
      target: "resume",
      evidenceRef: evidencePath,
      resolverGraphDigest: digestTarget(targets.resume),
    }),
  });

  assertSameData(submittedBindings, reconstructed, "final closure binding pair");

  const selection = outputs.nativeSourceEmission.selection;
  const staticProviderSelection = outputs.nativeSourceEmission.staticProvider;

  if (!paired) {
    if (selection || staticProviderSelection)
      throw new TypeError("Paired Workerd closure requires the paired verifier");

    return Object.freeze({
      closureBindings: reconstructed,
      ...(outputs.bunRuntimeImport ? { bunRuntimeImport: outputs.bunRuntimeImport } : {}),
    });
  }

  const role = outputs.nativeSourceEmission.final.joint?.roles[1];

  if (
    policy.binding.declaration.runtime !== "workerd" ||
    policy.binding.declaration.profile !== "module-worker" ||
    !role ||
    (!selection && !staticProviderSelection) ||
    (selection && staticProviderSelection) ||
    !framework.packagePaths.has(framework.ownerPath)
  )
    throw new TypeError("The paired Workerd closure has no authenticated creator and input");

  const inputSelection = asData(evidence.inputSelection, "immutable input selection");

  if (!Object.hasOwn(inputSelection, "adapterBuildBinding"))
    throw new TypeError("The paired Workerd closure has no verified Cloudflare adapter binding");

  const cloudflareSetup = validateCloudflareAdapterBuildBinding(
    inputSelection.adapterBuildBinding,
    expectedBuildIdentity,
    policy,
  );
  const invalidationPolicy = validateCloudflareInvalidationPolicy(inputSelection, root);

  bindPairedStaticRouteInputSelection(inputSelection, targetData, root);

  if (!framework.cloudflareProvider)
    throw new TypeError("The paired closure has no independently selected provider roots");

  const providerPaths = Object.freeze({
    anchorPaths: Object.freeze([...framework.anchorPaths]),
    providerDurableObjectPath: framework.cloudflareProvider.durableObjectPath,
    providerWorkerPath: framework.cloudflareProvider.workerPath,
  });

  if (staticProviderSelection) {
    const regenerationBuildObservation = validateRegenerationBuildObservation(inputSelection);
    const staticRole = outputs.staticProviderRole;
    const staticTargets = staticProviderTargets;

    if (
      !staticRole ||
      !staticTargets ||
      role.role !== "static-provider-input" ||
      role.exportName !== "__hesperia_create_static_provider_entry_input_v1" ||
      role.output !== staticProviderSelection.factory.artifactPath ||
      role.output !== staticRole.staticProviderInputPath ||
      staticRole.staticOwnerPath === framework.ownerPath ||
      !Object.hasOwn(evidence, "staticProviderBindings")
    )
      throw new TypeError(
        "The paired Workerd closure has no separate authenticated STATIC owner and input",
      );

    validateNativePairedModuleClosure(
      framework.entryPath,
      role.output,
      files,
      framework.stagingDirectory,
      policy,
      framework,
    );
    const staticClosureBindings = readNativeStaticClosureReferencePair(
      evidence.staticProviderBindings,
      staticTargets,
      expectedBuildIdentity,
    );
    const verified = Object.freeze({
      kind: "static-provider" as const,
      requestClosureBindings: reconstructed,
      staticClosureBindings,
      staticProviderInputPath: role.output,
      staticOwnerPath: staticRole.staticOwnerPath,
      staticRoleProof: staticRole,
      regenerationBuildObservation,
      cloudflareSetup,
      invalidationPolicy,
      ...providerPaths,
    });

    return Object.freeze({ closureBindings: staticClosureBindings, paired: verified });
  }

  if (
    !selection ||
    role.role !== "per-owner-input" ||
    role.exportName !== "__hesperia_create_per_owner_entry_input_v1" ||
    role.output !== selection.factory.artifactPath
  )
    throw new TypeError("The paired Workerd closure has no authenticated request input factory");

  validateNativePairedModuleClosure(
    framework.entryPath,
    role.output,
    files,
    framework.stagingDirectory,
    policy,
    framework,
  );
  const verified = Object.freeze({
    kind: "request" as const,
    closureBindings: reconstructed,
    perOwnerInputPath: role.output,
    ownerPath: framework.ownerPath,
    cloudflareSetup,
    invalidationPolicy,
    ...providerPaths,
  });

  return Object.freeze({ closureBindings: reconstructed, paired: verified });
}

/** Reconstruct the closed static server/resume pair before the static entry is imported. */
export async function verifyNativeStaticClosureRecords(
  files: ReadonlyMap<string, Uint8Array>,
  framework: VerifiedNativeStaticFrameworkCaptureV1,
  policy: NativeTargetPolicyV1,
  expectedBuildIdentity: string,
  capture: {
    readonly identityGraphs?: readonly unknown[];
    readonly privateQualification: NativeStaticPrivateQualificationV1;
    readonly managed: {
      readonly files: ReadonlyMap<string, Blob>;
      readonly assets: readonly HostingAssetRecord[];
    };
    readonly authoredPublic: {
      readonly files: ReadonlyMap<string, Blob>;
      readonly records: readonly HostingPublicFileRecord[];
    };
  } & (
    | {
        readonly bootstrap: FilesystemStaticBootstrapPlanV1;
        readonly population?: never;
      }
    | {
        readonly population: FilesystemStaticBuildPopulationV1;
        readonly identityGraphs: readonly unknown[];
        readonly bootstrap?: never;
      }
  ),
): Promise<ClosedClosureBindingsV1> {
  const hasBootstrap = Object.hasOwn(capture, "bootstrap");
  const hasPopulation = Object.hasOwn(capture, "population");

  if (hasBootstrap === hasPopulation)
    throw new TypeError("Static closure capture must select exactly one bootstrap or population");

  const bootstrap = "bootstrap" in capture ? capture.bootstrap : undefined;
  const population = "population" in capture ? capture.population : undefined;

  if (
    (bootstrap === undefined) === (population === undefined) ||
    (population !== undefined &&
      (!Array.isArray(capture.identityGraphs) ||
        capture.identityGraphs.length !== population.plans.length))
  )
    throw new TypeError(
      "Static closure capture has an incomplete finite population or graph witness set",
    );

  const staticPlans: readonly FilesystemStaticBootstrapPlanV1[] =
    population !== undefined ? population.plans : bootstrap === undefined ? [] : [bootstrap];
  const renderIdentity = population?.renderIdentity ?? bootstrap?.renderIdentity;

  if (renderIdentity === undefined)
    throw new TypeError("Static closure capture has no actual render identity");

  const bytes = files.get(evidencePath);

  if (!bytes) throw new TypeError("The native capture has no final closure evidence");

  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const parsed: unknown = JSON.parse(source);

  if (JSON.stringify(parsed) + "\n" !== source)
    throw new TypeError("Final closure evidence must retain its exact single-line JSON encoding");

  const evidence = fields(parsed, "final closure evidence", [
    "version",
    "kind",
    "buildIdentity",
    "evidenceRef",
    "bindings",
    "targets",
    "inputSelection",
    "nativePolicy",
    "pairedEmission",
    "rawNativeArtifactMap",
    "generatedNativeArtifactMap",
    "markupResources",
    "outputCapture",
  ]);

  if (
    evidence.version !== 2 ||
    evidence.kind !== "hesperia-final-closure-evidence" ||
    evidence.buildIdentity !== expectedBuildIdentity ||
    evidence.evidenceRef !== evidencePath
  )
    throw new TypeError("Final static closure evidence belongs to another native build");

  assertSameData(evidence.nativePolicy, policy, "final static native policy");
  const submittedBindings = readClosedClosureBindingsV1(evidence.bindings);

  if (!submittedBindings || submittedBindings.buildIdentity !== expectedBuildIdentity)
    throw new TypeError("Final static closure evidence has no exact binding pair for this build");

  const targets = readNativeClosureTargets(evidence.targets, expectedBuildIdentity, policy);

  assertNativePackageImportGraphCohort(targets);
  const root = targets.projectRoot.constructorPath;
  const raw = readRawArtifactMap(evidence.rawNativeArtifactMap);
  const rawByPath = authenticateRawArtifacts(raw, framework, files, root);
  const targetData = [
    asData(targets.server, "server target"),
    asData(targets.resume, "resume target"),
  ];

  bindNativeCheckingInputs(
    targets.server.checked.sources.inputs,
    targets.server.checked.nativeRequestGraph.graph.sources,
    root,
  );

  for (const target of targetData) {
    const checked = asData(target.checked, "checked target");
    const delivered = asData(target.delivered, "delivered target");

    bindRawGraph(checked.resolverGraph, raw, rawByPath, framework, root);
    bindRawGraph(
      delivered.resolverGraph,
      raw,
      rawByPath,
      framework,
      root,
      target.target === "server",
    );

    if (checked.nativeRequestGraph !== null) {
      const request = asData(checked.nativeRequestGraph, "native request graph");

      bindRawGraph(request.graph, raw, rawByPath, framework, root, true);
      bindInstalledImports(request.graph, raw, framework, policy, root);
      const graph = asData(request.graph, "native request resolver graph");
      const rawNames = new Set(raw.sources.map((item) => filenameKey(root, item.filename)));
      const expectedEdges = array(graph.edges, "native request edges").filter((edge) => {
        const observed = asData(asData(edge, "native edge").observed, "native observed edge");

        return (
          rawNames.has(filenameKey(root, string(observed.from, "native edge importer"))) ||
          (typeof observed.resolvedFilename === "string" &&
            rawNames.has(filenameKey(root, observed.resolvedFilename)))
        );
      });

      assertSameData(raw.edges, expectedEdges, "raw native edge population");
    }
  }

  const staticOutput = asData(evidence.outputCapture, "static output capture");
  const hydratedStatic = staticPlans.some((plan) => plan.projection.activation === "hydrate");
  let retainedPopulationGraph: unknown;
  let staticRouteHeaders: NativeStaticRouteHeaderCaptureV1 | undefined;
  let staticLoads: NativeStaticLoadCaptureV1 | undefined;

  if (Object.hasOwn(staticOutput, "staticReadbackSelection")) {
    const readback = asData(staticOutput.staticReadbackSelection, "static readback selection");

    if (population !== undefined) {
      const retained = fields(
        readback,
        "static population readback selection",
        ["version", "kind", "populationGraph", "identityGraphs"],
        ["routeHeaders", "staticLoads"],
      );

      if (retained.version !== 1 || retained.kind !== "population")
        throw new TypeError("The static readback selection has another population kind");

      assertSameData(
        retained.populationGraph,
        captureStaticIdentityGraphV1(population),
        "static readback and issuer population graphs",
      );
      retainedPopulationGraph = retained.populationGraph;
      assertSameData(
        retained.identityGraphs,
        capture.identityGraphs,
        "static readback input graphs",
      );

      if (Object.hasOwn(retained, "routeHeaders"))
        staticRouteHeaders = readStaticRouteHeaderCapture(retained.routeHeaders);

      if (Object.hasOwn(retained, "staticLoads"))
        staticLoads = readStaticLoadCapture(retained.staticLoads);
    } else {
      const retained = fields(
        readback,
        "static bootstrap readback selection",
        ["version", "kind", "bootstrapGraph"],
        ["routeHeaders", "staticLoads"],
      );

      if (retained.version !== 1 || retained.kind !== "bootstrap" || bootstrap === undefined)
        throw new TypeError("The static readback selection has another bootstrap kind");

      assertSameData(
        retained.bootstrapGraph,
        captureStaticIdentityGraphV1(bootstrap),
        "static readback and issuer bootstrap graphs",
      );

      if (Object.hasOwn(retained, "routeHeaders"))
        staticRouteHeaders = readStaticRouteHeaderCapture(retained.routeHeaders);

      if (Object.hasOwn(retained, "staticLoads"))
        staticLoads = readStaticLoadCapture(retained.staticLoads);
    }
  }

  if (hydratedStatic) {
    if (!Object.hasOwn(staticOutput, "managedResume"))
      throw new TypeError("Hydrated static output has no captured managed resume bundle");

    await verifyNativeStaticManagedResumeCapture(staticOutput.managedResume, {
      buildIdentity: expectedBuildIdentity,
      maxBoundaryCount: policy.progressivePolicy.maxBoundaryCount,
      target: targets.resume,
      plans: staticPlans,
      managed: capture.managed,
      privateStagedFiles: capture.privateQualification.stagedFiles,
    });
  } else {
    if (Object.hasOwn(staticOutput, "managedResume"))
      throw new TypeError("A non-hydrated static output cannot publish a resume bundle");

    await bindStaticManagedAssets(capture.managed, capture.privateQualification.stagedFiles);
  }

  const markupCapture = fields(evidence.markupResources, "static markup resource capture", [
    "digest",
    "records",
    "digestPreimage",
  ]);
  const markupPreimage = text(
    markupCapture.digestPreimage,
    "static markup resource digest preimage",
  );
  const markupRecords: unknown = JSON.parse(markupPreimage);

  if (
    !Array.isArray(markupRecords) ||
    markupRecords.length !== 0 ||
    !Array.isArray(markupCapture.records) ||
    markupCapture.records.length !== 0 ||
    !sameData(markupRecords, markupCapture.records) ||
    JSON.stringify(markupRecords) !== markupPreimage ||
    "sha256-" + hash(markupPreimage) !==
      prefixedDigest(markupCapture.digest, "static markup resource digest")
  )
    throw new TypeError(
      "The initial static journey requires its exact empty markup resource capture",
    );

  await bindMarkupResources(evidence.markupResources, targetData, capture.managed, root);

  const selection = fields(
    evidence.inputSelection,
    "static input selection",
    [
      "version",
      "kind",
      "buildIdentity",
      "renderIdentity",
      "target",
      "nativePolicy",
      "configuration",
      "configurationSource",
      "configSources",
      "sourceDigests",
      "inputSelectionEvidence",
      "routeManifest",
      "routePlans",
      "publicFiles",
      "nativeTrustedClosure",
    ],
    [
      "invalidationPolicyResolution",
      "regenerationBuildCapture",
      "identityInput",
      "staticRouteInputs",
    ],
  );

  if (
    selection.version !== 1 ||
    selection.kind !== "immutable-input-selection" ||
    selection.buildIdentity !== expectedBuildIdentity ||
    selection.renderIdentity !== renderIdentity
  )
    throw new TypeError(
      "Static input selection differs from the selected build and render identity",
    );

  assertSameData(selection.target, policy.binding, "static input selection target");
  assertSameData(selection.nativePolicy, policy, "static input selection native policy");
  assertSameData(
    selection.nativeTrustedClosure,
    raw,
    "static input and captured native artifact map",
  );

  if (population !== undefined) bindStaticBuildRouteSelection(selection, population, policy);
  else if (bootstrap !== undefined) bindStaticRouteSelection(selection, bootstrap, policy);
  else throw new TypeError("Static closure capture lost its route plan source");

  await bindStaticAuthoredPublic(capture.authoredPublic, selection.publicFiles);
  const selectionEvidence = asData(
    selection.inputSelectionEvidence,
    "static input selection evidence",
  );

  validateConfigurationSourceSelection(
    selection,
    selectionEvidence,
    root,
    "static input selection",
  );

  assertSameData(
    selectionEvidence.markupResources,
    { digest: markupCapture.digest, records: markupCapture.records },
    "static input selection and empty markup resource capture",
  );

  const outputCapture = fields(
    evidence.outputCapture,
    "static output capture",
    ["version", "buildIdentity", "native", "privateQualification"],
    hydratedStatic ? ["managedResume", "staticReadbackSelection"] : ["staticReadbackSelection"],
  );

  if (outputCapture.version !== 1 || outputCapture.buildIdentity !== expectedBuildIdentity)
    throw new TypeError("Static output capture belongs to another native build");

  const native = fields(outputCapture.native, "static native output capture", [
    "target",
    "bundle",
    "compilerModules",
    "stagedFiles",
    "outputGraph",
    "files",
  ]);
  const nativeBundle = fields(native.bundle, "static native output closure", [
    "entryPath",
    "outputs",
    "outputDigests",
    "compilerRuntimeRedirections",
    "trustedPackageSources",
    "trustedPackageManifests",
    "trustedPackageEdges",
    "sourceEmission",
  ]);

  const nativeSourceEmission = snapshotNativeSourceEmission(nativeBundle.sourceEmission);

  validateStaticTrustedPackageCapture(nativeBundle, raw, targets, root);

  if (native.target !== "server" || nativeBundle.entryPath !== framework.entryPath)
    throw new TypeError("Static native output capture differs from the exact Bun server entry");

  const nativeOutputGraph = array(native.outputGraph, "static native output graph");
  const nativeBundleGraph = array(nativeBundle.outputs, "static native bundle graph");

  assertSameData(nativeOutputGraph, nativeBundleGraph, "static native output and bundle graphs");

  const nativeFilePins = readStaticOutputPins(native.files, "static native files");
  const nativeOutputPins = readStaticOutputPins(
    nativeBundle.outputDigests,
    "static native output digests",
  );
  const nativeFilePinByPath = new Map(nativeFilePins.map((pin) => [pin.path, pin.sha256]));
  const nativeFilePaths = new Set(nativeFilePinByPath.keys());
  const nativeOutputPinPaths = nativeOutputPins.map((pin) => pin.path);
  const nativeOutputGraphPaths = nativeOutputGraph.map((raw) =>
    string(asData(raw, "static native output graph row").path, "static native output path"),
  );

  if (
    new Set(nativeOutputGraphPaths).size !== nativeOutputGraphPaths.length ||
    JSON.stringify(nativeOutputGraphPaths.slice().sort()) !==
      JSON.stringify(nativeOutputPinPaths.slice().sort()) ||
    nativeOutputPins.some(
      (pin) => !nativeFilePaths.has(pin.path) || nativeFilePinByPath.get(pin.path) !== pin.sha256,
    )
  )
    throw new TypeError(
      "Static Bun output digests must bind the actual output graph and remain a subset of native server file pins",
    );

  for (const pin of nativeFilePins) {
    const staged = files.get(pin.path);

    if (!staged || hash(staged) !== pin.sha256)
      throw new TypeError(
        "Static native output pin differs from its actual server bytes: " + pin.path,
      );
  }

  const nativeStagedFiles = array(
    native.stagedFiles,
    "static native staged files",
  ) as NativeStagedFileV1[];
  const nativeCompilerModules = array(native.compilerModules, "static native compiler modules");

  bindStagedOrigins(nativeStagedFiles, raw, root, framework);

  for (const stagedFile of nativeStagedFiles) {
    const artifact = asData(stagedFile, "static native staged file");
    const artifactPath = string(artifact.artifactPath, "static native staged artifact path");
    const staged = files.get(artifactPath);

    if (
      !staged ||
      new TextDecoder("utf-8", { fatal: true }).decode(staged) !== artifact.source ||
      hash(new TextEncoder().encode(string(artifact.source, "static native staged source"))) !==
        string(artifact.sha256, "static native staged digest")
    )
      throw new TypeError("Static native staged source differs from its actual private bytes");
  }

  const runtimeRedirects = validateStaticRuntimeRedirections(
    nativeBundle.compilerRuntimeRedirections,
    nativeCompilerModules,
    nativeStagedFiles,
    framework,
    raw,
    targets,
    targets.server.projectRoot.constructorPath,
    files,
  );
  const runtimeSpecifier = runtimeRedirects.runtimeSpecifier;
  const ownerAssociation = runtimeRedirects.ownerAssociation;

  const privateQualification = fields(
    outputCapture.privateQualification,
    "static private qualification",
    ["target", "entryPath", "bundle", "compilerModules", "stagedFiles", "outputGraph", "files"],
  );

  assertSameData(
    privateQualification,
    capture.privateQualification,
    "actual static private qualification",
  );

  if (
    privateQualification.target !== "resume" ||
    privateQualification.entryPath !== capture.privateQualification.entryPath ||
    framework.privateQualificationEntryPath !== capture.privateQualification.entryPath
  )
    throw new TypeError(
      "Static private qualification differs from its actual captured resume root",
    );

  const privatePins = capture.privateQualification.files;

  for (const pin of privatePins) {
    const staged = files.get(pin.path);

    if (!staged || hash(staged) !== pin.sha256)
      throw new TypeError(
        "Static private qualification pin differs from its actual server bytes: " + pin.path,
      );
  }

  const stagedPins = nativeStagedFiles.map((raw) => {
    const row = asData(raw, "static native staged file");

    return Object.freeze({
      path: string(row.artifactPath, "static native staged artifact path"),
      sha256: bareDigest(row.sha256, "static native staged digest"),
    });
  });

  if (stagedPins.some((pin) => nativeFilePinByPath.get(pin.path) !== pin.sha256))
    throw new TypeError("Static staged artifact digests must match their native server file pins");

  const stagedPaths = stagedPins.map((pin) => pin.path);
  const stagedPathSet = new Set(stagedPaths);
  const expectedNativePaths = new Set([...nativeOutputPinPaths, ...stagedPaths]);

  if (
    expectedNativePaths.size !== nativeOutputPinPaths.length + stagedPaths.length ||
    expectedNativePaths.size !== nativeFilePaths.size ||
    [...expectedNativePaths].some((path) => !nativeFilePaths.has(path))
  )
    throw new TypeError(
      "Native server file pins must equal the exact Bun output and staged artifact union",
    );

  const privateFilePaths = privatePins.map((pin) => pin.path);
  const privatePathSet = new Set(privateFilePaths);

  if (
    privatePathSet.size !== privateFilePaths.length ||
    nativeFilePaths.has(evidencePath) ||
    privatePathSet.has(evidencePath) ||
    privateFilePaths.some((path) => nativeFilePaths.has(path))
  )
    throw new TypeError(
      "Native, private qualification, and closure evidence paths must remain disjoint",
    );

  const expectedMergedPaths = new Set([...nativeFilePaths, evidencePath, ...privateFilePaths]);
  const actualMergedPaths = new Set(files.keys());

  if (
    expectedMergedPaths.size !== nativeFilePaths.size + 1 + privateFilePaths.length ||
    actualMergedPaths.size !== files.size ||
    actualMergedPaths.size !== expectedMergedPaths.size ||
    [...expectedMergedPaths].some((path) => !actualMergedPaths.has(path))
  )
    throw new TypeError(
      "The verified static byte map must equal native server files, separate private files, and closure evidence",
    );

  const resumeRoot = targets.resume.projectRoot.constructorPath;
  const resumeChecked = sourceIndex(
    targets.resume.checked.sources.inputs,
    resumeRoot,
    "static resume checked sources",
  );
  const resumeDelivered = sourceIndex(
    targets.resume.delivered.resolverGraph.sources,
    resumeRoot,
    "static resume delivered sources",
  );

  for (const rawModule of capture.privateQualification.compilerModules) {
    const module = asData(rawModule, "static resume compiler module");
    const key = filenameKey(resumeRoot, string(module.filename, "static resume compiler filename"));
    const checked = resumeChecked.get(key);
    const delivered = resumeDelivered.get(key);

    if (
      !checked ||
      !delivered ||
      checked.source !== delivered.source ||
      checked.digest !== delivered.digest
    )
      throw new TypeError(
        "Static resume compiler module is absent from its paired checked and delivered source",
      );
  }

  const serverRoot = targets.server.projectRoot.constructorPath;
  const serverChecked = sourceIndex(
    targets.server.checked.sources.inputs,
    serverRoot,
    "static server checked sources",
  );
  const serverDelivered = sourceIndex(
    targets.server.delivered.resolverGraph.sources,
    serverRoot,
    "static server delivered sources",
  );

  for (const rawModule of nativeCompilerModules) {
    const module = asData(rawModule, "static server compiler module");
    const key = filenameKey(serverRoot, string(module.filename, "static server compiler filename"));
    const checked = serverChecked.get(key);
    const delivered = serverDelivered.get(key);

    if (
      !checked ||
      !delivered ||
      checked.source !== delivered.source ||
      checked.digest !== delivered.digest
    )
      throw new TypeError(
        "Static server compiler module is absent from its checked and delivered source",
      );
  }

  const planRows = nativeStagedFiles.filter((row) => row.kind === "server-plans");

  if (planRows.length !== 1 || planRows[0]!.artifactPath !== "static-plans.mjs")
    throw new TypeError("Static native output must retain exactly its static-plans.mjs module");

  const planRow = planRows[0]!;
  const planSource = string(
    asData(planRow, "static plans module").source,
    "static plans staged source",
  );
  const planModuleFilename = string(planRow.sourceFilename, "static plans compiler filename");
  const planModuleKey = filenameKey(serverRoot, planModuleFilename);
  const planModules = nativeCompilerModules
    .map((raw) => asData(raw, "static native compiler module"))
    .filter(
      (module) =>
        filenameKey(serverRoot, string(module.filename, "static native compiler filename")) ===
        planModuleKey,
    );

  if (planModules.length !== 1)
    throw new TypeError("Static plans must have one exact retained compiler module");

  const planModule = planModules[0]!;
  const planChecked = serverChecked.get(planModuleKey);
  const planDelivered = serverDelivered.get(planModuleKey);
  const planCode = string(planModule.code, "static plans compiler code");

  if (
    filenameKey(serverRoot, string(planModule.filename, "static plans compiler filename")) !==
      planModuleKey ||
    !planChecked ||
    !planDelivered ||
    planChecked.source !== planDelivered.source ||
    planChecked.digest !== planDelivered.digest
  )
    throw new TypeError("Static plans source is not the exact paired checked and delivered input");

  if (population !== undefined) {
    const identityGraphs = capture.identityGraphs;

    if (identityGraphs === undefined)
      throw new TypeError("Finite static plans lost their captured route input graphs");

    assertNativeStaticBuildPlanModuleValue(
      planModuleFilename,
      planChecked.source,
      population,
      identityGraphs,
      "ts",
      undefined,
      retainedPopulationGraph,
    );
  } else if (bootstrap !== undefined && capture.identityGraphs === undefined) {
    const expectedPlanSource =
      "const plans = Object.freeze(" + JSON.stringify([bootstrap]) + ");\nexport { plans };\n";

    if (planChecked.source !== expectedPlanSource)
      throw new TypeError(
        "Checked static plans source must serialize the exact captured bootstrap value",
      );

    assertSameData(
      readNativeStaticPlanModuleValue(planModuleFilename, planChecked.source),
      [bootstrap],
      "complete static bootstrap and checked static plans value",
    );
  } else if (bootstrap !== undefined) {
    const identityGraphs = capture.identityGraphs;

    if (identityGraphs === undefined)
      throw new TypeError("Legacy static plans lost their captured route input graph");

    assertNativeStaticRowPlanModuleValue(
      planModuleFilename,
      planChecked.source,
      [bootstrap],
      identityGraphs,
      "ts",
    );
  } else throw new TypeError("Static plan source lost its selected capture");

  const planRuntimeRows = array(
    nativeBundle.compilerRuntimeRedirections,
    "static compiler Runtime redirections",
  ).map((raw, index) =>
    fields(raw, "static compiler Runtime redirect " + index, [
      "compilerFilename",
      "artifactPath",
      "sourceSpecifier",
      "redirectedSpecifier",
      "runtimeFilename",
      "runtimeArtifactPath",
    ]),
  );
  const planRuntimeRedirect = planRuntimeRows.find(
    (row) =>
      filenameKey(serverRoot, string(row.compilerFilename, "static compiler filename")) ===
        planModuleKey && row.artifactPath === planRow.artifactPath,
  );

  if (!planRuntimeRedirect || planRuntimeRedirect.sourceSpecifier !== runtimeSpecifier)
    throw new TypeError("Static plans module has no exact authenticated Runtime redirect row");

  if (population !== undefined) {
    const identityGraphs = capture.identityGraphs;

    if (identityGraphs === undefined)
      throw new TypeError("Finite static plans lost their captured route input graphs");

    assertNativeStaticBuildPlanModuleValue(
      planModuleFilename,
      planCode,
      population,
      identityGraphs,
      "js",
      runtimeSpecifier,
      retainedPopulationGraph,
    );
    assertNativeStaticBuildPlanModuleValue(
      planRow.artifactPath,
      planSource,
      population,
      identityGraphs,
      "js",
      string(planRuntimeRedirect.redirectedSpecifier, "staged static Runtime specifier"),
      retainedPopulationGraph,
    );
  } else if (bootstrap !== undefined && capture.identityGraphs === undefined) {
    assertSameData(
      readNativeStaticPlanModuleValue(planModuleFilename, planCode, runtimeSpecifier),
      [bootstrap],
      "complete static bootstrap and retained compiled static plans value",
    );
    assertSameData(
      readNativeStaticPlanModuleValue(
        planRow.artifactPath,
        planSource,
        string(planRuntimeRedirect.redirectedSpecifier, "staged static Runtime specifier"),
      ),
      [bootstrap],
      "complete static bootstrap and actual staged static plans value",
    );
  } else if (bootstrap !== undefined) {
    const identityGraphs = capture.identityGraphs;

    if (identityGraphs === undefined)
      throw new TypeError("Legacy static plans lost their captured route input graph");

    assertNativeStaticRowPlanModuleValue(
      planModuleFilename,
      planCode,
      [bootstrap],
      identityGraphs,
      "js",
      runtimeSpecifier,
    );
    assertNativeStaticRowPlanModuleValue(
      planRow.artifactPath,
      planSource,
      [bootstrap],
      identityGraphs,
      "js",
      string(planRuntimeRedirect.redirectedSpecifier, "staged static Runtime specifier"),
    );
  } else throw new TypeError("Static plan source lost its selected capture");

  const entryOutput = nativeOutputGraph.find(
    (raw) => asData(raw, "static native graph row").path === framework.entryPath,
  );

  if (entryOutput === undefined)
    throw new TypeError("Static native output graph has no output row for static-entry.mjs");

  const entryOutputData = asData(entryOutput, "static native entry output");
  const entryPoint = entryOutputData.entryPoint;

  if (typeof entryPoint !== "string")
    throw new TypeError("Static native output graph has no actual source for static-entry.mjs");

  const entrySourceFilename = staticSourceMetadataFilename(entryPoint, "native");
  const entryCompilerModules = nativeCompilerModules
    .map((raw) => asData(raw, "static native compiler module"))
    .filter(
      (module) =>
        filenameKey(serverRoot, string(module.filename, "static native compiler filename")) ===
        filenameKey(serverRoot, entrySourceFilename),
    );

  if (entryCompilerModules.length !== 1)
    throw new TypeError("Static Bun entry output must bind one retained native compiler module");

  const entryModule = entryCompilerModules[0]!;
  const entryModuleFilename = string(entryModule.filename, "static native entry compiler filename");
  const entrySource = string(entryModule.code, "static native entry compiler source");
  const entryImports = nativeModuleSpecifiers(entryModuleFilename, entrySource);
  const resolveSourceImport = (importer: string, specifier: string): string | undefined => {
    if (!specifier.startsWith(".")) return undefined;

    const absoluteImporter = win32.isAbsolute(importer)
      ? importer
      : win32.resolve(serverRoot, importer);
    const resolved = win32.resolve(win32.dirname(absoluteImporter), specifier);

    return filenameKey(serverRoot, resolved);
  };
  const planSourceImports = entryImports.filter(
    (specifier) => resolveSourceImport(entryModuleFilename, specifier) === planModuleKey,
  );

  if (planSourceImports.length !== 1)
    throw new TypeError(
      "Static entry source must import the exact checked static-plans module once",
    );

  const planArtifactImports = array(entryOutputData.imports, "static entry output imports")
    .map((raw) => asData(raw, "static entry output import"))
    .filter(
      (row) =>
        staticOutputReference(
          string(row.path, "static entry output import path"),
          framework.entryPath,
          "native",
        ) === planRow.artifactPath,
    );

  if (planArtifactImports.length !== 1 || planArtifactImports[0]!.external !== true)
    throw new TypeError(
      "The actual Bun entry graph must externalize its one static-plans.mjs import",
    );

  const factoryArtifactImports = array(entryOutputData.imports, "static entry output imports")
    .map((raw) => asData(raw, "static entry output import"))
    .filter(
      (row) =>
        staticOutputReference(
          string(row.path, "static entry output import path"),
          framework.entryPath,
          "native",
        ) === framework.factoryPath,
    );

  if (factoryArtifactImports.length !== 1 || factoryArtifactImports[0]!.external !== true)
    throw new TypeError(
      "The actual Bun entry graph must import the independently verified Hosting factory module",
    );

  const selectedConfiguration = asData(
    selection.configuration,
    "static selected project configuration",
  );
  let expectedProjectPolicy: Readonly<Record<string, unknown>>;

  if (population !== undefined) {
    if (
      !Object.hasOwn(selectedConfiguration, "channelDefaults") ||
      selectedConfiguration.channelDefaults === undefined
    )
      throw new TypeError("Finite static configuration has no normalized channel defaults");

    expectedProjectPolicy = Object.freeze({
      allowUnsafeEmbed: selectedConfiguration.allowUnsafeEmbed === true,
      channelDefaults: selectedConfiguration.channelDefaults,
    });
  } else
    expectedProjectPolicy = Object.freeze({
      allowUnsafeEmbed: selectedConfiguration.allowUnsafeEmbed === true,
      ...(Object.hasOwn(selectedConfiguration, "channelDefaults")
        ? { channelDefaults: selectedConfiguration.channelDefaults }
        : {}),
    });

  const expectedInputFilename = win32.join(
    serverRoot,
    ".hesperia",
    "generated",
    population === undefined ? "static-input.ts" : "static-build-input.ts",
  );
  const expectedInputKey = filenameKey(serverRoot, expectedInputFilename);
  const selectedManifestRoutes = array(
    asData(selection.routeManifest, "selected static manifest").routes,
    "selected static manifest routes",
  ).map((route) => asData(route, "selected static manifest route"));
  const staticRouteIds =
    population?.routes.map((route) => route.routeId) ??
    (bootstrap === undefined ? [] : [bootstrap.routePlan.routeId]);
  const staticCompositionSpecifiers = staticRouteIds.map((routeId) => {
    const token = createHash("sha256").update(routeId).digest("hex").slice(0, 24);
    const compositionFilename = win32.join(
      serverRoot,
      ".hesperia",
      "generated",
      "static-route-compositions",
      token + ".ts",
    );
    const path = win32
      .relative(win32.dirname(expectedInputFilename), compositionFilename)
      .replaceAll("\\", "/");

    return path.startsWith(".") ? path : "./" + path;
  });
  const staticRouteModuleSpecifiers = staticRouteIds.map((routeId) => {
    const routes = selectedManifestRoutes.filter((route) => route.id === routeId);

    if (routes.length !== 1)
      throw new TypeError("A selected static page must match one manifest route");

    const files = asData(routes[0]!.files, "selected static route files");

    if (files.route === undefined) return undefined;

    const filename = string(files.route, "selected static route module filename");
    const path = win32
      .relative(win32.dirname(expectedInputFilename), filename)
      .replaceAll("\\", "/");
    const specifier = path.startsWith(".") ? path : "./" + path;
    const key = resolveSourceImport(expectedInputFilename, specifier);
    const checked = key === undefined ? undefined : serverChecked.get(key);
    const delivered = key === undefined ? undefined : serverDelivered.get(key);

    if (
      key !== filenameKey(serverRoot, filename) ||
      !checked ||
      !delivered ||
      checked.source !== delivered.source ||
      checked.digest !== delivered.digest
    )
      throw new TypeError(
        "The selected static route module differs from its checked and delivered source",
      );

    return specifier;
  });

  if (staticRouteHeaders)
    bindStaticRouteHeaderCapture(
      staticRouteHeaders,
      selection.routeManifest,
      staticRouteIds,
      serverRoot,
      serverChecked,
      serverDelivered,
      nativeCompilerModules,
    );

  if (staticLoads)
    bindStaticLoadCapture(
      staticLoads,
      selection.routeManifest,
      staticRouteIds,
      population?.plans ?? (bootstrap === undefined ? [] : [bootstrap]),
      serverRoot,
      serverChecked,
      serverDelivered,
      nativeCompilerModules,
    );

  const factorySourceImports = entryImports.filter((specifier) => {
    const filename = resolveSourceImport(entryModuleFilename, specifier);
    const source = filename === undefined ? undefined : serverChecked.get(filename)?.source;

    if (source === undefined || filename === undefined) return false;

    if (filename !== expectedInputKey) return false;

    try {
      if (population !== undefined)
        assertNativeStaticBuildInputFactory(
          filename,
          source,
          population,
          selection.routeManifest,
          expectedProjectPolicy,
          policy.progressivePolicy.maxBoundaryCount,
          staticCompositionSpecifiers,
          staticRouteModuleSpecifiers,
          "ts",
          undefined,
          staticRouteHeaders,
          staticLoads,
        );
      else
        assertNativeStaticInputFactory(
          filename,
          source,
          staticRouteIds,
          staticRouteModuleSpecifiers,
          staticRouteHeaders,
          staticLoads,
          staticCompositionSpecifiers,
        );

      return true;
    } catch {
      return false;
    }
  });

  if (factorySourceImports.length !== 1)
    throw new TypeError(
      population !== undefined
        ? "Finite static entry must import its exact checked build input factory once"
        : "Static entry must import one checked bootstrap-preserving input factory",
    );

  const factorySourceSpecifier = factorySourceImports[0];

  if (factorySourceSpecifier === undefined)
    throw new TypeError("Static entry input factory import is absent");

  const factoryModuleKey = resolveSourceImport(entryModuleFilename, factorySourceSpecifier);
  const factorySourceData =
    factoryModuleKey === undefined ? undefined : serverChecked.get(factoryModuleKey);
  const factorySource = factorySourceData?.source;

  if (!factoryModuleKey || !factorySource || !factorySourceData)
    throw new TypeError("Static entry input factory is absent from its checked source graph");

  if (population !== undefined) {
    if (
      factoryModuleKey !== expectedInputKey ||
      factorySourceSpecifier !== "./static-build-input.ts"
    )
      throw new TypeError(
        "Finite static entry does not import its exact generated build input source",
      );

    assertNativeStaticBuildInputFactory(
      factoryModuleKey,
      factorySource,
      population,
      selection.routeManifest,
      expectedProjectPolicy,
      policy.progressivePolicy.maxBoundaryCount,
      staticCompositionSpecifiers,
      staticRouteModuleSpecifiers,
      "ts",
      undefined,
      staticRouteHeaders,
      staticLoads,
    );

    for (let index = 0; index < population.routes.length; index += 1) {
      const route = population.routes[index];
      const compositionSpecifier = staticCompositionSpecifiers[index];

      if (route === undefined || compositionSpecifier === undefined)
        throw new TypeError("Finite static composition source roster is incomplete");

      const compositionKey = resolveSourceImport(factoryModuleKey, compositionSpecifier);
      const checkedComposition =
        compositionKey === undefined ? undefined : serverChecked.get(compositionKey);
      const deliveredComposition =
        compositionKey === undefined ? undefined : serverDelivered.get(compositionKey);
      const compositionFilename = win32.join(
        serverRoot,
        ".hesperia",
        "generated",
        "static-route-compositions",
        createHash("sha256").update(route.routeId).digest("hex").slice(0, 24) + ".ts",
      );

      if (
        !compositionKey ||
        filenameKey(serverRoot, compositionFilename) !== compositionKey ||
        !checkedComposition ||
        !deliveredComposition ||
        checkedComposition.source !== deliveredComposition.source ||
        checkedComposition.digest !== deliveredComposition.digest
      )
        throw new TypeError(
          "Finite static route composition differs from its checked and delivered source",
        );

      const routeBootstraps: readonly FilesystemStaticBootstrapPlanV1[] = population.plans.filter(
        (plan) => plan.routePlan.routeId === route.routeId,
      );

      if (routeBootstraps.length !== route.rowCount)
        throw new TypeError(
          "Finite static route composition plans differ from its actual row count",
        );

      const layoutCounts = routeBootstraps.map((bootstrap) => {
        const layouts = bootstrap.compositionPlan.composition.layouts;

        if (!Array.isArray(layouts))
          throw new TypeError("Finite static route plan has no actual composition layout list");

        return layouts.length;
      });
      const expectedLayoutCount = layoutCounts[0];

      if (layoutCounts.some((count) => count !== expectedLayoutCount))
        throw new TypeError("Finite static route variants disagree on their composition layouts");

      assertNativeStaticCompositionFrame(
        compositionKey,
        checkedComposition.source,
        route.routeId,
        expectedLayoutCount,
      );
    }

    const inputCompilerModules = nativeCompilerModules
      .map((raw) => asData(raw, "static native compiler module"))
      .filter(
        (module) =>
          filenameKey(serverRoot, string(module.filename, "static input compiler filename")) ===
          expectedInputKey,
      );

    if (inputCompilerModules.length !== 1)
      throw new TypeError("Finite static input factory must have one exact compiler module");

    const inputCompilerModule = inputCompilerModules[0];

    if (inputCompilerModule === undefined)
      throw new TypeError("Finite static input compiler module is absent");

    assertNativeStaticBuildInputFactory(
      factoryModuleKey,
      string(inputCompilerModule.code, "static input compiler code"),
      population,
      selection.routeManifest,
      expectedProjectPolicy,
      policy.progressivePolicy.maxBoundaryCount,
      staticCompositionSpecifiers,
      staticRouteModuleSpecifiers,
      "js",
      runtimeSpecifier,
      staticRouteHeaders,
      staticLoads,
    );
  } else {
    if (factoryModuleKey !== expectedInputKey || factorySourceSpecifier !== "./static-input.ts")
      throw new TypeError("Static entry does not import its exact generated input source");

    if (bootstrap === undefined || staticCompositionSpecifiers.length !== 1)
      throw new TypeError("Static entry has no exact selected composition");

    const compositionKey = resolveSourceImport(factoryModuleKey, staticCompositionSpecifiers[0]!);
    const checkedComposition =
      compositionKey === undefined ? undefined : serverChecked.get(compositionKey);
    const deliveredComposition =
      compositionKey === undefined ? undefined : serverDelivered.get(compositionKey);

    if (
      !compositionKey ||
      !checkedComposition ||
      !deliveredComposition ||
      checkedComposition.source !== deliveredComposition.source ||
      checkedComposition.digest !== deliveredComposition.digest
    )
      throw new TypeError("Static route composition differs from its checked and delivered source");

    assertNativeStaticCompositionFrame(
      compositionKey,
      checkedComposition.source,
      bootstrap.routePlan.routeId,
      bootstrap.compositionPlan.composition.layouts.length,
    );

    assertNativeStaticInputFactory(
      factoryModuleKey,
      factorySource,
      staticRouteIds,
      staticRouteModuleSpecifiers,
      staticRouteHeaders,
      staticLoads,
      staticCompositionSpecifiers,
    );
    const compiledInputs = nativeCompilerModules
      .map((raw) => asData(raw, "static input compiler module"))
      .filter(
        (module) =>
          filenameKey(serverRoot, string(module.filename, "static input compiler filename")) ===
          expectedInputKey,
      );

    if (compiledInputs.length !== 1)
      throw new TypeError("Static input factory must retain one exact compiler module");

    assertNativeStaticInputFactoryEmission(
      factoryModuleKey,
      factorySource,
      string(compiledInputs[0]!.code, "static input compiler code"),
      staticRouteIds,
      staticRouteModuleSpecifiers,
      runtimeSpecifier,
      staticRouteHeaders,
      staticLoads,
      staticCompositionSpecifiers,
    );
    assertSameData(
      readNativeStaticInputFactoryValue(factoryModuleKey, factorySource, "manifest"),
      selection.routeManifest,
      "static input factory manifest and checked route selection",
    );
    assertSameData(
      readNativeStaticInputFactoryValue(factoryModuleKey, factorySource, "projectPolicy"),
      expectedProjectPolicy,
      "static input factory project policy and checked configuration",
    );
  }

  const tupleImports = nativeDynamicModuleSpecifiers(entryModuleFilename, entrySource);

  if (
    tupleImports.length !== 3 ||
    tupleImports[0] !== factorySourceSpecifier ||
    tupleImports[1] !== planSourceImports[0]
  )
    throw new TypeError(
      "Static entry Promise.all must load the checked input factory and exact plans module in order",
    );

  const staticRuntimeSpecifier = tupleImports[2]!;
  const bridgeRows = nativeStagedFiles.filter((row) => row.kind === "native-owner-bridge");

  if (bridgeRows.length !== 1 || bridgeRows[0]!.artifactPath !== framework.bridgePath)
    throw new TypeError("Static entry must retain its one authenticated native-owner bridge");

  const bridgeSourceKey = filenameKey(serverRoot, bridgeRows[0]!.sourceFilename);
  const bridgeSourceImports = entryImports.filter(
    (specifier) => resolveSourceImport(entryModuleFilename, specifier) === bridgeSourceKey,
  );

  if (bridgeSourceImports.length !== 1)
    throw new TypeError("Static entry must import its exact captured native-owner bridge once");

  const entrySourceKey = filenameKey(serverRoot, entryModuleFilename);

  if (population !== undefined) {
    const typedEntrySource = serverChecked.get(entrySourceKey)?.source;

    if (typedEntrySource === undefined)
      throw new TypeError("Finite static entry has no exact checked TypeScript source");

    assertNativeStaticBuildEntryProgram(
      entryModuleFilename,
      typedEntrySource,
      entrySource,
      bridgeSourceImports[0]!,
      factorySourceSpecifier,
      planSourceImports[0]!,
      staticRuntimeSpecifier,
      expectedBuildIdentity,
      renderIdentity,
      runtimeSpecifier,
    );
  } else if (bootstrap !== undefined)
    assertNativeStaticEntryProgram(
      entryModuleFilename,
      entrySource,
      bridgeSourceImports[0]!,
      factorySourceSpecifier,
      planSourceImports[0]!,
      staticRuntimeSpecifier,
      expectedBuildIdentity,
      runtimeSpecifier,
    );
  else throw new TypeError("Static entry Program lost its selected plan source");

  const assertStaticRuntimeEdge = (graphValue: unknown, label: string): void => {
    const graph = asData(graphValue, label);
    const matches = array(graph.edges, label + " edges").filter((raw) => {
      const edge = asData(raw, label + " edge");
      const observed = asData(edge.observed, label + " observed edge");

      return (
        filenameKey(serverRoot, string(observed.from, label + " importer")) === entrySourceKey &&
        observed.specifier === staticRuntimeSpecifier
      );
    });

    if (matches.length !== 1)
      throw new TypeError(
        label + " does not retain the static entry import of its Hosting factory",
      );

    const result = asData(
      asData(matches[0], label + " matching edge").result,
      label + " matching result",
    );

    if (
      result.kind !== "resolved" ||
      filenameKey(serverRoot, string(result.filename, label + " factory resolution")) !==
        filenameKey(serverRoot, raw.factoryFilename)
    )
      throw new TypeError(
        label + " static Hosting import differs from the independently verified factory source",
      );
  };

  assertStaticRuntimeEdge(
    targets.server.checked.nativeRequestGraph.graph,
    "Checked static native graph",
  );
  assertStaticRuntimeEdge(targets.server.delivered.resolverGraph, "Delivered static native graph");

  const nativeOutputsByPath = new Map(
    nativeOutputGraph.map((raw) => {
      const output = asData(raw, "static Native output");

      return [string(output.path, "static Native output path"), output] as const;
    }),
  );
  const reachableNativeOutputs = new Set<string>();
  const pendingNativeOutputs = [framework.entryPath];

  for (const path of pendingNativeOutputs) {
    if (reachableNativeOutputs.has(path)) continue;
    const output = nativeOutputsByPath.get(path);

    if (!output) throw new TypeError("The static Native output graph lost a reachable output");
    reachableNativeOutputs.add(path);

    for (const raw of array(output.imports, "static Native output imports")) {
      const imported = asData(raw, "static Native output import");

      if (imported.external === true) continue;
      const reference = staticOutputReference(
        string(imported.path, "static Native output import path"),
        path,
        "native",
      );

      if (reference !== undefined && nativeOutputsByPath.has(reference))
        pendingNativeOutputs.push(reference);
    }
  }

  for (const specifier of staticRouteModuleSpecifiers) {
    if (specifier === undefined) continue;
    const expectedRouteKey = resolveSourceImport(expectedInputFilename, specifier);

    for (const [graphValue, label] of [
      [targets.server.checked.nativeRequestGraph.graph, "checked"],
      [targets.server.delivered.resolverGraph, "delivered"],
    ] as const) {
      const graph = asData(graphValue, label + " static route graph");
      const matches = array(graph.edges, label + " static route edges").filter((raw) => {
        const edge = asData(raw, label + " static route edge");
        const observed = asData(edge.observed, label + " static route observed edge");

        return (
          filenameKey(serverRoot, string(observed.from, label + " static route importer")) ===
            expectedInputKey && observed.specifier === specifier
        );
      });

      if (matches.length !== 1)
        throw new TypeError("The " + label + " graph must retain the selected route import");

      const result = asData(
        asData(matches[0], label + " route edge").result,
        label + " route result",
      );

      if (
        result.kind !== "resolved" ||
        filenameKey(serverRoot, string(result.filename, label + " route resolution")) !==
          expectedRouteKey
      )
        throw new TypeError("The " + label + " route import resolves to a different source");
    }

    const emitted = [...reachableNativeOutputs].some((path) => {
      const output = nativeOutputsByPath.get(path)!;
      const inputs = asData(output.inputs, "static route output inputs");

      return Object.keys(inputs).some(
        (input) =>
          filenameKey(serverRoot, staticSourceMetadataFilename(input, "native")) ===
          expectedRouteKey,
      );
    });

    if (!emitted)
      throw new TypeError("The selected static route is absent from the Native output graph");
  }

  const generatedNativeArtifactMap = validateStaticGeneratedNativeMap(
    evidence.generatedNativeArtifactMap,
    nativeCompilerModules,
    nativeStagedFiles,
    nativeOutputGraph,
    framework,
    files,
    serverRoot,
    population !== undefined,
  );

  validateStaticOutputRoots(
    nativeOutputGraph,
    nativeCompilerModules,
    serverRoot,
    "native",
    framework.entryPath,
  );
  validateStaticOutputRoots(
    capture.privateQualification.outputGraph,
    capture.privateQualification.compilerModules,
    resumeRoot,
    "resume",
    capture.privateQualification.entryPath,
  );
  const nativeGraphOutputs = new Set(nativeOutputPinPaths);

  validateStaticOutputGraphRelations(
    nativeOutputGraph,
    nativeGraphOutputs,
    serverChecked,
    serverDelivered,
    serverRoot,
    "native",
    policy,
    stagedPathSet,
    new Set(),
    expectedBuildIdentity,
  );
  const privateGraphPaths = capture.privateQualification.outputGraph.map((row) => row.path);

  if (
    new Set(privateGraphPaths).size !== privateGraphPaths.length ||
    JSON.stringify(privateGraphPaths.slice().sort()) !==
      JSON.stringify(privateFilePaths.slice().sort())
  )
    throw new TypeError(
      "Private qualification output graph must name its exact pinned module files",
    );

  const privateCssPaths = new Set(
    capture.privateQualification.stagedFiles.map((row) => row.artifactPath),
  );

  validateStaticOutputGraphRelations(
    capture.privateQualification.outputGraph,
    new Set(privateGraphPaths),
    resumeChecked,
    resumeDelivered,
    resumeRoot,
    "resume",
    policy,
    new Set(),
    privateCssPaths,
    expectedBuildIdentity,
  );
  bindNativeGraphBridgeAlias(
    targets.server,
    nativeStagedFiles,
    generatedNativeArtifactMap,
    expectedBuildIdentity,
    root,
  );
  bindCompilerRuntimeEntries(
    targets.server.checked.nativeRequestGraph.graph,
    runtimeSpecifier,
    raw,
    root,
    ownerAssociation,
  );
  bindCompilerRuntimeEntries(
    targets.server.delivered.resolverGraph,
    runtimeSpecifier,
    raw,
    root,
    ownerAssociation,
  );
  bindNativeOwnerBridgeCompilerEntry(
    targets.server.checked.resolverGraph,
    ownerAssociation,
    root,
    "checked static bridge creator request",
  );
  bindNativeOwnerBridgeCompilerEntry(
    targets.server.delivered.resolverGraph,
    ownerAssociation,
    root,
    "delivered static bridge creator request",
  );
  bindPairedEmission(
    evidence.pairedEmission,
    targetData,
    nativeCompilerModules,
    hydratedStatic
      ? array(
          asData(staticOutput.managedResume, "static managed resume output").compilerModules,
          "static managed compiler modules",
        )
      : capture.privateQualification.compilerModules,
    evidence.inputSelection,
    expectedBuildIdentity,
    runtimeSpecifier,
    root,
  );

  validateNativeSourceEmission(
    nativeSourceEmission,
    targets.server,
    files,
    nativeOutputGraph,
    generatedNativeArtifactMap,
    nativeStagedFiles,
  );
  bindNativeSourceEmissionPair(
    evidence.pairedEmission,
    nativeSourceEmission,
    root,
    "worker-request",
  );

  if (nativeSourceEmission.staticProviderRole)
    bindNativeSourceEmissionPair(
      nativeSourceEmission.staticProviderRole.pair,
      nativeSourceEmission,
      root,
      "static-provider-input",
    );

  const actualBindings = readNativeStaticClosureReferencePair(
    evidence.bindings,
    targets,
    expectedBuildIdentity,
  );

  for (let index = 0; index < staticPlans.length; index += 1) {
    const plan = staticPlans[index];

    if (plan === undefined)
      throw new TypeError("Static closure capture contains an absent plan record");

    assertStaticPlanClosureReferences(
      plan.closureReferences,
      actualBindings,
      expectedBuildIdentity,
      index,
    );
  }

  if (
    actualBindings.serverClosure.evidenceRef !== evidencePath ||
    actualBindings.resumeClosure.evidenceRef !== evidencePath ||
    !files.has(actualBindings.serverClosure.evidenceRef) ||
    !files.has(actualBindings.resumeClosure.evidenceRef)
  )
    throw new TypeError(
      "Static closure references are not backed by their actual server evidence bytes",
    );

  assertSameData(submittedBindings, actualBindings, "static reconstructed closure bindings");

  return actualBindings;
}

function readStaticOutputPins(
  value: unknown,
  label: string,
): readonly { readonly path: string; readonly sha256: string }[] {
  const pins = array(value, label).map((raw) => {
    const row = fields(raw, label + " row", ["path", "sha256"]);
    const path = string(row.path, label + " path");
    const sha256 = bareDigest(row.sha256, label + " digest");

    assertStaticRelativeArtifactPath(path, label + " path");

    return Object.freeze({ path, sha256 });
  });
  const paths = pins.map((pin) => pin.path);

  if (new Set(paths).size !== paths.length) throw new TypeError(label + " repeat an output path");

  return Object.freeze(pins);
}

function assertStaticRelativeArtifactPath(value: string, label: string): void {
  if (
    !value ||
    value.includes("\0") ||
    value.includes("\\") ||
    value.startsWith("/") ||
    value.split("/").some((segment) => !segment || segment === "." || segment === "..") ||
    posix.normalize(value) !== value
  )
    throw new TypeError(label + " must be a canonical relative artifact path");
}

/**
 * Reconstruct only the early server/resume closure cohort used by the pre-row Native entry.
 *
 * This role consumes no final route plan, bootstrap, output capture, or resolved row. Its byte map
 * is separate from the later static document capture, while the existing target, package, resolver,
 * and configuration-source readers remain the authority for the evidence they already own.
 */
export async function verifyNativeStaticEntriesClosureRecords(
  files: ReadonlyMap<string, Uint8Array>,
  resumeQualificationFiles: ReadonlyMap<string, Uint8Array>,
  framework: VerifiedNativeStaticEntriesFrameworkCaptureV1,
  policy: NativeTargetPolicyV1,
  expectedBuildIdentity: string,
  selection: {
    readonly routeId: string;
    readonly importerArtifactPath: string;
    readonly routeArtifactPath: string;
    readonly bridgeArtifactPath: string;
    readonly compilerRuntimeImport: NativeStaticEntriesCompilerRuntimeImportV1;
    readonly projectPolicy: unknown;
    readonly maxBoundaryCount: number;
  },
): Promise<ClosedClosureBindingsV1> {
  const evidence: NativeStaticEntriesPreRowEvidenceV1 = framework.preRowEvidence;
  const route = evidence.route;

  if (
    evidence.buildIdentity !== expectedBuildIdentity ||
    JSON.stringify(evidence.nativePolicy) !== JSON.stringify(policy) ||
    route.routeId !== selection.routeId ||
    route.importerArtifactPath !== selection.importerArtifactPath ||
    route.routeArtifactPath !== selection.routeArtifactPath ||
    route.bridgeArtifactPath !== selection.bridgeArtifactPath ||
    route.bridgeArtifactPath !== framework.bridgePath ||
    !sameData(selection.compilerRuntimeImport, evidence.compilerRuntimeImport) ||
    !files.has(route.importerArtifactPath) ||
    !files.has(route.routeArtifactPath) ||
    !files.has(route.bridgeArtifactPath)
  )
    throw new TypeError("Pre-row closure evidence differs from the actual selected source modules");

  if (
    !Number.isSafeInteger(selection.maxBoundaryCount) ||
    selection.maxBoundaryCount <= 0 ||
    selection.maxBoundaryCount !== policy.progressivePolicy.maxBoundaryCount
  )
    throw new TypeError("Pre-row static entries boundary limit differs from Native policy");

  const targets = evidence.targets;

  assertNativePackageImportGraphCohort(targets);
  const root = targets.projectRoot.constructorPath;
  const raw = readRawArtifactMap(evidence.rawNativeArtifactMap);
  const rawByPath = authenticateRawArtifacts(raw, framework, files, root);
  const ownerAssociation = validateNativeStaticEntriesOutputCapture(
    evidence.nativeOutputCapture,
    evidence.generatedNativeArtifactMap,
    evidence.compilerRuntimeImport,
    targets,
    framework,
    files,
    raw,
    root,
  );

  validateNativeStaticEntriesResumeQualification(
    evidence.resumeQualification,
    targets,
    resumeQualificationFiles,
    files,
    policy,
    expectedBuildIdentity,
    root,
  );
  const targetData = [
    asData(targets.server, "pre-row server target"),
    asData(targets.resume, "pre-row resume target"),
  ];

  bindNativeCheckingInputs(
    targets.server.checked.sources.inputs,
    targets.server.checked.nativeRequestGraph.graph.sources,
    root,
  );
  bindPreRowCompilerRuntimeImport(
    evidence.compilerRuntimeImport,
    targets.server.checked.nativeRequestGraph.graph,
    targets.server.checked.sources.inputs,
    raw,
    rawByPath,
    framework,
    root,
  );
  bindCompilerRuntimeEntries(
    targets.server.checked.nativeRequestGraph.graph,
    evidence.compilerRuntimeImport.specifier,
    raw,
    root,
    ownerAssociation,
  );
  bindCompilerRuntimeEntries(
    targets.server.delivered.resolverGraph,
    evidence.compilerRuntimeImport.specifier,
    raw,
    root,
    ownerAssociation,
  );
  bindNativeOwnerBridgeCompilerEntry(
    targets.server.checked.resolverGraph,
    ownerAssociation,
    root,
    "checked pre-row bridge creator request",
  );
  bindNativeOwnerBridgeCompilerEntry(
    targets.server.delivered.resolverGraph,
    ownerAssociation,
    root,
    "delivered pre-row bridge creator request",
  );

  for (const target of targetData) {
    const checked = asData(target.checked, "pre-row checked target");
    const delivered = asData(target.delivered, "pre-row delivered target");

    bindRawGraph(checked.resolverGraph, raw, rawByPath, framework, root);
    bindRawGraph(
      delivered.resolverGraph,
      raw,
      rawByPath,
      framework,
      root,
      target.target === "server",
    );

    if (checked.nativeRequestGraph !== null) {
      const request = asData(checked.nativeRequestGraph, "pre-row native request graph");

      bindRawGraph(request.graph, raw, rawByPath, framework, root, true);
      bindInstalledImports(request.graph, raw, framework, policy, root);
      const graph = asData(request.graph, "pre-row native request resolver graph");
      const rawNames = new Set(raw.sources.map((item) => filenameKey(root, item.filename)));
      const expectedEdges = array(graph.edges, "pre-row native request edges").filter((edge) => {
        const observed = asData(
          asData(edge, "pre-row native edge").observed,
          "pre-row native observed edge",
        );

        return (
          rawNames.has(filenameKey(root, string(observed.from, "pre-row native edge importer"))) ||
          (typeof observed.resolvedFilename === "string" &&
            rawNames.has(filenameKey(root, observed.resolvedFilename)))
        );
      });

      assertSameData(raw.edges, expectedEdges, "pre-row raw native edge population");
    }
  }

  const configuration = evidence.configurationSelection;
  const selectionSource = {
    configurationSource: configuration.configurationSource,
    configSources: configuration.configSources,
  };

  validateConfigurationSourceSelection(
    selectionSource,
    asData(configuration.inputSelectionEvidence, "pre-row configuration selection evidence"),
    root,
    "pre-row input selection",
  );

  if (!Object.hasOwn(configuration.configuration, "channelDefaults"))
    throw new TypeError("Pre-row configuration omits its normalized channel defaults");

  const expectedProjectPolicy = Object.freeze({
    allowUnsafeEmbed: configuration.configuration.allowUnsafeEmbed === true,
    channelDefaults: configuration.configuration.channelDefaults,
  });

  assertSameData(
    selection.projectPolicy,
    expectedProjectPolicy,
    "pre-row project policy and captured configuration",
  );

  const closureBindings = readNativeStaticClosureReferencePair(
    evidence.bindings,
    targets,
    expectedBuildIdentity,
  );
  const submittedBindings = readClosedClosureBindingsV1(evidence.bindings);

  if (!submittedBindings)
    throw new TypeError("Pre-row closure evidence has no exact server/resume binding pair");

  assertSameData(submittedBindings, closureBindings, "pre-row closed target binding pair");

  if (
    closureBindings.serverClosure.evidenceRef !== evidencePath ||
    closureBindings.resumeClosure.evidenceRef !== evidencePath
  )
    throw new TypeError("Pre-row target bindings do not refer to this early closure byte map");

  return closureBindings;
}
function validateNativeStaticEntriesOutputCapture(
  value: unknown,
  generatedMapValue: unknown,
  compilerRuntimeImport: NativeStaticEntriesCompilerRuntimeImportV1,
  targets: NativeClosureTargetsV2,
  framework: VerifiedNativeStaticEntriesFrameworkCaptureV1,
  files: ReadonlyMap<string, Uint8Array>,
  raw: RawArtifactMap,
  root: string,
): NativeOwnerBridgeAssociationV1 {
  const capture = fields(value, "pre-row native output capture", [
    "target",
    "bundle",
    "compilerModules",
    "stagedFiles",
    "outputGraph",
    "files",
  ]);
  const bundle = fields(capture.bundle, "pre-row native output bundle", [
    "entryPath",
    "outputs",
    "outputDigests",
    "sourceEmission",
  ]);

  if (capture.target !== "server" || bundle.entryPath !== framework.entryPath)
    throw new TypeError("Pre-row native output does not bind the fixed entries server entry");

  const outputGraph = array(capture.outputGraph, "pre-row native output graph");
  const bundleGraph = array(bundle.outputs, "pre-row native bundle output graph");

  assertSameData(outputGraph, bundleGraph, "pre-row native output and bundle graphs");
  const graphPaths = outputGraph.map((rawRow) =>
    string(asData(rawRow, "pre-row native output row").path, "pre-row native output path"),
  );

  if (new Set(graphPaths).size !== graphPaths.length)
    throw new TypeError("Pre-row native output graph repeats an output path");

  const outputPins = readStaticOutputPins(bundle.outputDigests, "pre-row native output digests");
  const filePins = readStaticOutputPins(capture.files, "pre-row native file pins");
  const outputPinByPath = new Map(outputPins.map((pin) => [pin.path, pin.sha256]));
  const filePinByPath = new Map(filePins.map((pin) => [pin.path, pin.sha256]));

  if (
    outputPinByPath.size !== graphPaths.length ||
    graphPaths.some((path) => !outputPinByPath.has(path)) ||
    outputPins.some(
      (pin) => !filePinByPath.has(pin.path) || filePinByPath.get(pin.path) !== pin.sha256,
    )
  )
    throw new TypeError("Pre-row Native output pins differ from its actual output graph and files");

  for (const pin of filePins) {
    const bytes = files.get(pin.path);

    if (!bytes || hash(bytes) !== pin.sha256)
      throw new TypeError("Pre-row native file pin differs from its captured bytes: " + pin.path);
  }

  const stagedFiles = array(capture.stagedFiles, "pre-row native staged files").map(
    (rawRow, index) => {
      const row = fields(rawRow, "pre-row native staged file " + index, [
        "kind",
        "sourceFilename",
        "artifactPath",
        "source",
        "sha256",
      ]);
      const kind = string(row.kind, "pre-row native staged kind");

      if (
        ![
          "server-plans",
          "native-owner-bridge",
          "trusted-runtime-source",
          "trusted-package-manifest",
        ].includes(kind)
      )
        throw new TypeError("Pre-row native staged file has an unsupported kind");

      const artifactPath = string(row.artifactPath, "pre-row native staged artifact path");

      assertStaticRelativeArtifactPath(artifactPath, "Pre-row native staged artifact path");

      return Object.freeze({
        kind,
        sourceFilename: string(row.sourceFilename, "pre-row native staged source filename"),
        artifactPath,
        source: text(row.source, "pre-row native staged source"),
        sha256: bareDigest(row.sha256, "pre-row native staged digest"),
      });
    },
  );

  bindStagedOrigins(stagedFiles, raw, root, framework);

  for (const staged of stagedFiles) {
    const bytes = files.get(staged.artifactPath);

    if (
      !bytes ||
      new TextDecoder("utf-8", { fatal: true }).decode(bytes) !== staged.source ||
      hash(new TextEncoder().encode(staged.source)) !== staged.sha256
    )
      throw new TypeError("Pre-row staged source differs from its actual Native bytes");
  }

  const explained = new Set([...graphPaths, ...stagedFiles.map((staged) => staged.artifactPath)]);

  if (explained.size !== filePins.length || filePins.some((pin) => !explained.has(pin.path)))
    throw new TypeError("Pre-row native graph and staged sources do not explain its file pins");

  const generatedMap = array(generatedMapValue, "pre-row generated native artifact map").map(
    (rawRow, index) => {
      const row = fields(rawRow, "pre-row generated native artifact " + index, [
        "sourceFilename",
        "artifactPath",
        "sha256",
      ]);
      const artifactPath = string(row.artifactPath, "pre-row generated native artifact path");

      assertStaticRelativeArtifactPath(artifactPath, "Pre-row generated native artifact path");

      return Object.freeze({
        sourceFilename: string(row.sourceFilename, "pre-row generated native source filename"),
        artifactPath,
        sha256: bareDigest(row.sha256, "pre-row generated native artifact digest"),
      });
    },
  );
  const entryArtifact = generatedMap[0];
  const bridgeArtifact = generatedMap[1];

  if (
    generatedMap.length !== 2 ||
    !entryArtifact ||
    !bridgeArtifact ||
    entryArtifact.artifactPath !== framework.entryPath ||
    bridgeArtifact.artifactPath !== framework.bridgePath ||
    filenameKey(root, compilerRuntimeImport.entryFilename) !==
      filenameKey(root, entryArtifact.sourceFilename)
  )
    throw new TypeError(
      "Pre-row generated Native artifacts must be exactly the entry and owner bridge",
    );

  for (const generated of generatedMap) {
    const bytes = files.get(generated.artifactPath);

    if (!bytes || hash(bytes) !== generated.sha256)
      throw new TypeError(
        "Pre-row generated artifact differs from its actual bytes: " + generated.artifactPath,
      );
  }

  const compilerModules = array(capture.compilerModules, "pre-row Native compiler modules").map(
    (rawRow, index) => {
      const row = fields(rawRow, "pre-row Native compiler module " + index, ["filename", "code"]);
      const filename = string(row.filename, "pre-row Native compiler filename");
      const code = text(row.code, "pre-row Native compiler code");

      nativeModuleSpecifiers(filename, code);

      return Object.freeze({ filename, code });
    },
  );

  const checkedSources = sourceIndex(
    targets.server.checked.sources.inputs,
    root,
    "pre-row Native compiler checked inputs",
  );
  const compilerInputs = compilerModules.map((module) => {
    const checked = checkedSources.get(filenameKey(root, module.filename));

    if (!checked)
      throw new TypeError("A pre-row Native compiler module has no exact checked source digest");

    return Object.freeze({
      filename: module.filename,
      code: module.code,
      sourceDigest: checked.digest,
    });
  });
  const sourceEmission = snapshotNativeSourceEmission(bundle.sourceEmission);

  const compilerEntryModule = compilerModules.find(
    (module) =>
      filenameKey(root, module.filename) === filenameKey(root, entryArtifact.sourceFilename),
  );
  const compilerEntryOriginal = sourceEmission.originals.find(
    (original) =>
      filenameKey(root, original.filename) === filenameKey(root, entryArtifact.sourceFilename),
  );

  if (
    filenameKey(root, sourceEmission.invocation.entrypoint) !==
      filenameKey(root, entryArtifact.sourceFilename) ||
    !compilerEntryModule ||
    !compilerEntryOriginal ||
    compilerEntryOriginal.origin !== "compiler" ||
    compilerEntryOriginal.code !== compilerEntryModule.code
  )
    throw new TypeError(
      "Pre-row source emission, Native compiler code and generated entry map differ",
    );

  assertNativeSourceEmissionCompilerInputs(sourceEmission, compilerInputs, root);
  validateNativeSourceEmission(
    sourceEmission,
    targets.server,
    files,
    outputGraph,
    generatedMap,
    stagedFiles,
  );
  bindNativeGraphBridgeAlias(
    targets.server,
    stagedFiles,
    generatedMap,
    framework.preRowEvidence.buildIdentity,
    root,
  );

  const ownerAssociation = reconstructNativeOwnerBridgeAssociation(
    compilerModules,
    stagedFiles,
    framework,
    raw,
    targets,
    root,
  );

  validatePreRowNativeBridgeSource(
    compilerModules,
    stagedFiles,
    compilerRuntimeImport,
    ownerAssociation,
    framework,
    raw,
    files,
    root,
  );

  return ownerAssociation;
}

function validatePreRowNativeBridgeSource(
  compilerModules: readonly NativeCompilerModuleV1[],
  stagedFiles: readonly NativeStagedFileV1[],
  compilerRuntimeImport: NativeStaticEntriesCompilerRuntimeImportV1,
  ownerAssociation: NativeOwnerBridgeAssociationV1,
  framework: VerifiedNativeStaticEntriesFrameworkCaptureV1,
  raw: RawArtifactMap,
  files: ReadonlyMap<string, Uint8Array>,
  root: string,
): void {
  const bridgeRows = stagedFiles.filter(
    (row) => row.kind === "native-owner-bridge" && row.artifactPath === framework.bridgePath,
  );
  const bridgeModules = compilerModules.filter(
    (module) =>
      filenameKey(root, module.filename) === filenameKey(root, ownerAssociation.bridgeFilename),
  );
  const runtimeRows = raw.sources.filter((row) => row.artifactPath === framework.runtimePath);
  const runtimeBytes = framework.rawFiles.get(framework.runtimePath);
  const runtime = runtimeRows.length === 1 ? runtimeRows[0] : undefined;

  if (
    bridgeRows.length !== 1 ||
    bridgeModules.length !== 1 ||
    !runtime ||
    !runtimeBytes ||
    compilerRuntimeImport.runtimeArtifactPath !== framework.runtimePath ||
    filenameKey(root, compilerRuntimeImport.resolvedFilename) !==
      filenameKey(root, raw.runtimeFilename) ||
    prefixedDigest(compilerRuntimeImport.resolvedDigest, "pre-row Runtime digest") !==
      `sha256-${runtime.sha256}`
  )
    throw new TypeError("Pre-row bridge lacks its exact Runtime alias and selected artifact facts");

  const runtimeSpecifier = nativeRuntimeNamespaceImportSpecifier(
    bridgeModules[0]!.filename,
    bridgeModules[0]!.code,
  );

  if (
    runtimeSpecifier !== compilerRuntimeImport.specifier ||
    runtimeSpecifier === ownerAssociation.specifier
  )
    throw new TypeError("Pre-row bridge Runtime request does not match its selected alias");

  const bridge = bridgeRows[0]!;
  const redirectedRuntimeSpecifier = relativeNativeArtifactSpecifier(
    bridge.artifactPath,
    framework.runtimePath,
  );
  const redirectedOwnerSpecifier = relativeNativeArtifactSpecifier(
    bridge.artifactPath,
    ownerAssociation.ownerArtifactPath,
  );
  const runtimeRewritten = rewriteStaticRuntimeSpecifier(
    bridgeModules[0]!.filename,
    bridgeModules[0]!.code,
    runtimeSpecifier,
    redirectedRuntimeSpecifier,
  );
  const expectedSource = rewriteStaticNativeOwnerSpecifier(
    bridgeModules[0]!.filename,
    runtimeRewritten,
    ownerAssociation.specifier,
    redirectedOwnerSpecifier,
  );
  const stagedBytes = files.get(bridge.artifactPath);

  if (
    !stagedBytes ||
    new TextDecoder("utf-8", { fatal: true }).decode(stagedBytes) !== bridge.source ||
    bridge.source !== expectedSource ||
    new TextDecoder("utf-8", { fatal: true }).decode(stagedBytes) !== expectedSource ||
    hash(new TextEncoder().encode(expectedSource)) !== bridge.sha256
  )
    throw new TypeError("Pre-row bridge source is not the exact Runtime and owner redirect module");

  assertNativeModuleSpecifierRewrite(
    bridgeModules[0]!.filename,
    bridgeModules[0]!.code,
    bridge.source,
    runtimeSpecifier,
    redirectedRuntimeSpecifier,
    ownerAssociation.specifier,
    redirectedOwnerSpecifier,
  );
}

function nativeRuntimeNamespaceImportSpecifier(filename: string, source: string): string {
  const program = inspectNativeModule(filename, source).program as {
    readonly body?: readonly Record<string, unknown>[];
  };
  const imports = (program.body ?? []).flatMap((node) => {
    if (node.type !== "ImportDeclaration" || node.importKind === "type") return [];
    const request = node.source as { readonly value?: unknown } | undefined;
    const specifiers = node.specifiers;

    if (typeof request?.value !== "string" || !Array.isArray(specifiers) || specifiers.length !== 1)
      return [];

    const [specifier] = specifiers as Record<string, unknown>[];
    const local = specifier?.local as { readonly name?: unknown } | undefined;

    return specifier?.type === "ImportNamespaceSpecifier" && typeof local?.name === "string"
      ? [request.value]
      : [];
  });

  if (imports.length !== 1)
    throw new TypeError(`Pre-row bridge must contain one Runtime namespace import: ${filename}`);

  return imports[0]!;
}

function validateNativeStaticEntriesResumeQualification(
  qualification: NativeStaticEntriesPreRowEvidenceV1["resumeQualification"],
  targets: NativeClosureTargetsV2,
  qualificationFiles: ReadonlyMap<string, Uint8Array>,
  nativeFiles: ReadonlyMap<string, Uint8Array>,
  policy: NativeTargetPolicyV1,
  expectedBuildIdentity: string,
  root: string,
): void {
  assertSameData(
    qualification.resolverInvocation,
    targets.resume.delivered.invocation,
    "pre-row resume qualification invocation",
  );
  assertSameData(
    qualification.resolverGraph,
    targets.resume.delivered.resolverGraph,
    "pre-row resume qualification resolver graph",
  );

  const privateQualification = qualification.privateQualification;
  const resumeRoot = targets.resume.projectRoot.constructorPath;

  if (filenameKey(root, resumeRoot) !== filenameKey(root, root))
    throw new TypeError("Pre-row server and resume qualification roots differ");

  const resumeChecked = sourceIndex(
    targets.resume.checked.sources.inputs,
    resumeRoot,
    "pre-row resume checked sources",
  );
  const resumeDelivered = sourceIndex(
    targets.resume.delivered.resolverGraph.sources,
    resumeRoot,
    "pre-row resume delivered sources",
  );

  for (const module of privateQualification.compilerModules) {
    const key = filenameKey(resumeRoot, module.filename);
    const checked = resumeChecked.get(key);
    const delivered = resumeDelivered.get(key);

    if (
      !checked ||
      !delivered ||
      checked.source !== delivered.source ||
      checked.digest !== delivered.digest
    )
      throw new TypeError(
        "Pre-row resume compiler module has no paired checked and delivered source",
      );
  }

  const privatePaths = privateQualification.bundle.outputDigests.map((row) => row.path);
  const privatePathSet = new Set(privatePaths);

  if (
    privatePathSet.size !== privatePaths.length ||
    qualificationFiles.size !== privatePathSet.size
  )
    throw new TypeError(
      "Pre-row resume qualification bytes do not cover its exact output digest set",
    );

  for (const output of privateQualification.bundle.outputDigests) {
    const bytes = qualificationFiles.get(output.path);

    if (!bytes || hash(bytes) !== output.sha256 || nativeFiles.has(output.path))
      throw new TypeError(
        "Pre-row resume qualification output differs from its separate captured bytes",
      );
  }

  if ([...qualificationFiles.keys()].some((path) => !privatePathSet.has(path)))
    throw new TypeError("Pre-row resume qualification bytes contain an unpinned path");

  const privateCssPaths = new Set(
    privateQualification.stagedFiles.map((file) => file.artifactPath),
  );

  validateStaticOutputGraphRelations(
    privateQualification.outputGraph,
    privatePathSet,
    resumeChecked,
    resumeDelivered,
    resumeRoot,
    "resume",
    policy,
    new Set(),
    privateCssPaths,
    expectedBuildIdentity,
  );
  validateStaticOutputRoots(
    privateQualification.outputGraph,
    privateQualification.compilerModules,
    resumeRoot,
    "resume",
    privateQualification.entryPath,
  );
}

function bindPreRowCompilerRuntimeImport(
  runtimeImport: NativeStaticEntriesCompilerRuntimeImportV1,
  nativeRequestGraph: unknown,
  checkingInputs: readonly SourceData[],
  raw: RawArtifactMap,
  rawByPath: ReadonlyMap<string, RawArtifact>,
  framework: VerifiedNativeStaticEntriesFrameworkCaptureV1,
  root: string,
): void {
  const request = asData(nativeRequestGraph, "pre-row compiler Runtime request graph");
  const nativeSources = sourceIndex(
    request.sources,
    root,
    "pre-row compiler Runtime request sources",
  );
  const checkedSources = sourceIndex(
    checkingInputs,
    root,
    "pre-row compiler Runtime checked sources",
  );
  const entryKey = filenameKey(root, runtimeImport.entryFilename);
  const nativeSource = nativeSources.get(entryKey);
  const checkedSource = checkedSources.get(entryKey);

  if (
    runtimeImport.namespace !== "_$" ||
    runtimeImport.preparedEdge.kind !== "compiler-generated" ||
    runtimeImport.preparedEdge.importer !== runtimeImport.entryFilename ||
    runtimeImport.preparedEdge.specifier !== runtimeImport.specifier ||
    !nativeSource ||
    !checkedSource ||
    nativeSource.source !== checkedSource.source ||
    nativeSource.digest !== checkedSource.digest
  )
    throw new TypeError("The pre-row Runtime edge has no exact checked and resolver source owner");

  const sourceImports = nativeModuleSpecifiers(runtimeImport.entryFilename, nativeSource.source);
  const dynamicImports = nativeDynamicModuleSpecifiers(
    runtimeImport.entryFilename,
    nativeSource.source,
  );

  if (
    sourceImports.filter((specifier) => specifier === runtimeImport.specifier).length !== 1 ||
    dynamicImports.includes(runtimeImport.specifier)
  )
    throw new TypeError("The checked Compiler Runtime request is not one static source edge");

  const edges = array(request.edges, "pre-row compiler Runtime request edges");
  const matches = edges.filter((rawEdge) => {
    const edge = asData(rawEdge, "pre-row compiler Runtime request edge");
    const observed = asData(edge.observed, "pre-row compiler Runtime observed request");

    return (
      filenameKey(root, string(observed.from, "pre-row compiler Runtime importer")) === entryKey &&
      observed.specifier === runtimeImport.specifier
    );
  });

  if (matches.length !== 1)
    throw new TypeError("The prepared Compiler Runtime import has no unique resolver result");

  const edge = asData(matches[0], "pre-row compiler Runtime resolver edge");
  const observed = asData(edge.observed, "pre-row compiler Runtime observed request");
  const result = asData(edge.result, "pre-row compiler Runtime resolver result");
  const resolvedFilename = string(
    runtimeImport.resolvedFilename,
    "pre-row compiler Runtime resolved filename",
  );
  const resolvedDigest = prefixedDigest(
    runtimeImport.resolvedDigest,
    "pre-row compiler Runtime resolved digest",
  );
  const installed = rawByPath.get(runtimeImport.runtimeArtifactPath);

  if (
    observed.outcome !== "resolved" ||
    filenameKey(root, string(observed.resolvedFilename, "pre-row observed Runtime filename")) !==
      filenameKey(root, resolvedFilename) ||
    prefixedDigest(observed.resolvedDigest, "pre-row observed Runtime digest") !== resolvedDigest ||
    result.kind !== "resolved" ||
    filenameKey(root, string(result.filename, "pre-row Runtime result filename")) !==
      filenameKey(root, resolvedFilename) ||
    prefixedDigest(result.digest, "pre-row Runtime result digest") !== resolvedDigest ||
    runtimeImport.runtimeArtifactPath !== framework.runtimePath ||
    !framework.packagePaths.has(runtimeImport.runtimeArtifactPath) ||
    !installed ||
    filenameKey(root, installed.filename) !== filenameKey(root, raw.runtimeFilename) ||
    filenameKey(root, installed.filename) !== filenameKey(root, resolvedFilename) ||
    "sha256-" + installed.sha256 !== resolvedDigest ||
    !framework.rawFiles.has(runtimeImport.runtimeArtifactPath)
  )
    throw new TypeError(
      "The compiler Runtime resolver result differs from the installed captured Runtime bytes",
    );
}

function validateStaticTrustedPackageCapture(
  bundle: Data,
  raw: RawArtifactMap,
  targets: NativeClosureTargetsV2,
  root: string,
): void {
  const sources = array(bundle.trustedPackageSources, "static trusted package sources").map(
    (rawRow, index) => {
      const row = fields(rawRow, "static trusted package source " + index, [
        "filename",
        "artifactPath",
        "sha256",
      ]);

      return Object.freeze({
        filename: string(row.filename, "static trusted source filename"),
        artifactPath: string(row.artifactPath, "static trusted source artifact"),
        sha256: bareDigest(row.sha256, "static trusted source digest"),
      });
    },
  );
  const expectedSources = raw.sources.map((row) =>
    Object.freeze({
      filename: row.filename,
      artifactPath: row.artifactPath,
      sha256: row.sha256,
    }),
  );

  if (
    JSON.stringify(
      sources.slice().sort((left, right) => left.artifactPath.localeCompare(right.artifactPath)),
    ) !==
    JSON.stringify(
      expectedSources
        .slice()
        .sort((left, right) => left.artifactPath.localeCompare(right.artifactPath)),
    )
  )
    throw new TypeError(
      "Static trusted package source rows differ from the captured raw native source map",
    );

  const manifests = array(bundle.trustedPackageManifests, "static trusted package manifests").map(
    (rawRow, index) => {
      const row = fields(rawRow, "static trusted package manifest " + index, [
        "packageName",
        "artifactPath",
        "sha256",
      ]);

      return Object.freeze({
        packageName: string(row.packageName, "static trusted manifest package name"),
        artifactPath: string(row.artifactPath, "static trusted manifest artifact"),
        sha256: bareDigest(row.sha256, "static trusted manifest digest"),
      });
    },
  );
  const expectedManifests = raw.manifests.map((row) =>
    Object.freeze({
      packageName: row.packageName,
      artifactPath: row.artifactPath,
      sha256: row.sha256,
    }),
  );

  if (
    JSON.stringify(
      manifests.slice().sort((left, right) => left.artifactPath.localeCompare(right.artifactPath)),
    ) !==
    JSON.stringify(
      expectedManifests
        .slice()
        .sort((left, right) => left.artifactPath.localeCompare(right.artifactPath)),
    )
  )
    throw new TypeError(
      "Static trusted package manifest rows differ from captured raw native manifests",
    );

  const trustedNames = new Set(raw.sources.map((row) => filenameKey(root, row.filename)));
  const checkedGraph = targets.server.checked.nativeRequestGraph.graph;
  const expectedEdges = checkedGraph.edges.filter(
    (edge) =>
      trustedNames.has(filenameKey(root, edge.observed.from)) ||
      (edge.observed.outcome === "resolved" &&
        trustedNames.has(filenameKey(root, edge.observed.resolvedFilename))),
  );

  assertSameData(
    array(bundle.trustedPackageEdges, "static trusted package edges"),
    expectedEdges,
    "static trusted package edges",
  );
}

function validateStaticGeneratedNativeMap(
  value: unknown,
  compilerModules: readonly unknown[],
  stagedFiles: readonly NativeStagedFileV1[],
  outputGraph: readonly unknown[],
  framework: VerifiedNativeStaticFrameworkCaptureV1,
  files: ReadonlyMap<string, Uint8Array>,
  root: string,
  finitePopulation: boolean,
): readonly GeneratedNativeArtifactV1[] {
  const generated = array(value, "static generated native artifact map").map((raw, index) => {
    const row = fields(raw, "static generated artifact " + index, [
      "sourceFilename",
      "artifactPath",
      "sha256",
    ]);

    return Object.freeze({
      sourceFilename: string(row.sourceFilename, "static generated source filename"),
      artifactPath: string(row.artifactPath, "static generated artifact path"),
      sha256: bareDigest(row.sha256, "static generated artifact digest"),
    });
  });
  const [entry, plans, bridge] = generated;
  const planStage = stagedFiles.filter((row) => row.kind === "server-plans");
  const bridgeStage = stagedFiles.filter((row) => row.kind === "native-owner-bridge");

  if (
    generated.length !== 3 ||
    !entry ||
    !plans ||
    !bridge ||
    entry.artifactPath !== framework.entryPath ||
    plans.artifactPath !== "static-plans.mjs" ||
    bridge.artifactPath !== framework.bridgePath ||
    planStage.length !== 1 ||
    bridgeStage.length !== 1 ||
    planStage[0]!.artifactPath !== plans.artifactPath ||
    planStage[0]!.sourceFilename !== plans.sourceFilename ||
    bridgeStage[0]!.sourceFilename !== bridge.sourceFilename
  )
    throw new TypeError(
      "Static generated native artifacts do not retain the entry, plans and bridge source rows",
    );

  for (const row of generated) {
    assertStaticRelativeArtifactPath(row.artifactPath, "Static generated native artifact path");
    const bytes = files.get(row.artifactPath);

    if (!bytes || hash(bytes) !== row.sha256)
      throw new TypeError(
        "Static generated artifact differs from its actual bytes: " + row.artifactPath,
      );
  }

  const entryOutput = outputGraph.find(
    (raw) => asData(raw, "static native graph row").path === framework.entryPath,
  );
  const entryPoint = entryOutput && asData(entryOutput, "static native entry graph row").entryPoint;

  if (
    typeof entryPoint !== "string" ||
    filenameKey(root, staticSourceMetadataFilename(entryPoint, "native")) !==
      filenameKey(root, entry.sourceFilename)
  )
    throw new TypeError(
      "Static generated entry map differs from its exact Bun output graph entry point",
    );

  if (plans.sha256 !== planStage[0]!.sha256 || bridge.sha256 !== bridgeStage[0]!.sha256)
    throw new TypeError(
      "Static generated plans or bridge digest differs from its actual staged bytes",
    );

  const inputFilename = win32.join(
    root,
    ".hesperia",
    "generated",
    finitePopulation ? "static-build-input.ts" : "static-input.ts",
  );
  const expectedCompilerOrder = [
    entry.sourceFilename,
    bridge.sourceFilename,
    plans.sourceFilename,
    inputFilename,
  ];

  if (compilerModules.length !== expectedCompilerOrder.length)
    throw new TypeError(
      "Static compiler capture must retain entry, bridge, plans and input source in order",
    );

  const compilerRows = compilerModules.map((raw) => asData(raw, "static native compiler module"));

  for (let index = 0; index < expectedCompilerOrder.length; index++) {
    const module = compilerRows[index];

    if (module === undefined) throw new TypeError("Static generated compiler module row is absent");

    const filename = string(module.filename, "static native compiler filename");
    const expectedFilename = expectedCompilerOrder[index];

    if (
      expectedFilename === undefined ||
      filenameKey(root, filename) !== filenameKey(root, expectedFilename) ||
      typeof module.code !== "string" ||
      !module.code
    )
      throw new TypeError(
        "Static generated compiler modules do not retain their exact selected source order",
      );
  }

  return Object.freeze(generated);
}

function validateStaticRuntimeRedirections(
  value: unknown,
  modules: readonly unknown[],
  stagedFiles: readonly NativeStagedFileV1[],
  framework: VerifiedNativeStaticFrameworkCaptureV1,
  raw: RawArtifactMap,
  targets: NativeClosureTargetsV2,
  root: string,
  files: ReadonlyMap<string, Uint8Array>,
): StaticRuntimeRedirectsV1 {
  const runtime = raw.sources.find((row) => row.artifactPath === framework.runtimePath);
  const bridgeRows = stagedFiles.filter((row) => row.kind === "native-owner-bridge");
  const planRows = stagedFiles.filter((row) => row.kind === "server-plans");

  if (
    !runtime ||
    bridgeRows.length !== 1 ||
    planRows.length !== 1 ||
    framework.bridgePath !== bridgeRows[0]!.artifactPath
  )
    throw new TypeError(
      "Static native Runtime redirects omit the captured Runtime, owner bridge, or plans module",
    );

  const modulesByFilename = new Map<string, Data>();

  for (const rawModule of modules) {
    const module = asData(rawModule, "static native compiler module");
    const filename = string(module.filename, "static native compiler filename");

    if (modulesByFilename.has(filename))
      throw new TypeError("Static native compiler modules repeat a filename");

    modulesByFilename.set(filename, module);
  }

  const stagedByFilename = new Map(stagedFiles.map((row) => [row.sourceFilename, row]));
  const rows = array(value, "static compiler Runtime redirections").map((rawRow, index) => {
    const row = fields(rawRow, "static compiler Runtime redirect " + index, [
      "compilerFilename",
      "artifactPath",
      "sourceSpecifier",
      "redirectedSpecifier",
      "runtimeFilename",
      "runtimeArtifactPath",
    ]);

    return Object.freeze({
      compilerFilename: string(row.compilerFilename, "static compiler filename"),
      artifactPath: string(row.artifactPath, "static compiler artifact"),
      sourceSpecifier: string(row.sourceSpecifier, "static Runtime source specifier"),
      redirectedSpecifier: string(row.redirectedSpecifier, "static Runtime redirected specifier"),
      runtimeFilename: string(row.runtimeFilename, "static Runtime filename"),
      runtimeArtifactPath: string(row.runtimeArtifactPath, "static Runtime artifact"),
    });
  });
  const sourceSpecifiers = new Set(rows.map((row) => row.sourceSpecifier));

  if (rows.length !== 2 || sourceSpecifiers.size !== 1)
    throw new TypeError("Static Runtime redirects must share one actual compiler source specifier");

  const sourceSpecifier = rows[0]!.sourceSpecifier;
  const runtimeAliases = targets.server.delivered.invocation.generatedImports.filter(
    ([specifier, filename]) =>
      specifier === sourceSpecifier &&
      filenameKey(root, filename) === filenameKey(root, runtime.filename),
  );

  if (runtimeAliases.length !== 1)
    throw new TypeError(
      "Static compiler Runtime redirect differs from the selected delivered Runtime source",
    );

  const ownerAssociation = reconstructNativeOwnerBridgeAssociation(
    modules.map((rawModule) => {
      const module = asData(rawModule, "static native compiler module");

      return Object.freeze({
        filename: string(module.filename, "static native compiler filename"),
        code: string(module.code, "static native compiler source"),
      });
    }),
    stagedFiles,
    framework,
    raw,
    targets,
    root,
  );

  const importingModules = modules.filter((rawModule) => {
    const module = asData(rawModule, "static native compiler module");

    return nativeModuleSpecifiers(
      string(module.filename, "static native compiler filename"),
      string(module.code, "static native compiler source"),
    ).includes(sourceSpecifier);
  });

  if (importingModules.length !== rows.length)
    throw new TypeError(
      "Static Runtime redirect rows do not cover every original compiler Runtime import",
    );

  const expectedRows = rows.map((row) => {
    const module = modulesByFilename.get(row.compilerFilename);
    const staged = stagedByFilename.get(row.compilerFilename);

    if (
      !module ||
      !staged ||
      staged.artifactPath !== row.artifactPath ||
      row.runtimeFilename !== runtime.filename ||
      row.runtimeArtifactPath !== framework.runtimePath
    )
      throw new TypeError(
        "Static Runtime redirect differs from its compiler and staged module owner",
      );

    const moduleSource = string(module.code, "static native compiler module source");
    const originalImports = nativeModuleSpecifiers(row.compilerFilename, moduleSource);

    if (originalImports.filter((specifier) => specifier === sourceSpecifier).length !== 1)
      throw new TypeError("Static compiler module must have one exact Runtime import");

    const redirectedSpecifier = relativeNativeArtifactSpecifier(
      staged.artifactPath,
      framework.runtimePath,
    );

    if (row.redirectedSpecifier !== redirectedSpecifier)
      throw new TypeError("Static Runtime redirect path differs from its staged framework Runtime");

    const isOwnerBridge =
      filenameKey(root, row.compilerFilename) ===
      filenameKey(root, ownerAssociation.bridgeFilename);
    const ownerRedirectSpecifier = isOwnerBridge
      ? relativeNativeArtifactSpecifier(staged.artifactPath, ownerAssociation.ownerArtifactPath)
      : undefined;

    if (isOwnerBridge && !ownerRedirectSpecifier)
      throw new TypeError("Static bridge creator import has no physical owner artifact target");

    if (
      isOwnerBridge &&
      originalImports.filter((specifier) => specifier === ownerAssociation.specifier).length !== 1
    )
      throw new TypeError("Static bridge creator import does not have one exact owner request");

    const expectedImports = originalImports.map((specifier) => {
      if (specifier === sourceSpecifier) return redirectedSpecifier;
      if (isOwnerBridge && specifier === ownerAssociation.specifier) return ownerRedirectSpecifier!;
      return specifier;
    });
    const rewrittenRuntime = rewriteStaticRuntimeSpecifier(
      row.compilerFilename,
      moduleSource,
      sourceSpecifier,
      redirectedSpecifier,
    );
    const rewritten = isOwnerBridge
      ? rewriteStaticNativeOwnerSpecifier(
          row.compilerFilename,
          rewrittenRuntime,
          ownerAssociation.specifier,
          ownerRedirectSpecifier!,
        )
      : rewrittenRuntime;
    const stagedImports = nativeModuleSpecifiers(staged.artifactPath, staged.source);
    const stagedBytes = files.get(staged.artifactPath);
    const stagedText = stagedBytes
      ? new TextDecoder("utf-8", { fatal: true }).decode(stagedBytes)
      : undefined;

    if (
      JSON.stringify(stagedImports) !== JSON.stringify(expectedImports) ||
      !stagedBytes ||
      stagedText !== staged.source ||
      staged.source !== rewritten ||
      stagedText !== rewritten
    )
      throw new TypeError(
        "Static staged compiler source is not the exact Runtime and owner redirect module",
      );

    if (isOwnerBridge)
      assertNativeModuleSpecifierRewrite(
        row.compilerFilename,
        moduleSource,
        staged.source,
        sourceSpecifier,
        redirectedSpecifier,
        ownerAssociation.specifier,
        ownerRedirectSpecifier!,
      );
    else
      assertNativeModuleSpecifierRewrite(
        row.compilerFilename,
        moduleSource,
        staged.source,
        sourceSpecifier,
        redirectedSpecifier,
      );

    return Object.freeze({
      compilerFilename: row.compilerFilename,
      artifactPath: row.artifactPath,
      sourceSpecifier,
      redirectedSpecifier,
      runtimeFilename: runtime.filename,
      runtimeArtifactPath: framework.runtimePath,
    });
  });

  assertSameData(
    rows.slice().sort((left, right) => left.artifactPath.localeCompare(right.artifactPath)),
    expectedRows.slice().sort((left, right) => left.artifactPath.localeCompare(right.artifactPath)),
    "static compiler Runtime redirects",
  );

  return Object.freeze({ runtimeSpecifier: sourceSpecifier, ownerAssociation });
}

function reconstructNativeOwnerBridgeAssociation(
  modules: readonly NativeCompilerModuleV1[],
  stagedFiles: readonly NativeStagedFileV1[],
  framework: VerifiedNativeFrameworkCaptureV1,
  raw: RawArtifactMap,
  targets: NativeClosureTargetsV2,
  root: string,
): NativeOwnerBridgeAssociationV1 {
  const bridgeRows = stagedFiles.filter((row) => row.kind === "native-owner-bridge");

  if (
    bridgeRows.length !== 1 ||
    bridgeRows[0]!.artifactPath !== framework.bridgePath ||
    raw.ownerArtifactPath !== framework.ownerPath ||
    !framework.packagePaths.has(framework.ownerPath)
  )
    throw new TypeError("Native owner bridge does not select the authenticated installed owner");

  const bridge = bridgeRows[0]!;
  const bridgeModules = modules.filter(
    (module) => filenameKey(root, module.filename) === filenameKey(root, bridge.sourceFilename),
  );

  if (bridgeModules.length !== 1)
    throw new TypeError("Native owner bridge has no unique compiler source module");

  const bridgeOwnerSpecifier = nativeOwnerBridgeImportSpecifier(
    bridgeModules[0]!.filename,
    bridgeModules[0]!.code,
  );

  if (!bridgeOwnerSpecifier)
    throw new TypeError("Native owner bridge has no unique named creator request");

  const runtimeRows = raw.sources.filter((row) => row.artifactPath === framework.runtimePath);
  const ownerRows = raw.sources.filter((row) => row.artifactPath === framework.ownerPath);

  if (
    runtimeRows.length !== 1 ||
    ownerRows.length !== 1 ||
    runtimeRows[0]!.filename !== raw.runtimeFilename ||
    ownerRows[0]!.filename !== raw.ownerFilename ||
    runtimeRows[0]!.packageName !== ownerRows[0]!.packageName ||
    packageNameFromArtifact(framework.runtimePath) !== runtimeRows[0]!.packageName ||
    packageNameFromArtifact(framework.ownerPath) !== ownerRows[0]!.packageName
  )
    throw new TypeError("Captured Runtime and native owner do not share one selected package");

  const packageName = ownerRows[0]!.packageName;
  const manifestPath = `${bootstrapPrefix}${packageName}/package.json`;
  const manifests = raw.manifests.filter(
    (row) => row.artifactPath === manifestPath && row.packageName === packageName,
  );
  const runtimeBytes = framework.rawFiles.get(framework.runtimePath);
  const ownerBytes = framework.rawFiles.get(framework.ownerPath);
  const manifestBytes = framework.rawFiles.get(manifestPath);

  if (
    manifests.length !== 1 ||
    !runtimeBytes ||
    !ownerBytes ||
    !manifestBytes ||
    !framework.verifiedStagedFiles.has(framework.runtimePath) ||
    !framework.verifiedStagedFiles.has(framework.ownerPath) ||
    !framework.verifiedStagedFiles.has(manifestPath) ||
    hash(runtimeBytes) !== runtimeRows[0]!.sha256 ||
    hash(ownerBytes) !== ownerRows[0]!.sha256 ||
    hash(manifestBytes) !== manifests[0]!.sha256
  )
    throw new TypeError(
      "Captured Runtime, owner or selected package manifest bytes are incomplete",
    );

  const runtimeSource = new TextDecoder("utf-8", { fatal: true }).decode(runtimeBytes);
  const ownerSource = new TextDecoder("utf-8", { fatal: true }).decode(ownerBytes);
  const manifestSource = new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes);
  const ownerReExportSpecifier = nativeRuntimeOwnerReExportSpecifier(
    raw.runtimeFilename,
    runtimeSource,
  );
  const ownerInspection = inspectNativeModule(raw.ownerFilename, ownerSource);

  if (!ownerInspection.exports.localNames.has("createNativeModuleEntryBridge"))
    throw new TypeError("Captured Runtime does not re-export the selected native owner module");

  const nativeRequestGraph = targets.server.checked.nativeRequestGraph.graph;
  const deliveredGraph = targets.server.delivered.resolverGraph;
  const nativeRequestSources = sourceIndex(
    nativeRequestGraph.sources,
    root,
    "native request owner sources",
  );
  const deliveredSources = sourceIndex(deliveredGraph.sources, root, "delivered owner sources");

  for (const [sources, label] of [
    [nativeRequestSources, "native request"],
    [deliveredSources, "delivered"],
  ] as const)
    for (const row of [runtimeRows[0]!, ownerRows[0]!]) {
      const source = sources.get(filenameKey(root, row.filename));
      const bytes = framework.rawFiles.get(row.artifactPath);

      if (
        !source ||
        !bytes ||
        source.source !== new TextDecoder("utf-8", { fatal: true }).decode(bytes) ||
        source.digest !== `sha256-${row.sha256}`
      )
        throw new TypeError(`The ${label} graph does not retain the selected framework source`);
    }

  for (const graph of [nativeRequestGraph, deliveredGraph]) {
    const matchingManifests = graph.manifests.filter(
      (manifest) =>
        filenameKey(root, manifest.filename) === filenameKey(root, manifests[0]!.filename),
    );

    if (
      matchingManifests.length !== 1 ||
      matchingManifests[0]!.packageName !== packageName ||
      matchingManifests[0]!.source !== manifestSource ||
      matchingManifests[0]!.digest !== `sha256-${manifests[0]!.sha256}`
    )
      throw new TypeError("Native resolver manifest differs from the captured owner package");
  }

  const runtimePackageCandidates = nativeRequestGraph.edges.filter((rawEdge) => {
    const edge = asData(rawEdge, "captured Runtime package request edge");
    const observed = asData(edge.observed, "captured Runtime package request observation");
    const result = asData(edge.result, "captured Runtime package request result");

    return (
      observed.specifier === "hesperia/runtime" &&
      result.kind === "resolved" &&
      (filenameKey(root, string(result.filename, "captured Runtime result filename")) ===
        filenameKey(root, raw.runtimeFilename) ||
        (observed.outcome === "resolved" &&
          filenameKey(root, string(observed.resolvedFilename, "observed Runtime filename")) ===
            filenameKey(root, raw.runtimeFilename)))
    );
  });
  const runtimePackageRequests = runtimePackageCandidates.filter((rawEdge) => {
    const edge = asData(rawEdge, "captured Runtime package request edge");
    const observed = asData(edge.observed, "captured Runtime package request observation");
    const result = asData(edge.result, "captured Runtime package request result");
    const provenance = asData(result.provenance, "captured Runtime package request provenance");

    return (
      observed.outcome === "resolved" &&
      filenameKey(root, string(observed.resolvedFilename, "observed Runtime filename")) ===
        filenameKey(root, raw.runtimeFilename) &&
      observed.resolvedDigest === `sha256-${runtimeRows[0]!.sha256}` &&
      filenameKey(root, string(result.filename, "captured Runtime filename")) ===
        filenameKey(root, raw.runtimeFilename) &&
      result.digest === `sha256-${runtimeRows[0]!.sha256}` &&
      result.source === runtimeSource &&
      provenance.packageName === packageName &&
      typeof provenance.packageManifest === "string" &&
      filenameKey(root, provenance.packageManifest) === filenameKey(root, manifests[0]!.filename)
    );
  });

  if (
    runtimePackageRequests.length === 0 ||
    runtimePackageRequests.length !== runtimePackageCandidates.length ||
    runtimePackageRequests.some((edge) => !raw.edges.some((candidate) => sameData(candidate, edge)))
  )
    throw new TypeError(
      "Native request capture conflicts with the selected hesperia/runtime package/manifest",
    );

  const runtimeOwnerEdge = requireNativeOwnerResolverEdge(
    nativeRequestGraph.edges,
    root,
    raw.runtimeFilename,
    ownerReExportSpecifier,
    raw.ownerFilename,
    ownerSource,
    ownerRows[0]!.sha256,
    "captured Runtime owner re-export",
  );

  if (!raw.edges.some((candidate) => sameData(candidate, runtimeOwnerEdge)))
    throw new TypeError("Native request capture omits the selected Runtime owner re-export edge");

  const bridgeRequest = { module: bridgeModules[0]!, specifier: bridgeOwnerSpecifier };

  requireNativeOwnerResolverEdge(
    targets.server.checked.resolverGraph.edges,
    root,
    bridgeRequest.module.filename,
    bridgeRequest.specifier,
    raw.ownerFilename,
    ownerSource,
    ownerRows[0]!.sha256,
    "checked compiler bridge creator request",
    true,
    packageName,
    manifests[0]!.filename,
  );
  requireNativeOwnerResolverEdge(
    deliveredGraph.edges,
    root,
    bridgeRequest.module.filename,
    bridgeRequest.specifier,
    raw.ownerFilename,
    ownerSource,
    ownerRows[0]!.sha256,
    "delivered compiler bridge creator request",
    true,
    packageName,
    manifests[0]!.filename,
  );

  return Object.freeze({
    bridgeFilename: bridgeRequest.module.filename,
    specifier: bridgeRequest.specifier,
    ownerFilename: raw.ownerFilename,
    ownerArtifactPath: framework.ownerPath,
    ownerPackageName: packageName,
    ownerManifestFilename: manifests[0]!.filename,
    ownerSha256: ownerRows[0]!.sha256,
  });
}

function nativeOwnerBridgeImportSpecifier(filename: string, source: string): string | undefined {
  const program = inspectNativeModule(filename, source).program as {
    readonly body?: readonly Record<string, unknown>[];
  };
  const matches = (program.body ?? []).flatMap((node) => {
    if (node.type !== "ImportDeclaration" || node.importKind === "type") return [];

    const request = node.source as { readonly value?: unknown } | undefined;
    const specifiers = node.specifiers;

    if (!Array.isArray(specifiers) || specifiers.length !== 1 || typeof request?.value !== "string")
      return [];

    const sourceSpecifier = request.value;

    return (specifiers as Record<string, unknown>[]).flatMap((specifier) => {
      const imported = specifier.imported as
        | { readonly name?: unknown; readonly value?: unknown }
        | undefined;

      return specifier.type === "ImportSpecifier" &&
        specifier.importKind !== "type" &&
        (imported?.name ?? imported?.value) === "createNativeModuleEntryBridge"
        ? [sourceSpecifier]
        : [];
    });
  });

  if (matches.length > 1)
    throw new TypeError(`Compiler module repeats its named bridge creator import: ${filename}`);

  return matches[0];
}

function nativeRuntimeOwnerReExportSpecifier(filename: string, source: string): string {
  const program = inspectNativeModule(filename, source).program as {
    readonly body?: readonly Record<string, unknown>[];
  };
  const matches = (program.body ?? []).flatMap((node) => {
    if (node.type !== "ExportNamedDeclaration" || node.exportKind === "type") return [];
    const request = node.source as { readonly value?: unknown } | undefined;

    if (typeof request?.value !== "string" || !Array.isArray(node.specifiers)) return [];

    const sourceSpecifier = request.value;

    return (node.specifiers as Record<string, unknown>[]).flatMap((specifier) => {
      const local = specifier.local as { readonly name?: unknown; readonly value?: unknown };
      const exported = specifier.exported as { readonly name?: unknown; readonly value?: unknown };

      return specifier.type === "ExportSpecifier" &&
        specifier.exportKind !== "type" &&
        (exported?.name ?? exported?.value) === "createNativeModuleRuntime"
        ? [{ specifier: sourceSpecifier, localName: local?.name ?? local?.value }]
        : [];
    });
  });

  if (matches.length !== 1 || matches[0]!.localName !== "createNativeModuleRuntime")
    throw new TypeError(
      `Captured Runtime must have one direct native-owner re-export: ${filename}`,
    );

  return matches[0]!.specifier;
}

function requireNativeOwnerResolverEdge(
  edges: readonly unknown[],
  root: string,
  importer: string,
  specifier: string,
  ownerFilename: string,
  ownerSource: string,
  ownerSha256: string,
  label: string,
  compilerEntry = false,
  ownerPackageName?: string,
  ownerManifestFilename?: string,
): unknown {
  const matches = edges.filter((rawEdge) => {
    const edge = asData(rawEdge, label + " edge");
    const observed = asData(edge.observed, label + " request");

    return (
      filenameKey(root, string(observed.from, label + " importer")) ===
        filenameKey(root, importer) && observed.specifier === specifier
    );
  });

  if (matches.length !== 1) throw new TypeError(label + " has no unique resolver edge");

  const edge = asData(matches[0], label + " edge");
  const observed = asData(edge.observed, label + " observation");
  const result = asData(edge.result, label + " result");

  if (
    observed.outcome !== "resolved" ||
    filenameKey(root, string(observed.resolvedFilename, label + " observed filename")) !==
      filenameKey(root, ownerFilename) ||
    observed.resolvedDigest !== `sha256-${ownerSha256}` ||
    result.kind !== "resolved" ||
    filenameKey(root, string(result.filename, label + " result filename")) !==
      filenameKey(root, ownerFilename) ||
    result.digest !== `sha256-${ownerSha256}` ||
    result.source !== ownerSource
  )
    throw new TypeError(label + " does not resolve to the captured owner bytes");

  if (compilerEntry) {
    const provenance = asData(result.provenance, label + " compiler-entry provenance");
    const conditionPath = array(provenance.conditionPath, label + " compiler-entry condition path");

    if (
      conditionPath.length !== 2 ||
      conditionPath[0] !== "compiler-entry" ||
      conditionPath[1] !== specifier ||
      (ownerPackageName !== undefined &&
        provenance.packageName !== undefined &&
        provenance.packageName !== ownerPackageName) ||
      (ownerManifestFilename !== undefined &&
        provenance.packageManifest !== undefined &&
        filenameKey(root, string(provenance.packageManifest, label + " package manifest")) !==
          filenameKey(root, ownerManifestFilename))
    )
      throw new TypeError(label + " lost its exact compiler-entry issuer/site");
  }

  return matches[0];
}

function relativeNativeArtifactSpecifier(from: string, to: string): string {
  const relativePath = posix.relative(posix.dirname(from), to);

  return relativePath.startsWith(".") ? relativePath : `./${relativePath}`;
}

function rewriteStaticRuntimeSpecifier(
  filename: string,
  source: string,
  originalSpecifier: string,
  redirectedSpecifier: string,
): string {
  const parsed = parseSync(filename, source, {
    lang: "js",
    astType: "js",
    range: true,
    sourceType: "module",
  });

  if (parsed.errors.length)
    throw new TypeError(`Static compiler module has invalid syntax: ${filename}`);

  const imports = parsed.program.body.filter(
    (node) => node.type === "ImportDeclaration" && node.source.value === originalSpecifier,
  );
  const statement = imports.length === 1 ? imports[0] : undefined;

  if (
    !statement ||
    statement.type !== "ImportDeclaration" ||
    statement.specifiers.length !== 1 ||
    statement.specifiers[0]!.type !== "ImportNamespaceSpecifier" ||
    !Number.isInteger(statement.source.start) ||
    !Number.isInteger(statement.source.end) ||
    statement.source.start < 0 ||
    statement.source.end <= statement.source.start ||
    statement.source.end > source.length
  )
    throw new TypeError(`Static compiler Runtime request is not one namespace import: ${filename}`);

  return (
    source.slice(0, statement.source.start) +
    JSON.stringify(redirectedSpecifier) +
    source.slice(statement.source.end)
  );
}

function rewriteStaticNativeOwnerSpecifier(
  filename: string,
  source: string,
  originalSpecifier: string,
  redirectedSpecifier: string,
): string {
  const parsed = parseSync(filename, source, {
    lang: "js",
    astType: "js",
    range: true,
    sourceType: "module",
  });

  if (parsed.errors.length)
    throw new TypeError(`Static bridge compiler module has invalid syntax: ${filename}`);

  const matches = parsed.program.body.flatMap((node) => {
    if (node.type !== "ImportDeclaration" || node.source.value !== originalSpecifier) return [];
    const creators = node.specifiers.filter(
      (specifier) =>
        specifier.type === "ImportSpecifier" &&
        specifier.importKind !== "type" &&
        (specifier.imported.type === "Identifier"
          ? specifier.imported.name
          : specifier.imported.value) === "createNativeModuleEntryBridge",
    );

    return creators.length ? [{ node, creators }] : [];
  });

  if (
    matches.length !== 1 ||
    matches[0]!.creators.length !== 1 ||
    matches[0]!.node.specifiers.length !== 1 ||
    matches[0]!.node.importKind === "type" ||
    !Number.isInteger(matches[0]!.node.source.start) ||
    !Number.isInteger(matches[0]!.node.source.end) ||
    matches[0]!.node.source.start < 0 ||
    matches[0]!.node.source.end <= matches[0]!.node.source.start ||
    matches[0]!.node.source.end > source.length
  )
    throw new TypeError(`Static bridge creator is not one named owner import: ${filename}`);

  const { start, end } = matches[0]!.node.source;

  return source.slice(0, start) + JSON.stringify(redirectedSpecifier) + source.slice(end);
}

function validateStaticOutputGraphRelations(
  rows: readonly unknown[],
  expectedOutputs: ReadonlySet<string>,
  checkedSources: ReadonlyMap<string, SourceData>,
  deliveredSources: ReadonlyMap<string, SourceData>,
  root: string,
  target: "native" | "resume",
  policy: NativeTargetPolicyV1,
  stagedPaths: ReadonlySet<string>,
  cssPaths: ReadonlySet<string>,
  buildIdentity: string,
): void {
  const outputPaths: string[] = [];

  for (const raw of rows) {
    const output = asData(raw, target + " static output graph row");
    const outputPath = string(output.path, target + " static output path");

    assertStaticRelativeArtifactPath(outputPath, target + " static output path");
    outputPaths.push(outputPath);

    const inputs = asData(output.inputs, target + " static output inputs");
    const inputKeys = Reflect.ownKeys(inputs);
    const normalizedInputs = new Set<string>();

    for (const key of inputKeys) {
      if (typeof key !== "string")
        throw new TypeError(target + " output graph input keys must be strings");

      const filename = staticSourceMetadataFilename(key, target);
      const sourceKey = filenameKey(root, filename);
      const checked = checkedSources.get(sourceKey);
      const delivered = deliveredSources.get(sourceKey);
      const contribution = asData(inputs[key], target + " output input contribution");

      if (
        !checked ||
        !delivered ||
        checked.source !== delivered.source ||
        checked.digest !== delivered.digest ||
        !Number.isSafeInteger(contribution.bytesInOutput) ||
        (contribution.bytesInOutput as number) < 0 ||
        normalizedInputs.has(sourceKey)
      )
        throw new TypeError(
          target + " output graph input differs from its retained compiler source",
        );

      normalizedInputs.add(sourceKey);
    }

    if (output.entryPoint !== undefined) {
      if (typeof output.entryPoint !== "string")
        throw new TypeError(target + " output entry point must be a string");

      const filename = staticSourceMetadataFilename(output.entryPoint, target);
      const key = filenameKey(root, filename);
      const checked = checkedSources.get(key);
      const delivered = deliveredSources.get(key);

      if (
        !checked ||
        !delivered ||
        checked.source !== delivered.source ||
        checked.digest !== delivered.digest
      )
        throw new TypeError(
          target + " output entry point is absent from its paired resolver source",
        );
    }

    if (!Array.isArray(output.imports))
      throw new TypeError(target + " output imports must be captured as an array");

    for (const rawImport of output.imports) {
      const imported = asData(rawImport, target + " output import");
      const importPath = string(imported.path, target + " output import path");
      const external = imported.external;
      const reference = staticOutputReference(importPath, outputPath, target);

      if (external !== undefined && typeof external !== "boolean")
        throw new TypeError(target + " output import external marker must be boolean");

      if (external === true) {
        const nativeBridge =
          target === "native" && importPath === "hesperia:native-graph-bridge:" + buildIdentity;
        const stagedModule = reference !== undefined && stagedPaths.has(reference);

        if (
          !nativeBridge &&
          !stagedModule &&
          !policy.externalModules.includes(importPath) &&
          !cssPaths.has(reference ?? importPath)
        )
          throw new TypeError(
            target + " output graph contains an unbound external import: " + importPath,
          );
      } else if (
        !reference ||
        (!expectedOutputs.has(reference) &&
          !cssPaths.has(reference) &&
          !(external === undefined && stagedPaths.has(reference)))
      ) {
        throw new TypeError(
          target +
            " output import does not name a captured output: " +
            outputPath +
            " -> " +
            importPath,
        );
      }
    }
  }

  if (
    new Set(outputPaths).size !== outputPaths.length ||
    outputPaths.length !== expectedOutputs.size ||
    outputPaths.some((path) => !expectedOutputs.has(path))
  )
    throw new TypeError(target + " output graph does not match its captured output file set");
}

function staticSourceMetadataFilename(value: string, target: "native" | "resume"): string {
  if (target === "resume") return sourceMetadataFilename(value, "browser", "resume output graph");

  const namespaces = [
    "hesperia-native-generated",
    "hesperia-native-compiled",
    "hesperia-native-captured",
  ];
  const namespace = namespaces.find((candidate) => value.startsWith(candidate + ":"));

  if (!namespace || value.length === namespace.length + 1)
    throw new TypeError(target + " output graph uses an unsupported source namespace");

  return value.slice(namespace.length + 1);
}

function staticOutputReference(
  value: string,
  importer: string,
  target: "native" | "resume",
): string | undefined {
  const normalized = value.replaceAll("\\", "/");

  if (target === "native") {
    if (normalized.startsWith("/")) return undefined;
    const resolved = posix.normalize(posix.join(posix.dirname(importer), normalized));

    if (resolved === ".." || resolved.startsWith("../")) return undefined;

    return resolved;
  }

  const assetIndex = normalized.lastIndexOf("/assets/");

  if (assetIndex >= 0) return normalized.slice(assetIndex);
  if (normalized.startsWith("assets/")) return "/" + normalized;
  const resolved = posix.normalize(posix.join(posix.dirname(importer), normalized));

  return resolved.startsWith("/assets/") ? resolved : resolved;
}

function validateStaticOutputRoots(
  rows: readonly unknown[],
  modules: readonly unknown[],
  root: string,
  target: "native" | "resume",
  expectedRootPath: string,
): void {
  const modulesByFilename = new Map<string, Data>();

  for (const rawModule of modules) {
    const module = asData(rawModule, target + " retained output module");
    const filename = string(module.filename, target + " retained output module filename");

    if (target === "resume" && module.target !== "resume")
      throw new TypeError("Private static output contains a non-resume retained compiler module");

    const key = filenameKey(root, filename);

    if (modulesByFilename.has(key) || typeof module.code !== "string" || !module.code)
      throw new TypeError(
        target + " retained output modules repeat a filename or omit compiled code",
      );

    modulesByFilename.set(key, module);
  }

  let foundRoot = false;
  let foundRootEntry = false;

  for (const raw of rows) {
    const output = asData(raw, target + " output root row");
    const outputPath = string(output.path, target + " output root path");

    if (outputPath === expectedRootPath) foundRoot = true;
    if (output.entryPoint === undefined) continue;

    if (typeof output.entryPoint !== "string")
      throw new TypeError(target + " output entry point must be a string");

    const key = filenameKey(root, staticSourceMetadataFilename(output.entryPoint, target));

    if (!modulesByFilename.has(key))
      throw new TypeError(
        target + " output graph entry point is absent from its retained compiled module capture",
      );

    if (outputPath === expectedRootPath) foundRootEntry = true;
  }

  if (!foundRoot || !foundRootEntry)
    throw new TypeError(
      target +
        " output graph omits its exact static closure root or retained root source: " +
        expectedRootPath,
    );
}

function assertNativePackageImportGraphCohort(
  targets: ReturnType<typeof readNativeClosureTargets>,
): 1 | 2 {
  const versions = [
    targets.server.checked.resolverGraph.version,
    targets.server.checked.nativeRequestGraph.graph.version,
    targets.server.delivered.resolverGraph.version,
    targets.resume.checked.resolverGraph.version,
    targets.resume.delivered.resolverGraph.version,
  ];

  const version = versions[0];

  if ((version !== 1 && version !== 2) || versions.some((item) => item !== version))
    throw new TypeError(
      "Native package-import closure requires one complete resolver graph cohort",
    );

  return version;
}

function readRawArtifactMap(value: unknown): RawArtifactMap {
  const record = fields(value, "raw native artifact map", [
    "runtimeFilename",
    "ownerFilename",
    "ownerArtifactPath",
    "internalFilename",
    "internalArtifactPath",
    "factoryFilename",
    "factoryArtifactPath",
    "sources",
    "manifests",
    "redirections",
    "edges",
  ]);
  const artifacts = (items: unknown, label: string): readonly RawArtifact[] =>
    array(items, label).map((item) => {
      const row = fields(item, label, ["filename", "packageName", "artifactPath", "sha256"]);
      const filename = string(row.filename, `${label} filename`);
      const packageName = string(row.packageName, `${label} package name`);
      const artifactPath = string(row.artifactPath, `${label} artifact path`);
      const sha256 = bareDigest(row.sha256, `${label} byte digest`);

      if (
        !/^(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]+$/u.test(packageName) ||
        !artifactPath.startsWith(`${bootstrapPrefix}${packageName}/`) ||
        artifactPath
          .split("/")
          .some((segment) => !segment || segment === "." || segment === "..") ||
        artifactPath.includes("\\")
      )
        throw new TypeError("A raw native artifact has no canonical package-relative path");

      return { filename, packageName, artifactPath, sha256 };
    });

  return {
    runtimeFilename: string(record.runtimeFilename, "raw Runtime filename"),
    ownerFilename: string(record.ownerFilename, "raw owner filename"),
    ownerArtifactPath: string(record.ownerArtifactPath, "raw owner artifact path"),
    internalFilename: string(record.internalFilename, "raw internal filename"),
    internalArtifactPath: string(record.internalArtifactPath, "raw internal artifact path"),
    factoryFilename: string(record.factoryFilename, "raw factory filename"),
    factoryArtifactPath: string(record.factoryArtifactPath, "raw factory artifact path"),
    sources: artifacts(record.sources, "raw native sources"),
    manifests: artifacts(record.manifests, "raw native manifests"),
    redirections: array(record.redirections, "raw native redirections").map((item) => {
      const row = fields(item, "raw native redirection", ["filename", "artifactPath", "sha256"]);

      return {
        filename: string(row.filename, "raw redirection filename"),
        artifactPath: string(row.artifactPath, "raw redirection artifact path"),
        sha256: bareDigest(row.sha256, "raw redirection digest"),
      };
    }),
    edges: array(record.edges, "raw native edges"),
  };
}

function authenticateRawArtifacts(
  raw: RawArtifactMap,
  framework: VerifiedNativeFrameworkCaptureV1,
  files: ReadonlyMap<string, Uint8Array>,
  root: string,
): ReadonlyMap<string, RawArtifact> {
  const rows = new Map<string, RawArtifact>();
  const names = new Set<string>();

  for (const row of [...raw.sources, ...raw.manifests]) {
    const key = filenameKey(root, row.filename);
    const installed = framework.rawFiles.get(row.artifactPath);
    const staged = files.get(row.artifactPath);
    const verifiedStaged = framework.verifiedStagedFiles.get(row.artifactPath);

    if (rows.has(row.artifactPath) || names.has(key) || !installed || !staged || !verifiedStaged)
      throw new TypeError("Raw native artifact origins are repeated or unauthenticated");

    if (!sameBytes(verifiedStaged, staged) || hash(installed) !== row.sha256)
      throw new TypeError(`Raw native artifact bytes disagree: ${row.artifactPath}`);

    rows.set(row.artifactPath, row);
    names.add(key);
  }

  if (
    rows.size !== framework.rawFiles.size ||
    [...framework.rawFiles.keys()].some((path) => !rows.has(path))
  )
    throw new TypeError("The raw native map must cover the complete independently installed graph");

  const sources = new Map(raw.sources.map((item) => [item.artifactPath, item]));
  const anchors: readonly (readonly [string, string])[] = [
    [framework.runtimePath, raw.runtimeFilename],
    [framework.ownerPath, raw.ownerFilename],
    [framework.internalPath, raw.internalFilename],
    [framework.factoryPath, raw.factoryFilename],
  ];

  if (
    raw.ownerArtifactPath !== framework.ownerPath ||
    raw.internalArtifactPath !== framework.internalPath ||
    raw.factoryArtifactPath !== framework.factoryPath
  )
    throw new TypeError("Raw native entry anchors differ from installed export selection");

  for (const [path, filename] of anchors)
    if (filenameKey(root, sources.get(path)?.filename ?? "") !== filenameKey(root, filename))
      throw new TypeError("A raw native anchor does not identify its actual installed source");

  const expectedSources = new Set([...framework.packagePaths, ...framework.anchorPaths]);

  if (
    sources.size !== expectedSources.size ||
    [...sources.keys()].some((path) => !expectedSources.has(path))
  )
    throw new TypeError(
      "Raw native source and manifest roles do not match installed capture roles",
    );

  const redirections = new Map<string, Data>();

  for (const row of raw.redirections) {
    const path = string(row.artifactPath, "raw redirection path");
    const source = sources.get(path);

    if (
      redirections.has(path) ||
      !source ||
      row.sha256 !== source.sha256 ||
      filenameKey(root, string(row.filename, "raw redirection filename")) !==
        filenameKey(root, source.filename)
    )
      throw new TypeError("A raw native redirection differs from its authenticated source");

    redirections.set(path, row);
  }

  if (redirections.size !== sources.size)
    throw new TypeError("Raw native redirections omit an authenticated source");

  return rows;
}

function bindRawGraph(
  value: unknown,
  raw: RawArtifactMap,
  rawByPath: ReadonlyMap<string, RawArtifact>,
  framework: VerifiedNativeFrameworkCaptureV1,
  root: string,
  requireComplete = false,
): void {
  const graph = asData(value, "final resolver graph");
  const sources = sourceIndex(graph.sources, root, "final resolver sources");
  const manifests = sourceIndex(graph.manifests, root, "final resolver manifests");

  for (const [rows, retained] of [
    [raw.sources, sources],
    [raw.manifests, manifests],
  ] as const)
    for (const row of rows) {
      const input = retained.get(filenameKey(root, row.filename));
      const installed = framework.rawFiles.get(row.artifactPath)!;

      if (!input && !requireComplete) continue;

      if (
        !input ||
        !sameBytes(new TextEncoder().encode(input.source), installed) ||
        input.digest !== `sha256-${rawByPath.get(row.artifactPath)!.sha256}`
      )
        throw new TypeError(
          `A final graph does not retain its authenticated installed bytes: ${row.filename}`,
        );
    }
}

function bindNativeCheckingInputs(
  inputs: readonly SourceData[],
  nativeSources: readonly SourceData[],
  root: string,
): void {
  const retained = sourceIndex(nativeSources, root, "native checking source population");

  for (const input of inputs) {
    // The producer inserts this exact module-suffix subset, including .d.ts, but not every configuration input.
    if (!/\.(?:[cm]?[jt]sx?)$/iu.test(input.filename)) continue;

    const source = retained.get(filenameKey(root, input.filename));

    if (!source || source.source !== input.source || source.digest !== input.digest)
      throw new TypeError(
        "A module-like final checking input is absent from the native request source population",
      );
  }
}

function bindInstalledImports(
  value: unknown,
  raw: RawArtifactMap,
  framework: VerifiedNativeFrameworkCaptureV1,
  policy: NativeTargetPolicyV1,
  root: string,
): void {
  const graph = asData(value, "native request graph");
  const graphVersion = graph.version;
  const edges = array(graph.edges, "native request edges");

  if (graphVersion !== 1 && graphVersion !== 2)
    throw new TypeError("A native request graph has an unsupported version");

  const byArtifact = new Map(raw.sources.map((item) => [item.artifactPath, item]));

  for (const row of raw.sources) {
    if (framework.anchorPaths.has(row.artifactPath)) continue;

    const bytes = framework.rawFiles.get(row.artifactPath)!;
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const specifiers = new Set(nativeModuleSpecifiers(row.artifactPath, source));
    const from = filenameKey(root, row.filename);
    const outgoing = edges.filter(
      (edge) =>
        filenameKey(
          root,
          string(
            asData(asData(edge, "native edge").observed, "native observed edge").from,
            "native importer",
          ),
        ) === from,
    );

    if (outgoing.length !== specifiers.size)
      throw new TypeError(
        `A final native graph omits or adds installed import requests: ${row.filename}`,
      );

    for (const specifier of specifiers) {
      const matches = outgoing.filter(
        (edge) =>
          asData(asData(edge, "native edge").observed, "native observed edge").specifier ===
          specifier,
      );

      if (matches.length !== 1)
        throw new TypeError("A native installed import has no unique captured request/result pair");

      const matchedEdge = asData(matches[0], "native edge");
      const observed = asData(matchedEdge.observed, "native observed import");
      const result = asData(matchedEdge.result, "native import result");

      if (policy.externalModules.includes(specifier)) {
        if (result.kind !== "external" || result.specifier !== specifier)
          throw new TypeError("An installed native external differs from the selected policy");

        continue;
      }

      const capturedImportPath = framework.packageImportPaths.get(
        `${row.artifactPath}\0${specifier}`,
      );

      if (specifier.startsWith("#")) {
        if (graphVersion !== 2)
          throw new TypeError(
            `A native package-private import requires V2 issuer evidence: ${specifier}`,
          );

        const scope = asData(observed.packageImportScope, "native private-import scope");
        const selection = asData(scope.selection, "native private-import selection");
        const provenance = asData(result.provenance, "native private-import provenance");

        if (
          scope.kind !== "walked" ||
          selection.kind !== "target" ||
          selection.key !== specifier ||
          provenance.packageImport !== specifier ||
          Object.hasOwn(provenance, "packageSubpath") ||
          !capturedImportPath
        )
          throw new TypeError(
            `A captured native private import lacks an actual package-map selection: ${specifier}`,
          );
      }

      const dependencyPath =
        framework.packageImportPaths.get(`${row.artifactPath}\0${specifier}`) ??
        (specifier.startsWith("./") || specifier.startsWith("../")
          ? posix.normalize(posix.join(posix.dirname(row.artifactPath), specifier))
          : undefined);
      const dependency = dependencyPath ? byArtifact.get(dependencyPath) : undefined;

      if (
        !dependency ||
        result.kind !== "resolved" ||
        filenameKey(root, string(result.filename, "native result filename")) !==
          filenameKey(root, dependency.filename)
      )
        throw new TypeError(
          `A final native import differs from installed resolution: ${row.filename} -> ${specifier}`,
        );
    }
  }
}

function bindStagedOrigins(
  stagedFiles: readonly unknown[],
  raw: RawArtifactMap,
  root: string,
  framework: VerifiedNativeFrameworkCaptureV1,
): void {
  const expected = new Map(
    [...raw.sources, ...raw.manifests].map((item) => [item.artifactPath, item]),
  );
  const seen = new Set<string>();

  for (const value of stagedFiles) {
    const row = asData(value, "staged native source");

    if (row.kind !== "trusted-runtime-source" && row.kind !== "trusted-package-manifest") continue;

    const path = string(row.artifactPath, "staged raw artifact path");
    const origin = expected.get(path);
    const verifiedStaged = framework.verifiedStagedFiles.get(path);

    if (
      !origin ||
      !verifiedStaged ||
      seen.has(path) ||
      row.sha256 !== hash(verifiedStaged) ||
      filenameKey(root, string(row.sourceFilename, "staged raw source filename")) !==
        filenameKey(root, origin.filename)
    )
      throw new TypeError("Staged native source origins differ from the installed artifact map");

    seen.add(path);
  }

  if (seen.size !== expected.size)
    throw new TypeError("Staged native source origins omit installed artifacts");
}

function bindCompilerRuntimeEntries(
  value: unknown,
  specifier: string,
  raw: RawArtifactMap,
  root: string,
  ownerAssociation: NativeOwnerBridgeAssociationV1,
): void {
  const graph = asData(value, "native compiler-entry graph");
  let ownerRequests = 0;

  for (const value of array(graph.edges, "native compiler-entry edges")) {
    const edge = asData(value, "native compiler-entry edge");
    const observed = asData(edge.observed, "native compiler-entry request");
    const result = asData(edge.result, "native compiler-entry result");

    if (result.kind !== "resolved") continue;

    const provenance = asData(result.provenance, "native compiler-entry provenance");
    const path = array(provenance.conditionPath, "native compiler-entry condition path");

    if (path[0] !== "compiler-entry") continue;

    const ownerEntry =
      path.length === 2 &&
      path[1] === ownerAssociation.specifier &&
      observed.specifier === ownerAssociation.specifier &&
      filenameKey(root, string(observed.from, "native compiler-entry importer")) ===
        filenameKey(root, ownerAssociation.bridgeFilename);

    if (ownerEntry) {
      if (
        filenameKey(root, string(result.filename, "native compiler owner filename")) !==
          filenameKey(root, ownerAssociation.ownerFilename) ||
        result.digest !== `sha256-${ownerAssociation.ownerSha256}` ||
        (provenance.packageName !== undefined &&
          provenance.packageName !== ownerAssociation.ownerPackageName) ||
        (provenance.packageManifest !== undefined &&
          filenameKey(root, string(provenance.packageManifest, "native owner package manifest")) !==
            filenameKey(root, ownerAssociation.ownerManifestFilename))
      )
        throw new TypeError(
          "A native compiler owner entry differs from its selected captured source",
        );

      ownerRequests += 1;

      if (ownerRequests > 1)
        throw new TypeError("A native compiler graph repeats the bridge creator request");

      continue;
    }

    if (
      path.length !== 2 ||
      path[1] !== specifier ||
      observed.specifier !== specifier ||
      filenameKey(root, string(result.filename, "native compiler Runtime filename")) !==
        filenameKey(root, raw.runtimeFilename)
    )
      throw new TypeError("A native compiler entry is not bound to its installed Runtime source");
  }
}

function bindNativeOwnerBridgeCompilerEntry(
  value: unknown,
  ownerAssociation: NativeOwnerBridgeAssociationV1,
  root: string,
  label: string,
): void {
  const graph = asData(value, label + " graph");
  const matches = array(graph.edges, label + " edges").filter((rawEdge) => {
    const edge = asData(rawEdge, label + " edge");
    const observed = asData(edge.observed, label + " request");

    return (
      filenameKey(root, string(observed.from, label + " importer")) ===
        filenameKey(root, ownerAssociation.bridgeFilename) &&
      observed.specifier === ownerAssociation.specifier
    );
  });

  if (matches.length !== 1) throw new TypeError(label + " has no unique captured resolver edge");

  const edge = asData(matches[0], label + " edge");
  const observed = asData(edge.observed, label + " observation");
  const result = asData(edge.result, label + " result");
  const provenance = asData(result.provenance, label + " provenance");
  const path = array(provenance.conditionPath, label + " condition path");

  if (
    path.length !== 2 ||
    path[0] !== "compiler-entry" ||
    path[1] !== ownerAssociation.specifier ||
    observed.outcome !== "resolved" ||
    filenameKey(root, string(observed.resolvedFilename, label + " observed owner filename")) !==
      filenameKey(root, ownerAssociation.ownerFilename) ||
    observed.resolvedDigest !== `sha256-${ownerAssociation.ownerSha256}` ||
    result.kind !== "resolved" ||
    filenameKey(root, string(result.filename, label + " result owner filename")) !==
      filenameKey(root, ownerAssociation.ownerFilename) ||
    result.digest !== `sha256-${ownerAssociation.ownerSha256}` ||
    (provenance.packageName !== undefined &&
      provenance.packageName !== ownerAssociation.ownerPackageName) ||
    (provenance.packageManifest !== undefined &&
      filenameKey(root, string(provenance.packageManifest, label + " package manifest")) !==
        filenameKey(root, ownerAssociation.ownerManifestFilename))
  )
    throw new TypeError(label + " differs from the authenticated physical owner request");
}

function validateConfigurationSourceSelection(
  selection: Data,
  inputEvidence: Data,
  projectRoot: string,
  label: string,
): void {
  const rawConfigurationSource = asData(
    selection.configurationSource,
    label + " configuration source",
  );
  const kind = string(rawConfigurationSource.kind, label + " configuration source kind");

  if (kind !== "default" && kind !== "json" && kind !== "typescript")
    throw new TypeError(label + " has an unsupported configuration source kind");

  const configurationSource = fields(
    rawConfigurationSource,
    label + " configuration source",
    kind === "default"
      ? ["version", "kind", "root", "candidates"]
      : ["version", "kind", "root", "candidates", "source"],
  );

  if (configurationSource.version !== 1)
    throw new TypeError(label + " configuration source has an unsupported version");

  const projectPath = windowsPath(projectRoot) ? win32 : posix;
  const capturedRoot = string(configurationSource.root, label + " configuration source root");

  if (
    !projectPath.isAbsolute(capturedRoot) ||
    filenameKey(projectRoot, capturedRoot) !== filenameKey(projectRoot, projectRoot)
  )
    throw new TypeError(label + " configuration source belongs to another project root");

  const expectedCandidateFilenames = ["hesperia.config.json", "hesperia.config.ts"] as const;
  const rawCandidates = array(configurationSource.candidates, label + " configuration candidates");

  if (rawCandidates.length !== expectedCandidateFilenames.length)
    throw new TypeError(label + " configuration source must observe both candidate paths");

  const candidates = rawCandidates.map((value, index) => {
    const candidate = fields(
      value,
      label + " configuration candidate",
      ["filename", "status"],
      ["realpath"],
    );
    const filename = string(candidate.filename, label + " configuration candidate filename");
    const status = candidate.status;

    if (filename !== expectedCandidateFilenames[index])
      throw new TypeError(label + " configuration candidate order or lexical path differs");

    if (status !== "missing" && status !== "non-file" && status !== "file")
      throw new TypeError(label + " configuration candidate has an unsupported status");

    if (status === "missing") {
      if (Object.hasOwn(candidate, "realpath"))
        throw new TypeError(label + " missing configuration candidate has a realpath");
    } else {
      const realpath = string(candidate.realpath, label + " configuration candidate realpath");

      if (!projectPath.isAbsolute(realpath) || realpath.includes("\0"))
        throw new TypeError(label + " configuration candidate realpath must be absolute");
    }

    return candidate;
  });

  const jsonStatus = candidates[0]!.status;
  const typescriptStatus = candidates[1]!.status;

  if (
    (kind === "default" && (jsonStatus === "file" || typescriptStatus === "file")) ||
    (kind === "json" && (jsonStatus !== "file" || typescriptStatus === "file")) ||
    (kind === "typescript" && (typescriptStatus !== "file" || jsonStatus === "file"))
  )
    throw new TypeError(label + " configuration kind differs from its path observations");

  let capturedSource: Data | undefined;

  if (kind !== "default") {
    const sourceFields = fields(
      configurationSource.source,
      label + " captured configuration source",
      kind === "typescript"
        ? ["filename", "source", "sourceDigest", "bytesBase64", "importObservation"]
        : ["filename", "source", "sourceDigest", "bytesBase64"],
    );
    const sourceFilename = string(sourceFields.filename, label + " configuration filename");
    const expectedSourceFilename =
      kind === "json" ? expectedCandidateFilenames[0] : expectedCandidateFilenames[1];
    const selectedCandidate = kind === "json" ? candidates[0]! : candidates[1]!;

    if (sourceFilename !== expectedSourceFilename || selectedCandidate.status !== "file")
      throw new TypeError(label + " captured configuration filename is not the selected path");

    const sourceText = text(sourceFields.source, label + " configuration text");
    const sourceDigest = string(sourceFields.sourceDigest, label + " configuration source digest");
    const bytesBase64 = text(sourceFields.bytesBase64, label + " configuration source bytes");
    const sourceBytes = Buffer.from(bytesBase64, "base64");

    if (
      sourceBytes.toString("base64") !== bytesBase64 ||
      sourceBytes.toString("utf8") !== sourceText ||
      !hexPattern.test(sourceDigest) ||
      hash(sourceBytes) !== sourceDigest
    )
      throw new TypeError(label + " configuration source bytes, UTF-8 text, or digest differ");

    if (kind === "typescript") {
      const importObservation = fields(
        sourceFields.importObservation,
        label + " TypeScript configuration import observation",
        [
          "url",
          "firstReadByProjectGuard",
          "bytesUnchangedAfterImport",
          "evaluatedModuleBytes",
          "transitiveImportGraph",
        ],
      );
      const expectedUrl = pathToFileURL(
        projectPath.resolve(projectRoot, expectedCandidateFilenames[1]),
        { windows: windowsPath(projectRoot) },
      ).href;

      if (
        importObservation.url !== expectedUrl ||
        typeof importObservation.firstReadByProjectGuard !== "boolean" ||
        importObservation.bytesUnchangedAfterImport !== true ||
        importObservation.evaluatedModuleBytes !== "unobserved" ||
        importObservation.transitiveImportGraph !== "not-captured"
      )
        throw new TypeError(label + " TypeScript configuration import observation differs");
    }

    capturedSource = sourceFields;
  }

  assertSameData(
    configurationSource,
    inputEvidence.configurationSource,
    label + " configuration source and evidence",
  );

  assertSameData(
    selection.configSources,
    capturedSource === undefined ? [] : [{ ...capturedSource, kind }],
    label + " configuration source projection",
  );
}

function validateCloudflareAdapterBuildBinding(
  value: unknown,
  buildIdentity: string,
  policy: NativeTargetPolicyV1,
): VerifiedCloudflareAdapterSetupV1 {
  const binding = fields(value, "Cloudflare adapter build binding", [
    "version",
    "kind",
    "baseIdentity",
    "setup",
  ]);
  const setup = fields(binding.setup, "Cloudflare adapter setup", [
    "version",
    "provider",
    "scope",
    "resources",
  ]);
  const scope = fields(setup.scope, "Cloudflare adapter scope", [
    "applicationId",
    "publicationId",
    "partitionId",
  ]);
  const resources = fields(setup.resources, "Cloudflare adapter resources", [
    "accountId",
    "workerName",
    "durableObjectNamespaceId",
    "r2BucketName",
  ]);

  if (
    binding.version !== 1 ||
    binding.kind !== "cloudflare-adapter-build" ||
    typeof binding.baseIdentity !== "string" ||
    !digestPattern.test(binding.baseIdentity) ||
    setup.version !== 1 ||
    setup.provider !== "cloudflare" ||
    policy.binding.declaration.runtime !== "workerd" ||
    policy.binding.declaration.profile !== "module-worker" ||
    digestJson(binding) !== buildIdentity
  )
    throw new TypeError("Cloudflare adapter input does not match its selected build identity");

  for (const [label, values] of [
    ["scope", scope],
    ["resources", resources],
  ] as const) {
    for (const [key, value] of Object.entries(values)) {
      if (
        typeof value !== "string" ||
        value.length === 0 ||
        value.trim() !== value ||
        value.includes("\0")
      )
        throw new TypeError(
          "Cloudflare adapter " + label + "." + key + " must be a nonempty unchanged identifier",
        );
    }
  }

  return Object.freeze({
    version: 1,
    provider: "cloudflare",
    scope: Object.freeze({
      applicationId: scope.applicationId as string,
      publicationId: scope.publicationId as string,
      partitionId: scope.partitionId as string,
    }),
    resources: Object.freeze({
      accountId: resources.accountId as string,
      workerName: resources.workerName as string,
      durableObjectNamespaceId: resources.durableObjectNamespaceId as string,
      r2BucketName: resources.r2BucketName as string,
    }),
  });
}

function validateCloudflareInvalidationPolicy(
  selection: Data,
  root: string,
): VerifiedNativePairedClosureV1["invalidationPolicy"] {
  const observation = fields(
    selection.invalidationPolicyResolution,
    "invalidation policy observation",
    ["version", "authored", "resolved", "root", "configurationKind", "configurationSourceDigest"],
  );
  const evidence = asData(selection.inputSelectionEvidence, "immutable selection evidence");
  const identity = asData(selection.identityInput, "native build identity input");
  const binding = asData(selection.adapterBuildBinding, "Cloudflare adapter build binding");
  const configuration = asData(selection.configuration, "selected project configuration");
  const source = asData(selection.configurationSource, "selected configuration source");
  const pathFlavor = windowsPath(root) ? win32 : posix;
  const capturedDigest =
    source.kind === "default"
      ? null
      : asData(source.source, "selected configuration source bytes").sourceDigest;

  if (
    observation.version !== 1 ||
    observation.configurationKind !== source.kind ||
    observation.configurationSourceDigest !== capturedDigest ||
    typeof observation.root !== "string" ||
    !pathFlavor.isAbsolute(observation.root) ||
    filenameKey(root, observation.root) !== filenameKey(root, root) ||
    identity.version !== 1 ||
    digestJson(identity) !== binding.baseIdentity
  )
    throw new TypeError("Invalidation policy observation does not match its selected build");

  assertSameData(
    observation,
    evidence.invalidationPolicyResolution,
    "invalidation policy evidence",
  );
  assertSameData(
    observation,
    identity.invalidationPolicyResolution,
    "invalidation policy identity input",
  );
  assertSameData(configuration, identity.configuration, "project configuration identity input");
  assertSameData(source, identity.configurationSource, "configuration source identity input");
  assertSameData(selection.target, identity.target, "target identity input");
  assertSameData(selection.nativePolicy, identity.nativePolicy, "native policy identity input");

  if (identity.renderIdentity !== selection.renderIdentity)
    throw new TypeError("Invalidation policy identity input has another render identity");

  const authored = fields(
    observation.authored,
    "authored invalidation policy",
    ["invalidation", "freshness"],
    ["staleRetentionMs"],
  );
  const resolved = fields(
    observation.resolved,
    "resolved invalidation policy",
    ["invalidationBudgets"],
    ["freshness", "invalidationFreshness", "staleRetentionMs"],
  );
  const budgetNames = [
    "initialDeadlineMs",
    "recoveryAttemptMs",
    "recoveryAdmissionRetentionMs",
    "latestLookupGraceMs",
  ] as const;
  const overrides = fields(authored.invalidation, "authored invalidation budgets", [], budgetNames);
  const supplied = fields(
    resolved.invalidationBudgets,
    "resolved invalidation budgets",
    budgetNames,
  );
  const defaults: ResolvedInvalidationBudgets = {
    initialDeadlineMs: 30_000,
    recoveryAttemptMs: 30_000,
    recoveryAdmissionRetentionMs: 86_400_000,
    latestLookupGraceMs: 3_600_000,
  };
  const budgets = { ...defaults };

  for (const name of budgetNames) {
    const value = Object.hasOwn(overrides, name) ? overrides[name] : defaults[name];
    const minimum = name === "latestLookupGraceMs" ? 0 : 1;

    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < minimum ||
      supplied[name] !== value
    )
      throw new TypeError("Invalidation budget differs from its resolved project setting: " + name);

    budgets[name] = value;
  }

  if (
    authored.freshness !== null &&
    authored.freshness !== "revoke" &&
    authored.freshness !== "retain"
  )
    throw new TypeError("Invalid authored freshness");

  const window = Object.hasOwn(authored, "staleRetentionMs")
    ? authored.staleRetentionMs
    : undefined;

  if (
    Object.hasOwn(authored, "staleRetentionMs") &&
    (typeof window !== "number" || !Number.isSafeInteger(window) || window < 1)
  )
    throw new TypeError("Invalid authored stale retention limit");

  const freshness: FreshnessChoice | undefined =
    authored.freshness === "retain"
      ? window === undefined
        ? undefined
        : Object.freeze({ mode: "retain-old", finiteStaleWindowMs: window as number })
      : Object.freeze({ mode: "revoke" });
  const authoredChoice = authored.freshness ?? undefined;

  for (const [name, record] of [
    ["resolved", resolved],
    ["selected", configuration],
  ] as const) {
    if (
      Object.hasOwn(record, "freshness") !== (authoredChoice !== undefined) ||
      (authoredChoice !== undefined && record.freshness !== authoredChoice)
    )
      throw new TypeError(`${name} project freshness differs from its captured setting`);

    if (freshness === undefined) {
      if (Object.hasOwn(record, "invalidationFreshness"))
        throw new TypeError(`${name} project freshness is unresolved without a retention limit`);
    } else {
      if (!Object.hasOwn(record, "invalidationFreshness"))
        throw new TypeError(`${name} project freshness choice is missing`);

      assertSameData(freshness, record.invalidationFreshness, `${name} invalidation freshness`);
    }
  }

  if (
    Object.hasOwn(resolved, "staleRetentionMs") !== (window !== undefined) ||
    Object.hasOwn(configuration, "staleRetentionMs") !== (window !== undefined) ||
    (Object.hasOwn(resolved, "staleRetentionMs") ? resolved.staleRetentionMs : undefined) !==
      window ||
    (Object.hasOwn(configuration, "staleRetentionMs")
      ? configuration.staleRetentionMs
      : undefined) !== window
  )
    throw new TypeError("Stale retention limit differs from its captured project setting");

  assertSameData(budgets, configuration.invalidationBudgets, "selected invalidation budgets");

  if (source.kind === "default") {
    if (Object.keys(overrides).length !== 0 || authored.freshness !== null || window !== undefined)
      throw new TypeError("Default configuration cannot contain authored invalidation settings");
  } else if (source.kind === "json") {
    const sourceRecord = asData(
      JSON.parse(text(asData(source.source, "configuration source").source, "configuration JSON")),
      "configuration JSON",
    );
    const sourceBudgets: Data = Object.hasOwn(sourceRecord, "invalidation")
      ? fields(sourceRecord.invalidation, "configuration invalidation budgets", [], budgetNames)
      : {};
    const normalizedSourceBudgets = {
      ...sourceBudgets,
      ...(sourceBudgets.latestLookupGraceMs === 0 ? { latestLookupGraceMs: 0 } : {}),
    };

    assertSameData(normalizedSourceBudgets, overrides, "authored JSON invalidation budgets");

    if (
      (Object.hasOwn(sourceRecord, "freshness") ? sourceRecord.freshness : undefined) !==
        (authored.freshness ?? undefined) ||
      (Object.hasOwn(sourceRecord, "staleRetentionMs")
        ? sourceRecord.staleRetentionMs
        : undefined) !== window
    )
      throw new TypeError("Authored JSON freshness differs from its captured project setting");
  }

  return Object.freeze({
    invalidationBudgets: Object.freeze(budgets),
    ...(authoredChoice === undefined ? {} : { freshness: authoredChoice as "revoke" | "retain" }),
    ...(freshness === undefined ? {} : { invalidationFreshness: freshness }),
    ...(window === undefined ? {} : { staleRetentionMs: window as number }),
  });
}

function validateRegenerationBuildObservation(selection: Data): RegenerationBuildObservation {
  const evidence = asData(selection.inputSelectionEvidence, "immutable selection evidence");
  const identity = Object.hasOwn(selection, "identityInput")
    ? asData(selection.identityInput, "native build identity input")
    : undefined;
  const selected = Object.hasOwn(selection, "regenerationBuildCapture");
  const evidenced = Object.hasOwn(evidence, "regenerationBuildCapture");
  const identified = identity !== undefined && Object.hasOwn(identity, "regenerationBuildCapture");

  if (!selected && !evidenced && !identified) return Object.freeze({ kind: "unavailable" });

  if (!selected || !evidenced || !identified || !identity)
    throw new TypeError("Regeneration build capture is missing from its selected evidence");

  const observed = fields(selection.regenerationBuildCapture, "regeneration build capture", [
    "version",
    "configurationKind",
    "configurationSourceDigest",
    "capture",
  ]);
  const source = asData(selection.configurationSource, "selected configuration source");
  const sourceDigest =
    source.kind === "default"
      ? null
      : asData(source.source, "selected configuration source bytes").sourceDigest;

  if (
    (observed.version !== 1 && observed.version !== 2) ||
    (source.kind !== "default" && source.kind !== "json" && source.kind !== "typescript") ||
    observed.configurationKind !== source.kind ||
    observed.configurationSourceDigest !== sourceDigest ||
    (sourceDigest !== null &&
      (typeof sourceDigest !== "string" || !/^[0-9a-f]{64}$/u.test(sourceDigest)))
  )
    throw new TypeError("Regeneration capture differs from its selected configuration source");

  assertSameData(observed, evidence.regenerationBuildCapture, "regeneration capture evidence");
  assertSameData(observed, identity.regenerationBuildCapture, "regeneration capture identity");

  const capture = asData(observed.capture, "regeneration capture");
  const candidates = array(source.candidates, "selected configuration candidates");
  const hasNonFile = candidates.some(
    (candidate) => asData(candidate, "configuration candidate").status === "non-file",
  );

  if (capture.kind === "unavailable") {
    fields(capture, "unavailable regeneration capture", ["kind"]);
    if (!hasNonFile) throw new TypeError("Regeneration capture is unexpectedly unavailable");
    return Object.freeze({ kind: "unavailable", version: observed.version });
  }

  if (hasNonFile) throw new TypeError("Regeneration capture has an unavailable source candidate");

  let retained: Extract<
    RegenerationBuildObservation,
    { readonly kind: "build-observed" }
  >["capture"];

  if (capture.kind === "absent") {
    fields(capture, "absent regeneration capture", ["kind"]);
    retained = Object.freeze({ kind: "absent" });
  } else if (capture.kind === "present") {
    fields(capture, "present regeneration capture", ["kind", "value"]);
    const value = captureRegenerationSettings({ regeneration: capture.value }, observed.version);

    if (!value) throw new TypeError("A present regeneration capture has no settings");
    assertSameData(value, capture.value, "regeneration captured settings");
    retained = Object.freeze({ kind: "present", value });
  } else {
    throw new TypeError("Regeneration capture has an unsupported state");
  }

  if (source.kind === "default" && retained.kind !== "absent")
    throw new TypeError("Default configuration cannot contain a regeneration override");

  if (source.kind === "json") {
    const content = asData(source.source, "selected configuration source bytes");
    const raw = asData(
      JSON.parse(text(content.source, "configuration JSON")),
      "configuration JSON",
    );
    const value = captureRegenerationSettings(raw, observed.version);
    const expected = value === undefined ? { kind: "absent" } : { kind: "present", value };

    assertSameData(retained, expected, "authored JSON regeneration settings");
  }

  return Object.freeze({
    kind: "build-observed",
    version: observed.version,
    configurationKind: source.kind,
    configurationSourceDigest: sourceDigest,
    capture: retained,
  });
}

/** Correlate captured route-input descriptions with this build's retained source preimages. */
function bindPairedStaticRouteInputSelection(
  selection: Data,
  targets: readonly Data[],
  root: string,
): void {
  const captured = fields(selection.staticRouteInputs, "paired static route inputs", [
    "version",
    "routeTreeIdentity",
    "routes",
  ]);
  const identity = asData(selection.identityInput, "native build identity input");
  const evidence = asData(selection.inputSelectionEvidence, "immutable selection evidence");
  const manifest = asData(selection.routeManifest, "selected route manifest");

  if (captured.version !== 1 || captured.routeTreeIdentity !== digestJson(manifest))
    throw new TypeError("Static route inputs have a different selected route tree");

  assertSameData(captured, identity.staticRouteInputs, "static route inputs and build identity");
  assertSameData(
    captured,
    evidence.staticRouteInputs,
    "static route inputs and selection evidence",
  );
  assertSameData(manifest, identity.routeManifest, "static route tree and build identity");
  assertSameData(
    selection.routePlans,
    identity.routePlans,
    "static route plans and build identity",
  );

  const manifestRoutes = array(manifest.routes, "selected manifest routes").map((value) =>
    asData(value, "selected manifest route"),
  );
  const staticPlans = array(selection.routePlans, "selected route plans")
    .map((value) => asData(value, "selected route plan"))
    .filter((plan) => {
      const projection = asData(plan.projection, "selected route projection");

      return (plan.view === undefined || plan.view === "page") && projection.producer === "ssg";
    });
  const inputs = targets.map((target) =>
    sourceIndex(
      asData(asData(target.checked, "checked target").sources, "checked sources").inputs,
      root,
      "static route checking inputs",
    ),
  );
  const seen = new Set<string>();
  const rows = array(captured.routes, "paired static route inputs");

  if (rows.length !== staticPlans.length)
    throw new TypeError("Static route input population differs from selected static plans");

  for (const value of rows) {
    const row = fields(value, "static route input", [
      "routeId",
      "projection",
      "dimensions",
      "declaration",
    ]);
    const routeId = string(row.routeId, "static input route identity");

    if (seen.has(routeId)) throw new TypeError("Static route inputs repeat a route identity");
    seen.add(routeId);
    const plans = staticPlans.filter((plan) => plan.routeId === routeId);
    const routes = manifestRoutes.filter((route) => route.id === routeId);

    if (plans.length !== 1 || routes.length !== 1)
      throw new TypeError("Static route input has no unique selected plan and route");

    assertSameData(row.projection, plans[0]!.projection, "static input and selected projection");
    asData(row.dimensions, "captured static input dimensions");
    const files = asData(routes[0]!.files, "static route files");
    const declaration = asData(row.declaration, "static input declaration");

    if (declaration.kind === "scanner-absent") {
      fields(declaration, "scanner-absent static inputs", ["kind"]);

      if (files.route !== undefined)
        throw new TypeError("Scanner-absent inputs have a selected route source");

      continue;
    }

    if (declaration.kind !== "absent" && declaration.kind !== "declared")
      throw new TypeError("Static input declaration has an unsupported kind");

    fields(
      declaration,
      "static input declaration",
      declaration.kind === "declared"
        ? ["kind", "sourceFilename", "sourceDigest", "span", "checked", "importer"]
        : ["kind", "sourceFilename", "sourceDigest", "checked"],
    );
    const filename = string(declaration.sourceFilename, "static input source filename");
    const digest = prefixedDigest(declaration.sourceDigest, "static input source digest");

    if (
      typeof files.route !== "string" ||
      filenameKey(root, files.route) !== filenameKey(root, filename)
    )
      throw new TypeError("Static input source differs from its selected route file");

    const sourceKey = filenameKey(root, filename);

    if (inputs.some((input) => input.get(sourceKey)?.digest !== digest))
      throw new TypeError("Static input source differs from the retained checking inputs");

    if (declaration.kind === "absent") {
      const checked = fields(declaration.checked, "checked absent static inputs", ["kind"]);

      if (checked.kind !== "absent")
        throw new TypeError("Absent static inputs have another checked declaration kind");

      continue;
    }

    const span = fields(declaration.span, "static input declaration span", ["start", "end"]);
    const source = inputs[0]?.get(sourceKey)?.source;

    if (
      !Number.isSafeInteger(span.start) ||
      !Number.isSafeInteger(span.end) ||
      (span.start as number) < 0 ||
      (span.end as number) <= (span.start as number) ||
      source === undefined ||
      (span.end as number) > source.length
    )
      throw new TypeError("Static input declaration span is outside its checked source");

    const importer = fields(declaration.importer, "static input importer", [
      "filename",
      "sourceDigest",
      "exportName",
    ]);
    const checked = fields(
      declaration.checked,
      "checked static inputs",
      ["kind", "mode", "valueKind", "declarationOrigin", "fields"],
      ["schema", "importer"],
    );

    if (
      checked.kind !== "declared" ||
      checked.mode !== "static" ||
      (checked.valueKind !== "object" && checked.valueKind !== "undefined")
    )
      throw new TypeError("Static inputs have an unsupported checked declaration");

    const checkedOrigin = fields(checked.declarationOrigin, "checked static declaration origin", [
      "filename",
      "span",
    ]);

    if (
      filenameKey(root, string(checkedOrigin.filename, "checked static declaration filename")) !==
      sourceKey
    )
      throw new TypeError("Checked static declaration has another source");

    assertSameData(checkedOrigin.span, span, "checked and captured static declaration spans");

    if (Object.hasOwn(checked, "importer"))
      assertSameData(checked.importer, importer, "checked and captured static importers");

    const validateOrigin = (value: unknown, label: string): void => {
      const origin = fields(value, label, ["filename", "span"]);
      const originFilename = string(origin.filename, label + " filename");
      const originSpan = fields(origin.span, label + " span", ["start", "end"]);

      if (
        !Number.isSafeInteger(originSpan.start) ||
        !Number.isSafeInteger(originSpan.end) ||
        (originSpan.start as number) < 0 ||
        (originSpan.end as number) <= (originSpan.start as number)
      )
        throw new TypeError(label + " has an invalid source span");

      const originKey = filenameKey(root, originFilename);

      for (const input of inputs) {
        const retained = input.get(originKey);

        if (retained && (originSpan.end as number) > retained.source.length)
          throw new TypeError(label + " is outside its retained checking source");
      }
    };
    const checkedFields = array(checked.fields, "checked static input fields");
    const fieldNames = new Set<string>();

    for (const value of checkedFields) {
      const field = fields(value, "checked static input field", [
        "name",
        "origin",
        "sourceKind",
        "sourceName",
        "sourceNameOrigin",
      ]);
      const name = text(field.name, "checked static input field name");

      if (
        fieldNames.has(name) ||
        name === "__proto__" ||
        name === "$schema" ||
        (field.sourceKind !== "query" &&
          field.sourceKind !== "header" &&
          field.sourceKind !== "cookie")
      )
        throw new TypeError("Checked static inputs repeat a field or use an unsupported source");

      fieldNames.add(name);
      text(field.sourceName, "checked static input source name");
      validateOrigin(field.origin, "checked static input field origin");
      validateOrigin(field.sourceNameOrigin, "checked static input source-name origin");
    }

    if (
      checked.valueKind === "undefined" &&
      (checkedFields.length !== 0 || Object.hasOwn(checked, "schema"))
    )
      throw new TypeError("Undefined static inputs cannot contain checked fields or schema");

    if (Object.hasOwn(checked, "schema")) {
      const schema = fields(
        checked.schema,
        "checked static input schema",
        ["origin", "validateSignatureOrigin"],
        ["valueOrigin"],
      );

      validateOrigin(schema.origin, "checked static schema origin");
      validateOrigin(schema.validateSignatureOrigin, "checked static schema signature origin");

      if (Object.hasOwn(schema, "valueOrigin"))
        validateOrigin(schema.valueOrigin, "checked static schema value origin");
    }

    const importerFilename = string(importer.filename, "static input importer filename");
    const expectedFilename = `.hesperia/generated/route-input-artifacts/route-inputs-${hash(routeId)}.ts`;

    if (
      filenameKey(root, importerFilename) !== filenameKey(root, expectedFilename) ||
      importer.exportName !== "routeInputs"
    )
      throw new TypeError("Static input importer differs from its selected route");

    const importerDigest = prefixedDigest(importer.sourceDigest, "static input importer digest");
    const flavor = windowsPath(root) ? win32 : posix;
    const relativeSource = flavor
      .relative(
        flavor.dirname(flavor.resolve(root, importerFilename)),
        flavor.resolve(root, filename),
      )
      .replaceAll("\\", "/");
    const specifier = relativeSource.startsWith(".") ? relativeSource : `./${relativeSource}`;
    const expectedSource =
      `import routeConfiguration from ${JSON.stringify(specifier)};\n` +
      "export const routeInputs = routeConfiguration.inputs;\n";
    const importerKey = filenameKey(root, importerFilename);

    if (
      importerDigest !== `sha256-${hash(expectedSource)}` ||
      inputs.some(
        (input) =>
          input.get(importerKey)?.digest !== importerDigest ||
          input.get(importerKey)?.source !== expectedSource,
      )
    )
      throw new TypeError("Static input importer differs from its retained checking source");
  }
}

function bindNativeBootstrapSelection(
  discovery: unknown,
  raw: RawArtifactMap,
  server: NativeFinalServerClosureV2,
  owner: NativeOwnerBridgeAssociationV1,
  runtimeSpecifier: string,
  root: string,
): void {
  const label = "input and final installed native selection";
  const graph = server.checked.nativeRequestGraph.graph;
  const alias = `hesperia:native-graph-bridge:${server.buildIdentity}`;

  if (graph.version !== 2 || !graph.edges.some(({ observed }) => observed.specifier === alias)) {
    assertSameData(discovery, raw, label);
    return;
  }

  // The staged bridge and its two import spellings have already been reconstructed from output.
  const sources = sourceIndex(graph.sources, root, "native bridge graph sources");
  const bridge = sources.get(filenameKey(root, owner.bridgeFilename));

  if (!bridge) throw new TypeError("Native request graph lost the generated bridge source");
  const conditions = [...new Set(graph.conditions)].sort();

  for (const { observed, result } of graph.edges) {
    if (observed.specifier !== alias) continue;

    if (
      result.kind !== "resolved" ||
      result.filename !== bridge.filename ||
      result.source !== bridge.source ||
      result.digest !== bridge.digest
    )
      throw new TypeError("Native request graph selected a different bridge");
  }

  const requests = graph.edges.filter(
    ({ observed }) => filenameKey(root, observed.from) === filenameKey(root, bridge.filename),
  );

  if (requests.length !== 2) throw new TypeError("Native bridge requires both generated requests");

  for (const [index, specifier, filename] of [
    [0, runtimeSpecifier, raw.runtimeFilename],
    [1, owner.specifier, raw.ownerFilename],
  ] as const) {
    const target = sources.get(filenameKey(root, filename));

    if (!target) throw new TypeError("Native bridge request lost its installed target");
    const request = requireNativeOwnerResolverEdge(
      requests,
      root,
      bridge.filename,
      specifier,
      filename,
      target.source,
      target.digest.slice("sha256-".length),
      "native bridge request",
      true,
    );
    const { observed, result } = requests[index]!;

    if (
      request !== requests[index] ||
      observed.outcome !== "resolved" ||
      result.kind !== "resolved"
    )
      throw new TypeError("Native bridge requests changed their compiler order");

    const conditionPath = ["compiler-entry", specifier];
    const provenance = { conditions, conditionPath };

    assertSameData(observed.conditionPath, conditionPath, "native bridge request site");
    assertSameData(observed.provenance, provenance, "native bridge request provenance");
    assertSameData(result.provenance, provenance, "native bridge result provenance");
  }

  // raw.edges is still the complete projection of the checked request graph.
  const edges = raw.edges.filter((edge) => !requests.some((request) => sameData(request, edge)));

  if (edges.length + 2 !== raw.edges.length)
    throw new TypeError("Native selection lost a generated bridge request");

  assertSameData(discovery, { ...raw, edges }, label);
}

function validateInputSelection(
  value: unknown,
  markup: unknown,
  hosting: HostingRecordV3,
  policy: NativeTargetPolicyV1,
  buildIdentity: string,
  root: string,
  serverEntryPath: string,
): void {
  // This discovery record is correlation data; the final checking records above supply the binding preimages.
  const selection = fields(
    value,
    "immutable input selection",
    [
      "version",
      "kind",
      "buildIdentity",
      "renderIdentity",
      "target",
      "nativePolicy",
      "configuration",
      "configurationSource",
      "configSources",
      "sourceDigests",
      "inputSelectionEvidence",
      "routeManifest",
      "routePlans",
      "publicFiles",
      "nativeTrustedClosure",
    ],
    [
      "adapterBuildBinding",
      "invalidationPolicyResolution",
      "regenerationBuildCapture",
      "identityInput",
      "staticRouteInputs",
    ],
  );

  if (
    selection.version !== 1 ||
    selection.kind !== "immutable-input-selection" ||
    selection.buildIdentity !== buildIdentity
  )
    throw new TypeError("Input selection belongs to another native build");

  if (Object.hasOwn(selection, "adapterBuildBinding"))
    validateCloudflareAdapterBuildBinding(selection.adapterBuildBinding, buildIdentity, policy);

  string(selection.renderIdentity, "input selection render identity");
  assertSameData(selection.target, policy.binding, "input selection target");
  assertSameData(selection.nativePolicy, policy, "input selection native policy");
  assertSameData(selection.publicFiles, hosting.publicFiles, "input selection public inventory");
  const inputs = asData(selection.inputSelectionEvidence, "immutable selection evidence");

  validateConfigurationSourceSelection(selection, inputs, root, "input selection");

  const finalMarkup = asData(markup, "final markup resources");

  assertSameData(
    inputs.markupResources,
    { digest: finalMarkup.digest, records: finalMarkup.records },
    "input and final markup selection",
  );
  const routes = array(selection.routePlans, "selected route plans");
  const byRouteView = new Map<string, Data>();

  for (const value of routes) {
    const route = asData(value, "selected route plan");
    const routeId = string(route.routeId, "selected route identity");
    const view = Object.hasOwn(route, "view") ? route.view : "page";

    if (view !== "page" && view !== "not-found")
      throw new TypeError("Input selection has an unsupported route view");

    const identity = JSON.stringify([view, routeId]);

    if (byRouteView.has(identity))
      throw new TypeError("Input selection repeats a route-view identity");

    byRouteView.set(identity, route);
  }

  const staticPages = hosting.staticServingPages ?? [];

  if (byRouteView.size !== hosting.serverPages.length + staticPages.length)
    throw new TypeError("Input selection and Hosting disagree on their route-view population");

  for (const page of hosting.serverPages) {
    const view = page.view ?? "page";

    if (view !== "page" && view !== "not-found")
      throw new TypeError("Hosting contains an unsupported route view");

    const route = byRouteView.get(JSON.stringify([view, page.routeId]));

    if (!route || page.buildIdentity !== buildIdentity)
      throw new TypeError("A Hosting route view has no matching selected input");

    assertSameData(route.projection, page.projection, "selected route projection");
  }

  for (const page of staticPages) {
    const route = byRouteView.get(JSON.stringify(["page", page.routeId]));

    if (
      !route ||
      page.buildIdentity !== buildIdentity ||
      page.renderIdentity !== selection.renderIdentity ||
      page.routeTreeIdentity !==
        digestJson(asData(selection.routeManifest, "selected route manifest")) ||
      page.serverEntry.path !== serverEntryPath ||
      page.serverEntry.exportName !== "default"
    )
      throw new TypeError("A Hosting static page differs from its selected input and dispatcher");

    assertSameData(route.projection, page.projection, "selected static route projection");
  }

  if (hosting.routeData) {
    if (
      hosting.buildIdentity !== buildIdentity ||
      hosting.routeData.renderIdentity !== selection.renderIdentity ||
      hosting.routeData.serverEntry.path !== serverEntryPath ||
      hosting.routeData.serverEntry.exportName !== "default" ||
      !hosting.routeLoadPrograms
    )
      throw new TypeError(
        "The route-data Host descriptor differs from its actual Native entry capture",
      );
  }
}

function bindPairedEmission(
  value: unknown,
  targets: readonly Data[],
  nativeModules: readonly unknown[],
  browserModules: readonly unknown[],
  selectionValue: unknown,
  expectedBuildIdentity: string,
  runtimeSpecifier: string,
  root: string,
): void {
  const pair = fields(value, "paired compiler emission", ["version", "renderIdentity", "modules"]);
  const selection = asData(selectionValue, "input selection");
  const nativeGraphBridgeSpecifier = `hesperia:native-graph-bridge:${expectedBuildIdentity}`;

  if (
    pair.version !== 1 ||
    pair.renderIdentity !== selection.renderIdentity ||
    selection.buildIdentity !== expectedBuildIdentity ||
    runtimeSpecifier !==
      `hesperia:compiler-runtime:render:${string(pair.renderIdentity, "paired render identity")}`
  )
    throw new TypeError("Paired compiler facts have a different render identity");

  const inputs = targets.map((target) =>
    sourceIndex(
      asData(asData(target.checked, "checked target").sources, "checked sources").inputs,
      root,
      "paired checker inputs",
    ),
  );
  const code = new Map<string, string>();
  const retainedNames = new Set<string>();

  for (const value of [...nativeModules, ...browserModules]) {
    const module = asData(value, "retained generated compiler module");
    // Browser lowering is separate from the paired server/resume lowering of the same input.
    const target =
      module.target === "resume" ? "resume" : module.target === "browser" ? "browser" : "server";
    const filename = filenameKey(root, string(module.filename, "retained compiler filename"));

    if (code.has(`${target}\0${filename}`))
      throw new TypeError("Retained generated compiler modules repeat a target and filename");

    code.set(`${target}\0${filename}`, text(module.code, "retained compiler code"));
    retainedNames.add(filename);
  }

  const seen = new Set<string>();

  for (const value of array(pair.modules, "paired compiler modules")) {
    const module = fields(value, "paired compiler module", [
      "filename",
      "sourceDigest",
      "semanticHash",
      "renderPlan",
      "server",
      "resume",
    ]);
    const filename = string(module.filename, "paired module filename");
    const key = filenameKey(root, filename);
    const sourceDigest = prefixedDigest(module.sourceDigest, "paired source digest");

    if (seen.has(key) || inputs.some((input) => input.get(key)?.digest !== sourceDigest))
      throw new TypeError(
        "Paired emission does not identify the exact same retained checking source",
      );

    seen.add(key);
    string(module.semanticHash, "paired semantic hash");

    for (const target of ["server", "resume"] as const) {
      const emissionFields = [
        "target",
        "renderIdentity",
        "runtimeModule",
        "version",
        "filename",
        "sourceDigest",
        "semanticHash",
        "codeDigest",
        "renderPlan",
        ...(target === "server" ? ["nativeGraphBridgeSpecifier"] : []),
      ];
      const emission = fields(module[target], "target compiler emission", emissionFields, [
        "resumeExports",
      ]);

      if (
        emission.version !== 1 ||
        emission.target !== target ||
        emission.renderIdentity !== pair.renderIdentity ||
        filenameKey(root, string(emission.filename, "emission filename")) !== key ||
        emission.sourceDigest !== sourceDigest ||
        emission.semanticHash !== module.semanticHash
      )
        throw new TypeError("Paired target emission crosses its source or render identity");

      if (emission.runtimeModule !== runtimeSpecifier)
        throw new TypeError(
          "Paired target emission differs from its captured compiler Runtime specifier",
        );

      if (target === "server" && emission.nativeGraphBridgeSpecifier !== nativeGraphBridgeSpecifier)
        throw new TypeError(
          "Paired server emission differs from its selected native Graph bridge specifier",
        );

      const codeDigest = prefixedDigest(emission.codeDigest, "emission code digest");

      assertSameData(emission.renderPlan, module.renderPlan, "paired render plan");
      const retained = code.get(`${target}\0${key}`);

      if (retained !== undefined && `sha256-${hash(retained)}` !== codeDigest)
        throw new TypeError("Retained generated compiler code disagrees with its paired emission");
    }
  }

  if ([...retainedNames].some((filename) => !seen.has(filename)))
    throw new TypeError("Paired emission omits a retained generated compiler module");
}

function bindNativeGraphBridgeAlias(
  server: NativeFinalServerClosureV2,
  stagedFiles: readonly NativeStagedFileV1[],
  generatedNativeArtifactMap: readonly GeneratedNativeArtifactV1[],
  buildIdentity: string,
  root: string,
): void {
  const specifier = `hesperia:native-graph-bridge:${buildIdentity}`;
  const bridges = stagedFiles.filter((item) => item.kind === "native-owner-bridge");

  if (bridges.length !== 1)
    throw new TypeError("Native output must retain one staged graph bridge");

  const bridge = bridges[0]!;
  const mapped = generatedNativeArtifactMap.filter(
    (item) => filenameKey(root, item.sourceFilename) === filenameKey(root, bridge.sourceFilename),
  );
  const checkedAliases = server.checked.nativeRequestGraph.invocation.forkGeneratedImports.filter(
    ([candidate]) => candidate === specifier,
  );
  const checkedResolverAliases = server.checked.resolverInvocations.flatMap((invocation) =>
    invocation.generatedImports.filter(([candidate]) => candidate === specifier),
  );
  const deliveredAliases = server.delivered.invocation.generatedImports.filter(
    ([candidate]) => candidate === specifier,
  );

  if (
    mapped.length !== 1 ||
    mapped[0]!.artifactPath !== bridge.artifactPath ||
    mapped[0]!.sha256 !== bridge.sha256 ||
    checkedResolverAliases.length === 0 ||
    checkedResolverAliases.some(
      ([, filename]) => filenameKey(root, filename) !== filenameKey(root, bridge.sourceFilename),
    ) ||
    checkedAliases.length !== 1 ||
    filenameKey(root, checkedAliases[0]![1]) !== filenameKey(root, bridge.sourceFilename) ||
    deliveredAliases.length !== 1 ||
    filenameKey(root, deliveredAliases[0]![1]) !== filenameKey(root, bridge.sourceFilename)
  )
    throw new TypeError(
      "Native Graph bridge aliases do not select the exact staged bridge artifact source",
    );
}

function assertStaticPlanClosureReferences(
  value: unknown,
  actualBindings: ClosedClosureBindingsV1,
  expectedBuildIdentity: string,
  index: number,
): void {
  const planReferences = fields(value, "static plan closure references " + index, [
    "version",
    "buildIdentity",
    "serverClosure",
    "resumeClosure",
  ]);
  const planServerReference = fields(
    planReferences.serverClosure,
    "static plan server closure reference " + index,
    ["version", "buildIdentity", "target", "evidenceRef"],
  );
  const planResumeReference = fields(
    planReferences.resumeClosure,
    "static plan resume closure reference " + index,
    ["version", "buildIdentity", "target", "evidenceRef"],
  );

  if (
    planReferences.version !== 1 ||
    planReferences.buildIdentity !== expectedBuildIdentity ||
    planServerReference.version !== 2 ||
    planServerReference.buildIdentity !== expectedBuildIdentity ||
    planServerReference.target !== "server" ||
    planServerReference.evidenceRef !== evidencePath ||
    planResumeReference.version !== 2 ||
    planResumeReference.buildIdentity !== expectedBuildIdentity ||
    planResumeReference.target !== "resume" ||
    planResumeReference.evidenceRef !== evidencePath ||
    actualBindings.serverClosure.version !== planServerReference.version ||
    actualBindings.serverClosure.buildIdentity !== planServerReference.buildIdentity ||
    actualBindings.serverClosure.target !== planServerReference.target ||
    actualBindings.serverClosure.evidenceRef !== planServerReference.evidenceRef ||
    actualBindings.resumeClosure.version !== planResumeReference.version ||
    actualBindings.resumeClosure.buildIdentity !== planResumeReference.buildIdentity ||
    actualBindings.resumeClosure.target !== planResumeReference.target ||
    actualBindings.resumeClosure.evidenceRef !== planResumeReference.evidenceRef
  )
    throw new TypeError(
      "Static plan closure references differ from the actual verified closure pair",
    );
}

function bindStaticRouteSelection(
  selection: Data,
  bootstrap: FilesystemStaticBootstrapPlanV1,
  policy: NativeTargetPolicyV1,
): void {
  const routePlans = array(selection.routePlans, "static selected route plans");

  if (routePlans.length !== 1)
    throw new TypeError(
      "The initial static journey requires its one captured static route selection",
    );

  const selected = routePlans[0];

  if (selected === undefined) throw new TypeError("The static singleton route selection is absent");

  bindStaticRoutePlanSelection(selection, selected, bootstrap.routePlan.routeId, policy, [
    bootstrap,
  ]);
}

function readStaticRouteHeaderCapture(value: unknown): NativeStaticRouteHeaderCaptureV1 {
  const capture = fields(value, "static route-header capture", [
    "version",
    "artifacts",
    "programs",
  ]);

  if (capture.version !== 1) throw new TypeError("Static route-header capture has another version");

  const artifacts = array(capture.artifacts, "static route-header artifacts").map((raw, index) => {
    const artifact = fields(raw, "static route-header artifact " + index, [
      "routeId",
      "sourceFilename",
      "moduleFilename",
      "projection",
    ]);

    return Object.freeze({
      routeId: string(artifact.routeId, "static route-header route identity"),
      sourceFilename: string(artifact.sourceFilename, "static route-header source filename"),
      moduleFilename: string(artifact.moduleFilename, "static route-header module filename"),
      projection: artifact.projection,
    });
  });
  const programs = array(capture.programs, "static route-header programs").map((raw, index) => {
    const program = fields(raw, "static route-header program " + index, [
      "routeId",
      "layerRouteIds",
    ]);

    return Object.freeze({
      routeId: string(program.routeId, "static route-header program route identity"),
      layerRouteIds: Object.freeze(
        array(program.layerRouteIds, "static route-header layer identities").map((routeId) =>
          string(routeId, "static route-header layer route identity"),
        ),
      ),
    });
  });

  return Object.freeze({
    version: 1,
    artifacts: Object.freeze(artifacts),
    programs: Object.freeze(programs),
  });
}

function readStaticLoadCapture(value: unknown): NativeStaticLoadCaptureV1 {
  const capture = fields(value, "static load capture", [
    "version",
    "mode",
    "artifacts",
    "programs",
    "checks",
  ]);

  if (capture.version !== 1 || capture.mode !== "static")
    throw new TypeError("Static load capture has another version or checking mode");

  const artifacts = array(capture.artifacts, "static load artifacts").map((raw, index) => {
    const artifact = fields(raw, "static load artifact " + index, [
      "routeId",
      "sourceFilename",
      "sourceDigest",
      "moduleFilename",
    ]);

    return Object.freeze({
      routeId: string(artifact.routeId, "static load route identity"),
      sourceFilename: string(artifact.sourceFilename, "static load source filename"),
      sourceDigest: prefixedDigest(artifact.sourceDigest, "static load source digest"),
      moduleFilename: string(artifact.moduleFilename, "static load module filename"),
    });
  });
  const programs = array(capture.programs, "static load programs").map((raw, index) => {
    const program = fields(raw, "static load program " + index, [
      "routeId",
      "actionRouteIds",
      "literalTags",
      "literalTagLayers",
    ]);

    return Object.freeze({
      routeId: string(program.routeId, "static load program route identity"),
      actionRouteIds: Object.freeze(
        array(program.actionRouteIds, "static load program actions").map((routeId) =>
          string(routeId, "static load action route identity"),
        ),
      ),
      literalTags: Object.freeze(
        array(program.literalTags, "static literal tags").map((tag) =>
          string(tag, "static literal tag"),
        ),
      ),
      literalTagLayers: Object.freeze(
        array(program.literalTagLayers, "static literal tag layers").map((rawLayer, layerIndex) => {
          const layer = fields(rawLayer, "static literal tag layer " + layerIndex, [
            "routeId",
            "sourceFilename",
            "sourceDigest",
            "projection",
          ]);
          const projection = asData(layer.projection, "static literal tag projection");

          if (
            projection.version !== 1 ||
            (projection.kind !== "none" && projection.kind !== "literal")
          )
            throw new TypeError("Static literal tag projection is unproved");

          let checkedProjection: NativeStaticLoadCaptureV1["programs"][number]["literalTagLayers"][number]["projection"];

          if (projection.kind === "none") {
            fields(projection, "empty static tag projection", ["version", "kind"]);
            checkedProjection = Object.freeze({ version: 1, kind: "none" });
          } else {
            fields(projection, "static tag projection", ["version", "kind", "tags"]);
            checkedProjection = Object.freeze({
              version: 1,
              kind: "literal",
              tags: Object.freeze(
                array(projection.tags, "static tag projection values").map((tag) =>
                  string(tag, "static tag projection value"),
                ),
              ),
            });
          }

          return Object.freeze({
            routeId: string(layer.routeId, "static tag layer route identity"),
            sourceFilename: string(layer.sourceFilename, "static tag layer source filename"),
            sourceDigest: prefixedDigest(layer.sourceDigest, "static tag layer source digest"),
            projection: checkedProjection,
          });
        }),
      ),
    });
  });
  const checks = array(capture.checks, "static load checks").map((raw, index) => {
    const check = fields(raw, "static load check " + index, [
      "routeId",
      "sourceFilename",
      "sourceDigest",
      "mode",
      "kind",
    ]);

    if (check.mode !== "static" || (check.kind !== "callable" && check.kind !== "absent"))
      throw new TypeError("Static load checker outcome has another mode or kind");

    return Object.freeze({
      routeId: string(check.routeId, "static load check route identity"),
      sourceFilename: string(check.sourceFilename, "static load check source filename"),
      sourceDigest: prefixedDigest(check.sourceDigest, "static load check source digest"),
      mode: "static" as const,
      kind: check.kind,
    });
  });

  return Object.freeze({
    version: 1,
    mode: "static",
    artifacts: Object.freeze(artifacts),
    programs: Object.freeze(programs),
    checks: Object.freeze(checks),
  });
}

function bindStaticRouteHeaderCapture(
  capture: NativeStaticRouteHeaderCaptureV1,
  manifestValue: unknown,
  staticRouteIds: readonly string[],
  serverRoot: string,
  checkedSources: ReadonlyMap<string, SourceData>,
  deliveredSources: ReadonlyMap<string, SourceData>,
  compilerModules: readonly unknown[],
): void {
  const manifest = asData(manifestValue, "static route-header manifest");
  const root = asData(manifest.root, "static route-header root node");
  const nodes = new Map<string, Data>();
  const ancestries = new Map<string, readonly string[]>();
  const visit = (value: unknown, ancestors: readonly string[]): void => {
    const node = asData(value, "static route-header manifest node");
    const routeId = string(node.id, "static route-header manifest route identity");

    if (nodes.has(routeId))
      throw new TypeError("Static route-header manifest repeats a route identity");

    const ancestry = Object.freeze([...ancestors, routeId]);

    nodes.set(routeId, node);
    ancestries.set(routeId, ancestry);

    for (const child of array(node.children, "static route-header manifest children"))
      visit(child, ancestry);
  };

  visit(root, []);

  for (const raw of array(manifest.routes, "static route-header manifest routes")) {
    const route = asData(raw, "static route-header manifest route");
    const node = nodes.get(string(route.id, "static route-header route id"));

    if (!node) throw new TypeError("Static route-header manifest route is absent from its tree");
    assertSameData(node, route, "static route-header tree and route list");
  }

  const artifactIds = new Set<string>();
  const artifactPaths = new Set<string>();

  for (const artifact of capture.artifacts) {
    if (artifactIds.has(artifact.routeId))
      throw new TypeError("Static route-header artifacts repeat a route identity");

    artifactIds.add(artifact.routeId);
    const node = nodes.get(artifact.routeId);

    if (!node) throw new TypeError("Static route-header artifact names no actual manifest route");
    const files = asData(node.files, "static route-header manifest files");

    if (files.route !== artifact.sourceFilename)
      throw new TypeError("Static route-header artifact differs from its actual route source");

    const expectedModuleFilename = win32.join(
      serverRoot,
      ".hesperia",
      "generated",
      "route-request-artifacts",
      createHash("sha256").update(artifact.routeId).digest("hex") + ".ts",
    );
    const moduleKey = filenameKey(serverRoot, artifact.moduleFilename);

    if (
      moduleKey !== filenameKey(serverRoot, expectedModuleFilename) ||
      artifactPaths.has(moduleKey)
    )
      throw new TypeError("Static route-header artifact has another generated module path");

    artifactPaths.add(moduleKey);

    const sourceKey = filenameKey(serverRoot, artifact.moduleFilename);
    const checked = checkedSources.get(sourceKey);
    const delivered = deliveredSources.get(sourceKey);
    const routeSourceKey = filenameKey(serverRoot, artifact.sourceFilename);
    const checkedRouteSource = checkedSources.get(routeSourceKey);
    const deliveredRouteSource = deliveredSources.get(routeSourceKey);
    const compiled = compilerModules
      .map((raw) => asData(raw, "static route-header compiler module"))
      .filter(
        (module) =>
          filenameKey(
            serverRoot,
            string(module.filename, "static route-header compiler filename"),
          ) === sourceKey,
      );

    if (
      !checked ||
      !delivered ||
      !checkedRouteSource ||
      !deliveredRouteSource ||
      checked.filename !== artifact.moduleFilename ||
      delivered.filename !== artifact.moduleFilename ||
      checkedRouteSource.filename !== artifact.sourceFilename ||
      deliveredRouteSource.filename !== artifact.sourceFilename ||
      checked.source !== delivered.source ||
      checked.digest !== delivered.digest ||
      checkedRouteSource.source !== deliveredRouteSource.source ||
      checkedRouteSource.digest !== deliveredRouteSource.digest ||
      compiled.length !== 1
    )
      throw new TypeError(
        "Static route-header artifact is absent from the exact checked, delivered, and compiled source graph",
      );

    const projection = asData(artifact.projection, "static route-header projection");
    const declaration = asData(
      projection.declaration,
      "static route-header projection declaration",
    );
    const span = asData(declaration.span, "static route-header declaration span");

    if (
      typeof span.start !== "number" ||
      typeof span.end !== "number" ||
      !Number.isSafeInteger(span.start) ||
      !Number.isSafeInteger(span.end) ||
      span.start < 0 ||
      span.end < span.start ||
      span.end > checkedRouteSource.source.length
    )
      throw new TypeError(
        "Static route-header declaration span is outside its actual route source",
      );

    assertNativeStaticRouteHeaderArtifact(artifact.moduleFilename, checked.source, artifact);
  }

  if (
    capture.programs.length !== staticRouteIds.length ||
    new Set(staticRouteIds).size !== staticRouteIds.length
  )
    throw new TypeError("Static route-header programs differ from the selected page roster");

  const usedArtifacts = new Set<string>();

  for (let index = 0; index < staticRouteIds.length; index += 1) {
    const routeId = staticRouteIds[index];
    const program = capture.programs[index];
    const ancestry = routeId === undefined ? undefined : ancestries.get(routeId);

    if (!routeId || !program || program.routeId !== routeId || !ancestry)
      throw new TypeError("Static route-header program differs from an actual selected page");

    const expectedLayers = ancestry.filter((layerRouteId) => artifactIds.has(layerRouteId));

    if (
      program.layerRouteIds.length !== expectedLayers.length ||
      program.layerRouteIds.some(
        (layerRouteId, layerIndex) => layerRouteId !== expectedLayers[layerIndex],
      )
    )
      throw new TypeError(
        "Static route-header layers differ from the actual root-to-page manifest ancestry",
      );

    for (const layerRouteId of program.layerRouteIds) usedArtifacts.add(layerRouteId);
  }

  if (
    usedArtifacts.size !== artifactIds.size ||
    [...artifactIds].some((routeId) => !usedArtifacts.has(routeId))
  )
    throw new TypeError("Static route-header artifacts differ from the selected page layers");
}

function bindStaticLoadCapture(
  capture: NativeStaticLoadCaptureV1,
  manifestValue: unknown,
  staticRouteIds: readonly string[],
  bootstraps: readonly FilesystemStaticBootstrapPlanV1[],
  serverRoot: string,
  checkedSources: ReadonlyMap<string, SourceData>,
  deliveredSources: ReadonlyMap<string, SourceData>,
  compilerModules: readonly unknown[],
): void {
  const manifest = asData(manifestValue, "static load manifest");
  const nodes = new Map<string, Data>();
  const ancestries = new Map<string, readonly string[]>();
  const visit = (value: unknown, parents: readonly string[]): void => {
    const node = asData(value, "static load manifest node");
    const routeId = string(node.id, "static load manifest route identity");

    if (nodes.has(routeId)) throw new TypeError("Static load manifest repeats a route identity");
    const ancestry = Object.freeze([...parents, routeId]);

    nodes.set(routeId, node);
    ancestries.set(routeId, ancestry);

    for (const child of array(node.children, "static load manifest children"))
      visit(child, ancestry);
  };

  visit(manifest.root, []);

  const manifestRoutes = array(manifest.routes, "static load manifest routes");
  const manifestRouteIds = new Set<string>();

  for (const raw of manifestRoutes) {
    const route = asData(raw, "static load manifest route");
    const routeId = string(route.id, "static load manifest route ID");
    const node = nodes.get(routeId);

    if (!node || manifestRouteIds.has(routeId))
      throw new TypeError("Static load route table differs from its actual tree");

    manifestRouteIds.add(routeId);
    assertSameData(node, route, "static load route tree and route table");
  }

  if (
    capture.programs.length !== staticRouteIds.length ||
    new Set(staticRouteIds).size !== staticRouteIds.length
  )
    throw new TypeError("Static load programs differ from the selected page population");

  const programsByRoute = new Map<string, NativeStaticLoadCaptureV1["programs"][number]>();

  for (let index = 0; index < capture.programs.length; index += 1) {
    const program = capture.programs[index];
    const routeId = staticRouteIds[index];

    if (
      !program ||
      routeId === undefined ||
      program.routeId !== routeId ||
      programsByRoute.has(routeId)
    )
      throw new TypeError("Static load programs differ from the selected page roster order");

    programsByRoute.set(routeId, program);
  }

  const checksByRoute = new Map<string, NativeStaticLoadCaptureV1["checks"][number]>();

  for (const check of capture.checks) {
    const node = nodes.get(check.routeId);

    if (
      check.mode !== "static" ||
      (check.kind !== "callable" && check.kind !== "absent") ||
      node?.files === undefined ||
      asData(node.files, "static load checked route files").route !== check.sourceFilename ||
      checksByRoute.has(check.routeId)
    )
      throw new TypeError("Static load checking result differs from its selected route source");

    checksByRoute.set(check.routeId, check);

    const key = filenameKey(serverRoot, check.sourceFilename);
    const checked = checkedSources.get(key);
    const delivered = deliveredSources.get(key);

    if (
      !checked ||
      !delivered ||
      checked.filename !== check.sourceFilename ||
      delivered.filename !== check.sourceFilename ||
      checked.digest !== check.sourceDigest ||
      delivered.digest !== check.sourceDigest ||
      checked.source !== delivered.source
    )
      throw new TypeError(
        "Static loader check is absent from the exact checked and delivered route source",
      );
  }

  const expectedCheckIds = new Set<string>();

  for (const routeId of staticRouteIds) {
    const ancestry = ancestries.get(routeId);
    const selectedNode = nodes.get(routeId);

    if (!ancestry || !manifestRouteIds.has(routeId) || !selectedNode)
      throw new TypeError("Static load program names no actual selected page");

    if (asData(selectedNode.files, "static load selected page files").page === undefined)
      throw new TypeError("Static load program route is not a manifest page");

    for (const ancestorId of ancestry) {
      const node = nodes.get(ancestorId);
      const files =
        node === undefined ? undefined : asData(node.files, "static load ancestry files");

      if (files?.route !== undefined) expectedCheckIds.add(ancestorId);
    }
  }

  if (
    checksByRoute.size !== expectedCheckIds.size ||
    [...expectedCheckIds].some((routeId) => !checksByRoute.has(routeId))
  )
    throw new TypeError("Static load checks do not cover the actual selected route ancestry");

  const expectedArtifactIds = new Set<string>();

  for (const routeId of expectedCheckIds) {
    if (checksByRoute.get(routeId)?.kind === "callable") expectedArtifactIds.add(routeId);
  }

  const artifactsByRoute = new Map<string, NativeStaticLoadCaptureV1["artifacts"][number]>();
  const artifactPaths = new Set<string>();

  for (const artifact of capture.artifacts) {
    const check = checksByRoute.get(artifact.routeId);
    const node = nodes.get(artifact.routeId);
    const files =
      node === undefined ? undefined : asData(node.files, "static load artifact route files");

    if (
      !check ||
      check.kind !== "callable" ||
      check.sourceFilename !== artifact.sourceFilename ||
      check.sourceDigest !== artifact.sourceDigest ||
      files?.route !== artifact.sourceFilename ||
      artifactsByRoute.has(artifact.routeId)
    )
      throw new TypeError("Static load artifact differs from its actual callable STATIC check");

    const expectedFilename = win32.join(
      serverRoot,
      ".hesperia",
      "generated",
      "static-route-artifacts",
      "static-load-" + createHash("sha256").update(artifact.routeId).digest("hex") + ".ts",
    );
    const moduleKey = filenameKey(serverRoot, artifact.moduleFilename);

    if (moduleKey !== filenameKey(serverRoot, expectedFilename) || artifactPaths.has(moduleKey))
      throw new TypeError("Static load artifact has another generated module identity");

    artifactPaths.add(moduleKey);
    artifactsByRoute.set(artifact.routeId, artifact);

    const checked = checkedSources.get(moduleKey);
    const delivered = deliveredSources.get(moduleKey);
    const compiled = compilerModules
      .map((raw) => asData(raw, "static load compiler module"))
      .filter(
        (module) =>
          filenameKey(serverRoot, string(module.filename, "static load compiler filename")) ===
          moduleKey,
      );

    if (
      !checked ||
      !delivered ||
      checked.filename !== artifact.moduleFilename ||
      delivered.filename !== artifact.moduleFilename ||
      checked.source !== delivered.source ||
      checked.digest !== delivered.digest ||
      compiled.length !== 1
    )
      throw new TypeError(
        "Static load artifact is absent from the exact checked, delivered, and compiled source graph",
      );

    assertNativeStaticLoadArtifact(artifact.moduleFilename, checked.source, artifact);
  }

  if (
    artifactsByRoute.size !== expectedArtifactIds.size ||
    [...expectedArtifactIds].some((routeId) => !artifactsByRoute.has(routeId))
  )
    throw new TypeError("Static load artifacts differ from actual callable STATIC checks");

  for (const routeId of staticRouteIds) {
    const program = programsByRoute.get(routeId);
    const ancestry = ancestries.get(routeId);

    if (!program || !ancestry) throw new TypeError("Static load page ancestry is absent");
    const expectedTagLayers = ancestry.filter((ancestorId) => {
      const node = nodes.get(ancestorId);

      return (
        node !== undefined && asData(node.files, "static tag ancestry files").route !== undefined
      );
    });

    if (
      program.literalTagLayers.length !== expectedTagLayers.length ||
      program.literalTagLayers.some((layer, index) => layer.routeId !== expectedTagLayers[index])
    )
      throw new TypeError("Static tag layers differ from the actual matched route ancestry");

    const actualTags = new Set<string>();

    for (const layer of program.literalTagLayers) {
      const check = checksByRoute.get(layer.routeId);

      if (
        !check ||
        check.sourceFilename !== layer.sourceFilename ||
        check.sourceDigest !== layer.sourceDigest
      )
        throw new TypeError("Static tag layer differs from its actual checked route source");

      const key = filenameKey(serverRoot, layer.sourceFilename);
      const checked = checkedSources.get(key);
      const delivered = deliveredSources.get(key);

      if (
        !checked ||
        !delivered ||
        checked.filename !== layer.sourceFilename ||
        delivered.filename !== layer.sourceFilename ||
        checked.digest !== layer.sourceDigest ||
        delivered.digest !== layer.sourceDigest ||
        checked.source !== delivered.source
      )
        throw new TypeError("Static tag source is absent from checked and delivered source");

      assertNativeStaticTagProjection(layer.sourceFilename, checked.source, layer.projection);

      if (layer.projection.kind === "literal")
        for (const tag of layer.projection.tags) actualTags.add(tag);
    }

    assertSameData(program.literalTags, [...actualTags], "static tags and matched route source");
    const expectedActions = ancestry.filter((actionRouteId) =>
      expectedArtifactIds.has(actionRouteId),
    );

    if (
      program.actionRouteIds.length !== expectedActions.length ||
      program.actionRouteIds.some(
        (actionRouteId, index) => actionRouteId !== expectedActions[index],
      )
    )
      throw new TypeError(
        "Static load program differs from its actual checked root-to-page actions",
      );
  }

  for (const bootstrap of bootstraps) {
    const program = programsByRoute.get(bootstrap.routePlan.routeId);

    if (!program) throw new TypeError("Static bootstrap has no actual checked page program");
    assertSameData(
      bootstrap.staticLoadRouteIds,
      program.actionRouteIds,
      "static bootstrap and checked static loader action IDs",
    );
  }
}

function bindStaticBuildRouteSelection(
  selection: Data,
  population: FilesystemStaticBuildPopulationV1,
  policy: NativeTargetPolicyV1,
): void {
  const routePlans = array(selection.routePlans, "static selected route plans");

  if (routePlans.length !== population.routes.length)
    throw new TypeError("Static route selection does not cover the exact finite route roster");

  const plansByRoute = new Map<string, FilesystemStaticBootstrapPlanV1[]>();

  for (const plan of population.plans) {
    const routeId = plan.routePlan.routeId;
    const plans = plansByRoute.get(routeId) ?? [];

    plans.push(plan);
    plansByRoute.set(routeId, plans);
  }

  for (let index = 0; index < population.routes.length; index += 1) {
    const route = population.routes[index];
    const selected = routePlans[index];

    if (route === undefined || selected === undefined)
      throw new TypeError("Static route selection contains an absent roster row");

    const routeBootstraps = plansByRoute.get(route.routeId) ?? [];

    if (routeBootstraps.length !== route.rowCount)
      throw new TypeError("Static route selection count differs from actual route plans");

    bindStaticRoutePlanSelection(selection, selected, route.routeId, policy, routeBootstraps);
  }
}

function bindStaticRoutePlanSelection(
  selection: Data,
  selectedValue: unknown,
  expectedRouteId: string,
  policy: NativeTargetPolicyV1,
  bootstraps: readonly FilesystemStaticBootstrapPlanV1[],
): void {
  const selected = fields(selectedValue, "static selected route plan", [
    "routeId",
    "projection",
    "resolution",
  ]);
  const routeId = string(selected.routeId, "static selected route identity");
  const projection = fields(selected.projection, "static selected route projection", [
    "producer",
    "activation",
    "delivery",
    "hydrationMismatch",
  ]);
  const resolution = fields(selected.resolution, "static route-plan resolution", [
    "kind",
    "input",
    "plan",
  ]);

  if (routeId !== expectedRouteId || resolution.kind !== "admissible-plan")
    throw new TypeError("Static bootstrap does not identify the selected admissible route");

  if (
    projection.producer !== "ssg" ||
    projection.delivery !== "complete" ||
    !(
      (projection.activation === "none" && projection.hydrationMismatch === "client-remount") ||
      (projection.activation === "hydrate" && projection.hydrationMismatch === "fatal")
    )
  )
    throw new TypeError("Every finite static route requires the exact complete SSG projection");

  for (const bootstrap of bootstraps) {
    assertSameData(
      projection,
      bootstrap.projection,
      "static selected route projection and bootstrap",
    );
    assertSameData(
      projection,
      bootstrap.compositionPlan.projection,
      "static selected route projection and composition plan",
    );
  }

  const plan = fields(resolution.plan, "static admissible route plan", [
    "producer",
    "activation",
    "delivery",
    "hydrationMismatch",
  ]);

  assertSameData(plan, projection, "static route selection and resolved producer plan");

  const input = fields(
    resolution.input,
    "static route-plan input",
    ["constraints", "capabilities"],
    ["progressivePolicy"],
  );

  if (Object.hasOwn(input, "progressivePolicy"))
    assertSameData(
      input.progressivePolicy,
      policy.progressivePolicy,
      "static route and target progressive policy",
    );

  const constraints = fields(input.constraints, "static route constraints", [
    "clientRender",
    "ssr",
    "stream",
    "ssg",
    "hydration",
  ]);

  for (const field of ["clientRender", "ssr", "stream", "ssg", "hydration"]) {
    const constraint = fields(constraints[field], "static " + field + " constraint", [
      "value",
      "facts",
    ]);

    if (
      !["required", "optional", "forbidden", "missing", "conflict"].includes(
        String(constraint.value),
      )
    )
      throw new TypeError("Static route selection has an invalid effective constraint");

    for (const raw of array(constraint.facts, "static " + field + " constraint facts")) {
      const fact = fields(raw, "static route constraint fact", ["layer", "value", "source"]);

      if (
        typeof fact.layer !== "number" ||
        !Number.isSafeInteger(fact.layer) ||
        fact.layer < 0 ||
        !["required", "optional", "forbidden"].includes(String(fact.value))
      )
        throw new TypeError("Static route selection has an invalid sourced constraint fact");

      string(fact.source, "static route constraint source");
    }
  }

  const capabilities = fields(input.capabilities, "static route capabilities", [
    "version",
    "identity",
    "provenance",
    "clientRender",
    "supportedPlans",
  ]);

  if (capabilities.version !== 1 || typeof capabilities.clientRender !== "boolean")
    throw new TypeError("Static route selection has an invalid capability descriptor");

  string(capabilities.identity, "static route capability identity");
  string(capabilities.provenance, "static route capability provenance");

  const supportedPlans = array(capabilities.supportedPlans, "static supported route plans").map(
    (raw) =>
      fields(raw, "static supported route plan", [
        "producer",
        "activation",
        "delivery",
        "hydrationMismatch",
      ]),
  );

  if (!supportedPlans.some((candidate) => sameData(candidate, projection)))
    throw new TypeError("Static resolved plan is absent from its actual capability descriptor");

  const manifest = asData(selection.routeManifest, "static selected route manifest");
  const manifestRoutes = array(manifest.routes, "static manifest routes");
  const matchingRoutes = manifestRoutes.filter((raw) => {
    if (!raw || typeof raw !== "object") return false;

    const route = asData(raw, "static manifest route");

    return route.id === routeId;
  });

  if (matchingRoutes.length !== 1)
    throw new TypeError("Static selected route does not match one actual manifest leaf");
}

async function bindStaticAuthoredPublic(value: unknown, selectedValue: unknown): Promise<void> {
  const authored = fields(value, "static authored public capture", ["files", "records"]);
  const files = authored.files;

  if (!(files instanceof Map) || Object.getPrototypeOf(files) !== Map.prototype)
    throw new TypeError("Static authored public files must be the actual captured map");

  const records = array(authored.records, "static authored public records").map((raw, index) => {
    const row = fields(raw, "static authored public record " + index, [
      "relativePath",
      "urlPath",
      "sha256",
      "contentType",
    ]);
    const relativePath = string(row.relativePath, "static public relative path");
    const urlPath = string(row.urlPath, "static public URL path");
    const sha256 = bareDigest(row.sha256, "static public file digest");
    const contentType = string(row.contentType, "static public content type");

    if (
      relativePath.startsWith("/") ||
      relativePath.includes("\\") ||
      relativePath.includes("\0") ||
      relativePath.split("/").some((segment) => !segment || segment === "." || segment === "..") ||
      posix.normalize(relativePath) !== relativePath
    )
      throw new TypeError("Static authored public source path is not canonical");

    assertCanonicalStaticPublicPath(urlPath);
    return Object.freeze({ relativePath, urlPath, sha256, contentType });
  });
  const recordsByPath = new Map(records.map((record) => [record.urlPath, record]));

  if (recordsByPath.size !== records.length || files.size !== records.length)
    throw new TypeError(
      "Static authored public records and byte map must have the same exact paths",
    );

  for (const [urlPath, blob] of files) {
    const record = recordsByPath.get(urlPath);

    if (
      !record ||
      !(blob instanceof Blob) ||
      hash(new Uint8Array(await blob.arrayBuffer())) !== record.sha256
    )
      throw new TypeError(
        "Static authored public bytes differ from their selected record: " + urlPath,
      );
  }

  assertSameData(records, selectedValue, "static authored public inventory and input selection");
}

function assertCanonicalStaticPublicPath(value: string): void {
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("?") ||
    value.includes("#") ||
    value.includes("\\") ||
    value.includes("\0")
  )
    throw new TypeError("Static authored public URL must be an absolute canonical path");

  const segments = value.slice(1).split("/");

  if (segments.some((segment) => !segment || segment === "." || segment === ".."))
    throw new TypeError("Static authored public URL contains a noncanonical segment");
}

async function bindStaticManagedAssets(value: unknown, stagedValue: unknown): Promise<void> {
  const managed = fields(value, "static managed capture", ["files", "assets"]);
  const files = managed.files;

  if (!(files instanceof Map) || Object.getPrototypeOf(files) !== Map.prototype)
    throw new TypeError("Static managed files must be the actual captured map");

  const assets = array(managed.assets, "static managed asset records").map((raw, index) => {
    const row = fields(raw, "static managed asset " + index, ["path", "sha256", "contentType"]);
    const path = string(row.path, "static managed asset path");
    const sha256 = bareDigest(row.sha256, "static managed asset digest");
    const contentType = string(row.contentType, "static managed asset content type");

    assertStaticManagedAssetPath(path);

    return Object.freeze({ path, sha256, contentType });
  });
  const assetsByPath = new Map(assets.map((asset) => [asset.path, asset]));

  if (assetsByPath.size !== assets.length || files.size !== assets.length)
    throw new TypeError("Static managed asset records and byte map must have the same exact paths");

  for (const [path, blob] of files) {
    const asset = assetsByPath.get(path);

    if (
      !asset ||
      !(blob instanceof Blob) ||
      hash(new Uint8Array(await blob.arrayBuffer())) !== asset.sha256
    )
      throw new TypeError("Static managed asset differs from its actual bytes: " + path);
  }

  const staged = array(stagedValue, "static staged stylesheet rows").map((raw, index) => {
    const row = fields(raw, "static staged stylesheet " + index, [
      "kind",
      "artifactPath",
      "sha256",
    ]);

    if (row.kind !== "stylesheet")
      throw new TypeError("Static managed output only admits captured stylesheet staging");

    return Object.freeze({
      path: string(row.artifactPath, "static staged stylesheet path"),
      sha256: bareDigest(row.sha256, "static staged stylesheet digest"),
    });
  });
  const stagedByPath = new Map(staged.map((item) => [item.path, item.sha256]));

  if (
    stagedByPath.size !== staged.length ||
    staged.length !== assets.length ||
    assets.some((asset) => stagedByPath.get(asset.path) !== asset.sha256)
  )
    throw new TypeError(
      "Static managed asset bytes must be exactly the captured staged stylesheet outputs",
    );

  assertSameData(assets, managed.assets, "static managed asset records");
}

function assertStaticManagedAssetPath(value: string): void {
  if (
    !value.startsWith("/assets/") ||
    value.includes("\\") ||
    value.includes("\0") ||
    value
      .slice(1)
      .split("/")
      .some((segment) => !segment || segment === "." || segment === "..")
  )
    throw new TypeError("Static managed asset path must be a canonical captured /assets path");
}

async function bindMarkupResources(
  value: unknown,
  targets: readonly Data[],
  capture: {
    readonly files: ReadonlyMap<string, Blob>;
    readonly assets: readonly HostingAssetRecord[];
  },
  root: string,
): Promise<void> {
  const resources = fields(value, "markup resources", ["digest", "records", "digestPreimage"]);

  const digest = prefixedDigest(resources.digest, "markup resource digest");
  const preimage = text(resources.digestPreimage, "markup resource digest preimage");
  const originalRecords: unknown = JSON.parse(preimage);

  if (JSON.stringify(originalRecords) !== preimage || `sha256-${hash(preimage)}` !== digest)
    throw new TypeError("Markup resource digest does not match its exact original JSON preimage");

  const normalizedRecords = array(originalRecords, "original markup resource records").map(
    (value) => {
      const record = fields(value, "original markup resource", [
        "specifier",
        "sourceFilename",
        "sourceDigest",
        "metafileInput",
        "moduleFilename",
        "moduleSourceDigest",
        "url",
        "assetPath",
        "assetSha256",
      ]);

      return {
        ...record,
        sourceFilename: recordFilename(
          root,
          string(record.sourceFilename, "original markup source filename"),
        ),
        moduleFilename: recordFilename(
          root,
          string(record.moduleFilename, "original markup module filename"),
        ),
      };
    },
  );

  assertSameData(
    resources.records,
    normalizedRecords,
    "original and published markup resource records",
  );
  const checking = sourceIndex(
    asData(asData(targets[0]!.checked, "checked target").sources, "checked sources").inputs,
    root,
    "markup checking sources",
  );
  const assets = new Map(capture.assets.map((item) => [item.path, item]));
  const seen = new Set<string>();

  for (const value of array(resources.records, "markup resource records")) {
    const record = fields(value, "markup resource", [
      "specifier",
      "sourceFilename",
      "sourceDigest",
      "metafileInput",
      "moduleFilename",
      "moduleSourceDigest",
      "url",
      "assetPath",
      "assetSha256",
    ]);
    const specifier = string(record.specifier, "markup resource specifier");
    const moduleFilename = string(record.moduleFilename, "markup module filename");
    const url = string(record.url, "markup resource URL");
    const path = string(record.assetPath, "markup asset path");
    const sha256 = bareDigest(record.assetSha256, "markup asset digest");
    const generated = `export default ${JSON.stringify(url)};\n`;
    const input = checking.get(filenameKey(root, moduleFilename));
    const blob = capture.files.get(path);

    if (
      seen.has(specifier) ||
      !blob ||
      !path.startsWith("/assets/") ||
      assets.get(path)?.sha256 !== sha256 ||
      hash(new Uint8Array(await blob.arrayBuffer())) !== sha256 ||
      record.moduleSourceDigest !== digestJson(generated) ||
      input?.source !== generated
    )
      throw new TypeError(
        "A markup resource does not match its retained generated module and actual asset",
      );

    prefixedDigest(record.sourceDigest, "markup captured source digest");
    string(record.sourceFilename, "markup original source filename");
    string(record.metafileInput, "markup original metafile input");
    seen.add(specifier);
  }
}

function sourceIndex(input: unknown, root: string, label: string): ReadonlyMap<string, SourceData> {
  const result = new Map<string, SourceData>();

  for (const value of array(input, label)) {
    const row = asData(value, label);
    const filename = string(row.filename, `${label} filename`);
    const source = text(row.source, `${label} source`);
    const digest = prefixedDigest(row.digest, `${label} digest`);
    const key = filenameKey(root, filename);

    if (result.has(key) || digest !== `sha256-${hash(source)}`)
      throw new TypeError(`${label} contains conflicting or corrupt source bytes`);

    result.set(key, { filename, source, digest });
  }

  return result;
}

function filenameKey(root: string, value: string): string {
  if (!value || value.includes("\0"))
    throw new TypeError("A source correlation path must be nonempty");

  const flavor =
    windowsPath(value) || (windowsPath(root) && !value.startsWith("/")) ? win32 : posix;
  const absolute = flavor.isAbsolute(value) ? flavor.normalize(value) : flavor.resolve(root, value);
  const normalized = absolute.replaceAll("\\", "/");

  return flavor === win32 ? normalized.toLowerCase() : normalized;
}

function recordFilename(root: string, value: string): string {
  const flavor = windowsPath(root) ? win32 : posix;

  if (!flavor.isAbsolute(value) || value.includes("\0"))
    throw new TypeError("An original markup filename must be an absolute correlation label");

  const displacement = flavor.relative(root, value).replaceAll("\\", "/");

  return displacement.startsWith("../") || displacement === ".." || flavor.isAbsolute(displacement)
    ? value.replaceAll("\\", "/")
    : displacement;
}

function windowsPath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith("\\\\") || value.startsWith("//");
}

function fields(
  value: unknown,
  label: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Data {
  const record = asData(value, label);
  const keys = Reflect.ownKeys(record);

  if (
    required.some((key) => !Object.hasOwn(record, key)) ||
    keys.some(
      (key) => typeof key !== "string" || (!required.includes(key) && !optional.includes(key)),
    )
  )
    throw new TypeError(`${label} has missing or unexpected fields`);

  return record;
}

function asData(value: unknown, label: string): Data {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  )
    throw new TypeError(`${label} must be a plain data object`);

  const descriptors = Object.getOwnPropertyDescriptors(value);

  if (
    Reflect.ownKeys(descriptors).some(
      (key) => typeof key !== "string" || !("value" in descriptors[key]!),
    )
  )
    throw new TypeError(`${label} must contain only own string data fields`);

  return value as Data;
}

function array(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);

  return value;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string") throw new TypeError(`${label} must be a string`);

  return value;
}

function string(value: unknown, label: string): string {
  const result = text(value, label);

  if (!result) throw new TypeError(`${label} must be nonempty`);

  return result;
}

function prefixedDigest(value: unknown, label: string): string {
  const digest = string(value, label);

  if (!digestPattern.test(digest))
    throw new TypeError(`${label} must be a complete prefixed SHA-256 digest`);

  return digest;
}

function bareDigest(value: unknown, label: string): string {
  const digest = string(value, label);

  if (!hexPattern.test(digest))
    throw new TypeError(`${label} must be a complete SHA-256 byte digest`);

  return digest;
}

function assertSameData(left: unknown, right: unknown, label: string): void {
  if (!sameData(left, right)) throw new TypeError(`${label} does not match`);
}

function sameData(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;

  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameData(item, right[index]))
    );

  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;

  const a = Object.keys(left);
  const b = Object.keys(right);

  return (
    a.length === b.length &&
    a.every(
      (key) => Object.hasOwn(right, key) && sameData((left as Data)[key], (right as Data)[key]),
    )
  );
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.byteLength === right.byteLength && left.every((value, index) => value === right[index])
  );
}

function hash(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function digestJson(value: unknown): string {
  return `sha256-${hash(JSON.stringify(value))}`;
}

function bindNativeSourceEmissionPair(
  value: unknown,
  emission: NativeSourceEmissionV1,
  root: string,
  role: "worker-request" | "static-provider-input",
): void {
  const pair = asData(value, "native source-emission original pair");
  const modules = new Map<
    string,
    { readonly sourceDigest: string; readonly server: Data; readonly renderPlan: Data }
  >();

  for (const raw of array(pair.modules, "native source-emission paired modules")) {
    const module = asData(raw, "native source-emission paired module");
    const key = filenameKey(
      root,
      string(module.filename, "native source-emission paired filename"),
    );

    if (modules.has(key))
      throw new TypeError("Native source-emission pair repeats a canonical module");

    modules.set(key, {
      sourceDigest: prefixedDigest(
        module.sourceDigest,
        "native source-emission paired source digest",
      ),
      server: asData(module.server, "native source-emission SERVER original"),
      renderPlan: asData(module.renderPlan, "native source-emission original render plan"),
    });
  }

  for (const original of emission.originals.filter((item) =>
    role === "static-provider-input"
      ? item.namespace.startsWith("hesperia-native-static-")
      : !item.namespace.startsWith("hesperia-native-static-"),
  )) {
    const paired = modules.get(filenameKey(root, original.filename));

    if (!paired) {
      if (original.origin !== "captured")
        throw new TypeError("Native compiler original has no actual final paired module");

      continue;
    }

    if (
      original.origin !== "compiler" ||
      original.sourceDigest !== paired.sourceDigest ||
      "sha256-" + hash(original.code) !== paired.server.codeDigest
    )
      throw new TypeError(
        "Actual native compiler input differs from its original paired code/source digest",
      );
  }

  const seen = new Set<string>();

  for (const origin of emission.origins.filter((item) =>
    role === "static-provider-input"
      ? item.role === "static-provider-input"
      : item.role !== "static-provider-input",
  )) {
    const key = filenameKey(root, origin.filename),
      paired = modules.get(key);
    const exports =
      paired?.server.resumeExports === undefined
        ? undefined
        : asData(paired.server.resumeExports, "original SERVER descriptor exports");

    if (
      !paired ||
      !exports ||
      exports.definitions !== undefined ||
      seen.has(key) ||
      origin.moduleId !== paired.renderPlan.moduleId ||
      origin.sourceDigest !== paired.sourceDigest ||
      origin.descriptorExport !== exports.descriptors
    )
      throw new TypeError("Native descriptor origin differs from its actual original SERVER pair");

    const componentIds = array(
      paired.renderPlan.components,
      "original SERVER component population",
    ).map((raw) =>
      string(asData(raw, "original SERVER component").id, "original SERVER component id"),
    );

    assertSameData(
      origin.componentIds,
      componentIds,
      "complete original SERVER descriptor population",
    );
    seen.add(key);
  }

  for (const [key, paired] of modules) {
    const exports =
      paired.server.resumeExports === undefined
        ? undefined
        : asData(paired.server.resumeExports, "original SERVER descriptor exports");

    if (exports?.descriptors !== undefined && !seen.has(key))
      throw new TypeError("Native source-emission omitted an original SERVER descriptor origin");
  }
}
