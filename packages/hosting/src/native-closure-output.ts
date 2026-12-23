import { readPackageCalls } from "./native-commonjs.ts";
import { capturedSourceRequests } from "./native-source-requests.ts";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import remapping, { type SourceMapInput } from "@jridgewell/remapping";
import { posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseSync } from "oxc-parser";
import type {
  HostingRecordV1,
  HostingRecordV2,
  HostingRecordV3,
  HostingAssetRecord,
  HostingServerPagePlan,
} from "./index.ts";
import type { FilesystemStaticBootstrapPlanV1 } from "./server-request.ts";
import type { VerifiedNativeFrameworkCaptureV1 } from "./native-framework-capture.ts";
import {
  assertNativeModuleSpecifierRewrite,
  inspectNativeModule,
  nativeModuleSpecifiers,
  readNativeStaticInputFactoryValue,
  readNativeStaticResumeEntryPlan,
  type VerifiedBunRuntimeImport,
} from "./native-module-closure.ts";
import type {
  DevelopmentNativeClosureTargetsV2,
  NativeClosureTargetsV2,
  NativeModuleResolutionGraphV2,
  NativeFinalResumeClosureV2,
  NativeFinalServerClosureV2,
  NativeRequestImportWitnessV1,
} from "./native-closure-record-data.ts";
import type { DevelopmentNativeTargetPolicyV1 } from "./native-target-policy.ts";

const evidencePath = "closure-evidence.json";
const byteDigestPattern = /^[0-9a-f]{64}$/u;
const nativeMetadataNamespaces = Object.freeze([
  "hesperia-native-generated",
  "hesperia-native-compiled",
  "hesperia-native-captured",
  "hesperia-native-request-generated",
  "hesperia-native-request-compiled",
  "hesperia-native-request-captured",
  "hesperia-native-static-generated",
  "hesperia-native-static-compiled",
  "hesperia-native-static-captured",
]);
const browserMetadataNamespaces = Object.freeze([
  "hesperia-server-generated",
  "hesperia-server-browser-compiled",
  "hesperia-server-resume-compiled",
  "hesperia-server-virtual-resume-compiled",
  "hesperia-server-captured",
]);

type Data = Readonly<Record<string, unknown>>;
type OutputTarget = "native" | "browser";
type SourceRecord = { readonly filename: string; readonly source: string; readonly digest: string };
type OutputGraphRecord = {
  readonly path: string;
  readonly entryPoint?: string;
  readonly imports: readonly Data[];
  readonly inputs: Data;
};

export interface NativeStagedFileV1 {
  readonly kind: string;
  readonly sourceFilename: string;
  readonly artifactPath: string;
  readonly source: string;
  readonly sha256: string;
}

export interface NativeCompilerModuleV1 {
  readonly filename: string;
  readonly code: string;
}

/** @internal Actual main Bun callbacks connecting generated roots/tables to guard entries. */
export interface BrowserRouteGuardLinksV1 {
  /** Original main Bun decisions for the selected roots and guard table issuers. */
  readonly resolves: readonly {
    readonly importer: string;
    readonly namespace: string;
    readonly specifier: string;
    readonly returned: {
      readonly path: string;
      readonly namespace?: string;
      readonly external?: boolean;
    };
  }[];
  /** Exact generated source and loader supplied by the same main build. */
  readonly loads: readonly {
    readonly filename: string;
    readonly namespace: string;
    readonly contents: string;
    readonly loader: "js";
    readonly resolveDir: string;
  }[];
}

/** @internal Separate guard compiler output retained beside the paired page bundle. */
export interface BrowserRouteGuardCaptureV1 {
  readonly routeFilename: string;
  readonly routeNodeIds: readonly string[];
  readonly sourceDigest: string;
  readonly entry: { readonly filename: string; readonly bindingId: string; readonly name: string };
  readonly declaration: {
    readonly filename: string;
    readonly source: string;
    readonly digest: string;
    readonly routeSpecifier: string;
    readonly imports: readonly { readonly filename: string; readonly specifier: string }[];
  };
  readonly modules: readonly {
    readonly filename: string;
    readonly source: string;
    readonly digest: string;
    readonly moduleId: string;
    readonly bindings: readonly { readonly id: string; readonly name: string }[];
    readonly code: string;
    readonly map?: { readonly source: string; readonly sha256: string };
    readonly imports: readonly { readonly source: string; readonly resolvedFilename?: string }[];
  }[];
  readonly runtime: {
    readonly filename: string;
    readonly source: string;
    readonly digest: string;
    readonly requestSpecifier: string;
    readonly generatedSpecifier: string;
    readonly packageManifest: string;
    readonly packageManifestDigest: string;
    readonly conditions: readonly string[];
    readonly conditionPath: readonly string[];
  };
  readonly callbacks: readonly (
    | {
        readonly kind: "resolve";
        readonly from: string;
        readonly request: string;
        readonly namespace: string;
        readonly to: string;
        readonly targetNamespace: string;
      }
    | {
        readonly kind: "load";
        readonly filename: string;
        readonly namespace: string;
        readonly source: string;
        readonly sha256: string;
      }
  )[];
  readonly entryAssociation: {
    readonly requestedEntryPoint: string;
    readonly resolvedModuleId: string;
    readonly namespace: "hesperia-route";
  };
  readonly outputs: readonly {
    readonly path: string;
    readonly kind: string;
    readonly mediaType: string;
    readonly sha256: string;
  }[];
  readonly outputGraph: readonly OutputGraphRecord[];
  readonly entryOutput: string;
  readonly rawEntry: string;
  readonly map: {
    readonly path: string;
    readonly source: string;
    readonly sha256: string;
    readonly rawSource: string;
    readonly rawSha256: string;
  };
}

export interface BrowserCompilerModuleV1 {
  readonly target: "browser" | "resume";
  readonly filename: string;
  readonly code: string;
}

export interface GeneratedNativeArtifactV1 {
  readonly sourceFilename: string;
  readonly artifactPath: string;
  readonly sha256: string;
}

export interface CompilerRuntimeRedirectionV1 {
  readonly compilerFilename: string;
  readonly artifactPath: string;
  readonly sourceSpecifier: string;
  readonly redirectedSpecifier: string;
  readonly runtimeFilename: string;
  readonly runtimeArtifactPath: string;
}

export interface VerifiedNativeClosureOutputCaptureV1 {
  readonly nativeStagedFiles: readonly NativeStagedFileV1[];
  readonly nativeCompilerModules: readonly NativeCompilerModuleV1[];
  /** Exact original/augmented native inputs and callback evidence, separate from compilerModules. */
  readonly nativeSourceEmission: NativeSourceEmissionSnapshotV1;
  readonly bunRuntimeImport?: VerifiedBunRuntimeImport;
  /** STATIC factory/owner byte join issued only after its independent role closure validates. */
  readonly staticProviderRole?: VerifiedNativeStaticProviderRoleV1;
  /** Selected manifest and source identity derived from the actual native input factory. */
  readonly guardRoutePopulation: NativeGuardPopulation;
  readonly browserCompilerModules: readonly BrowserCompilerModuleV1[];
  readonly generatedNativeArtifactMap: readonly GeneratedNativeArtifactV1[];
  readonly compilerRuntimeRedirections: readonly CompilerRuntimeRedirectionV1[];
  readonly nativeOutputGraph: readonly OutputGraphRecord[];
  readonly browserOutputGraph: readonly OutputGraphRecord[];
  readonly nativeOutputDigests: readonly { readonly path: string; readonly sha256: string }[];
  readonly browserOutputDigests: readonly { readonly path: string; readonly sha256: string }[];
}

/** @internal Bound STATIC role root and owner paths from one closed native emission. */
export interface VerifiedNativeStaticProviderRoleV1 {
  readonly version: 1;
  readonly kind: "static-provider";
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly staticProviderInputPath: string;
  readonly staticProviderInputDigest: string;
  readonly staticOwnerPath: string;
  readonly staticOwnerDigest: string;
  readonly roleEvidenceDigest: string;
}

export interface NativeClosureOutputCaptureContextV1 {
  readonly framework: VerifiedNativeFrameworkCaptureV1;
  readonly nativeBootstrapCapture: NativeBootstrapCaptureV1;
  readonly nativeFiles: ReadonlyMap<string, Uint8Array>;
  readonly browserFiles: ReadonlyMap<string, Blob>;
  readonly hosting: HostingRecordV3;
  readonly buildIdentity: string;
  readonly targets: {
    readonly server: NativeFinalServerClosureV2;
    readonly resume: NativeFinalResumeClosureV2;
  };
  readonly staticProviderTargets?: NativeClosureTargetsV2;
  readonly staticProviderTargetEvidence?: unknown;
}

interface NativeBootstrapCaptureArtifactV1 {
  readonly filename: string;
  readonly packageName: string;
  readonly artifactPath: string;
  readonly sha256: string;
}

interface NativeBootstrapCaptureV1 {
  readonly runtimeFilename: string;
  readonly ownerFilename: string;
  readonly ownerArtifactPath: string;
  readonly sources: readonly NativeBootstrapCaptureArtifactV1[];
  readonly manifests: readonly NativeBootstrapCaptureArtifactV1[];
  readonly edges: readonly unknown[];
}

interface NativeOwnerBridgeRequestV1 {
  readonly bridgeFilename: string;
  readonly originalSpecifier: string;
  readonly ownerArtifactPath: string;
  readonly ownerFilename: string;
  readonly ownerSource: string;
  readonly packageManifest: string;
}

interface NativeRequestImportCaptureV1 {
  readonly ownerRequest: NativeOwnerBridgeRequestV1;
  readonly stagedFiles: readonly NativeStagedFileV1[];
  readonly witness?: NativeRequestImportWitnessV1;
}

/** Capture inputs used to join a development bundle to its selected graph and framework URLs. */
export interface DevelopmentNativeClosureOutputCaptureContextV1 {
  readonly nativeFiles: ReadonlyMap<string, Uint8Array>;
  readonly browserFiles: ReadonlyMap<string, Blob>;
  readonly hosting: Pick<HostingRecordV1 | HostingRecordV2, "assets" | "startupAsset">;
  readonly serverPages: readonly HostingServerPagePlan[];
  readonly buildIdentity: string;
  readonly expectedEntryPath: string;
  readonly nonOutputMetadataPaths: readonly string[];
  readonly nativePolicy: DevelopmentNativeTargetPolicyV1;
  readonly targets: DevelopmentNativeClosureTargetsV2;
  readonly bootstrap: DevelopmentOutputBootstrapV1;
  readonly framework: DevelopmentOutputFrameworkReferencesV1;
  readonly frameworkSources: ReadonlyMap<string, DevelopmentOutputFrameworkSourceV1>;
  readonly frameworkManifests: ReadonlyMap<string, DevelopmentOutputFrameworkManifestV1>;
}

interface DevelopmentOutputFrameworkSourceV1 {
  readonly filename: string;
  readonly packageName: string;
  readonly moduleURL: string;
  readonly bytes: Blob;
  readonly sha256: string;
}

interface DevelopmentOutputFrameworkManifestV1 {
  readonly filename: string;
  readonly packageName: string;
  readonly moduleURL: string;
  readonly bytes: Blob;
  readonly sha256: string;
  readonly exportsPresent: boolean;
  readonly importsPresent: boolean;
}

interface DevelopmentOutputFrameworkReferenceV1 {
  readonly filename: string;
  readonly moduleURL: string;
}

interface DevelopmentOutputFrameworkReferencesV1 {
  readonly runtime: DevelopmentOutputFrameworkReferenceV1;
  readonly owner: DevelopmentOutputFrameworkReferenceV1;
  readonly nativeOwner: DevelopmentOutputFrameworkReferenceV1;
  readonly scheduler: DevelopmentOutputFrameworkReferenceV1;
  readonly aeolia: DevelopmentOutputFrameworkReferenceV1;
  readonly hosting: DevelopmentOutputFrameworkReferenceV1;
}

interface DevelopmentOutputBootstrapSourceV1 {
  readonly filename: string;
  readonly packageName: string;
  readonly moduleURL: string;
  readonly sha256: string;
}

interface DevelopmentOutputBootstrapManifestV1 extends DevelopmentOutputBootstrapSourceV1 {
  readonly source: string;
  readonly exportsPresent: boolean;
  readonly importsPresent: boolean;
}

interface DevelopmentOutputBootstrapV1 {
  readonly runtimeFilename: string;
  readonly ownerFilename: string;
  readonly internalFilename: string;
  readonly schedulerFilename: string;
  readonly aeoliaFilename: string;
  readonly factoryFilename: string;
  readonly sources: readonly DevelopmentOutputBootstrapSourceV1[];
  readonly manifests: readonly DevelopmentOutputBootstrapManifestV1[];
  readonly edges: NativeModuleResolutionGraphV2["edges"];
}

/** Verified development output rows joined to their captured bytes and resolver evidence. */
export interface VerifiedDevelopmentNativeClosureOutputCaptureV1 {
  readonly nativeStagedFiles: readonly NativeStagedFileV1[];
  readonly nativeCompilerModules: readonly NativeCompilerModuleV1[];
  /** Exact original/augmented native inputs and callback evidence, separate from compilerModules. */
  readonly nativeSourceEmission: NativeSourceEmissionSnapshotV1;
  readonly bunRuntimeImport?: VerifiedBunRuntimeImport;
  /** Selected manifest and source identity derived from the actual native input factory. */
  readonly guardRoutePopulation: NativeGuardPopulation;
  readonly browserCompilerModules: readonly BrowserCompilerModuleV1[];
  readonly generatedNativeArtifactMap: readonly GeneratedNativeArtifactV1[];
  readonly compilerFrameworkRedirections: readonly DevelopmentFrameworkRedirectionV1[];
  readonly frameworkImports: readonly DevelopmentFrameworkImportV1[];
  readonly nativeOutputGraph: readonly OutputGraphRecord[];
  readonly browserOutputGraph: readonly OutputGraphRecord[];
  readonly nativeOutputDigests: readonly { readonly path: string; readonly sha256: string }[];
  readonly browserOutputDigests: readonly { readonly path: string; readonly sha256: string }[];
}

interface DevelopmentFrameworkRedirectionV1 {
  readonly compilerFilename: string;
  readonly artifactPath: string;
  readonly sourceSpecifier: string;
  readonly resolvedFilename: string;
  readonly resolvedDigest: string;
  readonly moduleURL: string;
}

interface DevelopmentFrameworkImportV1 {
  readonly importer: string;
  readonly specifier: string;
  readonly resolvedFilename: string;
  readonly resolvedDigest: string;
  readonly moduleURL: string;
}

/**
 * Verify compiler output records against their retained native/browser bytes and final resolver graphs.
 * The verifier accepts producer evidence only after the Hosting reader has independently validated
 * the complete server/resume target pair and installed framework capture. It does not rerun a
 * compiler or establish that any source was executed.
 * @param value - Exact `completedEvidence.outputCapture` value.
 * @param generatedNativeArtifactMap - Exact separately captured native generated-artifact map.
 * @param context - Verified framework bytes, final target graphs and correlated captured maps.
 * @returns Frozen compiler, staging, graph and redirection rows joined to their retained bytes.
 * @throws TypeError if any output record, byte digest, target source, artifact path or graph join differs.
 * @internal
 */
export async function verifyNativeClosureOutputCapture(
  value: unknown,
  generatedNativeArtifactMap: unknown,
  context: NativeClosureOutputCaptureContextV1,
): Promise<VerifiedNativeClosureOutputCaptureV1> {
  if (!context.buildIdentity)
    throw new TypeError("Native output capture requires a build identity");

  assertTargetPair(context.targets, context.buildIdentity);

  const capture = fields(
    value,
    ["version", "buildIdentity", "native", "browser"],
    "output capture",
  );

  if (capture.version !== 1 || capture.buildIdentity !== context.buildIdentity)
    throw new TypeError("Output capture belongs to another native build or version");

  const native = fields(
    capture.native,
    ["target", "bundle", "compilerModules", "stagedFiles", "outputGraph", "files"],
    "native output capture",
  );
  const browser = fields(
    capture.browser,
    [
      "targets",
      "bundle",
      "compilerModules",
      "stagedFiles",
      "outputGraph",
      "startupAsset",
      "resumeAssets",
      "assets",
    ],
    "browser output capture",
  );

  if (native.target !== "server")
    throw new TypeError("Native output capture target must be server");

  const nativeBundle = fields(
    native.bundle,
    [
      "entryPath",
      "outputs",
      "outputDigests",
      "compilerRuntimeRedirections",
      "trustedPackageSources",
      "trustedPackageManifests",
      "trustedPackageEdges",
      "sourceEmission",
    ],
    "native output closure",
  );
  const browserBundle = browserBundleFields(browser.bundle, "browser output closure");
  const nativeGraph = readOutputGraph(native.outputGraph, "native output graph", "native");
  const nativeBundleGraph = readOutputGraph(
    nativeBundle.outputs,
    "native bundle output graph",
    "native",
  );
  const browserGraph = readOutputGraph(browser.outputGraph, "browser output graph", "browser");
  const browserBundleGraph = readOutputGraph(
    browserBundle.outputs,
    "browser bundle output graph",
    "browser",
  );

  assertSameData(nativeGraph, nativeBundleGraph, "native output and bundle graphs");
  assertSameData(browserGraph, browserBundleGraph, "browser output and bundle graphs");
  assertSortedUnique(
    nativeGraph.map((item) => item.path),
    "native output graph",
  );
  assertSortedUnique(
    browserGraph.map((item) => item.path),
    "browser output graph",
  );

  const nativeOutputDigests = readOutputDigests(
    nativeBundle.outputDigests,
    "native output digests",
    "native",
  );
  const browserOutputDigests = readOutputDigests(
    browserBundle.outputDigests,
    "browser output digests",
    "browser",
  );
  const nativeStagedFiles = readNativeStagedFiles(native.stagedFiles);
  const nativeCompilerModules = readNativeCompilerModules(native.compilerModules);
  const nativeSourceEmission = snapshotNativeSourceEmission(nativeBundle.sourceEmission);
  const browserCompilerModules = readBrowserCompilerModules(browser.compilerModules);
  const generatedMap = readGeneratedNativeArtifactMap(
    generatedNativeArtifactMap,
    nativeSourceEmission.selection !== undefined ||
      nativeSourceEmission.staticProvider !== undefined,
  );
  const browserStagedFiles = readBrowserStagedFiles(browser.stagedFiles);

  if (JSON.stringify(browser.targets) !== JSON.stringify(["browser", "resume"]))
    throw new TypeError("Browser output capture must contain the browser and resume target pair");

  validateNativeFiles(
    context.nativeFiles,
    native.files,
    nativeGraph,
    nativeOutputDigests,
    nativeStagedFiles,
  );
  await validateBrowserFiles(
    context.browserFiles,
    context.hosting,
    browser.assets,
    browserOutputDigests,
    browserStagedFiles,
  );

  const serverSources = sourceIndex(
    context.targets.server.delivered.resolverGraph.sources,
    context.targets.server.projectRoot.constructorPath,
    "server delivered sources",
  );
  const resumeSources = sourceIndex(
    context.targets.resume.delivered.resolverGraph.sources,
    context.targets.resume.projectRoot.constructorPath,
    "resume delivered sources",
  );
  const serverCheckedSources = sourceIndex(
    context.targets.server.checked.sources.inputs,
    context.targets.server.projectRoot.constructorPath,
    "server checked inputs",
  );
  const resumeCheckedSources = sourceIndex(
    context.targets.resume.checked.sources.inputs,
    context.targets.resume.projectRoot.constructorPath,
    "resume checked inputs",
  );

  validateNativeTargetSources(
    nativeCompilerModules,
    generatedMap,
    nativeStagedFiles,
    serverSources,
    serverCheckedSources,
    context.targets.server.projectRoot.constructorPath,
  );
  validateBrowserTargetSources(
    browserCompilerModules,
    resumeSources,
    resumeCheckedSources,
    context.targets.resume.projectRoot.constructorPath,
  );
  validateOutputGraphRelations(
    nativeGraph,
    serverSources,
    context.targets.server.projectRoot.constructorPath,
    "native",
    "native",
    nativeSourceEmission.staticProvider
      ? {
          emission: nativeSourceEmission,
          staticSources: sourceIndex(
            context.staticProviderTargets?.server.delivered.resolverGraph.sources ?? [],
            context.targets.server.projectRoot.constructorPath,
            "STATIC delivered sources",
          ),
        }
      : undefined,
  );
  validateOutputGraphRelations(
    browserGraph,
    resumeSources,
    context.targets.resume.projectRoot.constructorPath,
    "browser",
    "browser",
  );
  validateNativeGraphBridgeOutput(
    nativeGraph,
    nativeCompilerModules,
    nativeStagedFiles,
    context.targets.server.delivered.resolverGraph,
    context.buildIdentity,
    context.targets.server.projectRoot.constructorPath,
    { emission: nativeSourceEmission, nativeFiles: context.nativeFiles },
  );

  const { redirections, ownerRequest } = validateRuntimeRedirections(
    nativeBundle.compilerRuntimeRedirections,
    nativeCompilerModules,
    nativeStagedFiles,
    generatedMap,
    context.framework,
    context.nativeBootstrapCapture,
    context.nativeFiles,
    context.targets.server.delivered.invocation.generatedImports,
    context.targets.server,
    context.targets.server.projectRoot.constructorPath,
  );

  validateTrustedNativeStaging(
    nativeStagedFiles,
    context.framework,
    serverSources,
    sourceIndex(
      context.targets.server.delivered.resolverGraph.manifests,
      context.targets.server.projectRoot.constructorPath,
      "server delivered manifests",
    ),
    context.targets.server.projectRoot.constructorPath,
  );
  validateTrustedPackageClosure(
    nativeBundle,
    nativeStagedFiles,
    context.targets.server.delivered.resolverGraph,
    context.targets.server.checked.nativeRequestGraph.graph,
    context.targets.server.projectRoot.constructorPath,
    context.framework,
  );
  validateNativeGeneratedMap(
    generatedMap,
    nativeBundle.entryPath,
    nativeCompilerModules,
    nativeStagedFiles,
    nativeGraph,
    nativeOutputDigests,
    context.nativeFiles,
    context.targets.server.projectRoot.constructorPath,
    context.framework,
    nativeSourceEmission.selection ?? nativeSourceEmission.staticProvider,
    nativeSourceEmission.staticProviderRole,
  );
  const resumeTarget = context.targets.resume;

  if (resumeTarget.checked.enrolledWorkerdReplay) {
    if (
      context.framework.cloudflareProvider ||
      context.staticProviderTargets ||
      nativeSourceEmission.selection ||
      nativeSourceEmission.staticProvider ||
      nativeSourceEmission.staticProviderRole
    )
      throw new TypeError("Enrolled Workerd replay requires standalone request output");

    const root = resumeTarget.projectRoot.constructorPath;
    const roots = new Set(
      resumeTarget.delivered.invocation.entrypoints.map((filename) => filenameKey(root, filename)),
    );
    const digests = new Set(browserOutputDigests.map(({ path }) => path));

    for (const artifact of browserGraph) {
      if (
        !artifact.entryPoint ||
        !digests.has(artifact.path) ||
        !context.browserFiles.has(artifact.path)
      )
        continue;

      const filename = sourceMetadataFilename(
        artifact.entryPoint,
        "browser",
        "enrolled Workerd entry",
      );

      roots.delete(filenameKey(root, filename));
    }

    if (roots.size !== 0)
      throw new TypeError(
        "Enrolled Workerd browser roots differ from actual captured output entries",
      );
  }

  validateBrowserResumeBindings(
    browser,
    browserBundle,
    browserGraph,
    browserOutputDigests,
    browserCompilerModules,
    context.hosting,
    context.targets.resume.projectRoot.constructorPath,
  );
  const { staticProviderRole, bunRuntimeImport } = validateNativeSourceEmission(
    nativeSourceEmission,
    context.targets.server,
    context.nativeFiles,
    nativeGraph,
    generatedMap,
    nativeStagedFiles,
    [],
    {
      target: context.targets.server,
      buildIdentity: context.buildIdentity,
      ...(context.staticProviderTargets
        ? { staticProviderTargets: context.staticProviderTargets }
        : {}),
      ...(context.staticProviderTargetEvidence
        ? {
            staticProviderTargetEvidence: asData(
              context.staticProviderTargetEvidence,
              "STATIC target preimages",
            ),
          }
        : {}),
      runtimeSpecifiers: new Set(redirections.map((item) => item.sourceSpecifier)),
      hostingFilename: nonempty(
        nativeStagedFiles.find((item) => item.artifactPath === context.framework.factoryPath)
          ?.sourceFilename,
        "selected Hosting factory source",
      ),
    },
  );

  const guardRoutePopulation = nativeGuardPopulation(
    nativeSourceEmission,
    context.targets.server,
    generatedMap,
    context.buildIdentity,
    new Set(redirections.map((item) => item.sourceSpecifier)),
    nonempty(
      nativeStagedFiles.find((item) => item.artifactPath === context.framework.factoryPath)
        ?.sourceFilename,
      "selected Hosting factory source",
    ),
    context.hosting.routeData,
    { ownerRequest, stagedFiles: nativeStagedFiles },
  );
  const guardPaths = await validateBrowserRouteGuards(
    browserBundle.routeGuards,
    browserBundle.routeGuardLinks,
    guardRoutePopulation,
    browser,
    browserCompilerModules,
    context.targets.resume,
    browserGraph,
    context.browserFiles,
    browserOutputDigests,
  );

  validateStyles(
    browserBundle.styles,
    browserStagedFiles,
    browserOutputDigests,
    browserGraph,
    guardPaths,
  );

  return Object.freeze({
    nativeStagedFiles,
    nativeCompilerModules,
    nativeSourceEmission,
    ...(staticProviderRole ? { staticProviderRole } : {}),
    ...(bunRuntimeImport ? { bunRuntimeImport } : {}),
    guardRoutePopulation,
    browserCompilerModules,
    generatedNativeArtifactMap: generatedMap,
    compilerRuntimeRedirections: redirections,
    nativeOutputGraph: nativeGraph,
    browserOutputGraph: browserGraph,
    nativeOutputDigests,
    browserOutputDigests,
  });
}

/**
 * Validate development output records against their exact native/browser bytes and five V2 graphs.
 * Framework modules remain canonical-URL externals; this reader does not synthesize production
 * staging rows or establish that any captured source was executed.
 * @param value - Exact output-capture projection from the selected development final session.
 * @param generatedNativeArtifactMap - Exact separately captured entry/plans/bridge source map.
 * @param context - Owned output bytes, target pair, deployment assets and main-issued framework rows.
 * @returns Frozen output rows joined to their actual bytes and resolver sources.
 * @throws {TypeError} If output, bytes, target graphs, canonical URLs or framework joins differ.
 * @internal
 */
export async function verifyDevelopmentNativeClosureOutputCapture(
  value: unknown,
  generatedNativeArtifactMap: unknown,
  context: DevelopmentNativeClosureOutputCaptureContextV1,
): Promise<VerifiedDevelopmentNativeClosureOutputCaptureV1> {
  if (!context.buildIdentity)
    throw new TypeError("Development output capture requires a build identity");

  if (context.nonOutputMetadataPaths.length !== 0)
    throw new TypeError("Development output capture has no non-output server metadata inventory");

  assertDevelopmentOutputTargets(context.targets, context.buildIdentity, context.nativePolicy);

  const capture = fields(
    value,
    ["version", "buildIdentity", "native", "browser"],
    "development output capture",
  );

  if (capture.version !== 1 || capture.buildIdentity !== context.buildIdentity)
    throw new TypeError("Development output capture belongs to another build or version");

  const native = fields(
    capture.native,
    ["target", "bundle", "compilerModules", "stagedFiles", "outputGraph", "files"],
    "development native output capture",
  );
  const browser = fields(
    capture.browser,
    [
      "targets",
      "bundle",
      "compilerModules",
      "stagedFiles",
      "outputGraph",
      "startupAsset",
      "resumeAssets",
      "assets",
    ],
    "development browser output capture",
  );

  if (native.target !== "server")
    throw new TypeError("Development native output target must be server");

  const nativeBundle = fields(
    native.bundle,
    [
      "entryPath",
      "outputs",
      "outputDigests",
      "compilerFrameworkRedirections",
      "frameworkImports",
      "sourceEmission",
    ],
    "development native output closure",
  );
  const browserBundle = browserBundleFields(browser.bundle, "development browser output closure");
  const nativeGraph = readOutputGraph(
    native.outputGraph,
    "development native output graph",
    "native",
  );
  const nativeBundleGraph = readOutputGraph(
    nativeBundle.outputs,
    "development native bundle graph",
    "native",
  );
  const browserGraph = readOutputGraph(
    browser.outputGraph,
    "development browser output graph",
    "browser",
  );
  const browserBundleGraph = readOutputGraph(
    browserBundle.outputs,
    "development browser bundle graph",
    "browser",
  );

  assertSameData(nativeGraph, nativeBundleGraph, "development native output and bundle graphs");
  assertSameData(browserGraph, browserBundleGraph, "development browser output and bundle graphs");
  assertSortedUnique(
    nativeGraph.map((item) => item.path),
    "development native output graph",
  );
  assertSortedUnique(
    browserGraph.map((item) => item.path),
    "development browser output graph",
  );

  const nativeOutputDigests = readOutputDigests(
    nativeBundle.outputDigests,
    "development native output digests",
    "native",
  );
  const browserOutputDigests = readOutputDigests(
    browserBundle.outputDigests,
    "development browser output digests",
    "browser",
  );
  const nativeStagedFiles = readNativeStagedFiles(native.stagedFiles);
  const nativeCompilerModules = readNativeCompilerModules(native.compilerModules);
  const nativeSourceEmission = snapshotNativeSourceEmission(nativeBundle.sourceEmission);
  const browserCompilerModules = readBrowserCompilerModules(browser.compilerModules);
  const generatedMap = readGeneratedNativeArtifactMap(generatedNativeArtifactMap);
  const browserStagedFiles = readBrowserStagedFiles(browser.stagedFiles);

  if (
    nativeStagedFiles.some(
      (item) => item.kind !== "server-plans" && item.kind !== "native-owner-bridge",
    )
  )
    throw new TypeError(
      "Development native output may stage only its generated plans and owner bridge",
    );

  if (JSON.stringify(browser.targets) !== JSON.stringify(["browser", "resume"]))
    throw new TypeError(
      "Development browser output must contain the browser and resume target pair",
    );

  validateNativeFiles(
    context.nativeFiles,
    native.files,
    nativeGraph,
    nativeOutputDigests,
    nativeStagedFiles,
    context.nonOutputMetadataPaths,
  );
  await validateBrowserFiles(
    context.browserFiles,
    context.hosting,
    browser.assets,
    browserOutputDigests,
    browserStagedFiles,
  );

  const root = context.targets.server.projectRoot.constructorPath;
  const serverSources = sourceIndex(
    context.targets.server.delivered.resolverGraph.sources,
    root,
    "development server sources",
  );
  const resumeSources = sourceIndex(
    context.targets.resume.delivered.resolverGraph.sources,
    context.targets.resume.projectRoot.constructorPath,
    "development resume sources",
  );
  const serverCheckedSources = sourceIndex(
    context.targets.server.checked.sources.inputs,
    root,
    "development server checked inputs",
  );
  const resumeCheckedSources = sourceIndex(
    context.targets.resume.checked.sources.inputs,
    context.targets.resume.projectRoot.constructorPath,
    "development resume checked inputs",
  );

  validateDevelopmentNativeTargetSources(
    nativeCompilerModules,
    generatedMap,
    nativeStagedFiles,
    serverSources,
    serverCheckedSources,
    root,
  );
  validateBrowserTargetSources(
    browserCompilerModules,
    resumeSources,
    resumeCheckedSources,
    context.targets.resume.projectRoot.constructorPath,
  );
  validateOutputGraphRelations(nativeGraph, serverSources, root, "development native", "native");
  validateOutputGraphRelations(
    browserGraph,
    resumeSources,
    context.targets.resume.projectRoot.constructorPath,
    "development browser",
    "browser",
  );
  validateNativeGraphBridgeOutput(
    nativeGraph,
    nativeCompilerModules,
    nativeStagedFiles,
    context.targets.server.delivered.resolverGraph,
    context.buildIdentity,
    root,
  );

  const frameworkRows = await validateDevelopmentBootstrap(context, serverSources);
  const frameworkImports = validateDevelopmentFrameworkImports(
    nativeBundle.frameworkImports,
    nativeGraph,
    context.nativePolicy.externalModules,
    frameworkRows,
    root,
    context.nativeFiles,
    nativeStagedFiles,
    generatedMap,
  );
  const compilerFrameworkRedirections = validateDevelopmentFrameworkRedirections(
    nativeBundle.compilerFrameworkRedirections,
    nativeCompilerModules,
    generatedMap,
    context.targets.server.checked.nativeRequestGraph.graph,
    serverSources,
    frameworkRows,
    root,
    context.nativeFiles,
    nativeStagedFiles,
    nativeGraph,
    frameworkImports,
  );

  validateDevelopmentNativeGeneratedMap(
    generatedMap,
    nativeBundle.entryPath,
    context.expectedEntryPath,
    nativeCompilerModules,
    nativeStagedFiles,
    nativeGraph,
    nativeOutputDigests,
    context.nativeFiles,
    root,
  );
  validateBrowserResumeBindings(
    browser,
    browserBundle,
    browserGraph,
    browserOutputDigests,
    browserCompilerModules,
    { startupAsset: context.hosting.startupAsset, serverPages: context.serverPages },
    context.targets.resume.projectRoot.constructorPath,
  );
  const { bunRuntimeImport } = validateNativeSourceEmission(
    nativeSourceEmission,
    context.targets.server,
    context.nativeFiles,
    nativeGraph,
    generatedMap,
    nativeStagedFiles,
    frameworkImports,
    {
      target: context.targets.server,
      buildIdentity: context.buildIdentity,
      runtimeSpecifiers: new Set(compilerFrameworkRedirections.map((item) => item.sourceSpecifier)),
      hostingFilename: context.bootstrap.factoryFilename,
    },
  );

  const guardRoutePopulation = nativeGuardPopulation(
    nativeSourceEmission,
    context.targets.server,
    generatedMap,
    context.buildIdentity,
    new Set(compilerFrameworkRedirections.map((item) => item.sourceSpecifier)),
    context.bootstrap.factoryFilename,
  );
  const guardPaths = await validateBrowserRouteGuards(
    browserBundle.routeGuards,
    browserBundle.routeGuardLinks,
    guardRoutePopulation,
    browser,
    browserCompilerModules,
    context.targets.resume,
    browserGraph,
    context.browserFiles,
    browserOutputDigests,
  );

  validateStyles(
    browserBundle.styles,
    browserStagedFiles,
    browserOutputDigests,
    browserGraph,
    guardPaths,
  );

  return Object.freeze({
    nativeStagedFiles,
    nativeCompilerModules,
    nativeSourceEmission,
    ...(bunRuntimeImport ? { bunRuntimeImport } : {}),
    guardRoutePopulation,
    browserCompilerModules,
    generatedNativeArtifactMap: generatedMap,
    compilerFrameworkRedirections,
    frameworkImports,
    nativeOutputGraph: nativeGraph,
    browserOutputGraph: browserGraph,
    nativeOutputDigests,
    browserOutputDigests,
  });
}

function assertDevelopmentOutputTargets(
  targets: DevelopmentNativeClosureTargetsV2,
  buildIdentity: string,
  policy: DevelopmentNativeTargetPolicyV1,
): void {
  const graphs = [
    targets.server.checked.resolverGraph,
    targets.server.checked.nativeRequestGraph.graph,
    targets.server.delivered.resolverGraph,
    targets.resume.checked.resolverGraph,
    targets.resume.delivered.resolverGraph,
  ];

  if (
    targets.server.target !== "server" ||
    targets.resume.target !== "resume" ||
    targets.server.buildIdentity !== buildIdentity ||
    targets.resume.buildIdentity !== buildIdentity ||
    graphs.some((graph) => graph.version !== 2 || graph.mode !== "development") ||
    targets.server.checked.nativeRequestGraph.invocation.mode !== "development"
  )
    throw new TypeError(
      "Development output capture requires its exact selected development target pair",
    );

  const expectedPolicy = Object.freeze({
    version: policy.version,
    binding: policy.binding,
    moduleABI: policy.moduleABI,
    runtimeVersion: policy.runtimeVersion,
    conditions: policy.conditions,
    externalModules: policy.externalModules,
    provenance: policy.provenance,
  });

  assertSameData(
    targets.server.checked.nativeRequestGraph.graph.policy,
    expectedPolicy,
    "development native policy projection",
  );
}

interface DevelopmentFrameworkRowsV1 {
  readonly sourcesByFilename: ReadonlyMap<string, DevelopmentOutputBootstrapSourceV1>;
  readonly sourcesByUrl: ReadonlyMap<string, DevelopmentOutputBootstrapSourceV1>;
  readonly manifestsByFilename: ReadonlyMap<string, DevelopmentOutputBootstrapManifestV1>;
}

async function validateDevelopmentBootstrap(
  context: DevelopmentNativeClosureOutputCaptureContextV1,
  deliveredSources: ReadonlyMap<string, SourceRecord>,
): Promise<DevelopmentFrameworkRowsV1> {
  const root = context.targets.server.projectRoot.constructorPath;
  const sourcesByFilename = new Map<string, DevelopmentOutputBootstrapSourceV1>();
  const sourcesByUrl = new Map<string, DevelopmentOutputBootstrapSourceV1>();
  const manifestsByFilename = new Map<string, DevelopmentOutputBootstrapManifestV1>();
  const frameworkUrls = new Set<string>();

  if (
    context.bootstrap.sources.length !== context.frameworkSources.size ||
    context.bootstrap.manifests.length !== context.frameworkManifests.size
  )
    throw new TypeError(
      "Development bootstrap source and manifest rows must cover the complete framework capture",
    );

  for (const [mapKey, module] of context.frameworkSources) {
    if (
      !(module.bytes instanceof Blob) ||
      !module.filename ||
      !module.packageName ||
      mapKey !== module.filename ||
      sourcesByFilename.has(filenameKey(root, module.filename)) ||
      frameworkUrls.has(module.moduleURL)
    )
      throw new TypeError("Development framework source map has an invalid or duplicate row");

    assertCanonicalDevelopmentModuleUrl(module.moduleURL, module.filename, root);
    frameworkUrls.add(module.moduleURL);
    sourcesByFilename.set(filenameKey(root, module.filename), {
      filename: module.filename,
      packageName: module.packageName,
      moduleURL: module.moduleURL,
      sha256: bareDigest(module.sha256, `development framework source ${module.filename}.sha256`),
    });
  }

  for (const [mapKey, manifest] of context.frameworkManifests) {
    if (
      !(manifest.bytes instanceof Blob) ||
      !manifest.filename ||
      !manifest.packageName ||
      mapKey !== manifest.filename ||
      manifestsByFilename.has(filenameKey(root, manifest.filename))
    )
      throw new TypeError("Development framework manifest map has an invalid or duplicate row");

    assertCanonicalDevelopmentModuleUrl(manifest.moduleURL, manifest.filename, root);
    manifestsByFilename.set(filenameKey(root, manifest.filename), {
      filename: manifest.filename,
      packageName: manifest.packageName,
      source: "",
      sha256: bareDigest(
        manifest.sha256,
        `development framework manifest ${manifest.filename}.sha256`,
      ),
      moduleURL: manifest.moduleURL,
      exportsPresent: manifest.exportsPresent,
      importsPresent: manifest.importsPresent,
    });
  }

  for (const row of context.bootstrap.sources) {
    const key = filenameKey(root, row.filename);
    const retained = sourcesByFilename.get(key);
    const graphSource = deliveredSources.get(key);

    if (
      !retained ||
      !graphSource ||
      row.packageName !== retained.packageName ||
      row.moduleURL !== retained.moduleURL ||
      row.sha256 !== retained.sha256 ||
      graphSource.digest !== prefixedDigest(graphSource.source)
    )
      throw new TypeError(
        `Development bootstrap source differs from the selected framework source: ${row.filename}`,
      );

    const sourceBytes = new Uint8Array(
      await context.frameworkSources.get(retained.filename)!.bytes.arrayBuffer(),
    );
    const sourceText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      sourceBytes,
    );

    if (
      digestBytes(sourceBytes) !== retained.sha256 ||
      graphSource.digest !== prefixedDigest(sourceText) ||
      graphSource.source !== sourceText
    )
      throw new TypeError(
        `Development framework source bytes differ from the checked native source: ${row.filename}`,
      );

    if (
      sourcesByUrl.has(row.moduleURL) &&
      sourcesByUrl.get(row.moduleURL)?.filename !== row.filename
    )
      throw new TypeError(
        `Development framework URL is assigned to multiple source files: ${row.moduleURL}`,
      );

    sourcesByUrl.set(row.moduleURL, retained);
  }

  if (sourcesByUrl.size !== sourcesByFilename.size)
    throw new TypeError(
      "Development bootstrap sources do not cover every captured framework module",
    );

  const seenManifestPaths = new Set<string>();

  for (const row of context.bootstrap.manifests) {
    const key = filenameKey(root, row.filename);
    const retained = manifestsByFilename.get(key);
    const graphManifest = context.targets.server.checked.nativeRequestGraph.graph.manifests.find(
      (item) => filenameKey(root, item.filename) === key,
    );

    if (
      !retained ||
      !graphManifest ||
      row.packageName !== retained.packageName ||
      row.moduleURL !== retained.moduleURL ||
      row.sha256 !== retained.sha256 ||
      row.exportsPresent !== retained.exportsPresent ||
      row.importsPresent !== retained.importsPresent ||
      graphManifest.packageName !== row.packageName ||
      graphManifest.digest !== prefixedDigest(row.source) ||
      graphManifest.source !== row.source ||
      graphManifest.exportsPresent !== row.exportsPresent ||
      graphManifest.importsPresent !== row.importsPresent
    )
      throw new TypeError(
        `Development bootstrap manifest differs from the selected resolver manifest: ${row.filename}`,
      );

    if (seenManifestPaths.has(key))
      throw new TypeError(`Development bootstrap manifests repeat ${row.filename}`);

    seenManifestPaths.add(key);

    const bytes = new Uint8Array(
      await context.frameworkManifests.get(retained.filename)!.bytes.arrayBuffer(),
    );
    const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

    if (digestBytes(bytes) !== retained.sha256 || source !== row.source)
      throw new TypeError(
        `Development framework manifest bytes differ from the checked manifest: ${row.filename}`,
      );
  }

  if (manifestsByFilename.size !== seenManifestPaths.size)
    throw new TypeError(
      "Development bootstrap manifests do not cover every captured framework manifest",
    );

  const framework = context.framework;
  const roles: readonly (readonly [
    string,
    { readonly filename: string; readonly moduleURL: string },
  ])[] = [
    [context.bootstrap.runtimeFilename, framework.runtime],
    [context.bootstrap.ownerFilename, framework.owner],
    [context.bootstrap.internalFilename, framework.nativeOwner],
    [context.bootstrap.schedulerFilename, framework.scheduler],
    [context.bootstrap.aeoliaFilename, framework.aeolia],
    [context.bootstrap.factoryFilename, framework.hosting],
  ];

  for (const [filename, reference] of roles) {
    const source = sourcesByFilename.get(filenameKey(root, filename));

    if (
      !source ||
      source.filename !== reference.filename ||
      source.moduleURL !== reference.moduleURL
    )
      throw new TypeError(
        `Development bootstrap role is not bound to its selected framework reference: ${filename}`,
      );
  }

  const trustedSourceKeys = new Set(sourcesByFilename.keys());
  const graphEdges = context.targets.server.checked.nativeRequestGraph.graph.edges.filter(
    (edge) =>
      trustedSourceKeys.has(filenameKey(root, edge.observed.from)) ||
      (edge.observed.outcome === "resolved" &&
        trustedSourceKeys.has(filenameKey(root, edge.observed.resolvedFilename))),
  );

  assertSameData(
    context.bootstrap.edges,
    graphEdges,
    "development bootstrap and checked native graph edges",
  );

  return Object.freeze({ sourcesByFilename, sourcesByUrl, manifestsByFilename });
}

function assertCanonicalDevelopmentModuleUrl(
  moduleURL: string,
  filename: string,
  root: string,
): void {
  let parsed: URL;
  let filePath: string;

  try {
    parsed = new URL(moduleURL);
    filePath = fileURLToPath(parsed);
  } catch {
    throw new TypeError(`Development framework URL is invalid: ${moduleURL}`);
  }

  if (
    parsed.protocol !== "file:" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    pathToFileURL(filePath).href !== moduleURL ||
    filenameKey(root, filePath) !== filenameKey(root, filename)
  )
    throw new TypeError(`Development framework URL is not the canonical URL of ${filename}`);
}

function validateDevelopmentFrameworkRedirections(
  value: unknown,
  compilerModules: readonly NativeCompilerModuleV1[],
  generatedMap: readonly GeneratedNativeArtifactV1[],
  checkedNativeGraph: NativeModuleResolutionGraphV2,
  deliveredSources: ReadonlyMap<string, SourceRecord>,
  framework: DevelopmentFrameworkRowsV1,
  root: string,
  nativeFiles: ReadonlyMap<string, Uint8Array>,
  stagedFiles: readonly NativeStagedFileV1[],
  outputGraph: readonly OutputGraphRecord[],
  frameworkImports: readonly DevelopmentFrameworkImportV1[],
): readonly DevelopmentFrameworkRedirectionV1[] {
  const modulesByFilename = new Map(
    compilerModules.map((item) => [filenameKey(root, item.filename), item]),
  );
  const generatedByFilename = new Map(
    generatedMap.map((item) => [filenameKey(root, item.sourceFilename), item]),
  );
  const checkedNativeSources = sourceIndex(
    checkedNativeGraph.sources,
    root,
    "development checked native sources",
  );
  const stagedByFilename = new Map<string, NativeStagedFileV1>();

  for (const item of stagedFiles) {
    if (item.kind !== "server-plans" && item.kind !== "native-owner-bridge") continue;
    const key = filenameKey(root, item.sourceFilename);

    if (stagedByFilename.has(key))
      throw new TypeError("Development staged compiler modules repeat a canonical source filename");

    stagedByFilename.set(key, item);
  }

  const callbackRowsByImporter = new Map<string, DevelopmentFrameworkImportV1[]>();

  for (const row of frameworkImports) {
    const importer = sourceMetadataFilename(
      row.importer,
      "native",
      "development framework importer",
    );
    const key = filenameKey(root, importer);

    if (stagedByFilename.has(key))
      throw new TypeError(
        `Development framework callback does not belong to an ordinary module: ${row.importer}`,
      );

    const rows = callbackRowsByImporter.get(key) ?? [];

    rows.push(row);
    callbackRowsByImporter.set(key, rows);
  }

  const rows = array(value, "development compiler framework redirections").map((item, index) => {
    const label = `development compiler framework redirections[${index}]`;
    const row = fields(
      item,
      [
        "compilerFilename",
        "artifactPath",
        "sourceSpecifier",
        "resolvedFilename",
        "resolvedDigest",
        "moduleURL",
      ],
      label,
    );
    const compilerFilename = nonempty(row.compilerFilename, `${label}.compilerFilename`);
    const artifactPath = capturePath(row.artifactPath, `${label}.artifactPath`);
    const sourceSpecifier = nonempty(row.sourceSpecifier, `${label}.sourceSpecifier`);
    const resolvedFilename = nonempty(row.resolvedFilename, `${label}.resolvedFilename`);
    const resolvedDigest = bareDigest(row.resolvedDigest, `${label}.resolvedDigest`);
    const moduleURL = nonempty(row.moduleURL, `${label}.moduleURL`);
    const compilerKey = filenameKey(root, compilerFilename);
    const compiler = modulesByFilename.get(compilerKey);
    const generated = generatedByFilename.get(compilerKey);
    const staged = stagedByFilename.get(compilerKey);
    const source = framework.sourcesByFilename.get(filenameKey(root, resolvedFilename));

    if (!compiler || !generated || !staged || !source)
      throw new TypeError(
        `${label} does not identify a staged compiler module and captured framework source`,
      );

    const selectedEdges = checkedNativeGraph.edges.filter(
      (edge) =>
        filenameKey(root, edge.observed.from) === filenameKey(root, compiler.filename) &&
        edge.observed.specifier === sourceSpecifier,
    );
    const selectedEdge = selectedEdges.length === 1 ? selectedEdges[0] : undefined;
    const selectedObserved = selectedEdge?.observed;

    if (
      generated.artifactPath !== artifactPath ||
      staged.artifactPath !== artifactPath ||
      source.filename !== resolvedFilename ||
      source.sha256 !== resolvedDigest ||
      source.moduleURL !== moduleURL ||
      !nativeModuleSpecifiers(compiler.filename, compiler.code).includes(sourceSpecifier) ||
      selectedObserved?.outcome !== "resolved" ||
      filenameKey(root, selectedObserved.resolvedFilename) !==
        filenameKey(root, resolvedFilename) ||
      selectedObserved.resolvedDigest !== `sha256-${resolvedDigest}`
    )
      throw new TypeError(
        `${label} does not join its generated module, selected native resolution and framework URL`,
      );

    return Object.freeze({
      compilerFilename,
      artifactPath,
      sourceSpecifier,
      resolvedFilename,
      resolvedDigest,
      moduleURL,
    });
  });

  if (
    new Set(
      rows.map((row) => `${filenameKey(root, row.compilerFilename)}\u0000${row.sourceSpecifier}`),
    ).size !== rows.length
  )
    throw new TypeError("Development compiler framework redirections repeat an import");

  for (const module of compilerModules) {
    const moduleKey = filenameKey(root, module.filename);
    const expectedEdges: {
      readonly specifier: string;
      readonly resolvedFilename: string;
      readonly resolvedDigest: string;
      readonly moduleURL: string;
    }[] = [];

    for (const edge of checkedNativeGraph.edges) {
      if (
        filenameKey(root, edge.observed.from) !== moduleKey ||
        edge.observed.outcome !== "resolved"
      )
        continue;

      const source = framework.sourcesByFilename.get(
        filenameKey(root, edge.observed.resolvedFilename),
      );

      if (!source) continue;

      expectedEdges.push(
        Object.freeze({
          specifier: edge.observed.specifier,
          resolvedFilename: edge.observed.resolvedFilename,
          resolvedDigest: edge.observed.resolvedDigest,
          moduleURL: source.moduleURL,
        }),
      );
    }

    const moduleRows = rows.filter((row) => filenameKey(root, row.compilerFilename) === moduleKey);
    const staged = stagedByFilename.get(moduleKey);

    if (staged) {
      if (
        moduleRows.length !== expectedEdges.length ||
        expectedEdges.some(
          (edge) =>
            !moduleRows.some(
              (row) =>
                row.sourceSpecifier === edge.specifier &&
                filenameKey(root, row.resolvedFilename) ===
                  filenameKey(root, edge.resolvedFilename) &&
                `sha256-${row.resolvedDigest}` === edge.resolvedDigest,
            ),
        )
      )
        throw new TypeError(
          `Development staged framework rewrites do not cover the selected module's framework imports: ${module.filename}`,
        );

      const replacements = new Map(moduleRows.map((row) => [row.sourceSpecifier, row.moduleURL]));
      const rewritten = rewriteDevelopmentFrameworkSpecifiers(
        module.filename,
        module.code,
        replacements,
      );

      if (
        moduleRows.some((row) => row.artifactPath !== staged.artifactPath) ||
        staged.sha256 !== digestBytes(utf8(staged.source))
      )
        throw new TypeError(
          `Development staged framework source differs from its generated artifact: ${staged.artifactPath}`,
        );

      const bytes = nativeFiles.get(staged.artifactPath);

      if (staged.source !== rewritten || !bytes || !sameBytes(bytes, utf8(rewritten)))
        throw new TypeError(
          `Development staged module does not retain all exact framework source rewrites: ${staged.artifactPath}`,
        );

      continue;
    }

    if (moduleRows.length !== 0)
      throw new TypeError(
        `Development compiler redirections are limited to staged bridge/plans modules: ${module.filename}`,
      );

    const importSpecifiers = nativeModuleSpecifiers(module.filename, module.code);
    const moduleCallbacks = callbackRowsByImporter.get(moduleKey) ?? [];

    for (const edge of expectedEdges) {
      if (!importSpecifiers.includes(edge.specifier)) continue;

      const emitted = outputGraph.some((output) => {
        const inputNames = Reflect.ownKeys(output.inputs)
          .filter((key): key is string => typeof key === "string")
          .map((key) =>
            filenameKey(root, sourceMetadataFilename(key, "native", "development output input")),
          );

        return (
          inputNames.includes(moduleKey) &&
          output.imports.some(
            (item) =>
              item.external === true &&
              typeof item.path === "string" &&
              item.path === edge.moduleURL,
          )
        );
      });

      if (!emitted) continue;

      const matchingCallbacks = moduleCallbacks.filter(
        (row) =>
          row.specifier === edge.specifier &&
          row.resolvedFilename === edge.resolvedFilename &&
          `sha256-${row.resolvedDigest}` === edge.resolvedDigest &&
          row.moduleURL === edge.moduleURL,
      );

      if (matchingCallbacks.length !== 1)
        throw new TypeError(
          `Development emitted framework import has no exact resolver callback: ${module.filename} ${edge.specifier}`,
        );
    }

    for (const row of moduleCallbacks) {
      const appearsInOutput = outputGraph.some((output) => {
        const inputNames = Reflect.ownKeys(output.inputs)
          .filter((key): key is string => typeof key === "string")
          .map((key) =>
            filenameKey(root, sourceMetadataFilename(key, "native", "development output input")),
          );

        return (
          inputNames.includes(moduleKey) &&
          output.imports.some(
            (edge) =>
              edge.external === true &&
              typeof edge.path === "string" &&
              edge.path === row.moduleURL,
          )
        );
      });
      const selectedEdges = checkedNativeGraph.edges.filter(
        (edge) =>
          filenameKey(root, edge.observed.from) === moduleKey &&
          edge.observed.specifier === row.specifier,
      );
      const selectedEdge = selectedEdges.length === 1 ? selectedEdges[0] : undefined;
      const selectedObserved = selectedEdge?.observed;
      const source =
        selectedObserved?.outcome === "resolved"
          ? framework.sourcesByFilename.get(filenameKey(root, selectedObserved.resolvedFilename))
          : undefined;

      if (
        !appearsInOutput ||
        !importSpecifiers.includes(row.specifier) ||
        selectedObserved?.outcome !== "resolved" ||
        !source ||
        source.filename !== row.resolvedFilename ||
        selectedObserved.resolvedFilename !== row.resolvedFilename ||
        selectedObserved.resolvedDigest !== `sha256-${row.resolvedDigest}` ||
        source.sha256 !== row.resolvedDigest ||
        source.moduleURL !== row.moduleURL
      )
        throw new TypeError(
          `Development framework callback does not join the exact compiler import and checked native edge: ${module.filename} ${row.specifier}`,
        );
    }
  }

  const rawImporterKeys = new Set(callbackRowsByImporter.keys());

  for (const edge of checkedNativeGraph.edges) {
    if (edge.observed.outcome !== "resolved") continue;

    const importerKey = filenameKey(root, edge.observed.from);

    if (modulesByFilename.has(importerKey) || stagedByFilename.has(importerKey)) continue;

    const source = framework.sourcesByFilename.get(
      filenameKey(root, edge.observed.resolvedFilename),
    );

    if (!source) continue;

    const appearsInOutput = outputGraph.some((output) => {
      const inputNames = Reflect.ownKeys(output.inputs)
        .filter((key): key is string => typeof key === "string")
        .map((key) =>
          filenameKey(root, sourceMetadataFilename(key, "native", "development output input")),
        );

      return (
        inputNames.includes(importerKey) &&
        output.imports.some(
          (item) =>
            item.external === true &&
            typeof item.path === "string" &&
            item.path === source.moduleURL,
        )
      );
    });

    if (appearsInOutput) rawImporterKeys.add(importerKey);
  }

  for (const importerKey of rawImporterKeys) {
    if (modulesByFilename.has(importerKey)) continue;

    const moduleCallbacks = callbackRowsByImporter.get(importerKey) ?? [];

    const delivered = deliveredSources.get(importerKey);
    const checked = checkedNativeSources.get(importerKey);

    if (
      !delivered ||
      !checked ||
      filenameKey(root, delivered.filename) !== filenameKey(root, checked.filename) ||
      delivered.source !== checked.source ||
      delivered.digest !== checked.digest
    )
      throw new TypeError(
        "Development raw framework importer differs from its checked and delivered captured source",
      );

    const importSpecifiers = developmentSourceImportSpecifiers(
      delivered.filename,
      delivered.source,
    );
    const expectedEdges = checkedNativeGraph.edges.filter(
      (edge) =>
        filenameKey(root, edge.observed.from) === importerKey &&
        edge.observed.outcome === "resolved" &&
        framework.sourcesByFilename.has(filenameKey(root, edge.observed.resolvedFilename)),
    );

    for (const edge of expectedEdges) {
      if (edge.observed.outcome !== "resolved") continue;
      if (!importSpecifiers.includes(edge.observed.specifier)) continue;

      const source = framework.sourcesByFilename.get(
        filenameKey(root, edge.observed.resolvedFilename),
      );

      if (!source) continue;

      const emitted = outputGraph.some((output) => {
        const inputNames = Reflect.ownKeys(output.inputs)
          .filter((key): key is string => typeof key === "string")
          .map((key) =>
            filenameKey(root, sourceMetadataFilename(key, "native", "development output input")),
          );

        return (
          inputNames.includes(importerKey) &&
          output.imports.some(
            (item) =>
              item.external === true &&
              typeof item.path === "string" &&
              item.path === source.moduleURL,
          )
        );
      });

      if (!emitted) continue;

      const matchingCallbacks = moduleCallbacks.filter(
        (row) =>
          row.specifier === edge.observed.specifier &&
          row.resolvedFilename === source.filename &&
          row.resolvedDigest === source.sha256 &&
          row.moduleURL === source.moduleURL &&
          edge.observed.outcome === "resolved" &&
          edge.observed.resolvedFilename === source.filename &&
          edge.observed.resolvedDigest === `sha256-${source.sha256}`,
      );

      if (matchingCallbacks.length !== 1)
        throw new TypeError(
          `Development emitted raw framework import has no exact resolver callback: ${delivered.filename} ${edge.observed.specifier}`,
        );
    }

    for (const row of moduleCallbacks) {
      const selectedEdges = checkedNativeGraph.edges.filter(
        (edge) =>
          filenameKey(root, edge.observed.from) === importerKey &&
          edge.observed.specifier === row.specifier,
      );
      const selectedEdge = selectedEdges.length === 1 ? selectedEdges[0] : undefined;
      const observed = selectedEdge?.observed;
      const source =
        observed?.outcome === "resolved"
          ? framework.sourcesByFilename.get(filenameKey(root, observed.resolvedFilename))
          : undefined;
      const appearsInOutput = outputGraph.some((output) => {
        const inputNames = Reflect.ownKeys(output.inputs)
          .filter((key): key is string => typeof key === "string")
          .map((key) =>
            filenameKey(root, sourceMetadataFilename(key, "native", "development output input")),
          );

        return (
          inputNames.includes(importerKey) &&
          output.imports.some(
            (edge) =>
              edge.external === true &&
              typeof edge.path === "string" &&
              edge.path === row.moduleURL,
          )
        );
      });

      if (
        !importSpecifiers.includes(row.specifier) ||
        !appearsInOutput ||
        observed?.outcome !== "resolved" ||
        !source ||
        source.filename !== row.resolvedFilename ||
        observed.resolvedFilename !== row.resolvedFilename ||
        observed.resolvedDigest !== `sha256-${row.resolvedDigest}` ||
        source.sha256 !== row.resolvedDigest ||
        source.moduleURL !== row.moduleURL
      )
        throw new TypeError(
          `Development raw framework callback does not join its exact checked import and output: ${delivered.filename} ${row.specifier}`,
        );
    }
  }

  return Object.freeze(rows);
}

function developmentSourceImportSpecifiers(filename: string, source: string): readonly string[] {
  return Object.freeze(
    capturedSourceRequests(filename, source).map((request) => request.specifier),
  );
}

function rewriteDevelopmentFrameworkSpecifiers(
  filename: string,
  code: string,
  replacements: ReadonlyMap<string, string>,
): string {
  const parsed = parseSync(filename, code, {
    lang: "js",
    astType: "js",
    range: true,
    sourceType: "module",
  });

  if (parsed.errors.length)
    throw new TypeError(`Captured compiler framework module is invalid: ${filename}`);

  type ImportNode = Extract<
    (typeof parsed.program.body)[number],
    { readonly type: "ImportDeclaration" }
  >;
  const imports = new Map<string, ImportNode[]>();

  for (const item of parsed.program.body) {
    if (item.type !== "ImportDeclaration" || !replacements.has(item.source.value)) continue;
    const rows = imports.get(item.source.value) ?? [];

    rows.push(item);
    imports.set(item.source.value, rows);
  }

  const ranges: {
    readonly start: number;
    readonly end: number;
    readonly replacement: string;
    readonly specifier: string;
  }[] = [];

  for (const [sourceSpecifier, moduleURL] of replacements) {
    const declarations = imports.get(sourceSpecifier) ?? [];

    if (declarations.length !== 1)
      throw new TypeError(
        `Captured compiler framework source must contain one original import for ${sourceSpecifier}: ${filename}`,
      );

    const source = declarations[0]!.source;
    const start = source.start;
    const end = source.end;

    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end <= start ||
      end > code.length
    )
      throw new TypeError(
        `Captured compiler framework import has an invalid source range: ${filename}`,
      );

    ranges.push({ start, end, replacement: JSON.stringify(moduleURL), specifier: sourceSpecifier });
  }

  ranges.sort((left, right) => right.start - left.start);
  let rewritten = code;

  for (const range of ranges) {
    if (range.end > rewritten.length)
      throw new TypeError(`Captured compiler framework rewrite range is invalid: ${filename}`);

    rewritten = rewritten.slice(0, range.start) + range.replacement + rewritten.slice(range.end);
  }

  const verified = parseSync(filename, rewritten, {
    lang: "js",
    astType: "js",
    range: true,
    sourceType: "module",
  });

  if (
    verified.errors.length ||
    [...replacements.keys()].some((specifier) =>
      nativeModuleSpecifiers(filename, rewritten).includes(specifier),
    )
  )
    throw new TypeError(`Captured compiler framework rewrite is invalid: ${filename}`);

  return rewritten;
}

function validateDevelopmentFrameworkImports(
  value: unknown,
  graph: readonly OutputGraphRecord[],
  allowedExternals: readonly string[],
  framework: DevelopmentFrameworkRowsV1,
  root: string,
  nativeFiles: ReadonlyMap<string, Uint8Array>,
  stagedFiles: readonly NativeStagedFileV1[],
  generatedMap: readonly GeneratedNativeArtifactV1[],
): readonly DevelopmentFrameworkImportV1[] {
  const sourceNames = new Set(framework.sourcesByFilename.keys());
  const stagedByPath = new Map(stagedFiles.map((item) => [item.artifactPath, item]));
  const generatedByPath = new Map(generatedMap.map((item) => [item.artifactPath, item]));
  const rows = array(value, "development framework imports").map((item, index) => {
    const label = `development framework imports[${index}]`;
    const row = fields(
      item,
      ["importer", "specifier", "resolvedFilename", "resolvedDigest", "moduleURL"],
      label,
    );
    const importer = nonempty(row.importer, `${label}.importer`);
    const specifier = nonempty(row.specifier, `${label}.specifier`);
    const resolvedFilename = nonempty(row.resolvedFilename, `${label}.resolvedFilename`);
    const resolvedDigest = bareDigest(row.resolvedDigest, `${label}.resolvedDigest`);
    const moduleURL = nonempty(row.moduleURL, `${label}.moduleURL`);
    const importerFilename = sourceMetadataFilename(importer, "native", label);
    const importerKey = filenameKey(root, importerFilename);
    const source = framework.sourcesByFilename.get(filenameKey(root, resolvedFilename));

    if (!source || source.sha256 !== resolvedDigest || source.moduleURL !== moduleURL)
      throw new TypeError(
        `${label} does not identify a captured framework module and canonical URL`,
      );

    if (
      !graph.some((output) => {
        const inputNames = Reflect.ownKeys(output.inputs)
          .filter((key): key is string => typeof key === "string")
          .map((key) => filenameKey(root, sourceMetadataFilename(key, "native", label)));

        return (
          inputNames.includes(importerKey) &&
          output.imports.some((edge) => edge.external === true && edge.path === moduleURL)
        );
      })
    )
      throw new TypeError(`${label} is absent from the final native output graph`);

    return Object.freeze({ importer, specifier, resolvedFilename, resolvedDigest, moduleURL });
  });

  const requestKeys = new Set<string>();

  for (const row of rows) {
    const key = `${filenameKey(root, sourceMetadataFilename(row.importer, "native", "framework importer"))}\u0000${row.specifier}`;

    if (requestKeys.has(key))
      throw new TypeError("Development framework import rows repeat an importer request");

    requestKeys.add(key);
  }

  for (const output of graph) {
    const inputNames = Reflect.ownKeys(output.inputs)
      .filter((key): key is string => typeof key === "string")
      .map((key) =>
        filenameKey(root, sourceMetadataFilename(key, "native", "native output graph input")),
      );

    for (const edge of output.imports) {
      if (
        edge.external !== true ||
        typeof edge.path !== "string" ||
        allowedExternals.includes(edge.path)
      )
        continue;

      const isRelativeStagedSpecifier = edge.path.startsWith("./") || edge.path.startsWith("../");
      const stagedReference = isRelativeStagedSpecifier
        ? outputReference(edge.path, output.path, "native")
        : undefined;

      if (stagedReference !== undefined) {
        const staged = stagedByPath.get(stagedReference);
        const generated = generatedByPath.get(stagedReference);
        const bytes = nativeFiles.get(stagedReference);

        if (
          !staged ||
          !generated ||
          staged.artifactPath !== generated.artifactPath ||
          staged.sourceFilename !== generated.sourceFilename ||
          staged.sha256 !== generated.sha256 ||
          !bytes ||
          digestBytes(bytes) !== staged.sha256 ||
          !sameBytes(bytes, utf8(staged.source))
        )
          throw new TypeError(
            `Development native relative external is not an exact generated staged artifact: ${edge.path}`,
          );

        continue;
      }

      const source = framework.sourcesByUrl.get(edge.path);

      if (!source || !sourceNames.has(filenameKey(root, source.filename)))
        throw new TypeError(
          `Development native output contains an unbound external import: ${edge.path}`,
        );

      if (
        !rows.some(
          (row) =>
            row.moduleURL === edge.path &&
            inputNames.includes(
              filenameKey(
                root,
                sourceMetadataFilename(row.importer, "native", "framework importer"),
              ),
            ),
        )
      )
        throw new TypeError(
          `Development native external has no actual framework resolver row: ${edge.path}`,
        );
    }
  }

  return Object.freeze(rows);
}

function validateDevelopmentNativeGeneratedMap(
  generatedMap: readonly GeneratedNativeArtifactV1[],
  entryPathValue: unknown,
  expectedEntryPathValue: string,
  modules: readonly NativeCompilerModuleV1[],
  stagedFiles: readonly NativeStagedFileV1[],
  graph: readonly OutputGraphRecord[],
  outputDigests: readonly { readonly path: string; readonly sha256: string }[],
  nativeFiles: ReadonlyMap<string, Uint8Array>,
  root: string,
): void {
  const entryPath = relativeArtifactPath(entryPathValue, "development native output entry path");
  const expectedEntryPath = relativeArtifactPath(
    expectedEntryPathValue,
    "expected development native entry path",
  );
  const [entry, plans, bridge] = generatedMap;

  if (generatedMap.length !== 3 || !entry || !plans || !bridge)
    throw new TypeError(
      "Development generated native map must retain entry, plans and bridge rows",
    );

  if (
    entryPath !== expectedEntryPath ||
    entry.artifactPath !== expectedEntryPath ||
    entry.sha256 !== nativeFilesDigest(nativeFiles, entry.artifactPath)
  )
    throw new TypeError(
      "Development generated entry differs from its selected path or captured bytes",
    );

  const output = outputDigests.find((item) => item.path === entryPath);
  const entryOutput = graph.find((item) => item.path === entryPath);

  if (
    !output ||
    output.sha256 !== entry.sha256 ||
    !entryOutput?.entryPoint ||
    filenameKey(
      root,
      sourceMetadataFilename(entryOutput.entryPoint, "native", "development native entry"),
    ) !== filenameKey(root, entry.sourceFilename)
  )
    throw new TypeError(
      "Development generated entry is absent from its exact output graph binding",
    );

  if (
    modules[0]?.filename !== entry.sourceFilename ||
    modules[2]?.filename !== plans.sourceFilename ||
    modules[1]?.filename !== bridge.sourceFilename
  )
    throw new TypeError("Development generated map differs from compiler module order");

  for (const [item, kind] of [
    [plans, "server-plans"],
    [bridge, "native-owner-bridge"],
  ] as const) {
    const staged = stagedFiles.find((row) => row.kind === kind);

    if (
      !staged ||
      staged.artifactPath !== item.artifactPath ||
      staged.sourceFilename !== item.sourceFilename ||
      staged.sha256 !== item.sha256 ||
      item.sha256 !== nativeFilesDigest(nativeFiles, item.artifactPath)
    )
      throw new TypeError(`Development generated ${kind} mapping differs from staged bytes`);
  }
}

function assertTargetPair(
  targets: NativeClosureOutputCaptureContextV1["targets"],
  expectedBuildIdentity: string,
): void {
  if (targets.server.target !== "server" || targets.resume.target !== "resume")
    throw new TypeError("Output capture requires the selected server/resume target pair");

  if (
    targets.server.buildIdentity !== targets.resume.buildIdentity ||
    targets.server.buildIdentity !== expectedBuildIdentity ||
    targets.server.buildIdentity.length === 0 ||
    targets.server.projectRoot.constructorPath !== targets.resume.projectRoot.constructorPath
  )
    throw new TypeError("Output capture target pair has inconsistent identity or constructor root");

  const graphVersions = [
    targets.server.checked.resolverGraph.version,
    targets.server.checked.nativeRequestGraph.graph.version,
    targets.server.delivered.resolverGraph.version,
    targets.resume.checked.resolverGraph.version,
    targets.resume.delivered.resolverGraph.version,
  ];

  const graphVersion = graphVersions[0];

  if (
    (graphVersion !== 1 && graphVersion !== 2) ||
    graphVersions.some((version) => version !== graphVersion)
  )
    throw new TypeError("Native output capture requires one complete resolver graph cohort");
}

function readNativeStagedFiles(value: unknown): readonly NativeStagedFileV1[] {
  return array(value, "native staged files").map((item, index) => {
    const row = fields(
      item,
      ["kind", "sourceFilename", "artifactPath", "source", "sha256"],
      `native staged files[${index}]`,
    );
    const kind = nonempty(row.kind, `native staged files[${index}].kind`);

    if (
      ![
        "server-plans",
        "native-owner-bridge",
        "trusted-runtime-source",
        "trusted-package-manifest",
      ].includes(kind)
    )
      throw new TypeError(`Native staged file has an unsupported kind: ${kind}`);

    return Object.freeze({
      kind,
      sourceFilename: nonempty(row.sourceFilename, `native staged files[${index}].sourceFilename`),
      artifactPath: capturePath(row.artifactPath, `native staged files[${index}].artifactPath`),
      source: text(row.source, `native staged files[${index}].source`),
      sha256: bareDigest(row.sha256, `native staged files[${index}].sha256`),
    });
  });
}

function readNativeCompilerModules(value: unknown): readonly NativeCompilerModuleV1[] {
  return array(value, "native compiler modules").map((item, index) => {
    const row = fields(item, ["filename", "code"], `native compiler modules[${index}]`);
    const filename = nonempty(row.filename, `native compiler modules[${index}].filename`);
    const code = text(row.code, `native compiler modules[${index}].code`);

    inspectNativeModule(filename, code);

    return Object.freeze({ filename, code });
  });
}

function readBrowserCompilerModules(value: unknown): readonly BrowserCompilerModuleV1[] {
  return array(value, "browser compiler modules").map((item, index) => {
    const row = fields(item, ["target", "filename", "code"], `browser compiler modules[${index}]`);
    const target = row.target;

    if (target !== "browser" && target !== "resume")
      throw new TypeError(`Browser compiler modules[${index}].target is invalid`);

    const filename = nonempty(row.filename, `browser compiler modules[${index}].filename`);
    const code = text(row.code, `browser compiler modules[${index}].code`);

    return Object.freeze({ target, filename, code });
  });
}

function readGeneratedNativeArtifactMap(
  value: unknown,
  paired = false,
): readonly GeneratedNativeArtifactV1[] {
  const rows = array(value, "generated native artifact map").map((item, index) => {
    const row = fields(
      item,
      ["sourceFilename", "artifactPath", "sha256"],
      `generated native artifact map[${index}]`,
    );

    return Object.freeze({
      sourceFilename: nonempty(
        row.sourceFilename,
        `generated native artifact map[${index}].sourceFilename`,
      ),
      artifactPath: capturePath(
        row.artifactPath,
        `generated native artifact map[${index}].artifactPath`,
      ),
      sha256: bareDigest(row.sha256, `generated native artifact map[${index}].sha256`),
    });
  });

  if (rows.length !== (paired ? 4 : 3))
    throw new TypeError("Generated native artifact map does not retain its exact selected roles");

  return Object.freeze(rows);
}

function readBrowserStagedFiles(value: unknown): readonly {
  readonly kind: "stylesheet";
  readonly artifactPath: string;
  readonly sha256: string;
}[] {
  return array(value, "browser staged files").map((item, index) => {
    const row = fields(item, ["kind", "artifactPath", "sha256"], `browser staged files[${index}]`);

    if (row.kind !== "stylesheet")
      throw new TypeError(`Browser staged files[${index}] is not a stylesheet`);

    return Object.freeze({
      kind: "stylesheet",
      artifactPath: assetPath(row.artifactPath, `browser staged files[${index}].artifactPath`),
      sha256: bareDigest(row.sha256, `browser staged files[${index}].sha256`),
    });
  });
}

function readOutputDigests(
  value: unknown,
  label: string,
  target: OutputTarget,
): readonly { readonly path: string; readonly sha256: string }[] {
  const output = array(value, label).map((item, index) => {
    const row = fields(item, ["path", "sha256"], `${label}[${index}]`);

    return Object.freeze({
      path: outputArtifactPath(row.path, target, `${label}[${index}].path`),
      sha256: bareDigest(row.sha256, `${label}[${index}].sha256`),
    });
  });

  assertSortedUnique(
    output.map((item) => item.path),
    label,
  );

  return Object.freeze(output);
}

function readOutputGraph(
  value: unknown,
  label: string,
  target: OutputTarget,
): readonly OutputGraphRecord[] {
  return Object.freeze(
    array(value, label).map((item, index) => {
      const candidate = asData(item, `${label}[${index}]`);
      const hasEntryPoint = Object.hasOwn(candidate, "entryPoint");
      const row = fields(
        candidate,
        hasEntryPoint ? ["path", "entryPoint", "imports", "inputs"] : ["path", "imports", "inputs"],
        `${label}[${index}]`,
      );
      const path = outputArtifactPath(row.path, target, `${label}[${index}].path`);
      const entryPoint = hasEntryPoint
        ? nonempty(row.entryPoint, `${label}[${index}].entryPoint`)
        : undefined;
      const imports = array(row.imports, `${label}[${index}].imports`).map((edge, edgeIndex) =>
        jsonObject(edge, `${label}[${index}].imports[${edgeIndex}]`),
      );
      const inputs = jsonObject(row.inputs, `${label}[${index}].inputs`);

      return Object.freeze({
        path,
        ...(entryPoint === undefined ? {} : { entryPoint }),
        imports: Object.freeze(imports),
        inputs,
      });
    }),
  );
}

function validateNativeFiles(
  nativeFiles: ReadonlyMap<string, Uint8Array>,
  value: unknown,
  graph: readonly OutputGraphRecord[],
  outputDigests: readonly { readonly path: string; readonly sha256: string }[],
  stagedFiles: readonly NativeStagedFileV1[],
  nonOutputMetadataPaths: readonly string[] = [evidencePath],
): void {
  if (!(nativeFiles instanceof Map) && typeof nativeFiles.get !== "function")
    throw new TypeError("Native captured files must be a read-only byte map");

  const pins = array(value, "native file byte pins").map((item, index) => {
    const row = fields(item, ["path", "sha256"], `native file byte pins[${index}]`);
    const path = capturePath(row.path, `native file byte pins[${index}].path`);
    const sha256 = bareDigest(row.sha256, `native file byte pins[${index}].sha256`);
    const bytes = nativeFiles.get(path);

    if (!(bytes instanceof Uint8Array) || digestBytes(bytes) !== sha256)
      throw new TypeError(`Native byte pin differs from its captured bytes: ${path}`);

    return Object.freeze({ path, sha256 });
  });

  assertSortedUnique(
    pins.map((item) => item.path),
    "native file byte pins",
  );

  const metadata = new Set(nonOutputMetadataPaths);

  if (
    metadata.size !== nonOutputMetadataPaths.length ||
    nativeFiles.size !== pins.length + metadata.size ||
    [...metadata].some((path) => !nativeFiles.has(path)) ||
    pins.some((item) => metadata.has(item.path))
  )
    throw new TypeError(
      "Native output byte pins must cover every captured file except declared metadata",
    );

  const outputs = new Map(outputDigests.map((item) => [item.path, item.sha256]));
  const graphPaths = new Set(graph.map((item) => item.path));

  if (outputs.size !== graphPaths.size || [...graphPaths].some((path) => !outputs.has(path)))
    throw new TypeError("Native output byte pins must cover exactly the Bun output graph");

  for (const row of outputDigests) {
    const bytes = nativeFiles.get(row.path);

    if (!(bytes instanceof Uint8Array) || digestBytes(bytes) !== row.sha256)
      throw new TypeError(`Native compiler output digest differs from captured bytes: ${row.path}`);
  }

  const stagedPaths = new Set<string>();

  for (const row of stagedFiles) {
    if (stagedPaths.has(row.artifactPath))
      throw new TypeError("Native staged artifacts repeat a path");

    if (graphPaths.has(row.artifactPath))
      throw new TypeError("Native staged artifact collides with a Bun output path");

    stagedPaths.add(row.artifactPath);
    const bytes = nativeFiles.get(row.artifactPath);

    if (
      !(bytes instanceof Uint8Array) ||
      digestBytes(bytes) !== row.sha256 ||
      !sameBytes(bytes, utf8(row.source))
    )
      throw new TypeError(
        `Native staged source differs from its captured artifact bytes: ${row.artifactPath}`,
      );
  }

  const explained = new Set([...graphPaths, ...stagedPaths]);

  if (explained.size !== pins.length || pins.some((item) => !explained.has(item.path)))
    throw new TypeError(
      "Native output graph and staged files do not explain the exact captured native inventory",
    );
}

async function validateBrowserFiles(
  browserFiles: ReadonlyMap<string, Blob>,
  hosting: Pick<HostingRecordV1 | HostingRecordV2 | HostingRecordV3, "assets">,
  value: unknown,
  outputDigests: readonly { readonly path: string; readonly sha256: string }[],
  stagedFiles: readonly {
    readonly kind: "stylesheet";
    readonly artifactPath: string;
    readonly sha256: string;
  }[],
): Promise<void> {
  const capturedAssets = array(value, "browser output asset inventory").map((item, index) => {
    const row = fields(
      item,
      ["path", "sha256", "contentType"],
      `browser output asset inventory[${index}]`,
    );

    return Object.freeze({
      path: assetPath(row.path, `browser output asset inventory[${index}].path`),
      sha256: bareDigest(row.sha256, `browser output asset inventory[${index}].sha256`),
      contentType: nonempty(
        row.contentType,
        `browser output asset inventory[${index}].contentType`,
      ),
    });
  });

  assertSameData(capturedAssets, hosting.assets, "browser output and Hosting asset inventories");
  const assets = new Map(hosting.assets.map((item) => [item.path, item]));

  if (assets.size !== hosting.assets.length || browserFiles.size !== assets.size)
    throw new TypeError("Browser files and Hosting asset inventory have different paths");

  for (const [path, blob] of browserFiles) {
    const asset = assets.get(path);

    if (
      !asset ||
      !(blob instanceof Blob) ||
      !path.startsWith("/assets/") ||
      digestBytes(new Uint8Array(await blob.arrayBuffer())) !== asset.sha256
    )
      throw new TypeError(
        `Browser file differs from the selected Hosting asset inventory: ${path}`,
      );
  }

  for (const output of outputDigests) {
    const blob = browserFiles.get(output.path);

    if (!blob || digestBytes(new Uint8Array(await blob.arrayBuffer())) !== output.sha256)
      throw new TypeError(
        `Browser compiler output digest differs from captured bytes: ${output.path}`,
      );
  }

  const outputByPath = new Map(outputDigests.map((item) => [item.path, item.sha256]));

  if (
    outputByPath.size !== outputDigests.length ||
    outputByPath.size !== browserFiles.size ||
    [...browserFiles.keys()].some((path) => !outputByPath.has(path))
  )
    throw new TypeError("Browser output digests do not cover the exact captured asset inventory");

  const staged = new Set<string>();

  for (const item of stagedFiles) {
    if (staged.has(item.artifactPath) || outputByPath.get(item.artifactPath) !== item.sha256)
      throw new TypeError("Browser staged stylesheet differs from its pinned output");

    staged.add(item.artifactPath);
  }
}

function validateNativeTargetSources(
  modules: readonly NativeCompilerModuleV1[],
  generatedMap: readonly GeneratedNativeArtifactV1[],
  stagedFiles: readonly NativeStagedFileV1[],
  sources: ReadonlyMap<string, SourceRecord>,
  checkedSources: ReadonlyMap<string, SourceRecord>,
  root: string,
): void {
  if (modules.length !== 3)
    throw new TypeError("Native compiler capture must retain entry, bridge and plans modules");

  const expected = [
    generatedMap[0]!.sourceFilename,
    generatedMap[2]!.sourceFilename,
    generatedMap[1]!.sourceFilename,
  ];

  for (let index = 0; index < modules.length; index++) {
    const module = modules[index]!;

    if (filenameKey(root, module.filename) !== filenameKey(root, expected[index]!))
      throw new TypeError("Native generated compiler module order differs from its artifact map");

    const key = filenameKey(root, module.filename);
    const delivered = sources.get(key);
    const checked = checkedSources.get(key);

    if (
      !delivered ||
      !checked ||
      delivered.source !== checked.source ||
      delivered.digest !== checked.digest
    )
      throw new TypeError(
        `Native compiler module is absent from the delivered resolver source graph: ${module.filename}`,
      );
  }

  const plan = stagedFiles.find((item) => item.kind === "server-plans");
  const bridge = stagedFiles.find((item) => item.kind === "native-owner-bridge");

  if (
    !plan ||
    !bridge ||
    plan.sourceFilename !== modules[2]!.filename ||
    bridge.sourceFilename !== modules[1]!.filename
  )
    throw new TypeError(
      "Native compiler and staged plans/bridge sources do not share exact filenames",
    );
}

function validateDevelopmentNativeTargetSources(
  modules: readonly NativeCompilerModuleV1[],
  generatedMap: readonly GeneratedNativeArtifactV1[],
  stagedFiles: readonly NativeStagedFileV1[],
  sources: ReadonlyMap<string, SourceRecord>,
  checkedSources: ReadonlyMap<string, SourceRecord>,
  root: string,
): void {
  if (modules.length < 3)
    throw new TypeError(
      "Development native compiler capture must retain entry, bridge and plans modules",
    );

  validateNativeTargetSources(
    modules.slice(0, 3),
    generatedMap,
    stagedFiles,
    sources,
    checkedSources,
    root,
  );

  const seen = new Set<string>();

  for (const module of modules) {
    const key = filenameKey(root, module.filename);

    if (seen.has(key))
      throw new TypeError(
        `Development native compiler capture repeats a canonical module path: ${module.filename}`,
      );

    seen.add(key);

    const delivered = sources.get(key);
    const checked = checkedSources.get(key);

    if (
      !delivered ||
      !checked ||
      delivered.source !== checked.source ||
      delivered.digest !== checked.digest
    )
      throw new TypeError(
        `Development compiler module is absent from the delivered resolver source graph: ${module.filename}`,
      );
  }
}

function validateBrowserTargetSources(
  modules: readonly BrowserCompilerModuleV1[],
  sources: ReadonlyMap<string, SourceRecord>,
  checkedSources: ReadonlyMap<string, SourceRecord>,
  root: string,
): void {
  if (modules.length === 0) throw new TypeError("Browser compiler capture cannot be empty");

  for (const module of modules) {
    const key = filenameKey(root, module.filename);
    const source = sources.get(key);
    const checked = checkedSources.get(key);

    if (!source || !checked || source.source !== checked.source || source.digest !== checked.digest)
      throw new TypeError(
        `Browser delivered source differs from its checked input: ${module.filename}`,
      );
  }
}

function validateOutputGraphRelations(
  graph: readonly OutputGraphRecord[],
  sources: ReadonlyMap<string, SourceRecord>,
  root: string,
  label: string,
  target: OutputTarget,
  joint?: Readonly<{
    emission: NativeSourceEmissionSnapshotV1;
    staticSources: ReadonlyMap<string, SourceRecord>;
  }>,
): void {
  const outputs = new Set(graph.map((item) => item.path));
  const identities = joint ? nativeJointIdentityIndex(joint.emission, root) : undefined;
  const selectedInput = (metadata: string): { key: string; present: boolean } => {
    const filename = sourceMetadataFilename(metadata, target, label);

    if (!identities) {
      if (
        target === "native" &&
        (metadata.startsWith("hesperia-native-request-") ||
          metadata.startsWith("hesperia-native-static-"))
      )
        throw new TypeError(`${label} output graph has an unselected joint role namespace`);

      const key = filenameKey(root, filename);

      return { key, present: sources.has(key) };
    }

    const identity = identities.get(filenameKey(root, filename));

    if (!identity || !metadata.startsWith(identity.original.namespace + ":"))
      throw new TypeError(`${label} output graph has an unknown role-owned input`);

    const source = filenameKey(root, identity.original.filename);
    const selectedSources =
      identity.role === "static-provider-input" ? joint!.staticSources : sources;

    return { key: identity.role + "\0" + source, present: selectedSources.has(source) };
  };

  for (const output of graph) {
    const inputPaths = Reflect.ownKeys(output.inputs);
    const inputKeys = inputPaths.map((key) =>
      typeof key === "string" ? selectedInput(key).key : undefined,
    );

    if (new Set(inputKeys).size !== inputKeys.length)
      throw new TypeError(
        `${label} output graph repeats a canonical captured input path: ${output.path}`,
      );

    if (inputPaths.some((key) => typeof key !== "string" || !selectedInput(key).present))
      throw new TypeError(
        `${label} output graph names an input absent from its final delivered source graph: ${output.path}`,
      );

    if (output.entryPoint && !selectedInput(output.entryPoint).present)
      throw new TypeError(
        `${label} output graph entry point is absent from its final delivered source graph: ${output.path}`,
      );

    for (const imported of output.imports) {
      const path = imported.path;
      const external = imported.external;

      if (typeof path !== "string")
        throw new TypeError(`${label} output import has no retained path`);

      if (external === false) {
        const targetPath = outputReference(path, output.path, target);

        if (!targetPath || !outputs.has(targetPath))
          throw new TypeError(
            `${label} output import does not identify another captured output: ${output.path} -> ${path}`,
          );
      } else if (external !== undefined && typeof external !== "boolean")
        throw new TypeError(`${label} output import external marker must be boolean`);
    }
  }
}

const nativeGraphBridgeFailures = new WeakMap<
  TypeError,
  ReturnType<typeof captureGraphBridgeFailure>
>();

/** Read bounded evidence retained against this verifier's original refusal. @internal */
export function readNativeGraphBridgeFailure(error: unknown) {
  return error instanceof TypeError ? nativeGraphBridgeFailures.get(error) : undefined;
}

function captureGraphBridgeFailure(
  graph: readonly OutputGraphRecord[],
  bridge: NativeStagedFileV1,
  specifier: string,
  root: string,
  deliveredRequests: number,
  final: NativeSourceEmissionPhaseV1,
  nativeFiles: ReadonlyMap<string, Uint8Array>,
) {
  const leaf = posix.basename(bridge.artifactPath);
  const relevant = (value: unknown): value is string =>
    typeof value === "string" &&
    (value === specifier ||
      posix.basename(value.replaceAll("\\", "/").split(/[?#]/u, 1)[0]!) === leaf);
  const label = (value: unknown) => {
    if (typeof value !== "string") return null;

    if (
      value.length <= 144 &&
      ((value === specifier &&
        /^[\w-]+$/u.test(value.slice("hesperia:native-graph-bridge:".length))) ||
        (/^[\w./-]+$/u.test(value) && !value.startsWith("/") && !value.startsWith("../")) ||
        /^(?:\.\.\/)+__hesperia_native_owner_v1\.mjs$/u.test(value))
    )
      return value;

    return { sha256: createHash("sha256").update(value).digest("hex") };
  };
  const sourceLabel = (value: string) =>
    value ? label(posix.relative(filenameKey(root, root), filenameKey(root, value))) : null;
  const callbacks = { count: 0, rows: [] as unknown[][] };
  const metadata = { count: 0, rows: [] as unknown[][] };
  const outputGraph = { count: 0, rows: [] as unknown[][] };
  const add = (summary: typeof metadata, makeRow: () => unknown[]) => {
    summary.count++;

    if (summary.rows.length < 2) summary.rows.push(makeRow());
  };

  for (const request of final.requests) {
    if (request.specifier !== specifier && !relevant(request.returned?.path)) continue;

    add(callbacks, () => {
      const importer = request.importer;
      const load = importer
        ? final.loads.find(
            (item) =>
              item.namespace === request.namespace &&
              filenameKey(root, item.filename) === filenameKey(root, importer),
          )
        : undefined;

      return [
        label(request.specifier),
        sourceLabel(importer),
        label(request.namespace),
        label(request.kind),
        request.selection?.kind === "resolved" ? sourceLabel(request.selection.filename) : null,
        label(request.returned?.path),
        request.returned?.external ?? null,
        load ? [sourceLabel(load.filename), label(load.loader), load.sha256] : null,
      ];
    });
  }

  const outputs = final.metafile.outputs;

  if (outputs && typeof outputs === "object") {
    for (const name in outputs) {
      if (!Object.hasOwn(outputs, name)) continue;

      const output = (outputs as Data)[name];

      if (!output || typeof output !== "object") continue;

      const imports = (output as Data).imports;

      if (!Array.isArray(imports)) continue;

      for (const value of imports) {
        if (!value || typeof value !== "object") continue;

        const { path, external, kind } = value as Data;

        if (!relevant(path)) continue;

        add(metadata, () => [
          label(name),
          label(path),
          typeof external === "boolean" ? external : null,
          label(kind),
        ]);
      }
    }
  }

  for (const output of graph) {
    for (const item of output.imports) {
      const { path, external, kind } = item;

      if (!relevant(path)) continue;

      add(outputGraph, () => [
        label(output.path),
        label(path),
        typeof external === "boolean" ? external : null,
        label(kind),
        label(outputReference(path, output.path, "native")),
      ]);
    }
  }

  const candidates: { path: string; sha256: string; size: number }[] = [];
  let missing = 0;
  let limited = 0;
  let bytesSelected = 0;

  for (const output of final.outputs) {
    if (!/\.[cm]?js$/u.test(output.path)) continue;

    const bytes = nativeFiles.get(output.path);

    if (!bytes) {
      missing++;
      continue;
    }

    if (
      output.path.length > 512 ||
      candidates.length >= 24 ||
      bytesSelected + bytes.byteLength > 8 * 1024 * 1024
    ) {
      limited++;
      continue;
    }

    bytesSelected += bytes.byteLength;
    candidates.push({ path: output.path, sha256: output.sha256, size: bytes.byteLength });
  }

  return {
    trace: {
      captureBytes: nativeFiles.get(evidencePath)?.byteLength ?? null,
      bridge: [label(bridge.artifactPath), bridge.sha256],
      deliveredRequests,
      callbacks,
      metadata,
      outputGraph,
    },
    alias: specifier.length <= 144 ? specifier : null,
    bridgeLeaf: leaf.length <= 144 ? leaf : null,
    emitted: { candidates, missing, limited },
  };
}

function hasBunHonoEmittedGraphBridge(
  graph: readonly OutputGraphRecord[],
  emitted: NativeSourceEmissionSnapshotV1,
  nativeFiles: ReadonlyMap<string, Uint8Array>,
  delivered: NativeFinalServerClosureV2["delivered"]["resolverGraph"],
  requests: readonly NativeFinalServerClosureV2["delivered"]["resolverGraph"]["edges"][number][],
  bridge: NativeStagedFileV1,
  specifier: string,
  root: string,
): boolean {
  if (
    delivered.policy.binding.descriptorIdentity !== "hesperia.target/bun-hono/1" ||
    delivered.policy.binding.declaration.runtime !== "bun" ||
    emitted.invocation.runtime !== "bun" ||
    emitted.invocation.target !== "bun" ||
    emitted.invocation.entrypoints !== undefined ||
    emitted.selection !== undefined ||
    emitted.staticProvider !== undefined
  )
    return false;

  const bridgeLeaf = posix.basename(bridge.artifactPath);

  if (
    graph.some((output) =>
      output.imports.some(
        ({ path }) =>
          typeof path === "string" &&
          (path === specifier || posix.basename(path.replaceAll("\\", "/")) === bridgeLeaf),
      ),
    )
  )
    return false;

  const entry = filenameKey(root, emitted.invocation.entrypoint);
  const originals = new Map(
    emitted.originals.map((original) => [filenameKey(root, original.filename), original]),
  );
  const ownerOf = nativeSourceEmissionRequestOwners(root, emitted.final, false, (filename) =>
    originals.get(filenameKey(root, filename)),
  );
  const requesters = new Set<string>();
  const bridgeImport = "./" + bridge.artifactPath;

  for (const request of emitted.final.requests) {
    if (
      request.specifier !== specifier ||
      request.kind !== "import-statement" ||
      !request.importer ||
      request.selection?.kind !== "resolved" ||
      request.returned?.external !== true ||
      request.returned.path !== bridgeImport ||
      Object.hasOwn(request.returned, "namespace")
    )
      continue;

    const importer = filenameKey(root, request.importer);

    if (
      importer === entry ||
      !requests.some(
        (edge) =>
          filenameKey(root, edge.observed.from) === importer &&
          JSON.stringify(edge.result) === JSON.stringify(request.selection),
      )
    )
      continue;

    const owner = ownerOf(request);

    if (owner.origin === "compiler" && owner.namespace === "hesperia-native-compiled")
      requesters.add(importer);
  }

  if (requesters.size === 0) return false;

  const outputs = new Map(emitted.final.outputs.map((output) => [output.path, output]));
  let remainingBytes = 8 * 1024 * 1024;

  // The generated entry also imports the bridge. Its import cannot prove a compiler Graph edge.
  for (const output of graph) {
    if (!/\.[cm]?js$/u.test(output.path)) continue;

    const sources = Object.entries(output.inputs).map(([metadata, value]) => ({
      filename: filenameKey(
        root,
        sourceMetadataFilename(metadata, "native", "Bun Graph bridge output importer"),
      ),
      compiled: metadata.startsWith("hesperia-native-compiled:"),
      bytes: asData(value, "Bun Graph bridge output contributor").bytesInOutput,
    }));

    if (
      sources.some((source) => source.filename === entry) ||
      !sources.some(
        (source) =>
          source.compiled &&
          typeof source.bytes === "number" &&
          source.bytes > 0 &&
          requesters.has(source.filename),
      )
    )
      continue;

    const captured = outputs.get(output.path);
    const actual = nativeFiles.get(output.path);

    if (!captured || !actual || actual.byteLength > remainingBytes) continue;

    remainingBytes -= actual.byteLength;

    if (
      digestBytes(actual) !== captured.sha256 ||
      !sameBytes(actual, sourceEmissionDecodeBase64(captured.bytes, "Bun Graph bridge output"))
    )
      continue;

    const source = decodeUtf8(actual, "Bun Graph bridge output");

    if (
      capturedSourceRequests(output.path, source).some(
        (item) =>
          item.kind === "import-statement" &&
          item.specifier === bridgeImport &&
          outputReference(item.specifier, output.path, "native") === bridge.artifactPath,
      )
    )
      return true;
  }

  return false;
}

function validateNativeGraphBridgeOutput(
  graph: readonly OutputGraphRecord[],
  modules: readonly NativeCompilerModuleV1[],
  stagedFiles: readonly NativeStagedFileV1[],
  deliveredGraph: NativeFinalServerClosureV2["delivered"]["resolverGraph"],
  buildIdentity: string,
  root: string,
  diagnostic?: {
    readonly emission: NativeSourceEmissionSnapshotV1;
    readonly nativeFiles: ReadonlyMap<string, Uint8Array>;
  },
): void {
  const specifier = `hesperia:native-graph-bridge:${buildIdentity}`;
  const bridges = stagedFiles.filter((item) => item.kind === "native-owner-bridge");

  if (bridges.length !== 1)
    throw new TypeError("Native output must retain one staged graph bridge");

  const bridge = bridges[0]!;
  const bridgeKey = filenameKey(root, bridge.sourceFilename);
  const compilerImports = modules
    .filter((module) => nativeModuleSpecifiers(module.filename, module.code).includes(specifier))
    .map((module) => filenameKey(root, module.filename));
  const requests = deliveredGraph.edges.filter((edge) => edge.observed.specifier === specifier);

  for (const edge of requests) {
    if (
      edge.observed.outcome !== "resolved" ||
      filenameKey(root, edge.observed.resolvedFilename) !== bridgeKey
    )
      throw new TypeError(
        "A delivered native Graph bridge request does not select the staged bridge source",
      );
  }

  if (
    compilerImports.some(
      (filename) => !requests.some((edge) => filenameKey(root, edge.observed.from) === filename),
    )
  )
    throw new TypeError(
      "An original generated Graph bridge import is absent from the delivered native resolver graph",
    );

  if (requests.length === 0) return;

  const externalized = graph.some((output) =>
    output.imports.some(
      (item) =>
        item.external === true &&
        typeof item.path === "string" &&
        outputReference(item.path, output.path, "native") === bridge.artifactPath,
    ),
  );

  if (externalized) return;

  if (diagnostic) {
    try {
      if (
        hasBunHonoEmittedGraphBridge(
          graph,
          diagnostic.emission,
          diagnostic.nativeFiles,
          deliveredGraph,
          requests,
          bridge,
          specifier,
          root,
        )
      )
        return;
    } catch {
      // Keep the original refusal when the emitted evidence cannot be verified.
    }
  }

  const refusal = new TypeError(
    "A delivered native Graph bridge request is absent from the captured external output graph",
  );

  if (diagnostic) {
    try {
      nativeGraphBridgeFailures.set(
        refusal,
        captureGraphBridgeFailure(
          graph,
          bridge,
          specifier,
          root,
          requests.length,
          diagnostic.emission.final,
          diagnostic.nativeFiles,
        ),
      );
    } catch {
      // Preserve the original verifier refusal if diagnostic capture fails.
    }
  }

  throw refusal;
}

function validateRuntimeRedirections(
  value: unknown,
  modules: readonly NativeCompilerModuleV1[],
  stagedFiles: readonly NativeStagedFileV1[],
  generatedMap: readonly GeneratedNativeArtifactV1[],
  framework: VerifiedNativeFrameworkCaptureV1,
  nativeBootstrapCapture: NativeBootstrapCaptureV1,
  nativeFiles: ReadonlyMap<string, Uint8Array>,
  generatedImports: readonly (readonly [string, string])[],
  server: NativeFinalServerClosureV2,
  projectRoot: string,
): {
  readonly redirections: readonly CompilerRuntimeRedirectionV1[];
  readonly ownerRequest: NativeOwnerBridgeRequestV1;
} {
  const bridge = stagedFiles.find((item) => item.kind === "native-owner-bridge");
  const plans = stagedFiles.find((item) => item.kind === "server-plans");
  const runtime = stagedFiles.find(
    (item) => item.kind === "trusted-runtime-source" && item.artifactPath === framework.runtimePath,
  );

  if (!bridge || !plans || !runtime || framework.bridgePath !== bridge.artifactPath)
    throw new TypeError(
      "Native runtime redirection is missing its installed runtime, bridge or plans artifact",
    );

  const bridgeModule = modules.find((item) => item.filename === bridge.sourceFilename);
  const planModule = modules.find((item) => item.filename === plans.sourceFilename);

  if (
    !bridgeModule ||
    !planModule ||
    bridge.artifactPath !== generatedMap[2]!.artifactPath ||
    plans.artifactPath !== generatedMap[1]!.artifactPath
  )
    throw new TypeError("Native runtime redirect rows do not identify the mapped compiler modules");

  const ownerRequest = reconstructNativeOwnerBridgeRequest(
    modules,
    stagedFiles,
    framework,
    nativeFiles,
    nativeBootstrapCapture,
    server,
    projectRoot,
  );

  const captured = array(value, "native compiler runtime redirections").map((item, index) => {
    const row = fields(
      item,
      [
        "compilerFilename",
        "artifactPath",
        "sourceSpecifier",
        "redirectedSpecifier",
        "runtimeFilename",
        "runtimeArtifactPath",
      ],
      `native compiler runtime redirections[${index}]`,
    );

    return Object.freeze({
      compilerFilename: nonempty(
        row.compilerFilename,
        `native compiler runtime redirections[${index}].compilerFilename`,
      ),
      artifactPath: capturePath(
        row.artifactPath,
        `native compiler runtime redirections[${index}].artifactPath`,
      ),
      sourceSpecifier: nonempty(
        row.sourceSpecifier,
        `native compiler runtime redirections[${index}].sourceSpecifier`,
      ),
      redirectedSpecifier: nonempty(
        row.redirectedSpecifier,
        `native compiler runtime redirections[${index}].redirectedSpecifier`,
      ),
      runtimeFilename: nonempty(
        row.runtimeFilename,
        `native compiler runtime redirections[${index}].runtimeFilename`,
      ),
      runtimeArtifactPath: capturePath(
        row.runtimeArtifactPath,
        `native compiler runtime redirections[${index}].runtimeArtifactPath`,
      ),
    });
  });

  if (captured.length !== 2 || captured[0]!.sourceSpecifier !== captured[1]!.sourceSpecifier)
    throw new TypeError(
      "Native compiler Runtime redirections must share one selected source specifier",
    );

  const sourceSpecifier = captured[0]!.sourceSpecifier;
  const runtimeAliases = generatedImports.filter(([specifier]) => specifier === sourceSpecifier);

  if (
    runtimeAliases.length !== 1 ||
    filenameKey(projectRoot, runtimeAliases[0]![1]) !==
      filenameKey(projectRoot, runtime.sourceFilename)
  )
    throw new TypeError(
      "Native delivered generated import does not resolve the selected Runtime source",
    );

  const expected = Object.freeze([
    expectedRedirection(
      bridgeModule,
      bridge.artifactPath,
      runtime,
      framework.runtimePath,
      sourceSpecifier,
    ),
    expectedRedirection(
      planModule,
      plans.artifactPath,
      runtime,
      framework.runtimePath,
      sourceSpecifier,
    ),
  ]);

  assertSameData(captured, expected, "native compiler runtime redirections");

  for (const [index, module] of [bridgeModule, planModule].entries()) {
    const staged = index === 0 ? bridge : plans;
    const expectedSpecifier = expected[index]!.redirectedSpecifier;
    let rewritten = rewriteRuntimeSpecifier(
      module.filename,
      module.code,
      expected[index]!.sourceSpecifier,
      expectedSpecifier,
    );

    if (module.filename === ownerRequest.bridgeFilename) {
      const ownerRedirectSpecifier = relativeNativeArtifactSpecifier(
        staged.artifactPath,
        ownerRequest.ownerArtifactPath,
      );

      rewritten = rewriteNativeOwnerSpecifier(
        module.filename,
        rewritten,
        ownerRequest.originalSpecifier,
        ownerRedirectSpecifier,
      );
      assertNativeModuleSpecifierRewrite(
        module.filename,
        module.code,
        rewritten,
        expected[index]!.sourceSpecifier,
        expectedSpecifier,
        ownerRequest.originalSpecifier,
        ownerRedirectSpecifier,
      );
    } else
      assertNativeModuleSpecifierRewrite(
        module.filename,
        module.code,
        rewritten,
        expected[index]!.sourceSpecifier,
        expectedSpecifier,
      );

    if (rewritten !== staged.source)
      throw new TypeError(
        `Staged native compiler source differs from its exact import rewrites: ${staged.artifactPath}`,
      );

    const capturedBytes = nativeFiles.get(staged.artifactPath);

    if (!capturedBytes || !sameBytes(capturedBytes, utf8(rewritten)))
      throw new TypeError(
        `Staged native import rewrites differ from captured bytes: ${staged.artifactPath}`,
      );
  }

  return Object.freeze({ redirections: expected, ownerRequest });
}

function expectedRedirection(
  module: NativeCompilerModuleV1,
  artifactPath: string,
  runtime: NativeStagedFileV1,
  runtimeArtifactPath: string,
  sourceSpecifier: string,
): CompilerRuntimeRedirectionV1 {
  const relativePath = posix.relative(posix.dirname(artifactPath), runtimeArtifactPath);
  const redirectedSpecifier = relativePath.startsWith(".") ? relativePath : `./${relativePath}`;

  return Object.freeze({
    compilerFilename: module.filename,
    artifactPath,
    sourceSpecifier,
    redirectedSpecifier,
    runtimeFilename: runtime.sourceFilename,
    runtimeArtifactPath,
  });
}

function reconstructNativeOwnerBridgeRequest(
  modules: readonly NativeCompilerModuleV1[],
  stagedFiles: readonly NativeStagedFileV1[],
  framework: VerifiedNativeFrameworkCaptureV1,
  nativeFiles: ReadonlyMap<string, Uint8Array>,
  capture: NativeBootstrapCaptureV1,
  server: NativeFinalServerClosureV2,
  root: string,
): NativeOwnerBridgeRequestV1 {
  const bridges = stagedFiles.filter((row) => row.kind === "native-owner-bridge");

  if (
    bridges.length !== 1 ||
    bridges[0]!.artifactPath !== framework.bridgePath ||
    capture.ownerArtifactPath !== framework.ownerPath ||
    !framework.packagePaths.has(framework.ownerPath)
  )
    throw new TypeError("Native owner bridge does not select the captured installed owner source");

  const bridge = bridges[0]!;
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
    throw new TypeError("The compiler bridge has no named creator import from the selected owner");

  const runtimeRows = capture.sources.filter((row) => row.artifactPath === framework.runtimePath);
  const ownerRows = capture.sources.filter((row) => row.artifactPath === framework.ownerPath);

  if (
    runtimeRows.length !== 1 ||
    ownerRows.length !== 1 ||
    runtimeRows[0]!.filename !== capture.runtimeFilename ||
    ownerRows[0]!.filename !== capture.ownerFilename ||
    runtimeRows[0]!.packageName !== ownerRows[0]!.packageName ||
    packageNameFromArtifact(framework.runtimePath) !== runtimeRows[0]!.packageName ||
    packageNameFromArtifact(framework.ownerPath) !== ownerRows[0]!.packageName
  )
    throw new TypeError("Captured Runtime and native owner do not share one selected package");

  const packageName = ownerRows[0]!.packageName;
  const manifestPath = `__hesperia_native_bootstrap_v1/node_modules/${packageName}/package.json`;
  const manifests = capture.manifests.filter(
    (row) => row.artifactPath === manifestPath && row.packageName === packageName,
  );
  const ownerStagedRows = stagedFiles.filter(
    (row) => row.kind === "trusted-runtime-source" && row.artifactPath === framework.ownerPath,
  );
  const runtimeStagedRows = stagedFiles.filter(
    (row) => row.kind === "trusted-runtime-source" && row.artifactPath === framework.runtimePath,
  );
  const manifestStagedRows = stagedFiles.filter(
    (row) => row.kind === "trusted-package-manifest" && row.artifactPath === manifestPath,
  );
  const ownerDeliveredBytes = nativeFiles.get(framework.ownerPath);
  const runtimeDeliveredBytes = nativeFiles.get(framework.runtimePath);
  const manifestDeliveredBytes = nativeFiles.get(manifestPath);
  const runtimeBytes = framework.rawFiles.get(framework.runtimePath);
  const ownerBytes = framework.rawFiles.get(framework.ownerPath);
  const manifestBytes = framework.rawFiles.get(manifestPath);
  const verifiedOwnerBytes = framework.verifiedStagedFiles.get(framework.ownerPath);
  const verifiedRuntimeBytes = framework.verifiedStagedFiles.get(framework.runtimePath);
  const verifiedManifestBytes = framework.verifiedStagedFiles.get(manifestPath);

  if (
    manifests.length !== 1 ||
    ownerStagedRows.length !== 1 ||
    runtimeStagedRows.length !== 1 ||
    manifestStagedRows.length !== 1 ||
    ownerStagedRows[0]!.sourceFilename !== capture.ownerFilename ||
    runtimeStagedRows[0]!.sourceFilename !== capture.runtimeFilename ||
    manifestStagedRows[0]!.sourceFilename !== manifests[0]?.filename ||
    !ownerDeliveredBytes ||
    !runtimeDeliveredBytes ||
    !manifestDeliveredBytes ||
    !runtimeBytes ||
    !ownerBytes ||
    !manifestBytes ||
    !verifiedOwnerBytes ||
    !verifiedRuntimeBytes ||
    !verifiedManifestBytes ||
    digestBytes(runtimeBytes) !== runtimeRows[0]!.sha256 ||
    digestBytes(ownerBytes) !== ownerRows[0]!.sha256 ||
    digestBytes(manifestBytes) !== manifests[0]!.sha256 ||
    !sameBytes(ownerDeliveredBytes, verifiedOwnerBytes) ||
    !sameBytes(runtimeDeliveredBytes, verifiedRuntimeBytes) ||
    !sameBytes(manifestDeliveredBytes, verifiedManifestBytes) ||
    !sameBytes(ownerDeliveredBytes, utf8(ownerStagedRows[0]!.source)) ||
    !sameBytes(runtimeDeliveredBytes, utf8(runtimeStagedRows[0]!.source)) ||
    !sameBytes(manifestDeliveredBytes, utf8(manifestStagedRows[0]!.source))
  )
    throw new TypeError("Captured native owner, Runtime or package manifest bytes are incomplete");

  const runtimeSource = decodeUtf8(runtimeBytes, "captured native Runtime source");
  const ownerSource = decodeUtf8(ownerBytes, "captured native owner source");
  const manifestSource = decodeUtf8(manifestBytes, "captured native package manifest");
  const runtimeOwnerReExportSpecifier = nativeRuntimeOwnerReExportSpecifier(
    capture.runtimeFilename,
    runtimeSource,
  );
  const ownerInspection = inspectNativeModule(capture.ownerFilename, ownerSource);

  if (!ownerInspection.exports.localNames.has("createNativeModuleEntryBridge"))
    throw new TypeError("Captured Runtime does not re-export its selected native owner");

  const nativeRequestGraph = server.checked.nativeRequestGraph.graph;
  const checkedResolverGraph = server.checked.resolverGraph;
  const deliveredGraph = server.delivered.resolverGraph;
  const nativeRequestSources = sourceIndex(
    nativeRequestGraph.sources,
    root,
    "native request owner sources",
  );
  const deliveredSources = sourceIndex(
    deliveredGraph.sources,
    root,
    "delivered native owner sources",
  );
  const checkedManifests = nativeRequestGraph.manifests.filter(
    (row) => filenameKey(root, row.filename) === filenameKey(root, manifests[0]!.filename),
  );
  const deliveredManifests = deliveredGraph.manifests.filter(
    (row) => filenameKey(root, row.filename) === filenameKey(root, manifests[0]!.filename),
  );

  for (const [sources, label] of [
    [nativeRequestSources, "native request"],
    [deliveredSources, "delivered"],
  ] as const) {
    for (const row of [runtimeRows[0]!, ownerRows[0]!]) {
      const graphSource = sources.get(filenameKey(root, row.filename));
      const installed = framework.rawFiles.get(row.artifactPath);

      if (
        !graphSource ||
        !installed ||
        graphSource.source !== decodeUtf8(installed, `${label} captured source`) ||
        graphSource.digest !== `sha256-${row.sha256}`
      )
        throw new TypeError(
          `The ${label} native graph does not retain the captured package source`,
        );
    }
  }

  for (const manifestsInGraph of [checkedManifests, deliveredManifests])
    if (
      manifestsInGraph.length !== 1 ||
      manifestsInGraph[0]!.packageName !== packageName ||
      manifestsInGraph[0]!.source !== manifestSource ||
      manifestsInGraph[0]!.digest !== `sha256-${manifests[0]!.sha256}`
    )
      throw new TypeError("Native graph package manifest differs from the captured owner package");

  const runtimePackageCandidates = nativeRequestGraph.edges.filter((rawEdge) => {
    const edge = asData(rawEdge, "native Runtime package request edge");
    const observed = asData(edge.observed, "native Runtime package request observation");
    const result = asData(edge.result, "native Runtime package request result");

    return (
      observed.specifier === "hesperia/runtime" &&
      result.kind === "resolved" &&
      (filenameKey(root, nonempty(result.filename, "native Runtime result filename")) ===
        filenameKey(root, capture.runtimeFilename) ||
        (observed.outcome === "resolved" &&
          filenameKey(root, nonempty(observed.resolvedFilename, "observed Runtime filename")) ===
            filenameKey(root, capture.runtimeFilename)))
    );
  });
  const runtimePackageRequests = runtimePackageCandidates.filter((rawEdge) => {
    const edge = asData(rawEdge, "native Runtime package request edge");
    const observed = asData(edge.observed, "native Runtime package request observation");
    const result = asData(edge.result, "native Runtime package request result");

    if (observed.specifier !== "hesperia/runtime" || result.kind !== "resolved") return false;
    const provenance = asData(result.provenance, "native Runtime package request provenance");

    return (
      observed.outcome === "resolved" &&
      filenameKey(root, nonempty(result.filename, "native Runtime package request filename")) ===
        filenameKey(root, capture.runtimeFilename) &&
      filenameKey(root, nonempty(observed.resolvedFilename, "observed Runtime filename")) ===
        filenameKey(root, capture.runtimeFilename) &&
      result.digest === `sha256-${runtimeRows[0]!.sha256}` &&
      observed.resolvedDigest === `sha256-${runtimeRows[0]!.sha256}` &&
      result.source === runtimeSource &&
      provenance.packageName === packageName &&
      typeof provenance.packageManifest === "string" &&
      filenameKey(root, provenance.packageManifest) === filenameKey(root, manifests[0]!.filename)
    );
  });

  if (
    !runtimePackageRequests.length ||
    runtimePackageRequests.length !== runtimePackageCandidates.length
  )
    throw new TypeError(
      "Native request graph has no consistent selected hesperia/runtime package binding",
    );

  if (
    runtimePackageRequests.some(
      (edge) => !capture.edges.some((candidate) => isDeepStrictEqual(candidate, edge)),
    )
  )
    throw new TypeError("Captured native request edges omit the selected hesperia/runtime request");

  const nativeReExport = requireResolvedNativeEdge(
    nativeRequestGraph.edges,
    root,
    capture.runtimeFilename,
    runtimeOwnerReExportSpecifier,
    capture.ownerFilename,
    ownerSource,
    ownerRows[0]!.sha256,
    "captured Runtime owner re-export",
  );
  const bridgeRequest = { module: bridgeModules[0]!, specifier: bridgeOwnerSpecifier };
  const checkedBridgeEdge = requireResolvedNativeEdge(
    checkedResolverGraph.edges,
    root,
    bridgeRequest.module.filename,
    bridgeRequest.specifier,
    capture.ownerFilename,
    ownerSource,
    ownerRows[0]!.sha256,
    "checked compiler bridge creator request",
  );
  const deliveredBridgeEdge = requireResolvedNativeEdge(
    deliveredGraph.edges,
    root,
    bridgeRequest.module.filename,
    bridgeRequest.specifier,
    capture.ownerFilename,
    ownerSource,
    ownerRows[0]!.sha256,
    "delivered compiler bridge creator request",
  );

  assertNativeCompilerEntrySite(
    checkedBridgeEdge,
    bridgeRequest.specifier,
    packageName,
    manifests[0]!.filename,
    root,
    "checked compiler bridge creator request",
  );
  assertNativeCompilerEntrySite(
    deliveredBridgeEdge,
    bridgeRequest.specifier,
    packageName,
    manifests[0]!.filename,
    root,
    "delivered compiler bridge creator request",
  );

  for (const edge of [nativeReExport])
    if (!capture.edges.some((candidate) => isDeepStrictEqual(candidate, edge)))
      throw new TypeError(
        "Captured native request edges omit the verified Runtime owner re-export",
      );

  return Object.freeze({
    bridgeFilename: bridgeRequest.module.filename,
    originalSpecifier: bridgeRequest.specifier,
    ownerArtifactPath: framework.ownerPath,
    ownerFilename: capture.ownerFilename,
    ownerSource,
    packageManifest: manifests[0]!.filename,
  });
}

function nativeOwnerBridgeImportSpecifier(filename: string, source: string): string | undefined {
  const program = inspectNativeModule(filename, source).program as {
    readonly body?: readonly Record<string, unknown>[];
  };
  const matches = (program.body ?? []).flatMap((node) => {
    if (node.type !== "ImportDeclaration" || node.importKind === "type") return [];

    const declarationSource = node.source as { readonly value?: unknown } | undefined;
    const specifiers = node.specifiers;

    if (
      !Array.isArray(specifiers) ||
      specifiers.length !== 1 ||
      typeof declarationSource?.value !== "string"
    )
      return [];

    const sourceSpecifier = declarationSource.value;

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
    throw new TypeError(
      `Compiler module repeats its named native bridge creator import: ${filename}`,
    );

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
      const localName = local?.name ?? local?.value;
      const exportedName = exported?.name ?? exported?.value;

      return specifier.type === "ExportSpecifier" &&
        specifier.exportKind !== "type" &&
        exportedName === "createNativeModuleRuntime"
        ? [{ specifier: sourceSpecifier, localName }]
        : [];
    });
  });

  if (matches.length !== 1 || matches[0]!.localName !== "createNativeModuleRuntime")
    throw new TypeError(
      `Captured Runtime must have one direct native-owner re-export: ${filename}`,
    );

  return matches[0]!.specifier;
}

function requireResolvedNativeEdge(
  edges: readonly unknown[],
  root: string,
  importer: string,
  specifier: string,
  targetFilename: string,
  targetSource: string,
  targetSha256: string,
  label: string,
): unknown {
  const matches = edges.filter((rawEdge) => {
    const edge = asData(rawEdge, label + " edge");
    const observed = asData(edge.observed, label + " request");

    return (
      filenameKey(root, nonempty(observed.from, label + " importer")) ===
        filenameKey(root, importer) && observed.specifier === specifier
    );
  });

  if (matches.length !== 1) throw new TypeError(label + " has no unique resolver edge");

  const edge = asData(matches[0], label + " edge");
  const observed = asData(edge.observed, label + " observation");
  const result = asData(edge.result, label + " result");

  if (
    observed.outcome !== "resolved" ||
    filenameKey(root, nonempty(observed.resolvedFilename, label + " observed filename")) !==
      filenameKey(root, targetFilename) ||
    observed.resolvedDigest !== `sha256-${targetSha256}` ||
    result.kind !== "resolved" ||
    filenameKey(root, nonempty(result.filename, label + " result filename")) !==
      filenameKey(root, targetFilename) ||
    result.digest !== `sha256-${targetSha256}` ||
    result.source !== targetSource
  )
    throw new TypeError(label + " differs from the captured native owner source");

  return matches[0];
}

function assertNativeCompilerEntrySite(
  value: unknown,
  specifier: string,
  packageName: string,
  packageManifest: string,
  root: string,
  label: string,
): void {
  const edge = asData(value, label + " edge");
  const result = asData(edge.result, label + " result");
  const provenance = asData(result.provenance, label + " provenance");
  const path = array(provenance.conditionPath, label + " compiler-entry path");

  if (
    path.length !== 2 ||
    path[0] !== "compiler-entry" ||
    path[1] !== specifier ||
    (provenance.packageName !== undefined && provenance.packageName !== packageName) ||
    (provenance.packageManifest !== undefined &&
      filenameKey(root, nonempty(provenance.packageManifest, label + " package manifest")) !==
        filenameKey(root, packageManifest))
  )
    throw new TypeError(label + " does not retain its selected compiler-entry/package site");
}
function relativeNativeArtifactSpecifier(from: string, to: string): string {
  const relativePath = posix.relative(posix.dirname(from), to);

  return relativePath.startsWith(".") ? relativePath : `./${relativePath}`;
}

function rewriteNativeOwnerSpecifier(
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
    throw new TypeError(`Captured native bridge module is invalid: ${filename}`);

  const imports = parsed.program.body.flatMap((raw) => {
    if (raw.type !== "ImportDeclaration" || raw.source.value !== originalSpecifier) return [];
    const matches = raw.specifiers.filter(
      (specifier) =>
        specifier.type === "ImportSpecifier" &&
        specifier.importKind !== "type" &&
        (specifier.imported.type === "Identifier"
          ? specifier.imported.name
          : specifier.imported.value) === "createNativeModuleEntryBridge",
    );

    return matches.length ? [{ raw, matches }] : [];
  });

  if (
    imports.length !== 1 ||
    imports[0]!.matches.length !== 1 ||
    imports[0]!.raw.specifiers.length !== 1 ||
    imports[0]!.raw.importKind === "type"
  )
    throw new TypeError(
      `Native bridge creator import is not the exact named owner import: ${filename}`,
    );

  const sourceLiteral = imports[0]!.raw.source;

  if (
    !Number.isInteger(sourceLiteral.start) ||
    !Number.isInteger(sourceLiteral.end) ||
    sourceLiteral.start < 0 ||
    sourceLiteral.end <= sourceLiteral.start ||
    sourceLiteral.end > source.length
  )
    throw new TypeError(`Native bridge creator import has an invalid source range: ${filename}`);

  const rewritten =
    source.slice(0, sourceLiteral.start) +
    JSON.stringify(redirectedSpecifier) +
    source.slice(sourceLiteral.end);
  const verified = parseSync(filename, rewritten, {
    lang: "js",
    astType: "js",
    range: true,
    sourceType: "module",
  });

  if (verified.errors.length)
    throw new TypeError(`Redirected native bridge module is invalid: ${filename}`);

  return rewritten;
}

function rewriteRuntimeSpecifier(
  filename: string,
  code: string,
  sourceSpecifier: string,
  redirectedSpecifier: string,
): string {
  const parsed = parseSync(filename, code, {
    lang: "js",
    astType: "js",
    range: true,
    sourceType: "module",
  });

  if (parsed.errors.length)
    throw new TypeError(`Captured native compiler module is invalid: ${filename}`);

  type ImportDeclarationNode = Extract<
    (typeof parsed.program.body)[number],
    { readonly type: "ImportDeclaration" }
  >;
  const runtimeImports: ImportDeclarationNode[] = [];

  for (const item of parsed.program.body)
    if (item.type === "ImportDeclaration" && item.source.value === sourceSpecifier)
      runtimeImports.push(item);

  if (runtimeImports.length !== 1)
    throw new TypeError(`Native compiler module must have exactly one Runtime import: ${filename}`);

  const statement = runtimeImports[0]!;
  const specifiers = statement.specifiers;
  const source = statement.source;
  const [importSpecifier] = specifiers;

  if (
    specifiers.length !== 1 ||
    importSpecifier?.type !== "ImportNamespaceSpecifier" ||
    !Number.isInteger(source.start) ||
    !Number.isInteger(source.end)
  )
    throw new TypeError(`Native compiler Runtime import has an unsupported shape: ${filename}`);

  const start = source.start;
  const end = source.end;

  if (start < 0 || end <= start || end > code.length)
    throw new TypeError(`Native compiler Runtime import has an invalid source range: ${filename}`);

  const rewritten = code.slice(0, start) + JSON.stringify(redirectedSpecifier) + code.slice(end);
  const verified = parseSync(filename, rewritten, {
    lang: "js",
    astType: "js",
    range: true,
    sourceType: "module",
  });

  if (verified.errors.length)
    throw new TypeError(`Redirected native compiler module is invalid: ${filename}`);

  const specifiersAfter: string[] = [];

  for (const item of verified.program.body)
    if (item.type === "ImportDeclaration") specifiersAfter.push(item.source.value);

  if (
    specifiersAfter.filter((item) => item === redirectedSpecifier).length !== 1 ||
    specifiersAfter.includes(sourceSpecifier)
  )
    throw new TypeError(`Native compiler Runtime redirect is not unique: ${filename}`);

  const inspection = inspectNativeModule(filename, rewritten);

  if (
    inspection.specifiers.filter((item) => item === sourceSpecifier).length !== 0 ||
    inspection.specifiers.filter((item) => item === redirectedSpecifier).length !== 1
  )
    throw new TypeError(
      `Native compiler Runtime redirect leaves an unverified module edge: ${filename}`,
    );

  return rewritten;
}

function validateTrustedNativeStaging(
  stagedFiles: readonly NativeStagedFileV1[],
  framework: VerifiedNativeFrameworkCaptureV1,
  sources: ReadonlyMap<string, SourceRecord>,
  manifests: ReadonlyMap<string, SourceRecord>,
  root: string,
): void {
  const trustedRows = stagedFiles.filter(
    (item) => item.kind === "trusted-runtime-source" || item.kind === "trusted-package-manifest",
  );
  const byPath = new Map(trustedRows.map((item) => [item.artifactPath, item]));

  if (byPath.size !== trustedRows.length || byPath.size !== framework.rawFiles.size)
    throw new TypeError(
      "Trusted native staged rows do not cover the exact installed framework files",
    );

  for (const [path, bytes] of framework.rawFiles) {
    const row = byPath.get(path);
    const staged = framework.verifiedStagedFiles.get(path);

    if (
      !row ||
      !staged ||
      !sameBytes(staged, utf8(row.source)) ||
      row.sha256 !== digestBytes(staged)
    )
      throw new TypeError(
        `Trusted native staged source differs from installed framework bytes: ${path}`,
      );

    const graph = row.kind === "trusted-package-manifest" ? manifests : sources;
    const targetSource = graph.get(filenameKey(root, row.sourceFilename));

    if (!targetSource || !sameBytes(bytes, utf8(targetSource.source)))
      throw new TypeError(
        `Trusted native staged filename differs from delivered source bytes: ${row.sourceFilename}`,
      );
  }
}

function validateTrustedPackageClosure(
  bundle: Data,
  stagedFiles: readonly NativeStagedFileV1[],
  graph: NativeFinalServerClosureV2["delivered"]["resolverGraph"],
  checkedGraph: NativeFinalServerClosureV2["checked"]["nativeRequestGraph"]["graph"],
  root: string,
  framework: VerifiedNativeFrameworkCaptureV1,
): void {
  const sourceRows = stagedFiles.filter((item) => item.kind === "trusted-runtime-source");
  const manifestRows = stagedFiles.filter((item) => item.kind === "trusted-package-manifest");
  const capturedSources = array(bundle.trustedPackageSources, "trusted package sources").map(
    (item, index) => {
      const row = fields(
        item,
        ["filename", "artifactPath", "sha256"],
        `trusted package sources[${index}]`,
      );

      return Object.freeze({
        filename: nonempty(row.filename, `trusted package sources[${index}].filename`),
        artifactPath: capturePath(
          row.artifactPath,
          `trusted package sources[${index}].artifactPath`,
        ),
        sha256: bareDigest(row.sha256, `trusted package sources[${index}].sha256`),
      });
    },
  );

  const stagedSources = new Map(sourceRows.map((item) => [item.artifactPath, item]));
  const capturedPaths = new Set<string>();

  if (capturedSources.length !== stagedSources.size)
    throw new TypeError("Trusted package source rows do not cover staged installed files");

  for (const item of capturedSources) {
    const staged = stagedSources.get(item.artifactPath);
    const installed = framework.rawFiles.get(item.artifactPath);

    if (
      !staged ||
      !installed ||
      capturedPaths.has(item.artifactPath) ||
      digestBytes(installed) !== item.sha256 ||
      filenameKey(root, staged.sourceFilename) !== filenameKey(root, item.filename)
    )
      throw new TypeError("Trusted package source rows differ from staged installed files");

    capturedPaths.add(item.artifactPath);
  }

  const sourceRecords = new Map(
    graph.sources.map((item) => [filenameKey(root, item.filename), item]),
  );
  const manifestRecords = new Map(
    graph.manifests.map((item) => [filenameKey(root, item.filename), item]),
  );

  for (const row of sourceRows) {
    const source = sourceRecords.get(filenameKey(root, row.sourceFilename));
    const installed = framework.rawFiles.get(row.artifactPath);

    if (
      !source ||
      !installed ||
      !sameBytes(installed, utf8(source.source)) ||
      source.digest !== prefixedDigest(source.source)
    )
      throw new TypeError(
        `Trusted package source is absent from the final server graph: ${row.sourceFilename}`,
      );
  }

  const capturedManifests = array(bundle.trustedPackageManifests, "trusted package manifests").map(
    (item, index) => {
      const row = fields(
        item,
        ["packageName", "artifactPath", "sha256"],
        `trusted package manifests[${index}]`,
      );
      const packageName = nonempty(
        row.packageName,
        `trusted package manifests[${index}].packageName`,
      );
      const artifactPath = capturePath(
        row.artifactPath,
        `trusted package manifests[${index}].artifactPath`,
      );
      const sha256 = bareDigest(row.sha256, `trusted package manifests[${index}].sha256`);
      const staged = manifestRows.find((candidate) => candidate.artifactPath === artifactPath);

      if (
        !staged ||
        staged.sha256 !== sha256 ||
        packageNameFromArtifact(artifactPath) !== packageName
      )
        throw new TypeError(
          `Trusted package manifest is absent from staged installed files: ${artifactPath}`,
        );

      const manifest = manifestRecords.get(filenameKey(root, staged.sourceFilename));

      if (
        !manifest ||
        manifest.source !== staged.source ||
        manifest.digest !== prefixedDigest(staged.source) ||
        (manifest.packageName !== undefined && manifest.packageName !== packageName)
      )
        throw new TypeError(
          `Trusted package manifest differs from its final server graph: ${staged.sourceFilename}`,
        );

      return Object.freeze({ packageName, artifactPath, sha256 });
    },
  );

  const capturedManifestPaths = new Set(capturedManifests.map((item) => item.artifactPath));

  if (
    capturedManifests.length !== manifestRows.length ||
    capturedManifestPaths.size !== capturedManifests.length ||
    manifestRows.some((item) => !capturedManifestPaths.has(item.artifactPath))
  )
    throw new TypeError("Trusted package manifest rows do not cover staged package manifests");

  const trustedNames = new Set(sourceRows.map((item) => filenameKey(root, item.sourceFilename)));
  const graphEdges = checkedGraph.edges.filter(
    (item) =>
      trustedNames.has(filenameKey(root, item.observed.from)) ||
      (item.observed.outcome === "resolved" &&
        trustedNames.has(filenameKey(root, item.observed.resolvedFilename))),
  );
  const trustedEdges = array(bundle.trustedPackageEdges, "trusted package edges").map(
    (item, index) => jsonObject(item, `trusted package edges[${index}]`),
  );

  assertSameData(
    trustedEdges,
    graphEdges,
    "trusted package edges and checked native request graph",
  );
}

function validateNativeGeneratedMap(
  generatedMap: readonly GeneratedNativeArtifactV1[],
  entryPathValue: unknown,
  modules: readonly NativeCompilerModuleV1[],
  stagedFiles: readonly NativeStagedFileV1[],
  graph: readonly OutputGraphRecord[],
  outputDigests: readonly { readonly path: string; readonly sha256: string }[],
  nativeFiles: ReadonlyMap<string, Uint8Array>,
  root: string,
  framework: VerifiedNativeFrameworkCaptureV1,
  selection?: NativePerOwnerSelectionV1 | NativeStaticProviderSelectionV1,
  staticProviderRole?: NativeStaticProviderRoleEvidenceV1,
): void {
  const entryPath = relativeArtifactPath(entryPathValue, "native output entry path");
  const [entry, plans, bridge] = generatedMap;

  if (generatedMap.length !== (selection ? 4 : 3) || !entry || !plans || !bridge)
    throw new TypeError("Generated native artifact map does not retain its exact selected roles");

  if (
    entry.artifactPath !== entryPath ||
    entry.artifactPath !== framework.entryPath ||
    entry.sha256 !== nativeFilesDigest(nativeFiles, entry.artifactPath)
  )
    throw new TypeError("Generated native entry map differs from the actual server entry output");

  const output = outputDigests.find((item) => item.path === entryPath);
  const entryOutput = graph.find((item) => item.path === entryPath);

  if (
    !output ||
    output.sha256 !== entry.sha256 ||
    !entryOutput?.entryPoint ||
    filenameKey(
      root,
      sourceMetadataFilename(entryOutput.entryPoint, "native", "native output entry"),
    ) !== filenameKey(root, entry.sourceFilename)
  )
    throw new TypeError(
      "Generated native entry is absent from its exact captured output graph binding",
    );

  const moduleNames = modules.map((item) => item.filename);

  if (selection) {
    const factory = generatedMap[3]!;
    const output = graph.filter((item) => item.path === factory.artifactPath);
    const digest = outputDigests.filter((item) => item.path === factory.artifactPath);
    const factoryKey = filenameKey(root, selection.factory.sourceFilename);

    const roleModules = staticProviderRole?.compilerModules;
    const roleCheckedSources = staticProviderRole?.checkedSources;
    const selectedCompilerModules = roleModules ?? modules;
    const checkedFactorySource = roleCheckedSources?.find(
      (item) => filenameKey(root, item.filename) === factoryKey,
    );

    if (
      filenameKey(root, factory.sourceFilename) !== factoryKey ||
      factory.artifactPath !== selection.factory.artifactPath ||
      selectedCompilerModules.filter((item) => filenameKey(root, item.filename) === factoryKey)
        .length !== 1 ||
      (roleModules !== undefined &&
        (!checkedFactorySource ||
          checkedFactorySource.digest !== "sha256-" + selection.factory.sourceSha256)) ||
      output.length !== 1 ||
      !output[0]!.entryPoint ||
      filenameKey(
        root,
        sourceMetadataFilename(output[0]!.entryPoint!, "native", "per-owner output"),
      ) !== factoryKey ||
      digest.length !== 1 ||
      digest[0]!.sha256 !== factory.sha256 ||
      nativeFilesDigest(nativeFiles, factory.artifactPath) !== factory.sha256 ||
      new Set(generatedMap.map((item) => item.artifactPath)).size !== generatedMap.length ||
      new Set(generatedMap.map((item) => filenameKey(root, item.sourceFilename))).size !==
        generatedMap.length
    )
      throw new TypeError("Generated per-owner source and actual output do not match");
  }

  if (
    moduleNames[0] !== entry.sourceFilename ||
    moduleNames[2] !== plans.sourceFilename ||
    moduleNames[1] !== bridge.sourceFilename
  )
    throw new TypeError(
      "Generated native map does not match its entry, plans and bridge compiler source order",
    );

  for (const [index, item] of [
    [1, plans],
    [2, bridge],
  ] as const) {
    const staged = stagedFiles.find((row) => row.artifactPath === item.artifactPath);

    if (
      !staged ||
      staged.sourceFilename !== item.sourceFilename ||
      staged.sha256 !== item.sha256 ||
      item.sha256 !== nativeFilesDigest(nativeFiles, item.artifactPath)
    )
      throw new TypeError(`Generated native staged artifact map differs at slot ${index}`);
  }
}

/** Verify actual static managed outputs against their checked entries and selected variants. @internal */
export async function verifyNativeStaticManagedResumeCapture(
  value: unknown,
  context: {
    readonly buildIdentity: string;
    readonly maxBoundaryCount: number;
    readonly target: NativeFinalResumeClosureV2;
    readonly plans: readonly FilesystemStaticBootstrapPlanV1[];
    readonly managed: {
      readonly files: ReadonlyMap<string, Blob>;
      readonly assets: readonly HostingAssetRecord[];
    };
    readonly privateStagedFiles: readonly unknown[];
  },
): Promise<void> {
  const browser = fields(
    value,
    [
      "targets",
      "bundle",
      "compilerModules",
      "stagedFiles",
      "outputGraph",
      "startupAsset",
      "resumeAssets",
      "assets",
    ],
    "static managed resume output",
  );

  if (JSON.stringify(browser.targets) !== JSON.stringify(["browser", "resume"]))
    throw new TypeError("Static managed output requires its actual browser and resume targets");

  const bundle = browserBundleFields(browser.bundle, "static managed resume bundle");

  if (Object.hasOwn(bundle, "routeGuards") || Object.hasOwn(bundle, "routeGuardLinks"))
    throw new TypeError("Static managed output has an unverified route guard population");

  const graph = readOutputGraph(browser.outputGraph, "static managed output graph", "browser");
  const bundleGraph = readOutputGraph(bundle.outputs, "static managed bundle graph", "browser");

  assertSameData(graph, bundleGraph, "static managed output and bundle graphs");
  assertSortedUnique(
    graph.map((item) => item.path),
    "static managed output graph",
  );
  const outputDigests = readOutputDigests(
    bundle.outputDigests,
    "static managed outputs",
    "browser",
  );
  const modules = readBrowserCompilerModules(browser.compilerModules);
  const stagedFiles = readBrowserStagedFiles(browser.stagedFiles);

  assertSameData(stagedFiles, context.privateStagedFiles, "static private and managed stylesheets");
  await validateBrowserFiles(
    context.managed.files,
    context.managed,
    browser.assets,
    outputDigests,
    stagedFiles,
  );

  const root = context.target.projectRoot.constructorPath;
  const checked = sourceIndex(
    context.target.checked.sources.inputs,
    root,
    "static managed checked sources",
  );
  const delivered = sourceIndex(
    context.target.delivered.resolverGraph.sources,
    root,
    "static managed delivered sources",
  );

  validateBrowserTargetSources(modules, delivered, checked, root);
  validateOutputGraphRelations(graph, delivered, root, "static managed delivered", "browser");
  validateOutputGraphRelations(graph, checked, root, "static managed checked", "browser");
  const graphPaths = new Set([
    ...graph.map((item) => item.path),
    ...stagedFiles.map((item) => item.artifactPath),
  ]);

  for (const output of graph) {
    for (const imported of output.imports) {
      const path =
        typeof imported.path === "string"
          ? outputReference(imported.path, output.path, "browser")
          : undefined;

      if (imported.external === true || !path || !graphPaths.has(path))
        throw new TypeError("A static managed output imports outside its captured bundle");
    }
  }

  validateStyles(bundle.styles, stagedFiles, outputDigests, graph);

  const outputs = new Map(outputDigests.map((item) => [item.path, item.sha256]));
  const compilerModules = new Map(
    modules.map((item) => [item.target + "\0" + filenameKey(root, item.filename), item]),
  );

  if (compilerModules.size !== modules.length)
    throw new TypeError("Static managed compiler output repeats a target and source");

  const startupAsset = assetPath(browser.startupAsset, "static managed startup asset");
  const startup = graph.find((item) => item.path === startupAsset);

  if (
    !outputs.has(startupAsset) ||
    !startup?.entryPoint ||
    !compilerModules.has(
      "browser\0" +
        filenameKey(
          root,
          sourceMetadataFilename(startup.entryPoint, "browser", "static startup entry"),
        ),
    )
  )
    throw new TypeError("Static managed startup output has no actual browser compiler entry");

  const variants = new Map<string, FilesystemStaticBootstrapPlanV1>();
  const expected = new Map<string, string>();
  const selectedAssets = new Set<string>();

  for (const plan of context.plans) {
    if (plan.projection.activation !== "hydrate") continue;
    const variantId = plan.routePlan.variantId;
    const identity = JSON.stringify(["static", variantId]);

    if (
      plan.buildIdentity !== context.buildIdentity ||
      plan.routePlan.resumeAsset === null ||
      variants.has(identity)
    )
      throw new TypeError("A static managed variant has no unique selected build and resume asset");

    const asset = assetPath(plan.routePlan.resumeAsset, "static variant resume asset");

    if (selectedAssets.has(asset))
      throw new TypeError("Static variants cannot share an artifact-bound resume entry");

    selectedAssets.add(asset);
    variants.set(identity, plan);
    expected.set(identity, asset);
  }

  if (variants.size === 0)
    throw new TypeError("Static managed output has no selected hydrated variant");

  const identities = new Set(expected.keys());
  const retained = readRouteAssetPairs(
    browser.resumeAssets,
    "static managed resume assets",
    identities,
  );
  const bundled = readRouteAssetPairs(
    bundle.resumeAssets,
    "static managed bundle resume assets",
    identities,
  );

  if (retained.size !== expected.size || bundled.size !== expected.size)
    throw new TypeError("Static managed resume assets differ from selected variants");

  const entrySources = new Set<string>();

  for (const [identity, selected] of variants) {
    const asset = expected.get(identity)!;

    if (retained.get(identity) !== asset || bundled.get(identity) !== asset || !outputs.has(asset))
      throw new TypeError("A static route resume asset differs from its captured output");

    const output = graph.find((item) => item.path === asset);

    if (!output?.entryPoint)
      throw new TypeError("A static resume output has no actual entry point");

    const entryFilename = sourceMetadataFilename(
      output.entryPoint,
      "browser",
      "static resume entry",
    );
    const key = filenameKey(root, entryFilename);

    if (!compilerModules.has("resume\0" + key) || entrySources.has(key))
      throw new TypeError("A static resume output is not bound to its paired compiler entry");

    entrySources.add(key);
    const entry = checked.get(key);

    if (!entry) throw new TypeError("A static resume entry has no checked source");
    const entryPlan = readNativeStaticResumeEntryPlan(entry.filename, entry.source);

    if (entryPlan.maxBoundaryCount !== context.maxBoundaryCount)
      throw new TypeError("The static resume entry changed the selected boundary limit");

    const plan = fields(
      entryPlan.plan,
      [
        "version",
        "buildIdentity",
        "renderIdentity",
        "view",
        "serverClosure",
        "resumeClosure",
        "mismatchAction",
        "staticBindings",
        "composition",
        "routePlan",
        "projection",
      ],
      "static resume entry plan",
    );
    const bindings = [
      {
        version: 1,
        variantId: selected.routePlan.variantId,
        routeId: selected.routePlan.routeId,
        pathname: new URL(selected.routeRequest.href, "https://hesperia.invalid").pathname,
        mountPath: selected.routeRequest.mountPath,
        params: selected.routeRequest.params,
        data: "none",
        scope: null,
      },
    ];

    if (
      plan.version !== 3 ||
      plan.buildIdentity !== context.buildIdentity ||
      plan.renderIdentity !== selected.renderIdentity ||
      plan.view !== "page" ||
      plan.mismatchAction !== "fatal"
    )
      throw new TypeError("The static resume entry belongs to another build or route");

    assertSameData(
      plan.staticBindings,
      bindings,
      "static resume entry and actual variant bindings",
    );
    assertSameData(
      plan.composition,
      selected.compositionPlan.composition,
      "static resume and producer composition",
    );
    assertSameData(plan.projection, selected.projection, "static resume and producer projection");
    assertSameData(
      plan.serverClosure,
      selected.closureReferences.serverClosure,
      "static server closure reference",
    );
    assertSameData(
      plan.resumeClosure,
      selected.closureReferences.resumeClosure,
      "static resume closure reference",
    );
    assertSameData(
      plan.routePlan,
      {
        version: 1,
        routeId: selected.routePlan.routeId,
        buildIdentity: context.buildIdentity,
        format: "document",
        resumeAsset: asset,
        projection: selected.projection,
      },
      "static resume route plan",
    );
  }
}

function validateBrowserResumeBindings(
  browser: Data,
  bundle: Data,
  graph: readonly OutputGraphRecord[],
  outputDigests: readonly { readonly path: string; readonly sha256: string }[],
  modules: readonly BrowserCompilerModuleV1[],
  hosting: {
    readonly startupAsset: string;
    readonly serverPages: readonly HostingServerPagePlan[];
  },
  root: string,
): void {
  const startupAsset = assetPath(browser.startupAsset, "browser startup asset");

  if (startupAsset !== hosting.startupAsset)
    throw new TypeError("Browser output startup asset differs from the selected Hosting record");

  const outputs = new Map(outputDigests.map((item) => [item.path, item.sha256]));

  if (!outputs.has(startupAsset))
    throw new TypeError("Browser startup asset has no captured compiler output digest");

  const startup = graph.find((item) => item.path === startupAsset);
  const compilerModules = new Map(
    modules.map((item) => [item.target + "\0" + filenameKey(root, item.filename), item]),
  );

  if (
    !startup?.entryPoint ||
    compilerModules.get(
      "browser\0" +
        filenameKey(
          root,
          sourceMetadataFilename(startup.entryPoint, "browser", "browser startup entry"),
        ),
    )?.target !== "browser"
  )
    throw new TypeError(
      "Browser startup output is not bound to a retained browser compiler entry point",
    );

  const expectedResume = new Map<string, string>();
  const legacyPageIdentities = new Map<string, string>();

  for (const page of hosting.serverPages) {
    const view = page.view ?? "page";

    if (view !== "page" && view !== "not-found")
      throw new TypeError(`Hosting route has an unsupported resume view: ${page.routeId}`);

    if (typeof page.resumeAsset !== "string")
      throw new TypeError(`Hosting route has no selected resume asset: ${page.routeId}`);

    const routeIdentity = JSON.stringify([view, page.routeId]);

    if (expectedResume.has(routeIdentity))
      throw new TypeError(`Hosting repeats a resume route-view identity: ${routeIdentity}`);

    expectedResume.set(
      routeIdentity,
      assetPath(page.resumeAsset, `Hosting resume asset ${routeIdentity}`),
    );

    if (view === "page") {
      if (legacyPageIdentities.has(page.routeId))
        throw new TypeError(`Hosting repeats a legacy page resume identity: ${page.routeId}`);

      legacyPageIdentities.set(page.routeId, routeIdentity);
    }
  }

  const expectedIdentities = new Set(expectedResume.keys());
  const retainedResume = readRouteAssetPairs(
    browser.resumeAssets,
    "browser resume assets",
    expectedIdentities,
    legacyPageIdentities,
  );
  const bundleResume = readRouteAssetPairs(
    bundle.resumeAssets,
    "browser bundle resume assets",
    expectedIdentities,
    legacyPageIdentities,
  );

  if (retainedResume.size !== expectedResume.size || bundleResume.size !== expectedResume.size)
    throw new TypeError(
      "Browser resume asset population differs from all captured Hosting route views",
    );

  for (const [routeIdentity, path] of expectedResume) {
    if (
      retainedResume.get(routeIdentity) !== path ||
      bundleResume.get(routeIdentity) !== path ||
      !outputs.has(path)
    )
      throw new TypeError(
        `Browser resume asset differs from captured Hosting route view ${routeIdentity}`,
      );

    const output = graph.find((item) => item.path === path);
    const module = output?.entryPoint
      ? compilerModules.get(
          "resume\0" +
            filenameKey(
              root,
              sourceMetadataFilename(
                output.entryPoint,
                "browser",
                `browser resume entry ${routeIdentity}`,
              ),
            ),
        )
      : undefined;

    if (!module || module.target !== "resume")
      throw new TypeError(
        `Browser resume output is not bound to its retained resume entry point: ${routeIdentity}`,
      );
  }
}

function readRouteAssetPairs(
  value: unknown,
  label: string,
  expectedIdentities: ReadonlySet<string> = new Set<string>(),
  legacyPageIdentities: ReadonlyMap<string, string> = new Map<string, string>(),
): ReadonlyMap<string, string> {
  const result = new Map<string, string>();

  for (const [index, pairValue] of array(value, label).entries()) {
    const pair = array(pairValue, `${label}[${index}]`);

    if (pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string")
      throw new TypeError(`${label}[${index}] must be a route-view identity and asset pair`);

    const suppliedIdentity = nonempty(pair[0], `${label}[${index}].routeViewIdentity`);
    const routeIdentity = expectedIdentities.has(suppliedIdentity)
      ? suppliedIdentity
      : (legacyPageIdentities.get(suppliedIdentity) ?? suppliedIdentity);
    const path = assetPath(pair[1], `${label}[${index}].assetPath`);

    if (result.has(routeIdentity))
      throw new TypeError(`${label} repeats route-view identity ${routeIdentity}`);

    result.set(routeIdentity, path);
  }

  return result;
}

function guardNode(value: unknown): Data {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Data)
    : {};
}

function guardItems(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function guardExpression(value: unknown): Data {
  let node = guardNode(value);

  while (
    [
      "TSAsExpression",
      "TSSatisfiesExpression",
      "TSTypeAssertion",
      "TSNonNullExpression",
      "ParenthesizedExpression",
    ].includes(String(node.type))
  )
    node = guardNode(node.expression);

  return node;
}

function guardAwaited(value: unknown): Data {
  const node = guardExpression(value);

  return node.type === "AwaitExpression" ? guardExpression(node.argument) : node;
}

function guardName(value: unknown): string | undefined {
  const node = guardExpression(value);

  return node.type === "Identifier" && typeof node.name === "string"
    ? node.name
    : typeof node.value === "string"
      ? node.value
      : undefined;
}

function guardMember(value: unknown, property: string): string | undefined {
  const node = guardExpression(value);

  return node.type === "MemberExpression" &&
    guardExpression(node.object).type === "Identifier" &&
    guardName(node.property) === property
    ? guardName(node.object)
    : undefined;
}

function guardProperty(value: unknown, name: string): Data {
  const node = guardExpression(value);
  const matches =
    node.type === "ObjectExpression"
      ? guardItems(node.properties)
          .map(guardNode)
          .filter(
            (field) =>
              field.type === "Property" && field.computed !== true && guardName(field.key) === name,
          )
      : [];

  if (matches.length !== 1)
    throw new TypeError("The native guard source lost one actual " + name + " property");

  return guardExpression(matches[0]!.value);
}

function guardProgram(filename: string, source: string): readonly Data[] {
  const parsed = parseSync(filename, source, {
    lang: /\.tsx$/iu.test(filename) ? "tsx" : /\.[cm]?ts$/iu.test(filename) ? "ts" : "js",
    astType: "ts",
    sourceType: "module",
    range: false,
  });

  if (parsed.errors.length)
    throw new TypeError("A native guard source has invalid retained syntax: " + filename);

  return parsed.program.body as unknown as readonly Data[];
}

function guardStatements(program: readonly Data[]): readonly Data[] {
  return program.map((statement) =>
    statement.type === "ExportNamedDeclaration" ? guardNode(statement.declaration) : statement,
  );
}

function guardLocal(
  program: readonly Data[],
  name: string,
): { readonly statement: Data; readonly declaration: Data } {
  const matches = guardStatements(program).flatMap((statement) =>
    statement.type === "VariableDeclaration"
      ? guardItems(statement.declarations)
          .map(guardNode)
          .filter((declaration) => guardName(declaration.id) === name)
          .map((declaration) => ({ statement, declaration }))
      : [],
  );

  if (matches.length !== 1)
    throw new TypeError("The native guard source lost its unique local " + name);

  return matches[0]!;
}

function guardFunction(program: readonly Data[], name: string): Data {
  const declarations = guardStatements(program).filter(
    (statement) => statement.type === "FunctionDeclaration" && guardName(statement.id) === name,
  );

  if (declarations.length === 1) return declarations[0]!;

  const value = guardExpression(guardLocal(program, name).declaration.init);

  if (value.type !== "ArrowFunctionExpression" && value.type !== "FunctionExpression")
    throw new TypeError("The native guard source lost its actual function binding: " + name);

  return value;
}

function guardReturn(fn: Data): Data {
  const body = guardExpression(fn.body);

  if (body.type !== "BlockStatement") return body;

  const returns = guardItems(body.body)
    .map(guardNode)
    .filter((statement) => statement.type === "ReturnStatement");

  if (returns.length !== 1)
    throw new TypeError("The native guard factory has no unique direct return");

  return guardExpression(returns[0]!.argument);
}

function guardDefault(program: readonly Data[]): Data {
  const defaults = program.flatMap((statement) => {
    if (statement.type === "ExportDefaultDeclaration")
      return [guardExpression(statement.declaration)];

    if (statement.type !== "ExportNamedDeclaration" || statement.source) return [];

    return guardItems(statement.specifiers)
      .map(guardNode)
      .filter((item) => guardName(item.exported) === "default")
      .map((item) => guardExpression(item.local));
  });

  if (defaults.length !== 1)
    throw new TypeError("The native guard source has no unique actual default export");

  return defaults[0]!;
}

function guardBindingNames(program: readonly Data[]): readonly string[] {
  const names: string[] = [];
  const pattern = (value: unknown): void => {
    const node = guardExpression(value);
    const name = node.type === "Identifier" ? guardName(node) : undefined;

    if (name) names.push(name);
    else if (node.type === "ObjectPattern") {
      for (const field of guardItems(node.properties).map(guardNode))
        pattern(field.type === "RestElement" ? field.argument : field.value);
    } else if (node.type === "ArrayPattern") {
      for (const item of guardItems(node.elements)) pattern(item);
    } else if (node.type === "AssignmentPattern") pattern(node.left);
    else if (node.type === "RestElement") pattern(node.argument);
  };

  for (const statement of guardStatements(program)) {
    if (statement.type === "ImportDeclaration" && statement.importKind !== "type") {
      for (const item of guardItems(statement.specifiers).map(guardNode))
        if (item.importKind !== "type") pattern(item.local);
    } else if (statement.type === "VariableDeclaration") {
      for (const item of guardItems(statement.declarations).map(guardNode)) pattern(item.id);
    } else if (statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration")
      pattern(statement.id);
  }

  return names;
}

function authoredGuardSelection(filename: string, source: string): string | undefined {
  const program = guardProgram(filename, source);
  const call = guardExpression(guardDefault(program));
  const factory = guardName(call.callee);
  const routeImports = program
    .filter(
      (statement) =>
        statement.type === "ImportDeclaration" &&
        guardName(statement.source) === "hesperia/routing" &&
        statement.importKind !== "type",
    )
    .flatMap((statement) => guardItems(statement.specifiers).map(guardNode))
    .filter(
      (item) =>
        item.type === "ImportSpecifier" &&
        item.importKind !== "type" &&
        guardName(item.imported) === "route",
    )
    .map((item) => guardName(item.local));
  const args = guardItems(call.arguments);
  const configuration = guardExpression(args[0]);

  if (
    call.type !== "CallExpression" ||
    guardExpression(call.callee).type !== "Identifier" ||
    !factory ||
    !routeImports.includes(factory) ||
    args.length !== 1 ||
    configuration.type !== "ObjectExpression" ||
    guardItems(configuration.properties).some((raw) => {
      const item = guardNode(raw);

      return item.type !== "Property" || item.computed === true;
    })
  )
    throw new TypeError(
      "The authored guard route lost its admitted default route configuration: " + filename,
    );

  const properties = guardItems(configuration.properties)
    .map(guardNode)
    .filter((item) => guardName(item.key) === "guard");

  if (!properties.length) return undefined;

  const selected: Data = properties.length === 1 ? guardExpression(properties[0]!.value) : {};
  const name = selected.type === "Identifier" ? guardName(selected) : undefined;

  if (!name || guardBindingNames(program).filter((candidate) => candidate === name).length !== 1)
    throw new TypeError(
      "The authored guard selection is not its actual unique local binding: " + filename,
    );

  return name;
}

interface NativeGuardPopulation {
  readonly manifest: Data;
  readonly factoryFilename: string;
  readonly sourceDigest: string;
  readonly firstCompositionFilename?: string;
  readonly routes: readonly {
    readonly routeId: string;
    readonly filename: string;
    readonly sourceDigest: string;
  }[];
}

function guardImport(
  value: unknown,
  program: readonly Data[],
  runtimeSpecifiers: ReadonlySet<string>,
): string {
  let node = guardExpression(value);

  if (node.type === "CallExpression") {
    const callee = guardExpression(node.callee);
    const namespace =
      callee.computed === true ? undefined : guardMember(callee, "registerModuleImport");
    const imports = program
      .filter(
        (item) =>
          item.type === "ImportDeclaration" &&
          runtimeSpecifiers.has(String(guardName(item.source))),
      )
      .flatMap((item) => guardItems(item.specifiers).map(guardNode));

    if (
      !namespace ||
      !imports.some(
        (item) => item.type === "ImportNamespaceSpecifier" && guardName(item.local) === namespace,
      ) ||
      guardItems(node.arguments).length !== 1
    )
      throw new TypeError(
        "The native guard factory import lost its actual compiler Runtime wrapper",
      );

    node = guardExpression(guardItems(node.arguments)[0]);
  }

  const source = guardExpression(node.source);
  const specifier =
    node.type === "ImportExpression" &&
    source.type === "Literal" &&
    typeof source.value === "string"
      ? source.value
      : undefined;

  if (!specifier) throw new TypeError("The native guard factory has no literal original import");

  return specifier;
}

function assertSelectedRouteData(
  value: unknown,
  selected: NativePerOwnerSelectionV1["routeData"],
): void {
  if (selected === undefined) {
    if (value !== undefined) throw new TypeError("Unexpected per-owner route data");
    return;
  }

  const exactObject = (value: unknown, names: readonly string[]) => {
    const node = guardExpression(value);
    const properties = guardItems(node.properties).map(guardNode);

    if (
      node.type !== "ObjectExpression" ||
      properties.length !== names.length ||
      properties.some(
        (property, index) =>
          property.type !== "Property" ||
          property.computed === true ||
          property.method === true ||
          guardName(property.key) !== names[index],
      )
    )
      throw new TypeError("Selected route data is not its exact literal object");

    return properties.map((property) => guardExpression(property.value));
  };
  const literal = (value: unknown) => {
    const node = guardExpression(value);

    if (node.type !== "Literal" || typeof node.value !== "string")
      throw new TypeError("Selected route data requires literal strings");

    return node.value;
  };
  const route = exactObject(value, ["renderIdentity", "serverEntry"]);
  const entry = exactObject(route[1], ["path", "exportName"]);

  if (
    literal(route[0]) !== selected.renderIdentity ||
    literal(entry[0]) !== selected.serverEntry.path ||
    literal(entry[1]) !== selected.serverEntry.exportName
  )
    throw new TypeError("Selected route data differs from the source value");
}

function guardTrackedStartupImports(
  fn: Data,
  tuple: Data,
  program: readonly Data[],
  runtimeSpecifiers: ReadonlySet<string>,
  jointRouteSpecifiers?: string[],
): readonly [string, string, string] {
  const parameters = guardItems(fn.params);
  const handle = guardName(parameters[0]);
  const all = guardAwaited(tuple.init);
  const elements = guardItems(guardNode(guardItems(all.arguments)[0]).elements);

  if (
    parameters.length !== 1 ||
    !handle ||
    guardExpression(parameters[0]).type !== "Identifier" ||
    all.type !== "CallExpression" ||
    guardMember(all.callee, "all") !== "Promise" ||
    guardItems(all.arguments).length !== 1 ||
    elements.length !== (jointRouteSpecifiers ? 4 : 3)
  )
    throw new TypeError("The selected startup import owner or tuple changed");

  const ownerNodes: Data[] = [];
  const specifiers = elements.slice(0, 3).map((element, index) => {
    const call = guardExpression(element);
    const callee = guardExpression(call.callee);
    const args = guardItems(call.arguments);
    const role = guardExpression(args[0]);
    const thunk = guardExpression(args[1]);

    if (
      call.type !== "CallExpression" ||
      guardMember(callee, "start") !== handle ||
      callee.computed === true ||
      args.length !== 2 ||
      role.type !== "Literal" ||
      role.value !== ["request-input", "plans", "hosting-runtime"][index] ||
      thunk.type !== "ArrowFunctionExpression" ||
      thunk.async === true ||
      guardItems(thunk.params).length !== 0
    )
      throw new TypeError("A selected startup import lost its role or original thunk");

    ownerNodes.push(guardExpression(callee.object));
    const body = guardExpression(thunk.body);

    if (body.type !== "BlockStatement") return guardImport(body, program, runtimeSpecifiers);

    const statements = guardItems(body.body);
    const statement = guardNode(statements[0]);

    if (statements.length !== 1 || statement.type !== "ReturnStatement")
      throw new TypeError("A selected startup import thunk has no sole direct return");

    return guardImport(statement.argument, program, runtimeSpecifiers);
  });

  if (jointRouteSpecifiers) {
    const call = guardExpression(elements[3]);
    const callee = guardExpression(call.callee);
    const args = guardItems(call.arguments);
    const role = guardExpression(args[0]);
    const thunk = guardExpression(args[1]);
    const batch = guardExpression(thunk.body);
    const batchArguments = guardItems(batch.arguments);
    const array = guardExpression(batchArguments[0]);

    if (
      call.type !== "CallExpression" ||
      guardMember(callee, "start") !== handle ||
      callee.computed === true ||
      args.length !== 2 ||
      role.type !== "Literal" ||
      role.value !== "route" ||
      thunk.type !== "ArrowFunctionExpression" ||
      thunk.async === true ||
      guardItems(thunk.params).length !== 0 ||
      batch.type !== "CallExpression" ||
      guardMember(batch.callee, "allSettled") !== "Promise" ||
      batchArguments.length !== 1 ||
      array.type !== "ArrayExpression"
    )
      throw new TypeError("The joint request entry lost its construction-owned route import batch");

    ownerNodes.push(guardExpression(callee.object));
    jointRouteSpecifiers.push(
      ...guardItems(array.elements).map((element) =>
        guardImport(element, program, runtimeSpecifiers),
      ),
    );
  }

  const ownerReferences = guardNodes(
    fn.body,
    (node) => node.type === "Identifier" && node.name === handle,
  );

  if (
    ownerReferences.length !== (jointRouteSpecifiers ? 4 : 3) ||
    ownerReferences.some((node) => !ownerNodes.includes(node))
  )
    throw new TypeError(
      jointRouteSpecifiers
        ? "The construction-owned startup import handle escaped its selected roles"
        : "The construction-owned startup import handle escaped its three roles",
    );

  return Object.freeze([specifiers[0]!, specifiers[1]!, specifiers[2]!] as const);
}

function assertPerOwnerInputValue(
  filename: string,
  source: string,
  selection: NativePerOwnerSelectionV1,
  runtimeSpecifiers: ReadonlySet<string>,
): readonly [string, string, string] {
  const program = guardProgram(filename, source);
  const exportName = selection.factory.exportName;
  const exported = program.filter(
    (statement) =>
      statement.type === "ExportNamedDeclaration" &&
      (guardName(guardNode(statement.declaration).id) === exportName ||
        guardItems(statement.specifiers)
          .map(guardNode)
          .some(
            (specifier) =>
              guardName(specifier.exported) === exportName &&
              guardName(specifier.local) === exportName,
          )),
  );
  const fn = guardFunction(program, exportName);
  const returned = guardReturn(fn);
  const body = guardItems(guardNode(fn.body).body).map(guardNode);
  const properties = guardItems(returned.properties).map(guardNode);
  const input = guardProperty(returned, "input");
  const requestRuntime = guardProperty(returned, "requestRuntime");
  const args = guardItems(input.arguments);
  const factoryName = guardMember(input.callee, "createEntryInput");
  const plansName = guardMember(args[1], "plans");
  const runtimeName = guardName(requestRuntime);

  if (
    exported.length !== 1 ||
    fn.async !== true ||
    body.length !== 2 ||
    body[0]!.type !== "VariableDeclaration" ||
    guardItems(body[0]!.declarations).length !== 1 ||
    body[1]!.type !== "ReturnStatement" ||
    returned.type !== "ObjectExpression" ||
    properties.length !== 2 ||
    properties.some(
      (property, index) =>
        property.type !== "Property" ||
        property.computed === true ||
        guardName(property.key) !== ["input", "requestRuntime"][index],
    ) ||
    requestRuntime.type !== "Identifier" ||
    !factoryName ||
    !plansName ||
    !runtimeName ||
    input.type !== "CallExpression" ||
    args.length !== (selection.routeData ? 3 : 2) ||
    guardExpression(args[0]).type !== "Literal" ||
    guardName(args[0]) !== selection.buildIdentity
  )
    throw new TypeError("The per-owner export lost its selected input and Runtime bindings");

  assertSelectedRouteData(args[2], selection.routeData);
  const tuples = guardItems(guardNode(fn.body).body)
    .map(guardNode)
    .filter((statement) => statement.type === "VariableDeclaration")
    .flatMap((statement) => guardItems(statement.declarations).map(guardNode))
    .filter(
      (declaration) =>
        guardNode(declaration.id).type === "ArrayPattern" &&
        [factoryName, plansName, runtimeName].every(
          (name, index) =>
            guardName(guardItems(guardNode(declaration.id).elements)[index]) === name,
        ),
    );

  if (tuples.length !== 1 || guardItems(guardNode(tuples[0]!.id).elements).length !== 3)
    throw new TypeError("The per-owner import tuple differs from the returned bindings");

  return guardTrackedStartupImports(fn, tuples[0]!, program, runtimeSpecifiers);
}

function nativeGuardFactoryFlow(
  filename: string,
  source: string,
  buildIdentity: string,
  runtimeSpecifiers: ReadonlySet<string>,
  routeData?: NativePerOwnerSelectionV1["routeData"],
  paired = false,
  jointRouteData?: NativePerOwnerSelectionV1["routeData"],
) {
  const program = guardProgram(filename, source);
  const selectedEntry = guardDefault(program);
  const entryName = selectedEntry.type === "Identifier" ? guardName(selectedEntry) : undefined;
  const entry = entryName ? guardAwaited(guardLocal(program, entryName).declaration.init) : {};
  const bridgeName = guardMember(guardNode(entry).callee, "createEntry");
  const args = guardItems(guardNode(entry).arguments);
  const inputName = guardName(args[0]);

  if (
    guardNode(entry).type !== "CallExpression" ||
    !bridgeName ||
    !inputName ||
    guardExpression(args[0]).type !== "Identifier" ||
    guardMember(args[1], "entryCapability") !== bridgeName ||
    args.length !== 3
  )
    throw new TypeError("The native guard population lost the actual bridge input callback");

  const bridgeImports = program
    .filter((item) => item.type === "ImportDeclaration")
    .flatMap((item) =>
      guardItems(item.specifiers)
        .map(guardNode)
        .filter(
          (binding) =>
            binding.type === "ImportNamespaceSpecifier" && guardName(binding.local) === bridgeName,
        )
        .map(() => guardName(item.source)),
    );

  if (bridgeImports.length !== 1 || !bridgeImports[0])
    throw new TypeError("The native guard population has no unique selected bridge import");

  const input = guardFunction(program, inputName);
  const returned = guardReturn(input);
  const factoryName = guardMember(returned.callee, "createEntryInput");
  const inputArgs = guardItems(returned.arguments);
  const plansName = guardMember(inputArgs[1], "plans");
  const joint = jointRouteData !== undefined;
  const value = guardExpression(inputArgs[2]);
  const absentRouteData =
    joint &&
    ((value.type === "Identifier" && guardName(value) === "undefined") ||
      (value.type === "UnaryExpression" &&
        value.operator === "void" &&
        guardExpression(value.argument).value === 0));
  const selectedRouteData =
    routeData ?? (!absentRouteData && inputArgs.length >= 3 ? jointRouteData : undefined);

  if (
    returned.type !== "CallExpression" ||
    !factoryName ||
    !plansName ||
    inputArgs.length !== (joint ? 4 : selectedRouteData ? 3 : 2) ||
    guardName(inputArgs[0]) !== buildIdentity ||
    (joint &&
      (guardExpression(inputArgs[3]).type !== "Identifier" ||
        guardName(inputArgs[3]) !== "routeModules"))
  )
    throw new TypeError("The native guard population is not returned by the actual input factory");

  assertSelectedRouteData(absentRouteData ? undefined : inputArgs[2], selectedRouteData);

  const tuples = guardItems(guardNode(input.body).body)
    .map(guardNode)
    .filter((statement) => statement.type === "VariableDeclaration")
    .flatMap((statement) => guardItems(statement.declarations).map(guardNode))
    .filter(
      (declaration) =>
        guardNode(declaration.id).type === "ArrayPattern" &&
        guardName(guardItems(guardNode(declaration.id).elements)[0]) === factoryName &&
        guardName(guardItems(guardNode(declaration.id).elements)[1]) === plansName,
    );

  if (tuples.length !== 1)
    throw new TypeError("The native guard factory receiver lost its original import tuple");

  const consumer = guardExpression(args[2]);
  const consumerParameters = guardItems(consumer.params).map(guardName);
  const consumerReturn = guardReturn(consumer);
  const constructName = guardName(consumerReturn.callee);

  if (
    consumer.type !== "ArrowFunctionExpression" ||
    consumerParameters.length !== 2 ||
    !constructName ||
    guardExpression(consumerReturn.callee).type !== "Identifier" ||
    consumerReturn.type !== "CallExpression" ||
    guardItems(consumerReturn.arguments).length !== 2 ||
    guardItems(consumerReturn.arguments).some(
      (value) => guardExpression(value).type !== "Identifier",
    ) ||
    guardName(guardItems(consumerReturn.arguments)[0]) !== consumerParameters[0] ||
    guardName(guardItems(consumerReturn.arguments)[1]) !== consumerParameters[1]
  )
    throw new TypeError(
      "The native guard population is not forwarded by its actual bridge consumer",
    );

  const assignments = guardItems(guardNode(input.body).body)
    .map(guardNode)
    .filter((statement) => statement.type === "ExpressionStatement")
    .map((statement) => guardExpression(statement.expression))
    .filter(
      (expression) =>
        expression.type === "AssignmentExpression" &&
        expression.operator === "=" &&
        guardName(expression.left) === constructName,
    );

  if (assignments.length !== 1)
    throw new TypeError("The native guard input callback lost its actual construction closure");

  const construct = guardExpression(assignments[0]!.right);
  const constructParameters = guardItems(construct.params).map(guardName);
  const constructBody = guardItems(guardNode(construct.body).body).map(guardNode);
  const entryValue = guardProperty(guardReturn(construct), "entry");
  const constructedEntryName = guardName(entryValue);
  const constructedEntry = constructedEntryName
    ? guardExpression(guardLocal(constructBody, constructedEntryName).declaration.init)
    : {};
  const runtimeName = guardMember(
    guardNode(constructedEntry).callee,
    "createFilesystemServerEntry",
  );
  const requestName = guardName(guardItems(guardNode(constructedEntry).arguments)[0]);
  const requestValue = requestName
    ? guardExpression(guardLocal(constructBody, requestName).declaration.init)
    : {};
  const requestFields = guardItems(guardNode(requestValue).properties).map(guardNode);
  const spreads = requestFields.filter((field) => field.type === "SpreadElement");

  if (
    construct.type !== "ArrowFunctionExpression" ||
    constructParameters.length !== 2 ||
    entryValue.type !== "Identifier" ||
    !constructedEntryName ||
    !runtimeName ||
    !requestName ||
    guardNode(constructedEntry).type !== "CallExpression" ||
    guardExpression(guardItems(guardNode(constructedEntry).arguments)[0]).type !== "Identifier" ||
    guardItems(guardNode(constructedEntry).arguments).length !== 1 ||
    guardNode(requestValue).type !== "ObjectExpression" ||
    spreads.length !== 1 ||
    guardExpression(spreads[0]!.argument).type !== "Identifier" ||
    guardName(spreads[0]!.argument) !== constructParameters[0] ||
    requestFields.some(
      (field) =>
        field.type !== "SpreadElement" &&
        (field.type !== "Property" ||
          field.computed === true ||
          ![
            "nativeRuntime",
            "closureBindings",
            "moduleCustody",
            "runRequestSessionLifetime",
          ].includes(String(guardName(field.key)))),
    )
  )
    throw new TypeError(
      "The native guard factory input is not consumed by its actual Hosting constructor",
    );

  if (
    guardMember(guardProperty(requestValue, "nativeRuntime"), "__hesperia_native_owner_v1") !==
      bridgeName ||
    guardName(guardProperty(requestValue, "closureBindings")) !== constructParameters[1] ||
    guardProperty(requestValue, "closureBindings").type !== "Identifier" ||
    guardMember(guardProperty(requestValue, "moduleCustody"), "moduleCustody") !== bridgeName ||
    guardMember(
      guardProperty(requestValue, "runRequestSessionLifetime"),
      "runRequestSessionLifetime",
    ) !== bridgeName ||
    guardBindingNames(constructBody).includes(bridgeName) ||
    guardBindingNames(constructBody).includes(runtimeName)
  )
    throw new TypeError("The native guard consumer changed its actual bridge ownership fields");

  const tuple = tuples[0]!;
  const tupleNames = guardItems(guardNode(tuple.id).elements).map(guardName);

  if (tupleNames[2] !== runtimeName)
    throw new TypeError(
      "The native guard consumer uses a different Hosting namespace than its actual import tuple",
    );

  const all = guardAwaited(tuple.init);
  const elements = guardItems(guardNode(guardItems(all.arguments)[0]).elements);

  if (
    all.type !== "CallExpression" ||
    guardMember(all.callee, "all") !== "Promise" ||
    guardItems(all.arguments).length !== 1 ||
    elements.length !== (joint ? 4 : 3) ||
    (joint && (tupleNames.length !== 4 || tupleNames[3] !== "routeResults"))
  )
    throw new TypeError("The native guard input callback changed its actual import roles");

  const tracked = elements.every(
    (element) =>
      guardExpression(element).type === "CallExpression" &&
      guardMember(guardExpression(element).callee, "start") !== undefined,
  );
  const routeSpecifiers: string[] = [];
  const imports =
    paired || tracked || joint
      ? guardTrackedStartupImports(
          input,
          tuple,
          program,
          runtimeSpecifiers,
          joint ? routeSpecifiers : undefined,
        )
      : elements.map((element) => guardImport(element, program, runtimeSpecifiers));

  return Object.freeze({
    bridgeSpecifier: bridgeImports[0],
    factorySpecifier: imports[0]!,
    plansSpecifier: imports[1]!,
    hostingSpecifier: imports[2]!,
    ...(joint ? { routeSpecifiers: Object.freeze(routeSpecifiers) } : {}),
  });
}

function isNativeRouteDataSpread(value: unknown): boolean {
  const spread = guardNode(value);
  const conditional = guardExpression(spread.argument);
  const test = guardExpression(conditional.test);
  const left = guardExpression(test.left);
  const right = guardExpression(test.right);
  const isUndefined = (node: Data): boolean =>
    (node.type === "Identifier" && node.name === "undefined") ||
    (node.type === "UnaryExpression" &&
      node.operator === "void" &&
      guardExpression(node.argument).type === "Literal" &&
      guardExpression(node.argument).value === 0);
  const empty = guardExpression(conditional.consequent);
  const present = guardExpression(conditional.alternate);
  const fields = guardItems(present.properties).map(guardNode);
  const field = fields[0];

  return (
    spread.type === "SpreadElement" &&
    conditional.type === "ConditionalExpression" &&
    test.type === "BinaryExpression" &&
    test.operator === "===" &&
    ((guardName(left) === "routeData" && isUndefined(right)) ||
      (guardName(right) === "routeData" && isUndefined(left))) &&
    empty.type === "ObjectExpression" &&
    guardItems(empty.properties).length === 0 &&
    present.type === "ObjectExpression" &&
    fields.length === 1 &&
    !!field &&
    field.type === "Property" &&
    field.computed !== true &&
    field.kind === "init" &&
    field.method !== true &&
    guardName(field.key) === "routeData" &&
    guardExpression(field.value).type === "Identifier" &&
    guardName(field.value) === "routeData"
  );
}

function nativeGuardManifest(filename: string, source: string): Data {
  const program = guardProgram(filename, source);
  const factory = guardFunction(program, "createEntryInput");

  const returned = guardReturn(factory);
  const reference = guardProperty(returned, "manifest");
  const declaration = guardLocal(program, "manifest");

  if (
    reference.type !== "Identifier" ||
    guardName(reference) !== "manifest" ||
    declaration.statement.kind !== "const" ||
    guardItems(returned.properties).some((raw) => {
      const property = guardNode(raw);

      return property.type === "SpreadElement"
        ? !isNativeRouteDataSpread(property)
        : property.type !== "Property" || property.computed === true;
    }) ||
    guardItems(returned.properties).filter((raw) => guardNode(raw).type === "SpreadElement")
      .length > 1 ||
    guardBindingNames(guardItems(guardNode(factory.body).body).map(guardNode)).includes(
      "manifest",
    ) ||
    guardNodes(factory.params, (node) => node.type === "Identifier" && node.name === "manifest")
      .length
  )
    throw new TypeError(
      "The native guard input factory does not return its immutable captured manifest",
    );

  const inspect = (value: unknown, parent?: Data, field?: string): void => {
    if (Array.isArray(value)) {
      for (const item of value) inspect(item, parent, field);

      return;
    }

    const node = guardNode(value);

    if (
      node.type === "Identifier" &&
      node.name === "manifest" &&
      node !== declaration.declaration.id &&
      node !== reference &&
      !(parent?.type === "Property" && parent.computed !== true && field === "key")
    )
      throw new TypeError(
        "The native guard factory manifest has another reference or mutation owner",
      );

    for (const [key, child] of Object.entries(node))
      if (child && typeof child === "object") inspect(child, node, key);
  };

  inspect(program);

  return jsonObject(
    readNativeStaticInputFactoryValue(filename, source, "manifest"),
    "native guard factory manifest",
  );
}

function nativeFirstCompositionCases(
  filename: string,
  source: string,
  runtimeSpecifiers: ReadonlySet<string>,
): readonly { readonly key: string; readonly specifier: string }[] {
  const program = guardProgram(filename, source);
  const factory = guardFunction(program, "createEntryInput");
  const loader = guardProperty(guardReturn(factory), "loadComposition");
  const body = guardExpression(loader.body);
  const statements = guardItems(body.body).map(guardNode);

  if (
    loader.type !== "ArrowFunctionExpression" ||
    body.type !== "BlockStatement" ||
    statements.length !== 2 ||
    statements[0]!.type !== "VariableDeclaration" ||
    statements[1]!.type !== "SwitchStatement"
  )
    throw new TypeError("The request input lost its ordered composition switch");

  const declarations = guardItems(statements[0]!.declarations).map(guardNode);
  const keyName = declarations.length === 1 ? guardName(declarations[0]!.id) : undefined;

  if (!keyName || guardName(statements[1]!.discriminant) !== keyName)
    throw new TypeError("The composition switch lost its local route key");

  const cases = guardItems(statements[1]!.cases).map(guardNode);

  if (cases.length < 2 || cases[cases.length - 1]!.test !== null)
    throw new TypeError("The composition switch has no cases or terminal default");

  const seen = new Set<string>();
  const result = cases.slice(0, -1).map((item) => {
    const test = guardExpression(item.test);
    const key = test.type === "Literal" ? guardName(test) : undefined;
    const consequent = guardItems(item.consequent).map(guardNode);

    if (
      !key ||
      seen.has(key) ||
      consequent.length !== 1 ||
      consequent[0]!.type !== "ReturnStatement"
    )
      throw new TypeError("The composition switch has an invalid ordered case");

    seen.add(key);
    const specifier = guardImport(consequent[0]!.argument, program, runtimeSpecifiers);

    if (!specifier.startsWith("./") && !specifier.startsWith("../"))
      throw new TypeError("The composition switch must import its generated source relatively");

    return Object.freeze({ key, specifier });
  });

  return Object.freeze(result);
}

function requestImportGuardMember(value: unknown, property: string): string | undefined {
  const node = guardExpression(value);

  return node.computed === true ? undefined : guardMember(node, property);
}

function requestImportGuardBindingHas(value: unknown, names: ReadonlySet<string>): boolean {
  const node = guardExpression(value);
  const name = node.type === "Identifier" ? guardName(node) : undefined;

  if (name !== undefined) return names.has(name);

  if (node.type === "AssignmentPattern" || node.type === "RestElement")
    return requestImportGuardBindingHas(node.left ?? node.argument, names);

  if (node.type === "ArrayPattern")
    return guardItems(node.elements).some((item) => requestImportGuardBindingHas(item, names));

  if (node.type === "ObjectPattern")
    return guardItems(node.properties).some((item) => {
      const property = guardNode(item);

      return requestImportGuardBindingHas(
        property.type === "RestElement" ? property.argument : property.value,
        names,
      );
    });

  return false;
}

function validateRequestImportPageEmission(
  row: NativeRequestImportWitnessV1["sites"][number],
  page: NativeSourceEmissionOriginalV1,
  expectedCarrierCount: number,
  componentIds: readonly string[],
): {
  readonly sealSpecifier: string;
  readonly bridgeSpecifier: string;
  readonly runtimeSpecifier: string;
} {
  const program = guardProgram(page.filename, page.code);
  const descriptor = guardLocal(program, row.descriptorExport);
  const seal = guardExpression(descriptor.declaration.init);
  const sealArguments = guardItems(seal.arguments).map(guardExpression);
  const sealName = requestImportGuardMember(seal.callee, "sealNativeRequestImportCarrier");
  const exportedDescriptors = program.filter((statement) => {
    if (statement.type !== "ExportNamedDeclaration" || statement.source) return false;

    const declaration = guardNode(statement.declaration);

    return (
      declaration.type === "VariableDeclaration" &&
      guardItems(declaration.declarations).some(
        (item) => guardName(guardNode(item).id) === row.descriptorExport,
      )
    );
  });
  const sealImports = program.filter(
    (statement) =>
      statement.type === "ImportDeclaration" &&
      guardItems(statement.specifiers)
        .map(guardNode)
        .some(
          (specifier) =>
            specifier.type === "ImportNamespaceSpecifier" &&
            guardName(specifier.local) === sealName,
        ),
  );

  if (
    descriptor.statement.kind !== "const" ||
    exportedDescriptors.length !== 1 ||
    seal.type !== "CallExpression" ||
    !sealName ||
    sealImports.length !== 1 ||
    sealArguments.length !== 2 ||
    sealArguments[0]!.type !== "ArrayExpression" ||
    sealArguments[1]!.type !== "ArrayExpression"
  )
    throw new TypeError("A request-import descriptor has no fixed carrier seal");

  const descriptors = guardItems(sealArguments[0]!.elements).map(guardExpression);

  if (descriptors.length !== componentIds.length)
    throw new TypeError("A request-import descriptor lost its complete component population");

  for (let index = 0; index < descriptors.length; index++) {
    const descriptorValue = descriptors[index]!;
    const properties = guardItems(descriptorValue.properties).map(guardNode);

    if (
      descriptorValue.type !== "ObjectExpression" ||
      properties.length !== 3 ||
      properties.some((property) => property.type !== "Property" || property.computed === true) ||
      guardName(properties[0]!.key) !== "componentId" ||
      guardExpression(properties[0]!.value).type !== "Literal" ||
      guardName(properties[0]!.value) !== componentIds[index] ||
      guardName(properties[1]!.key) !== "resume" ||
      guardExpression(properties[1]!.value).type !== "Identifier" ||
      guardName(properties[2]!.key) !== "sourceUses" ||
      guardExpression(properties[2]!.value).type !== "Identifier"
    )
      throw new TypeError("A request-import descriptor can call out before its carrier seal");
  }

  const carrier = guardItems(sealArguments[1]!.elements);
  const thunkName = guardName(carrier[row.carrierIndex]);

  if (
    !thunkName ||
    carrier.length !== expectedCarrierCount ||
    carrier.some((element) => guardExpression(element).type !== "Identifier") ||
    new Set(carrier.map(guardName)).size !== carrier.length
  )
    throw new TypeError("A request-import carrier lost its exact thunk binding");

  const thunk = guardLocal(program, thunkName);
  const thunkValue = guardExpression(thunk.declaration.init);
  const thunkImport = guardExpression(thunkValue.body);

  if (
    thunk.statement.kind !== "const" ||
    thunkValue.type !== "ArrowFunctionExpression" ||
    guardItems(thunkValue.params).length !== 0 ||
    thunkImport.type !== "ImportExpression" ||
    guardExpression(thunkImport.source).type !== "Literal" ||
    guardName(thunkImport.source) !== row.literalSpecifier ||
    (thunkImport.options !== null && thunkImport.options !== undefined) ||
    (thunkImport.phase !== null && thunkImport.phase !== undefined)
  )
    throw new TypeError("A request-import carrier entry is not its fixed literal thunk");

  const components = guardNodes(program, (node) => {
    if (node.type !== "CallExpression" || !requestImportGuardMember(node.callee, "defineComponent"))
      return false;

    const args = guardItems(node.arguments).map(guardExpression);
    const options = args[1];
    const properties =
      options?.type === "ObjectExpression" ? guardItems(options.properties).map(guardNode) : [];
    const ids = properties.filter(
      (property) =>
        property.type === "Property" &&
        property.computed !== true &&
        guardName(property.key) === "id",
    );

    return (
      properties.every((property) => property.type === "Property" && property.computed !== true) &&
      ids.length === 1 &&
      guardExpression(ids[0]!.value).type === "Literal" &&
      guardName(ids[0]!.value) === row.componentId
    );
  });

  if (components.length !== 1)
    throw new TypeError("A request-import Page has no unique compiled component identity");

  const componentArguments = guardItems(components[0]!.arguments).map(guardExpression);
  const runtimeName = requestImportGuardMember(components[0]!.callee, "defineComponent");
  const factory = componentArguments[0];
  const owner = factory
    ? guardName(guardItems(factory.params)[row.ownerParameterIndex])
    : undefined;

  if (
    !factory ||
    factory.type !== "ArrowFunctionExpression" ||
    !owner ||
    guardExpression(guardItems(factory.params)[0]).type !== "Identifier" ||
    row.ownerParameterIndex !== 0
  )
    throw new TypeError("A request-import Page has no fixed component Owner parameter");

  const bodyCalls: Data[] = [];
  const visit = (value: unknown, parent?: Data, generatorDepth = 0): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, parent, generatorDepth);
      return;
    }

    const node = guardNode(value);

    if (
      node.type === "ArrowFunctionExpression" ||
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression"
    ) {
      const args = parent?.type === "CallExpression" ? guardItems(parent.arguments) : [];

      if (
        generatorDepth !== 0 ||
        node.type !== "FunctionExpression" ||
        node.generator !== true ||
        !parent ||
        requestImportGuardMember(parent.callee, "runAsyncBody") !== runtimeName ||
        args.length !== 2 ||
        guardName(args[0]) !== owner ||
        args[1] !== value
      )
        return;
    }

    if (node.type === "CallExpression") bodyCalls.push(node);

    const nextDepth = node.type === "FunctionExpression" ? generatorDepth + 1 : generatorDepth;

    for (const child of Object.values(node))
      if (child && typeof child === "object") visit(child, node, nextDepth);
  };

  visit(factory.body);

  const matching = bodyCalls.filter((node) => {
    if (
      node.type !== "CallExpression" ||
      requestImportGuardMember(node.callee, "registerModuleImport") !== runtimeName
    )
      return false;

    const args = guardItems(node.arguments).map(guardExpression);
    const conditional = args.length === 1 ? args[0] : undefined;

    if (!conditional || conditional.type !== "ConditionalExpression") return false;

    const test = guardExpression(conditional.test);
    const owned = guardExpression(conditional.consequent);
    const fallback = guardExpression(conditional.alternate);
    const bridge = requestImportGuardMember(test.callee, "isNativeRequestImportOwner");
    const ownedBridge = requestImportGuardMember(owned.callee, "requestOwnedModuleImport");
    const testArguments = guardItems(test.arguments);
    const ownedArguments = guardItems(owned.arguments);

    return (
      test.type === "CallExpression" &&
      owned.type === "CallExpression" &&
      bridge !== undefined &&
      bridge === ownedBridge &&
      testArguments.length === 2 &&
      ownedArguments.length === 2 &&
      guardExpression(testArguments[0]).type === "Identifier" &&
      guardExpression(ownedArguments[0]).type === "Identifier" &&
      guardExpression(testArguments[1]).type === "Identifier" &&
      guardExpression(ownedArguments[1]).type === "Identifier" &&
      guardName(testArguments[0]) === owner &&
      guardName(ownedArguments[0]) === owner &&
      guardName(testArguments[1]) === thunkName &&
      guardName(ownedArguments[1]) === thunkName &&
      fallback.type === "ImportExpression" &&
      guardExpression(fallback.source).type === "Literal" &&
      guardName(fallback.source) === row.literalSpecifier &&
      (fallback.options === null || fallback.options === undefined) &&
      (fallback.phase === null || fallback.phase === undefined)
    );
  });

  if (matching.length !== 1)
    throw new TypeError("A request-import site lost its unique Owner, thunk, and direct fallback");

  const registered = guardItems(matching[0]!.arguments).map(guardExpression)[0]!;
  const bridgeName = requestImportGuardMember(
    guardExpression(registered.test).callee,
    "isNativeRequestImportOwner",
  );
  const bridgeImports = program.filter(
    (statement) =>
      statement.type === "ImportDeclaration" &&
      guardItems(statement.specifiers)
        .map(guardNode)
        .some(
          (specifier) =>
            specifier.type === "ImportNamespaceSpecifier" &&
            guardName(specifier.local) === bridgeName,
        ),
  );

  if (!runtimeName || !bridgeName || bridgeImports.length !== 1)
    throw new TypeError("A request-import site lost its private bridge or Runtime binding");

  const protectedNames = new Set([owner, thunkName, bridgeName, runtimeName]);
  const shadowed = guardNodes(factory.body, (node) => {
    if (node.type === "VariableDeclarator" || node.type === "ClassDeclaration")
      return requestImportGuardBindingHas(node.id, protectedNames);

    if (node.type === "CatchClause")
      return requestImportGuardBindingHas(node.param, protectedNames);

    if (node.type === "AssignmentExpression")
      return requestImportGuardBindingHas(node.left, protectedNames);

    if (node.type === "UpdateExpression")
      return requestImportGuardBindingHas(node.argument, protectedNames);

    if (
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression"
    )
      return (
        requestImportGuardBindingHas(node.id, protectedNames) ||
        guardItems(node.params).some((parameter) =>
          requestImportGuardBindingHas(parameter, protectedNames),
        )
      );

    return false;
  });

  if (protectedNames.size !== 4 || shadowed.length !== 0)
    throw new TypeError("A request-import component changes one of its owned bindings");

  const runtimeImports = program.filter(
    (statement) =>
      statement.type === "ImportDeclaration" &&
      guardItems(statement.specifiers)
        .map(guardNode)
        .some(
          (specifier) =>
            specifier.type === "ImportNamespaceSpecifier" &&
            guardName(specifier.local) === runtimeName,
        ),
  );
  const sealSpecifier = guardName(sealImports[0]!.source);
  const bridgeSpecifier = guardName(bridgeImports[0]!.source);
  const runtimeSpecifier =
    runtimeImports.length === 1 ? guardName(runtimeImports[0]!.source) : undefined;

  if (!sealSpecifier || !bridgeSpecifier || !runtimeSpecifier)
    throw new TypeError("A request-import site has no exact compiler-owned import specifiers");

  return Object.freeze({ sealSpecifier, bridgeSpecifier, runtimeSpecifier });
}

function assertRequestImportAuthoredSite(
  row: NativeRequestImportWitnessV1["sites"][number],
  page: SourceRecord,
): void {
  const parsed = parseSync(page.filename, page.source, {
    lang: /\.tsx$/iu.test(page.filename) ? "tsx" : /\.[cm]?ts$/iu.test(page.filename) ? "ts" : "js",
    astType: "ts",
    sourceType: "module",
    range: true,
  });

  if (parsed.errors.length)
    throw new TypeError("A request-import Page has invalid retained authored syntax");

  const matches = guardNodes(
    parsed.program.body,
    (item) =>
      item.type === "ImportExpression" &&
      item.start === row.sourceSpan.start &&
      item.end === row.sourceSpan.end,
  );
  const expression = matches[0];

  if (
    matches.length !== 1 ||
    !expression ||
    guardExpression(expression.source).type !== "Literal" ||
    guardName(expression.source) !== row.literalSpecifier ||
    (expression.options !== null && expression.options !== undefined) ||
    (expression.phase !== null && expression.phase !== undefined)
  )
    throw new TypeError("A request-import source span does not name its exact authored import");
}

function validateRequestImportCarrierSource(
  capture: NativeRequestImportCaptureV1,
  page: NativeSourceEmissionOriginalV1,
  specifier: string,
  carrier: SourceRecord,
  target: NativeFinalServerClosureV2 | DevelopmentNativeClosureTargetsV2["server"],
): void {
  const root = target.projectRoot.constructorPath;
  const graph = target.checked.nativeRequestGraph.graph;

  if (graph.version !== 2)
    throw new TypeError("A request-import carrier requires the V2 native resolver graph");

  const { ownerRequest, stagedFiles } = capture;
  const carrierSubpath = "./internal/native-request-import-carrier";
  const carrierRequest = "hesperia/internal/native-request-import-carrier";
  const imports = guardProgram(ownerRequest.ownerFilename, ownerRequest.ownerSource).filter(
    (statement) =>
      statement.type === "ImportDeclaration" && guardName(statement.source) === carrierRequest,
  );

  if (
    imports.length !== 1 ||
    imports[0]!.importKind === "type" ||
    !guardItems(imports[0]!.specifiers)
      .map(guardNode)
      .some(
        (binding) =>
          binding.type === "ImportSpecifier" &&
          binding.importKind !== "type" &&
          guardName(binding.imported) === "readNativeRequestImportCarrier",
      )
  )
    throw new TypeError("The verified Native Owner has no exact request-import carrier import");

  const staged = stagedFiles.filter(
    (file) =>
      file.kind === "trusted-runtime-source" &&
      filenameKey(root, file.sourceFilename) === filenameKey(root, carrier.filename),
  );

  if (
    staged.length !== 1 ||
    staged[0]!.source !== carrier.source ||
    `sha256-${staged[0]!.sha256}` !== carrier.digest ||
    prefixedDigest(carrier.source) !== carrier.digest
  )
    throw new TypeError("The request-import carrier differs from its exact staged source");

  const ownerEdge = asData(
    requireResolvedNativeEdge(
      graph.edges,
      root,
      ownerRequest.ownerFilename,
      carrierRequest,
      carrier.filename,
      carrier.source,
      staged[0]!.sha256,
      "Native Owner carrier request",
    ),
    "Native Owner carrier edge",
  );
  const result = asData(ownerEdge.result, "Native Owner carrier result");
  const provenance = asData(result.provenance, "Native Owner carrier provenance");

  if (
    provenance.packageName !== "hesperia" ||
    provenance.packageSubpath !== carrierSubpath ||
    typeof provenance.packageManifest !== "string" ||
    filenameKey(root, provenance.packageManifest) !==
      filenameKey(root, ownerRequest.packageManifest)
  )
    throw new TypeError("The request-import carrier is not from the verified Native Owner package");

  for (const edges of [graph.edges, target.delivered.resolverGraph.edges])
    requireResolvedNativeEdge(
      edges,
      root,
      page.filename,
      specifier,
      carrier.filename,
      carrier.source,
      staged[0]!.sha256,
      "Page carrier alias",
    );
}

// This is only the checked-source half of the join; it does not authorize a thunk.
function validateRequestImportCompositionSources(
  capture: NativeRequestImportCaptureV1,
  witness: NativeRequestImportWitnessV1,
  factorySource: SourceRecord,
  factory: NativeSourceEmissionOriginalV1,
  emission: NativeSourceEmissionV1,
  checked: ReadonlyMap<string, SourceRecord>,
  native: ReadonlyMap<string, SourceRecord>,
  root: string,
  runtimeSpecifiers: ReadonlySet<string>,
  target: NativeFinalServerClosureV2 | DevelopmentNativeClosureTargetsV2["server"],
  generatedMap: readonly GeneratedNativeArtifactV1[],
): void {
  const checkedCases = nativeFirstCompositionCases(
    factorySource.filename,
    factorySource.source,
    runtimeSpecifiers,
  );
  const emittedCases = nativeFirstCompositionCases(
    factory.filename,
    factory.code,
    runtimeSpecifiers,
  );

  assertSameData(checkedCases, emittedCases, "request-import checked/emitted composition cases");

  const manifest = nativeGuardManifest(factorySource.filename, factorySource.source);

  assertSameData(
    manifest,
    nativeGuardManifest(factory.filename, factory.code),
    "request-import checked/emitted route manifest",
  );

  const pages = array(manifest.routes, "request-import page routes").map((value) =>
    jsonObject(value, "request-import page route"),
  );

  const resolve = (importer: string, specifier: string, kind: string): SourceRecord => {
    let selected: SourceRecord | undefined;

    for (const phase of [emission.census, emission.final]) {
      const callbacks = phase.requests.filter(
        (item) =>
          item.importer &&
          filenameKey(root, item.importer) === filenameKey(root, importer) &&
          item.specifier === specifier,
      );

      if (callbacks.length === 0)
        throw new TypeError("A request-import composition lost its actual resolver callback");

      for (const callback of callbacks) {
        const result = callback.selection;

        if (callback.kind !== kind || !result || result.kind !== "resolved")
          throw new TypeError("A request-import composition has an unproved resolver selection");

        const source = checked.get(filenameKey(root, result.filename));
        const captured = native.get(filenameKey(root, result.filename));

        if (
          !source ||
          !captured ||
          source.digest !== result.digest ||
          captured.digest !== result.digest ||
          source.source !== captured.source ||
          (selected && filenameKey(root, selected.filename) !== filenameKey(root, source.filename))
        )
          throw new TypeError(
            "A request-import resolver selection differs from its checked source",
          );

        selected = source;
      }
    }

    if (!selected) throw new TypeError("A request-import source selection is unavailable");
    return selected;
  };

  for (const row of witness.sites) {
    const key = JSON.stringify([row.view, row.routeId]);
    const cases = checkedCases.filter((item) => item.key === key);
    const selectedPages = pages.filter((page) => page.id === row.routeId);

    if (cases.length !== 1 || !cases[0] || selectedPages.length !== 1 || !selectedPages[0])
      throw new TypeError(
        "A request-import witness has no unique checked Page and composition case",
      );

    const pageFiles = jsonObject(selectedPages[0].files, "request-import Page files");
    const selectedPageFilename = nonempty(pageFiles.page, "request-import selected Page filename");

    if (filenameKey(root, selectedPageFilename) !== filenameKey(root, row.sourceFilename))
      throw new TypeError("A request-import witness differs from its selected Page role");

    const composition = resolve(factory.filename, cases[0].specifier, "dynamic-import");
    const original = emission.originals.filter(
      (item) => filenameKey(root, item.filename) === filenameKey(root, composition.filename),
    );

    if (
      original.length !== 1 ||
      original[0]!.origin !== "compiler" ||
      original[0]!.sourceDigest !== composition.digest
    )
      throw new TypeError("A request-import composition has no exact compiler output");

    const checkedProgram = guardProgram(composition.filename, composition.source);
    const emittedProgram = guardProgram(original[0]!.filename, original[0]!.code);
    const pageImports = (program: readonly Data[]) =>
      program.filter(
        (statement) =>
          statement.type === "ImportDeclaration" &&
          guardItems(statement.specifiers)
            .map(guardNode)
            .some(
              (specifier) =>
                specifier.type === "ImportDefaultSpecifier" &&
                guardName(specifier.local) === "Page",
            ),
      );
    const sourceImports = pageImports(checkedProgram);
    const emittedImports = pageImports(emittedProgram);
    const pageSpecifier =
      sourceImports.length === 1 ? guardName(sourceImports[0]!.source) : undefined;

    if (
      !pageSpecifier ||
      emittedImports.length !== 1 ||
      guardName(emittedImports[0]!.source) !== pageSpecifier
    )
      throw new TypeError("A request-import composition changed its actual Page import");

    const page = resolve(composition.filename, pageSpecifier, "import-statement");

    if (
      filenameKey(root, page.filename) !== filenameKey(root, row.sourceFilename) ||
      page.digest !== row.sourceDigest
    )
      throw new TypeError("A request-import Page differs from its checked source identity");

    assertRequestImportAuthoredSite(row, page);

    const origins = emission.origins.filter(
      (origin) =>
        (origin.role === undefined || origin.role === "worker-request") &&
        filenameKey(root, origin.filename) === filenameKey(root, page.filename),
    );

    if (
      origins.length !== 1 ||
      !origins[0] ||
      origins[0].sourceDigest !== row.sourceDigest ||
      origins[0].descriptorExport !== row.descriptorExport ||
      !origins[0].componentIds.includes(row.componentId)
    )
      throw new TypeError("A request-import Page lost its paired descriptor origin");

    const pageOutputs = emission.originals.filter(
      (item) => filenameKey(root, item.filename) === filenameKey(root, page.filename),
    );

    if (
      pageOutputs.length !== 1 ||
      !pageOutputs[0] ||
      pageOutputs[0].origin !== "compiler" ||
      pageOutputs[0].sourceDigest !== row.sourceDigest
    )
      throw new TypeError("A request-import Page has no exact compiler output");

    const pageSites = new Map<string, NativeRequestImportWitnessV1["sites"][number]>();

    for (const candidate of witness.sites) {
      if (filenameKey(root, candidate.sourceFilename) !== filenameKey(root, row.sourceFilename))
        continue;

      const position = JSON.stringify([candidate.sourceSpan.start, candidate.sourceSpan.end]);
      const prior = pageSites.get(position);

      if (
        prior &&
        (prior.sourceDigest !== candidate.sourceDigest ||
          prior.componentId !== candidate.componentId ||
          prior.literalSpecifier !== candidate.literalSpecifier ||
          prior.carrierIndex !== candidate.carrierIndex ||
          prior.descriptorExport !== candidate.descriptorExport)
      )
        throw new TypeError("Request-import routes disagree on one Page site");

      pageSites.set(position, candidate);
    }

    const orderedSites = [...pageSites.values()].sort(
      (left, right) =>
        left.sourceSpan.start - right.sourceSpan.start ||
        left.sourceSpan.end - right.sourceSpan.end,
    );

    if (orderedSites.some((site, index) => site.carrierIndex !== index))
      throw new TypeError("Request-import carrier order differs from the selected Page sites");

    const imports = validateRequestImportPageEmission(
      row,
      pageOutputs[0],
      orderedSites.length,
      origins[0].componentIds,
    );
    const generatedTarget = (specifier: string): string => {
      const aliases = target.delivered.invocation.generatedImports.filter(
        ([name]) => name === specifier,
      );

      if (aliases.length !== 1 || !aliases[0])
        throw new TypeError("A request-import compiler alias has no unique generated target");

      return aliases[0][1];
    };
    const bridge = generatedMap[2];

    if (
      !bridge ||
      filenameKey(root, generatedTarget(imports.bridgeSpecifier)) !==
        filenameKey(root, bridge.sourceFilename) ||
      !runtimeSpecifiers.has(imports.runtimeSpecifier)
    )
      throw new TypeError("A request-import site selected a different bridge or Runtime");

    const carrierTarget = generatedTarget(imports.sealSpecifier);
    const carrier = native.get(filenameKey(root, carrierTarget));

    if (!carrier) throw new TypeError("The Page carrier alias has no exact checked native source");

    validateRequestImportCarrierSource(
      capture,
      pageOutputs[0],
      imports.sealSpecifier,
      carrier,
      target,
    );

    const reexports = emittedProgram.filter(
      (statement) =>
        statement.type === "ExportNamedDeclaration" &&
        guardName(statement.source) === pageSpecifier &&
        guardItems(statement.specifiers)
          .map(guardNode)
          .some(
            (specifier) =>
              specifier.type === "ExportSpecifier" &&
              guardName(specifier.local) === row.descriptorExport &&
              guardName(specifier.exported) === row.compositionExport,
          ),
    );

    if (reexports.length !== 1 || row.compositionExport === "then")
      throw new TypeError("A request-import composition has no exact direct descriptor re-export");
  }
}

function nativeJointRequestWrapperImports(
  filename: string,
  source: string,
): {
  readonly request: string;
  readonly plans: string;
} {
  const program = guardProgram(filename, source);
  const imports = program.filter(
    (statement) => statement.type === "ImportDeclaration" && statement.importKind !== "type",
  );
  const find = (imported: string, local: string): string => {
    const matches = imports.filter((statement) => {
      const bindings = guardItems(statement.specifiers).map(guardNode);

      return (
        bindings.length === 1 &&
        bindings[0]!.type === "ImportSpecifier" &&
        guardName(bindings[0]!.imported) === imported &&
        guardName(bindings[0]!.local) === local
      );
    });
    const specifier = matches.length === 1 ? guardName(matches[0]!.source) : undefined;

    if (!specifier || (!specifier.startsWith("./") && !specifier.startsWith("../")))
      throw new TypeError("The joint request wrapper lost an exact local source import");

    return specifier;
  };

  if (imports.length !== 2)
    throw new TypeError("The joint request wrapper changed its runtime import population");

  const request = find("createEntryInput", "createRequestInput");
  const plans = find("staticProviderPlans", "staticProviderPlans");

  if (request === plans)
    throw new TypeError("The joint request wrapper aliases its distinct input owners");

  return Object.freeze({ request, plans });
}

function normalizeNativeJointSyntax(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeNativeJointSyntax);
  if (value === null || typeof value !== "object") return value;
  const original = guardExpression(value);
  const node =
    original.type === "NewExpression" && guardName(original.callee) === "TypeError"
      ? { ...original, type: "CallExpression" }
      : original;

  return Object.fromEntries(
    Object.entries(node)
      .filter(
        ([key, child]) =>
          !(key === "optional" && child === false) &&
          ![
            "start",
            "end",
            "range",
            "loc",
            "raw",
            "typeAnnotation",
            "returnType",
            "typeParameters",
          ].includes(key),
      )
      .map(([key, child]) => [key, normalizeNativeJointSyntax(child)]),
  );
}

function assertNativeJointRequestWrapper(
  filename: string,
  source: string,
  buildIdentity: string,
  renderIdentity: string,
  manifest: Data,
): void {
  const program = guardProgram(filename, source);
  const runtimeStatements = program.filter((statement) => {
    if (statement.type === "TSTypeAliasDeclaration") return false;
    if (statement.type === "ImportDeclaration" && statement.importKind === "type") return false;
    return true;
  });
  const exported = runtimeStatements.filter(
    (statement) =>
      statement.type === "ExportNamedDeclaration" &&
      guardName(guardNode(statement.declaration).id) === "createEntryInput",
  );

  if (runtimeStatements.length !== 3 || exported.length !== 1)
    throw new TypeError("The joint request wrapper changed its executable source population");

  const fn = guardFunction(program, "createEntryInput");
  const params = guardItems(fn.params);

  if (
    params.length !== 4 ||
    params.some(
      (value, index) =>
        guardExpression(value).type !== "Identifier" ||
        guardName(value) !== ["buildIdentity", "plans", "routeData", "routeModules"][index],
    )
  )
    throw new TypeError("The joint request wrapper changed its forwarded arguments");

  const routeTreeIdentity =
    "sha256-" + createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
  const expected = `export function createEntryInput(buildIdentity, plans, routeData, routeModules) {
  if (buildIdentity !== ${JSON.stringify(buildIdentity)} ||
      staticProviderPlans.some((plan) => plan.buildIdentity !== buildIdentity || plan.routeTreeIdentity !== ${JSON.stringify(routeTreeIdentity)}))
    throw new TypeError("The request static-selection roster differs from its STATIC role");
  const requestInput = createRequestInput(buildIdentity, plans, routeData);
  return Object.freeze({ ...requestInput, staticSelectionPlans: staticProviderPlans, staticSelectionRenderIdentity: ${JSON.stringify(renderIdentity)}, staticPolicyRouteModules: routeModules });
}`;
  const expectedFunction = guardFunction(
    guardProgram("joint-request-wrapper.js", expected),
    "createEntryInput",
  );

  assertSameData(
    normalizeNativeJointSyntax(fn.body),
    normalizeNativeJointSyntax(expectedFunction.body),
    "joint request wrapper value flow",
  );
}

function assertJointRequestRouteValues(
  filename: string,
  source: string,
  routes: readonly { readonly routeId: string; readonly hasRoute: boolean }[],
): void {
  const program = guardProgram(filename, source);
  const selected = guardDefault(program);
  const entryName = guardName(selected);
  const entry = entryName ? guardAwaited(guardLocal(program, entryName).declaration.init) : {};
  const inputName = guardName(guardItems(entry.arguments)[0]);

  if (!inputName) throw new TypeError("The joint request entry lost its construction input");
  const input = guardFunction(program, inputName);
  const statements = guardItems(guardNode(input.body).body).map(guardNode);
  const namespaces = guardLocal(statements, "routeNamespaces");
  const modules = guardLocal(statements, "routeModules");

  if (namespaces.statement.kind !== "const" || modules.statement.kind !== "const")
    throw new TypeError("The joint request route values must be immutable locals");

  let index = 0;
  const rows = routes.map((route) =>
    route.hasRoute
      ? `Object.freeze({ routeId: ${JSON.stringify(route.routeId)}, kind: "route", routeNamespace: routeNamespaces[${index++}] })`
      : `Object.freeze({ routeId: ${JSON.stringify(route.routeId)}, kind: "scanner-absent" })`,
  );
  const expected = guardProgram(
    "joint-route-values.js",
    `function expected() {
    const routeNamespaces = routeResults.map((result) => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
    const routeModules = Object.freeze([${rows.join(", ")}]);
  }`,
  );
  const expectedBody = guardItems(guardNode(guardFunction(expected, "expected").body).body).map(
    guardNode,
  );

  assertSameData(
    normalizeNativeJointSyntax(namespaces.declaration.init),
    normalizeNativeJointSyntax(guardLocal(expectedBody, "routeNamespaces").declaration.init),
    "joint route namespace flow",
  );
  assertSameData(
    normalizeNativeJointSyntax(modules.declaration.init),
    normalizeNativeJointSyntax(guardLocal(expectedBody, "routeModules").declaration.init),
    "joint route module roster",
  );

  for (const [name, count] of [
    ["routeResults", 2],
    ["routeNamespaces", 1 + index],
    ["routeModules", 2],
  ] as const) {
    const references = guardNodes(
      input.body,
      (node) => node.type === "Identifier" && node.name === name,
    );

    if (references.length !== count)
      throw new TypeError(
        "A joint request route value escaped its exact construction flow: " + name,
      );
  }
}

function nativeGuardPopulation(
  emission: NativeSourceEmissionV1,
  target: NativeFinalServerClosureV2 | DevelopmentNativeClosureTargetsV2["server"],
  generatedMap: readonly GeneratedNativeArtifactV1[],
  buildIdentity: string,
  runtimeSpecifiers: ReadonlySet<string>,
  hostingFilename: string,
  hostingRouteData?: HostingRecordV3["routeData"],
  requestImports?: NativeRequestImportCaptureV1,
  jointSelection: NativeStaticProviderSelectionV1 | undefined = emission.staticProvider,
  jointRole: NativeStaticProviderRoleInputV1 | undefined = emission.staticProviderRole,
): NativeGuardPopulation {
  const root = target.projectRoot.constructorPath;
  const checked = sourceIndex(
    target.checked.sources.inputs,
    root,
    "native guard population checked sources",
  );
  const native = sourceIndex(
    target.checked.nativeRequestGraph.graph.sources,
    root,
    "native guard population native sources",
  );
  const entry = emission.originals.find(
    (item) =>
      filenameKey(root, item.filename) === filenameKey(root, emission.invocation.entrypoint),
  );
  const entrySource = checked.get(filenameKey(root, emission.invocation.entrypoint));

  if (
    !entry ||
    entry.origin !== "compiler" ||
    !entrySource ||
    entry.sourceDigest !== entrySource.digest
  )
    throw new TypeError("The native guard population has no selected original entry source");

  const selection = emission.selection;

  if (selection && hostingRouteData)
    assertSameData(selection.routeData, hostingRouteData, "per-owner and Hosting route data");

  const ordinaryRouteData = jointSelection === undefined ? hostingRouteData : undefined;
  const routeData = selection ? selection.routeData : ordinaryRouteData;
  const jointRouteData = jointSelection
    ? {
        renderIdentity: jointSelection.renderIdentity,
        serverEntry: { path: "entry.mjs", exportName: "default" as const },
      }
    : undefined;
  const flow = nativeGuardFactoryFlow(
    entry.filename,
    entry.code,
    buildIdentity,
    runtimeSpecifiers,
    routeData,
    selection !== undefined,
    jointRouteData,
  );
  const checkingFlow = nativeGuardFactoryFlow(
    entrySource.filename,
    entrySource.source,
    buildIdentity,
    runtimeSpecifiers,
    routeData,
    selection !== undefined,
    jointRouteData,
  );

  assertSameData(flow, checkingFlow, "native guard entry checked/emitted factory value flow");

  const requests = (specifier: string) =>
    emission.census.requests.filter(
      (item) =>
        item.importer &&
        filenameKey(root, item.importer) === filenameKey(root, entry.filename) &&
        item.specifier === specifier,
    );
  const factoryRequests = requests(flow.factorySpecifier);
  const selected = factoryRequests[0]?.selection;

  if (
    !factoryRequests.length ||
    !selected ||
    selected.kind !== "resolved" ||
    factoryRequests.some(
      (item) =>
        item.selection?.kind !== "resolved" ||
        filenameKey(root, item.selection.filename) !== filenameKey(root, selected.filename),
    )
  )
    throw new TypeError("The native guard population lost its actual factory callback selection");

  const factoryKey = filenameKey(root, selected.filename);
  const factory = emission.originals.find(
    (item) => filenameKey(root, item.filename) === factoryKey,
  );
  const factorySource = checked.get(factoryKey);
  const nativeFactory = native.get(factoryKey);
  const requestRoots = target.checked.nativeRequestGraph.invocation.requestRoots;
  const selectedPerOwner = emission.selection?.factory.sourceFilename;
  const perOwnerSource = selectedPerOwner
    ? checked.get(filenameKey(root, selectedPerOwner))
    : undefined;
  const perOwnerNative = selectedPerOwner
    ? native.get(filenameKey(root, selectedPerOwner))
    : undefined;

  if (
    !factory ||
    factory.origin !== "compiler" ||
    !factorySource ||
    !nativeFactory ||
    factory.sourceDigest !== selected.digest ||
    factorySource.digest !== selected.digest ||
    nativeFactory.source !== factorySource.source ||
    nativeFactory.digest !== selected.digest ||
    requestRoots.length !== (selectedPerOwner || jointSelection ? 2 : 1) ||
    filenameKey(root, requestRoots[0]!) !== factoryKey ||
    (jointSelection !== undefined &&
      filenameKey(root, requestRoots[1]!) !== filenameKey(root, entry.filename)) ||
    (selectedPerOwner !== undefined &&
      (filenameKey(root, requestRoots[1]!) !== filenameKey(root, selectedPerOwner) ||
        !perOwnerSource ||
        !perOwnerNative ||
        perOwnerSource.source !== perOwnerNative.source ||
        perOwnerSource.digest !== perOwnerNative.digest))
  )
    throw new TypeError(
      "The native guard population differs from its actual selected/checking factory source",
    );

  if (emission.selection && perOwnerSource) {
    const perOwnerOriginal = emission.originals.find(
      (item) =>
        filenameKey(root, item.filename) ===
        filenameKey(root, emission.selection!.factory.sourceFilename),
    );

    if (
      !perOwnerOriginal ||
      perOwnerOriginal.origin !== "compiler" ||
      perOwnerOriginal.sourceDigest !== perOwnerSource.digest
    )
      throw new TypeError("The per-owner input lost its checked and emitted source");

    const checkedImports = assertPerOwnerInputValue(
      perOwnerSource.filename,
      perOwnerSource.source,
      emission.selection,
      runtimeSpecifiers,
    );
    const emittedImports = assertPerOwnerInputValue(
      perOwnerOriginal.filename,
      perOwnerOriginal.code,
      emission.selection,
      runtimeSpecifiers,
    );

    assertSameData(checkedImports, emittedImports, "per-owner checked and emitted imports");
    assertSameData(
      checkedImports,
      [flow.factorySpecifier, flow.plansSpecifier, flow.hostingSpecifier],
      "singleton and per-owner actual import roles",
    );

    for (const [index, specifier] of checkedImports.entries()) {
      const originalCallbacks = requests(specifier);
      const pairedCallbacks: NativeSourceEmissionV1["census"]["requests"] =
        emission.census.requests.filter(
          (item) =>
            item.importer &&
            filenameKey(root, item.importer) === filenameKey(root, perOwnerOriginal.filename) &&
            item.specifier === specifier,
        );

      if (
        !originalCallbacks.length ||
        !pairedCallbacks.length ||
        pairedCallbacks.some((item) => item.kind !== "dynamic-import")
      )
        throw new TypeError("A per-owner import lacks its actual dynamic callback");

      for (const callback of pairedCallbacks) {
        if (index === 1) {
          if (originalCallbacks[0]!.selection !== null || callback.selection?.kind !== "resolved")
            throw new TypeError(
              "Paired plans callbacks lost their actual distinct resolver decisions",
            );
        } else
          assertSameData(
            callback.selection,
            originalCallbacks[0]!.selection,
            "paired import resolver selection",
          );

        assertSameData(
          callback.returned,
          originalCallbacks[0]!.returned,
          "paired import resolver return",
        );
      }
    }
  }

  const bridge = generatedMap[2];
  const bridgeRequests = requests(flow.bridgeSpecifier);
  const hostingRequests = requests(flow.hostingSpecifier);
  const plans = generatedMap[1];
  const planRequests = requests(flow.plansSpecifier);

  if (
    !plans ||
    !planRequests.length ||
    planRequests.some(
      (item) =>
        item.returned?.external !== true || item.returned.path !== "./" + plans.artifactPath,
    )
  )
    throw new TypeError("The native guard factory receives a different actual plans import");

  if (
    !bridge ||
    !bridgeRequests.length ||
    bridgeRequests.some(
      (item) =>
        item.selection?.kind !== "resolved" ||
        filenameKey(root, item.selection.filename) !== filenameKey(root, bridge.sourceFilename),
    ) ||
    !hostingRequests.length ||
    hostingRequests.some(
      (item) =>
        item.selection?.kind !== "resolved" ||
        filenameKey(root, item.selection.filename) !== filenameKey(root, hostingFilename),
    )
  )
    throw new TypeError(
      "The native guard population changed its actual bridge/Hosting consumer roles",
    );

  let manifestSource = factorySource;
  let manifestFactory = factory;
  let manifestFactoryKey = factoryKey;

  if (jointSelection) {
    const checkedImports = nativeJointRequestWrapperImports(
      factorySource.filename,
      factorySource.source,
    );
    const emittedImports = nativeJointRequestWrapperImports(factory.filename, factory.code);

    assertSameData(checkedImports, emittedImports, "joint request wrapper checked/emitted imports");
    const resolveImport = (specifier: string) => {
      const callbacks = emission.census.requests.filter(
        (item) =>
          item.importer &&
          filenameKey(root, item.importer) === factoryKey &&
          item.specifier === specifier,
      );
      const selection = callbacks[0]?.selection;

      if (
        !selection ||
        selection.kind !== "resolved" ||
        callbacks.some(
          (item) =>
            item.kind !== "import-statement" ||
            JSON.stringify(item.selection) !== JSON.stringify(selection),
        )
      )
        throw new TypeError("The joint request wrapper lost its exact import callback");

      const key = filenameKey(root, selection.filename);
      const checkedSource = checked.get(key);
      const nativeSource = native.get(key);
      const originals = emission.originals.filter(
        (item) =>
          filenameKey(root, item.filename) === key &&
          item.namespace === callbacks[0]?.returned?.namespace,
      );
      const original = originals[0];

      if (
        !checkedSource ||
        !nativeSource ||
        originals.length !== 1 ||
        !original ||
        original.origin !== "compiler" ||
        checkedSource.digest !== selection.digest ||
        nativeSource.digest !== selection.digest ||
        nativeSource.source !== checkedSource.source ||
        original.sourceDigest !== selection.digest ||
        callbacks.some(
          (item) =>
            !item.returned ||
            item.returned.external === true ||
            filenameKey(root, item.returned.path) !== key ||
            item.returned.namespace !== original.namespace,
        )
      )
        throw new TypeError("A joint request import differs from its checked and emitted source");

      const edges = target.checked.nativeRequestGraph.graph.edges.filter(
        (edge) =>
          filenameKey(root, edge.observed.from) === factoryKey &&
          edge.observed.specifier === specifier,
      );

      if (
        !edges.length ||
        edges.some((edge) => JSON.stringify(edge.result) !== JSON.stringify(selection))
      )
        throw new TypeError("A joint request import differs from its Native resolver edge");

      return { key, checkedSource, original };
    };
    const request = resolveImport(checkedImports.request);
    const plans = resolveImport(checkedImports.plans);

    if (
      plans.key !== filenameKey(root, jointSelection.plans.sourceFilename) ||
      plans.checkedSource.digest !== "sha256-" + jointSelection.plans.sourceSha256
    )
      throw new TypeError("The joint request wrapper selected a different STATIC plans source");

    manifestSource = request.checkedSource;
    manifestFactory = request.original;
    manifestFactoryKey = request.key;
    const manifest = nativeGuardManifest(manifestSource.filename, manifestSource.source);

    assertSameData(
      manifest,
      nativeGuardManifest(manifestFactory.filename, manifestFactory.code),
      "joint primary checked/emitted manifest",
    );
    assertNativeJointRequestWrapper(
      factorySource.filename,
      factorySource.source,
      buildIdentity,
      jointSelection.renderIdentity,
      manifest,
    );
    assertNativeJointRequestWrapper(
      factory.filename,
      factory.code,
      buildIdentity,
      jointSelection.renderIdentity,
      manifest,
    );

    if (!jointRole || !flow.routeSpecifiers)
      throw new TypeError("The joint request entry has no checked static route population");

    const requestRows = jointRole.requestStaticPageInputs.map((value) =>
      asData(value, "request static page input"),
    );
    const staticRows = jointRole.staticPageInputs.map((value) =>
      asData(value, "STATIC page input"),
    );
    const routeIds = requestRows.map((row) => nonempty(row.routeId, "request static page route"));

    assertSameData(
      routeIds,
      staticRows.map((row) => nonempty(row.routeId, "STATIC page route")),
      "joint checked static page order",
    );

    if (new Set(routeIds).size !== routeIds.length || routeIds.length === 0)
      throw new TypeError("The joint request static-page roster is empty or repeated");

    const manifestRoutes = array(manifest.routes, "joint request manifest routes").map((value) =>
      asData(value, "joint request manifest route"),
    );
    const routes: { readonly routeId: string; readonly hasRoute: boolean }[] = [];
    let routeIndex = 0;

    for (const [index, row] of requestRows.entries()) {
      const routeId = routeIds[index]!;
      const matches = manifestRoutes.filter((candidate) => candidate.id === routeId);
      const route = matches[0];

      if (matches.length !== 1 || !route)
        throw new TypeError("A joint request static page has no unique scanned route");

      const files = asData(route.files, "joint request route files");
      const declaration = asData(row.declaration, "joint request route declaration");

      if (files.route === undefined) {
        if (declaration.kind !== "scanner-absent")
          throw new TypeError("A joint request route absence differs from the scanner");

        routes.push(Object.freeze({ routeId, hasRoute: false }));
        continue;
      }

      const routeFilename = nonempty(files.route, "joint request route filename");
      const routeKey = filenameKey(root, routeFilename);
      const specifier = flow.routeSpecifiers[routeIndex++];
      const checkedRoute = checked.get(routeKey);
      const nativeRoute = native.get(routeKey);
      const callbacks: NativeSourceEmissionV1["census"]["requests"] =
        emission.census.requests.filter(
          (item) =>
            item.importer &&
            filenameKey(root, item.importer) === filenameKey(root, entry.filename) &&
            item.specifier === specifier,
        );
      const selectedRoute = callbacks[0]?.selection;
      const originals = emission.originals.filter(
        (item) =>
          filenameKey(root, item.filename) === routeKey &&
          item.namespace === callbacks[0]?.returned?.namespace,
      );

      if (
        !specifier ||
        !checkedRoute ||
        !nativeRoute ||
        (declaration.kind !== "absent" && declaration.kind !== "declared") ||
        filenameKey(root, nonempty(declaration.sourceFilename, "request route input source")) !==
          routeKey ||
        declaration.sourceDigest !== checkedRoute.digest ||
        nativeRoute.source !== checkedRoute.source ||
        nativeRoute.digest !== checkedRoute.digest ||
        !selectedRoute ||
        selectedRoute.kind !== "resolved" ||
        filenameKey(root, selectedRoute.filename) !== routeKey ||
        selectedRoute.digest !== checkedRoute.digest ||
        originals.length !== 1 ||
        originals[0]!.sourceDigest !== checkedRoute.digest ||
        !originals[0]!.namespace.startsWith("hesperia-native-request-") ||
        callbacks.some(
          (item) =>
            item.kind !== "dynamic-import" ||
            JSON.stringify(item.selection) !== JSON.stringify(selectedRoute) ||
            !item.returned ||
            item.returned.external === true ||
            filenameKey(root, item.returned.path) !== routeKey ||
            item.returned.namespace !== originals[0]!.namespace,
        )
      )
        throw new TypeError(
          "A joint request route import differs from its checked source and callback",
        );

      const routeEdges: ReadonlyArray<
        NativeFinalServerClosureV2["checked"]["nativeRequestGraph"]["graph"]["edges"][number]
      > = target.checked.nativeRequestGraph.graph.edges.filter(
        (edge) =>
          filenameKey(root, edge.observed.from) === filenameKey(root, entry.filename) &&
          edge.observed.specifier === specifier,
      );

      if (
        !routeEdges.length ||
        routeEdges.some((edge) => JSON.stringify(edge.result) !== JSON.stringify(selectedRoute))
      )
        throw new TypeError("A joint request route import differs from its Native resolver edge");

      routes.push(Object.freeze({ routeId, hasRoute: true }));
    }

    if (routeIndex !== flow.routeSpecifiers.length)
      throw new TypeError("The joint request route imports differ from the selected page roster");

    assertJointRequestRouteValues(entrySource.filename, entrySource.source, routes);
    assertJointRequestRouteValues(entry.filename, entry.code, routes);
  }

  let firstCompositionFilename: string | undefined;

  if (emission.selection || jointSelection) {
    const checkedCases = nativeFirstCompositionCases(
      manifestSource.filename,
      manifestSource.source,
      runtimeSpecifiers,
    );
    const emittedCases = nativeFirstCompositionCases(
      manifestFactory.filename,
      manifestFactory.code,
      runtimeSpecifiers,
    );

    assertSameData(checkedCases, emittedCases, "checked and emitted ordered composition cases");
    const first = checkedCases[0];

    if (!first) throw new TypeError("The paired input has no selected composition");
    const callbacks = emission.census.requests.filter(
      (item) =>
        item.importer &&
        filenameKey(root, item.importer) === manifestFactoryKey &&
        item.specifier === first.specifier,
    );
    const selection = callbacks[0]?.selection;

    if (
      !selection ||
      selection.kind !== "resolved" ||
      callbacks.some(
        (item) =>
          item.kind !== "dynamic-import" ||
          item.selection?.kind !== "resolved" ||
          filenameKey(root, item.selection.filename) !== filenameKey(root, selection.filename) ||
          item.selection.digest !== selection.digest,
      )
    )
      throw new TypeError("The first composition lost its actual resolver callback");

    const checkedComposition = checked.get(filenameKey(root, selection.filename));
    const nativeComposition = native.get(filenameKey(root, selection.filename));

    if (
      !checkedComposition ||
      !nativeComposition ||
      checkedComposition.digest !== selection.digest ||
      checkedComposition.source !== nativeComposition.source ||
      checkedComposition.digest !== nativeComposition.digest
    )
      throw new TypeError("The first composition differs from the checked native source");

    firstCompositionFilename = selection.filename;
  }

  if (requestImports?.witness !== undefined) {
    validateRequestImportCompositionSources(
      requestImports,
      requestImports.witness,
      factorySource,
      factory,
      emission,
      checked,
      native,
      root,
      runtimeSpecifiers,
      target,
      generatedMap,
    );

    throw new TypeError("The request-import witness has no verified final staged binding");
  }

  const manifest = nativeGuardManifest(manifestSource.filename, manifestSource.source);

  assertSameData(
    manifest,
    nativeGuardManifest(manifestFactory.filename, manifestFactory.code),
    "native guard checked/emitted manifest value",
  );

  const routes: { routeId: string; filename: string; sourceDigest: string }[] = [];
  const ids = new Set<string>();
  const visit = (value: unknown): void => {
    const node = jsonObject(value, "native guard selected route node");
    const routeId = nonempty(node.id, "native guard route id");

    if (ids.has(routeId))
      throw new TypeError("The native guard population repeats a selected route node");

    ids.add(routeId);

    const files = jsonObject(node.files, "native guard selected route files");

    if (files.route !== undefined) {
      const filename = nonempty(files.route, "native guard authored route filename");
      const source = checked.get(filenameKey(root, filename));

      if (!source)
        throw new TypeError(
          "The selected native guard route is absent from actual checking inputs",
        );

      routes.push(
        Object.freeze({ routeId, filename: source.filename, sourceDigest: source.digest }),
      );
    }

    for (const child of array(node.children, "native guard selected route children")) visit(child);
  };

  visit(manifest.root);

  for (const route of array(manifest.routes, "native guard selected page routes"))
    if (
      !ids.has(nonempty(jsonObject(route, "native guard selected page").id, "native guard page id"))
    )
      throw new TypeError("The native guard page population differs from its selected root tree");

  return Object.freeze({
    manifest,
    factoryFilename: manifestSource.filename,
    sourceDigest: manifestSource.digest,
    ...(firstCompositionFilename === undefined ? {} : { firstCompositionFilename }),
    routes: Object.freeze(routes),
  });
}

function guardNodes(value: unknown, predicate: (node: Data) => boolean): readonly Data[] {
  const found: Data[] = [];
  const visit = (item: unknown): void => {
    if (Array.isArray(item)) {
      for (const child of item) visit(child);

      return;
    }

    const node = guardNode(item);

    if (predicate(node)) found.push(node);

    for (const child of Object.values(node)) if (child && typeof child === "object") visit(child);
  };

  visit(value);

  return found;
}

function browserGuardTableRequest(
  filename: string,
  source: string,
  role: "browser" | "resume",
): string {
  const program = guardProgram(filename, source);
  const names = program
    .filter((item) => item.type === "ImportDeclaration")
    .flatMap((item) => guardItems(item.specifiers).map(guardNode))
    .filter(
      (item) =>
        item.type === "ImportSpecifier" &&
        (role === "browser"
          ? guardName(item.imported) === "bootstrapApplication"
          : ["bootstrapFilesystemResume", "bootstrapFilesystemResumeEntry"].includes(
              String(guardName(item.imported)),
            )),
    )
    .map((item) => guardName(item.local));
  const calls = guardNodes(
    program,
    (node) =>
      node.type === "CallExpression" &&
      guardExpression(node.callee).type === "Identifier" &&
      names.includes(guardName(node.callee)),
  );

  if (calls.length !== 1)
    throw new TypeError("The guard table role is not consumed by its actual bootstrap root");

  const loader = guardProperty(
    guardItems(calls[0]!.arguments)[1],
    role === "browser" ? "routes" : "loadRoutes",
  );
  const imports = guardNodes(loader, (node) => node.type === "ImportExpression");
  const specifier = imports.length === 1 ? guardName(imports[0]!.source) : undefined;

  if (!specifier) throw new TypeError("The actual guard bootstrap has no unique table import");

  return specifier;
}

function browserGuardTables(
  browser: Data,
  target: NativeFinalResumeClosureV2 | DevelopmentNativeClosureTargetsV2["resume"],
  graph: readonly OutputGraphRecord[],
  modules: readonly BrowserCompilerModuleV1[],
  links: BrowserRouteGuardLinksV1 | undefined,
): ReadonlyMap<string, { readonly role: "browser" | "resume"; readonly source: SourceRecord }> {
  const root = target.projectRoot.constructorPath;
  const checked = sourceIndex(target.checked.sources.inputs, root, "guard table checked inputs");
  const tables = new Map<
    string,
    { readonly role: "browser" | "resume"; readonly source: SourceRecord }
  >();
  const roots = [
    { role: "browser" as const, path: assetPath(browser.startupAsset, "guard browser startup") },
    ...[...new Set(readRouteAssetPairs(browser.resumeAssets, "guard resume roots").values())].map(
      (path) => ({ role: "resume" as const, path }),
    ),
  ];
  const expectedRootRequests = new Set<string>();
  const loaded = (source: SourceRecord, role: "browser" | "resume"): BrowserCompilerModuleV1 => {
    const bodies = modules.filter(
      (item) =>
        item.target === role &&
        filenameKey(root, item.filename) === filenameKey(root, source.filename),
    );

    if (bodies.length !== 1)
      throw new TypeError("The actual guard root/table has no unique target compiler body");

    const body = bodies[0]!;

    if (links) {
      const matching = links.loads.filter(
        (item) => filenameKey(root, item.filename) === filenameKey(root, source.filename),
      );

      if (
        !matching.length ||
        matching.some(
          (item) =>
            item.namespace !== "hesperia-server-generated" ||
            item.contents !== body.code ||
            item.loader !== "js" ||
            filenameKey(root, item.resolveDir) !== filenameKey(root, root),
        )
      )
        throw new TypeError("The actual main guard compiler body/load association changed");
    }

    return body;
  };

  for (const selectedRoot of roots) {
    const output = graph.find((item) => item.path === selectedRoot.path);
    const filename = output?.entryPoint
      ? sourceMetadataFilename(output.entryPoint, "browser", "guard root entry")
      : undefined;
    const source = filename ? checked.get(filenameKey(root, filename)) : undefined;

    if (!source) throw new TypeError("The actual guard root has no checked source owner");

    const rootBody = loaded(source, selectedRoot.role);

    const specifier = browserGuardTableRequest(source.filename, source.source, selectedRoot.role);

    if (browserGuardTableRequest(source.filename, rootBody.code, selectedRoot.role) !== specifier)
      throw new TypeError("The actual emitted guard root selects a different table import");

    const edges = specifier
      ? target.checked.resolverGraph.edges.filter(
          (edge) =>
            filenameKey(root, edge.observed.from) === filenameKey(root, source.filename) &&
            edge.observed.specifier === specifier,
        )
      : [];
    const resolution = edges[0]?.result;

    if (
      !specifier ||
      !edges.length ||
      !resolution ||
      resolution.kind !== "resolved" ||
      edges.some(
        (edge) =>
          edge.result.kind !== "resolved" ||
          filenameKey(root, edge.result.filename) !== filenameKey(root, resolution.filename),
      )
    )
      throw new TypeError("The actual guard root has no exact checking edge to its table");

    const tableKey = filenameKey(root, resolution.filename);
    const table = checked.get(tableKey);
    const previous = tables.get(tableKey);

    if (
      !table ||
      (previous && previous.role !== selectedRoot.role) ||
      [...tables.values()].some(
        (item) =>
          item.role === selectedRoot.role && filenameKey(root, item.source.filename) !== tableKey,
      )
    )
      throw new TypeError("The checked guard browser/resume table roles are missing or crossed");

    tables.set(tableKey, { role: selectedRoot.role, source: table });

    const tableBody = loaded(table, selectedRoot.role);

    assertSameData(
      guardTableSites(table.filename, table.source),
      guardTableSites(table.filename, tableBody.code),
      "checked and actual emitted guard table sites",
    );

    expectedRootRequests.add(filenameKey(root, source.filename) + "\0" + specifier);

    if (links) {
      const callbacks = links.resolves.filter(
        (item) =>
          filenameKey(root, item.importer) === filenameKey(root, source.filename) &&
          item.specifier === specifier,
      );

      if (
        !callbacks.length ||
        callbacks.some(
          (item) =>
            (item.namespace !== "file" && item.namespace !== "hesperia-server-generated") ||
            item.returned.namespace !== "hesperia-server-generated" ||
            item.returned.external !== undefined ||
            filenameKey(root, item.returned.path) !== tableKey,
        )
      )
        throw new TypeError("The actual main guard root-to-table callback changed");
    }
  }

  if (links) {
    for (const callback of links.resolves)
      if (
        !expectedRootRequests.has(
          filenameKey(root, callback.importer) + "\0" + callback.specifier,
        ) &&
        !tables.has(filenameKey(root, callback.importer))
      )
        throw new TypeError("An actual main guard callback has an unrelated issuer");

    const expectedLoads = new Set([
      ...roots.map((item) => {
        const output = graph.find((row) => row.path === item.path)!;

        return filenameKey(
          root,
          sourceMetadataFilename(output.entryPoint!, "browser", "guard root load"),
        );
      }),
      ...tables.keys(),
    ]);

    if (links.loads.some((item) => !expectedLoads.has(filenameKey(root, item.filename))))
      throw new TypeError("An actual main guard load has no selected root/table role");
  }

  return tables;
}

function guardTableSites(
  filename: string,
  source: string,
): readonly { readonly routeId: string; readonly filename: string; readonly specifier: string }[] {
  const parsed = parseSync(filename, source, {
    lang: "ts",
    astType: "ts",
    sourceType: "module",
    range: false,
  });

  if (parsed.errors.length) throw new TypeError("A captured guard route table has invalid source");

  const property = (value: unknown, key: string): unknown => {
    if (!value || typeof value !== "object") return undefined;

    const node = value as Record<string, unknown>;

    if (node.type !== "ObjectExpression" || !Array.isArray(node.properties)) return undefined;

    const matching = node.properties.filter((value) => {
      const field = value as {
        readonly computed?: unknown;
        readonly key?: { readonly name?: unknown; readonly value?: unknown };
      };

      return field.computed !== true && (field.key?.name ?? field.key?.value) === key;
    });

    if (matching.length !== 1) return undefined;

    return (matching[0] as { readonly value?: unknown }).value;
  };
  const literal = (value: unknown): unknown =>
    value && typeof value === "object" ? (value as { readonly value?: unknown }).value : undefined;
  const result: { routeId: string; filename: string; specifier: string }[] = [];
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const child of value) visit(child);

      return;
    }

    const node = value as Record<string, unknown>;
    const routeId = literal(property(node, "id"));
    const guard = property(property(node, "files"), "guard");

    if (typeof routeId === "string" && guard) {
      const guardFilename = literal(property(guard, "filename"));
      const imports: string[] = [];
      const load = property(guard, "load");
      const readImport = (value: unknown): void => {
        if (!value || typeof value !== "object") return;

        if (Array.isArray(value)) {
          for (const child of value) readImport(child);

          return;
        }

        const item = value as Record<string, unknown>;

        if (item.type === "ImportExpression") {
          const specifier = literal(item.source);

          if (typeof specifier !== "string")
            throw new TypeError("A generated guard loader has a nonliteral import");

          imports.push(specifier);
        }

        for (const child of Object.values(item)) readImport(child);
      };

      readImport(load);

      if (typeof guardFilename !== "string" || imports.length !== 1)
        throw new TypeError("A generated guard table lost its exact asset loader");

      result.push({ routeId, filename: guardFilename, specifier: imports[0]! });
    }

    for (const child of Object.values(node)) visit(child);
  };

  visit(parsed.program.body);

  return result;
}

function guardMapOwnsSource(
  source: string,
  map: Data,
  filename: string,
  root: string,
  sources: ReadonlyMap<string, SourceRecord>,
): boolean {
  const decoded = source.startsWith("hesperia-resolved:")
    ? source.slice("hesperia-resolved:".length)
    : source;
  const sourceRoot = typeof map.sourceRoot === "string" ? map.sourceRoot : "";
  const absolute = (value: string) => value.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(value);
  const base = absolute(sourceRoot)
    ? sourceRoot
    : posix.join(posix.dirname(filename.replaceAll("\\", "/")), sourceRoot);
  const selected = absolute(decoded) ? decoded : posix.join(base, decoded);

  return sources.has(filenameKey(root, decoded)) || sources.has(filenameKey(root, selected));
}

function validateGuardMapComposition(
  guard: BrowserRouteGuardCaptureV1,
  rawMap: Data,
  publishedMap: Data,
  root: string,
  sources: ReadonlyMap<string, SourceRecord>,
): void {
  const moduleMaps = new Map(
    guard.modules.map((module) => [
      module.moduleId,
      module.map ? jsonObject(JSON.parse(module.map.source), "guard emitted map") : undefined,
    ]),
  );
  const actualLoads = new Set(
    guard.callbacks.flatMap((callback) => {
      if (callback.kind !== "load") return [];

      const names = [callback.filename, callback.namespace + ":" + callback.filename];

      // Bun uses forward slashes in maps for resolved Windows loads.
      if (callback.namespace === "hesperia-resolved" && /^[A-Za-z]:\\/u.test(callback.filename))
        names.push("hesperia-resolved:" + callback.filename.replaceAll("\\", "/"));

      return names;
    }),
  );

  for (const source of array(rawMap.sources, "guard raw map sources")) {
    const name = nonempty(source, "guard raw map source");
    const moduleId = name.startsWith("hesperia-route:")
      ? name.slice("hesperia-route:".length)
      : name;

    if (!moduleMaps.has(moduleId) && !actualLoads.has(name))
      throw new TypeError("The guard raw map source has no actual producer module/load owner");
  }

  for (const module of guard.modules) {
    const map = moduleMaps.get(module.moduleId);

    if (!map) continue;

    for (const source of array(map.sources, "guard emitted map sources"))
      if (
        !guardMapOwnsSource(
          nonempty(source, "guard emitted authored source"),
          map,
          module.filename,
          root,
          sources,
        )
      )
        throw new TypeError("The guard emitted map has an unowned authored source");
  }

  const composed = remapping(
    rawMap as unknown as SourceMapInput,
    (source) => {
      const moduleId = source.startsWith("hesperia-route:")
        ? source.slice("hesperia-route:".length)
        : source;

      return (moduleMaps.get(moduleId) as SourceMapInput | undefined) ?? null;
    },
    { excludeContent: true },
  );
  const expected: Record<string, unknown> = { ...composed };

  delete expected.sourcesContent;

  const serialized = JSON.stringify(expected);

  if (typeof serialized !== "string")
    throw new TypeError("The recomposed guard map has no JSON representation");

  assertSameData(
    JSON.parse(serialized),
    publishedMap,
    "guard deterministic raw/emitted/composed source map",
  );

  for (const source of array(publishedMap.sources, "guard published map sources"))
    if (
      !guardMapOwnsSource(
        nonempty(source, "guard published authored source"),
        publishedMap,
        guard.routeFilename,
        root,
        sources,
      )
    )
      throw new TypeError("The composed guard map has an unowned authored source");
}

function mainModuleEdges(
  filename: string,
  source: string,
): readonly { readonly specifier: string; readonly kind: string }[] {
  const parsed = inspectNativeModule(filename, source).program;
  const nodes = guardNodes(
    parsed,
    (node) =>
      node.type === "ImportExpression" ||
      node.type === "ImportDeclaration" ||
      node.type === "ExportAllDeclaration" ||
      (node.type === "ExportNamedDeclaration" && !!node.source),
  );

  return nodes.map((node) => {
    const specifier = guardName(node.source);

    if (!specifier) throw new TypeError("A main browser module edge has no literal source");

    return {
      specifier,
      kind: node.type === "ImportExpression" ? "dynamic-import" : "import-statement",
    };
  });
}

async function validateBrowserRouteGuards(
  value: unknown,
  linkValue: unknown,
  population: NativeGuardPopulation,
  browser: Data,
  modules: readonly BrowserCompilerModuleV1[],
  target: NativeFinalResumeClosureV2 | DevelopmentNativeClosureTargetsV2["resume"],
  graph: readonly OutputGraphRecord[],
  files: ReadonlyMap<string, Blob>,
  outputDigests: readonly { readonly path: string; readonly sha256: string }[],
): Promise<ReadonlySet<string>> {
  const guards = value === undefined ? [] : snapshotBrowserRouteGuardCaptures(value);
  const root = target.projectRoot.constructorPath;
  const checked = sourceIndex(target.checked.sources.inputs, root, "guard checked inputs");
  const sources = sourceIndex(
    target.checked.resolverGraph.sources,
    root,
    "guard captured browser sources",
  );
  const pins = new Map(outputDigests.map((item) => [item.path, item.sha256]));
  const guardPaths = new Set<string>();
  const guardEntries = new Set<string>();
  const routeFiles = new Set<string>();
  const routeNodes = new Set<string>();
  const links = linkValue === undefined ? undefined : snapshotBrowserRouteGuardLinks(linkValue);
  const roles = browserGuardTables(browser, target, graph, modules, links);
  const tables = new Map(
    [...roles].map(([key, item]) => [
      key,
      guardTableSites(item.source.filename, item.source.source),
    ]),
  );
  const expected = new Map<string, { readonly name: string; readonly routeIds: string[] }>();

  for (const route of population.routes) {
    const key = filenameKey(root, route.filename);
    const source = checked.get(key);

    if (!source || source.digest !== route.sourceDigest)
      throw new TypeError(
        "The native guard population differs from the actual paired route source",
      );

    const name = authoredGuardSelection(source.filename, source.source);

    if (!name) continue;

    const previous = expected.get(key);

    if (previous) previous.routeIds.push(route.routeId);
    else expected.set(key, { name, routeIds: [route.routeId] });
  }

  if (guards.length !== expected.size || (expected.size > 0 && (!links || roles.size !== 2)))
    throw new TypeError(
      "The browser guard producer collection differs from the actual selected guarded route population",
    );

  const requireSource = (
    filename: string,
    source: string,
    digest: string,
    checkedInput: boolean,
  ): void => {
    const selected = (checkedInput ? checked : sources).get(filenameKey(root, filename));

    if (
      !selected ||
      selected.source !== source ||
      selected.digest !== digest ||
      digest !== prefixedDigest(source)
    )
      throw new TypeError(
        "A guard source/declaration differs from its exact retained checking population: " +
          filename,
      );
  };

  for (const guard of guards) {
    const routeKey = filenameKey(root, guard.routeFilename);
    const route = checked.get(routeKey);

    const selected = expected.get(routeKey);

    if (
      routeFiles.has(routeKey) ||
      !route ||
      route.digest !== guard.sourceDigest ||
      !selected ||
      guard.entry.name !== selected.name ||
      filenameKey(root, guard.entry.filename) !== routeKey ||
      guard.routeNodeIds.length !== selected.routeIds.length ||
      selected.routeIds.some((id) => !guard.routeNodeIds.includes(id))
    )
      throw new TypeError(
        "The authored guard selection differs from its actual route-local entry and node population",
      );

    routeFiles.add(routeKey);

    for (const routeId of guard.routeNodeIds) {
      if (routeNodes.has(routeId))
        throw new TypeError("A route node selects more than one guard producer");

      routeNodes.add(routeId);
    }

    const declaration = guard.declaration;
    const expectedDeclaration =
      "type RouteDeclaration = typeof import(" +
      JSON.stringify(declaration.routeSpecifier) +
      ").default;\n" +
      'declare const guard: NonNullable<RouteDeclaration["guard"]>;\nexport default guard;\n';

    requireSource(declaration.filename, declaration.source, declaration.digest, true);

    if (
      !declaration.filename.endsWith(".d.ts") ||
      declaration.source !== expectedDeclaration ||
      filenameKey(
        root,
        posix.join(posix.dirname(declaration.filename), declaration.routeSpecifier),
      ) !== routeKey ||
      declaration.imports.length !== 2 ||
      new Set(declaration.imports.map((item) => filenameKey(root, item.filename))).size !== 2
    )
      throw new TypeError(
        "The guard checking declaration does not query its exact route default.guard member",
      );

    for (const imported of declaration.imports) {
      const selected = checked.get(filenameKey(root, imported.filename));

      if (
        !selected ||
        !roles.has(filenameKey(root, imported.filename)) ||
        imported.specifier !== "./routes/" + posix.basename(guard.entryOutput)
      )
        throw new TypeError("A guard declaration has no exact generated table import");

      const sites =
        tables.get(filenameKey(root, imported.filename)) ??
        guardTableSites(imported.filename, selected.source);

      tables.set(filenameKey(root, imported.filename), sites);

      for (const routeId of guard.routeNodeIds) {
        const matching = sites.filter((site) => site.routeId === routeId);

        if (
          matching.length !== 1 ||
          matching[0]!.filename !== guard.entryOutput ||
          matching[0]!.specifier !== imported.specifier
        )
          throw new TypeError(
            "The actual generated table guard differs from its checked declaration and published entry",
          );
      }

      const alias = target.checked.resolverInvocations.some((invocation) =>
        invocation.generatedImports.some(
          ([specifier, filename]) =>
            specifier === imported.specifier &&
            filenameKey(root, filename) === filenameKey(root, declaration.filename),
        ),
      );

      const checkingEdges = target.checked.resolverGraph.edges.filter(
        (edge) =>
          filenameKey(root, edge.observed.from) === filenameKey(root, imported.filename) &&
          edge.observed.specifier === imported.specifier,
      );
      const callbacks = links!.resolves.filter(
        (item) =>
          filenameKey(root, item.importer) === filenameKey(root, imported.filename) &&
          item.specifier === imported.specifier,
      );

      if (
        !alias ||
        !checkingEdges.length ||
        checkingEdges.some(
          (edge) =>
            edge.result.kind !== "resolved" ||
            filenameKey(root, edge.result.filename) !== filenameKey(root, declaration.filename) ||
            edge.result.digest !== declaration.digest,
        )
      )
        throw new TypeError(
          "The guard declaration import has no exact actual checking issuer edge",
        );

      if (
        !callbacks.length ||
        callbacks.some(
          (item) =>
            (item.namespace !== "file" && item.namespace !== "hesperia-server-generated") ||
            item.returned.path !== imported.specifier ||
            item.returned.external !== true ||
            item.returned.namespace !== undefined,
        )
      )
        throw new TypeError(
          "The main guard table has no exact actual Bun externalization callback",
        );
    }

    const modules = new Map(guard.modules.map((module) => [module.moduleId, module]));
    const entry = guard.modules.find(
      (module) => filenameKey(root, module.filename) === filenameKey(root, guard.entry.filename),
    );

    if (
      modules.size !== guard.modules.length ||
      !entry ||
      entry.moduleId !== guard.entryAssociation.resolvedModuleId ||
      !entry.bindings.some(
        (binding) => binding.id === guard.entry.bindingId && binding.name === guard.entry.name,
      )
    )
      throw new TypeError(
        "The guard entry differs from its local analyzer binding and emitted module",
      );

    const entryProgram = inspectNativeModule(entry.filename, entry.code).program as {
      readonly body: readonly Record<string, unknown>[];
    };
    const defaults = entryProgram.body.flatMap((statement) => {
      if (statement.type === "ExportDefaultDeclaration") {
        const declaration = statement.declaration as {
          readonly type?: unknown;
          readonly name?: unknown;
        };

        return declaration.type === "Identifier" && typeof declaration.name === "string"
          ? [declaration.name]
          : [];
      }

      if (
        statement.type !== "ExportNamedDeclaration" ||
        statement.source ||
        !Array.isArray(statement.specifiers)
      )
        return [];

      return statement.specifiers.flatMap((value) => {
        const specifier = value as {
          readonly local?: { readonly name?: unknown };
          readonly exported?: { readonly name?: unknown; readonly value?: unknown };
        };

        return (specifier.exported?.name ?? specifier.exported?.value) === "default" &&
          typeof specifier.local?.name === "string"
          ? [specifier.local.name]
          : [];
      });
    });

    if (defaults.length !== 1 || defaults[0] !== guard.entry.name)
      throw new TypeError(
        "The emitted default export does not select the analyzed local guard binding",
      );

    for (const module of guard.modules) {
      requireSource(module.filename, module.source, module.digest, false);

      if (checked.has(filenameKey(root, module.filename)) || /\.[cm]?tsx?$/iu.test(module.filename))
        requireSource(module.filename, module.source, module.digest, true);

      if (module.map) {
        const map = jsonObject(JSON.parse(module.map.source), "guard emitted module map");

        if (
          module.map.sha256 !== digestText(module.map.source) ||
          map.version !== 3 ||
          Object.hasOwn(map, "sourcesContent")
        )
          throw new TypeError(
            "The selected guard module map differs from its retained emitter output",
          );
      }
    }

    const runtime = guard.runtime;
    const runtimeRequest = target.checked.resolverGraph.edges.find(
      (edge) =>
        edge.observed.specifier === runtime.requestSpecifier &&
        guards.some(
          (candidate) =>
            filenameKey(root, candidate.routeFilename) === filenameKey(root, edge.observed.from),
        ) &&
        edge.result.kind === "resolved" &&
        filenameKey(root, edge.result.filename) === filenameKey(root, runtime.filename),
    );
    const manifest = target.checked.resolverGraph.manifests.find(
      (item) => filenameKey(root, item.filename) === filenameKey(root, runtime.packageManifest),
    );

    requireSource(runtime.filename, runtime.source, runtime.digest, false);

    if (
      runtime.requestSpecifier !== "hesperia/internal/compiler-runtime" ||
      !runtimeRequest ||
      runtimeRequest.result.kind !== "resolved" ||
      runtimeRequest.result.provenance.packageSubpath !== "./internal/compiler-runtime" ||
      filenameKey(root, runtimeRequest.result.provenance.packageManifest ?? "") !==
        filenameKey(root, runtime.packageManifest) ||
      runtimeRequest.result.digest !== runtime.digest ||
      !isDeepStrictEqual(runtimeRequest.result.provenance.conditionPath, runtime.conditionPath) ||
      !manifest ||
      manifest.digest !== runtime.packageManifestDigest ||
      manifest.packageName !== "hesperia" ||
      !manifest.exportsPresent ||
      runtime.conditionPath[0] === "override" ||
      !runtime.conditionPath.includes(
        target.checked.resolverGraph.mode === "development" ? "development" : "import",
      ) ||
      JSON.stringify(runtime.conditions) !==
        JSON.stringify(target.checked.resolverGraph.effectiveConditions)
    )
      throw new TypeError("The guard Runtime is not the selected captured compiler package export");

    const loads = guard.callbacks.filter((callback) => callback.kind === "load");
    const resolves = guard.callbacks.filter((callback) => callback.kind === "resolve");
    const loaded = new Map<
      string,
      {
        readonly source: string;
        readonly sha256: string;
        readonly filename: string;
        readonly namespace: string;
      }
    >();
    const loadKey = (namespace: string, filename: string) =>
      namespace +
      ":" +
      (namespace === "hesperia-resolved" ? filenameKey(root, filename) : filename);

    for (const load of loads) {
      const key = loadKey(load.namespace, load.filename);
      const module = modules.get(load.filename);
      const selected =
        load.namespace === "hesperia-route"
          ? module?.code
          : load.namespace === "hesperia-resolved"
            ? sources.get(filenameKey(root, load.filename))?.source
            : undefined;

      if (
        selected === undefined ||
        load.source !== selected ||
        load.sha256 !== digestText(load.source) ||
        (loaded.has(key) && loaded.get(key)!.source !== load.source)
      )
        throw new TypeError(
          "A guard onLoad return differs from its actual emitted or captured source",
        );

      loaded.set(key, load);
    }

    const entryResolves = resolves.filter(
      (callback) =>
        !callback.from && callback.request === guard.entryAssociation.requestedEntryPoint,
    );

    if (
      !entryResolves.length ||
      entryResolves.some(
        (callback) =>
          callback.to !== entry.moduleId || callback.targetNamespace !== "hesperia-route",
      )
    )
      throw new TypeError("The guard virtual entry has no exact observed bundle resolver return");

    for (const callback of resolves) {
      if (!loaded.has(loadKey(callback.targetNamespace, callback.to)))
        throw new TypeError("A guard resolver return has no original loader observation");

      if (!callback.from) {
        if (!entryResolves.includes(callback))
          throw new TypeError("A guard bundle has an unrelated entry request");

        continue;
      }

      const importer = modules.get(callback.from);

      if (callback.request === runtime.generatedSpecifier) {
        if (
          !importer ||
          callback.targetNamespace !== "hesperia-resolved" ||
          filenameKey(root, callback.to) !== filenameKey(root, runtime.filename)
        )
          throw new TypeError("The emitted guard Runtime alias has no exact captured return");

        continue;
      }

      const from = importer?.filename ?? callback.from;
      const to = modules.get(callback.to)?.filename ?? callback.to;
      const edge = target.checked.resolverGraph.edges.find(
        (edge) =>
          filenameKey(root, edge.observed.from) === filenameKey(root, from) &&
          edge.observed.specifier === callback.request,
      );

      if (
        !edge ||
        edge.result.kind !== "resolved" ||
        filenameKey(root, edge.result.filename) !== filenameKey(root, to)
      )
        throw new TypeError(
          "A guard resolver callback differs from its final checked browser condition selection",
        );
    }

    for (const [key, load] of loaded) {
      const from = load.filename;

      for (const specifier of nativeModuleSpecifiers(key, load.source))
        if (
          !resolves.some(
            (callback) =>
              callback.request === specifier &&
              (load.namespace === "hesperia-route"
                ? callback.from === from
                : callback.from && filenameKey(root, callback.from) === filenameKey(root, from)),
          )
        )
          throw new TypeError("A guard module import has no actual bundle callback observation");
    }

    const entryGraph = guard.outputGraph.filter((output) => output.entryPoint !== undefined);
    const entryMetadata =
      guard.entryAssociation.namespace + ":" + guard.entryAssociation.resolvedModuleId;

    if (
      entryGraph.length !== 1 ||
      entryGraph[0]!.path !== guard.entryOutput ||
      entryGraph[0]!.entryPoint !== entryMetadata ||
      guard.outputs.filter((output) => output.kind === "entry-point").length !== 1 ||
      !guard.outputs.some(
        (output) => output.path === guard.entryOutput && output.kind === "entry-point",
      )
    )
      throw new TypeError("The guard has no unique original Bun entry output association");

    const graphPaths = new Set(guard.outputGraph.map((output) => output.path));

    if (graphPaths.size !== guard.outputGraph.length || graphPaths.size !== guard.outputs.length)
      throw new TypeError("The guard output graph does not cover its exact emitted outputs");

    for (const output of guard.outputs) {
      if (
        guardPaths.has(output.path) ||
        !output.path.startsWith("/assets/routes/") ||
        !graphPaths.has(output.path) ||
        pins.get(output.path) !== output.sha256
      )
        throw new TypeError("A guard output collides, changed or has no exact graph/digest row");

      guardPaths.add(output.path);
    }

    guardEntries.add(guard.entryOutput);

    for (const output of guard.outputGraph) {
      for (const input of Reflect.ownKeys(output.inputs))
        if (
          typeof input !== "string" ||
          !(input.startsWith("hesperia-route:")
            ? loaded.has(loadKey("hesperia-route", input.slice("hesperia-route:".length)))
            : input.startsWith("hesperia-resolved:") &&
              loaded.has(loadKey("hesperia-resolved", input.slice("hesperia-resolved:".length))))
        )
          throw new TypeError("A guard Bun graph input has no actual producer onLoad association");

      const blob = files.get(output.path);

      if (!blob) throw new TypeError("A guard output file is absent");

      const specifiers = /\.(?:m?js)$/iu.test(output.path)
        ? nativeModuleSpecifiers(output.path, await blob.text())
        : [];
      const syntaxTargets = new Set(
        specifiers.map((specifier) => outputReference(specifier, output.path, "browser")),
      );
      const metadataTargets = new Set(
        output.imports
          .filter((item) => item.kind === "import-statement" || item.kind === "dynamic-import")
          .map((item) => outputReference(String(item.path), output.path, "browser")),
      );

      if (
        syntaxTargets.size !== metadataTargets.size ||
        [...syntaxTargets].some(
          (path) => !path || !graphPaths.has(path) || !metadataTargets.has(path),
        )
      )
        throw new TypeError(
          "The guard output syntax and Bun import graph do not form the same closed asset graph",
        );

      for (const imported of output.imports) {
        const path =
          typeof imported.path === "string"
            ? outputReference(imported.path, output.path, "browser")
            : undefined;

        if (!path || !graphPaths.has(path))
          throw new TypeError("A guard output import has an uncaptured target");
      }
    }

    const reached = new Set<string>();
    const pending = [guard.entryOutput];

    while (pending.length) {
      const path = pending.pop()!;

      if (reached.has(path)) continue;

      reached.add(path);

      const output = guard.outputGraph.find((output) => output.path === path);

      if (!output)
        throw new TypeError("The guard dependency traversal reached an unrecorded output");

      for (const imported of output.imports)
        pending.push(outputReference(String(imported.path), path, "browser")!);
    }

    if (reached.size !== graphPaths.size)
      throw new TypeError(
        "The guard capture contains an output outside its actual entry dependency graph",
      );

    const entryBytes = files.get(guard.entryOutput);
    const mapBytes = files.get(guard.map.path);

    if (
      !entryBytes ||
      (await entryBytes.text()) !==
        guard.rawEntry + "\n//# sourceMappingURL=" + posix.basename(guard.entryOutput) + ".map\n" ||
      guard.map.path !== guard.entryOutput + ".map" ||
      guardPaths.has(guard.map.path) ||
      !mapBytes ||
      (await mapBytes.text()) !== guard.map.source ||
      pins.get(guard.map.path) !== guard.map.sha256 ||
      digestText(guard.map.source) !== guard.map.sha256 ||
      digestText(guard.map.rawSource) !== guard.map.rawSha256
    )
      throw new TypeError(
        "The published guard entry/map differs from its original producer transformation",
      );

    const publishedMap = jsonObject(JSON.parse(guard.map.source), "guard published map");
    const rawMap = jsonObject(JSON.parse(guard.map.rawSource), "guard raw map");

    if (
      publishedMap.version !== 3 ||
      rawMap.version !== 3 ||
      Object.hasOwn(publishedMap, "sourcesContent")
    )
      throw new TypeError("The guard map is not an authored map without source content");

    validateGuardMapComposition(guard, rawMap, publishedMap, root, sources);

    guardPaths.add(guard.map.path);
  }

  for (const sites of tables.values())
    for (const site of sites)
      if (!guardEntries.has(site.filename) || !routeNodes.has(site.routeId))
        throw new TypeError(
          "The checked table contains a guard absent from its producer collection",
        );

  const allOutputs = new Set([...graph.map((output) => output.path), ...guardPaths]);
  const mainEdges = new Map<string, readonly string[]>();

  for (const output of graph) {
    if (!/\.(?:m?js)$/iu.test(output.path)) continue;

    const blob = files.get(output.path);

    if (!blob) throw new TypeError("A main browser output is absent");

    const actual = mainModuleEdges(output.path, await blob.text()).map((edge) => {
      const path = outputReference(edge.specifier, output.path, "browser");

      if (!path || !allOutputs.has(path) || (guardPaths.has(path) && !guardEntries.has(path)))
        throw new TypeError(
          "A main browser import does not select its finite captured module/guard entry graph",
        );

      return { ...edge, path, key: edge.kind + "\0" + path };
    });
    const syntax = new Set(actual.map((edge) => edge.key));
    const metadata = new Set<string>();

    for (const raw of output.imports) {
      const item = asData(raw, "main browser metadata import");

      if (item.kind !== "import-statement" && item.kind !== "dynamic-import") continue;

      const path =
        typeof item.path === "string"
          ? outputReference(item.path, output.path, "browser")
          : undefined;

      if (
        !path ||
        !allOutputs.has(path) ||
        (guardPaths.has(path) && !guardEntries.has(path)) ||
        (guardEntries.has(path) ? item.external !== true : item.external === true)
      )
        throw new TypeError(
          "The main browser metadata changed an actual internal/guard external edge",
        );

      metadata.add(String(item.kind) + "\0" + path);
    }

    // Bun can omit a dynamic guard import from output metadata. The table site and
    // external resolver result above still have to match the actual output.
    const isExternalGuardImport = (edge: (typeof actual)[number]): boolean => {
      const guard = guards.find((item) => item.entryOutput === edge.path);

      if (edge.kind !== "dynamic-import" || !guard) return false;

      return guard.declaration.imports.some((imported) => {
        if (imported.specifier !== edge.specifier) return false;

        const tableKey = filenameKey(root, imported.filename);
        const contributors = Object.entries(output.inputs).filter(
          ([input]) =>
            filenameKey(
              root,
              sourceMetadataFilename(input, "browser", "guard table output input"),
            ) === tableKey,
        );

        if (contributors.length !== 1) return false;

        const bytes = asData(contributors[0]![1], "guard table output contribution").bytesInOutput;

        return typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes > 0;
      });
    };

    if (
      [...metadata].some((edge) => !syntax.has(edge)) ||
      actual.some((edge) => !metadata.has(edge.key) && !isExternalGuardImport(edge))
    )
      throw new TypeError(
        "The actual main browser syntax differs from its captured import metadata",
      );

    mainEdges.set(
      output.path,
      actual.map((edge) => edge.path),
    );
  }

  const reaches = (from: string, targetPath: string): boolean => {
    const seen = new Set<string>();
    const pending = [from];

    while (pending.length) {
      const current = pending.pop()!;

      if (current === targetPath) return true;
      if (seen.has(current)) continue;

      seen.add(current);
      pending.push(...(mainEdges.get(current) ?? []));
    }

    return false;
  };

  for (const [key, role] of roles) {
    const owners = graph.filter((output) =>
      Reflect.ownKeys(output.inputs).some(
        (input) =>
          typeof input === "string" &&
          filenameKey(
            root,
            sourceMetadataFilename(input, "browser", "guard table output input"),
          ) === key,
      ),
    );
    const roots =
      role.role === "browser"
        ? [assetPath(browser.startupAsset, "guard startup graph root")]
        : [
            ...new Set(
              readRouteAssetPairs(browser.resumeAssets, "guard resume graph roots").values(),
            ),
          ];

    if (!owners.length || roots.some((path) => !owners.some((owner) => reaches(path, owner.path))))
      throw new TypeError(
        "The actual main graph does not connect its selected root and guard table input",
      );

    for (const site of tables.get(key) ?? [])
      if (!owners.some((owner) => reaches(owner.path, site.filename)))
        throw new TypeError(
          "The actual table output has no main chunk path to its selected guard entry",
        );
  }

  if (links) {
    for (const callback of links.resolves) {
      const sites = tables.get(filenameKey(root, callback.importer));

      if (
        sites &&
        !sites.some(
          (site) => site.specifier === callback.specifier && guardEntries.has(site.filename),
        )
      )
        throw new TypeError("An actual main table callback has no selected guard import site");
    }
  }

  return guardPaths;
}

/**
 * Snapshot separate guard producer evidence before asynchronous byte work.
 * @param value - Nonempty guard collection from the internal browser output closure.
 * @returns Frozen source, callback, graph and byte-pin records.
 * @throws TypeError for unexpected fields or malformed guard evidence.
 * @internal
 */
export function snapshotBrowserRouteGuardCaptures(
  value: unknown,
): readonly BrowserRouteGuardCaptureV1[] {
  const rows = array(value, "browser route guards");

  if (rows.length === 0) throw new TypeError("An empty browser guard collection must be omitted");

  return Object.freeze(
    rows.map((value, index) => {
      const label = "browser route guard[" + index + "]";
      const row = fields(
        value,
        [
          "routeFilename",
          "routeNodeIds",
          "sourceDigest",
          "entry",
          "declaration",
          "modules",
          "runtime",
          "callbacks",
          "entryAssociation",
          "outputs",
          "outputGraph",
          "entryOutput",
          "rawEntry",
          "map",
        ],
        label,
      );
      const entry = fields(row.entry, ["filename", "bindingId", "name"], label + ".entry");
      const declaration = fields(
        row.declaration,
        ["filename", "source", "digest", "routeSpecifier", "imports"],
        label + ".declaration",
      );
      const runtime = fields(
        row.runtime,
        [
          "filename",
          "source",
          "digest",
          "requestSpecifier",
          "generatedSpecifier",
          "packageManifest",
          "packageManifestDigest",
          "conditions",
          "conditionPath",
        ],
        label + ".runtime",
      );
      const association = fields(
        row.entryAssociation,
        ["requestedEntryPoint", "resolvedModuleId", "namespace"],
        label + ".entryAssociation",
      );
      const map = fields(
        row.map,
        ["path", "source", "sha256", "rawSource", "rawSha256"],
        label + ".map",
      );
      const text = (value: unknown, name: string): string => {
        if (typeof value !== "string") throw new TypeError(label + "." + name + " must be text");

        return value;
      };
      const sourcePath = (value: unknown, name: string) =>
        sourceEmissionSourceIdentityPath(value, label + "." + name);
      const digest = (value: unknown, name: string) =>
        sourceEmissionPrefixedDigest(value, label + "." + name);

      if (association.namespace !== "hesperia-route")
        throw new TypeError(label + " has an invalid entry namespace");

      return Object.freeze({
        routeFilename: sourcePath(row.routeFilename, "routeFilename"),
        routeNodeIds: Object.freeze(stringArray(row.routeNodeIds, label + ".routeNodeIds")),
        sourceDigest: digest(row.sourceDigest, "sourceDigest"),
        entry: Object.freeze({
          filename: sourcePath(entry.filename, "entry.filename"),
          bindingId: nonempty(entry.bindingId, label + ".entry.bindingId"),
          name: nonempty(entry.name, label + ".entry.name"),
        }),
        declaration: Object.freeze({
          filename: sourcePath(declaration.filename, "declaration.filename"),
          source: text(declaration.source, "declaration.source"),
          digest: digest(declaration.digest, "declaration.digest"),
          routeSpecifier: nonempty(
            declaration.routeSpecifier,
            label + ".declaration.routeSpecifier",
          ),
          imports: Object.freeze(
            array(declaration.imports, label + ".declaration.imports").map((value) => {
              const imported = fields(
                value,
                ["filename", "specifier"],
                label + ".declaration.import",
              );

              return Object.freeze({
                filename: sourcePath(imported.filename, "declaration.import.filename"),
                specifier: nonempty(imported.specifier, label + ".declaration.import.specifier"),
              });
            }),
          ),
        }),
        modules: Object.freeze(
          array(row.modules, label + ".modules").map((value) => {
            const raw = asData(value, label + ".module");
            const module = fields(
              raw,
              [
                "filename",
                "source",
                "digest",
                "moduleId",
                "bindings",
                "code",
                ...(Object.hasOwn(raw, "map") ? ["map"] : []),
                "imports",
              ],
              label + ".module",
            );
            const map = Object.hasOwn(module, "map")
              ? fields(module.map, ["source", "sha256"], label + ".module.map")
              : undefined;

            return Object.freeze({
              filename: sourcePath(module.filename, "module.filename"),
              source: text(module.source, "module.source"),
              digest: digest(module.digest, "module.digest"),
              moduleId: nonempty(module.moduleId, label + ".module.moduleId"),
              bindings: Object.freeze(
                array(module.bindings, label + ".module.bindings").map((value) => {
                  const binding = fields(value, ["id", "name"], label + ".module.binding");

                  return Object.freeze({
                    id: nonempty(binding.id, label + ".binding.id"),
                    name: nonempty(binding.name, label + ".binding.name"),
                  });
                }),
              ),
              code: text(module.code, "module.code"),
              ...(map
                ? {
                    map: Object.freeze({
                      source: text(map.source, "module.map.source"),
                      sha256: bareDigest(map.sha256, label + ".module.map.sha256"),
                    }),
                  }
                : {}),
              imports: Object.freeze(
                array(module.imports, label + ".module.imports").map((value) => {
                  const raw = asData(value, label + ".module.import");
                  const imported = fields(
                    value,
                    [
                      "source",
                      ...(Object.hasOwn(raw, "resolvedFilename") ? ["resolvedFilename"] : []),
                    ],
                    label + ".module.import",
                  );

                  return Object.freeze({
                    source: nonempty(imported.source, label + ".module.import.source"),
                    ...(Object.hasOwn(imported, "resolvedFilename")
                      ? {
                          resolvedFilename: sourcePath(
                            imported.resolvedFilename,
                            "module.import.resolvedFilename",
                          ),
                        }
                      : {}),
                  });
                }),
              ),
            });
          }),
        ),
        runtime: Object.freeze({
          filename: sourcePath(runtime.filename, "runtime.filename"),
          source: text(runtime.source, "runtime.source"),
          digest: digest(runtime.digest, "runtime.digest"),
          requestSpecifier: nonempty(runtime.requestSpecifier, label + ".runtime.requestSpecifier"),
          generatedSpecifier: nonempty(
            runtime.generatedSpecifier,
            label + ".runtime.generatedSpecifier",
          ),
          packageManifest: sourcePath(runtime.packageManifest, "runtime.packageManifest"),
          packageManifestDigest: digest(
            runtime.packageManifestDigest,
            "runtime.packageManifestDigest",
          ),
          conditions: Object.freeze(stringArray(runtime.conditions, label + ".runtime.conditions")),
          conditionPath: Object.freeze(
            stringArray(runtime.conditionPath, label + ".runtime.conditionPath"),
          ),
        }),
        callbacks: Object.freeze(
          array(row.callbacks, label + ".callbacks").map((value) => {
            const raw = asData(value, label + ".callback");

            if (raw.kind === "resolve") {
              const callback = fields(
                raw,
                ["kind", "from", "request", "namespace", "to", "targetNamespace"],
                label + ".resolve",
              );

              return Object.freeze({
                kind: "resolve" as const,
                from: text(callback.from, "resolve.from"),
                request: nonempty(callback.request, label + ".resolve.request"),
                namespace: text(callback.namespace, "resolve.namespace"),
                to: nonempty(callback.to, label + ".resolve.to"),
                targetNamespace: nonempty(
                  callback.targetNamespace,
                  label + ".resolve.targetNamespace",
                ),
              });
            }

            const callback = fields(
              raw,
              ["kind", "filename", "namespace", "source", "sha256"],
              label + ".load",
            );

            if (callback.kind !== "load")
              throw new TypeError(label + " has an unknown callback kind");

            return Object.freeze({
              kind: "load" as const,
              filename: nonempty(callback.filename, label + ".load.filename"),
              namespace: nonempty(callback.namespace, label + ".load.namespace"),
              source: text(callback.source, "load.source"),
              sha256: bareDigest(callback.sha256, label + ".load.sha256"),
            });
          }),
        ),
        entryAssociation: Object.freeze({
          requestedEntryPoint: nonempty(
            association.requestedEntryPoint,
            label + ".entryAssociation.requestedEntryPoint",
          ),
          resolvedModuleId: nonempty(
            association.resolvedModuleId,
            label + ".entryAssociation.resolvedModuleId",
          ),
          namespace: "hesperia-route" as const,
        }),
        outputs: Object.freeze(
          array(row.outputs, label + ".outputs").map((value) => {
            const output = fields(
              value,
              ["path", "kind", "mediaType", "sha256"],
              label + ".output",
            );

            return Object.freeze({
              path: assetPath(output.path, label + ".output.path"),
              kind: nonempty(output.kind, label + ".output.kind"),
              mediaType: text(output.mediaType, "output.mediaType"),
              sha256: bareDigest(output.sha256, label + ".output.sha256"),
            });
          }),
        ),
        outputGraph: Object.freeze(
          readOutputGraph(row.outputGraph, label + ".outputGraph", "browser"),
        ),
        entryOutput: assetPath(row.entryOutput, label + ".entryOutput"),
        rawEntry: text(row.rawEntry, "rawEntry"),
        map: Object.freeze({
          path: assetPath(map.path, label + ".map.path"),
          source: text(map.source, "map.source"),
          sha256: bareDigest(map.sha256, label + ".map.sha256"),
          rawSource: text(map.rawSource, "map.rawSource"),
          rawSha256: bareDigest(map.rawSha256, label + ".map.rawSha256"),
        }),
      });
    }),
  );
}

/** @internal Snapshot actual main bundle guard-link observations before asynchronous validation. */
export function snapshotBrowserRouteGuardLinks(value: unknown): BrowserRouteGuardLinksV1 {
  const row = fields(value, ["resolves", "loads"], "browser guard links");

  const resolves = array(row.resolves, "browser guard resolves").map((value) => {
    const item = fields(
      value,
      ["importer", "namespace", "specifier", "returned"],
      "browser guard resolve",
    );
    const raw = asData(item.returned, "browser guard resolve return");
    const returned = fields(
      raw,
      [
        "path",
        ...(Object.hasOwn(raw, "namespace") ? ["namespace"] : []),
        ...(Object.hasOwn(raw, "external") ? ["external"] : []),
      ],
      "browser guard resolve return",
    );

    if (Object.hasOwn(returned, "external") && typeof returned.external !== "boolean")
      throw new TypeError("A browser guard callback has an invalid external decision");

    return Object.freeze({
      importer: nonempty(item.importer, "browser guard importer"),
      namespace: text(item.namespace, "browser guard namespace"),
      specifier: nonempty(item.specifier, "browser guard request"),
      returned: Object.freeze({
        path: nonempty(returned.path, "browser guard returned path"),
        ...(Object.hasOwn(returned, "namespace")
          ? { namespace: nonempty(returned.namespace, "browser guard returned namespace") }
          : {}),
        ...(Object.hasOwn(returned, "external") ? { external: returned.external as boolean } : {}),
      }),
    });
  });

  const loads = array(row.loads, "browser guard loads").map((value) => {
    const item = fields(
      value,
      ["filename", "namespace", "contents", "loader", "resolveDir"],
      "browser guard load",
    );

    if (item.loader !== "js")
      throw new TypeError("A generated guard table has an invalid actual loader");

    return Object.freeze({
      filename: nonempty(item.filename, "browser guard loaded filename"),
      namespace: nonempty(item.namespace, "browser guard loaded namespace"),
      contents: text(item.contents, "browser guard supplied source"),
      loader: "js" as const,
      resolveDir: nonempty(item.resolveDir, "browser guard resolve directory"),
    });
  });

  return Object.freeze({ resolves: Object.freeze(resolves), loads: Object.freeze(loads) });
}

function browserBundleFields(value: unknown, label: string): Data {
  const row = asData(value, label);

  const hasGuards = Object.hasOwn(row, "routeGuards");
  const hasLinks = Object.hasOwn(row, "routeGuardLinks");
  const selected = fields(
    row,
    [
      "outputs",
      "outputDigests",
      "resumeAssets",
      "styles",
      ...(hasGuards ? ["routeGuards"] : []),
      ...(hasLinks ? ["routeGuardLinks"] : []),
    ],
    label,
  );

  return Object.freeze({
    ...selected,
    ...(hasGuards ? { routeGuards: snapshotBrowserRouteGuardCaptures(selected.routeGuards) } : {}),
    ...(hasLinks
      ? { routeGuardLinks: snapshotBrowserRouteGuardLinks(selected.routeGuardLinks) }
      : {}),
  });
}

function digestText(source: string): string {
  return digestBytes(new TextEncoder().encode(source));
}

function validateStyles(
  value: unknown,
  stagedFiles: readonly {
    readonly kind: "stylesheet";
    readonly artifactPath: string;
    readonly sha256: string;
  }[],
  outputDigests: readonly { readonly path: string; readonly sha256: string }[],
  graph: readonly OutputGraphRecord[],
  guardPaths: ReadonlySet<string> = new Set(),
): void {
  const styles = fields(value, ["roots", "topology", "route"], "browser style output closure");

  for (const [index, item] of array(styles.roots, "browser style roots").entries()) {
    const candidate = asData(item, `browser style roots[${index}]`);
    const hasHref = Object.hasOwn(candidate, "href");
    const root = fields(
      item,
      hasHref
        ? ["id", "revision", "path", "href", "dependencies", "outputs"]
        : ["id", "revision", "path", "dependencies", "outputs"],
      `browser style roots[${index}]`,
    );

    if (
      typeof root.id !== "string" ||
      !root.id ||
      typeof root.path !== "string" ||
      (hasHref && typeof root.href !== "string")
    )
      throw new TypeError(`Browser style roots[${index}] has invalid identity`);

    jsonValue(root.revision, `browser style roots[${index}].revision`);
    stringArray(root.dependencies, `browser style roots[${index}].dependencies`);
    stringArray(root.outputs, `browser style roots[${index}].outputs`).forEach(
      (path, outputIndex) =>
        assetPath(path, `browser style roots[${index}].outputs[${outputIndex}]`),
    );
  }

  if (styles.topology !== null) jsonValue(styles.topology, "browser style topology");
  if (styles.route !== null) readStyleRoute(styles.route);

  const staged = new Map(stagedFiles.map((item) => [item.artifactPath, item.sha256]));

  if (staged.size !== stagedFiles.length)
    throw new TypeError("Browser staged styles repeat an artifact path");

  const expected = new Set([...graph.map((item) => item.path), ...staged.keys(), ...guardPaths]);
  const actual = new Set(outputDigests.map((item) => item.path));

  if (
    graph.some((item) => staged.has(item.path) || guardPaths.has(item.path)) ||
    [...guardPaths].some((path) => staged.has(path))
  )
    throw new TypeError(
      "Browser staged stylesheet/guard collides with another captured output path",
    );

  if (expected.size !== actual.size || [...expected].some((path) => !actual.has(path)))
    throw new TypeError(
      "Browser output digests must cover exactly compiler outputs, captured stylesheets and separate guard outputs/maps",
    );

  for (const item of stagedFiles)
    if (outputDigests.find((digest) => digest.path === item.artifactPath)?.sha256 !== item.sha256)
      throw new TypeError(
        `Browser staged stylesheet is absent from output closure: ${item.artifactPath}`,
      );
}

function readStyleRoute(value: unknown): unknown {
  const route = fields(value, ["compositions", "views"], "browser style route closure");
  const compositions = jsonValue(route.compositions, "browser style route compositions");
  const views = array(route.views, "browser style route views").map((item, index) => {
    const pair = array(item, `browser style route views[${index}]`);

    if (pair.length !== 2 || typeof pair[0] !== "string")
      throw new TypeError(`Browser style route views[${index}] is invalid`);

    return Object.freeze([
      pair[0],
      jsonValue(pair[1], `browser style route views[${index}].value`),
    ] as const);
  });

  return Object.freeze({ compositions, views: Object.freeze(views) });
}

function outputReference(
  value: string,
  importer: string,
  target: OutputTarget,
): string | undefined {
  const normalized = value.replaceAll("\\", "/");

  if (target === "native") {
    if (normalized.startsWith("/")) return undefined;
    const resolved = posix.normalize(posix.join(posix.dirname(importer), normalized));

    if (resolved === ".." || resolved.startsWith("../")) return undefined;

    try {
      return relativeArtifactPath(resolved, "native output import path");
    } catch {
      return undefined;
    }
  }

  const assetIndex = normalized.lastIndexOf("/assets/");

  if (assetIndex >= 0) return assetPath(normalized.slice(assetIndex), "output import path");
  if (normalized.startsWith("assets/")) return assetPath(`/${normalized}`, "output import path");

  const joined = posix.normalize(posix.join(posix.dirname(importer), normalized));

  return joined.startsWith("/assets/") ? assetPath(joined, "output import path") : undefined;
}

/** @internal Recover the original source filename from a Bun graph input. */
export function sourceMetadataFilename(value: string, target: OutputTarget, label: string): string {
  const namespaces = target === "native" ? nativeMetadataNamespaces : browserMetadataNamespaces;
  const namespace = namespaces.find((candidate) => value.startsWith(`${candidate}:`));

  if (!namespace) throw new TypeError(`${label} uses an unsupported producer source namespace`);

  const filename = value.slice(namespace.length + 1);

  if (namespace !== "hesperia-server-virtual-resume-compiled")
    return nonempty(filename, `${label} source filename`);

  const resumeSuffix = ".hesperia-resume.mjs";

  if (!filename.endsWith(resumeSuffix))
    throw new TypeError(`${label} has an invalid virtual resume source filename`);

  return nonempty(filename.slice(0, -resumeSuffix.length), `${label} source filename`);
}

/** @internal Read a package name from its captured bootstrap artifact path. */
export function packageNameFromArtifact(artifactPath: string): string | undefined {
  const prefix = "__hesperia_native_bootstrap_v1/node_modules/";

  if (!artifactPath.startsWith(prefix)) return undefined;

  const parts = artifactPath.slice(prefix.length).split("/");

  if (parts.length < 2) return undefined;

  return parts[0]!.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
}

function sourceIndex(
  value: readonly SourceRecord[],
  root: string,
  label: string,
): ReadonlyMap<string, SourceRecord> {
  const result = new Map<string, SourceRecord>();

  for (const row of value) {
    const key = filenameKey(root, row.filename);

    if (result.has(key) || row.digest !== prefixedDigest(row.source))
      throw new TypeError(`${label} contains duplicate or corrupt source bytes`);

    result.set(key, row);
  }

  return result;
}

function filenameKey(root: string, filename: string): string {
  if (!filename || filename.includes("\0"))
    throw new TypeError("A source relation path must be nonempty");

  const capturedRoot = root.replaceAll("\\", "/");
  const capturedPath = filename.replaceAll("\\", "/");

  if (/^[A-Za-z]:\//u.test(capturedRoot) || capturedRoot.startsWith("//"))
    return windowsFilenameKey(capturedRoot, capturedPath);

  if (capturedRoot.startsWith("/")) {
    if (/^[A-Za-z]:\//u.test(capturedPath) || capturedPath.startsWith("//"))
      return windowsFilenameKey(capturedPath, capturedPath);

    return posix.normalize(
      capturedPath.startsWith("/") ? capturedPath : `${capturedRoot}/${capturedPath}`,
    );
  }

  throw new TypeError("Captured project root must be an absolute lexical path");
}

function windowsFilenameKey(root: string, filename: string): string {
  const rootPath = windowsAbsoluteParts(root);
  const absolutePath = windowsAbsolutePartsIfAbsolute(filename);
  const rooted = filename.startsWith("/") && !filename.startsWith("//");
  const prefix = absolutePath?.prefix ?? rootPath.prefix;
  const base = absolutePath ? [] : rooted ? [] : rootPath.segments;
  const rest = absolutePath?.rest ?? (rooted ? filename.slice(1) : filename);
  const segments = [...base];

  for (const segment of rest.split("/")) {
    if (!segment || segment === ".") continue;

    if (segment === "..") {
      if (segments.length > 0) segments.pop();
      continue;
    }

    segments.push(segment);
  }

  return `${prefix}/${segments.join("/")}`.replace(/\/$/u, "/").toLowerCase();
}

function windowsAbsolutePartsIfAbsolute(
  value: string,
): ReturnType<typeof windowsAbsoluteParts> | undefined {
  const slashPrefixedDrive = /^\/([A-Za-z]:\/.*)$/u.exec(value);

  if (slashPrefixedDrive) return windowsAbsoluteParts(slashPrefixedDrive[1]!);
  if (/^[A-Za-z]:\//u.test(value) || value.startsWith("//")) return windowsAbsoluteParts(value);

  if (/^[A-Za-z]:/u.test(value))
    throw new TypeError("Captured Windows path cannot be drive-relative");

  return undefined;
}

function windowsPathSegments(value: string): string[] {
  const segments: string[] = [];

  for (const segment of value.split("/")) {
    if (!segment || segment === ".") continue;

    if (segment === "..") {
      if (segments.length > 0) segments.pop();
      continue;
    }

    segments.push(segment);
  }

  return segments;
}

function windowsAbsoluteParts(value: string): {
  readonly prefix: string;
  readonly rest: string;
  readonly segments: readonly string[];
} {
  const drive = /^([A-Za-z]):\/(.*)$/u.exec(value);

  if (drive)
    return {
      prefix: `${drive[1]!.toLowerCase()}:`,
      rest: drive[2]!,
      segments: windowsPathSegments(drive[2]!),
    };

  if (value.startsWith("//")) {
    const parts = value.slice(2).split("/");
    const server = parts.shift();
    const share = parts.shift();

    if (!server || !share || server === "." || server === ".." || share === "." || share === "..")
      throw new TypeError("Captured UNC path must identify a server and share");

    return {
      prefix: `//${server}/${share}`,
      rest: parts.join("/"),
      segments: windowsPathSegments(parts.join("/")),
    };
  }

  throw new TypeError("Captured Windows path must be drive-absolute or UNC");
}

function assertSortedUnique(values: readonly string[], label: string): void {
  const seen = new Set<string>();

  for (let index = 0; index < values.length; index++) {
    const value = values[index]!;

    if (seen.has(value) || (index > 0 && values[index - 1]!.localeCompare(value) >= 0))
      throw new TypeError(`${label} must be unique and sorted by path`);

    seen.add(value);
  }
}

function capturePath(value: unknown, label: string): string {
  if (typeof value !== "string" || !value || value.includes("\\") || value.includes("\0"))
    throw new TypeError(`${label} must be a canonical capture path`);

  const path = value.startsWith("/") ? assetPath(value, label) : value;

  if (path.split("/").some((segment) => !segment || segment === "." || segment === ".."))
    throw new TypeError(`${label} must not contain empty or traversal segments`);

  return path;
}

function assetPath(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    !value.startsWith("/assets/") ||
    value.includes("\\") ||
    value.includes("\0")
  )
    throw new TypeError(`${label} must be a captured /assets path`);

  if (
    value
      .slice(1)
      .split("/")
      .some((segment) => !segment || segment === "." || segment === "..")
  )
    throw new TypeError(`${label} must be a canonical /assets path`);

  return value;
}

function outputArtifactPath(value: unknown, target: OutputTarget, label: string): string {
  return target === "native" ? relativeArtifactPath(value, label) : assetPath(value, label);
}

function relativeArtifactPath(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.startsWith("/") ||
    value.includes("\\") ||
    value.includes("\0")
  )
    throw new TypeError(`${label} must be a capture-relative output path`);

  if (value.split("/").some((segment) => !segment || segment === "." || segment === ".."))
    throw new TypeError(`${label} must be a canonical capture-relative path`);

  return value;
}

function fields(value: unknown, expected: readonly string[], label: string): Data {
  const record = asData(value, label);
  const keys = Reflect.ownKeys(record);

  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index]))
    throw new TypeError(`${label} has unexpected, missing or misordered own fields`);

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
  const keys = Reflect.ownKeys(value);
  const descriptor = Object.getOwnPropertyDescriptor(value, "length");
  const length = descriptor && "value" in descriptor ? descriptor.value : undefined;

  if (
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    keys.length !== length + 1 ||
    keys[length] !== "length"
  )
    throw new TypeError(`${label} must be a dense array without extra properties`);

  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor || !("value" in descriptor) || keys[index] !== String(index))
      throw new TypeError(`${label}[${index}] must be an own data element`);
  }

  return value;
}

function jsonObject(value: unknown, label: string): Data {
  return asData(jsonValue(value, label), label);
}

function jsonValue(value: unknown, label: string): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;

  if (Array.isArray(value))
    return Object.freeze(
      array(value, label).map((item, index) => jsonValue(item, `${label}[${index}]`)),
    );

  const record = asData(value, label);
  const output: Record<string, unknown> = {};

  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== "string") throw new TypeError(`${label} cannot contain symbol fields`);
    Object.defineProperty(output, key, {
      value: jsonValue(record[key], `${label}.${key}`),
      enumerable: true,
      writable: false,
      configurable: false,
    });
  }

  return Object.freeze(output);
}

function nonempty(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${label} must be nonempty`);

  return value;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string") throw new TypeError(`${label} must be a string`);
  return value;
}

function stringArray(value: unknown, label: string): readonly string[] {
  return Object.freeze(array(value, label).map((item, index) => text(item, `${label}[${index}]`)));
}

function bareDigest(value: unknown, label: string): string {
  if (typeof value !== "string" || !byteDigestPattern.test(value))
    throw new TypeError(`${label} must be a lowercase SHA-256 digest`);

  return value;
}

function prefixedDigest(value: string): string {
  return `sha256-${digestBytes(utf8(value))}`;
}

function digestBytes(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function decodeUtf8(value: Uint8Array, label: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(value);
  } catch (cause) {
    throw new TypeError(`${label} is not valid UTF-8`, { cause });
  }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function nativeFilesDigest(
  files: ReadonlyMap<string, Uint8Array>,
  path: string,
): string | undefined {
  const bytes = files.get(path);

  return bytes ? digestBytes(bytes) : undefined;
}

function assertSameData(left: unknown, right: unknown, label: string): void {
  if (JSON.stringify(left) !== JSON.stringify(right)) throw new TypeError(`${label} do not match`);
}

/**
 * One exact native bundler invocation used for the original and final source-emission phases.
 */
interface NativeSourceEmissionInvocationV1 {
  /** Exact root value passed to the native bundler. */
  readonly root: string;
  /** Exact entrypoint value passed to the native bundler. */
  readonly entrypoint: string;
  /** The exact paired Workerd roots, present only for the joint producer. */
  readonly entrypoints?: readonly [string, string];
  /** Runtime selected by the native target. */
  readonly runtime: "node" | "bun" | "workerd";
  /** Bun build target selected for that runtime. */
  readonly target: "node" | "bun" | "browser";
  /** Native output module format. */
  readonly format: "esm";
  /** Whether code splitting was enabled. */
  readonly splitting: true;
  /** Whether the native bundler generated a metafile. */
  readonly metafile: true;
  /** Exact conditions supplied to the native bundler. */
  readonly conditions: readonly string[];
  /** Exact external module spellings supplied to the native bundler. */
  readonly external: readonly string[];
  /** Explicit tsconfig override; null records that the producer supplied none. */
  readonly tsconfig: null;
}

/** Exact original source and loader values supplied to the census onLoad callback. */
interface NativeSourceEmissionOriginalV1 {
  /** Canonical source identity: root-relative inside the root, absolute outside it. */
  readonly filename: string;
  /** Original bundler callback namespace. */
  readonly namespace: string;
  /** Which existing source owner supplied the original contents. */
  readonly origin: "compiler" | "captured";
  /** Authored or resolver-owned source digest, not the generated code digest. */
  readonly sourceDigest: string;
  /** Exact original code string returned by the census onLoad callback. */
  readonly code: string;
  /** Exact original loader returned by the census onLoad callback. */
  readonly loader: string;
  /** Exact original resolve directory returned by the census onLoad callback. */
  readonly resolveDir: string;
}

/** Actual paired SERVER descriptor export selected for forwarding. */
interface NativeSourceEmissionOriginV1 {
  readonly role?: "worker-request" | "static-provider-input";
  /** Canonical paired SERVER source identity: root-relative inside the root, absolute outside it. */
  readonly filename: string;
  /** Actual render-plan module identity. */
  readonly moduleId: string;
  /** Authored source digest retained by the final paired emission. */
  readonly sourceDigest: string;
  /** Actual generated SERVER descriptor export name. */
  readonly descriptorExport: string;
  /** Unique generated alias exposed through an original module namespace. */
  readonly alias: string;
  /** Complete component identities in the paired render plan. */
  readonly componentIds: readonly string[];
}

/** One direct export route for a selected descriptor alias. */
interface NativeSourceEmissionRouteV1 {
  readonly role?: "worker-request" | "static-provider-input";
  /** Canonical source identity whose final output carries this route. */
  readonly filename: string;
  /** Descriptor alias routed through this module. */
  readonly alias: string;
  /** Export name at this module: origin export or forwarded alias. */
  readonly exportName: string;
  /** Number of witnessed original static edges from this module to the origin. */
  readonly distance: number;
  /** Original request spelling for a forwarding edge, absent at the origin. */
  readonly specifier?: string;
  /** Exact source identity selected by that original request, absent at the origin. */
  readonly target?: string;
}

/** The exact selected resolver result recorded by an original onResolve callback. */
type NativeSourceEmissionSelectionV1 =
  | NativeModuleResolutionGraphV2["edges"][number]["result"]
  | null;

/** Fields returned by the original native onResolve callback. */
interface NativeSourceEmissionReturnedV1 {
  /** Exact returned native path. */
  readonly path: string;
  /** Returned namespace, preserved only when the callback supplied it. */
  readonly namespace?: string;
  /** Returned external decision, preserved only when the callback supplied it. */
  readonly external?: boolean;
}

/** One actual native onResolve callback observation. */
interface NativeSourceEmissionRequestV1 {
  /** Exact raw native callback importer; empty is allowed only for the actual entry callback. */
  readonly importer: string;
  /** Raw importer namespace. */
  readonly namespace: string;
  /** Raw native callback kind. */
  readonly kind: string;
  /** Original native request spelling. */
  readonly specifier: string;
  /** Only the synthetic Node callback carries Bun's exact resolution directory. */
  readonly resolveDir?: ".";
  /** Exact selected resolver result, or null when this callback branch made no resolver selection. */
  readonly selection: NativeSourceEmissionSelectionV1;
  /** Exact callback return fields, or null for an actual undefined resolver fallback. */
  readonly returned: NativeSourceEmissionReturnedV1 | null;
}

/** One actual native onLoad callback return. */
interface NativeSourceEmissionLoadV1 {
  /** Actual callback path, relative to the captured root when it is inside that root. */
  readonly filename: string;
  /** Raw source namespace supplied to the callback. */
  readonly namespace: string;
  /** Exact contents string returned by that callback. */
  readonly contents: string;
  /** SHA-256 of the exact supplied UTF-8 input, independent of SDK metadata byte-count semantics. */
  readonly sha256: string;
  /** Exact loader returned by that callback. */
  readonly loader: string;
  /** Exact resolve directory returned by that callback. */
  readonly resolveDir: string;
}

/** One exact final BuildArtifact from a native build phase. */
interface NativeSourceEmissionOutputV1 {
  /** Capture-relative native output path. */
  readonly path: string;
  /** Base64 encoding of the actual output bytes. */
  readonly bytes: string;
  /** Lowercase SHA-256 digest of the decoded output bytes. */
  readonly sha256: string;
}

interface NativeJointRoleV1 {
  readonly role: "singleton" | "per-owner-input" | "worker-request" | "static-provider-input";
  readonly source: string;
  readonly artifact: string;
  readonly exportName: string;
  readonly output: string;
  readonly outputSha256: string;
}

interface NativeJointPhaseV1 {
  readonly roles: readonly [NativeJointRoleV1, NativeJointRoleV1];
  readonly singletonOutputs?: readonly string[];
  readonly workerOutputs?: readonly string[];
  readonly perOwnerOutputs: readonly string[];
  readonly sharedOutputs: readonly string[];
}

interface NativePerOwnerSelectionV1 {
  readonly version: 1;
  readonly buildIdentity: string;
  readonly logicalEntry: { readonly path: string; readonly exportName: "default" };
  readonly routeData?: {
    readonly renderIdentity: string;
    readonly serverEntry: { readonly path: string; readonly exportName: "default" };
  };
  readonly factory: {
    readonly sourceFilename: string;
    readonly sourceSha256: string;
    readonly artifactPath: string;
    readonly exportName: "__hesperia_create_per_owner_entry_input_v1";
  };
}

interface NativeStaticProviderSelectionV1 {
  readonly version: 1;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly factory: {
    readonly sourceFilename: string;
    readonly sourceSha256: string;
    readonly artifactPath: string;
    readonly exportName: "__hesperia_create_static_provider_entry_input_v1";
  };
  readonly plans: {
    readonly sourceFilename: string;
    readonly sourceSha256: string;
    readonly exportName: "staticProviderPlans";
  };
}

/** Producer-owned role data is untrusted until Hosting snapshots and verifies it. */
interface NativeStaticProviderRoleInputV1 {
  readonly pair: object;
  readonly nativeResolution: object;
  readonly nativeResolutionInvocation: object;
  readonly nativeImportEdges: readonly object[];
  readonly capturedSourceImports: readonly object[];
  readonly staticDimensions: readonly { readonly routeId: string; readonly value: object }[];
  readonly staticInputDeclarations: readonly { readonly routeId: string; readonly value: object }[];
  readonly staticPageInputs: readonly object[];
  readonly requestStaticDimensions: readonly { readonly routeId: string; readonly value: object }[];
  readonly requestStaticInputDeclarations: readonly {
    readonly routeId: string;
    readonly value: object;
  }[];
  readonly requestStaticPageInputs: readonly object[];
  readonly checkedTargets: object;
  readonly bootstrap: object;
  readonly checkedSources: readonly {
    readonly filename: string;
    readonly source: string;
    readonly digest: string;
  }[];
  readonly compilerModules: readonly {
    readonly filename: string;
    readonly code: string;
    readonly sourceDigest: string;
  }[];
}

interface NativeStaticProviderRoleEvidenceV1 extends NativeStaticProviderRoleInputV1 {
  readonly pair: Data;
  readonly nativeResolution: Data;
  readonly nativeResolutionInvocation: Data;
  readonly nativeImportEdges: readonly Data[];
  readonly capturedSourceImports: readonly Data[];
  readonly staticDimensions: readonly { readonly routeId: string; readonly value: Data }[];
  readonly staticInputDeclarations: readonly { readonly routeId: string; readonly value: Data }[];
  readonly staticPageInputs: readonly Data[];
  readonly requestStaticDimensions: readonly { readonly routeId: string; readonly value: Data }[];
  readonly requestStaticInputDeclarations: readonly {
    readonly routeId: string;
    readonly value: Data;
  }[];
  readonly requestStaticPageInputs: readonly Data[];
  readonly checkedTargets: Data;
  readonly bootstrap: Data;
  readonly checkedSources: readonly {
    readonly filename: string;
    readonly source: string;
    readonly digest: string;
  }[];
  readonly compilerModules: readonly {
    readonly filename: string;
    readonly code: string;
    readonly sourceDigest: string;
  }[];
}

/** Raw callback and output observations for one native build phase. */
interface NativeSourceEmissionPhaseV1 {
  /** Raw original callback rows in callback order; repeated rows are retained. */
  readonly requests: readonly NativeSourceEmissionRequestV1[];
  /** Raw original onLoad rows in callback order; repeated rows are retained. */
  readonly loads: readonly NativeSourceEmissionLoadV1[];
  /** Complete raw native metafile, retained as plain JSON for the verifier. */
  readonly metafile: Data;
  /** Actual output artifacts and their byte pins. */
  readonly outputs: readonly NativeSourceEmissionOutputV1[];
  readonly joint?: NativeJointPhaseV1;
}

/**
 * Separate native source-emission evidence. Original compilerModules remain original CompileResult code.
 */
export interface NativeSourceEmissionV1 {
  /** Source-emission evidence version. */
  readonly version: 1;
  /** Frozen original native bundler invocation. */
  readonly invocation: NativeSourceEmissionInvocationV1;
  readonly selection?: NativePerOwnerSelectionV1;
  readonly staticProvider?: NativeStaticProviderSelectionV1;
  /** Actual static pair, resolver and compiler modules from the distinct STATIC role Program. */
  readonly staticProviderRole?: NativeStaticProviderRoleInputV1;
  /** Unique original onLoad source inputs used by both phases. */
  readonly originals: readonly NativeSourceEmissionOriginalV1[];
  /** Actual paired descriptor origins and their deterministic aliases. */
  readonly origins: readonly NativeSourceEmissionOriginV1[];
  /** Exact original static edge routes used to forward descriptor aliases. */
  readonly routes: readonly NativeSourceEmissionRouteV1[];
  /** Unaugmented native build observations. */
  readonly census: NativeSourceEmissionPhaseV1;
  /** Final augmented native build observations. */
  readonly final: NativeSourceEmissionPhaseV1;
}

type NativeSourceEmissionSnapshotV1 = Omit<NativeSourceEmissionV1, "staticProviderRole"> & {
  readonly staticProviderRole?: NativeStaticProviderRoleEvidenceV1;
};

/** Strictly snapshot the explicit source-emission schema without interpreting its provenance. */
export function snapshotNativeSourceEmission(value: unknown): NativeSourceEmissionSnapshotV1 {
  const candidate = asData(value, "native source emission");
  const hasSelection = Object.hasOwn(candidate, "selection");
  const hasStaticProvider = Object.hasOwn(candidate, "staticProvider");
  const hasStaticProviderRole = Object.hasOwn(candidate, "staticProviderRole");

  if (hasSelection && hasStaticProvider)
    throw new TypeError("Native source emission cannot select two second-root roles");

  if (hasStaticProvider !== hasStaticProviderRole)
    throw new TypeError("A STATIC provider selection requires its independent role evidence");

  const paired = hasSelection || hasStaticProvider;
  const row = fields(
    candidate,
    [
      "version",
      "invocation",
      ...(hasSelection ? ["selection"] : []),
      ...(hasStaticProvider ? ["staticProvider"] : []),
      ...(hasStaticProviderRole ? ["staticProviderRole"] : []),
      "originals",
      "origins",
      "routes",
      "census",
      "final",
    ],
    "native source emission",
  );

  if (row.version !== 1) throw new TypeError("Native source emission version is invalid");

  const invocation = snapshotSourceEmissionInvocation(
    row.invocation,
    "native source emission.invocation",
    paired,
  );

  return Object.freeze({
    version: 1,
    invocation,
    ...(hasSelection ? { selection: snapshotPerOwnerSelection(row.selection) } : {}),
    ...(hasStaticProvider
      ? { staticProvider: snapshotStaticProviderSelection(row.staticProvider) }
      : {}),
    ...(hasStaticProviderRole
      ? { staticProviderRole: snapshotStaticProviderRoleEvidence(row.staticProviderRole) }
      : {}),
    originals: Object.freeze(
      array(row.originals, "native source emission.originals").map((item, index) =>
        snapshotSourceEmissionOriginal(item, "native source emission.originals[" + index + "]"),
      ),
    ),
    origins: Object.freeze(
      array(row.origins, "native source emission.origins").map((item, index) =>
        snapshotSourceEmissionOrigin(item, "native source emission.origins[" + index + "]"),
      ),
    ),
    routes: Object.freeze(
      array(row.routes, "native source emission.routes").map((item, index) =>
        snapshotSourceEmissionRoute(item, "native source emission.routes[" + index + "]"),
      ),
    ),
    census: snapshotSourceEmissionPhase(
      row.census,
      "native source emission.census",
      invocation,
      hasStaticProvider,
    ),
    final: snapshotSourceEmissionPhase(
      row.final,
      "native source emission.final",
      invocation,
      hasStaticProvider,
    ),
  });
}

/**
 * Compare every compiler-origin onLoad original to its exact paired server module.
 * This preserves the original codeDigest binding; augmented source is carried separately.
 */
export function assertNativeSourceEmissionCompilerInputs(
  emission: NativeSourceEmissionV1,
  modules: readonly {
    readonly filename: string;
    readonly code: string;
    readonly sourceDigest: string;
  }[],
  root: string,
): void {
  const modulesByFilename = new Map<
    string,
    {
      readonly code: string;
      readonly sourceDigest: string;
    }
  >();

  for (const module of modules) {
    if (
      !module ||
      typeof module.filename !== "string" ||
      typeof module.code !== "string" ||
      typeof module.sourceDigest !== "string"
    )
      throw new TypeError("Paired SERVER compiler input is malformed");

    const key = filenameKey(root, module.filename);

    if (modulesByFilename.has(key))
      throw new TypeError("Paired SERVER compiler inputs repeat a canonical filename");

    modulesByFilename.set(key, { code: module.code, sourceDigest: module.sourceDigest });
  }

  const staticModulesByFilename = new Map(
    (emission.staticProviderRole?.compilerModules ?? []).map((module) => [
      filenameKey(root, module.filename),
      { code: module.code, sourceDigest: module.sourceDigest },
    ]),
  );

  for (const original of emission.originals) {
    const isStaticProvider = original.namespace.startsWith("hesperia-native-static-");
    const selectedModules = isStaticProvider ? staticModulesByFilename : modulesByFilename;
    const module = selectedModules.get(filenameKey(root, original.filename));

    if (original.origin !== "compiler") {
      if (module)
        throw new TypeError("A paired SERVER compiler original was relabeled as captured source");

      continue;
    }

    if (!module || module.code !== original.code || module.sourceDigest !== original.sourceDigest)
      throw new TypeError(
        "Native compiler original differs from its exact paired SERVER input: " + original.filename,
      );
  }
}

function snapshotSourceEmissionInvocation(
  value: unknown,
  label: string,
  paired: boolean,
): NativeSourceEmissionInvocationV1 {
  const row = fields(
    value,
    [
      "root",
      "entrypoint",
      ...(paired ? ["entrypoints"] : []),
      "runtime",
      "target",
      "format",
      "splitting",
      "metafile",
      "conditions",
      "external",
      "tsconfig",
    ],
    label,
  );
  const runtime = row.runtime;
  const target = row.target;

  if (runtime !== "node" && runtime !== "bun" && runtime !== "workerd")
    throw new TypeError(label + ".runtime is invalid");

  if (target !== "node" && target !== "bun" && target !== "browser")
    throw new TypeError(label + ".target is invalid");

  if (
    row.format !== "esm" ||
    row.splitting !== true ||
    row.metafile !== true ||
    row.tsconfig !== null
  )
    throw new TypeError(label + " does not retain the selected native invocation shape");

  const root = text(row.root, label + ".root");
  const entrypoint = text(row.entrypoint, label + ".entrypoint");
  const entries = paired ? stringArray(row.entrypoints, label + ".entrypoints") : undefined;

  if (
    paired &&
    (runtime !== "workerd" ||
      !entries ||
      entries.length !== 2 ||
      filenameKey(root, entries[0]!) !== filenameKey(root, entrypoint) ||
      filenameKey(root, entries[0]!) === filenameKey(root, entries[1]!))
  )
    throw new TypeError(label + " must retain the two distinct Workerd roots in order");

  return Object.freeze({
    root,
    entrypoint,
    ...(entries ? { entrypoints: Object.freeze([entries[0]!, entries[1]!] as const) } : {}),
    runtime,
    target,
    format: "esm",
    splitting: true,
    metafile: true,
    conditions: stringArray(row.conditions, label + ".conditions"),
    external: stringArray(row.external, label + ".external"),
    tsconfig: null,
  });
}

function snapshotSourceEmissionOriginal(
  value: unknown,
  label: string,
): NativeSourceEmissionOriginalV1 {
  const row = fields(
    value,
    ["filename", "namespace", "origin", "sourceDigest", "code", "loader", "resolveDir"],
    label,
  );
  const origin = row.origin;

  if (origin !== "compiler" && origin !== "captured")
    throw new TypeError(label + ".origin is invalid");

  return Object.freeze({
    filename: sourceEmissionSourceIdentityPath(row.filename, label + ".filename"),
    namespace: text(row.namespace, label + ".namespace"),
    origin,
    sourceDigest: sourceEmissionPrefixedDigest(row.sourceDigest, label + ".sourceDigest"),
    code: text(row.code, label + ".code"),
    loader: text(row.loader, label + ".loader"),
    resolveDir: text(row.resolveDir, label + ".resolveDir"),
  });
}

function snapshotSourceEmissionOrigin(value: unknown, label: string): NativeSourceEmissionOriginV1 {
  const candidate = asData(value, label);
  const hasRole = Object.hasOwn(candidate, "role");
  const row = fields(
    candidate,
    [
      ...(hasRole ? ["role"] : []),
      "filename",
      "moduleId",
      "sourceDigest",
      "descriptorExport",
      "alias",
      "componentIds",
    ],
    label,
  );

  if (hasRole && row.role !== "worker-request" && row.role !== "static-provider-input")
    throw new TypeError(label + ".role is invalid");

  return Object.freeze({
    ...(hasRole ? { role: row.role as NativeSourceEmissionOriginV1["role"] } : {}),
    filename: sourceEmissionSourceIdentityPath(row.filename, label + ".filename"),
    moduleId: nonempty(row.moduleId, label + ".moduleId"),
    sourceDigest: sourceEmissionPrefixedDigest(row.sourceDigest, label + ".sourceDigest"),
    descriptorExport: nonempty(row.descriptorExport, label + ".descriptorExport"),
    alias: nonempty(row.alias, label + ".alias"),
    componentIds: Object.freeze(
      stringArray(row.componentIds, label + ".componentIds").map((componentId, index) =>
        nonempty(componentId, label + ".componentIds[" + index + "]"),
      ),
    ),
  });
}

function snapshotSourceEmissionRoute(value: unknown, label: string): NativeSourceEmissionRouteV1 {
  const candidate = asData(value, label);
  const hasRole = Object.hasOwn(candidate, "role");
  const hasSpecifier = Object.hasOwn(candidate, "specifier");
  const hasTarget = Object.hasOwn(candidate, "target");
  const row = fields(
    candidate,
    [
      "filename",
      ...(hasRole ? ["role"] : []),
      "alias",
      "exportName",
      "distance",
      ...(hasSpecifier ? ["specifier"] : []),
      ...(hasTarget ? ["target"] : []),
    ],
    label,
  );
  const distance = row.distance;

  if (hasRole && row.role !== "worker-request" && row.role !== "static-provider-input")
    throw new TypeError(label + ".role is invalid");

  if (typeof distance !== "number" || !Number.isSafeInteger(distance) || distance < 0)
    throw new TypeError(label + ".distance must be a nonnegative safe integer");

  return Object.freeze({
    filename: sourceEmissionSourceIdentityPath(row.filename, label + ".filename"),
    ...(hasRole ? { role: row.role as NativeSourceEmissionRouteV1["role"] } : {}),
    alias: nonempty(row.alias, label + ".alias"),
    exportName: nonempty(row.exportName, label + ".exportName"),
    distance,
    ...(hasSpecifier ? { specifier: text(row.specifier, label + ".specifier") } : {}),
    ...(hasTarget
      ? { target: sourceEmissionSourceIdentityPath(row.target, label + ".target") }
      : {}),
  });
}

function isBunRuntimeImport(request: NativeSourceEmissionRequestV1): boolean {
  return (
    request.importer === "runtime" &&
    request.namespace === "file" &&
    request.kind === "import-statement" &&
    request.specifier === "node:module" &&
    request.resolveDir === "." &&
    request.selection === null &&
    request.returned === null
  );
}

function nodeModuleSpecifier(value: unknown): boolean {
  return value === "node:module" || value === "module";
}

function runtimeFunction(node: Data): boolean {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  );
}

function requestsNodeModule(value: unknown): boolean {
  const node = guardExpression(value);

  if (node.type !== "TemplateLiteral") return nodeModuleSpecifier(node.value);

  const quasis = guardItems(node.quasis);

  return (
    guardItems(node.expressions).length === 0 &&
    quasis.length === 1 &&
    nodeModuleSpecifier(guardNode(guardNode(quasis[0]).value).cooked)
  );
}

// A nested var shadows the import throughout its function, but never in the
// enclosing function or in the parameter initializers of the same function.
function runtimeVar(value: unknown, name: string): boolean {
  if (!value || typeof value !== "object") return false;

  if (Array.isArray(value)) return value.some((child) => runtimeVar(child, name));

  const node = guardNode(value);

  if (runtimeFunction(node) || node.type === "StaticBlock") return false;

  if (node.type === "VariableDeclaration" && node.kind === "var")
    return guardBindingNames([node]).includes(name);

  return Object.values(node).some((child) => runtimeVar(child, name));
}

function usesBunRuntimeBinding(
  program: readonly Data[],
  name: "createRequire" | "require",
): boolean {
  const names = new Set([name]);
  const binds = (pattern: unknown) => requestImportGuardBindingHas(pattern, names);
  const visit = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;

    if (Array.isArray(value)) return value.some(visit);

    const node = guardNode(value);

    if (node.type === "Identifier") return name === "createRequire" && node.name === name;

    if (node.type === "CallExpression") {
      const callee = guardExpression(node.callee);

      if (callee.type === "Identifier") {
        if (name === "createRequire" && !node.optional && callee.name === "eval") return true;

        if (
          name === "require" &&
          callee.name === name &&
          requestsNodeModule(guardItems(node.arguments)[0])
        )
          return true;
      }
    }

    if (runtimeFunction(node)) {
      if (guardName(node.id) === name || guardItems(node.params).some(binds)) return false;

      return visit(node.params) || (!runtimeVar(node.body, name) && visit(node.body));
    }

    if (
      (node.type === "BlockStatement" || node.type === "StaticBlock") &&
      guardBindingNames(guardItems(node.body).map(guardNode)).includes(name)
    )
      return false;

    if (
      (node.type === "ClassExpression" || node.type === "ClassDeclaration") &&
      guardName(node.id) === name
    )
      return visit(node.decorators);

    if (node.type === "CatchClause" && binds(node.param)) return false;

    if (
      node.type === "ForStatement" ||
      node.type === "ForInStatement" ||
      node.type === "ForOfStatement"
    ) {
      const declaration = guardNode(node.init ?? node.left);

      if (
        declaration.type === "VariableDeclaration" &&
        guardBindingNames([declaration]).includes(name)
      )
        return false;
    }

    return Object.entries(node).some(([field, child]) => {
      if (
        !node.computed &&
        ((node.type === "MemberExpression" && field === "property") ||
          (field === "key" &&
            (node.type === "Property" ||
              node.type === "PropertyDefinition" ||
              node.type === "MethodDefinition")))
      )
        return false;

      if (
        (node.type === "ExportSpecifier" && field === "exported") ||
        (node.type === "ImportSpecifier" && field === "imported") ||
        field === "label"
      )
        return false;

      return visit(child);
    });
  };

  if (guardBindingNames(program).includes(name)) return name === "createRequire";

  return visit(program);
}

interface VerifiedRuntimeChunk {
  readonly contributors: readonly string[];
  readonly artifact: VerifiedBunRuntimeImport;
}

function bunRuntimeChunk(
  phase: NativeSourceEmissionPhaseV1,
  root: string,
  request: NativeSourceEmissionRequestV1 | undefined,
): VerifiedRuntimeChunk | undefined {
  let chunk: VerifiedRuntimeChunk | undefined;
  const statement = 'import { createRequire } from "node:module";';
  const metadata = asData(phase.metafile.outputs, "Node output inventory");

  for (const output of phase.outputs) {
    if (!/\.[cm]?js$/iu.test(output.path)) continue;

    const source = decodeUtf8(sourceEmissionDecodeBase64(output.bytes, output.path), output.path);
    const program = guardProgram(output.path, source);
    const first = program[0];
    const hasPrelude =
      first?.type === "ImportDeclaration" &&
      first.start === 0 &&
      source.slice(0, Number(first.end)) === statement;

    if (hasPrelude) {
      if (!request || chunk) throw new TypeError("Missing or repeated Bun runtime import evidence");

      const rows = Object.entries(metadata).filter(
        ([path]) => sourceEmissionOutputPath(root, path) === output.path,
      );
      const row = asData(rows[0]?.[1], "Bun runtime chunk");

      const owners = asData(row.inputs, "Bun runtime chunk inputs");
      const contributors: string[] = [];

      if (rows.length !== 1 || row.entryPoint !== undefined)
        throw new TypeError("The Bun runtime import has no unique contributing chunk");

      const inputs = asData(phase.metafile.inputs, "Node emission inputs");

      for (const [input, detail] of Object.entries(owners)) {
        const bytes = asData(detail, "Bun runtime contribution").bytesInOutput;

        if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0)
          throw new TypeError("Invalid Bun runtime contribution size");

        if (bytes > 0) contributors.push(input);

        const key = filenameKey(
          root,
          sourceMetadataFilename(input, "native", "Bun runtime chunk input"),
        );

        if (
          !Object.hasOwn(inputs, input) ||
          !phase.loads.some(
            (load) =>
              input.startsWith(load.namespace + ":") && filenameKey(root, load.filename) === key,
          )
        )
          throw new TypeError("The Bun runtime chunk has an unowned contributor");
      }

      if (!contributors.length)
        throw new TypeError("The Bun runtime chunk has no positive contribution");

      chunk = {
        contributors: contributors.sort(),
        artifact: Object.freeze({ path: output.path, sha256: output.sha256 }),
      };
    }

    // The metafile omits the prelude. Only its own module can reference that
    // binding, but a second import in any output would compete with it.
    const remaining = hasPrelude ? program.slice(1) : program;
    const conflicts = guardNodes(
      remaining,
      (node) =>
        (node.type === "ImportDeclaration" ||
          node.type === "ExportAllDeclaration" ||
          node.type === "ExportNamedDeclaration" ||
          node.type === "ImportExpression") &&
        requestsNodeModule(node.source),
    );

    if (
      conflicts.length ||
      usesBunRuntimeBinding(remaining, "require") ||
      (hasPrelude && usesBunRuntimeBinding(remaining, "createRequire"))
    )
      throw new TypeError("The Node output contains an unproven Bun runtime import or use");
  }

  if (request && !chunk)
    throw new TypeError("The Bun runtime callback has no matching unused import");

  return chunk;
}

function checkedBunRuntimeImport(
  phase: NativeSourceEmissionPhaseV1,
  root: string,
): NativeSourceEmissionRequestV1 | undefined {
  const requests = phase.requests.filter(isBunRuntimeImport);
  const request = requests[0];

  if (!request) return undefined;

  const runtimeKey = filenameKey(root, request.importer);

  if (
    requests.length !== 1 ||
    phase.loads.some((load) => filenameKey(root, load.filename) === runtimeKey) ||
    phase.requests.some(
      (other) =>
        other !== request &&
        (nodeModuleSpecifier(other.specifier) ||
          (other.importer && filenameKey(root, other.importer) === runtimeKey)),
    )
  )
    throw new TypeError("A source owner competes with Bun's Node runtime callback");

  for (const entries of [phase.metafile.inputs, phase.metafile.outputs]) {
    for (const row of Object.values(asData(entries, "Node emission metadata"))) {
      const imports = array(asData(row, "Node emission row").imports, "Node emission imports");

      for (const item of imports) {
        const edge = asData(item, "Node metadata import");

        if (nodeModuleSpecifier(edge.path) || nodeModuleSpecifier(edge.original))
          throw new TypeError("A Node metadata edge competes with Bun's runtime import");
      }
    }
  }

  return request;
}

interface VerifiedBunRuntimePair {
  readonly censusImport?: NativeSourceEmissionRequestV1;
  readonly finalImport?: NativeSourceEmissionRequestV1;
  readonly bunRuntimeImport?: VerifiedBunRuntimeImport;
}

type BunRuntimePhases = Pick<
  NativeSourceEmissionV1,
  "invocation" | "originals" | "census" | "final"
>;

function verifyBunRuntimePair(
  emission: BunRuntimePhases,
  checkedSyntax?: ReadonlyMap<string, ReturnType<typeof sourceEmissionSyntax>>,
): VerifiedBunRuntimePair {
  const { root } = emission.invocation;
  const censusImport = checkedBunRuntimeImport(emission.census, root);
  const finalImport = checkedBunRuntimeImport(emission.final, root);

  if (censusImport || finalImport) {
    const runtime = filenameKey(root, "runtime");

    if (!censusImport || !finalImport)
      throw new TypeError("Unpaired or source-owned Bun runtime import");

    for (const original of emission.originals) {
      if (filenameKey(root, original.filename) === runtime)
        throw new TypeError("Unpaired or source-owned Bun runtime import");

      if (!["js", "jsx", "ts", "tsx"].includes(original.loader)) continue;

      const source = checkedSyntax
        ? checkedSyntax.get(filenameKey(root, original.filename))
        : sourceEmissionSyntax(original, true);

      if (
        !source ||
        [...source.statics, ...source.dynamics].some(nodeModuleSpecifier) ||
        source.competesWithRuntimeImport
      )
        throw new TypeError("Unpaired or source-owned Bun runtime import");
    }
  }

  // A missing pair cannot explain a prelude in either set of executable bytes.
  const before = bunRuntimeChunk(emission.census, root, censusImport);
  const after = bunRuntimeChunk(emission.final, root, finalImport);

  if (!before && !after) return {};

  if (!before || !after || !censusImport || !finalImport)
    throw new TypeError("Unpaired or source-owned Bun runtime import");

  assertSameData(
    before.contributors,
    after.contributors,
    "Bun runtime chunk contribution identities",
  );

  return { censusImport, finalImport, bunRuntimeImport: after.artifact };
}

/** Check the producer's actual Node/fetch phase records before publication. @internal */
export function assertNodeRuntimeEmission(emission: BunRuntimePhases): void {
  if (emission.invocation.runtime !== "node" || emission.invocation.target !== "node")
    throw new TypeError("Expected a Node source emission");

  verifyBunRuntimePair(emission);
}

function snapshotSourceEmissionRequest(
  value: unknown,
  label: string,
  invocation: NativeSourceEmissionInvocationV1,
): NativeSourceEmissionRequestV1 {
  const raw = asData(value, label);
  const synthetic = Object.hasOwn(raw, "resolveDir");
  const row = fields(
    raw,
    [
      "importer",
      "namespace",
      "kind",
      "specifier",
      ...(synthetic ? ["resolveDir"] : []),
      "selection",
      "returned",
    ],
    label,
  );
  const importer = text(row.importer, label + ".importer");
  const specifier = text(row.specifier, label + ".specifier");
  const selection = snapshotSourceEmissionSelection(row.selection, label + ".selection");
  const returned = snapshotSourceEmissionReturned(row.returned, label + ".returned");

  const request = Object.freeze({
    importer,
    namespace: text(row.namespace, label + ".namespace"),
    kind: text(row.kind, label + ".kind"),
    specifier,
    ...(synthetic ? { resolveDir: "." as const } : {}),
    selection,
    returned,
  });

  if (
    synthetic &&
    (row.resolveDir !== "." || invocation.runtime !== "node" || !isBunRuntimeImport(request))
  )
    throw new TypeError(label + " has an unexpected runtime callback directory");

  if (importer.length === 0) {
    const entrypoints = (invocation.entrypoints ?? [invocation.entrypoint]).map((item) =>
      filenameKey(invocation.root, item),
    );
    const selected = filenameKey(invocation.root, specifier);

    if (
      selection !== null ||
      (returned !== null &&
        (!entrypoints.includes(selected) ||
          filenameKey(invocation.root, returned.path) !== selected))
    )
      throw new TypeError(label + " has an empty importer outside the actual entry callback");
  } else {
    text(importer, label + ".importer");

    if (returned === null && !(invocation.runtime === "node" && isBunRuntimeImport(request)))
      throw new TypeError(label + ".returned is null with a nonempty importer");
  }

  return request;
}

function snapshotSourceEmissionSelection(
  value: unknown,
  label: string,
): NativeSourceEmissionSelectionV1 {
  if (value === null) return null;

  const selection = jsonObject(value, label);
  const kind = text(selection.kind, label + ".kind");

  if (kind !== "resolved" && kind !== "failure" && kind !== "external")
    throw new TypeError(label + ".kind is invalid");

  return selection as NativeSourceEmissionSelectionV1;
}

function snapshotSourceEmissionReturned(
  value: unknown,
  label: string,
): NativeSourceEmissionReturnedV1 | null {
  if (value === null) return null;

  const candidate = asData(value, label);
  const hasNamespace = Object.hasOwn(candidate, "namespace");
  const hasExternal = Object.hasOwn(candidate, "external");
  const row = fields(
    candidate,
    ["path", ...(hasNamespace ? ["namespace"] : []), ...(hasExternal ? ["external"] : [])],
    label,
  );
  const external = row.external;

  if (hasExternal && typeof external !== "boolean")
    throw new TypeError(label + ".external must be a boolean when present");

  return Object.freeze({
    path: text(row.path, label + ".path"),
    ...(hasNamespace ? { namespace: text(row.namespace, label + ".namespace") } : {}),
    ...(hasExternal ? { external: external as boolean } : {}),
  });
}

function snapshotSourceEmissionLoad(value: unknown, label: string): NativeSourceEmissionLoadV1 {
  const row = fields(
    value,
    ["filename", "namespace", "contents", "sha256", "loader", "resolveDir"],
    label,
  );

  const contents = text(row.contents, label + ".contents");
  const sha256 = bareDigest(row.sha256, label + ".sha256");

  if (digestBytes(new TextEncoder().encode(contents)) !== sha256)
    throw new TypeError(label + ".sha256 differs from the exact supplied input bytes");

  return Object.freeze({
    filename: sourceEmissionSourceIdentityPath(row.filename, label + ".filename"),
    namespace: text(row.namespace, label + ".namespace"),
    contents,
    sha256,
    loader: text(row.loader, label + ".loader"),
    resolveDir: text(row.resolveDir, label + ".resolveDir"),
  });
}

function snapshotSourceEmissionOutput(value: unknown, label: string): NativeSourceEmissionOutputV1 {
  const row = fields(value, ["path", "bytes", "sha256"], label);
  const path = outputArtifactPath(row.path, "native", label + ".path");
  const bytes = text(row.bytes, label + ".bytes");
  const sha256 = bareDigest(row.sha256, label + ".sha256");
  const decoded = sourceEmissionDecodeBase64(bytes, label + ".bytes");

  if (digestBytes(decoded) !== sha256)
    throw new TypeError(label + ".sha256 does not match its decoded output bytes");

  return Object.freeze({ path, bytes, sha256 });
}

function snapshotPerOwnerSelection(value: unknown): NativePerOwnerSelectionV1 {
  const label = "native source emission.selection";
  const candidate = asData(value, label);
  const hasRouteData = Object.hasOwn(candidate, "routeData");
  const row = fields(
    candidate,
    ["version", "buildIdentity", "logicalEntry", ...(hasRouteData ? ["routeData"] : []), "factory"],
    label,
  );
  const snapshotEntry = (value: unknown, where: string) => {
    const entry = fields(value, ["path", "exportName"], where);

    if (entry.exportName !== "default") throw new TypeError(where + ".exportName must be default");

    return Object.freeze({
      path: capturePath(entry.path, where + ".path"),
      exportName: "default" as const,
    });
  };
  const logicalEntry = snapshotEntry(row.logicalEntry, label + ".logicalEntry");
  let routeData: NativePerOwnerSelectionV1["routeData"];

  if (hasRouteData) {
    const route = fields(row.routeData, ["renderIdentity", "serverEntry"], label + ".routeData");

    routeData = Object.freeze({
      renderIdentity: nonempty(route.renderIdentity, label + ".routeData.renderIdentity"),
      serverEntry: snapshotEntry(route.serverEntry, label + ".routeData.serverEntry"),
    });
  }

  const factory = fields(
    row.factory,
    ["sourceFilename", "sourceSha256", "artifactPath", "exportName"],
    label + ".factory",
  );

  if (row.version !== 1 || factory.exportName !== "__hesperia_create_per_owner_entry_input_v1")
    throw new TypeError(label + " has an invalid version or factory export");

  return Object.freeze({
    version: 1,
    buildIdentity: nonempty(row.buildIdentity, label + ".buildIdentity"),
    logicalEntry,
    ...(routeData ? { routeData } : {}),
    factory: Object.freeze({
      sourceFilename: nonempty(factory.sourceFilename, label + ".factory.sourceFilename"),
      sourceSha256: bareDigest(factory.sourceSha256, label + ".factory.sourceSha256"),
      artifactPath: capturePath(factory.artifactPath, label + ".factory.artifactPath"),
      exportName: "__hesperia_create_per_owner_entry_input_v1" as const,
    }),
  });
}

function snapshotStaticProviderSelection(value: unknown): NativeStaticProviderSelectionV1 {
  const label = "native source emission.staticProvider";
  const row = fields(
    value,
    ["version", "buildIdentity", "renderIdentity", "factory", "plans"],
    label,
  );
  const factory = fields(
    row.factory,
    ["sourceFilename", "sourceSha256", "artifactPath", "exportName"],
    label + ".factory",
  );
  const plans = fields(
    row.plans,
    ["sourceFilename", "sourceSha256", "exportName"],
    label + ".plans",
  );

  if (
    factory.exportName !== "__hesperia_create_static_provider_entry_input_v1" ||
    plans.exportName !== "staticProviderPlans"
  )
    throw new TypeError(label + " has invalid STATIC exports");

  const source = (item: Data, where: string) => {
    return Object.freeze({
      sourceFilename: nonempty(item.sourceFilename, where + ".sourceFilename"),
      sourceSha256: bareDigest(item.sourceSha256, where + ".sourceSha256"),
    });
  };

  if (row.version !== 1) throw new TypeError(label + ".version is invalid");
  return Object.freeze({
    version: 1,
    buildIdentity: nonempty(row.buildIdentity, label + ".buildIdentity"),
    renderIdentity: nonempty(row.renderIdentity, label + ".renderIdentity"),
    factory: Object.freeze({
      ...source(factory, label + ".factory"),
      artifactPath: capturePath(factory.artifactPath, label + ".factory.artifactPath"),
      exportName: "__hesperia_create_static_provider_entry_input_v1" as const,
    }),
    plans: Object.freeze({
      ...source(plans, label + ".plans"),
      exportName: "staticProviderPlans" as const,
    }),
  });
}

function snapshotStaticProviderRoleEvidence(value: unknown): NativeStaticProviderRoleEvidenceV1 {
  const label = "native source emission.staticProviderRole";
  const row = fields(
    value,
    [
      "pair",
      "nativeResolution",
      "nativeResolutionInvocation",
      "nativeImportEdges",
      "capturedSourceImports",
      "staticDimensions",
      "staticInputDeclarations",
      "staticPageInputs",
      "requestStaticDimensions",
      "requestStaticInputDeclarations",
      "requestStaticPageInputs",
      "checkedTargets",
      "bootstrap",
      "checkedSources",
      "compilerModules",
    ],
    label,
  );

  return Object.freeze({
    pair: jsonObject(row.pair, label + ".pair"),
    nativeResolution: jsonObject(row.nativeResolution, label + ".nativeResolution"),
    nativeResolutionInvocation: jsonObject(
      row.nativeResolutionInvocation,
      label + ".nativeResolutionInvocation",
    ),
    nativeImportEdges: Object.freeze(
      array(row.nativeImportEdges, label + ".nativeImportEdges").map((item, index) =>
        jsonObject(item, label + ".nativeImportEdges[" + index + "]"),
      ),
    ),
    capturedSourceImports: Object.freeze(
      array(row.capturedSourceImports, label + ".capturedSourceImports").map((item, index) =>
        jsonObject(item, label + ".capturedSourceImports[" + index + "]"),
      ),
    ),
    staticDimensions: snapshotNativeRoleRows(row.staticDimensions, label + ".staticDimensions"),
    staticInputDeclarations: snapshotNativeRoleRows(
      row.staticInputDeclarations,
      label + ".staticInputDeclarations",
    ),
    staticPageInputs: Object.freeze(
      array(row.staticPageInputs, label + ".staticPageInputs").map((item, index) =>
        jsonObject(item, label + ".staticPageInputs[" + index + "]"),
      ),
    ),
    requestStaticDimensions: snapshotNativeRoleRows(
      row.requestStaticDimensions,
      label + ".requestStaticDimensions",
    ),
    requestStaticInputDeclarations: snapshotNativeRoleRows(
      row.requestStaticInputDeclarations,
      label + ".requestStaticInputDeclarations",
    ),
    requestStaticPageInputs: Object.freeze(
      array(row.requestStaticPageInputs, label + ".requestStaticPageInputs").map((item, index) =>
        jsonObject(item, label + ".requestStaticPageInputs[" + index + "]"),
      ),
    ),
    checkedTargets: jsonObject(row.checkedTargets, label + ".checkedTargets"),
    bootstrap: jsonObject(row.bootstrap, label + ".bootstrap"),
    checkedSources: Object.freeze(
      array(row.checkedSources, label + ".checkedSources").map((item, index) => {
        const source = fields(
          item,
          ["filename", "source", "digest"],
          label + ".checkedSources[" + index + "]",
        );
        const textValue = text(source.source, label + ".checkedSources.source");
        const digest = sourceEmissionPrefixedDigest(
          source.digest,
          label + ".checkedSources.digest",
        );

        if (digest !== prefixedDigest(textValue))
          throw new TypeError(label + ".checkedSources digest does not match its source");

        return Object.freeze({
          filename: sourceEmissionSourceIdentityPath(
            source.filename,
            label + ".checkedSources.filename",
          ),
          source: textValue,
          digest,
        });
      }),
    ),
    compilerModules: Object.freeze(
      array(row.compilerModules, label + ".compilerModules").map((item, index) => {
        const module = fields(
          item,
          ["filename", "code", "sourceDigest"],
          label + ".compilerModules[" + index + "]",
        );

        return Object.freeze({
          filename: sourceEmissionSourceIdentityPath(
            module.filename,
            label + ".compilerModules.filename",
          ),
          code: text(module.code, label + ".compilerModules.code"),
          sourceDigest: sourceEmissionPrefixedDigest(
            module.sourceDigest,
            label + ".compilerModules.sourceDigest",
          ),
        });
      }),
    ),
  });
}

function snapshotNativeRoleRows(
  value: unknown,
  label: string,
): readonly { readonly routeId: string; readonly value: Data }[] {
  const rows = array(value, label).map((item, index) => {
    const row = fields(item, ["routeId", "value"], label + "[" + index + "]");

    return Object.freeze({
      routeId: nonempty(row.routeId, label + ".routeId"),
      value: jsonObject(row.value, label + ".value"),
    });
  });
  const names = new Set(rows.map((row) => row.routeId));

  if (names.size !== rows.length) throw new TypeError(label + " repeats a route ID");
  return Object.freeze(rows);
}

function snapshotJointPhase(
  value: unknown,
  label: string,
  staticProvider: boolean,
): NativeJointPhaseV1 {
  const outputField = staticProvider ? "workerOutputs" : "singletonOutputs";
  const row = fields(value, ["roles", outputField, "perOwnerOutputs", "sharedOutputs"], label);
  const roles = array(row.roles, label + ".roles").map((item, index) => {
    const role = fields(
      item,
      ["role", "source", "artifact", "exportName", "output", "outputSha256"],
      label + ".roles[" + index + "]",
    );
    const expectedRole = staticProvider
      ? index === 0
        ? "worker-request"
        : "static-provider-input"
      : index === 0
        ? "singleton"
        : "per-owner-input";

    if (role.role !== expectedRole) throw new TypeError(label + " has invalid role order");

    return Object.freeze({
      role: role.role as NativeJointRoleV1["role"],
      source: nonempty(role.source, label + ".role.source"),
      artifact: capturePath(role.artifact, label + ".role.artifact"),
      exportName: nonempty(role.exportName, label + ".role.exportName"),
      output: capturePath(role.output, label + ".role.output"),
      outputSha256: bareDigest(role.outputSha256, label + ".role.outputSha256"),
    });
  });

  if (roles.length !== 2) throw new TypeError(label + " requires two roles");

  const paths = (value: unknown, where: string) =>
    Object.freeze(stringArray(value, where).map((path) => capturePath(path, where)));

  return Object.freeze({
    roles: Object.freeze([roles[0]!, roles[1]!] as const),
    ...(staticProvider
      ? { workerOutputs: paths(row.workerOutputs, label + ".workerOutputs") }
      : { singletonOutputs: paths(row.singletonOutputs, label + ".singletonOutputs") }),
    perOwnerOutputs: paths(row.perOwnerOutputs, label + ".perOwnerOutputs"),
    sharedOutputs: paths(row.sharedOutputs, label + ".sharedOutputs"),
  });
}

function snapshotSourceEmissionPhase(
  value: unknown,
  label: string,
  invocation: NativeSourceEmissionInvocationV1,
  staticProvider: boolean,
): NativeSourceEmissionPhaseV1 {
  const paired = invocation.entrypoints !== undefined;
  const row = fields(
    value,
    ["requests", "loads", "metafile", "outputs", ...(paired ? ["joint"] : [])],
    label,
  );

  return Object.freeze({
    requests: Object.freeze(
      array(row.requests, label + ".requests").map((item, index) =>
        snapshotSourceEmissionRequest(item, label + ".requests[" + index + "]", invocation),
      ),
    ),
    loads: Object.freeze(
      array(row.loads, label + ".loads").map((item, index) =>
        snapshotSourceEmissionLoad(item, label + ".loads[" + index + "]"),
      ),
    ),
    metafile: jsonObject(row.metafile, label + ".metafile"),
    outputs: Object.freeze(
      array(row.outputs, label + ".outputs").map((item, index) =>
        snapshotSourceEmissionOutput(item, label + ".outputs[" + index + "]"),
      ),
    ),
    ...(paired ? { joint: snapshotJointPhase(row.joint, label + ".joint", staticProvider) } : {}),
  });
}

/**
 * Validate a source identity without treating it as an output artifact path.
 * Accept slash-normalized relative, POSIX absolute, Windows drive-absolute, and UNC paths.
 */
function sourceEmissionSourceIdentityPath(value: unknown, label: string): string {
  if (typeof value !== "string" || !value || value.includes("\\") || value.includes("\0"))
    throw new TypeError(label + " must be a slash-normalized source identity");

  if (value === "/" || /^[A-Za-z]:\/$/u.test(value)) return value;

  let segments: string[];

  if (/^[A-Za-z]:\//u.test(value)) {
    segments = value.slice(3).split("/");
  } else if (value.startsWith("//")) {
    segments = value.slice(2).split("/");

    if (segments.length < 2) throw new TypeError(label + " must be a complete UNC source identity");
  } else if (value.startsWith("/")) {
    segments = value.slice(1).split("/");
  } else {
    if (/^[A-Za-z]:/u.test(value))
      throw new TypeError(label + " must not use a drive-relative source identity");

    segments = value.split("/");
  }

  if (segments.some((segment) => !segment || segment === "." || segment === ".."))
    throw new TypeError(label + " must not contain empty, dot, or traversal segments");

  return value;
}

function sourceEmissionPrefixedDigest(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^sha256-[0-9a-f]{64}$/u.test(value))
    throw new TypeError(label + " must be a prefixed SHA-256 digest");

  return value;
}

function sourceEmissionDecodeBase64(value: string, label: string): Uint8Array {
  const bytes = Buffer.from(value, "base64");

  if (bytes.toString("base64") !== value)
    throw new TypeError(label + " must be canonical padded base64");

  return bytes;
}

function sourceEmissionLoader(filename: string): string {
  const extension = posix.extname(filename.replaceAll("\\", "/")).toLowerCase();

  if (extension === ".tsx") return "tsx";
  if ([".ts", ".mts", ".cts"].includes(extension)) return "ts";
  if (extension === ".jsx") return "jsx";
  if (extension === ".json") return "json";
  return [".js", ".mjs", ".cjs"].includes(extension) ? "js" : "file";
}

function sourceEmissionOutputPath(root: string, path: string): string {
  const windows = /^[A-Za-z]:[\\/]/u.test(root) || root.startsWith("//") || root.startsWith("\\\\");
  const directory = posix.normalize(
    root.replaceAll("\\", "/").replace(/\/+$/u, "") + "/.hesperia/generated/native-server",
  );
  const normalized = path.replaceAll("\\", "/");
  const absolute = posix.normalize(
    normalized.startsWith("/") || /^[A-Za-z]:\//u.test(normalized)
      ? normalized
      : directory + "/" + normalized,
  );
  const prefix = directory + "/";

  if (
    (windows ? absolute.toLowerCase() : absolute).startsWith(
      windows ? prefix.toLowerCase() : prefix,
    )
  )
    return relativeArtifactPath(absolute.slice(prefix.length), "native source-emission output");

  throw new TypeError("Native source-emission output escaped its actual output directory");
}

function sourceEmissionSyntax(original: NativeSourceEmissionOriginalV1, checkRuntime = false) {
  const parsed = parseSync(original.filename, original.code, {
    lang: original.loader === "tsx" ? "tsx" : original.loader === "ts" ? "ts" : "jsx",
    astType: original.loader === "tsx" || original.loader === "ts" ? "ts" : "js",
    sourceType: "module",
    range: true,
  });

  if (parsed.errors.length)
    throw new TypeError("Native source-emission original has invalid module syntax");

  const statics = new Set<string>(),
    dynamics = new Set<string>(),
    exports = new Set<string>();
  let nonliteralDynamic = false;
  let competesWithRuntimeImport =
    checkRuntime &&
    usesBunRuntimeBinding(parsed.program.body as unknown as readonly Data[], "require");
  const names = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;

    if (node.type === "Identifier" && typeof node.name === "string") exports.add(node.name);
    else if (node.type === "ObjectPattern" && Array.isArray(node.properties))
      for (const raw of node.properties) {
        const property = raw as Record<string, unknown>;

        names(property.type === "RestElement" ? property.argument : property.value);
      }
    else if (node.type === "ArrayPattern" && Array.isArray(node.elements))
      for (const element of node.elements) names(element);
    else if (node.type === "AssignmentPattern") names(node.left);
    else if (node.type === "RestElement") names(node.argument);
  };
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }

    const node = value as Record<string, unknown>;
    const source = node.source as { value?: unknown } | undefined;

    if (node.type === "ImportDeclaration") {
      const specifiers = Array.isArray(node.specifiers)
        ? (node.specifiers as Record<string, unknown>[])
        : [];
      const typeOnly =
        node.importKind === "type" ||
        (specifiers.length > 0 && specifiers.every((item) => item.importKind === "type"));

      if (!typeOnly && typeof source?.value === "string") statics.add(source.value);
    } else if (
      (node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
      node.exportKind !== "type"
    ) {
      if (typeof source?.value === "string") statics.add(source.value);
    } else if (node.type === "ImportExpression") {
      if (checkRuntime && requestsNodeModule(node.source)) competesWithRuntimeImport = true;

      if (typeof source?.value === "string") dynamics.add(source.value);
      else nonliteralDynamic = true;
    }

    for (const child of Object.values(node)) visit(child);
  };

  visit(parsed.program.body);

  for (const value of parsed.program.body) {
    const node = value as unknown as Record<string, unknown>;

    if (node.type === "ExportDefaultDeclaration") exports.add("default");
    if (node.type !== "ExportNamedDeclaration" && node.type !== "ExportAllDeclaration") continue;
    const exported = node.exported as { name?: unknown; value?: unknown } | undefined;

    if (exported && typeof (exported.name ?? exported.value) === "string")
      exports.add(String(exported.name ?? exported.value));

    if (Array.isArray(node.specifiers))
      for (const raw of node.specifiers) {
        const specifier = raw as { exported?: { name?: unknown; value?: unknown } };
        const name = specifier.exported?.name ?? specifier.exported?.value;

        if (typeof name === "string") exports.add(name);
      }

    const declaration = node.declaration as Record<string, unknown> | undefined;

    if (declaration?.type === "VariableDeclaration" && Array.isArray(declaration.declarations))
      for (const raw of declaration.declarations) names((raw as { id?: unknown }).id);
    else if (declaration) names(declaration.id);
  }

  return { statics, dynamics, nonliteralDynamic, exports, competesWithRuntimeImport };
}

function sourceEmissionSuffix(routes: readonly NativeSourceEmissionRouteV1[]): string {
  return routes.length
    ? "\n" +
        routes
          .map((route) =>
            route.distance === 0
              ? "export { " + route.exportName + " as " + route.alias + " };"
              : "export { " + route.alias + " } from " + JSON.stringify(route.specifier) + ";",
          )
          .join("\n") +
        "\n"
    : "";
}

function validateJointNativePhase(
  phase: NativeSourceEmissionPhaseV1,
  invocation: NativeSourceEmissionInvocationV1,
  selection: NativePerOwnerSelectionV1 | NativeStaticProviderSelectionV1,
  generatedMap: readonly GeneratedNativeArtifactV1[],
  stagedFiles: readonly NativeStagedFileV1[],
  staticProvider: boolean,
): void {
  const joint = phase.joint;
  const entrypoints = invocation.entrypoints;

  if (!joint || !entrypoints || generatedMap.length !== 4)
    throw new TypeError("Paired emission lost its phase roles");

  const root = invocation.root;
  const rawOutputs = asData(phase.metafile.outputs, "joint native outputs");
  const metadata = new Map<string, Data>();

  for (const [name, value] of Object.entries(rawOutputs)) {
    const path = sourceEmissionOutputPath(root, name);

    if (metadata.has(path)) throw new TypeError("Joint output path is not unique");

    metadata.set(path, asData(value, "joint native output"));
  }

  const outputBytes = new Map(phase.outputs.map((item) => [item.path, item]));

  if (
    outputBytes.size !== phase.outputs.length ||
    outputBytes.size !== metadata.size ||
    [...metadata.keys()].some((path) => !outputBytes.has(path))
  )
    throw new TypeError("Joint output metadata and bytes differ");

  const staged = new Set(stagedFiles.map((item) => item.artifactPath));
  const requestGeneratedNamespace = staticProvider
    ? "hesperia-native-request-generated"
    : "hesperia-native-generated";
  const staticGeneratedNamespace = "hesperia-native-static-generated";

  if ([...metadata.keys()].some((path) => staged.has(path)))
    throw new TypeError("Joint outputs collide with staged modules");

  for (let index = 0; index < joint.roles.length; index++) {
    const role = joint.roles[index]!;
    const expectedSource = entrypoints[index]!;
    const expectedArtifact =
      index === 0 ? generatedMap[0]!.artifactPath : selection.factory.artifactPath;
    const expectedExport = index === 0 ? "default" : selection.factory.exportName;
    const expectedNamespace =
      staticProvider && index === 1 ? staticGeneratedNamespace : requestGeneratedNamespace;
    const expectedRole = staticProvider
      ? index === 0
        ? "worker-request"
        : "static-provider-input"
      : index === 0
        ? "singleton"
        : "per-owner-input";
    const rootKey = filenameKey(root, expectedSource);
    const callbacks = phase.requests.filter(
      (request) => !request.importer && filenameKey(root, request.specifier) === rootKey,
    );
    const loads = phase.loads.filter(
      (load) =>
        filenameKey(root, load.filename) === rootKey && load.namespace === expectedNamespace,
    );
    const actualOutputs = [...metadata.entries()].filter(
      ([, row]) =>
        typeof row.entryPoint === "string" &&
        filenameKey(root, sourceMetadataFilename(row.entryPoint, "native", "joint entry")) ===
          rootKey,
    );
    const row = actualOutputs[0]?.[1];
    const emitted = outputBytes.get(role.output);

    if (
      role.role !== expectedRole ||
      filenameKey(root, role.source) !== rootKey ||
      role.artifact !== expectedArtifact ||
      role.exportName !== expectedExport ||
      role.output !== expectedArtifact ||
      callbacks.length !== 1 ||
      (callbacks[0]!.kind !== "entry-point" && callbacks[0]!.kind !== "entry-point-build") ||
      callbacks[0]!.selection !== null ||
      !callbacks[0]!.returned ||
      callbacks[0]!.returned!.namespace !== expectedNamespace ||
      filenameKey(root, callbacks[0]!.returned!.path) !== rootKey ||
      loads.length === 0 ||
      actualOutputs.length !== 1 ||
      actualOutputs[0]![0] !== role.output ||
      !row ||
      !stringArray(row.exports, "joint output exports").includes(expectedExport) ||
      !emitted ||
      emitted.sha256 !== role.outputSha256
    )
      throw new TypeError("Joint role differs from its actual callback, export or bytes");
  }

  if (joint.roles[0].output === joint.roles[1].output)
    throw new TypeError("Joint roles share an entry output");

  const outputPath = (value: string): string | undefined => {
    try {
      return sourceEmissionOutputPath(root, value);
    } catch {
      return undefined;
    }
  };
  const reach = (entry: string, prohibitBridge: boolean): Set<string> => {
    const pending = [entry];
    const seen = new Set<string>();
    const bridge = stagedFiles.find((item) => item.kind === "native-owner-bridge")?.artifactPath;

    while (pending.length) {
      const path = pending.pop()!;

      if (seen.has(path)) continue;

      const row = metadata.get(path);

      if (!row) throw new TypeError("A joint entry reaches an unknown output");

      seen.add(path);
      const edges = array(row.imports, "joint output imports").map((value) => {
        const edge = asData(value, "joint output edge");

        return {
          path: nonempty(edge.path, "joint output edge.path"),
          external: edge.external,
          css: false,
        };
      });

      if (row.cssBundle !== undefined)
        edges.push({
          path: nonempty(row.cssBundle, "joint css bundle"),
          external: false,
          css: true,
        });

      for (const edge of edges) {
        const candidates = [
          ...new Set(
            [outputPath(edge.path), outputPath(posix.join(posix.dirname(path), edge.path))].filter(
              (item): item is string => item !== undefined,
            ),
          ),
        ];
        const matches = candidates.filter((item) => metadata.has(item));

        if (
          (edge.css && matches.length !== 1) ||
          matches.length > 1 ||
          (matches.length === 1 && edge.external === true)
        )
          throw new TypeError("Joint output edge is ambiguous or externally marked");

        if (matches.length === 1) {
          pending.push(matches[0]!);
          continue;
        }

        if (prohibitBridge && bridge && candidates.includes(bridge))
          throw new TypeError("Per-owner input reaches the singleton owner bridge");

        if (
          !invocation.external.includes(edge.path) &&
          !candidates.some((item) => staged.has(item))
        )
          throw new TypeError("Joint output edge lacks an actual output or selected external");
      }
    }

    return seen;
  };
  const singleton = reach(joint.roles[0].output, false);
  const perOwner = reach(joint.roles[1].output, true);

  if (
    perOwner.has(joint.roles[0].output) ||
    [...metadata.keys()].some((path) => !singleton.has(path) && !perOwner.has(path))
  )
    throw new TypeError("Joint output closure is incomplete or reaches the singleton entry");

  assertSameData(
    staticProvider ? joint.workerOutputs : joint.singletonOutputs,
    [...singleton].sort(),
    staticProvider
      ? "actual Worker request output reachability"
      : "actual singleton output reachability",
  );
  assertSameData(
    joint.perOwnerOutputs,
    [...perOwner].sort(),
    "actual per-owner output reachability",
  );
  assertSameData(
    joint.sharedOutputs,
    [...singleton].filter((path) => perOwner.has(path)).sort(),
    "actual shared output reachability",
  );
}

function isStaticProviderNamespace(namespace: string): boolean {
  return namespace.startsWith("hesperia-native-static-");
}

interface NativeJointIdentity {
  readonly original: NativeSourceEmissionOriginalV1;
  readonly role: "worker-request" | "static-provider-input";
}

function nativeJointIdentityIndex(
  emission: NativeSourceEmissionSnapshotV1,
  root: string,
): ReadonlyMap<string, NativeJointIdentity> {
  if (!emission.staticProvider || !emission.invocation.entrypoints)
    throw new TypeError("Joint source identity needs the selected STATIC factory");

  const staticRoot = filenameKey(root, emission.invocation.entrypoints[1]);
  const result = new Map<string, NativeJointIdentity>();

  for (const original of emission.originals) {
    const role = isStaticProviderNamespace(original.namespace)
      ? "static-provider-input"
      : "worker-request";

    if (
      ![
        "hesperia-native-request-generated",
        "hesperia-native-request-compiled",
        "hesperia-native-request-captured",
        "hesperia-native-static-generated",
        "hesperia-native-static-compiled",
        "hesperia-native-static-captured",
      ].includes(original.namespace)
    )
      throw new TypeError("A joint source has an unknown role namespace");

    const source = filenameKey(root, original.filename);
    const moduleId =
      role === "static-provider-input" && source !== staticRoot
        ? filenameKey(
            root,
            ".hesperia/generated/native-static-role/" +
              createHash("sha256").update(source).digest("hex") +
              ".js",
          )
        : source;

    if (result.has(moduleId))
      throw new TypeError("A joint source module ID repeats or has ambiguous ownership");

    result.set(moduleId, Object.freeze({ original, role }));
  }

  return result;
}

function nativeSourceEmissionRequestOwners(
  root: string,
  phase: NativeSourceEmissionPhaseV1,
  originalContents: boolean,
  originalForId: (moduleId: string) => NativeSourceEmissionOriginalV1 | undefined,
): (request: NativeSourceEmissionRequestV1) => NativeSourceEmissionOriginalV1 {
  const loadsByKey = new Map<string, NativeSourceEmissionLoadV1[]>();
  const validated = new Map<string, NativeSourceEmissionOriginalV1>();

  for (const load of phase.loads) {
    const key = filenameKey(root, load.filename);
    const matches = loadsByKey.get(key) ?? [];

    matches.push(load);
    loadsByKey.set(key, matches);
  }

  return (request) => {
    const key = filenameKey(root, request.importer);
    let original = validated.get(key);

    if (!original) {
      original = originalForId(request.importer);
      const loads = loadsByKey.get(key) ?? [];
      const load = loads[0];

      if (
        !original ||
        loads.length !== 1 ||
        !load ||
        load.namespace !== original.namespace ||
        load.loader !== original.loader ||
        load.resolveDir !== original.resolveDir ||
        (originalContents && load.contents !== original.code)
      )
        throw new TypeError("Native source-emission request has no unique original load owner");

      validated.set(key, original);
    }

    if (request.namespace !== "file" && request.namespace !== original.namespace)
      throw new TypeError("Native source-emission request has no unique original load owner");

    return original;
  };
}

function workerRequestSourceEmission(
  emission: NativeSourceEmissionSnapshotV1,
  root: string,
): NativeSourceEmissionSnapshotV1 {
  const entryKey = filenameKey(root, emission.invocation.entrypoint);
  const identities = nativeJointIdentityIndex(emission, root);
  const phase = (value: NativeSourceEmissionPhaseV1): NativeSourceEmissionPhaseV1 =>
    Object.freeze({
      requests: Object.freeze(
        value.requests.filter((request) =>
          request.importer
            ? (() => {
                const owner = identities.get(filenameKey(root, request.importer));

                if (!owner) throw new TypeError("A joint request has an unknown module ID");
                return owner.role === "worker-request";
              })()
            : filenameKey(root, request.specifier) === entryKey,
        ),
      ),
      loads: Object.freeze(
        value.loads.filter((load) => !isStaticProviderNamespace(load.namespace)),
      ),
      metafile: value.metafile,
      outputs: value.outputs,
    });
  const { entrypoints: _entrypoints, ...invocation } = emission.invocation;

  return Object.freeze({
    version: emission.version,
    invocation: Object.freeze(invocation),
    originals: Object.freeze(
      emission.originals.filter((original) => !isStaticProviderNamespace(original.namespace)),
    ),
    origins: Object.freeze(
      emission.origins.filter((origin) => origin.role !== "static-provider-input"),
    ),
    routes: Object.freeze(
      emission.routes.filter((route) => route.role !== "static-provider-input"),
    ),
    census: phase(emission.census),
    final: phase(emission.final),
  });
}

function validateNativeStaticProviderRole(
  emission: NativeSourceEmissionSnapshotV1,
  target: NativeFinalServerClosureV2 | DevelopmentNativeClosureTargetsV2["server"],
  staticTargets: NativeClosureTargetsV2,
  staticTargetEvidence: Data,
  nativeFiles: ReadonlyMap<string, Uint8Array>,
  outputGraph: unknown,
  generatedMap: readonly GeneratedNativeArtifactV1[],
  stagedFiles: readonly NativeStagedFileV1[],
): VerifiedNativeStaticProviderRoleV1 {
  const selection = emission.staticProvider;
  const roleEvidence = emission.staticProviderRole;
  const root = target.projectRoot.constructorPath;
  const entrypoints = emission.invocation.entrypoints;

  if (!selection || !roleEvidence || !entrypoints || !target.buildIdentity)
    throw new TypeError("STATIC source-emission has no separate checked role pair");

  const staticRoot = filenameKey(root, entrypoints[1]!);
  const selectedFactory = filenameKey(root, selection.factory.sourceFilename);

  if (
    selection.buildIdentity !== target.buildIdentity ||
    selection.buildIdentity !== staticTargets.server.buildIdentity ||
    staticTargets.server.target !== "server" ||
    staticTargets.resume.target !== "resume" ||
    selection.factory.exportName !== "__hesperia_create_static_provider_entry_input_v1" ||
    staticRoot !== selectedFactory ||
    roleEvidence.pair.renderIdentity !== selection.renderIdentity
  )
    throw new TypeError(
      "STATIC source-emission selection differs from its actual root/build/render role",
    );

  const checkedTargets = asData(roleEvidence.checkedTargets, "STATIC checked targets");
  const rawStaticTargets = fields(
    staticTargetEvidence,
    ["server", "resume"],
    "STATIC target preimages",
  );
  const rawStaticServer = asData(rawStaticTargets.server, "STATIC server target preimage");
  const rawStaticResume = asData(rawStaticTargets.resume, "STATIC resume target preimage");

  assertSameData(
    checkedTargets,
    Object.freeze({
      server: asData(rawStaticServer.checked, "STATIC server checked preimage"),
      resume: asData(rawStaticResume.checked, "STATIC resume checked preimage"),
    }),
    "STATIC server checked resolver and target preimage",
  );
  const rawServerNativeRequest = asData(
    asData(rawStaticServer.checked, "STATIC server checked preimage").nativeRequestGraph,
    "STATIC server native request graph",
  );

  assertSameData(
    roleEvidence.nativeResolution,
    rawServerNativeRequest.graph,
    "STATIC resolver and server native request target",
  );
  assertSameData(
    roleEvidence.nativeResolutionInvocation,
    rawServerNativeRequest.invocation,
    "STATIC resolver invocation and server target",
  );
  asData(rawStaticResume.checked, "STATIC resume checked preimage");
  assertSameData(
    staticTargets.server.projectRoot,
    staticTargets.resume.projectRoot,
    "STATIC server/resume project root",
  );
  assertSameData(
    staticTargets.server.projectRoot,
    target.projectRoot,
    "STATIC and Worker project root",
  );

  const checked = sourceIndex(roleEvidence.checkedSources, root, "STATIC role checked sources");
  const staticServerCheckedSources = sourceIndex(
    staticTargets.server.checked.sources.inputs,
    root,
    "STATIC server target checked sources",
  );
  const staticResumeCheckedSources = sourceIndex(
    staticTargets.resume.checked.sources.inputs,
    root,
    "STATIC resume target checked sources",
  );
  const nativeResolution = asData(roleEvidence.nativeResolution, "STATIC native resolution");
  const resolverSources = (value: unknown, label: string): readonly SourceRecord[] =>
    Object.freeze(
      array(value, label).map((item, index) => {
        const source = asData(item, label + "[" + index + "]");

        return Object.freeze({
          filename: nonempty(source.filename, label + "[" + index + "].filename"),
          source: text(source.source, label + "[" + index + "].source"),
          digest: sourceEmissionPrefixedDigest(source.digest, label + "[" + index + "].digest"),
        });
      }),
    );
  const native = sourceIndex(
    resolverSources(nativeResolution.sources, "STATIC resolver sources"),
    root,
    "STATIC resolver sources",
  );
  const nativeManifests = sourceIndex(
    resolverSources(nativeResolution.manifests, "STATIC resolver manifests"),
    root,
    "STATIC resolver manifests",
  );
  const compilerModules = new Map<string, (typeof roleEvidence.compilerModules)[number]>();

  for (const module of roleEvidence.compilerModules) {
    const key = filenameKey(root, module.filename);

    if (compilerModules.has(key))
      throw new TypeError("STATIC compiler module inventory repeats a canonical source");

    const source = checked.get(key);

    if (!source || source.digest !== module.sourceDigest)
      throw new TypeError("STATIC compiler module differs from its own checked source");

    compilerModules.set(key, module);
  }

  const pairModules = new Map<string, Data>();

  for (const raw of array(roleEvidence.pair.modules, "STATIC paired modules")) {
    const module = asData(raw, "STATIC paired module");
    const key = filenameKey(root, nonempty(module.filename, "STATIC paired filename"));

    if (pairModules.has(key)) throw new TypeError("STATIC pair repeats a canonical module");
    pairModules.set(key, module);
    const compiler = compilerModules.get(key);
    const source = checked.get(key);

    if (
      !compiler ||
      !source ||
      source.digest !==
        sourceEmissionPrefixedDigest(module.sourceDigest, "STATIC paired source digest") ||
      staticServerCheckedSources.get(key)?.digest !== source.digest ||
      staticResumeCheckedSources.get(key)?.digest !== source.digest ||
      prefixedDigest(compiler.code) !==
        sourceEmissionPrefixedDigest(
          asData(module.server, "STATIC paired SERVER module").codeDigest,
          "STATIC paired SERVER digest",
        )
    )
      throw new TypeError("STATIC compiler output differs from its own checked SERVER pair");
  }

  const factorySource = checked.get(selectedFactory);
  const plansSource = checked.get(filenameKey(root, selection.plans.sourceFilename));

  if (
    !factorySource ||
    factorySource.digest !== "sha256-" + selection.factory.sourceSha256 ||
    !plansSource ||
    plansSource.digest !== "sha256-" + selection.plans.sourceSha256
  )
    throw new TypeError(
      "STATIC factory or plans source differs from its own final checking inputs",
    );

  const routeRows = (
    rows: readonly { readonly routeId: string; readonly value: Data }[],
    label: string,
  ): ReadonlyMap<string, Data> => {
    const result = new Map<string, Data>();

    for (const row of rows) {
      if (result.has(row.routeId)) throw new TypeError(label + " repeats a route ID");
      result.set(row.routeId, row.value);
    }

    return result;
  };
  const staticDimensions = routeRows(roleEvidence.staticDimensions, "STATIC dimensions");
  const requestDimensions = routeRows(
    roleEvidence.requestStaticDimensions,
    "request static dimensions",
  );
  const staticInputs = routeRows(
    roleEvidence.staticInputDeclarations,
    "STATIC inputs declarations",
  );
  const requestInputs = routeRows(
    roleEvidence.requestStaticInputDeclarations,
    "request static inputs declarations",
  );

  assertSameData(
    [...staticDimensions].sort(([left], [right]) => left.localeCompare(right)),
    [...requestDimensions].sort(([left], [right]) => left.localeCompare(right)),
    "request/STATIC route dimensions",
  );
  assertSameData(
    [...staticInputs].sort(([left], [right]) => left.localeCompare(right)),
    [...requestInputs].sort(([left], [right]) => left.localeCompare(right)),
    "request/STATIC checked input declarations",
  );
  const pageRows = (values: readonly Data[], label: string): ReadonlyMap<string, Data> => {
    const result = new Map<string, Data>();

    for (const value of values) {
      const routeId = nonempty(value.routeId, label + ".routeId");

      if (result.has(routeId)) throw new TypeError(label + " repeats a selected page");
      result.set(routeId, value);
    }

    return result;
  };
  const staticPageInputs = pageRows(roleEvidence.staticPageInputs, "STATIC page inputs");
  const requestPageInputs = pageRows(
    roleEvidence.requestStaticPageInputs,
    "request static page inputs",
  );
  const sortedRows = (rows: ReadonlyMap<string, Data>) =>
    [...rows].sort(([left], [right]) => left.localeCompare(right));

  assertSameData(
    sortedRows(staticPageInputs),
    sortedRows(requestPageInputs),
    "request/STATIC page input roster",
  );
  assertSameData(
    [...staticDimensions.keys()].sort(),
    [...staticPageInputs.keys()].sort(),
    "STATIC page/dimension roster",
  );
  const checkOrigin = (value: unknown, label: string): void => {
    const origin = fields(value, ["filename", "span"], label);
    const source = checked.get(filenameKey(root, nonempty(origin.filename, label + ".filename")));
    const span = asData(origin.span, label + ".span");

    if (
      !source ||
      typeof span.start !== "number" ||
      typeof span.end !== "number" ||
      !Number.isSafeInteger(span.start) ||
      !Number.isSafeInteger(span.end) ||
      span.start < 0 ||
      span.end <= span.start ||
      span.end > source.source.length
    )
      throw new TypeError(label + " has no exact STATIC checked source span");
  };

  for (const [routeId, value] of staticInputs) {
    const label = "STATIC route inputs " + routeId;

    if (value.kind === "absent") {
      if (Reflect.ownKeys(value).length !== 1)
        throw new TypeError(label + " has unexpected absent-declaration fields");

      continue;
    }

    if (value.kind !== "declared") throw new TypeError(label + " has no closed declaration state");
    checkOrigin(value.declarationOrigin, label + ".declarationOrigin");

    for (const [index, field] of array(value.fields, label + ".fields").entries()) {
      const row = asData(field, label + ".fields[" + index + "]");

      checkOrigin(row.origin, label + ".fields.origin");
      checkOrigin(row.sourceNameOrigin, label + ".fields.sourceNameOrigin");
    }

    if (Object.hasOwn(value, "schema")) {
      const schema = asData(value.schema, label + ".schema");

      checkOrigin(schema.origin, label + ".schema.origin");
      checkOrigin(schema.validateSignatureOrigin, label + ".schema.validateSignatureOrigin");

      if (Object.hasOwn(schema, "valueOrigin"))
        checkOrigin(schema.valueOrigin, label + ".schema.valueOrigin");
    }

    if (Object.hasOwn(value, "importer")) {
      const importer = asData(value.importer, label + ".importer");
      const source = checked.get(
        filenameKey(root, nonempty(importer.filename, label + ".importer.filename")),
      );

      if (
        importer.exportName !== "routeInputs" ||
        !source ||
        source.digest !==
          sourceEmissionPrefixedDigest(importer.sourceDigest, label + ".importer.sourceDigest")
      )
        throw new TypeError(label + " importer differs from its checked source");
    }
  }

  for (const [routeId, row] of staticPageInputs) {
    const dimensions = staticDimensions.get(routeId);

    if (!dimensions)
      throw new TypeError("STATIC selected page dimensions differ from their checked route row");

    assertSameData(row.dimensions, dimensions, "STATIC selected page checked dimensions");
    const declaration = asData(row.declaration, "STATIC page input declaration");

    if (declaration.kind === "scanner-absent") {
      if (Reflect.ownKeys(declaration).length !== 1 || staticInputs.has(routeId))
        throw new TypeError("Scanner-absent STATIC page inputs conflict with route declarations");

      continue;
    }

    if (declaration.kind !== "absent" && declaration.kind !== "declared")
      throw new TypeError("STATIC selected page has an unknown own inputs state");

    const checkedDeclaration = staticInputs.get(routeId);

    if (!checkedDeclaration)
      throw new TypeError(
        "STATIC selected page input state differs from its own route source check",
      );

    assertSameData(
      declaration.checked,
      checkedDeclaration,
      "STATIC page own declaration and role-local route checking",
    );
    const source = checked.get(
      filenameKey(root, nonempty(declaration.sourceFilename, "STATIC page source filename")),
    );

    if (
      !source ||
      source.digest !==
        sourceEmissionPrefixedDigest(declaration.sourceDigest, "STATIC page source digest")
    )
      throw new TypeError("STATIC selected page source differs from its own checked route file");

    if (declaration.kind === "declared") {
      const span = asData(declaration.declarationSpan, "STATIC own inputs declaration span");

      if (
        typeof span.start !== "number" ||
        typeof span.end !== "number" ||
        !Number.isSafeInteger(span.start) ||
        !Number.isSafeInteger(span.end) ||
        span.start < 0 ||
        span.end <= span.start ||
        span.end > source.source.length
      )
        throw new TypeError("STATIC own inputs declaration span is outside its checked source");
    }
  }

  const nativePolicy = asData(roleEvidence.nativeResolution, "STATIC native resolution").policy;

  assertSameData(
    nativePolicy,
    target.delivered.resolverGraph.policy,
    "STATIC/Worker native policy",
  );
  assertSameData(
    nativePolicy,
    staticTargets.server.delivered.resolverGraph.policy,
    "STATIC checked/delivered native policy",
  );
  const nativeInvocation = asData(
    roleEvidence.nativeResolutionInvocation,
    "STATIC native resolver invocation",
  );
  const roots = stringArray(nativeInvocation.requestRoots, "STATIC native request roots");

  if (roots.filter((filename) => filenameKey(root, filename) === staticRoot).length !== 1)
    throw new TypeError("STATIC Native resolver did not own the selected factory root");

  const bootstrap = roleEvidence.bootstrap;
  const ownerFilename = nonempty(bootstrap.ownerFilename, "STATIC owner filename");
  const ownerArtifactPath = capturePath(bootstrap.ownerArtifactPath, "STATIC owner artifact path");
  const bootstrapSources = new Map<string, Data>();
  const bootstrapRows = [
    ...array(bootstrap.sources, "STATIC bootstrap sources").map((item) => ({
      item,
      kind: "source" as const,
    })),
    ...array(bootstrap.manifests, "STATIC bootstrap manifests").map((item) => ({
      item,
      kind: "manifest" as const,
    })),
  ];

  for (const { item: raw, kind } of bootstrapRows) {
    const item = asData(raw, "STATIC bootstrap artifact");
    const sourceIndexByKind = kind === "source" ? native : nativeManifests;
    const source = sourceIndexByKind.get(
      filenameKey(root, nonempty(item.filename, "STATIC bootstrap filename")),
    );

    if (
      !source ||
      source.digest !== "sha256-" + bareDigest(item.sha256, "STATIC bootstrap source digest")
    )
      throw new TypeError("STATIC bootstrap artifact differs from its own resolver source");

    const artifactPath = capturePath(item.artifactPath, "STATIC bootstrap artifact path");
    const staged = stagedFiles.filter((row) => row.artifactPath === artifactPath);

    if (
      staged.length !== 1 ||
      staged[0]!.sourceFilename !== item.filename ||
      staged[0]!.sha256 !== bareDigest(item.sha256, "STATIC bootstrap staged digest") ||
      nativeFilesDigest(nativeFiles, artifactPath) !==
        bareDigest(item.sha256, "STATIC bootstrap byte digest")
    )
      throw new TypeError("STATIC bootstrap bytes are not the exact role-owned staged artifacts");

    bootstrapSources.set(filenameKey(root, item.filename), item);
  }

  const owner = bootstrapSources.get(filenameKey(root, ownerFilename));

  if (!owner || owner.artifactPath !== ownerArtifactPath)
    throw new TypeError("STATIC owner path differs from its own captured bootstrap");

  const ownerBytes = nativeFiles.get(ownerArtifactPath);
  const factoryBytes = nativeFiles.get(selection.factory.artifactPath);

  if (!ownerBytes || !factoryBytes)
    throw new TypeError(
      "STATIC factory or Native owner bytes are absent from the captured closure",
    );

  const ownerSource = new TextDecoder("utf-8", { fatal: true }).decode(ownerBytes);
  const factoryOutputSource = new TextDecoder("utf-8", { fatal: true }).decode(factoryBytes);
  const ownerModule = inspectNativeModule(ownerArtifactPath, ownerSource, "js");
  const factoryModule = inspectNativeModule(
    selection.factory.artifactPath,
    factoryOutputSource,
    "js",
  );

  if (
    !ownerModule.exports.localNames.has("createNativeModuleEntryBridge") ||
    !factoryModule.exports.localNames.has("nativeOwner") ||
    !factoryModule.exports.localNames.has(selection.factory.exportName) ||
    !factoryModule.specifiers.includes("./" + ownerArtifactPath)
  )
    throw new TypeError(
      "STATIC factory/owner bytes do not expose the checked role creator contract",
    );

  const identities = nativeJointIdentityIndex(emission, root);
  const ownerOf = (path: string): NativeJointIdentity => {
    const owner = identities.get(filenameKey(root, path));

    if (!owner) throw new TypeError("A joint callback has an unknown module ID");
    return owner;
  };
  const roleOriginals = emission.originals.filter((item) =>
    isStaticProviderNamespace(item.namespace),
  );
  const originals = new Map<string, NativeSourceEmissionOriginalV1>();
  const syntax = new Map<string, ReturnType<typeof sourceEmissionSyntax>>();

  for (const original of roleOriginals) {
    const key = filenameKey(root, original.filename);

    if (originals.has(key))
      throw new TypeError("STATIC source emission repeats an original source");

    originals.set(key, original);

    if (original.origin === "compiler") {
      const source = checked.get(key);
      const module = compilerModules.get(key);

      if (
        !source ||
        !module ||
        source.digest !== original.sourceDigest ||
        module.sourceDigest !== original.sourceDigest ||
        module.code !== original.code ||
        original.loader !== "js" ||
        (original.namespace !== "hesperia-native-static-generated" &&
          original.namespace !== "hesperia-native-static-compiled") ||
        filenameKey(root, original.resolveDir) !== filenameKey(root, root)
      )
        throw new TypeError("STATIC compiler load differs from its checked role source");
    } else {
      const source = native.get(key);

      if (
        !source ||
        source.source !== original.code ||
        source.digest !== original.sourceDigest ||
        original.namespace !== "hesperia-native-static-captured" ||
        original.loader !== sourceEmissionLoader(original.filename) ||
        filenameKey(root, original.resolveDir) !== posix.dirname(key)
      )
        throw new TypeError("STATIC captured load differs from its own resolver source");
    }

    if (["js", "jsx", "ts", "tsx"].includes(original.loader))
      syntax.set(key, sourceEmissionSyntax(original));
  }

  if (!originals.has(staticRoot))
    throw new TypeError("STATIC source emission omitted its captured factory root");

  const resolutionEdges = array(nativeResolution.edges, "STATIC native resolver edges");
  const deliveredResolutionEdges = array(
    staticTargets.server.delivered.resolverGraph.edges,
    "STATIC delivered native resolver edges",
  );
  const requestRows = emission.census.requests.filter(
    (request) =>
      (request.importer && ownerOf(request.importer).role === "static-provider-input") ||
      (!request.importer && filenameKey(root, request.specifier) === staticRoot),
  );
  const rootRequests = requestRows.filter((request) => !request.importer);

  if (
    rootRequests.length !== 1 ||
    (rootRequests[0]!.kind !== "entry-point" && rootRequests[0]!.kind !== "entry-point-build") ||
    rootRequests[0]!.selection !== null ||
    !rootRequests[0]!.returned ||
    filenameKey(root, rootRequests[0]!.returned.path) !== staticRoot ||
    rootRequests[0]!.returned.namespace !== "hesperia-native-static-generated"
  )
    throw new TypeError("STATIC factory lost its exact actual entry callback/load");

  const requestSet = (phase: NativeSourceEmissionPhaseV1, originalContents: boolean) => {
    const requestOwner = nativeSourceEmissionRequestOwners(
      root,
      phase,
      originalContents,
      (moduleId) => ownerOf(moduleId).original,
    );
    const result = new Map<string, NativeSourceEmissionRequestV1>();

    for (const request of phase.requests.filter((item) =>
      item.importer
        ? ownerOf(item.importer).role === "static-provider-input"
        : filenameKey(root, item.specifier) === staticRoot,
    )) {
      if (request.importer) requestOwner(request);
      const key = [
        request.namespace,
        request.importer ? filenameKey(root, request.importer) : "",
        request.kind,
        request.specifier,
      ].join("\0");
      const prior = result.get(key);

      if (prior) assertSameData(prior, request, "repeated STATIC native resolve callback");
      result.set(key, request);
    }

    return result;
  };
  const censusRequestSet = requestSet(emission.census, true);
  const finalRequestSet = requestSet(emission.final, false);

  if (
    censusRequestSet.size !== finalRequestSet.size ||
    [...censusRequestSet].some(
      ([key, request]) =>
        !finalRequestSet.has(key) || !isDeepStrictEqual(request, finalRequestSet.get(key)),
    )
  )
    throw new TypeError("STATIC resolve callbacks changed between the original and final phase");

  for (const [phaseName, phase] of [
    ["census", emission.census],
    ["final", emission.final],
  ] as const) {
    const supplied = new Map<string, NativeSourceEmissionLoadV1>();

    for (const load of phase.loads.filter((item) => isStaticProviderNamespace(item.namespace))) {
      const owner = ownerOf(load.filename);

      if (owner.role !== "static-provider-input" || owner.original.namespace !== load.namespace)
        throw new TypeError("STATIC load has the wrong role owner");

      const key = filenameKey(root, owner.original.filename);
      const original = originals.get(key);
      const suffix =
        phaseName === "final"
          ? sourceEmissionSuffix(
              emission.routes.filter(
                (route) =>
                  route.role === "static-provider-input" &&
                  filenameKey(root, route.filename) === key,
              ),
            )
          : "";

      if (
        !original ||
        original.namespace !== load.namespace ||
        original.loader !== load.loader ||
        original.resolveDir !== load.resolveDir ||
        load.contents !== original.code + suffix
      )
        throw new TypeError("STATIC onLoad bytes changed across the original/final phase");

      const prior = supplied.get(key);

      if (prior) assertSameData(prior, load, "repeated STATIC native onLoad callback");
      supplied.set(key, load);
    }

    if (supplied.size !== originals.size || [...originals.keys()].some((key) => !supplied.has(key)))
      throw new TypeError("STATIC native onLoad omitted a checked role source");

    const rawInputs = asData(phase.metafile.inputs, "STATIC raw native inputs");

    for (const key of supplied.keys()) {
      const matches = Object.keys(rawInputs).filter((filename) =>
        (() => {
          const owner = ownerOf(sourceMetadataFilename(filename, "native", "STATIC raw input"));

          return (
            owner.role === "static-provider-input" &&
            filename.startsWith(owner.original.namespace + ":") &&
            filenameKey(root, owner.original.filename) === key
          );
        })(),
      );

      if (matches.length !== 1)
        throw new TypeError("STATIC native metadata omitted or repeated a supplied source");
    }
  }

  const edges = new Map<string, { readonly target: string; readonly specifier: string }[]>();
  const selectedStaticBootstrap = (filename: string): Data | undefined =>
    bootstrapSources.get(filenameKey(root, filename));

  for (const request of requestRows) {
    if (!request.importer) continue;
    const owner = ownerOf(request.importer);

    if (owner.role !== "static-provider-input")
      throw new TypeError("STATIC request has the wrong role owner");

    const from = filenameKey(root, owner.original.filename);
    const original = originals.get(from);
    const sourceSyntax = syntax.get(from);

    if (
      !original ||
      original.namespace !== owner.original.namespace ||
      !sourceSyntax ||
      (request.kind !== "import-statement" && request.kind !== "dynamic-import")
    )
      throw new TypeError("STATIC resolver request has no role-owned original importer");

    const isStatic = request.kind === "import-statement";

    if (
      isStatic
        ? !sourceSyntax.statics.has(request.specifier)
        : !sourceSyntax.dynamics.has(request.specifier) &&
          !(original.origin === "compiler" && sourceSyntax.nonliteralDynamic)
    )
      throw new TypeError("STATIC resolver request differs from its original source syntax");

    if (!request.selection)
      throw new TypeError("STATIC imported source has no same-role resolver result");

    const resolverEdge = resolutionEdges.find((raw) => {
      const edge = asData(raw, "STATIC resolver edge");
      const observed = asData(edge.observed, "STATIC resolver observed edge");

      return (
        filenameKey(root, nonempty(observed.from, "STATIC edge importer")) === from &&
        observed.specifier === request.specifier
      );
    });

    if (!resolverEdge)
      throw new TypeError("STATIC callback has no exact role-local Native resolver edge");

    assertSameData(
      request.selection,
      asData(resolverEdge, "STATIC resolver edge").result,
      "STATIC callback and same-role resolver result",
    );
    const deliveredResolverEdge = deliveredResolutionEdges.find((raw) => {
      const edge = asData(raw, "STATIC delivered resolver edge");
      const observed = asData(edge.observed, "STATIC delivered observed edge");

      return (
        filenameKey(root, nonempty(observed.from, "STATIC delivered edge importer")) === from &&
        observed.specifier === request.specifier
      );
    });

    if (!deliveredResolverEdge)
      throw new TypeError("STATIC callback has no final same-role Native resolver edge");

    assertSameData(
      request.selection,
      asData(deliveredResolverEdge, "STATIC delivered resolver edge").result,
      "STATIC callback and final same-role resolver result",
    );

    if (request.selection.kind === "failure")
      throw new TypeError("STATIC resolver selected a failed import");

    const returned = request.returned;

    if (!returned) throw new TypeError("STATIC resolver callback has no returned resolution");

    if (request.selection.kind === "external") {
      if (
        returned.path !== request.specifier ||
        returned.external !== true ||
        Object.hasOwn(returned, "namespace")
      )
        throw new TypeError("STATIC external return differs from its selected decision");

      continue;
    }

    const targetKey = filenameKey(root, request.selection.filename);
    const stagedBootstrap = selectedStaticBootstrap(request.selection.filename);

    if (stagedBootstrap) {
      if (
        returned.path !== "./" + stagedBootstrap.artifactPath ||
        returned.external !== true ||
        Object.hasOwn(returned, "namespace")
      )
        throw new TypeError("STATIC bootstrap import returned a different staged artifact");

      continue;
    }

    const selected = originals.get(targetKey);

    if (
      !selected ||
      ownerOf(returned.path).role !== "static-provider-input" ||
      filenameKey(root, ownerOf(returned.path).original.filename) !== targetKey ||
      returned.external === true ||
      returned.namespace !== selected.namespace ||
      selected.sourceDigest !== request.selection.digest
    )
      throw new TypeError("STATIC local callback differs from its selected role-owned module");

    if (isStatic && syntax.has(targetKey)) {
      const list = edges.get(from) ?? [];

      if (!list.some((edge) => edge.target === targetKey && edge.specifier === request.specifier))
        list.push(Object.freeze({ target: targetKey, specifier: request.specifier }));

      edges.set(from, list);
    }
  }

  const originRows = emission.origins.filter((origin) => origin.role === "static-provider-input");
  const expectedRoutes: NativeSourceEmissionRouteV1[] = [];
  const aliases = new Set<string>();

  for (const origin of originRows) {
    const alias =
      "__hesperiaServerDescriptors_" + createHash("sha256").update(origin.moduleId).digest("hex");

    if (origin.alias !== alias || aliases.has(alias))
      throw new TypeError("STATIC descriptor aliases lost unique role identity");

    aliases.add(alias);
    const key = filenameKey(root, origin.filename);
    const pairModule = pairModules.get(key);
    const original = originals.get(key);
    const compiled = compilerModules.get(key);

    if (!pairModule || !original || !compiled)
      throw new TypeError("STATIC descriptor origin has no same-role paired compiler module");

    const resumeExports = asData(
      asData(pairModule.server, "STATIC SERVER pair").resumeExports,
      "STATIC descriptor exports",
    );
    const renderPlan = asData(pairModule.renderPlan, "STATIC origin render plan");

    if (
      renderPlan.moduleId !== origin.moduleId ||
      origin.sourceDigest !== pairModule.sourceDigest ||
      origin.sourceDigest !== compiled.sourceDigest ||
      origin.descriptorExport !== resumeExports.descriptors ||
      original.sourceDigest !== origin.sourceDigest
    )
      throw new TypeError("STATIC descriptor origin differs from its actual paired module");

    const componentIds = array(renderPlan.components, "STATIC render components").map((value) =>
      nonempty(asData(value, "STATIC component").id, "STATIC component ID"),
    );

    assertSameData(origin.componentIds, componentIds, "STATIC descriptor component population");

    if (!syntax.get(key)?.exports.has(origin.descriptorExport))
      throw new TypeError("STATIC descriptor export is absent from original role source");

    const distances = new Map<string, number>([[key, 0]]);
    const queue = [key];

    for (let index = 0; index < queue.length; index++) {
      const targetKey = queue[index]!;

      for (const [from, candidates] of edges)
        if (
          !distances.has(from) &&
          candidates.some((candidate) => candidate.target === targetKey)
        ) {
          distances.set(from, distances.get(targetKey)! + 1);
          queue.push(from);
        }
    }

    for (const [filename, distance] of distances) {
      if (distance === 0) {
        expectedRoutes.push(
          Object.freeze({
            filename: originals.get(filename)!.filename,
            role: "static-provider-input",
            alias,
            exportName: origin.descriptorExport,
            distance,
          }),
        );
        continue;
      }

      const candidates = (edges.get(filename) ?? [])
        .filter((candidate) => distances.get(candidate.target) === distance - 1)
        .sort((left, right) =>
          left.specifier < right.specifier
            ? -1
            : left.specifier > right.specifier
              ? 1
              : left.target < right.target
                ? -1
                : left.target > right.target
                  ? 1
                  : 0,
        );
      const selected = candidates[0];

      if (!selected)
        throw new TypeError("STATIC descriptor route has no decreasing same-role edge");

      expectedRoutes.push(
        Object.freeze({
          filename: originals.get(filename)!.filename,
          role: "static-provider-input",
          alias,
          exportName: alias,
          distance,
          specifier: selected.specifier,
          target: originals.get(selected.target)!.filename,
        }),
      );
    }
  }

  expectedRoutes.sort((left, right) =>
    left.filename < right.filename
      ? -1
      : left.filename > right.filename
        ? 1
        : left.alias < right.alias
          ? -1
          : left.alias > right.alias
            ? 1
            : 0,
  );
  assertSameData(
    emission.routes.filter((route) => route.role === "static-provider-input"),
    expectedRoutes,
    "STATIC role descriptor routes",
  );

  const expectedOutput = generatedMap.find(
    (item) => filenameKey(root, item.sourceFilename) === selectedFactory,
  );
  const jointRole = emission.final.joint?.roles[1];

  if (
    !expectedOutput ||
    !jointRole ||
    jointRole.role !== "static-provider-input" ||
    jointRole.source !== selection.factory.sourceFilename ||
    jointRole.artifact !== selection.factory.artifactPath ||
    jointRole.output !== expectedOutput.artifactPath ||
    jointRole.exportName !== selection.factory.exportName ||
    !nativeFiles.has(jointRole.output) ||
    nativeFilesDigest(nativeFiles, jointRole.output) !== expectedOutput.sha256
  )
    throw new TypeError("STATIC factory role has no exact closed output byte join");

  const selectedRuntime = roleEvidence.nativeResolutionInvocation;

  if (!selectedRuntime || nonempty(selectedRuntime.mode, "STATIC resolver mode") !== "production")
    throw new TypeError("STATIC Native resolver does not retain its selected production mode");

  const roleImports = roleEvidence.capturedSourceImports;

  if (!Array.isArray(roleImports))
    throw new TypeError("STATIC captured import evidence is invalid");

  const outputRow = emission.final.outputs.find((item) => item.path === jointRole.output);

  if (!outputRow || outputRow.sha256 !== expectedOutput.sha256)
    throw new TypeError("STATIC factory output bytes differ from the final joint phase");

  const roleEvidenceDigest = prefixedDigest(
    JSON.stringify({
      domain: "hesperia-native-static-provider-role/v1",
      selection,
      pair: roleEvidence.pair,
      nativeResolution: roleEvidence.nativeResolution,
      nativeResolutionInvocation: roleEvidence.nativeResolutionInvocation,
      nativeImportEdges: roleEvidence.nativeImportEdges,
      capturedSourceImports: roleImports,
      staticDimensions: roleEvidence.staticDimensions,
      staticInputDeclarations: roleEvidence.staticInputDeclarations,
      staticPageInputs: roleEvidence.staticPageInputs,
      requestStaticDimensions: roleEvidence.requestStaticDimensions,
      requestStaticInputDeclarations: roleEvidence.requestStaticInputDeclarations,
      requestStaticPageInputs: roleEvidence.requestStaticPageInputs,
      checkedTargets: roleEvidence.checkedTargets,
      bootstrap: roleEvidence.bootstrap,
      checkedSources: roleEvidence.checkedSources,
      compilerModules: roleEvidence.compilerModules,
      originals: roleOriginals,
      origins: originRows,
      routes: expectedRoutes,
      jointRole,
      output: Object.freeze({ path: outputRow.path, sha256: outputRow.sha256 }),
      owner: Object.freeze({ path: ownerArtifactPath, sha256: owner.sha256 }),
    }),
  );

  return Object.freeze({
    version: 1,
    kind: "static-provider",
    buildIdentity: selection.buildIdentity,
    renderIdentity: selection.renderIdentity,
    staticProviderInputPath: jointRole.output,
    staticProviderInputDigest: expectedOutput.sha256,
    staticOwnerPath: ownerArtifactPath,
    staticOwnerDigest: bareDigest(owner.sha256, "STATIC owner digest"),
    roleEvidenceDigest,
  });
}

/**
 * Bind exact native producer observations to original checked sources and final output bytes.
 * @param emission Strictly snapshotted original/final source emission.
 * @param target Original checked and delivered native target from the existing target reader.
 * @param nativeFiles Actual native files supplied to that reader.
 * @param outputGraph Existing exact final native output graph.
 * @param generatedMap Existing verified generated entry/bridge/plans source map.
 * @param stagedFiles Existing verified native staging rows.
 * @param frameworkImports Already validated development framework URL returns, empty for production.
 * @throws TypeError for a missing, altered, unowned or self-supported source/callback/suffix/output join.
 * @internal
 */
export function validateNativeSourceEmission(
  emission: NativeSourceEmissionSnapshotV1,
  target: {
    readonly buildIdentity?: string;
    readonly projectRoot: NativeFinalServerClosureV2["projectRoot"];
    readonly checked: {
      readonly sources: NativeFinalServerClosureV2["checked"]["sources"];
      readonly nativeRequestGraph: Pick<
        NativeFinalServerClosureV2["checked"]["nativeRequestGraph"],
        "graph"
      >;
    };
    readonly delivered: NativeFinalServerClosureV2["delivered"];
  },
  nativeFiles: ReadonlyMap<string, Uint8Array>,
  outputGraph: unknown,
  generatedMap: readonly GeneratedNativeArtifactV1[],
  stagedFiles: readonly NativeStagedFileV1[],
  frameworkImports: readonly DevelopmentFrameworkImportV1[] = [],
  pairedBinding?: Readonly<{
    target: NativeFinalServerClosureV2 | DevelopmentNativeClosureTargetsV2["server"];
    staticProviderTargets?: NativeClosureTargetsV2;
    staticProviderTargetEvidence?: Data;
    buildIdentity: string;
    runtimeSpecifiers: ReadonlySet<string>;
    hostingFilename: string;
  }>,
): {
  readonly staticProviderRole?: VerifiedNativeStaticProviderRoleV1;
  readonly bunRuntimeImport?: VerifiedBunRuntimeImport;
} {
  return validateNativeSourceEmissionCore(
    emission,
    target,
    nativeFiles,
    outputGraph,
    generatedMap,
    stagedFiles,
    frameworkImports,
    pairedBinding,
  );
}

function validateNativeSourceEmissionCore(
  emission: NativeSourceEmissionSnapshotV1,
  target: {
    readonly buildIdentity?: string;
    readonly projectRoot: NativeFinalServerClosureV2["projectRoot"];
    readonly checked: {
      readonly sources: NativeFinalServerClosureV2["checked"]["sources"];
      readonly nativeRequestGraph: Pick<
        NativeFinalServerClosureV2["checked"]["nativeRequestGraph"],
        "graph"
      >;
    };
    readonly delivered: NativeFinalServerClosureV2["delivered"];
  },
  nativeFiles: ReadonlyMap<string, Uint8Array>,
  outputGraph: unknown,
  generatedMap: readonly GeneratedNativeArtifactV1[],
  stagedFiles: readonly NativeStagedFileV1[],
  frameworkImports: readonly DevelopmentFrameworkImportV1[] = [],
  pairedBinding?: Readonly<{
    target: NativeFinalServerClosureV2 | DevelopmentNativeClosureTargetsV2["server"];
    staticProviderTargets?: NativeClosureTargetsV2;
    staticProviderTargetEvidence?: Data;
    buildIdentity: string;
    runtimeSpecifiers: ReadonlySet<string>;
    hostingFilename: string;
  }>,
  jointRequest = false,
): {
  readonly staticProviderRole?: VerifiedNativeStaticProviderRoleV1;
  readonly bunRuntimeImport?: VerifiedBunRuntimeImport;
} {
  const root = target.projectRoot.constructorPath;

  if (emission.staticProvider !== undefined) {
    if (
      !pairedBinding ||
      pairedBinding.target !== target ||
      pairedBinding.buildIdentity !== emission.staticProvider.buildIdentity ||
      !pairedBinding.staticProviderTargets ||
      !pairedBinding.staticProviderTargetEvidence
    )
      throw new TypeError("STATIC source-emission requires the exact request target and build");

    const jointEntrypoints = emission.invocation.entrypoints;

    if (
      !jointEntrypoints ||
      target.delivered.invocation.entrypoints.length !== jointEntrypoints.length ||
      jointEntrypoints.some(
        (filename, index) =>
          filenameKey(root, filename) !==
          filenameKey(root, target.delivered.invocation.entrypoints[index]!),
      )
    )
      throw new TypeError(
        "The STATIC joint emission differs from the actual delivered entrypoints",
      );

    validateJointNativePhase(
      emission.census,
      emission.invocation,
      emission.staticProvider,
      generatedMap,
      stagedFiles,
      true,
    );
    const staticProviderRole = validateNativeStaticProviderRole(
      emission,
      target as NativeFinalServerClosureV2 | DevelopmentNativeClosureTargetsV2["server"],
      pairedBinding.staticProviderTargets,
      pairedBinding.staticProviderTargetEvidence,
      nativeFiles,
      outputGraph,
      generatedMap,
      stagedFiles,
    );

    validateJointNativePhase(
      emission.final,
      emission.invocation,
      emission.staticProvider,
      generatedMap,
      stagedFiles,
      true,
    );
    const requestEmission = workerRequestSourceEmission(emission, root);

    validateNativeSourceEmissionCore(
      requestEmission,
      target,
      nativeFiles,
      outputGraph,
      generatedMap,
      stagedFiles,
      frameworkImports,
      pairedBinding,
      true,
    );
    nativeGuardPopulation(
      requestEmission,
      pairedBinding.target,
      generatedMap,
      pairedBinding.buildIdentity,
      pairedBinding.runtimeSpecifiers,
      pairedBinding.hostingFilename,
      undefined,
      undefined,
      emission.staticProvider,
      emission.staticProviderRole,
    );
    return { staticProviderRole };
  }

  const delivered = target.delivered.resolverGraph,
    checkedNative = target.checked.nativeRequestGraph.graph;

  if (delivered.version !== 2 || checkedNative.version !== 2)
    throw new TypeError("Native source-emission requires the original V2 native source owners");

  const invocation = emission.invocation;

  if (
    filenameKey(root, invocation.root) !== filenameKey(root, root) ||
    target.delivered.invocation.entrypoints.length !==
      (invocation.entrypoints || jointRequest ? 2 : 1) ||
    (jointRequest && invocation.entrypoints !== undefined) ||
    filenameKey(root, invocation.entrypoint) !==
      filenameKey(root, target.delivered.invocation.entrypoints[0]!) ||
    (invocation.entrypoints !== undefined &&
      filenameKey(root, invocation.entrypoints[1]) !==
        filenameKey(root, target.delivered.invocation.entrypoints[1]!)) ||
    invocation.runtime !== delivered.policy.binding.declaration.runtime ||
    invocation.target !== (invocation.runtime === "workerd" ? "browser" : invocation.runtime)
  )
    throw new TypeError("Native source-emission invocation differs from its actual final target");

  assertSameData(
    invocation.conditions,
    invocation.runtime === "workerd" ? delivered.policy.conditions : [],
    "native source-emission conditions",
  );
  assertSameData(
    invocation.external,
    invocation.runtime === "workerd" ? delivered.policy.externalModules : [],
    "native source-emission externals",
  );
  const entryKey = filenameKey(root, invocation.entrypoint);

  if (!generatedMap.some((item) => filenameKey(root, item.sourceFilename) === entryKey))
    throw new TypeError("Native source-emission entry is not the verified generated source");

  const deliveredSources = sourceIndex(
    delivered.sources,
    root,
    "native source-emission delivered originals",
  );
  const checkedSources = sourceIndex(
    target.checked.sources.inputs,
    root,
    "native source-emission checked originals",
  );
  const checkedNativeSources = sourceIndex(
    checkedNative.sources,
    root,
    "native source-emission checked native originals",
  );
  const perOwnerKey = invocation.entrypoints
    ? filenameKey(root, invocation.entrypoints[1])
    : undefined;
  const selection = emission.selection;

  if (selection) {
    const source = checkedSources.get(filenameKey(root, selection.factory.sourceFilename));

    if (
      !perOwnerKey ||
      selection.buildIdentity !== target.buildIdentity ||
      filenameKey(root, selection.factory.sourceFilename) !== perOwnerKey ||
      !source ||
      source.digest !== "sha256-" + selection.factory.sourceSha256 ||
      selection.logicalEntry.path !== generatedMap[0]?.artifactPath ||
      (selection.routeData !== undefined &&
        (selection.routeData.serverEntry.path !== selection.logicalEntry.path ||
          selection.routeData.serverEntry.exportName !== selection.logicalEntry.exportName))
    )
      throw new TypeError("Per-owner selection differs from the checked source or build");
  } else if (perOwnerKey) throw new TypeError("Paired roots require their exact selection");

  const originals = new Map<string, NativeSourceEmissionOriginalV1>();
  const syntax = new Map<string, ReturnType<typeof sourceEmissionSyntax>>();
  const requestRoleNamespaced = emission.originals.some((item) =>
    item.namespace.startsWith("hesperia-native-request-"),
  );
  const requestGeneratedNamespace = requestRoleNamespaced
    ? "hesperia-native-request-generated"
    : "hesperia-native-generated";
  const requestCompiledNamespace = requestRoleNamespaced
    ? "hesperia-native-request-compiled"
    : "hesperia-native-compiled";
  const requestCapturedNamespace = requestRoleNamespaced
    ? "hesperia-native-request-captured"
    : "hesperia-native-captured";

  for (const original of emission.originals) {
    const key = filenameKey(root, original.filename);

    if (originals.has(key))
      throw new TypeError("Native source-emission repeats a canonical original source");

    originals.set(key, original);

    if (original.origin === "compiler") {
      if (
        (original.namespace !== requestCompiledNamespace &&
          original.namespace !== requestGeneratedNamespace) ||
        original.loader !== "js" ||
        !checkedSources.has(key) ||
        checkedSources.get(key)!.digest !== original.sourceDigest ||
        filenameKey(root, original.resolveDir) !== filenameKey(root, root)
      )
        throw new TypeError("Native compiler load differs from its original checking/source owner");
    } else {
      const source = deliveredSources.get(key),
        checked = checkedNativeSources.get(key);

      if (
        original.namespace !== requestCapturedNamespace ||
        original.loader !== sourceEmissionLoader(original.filename) ||
        !source ||
        !checked ||
        source.source !== original.code ||
        checked.source !== original.code ||
        source.digest !== original.sourceDigest ||
        checked.digest !== original.sourceDigest ||
        filenameKey(root, original.resolveDir) !== posix.dirname(key)
      )
        throw new TypeError("Native captured load differs from its exact checked/delivered source");
    }

    if (["js", "jsx", "ts", "tsx"].includes(original.loader))
      syntax.set(key, sourceEmissionSyntax(original, invocation.runtime === "node"));
  }

  const requestOwners = (phase: NativeSourceEmissionPhaseV1, originalContents: boolean) =>
    nativeSourceEmissionRequestOwners(root, phase, originalContents, (moduleId) =>
      originals.get(filenameKey(root, moduleId)),
    );
  const { censusImport, finalImport, bunRuntimeImport } =
    invocation.runtime === "node" &&
    delivered.policy.binding.descriptorIdentity === "hesperia.target/node-fetch/1"
      ? verifyBunRuntimePair(emission, syntax)
      : {};

  const censusOwner = requestOwners(emission.census, true);
  const requires = readPackageCalls(delivered);
  const occurrence = (from: string, specifier: string, to: string) =>
    JSON.stringify([filenameKey(root, from), specifier, filenameKey(root, to)]);
  const expectedCalls = requires
    .map((row) => occurrence(row.from, row.specifier, row.filename))
    .sort();
  const capturedCalls = readPackageCalls(checkedNative)
    .map((row) => occurrence(row.from, row.specifier, row.filename))
    .sort();

  assertSameData(expectedCalls, capturedCalls, "Bun package request coverage");

  for (const phase of [emission.census, emission.final]) {
    const calls: string[] = [];

    for (const request of phase.requests) {
      const selected = request.selection;
      const tagged =
        selected?.kind === "resolved" && selected.provenance.conditionPath[0] === "bun-require";

      if (request.kind !== "require-call" && !tagged) continue;

      if (
        !tagged ||
        request.kind !== "require-call" ||
        (request.namespace !== "file" && request.namespace !== requestCapturedNamespace) ||
        originals.get(filenameKey(root, request.importer))?.namespace !==
          requestCapturedNamespace ||
        request.returned?.namespace !== requestCapturedNamespace ||
        request.returned.path !== selected.filename ||
        request.returned.external === true
      )
        throw new TypeError("Invalid captured Bun require callback");

      calls.push(occurrence(request.importer, request.specifier, selected.filename));
    }

    assertSameData(expectedCalls, calls.sort(), "Bun package require callbacks");
    if (!expectedCalls.length) continue;
    const inputs = asData(phase.metafile.inputs, "Bun package inputs");
    const reported: string[] = [];

    for (const [issuer, source] of Object.entries(inputs)) {
      const row = asData(source, "Bun package input");

      for (const item of array(row.imports, "Bun package imports")) {
        const edge = asData(item, "Bun package request");

        if (edge.kind !== "require-call") continue;

        if (
          edge.external === true ||
          !issuer.startsWith(requestCapturedNamespace + ":") ||
          typeof edge.path !== "string" ||
          !edge.path.startsWith(requestCapturedNamespace + ":")
        )
          throw new TypeError("Invalid Bun package input target");

        reported.push(
          occurrence(
            sourceMetadataFilename(issuer, "native", "Bun package issuer"),
            nonempty(edge.original, "Bun require spelling"),
            sourceMetadataFilename(edge.path, "native", "Bun package target"),
          ),
        );
      }
    }

    assertSameData(expectedCalls, reported.sort(), "Bun package import metadata");
  }

  const originalRequests = new Map<string, NativeSourceEmissionRequestV1>();
  const staticEdges = new Map<string, { readonly target: string; readonly specifier: string }[]>();
  const plans = stagedFiles.filter((row) => row.kind === "server-plans");
  const roots = emission.census.requests.filter((request) => !request.importer);
  const expectedRoots = perOwnerKey ? [entryKey, perOwnerKey] : [entryKey];

  if (
    perOwnerKey &&
    (roots.length !== expectedRoots.length ||
      expectedRoots.some(
        (rootKey) =>
          roots.filter((request) => filenameKey(root, request.specifier) === rootKey).length !== 1,
      ))
  )
    throw new TypeError("Native source-emission lost an actual entry callback");

  for (const request of emission.census.requests) {
    if (request === censusImport) continue;

    if (request.returned === null)
      throw new TypeError("An original unowned native fallback is not a runtime-edge witness");

    const from = request.importer ? filenameKey(root, request.importer) : "";
    const key = request.namespace + "\0" + from + "\0" + request.kind + "\0" + request.specifier;
    const previous = originalRequests.get(key);

    if (previous) assertSameData(previous, request, "repeated original native request");
    originalRequests.set(key, request);

    if (!request.importer) {
      if (
        (request.kind !== "entry-point" && request.kind !== "entry-point-build") ||
        request.selection !== null ||
        !expectedRoots.includes(filenameKey(root, request.specifier)) ||
        filenameKey(root, request.returned.path) !== filenameKey(root, request.specifier) ||
        request.returned.namespace !== requestGeneratedNamespace ||
        Object.prototype.hasOwnProperty.call(request.returned, "external")
      )
        throw new TypeError("Native source-emission changed the actual generated entry return");

      continue;
    }

    const original = censusOwner(request),
      sourceSyntax = syntax.get(from);

    const required = request.kind === "require-call" && original.origin === "captured";

    if (
      !sourceSyntax ||
      (!required && request.kind !== "import-statement" && request.kind !== "dynamic-import")
    )
      throw new TypeError("Native source-emission request lost its original load/kind owner");

    const isStatic = request.kind === "import-statement";

    if (
      !required &&
      (isStatic
        ? !sourceSyntax.statics.has(request.specifier)
        : !sourceSyntax.dynamics.has(request.specifier) &&
          !(original.origin === "compiler" && sourceSyntax.nonliteralDynamic))
    )
      throw new TypeError(
        "Native source-emission request differs from original source syntax/kind",
      );

    if (request.selection === null) {
      const plan = plans[0];
      const relative = plan
        ? posix.relative(posix.dirname(from), filenameKey(root, plan.sourceFilename))
        : "";
      const specifier = relative.startsWith(".") ? relative : "./" + relative;

      if (
        from !== entryKey ||
        plans.length !== 1 ||
        request.specifier !== specifier ||
        request.returned.path !== "./" + plan!.artifactPath ||
        request.returned.external !== true ||
        Object.prototype.hasOwnProperty.call(request.returned, "namespace")
      )
        throw new TypeError("Native source-emission has an unauthenticated fixed plans return");

      continue;
    }

    const edge = delivered.edges.find(
      (row) =>
        filenameKey(root, row.observed.from) === from &&
        row.observed.specifier === request.specifier,
    );

    if (!edge)
      throw new TypeError("An actual native callback has no exact delivered resolver selection");

    assertSameData(request.selection, edge.result, "same-callback native selection/provenance");

    if (request.selection.kind === "failure")
      throw new TypeError("A failed native selection cannot support successful source emission");

    if (request.selection.kind === "external") {
      if (
        request.returned.path !== request.specifier ||
        request.returned.external !== true ||
        Object.prototype.hasOwnProperty.call(request.returned, "namespace")
      )
        throw new TypeError(
          "Native builtin callback return differs from its original selected decision",
        );

      continue;
    }

    const selected = filenameKey(root, request.selection.filename);
    const selectedDigest = request.selection.digest;
    const plan = plans[0];
    const planKey = plan ? filenameKey(root, plan.sourceFilename) : undefined;

    if (perOwnerKey !== undefined && from === perOwnerKey && !isStatic && selected === planKey) {
      const checked = checkedSources.get(selected);
      const nativeChecked = checkedNativeSources.get(selected);
      const relative = posix.relative(posix.dirname(from), selected);
      const specifier = relative.startsWith(".") ? relative : "./" + relative;

      if (
        plans.length !== 1 ||
        !plan ||
        !checked ||
        !nativeChecked ||
        checked.digest !== selectedDigest ||
        nativeChecked.digest !== selectedDigest ||
        checked.source !== nativeChecked.source ||
        request.specifier !== specifier ||
        request.returned.path !== "./" + plan.artifactPath ||
        request.returned.external !== true ||
        Object.prototype.hasOwnProperty.call(request.returned, "namespace")
      )
        throw new TypeError(
          "The per-owner plans callback differs from its checked and staged source",
        );

      continue;
    }

    const staged = stagedFiles.find(
      (row) =>
        (row.kind === "trusted-runtime-source" || row.kind === "native-owner-bridge") &&
        filenameKey(root, row.sourceFilename) === selected,
    );
    const framework = frameworkImports.find(
      (row) =>
        row.specifier === request.specifier &&
        filenameKey(
          root,
          sourceMetadataFilename(row.importer, "native", "source-emission framework importer"),
        ) === from &&
        filenameKey(root, row.resolvedFilename) === selected &&
        "sha256-" + row.resolvedDigest === selectedDigest,
    );

    if (staged || framework) {
      if (
        request.returned.path !== (framework?.moduleURL ?? "./" + staged!.artifactPath) ||
        request.returned.external !== true ||
        Object.prototype.hasOwnProperty.call(request.returned, "namespace")
      )
        throw new TypeError(
          "Native staged/framework callback return changed its actual source selection",
        );

      continue;
    }

    const local = originals.get(selected);

    if (
      !local ||
      request.returned.external === true ||
      request.returned.namespace !== local.namespace ||
      request.returned.path !== request.selection.filename ||
      local.sourceDigest !== request.selection.digest
    )
      throw new TypeError(
        "Native local callback return differs from its original selected source/load",
      );

    if (!isStatic || !syntax.has(selected)) continue;
    const edges = staticEdges.get(from) ?? [];

    if (
      !edges.some(
        (candidate) => candidate.target === selected && candidate.specifier === request.specifier,
      )
    )
      edges.push({ target: selected, specifier: request.specifier });

    staticEdges.set(from, edges);
  }

  const expectedRoutes: NativeSourceEmissionRouteV1[] = [],
    aliases = new Set<string>();

  for (const origin of emission.origins) {
    const alias =
      "__hesperiaServerDescriptors_" + createHash("sha256").update(origin.moduleId).digest("hex");

    if (alias !== origin.alias || aliases.has(alias))
      throw new TypeError("Native descriptor aliases lost unique original correlation");

    aliases.add(alias);

    for (const source of syntax.values())
      if (source.exports.has(alias))
        throw new TypeError("A native descriptor alias collides with an original export");

    const originKey = filenameKey(root, origin.filename);

    if (!originals.has(originKey)) continue;

    if (!syntax.get(originKey)?.exports.has(origin.descriptorExport))
      throw new TypeError("A native descriptor origin has no original own export");

    const distances = new Map<string, number>([[originKey, 0]]),
      queue = [originKey];

    for (let index = 0; index < queue.length; index++) {
      const targetKey = queue[index]!;

      for (const [from, edges] of staticEdges)
        if (!distances.has(from) && edges.some((edge) => edge.target === targetKey)) {
          distances.set(from, distances.get(targetKey)! + 1);
          queue.push(from);
        }
    }

    for (const [key, distance] of distances) {
      if (distance === 0) {
        expectedRoutes.push({
          filename: originals.get(key)!.filename,
          ...(origin.role === undefined ? {} : { role: origin.role }),
          alias,
          exportName: origin.descriptorExport,
          distance,
        });
        continue;
      }

      const candidates = (staticEdges.get(key) ?? [])
        .filter((edge) => distances.get(edge.target) === distance - 1)
        .sort((left, right) =>
          left.specifier < right.specifier
            ? -1
            : left.specifier > right.specifier
              ? 1
              : left.target < right.target
                ? -1
                : left.target > right.target
                  ? 1
                  : 0,
        );
      const selected = candidates[0];

      if (!selected)
        throw new TypeError("A native alias route has no decreasing original static edge");

      expectedRoutes.push({
        filename: originals.get(key)!.filename,
        ...(origin.role === undefined ? {} : { role: origin.role }),
        alias,
        exportName: alias,
        distance,
        specifier: selected.specifier,
        target: originals.get(selected.target)!.filename,
      });
    }
  }

  expectedRoutes.sort((left, right) =>
    left.filename < right.filename
      ? -1
      : left.filename > right.filename
        ? 1
        : left.alias < right.alias
          ? -1
          : left.alias > right.alias
            ? 1
            : 0,
  );
  assertSameData(emission.routes, expectedRoutes, "native original static alias routes");
  const finalRequests = new Map<string, NativeSourceEmissionRequestV1>();
  const finalOwner = requestOwners(emission.final, false);

  for (const request of emission.final.requests) {
    if (request === finalImport) continue;
    if (request.importer) finalOwner(request);

    const key =
      request.namespace +
      "\0" +
      (request.importer ? filenameKey(root, request.importer) : "") +
      "\0" +
      request.kind +
      "\0" +
      request.specifier;
    const previous = finalRequests.get(key);

    if (previous) assertSameData(previous, request, "repeated final native request");
    finalRequests.set(key, request);

    if (!originalRequests.has(key))
      throw new TypeError("An augmented native request established its own source edge");

    assertSameData(
      request,
      originalRequests.get(key),
      "original/final actual native request/return",
    );
  }

  if (finalRequests.size !== originalRequests.size)
    throw new TypeError("The final native request set omitted an original relation");

  const graph = readOutputGraph(outputGraph, "source-emission final output graph", "native");

  for (const [phaseName, phase] of [
    ["census", emission.census],
    ["final", emission.final],
  ] as const) {
    const seen = new Map<string, NativeSourceEmissionLoadV1>();

    for (const load of phase.loads) {
      const key = filenameKey(root, load.filename),
        original = originals.get(key);
      const suffix =
        phaseName === "final"
          ? sourceEmissionSuffix(
              emission.routes.filter((route) => filenameKey(root, route.filename) === key),
            )
          : "";

      if (
        !original ||
        load.namespace !== original.namespace ||
        load.loader !== original.loader ||
        load.resolveDir !== original.resolveDir ||
        load.contents !== original.code + suffix
      )
        throw new TypeError(
          "Actual native supplied bytes/loader differ from original plus permitted export suffix",
        );

      const previous = seen.get(key);

      if (previous) assertSameData(previous, load, "repeated actual native load");
      seen.set(key, load);
    }

    if (seen.size !== originals.size || [...originals.keys()].some((key) => !seen.has(key)))
      throw new TypeError("A native phase omitted an original source/load");

    const inputRows = asData(phase.metafile.inputs, "source-emission raw native inputs");

    for (const [key] of seen) {
      const matches = Object.entries(inputRows).filter(
        ([input]) =>
          (!jointRequest || input.startsWith(seen.get(key)!.namespace + ":")) &&
          filenameKey(
            root,
            sourceMetadataFilename(input, "native", "source-emission raw input"),
          ) === key,
      );

      if (matches.length !== 1)
        throw new TypeError(
          "Actual native metadata omitted or repeated a supplied source identity",
        );
    }

    const outputRows = asData(phase.metafile.outputs, "source-emission raw native outputs");
    const normalized = Object.entries(outputRows).map(([path, value]) => {
      const row = asData(value, "source-emission raw output row");

      return {
        path: sourceEmissionOutputPath(root, path),
        ...(row.entryPoint === undefined ? {} : { entryPoint: row.entryPoint }),
        imports: row.imports,
        inputs: row.inputs,
      };
    });
    const outputs = new Map(phase.outputs.map((row) => [row.path, row]));

    if (
      outputs.size !== phase.outputs.length ||
      outputs.size !== normalized.length ||
      normalized.some((row) => !outputs.has(row.path))
    )
      throw new TypeError("Native phase metadata and actual output byte inventory differ");

    if (selection)
      validateJointNativePhase(
        phase,
        invocation,
        selection,
        generatedMap,
        stagedFiles,
        emission.staticProvider !== undefined,
      );

    if (phaseName === "final") {
      const rowsByPath = new Map(normalized.map((row) => [row.path, row]));

      if (rowsByPath.size !== normalized.length || rowsByPath.size !== graph.length)
        throw new TypeError("Raw final native metadata repeats or omits an output path");

      for (const row of graph)
        assertSameData(rowsByPath.get(row.path), row, "raw final native metadata/output graph row");

      for (const output of phase.outputs) {
        const actual = nativeFiles.get(output.path);
        const captured = sourceEmissionDecodeBase64(
          output.bytes,
          "final native source-emission bytes",
        );

        if (
          !actual ||
          actual.byteLength !== captured.byteLength ||
          actual.some((value, index) => value !== captured[index])
        )
          throw new TypeError("Final native source-emission bytes differ from actual output files");
      }
    }
  }

  if (selection) {
    if (
      !pairedBinding ||
      pairedBinding.target !== target ||
      pairedBinding.buildIdentity !== selection.buildIdentity
    )
      throw new TypeError("Paired creator validation requires the actual target and build");

    nativeGuardPopulation(
      emission,
      pairedBinding.target,
      generatedMap,
      pairedBinding.buildIdentity,
      pairedBinding.runtimeSpecifiers,
      pairedBinding.hostingFilename,
    );
  }

  // The final output loop above compared every captured byte to the files that will be staged.
  return bunRuntimeImport ? { bunRuntimeImport } : {};
}
