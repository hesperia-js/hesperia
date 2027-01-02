import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { posix, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { readClosedClosureBindingsV1, type ClosedClosureBindingsV1 } from "hesperia/runtime";
import type { RouteManifest } from "hesperia/routing";
import { snapshotDeploymentV1, type ResolvedDeploymentV1 } from "./deployment.ts";
import {
  assertDevelopmentRuntimeLeafNamespace,
  assertDevelopmentRuntimeLeafReference,
  assertDevelopmentRuntimeReference,
} from "./development-runtime-reference.ts";
import {
  captureInput,
  resolveMountPath,
  validateAssets,
  validatePublicFiles,
  validateServerFiles,
  type CapturedServerSnapshot,
} from "./captured-build.ts";
import {
  assertCanonicalAssetPath,
  assertDigest,
  immutableBlobMap,
  immutableMap,
  jsonRecord,
  snapshotJsonData,
  snapshotPublicFileMetadata,
  snapshotServerArtifacts,
  snapshotServerPages,
  validateContentType,
  validateServerPlanReferences,
} from "./hosting-record.ts";
import { assertGeneratedAssetPublication } from "./generated-asset-publication.ts";
import {
  readDevelopmentNativeResolverGraphV2,
  readDevelopmentOrdinaryResolverGraphV2,
  readDevelopmentNativeClosureTargets,
} from "./native-closure-record-data.ts";
import {
  assertNativeSourceEmissionCompilerInputs,
  snapshotNativeSourceEmission,
  verifyDevelopmentNativeClosureOutputCapture,
  snapshotBrowserRouteGuardCaptures,
  snapshotBrowserRouteGuardLinks,
  type BrowserRouteGuardCaptureV1,
  type BrowserRouteGuardLinksV1,
  type NativeSourceEmissionV1,
  type VerifiedDevelopmentNativeClosureOutputCaptureV1,
} from "./native-closure-output.ts";
import { resolveDevelopmentNativeTargetPolicy } from "./native-target-policy.ts";
import type {
  HostingRecordV1,
  HostingRecordV2,
  HostingServerArtifactRecord,
  HostingServerPagePlan,
  ResolvedSSRRouteProjection,
} from "./index.ts";
import type {
  DevelopmentNativeClosureTargetsV2,
  DevelopmentNativeFinalResumeClosureV2,
  DevelopmentNativeFinalServerClosureV2,
  ModuleResolutionGraphV2,
  NativeModuleResolutionGraphV2,
} from "./native-closure-record-data.ts";
import type { DevelopmentNativeTargetPolicyV1 } from "./native-target-policy.ts";
import {
  snapshotProgressivePolicy,
  type ResolvedProgressivePolicyV1,
} from "./progressive-policy.ts";

/** One exact module source retained by the selected first-party package capture. */
export interface DevelopmentSsrFrameworkSourceV1 {
  readonly filename: string;
  readonly packageName: string;
  readonly moduleURL: string;
  readonly bytes: Blob;
  readonly sha256: string;
}

/** One package manifest in the verified first-party framework support closure. */
export interface DevelopmentSsrFrameworkManifestV1 {
  readonly filename: string;
  readonly packageName: string;
  readonly moduleURL: string;
  readonly bytes: Blob;
  readonly sha256: string;
  readonly exportsPresent: boolean;
  readonly importsPresent: boolean;
}

/** A live first-party namespace tied to its canonical source-capture identity. */
export interface DevelopmentSsrNamespaceReferenceV1 {
  readonly filename: string;
  readonly moduleURL: string;
  readonly namespace: object;
}

/** A selected first-party constructor and its corresponding live namespace. */
export interface DevelopmentSsrConstructorReferenceV1<
  ExportName extends "Owner" | "Scheduler",
> extends DevelopmentSsrNamespaceReferenceV1 {
  readonly exportName: ExportName;
  readonly constructorValue: object;
}

/** The selected Hosting factory and its corresponding canonical source identity. */
export interface DevelopmentSsrHostingFactoryReferenceV1 extends DevelopmentSsrNamespaceReferenceV1 {
  readonly factory: typeof import("./server-request.ts").createFilesystemServerEntry;
  readonly filesystemServerEntryOwner: typeof import("./server-request.ts").filesystemServerEntryOwner;
}

/** Exact in-process first-party references retained by the main request owner. */
export interface DevelopmentSsrFrameworkReferencesV1 {
  readonly runtime: DevelopmentSsrNamespaceReferenceV1;
  readonly owner: DevelopmentSsrConstructorReferenceV1<"Owner">;
  readonly nativeOwner: DevelopmentSsrNamespaceReferenceV1;
  readonly scheduler: DevelopmentSsrConstructorReferenceV1<"Scheduler">;
  readonly aeolia: DevelopmentSsrNamespaceReferenceV1;
  readonly hosting: DevelopmentSsrHostingFactoryReferenceV1;
}

/** Main-owned selection retained across worker continuation and final capture validation. */
export interface MainIssuedDevelopmentSsrSelectionV1 {
  readonly version: 1;
  readonly requestId: string;
  readonly cutDigest: string;
  readonly inputSelectionIdentity: string;
  readonly inputCut: DevelopmentSsrInputCutV1;
  readonly projectRoot: { readonly physical: string; readonly logical: string };
  readonly deployment: ResolvedDeploymentV1;
  readonly nativePolicy: DevelopmentNativeTargetPolicyV1;
  readonly frameworkSources: ReadonlyMap<string, DevelopmentSsrFrameworkSourceV1>;
  readonly frameworkManifests: ReadonlyMap<string, DevelopmentSsrFrameworkManifestV1>;
  readonly framework: DevelopmentSsrFrameworkReferencesV1;
  readonly attempt:
    | { readonly kind: "local"; readonly owner: object }
    | { readonly kind: "worker"; readonly owner: object; readonly child: object };
}

/** Owned copies used after asynchronous capture validation; issuer identity remains separate. */
export interface DevelopmentSsrSelectionSnapshotV1 {
  readonly version: 1;
  readonly requestId: string;
  readonly cutDigest: string;
  readonly inputSelectionIdentity: string;
  readonly inputCut: DevelopmentSsrInputCutV1;
  readonly projectRoot: { readonly physical: string; readonly logical: string };
  readonly deployment: ResolvedDeploymentV1;
  readonly nativePolicy: DevelopmentNativeTargetPolicyV1;
  readonly frameworkSources: ReadonlyMap<string, DevelopmentSsrFrameworkSourceV1>;
  readonly frameworkManifests: ReadonlyMap<string, DevelopmentSsrFrameworkManifestV1>;
  readonly framework: DevelopmentSsrFrameworkReferencesV1;
}

/** Fully decoded, cross-checked development capture retained by the host constructor. */
export interface VerifiedDevelopmentSsrCaptureV1 {
  readonly version: 1;
  /** Original main-issued object retained only for request/attempt association. */
  readonly issuedSelection: MainIssuedDevelopmentSsrSelectionV1;
  /** Frozen metadata, maps and live references used by the host after awaiting verification. */
  readonly selectionSnapshot: DevelopmentSsrSelectionSnapshotV1;
  readonly capture: DevelopmentSsrCaptureV1;
  readonly deployment: ResolvedDeploymentV1;
  readonly buildIdentity: string;
  readonly hosting: DevelopmentSsrHostingRecordV1;
  readonly serverPages: readonly HostingServerPagePlan[];
  readonly serverArtifacts: readonly HostingServerArtifactRecord[];
  readonly files: ReadonlyMap<string, Blob>;
  readonly publicFiles: ReadonlyMap<string, Blob>;
  readonly serverFiles: ReadonlyMap<string, Blob>;
  readonly bunRuntimeImport?: VerifiedDevelopmentNativeClosureOutputCaptureV1["bunRuntimeImport"];
  readonly nativeOwnerBridge: {
    readonly sourceFilename: string;
    readonly artifactPath: string;
    readonly source: string;
    readonly sha256: string;
  };
  readonly closureBindings: ClosedClosureBindingsV1;
}

/** Browser record accepted by this development capture boundary. */
export type DevelopmentSsrHostingRecordV1 = (HostingRecordV1 | HostingRecordV2) & {
  readonly mode: "development";
};

type DevelopmentJsonPrimitiveV1 = null | boolean | number | string;

/** JSON data retained for project/plugin records whose original schema remains owner-specific. */
export type DevelopmentJsonValueV1 =
  | DevelopmentJsonPrimitiveV1
  | readonly DevelopmentJsonValueV1[]
  | DevelopmentJsonObjectV1;

export interface DevelopmentJsonObjectV1 {
  readonly [key: string]: DevelopmentJsonValueV1;
}

/** Exact UTF-8 text and bytes retained by a development input cut. */
export interface DevelopmentSsrCapturedTextV1 {
  readonly filename: string;
  readonly source: string;
  readonly sourceDigest: string;
  readonly bytes: DevelopmentSsrEncodedBytesV1;
}

/** JSON-safe byte row; its digest is rechecked against strictly decoded bytes. */
export interface DevelopmentSsrEncodedBytesV1 {
  readonly encoding: "base64";
  readonly value: string;
  readonly sha256: string;
}

/** Package-manifest bytes plus the metadata observed by the real resolver. */
export interface DevelopmentSsrCapturedManifestV1 extends DevelopmentSsrCapturedTextV1 {
  readonly packageName?: string;
  readonly exportsPresent: boolean;
  readonly importsPresent: boolean;
}

/** Exact browser ordinary-resolver input cut from the prepared project transaction. */
export interface DevelopmentSsrBrowserResolverCutV1 {
  readonly target: "browser";
  readonly mode: "development";
  readonly activeConditions: readonly string[];
  readonly overrides: DevelopmentJsonObjectV1;
  readonly sources: readonly DevelopmentSsrCapturedTextV1[];
  readonly manifests: readonly DevelopmentSsrCapturedManifestV1[];
  readonly edges: ModuleResolutionGraphV2["edges"];
}

/** Exact explicit server-native resolver input cut from the prepared project transaction. */
export interface DevelopmentSsrServerResolverCutV1 {
  readonly target: "server";
  readonly mode: "development";
  readonly activeConditions: readonly string[];
  readonly overrides: Readonly<Record<string, never>>;
  readonly sources: readonly DevelopmentSsrCapturedTextV1[];
  readonly manifests: readonly DevelopmentSsrCapturedManifestV1[];
  readonly edges: NativeModuleResolutionGraphV2["edges"];
  readonly nativePolicy: DevelopmentSsrNativePolicyProjectionV1;
}

/** Compiler policy projection copied into resolver evidence, without the Hosting policy extras. */
interface DevelopmentSsrNativePolicyProjectionBaseV1 {
  readonly version: 1;
  readonly runtimeVersion: string;
  readonly conditions: readonly string[];
  readonly externalModules: readonly string[];
  readonly provenance: string;
}

/** Correlated compiler policy projection; runtime, profile, descriptor and ABI stay paired. */
export type DevelopmentSsrNativePolicyProjectionV1 =
  | (DevelopmentSsrNativePolicyProjectionBaseV1 & {
      readonly binding: {
        readonly version: 1;
        readonly declaration: {
          readonly version: 1;
          readonly runtime: "node";
          readonly profile: "fetch";
        };
        readonly descriptorIdentity: "hesperia.target/node-fetch/1";
        readonly descriptorRevision: 1;
      };
      readonly moduleABI: "node-captured-esm-v1";
    })
  | (DevelopmentSsrNativePolicyProjectionBaseV1 & {
      readonly binding: {
        readonly version: 1;
        readonly declaration: {
          readonly version: 1;
          readonly runtime: "bun";
          readonly profile: "elysia";
        };
        readonly descriptorIdentity: "hesperia.target/bun-elysia/1";
        readonly descriptorRevision: 1;
      };
      readonly moduleABI: "bun-captured-esm-v1";
    })
  | (DevelopmentSsrNativePolicyProjectionBaseV1 & {
      readonly binding: {
        readonly version: 1;
        readonly declaration: {
          readonly version: 1;
          readonly runtime: "bun";
          readonly profile: "hono";
        };
        readonly descriptorIdentity: "hesperia.target/bun-hono/1";
        readonly descriptorRevision: 1;
      };
      readonly moduleABI: "bun-captured-esm-v1";
    })
  | (DevelopmentSsrNativePolicyProjectionBaseV1 & {
      readonly binding: {
        readonly version: 1;
        readonly declaration: {
          readonly version: 1;
          readonly runtime: "bun";
          readonly profile: "h3";
        };
        readonly descriptorIdentity: "hesperia.target/bun-h3/1";
        readonly descriptorRevision: 1;
      };
      readonly moduleABI: "bun-captured-esm-v1";
    });

/** Main-issued, pre-emission input cut retained across the worker continuation. */
export interface DevelopmentSsrInputCutV1 {
  readonly version: 1;
  readonly requestId: string;
  readonly projectRoot: { readonly physical: string; readonly logical: string };
  readonly configuration: {
    readonly files: readonly DevelopmentSsrCapturedTextV1[];
    readonly settings: {
      readonly allowUnsafeHTML: boolean;
      readonly allowUnsafeEmbed: boolean;
      readonly mountURL: string;
      readonly target?: DevelopmentJsonValueV1;
      readonly channelDefaults: DevelopmentJsonObjectV1;
      readonly serverDataBinding?: string;
      readonly resolutionOverrides: DevelopmentJsonObjectV1;
      readonly pluginOrder: readonly string[];
      readonly publicValues?: DevelopmentJsonObjectV1;
    };
  };
  readonly authoredSources: readonly DevelopmentSsrCapturedTextV1[];
  readonly projectSources: readonly DevelopmentSsrCapturedTextV1[];
  readonly pluginInputs: {
    readonly files: readonly {
      readonly filename: string;
      readonly digest: string;
      readonly bytes: DevelopmentSsrEncodedBytesV1;
    }[];
    readonly watch: readonly (
      | { readonly kind: "file"; readonly file: string }
      | { readonly kind: "directory"; readonly dir: string; readonly glob?: string }
    )[];
    readonly observedConsumers: readonly DevelopmentSsrPluginCaptureUseV1[];
    readonly transformedSources: readonly DevelopmentSsrCapturedTextV1[];
    readonly imports: readonly DevelopmentJsonValueV1[];
    readonly projectBodies: readonly DevelopmentJsonValueV1[];
    readonly projections: readonly DevelopmentJsonValueV1[];
    readonly styles: readonly DevelopmentJsonValueV1[];
  };
  readonly routes: {
    readonly manifest: RouteManifest;
    readonly compositions: readonly DevelopmentSsrCompositionV1[];
    readonly plans: readonly DevelopmentSsrPrimaryPlanV1[];
    readonly requestSource: DevelopmentSsrCapturedTextV1;
    readonly requestArtifacts: readonly DevelopmentSsrCapturedTextV1[];
    readonly routeLoadSources: readonly DevelopmentSsrRouteLoadSourceV1[];
    readonly routeLoadArtifacts: readonly DevelopmentSsrCapturedTextV1[];
    readonly stylePopulation: readonly DevelopmentJsonValueV1[];
    readonly markupResources: readonly DevelopmentJsonValueV1[];
    readonly publicFiles: readonly {
      readonly urlPath: string;
      readonly bytes: DevelopmentSsrEncodedBytesV1;
    }[];
  };
  readonly resolvers: {
    readonly browser: DevelopmentSsrBrowserResolverCutV1;
    readonly server: DevelopmentSsrServerResolverCutV1;
  };
  readonly generation: {
    readonly compilerOptions: DevelopmentJsonObjectV1;
    readonly pluginOptions: DevelopmentJsonObjectV1;
    readonly emittedModuleAliases: readonly (readonly [string, string])[];
  };
}

/** Actual file-to-consumer association recorded by the active Tooling plugin pipeline. */
export interface DevelopmentSsrPluginCaptureUseV1 {
  readonly version: 1;
  readonly kind:
    | "authored-source"
    | "plugin-project-source"
    | "plugin-transform-source"
    | "plugin-import"
    | "builtin-import"
    | "stylesheet-import"
    | "markup-resource"
    | "native-markup-style";
  readonly filename: string;
  readonly digest: string;
  readonly pluginName?: string;
  readonly importer?: string;
  readonly specifier?: string;
  readonly inputDigest?: string;
  readonly outputDigest?: string;
  readonly outcome?: "returned" | "no-result" | "threw";
}

/** One scanner-bound route-load source row retained in the input cut. */
export interface DevelopmentSsrRouteLoadSourceV1 {
  readonly routeIds: readonly string[];
  readonly missingRouteIds: readonly string[];
  readonly sourceFilename: string;
  readonly sourceDigest?: string;
  readonly candidateRouteIds: readonly string[];
}

/** One route plan selected by the primary filesystem scan for server rendering. */
export type DevelopmentSsrPrimaryPlanV1 =
  | {
      readonly routeId: string;
      readonly view?: "page" | "not-found";
      readonly projection: ResolvedSSRRouteProjection & { readonly delivery: "complete" };
      readonly progressivePolicy?: never;
    }
  | {
      readonly routeId: string;
      readonly view?: "page" | "not-found";
      readonly projection: ResolvedSSRRouteProjection & { readonly delivery: "progressive" };
      readonly progressivePolicy: ResolvedProgressivePolicyV1;
    };

/** One paired server/resume module as actually reported by CheckedRenderPair. */
export interface DevelopmentSsrCheckedPairModuleV1 {
  readonly filename: string;
  readonly sourceDigest: string;
  readonly semanticHash: string;
  readonly renderPlan: DevelopmentSsrCompiledRenderPlanV1;
  readonly server: DevelopmentSsrCheckedRenderEmissionV1<"server">;
  readonly resume: DevelopmentSsrCheckedRenderEmissionV1<"resume">;
}

/** One actual compiler emission corresponding to a checked module. */
export interface DevelopmentSsrCheckedRenderEmissionV1<Target extends "server" | "resume"> {
  readonly version: 1;
  readonly target: Target;
  readonly renderIdentity: string;
  readonly runtimeModule: string;
  readonly nativeGraphBridgeSpecifier?: string;
  readonly filename: string;
  readonly sourceDigest: string;
  readonly semanticHash: string;
  readonly codeDigest: string;
  readonly renderPlan: DevelopmentSsrCompiledRenderPlanV1;
  readonly resumeExports?: DevelopmentSsrResumeExportsV1;
}

/** Compiler-issued generated resume exports copied without a Compiler dependency. */
export interface DevelopmentSsrResumeExportsV1 {
  readonly descriptors: string;
  readonly definitions?: string;
}

/** Exact serializable render-plan schema emitted by the checked compiler pair. */
export interface DevelopmentSsrCompiledRenderPlanV1 {
  readonly version: 1;
  readonly moduleId: string;
  readonly semanticHash: string;
  readonly behavior: boolean;
  readonly components: readonly DevelopmentSsrCompiledRenderComponentV1[];
  readonly exports: readonly { readonly exported: string; readonly componentId: string }[];
  readonly graphCreations: readonly DevelopmentSsrGraphCreationDescriptionV1[];
}

/** Component transfer and native-addressing contract from the compiler render plan. */
export interface DevelopmentSsrCompiledRenderComponentV1 {
  readonly id: string;
  readonly name?: string;
  readonly behavior: boolean;
  readonly continuations: readonly DevelopmentSsrRenderContinuationV1[];
  readonly propsParameterStart?: number;
  readonly authoredPropsParameterStart?: number;
  readonly operations: readonly {
    readonly id: string;
    readonly kind:
      | "element"
      | "fragment"
      | "text"
      | "dynamic-child"
      | "component"
      | "await-child"
      | "raw-html"
      | "conditional"
      | "list";
  }[];
}

/** One captured lexical value referenced by a generated continuation. */
export interface DevelopmentSsrRenderCaptureV1 {
  readonly id: string;
  readonly name: string;
  readonly kind: "value" | "state" | "props";
  readonly mutable: boolean;
}

/** One generated return/effect continuation from the render plan. */
export interface DevelopmentSsrRenderContinuationV1 {
  readonly id: string;
  readonly kind: "render" | "effect";
  readonly captures: readonly DevelopmentSsrRenderCaptureV1[];
}

/** Public graph-construction evidence retained by the render plan. */
export interface DevelopmentSsrGraphCreationDescriptionV1 {
  readonly id: string;
  readonly qualification: "recorded" | "unresolved";
  readonly reason?: "argument-shape" | "opaque-options" | "accessor-options" | "prototype-options";
}

/** Exact compiler-issued pair envelope with its actual ordered module correspondences. */
export interface DevelopmentSsrCheckedRenderPairV1 {
  readonly version: 1;
  readonly renderIdentity: string;
  readonly modules: readonly DevelopmentSsrCheckedPairModuleV1[];
}

/** Actual paired checking facts together with both compiler-returned module bodies. */
export interface DevelopmentSsrCheckedPairV1 {
  readonly facts: DevelopmentSsrCheckedRenderPairV1;
  readonly serverModules: readonly DevelopmentSsrCompilerModuleV1[];
  readonly resumeModules: readonly DevelopmentSsrCompilerModuleV1[];
}

/** One checked-source row retained by a final server or resume target record. */
export interface DevelopmentSsrCheckedSourceV1 {
  readonly filename: string;
  readonly digest: string;
  readonly source: string;
}

/** One root module in the checked source set. */
export interface DevelopmentSsrCheckedRootModuleV1 {
  readonly filename: string;
  readonly digest: string;
}

/** Checked source inventory captured from one final checking session. */
export interface DevelopmentSsrCheckedSourcesV1 {
  readonly version: 1;
  readonly rootModules: readonly DevelopmentSsrCheckedRootModuleV1[];
  readonly inputs: readonly DevelopmentSsrCheckedSourceV1[];
}

/** Generated source retained by the actual final checking session. */
export interface DevelopmentSsrFinalGeneratedModuleV1 {
  readonly filename: string;
  readonly source: string;
  readonly digest: string;
}

/** Complete R3 final-session source population and generated alias relation. */
export interface DevelopmentSsrFinalSessionV1 {
  readonly inputs: readonly DevelopmentSsrCheckedSourceV1[];
  readonly rootModules: readonly DevelopmentSsrCheckedRootModuleV1[];
  readonly analysisFilenames: readonly string[];
  readonly generatedModules: readonly DevelopmentSsrFinalGeneratedModuleV1[];
  readonly generatedImports: readonly (readonly [string, string])[];
}

/** Resolver invocation for the final server bundle. */
export interface DevelopmentSsrNativeOutputInvocationV1 {
  readonly constructorRoot: string;
  readonly sourcePaths: readonly string[];
  readonly generatedImports: readonly (readonly [string, string])[];
  readonly entrypoints: readonly string[];
}

/** Resolver invocation for the final browser/resume bundle. */
export interface DevelopmentSsrBrowserOutputInvocationV1 extends DevelopmentSsrNativeOutputInvocationV1 {
  readonly conditions: readonly string[];
}

/** V2 server closure reconstructed by the shared development-mode graph reader. */
export type DevelopmentSsrServerTargetV1 = DevelopmentNativeFinalServerClosureV2;

/** V2 resume closure reconstructed by the shared development-mode graph reader. */
export type DevelopmentSsrResumeTargetV1 = DevelopmentNativeFinalResumeClosureV2;

/** Exact server/resume closure target pair retained from the final checking session. */
export type DevelopmentSsrTargetPairV1 = Pick<
  DevelopmentNativeClosureTargetsV2,
  "server" | "resume"
>;

type DevelopmentSsrValidatedTargetPairV1 = DevelopmentNativeClosureTargetsV2;

/** One original framework module selected for canonical-URL externalization. */
export interface DevelopmentSsrBootstrapSourceV1 {
  readonly filename: string;
  readonly packageName: string;
  readonly sha256: string;
  readonly moduleURL: string;
}

/** One original package manifest retained as source data, not a staged artifact. */
export interface DevelopmentSsrBootstrapManifestV1 {
  readonly filename: string;
  readonly packageName: string;
  readonly source: string;
  readonly sha256: string;
  readonly moduleURL: string;
  readonly exportsPresent: boolean;
  readonly importsPresent: boolean;
}

/** Six fixed framework roles and the captured resolver evidence for development SSR. */
export interface DevelopmentSsrBootstrapV1 {
  readonly runtimeFilename: string;
  readonly ownerFilename: string;
  readonly internalFilename: string;
  readonly schedulerFilename: string;
  readonly aeoliaFilename: string;
  readonly factoryFilename: string;
  readonly sources: readonly DevelopmentSsrBootstrapSourceV1[];
  readonly manifests: readonly DevelopmentSsrBootstrapManifestV1[];
  readonly edges: NativeModuleResolutionGraphV2["edges"];
}

/** One actual output entry from the final Bun metafile snapshot. */
export interface DevelopmentSsrOutputGraphV1 {
  readonly path: string;
  readonly entryPoint?: string;
  readonly imports: readonly DevelopmentSsrOutputImportV1[];
  readonly inputs: Readonly<Record<string, DevelopmentSsrOutputInputV1>>;
}

/** One import edge retained from the actual Bun output graph. */
export interface DevelopmentSsrOutputImportV1 {
  readonly path: string;
  readonly kind: string;
  readonly external?: boolean;
  readonly original?: string;
  readonly with?: DevelopmentJsonObjectV1;
}

/** One Bun metafile input contribution in emitted bytes. */
export interface DevelopmentSsrOutputInputV1 {
  readonly bytesInOutput: number;
}

/** One byte-digested output file. */
export interface DevelopmentSsrOutputDigestV1 {
  readonly path: string;
  readonly sha256: string;
}

/** Compiler import rewritten to a canonical original framework module URL. */
export interface DevelopmentSsrCompilerFrameworkRedirectionV1 {
  readonly compilerFilename: string;
  readonly artifactPath: string;
  readonly sourceSpecifier: string;
  readonly resolvedFilename: string;
  readonly resolvedDigest: string;
  readonly moduleURL: string;
}

/** Framework import observed by the actual server bundler resolver. */
export interface DevelopmentSsrFrameworkImportV1 {
  readonly importer: string;
  readonly specifier: string;
  readonly resolvedFilename: string;
  readonly resolvedDigest: string;
  readonly moduleURL: string;
}

/** Native generated-output closure from the actual server bundle. */
export interface DevelopmentSsrNativeOutputClosureV1 {
  readonly entryPath: string;
  readonly outputs: readonly DevelopmentSsrOutputGraphV1[];
  readonly outputDigests: readonly DevelopmentSsrOutputDigestV1[];
  readonly compilerFrameworkRedirections: readonly DevelopmentSsrCompilerFrameworkRedirectionV1[];
  readonly frameworkImports: readonly DevelopmentSsrFrameworkImportV1[];
  /** Original and final native source-emission evidence, separate from paired compilerModules. */
  readonly sourceEmission: NativeSourceEmissionV1;
}

/** One generated server source-to-output relation retained by completed evidence. */
export interface DevelopmentSsrGeneratedNativeArtifactV1 {
  readonly sourceFilename: string;
  readonly artifactPath: string;
  readonly sha256: string;
}

/** Stylesheet root retained by the browser bundle output closure. */
export interface DevelopmentSsrStyleRootV1 {
  readonly id: string;
  readonly revision: string;
  readonly path: string;
  readonly href?: string;
  readonly dependencies: readonly string[];
  readonly outputs: readonly string[];
}

/** Browser/resume bundle closure including route style and resume-asset relationships. */
export interface DevelopmentSsrBrowserOutputClosureV1 {
  /** Present only when SSR browser tables reference separately captured guard outputs. */
  readonly routeGuards?: readonly BrowserRouteGuardCaptureV1[];
  readonly routeGuardLinks?: BrowserRouteGuardLinksV1;
  readonly outputs: readonly DevelopmentSsrOutputGraphV1[];
  readonly outputDigests: readonly DevelopmentSsrOutputDigestV1[];
  readonly resumeAssets: readonly (readonly [string, string])[];
  readonly styles: {
    readonly roots: readonly DevelopmentSsrStyleRootV1[];
    readonly topology: DevelopmentSsrStyleTopologyV1 | null;
    readonly route: DevelopmentSsrRouteStyleMetadataV1 | null;
  };
}

/** Static entry/style closure emitted by the actual style-topology pass. */
export interface DevelopmentSsrStyleTopologyV1 {
  readonly entries: readonly { readonly entryId: string; readonly closure: readonly string[] }[];
  readonly owners: readonly { readonly ownerId: string; readonly styles: readonly string[] }[];
}

/** Route/style composition and view facts from the Tooling route-style pass. */
export interface DevelopmentSsrRouteStyleMetadataV1 {
  readonly compositions: readonly {
    readonly compositionId: string;
    readonly entries: readonly string[];
    readonly styles: readonly string[];
  }[];
  readonly views: readonly (readonly [
    string,
    {
      readonly page?: DevelopmentSsrRouteViewStylesV1;
      readonly notFound?: DevelopmentSsrRouteViewStylesV1;
    },
  ])[];
}

/** Route destination/loading styles and error-boundary compositions. */
export interface DevelopmentSsrRouteViewStylesV1 {
  readonly destination: string;
  readonly loading: string;
  readonly errors: readonly { readonly boundaryNodeId: string; readonly compositionId: string }[];
}

/** Compiler module source retained beside final emitted browser/server bytes. */
export interface DevelopmentSsrCompilerModuleV1 {
  readonly filename: string;
  readonly code: string;
}

/** One browser/resume compiler module with its actual selected target. */
export interface DevelopmentSsrBrowserCompilerModuleV1 extends DevelopmentSsrCompilerModuleV1 {
  readonly target: "browser" | "resume";
}

/** Native staged artifact source and its exact emitted bytes. */
export interface DevelopmentSsrNativeStagedFileV1 {
  readonly kind: "server-plans" | "native-owner-bridge";
  readonly sourceFilename: string;
  readonly artifactPath: string;
  readonly source: string;
  readonly sha256: string;
}

/** Browser-side stylesheet emitted from a captured source root. */
export interface DevelopmentSsrBrowserStagedFileV1 {
  readonly kind: "stylesheet";
  readonly artifactPath: string;
  readonly sha256: string;
}

/** One actual package composition source and its scanner-selected component roles. */
export interface DevelopmentSsrCompositionV1 extends DevelopmentSsrCapturedTextV1 {
  readonly routeId: string;
  readonly view?: "page" | "not-found";
  readonly application: string;
  readonly layouts: readonly { readonly routeNodeId: string; readonly filename: string }[];
  readonly page: { readonly routeNodeId: string; readonly filename: string };
  readonly loading?: { readonly routeNodeId: string; readonly filename: string };
  readonly errors?: readonly {
    readonly routeNodeId: string;
    readonly filename: string;
    readonly styleCompositionId?: string;
  }[];
}

/** Exact primary project source population produced by the filesystem route pipeline. */
export interface DevelopmentSsrPrimaryV1 {
  readonly manifest: RouteManifest;
  readonly compositions: readonly DevelopmentSsrCompositionV1[];
  readonly requestSource: DevelopmentSsrCapturedTextV1;
  readonly requestArtifacts: readonly DevelopmentSsrCapturedTextV1[];
  readonly routeLoadArtifacts: readonly DevelopmentSsrCapturedTextV1[];
  readonly routeLoadSources: readonly DevelopmentSsrRouteLoadSourceV1[];
  readonly plans: readonly DevelopmentSsrPrimaryPlanV1[];
}

/** Browser output files and their exact browser/resume compiler evidence. */
export interface DevelopmentSsrBrowserOutputV1 {
  readonly bundle: DevelopmentSsrBrowserOutputClosureV1;
  readonly compilerModules: readonly DevelopmentSsrBrowserCompilerModuleV1[];
  readonly stagedFiles: readonly DevelopmentSsrBrowserStagedFileV1[];
  readonly outputGraph: readonly DevelopmentSsrOutputGraphV1[];
  readonly startupAsset: string;
  readonly resumeAssets: readonly (readonly [string, string])[];
  readonly assets: readonly {
    readonly path: string;
    readonly sha256: string;
    readonly contentType: string;
  }[];
}

/** Server output bytes and the final server compiler/import evidence. */
export interface DevelopmentSsrServerOutputV1 {
  readonly entryPath: string;
  readonly filePins: readonly DevelopmentSsrOutputDigestV1[];
  readonly generatedNativeArtifactMap: readonly DevelopmentSsrGeneratedNativeArtifactV1[];
  readonly bundle: DevelopmentSsrNativeOutputClosureV1;
  readonly compilerModules: readonly DevelopmentSsrCompilerModuleV1[];
  readonly stagedFiles: readonly DevelopmentSsrNativeStagedFileV1[];
  readonly outputGraph: readonly DevelopmentSsrOutputGraphV1[];
}

/** Capture evidence returned after one retained server/resume compilation session. */
export interface DevelopmentSsrCaptureV1 {
  readonly version: 1;
  readonly requestId: string;
  readonly inputSelectionIdentity: string;
  readonly browser:
    | {
        readonly hosting: HostingRecordV1 & { readonly mode: "development" };
        readonly files: ReadonlyMap<string, Blob>;
        readonly publicFiles?: never;
      }
    | {
        readonly hosting: HostingRecordV2 & { readonly mode: "development" };
        readonly files: ReadonlyMap<string, Blob>;
        readonly publicFiles: ReadonlyMap<string, Blob>;
      };
  readonly serverPages: readonly HostingServerPagePlan[];
  readonly serverArtifacts: readonly HostingServerArtifactRecord[];
  readonly serverFiles: ReadonlyMap<string, Blob>;
  readonly checkedPair: DevelopmentSsrCheckedPairV1;
  readonly finalSession: DevelopmentSsrFinalSessionV1;
  readonly primary: DevelopmentSsrPrimaryV1;
  readonly bootstrap: DevelopmentSsrBootstrapV1;
  readonly closure: DevelopmentSsrTargetPairV1;
  readonly browserOutput: DevelopmentSsrBrowserOutputV1;
  readonly serverOutput: DevelopmentSsrServerOutputV1;
}

/** Fixed capture-construction input used by the in-process Hosting owner. */
export interface VerifyDevelopmentSsrCaptureInputV1 {
  readonly issuedSelection: MainIssuedDevelopmentSsrSelectionV1;
  readonly capture: DevelopmentSsrCaptureV1;
  readonly deployment: ResolvedDeploymentV1;
}

/**
 * Snapshot and cross-check one main-issued development SSR capture before composing its host.
 * Own-data and map snapshots happen before the first asynchronous Blob read. The result binds
 * captured data and framework references; it does not prove source execution or Runtime issuance.
 * @param input - The original main-issued selection, completed capture and same deployment object.
 * @returns A frozen capture with the original issuer retained only for attempt association.
 * @throws Rejection for changed identities, invalid records, target mismatches or byte joins.
 * @internal
 */
export async function verifyDevelopmentSsrCapture(
  input: VerifyDevelopmentSsrCaptureInputV1,
): Promise<VerifiedDevelopmentSsrCaptureV1> {
  const inputFields = readExactFields(
    input,
    ["issuedSelection", "capture", "deployment"],
    "development SSR input",
  );
  const issuedSelectionValue = inputFields.get("issuedSelection");
  const captureValue = inputFields.get("capture");
  const deploymentValue = inputFields.get("deployment");
  const issued = readIssuedSelection(issuedSelectionValue);

  if (deploymentValue !== issued.deployment)
    throw new TypeError("Development SSR input must retain the original issued deployment object");

  const selectionSnapshot = snapshotIssuedSelection(issued);
  const captureFields = readExactFields(
    captureValue,
    [
      "version",
      "requestId",
      "inputSelectionIdentity",
      "browser",
      "serverPages",
      "serverArtifacts",
      "serverFiles",
      "checkedPair",
      "finalSession",
      "primary",
      "bootstrap",
      "closure",
      "browserOutput",
      "serverOutput",
    ],
    "development SSR capture",
  );
  const version = captureFields.get("version");
  const requestId = nonemptyString(
    captureFields.get("requestId"),
    "development SSR capture.requestId",
  );
  const inputSelectionIdentity = nonemptyString(
    captureFields.get("inputSelectionIdentity"),
    "development SSR capture.inputSelectionIdentity",
  );

  if (
    version !== 1 ||
    requestId !== selectionSnapshot.requestId ||
    inputSelectionIdentity !== selectionSnapshot.inputSelectionIdentity
  )
    throw new TypeError("Development SSR capture differs from its exact main-issued selection");

  const browserFields = readExactFields(
    captureFields.get("browser"),
    ["hosting", "files"],
    "development SSR browser capture",
    ["publicFiles"],
  );
  const hosting = snapshotDevelopmentHosting(browserFields.get("hosting"));
  const expectedBrowserKeys =
    hosting.version === 1 ? ["hosting", "files"] : ["hosting", "files", "publicFiles"];

  if (!sameKeySet(browserFields, expectedBrowserKeys))
    throw new TypeError("Development SSR browser capture fields do not match its Hosting version");

  const browserFilesInput = snapshotBlobMap(
    browserFields.get("files"),
    "development SSR browser files",
  );
  const publicFilesInput =
    hosting.version === 2
      ? snapshotBlobMap(browserFields.get("publicFiles"), "development SSR public files")
      : undefined;
  const serverFilesInput = snapshotBlobMap(
    captureFields.get("serverFiles"),
    "development SSR server files",
  );
  const serverPages = snapshotServerPages(
    snapshotJsonData(captureFields.get("serverPages"), "development SSR server pages"),
  );
  const serverArtifacts = snapshotServerArtifacts(
    snapshotJsonData(captureFields.get("serverArtifacts"), "development SSR server artifacts"),
  );
  const checkedPair = snapshotCheckedPair(
    captureFields.get("checkedPair"),
    selectionSnapshot.projectRoot.physical,
  );
  const finalSession = snapshotFinalSession(
    captureFields.get("finalSession"),
    selectionSnapshot.projectRoot.physical,
  );
  const primary = snapshotPrimary(captureFields.get("primary"));
  const bootstrapValue = captureFields.get("bootstrap");
  const closureValue = snapshotJsonData(
    captureFields.get("closure"),
    "development SSR closure targets",
  );
  const targets = readDevelopmentNativeClosureTargets(
    closureValue,
    inputSelectionIdentity,
    selectionSnapshot.nativePolicy,
  );
  const frameworkSourceKeys = new Set(
    [...selectionSnapshot.frameworkSources.keys()].map((filename) =>
      capturedFilenameKey(selectionSnapshot.projectRoot.physical, filename),
    ),
  );
  const root = selectionSnapshot.projectRoot.physical;
  const bootstrapEdges = targets.server.checked.nativeRequestGraph.graph.edges.filter((edge) => {
    const frameworkSources = frameworkSourceKeys;
    const fromIsFramework = frameworkSources.has(capturedFilenameKey(root, edge.observed.from));

    return (
      fromIsFramework ||
      (edge.observed.outcome === "resolved" &&
        frameworkSources.has(capturedFilenameKey(root, edge.observed.resolvedFilename)))
    );
  });
  const bootstrap = snapshotBootstrap(bootstrapValue, bootstrapEdges);
  const browserOutput = snapshotDevelopmentBrowserOutput(captureFields.get("browserOutput"));
  const serverOutput = snapshotDevelopmentServerOutput(captureFields.get("serverOutput"));

  if (
    capturedFilenameKey(
      selectionSnapshot.projectRoot.physical,
      targets.projectRoot.constructorPath,
    ) !==
      capturedFilenameKey(
        selectionSnapshot.projectRoot.physical,
        selectionSnapshot.projectRoot.physical,
      ) ||
    targets.server.buildIdentity !== inputSelectionIdentity ||
    targets.resume.buildIdentity !== inputSelectionIdentity
  )
    throw new TypeError(
      "Development SSR target pair differs from the exact selected build identity or project root",
    );

  assertDevelopmentCaptureJoins(
    selectionSnapshot,
    hosting,
    serverPages,
    serverArtifacts,
    checkedPair,
    finalSession,
    primary,
    targets,
    browserOutput,
    serverOutput,
  );

  const managedPaths = new Set(hosting.assets.map((asset) => asset.path));

  validateServerPlanReferences(
    serverPages,
    new Set(serverArtifacts.map((artifact) => artifact.path)),
    managedPaths,
  );

  const browserBuild =
    hosting.version === 1
      ? { hosting, files: browserFilesInput }
      : { hosting, files: browserFilesInput, publicFiles: publicFilesInput! };
  const browserInput = captureInput(browserBuild);

  resolveMountPath(browserInput);
  const serverSnapshot: CapturedServerSnapshot = Object.freeze({
    browserInput,
    serverPages,
    serverArtifacts,
    serverFiles: new Map(serverFilesInput),
  });

  const [verifiedAssets, verifiedPublicFiles, verifiedServerFiles] = await Promise.all([
    validateAssets(browserInput),
    validatePublicFiles(browserInput),
    validateServerFiles(serverSnapshot),
  ]);
  const managedBlobs = immutableBlobMap(
    new Map([...verifiedAssets].map(([path, asset]) => [path, asset.blob])),
  );
  const publicBlobs = immutableBlobMap(
    new Map([...verifiedPublicFiles].map(([path, asset]) => [path, asset.blob])),
  );
  const serverBlobs = immutableBlobMap(new Map(verifiedServerFiles));

  assertGeneratedAssetPublication(
    selectionSnapshot.deployment.mountPathname,
    selectionSnapshot.deployment.generatedAssets,
    verifiedAssets,
    verifiedPublicFiles,
  );

  const nativeFiles = await snapshotServerFileBytes(serverBlobs);
  const outputEvidence = createOutputCaptureEvidence(
    inputSelectionIdentity,
    serverOutput,
    browserOutput,
  );
  const outputs = await verifyDevelopmentNativeClosureOutputCapture(
    outputEvidence,
    serverOutput.generatedNativeArtifactMap,
    {
      nativeFiles,
      browserFiles: managedBlobs,
      hosting: Object.freeze({ assets: hosting.assets, startupAsset: hosting.startupAsset }),
      serverPages,
      buildIdentity: inputSelectionIdentity,
      expectedEntryPath: serverPages[0]!.serverEntry.path,
      nonOutputMetadataPaths: Object.freeze([]),
      nativePolicy: selectionSnapshot.nativePolicy,
      targets,
      bootstrap,
      framework: selectionSnapshot.framework,
      frameworkSources: selectionSnapshot.frameworkSources,
      frameworkManifests: selectionSnapshot.frameworkManifests,
    },
  );

  if (
    !isDeepStrictEqual(outputs.guardRoutePopulation.manifest, primary.manifest) ||
    capturedFilenameKey(
      selectionSnapshot.projectRoot.physical,
      outputs.guardRoutePopulation.factoryFilename,
    ) !==
      capturedFilenameKey(selectionSnapshot.projectRoot.physical, primary.requestSource.filename) ||
    outputs.guardRoutePopulation.sourceDigest !== primary.requestSource.sourceDigest
  )
    throw new TypeError(
      "The actual native guard population differs from its issued primary request source",
    );

  const { runtime, owner, nativeOwner } = selectionSnapshot.framework;

  for (const [role, specifier, leaf] of [
    ["Owner", "./owner.js", owner],
    ["native-owner", "./native-owner.js", nativeOwner],
  ] as const) {
    const source = selectionSnapshot.frameworkSources.get(leaf.filename);
    const edges = bootstrap.edges.filter(
      ({ observed }) =>
        observed.specifier === specifier &&
        capturedFilenameKey(root, observed.from) === capturedFilenameKey(root, runtime.filename),
    );
    const [edge] = edges;

    if (
      !source ||
      edges.length !== 1 ||
      edge?.observed.outcome !== "resolved" ||
      edge.result.kind !== "resolved" ||
      capturedFilenameKey(root, edge.observed.resolvedFilename) !==
        capturedFilenameKey(root, leaf.filename) ||
      capturedFilenameKey(root, edge.result.filename) !==
        capturedFilenameKey(root, leaf.filename) ||
      edge.observed.resolvedDigest !== "sha256-" + source.sha256 ||
      edge.result.digest !== "sha256-" + source.sha256
    )
      throw new TypeError(
        `Development SSR ${role} reference differs from the checked Runtime re-export`,
      );

    await assertDevelopmentRuntimeLeafReference(role, leaf, source);
  }

  const bridge = outputs.nativeStagedFiles.find((item) => item.kind === "native-owner-bridge");

  if (!bridge)
    throw new TypeError("Development SSR capture has no validated generated native owner bridge");

  const closureBindings = developmentClosureBindings(inputSelectionIdentity, targets);
  const captureSnapshot: DevelopmentSsrCaptureV1 = Object.freeze({
    version: 1,
    requestId,
    inputSelectionIdentity,
    browser:
      hosting.version === 1
        ? Object.freeze({ hosting, files: managedBlobs })
        : Object.freeze({ hosting, files: managedBlobs, publicFiles: publicBlobs }),
    serverPages,
    serverArtifacts,
    serverFiles: serverBlobs,
    checkedPair,
    finalSession,
    primary,
    bootstrap,
    closure: Object.freeze({ server: targets.server, resume: targets.resume }),
    browserOutput,
    serverOutput,
  });

  return Object.freeze({
    version: 1,
    issuedSelection: issued.original,
    selectionSnapshot,
    capture: captureSnapshot,
    deployment: selectionSnapshot.deployment,
    buildIdentity: inputSelectionIdentity,
    hosting,
    serverPages,
    serverArtifacts,
    files: managedBlobs,
    publicFiles: publicBlobs,
    serverFiles: serverBlobs,
    ...(outputs.bunRuntimeImport ? { bunRuntimeImport: outputs.bunRuntimeImport } : {}),
    nativeOwnerBridge: Object.freeze({
      sourceFilename: bridge.sourceFilename,
      artifactPath: bridge.artifactPath,
      source: bridge.source,
      sha256: bridge.sha256,
    }),
    closureBindings,
  });
}

type OwnFields = ReadonlyMap<string, unknown>;

interface IssuedSelectionSnapshotInputV1 {
  readonly original: MainIssuedDevelopmentSsrSelectionV1;
  readonly requestId: string;
  readonly cutDigest: string;
  readonly inputSelectionIdentity: string;
  readonly inputCut: DevelopmentSsrInputCutV1;
  readonly projectRoot: { readonly physical: string; readonly logical: string };
  readonly deployment: ResolvedDeploymentV1;
  readonly nativePolicy: DevelopmentNativeTargetPolicyV1;
  readonly frameworkSources: ReadonlyMap<string, DevelopmentSsrFrameworkSourceV1>;
  readonly frameworkManifests: ReadonlyMap<string, DevelopmentSsrFrameworkManifestV1>;
  readonly framework: DevelopmentSsrFrameworkReferencesV1;
}

function readExactFields(
  value: unknown,
  required: readonly string[],
  label: string,
  optional: readonly string[] = [],
): Map<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${label} must be a record`);

  const prototype = Object.getPrototypeOf(value);
  const keys = Reflect.ownKeys(value);
  const allowed = [...required, ...optional];

  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length < required.length ||
    keys.length > allowed.length ||
    keys.some((key) => typeof key !== "string" || !allowed.includes(key))
  )
    throw new TypeError(`${label} has unknown or missing fields`);

  const fields = new Map<string, unknown>();

  for (const key of allowed) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (descriptor === undefined) {
      if (required.includes(key)) throw new TypeError(`${label}.${key} is required`);
      continue;
    }

    if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value"))
      throw new TypeError(`${label}.${key} must be an enumerable own data field`);

    fields.set(key, descriptor.value);
  }

  return fields;
}

function sameKeySet(fields: OwnFields, keys: readonly string[]): boolean {
  return fields.size === keys.length && keys.every((key) => fields.has(key));
}

function snapshotServerFileBytes(
  files: ReadonlyMap<string, Blob>,
): Promise<ReadonlyMap<string, Uint8Array>> {
  return Promise.all(
    [...files].map(async ([path, blob]) => {
      assertRelativeFilename(path, "development SSR server file path");

      if (!(blob instanceof Blob))
        throw new TypeError(`Development SSR server file is not a Blob: ${path}`);

      return [path, new Uint8Array(await blob.arrayBuffer())] as const;
    }),
  ).then((entries) => {
    const result = new Map<string, Uint8Array>();

    for (const [path, bytes] of entries) {
      if (result.has(path))
        throw new TypeError(`Development SSR server file map repeats a path: ${path}`);

      result.set(path, bytes);
    }

    return immutableMap(result);
  });
}

function createOutputCaptureEvidence(
  buildIdentity: string,
  server: DevelopmentSsrServerOutputV1,
  browser: DevelopmentSsrBrowserOutputV1,
): object {
  return Object.freeze({
    version: 1,
    buildIdentity,
    native: Object.freeze({
      target: "server",
      bundle: server.bundle,
      compilerModules: server.compilerModules,
      stagedFiles: server.stagedFiles,
      outputGraph: server.outputGraph,
      files: server.filePins,
    }),
    browser: Object.freeze({
      targets: Object.freeze(["browser", "resume"]),
      bundle: browser.bundle,
      compilerModules: browser.compilerModules,
      stagedFiles: browser.stagedFiles,
      outputGraph: browser.outputGraph,
      startupAsset: browser.startupAsset,
      resumeAssets: browser.resumeAssets,
      assets: browser.assets,
    }),
  });
}

function developmentClosureBindings(
  buildIdentity: string,
  targets: DevelopmentSsrValidatedTargetPairV1,
): ClosedClosureBindingsV1 {
  const bindings = readClosedClosureBindingsV1(
    Object.freeze({
      version: 1,
      buildIdentity,
      serverClosure: Object.freeze({
        version: 2,
        buildIdentity,
        target: "server",
        evidenceRef: targets.server.evidenceRef,
        resolverGraphDigest: jsonDigest(targets.server, "development server target"),
      }),
      resumeClosure: Object.freeze({
        version: 2,
        buildIdentity,
        target: "resume",
        evidenceRef: targets.resume.evidenceRef,
        resolverGraphDigest: jsonDigest(targets.resume, "development resume target"),
      }),
    }),
  );

  if (!bindings)
    throw new TypeError(
      "Development closure bindings could not be derived from the validated target pair",
    );

  return bindings;
}

function assertDevelopmentSourceEmissionMatchesPair(
  emission: NativeSourceEmissionV1,
  checkedPair: DevelopmentSsrCheckedPairV1,
  projectRoot: string,
): void {
  const compilerInputs = checkedPair.facts.modules.map((paired, index) => {
    const compiler = checkedPair.serverModules[index];

    if (!compiler || compiler.filename !== paired.filename)
      throw new TypeError(
        "Development source emission does not match the ordered original server pair",
      );

    return Object.freeze({
      filename: compiler.filename,
      code: compiler.code,
      sourceDigest: paired.sourceDigest,
    });
  });

  assertNativeSourceEmissionCompilerInputs(emission, compilerInputs, projectRoot);

  const pairedModules = new Map<string, DevelopmentSsrCheckedPairModuleV1>();

  for (const paired of checkedPair.facts.modules) {
    const key = capturedFilenameKey(projectRoot, paired.filename);

    if (pairedModules.has(key))
      throw new TypeError("Development source emission pair repeats a canonical module filename");

    pairedModules.set(key, paired);
  }

  const seenOrigins = new Set<string>();

  for (const origin of emission.origins) {
    const key = capturedFilenameKey(projectRoot, origin.filename);
    const paired = pairedModules.get(key);
    const expectedComponentIds = paired?.renderPlan.components.map((component) => component.id);

    if (
      !paired ||
      seenOrigins.has(key) ||
      origin.moduleId !== paired.renderPlan.moduleId ||
      origin.sourceDigest !== paired.sourceDigest ||
      paired.server.resumeExports?.descriptors !== origin.descriptorExport ||
      !expectedComponentIds ||
      !isDeepStrictEqual(origin.componentIds, expectedComponentIds)
    )
      throw new TypeError(
        "Development source emission origin differs from its original paired SERVER module",
      );

    seenOrigins.add(key);
  }

  const expectedOriginKeys = new Set(
    checkedPair.facts.modules.flatMap((paired) =>
      paired.server.resumeExports?.descriptors === undefined
        ? []
        : [capturedFilenameKey(projectRoot, paired.filename)],
    ),
  );

  if (
    seenOrigins.size !== expectedOriginKeys.size ||
    [...expectedOriginKeys].some((key) => !seenOrigins.has(key))
  )
    throw new TypeError(
      "Development source emission omits an original paired SERVER descriptor module",
    );
}

function assertDevelopmentCaptureJoins(
  selection: DevelopmentSsrSelectionSnapshotV1,
  hosting: DevelopmentSsrHostingRecordV1,
  serverPages: readonly HostingServerPagePlan[],
  serverArtifacts: readonly HostingServerArtifactRecord[],
  checkedPair: DevelopmentSsrCheckedPairV1,
  finalSession: DevelopmentSsrFinalSessionV1,
  primary: DevelopmentSsrPrimaryV1,
  targets: DevelopmentSsrValidatedTargetPairV1,
  browserOutput: DevelopmentSsrBrowserOutputV1,
  serverOutput: DevelopmentSsrServerOutputV1,
): void {
  const routes = selection.inputCut.routes;

  for (const [label, cutValue, primaryValue] of [
    ["route manifest", routes.manifest, primary.manifest],
    ["route compositions", routes.compositions, primary.compositions],
    ["route plans", routes.plans, primary.plans],
    ["request source", routes.requestSource, primary.requestSource],
    ["request artifacts", routes.requestArtifacts, primary.requestArtifacts],
    ["route-load sources", routes.routeLoadSources, primary.routeLoadSources],
    ["route-load artifacts", routes.routeLoadArtifacts, primary.routeLoadArtifacts],
  ] as const) {
    if (!isDeepStrictEqual(cutValue, primaryValue))
      throw new TypeError(
        `Development SSR ${label} differs between its issued cut and primary capture`,
      );
  }

  const expectedViews = expectedDevelopmentSsrRouteViews(primary.manifest);
  const planViews = new Set(
    primary.plans.map((plan) => developmentSsrRouteIdentity(plan.view ?? "page", plan.routeId)),
  );
  const compositionViews = new Set(
    primary.compositions.map((composition) =>
      developmentSsrRouteIdentity(composition.view ?? "page", composition.routeId),
    ),
  );
  const serverPageViews = new Set(
    serverPages.map((page) => developmentSsrRouteIdentity(page.view ?? "page", page.routeId)),
  );

  if (
    planViews.size !== primary.plans.length ||
    compositionViews.size !== primary.compositions.length ||
    serverPageViews.size !== serverPages.length ||
    expectedViews.size !== primary.plans.length ||
    expectedViews.size !== primary.compositions.length ||
    expectedViews.size !== serverPages.length ||
    [...expectedViews].some(
      (identity) =>
        !planViews.has(identity) ||
        !compositionViews.has(identity) ||
        !serverPageViews.has(identity),
    )
  )
    throw new TypeError(
      "Development SSR route-view populations differ from their exact primary source",
    );

  assertPrimaryCompositions(
    primary,
    selection.projectRoot.physical,
    browserOutput.bundle.styles.route,
  );

  const pagesByView = new Map(
    serverPages.map((page) => [
      developmentSsrRouteIdentity(page.view ?? "page", page.routeId),
      page,
    ]),
  );
  const artifactPaths = new Set(serverArtifacts.map((artifact) => artifact.path));
  const dispatcher = serverPages[0]?.serverEntry;

  if (!dispatcher || !artifactPaths.has(dispatcher.path))
    throw new TypeError(
      "Development SSR dispatcher entry is absent from the captured server artifacts",
    );

  for (const page of serverPages) {
    if (
      page.buildIdentity !== selection.inputSelectionIdentity ||
      page.serverEntry.path !== dispatcher.path ||
      page.serverEntry.exportName !== dispatcher.exportName
    )
      throw new TypeError(
        `Development SSR page plan has a detached build or dispatcher identity: ${page.routeId}`,
      );
  }

  for (const plan of primary.plans) {
    const page = pagesByView.get(developmentSsrRouteIdentity(plan.view ?? "page", plan.routeId));

    if (
      !page ||
      !isDeepStrictEqual(page.projection, plan.projection) ||
      !isDeepStrictEqual(page.progressivePolicy, plan.progressivePolicy)
    )
      throw new TypeError(
        `Development SSR captured page plan differs from its primary plan: ${plan.routeId}`,
      );
  }

  const pageViews = new Set(
    serverPages.map((page) => developmentSsrRouteIdentity(page.view ?? "page", page.routeId)),
  );

  if (
    pageViews.size !== serverPages.length ||
    primary.plans.some(
      (plan) => !pageViews.has(developmentSsrRouteIdentity(plan.view ?? "page", plan.routeId)),
    )
  )
    throw new TypeError(
      "Development SSR route-view identities are not one-to-one with the primary plans",
    );

  if (hosting.version === 1) {
    if (routes.publicFiles.length !== 0)
      throw new TypeError("Development Hosting V1 cannot contain cut public-file inputs");
  } else {
    const publicRows = new Map(hosting.publicFiles.map((row) => [row.urlPath, row]));

    if (
      publicRows.size !== routes.publicFiles.length ||
      routes.publicFiles.length !== hosting.publicFiles.length
    )
      throw new TypeError(
        "Development public-file cut differs from its Hosting metadata inventory",
      );

    for (const item of routes.publicFiles) {
      if (publicRows.get(item.urlPath)?.sha256 !== item.bytes.sha256.slice("sha256-".length))
        throw new TypeError(
          `Development public-file bytes differ from Hosting metadata: ${item.urlPath}`,
        );
    }
  }

  if (
    serverOutput.entryPath !== dispatcher.path ||
    serverOutput.bundle.entryPath !== dispatcher.path ||
    browserOutput.startupAsset !== hosting.startupAsset ||
    !isDeepStrictEqual(browserOutput.assets, hosting.assets)
  )
    throw new TypeError(
      "Development SSR emitted entry or browser assets differ from their captured Hosting bindings",
    );

  const checkedServer = targets.server.checked;
  const checkedResume = targets.resume.checked;

  if (
    !isDeepStrictEqual(checkedServer.sources.inputs, finalSession.inputs) ||
    !isDeepStrictEqual(checkedResume.sources.inputs, finalSession.inputs) ||
    !isDeepStrictEqual(checkedServer.sources.rootModules, finalSession.rootModules) ||
    !isDeepStrictEqual(checkedResume.sources.rootModules, finalSession.rootModules)
  )
    throw new TypeError(
      "Development SSR final session differs from the exact server/resume checking input inventory",
    );

  if (checkedPair.facts.renderIdentity !== selection.inputSelectionIdentity)
    throw new TypeError(
      "Development SSR paired render identity differs from its exact selected input identity",
    );

  if (
    checkedPair.facts.modules.length !== finalSession.analysisFilenames.length ||
    checkedPair.facts.modules.some(
      (module, index) =>
        capturedFilenameKey(selection.projectRoot.physical, module.filename) !==
        capturedFilenameKey(selection.projectRoot.physical, finalSession.analysisFilenames[index]!),
    )
  )
    throw new TypeError(
      "Development SSR paired render modules do not match the ordered final analysis population",
    );

  assertCompilerModuleSubset(
    serverOutput.compilerModules,
    checkedPair.serverModules,
    selection.projectRoot.physical,
    "server output",
  );
  assertDevelopmentSourceEmissionMatchesPair(
    serverOutput.bundle.sourceEmission,
    checkedPair,
    selection.projectRoot.physical,
  );
  assertCompilerModuleSubset(
    browserOutput.compilerModules.filter((module) => module.target === "resume"),
    checkedPair.resumeModules,
    selection.projectRoot.physical,
    "resume output",
  );

  const pairedModuleKeys = new Set<string>();

  for (const paired of checkedPair.facts.modules) {
    const pairedKey = capturedFilenameKey(selection.projectRoot.physical, paired.filename);

    if (pairedModuleKeys.has(pairedKey))
      throw new TypeError(
        `Development SSR paired render modules repeat a canonical filename: ${paired.filename}`,
      );

    pairedModuleKeys.add(pairedKey);

    const matchingInputs = finalSession.inputs.filter(
      (row) =>
        capturedFilenameKey(selection.projectRoot.physical, row.filename) === pairedKey &&
        row.digest === paired.sourceDigest,
    );

    if (matchingInputs.length !== 1)
      throw new TypeError(
        `Development SSR paired compiler module is absent from final checked inputs: ${paired.filename}`,
      );
  }

  const nativeGraph = checkedServer.nativeRequestGraph.graph;
  const nativeCut = selection.inputCut.resolvers.server;
  const expectedNativePolicy = Object.freeze({
    version: selection.nativePolicy.version,
    binding: selection.nativePolicy.binding,
    moduleABI: selection.nativePolicy.moduleABI,
    runtimeVersion: selection.nativePolicy.runtimeVersion,
    conditions: selection.nativePolicy.conditions,
    externalModules: selection.nativePolicy.externalModules,
    provenance: selection.nativePolicy.provenance,
  });

  if (
    nativeGraph.mode !== "development" ||
    !isDeepStrictEqual(nativeCut.nativePolicy, expectedNativePolicy) ||
    !isDeepStrictEqual(nativeCut.activeConditions, selection.nativePolicy.conditions)
  )
    throw new TypeError(
      "Development native request graph differs from the exact selected policy cut",
    );

  if (
    JSON.stringify(checkedResume.resolverGraph.effectiveConditions) !==
      JSON.stringify([...selection.inputCut.resolvers.browser.activeConditions].sort()) ||
    !isDeepStrictEqual(
      checkedResume.resolverGraph.overrides,
      selection.inputCut.resolvers.browser.overrides,
    )
  )
    throw new TypeError(
      "Development browser checked graph differs from its exact conditions or overrides cut",
    );

  const cutManifests = new Map<string, DevelopmentSsrCapturedManifestV1>();

  for (const manifest of [
    ...selection.inputCut.resolvers.browser.manifests,
    ...nativeCut.manifests,
  ]) {
    const key = capturedFilenameKey(selection.projectRoot.physical, manifest.filename);
    const prior = cutManifests.get(key);

    if (prior && !isDeepStrictEqual(prior, manifest))
      throw new TypeError(
        `Development resolver cuts disagree on captured package manifest: ${manifest.filename}`,
      );

    cutManifests.set(key, manifest);
  }

  const capturedSources = capturedInputSources(selection.inputCut);
  const generatedByFilename = new Map(
    finalSession.generatedModules.map((row) => [
      capturedFilenameKey(selection.projectRoot.physical, row.filename),
      row,
    ]),
  );
  const nativeSourcesByFilename = new Map(
    nativeGraph.sources.map((row) => [
      capturedFilenameKey(selection.projectRoot.physical, row.filename),
      row,
    ]),
  );

  for (const cutSource of nativeCut.sources) {
    const key = capturedFilenameKey(selection.projectRoot.physical, cutSource.filename);
    const retained = nativeSourcesByFilename.get(key);

    if (
      !retained ||
      retained.source !== cutSource.source ||
      retained.digest !== cutSource.sourceDigest
    )
      throw new TypeError(
        `Development native resolver cut source is absent or changed in its final graph: ${cutSource.filename}`,
      );
  }

  const nativeManifestKeys = new Set(
    nativeGraph.manifests.map((row) =>
      capturedFilenameKey(selection.projectRoot.physical, row.filename),
    ),
  );

  if (
    nativeManifestKeys.size !== nativeCut.manifests.length ||
    nativeCut.manifests.some(
      (row) =>
        !nativeManifestKeys.has(capturedFilenameKey(selection.projectRoot.physical, row.filename)),
    )
  )
    throw new TypeError(
      "Development native resolver graph does not retain its exact preflight manifest population",
    );

  const graphInputs = [
    checkedServer.resolverGraph,
    nativeGraph,
    targets.server.delivered.resolverGraph,
    checkedResume.resolverGraph,
    targets.resume.delivered.resolverGraph,
  ];

  for (const graph of graphInputs) {
    if (graph.mode !== "development")
      throw new TypeError("Development SSR target contains a production resolver graph");

    for (const source of graph.sources) {
      const key = capturedFilenameKey(selection.projectRoot.physical, source.filename);
      const input = finalSession.inputs.find(
        (row) => capturedFilenameKey(selection.projectRoot.physical, row.filename) === key,
      );
      const generated = generatedByFilename.get(key);
      const captured = capturedSources.get(key);

      if (
        (!input || input.source !== source.source || input.digest !== source.digest) &&
        (!captured ||
          captured.source !== source.source ||
          captured.sourceDigest !== source.digest) &&
        (!generated || generated.source !== source.source || generated.digest !== source.digest)
      )
        throw new TypeError(
          `Development target graph source is outside the retained cut and generated population: ${source.filename}`,
        );
    }

    for (const manifest of graph.manifests) {
      const cut = cutManifests.get(
        capturedFilenameKey(selection.projectRoot.physical, manifest.filename),
      );

      if (
        !cut ||
        cut.source !== manifest.source ||
        cut.sourceDigest !== manifest.digest ||
        cut.packageName !== manifest.packageName ||
        cut.exportsPresent !== manifest.exportsPresent ||
        cut.importsPresent !== manifest.importsPresent
      )
        throw new TypeError(
          `Development target graph contains a package manifest outside the exact input cuts: ${manifest.filename}`,
        );
    }
  }

  for (const manifest of selection.inputCut.resolvers.browser.manifests) {
    const key = capturedFilenameKey(selection.projectRoot.physical, manifest.filename);
    const retained = checkedResume.resolverGraph.manifests.find(
      (row) => capturedFilenameKey(selection.projectRoot.physical, row.filename) === key,
    );

    if (
      !retained ||
      retained.source !== manifest.source ||
      retained.digest !== manifest.sourceDigest ||
      retained.packageName !== manifest.packageName ||
      retained.exportsPresent !== manifest.exportsPresent ||
      retained.importsPresent !== manifest.importsPresent
    )
      throw new TypeError(
        `Browser resolver cut manifest is absent or changed in final checked graph: ${manifest.filename}`,
      );
  }

  for (const cutSource of selection.inputCut.resolvers.browser.sources) {
    const key = capturedFilenameKey(selection.projectRoot.physical, cutSource.filename);
    const retained = capturedSources.get(key);

    if (
      !retained ||
      retained.source !== cutSource.source ||
      retained.sourceDigest !== cutSource.sourceDigest
    )
      throw new TypeError(
        `Browser resolver cut source differs from its effective captured source: ${cutSource.filename}`,
      );
  }

  assertCapturedEdgesMatchCut(
    nativeCut.edges,
    nativeGraph.edges,
    finalSession,
    [],
    selection.projectRoot.physical,
    "server native request",
    new Set<string>(),
    targets.server.checked.nativeRequestGraph.invocation.forkGeneratedImports,
    capturedSources,
  );
  const runtimeSource = findFrameworkSourceByCanonicalPath(
    selection.frameworkSources,
    selection.projectRoot.physical,
    selection.framework.runtime.filename,
  );
  const runtimeModule = assertCommonCompilerRuntimeModule(
    checkedPair,
    selection,
    serverOutput,
    runtimeSource,
  );

  assertNativeResolvedRequestsMatchOrdinaryChecks(
    nativeGraph.edges,
    checkedServer.resolverGraph.edges,
    nativeGraph.sources,
    checkedServer.resolverGraph.sources,
    runtimeModule,
    selection.framework.runtime.filename,
    runtimeSource.sha256,
    selection.projectRoot.physical,
  );
  assertCapturedEdgesMatchCut(
    selection.inputCut.resolvers.browser.edges,
    checkedResume.resolverGraph.edges,
    finalSession,
    checkedResume.resolverInvocations,
    selection.projectRoot.physical,
    "browser resolver",
    new Set<string>(),
    [],
    capturedSources,
  );

  const selectionAliases = new Map(selection.inputCut.generation.emittedModuleAliases);
  const finalAliases = new Map(finalSession.generatedImports);

  if (
    selectionAliases.size !== selection.inputCut.generation.emittedModuleAliases.length ||
    finalAliases.size !== finalSession.generatedImports.length
  )
    throw new TypeError("Development SSR input cut repeats a generated module alias");

  for (const row of finalSession.inputs) {
    const key = capturedFilenameKey(selection.projectRoot.physical, row.filename);
    const input = capturedSources.get(key);
    const generated = generatedByFilename.get(key);

    if (
      (!input || input.source !== row.source || input.sourceDigest !== row.digest) &&
      (!generated || generated.source !== row.source || generated.digest !== row.digest)
    )
      throw new TypeError(
        `Final checked input is not retained in the original cut or final generated source population: ${row.filename}`,
      );
  }

  for (const filename of finalSession.analysisFilenames) {
    const key = capturedFilenameKey(selection.projectRoot.physical, filename);

    if (!capturedSources.has(key) && !generatedByFilename.has(key))
      throw new TypeError(
        `Final analysis filename is absent from retained source populations: ${filename}`,
      );
  }

  for (const root of finalSession.rootModules) {
    const key = capturedFilenameKey(selection.projectRoot.physical, root.filename);
    const input = finalSession.inputs.find(
      (row) => capturedFilenameKey(selection.projectRoot.physical, row.filename) === key,
    );

    if (!input || input.digest !== root.digest)
      throw new TypeError(
        `Final checking root module is not an exact checked input: ${root.filename}`,
      );
  }

  for (const [specifier, filename] of finalSession.generatedImports) {
    const key = capturedFilenameKey(selection.projectRoot.physical, filename);

    if (!generatedByFilename.has(key) && !capturedSources.has(key))
      throw new TypeError(`Final generated alias has no retained source target: ${specifier}`);
  }

  for (const [specifier, initialFilename] of selectionAliases) {
    const finalFilename = finalAliases.get(specifier);

    if (finalFilename === undefined) continue;

    if (
      capturedFilenameKey(selection.projectRoot.physical, finalFilename) !==
        capturedFilenameKey(selection.projectRoot.physical, initialFilename) &&
      !generatedByFilename.has(capturedFilenameKey(selection.projectRoot.physical, finalFilename))
    )
      throw new TypeError(
        `Final generated alias changed outside the captured generated population: ${specifier}`,
      );
  }
}

function assertPrimaryCompositions(
  primary: DevelopmentSsrPrimaryV1,
  projectRoot: string,
  routeStyleMetadata: DevelopmentSsrRouteStyleMetadataV1 | null,
): void {
  const nodesById = new Map<string, RouteManifest["root"]>();
  const ancestryById = new Map<string, readonly RouteManifest["root"][]>();
  const visit = (
    node: RouteManifest["root"],
    ancestors: readonly RouteManifest["root"][],
  ): void => {
    if (nodesById.has(node.id))
      throw new TypeError("Development SSR route ancestry repeats a node identity");

    const chain = Object.freeze([...ancestors, node]);

    nodesById.set(node.id, node);
    ancestryById.set(node.id, chain);

    for (const child of node.children) visit(child, chain);
  };

  visit(primary.manifest.root, []);

  const styleViews = new Map(routeStyleMetadata?.views ?? []);

  if (styleViews.size !== (routeStyleMetadata?.views.length ?? 0))
    throw new TypeError("Development SSR route style facts repeat a view identity");

  const expectedApplication = capturedPathApi(projectRoot)
    .join(projectRoot, "app.tsx")
    .replaceAll("\\", "/");
  const expectedViews = expectedDevelopmentSsrRouteViews(primary.manifest);
  const compositionViews = new Set<string>();

  for (const composition of primary.compositions) {
    const view = composition.view ?? "page";
    const identity = developmentSsrRouteIdentity(view, composition.routeId);
    const route = nodesById.get(composition.routeId);
    const chain = ancestryById.get(composition.routeId);
    const expectedPage = view === "not-found" ? route?.files.notFound : route?.files.page;

    if (
      !route ||
      !chain ||
      expectedPage === undefined ||
      composition.page.routeNodeId !== route.id ||
      capturedFilenameKey(projectRoot, composition.page.filename) !==
        capturedFilenameKey(projectRoot, expectedPage) ||
      capturedFilenameKey(projectRoot, composition.application) !==
        capturedFilenameKey(projectRoot, expectedApplication)
    )
      throw new TypeError(
        "Development SSR composition is not bound to its actual scanner route view: " +
          composition.routeId,
      );

    const expectedLayouts = chain.flatMap((node) =>
      node.files.layout === undefined
        ? []
        : [{ routeNodeId: node.id, filename: node.files.layout }],
    );

    if (
      composition.layouts.length !== expectedLayouts.length ||
      composition.layouts.some(
        (layout, index) =>
          layout.routeNodeId !== expectedLayouts[index]!.routeNodeId ||
          capturedFilenameKey(projectRoot, layout.filename) !==
            capturedFilenameKey(projectRoot, expectedLayouts[index]!.filename),
      )
    )
      throw new TypeError(
        "Development SSR composition layouts differ from the actual route ancestry: " +
          composition.routeId,
      );

    const loadingNode = chain
      .slice()
      .reverse()
      .find((node) => node.files.loading !== undefined);
    const expectedLoading =
      loadingNode?.files.loading === undefined
        ? undefined
        : { routeNodeId: loadingNode.id, filename: loadingNode.files.loading };

    if (
      (composition.loading === undefined) !== (expectedLoading === undefined) ||
      (composition.loading !== undefined &&
        expectedLoading !== undefined &&
        (composition.loading.routeNodeId !== expectedLoading.routeNodeId ||
          capturedFilenameKey(projectRoot, composition.loading.filename) !==
            capturedFilenameKey(projectRoot, expectedLoading.filename)))
    )
      throw new TypeError(
        "Development SSR composition loading role differs from route ancestry: " +
          composition.routeId,
      );

    const expectedErrors = chain.flatMap((node) =>
      node.files.error === undefined ? [] : [{ routeNodeId: node.id, filename: node.files.error }],
    );
    const actualErrors = composition.errors ?? [];

    if (
      actualErrors.length !== expectedErrors.length ||
      actualErrors.some(
        (error, index) =>
          error.routeNodeId !== expectedErrors[index]!.routeNodeId ||
          capturedFilenameKey(projectRoot, error.filename) !==
            capturedFilenameKey(projectRoot, expectedErrors[index]!.filename),
      )
    )
      throw new TypeError(
        "Development SSR error sources differ from the actual route ancestry: " +
          composition.routeId,
      );

    const selectedViewStyles = styleViews.get(composition.routeId)?.[
      view === "not-found" ? "notFound" : "page"
    ];
    const styleCompositionIds = new Map<string, string>();

    for (const error of selectedViewStyles?.errors ?? []) {
      if (styleCompositionIds.has(error.boundaryNodeId))
        throw new TypeError("Development SSR route style facts repeat an error boundary");

      styleCompositionIds.set(error.boundaryNodeId, error.compositionId);
    }

    const expectedErrorNodeIds = new Set(expectedErrors.map((error) => error.routeNodeId));

    if (
      [...styleCompositionIds.keys()].some((routeNodeId) => !expectedErrorNodeIds.has(routeNodeId))
    )
      throw new TypeError("Development SSR route style facts name an undeclared error boundary");

    for (const error of actualErrors) {
      if (error.styleCompositionId !== styleCompositionIds.get(error.routeNodeId))
        throw new TypeError(
          "Development SSR error style identity differs from its compiler route-view facts: " +
            error.routeNodeId,
        );
    }

    if (compositionViews.has(identity))
      throw new TypeError(
        "Development SSR primary compositions repeat a route-view identity: " + composition.routeId,
      );

    compositionViews.add(identity);
  }

  if (
    compositionViews.size !== primary.compositions.length ||
    compositionViews.size !== expectedViews.size ||
    [...expectedViews].some((identity) => !compositionViews.has(identity))
  )
    throw new TypeError(
      "Development SSR primary compositions do not cover the scanner route-view population",
    );
}

function assertCompilerModuleSubset(
  emitted: readonly DevelopmentSsrCompilerModuleV1[],
  checked: readonly DevelopmentSsrCompilerModuleV1[],
  projectRoot: string,
  label: string,
): void {
  const checkedByFilename = new Map<string, DevelopmentSsrCompilerModuleV1>();

  for (const module of checked) {
    const key = capturedFilenameKey(projectRoot, module.filename);

    if (checkedByFilename.has(key))
      throw new TypeError(
        `${label} checked modules repeat a canonical filename: ${module.filename}`,
      );

    checkedByFilename.set(key, module);
  }

  const emittedKeys = new Set<string>();

  for (const module of emitted) {
    const key = capturedFilenameKey(projectRoot, module.filename);
    const original = checkedByFilename.get(key);

    if (emittedKeys.has(key) || !original || original.code !== module.code)
      throw new TypeError(
        `${label} compiler body differs from its paired checked emission: ${module.filename}`,
      );

    emittedKeys.add(key);
  }
}

function assertCapturedEdgesMatchCut(
  cutEdges: readonly unknown[],
  checkedEdges: readonly unknown[],
  finalSession: DevelopmentSsrFinalSessionV1,
  invocations: readonly unknown[],
  projectRoot: string,
  label: string,
  ignoredCutOutcomes: ReadonlySet<string> = new Set(),
  additionalAliases: readonly (readonly [string, string])[] = [],
  retainedSources: ReadonlyMap<string, DevelopmentSsrCapturedTextV1> = new Map(),
): void {
  const cutRows = readEdgeRows(cutEdges, `${label} cut edges`, projectRoot);
  const checkedRows = readEdgeRows(checkedEdges, `${label} checked edges`, projectRoot);
  const generatedSources = new Map(
    finalSession.generatedModules.map((row) => [
      capturedFilenameKey(projectRoot, row.filename),
      row,
    ]),
  );
  const aliases = new Map<string, string>();

  for (const invocation of invocations) {
    const invocationRecord = readPlainObject(invocation, `${label} resolver invocation`);
    const operation = invocationRecord.operation;
    const fields =
      operation === "construct"
        ? readExactFields(
            invocation,
            [
              "operation",
              "constructorRoot",
              "mode",
              "conditionsArgument",
              "effectiveConditions",
              "overrides",
              "sourcePaths",
              "generatedImports",
            ],
            `${label} construct invocation`,
          )
        : operation === "forkWithGeneratedSources"
          ? readExactFields(
              invocation,
              ["operation", "sourcePaths", "generatedImports"],
              `${label} generated-source fork`,
            )
          : (() => {
              throw new TypeError(`${label} resolver invocation operation is unsupported`);
            })();

    for (const [specifier, filename] of readStringTupleArray(
      fields.get("generatedImports"),
      `${label} generated imports`,
    ))
      aliases.set(specifier, filename);
  }

  for (const [specifier, filename] of additionalAliases) {
    const previous = aliases.get(specifier);

    if (
      previous !== undefined &&
      capturedFilenameKey(projectRoot, previous) !== capturedFilenameKey(projectRoot, filename)
    )
      throw new TypeError(`${label} resolver aliases disagree for ${specifier}`);

    aliases.set(specifier, filename);
  }

  const consumed = new Set<number>();

  for (const cut of cutRows) {
    if (ignoredCutOutcomes.has(cut.outcome)) continue;

    const candidateIndex = checkedRows.findIndex(
      (row, index) => !consumed.has(index) && row.key === cut.key,
    );

    if (candidateIndex < 0)
      throw new TypeError(
        `${label} checked graph omits a captured resolver request: ${cut.from} ${cut.specifier}`,
      );

    const checked = checkedRows[candidateIndex]!;

    consumed.add(candidateIndex);

    if (isDeepStrictEqual(checked.value, cut.value)) continue;

    const aliasTarget = aliases.get(cut.specifier);
    const generated =
      aliasTarget === undefined
        ? undefined
        : generatedSources.get(capturedFilenameKey(projectRoot, aliasTarget));
    const retained =
      aliasTarget === undefined
        ? undefined
        : retainedSources.get(capturedFilenameKey(projectRoot, aliasTarget));

    if (
      (!generated && !retained) ||
      checked.outcome !== "resolved" ||
      checked.resolvedFilename === undefined ||
      capturedFilenameKey(projectRoot, checked.resolvedFilename) !==
        capturedFilenameKey(projectRoot, aliasTarget!) ||
      checked.key !== cut.key ||
      checked.specifier !== cut.specifier
    )
      throw new TypeError(
        `${label} changed a captured resolver outcome without its exact final generated alias: ${cut.from} ${cut.specifier}`,
      );
  }

  for (let index = 0; index < checkedRows.length; index++) {
    if (consumed.has(index)) continue;
    const row = checkedRows[index]!;
    const origin = generatedSources.get(capturedFilenameKey(projectRoot, row.from));
    const aliasTarget = aliases.get(row.specifier);
    const generatedTarget =
      aliasTarget === undefined
        ? undefined
        : generatedSources.get(capturedFilenameKey(projectRoot, aliasTarget));
    const retainedTarget =
      aliasTarget === undefined
        ? undefined
        : retainedSources.get(capturedFilenameKey(projectRoot, aliasTarget));

    if (!origin && !generatedTarget && !retainedTarget)
      throw new TypeError(
        `${label} contains an unexplained final resolver request: ${row.from} ${row.specifier}`,
      );
  }
}

function assertNativeResolvedRequestsMatchOrdinaryChecks(
  nativeEdges: NativeModuleResolutionGraphV2["edges"],
  ordinaryEdges: ModuleResolutionGraphV2["edges"],
  nativeSources: NativeModuleResolutionGraphV2["sources"],
  ordinarySources: ModuleResolutionGraphV2["sources"],
  runtimeModule: string | undefined,
  runtimeFilename: string,
  runtimeDigest: string,
  projectRoot: string,
): void {
  const runtimeKey = capturedFilenameKey(projectRoot, runtimeFilename);
  const ordinaryRows = readEdgeRows(
    ordinaryEdges,
    "development ordinary native-check edges",
    projectRoot,
  );
  const ordinaryByKey = new Map(ordinaryRows.map((row) => [row.key, row]));
  const nativeSourceRows = new Map(
    nativeSources.map((row) => [capturedFilenameKey(projectRoot, row.filename), row]),
  );
  const ordinarySourceRows = new Map(
    ordinarySources.map((row) => [capturedFilenameKey(projectRoot, row.filename), row]),
  );

  for (const edge of readEdgeRows(nativeEdges, "development native checked edges", projectRoot)) {
    if (edge.outcome !== "resolved" || edge.resolvedFilename === undefined) continue;

    const targetKey = capturedFilenameKey(projectRoot, edge.resolvedFilename);
    const nativeSource = nativeSourceRows.get(targetKey);

    if (runtimeModule !== undefined && edge.specifier === runtimeModule) {
      if (
        targetKey !== runtimeKey ||
        edge.resolvedDigest !== `sha256-${runtimeDigest}` ||
        !nativeSource ||
        nativeSource.digest !== `sha256-${runtimeDigest}`
      )
        throw new TypeError(
          `Development compiler runtime alias does not resolve to the exact selected Runtime source: ${edge.from} ${edge.specifier}`,
        );

      continue;
    }

    const checked = ordinaryByKey.get(edge.key);
    const ordinarySource = ordinarySourceRows.get(targetKey);

    if (
      !checked ||
      checked.outcome !== "resolved" ||
      checked.resolvedFilename === undefined ||
      capturedFilenameKey(projectRoot, checked.resolvedFilename) !== targetKey ||
      !nativeSource ||
      !ordinarySource ||
      nativeSource.source !== ordinarySource.source ||
      nativeSource.digest !== ordinarySource.digest
    )
      throw new TypeError(
        `Development native request differs from its ordinary checking resolution or source bytes: ${edge.from} ${edge.specifier}`,
      );
  }
}

function assertCommonCompilerRuntimeModule(
  checkedPair: DevelopmentSsrCheckedPairV1,
  selection: DevelopmentSsrSelectionSnapshotV1,
  serverOutput: DevelopmentSsrServerOutputV1,
  runtimeSource: DevelopmentSsrFrameworkSourceV1,
): string | undefined {
  const emissions = checkedPair.facts.modules.flatMap((module) => [module.server, module.resume]);

  if (emissions.length === 0) return undefined;

  const runtimeModule = emissions[0]!.runtimeModule;

  if (emissions.some((emission) => emission.runtimeModule !== runtimeModule))
    throw new TypeError(
      "Development server/resume emissions do not share one compiler runtime alias",
    );

  const runtimeFilename = selection.framework.runtime.filename;
  const runtimeImports = serverOutput.bundle.frameworkImports.filter(
    (item) => item.specifier === runtimeModule,
  );

  if (
    !runtimeSource ||
    runtimeImports.length === 0 ||
    runtimeImports.some(
      (item) =>
        capturedFilenameKey(selection.projectRoot.physical, item.resolvedFilename) !==
          capturedFilenameKey(selection.projectRoot.physical, runtimeFilename) ||
        item.resolvedDigest !== runtimeSource.sha256 ||
        item.moduleURL !== runtimeSource.moduleURL,
    )
  )
    throw new TypeError(
      "Development compiler runtime alias is not bound to the selected Runtime source and server output",
    );

  return runtimeModule;
}

function findFrameworkSourceByCanonicalPath(
  sources: ReadonlyMap<string, DevelopmentSsrFrameworkSourceV1>,
  projectRoot: string,
  filename: string,
): DevelopmentSsrFrameworkSourceV1 {
  const expectedKey = capturedFilenameKey(projectRoot, filename);
  let match: DevelopmentSsrFrameworkSourceV1 | undefined;

  for (const row of sources.values()) {
    if (capturedFilenameKey(projectRoot, row.filename) !== expectedKey) continue;

    if (match)
      throw new TypeError(
        `Development framework source inventory repeats a canonical path: ${filename}`,
      );

    match = row;
  }

  if (!match)
    throw new TypeError(
      `Development framework source inventory omits its selected path: ${filename}`,
    );

  return match;
}

interface CapturedEdgeRowV1 {
  readonly key: string;
  readonly from: string;
  readonly specifier: string;
  readonly outcome: string;
  readonly resolvedFilename?: string;
  readonly resolvedDigest?: string;
  readonly value: unknown;
}

function readEdgeRows(
  value: readonly unknown[],
  label: string,
  projectRoot: string,
): readonly CapturedEdgeRowV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const rowLabel = `${label}[${index}]`;
      const fields = readExactFields(item, ["observed", "result"], rowLabel);
      const observed = readPlainObject(fields.get("observed"), `${rowLabel}.observed`);
      const from = nonemptyString(observed.from, `${rowLabel}.observed.from`);
      const specifier = nonemptyString(observed.specifier, `${rowLabel}.observed.specifier`);
      const outcome = nonemptyString(observed.outcome, `${rowLabel}.observed.outcome`);
      const resolvedFilename =
        typeof observed.resolvedFilename === "string" ? observed.resolvedFilename : undefined;
      const resolvedDigest =
        typeof observed.resolvedDigest === "string" ? observed.resolvedDigest : undefined;

      return Object.freeze({
        key: `${capturedFilenameKey(projectRoot, from)}\u0000${specifier}`,
        from,
        specifier,
        outcome,
        ...(resolvedFilename === undefined ? {} : { resolvedFilename }),
        ...(resolvedDigest === undefined ? {} : { resolvedDigest }),
        value: Object.freeze({
          observed,
          result: snapshotJsonValue(fields.get("result"), `${rowLabel}.result`),
        }),
      });
    }),
  );
}

function capturedFilenameKey(projectRoot: string, filename: string): string {
  const path = capturedPathApi(projectRoot);
  const resolved = path.resolve(projectRoot, filename).replaceAll("\\", "/");

  return path === win32 ? resolved.toLowerCase() : resolved;
}

function absoluteCapturedFilename(projectRoot: string, filename: string): string {
  assertCapturedFilename(filename, "captured resolver source filename");
  return capturedPathApi(projectRoot).resolve(projectRoot, filename).replaceAll("\\", "/");
}

function absoluteCapturedAliases(
  projectRoot: string,
  aliases: readonly (readonly [string, string])[],
): readonly (readonly [string, string])[] {
  return Object.freeze(
    aliases.map(([specifier, filename]) =>
      Object.freeze([specifier, absoluteCapturedFilename(projectRoot, filename)] as const),
    ),
  );
}

function capturedInputSources(
  cut: DevelopmentSsrInputCutV1,
): ReadonlyMap<string, DevelopmentSsrCapturedTextV1> {
  const root = cut.projectRoot.physical;
  const transformed = assertPluginTransformChains(
    cut.pluginInputs.files,
    cut.pluginInputs.observedConsumers,
    cut.pluginInputs.transformedSources,
    root,
  );
  const originalPluginDigests = new Map(
    cut.pluginInputs.files.map((file) => [capturedFilenameKey(root, file.filename), file.digest]),
  );
  const candidates = new Map<string, DevelopmentSsrCapturedTextV1[]>();
  const addCandidate = (row: DevelopmentSsrCapturedTextV1): void => {
    const key = capturedFilenameKey(root, row.filename);
    const rows = candidates.get(key) ?? [];

    rows.push(row);
    candidates.set(key, rows);
  };

  for (const row of cut.configuration.files) addCandidate(row);
  for (const row of cut.authoredSources) addCandidate(row);
  for (const row of cut.projectSources) addCandidate(row);
  for (const row of cut.pluginInputs.transformedSources) addCandidate(row);
  for (const row of cut.routes.compositions) addCandidate(row);
  addCandidate(cut.routes.requestSource);
  for (const row of cut.routes.requestArtifacts) addCandidate(row);
  for (const row of cut.routes.routeLoadArtifacts) addCandidate(row);
  for (const row of cut.resolvers.browser.sources) addCandidate(row);
  for (const row of cut.resolvers.server.sources) addCandidate(row);

  const effective = new Map<string, DevelopmentSsrCapturedTextV1>();

  for (const [key, rows] of candidates) {
    const unique = new Map(rows.map((row) => [`${row.sourceDigest}\u0000${row.source}`, row]));

    if (unique.size === 1) {
      effective.set(key, rows[0]!);
      continue;
    }

    const transformedRow = transformed.get(key);
    const originalDigest = originalPluginDigests.get(key);
    const originalRows = [...unique.values()].filter((row) => row.sourceDigest === originalDigest);
    const transformedRows = [...unique.values()].filter(
      (row) =>
        transformedRow !== undefined &&
        row.sourceDigest === transformedRow.sourceDigest &&
        row.source === transformedRow.source,
    );

    if (
      !transformedRow ||
      !originalDigest ||
      originalRows.length !== 1 ||
      transformedRows.length !== 1 ||
      unique.size !== 2 ||
      originalRows[0]!.source === transformedRow.source
    )
      throw new TypeError(
        `Development input cut contains conflicting source bytes without one verified plugin transform: ${rows[0]!.filename}`,
      );

    effective.set(key, transformedRows[0]!);
  }

  for (const [key, transformedRow] of transformed) {
    const current = effective.get(key);

    if (!current) effective.set(key, transformedRow);
    else if (
      current.sourceDigest !== transformedRow.sourceDigest ||
      current.source !== transformedRow.source
    ) {
      if (current.sourceDigest !== originalPluginDigests.get(key))
        throw new TypeError(
          `Verified plugin transform does not begin at the retained raw source: ${current.filename}`,
        );

      effective.set(key, transformedRow);
    }
  }

  for (const resolverSource of [
    ...cut.resolvers.browser.sources,
    ...cut.resolvers.server.sources,
  ]) {
    const selected = effective.get(capturedFilenameKey(root, resolverSource.filename));

    if (
      !selected ||
      selected.source !== resolverSource.source ||
      selected.sourceDigest !== resolverSource.sourceDigest
    )
      throw new TypeError(
        `Resolver source does not match the effective source after plugin transforms: ${resolverSource.filename}`,
      );
  }

  return immutableMap(effective);
}

function readDataArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);

  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  const length =
    lengthDescriptor && Object.hasOwn(lengthDescriptor, "value")
      ? lengthDescriptor.value
      : undefined;

  if (
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    Reflect.ownKeys(value).length !== length + 1
  )
    throw new TypeError(`${label} must be a dense data array without extra fields`);

  const entries: unknown[] = [];

  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value"))
      throw new TypeError(`${label}[${index}] must be an indexed own data field`);

    entries.push(descriptor.value);
  }

  return Object.freeze(entries);
}

function nonemptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${label} must be nonempty`);

  return value;
}

