import { createHash } from "node:crypto";
import { relative, resolve } from "node:path";
import {
  MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH,
  MAX_COMPILED_NATIVE_MARKUP_SITES,
  comparePropsEvidence,
  compareNativeMarkupEvidence,
  compareTypeEvidence,
  readCompiledUpdateSemanticAbi,
} from "hesperia/runtime";
import type {
  CompiledCompatibleFacts,
  CompiledNativeMarkupEvidence,
  CompiledPropsEvidence,
  CompiledTypeEvidence,
  CompiledRootPolicyEvidence,
  CompiledUpdateFacts,
  CompiledProjectPolicy,
  ResolvedGeneratedAssets,
} from "hesperia/runtime";
import { readResolvedGeneratedAssets } from "hesperia/runtime";
import { compareRoutes, type RouteManifest, type RouteNode } from "hesperia/routing";
import { issueManagedRouteProjection, type ManagedRouteImportSite } from "./checking-origin.ts";
import { managedNativeUseSiteIdForSourceSite } from "./generate.ts";
import {
  managedFunctionCreationSiteIdForSourceSite,
  type GeneratedFunctionCreationPlacement,
  type GeneratedFunctionCreationRole,
} from "./generate.ts";
import type { ClientBinding } from "./generate.ts";
import type {
  AnalyzedRenderComponent,
  CompiledRenderPlan,
  RenderPlanAnalysis,
} from "./render-plan.ts";
import type { BrowserModuleBindingsEvidence, CheckedNativeMarkupContext } from "./checking.ts";
import {
  isCurrentCheckedNativeMarkupContext,
  isRetainedCheckedNativeMarkupContext,
} from "./checking.ts";
import {
  isCanonicalChild,
  type CanonicalExpression,
  type CanonicalElement,
  type CanonicalModule,
  type CanonicalPattern,
  type CanonicalStatement,
} from "./ir.ts";
import {
  issuedNativeMarkupContextEvidence,
  issuedProjectTypingEvidence,
  compileResultFingerprint,
  readBrowserCompilationResolution,
} from "./typing-inputs.ts";
import type {
  CheckedComponentTypingEvidence,
  CheckedPropsEvidence,
  CheckedTypeEvidence,
  StaticProjectPolicyEvidence,
  SealedProjectTypingEvidence,
  BrowserCompilationResolutionSnapshot,
} from "./typing-inputs.ts";
import type { ProjectCompilation } from "./project-compilation.ts";
import type { SvgSourceRangeResolver } from "./svg-advisory-facts.ts";
import type { CompileResult } from "./compilation.ts";
import {
  authoredMarkupRangeResolver,
  matchesStartupNormalization,
  readEmittedAnalysisReferenceSource,
  type EmittedAnalysisReferenceSource,
  type ModuleAnalysis,
} from "./compilation.ts";
import type { ModuleResolver } from "./module-resolution.ts";
import { compatibleStateSiteCapture } from "./compatible-state-sites.ts";
import { normalizeFilename } from "./utils.ts";
import { checkedDataEncoding, checkedObjectIdentity } from "./checked-emission.ts";
import {
  analyzeRouteModule,
  type RouteGuardArtifact,
  type RouteSourceModule,
} from "./route-analysis.ts";
import type {
  RouteDiagnostic,
  RouteRequestMembers,
  SourcedRouteRenderPolicy,
} from "./route-analysis.ts";
import {
  analyzeManagedFinalBytes,
  analyzeManagedPhysicalRuntimeClosure,
  matchesMappedDevelopmentDefinitionsEdge,
  readFinalManagedNativeUseFactoryScope,
  readFinalManagedNativeUseReservations,
  readFinalManagedFunctionCreations,
  readFinalManagedQualifiedNativeUseCalls,
  readAuthoredStartupUseSite,
  readFinalManagedNativeProducerUseSite,
  readFinalManagedJavaScriptReferenceLiterals,
  readFinalManagedImportExpressionSites,
  readCurrentManagedFinalBytesResult,
  readCurrentManagedRouteGuardCohorts,
  readCurrentManagedPhysicalRuntimeClosureResult,
  runtimeEntryClosureHash,
  verifyGeneratedManagedImport,
} from "./capability-analysis.ts";
import type {
  CapabilityDiagnostic,
  FinalManagedByteRow,
  FinalManagedBytesResult,
  FinalManagedSourceMapRow,
  GeneratedManagedProgramSource,
  ManagedRouteGuardCohortInput,
  ManagedImportSite,
  PhysicalRuntimeClosureResult,
  FinalManagedNativeProducerUseSite,
  FinalManagedJavaScriptReferenceLiteral,
  PreloadedRuntimeImport,
  RuntimeClosureReference,
  RuntimeEntryClosure,
  FinalManagedQualifiedNativeUseCallInput,
  FinalManagedFunctionCreationManifestInput,
} from "./capability-analysis.ts";

type CompiledRouteComposition = CompiledUpdateFacts["compositions"][number];

/** Inputs shared by the real source analyzer and its compiler caller. */
export interface CompatibleCompileOptions {
  /** Stable module preservation namespace supplied independently of build revisions. */
  readonly identity: string;
  /** Immutable candidate build identity. */
  readonly revision: string;
  /** Complete required stylesheet assets for this affected module. */
  readonly requiredCss?: readonly string[];
  /** Transitive semantic proofs for actual non-client imported dependencies. */
  readonly dependencies?: Readonly<Record<string, string>>;
}

/** Capture refusal categories.
 * `unknown-types` lacks a comparable type location; `project-policy` lacks a resolved root policy;
 * `incomplete-evidence` lacks a required source or HMR join; `unsafe-evaluation` has checking or
 * emission errors; `definitions-unavailable` lacks a qualified definitions artifact.
 */
export type CompatibleUpdateReloadReason =
  | "unknown-types"
  | "project-policy"
  | "incomplete-evidence"
  | "unsafe-evaluation"
  | "definitions-unavailable";

type CompatibleFactoryMetadata = NonNullable<CompileResult["compatible"]>;

/** One exact compiler-emitted module factory and its source/component facts. */
export interface CompatibleUpdateFactoryModule {
  /** Exact filename key from the final ProjectCompilation.modules map. */
  readonly filename: string;
  /** Same-analysis generated factory and semantic metadata from that compile result. */
  readonly compatible: CompatibleFactoryMetadata;
}

/** Whether the complete final compilation has one authentic factory row per typed module. */
export type CompatibleUpdateFactoryCohort =
  | {
      readonly kind: "complete";
      readonly modules: readonly CompatibleUpdateFactoryModule[];
    }
  | {
      readonly kind: "unproved";
      readonly reason: "module-population" | "missing-factory" | "invalid-factory";
    };

/** Compiler-only snapshot; it cannot issue the complete Host-bound update facts. */
export interface CompatibleUpdateCaptureResult {
  /** The captured compilation has a proof gap that requires a full page reload. */
  readonly kind: "reload-only";
  /** Blocking capture boundary that explains why compatible publication was refused. */
  readonly reason: CompatibleUpdateReloadReason;
  /** Exact emitted factory cohort, independent of the semantic reload-only decision below. */
  readonly factoryCohort: CompatibleUpdateFactoryCohort;
  /** Compiler-issued static values, separate from the later Host generated-assets binding. */
  readonly staticProjectPolicy?: Extract<StaticProjectPolicyEvidence, { readonly kind: "checked" }>;
}

/** Compiler inputs from the exact checking/emission cohort used for an update attempt. */
export interface CompatibleUpdateCaptureInput {
  /** The final Tooling-projected compilation, including its private issued typing binding. */
  readonly compilation: ProjectCompilation;
  /** Immutable build revision represented by this candidate. */
  readonly revision: string;
  /** Exact public static-file URL inventory captured by the same build. */
  readonly publicFilePaths: readonly string[];
}

/** One browser route table and its exact scanner/build inputs from the normal CSR producer. */
export interface CompatibleUpdateRouteInput {
  readonly root: string;
  readonly applicationFilename: string;
  readonly manifest: RouteManifest;
  readonly routeTable: {
    readonly filename: string;
    readonly source: string;
    readonly modules: ReadonlyMap<string, string>;
  };
  readonly routeBuild: {
    readonly diagnostics: readonly RouteDiagnostic[];
    readonly renderPolicies: readonly {
      readonly routeFilename: string;
      readonly policy: SourcedRouteRenderPolicy;
    }[];
    readonly requestMembers: readonly {
      readonly routeFilename: string;
      readonly requestMembers: RouteRequestMembers;
    }[];
    readonly guards: readonly ManagedRouteGuardCohortInput[];
  };
  readonly styleMetadata: {
    readonly compositions: readonly {
      readonly compositionId: string;
      readonly entries: readonly string[];
      readonly styles: readonly string[];
    }[];
    readonly views: ReadonlyMap<
      string,
      {
        readonly page?: CompatibleUpdateRouteViewStyles;
        readonly notFound?: CompatibleUpdateRouteViewStyles;
      }
    >;
  };
}

/** Exact per-view style references emitted into the real browser route table. */
export interface CompatibleUpdateRouteViewStyles {
  readonly destination: string;
  readonly loading: string;
  readonly errors: readonly {
    readonly boundaryNodeId: string;
    readonly compositionId: string;
  }[];
}

interface CompatibleRouteAdmissionEvidence {
  readonly matcher: {
    readonly id: string;
    readonly pattern: string;
    readonly segments: RouteNode["segments"];
  };
  readonly routeDeclarations: readonly {
    readonly filename: string;
    readonly version: RouteRequestMembers["version"];
    readonly declarations: RouteRequestMembers["declarations"];
  }[];
  readonly renderPolicies: CompatibleUpdateRouteInput["routeBuild"]["renderPolicies"];
  readonly guards: readonly {
    readonly routeFilename: string;
    readonly outputUrl: string;
  }[];
  readonly publicFilePaths: readonly string[];
}

/** Full raw tuple retained from the real Tooling style-topology producer. */
export interface CompatibleUpdateStyleInput {
  readonly root: string;
  readonly sources: ReadonlyMap<
    string,
    {
      readonly filename: string;
      readonly authored: string;
      readonly current: string;
      readonly map?: {
        readonly version: 3;
        readonly sources: readonly string[];
        readonly names: readonly string[];
        readonly mappings: string;
        readonly sourcesContent?: readonly (string | null)[];
      };
    }
  >;
  readonly topologyCompilation: ProjectCompilation;
  readonly resolution: ModuleResolver;
  readonly preparedStyles: readonly {
    readonly importer: string;
    readonly filename: string;
    readonly origin: { readonly filename: string; readonly start: number; readonly end: number };
  }[];
  readonly generatedStyles: readonly {
    readonly id: string;
    readonly owner:
      | { readonly kind: "application" }
      | { readonly kind: "component"; readonly id: string };
    readonly css: string;
    readonly inputFilename?: string;
    readonly assetReferences?: readonly {
      readonly filename: string;
      readonly origin: {
        readonly filename: string;
        readonly start?: number;
        readonly end?: number;
      };
    }[];
    readonly origin: { readonly filename: string; readonly start: number; readonly end: number };
    readonly map?: {
      readonly version: 3;
      readonly sources: readonly string[];
      readonly names: readonly string[];
      readonly mappings: string;
      readonly sourcesContent?: readonly (string | null)[];
    };
  }[];
  readonly bundledRoots: readonly {
    readonly id: string;
    readonly source: string;
    readonly path: string;
    readonly revision: string;
    readonly dependencies: readonly string[];
    readonly outputs: readonly string[];
    readonly href?: string;
  }[];
  readonly bundledFiles: ReadonlyMap<string, Blob>;
  readonly authoredOffset: (filename: string, generatedOffset: number) => number;
  readonly markupStyleImports: readonly {
    readonly importer: string;
    readonly origin: { readonly filename: string; readonly start: number; readonly end: number };
    readonly ownerId: string;
    readonly styleIds: readonly string[];
  }[];
  readonly topology: {
    readonly entries: readonly {
      readonly entryId: string;
      readonly closure: readonly string[];
    }[];
    readonly owners: readonly {
      readonly ownerId: string;
      readonly styles: readonly string[];
    }[];
  };
}

/** Exact compiler issue reasons; no caller-provided fact arrays or success flags are accepted. */
export type CompiledUpdateIssueReason =
  | "typing-capture"
  | "type-query-capture"
  | "browser-binding-capture"
  | "route-role-capture"
  | "route-admission-capture"
  | "style-topology-capture"
  | "managed-import-source"
  | "runtime-semantic-abi"
  | "project-policy"
  | "final-host-binding"
  | "final-byte-analysis";

/** Private one-shot preparation handle retained only inside the original Compiler process. */
declare const preparedCompiledUpdateFactsBrand: unique symbol;
export interface PreparedCompiledUpdateFacts {
  readonly [preparedCompiledUpdateFactsBrand]: never;
}

export interface PrepareCompiledUpdateFactsInput {
  readonly compilation: ProjectCompilation;
  readonly browserResolver: ModuleResolver;
  readonly revision: string;
  /** The original UUIDv4 reserved before managed browser preparation began. */
  readonly assetAttemptId: string;
  readonly publicFilePaths: readonly string[];
  readonly generatedProgram: GeneratedManagedProgramSource;
  /** The authored startup is emitted separately from ordinary project modules. */
  readonly startupEmission?: {
    readonly reference: ManagedWorkerGeneratedReferenceSource;
    readonly actualAnalysis: ModuleAnalysis;
    readonly actualCompileResult: CompileResult;
    readonly emittedProgram: GeneratedManagedProgramSource;
    readonly generatedGraph: NonNullable<
      Parameters<typeof verifyGeneratedManagedImport>[0]["generatedGraph"]
    >;
    readonly output: ManagedWorkerDevelopmentResourceInput;
  };
  readonly physicalRuntimeProgram: GeneratedManagedProgramSource;
  /** Actual worker producer sources and their exact resource-reference sites. */
  readonly generatedReferences: readonly ManagedWorkerGeneratedReferenceSource[];
  readonly route: CompatibleUpdateRouteInput;
  readonly style: CompatibleUpdateStyleInput;
}

export type ManagedWorkerProducerKind =
  | "compiler-emission"
  | "compatible-definitions"
  | "route-table"
  | "route-guard"
  | "style-plan"
  | "style-bundle"
  | "native-css"
  | "plugin-css"
  | "startup"
  | "runtime-entry";

export interface ManagedWorkerReferenceTargetInput {
  /** Exact original BuildArtifact, Blob, or producer-owned output object. */
  readonly actualResource: object;
  readonly resourceOriginKey: string;
  readonly artifactPath: string;
  readonly url: string;
  readonly mediaType: string;
  readonly assetAttemptId: string;
  readonly producerKind: ManagedWorkerProducerKind;
}

export interface ManagedWorkerGeneratedReferenceSite {
  readonly declarationKey: string;
  readonly role: string;
  readonly resourceOriginKey: string;
  readonly sourceCoordinateUnit: "utf16";
  /** Half-open offsets into the exact captured producer source. */
  readonly span: { readonly start: number; readonly end: number };
  readonly decodedValue: string;
  readonly tokenEncoding?: "json-string";
  /** Full native ImportExpression/producer loader expression used to derive nativeSiteId. */
  readonly nativeImportSpan?: { readonly start: number; readonly end: number };
  /** Actual producer-issued token span for the site ID literal in the same loader. */
  readonly siteIdSpan?: { readonly start: number; readonly end: number };
  readonly nativeUsePortName?: string;
  readonly nativeUseSpanName?: string;
  readonly nativeUsePermitName?: string;
  readonly callableIdentifier?: string;
  readonly callableSpan?: { readonly start: number; readonly end: number };
  /** Late-bound only against the exact unique resource row at issue time. */
  /** Present only for an actual native ImportExpression reference. */
  readonly nativeSiteId?: string;
  /** Original producer target; the exact object must join to one issued resource row. */
  readonly target: ManagedWorkerReferenceTargetInput;
}

export type ManagedWorkerGeneratedReferenceSource =
  | {
      readonly kind: "compiler-emission";
      readonly filename: string;
      readonly actualAnalysis: ModuleAnalysis;
      readonly actualCompileResult: CompileResult;
      readonly metadata?: Readonly<Record<string, unknown>>;
      readonly sites: readonly ManagedWorkerGeneratedReferenceSite[];
    }
  | {
      readonly kind: Exclude<ManagedWorkerProducerKind, "compiler-emission">;
      readonly filename: string;
      readonly source: string;
      readonly sourceCoordinateUnit: "utf16";
      readonly actualProducer: object;
      readonly metadata?: Readonly<Record<string, unknown>>;
      readonly sites: readonly ManagedWorkerGeneratedReferenceSite[];
    };

export interface ManagedWorkerSourceMapSourceBindingInput {
  readonly index: number;
  readonly sourceOriginKey: string;
  readonly sourceKind: "authored-source" | "normalized-source" | "emitted-code" | "producer-source";
  readonly producerKind: ManagedWorkerProducerKind;
  readonly filename: string;
  readonly sourcePath: string;
  readonly sourceText?: string | null;
  readonly actualSourceProducer: object;
}

export interface ManagedWorkerSourceMapInput {
  /** Stable source resource identity that owns this exact map artifact. */
  readonly resourceOriginKey: string;
  /** Exact output resource object whose Bun/CompileResult producer emitted this map. */
  readonly actualOutputResource: object;
  readonly artifactPath: string;
  readonly url: string;
  readonly bytes: Uint8Array;
  /** Decoded complete map object corresponding to these exact bytes. */
  readonly fields: Readonly<Record<string, unknown>>;
  /** Exact original map owner/artifact objects retained only by the worker issuer. */
  readonly actualMapProducer: object;
  readonly actualMapArtifact: object;
  readonly sourceBindings: readonly ManagedWorkerSourceMapSourceBindingInput[];
  /** Exact raw JSON field tokens whose attempt-derived values came from this map producer. */
  readonly fieldReferences?: readonly ManagedWorkerSourceMapFieldReferenceInput[];
  readonly rawReferenceSites?: readonly ManagedWorkerResourceReferenceSite[];
  readonly servedReferenceSites?: readonly ManagedWorkerResourceReferenceSite[];
}

export interface ManagedWorkerSourceMapFieldReferenceInput {
  readonly jsonPath: readonly (string | number)[];
  readonly tokenSpan: { readonly start: number; readonly end: number };
  readonly decodedValue: string;
  readonly actualMapProducer: object;
  readonly actualMapArtifact: object;
  readonly origin:
    | {
        readonly kind: "generated-output";
        readonly actualOutputResource: object;
        readonly resourceOriginKey: string;
      }
    | {
        readonly kind: "source";
        readonly index: number;
        readonly actualSourceProducer: object;
        readonly sourceOriginKey: string;
      };
}

export interface ManagedWorkerSourceMapFieldReferenceSnapshot {
  readonly jsonPath: readonly (string | number)[];
  readonly tokenSpan: { readonly start: number; readonly end: number };
  readonly decodedValue: string;
  readonly fieldKind: "file" | "source";
  readonly index?: number;
  readonly resourceOriginKey: string;
}

export interface ManagedWorkerSourceMapSnapshot {
  readonly resourceOriginKey: string;
  readonly artifactPath: string;
  readonly url: string;
  readonly bytes: Uint8Array;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly sourceBindings: readonly Omit<
    ManagedWorkerSourceMapSourceBindingInput,
    "actualSourceProducer"
  >[];
  readonly fieldReferences: readonly ManagedWorkerSourceMapFieldReferenceSnapshot[];
  readonly rawReferenceSites?: readonly ManagedWorkerResourceReferenceSite[];
  readonly servedReferenceSites?: readonly ManagedWorkerResourceReferenceSite[];
}

export interface ManagedWorkerResourceReferenceSite {
  readonly declarationKey: string;
  readonly role: string;
  readonly resourceOriginKey: string;
  readonly sourceCoordinateUnit: "byte" | "utf16";
  readonly span: { readonly start: number; readonly end: number };
  readonly decodedValue: string;
  /** The original source site that produced this final byte token. */
  readonly producerKind: ManagedWorkerProducerKind;
  readonly producerFilename: string;
  readonly producerSpan: { readonly start: number; readonly end: number };
  /** Final JavaScript token kind; other resource syntaxes use their own validated token kind. */
  readonly syntaxKind: "js-string-literal" | "js-import-specifier" | "json-string" | "css-url";
  /** Full actual final ImportExpression span for `js-import-specifier` sites. */
  readonly importSpan?: { readonly start: number; readonly end: number };
  /** Exact JSON property/index path for JSON or source-map string tokens. */
  readonly jsonPath?: readonly (string | number)[];
}

export interface ManagedWorkerDevelopmentResourceInput {
  readonly actualResource: object;
  readonly resourceOriginKey: string;
  readonly producerKind: ManagedWorkerProducerKind;
  readonly artifactPath: string;
  readonly url: string;
  readonly mediaType: string;
  readonly assetAttemptId?: string;
  readonly rawBytes: Uint8Array;
  readonly servedBytes: Uint8Array;
  readonly rawMap?: ManagedWorkerSourceMapInput;
  readonly servedMap?: ManagedWorkerSourceMapInput;
  /** Exact raw/served AST/token spans paired to original producer declarations. */
  readonly rawReferenceSites?: readonly ManagedWorkerResourceReferenceSite[];
  readonly servedReferenceSites?: readonly ManagedWorkerResourceReferenceSite[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** Full worker observations captured before the unchanged legacy result is projected. */
export interface ManagedDevelopmentOutputObservation {
  readonly kind: "managed-worker-development-output";
  readonly version: 1;
  readonly assetAttemptId: string;
  /** Actual Runtime-managed native site selected for candidate definition loading. */
  readonly definitionsImportSiteId?: string;
  readonly complete: boolean;
  readonly unprovedReasons: readonly string[];
  readonly generatedProgram: { readonly filename: string; readonly source: string };
  readonly physicalRuntimeProgram: { readonly filename: string; readonly source: string };
  readonly sourceRows: readonly {
    readonly producerKind: ManagedWorkerProducerKind;
    readonly filename: string;
    readonly source: string;
    readonly siteSource: string;
    readonly sourceCoordinateUnit: "utf16";
    readonly metadata?: Readonly<Record<string, unknown>>;
    readonly emissionIndex?: number;
    readonly sites: readonly {
      readonly declarationKey: string;
      readonly role: string;
      readonly resourceOriginKey: string;
      readonly sourceCoordinateUnit: "utf16";
      readonly span: { readonly start: number; readonly end: number };
      readonly decodedValue: string;
      readonly tokenEncoding?: "json-string";
      readonly nativeImportSpan?: { readonly start: number; readonly end: number };
      readonly siteIdSpan?: { readonly start: number; readonly end: number };
      readonly nativeUsePortName?: string;
      readonly nativeUseSpanName?: string;
      readonly nativeUsePermitName?: string;
      readonly callableIdentifier?: string;
      readonly callableSpan?: { readonly start: number; readonly end: number };
      readonly resourceIndex: number;
      readonly nativeSiteId?: string;
    }[];
  }[];
  readonly emissions: readonly {
    readonly filename: string;
    readonly optionsEncoding: string;
    readonly optionsComparisonEncoding: string;
    readonly compileResultEncoding: string;
    readonly compileResultComparisonEncoding: string;
    readonly authoredSource: string;
    readonly normalizedSource: string;
    readonly emittedCode: string;
    readonly emittedMapPresent: boolean;
    readonly emittedMapEncoding?: string;
    readonly emittedMapBytes?: Uint8Array;
    readonly emittedMapFields?: Readonly<Record<string, unknown>>;
    readonly compatibleFactoryCode?: string;
    readonly nativeUseShape?: {
      readonly factoryType: string;
      readonly factoryBoundary?: {
        readonly factoryName: string;
        readonly portName: string;
        readonly spanName: string;
        readonly functionSpan: { readonly start: number; readonly end: number };
        readonly enterCallSpan: { readonly start: number; readonly end: number };
        readonly leaveCallSpan: { readonly start: number; readonly end: number };
      };
      readonly nativeSites: readonly {
        readonly siteId: string;
        readonly sourceSpan: { readonly start: number; readonly end: number };
        readonly specifier: string;
        readonly assetAttemptId: string;
        readonly callableIndex: number;
      }[];
      readonly callables: readonly {
        readonly sourceSpan: { readonly start: number; readonly end: number };
        readonly name: string;
        readonly async: boolean;
        readonly generator: boolean;
        readonly completion: "synchronous" | "async" | "generator" | "unproved";
        readonly nativeSiteIds: readonly string[];
      }[];
      readonly capturesAndCalls: readonly {
        readonly fromSpan: { readonly start: number; readonly end: number };
        readonly toSpan: { readonly start: number; readonly end: number };
        readonly kind: "capture" | "call";
        readonly span: { readonly start: number; readonly end: number };
      }[];
      readonly qualifiedCalls: readonly {
        readonly edgeId: string;
        readonly portName: string;
        readonly parentSpanName: string;
        readonly callerName: string;
        readonly calleeName: string;
        readonly callSpan: { readonly start: number; readonly end: number };
        readonly callerSpan: { readonly start: number; readonly end: number };
        readonly calleeSpan: { readonly start: number; readonly end: number };
        readonly wrapperSpan: { readonly start: number; readonly end: number };
        readonly markerSpan: { readonly start: number; readonly end: number };
        readonly invocationSpan: { readonly start: number; readonly end: number };
        readonly callerFunctionSpan: { readonly start: number; readonly end: number };
        readonly calleeFunctionSpan: { readonly start: number; readonly end: number };
        readonly emittedCoordinateUnit: "utf8-byte";
      }[];
      readonly functionCreations: readonly {
        readonly siteId: string;
        readonly discriminator: string;
        readonly componentPreservation: string;
        readonly sourceSpan: { readonly start: number; readonly end: number };
        readonly role: GeneratedFunctionCreationRole;
        readonly placement: GeneratedFunctionCreationPlacement;
        readonly functionKind:
          | "FunctionDeclaration"
          | "FunctionExpression"
          | "ArrowFunctionExpression";
        readonly callableKind: "direct-expression" | "property-value" | "binding";
        readonly callableName?: string;
        readonly functionName?: string;
        readonly ownerKind: "owner-binding" | "owner-local" | "environment-read";
        readonly ownerName?: string;
        readonly ownerSlot?: string;
        readonly emittedOperationSpan: { readonly start: number; readonly end: number };
        readonly emittedSiteIdTokenSpan: { readonly start: number; readonly end: number };
        readonly emittedFunctionSpan: { readonly start: number; readonly end: number };
        readonly emittedCoordinateUnit: "utf8-byte";
      }[];
      readonly functionCreationManifests: readonly {
        readonly componentPreservation: string;
        readonly sourceSpan: { readonly start: number; readonly end: number };
        readonly siteIds: readonly string[];
        readonly rebindName: string;
        readonly compatibleOptionsSpan: { readonly start: number; readonly end: number };
        readonly manifestPropertySpan: { readonly start: number; readonly end: number };
        readonly siteIdsSpan: { readonly start: number; readonly end: number };
        readonly emittedSiteIdTokenSpans: readonly {
          readonly start: number;
          readonly end: number;
        }[];
        readonly emittedCoordinateUnit: "utf8-byte";
      }[];
      readonly complete: boolean;
      readonly unprovedReasons: readonly string[];
    };
  }[];
  readonly resources: readonly {
    readonly resourceOriginKey: string;
    readonly producerKind: ManagedWorkerProducerKind;
    readonly artifactPath: string;
    readonly url: string;
    readonly mediaType: string;
    readonly assetAttemptId?: string;
    readonly rawBytes: Uint8Array;
    readonly servedBytes: Uint8Array;
    readonly rawMap?: ManagedWorkerSourceMapSnapshot;
    readonly servedMap?: ManagedWorkerSourceMapSnapshot;
    readonly rawReferenceSites?: readonly ManagedWorkerResourceReferenceSite[];
    readonly servedReferenceSites?: readonly ManagedWorkerResourceReferenceSite[];
    readonly metadata?: Readonly<Record<string, unknown>>;
  }[];
  readonly finalModules: readonly {
    readonly artifactPath: string;
    readonly moduleUrl: string;
    readonly byteDigest: string;
    readonly evaluation: "inert" | "unproved";
  }[];
  readonly finalImports: readonly {
    readonly importerArtifactPath: string;
    readonly importerUrl: string;
    readonly kind: "static" | "re-export" | "dynamic";
    readonly specifier?: string;
    readonly span: { readonly start: number; readonly end: number };
    readonly targetUrls: readonly string[];
    readonly sourceSiteTextMatch: boolean;
  }[];
  /** Exact final Host-frame rows received by the genuine worker issue path. */
  readonly hostFrame: readonly {
    readonly artifactPath: string;
    readonly url: string;
    readonly bytes: Uint8Array;
  }[];
  readonly runtimeClosure: RuntimeEntryClosure;
  readonly preloadedRuntimeImports: readonly PreloadedRuntimeImport[];
}

export type ManagedFunctionCreationReferenceEvidence =
  | {
      readonly kind: "unproved";
      readonly filename: string;
      readonly reasons: readonly string[];
    }
  | {
      readonly kind: "complete";
      readonly filename: string;
      readonly factoryCode: string;
      readonly factoryName: string;
      readonly factoryPortName: string;
      readonly functionCreations: NonNullable<
        ManagedDevelopmentOutputObservation["emissions"][number]["nativeUseShape"]
      >["functionCreations"];
      readonly functionCreationManifests: NonNullable<
        ManagedDevelopmentOutputObservation["emissions"][number]["nativeUseShape"]
      >["functionCreationManifests"];
    };

export interface ManagedDevelopmentOutputComparisonInput {
  readonly previous: {
    readonly worker: ManagedDevelopmentOutputObservation;
    readonly hosting: ManagedHostingDevelopmentOutputObservation;
  };
  readonly candidate: {
    readonly worker: ManagedDevelopmentOutputObservation;
    readonly hosting: ManagedHostingDevelopmentOutputObservation;
  };
}

export interface CompleteDevelopmentCorrespondence {
  readonly resources: readonly {
    readonly resourceOriginKey: string;
    readonly previousIndex: number;
    readonly candidateIndex: number;
  }[];
  readonly producerSources: readonly {
    readonly producerKind: ManagedWorkerProducerKind;
    readonly filename: string;
    readonly previousIndex: number;
    readonly candidateIndex: number;
  }[];
  readonly referencePairs: readonly {
    readonly declarationKey: string;
    readonly role: string;
    readonly resourceOriginKey: string;
  }[];
}

export type ManagedDevelopmentOutputComparison =
  | { readonly kind: "equivalent"; readonly correspondence: CompleteDevelopmentCorrespondence }
  | { readonly kind: "changed"; readonly reasons: readonly string[] }
  | { readonly kind: "unproved"; readonly diagnostics: readonly CapabilityDiagnostic[] };

/** Inert main-process Hosting observation from its separate private owner. */
export interface ManagedHostingDevelopmentOutputObservation {
  readonly kind: "managed-hosting-development-output";
  readonly version: 1;
  readonly assetAttemptId: string;
  readonly startupAsset: string;
  readonly hostArtifactsBundle: { readonly host: object; readonly artifacts: object };
  readonly host: object;
  readonly artifacts: object;
  readonly runtimeEntry: {
    readonly artifactPath: string;
    readonly mediaType: string;
    readonly sha256: string;
    readonly source: { readonly filename: string; readonly digest: string };
  };
  readonly resources: readonly {
    readonly resourceOriginKey: string;
    readonly artifact: object;
    readonly artifactPath: string | null;
    readonly url: string | null;
    readonly mediaType: string;
    readonly bytes: Uint8Array;
    readonly assetAttemptId: string;
    readonly producerKind: "hosting-document" | "hosting-wrapper";
  }[];
  readonly wrapper: {
    readonly url: string;
    readonly managedURL: string;
    readonly mediaType: string;
    readonly source: string;
    readonly bytes: Uint8Array;
    readonly sourceCoordinateUnit: "utf16";
    readonly importSites: readonly {
      readonly binding: "start" | "Runtime";
      readonly start: number;
      readonly end: number;
      readonly moduleSpecifier: ManagedHostingDevelopmentProducerReference;
    }[];
    readonly exportSites: readonly {
      readonly name: "Runtime" | "boot";
      readonly targetBinding: "Runtime" | "start";
      readonly start: number;
      readonly end: number;
      readonly sourceCoordinateUnit: "utf16";
      readonly initializerStart?: number;
      readonly initializerEnd?: number;
      readonly callStart?: number;
      readonly callEnd?: number;
    }[];
  };
  readonly document: {
    readonly url: null;
    readonly mediaType: string;
    readonly source: string;
    readonly bytes: Uint8Array;
    readonly sourceCoordinateUnit: "utf16";
    readonly scriptAttributeSites: readonly {
      readonly attribute: "src";
      readonly start: number;
      readonly end: number;
      readonly valueStart: number;
      readonly valueEnd: number;
      readonly value: string;
      readonly escapedValue: string;
      readonly sourceCoordinateUnit: "utf16";
      readonly reference: ManagedHostingDevelopmentProducerReference;
    }[];
  };
}

export interface ManagedHostingDevelopmentProducerReference {
  readonly declarationKey: string;
  readonly role: string;
  readonly resourceOriginKey: string;
  readonly decodedValue: string;
  readonly sourceCoordinateUnit: "utf16";
  readonly start: number;
  readonly end: number;
  readonly target: {
    readonly artifact: object;
    readonly artifactPath: string | null;
    readonly url: string | null;
    readonly mediaType: string;
    readonly assetAttemptId: string;
    readonly producerKind: "captured-startup" | "hosting-wrapper";
  };
}

export type PrepareCompiledUpdateFactsResult =
  | { readonly kind: "prepared"; readonly prepared: PreparedCompiledUpdateFacts }
  | { readonly kind: "unproved"; readonly reasons: readonly CompiledUpdateIssueReason[] };

export interface AnalyzePreparedCompiledUpdateFinalBytesInput {
  readonly prepared: PreparedCompiledUpdateFacts;
  readonly entryUrl: string;
  readonly deploymentBase: string;
  /** Complete main plus route-guard JavaScript cohort in original build and route order. */
  readonly outputs: readonly FinalManagedByteRow[];
  /** Exact main BuildResult JavaScript rows used by physical Runtime analysis. */
  readonly physicalOutputs: readonly FinalManagedByteRow[];
  /** Full route-guard cohorts retained by the original prepared route capture. */
  readonly guardCohorts: readonly ManagedRouteGuardCohortInput[];
  readonly runtimeReference:
    | { readonly kind: "initial-build" }
    | { readonly kind: "retained-original"; readonly closure: RuntimeClosureReference };
}

export interface AnalyzePreparedCompiledUpdatePhysicalRuntimeInput {
  readonly prepared: PreparedCompiledUpdateFacts;
  readonly entry: { readonly artifactPath: string; readonly moduleUrl: string };
  readonly deploymentBase: string;
  readonly outputs: readonly FinalManagedByteRow[];
  readonly sourceMaps: readonly FinalManagedSourceMapRow[];
}

export interface IssueCompiledUpdateFactsInput {
  readonly prepared: PreparedCompiledUpdateFacts;
  /** Exact worker resource captures and Host frame from this managed attempt. */
  readonly development: {
    readonly assetAttemptId: string;
    readonly resources: readonly ManagedWorkerDevelopmentResourceInput[];
  };
  /** Actual selected definitions entry from the same Bun BuildResult and worker resources. */
  readonly definitionsEntryAssociation: ManagedDefinitionsEntryAssociationInput;
  readonly projectPolicy: CompiledProjectPolicy;
  readonly generatedAssets: ResolvedGeneratedAssets;
  readonly entryUrl: string;
  readonly deploymentBase: string;
  readonly outputs: readonly FinalManagedByteRow[];
  readonly finalBytesResult: FinalManagedBytesResult;
  readonly physicalRuntimeResult: PhysicalRuntimeClosureResult;
  readonly hostedAssets: readonly {
    readonly artifactPath: string;
    readonly url: string;
    readonly bytes: Uint8Array;
  }[];
}

export interface ManagedDefinitionsEntryAssociationInput {
  readonly buildRoot: string;
  readonly actualDefinitionsResource: object;
  readonly resourceOriginKey: string;
  readonly artifactPath: string;
  readonly url: string;
  readonly assetAttemptId: string;
  readonly actualEntryAssociation: {
    readonly requestedEntryPoint: string;
    readonly resolvedModuleId: string;
    readonly namespace: "hesperia-generated";
  };
  readonly actualMetadataOutput: {
    readonly record: object;
    readonly key: string;
    readonly path: string;
    readonly entryPoint: string;
  };
  readonly actualProducer: object;
}

export type IssueCompiledUpdateFactsResult =
  | {
      readonly kind: "issued";
      readonly facts: CompiledUpdateFacts;
      readonly runtimeClosure: RuntimeEntryClosure;
      readonly preloadedRuntimeImports: readonly PreloadedRuntimeImport[];
    }
  | { readonly kind: "unproved"; readonly reasons: readonly CompiledUpdateIssueReason[] };

interface PreparedCompiledUpdateFactsState {
  readonly handle: PreparedCompiledUpdateFacts;
  readonly input: PrepareCompiledUpdateFactsInput;
  readonly typing: SealedProjectTypingEvidence;
  readonly resolverSnapshot: BrowserCompilationResolutionSnapshot;
  readonly site: ManagedImportSite;
  readonly generatedProgramFingerprint: string;
  readonly verifiedProgram: GeneratedManagedProgramSource;
  readonly startupEmission: PrepareCompiledUpdateFactsInput["startupEmission"];
  readonly physicalRuntimeProgramFingerprint: string;
  readonly compiledFacts: CompiledCompatibleFacts;
  readonly compositions: readonly CompiledRouteComposition[];
  readonly graphHash: string;
  readonly styleTopologyHash: string;
  readonly routeFingerprint: string;
  readonly routeGuardCohorts: readonly ManagedRouteGuardCohortInput[];
  readonly styleFingerprint: string;
  readonly authoredOffset: CompatibleUpdateStyleInput["authoredOffset"];
  readonly styleBlobs: ReturnType<typeof styleBlobRows>;
  readonly moduleFingerprints: readonly {
    readonly filename: string;
    readonly fingerprint: string;
  }[];
  readonly generatedReferenceSnapshot: ManagedWorkerPreparedReferenceSnapshot;
}

type ManagedWorkerPreparedSourceRow = Omit<
  ManagedDevelopmentOutputObservation["sourceRows"][number],
  "sites"
> & {
  readonly sites: readonly Omit<
    ManagedDevelopmentOutputObservation["sourceRows"][number]["sites"][number],
    "resourceIndex"
  >[];
};

interface ManagedWorkerPreparedReferenceSnapshot {
  readonly rows: readonly ManagedWorkerPreparedSourceRow[];
  readonly emissions: ManagedDevelopmentOutputObservation["emissions"];
  readonly actualReferenceProducers: readonly object[];
  readonly referencedResourceOriginKeys: readonly string[];
  readonly referenceFingerprint: string;
}

interface ManagedWorkerIssuedObservationBinding {
  readonly observation: ManagedDevelopmentOutputObservation;
  readonly request: IssueCompiledUpdateFactsInput;
  readonly result: IssueCompiledUpdateFactsResult;
  readonly prepared: PreparedCompiledUpdateFactsState;
  readonly developmentFingerprint: string;
  readonly actualResources: readonly object[];
  readonly actualResourceInputs: readonly object[];
  readonly actualReferenceProducers: readonly object[];
  readonly issuedFactsFingerprint: string;
  readonly developmentInput: IssueCompiledUpdateFactsInput["development"];
  readonly definitionsEntryAssociation: IssueCompiledUpdateFactsInput["definitionsEntryAssociation"];
  readonly hostedAssetsInput: IssueCompiledUpdateFactsInput["hostedAssets"];
  readonly finalOutputsInput: IssueCompiledUpdateFactsInput["outputs"];
  readonly physicalOutputsInput: readonly FinalManagedByteRow[];
  readonly physicalRuntimeAttempt: PreparedCompiledUpdatePhysicalRuntimeAttempt;
  readonly finalBytesAttempt: PreparedCompiledUpdateFinalBytesAttempt;
  readonly physicalRuntimeResult: PhysicalRuntimeClosureResult;
}

interface PreparedCompiledUpdateFinalBytesAttempt {
  readonly entryUrl: string;
  readonly deploymentBase: string;
  readonly outputs: readonly FinalManagedByteRow[];
  readonly physicalOutputs: readonly FinalManagedByteRow[];
  readonly guardCohorts: readonly ManagedRouteGuardCohortInput[];
  readonly sourceMaps: readonly FinalManagedSourceMapRow[];
  readonly runtimeReference: AnalyzePreparedCompiledUpdateFinalBytesInput["runtimeReference"];
  readonly runtimeReferenceFingerprint: string;
  readonly physicalRuntimeResult: PhysicalRuntimeClosureResult;
  readonly result: FinalManagedBytesResult;
}

interface PreparedCompiledUpdatePhysicalRuntimeAttempt {
  readonly entry: AnalyzePreparedCompiledUpdatePhysicalRuntimeInput["entry"];
  readonly deploymentBase: string;
  readonly outputs: readonly FinalManagedByteRow[];
  readonly sourceMaps: readonly FinalManagedSourceMapRow[];
  readonly result: PhysicalRuntimeClosureResult;
}

const preparedCompiledUpdateFactsByHandle = new WeakMap<
  PreparedCompiledUpdateFacts,
  PreparedCompiledUpdateFactsState
>();
const preparedCompiledUpdateFinalBytesAttempted = new WeakSet<PreparedCompiledUpdateFacts>();
const preparedCompiledUpdateFinalBytesByHandle = new WeakMap<
  PreparedCompiledUpdateFacts,
  PreparedCompiledUpdateFinalBytesAttempt
>();
const preparedCompiledUpdatePhysicalRuntimeAttempted = new WeakSet<PreparedCompiledUpdateFacts>();
const preparedCompiledUpdatePhysicalRuntimeByHandle = new WeakMap<
  PreparedCompiledUpdateFacts,
  PreparedCompiledUpdatePhysicalRuntimeAttempt
>();
const issuedManagedDevelopmentOutputObservations = new WeakMap<
  object,
  ManagedWorkerIssuedObservationBinding
>();

function checkedStartupProgram(
  input: PrepareCompiledUpdateFactsInput,
): GeneratedManagedProgramSource | undefined {
  const startup = input.startupEmission;

  if (startup === undefined) return input.generatedProgram;

  const { reference, actualAnalysis, actualCompileResult, emittedProgram, output } = startup;
  const captured = readEmittedAnalysisReferenceSource(actualAnalysis, actualCompileResult);

  if (
    !captured ||
    !captured.emittedMapEncoding ||
    !captured.emittedMap ||
    reference.kind !== "startup" ||
    input.generatedReferences.filter((row) => row.kind === "startup").length !== 1 ||
    !input.generatedReferences.includes(reference) ||
    [...input.compilation.modules.values()].includes(actualCompileResult) ||
    reference.filename !== input.generatedProgram.filename ||
    reference.source !== input.generatedProgram.source ||
    captured.filename !== reference.filename ||
    captured.authoredSource !== reference.source ||
    emittedProgram.filename !== captured.filename ||
    emittedProgram.source !== captured.emittedCode ||
    !startup.generatedGraph ||
    !readBrowserCompilationResolution(
      input.compilation,
      input.browserResolver,
      input.assetAttemptId,
    )
  )
    return undefined;

  const attempts = reference.sites.filter((site) => site.role === "attempt-identity");
  const attempt = attempts[0];

  if (
    !attempt ||
    attempts.length !== 1 ||
    attempt.declarationKey !== "startup:asset-attempt" ||
    attempt.tokenEncoding !== "json-string" ||
    attempt.decodedValue !== input.assetAttemptId ||
    !sourceJsonStringMatches(reference.source, attempt.span, input.assetAttemptId) ||
    output.producerKind !== "startup" ||
    output.assetAttemptId !== input.assetAttemptId ||
    attempt.target.actualResource !== output.actualResource ||
    attempt.target.resourceOriginKey !== output.resourceOriginKey ||
    !output.rawMap ||
    !output.servedMap ||
    output.rawMap === output.servedMap ||
    output.rawMap.actualOutputResource !== output.actualResource ||
    output.servedMap.actualOutputResource !== output.actualResource
  )
    return undefined;

  for (const map of [output.rawMap, output.servedMap]) {
    const raw = map === output.rawMap;
    const matches = map.sourceBindings.filter((binding) => binding.producerKind === "startup");
    const binding = matches[0];

    if (
      matches.length !== 1 ||
      !binding ||
      binding.filename !== captured.filename ||
      binding.sourceKind !== (raw ? "emitted-code" : "producer-source") ||
      binding.sourceText !== (raw ? captured.emittedCode : captured.authoredSource) ||
      binding.actualSourceProducer !== (raw ? actualCompileResult : reference.actualProducer)
    )
      return undefined;
  }

  return emittedProgram;
}

/** Capture one semantic aggregate from the same sealed Project compilation and resolver. */
export function prepareCompiledUpdateFacts(
  input: PrepareCompiledUpdateFactsInput,
): PrepareCompiledUpdateFactsResult {
  const reasons = new Set<CompiledUpdateIssueReason>();
  const generatedReferenceSnapshot = snapshotManagedWorkerGeneratedReferences(
    input.compilation,
    input.generatedReferences,
    input.assetAttemptId,
    input.startupEmission,
  );

  if (!generatedReferenceSnapshot) reasons.add("final-host-binding");

  const typing = issuedProjectTypingEvidence(input.compilation);
  const entries = actualProjectCompilationEntries(input.compilation);
  const resolution = readBrowserCompilationResolution(input.compilation, input.browserResolver);
  const moduleEvidence = typing?.modules;

  if (!typing || !entries || !resolution || !moduleEvidence) {
    return unprovedCompiledUpdateFacts(["typing-capture", "browser-binding-capture"]);
  }

  const checkedProjectPolicy =
    typing.staticProjectPolicy.kind === "checked" ? typing.staticProjectPolicy.policy : undefined;

  if (
    input.style.resolution !== input.browserResolver ||
    !input.browserResolver.activeConditions.includes("browser") ||
    !typing.browserModuleBindings ||
    !browserModuleBindingsComplete(typing.browserModuleBindings)
  )
    reasons.add("browser-binding-capture");

  if (!typing.queryCapsules || !typingQueryCapsulesComplete(typing))
    reasons.add("type-query-capture");

  if (
    typing.checkingHasErrors ||
    typing.emissionHasErrors ||
    !typing.checkingResultJoin ||
    !typing.analysisJoin ||
    !typing.modulePopulationJoin ||
    moduleEvidence.length === 0 ||
    moduleEvidence.length !== entries.length ||
    typing.unavailableTypeLocations.some(
      (location) =>
        location === "state-value" ||
        location === "native-markup-context" ||
        location === "native-binding" ||
        location === "render-plan-preservation",
    )
  )
    reasons.add("typing-capture");

  if (!checkedProjectPolicy) reasons.add("project-policy");

  const normalizedProps = normalizeSealedComponentProps(typing);
  const matchedProps = normalizedProps
    ? captureMatchedComponentProps(input.compilation, typing, normalizedProps)
    : undefined;
  const nativeMarkup = issuedNativeMarkupContextEvidence(input.compilation);
  const factoryCohort = captureCompatibleUpdateFactoryCohort(
    {
      compilation: input.compilation,
      revision: input.revision,
      publicFilePaths: input.publicFilePaths,
    },
    typing,
    entries,
    matchedProps !== undefined,
  );

  if (!matchedProps || !nativeMarkup || factoryCohort.kind !== "complete")
    reasons.add("typing-capture");

  const moduleFingerprints: { filename: string; fingerprint: string }[] = [];
  const compiledComponents: CompiledCompatibleFacts["components"][number][] = [];
  const componentIdentities = new Set<string>();
  const requiredCss = new Set<string>();

  if (entries && typing && matchedProps && factoryCohort.kind === "complete") {
    for (const [filename, result] of entries) {
      moduleFingerprints.push({ filename, fingerprint: compileResultFingerprint(result) });
      const compatible = result.compatible;
      const stateCapture = compatibleStateSiteCapture(result);

      if (
        !compatible ||
        !result.renderPlan ||
        result.renderPlan.version !== 1 ||
        result.renderPlan.moduleId !== filename ||
        !stateCapture?.complete ||
        !stateCapture.stateValuesComplete ||
        stateCapture.facts !== compatible.facts ||
        !stateCapture.facts.evaluationSafe ||
        stateCapture.facts.version !== 3 ||
        stateCapture.facts.revision !== input.revision
      ) {
        reasons.add("typing-capture");
        continue;
      }

      for (const css of compatible.facts.requiredCss) {
        if (!css || requiredCss.has(css)) continue;
        requiredCss.add(css);
      }

      for (const fact of stateCapture.facts.components) {
        const props = matchedProps.get(fact.preservation);

        if (
          !props ||
          componentIdentities.has(fact.preservation) ||
          comparePropsEvidence(props, props).kind === "unproved" ||
          compareNativeMarkupEvidence(fact.nativeMarkup, fact.nativeMarkup).kind === "unproved"
        ) {
          reasons.add("typing-capture");
          continue;
        }

        componentIdentities.add(fact.preservation);
        compiledComponents.push(Object.freeze({ ...fact, props }));
      }
    }
  }

  const styleRoots = new Set(input.style.bundledRoots.map((root) => root.id));

  if ([...requiredCss].some((css) => !styleRoots.has(css))) reasons.add("style-topology-capture");

  const compiledFacts: CompiledCompatibleFacts = Object.freeze({
    version: 3,
    revision: input.revision,
    evaluationSafe: compiledComponents.length > 0 && reasons.size === 0,
    requiredCss: Object.freeze([...requiredCss].sort()),
    components: Object.freeze(compiledComponents),
  });

  const compositions = captureRouteCompositionFacts(
    input.route,
    input.assetAttemptId,
    input.style.topology,
    input.compilation,
    typing,
    compiledFacts,
    input.publicFilePaths,
    input.browserResolver,
  );

  if (!compositions) {
    reasons.add("route-role-capture");

    if (
      input.route.routeBuild.diagnostics.length > 0 ||
      input.route.routeBuild.renderPolicies.length > 0 ||
      input.route.routeBuild.guards.length > 0 ||
      input.route.routeBuild.requestMembers.some(
        ({ requestMembers }) => requestMembers.declarations.length > 0,
      )
    )
      reasons.add("route-admission-capture");
  }

  const styleTopologyHash = captureStyleTopologyHash(
    input.style,
    input.compilation,
    typing,
    input.browserResolver,
  );
  const styleFingerprint = styleInputFingerprint(input.style);

  if (!styleTopologyHash || !styleFingerprint) reasons.add("style-topology-capture");

  const verifiedProgram = checkedStartupProgram(input);

  if (!verifiedProgram) {
    reasons.add("managed-import-source");
    return unprovedCompiledUpdateFacts([...reasons]);
  }

  const generatedImport = verifyGeneratedManagedImport({
    compilation: input.compilation,
    browserResolver: input.browserResolver,
    generatedProgram: verifiedProgram,
    ...(input.startupEmission ? { generatedGraph: input.startupEmission.generatedGraph } : {}),
    physicalRuntimeProgram: input.physicalRuntimeProgram,
  });

  if (generatedImport.kind !== "verified") reasons.add("managed-import-source");

  const routeGuardCohorts =
    generatedImport.kind === "verified"
      ? readCurrentManagedRouteGuardCohorts(
          input.compilation,
          input.browserResolver,
          generatedImport.site,
          input.route.routeBuild.guards,
        )
      : undefined;

  if (routeGuardCohorts !== input.route.routeBuild.guards) reasons.add("route-admission-capture");

  if (
    reasons.size > 0 ||
    !compositions ||
    !styleTopologyHash ||
    !styleFingerprint ||
    generatedImport.kind !== "verified" ||
    !routeGuardCohorts
  )
    return unprovedCompiledUpdateFacts([...reasons]);

  const graphHash = hash({
    schema: "hesperia-compiler-checked-browser-graph-v1",
    modules: typing.modules.map((module) => ({
      filename: module.filename,
      sourceDigest: module.sourceDigest,
      checkingViewDigest: module.checkingViewDigest,
      checkedSemanticHash: module.checkedSemanticHash,
      checkedIrDigest: module.checkedIrDigest,
      checkedMetadataDigest: module.checkedMetadataDigest,
      emittedCodeDigest: module.emittedCodeDigest,
      emittedSemanticHash: module.emittedSemanticHash,
      emittedIrDigest: module.emittedIrDigest,
      renderPlanJoin: module.renderPlanJoin,
      components: module.components,
    })),
    queryCapsules: typing.queryCapsules,
    bindings: {
      programPopulation: typing.browserModuleBindings!.programPopulation,
      executableModules: typing.browserModuleBindings!.executableModules,
      roots: typing.browserModuleBindings!.roots,
      requests: typing.browserModuleBindings!.requests,
      analyses: typing.browserModuleBindings!.analyses,
      generatedAliasAnchors: typing.browserModuleBindings!.generatedAliasAnchors,
      resolver: typing.browserModuleBindings!.resolver,
    },
  });
  const routeFingerprint = routeInputFingerprint(input.route, input.publicFilePaths);
  const styleBlobs = styleBlobRows(input.style);
  const handle = Object.freeze({}) as PreparedCompiledUpdateFacts;

  preparedCompiledUpdateFactsByHandle.set(
    handle,
    Object.freeze({
      handle,
      input,
      typing,
      resolverSnapshot: resolution,
      site: generatedImport.site,
      verifiedProgram,
      startupEmission: input.startupEmission,
      generatedProgramFingerprint: generatedManagedProgramFingerprint(input.generatedProgram),
      physicalRuntimeProgramFingerprint: generatedManagedProgramFingerprint(
        input.physicalRuntimeProgram,
      ),
      compiledFacts,
      compositions,
      graphHash,
      styleTopologyHash,
      routeFingerprint,
      routeGuardCohorts,
      styleFingerprint,
      authoredOffset: input.style.authoredOffset,
      styleBlobs,
      moduleFingerprints: Object.freeze(moduleFingerprints),
      generatedReferenceSnapshot: generatedReferenceSnapshot!,
    }),
  );

  return Object.freeze({ kind: "prepared" as const, prepared: handle });
}

/** Analyze the real Runtime-only entry from this prepared compilation and exact output cohort. */
export function analyzePreparedCompiledUpdatePhysicalRuntime(
  input: AnalyzePreparedCompiledUpdatePhysicalRuntimeInput,
): PhysicalRuntimeClosureResult {
  const state = input.prepared && preparedCompiledUpdateFactsByHandle.get(input.prepared);

  if (!state)
    return unprovedPreparedPhysicalRuntime(
      "The prepared update handle is absent or has already been issued.",
    );

  const priorAttempt = preparedCompiledUpdatePhysicalRuntimeByHandle.get(input.prepared);

  if (preparedCompiledUpdatePhysicalRuntimeAttempted.has(input.prepared)) {
    const originalInput = {
      compilation: state.input.compilation,
      browserResolver: state.input.browserResolver,
      generatedProgram: state.verifiedProgram,
      physicalRuntimeProgram: state.input.physicalRuntimeProgram,
      site: state.site,
      entry: input.entry,
      deploymentBase: input.deploymentBase,
      outputs: input.outputs,
      sourceMaps: input.sourceMaps,
    };

    return priorAttempt &&
      preparedCompiledUpdateFactsCurrent(state) &&
      samePhysicalRuntimeEntry(input.entry, priorAttempt.entry) &&
      input.deploymentBase === priorAttempt.deploymentBase &&
      sameFinalManagedByteRows(input.outputs, priorAttempt.outputs) &&
      sameFinalManagedSourceMapRows(input.sourceMaps, priorAttempt.sourceMaps) &&
      (priorAttempt.result.kind === "unproved" ||
        readCurrentManagedPhysicalRuntimeClosureResult(priorAttempt.result, originalInput) ===
          priorAttempt.result)
      ? priorAttempt.result
      : unprovedPreparedPhysicalRuntime(
          "The prepared Runtime-entry analysis has a different or stale input.",
        );
  }

  preparedCompiledUpdatePhysicalRuntimeAttempted.add(input.prepared);
  let result: PhysicalRuntimeClosureResult;

  try {
    if (!preparedCompiledUpdateFactsCurrent(state)) {
      result = unprovedPreparedPhysicalRuntime(
        "The prepared compilation, resolver, generated Runtime entry, route or style inputs are stale.",
        state.input.physicalRuntimeProgram.filename,
      );
    } else {
      result = analyzeManagedPhysicalRuntimeClosure({
        compilation: state.input.compilation,
        browserResolver: state.input.browserResolver,
        generatedProgram: state.verifiedProgram,
        physicalRuntimeProgram: state.input.physicalRuntimeProgram,
        site: state.site,
        entry: input.entry,
        deploymentBase: input.deploymentBase,
        outputs: input.outputs,
        sourceMaps: input.sourceMaps,
      });
    }
  } catch (cause) {
    result = unprovedPreparedPhysicalRuntime(
      `Prepared Runtime-entry analysis failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      state.input.physicalRuntimeProgram.filename,
    );
  }

  preparedCompiledUpdatePhysicalRuntimeByHandle.set(
    input.prepared,
    Object.freeze({
      entry: Object.freeze({ ...input.entry }),
      deploymentBase: input.deploymentBase,
      outputs: Object.freeze([...input.outputs]),
      sourceMaps: Object.freeze([...input.sourceMaps]),
      result,
    }),
  );

  return result;
}

/** Analyze final candidate bytes with the site retained in the original prepared context. */
export function analyzePreparedCompiledUpdateFinalBytes(
  input: AnalyzePreparedCompiledUpdateFinalBytesInput,
): FinalManagedBytesResult {
  const state = input.prepared && preparedCompiledUpdateFactsByHandle.get(input.prepared);

  if (!state)
    return unprovedPreparedFinalBytes(
      "The prepared update handle is absent or has already been issued.",
    );

  const physicalAttempt = preparedCompiledUpdatePhysicalRuntimeByHandle.get(input.prepared);
  const runtimeReferenceFingerprint = preparedRuntimeReferenceFingerprint(input.runtimeReference);
  const priorAttempt = preparedCompiledUpdateFinalBytesByHandle.get(input.prepared);

  if (preparedCompiledUpdateFinalBytesAttempted.has(input.prepared)) {
    const currentPhysicalRuntime =
      physicalAttempt &&
      preparedCompiledUpdateFactsCurrent(state) &&
      physicalAttempt.result.kind === "complete" &&
      input.deploymentBase === physicalAttempt.deploymentBase &&
      readCurrentManagedPhysicalRuntimeClosureResult(
        physicalAttempt.result,
        preparedPhysicalRuntimeInput(state, physicalAttempt),
      ) === physicalAttempt.result;
    const runtimeClosure =
      currentPhysicalRuntime && physicalAttempt
        ? selectedRuntimeReference(input.runtimeReference, physicalAttempt.result)
        : undefined;
    const originalInput =
      physicalAttempt &&
      runtimeClosure &&
      sameFinalManagedByteRows(input.physicalOutputs, physicalAttempt.outputs) &&
      input.guardCohorts === state.routeGuardCohorts
        ? preparedFinalManagedBytesInput(state, input, physicalAttempt, runtimeClosure)
        : undefined;

    return priorAttempt &&
      physicalAttempt &&
      currentPhysicalRuntime &&
      originalInput &&
      runtimeReferenceFingerprint !== undefined &&
      input.entryUrl === priorAttempt.entryUrl &&
      input.deploymentBase === priorAttempt.deploymentBase &&
      sameFinalManagedByteRows(originalInput.outputs, priorAttempt.outputs) &&
      sameFinalManagedByteRows(input.physicalOutputs, priorAttempt.physicalOutputs) &&
      input.guardCohorts === priorAttempt.guardCohorts &&
      sameFinalManagedSourceMapRows(physicalAttempt.sourceMaps, priorAttempt.sourceMaps) &&
      physicalAttempt.result === priorAttempt.physicalRuntimeResult &&
      runtimeReferenceFingerprint === priorAttempt.runtimeReferenceFingerprint &&
      (priorAttempt.result.kind !== "analyzed" ||
        readCurrentManagedFinalBytesResult(priorAttempt.result, originalInput) ===
          priorAttempt.result)
      ? priorAttempt.result
      : unprovedPreparedFinalBytes(
          "The prepared final-byte analysis has a different or stale input.",
        );
  }

  preparedCompiledUpdateFinalBytesAttempted.add(input.prepared);
  let result: FinalManagedBytesResult;
  let finalBytesInput: ReturnType<typeof preparedFinalManagedBytesInput> = undefined;

  try {
    const currentPhysicalRuntime =
      physicalAttempt &&
      preparedCompiledUpdateFactsCurrent(state) &&
      physicalAttempt.result.kind === "complete" &&
      input.deploymentBase === physicalAttempt.deploymentBase &&
      readCurrentManagedPhysicalRuntimeClosureResult(
        physicalAttempt.result,
        preparedPhysicalRuntimeInput(state, physicalAttempt),
      ) === physicalAttempt.result;
    const runtimeClosure =
      currentPhysicalRuntime && physicalAttempt
        ? selectedRuntimeReference(input.runtimeReference, physicalAttempt.result)
        : undefined;
    const suppliedPhysicalOutputsMatch =
      physicalAttempt && sameFinalManagedByteRows(input.physicalOutputs, physicalAttempt.outputs);
    const suppliedGuardCohortsMatch = input.guardCohorts === state.routeGuardCohorts;

    finalBytesInput =
      currentPhysicalRuntime &&
      physicalAttempt &&
      runtimeClosure &&
      suppliedPhysicalOutputsMatch &&
      suppliedGuardCohortsMatch
        ? preparedFinalManagedBytesInput(state, input, physicalAttempt, runtimeClosure)
        : undefined;

    if (
      !preparedCompiledUpdateFactsCurrent(state) ||
      !currentPhysicalRuntime ||
      !physicalAttempt ||
      !runtimeClosure ||
      !suppliedPhysicalOutputsMatch ||
      !suppliedGuardCohortsMatch ||
      !finalBytesInput ||
      runtimeReferenceFingerprint === undefined
    ) {
      result = unprovedPreparedFinalBytes(
        "The prepared compilation, Runtime closure, resolver, route or style inputs are stale or incomplete.",
        state.input.generatedProgram.filename,
      );
    } else {
      result = analyzeManagedFinalBytes(finalBytesInput);
    }
  } catch (cause) {
    result = unprovedPreparedFinalBytes(
      `Prepared final-byte analysis failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      state.input.generatedProgram.filename,
    );
  }

  preparedCompiledUpdateFinalBytesByHandle.set(
    input.prepared,
    Object.freeze({
      entryUrl: input.entryUrl,
      deploymentBase: input.deploymentBase,
      outputs: Object.freeze([
        ...(finalBytesInput?.outputs ?? (Array.isArray(input.outputs) ? input.outputs : [])),
      ]),
      physicalOutputs: Object.freeze([
        ...(finalBytesInput?.physicalOutputs ?? physicalAttempt?.outputs ?? []),
      ]),
      guardCohorts: state.routeGuardCohorts,
      sourceMaps: Object.freeze([...(physicalAttempt?.sourceMaps ?? [])]),
      runtimeReference: input.runtimeReference,
      runtimeReferenceFingerprint: runtimeReferenceFingerprint ?? "",
      physicalRuntimeResult:
        physicalAttempt?.result ??
        unprovedPreparedPhysicalRuntime(
          "A complete prepared Runtime-entry analysis was not retained.",
          state.input.physicalRuntimeProgram.filename,
        ),
      result,
    }),
  );

  return result;
}

/** Finalize one prepared aggregate with the actual Host policy, bytes and complete asset map. */
export async function issueCompiledUpdateFacts(
  input: IssueCompiledUpdateFactsInput,
): Promise<IssueCompiledUpdateFactsResult> {
  const state = input.prepared && preparedCompiledUpdateFactsByHandle.get(input.prepared);

  if (!state) return unprovedCompiledUpdateFacts(["final-host-binding"]);

  preparedCompiledUpdateFactsByHandle.delete(input.prepared);
  const finalBytesAttempt = preparedCompiledUpdateFinalBytesByHandle.get(input.prepared);

  preparedCompiledUpdateFinalBytesByHandle.delete(input.prepared);
  const physicalRuntimeAttempt = preparedCompiledUpdatePhysicalRuntimeByHandle.get(input.prepared);

  preparedCompiledUpdatePhysicalRuntimeByHandle.delete(input.prepared);
  const reasons = new Set<CompiledUpdateIssueReason>();
  const currentReferenceSnapshot = snapshotManagedWorkerGeneratedReferences(
    state.input.compilation,
    state.input.generatedReferences,
    state.input.assetAttemptId,
    state.input.startupEmission,
  );
  const resourceSnapshot = snapshotManagedWorkerDevelopmentResources(
    input.development,
    state,
    input.outputs,
    physicalRuntimeAttempt?.outputs ?? [],
    input.hostedAssets,
  );

  if (
    input.development?.assetAttemptId !== state.input.assetAttemptId ||
    !currentReferenceSnapshot ||
    !sameManagedWorkerReferences(currentReferenceSnapshot, state.generatedReferenceSnapshot) ||
    !sameObjectList(
      currentReferenceSnapshot.actualReferenceProducers,
      state.generatedReferenceSnapshot.actualReferenceProducers,
    ) ||
    !resourceSnapshot
  )
    reasons.add("final-host-binding");

  const checkedProjectPolicy =
    state.typing.staticProjectPolicy.kind === "checked"
      ? state.typing.staticProjectPolicy.policy
      : undefined;

  if (!preparedCompiledUpdateFactsCurrent(state)) {
    reasons.add("typing-capture");
    reasons.add("browser-binding-capture");
    reasons.add("route-role-capture");
    reasons.add("style-topology-capture");
  }

  if (
    !checkedProjectPolicy ||
    !sameCompiledProjectPolicy(checkedProjectPolicy, input.projectPolicy)
  )
    reasons.add("project-policy");

  const generatedAssets = readResolvedGeneratedAssets(input.generatedAssets);

  if (!generatedAssets) reasons.add("final-host-binding");

  const physicalRuntime =
    physicalRuntimeAttempt?.result === input.physicalRuntimeResult &&
    input.physicalRuntimeResult.kind === "complete" &&
    physicalRuntimeAttempt.deploymentBase === input.deploymentBase
      ? readCurrentManagedPhysicalRuntimeClosureResult(
          input.physicalRuntimeResult,
          preparedPhysicalRuntimeInput(state, physicalRuntimeAttempt),
        )
      : undefined;
  const finalBytes =
    physicalRuntime === input.physicalRuntimeResult && physicalRuntimeAttempt && finalBytesAttempt
      ? currentPreparedFinalBytes(state, input, physicalRuntimeAttempt, finalBytesAttempt)
      : undefined;

  if (
    physicalRuntime !== input.physicalRuntimeResult ||
    physicalRuntime?.kind !== "complete" ||
    finalBytes !== input.finalBytesResult ||
    finalBytes?.kind !== "analyzed" ||
    finalBytes.diagnostics.length > 0 ||
    finalBytes.modules.length === 0 ||
    finalBytes.modules.some((module) => module.evaluation !== "inert") ||
    !managedFinalByteRowsMatch(finalBytes, input.outputs, input.deploymentBase) ||
    finalBytes.entryUrl !== canonicalEntryUrl(input.entryUrl, input.deploymentBase) ||
    physicalRuntime.closure.packageSelection.issuerFilename !==
      state.input.generatedProgram.filename ||
    physicalRuntime.closure.packageSelection.issuerDigest !==
      hashText(state.verifiedProgram.source) ||
    finalBytes.managedSourceSite.filename !==
      physicalRuntime.closure.managedLoader.source.filename ||
    finalBytes.managedSourceSite.sourceDigest !==
      physicalRuntime.closure.managedLoader.source.sourceDigest ||
    finalBytes.managedSourceSite.span.start !==
      physicalRuntime.closure.managedLoader.source.span.start ||
    finalBytes.managedSourceSite.span.end !== physicalRuntime.closure.managedLoader.source.span.end
  )
    reasons.add("final-byte-analysis");

  const hostRowsFingerprint = hostAssetRowsFingerprint(
    input.hostedAssets,
    input.deploymentBase,
    generatedAssets,
  );

  if (
    !generatedAssets ||
    !hostRowsFingerprint ||
    !(await joinFinalHostAssetRows(
      state,
      input.outputs,
      input.hostedAssets,
      input.deploymentBase,
      generatedAssets,
    ))
  )
    reasons.add("final-host-binding");

  const currentGeneratedAssets = readResolvedGeneratedAssets(input.generatedAssets);

  if (
    !currentGeneratedAssets ||
    !sameResolvedGeneratedAssets(generatedAssets, currentGeneratedAssets) ||
    !preparedCompiledUpdateFactsCurrent(state) ||
    !physicalRuntimeAttempt ||
    readCurrentManagedPhysicalRuntimeClosureResult(
      input.physicalRuntimeResult,
      preparedPhysicalRuntimeInput(state, physicalRuntimeAttempt),
    ) !== input.physicalRuntimeResult ||
    !finalBytesAttempt ||
    !finalBytes ||
    currentPreparedFinalBytes(state, input, physicalRuntimeAttempt, finalBytesAttempt) !==
      finalBytes ||
    hostAssetRowsFingerprint(input.hostedAssets, input.deploymentBase, currentGeneratedAssets) !==
      hostRowsFingerprint
  )
    reasons.add("final-host-binding");

  const semanticAbi = readCompiledUpdateSemanticAbi();

  if (
    !semanticAbi.runtimeAbi ||
    !semanticAbi.hydrationAbi ||
    !semanticAbi.progressiveEncodingAbi ||
    state.input.compilation.modules.size !== state.moduleFingerprints.length ||
    [...state.input.compilation.modules].some(
      ([filename, result], index) =>
        filename !== state.moduleFingerprints[index]?.filename ||
        compileResultFingerprint(result) !== state.moduleFingerprints[index]?.fingerprint ||
        result.renderPlan?.version !== 1,
    )
  )
    reasons.add("runtime-semantic-abi");

  if (
    reasons.size > 0 ||
    !generatedAssets ||
    !checkedProjectPolicy ||
    !physicalRuntimeAttempt ||
    !finalBytesAttempt ||
    finalBytes?.kind !== "analyzed" ||
    physicalRuntime?.kind !== "complete" ||
    !resourceSnapshot
  )
    return unprovedCompiledUpdateFacts([...reasons]);

  const projectPolicy: CompiledRootPolicyEvidence = Object.freeze({
    kind: "resolved" as const,
    policy: checkedProjectPolicy,
    generatedAssets,
  });
  const facts: CompiledUpdateFacts = Object.freeze({
    ...state.compiledFacts,
    updateVersion: 5,
    graphHash: state.graphHash,
    runtimeAbi: semanticAbi.runtimeAbi,
    hydrationAbi: semanticAbi.hydrationAbi,
    progressiveEncodingAbi: semanticAbi.progressiveEncodingAbi,
    styleTopologyHash: state.styleTopologyHash,
    projectPolicy,
    compositions: state.compositions,
  });

  const issuedResult: IssueCompiledUpdateFactsResult = Object.freeze({
    kind: "issued" as const,
    facts,
    runtimeClosure: physicalRuntime.closure,
    preloadedRuntimeImports: finalBytes.preloadedRuntimeImports,
  });

  const observation = createManagedWorkerDevelopmentOutputObservation(
    state,
    resourceSnapshot,
    input,
    finalBytes,
    physicalRuntime.closure,
    physicalRuntimeAttempt.outputs,
  );
  const issuedFactsFingerprint = checkedDataEncoding(issuedResult, true);

  if (!observation || !issuedFactsFingerprint)
    return unprovedCompiledUpdateFacts(["final-host-binding"]);

  issuedManagedDevelopmentOutputObservations.set(
    issuedResult,
    Object.freeze({
      observation,
      request: input,
      result: issuedResult,
      prepared: state,
      developmentFingerprint: resourceSnapshot.fingerprint,
      actualResources: resourceSnapshot.actualResources,
      actualResourceInputs: resourceSnapshot.actualResourceInputs,
      actualReferenceProducers: state.generatedReferenceSnapshot.actualReferenceProducers,
      issuedFactsFingerprint,
      developmentInput: input.development,
      definitionsEntryAssociation: input.definitionsEntryAssociation,
      hostedAssetsInput: input.hostedAssets,
      finalOutputsInput: input.outputs,
      physicalOutputsInput: physicalRuntimeAttempt.outputs,
      physicalRuntimeAttempt,
      finalBytesAttempt,
      physicalRuntimeResult: input.physicalRuntimeResult,
    }),
  );

  return issuedResult;
}

function sameManagedWorkerReferences(
  current: ManagedWorkerPreparedReferenceSnapshot,
  original: ManagedWorkerPreparedReferenceSnapshot,
): boolean {
  return (
    current.referenceFingerprint === original.referenceFingerprint &&
    current.emissions.length === original.emissions.length &&
    current.emissions.every((row, index) =>
      sameOptionalBytes(row.emittedMapBytes, original.emissions[index]!.emittedMapBytes),
    )
  );
}

function snapshotManagedWorkerGeneratedReferences(
  compilation: ProjectCompilation,
  references: readonly ManagedWorkerGeneratedReferenceSource[],
  assetAttemptId: string,
  startup: PrepareCompiledUpdateFactsInput["startupEmission"],
): ManagedWorkerPreparedReferenceSnapshot | undefined {
  if (!validManagedAttemptId(assetAttemptId) || !Array.isArray(references)) return undefined;

  const rows: ManagedWorkerPreparedSourceRow[] = [];
  const emissions: ManagedDevelopmentOutputObservation["emissions"][number][] = [];
  const actualReferenceProducers: object[] = [compilation, references];
  const targets: Omit<ManagedWorkerReferenceTargetInput, "actualResource">[] = [];
  const referencedResourceOriginKeys: string[] = [];
  const seenSourceKeys = new Set<string>();
  const seenCompileResults = new Set<CompileResult>();

  for (const reference of references) {
    if (!reference || !reference.filename || !Array.isArray(reference.sites)) return undefined;

    actualReferenceProducers.push(reference, reference.sites);

    if (reference.metadata) actualReferenceProducers.push(reference.metadata);

    let source: string;
    let siteSource: string;
    let metadata: Readonly<Record<string, unknown>> | undefined;
    let emissionIndex: number | undefined;
    let emission: ManagedDevelopmentOutputObservation["emissions"][number] | undefined;

    if (reference.kind === "compiler-emission") {
      const captured = readEmittedAnalysisReferenceSource(
        reference.actualAnalysis,
        reference.actualCompileResult,
      );

      if (
        !captured ||
        captured.filename !== reference.filename ||
        ![...compilation.modules.values()].includes(reference.actualCompileResult) ||
        seenCompileResults.has(reference.actualCompileResult)
      )
        return undefined;

      seenCompileResults.add(reference.actualCompileResult);
      source = captured.authoredSource;
      siteSource = captured.normalizedSource;
      metadata =
        reference.metadata === undefined ? undefined : snapshotJsonRecord(reference.metadata);
      if (reference.metadata !== undefined && !metadata) return undefined;
      actualReferenceProducers.push(reference.actualAnalysis);
      actualReferenceProducers.push(reference.actualCompileResult);
      emissionIndex = emissions.length;
      emission = snapshotEmittedAnalysisReference(captured, assetAttemptId);

      if (!emission || (reference.sites.length > 0 && !emission.emittedMapPresent))
        return undefined;

      emissions.push(emission);
    } else {
      source = reference.source;
      siteSource = reference.source;
      metadata =
        reference.metadata === undefined ? undefined : snapshotJsonRecord(reference.metadata);
      actualReferenceProducers.push(reference.actualProducer);

      if (startup && startup.reference === reference) {
        const captured = readEmittedAnalysisReferenceSource(
          startup.actualAnalysis,
          startup.actualCompileResult,
        );

        if (
          !captured ||
          reference.kind !== "startup" ||
          captured.authoredSource !== source ||
          captured.filename !== reference.filename ||
          seenCompileResults.has(startup.actualCompileResult)
        )
          return undefined;

        seenCompileResults.add(startup.actualCompileResult);
        emission = snapshotEmittedAnalysisReference(captured, assetAttemptId);

        if (!emission?.emittedMapPresent || !emission.emittedMapFields) return undefined;

        emissionIndex = emissions.length;
        emissions.push(emission);
        actualReferenceProducers.push(
          startup,
          startup.reference,
          startup.actualAnalysis,
          startup.actualCompileResult,
          startup.emittedProgram,
          startup.generatedGraph,
          startup.output,
        );
      }

      if (
        reference.sourceCoordinateUnit !== "utf16" ||
        (reference.metadata !== undefined && !metadata)
      )
        return undefined;
    }

    const sourceKey = `${reference.kind}\n${reference.filename}`;

    if (seenSourceKeys.has(sourceKey)) return undefined;
    seenSourceKeys.add(sourceKey);
    const sites: Omit<
      ManagedDevelopmentOutputObservation["sourceRows"][number]["sites"][number],
      "resourceIndex"
    >[] = [];
    const seenSiteKeys = new Set<string>();

    for (const site of reference.sites) {
      if (
        !site ||
        !site.declarationKey ||
        !site.role ||
        !site.resourceOriginKey ||
        site.sourceCoordinateUnit !== "utf16" ||
        typeof site.decodedValue !== "string" ||
        !validUtf16Span(siteSource, site.span) ||
        !site.target ||
        typeof site.target.actualResource !== "object" ||
        site.target.actualResource === null ||
        site.target.resourceOriginKey !== site.resourceOriginKey ||
        !site.target.artifactPath ||
        !site.target.url ||
        !site.target.mediaType ||
        !site.target.producerKind ||
        !validManagedAttemptId(site.target.assetAttemptId) ||
        (site.nativeImportSpan !== undefined &&
          !validUtf16Span(siteSource, site.nativeImportSpan)) ||
        (site.siteIdSpan !== undefined && !validUtf16Span(siteSource, site.siteIdSpan)) ||
        (site.callableSpan !== undefined && !validUtf16Span(siteSource, site.callableSpan)) ||
        (site.tokenEncoding === "json-string" &&
          !sourceJsonStringMatches(siteSource, site.span, site.decodedValue))
      )
        return undefined;

      const hasNativeUseEvidence =
        site.siteIdSpan !== undefined ||
        site.nativeUsePortName !== undefined ||
        site.nativeUseSpanName !== undefined ||
        site.nativeUsePermitName !== undefined ||
        site.callableIdentifier !== undefined ||
        site.callableSpan !== undefined;

      if (
        hasNativeUseEvidence &&
        (!site.nativeSiteId ||
          reference.kind === "compiler-emission" ||
          !site.siteIdSpan ||
          !site.nativeUsePortName ||
          !site.callableIdentifier ||
          !site.callableSpan ||
          (site.nativeUseSpanName === undefined) === (site.nativeUsePermitName === undefined))
      )
        return undefined;

      const siteKey = `${site.declarationKey}\n${site.role}\n${site.resourceOriginKey}`;

      if (seenSiteKeys.has(siteKey)) return undefined;
      seenSiteKeys.add(siteKey);
      referencedResourceOriginKeys.push(site.resourceOriginKey);
      actualReferenceProducers.push(site, site.span, site.target, site.target.actualResource);

      if (site.nativeImportSpan) actualReferenceProducers.push(site.nativeImportSpan);
      if (site.siteIdSpan) actualReferenceProducers.push(site.siteIdSpan);
      if (site.callableSpan) actualReferenceProducers.push(site.callableSpan);

      targets.push({
        resourceOriginKey: site.target.resourceOriginKey,
        artifactPath: site.target.artifactPath,
        url: site.target.url,
        mediaType: site.target.mediaType,
        assetAttemptId: site.target.assetAttemptId,
        producerKind: site.target.producerKind,
      });

      if (
        site.role === "attempt-identity" &&
        (site.decodedValue !== assetAttemptId || site.tokenEncoding !== "json-string")
      )
        return undefined;

      if (
        site.role === "native-site-id" &&
        (!/^[0-9a-f]{64}$/.test(site.decodedValue) || site.tokenEncoding !== "json-string")
      )
        return undefined;

      if (site.nativeSiteId) {
        // Standalone startup uses the authored import/ID pair, not an application factory.
        if (emission && reference.kind === "compiler-emission") {
          const nativeSite = readEmittedAnalysisReferenceSource(
            reference.actualAnalysis,
            reference.actualCompileResult,
          )?.useShape?.nativeSites.find((item) => item.siteId === site.nativeSiteId);

          if (
            !nativeSite ||
            nativeSite.span.start !== (site.nativeImportSpan ?? site.span).start ||
            nativeSite.span.end !== (site.nativeImportSpan ?? site.span).end ||
            nativeSite.specifier !== site.decodedValue
          )
            return undefined;
        } else if (site.role === "native-site-id") {
          const importSites = reference.sites.filter(
            (candidateSite: ManagedWorkerGeneratedReferenceSite) =>
              candidateSite.declarationKey === site.declarationKey &&
              candidateSite.resourceOriginKey === site.resourceOriginKey &&
              candidateSite.role !== "native-site-id" &&
              candidateSite.nativeSiteId === site.nativeSiteId &&
              candidateSite.nativeImportSpan !== undefined,
          );
          const importSite = importSites.length === 1 ? importSites[0] : undefined;
          const expectedId = importSite
            ? managedNativeUseSiteIdForSourceSite(
                reference.filename,
                importSite.nativeImportSpan!,
                importSite.decodedValue,
                assetAttemptId,
              )
            : undefined;

          if (
            !/^[0-9a-f]{64}$/.test(site.nativeSiteId) ||
            site.decodedValue !== site.nativeSiteId ||
            site.tokenEncoding !== "json-string" ||
            !importSite ||
            expectedId !== site.nativeSiteId ||
            !sourceJsonStringMatches(siteSource, site.span, site.nativeSiteId)
          )
            return undefined;
        } else {
          const idSites = reference.sites.filter(
            (candidateSite: ManagedWorkerGeneratedReferenceSite) =>
              candidateSite.declarationKey === site.declarationKey &&
              candidateSite.resourceOriginKey === site.resourceOriginKey &&
              candidateSite.role === "native-site-id" &&
              candidateSite.nativeSiteId === site.nativeSiteId &&
              candidateSite.decodedValue === site.nativeSiteId &&
              candidateSite.tokenEncoding === "json-string",
          );
          const expectedId = site.nativeImportSpan
            ? managedNativeUseSiteIdForSourceSite(
                reference.filename,
                site.nativeImportSpan,
                site.decodedValue,
                assetAttemptId,
              )
            : undefined;

          if (
            !expectedId ||
            expectedId !== site.nativeSiteId ||
            idSites.length !== 1 ||
            !site.siteIdSpan ||
            idSites[0]!.span.start !== site.siteIdSpan.start ||
            idSites[0]!.span.end !== site.siteIdSpan.end ||
            !site.callableIdentifier ||
            !site.callableSpan ||
            !site.nativeUsePortName ||
            (site.nativeUseSpanName === undefined) === (site.nativeUsePermitName === undefined)
          )
            return undefined;
        }
      }

      sites.push(
        Object.freeze({
          declarationKey: site.declarationKey,
          role: site.role,
          resourceOriginKey: site.resourceOriginKey,
          sourceCoordinateUnit: "utf16" as const,
          span: Object.freeze({ start: site.span.start, end: site.span.end }),
          decodedValue: site.decodedValue,
          ...(site.tokenEncoding ? { tokenEncoding: site.tokenEncoding } : {}),
          ...(site.nativeImportSpan
            ? {
                nativeImportSpan: Object.freeze({
                  start: site.nativeImportSpan.start,
                  end: site.nativeImportSpan.end,
                }),
              }
            : {}),
          ...(site.nativeSiteId ? { nativeSiteId: site.nativeSiteId } : {}),
          ...(site.siteIdSpan
            ? {
                siteIdSpan: Object.freeze({
                  start: site.siteIdSpan.start,
                  end: site.siteIdSpan.end,
                }),
              }
            : {}),
          ...(site.nativeUsePortName ? { nativeUsePortName: site.nativeUsePortName } : {}),
          ...(site.nativeUseSpanName ? { nativeUseSpanName: site.nativeUseSpanName } : {}),
          ...(site.nativeUsePermitName ? { nativeUsePermitName: site.nativeUsePermitName } : {}),
          ...(site.callableIdentifier ? { callableIdentifier: site.callableIdentifier } : {}),
          ...(site.callableSpan
            ? {
                callableSpan: Object.freeze({
                  start: site.callableSpan.start,
                  end: site.callableSpan.end,
                }),
              }
            : {}),
        }),
      );
    }

    rows.push(
      Object.freeze({
        producerKind: reference.kind,
        filename: reference.filename,
        source,
        siteSource,
        sourceCoordinateUnit: "utf16" as const,
        ...(metadata ? { metadata } : {}),
        ...(emissionIndex === undefined ? {} : { emissionIndex }),
        sites: Object.freeze(sites),
      }),
    );
  }

  if (rows.length === 0) return undefined;

  // The original objects are pinned above. These rows and emitted map copies are rebuilt on read.
  const startupOutput = startup && snapshotManagedWorkerResourceInput(startup.output)?.fingerprint;

  if (startup && !startupOutput) return undefined;

  const referenceFingerprint = checkedDataEncoding(
    {
      rows,
      targets,
      startupOutput,
      emissions: emissions.map((emission) => ({
        ...emission,
        emittedMapBytes: emission.emittedMapBytes && hashBytes(emission.emittedMapBytes),
      })),
    },
    false,
  );

  if (!referenceFingerprint) return undefined;

  return Object.freeze({
    rows: Object.freeze(rows),
    emissions: Object.freeze(emissions),
    actualReferenceProducers: Object.freeze(actualReferenceProducers),
    referencedResourceOriginKeys: Object.freeze(referencedResourceOriginKeys),
    referenceFingerprint,
  });
}

interface ManagedWorkerResourceSnapshot {
  readonly rows: ManagedDevelopmentOutputObservation["resources"];
  readonly actualResources: readonly object[];
  readonly actualResourceInputs: readonly object[];
  readonly indexByOriginKey: ReadonlyMap<string, number>;
  readonly fingerprint: string;
}

function workerResourceSitesBoundToProducerRows(
  sites: readonly ManagedWorkerResourceReferenceSite[],
  bytes: Uint8Array,
  sourceRows: readonly ManagedWorkerPreparedSourceRow[],
  filename: string,
  sourceMapInput: ManagedWorkerSourceMapInput | ManagedWorkerSourceMapSnapshot | undefined,
  emissions: ManagedDevelopmentOutputObservation["emissions"],
): boolean {
  let source: string | undefined;
  let jsLiterals: readonly FinalManagedJavaScriptReferenceLiteral[] | undefined;
  let jsonDocument: StrictJsonDocument | undefined;
  let cssLiterals:
    | readonly {
        readonly value: string;
        readonly span: { readonly start: number; readonly end: number };
      }[]
    | undefined;

  if (sites.length === 0) return true;

  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (!sameBytes(new TextEncoder().encode(source), bytes)) return false;
  } catch {
    return false;
  }

  if (
    sites.some(
      (site) =>
        site.syntaxKind === "js-string-literal" || site.syntaxKind === "js-import-specifier",
    )
  ) {
    jsLiterals = readFinalManagedJavaScriptReferenceLiterals(filename, source);
    if (!jsLiterals) return false;
  }

  if (sites.some((site) => site.syntaxKind === "json-string")) {
    jsonDocument = parseStrictJsonDocument(source);
    if (!jsonDocument) return false;
  }

  if (sites.some((site) => site.syntaxKind === "css-url")) {
    cssLiterals = readLiteralCssUrlReferences(source);
    if (!cssLiterals) return false;
  }

  const seenSourceSites = new Set<string>();

  for (const site of sites) {
    const sourceRowsForSite = sourceRows.filter(
      (row) => row.producerKind === site.producerKind && row.filename === site.producerFilename,
    );
    const producerRow = sourceRowsForSite.length === 1 ? sourceRowsForSite[0] : undefined;
    const sourceMatches = producerRow
      ? producerRow.sites.filter(
          (candidate) =>
            candidate.declarationKey === site.declarationKey &&
            candidate.role === site.role &&
            candidate.resourceOriginKey === site.resourceOriginKey &&
            candidate.span.start === site.producerSpan.start &&
            candidate.span.end === site.producerSpan.end,
        )
      : [];
    const siteIdentity = `${site.producerKind}\n${site.producerFilename}\n${site.declarationKey}\n${site.role}\n${site.resourceOriginKey}`;

    if (sourceMatches.length !== 1 || seenSourceSites.has(siteIdentity)) return false;
    seenSourceSites.add(siteIdentity);

    if (site.syntaxKind === "js-string-literal" || site.syntaxKind === "js-import-specifier") {
      const tokenSpan =
        site.sourceCoordinateUnit === "byte" ? site.span : utf16SpanToByteSpan(source, site.span);
      const importSpan =
        site.importSpan === undefined
          ? undefined
          : site.sourceCoordinateUnit === "byte"
            ? site.importSpan
            : utf16SpanToByteSpan(source, site.importSpan);

      if (!tokenSpan || (site.importSpan && !importSpan)) return false;
      const expectedKind =
        site.syntaxKind === "js-import-specifier" ? "import-specifier" : "string-literal";
      const matched = jsLiterals!.filter(
        (literal) =>
          literal.kind === expectedKind &&
          literal.decodedValue === site.decodedValue &&
          literal.tokenSpan.start === tokenSpan.start &&
          literal.tokenSpan.end === tokenSpan.end &&
          (expectedKind !== "import-specifier" ||
            Boolean(
              importSpan &&
              literal.importSpan?.start === importSpan.start &&
              literal.importSpan.end === importSpan.end,
            )),
      );

      if (matched.length !== 1) return false;

      if (site.syntaxKind === "js-import-specifier" && !sourceMatches[0]!.nativeImportSpan)
        return false;

      if (
        !sourceMapInput ||
        !projectProducerSpanToFinalBytes(
          producerRow!,
          site.producerSpan,
          sourceRows,
          emissions,
          sourceMapInput.fields,
          source,
          site.sourceCoordinateUnit === "byte"
            ? site.span
            : utf16SpanToByteSpan(source, site.span)!,
        )
      )
        return false;
    } else if (site.syntaxKind === "json-string") {
      if (
        !jsonDocument ||
        !site.jsonPath ||
        jsonDocument.strings.filter(
          (token) =>
            sameJsonPath(token.path, site.jsonPath!) &&
            token.start === site.span.start &&
            token.end === site.span.end &&
            token.value === site.decodedValue,
        ).length !== 1
      )
        return false;
    } else if (site.syntaxKind === "css-url") {
      const byteSpan =
        site.sourceCoordinateUnit === "byte" ? site.span : utf16SpanToByteSpan(source, site.span);

      if (
        !byteSpan ||
        cssLiterals!.filter(
          (literal) =>
            literal.value === site.decodedValue &&
            literal.span.start === byteSpan.start &&
            literal.span.end === byteSpan.end,
        ).length !== 1
      )
        return false;

      if (site.producerKind !== "native-css" || producerRow!.source !== source) return false;
      const originalSites = readLiteralCssUrlReferences(producerRow!.source);
      const originalSpan = utf16SpanToByteSpan(producerRow!.source, sourceMatches[0]!.span);

      if (
        !originalSites ||
        !originalSpan ||
        originalSites.filter(
          (literal) =>
            literal.value === site.decodedValue &&
            literal.span.start === originalSpan.start &&
            literal.span.end === originalSpan.end,
        ).length !== 1 ||
        originalSpan.start !== byteSpan.start ||
        originalSpan.end !== byteSpan.end
      )
        return false;
    }
  }

  return true;
}

function workerSourceMapBindingsCurrent(
  map: ManagedWorkerSourceMapInput,
  startup: PrepareCompiledUpdateFactsInput["startupEmission"],
  references: readonly ManagedWorkerGeneratedReferenceSource[],
  resources: readonly ManagedWorkerDevelopmentResourceInput[],
): boolean {
  const parsedSources = map.fields.sources;
  const parsedContents = map.fields.sourcesContent;

  if (
    !Array.isArray(parsedSources) ||
    (parsedContents !== undefined && !Array.isArray(parsedContents)) ||
    map.sourceBindings.length !== parsedSources.length
  )
    return false;

  for (const binding of map.sourceBindings) {
    if (
      !binding ||
      !binding.sourceOriginKey ||
      !binding.producerKind ||
      !binding.filename ||
      !Number.isSafeInteger(binding.index) ||
      binding.index < 0 ||
      binding.index >= parsedSources.length ||
      binding.sourcePath !== parsedSources[binding.index] ||
      typeof binding.actualSourceProducer !== "object" ||
      binding.actualSourceProducer === null
    )
      return false;

    const matchingReferences = references.filter(
      (reference) =>
        reference.kind === binding.producerKind && reference.filename === binding.filename,
    );

    if (matchingReferences.length === 1) {
      const reference = matchingReferences[0]!;
      let actualSourceProducer: object | undefined;
      let sourceText: string | undefined;

      if (reference.kind === "compiler-emission") {
        const emitted = readEmittedAnalysisReferenceSource(
          reference.actualAnalysis,
          reference.actualCompileResult,
        );

        if (!emitted || emitted.filename !== reference.filename) return false;
        actualSourceProducer = reference.actualAnalysis;
        sourceText =
          binding.sourceKind === "authored-source"
            ? emitted.authoredSource
            : binding.sourceKind === "normalized-source"
              ? emitted.normalizedSource
              : binding.sourceKind === "emitted-code"
                ? emitted.emittedCode
                : undefined;

        if (
          binding.actualSourceProducer !== reference.actualAnalysis &&
          binding.actualSourceProducer !== reference.actualCompileResult
        )
          return false;
      } else if (startup && reference === startup.reference && map === startup.output.rawMap) {
        if (binding.sourceKind !== "emitted-code") return false;

        actualSourceProducer = startup.actualCompileResult;
        sourceText = startup.emittedProgram.source;
      } else {
        if (
          binding.sourceKind !== "producer-source" ||
          binding.actualSourceProducer !== reference.actualProducer
        )
          return false;

        actualSourceProducer = reference.actualProducer;
        sourceText = reference.source;
      }

      if (
        binding.actualSourceProducer !== actualSourceProducer &&
        !(
          reference.kind === "compiler-emission" &&
          binding.actualSourceProducer === reference.actualCompileResult
        )
      )
        return false;

      const mappedContent = Array.isArray(parsedContents)
        ? parsedContents[binding.index]
        : undefined;

      if (typeof mappedContent === "string") {
        if (
          sourceText === undefined ||
          binding.sourceText !== sourceText ||
          mappedContent !== sourceText
        )
          return false;
      } else if (mappedContent === null) {
        if (binding.sourceText !== null) return false;
      } else if (binding.sourceText !== undefined && binding.sourceText !== sourceText) {
        return false;
      }

      continue;
    }

    const matchingResources = resources.filter(
      (resource) =>
        resource.resourceOriginKey === binding.sourceOriginKey &&
        resource.producerKind === binding.producerKind &&
        resource.actualResource === binding.actualSourceProducer,
    );

    if (matchingReferences.length !== 0 || matchingResources.length !== 1) return false;
    const resource = matchingResources[0]!;

    if (binding.filename !== resource.artifactPath || binding.sourceKind !== "producer-source")
      return false;

    const raw = decodeExactUtf8(resource.rawBytes);
    const served = decodeExactUtf8(resource.servedBytes);

    if (!raw || (raw !== served && !sameBytes(resource.rawBytes, resource.servedBytes)))
      return false;

    const mappedContent = Array.isArray(parsedContents) ? parsedContents[binding.index] : undefined;

    if (typeof mappedContent === "string") {
      if (binding.sourceText !== raw || mappedContent !== raw) return false;
    } else if (mappedContent === null) {
      if (binding.sourceText !== null) return false;
    } else if (binding.sourceText !== undefined && binding.sourceText !== raw) {
      return false;
    }
  }

  return true;
}

function workerSourceMapReferenceSitesBound(
  map: ManagedWorkerSourceMapInput | ManagedWorkerSourceMapSnapshot,
  sourceRows: readonly ManagedWorkerPreparedSourceRow[],
  emissions: ManagedDevelopmentOutputObservation["emissions"],
): boolean {
  const sources = map.fields.sources;

  if (!Array.isArray(sources)) return false;
  const allSites = [...(map.rawReferenceSites ?? []), ...(map.servedReferenceSites ?? [])];
  const seen = new Set<string>();

  for (const site of allSites) {
    if (
      site.syntaxKind !== "json-string" ||
      !site.jsonPath ||
      site.jsonPath.length !== 2 ||
      (site.jsonPath[0] !== "sources" && site.jsonPath[0] !== "sourcesContent") ||
      !Number.isSafeInteger(site.jsonPath[1]) ||
      (site.jsonPath[1] as number) < 0 ||
      (site.jsonPath[1] as number) >= sources.length
    )
      return false;

    const sourceIndex = site.jsonPath[1] as number;
    const binding = map.sourceBindings.find((candidate) => candidate.index === sourceIndex);

    if (
      !binding ||
      binding.sourceOriginKey !== site.resourceOriginKey ||
      binding.producerKind !== site.producerKind ||
      binding.filename !== site.producerFilename ||
      binding.sourcePath !== sources[sourceIndex]
    )
      return false;

    const identity = `${site.declarationKey}\n${site.role}\n${site.resourceOriginKey}`;

    if (seen.has(identity)) return false;
    seen.add(identity);
  }

  return workerResourceSitesBoundToProducerRows(
    allSites,
    map.bytes,
    sourceRows,
    map.artifactPath,
    undefined,
    emissions,
  );
}

function readLiteralCssUrlReferences(source: string):
  | readonly {
      readonly value: string;
      readonly span: { readonly start: number; readonly end: number };
    }[]
  | undefined {
  const result: { value: string; span: { start: number; end: number } }[] = [];
  let index = 0;

  while (index < source.length) {
    if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);

      if (end < 0) return undefined;
      index = end + 2;
      continue;
    }

    if (source[index] === "'" || source[index] === '"') {
      const end = scanCssString(source, index);

      if (end < 0) return undefined;
      index = end;
      continue;
    }

    if (
      source.slice(index, index + 3).toLowerCase() === "url" &&
      (index === 0 || !/[\w-]/u.test(source[index - 1]!)) &&
      !/[\w-]/u.test(source[index + 3] ?? "")
    ) {
      let cursor = index + 3;

      while (/\s/u.test(source[cursor] ?? "")) cursor += 1;

      if (source[cursor] !== "(") {
        index += 3;
        continue;
      }

      cursor += 1;
      while (/\s/u.test(source[cursor] ?? "")) cursor += 1;
      const quote = source[cursor];

      if (quote === "'" || quote === '"') {
        const end = scanCssString(source, cursor);

        if (end < 0) return undefined;
        const token = source.slice(cursor, end);
        const value = token.slice(1, -1);

        if (value.includes("\\")) return undefined;
        let tail = end;

        while (/\s/u.test(source[tail] ?? "")) tail += 1;
        if (source[tail] !== ")") return undefined;
        result.push(Object.freeze({ value, span: Object.freeze({ start: cursor, end }) }));
        index = tail + 1;
        continue;
      }

      const start = cursor;

      while (cursor < source.length && source[cursor] !== ")" && !/\s/u.test(source[cursor]!)) {
        if (
          source[cursor] === "\\" ||
          source[cursor] === "'" ||
          source[cursor] === '"' ||
          source[cursor] === "("
        )
          return undefined;

        cursor += 1;
      }

      const value = source.slice(start, cursor);

      while (/\s/u.test(source[cursor] ?? "")) cursor += 1;
      if (source[cursor] !== ")") return undefined;
      result.push(Object.freeze({ value, span: Object.freeze({ start, end: cursor }) }));
      index = cursor + 1;
      continue;
    }

    index += 1;
  }

  return Object.freeze(result);
}

function scanCssString(source: string, start: number): number {
  const quote = source[start];

  for (let index = start + 1; index < source.length; index += 1) {
    if (source[index] === "\\") {
      index += 1;
      if (index >= source.length) return -1;
      continue;
    }

    if (source[index] === quote) return index + 1;
    if (source[index] === "\n" || source[index] === "\r" || source[index] === "\f") return -1;
  }

  return -1;
}

interface SourceMapDecodedSegment {
  readonly generatedLine: number;
  readonly generatedColumn: number;
  readonly sourceIndex?: number;
  readonly originalLine?: number;
  readonly originalColumn?: number;
  readonly nameIndex?: number;
}

function projectProducerSpanToFinalBytes(
  producerRow: ManagedWorkerPreparedSourceRow,
  producerSpan: { readonly start: number; readonly end: number },
  sourceRows: readonly ManagedWorkerPreparedSourceRow[],
  emissions: ManagedDevelopmentOutputObservation["emissions"],
  resourceMapFields: Readonly<Record<string, unknown>>,
  finalSource: string,
  finalByteSpan: { readonly start: number; readonly end: number },
): boolean {
  let mappedSource = producerRow.siteSource;
  let mappedSpan = producerSpan;
  let emission: ManagedDevelopmentOutputObservation["emissions"][number] | undefined;

  if (producerRow.emissionIndex !== undefined) emission = emissions[producerRow.emissionIndex];
  else {
    const matches = sourceRows.filter(
      (row) =>
        row.producerKind === "compiler-emission" &&
        row.filename === producerRow.filename &&
        row.siteSource === producerRow.siteSource &&
        row.emissionIndex !== undefined,
    );

    if (matches.length === 1) emission = emissions[matches[0]!.emissionIndex!];
  }

  if (emission) {
    if (!emission.emittedMapFields) {
      if (emission.emittedCode !== producerRow.siteSource) return false;
    } else {
      const projected = projectSourceMapSpan(
        emission.emittedMapFields,
        producerRow.siteSource,
        producerSpan,
        emission.emittedCode,
      );

      if (!projected) return false;
      mappedSource = emission.emittedCode;
      mappedSpan = projected;
    }
  }

  const direct = projectSourceMapSpan(
    resourceMapFields,
    producerRow.siteSource,
    producerSpan,
    finalSource,
  );
  const throughEmission =
    mappedSource === producerRow.siteSource && mappedSpan === producerSpan
      ? undefined
      : projectSourceMapSpan(resourceMapFields, mappedSource, mappedSpan, finalSource);
  const projected =
    direct && throughEmission
      ? direct.start === throughEmission.start && direct.end === throughEmission.end
        ? direct
        : undefined
      : (direct ?? throughEmission);

  if (!projected) return false;
  const expectedBytes = utf16SpanToByteSpan(finalSource, projected);

  return Boolean(
    expectedBytes &&
    expectedBytes.start === finalByteSpan.start &&
    expectedBytes.end === finalByteSpan.end,
  );
}

function projectSourceMapSpan(
  fields: Readonly<Record<string, unknown>>,
  originalSource: string,
  originalSpan: { readonly start: number; readonly end: number },
  generatedSource: string,
): { readonly start: number; readonly end: number } | undefined {
  const sources = fields.sources;
  const contents = fields.sourcesContent;

  if (
    !Array.isArray(sources) ||
    !Array.isArray(contents) ||
    sources.length !== contents.length ||
    typeof fields.mappings !== "string" ||
    fields.version !== 3 ||
    !validUtf16Span(originalSource, originalSpan)
  )
    return undefined;

  const sourceIndices = contents.flatMap((content, index) =>
    content === originalSource ? [index] : [],
  );

  if (sourceIndices.length !== 1) return undefined;
  const sourceIndex = sourceIndices[0]!;
  const segments = decodeSourceMapMappings(
    fields.mappings,
    sources.length,
    Array.isArray(fields.names) ? fields.names.length : 0,
  );
  const startPosition = utf16OffsetToSourcePosition(originalSource, originalSpan.start);
  const endPosition = utf16OffsetToSourcePosition(originalSource, originalSpan.end);

  if (!segments || !startPosition || !endPosition) return undefined;
  const startCandidates = segments.filter(
    (segment) =>
      segment.sourceIndex === sourceIndex &&
      segment.originalLine === startPosition.line &&
      segment.originalColumn === startPosition.column,
  );
  const endCandidates = segments.filter(
    (segment) =>
      segment.sourceIndex === sourceIndex &&
      segment.originalLine === endPosition.line &&
      segment.originalColumn === endPosition.column,
  );

  if (startCandidates.length !== 1 || endCandidates.length !== 1) return undefined;
  const start = sourcePositionToUtf16Offset(
    generatedSource,
    startCandidates[0]!.generatedLine,
    startCandidates[0]!.generatedColumn,
  );
  const end = sourcePositionToUtf16Offset(
    generatedSource,
    endCandidates[0]!.generatedLine,
    endCandidates[0]!.generatedColumn,
  );

  if (start === undefined || end === undefined || end < start) return undefined;
  return Object.freeze({ start, end });
}

function decodeSourceMapMappings(
  mappings: string,
  sourceCount: number,
  nameCount: number,
): readonly SourceMapDecodedSegment[] | undefined {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const segments: SourceMapDecodedSegment[] = [];
  let sourceIndex = 0;
  let originalLine = 0;
  let originalColumn = 0;
  let nameIndex = 0;
  const lines = mappings.split(";");

  for (let generatedLine = 0; generatedLine < lines.length; generatedLine += 1) {
    let generatedColumn = 0;
    const row = lines[generatedLine]!;

    if (!row) continue;
    let priorGeneratedColumn = -1;

    for (const encoded of row.split(",")) {
      if (!encoded) return undefined;
      const values: number[] = [];
      let value = 0;
      let shift = 0;

      for (const character of encoded) {
        const digit = alphabet.indexOf(character);

        if (digit < 0) return undefined;
        value += (digit & 31) * 2 ** shift;
        if (!Number.isSafeInteger(value)) return undefined;

        if ((digit & 32) !== 0) {
          shift += 5;
          if (shift > 50) return undefined;
          continue;
        }

        const negative = (value & 1) === 1;

        values.push(negative ? -Math.floor(value / 2) : Math.floor(value / 2));
        value = 0;
        shift = 0;
      }

      if (shift !== 0 || (values.length !== 1 && values.length !== 4 && values.length !== 5))
        return undefined;

      generatedColumn += values[0]!;
      if (generatedColumn < 0 || generatedColumn <= priorGeneratedColumn) return undefined;
      priorGeneratedColumn = generatedColumn;

      if (values.length === 1) {
        segments.push(Object.freeze({ generatedLine, generatedColumn }));
        continue;
      }

      sourceIndex += values[1]!;
      originalLine += values[2]!;
      originalColumn += values[3]!;

      if (sourceIndex < 0 || sourceIndex >= sourceCount || originalLine < 0 || originalColumn < 0)
        return undefined;

      if (values.length === 5) {
        nameIndex += values[4]!;
        if (nameIndex < 0 || nameIndex >= nameCount) return undefined;
      }

      segments.push(
        Object.freeze({
          generatedLine,
          generatedColumn,
          sourceIndex,
          originalLine,
          originalColumn,
          ...(values.length === 5 ? { nameIndex } : {}),
        }),
      );
    }
  }

  return Object.freeze(segments);
}

function validSourceMapOffset(source: string, offset: number): boolean {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > source.length) return false;
  if (offset === 0 || offset === source.length) return true;
  const previous = source.charCodeAt(offset - 1);
  const current = source.charCodeAt(offset);

  return (
    !(isHighSurrogate(previous) && isLowSurrogate(current)) &&
    !(previous === 0x0d && current === 0x0a)
  );
}

function utf16OffsetToSourcePosition(
  source: string,
  offset: number,
): { readonly line: number; readonly column: number } | undefined {
  if (!validSourceMapOffset(source, offset)) return undefined;
  let line = 0;
  let lineStart = 0;

  for (let index = 0; index < source.length; index += 1) {
    const code = source.charCodeAt(index);

    if (code === 0x0d) {
      if (source.charCodeAt(index + 1) === 0x0a) {
        if (offset <= index) return Object.freeze({ line, column: offset - lineStart });
        if (offset === index + 1) return undefined;
        if (offset === index + 2) return Object.freeze({ line: line + 1, column: 0 });
        index += 1;
      } else {
        if (offset <= index) return Object.freeze({ line, column: offset - lineStart });
        if (offset === index + 1) return Object.freeze({ line: line + 1, column: 0 });
      }

      line += 1;
      lineStart = index + 1;
    } else if (code === 0x0a || code === 0x2028 || code === 0x2029) {
      if (offset <= index) return Object.freeze({ line, column: offset - lineStart });
      if (offset === index + 1) return Object.freeze({ line: line + 1, column: 0 });
      line += 1;
      lineStart = index + 1;
    }
  }

  return offset >= lineStart && offset <= source.length
    ? Object.freeze({ line, column: offset - lineStart })
    : undefined;
}

function sourcePositionToUtf16Offset(
  source: string,
  line: number,
  column: number,
): number | undefined {
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 0 || column < 0)
    return undefined;

  let currentLine = 0;
  let lineStart = 0;
  const atColumn = (end: number) => {
    const offset = lineStart + column;

    return offset <= end && validSourceMapOffset(source, offset) ? offset : undefined;
  };

  for (let index = 0; index < source.length; index += 1) {
    const code = source.charCodeAt(index);

    if (code === 0x0d) {
      const lineEnd = index;

      if (currentLine === line) return atColumn(lineEnd);

      if (source.charCodeAt(index + 1) === 0x0a) index += 1;
      currentLine += 1;
      lineStart = index + 1;
    } else if (code === 0x0a || code === 0x2028 || code === 0x2029) {
      if (currentLine === line) return atColumn(index);
      currentLine += 1;
      lineStart = index + 1;
    }
  }

  return currentLine === line ? atColumn(source.length) : undefined;
}

// Only the byte-bearing fields of a managed resource have a binary representation.
// The generic data encoder must continue to refuse arbitrary typed arrays.
function managedWorkerBytes(bytes: Uint8Array) {
  return [checkedObjectIdentity(bytes), bytes.byteLength, hashBytes(bytes)] as const;
}

function managedWorkerMapInput(
  map: ManagedWorkerSourceMapInput,
  captured: ManagedWorkerSourceMapSnapshot,
) {
  return {
    ...captured,
    bytes: managedWorkerBytes(map.bytes),
    original: checkedObjectIdentity(map),
    fieldsOwner: checkedObjectIdentity(map.fields),
    rawSites: map.rawReferenceSites && checkedObjectIdentity(map.rawReferenceSites),
    servedSites: map.servedReferenceSites && checkedObjectIdentity(map.servedReferenceSites),
    producer: checkedObjectIdentity(map.actualMapProducer),
    artifact: checkedObjectIdentity(map.actualMapArtifact),
    output: checkedObjectIdentity(map.actualOutputResource),
    bindings: checkedObjectIdentity(map.sourceBindings),
    sources: map.sourceBindings.map((binding) => [
      checkedObjectIdentity(binding),
      checkedObjectIdentity(binding.actualSourceProducer),
    ]),
    references: map.fieldReferences && checkedObjectIdentity(map.fieldReferences),
    origins: map.fieldReferences?.map((field) => [
      checkedObjectIdentity(field),
      checkedObjectIdentity(field.origin),
    ]),
  };
}

/** @internal Compare only repeated reads of a single original worker resource. */
export function snapshotManagedWorkerResourceInput(
  resource: ManagedWorkerDevelopmentResourceInput,
):
  | {
      readonly fingerprint: string;
      readonly rawMap: ManagedWorkerSourceMapSnapshot | undefined;
      readonly servedMap: ManagedWorkerSourceMapSnapshot | undefined;
    }
  | undefined {
  if (
    !resource ||
    typeof resource.actualResource !== "object" ||
    resource.actualResource === null ||
    !(resource.rawBytes instanceof Uint8Array) ||
    !(resource.servedBytes instanceof Uint8Array)
  )
    return undefined;

  const rawMap = resource.rawMap && snapshotManagedWorkerSourceMap(resource.rawMap);
  const servedMap = resource.servedMap && snapshotManagedWorkerSourceMap(resource.servedMap);

  if ((resource.rawMap && !rawMap) || (resource.servedMap && !servedMap)) return undefined;

  const rawFields = resource.rawMap && checkedDataEncoding(resource.rawMap.fields, true);
  const servedFields = resource.servedMap && checkedDataEncoding(resource.servedMap.fields, true);

  if ((rawMap && !rawFields) || (servedMap && !servedFields)) return undefined;

  const fingerprint = checkedDataEncoding(
    {
      original: checkedObjectIdentity(resource),
      producer: checkedObjectIdentity(resource.actualResource),
      resourceOriginKey: resource.resourceOriginKey,
      producerKind: resource.producerKind,
      artifactPath: resource.artifactPath,
      url: resource.url,
      mediaType: resource.mediaType,
      assetAttemptId: resource.assetAttemptId,
      rawBytes: managedWorkerBytes(resource.rawBytes),
      servedBytes: managedWorkerBytes(resource.servedBytes),
      rawFields,
      servedFields,
      rawMap: resource.rawMap && rawMap && managedWorkerMapInput(resource.rawMap, rawMap),
      servedMap:
        resource.servedMap && servedMap && managedWorkerMapInput(resource.servedMap, servedMap),
      metadata: resource.metadata,
      metadataOwner: resource.metadata && checkedObjectIdentity(resource.metadata),
      rawReferenceSites: resource.rawReferenceSites,
      servedReferenceSites: resource.servedReferenceSites,
      rawSites: resource.rawReferenceSites && checkedObjectIdentity(resource.rawReferenceSites),
      servedSites:
        resource.servedReferenceSites && checkedObjectIdentity(resource.servedReferenceSites),
    },
    false,
  );

  return fingerprint === undefined
    ? undefined
    : { fingerprint: hashText(fingerprint), rawMap, servedMap };
}

function snapshotManagedWorkerDevelopmentResources(
  development: IssueCompiledUpdateFactsInput["development"],
  state: PreparedCompiledUpdateFactsState,
  outputs: readonly FinalManagedByteRow[],
  physicalOutputs: readonly FinalManagedByteRow[],
  hostedAssets: IssueCompiledUpdateFactsInput["hostedAssets"],
): ManagedWorkerResourceSnapshot | undefined {
  if (
    !development ||
    development.assetAttemptId !== state.input.assetAttemptId ||
    !validManagedAttemptId(development.assetAttemptId) ||
    !Array.isArray(development.resources) ||
    (state.startupEmission && !development.resources.includes(state.startupEmission.output)) ||
    !Array.isArray(hostedAssets)
  )
    return undefined;

  const rows: ManagedDevelopmentOutputObservation["resources"][number][] = [];
  const actualResources: object[] = [];
  const actualResourceInputs: object[] = [
    development,
    development.resources,
    outputs,
    hostedAssets,
  ];
  const resourceFingerprints: string[] = [];
  const indexByOriginKey = new Map<string, number>();
  const siteBytes: {
    readonly originKey: string;
    readonly producerKind: ManagedWorkerProducerKind;
    readonly artifactPath: string;
    readonly rawBytes: Uint8Array;
    readonly servedBytes: Uint8Array;
    readonly rawSites: readonly ManagedWorkerResourceReferenceSite[];
    readonly servedSites: readonly ManagedWorkerResourceReferenceSite[];
  }[] = [];

  for (const resource of development.resources) {
    if (
      !resource ||
      typeof resource.actualResource !== "object" ||
      resource.actualResource === null ||
      !resource.resourceOriginKey ||
      !resource.artifactPath ||
      !resource.url ||
      !resource.mediaType ||
      !resource.producerKind ||
      !(resource.rawBytes instanceof Uint8Array) ||
      !(resource.servedBytes instanceof Uint8Array) ||
      indexByOriginKey.has(resource.resourceOriginKey)
    )
      return undefined;

    const capturedResource = snapshotManagedWorkerResourceInput(resource);

    if (!capturedResource) return undefined;

    const { rawMap, servedMap, fingerprint: resourceFingerprint } = capturedResource;
    const metadata =
      resource.metadata === undefined ? undefined : snapshotJsonRecord(resource.metadata);
    const rawReferenceSites = snapshotResourceReferenceSitesForBytes(
      resource.rawReferenceSites ?? [],
      resource.rawBytes,
    );
    const servedReferenceSites = snapshotResourceReferenceSitesForBytes(
      resource.servedReferenceSites ?? [],
      resource.servedBytes,
    );

    if (
      (resource.rawMap && !rawMap) ||
      (resource.servedMap && !servedMap) ||
      (resource.metadata !== undefined && !metadata) ||
      !rawReferenceSites ||
      !servedReferenceSites
    )
      return undefined;

    for (const map of [resource.rawMap, resource.servedMap]) {
      if (!map) continue;

      if (
        map.resourceOriginKey !== resource.resourceOriginKey ||
        map.actualOutputResource !== resource.actualResource ||
        !workerSourceMapBindingsCurrent(
          map,
          state.startupEmission,
          state.input.generatedReferences,
          development.resources,
        ) ||
        !workerSourceMapReferenceSitesBound(
          map,
          state.generatedReferenceSnapshot.rows,
          state.generatedReferenceSnapshot.emissions,
        )
      )
        return undefined;

      actualResourceInputs.push(
        map,
        map.bytes,
        map.fields,
        map.actualOutputResource,
        map.actualMapProducer,
        map.actualMapArtifact,
      );

      for (const binding of map.sourceBindings)
        actualResourceInputs.push(binding.actualSourceProducer);
    }

    resourceFingerprints.push(resourceFingerprint);
    actualResourceInputs.push(resource, resource.rawBytes, resource.servedBytes);

    const row = Object.freeze({
      resourceOriginKey: resource.resourceOriginKey,
      producerKind: resource.producerKind,
      artifactPath: resource.artifactPath,
      url: resource.url,
      mediaType: resource.mediaType,
      ...(resource.assetAttemptId === undefined ? {} : { assetAttemptId: resource.assetAttemptId }),
      rawBytes: new Uint8Array(resource.rawBytes),
      servedBytes: new Uint8Array(resource.servedBytes),
      ...(rawMap ? { rawMap } : {}),
      ...(servedMap ? { servedMap } : {}),
      ...(rawReferenceSites.length ? { rawReferenceSites } : {}),
      ...(servedReferenceSites.length ? { servedReferenceSites } : {}),
      ...(metadata ? { metadata } : {}),
    });

    indexByOriginKey.set(resource.resourceOriginKey, rows.length);
    rows.push(row);
    actualResources.push(resource.actualResource);
    siteBytes.push(
      Object.freeze({
        originKey: resource.resourceOriginKey,
        producerKind: resource.producerKind,
        artifactPath: resource.artifactPath,
        rawBytes: row.rawBytes,
        servedBytes: row.servedBytes,
        rawSites: rawReferenceSites,
        servedSites: servedReferenceSites,
      }),
    );
  }

  if (
    rows.length === 0 ||
    state.generatedReferenceSnapshot.referencedResourceOriginKeys.some(
      (key) => !indexByOriginKey.has(key),
    )
  )
    return undefined;

  const actualTargetByOriginKey = new Map<string, ManagedWorkerReferenceTargetInput>();

  for (const reference of state.input.generatedReferences) {
    for (const site of reference.sites) {
      const target = site.target;

      if (!target) return undefined;
      const previous = actualTargetByOriginKey.get(site.resourceOriginKey);

      if (
        previous &&
        (previous.actualResource !== target.actualResource ||
          previous.artifactPath !== target.artifactPath ||
          previous.url !== target.url ||
          previous.mediaType !== target.mediaType ||
          previous.assetAttemptId !== target.assetAttemptId ||
          previous.producerKind !== target.producerKind)
      )
        return undefined;

      actualTargetByOriginKey.set(site.resourceOriginKey, target);
    }
  }

  for (const [originKey, target] of actualTargetByOriginKey) {
    const targetIndex = indexByOriginKey.get(originKey);
    const targetResource =
      targetIndex === undefined ? undefined : development.resources[targetIndex];

    if (
      !targetResource ||
      target.actualResource !== targetResource.actualResource ||
      target.artifactPath !== targetResource.artifactPath ||
      target.url !== targetResource.url ||
      target.mediaType !== targetResource.mediaType ||
      target.producerKind !== targetResource.producerKind ||
      (targetResource.assetAttemptId !== undefined &&
        target.assetAttemptId !== targetResource.assetAttemptId)
    )
      return undefined;
  }

  for (const containing of siteBytes) {
    const resource = development.resources[indexByOriginKey.get(containing.originKey)!]!;

    if (
      !workerResourceSitesBoundToProducerRows(
        containing.rawSites,
        containing.rawBytes,
        state.generatedReferenceSnapshot.rows,
        containing.artifactPath,
        resource.rawMap,
        state.generatedReferenceSnapshot.emissions,
      ) ||
      !workerResourceSitesBoundToProducerRows(
        containing.servedSites,
        containing.servedBytes,
        state.generatedReferenceSnapshot.rows,
        containing.artifactPath,
        resource.servedMap,
        state.generatedReferenceSnapshot.emissions,
      )
    )
      return undefined;
  }

  const outputRows = [...outputs, ...physicalOutputs];

  for (const output of outputRows) {
    const matches = rows.filter(
      (resource) =>
        resource.artifactPath === output.artifactPath &&
        resource.url === output.moduleUrl &&
        sameBytes(resource.servedBytes, output.bytes),
    );

    if (matches.length !== 1) return undefined;

    actualResourceInputs.push(output, output.bytes);
  }

  for (const hosted of hostedAssets) {
    if (
      !hosted.artifactPath ||
      !hosted.url ||
      !(hosted.bytes instanceof Uint8Array) ||
      rows.filter(
        (resource) =>
          resource.artifactPath === hosted.artifactPath &&
          resource.url === hosted.url &&
          sameBytes(resource.servedBytes, hosted.bytes),
      ).length !== 1
    )
      return undefined;

    actualResourceInputs.push(hosted, hosted.bytes);
  }

  const fingerprint = hash(resourceFingerprints);

  return Object.freeze({
    rows: Object.freeze(rows),
    actualResources: Object.freeze(actualResources),
    actualResourceInputs: Object.freeze(actualResourceInputs),
    indexByOriginKey,
    fingerprint,
  });
}

function createManagedWorkerDevelopmentOutputObservation(
  state: PreparedCompiledUpdateFactsState,
  resourceSnapshot: ManagedWorkerResourceSnapshot,
  input: IssueCompiledUpdateFactsInput,
  finalBytes: Extract<FinalManagedBytesResult, { readonly kind: "analyzed" }>,
  runtimeClosure: RuntimeEntryClosure,
  physicalOutputs: readonly FinalManagedByteRow[],
): ManagedDevelopmentOutputObservation | undefined {
  const sourceRows: ManagedDevelopmentOutputObservation["sourceRows"][number][] = [];

  for (const row of state.generatedReferenceSnapshot.rows) {
    const sites: ManagedDevelopmentOutputObservation["sourceRows"][number]["sites"][number][] = [];

    for (const site of row.sites) {
      const resourceIndex = resourceSnapshot.indexByOriginKey.get(site.resourceOriginKey);

      if (resourceIndex === undefined) return undefined;
      sites.push(Object.freeze({ ...site, resourceIndex }));
    }

    sourceRows.push(Object.freeze({ ...row, sites: Object.freeze(sites) }));
  }

  const runtimeSnapshot = snapshotJsonValue(runtimeClosure);
  const importsSnapshot = snapshotJsonValue(finalBytes.preloadedRuntimeImports);

  if (!runtimeSnapshot || !Array.isArray(importsSnapshot)) return undefined;

  const unprovedReasons = managedWorkerNativeUseUnprovedReasons(sourceRows);
  const definitionsImportSiteId = selectManagedDefinitionsImportSiteId(
    state,
    resourceSnapshot,
    input,
    runtimeClosure,
    physicalOutputs,
  );

  if (!definitionsImportSiteId)
    unprovedReasons.push(
      "The Runtime-managed definitions loader is not bound to one actual candidate entry output and source site.",
    );

  return Object.freeze({
    kind: "managed-worker-development-output" as const,
    version: 1 as const,
    assetAttemptId: input.development.assetAttemptId,
    ...(definitionsImportSiteId ? { definitionsImportSiteId } : {}),
    complete: unprovedReasons.length === 0 && definitionsImportSiteId !== undefined,
    unprovedReasons: Object.freeze(unprovedReasons),
    generatedProgram: Object.freeze({
      filename: state.input.generatedProgram.filename,
      source: state.input.generatedProgram.source,
    }),
    physicalRuntimeProgram: Object.freeze({
      filename: state.input.physicalRuntimeProgram.filename,
      source: state.input.physicalRuntimeProgram.source,
    }),
    sourceRows: Object.freeze(sourceRows),
    emissions: state.generatedReferenceSnapshot.emissions,
    resources: resourceSnapshot.rows,
    finalModules: Object.freeze(
      finalBytes.modules.map((module) =>
        Object.freeze({
          artifactPath: module.artifactPath,
          moduleUrl: module.moduleUrl,
          byteDigest: module.byteDigest,
          evaluation: module.evaluation,
        }),
      ),
    ),
    finalImports: Object.freeze(
      finalBytes.imports.map((edge) =>
        Object.freeze({
          importerArtifactPath: edge.importerArtifactPath,
          importerUrl: edge.importerUrl,
          kind: edge.kind,
          ...(edge.specifier === undefined ? {} : { specifier: edge.specifier }),
          span: Object.freeze({ start: edge.span.start, end: edge.span.end }),
          targetUrls: Object.freeze([...edge.targetUrls]),
          sourceSiteTextMatch: edge.sourceSiteTextMatch,
        }),
      ),
    ),
    hostFrame: Object.freeze(
      input.hostedAssets.map((asset) =>
        Object.freeze({
          artifactPath: asset.artifactPath,
          url: asset.url,
          bytes: new Uint8Array(asset.bytes),
        }),
      ),
    ),
    runtimeClosure: runtimeSnapshot as RuntimeEntryClosure,
    preloadedRuntimeImports: importsSnapshot as readonly PreloadedRuntimeImport[],
  });
}

/** @internal Check the selected incoming edge only. This cannot issue a Runtime closure. */
export function matchesMappedBootstrapEdge(
  bootstrap: RuntimeEntryClosure["bootstrapPackageSelection"],
  mapped: RuntimeEntryClosure["modules"][number]["sources"][number],
): boolean {
  const edges = mapped.incomingEdges.filter(
    (edge) =>
      edge.from === bootstrap.issuerFilename && edge.specifier === bootstrap.requestSpecifier,
  );
  const edge = edges[0];

  return (
    edges.length === 1 &&
    edge?.outcome === "resolved" &&
    edge.resolvedFilename === mapped.filename &&
    edge.resolvedDigest === mapped.digest &&
    bootstrap.resolvedFilename === mapped.filename &&
    bootstrap.resolvedDigest === mapped.digest
  );
}

// The startup selects the public Runtime and its relative bootstrap. The loader
// has its own mapped source and must come from that bootstrap's browser import.
function physicalLoaderRow(
  closure: RuntimeEntryClosure,
  rows: readonly ManagedWorkerPreparedSourceRow[],
  issuer: GeneratedManagedProgramSource,
): ManagedWorkerPreparedSourceRow | undefined {
  const { managedLoader, packageSelection, bootstrapPackageSelection: bootstrap } = closure;
  const source = managedLoader.source;

  if (
    runtimeEntryClosureHash(closure) !== closure.closureHash ||
    packageSelection.issuerFilename !== issuer.filename ||
    packageSelection.issuerDigest !== hashText(issuer.source) ||
    packageSelection.requestSpecifier !== "hesperia/runtime" ||
    bootstrap.issuerFilename !== packageSelection.resolvedFilename ||
    bootstrap.issuerDigest !== packageSelection.resolvedDigest ||
    bootstrap.exportName !== "bootstrapDevelopmentApplication" ||
    (bootstrap.requestSpecifier !== "./application.js" &&
      bootstrap.requestSpecifier !== "./application.ts") ||
    !closure.modules.some((entry) =>
      entry.sources.some((mapped) => matchesMappedBootstrapEdge(bootstrap, mapped)),
    )
  )
    return undefined;

  const importers = closure.modules.filter(
    (entry) =>
      entry.artifactPath === managedLoader.importerArtifactPath &&
      entry.moduleUrl === managedLoader.importerUrl,
  );
  const sources = importers[0]?.sources.filter((item) => item.filename === source.filename);
  const mapped = sources?.[0];

  if (
    importers.length !== 1 ||
    !mapped ||
    sources?.length !== 1 ||
    mapped.digest !== source.sourceDigest
  )
    return undefined;

  if (
    !matchesMappedDevelopmentDefinitionsEdge(bootstrap.resolvedFilename, packageSelection, mapped)
  )
    return undefined;

  const matches = rows.filter(
    (row) => normalizeFilename(row.filename) === normalizeFilename(source.filename),
  );
  const row = matches[0];

  if (
    matches.length !== 1 ||
    row?.producerKind !== "runtime-entry" ||
    row.filename !== source.filename ||
    row.emissionIndex !== undefined ||
    row.source !== row.siteSource ||
    hashText(row.source) !== source.sourceDigest
  )
    return undefined;

  return row;
}

function selectManagedDefinitionsImportSiteId(
  state: PreparedCompiledUpdateFactsState,
  resources: ManagedWorkerResourceSnapshot,
  input: Pick<
    IssueCompiledUpdateFactsInput,
    "development" | "outputs" | "hostedAssets" | "definitionsEntryAssociation"
  >,
  runtimeClosure: RuntimeEntryClosure,
  physicalOutputs: readonly FinalManagedByteRow[],
): string | undefined {
  const association = input.definitionsEntryAssociation;

  if (
    !association ||
    !validManagedAttemptId(input.development.assetAttemptId) ||
    association.assetAttemptId !== input.development.assetAttemptId ||
    !association.resourceOriginKey ||
    !association.artifactPath ||
    !association.url ||
    !association.buildRoot ||
    typeof association.actualDefinitionsResource !== "object" ||
    association.actualDefinitionsResource === null ||
    typeof association.actualProducer !== "object" ||
    association.actualProducer === null ||
    typeof association.actualMetadataOutput?.record !== "object" ||
    association.actualMetadataOutput.record === null
  )
    return undefined;

  const entry = association.actualEntryAssociation;
  const metadataOutput = association.actualMetadataOutput;

  if (
    !entry?.requestedEntryPoint ||
    !entry.resolvedModuleId ||
    entry.namespace !== "hesperia-generated" ||
    entry.requestedEntryPoint !== `${entry.namespace}:${entry.resolvedModuleId}` ||
    !metadataOutput.key ||
    !metadataOutput.path ||
    metadataOutput.entryPoint !== entry.requestedEntryPoint
  )
    return undefined;

  const producerOutputs = (association.actualProducer as { readonly outputs?: unknown }).outputs;
  const metafile = (association.actualProducer as { readonly metafile?: unknown }).metafile;
  const metafileOutputs =
    metafile && typeof metafile === "object"
      ? (metafile as { readonly outputs?: unknown }).outputs
      : undefined;

  if (
    !Array.isArray(producerOutputs) ||
    !producerOutputs.includes(association.actualDefinitionsResource) ||
    !metafileOutputs ||
    typeof metafileOutputs !== "object" ||
    !Object.hasOwn(metafileOutputs, metadataOutput.key) ||
    (metafileOutputs as Record<string, unknown>)[metadataOutput.key] !== metadataOutput.record ||
    (metadataOutput.record as { readonly entryPoint?: unknown }).entryPoint !==
      entry.requestedEntryPoint ||
    (association.actualDefinitionsResource as { readonly kind?: unknown }).kind !== "entry-point"
  )
    return undefined;

  const root = resolve(association.buildRoot);
  const rootPath = (path: string): string | undefined => {
    const resolved = resolve(root, path);
    const fromRoot = relative(root, resolved);

    return !fromRoot ||
      fromRoot === ".." ||
      fromRoot.startsWith("../") ||
      fromRoot.startsWith("..\\")
      ? undefined
      : resolved;
  };
  const metadataPath = rootPath(metadataOutput.path);
  const artifactPath = rootPath(association.artifactPath);
  const buildArtifactPath =
    typeof (association.actualDefinitionsResource as { readonly path?: unknown }).path === "string"
      ? rootPath((association.actualDefinitionsResource as { readonly path: string }).path)
      : undefined;

  if (
    !metadataPath ||
    !artifactPath ||
    !buildArtifactPath ||
    metadataPath !== artifactPath ||
    artifactPath !== buildArtifactPath
  )
    return undefined;

  const resourceIndex = resources.indexByOriginKey.get(association.resourceOriginKey);
  const resourceInputRows = input.development.resources.filter(
    (row) =>
      row.actualResource === association.actualDefinitionsResource &&
      row.resourceOriginKey === association.resourceOriginKey &&
      row.artifactPath === association.artifactPath &&
      row.url === association.url &&
      row.assetAttemptId === association.assetAttemptId &&
      row.producerKind === "compatible-definitions",
  );
  const resource = resourceIndex === undefined ? undefined : resources.rows[resourceIndex];
  const rawOutputs = input.outputs.filter(
    (row) => row.artifactPath === association.artifactPath && row.moduleUrl === association.url,
  );
  const hostedOutputs = input.hostedAssets.filter(
    (row) => row.artifactPath === association.artifactPath && row.url === association.url,
  );

  if (
    resourceIndex === undefined ||
    resources.actualResources[resourceIndex] !== association.actualDefinitionsResource ||
    resourceInputRows.length !== 1 ||
    !resource ||
    resource.producerKind !== "compatible-definitions" ||
    resource.assetAttemptId !== association.assetAttemptId ||
    rawOutputs.length !== 1 ||
    hostedOutputs.length !== 1 ||
    !sameBytes(rawOutputs[0]!.bytes, resource.rawBytes) ||
    !sameBytes(hostedOutputs[0]!.bytes, resource.servedBytes)
  )
    return undefined;

  const loader = runtimeClosure.managedLoader;
  const loaderEdges = runtimeClosure.imports.filter(
    (edge) =>
      edge.importerArtifactPath === loader.importerArtifactPath &&
      edge.importerUrl === loader.importerUrl &&
      edge.kind === "dynamic" &&
      edge.span.start === loader.span.start &&
      edge.span.end === loader.span.end,
  );
  const physicalImporterRows = physicalOutputs.filter(
    (row) =>
      row.artifactPath === loader.importerArtifactPath && row.moduleUrl === loader.importerUrl,
  );

  if (loaderEdges.length !== 1 || physicalImporterRows.length !== 1) return undefined;
  const importerSource = decodeExactUtf8(physicalImporterRows[0]!.bytes);

  if (!importerSource) return undefined;
  const finalImports = readFinalManagedImportExpressionSites(
    loader.importerArtifactPath,
    importerSource,
  );

  if (
    !finalImports ||
    finalImports.filter(
      (site) => site.byteSpan.start === loader.span.start && site.byteSpan.end === loader.span.end,
    ).length !== 1
  )
    return undefined;

  const rows = state.generatedReferenceSnapshot.rows;
  const physical = state.startupEmission
    ? physicalLoaderRow(runtimeClosure, rows, state.verifiedProgram)
    : undefined;

  if (state.startupEmission && !physical) return undefined;

  const sourceRows = physical
    ? [physical]
    : rows.filter(
        (row) =>
          row.producerKind === "compiler-emission" &&
          row.filename === loader.source.filename &&
          sha256Bytes(new TextEncoder().encode(row.source)) === loader.source.sourceDigest,
      );

  if (sourceRows.length !== 1) return undefined;
  const loaderSites = readFinalManagedImportExpressionSites(
    sourceRows[0]!.filename,
    sourceRows[0]!.source,
  );

  if (
    !loaderSites ||
    loaderSites.filter(
      (site) =>
        site.byteSpan.start === loader.source.span.start &&
        site.byteSpan.end === loader.source.span.end,
    ).length !== 1
  )
    return undefined;

  const sourceSite = loaderSites.find(
    (site) =>
      site.byteSpan.start === loader.source.span.start &&
      site.byteSpan.end === loader.source.span.end,
  );

  return sourceSite
    ? managedNativeUseSiteIdForSourceSite(
        loader.source.filename,
        sourceSite.span,
        sourceSite.operandText,
        input.development.assetAttemptId,
      )
    : undefined;
}

function managedWorkerNativeUseUnprovedReasons(
  sourceRows: readonly ManagedDevelopmentOutputObservation["sourceRows"][number][],
): string[] {
  const reasons: string[] = [];

  for (const row of sourceRows) {
    if (row.producerKind !== "route-guard") continue;
    const imports = readFinalManagedImportExpressionSites(row.filename, row.source);

    if (!imports) {
      reasons.push(
        `Native-use source for route guard ${row.filename} could not be parsed exactly.`,
      );
      continue;
    }

    if (imports.length > 0)
      reasons.push(
        `Route guard ${row.filename} contains native imports without an admitted managed-use port.`,
      );
  }

  return reasons;
}

/** @internal Read complete bytes and original producer associations from one genuine issued result. */
export function readIssuedManagedDevelopmentOutputObservation(
  actualIssuedResult: IssueCompiledUpdateFactsResult,
): ManagedDevelopmentOutputObservation | undefined {
  const binding =
    actualIssuedResult && typeof actualIssuedResult === "object"
      ? issuedManagedDevelopmentOutputObservations.get(actualIssuedResult)
      : undefined;

  if (
    !binding ||
    binding.result !== actualIssuedResult ||
    binding.request.prepared !== binding.prepared.handle ||
    binding.request.development !== binding.developmentInput ||
    binding.request.definitionsEntryAssociation !== binding.definitionsEntryAssociation ||
    binding.request.hostedAssets !== binding.hostedAssetsInput ||
    binding.request.outputs !== binding.finalOutputsInput ||
    binding.request.physicalRuntimeResult !== binding.physicalRuntimeResult ||
    binding.request.finalBytesResult !== binding.finalBytesAttempt.result ||
    actualIssuedResult.kind !== "issued" ||
    checkedDataEncoding(actualIssuedResult, true) !== binding.issuedFactsFingerprint
  )
    return undefined;

  const references = snapshotManagedWorkerGeneratedReferences(
    binding.prepared.input.compilation,
    binding.prepared.input.generatedReferences,
    binding.prepared.input.assetAttemptId,
    binding.prepared.input.startupEmission,
  );
  const resources = snapshotManagedWorkerDevelopmentResources(
    binding.developmentInput,
    binding.prepared,
    binding.finalOutputsInput,
    binding.physicalOutputsInput,
    binding.hostedAssetsInput,
  );
  const currentPhysicalRuntime = readCurrentManagedPhysicalRuntimeClosureResult(
    binding.physicalRuntimeResult,
    preparedPhysicalRuntimeInput(binding.prepared, binding.physicalRuntimeAttempt),
  );
  const currentDefinitionsSiteId =
    currentPhysicalRuntime?.kind === "complete" && resources
      ? selectManagedDefinitionsImportSiteId(
          binding.prepared,
          resources,
          {
            development: binding.developmentInput,
            outputs: binding.finalOutputsInput,
            hostedAssets: binding.hostedAssetsInput,
            definitionsEntryAssociation: binding.definitionsEntryAssociation,
          },
          currentPhysicalRuntime.closure,
          binding.physicalOutputsInput,
        )
      : undefined;

  if (
    !preparedCompiledUpdateFactsCurrent(binding.prepared) ||
    currentPhysicalRuntime !== binding.physicalRuntimeResult ||
    currentPreparedFinalBytes(
      binding.prepared,
      binding.request,
      binding.physicalRuntimeAttempt,
      binding.finalBytesAttempt,
    ) !== binding.finalBytesAttempt.result ||
    !references ||
    !sameManagedWorkerReferences(references, binding.prepared.generatedReferenceSnapshot) ||
    !sameObjectList(references.actualReferenceProducers, binding.actualReferenceProducers) ||
    !resources ||
    resources.fingerprint !== binding.developmentFingerprint ||
    resources.rows.length !== binding.observation.resources.length ||
    resources.rows.some((row, index) => {
      const prior = binding.observation.resources[index]!;

      return (
        !sameBytes(row.rawBytes, prior.rawBytes) ||
        !sameBytes(row.servedBytes, prior.servedBytes) ||
        !sameOptionalBytes(row.rawMap?.bytes, prior.rawMap?.bytes) ||
        !sameOptionalBytes(row.servedMap?.bytes, prior.servedMap?.bytes)
      );
    }) ||
    !sameObjectList(resources.actualResources, binding.actualResources) ||
    !sameObjectList(resources.actualResourceInputs, binding.actualResourceInputs) ||
    currentDefinitionsSiteId !== binding.observation.definitionsImportSiteId
  )
    return undefined;

  return cloneManagedDevelopmentOutputObservation(binding.observation);
}

function cloneManagedDevelopmentOutputObservation(
  observation: ManagedDevelopmentOutputObservation,
): ManagedDevelopmentOutputObservation {
  return Object.freeze({
    ...observation,
    sourceRows: Object.freeze(
      observation.sourceRows.map((row) =>
        Object.freeze({
          ...row,
          sites: Object.freeze(
            row.sites.map((site) =>
              Object.freeze({
                ...site,
                span: Object.freeze({ ...site.span }),
                ...(site.nativeImportSpan
                  ? { nativeImportSpan: Object.freeze({ ...site.nativeImportSpan }) }
                  : {}),
                ...(site.siteIdSpan ? { siteIdSpan: Object.freeze({ ...site.siteIdSpan }) } : {}),
                ...(site.callableSpan
                  ? { callableSpan: Object.freeze({ ...site.callableSpan }) }
                  : {}),
              }),
            ),
          ),
        }),
      ),
    ),
    emissions: Object.freeze(
      observation.emissions.map((emission) =>
        Object.freeze({
          ...emission,
          ...(emission.emittedMapBytes
            ? { emittedMapBytes: new Uint8Array(emission.emittedMapBytes) }
            : {}),
          ...(emission.emittedMapFields
            ? { emittedMapFields: snapshotJsonRecord(emission.emittedMapFields)! }
            : {}),
          ...(emission.nativeUseShape
            ? { nativeUseShape: cloneManagedNativeUseShape(emission.nativeUseShape) }
            : {}),
        }),
      ),
    ),
    resources: Object.freeze(
      observation.resources.map((resource) =>
        Object.freeze({
          ...resource,
          rawBytes: new Uint8Array(resource.rawBytes),
          servedBytes: new Uint8Array(resource.servedBytes),
          ...(resource.rawMap ? { rawMap: cloneSourceMap(resource.rawMap) } : {}),
          ...(resource.servedMap ? { servedMap: cloneSourceMap(resource.servedMap) } : {}),
          ...(resource.rawReferenceSites
            ? { rawReferenceSites: cloneReferenceSites(resource.rawReferenceSites) }
            : {}),
          ...(resource.servedReferenceSites
            ? { servedReferenceSites: cloneReferenceSites(resource.servedReferenceSites) }
            : {}),
          ...(resource.metadata ? { metadata: snapshotJsonRecord(resource.metadata)! } : {}),
        }),
      ),
    ),
    finalModules: Object.freeze(
      observation.finalModules.map((module) => Object.freeze({ ...module })),
    ),
    finalImports: Object.freeze(
      observation.finalImports.map((edge) =>
        Object.freeze({
          ...edge,
          span: Object.freeze({ ...edge.span }),
          targetUrls: Object.freeze([...edge.targetUrls]),
        }),
      ),
    ),
    hostFrame: Object.freeze(
      observation.hostFrame.map((asset) =>
        Object.freeze({
          ...asset,
          bytes: new Uint8Array(asset.bytes),
        }),
      ),
    ),
    runtimeClosure: snapshotJsonValue(observation.runtimeClosure) as RuntimeEntryClosure,
    preloadedRuntimeImports: snapshotJsonValue(
      observation.preloadedRuntimeImports,
    ) as readonly PreloadedRuntimeImport[],
  });
}

function cloneSourceMap(map: ManagedWorkerSourceMapSnapshot): ManagedWorkerSourceMapSnapshot {
  return Object.freeze({
    resourceOriginKey: map.resourceOriginKey,
    artifactPath: map.artifactPath,
    url: map.url,
    bytes: new Uint8Array(map.bytes),
    fields: snapshotJsonRecord(map.fields)!,
    sourceBindings: Object.freeze(
      map.sourceBindings.map((binding) => Object.freeze({ ...binding })),
    ),
    fieldReferences: Object.freeze(
      map.fieldReferences.map((reference) =>
        Object.freeze({
          ...reference,
          jsonPath: Object.freeze([...reference.jsonPath]),
          tokenSpan: Object.freeze({ ...reference.tokenSpan }),
        }),
      ),
    ),
    ...(map.rawReferenceSites
      ? { rawReferenceSites: cloneReferenceSites(map.rawReferenceSites) }
      : {}),
    ...(map.servedReferenceSites
      ? { servedReferenceSites: cloneReferenceSites(map.servedReferenceSites) }
      : {}),
  });
}

function cloneReferenceSites(
  sites: readonly ManagedWorkerResourceReferenceSite[],
): readonly ManagedWorkerResourceReferenceSite[] {
  return Object.freeze(
    sites.map((site) =>
      Object.freeze({
        ...site,
        span: Object.freeze({ ...site.span }),
        producerSpan: Object.freeze({ ...site.producerSpan }),
        ...(site.importSpan ? { importSpan: Object.freeze({ ...site.importSpan }) } : {}),
        ...(site.jsonPath ? { jsonPath: Object.freeze([...site.jsonPath]) } : {}),
      }),
    ),
  );
}

function cloneManagedNativeUseShape(
  shape: NonNullable<ManagedDevelopmentOutputObservation["emissions"][number]["nativeUseShape"]>,
): NonNullable<ManagedDevelopmentOutputObservation["emissions"][number]["nativeUseShape"]> {
  return Object.freeze({
    ...shape,
    ...(shape.factoryBoundary
      ? {
          factoryBoundary: Object.freeze({
            ...shape.factoryBoundary,
            functionSpan: Object.freeze({ ...shape.factoryBoundary.functionSpan }),
            enterCallSpan: Object.freeze({ ...shape.factoryBoundary.enterCallSpan }),
            leaveCallSpan: Object.freeze({ ...shape.factoryBoundary.leaveCallSpan }),
          }),
        }
      : {}),
    nativeSites: Object.freeze(
      shape.nativeSites.map((site) =>
        Object.freeze({
          ...site,
          sourceSpan: Object.freeze({ ...site.sourceSpan }),
        }),
      ),
    ),
    callables: Object.freeze(
      shape.callables.map((callable) =>
        Object.freeze({
          ...callable,
          sourceSpan: Object.freeze({ ...callable.sourceSpan }),
          nativeSiteIds: Object.freeze([...callable.nativeSiteIds]),
        }),
      ),
    ),
    capturesAndCalls: Object.freeze(
      shape.capturesAndCalls.map((edge) =>
        Object.freeze({
          ...edge,
          fromSpan: Object.freeze({ ...edge.fromSpan }),
          toSpan: Object.freeze({ ...edge.toSpan }),
          span: Object.freeze({ ...edge.span }),
        }),
      ),
    ),
    qualifiedCalls: Object.freeze(
      shape.qualifiedCalls.map((edge) =>
        Object.freeze({
          ...edge,
          callSpan: Object.freeze({ ...edge.callSpan }),
          callerSpan: Object.freeze({ ...edge.callerSpan }),
          calleeSpan: Object.freeze({ ...edge.calleeSpan }),
          wrapperSpan: Object.freeze({ ...edge.wrapperSpan }),
          markerSpan: Object.freeze({ ...edge.markerSpan }),
          invocationSpan: Object.freeze({ ...edge.invocationSpan }),
          callerFunctionSpan: Object.freeze({ ...edge.callerFunctionSpan }),
          calleeFunctionSpan: Object.freeze({ ...edge.calleeFunctionSpan }),
        }),
      ),
    ),
    functionCreations: Object.freeze(
      shape.functionCreations.map((creation) =>
        Object.freeze({
          ...creation,
          sourceSpan: Object.freeze({ ...creation.sourceSpan }),
          emittedOperationSpan: Object.freeze({ ...creation.emittedOperationSpan }),
          emittedSiteIdTokenSpan: Object.freeze({ ...creation.emittedSiteIdTokenSpan }),
          emittedFunctionSpan: Object.freeze({ ...creation.emittedFunctionSpan }),
        }),
      ),
    ),
    functionCreationManifests: Object.freeze(
      shape.functionCreationManifests.map((manifest) =>
        Object.freeze({
          ...manifest,
          sourceSpan: Object.freeze({ ...manifest.sourceSpan }),
          siteIds: Object.freeze([...manifest.siteIds]),
          compatibleOptionsSpan: Object.freeze({ ...manifest.compatibleOptionsSpan }),
          manifestPropertySpan: Object.freeze({ ...manifest.manifestPropertySpan }),
          siteIdsSpan: Object.freeze({ ...manifest.siteIdsSpan }),
          emittedSiteIdTokenSpans: Object.freeze(
            manifest.emittedSiteIdTokenSpans.map((span) => Object.freeze({ ...span })),
          ),
        }),
      ),
    ),
    unprovedReasons: Object.freeze([...shape.unprovedReasons]),
  });
}

/** Compare two complete worker/Hosting records without issuing publication or no-op authority. */
export async function compareManagedDevelopmentOutputs(
  input: ManagedDevelopmentOutputComparisonInput,
): Promise<ManagedDevelopmentOutputComparison> {
  const invalid = validateDevelopmentComparisonInput(input);

  if (invalid) return managedOutputComparisonUnproved(invalid);

  const previous = input.previous;
  const candidate = input.candidate;
  const reasons: string[] = [];
  const worker = compareManagedWorkerObservations(previous.worker, candidate.worker);

  reasons.push(...worker.reasons);
  const hosting = compareManagedHostingObservations(previous.hosting, candidate.hosting);

  reasons.push(...hosting.reasons);

  if (reasons.length)
    return Object.freeze({
      kind: "changed" as const,
      reasons: Object.freeze([...new Set(reasons)]),
    });

  return Object.freeze({
    kind: "equivalent" as const,
    correspondence: Object.freeze({
      resources: Object.freeze(worker.resourcePairs),
      producerSources: Object.freeze(worker.sourcePairs),
      referencePairs: Object.freeze([...worker.referencePairs, ...hosting.referencePairs]),
    }),
  });
}

function validateDevelopmentComparisonInput(
  input: ManagedDevelopmentOutputComparisonInput,
): string | undefined {
  if (!input || !input.previous || !input.candidate)
    return "The comparison has no complete previous/candidate pair.";

  for (const pair of [input.previous, input.candidate]) {
    if (!validWorkerObservation(pair.worker))
      return "A worker observation is incomplete or malformed.";

    if (!validHostingObservation(pair.hosting))
      return "A Hosting observation is incomplete or malformed.";

    if (pair.worker.assetAttemptId !== pair.hosting.assetAttemptId)
      return "Worker and Hosting observations belong to different managed attempts.";
  }

  return undefined;
}

type StartupObservationRow = ManagedDevelopmentOutputObservation["sourceRows"][number];

/** @internal Require both endpoints from the composed Compiler map, never a text search. */
export function observedStartupToken(
  fields: Readonly<Record<string, unknown>>,
  authored: string,
  span: { readonly start: number; readonly end: number },
  emitted: string,
  value: string,
): { readonly start: number; readonly end: number } | undefined {
  if (!sourceJsonStringMatches(authored, span, value)) return undefined;

  const mapped = projectSourceMapSpan(fields, authored, span, emitted);

  return mapped && sourceJsonStringMatches(emitted, mapped, value) ? mapped : undefined;
}

function authenticatedStartupCoordinates(
  value: ManagedDevelopmentOutputObservation,
  row: StartupObservationRow,
): boolean {
  if (
    row.producerKind !== "startup" ||
    row.filename !== value.generatedProgram.filename ||
    row.source !== value.generatedProgram.source ||
    row.source !== row.siteSource ||
    row.emissionIndex === undefined ||
    value.sourceRows.filter((item) => item.producerKind === "startup").length !== 1
  )
    return false;

  const emission = value.emissions[row.emissionIndex];
  const fields = emission?.emittedMapFields;
  const attempts = row.sites.filter((site) => site.role === "attempt-identity");
  const attempt = attempts[0];

  if (
    !emission ||
    emission.filename !== row.filename ||
    emission.authoredSource !== row.source ||
    !matchesStartupNormalization(row.filename, row.source, emission.normalizedSource) ||
    !emission.emittedMapPresent ||
    !emission.emittedMapEncoding ||
    !emission.emittedMapBytes ||
    !fields ||
    !attempt ||
    attempts.length !== 1 ||
    attempt.declarationKey !== "startup:asset-attempt" ||
    attempt.decodedValue !== value.assetAttemptId ||
    attempt.tokenEncoding !== "json-string" ||
    value.runtimeClosure.packageSelection.issuerFilename !== row.filename ||
    value.runtimeClosure.packageSelection.issuerDigest !== hashText(emission.emittedCode)
  )
    return false;

  const map = snapshotCompilerMap(fields);

  if (!map || !sameBytes(map.bytes, emission.emittedMapBytes)) return false;

  const resource = value.resources[attempt.resourceIndex];

  if (
    resource?.producerKind !== "startup" ||
    resource.assetAttemptId !== value.assetAttemptId ||
    resource.resourceOriginKey !== attempt.resourceOriginKey ||
    !resource.rawMap ||
    !resource.servedMap
  )
    return false;

  for (const map of [resource.rawMap, resource.servedMap]) {
    const raw = map === resource.rawMap;
    const bindings = map.sourceBindings.filter((binding) => binding.producerKind === "startup");

    if (
      bindings.length !== 1 ||
      bindings[0]?.filename !== row.filename ||
      bindings[0].sourceKind !== (raw ? "emitted-code" : "producer-source") ||
      bindings[0].sourceText !== (raw ? emission.emittedCode : row.source)
    )
      return false;
  }

  const imports = row.sites.filter((site) => site.role === "startup-import");

  if (!imports.length || row.sites.length !== 1 + 2 * imports.length) return false;

  for (const site of row.sites) {
    if (
      !observedStartupToken(fields, row.source, site.span, emission.emittedCode, site.decodedValue)
    )
      return false;

    if (site === attempt) continue;
    if (!site.nativeSiteId) return false;
    if (site.role === "startup-import") continue;
    if (site.role !== "native-site-id" || site.nativeSiteId !== site.decodedValue) return false;

    const peers = imports.filter(
      (other) =>
        other.declarationKey === site.declarationKey &&
        other.resourceIndex === site.resourceIndex &&
        other.resourceOriginKey === site.resourceOriginKey &&
        other.nativeSiteId === site.nativeSiteId &&
        other.siteIdSpan?.start === site.span.start &&
        other.siteIdSpan.end === site.span.end,
    );

    if (peers.length !== 1) return false;
  }

  return true;
}

function validWorkerObservation(value: ManagedDevelopmentOutputObservation): boolean {
  if (
    !value ||
    value.kind !== "managed-worker-development-output" ||
    value.version !== 1 ||
    !validManagedAttemptId(value.assetAttemptId) ||
    typeof value.definitionsImportSiteId !== "string" ||
    !/^[0-9a-f]{64}$/.test(value.definitionsImportSiteId) ||
    value.complete !== true ||
    !Array.isArray(value.sourceRows) ||
    !Array.isArray(value.emissions) ||
    !Array.isArray(value.resources) ||
    !Array.isArray(value.finalModules) ||
    !Array.isArray(value.finalImports) ||
    !Array.isArray(value.hostFrame) ||
    !value.generatedProgram?.filename ||
    typeof value.generatedProgram.source !== "string" ||
    !value.physicalRuntimeProgram?.filename ||
    typeof value.physicalRuntimeProgram.source !== "string"
  )
    return false;

  const resourceKeys = new Set<string>();

  for (const resource of value.resources) {
    if (
      !resource.resourceOriginKey ||
      resourceKeys.has(resource.resourceOriginKey) ||
      !resource.artifactPath ||
      !resource.url ||
      !resource.mediaType ||
      !(resource.rawBytes instanceof Uint8Array) ||
      !(resource.servedBytes instanceof Uint8Array) ||
      (resource.rawMap !== undefined && !validObservedSourceMap(resource.rawMap)) ||
      (resource.servedMap !== undefined && !validObservedSourceMap(resource.servedMap)) ||
      !validByteReferenceSites(resource.rawReferenceSites, resource.rawBytes) ||
      !validByteReferenceSites(resource.servedReferenceSites, resource.servedBytes) ||
      !workerResourceSitesBoundToProducerRows(
        resource.rawReferenceSites ?? [],
        resource.rawBytes,
        value.sourceRows,
        resource.artifactPath,
        resource.rawMap,
        value.emissions,
      ) ||
      !workerResourceSitesBoundToProducerRows(
        resource.servedReferenceSites ?? [],
        resource.servedBytes,
        value.sourceRows,
        resource.artifactPath,
        resource.servedMap,
        value.emissions,
      ) ||
      (resource.rawMap !== undefined &&
        !workerSourceMapReferenceSitesBound(resource.rawMap, value.sourceRows, value.emissions)) ||
      (resource.servedMap !== undefined &&
        !workerSourceMapReferenceSitesBound(resource.servedMap, value.sourceRows, value.emissions))
    )
      return false;

    resourceKeys.add(resource.resourceOriginKey);
  }

  const sourceKeys = new Set<string>();

  for (const row of value.sourceRows) {
    const key = `${row.producerKind}\n${row.filename}`;

    if (
      !row.producerKind ||
      !row.filename ||
      sourceKeys.has(key) ||
      typeof row.source !== "string" ||
      typeof row.siteSource !== "string" ||
      (row.metadata !== undefined && checkedDataEncoding(row.metadata, true) === undefined) ||
      row.sourceCoordinateUnit !== "utf16" ||
      !Array.isArray(row.sites)
    )
      return false;

    const authoredStartup = row.producerKind === "startup" && row.emissionIndex !== undefined;

    if (authoredStartup && !authenticatedStartupCoordinates(value, row)) return false;

    sourceKeys.add(key);
    const siteKeys = new Set<string>();

    for (const site of row.sites) {
      const siteKey = managedReferenceKey(site);

      if (
        !siteKey ||
        siteKeys.has(siteKey) ||
        site.sourceCoordinateUnit !== "utf16" ||
        !validUtf16Span(row.siteSource, site.span) ||
        (site.tokenEncoding === "json-string" &&
          !sourceJsonStringMatches(row.siteSource, site.span, site.decodedValue)) ||
        (site.nativeImportSpan !== undefined &&
          !validUtf16Span(row.siteSource, site.nativeImportSpan)) ||
        !resourceKeys.has(site.resourceOriginKey) ||
        !Number.isSafeInteger(site.resourceIndex) ||
        value.resources[site.resourceIndex]?.resourceOriginKey !== site.resourceOriginKey
      )
        return false;

      siteKeys.add(siteKey);

      if (
        site.nativeSiteId &&
        !(authoredStartup && site.role === "native-site-id") &&
        (managedNativeUseSiteIdForSourceSite(
          row.filename,
          site.nativeImportSpan ?? site.span,
          site.decodedValue,
          value.assetAttemptId,
        ) !== site.nativeSiteId ||
          !row.sites.some(
            (
              candidateSite: ManagedDevelopmentOutputObservation["sourceRows"][number]["sites"][number],
            ) =>
              candidateSite.declarationKey === site.declarationKey &&
              candidateSite.resourceOriginKey === site.resourceOriginKey &&
              candidateSite.role === "native-site-id" &&
              candidateSite.decodedValue === site.nativeSiteId &&
              candidateSite.tokenEncoding === "json-string",
          ))
      )
        return false;

      if (
        site.role === "attempt-identity" &&
        (site.decodedValue !== value.assetAttemptId || site.tokenEncoding !== "json-string")
      )
        return false;

      if (
        site.role === "native-site-id" &&
        (!/^[0-9a-f]{64}$/.test(site.decodedValue) || site.tokenEncoding !== "json-string")
      )
        return false;

      if (
        row.producerKind !== "compiler-emission" &&
        site.nativeSiteId &&
        site.role !== "native-site-id"
      ) {
        const producerUseSite: FinalManagedNativeProducerUseSite = {
          declarationKey: site.declarationKey,
          siteId: site.nativeSiteId,
          siteIdSpan: site.siteIdSpan!,
          specifier: site.decodedValue,
          specifierSpan: site.span,
          importSpan: site.nativeImportSpan!,
          callableIdentifier: site.callableIdentifier!,
          callableSpan: site.callableSpan!,
          nativeUsePortName: site.nativeUsePortName!,
          ...(site.nativeUseSpanName ? { nativeUseSpanName: site.nativeUseSpanName } : {}),
          ...(site.nativeUsePermitName ? { nativeUsePermitName: site.nativeUsePermitName } : {}),
        };

        if (
          !site.nativeImportSpan ||
          !site.siteIdSpan ||
          !site.callableIdentifier ||
          !site.callableSpan ||
          !site.nativeUsePortName ||
          (site.nativeUseSpanName === undefined) === (site.nativeUsePermitName === undefined) ||
          !(authoredStartup ? readAuthoredStartupUseSite : readFinalManagedNativeProducerUseSite)(
            row.filename,
            row.siteSource,
            producerUseSite,
          )
        )
          return false;
      }
    }

    if (row.emissionIndex !== undefined) {
      const emission: ManagedDevelopmentOutputObservation["emissions"][number] | undefined =
        value.emissions[row.emissionIndex];

      if (
        !emission ||
        emission.filename !== row.filename ||
        emission.authoredSource !== row.source ||
        (!authoredStartup && emission.normalizedSource !== row.siteSource)
      )
        return false;

      if (
        emission.nativeUseShape &&
        !validNativeUseShape(
          emission.nativeUseShape,
          row.filename,
          row.siteSource,
          value.assetAttemptId,
          emission.compatibleFactoryCode,
        )
      )
        return false;

      if (
        emission.nativeUseShape &&
        (!emission.nativeUseShape.complete ||
          emission.nativeUseShape.unprovedReasons.length > 0 ||
          emission.nativeUseShape.nativeSites.some(
            (
              site: NonNullable<
                ManagedDevelopmentOutputObservation["emissions"][number]["nativeUseShape"]
              >["nativeSites"][number],
            ) =>
              row.sites.filter(
                (
                  sourceSite: ManagedDevelopmentOutputObservation["sourceRows"][number]["sites"][number],
                ) =>
                  sourceSite.nativeSiteId === site.siteId &&
                  (sourceSite.nativeImportSpan ?? sourceSite.span).start ===
                    site.sourceSpan.start &&
                  (sourceSite.nativeImportSpan ?? sourceSite.span).end === site.sourceSpan.end &&
                  sourceSite.decodedValue === site.specifier,
              ).length !== 1,
          ))
      )
        return false;
    }
  }

  if (
    value.sourceRows.some(
      (row) =>
        row.emissionIndex !== undefined &&
        value.sourceRows.filter((candidate) => candidate.emissionIndex === row.emissionIndex)
          .length !== 1,
    )
  )
    return false;

  if (value.definitionsImportSiteId !== managedLoaderSiteIdFromWorkerObservation(value))
    return false;

  const loader = value.runtimeClosure?.managedLoader;

  if (
    !loader ||
    value.finalImports.filter(
      (edge) =>
        edge.importerArtifactPath === loader.importerArtifactPath &&
        edge.importerUrl === loader.importerUrl &&
        edge.kind === "dynamic" &&
        edge.specifier === undefined &&
        edge.span.start === loader.span.start &&
        edge.span.end === loader.span.end,
    ).length !== 1
  )
    return false;

  for (const module of value.finalModules) {
    if (
      !value.resources.some(
        (resource) =>
          resource.artifactPath === module.artifactPath &&
          resource.url === module.moduleUrl &&
          sha256Bytes(resource.servedBytes) === module.byteDigest,
      )
    )
      return false;
  }

  for (const edge of value.finalImports) {
    const importer = value.resources.filter(
      (resource) =>
        resource.artifactPath === edge.importerArtifactPath && resource.url === edge.importerUrl,
    );

    if (
      importer.length !== 1 ||
      !validSpanBounds(edge.span, importer[0]!.servedBytes.length) ||
      !Array.isArray(edge.targetUrls) ||
      typeof edge.sourceSiteTextMatch !== "boolean" ||
      (edge.specifier !== undefined && typeof edge.specifier !== "string")
    )
      return false;
  }

  for (const asset of value.hostFrame) {
    if (
      !(asset.bytes instanceof Uint8Array) ||
      !value.resources.some(
        (resource) =>
          resource.artifactPath === asset.artifactPath &&
          resource.url === asset.url &&
          sameBytes(resource.servedBytes, asset.bytes),
      )
    )
      return false;
  }

  return true;
}

// Parser-owned objects are fresh. Compare their complete data, never two failed encodings.
function sameManagedSnapshotData(left: unknown, right: unknown): boolean {
  const encoded = checkedDataEncoding(left, false);

  return encoded !== undefined && encoded === checkedDataEncoding(right, false);
}

function validObservedSourceMap(map: ManagedWorkerSourceMapSnapshot): boolean {
  if (!(map.bytes instanceof Uint8Array) || !map.artifactPath || !map.url) return false;

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(map.bytes);

    if (!sameBytes(new TextEncoder().encode(text), map.bytes)) return false;
    const document = parseStrictJsonDocument(text);

    if (!document) return false;

    const parsed = snapshotJsonRecord(document.value);
    const fields = snapshotJsonRecord(map.fields);
    const sources = map.fields.sources;
    const contents = map.fields.sourcesContent;
    const bindings = uniqueRowsBy(map.sourceBindings, (binding) => String(binding.index));

    return Boolean(
      parsed &&
      fields &&
      sameManagedSnapshotData(parsed, fields) &&
      Array.isArray(sources) &&
      bindings &&
      bindings.size === sources.length &&
      map.sourceBindings.length === sources.length &&
      map.sourceBindings.every(
        (binding) =>
          Number.isSafeInteger(binding.index) &&
          binding.index >= 0 &&
          binding.index < sources.length &&
          typeof sources[binding.index] === "string" &&
          binding.sourcePath === sources[binding.index] &&
          Boolean(binding.sourceOriginKey) &&
          Boolean(binding.producerKind) &&
          Boolean(binding.filename) &&
          (Array.isArray(contents)
            ? contents.length === sources.length && binding.sourceText === contents[binding.index]
            : binding.sourceText === undefined) &&
          (binding.sourceKind === "authored-source" ||
            binding.sourceKind === "normalized-source" ||
            binding.sourceKind === "emitted-code" ||
            binding.sourceKind === "producer-source"),
      ) &&
      validObservedSourceMapFieldReferences(
        map.fieldReferences,
        map.fields,
        map.sourceBindings,
        document,
        map.bytes.length,
      ) &&
      validByteReferenceSites(map.rawReferenceSites, map.bytes, document) &&
      validByteReferenceSites(map.servedReferenceSites, map.bytes, document) &&
      [...(map.rawReferenceSites ?? []), ...(map.servedReferenceSites ?? [])].every((site) => {
        if (
          site.syntaxKind !== "json-string" ||
          (site.jsonPath?.[0] !== "file" && site.jsonPath?.[0] !== "sources")
        )
          return true;

        return map.fieldReferences.some(
          (reference) =>
            sameJsonPath(reference.jsonPath, site.jsonPath!) &&
            reference.tokenSpan.start === site.span.start &&
            reference.tokenSpan.end === site.span.end &&
            reference.decodedValue === site.decodedValue &&
            reference.resourceOriginKey === site.resourceOriginKey,
        );
      }),
    );
  } catch {
    return false;
  }
}

function validObservedSourceMapFieldReferences(
  references: readonly ManagedWorkerSourceMapFieldReferenceSnapshot[],
  fields: Readonly<Record<string, unknown>>,
  sourceBindings: ManagedWorkerSourceMapSnapshot["sourceBindings"],
  document: StrictJsonDocument,
  byteLength: number,
): boolean {
  if (!Array.isArray(references)) return false;
  const keys = new Set<string>();
  const spans: { readonly start: number; readonly end: number }[] = [];

  for (const reference of references) {
    if (
      !reference ||
      !Array.isArray(reference.jsonPath) ||
      typeof reference.decodedValue !== "string" ||
      !reference.resourceOriginKey ||
      !validSpanBounds(reference.tokenSpan, byteLength)
    )
      return false;

    const token = document.strings.filter(
      (candidate) =>
        sameJsonPath(candidate.path, reference.jsonPath) &&
        candidate.start === reference.tokenSpan.start &&
        candidate.end === reference.tokenSpan.end &&
        candidate.value === reference.decodedValue,
    );

    if (token.length !== 1) return false;

    if (reference.fieldKind === "file") {
      if (
        !sameJsonPath(reference.jsonPath, ["file"]) ||
        reference.index !== undefined ||
        fields.file !== reference.decodedValue
      )
        return false;
    } else if (reference.fieldKind === "source") {
      const index = reference.index;
      const binding = sourceBindings.find((candidate) => candidate.index === index);

      if (
        !Number.isSafeInteger(index) ||
        index === undefined ||
        !sameJsonPath(reference.jsonPath, ["sources", index]) ||
        !Array.isArray(fields.sources) ||
        fields.sources[index] !== reference.decodedValue ||
        !binding ||
        binding.sourceOriginKey !== reference.resourceOriginKey ||
        binding.sourcePath !== reference.decodedValue
      )
        return false;
    } else {
      return false;
    }

    const key = `${reference.fieldKind}\n${reference.index ?? ""}\n${reference.resourceOriginKey}`;

    if (
      keys.has(key) ||
      spans.some(
        (span) => reference.tokenSpan.start < span.end && span.start < reference.tokenSpan.end,
      )
    )
      return false;

    keys.add(key);
    spans.push(reference.tokenSpan);
  }

  return true;
}

function managedLoaderSiteIdFromWorkerObservation(
  observation: ManagedDevelopmentOutputObservation,
): string | undefined {
  const loader = observation.runtimeClosure?.managedLoader;

  if (
    !loader?.source?.filename ||
    !loader.source.sourceDigest ||
    !validSpanBounds(loader.source.span, Number.MAX_SAFE_INTEGER)
  )
    return undefined;

  const startup = observation.sourceRows.find(
    (row) => row.producerKind === "startup" && row.emissionIndex !== undefined,
  );
  const emission =
    startup?.emissionIndex === undefined ? undefined : observation.emissions[startup.emissionIndex];
  const physical = emission
    ? physicalLoaderRow(observation.runtimeClosure, observation.sourceRows, {
        filename: emission.filename,
        source: emission.emittedCode,
      })
    : undefined;

  if (startup && !physical) return undefined;

  const sourceRows = physical
    ? [physical]
    : observation.sourceRows.filter(
        (row) =>
          row.producerKind === "compiler-emission" &&
          normalizeFilename(row.filename) === normalizeFilename(loader.source.filename) &&
          sha256Bytes(new TextEncoder().encode(row.source)) === loader.source.sourceDigest,
      );

  if (sourceRows.length !== 1) return undefined;
  const sites = readFinalManagedImportExpressionSites(
    sourceRows[0]!.filename,
    sourceRows[0]!.source,
  );

  if (!sites) return undefined;
  const matched = sites.filter(
    (site) =>
      site.byteSpan.start === loader.source.span.start &&
      site.byteSpan.end === loader.source.span.end,
  );

  if (matched.length !== 1) return undefined;
  return managedNativeUseSiteIdForSourceSite(
    loader.source.filename,
    matched[0]!.span,
    matched[0]!.operandText,
    observation.assetAttemptId,
  );
}

function validByteReferenceSites(
  sites: readonly ManagedWorkerResourceReferenceSite[] | undefined,
  bytes: Uint8Array,
  jsonDocument?: StrictJsonDocument,
): boolean {
  const snapshot = snapshotResourceReferenceSitesForBytes(sites ?? [], bytes);

  if (!snapshot) return false;

  if (!jsonDocument && snapshot.some((site) => site.syntaxKind === "json-string")) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);

      jsonDocument = parseStrictJsonDocument(text);
    } catch {
      return false;
    }
  }

  return snapshot.every((site) => {
    if (site.syntaxKind === "json-string") {
      const jsonPath = site.jsonPath;

      if (!jsonPath || !jsonDocument) return false;
      return (
        jsonDocument.strings.filter(
          (token) =>
            sameJsonPath(token.path, jsonPath) &&
            token.start === site.span.start &&
            token.end === site.span.end &&
            token.value === site.decodedValue,
        ).length === 1
      );
    }

    return true;
  });
}

function validNativeUseShape(
  shape: NonNullable<ManagedDevelopmentOutputObservation["emissions"][number]["nativeUseShape"]>,
  filename: string,
  source: string,
  assetAttemptId: string,
  factoryCode: string | undefined,
): boolean {
  if (!shape.factoryBoundary || factoryCode === undefined) return false;
  const factoryScope = readFinalManagedNativeUseFactoryScope(
    filename,
    factoryCode,
    shape.factoryBoundary.factoryName,
    shape.factoryBoundary.portName,
    shape.factoryBoundary.spanName,
  );

  if (
    !factoryScope ||
    factoryScope.functionSpan.start !== shape.factoryBoundary.functionSpan.start ||
    factoryScope.functionSpan.end !== shape.factoryBoundary.functionSpan.end ||
    factoryScope.enterCallSpan.start !== shape.factoryBoundary.enterCallSpan.start ||
    factoryScope.enterCallSpan.end !== shape.factoryBoundary.enterCallSpan.end ||
    factoryScope.leaveCallSpan.start !== shape.factoryBoundary.leaveCallSpan.start ||
    factoryScope.leaveCallSpan.end !== shape.factoryBoundary.leaveCallSpan.end
  )
    return false;

  const ids = new Set<string>();
  const reservations = readFinalManagedNativeUseReservations(filename, factoryCode);

  if (!reservations || reservations.length !== shape.nativeSites.length) return false;
  const reservationsById = uniqueRowsBy(reservations, (reservation) => reservation.siteId);

  if (!reservationsById || reservationsById.size !== shape.nativeSites.length) return false;

  for (const site of shape.nativeSites) {
    const reservation = reservationsById.get(site.siteId);

    if (
      !/^[0-9a-f]{64}$/.test(site.siteId) ||
      ids.has(site.siteId) ||
      !reservation ||
      reservation.specifier !== site.specifier ||
      site.assetAttemptId !== assetAttemptId ||
      !validUtf16Span(source, site.sourceSpan) ||
      managedNativeUseSiteIdForSourceSite(
        filename,
        site.sourceSpan,
        site.specifier,
        assetAttemptId,
      ) !== site.siteId ||
      !shape.callables[site.callableIndex]?.nativeSiteIds.includes(site.siteId)
    )
      return false;

    ids.add(site.siteId);
  }

  if (
    !shape.callables.every((callable) => callable.nativeSiteIds.every((siteId) => ids.has(siteId)))
  )
    return false;

  if (!Array.isArray(shape.qualifiedCalls)) return false;
  const edgeKeys = new Set<string>();
  const expectedEdges: FinalManagedQualifiedNativeUseCallInput[] = [];

  for (const edge of shape.qualifiedCalls) {
    const key = `${edge.callSpan.start}:${edge.callSpan.end}:${edge.callerSpan.start}:${edge.callerSpan.end}:${edge.calleeSpan.start}:${edge.calleeSpan.end}`;
    const caller = shape.callables.find(
      (callable) =>
        callable.sourceSpan.start === edge.callerSpan.start &&
        callable.sourceSpan.end === edge.callerSpan.end &&
        callable.name === edge.callerName,
    );
    const callee = shape.callables.find(
      (callable) =>
        callable.sourceSpan.start === edge.calleeSpan.start &&
        callable.sourceSpan.end === edge.calleeSpan.end &&
        callable.name === edge.calleeName,
    );

    if (
      edgeKeys.has(key) ||
      !/^[0-9a-f]{64}$/.test(edge.edgeId) ||
      !edge.portName ||
      !edge.parentSpanName ||
      !caller ||
      !callee ||
      edge.emittedCoordinateUnit !== "utf8-byte" ||
      !validUtf16Span(source, edge.callSpan) ||
      !validUtf16Span(source, edge.callerSpan) ||
      !validUtf16Span(source, edge.calleeSpan) ||
      managedNativeUseSiteIdForSourceSite(
        filename,
        edge.callSpan,
        `qualified-child:${edge.calleeName}:${edge.calleeSpan.start}:${edge.calleeSpan.end}`,
        assetAttemptId,
      ) !== edge.edgeId ||
      !validSpanBounds(edge.wrapperSpan, new TextEncoder().encode(factoryCode).length) ||
      !validSpanBounds(edge.markerSpan, new TextEncoder().encode(factoryCode).length) ||
      !validSpanBounds(edge.invocationSpan, new TextEncoder().encode(factoryCode).length) ||
      !validSpanBounds(edge.callerFunctionSpan, new TextEncoder().encode(factoryCode).length) ||
      !validSpanBounds(edge.calleeFunctionSpan, new TextEncoder().encode(factoryCode).length)
    )
      return false;

    edgeKeys.add(key);
    expectedEdges.push(
      Object.freeze({
        edgeId: edge.edgeId,
        portName: edge.portName,
        parentSpanName: edge.parentSpanName,
        callerName: edge.callerName,
        calleeName: edge.calleeName,
      }),
    );
  }

  const parsedEdges = readFinalManagedQualifiedNativeUseCalls(filename, factoryCode, expectedEdges);
  const edgesValid =
    parsedEdges !== undefined &&
    parsedEdges.length === shape.qualifiedCalls.length &&
    parsedEdges.every((parsed, index) => {
      const expected = shape.qualifiedCalls[index]!;

      return (
        parsed.edgeId === expected.edgeId &&
        sameManagedSnapshotData(parsed.wrapperSpan, expected.wrapperSpan) &&
        sameManagedSnapshotData(parsed.markerSpan, expected.markerSpan) &&
        sameManagedSnapshotData(parsed.invocationSpan, expected.invocationSpan) &&
        sameManagedSnapshotData(parsed.callerFunctionSpan, expected.callerFunctionSpan) &&
        sameManagedSnapshotData(parsed.calleeFunctionSpan, expected.calleeFunctionSpan)
      );
    });

  if (
    !edgesValid ||
    !Array.isArray(shape.functionCreations) ||
    !Array.isArray(shape.functionCreationManifests)
  )
    return false;

  const emittedBytesLength = new TextEncoder().encode(factoryCode).length;
  const creationIds = new Set<string>();

  for (const creation of shape.functionCreations) {
    if (
      !creation ||
      !/^[0-9a-f]{64}$/u.test(creation.siteId) ||
      creationIds.has(creation.siteId) ||
      !creation.componentPreservation ||
      !["component-inline", "compatible-helper", "rebind-reader", "rebind-result"].includes(
        creation.role,
      ) ||
      !["direct-expression", "post-binding", "post-declaration", "property-value"].includes(
        creation.placement,
      ) ||
      !["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(
        creation.functionKind,
      ) ||
      !["direct-expression", "property-value", "binding"].includes(creation.callableKind) ||
      !["owner-binding", "owner-local", "environment-read"].includes(creation.ownerKind) ||
      (creation.callableKind === "property-value") !== (creation.functionName !== undefined) ||
      !validUtf16Span(source, creation.sourceSpan) ||
      managedFunctionCreationSiteIdForSourceSite(
        filename,
        creation.sourceSpan,
        creation.role,
        creation.discriminator,
        assetAttemptId,
      ) !== creation.siteId ||
      creation.emittedCoordinateUnit !== "utf8-byte" ||
      !validSpanBounds(creation.emittedOperationSpan, emittedBytesLength) ||
      !validSpanBounds(creation.emittedSiteIdTokenSpan, emittedBytesLength) ||
      !validSpanBounds(creation.emittedFunctionSpan, emittedBytesLength) ||
      creation.emittedSiteIdTokenSpan.start < creation.emittedOperationSpan.start ||
      creation.emittedSiteIdTokenSpan.end > creation.emittedOperationSpan.end
    )
      return false;

    creationIds.add(creation.siteId);
  }

  const creationIdsByPreservation = new Map<string, string[]>();

  for (const creation of shape.functionCreations) {
    const ids = creationIdsByPreservation.get(creation.componentPreservation) ?? [];

    ids.push(creation.siteId);
    creationIdsByPreservation.set(creation.componentPreservation, ids);
  }

  const manifestPreservations = new Set<string>();

  for (const manifest of shape.functionCreationManifests) {
    if (
      !manifest ||
      !manifest.componentPreservation ||
      manifestPreservations.has(manifest.componentPreservation) ||
      !validUtf16Span(source, manifest.sourceSpan) ||
      !Array.isArray(manifest.siteIds) ||
      manifest.siteIds.some(
        (siteId: unknown) => typeof siteId !== "string" || !creationIds.has(siteId),
      ) ||
      !Array.isArray(manifest.emittedSiteIdTokenSpans) ||
      manifest.emittedSiteIdTokenSpans.length !== manifest.siteIds.length ||
      manifest.emittedSiteIdTokenSpans.some(
        (span: unknown) => !validSpanBounds(span, emittedBytesLength),
      ) ||
      !manifest.rebindName ||
      manifest.emittedCoordinateUnit !== "utf8-byte" ||
      !validSpanBounds(manifest.compatibleOptionsSpan, emittedBytesLength) ||
      !validSpanBounds(manifest.manifestPropertySpan, emittedBytesLength) ||
      !validSpanBounds(manifest.siteIdsSpan, emittedBytesLength)
    )
      return false;

    const expectedIds = creationIdsByPreservation.get(manifest.componentPreservation) ?? [];

    if (
      expectedIds.length !== manifest.siteIds.length ||
      expectedIds.some((siteId, index) => siteId !== manifest.siteIds[index])
    )
      return false;

    manifestPreservations.add(manifest.componentPreservation);
  }

  if (
    [...creationIdsByPreservation.keys()].some(
      (preservation) => !manifestPreservations.has(preservation),
    )
  )
    return false;

  const parsedCreations = readFinalManagedFunctionCreations(
    filename,
    factoryCode,
    shape.factoryBoundary.factoryName,
    shape.factoryBoundary.portName,
    shape.functionCreations,
    shape.functionCreationManifests,
  );

  if (
    !parsedCreations ||
    parsedCreations.creations.length !== shape.functionCreations.length ||
    parsedCreations.manifests.length !== shape.functionCreationManifests.length
  )
    return false;

  const parsedCreationsById = uniqueRowsBy(
    parsedCreations.creations,
    (creation) => creation.siteId,
  );
  const parsedManifestsByPreservation = uniqueRowsBy(
    parsedCreations.manifests,
    (manifest) => manifest.componentPreservation,
  );

  return (
    parsedCreationsById !== undefined &&
    parsedManifestsByPreservation !== undefined &&
    shape.functionCreations.every((creation) => {
      const parsed = parsedCreationsById.get(creation.siteId);

      return (
        parsed !== undefined &&
        parsed.componentPreservation === creation.componentPreservation &&
        sameManagedSnapshotData(parsed.operationSpan, creation.emittedOperationSpan) &&
        sameManagedSnapshotData(parsed.siteIdTokenSpan, creation.emittedSiteIdTokenSpan) &&
        sameManagedSnapshotData(parsed.functionSpan, creation.emittedFunctionSpan)
      );
    }) &&
    shape.functionCreationManifests.every((manifest) => {
      const parsed = parsedManifestsByPreservation.get(manifest.componentPreservation);

      return (
        parsed !== undefined &&
        parsed.rebindName === manifest.rebindName &&
        sameManagedSnapshotData(parsed.siteIds, manifest.siteIds) &&
        sameManagedSnapshotData(parsed.siteIdTokenSpans, manifest.emittedSiteIdTokenSpans) &&
        sameManagedSnapshotData(parsed.compatibleOptionsSpan, manifest.compatibleOptionsSpan) &&
        sameManagedSnapshotData(parsed.manifestPropertySpan, manifest.manifestPropertySpan) &&
        sameManagedSnapshotData(parsed.siteIdsSpan, manifest.siteIdsSpan)
      );
    })
  );
}

function compareManagedWorkerObservations(
  previous: ManagedDevelopmentOutputObservation,
  candidate: ManagedDevelopmentOutputObservation,
): {
  readonly reasons: readonly string[];
  readonly resourcePairs: CompleteDevelopmentCorrespondence["resources"];
  readonly sourcePairs: CompleteDevelopmentCorrespondence["producerSources"];
  readonly referencePairs: CompleteDevelopmentCorrespondence["referencePairs"];
} {
  const reasons: string[] = [];
  const previousResources = uniqueRowsBy(previous.resources, (row) => row.resourceOriginKey);
  const candidateResources = uniqueRowsBy(candidate.resources, (row) => row.resourceOriginKey);

  if (
    !previousResources ||
    !candidateResources ||
    previousResources.size !== candidateResources.size
  ) {
    return {
      reasons: ["Worker resource correspondence is missing, duplicate, or incomplete."],
      resourcePairs: [],
      sourcePairs: [],
      referencePairs: [],
    };
  }

  const resourcePairs: CompleteDevelopmentCorrespondence["resources"][number][] = [];

  for (const [resourceOriginKey, oldRow] of previousResources) {
    const newRow = candidateResources.get(resourceOriginKey);

    if (!newRow) {
      reasons.push(`Worker resource ${resourceOriginKey} is absent from the candidate.`);
      continue;
    }

    if (oldRow.producerKind !== newRow.producerKind || oldRow.mediaType !== newRow.mediaType)
      reasons.push(`Worker resource ${resourceOriginKey} changed producer or media type.`);

    if (
      !compareBytesOutsideReferenceSites(
        oldRow.rawBytes,
        newRow.rawBytes,
        oldRow.rawReferenceSites,
        newRow.rawReferenceSites,
      )
    )
      reasons.push(
        `Worker raw resource bytes changed outside paired reference spans for ${resourceOriginKey}.`,
      );

    if (
      !compareBytesOutsideReferenceSites(
        oldRow.servedBytes,
        newRow.servedBytes,
        oldRow.servedReferenceSites,
        newRow.servedReferenceSites,
      )
    )
      reasons.push(
        `Worker served resource bytes changed outside paired reference spans for ${resourceOriginKey}.`,
      );

    if (
      !compareSourceMaps(
        oldRow.rawMap,
        newRow.rawMap,
        oldRow,
        newRow,
        previous,
        candidate,
        "raw",
      ) ||
      !compareSourceMaps(
        oldRow.servedMap,
        newRow.servedMap,
        oldRow,
        newRow,
        previous,
        candidate,
        "served",
      )
    )
      reasons.push(
        `Worker raw or served source map changed outside its paired reference spans for ${resourceOriginKey}.`,
      );

    if (
      checkedDataEncoding(oldRow.metadata ?? {}, true) !==
      checkedDataEncoding(newRow.metadata ?? {}, true)
    )
      reasons.push(`Worker resource metadata changed for ${resourceOriginKey}.`);

    if (
      !attemptRelationMatches(
        oldRow.assetAttemptId,
        newRow.assetAttemptId,
        previous.assetAttemptId,
        candidate.assetAttemptId,
      )
    )
      reasons.push(`Worker resource attempt association changed for ${resourceOriginKey}.`);

    resourcePairs.push(
      Object.freeze({
        resourceOriginKey,
        previousIndex: previous.resources.indexOf(oldRow),
        candidateIndex: candidate.resources.indexOf(newRow),
      }),
    );
  }

  const previousSources = uniqueRowsBy(
    previous.sourceRows,
    (row) => `${row.producerKind}\n${row.filename}`,
  );
  const candidateSources = uniqueRowsBy(
    candidate.sourceRows,
    (row) => `${row.producerKind}\n${row.filename}`,
  );
  const sourcePairs: CompleteDevelopmentCorrespondence["producerSources"][number][] = [];
  const referencePairs: CompleteDevelopmentCorrespondence["referencePairs"][number][] = [];

  if (!previousSources || !candidateSources || previousSources.size !== candidateSources.size)
    reasons.push("Worker producer-source correspondence is missing or ambiguous.");
  else {
    for (const [key, oldRow] of previousSources) {
      const newRow = candidateSources.get(key);

      if (!newRow) {
        reasons.push(`Worker producer source ${oldRow.filename} is absent from the candidate.`);
        continue;
      }

      const oldGeneratedPeer =
        oldRow.producerKind === "compiler-emission"
          ? previous.sourceRows.filter(
              (candidateRow) =>
                candidateRow.producerKind !== "compiler-emission" &&
                candidateRow.filename === oldRow.filename &&
                candidateRow.source === oldRow.source,
            )
          : [];
      const newGeneratedPeer =
        newRow.producerKind === "compiler-emission"
          ? candidate.sourceRows.filter(
              (candidateRow) =>
                candidateRow.producerKind !== "compiler-emission" &&
                candidateRow.filename === newRow.filename &&
                candidateRow.source === newRow.source,
            )
          : [];
      const sourceIsGenerated =
        oldGeneratedPeer.length === 1 &&
        newGeneratedPeer.length === 1 &&
        oldGeneratedPeer[0]!.producerKind === newGeneratedPeer[0]!.producerKind;

      if (oldRow.producerKind === "compiler-emission" && !sourceIsGenerated) {
        if (oldRow.source !== newRow.source)
          reasons.push(`Authored Compiler input changed for ${oldRow.filename}.`);
      } else if (
        !compareTextOutsideReferenceSites(oldRow.source, newRow.source, oldRow.sites, newRow.sites)
      ) {
        reasons.push(
          `Original producer source changed outside its original reference spans for ${oldRow.filename}.`,
        );
      }

      if (
        checkedDataEncoding(oldRow.metadata ?? {}, true) !==
        checkedDataEncoding(newRow.metadata ?? {}, true)
      )
        reasons.push(`Original producer metadata changed for ${oldRow.filename}.`);

      const pairedSites = pairManagedReferenceSites(oldRow.sites, newRow.sites);

      if (!pairedSites) {
        reasons.push(`Producer reference sites are missing or ambiguous in ${oldRow.filename}.`);
        continue;
      }

      for (const site of pairedSites) referencePairs.push(site.key);

      if (
        !compareTextOutsideReferenceSites(
          oldRow.siteSource,
          newRow.siteSource,
          oldRow.sites,
          newRow.sites,
        )
      )
        reasons.push(`Producer source changed outside paired references in ${oldRow.filename}.`);

      if (
        pairedSites.some((site) => {
          if (
            (site.old.nativeImportSpan === undefined) !==
            (site.candidate.nativeImportSpan === undefined)
          )
            return true;

          if (!site.old.nativeImportSpan || !site.candidate.nativeImportSpan) return false;
          return (
            mapUtf16OffsetAcrossReferenceSites(
              site.old.nativeImportSpan.start,
              oldRow.siteSource,
              newRow.siteSource,
              oldRow.sites,
              newRow.sites,
            ) !== site.candidate.nativeImportSpan.start ||
            mapUtf16OffsetAcrossReferenceSites(
              site.old.nativeImportSpan.end,
              oldRow.siteSource,
              newRow.siteSource,
              oldRow.sites,
              newRow.sites,
            ) !== site.candidate.nativeImportSpan.end
          );
        })
      )
        reasons.push(`Native import expression spans do not correspond in ${oldRow.filename}.`);

      if ((oldRow.emissionIndex === undefined) !== (newRow.emissionIndex === undefined))
        reasons.push(`Compiler emission association changed for ${oldRow.filename}.`);

      if (oldRow.emissionIndex !== undefined && newRow.emissionIndex !== undefined) {
        const oldEmission = previous.emissions[oldRow.emissionIndex];
        const newEmission = candidate.emissions[newRow.emissionIndex];

        if (
          !oldEmission ||
          !newEmission ||
          !compareEmittedSnapshots(oldEmission, newEmission, oldRow, newRow, previous, candidate)
        )
          reasons.push(`Actual Compiler emission or map changed for ${oldRow.filename}.`);
      }

      sourcePairs.push(
        Object.freeze({
          producerKind: oldRow.producerKind,
          filename: oldRow.filename,
          previousIndex: previous.sourceRows.indexOf(oldRow),
          candidateIndex: candidate.sourceRows.indexOf(newRow),
        }),
      );
    }
  }

  if (!compareGeneratedProgramSource(previous, candidate))
    reasons.push("Generated main source identity changed.");

  if (
    checkedDataEncoding(previous.physicalRuntimeProgram, true) !==
    checkedDataEncoding(candidate.physicalRuntimeProgram, true)
  )
    reasons.push("Physical Runtime source identity changed.");

  if (!compareFinalImportInventory(previous, candidate, previousResources, candidateResources))
    reasons.push("Final AST import inventory changed outside complete resource correspondence.");

  if (!compareHostFrameInventory(previous, candidate, previousResources, candidateResources))
    reasons.push("Final Host-frame inventory is not completely paired.");

  if (
    !compareRuntimeClosureSnapshots(
      previous.runtimeClosure,
      candidate.runtimeClosure,
      previousResources,
      candidateResources,
      previous,
      candidate,
    )
  )
    reasons.push(
      "Physical Runtime closure changed outside complete source/resource correspondence.",
    );

  if (
    !comparePreloadedRuntimeImports(
      previous.preloadedRuntimeImports,
      candidate.preloadedRuntimeImports,
      previousResources,
      candidateResources,
    )
  )
    reasons.push("Preloaded Runtime import relation changed.");

  return {
    reasons: Object.freeze(reasons),
    resourcePairs: Object.freeze(resourcePairs),
    sourcePairs: Object.freeze(sourcePairs),
    referencePairs: Object.freeze(referencePairs),
  };
}

function compareGeneratedProgramSource(
  previous: ManagedDevelopmentOutputObservation,
  candidate: ManagedDevelopmentOutputObservation,
): boolean {
  if (previous.generatedProgram.filename !== candidate.generatedProgram.filename) return false;
  if (previous.generatedProgram.source === candidate.generatedProgram.source) return true;
  const previousRows = previous.sourceRows.filter(
    (row) =>
      row.filename === previous.generatedProgram.filename &&
      row.source === previous.generatedProgram.source,
  );
  const candidateRows = candidate.sourceRows.filter(
    (row) =>
      row.filename === candidate.generatedProgram.filename &&
      row.source === candidate.generatedProgram.source,
  );

  if (previousRows.length !== 1 || candidateRows.length !== 1) return false;
  const previousRow = previousRows[0]!;
  const candidateRow = candidateRows[0]!;

  return (
    previousRow.producerKind === candidateRow.producerKind &&
    previousRow.filename === candidateRow.filename &&
    checkedDataEncoding(previousRow.metadata ?? {}, true) ===
      checkedDataEncoding(candidateRow.metadata ?? {}, true) &&
    compareTextOutsideReferenceSites(
      previousRow.source,
      candidateRow.source,
      previousRow.sites,
      candidateRow.sites,
    ) &&
    compareTextOutsideReferenceSites(
      previousRow.siteSource,
      candidateRow.siteSource,
      previousRow.sites,
      candidateRow.sites,
    )
  );
}

function compareManagedHostingObservations(
  previous: ManagedHostingDevelopmentOutputObservation,
  candidate: ManagedHostingDevelopmentOutputObservation,
): {
  readonly reasons: readonly string[];
  readonly referencePairs: CompleteDevelopmentCorrespondence["referencePairs"];
} {
  const reasons: string[] = [];
  const referencePairs: CompleteDevelopmentCorrespondence["referencePairs"][number][] = [];

  if (
    previous.runtimeEntry.mediaType !== candidate.runtimeEntry.mediaType ||
    previous.runtimeEntry.source.filename !== candidate.runtimeEntry.source.filename ||
    previous.runtimeEntry.source.digest !== candidate.runtimeEntry.source.digest ||
    previous.wrapper.mediaType !== candidate.wrapper.mediaType ||
    previous.document.mediaType !== candidate.document.mediaType ||
    previous.document.url !== null ||
    candidate.document.url !== null
  )
    reasons.push("Original Hosting Runtime source identity or media type changed.");

  if (!hostBundleCurrent(previous) || !hostBundleCurrent(candidate))
    return {
      reasons: Object.freeze([
        ...reasons,
        "Hosting observation is detached from its actual bundle and resources.",
      ]),
      referencePairs: [],
    };

  const wrapperSites = hostingWrapperReferenceSites(previous);
  const candidateWrapperSites = hostingWrapperReferenceSites(candidate);
  const documentSites = hostingDocumentReferenceSites(previous);
  const candidateDocumentSites = hostingDocumentReferenceSites(candidate);
  const pairedWrapperSites = pairManagedReferenceSites(wrapperSites, candidateWrapperSites);
  const pairedDocumentSites = pairManagedReferenceSites(documentSites, candidateDocumentSites);

  if (!pairedWrapperSites || !pairedDocumentSites) {
    reasons.push("Hosting wrapper/document producer references are missing or ambiguous.");
  } else {
    for (const site of [...pairedWrapperSites, ...pairedDocumentSites])
      referencePairs.push(site.key);

    if (
      !compareTextOutsideReferenceSites(
        previous.wrapper.source,
        candidate.wrapper.source,
        wrapperSites,
        candidateWrapperSites,
      )
    )
      reasons.push("Hosting wrapper source changed outside its exact import references.");

    if (
      !compareTextOutsideReferenceSites(
        previous.document.source,
        candidate.document.source,
        documentSites,
        candidateDocumentSites,
      )
    )
      reasons.push(
        "Hosting document source changed outside its exact script attribute references.",
      );

    if (
      !sameUtf8Bytes(previous.wrapper.source, previous.wrapper.bytes) ||
      !sameUtf8Bytes(candidate.wrapper.source, candidate.wrapper.bytes) ||
      !sameUtf8Bytes(previous.document.source, previous.document.bytes) ||
      !sameUtf8Bytes(candidate.document.source, candidate.document.bytes)
    )
      reasons.push("Hosting source bytes do not match their exact original UTF-8 source.");
  }

  if (!sameHostingExportShape(previous.wrapper.exportSites, candidate.wrapper.exportSites))
    reasons.push("Hosting wrapper export/boot shape changed.");

  if (!sameHostingImportShape(previous.wrapper.importSites, candidate.wrapper.importSites))
    reasons.push("Hosting wrapper import bindings changed.");

  if (
    !compareHostingResources(
      previous,
      candidate,
      wrapperSites,
      candidateWrapperSites,
      documentSites,
      candidateDocumentSites,
    )
  )
    reasons.push(
      "Hosting resource bytes or origin associations changed outside exact source references.",
    );

  return { reasons: Object.freeze(reasons), referencePairs: Object.freeze(referencePairs) };
}

type ManagedComparisonReference = {
  readonly declarationKey: string;
  readonly role: string;
  readonly resourceOriginKey: string;
  readonly sourceCoordinateUnit: "byte" | "utf16";
  readonly span: { readonly start: number; readonly end: number };
  readonly decodedValue: string;
};

function managedReferenceKey(site: {
  readonly declarationKey: string;
  readonly role: string;
  readonly resourceOriginKey: string;
}): string | undefined {
  return site.declarationKey && site.role && site.resourceOriginKey
    ? `${site.declarationKey}\n${site.role}\n${site.resourceOriginKey}`
    : undefined;
}

function pairManagedReferenceSites<
  Old extends ManagedComparisonReference,
  Next extends ManagedComparisonReference,
>(
  previous: readonly Old[],
  candidate: readonly Next[],
):
  | readonly {
      readonly old: Old;
      readonly candidate: Next;
      readonly key: {
        readonly declarationKey: string;
        readonly role: string;
        readonly resourceOriginKey: string;
      };
    }[]
  | undefined {
  if (previous.length !== candidate.length) return undefined;
  const oldRows = uniqueRowsBy(previous, (site) => managedReferenceKey(site) ?? "");
  const newRows = uniqueRowsBy(candidate, (site) => managedReferenceKey(site) ?? "");

  if (!oldRows || !newRows || oldRows.size !== newRows.size) return undefined;
  const pairs: {
    old: Old;
    candidate: Next;
    key: { declarationKey: string; role: string; resourceOriginKey: string };
  }[] = [];

  for (const [key, old] of oldRows) {
    const next = newRows.get(key);

    if (!next || old.sourceCoordinateUnit !== next.sourceCoordinateUnit) return undefined;
    pairs.push(
      Object.freeze({
        old,
        candidate: next,
        key: Object.freeze({
          declarationKey: old.declarationKey,
          role: old.role,
          resourceOriginKey: old.resourceOriginKey,
        }),
      }),
    );
  }

  return Object.freeze(pairs);
}

function compareTextOutsideReferenceSites<
  Old extends ManagedComparisonReference,
  Next extends ManagedComparisonReference,
>(
  previous: string,
  candidate: string,
  previousSites: readonly Old[],
  candidateSites: readonly Next[],
): boolean {
  const pairs = pairManagedReferenceSites(previousSites, candidateSites);

  if (!pairs) return false;
  const ordered = [...pairs].sort((left, right) => left.old.span.start - right.old.span.start);
  let oldOffset = 0;
  let newOffset = 0;

  for (const pair of ordered) {
    const oldSpan = pair.old.span;
    const newSpan = pair.candidate.span;

    if (
      !validUtf16Span(previous, oldSpan) ||
      !validUtf16Span(candidate, newSpan) ||
      oldSpan.start < oldOffset ||
      newSpan.start < newOffset
    )
      return false;

    if (previous.slice(oldOffset, oldSpan.start) !== candidate.slice(newOffset, newSpan.start))
      return false;

    oldOffset = oldSpan.end;
    newOffset = newSpan.end;
  }

  return previous.slice(oldOffset) === candidate.slice(newOffset);
}

function compareBytesOutsideReferenceSites<
  Old extends ManagedComparisonReference,
  Next extends ManagedComparisonReference,
>(
  previous: Uint8Array,
  candidate: Uint8Array,
  previousSites: readonly Old[] | undefined,
  candidateSites: readonly Next[] | undefined,
): boolean {
  const oldRows = previousSites ?? [];
  const newRows = candidateSites ?? [];
  const pairs = pairManagedReferenceSites(oldRows, newRows);

  if (!pairs) return false;
  let previousText: string | undefined;
  let candidateText: string | undefined;

  if (
    pairs.some(
      ({ old, candidate: next }) =>
        old.sourceCoordinateUnit === "utf16" || next.sourceCoordinateUnit === "utf16",
    )
  ) {
    try {
      previousText = new TextDecoder("utf-8", { fatal: true }).decode(previous);
      candidateText = new TextDecoder("utf-8", { fatal: true }).decode(candidate);

      if (
        !sameBytes(new TextEncoder().encode(previousText), previous) ||
        !sameBytes(new TextEncoder().encode(candidateText), candidate)
      )
        return false;
    } catch {
      return false;
    }
  }

  const bytePairs = pairs.map((pair) => {
    const oldSpan =
      pair.old.sourceCoordinateUnit === "byte"
        ? pair.old.span
        : previousText === undefined
          ? undefined
          : utf16SpanToByteSpan(previousText, pair.old.span);
    const newSpan =
      pair.candidate.sourceCoordinateUnit === "byte"
        ? pair.candidate.span
        : candidateText === undefined
          ? undefined
          : utf16SpanToByteSpan(candidateText, pair.candidate.span);

    return oldSpan && newSpan ? { ...pair, oldSpan, newSpan } : undefined;
  });

  if (bytePairs.some((pair) => pair === undefined)) return false;
  const ordered = (
    bytePairs as {
      old: Old;
      candidate: Next;
      oldSpan: { start: number; end: number };
      newSpan: { start: number; end: number };
    }[]
  ).sort((left, right) => left.oldSpan.start - right.oldSpan.start);
  let oldOffset = 0;
  let newOffset = 0;

  for (const pair of ordered) {
    if (
      !validSpanBounds(pair.oldSpan, previous.length) ||
      !validSpanBounds(pair.newSpan, candidate.length) ||
      pair.oldSpan.start < oldOffset ||
      pair.newSpan.start < newOffset
    )
      return false;

    if (
      !sameBytes(
        previous.subarray(oldOffset, pair.oldSpan.start),
        candidate.subarray(newOffset, pair.newSpan.start),
      )
    )
      return false;

    oldOffset = pair.oldSpan.end;
    newOffset = pair.newSpan.end;
  }

  return sameBytes(previous.subarray(oldOffset), candidate.subarray(newOffset));
}

function utf16SpanToByteSpan(
  source: string,
  span: { readonly start: number; readonly end: number },
): { readonly start: number; readonly end: number } | undefined {
  if (!validUtf16Span(source, span)) return undefined;
  return Object.freeze({
    start: new TextEncoder().encode(source.slice(0, span.start)).length,
    end: new TextEncoder().encode(source.slice(0, span.end)).length,
  });
}

function compareSourceMaps(
  previous: ManagedWorkerSourceMapSnapshot | undefined,
  candidate: ManagedWorkerSourceMapSnapshot | undefined,
  previousResource: ManagedDevelopmentOutputObservation["resources"][number],
  candidateResource: ManagedDevelopmentOutputObservation["resources"][number],
  previousObservation: ManagedDevelopmentOutputObservation,
  candidateObservation: ManagedDevelopmentOutputObservation,
  byteSide: "raw" | "served",
): boolean {
  if (previous === undefined || candidate === undefined) return previous === candidate;
  const previousGeneratedBytes =
    byteSide === "raw" ? previousResource.rawBytes : previousResource.servedBytes;
  const candidateGeneratedBytes =
    byteSide === "raw" ? candidateResource.rawBytes : candidateResource.servedBytes;
  const previousGeneratedSites =
    byteSide === "raw" ? previousResource.rawReferenceSites : previousResource.servedReferenceSites;
  const candidateGeneratedSites =
    byteSide === "raw"
      ? candidateResource.rawReferenceSites
      : candidateResource.servedReferenceSites;
  const previousGeneratedSource = decodeExactUtf8(previousGeneratedBytes);
  const candidateGeneratedSource = decodeExactUtf8(candidateGeneratedBytes);

  if (!previousGeneratedSource || !candidateGeneratedSource) return false;
  return compareSourceMapSnapshots(
    previous,
    candidate,
    previousGeneratedSource,
    candidateGeneratedSource,
    previousGeneratedSites,
    candidateGeneratedSites,
    previousObservation,
    candidateObservation,
  );
}

function compareSourceMapSnapshots(
  previous: ManagedWorkerSourceMapSnapshot,
  candidate: ManagedWorkerSourceMapSnapshot,
  previousGeneratedSource: string,
  candidateGeneratedSource: string,
  previousGeneratedSites: readonly ManagedWorkerResourceReferenceSite[] | undefined,
  candidateGeneratedSites: readonly ManagedWorkerResourceReferenceSite[] | undefined,
  previousObservation: ManagedDevelopmentOutputObservation,
  candidateObservation: ManagedDevelopmentOutputObservation,
): boolean {
  if (previous.resourceOriginKey !== candidate.resourceOriginKey) return false;
  const previousDocument = sourceMapJsonDocument(previous);
  const candidateDocument = sourceMapJsonDocument(candidate);

  if (!previousDocument || !candidateDocument) return false;
  const previousMappings = previousDocument.strings.filter((token) =>
    sameJsonPath(token.path, ["mappings"]),
  );
  const candidateMappings = candidateDocument.strings.filter((token) =>
    sameJsonPath(token.path, ["mappings"]),
  );

  if (previousMappings.length !== 1 || candidateMappings.length !== 1) return false;
  const previousMappedSegments = decodeSourceMapMappings(
    previousMappings[0]!.value,
    mapSourceCount(previous.fields),
    mapNameCount(previous.fields),
  );
  const candidateMappedSegments = decodeSourceMapMappings(
    candidateMappings[0]!.value,
    mapSourceCount(candidate.fields),
    mapNameCount(candidate.fields),
  );

  if (!previousMappedSegments || !candidateMappedSegments) return false;
  const mapSitesPrevious = sourceMapComparisonSites(previous, previousMappings[0]!);
  const mapSitesCandidate = sourceMapComparisonSites(candidate, candidateMappings[0]!);

  if (
    !mapSitesPrevious ||
    !mapSitesCandidate ||
    !compareBytesOutsideReferenceSites(
      previous.bytes,
      candidate.bytes,
      mapSitesPrevious,
      mapSitesCandidate,
    )
  )
    return false;

  const pairedMapFields = pairManagedReferenceSites(mapSitesPrevious, mapSitesCandidate);

  if (
    !pairedMapFields ||
    pairedMapFields.some(
      ({ old, candidate: next }) =>
        old.decodedValue === next.decodedValue &&
        !sameBytes(
          previous.bytes.subarray(old.span.start, old.span.end),
          candidate.bytes.subarray(next.span.start, next.span.end),
        ),
    )
  )
    return false;

  if (
    !compareSourceMapBindings(previous, candidate) ||
    !compareSourceMapSourceContents(previous, candidate, previousObservation, candidateObservation)
  )
    return false;

  if (
    !compareSourceMapSegments(
      previousMappedSegments,
      candidateMappedSegments,
      previous,
      candidate,
      previousGeneratedSource,
      candidateGeneratedSource,
      previousGeneratedSites,
      candidateGeneratedSites,
      previousObservation,
      candidateObservation,
    )
  )
    return false;

  const oldMappingValue = previousMappings[0]!.value;
  const newMappingValue = candidateMappings[0]!.value;

  if (
    oldMappingValue !== newMappingValue &&
    checkedDataEncoding(previousMappedSegments, true) ===
      checkedDataEncoding(candidateMappedSegments, true)
  )
    return false;

  return true;
}

function sourceMapJsonDocument(
  map: ManagedWorkerSourceMapSnapshot,
): StrictJsonDocument | undefined {
  const source = decodeExactUtf8(map.bytes);

  if (!source) return undefined;
  const document = parseStrictJsonDocument(source);

  return document &&
    checkedDataEncoding(document.value, true) === checkedDataEncoding(map.fields, true)
    ? document
    : undefined;
}

function compareSourceMapBindings(
  previous: ManagedWorkerSourceMapSnapshot,
  candidate: ManagedWorkerSourceMapSnapshot,
): boolean {
  if (previous.sourceBindings.length !== candidate.sourceBindings.length) return false;
  return previous.sourceBindings.every((oldBinding, index) => {
    const next = candidate.sourceBindings[index];

    if (
      !next ||
      oldBinding.index !== next.index ||
      oldBinding.sourceOriginKey !== next.sourceOriginKey ||
      oldBinding.sourceKind !== next.sourceKind ||
      oldBinding.producerKind !== next.producerKind ||
      oldBinding.filename !== next.filename ||
      (oldBinding.sourceText === null) !== (next.sourceText === null) ||
      (oldBinding.sourceText === undefined) !== (next.sourceText === undefined)
    )
      return false;

    if (oldBinding.sourcePath === next.sourcePath) return true;
    const oldReference = previous.fieldReferences.filter(
      (reference) =>
        reference.fieldKind === "source" &&
        reference.index === oldBinding.index &&
        reference.resourceOriginKey === oldBinding.sourceOriginKey &&
        reference.decodedValue === oldBinding.sourcePath,
    );
    const newReference = candidate.fieldReferences.filter(
      (reference) =>
        reference.fieldKind === "source" &&
        reference.index === next.index &&
        reference.resourceOriginKey === next.sourceOriginKey &&
        reference.decodedValue === next.sourcePath,
    );

    return (
      oldReference.length === 1 &&
      newReference.length === 1 &&
      oldReference[0]!.resourceOriginKey === newReference[0]!.resourceOriginKey
    );
  });
}

function sourceMapComparisonSites(
  map: ManagedWorkerSourceMapSnapshot,
  mappings: StrictJsonStringToken,
): readonly ManagedComparisonReference[] | undefined {
  const references = [...(map.rawReferenceSites ?? []), ...(map.servedReferenceSites ?? [])].filter(
    (site) =>
      site.syntaxKind !== "json-string" ||
      (site.jsonPath?.[0] !== "file" && site.jsonPath?.[0] !== "sources"),
  );
  const unique = new Map<string, ManagedComparisonReference>();

  for (const site of references) {
    const key = managedReferenceKey(site);

    if (!key || unique.has(key)) return undefined;
    unique.set(
      key,
      Object.freeze({
        declarationKey: site.declarationKey,
        role: site.role,
        resourceOriginKey: site.resourceOriginKey,
        sourceCoordinateUnit: site.sourceCoordinateUnit,
        span: Object.freeze({ ...site.span }),
        decodedValue: site.decodedValue,
      }),
    );
  }

  for (const reference of map.fieldReferences) {
    const comparison: ManagedComparisonReference = Object.freeze({
      declarationKey: `source-map:${reference.fieldKind}:${reference.index ?? "output"}`,
      role: `source-map-${reference.fieldKind}`,
      resourceOriginKey: reference.resourceOriginKey,
      sourceCoordinateUnit: "byte",
      span: Object.freeze({ ...reference.tokenSpan }),
      decodedValue: reference.decodedValue,
    });
    const key = managedReferenceKey(comparison);

    if (!key || unique.has(key)) return undefined;
    unique.set(key, comparison);
  }

  const mappingSite: ManagedComparisonReference = Object.freeze({
    declarationKey: "source-map:mappings",
    role: "source-map-mappings",
    resourceOriginKey: map.resourceOriginKey,
    sourceCoordinateUnit: "byte",
    span: Object.freeze({ start: mappings.start, end: mappings.end }),
    decodedValue: mappings.value,
  });
  const mappingKey = managedReferenceKey(mappingSite);

  if (!mappingKey || unique.has(mappingKey)) return undefined;
  unique.set(mappingKey, mappingSite);
  return Object.freeze([...unique.values()]);
}

function mapSourceCount(fields: Readonly<Record<string, unknown>>): number {
  return Array.isArray(fields.sources) ? fields.sources.length : 0;
}

function mapNameCount(fields: Readonly<Record<string, unknown>>): number {
  return Array.isArray(fields.names) ? fields.names.length : 0;
}

type SourceContentIdentity = {
  readonly row: ManagedDevelopmentOutputObservation["sourceRows"][number];
  readonly sourceOriginKey: string;
  readonly sourceKind: ManagedWorkerSourceMapSnapshot["sourceBindings"][number]["sourceKind"];
  readonly form: "site-source" | "authored-source" | "emitted-code";
};

function compareSourceMapSourceContents(
  previous: ManagedWorkerSourceMapSnapshot,
  candidate: ManagedWorkerSourceMapSnapshot,
  previousObservation: ManagedDevelopmentOutputObservation,
  candidateObservation: ManagedDevelopmentOutputObservation,
): boolean {
  const previousContents = previous.fields.sourcesContent;
  const candidateContents = candidate.fields.sourcesContent;

  if (previousContents === undefined || candidateContents === undefined)
    return previousContents === candidateContents;

  if (
    !Array.isArray(previousContents) ||
    !Array.isArray(candidateContents) ||
    previousContents.length !== candidateContents.length
  )
    return false;

  const previousDocument = sourceMapJsonDocument(previous);
  const candidateDocument = sourceMapJsonDocument(candidate);

  if (!previousDocument || !candidateDocument) return false;

  for (let index = 0; index < previousContents.length; index += 1) {
    const oldContent = previousContents[index];
    const newContent = candidateContents[index];

    if (oldContent === null || newContent === null) {
      if (oldContent !== newContent) return false;
      continue;
    }

    if (typeof oldContent !== "string" || typeof newContent !== "string") return false;
    const oldToken = previousDocument.strings.filter((token) =>
      sameJsonPath(token.path, ["sourcesContent", index]),
    );
    const newToken = candidateDocument.strings.filter((token) =>
      sameJsonPath(token.path, ["sourcesContent", index]),
    );

    if (
      oldToken.length !== 1 ||
      newToken.length !== 1 ||
      oldToken[0]!.value !== oldContent ||
      newToken[0]!.value !== newContent
    )
      return false;

    if (oldContent === newContent) {
      if (
        !sameBytes(
          previous.bytes.subarray(oldToken[0]!.start, oldToken[0]!.end),
          candidate.bytes.subarray(newToken[0]!.start, newToken[0]!.end),
        )
      )
        return false;

      continue;
    }

    const oldIdentity = sourceContentIdentityForBinding(
      previousObservation,
      previous.sourceBindings[index]!,
      oldContent,
    );
    const newIdentity = sourceContentIdentityForBinding(
      candidateObservation,
      candidate.sourceBindings[index]!,
      newContent,
    );

    if (
      !oldIdentity ||
      !newIdentity ||
      sourceContentIdentityKey(oldIdentity) !== sourceContentIdentityKey(newIdentity)
    )
      return false;

    const oldSites = sourceContentReferenceSites(previousObservation, oldIdentity);
    const newSites = sourceContentReferenceSites(candidateObservation, newIdentity);

    if (
      !oldSites ||
      !newSites ||
      !compareTextOutsideReferenceSites(oldContent, newContent, oldSites, newSites)
    )
      return false;

    const oldTokenSpans = sourceContentTokenReferenceSpans(previous.bytes, oldToken[0]!, oldSites);
    const newTokenSpans = sourceContentTokenReferenceSpans(candidate.bytes, newToken[0]!, newSites);

    if (
      !oldTokenSpans ||
      !newTokenSpans ||
      !compareBytesOutsideReferenceSites(
        previous.bytes.subarray(oldToken[0]!.start, oldToken[0]!.end),
        candidate.bytes.subarray(newToken[0]!.start, newToken[0]!.end),
        oldTokenSpans,
        newTokenSpans,
      )
    )
      return false;
  }

  return true;
}

function sourceContentIdentityForBinding(
  observation: ManagedDevelopmentOutputObservation,
  binding: ManagedWorkerSourceMapSnapshot["sourceBindings"][number],
  source: string,
): SourceContentIdentity | undefined {
  const matchingRows = observation.sourceRows.filter(
    (row) => row.producerKind === binding.producerKind && row.filename === binding.filename,
  );

  if (matchingRows.length !== 1) return undefined;
  const row = matchingRows[0]!;

  if (binding.sourceKind === "authored-source" && row.source === source)
    return {
      row,
      sourceOriginKey: binding.sourceOriginKey,
      sourceKind: binding.sourceKind,
      form: "authored-source",
    };

  if (binding.sourceKind === "normalized-source" && row.siteSource === source)
    return {
      row,
      sourceOriginKey: binding.sourceOriginKey,
      sourceKind: binding.sourceKind,
      form: "site-source",
    };

  if (
    binding.sourceKind === "producer-source" &&
    row.producerKind !== "compiler-emission" &&
    row.source === source
  )
    return {
      row,
      sourceOriginKey: binding.sourceOriginKey,
      sourceKind: binding.sourceKind,
      form: "site-source",
    };

  if (
    binding.sourceKind === "emitted-code" &&
    row.emissionIndex !== undefined &&
    observation.emissions[row.emissionIndex]?.emittedCode === source
  )
    return {
      row,
      sourceOriginKey: binding.sourceOriginKey,
      sourceKind: binding.sourceKind,
      form: "emitted-code",
    };

  return undefined;
}

function sourceContentIdentityKey(identity: SourceContentIdentity): string {
  return `${identity.sourceOriginKey}\n${identity.sourceKind}\n${identity.row.producerKind}\n${identity.row.filename}\n${identity.form}`;
}

function sourceContentReferenceSites(
  observation: ManagedDevelopmentOutputObservation,
  identity: SourceContentIdentity,
): readonly ManagedComparisonReference[] | undefined {
  if (identity.form === "authored-source" && identity.row.producerKind === "compiler-emission")
    return Object.freeze([]);

  if (identity.form === "site-source" || identity.form === "authored-source")
    return Object.freeze(
      identity.row.sites.map((site) =>
        Object.freeze({
          declarationKey: site.declarationKey,
          role: site.role,
          resourceOriginKey: site.resourceOriginKey,
          sourceCoordinateUnit: "utf16" as const,
          span: Object.freeze({ ...site.span }),
          decodedValue: site.decodedValue,
        }),
      ),
    );

  const emission =
    identity.row.emissionIndex === undefined
      ? undefined
      : observation.emissions[identity.row.emissionIndex];

  if (!emission) return undefined;
  const result: ManagedComparisonReference[] = [];

  for (const site of identity.row.sites) {
    let span = site.span;

    if (emission.emittedMapFields) {
      const projected = projectSourceMapSpan(
        emission.emittedMapFields,
        identity.row.siteSource,
        site.span,
        emission.emittedCode,
      );

      if (!projected) return undefined;
      span = projected;
    } else if (identity.row.siteSource !== emission.emittedCode) {
      return undefined;
    }

    result.push(
      Object.freeze({
        declarationKey: site.declarationKey,
        role: site.role,
        resourceOriginKey: site.resourceOriginKey,
        sourceCoordinateUnit: "utf16" as const,
        span: Object.freeze({ ...span }),
        decodedValue: site.decodedValue,
      }),
    );
  }

  return Object.freeze(result);
}

function sourceContentTokenReferenceSpans(
  mapBytes: Uint8Array,
  token: StrictJsonStringToken,
  sites: readonly ManagedComparisonReference[],
): readonly ManagedComparisonReference[] | undefined {
  const mapText = decodeExactUtf8(mapBytes);

  if (!mapText) return undefined;
  const projections = jsonStringDecodedBoundaryBytes(mapText, token);

  if (!projections) return undefined;
  const contentSites: ManagedComparisonReference[] = [];

  for (const site of sites) {
    if (site.sourceCoordinateUnit !== "utf16" || !validUtf16Span(token.value, site.span))
      return undefined;

    const start = projections[site.span.start];
    const end = projections[site.span.end];

    if (start === undefined || end === undefined) return undefined;
    contentSites.push(
      Object.freeze({
        declarationKey: site.declarationKey,
        role: site.role,
        resourceOriginKey: site.resourceOriginKey,
        sourceCoordinateUnit: "byte" as const,
        span: Object.freeze({ start: start - token.start, end: end - token.start }),
        decodedValue: site.decodedValue,
      }),
    );
  }

  return Object.freeze(contentSites);
}

function jsonStringDecodedBoundaryBytes(
  source: string,
  token: StrictJsonStringToken,
): readonly (number | undefined)[] | undefined {
  if (source[token.textStart] !== '"' || source[token.textEnd - 1] !== '"') return undefined;
  const boundaries: (number | undefined)[] = [undefined];
  let decodedIndex = 0;
  let index = token.textStart + 1;

  boundaries[0] = utf16SpanToByteSpan(source, { start: index, end: index })?.start;

  while (index < token.textEnd - 1) {
    const start = index;
    let width = 1;
    let decodedWidth = 1;

    if (source[index] === "\\") {
      const escape = source[index + 1];

      if (escape === "u") {
        const code = Number.parseInt(source.slice(index + 2, index + 6), 16);

        if (!Number.isFinite(code)) return undefined;
        width = 6;

        if (code >= 0xd800 && code <= 0xdbff && source.slice(index + 6, index + 8) === "\\u") {
          const low = Number.parseInt(source.slice(index + 8, index + 12), 16);

          if (low >= 0xdc00 && low <= 0xdfff) {
            width = 12;
            decodedWidth = 2;
          }
        }
      } else {
        width = 2;
      }
    } else {
      const code = source.charCodeAt(index);

      if (code >= 0xd800 && code <= 0xdbff) {
        width = 2;
        decodedWidth = 2;
      }
    }

    index += width;
    decodedIndex += decodedWidth;

    if (decodedWidth === 2) {
      boundaries[decodedIndex - 1] = undefined;
      boundaries[decodedIndex] = utf16SpanToByteSpan(source, { start: index, end: index })?.start;
    } else {
      boundaries[decodedIndex] = utf16SpanToByteSpan(source, { start: index, end: index })?.start;
    }

    if (index <= start) return undefined;
  }

  if (decodedIndex !== token.value.length) return undefined;
  return Object.freeze(boundaries);
}

function compareSourceMapSegments(
  previousSegments: readonly SourceMapDecodedSegment[],
  candidateSegments: readonly SourceMapDecodedSegment[],
  previousMap: ManagedWorkerSourceMapSnapshot,
  candidateMap: ManagedWorkerSourceMapSnapshot,
  previousGeneratedSource: string,
  candidateGeneratedSource: string,
  previousGeneratedSites: readonly ManagedWorkerResourceReferenceSite[] | undefined,
  candidateGeneratedSites: readonly ManagedWorkerResourceReferenceSite[] | undefined,
  previousObservation: ManagedDevelopmentOutputObservation,
  candidateObservation: ManagedDevelopmentOutputObservation,
): boolean {
  if (previousSegments.length !== candidateSegments.length) return false;
  const oldContents = previousMap.fields.sourcesContent;
  const newContents = candidateMap.fields.sourcesContent;
  const oldSources = Array.isArray(oldContents) ? oldContents : [];
  const newSources = Array.isArray(newContents) ? newContents : [];

  if (oldSources.length !== newSources.length) return false;

  for (let index = 0; index < previousSegments.length; index += 1) {
    const old = previousSegments[index]!;
    const next = candidateSegments[index]!;
    const oldGeneratedOffset = sourcePositionToUtf16Offset(
      previousGeneratedSource,
      old.generatedLine,
      old.generatedColumn,
    );

    if (oldGeneratedOffset === undefined) return false;
    const oldGeneratedByte = utf16SpanToByteSpan(previousGeneratedSource, {
      start: oldGeneratedOffset,
      end: oldGeneratedOffset,
    })?.start;

    if (oldGeneratedByte === undefined) return false;
    const oldBytes = new TextEncoder().encode(previousGeneratedSource);
    const candidateBytes = new TextEncoder().encode(candidateGeneratedSource);
    const candidateGeneratedByte = mapByteOffsetAcrossReferenceSites(
      oldGeneratedByte,
      oldBytes,
      candidateBytes,
      previousGeneratedSites,
      candidateGeneratedSites,
    );

    if (candidateGeneratedByte === undefined) return false;
    const candidateGeneratedOffset = utf8ByteOffsetToUtf16Offset(
      candidateBytes,
      candidateGeneratedByte,
    );
    const candidateGeneratedPosition =
      candidateGeneratedOffset === undefined
        ? undefined
        : utf16OffsetToSourcePosition(candidateGeneratedSource, candidateGeneratedOffset);

    if (
      !candidateGeneratedPosition ||
      candidateGeneratedPosition.line !== next.generatedLine ||
      candidateGeneratedPosition.column !== next.generatedColumn
    )
      return false;

    const previousSourceIndex = old.sourceIndex;
    const candidateSourceIndex = next.sourceIndex;

    if (old.nameIndex !== next.nameIndex) return false;
    if (previousSourceIndex === undefined && candidateSourceIndex === undefined) continue;

    if (
      previousSourceIndex === undefined ||
      candidateSourceIndex === undefined ||
      previousSourceIndex !== candidateSourceIndex
    )
      return false;

    const sourceIndex = candidateSourceIndex;
    const oldContent = oldSources[sourceIndex];
    const newContent = newSources[sourceIndex];

    if (
      oldContent === null ||
      newContent === null ||
      typeof oldContent !== "string" ||
      typeof newContent !== "string"
    ) {
      if (
        oldContent !== newContent ||
        old.originalLine !== next.originalLine ||
        old.originalColumn !== next.originalColumn
      )
        return false;

      continue;
    }

    if (
      old.originalLine === undefined ||
      old.originalColumn === undefined ||
      next.originalLine === undefined ||
      next.originalColumn === undefined
    )
      return false;

    const oldOriginalOffset = sourcePositionToUtf16Offset(
      oldContent,
      old.originalLine,
      old.originalColumn,
    );
    const newOriginalOffset = sourcePositionToUtf16Offset(
      newContent,
      next.originalLine,
      next.originalColumn,
    );

    if (oldOriginalOffset === undefined || newOriginalOffset === undefined) return false;
    const oldIdentity = sourceContentIdentityForBinding(
      previousObservation,
      previousMap.sourceBindings[sourceIndex]!,
      oldContent,
    );
    const newIdentity = sourceContentIdentityForBinding(
      candidateObservation,
      candidateMap.sourceBindings[sourceIndex]!,
      newContent,
    );

    if (oldContent === newContent) {
      if (oldOriginalOffset !== newOriginalOffset) return false;
    } else {
      if (
        !oldIdentity ||
        !newIdentity ||
        sourceContentIdentityKey(oldIdentity) !== sourceContentIdentityKey(newIdentity)
      )
        return false;

      const oldSites = sourceContentReferenceSites(previousObservation, oldIdentity);
      const newSites = sourceContentReferenceSites(candidateObservation, newIdentity);

      if (!oldSites || !newSites) return false;
      const projected = mapUtf16OffsetAcrossReferenceSites(
        oldOriginalOffset,
        oldContent,
        newContent,
        oldSites,
        newSites,
      );

      if (projected === undefined || projected !== newOriginalOffset) return false;
    }
  }

  return true;
}

function decodeExactUtf8(bytes: Uint8Array): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);

    return sameBytes(new TextEncoder().encode(text), bytes) ? text : undefined;
  } catch {
    return undefined;
  }
}

function utf8ByteOffsetToUtf16Offset(bytes: Uint8Array, byteOffset: number): number | undefined {
  if (!Number.isSafeInteger(byteOffset) || byteOffset < 0 || byteOffset > bytes.length)
    return undefined;

  try {
    const prefix = bytes.subarray(0, byteOffset);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(prefix);

    return sameBytes(new TextEncoder().encode(text), prefix) ? text.length : undefined;
  } catch {
    return undefined;
  }
}

function uniqueRowsBy<T>(
  rows: readonly T[],
  keyOf: (row: T) => string,
): Map<string, T> | undefined {
  const result = new Map<string, T>();

  for (const row of rows) {
    const key = keyOf(row);

    if (!key || result.has(key)) return undefined;
    result.set(key, row);
  }

  return result;
}

function attemptRelationMatches(
  previous: string | undefined,
  candidate: string | undefined,
  previousAttempt: string,
  candidateAttempt: string,
): boolean {
  if (previous === undefined || candidate === undefined) return previous === candidate;
  return (previous === previousAttempt && candidate === candidateAttempt) || previous === candidate;
}

function sameUtf8Bytes(source: string, bytes: Uint8Array): boolean {
  return sameBytes(new TextEncoder().encode(source), bytes);
}

function sha256Bytes(bytes: Uint8Array): string {
  return `sha256-${createHash("sha256").update(bytes).digest("hex")}`;
}

function managedOutputComparisonUnproved(message: string): ManagedDevelopmentOutputComparison {
  const diagnostic: CapabilityDiagnostic = Object.freeze({
    code: "HES-CAPABILITY-RESOLVE",
    severity: "error",
    message,
    filename: "<managed-development-output>",
    span: Object.freeze({ start: 0, end: 0 }),
  });

  return Object.freeze({ kind: "unproved" as const, diagnostics: Object.freeze([diagnostic]) });
}

function hostBundleCurrent(value: ManagedHostingDevelopmentOutputObservation): boolean {
  if (
    !value.hostArtifactsBundle ||
    value.hostArtifactsBundle.host !== value.host ||
    value.hostArtifactsBundle.artifacts !== value.artifacts ||
    !Array.isArray(value.resources) ||
    value.resources.length !== 2
  )
    return false;

  const rows = new Map(value.resources.map((row) => [row.resourceOriginKey, row]));

  if (rows.size !== value.resources.length) return false;

  for (const row of value.resources) {
    if (
      !row.resourceOriginKey ||
      !row.artifact ||
      !(row.bytes instanceof Uint8Array) ||
      row.assetAttemptId !== value.assetAttemptId ||
      (row.producerKind !== "hosting-document" && row.producerKind !== "hosting-wrapper")
    )
      return false;
  }

  const wrapper = value.resources.find((row) => row.producerKind === "hosting-wrapper");
  const document = value.resources.find((row) => row.producerKind === "hosting-document");

  if (
    !wrapper ||
    !document ||
    wrapper.artifactPath !== value.wrapper.managedURL ||
    wrapper.url !== value.wrapper.url ||
    wrapper.mediaType !== value.wrapper.mediaType ||
    !sameBytes(wrapper.bytes, value.wrapper.bytes) ||
    document.artifactPath !== null ||
    document.url !== null ||
    document.mediaType !== value.document.mediaType ||
    !sameBytes(document.bytes, value.document.bytes)
  )
    return false;

  for (const site of [
    ...hostingWrapperReferenceSites(value),
    ...hostingDocumentReferenceSites(value),
  ]) {
    const target = site.target;

    if (target.producerKind === "hosting-wrapper") {
      const resource = rows.get(site.resourceOriginKey);

      if (
        !resource ||
        resource.artifact !== target.artifact ||
        resource.artifactPath !== target.artifactPath ||
        resource.url !== target.url ||
        resource.mediaType !== target.mediaType ||
        resource.assetAttemptId !== target.assetAttemptId
      )
        return false;
    } else if (
      target.producerKind !== "captured-startup" ||
      target.assetAttemptId !== value.assetAttemptId ||
      target.artifactPath !== value.startupAsset ||
      target.mediaType.length === 0
    ) {
      return false;
    }
  }

  return true;
}

function validHostingObservation(value: ManagedHostingDevelopmentOutputObservation): boolean {
  if (
    !value ||
    value.kind !== "managed-hosting-development-output" ||
    value.version !== 1 ||
    !validManagedAttemptId(value.assetAttemptId) ||
    !value.startupAsset ||
    !value.runtimeEntry?.artifactPath ||
    !value.runtimeEntry.mediaType ||
    !/^(?:sha256-)?[0-9a-f]{64}$/.test(value.runtimeEntry.sha256) ||
    !value.runtimeEntry.source?.filename ||
    !value.runtimeEntry.source.digest ||
    value.wrapper?.sourceCoordinateUnit !== "utf16" ||
    value.document?.sourceCoordinateUnit !== "utf16" ||
    value.document.url !== null ||
    !Array.isArray(value.wrapper.importSites) ||
    !Array.isArray(value.wrapper.exportSites) ||
    !Array.isArray(value.document.scriptAttributeSites) ||
    !(value.wrapper.bytes instanceof Uint8Array) ||
    !(value.document.bytes instanceof Uint8Array)
  )
    return false;

  return (
    hostBundleCurrent(value) &&
    sameUtf8Bytes(value.wrapper.source, value.wrapper.bytes) &&
    sameUtf8Bytes(value.document.source, value.document.bytes) &&
    hostingWrapperReferenceSites(value).every((site) =>
      validUtf16Span(value.wrapper.source, site.span),
    ) &&
    hostingDocumentReferenceSites(value).every((site) =>
      validUtf16Span(value.document.source, site.span),
    ) &&
    validHostingWrapperImportSites(value) &&
    value.document.scriptAttributeSites.every(
      (site) =>
        site.value === site.reference.decodedValue &&
        site.reference.start === site.valueStart &&
        site.reference.end === site.valueEnd &&
        value.document.source.slice(site.valueStart, site.valueEnd) === site.escapedValue &&
        site.escapedValue === escapeManagedHtmlAttribute(site.value) &&
        site.value === value.wrapper.url &&
        site.reference.target.producerKind === "hosting-wrapper" &&
        site.reference.target.artifact ===
          value.resources.find((resource) => resource.resourceOriginKey === "hosting-wrapper")
            ?.artifact &&
        site.reference.target.artifactPath === value.wrapper.managedURL &&
        site.reference.target.url === value.wrapper.url &&
        site.reference.target.assetAttemptId === value.assetAttemptId,
    )
  );
}

function escapeManagedHtmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function validHostingWrapperImportSites(
  value: ManagedHostingDevelopmentOutputObservation,
): boolean {
  try {
    const actual = readFinalManagedJavaScriptReferenceLiterals(
      value.wrapper.url,
      value.wrapper.source,
    );

    if (!actual) return false;
    const importSites = value.wrapper.importSites;

    if (
      importSites.length !== 2 ||
      new Set(importSites.map((site) => site.binding)).size !== 2 ||
      !importSites.some((site) => site.binding === "start") ||
      !importSites.some((site) => site.binding === "Runtime")
    )
      return false;

    return importSites.every((site) => {
      const reference = site.moduleSpecifier;
      const tokenSpan = utf16SpanToByteSpan(value.wrapper.source, {
        start: reference.start,
        end: reference.end,
      });
      const bindingSpan = utf16SpanToByteSpan(value.wrapper.source, site);

      if (
        !tokenSpan ||
        !bindingSpan ||
        reference.declarationKey !== "hosting-wrapper:startup-module-import" ||
        reference.role !== "module-specifier" ||
        reference.resourceOriginKey !== "captured-startup" ||
        reference.target.producerKind !== "captured-startup" ||
        typeof reference.target.artifact !== "object" ||
        reference.target.artifact === null ||
        reference.target.artifactPath !== value.startupAsset ||
        reference.target.assetAttemptId !== value.assetAttemptId ||
        !reference.target.url ||
        new URL(reference.decodedValue, value.wrapper.url).href !== reference.target.url
      )
        return false;

      const matches = actual.filter(
        (literal) =>
          literal.kind === "import-specifier" &&
          literal.decodedValue === reference.decodedValue &&
          literal.tokenSpan.start === tokenSpan.start &&
          literal.tokenSpan.end === tokenSpan.end &&
          literal.bindingName === site.binding &&
          literal.bindingSpan?.start === bindingSpan.start &&
          literal.bindingSpan.end === bindingSpan.end &&
          literal.importSpan !== undefined,
      );

      return matches.length === 1;
    });
  } catch {
    return false;
  }
}

function hostingWrapperReferenceSites(
  value: ManagedHostingDevelopmentOutputObservation,
): ManagedHostingReferenceSite[] {
  const unique = new Map<string, ManagedHostingReferenceSite>();

  for (const site of value.wrapper.importSites) {
    const reference = site.moduleSpecifier;
    const comparisonSite: ManagedHostingReferenceSite = Object.freeze({
      ...reference,
      role: `${reference.role}:${site.binding}`,
      span: Object.freeze({ start: reference.start, end: reference.end }),
    });
    const key = managedReferenceKey(comparisonSite);

    if (key) unique.set(key, comparisonSite);
  }

  return [...unique.values()];
}

function hostingDocumentReferenceSites(
  value: ManagedHostingDevelopmentOutputObservation,
): ManagedHostingReferenceSite[] {
  return value.document.scriptAttributeSites.map((site) =>
    Object.freeze({
      ...site.reference,
      span: Object.freeze({ start: site.reference.start, end: site.reference.end }),
    }),
  );
}

type ManagedHostingReferenceSite = ManagedHostingDevelopmentProducerReference & {
  readonly span: { readonly start: number; readonly end: number };
};

function sameHostingExportShape(
  previous: ManagedHostingDevelopmentOutputObservation["wrapper"]["exportSites"],
  candidate: ManagedHostingDevelopmentOutputObservation["wrapper"]["exportSites"],
): boolean {
  if (previous.length !== candidate.length) return false;
  return previous.every((site, index) => {
    const other = candidate[index];

    return (
      other !== undefined &&
      site.name === other.name &&
      site.targetBinding === other.targetBinding &&
      site.sourceCoordinateUnit === other.sourceCoordinateUnit &&
      Boolean(site.initializerStart !== undefined) ===
        Boolean(other.initializerStart !== undefined) &&
      Boolean(site.initializerEnd !== undefined) === Boolean(other.initializerEnd !== undefined) &&
      Boolean(site.callStart !== undefined) === Boolean(other.callStart !== undefined) &&
      Boolean(site.callEnd !== undefined) === Boolean(other.callEnd !== undefined)
    );
  });
}

function sameHostingImportShape(
  previous: ManagedHostingDevelopmentOutputObservation["wrapper"]["importSites"],
  candidate: ManagedHostingDevelopmentOutputObservation["wrapper"]["importSites"],
): boolean {
  return (
    previous.length === candidate.length &&
    previous.every((site, index) => {
      const next = candidate[index];

      return (
        next !== undefined &&
        site.binding === next.binding &&
        managedReferenceKey(site.moduleSpecifier) === managedReferenceKey(next.moduleSpecifier)
      );
    })
  );
}

function compareHostingResources(
  previous: ManagedHostingDevelopmentOutputObservation,
  candidate: ManagedHostingDevelopmentOutputObservation,
  previousWrapperSites: readonly ManagedHostingReferenceSite[],
  candidateWrapperSites: readonly ManagedHostingReferenceSite[],
  previousDocumentSites: readonly ManagedHostingReferenceSite[],
  candidateDocumentSites: readonly ManagedHostingReferenceSite[],
): boolean {
  const oldRows = uniqueRowsBy(previous.resources, (row) => row.resourceOriginKey);
  const newRows = uniqueRowsBy(candidate.resources, (row) => row.resourceOriginKey);

  if (!oldRows || !newRows || oldRows.size !== newRows.size) return false;

  for (const [key, oldRow] of oldRows) {
    const newRow = newRows.get(key);

    if (
      !newRow ||
      oldRow.producerKind !== newRow.producerKind ||
      oldRow.mediaType !== newRow.mediaType ||
      !attemptRelationMatches(
        oldRow.assetAttemptId,
        newRow.assetAttemptId,
        previous.assetAttemptId,
        candidate.assetAttemptId,
      )
    )
      return false;

    const oldSites =
      oldRow.producerKind === "hosting-wrapper" ? previousWrapperSites : previousDocumentSites;
    const newSites =
      newRow.producerKind === "hosting-wrapper" ? candidateWrapperSites : candidateDocumentSites;

    if (!compareBytesOutsideReferenceSites(oldRow.bytes, newRow.bytes, oldSites, newSites))
      return false;
  }

  return true;
}

function compareEmittedSnapshots(
  previous: ManagedDevelopmentOutputObservation["emissions"][number],
  candidate: ManagedDevelopmentOutputObservation["emissions"][number],
  previousRow: ManagedDevelopmentOutputObservation["sourceRows"][number],
  candidateRow: ManagedDevelopmentOutputObservation["sourceRows"][number],
  previousObservation: ManagedDevelopmentOutputObservation,
  candidateObservation: ManagedDevelopmentOutputObservation,
): boolean {
  if (
    previous.filename !== candidate.filename ||
    previous.filename !== previousRow.filename ||
    candidate.filename !== candidateRow.filename ||
    previousRow.emissionIndex === undefined ||
    candidateRow.emissionIndex === undefined ||
    previousObservation.emissions[previousRow.emissionIndex] !== previous ||
    candidateObservation.emissions[candidateRow.emissionIndex] !== candidate ||
    previous.optionsComparisonEncoding !== candidate.optionsComparisonEncoding ||
    previous.compileResultComparisonEncoding !== candidate.compileResultComparisonEncoding ||
    previous.authoredSource !== candidate.authoredSource ||
    previous.emittedCode !== candidate.emittedCode ||
    previous.emittedMapPresent !== candidate.emittedMapPresent ||
    previous.emittedMapEncoding !== candidate.emittedMapEncoding ||
    !sameOptionalBytes(previous.emittedMapBytes, candidate.emittedMapBytes) ||
    checkedDataEncoding(previous.emittedMapFields ?? {}, true) !==
      checkedDataEncoding(candidate.emittedMapFields ?? {}, true) ||
    (previous.compatibleFactoryCode === undefined) !==
      (candidate.compatibleFactoryCode === undefined) ||
    (previous.nativeUseShape === undefined) !== (candidate.nativeUseShape === undefined)
  )
    return false;

  if (previous.nativeUseShape && candidate.nativeUseShape) {
    if (!sameNativeUseShape(previous.nativeUseShape, candidate.nativeUseShape)) return false;

    if (
      !compareFactoryCodeOutsideSiteIds(
        previous.filename,
        previous.compatibleFactoryCode!,
        candidate.compatibleFactoryCode!,
        previous.nativeUseShape,
        candidate.nativeUseShape,
      )
    )
      return false;
  } else if (previous.compatibleFactoryCode !== candidate.compatibleFactoryCode) {
    return false;
  }

  return true;
}

function sameOptionalBytes(
  previous: Uint8Array | undefined,
  candidate: Uint8Array | undefined,
): boolean {
  if (previous === undefined || candidate === undefined) return previous === candidate;
  return sameBytes(previous, candidate);
}

function sameNativeUseShape(
  previous: NonNullable<ManagedDevelopmentOutputObservation["emissions"][number]["nativeUseShape"]>,
  candidate: NonNullable<
    ManagedDevelopmentOutputObservation["emissions"][number]["nativeUseShape"]
  >,
): boolean {
  const previousBoundary = previous.factoryBoundary;
  const candidateBoundary = candidate.factoryBoundary;

  if (
    previous.factoryType !== candidate.factoryType ||
    (previousBoundary === undefined) !== (candidateBoundary === undefined) ||
    (previousBoundary !== undefined &&
      candidateBoundary !== undefined &&
      (previousBoundary.factoryName !== candidateBoundary.factoryName ||
        previousBoundary.portName !== candidateBoundary.portName ||
        previousBoundary.spanName !== candidateBoundary.spanName ||
        checkedDataEncoding(previousBoundary.functionSpan, true) !==
          checkedDataEncoding(candidateBoundary.functionSpan, true) ||
        checkedDataEncoding(previousBoundary.enterCallSpan, true) !==
          checkedDataEncoding(candidateBoundary.enterCallSpan, true) ||
        checkedDataEncoding(previousBoundary.leaveCallSpan, true) !==
          checkedDataEncoding(candidateBoundary.leaveCallSpan, true))) ||
    previous.complete !== candidate.complete ||
    checkedDataEncoding(previous.unprovedReasons, true) !==
      checkedDataEncoding(candidate.unprovedReasons, true) ||
    previous.nativeSites.length !== candidate.nativeSites.length ||
    previous.callables.length !== candidate.callables.length ||
    previous.capturesAndCalls.length !== candidate.capturesAndCalls.length ||
    previous.qualifiedCalls.length !== candidate.qualifiedCalls.length ||
    previous.functionCreations.length !== candidate.functionCreations.length ||
    previous.functionCreationManifests.length !== candidate.functionCreationManifests.length
  )
    return false;

  const siteKey = (site: (typeof previous.nativeSites)[number]) =>
    `${site.sourceSpan.start}:${site.sourceSpan.end}:${site.callableIndex}`;
  const oldSites = uniqueRowsBy(previous.nativeSites, siteKey);
  const newSites = uniqueRowsBy(candidate.nativeSites, siteKey);

  if (!oldSites || !newSites || oldSites.size !== newSites.size) return false;

  for (const [key, oldSite] of oldSites) {
    const next = newSites.get(key);

    if (!next || oldSite.specifier !== next.specifier) return false;
  }

  const callableKey = (callable: (typeof previous.callables)[number]) =>
    `${callable.sourceSpan.start}:${callable.sourceSpan.end}:${callable.name}:${callable.async}:${callable.generator}:${callable.completion}`;
  const oldCallables = uniqueRowsBy(previous.callables, callableKey);
  const newCallables = uniqueRowsBy(candidate.callables, callableKey);

  if (!oldCallables || !newCallables || oldCallables.size !== newCallables.size) return false;

  for (const [key, oldCallable] of oldCallables) {
    const next = newCallables.get(key);

    if (!next) return false;
    const oldIds = oldCallable.nativeSiteIds
      .map((id) => previous.nativeSites.find((site) => site.siteId === id))
      .filter(Boolean)
      .map((site) => siteKey(site!))
      .sort();
    const nextIds = next.nativeSiteIds
      .map((id) => candidate.nativeSites.find((site) => site.siteId === id))
      .filter(Boolean)
      .map((site) => siteKey(site!))
      .sort();

    if (checkedDataEncoding(oldIds, true) !== checkedDataEncoding(nextIds, true)) return false;
  }

  const oldEdges = previous.capturesAndCalls.map((edge) => ({
    fromSpan: edge.fromSpan,
    toSpan: edge.toSpan,
    kind: edge.kind,
    span: edge.span,
  }));
  const newEdges = candidate.capturesAndCalls.map((edge) => ({
    fromSpan: edge.fromSpan,
    toSpan: edge.toSpan,
    kind: edge.kind,
    span: edge.span,
  }));

  if (checkedDataEncoding(oldEdges, true) !== checkedDataEncoding(newEdges, true)) return false;
  const qualifiedKey = (edge: (typeof previous.qualifiedCalls)[number]) =>
    `${edge.callSpan.start}:${edge.callSpan.end}:${edge.callerSpan.start}:${edge.callerSpan.end}:${edge.calleeSpan.start}:${edge.calleeSpan.end}`;
  const oldQualified = uniqueRowsBy(previous.qualifiedCalls, qualifiedKey);
  const newQualified = uniqueRowsBy(candidate.qualifiedCalls, qualifiedKey);

  if (!oldQualified || !newQualified || oldQualified.size !== newQualified.size) return false;

  for (const [key, oldEdge] of oldQualified) {
    const next = newQualified.get(key);

    if (
      !next ||
      oldEdge.portName !== next.portName ||
      oldEdge.parentSpanName !== next.parentSpanName ||
      oldEdge.callerName !== next.callerName ||
      oldEdge.calleeName !== next.calleeName ||
      checkedDataEncoding(oldEdge.callSpan, true) !== checkedDataEncoding(next.callSpan, true) ||
      checkedDataEncoding(oldEdge.callerSpan, true) !==
        checkedDataEncoding(next.callerSpan, true) ||
      checkedDataEncoding(oldEdge.calleeSpan, true) !==
        checkedDataEncoding(next.calleeSpan, true) ||
      checkedDataEncoding(oldEdge.wrapperSpan, true) !==
        checkedDataEncoding(next.wrapperSpan, true) ||
      checkedDataEncoding(oldEdge.markerSpan, true) !==
        checkedDataEncoding(next.markerSpan, true) ||
      checkedDataEncoding(oldEdge.invocationSpan, true) !==
        checkedDataEncoding(next.invocationSpan, true) ||
      checkedDataEncoding(oldEdge.callerFunctionSpan, true) !==
        checkedDataEncoding(next.callerFunctionSpan, true) ||
      checkedDataEncoding(oldEdge.calleeFunctionSpan, true) !==
        checkedDataEncoding(next.calleeFunctionSpan, true) ||
      oldEdge.emittedCoordinateUnit !== next.emittedCoordinateUnit
    )
      return false;
  }

  const creationKey = (creation: (typeof previous.functionCreations)[number]) =>
    JSON.stringify([
      creation.componentPreservation,
      creation.discriminator,
      creation.sourceSpan,
      creation.role,
      creation.placement,
      creation.functionKind,
      creation.callableKind,
      creation.callableName ?? null,
      creation.functionName ?? null,
      creation.ownerKind,
      creation.ownerName ?? null,
      creation.ownerSlot ?? null,
    ]);
  const oldCreations = uniqueRowsBy(previous.functionCreations, creationKey);
  const newCreations = uniqueRowsBy(candidate.functionCreations, creationKey);

  if (!oldCreations || !newCreations || oldCreations.size !== newCreations.size) return false;
  const oldCreationKeysById = new Map<string, string>();
  const newCreationKeysById = new Map<string, string>();

  for (const [key, oldCreation] of oldCreations) {
    const next = newCreations.get(key);

    if (
      !next ||
      oldCreation.emittedCoordinateUnit !== "utf8-byte" ||
      next.emittedCoordinateUnit !== "utf8-byte" ||
      checkedDataEncoding(oldCreation.emittedOperationSpan, true) !==
        checkedDataEncoding(next.emittedOperationSpan, true) ||
      checkedDataEncoding(oldCreation.emittedSiteIdTokenSpan, true) !==
        checkedDataEncoding(next.emittedSiteIdTokenSpan, true) ||
      checkedDataEncoding(oldCreation.emittedFunctionSpan, true) !==
        checkedDataEncoding(next.emittedFunctionSpan, true)
    )
      return false;

    oldCreationKeysById.set(oldCreation.siteId, key);
    newCreationKeysById.set(next.siteId, key);
  }

  const oldManifests = uniqueRowsBy(
    previous.functionCreationManifests,
    (manifest) => manifest.componentPreservation,
  );
  const newManifests = uniqueRowsBy(
    candidate.functionCreationManifests,
    (manifest) => manifest.componentPreservation,
  );

  if (!oldManifests || !newManifests || oldManifests.size !== newManifests.size) return false;
  const oldSiteOrder = (
    manifest: (typeof previous.functionCreationManifests)[number],
    idsByKey: ReadonlyMap<string, string>,
  ) => manifest.siteIds.map((siteId) => idsByKey.get(siteId));
  const oldKeysById = oldCreationKeysById;
  const newKeysById = newCreationKeysById;

  for (const [preservation, oldManifest] of oldManifests) {
    const next = newManifests.get(preservation);

    if (
      !next ||
      oldManifest.rebindName !== next.rebindName ||
      oldManifest.emittedCoordinateUnit !== "utf8-byte" ||
      next.emittedCoordinateUnit !== "utf8-byte" ||
      checkedDataEncoding(oldManifest.sourceSpan, true) !==
        checkedDataEncoding(next.sourceSpan, true) ||
      oldManifest.siteIds.length !== next.siteIds.length ||
      oldManifest.emittedSiteIdTokenSpans.length !== oldManifest.siteIds.length ||
      next.emittedSiteIdTokenSpans.length !== next.siteIds.length ||
      checkedDataEncoding(oldManifest.compatibleOptionsSpan, true) !==
        checkedDataEncoding(next.compatibleOptionsSpan, true) ||
      checkedDataEncoding(oldManifest.manifestPropertySpan, true) !==
        checkedDataEncoding(next.manifestPropertySpan, true) ||
      checkedDataEncoding(oldManifest.siteIdsSpan, true) !==
        checkedDataEncoding(next.siteIdsSpan, true) ||
      checkedDataEncoding(oldManifest.emittedSiteIdTokenSpans, true) !==
        checkedDataEncoding(next.emittedSiteIdTokenSpans, true)
    )
      return false;

    const oldOrder: readonly (string | undefined)[] = oldSiteOrder(oldManifest, oldKeysById);
    const newOrder: readonly (string | undefined)[] = oldSiteOrder(next, newKeysById);

    if (
      oldOrder.some((key) => key === undefined) ||
      newOrder.some((key) => key === undefined) ||
      checkedDataEncoding(oldOrder, true) !== checkedDataEncoding(newOrder, true)
    )
      return false;
  }

  return true;
}

function compareFactoryCodeOutsideSiteIds(
  filename: string,
  previousCode: string,
  candidateCode: string,
  previousShape: NonNullable<
    ManagedDevelopmentOutputObservation["emissions"][number]["nativeUseShape"]
  >,
  candidateShape: NonNullable<
    ManagedDevelopmentOutputObservation["emissions"][number]["nativeUseShape"]
  >,
): boolean {
  if (previousShape.nativeSites.length !== candidateShape.nativeSites.length) return false;
  const key = (site: (typeof previousShape.nativeSites)[number]) =>
    `${site.sourceSpan.start}:${site.sourceSpan.end}:${site.callableIndex}`;
  const oldSites = uniqueRowsBy(previousShape.nativeSites, key);
  const newSites = uniqueRowsBy(candidateShape.nativeSites, key);

  if (!oldSites || !newSites || oldSites.size !== newSites.size) return false;
  const oldReservations = readFinalManagedNativeUseReservations(filename, previousCode);
  const newReservations = readFinalManagedNativeUseReservations(filename, candidateCode);

  if (
    !oldReservations ||
    !newReservations ||
    oldReservations.length !== oldSites.size ||
    newReservations.length !== newSites.size
  )
    return false;

  const qualifiedInput = (shape: typeof previousShape): FinalManagedQualifiedNativeUseCallInput[] =>
    shape.qualifiedCalls.map((edge) =>
      Object.freeze({
        edgeId: edge.edgeId,
        portName: edge.portName,
        parentSpanName: edge.parentSpanName,
        callerName: edge.callerName,
        calleeName: edge.calleeName,
      }),
    );
  const oldQualified = readFinalManagedQualifiedNativeUseCalls(
    filename,
    previousCode,
    qualifiedInput(previousShape),
  );
  const newQualified = readFinalManagedQualifiedNativeUseCalls(
    filename,
    candidateCode,
    qualifiedInput(candidateShape),
  );

  if (
    !oldQualified ||
    !newQualified ||
    oldQualified.length !== previousShape.qualifiedCalls.length ||
    newQualified.length !== candidateShape.qualifiedCalls.length ||
    oldQualified.length !== newQualified.length
  )
    return false;

  const oldById = uniqueRowsBy(oldReservations, (reservation) => reservation.siteId);
  const newById = uniqueRowsBy(newReservations, (reservation) => reservation.siteId);

  if (!oldById || !newById || oldById.size !== oldSites.size || newById.size !== newSites.size)
    return false;

  const previousBytes = new TextEncoder().encode(previousCode);
  const candidateBytes = new TextEncoder().encode(candidateCode);
  const oldSpans: ManagedComparisonReference[] = [];
  const newSpans: ManagedComparisonReference[] = [];

  for (const [siteKey, oldSite] of oldSites) {
    const next = newSites.get(siteKey);

    if (!next || oldSite.specifier !== next.specifier) return false;
    const oldReservation = oldById.get(oldSite.siteId);
    const newReservation = newById.get(next.siteId);
    const oldStart =
      oldReservation && utf8ByteOffsetToUtf16Offset(previousBytes, oldReservation.tokenSpan.start);
    const oldEnd =
      oldReservation && utf8ByteOffsetToUtf16Offset(previousBytes, oldReservation.tokenSpan.end);
    const newStart =
      newReservation && utf8ByteOffsetToUtf16Offset(candidateBytes, newReservation.tokenSpan.start);
    const newEnd =
      newReservation && utf8ByteOffsetToUtf16Offset(candidateBytes, newReservation.tokenSpan.end);

    if (
      !oldReservation ||
      !newReservation ||
      oldReservation.specifier !== oldSite.specifier ||
      newReservation.specifier !== next.specifier ||
      oldStart === undefined ||
      oldEnd === undefined ||
      newStart === undefined ||
      newEnd === undefined
    )
      return false;

    const oldSpan = Object.freeze({ start: oldStart, end: oldEnd });
    const newSpan = Object.freeze({ start: newStart, end: newEnd });

    oldSpans.push({
      declarationKey: siteKey,
      role: "native-site-id",
      resourceOriginKey: `${filename}\n${siteKey}`,
      sourceCoordinateUnit: "utf16",
      span: oldSpan,
      decodedValue: oldSite.siteId,
    });
    newSpans.push({
      declarationKey: siteKey,
      role: "native-site-id",
      resourceOriginKey: `${filename}\n${siteKey}`,
      sourceCoordinateUnit: "utf16",
      span: newSpan,
      decodedValue: next.siteId,
    });
  }

  const creationKey = (creation: (typeof previousShape.functionCreations)[number]) =>
    JSON.stringify([
      creation.componentPreservation,
      creation.discriminator,
      creation.sourceSpan,
      creation.role,
      creation.placement,
      creation.functionKind,
      creation.callableKind,
      creation.callableName ?? null,
      creation.functionName ?? null,
      creation.ownerKind,
      creation.ownerName ?? null,
      creation.ownerSlot ?? null,
    ]);
  const previousCreationKeys = uniqueRowsBy(previousShape.functionCreations, creationKey);
  const candidateCreationKeys = uniqueRowsBy(candidateShape.functionCreations, creationKey);

  if (
    !previousCreationKeys ||
    !candidateCreationKeys ||
    previousCreationKeys.size !== candidateCreationKeys.size
  )
    return false;

  if (
    previousShape.functionCreations.length > 0 ||
    previousShape.functionCreationManifests.length > 0 ||
    candidateShape.functionCreations.length > 0 ||
    candidateShape.functionCreationManifests.length > 0
  ) {
    const previousBoundary = previousShape.factoryBoundary;
    const candidateBoundary = candidateShape.factoryBoundary;

    if (
      !previousBoundary ||
      !candidateBoundary ||
      previousBoundary.factoryName !== candidateBoundary.factoryName ||
      previousBoundary.portName !== candidateBoundary.portName
    )
      return false;

    const previousCreationEvidence = readFinalManagedFunctionCreations(
      filename,
      previousCode,
      previousBoundary.factoryName,
      previousBoundary.portName,
      previousShape.functionCreations,
      previousShape.functionCreationManifests,
    );
    const candidateCreationEvidence = readFinalManagedFunctionCreations(
      filename,
      candidateCode,
      candidateBoundary.factoryName,
      candidateBoundary.portName,
      candidateShape.functionCreations,
      candidateShape.functionCreationManifests,
    );

    if (
      !previousCreationEvidence ||
      !candidateCreationEvidence ||
      previousCreationEvidence.creations.length !== previousShape.functionCreations.length ||
      candidateCreationEvidence.creations.length !== candidateShape.functionCreations.length ||
      previousCreationEvidence.manifests.length !==
        previousShape.functionCreationManifests.length ||
      candidateCreationEvidence.manifests.length !== candidateShape.functionCreationManifests.length
    )
      return false;

    const previousEvidenceById = uniqueRowsBy(
      previousCreationEvidence.creations,
      (row) => row.siteId,
    );
    const candidateEvidenceById = uniqueRowsBy(
      candidateCreationEvidence.creations,
      (row) => row.siteId,
    );

    if (!previousEvidenceById || !candidateEvidenceById) return false;
    const previousCreationKeysById = new Map<string, string>();
    const candidateCreationKeysById = new Map<string, string>();
    const previousByteLength = previousBytes.length;
    const candidateByteLength = candidateBytes.length;

    for (const [stableKey, oldCreation] of previousCreationKeys) {
      const next = candidateCreationKeys.get(stableKey);
      const oldParsed = previousEvidenceById.get(oldCreation.siteId);
      const newParsed = next && candidateEvidenceById.get(next.siteId);
      const oldStart =
        oldParsed && utf8ByteOffsetToUtf16Offset(previousBytes, oldParsed.siteIdTokenSpan.start);
      const oldEnd =
        oldParsed && utf8ByteOffsetToUtf16Offset(previousBytes, oldParsed.siteIdTokenSpan.end);
      const newStart =
        newParsed && utf8ByteOffsetToUtf16Offset(candidateBytes, newParsed.siteIdTokenSpan.start);
      const newEnd =
        newParsed && utf8ByteOffsetToUtf16Offset(candidateBytes, newParsed.siteIdTokenSpan.end);

      if (
        !next ||
        !oldParsed ||
        !newParsed ||
        oldStart === undefined ||
        oldEnd === undefined ||
        newStart === undefined ||
        newEnd === undefined ||
        !validSpanBounds(oldParsed.siteIdTokenSpan, previousByteLength) ||
        !validSpanBounds(newParsed.siteIdTokenSpan, candidateByteLength)
      )
        return false;

      previousCreationKeysById.set(oldCreation.siteId, stableKey);
      candidateCreationKeysById.set(next.siteId, stableKey);
      oldSpans.push({
        declarationKey: `function-creation:${stableKey}`,
        role: "function-creation-site-id",
        resourceOriginKey: `${filename}\nfunction-creation:${stableKey}`,
        sourceCoordinateUnit: "utf16",
        span: Object.freeze({ start: oldStart, end: oldEnd }),
        decodedValue: oldCreation.siteId,
      });
      newSpans.push({
        declarationKey: `function-creation:${stableKey}`,
        role: "function-creation-site-id",
        resourceOriginKey: `${filename}\nfunction-creation:${stableKey}`,
        sourceCoordinateUnit: "utf16",
        span: Object.freeze({ start: newStart, end: newEnd }),
        decodedValue: next.siteId,
      });
    }

    const previousManifestsByPreservation = uniqueRowsBy(
      previousCreationEvidence.manifests,
      (row) => row.componentPreservation,
    );
    const candidateManifestsByPreservation = uniqueRowsBy(
      candidateCreationEvidence.manifests,
      (row) => row.componentPreservation,
    );

    if (!previousManifestsByPreservation || !candidateManifestsByPreservation) return false;

    for (const oldManifest of previousShape.functionCreationManifests) {
      const nextManifest = candidateShape.functionCreationManifests.find(
        (row) => row.componentPreservation === oldManifest.componentPreservation,
      );
      const oldParsed = previousManifestsByPreservation.get(oldManifest.componentPreservation);
      const newParsed = candidateManifestsByPreservation.get(oldManifest.componentPreservation);

      if (
        !nextManifest ||
        !oldParsed ||
        !newParsed ||
        oldParsed.siteIdTokenSpans.length !== oldManifest.siteIds.length ||
        newParsed.siteIdTokenSpans.length !== nextManifest.siteIds.length ||
        oldManifest.siteIds.length !== nextManifest.siteIds.length
      )
        return false;

      for (let index = 0; index < oldManifest.siteIds.length; index++) {
        const oldSiteId = oldManifest.siteIds[index]!;
        const newSiteId = nextManifest.siteIds[index]!;
        const stableKey = previousCreationKeysById.get(oldSiteId);

        if (!stableKey || candidateCreationKeysById.get(newSiteId) !== stableKey) return false;
        const oldToken = oldParsed.siteIdTokenSpans[index]!;
        const newToken = newParsed.siteIdTokenSpans[index]!;
        const oldStart = utf8ByteOffsetToUtf16Offset(previousBytes, oldToken.start);
        const oldEnd = utf8ByteOffsetToUtf16Offset(previousBytes, oldToken.end);
        const newStart = utf8ByteOffsetToUtf16Offset(candidateBytes, newToken.start);
        const newEnd = utf8ByteOffsetToUtf16Offset(candidateBytes, newToken.end);

        if (
          oldStart === undefined ||
          oldEnd === undefined ||
          newStart === undefined ||
          newEnd === undefined ||
          !validSpanBounds(oldToken, previousByteLength) ||
          !validSpanBounds(newToken, candidateByteLength)
        )
          return false;

        const tokenKey = `function-manifest:${oldManifest.componentPreservation}:${index}:${stableKey}`;

        oldSpans.push({
          declarationKey: tokenKey,
          role: "function-creation-manifest-site-id",
          resourceOriginKey: `${filename}\n${tokenKey}`,
          sourceCoordinateUnit: "utf16",
          span: Object.freeze({ start: oldStart, end: oldEnd }),
          decodedValue: oldSiteId,
        });
        newSpans.push({
          declarationKey: tokenKey,
          role: "function-creation-manifest-site-id",
          resourceOriginKey: `${filename}\n${tokenKey}`,
          sourceCoordinateUnit: "utf16",
          span: Object.freeze({ start: newStart, end: newEnd }),
          decodedValue: newSiteId,
        });
      }
    }
  }

  const qualifiedKey = (edge: (typeof previousShape.qualifiedCalls)[number]) =>
    `${edge.callSpan.start}:${edge.callSpan.end}:${edge.callerSpan.start}:${edge.callerSpan.end}:${edge.calleeSpan.start}:${edge.calleeSpan.end}`;
  const oldQualifiedRows = uniqueRowsBy(previousShape.qualifiedCalls, qualifiedKey);
  const newQualifiedRows = uniqueRowsBy(candidateShape.qualifiedCalls, qualifiedKey);

  if (
    !oldQualifiedRows ||
    !newQualifiedRows ||
    oldQualifiedRows.size !== newQualifiedRows.size ||
    oldQualifiedRows.size !== oldQualified.length
  )
    return false;

  for (const [siteKey, oldEdge] of oldQualifiedRows) {
    const next = newQualifiedRows.get(siteKey);
    const oldParsed = oldQualified.find((row) => row.edgeId === oldEdge.edgeId);
    const newParsed = next && newQualified.find((row) => row.edgeId === next.edgeId);

    if (
      !next ||
      !oldParsed ||
      !newParsed ||
      oldEdge.callerName !== next.callerName ||
      oldEdge.calleeName !== next.calleeName ||
      oldEdge.portName !== next.portName ||
      oldEdge.parentSpanName !== next.parentSpanName
    )
      return false;

    const oldStart = utf8ByteOffsetToUtf16Offset(previousBytes, oldParsed.markerSpan.start);
    const oldEnd = utf8ByteOffsetToUtf16Offset(previousBytes, oldParsed.markerSpan.end);
    const newStart = utf8ByteOffsetToUtf16Offset(candidateBytes, newParsed.markerSpan.start);
    const newEnd = utf8ByteOffsetToUtf16Offset(candidateBytes, newParsed.markerSpan.end);

    if (
      oldStart === undefined ||
      oldEnd === undefined ||
      newStart === undefined ||
      newEnd === undefined
    )
      return false;

    oldSpans.push({
      declarationKey: siteKey,
      role: "qualified-native-child-edge-id",
      resourceOriginKey: `${filename}\n${siteKey}`,
      sourceCoordinateUnit: "utf16",
      span: Object.freeze({ start: oldStart, end: oldEnd }),
      decodedValue: oldEdge.edgeId,
    });
    newSpans.push({
      declarationKey: siteKey,
      role: "qualified-native-child-edge-id",
      resourceOriginKey: `${filename}\n${siteKey}`,
      sourceCoordinateUnit: "utf16",
      span: Object.freeze({ start: newStart, end: newEnd }),
      decodedValue: next.edgeId,
    });
  }

  return compareTextOutsideReferenceSites(previousCode, candidateCode, oldSpans, newSpans);
}

function compareFinalImportInventory(
  previous: ManagedDevelopmentOutputObservation,
  candidate: ManagedDevelopmentOutputObservation,
  previousResources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
  candidateResources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
): boolean {
  if (
    previous.finalImports.length !== candidate.finalImports.length ||
    previous.finalModules.length !== candidate.finalModules.length
  )
    return false;

  const oldModules = uniqueRowsBy(
    previous.finalModules,
    (module) => resourceKeyForPath(previousResources, module.artifactPath, module.moduleUrl) ?? "",
  );
  const newModules = uniqueRowsBy(
    candidate.finalModules,
    (module) => resourceKeyForPath(candidateResources, module.artifactPath, module.moduleUrl) ?? "",
  );

  if (!oldModules || !newModules || oldModules.size !== newModules.size) return false;

  for (const [key, oldModule] of oldModules) {
    const next = newModules.get(key);

    if (!next || oldModule.evaluation !== next.evaluation) return false;
  }

  const oldEdges = previous.finalImports.map((edge) => ({
    edge,
    importerKey: resourceKeyForPath(previousResources, edge.importerArtifactPath, edge.importerUrl),
  }));
  const newEdges = candidate.finalImports.map((edge) => ({
    edge,
    importerKey: resourceKeyForPath(
      candidateResources,
      edge.importerArtifactPath,
      edge.importerUrl,
    ),
  }));

  if (oldEdges.some((row) => !row.importerKey) || newEdges.some((row) => !row.importerKey))
    return false;

  oldEdges.sort(
    (left, right) =>
      left.importerKey!.localeCompare(right.importerKey!) ||
      left.edge.span.start - right.edge.span.start ||
      left.edge.kind.localeCompare(right.edge.kind),
  );
  newEdges.sort(
    (left, right) =>
      left.importerKey!.localeCompare(right.importerKey!) ||
      left.edge.span.start - right.edge.span.start ||
      left.edge.kind.localeCompare(right.edge.kind),
  );

  return oldEdges.every((row, index) => {
    const next = newEdges[index];

    if (
      !next ||
      row.importerKey !== next.importerKey ||
      row.edge.kind !== next.edge.kind ||
      row.edge.sourceSiteTextMatch !== next.edge.sourceSiteTextMatch ||
      !sameResourceTargets(
        row.edge.targetUrls,
        next.edge.targetUrls,
        previousResources,
        candidateResources,
      )
    )
      return false;

    if (
      row.edge.specifier !== next.edge.specifier &&
      !pairedSourceValuesExist(previous, candidate, row.edge.specifier, next.edge.specifier)
    )
      return false;

    const oldImporter = previousResources.get(row.importerKey!)!;
    const nextImporter = candidateResources.get(next.importerKey!)!;
    const mappedStart = mapByteOffsetAcrossReferenceSites(
      row.edge.span.start,
      oldImporter.servedBytes,
      nextImporter.servedBytes,
      oldImporter.servedReferenceSites,
      nextImporter.servedReferenceSites,
    );
    const mappedEnd = mapByteOffsetAcrossReferenceSites(
      row.edge.span.end,
      oldImporter.servedBytes,
      nextImporter.servedBytes,
      oldImporter.servedReferenceSites,
      nextImporter.servedReferenceSites,
    );

    return mappedStart === next.edge.span.start && mappedEnd === next.edge.span.end;
  });
}

function resourceKeyForPath(
  resources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
  artifactPath: string,
  url: string,
): string | undefined {
  const matches = [...resources].filter(
    ([, row]) => row.artifactPath === artifactPath && row.url === url,
  );

  return matches.length === 1 ? matches[0]![0] : undefined;
}

function sameResourceTargets(
  previousUrls: readonly string[],
  candidateUrls: readonly string[],
  previousResources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
  candidateResources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
): boolean {
  const previousKeys = previousUrls
    .map((url) => resourceKeyForUrl(previousResources, url) ?? `external:${url}`)
    .sort();
  const candidateKeys = candidateUrls
    .map((url) => resourceKeyForUrl(candidateResources, url) ?? `external:${url}`)
    .sort();

  return checkedDataEncoding(previousKeys, true) === checkedDataEncoding(candidateKeys, true);
}

function resourceKeyForUrl(
  resources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
  url: string,
): string | undefined {
  const matches = [...resources].filter(([, row]) => row.url === url);

  return matches.length === 1 ? matches[0]![0] : undefined;
}

function pairedSourceValuesExist(
  previous: ManagedDevelopmentOutputObservation,
  candidate: ManagedDevelopmentOutputObservation,
  previousValue: string | undefined,
  candidateValue: string | undefined,
): boolean {
  if (previousValue === undefined || candidateValue === undefined)
    return previousValue === candidateValue;

  for (const row of previous.sourceRows) {
    const next = candidate.sourceRows.find(
      (candidateRow) =>
        candidateRow.producerKind === row.producerKind && candidateRow.filename === row.filename,
    );

    if (!next) continue;
    const pairs = pairManagedReferenceSites(row.sites, next.sites);

    if (
      pairs?.some(
        (pair) =>
          pair.old.decodedValue === previousValue && pair.candidate.decodedValue === candidateValue,
      )
    )
      return true;
  }

  return false;
}

function mapByteOffsetAcrossReferenceSites(
  offset: number,
  previousBytes: Uint8Array,
  candidateBytes: Uint8Array,
  previousSites: readonly ManagedWorkerResourceReferenceSite[] | undefined,
  candidateSites: readonly ManagedWorkerResourceReferenceSite[] | undefined,
): number | undefined {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > previousBytes.length)
    return undefined;

  const pairs = pairManagedReferenceSites(previousSites ?? [], candidateSites ?? []);

  if (!pairs) return undefined;
  let previousText: string | undefined;
  let candidateText: string | undefined;

  if (pairs.some((pair) => pair.old.sourceCoordinateUnit === "utf16")) {
    try {
      previousText = new TextDecoder("utf-8", { fatal: true }).decode(previousBytes);
      candidateText = new TextDecoder("utf-8", { fatal: true }).decode(candidateBytes);
    } catch {
      return undefined;
    }
  }

  const spans = pairs.map((pair) => {
    const oldSpan =
      pair.old.sourceCoordinateUnit === "byte"
        ? pair.old.span
        : previousText === undefined
          ? undefined
          : utf16SpanToByteSpan(previousText, pair.old.span);
    const newSpan =
      pair.candidate.sourceCoordinateUnit === "byte"
        ? pair.candidate.span
        : candidateText === undefined
          ? undefined
          : utf16SpanToByteSpan(candidateText, pair.candidate.span);

    return oldSpan && newSpan ? { oldSpan, newSpan } : undefined;
  });

  if (spans.some((span) => span === undefined)) return undefined;
  const ordered = (
    spans as { oldSpan: { start: number; end: number }; newSpan: { start: number; end: number } }[]
  ).sort((left, right) => left.oldSpan.start - right.oldSpan.start);
  let delta = 0;
  let priorOldEnd = 0;
  let priorNewEnd = 0;

  for (const { oldSpan, newSpan } of ordered) {
    if (oldSpan.start < priorOldEnd || newSpan.start < priorNewEnd) return undefined;
    if (offset < oldSpan.start) return offset + delta;
    if (offset === oldSpan.start) return newSpan.start;

    if (offset < oldSpan.end) {
      const oldLength = oldSpan.end - oldSpan.start;
      const newLength = newSpan.end - newSpan.start;

      return oldLength === newLength ? newSpan.start + offset - oldSpan.start : undefined;
    }

    if (offset === oldSpan.end) return newSpan.end;
    delta += newSpan.end - newSpan.start - (oldSpan.end - oldSpan.start);
    priorOldEnd = oldSpan.end;
    priorNewEnd = newSpan.end;
  }

  return offset + delta;
}

function mapUtf16OffsetAcrossReferenceSites(
  offset: number,
  previousSource: string,
  candidateSource: string,
  previousSites: readonly ManagedComparisonReference[],
  candidateSites: readonly ManagedComparisonReference[],
): number | undefined {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > previousSource.length)
    return undefined;

  const pairs = pairManagedReferenceSites(previousSites, candidateSites);

  if (!pairs) return undefined;
  const ordered = [...pairs].sort((left, right) => left.old.span.start - right.old.span.start);
  let delta = 0;
  let previousEnd = 0;
  let candidateEnd = 0;

  for (const pair of ordered) {
    const oldSpan = pair.old.span;
    const newSpan = pair.candidate.span;

    if (
      !validUtf16Span(previousSource, oldSpan) ||
      !validUtf16Span(candidateSource, newSpan) ||
      oldSpan.start < previousEnd ||
      newSpan.start < candidateEnd
    )
      return undefined;

    if (offset < oldSpan.start) return offset + delta;
    if (offset === oldSpan.start) return newSpan.start;

    if (offset < oldSpan.end) {
      const oldLength = oldSpan.end - oldSpan.start;
      const newLength = newSpan.end - newSpan.start;

      return oldLength === newLength ? newSpan.start + offset - oldSpan.start : undefined;
    }

    if (offset === oldSpan.end) return newSpan.end;
    delta += newSpan.end - newSpan.start - (oldSpan.end - oldSpan.start);
    previousEnd = oldSpan.end;
    candidateEnd = newSpan.end;
  }

  return offset + delta;
}

function compareHostFrameInventory(
  previous: ManagedDevelopmentOutputObservation,
  candidate: ManagedDevelopmentOutputObservation,
  previousResources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
  candidateResources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
): boolean {
  if (previous.hostFrame.length !== candidate.hostFrame.length) return false;
  const oldRows = previous.hostFrame.map((row) => ({
    row,
    key: resourceKeyForPath(previousResources, row.artifactPath, row.url),
  }));
  const newRows = candidate.hostFrame.map((row) => ({
    row,
    key: resourceKeyForPath(candidateResources, row.artifactPath, row.url),
  }));

  if (oldRows.some((row) => !row.key) || newRows.some((row) => !row.key)) return false;
  oldRows.sort((left, right) => left.key!.localeCompare(right.key!));
  newRows.sort((left, right) => left.key!.localeCompare(right.key!));
  return oldRows.every((row, index) => {
    const next = newRows[index];

    return next !== undefined && row.key === next.key && sameBytes(row.row.bytes, next.row.bytes);
  });
}

function comparePreloadedRuntimeImports(
  previous: readonly PreloadedRuntimeImport[],
  candidate: readonly PreloadedRuntimeImport[],
  previousResources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
  candidateResources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
): boolean {
  if (previous.length !== candidate.length) return false;
  const previousKeys = previous.map((item) => ({
    item,
    importer: resourceKeyForPath(previousResources, item.importerArtifactPath, item.importerUrl),
    target: resourceKeyForPath(previousResources, item.target.artifactPath, item.targetUrl),
  }));
  const candidateKeys = candidate.map((item) => ({
    item,
    importer: resourceKeyForPath(candidateResources, item.importerArtifactPath, item.importerUrl),
    target: resourceKeyForPath(candidateResources, item.target.artifactPath, item.targetUrl),
  }));

  if (
    previousKeys.some((row) => !row.importer || !row.target) ||
    candidateKeys.some((row) => !row.importer || !row.target)
  )
    return false;

  previousKeys.sort(
    (a, b) => a.importer!.localeCompare(b.importer!) || a.item.span.start - b.item.span.start,
  );
  candidateKeys.sort(
    (a, b) => a.importer!.localeCompare(b.importer!) || a.item.span.start - b.item.span.start,
  );
  return previousKeys.every((row, index) => {
    const next = candidateKeys[index];

    return (
      next !== undefined &&
      row.importer === next.importer &&
      row.target === next.target &&
      row.item.kind === next.item.kind &&
      row.item.specifier === next.item.specifier &&
      row.item.span.start === next.item.span.start &&
      row.item.span.end === next.item.span.end &&
      checkedDataEncoding(row.item.target.sources, true) ===
        checkedDataEncoding(next.item.target.sources, true)
    );
  });
}

function compareRuntimeClosureSnapshots(
  previous: RuntimeEntryClosure,
  candidate: RuntimeEntryClosure,
  previousResources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
  candidateResources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
  previousObservation: ManagedDevelopmentOutputObservation,
  candidateObservation: ManagedDevelopmentOutputObservation,
): boolean {
  const previousBody = { ...previous } as Omit<RuntimeEntryClosure, "closureHash">;
  const candidateBody = { ...candidate } as Omit<RuntimeEntryClosure, "closureHash">;

  if (
    runtimeEntryClosureHash(previousBody) !== previous.closureHash ||
    runtimeEntryClosureHash(candidateBody) !== candidate.closureHash
  )
    return false;

  const oldEntry = resourceKeyForPath(
    previousResources,
    previous.entry.artifactPath,
    previous.entry.moduleUrl,
  );
  const newEntry = resourceKeyForPath(
    candidateResources,
    candidate.entry.artifactPath,
    candidate.entry.moduleUrl,
  );

  if (
    !oldEntry ||
    oldEntry !== newEntry ||
    previous.modules.length !== candidate.modules.length ||
    previous.imports.length !== candidate.imports.length
  )
    return false;

  const oldModules = uniqueRowsBy(
    previous.modules,
    (module) => resourceKeyForPath(previousResources, module.artifactPath, module.moduleUrl) ?? "",
  );
  const newModules = uniqueRowsBy(
    candidate.modules,
    (module) => resourceKeyForPath(candidateResources, module.artifactPath, module.moduleUrl) ?? "",
  );

  if (!oldModules || !newModules || oldModules.size !== newModules.size) return false;

  for (const [key, oldModule] of oldModules) {
    const next = newModules.get(key);
    const oldResource = previousResources.get(key);
    const newResource = candidateResources.get(key);

    if (
      !next ||
      !oldResource ||
      !newResource ||
      (oldModule.byteDigest !== sha256Bytes(oldResource.rawBytes) &&
        oldModule.byteDigest !== sha256Bytes(oldResource.servedBytes)) ||
      (next.byteDigest !== sha256Bytes(newResource.rawBytes) &&
        next.byteDigest !== sha256Bytes(newResource.servedBytes)) ||
      checkedDataEncoding(oldModule.sources, true) !== checkedDataEncoding(next.sources, true)
    )
      return false;
  }

  const oldImports = previous.imports.map((edge) => ({
    edge,
    importer: resourceKeyForPath(previousResources, edge.importerArtifactPath, edge.importerUrl),
    targets: edge.targetUrls
      .map((url) => resourceKeyForUrl(previousResources, url) ?? `external:${url}`)
      .sort(),
  }));
  const newImports = candidate.imports.map((edge) => ({
    edge,
    importer: resourceKeyForPath(candidateResources, edge.importerArtifactPath, edge.importerUrl),
    targets: edge.targetUrls
      .map((url) => resourceKeyForUrl(candidateResources, url) ?? `external:${url}`)
      .sort(),
  }));

  if (oldImports.some((row) => !row.importer) || newImports.some((row) => !row.importer))
    return false;

  oldImports.sort(
    (a, b) =>
      a.importer!.localeCompare(b.importer!) ||
      a.edge.span.start - b.edge.span.start ||
      a.edge.kind.localeCompare(b.edge.kind),
  );
  newImports.sort(
    (a, b) =>
      a.importer!.localeCompare(b.importer!) ||
      a.edge.span.start - b.edge.span.start ||
      a.edge.kind.localeCompare(b.edge.kind),
  );

  if (
    !oldImports.every((row, index) => {
      const next = newImports[index];

      if (
        !next ||
        row.importer !== next.importer ||
        row.edge.kind !== next.edge.kind ||
        checkedDataEncoding(row.targets, true) !== checkedDataEncoding(next.targets, true)
      )
        return false;

      if (
        row.edge.specifier !== next.edge.specifier &&
        !runtimeSpecifierPaired(
          row.edge.specifier,
          next.edge.specifier,
          previousObservation,
          candidateObservation,
        )
      )
        return false;

      const oldResource = previousResources.get(row.importer!)!;
      const newResource = candidateResources.get(next.importer!)!;

      return (
        mapByteOffsetAcrossReferenceSites(
          row.edge.span.start,
          oldResource.servedBytes,
          newResource.servedBytes,
          oldResource.servedReferenceSites,
          newResource.servedReferenceSites,
        ) === next.edge.span.start &&
        mapByteOffsetAcrossReferenceSites(
          row.edge.span.end,
          oldResource.servedBytes,
          newResource.servedBytes,
          oldResource.servedReferenceSites,
          newResource.servedReferenceSites,
        ) === next.edge.span.end
      );
    })
  )
    return false;

  if (
    !sameRuntimeLoader(
      previous.managedLoader,
      candidate.managedLoader,
      previousResources,
      candidateResources,
    )
  )
    return false;

  if (
    checkedDataEncoding(previous.packageSelection, true) !==
      checkedDataEncoding(candidate.packageSelection, true) ||
    checkedDataEncoding(previous.bootstrapPackageSelection, true) !==
      checkedDataEncoding(candidate.bootstrapPackageSelection, true)
  )
    return false;

  return true;
}

function runtimeSpecifierPaired(
  previousValue: string | undefined,
  candidateValue: string | undefined,
  previous: ManagedDevelopmentOutputObservation,
  candidate: ManagedDevelopmentOutputObservation,
): boolean {
  return pairedSourceValuesExist(previous, candidate, previousValue, candidateValue);
}

function sameRuntimeLoader(
  previous: RuntimeEntryClosure["managedLoader"],
  candidate: RuntimeEntryClosure["managedLoader"],
  previousResources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
  candidateResources: ReadonlyMap<string, ManagedDevelopmentOutputObservation["resources"][number]>,
): boolean {
  const oldImporter = resourceKeyForPath(
    previousResources,
    previous.importerArtifactPath,
    previous.importerUrl,
  );
  const newImporter = resourceKeyForPath(
    candidateResources,
    candidate.importerArtifactPath,
    candidate.importerUrl,
  );

  if (
    !oldImporter ||
    oldImporter !== newImporter ||
    previous.source.filename !== candidate.source.filename ||
    previous.source.sourceDigest !== candidate.source.sourceDigest ||
    previous.source.span.start !== candidate.source.span.start ||
    previous.source.span.end !== candidate.source.span.end
  )
    return false;

  const oldResource = previousResources.get(oldImporter)!;
  const newResource = candidateResources.get(newImporter)!;

  return (
    mapByteOffsetAcrossReferenceSites(
      previous.span.start,
      oldResource.servedBytes,
      newResource.servedBytes,
      oldResource.servedReferenceSites,
      newResource.servedReferenceSites,
    ) === candidate.span.start &&
    mapByteOffsetAcrossReferenceSites(
      previous.span.end,
      oldResource.servedBytes,
      newResource.servedBytes,
      oldResource.servedReferenceSites,
      newResource.servedReferenceSites,
    ) === candidate.span.end
  );
}

function snapshotEmittedAnalysisReference(
  captured: EmittedAnalysisReferenceSource,
  assetAttemptId: string,
): ManagedDevelopmentOutputObservation["emissions"][number] | undefined {
  const map = snapshotCompilerMap(captured.emittedMap);
  const emittedMapPresent = captured.emittedMap !== undefined && captured.emittedMap !== null;

  if (emittedMapPresent && !map) return undefined;
  const useShape = captured.useShape;
  let nativeUseShape: ManagedDevelopmentOutputObservation["emissions"][number]["nativeUseShape"];

  if (useShape) {
    const factoryCode = captured.actualCompileResult.compatible?.factoryCode;
    const factoryBoundary =
      useShape.factoryBoundary && typeof factoryCode === "string"
        ? readFinalManagedNativeUseFactoryScope(
            captured.filename,
            factoryCode,
            useShape.factoryBoundary.factoryName,
            useShape.factoryBoundary.portName,
            useShape.factoryBoundary.spanName,
          )
        : undefined;

    if (useShape.factoryBoundary && !factoryBoundary) return undefined;
    const callableIndex = new Map(
      useShape.callableEntries.map((callable, index) => [callable.actualSource, index] as const),
    );
    const nativeSites = [] as NonNullable<typeof nativeUseShape>["nativeSites"][number][];
    const callables = [] as NonNullable<typeof nativeUseShape>["callables"][number][];
    const capturesAndCalls = [] as NonNullable<typeof nativeUseShape>["capturesAndCalls"][number][];
    const qualifiedCalls = [] as NonNullable<typeof nativeUseShape>["qualifiedCalls"][number][];
    const functionCreations = [] as Omit<
      NonNullable<typeof nativeUseShape>["functionCreations"][number],
      | "emittedOperationSpan"
      | "emittedSiteIdTokenSpan"
      | "emittedFunctionSpan"
      | "emittedCoordinateUnit"
    >[];
    const functionCreationManifests = [] as FinalManagedFunctionCreationManifestInput[];
    const functionCreationManifestSourceSpans = new Map<
      string,
      { readonly start: number; readonly end: number }
    >();

    for (const site of useShape.nativeSites) {
      const ownerIndex =
        site.callableSource === undefined ? undefined : callableIndex.get(site.callableSource);

      if (
        ownerIndex === undefined ||
        (site.actualNode as { readonly type?: unknown }).type !== "ImportExpression"
      )
        return undefined;

      nativeSites.push(
        Object.freeze({
          siteId: site.siteId,
          sourceSpan: Object.freeze({ start: site.span.start, end: site.span.end }),
          specifier: site.specifier,
          assetAttemptId: site.assetAttemptId,
          callableIndex: ownerIndex,
        }),
      );
    }

    for (const callable of useShape.callableEntries) {
      const span = (
        callable.actualSource as {
          readonly span?: { readonly start?: unknown; readonly end?: unknown };
        }
      ).span;

      if (
        !span ||
        !Number.isSafeInteger(span.start) ||
        !Number.isSafeInteger(span.end) ||
        (callable.actualNode as { readonly type?: unknown }).type === undefined
      )
        return undefined;

      callables.push(
        Object.freeze({
          sourceSpan: Object.freeze({ start: span.start as number, end: span.end as number }),
          name: callable.name,
          async: callable.async,
          generator: callable.generator,
          completion: callable.completion,
          nativeSiteIds: Object.freeze([...callable.nativeSiteIds]),
        }),
      );
    }

    for (const edge of useShape.capturesAndCalls) {
      const from = (
        edge.from as { readonly span?: { readonly start?: unknown; readonly end?: unknown } }
      ).span;
      const to = (
        edge.to as { readonly span?: { readonly start?: unknown; readonly end?: unknown } }
      ).span;

      if (
        !from ||
        !to ||
        !Number.isSafeInteger(from.start) ||
        !Number.isSafeInteger(from.end) ||
        !Number.isSafeInteger(to.start) ||
        !Number.isSafeInteger(to.end)
      )
        return undefined;

      capturesAndCalls.push(
        Object.freeze({
          fromSpan: Object.freeze({ start: from.start as number, end: from.end as number }),
          toSpan: Object.freeze({ start: to.start as number, end: to.end as number }),
          kind: edge.kind,
          span: Object.freeze({ start: edge.span.start, end: edge.span.end }),
        }),
      );
    }

    for (const creation of useShape.functionCreations) {
      const actualFunction = creation.actualFunction as { readonly type?: unknown };
      const actualCallable = creation.actualCallable as {
        readonly type?: unknown;
        readonly name?: unknown;
        readonly object?: unknown;
        readonly property?: unknown;
        readonly computed?: unknown;
      };
      const actualOwner = creation.actualOwner as {
        readonly type?: unknown;
        readonly name?: unknown;
        readonly callee?: unknown;
        readonly arguments?: unknown;
      };
      const functionKind = actualFunction.type;

      if (
        !validUtf16Span(captured.normalizedSource, creation.sourceSpan) ||
        !creation.componentPreservation ||
        managedFunctionCreationSiteIdForSourceSite(
          captured.filename,
          creation.sourceSpan,
          creation.role,
          creation.discriminator,
          assetAttemptId,
        ) !== creation.siteId ||
        !["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(
          String(functionKind),
        )
      )
        return undefined;

      let callableKind: "direct-expression" | "property-value" | "binding";
      let callableName: string | undefined;

      if (creation.placement === "direct-expression") {
        if (
          creation.actualCallable !== creation.actualFunction ||
          functionKind === "FunctionDeclaration"
        )
          return undefined;

        callableKind = "direct-expression";
      } else if (creation.placement === "property-value") {
        const holder = actualCallable.object as
          | {
              readonly type?: unknown;
              readonly properties?: unknown;
            }
          | undefined;
        const memberKey = actualCallable.property as
          | { readonly type?: unknown; readonly value?: unknown }
          | undefined;
        const properties = holder?.properties;
        const propertyRecord =
          Array.isArray(properties) && properties.length === 1
            ? (properties[0] as {
                readonly type?: unknown;
                readonly key?: unknown;
                readonly value?: unknown;
                readonly kind?: unknown;
                readonly method?: unknown;
                readonly computed?: unknown;
              })
            : undefined;
        const propertyKey = propertyRecord?.key as
          | { readonly type?: unknown; readonly name?: unknown; readonly value?: unknown }
          | undefined;

        if (
          actualCallable.type !== "MemberExpression" ||
          actualCallable.computed !== true ||
          holder?.type !== "ObjectExpression" ||
          !propertyRecord ||
          propertyRecord.type !== "Property" ||
          propertyRecord.value !== creation.actualFunction ||
          propertyRecord.kind !== "init" ||
          propertyRecord.method === true ||
          propertyRecord.computed === true ||
          creation.functionName === undefined ||
          (propertyKey?.type === "Identifier" ? propertyKey.name : propertyKey?.value) !==
            creation.functionName ||
          memberKey?.type !== "Literal" ||
          memberKey.value !== creation.functionName
        )
          return undefined;

        callableKind = "property-value";
      } else {
        callableName = typeof actualCallable.name === "string" ? actualCallable.name : undefined;

        if (
          actualCallable.type !== "Identifier" ||
          !callableName ||
          (creation.placement === "post-declaration" && functionKind !== "FunctionDeclaration") ||
          (creation.placement === "post-binding" && functionKind === "FunctionDeclaration")
        )
          return undefined;

        callableKind = "binding";
      }

      let ownerKind: "owner-binding" | "owner-local" | "environment-read";
      let ownerName: string | undefined;
      let ownerSlot: string | undefined;

      if (actualOwner.type === "Identifier" && typeof actualOwner.name === "string") {
        if (creation.ownerKind === "environment-read") return undefined;
        ownerName = actualOwner.name;
        ownerKind = creation.ownerKind;
      } else if (actualOwner.type === "CallExpression") {
        if (creation.ownerKind !== "environment-read") return undefined;
        const ownerCallee = actualOwner.callee as
          | {
              readonly type?: unknown;
              readonly object?: unknown;
              readonly property?: unknown;
              readonly computed?: unknown;
            }
          | undefined;
        const ownerSlotAccess = ownerCallee?.object as
          | {
              readonly type?: unknown;
              readonly property?: unknown;
              readonly computed?: unknown;
            }
          | undefined;
        const ownerSlotToken = ownerSlotAccess?.property as
          | { readonly type?: unknown; readonly value?: unknown }
          | undefined;
        const ownerReadArgs = Array.isArray(actualOwner.arguments)
          ? actualOwner.arguments
          : undefined;

        ownerSlot =
          ownerSlotToken?.type === "Literal" && typeof ownerSlotToken.value === "string"
            ? ownerSlotToken.value
            : undefined;

        if (
          ownerCallee?.type !== "MemberExpression" ||
          ownerCallee.computed === true ||
          (ownerCallee.property as { readonly name?: unknown } | undefined)?.name !== "read" ||
          ownerSlotAccess?.type !== "MemberExpression" ||
          ownerSlotAccess.computed !== true ||
          ownerReadArgs?.length !== 0 ||
          ownerSlot !== `${creation.componentPreservation}/owner`
        )
          return undefined;

        ownerKind = "environment-read";
      } else {
        return undefined;
      }

      functionCreations.push(
        Object.freeze({
          siteId: creation.siteId,
          discriminator: creation.discriminator,
          componentPreservation: creation.componentPreservation,
          sourceSpan: Object.freeze({ ...creation.sourceSpan }),
          role: creation.role,
          placement: creation.placement,
          functionKind: functionKind as
            | "FunctionDeclaration"
            | "FunctionExpression"
            | "ArrowFunctionExpression",
          callableKind,
          ...(callableName === undefined ? {} : { callableName }),
          ...(creation.functionName === undefined ? {} : { functionName: creation.functionName }),
          ownerKind,
          ...(ownerName === undefined ? {} : { ownerName }),
          ...(ownerSlot === undefined ? {} : { ownerSlot }),
        }),
      );
    }

    for (const manifest of useShape.functionCreationManifests) {
      const componentSourceSpan = (
        manifest.componentSource as {
          readonly span?: { readonly start: number; readonly end: number };
        }
      ).span;

      if (
        !componentSourceSpan ||
        !validUtf16Span(captured.normalizedSource, componentSourceSpan) ||
        functionCreationManifestSourceSpans.has(manifest.componentPreservation)
      )
        return undefined;

      functionCreationManifestSourceSpans.set(
        manifest.componentPreservation,
        Object.freeze({ ...componentSourceSpan }),
      );
      const expectedIds = functionCreations
        .filter((creation) => creation.componentPreservation === manifest.componentPreservation)
        .map((creation) => creation.siteId);

      if (JSON.stringify(expectedIds) !== JSON.stringify(manifest.siteIds)) return undefined;
      functionCreationManifests.push(
        Object.freeze({
          componentPreservation: manifest.componentPreservation,
          siteIds: Object.freeze([...manifest.siteIds]),
        }),
      );
    }

    if (
      functionCreations.some(
        (creation) =>
          !functionCreationManifests.some(
            (manifest) => manifest.componentPreservation === creation.componentPreservation,
          ),
      )
    )
      return undefined;

    if (typeof factoryCode !== "string") return undefined;
    const actualFactory = useShape.actualFactory as {
      readonly id?: unknown;
      readonly params?: unknown;
    };
    const actualFactoryParameters = Array.isArray(actualFactory.params) ? actualFactory.params : [];
    const factoryId = actualFactory.id as
      | { readonly type?: unknown; readonly name?: unknown }
      | undefined;
    const factoryName =
      useShape.factoryBoundary?.factoryName ??
      (factoryId?.type === "Identifier" && typeof factoryId.name === "string"
        ? factoryId.name
        : undefined);
    const factoryPort = actualFactoryParameters[1] as
      | { readonly type?: unknown; readonly name?: unknown }
      | undefined;
    const factoryPortName =
      useShape.factoryBoundary?.portName ??
      (factoryPort?.type === "Identifier" && typeof factoryPort.name === "string"
        ? factoryPort.name
        : undefined);

    if (!factoryName || !factoryPortName) return undefined;
    const parsedCreations = readFinalManagedFunctionCreations(
      captured.filename,
      factoryCode,
      factoryName,
      factoryPortName,
      functionCreations,
      functionCreationManifests,
    );

    if (
      !parsedCreations ||
      parsedCreations.creations.length !== functionCreations.length ||
      parsedCreations.manifests.length !== functionCreationManifests.length
    )
      return undefined;

    const parsedCreationsById = new Map(
      parsedCreations.creations.map((creation) => [creation.siteId, creation] as const),
    );
    const emittedFunctionCreations: NonNullable<
      typeof nativeUseShape
    >["functionCreations"][number][] = [];

    for (const creation of functionCreations) {
      const parsed = parsedCreationsById.get(creation.siteId);

      if (!parsed) return undefined;
      emittedFunctionCreations.push(
        Object.freeze({
          ...creation,
          emittedOperationSpan: Object.freeze({ ...parsed.operationSpan }),
          emittedSiteIdTokenSpan: Object.freeze({ ...parsed.siteIdTokenSpan }),
          emittedFunctionSpan: Object.freeze({ ...parsed.functionSpan }),
          emittedCoordinateUnit: "utf8-byte" as const,
        }),
      );
    }

    const parsedManifestsByPreservation = new Map(
      parsedCreations.manifests.map(
        (manifest) => [manifest.componentPreservation, manifest] as const,
      ),
    );
    const emittedFunctionCreationManifests: NonNullable<
      typeof nativeUseShape
    >["functionCreationManifests"][number][] = [];

    for (const manifest of functionCreationManifests) {
      const parsed = parsedManifestsByPreservation.get(manifest.componentPreservation);
      const sourceSpan = functionCreationManifestSourceSpans.get(manifest.componentPreservation);

      if (!parsed || !sourceSpan) return undefined;
      emittedFunctionCreationManifests.push(
        Object.freeze({
          ...manifest,
          sourceSpan: Object.freeze({ ...sourceSpan }),
          rebindName: parsed.rebindName,
          compatibleOptionsSpan: Object.freeze({ ...parsed.compatibleOptionsSpan }),
          manifestPropertySpan: Object.freeze({ ...parsed.manifestPropertySpan }),
          siteIdsSpan: Object.freeze({ ...parsed.siteIdsSpan }),
          emittedSiteIdTokenSpans: Object.freeze(
            parsed.siteIdTokenSpans.map((span) => Object.freeze({ ...span })),
          ),
          emittedCoordinateUnit: "utf8-byte" as const,
        }),
      );
    }

    if (useShape.qualifiedCalls.length > 0) {
      const attemptId = useShape.nativeSites[0]?.assetAttemptId;

      if (
        typeof factoryCode !== "string" ||
        !attemptId ||
        useShape.nativeSites.some((site) => site.assetAttemptId !== attemptId)
      )
        return undefined;

      const expectedEdges: FinalManagedQualifiedNativeUseCallInput[] = [];

      for (const edge of useShape.qualifiedCalls) {
        const caller = useShape.callableEntries.find(
          (entry) => entry.actualSource === edge.actualCaller,
        );
        const callee = useShape.callableEntries.find(
          (entry) => entry.actualSource === edge.actualCallee,
        );

        if (
          !caller ||
          !callee ||
          !validUtf16Span(captured.normalizedSource, edge.callSpan) ||
          !validUtf16Span(captured.normalizedSource, edge.callerSpan) ||
          !validUtf16Span(captured.normalizedSource, edge.calleeSpan) ||
          managedNativeUseSiteIdForSourceSite(
            captured.filename,
            edge.callSpan,
            `qualified-child:${edge.calleeName}:${edge.calleeSpan.start}:${edge.calleeSpan.end}`,
            attemptId,
          ) !== edge.edgeId ||
          caller.name !== edge.callerName ||
          callee.name !== edge.calleeName ||
          edge.receiverKind !== "none" ||
          (edge.actualCall as { readonly kind?: unknown }).kind !== "call" ||
          (edge.actualGeneratedWrapper as { readonly type?: unknown }).type !== "CallExpression"
        )
          return undefined;

        expectedEdges.push(
          Object.freeze({
            edgeId: edge.edgeId,
            portName: edge.portName,
            parentSpanName: edge.parentSpanName,
            callerName: caller.name,
            calleeName: callee.name,
          }),
        );
      }

      const parsedEdges = readFinalManagedQualifiedNativeUseCalls(
        captured.filename,
        factoryCode,
        expectedEdges,
      );

      if (!parsedEdges || parsedEdges.length !== useShape.qualifiedCalls.length) return undefined;

      for (let index = 0; index < useShape.qualifiedCalls.length; index++) {
        const edge = useShape.qualifiedCalls[index]!;
        const parsed = parsedEdges[index]!;
        const caller = useShape.callableEntries.find(
          (entry) => entry.actualSource === edge.actualCaller,
        )!;
        const callee = useShape.callableEntries.find(
          (entry) => entry.actualSource === edge.actualCallee,
        )!;
        const callerSpan = (
          caller.actualSource as {
            readonly span?: { readonly start?: unknown; readonly end?: unknown };
          }
        ).span;
        const calleeSpan = (
          callee.actualSource as {
            readonly span?: { readonly start?: unknown; readonly end?: unknown };
          }
        ).span;

        if (
          !callerSpan ||
          !calleeSpan ||
          !Number.isSafeInteger(callerSpan.start) ||
          !Number.isSafeInteger(callerSpan.end) ||
          !Number.isSafeInteger(calleeSpan.start) ||
          !Number.isSafeInteger(calleeSpan.end)
        )
          return undefined;

        qualifiedCalls.push(
          Object.freeze({
            edgeId: edge.edgeId,
            portName: edge.portName,
            parentSpanName: edge.parentSpanName,
            callerName: caller.name,
            calleeName: callee.name,
            callSpan: Object.freeze({ ...edge.callSpan }),
            callerSpan: Object.freeze({
              start: callerSpan.start as number,
              end: callerSpan.end as number,
            }),
            calleeSpan: Object.freeze({
              start: calleeSpan.start as number,
              end: calleeSpan.end as number,
            }),
            wrapperSpan: parsed.wrapperSpan,
            markerSpan: parsed.markerSpan,
            invocationSpan: parsed.invocationSpan,
            callerFunctionSpan: parsed.callerFunctionSpan,
            calleeFunctionSpan: parsed.calleeFunctionSpan,
            emittedCoordinateUnit: "utf8-byte",
          }),
        );
      }
    } else if (typeof factoryCode === "string") {
      const parsedEdges = readFinalManagedQualifiedNativeUseCalls(
        captured.filename,
        factoryCode,
        [],
      );

      if (!parsedEdges) return undefined;
    }

    nativeUseShape = Object.freeze({
      factoryType: (useShape.actualFactory as { readonly type: string }).type,
      ...(useShape.factoryBoundary && factoryBoundary
        ? {
            factoryBoundary: Object.freeze({
              factoryName: useShape.factoryBoundary.factoryName,
              portName: useShape.factoryBoundary.portName,
              spanName: useShape.factoryBoundary.spanName,
              functionSpan: Object.freeze({ ...factoryBoundary.functionSpan }),
              enterCallSpan: Object.freeze({ ...factoryBoundary.enterCallSpan }),
              leaveCallSpan: Object.freeze({ ...factoryBoundary.leaveCallSpan }),
            }),
          }
        : {}),
      nativeSites: Object.freeze(nativeSites),
      callables: Object.freeze(callables),
      capturesAndCalls: Object.freeze(capturesAndCalls),
      qualifiedCalls: Object.freeze(qualifiedCalls),
      functionCreations: Object.freeze(emittedFunctionCreations),
      functionCreationManifests: Object.freeze(emittedFunctionCreationManifests),
      complete: useShape.complete,
      unprovedReasons: Object.freeze([...useShape.unprovedReasons]),
    });
  }

  return Object.freeze({
    filename: captured.filename,
    optionsEncoding: captured.optionsEncoding,
    optionsComparisonEncoding: captured.optionsComparisonEncoding,
    compileResultEncoding: captured.compileResultEncoding,
    compileResultComparisonEncoding: captured.compileResultComparisonEncoding,
    authoredSource: captured.authoredSource,
    normalizedSource: captured.normalizedSource,
    emittedCode: captured.emittedCode,
    emittedMapPresent,
    ...(captured.emittedMapEncoding === undefined
      ? {}
      : { emittedMapEncoding: captured.emittedMapEncoding }),
    ...(map ? { emittedMapBytes: map.bytes, emittedMapFields: map.fields } : {}),
    ...(captured.actualCompileResult.compatible?.factoryCode === undefined
      ? {}
      : { compatibleFactoryCode: captured.actualCompileResult.compatible.factoryCode }),
    ...(nativeUseShape ? { nativeUseShape } : {}),
  });
}

/** Read only Compiler-authenticated function creation sites from an original emission. */
export function readEmittedManagedFunctionCreationReferences(
  actualAnalysis: ModuleAnalysis,
  actualCompileResult: CompileResult,
  assetAttemptId: string,
): ManagedFunctionCreationReferenceEvidence | undefined {
  if (!validManagedAttemptId(assetAttemptId)) return undefined;
  const captured = readEmittedAnalysisReferenceSource(actualAnalysis, actualCompileResult);

  if (!captured || captured.options.assetAttemptId !== assetAttemptId) return undefined;
  const factoryCode = actualCompileResult.compatible?.factoryCode;

  if (typeof factoryCode !== "string") return undefined;

  const sourceShape = captured.useShape;

  if (!sourceShape || !sourceShape.complete || sourceShape.unprovedReasons.length > 0)
    return Object.freeze({
      kind: "unproved",
      filename: captured.filename,
      reasons: Object.freeze(
        sourceShape
          ? [...sourceShape.unprovedReasons]
          : ["The original compatible emission has no compiler-owned generated-use shape."],
      ),
    });

  const emission = snapshotEmittedAnalysisReference(captured, assetAttemptId);
  const shape = emission?.nativeUseShape;

  if (!emission || emission.compatibleFactoryCode !== factoryCode || !shape) return undefined;

  if (!shape.complete || shape.unprovedReasons.length > 0)
    return Object.freeze({
      kind: "unproved",
      filename: captured.filename,
      reasons: Object.freeze([...shape.unprovedReasons]),
    });

  const boundary = shape.factoryBoundary;

  if (!boundary?.factoryName || !boundary.portName) return undefined;
  return Object.freeze({
    kind: "complete",
    filename: captured.filename,
    factoryCode,
    factoryName: boundary.factoryName,
    factoryPortName: boundary.portName,
    functionCreations: shape.functionCreations,
    functionCreationManifests: shape.functionCreationManifests,
  });
}

function snapshotCompilerMap(
  value: unknown,
): { readonly bytes: Uint8Array; readonly fields: Readonly<Record<string, unknown>> } | undefined {
  let text: string | undefined;

  try {
    text =
      typeof value === "string"
        ? value
        : typeof value === "object" && value !== null
          ? JSON.stringify(value)
          : undefined;
  } catch {
    return undefined;
  }

  if (text === undefined) return undefined;
  const document = parseStrictJsonDocument(text);
  const fields = document ? snapshotJsonRecord(document.value) : undefined;

  return fields ? Object.freeze({ bytes: new TextEncoder().encode(text), fields }) : undefined;
}

function snapshotManagedWorkerSourceMap(
  input: ManagedWorkerSourceMapInput,
): ManagedWorkerSourceMapSnapshot | undefined {
  if (
    !input ||
    !input.resourceOriginKey ||
    typeof input.actualOutputResource !== "object" ||
    input.actualOutputResource === null ||
    !input.artifactPath ||
    !input.url ||
    !(input.bytes instanceof Uint8Array) ||
    typeof input.actualMapProducer !== "object" ||
    input.actualMapProducer === null ||
    typeof input.actualMapArtifact !== "object" ||
    input.actualMapArtifact === null ||
    !Array.isArray(input.sourceBindings)
  )
    return undefined;

  let document: StrictJsonDocument | undefined;
  let text: string;

  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(input.bytes);
    if (!sameBytes(new TextEncoder().encode(text), input.bytes)) return undefined;
    document = parseStrictJsonDocument(text);
  } catch {
    return undefined;
  }

  if (!document) return undefined;

  const parsedFields = snapshotJsonRecord(document.value);
  const suppliedFields = snapshotJsonRecord(input.fields);

  if (!parsedFields || !suppliedFields || !sameManagedSnapshotData(parsedFields, suppliedFields))
    return undefined;

  const sources = parsedFields.sources;
  const contents = parsedFields.sourcesContent;

  if (
    !Array.isArray(sources) ||
    !Array.isArray(parsedFields.names) ||
    typeof parsedFields.mappings !== "string" ||
    parsedFields.version !== 3 ||
    input.sourceBindings.length !== sources.length ||
    (contents !== undefined && (!Array.isArray(contents) || contents.length !== sources.length))
  )
    return undefined;

  const bindingIndices = new Set<number>();
  const sourceBindings: ManagedWorkerSourceMapSnapshot["sourceBindings"][number][] = [];

  for (const binding of input.sourceBindings) {
    if (
      !binding ||
      !Number.isSafeInteger(binding.index) ||
      binding.index < 0 ||
      binding.index >= sources.length ||
      bindingIndices.has(binding.index) ||
      !binding.sourceOriginKey ||
      !binding.producerKind ||
      !binding.filename ||
      typeof binding.sourcePath !== "string" ||
      binding.sourcePath !== sources[binding.index] ||
      typeof binding.actualSourceProducer !== "object" ||
      binding.actualSourceProducer === null ||
      (binding.sourceKind !== "authored-source" &&
        binding.sourceKind !== "normalized-source" &&
        binding.sourceKind !== "emitted-code" &&
        binding.sourceKind !== "producer-source") ||
      (Array.isArray(contents)
        ? binding.sourceText !== contents[binding.index]
        : binding.sourceText !== undefined)
    )
      return undefined;

    bindingIndices.add(binding.index);
    sourceBindings.push(
      Object.freeze({
        index: binding.index,
        sourceOriginKey: binding.sourceOriginKey,
        sourceKind: binding.sourceKind,
        producerKind: binding.producerKind,
        filename: binding.filename,
        sourcePath: binding.sourcePath,
        ...(binding.sourceText === undefined ? {} : { sourceText: binding.sourceText }),
      }),
    );
  }

  const fieldReferences = snapshotManagedWorkerSourceMapFieldReferences(
    input.fieldReferences ?? [],
    input,
    document,
    parsedFields,
    sourceBindings,
  );

  if (!fieldReferences) return undefined;

  const rawReferenceSites = snapshotResourceReferenceSites(
    input.rawReferenceSites ?? [],
    input.bytes.length,
    text,
  );
  const servedReferenceSites = snapshotResourceReferenceSites(
    input.servedReferenceSites ?? [],
    input.bytes.length,
    text,
  );

  if (!rawReferenceSites || !servedReferenceSites) return undefined;

  if (
    !validByteReferenceSites(rawReferenceSites, input.bytes, document) ||
    !validByteReferenceSites(servedReferenceSites, input.bytes, document)
  )
    return undefined;

  for (const site of [...rawReferenceSites, ...servedReferenceSites]) {
    if (
      site.syntaxKind !== "json-string" ||
      (site.jsonPath?.[0] !== "file" && site.jsonPath?.[0] !== "sources")
    )
      continue;

    const row = fieldReferences.find(
      (reference) =>
        sameJsonPath(reference.jsonPath, site.jsonPath!) &&
        reference.tokenSpan.start === site.span.start &&
        reference.tokenSpan.end === site.span.end &&
        reference.decodedValue === site.decodedValue &&
        reference.resourceOriginKey === site.resourceOriginKey,
    );

    if (!row) return undefined;
  }

  return Object.freeze({
    resourceOriginKey: input.resourceOriginKey,
    artifactPath: input.artifactPath,
    url: input.url,
    bytes: new Uint8Array(input.bytes),
    fields: parsedFields,
    sourceBindings: Object.freeze(sourceBindings),
    fieldReferences,
    ...(rawReferenceSites.length ? { rawReferenceSites } : {}),
    ...(servedReferenceSites.length ? { servedReferenceSites } : {}),
  });
}

function snapshotManagedWorkerSourceMapFieldReferences(
  references: readonly ManagedWorkerSourceMapFieldReferenceInput[],
  input: ManagedWorkerSourceMapInput,
  document: StrictJsonDocument,
  fields: Readonly<Record<string, unknown>>,
  sourceBindings: ManagedWorkerSourceMapSnapshot["sourceBindings"],
): readonly ManagedWorkerSourceMapFieldReferenceSnapshot[] | undefined {
  if (!Array.isArray(references)) return undefined;
  const keys = new Set<string>();
  const spans: { readonly start: number; readonly end: number }[] = [];
  const result: ManagedWorkerSourceMapFieldReferenceSnapshot[] = [];

  for (const reference of references) {
    if (
      !reference ||
      !Array.isArray(reference.jsonPath) ||
      reference.actualMapProducer !== input.actualMapProducer ||
      reference.actualMapArtifact !== input.actualMapArtifact ||
      typeof reference.decodedValue !== "string" ||
      !validSpanBounds(reference.tokenSpan, input.bytes.length)
    )
      return undefined;

    const token = document.strings.filter(
      (candidate) =>
        sameJsonPath(candidate.path, reference.jsonPath) &&
        candidate.start === reference.tokenSpan.start &&
        candidate.end === reference.tokenSpan.end &&
        candidate.value === reference.decodedValue,
    );

    if (token.length !== 1) return undefined;

    let fieldKind: ManagedWorkerSourceMapFieldReferenceSnapshot["fieldKind"];
    let index: number | undefined;
    let resourceOriginKey: string;

    if (sameJsonPath(reference.jsonPath, ["file"])) {
      if (
        typeof fields.file !== "string" ||
        fields.file !== reference.decodedValue ||
        reference.origin.kind !== "generated-output" ||
        reference.origin.actualOutputResource !== input.actualOutputResource ||
        reference.origin.resourceOriginKey !== input.resourceOriginKey
      )
        return undefined;

      fieldKind = "file";
      resourceOriginKey = reference.origin.resourceOriginKey;
    } else if (
      reference.jsonPath[0] === "sources" &&
      reference.jsonPath.length === 2 &&
      Number.isSafeInteger(reference.jsonPath[1]) &&
      typeof reference.jsonPath[1] === "number"
    ) {
      index = reference.jsonPath[1];
      const binding = sourceBindings.find((candidate) => candidate.index === index);

      if (
        !binding ||
        !Array.isArray(fields.sources) ||
        fields.sources[index] !== reference.decodedValue ||
        reference.origin.kind !== "source" ||
        reference.origin.index !== index ||
        reference.origin.actualSourceProducer == null ||
        reference.origin.sourceOriginKey !== binding.sourceOriginKey
      )
        return undefined;

      const inputBinding = input.sourceBindings.find((candidate) => candidate.index === index);

      if (
        !inputBinding ||
        inputBinding.actualSourceProducer !== reference.origin.actualSourceProducer
      )
        return undefined;

      fieldKind = "source";
      resourceOriginKey = reference.origin.sourceOriginKey;
    } else {
      return undefined;
    }

    const key = `${fieldKind}\n${index ?? ""}\n${resourceOriginKey}`;

    if (
      keys.has(key) ||
      spans.some(
        (span) => reference.tokenSpan.start < span.end && span.start < reference.tokenSpan.end,
      )
    )
      return undefined;

    keys.add(key);
    spans.push(reference.tokenSpan);
    result.push(
      Object.freeze({
        jsonPath: Object.freeze([...reference.jsonPath]),
        tokenSpan: Object.freeze({
          start: reference.tokenSpan.start,
          end: reference.tokenSpan.end,
        }),
        decodedValue: reference.decodedValue,
        fieldKind,
        ...(index === undefined ? {} : { index }),
        resourceOriginKey,
      }),
    );
  }

  return Object.freeze(result);
}

function snapshotResourceReferenceSitesForBytes(
  sites: readonly ManagedWorkerResourceReferenceSite[],
  bytes: Uint8Array,
): readonly ManagedWorkerResourceReferenceSite[] | undefined {
  const hasUtf16 = sites.some((site) => site.sourceCoordinateUnit === "utf16");
  let source: string | undefined;

  if (hasUtf16) {
    try {
      source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (!sameBytes(new TextEncoder().encode(source), bytes)) return undefined;
    } catch {
      return undefined;
    }
  }

  return snapshotResourceReferenceSites(sites, bytes.length, source);
}

function snapshotResourceReferenceSites(
  sites: readonly ManagedWorkerResourceReferenceSite[],
  byteLength: number,
  utf16Source?: string,
): readonly ManagedWorkerResourceReferenceSite[] | undefined {
  const keys = new Set<string>();
  const result: ManagedWorkerResourceReferenceSite[] = [];

  for (const site of sites) {
    const key = `${site.declarationKey}\n${site.role}\n${site.resourceOriginKey}`;

    if (
      !site.declarationKey ||
      !site.role ||
      !site.resourceOriginKey ||
      typeof site.decodedValue !== "string" ||
      !site.producerKind ||
      !site.producerFilename ||
      !validSpanBounds(site.producerSpan, Number.MAX_SAFE_INTEGER) ||
      (site.syntaxKind !== "js-string-literal" &&
        site.syntaxKind !== "js-import-specifier" &&
        site.syntaxKind !== "json-string" &&
        site.syntaxKind !== "css-url") ||
      (site.sourceCoordinateUnit !== "byte" && site.sourceCoordinateUnit !== "utf16") ||
      !(site.sourceCoordinateUnit === "byte"
        ? validSpanBounds(site.span, byteLength)
        : utf16Source !== undefined && validUtf16Span(utf16Source, site.span)) ||
      (site.syntaxKind === "js-import-specifier" && !site.importSpan) ||
      (site.syntaxKind !== "js-import-specifier" && site.importSpan !== undefined) ||
      (site.importSpan !== undefined &&
        !(site.sourceCoordinateUnit === "byte"
          ? validSpanBounds(site.importSpan, byteLength)
          : utf16Source !== undefined && validUtf16Span(utf16Source, site.importSpan))) ||
      (site.syntaxKind === "json-string" &&
        (!Array.isArray(site.jsonPath) ||
          site.jsonPath.some((part) => typeof part !== "string" && typeof part !== "number"))) ||
      (site.syntaxKind !== "json-string" && site.jsonPath !== undefined) ||
      keys.has(key)
    )
      return undefined;

    keys.add(key);
    result.push(
      Object.freeze({
        declarationKey: site.declarationKey,
        role: site.role,
        resourceOriginKey: site.resourceOriginKey,
        sourceCoordinateUnit: site.sourceCoordinateUnit,
        span: Object.freeze({ start: site.span.start, end: site.span.end }),
        decodedValue: site.decodedValue,
        producerKind: site.producerKind,
        producerFilename: site.producerFilename,
        producerSpan: Object.freeze({ start: site.producerSpan.start, end: site.producerSpan.end }),
        syntaxKind: site.syntaxKind,
        ...(site.importSpan
          ? {
              importSpan: Object.freeze({ start: site.importSpan.start, end: site.importSpan.end }),
            }
          : {}),
        ...(site.jsonPath ? { jsonPath: Object.freeze([...site.jsonPath]) } : {}),
      }),
    );
  }

  return Object.freeze(result);
}

interface StrictJsonStringToken {
  readonly path: readonly (string | number)[];
  readonly value: string;
  readonly start: number;
  readonly end: number;
  readonly textStart: number;
  readonly textEnd: number;
}

interface StrictJsonDocument {
  readonly value: unknown;
  readonly strings: readonly StrictJsonStringToken[];
}

function parseStrictJsonDocument(source: string): StrictJsonDocument | undefined {
  const byteAt: (number | undefined)[] = [];
  let utf16 = 0;
  let byte = 0;

  byteAt[0] = 0;

  while (utf16 < source.length) {
    const first = source.charCodeAt(utf16);

    if (first >= 0xd800 && first <= 0xdbff) {
      const second = source.charCodeAt(utf16 + 1);

      if (second < 0xdc00 || second > 0xdfff) return undefined;
      byteAt[utf16 + 1] = undefined;
      utf16 += 2;
      byte += 4;
    } else if (first >= 0xdc00 && first <= 0xdfff) {
      return undefined;
    } else {
      utf16 += 1;
      byte += first <= 0x7f ? 1 : first <= 0x7ff ? 2 : 3;
    }

    byteAt[utf16] = byte;
  }

  let index = 0;
  const strings: StrictJsonStringToken[] = [];
  const whitespace = (): void => {
    while (
      source[index] === " " ||
      source[index] === "\t" ||
      source[index] === "\r" ||
      source[index] === "\n"
    )
      index += 1;
  };
  const parseString = (
    path: readonly (string | number)[],
    capture: boolean,
  ): { value: string; start: number; end: number } | undefined => {
    if (source[index] !== '"') return undefined;
    const startUtf16 = index;

    index += 1;

    while (index < source.length) {
      const code = source.charCodeAt(index);

      if (code === 0x22) {
        index += 1;
        let value: unknown;

        try {
          value = JSON.parse(source.slice(startUtf16, index));
        } catch {
          return undefined;
        }

        if (
          typeof value !== "string" ||
          byteAt[startUtf16] === undefined ||
          byteAt[index] === undefined
        )
          return undefined;

        const token = Object.freeze({
          path: Object.freeze([...path]),
          value,
          start: byteAt[startUtf16]!,
          end: byteAt[index]!,
          textStart: startUtf16,
          textEnd: index,
        });

        if (capture) strings.push(token);
        return token;
      }

      if (code < 0x20) return undefined;

      if (code === 0x5c) {
        index += 1;
        const escape = source[index];

        if (escape === "u") {
          if (!/^[0-9a-fA-F]{4}$/u.test(source.slice(index + 1, index + 5))) return undefined;
          index += 5;
        } else if (
          escape === '"' ||
          escape === "\\" ||
          escape === "/" ||
          escape === "b" ||
          escape === "f" ||
          escape === "n" ||
          escape === "r" ||
          escape === "t"
        ) {
          index += 1;
        } else {
          return undefined;
        }
      } else {
        index += code >= 0xd800 && code <= 0xdbff ? 2 : 1;
      }
    }

    return undefined;
  };
  const parseValue = (path: readonly (string | number)[]): unknown | undefined => {
    whitespace();
    const character = source[index];

    if (character === '"') {
      const token = parseString(path, true);

      return token?.value;
    }

    if (character === "{") {
      index += 1;
      whitespace();
      const result: Record<string, unknown> = Object.create(null);
      const keys = new Set<string>();

      if (source[index] === "}") {
        index += 1;
        return Object.freeze(result);
      }

      while (index < source.length) {
        whitespace();
        const keyToken = parseString([], false);

        if (!keyToken || keys.has(keyToken.value)) return undefined;
        keys.add(keyToken.value);
        whitespace();
        if (source[index] !== ":") return undefined;
        index += 1;
        const value = parseValue([...path, keyToken.value]);

        if (value === undefined) return undefined;
        result[keyToken.value] = value;
        whitespace();

        if (source[index] === "}") {
          index += 1;
          return Object.freeze(result);
        }

        if (source[index] !== ",") return undefined;
        index += 1;
      }

      return undefined;
    }

    if (character === "[") {
      index += 1;
      whitespace();
      const result: unknown[] = [];

      if (source[index] === "]") {
        index += 1;
        return Object.freeze(result);
      }

      while (index < source.length) {
        const value = parseValue([...path, result.length]);

        if (value === undefined) return undefined;
        result.push(value);
        whitespace();

        if (source[index] === "]") {
          index += 1;
          return Object.freeze(result);
        }

        if (source[index] !== ",") return undefined;
        index += 1;
      }

      return undefined;
    }

    for (const [literal, value] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ] as const) {
      if (source.startsWith(literal, index)) {
        index += literal.length;
        return value;
      }
    }

    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/u.exec(source.slice(index));

    if (number) {
      index += number[0].length;
      const parsed = Number(number[0]);

      return Number.isFinite(parsed) ? parsed : undefined;
    }

    return undefined;
  };

  const value = parseValue([]);

  if (value === undefined) return undefined;
  whitespace();
  if (index !== source.length) return undefined;
  return Object.freeze({ value, strings: Object.freeze(strings) });
}

function sameJsonPath(
  left: readonly (string | number)[],
  right: readonly (string | number)[],
): boolean {
  return left.length === right.length && left.every((part, index) => part === right[index]);
}

function snapshotJsonRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const snapshot: Record<string, unknown> = Object.create(null);

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return undefined;
    const child = snapshotJsonValue(descriptor.value);

    if (child === undefined && descriptor.value !== undefined) return undefined;
    snapshot[key] = child;
  }

  return Object.freeze(snapshot);
}

function snapshotJsonValue(value: unknown, active = new WeakSet<object>()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "object" || active.has(value)) return undefined;
  active.add(value);

  if (Array.isArray(value)) {
    const items: unknown[] = [];

    for (const item of value) {
      const child = snapshotJsonValue(item, active);

      if (child === undefined && item !== undefined) return undefined;
      items.push(child);
    }

    active.delete(value);
    return Object.freeze(items);
  }

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const record: Record<string, unknown> = Object.create(null);

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return undefined;
    const child = snapshotJsonValue(descriptor.value, active);

    if (child === undefined && descriptor.value !== undefined) return undefined;
    record[key] = child;
  }

  active.delete(value);
  return Object.freeze(record);
}

function validManagedAttemptId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

function validUtf16Span(
  source: string,
  span: { readonly start: number; readonly end: number },
): boolean {
  return (
    validSpanBounds(span, source.length) &&
    !(
      span.start > 0 &&
      isLowSurrogate(source.charCodeAt(span.start)) &&
      isHighSurrogate(source.charCodeAt(span.start - 1))
    ) &&
    !(
      span.end > 0 &&
      span.end < source.length &&
      isLowSurrogate(source.charCodeAt(span.end)) &&
      isHighSurrogate(source.charCodeAt(span.end - 1))
    )
  );
}

function sourceJsonStringMatches(
  source: string,
  span: { readonly start: number; readonly end: number },
  decodedValue: string,
): boolean {
  if (!validUtf16Span(source, span)) return false;

  try {
    return JSON.parse(source.slice(span.start, span.end)) === decodedValue;
  } catch {
    return false;
  }
}

function isLowSurrogate(value: number): boolean {
  return value >= 0xdc00 && value <= 0xdfff;
}

function isHighSurrogate(value: number): boolean {
  return value >= 0xd800 && value <= 0xdbff;
}

function validSpanBounds(span: unknown, length: number): boolean {
  if (!record(span)) return false;

  const start = span.start;
  const end = span.end;

  if (typeof start !== "number" || typeof end !== "number") return false;

  return (
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= 0 &&
    end > start &&
    end <= length
  );
}

function unprovedCompiledUpdateFacts(
  reasons: readonly CompiledUpdateIssueReason[],
): PrepareCompiledUpdateFactsResult & IssueCompiledUpdateFactsResult {
  return Object.freeze({
    kind: "unproved" as const,
    reasons: Object.freeze([...new Set(reasons)]),
  });
}

function unprovedPreparedFinalBytes(
  message: string,
  filename = "<managed-output>",
): FinalManagedBytesResult {
  const diagnostic: CapabilityDiagnostic = Object.freeze({
    code: "HES-CAPABILITY-RESOLVE",
    severity: "error",
    message,
    filename,
    span: Object.freeze({ start: 0, end: 0 }),
  });

  return Object.freeze({
    kind: "unproved" as const,
    diagnostics: Object.freeze([diagnostic]),
  });
}

function unprovedPreparedPhysicalRuntime(
  message: string,
  filename = "<managed-runtime-entry>",
): PhysicalRuntimeClosureResult {
  const diagnostic: CapabilityDiagnostic = Object.freeze({
    code: "HES-CAPABILITY-RESOLVE",
    severity: "error",
    message,
    filename,
    span: Object.freeze({ start: 0, end: 0 }),
  });

  return Object.freeze({
    kind: "unproved" as const,
    diagnostics: Object.freeze([diagnostic]),
  });
}

function preparedPhysicalRuntimeInput(
  state: PreparedCompiledUpdateFactsState,
  attempt: PreparedCompiledUpdatePhysicalRuntimeAttempt,
) {
  return {
    compilation: state.input.compilation,
    browserResolver: state.input.browserResolver,
    generatedProgram: state.verifiedProgram,
    physicalRuntimeProgram: state.input.physicalRuntimeProgram,
    site: state.site,
    entry: attempt.entry,
    deploymentBase: attempt.deploymentBase,
    outputs: attempt.outputs,
    sourceMaps: attempt.sourceMaps,
  };
}

/** @internal Match the original selection only. This does not certify any final bytes. */
export function sameManagedFinalBytesSelection(
  request: Pick<IssueCompiledUpdateFactsInput, "finalBytesResult" | "entryUrl" | "deploymentBase">,
  expected: {
    readonly result: FinalManagedBytesResult;
    readonly entryUrl: string;
    readonly deploymentBase: string;
  },
): boolean {
  return (
    request.finalBytesResult === expected.result &&
    request.entryUrl === expected.entryUrl &&
    request.deploymentBase === expected.deploymentBase
  );
}

// Rebuild the verifier input from the live request and the two original, consumed attempts.
function currentPreparedFinalBytes(
  state: PreparedCompiledUpdateFactsState,
  request: IssueCompiledUpdateFactsInput,
  physical: PreparedCompiledUpdatePhysicalRuntimeAttempt,
  attempt: PreparedCompiledUpdateFinalBytesAttempt,
): FinalManagedBytesResult | undefined {
  try {
    if (
      !sameManagedFinalBytesSelection(request, attempt) ||
      attempt.result.kind !== "analyzed" ||
      physical.result !== request.physicalRuntimeResult ||
      attempt.physicalRuntimeResult !== physical.result ||
      physical.deploymentBase !== request.deploymentBase ||
      attempt.runtimeReferenceFingerprint !==
        preparedRuntimeReferenceFingerprint(attempt.runtimeReference) ||
      !sameFinalManagedSourceMapRows(physical.sourceMaps, attempt.sourceMaps)
    )
      return undefined;

    const reference = selectedRuntimeReference(attempt.runtimeReference, physical.result);
    const current =
      reference && preparedFinalManagedBytesInput(state, request, physical, reference);

    if (
      !current ||
      current.guardCohorts !== attempt.guardCohorts ||
      !sameFinalManagedByteRows(current.outputs, attempt.outputs) ||
      !sameFinalManagedByteRows(current.physicalOutputs, attempt.physicalOutputs)
    )
      return undefined;

    return readCurrentManagedFinalBytesResult(attempt.result, current);
  } catch {
    return undefined;
  }
}

function preparedFinalManagedBytesInput(
  state: PreparedCompiledUpdateFactsState,
  input: Pick<
    AnalyzePreparedCompiledUpdateFinalBytesInput,
    "entryUrl" | "deploymentBase" | "outputs"
  >,
  physicalAttempt: PreparedCompiledUpdatePhysicalRuntimeAttempt,
  runtimeReference: RuntimeClosureReference,
) {
  const outputs = orderedManagedCandidateOutputs(
    input.outputs,
    physicalAttempt.outputs,
    state.routeGuardCohorts,
  );

  if (!outputs) return undefined;

  return {
    compilation: state.input.compilation,
    browserResolver: state.input.browserResolver,
    generatedProgram: state.verifiedProgram,
    physicalRuntimeProgram: state.input.physicalRuntimeProgram,
    site: state.site,
    entryUrl: input.entryUrl,
    deploymentBase: input.deploymentBase,
    outputs,
    physicalOutputs: physicalAttempt.outputs,
    sourceMaps: physicalAttempt.sourceMaps,
    physicalRuntimeResult: physicalAttempt.result,
    guardCohorts: state.routeGuardCohorts,
    runtimeReference,
  };
}

function orderedManagedCandidateOutputs(
  supplied: readonly FinalManagedByteRow[],
  physicalOutputs: readonly FinalManagedByteRow[],
  guardCohorts: readonly ManagedRouteGuardCohortInput[],
): readonly FinalManagedByteRow[] | undefined {
  if (!Array.isArray(supplied) || !Array.isArray(physicalOutputs) || !Array.isArray(guardCohorts))
    return undefined;

  const suppliedByPath = new Map<string, FinalManagedByteRow>();

  for (const row of supplied) {
    const key = row && artifactPathKey(row.artifactPath);

    if (!key || !(row.bytes instanceof Uint8Array) || suppliedByPath.has(key)) return undefined;
    suppliedByPath.set(key, row);
  }

  const retained = new Set<string>();
  const ordered: FinalManagedByteRow[] = [];

  for (const row of physicalOutputs) {
    const key = row && artifactPathKey(row.artifactPath);
    const candidate = key ? suppliedByPath.get(key) : undefined;

    if (
      !key ||
      !candidate ||
      !(row.bytes instanceof Uint8Array) ||
      candidate.artifactPath !== row.artifactPath ||
      candidate.moduleUrl !== row.moduleUrl ||
      !sameBytes(candidate.bytes, row.bytes) ||
      retained.has(key)
    )
      return undefined;

    retained.add(key);
    ordered.push(row);
  }

  for (const cohort of guardCohorts) {
    for (const output of cohort.outputs) {
      const javascript = isManagedJavaScriptMediaType(output.mediaType);

      if (output.kind === "sourcemap" || !javascript) continue;
      if (output.kind !== "entry-point" && output.kind !== "chunk") return undefined;

      const key = artifactPathKey(output.artifactPath);
      const outputUrlKey = artifactPathKey(output.outputUrl);
      const candidate = key ? suppliedByPath.get(key) : undefined;

      if (
        !key ||
        outputUrlKey !== key ||
        !candidate ||
        candidate.artifactPath !== output.artifactPath ||
        !(output.bytes instanceof Uint8Array) ||
        !sameBytes(candidate.bytes, output.bytes) ||
        retained.has(key)
      )
        return undefined;

      retained.add(key);
      ordered.push(candidate);
    }
  }

  return retained.size === suppliedByPath.size ? Object.freeze(ordered) : undefined;
}

function selectedRuntimeReference(
  selection: AnalyzePreparedCompiledUpdateFinalBytesInput["runtimeReference"],
  physicalResult: PhysicalRuntimeClosureResult,
): RuntimeClosureReference | undefined {
  if (!selection || typeof selection !== "object") return undefined;

  if (selection.kind === "initial-build")
    return physicalResult.kind === "complete" ? physicalResult.closure : undefined;

  if (
    selection.kind === "retained-original" &&
    selection.closure &&
    typeof selection.closure === "object"
  )
    return selection.closure;

  return undefined;
}

function preparedRuntimeReferenceFingerprint(
  selection: AnalyzePreparedCompiledUpdateFinalBytesInput["runtimeReference"],
): string | undefined {
  try {
    if (!selection || typeof selection !== "object") return undefined;
    if (selection.kind === "initial-build") return hash({ kind: selection.kind });

    if (
      selection.kind === "retained-original" &&
      selection.closure &&
      typeof selection.closure === "object"
    )
      return hash({ kind: selection.kind, closure: selection.closure });

    return undefined;
  } catch {
    return undefined;
  }
}

function sameFinalManagedByteRows(
  left: readonly FinalManagedByteRow[],
  right: readonly FinalManagedByteRow[],
): boolean {
  return (
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((row, index) => {
      const other = right[index];

      return Boolean(
        row &&
        other &&
        row.artifactPath === other.artifactPath &&
        row.moduleUrl === other.moduleUrl &&
        row.bytes instanceof Uint8Array &&
        other.bytes instanceof Uint8Array &&
        sameBytes(row.bytes, other.bytes),
      );
    })
  );
}

function sameFinalManagedSourceMapRows(
  left: readonly FinalManagedSourceMapRow[],
  right: readonly FinalManagedSourceMapRow[],
): boolean {
  return (
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((row, index) => {
      const other = right[index];

      return Boolean(
        row &&
        other &&
        row.artifactPath === other.artifactPath &&
        row.moduleUrl === other.moduleUrl &&
        row.bytes instanceof Uint8Array &&
        other.bytes instanceof Uint8Array &&
        sameBytes(row.bytes, other.bytes),
      );
    })
  );
}

function samePhysicalRuntimeEntry(
  left: AnalyzePreparedCompiledUpdatePhysicalRuntimeInput["entry"],
  right: AnalyzePreparedCompiledUpdatePhysicalRuntimeInput["entry"],
): boolean {
  return left.artifactPath === right.artifactPath && left.moduleUrl === right.moduleUrl;
}

function preparedCompiledUpdateFactsCurrent(state: PreparedCompiledUpdateFactsState): boolean {
  const { input } = state;
  const typing = issuedProjectTypingEvidence(input.compilation);
  const resolution = readBrowserCompilationResolution(input.compilation, input.browserResolver);
  const entries = actualProjectCompilationEntries(input.compilation);
  const styleFingerprint = styleInputFingerprint(input.style);

  if (
    input.startupEmission !== state.startupEmission ||
    checkedStartupProgram(input) !== state.verifiedProgram ||
    typing !== state.typing ||
    !resolution ||
    !sameBrowserCompilationResolution(resolution, state.resolverSnapshot) ||
    generatedManagedProgramFingerprint(input.generatedProgram) !==
      state.generatedProgramFingerprint ||
    generatedManagedProgramFingerprint(input.physicalRuntimeProgram) !==
      state.physicalRuntimeProgramFingerprint ||
    !entries ||
    entries.length !== state.moduleFingerprints.length ||
    entries.some(
      ([filename, result], index) =>
        filename !== state.moduleFingerprints[index]?.filename ||
        compileResultFingerprint(result) !== state.moduleFingerprints[index]?.fingerprint,
    ) ||
    input.style.authoredOffset !== state.authoredOffset ||
    input.style.resolution !== input.browserResolver ||
    !styleFingerprint ||
    styleFingerprint !== state.styleFingerprint ||
    !styleBlobRowsCurrent(input.style, state.styleBlobs) ||
    input.route.routeBuild.guards !== state.routeGuardCohorts ||
    routeInputFingerprint(input.route, input.publicFilePaths) !== state.routeFingerprint
  )
    return false;

  if (
    readCurrentManagedRouteGuardCohorts(
      input.compilation,
      input.browserResolver,
      state.site,
      state.routeGuardCohorts,
    ) !== state.routeGuardCohorts
  )
    return false;

  const styleTopologyHash = captureStyleTopologyHash(
    input.style,
    input.compilation,
    state.typing,
    input.browserResolver,
  );
  const compositions = captureRouteCompositionFacts(
    input.route,
    input.assetAttemptId,
    input.style.topology,
    input.compilation,
    state.typing,
    state.compiledFacts,
    input.publicFilePaths,
    input.browserResolver,
  );

  return (
    styleTopologyHash === state.styleTopologyHash &&
    compositions !== undefined &&
    hash(compositions) === hash(state.compositions)
  );
}

function typingQueryCapsulesComplete(typing: SealedProjectTypingEvidence): boolean {
  const capsules = typing.queryCapsules;
  const analyses = new Map(
    typing.browserModuleBindings?.analyses
      .filter((analysis) => analysis.kind === "analyzed")
      .map((analysis) => [analysis.filename, analysis.fingerprint]) ?? [],
  );

  if (
    !capsules ||
    capsules.schema !== 1 ||
    capsules.scope !== "component-props" ||
    analyses.size === 0
  )
    return false;

  const rows = new Map(capsules.modules.map((module) => [module.filename, module]));

  if (rows.size !== capsules.modules.length || rows.size !== typing.modules.length) return false;

  return typing.modules.every((module) => {
    const captured = rows.get(module.filename);

    return Boolean(
      captured &&
      captured.sourceDigest === module.sourceDigest &&
      captured.checkedAnalysisFingerprint === analyses.get(module.filename) &&
      captured.queries.length === module.components.length &&
      captured.queries.every((query, index) => {
        const component = module.components[index];

        return Boolean(
          component &&
          query.canonicalPath.length === component.canonicalPath.length &&
          query.canonicalPath.every(
            (segment, pathIndex) => segment === component.canonicalPath[pathIndex],
          ) &&
          query.canonicalPath.length > 0 &&
          query.canonicalPath.every(
            (segment) => typeof segment === "string" || Number.isSafeInteger(segment),
          ) &&
          ((query.state === "no-parameter" &&
            query.parameterStart === undefined &&
            component.parameterStart === undefined &&
            component.props.kind === "none") ||
            (query.state === "captured" &&
              Number.isSafeInteger(query.parameterStart) &&
              query.parameterStart! >= 0 &&
              query.parameterStart === component.parameterStart &&
              component.props.kind !== "none")) &&
          /^sha256-[0-9a-f]{64}$/u.test(query.resultDigest),
        );
      }),
    );
  });
}

function browserModuleBindingsComplete(evidence: BrowserModuleBindingsEvidence): boolean {
  const completeness = evidence.bindingCompleteness;

  return (
    evidence.proofScope === "browser-module-bindings" &&
    completeness.scope === "browser-module-bindings" &&
    completeness.session === "same-session-current" &&
    completeness.typingInputs === "same-owner-current" &&
    completeness.sdkExecutableInputs === "initial-final-match" &&
    completeness.host === "current-without-delegation-or-late-observation" &&
    completeness.program === "complete-source-inventory" &&
    completeness.roots === "complete-owned-population" &&
    completeness.requestsAndDeclarations === "complete-binding-population" &&
    completeness.executableModules === "complete-package-closure" &&
    completeness.resolver === "complete-same-session-population" &&
    completeness.queryCapsules === "not-captured" &&
    completeness.routeRoles === "not-captured" &&
    completeness.styleRoles === "not-captured"
  );
}

function sameBrowserCompilationResolution(
  left: BrowserCompilationResolutionSnapshot,
  right: BrowserCompilationResolutionSnapshot,
): boolean {
  return hash(left) === hash(right);
}

function sameCompiledProjectPolicy(
  left: CompiledProjectPolicy,
  right: CompiledProjectPolicy,
): boolean {
  return (
    left.allowUnsafeEmbed === right.allowUnsafeEmbed &&
    left.channelDefaults.sendTimeoutMs === right.channelDefaults.sendTimeoutMs &&
    left.channelDefaults.maxPendingSends === right.channelDefaults.maxPendingSends
  );
}

function sameResolvedGeneratedAssets(
  left: ResolvedGeneratedAssets | undefined,
  right: ResolvedGeneratedAssets | undefined,
): boolean {
  if (
    !left ||
    !right ||
    left.moduleCredentials !== right.moduleCredentials ||
    left.credentials !== right.credentials
  )
    return false;

  return left.root.kind === "path"
    ? right.root.kind === "path" && left.root.pathname === right.root.pathname
    : right.root.kind === "url" && left.root.href === right.root.href;
}

function canonicalEntryUrl(entryUrl: string, deploymentBase: string): string | undefined {
  try {
    const base = new URL(deploymentBase);

    if (
      (base.protocol !== "http:" && base.protocol !== "https:") ||
      base.href !== deploymentBase ||
      base.username ||
      base.password ||
      base.search ||
      base.hash
    )
      return undefined;

    const entry = new URL(entryUrl, base);

    if (entry.href !== entryUrl && (entryUrl.startsWith("http:") || entryUrl.startsWith("https:")))
      return undefined;

    return entry.href;
  } catch {
    return undefined;
  }
}

function artifactPathKey(value: string): string | undefined {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.trim() !== value ||
    hasAsciiControlCharacter(value)
  )
    return undefined;

  return value.replaceAll("\\", "/");
}

function hasAsciiControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code <= 0x1f || code === 0x7f) return true;
  }

  return false;
}

function hostAssetRowsFingerprint(
  rows: IssueCompiledUpdateFactsInput["hostedAssets"],
  deploymentBase: string,
  generatedAssets?: ResolvedGeneratedAssets,
): string | undefined {
  if (
    !generatedAssets ||
    !Array.isArray(rows) ||
    !canonicalEntryUrl(deploymentBase, deploymentBase)
  )
    return undefined;

  const paths = new Set<string>();
  const urls = new Set<string>();
  const snapshot: { artifactPath: string; url: string; byteDigest: string }[] = [];

  for (const row of rows) {
    const artifactPath = artifactPathKey(row.artifactPath);
    let url: URL;

    try {
      url = new URL(row.url);
    } catch {
      return undefined;
    }

    if (
      !artifactPath ||
      paths.has(artifactPath) ||
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.href !== row.url ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(row.bytes instanceof Uint8Array)
    )
      return undefined;

    if (generatedAssetUrl(artifactPath, generatedAssets, deploymentBase) !== url.href)
      return undefined;

    paths.add(artifactPath);
    if (urls.has(url.href)) return undefined;
    urls.add(url.href);
    snapshot.push({ artifactPath, url: url.href, byteDigest: hashBytes(row.bytes) });
  }

  return hash(snapshot);
}

async function joinFinalHostAssetRows(
  state: PreparedCompiledUpdateFactsState,
  outputs: readonly FinalManagedByteRow[],
  hostedAssets: IssueCompiledUpdateFactsInput["hostedAssets"],
  deploymentBase: string,
  generatedAssets: ResolvedGeneratedAssets,
): Promise<boolean> {
  try {
    const byPath = new Map<string, IssueCompiledUpdateFactsInput["hostedAssets"][number]>();
    const candidateByPath = new Map<string, FinalManagedByteRow>();

    for (const row of hostedAssets) {
      const key = artifactPathKey(row.artifactPath);

      if (!key || byPath.has(key)) return false;
      byPath.set(key, row);
    }

    for (const output of outputs) {
      const key = artifactPathKey(output.artifactPath);
      const hosted = key ? byPath.get(key) : undefined;
      const outputUrl = canonicalEntryUrl(output.moduleUrl, deploymentBase);

      if (
        !key ||
        candidateByPath.has(key) ||
        !hosted ||
        !outputUrl ||
        new URL(hosted.url).href !== outputUrl ||
        generatedAssetUrl(hosted.artifactPath, generatedAssets, deploymentBase) !== outputUrl ||
        hashBytes(hosted.bytes) !== hashBytes(output.bytes) ||
        !sameBytes(hosted.bytes, output.bytes)
      )
        return false;

      candidateByPath.set(key, output);
    }

    const routeGuardPaths = new Set<string>();

    for (const cohort of state.routeGuardCohorts) {
      for (const output of cohort.outputs) {
        const key = artifactPathKey(output.artifactPath);
        const outputUrlKey = artifactPathKey(output.outputUrl);
        const hosted = key ? byPath.get(key) : undefined;
        const url = key ? generatedAssetUrl(key, generatedAssets, deploymentBase) : undefined;
        const candidate = key ? candidateByPath.get(key) : undefined;
        const javascript = isManagedJavaScriptMediaType(output.mediaType);

        if (
          !key ||
          outputUrlKey !== key ||
          !hosted ||
          routeGuardPaths.has(key) ||
          output.sha256 !== hashBytes(output.bytes).slice("sha256-".length) ||
          javascript !== (candidate !== undefined) ||
          (candidate &&
            (artifactPathKey(candidate.artifactPath) !== key ||
              !sameBytes(candidate.bytes, output.bytes) ||
              canonicalEntryUrl(candidate.moduleUrl, deploymentBase) !== url)) ||
          !url ||
          new URL(hosted.url).href !== url ||
          generatedAssetUrl(hosted.artifactPath, generatedAssets, deploymentBase) !== url ||
          hashBytes(hosted.bytes) !== hashBytes(output.bytes) ||
          !sameBytes(hosted.bytes, output.bytes)
        )
          return false;

        routeGuardPaths.add(key);
      }

      const mapKey = artifactPathKey(cohort.servedMap.url);
      const hostedMap = mapKey ? byPath.get(mapKey) : undefined;
      const mapUrl = mapKey
        ? generatedAssetUrl(mapKey, generatedAssets, deploymentBase)
        : undefined;

      if (
        !mapKey ||
        !hostedMap ||
        routeGuardPaths.has(mapKey) ||
        candidateByPath.has(mapKey) ||
        !mapUrl ||
        new URL(hostedMap.url).href !== mapUrl ||
        generatedAssetUrl(hostedMap.artifactPath, generatedAssets, deploymentBase) !== mapUrl ||
        !sameBytes(hostedMap.bytes, cohort.servedMap.bytes)
      )
        return false;

      routeGuardPaths.add(mapKey);
    }

    for (const [filename, blob] of state.input.style.bundledFiles) {
      const key = artifactPathKey(filename);
      const hosted = key ? byPath.get(key) : undefined;

      if (!key || !hosted || routeGuardPaths.has(key)) return false;

      const bytes = new Uint8Array(await blob.arrayBuffer());

      if (
        !styleBlobRowsCurrent(state.input.style, state.styleBlobs) ||
        generatedAssetUrl(hosted.artifactPath, generatedAssets, deploymentBase) !==
          new URL(hosted.url).href ||
        hashBytes(hosted.bytes) !== hashBytes(bytes) ||
        !sameBytes(hosted.bytes, bytes)
      )
        return false;
    }

    return true;
  } catch {
    return false;
  }
}

function generatedAssetUrl(
  artifactPath: string,
  generatedAssets: ResolvedGeneratedAssets,
  deploymentBase: string,
): string | undefined {
  if (
    !artifactPath.startsWith("/assets/") ||
    artifactPath.endsWith("/") ||
    artifactPath.includes("?") ||
    artifactPath.includes("#") ||
    artifactPath.includes("\\") ||
    hasAsciiControlCharacter(artifactPath)
  )
    return undefined;

  try {
    const logical = new URL(artifactPath, "https://hesperia.invalid");

    if (logical.pathname !== artifactPath) return undefined;

    const deployment = new URL(deploymentBase);
    const root =
      generatedAssets.root.kind === "path"
        ? new URL(generatedAssets.root.pathname, deployment.origin)
        : new URL(generatedAssets.root.href);
    const resolved = new URL(artifactPath.slice(1), root);

    if (!resolved.href.startsWith(root.href) || resolved.search || resolved.hash) return undefined;

    return resolved.href;
  } catch {
    return undefined;
  }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function managedFinalByteRowsMatch(
  finalBytes: Extract<FinalManagedBytesResult, { readonly kind: "analyzed" }>,
  outputs: readonly FinalManagedByteRow[],
  deploymentBase: string,
): boolean {
  const modules = new Map<string, FinalManagedByteRow[]>();

  for (const output of outputs) {
    const key = artifactPathKey(output.artifactPath);

    if (!key) return false;
    const rows = modules.get(key) ?? [];

    rows.push(output);
    modules.set(key, rows);
  }

  return finalBytes.modules.every((module) => {
    const key = artifactPathKey(module.artifactPath);
    const rows = key ? modules.get(key) : undefined;

    return Boolean(
      rows?.length === 1 &&
      canonicalEntryUrl(rows[0]!.moduleUrl, deploymentBase) === module.moduleUrl &&
      hashBytes(rows[0]!.bytes) === module.byteDigest,
    );
  });
}

/**
 * Read the emitted factory cohort for existing reload-only callers.
 *
 * This summary has no route, global-style, final-byte or Host construction inputs, so it always
 * remains reload-only. `prepareCompiledUpdateFacts` and `issueCompiledUpdateFacts` own the complete
 * source and late Host joins.
 */
export function captureCompatibleUpdateSnapshot(
  input: CompatibleUpdateCaptureInput,
): CompatibleUpdateCaptureResult {
  const typing = issuedProjectTypingEvidence(input.compilation);
  const moduleEntries = actualProjectCompilationEntries(input.compilation);
  const normalizedComponentProps = typing ? normalizeSealedComponentProps(typing) : undefined;
  const matchedComponentProps =
    typing && normalizedComponentProps
      ? captureMatchedComponentProps(input.compilation, typing, normalizedComponentProps)
      : undefined;
  const factoryCohort = captureCompatibleUpdateFactoryCohort(
    input,
    typing,
    moduleEntries,
    matchedComponentProps !== undefined,
  );
  const nativeMarkupContexts = issuedNativeMarkupContextEvidence(input.compilation);
  const staticProjectPolicy =
    typing && typing.staticProjectPolicy.kind === "checked"
      ? typing.staticProjectPolicy
      : undefined;
  const reloadOnly = (reason: CompatibleUpdateReloadReason): CompatibleUpdateCaptureResult =>
    Object.freeze({
      kind: "reload-only" as const,
      reason,
      factoryCohort,
      ...(staticProjectPolicy ? { staticProjectPolicy } : {}),
    });

  if (!typing) return reloadOnly("incomplete-evidence");

  if (typing.checkingHasErrors || typing.emissionHasErrors) return reloadOnly("unsafe-evaluation");

  if (
    !typing.checkingResultJoin ||
    !typing.analysisJoin ||
    !typing.modulePopulationJoin ||
    typing.modules.length === 0 ||
    !moduleEntries ||
    typing.modules.length !== moduleEntries.length
  )
    return reloadOnly("incomplete-evidence");

  if (!normalizedComponentProps) return reloadOnly("incomplete-evidence");

  if (!matchedComponentProps) return reloadOnly("incomplete-evidence");

  const missingNonTypeJoin =
    !nativeMarkupContexts ||
    typing.unavailableTypeLocations.some(
      (location) =>
        location === "native-markup-context" ||
        location === "native-binding" ||
        location === "route-role-reference",
    );
  const missingRenderPlanJoin = typing.unavailableTypeLocations.includes(
    "render-plan-preservation",
  );

  if (missingNonTypeJoin || missingRenderPlanJoin) return reloadOnly("incomplete-evidence");

  if (typing.staticProjectPolicy.kind === "unproved") return reloadOnly("project-policy");

  if (
    typing.unavailableTypeLocations.includes("state-value") ||
    [...matchedComponentProps.values()].some(hasUnprovedCompiledProps)
  )
    return reloadOnly("unknown-types");

  return reloadOnly("incomplete-evidence");
}

type ManagedRouteProjectionInput = Pick<CompatibleUpdateRouteInput, "root" | "manifest"> & {
  readonly styleMetadata: Pick<CompatibleUpdateRouteInput["styleMetadata"], "views">;
};

interface GeneratedRouteTable {
  readonly code: string;
  readonly modules: ReadonlyMap<string, string>;
}

export function createManagedRouteTableSource(
  input: ManagedRouteProjectionInput,
  assetAttemptId: string,
  publicFilePaths: readonly string[],
  parent: ModuleResolver,
  generated: ReadonlyMap<string, string>,
):
  | {
      readonly table: GeneratedRouteTable;
      readonly resolver: ModuleResolver;
      readonly checkingFilename: string;
    }
  | undefined {
  const root = resolve(input.root);
  const filename = resolve(root, ".hesperia", "generated", "route-table.js");
  const sites: ManagedRouteImportSite[] = [];
  const rendered = renderManagedRouteTable(
    input,
    filename,
    assetAttemptId,
    publicFilePaths,
    [],
    sites,
  );

  if (
    !rendered ||
    !sites.length ||
    sites.length !== rendered.modules.length ||
    new Set(sites.map((site) => site.siteId)).size !== sites.length ||
    new Set(sites.map((site) => site.specifier)).size !== sites.length
  )
    return undefined;

  const checkingFilename = resolve(root, ".hesperia", "generated", "route-table.ts");

  if (
    [...generated.keys()].some(
      (key) => normalizeFilename(resolve(key)) === normalizeFilename(checkingFilename),
    )
  )
    return undefined;

  const modules = new Map(rendered.modules);
  const table = Object.freeze({ code: rendered.source, modules });

  const current = (): boolean => {
    if (
      resolve(input.root) !== root ||
      modules.size !== rendered.modules.length ||
      ![...modules].every(
        ([specifier, path], index) =>
          specifier === rendered.modules[index]?.[0] && path === rendered.modules[index]?.[1],
      )
    )
      return false;

    const next = renderManagedRouteTable(input, filename, assetAttemptId, publicFilePaths, []);

    return (
      next?.source === table.code &&
      next.modules.length === rendered.modules.length &&
      next.modules.every(
        ([specifier, path], index) =>
          specifier === rendered.modules[index]?.[0] && path === rendered.modules[index]?.[1],
      )
    );
  };

  const sources = new Map(generated);

  sources.set(checkingFilename, table.code);

  const resolver = parent.forkWithGeneratedSources(sources, new Map());

  for (const [specifier, target] of modules) {
    const entry = resolver.resolveGeneratedEntry(checkingFilename, specifier, target);

    if (
      entry.kind !== "resolved" ||
      normalizeFilename(entry.filename) !== normalizeFilename(target) ||
      entry.provenance?.conditionPath.length !== 2 ||
      entry.provenance.conditionPath[0] !== "generated-entry" ||
      entry.provenance.conditionPath[1] !== specifier
    )
      return undefined;
  }

  issueManagedRouteProjection(table, {
    resolver,
    root,
    filename,
    checkingFilename,
    assetAttemptId,
    source: table.code,
    sites: Object.freeze(sites),
    current,
  });

  return Object.freeze({ table, resolver, checkingFilename });
}

export function checkedManagedRouteTableProjection(
  input: Pick<CompatibleUpdateRouteInput, "root" | "manifest" | "styleMetadata" | "routeTable">,
  assetAttemptId: string,
  publicFilePaths: readonly string[],
  guards: readonly Pick<ManagedRouteGuardCohortInput, "routeFilename" | "outputUrl">[],
):
  | { readonly source: string; readonly modules: readonly (readonly [string, string])[] }
  | undefined {
  const rendered = renderManagedRouteTable(
    input,
    input.routeTable.filename,
    assetAttemptId,
    publicFilePaths,
    guards,
  );

  if (
    !rendered ||
    input.routeTable.source !== rendered.source ||
    input.routeTable.modules.size !== rendered.modules.length
  )
    return undefined;

  const actual = [...input.routeTable.modules];

  return actual.length === rendered.modules.length &&
    actual.every(
      ([specifier, filename], index) =>
        specifier === rendered.modules[index]?.[0] &&
        resolve(filename) === rendered.modules[index]?.[1],
    )
    ? rendered
    : undefined;
}

function renderManagedRouteTable(
  input: ManagedRouteProjectionInput,
  issuer: string,
  assetAttemptId: string,
  publicFilePaths: readonly string[],
  guards: readonly Pick<ManagedRouteGuardCohortInput, "routeFilename" | "outputUrl">[],
  sites?: ManagedRouteImportSite[],
):
  | { readonly source: string; readonly modules: readonly (readonly [string, string])[] }
  | undefined {
  if (!validManagedAttemptId(assetAttemptId)) return undefined;

  const root = resolve(input.root);
  const roles = ["page", "layout", "loading", "error", "notFound", "guard"] as const;
  const guardUrls = new Map<string, string>();
  const usedGuards = new Set<string>();

  for (const { routeFilename, outputUrl } of guards) {
    const key = normalizeFilename(resolve(routeFilename));

    if (guardUrls.has(key) || !outputUrl.startsWith("/assets/") || outputUrl.includes("\\"))
      return undefined;

    const segments = outputUrl.slice("/assets/".length).split("/");

    if (segments.some((segment) => !segment || segment === "." || segment === ".."))
      return undefined;

    guardUrls.set(key, outputUrl);
  }

  const moduleIds = new Map<string, string>();
  const modules = new Map<string, string>();
  const nodes: RouteNode[] = [];
  const nodeIds = new Map<RouteNode, string>();
  const visit = (node: RouteNode): void => {
    if (nodeIds.has(node)) return;

    nodeIds.set(node, `node${nodes.length}`);
    nodes.push(node);

    for (const child of node.children) visit(child);
  };

  visit(input.manifest.root);

  const moduleSpecifier = (filename: string): string => {
    const absolute = resolve(filename);
    const existing = moduleIds.get(absolute);

    if (existing) return existing;

    const specifier = `hesperia-route-module:${moduleIds.size}`;

    moduleIds.set(absolute, specifier);
    modules.set(specifier, absolute);

    return specifier;
  };
  let source =
    "type RouteModuleUsePort={enter(actualCallable:Function):object;leave(span:object,end:object):void;reserve(span:object,siteId:string):object;observe(ticket:object,original:Promise<unknown>):void;threw(ticket:object,cause:unknown):void};\nexport function createRouteTable(routeUsePort:RouteModuleUsePort){\n";
  let loaderIndex = 0;

  for (const node of [...nodes].reverse()) {
    const segments = `[${node.segments.map((part) => `{kind:${JSON.stringify(part.kind)},value:${JSON.stringify(part.value)}}`).join(",")}]`;
    const children = `[${node.children.map((child) => nodeIds.get(child)!).join(",")}]`;
    const viewStyles = input.styleMetadata.views.get(node.id);

    source += `const ${nodeIds.get(node)}={id:${JSON.stringify(node.id)},pattern:${JSON.stringify(node.pattern)},segments:${segments},files:{`;

    let separator = "";

    const route = node.files.route && normalizeFilename(resolve(node.files.route));

    for (const role of roles) {
      const filename = role === "guard" ? route && guardUrls.get(route) : node.files[role];

      if (!filename) continue;

      const guard = role === "guard";
      const specifier = guard
        ? "./" + filename.slice("/assets/".length)
        : moduleSpecifier(filename);
      const rootRelative = guard
        ? filename
        : relative(root, resolve(filename)).replaceAll("\\", "/");
      const callable = `__hesperiaRouteLoader${loaderIndex++}`;
      const expression = `import(${JSON.stringify(specifier)})`;

      source +=
        `${separator}${guard ? "guard" : JSON.stringify(role)}:{filename:${JSON.stringify(rootRelative)},load:` +
        `function ${callable}(){const span=routeUsePort.enter(${callable});` +
        'let end:object={kind:"returned"};try{const ticket=routeUsePort.reserve(span,';

      const beforeImport = `);let original:Promise<typeof ${expression}>;try{original=`;
      const start = source.length + JSON.stringify("0".repeat(64)).length + beforeImport.length;
      const siteId = managedNativeUseSiteIdForSourceSite(
        issuer,
        { start, end: start + expression.length },
        specifier,
        assetAttemptId,
      );

      if (!siteId) return undefined;

      sites?.push(
        Object.freeze({
          siteId,
          specifier,
          filename: resolve(filename),
          start: start + "import(".length,
          end: start + expression.length - 1,
        }),
      );

      source +=
        `${JSON.stringify(siteId)}${beforeImport}${expression};` +
        "}catch(cause){try{routeUsePort.threw(ticket,cause);}catch{}throw cause;}" +
        `try{routeUsePort.observe(ticket,original);}catch{}return original${guard ? "" : ".then(module=>module.default)"};` +
        '}catch(cause){end={kind:"threw",cause};throw cause;}' +
        "finally{try{routeUsePort.leave(span,end);}catch{}}}}";
      separator = ",";
    }

    if (route && guardUrls.has(route)) {
      if (usedGuards.has(route)) return undefined;

      usedGuards.add(route);
    }

    source += `},children:${children}${viewStyles ? `,viewStyles:${JSON.stringify(viewStyles)}` : ""}};\n`;
  }

  if (guardUrls.size !== usedGuards.size) return undefined;

  const publicPaths = JSON.stringify([...new Set(publicFilePaths)].sort());

  source += `const routeTable={version:1,root:${nodeIds.get(input.manifest.root)},routes:[${input.manifest.routes.map((node) => nodeIds.get(node)!).join(",")}],publicFilePaths:Object.freeze(${publicPaths})};\nreturn routeTable;\n}\n`;

  const ordered = [...modules];

  return Object.freeze({
    source,
    modules: Object.freeze(
      ordered.map(([specifier, filename]) => Object.freeze([specifier, filename] as const)),
    ),
  });
}

interface RouteNodeLineage {
  readonly node: RouteNode;
  readonly chain: readonly RouteNode[];
}

function routeGuardPopulationMatches(
  input: CompatibleUpdateRouteInput,
  typing: SealedProjectTypingEvidence,
  compilation: ProjectCompilation,
  browserResolver: ModuleResolver,
): boolean {
  const resolution = readBrowserCompilationResolution(compilation, browserResolver);

  if (!resolution) return false;

  const sourceByFilename = new Map<string, RouteSourceModule>();
  const typingSources = new Map<
    string,
    SealedProjectTypingEvidence["environment"]["sourceFiles"][number]
  >();

  for (const source of typing.environment.sourceFiles) {
    const identity = normalizeFilename(resolve(source.filename));

    if (typingSources.has(identity)) return false;
    typingSources.set(identity, source);
  }

  const modules: RouteSourceModule[] = [];

  for (const { filename, source, digest } of resolution.sources) {
    const identity = normalizeFilename(resolve(filename));

    if (sourceByFilename.has(identity) || digest !== hashText(source)) return false;
    const module = Object.freeze({ filename, source });

    sourceByFilename.set(identity, module);
    modules.push(module);
  }

  const routeFiles: string[] = [];
  const pending = [input.manifest.root];

  for (let index = 0; index < pending.length; index++) {
    const node = pending[index]!;

    if (node.files.route) routeFiles.push(node.files.route);
    pending.push(...node.children);
  }

  const expected: { readonly routeFilename: string; readonly artifact: RouteGuardArtifact }[] = [];

  try {
    for (const routeFilename of routeFiles) {
      const source = sourceByFilename.get(normalizeFilename(resolve(routeFilename)));
      const typingSource = typingSources.get(normalizeFilename(resolve(routeFilename)));

      if (
        !source ||
        !typingSource ||
        typingSource.source !== source.source ||
        typingSource.digest !== hashText(source.source)
      )
        return false;

      const routeResolver = browserResolver.forkWithGeneratedSources(new Map(), new Map());
      const analysis = analyzeRouteModule(source.source, {
        filename: source.filename,
        modules,
        resolution: routeResolver,
      });

      if (
        analysis.diagnostics.some((item) => item.severity === "error") ||
        !routeAnalysisResolverMatches(resolution, routeResolver)
      )
        return false;

      if (analysis.artifact)
        expected.push(
          Object.freeze({ routeFilename: source.filename, artifact: analysis.artifact }),
        );
    }
  } catch {
    return false;
  }

  const actual = input.routeBuild.guards;

  if (!Array.isArray(actual) || actual.length !== expected.length) return false;

  for (let index = 0; index < expected.length; index++) {
    const expectedGuard = expected[index]!;
    const actualGuard = actual[index];

    if (
      !actualGuard ||
      normalizeFilename(resolve(actualGuard.routeFilename)) !==
        normalizeFilename(resolve(expectedGuard.routeFilename)) ||
      !sameRouteGuardArtifact(actualGuard.artifact, expectedGuard.artifact)
    )
      return false;
  }

  const current = readBrowserCompilationResolution(compilation, browserResolver);

  return Boolean(current && hash(current) === hash(resolution));
}

function sameRouteGuardArtifact(left: RouteGuardArtifact, right: RouteGuardArtifact): boolean {
  try {
    return hash(left) === hash(right);
  } catch {
    return false;
  }
}

function routeAnalysisResolverMatches(
  expected: BrowserCompilationResolutionSnapshot,
  actual: ModuleResolver,
): boolean {
  try {
    return (
      hash({
        mode: actual.mode,
        conditions: actual.activeConditions,
        sources: actual.capturedSources,
        manifests: actual.capturedManifests,
        edges: actual.capturedEdges,
        generatedAliasOrigins: actual.capturedGeneratedAliasOrigins,
      }) === hash(expected)
    );
  } catch {
    return false;
  }
}

function routeNodeLineages(manifest: RouteManifest): readonly RouteNodeLineage[] | undefined {
  const nodes: RouteNodeLineage[] = [];
  const seenNodes = new Set<RouteNode>();
  const seenIds = new Set<string>();
  const visit = (node: RouteNode, ancestors: readonly RouteNode[]): boolean => {
    if (seenNodes.has(node) || !node.id || seenIds.has(node.id)) return false;

    seenNodes.add(node);
    seenIds.add(node.id);
    const chain = Object.freeze([...ancestors, node]);

    nodes.push(Object.freeze({ node, chain }));

    return node.children.every((child) => visit(child, chain));
  };

  return visit(manifest.root, []) ? Object.freeze(nodes) : undefined;
}

function expectedRouteStyleMetadata(
  root: string,
  manifest: RouteManifest,
  topology: CompatibleUpdateStyleInput["topology"],
): CompatibleUpdateRouteInput["styleMetadata"] | undefined {
  const closures = new Map<string, readonly string[]>();

  for (const entry of topology.entries) {
    if (!entry.entryId || closures.has(entry.entryId)) return undefined;
    closures.set(entry.entryId, entry.closure);
  }

  const compositions: CompatibleUpdateRouteInput["styleMetadata"]["compositions"][number][] = [];
  const compositionIds = new Set<string>();
  const views = new Map<
    string,
    { page?: CompatibleUpdateRouteViewStyles; notFound?: CompatibleUpdateRouteViewStyles }
  >();
  const entryId = (filename: string): string =>
    relative(root, resolve(filename)).replaceAll("\\", "/");
  const compose = (
    node: RouteNode,
    mode: "page" | "notFound",
    kind: "destination" | "loading" | "error",
    filenames: readonly string[],
    boundaryId?: string,
  ): string | undefined => {
    const compositionId = JSON.stringify(["route", node.id, mode, kind, boundaryId ?? null]);

    if (!compositionId || compositionIds.has(compositionId)) return undefined;
    compositionIds.add(compositionId);
    const entries: string[] = [];
    const styles: string[] = [];
    const seenEntries = new Set<string>();
    const seenStyles = new Set<string>();

    for (const filename of filenames) {
      const id = entryId(filename);

      if (seenEntries.has(id)) continue;

      const closure = closures.get(id);

      if (!closure) return undefined;

      seenEntries.add(id);
      entries.push(id);

      for (const style of closure)
        if (!seenStyles.has(style)) {
          seenStyles.add(style);
          styles.push(style);
        }
    }

    compositions.push({ compositionId, entries, styles });

    return compositionId;
  };
  const lineageRows = routeNodeLineages(manifest);

  if (!lineageRows) return undefined;

  for (const { node, chain } of lineageRows) {
    const layouts = chain.flatMap((item) => (item.files.layout ? [item.files.layout] : []));
    const loading = [...chain].reverse().find((item) => item.files.loading)?.files.loading;
    const mode = (kind: "page" | "notFound"): CompatibleUpdateRouteViewStyles | undefined => {
      const selected = node.files[kind];

      if (!selected) return undefined;

      const shell = resolve(root, "app.tsx");
      const destination = compose(node, kind, "destination", [shell, ...layouts, selected]);
      const loadingId = compose(
        node,
        kind,
        "loading",
        loading ? [shell, ...layouts, loading] : [shell, ...layouts],
      );

      if (!destination || !loadingId) return undefined;

      const errors: CompatibleUpdateRouteViewStyles["errors"][number][] = [];

      for (const [index, boundary] of chain.entries()) {
        if (!boundary.files.error) continue;

        const survivors = chain
          .slice(0, index)
          .flatMap((item) => (item.files.layout ? [item.files.layout] : []));
        const compositionId = compose(
          node,
          kind,
          "error",
          [shell, ...survivors, boundary.files.error],
          boundary.id,
        );

        if (!compositionId) return undefined;

        errors.push({ boundaryNodeId: boundary.id, compositionId });
      }

      return { destination, loading: loadingId, errors };
    };
    const row: {
      page?: CompatibleUpdateRouteViewStyles;
      notFound?: CompatibleUpdateRouteViewStyles;
    } = {};

    if (node.files.page) {
      const page = mode("page");

      if (!page) return undefined;
      row.page = page;
    }

    if (node.files.notFound) {
      const notFound = mode("notFound");

      if (!notFound) return undefined;
      row.notFound = notFound;
    }

    if (row.page || row.notFound) views.set(node.id, row);
  }

  return Object.freeze({
    compositions: Object.freeze(compositions),
    views,
  });
}

function captureRouteCompositionFacts(
  input: CompatibleUpdateRouteInput,
  assetAttemptId: string,
  styleTopology: CompatibleUpdateStyleInput["topology"],
  compilation: ProjectCompilation,
  typing: SealedProjectTypingEvidence,
  compatibleFacts: CompiledCompatibleFacts,
  publicFilePaths: readonly string[],
  browserResolver: ModuleResolver,
): readonly CompiledRouteComposition[] | undefined {
  const bindings = typing.browserModuleBindings;
  const lineages = routeNodeLineages(input.manifest);
  const expectedTable = checkedManagedRouteTableProjection(
    input,
    assetAttemptId,
    publicFilePaths,
    input.routeBuild.guards,
  );
  const expectedStyles = expectedRouteStyleMetadata(input.root, input.manifest, styleTopology);

  if (!bindings || !lineages || !expectedTable || !expectedStyles) return undefined;

  const root = resolve(input.root);
  const applicationFilename = resolve(input.applicationFilename);

  if (
    applicationFilename !== resolve(root, "app.tsx") ||
    resolve(input.root) !== root ||
    resolve(input.root) !== resolve(typing.environment.projectInputs.root) ||
    input.routeBuild.diagnostics.length > 0 ||
    input.routeBuild.renderPolicies.length > 0
  )
    return undefined;

  const allPageNodes = lineages
    .filter(({ node }) => Boolean(node.files.page))
    .map(({ node }) => node);
  const sortedPages = [...allPageNodes].sort(compareRoutes);

  if (
    input.manifest.routes.length !== sortedPages.length ||
    input.manifest.routes.some((node, index) => node !== sortedPages[index])
  )
    return undefined;

  const routeFileSources = new Map(
    typing.environment.sourceFiles.map((source) => [normalizeFilename(source.filename), source]),
  );
  const managed = bindings.requests.filter((request) => request.managedRoute);
  const checkedTable = managed.length
    ? resolve(root, ".hesperia", "generated", "route-table.ts")
    : input.routeTable.filename;

  if (
    managed.length &&
    (managed.length !== expectedTable.modules.length ||
      resolve(input.routeTable.filename) !==
        resolve(root, ".hesperia", "generated", "route-table.js") ||
      managed.some(
        (request) =>
          request.managedRoute?.assetAttemptId !== assetAttemptId ||
          request.managedRoute.filename !== input.routeTable.filename ||
          normalizeFilename(request.importer.filename) !== normalizeFilename(checkedTable),
      ))
  )
    return undefined;

  const routeTableSource = routeFileSources.get(normalizeFilename(checkedTable));
  const tableProgramSource = bindings.programPopulation.find(
    (source) => normalizeFilename(source.filename) === normalizeFilename(checkedTable),
  );

  if (
    !routeTableSource ||
    routeTableSource.source !== input.routeTable.source ||
    !tableProgramSource ||
    tableProgramSource.sourceDigest !== hashText(input.routeTable.source)
  )
    return undefined;

  const routeRoleFiles = new Set<string>();

  for (const { node } of lineages)
    for (const role of ["page", "layout", "loading", "error", "notFound"] as const)
      if (node.files[role]) routeRoleFiles.add(normalizeFilename(resolve(node.files[role]!)));

  const mappedRoleFiles = new Set(
    expectedTable.modules.map(([, filename]) => normalizeFilename(filename)),
  );

  if (
    routeRoleFiles.size !== mappedRoleFiles.size ||
    [...routeRoleFiles].some((filename) => !mappedRoleFiles.has(filename))
  )
    return undefined;

  const requestRows = new Map<string, RouteRequestMembers>();
  const routeDeclarationFiles = new Set(
    lineages.flatMap(({ node }) =>
      node.files.route ? [normalizeFilename(resolve(node.files.route))] : [],
    ),
  );

  if (!routeGuardPopulationMatches(input, typing, compilation, browserResolver)) return undefined;

  for (const row of input.routeBuild.requestMembers) {
    const filename = normalizeFilename(resolve(row.routeFilename));

    if (requestRows.has(filename) || !routeDeclarationFiles.has(filename)) return undefined;

    requestRows.set(filename, row.requestMembers);
  }

  if (
    requestRows.size !== routeDeclarationFiles.size ||
    [...requestRows].some(
      ([filename, request]) =>
        request.version !== 1 ||
        request.declarations.length !== 0 ||
        !routeFileSources.has(filename),
    )
  )
    return undefined;

  const routeTableRequests = bindings.requests.filter(
    (request) =>
      normalizeFilename(request.importer.filename) === normalizeFilename(checkedTable) &&
      request.request.kind === "dynamic-import-literal",
  );

  if (routeTableRequests.length !== expectedTable.modules.length) return undefined;

  for (const [specifier, filename] of expectedTable.modules) {
    const matches = routeTableRequests.filter((request) => request.request.specifier === specifier);
    const target = normalizeFilename(filename);

    if (
      matches.length !== 1 ||
      (managed.length > 0 && !matches[0]!.managedRoute) ||
      !matches[0]!.edge ||
      !matches[0]!.edge.resolvedFilename ||
      normalizeFilename(matches[0]!.edge.resolvedFilename) !== target ||
      !matches[0]!.selectedSource ||
      normalizeFilename(matches[0]!.selectedSource.filename) !== target ||
      !bindings.programPopulation.some(
        (source) =>
          normalizeFilename(source.filename) === target &&
          source.sourceDigest ===
            (matches[0]!.managedRoute?.programSourceDigest ?? matches[0]!.selectedSource!.digest),
      )
    )
      return undefined;
  }

  const applicationPreservation = defaultRolePreservation(applicationFilename, compilation);

  if (!applicationPreservation) return undefined;

  const factsByPreservation = new Map(
    compatibleFacts.components.map((component) => [component.preservation, component]),
  );
  const rolePreservation = (filename: string): string | undefined =>
    defaultRolePreservation(filename, compilation);
  const role = (
    slot: string,
    nodeId: string,
    filename: string,
  ): CompiledRouteComposition["roles"][number] | undefined => {
    const component = rolePreservation(filename);

    return component && factsByPreservation.has(component)
      ? Object.freeze({ slot, nodeId, component })
      : undefined;
  };
  const styleCompositions = new Map(
    input.styleMetadata.compositions.map((composition) => [composition.compositionId, composition]),
  );
  const expectedStyleCompositionIds = new Set(
    expectedStyles.compositions.map((composition) => composition.compositionId),
  );

  if (
    styleCompositions.size !== input.styleMetadata.compositions.length ||
    styleCompositions.size !== expectedStyleCompositionIds.size ||
    expectedStyles.compositions.some((composition, index) => {
      const actual = input.styleMetadata.compositions[index];

      return (
        !actual ||
        actual.compositionId !== composition.compositionId ||
        JSON.stringify(actual.entries) !== JSON.stringify(composition.entries) ||
        JSON.stringify(actual.styles) !== JSON.stringify(composition.styles)
      );
    }) ||
    [...expectedStyles.views].some(([nodeId, view]) => {
      const actual = input.styleMetadata.views.get(nodeId);

      return JSON.stringify(actual) !== JSON.stringify(view);
    }) ||
    [...input.styleMetadata.views.keys()].some((nodeId) => !expectedStyles.views.has(nodeId))
  )
    return undefined;

  const output: CompiledRouteComposition[] = [];
  const appendComposition = (
    routeId: string,
    kind: "page" | "notFound" | "loading" | "error",
    node: RouteNode,
    roles: readonly CompiledRouteComposition["roles"][number][],
    styleCompositionId: string,
    admission: CompatibleRouteAdmissionEvidence,
  ): boolean => {
    const styleComposition = styleCompositions.get(styleCompositionId);

    if (!styleComposition) return false;

    const roleContracts = roles.map((item) => ({
      ...item,
      facts: factsByPreservation.get(item.component),
    }));

    if (roleContracts.some((item) => !item.facts)) return false;

    const identity = JSON.stringify(["route-composition", routeId, kind, node.id]);
    const contractHash = hash({
      routeId,
      nodeId: node.id,
      pattern: node.pattern,
      segments: node.segments,
      roles: roleContracts,
      styles: styleComposition,
    });
    const admissionHash = hash(admission);

    output.push(
      Object.freeze({
        identity,
        routeId,
        contractHash,
        admissionHash,
        roles: Object.freeze([...roles]),
      }),
    );

    return true;
  };

  const admissionBase = (node: RouteNode): CompatibleRouteAdmissionEvidence => ({
    matcher: { id: node.id, pattern: node.pattern, segments: node.segments },
    routeDeclarations: [...requestRows].map(([filename, request]) => ({
      filename,
      version: request.version,
      declarations: request.declarations,
    })),
    renderPolicies: input.routeBuild.renderPolicies,
    guards: input.routeBuild.guards.map(({ routeFilename, outputUrl }) => ({
      routeFilename,
      outputUrl,
    })),
    publicFilePaths,
  });

  for (const { node, chain } of lineages) {
    const layouts = chain.flatMap((item) =>
      item.files.layout ? [{ node: item, filename: item.files.layout }] : [],
    );
    const baseRoles = [
      role("application", input.manifest.root.id, input.applicationFilename),
      ...layouts.map(({ node: layoutNode, filename }) =>
        role(`layout:${layoutNode.id}`, layoutNode.id, filename),
      ),
    ];

    if (baseRoles.some((item) => !item)) return undefined;

    const applicationAndLayouts = baseRoles as CompiledRouteComposition["roles"];
    const routeStyle = input.styleMetadata.views.get(node.id);
    const defaultRouteId = node.id;

    if (node.files.page) {
      const pageRole = role("page", node.id, node.files.page);
      const pageStyles = routeStyle?.page;

      if (
        !pageRole ||
        !pageStyles ||
        !appendComposition(
          defaultRouteId,
          "page",
          node,
          [...applicationAndLayouts, pageRole],
          pageStyles.destination,
          admissionBase(node),
        )
      )
        return undefined;

      const nearestLoading = [...chain].reverse().find((item) => item.files.loading);
      const loadingRoles = nearestLoading?.files.loading
        ? [
            ...applicationAndLayouts,
            role(`loading:${nearestLoading.id}`, nearestLoading.id, nearestLoading.files.loading),
          ]
        : applicationAndLayouts;

      if (
        !loadingRoles.every(Boolean) ||
        !appendComposition(
          defaultRouteId,
          "loading",
          node,
          loadingRoles as CompiledRouteComposition["roles"],
          pageStyles.loading,
          admissionBase(node),
        )
      )
        return undefined;

      for (const error of pageStyles.errors) {
        const boundaryIndex = chain.findIndex((item) => item.id === error.boundaryNodeId);
        const boundary = chain[boundaryIndex];

        if (!boundary?.files.error) return undefined;

        const survivors = chain
          .slice(0, boundaryIndex)
          .flatMap((item) =>
            item.files.layout ? [{ node: item, filename: item.files.layout }] : [],
          );
        const errorRoles = [
          role("application", input.manifest.root.id, input.applicationFilename),
          ...survivors.map(({ node: layoutNode, filename }) =>
            role(`layout:${layoutNode.id}`, layoutNode.id, filename),
          ),
          role(`error:${boundary.id}`, boundary.id, boundary.files.error),
        ];

        if (
          errorRoles.some((item) => !item) ||
          !appendComposition(
            defaultRouteId,
            "error",
            node,
            errorRoles as CompiledRouteComposition["roles"],
            error.compositionId,
            admissionBase(node),
          )
        )
          return undefined;
      }
    }

    if (node.files.notFound) {
      const notFoundRole = role("notFound", node.id, node.files.notFound);
      const notFoundStyles = routeStyle?.notFound;

      if (
        !notFoundRole ||
        !notFoundStyles ||
        !appendComposition(
          defaultRouteId,
          "notFound",
          node,
          [...applicationAndLayouts, notFoundRole],
          notFoundStyles.destination,
          admissionBase(node),
        )
      )
        return undefined;
    }
  }

  return Object.freeze(output);
}

function defaultRolePreservation(
  filename: string,
  compilation: ProjectCompilation,
): string | undefined {
  const result = compilation.modules.get(filename);
  const renderPlan = result?.renderPlan;
  const compatible = result?.compatible;

  if (
    !result ||
    !renderPlan ||
    !compatible ||
    renderPlan.version !== 1 ||
    renderPlan.moduleId !== filename
  )
    return undefined;

  const defaults = renderPlan.exports.filter((item) => item.exported === "default");

  if (defaults.length !== 1) return undefined;

  const renderId = defaults[0]!.componentId;
  const components = compatible.components.filter((component) => component.renderId === renderId);

  return components.length === 1 &&
    components[0]!.preservation &&
    compatible.facts.components.some(
      (component) => component.preservation === components[0]!.preservation,
    )
    ? components[0]!.preservation
    : undefined;
}

export function checkedStyleSourceKeys(
  typing: SealedProjectTypingEvidence,
  sources: CompatibleUpdateStyleInput["sources"],
): ReadonlySet<string> | undefined {
  const root = typing.environment.projectInputs.root;
  const identity = (filename: string) => normalizeFilename(resolve(root, filename));
  const programSources = new Map(
    typing.environment.sourceFiles.map((source) => [identity(source.filename), source]),
  );

  if (programSources.size !== typing.environment.sourceFiles.length) return undefined;

  const modules = new Map<string, SealedProjectTypingEvidence["modules"][number]>();

  for (const module of typing.modules) {
    const key = identity(module.filename);

    if (modules.has(key) || !module.nativeFilename || identity(module.nativeFilename) !== key)
      return undefined;

    modules.set(key, module);
  }

  const sourceKeys = new Set<string>();

  for (const [key, source] of sources) {
    const normalized = identity(source.filename);
    const programSource = programSources.get(normalized);

    if (identity(key) !== normalized || sourceKeys.has(normalized) || !programSource)
      return undefined;

    const module = modules.get(normalized);

    if (module) {
      if (
        !module.sourceJoin ||
        !module.checkingAnalysisAvailable ||
        !module.emittedModuleAvailable ||
        module.sourceDigest !== hashText(source.current) ||
        module.checkingViewDigest !== hashText(programSource.source)
      )
        return undefined;
    } else if (programSource.source !== source.current) return undefined;

    sourceKeys.add(normalized);
  }

  return sourceKeys;
}

function captureStyleTopologyHash(
  style: CompatibleUpdateStyleInput,
  compilation: ProjectCompilation,
  typing: SealedProjectTypingEvidence,
  browserResolver: ModuleResolver,
): string | undefined {
  const initialEntries = actualProjectCompilationEntries(style.topologyCompilation);
  const finalEntries = actualProjectCompilationEntries(compilation);

  if (
    style.resolution !== browserResolver ||
    resolve(style.root) !== resolve(typing.environment.projectInputs.root) ||
    !initialEntries ||
    !finalEntries ||
    initialEntries.length !== finalEntries.length ||
    initialEntries.some(([filename], index) => filename !== finalEntries[index]?.[0])
  )
    return undefined;

  const sourceKeys = checkedStyleSourceKeys(typing, style.sources);

  if (!sourceKeys) return undefined;

  const moduleOwners: string[] = [];

  for (let index = 0; index < initialEntries.length; index++) {
    const before = initialEntries[index]![1];
    const after = finalEntries[index]![1];
    const beforeOwners = before.styleOwners ?? [];
    const afterOwners = after.styleOwners ?? [];

    if (
      JSON.stringify(beforeOwners) !== JSON.stringify(afterOwners) ||
      new Set(beforeOwners.map((item) => item.id)).size !== beforeOwners.length
    )
      return undefined;

    for (const owner of beforeOwners) moduleOwners.push(owner.id);
  }

  if (new Set(moduleOwners).size !== moduleOwners.length) return undefined;

  const bundledRootIds = new Set<string>();
  const bundledOutputPaths = new Set<string>();

  for (const root of style.bundledRoots) {
    if (!root.id || bundledRootIds.has(root.id)) return undefined;
    bundledRootIds.add(root.id);

    for (const output of root.outputs) {
      const normalized = normalizeFilename(resolve(output));

      if (bundledOutputPaths.has(normalized) || !style.bundledFiles.has(output)) return undefined;

      bundledOutputPaths.add(normalized);
    }
  }

  const filePaths = [...style.bundledFiles.keys()].map((filename) =>
    normalizeFilename(resolve(filename)),
  );

  if (
    new Set(filePaths).size !== filePaths.length ||
    filePaths.length !== bundledOutputPaths.size ||
    filePaths.some((filename) => !bundledOutputPaths.has(filename))
  )
    return undefined;

  const generatedIds = new Set<string>();
  const directGenerated = new Map<string, string[]>();
  const moduleByPath = new Map(
    initialEntries.map(([filename, result]) => [normalizeFilename(resolve(filename)), result]),
  );

  for (const generated of style.generatedStyles) {
    if (
      !generated.id ||
      generatedIds.has(generated.id) ||
      !bundledRootIds.has(`generated:${generated.id}`)
    )
      return undefined;

    generatedIds.add(generated.id);
    let ownerId: string | undefined;

    if (generated.owner.kind === "component") {
      const separator = generated.owner.id.lastIndexOf("#");

      if (separator <= 0) return undefined;

      const filename = generated.owner.id.slice(0, separator);
      const name = generated.owner.id.slice(separator + 1);

      if (name === "__markup") ownerId = generated.owner.id;
      else {
        const result = moduleByPath.get(normalizeFilename(resolve(filename)));
        const owners = result?.styleOwners?.filter((item) => item.name === name) ?? [];

        if (owners.length !== 1) return undefined;

        ownerId = owners[0]!.id;
      }
    } else {
      const shell = moduleByPath.get(normalizeFilename(resolve(style.root, "app.tsx")));
      const name = shell ? defaultExportNameForStyle(shell) : undefined;
      const owners = name ? (shell?.styleOwners ?? []).filter((item) => item.name === name) : [];

      if (owners.length !== 1) return undefined;

      ownerId = owners[0]!.id;
    }

    if (!ownerId) return undefined;

    const direct = directGenerated.get(ownerId) ?? [];

    direct.push(`generated:${generated.id}`);
    directGenerated.set(ownerId, direct);
  }

  for (const item of style.markupStyleImports) {
    if (!item.ownerId || !item.styleIds.length) return undefined;

    for (const styleId of item.styleIds) {
      if (!generatedIds.has(styleId)) return undefined;

      const direct = directGenerated.get(item.ownerId) ?? [];
      const id = `generated:${styleId}`;

      if (!direct.includes(id)) direct.push(id);
      directGenerated.set(item.ownerId, direct);
    }
  }

  for (const item of style.preparedStyles) {
    const id = `css:${relative(resolve(style.root), resolve(item.filename)).replaceAll("\\", "/")}`;

    if (
      !sourceKeys.has(normalizeFilename(resolve(item.importer))) ||
      !bundledRootIds.has(id) ||
      !Number.isSafeInteger(item.origin.start) ||
      item.origin.start < 0 ||
      item.origin.end <= item.origin.start
    )
      return undefined;
  }

  const expectedEntryIds = [
    ...initialEntries.map(([filename]) =>
      relative(resolve(style.root), resolve(filename)).replaceAll("\\", "/"),
    ),
    ...[...directGenerated.keys()].filter((ownerId) => ownerId.endsWith("#__markup")),
  ];
  const expectedOwnerIds = [
    ...moduleOwners,
    ...[...directGenerated.keys()].filter(
      (ownerId) => ownerId.endsWith("#__markup") && !moduleOwners.includes(ownerId),
    ),
  ];

  if (
    new Set(expectedEntryIds).size !== expectedEntryIds.length ||
    new Set(expectedOwnerIds).size !== expectedOwnerIds.length ||
    style.topology.entries.length !== expectedEntryIds.length ||
    style.topology.entries.some((entry, index) => entry.entryId !== expectedEntryIds[index]) ||
    style.topology.owners.length !== expectedOwnerIds.length ||
    style.topology.owners.some((owner, index) => owner.ownerId !== expectedOwnerIds[index])
  )
    return undefined;

  const sameRootSet = new Set(bundledRootIds);

  if (
    style.topology.entries.some(
      (entry) =>
        new Set(entry.closure).size !== entry.closure.length ||
        entry.closure.some((id) => !sameRootSet.has(id)),
    ) ||
    style.topology.owners.some(
      (owner) =>
        new Set(owner.styles).size !== owner.styles.length ||
        owner.styles.some((id) => !sameRootSet.has(id)),
    )
  )
    return undefined;

  return hash({
    schema: "compiler-style-topology-v1",
    entries: style.topology.entries,
    owners: style.topology.owners,
    generatedOwners: style.generatedStyles.map((item) => ({ id: item.id, owner: item.owner })),
    markupImports: style.markupStyleImports.map(({ ownerId, styleIds }) => ({ ownerId, styleIds })),
  });
}

function defaultExportNameForStyle(result: CompileResult): string | undefined {
  for (const item of result.ir.body) {
    if (item.kind !== "export" || item.exportKind !== "default") continue;

    if (item.declaration.kind === "function") return item.declaration.name;
    if (item.declaration.kind === "expression") return "default";
  }

  return undefined;
}

function routeInputFingerprint(
  route: CompatibleUpdateRouteInput,
  publicFilePaths: readonly string[],
): string {
  return hash({
    root: route.root,
    applicationFilename: route.applicationFilename,
    manifest: route.manifest,
    routeTable: {
      filename: route.routeTable.filename,
      source: hashText(route.routeTable.source),
      modules: [...route.routeTable.modules],
    },
    routeBuild: route.routeBuild,
    styleMetadata: {
      compositions: route.styleMetadata.compositions,
      views: [...route.styleMetadata.views],
    },
    publicFilePaths,
  });
}

function styleInputFingerprint(style: CompatibleUpdateStyleInput): string | undefined {
  const entries = actualProjectCompilationEntries(style.topologyCompilation);

  if (!entries) return undefined;

  return hash({
    root: style.root,
    sources: [...style.sources].map(([key, source]) => ({
      key,
      filename: source.filename,
      authored: hashText(source.authored),
      current: hashText(source.current),
      map: source.map,
    })),
    topologyChecking: style.topologyCompilation.checking,
    topologyCompilation: entries.map(([filename, result]) => ({
      filename,
      fingerprint: compileResultFingerprint(result),
      diagnostics: result.diagnostics,
      map: result.map,
    })),
    resolutionConditions: [...style.resolution.activeConditions],
    preparedStyles: style.preparedStyles,
    generatedStyles: style.generatedStyles.map((generated) => ({
      id: generated.id,
      owner: generated.owner,
      css: hashText(generated.css),
      inputFilename: generated.inputFilename,
      assetReferences: generated.assetReferences,
      origin: generated.origin,
      map: generated.map,
    })),
    bundledRoots: style.bundledRoots,
    bundledFiles: [...style.bundledFiles].map(([filename, blob]) => [
      filename,
      blob.size,
      blob.type,
    ]),
    markupStyleImports: style.markupStyleImports,
    topology: style.topology,
  });
}

function styleBlobRows(style: CompatibleUpdateStyleInput): readonly {
  readonly filename: string;
  readonly blob: Blob;
  readonly size: number;
  readonly type: string;
}[] {
  return Object.freeze(
    [...style.bundledFiles].map(([filename, blob]) =>
      Object.freeze({ filename, blob, size: blob.size, type: blob.type }),
    ),
  );
}

function styleBlobRowsCurrent(
  style: CompatibleUpdateStyleInput,
  rows: readonly {
    readonly filename: string;
    readonly blob: Blob;
    readonly size: number;
    readonly type: string;
  }[],
): boolean {
  if (style.bundledFiles.size !== rows.length) return false;

  return rows.every(({ filename, blob, size, type }) => {
    const current = style.bundledFiles.get(filename);

    return current === blob && current.size === size && current.type === type;
  });
}

function captureCompatibleUpdateFactoryCohort(
  input: CompatibleUpdateCaptureInput,
  typing: SealedProjectTypingEvidence | undefined,
  moduleEntries: readonly (readonly [string, CompileResult])[] | undefined,
  componentJoinComplete: boolean,
): CompatibleUpdateFactoryCohort {
  if (
    !typing ||
    typing.checkingHasErrors ||
    typing.emissionHasErrors ||
    !typing.checkingResultJoin ||
    !typing.analysisJoin ||
    !typing.modulePopulationJoin ||
    typing.modules.length === 0 ||
    !moduleEntries ||
    typing.modules.length !== moduleEntries.length
  )
    return Object.freeze({ kind: "unproved" as const, reason: "module-population" as const });

  if (!componentJoinComplete)
    return Object.freeze({ kind: "unproved" as const, reason: "invalid-factory" as const });

  const typedModules = new Map<string, SealedProjectTypingEvidence["modules"][number]>();

  for (const module of typing.modules) {
    if (typedModules.has(module.filename))
      return Object.freeze({ kind: "unproved" as const, reason: "module-population" as const });

    typedModules.set(module.filename, module);
  }

  const modules: CompatibleUpdateFactoryModule[] = [];
  const seenFilenames = new Set<string>();

  for (const [filename, result] of moduleEntries) {
    if (seenFilenames.has(filename))
      return Object.freeze({ kind: "unproved" as const, reason: "module-population" as const });

    seenFilenames.add(filename);
    const typed = typedModules.get(filename);
    const compatible = result.compatible;

    if (
      !typed ||
      !typed.sourceJoin ||
      !typed.checkingAnalysisAvailable ||
      !typed.emittedModuleAvailable
    )
      return Object.freeze({ kind: "unproved" as const, reason: "module-population" as const });

    if (!compatible)
      return Object.freeze({ kind: "unproved" as const, reason: "missing-factory" as const });

    if (
      result.diagnostics.some((item) => item.severity === "error") ||
      typeof result.code !== "string" ||
      result.code.length === 0 ||
      compatible.factoryCode.length === 0 ||
      !isCompatibleExportName(compatible.factoryExport) ||
      !isCompatibleExportName(compatible.capabilitiesExport) ||
      compatible.factoryExport === compatible.capabilitiesExport ||
      compatible.facts.version !== 3 ||
      compatible.facts.revision !== input.revision ||
      !isSha256(compatible.authoredSourceDigest) ||
      compatible.authoredSourceDigest !== typed.sourceDigest ||
      !isSha256(compatible.emittedSemanticHash) ||
      compatible.emittedSemanticHash !== result.semanticHash ||
      compatible.emittedSemanticHash !== typed.emittedSemanticHash ||
      !isCompatibleComponentPopulation(compatible)
    )
      return Object.freeze({ kind: "unproved" as const, reason: "invalid-factory" as const });

    try {
      const snapshot = structuredClone(compatible);

      freezeCompatibleFactoryData(snapshot);
      modules.push(Object.freeze({ filename, compatible: snapshot }));
    } catch {
      return Object.freeze({ kind: "unproved" as const, reason: "invalid-factory" as const });
    }
  }

  if (seenFilenames.size !== typedModules.size)
    return Object.freeze({ kind: "unproved" as const, reason: "module-population" as const });

  return Object.freeze({ kind: "complete" as const, modules: Object.freeze(modules) });
}

function actualProjectCompilationEntries(
  compilation: ProjectCompilation,
): readonly (readonly [string, CompileResult])[] | undefined {
  const modules = compilation.modules;

  if (
    !(modules instanceof Map) ||
    Reflect.getPrototypeOf(modules) !== Map.prototype ||
    Reflect.ownKeys(modules).length !== 0
  )
    return undefined;

  const entries: (readonly [string, CompileResult])[] = [];

  for (const [key, value] of Map.prototype.entries.call(modules)) {
    if (typeof key !== "string" || !record(value)) return undefined;
    entries.push(Object.freeze([key, value as unknown as CompileResult] as const));
  }

  return Object.freeze(entries);
}

function isCompatibleExportName(value: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(value);
}

function isSha256(value: string): boolean {
  return /^sha256-[0-9a-f]{64}$/u.test(value);
}

function isCompatibleComponentPopulation(value: CompatibleFactoryMetadata): boolean {
  if (
    value.facts.components.length !== value.components.length ||
    value.componentImports.length !== value.components.length ||
    value.componentCalls.length !== value.components.length
  )
    return false;

  const preservations = new Set<string>();

  for (const component of value.components) {
    if (!component.preservation || preservations.has(component.preservation)) return false;

    preservations.add(component.preservation);
  }

  const matches = (items: readonly string[]): boolean => {
    if (items.length !== preservations.size) return false;

    const remaining = new Set(preservations);

    for (const item of items) if (!remaining.delete(item)) return false;

    return remaining.size === 0;
  };

  return (
    matches(value.facts.components.map((component) => component.preservation)) &&
    matches(value.componentImports.map((component) => component.component)) &&
    matches(value.componentCalls.map((component) => component.component))
  );
}

function freezeCompatibleFactoryData(value: unknown, ancestors = new Set<object>()): void {
  if (value === null || typeof value !== "object") return;

  if (ancestors.has(value))
    throw new TypeError("Compatible factory metadata cannot contain cycles");

  const prototype = Object.getPrototypeOf(value);

  if (
    prototype !== null &&
    prototype !== Object.prototype &&
    !(Array.isArray(value) && prototype === Array.prototype)
  )
    throw new TypeError("Compatible factory metadata must contain plain data");

  ancestors.add(value);

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string")
      throw new TypeError("Compatible factory metadata cannot contain symbols");

    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new TypeError("Compatible factory metadata must contain own data properties");

    freezeCompatibleFactoryData(descriptor.value, ancestors);
  }

  ancestors.delete(value);
  Object.freeze(value);
}

function normalizeSealedComponentProps(
  typing: SealedProjectTypingEvidence,
): ReadonlyMap<CheckedComponentTypingEvidence, CompiledPropsEvidence> | undefined {
  const seenModules = new Set<string>();
  const normalized = new Map<CheckedComponentTypingEvidence, CompiledPropsEvidence>();

  for (const module of typing.modules) {
    if (
      seenModules.has(module.filename) ||
      !module.sourceJoin ||
      !module.checkingAnalysisAvailable ||
      !module.emittedModuleAvailable
    )
      return undefined;

    seenModules.add(module.filename);

    for (const component of module.components) {
      if (normalized.has(component)) return undefined;

      const props = compileCheckedPropsEvidence(component.props);

      if (!props) return undefined;
      normalized.set(component, props);
    }
  }

  return normalized;
}

function captureMatchedComponentProps(
  compilation: ProjectCompilation,
  typing: SealedProjectTypingEvidence,
  normalizedProps: ReadonlyMap<CheckedComponentTypingEvidence, CompiledPropsEvidence>,
): ReadonlyMap<string, CompiledPropsEvidence> | undefined {
  const propsByPreservation = new Map<string, CompiledPropsEvidence>();

  for (const module of typing.modules) {
    if (module.renderPlanJoin !== "matched") return undefined;

    const result = compilation.modules.get(module.filename);
    const identities = result?.compatible?.components;
    const componentFacts = result?.compatible?.facts.components;

    if (
      !result ||
      !identities ||
      !componentFacts ||
      identities.length !== module.components.length ||
      componentFacts.length !== identities.length
    )
      return undefined;

    const identitiesByRenderId = new Map<string, (typeof identities)[number]>();
    const factsByPreservation = new Map<string, (typeof componentFacts)[number]>();
    const preservations = new Set<string>();

    for (const fact of componentFacts) {
      if (factsByPreservation.has(fact.preservation)) return undefined;
      factsByPreservation.set(fact.preservation, fact);
    }

    for (const identity of identities) {
      if (
        !identity.renderId ||
        !identity.preservation ||
        identitiesByRenderId.has(identity.renderId) ||
        preservations.has(identity.preservation)
      )
        return undefined;

      identitiesByRenderId.set(identity.renderId, identity);
      preservations.add(identity.preservation);
    }

    if ([...preservations].some((preservation) => !factsByPreservation.has(preservation)))
      return undefined;

    const matchedRenderIds = new Set<string>();

    for (const component of module.components) {
      if (
        component.emittedComponentJoin !== "matched" ||
        component.renderPlanComponentJoin !== "matched" ||
        !component.renderId ||
        !component.preservation ||
        component.parameterOrdinal !== 0 ||
        matchedRenderIds.has(component.renderId)
      )
        return undefined;

      matchedRenderIds.add(component.renderId);
      const identity = identitiesByRenderId.get(component.renderId);

      if (!identity || identity.preservation !== component.preservation) return undefined;

      const props = normalizedProps.get(component);

      if (!props || identity.hasFirstParameter !== (props.kind !== "none")) return undefined;

      if (propsByPreservation.has(component.preservation)) return undefined;
      propsByPreservation.set(component.preservation, props);
    }

    if (matchedRenderIds.size !== identities.length) return undefined;
  }

  return propsByPreservation;
}

function compileCheckedTypeEvidence(evidence: CheckedTypeEvidence): CompiledTypeEvidence {
  if (evidence.kind === "unproved") return { kind: "unproved", reason: evidence.reason };

  const compiled: CompiledTypeEvidence = {
    kind: "structural",
    schema: evidence.schema,
    algorithm: evidence.algorithm,
    digest: evidence.digest,
  };

  return compareTypeEvidence(compiled, compiled).kind === "unproved"
    ? { kind: "unproved", reason: "incomplete-capture" }
    : compiled;
}

function compileCheckedPropsEvidence(
  evidence: CheckedPropsEvidence,
): CompiledPropsEvidence | undefined {
  if (!record(evidence) || !Object.hasOwn(evidence, "kind")) return undefined;
  if (evidence.kind === "none") return { kind: "none" };
  if (evidence.kind === "unproved") return { kind: "unproved", reason: evidence.reason };
  if (!Object.hasOwn(evidence, "entries") || !Array.isArray(evidence.entries)) return undefined;

  const entries: Extract<CompiledPropsEvidence, { readonly kind: "props" }>["entries"][number][] =
    [];
  let previousName: string | undefined;

  for (const entry of evidence.entries) {
    if (
      !record(entry) ||
      !Object.hasOwn(entry, "name") ||
      typeof entry.name !== "string" ||
      entry.name.length === 0 ||
      (previousName !== undefined && previousName >= entry.name) ||
      !Object.hasOwn(entry, "optional") ||
      typeof entry.optional !== "boolean" ||
      !Object.hasOwn(entry, "category") ||
      typeof entry.category !== "string" ||
      !Object.hasOwn(entry, "mappedType") ||
      !hasCheckedTypeEvidence(entry.mappedType)
    )
      return undefined;

    previousName = entry.name;
    const category = compilePropCategory(entry.category);

    if (!category) return undefined;

    let compiledAuthoredType: CompiledTypeEvidence | undefined;

    if (Object.hasOwn(entry, "authoredType")) {
      const authoredType = entry.authoredType;

      if (!hasCheckedTypeEvidence(authoredType)) return undefined;

      compiledAuthoredType = compileCheckedTypeEvidence(authoredType);
    }

    entries.push({
      name: entry.name,
      category,
      optional: entry.optional,
      mappedType: compileCheckedTypeEvidence(entry.mappedType),
      ...(compiledAuthoredType !== undefined ? { authoredType: compiledAuthoredType } : {}),
    });
  }

  return { kind: "props", entries };
}

function compilePropCategory(
  value: string,
):
  | Extract<CompiledPropsEvidence, { readonly kind: "props" }>["entries"][number]["category"]
  | undefined {
  switch (value) {
    case "value":
    case "callback":
    case "binding":
    case "plain":
      return value;
    default:
      return undefined;
  }
}

function hasUnprovedCompiledProps(props: CompiledPropsEvidence): boolean {
  return comparePropsEvidence(props, props).kind === "unproved";
}

function hasCheckedTypeEvidence(value: unknown): value is CheckedTypeEvidence {
  if (!record(value) || !Object.hasOwn(value, "kind")) return false;

  if (value.kind === "unproved")
    return Object.hasOwn(value, "reason") && typeof value.reason === "string";

  return (
    value.kind === "structural" &&
    Object.hasOwn(value, "schema") &&
    Object.hasOwn(value, "algorithm") &&
    Object.hasOwn(value, "digest") &&
    Object.hasOwn(value, "shape")
  );
}

/** One resolved lexical origin retained through an actual getter/setter lens. */
export interface CompatibleBinding {
  /** Canonical reference identity used to resolve reads and writes in this module. */
  readonly id: string;
  /** Authored identifier spelling retained for source-oriented analysis. */
  readonly name: string;
  /** Module-qualified origin used to track captures and state slots. */
  readonly slot: string;
  /** Whether source code can assign a new value to this binding. */
  readonly mutable: boolean;
  /** Whether this binding is supplied as a function parameter. */
  readonly parameter: boolean;
  /** Initializer used to follow a local alias or infer a narrow primitive value. */
  readonly initializer?: CanonicalExpression | null;
  /** Function declaration used when analyzing a statically resolved local helper. */
  readonly declaration?: Extract<CanonicalStatement, { kind: "function" }>;
  /** Resolved ESM origin when the binding refers to an import. */
  readonly imported?: {
    /** Exact authored module specifier from the import declaration. */
    readonly source: string;
    /** Export name selected by the import, or the default/namespace marker. */
    readonly name: string;
    /** Import form that determines how the local binding resolves its target. */
    readonly kind: "named" | "default" | "namespace";
  };
}

/** Canonical source facts retained for one component analysis. */
export interface CompatibleComponentAnalysis {
  /** Canonical function-like source node represented by this component analysis. */
  readonly source: AnalyzedRenderComponent["source"];
  /** Stable component identity scoped by the module identity and canonical source location. */
  readonly preservation: string;
  /** Parameters and local declarations that define the component's runtime environment. */
  readonly environment: readonly CompatibleBinding[];
  /** Exact imported lexical origins used by this component and its transitive captures. */
  readonly importOrigins: readonly string[];
  /** Static component invocations reachable from this component and its local helpers. */
  readonly componentCalls: readonly CompatibleComponentCall[];
  /** Whether every discovered component invocation has a resolved lexical target. */
  readonly componentCallsComplete: boolean;
  /** Canonical render nodes and dynamic attributes mapped to stable read-site slots. */
  readonly reads: ReadonlyMap<object, string>;
  /** Canonical event attributes mapped to stable handler slots. */
  readonly handlers: ReadonlyMap<object, string>;
  /** Effect continuation nodes mapped to their stable registration slots. */
  readonly effects: ReadonlyMap<object, string>;
}

/** One canonical component invocation and its statically resolved source target. */
export interface CompatibleComponentCall {
  /** Canonical child occurrence ID from the authored component source. */
  readonly occurrence: string;
  /** Original normalized-JavaScript call span used to join checker and emitted evidence. */
  readonly callSite?: { readonly start: number; readonly end: number };
  /** Local compiled component target, when the reference resolves in this module. */
  readonly component?: string;
  /** Imported source and export name, when the reference resolves through an ESM import. */
  readonly imported?: {
    /** Exact import-origin lens retained by the compiler. */
    readonly origin: string;
    /** Exact canonical binding identity of the import specifier. */
    readonly binding: string;
    /** Exact authored module specifier. */
    readonly source: string;
    /** Actual canonical ESM import specifier kind. */
    readonly kind: "named" | "default" | "namespace";
    /** Exact imported export name, or the static namespace member name. */
    readonly name: string;
  };
}

/** Plain canonical import provenance retained with the same compiler analysis. */
export interface CompatibleImportOrigin {
  /** Compiler origin key used by the runtime's actual import lens. */
  readonly origin: string;
  /** Exact authored module specifier from the import declaration. */
  readonly source: string;
  /** Exact imported export name, including `default` or `namespace`. */
  readonly name: string;
  /** Exact canonical local binding identity for this import specifier. */
  readonly binding: string;
  /** Authored local alias bound to the imported value. */
  readonly localName: string;
}

/** A preliminary state type requirement that only the retained native accessor can satisfy. */
export interface CompatibleStateValueObligation {
  /** Exact canonical component object owning the state creation. */
  readonly component: object;
  /** Preservation identity of that component in this analysis. */
  readonly componentPreservation: string;
  /** Exact canonical state factory call. */
  readonly call: object;
  /** Environment slot occupied by the state creation. */
  readonly slot: string;
  /** Original state fact that must receive the checked accessor value type. */
  readonly fact: CompiledCompatibleFacts["components"][number]["stateSlots"][number];
}

/** Source-analysis output used by compiler emission and later private proof capture. */
export interface CompatibleAnalysis {
  /** Module-local preservation facts with unresolved type locations left unproved. */
  readonly facts: CompiledCompatibleFacts;
  /** Source constructs that still need a separate qualification before evaluation is safe. */
  readonly reasons: readonly string[];
  /** Independent source and identity gates, followed by exact retained state type requirements. */
  readonly evaluation: {
    /** Whether every evaluation requirement other than retained state types is satisfied. */
    readonly sourceQualified: boolean;
    /** State type obligations keyed by canonical objects and preservation identities. */
    readonly stateValues: readonly CompatibleStateValueObligation[];
  };
  /** Component details keyed by their canonical source object for same-analysis joins. */
  readonly components: ReadonlyMap<object, CompatibleComponentAnalysis>;
  /** ESM import bindings collected for module dependency analysis. */
  readonly imports: readonly CompatibleBinding[];
  /** Canonical reference identities mapped to their resolved lexical origins. */
  readonly bindings: ReadonlyMap<string, CompatibleBinding>;
}

interface JoinedNativeMarkupContextRow {
  readonly row: CheckedNativeMarkupContext["rows"][number];
  readonly preservation?: string;
  readonly element?: CanonicalElement;
  readonly renderedComponent?: AnalyzedRenderComponent;
  readonly joined: boolean;
}

interface NativeMarkupElementAttempt {
  readonly preservation: string;
  readonly element: CanonicalElement;
  readonly renderedComponent: AnalyzedRenderComponent;
}

/** @internal Private join retained for the exact compatible render plan and emitted module. */
export interface NativeMarkupCompatibleAnalysisCapture {
  readonly analysis: CompatibleAnalysis;
  /** Exact compatible identity captured from the emission options used for this analysis. */
  readonly compatibleIdentity: string;
  /** Revision selected by the same captured compatible options and emitted facts. */
  readonly compatibleRevision: string;
  readonly context: CheckedNativeMarkupContext;
  readonly module: CanonicalModule;
  readonly rendered: RenderPlanAnalysis;
  readonly renderedComponentMap: RenderPlanAnalysis["components"];
  readonly compatibleComponentMap: CompatibleAnalysis["components"];
  readonly renderedComponents: readonly {
    readonly source: object;
    readonly component: AnalyzedRenderComponent;
    readonly id: string;
  }[];
  readonly compatibleComponents: readonly {
    readonly source: object;
    readonly component: CompatibleComponentAnalysis;
    readonly preservation: string;
  }[];
  readonly mapAuthoredOffset: ((offset: number) => number) | undefined;
  readonly moduleFingerprint: string;
  readonly renderPlanFingerprint: string;
  readonly nativeMarkupFactsFingerprint: string;
  readonly rows: readonly JoinedNativeMarkupContextRow[];
  /** Every canonical element visited in component roots, including unsupported terminal targets. */
  readonly elements: readonly NativeMarkupElementAttempt[];
}

const nativeMarkupContextByRenderPlan = new WeakMap<
  CompiledRenderPlan,
  NativeMarkupCompatibleAnalysisCapture
>();
const nativeMapEntries = Map.prototype.entries;
const nativeMapSizeGetter = Object.getOwnPropertyDescriptor(Map.prototype, "size")?.get;

function actualNativeMapEntries<K, V>(
  map: ReadonlyMap<K, V>,
): readonly (readonly [K, V])[] | undefined {
  try {
    if (
      !nativeMapSizeGetter ||
      Object.getPrototypeOf(map) !== Map.prototype ||
      Reflect.ownKeys(map).length !== 0
    )
      return undefined;

    const size = Reflect.apply(nativeMapSizeGetter, map, []) as number;
    const entries = [...nativeMapEntries.call(map as Map<K, V>)].map(([key, value]) =>
      Object.freeze([key, value] as const),
    );

    return size === entries.length ? Object.freeze(entries) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @internal Read the private JSX-context join only for the exact emitted IR and render plan.
 * @param module Canonical IR object retained from the compatible analysis.
 * @param plan Exact public plan object emitted by that analysis.
 * @returns The authentic joined analysis while all identities and fingerprints remain current.
 */
export function checkedNativeMarkupJoinForEmission(
  module: CanonicalModule,
  plan: CompiledRenderPlan,
): NativeMarkupCompatibleAnalysisCapture | undefined {
  try {
    const capture = nativeMarkupContextByRenderPlan.get(plan);
    const renderedComponents = capture
      ? actualNativeMapEntries(capture.rendered.components)
      : undefined;
    const compatibleComponents = capture
      ? actualNativeMapEntries(capture.analysis.components)
      : undefined;

    if (!capture || !isCurrentCheckedNativeMarkupContext(capture.context)) return undefined;

    return nativeMarkupJoinCaptureIsIntact(
      capture,
      module,
      plan,
      renderedComponents,
      compatibleComponents,
    )
      ? capture
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @internal Revalidate a previously sealed join after its checking session is disposed.
 * @param capture Exact private capture retained by the sealed typing binding.
 * @param module The emitted canonical IR object.
 * @param plan The emitted plan object from the same CompileResult.
 * @returns Whether the private capture still matches its sealed source and emitted identities.
 */
export function retainedNativeMarkupJoinForSealedEmission(
  capture: NativeMarkupCompatibleAnalysisCapture,
  module: CanonicalModule,
  plan: CompiledRenderPlan,
): boolean {
  try {
    const current = nativeMarkupContextByRenderPlan.get(plan);
    const renderedComponents = current
      ? actualNativeMapEntries(current.rendered.components)
      : undefined;
    const compatibleComponents = current
      ? actualNativeMapEntries(current.analysis.components)
      : undefined;

    return (
      current === capture &&
      isRetainedCheckedNativeMarkupContext(capture.context) &&
      nativeMarkupJoinCaptureIsIntact(
        capture,
        module,
        plan,
        renderedComponents,
        compatibleComponents,
      )
    );
  } catch {
    return false;
  }
}

function nativeMarkupJoinCaptureIsIntact(
  capture: NativeMarkupCompatibleAnalysisCapture,
  module: CanonicalModule,
  plan: CompiledRenderPlan,
  renderedComponents: readonly (readonly [object, AnalyzedRenderComponent])[] | undefined,
  compatibleComponents: readonly (readonly [object, CompatibleComponentAnalysis])[] | undefined,
): boolean {
  return (
    capture.module === module &&
    capture.analysis.facts.revision === capture.compatibleRevision &&
    capture.compatibleIdentity.length > 0 &&
    capture.compatibleRevision.length > 0 &&
    capture.rendered.plan === plan &&
    capture.rendered.components === capture.renderedComponentMap &&
    capture.analysis.components === capture.compatibleComponentMap &&
    capture.mapAuthoredOffset === capture.context.mapOffset &&
    hash(module) === capture.moduleFingerprint &&
    hash(plan) === capture.renderPlanFingerprint &&
    capture.nativeMarkupFactsFingerprint ===
      nativeMarkupFactsFingerprint(capture.analysis.facts.components) &&
    renderedComponents !== undefined &&
    compatibleComponents !== undefined &&
    renderedComponents.length === capture.renderedComponents.length &&
    capture.renderedComponents.every(
      ({ source, component, id }) =>
        component.source === source &&
        component.id === id &&
        renderedComponents.some(
          ([currentSource, currentComponent]) =>
            currentSource === source && currentComponent === component,
        ),
    ) &&
    compatibleComponents.length === capture.compatibleComponents.length &&
    capture.compatibleComponents.every(
      ({ source, component, preservation }) =>
        component.preservation === preservation &&
        compatibleComponents.some(
          ([currentSource, currentComponent]) =>
            currentSource === source && currentComponent === component,
        ),
    ) &&
    nativeMarkupOperationPopulationIsComplete(
      capture.module,
      renderedComponents,
      compatibleComponents,
      plan,
      capture.elements,
      capture.rows,
      capture.context,
    ) &&
    capture.rows.length === capture.context.rows.length &&
    new Set(capture.rows.map((row) => row.row)).size === capture.rows.length &&
    capture.context.rows.every(
      (sourceRow) => capture.rows.filter((row) => row.row === sourceRow).length === 1,
    ) &&
    capture.rows.every((row) => {
      if (!capture.context.rows.includes(row.row) || !row.joined) return false;

      const renderedComponent = row.renderedComponent;
      const operation = row.element?.occurrence;

      if (!row.preservation || !operation || !row.element || !renderedComponent) return false;

      const componentPlanMatches = plan.components.filter(
        (component) => component.id === renderedComponent.id,
      );
      const analysisOperationMatches = renderedComponent.operations.filter(
        (item) => item.id === operation && item.kind === "element",
      );
      const planOperationMatches = componentPlanMatches[0]?.operations.filter(
        (item) => item.id === operation && item.kind === "element",
      );

      return (
        operation.length <= MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH &&
        componentPlanMatches.length === 1 &&
        analysisOperationMatches.length === 1 &&
        planOperationMatches?.length === 1 &&
        capture.rows.filter(
          (candidate) =>
            candidate.preservation === row.preservation &&
            candidate.element?.occurrence === operation,
        ).length === 1 &&
        renderedComponents.some(
          ([source, component]) =>
            source === renderedComponent.source && component === renderedComponent,
        ) &&
        compatibleComponents.some(
          ([source, component]) =>
            source === renderedComponent.source && component.preservation === row.preservation,
        )
      );
    })
  );
}

function nativeMarkupFactsFingerprint(components: CompiledCompatibleFacts["components"]): string {
  return hash(components.map(({ preservation, nativeMarkup }) => ({ preservation, nativeMarkup })));
}

function canonicalNativeMarkupElements(
  module: CanonicalModule,
): readonly CanonicalElement[] | undefined {
  const elements: CanonicalElement[] = [];
  const active = new WeakSet<object>();

  const visit = (value: unknown): boolean => {
    if (Array.isArray(value)) {
      if (active.has(value)) return false;

      try {
        const length = Object.getOwnPropertyDescriptor(value, "length");
        const keys = Reflect.ownKeys(value);

        if (
          Object.getPrototypeOf(value) !== Array.prototype ||
          !length ||
          !Object.prototype.hasOwnProperty.call(length, "value") ||
          !Number.isSafeInteger(length.value) ||
          (length.value as number) < 0 ||
          keys.length !== (length.value as number) + 1 ||
          !keys.includes("length")
        )
          return false;

        active.add(value);

        for (let index = 0; index < (length.value as number); index++) {
          const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

          if (
            !descriptor ||
            !descriptor.enumerable ||
            !Object.prototype.hasOwnProperty.call(descriptor, "value") ||
            !visit(descriptor.value)
          )
            return false;
        }

        return true;
      } catch {
        return false;
      } finally {
        active.delete(value);
      }
    }

    if (typeof value !== "object" || value === null) return true;
    if (active.has(value)) return false;

    try {
      const prototype = Object.getPrototypeOf(value);

      if (prototype !== Object.prototype && prototype !== null) return false;
      active.add(value);

      const descriptors = Object.getOwnPropertyDescriptors(value);

      if (
        descriptors.kind &&
        Object.prototype.hasOwnProperty.call(descriptors.kind, "value") &&
        descriptors.kind.value === "element"
      ) {
        elements.push(value as CanonicalElement);
        if (elements.length > MAX_COMPILED_NATIVE_MARKUP_SITES) return false;
      }

      for (const key of Reflect.ownKeys(descriptors)) {
        if (key === "span" || key === "diagnostics") continue;
        if (typeof key !== "string") return false;
        const descriptor = descriptors[key];

        if (
          !descriptor ||
          !Object.prototype.hasOwnProperty.call(descriptor, "value") ||
          !visit(descriptor.value)
        )
          return false;
      }

      return true;
    } catch {
      return false;
    } finally {
      active.delete(value);
    }
  };

  return visit(module) ? Object.freeze(elements) : undefined;
}

function nativeMarkupOperationPopulationIsComplete(
  module: CanonicalModule,
  renderedComponents: readonly (readonly [object, AnalyzedRenderComponent])[],
  compatibleComponents: readonly (readonly [object, CompatibleComponentAnalysis])[],
  plan: CompiledRenderPlan,
  elements: readonly NativeMarkupElementAttempt[],
  rows: readonly JoinedNativeMarkupContextRow[],
  context: CheckedNativeMarkupContext,
): boolean {
  const canonicalElements = canonicalNativeMarkupElements(module);
  const planComponents = plan.components;

  if (
    !canonicalElements ||
    renderedComponents.length !== planComponents.length ||
    compatibleComponents.length !== renderedComponents.length ||
    new Set(planComponents.map((component) => component.id)).size !== planComponents.length ||
    new Set(compatibleComponents.map(([, component]) => component.preservation)).size !==
      compatibleComponents.length
  )
    return false;

  const renderedById = new Map<string, readonly [object, AnalyzedRenderComponent]>();
  const compatibleBySource = new Map<object, CompatibleComponentAnalysis>();

  for (const entry of renderedComponents) {
    const [source, component] = entry;

    if (!component.id || source !== component.source || renderedById.has(component.id))
      return false;

    renderedById.set(component.id, entry);
  }

  for (const [source, component] of compatibleComponents) {
    if (compatibleBySource.has(source) || !component.preservation) return false;
    compatibleBySource.set(source, component);
  }

  if (renderedComponents.some(([source]) => !compatibleBySource.has(source))) return false;

  const operationKey = (componentId: string, operation: string): string =>
    JSON.stringify([componentId, operation]);
  const expectedKeys = new Set<string>();

  for (const component of planComponents) {
    const rendered = renderedById.get(component.id);

    if (!rendered || rendered[1].source !== rendered[0]) return false;

    for (const operation of component.operations) {
      if (operation.kind !== "element") continue;

      if (!operation.id || operation.id.length > MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH)
        return false;

      const key = operationKey(component.id, operation.id);

      if (expectedKeys.has(key)) return false;
      expectedKeys.add(key);
    }
  }

  if (expectedKeys.size > MAX_COMPILED_NATIVE_MARKUP_SITES || expectedKeys.size !== elements.length)
    return false;

  const elementsByOperation = new Map<string, NativeMarkupElementAttempt>();

  for (const attempt of elements) {
    const { preservation, element, renderedComponent } = attempt;
    const key = operationKey(renderedComponent.id, element.occurrence);
    const rendered = renderedById.get(renderedComponent.id);
    const compatible = compatibleBySource.get(renderedComponent.source);

    if (
      !preservation ||
      !element.occurrence ||
      element.occurrence.length > MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH ||
      !expectedKeys.has(key) ||
      elementsByOperation.has(key) ||
      rendered?.[0] !== renderedComponent.source ||
      rendered?.[1] !== renderedComponent ||
      compatible?.preservation !== preservation
    )
      return false;

    elementsByOperation.set(key, attempt);
  }

  if ([...expectedKeys].some((key) => !elementsByOperation.has(key))) return false;

  const nativeElements = elements.filter(({ element }) => element.namespace !== "terminal");
  const joinedByOperation = new Map<string, JoinedNativeMarkupContextRow>();
  const joinedByRow = new Map<
    CheckedNativeMarkupContext["rows"][number],
    JoinedNativeMarkupContextRow
  >();

  const canonicalElementSet = new Set(canonicalElements);
  const attemptedElementSet = new Set(elements.map(({ element }) => element));

  if (
    canonicalElements.length !== elements.length ||
    canonicalElementSet.size !== canonicalElements.length ||
    attemptedElementSet.size !== elements.length ||
    elements.some(({ element }) => !canonicalElementSet.has(element))
  )
    return false;

  for (const row of rows) {
    const element = row.element;
    const renderedComponent = row.renderedComponent;

    if (!element || !renderedComponent || !row.preservation) return false;

    const key = operationKey(renderedComponent.id, element.occurrence);
    const attempt = elementsByOperation.get(key);

    if (
      !attempt ||
      attempt.element !== element ||
      attempt.renderedComponent !== renderedComponent ||
      attempt.preservation !== row.preservation ||
      joinedByOperation.has(key) ||
      joinedByRow.has(row.row)
    )
      return false;

    joinedByOperation.set(key, row);
    joinedByRow.set(row.row, row);
  }

  if (
    nativeElements.length !== context.rows.length ||
    context.rows.length !== context.viewCapture.projections.length ||
    rows.length !== context.rows.length ||
    joinedByOperation.size !== nativeElements.length ||
    nativeElements.some(
      ({ element, renderedComponent }) =>
        !joinedByOperation.get(operationKey(renderedComponent.id, element.occurrence))?.joined,
    ) ||
    elements.some(
      ({ element, renderedComponent }) =>
        element.namespace === "terminal" &&
        joinedByOperation.has(operationKey(renderedComponent.id, element.occurrence)),
    ) ||
    joinedByRow.size !== rows.length
  )
    return false;

  return context.rows.every((sourceRow) => {
    const joined = joinedByRow.get(sourceRow);

    if (!joined) return false;
    const element = joined.element;
    const renderedComponent = joined.renderedComponent;

    return Boolean(
      element &&
      renderedComponent &&
      joinedByOperation.get(operationKey(renderedComponent.id, element.occurrence)) === joined,
    );
  });
}

/** Analyze canonical component source without executing authored code.
 * @param module Canonical module whose source bindings and component bodies are inspected.
 * @param rendered Render-plan analysis that identifies component functions, state calls, and
 * effect continuations.
 * @param clients Resolved client bindings used to distinguish framework operations from ordinary imports.
 * @param options Module identity, candidate revision, required CSS, and dependency proofs for this analysis.
 * @param nativeMarkupContext Private context rows issued by the exact live checker session, when retained.
 * @param mapAuthoredOffset The original normalized-to-authored map for the captured analysis.
 * @returns Source-derived module and component facts for later compiler stages.
 * @remarks This function never executes authored code. It can carry checker-issued native props-
 * object context into local component facts, but cannot issue the sealed project cohort or prove
 * native binding, route, or policy. The separate private capture issuer must validate those joins.
 */
export function analyzeCompatiblePlan(
  module: CanonicalModule,
  rendered: RenderPlanAnalysis,
  clients: ReadonlyMap<string, ClientBinding>,
  options: CompatibleCompileOptions,
  nativeMarkupContext?: CheckedNativeMarkupContext,
  mapAuthoredOffset?: (offset: number) => number,
): CompatibleAnalysis {
  const moduleIdentity = `module/${hash(options.identity)}`;
  const bindings = new Map<string, CompatibleBinding>();
  const paths = new Map<object, string>();
  const imports: CompatibleBinding[] = [];
  const reasons: string[] = [];
  const stateValueObligations: CompatibleStateValueObligation[] = [];
  const components = new Map<object, CompatibleComponentAnalysis>();
  const stateCalls = new Set<object>();
  const nativeMarkupElements: NativeMarkupElementAttempt[] = [];
  const nativeMarkupJoins: JoinedNativeMarkupContextRow[] = [];
  const usedNativeMarkupRows = new Set<number>();
  const nativeMarkupJoinPositions = new Map<number, number>();
  const nativeMarkupContextIsCurrent = Boolean(
    nativeMarkupContext &&
    isCurrentCheckedNativeMarkupContext(nativeMarkupContext) &&
    mapAuthoredOffset &&
    nativeMarkupContext.mapOffset === mapAuthoredOffset,
  );

  const resolveMarkupRange =
    nativeMarkupContext && nativeMarkupContextIsCurrent && nativeMarkupContext.rows.length > 0
      ? authoredMarkupRangeResolver(nativeMarkupContext.sourceAnalysis)
      : undefined;
  const joinNativeMarkupElement = (
    element: CanonicalElement,
    preservation: string,
    renderedComponent: AnalyzedRenderComponent,
  ): void => {
    if (!nativeMarkupContext || !resolveMarkupRange) return;

    const authored = resolveMarkupRange(element.span, { kind: "element", name: element.tag });

    if (!authored) return;

    const matches = nativeMarkupContext.rows.flatMap((row, index) =>
      row.projection.authoredElementSpan.start === authored.start &&
      row.projection.authoredElementSpan.end === authored.end &&
      row.projection.tag === element.tag &&
      row.projection.namespace === element.namespace
        ? [{ row, index }]
        : [],
    );

    if (matches.length !== 1) return;

    const [match] = matches;

    if (!match) return;

    const previousPosition = nativeMarkupJoinPositions.get(match.index);

    if (previousPosition !== undefined) {
      const previous = nativeMarkupJoins[previousPosition];

      if (previous) nativeMarkupJoins[previousPosition] = { ...previous, joined: false };
      nativeMarkupJoins.push({
        row: match.row,
        preservation,
        element,
        renderedComponent,
        joined: false,
      });
      return;
    }

    usedNativeMarkupRows.add(match.index);
    nativeMarkupJoinPositions.set(match.index, nativeMarkupJoins.length);
    nativeMarkupJoins.push({
      row: match.row,
      preservation,
      element,
      renderedComponent,
      joined:
        nativeMarkupContext.viewCapture.complete &&
        match.row.projection.complete &&
        match.row.projection.namespace !== "terminal" &&
        nativeMarkupPropertiesJoin(match.row.projection, element, resolveMarkupRange),
    });
  };

  for (const component of rendered.components.values())
    for (const call of component.stateSites.keys()) stateCalls.add(call);

  const bindPattern = (
    pattern: CanonicalPattern,
    path: string,
    mutable: boolean,
    parameter: boolean,
    initializer?: CanonicalExpression | null,
  ): void => {
    if (pattern.kind === "identifier") {
      if (pattern.bindingId)
        bindings.set(pattern.bindingId, {
          id: pattern.bindingId,
          name: pattern.name,
          slot: `${moduleIdentity}/binding/${path}`,
          mutable,
          parameter,
          ...(initializer === undefined ? {} : { initializer }),
        });

      return;
    }

    if (pattern.kind === "default")
      return bindPattern(pattern.left, `${path}/default`, mutable, parameter);

    if (pattern.kind === "rest")
      return bindPattern(pattern.argument, `${path}/rest`, mutable, parameter);

    if (pattern.kind === "array") {
      pattern.elements.forEach((item, index) => {
        if (item) bindPattern(item, `${path}/${index}`, mutable, parameter);
      });

      return;
    }

    pattern.properties.forEach((property, index) =>
      bindPattern(property.value, `${path}/${index}`, mutable, parameter),
    );

    if (pattern.rest) bindPattern(pattern.rest, `${path}/rest`, mutable, parameter);
  };
  const index = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      value.forEach((item, position) => index(item, `${path}/${position}`));

      return;
    }

    if (!record(value)) return;

    paths.set(value, path);

    if (value.kind === "variable") {
      const statement = value as unknown as Extract<CanonicalStatement, { kind: "variable" }>;

      statement.declarations.forEach((declaration, position) =>
        bindPattern(
          declaration.pattern,
          `${path}/${position}`,
          statement.declarationKind !== "const",
          false,
          declaration.initializer && !isCanonicalChild(declaration.initializer)
            ? declaration.initializer
            : undefined,
        ),
      );
    }

    if (["function", "arrow", "function-expression"].includes(String(value.kind))) {
      const fn = value as unknown as AnalyzedRenderComponent["source"];

      fn.parameters.forEach((parameter, position) =>
        bindPattern(parameter, `${path}/parameter/${position}`, true, true),
      );

      if (fn.kind === "function" && fn.bindingId)
        bindings.set(fn.bindingId, {
          id: fn.bindingId,
          name: fn.name,
          slot: `${moduleIdentity}/binding/${path}`,
          mutable: false,
          parameter: false,
          declaration: fn,
        });
    }

    if (value.kind === "import") {
      const statement = value as unknown as Extract<CanonicalStatement, { kind: "import" }>;

      for (const specifier of statement.specifiers) {
        if (!specifier.bindingId) continue;

        const client = clients.get(specifier.bindingId);

        if (client?.kind === "namespace" || client?.kind === "operation") continue;

        if (client?.kind === "navigation-marker" || client?.kind === "navigation-namespace")
          reasons.push("Navigation imports require retained-capability qualification");

        const binding: CompatibleBinding = {
          id: specifier.bindingId,
          name: specifier.local,
          slot: `${moduleIdentity}/import/${statement.source}/${specifier.kind === "named" ? specifier.imported : specifier.kind}`,
          mutable: false,
          parameter: false,
          imported: {
            source: statement.source,
            name: specifier.kind === "named" ? specifier.imported : specifier.kind,
            kind: specifier.kind,
          },
        };

        bindings.set(binding.id, binding);

        imports.push(binding);
      }
    }

    for (const [key, child] of Object.entries(value))
      if (key !== "span" && key !== "diagnostics") index(child, `${path}/${key}`);
  };

  index(module.body, "module");

  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);

    if (!record(value)) return value;

    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([key]) =>
            !["span", "diagnostics", "occurrence"].includes(key) &&
            !(
              key === "props" &&
              ["function", "arrow", "function-expression"].includes(String(value.kind))
            ) &&
            !(
              key === "name" &&
              (typeof value.bindingId === "string" || typeof value.referenceId === "string")
            ),
        )
        .map(([key, child]) => [
          key,
          ["bindingId", "referenceId", "nameBindingId"].includes(key) && typeof child === "string"
            ? (bindings.get(child)?.slot ??
              (clients.has(child)
                ? clientProof(clients.get(child)!)
                : child.startsWith("unresolved/")
                  ? child
                  : "unproved-origin"))
            : normalize(child),
        ]),
    );
  };
  const references = (value: unknown, found = new Set<string>()): Set<string> => {
    if (Array.isArray(value)) {
      for (const child of value) references(child, found);
    } else if (record(value)) {
      if (typeof value.referenceId === "string") found.add(value.referenceId);

      for (const [key, child] of Object.entries(value))
        if (key !== "span" && key !== "diagnostics") references(child, found);
    }

    return found;
  };
  const importOrigins = (
    value: unknown,
    found = new Set<string>(),
    visited = new Set<string>(),
  ): Set<string> => {
    for (const id of references(value)) {
      if (visited.has(id)) continue;

      visited.add(id);
      const binding = bindings.get(id);

      if (!binding) continue;

      if (binding.imported) {
        found.add(binding.slot);

        continue;
      }

      importOrigins(binding.declaration ?? binding.initializer, found, visited);
    }

    return found;
  };
  const reassigned = new Set<string>();
  const collectAssignments = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const child of value) collectAssignments(child);

      return;
    }

    if (!record(value)) return;

    if (
      ["this", "super", "new-target"].includes(String(value.kind)) ||
      (value.kind === "identifier" &&
        value.name === "arguments" &&
        (!value.referenceId || value.referenceId === "unresolved/arguments"))
    )
      reasons.push("Lexical receiver or arguments provenance requires compatibility qualification");

    if (value.kind === "assignment") for (const id of references(value.left)) reassigned.add(id);

    if (value.kind === "unary" && ["++", "--", "delete"].includes(String(value.operator)))
      for (const id of references(value.argument)) reassigned.add(id);

    for (const [key, child] of Object.entries(value))
      if (key !== "span" && key !== "diagnostics") collectAssignments(child);
  };

  collectAssignments(module.body);

  const callbackProven = (expression: CanonicalExpression, seen = new Set<string>()): boolean => {
    if (expression.kind === "arrow" || expression.kind === "function-expression") return true;

    if (
      expression.kind !== "identifier" ||
      !expression.referenceId ||
      seen.has(expression.referenceId)
    )
      return false;

    const binding = bindings.get(expression.referenceId);

    if (!binding || binding.mutable || reassigned.has(binding.id)) return false;

    if (binding.declaration) return !rendered.components.has(binding.declaration);

    return binding.initializer
      ? callbackProven(binding.initializer, new Set(seen).add(binding.id))
      : false;
  };
  const eventOptions = (
    expression: CanonicalExpression,
  ): Readonly<Record<string, boolean>> | undefined => {
    const options: Record<string, boolean> = { capture: false, once: false, passive: false };

    if (callbackProven(expression)) return options;

    if (expression.kind !== "array" || expression.elements.length !== 2) return;

    const handler = expression.elements[0];
    const descriptor = expression.elements[1];

    if (
      !handler ||
      handler.kind === "spread" ||
      !callbackProven(handler) ||
      descriptor?.kind !== "object"
    )
      return;

    for (const property of descriptor.properties) {
      if (
        property.kind !== "property" ||
        property.method ||
        (property.propertyKind !== undefined && property.propertyKind !== "init")
      )
        return;

      const key =
        typeof property.key === "string"
          ? property.key
          : property.key.kind === "literal" && typeof property.key.value === "string"
            ? property.key.value
            : undefined;

      if (
        !key ||
        !["capture", "once", "passive"].includes(key) ||
        property.value.kind !== "literal" ||
        typeof property.value.value !== "boolean"
      )
        return;

      options[key] = property.value.value;
    }

    return options;
  };
  const primitive = (
    value: CanonicalExpression | null | undefined,
    seen = new Set<string>(),
  ): string | undefined => {
    if (!value) return;

    if (value.kind === "literal") return value.value === null ? "null" : typeof value.value;

    if (value.kind === "undefined") return "undefined";

    if (value.kind === "template") return "string";

    if (
      value.kind === "binary" &&
      ["===", "!==", "==", "!=", "<", ">", "<=", ">=", "in", "instanceof"].includes(value.operator)
    )
      return "boolean";

    if (value.kind === "binary" && value.operator === "+") {
      const left = primitive(value.left, new Set(seen));
      const right = primitive(value.right, new Set(seen));

      return left === "string" || right === "string"
        ? "string"
        : left === "number" && right === "number"
          ? "number"
          : undefined;
    }

    if (value.kind === "sequence")
      return primitive(value.expressions[value.expressions.length - 1], seen);

    if (value.kind === "identifier") {
      const id = value.referenceId ?? "";
      const binding = bindings.get(id);

      if (
        !binding ||
        binding.imported ||
        binding.mutable ||
        binding.parameter ||
        reassigned.has(binding.id) ||
        seen.has(id)
      )
        return;

      seen.add(id);

      return primitive(binding.initializer, seen);
    }

    if (value.kind === "call" && value.callee.kind === "identifier") {
      const id = value.callee.referenceId ?? "";
      const binding = bindings.get(id);

      if (
        !binding ||
        binding.imported ||
        binding.mutable ||
        binding.parameter ||
        reassigned.has(binding.id) ||
        seen.has(id)
      )
        return;

      seen.add(id);
      const initializer = binding.initializer;

      if (initializer && stateCalls.has(initializer))
        return primitive(
          (initializer as Extract<CanonicalExpression, { kind: "call" }>)
            .arguments[0] as CanonicalExpression,
          seen,
        );

      const fn = binding.declaration ?? binding.initializer;

      if (!fn || !["function", "arrow", "function-expression"].includes(fn.kind)) return;

      const source = fn as AnalyzedRenderComponent["source"];

      if (source.kind === "arrow" && source.expressionBody)
        return isCanonicalChild(source.body)
          ? undefined
          : primitive(source.body as CanonicalExpression, seen);

      const body = source.body as { readonly body: readonly CanonicalStatement[] };
      const last = body.body[body.body.length - 1];

      if (
        body.body.some(
          (statement) => !["expression", "variable", "function", "return"].includes(statement.kind),
        ) ||
        body.body.filter((statement) => statement.kind === "return").length !== 1
      )
        return;

      return last?.kind === "return" && last.argument && !isCanonicalChild(last.argument)
        ? primitive(last.argument, seen)
        : undefined;
    }

    return;
  };
  const dependencyProof = (value: unknown, seen = new Set<string>()): unknown => {
    const dependencies: unknown[] = [];
    const dynamicImports = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const child of node) dynamicImports(child);

        return;
      }

      if (!record(node)) return;

      if (node.kind === "import-expression") {
        const operand = node.source;
        const specifier =
          record(operand) && operand.kind === "literal" && typeof operand.value === "string"
            ? operand.value
            : undefined;
        const proof = specifier ? options.dependencies?.[specifier] : undefined;

        if (!proof) reasons.push("A dynamic import has no resolved transitive compatibility proof");

        dependencies.push({ dynamicImport: specifier ?? "unproved", proof: proof ?? "unproved" });
      }

      for (const [key, child] of Object.entries(node))
        if (key !== "span" && key !== "diagnostics") dynamicImports(child);
    };

    dynamicImports(value);

    for (const id of references(value)) {
      if (seen.has(id)) continue;

      seen.add(id);
      const binding = bindings.get(id);

      if (!binding) {
        if (!clients.has(id) && !id.startsWith("unresolved/"))
          reasons.push("A callback capture has no resolved lexical-origin proof");

        continue;
      }

      if (binding.imported) {
        const proof = options.dependencies?.[binding.imported.source];

        if (!proof)
          reasons.push(
            `Imported dependency ${binding.imported.source} has no transitive compatibility proof`,
          );

        dependencies.push({ origin: binding.slot, dependency: proof ?? "unproved" });
      } else if (binding.initializer && stateCalls.has(binding.initializer)) {
        const creation = binding.initializer as Extract<CanonicalExpression, { kind: "call" }>;

        dependencies.push({
          origin: binding.slot,
          operation: "state",
          type: primitive(creation.arguments[0] as CanonicalExpression) ?? "unproved",
        });
      } else
        dependencies.push({
          origin: binding.slot,
          value: dependencyProof(binding.declaration ?? binding.initializer, seen),
        });
    }

    return { value: normalize(value), dependencies };
  };
  const componentPreservations = new Map<object, string>();

  for (const renderedComponent of rendered.components.values())
    componentPreservations.set(
      renderedComponent.source,
      `${moduleIdentity}/component/${paths.get(renderedComponent.source)}`,
    );

  const componentTargetForBinding = (
    id: string | undefined,
    seen = new Set<string>(),
  ):
    | { readonly component: string }
    | {
        readonly imported: Omit<CompatibleImportOrigin, "localName"> & {
          readonly kind: "named" | "default" | "namespace";
        };
      }
    | undefined => {
    if (!id || seen.has(id)) return undefined;

    seen.add(id);
    const binding = bindings.get(id);

    if (!binding || binding.mutable || reassigned.has(id)) return undefined;

    if (binding.imported)
      return {
        imported: {
          origin: binding.slot,
          binding: binding.id,
          source: binding.imported.source,
          kind: binding.imported.kind,
          name: binding.imported.name,
        },
      };

    const source =
      binding.declaration ??
      (binding.initializer && !isCanonicalChild(binding.initializer)
        ? binding.initializer
        : undefined);
    const component = source ? componentPreservations.get(source) : undefined;

    if (component) return { component };

    if (binding.initializer?.kind === "identifier")
      return componentTargetForBinding(binding.initializer.referenceId, seen);

    if (binding.initializer?.kind === "sequence") {
      const last = binding.initializer.expressions.at(-1);

      if (last?.kind === "identifier") return componentTargetForBinding(last.referenceId, seen);

      if (last && (last.kind === "arrow" || last.kind === "function-expression")) {
        const nested = componentPreservations.get(last);

        return nested ? { component: nested } : undefined;
      }
    }

    return undefined;
  };
  const componentTarget = (value: unknown): ReturnType<typeof componentTargetForBinding> => {
    if (!record(value)) return undefined;

    if (value.kind === "sequence") {
      const expressions = value.expressions;

      return Array.isArray(expressions) ? componentTarget(expressions.at(-1)) : undefined;
    }

    if (value.kind === "identifier") {
      if (typeof value.referenceId !== "string") return undefined;

      const target = componentTargetForBinding(value.referenceId);

      return target && "imported" in target && target.imported.kind === "namespace"
        ? undefined
        : target;
    }

    if (value.kind === "arrow" || value.kind === "function-expression") {
      const component = componentPreservations.get(value);

      return component ? { component } : undefined;
    }

    if (value.kind === "member" && value.computed === false) {
      const property = value.property;

      if (!record(property) || property.kind !== "identifier" || typeof property.name !== "string")
        return undefined;

      const object = value.object;
      const namespace =
        record(object) && object.kind === "identifier" && typeof object.referenceId === "string"
          ? componentTargetForBinding(object.referenceId)
          : undefined;

      if (namespace && "imported" in namespace && namespace.imported.kind === "namespace")
        return { imported: { ...namespace.imported, name: property.name } };
    }

    return undefined;
  };
  const componentCallsFor = (
    source: AnalyzedRenderComponent["source"],
  ): { readonly calls: readonly CompatibleComponentCall[]; readonly complete: boolean } => {
    const calls: CompatibleComponentCall[] = [];
    const visitedHelpers = new Set<string>();
    const visitedNodes = new WeakSet<object>();
    let complete = true;
    const visitCalls = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const child of value) visitCalls(child);

        return;
      }

      if (!record(value) || visitedNodes.has(value)) return;

      visitedNodes.add(value);

      if (value.kind === "component" || value.kind === "await-child") {
        const target = componentTarget(value.reference);
        const occurrence = typeof value.occurrence === "string" ? value.occurrence : "";
        const span =
          record(value.span) &&
          typeof value.span.start === "number" &&
          typeof value.span.end === "number" &&
          Number.isSafeInteger(value.span.start) &&
          Number.isSafeInteger(value.span.end) &&
          value.span.end > value.span.start
            ? { start: value.span.start, end: value.span.end }
            : undefined;

        if (!span) complete = false;

        if (occurrence && target && "component" in target)
          calls.push({
            occurrence,
            ...(span ? { callSite: span } : {}),
            component: target.component,
          });
        else if (occurrence && target && "imported" in target)
          calls.push({
            occurrence,
            ...(span ? { callSite: span } : {}),
            imported: target.imported,
          });
        else complete = false;

        for (const [key, child] of Object.entries(value))
          if (key !== "span" && key !== "diagnostics" && key !== "reference") visitCalls(child);

        return;
      }

      if (
        value.kind === "call" &&
        record(value.callee) &&
        value.callee.kind === "identifier" &&
        typeof value.callee.referenceId === "string"
      ) {
        const id = value.callee.referenceId;
        const binding = bindings.get(id);

        if (
          binding &&
          !binding.imported &&
          !binding.mutable &&
          !reassigned.has(id) &&
          !visitedHelpers.has(id)
        ) {
          const helper =
            binding.declaration ??
            (binding.initializer && !isCanonicalChild(binding.initializer)
              ? binding.initializer
              : undefined);

          if (
            helper &&
            !rendered.components.has(helper) &&
            (helper.kind === "function" ||
              helper.kind === "arrow" ||
              helper.kind === "function-expression")
          ) {
            visitedHelpers.add(id);
            visitCalls(helper);
          }
        }
      }

      for (const [key, child] of Object.entries(value))
        if (key !== "span" && key !== "diagnostics") visitCalls(child);
    };

    visitCalls(source);

    return {
      calls: calls.sort((left, right) => left.occurrence.localeCompare(right.occurrence)),
      complete,
    };
  };
  const descriptions: CompiledCompatibleFacts["components"][number][] = [];
  const retainedImports = imports.map((binding) => {
    const proof = options.dependencies?.[binding.imported!.source];

    if (!proof)
      reasons.push(
        `Imported dependency ${binding.imported!.source} has no transitive compatibility proof`,
      );

    return { origin: binding.slot, proof: proof ?? "unproved" };
  });

  for (const renderedComponent of rendered.components.values()) {
    const source = renderedComponent.source;
    const path = paths.get(source)!;
    const preservation = `${moduleIdentity}/component/${path}`;
    const environment: CompatibleBinding[] = [];
    const reads = new Map<object, string>();
    const retainedReads: unknown[] = [];
    const handlers = new Map<object, string>();
    const effects = new Map<object, string>();
    const body =
      source.kind === "arrow" && source.expressionBody
        ? undefined
        : (source.body as { readonly body: readonly CanonicalStatement[] });
    const roots = body?.body
      .filter((statement) => statement.kind === "return")
      .map((statement) => statement.argument) ?? [source.body];

    if (source.async)
      reasons.push(`Component ${preservation} requires asynchronous environment qualification`);

    if (!path.match(/^module\/\d+(\/declaration)?(\/declarations\/\d+\/initializer)?$/))
      reasons.push(`Component ${preservation} requires enclosing-instance factory qualification`);

    const addPattern = (pattern: CanonicalPattern): void => {
      for (const binding of bindings.values())
        if (patternContains(pattern, binding.id)) environment.push(binding);
    };

    for (const parameter of source.parameters) addPattern(parameter);

    for (const statement of body?.body ?? []) {
      if (statement.kind === "variable") {
        for (const declaration of statement.declarations) addPattern(declaration.pattern);
      } else if (statement.kind === "function" && statement.bindingId)
        environment.push(bindings.get(statement.bindingId)!);
      else if (statement.kind !== "return" && statement.kind !== "expression")
        reasons.push(`Component ${preservation} requires control-flow environment qualification`);
    }

    for (const binding of environment)
      if (
        (binding.declaration ||
          binding.initializer?.kind === "arrow" ||
          binding.initializer?.kind === "function-expression") &&
        (binding.mutable || reassigned.has(binding.id))
      )
        reasons.push(`Helper ${binding.slot} requires retained mutable-function qualification`);

    const slot = (node: object, kind: string): string =>
      `${preservation}/${kind}/${paths.get(node)}`;
    const native = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(native);

      if (!record(value)) return value;

      if (value.kind === "text" || value.kind === "dynamic-child") {
        if (value.kind === "dynamic-child" && !primitive(value.expression as CanonicalExpression)) {
          const expression = value.expression as CanonicalExpression;
          const callee = expression.kind === "call" ? expression.callee : undefined;
          const key =
            callee?.kind === "member" && !callee.computed && callee.property.kind === "identifier"
              ? callee.property.name
              : undefined;
          const mapped = key && "props" in source ? source.props?.[key] : undefined;
          const binding =
            callee?.kind === "member" && callee.object.kind === "identifier"
              ? bindings.get(callee.object.referenceId ?? "")
              : undefined;

          if (
            expression.kind === "call" &&
            expression.arguments.length === 0 &&
            !expression.optional &&
            callee?.kind === "member" &&
            !callee.optional &&
            binding?.parameter &&
            source.parameters[0]?.kind === "identifier" &&
            source.parameters[0].bindingId === binding.id &&
            mapped?.kind === "value"
          )
            retainedReads.push(dependencyProof(expression));
          else reasons.push(`Component ${preservation} requires dynamic child shape qualification`);
        }

        reads.set(value, slot(value, "read"));

        return { kind: value.kind };
      }

      if (value.kind === "conditional") {
        if (
          [value.consequent, value.alternate].some(
            (branch) => branch !== null && (!record(branch) || branch.kind !== "component"),
          )
        )
          reasons.push(
            `Component ${preservation} requires conditional native-factory slot qualification`,
          );

        reads.set(value, slot(value, "read"));

        return {
          kind: value.kind,
          consequent: native(value.consequent),
          alternate: native(value.alternate),
        };
      }

      if (["list", "await-child", "raw-html"].includes(String(value.kind)))
        reasons.push(`Component ${preservation} requires ${value.kind} continuation qualification`);

      if (value.kind === "element") {
        const element = value as unknown as Extract<
          import("./ir.ts").CanonicalChild,
          { kind: "element" }
        >;

        nativeMarkupElements.push({ element, preservation, renderedComponent });
        joinNativeMarkupElement(element, preservation, renderedComponent);

        return {
          kind: element.kind,
          tag: element.tag,
          namespace: element.namespace,
          attributes: element.attributes.map((attribute) => {
            if (attribute.kind === "event") {
              handlers.set(attribute, slot(attribute, "handler"));
              const options = eventOptions(attribute.expression);

              if (!options)
                reasons.push(
                  `Component ${preservation} requires event-option correspondence qualification`,
                );

              return { kind: attribute.kind, name: attribute.name, options: options ?? "unproved" };
            }

            if (attribute.kind === "dynamic" && attribute.mode !== "binding")
              reads.set(attribute, slot(attribute, "read"));

            return attribute.kind === "dynamic" && attribute.mode !== "binding"
              ? { kind: attribute.kind, mode: attribute.mode, name: attribute.name }
              : normalize(attribute);
          }),
          children: element.children.map(native),
        };
      }

      if (value.kind === "fragment") return { kind: value.kind, children: native(value.children) };

      return normalize(value);
    };
    const nativeHash = hash(roots.map(native));
    const stateSlots: CompiledCompatibleFacts["components"][number]["stateSlots"][number][] = [];

    for (const binding of environment) {
      if (!binding.initializer || !stateCalls.has(binding.initializer)) continue;

      const creation = binding.initializer as Extract<CanonicalExpression, { kind: "call" }>;
      const type = primitive(creation.arguments[0] as CanonicalExpression);
      const valueType: CompiledTypeEvidence = type
        ? {
            kind: "structural",
            schema: 1,
            algorithm: "hir-state-primitive-v1",
            digest: hash({ algorithm: "hir-state-primitive-v1", kind: "primitive", name: type }),
          }
        : { kind: "unproved", reason: "incomplete-capture" };

      const stateFact = Object.freeze({
        preservation: binding.slot,
        originHash: hash({ owner: preservation, origin: binding.slot }),
        configurationHash: hash({
          operation: "client.state",
          arguments: normalize(creation.arguments.slice(1)),
        }),
        valueType,
        initializerHash: hash(dependencyProof(creation.arguments[0])),
      });

      stateSlots.push(stateFact);

      if (!type)
        stateValueObligations.push(
          Object.freeze({
            component: source,
            componentPreservation: preservation,
            call: creation,
            slot: binding.slot,
            fact: stateFact,
          }),
        );
    }

    const effectFacts: CompiledCompatibleFacts["components"][number]["effects"][number][] = [];

    for (const continuation of renderedComponent.continuations) {
      if (continuation.kind !== "effect") continue;

      const id = slot(continuation.source, "effect");

      effects.set(continuation.source, id);

      effectFacts.push({
        preservation: id,
        scopeHash: hash({
          owner: preservation,
          origin: paths.get(continuation.source),
          captures: [...references(continuation.value)]
            .map((id) => bindings.get(id)?.slot ?? (clients.has(id) ? "client" : id))
            .sort(),
        }),
        transitiveHash: hash(dependencyProof(continuation.value)),
      });
    }

    const rebindProof = roots.map((root) => dependencyProof(root));
    const importedOrigins = new Set<string>();
    const componentCalls = componentCallsFor(source);

    importOrigins(source, importedOrigins);

    if (!componentCalls.complete)
      reasons.push(
        `Component ${preservation} has a component invocation without a resolved lexical target`,
      );

    components.set(source, {
      source,
      preservation,
      environment,
      importOrigins: [...importedOrigins].sort(),
      componentCalls: componentCalls.calls,
      componentCallsComplete: componentCalls.complete,
      reads,
      handlers,
      effects,
    });

    descriptions.push({
      preservation,
      ownerHash: hash({
        owner: preservation,
        parameters: normalize(source.parameters),
        calls: roots.map(componentTopology),
      }),
      nativeHash,
      captureHash: hash({
        retainedImports,
        retainedReadBarrier: retainedReads.length
          ? { origins: retainedReads, render: rebindProof }
          : undefined,
        environment: environment.map((binding) => ({
          origin: binding.slot,
          mutable: binding.mutable,
          parameter: binding.parameter,
          value:
            binding.declaration ||
            binding.initializer?.kind === "arrow" ||
            binding.initializer?.kind === "function-expression"
              ? "executable"
              : binding.initializer && stateCalls.has(binding.initializer)
                ? "state"
                : dependencyProof(binding.initializer),
        })),
      }),
      rebindHash: hash(rebindProof),
      props: { kind: "unproved", reason: "incomplete-capture" },
      nativeMarkup: { kind: "unproved", reason: "incomplete-capture" },
      stateSlots,
      effects: effectFacts,
    });
  }

  for (const outer of module.body) {
    const statement = outer.kind === "export" ? outer.declaration : outer;

    if (
      statement.kind === "import" ||
      statement.kind === "function" ||
      statement.kind === "export-list"
    )
      continue;

    if (
      statement.kind === "variable" &&
      statement.declarations.every(
        (declaration) =>
          declaration.initializer && rendered.components.has(declaration.initializer),
      )
    )
      continue;

    if (
      !components.size &&
      statement.kind === "variable" &&
      statement.declarationKind === "const" &&
      statement.declarations.every(
        (declaration) =>
          declaration.pattern.kind === "identifier" &&
          declaration.initializer &&
          !isCanonicalChild(declaration.initializer) &&
          pureLeafValue(declaration.initializer),
      )
    )
      continue;

    reasons.push(
      "Module startup or lexical initialization requires separate evaluation qualification",
    );
  }

  if (nativeMarkupContext && nativeMarkupContextIsCurrent) {
    for (let index = 0; index < nativeMarkupContext.rows.length; index++) {
      if (usedNativeMarkupRows.has(index)) continue;

      nativeMarkupJoins.push({
        row: nativeMarkupContext.rows[index]!,
        joined: false,
      });
    }
  }

  const renderedComponentEntries = actualNativeMapEntries(rendered.components);
  const compatibleComponentEntries = actualNativeMapEntries(components);
  const nativeMarkupRowsComplete = Boolean(
    nativeMarkupContext &&
    nativeMarkupContextIsCurrent &&
    nativeMarkupContext.viewCapture.complete &&
    renderedComponentEntries &&
    compatibleComponentEntries &&
    nativeMarkupOperationPopulationIsComplete(
      module,
      renderedComponentEntries,
      compatibleComponentEntries,
      rendered.plan,
      nativeMarkupElements,
      nativeMarkupJoins,
      nativeMarkupContext,
    ) &&
    nativeMarkupJoins.length === nativeMarkupContext.rows.length &&
    nativeMarkupJoins.length === nativeMarkupContext.viewCapture.projections.length &&
    nativeMarkupJoins.length <= MAX_COMPILED_NATIVE_MARKUP_SITES &&
    new Set(nativeMarkupJoins.map((row) => row.row)).size === nativeMarkupJoins.length &&
    nativeMarkupContext.rows.every(
      (sourceRow) => nativeMarkupJoins.filter((row) => row.row === sourceRow).length === 1,
    ) &&
    nativeMarkupJoins.every((row) => {
      const element = row.element;
      const renderedComponent = row.renderedComponent;
      const operation = element?.occurrence;
      const compatibleComponent = renderedComponent
        ? components.get(renderedComponent.source)
        : undefined;
      const planComponents = renderedComponent
        ? rendered.plan.components.filter((component) => component.id === renderedComponent.id)
        : [];

      return Boolean(
        row.joined &&
        row.preservation &&
        compatibleComponent?.preservation === row.preservation &&
        element &&
        element.namespace !== "terminal" &&
        operation &&
        operation.length <= MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH &&
        renderedComponent &&
        planComponents.length === 1 &&
        renderedComponent.operations.filter(
          (item) => item.id === operation && item.kind === "element",
        ).length === 1 &&
        planComponents[0]!.operations.filter(
          (item) => item.id === operation && item.kind === "element",
        ).length === 1 &&
        nativeMarkupJoins.filter(
          (candidate) =>
            candidate.preservation === row.preservation &&
            candidate.element?.occurrence === operation,
        ).length === 1,
      );
    }),
  );

  for (let index = 0; index < descriptions.length; index++) {
    const description = descriptions[index]!;
    const joinedRows = nativeMarkupRowsComplete
      ? nativeMarkupJoins.filter((row) => row.preservation === description.preservation)
      : [];
    const nativeMarkup: CompiledNativeMarkupEvidence = !nativeMarkupRowsComplete
      ? { kind: "unproved", reason: "incomplete-capture" }
      : joinedRows.length === 0
        ? { kind: "none" }
        : {
            kind: "sites",
            entries: joinedRows
              .map((row) => ({
                operation: row.element!.occurrence,
                valueType: compileCheckedTypeEvidence(row.row.propsType),
              }))
              .sort((left, right) =>
                left.operation < right.operation ? -1 : left.operation > right.operation ? 1 : 0,
              ),
          };

    descriptions[index] = Object.freeze({ ...description, nativeMarkup });
  }

  const evaluation = Object.freeze({
    sourceQualified:
      reasons.length === 0 && options.identity.length > 0 && options.revision.length > 0,
    stateValues: Object.freeze(stateValueObligations),
  });

  const analysis: CompatibleAnalysis = {
    facts: {
      version: 3,
      revision: options.revision,
      evaluationSafe: evaluation.sourceQualified && evaluation.stateValues.length === 0,
      requiredCss: [...(options.requiredCss ?? [])],
      components: descriptions,
    },
    reasons: [...new Set(reasons)],
    evaluation,
    components,
    imports,
    bindings,
  };

  if (nativeMarkupContext && nativeMarkupContextIsCurrent) {
    try {
      const moduleFingerprint = hash(module);
      const renderPlanFingerprint = hash(rendered.plan);

      if (
        isCurrentCheckedNativeMarkupContext(nativeMarkupContext) &&
        !nativeMarkupContextByRenderPlan.has(rendered.plan)
      ) {
        const renderedEntries = actualNativeMapEntries(rendered.components);
        const compatibleEntries = actualNativeMapEntries(components);

        if (renderedEntries && compatibleEntries) {
          const renderedComponents = Object.freeze(
            renderedEntries.map(([source, component]) =>
              Object.freeze({ source, component, id: component.id }),
            ),
          );
          const compatibleComponents = Object.freeze(
            compatibleEntries.map(([source, component]) =>
              Object.freeze({ source, component, preservation: component.preservation }),
            ),
          );

          nativeMarkupContextByRenderPlan.set(
            rendered.plan,
            Object.freeze({
              analysis,
              compatibleIdentity: options.identity,
              compatibleRevision: options.revision,
              context: nativeMarkupContext,
              module,
              rendered,
              renderedComponentMap: rendered.components,
              compatibleComponentMap: components,
              renderedComponents,
              compatibleComponents,
              mapAuthoredOffset,
              moduleFingerprint,
              renderPlanFingerprint,
              nativeMarkupFactsFingerprint: nativeMarkupFactsFingerprint(analysis.facts.components),
              rows: Object.freeze(nativeMarkupJoins.map((row) => Object.freeze({ ...row }))),
              elements: Object.freeze(
                nativeMarkupElements.map((element) => Object.freeze({ ...element })),
              ),
            }),
          );
        }
      }
    } catch {
      // A failed private identity snapshot leaves contextual rows unavailable to later sealing.
    }
  }

  return analysis;

  function componentTopology(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(componentTopology);

    if (!record(value)) return undefined;

    if (value.kind === "component")
      return { reference: normalize(value.reference), props: normalize(value.props) };

    if (value.kind === "element" || value.kind === "fragment")
      return componentTopology(value.children);

    if (value.kind === "conditional")
      return {
        kind: value.kind,
        consequent: componentTopology(value.consequent),
        alternate: componentTopology(value.alternate),
      };

    if (value.kind === "list")
      return { kind: value.kind, body: componentTopology(value.body), key: normalize(value.key) };

    return undefined;
  }
}

/** Extract canonical import bindings from one source analysis.
 * @param analysis Compatible source analysis owned by one compiler result.
 * @returns A new array of plain import-origin records. They describe lexical resolution only,
 * are not checker proofs, and are not frozen.
 */
export function compatibleImportOrigins(
  analysis: CompatibleAnalysis,
): readonly CompatibleImportOrigin[] {
  return analysis.imports.map((binding) => ({
    origin: binding.slot,
    source: binding.imported!.source,
    name: binding.imported!.name,
    binding: binding.id,
    localName: binding.name,
  }));
}

function nativeMarkupPropertiesJoin(
  projection: CheckedNativeMarkupContext["rows"][number]["projection"],
  element: CanonicalElement,
  resolveMarkupRange: SvgSourceRangeResolver,
): boolean {
  if (!projection.complete || projection.namespace === "terminal") return false;

  const projectedAttributes = projection.properties.filter((property) => {
    if (property.kind !== "property") return false;

    if (property.canonicalKind === "ignored-key")
      return property.name === "key" && property.canonicalName === "key";

    return property.canonicalKind === "attribute" || property.canonicalKind === "event";
  });
  const ignored = projection.properties.filter(
    (property) =>
      property.kind === "property" &&
      property.canonicalKind === "ignored-key" &&
      property.name === "key" &&
      property.canonicalName === "key",
  );

  if (
    projection.properties.some(
      (property) =>
        property.kind === "spread" ||
        (property.kind === "property" && property.canonicalKind === undefined) ||
        (property.kind === "property" &&
          property.canonicalKind === "ignored-key" &&
          (property.name !== "key" || property.canonicalName !== "key")),
    ) ||
    ignored.length !==
      projection.properties.filter(
        (property) => property.kind === "property" && property.canonicalKind === "ignored-key",
      ).length ||
    projectedAttributes.length - ignored.length !== element.attributes.length
  )
    return false;

  const used = new Set<number>();

  for (const attribute of element.attributes) {
    const authored = resolveMarkupRange(attribute.span, {
      kind: "attribute",
      name: attribute.kind === "event" ? "on:" + attribute.name : attribute.name,
    });

    if (!authored) return false;

    const matches = projection.properties.flatMap((property, index) =>
      property.kind === "property" &&
      property.canonicalKind !== "ignored-key" &&
      property.authoredSpan.start === authored.start &&
      property.authoredSpan.end === authored.end &&
      property.canonicalName === attribute.name &&
      ((attribute.kind === "event" && property.canonicalKind === "event") ||
        (attribute.kind !== "event" && property.canonicalKind === "attribute"))
        ? [index]
        : [],
    );

    if (matches.length !== 1 || used.has(matches[0]!)) return false;
    used.add(matches[0]!);
  }

  return used.size === projectedAttributes.length - ignored.length;
}

function patternContains(pattern: CanonicalPattern, id: string): boolean {
  if (pattern.kind === "identifier") return pattern.bindingId === id;

  if (pattern.kind === "rest") return patternContains(pattern.argument, id);

  if (pattern.kind === "default") return patternContains(pattern.left, id);

  if (pattern.kind === "array")
    return pattern.elements.some((item) => item !== null && patternContains(item, id));

  return (
    pattern.properties.some((property) => patternContains(property.value, id)) ||
    (pattern.rest !== undefined && patternContains(pattern.rest, id))
  );
}

function clientProof(binding: ClientBinding): unknown {
  return binding.kind === "operation"
    ? { kind: binding.kind, operation: binding.operation }
    : { kind: binding.kind };
}

function pureLeafValue(value: CanonicalExpression): boolean {
  if (["literal", "undefined", "bigint"].includes(value.kind)) return true;

  return (
    value.kind === "member" &&
    value.object.kind === "import-meta" &&
    !value.computed &&
    !value.optional &&
    value.property.kind === "identifier" &&
    value.property.name === "url"
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function sameObjectList(left: readonly object[], right: readonly object[]): boolean {
  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }

  return true;
}

function hashText(value: string): string {
  return `sha256-${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function generatedManagedProgramFingerprint(program: GeneratedManagedProgramSource): string {
  return hash({ filename: program.filename, source: program.source });
}

function hashBytes(value: Uint8Array): string {
  return `sha256-${createHash("sha256").update(value).digest("hex")}`;
}

function isManagedJavaScriptMediaType(value: string): boolean {
  const mediaType = value.split(";", 1)[0]?.trim().toLowerCase();

  return (
    mediaType === "text/javascript" ||
    mediaType === "application/javascript" ||
    mediaType === "text/ecmascript" ||
    mediaType === "application/ecmascript"
  );
}

function hash(value: unknown): string {
  const hasher = new Bun.CryptoHasher("sha256");

  hasher.update(JSON.stringify(value) ?? "undefined");

  return `sha256-${hasher.digest("hex")}`;
}