function readStringArray(value: unknown, label: string): readonly string[] {
  const result = readDataArray(value, label).map((item, index) =>
    nonemptyString(item, `${label}[${index}]`),
  );

  return Object.freeze(result);
}

function readPlainObject(value: unknown, label: string): Record<string, unknown> {
  const fields = readExactFields(value, [], label, Object.keys(jsonRecord(value, label)));

  return Object.freeze(Object.fromEntries(fields));
}

function isJsonValue(value: unknown): value is DevelopmentJsonValueV1 {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);

  if (typeof value !== "object") return false;

  return Object.values(value).every(isJsonValue);
}

function snapshotJsonValue(value: unknown, label: string): DevelopmentJsonValueV1 {
  const snapshot = snapshotJsonData(value, label);

  if (!isJsonValue(snapshot)) throw new TypeError(`${label} must be JSON data`);

  return snapshot;
}

function isJsonObject(value: DevelopmentJsonValueV1): value is DevelopmentJsonObjectV1 {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function snapshotJsonObject(value: unknown, label: string): DevelopmentJsonObjectV1 {
  const snapshot = snapshotJsonValue(value, label);

  if (!isJsonObject(snapshot)) throw new TypeError(`${label} must be a JSON object`);

  return snapshot;
}

function readObjectArray(value: unknown, label: string): readonly DevelopmentJsonObjectV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) =>
      snapshotJsonObject(item, `${label}[${index}]`),
    ),
  );
}

function capturedPathApi(path: string): typeof posix | typeof win32 {
  if (
    /^[A-Za-z]:[\\/]/u.test(path) ||
    path.startsWith("\\\\") ||
    /^\/\/[^/]+\/[^/]+(?:\/|$)/u.test(path)
  )
    return win32;

  return posix;
}

function assertCanonicalAbsoluteFilename(value: string, label: string): string {
  const path = capturedPathApi(value);
  const normalized = path.normalize(value);
  const slashNormalized = normalized.replaceAll("\\", "/");

  if (!path.isAbsolute(value) || (value !== normalized && value !== slashNormalized))
    throw new TypeError(`${label} must be a canonical absolute path`);

  return value;
}

function assertRelativeFilename(value: string, label: string): string {
  if (
    value.length === 0 ||
    value.startsWith("/") ||
    value.startsWith("\\") ||
    value.includes("\\") ||
    value.includes(":") ||
    value.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  )
    throw new TypeError(`${label} must be a canonical project-relative filename`);

  return value;
}

function bareDigest(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/u.test(value))
    throw new TypeError(`${label} must be lowercase SHA-256 hex`);

  return value;
}

function sourceDigest(source: string): string {
  return `sha256-${createHash("sha256").update(source, "utf8").digest("hex")}`;
}

function jsonDigest(value: unknown, label: string): string {
  const serialized = JSON.stringify(value);

  if (typeof serialized !== "string") throw new TypeError(`${label} must serialize as JSON`);

  return `sha256-${createHash("sha256").update(serialized, "utf8").digest("hex")}`;
}

function snapshotEncodedBytes(
  value: unknown,
  label: string,
  expectedText?: string,
): DevelopmentSsrEncodedBytesV1 {
  const fields = readExactFields(value, ["encoding", "value", "sha256"], label);

  if (fields.get("encoding") !== "base64") throw new TypeError(`${label}.encoding must be base64`);

  const encoded = fields.get("value");
  const digest = readPrefixedDigest(fields.get("sha256"), `${label}.sha256`);

  if (
    typeof encoded !== "string" ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)
  )
    throw new TypeError(`${label}.value must be canonical padded base64`);

  const bytes = Buffer.from(encoded, "base64");

  if (bytes.toString("base64") !== encoded)
    throw new TypeError(`${label}.value has noncanonical base64 padding bits`);

  const actualDigest = createHash("sha256").update(bytes).digest("hex");

  if (`sha256-${actualDigest}` !== digest)
    throw new TypeError(`${label}.sha256 differs from its decoded bytes`);

  if (expectedText !== undefined) {
    const decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

    if (decoded !== expectedText)
      throw new TypeError(`${label} does not encode its captured UTF-8 source`);
  }

  return Object.freeze({ encoding: "base64", value: encoded, sha256: digest });
}

function snapshotCapturedText(value: unknown, label: string): DevelopmentSsrCapturedTextV1 {
  const fields = readExactFields(value, ["filename", "source", "sourceDigest", "bytes"], label);
  const filename = assertCapturedFilename(fields.get("filename"), `${label}.filename`);
  const source = fields.get("source");

  if (typeof source !== "string") throw new TypeError(`${label}.source must be a string`);

  const digest = fields.get("sourceDigest");

  if (digest !== sourceDigest(source))
    throw new TypeError(`${label}.sourceDigest differs from its UTF-8 source`);

  const bytes = snapshotEncodedBytes(fields.get("bytes"), `${label}.bytes`, source);

  return Object.freeze({ filename, source, sourceDigest: digest, bytes });
}

function snapshotCapturedTextArray(
  value: unknown,
  label: string,
): readonly DevelopmentSsrCapturedTextV1[] {
  const rows = readDataArray(value, label).map((item, index) =>
    snapshotCapturedText(item, `${label}[${index}]`),
  );
  const names = new Set(rows.map((row) => row.filename));

  if (names.size !== rows.length) throw new TypeError(`${label} repeats a filename`);

  return Object.freeze(rows);
}

function snapshotCapturedManifest(value: unknown, label: string): DevelopmentSsrCapturedManifestV1 {
  const fields = readExactFields(
    value,
    ["filename", "source", "sourceDigest", "bytes", "exportsPresent", "importsPresent"],
    label,
    ["packageName"],
  );
  const text = snapshotCapturedText(
    {
      filename: fields.get("filename"),
      source: fields.get("source"),
      sourceDigest: fields.get("sourceDigest"),
      bytes: fields.get("bytes"),
    },
    label,
  );
  const packageNameValue = fields.get("packageName");
  const packageName =
    packageNameValue === undefined
      ? undefined
      : nonemptyString(packageNameValue, `${label}.packageName`);
  const exportsPresent = fields.get("exportsPresent");
  const importsPresent = fields.get("importsPresent");

  if (typeof exportsPresent !== "boolean" || typeof importsPresent !== "boolean")
    throw new TypeError(`${label} exportsPresent/importsPresent must be booleans`);

  return Object.freeze({
    ...text,
    ...(packageName === undefined ? {} : { packageName }),
    exportsPresent,
    importsPresent,
  });
}

function snapshotCapturedManifestArray(
  value: unknown,
  label: string,
): readonly DevelopmentSsrCapturedManifestV1[] {
  const rows = readDataArray(value, label).map((item, index) =>
    snapshotCapturedManifest(item, `${label}[${index}]`),
  );
  const names = new Set(rows.map((row) => row.filename));

  if (names.size !== rows.length) throw new TypeError(`${label} repeats a filename`);

  return Object.freeze(rows);
}

function snapshotProjectRoot(
  value: unknown,
  label: string,
): { readonly physical: string; readonly logical: string } {
  const fields = readExactFields(value, ["physical", "logical"], label);
  const physical = assertCanonicalAbsoluteFilename(
    nonemptyString(fields.get("physical"), `${label}.physical`),
    `${label}.physical`,
  );

  if (fields.get("logical") !== ".")
    throw new TypeError(`${label}.logical must be the project root`);

  return Object.freeze({ physical, logical: "." });
}

function snapshotSettings(
  value: unknown,
  label: string,
): DevelopmentSsrInputCutV1["configuration"]["settings"] {
  const fields = readExactFields(
    value,
    [
      "allowUnsafeHTML",
      "allowUnsafeEmbed",
      "mountURL",
      "channelDefaults",
      "resolutionOverrides",
      "pluginOrder",
    ],
    label,
    ["target", "serverDataBinding", "publicValues"],
  );
  const allowUnsafeHTML = fields.get("allowUnsafeHTML");
  const allowUnsafeEmbed = fields.get("allowUnsafeEmbed");
  const mountURL = nonemptyString(fields.get("mountURL"), `${label}.mountURL`);
  const channelDefaults = snapshotJsonObject(
    fields.get("channelDefaults"),
    `${label}.channelDefaults`,
  );
  const resolutionOverrides = snapshotJsonObject(
    fields.get("resolutionOverrides"),
    `${label}.resolutionOverrides`,
  );
  const pluginOrder = readStringArray(fields.get("pluginOrder"), `${label}.pluginOrder`);
  const target = fields.has("target")
    ? snapshotJsonValue(fields.get("target"), `${label}.target`)
    : undefined;
  const serverDataBindingValue = fields.get("serverDataBinding");
  const publicValuesValue = fields.get("publicValues");

  if (typeof allowUnsafeHTML !== "boolean" || typeof allowUnsafeEmbed !== "boolean")
    throw new TypeError(`${label} unsafe-HTML settings must be booleans`);

  const serverDataBinding =
    serverDataBindingValue === undefined
      ? undefined
      : nonemptyString(serverDataBindingValue, `${label}.serverDataBinding`);
  const publicValues =
    publicValuesValue === undefined
      ? undefined
      : snapshotJsonObject(publicValuesValue, `${label}.publicValues`);

  return Object.freeze({
    allowUnsafeHTML,
    allowUnsafeEmbed,
    mountURL,
    ...(target === undefined ? {} : { target }),
    channelDefaults,
    ...(serverDataBinding === undefined ? {} : { serverDataBinding }),
    resolutionOverrides,
    pluginOrder,
    ...(publicValues === undefined ? {} : { publicValues }),
  });
}

function snapshotInputCut(value: unknown): DevelopmentSsrInputCutV1 {
  const fields = readExactFields(
    value,
    [
      "version",
      "requestId",
      "projectRoot",
      "configuration",
      "authoredSources",
      "projectSources",
      "pluginInputs",
      "routes",
      "resolvers",
      "generation",
    ],
    "development SSR input cut",
  );
  const version = fields.get("version");

  if (version !== 1) throw new TypeError("development SSR input cut version is unsupported");

  const requestId = nonemptyString(fields.get("requestId"), "development SSR input cut.requestId");
  const projectRoot = snapshotProjectRoot(
    fields.get("projectRoot"),
    "development SSR input cut.projectRoot",
  );
  const configurationFields = readExactFields(
    fields.get("configuration"),
    ["files", "settings"],
    "input cut.configuration",
  );
  const configuration = Object.freeze({
    files: snapshotCapturedTextArray(
      configurationFields.get("files"),
      "input cut.configuration.files",
    ),
    settings: snapshotSettings(
      configurationFields.get("settings"),
      "input cut.configuration.settings",
    ),
  });
  const authoredSources = snapshotCapturedTextArray(
    fields.get("authoredSources"),
    "input cut.authoredSources",
  );
  const projectSources = snapshotCapturedTextArray(
    fields.get("projectSources"),
    "input cut.projectSources",
  );
  const pluginInputs = snapshotPluginInputs(fields.get("pluginInputs"), projectRoot.physical);
  const routes = snapshotInputRoutes(fields.get("routes"));
  const generation = snapshotGeneration(fields.get("generation"));
  const nativePolicy = resolveDevelopmentNativeTargetPolicy(configuration.settings.target);
  const resolvers = snapshotResolverCuts(
    fields.get("resolvers"),
    projectRoot.physical,
    nativePolicy,
    generation.emittedModuleAliases,
  );
  const browserOverrideValue = Object.hasOwn(configuration.settings.resolutionOverrides, "browser")
    ? snapshotJsonObject(
        configuration.settings.resolutionOverrides.browser,
        "input cut.configuration.settings.resolutionOverrides.browser",
      )
    : Object.freeze({});

  if (!isDeepStrictEqual(resolvers.browser.overrides, browserOverrideValue))
    throw new TypeError(
      "Browser resolver cut overrides differ from the selected configuration override domain",
    );

  for (const consumer of pluginInputs.observedConsumers) {
    if (
      consumer.pluginName !== undefined &&
      !configuration.settings.pluginOrder.includes(consumer.pluginName)
    )
      throw new TypeError(
        `Plugin capture consumer names an unselected plugin: ${consumer.pluginName}`,
      );
  }

  return Object.freeze({
    version: 1,
    requestId,
    projectRoot,
    configuration,
    authoredSources,
    projectSources,
    pluginInputs,
    routes,
    resolvers,
    generation,
  });
}

function snapshotDevelopmentHosting(value: unknown): DevelopmentSsrHostingRecordV1 {
  const source = snapshotJsonData(value, "development SSR Hosting record");
  const versionValue = readExactFields(
    source,
    ["version", "mode", "standaloneMountURL", "startupAsset", "assets"],
    "development SSR Hosting record",
    ["publicFiles"],
  );
  const version = versionValue.get("version");

  if ((version !== 1 && version !== 2) || versionValue.get("mode") !== "development")
    throw new TypeError("development SSR Hosting record must be V1 or V2 development data");

  const expectedKeys =
    version === 1
      ? ["version", "mode", "standaloneMountURL", "startupAsset", "assets"]
      : ["version", "mode", "standaloneMountURL", "startupAsset", "assets", "publicFiles"];

  if (!sameKeySet(versionValue, expectedKeys))
    throw new TypeError("development SSR Hosting fields differ from its version");

  const standaloneMountURL = nonemptyString(
    versionValue.get("standaloneMountURL"),
    "Hosting standaloneMountURL",
  );
  const startupAsset = nonemptyString(versionValue.get("startupAsset"), "Hosting startupAsset");
  const assets = Object.freeze(
    readDataArray(versionValue.get("assets"), "Hosting assets").map((item, index) => {
      const label = `Hosting assets[${index}]`;
      const fields = readExactFields(item, ["path", "sha256", "contentType"], label);
      const path = nonemptyString(fields.get("path"), `${label}.path`);
      const sha256 = fields.get("sha256");

      assertDigest(sha256, `${label}.sha256`);

      return Object.freeze({
        path,
        sha256,
        contentType: validateContentType(fields.get("contentType"), path),
      });
    }),
  );

  if (version === 1)
    return Object.freeze({
      version,
      mode: "development",
      standaloneMountURL,
      startupAsset,
      assets,
    });

  const publicMetadata = snapshotPublicFileMetadata(versionValue.get("publicFiles"));
  const publicFiles = Object.freeze(
    publicMetadata.map((file, index) => {
      const label = `Hosting publicFiles[${index}]`;

      assertDigest(file.sha256, `${label}.sha256`);

      return Object.freeze({
        relativePath: file.relativePath,
        urlPath: file.urlPath,
        sha256: file.sha256,
        contentType: validateContentType(file.contentType, file.urlPath, "public file"),
      });
    }),
  );

  return Object.freeze({
    version,
    mode: "development",
    standaloneMountURL,
    startupAsset,
    assets,
    publicFiles,
  });
}

function snapshotPluginInputs(
  value: unknown,
  projectRoot: string,
): DevelopmentSsrInputCutV1["pluginInputs"] {
  const label = "input cut.pluginInputs";
  const fields = readExactFields(
    value,
    [
      "files",
      "watch",
      "observedConsumers",
      "transformedSources",
      "imports",
      "projectBodies",
      "projections",
      "styles",
    ],
    label,
  );
  const fileValues = fields.get("files");

  const files = readDataArray(fileValues, `${label}.files`).map((item, index) => {
    const fileLabel = `${label}.files[${index}]`;
    const row = readExactFields(item, ["filename", "digest", "bytes"], fileLabel);
    const filename = assertCapturedFilename(row.get("filename"), `${fileLabel}.filename`);
    const digest = readPrefixedDigest(row.get("digest"), `${fileLabel}.digest`);
    const bytes = snapshotEncodedBytes(row.get("bytes"), `${fileLabel}.bytes`);

    if (bytes.sha256 !== digest)
      throw new TypeError(`${fileLabel}.digest differs from its captured bytes`);

    return Object.freeze({ filename, digest, bytes });
  });

  if (
    new Set(files.map((row) => capturedFilenameKey(projectRoot, row.filename))).size !==
    files.length
  )
    throw new TypeError(`${label}.files repeats a filename`);

  const watch = snapshotPluginWatches(fields.get("watch"), `${label}.watch`, projectRoot);
  const consumers = readPluginConsumers(
    fields.get("observedConsumers"),
    `${label}.observedConsumers`,
  );
  const filesByFilename = new Map(
    files.map((file) => [capturedFilenameKey(projectRoot, file.filename), file]),
  );

  for (const consumer of consumers) {
    const file = filesByFilename.get(capturedFilenameKey(projectRoot, consumer.filename));

    if (!file || consumer.digest !== file.digest)
      throw new TypeError(
        `${label}.observedConsumers row is detached from its original plugin input: ${consumer.filename}`,
      );
  }

  const transformedSources = snapshotCapturedTextArray(
    fields.get("transformedSources"),
    `${label}.transformedSources`,
  );

  assertPluginTransformChains(files, consumers, transformedSources, projectRoot);

  return Object.freeze({
    files: Object.freeze(files),
    watch,
    observedConsumers: consumers,
    transformedSources,
    imports: readObjectArray(fields.get("imports"), `${label}.imports`),
    projectBodies: readObjectArray(fields.get("projectBodies"), `${label}.projectBodies`),
    projections: readObjectArray(fields.get("projections"), `${label}.projections`),
    styles: readObjectArray(fields.get("styles"), `${label}.styles`),
  });
}

function snapshotPluginWatches(
  value: unknown,
  label: string,
  projectRoot: string,
): DevelopmentSsrInputCutV1["pluginInputs"]["watch"] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const rowLabel = `${label}[${index}]`;
      const candidate = readExactFields(item, ["kind"], rowLabel, ["file", "dir", "glob"]);
      const kind = candidate.get("kind");

      if (kind === "file") {
        const fields = readExactFields(item, ["kind", "file"], rowLabel);

        return Object.freeze({
          kind,
          file: assertAbsolutePluginWatchPath(fields.get("file"), `${rowLabel}.file`, projectRoot),
        });
      }

      if (kind === "directory") {
        const fields = readExactFields(item, ["kind", "dir"], rowLabel, ["glob"]);
        const glob = fields.get("glob");
        const dir = assertAbsolutePluginWatchPath(
          fields.get("dir"),
          `${rowLabel}.dir`,
          projectRoot,
        );

        if (!fields.has("glob")) return Object.freeze({ kind, dir });

        if (typeof glob !== "string")
          throw new TypeError(`${rowLabel}.glob must be a string when present`);

        return Object.freeze({ kind, dir, glob });
      }

      throw new TypeError(`${rowLabel}.kind is unsupported`);
    }),
  );
}

function assertAbsolutePluginWatchPath(value: unknown, label: string, projectRoot: string): string {
  const filename = nonemptyString(value, label);
  const rootPath = capturedPathApi(projectRoot);
  const filenamePath = capturedPathApi(filename);

  if (filenamePath !== rootPath) throw new TypeError(`${label} uses another path flavor`);

  const normalized = rootPath.normalize(filename);
  const slashNormalized = normalized.replaceAll("\\", "/");

  if (!rootPath.isAbsolute(filename) || (filename !== normalized && filename !== slashNormalized))
    throw new TypeError(`${label} must be a canonical absolute path`);

  return filename;
}

function readPluginConsumers(
  value: unknown,
  label: string,
): readonly DevelopmentSsrPluginCaptureUseV1[] {
  const kinds: readonly DevelopmentSsrPluginCaptureUseV1["kind"][] = [
    "authored-source",
    "plugin-project-source",
    "plugin-transform-source",
    "plugin-import",
    "builtin-import",
    "stylesheet-import",
    "markup-resource",
    "native-markup-style",
  ];
  const rows = readDataArray(value, label).map((item, index) => {
    const rowLabel = `${label}[${index}]`;
    const fields = readExactFields(item, ["version", "kind", "filename", "digest"], rowLabel, [
      "pluginName",
      "importer",
      "specifier",
      "inputDigest",
      "outputDigest",
      "outcome",
    ]);
    const version = fields.get("version");
    const kind = fields.get("kind");

    const parsedKind = kinds.find((candidate) => candidate === kind);

    if (version !== 1 || parsedKind === undefined)
      throw new TypeError(`${rowLabel} has an unsupported consumer version or kind`);

    const pluginName = fields.has("pluginName")
      ? nonemptyString(fields.get("pluginName"), `${rowLabel}.pluginName`)
      : undefined;
    const importer = fields.has("importer")
      ? nonemptyString(fields.get("importer"), `${rowLabel}.importer`)
      : undefined;
    const specifier = fields.has("specifier")
      ? nonemptyString(fields.get("specifier"), `${rowLabel}.specifier`)
      : undefined;
    const filename = assertCapturedFilename(fields.get("filename"), `${rowLabel}.filename`);
    const digest = readPrefixedDigest(fields.get("digest"), `${rowLabel}.digest`);
    const inputDigestValue = fields.get("inputDigest");
    const outputDigestValue = fields.get("outputDigest");
    const outcomeValue = fields.get("outcome");

    if (parsedKind === "plugin-transform-source") {
      if (
        pluginName === undefined ||
        importer !== filename ||
        specifier !== undefined ||
        typeof inputDigestValue !== "string" ||
        !/^[0-9a-f]{64}$/u.test(inputDigestValue) ||
        (outcomeValue !== "returned" && outcomeValue !== "no-result" && outcomeValue !== "threw") ||
        (outcomeValue === "returned"
          ? typeof outputDigestValue !== "string" || !/^[0-9a-f]{64}$/u.test(outputDigestValue)
          : outputDigestValue !== undefined)
      )
        throw new TypeError(
          `${rowLabel} does not retain the exact plugin transform input/output outcome`,
        );

      const outputDigest = typeof outputDigestValue === "string" ? outputDigestValue : undefined;

      return Object.freeze({
        version: 1 as const,
        kind: parsedKind,
        filename,
        digest,
        pluginName,
        importer,
        inputDigest: inputDigestValue,
        ...(outputDigest === undefined ? {} : { outputDigest }),
        outcome: outcomeValue,
      });
    }

    if (
      inputDigestValue !== undefined ||
      outputDigestValue !== undefined ||
      outcomeValue !== undefined
    )
      throw new TypeError(
        `${rowLabel} carries transform-only fields for a different consumer kind`,
      );

    return Object.freeze({
      version: 1 as const,
      kind: parsedKind,
      filename,
      digest,
      ...(pluginName === undefined ? {} : { pluginName }),
      ...(importer === undefined ? {} : { importer }),
      ...(specifier === undefined ? {} : { specifier }),
    });
  });

  return Object.freeze(rows);
}

function assertPluginTransformChains(
  files: readonly DevelopmentSsrInputCutV1["pluginInputs"]["files"][number][],
  consumers: readonly DevelopmentSsrPluginCaptureUseV1[],
  transformedSources: readonly DevelopmentSsrCapturedTextV1[],
  projectRoot: string,
): ReadonlyMap<string, DevelopmentSsrCapturedTextV1> {
  const originalDigests = new Map(
    files.map((file) => [
      capturedFilenameKey(projectRoot, file.filename),
      file.digest.slice("sha256-".length),
    ]),
  );
  const filenameByKey = new Map(
    files.map((file) => [capturedFilenameKey(projectRoot, file.filename), file.filename]),
  );
  const finalDigests = new Map<string, string>();
  const stopped = new Set<string>();

  for (const row of consumers) {
    if (row.kind !== "plugin-transform-source") continue;

    const key = capturedFilenameKey(projectRoot, row.filename);
    const originalDigest = originalDigests.get(key);
    const currentDigest = finalDigests.get(key) ?? originalDigest;

    if (
      originalDigest === undefined ||
      currentDigest === undefined ||
      stopped.has(key) ||
      row.digest !== `sha256-${originalDigest}` ||
      row.inputDigest !== currentDigest
    )
      throw new TypeError(
        `Plugin transform evidence is out of order or detached from its captured input: ${row.filename}`,
      );

    if (row.outcome === "returned") {
      if (row.outputDigest === undefined)
        throw new TypeError(`Returned plugin transform omitted its output digest: ${row.filename}`);

      finalDigests.set(key, row.outputDigest);
    } else {
      if (row.outputDigest !== undefined)
        throw new TypeError(`Non-returning plugin transform has an output digest: ${row.filename}`);

      if (row.outcome === "threw") stopped.add(key);
    }
  }

  const outputRows = new Map<string, DevelopmentSsrCapturedTextV1>();

  for (const source of transformedSources) {
    const key = capturedFilenameKey(projectRoot, source.filename);

    if (outputRows.has(key))
      throw new TypeError(
        `Plugin transform outputs repeat a captured filename: ${source.filename}`,
      );

    outputRows.set(key, source);
  }

  for (const [key, source] of outputRows) {
    const originalDigest = originalDigests.get(key);
    const finalDigest = finalDigests.get(key) ?? originalDigest;

    if (originalDigest === undefined || finalDigest !== source.sourceDigest.slice("sha256-".length))
      throw new TypeError(
        `Plugin transform output does not match its ordered original-to-final digest chain: ${source.filename}`,
      );
  }

  for (const key of finalDigests.keys())
    if (!outputRows.has(key))
      throw new TypeError(
        `Plugin transform chain has no retained final source: ${filenameByKey.get(key) ?? key}`,
      );

  return immutableMap(outputRows);
}

function snapshotInputRoutes(value: unknown): DevelopmentSsrInputCutV1["routes"] {
  const label = "input cut.routes";
  const fields = readExactFields(
    value,
    [
      "manifest",
      "compositions",
      "plans",
      "requestSource",
      "requestArtifacts",
      "routeLoadSources",
      "routeLoadArtifacts",
      "stylePopulation",
      "markupResources",
      "publicFiles",
    ],
    label,
  );
  const publicValues = fields.get("publicFiles");

  const publicFiles = readDataArray(publicValues, `${label}.publicFiles`).map((item, index) => {
    const itemLabel = `${label}.publicFiles[${index}]`;
    const row = readExactFields(item, ["urlPath", "bytes"], itemLabel);
    const urlPath = nonemptyString(row.get("urlPath"), `${itemLabel}.urlPath`);
    const bytes = snapshotEncodedBytes(row.get("bytes"), `${itemLabel}.bytes`);

    return Object.freeze({ urlPath, bytes });
  });

  return Object.freeze({
    manifest: snapshotRouteManifest(fields.get("manifest"), `${label}.manifest`),
    compositions: snapshotCompositions(fields.get("compositions"), `${label}.compositions`),
    plans: Object.freeze(
      readDataArray(fields.get("plans"), `${label}.plans`).map((item, index) =>
        snapshotPrimaryPlan(item, `${label}.plans[${index}]`),
      ),
    ),
    requestSource: snapshotCapturedText(fields.get("requestSource"), `${label}.requestSource`),
    requestArtifacts: snapshotCapturedTextArray(
      fields.get("requestArtifacts"),
      `${label}.requestArtifacts`,
    ),
    routeLoadSources: snapshotRouteLoadSources(
      fields.get("routeLoadSources"),
      `${label}.routeLoadSources`,
    ),
    routeLoadArtifacts: snapshotCapturedTextArray(
      fields.get("routeLoadArtifacts"),
      `${label}.routeLoadArtifacts`,
    ),
    stylePopulation: readObjectArray(fields.get("stylePopulation"), `${label}.stylePopulation`),
    markupResources: readObjectArray(fields.get("markupResources"), `${label}.markupResources`),
    publicFiles: Object.freeze(publicFiles),
  });
}

function snapshotResolverCuts(
  value: unknown,
  projectRoot: string,
  policy: DevelopmentNativeTargetPolicyV1,
  generatedImports: readonly (readonly [string, string])[],
): DevelopmentSsrInputCutV1["resolvers"] {
  const fields = readExactFields(value, ["browser", "server"], "input cut.resolvers");
  const browser = snapshotBrowserResolverCut(
    fields.get("browser"),
    projectRoot,
    policy,
    generatedImports,
  );
  const server = snapshotServerResolverCut(
    fields.get("server"),
    projectRoot,
    policy,
    generatedImports,
  );

  return Object.freeze({ browser, server });
}

function snapshotBrowserResolverCut(
  value: unknown,
  projectRoot: string,
  policy: DevelopmentNativeTargetPolicyV1,
  generatedImports: readonly (readonly [string, string])[],
): DevelopmentSsrBrowserResolverCutV1 {
  const label = "input cut.resolvers.browser";
  const fields = readExactFields(
    value,
    ["target", "mode", "activeConditions", "overrides", "sources", "manifests", "edges"],
    label,
  );

  if (fields.get("target") !== "browser" || fields.get("mode") !== "development")
    throw new TypeError(`${label} must retain the browser development resolver`);

  const activeConditions = readStringArray(
    fields.get("activeConditions"),
    `${label}.activeConditions`,
  );
  const overrides = snapshotJsonObject(fields.get("overrides"), `${label}.overrides`);
  const sources = snapshotCapturedTextArray(fields.get("sources"), `${label}.sources`);
  const manifests = snapshotCapturedManifestArray(fields.get("manifests"), `${label}.manifests`);
  const graphAliases = absoluteCapturedAliases(projectRoot, generatedImports);
  const graph = readDevelopmentOrdinaryResolverGraphV2(
    {
      version: 2,
      kind: "module-resolution-graph",
      rootMapping: {
        constructorRoot: capturedPathApi(projectRoot).resolve(projectRoot).replaceAll("\\", "/"),
        logicalRoot: ".",
      },
      mode: "development",
      effectiveConditions: activeConditions,
      overrides,
      sources: sources.map((row) => ({
        filename: absoluteCapturedFilename(projectRoot, row.filename),
        source: row.source,
        digest: row.sourceDigest,
      })),
      manifests: manifests.map((row) => ({
        filename: absoluteCapturedFilename(projectRoot, row.filename),
        source: row.source,
        digest: row.sourceDigest,
        ...(row.packageName === undefined ? {} : { packageName: row.packageName }),
        exportsPresent: row.exportsPresent,
        importsPresent: row.importsPresent,
      })),
      edges: fields.get("edges"),
    },
    "resume",
    {
      constructorPath: capturedPathApi(projectRoot).resolve(projectRoot).replaceAll("\\", "/"),
      logicalPath: ".",
    },
    policy,
    graphAliases,
  );

  return Object.freeze({
    target: "browser",
    mode: "development",
    activeConditions,
    overrides,
    sources,
    manifests,
    edges: graph.edges,
  });
}

function snapshotServerResolverCut(
  value: unknown,
  projectRoot: string,
  policy: DevelopmentNativeTargetPolicyV1,
  generatedImports: readonly (readonly [string, string])[],
): DevelopmentSsrServerResolverCutV1 {
  const label = "input cut.resolvers.server";
  const fields = readExactFields(
    value,
    [
      "target",
      "mode",
      "activeConditions",
      "overrides",
      "sources",
      "manifests",
      "edges",
      "nativePolicy",
    ],
    label,
  );

  if (fields.get("target") !== "server" || fields.get("mode") !== "development")
    throw new TypeError(`${label} must retain the native development resolver`);

  const overrides = snapshotJsonObject(fields.get("overrides"), `${label}.overrides`);

  if (Object.keys(overrides).length !== 0) throw new TypeError(`${label}.overrides must be empty`);
  const activeConditions = readStringArray(
    fields.get("activeConditions"),
    `${label}.activeConditions`,
  );
  const sources = snapshotCapturedTextArray(fields.get("sources"), `${label}.sources`);
  const manifests = snapshotCapturedManifestArray(fields.get("manifests"), `${label}.manifests`);
  const nativePolicy = snapshotNativePolicyProjection(
    fields.get("nativePolicy"),
    `${label}.nativePolicy`,
  );
  const root = capturedPathApi(projectRoot).resolve(projectRoot).replaceAll("\\", "/");
  const graphAliases = absoluteCapturedAliases(projectRoot, generatedImports);
  const graph = readDevelopmentNativeResolverGraphV2(
    {
      version: 2,
      target: "server",
      mode: "development",
      policy: nativePolicy,
      conditions: activeConditions,
      overrides,
      sources: sources.map((row) => ({
        filename: absoluteCapturedFilename(projectRoot, row.filename),
        source: row.source,
        digest: row.sourceDigest,
      })),
      manifests: manifests.map((row) => ({
        filename: absoluteCapturedFilename(projectRoot, row.filename),
        source: row.source,
        digest: row.sourceDigest,
        ...(row.packageName === undefined ? {} : { packageName: row.packageName }),
        exportsPresent: row.exportsPresent,
        importsPresent: row.importsPresent,
      })),
      edges: fields.get("edges"),
    },
    { constructorPath: root, logicalPath: "." },
    policy,
    graphAliases,
  );

  return Object.freeze({
    target: "server",
    mode: "development",
    activeConditions,
    overrides: Object.freeze({}),
    sources,
    manifests,
    edges: graph.edges,
    nativePolicy,
  });
}

function snapshotNativePolicyProjection(
  value: unknown,
  label: string,
): DevelopmentSsrNativePolicyProjectionV1 {
  const fields = readExactFields(
    value,
    [
      "version",
      "binding",
      "moduleABI",
      "runtimeVersion",
      "conditions",
      "externalModules",
      "provenance",
    ],
    label,
  );
  const bindingFields = readExactFields(
    fields.get("binding"),
    ["version", "declaration", "descriptorIdentity", "descriptorRevision"],
    `${label}.binding`,
  );
  const declarationFields = readExactFields(
    bindingFields.get("declaration"),
    ["version", "runtime", "profile"],
    `${label}.binding.declaration`,
  );
  const version = fields.get("version");
  const moduleABI = fields.get("moduleABI");
  const runtimeVersion = nonemptyString(fields.get("runtimeVersion"), `${label}.runtimeVersion`);
  const conditions = readStringArray(fields.get("conditions"), `${label}.conditions`);
  const externalModules = readStringArray(
    fields.get("externalModules"),
    `${label}.externalModules`,
  );
  const provenance = nonemptyString(fields.get("provenance"), `${label}.provenance`);
  const bindingVersion = bindingFields.get("version");
  const descriptorIdentity = bindingFields.get("descriptorIdentity");
  const descriptorRevision = bindingFields.get("descriptorRevision");
  const declarationVersion = declarationFields.get("version");
  const runtime = declarationFields.get("runtime");
  const profile = declarationFields.get("profile");

  if (version !== 1 || bindingVersion !== 1 || descriptorRevision !== 1 || declarationVersion !== 1)
    throw new TypeError(`${label} has an unsupported policy version`);

  if (
    moduleABI === "node-captured-esm-v1" &&
    runtime === "node" &&
    profile === "fetch" &&
    descriptorIdentity === "hesperia.target/node-fetch/1"
  )
    return Object.freeze({
      version: 1,
      binding: Object.freeze({
        version: 1,
        declaration: Object.freeze({ version: 1, runtime: "node", profile: "fetch" }),
        descriptorIdentity,
        descriptorRevision: 1,
      }),
      moduleABI,
      runtimeVersion,
      conditions,
      externalModules,
      provenance,
    });

  if (
    moduleABI === "bun-captured-esm-v1" &&
    runtime === "bun" &&
    profile === "elysia" &&
    descriptorIdentity === "hesperia.target/bun-elysia/1"
  )
    return Object.freeze({
      version: 1,
      binding: Object.freeze({
        version: 1,
        declaration: Object.freeze({ version: 1, runtime: "bun", profile: "elysia" }),
        descriptorIdentity,
        descriptorRevision: 1,
      }),
      moduleABI,
      runtimeVersion,
      conditions,
      externalModules,
      provenance,
    });

  if (
    moduleABI === "bun-captured-esm-v1" &&
    runtime === "bun" &&
    profile === "hono" &&
    descriptorIdentity === "hesperia.target/bun-hono/1"
  )
    return Object.freeze({
      version: 1,
      binding: Object.freeze({
        version: 1,
        declaration: Object.freeze({ version: 1, runtime: "bun", profile: "hono" }),
        descriptorIdentity,
        descriptorRevision: 1,
      }),
      moduleABI,
      runtimeVersion,
      conditions,
      externalModules,
      provenance,
    });

  if (
    moduleABI === "bun-captured-esm-v1" &&
    runtime === "bun" &&
    profile === "h3" &&
    descriptorIdentity === "hesperia.target/bun-h3/1"
  )
    return Object.freeze({
      version: 1,
      binding: Object.freeze({
        version: 1,
        declaration: Object.freeze({ version: 1, runtime: "bun", profile: "h3" }),
        descriptorIdentity,
        descriptorRevision: 1,
      }),
      moduleABI,
      runtimeVersion,
      conditions,
      externalModules,
      provenance,
    });

  throw new TypeError(`${label} does not retain a supported descriptor/runtime/ABI correlation`);
}

function snapshotGeneration(value: unknown): DevelopmentSsrInputCutV1["generation"] {
  const fields = readExactFields(
    value,
    ["compilerOptions", "pluginOptions", "emittedModuleAliases"],
    "input cut.generation",
  );

  return Object.freeze({
    compilerOptions: snapshotJsonObject(
      fields.get("compilerOptions"),
      "input cut.generation.compilerOptions",
    ),
    pluginOptions: snapshotJsonObject(
      fields.get("pluginOptions"),
      "input cut.generation.pluginOptions",
    ),
    emittedModuleAliases: readStringTupleArray(
      fields.get("emittedModuleAliases"),
      "input cut.generation.emittedModuleAliases",
    ),
  });
}

function readStringTupleArray(
  value: unknown,
  label: string,
): readonly (readonly [string, string])[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const tupleValues = readDataArray(item, `${label}[${index}]`);

      if (tupleValues.length !== 2)
        throw new TypeError(`${label}[${index}] must be a two-string tuple`);

      const tuple: readonly [string, string] = Object.freeze([
        nonemptyString(tupleValues[0], `${label}[${index}][0]`),
        nonemptyString(tupleValues[1], `${label}[${index}][1]`),
      ]);

      return tuple;
    }),
  );
}

function snapshotRouteLoadSources(
  value: unknown,
  label: string,
): readonly DevelopmentSsrRouteLoadSourceV1[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);

  return Object.freeze(
    value.map((item, index) => {
      const itemLabel = `${label}[${index}]`;
      const fields = readExactFields(
        item,
        ["routeIds", "missingRouteIds", "sourceFilename", "candidateRouteIds"],
        itemLabel,
        ["sourceDigest"],
      );
      const sourceDigestValue = fields.get("sourceDigest");
      const sourceDigest =
        sourceDigestValue === undefined
          ? undefined
          : readPrefixedDigest(sourceDigestValue, `${itemLabel}.sourceDigest`);

      return Object.freeze({
        routeIds: readStringArray(fields.get("routeIds"), `${itemLabel}.routeIds`),
        missingRouteIds: readStringArray(
          fields.get("missingRouteIds"),
          `${itemLabel}.missingRouteIds`,
        ),
        sourceFilename: assertCapturedFilename(
          fields.get("sourceFilename"),
          `${itemLabel}.sourceFilename`,
        ),
        ...(sourceDigest === undefined ? {} : { sourceDigest }),
        candidateRouteIds: readStringArray(
          fields.get("candidateRouteIds"),
          `${itemLabel}.candidateRouteIds`,
        ),
      });
    }),
  );
}

function snapshotCheckedPair(value: unknown, projectRoot: string): DevelopmentSsrCheckedPairV1 {
  const fields = readExactFields(
    value,
    ["facts", "serverModules", "resumeModules"],
    "development SSR checked pair",
  );
  const factsFields = readExactFields(
    fields.get("facts"),
    ["version", "renderIdentity", "modules"],
    "checked pair facts",
  );

  if (factsFields.get("version") !== 1)
    throw new TypeError("checked render pair version is unsupported");

  const renderIdentity = nonemptyString(
    factsFields.get("renderIdentity"),
    "checked pair renderIdentity",
  );
  const moduleValues = readDataArray(factsFields.get("modules"), "checked pair modules");
  const modules = Object.freeze(
    moduleValues.map((item, index) => {
      const label = `checked pair modules[${index}]`;
      const row = readExactFields(
        item,
        ["filename", "sourceDigest", "semanticHash", "renderPlan", "server", "resume"],
        label,
      );
      const filename = assertCapturedFilename(row.get("filename"), `${label}.filename`);
      const sourceDigest = readPrefixedDigest(row.get("sourceDigest"), `${label}.sourceDigest`);
      const semanticHash = readPrefixedDigest(row.get("semanticHash"), `${label}.semanticHash`);
      const renderPlan = snapshotRenderPlan(row.get("renderPlan"), `${label}.renderPlan`);
      const server = snapshotCheckedEmission(row.get("server"), "server", `${label}.server`);
      const resume = snapshotCheckedEmission(row.get("resume"), "resume", `${label}.resume`);

      if (
        server.filename !== filename ||
        resume.filename !== filename ||
        server.sourceDigest !== sourceDigest ||
        resume.sourceDigest !== sourceDigest ||
        server.semanticHash !== semanticHash ||
        resume.semanticHash !== semanticHash ||
        renderPlan.moduleId !== filename ||
        !isDeepStrictEqual(renderPlan, server.renderPlan) ||
        !isDeepStrictEqual(renderPlan, resume.renderPlan) ||
        server.renderIdentity !== renderIdentity ||
        resume.renderIdentity !== renderIdentity
      )
        throw new TypeError(`${label} does not retain one exact paired source/emission identity`);

      return Object.freeze({ filename, sourceDigest, semanticHash, renderPlan, server, resume });
    }),
  );

  if (
    new Set(modules.map((module) => capturedFilenameKey(projectRoot, module.filename))).size !==
    modules.length
  )
    throw new TypeError("checked pair facts repeat a canonical module filename");

  const serverModules = snapshotCompilerModules(
    fields.get("serverModules"),
    "checked pair server modules",
  );
  const resumeModules = snapshotCompilerModules(
    fields.get("resumeModules"),
    "checked pair resume modules",
  );

  if (modules.length !== serverModules.length || modules.length !== resumeModules.length)
    throw new TypeError(
      "checked pair facts and actual server/resume emissions have different populations",
    );

  for (let index = 0; index < modules.length; index++) {
    const fact = modules[index]!;
    const serverModule = serverModules[index]!;
    const resumeModule = resumeModules[index]!;

    if (
      fact.filename !== serverModule.filename ||
      fact.filename !== resumeModule.filename ||
      fact.server.codeDigest !== sourceDigest(serverModule.code) ||
      fact.resume.codeDigest !== sourceDigest(resumeModule.code)
    )
      throw new TypeError(
        `checked pair actual emission bytes differ from their compiler digest: ${fact.filename}`,
      );
  }

  const facts: DevelopmentSsrCheckedRenderPairV1 = Object.freeze({
    version: 1,
    renderIdentity,
    modules,
  });

  return Object.freeze({ facts, serverModules, resumeModules });
}

function snapshotCheckedEmission<Target extends "server" | "resume">(
  value: unknown,
  target: Target,
  label: string,
): DevelopmentSsrCheckedRenderEmissionV1<Target> {
  const fields = readExactFields(
    value,
    [
      "version",
      "target",
      "renderIdentity",
      "runtimeModule",
      "filename",
      "sourceDigest",
      "semanticHash",
      "codeDigest",
      "renderPlan",
    ],
    label,
    ["nativeGraphBridgeSpecifier", "resumeExports"],
  );

  if (fields.get("version") !== 1 || fields.get("target") !== target)
    throw new TypeError(`${label} has an unsupported emission version or target`);

  const renderIdentity = nonemptyString(fields.get("renderIdentity"), `${label}.renderIdentity`);
  const runtimeModule = nonemptyString(fields.get("runtimeModule"), `${label}.runtimeModule`);
  const nativeGraphBridgeSpecifier = fields.has("nativeGraphBridgeSpecifier")
    ? nonemptyString(
        fields.get("nativeGraphBridgeSpecifier"),
        `${label}.nativeGraphBridgeSpecifier`,
      )
    : undefined;
  const filename = assertCapturedFilename(fields.get("filename"), `${label}.filename`);
  const sourceDigest = readPrefixedDigest(fields.get("sourceDigest"), `${label}.sourceDigest`);
  const semanticHash = readPrefixedDigest(fields.get("semanticHash"), `${label}.semanticHash`);
  const codeDigest = readPrefixedDigest(fields.get("codeDigest"), `${label}.codeDigest`);
  const renderPlan = snapshotRenderPlan(fields.get("renderPlan"), `${label}.renderPlan`);
  const resumeExportsValue = fields.get("resumeExports");
  const resumeExports =
    resumeExportsValue === undefined
      ? undefined
      : snapshotResumeExports(resumeExportsValue, `${label}.resumeExports`);

  if (target === "resume" && nativeGraphBridgeSpecifier !== undefined)
    throw new TypeError(`${label} cannot retain a native Graph bridge specifier`);

  if (renderPlan.moduleId !== filename || renderPlan.semanticHash !== semanticHash)
    throw new TypeError(`${label} render plan differs from its exact module or semantic identity`);

  return Object.freeze({
    version: 1,
    target,
    renderIdentity,
    runtimeModule,
    ...(nativeGraphBridgeSpecifier === undefined ? {} : { nativeGraphBridgeSpecifier }),
    filename,
    sourceDigest,
    semanticHash,
    codeDigest,
    renderPlan,
    ...(resumeExports === undefined ? {} : { resumeExports }),
  });
}

function snapshotResumeExports(value: unknown, label: string): DevelopmentSsrResumeExportsV1 {
  const fields = readExactFields(value, ["descriptors"], label, ["definitions"]);
  const definitions = fields.has("definitions")
    ? nonemptyString(fields.get("definitions"), `${label}.definitions`)
    : undefined;

  return Object.freeze({
    descriptors: nonemptyString(fields.get("descriptors"), `${label}.descriptors`),
    ...(definitions === undefined ? {} : { definitions }),
  });
}

function snapshotRenderPlan(value: unknown, label: string): DevelopmentSsrCompiledRenderPlanV1 {
  const fields = readExactFields(
    value,
    ["version", "moduleId", "semanticHash", "behavior", "components", "exports", "graphCreations"],
    label,
  );
  const version = fields.get("version");
  const behavior = fields.get("behavior");

  if (version !== 1 || typeof behavior !== "boolean")
    throw new TypeError(`${label} has an unsupported version or behavior flag`);

  const moduleId = nonemptyString(fields.get("moduleId"), `${label}.moduleId`);
  const semanticHash = readPrefixedDigest(fields.get("semanticHash"), `${label}.semanticHash`);
  const components = Object.freeze(
    readDataArray(fields.get("components"), `${label}.components`).map((item, index) => {
      const itemLabel = `${label}.components[${index}]`;
      const component = readExactFields(
        item,
        ["id", "behavior", "continuations", "operations"],
        itemLabel,
        ["name", "propsParameterStart", "authoredPropsParameterStart"],
      );
      const componentBehavior = component.get("behavior");
      const name = component.has("name")
        ? nonemptyString(component.get("name"), `${itemLabel}.name`)
        : undefined;
      const propsParameterStart = component.has("propsParameterStart")
        ? safeNonnegativeInteger(
            component.get("propsParameterStart"),
            `${itemLabel}.propsParameterStart`,
          )
        : undefined;
      const authoredPropsParameterStart = component.has("authoredPropsParameterStart")
        ? safeNonnegativeInteger(
            component.get("authoredPropsParameterStart"),
            `${itemLabel}.authoredPropsParameterStart`,
          )
        : undefined;

      if (typeof componentBehavior !== "boolean")
        throw new TypeError(`${itemLabel}.behavior must be a boolean`);

      const continuations = Object.freeze(
        readDataArray(component.get("continuations"), `${itemLabel}.continuations`).map(
          (continuationValue, continuationIndex) => {
            const continuationLabel = `${itemLabel}.continuations[${continuationIndex}]`;
            const continuation = readExactFields(
              continuationValue,
              ["id", "kind", "captures"],
              continuationLabel,
            );
            const kind = continuation.get("kind");

            if (kind !== "render" && kind !== "effect")
              throw new TypeError(`${continuationLabel}.kind is invalid`);

            const captures = Object.freeze(
              readDataArray(continuation.get("captures"), `${continuationLabel}.captures`).map(
                (captureValue, captureIndex) => {
                  const captureLabel = `${continuationLabel}.captures[${captureIndex}]`;
                  const capture = readExactFields(
                    captureValue,
                    ["id", "name", "kind", "mutable"],
                    captureLabel,
                  );
                  const captureKind = capture.get("kind");
                  const mutable = capture.get("mutable");

                  if (
                    (captureKind !== "value" &&
                      captureKind !== "state" &&
                      captureKind !== "props") ||
                    typeof mutable !== "boolean"
                  )
                    throw new TypeError(
                      `${captureLabel} has an invalid capture kind or mutability`,
                    );

                  return Object.freeze({
                    id: nonemptyString(capture.get("id"), `${captureLabel}.id`),
                    name: nonemptyString(capture.get("name"), `${captureLabel}.name`),
                    kind: captureKind,
                    mutable,
                  });
                },
              ),
            );

            return Object.freeze({
              id: nonemptyString(continuation.get("id"), `${continuationLabel}.id`),
              kind,
              captures,
            });
          },
        ),
      );
      const operations = Object.freeze(
        readDataArray(component.get("operations"), `${itemLabel}.operations`).map(
          (operationValue, operationIndex) => {
            const operationLabel = `${itemLabel}.operations[${operationIndex}]`;
            const operation = readExactFields(operationValue, ["id", "kind"], operationLabel);
            const operationKind = operation.get("kind");
            const operationKinds: readonly DevelopmentSsrCompiledRenderComponentV1["operations"][number]["kind"][] =
              [
                "element",
                "fragment",
                "text",
                "dynamic-child",
                "component",
                "await-child",
                "raw-html",
                "conditional",
                "list",
              ];

            if (
              typeof operationKind !== "string" ||
              !operationKinds.some((candidate) => candidate === operationKind)
            )
              throw new TypeError(`${operationLabel}.kind is invalid`);

            return Object.freeze({
              id: nonemptyString(operation.get("id"), `${operationLabel}.id`),
              kind: operationKind as DevelopmentSsrCompiledRenderComponentV1["operations"][number]["kind"],
            });
          },
        ),
      );

      return Object.freeze({
        id: nonemptyString(component.get("id"), `${itemLabel}.id`),
        ...(name === undefined ? {} : { name }),
        behavior: componentBehavior,
        continuations,
        ...(propsParameterStart === undefined ? {} : { propsParameterStart }),
        ...(authoredPropsParameterStart === undefined ? {} : { authoredPropsParameterStart }),
        operations,
      });
    }),
  );
  const exports = Object.freeze(
    readDataArray(fields.get("exports"), `${label}.exports`).map((item, index) => {
      const exportLabel = `${label}.exports[${index}]`;
      const row = readExactFields(item, ["exported", "componentId"], exportLabel);

      return Object.freeze({
        exported: nonemptyString(row.get("exported"), `${exportLabel}.exported`),
        componentId: nonemptyString(row.get("componentId"), `${exportLabel}.componentId`),
      });
    }),
  );
  const graphCreations = Object.freeze(
    readDataArray(fields.get("graphCreations"), `${label}.graphCreations`).map((item, index) => {
      const graphLabel = `${label}.graphCreations[${index}]`;
      const row = readExactFields(item, ["id", "qualification"], graphLabel, ["reason"]);
      const qualification = row.get("qualification");
      const reason = row.get("reason");

      if (qualification !== "recorded" && qualification !== "unresolved")
        throw new TypeError(`${graphLabel}.qualification is invalid`);

      if (
        reason !== undefined &&
        reason !== "argument-shape" &&
        reason !== "opaque-options" &&
        reason !== "accessor-options" &&
        reason !== "prototype-options"
      )
        throw new TypeError(`${graphLabel}.reason is invalid`);

      if ((qualification === "recorded") !== (reason === undefined))
        throw new TypeError(`${graphLabel} reason does not match its qualification`);

      return Object.freeze({
        id: nonemptyString(row.get("id"), `${graphLabel}.id`),
        qualification,
        ...(reason === undefined ? {} : { reason }),
      });
    }),
  );

  if (behavior !== components.some((component) => component.behavior))
    throw new TypeError(`${label}.behavior differs from its component behavior population`);

  return Object.freeze({
    version: 1,
    moduleId,
    semanticHash,
    behavior,
    components,
    exports,
    graphCreations,
  });
}

function safeNonnegativeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new TypeError(`${label} must be a nonnegative safe integer`);

  return value;
}

function snapshotCompilerModules(
  value: unknown,
  label: string,
): readonly DevelopmentSsrCompilerModuleV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const rowLabel = `${label}[${index}]`;
      const fields = readExactFields(item, ["filename", "code"], rowLabel);
      const code = fields.get("code");

      if (typeof code !== "string") throw new TypeError(`${rowLabel}.code must be a string`);

      return Object.freeze({
        filename: assertCapturedFilename(fields.get("filename"), `${rowLabel}.filename`),
        code,
      });
    }),
  );
}

function snapshotFinalSession(value: unknown, projectRoot: string): DevelopmentSsrFinalSessionV1 {
  const fields = readExactFields(
    value,
    ["inputs", "rootModules", "analysisFilenames", "generatedModules", "generatedImports"],
    "development SSR final session",
  );
  const inputs = readCheckedSourceRows(fields.get("inputs"), "final session inputs");
  const rootModules = readCheckedRootModuleRows(
    fields.get("rootModules"),
    "final session root modules",
  );
  const analysisFilenames = readStringArray(
    fields.get("analysisFilenames"),
    "final session analysis filenames",
  ).map((filename) => assertCapturedFilename(filename, "final session analysis filename"));
  const generatedModules = Object.freeze(
    readDataArray(fields.get("generatedModules"), "final session generated modules").map(
      (item, index) => {
        const label = `final session generated modules[${index}]`;
        const row = readExactFields(item, ["filename", "source", "digest"], label);
        const source = row.get("source");

        if (typeof source !== "string" || row.get("digest") !== sourceDigest(source))
          throw new TypeError(`${label} digest differs from its actual generated source`);

        return Object.freeze({
          filename: assertCapturedFilename(row.get("filename"), `${label}.filename`),
          source,
          digest: sourceDigest(source),
        });
      },
    ),
  );
  const generatedImports = readStringTupleArray(
    fields.get("generatedImports"),
    "final session generated imports",
  );

  if (
    new Set(analysisFilenames.map((filename) => capturedFilenameKey(projectRoot, filename)))
      .size !== analysisFilenames.length ||
    new Set(generatedModules.map((item) => capturedFilenameKey(projectRoot, item.filename)))
      .size !== generatedModules.length
  )
    throw new TypeError(
      "final session analysis and generated source inventories contain duplicate filenames",
    );

  return Object.freeze({
    inputs,
    rootModules,
    analysisFilenames: Object.freeze(analysisFilenames),
    generatedModules,
    generatedImports,
  });
}

function readCheckedSourceRows(
  value: unknown,
  label: string,
): readonly DevelopmentSsrCheckedSourceV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const rowLabel = `${label}[${index}]`;
      const fields = readExactFields(item, ["filename", "digest", "source"], rowLabel);
      const source = fields.get("source");

      if (typeof source !== "string" || fields.get("digest") !== sourceDigest(source))
        throw new TypeError(`${rowLabel} digest differs from its checked source`);

      return Object.freeze({
        filename: assertCapturedFilename(fields.get("filename"), `${rowLabel}.filename`),
        digest: sourceDigest(source),
        source,
      });
    }),
  );
}

function readCheckedRootModuleRows(
  value: unknown,
  label: string,
): readonly DevelopmentSsrCheckedRootModuleV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const rowLabel = `${label}[${index}]`;
      const fields = readExactFields(item, ["filename", "digest"], rowLabel);

      return Object.freeze({
        filename: assertCapturedFilename(fields.get("filename"), `${rowLabel}.filename`),
        digest: readPrefixedDigest(fields.get("digest"), `${rowLabel}.digest`),
      });
    }),
  );
}

function snapshotPrimary(value: unknown): DevelopmentSsrPrimaryV1 {
  const fields = readExactFields(
    value,
    [
      "manifest",
      "compositions",
      "requestSource",
      "requestArtifacts",
      "routeLoadArtifacts",
      "routeLoadSources",
      "plans",
    ],
    "development SSR primary source capture",
  );
  const compositions = snapshotCompositions(fields.get("compositions"), "primary compositions");
  const plans = Object.freeze(
    readDataArray(fields.get("plans"), "primary plans").map((item, index) =>
      snapshotPrimaryPlan(item, `primary plans[${index}]`),
    ),
  );

  if (
    new Set(
      compositions.map((item) => developmentSsrRouteIdentity(item.view ?? "page", item.routeId)),
    ).size !== compositions.length ||
    new Set(plans.map((item) => developmentSsrRouteIdentity(item.view ?? "page", item.routeId)))
      .size !== plans.length
  )
    throw new TypeError(
      "primary compositions and route plans contain duplicate route-view identities",
    );

  return Object.freeze({
    manifest: snapshotRouteManifest(fields.get("manifest"), "primary route manifest"),
    compositions,
    requestSource: snapshotCapturedText(fields.get("requestSource"), "primary request source"),
    requestArtifacts: snapshotCapturedTextArray(
      fields.get("requestArtifacts"),
      "primary request artifacts",
    ),
    routeLoadArtifacts: snapshotCapturedTextArray(
      fields.get("routeLoadArtifacts"),
      "primary route-load artifacts",
    ),
    routeLoadSources: snapshotRouteLoadSources(
      fields.get("routeLoadSources"),
      "primary route-load sources",
    ),
    plans,
  });
}

function snapshotCompositions(
  value: unknown,
  label: string,
): readonly DevelopmentSsrCompositionV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const itemLabel = label + "[" + index + "]";
      const fields = readExactFields(
        item,
        [
          "filename",
          "source",
          "sourceDigest",
          "bytes",
          "routeId",
          "application",
          "layouts",
          "page",
        ],
        itemLabel,
        ["loading", "view", "errors"],
      );
      const text = snapshotCapturedText(
        {
          filename: fields.get("filename"),
          source: fields.get("source"),
          sourceDigest: fields.get("sourceDigest"),
          bytes: fields.get("bytes"),
        },
        itemLabel,
      );
      const layouts = Object.freeze(
        readDataArray(fields.get("layouts"), itemLabel + ".layouts").map(
          (layoutValue, layoutIndex) => {
            const layoutLabel = itemLabel + ".layouts[" + layoutIndex + "]";
            const layout = readExactFields(layoutValue, ["routeNodeId", "filename"], layoutLabel);

            return Object.freeze({
              routeNodeId: nonemptyString(layout.get("routeNodeId"), layoutLabel + ".routeNodeId"),
              filename: assertCapturedFilename(layout.get("filename"), layoutLabel + ".filename"),
            });
          },
        ),
      );
      const page = snapshotCompositionNode(fields.get("page"), itemLabel + ".page");
      const loading = fields.has("loading")
        ? snapshotCompositionNode(fields.get("loading"), itemLabel + ".loading")
        : undefined;
      const view = fields.has("view")
        ? developmentSsrRouteView(fields.get("view"), itemLabel + ".view")
        : "page";
      const errors = fields.has("errors")
        ? snapshotCompositionErrors(fields.get("errors"), itemLabel + ".errors")
        : undefined;

      return Object.freeze({
        ...text,
        routeId: nonemptyString(fields.get("routeId"), itemLabel + ".routeId"),
        view,
        application: assertCapturedFilename(fields.get("application"), itemLabel + ".application"),
        layouts,
        page,
        ...(loading === undefined ? {} : { loading }),
        ...(errors === undefined ? {} : { errors }),
      });
    }),
  );
}

function snapshotCompositionNode(
  value: unknown,
  label: string,
): { readonly routeNodeId: string; readonly filename: string } {
  const fields = readExactFields(value, ["routeNodeId", "filename"], label);

  return Object.freeze({
    routeNodeId: nonemptyString(fields.get("routeNodeId"), label + ".routeNodeId"),
    filename: assertCapturedFilename(fields.get("filename"), label + ".filename"),
  });
}

function snapshotCompositionErrors(
  value: unknown,
  label: string,
): readonly {
  readonly routeNodeId: string;
  readonly filename: string;
  readonly styleCompositionId?: string;
}[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const itemLabel = label + "[" + index + "]";
      const fields = readExactFields(item, ["routeNodeId", "filename"], itemLabel, [
        "styleCompositionId",
      ]);
      const styleCompositionId = fields.has("styleCompositionId")
        ? nonemptyString(fields.get("styleCompositionId"), itemLabel + ".styleCompositionId")
        : undefined;

      return Object.freeze({
        routeNodeId: nonemptyString(fields.get("routeNodeId"), itemLabel + ".routeNodeId"),
        filename: assertCapturedFilename(fields.get("filename"), itemLabel + ".filename"),
        ...(styleCompositionId === undefined ? {} : { styleCompositionId }),
      });
    }),
  );
}

function developmentSsrRouteView(value: unknown, label: string): "page" | "not-found" {
  if (value !== "page" && value !== "not-found")
    throw new TypeError(label + " must be page or not-found");

  return value;
}

function developmentSsrRouteIdentity(view: "page" | "not-found", routeId: string): string {
  return JSON.stringify([view, routeId]);
}

function expectedDevelopmentSsrRouteViews(manifest: RouteManifest): ReadonlySet<string> {
  const identities = new Set<string>();

  const add = (view: "page" | "not-found", routeId: string): void => {
    const identity = developmentSsrRouteIdentity(view, routeId);

    if (identities.has(identity))
      throw new TypeError("Development SSR route manifest repeats a route-view identity");

    identities.add(identity);
  };

  for (const route of manifest.routes) add("page", route.id);

  const visit = (node: RouteManifest["root"]): void => {
    if (node.files.notFound !== undefined) add("not-found", node.id);

    for (const child of node.children) visit(child);
  };

  visit(manifest.root);

  return identities;
}

function snapshotPrimaryPlan(value: unknown, label: string): DevelopmentSsrPrimaryPlanV1 {
  const fields = readExactFields(value, ["routeId", "projection"], label, [
    "progressivePolicy",
    "view",
  ]);
  const routeId = nonemptyString(fields.get("routeId"), label + ".routeId");
  const view = fields.has("view")
    ? developmentSsrRouteView(fields.get("view"), label + ".view")
    : "page";
  const projectionFields = readExactFields(
    fields.get("projection"),
    ["producer", "activation", "delivery", "hydrationMismatch"],
    label + ".projection",
  );
  const producer = projectionFields.get("producer");
  const activation = projectionFields.get("activation");
  const delivery = projectionFields.get("delivery");
  const hydrationMismatch = projectionFields.get("hydrationMismatch");

  if (
    producer !== "ssr" ||
    (activation !== "hydrate" && activation !== "none") ||
    (delivery !== "complete" && delivery !== "progressive") ||
    (hydrationMismatch !== "client-remount" && hydrationMismatch !== "fatal")
  )
    throw new TypeError(label + ".projection does not retain a concrete SSR route plan");

  const projection: ResolvedSSRRouteProjection = Object.freeze({
    producer,
    activation,
    delivery,
    hydrationMismatch,
  });
  const policyValue = fields.get("progressivePolicy");

  if (delivery === "complete") {
    if (fields.has("progressivePolicy"))
      throw new TypeError(label + " complete plan cannot carry a progressive policy");

    return Object.freeze({
      routeId,
      view,
      projection: Object.freeze({ ...projection, delivery: "complete" }),
    });
  }

  if (policyValue === undefined)
    throw new TypeError(label + " progressive plan requires its policy");

  return Object.freeze({
    routeId,
    view,
    projection: Object.freeze({ ...projection, delivery: "progressive" }),
    progressivePolicy: snapshotProgressivePolicy(policyValue),
  });
}

function assertCapturedFilename(value: unknown, label: string): string {
  const filename = nonemptyString(value, label);
  const path = capturedPathApi(filename);

  return path.isAbsolute(filename)
    ? assertCanonicalAbsoluteFilename(filename, label)
    : assertRelativeFilename(filename, label);
}

function snapshotOutputGraph(
  value: unknown,
  label: string,
  target: "native" | "browser",
): readonly DevelopmentSsrOutputGraphV1[] {
  const rows = readDataArray(value, label).map((item, index) => {
    const rowLabel = `${label}[${index}]`;
    const fields = readExactFields(item, ["path", "imports", "inputs"], rowLabel, ["entryPoint"]);
    const entryPoint = fields.has("entryPoint")
      ? nonemptyString(fields.get("entryPoint"), `${rowLabel}.entryPoint`)
      : undefined;

    return Object.freeze({
      path: snapshotOutputPath(fields.get("path"), `${rowLabel}.path`, target),
      ...(entryPoint === undefined ? {} : { entryPoint }),
      imports: snapshotOutputImports(fields.get("imports"), `${rowLabel}.imports`),
      inputs: snapshotOutputInputs(fields.get("inputs"), `${rowLabel}.inputs`),
    });
  });

  if (new Set(rows.map((row) => row.path)).size !== rows.length)
    throw new TypeError(`${label} repeats an output path`);

  return Object.freeze(rows);
}

function snapshotOutputImports(
  value: unknown,
  label: string,
): readonly DevelopmentSsrOutputImportV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const rowLabel = `${label}[${index}]`;
      const fields = readExactFields(item, ["path", "kind"], rowLabel, [
        "external",
        "original",
        "with",
      ]);
      const external = fields.get("external");
      const original = fields.get("original");
      let externalValue: boolean | undefined;
      let originalValue: string | undefined;

      if (fields.has("external")) {
        if (typeof external !== "boolean")
          throw new TypeError(`${rowLabel}.external must be boolean when present`);

        externalValue = external;
      }

      if (fields.has("original")) {
        if (typeof original !== "string")
          throw new TypeError(`${rowLabel}.original must be a string when present`);

        originalValue = original;
      }

      const withValue = fields.has("with")
        ? snapshotJsonObject(fields.get("with"), `${rowLabel}.with`)
        : undefined;

      return Object.freeze({
        path: nonemptyString(fields.get("path"), `${rowLabel}.path`),
        kind: nonemptyString(fields.get("kind"), `${rowLabel}.kind`),
        ...(externalValue === undefined ? {} : { external: externalValue }),
        ...(originalValue === undefined ? {} : { original: originalValue }),
        ...(withValue === undefined ? {} : { with: withValue }),
      });
    }),
  );
}

function snapshotOutputInputs(
  value: unknown,
  label: string,
): Readonly<Record<string, DevelopmentSsrOutputInputV1>> {
  const fields = readPlainObject(value, label);
  const inputs: Record<string, DevelopmentSsrOutputInputV1> = Object.create(null);

  for (const path of Object.keys(fields)) {
    const rowLabel = `${label}.${path}`;
    const row = readExactFields(fields[path], ["bytesInOutput"], rowLabel);
    const bytesInOutput = row.get("bytesInOutput");

    if (
      typeof bytesInOutput !== "number" ||
      !Number.isSafeInteger(bytesInOutput) ||
      bytesInOutput < 0
    )
      throw new TypeError(`${rowLabel}.bytesInOutput must be a nonnegative safe integer`);

    inputs[path] = Object.freeze({ bytesInOutput });
  }

  return Object.freeze(inputs);
}

function snapshotOutputDigests(
  value: unknown,
  label: string,
  target: "native" | "browser",
): readonly DevelopmentSsrOutputDigestV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const rowLabel = `${label}[${index}]`;
      const fields = readExactFields(item, ["path", "sha256"], rowLabel);

      return Object.freeze({
        path: snapshotOutputPath(fields.get("path"), `${rowLabel}.path`, target),
        sha256: bareDigest(fields.get("sha256"), `${rowLabel}.sha256`),
      });
    }),
  );
}

function snapshotOutputPath(value: unknown, label: string, target: "native" | "browser"): string {
  const path = nonemptyString(value, label);

  if (target === "native") return assertRelativeFilename(path, label);

  return snapshotBrowserAssetPath(path, label);
}

function snapshotBrowserAssetPath(value: unknown, label: string): string {
  const path = nonemptyString(value, label);

  assertCanonicalAssetPath(path, label);
  return path;
}

function snapshotNativeGeneratedMap(
  value: unknown,
  label: string,
): readonly DevelopmentSsrGeneratedNativeArtifactV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const rowLabel = `${label}[${index}]`;
      const fields = readExactFields(item, ["sourceFilename", "artifactPath", "sha256"], rowLabel);

      return Object.freeze({
        sourceFilename: assertCapturedFilename(
          fields.get("sourceFilename"),
          `${rowLabel}.sourceFilename`,
        ),
        artifactPath: assertRelativeFilename(
          nonemptyString(fields.get("artifactPath"), `${rowLabel}.artifactPath`),
          `${rowLabel}.artifactPath`,
        ),
        sha256: bareDigest(fields.get("sha256"), `${rowLabel}.sha256`),
      });
    }),
  );
}

function snapshotNativeCompilerModules(
  value: unknown,
  label: string,
): readonly DevelopmentSsrCompilerModuleV1[] {
  return Object.freeze(
    snapshotCompilerModules(value, label).map((item) =>
      Object.freeze({
        ...item,
        filename: assertCapturedFilename(item.filename, `${label}.filename`),
      }),
    ),
  );
}

function snapshotBrowserCompilerModules(
  value: unknown,
  label: string,
): readonly DevelopmentSsrBrowserCompilerModuleV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const rowLabel = `${label}[${index}]`;
      const fields = readExactFields(item, ["target", "filename", "code"], rowLabel);
      const target = fields.get("target");
      const code = fields.get("code");

      if ((target !== "browser" && target !== "resume") || typeof code !== "string")
        throw new TypeError(`${rowLabel} has an invalid target or code body`);

      return Object.freeze({
        target,
        filename: assertCapturedFilename(fields.get("filename"), `${rowLabel}.filename`),
        code,
      });
    }),
  );
}

function snapshotNativeStagedFiles(
  value: unknown,
  label: string,
): readonly DevelopmentSsrNativeStagedFileV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const rowLabel = `${label}[${index}]`;
      const fields = readExactFields(
        item,
        ["kind", "sourceFilename", "artifactPath", "source", "sha256"],
        rowLabel,
      );
      const kind = fields.get("kind");
      const source = fields.get("source");

      if ((kind !== "server-plans" && kind !== "native-owner-bridge") || typeof source !== "string")
        throw new TypeError(`${rowLabel} has an invalid generated staging kind or source`);

      return Object.freeze({
        kind,
        sourceFilename: assertCapturedFilename(
          fields.get("sourceFilename"),
          `${rowLabel}.sourceFilename`,
        ),
        artifactPath: assertRelativeFilename(
          nonemptyString(fields.get("artifactPath"), `${rowLabel}.artifactPath`),
          `${rowLabel}.artifactPath`,
        ),
        source,
        sha256: bareDigest(fields.get("sha256"), `${rowLabel}.sha256`),
      });
    }),
  );
}

function snapshotBrowserStagedFiles(
  value: unknown,
  label: string,
): readonly DevelopmentSsrBrowserStagedFileV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const rowLabel = `${label}[${index}]`;
      const fields = readExactFields(item, ["kind", "artifactPath", "sha256"], rowLabel);

      if (fields.get("kind") !== "stylesheet")
        throw new TypeError(`${rowLabel}.kind must be stylesheet`);

      return Object.freeze({
        kind: "stylesheet",
        artifactPath: snapshotBrowserAssetPath(
          fields.get("artifactPath"),
          `${rowLabel}.artifactPath`,
        ),
        sha256: bareDigest(fields.get("sha256"), `${rowLabel}.sha256`),
      });
    }),
  );
}

function snapshotNativeFrameworkRedirections(
  value: unknown,
  label: string,
): readonly DevelopmentSsrCompilerFrameworkRedirectionV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const rowLabel = `${label}[${index}]`;
      const fields = readExactFields(
        item,
        [
          "compilerFilename",
          "artifactPath",
          "sourceSpecifier",
          "resolvedFilename",
          "resolvedDigest",
          "moduleURL",
        ],
        rowLabel,
      );

      return Object.freeze({
        compilerFilename: assertCapturedFilename(
          fields.get("compilerFilename"),
          `${rowLabel}.compilerFilename`,
        ),
        artifactPath: assertRelativeFilename(
          nonemptyString(fields.get("artifactPath"), `${rowLabel}.artifactPath`),
          `${rowLabel}.artifactPath`,
        ),
        sourceSpecifier: nonemptyString(
          fields.get("sourceSpecifier"),
          `${rowLabel}.sourceSpecifier`,
        ),
        resolvedFilename: assertCanonicalAbsoluteFilename(
          nonemptyString(fields.get("resolvedFilename"), `${rowLabel}.resolvedFilename`),
          `${rowLabel}.resolvedFilename`,
        ),
        resolvedDigest: bareDigest(fields.get("resolvedDigest"), `${rowLabel}.resolvedDigest`),
        moduleURL: nonemptyString(fields.get("moduleURL"), `${rowLabel}.moduleURL`),
      });
    }),
  );
}

function snapshotFrameworkImports(
  value: unknown,
  label: string,
): readonly DevelopmentSsrFrameworkImportV1[] {
  return Object.freeze(
    readDataArray(value, label).map((item, index) => {
      const rowLabel = `${label}[${index}]`;
      const fields = readExactFields(
        item,
        ["importer", "specifier", "resolvedFilename", "resolvedDigest", "moduleURL"],
        rowLabel,
      );

      return Object.freeze({
        importer: nonemptyString(fields.get("importer"), `${rowLabel}.importer`),
        specifier: nonemptyString(fields.get("specifier"), `${rowLabel}.specifier`),
        resolvedFilename: assertCanonicalAbsoluteFilename(
          nonemptyString(fields.get("resolvedFilename"), `${rowLabel}.resolvedFilename`),
          `${rowLabel}.resolvedFilename`,
        ),
        resolvedDigest: bareDigest(fields.get("resolvedDigest"), `${rowLabel}.resolvedDigest`),
        moduleURL: nonemptyString(fields.get("moduleURL"), `${rowLabel}.moduleURL`),
      });
    }),
  );
}

function snapshotBrowserStyleRoots(value: unknown): readonly DevelopmentSsrStyleRootV1[] {
  return Object.freeze(
    readDataArray(value, "browser output style roots").map((item, index) => {
      const label = `browser output style roots[${index}]`;
      const fields = readExactFields(
        item,
        ["id", "revision", "path", "dependencies", "outputs"],
        label,
        ["href"],
      );
      const href = fields.has("href")
        ? nonemptyString(fields.get("href"), `${label}.href`)
        : undefined;

      return Object.freeze({
        id: nonemptyString(fields.get("id"), `${label}.id`),
        revision: nonemptyString(fields.get("revision"), `${label}.revision`),
        path: nonemptyString(fields.get("path"), `${label}.path`),
        ...(href === undefined ? {} : { href }),
        dependencies: readStringArray(fields.get("dependencies"), `${label}.dependencies`),
        outputs: readStringArray(fields.get("outputs"), `${label}.outputs`),
      });
    }),
  );
}

function snapshotStyleTopology(value: unknown): DevelopmentSsrStyleTopologyV1 {
  const fields = readExactFields(value, ["entries", "owners"], "browser style topology");
  const entries = Object.freeze(
    readDataArray(fields.get("entries"), "browser style topology entries").map((item, index) => {
      const label = `browser style topology entries[${index}]`;
      const row = readExactFields(item, ["entryId", "closure"], label);

      return Object.freeze({
        entryId: nonemptyString(row.get("entryId"), `${label}.entryId`),
        closure: readStringArray(row.get("closure"), `${label}.closure`),
      });
    }),
  );
  const owners = Object.freeze(
    readDataArray(fields.get("owners"), "browser style topology owners").map((item, index) => {
      const label = `browser style topology owners[${index}]`;
      const row = readExactFields(item, ["ownerId", "styles"], label);

      return Object.freeze({
        ownerId: nonemptyString(row.get("ownerId"), `${label}.ownerId`),
        styles: readStringArray(row.get("styles"), `${label}.styles`),
      });
    }),
  );

  return Object.freeze({ entries, owners });
}

function snapshotRouteViewStyles(value: unknown, label: string): DevelopmentSsrRouteViewStylesV1 {
  const fields = readExactFields(value, ["destination", "loading", "errors"], label);
  const errors = Object.freeze(
    readDataArray(fields.get("errors"), `${label}.errors`).map((item, index) => {
      const errorLabel = `${label}.errors[${index}]`;
      const row = readExactFields(item, ["boundaryNodeId", "compositionId"], errorLabel);

      return Object.freeze({
        boundaryNodeId: nonemptyString(row.get("boundaryNodeId"), `${errorLabel}.boundaryNodeId`),
        compositionId: nonemptyString(row.get("compositionId"), `${errorLabel}.compositionId`),
      });
    }),
  );

  return Object.freeze({
    destination: nonemptyString(fields.get("destination"), `${label}.destination`),
    loading: nonemptyString(fields.get("loading"), `${label}.loading`),
    errors,
  });
}

function snapshotBrowserStyles(value: unknown): DevelopmentSsrBrowserOutputClosureV1["styles"] {
  const fields = readExactFields(value, ["roots", "topology", "route"], "browser output styles");
  const topologyValue = fields.get("topology");
  const routeValue = fields.get("route");
  const topology = topologyValue === null ? null : snapshotStyleTopology(topologyValue);
  let route: DevelopmentSsrRouteStyleMetadataV1 | null = null;

  if (routeValue !== null) {
    const routeFields = readExactFields(
      routeValue,
      ["compositions", "views"],
      "browser style route metadata",
    );
    const compositions = Object.freeze(
      readDataArray(routeFields.get("compositions"), "browser style route compositions").map(
        (item, index) => {
          const label = `browser style route compositions[${index}]`;
          const row = readExactFields(item, ["compositionId", "entries", "styles"], label);

          return Object.freeze({
            compositionId: nonemptyString(row.get("compositionId"), `${label}.compositionId`),
            entries: readStringArray(row.get("entries"), `${label}.entries`),
            styles: readStringArray(row.get("styles"), `${label}.styles`),
          });
        },
      ),
    );
    const views = Object.freeze(
      readDataArray(routeFields.get("views"), "browser style route views").map((item, index) => {
        const label = `browser style route views[${index}]`;
        const pair = readDataArray(item, label);

        if (pair.length !== 2) throw new TypeError(`${label} must be a key/value pair`);

        const key = nonemptyString(pair[0], `${label}[0]`);
        const viewFields = readExactFields(pair[1], [], `${label}[1]`, ["page", "notFound"]);
        const page = viewFields.has("page")
          ? snapshotRouteViewStyles(viewFields.get("page"), `${label}[1].page`)
          : undefined;
        const notFound = viewFields.has("notFound")
          ? snapshotRouteViewStyles(viewFields.get("notFound"), `${label}[1].notFound`)
          : undefined;
        const value = Object.freeze({
          ...(page === undefined ? {} : { page }),
          ...(notFound === undefined ? {} : { notFound }),
        });

        return Object.freeze([key, value] as const);
      }),
    );

    route = Object.freeze({ compositions, views });
  }

  return Object.freeze({ roots: snapshotBrowserStyleRoots(fields.get("roots")), topology, route });
}

function snapshotDevelopmentBrowserOutput(value: unknown): DevelopmentSsrBrowserOutputV1 {
  const fields = readExactFields(
    value,
    [
      "bundle",
      "compilerModules",
      "stagedFiles",
      "outputGraph",
      "startupAsset",
      "resumeAssets",
      "assets",
    ],
    "development SSR browser output",
  );
  const bundleFields = readExactFields(
    fields.get("bundle"),
    ["outputs", "outputDigests", "resumeAssets", "styles"],
    "development SSR browser output bundle",
    ["routeGuards", "routeGuardLinks"],
  );
  const hasGuards = bundleFields.has("routeGuards");
  const assets = Object.freeze(
    readDataArray(fields.get("assets"), "development SSR browser assets").map((item, index) => {
      const label = `development SSR browser assets[${index}]`;
      const row = readExactFields(item, ["path", "sha256", "contentType"], label);
      const path = snapshotBrowserAssetPath(row.get("path"), `${label}.path`);

      return Object.freeze({
        path,
        sha256: bareDigest(row.get("sha256"), `${label}.sha256`),
        contentType: validateContentType(row.get("contentType"), path),
      });
    }),
  );
  const bundle: DevelopmentSsrBrowserOutputClosureV1 = Object.freeze({
    outputs: snapshotOutputGraph(
      bundleFields.get("outputs"),
      "development SSR browser bundle outputs",
      "browser",
    ),
    outputDigests: snapshotOutputDigests(
      bundleFields.get("outputDigests"),
      "development SSR browser bundle output digests",
      "browser",
    ),
    resumeAssets: readStringTupleArray(
      bundleFields.get("resumeAssets"),
      "development SSR browser bundle resume assets",
    ),
    styles: snapshotBrowserStyles(bundleFields.get("styles")),
    ...(hasGuards
      ? { routeGuards: snapshotBrowserRouteGuardCaptures(bundleFields.get("routeGuards")) }
      : {}),
    ...(bundleFields.has("routeGuardLinks")
      ? { routeGuardLinks: snapshotBrowserRouteGuardLinks(bundleFields.get("routeGuardLinks")) }
      : {}),
  });
  const resumeAssets = readStringTupleArray(
    fields.get("resumeAssets"),
    "development SSR browser resume assets",
  );

  return Object.freeze({
    bundle,
    compilerModules: snapshotBrowserCompilerModules(
      fields.get("compilerModules"),
      "development SSR browser compiler modules",
    ),
    stagedFiles: snapshotBrowserStagedFiles(
      fields.get("stagedFiles"),
      "development SSR browser staged files",
    ),
    outputGraph: snapshotOutputGraph(
      fields.get("outputGraph"),
      "development SSR browser output graph",
      "browser",
    ),
    startupAsset: snapshotBrowserAssetPath(
      fields.get("startupAsset"),
      "development SSR browser startup asset",
    ),
    resumeAssets,
    assets,
  });
}

function snapshotDevelopmentServerOutput(value: unknown): DevelopmentSsrServerOutputV1 {
  const fields = readExactFields(
    value,
    [
      "entryPath",
      "filePins",
      "generatedNativeArtifactMap",
      "bundle",
      "compilerModules",
      "stagedFiles",
      "outputGraph",
    ],
    "development SSR server output",
  );
  const bundleFields = readExactFields(
    fields.get("bundle"),
    [
      "entryPath",
      "outputs",
      "outputDigests",
      "compilerFrameworkRedirections",
      "frameworkImports",
      "sourceEmission",
    ],
    "development SSR native output bundle",
  );
  const bundle: DevelopmentSsrNativeOutputClosureV1 = Object.freeze({
    entryPath: assertRelativeFilename(
      nonemptyString(bundleFields.get("entryPath"), "development SSR native bundle entry path"),
      "development SSR native bundle entry path",
    ),
    outputs: snapshotOutputGraph(
      bundleFields.get("outputs"),
      "development SSR native bundle outputs",
      "native",
    ),
    outputDigests: snapshotOutputDigests(
      bundleFields.get("outputDigests"),
      "development SSR native bundle output digests",
      "native",
    ),
    compilerFrameworkRedirections: snapshotNativeFrameworkRedirections(
      bundleFields.get("compilerFrameworkRedirections"),
      "development SSR native framework redirections",
    ),
    frameworkImports: snapshotFrameworkImports(
      bundleFields.get("frameworkImports"),
      "development SSR native framework imports",
    ),
    sourceEmission: snapshotNativeSourceEmission(bundleFields.get("sourceEmission")),
  });

  return Object.freeze({
    entryPath: assertRelativeFilename(
      nonemptyString(fields.get("entryPath"), "development SSR server entry path"),
      "development SSR server entry path",
    ),
    filePins: snapshotOutputDigests(
      fields.get("filePins"),
      "development SSR native file pins",
      "native",
    ),
    generatedNativeArtifactMap: snapshotNativeGeneratedMap(
      fields.get("generatedNativeArtifactMap"),
      "development SSR generated native artifact map",
    ),
    bundle,
    compilerModules: snapshotNativeCompilerModules(
      fields.get("compilerModules"),
      "development SSR native compiler modules",
    ),
    stagedFiles: snapshotNativeStagedFiles(
      fields.get("stagedFiles"),
      "development SSR native staged files",
    ),
    outputGraph: snapshotOutputGraph(
      fields.get("outputGraph"),
      "development SSR native output graph",
      "native",
    ),
  });
}

function snapshotBootstrap(
  value: unknown,
  expectedEdges: NativeModuleResolutionGraphV2["edges"],
): DevelopmentSsrBootstrapV1 {
  const fields = readExactFields(
    value,
    [
      "runtimeFilename",
      "ownerFilename",
      "internalFilename",
      "schedulerFilename",
      "aeoliaFilename",
      "factoryFilename",
      "sources",
      "manifests",
      "edges",
    ],
    "development SSR bootstrap capture",
  );
  const sources = Object.freeze(
    readDataArray(fields.get("sources"), "development SSR bootstrap sources").map((item, index) => {
      const label = `development SSR bootstrap sources[${index}]`;
      const row = readExactFields(item, ["filename", "packageName", "moduleURL", "sha256"], label);
      const filename = assertCanonicalAbsoluteFilename(
        nonemptyString(row.get("filename"), `${label}.filename`),
        `${label}.filename`,
      );

      return Object.freeze({
        filename,
        packageName: nonemptyString(row.get("packageName"), `${label}.packageName`),
        moduleURL: canonicalFileURL(row.get("moduleURL"), filename, `${label}.moduleURL`),
        sha256: bareDigest(row.get("sha256"), `${label}.sha256`),
      });
    }),
  );
  const manifests = Object.freeze(
    readDataArray(fields.get("manifests"), "development SSR bootstrap manifests").map(
      (item, index) => {
        const label = `development SSR bootstrap manifests[${index}]`;
        const row = readExactFields(
          item,
          [
            "filename",
            "packageName",
            "source",
            "sha256",
            "moduleURL",
            "exportsPresent",
            "importsPresent",
          ],
          label,
        );
        const filename = assertCanonicalAbsoluteFilename(
          nonemptyString(row.get("filename"), `${label}.filename`),
          `${label}.filename`,
        );
        const source = row.get("source");
        const exportsPresent = row.get("exportsPresent");
        const importsPresent = row.get("importsPresent");

        if (
          typeof source !== "string" ||
          sourceDigest(source) !== `sha256-${bareDigest(row.get("sha256"), `${label}.sha256`)}` ||
          typeof exportsPresent !== "boolean" ||
          typeof importsPresent !== "boolean"
        )
          throw new TypeError(
            `${label} does not retain its exact manifest bytes or package-key observations`,
          );

        return Object.freeze({
          filename,
          packageName: nonemptyString(row.get("packageName"), `${label}.packageName`),
          source,
          sha256: bareDigest(row.get("sha256"), `${label}.sha256`),
          moduleURL: canonicalFileURL(row.get("moduleURL"), filename, `${label}.moduleURL`),
          exportsPresent,
          importsPresent,
        });
      },
    ),
  );
  const edgesValue = snapshotJsonValue(fields.get("edges"), "development SSR bootstrap edges");

  if (!isDeepStrictEqual(edgesValue, expectedEdges))
    throw new TypeError(
      "Development SSR bootstrap edges differ from the exact checked native request graph",
    );

  return Object.freeze({
    runtimeFilename: assertCanonicalAbsoluteFilename(
      nonemptyString(fields.get("runtimeFilename"), "bootstrap.runtimeFilename"),
      "bootstrap.runtimeFilename",
    ),
    ownerFilename: assertCanonicalAbsoluteFilename(
      nonemptyString(fields.get("ownerFilename"), "bootstrap.ownerFilename"),
      "bootstrap.ownerFilename",
    ),
    internalFilename: assertCanonicalAbsoluteFilename(
      nonemptyString(fields.get("internalFilename"), "bootstrap.internalFilename"),
      "bootstrap.internalFilename",
    ),
    schedulerFilename: assertCanonicalAbsoluteFilename(
      nonemptyString(fields.get("schedulerFilename"), "bootstrap.schedulerFilename"),
      "bootstrap.schedulerFilename",
    ),
    aeoliaFilename: assertCanonicalAbsoluteFilename(
      nonemptyString(fields.get("aeoliaFilename"), "bootstrap.aeoliaFilename"),
      "bootstrap.aeoliaFilename",
    ),
    factoryFilename: assertCanonicalAbsoluteFilename(
      nonemptyString(fields.get("factoryFilename"), "bootstrap.factoryFilename"),
      "bootstrap.factoryFilename",
    ),
    sources,
    manifests,
    edges: expectedEdges,
  });
}

function snapshotRouteManifest(value: unknown, label: string): RouteManifest {
  const fields = readExactFields(value, ["root", "routes"], label);
  const root = snapshotRouteNode(fields.get("root"), `${label}.root`);
  const routesValue = fields.get("routes");
  const routes = Object.freeze(
    readDataArray(routesValue, `${label}.routes`).map((item, index) =>
      snapshotRouteNode(item, `${label}.routes[${index}]`),
    ),
  );
  const routeIds = new Set(routes.map((route) => route.id));

  if (routeIds.size !== routes.length)
    throw new TypeError(`${label}.routes contains duplicate route identities`);

  const routable = new Map<string, RouteManifest["root"]>();
  const visit = (node: RouteManifest["root"]): void => {
    if (node.files.page !== undefined) {
      if (routable.has(node.id))
        throw new TypeError(`${label}.root contains a duplicate page identity`);

      routable.set(node.id, node);
    }

    for (const child of node.children) visit(child);
  };

  visit(root);

  if (
    routable.size !== routes.length ||
    routes.some((route) => !isDeepStrictEqual(routable.get(route.id), route))
  )
    throw new TypeError(`${label}.routes differs from its captured page-node population`);

  return Object.freeze({ root, routes });
}

function snapshotRouteNode(value: unknown, label: string): RouteManifest["root"] {
  const fields = readExactFields(value, ["id", "pattern", "segments", "files", "children"], label);
  const id = nonemptyString(fields.get("id"), `${label}.id`);
  const pattern = nonemptyString(fields.get("pattern"), `${label}.pattern`);
  const segmentsValue = fields.get("segments");

  const segmentKinds: readonly RouteManifest["root"]["segments"][number]["kind"][] = [
    "static",
    "param",
    "optional",
    "rest",
    "optional-rest",
  ];
  const segments = Object.freeze(
    readDataArray(segmentsValue, `${label}.segments`).map((item, index) => {
      const segmentLabel = `${label}.segments[${index}]`;
      const segment = readExactFields(item, ["kind", "value"], segmentLabel);
      const kind = segmentKinds.find((candidate) => candidate === segment.get("kind"));

      if (kind === undefined) throw new TypeError(`${segmentLabel}.kind is invalid`);

      return Object.freeze({
        kind,
        value: nonemptyString(segment.get("value"), `${segmentLabel}.value`),
      });
    }),
  );
  const filesFields = readExactFields(fields.get("files"), [], `${label}.files`, [
    "page",
    "layout",
    "loading",
    "error",
    "notFound",
    "route",
  ]);
  const file = (key: string): string | undefined =>
    filesFields.has(key)
      ? nonemptyString(filesFields.get(key), `${label}.files.${key}`)
      : undefined;
  const page = file("page");
  const layout = file("layout");
  const loading = file("loading");
  const error = file("error");
  const notFound = file("notFound");
  const route = file("route");
  const files: RouteManifest["root"]["files"] = Object.freeze({
    ...(page === undefined ? {} : { page: assertCapturedFilename(page, `${label}.files.page`) }),
    ...(layout === undefined
      ? {}
      : { layout: assertCapturedFilename(layout, `${label}.files.layout`) }),
    ...(loading === undefined
      ? {}
      : { loading: assertCapturedFilename(loading, `${label}.files.loading`) }),
    ...(error === undefined
      ? {}
      : { error: assertCapturedFilename(error, `${label}.files.error`) }),
    ...(notFound === undefined
      ? {}
      : { notFound: assertCapturedFilename(notFound, `${label}.files.notFound`) }),
    ...(route === undefined
      ? {}
      : { route: assertCapturedFilename(route, `${label}.files.route`) }),
  });
  const childrenValue = fields.get("children");
  const children = Object.freeze(
    readDataArray(childrenValue, `${label}.children`).map((item, index) =>
      snapshotRouteNode(item, `${label}.children[${index}]`),
    ),
  );

  return Object.freeze({ id, pattern, segments, files, children });
}

function readPrefixedDigest(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^sha256-[0-9a-f]{64}$/u.test(value))
    throw new TypeError(`${label} must be a prefixed lowercase SHA-256 digest`);

  return value;
}

function readMapEntries(value: unknown, label: string): readonly (readonly [unknown, unknown])[] {
  if (value === null || typeof value !== "object")
    throw new TypeError(`${label} must be an iterable map`);

  const iteratorMethod = Reflect.get(value, Symbol.iterator);

  if (typeof iteratorMethod !== "function") throw new TypeError(`${label} must be an iterable map`);

  const iterator: unknown = Reflect.apply(iteratorMethod, value, []);

  if (iterator === null || typeof iterator !== "object")
    throw new TypeError(`${label} has an invalid map iterator`);

  const entries: (readonly [unknown, unknown])[] = [];

  while (true) {
    const next = Reflect.get(iterator, "next");

    if (typeof next !== "function") throw new TypeError(`${label} has an invalid map iterator`);

    const step: unknown = Reflect.apply(next, iterator, []);

    if (step === null || typeof step !== "object")
      throw new TypeError(`${label} has an invalid map iterator result`);

    const done = Reflect.get(step, "done");

    if (done === true) break;

    const item = Reflect.get(step, "value");

    if (
      !Array.isArray(item) ||
      Reflect.ownKeys(item).length !== 3 ||
      !Object.hasOwn(item, "0") ||
      !Object.hasOwn(item, "1")
    )
      throw new TypeError(`${label} contains a malformed map entry`);

    const keyDescriptor = Object.getOwnPropertyDescriptor(item, "0");
    const valueDescriptor = Object.getOwnPropertyDescriptor(item, "1");

    if (
      !keyDescriptor ||
      !valueDescriptor ||
      !keyDescriptor.enumerable ||
      !valueDescriptor.enumerable ||
      !Object.hasOwn(keyDescriptor, "value") ||
      !Object.hasOwn(valueDescriptor, "value") ||
      item.length !== 2
    )
      throw new TypeError(`${label} contains a non-data map entry`);

    entries.push([keyDescriptor.value, valueDescriptor.value]);
  }

  return Object.freeze(entries);
}

function snapshotBlobMap(value: unknown, label: string): ReadonlyMap<string, Blob> {
  const result = new Map<string, Blob>();

  for (const [keyValue, blobValue] of readMapEntries(value, label)) {
    if (
      typeof keyValue !== "string" ||
      keyValue.length === 0 ||
      result.has(keyValue) ||
      !(blobValue instanceof Blob)
    )
      throw new TypeError(`${label} must have unique string paths and Blob values`);

    result.set(keyValue, new Blob([blobValue], { type: blobValue.type }));
  }

  return immutableBlobMap(result);
}

function snapshotFrameworkSources(
  value: unknown,
): ReadonlyMap<string, DevelopmentSsrFrameworkSourceV1> {
  const result = new Map<string, DevelopmentSsrFrameworkSourceV1>();

  for (const [keyValue, rowValue] of readMapEntries(value, "development SSR framework sources")) {
    const label = "development SSR framework source";
    const fields = readExactFields(
      rowValue,
      ["filename", "packageName", "moduleURL", "bytes", "sha256"],
      label,
    );
    const filename = assertCanonicalAbsoluteFilename(
      nonemptyString(fields.get("filename"), `${label}.filename`),
      `${label}.filename`,
    );
    const packageName = nonemptyString(fields.get("packageName"), `${label}.packageName`);
    const moduleURL = canonicalFileURL(fields.get("moduleURL"), filename, `${label}.moduleURL`);
    const blob = snapshotBlob(fields.get("bytes"), `${label}.bytes`);
    const sha256 = bareDigest(fields.get("sha256"), `${label}.sha256`);

    if (keyValue !== filename || result.has(filename))
      throw new TypeError(
        "Development SSR framework source map key differs from its unique filename",
      );

    result.set(filename, Object.freeze({ filename, packageName, moduleURL, bytes: blob, sha256 }));
  }

  if (result.size === 0) throw new TypeError("Development SSR framework source map is empty");

  return immutableMap(result);
}

function snapshotFrameworkManifests(
  value: unknown,
): ReadonlyMap<string, DevelopmentSsrFrameworkManifestV1> {
  const result = new Map<string, DevelopmentSsrFrameworkManifestV1>();

  for (const [keyValue, rowValue] of readMapEntries(value, "development SSR framework manifests")) {
    const label = "development SSR framework manifest";
    const fields = readExactFields(
      rowValue,
      [
        "filename",
        "packageName",
        "moduleURL",
        "bytes",
        "sha256",
        "exportsPresent",
        "importsPresent",
      ],
      label,
    );
    const filename = assertCanonicalAbsoluteFilename(
      nonemptyString(fields.get("filename"), `${label}.filename`),
      `${label}.filename`,
    );
    const packageName = nonemptyString(fields.get("packageName"), `${label}.packageName`);
    const moduleURL = canonicalFileURL(fields.get("moduleURL"), filename, `${label}.moduleURL`);
    const bytes = snapshotBlob(fields.get("bytes"), `${label}.bytes`);
    const sha256 = bareDigest(fields.get("sha256"), `${label}.sha256`);
    const exportsPresent = fields.get("exportsPresent");
    const importsPresent = fields.get("importsPresent");

    if (typeof exportsPresent !== "boolean" || typeof importsPresent !== "boolean")
      throw new TypeError(`${label} package-key observations must be booleans`);

    if (keyValue !== filename || result.has(filename))
      throw new TypeError(
        "Development SSR framework manifest map key differs from its unique filename",
      );

    result.set(
      filename,
      Object.freeze({
        filename,
        packageName,
        moduleURL,
        bytes,
        sha256,
        exportsPresent,
        importsPresent,
      }),
    );
  }

  if (result.size === 0) throw new TypeError("Development SSR framework manifest map is empty");

  return immutableMap(result);
}

function snapshotBlob(value: unknown, label: string): Blob {
  if (!(value instanceof Blob)) throw new TypeError(`${label} must be a Blob`);

  return new Blob([value], { type: value.type });
}

function canonicalFileURL(value: unknown, filename: string, label: string): string {
  if (typeof value !== "string") throw new TypeError(`${label} must be a string`);

  let expected: string;

  try {
    expected = pathToFileURL(filename).href;
  } catch {
    throw new TypeError(`${label} cannot be derived from its captured absolute filename`);
  }

  if (value !== expected)
    throw new TypeError(`${label} is not the canonical file URL of its captured filename`);

  return value;
}

function readNamespaceReference(value: unknown, label: string) {
  const fields = readExactFields(value, ["filename", "moduleURL", "namespace"], label);
  const filename = assertCanonicalAbsoluteFilename(
    nonemptyString(fields.get("filename"), `${label}.filename`),
    `${label}.filename`,
  );
  const moduleURL = canonicalFileURL(fields.get("moduleURL"), filename, `${label}.moduleURL`);

  return { filename, moduleURL, namespace: fields.get("namespace") };
}

function snapshotNamespaceReference(
  value: unknown,
  label: string,
): DevelopmentSsrNamespaceReferenceV1 {
  const { filename, moduleURL, namespace } = readNamespaceReference(value, label);

  assertModuleNamespace(namespace, `${label}.namespace`);

  return Object.freeze({ filename, moduleURL, namespace });
}

function snapshotFrameworkReferences(
  value: unknown,
  sources: ReadonlyMap<string, DevelopmentSsrFrameworkSourceV1>,
): DevelopmentSsrFrameworkReferencesV1 {
  const fields = readExactFields(
    value,
    ["runtime", "owner", "nativeOwner", "scheduler", "aeolia", "hosting"],
    "development SSR framework references",
  );
  const runtime = readNamespaceReference(
    fields.get("runtime"),
    "development SSR runtime reference",
  );

  assertDevelopmentRuntimeReference(runtime, sources.get(runtime.filename));

  const ownerFields = readExactFields(
    fields.get("owner"),
    ["filename", "moduleURL", "namespace", "exportName", "constructorValue"],
    "development SSR Owner reference",
  );
  const ownerBase = readNamespaceReference(
    {
      filename: ownerFields.get("filename"),
      moduleURL: ownerFields.get("moduleURL"),
      namespace: ownerFields.get("namespace"),
    },
    "development SSR Owner reference",
  );

  assertDevelopmentRuntimeLeafNamespace(ownerBase.namespace, "Owner");

  const schedulerFields = readExactFields(
    fields.get("scheduler"),
    ["filename", "moduleURL", "namespace", "exportName", "constructorValue"],
    "development SSR Scheduler reference",
  );
  const schedulerBase = snapshotNamespaceReference(
    {
      filename: schedulerFields.get("filename"),
      moduleURL: schedulerFields.get("moduleURL"),
      namespace: schedulerFields.get("namespace"),
    },
    "development SSR Scheduler reference",
  );
  const ownerValue = ownerFields.get("constructorValue");
  const schedulerValue = schedulerFields.get("constructorValue");

  if (
    ownerFields.get("exportName") !== "Owner" ||
    schedulerFields.get("exportName") !== "Scheduler" ||
    typeof ownerValue !== "function" ||
    typeof schedulerValue !== "function"
  )
    throw new TypeError(
      "Development SSR Owner/Scheduler references do not retain their exact constructors",
    );

  const nativeOwner = readNamespaceReference(
    fields.get("nativeOwner"),
    "development SSR native-owner reference",
  );

  assertDevelopmentRuntimeLeafNamespace(nativeOwner.namespace, "native-owner");
  const aeolia = snapshotNamespaceReference(
    fields.get("aeolia"),
    "development SSR Aeolia reference",
  );
  const hostingFields = readExactFields(
    fields.get("hosting"),
    ["filename", "moduleURL", "namespace", "factory", "filesystemServerEntryOwner"],
    "development SSR Hosting reference",
  );
  const hostingBase = snapshotNamespaceReference(
    {
      filename: hostingFields.get("filename"),
      moduleURL: hostingFields.get("moduleURL"),
      namespace: hostingFields.get("namespace"),
    },
    "development SSR Hosting reference",
  );
  const factory = hostingFields.get("factory");
  const filesystemServerEntryOwner = hostingFields.get("filesystemServerEntryOwner");

  assertFilesystemServerEntryFactory(factory, "Development SSR Hosting factory");
  assertFilesystemServerEntryOwner(
    filesystemServerEntryOwner,
    "Development SSR filesystem server-entry owner",
  );

  const framework = Object.freeze({
    runtime: Object.freeze(runtime),
    owner: Object.freeze({
      ...ownerBase,
      namespace: ownerBase.namespace,
      exportName: "Owner" as const,
      constructorValue: ownerValue,
    }),
    nativeOwner: Object.freeze({ ...nativeOwner, namespace: nativeOwner.namespace }),
    scheduler: Object.freeze({
      ...schedulerBase,
      exportName: "Scheduler" as const,
      constructorValue: schedulerValue,
    }),
    aeolia,
    hosting: Object.freeze({ ...hostingBase, factory, filesystemServerEntryOwner }),
  });

  assertFrameworkNamespaceBindings(framework);

  return framework;
}

function assertFilesystemServerEntryFactory(
  value: unknown,
  label: string,
): asserts value is typeof import("./server-request.ts").createFilesystemServerEntry {
  if (typeof value !== "function") throw new TypeError(`${label} must be a callable export`);
}

function assertFilesystemServerEntryOwner(
  value: unknown,
  label: string,
): asserts value is typeof import("./server-request.ts").filesystemServerEntryOwner {
  if (typeof value !== "function") throw new TypeError(`${label} must be a callable export`);
}

function assertModuleNamespace(value: unknown, label: string): asserts value is object {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== null ||
    Object.isExtensible(value)
  )
    throw new TypeError(`${label} must be the exact non-extensible module namespace`);
}

function readNamespaceValue(namespace: object, key: string, label: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(namespace, key);

  if (!descriptor || !Object.hasOwn(descriptor, "value"))
    throw new TypeError(`${label}.${key} is not an own module export`);

  return descriptor.value;
}

function assertFrameworkNamespaceBindings(framework: DevelopmentSsrFrameworkReferencesV1): void {
  if (
    readNamespaceValue(framework.owner.namespace, "Owner", "Owner namespace") !==
      framework.owner.constructorValue ||
    readNamespaceValue(framework.scheduler.namespace, "Scheduler", "Scheduler namespace") !==
      framework.scheduler.constructorValue ||
    readNamespaceValue(framework.runtime.namespace, "Owner", "Runtime namespace") !==
      framework.owner.constructorValue ||
    readNamespaceValue(
      framework.hosting.namespace,
      "createFilesystemServerEntry",
      "Hosting namespace",
    ) !== framework.hosting.factory ||
    readNamespaceValue(
      framework.hosting.namespace,
      "filesystemServerEntryOwner",
      "Hosting namespace",
    ) !== framework.hosting.filesystemServerEntryOwner
  )
    throw new TypeError(
      "Development SSR live namespace references do not match their selected exports",
    );

  const runtimeFactory = readNamespaceValue(
    framework.runtime.namespace,
    "createNativeModuleRuntime",
    "Runtime namespace",
  );
  const nativeOwnerFactory = readNamespaceValue(
    framework.nativeOwner.namespace,
    "createNativeModuleRuntime",
    "native-owner namespace",
  );
  const bridgeFactory = readNamespaceValue(
    framework.nativeOwner.namespace,
    "createNativeModuleEntryBridge",
    "native-owner namespace",
  );

  if (
    typeof runtimeFactory !== "function" ||
    runtimeFactory !== nativeOwnerFactory ||
    typeof bridgeFactory !== "function"
  )
    throw new TypeError(
      "Development SSR Runtime and native-owner namespaces do not share their actual factories",
    );
}

function readIssuedSelection(value: unknown): IssuedSelectionSnapshotInputV1 {
  const fields = readExactFields(
    value,
    [
      "version",
      "requestId",
      "cutDigest",
      "inputSelectionIdentity",
      "inputCut",
      "projectRoot",
      "deployment",
      "nativePolicy",
      "frameworkSources",
      "frameworkManifests",
      "framework",
      "attempt",
    ],
    "main-issued development SSR selection",
  );
  const requestId = nonemptyString(fields.get("requestId"), "main-issued selection.requestId");
  const cutDigest = readPrefixedDigest(fields.get("cutDigest"), "main-issued selection.cutDigest");
  const inputSelectionIdentity = readPrefixedDigest(
    fields.get("inputSelectionIdentity"),
    "main-issued selection.inputSelectionIdentity",
  );
  const inputCutData = snapshotJsonData(fields.get("inputCut"), "main-issued selection.inputCut");

  if (jsonDigest(inputCutData, "main-issued input cut") !== cutDigest)
    throw new TypeError(
      "main-issued selection cutDigest differs from the exact captured input cut",
    );

  const inputCut = snapshotInputCut(inputCutData);
  const projectRoot = snapshotProjectRoot(
    fields.get("projectRoot"),
    "main-issued selection.projectRoot",
  );
  const deploymentValue = fields.get("deployment");

  if (fields.get("version") !== 1)
    throw new TypeError("main-issued development SSR selection version is unsupported");

  if (requestId !== inputCut.requestId || !isDeepStrictEqual(projectRoot, inputCut.projectRoot))
    throw new TypeError("main-issued selection differs from its exact captured input cut");

  const deploymentSnapshot = snapshotDeploymentV1(deploymentValue);

  if (
    !isDeeplyFrozenDeployment(deploymentValue) ||
    !isDeepStrictEqual(deploymentValue, deploymentSnapshot)
  )
    throw new TypeError(
      "main-issued selection must retain the exact deeply frozen resolved deployment",
    );

  const nativePolicy = resolveDevelopmentNativeTargetPolicy(inputCut.configuration.settings.target);
  const policyData = snapshotJsonValue(
    fields.get("nativePolicy"),
    "main-issued selection.nativePolicy",
  );

  if (!isDeepStrictEqual(policyData, nativePolicy))
    throw new TypeError(
      "main-issued selection policy differs from its explicit target declaration",
    );

  const frameworkSources = snapshotFrameworkSources(fields.get("frameworkSources"));
  const frameworkManifests = snapshotFrameworkManifests(fields.get("frameworkManifests"));
  const framework = snapshotFrameworkReferences(fields.get("framework"), frameworkSources);

  assertFrameworkRows(framework, frameworkSources, frameworkManifests);
  const attemptFields = readExactFields(
    fields.get("attempt"),
    ["kind", "owner"],
    "main-issued selection.attempt",
    ["child"],
  );
  const attemptKind = attemptFields.get("kind");

  if (attemptKind === "local") {
    if (attemptFields.has("child") || !isObjectReference(attemptFields.get("owner")))
      throw new TypeError("main-issued local attempt must retain only its actual owner reference");
  } else if (attemptKind === "worker") {
    if (
      !isObjectReference(attemptFields.get("owner")) ||
      !isObjectReference(attemptFields.get("child"))
    )
      throw new TypeError(
        "main-issued worker attempt must retain its actual owner and child references",
      );
  } else {
    throw new TypeError("main-issued selection attempt kind is unsupported");
  }

  assertMainIssuedSelection(value);

  return Object.freeze({
    original: value,
    requestId,
    cutDigest,
    inputSelectionIdentity,
    inputCut,
    projectRoot,
    deployment: deploymentValue,
    nativePolicy,
    frameworkSources,
    frameworkManifests,
    framework,
  });
}

function assertMainIssuedSelection(
  value: unknown,
): asserts value is MainIssuedDevelopmentSsrSelectionV1 {
  const fields = readExactFields(
    value,
    [
      "version",
      "requestId",
      "cutDigest",
      "inputSelectionIdentity",
      "inputCut",
      "projectRoot",
      "deployment",
      "nativePolicy",
      "frameworkSources",
      "frameworkManifests",
      "framework",
      "attempt",
    ],
    "main-issued development SSR selection",
  );

  if (
    fields.get("version") !== 1 ||
    typeof fields.get("requestId") !== "string" ||
    typeof fields.get("cutDigest") !== "string" ||
    typeof fields.get("inputSelectionIdentity") !== "string" ||
    !isObjectReference(fields.get("inputCut")) ||
    !isObjectReference(fields.get("projectRoot")) ||
    !isObjectReference(fields.get("deployment")) ||
    !isObjectReference(fields.get("nativePolicy")) ||
    !isObjectReference(fields.get("framework")) ||
    !isObjectReference(fields.get("attempt"))
  )
    throw new TypeError("main-issued selection does not match its captured issuer record");

  readMapEntries(fields.get("frameworkSources"), "main-issued framework source map");
  readMapEntries(fields.get("frameworkManifests"), "main-issued framework manifest map");
}

function isObjectReference(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

function isDeeplyFrozenDeployment(value: unknown): value is ResolvedDeploymentV1 {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.isFrozen(value)
  )
    return false;

  const generatedAssets = Object.getOwnPropertyDescriptor(value, "generatedAssets")?.value;
  const root =
    generatedAssets !== null && typeof generatedAssets === "object"
      ? Object.getOwnPropertyDescriptor(generatedAssets, "root")?.value
      : undefined;

  return (
    generatedAssets !== null &&
    typeof generatedAssets === "object" &&
    Object.isFrozen(generatedAssets) &&
    root !== null &&
    typeof root === "object" &&
    Object.isFrozen(root)
  );
}

function assertFrameworkRows(
  framework: DevelopmentSsrFrameworkReferencesV1,
  sources: ReadonlyMap<string, DevelopmentSsrFrameworkSourceV1>,
  manifests: ReadonlyMap<string, DevelopmentSsrFrameworkManifestV1>,
): void {
  const direct: readonly DevelopmentSsrNamespaceReferenceV1[] = [
    framework.runtime,
    framework.owner,
    framework.nativeOwner,
    framework.scheduler,
    framework.aeolia,
    framework.hosting,
  ];
  const urls = new Set<string>();

  for (const reference of direct) {
    const row = sources.get(reference.filename);

    if (!row || row.moduleURL !== reference.moduleURL || urls.has(reference.moduleURL))
      throw new TypeError(
        "Development SSR framework references differ from their unique source rows",
      );

    urls.add(reference.moduleURL);
  }

  if (sources.size === 0 || manifests.size === 0)
    throw new TypeError("Development SSR framework source and manifest closure must be nonempty");

  for (const [filename, manifest] of manifests) {
    if (
      filename !== manifest.filename ||
      manifest.moduleURL !==
        canonicalFileURL(manifest.moduleURL, filename, "framework manifest URL")
    )
      throw new TypeError(
        "Development SSR framework manifest map differs from its canonical source identity",
      );
  }
}

function snapshotIssuedSelection(
  value: IssuedSelectionSnapshotInputV1,
): DevelopmentSsrSelectionSnapshotV1 {
  return Object.freeze({
    version: 1,
    requestId: value.requestId,
    cutDigest: value.cutDigest,
    inputSelectionIdentity: value.inputSelectionIdentity,
    inputCut: value.inputCut,
    projectRoot: value.projectRoot,
    deployment: value.deployment,
    nativePolicy: value.nativePolicy,
    frameworkSources: value.frameworkSources,
    frameworkManifests: value.frameworkManifests,
    framework: value.framework,
  });
}
