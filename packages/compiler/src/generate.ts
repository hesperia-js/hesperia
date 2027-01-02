import { print } from "esrap";
import ts from "esrap/languages/ts";
import { createHash } from "node:crypto";
import {
  normalizeChannelProjectDefaults,
  snapshotChannelProjectDefaults,
  type ChannelProjectDefaults,
} from "hesperia/runtime";
import { isCanonicalChild } from "./ir.ts";
import { collectFiniteImportConstants, enumerateFiniteImportSpecifiers } from "./finite-imports.ts";
import {
  componentFactoryExpression,
  isComponentArrow,
  isComponentBody,
  isComponentFunctionExpression,
} from "./component-analysis.ts";
import {
  collectAsyncBoundaryBindings,
  isAsyncBoundaryReference,
  type AsyncBoundaryBindings,
} from "./async-boundary-identity.ts";
import type {
  CompatibleAnalysis,
  CompatibleComponentAnalysis,
  CompatibleBinding,
} from "./compatible-plan.ts";
import type {
  AnalyzedRenderComponent,
  AnalyzedRenderContinuation,
  DerivedSourceCapturePlan,
  FeedProjectionCapturePlan,
  MetadataSourceCapturePlan,
  RenderCapture,
  RenderPlanAnalysis,
  RenderSourceFactory,
  RenderSourceUse,
  RenderSourceUsePlanEntry,
} from "./render-plan.ts";
import { componentResumeChildren } from "./render-plan.ts";
import type {
  CanonicalArgument,
  CanonicalAttribute,
  CanonicalCapture,
  CanonicalChild,
  CanonicalElement,
  CanonicalExpression,
  CanonicalFragment,
  CanonicalForLeft,
  CanonicalModule,
  CanonicalPattern,
  CanonicalProperty,
  CanonicalStatement,
  CanonicalStatementBlock,
  CanonicalStructuralSite,
  CanonicalStructuralFactorySlotLayout,
  CanonicalVariableDeclaration,
  SourceSpan,
} from "./ir.ts";
import type { NativeFactoryCaptureTyping } from "./checking.ts";

interface GeneratedNode {
  readonly type: string;
  readonly loc?: { readonly start: Position; readonly end: Position };
  readonly [key: string]: unknown;
}

interface Position {
  readonly line: number;
  readonly column: number;
}

interface GeneratedComment {
  readonly type: "Block";
  readonly value: string;
}

interface GeneratedStructuralSiteManifestEntry extends CanonicalStructuralSite {
  readonly continuationId: string;
  readonly sourceChild: Extract<CanonicalChild, { kind: "conditional" | "list" }>;
}

interface NativeFactoryTypeContext {
  readonly filename: string;
  readonly captures: ReadonlyMap<string, NativeFactoryCaptureTyping>;
}

const nativeFactoryTypeComments = new WeakMap<object, GeneratedComment[]>();
let activeNativeFactoryTypeContext: NativeFactoryTypeContext | undefined;

/**
 * @internal Supply session-bound capture types while one generated module is prepared.
 * @param filename Exact module filename used by the generated options.
 * @param captures Capture types retained by the active checked session, or `undefined` for
 * nonterminal generation.
 * @param prepare Synchronous generation operation that consumes the context.
 * @returns The operation's result after restoring the previous module context.
 */
export function withNativeFactoryTypeContext<T>(
  filename: string,
  captures: ReadonlyMap<string, NativeFactoryCaptureTyping> | undefined,
  prepare: () => T,
): T {
  const previous = activeNativeFactoryTypeContext;

  activeNativeFactoryTypeContext = captures ? { filename, captures } : undefined;

  try {
    return prepare();
  } finally {
    activeNativeFactoryTypeContext = previous;
  }
}

/** One authored client import rewritten to an owner-bound generated local. */
export type ClientBinding =
  | { readonly bindingId: string; readonly local: string; readonly kind: "namespace" }
  | {
      readonly bindingId: string;
      readonly local: string;
      readonly kind: "import";
      readonly mode: "direct" | "namespace";
    }
  | {
      readonly bindingId: string;
      readonly local: string;
      readonly kind: "navigation-marker" | "navigation-namespace";
    }
  | {
      readonly bindingId: string;
      readonly local: string;
      readonly kind: "operation";
      readonly operation: string;
    };

interface GeneratedOptionalChainRootFact {
  readonly chainSpan: SourceSpan;
  readonly expressionSpan: SourceSpan;
  readonly expressionKind: "member" | "call";
  readonly spineNodes: readonly {
    readonly kind: "member" | "call";
    readonly span: SourceSpan;
  }[];
}

interface GeneratedOptionalChainMembership {
  readonly root: object;
  readonly rootFact: GeneratedOptionalChainRootFact;
}

interface GeneratedOptionalChainFacts {
  readonly roots: WeakMap<object, GeneratedOptionalChainRootFact>;
  readonly calls: WeakMap<object, GeneratedOptionalChainMembership>;
  readonly memberships: WeakMap<object, GeneratedOptionalChainMembership>;
  readonly semanticPaths: readonly {
    readonly root: readonly (string | number)[];
    readonly spine: readonly {
      readonly kind: "member" | "call";
      readonly path: readonly (string | number)[];
    }[];
  }[];
  readonly unjoinedRoots: readonly {
    readonly expressionKind: "member" | "call";
    readonly expressionSpan: SourceSpan;
  }[];
}

interface GeneratedOptions {
  readonly runtimeModule: string;
  readonly nativeGraphBridgeSpecifier?: string;
  readonly nativeRequestImportCarrierSpecifier?: string;
  readonly requestImportRoots?: readonly RequestImportRootV1[];
  readonly requestImportDescriptorReexports?: readonly RequestImportDescriptorReexportV1[];
  readonly requestImportBootstrapRole?: "entry" | "bridge";
  /** @internal Same-session original-node join for selected request-import source nodes. */
  readonly requestImportOriginalNodeFor?: (node: object) => object | undefined;
  readonly filename: string;
  readonly source: string;
  readonly clientBindings: ReadonlyMap<string, ClientBinding>;
  readonly renderTarget?: "server" | "resume";
  readonly renderAnalysis?: RenderPlanAnalysis;
  readonly metadataSourceUses?: ReadonlyMap<object, RenderSourceUse>;
  readonly metadataBridgeNames?: ReadonlyMap<string, string>;
  readonly compatibleAnalysis?: CompatibleAnalysis;
  readonly compatibleComponent?: CompatibleComponentAnalysis;
  readonly compatibleNames?: ReadonlyMap<object, string>;
  readonly compatibleImportsName?: string;
  readonly compatibleBinding?: boolean;
  readonly compatibleArtifact?: boolean;
  readonly compatibleCallbacks?: {
    readonly reads: Map<string, GeneratedNode>;
    readonly handlers: Map<string, GeneratedNode>;
    readonly effects: Map<string, GeneratedNode>;
  };
  readonly renderComponent?: AnalyzedRenderComponent;
  readonly resumeContinuation?: boolean;
  readonly resumeContext?: {
    readonly continuation: AnalyzedRenderContinuation;
  };
  readonly resumeNames?: ReadonlyMap<object, string>;
  readonly resumePrepareNames?: ReadonlyMap<object, string>;
  readonly resumeStructureNames?: ReadonlyMap<object, string>;
  readonly resumeStructureComponents?: ReadonlySet<object>;
  readonly resumeStructureServerEmission?: boolean;
  readonly optionalChainFacts?: GeneratedOptionalChainFacts;
  readonly resumeSourceBranchFlags?: ReadonlyMap<string, string>;
  readonly resumeSourceBranchWeakMapName?: string;
  readonly resumeLegacySourceCacheName?: string;
  readonly resumeFunctionCacheKeyName?: string;
  readonly resumeMetadataSourceSlotKeyName?: string;
  readonly resumeSourceUseNames?: ReadonlyMap<string, string>;
  readonly resumeSourceUseArrayNames?: ReadonlyMap<object, string>;
  readonly resumePreparedSourcesName?: string;
  readonly resumeCandidateSourceCacheName?: string;
  readonly resumePreparedRecordSourcesName?: string;
  readonly resumeObservationCohortName?: string;
  readonly resumeRecordName?: string;
  readonly resumeDeferredCallback?: boolean;
  readonly preparedInputSites?: ReadonlyMap<object, string>;
  readonly preparedSourceFactoryUseId?: string;
  readonly resumePreparingSourceFactoryIds?: ReadonlySet<string>;
  readonly resumePreparingAwaitedCaptureAliases?: ReadonlyMap<
    string,
    readonly { readonly captureId: string; readonly aliasName: string }[]
  >;
  readonly resumePreparedCaptureBindings?: ReadonlyMap<string, RenderCapture>;
  readonly renderedArrayDefinitions?: ReadonlyMap<object, string>;
  readonly resumeDefinitionAliases?: ReadonlyMap<object, string>;
  readonly bindingCells?: ReadonlyMap<string, string>;
  readonly metadataAwaitedReaders?: ReadonlyMap<string, string>;
  readonly clientCapabilityName?: string;
  readonly asyncBody?: boolean;
  readonly nativeFactories?: Map<string, GeneratedNode>;
  readonly nativeFactoryDeclarations?: GeneratedNode[];
  readonly structuralSiteManifestNames?: ReadonlyMap<object, string>;
  readonly structuralSitePrepareNames?: ReadonlyMap<object, string>;
  readonly structuralSiteManifestName?: string;
  readonly structuralSiteManifestRows?: ReadonlyMap<
    object,
    readonly GeneratedStructuralSiteManifestEntry[]
  >;
  readonly structuralSiteManifestIndices?: ReadonlyMap<object, ReadonlyMap<string, number>>;
  readonly structuralSiteComponentRows?: readonly GeneratedStructuralSiteManifestEntry[];
  readonly structuralSiteComponentIndices?: ReadonlyMap<string, number>;
  readonly structuralSiteFrameName?: string;
  readonly structuralContinuationId?: string;
  readonly structuralSiteNativeScopeName?: string;
  readonly structuralSiteClaimCallbacks?: boolean;
  readonly resumeNativeScopeGetterName?: string;
  readonly resumeNativeScopeCaptures?: readonly CanonicalCapture[];
  readonly captureScope?: ReadonlySet<string>;
  readonly nativeFactoryCaptures?: readonly CanonicalCapture[];
  readonly nativeContextTag?: string;
  readonly nativeContextNamespace?: string;
  readonly ownerName?: string;
  readonly captureScopeName?: string;
  /** Inline owner-bound client creation for component parameter defaults, which run before the body. */
  readonly clientCapabilityInline?: boolean;
  /** Generated aliases for resolved bindings whose runtime identity differs from authored syntax. */
  readonly bindingAliases?: ReadonlyMap<string, string>;
  /** Lower finite dynamic imports only for browser project emission. */
  readonly browserTarget?: boolean;
  /** Associate the embedded-document permission with this project's definitions. */
  readonly allowUnsafeEmbed?: boolean;
  /** Complete project channel fallback pair; omission uses the runtime's built-in defaults. */
  readonly channelDefaults?: ChannelProjectDefaults;
  readonly styleRuntimeModule?: string;
  readonly styleEntryId?: string;
  readonly stylePreloadEntry?: boolean;
  readonly styleIdentity?: string;
  /** @internal Immutable managed attempt origin used to issue native-use site identities. */
  readonly assetAttemptId?: string;
  readonly styleRuntimeName?: string;
  readonly styleOwners?: Map<string, string | undefined>;
  readonly styleComponentName?: string;
  readonly finiteImportConstants?: ReadonlyMap<string, CanonicalExpression>;
  readonly generatedNames?: Set<string>;
  readonly importOperandContext?: {
    readonly captures: Map<"this" | "arguments" | "new.target", string>;
    readonly names: Set<string>;
  };
}

/** @internal Checked bootstrap anchors and the exact nodes added to its candidate Program. */
export interface GeneratedRequestImportBootstrap {
  readonly role: "entry" | "bridge";
  readonly importSpecifier: string;
  readonly actualCheckedStatements: readonly object[];
  readonly actualGeneratedAnchors: readonly object[];
  readonly actualAddedNodes: readonly object[];
}

interface SourcePositions {
  readonly source: string;
  readonly lineStarts: readonly number[];
}

type IndexedGeneratedOptions = Omit<GeneratedOptions, "source" | "channelDefaults"> & {
  readonly performedFeedProjection?: FeedProjectionCapturePlan;
  readonly source: SourcePositions;
  readonly channelDefaults: ChannelProjectDefaults;
  readonly nativeGraphBridgeName?: string;
  readonly asyncBoundaryBindings: AsyncBoundaryBindings;
  readonly nativeImportCapture?: NativeImportCapture;
  readonly nativeUseContext?: NativeUseGenerationContext;
  readonly nativeUseSpanName?: string;
  readonly nativeUseCallableName?: string;
  readonly nativeUseCallableSource?: object;
  readonly requestImportSites?: WeakMap<object, RequestImportSiteBuilder>;
  readonly requestImportThunkDeclarations?: GeneratedNode[];
  readonly requestImportOwnerParameter?: GeneratedNode;
  readonly requestImportBridgeName?: string;
  readonly functionCreationComponentSource?: object;
  readonly functionCreationRole?: GeneratedFunctionCreationRole;
  readonly functionCreationNameContext?: GeneratedFunctionCreationNameContext;
  readonly functionCreationSuppressedSource?: object;
};

/** @internal One checked Page default-component root selected by the actual route composition. */
export interface RequestImportRootV1 {
  readonly routeId: string;
  readonly view: "page";
  readonly sourceFilename: string;
  readonly sourceDigest: string;
  readonly componentId: string;
  /** Initial paired-emission descriptor name, revalidated against the prepared Page output. */
  readonly descriptorExport?: string;
}

/** @internal One checked Page role whose descriptor binding is re-exported after TypeScript check. */
export interface RequestImportDescriptorReexportV1 {
  readonly routeId: string;
  readonly view: "page";
  readonly compositionFilename: string;
  readonly compositionSourceDigest: string;
  readonly pageFilename: string;
  readonly pageSourceDigest: string;
  readonly pageComponentId: string;
  readonly pageImportSpecifier: string;
  readonly pageImportLocal: string;
  readonly descriptorExport: string;
  readonly exportedName: string;
}

/** Exact source and emitted AST relation for one selected request-owned import. */
export interface GeneratedRequestImportSite {
  readonly actualSource: object;
  readonly actualComponent: object;
  /** Original checked canonical nodes retained from the same checking session. */
  readonly actualOriginalSource: object;
  readonly actualOriginalComponent: object;
  readonly componentId: string;
  /** Canonical normalized-source offsets, matching prepared native import-edge spans. */
  readonly span: SourceSpan;
  readonly specifier: string;
  readonly descriptorExport: string;
  readonly carrierIndex: number;
  readonly ownerParameterIndex: 0;
  readonly actualOwnerParameter: object;
  readonly actualThunkDeclaration: object;
  readonly actualThunkBinding: object;
  readonly actualThunk: object;
  readonly actualThunkImport: object;
  readonly actualThunkEdge: GeneratedNativeImportEdge;
  readonly actualOwnerClassification: object;
  readonly actualOwnedImport: object;
  readonly actualFallbackImport: object;
  readonly actualFallbackEdge: GeneratedNativeImportEdge;
  readonly actualRegisteredImport: object;
  readonly actualDescriptorArray: object;
  readonly actualDescriptorExport: object;
  readonly actualThunkArray: object;
  readonly actualCarrierThunkReference: object;
  readonly actualCarrierSeal: object;
}

/** Exact compiler-generated direct re-export of one checked Page descriptor binding. */
export interface GeneratedRequestImportDescriptorReexport extends RequestImportDescriptorReexportV1 {
  readonly normalizedImportSpan: SourceSpan;
  readonly actualPageImport: object;
  readonly actualPageImportSpecifier: object;
  readonly actualOriginalPageImport: object;
  readonly actualOriginalPageImportSpecifier: object;
  readonly actualReexport: object;
  readonly actualReexportEdge: GeneratedNativeImportEdge;
}

interface RequestImportSiteBuilder {
  readonly actualSource: Extract<CanonicalExpression, { readonly kind: "import-expression" }>;
  readonly actualComponent: object;
  readonly actualOriginalSource: object;
  readonly actualOriginalComponent: object;
  readonly componentId: string;
  readonly span: SourceSpan;
  readonly specifier: string;
  readonly descriptorExport: string;
  readonly carrierIndex: number;
  readonly thunkName: string;
  actualThunkDeclaration?: GeneratedNode;
  actualThunkBinding?: GeneratedNode;
  actualOwnerParameter?: GeneratedNode;
  actualThunk?: GeneratedNode;
  actualThunkImport?: GeneratedNode;
  actualOwnerClassification?: GeneratedNode;
  actualOwnedImport?: GeneratedNode;
  actualFallbackImport?: GeneratedNode;
  actualRegisteredImport?: GeneratedNode;
  actualDescriptorArray?: GeneratedNode;
  actualDescriptorExport?: GeneratedNode;
  actualThunkArray?: GeneratedNode;
  actualCarrierThunkReference?: GeneratedNode;
  actualCarrierSeal?: GeneratedNode;
}

interface RequestImportCandidate {
  readonly actualSource: Extract<CanonicalExpression, { readonly kind: "import-expression" }>;
  readonly actualComponent: object;
  readonly actualOriginalSource: object;
  readonly actualOriginalComponent: object;
  readonly componentId: string;
  readonly span: SourceSpan;
  readonly specifier: string;
}

interface RequestImportDescriptorReexportCandidate {
  readonly selection: RequestImportDescriptorReexportV1;
  readonly actualPageImport: object;
  readonly actualPageImportSpecifier: object;
  readonly actualOriginalPageImport: object;
  readonly actualOriginalPageImportSpecifier: object;
  readonly normalizedImportSpan: SourceSpan;
}

interface RequestImportDescriptorReexportBuilder extends RequestImportDescriptorReexportCandidate {
  actualReexport?: GeneratedNode;
  actualReexportEdge?: GeneratedNativeImportEdge;
}

/** @internal One request observed in the prepared generated Program. */
export type GeneratedNativeImportEdge =
  | {
      /** Edge classification from the actual generated Program node. */
      readonly kind: "static" | "re-export" | "compiler-generated";
      /** Project input filename used to generate the Program. */
      readonly importer: string;
      /** Exact request spelling emitted by the Program. */
      readonly specifier: string;
      /** Canonical normalized-source offsets when available. */
      readonly span?: SourceSpan;
    }
  | {
      /** Finite source possibilities for a native dynamic import. */
      readonly kind: "dynamic-finite";
      /** Project input filename used to generate the Program. */
      readonly importer: string;
      /** Complete finite set of possible request spellings. */
      readonly specifiers: readonly string[];
      /** Canonical normalized-source offsets. */
      readonly span: SourceSpan;
    }
  | {
      /** Dynamic import source could not be enumerated completely. */
      readonly kind: "dynamic-unbounded";
      /** Project input filename used to generate the Program. */
      readonly importer: string;
      /** Canonical normalized-source offsets. */
      readonly span: SourceSpan;
    };

interface NativeImportCapture {
  readonly facts: WeakMap<object, GeneratedNativeImportEdge>;
  readonly constants: ReadonlyMap<string, CanonicalExpression>;
}

/** One actual dynamic-import node emitted from a compatible factory source site. */
export interface GeneratedNativeUseSite {
  readonly siteId: string;
  readonly actualNode: object;
  readonly actualSource: Extract<CanonicalExpression, { readonly kind: "import-expression" }>;
  readonly span: SourceSpan;
  readonly specifier: string;
  readonly assetAttemptId: string;
  readonly callableSource?: object;
}

/** One actual generated callable that encloses a native-use site. */
export interface GeneratedNativeUseCallable {
  readonly kind: "factory" | "body";
  readonly actualNode: object;
  readonly actualSource: object;
  readonly name: string;
  readonly async: boolean;
  readonly generator: boolean;
  readonly completion: "synchronous" | "async" | "generator" | "unproved";
  readonly nativeSiteIds: readonly string[];
}

export type GeneratedFunctionCreationRole =
  | "component-inline"
  | "compatible-helper"
  | "rebind-reader"
  | "rebind-result";

export type GeneratedFunctionCreationPlacement =
  | "direct-expression"
  | "post-binding"
  | "post-declaration"
  | "property-value";

export type GeneratedFunctionCreationNameContext =
  | { readonly kind: "none" }
  | { readonly kind: "inferred"; readonly name: string };

/** One compiler-authenticated function identity created for a compatible component. */
export interface GeneratedFunctionCreationSite {
  readonly siteId: string;
  readonly discriminator: string;
  readonly actualOperation: object;
  readonly actualFunction: object;
  readonly actualCallable: object;
  readonly actualOwner: object;
  readonly actualSource: object;
  readonly componentSource: object;
  readonly componentPreservation: string;
  readonly sourceSpan: SourceSpan;
  readonly role: GeneratedFunctionCreationRole;
  readonly placement: GeneratedFunctionCreationPlacement;
  readonly ownerKind: "owner-binding" | "owner-local" | "environment-read";
  readonly functionName?: string;
}

/** The actual compatible-options property that admits this component's creation sites. */
export interface GeneratedFunctionCreationManifest {
  readonly componentSource: object;
  readonly componentPreservation: string;
  readonly actualCompatibleOptions: object;
  readonly actualManifestProperty: object;
  readonly siteIds: readonly string[];
}

/** Exact factory/site references retained beside the emitted CompileResult. */
export interface GeneratedModuleUseShape {
  readonly actualFactory: object;
  readonly factoryBoundary?: {
    readonly factoryName: string;
    readonly portName: string;
    readonly spanName: string;
    readonly actualFactory: object;
  };
  readonly nativeSites: readonly GeneratedNativeUseSite[];
  readonly callableEntries: readonly GeneratedNativeUseCallable[];
  readonly capturesAndCalls: readonly {
    readonly from: object;
    readonly to: object;
    readonly kind: "capture" | "call";
    readonly span: SourceSpan;
  }[];
  readonly qualifiedCalls: readonly {
    readonly actualCall: object;
    readonly actualCaller: object;
    readonly actualCallee: object;
    readonly actualGeneratedWrapper: object;
    readonly edgeId: string;
    readonly portName: string;
    readonly parentSpanName: string;
    readonly callerName: string;
    readonly calleeName: string;
    readonly callSpan: SourceSpan;
    readonly callerSpan: SourceSpan;
    readonly calleeSpan: SourceSpan;
    readonly receiverKind: "none" | "member";
  }[];
  readonly functionCreations: readonly GeneratedFunctionCreationSite[];
  readonly functionCreationManifests: readonly GeneratedFunctionCreationManifest[];
  readonly complete: boolean;
  readonly unprovedReasons: readonly string[];
}

interface NativeUseGenerationContext {
  readonly assetAttemptId: string | undefined;
  readonly filename: string;
  readonly componentPreservations: ReadonlyMap<object, string>;
  readonly portName: string;
  readonly sites: GeneratedNativeUseSite[];
  readonly callables: Omit<GeneratedNativeUseCallable, "nativeSiteIds">[];
  readonly capturesAndCalls: GeneratedModuleUseShape["capturesAndCalls"][number][];
  readonly callTargets: ReadonlyMap<object, object>;
  readonly callCallers: ReadonlyMap<object, object>;
  readonly requiredCallables: ReadonlySet<object>;
  readonly preBodyCalls: ReadonlySet<object>;
  readonly qualifiedCalls: GeneratedModuleUseShape["qualifiedCalls"][number][];
  readonly functionCreations: GeneratedFunctionCreationSite[];
  readonly functionCreationManifests: GeneratedFunctionCreationManifest[];
  nextFunctionCreationOrdinal: number;
  readonly unprovedReasons: Set<string>;
}

declare const preparedGeneratedModuleBrand: unique symbol;

/** @internal Opaque one-use printing authority for an actual generated Program. */
export interface PreparedGeneratedModule {
  /** Internal nominal brand; runtime state is held outside this object. */
  readonly [preparedGeneratedModuleBrand]: never;
}

interface PreparedGeneratedModuleState {
  readonly program: GeneratedNode;
  readonly options: {
    readonly filename: string;
    readonly source: string;
  };
  readonly styleOwners: readonly { id: string; name?: string }[];
  readonly resumeExports?: { descriptors: string; definitions?: string };
  readonly compatibleFactory?: {
    code: string;
    name: string;
    capabilities: string;
    useShape?: GeneratedModuleUseShape;
  };
  readonly useShape?: GeneratedModuleUseShape;
  readonly nativeImportEdges?: readonly GeneratedNativeImportEdge[];
  readonly requestImportSites?: readonly GeneratedRequestImportSite[];
  readonly requestImportDescriptorReexports?: readonly GeneratedRequestImportDescriptorReexport[];
  readonly requestImportBootstrap?: GeneratedRequestImportBootstrap;
  consumed: boolean;
}

const preparedGeneratedModules = new WeakMap<object, PreparedGeneratedModuleState>();
const managedFactoryFacts = new WeakMap<object, CompatibleAnalysis["facts"]>();

const EMPTY_SOURCE_POSITIONS: SourcePositions = { source: "", lineStarts: [0] };

/** Generate fresh JavaScript ESTree nodes from canonical Hesperia meaning. */
export function generateModule(
  module: CanonicalModule,
  options: GeneratedOptions,
): ReturnType<typeof printPreparedGeneratedModule> {
  return printPreparedGeneratedModule(prepareGeneratedModule(module, options, false));
}

function selectedRequestImportCandidates(
  module: CanonicalModule,
  options: GeneratedOptions,
): readonly RequestImportCandidate[] {
  const roots = options.requestImportRoots ?? [];

  if (roots.length === 0) return [];

  if (
    options.renderTarget !== "server" ||
    options.browserTarget === true ||
    !options.renderAnalysis
  )
    throw new TypeError("Request-owned imports require a checked server component plan");

  const routeIds = new Set<string>();
  const componentIds = new Set<string>();

  for (const root of roots) {
    if (
      root.view !== "page" ||
      typeof root.routeId !== "string" ||
      root.routeId.length === 0 ||
      root.sourceFilename !== options.filename ||
      !/^sha256-[a-f0-9]{64}$/u.test(root.sourceDigest) ||
      typeof root.componentId !== "string" ||
      root.componentId.length === 0 ||
      routeIds.has(root.routeId)
    )
      throw new TypeError(
        "A request import root is invalid, repeated, or belongs to another module",
      );

    routeIds.add(root.routeId);
    componentIds.add(root.componentId);
  }

  if (
    module.filename !== options.filename ||
    options.renderAnalysis.plan.moduleId !== module.filename
  )
    throw new TypeError("A request import root differs from its checked module identity");

  const defaultExports = options.renderAnalysis.plan.exports.filter(
    (item) => item.exported === "default",
  );

  if (defaultExports.length !== 1 || !componentIds.has(defaultExports[0]!.componentId))
    throw new TypeError("A request import root is not the unique checked default component");

  if (componentIds.size !== 1)
    throw new TypeError("A request import root has conflicting checked default components");

  const components = [...options.renderAnalysis.components.values()].filter((component) =>
    componentIds.has(component.id),
  );

  if (components.length !== componentIds.size)
    throw new TypeError("A request import root has no exact checked component source node");

  const originalNodeFor = options.requestImportOriginalNodeFor;

  if (!originalNodeFor) return [];

  const candidates = components.flatMap((component) => {
    const actualOriginalComponent = originalNodeFor(component.source);

    if (!actualOriginalComponent) return [];

    return directComponentBodyImportCandidates(component.source).flatMap((actualSource) => {
      const actualOriginalSource = originalNodeFor(actualSource);

      if (!actualOriginalSource) return [];

      return [
        {
          actualSource,
          actualComponent: component.source,
          actualOriginalSource,
          actualOriginalComponent,
          componentId: component.id,
          span: Object.freeze({ ...actualSource.span }),
          specifier: (
            actualSource.source as {
              readonly kind: "literal";
              readonly value: string;
            }
          ).value,
        },
      ];
    });
  });
  const candidatesBySpan = new Map<string, RequestImportCandidate[]>();

  for (const candidate of candidates) {
    const key = `${candidate.span.start}:${candidate.span.end}`;
    const group = candidatesBySpan.get(key) ?? [];

    group.push(candidate);
    candidatesBySpan.set(key, group);
  }

  return Object.freeze(
    [...candidatesBySpan.values()]
      .filter((group) => group.length === 1)
      .map((group) => group[0]!)
      .sort(
        (left, right) =>
          left.span.start - right.span.start ||
          left.span.end - right.span.end ||
          left.componentId.localeCompare(right.componentId),
      ),
  );
}

function selectedRequestImportDescriptorReexportCandidates(
  module: CanonicalModule,
  options: GeneratedOptions,
): readonly RequestImportDescriptorReexportCandidate[] {
  const selections = options.requestImportDescriptorReexports ?? [];

  if (selections.length === 0) return [];

  if (options.renderTarget !== "server" || options.browserTarget === true)
    throw new TypeError("Request-import descriptor re-exports require a checked server emission");

  const originalNodeFor = options.requestImportOriginalNodeFor;

  if (!originalNodeFor)
    throw new TypeError("A request-import descriptor re-export has no checked original-node join");

  const routeIds = new Set<string>();
  const existingNames = collectResumeNames(module);

  return Object.freeze(
    selections.map((selection) => {
      if (
        selection.view !== "page" ||
        typeof selection.routeId !== "string" ||
        selection.routeId.length === 0 ||
        selection.compositionFilename !== options.filename ||
        !/^sha256-[a-f0-9]{64}$/u.test(selection.compositionSourceDigest) ||
        typeof selection.pageFilename !== "string" ||
        selection.pageFilename.length === 0 ||
        !/^sha256-[a-f0-9]{64}$/u.test(selection.pageSourceDigest) ||
        typeof selection.pageComponentId !== "string" ||
        selection.pageComponentId.length === 0 ||
        !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(selection.pageImportLocal) ||
        !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(selection.descriptorExport) ||
        !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(selection.exportedName) ||
        selection.exportedName === "then" ||
        existingNames.has(selection.exportedName) ||
        typeof selection.pageImportSpecifier !== "string" ||
        selection.pageImportSpecifier.length === 0 ||
        routeIds.has(selection.routeId)
      )
        throw new TypeError("A Page descriptor re-export selection is invalid or repeated");

      routeIds.add(selection.routeId);
      existingNames.add(selection.exportedName);

      const matches = module.body.flatMap((statement) => {
        if (statement.kind !== "import" || statement.source !== selection.pageImportSpecifier)
          return [];

        return statement.specifiers
          .filter(
            (specifier) =>
              specifier.kind === "default" && specifier.local === selection.pageImportLocal,
          )
          .map((specifier) => ({ statement, specifier }));
      });

      const match = matches.length === 1 ? matches[0] : undefined;

      if (match === undefined)
        throw new TypeError("A Page descriptor re-export has no unique checked default import");

      const { statement, specifier } = match;
      const actualOriginalPageImport = originalNodeFor(statement);
      const actualOriginalPageImportSpecifier = originalNodeFor(specifier);

      if (!actualOriginalPageImport || !actualOriginalPageImportSpecifier)
        throw new TypeError("A Page descriptor re-export has no same-session source import join");

      return Object.freeze({
        selection,
        actualPageImport: statement,
        actualPageImportSpecifier: specifier,
        actualOriginalPageImport,
        actualOriginalPageImportSpecifier,
        normalizedImportSpan: Object.freeze({ ...statement.span }),
      });
    }),
  );
}

function directComponentBodyImportCandidates(
  source: object,
): readonly Extract<CanonicalExpression, { readonly kind: "import-expression" }>[] {
  const component = source as {
    readonly kind?: unknown;
    readonly body?: unknown;
  };
  const candidates: Extract<CanonicalExpression, { readonly kind: "import-expression" }>[] = [];
  const visited = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);

      return;
    }

    if (typeof value !== "object" || value === null || visited.has(value)) return;

    visited.add(value);

    const node = value as Record<string, unknown>;

    // Source callables, classes, and render-tree children may run in deferred generated work.
    if (
      node.kind === "function" ||
      node.kind === "function-expression" ||
      node.kind === "arrow" ||
      node.kind === "class" ||
      isCanonicalChild(value as CanonicalExpression | CanonicalChild | CanonicalStatementBlock)
    )
      return;

    if (node.kind === "import-expression") {
      const expression = node as unknown as Extract<
        CanonicalExpression,
        { readonly kind: "import-expression" }
      >;

      if (
        expression.options === null &&
        expression.source.kind === "literal" &&
        typeof expression.source.value === "string"
      )
        candidates.push(expression);
    }

    // A finally clause is cleanup work and remains outside this owner-qualified slice.
    for (const [key, child] of Object.entries(node))
      if (key !== "span" && key !== "diagnostics" && key !== "finalizer") visit(child);
  };

  // Start at the body so parameter defaults cannot be mistaken for body sites.
  visit(component.body);

  return candidates;
}

/** @internal Assemble and retain one actual Program before printing.
 * @param captureNativeImports Collect native import requests from this Program.
 */
export function prepareGeneratedModule(
  module: CanonicalModule,
  options: GeneratedOptions,
  captureNativeImports = true,
): PreparedGeneratedModule {
  const nativeImportCapture: NativeImportCapture | undefined = captureNativeImports
    ? { facts: new WeakMap(), constants: collectFiniteImportConstants(module) }
    : undefined;
  const sourcePositions = createSourcePositions(options.source);
  const channelDefaults =
    options.channelDefaults === undefined
      ? normalizeChannelProjectDefaults()
      : snapshotChannelProjectDefaults(options.channelDefaults);
  const asyncBoundaryBindings = collectAsyncBoundaryBindings(module);
  const runtime = identifier("_$", { start: 0, end: 0 }, sourcePositions);
  const styleOwners = new Map<string, string | undefined>();
  let generationOptions: IndexedGeneratedOptions =
    options.browserTarget === true
      ? {
          ...options,
          channelDefaults,
          source: sourcePositions,
          asyncBoundaryBindings,
          styleOwners,
          finiteImportConstants:
            nativeImportCapture?.constants ?? collectFiniteImportConstants(module),
          generatedNames: collectNames(module),
          ...(nativeImportCapture ? { nativeImportCapture } : {}),
        }
      : {
          ...options,
          channelDefaults,
          source: sourcePositions,
          asyncBoundaryBindings,
          styleOwners,
          ...(nativeImportCapture
            ? { finiteImportConstants: nativeImportCapture.constants, nativeImportCapture }
            : {}),
        };
  const compilerGeneratedImports = new WeakSet<object>();
  const runtimeImport = importNamespace(runtime, options.runtimeModule);

  compilerGeneratedImports.add(runtimeImport);

  const body: GeneratedNode[] = [runtimeImport];
  const resumeNames = new Map<object, string>();
  const resumePrepareNames = new Map<object, string>();
  const resumeStructureNames = new Map<object, string>();
  const resumeStructureComponents = new Set<object>();
  const resumeSourceUseNames = new Map<string, string>();
  const resumeSourceUseArrayNames = new Map<object, string>();
  const structuralSiteManifestNames = new Map<object, string>();
  const structuralSitePrepareNames = new Map<object, string>();
  const structuralSiteManifestRows = new Map<
    object,
    readonly GeneratedStructuralSiteManifestEntry[]
  >();
  const structuralSiteManifestIndices = new Map<object, ReadonlyMap<string, number>>();
  const usedResumeNames = collectResumeNames(module);
  const requestImportCandidates = selectedRequestImportCandidates(module, options);
  const requestImportDescriptorReexportCandidates =
    selectedRequestImportDescriptorReexportCandidates(module, options);
  const nativeGraphBridgeName =
    options.renderTarget === "server" &&
    options.nativeGraphBridgeSpecifier !== undefined &&
    ((options.renderAnalysis?.graphCalls.size ?? 0) > 0 || requestImportCandidates.length > 0)
      ? uniqueName("__hesperiaNativeGraphBridge", usedResumeNames)
      : undefined;

  if (requestImportCandidates.length > 0 && nativeGraphBridgeName === undefined)
    throw new TypeError("A selected request import has no checked native Graph bridge alias");

  if (nativeGraphBridgeName !== undefined) {
    const nativeGraphBridgeSpecifier = options.nativeGraphBridgeSpecifier;

    if (nativeGraphBridgeSpecifier === undefined)
      throw new TypeError("A generated native Graph bridge has no import specifier");

    const nativeGraphBridgeImport = importNamespace(
      identifier(nativeGraphBridgeName, emptySpan(), sourcePositions),
      nativeGraphBridgeSpecifier,
    );

    compilerGeneratedImports.add(nativeGraphBridgeImport);

    body.push(nativeGraphBridgeImport);
  }

  const descriptorExport = options.renderAnalysis
    ? uniqueName("__hesperiaResumeDescriptors", usedResumeNames)
    : undefined;

  if (
    descriptorExport !== undefined &&
    options.requestImportRoots?.some(
      (root) => root.descriptorExport !== undefined && root.descriptorExport !== descriptorExport,
    )
  )
    throw new TypeError("The Page descriptor export changed from its checked paired selection");

  if (requestImportCandidates.length > 0 && !descriptorExport)
    throw new TypeError("A selected request import has no compiler descriptor export");

  const requestImportSites = new WeakMap<object, RequestImportSiteBuilder>();
  const requestImportSiteBuilders = requestImportCandidates.map((candidate, carrierIndex) => {
    const builder: RequestImportSiteBuilder = {
      ...candidate,
      descriptorExport: descriptorExport!,
      carrierIndex,
      thunkName: uniqueName("__hesperiaRequestImport", usedResumeNames),
    };

    requestImportSites.set(candidate.actualSource, builder);

    return builder;
  });
  const requestImportThunkDeclarations: GeneratedNode[] = [];
  let nativeRequestImportCarrierName: string | undefined;

  if (requestImportSiteBuilders.length > 0) {
    if (!options.nativeRequestImportCarrierSpecifier)
      throw new TypeError("A selected request import has no checked native carrier alias");

    nativeRequestImportCarrierName = uniqueName(
      "__hesperiaNativeRequestImportCarrier",
      usedResumeNames,
    );
    const nativeRequestImportCarrier = importNamespace(
      identifier(nativeRequestImportCarrierName, emptySpan(), sourcePositions),
      options.nativeRequestImportCarrierSpecifier,
    );

    compilerGeneratedImports.add(nativeRequestImportCarrier);

    body.push(nativeRequestImportCarrier);
    generationOptions = {
      ...generationOptions,
      requestImportSites,
      requestImportThunkDeclarations,
      requestImportBridgeName: nativeGraphBridgeName,
    };
  }

  const resumeDefinitions =
    options.renderTarget === "resume" && options.renderAnalysis
      ? moduleResumeDefinitions(module, options.renderAnalysis, usedResumeNames)
      : [];
  const renderedArrayDefinitions = new Map<object, string>();
  const arrayComponents = new Set(
    [...(options.renderAnalysis?.components.values() ?? [])].filter((component) =>
      component.continuations.some((item) => item.captures.some((c) => c.renderedArrayAlias)),
    ),
  );

  if (options.renderAnalysis && arrayComponents.size) {
    const definitions =
      options.renderTarget === "resume"
        ? resumeDefinitions
        : moduleResumeDefinitions(module, options.renderAnalysis, new Set(usedResumeNames));

    for (const { component } of definitions)
      if (arrayComponents.has(component))
        renderedArrayDefinitions.set(
          component.source,
          uniqueName("__hesperiaArrayDefinition", usedResumeNames),
        );
  }

  const definitionsExport =
    options.renderTarget === "resume" && options.renderAnalysis
      ? uniqueName("__hesperiaResumeDefinitions", usedResumeNames)
      : undefined;
  const resumeDefinitionAliases = new Map<object, string>(
    resumeDefinitions.map((definition) => [definition.component.source, definition.name] as const),
  );

  for (const component of options.renderAnalysis?.components.values() ?? []) {
    resumeNames.set(component.source, uniqueName("__hesperiaResume", usedResumeNames));

    if (
      options.renderTarget === "resume" &&
      (component.continuations.some(
        (item) =>
          item.sourceFactories.length || item.captures.some((capture) => capture.mutationTask),
      ) ||
        component.metadataCapturePlans.size > 0)
    )
      resumePrepareNames.set(
        component.source,
        uniqueName("__hesperiaPrepareResume", usedResumeNames),
      );

    if (
      options.renderTarget !== undefined &&
      collectResumeAsyncBoundaries(component, asyncBoundaryBindings).length
    ) {
      resumeStructureComponents.add(component.source);

      if (options.renderTarget === "resume")
        resumeStructureNames.set(
          component.source,
          uniqueName("__hesperiaPrepareResumeStructure", usedResumeNames),
        );
    }
  }

  for (const use of options.renderAnalysis?.plan.sourceUses ?? []) {
    if ("resolution" in use || resumeSourceUseNames.has(use.id)) continue;
    resumeSourceUseNames.set(use.id, uniqueName("__hesperiaResumeSourceUse", usedResumeNames));
  }

  for (const component of options.renderAnalysis?.components.values() ?? [])
    resumeSourceUseArrayNames.set(
      component.source,
      uniqueName("__hesperiaResumeSourceUses", usedResumeNames),
    );

  for (const component of options.renderAnalysis?.components.values() ?? []) {
    if (
      options.renderTarget === undefined ||
      options.runtimeModule === "hesperia:creator-terminal-runtime:v1"
    )
      continue;

    const rows = collectStructuralSiteManifest(component);

    if (rows.length === 0) continue;
    const indices = new Map<string, number>();

    for (const [index, row] of rows.entries()) {
      const key = structuralSiteManifestKey(row.continuationId, row.occurrence);

      if (indices.has(key))
        throw new TypeError("A structural source site is duplicated in its continuation");

      indices.set(key, index);
    }

    structuralSiteManifestNames.set(
      component.source,
      uniqueName("__hesperiaStructuralSites", usedResumeNames),
    );
    structuralSiteManifestRows.set(component.source, rows);
    structuralSiteManifestIndices.set(component.source, indices);
    structuralSitePrepareNames.set(
      component.source,
      uniqueName("__hesperiaPrepareStructuralSite", usedResumeNames),
    );
  }

  const hasResumeSourceFactories = resumePrepareNames.size > 0;
  const resumeLegacySourceCacheName = hasResumeSourceFactories
    ? uniqueName("__hesperiaPreparedSources", usedResumeNames)
    : undefined;
  const resumeCandidateSourceCacheName = hasResumeSourceFactories
    ? uniqueName("__hesperiaCandidatePreparedSources", usedResumeNames)
    : undefined;
  const resumePreparedRecordSourcesName = hasResumeSourceFactories
    ? uniqueName("__hesperiaPreparedSourcesByRecord", usedResumeNames)
    : undefined;
  const resumeMetadataSourceSlotKeyName = hasResumeSourceFactories
    ? uniqueName("__hesperiaMetadataSourceSlotKey", usedResumeNames)
    : undefined;
  const resumeFunctionCacheKeyName =
    hasResumeSourceFactories &&
    [...(options.renderAnalysis?.components.values() ?? [])].some((component) =>
      component.continuations.some(
        (continuation) => requiredResumeFunctionReconstructions(continuation).length > 0,
      ),
    )
      ? uniqueName("__hesperiaResumeFunctionCacheKey", usedResumeNames)
      : undefined;
  const resumeSourceBranchWeakMapName =
    options.renderTarget === "server" &&
    [...(options.renderAnalysis?.components.values() ?? [])].some((component) =>
      componentResolvedSourceUses(component).some((use) => use.kind !== "graph"),
    )
      ? uniqueName("__hesperiaResumeSourceBranches", usedResumeNames)
      : undefined;

  generationOptions = {
    ...generationOptions,
    resumeNames,
    resumePrepareNames,
    resumeStructureNames,
    resumeStructureComponents,
    resumeStructureServerEmission: options.renderTarget === "server",
    resumeSourceUseNames,
    resumeSourceUseArrayNames,
    structuralSiteManifestNames,
    structuralSitePrepareNames,
    structuralSiteManifestRows,
    structuralSiteManifestIndices,
    ...(resumeLegacySourceCacheName === undefined ? {} : { resumeLegacySourceCacheName }),
    ...(resumeCandidateSourceCacheName === undefined ? {} : { resumeCandidateSourceCacheName }),
    ...(resumePreparedRecordSourcesName === undefined ? {} : { resumePreparedRecordSourcesName }),
    ...(resumeMetadataSourceSlotKeyName === undefined ? {} : { resumeMetadataSourceSlotKeyName }),
    ...(resumeFunctionCacheKeyName === undefined ? {} : { resumeFunctionCacheKeyName }),
    ...(resumeSourceBranchWeakMapName === undefined ? {} : { resumeSourceBranchWeakMapName }),
    resumeDefinitionAliases,
    renderedArrayDefinitions,
    ...(nativeGraphBridgeName === undefined ? {} : { nativeGraphBridgeName }),
  };
  const compatibleNames = new Map<object, string>();
  const compatibleImportsName = uniqueName("__hesperiaCompatibleImports", usedResumeNames);
  const capabilitiesExport = uniqueName("__hesperiaCompatibleCapabilities", usedResumeNames);

  if (options.compatibleAnalysis) {
    for (const component of options.compatibleAnalysis.components.values())
      compatibleNames.set(component.source, uniqueName("__hesperiaRebind", usedResumeNames));

    generationOptions = { ...generationOptions, compatibleNames, compatibleImportsName };

    body.push(
      constant(
        compatibleImportsName,
        compatibleImportLenses(options.compatibleAnalysis.imports, generationOptions),
        generationOptions,
      ),
    );

    if (options.compatibleAnalysis.facts.evaluationSafe)
      for (const component of options.compatibleAnalysis.components.values())
        body.push(compatibleRebind(component, generationOptions));
  }

  if (options.styleRuntimeModule && options.styleEntryId) {
    const usedNames = collectNames(module);
    const styleRuntimeName = uniqueName("__hesperiaStyle", usedNames);

    const styleRuntimeImport = importNamespace(
      identifier(styleRuntimeName, emptySpan(), sourcePositions),
      options.styleRuntimeModule,
    );

    compilerGeneratedImports.add(styleRuntimeImport);

    body.push(styleRuntimeImport);

    if (options.stylePreloadEntry !== false) {
      const leaseName = uniqueName("__hesperiaStyleLease", usedNames);

      body.push({
        type: "VariableDeclaration",
        kind: "const",
        declarations: [
          {
            type: "VariableDeclarator",
            id: identifier(leaseName, emptySpan(), sourcePositions),
            init: {
              type: "AwaitExpression",
              argument: call(
                styleRuntime({ ...generationOptions, styleRuntimeName }),
                "preloadEntry",
                [
                  literal(options.styleEntryId, emptySpan(), sourcePositions),
                  {
                    type: "MemberExpression",
                    object: identifier("document", emptySpan(), sourcePositions),
                    property: identifier("head", emptySpan(), sourcePositions),
                    computed: false,
                    optional: false,
                  },
                ],
                emptySpan(),
                sourcePositions,
              ),
            },
          },
        ],
      });
    }

    generationOptions = { ...generationOptions, styleRuntimeName };
  }

  for (const use of options.renderAnalysis?.plan.sourceUses ?? []) {
    if ("resolution" in use) continue;
    const name = resumeSourceUseNames.get(use.id);

    if (!name)
      throw new TypeError("A checked source use has no generated object binding: " + use.id);

    body.push(
      constant(
        name,
        call(
          identifier("Object", emptySpan(), sourcePositions),
          "freeze",
          [resumeSourceUseObject(use, emptySpan(), sourcePositions)],
          emptySpan(),
          sourcePositions,
        ),
        generationOptions,
      ),
    );
  }

  for (const component of options.renderAnalysis?.components.values() ?? []) {
    const name = resumeSourceUseArrayNames.get(component.source);

    if (!name) throw new TypeError("A component has no generated source-use array binding");
    const entries = componentResolvedSourceUses(component).map((use) => {
      const useName = resumeSourceUseNames.get(use.id);

      if (!useName)
        throw new TypeError("A component source use has no generated object binding: " + use.id);

      return identifier(useName, component.source.span, sourcePositions);
    });

    body.push(
      constant(
        name,
        call(
          identifier("Object", emptySpan(), sourcePositions),
          "freeze",
          [array(entries, component.source.span, sourcePositions)],
          component.source.span,
          sourcePositions,
        ),
        generationOptions,
      ),
    );
  }

  for (const component of options.renderAnalysis?.components.values() ?? []) {
    const name = structuralSiteManifestNames.get(component.source);
    const rows = structuralSiteManifestRows.get(component.source);

    if (!name || !rows) continue;
    body.push(
      constant(
        name,
        structuralSiteManifestArray(rows, component.source.span, generationOptions),
        generationOptions,
      ),
    );
  }

  if (resumeFunctionCacheKeyName !== undefined)
    body.push(
      constant(
        resumeFunctionCacheKeyName,
        call(
          identifier("Object", emptySpan(), sourcePositions),
          "freeze",
          [{ type: "ObjectExpression", properties: [], ...loc(emptySpan(), sourcePositions) }],
          emptySpan(),
          sourcePositions,
        ),
        generationOptions,
      ),
    );

  if (resumeSourceBranchWeakMapName !== undefined)
    body.push(
      constant(
        resumeSourceBranchWeakMapName,
        {
          type: "NewExpression",
          callee: identifier("WeakMap", emptySpan(), sourcePositions),
          arguments: [],
        },
        generationOptions,
      ),
    );

  if (resumeLegacySourceCacheName !== undefined)
    body.push(
      constant(
        resumeLegacySourceCacheName,
        {
          type: "NewExpression",
          callee: identifier("WeakMap", emptySpan(), sourcePositions),
          arguments: [],
        },
        generationOptions,
      ),
    );

  if (resumeCandidateSourceCacheName !== undefined)
    body.push(
      constant(
        resumeCandidateSourceCacheName,
        {
          type: "NewExpression",
          callee: identifier("WeakMap", emptySpan(), sourcePositions),
          arguments: [],
        },
        generationOptions,
      ),
    );

  if (resumePreparedRecordSourcesName !== undefined)
    body.push(
      constant(
        resumePreparedRecordSourcesName,
        {
          type: "NewExpression",
          callee: identifier("WeakMap", emptySpan(), sourcePositions),
          arguments: [],
        },
        generationOptions,
      ),
    );

  if (resumeMetadataSourceSlotKeyName !== undefined)
    body.push(
      constant(
        resumeMetadataSourceSlotKeyName,
        call(
          identifier("Object", emptySpan(), sourcePositions),
          "freeze",
          [{ type: "ObjectExpression", properties: [], ...loc(emptySpan(), sourcePositions) }],
          emptySpan(),
          sourcePositions,
        ),
        generationOptions,
      ),
    );

  const moduleResumeOptions: IndexedGeneratedOptions = {
    ...generationOptions,
    ownerName: undefined,
    clientCapabilityName: undefined,
    clientCapabilityInline: false,
    bindingAliases: undefined,
    bindingCells: undefined,
    captureScope: undefined,
    captureScopeName: undefined,
    asyncBody: false,
    renderComponent: undefined,
    resumeContinuation: false,
    nativeFactories: undefined,
    nativeFactoryDeclarations: undefined,
    nativeContextTag: undefined,
    nativeContextNamespace: undefined,
    styleComponentName: undefined,
    importOperandContext: undefined,
  };

  for (const component of options.renderAnalysis?.components.values() ?? []) {
    const callback = generateResume(component, moduleResumeOptions);

    body.push({
      type: "FunctionDeclaration",
      id: identifier(resumeNames.get(component.source)!, component.source.span, sourcePositions),
      params: callback.params,
      body: callback.body,
      generator: false,
      async: false,
      ...loc(component.source.span, sourcePositions),
    });

    const prepareName = resumePrepareNames.get(component.source);

    if (prepareName) {
      const prepareCallback = generateResumePreparation(component, moduleResumeOptions);

      body.push({
        type: "FunctionDeclaration",
        id: identifier(prepareName, component.source.span, sourcePositions),
        params: prepareCallback.params,
        body: prepareCallback.body,
        generator: false,
        async: false,
        ...loc(component.source.span, sourcePositions),
      });
    }

    const structureName = resumeStructureNames.get(component.source);

    if (structureName) {
      const structureCallback = generateResumeStructure(component, moduleResumeOptions);

      body.push({
        type: "FunctionDeclaration",
        id: identifier(structureName, component.source.span, sourcePositions),
        params: structureCallback.params,
        body: structureCallback.body,
        generator: false,
        async: false,
        ...loc(component.source.span, sourcePositions),
      });
    }

    const structuralSitePrepareName = structuralSitePrepareNames.get(component.source);

    if (structuralSitePrepareName) {
      const structuralSitePrepare = generateStructuralSitePreparation(
        component,
        moduleResumeOptions,
      );

      body.push({
        type: "FunctionDeclaration",
        id: identifier(structuralSitePrepareName, component.source.span, sourcePositions),
        params: structuralSitePrepare.params,
        body: structuralSitePrepare.body,
        generator: false,
        async: false,
        ...loc(component.source.span, sourcePositions),
      });
    }
  }

  const defaultDefinitionAliases = resumeDefinitions
    .filter((definition) => definition.predeclared)
    .map((definition) => definition.name);

  for (const statement of module.body) {
    if (statement.kind !== "export" || statement.exportKind !== "default") continue;

    const declaration = statement.declaration;

    if (declaration.kind !== "function" || !isComponentDeclaration(declaration)) continue;

    resumeDefinitionAliases.set(declaration, declaration.name);
    defaultDefinitionAliases.push(declaration.name);
  }

  for (const name of renderedArrayDefinitions.values()) defaultDefinitionAliases.push(name);

  if (defaultDefinitionAliases.length)
    body.push({
      type: "VariableDeclaration",
      kind: "let",
      declarations: defaultDefinitionAliases.map((name) => ({
        type: "VariableDeclarator",
        id: identifier(name, emptySpan(), sourcePositions),
        init: null,
      })),
    });

  const bootstrapStatements: { readonly source: object; readonly generated: GeneratedNode }[] = [];

  for (const statement of module.body) {
    if (statement.kind === "import") {
      const specifiers = statement.specifiers.filter((specifier) => {
        const binding = generationOptions.clientBindings.get(specifier.bindingId ?? "");

        return (
          binding === undefined ||
          binding.kind === "import" ||
          binding.kind === "navigation-marker" ||
          binding.kind === "navigation-namespace"
        );
      });

      if (specifiers.length === 0 && statement.specifiers.length !== 0) continue;

      const generated = generateStatement({ ...statement, specifiers }, generationOptions, runtime);

      body.push(generated);

      if (options.requestImportBootstrapRole)
        bootstrapStatements.push({ source: statement, generated });

      continue;
    }

    const generated = generateStatement(statement, generationOptions, runtime);

    body.push(generated);

    if (options.requestImportBootstrapRole)
      bootstrapStatements.push({ source: statement, generated });
  }

  const requestImportBootstrap = options.requestImportBootstrapRole
    ? generateRequestImportBootstrap(
        options.requestImportBootstrapRole,
        module,
        bootstrapStatements,
        body,
        options.requestImportOriginalNodeFor,
        sourcePositions,
      )
    : undefined;

  if (requestImportThunkDeclarations.length > 0) {
    let lastCompilerGeneratedImport = -1;

    for (let index = 0; index < body.length; index++)
      if (compilerGeneratedImports.has(body[index]!)) lastCompilerGeneratedImport = index;

    body.splice(lastCompilerGeneratedImport + 1, 0, ...requestImportThunkDeclarations);
  }

  if (descriptorExport) {
    const descriptorArray = array(
      [...options.renderAnalysis!.components.values()].map((component) => {
        const definition =
          options.renderTarget === "resume"
            ? resumeDefinitionAliases.get(component.source)
            : undefined;

        if (definition !== undefined)
          return call(
            runtime,
            "componentResumeDescriptor",
            [identifier(definition, component.source.span, sourcePositions)],
            component.source.span,
            sourcePositions,
          );

        return object(
          [
            property(
              "componentId",
              literal(component.id, component.source.span, sourcePositions),
              component.source.span,
              sourcePositions,
            ),
            property(
              "resume",
              identifier(
                resumeNames.get(component.source)!,
                component.source.span,
                sourcePositions,
              ),
              component.source.span,
              sourcePositions,
            ),
            property(
              "sourceUses",
              identifier(
                resumeSourceUseArrayNames.get(component.source)!,
                component.source.span,
                sourcePositions,
              ),
              component.source.span,
              sourcePositions,
            ),
          ],
          component.source.span,
          sourcePositions,
        );
      }),
      emptySpan(),
      sourcePositions,
    );
    let descriptorValue = descriptorArray;

    if (requestImportSiteBuilders.length > 0) {
      if (!nativeRequestImportCarrierName)
        throw new TypeError("A selected request import has no stateless carrier helper");

      const carrierThunkReferences = requestImportSiteBuilders.map((site) => {
        const reference = identifier(site.thunkName, site.span, sourcePositions);

        site.actualCarrierThunkReference = reference;

        return reference;
      });
      const thunkArray = array(carrierThunkReferences, emptySpan(), sourcePositions);
      const carrierSeal = call(
        identifier(nativeRequestImportCarrierName, emptySpan(), sourcePositions),
        "sealNativeRequestImportCarrier",
        [descriptorArray, thunkArray],
        emptySpan(),
        sourcePositions,
      );

      descriptorValue = carrierSeal;

      for (const site of requestImportSiteBuilders) {
        site.actualDescriptorArray = descriptorArray;
        site.actualThunkArray = thunkArray;
        site.actualCarrierSeal = carrierSeal;
      }
    }

    const descriptorExportStatement: GeneratedNode = {
      type: "ExportNamedDeclaration",
      declaration: constant(descriptorExport, descriptorValue, generationOptions),
      specifiers: [],
      source: null,
    };

    body.push(descriptorExportStatement);

    for (const site of requestImportSiteBuilders)
      site.actualDescriptorExport = descriptorExportStatement;
  }

  if (definitionsExport)
    body.push({
      type: "ExportNamedDeclaration",
      declaration: constant(
        definitionsExport,
        array(
          resumeDefinitions.map(({ component, name }) =>
            object(
              [
                property(
                  "componentId",
                  literal(component.id, component.source.span, sourcePositions),
                  component.source.span,
                  sourcePositions,
                ),
                property(
                  "definition",
                  identifier(name, component.source.span, sourcePositions),
                  component.source.span,
                  sourcePositions,
                ),
              ],
              component.source.span,
              sourcePositions,
            ),
          ),
          emptySpan(),
          sourcePositions,
        ),
        generationOptions,
      ),
      specifiers: [],
      source: null,
    });

  let compatibleFactory: { code: string; name: string; capabilities: string } | undefined;

  if (options.compatibleAnalysis) {
    body.push({
      type: "ExportNamedDeclaration",
      declaration: constant(
        capabilitiesExport,
        object(
          [
            property("runtime", runtime, emptySpan(), sourcePositions),
            property(
              "imports",
              identifier(compatibleImportsName, emptySpan(), sourcePositions),
              emptySpan(),
              sourcePositions,
            ),
            ...(generationOptions.styleRuntimeName
              ? [property("styles", styleRuntime(generationOptions), emptySpan(), sourcePositions)]
              : []),
          ],
          emptySpan(),
          sourcePositions,
        ),
        generationOptions,
      ),
      specifiers: [],
      source: null,
    });

    const artifact = generateCompatibleFactory(module, generationOptions);

    compatibleFactory = { ...artifact, capabilities: capabilitiesExport };
  }

  const requestImportDescriptorReexportBuilders = requestImportDescriptorReexportCandidates.map(
    (candidate) => {
      const selection = candidate.selection;
      const reexport: GeneratedNode = {
        type: "ExportNamedDeclaration",
        declaration: null,
        specifiers: [
          {
            type: "ExportSpecifier",
            local: exportNameNode(selection.descriptorExport, emptySpan(), sourcePositions),
            exported: exportNameNode(selection.exportedName, emptySpan(), sourcePositions),
          },
        ],
        source: literal(selection.pageImportSpecifier, emptySpan(), sourcePositions),
      };

      const reexportEdge = Object.freeze({
        kind: "re-export",
        importer: options.filename,
        specifier: selection.pageImportSpecifier,
      } as const);

      if (!nativeImportCapture)
        throw new TypeError("A Page descriptor re-export has no retained import-edge capture");

      nativeImportCapture.facts.set(reexport, reexportEdge);
      body.push(reexport);

      return Object.freeze({
        ...candidate,
        actualReexport: reexport,
        actualReexportEdge: reexportEdge,
      });
    },
  );

  const program = { type: "Program", sourceType: "module", body } as GeneratedNode;
  const prepared = Object.freeze({}) as PreparedGeneratedModule;
  const generatedRequestImportSites =
    requestImportSiteBuilders.length > 0
      ? freezeGeneratedRequestImportSites(requestImportSiteBuilders, nativeImportCapture)
      : undefined;

  preparedGeneratedModules.set(prepared, {
    program,
    options: { filename: options.filename, source: options.source },
    styleOwners: [...styleOwners].map(([id, name]) => ({ id, ...(name ? { name } : {}) })),
    ...(descriptorExport
      ? {
          resumeExports: {
            descriptors: descriptorExport,
            ...(definitionsExport ? { definitions: definitionsExport } : {}),
          },
        }
      : {}),
    ...(compatibleFactory ? { compatibleFactory } : {}),
    ...(generatedRequestImportSites ? { requestImportSites: generatedRequestImportSites } : {}),
    ...(requestImportBootstrap ? { requestImportBootstrap } : {}),
    ...(requestImportDescriptorReexportBuilders.length > 0
      ? {
          requestImportDescriptorReexports: freezeGeneratedRequestImportDescriptorReexports(
            requestImportDescriptorReexportBuilders,
          ),
        }
      : {}),
    ...(nativeImportCapture
      ? {
          nativeImportEdges: collectGeneratedNativeImportEdges(
            program,
            options.filename,
            compilerGeneratedImports,
            nativeImportCapture.facts,
          ),
        }
      : {}),
    consumed: false,
  });

  return prepared;
}

function generateRequestImportBootstrap(
  role: "entry" | "bridge",
  module: CanonicalModule,
  statements: readonly { readonly source: object; readonly generated: GeneratedNode }[],
  body: GeneratedNode[],
  originalNodeFor: ((node: object) => object | undefined) | undefined,
  source: SourcePositions,
): GeneratedRequestImportBootstrap {
  if (!originalNodeFor)
    throw new TypeError("A request-import bootstrap has no same-session checked node join");

  const one = <T>(items: readonly T[], description: string): T => {
    if (items.length !== 1)
      throw new TypeError(`The request-import bootstrap has no unique ${description}`);

    return items[0]!;
  };
  const name = (node: GeneratedNode | undefined): string | undefined =>
    node?.type === "Identifier" && typeof node.name === "string" ? node.name : undefined;
  const asNode = (value: unknown): GeneratedNode | undefined =>
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { type?: unknown }).type === "string"
      ? (value as GeneratedNode)
      : undefined;
  const nodes = (value: unknown): GeneratedNode[] => {
    const found: GeneratedNode[] = [];
    const visit = (item: unknown): void => {
      if (Array.isArray(item)) {
        for (const child of item) visit(child);
        return;
      }

      if (!item || typeof item !== "object") return;
      const node = asNode(item);

      if (node) found.push(node);
      for (const [key, child] of Object.entries(item)) if (key !== "loc") visit(child);
    };

    visit(value);
    return found;
  };
  const declaration = (statement: GeneratedNode, binding: string): GeneratedNode[] => {
    const node =
      statement.type === "ExportNamedDeclaration" ? asNode(statement.declaration) : statement;

    if (node?.type !== "VariableDeclaration" || !Array.isArray(node.declarations)) return [];
    return node.declarations.flatMap((value) => {
      const item = asNode(value);

      return item?.type === "VariableDeclarator" && name(asNode(item.id)) === binding ? [item] : [];
    });
  };
  const anchor = (
    binding: string,
  ): { source: object; generated: GeneratedNode; declarator: GeneratedNode } => {
    const matching = statements.flatMap((statement) =>
      declaration(statement.generated, binding).map((declarator) => ({ ...statement, declarator })),
    );

    return one(matching, `${binding} declaration`);
  };
  const checked = (items: readonly { source: object }[]): readonly object[] =>
    Object.freeze(
      items.map((item) => {
        const original = originalNodeFor(item.source);

        if (!original) throw new TypeError("A bootstrap anchor has no original checked statement");
        return original;
      }),
    );
  const memberCall = (node: GeneratedNode, objectName: string, propertyName: string): boolean => {
    const callee = asNode(node.callee);

    return (
      node.type === "CallExpression" &&
      callee?.type === "MemberExpression" &&
      callee.computed === false &&
      name(asNode(callee.object)) === objectName &&
      name(asNode(callee.property)) === propertyName
    );
  };
  const importAnchor = (local: string, kind: "ImportSpecifier" | "ImportNamespaceSpecifier") => {
    const selected = one(
      statements.filter(
        ({ generated }) =>
          generated.type === "ImportDeclaration" &&
          Array.isArray(generated.specifiers) &&
          generated.specifiers.some((value) => {
            const specifier = asNode(value);

            return (
              specifier?.type === kind &&
              name(asNode(specifier.local)) === local &&
              (kind !== "ImportSpecifier" || name(asNode(specifier.imported)) === local)
            );
          }),
      ),
      `${local} import`,
    );
    const literalNode = asNode(selected.generated.source);

    if (literalNode?.type !== "Literal" || typeof literalNode.value !== "string")
      throw new TypeError("The Native bootstrap import has no fixed specifier");

    return { ...selected, specifier: literalNode.value };
  };

  if (role === "bridge") {
    const facade = anchor("bridge");
    const init = asNode(facade.declarator.init);

    if (
      init?.type !== "CallExpression" ||
      (name(asNode(init.callee)) !== "createNativeModuleEntryBridge" &&
        !memberCall(init, "nativeOwner", "createNativeModuleEntryBridge"))
    )
      throw new TypeError("The checked native bridge has no fixed facade construction");

    const origin =
      name(asNode(init.callee)) === "createNativeModuleEntryBridge"
        ? importAnchor("createNativeModuleEntryBridge", "ImportSpecifier")
        : importAnchor("nativeOwner", "ImportNamespaceSpecifier");
    const names = collectResumeNames(module);
    const exports = ["isNativeRequestImportOwner", "requestOwnedModuleImport"];

    if (exports.some((item) => names.has(item)))
      throw new TypeError("A private request-import bridge export is already occupied");

    const added = exports.map((item): GeneratedNode => ({
      type: "ExportNamedDeclaration",
      declaration: {
        type: "VariableDeclaration",
        kind: "const",
        declarations: [
          {
            type: "VariableDeclarator",
            id: identifier(item, emptySpan(), source),
            init: member(identifier("bridge", emptySpan(), source), item, emptySpan(), source),
          },
        ],
      },
      specifiers: [],
      source: null,
    }));

    body.push(...added);
    return Object.freeze({
      role,
      importSpecifier: origin.specifier,
      actualCheckedStatements: checked([facade, origin]),
      actualGeneratedAnchors: Object.freeze([
        facade.generated,
        facade.declarator,
        init,
        origin.generated,
      ]),
      actualAddedNodes: Object.freeze(added),
    });
  }

  const input = anchor("createInput");
  const topEntry = anchor("entry");
  const constructBinding = anchor("constructEntry");
  const bridgeImport = importAnchor("bridge", "ImportNamespaceSpecifier");
  const inputArrow = asNode(input.declarator.init);
  const awaited = asNode(topEntry.declarator.init);
  const createEntry = awaited?.type === "AwaitExpression" ? asNode(awaited.argument) : undefined;

  if (
    inputArrow?.type !== "ArrowFunctionExpression" ||
    !createEntry ||
    !memberCall(createEntry, "bridge", "createEntry") ||
    !Array.isArray(createEntry.arguments) ||
    createEntry.arguments.length !== 3 ||
    constructBinding.declarator.init !== null
  )
    throw new TypeError("The checked Native entry has no fixed deferred construction shape");

  const callback = asNode(createEntry.arguments[2]);
  const assignments = nodes(inputArrow).filter(
    (node) =>
      node.type === "AssignmentExpression" &&
      node.operator === "=" &&
      name(asNode(node.left)) === "constructEntry",
  );
  const assignment = one(assignments, "deferred constructor assignment");
  const constructor = asNode(assignment.right);
  const parameterPair = (node: GeneratedNode | undefined): boolean =>
    node?.type === "ArrowFunctionExpression" &&
    node.async === true &&
    Array.isArray(node.params) &&
    node.params.length === 2 &&
    name(asNode(node.params[0])) === "input" &&
    name(asNode(node.params[1])) === "pair";

  if (!parameterPair(constructor) || !parameterPair(callback))
    throw new TypeError("The checked Native entry callbacks have unexpected parameters");

  const invokeConstructor = one(
    nodes(callback).filter(
      (node) => node.type === "CallExpression" && name(asNode(node.callee)) === "constructEntry",
    ),
    "deferred constructor call",
  );
  const makeEntry = one(
    nodes(constructor).filter((node) =>
      memberCall(node, "requestRuntime", "createFilesystemServerEntry"),
    ),
    "filesystem entry call",
  );
  const argsAre = (node: GeneratedNode, expected: readonly string[]): boolean =>
    Array.isArray(node.arguments) &&
    node.arguments.length === expected.length &&
    expected.every((item, index) => name(asNode((node.arguments as unknown[])[index])) === item);

  if (!argsAre(invokeConstructor, ["input", "pair"]) || !argsAre(makeEntry, ["requestInput"]))
    throw new TypeError("The checked Native entry constructor arguments changed");

  const constructorBody = asNode(constructor!.body);

  if (constructorBody?.type !== "BlockStatement" || !Array.isArray(constructorBody.body))
    throw new TypeError("The checked Native entry constructor has no statement body");

  const entryStatement = one(
    constructorBody.body
      .map(asNode)
      .filter(
        (item): item is GeneratedNode =>
          item !== undefined &&
          declaration(item, "entry").some((entry) => entry.init === makeEntry),
      ),
    "filesystem entry declaration",
  );
  const hostSealName = "__hesperiaRequestImportHostSeal";

  if (collectResumeNames(module).has(hostSealName))
    throw new TypeError("The private Native entry sealer binding is already occupied");

  const hostParameter = identifier(hostSealName, emptySpan(), source);
  const forwardParameter = identifier(hostSealName, emptySpan(), source);
  const forwarded = identifier(hostSealName, emptySpan(), source);
  const supplied = identifier(hostSealName, emptySpan(), source);

  (constructor!.params as GeneratedNode[]).push(hostParameter);
  (callback!.params as GeneratedNode[]).push(forwardParameter);
  (invokeConstructor.arguments as GeneratedNode[]).push(forwarded);
  (makeEntry.arguments as GeneratedNode[]).push(supplied);
  const guard: GeneratedNode = {
    type: "IfStatement",
    test: {
      type: "UnaryExpression",
      operator: "!",
      prefix: true,
      argument: identifier(hostSealName, emptySpan(), source),
    },
    consequent: {
      type: "ThrowStatement",
      argument: {
        type: "NewExpression",
        callee: identifier("TypeError", emptySpan(), source),
        arguments: [
          literal("The Native request entry has no captured Host sealer", emptySpan(), source),
        ],
      },
    },
    alternate: null,
  };
  const constructorStatements = constructorBody.body as GeneratedNode[];

  constructorStatements.splice(constructorStatements.indexOf(entryStatement), 0, guard);
  return Object.freeze({
    role,
    importSpecifier: bridgeImport.specifier,
    actualCheckedStatements: checked([input, topEntry, constructBinding, bridgeImport]),
    actualGeneratedAnchors: Object.freeze([
      inputArrow,
      createEntry,
      assignment,
      constructor!,
      callback!,
      invokeConstructor,
      makeEntry,
      entryStatement,
      bridgeImport.generated,
    ]),
    actualAddedNodes: Object.freeze([hostParameter, forwardParameter, forwarded, supplied, guard]),
  });
}

function freezeGeneratedRequestImportSites(
  builders: readonly RequestImportSiteBuilder[],
  capture: NativeImportCapture | undefined,
): readonly GeneratedRequestImportSite[] {
  return Object.freeze(
    builders.map((site) => {
      if (
        !site.actualOwnerParameter ||
        !site.actualThunkDeclaration ||
        !site.actualThunkBinding ||
        !site.actualThunk ||
        !site.actualThunkImport ||
        !site.actualOwnerClassification ||
        !site.actualOwnedImport ||
        !site.actualFallbackImport ||
        !site.actualRegisteredImport ||
        !site.actualDescriptorArray ||
        !site.actualDescriptorExport ||
        !site.actualThunkArray ||
        !site.actualCarrierThunkReference ||
        !site.actualCarrierSeal
      )
        throw new TypeError("A selected request import has incomplete generated AST provenance");

      const thunkEdge = capture?.facts.get(site.actualThunkImport);
      const fallbackEdge = capture?.facts.get(site.actualFallbackImport);

      if (!thunkEdge || !fallbackEdge)
        throw new TypeError("A selected request import has no actual generated resolver edges");

      return Object.freeze({
        actualSource: site.actualSource,
        actualComponent: site.actualComponent,
        actualOriginalSource: site.actualOriginalSource,
        actualOriginalComponent: site.actualOriginalComponent,
        componentId: site.componentId,
        span: Object.freeze({ ...site.span }),
        specifier: site.specifier,
        descriptorExport: site.descriptorExport,
        carrierIndex: site.carrierIndex,
        ownerParameterIndex: 0 as const,
        actualOwnerParameter: site.actualOwnerParameter,
        actualThunkDeclaration: site.actualThunkDeclaration,
        actualThunkBinding: site.actualThunkBinding,
        actualThunk: site.actualThunk,
        actualThunkImport: site.actualThunkImport,
        actualThunkEdge: thunkEdge,
        actualOwnerClassification: site.actualOwnerClassification,
        actualOwnedImport: site.actualOwnedImport,
        actualFallbackImport: site.actualFallbackImport,
        actualFallbackEdge: fallbackEdge,
        actualRegisteredImport: site.actualRegisteredImport,
        actualDescriptorArray: site.actualDescriptorArray,
        actualDescriptorExport: site.actualDescriptorExport,
        actualThunkArray: site.actualThunkArray,
        actualCarrierThunkReference: site.actualCarrierThunkReference,
        actualCarrierSeal: site.actualCarrierSeal,
      });
    }),
  );
}

function freezeGeneratedRequestImportDescriptorReexports(
  builders: readonly RequestImportDescriptorReexportBuilder[],
): readonly GeneratedRequestImportDescriptorReexport[] {
  return Object.freeze(
    builders.map((reexport) => {
      if (!reexport.actualReexport || !reexport.actualReexportEdge)
        throw new TypeError("A Page descriptor re-export has no generated AST relation");

      return Object.freeze({
        ...reexport.selection,
        normalizedImportSpan: Object.freeze({ ...reexport.normalizedImportSpan }),
        actualPageImport: reexport.actualPageImport,
        actualPageImportSpecifier: reexport.actualPageImportSpecifier,
        actualOriginalPageImport: reexport.actualOriginalPageImport,
        actualOriginalPageImportSpecifier: reexport.actualOriginalPageImportSpecifier,
        actualReexport: reexport.actualReexport,
        actualReexportEdge: reexport.actualReexportEdge,
      });
    }),
  );
}

/** @internal Read the exact generated Owner/thunk/fallback AST relations before printing. */
export function readPreparedGeneratedModuleRequestImportSites(
  prepared: PreparedGeneratedModule,
): readonly GeneratedRequestImportSite[] {
  const state = preparedGeneratedModules.get(prepared);

  if (!state) throw new TypeError("Prepared generated module is invalid");

  return state.requestImportSites ?? Object.freeze([]);
}

/** @internal Read exact compiler-generated Page descriptor re-export AST relations. */
export function readPreparedGeneratedModuleRequestImportDescriptorReexports(
  prepared: PreparedGeneratedModule,
): readonly GeneratedRequestImportDescriptorReexport[] {
  const state = preparedGeneratedModules.get(prepared);

  if (!state) throw new TypeError("Prepared generated module is invalid");

  return state.requestImportDescriptorReexports ?? Object.freeze([]);
}

/** @internal Read the exact checked and generated bootstrap anchors before printing. */
export function readPreparedGeneratedModuleRequestImportBootstrap(
  prepared: PreparedGeneratedModule,
): GeneratedRequestImportBootstrap | undefined {
  const state = preparedGeneratedModules.get(prepared);

  if (!state || state.consumed) throw new TypeError("Prepared bootstrap Program is unavailable");
  return state.requestImportBootstrap;
}

/** @internal Read the prepared compiler-generated descriptor export name before printing. */
export function readPreparedGeneratedModuleResumeExports(
  prepared: PreparedGeneratedModule,
): PreparedGeneratedModuleState["resumeExports"] {
  const state = preparedGeneratedModules.get(prepared);

  if (!state) throw new TypeError("Prepared generated module is invalid");

  return state.resumeExports;
}

/** @internal Read the frozen requests collected from the retained Program. */
export function generatedNativeImportEdges(
  prepared: PreparedGeneratedModule,
): readonly GeneratedNativeImportEdge[] {
  const state = preparedGeneratedModules.get(prepared);

  if (!state || !state.nativeImportEdges)
    throw new TypeError("Prepared generated module has no native import edge snapshot");

  return state.nativeImportEdges;
}

/** @internal Read the exact native-use AST relation retained by a compatible factory emission. */
export function readPreparedGeneratedModuleUseShape(
  prepared: PreparedGeneratedModule,
  expectedFacts?: CompatibleAnalysis["facts"],
): GeneratedModuleUseShape | undefined {
  const state = preparedGeneratedModules.get(prepared);

  if (!state || !state.consumed) return undefined;

  const shape = state.compatibleFactory?.useShape;

  if (
    expectedFacts !== undefined &&
    (!shape || managedFactoryFacts.get(shape.actualFactory) !== expectedFacts)
  )
    return undefined;

  return shape;
}

/** @internal Detached owner values from this original Program, before its one permitted print. */
export function readUnprintedStyleOwners(prepared: PreparedGeneratedModule) {
  const state = preparedGeneratedModules.get(prepared);

  if (!state || state.consumed) return undefined;
  return Object.freeze(state.styleOwners.map((row) => Object.freeze({ ...row })));
}

/** @internal Consume and print the retained Program once. */
export function printPreparedGeneratedModule(prepared: PreparedGeneratedModule): {
  code: string;
  map: unknown;
  styleOwners: readonly { id: string; name?: string }[];
  resumeExports?: { descriptors: string; definitions?: string };
  compatibleFactory?: { code: string; name: string; capabilities: string };
} {
  const state = preparedGeneratedModules.get(prepared);

  if (!state || state.consumed)
    throw new TypeError("Prepared generated module is invalid or consumed");

  state.consumed = true;
  const result = print(
    state.program,
    ts({
      boundaryTokens: true,
      getLeadingComments: (node) => nativeFactoryTypeComments.get(node),
    }),
    { sourceMapSource: state.options.filename, sourceMapContent: state.options.source },
  );

  return {
    code: result.code,
    map: result.map,
    styleOwners: state.styleOwners,
    ...(state.resumeExports ? { resumeExports: state.resumeExports } : {}),
    ...(state.compatibleFactory ? { compatibleFactory: state.compatibleFactory } : {}),
  };
}

function collectGeneratedNativeImportEdges(
  program: GeneratedNode,
  importer: string,
  compilerGeneratedImports: WeakSet<object>,
  importFacts: WeakMap<object, GeneratedNativeImportEdge>,
): readonly GeneratedNativeImportEdge[] {
  const edges: GeneratedNativeImportEdge[] = [];
  const visited = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }

    if (typeof value !== "object" || value === null || visited.has(value)) return;
    visited.add(value);
    const node = value as GeneratedNode;
    const source = node.source;
    const specifier =
      typeof source === "object" &&
      source !== null &&
      "value" in source &&
      typeof source.value === "string"
        ? source.value
        : undefined;

    if (node.type === "ImportDeclaration") {
      if (specifier === undefined)
        throw new TypeError("Generated native static import is missing its request string");

      if (compilerGeneratedImports.has(node)) {
        edges.push(Object.freeze({ kind: "compiler-generated" as const, importer, specifier }));
      } else {
        const fact = importFacts.get(node);

        if (fact?.kind !== "static" || fact.specifier !== specifier)
          throw new TypeError("Generated native static import is missing canonical source facts");

        edges.push(fact);
      }
    } else if (node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") {
      if (source !== null && specifier === undefined)
        throw new TypeError("Generated native re-export is missing its request string");

      if (specifier !== undefined) {
        const fact = importFacts.get(node);

        if (fact?.kind !== "re-export" || fact.specifier !== specifier)
          throw new TypeError("Generated native re-export is missing canonical source facts");

        edges.push(fact);
      }
    } else if (node.type === "ImportExpression") {
      const fact = importFacts.get(node);

      if (!fact || (fact.kind !== "dynamic-finite" && fact.kind !== "dynamic-unbounded"))
        throw new TypeError("Generated native import is missing canonical source facts");

      edges.push(fact);
    }

    for (const [key, child] of Object.entries(node)) if (key !== "loc") visit(child);
  };

  visit(program);

  return Object.freeze(edges);
}

interface ModuleResumeDefinition {
  readonly component: AnalyzedRenderComponent;
  readonly name: string;
  readonly predeclared: boolean;
}

function moduleResumeDefinitions(
  module: CanonicalModule,
  analysis: RenderPlanAnalysis,
  usedNames: Set<string>,
): ModuleResumeDefinition[] {
  const names = new Map<object, { readonly name: string; readonly predeclared: boolean }>();
  const add = (source: object, name: string, predeclared = false): void => {
    if (analysis.components.has(source)) names.set(source, { name, predeclared });
  };
  const declaration = (statement: CanonicalStatement): void => {
    if (statement.kind === "function") {
      add(statement, statement.name);
      return;
    }

    if (statement.kind !== "variable") return;

    for (const item of statement.declarations) {
      if (
        item.pattern.kind !== "identifier" ||
        !item.initializer ||
        isCanonicalChild(item.initializer)
      )
        continue;

      const source = componentFactoryExpression(item.initializer);

      if (source) add(source, item.pattern.name);
    }
  };

  for (const statement of module.body) {
    if (statement.kind !== "export") {
      declaration(statement);
      continue;
    }

    if (statement.exportKind !== "default") {
      declaration(statement.declaration);
      continue;
    }

    if (statement.declaration.kind === "function") {
      declaration(statement.declaration);
    } else if (statement.declaration.kind === "expression") {
      const source = componentFactoryExpression(statement.declaration.expression);

      if (source) add(source, uniqueName("__hesperiaDefaultComponent", usedNames), true);
    }
  }

  return [...analysis.components.values()].flatMap((component) => {
    const binding = names.get(component.source);

    return binding ? [{ component, ...binding }] : [];
  });
}

function assignResumeDefinition(
  name: string,
  value: GeneratedNode,
  sourceSpan: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  return {
    type: "AssignmentExpression",
    operator: "=",
    left: identifier(name, sourceSpan, options.source),
    right: value,
    ...loc(sourceSpan, options.source),
  };
}

function indexed(
  objectNode: GeneratedNode,
  key: string,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  return {
    type: "MemberExpression",
    object: objectNode,
    property: literal(key, emptySpan(), options.source),
    computed: true,
    optional: false,
  };
}

function generateStatementWithMetadataBridges(
  statement: CanonicalStatement,
  options: IndexedGeneratedOptions,
  runtime: GeneratedNode,
): GeneratedNode {
  const generated = generateStatement(statement, options, runtime);

  if (statement.kind === "block") return generated;

  const declarations = metadataBridgeDeclarations(statement, options);

  if (declarations.length === 0) return generated;

  return {
    type: "BlockStatement",
    body: [...declarations, generated],
    ...loc(statement.span, options.source),
  };
}

function generateStatement(
  statement: CanonicalStatement,
  options: IndexedGeneratedOptions,
  runtime: GeneratedNode,
): GeneratedNode {
  switch (statement.kind) {
    case "import": {
      const node: GeneratedNode = {
        type: "ImportDeclaration",
        specifiers: statement.specifiers.map((specifier) =>
          specifier.kind === "named"
            ? {
                type: "ImportSpecifier",
                imported: identifier(specifier.imported, emptySpan(), options.source),
                local: identifier(specifier.local, emptySpan(), options.source),
              }
            : specifier.kind === "default"
              ? {
                  type: "ImportDefaultSpecifier",
                  local: identifier(specifier.local, emptySpan(), options.source),
                }
              : {
                  type: "ImportNamespaceSpecifier",
                  local: identifier(specifier.local, emptySpan(), options.source),
                },
        ),
        source: literal(statement.source, statement.span, options.source),
        ...loc(statement.span, options.source),
      };

      recordNativeStaticEdge(node, "static", statement.source, statement.span, options);

      return node;
    }
    case "variable":
      return variable(
        statement.declarationKind,
        statement.declarations,
        options,
        runtime,
        statement.span,
      );
    case "function":
      return generateFunction(
        statement,
        options,
        runtime,
        false,
        options.resumeDefinitionAliases?.get(statement),
      );
    case "class":
      return generateClassDeclaration(statement, options, runtime);
    case "return":
      return returnStatement(generatedReturn(statement, options), statement.span, options.source);
    case "expression":
      return {
        type: "ExpressionStatement",
        expression: generateExpression(statement.expression, options),
        ...loc(statement.span, options.source),
      };
    case "if":
      return {
        type: "IfStatement",
        test: generateExpression(statement.test, options),
        consequent: generateStatement(statement.consequent, options, runtime),
        alternate: statement.alternate
          ? generateStatement(statement.alternate, options, runtime)
          : null,
        ...loc(statement.span, options.source),
      };
    case "switch":
      return {
        type: "SwitchStatement",
        discriminant: generateExpression(statement.discriminant, options),
        cases: statement.cases.map((item) => ({
          type: "SwitchCase",
          test: item.test ? generateExpression(item.test, options) : null,
          consequent: item.consequent.map((entry) => generateStatement(entry, options, runtime)),
          ...loc(item.span, options.source),
        })),
        ...loc(statement.span, options.source),
      };
    case "for":
      return {
        type: "ForStatement",
        init: statement.init
          ? statement.init.kind === "variable"
            ? variable(
                statement.init.declarationKind,
                statement.init.declarations,
                options,
                runtime,
                statement.init.span,
              )
            : generateExpression(statement.init, options)
          : null,
        test: statement.test ? generateExpression(statement.test, options) : null,
        update: statement.update ? generateExpression(statement.update, options) : null,
        body: generateStatementWithMetadataBridges(statement.body, options, runtime),
        ...loc(statement.span, options.source),
      };
    case "for-of":
      return {
        type: "ForOfStatement",
        await: statement.await,
        left: generateForLeft(statement.left, options, runtime),
        right: generateExpression(statement.right, options),
        body: generateStatementWithMetadataBridges(statement.body, options, runtime),
        ...loc(statement.span, options.source),
      };
    case "for-in":
      return {
        type: "ForInStatement",
        left: generateForLeft(statement.left, options, runtime),
        right: generateExpression(statement.right, options),
        body: generateStatementWithMetadataBridges(statement.body, options, runtime),
        ...loc(statement.span, options.source),
      };
    case "while":
      return {
        type: "WhileStatement",
        test: generateExpression(statement.test, options),
        body: generateStatement(statement.body, options, runtime),
        ...loc(statement.span, options.source),
      };
    case "do-while":
      return {
        type: "DoWhileStatement",
        body: generateStatement(statement.body, options, runtime),
        test: generateExpression(statement.test, options),
        ...loc(statement.span, options.source),
      };
    case "labeled":
      return {
        type: "LabeledStatement",
        label: identifier(statement.label, statement.span, options.source),
        body: generateStatement(statement.body, options, runtime),
        ...loc(statement.span, options.source),
      };
    case "break":
      return {
        type: "BreakStatement",
        label: statement.label ? identifier(statement.label, statement.span, options.source) : null,
        ...loc(statement.span, options.source),
      };
    case "continue":
      return {
        type: "ContinueStatement",
        label: statement.label ? identifier(statement.label, statement.span, options.source) : null,
        ...loc(statement.span, options.source),
      };
    case "throw":
      return {
        type: "ThrowStatement",
        argument: generateExpression(statement.argument, options),
        ...loc(statement.span, options.source),
      };
    case "try":
      return {
        type: "TryStatement",
        block: block(statement.body, options, runtime),
        handler: statement.handler
          ? {
              type: "CatchClause",
              param: statement.handler.param
                ? generatePattern(statement.handler.param, options)
                : null,
              body: block(statement.handler.body, options, runtime),
              ...loc(statement.handler.span, options.source),
            }
          : null,
        finalizer: statement.finalizer ? block(statement.finalizer, options, runtime) : null,
        ...loc(statement.span, options.source),
      };
    case "block":
      return block(statement, options, runtime);
    case "export":
      if (statement.declaration.kind === "function")
        return generateFunction(
          statement.declaration,
          options,
          runtime,
          statement.exportKind,
          options.resumeDefinitionAliases?.get(statement.declaration),
        );

      if (statement.declaration.kind === "class") {
        const declaration = generateClassDeclaration(statement.declaration, options, runtime);

        return statement.exportKind === "default"
          ? {
              type: "ExportDefaultDeclaration",
              declaration,
              ...loc(statement.span, options.source),
            }
          : {
              type: "ExportNamedDeclaration",
              declaration,
              specifiers: [],
              source: null,
              ...loc(statement.span, options.source),
            };
      }

      if (statement.declaration.kind === "variable") {
        const declaration = variable(
          statement.declaration.declarationKind,
          statement.declaration.declarations,
          options,
          runtime,
          statement.declaration.span,
        );

        if (statement.exportKind === "default") {
          const declarations = declaration["declarations"];
          const first = Array.isArray(declarations) ? declarations[0] : null;
          const initializer =
            typeof first === "object" && first !== null && "init" in first
              ? (first as { readonly init?: GeneratedNode }).init
              : undefined;

          return {
            type: "ExportDefaultDeclaration",
            declaration: initializer ?? identifier("undefined", statement.span, options.source),
            ...loc(statement.span, options.source),
          };
        }

        return {
          type: "ExportNamedDeclaration",
          declaration,
          specifiers: [],
          source: null,
          ...loc(statement.span, options.source),
        };
      }

      if (statement.declaration.kind === "expression") {
        const expression = statement.declaration.expression;
        const component = componentFactoryExpression(expression);
        const generated =
          component &&
          (options.renderTarget || component.component === true || component.props !== undefined)
            ? generateComponentValue(expression, {
                ...options,
                styleComponentName: statement.exportKind === "default" ? "default" : undefined,
              })!
            : generateExpression(expression, options);
        const definitionAlias = component && options.resumeDefinitionAliases?.get(component);

        return {
          type:
            statement.exportKind === "default"
              ? "ExportDefaultDeclaration"
              : "ExportNamedDeclaration",
          declaration: definitionAlias
            ? assignResumeDefinition(definitionAlias, generated, component!.span, options)
            : generated,
          ...(statement.exportKind === "named" ? { specifiers: [], source: null } : {}),
          ...loc(statement.span, options.source),
        };
      }

      return {
        type: "ExportNamedDeclaration",
        declaration: generateStatement(statement.declaration, options, runtime),
        specifiers: [],
        source: null,
        ...loc(statement.span, options.source),
      };
    case "export-list": {
      const node: GeneratedNode = {
        type: "ExportNamedDeclaration",
        declaration: null,
        specifiers: statement.specifiers.map((specifier) => ({
          type: "ExportSpecifier",
          local: exportNameNode(specifier.local, statement.span, options.source),
          exported: exportNameNode(specifier.exported, statement.span, options.source),
        })),
        source:
          statement.source === null
            ? null
            : literal(statement.source, statement.span, options.source),
        ...loc(statement.span, options.source),
      };

      if (statement.source !== null)
        recordNativeStaticEdge(node, "re-export", statement.source, statement.span, options);

      return node;
    }
    case "export-all": {
      const node: GeneratedNode = {
        type: "ExportAllDeclaration",
        exported:
          statement.exported === null
            ? null
            : exportNameNode(statement.exported, statement.span, options.source),
        source: literal(statement.source, statement.span, options.source),
        ...loc(statement.span, options.source),
      };

      recordNativeStaticEdge(node, "re-export", statement.source, statement.span, options);

      return node;
    }
  }
}

function recordNativeStaticEdge(
  node: GeneratedNode,
  kind: "static" | "re-export",
  specifier: string,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): void {
  options.nativeImportCapture?.facts.set(
    node,
    Object.freeze({
      kind,
      importer: options.filename,
      specifier,
      span: Object.freeze({ ...span }),
    }),
  );
}

function generateForLeft(
  left: CanonicalForLeft,
  options: IndexedGeneratedOptions,
  runtime: GeneratedNode,
): GeneratedNode {
  if (left.kind === "assignment") return generateAssignmentTarget(left.target, options);

  return variable(
    left.declarationKind,
    [{ pattern: left.pattern, initializer: null, span: left.span }],
    options,
    runtime,
    left.span,
  );
}

function callableHasNativeImport(
  value: unknown,
  root = true,
  seen = new WeakSet<object>(),
): boolean {
  if (Array.isArray(value)) return value.some((item) => callableHasNativeImport(item, root, seen));
  if (typeof value !== "object" || value === null || seen.has(value)) return false;
  seen.add(value);

  const record = value as Record<string, unknown>;

  if (!root && ["function", "arrow", "function-expression"].includes(String(record.kind)))
    return false;

  if (record.kind === "import-expression") return true;

  return Object.entries(record).some(
    ([key, child]) =>
      key !== "span" && key !== "diagnostics" && callableHasNativeImport(child, false, seen),
  );
}

function callableParametersHaveUntrackedEvaluation(source: object): boolean {
  const record = source as Record<string, unknown>;

  if (!Array.isArray(record.parameters)) return true;
  return record.parameters.some((value) => {
    if (typeof value !== "object" || value === null) return true;
    return (value as { readonly kind?: unknown }).kind !== "identifier";
  });
}

function nativeUseCallableNameFor(
  source: object,
  options: IndexedGeneratedOptions,
  suggested: string | undefined,
): string | undefined {
  if (!options.nativeUseContext) return undefined;
  if (suggested && options.compatibleAnalysis?.components.has(source)) return suggested;

  const binding = [...(options.compatibleAnalysis?.bindings.values() ?? [])].find(
    (candidate) => candidate.declaration === source || candidate.initializer === source,
  );

  if (
    (source as { readonly kind?: string; readonly name?: string }).kind === "function-expression" &&
    (source as { readonly name?: string | null }).name
  )
    return suggested ?? (source as { readonly name: string }).name;

  if (suggested && binding && !binding.mutable) return suggested;
  if (binding && !binding.mutable) return binding.name;

  if (options.nativeUseContext.requiredCallables.has(source) || callableHasNativeImport(source))
    options.nativeUseContext.unprovedReasons.add(
      "A native-use callable has no immutable generated function identity.",
    );

  return undefined;
}

function nativeUseSpanFor(
  source: object,
  options: IndexedGeneratedOptions,
  callableName: string | undefined,
  generator: boolean,
  completionDriven: boolean,
): string | undefined {
  if (
    !options.nativeUseContext ||
    !options.nativeUseContext.assetAttemptId ||
    (!options.nativeUseContext.requiredCallables.has(source) && !callableHasNativeImport(source))
  )
    return undefined;

  if (!callableName || callableParametersHaveUntrackedEvaluation(source)) {
    options.nativeUseContext.unprovedReasons.add(
      "A native-use callable has parameter initialization that may run authored code before body entry.",
    );
    return undefined;
  }

  if (generator && !completionDriven)
    options.nativeUseContext.unprovedReasons.add(
      "A native-use generator has no compiler-managed completion driver.",
    );

  return uniqueName("__hesperiaNativeUseSpan", options.generatedNames ?? collectNames(source));
}

function instrumentNativeUseBody(
  body: GeneratedNode,
  options: IndexedGeneratedOptions,
  source: object,
  callableName: string | undefined,
  spanName: string | undefined,
  span: SourceSpan,
): GeneratedNode {
  const context = options.nativeUseContext;

  if (!context || !spanName || !callableName || body.type !== "BlockStatement") return body;

  const endName = uniqueName(
    "__hesperiaNativeUseEnd",
    options.generatedNames ?? collectNames(source),
  );
  const errorName = uniqueName(
    "__hesperiaNativeUseError",
    options.generatedNames ?? collectNames(source),
  );
  const port = identifier(context.portName, span, options.source);
  const end = identifier(endName, span, options.source);
  const spanValue = identifier(spanName, span, options.source);
  const error = identifier(errorName, span, options.source);
  const returned = object(
    [property("kind", literal("returned", span, options.source), span, options.source)],
    span,
    options.source,
  );
  const threw = object(
    [
      property("kind", literal("threw", span, options.source), span, options.source),
      property("cause", error, span, options.source),
    ],
    span,
    options.source,
  );
  const leave = call(port, "leave", [spanValue, end], span, options.source);
  const protectedLeave: GeneratedNode = {
    type: "TryStatement",
    block: {
      type: "BlockStatement",
      body: [{ type: "ExpressionStatement", expression: leave }],
      ...loc(span, options.source),
    },
    handler: {
      type: "CatchClause",
      param: null,
      body: { type: "BlockStatement", body: [] },
      ...loc(span, options.source),
    },
    finalizer: null,
    ...loc(span, options.source),
  };
  const catchBody: GeneratedNode = {
    type: "BlockStatement",
    body: [
      {
        type: "ExpressionStatement",
        expression: {
          type: "AssignmentExpression",
          operator: "=",
          left: end,
          right: threw,
          ...loc(span, options.source),
        },
        ...loc(span, options.source),
      },
      { type: "ThrowStatement", argument: error, ...loc(span, options.source) },
    ],
    ...loc(span, options.source),
  };
  const wrapped: GeneratedNode = {
    type: "BlockStatement",
    body: [
      constant(
        spanName,
        call(port, "enter", [identifier(callableName, span, options.source)], span, options.source),
        options,
      ),
      {
        type: "VariableDeclaration",
        kind: "let",
        declarations: [
          {
            type: "VariableDeclarator",
            id: identifier(endName, span, options.source),
            init: returned,
            ...loc(span, options.source),
          },
        ],
        ...loc(span, options.source),
      },
      {
        type: "TryStatement",
        block: body,
        handler: {
          type: "CatchClause",
          param: error,
          body: catchBody,
          ...loc(span, options.source),
        },
        finalizer: { type: "BlockStatement", body: [protectedLeave], ...loc(span, options.source) },
        ...loc(span, options.source),
      },
    ],
    ...loc(span, options.source),
  };

  return wrapped;
}

function recordNativeUseCallable(
  options: IndexedGeneratedOptions,
  actualSource: object,
  actualNode: object,
  name: string | undefined,
  async: boolean,
  generator: boolean,
  completionDriven: boolean,
): void {
  const context = options.nativeUseContext;

  if (
    !context ||
    !context.assetAttemptId ||
    (!context.requiredCallables.has(actualSource) && !callableHasNativeImport(actualSource))
  )
    return;

  if (!name || callableParametersHaveUntrackedEvaluation(actualSource)) {
    context.unprovedReasons.add(
      "A native-use callable has parameter initialization that may run authored code before body entry.",
    );
    return;
  }

  context.callables.push(
    Object.freeze({
      kind: "body" as const,
      actualNode,
      actualSource,
      name,
      async,
      generator,
      completion:
        generator && !completionDriven ? "unproved" : async || generator ? "async" : "synchronous",
    }),
  );
}

function isComponentDeclaration(
  statement: Extract<CanonicalStatement, { kind: "function" }>,
): boolean {
  return (
    !statement.generator &&
    (statement.component === true ||
      statement.props !== undefined ||
      isComponentBody(statement.body))
  );
}

function generateFunction(
  statement: Extract<CanonicalStatement, { kind: "function" }>,
  options: IndexedGeneratedOptions,
  runtime: GeneratedNode,
  exported: boolean | "named" | "default",
  generatedName?: string,
): GeneratedNode {
  const component = isComponentDeclaration(statement);
  const useCallableName = nativeUseCallableNameFor(
    statement,
    options,
    generatedName ?? statement.name,
  );
  const useSpanName = nativeUseSpanFor(
    statement,
    options,
    useCallableName,
    statement.generator,
    component && statement.async,
  );
  const nativeUseOptions = options.nativeUseContext
    ? {
        nativeUseSpanName: useSpanName,
        nativeUseCallableName: useCallableName,
        nativeUseCallableSource: statement,
      }
    : {};

  if (!component) {
    const functionOptions = {
      ...options,
      ...nativeUseOptions,
      asyncBody: false,
      importOperandContext: undefined,
    };
    const generatedBody = block(statement.body, functionOptions, runtime);
    const declaration: GeneratedNode = {
      type: "FunctionDeclaration",
      id: identifier(statement.name, statement.span, options.source),
      generator: statement.generator,
      async: statement.async,
      expression: false,
      params: statement.parameters.map((pattern) => generatePattern(pattern, functionOptions)),
      body: instrumentNativeUseBody(
        generatedBody,
        functionOptions,
        statement,
        useCallableName,
        useSpanName,
        statement.span,
      ),
      ...loc(statement.span, options.source),
    };

    recordNativeUseCallable(
      functionOptions,
      statement,
      declaration,
      useCallableName,
      statement.async,
      statement.generator,
      false,
    );

    return exported === "default"
      ? { type: "ExportDefaultDeclaration", declaration, ...loc(statement.span, options.source) }
      : exported
        ? {
            type: "ExportNamedDeclaration",
            declaration,
            specifiers: [],
            source: null,
            ...loc(statement.span, options.source),
          }
        : declaration;
  }

  const usedNames = collectNames(statement);
  const renderComponent = options.renderAnalysis?.components.get(statement);
  const metadataBridgeNameMap =
    options.renderTarget === "server" && renderComponent
      ? metadataBridgeNames(renderComponent, usedNames)
      : undefined;
  const compatibleComponent = options.compatibleAnalysis?.facts.evaluationSafe
    ? options.compatibleAnalysis.components.get(statement)
    : undefined;
  const ownerName = uniqueName("owner", usedNames);
  const owner = identifier(ownerName, statement.span, options.source);
  const structuralSiteManifestName = renderComponent
    ? options.structuralSiteManifestNames?.get(renderComponent.source)
    : undefined;
  const structuralSiteFrameName = structuralSiteManifestName
    ? uniqueName("__hesperiaStructuralFrame", usedNames)
    : undefined;
  const clientCapability = generateClientCapability(
    options.clientBindings,
    ownerName,
    usedNames,
    statement.span,
    options,
    runtime,
  );
  const clients = clientCapability?.declarations ?? [];
  const sourceBranchFlags = generatedResumeSourceBranchFlags(
    renderComponent,
    usedNames,
    statement.span,
    options,
  );
  const bodyOptions = {
    ...options,
    ...nativeUseOptions,
    resumeSourceBranchFlags: sourceBranchFlags.names,
    metadataBridgeNames: metadataBridgeNameMap,
    asyncBody: statement.async,
    nativeFactories: new Map<string, GeneratedNode>(),
    nativeFactoryDeclarations: [] as GeneratedNode[],
    ownerName,
    requestImportOwnerParameter: owner,
    clientCapabilityName: clientCapability?.name,
    renderComponent,
    structuralSiteManifestName,
    structuralSiteComponentRows: renderComponent
      ? options.structuralSiteManifestRows?.get(renderComponent.source)
      : undefined,
    structuralSiteComponentIndices: renderComponent
      ? options.structuralSiteManifestIndices?.get(renderComponent.source)
      : undefined,
    structuralSiteFrameName,
    structuralContinuationId: undefined,
    compatibleComponent,
    functionCreationComponentSource: compatibleComponent?.source,
    functionCreationNameContext: undefined,
  };
  const statements = statement.body.body.map((item) =>
    generateStatement(item, bodyOptions, runtime),
  );

  statements.push(...captureFallthrough(bodyOptions));
  const structuralFrame = structuralSiteFrameName
    ? [
        constant(
          structuralSiteFrameName,
          call(runtime, "bindStructuralSiteFrame", [owner], statement.span, options.source),
          bodyOptions,
        ),
      ]
    : [];
  const body = [
    ...structuralFrame,
    ...clients,
    ...compatibleEnvironment(bodyOptions),
    ...bodyOptions.nativeFactoryDeclarations,
    ...sourceBranchFlags.declarations,
    ...metadataBridgeDeclarations(statement.body, bodyOptions),
    ...statements,
  ];
  const componentBody = statement.async
    ? ({
        type: "BlockStatement",
        body,
        ...loc(statement.body.span, options.source),
      } as GeneratedNode)
    : ({
        type: "BlockStatement",
        body: [...styleOwnerBinding(owner, statement.span, options, statement.name), ...body],
        ...loc(statement.body.span, options.source),
      } as GeneratedNode);
  const instrumentedComponentBody = instrumentNativeUseBody(
    componentBody,
    bodyOptions,
    statement,
    useCallableName,
    useSpanName,
    statement.span,
  );
  const asyncGenerator: GeneratedNode = {
    type: "FunctionExpression",
    id: null,
    generator: true,
    async: false,
    expression: false,
    params: [],
    body: instrumentedComponentBody,
    ...loc(statement.span, options.source),
  };
  const factoryBody = statement.async
    ? call(runtime, "runAsyncBody", [owner, asyncGenerator], statement.span, options.source)
    : instrumentedComponentBody;
  const componentBodyCallable: GeneratedNode = {
    type: "ArrowFunctionExpression",
    id: null,
    generator: false,
    async: false,
    expression: false,
    params: [
      owner,
      ...statement.parameters.map((pattern) =>
        generatePattern(pattern, {
          ...options,
          ownerName,
          clientCapabilityName: clientCapability?.name,
          clientCapabilityInline: true,
        }),
      ),
    ],
    body: statement.async
      ? {
          type: "BlockStatement",
          body: [
            ...styleOwnerBinding(owner, statement.span, options, statement.name),
            { type: "ReturnStatement", argument: factoryBody },
          ],
          ...loc(statement.body.span, options.source),
        }
      : factoryBody,
    ...loc(statement.span, options.source),
  };
  const registered = projectPolicyDefinition(
    call(
      runtime,
      "defineComponent",
      [
        componentBodyCallable,
        ...componentOptions(statement.props, statement.async, statement.span, {
          ...options,
          renderComponent,
          compatibleComponent,
        }),
      ],
      statement.span,
      options.source,
    ),
    options,
    statement.span,
  );

  const arrayDefinition = options.renderedArrayDefinitions?.get(statement);
  const definition = arrayDefinition
    ? assignResumeDefinition(arrayDefinition, registered, statement.span, options)
    : registered;

  recordNativeUseCallable(
    bodyOptions,
    statement,
    componentBodyCallable,
    useCallableName,
    statement.async,
    false,
    statement.async,
  );
  const declaration: GeneratedNode = {
    type: "VariableDeclaration",
    kind: "const",
    declarations: [
      {
        type: "VariableDeclarator",
        id: identifier(generatedName ?? statement.name, statement.span, options.source),
        init: definition,
        ...loc(statement.span, options.source),
      },
    ],
    ...loc(statement.span, options.source),
  };

  return exported === "default"
    ? {
        type: "ExportDefaultDeclaration",
        declaration: options.resumeDefinitionAliases?.has(statement)
          ? assignResumeDefinition(
              options.resumeDefinitionAliases.get(statement)!,
              definition,
              statement.span,
              options,
            )
          : definition,
        ...loc(statement.span, options.source),
      }
    : exported
      ? {
          type: "ExportNamedDeclaration",
          declaration,
          specifiers: [],
          source: null,
          ...loc(statement.span, options.source),
        }
      : declaration;
}

function generateClassDeclaration(
  statement: Extract<CanonicalStatement, { kind: "class" }>,
  options: IndexedGeneratedOptions,
  runtime: GeneratedNode,
): GeneratedNode {
  if (options.functionCreationComponentSource && options.nativeUseContext)
    options.nativeUseContext.unprovedReasons.add(
      "A compatible component contains class-created methods outside the finite callable-creation capture shape.",
    );

  return {
    type: "ClassDeclaration",
    id: identifier(statement.name, statement.span, options.source),
    superClass: statement.superClass ? generateExpression(statement.superClass, options) : null,
    body: generateClassBody(statement.elements, options, runtime),
    ...loc(statement.span, options.source),
  };
}

function generateClassBody(
  elements: readonly import("./ir.ts").CanonicalClassElement[],
  options: IndexedGeneratedOptions,
  runtime: GeneratedNode,
): GeneratedNode {
  return {
    type: "ClassBody",
    body: elements.map((element) => generateClassElement(element, options, runtime)),
    ...loc(elements[0]?.span ?? emptySpan(), options.source),
  };
}

function generateClassElement(
  element: import("./ir.ts").CanonicalClassElement,
  options: IndexedGeneratedOptions,
  runtime: GeneratedNode,
): GeneratedNode {
  if (element.kind === "static-block")
    return {
      type: "StaticBlock",
      body: block(
        element.body,
        { ...options, asyncBody: false, importOperandContext: undefined },
        runtime,
      ).body,
      ...loc(element.span, options.source),
    };

  const key = classKeyNode(element.key, element.computed, options);

  if (element.kind === "field")
    return {
      type: "PropertyDefinition",
      key,
      computed: element.computed,
      static: element.static,
      value: element.initializer
        ? generateExpression(element.initializer, { ...options, importOperandContext: undefined })
        : null,
      ...loc(element.span, options.source),
    };

  return {
    type: "MethodDefinition",
    key,
    computed: element.computed,
    static: element.static,
    kind: element.methodKind,
    value: {
      type: "FunctionExpression",
      id: null,
      generator: false,
      async: element.async,
      expression: false,
      params: element.parameters.map((item) =>
        generatePattern(item, { ...options, importOperandContext: undefined }),
      ),
      body: block(
        element.body,
        { ...options, asyncBody: false, importOperandContext: undefined },
        runtime,
      ),
      ...loc(element.span, options.source),
    },
    ...loc(element.span, options.source),
  };
}

function classKeyNode(
  key: string | number | CanonicalExpression,
  computed: boolean,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  if (typeof key === "object") return generateExpression(key, options);

  if (typeof key === "number") return literal(key, emptySpan(), options.source);

  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
    ? identifier(key, emptySpan(), options.source)
    : literal(key, emptySpan(), options.source);
}

function block(
  value: CanonicalStatementBlock,
  options: IndexedGeneratedOptions,
  runtime: GeneratedNode,
): GeneratedNode {
  const body = value.body.map((item) => generateStatement(item, options, runtime));
  const bridgeDeclarations = metadataBridgeDeclarations(value, options);
  const declarations: GeneratedNode[] = [];

  if (options.functionCreationComponentSource && options.nativeUseContext) {
    for (let index = 0; index < value.body.length; index++) {
      const sourceStatement = value.body[index]!;

      if (sourceStatement.kind !== "function") continue;
      const emitted = body[index]!;
      const declaration =
        emitted.type === "ExportNamedDeclaration"
          ? (emitted.declaration as GeneratedNode)
          : emitted;

      if (declaration.type !== "FunctionDeclaration") continue;
      const callableName = astGeneratedIdentifierName(declaration.id);

      if (!callableName) {
        options.nativeUseContext.unprovedReasons.add(
          "A component-local function declaration has no exact generated binding to capture.",
        );
        continue;
      }

      declarations.push({
        type: "ExpressionStatement",
        expression: captureGeneratedFunctionCreation(
          declaration,
          identifier(callableName, sourceStatement.span, options.source),
          identifier(options.ownerName ?? "owner", sourceStatement.span, options.source),
          sourceStatement,
          sourceStatement.span,
          options,
          options.functionCreationRole ?? "component-inline",
          "post-declaration",
          `declaration:${sourceStatement.name}`,
        ),
        ...loc(sourceStatement.span, options.source),
      });
    }
  }

  let directiveCount = 0;

  while (directiveCount < body.length) {
    const statement = body[directiveCount]!;
    const expression =
      statement.type === "ExpressionStatement"
        ? (statement.expression as GeneratedNode | undefined)
        : undefined;

    if (expression?.type !== "Literal" || typeof expression.value !== "string") break;
    directiveCount++;
  }

  return {
    type: "BlockStatement",
    body: [
      ...body.slice(0, directiveCount),
      ...bridgeDeclarations,
      ...declarations,
      ...body.slice(directiveCount),
    ],
    ...loc(value.span, options.source),
  };
}

function variable(
  kind: "const" | "let" | "var",
  declarations: readonly CanonicalVariableDeclaration[],
  options: IndexedGeneratedOptions,
  runtime: GeneratedNode,
  sourceSpan: SourceSpan,
): GeneratedNode {
  const owner = runtimeOwner(options, sourceSpan);

  return {
    type: "VariableDeclaration",
    kind,
    declarations: declarations.map((declaration) => {
      const callableName =
        kind === "const" && declaration.pattern.kind === "identifier"
          ? declaration.pattern.name
          : undefined;
      const inlineFunctionInitializer =
        declaration.initializer?.kind === "arrow" ||
        declaration.initializer?.kind === "function-expression";
      const initializerOptions =
        declaration.initializer && !isCanonicalChild(declaration.initializer) && callableName
          ? {
              ...options,
              nativeUseCallableName: callableName,
              nativeUseCallableSource: declaration.initializer,
              ...(inlineFunctionInitializer && options.functionCreationComponentSource
                ? {
                    functionCreationRole: options.functionCreationRole ?? "component-inline",
                    functionCreationNameContext: { kind: "inferred" as const, name: callableName },
                  }
                : {}),
            }
          : inlineFunctionInitializer && options.functionCreationComponentSource
            ? {
                ...options,
                functionCreationRole: options.functionCreationRole ?? "component-inline",
                functionCreationNameContext: undefined,
              }
            : options;

      return {
        type: "VariableDeclarator",
        id: generatePattern(declaration.pattern, options),
        init:
          declaration.initializer === null
            ? null
            : isCanonicalChild(declaration.initializer)
              ? generateChild(declaration.initializer, options, owner)
              : componentFactoryExpression(declaration.initializer)
                ? generateComponentValue(declaration.initializer, {
                    ...initializerOptions,
                    styleComponentName:
                      declaration.pattern.kind === "identifier"
                        ? declaration.pattern.name
                        : undefined,
                  })!
                : generateExpression(declaration.initializer, initializerOptions),
        ...loc(declaration.span, options.source),
      };
    }),
    ...loc(sourceSpan, options.source),
  };
}

function returnStatement(
  argument: GeneratedNode | null,
  sourceSpan: SourceSpan,
  source: SourcePositions,
): GeneratedNode {
  return { type: "ReturnStatement", argument, ...loc(sourceSpan, source) };
}

function generatedReturn(
  statement: Extract<CanonicalStatement, { kind: "return" }>,
  options: IndexedGeneratedOptions,
): GeneratedNode | null {
  const continuation = options.renderComponent?.continuations.find(
    (item) => item.source === statement && item.kind === "render",
  );
  const structuralContinuationId = options.structuralContinuationId ?? continuation?.id;
  const renderOptions =
    structuralContinuationId === options.structuralContinuationId
      ? options
      : { ...options, structuralContinuationId };
  const returnedFunctionOptions =
    statement.argument &&
    !isCanonicalChild(statement.argument) &&
    (statement.argument.kind === "arrow" || statement.argument.kind === "function-expression") &&
    options.functionCreationComponentSource
      ? {
          ...options,
          functionCreationRole: options.functionCreationRole ?? "component-inline",
          functionCreationNameContext: { kind: "none" as const },
        }
      : options;
  const render = statement.argument
    ? isCanonicalChild(statement.argument)
      ? generateChild(statement.argument, renderOptions, runtimeOwner(options, statement.span))
      : generateExpression(statement.argument, returnedFunctionOptions)
    : literal(null, statement.span, options.source);

  if (options.renderTarget !== "server" || options.resumeContinuation || !continuation)
    return statement.argument ? render : null;

  return captureRender(render, continuation, options);
}

function captureRender(
  render: GeneratedNode,
  continuation: AnalyzedRenderContinuation,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const span = continuation.span;

  return call(
    optionsRuntime(options),
    "captureComponent",
    [
      runtimeOwner(options, span),
      literal(options.renderComponent!.id, span, options.source),
      literal(continuation.id, span, options.source),
      arrow(
        [],
        captureValues(continuation.captures, span, options, continuation),
        span,
        options.source,
      ),
      arrow([], render, span, options.source),
      arrow(
        [],
        captureSourceRoots(continuation.sourceFactories, span, options),
        span,
        options.source,
      ),
    ],
    span,
    options.source,
  );
}

function mutationTaskCaptureOperands(
  capture: RenderCapture,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode[] {
  const task = capture.mutationTask!;
  const marker = options.clientBindings.get(task.importedBindingId);

  if (marker?.kind !== "import" || marker.mode !== "direct")
    throw new TypeError("A checked Mutation capture has no direct imported API");

  return [
    literal(capture.id, span, options.source),
    literal(task.componentId, span, options.source),
    literal(task.useId, span, options.source),
    identifier(marker.local, span, options.source),
    literal(task.memberName, span, options.source),
  ];
}

function captureValues(
  captures: readonly RenderCapture[],
  span: SourceSpan,
  options: IndexedGeneratedOptions,
  continuation?: AnalyzedRenderContinuation,
): GeneratedNode {
  const values: GeneratedNode[] = captures.map((capture) => {
    if (capture.mutationTask)
      return call(
        optionsRuntime(options),
        "captureDormantMutationTask",
        [
          runtimeOwner(options, span),
          ...mutationTaskCaptureOperands(capture, span, options),
          identifier(options.bindingAliases?.get(capture.id) ?? capture.name, span, options.source),
        ],
        span,
        options.source,
      );

    if (
      (capture.sourceUseAlias === "awaited" ||
        capture.sourceUseAlias === "base-feed" ||
        capture.sourceUseAlias === "projected-feed" ||
        capture.sourceUseAlias === "channel") &&
      (!capture.sourceUseId || !capture.sourceComponentId)
    )
      throw new TypeError("A source-alias capture has no exact checked source identity");

    const sourceAliasProperties =
      capture.sourceUseAlias === "awaited" ||
      capture.sourceUseAlias === "base-feed" ||
      capture.sourceUseAlias === "projected-feed" ||
      capture.sourceUseAlias === "channel"
        ? [
            property(
              "sourceUseId",
              literal(capture.sourceUseId!, span, options.source),
              span,
              options.source,
            ),
            property(
              "sourceComponentId",
              literal(capture.sourceComponentId!, span, options.source),
              span,
              options.source,
            ),
            property(
              "sourceUseAlias",
              literal(capture.sourceUseAlias, span, options.source),
              span,
              options.source,
            ),
          ]
        : [];
    const bridgeName = options.metadataBridgeNames?.get(capture.id);

    if (bridgeName)
      return call(
        optionsRuntime(options),
        "captureResumeBinding",
        [
          runtimeOwner(options, span),
          literal(capture.id, span, options.source),
          identifier(bridgeName, span, options.source),
          literal(capture.kind, span, options.source),
          ...(sourceAliasProperties.length === 0
            ? []
            : [object(sourceAliasProperties, span, options.source)]),
        ],
        span,
        options.source,
      );

    if (capture.sourceUseAlias === "base-feed" || capture.sourceUseAlias === "projected-feed") {
      sourceAliasProperties.push(
        property("sourceKind", literal("feed", span, options.source), span, options.source),
        property(
          "sourceOwnerId",
          member(runtimeOwner(options, span), "identity", span, options.source),
          span,
          options.source,
        ),
        property(
          "sourceConsumerOwnerId",
          member(runtimeOwner(options, span), "identity", span, options.source),
          span,
          options.source,
        ),
      );
    }

    const value = identifier(
      options.bindingAliases?.get(capture.id) ?? capture.name,
      span,
      options.source,
    );
    const branchUse = capture.kind === "state" ? capture.sourceUseId : undefined;
    const stateSkipped =
      branchUse && options.resumeSourceBranchFlags?.has(branchUse)
        ? {
            type: "LogicalExpression",
            operator: "&&",
            left: {
              type: "BinaryExpression",
              operator: "===",
              left: resumeSourceBranchFlagExpression(branchUse, span, options),
              right: literal(false, span, options.source),
              ...loc(span, options.source),
            },
            right: {
              type: "BinaryExpression",
              operator: "===",
              left: identifier(
                options.bindingAliases?.get(capture.id) ?? capture.name,
                span,
                options.source,
              ),
              right: resumeUndefinedValue(span, options.source),
              ...loc(span, options.source),
            },
            ...loc(span, options.source),
          }
        : undefined;
    const kind = stateSkipped
      ? {
          type: "ConditionalExpression",
          test: stateSkipped,
          consequent: literal("value", span, options.source),
          alternate: literal("state", span, options.source),
          ...loc(span, options.source),
        }
      : literal(capture.kind, span, options.source);

    return object(
      [
        property("id", literal(capture.id, span, options.source), span, options.source),
        property("kind", kind, span, options.source),
        property("value", value, span, options.source),
        ...sourceAliasProperties,
      ],
      span,
      options.source,
    );
  });

  if (continuation) {
    const sourceUseIds = new Set(continuation.sourceFactories.map((factory) => factory.use.id));

    for (const useId of sourceUseIds) {
      values.push(
        object(
          [
            property(
              "id",
              literal(resumeSourceBranchCaptureId(continuation.id, useId), span, options.source),
              span,
              options.source,
            ),
            property("kind", literal("value", span, options.source), span, options.source),
            property(
              "value",
              resumeSourceBranchFlagExpression(useId, span, options),
              span,
              options.source,
            ),
          ],
          span,
          options.source,
        ),
      );
    }
  }

  return array(values, span, options.source);
}

function resumeSourceBranchFlagExpression(
  useId: string,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const mapName = options.resumeSourceBranchWeakMapName;

  if (!mapName) return resumeUndefinedValue(span, options.source);

  const owner = runtimeOwner(options, span);
  const branchMap = call(
    identifier(mapName, span, options.source),
    "get",
    [owner],
    span,
    options.source,
  );

  return {
    type: "LogicalExpression",
    operator: "&&",
    left: branchMap,
    right: call(
      call(
        identifier(mapName, span, options.source),
        "get",
        [runtimeOwner(options, span)],
        span,
        options.source,
      ),
      "get",
      [literal(useId, span, options.source)],
      span,
      options.source,
    ),
    ...loc(span, options.source),
  };
}

function resumeSourceBranchUpdateStatements(
  useId: string,
  state: true | false,
  options: IndexedGeneratedOptions,
  names: Set<string>,
  span: SourceSpan,
): GeneratedNode[] {
  const mapName = options.resumeSourceBranchWeakMapName;

  if (!mapName || !options.resumeSourceBranchFlags?.has(useId)) return [];

  const owner = runtimeOwner(options, span);
  const branchMapName = uniqueName("__resumeSourceBranchMap", names);
  const branchMap = identifier(branchMapName, span, options.source);
  const map = identifier(mapName, span, options.source);
  const statements: GeneratedNode[] = [
    {
      type: "VariableDeclaration",
      kind: "let",
      declarations: [
        {
          type: "VariableDeclarator",
          id: branchMap,
          init: call(map, "get", [owner], span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "IfStatement",
      test: {
        type: "UnaryExpression",
        operator: "!",
        prefix: true,
        argument: branchMap,
        ...loc(span, options.source),
      },
      consequent: {
        type: "BlockStatement",
        body: [
          {
            type: "ExpressionStatement",
            expression: {
              type: "AssignmentExpression",
              operator: "=",
              left: branchMap,
              right: {
                type: "NewExpression",
                callee: identifier("Map", span, options.source),
                arguments: [],
              },
              ...loc(span, options.source),
            },
            ...loc(span, options.source),
          },
          {
            type: "ExpressionStatement",
            expression: call(map, "set", [owner, branchMap], span, options.source),
            ...loc(span, options.source),
          },
        ],
        ...loc(span, options.source),
      },
      alternate: null,
      ...loc(span, options.source),
    },
  ];

  const setOutcome = call(
    branchMap,
    "set",
    [literal(useId, span, options.source), literal(state, span, options.source)],
    span,
    options.source,
  );

  if (state) {
    statements.push({
      type: "ExpressionStatement",
      expression: setOutcome,
      ...loc(span, options.source),
    });
  } else {
    statements.push({
      type: "IfStatement",
      test: {
        type: "BinaryExpression",
        operator: "!==",
        left: call(branchMap, "get", [literal(useId, span, options.source)], span, options.source),
        right: literal(true, span, options.source),
        ...loc(span, options.source),
      },
      consequent: {
        type: "BlockStatement",
        body: [
          { type: "ExpressionStatement", expression: setOutcome, ...loc(span, options.source) },
        ],
        ...loc(span, options.source),
      },
      alternate: null,
      ...loc(span, options.source),
    });
  }

  return statements;
}

function metadataBridgeNames(
  component: AnalyzedRenderComponent,
  names: Set<string>,
): ReadonlyMap<string, string> {
  const result = new Map<string, string>();

  for (const captures of component.metadataBridgeScopes.values())
    for (const capture of captures)
      if (!result.has(capture.id))
        result.set(capture.id, uniqueName("__metadataBridge_" + capture.name, names));

  return result;
}

function metadataBridgeDeclarations(
  scope: object,
  options: IndexedGeneratedOptions,
): GeneratedNode[] {
  if (options.renderTarget !== "server" || !options.renderComponent) return [];

  const component = options.renderComponent;
  const captures = component.metadataBridgeScopes.get(scope) ?? [];

  return captures.map((capture) => {
    const bridgeName = options.metadataBridgeNames?.get(capture.id);

    if (!bridgeName)
      throw new TypeError("A metadata binding scope has no generated bridge binding");

    const span =
      "span" in scope && typeof (scope as { readonly span?: unknown }).span === "object"
        ? (scope as { readonly span: SourceSpan }).span
        : emptySpan();
    const args: GeneratedNode[] = [
      runtimeOwner(options, span),
      arrow([], identifier(capture.name, span, options.source), span, options.source),
    ];

    if (capture.mutable) {
      const value = identifier(
        uniqueName("__metadataBridgeValue_" + capture.name, collectNames(component.source)),
        span,
        options.source,
      );

      args.push(
        arrow(
          [value],
          {
            type: "AssignmentExpression",
            operator: "=",
            left: identifier(capture.name, span, options.source),
            right: value,
            ...loc(span, options.source),
          },
          span,
          options.source,
        ),
      );
    }

    return constant(
      bridgeName,
      call(optionsRuntime(options), "createResumeBindingBridge", args, span, options.source),
      options,
    );
  });
}

function blockWithEntryBridges(
  blockNode: GeneratedNode,
  declarations: readonly GeneratedNode[],
): GeneratedNode {
  if (declarations.length === 0 || blockNode.type !== "BlockStatement") return blockNode;

  const body = Array.isArray(blockNode.body) ? blockNode.body : [];
  let directiveCount = 0;

  while (directiveCount < body.length) {
    const statement = body[directiveCount]!;
    const expression =
      statement.type === "ExpressionStatement"
        ? (statement.expression as GeneratedNode | undefined)
        : undefined;

    if (expression?.type !== "Literal" || typeof expression.value !== "string") break;
    directiveCount++;
  }

  return {
    ...blockNode,
    body: [...body.slice(0, directiveCount), ...declarations, ...body.slice(directiveCount)],
  };
}

function generatedResumeSourceBranchFlags(
  component: AnalyzedRenderComponent | undefined,
  names: Set<string>,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): {
  readonly names: ReadonlyMap<string, string>;
  readonly declarations: readonly GeneratedNode[];
} {
  const namesByUse = new Map<string, string>();

  if (options.renderTarget !== "server" || !component)
    return { names: namesByUse, declarations: [] };

  for (const use of componentResolvedSourceUses(component))
    if (use.kind !== "graph") namesByUse.set(use.id, use.id);

  const branchOptions = { ...options, resumeSourceBranchFlags: namesByUse };
  const declarations: GeneratedNode[] = [];

  for (const site of component.metadataSourceRootSites) {
    const use = component.sourceUseSites.get(site);

    if (!use || "resolution" in use)
      throw new TypeError("A metadata source site has no exact resolved source use");

    declarations.push(
      ...resumeSourceBranchUpdateStatements(
        use.id,
        false,
        branchOptions,
        names,
        (site as { readonly span: SourceSpan }).span ?? span,
      ),
    );
  }

  return { names: namesByUse, declarations };
}

function captureSourceRoots(
  factories: readonly RenderSourceFactory[],
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  return array(
    factories.map((factory) => {
      const use = resumeSourceUseObject(
        factory.use,
        span,
        options.source,
        options.resumeSourceUseNames,
      );
      const source =
        factory.bindingId && factory.bindingName
          ? identifier(
              options.bindingAliases?.get(factory.bindingId) ?? factory.bindingName,
              span,
              options.source,
            )
          : call(
              optionsRuntime(options),
              "readResumeSource",
              [runtimeOwner(options, span), use],
              span,
              options.source,
            );
      const row = object(
        [
          property("use", use, span, options.source),
          property("source", source, span, options.source),
        ],
        span,
        options.source,
      );

      if (!options.resumeSourceBranchFlags?.has(factory.use.id)) return row;
      return {
        type: "SpreadElement",
        argument: {
          type: "ConditionalExpression",
          test: {
            type: "BinaryExpression",
            operator: "===",
            left: resumeSourceBranchFlagExpression(factory.use.id, span, options),
            right: literal(false, span, options.source),
            ...loc(span, options.source),
          },
          consequent: array([], span, options.source),
          alternate: array([row], span, options.source),
          ...loc(span, options.source),
        },
        ...loc(span, options.source),
      };
    }),
    span,
    options.source,
  );
}

function componentResolvedSourceUses(component: AnalyzedRenderComponent): RenderSourceUse[] {
  const uses = new Map<string, RenderSourceUse>();

  for (const use of component.sourceUseSites.values())
    if (!("resolution" in use)) uses.set(use.id, use);

  return [...uses.values()];
}

function metadataBindingBridgeExpression(
  capture: RenderCapture,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode | undefined {
  const bridgeName = options.metadataBridgeNames?.get(capture.id);

  return bridgeName ? identifier(bridgeName, span, options.source) : undefined;
}

function metadataResumeCaptureDescriptor(
  expression: Extract<CanonicalExpression, { kind: "call" }>,
  use: RenderSourceUse,
  options: IndexedGeneratedOptions,
  expected?: { readonly rank: GeneratedNode; readonly nativeSlot: GeneratedNode },
): GeneratedNode {
  const plan = options.renderComponent?.metadataCapturePlans.get(expression);
  const properties: GeneratedNode[] = [
    property(
      "occurrence",
      literal(use.id, expression.span, options.source),
      expression.span,
      options.source,
    ),
  ];

  if (expected) {
    properties.push(
      property(
        "expected",
        object(
          [
            property("rank", expected.rank, expression.span, options.source),
            property("nativeSlot", expected.nativeSlot, expression.span, options.source),
          ],
          expression.span,
          options.source,
        ),
        expression.span,
        options.source,
      ),
    );
  } else if (plan && plan.captures.length > 0) {
    const bindings = plan.captures.map((capture) => {
      const bridge = metadataBindingBridgeExpression(capture, expression.span, options);

      if (!bridge)
        throw new TypeError("A metadata prerequisite has no authentic lexical binding bridge");

      const properties = [
        property(
          "bindingId",
          literal(capture.id, expression.span, options.source),
          expression.span,
          options.source,
        ),
        property("bridge", bridge, expression.span, options.source),
      ];

      if (
        capture.sourceUseAlias === "awaited" ||
        capture.sourceUseAlias === "base-feed" ||
        capture.sourceUseAlias === "projected-feed" ||
        capture.sourceUseAlias === "channel"
      ) {
        if (!capture.sourceUseId || !capture.sourceComponentId)
          throw new TypeError("A metadata source capture has no checked source identity");

        properties.push(
          property(
            "sourceUseId",
            literal(capture.sourceUseId, expression.span, options.source),
            expression.span,
            options.source,
          ),
          property(
            "sourceComponentId",
            literal(capture.sourceComponentId, expression.span, options.source),
            expression.span,
            options.source,
          ),
          property(
            "sourceUseAlias",
            literal(capture.sourceUseAlias, expression.span, options.source),
            expression.span,
            options.source,
          ),
        );
      }

      return object(properties, expression.span, options.source);
    });

    properties.push(
      property(
        "captureBindings",
        arrow(
          [],
          array(bindings, expression.span, options.source),
          expression.span,
          options.source,
        ),
        expression.span,
        options.source,
      ),
    );
  }

  return object(
    [
      property(
        "metadata",
        object(properties, expression.span, options.source),
        expression.span,
        options.source,
      ),
    ],
    expression.span,
    options.source,
  );
}

function recordResumeDerivedSourceCall(
  expression: Extract<CanonicalExpression, { kind: "call" }>,
  use: RenderSourceUse,
  plan: DerivedSourceCapturePlan,
  options: IndexedGeneratedOptions,
  names: Set<string>,
): GeneratedNode {
  const callee = expression.callee;
  const safeCallee =
    callee.kind === "identifier" ||
    (callee.kind === "member" &&
      !callee.computed &&
      !callee.optional &&
      callee.property.kind === "identifier" &&
      callee.property.name === "derived");

  if (
    plan.clientOperation !== "derived" ||
    plan.use.id !== use.id ||
    plan.use.component !== use.component ||
    plan.use.kind !== "derived" ||
    expression.optional ||
    !safeCallee ||
    plan.compute !== expression.arguments[0] ||
    (plan.compute.kind !== "arrow" && plan.compute.kind !== "function-expression") ||
    expression.arguments.some((argument) => argument.kind === "spread") ||
    expression.arguments.length < 1 ||
    expression.arguments.length > 2
  )
    throw new TypeError("A captured Derived source has no authenticated inline Client callback");

  const span = expression.span;
  const source = options.source;
  const computeName = uniqueName("__resumeDerivedCompute", names);
  const compute = identifier(computeName, span, source);
  const receiverName = uniqueName("__resumeDerivedReceiver", names);
  const calleeName = uniqueName("__resumeDerivedFactory", names);
  const receiver = identifier(receiverName, span, source);
  const factory = identifier(calleeName, span, source);
  const construct: GeneratedNode[] = [];
  let receiverValue: GeneratedNode;

  if (callee.kind === "member") {
    construct.push(constant(receiverName, generateExpression(callee.object, options), options));
    construct.push(constant(calleeName, member(receiver, "derived", span, source), options));
    receiverValue = receiver;
  } else {
    construct.push(constant(calleeName, generateExpression(callee, options), options));
    receiverValue = resumeUndefinedValue(span, source);
  }

  construct.push({
    type: "ExpressionStatement",
    expression: {
      type: "AssignmentExpression",
      operator: "=",
      left: compute,
      right: generateArgument(expression.arguments[0]!, options),
      ...loc(span, source),
    },
    ...loc(span, source),
  });
  const actualArguments = [
    compute,
    ...expression.arguments.slice(1).map((argument) => generateArgument(argument, options)),
  ];

  construct.push(
    returnStatement(
      call(
        optionsRuntime(options),
        "invokeResumeSource",
        [factory, receiverValue, array(actualArguments, span, source)],
        span,
        source,
      ),
      span,
      source,
    ),
  );

  const descriptor = derivedResumeCaptureDescriptor(plan, compute, span, options);
  const checked = call(
    optionsRuntime(options),
    "recordResumeSource",
    [
      runtimeOwner(options, span),
      resumeSourceUseObject(use, span, source, options.resumeSourceUseNames),
      arrow(
        [],
        {
          type: "BlockStatement",
          body: construct,
          ...loc(span, source),
        },
        span,
        source,
      ),
      descriptor,
    ],
    span,
    source,
  );

  return invoke(
    arrow(
      [],
      {
        type: "BlockStatement",
        body: [
          {
            type: "VariableDeclaration",
            kind: "let",
            declarations: [{ type: "VariableDeclarator", id: compute, init: null }],
            ...loc(span, source),
          },
          returnStatement(checked, span, source),
        ],
        ...loc(span, source),
      },
      span,
      source,
    ),
    [],
    span,
    source,
  );
}

function derivedResumeCaptureDescriptor(
  plan: DerivedSourceCapturePlan,
  compute: GeneratedNode,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const source = options.source;
  const bindings = plan.captures.map((capture) => {
    const bridgeName = options.metadataBridgeNames?.get(capture.id);

    if (!bridgeName) throw new TypeError("A Derived callback binding has no shared lexical bridge");
    const properties = [
      property("bindingId", literal(capture.id, span, source), span, source),
      property("bridge", identifier(bridgeName, span, source), span, source),
    ];

    return object(properties, span, source);
  });

  return object(
    [
      property(
        "derived",
        object(
          [
            property("readCompute", arrow([], compute, span, source), span, source),
            property(
              "captureBindings",
              arrow([], array(bindings, span, source), span, source),
              span,
              source,
            ),
          ],
          span,
          source,
        ),
        span,
        source,
      ),
    ],
    span,
    source,
  );
}

function createMetadataSourceCall(
  expression: Extract<CanonicalExpression, { kind: "call" }>,
  use: RenderSourceUse,
  input: GeneratedNode,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  return call(
    optionsRuntime(options),
    "createMetadataSource",
    [
      runtimeOwner(options, expression.span),
      input,
      literal(use.id, expression.span, options.source),
    ],
    expression.span,
    options.source,
  );
}

function preparedStateResumeSourceCall(
  factory: RenderSourceFactory,
  row: GeneratedNode,
  owner: GeneratedNode,
  sources: GeneratedNode,
  clientName: string,
  repeatedUseIds: GeneratedNode,
  options: IndexedGeneratedOptions,
  names: Set<string>,
): GeneratedNode[] {
  const expression = factory.expression;
  const callee = expression.kind === "call" ? expression.callee : undefined;
  const safeCallee =
    callee?.kind === "identifier" ||
    (callee?.kind === "member" &&
      !callee.computed &&
      callee.property.kind === "identifier" &&
      callee.property.name === "state");

  if (factory.use.kind !== "state" || factory.clientOperation !== "state" || !safeCallee)
    throw new TypeError(
      "A captured metadata State source has no authenticated direct Client factory",
    );

  const span = expression.span;
  const client = identifier(clientName, span, options.source);
  const argumentCount = member(row, "argumentCount", span, options.source);
  const countIsZero: GeneratedNode = {
    type: "BinaryExpression",
    operator: "===",
    left: argumentCount,
    right: literal(0, span, options.source),
    ...loc(span, options.source),
  };
  const countIsOne: GeneratedNode = {
    type: "BinaryExpression",
    operator: "===",
    left: member(row, "argumentCount", span, options.source),
    right: literal(1, span, options.source),
    ...loc(span, options.source),
  };
  const initial = member(row, "initial", span, options.source);
  const args: GeneratedNode = {
    type: "ConditionalExpression",
    test: countIsZero,
    consequent: array([], span, options.source),
    alternate: {
      type: "ConditionalExpression",
      test: countIsOne,
      consequent: array([initial], span, options.source),
      alternate: array([initial, resumeUndefinedValue(span, options.source)], span, options.source),
      ...loc(span, options.source),
    },
    ...loc(span, options.source),
  };
  const receiver = callee?.kind === "member" ? client : resumeUndefinedValue(span, options.source);
  const construction = call(
    optionsRuntime(options),
    "invokeResumeSource",
    [
      member(identifier(clientName, span, options.source), "state", span, options.source),
      receiver,
      args,
    ],
    span,
    options.source,
  );
  const descriptor = object(
    [
      property(
        "expectedSource",
        object(
          [
            property(
              "nativeSlot",
              member(row, "nativeSlot", span, options.source),
              span,
              options.source,
            ),
          ],
          span,
          options.source,
        ),
        span,
        options.source,
      ),
    ],
    span,
    options.source,
  );
  const checked = call(
    optionsRuntime(options),
    "recordResumeSource",
    [
      owner,
      resumeSourceUseObject(factory.use, span, options.source, options.resumeSourceUseNames),
      arrow([], construction, span, options.source),
      descriptor,
    ],
    span,
    options.source,
  );
  const sourceName = uniqueName("__preparedMetadataState", names);

  return [
    constant(sourceName, checked, options),
    {
      type: "IfStatement",
      test: {
        type: "UnaryExpression",
        operator: "!",
        prefix: true,
        argument: call(
          repeatedUseIds,
          "has",
          [member(row, "useId", span, options.source)],
          span,
          options.source,
        ),
        ...loc(span, options.source),
      },
      consequent: {
        type: "BlockStatement",
        body: [
          {
            type: "ExpressionStatement",
            expression: call(
              sources,
              "set",
              [
                literal(factory.use.id, span, options.source),
                identifier(sourceName, span, options.source),
              ],
              span,
              options.source,
            ),
            ...loc(span, options.source),
          },
        ],
        ...loc(span, options.source),
      },
      alternate: null,
      ...loc(span, options.source),
    },
  ];
}

function preparedDerivedResumeSourceCall(
  plan: DerivedSourceCapturePlan,
  row: GeneratedNode,
  owner: GeneratedNode,
  record: GeneratedNode,
  sources: GeneratedNode,
  clientName: string,
  repeatedUseIds: GeneratedNode,
  options: IndexedGeneratedOptions,
  names: Set<string>,
): GeneratedNode[] {
  const expression = plan.expression;
  const callee = expression.callee;
  const safeCallee =
    callee.kind === "identifier" ||
    (callee.kind === "member" &&
      !callee.computed &&
      !callee.optional &&
      callee.property.kind === "identifier" &&
      callee.property.name === "derived");

  if (
    plan.clientOperation !== "derived" ||
    plan.use.kind !== "derived" ||
    plan.expression.arguments[0] !== plan.compute ||
    (plan.compute.kind !== "arrow" && plan.compute.kind !== "function-expression") ||
    !safeCallee
  )
    throw new TypeError("A Derived callback has an unrepresented checked source construction");

  const span = expression.span;
  const bindingRows = member(row, "bindings", span, options.source);
  const bindingEntryName = uniqueName("__derivedBinding", names);
  const bindingValueName = uniqueName("__derivedBindingValue", names);
  const bindingValue = identifier(bindingValueName, span, options.source);
  const bindingEntry = identifier(bindingEntryName, span, options.source);
  const hasOwnSourceSlot = (value: GeneratedNode): GeneratedNode =>
    invoke(
      member(
        member(
          member(identifier("Object", span, options.source), "prototype", span, options.source),
          "hasOwnProperty",
          span,
          options.source,
        ),
        "call",
        span,
        options.source,
      ),
      [value, literal("sourceSlot", span, options.source)],
      span,
      options.source,
    );
  const hasOwnSourceProjection = (value: GeneratedNode): GeneratedNode =>
    invoke(
      member(
        member(
          member(identifier("Object", span, options.source), "prototype", span, options.source),
          "hasOwnProperty",
          span,
          options.source,
        ),
        "call",
        span,
        options.source,
      ),
      [value, literal("sourceProjection", span, options.source)],
      span,
      options.source,
    );
  const typeIs = (value: GeneratedNode, type: string): GeneratedNode => ({
    type: "BinaryExpression",
    operator: "===",
    left: { type: "UnaryExpression", operator: "typeof", prefix: true, argument: value },
    right: literal(type, span, options.source),
    ...loc(span, options.source),
  });
  const not = (value: GeneratedNode): GeneratedNode => ({
    type: "UnaryExpression",
    operator: "!",
    prefix: true,
    argument: value,
    ...loc(span, options.source),
  });
  const or = (values: readonly GeneratedNode[]): GeneratedNode =>
    values.slice(1).reduce<GeneratedNode>(
      (left, right) => ({
        type: "LogicalExpression",
        operator: "||",
        left,
        right,
        ...loc(span, options.source),
      }),
      values[0]!,
    );
  const throwTypeError = (message: string): GeneratedNode => ({
    type: "ThrowStatement",
    argument: {
      type: "NewExpression",
      callee: identifier("TypeError", span, options.source),
      arguments: [literal(message, span, options.source)],
      ...loc(span, options.source),
    },
    ...loc(span, options.source),
  });

  if (plan.unsupportedSourceUses.length > 0)
    return [throwTypeError("A Derived callback has an unrepresented checked source construction")];

  const statements: GeneratedNode[] = [
    {
      type: "IfStatement",
      test: not(
        call(
          identifier("Array", span, options.source),
          "isArray",
          [bindingRows],
          span,
          options.source,
        ),
      ),
      consequent: {
        type: "BlockStatement",
        body: [throwTypeError("A Derived source has no binding row array")],
      },
      alternate: null,
      ...loc(span, options.source),
    },
    {
      type: "IfStatement",
      test: {
        type: "BinaryExpression",
        operator: "!==",
        left: member(bindingRows, "length", span, options.source),
        right: literal(plan.captures.length, span, options.source),
        ...loc(span, options.source),
      },
      consequent: {
        type: "BlockStatement",
        body: [throwTypeError("A Derived source has an unexpected lexical binding set")],
      },
      alternate: null,
      ...loc(span, options.source),
    },
  ];
  const bindingValid = arrow(
    [bindingValue],
    not(
      or([
        not(typeIs(bindingValue, "object")),
        {
          type: "BinaryExpression",
          operator: "===",
          left: bindingValue,
          right: literal(null, span, options.source),
          ...loc(span, options.source),
        },
        not(typeIs(member(bindingValue, "bindingId", span, options.source), "string")),
        {
          type: "BinaryExpression",
          operator: "===",
          left: member(
            member(bindingValue, "bindingId", span, options.source),
            "length",
            span,
            options.source,
          ),
          right: literal(0, span, options.source),
          ...loc(span, options.source),
        },
        not(typeIs(member(bindingValue, "captureId", span, options.source), "string")),
        {
          type: "BinaryExpression",
          operator: "===",
          left: member(
            member(bindingValue, "captureId", span, options.source),
            "length",
            span,
            options.source,
          ),
          right: literal(0, span, options.source),
          ...loc(span, options.source),
        },
        {
          type: "LogicalExpression",
          operator: "&&",
          left: hasOwnSourceSlot(bindingValue),
          right: or([
            not(typeIs(member(bindingValue, "sourceSlot", span, options.source), "string")),
            {
              type: "BinaryExpression",
              operator: "===",
              left: member(
                member(bindingValue, "sourceSlot", span, options.source),
                "length",
                span,
                options.source,
              ),
              right: literal(0, span, options.source),
              ...loc(span, options.source),
            },
          ]),
          ...loc(span, options.source),
        },
        {
          type: "LogicalExpression",
          operator: "&&",
          left: hasOwnSourceProjection(bindingValue),
          right: not(
            or([
              {
                type: "BinaryExpression",
                operator: "===",
                left: member(bindingValue, "sourceProjection", span, options.source),
                right: literal("accessor", span, options.source),
                ...loc(span, options.source),
              },
              {
                type: "BinaryExpression",
                operator: "===",
                left: member(bindingValue, "sourceProjection", span, options.source),
                right: literal("native", span, options.source),
                ...loc(span, options.source),
              },
            ]),
          ),
          ...loc(span, options.source),
        },
      ]),
    ),
    span,
    options.source,
  );

  statements.push({
    type: "IfStatement",
    test: not(call(bindingRows, "every", [bindingValid], span, options.source)),
    consequent: {
      type: "BlockStatement",
      body: [throwTypeError("A Derived source has an invalid lexical binding row")],
    },
    alternate: null,
    ...loc(span, options.source),
  });
  const bindingSeen = identifier(uniqueName("__derivedBindingIds", names), span, options.source);

  statements.push({
    type: "VariableDeclaration",
    kind: "const",
    declarations: [
      {
        type: "VariableDeclarator",
        id: bindingSeen,
        init: {
          type: "NewExpression",
          callee: identifier("Set", span, options.source),
          arguments: [],
        },
      },
    ],
    ...loc(span, options.source),
  });
  statements.push({
    type: "ForOfStatement",
    await: false,
    left: {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [{ type: "VariableDeclarator", id: bindingEntry, init: null }],
      ...loc(span, options.source),
    },
    right: bindingRows,
    body: {
      type: "BlockStatement",
      body: [
        {
          type: "IfStatement",
          test: call(
            bindingSeen,
            "has",
            [member(bindingEntry, "bindingId", span, options.source)],
            span,
            options.source,
          ),
          consequent: {
            type: "BlockStatement",
            body: [throwTypeError("A Derived source repeats a lexical binding row")],
          },
          alternate: null,
          ...loc(span, options.source),
        },
        {
          type: "ExpressionStatement",
          expression: call(
            bindingSeen,
            "add",
            [member(bindingEntry, "bindingId", span, options.source)],
            span,
            options.source,
          ),
          ...loc(span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
    ...loc(span, options.source),
  });

  const aliases = new Map(options.bindingAliases ?? []);
  const cells = new Map(options.bindingCells ?? []);

  for (const capture of plan.captures) {
    const entryName = uniqueName("__derivedBindingEntry_" + capture.name, names);
    const entry = identifier(entryName, span, options.source);
    const predicate = arrow(
      [bindingEntry],
      {
        type: "BinaryExpression",
        operator: "===",
        left: member(bindingEntry, "bindingId", span, options.source),
        right: literal(capture.id, span, options.source),
        ...loc(span, options.source),
      },
      span,
      options.source,
    );

    statements.push({
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: entry,
          init: invoke(
            member(bindingRows, "find", span, options.source),
            [predicate],
            span,
            options.source,
          ),
        },
      ],
      ...loc(span, options.source),
    });
    statements.push({
      type: "IfStatement",
      test: not(entry),
      consequent: {
        type: "BlockStatement",
        body: [throwTypeError("A Derived source is missing a lexical binding")],
      },
      alternate: null,
      ...loc(span, options.source),
    });
    const captureId = member(entry, "captureId", span, options.source);
    const sourceSlot = member(entry, "sourceSlot", span, options.source);
    const sourceProjectionValue = member(entry, "sourceProjection", span, options.source);
    const hasSourceSlotValue = hasOwnSourceSlot(entry);
    const hasSourceProjectionValue = hasOwnSourceProjection(entry);
    let sourceUse: RenderSourceUse | undefined;

    if (capture.sourceUseId && capture.sourceUseAlias !== "awaited") {
      const factory = plan.sourceFactories.find((item) => item.use.id === capture.sourceUseId);
      const expectedKind =
        factory?.use.kind === "state" || factory?.use.kind === "derived"
          ? factory.use.kind
          : undefined;
      const sourceExpression = factory?.expression;
      const sourceCallee = sourceExpression?.kind === "call" ? sourceExpression.callee : undefined;
      const safeSourceCallee =
        sourceCallee?.kind === "identifier" ||
        (sourceCallee?.kind === "member" &&
          !sourceCallee.computed &&
          !sourceCallee.optional &&
          sourceCallee.property.kind === "identifier" &&
          sourceCallee.property.name === expectedKind);

      if (
        !expectedKind ||
        !factory ||
        factory.clientOperation !== expectedKind ||
        typeof factory.use.component !== "string" ||
        !safeSourceCallee
      )
        throw new TypeError("A Derived callback capture has no exact State or Derived factory");

      sourceUse = factory.use;
    }

    if (sourceUse) {
      const expectedProjection = capture.sourceProjection ?? "accessor";

      if (capture.mutable && expectedProjection === "native")
        throw new TypeError("A mutable native source projection has no shared receiver cell");

      statements.push({
        type: "IfStatement",
        test: not(hasSourceSlotValue),
        consequent: {
          type: "BlockStatement",
          body: [throwTypeError("A source-backed Derived callback binding has no Native slot")],
        },
        alternate: null,
        ...loc(span, options.source),
      });
    } else {
      statements.push({
        type: "IfStatement",
        test: or([hasSourceSlotValue, hasSourceProjectionValue]),
        consequent: {
          type: "BlockStatement",
          body: [throwTypeError("A Derived callback slot has no exact checked source use")],
        },
        alternate: null,
        ...loc(span, options.source),
      });
    }

    const valueBacked = capture.mutable
      ? call(
          optionsRuntime(options),
          "readResumeCell",
          [owner, record, captureId],
          span,
          options.source,
        )
      : call(
          optionsRuntime(options),
          "readResumeCapture",
          [owner, record, captureId],
          span,
          options.source,
        );

    if (sourceUse) {
      const expectedProjection = capture.sourceProjection ?? "accessor";

      statements.push({
        type: "IfStatement",
        test: or([
          not(hasSourceProjectionValue),
          {
            type: "BinaryExpression",
            operator: "!==",
            left: sourceProjectionValue,
            right: literal(expectedProjection, span, options.source),
            ...loc(span, options.source),
          },
        ]),
        consequent: {
          type: "BlockStatement",
          body: [throwTypeError("A Derived source projection has another checked meaning")],
        },
        alternate: null,
        ...loc(span, options.source),
      });
    }

    const sourceCell = sourceUse
      ? call(
          optionsRuntime(options),
          "readResumeSourceCell",
          [
            owner,
            record,
            captureId,
            sourceSlot,
            literal(sourceUse.id, span, options.source),
            literal(sourceUse.component!, span, options.source),
            literal(sourceUse.kind, span, options.source),
            literal(capture.sourceProjection ?? "accessor", span, options.source),
            literal(capture.mutable, span, options.source),
          ],
          span,
          options.source,
        )
      : undefined;
    const restored = sourceCell
      ? capture.mutable
        ? sourceCell
        : member(sourceCell, "value", span, options.source)
      : valueBacked;
    const aliasName = uniqueName("__derivedCapture_" + capture.name, names);

    statements.push(constant(aliasName, restored, options));

    if (capture.mutable) cells.set(capture.id, aliasName);
    else aliases.set(capture.id, aliasName);
  }

  for (const reconstruction of plan.reconstructions) {
    if (reconstruction.sourceUseId || reconstruction.binding.mutable)
      throw new TypeError("A Derived callback has an unrepresentable mutable function capture");

    aliases.set(
      reconstruction.binding.id,
      uniqueName("__derivedFunction_" + reconstruction.binding.name, names),
    );
  }

  const callbackOptions: IndexedGeneratedOptions = {
    ...options,
    bindingAliases: aliases,
    bindingCells: cells,
    resumeDeferredCallback: true,
    resumeRecordName: options.resumeRecordName,
  };

  for (const reconstruction of plan.reconstructions) {
    const aliasName = aliases.get(reconstruction.binding.id);

    if (!aliasName) throw new TypeError("A Derived callback function has no generated alias");
    let value: GeneratedNode;

    if (reconstruction.declaration) {
      const generated = generateFunction(
        reconstruction.declaration,
        callbackOptions,
        optionsRuntime(options),
        false,
        aliasName,
      );

      value = {
        ...generated,
        type: "FunctionExpression",
        id: identifier(aliasName, span, options.source),
        expression: false,
      };
    } else if (reconstruction.expression && !isCanonicalChild(reconstruction.expression)) {
      value = generateExpression(reconstruction.expression, callbackOptions);
    } else {
      throw new TypeError("A Derived callback function has no canonical body");
    }

    statements.push(constant(aliasName, value, callbackOptions));
  }

  const compute = generateExpression(plan.compute, callbackOptions);
  const argumentCount = member(row, "argumentCount", span, options.source);
  const oneArgument = {
    type: "BinaryExpression",
    operator: "===",
    left: argumentCount,
    right: literal(1, span, options.source),
    ...loc(span, options.source),
  } as GeneratedNode;
  const args = {
    type: "ConditionalExpression",
    test: oneArgument,
    consequent: array([compute], span, options.source),
    alternate: array([compute, resumeUndefinedValue(span, options.source)], span, options.source),
    ...loc(span, options.source),
  } as GeneratedNode;
  const client = identifier(clientName, span, options.source);
  const receiver = callee.kind === "member" ? client : resumeUndefinedValue(span, options.source);
  const construction = call(
    optionsRuntime(options),
    "invokeResumeSource",
    [member(client, "derived", span, options.source), receiver, args],
    span,
    options.source,
  );
  const descriptor = object(
    [
      property(
        "expectedSource",
        object(
          [
            property(
              "nativeSlot",
              member(row, "nativeSlot", span, options.source),
              span,
              options.source,
            ),
          ],
          span,
          options.source,
        ),
        span,
        options.source,
      ),
    ],
    span,
    options.source,
  );
  const checked = call(
    optionsRuntime(options),
    "recordResumeSource",
    [
      owner,
      resumeSourceUseObject(plan.use, span, options.source, options.resumeSourceUseNames),
      arrow([], construction, span, options.source),
      descriptor,
    ],
    span,
    options.source,
  );
  const sourceName = uniqueName("__preparedDerivedSource", names);

  statements.push(constant(sourceName, checked, options));
  statements.push({
    type: "IfStatement",
    test: not(
      call(
        repeatedUseIds,
        "has",
        [member(row, "useId", span, options.source)],
        span,
        options.source,
      ),
    ),
    consequent: {
      type: "BlockStatement",
      body: [
        {
          type: "ExpressionStatement",
          expression: call(
            sources,
            "set",
            [
              literal(plan.use.id, span, options.source),
              identifier(sourceName, span, options.source),
            ],
            span,
            options.source,
          ),
          ...loc(span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
    alternate: null,
    ...loc(span, options.source),
  });
  return statements;
}

function resumeSourceUseObject(
  use: RenderSourceUse,
  span: SourceSpan,
  source: SourcePositions,
  names?: ReadonlyMap<string, string>,
): GeneratedNode {
  const name = names?.get(use.id);

  if (name) return identifier(name, span, source);
  if (names) throw new TypeError("A checked source use has no generated object binding: " + use.id);
  return object(
    [
      property("id", literal(use.id, span, source), span, source),
      ...(use.component === undefined
        ? []
        : [property("component", literal(use.component, span, source), span, source)]),
      property("kind", literal(use.kind, span, source), span, source),
    ],
    span,
    source,
  );
}

function feedProjectionRecipeDescriptor(
  plan: FeedProjectionCapturePlan,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
  policy?: GeneratedNode,
  includeBridges = false,
): GeneratedNode {
  const properties: GeneratedNode[] = [
    property("baseUseId", literal(plan.baseUse.id, span, options.source), span, options.source),
    property(
      "baseComponentId",
      literal(plan.baseUse.component!, span, options.source),
      span,
      options.source,
    ),
    property("policyKind", literal("reduce", span, options.source), span, options.source),
    property(
      "policyFields",
      array([literal("initial", span, options.source)], span, options.source),
      span,
      options.source,
    ),
    property("stepField", literal("step", span, options.source), span, options.source),
    property(
      "captureBindingIds",
      array(
        plan.captures.map((capture) => literal(capture.id, span, options.source)),
        span,
        options.source,
      ),
      span,
      options.source,
    ),
  ];

  if (policy) properties.push(property("policy", policy, span, options.source));

  if (includeBridges) {
    const bindings = plan.captures.map((capture) => {
      const bridgeName = options.metadataBridgeNames?.get(capture.id);

      if (!bridgeName)
        throw new TypeError("A Feed projection callback binding has no shared lexical bridge");

      return object(
        [
          property("bindingId", literal(capture.id, span, options.source), span, options.source),
          property("bridge", identifier(bridgeName, span, options.source), span, options.source),
        ],
        span,
        options.source,
      );
    });

    properties.push(
      property(
        "captureBindings",
        arrow([], array(bindings, span, options.source), span, options.source),
        span,
        options.source,
      ),
    );
  }

  return object(properties, span, options.source);
}

function directBaseFeedFactoryMember(
  factory: RenderSourceFactory,
  options: IndexedGeneratedOptions,
):
  | {
      readonly rawImportedMarker: Extract<ClientBinding, { readonly kind: "import" }>;
      readonly memberName: string;
    }
  | undefined {
  if (factory.use.kind !== "feed" || !factory.use.component) return;

  const expression = factory.expression;

  if (expression.kind !== "call" || expression.optional) return;

  const callee = expression.callee;

  if (
    callee.kind !== "member" ||
    callee.computed ||
    callee.optional ||
    callee.property.kind !== "identifier" ||
    callee.property.name === "project" ||
    callee.object.kind !== "identifier"
  )
    return;

  const bindingId = callee.object.referenceId;

  if (!bindingId || options.bindingCells?.has(bindingId) || options.bindingAliases?.has(bindingId))
    return;

  const rawImportedMarker = options.clientBindings.get(bindingId);

  if (rawImportedMarker?.kind !== "import" || rawImportedMarker.mode !== "direct") return;

  return { rawImportedMarker, memberName: callee.property.name };
}

function directImportedChannelFactoryMember(
  factory: RenderSourceFactory,
  options: IndexedGeneratedOptions,
):
  | {
      readonly rawImportedMarker: Extract<ClientBinding, { readonly kind: "import" }>;
      readonly memberName: string;
    }
  | undefined {
  if (factory.use.kind !== "channel" || !factory.use.component) return;

  const expression = factory.expression;

  if (
    expression.kind !== "call" ||
    expression.optional ||
    expression.arguments.length !== 1 ||
    expression.arguments[0]?.kind === "spread"
  )
    return;

  const callee = expression.callee;

  if (
    callee.kind !== "member" ||
    callee.computed ||
    callee.optional ||
    callee.property.kind !== "identifier" ||
    callee.object.kind !== "identifier"
  )
    return;

  const bindingId = callee.object.referenceId;

  if (!bindingId || options.bindingCells?.has(bindingId) || options.bindingAliases?.has(bindingId))
    return;

  const rawImportedMarker = options.clientBindings.get(bindingId);

  if (rawImportedMarker?.kind !== "import" || rawImportedMarker.mode !== "direct") return;

  return { rawImportedMarker, memberName: callee.property.name };
}

function metadataCallFactoryBody(
  plan: MetadataSourceCapturePlan,
  site: Extract<CanonicalExpression, { kind: "call" }>,
  row: GeneratedNode,
  owner: GeneratedNode,
  record: GeneratedNode,
  sources: GeneratedNode,
  metadataSources: GeneratedNode,
  options: IndexedGeneratedOptions,
  names: Set<string>,
): GeneratedNode[] {
  const span = site.span;
  const inputRow = member(row, "input", span, options.source);
  const inputName = uniqueName("__metadataInput", names);
  const input = identifier(inputName, span, options.source);
  const statements: GeneratedNode[] = [
    {
      type: "VariableDeclaration",
      kind: "let",
      declarations: [{ type: "VariableDeclarator", id: input, init: null }],
      ...loc(span, options.source),
    },
  ];
  const bridgeAliases = new Map(options.bindingAliases ?? []);
  const bridgeCells = new Map(options.bindingCells ?? []);
  const metadataAwaitedReaders = new Map(options.metadataAwaitedReaders ?? []);
  const bindingEntryName = uniqueName("__metadataBinding", names);
  const bindingValueName = uniqueName("__metadataBindingValue", names);
  const bindingRows = member(row, "bindings", span, options.source);
  const bindingValue = identifier(bindingValueName, span, options.source);
  const hasOwnSourceSlot = (value: GeneratedNode): GeneratedNode =>
    invoke(
      member(
        member(
          member(identifier("Object", span, options.source), "prototype", span, options.source),
          "hasOwnProperty",
          span,
          options.source,
        ),
        "call",
        span,
        options.source,
      ),
      [value, literal("sourceSlot", span, options.source)],
      span,
      options.source,
    );
  const hasOwnSourceProjection = (value: GeneratedNode): GeneratedNode =>
    invoke(
      member(
        member(
          member(identifier("Object", span, options.source), "prototype", span, options.source),
          "hasOwnProperty",
          span,
          options.source,
        ),
        "call",
        span,
        options.source,
      ),
      [value, literal("sourceProjection", span, options.source)],
      span,
      options.source,
    );

  const typeIs = (value: GeneratedNode, type: string): GeneratedNode => ({
    type: "BinaryExpression",
    operator: "===",
    left: { type: "UnaryExpression", operator: "typeof", prefix: true, argument: value },
    right: literal(type, span, options.source),
    ...loc(span, options.source),
  });
  const not = (value: GeneratedNode): GeneratedNode => ({
    type: "UnaryExpression",
    operator: "!",
    prefix: true,
    argument: value,
    ...loc(span, options.source),
  });
  const or = (values: readonly GeneratedNode[]): GeneratedNode =>
    values.slice(1).reduce<GeneratedNode>(
      (left, right) => ({
        type: "LogicalExpression",
        operator: "||",
        left,
        right,
        ...loc(span, options.source),
      }),
      values[0]!,
    );
  const throwTypeError = (message: string): GeneratedNode => ({
    type: "ThrowStatement",
    argument: {
      type: "NewExpression",
      callee: identifier("TypeError", span, options.source),
      arguments: [literal(message, span, options.source)],
      ...loc(span, options.source),
    },
    ...loc(span, options.source),
  });
  const bindingValid = arrow(
    [bindingValue],
    not(
      or([
        not(typeIs(bindingValue, "object")),
        {
          type: "BinaryExpression",
          operator: "===",
          left: bindingValue,
          right: literal(null, span, options.source),
          ...loc(span, options.source),
        },
        not(typeIs(member(bindingValue, "bindingId", span, options.source), "string")),
        {
          type: "BinaryExpression",
          operator: "===",
          left: member(
            member(bindingValue, "bindingId", span, options.source),
            "length",
            span,
            options.source,
          ),
          right: literal(0, span, options.source),
          ...loc(span, options.source),
        },
        not(typeIs(member(bindingValue, "captureId", span, options.source), "string")),
        {
          type: "BinaryExpression",
          operator: "===",
          left: member(
            member(bindingValue, "captureId", span, options.source),
            "length",
            span,
            options.source,
          ),
          right: literal(0, span, options.source),
          ...loc(span, options.source),
        },
        {
          type: "LogicalExpression",
          operator: "&&",
          left: hasOwnSourceSlot(bindingValue),
          right: or([
            not(typeIs(member(bindingValue, "sourceSlot", span, options.source), "string")),
            {
              type: "BinaryExpression",
              operator: "===",
              left: member(
                member(bindingValue, "sourceSlot", span, options.source),
                "length",
                span,
                options.source,
              ),
              right: literal(0, span, options.source),
              ...loc(span, options.source),
            },
          ]),
          ...loc(span, options.source),
        },
      ]),
    ),
    span,
    options.source,
  );

  statements.push({
    type: "IfStatement",
    test: {
      type: "BinaryExpression",
      operator: "!==",
      left: member(bindingRows, "length", span, options.source),
      right: literal(plan.captures.length, span, options.source),
      ...loc(span, options.source),
    },
    consequent: {
      type: "BlockStatement",
      body: [
        {
          type: "ThrowStatement",
          argument: {
            type: "NewExpression",
            callee: identifier("TypeError", span, options.source),
            arguments: [
              literal(
                "A metadata call has an unexpected lexical binding set",
                span,
                options.source,
              ),
            ],
            ...loc(span, options.source),
          },
          ...loc(span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
    alternate: null,
    ...loc(span, options.source),
  });
  statements.push({
    type: "IfStatement",
    test: not(call(bindingRows, "every", [bindingValid], span, options.source)),
    consequent: {
      type: "BlockStatement",
      body: [
        {
          type: "ThrowStatement",
          argument: {
            type: "NewExpression",
            callee: identifier("TypeError", span, options.source),
            arguments: [
              literal(
                "A metadata call has an invalid lexical binding capture",
                span,
                options.source,
              ),
            ],
            ...loc(span, options.source),
          },
          ...loc(span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
    alternate: null,
    ...loc(span, options.source),
  });

  const bindingEntries = new Map<string, GeneratedNode>();

  for (const capture of plan.captures) {
    const entryName = uniqueName("__metadataBindingEntry_" + capture.name, names);
    const entry = identifier(entryName, span, options.source);
    const predicate = arrow(
      [identifier(bindingEntryName, span, options.source)],
      {
        type: "BinaryExpression",
        operator: "===",
        left: member(
          identifier(bindingEntryName, span, options.source),
          "bindingId",
          span,
          options.source,
        ),
        right: literal(capture.id, span, options.source),
        ...loc(span, options.source),
      },
      span,
      options.source,
    );

    statements.push({
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: entry,
          init: {
            type: "CallExpression",
            callee: member(
              member(row, "bindings", span, options.source),
              "find",
              span,
              options.source,
            ),
            arguments: [predicate],
            optional: false,
            ...loc(span, options.source),
          },
        },
      ],
      ...loc(span, options.source),
    });
    statements.push({
      type: "IfStatement",
      test: {
        type: "UnaryExpression",
        operator: "!",
        prefix: true,
        argument: entry,
        ...loc(span, options.source),
      },
      consequent: {
        type: "BlockStatement",
        body: [
          {
            type: "ThrowStatement",
            argument: {
              type: "NewExpression",
              callee: identifier("TypeError", span, options.source),
              arguments: [
                literal(
                  "A performed metadata call is missing a lexical binding capture",
                  span,
                  options.source,
                ),
              ],
              ...loc(span, options.source),
            },
            ...loc(span, options.source),
          },
        ],
        ...loc(span, options.source),
      },
      alternate: null,
      ...loc(span, options.source),
    });
    bindingEntries.set(capture.id, entry);
  }

  for (const capture of plan.captures) {
    const entry = bindingEntries.get(capture.id);

    if (!entry) throw new TypeError("A metadata binding capture was not validated");
    const aliasName = uniqueName("__metadataCapture_" + capture.name, names);
    const awaited = capture.sourceUseAlias === "awaited" && !capture.mutable;
    let captureId = member(entry, "captureId", span, options.source);

    if (awaited) {
      const idName = uniqueName("__metadataAwaitedId", names);

      statements.push(constant(idName, captureId, options));
      captureId = identifier(idName, span, options.source);
      metadataAwaitedReaders.set(capture.id, aliasName);
    }

    const sourceSlot = member(entry, "sourceSlot", span, options.source);
    const sourceProjection = member(entry, "sourceProjection", span, options.source);
    const hasSourceSlot = hasOwnSourceSlot(entry);
    const hasSourceProjection = hasOwnSourceProjection(entry);
    let feedSourceUse: RenderSourceUse | undefined;
    let feedSourceOwnerId: GeneratedNode | undefined;
    let feedCandidateKind: GeneratedNode | undefined;
    let channelSourceUse: RenderSourceUse | undefined;
    let channelCandidateKind: GeneratedNode | undefined;

    if (capture.sourceUseAlias === "base-feed" || capture.sourceUseAlias === "projected-feed") {
      const factory = plan.sourceFactories.find((item) => item.use.id === capture.sourceUseId);
      const projection = factory
        ? options.renderComponent?.feedProjectionCapturePlans.get(factory.expression)
        : undefined;
      const baseFactory = projection
        ? plan.sourceFactories.find((item) => item.use.id === projection.baseUse.id)
        : undefined;
      const supportedFactory =
        capture.sourceUseAlias === "base-feed"
          ? factory !== undefined && directBaseFeedFactoryMember(factory, options) !== undefined
          : projection !== undefined &&
            baseFactory !== undefined &&
            projection.use.id === capture.sourceUseId &&
            projection.baseUse.component === factory?.use.component &&
            directBaseFeedFactoryMember(baseFactory, options) !== undefined;

      if (
        capture.mutable ||
        !capture.sourceUseId ||
        !capture.sourceComponentId ||
        !factory ||
        factory.use.kind !== "feed" ||
        factory.use.component !== capture.sourceComponentId ||
        !supportedFactory
      )
        throw new TypeError("A metadata Feed capture has no exact checked base/projection factory");

      const checkedFeedSourceUse = factory.use;
      const checkedFeedSourceComponentId = capture.sourceComponentId;

      feedSourceUse = checkedFeedSourceUse;
      feedSourceOwnerId = member(entry, "sourceOwnerId", span, options.source);
      const candidateKindName = uniqueName("__metadataFeedCandidateKind", names);

      feedCandidateKind = identifier(candidateKindName, span, options.source);
      statements.push(
        constant(
          candidateKindName,
          call(optionsRuntime(options), "resumeSourceCandidateKind", [owner], span, options.source),
          options,
        ),
      );
      statements.push({
        type: "IfStatement",
        test: {
          type: "LogicalExpression",
          operator: "&&",
          left: {
            type: "BinaryExpression",
            operator: "!==",
            left: feedCandidateKind,
            right: literal("ordinary", span, options.source),
            ...loc(span, options.source),
          },
          right: {
            type: "BinaryExpression",
            operator: "!==",
            left: feedCandidateKind,
            right: literal("route", span, options.source),
            ...loc(span, options.source),
          },
          ...loc(span, options.source),
        },
        consequent: {
          type: "BlockStatement",
          body: [throwTypeError("A Feed capture has no active ordinary or route candidate")],
          ...loc(span, options.source),
        },
        alternate: null,
        ...loc(span, options.source),
      });
      statements.push({
        type: "IfStatement",
        test: {
          type: "BinaryExpression",
          operator: "===",
          left: feedCandidateKind,
          right: literal("ordinary", span, options.source),
          ...loc(span, options.source),
        },
        consequent: {
          type: "BlockStatement",
          body: [
            {
              type: "IfStatement",
              test: or([
                not(typeIs(member(entry, "sourceUseAlias", span, options.source), "string")),
                {
                  type: "BinaryExpression",
                  operator: "!==",
                  left: member(entry, "sourceUseAlias", span, options.source),
                  right: literal(capture.sourceUseAlias, span, options.source),
                  ...loc(span, options.source),
                },
                not(typeIs(member(entry, "sourceUseId", span, options.source), "string")),
                {
                  type: "BinaryExpression",
                  operator: "!==",
                  left: member(entry, "sourceUseId", span, options.source),
                  right: literal(checkedFeedSourceUse.id, span, options.source),
                  ...loc(span, options.source),
                },
                not(typeIs(member(entry, "sourceComponentId", span, options.source), "string")),
                {
                  type: "BinaryExpression",
                  operator: "!==",
                  left: member(entry, "sourceComponentId", span, options.source),
                  right: literal(checkedFeedSourceComponentId, span, options.source),
                  ...loc(span, options.source),
                },
                not(typeIs(feedSourceOwnerId, "string")),
                {
                  type: "BinaryExpression",
                  operator: "===",
                  left: member(feedSourceOwnerId, "length", span, options.source),
                  right: literal(0, span, options.source),
                  ...loc(span, options.source),
                },
                {
                  type: "BinaryExpression",
                  operator: "!==",
                  left: feedSourceOwnerId,
                  right: member(record, "owner", span, options.source),
                  ...loc(span, options.source),
                },
                {
                  type: "BinaryExpression",
                  operator: "!==",
                  left: member(entry, "sourceConsumerOwnerId", span, options.source),
                  right: member(record, "owner", span, options.source),
                  ...loc(span, options.source),
                },
                hasSourceSlot,
                hasSourceProjection,
              ]),
              consequent: {
                type: "BlockStatement",
                body: [
                  {
                    type: "ThrowStatement",
                    argument: {
                      type: "NewExpression",
                      callee: identifier("TypeError", span, options.source),
                      arguments: [
                        literal(
                          "A metadata Feed capture lost its exact same-owner source",
                          span,
                          options.source,
                        ),
                      ],
                      ...loc(span, options.source),
                    },
                    ...loc(span, options.source),
                  },
                ],
                ...loc(span, options.source),
              },
              alternate: null,
              ...loc(span, options.source),
            },
          ],
          ...loc(span, options.source),
        },
        alternate: null,
        ...loc(span, options.source),
      });
    }

    if (capture.sourceUseAlias === "channel") {
      const factory = plan.sourceFactories.find((item) => item.use.id === capture.sourceUseId);

      if (
        capture.mutable ||
        !capture.sourceUseId ||
        !capture.sourceComponentId ||
        !factory ||
        factory.use.kind !== "channel" ||
        factory.use.component !== capture.sourceComponentId ||
        directImportedChannelFactoryMember(factory, options) === undefined
      )
        throw new TypeError("A metadata Channel capture has no exact checked imported factory");

      channelSourceUse = factory.use;
      const channelCandidateKindName = uniqueName("__metadataChannelCandidateKind", names);

      channelCandidateKind = identifier(channelCandidateKindName, span, options.source);
      statements.push(
        constant(
          channelCandidateKindName,
          call(optionsRuntime(options), "resumeSourceCandidateKind", [owner], span, options.source),
          options,
        ),
      );
      statements.push({
        type: "IfStatement",
        test: or([
          not(
            or([
              typeIs(channelCandidateKind, "undefined"),
              {
                type: "BinaryExpression",
                operator: "===",
                left: channelCandidateKind,
                right: literal("ordinary", span, options.source),
                ...loc(span, options.source),
              },
              {
                type: "BinaryExpression",
                operator: "===",
                left: channelCandidateKind,
                right: literal("route", span, options.source),
                ...loc(span, options.source),
              },
            ]),
          ),
          hasSourceSlot,
          hasSourceProjection,
          not(typeIs(member(entry, "sourceUseAlias", span, options.source), "string")),
          {
            type: "BinaryExpression",
            operator: "!==",
            left: member(entry, "sourceUseAlias", span, options.source),
            right: literal("channel", span, options.source),
            ...loc(span, options.source),
          },
          not(typeIs(member(entry, "sourceUseId", span, options.source), "string")),
          {
            type: "BinaryExpression",
            operator: "!==",
            left: member(entry, "sourceUseId", span, options.source),
            right: literal(channelSourceUse.id, span, options.source),
            ...loc(span, options.source),
          },
          not(typeIs(member(entry, "sourceComponentId", span, options.source), "string")),
          {
            type: "BinaryExpression",
            operator: "!==",
            left: member(entry, "sourceComponentId", span, options.source),
            right: literal(channelSourceUse.component!, span, options.source),
            ...loc(span, options.source),
          },
          not(typeIs(member(entry, "sourceOwnerId", span, options.source), "string")),
          {
            type: "BinaryExpression",
            operator: "!==",
            left: member(entry, "sourceOwnerId", span, options.source),
            right: member(record, "owner", span, options.source),
            ...loc(span, options.source),
          },
          {
            type: "BinaryExpression",
            operator: "!==",
            left: member(entry, "sourceConsumerOwnerId", span, options.source),
            right: member(record, "owner", span, options.source),
            ...loc(span, options.source),
          },
        ]),
        consequent: {
          type: "BlockStatement",
          body: [throwTypeError("A metadata Channel capture lost its exact same-owner use")],
          ...loc(span, options.source),
        },
        alternate: null,
        ...loc(span, options.source),
      });
    }

    let reactiveSourceUse: RenderSourceUse | undefined;

    if (
      capture.sourceUseId &&
      capture.sourceUseAlias !== "awaited" &&
      capture.sourceUseAlias !== "base-feed" &&
      capture.sourceUseAlias !== "projected-feed" &&
      capture.sourceUseAlias !== "channel"
    ) {
      const factory = plan.sourceFactories.find((item) => item.use.id === capture.sourceUseId);
      const expectedKind =
        factory?.use.kind === "state" || factory?.use.kind === "derived"
          ? factory.use.kind
          : undefined;
      const expression = factory?.expression;
      const callee = expression?.kind === "call" ? expression.callee : undefined;
      const expectedOperation = expectedKind;
      const safeCallee =
        callee?.kind === "identifier" ||
        (callee?.kind === "member" &&
          !callee.computed &&
          !callee.optional &&
          callee.property.kind === "identifier" &&
          callee.property.name === expectedOperation);

      if (
        !expectedKind ||
        !factory ||
        factory.clientOperation !== expectedOperation ||
        factory.use.kind !== expectedKind ||
        typeof factory.use.component !== "string" ||
        !safeCallee
      )
        throw new TypeError("A metadata source binding has no exact resolved Client factory");

      reactiveSourceUse = factory.use;
    }

    const expectedSourceArguments: GeneratedNode[] = reactiveSourceUse
      ? [
          literal(reactiveSourceUse.id, span, options.source),
          literal(reactiveSourceUse.component!, span, options.source),
          literal(reactiveSourceUse.kind, span, options.source),
        ]
      : [];

    if (reactiveSourceUse) {
      const expectedProjection = capture.sourceProjection ?? "accessor";

      statements.push({
        type: "IfStatement",
        test: or([
          not(hasOwnSourceProjection(entry)),
          {
            type: "BinaryExpression",
            operator: "!==",
            left: sourceProjection,
            right: literal(expectedProjection, span, options.source),
            ...loc(span, options.source),
          },
        ]),
        consequent: {
          type: "BlockStatement",
          body: [
            {
              type: "ThrowStatement",
              argument: {
                type: "NewExpression",
                callee: identifier("TypeError", span, options.source),
                arguments: [
                  literal(
                    "A metadata source projection has another checked meaning",
                    span,
                    options.source,
                  ),
                ],
                ...loc(span, options.source),
              },
              ...loc(span, options.source),
            },
          ],
          ...loc(span, options.source),
        },
        alternate: null,
        ...loc(span, options.source),
      });
    } else if (hasSourceProjection) {
      statements.push({
        type: "IfStatement",
        test: hasSourceProjection,
        consequent: {
          type: "BlockStatement",
          body: [
            {
              type: "ThrowStatement",
              argument: {
                type: "NewExpression",
                callee: identifier("TypeError", span, options.source),
                arguments: [
                  literal(
                    "A metadata projection has no exact checked source",
                    span,
                    options.source,
                  ),
                ],
                ...loc(span, options.source),
              },
              ...loc(span, options.source),
            },
          ],
          ...loc(span, options.source),
        },
        alternate: null,
        ...loc(span, options.source),
      });
    }

    if (
      capture.sourceUseId &&
      capture.sourceUseAlias !== "awaited" &&
      capture.sourceUseAlias !== "base-feed" &&
      capture.sourceUseAlias !== "projected-feed" &&
      capture.sourceUseAlias !== "channel"
    )
      statements.push({
        type: "IfStatement",
        test: not(hasOwnSourceSlot(entry)),
        consequent: {
          type: "BlockStatement",
          body: [
            {
              type: "ThrowStatement",
              argument: {
                type: "NewExpression",
                callee: identifier("TypeError", span, options.source),
                arguments: [
                  literal(
                    "A source-backed metadata binding has no Native slot",
                    span,
                    options.source,
                  ),
                ],
                ...loc(span, options.source),
              },
              ...loc(span, options.source),
            },
          ],
          ...loc(span, options.source),
        },
        alternate: null,
        ...loc(span, options.source),
      });

    if (!reactiveSourceUse)
      statements.push({
        type: "IfStatement",
        test: hasSourceSlot,
        consequent: {
          type: "BlockStatement",
          body: [
            {
              type: "ThrowStatement",
              argument: {
                type: "NewExpression",
                callee: identifier("TypeError", span, options.source),
                arguments: [
                  literal(
                    "A metadata source slot has no exact checked reactive use",
                    span,
                    options.source,
                  ),
                ],
                ...loc(span, options.source),
              },
              ...loc(span, options.source),
            },
          ],
          ...loc(span, options.source),
        },
        alternate: null,
        ...loc(span, options.source),
      });

    const valueBacked = capture.mutable
      ? call(
          optionsRuntime(options),
          "readResumeCell",
          [owner, record, captureId],
          span,
          options.source,
        )
      : call(
          optionsRuntime(options),
          "readResumeCapture",
          [owner, record, captureId],
          span,
          options.source,
        );
    const feedSource =
      feedSourceUse && feedCandidateKind
        ? {
            type: "ConditionalExpression",
            test: {
              type: "BinaryExpression",
              operator: "===",
              left: feedCandidateKind,
              right: literal("ordinary", span, options.source),
              ...loc(span, options.source),
            },
            consequent: call(
              optionsRuntime(options),
              "readResumeFeedCapture",
              [
                owner,
                record,
                literal(capture.id, span, options.source),
                captureId,
                feedSourceOwnerId!,
                literal(feedSourceUse.id, span, options.source),
                literal(feedSourceUse.component!, span, options.source),
                member(row, "occurrence", span, options.source),
                member(row, "rank", span, options.source),
              ],
              span,
              options.source,
            ),
            alternate: valueBacked,
            ...loc(span, options.source),
          }
        : undefined;
    const channelSource =
      channelSourceUse && channelCandidateKind
        ? call(
            optionsRuntime(options),
            "readResumeChannelCapture",
            [
              owner,
              record,
              captureId,
              literal(channelSourceUse.id, span, options.source),
              literal(channelSourceUse.component!, span, options.source),
            ],
            span,
            options.source,
          )
        : undefined;
    const sourceCell = reactiveSourceUse
      ? call(
          optionsRuntime(options),
          "readResumeSourceCell",
          [
            owner,
            record,
            captureId,
            sourceSlot,
            ...expectedSourceArguments,
            literal(capture.sourceProjection ?? "accessor", span, options.source),
            literal(capture.mutable, span, options.source),
          ],
          span,
          options.source,
        )
      : undefined;
    const sourceBacked = sourceCell
      ? capture.mutable
        ? sourceCell
        : member(sourceCell, "value", span, options.source)
      : valueBacked;
    const restored: GeneratedNode = channelSource
      ? channelSource
      : feedSource
        ? feedSource
        : reactiveSourceUse
          ? {
              type: "ConditionalExpression",
              test: hasSourceSlot,
              consequent: sourceBacked,
              alternate: valueBacked,
              ...loc(span, options.source),
            }
          : valueBacked;

    statements.push({
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: identifier(aliasName, span, options.source),
          init: awaited ? arrow([], restored, span, options.source) : restored,
        },
      ],
      ...loc(span, options.source),
    });

    if (capture.mutable) bridgeCells.set(capture.id, aliasName);
    else bridgeAliases.set(capture.id, aliasName);
  }

  for (const reconstruction of plan.reconstructions) {
    const binding = reconstruction.binding;
    const aliasName = uniqueName("__metadataFunction_" + binding.name, names);

    bridgeAliases.set(binding.id, aliasName);
  }

  for (const reconstruction of plan.reconstructions) {
    if (reconstruction.sourceUseId)
      throw new TypeError(
        "A metadata reader has a source-backed function factory without a call-time slot",
      );

    const binding = reconstruction.binding;
    const aliasName = bridgeAliases.get(binding.id);

    if (!aliasName) throw new TypeError("A metadata reader reconstruction has no generated alias");

    const readerOptions: IndexedGeneratedOptions = {
      ...options,
      bindingAliases: bridgeAliases,
      bindingCells: bridgeCells,
      metadataAwaitedReaders,
      resumeDeferredCallback: true,
      resumeRecordName: options.resumeRecordName,
    };
    let value: GeneratedNode;

    if (reconstruction.declaration) {
      const generated = generateFunction(
        reconstruction.declaration,
        readerOptions,
        optionsRuntime(options),
        false,
        aliasName,
      );

      value = {
        ...generated,
        type: "FunctionExpression",
        id: identifier(aliasName, span, options.source),
        expression: false,
      };
    } else if (reconstruction.expression && !isCanonicalChild(reconstruction.expression)) {
      value = generateExpression(reconstruction.expression, readerOptions);
    } else {
      throw new TypeError("A metadata reader reconstruction has no callable expression");
    }

    statements.push(constant(aliasName, value, readerOptions));
  }

  const readerOptions: IndexedGeneratedOptions = {
    ...options,
    bindingAliases: bridgeAliases,
    bindingCells: bridgeCells,
    metadataAwaitedReaders,
    resumeDeferredCallback: true,
  };
  const fixedInput = call(
    optionsRuntime(options),
    "readResumeCapture",
    [owner, record, member(inputRow, "captureId", span, options.source)],
    span,
    options.source,
  );

  if (!plan.readerExpression) {
    const throwReader = {
      type: "BlockStatement",
      body: [
        {
          type: "ThrowStatement",
          argument: {
            type: "NewExpression",
            callee: identifier("TypeError", span, options.source),
            arguments: [
              literal(
                "A performed metadata reader has no body-free receiver reconstruction",
                span,
                options.source,
              ),
            ],
            ...loc(span, options.source),
          },
          ...loc(span, options.source),
        },
      ],
      ...loc(span, options.source),
    };

    statements.push({
      type: "IfStatement",
      test: {
        type: "BinaryExpression",
        operator: "===",
        left: member(inputRow, "kind", span, options.source),
        right: literal("reader", span, options.source),
        ...loc(span, options.source),
      },
      consequent: throwReader,
      alternate: null,
      ...loc(span, options.source),
    });
  }

  const readerInput = plan.readerExpression
    ? generateExpression(plan.readerExpression, readerOptions)
    : identifier("undefined", span, options.source);

  statements.push({
    type: "ExpressionStatement",
    expression: {
      type: "AssignmentExpression",
      operator: "=",
      left: input,
      right: {
        type: "ConditionalExpression",
        test: {
          type: "BinaryExpression",
          operator: "===",
          left: member(inputRow, "kind", span, options.source),
          right: literal("fixed", span, options.source),
          ...loc(span, options.source),
        },
        consequent: fixedInput,
        alternate: readerInput,
        ...loc(span, options.source),
      },
      ...loc(span, options.source),
    },
    ...loc(span, options.source),
  });

  const useObject = resumeSourceUseObject(
    plan.use,
    span,
    options.source,
    options.resumeSourceUseNames,
  );
  const checked = call(
    optionsRuntime(options),
    "recordResumeSource",
    [
      owner,
      useObject,
      arrow([], createMetadataSourceCall(site, plan.use, input, options), span, options.source),
      metadataResumeCaptureDescriptor(site, plan.use, options, {
        rank: member(row, "rank", span, options.source),
        nativeSlot: member(row, "nativeSlot", span, options.source),
      }),
    ],
    span,
    options.source,
  );
  const slot = member(row, "nativeSlot", span, options.source);

  statements.push({
    type: "ExpressionStatement",
    expression: call(metadataSources, "set", [slot, checked], span, options.source),
    ...loc(span, options.source),
  });

  return statements;
}

function captureFallthrough(options: IndexedGeneratedOptions): GeneratedNode[] {
  const continuation = options.renderComponent?.continuations.find(
    (item) => item.kind === "render" && item.source === options.renderComponent?.source,
  );

  if (
    options.renderTarget !== "server" ||
    options.resumeContinuation ||
    !continuation ||
    continuation.value !== null
  )
    return [];

  return [
    returnStatement(
      captureRender(literal(null, continuation.span, options.source), continuation, options),
      continuation.span,
      options.source,
    ),
  ];
}

function nativeFactoryFor(
  child: CanonicalChild,
  options: IndexedGeneratedOptions,
  identity: string,
  captures: readonly CanonicalCapture[] = [],
): string {
  const safeIdentity = identity.replace(/[^a-zA-Z0-9_$]/g, "_");
  const baseName = `__hesperia_native_${safeIdentity}`;
  let factoryName = baseName;
  let suffix = 0;

  while (options.nativeFactories?.has(factoryName)) factoryName = `${baseName}_${++suffix}`;

  options.nativeFactories?.set(factoryName, identifier(factoryName, child.span, options.source));

  const names = collectNames(child);
  const factoryOwnerName = uniqueName("itemOwner", names);
  const captureScopeName = uniqueName("scope", names);
  const captureScope: ReadonlySet<string> = new Set(captures.map((capture) => capture.bindingId));
  const factoryOwner = identifier(factoryOwnerName, child.span, options.source);
  const scope = identifier(captureScopeName, child.span, options.source);
  const factory = arrow(
    [factoryOwner, scope],
    generateChild(
      child,
      { ...options, captureScope, captureScopeName, nativeFactoryCaptures: captures },
      factoryOwner,
    ),
    child.span,
    options.source,
  );
  const terminalFactory = options.runtimeModule === "hesperia:creator-terminal-runtime:v1";
  const activeTypeContext =
    activeNativeFactoryTypeContext?.filename === options.filename
      ? activeNativeFactoryTypeContext.captures
      : undefined;
  const factoryTypes =
    activeTypeContext ??
    (terminalFactory && captures.length === 0
      ? new Map<string, NativeFactoryCaptureTyping>()
      : undefined);

  if (terminalFactory && captures.length > 0 && !factoryTypes)
    throw new TypeError("Terminal native factory captures require an active checked type context");

  const declaration: GeneratedNode = {
    type: "VariableDeclaration",
    kind: "const",
    declarations: [
      {
        type: "VariableDeclarator",
        id: identifier(factoryName, child.span, options.source),
        init: factory,
        ...loc(child.span, options.source),
      },
    ],
    ...loc(child.span, options.source),
  };

  if (factoryTypes) {
    const properties: string[] = [];
    const templates = new Set<string>();

    for (const capture of captures) {
      const typing = factoryTypes.get(capture.bindingId);

      if (!typing)
        throw new TypeError(`Native factory capture has no checked type: ${capture.bindingId}`);

      properties.push(`${JSON.stringify(capture.name)}: ${typing.jsDocType}`);

      for (const template of typing.templates) templates.add(template);
    }

    const scopeType = properties.length ? `{ ${properties.join("; ")} }` : "{}";
    const ownerType =
      'import("hesperia/runtime").Owner<import("hesperia/runtime").RuntimeServices>';
    const nativeScopeType = `import("hesperia/runtime").NativeScope<${scopeType}>`;
    const tags = [
      ...[...templates].map((template) => `@template ${template}`),
      `@param {${ownerType}} ${factoryOwnerName}`,
      `@param {${nativeScopeType}} ${captureScopeName}`,
    ];
    const value = ["*", ...tags.map((tag) => ` * ${safeJSDocCommentText(tag)}`), " "].join("\n");

    nativeFactoryTypeComments.set(declaration, [{ type: "Block", value }]);
  }

  options.nativeFactories?.set(factoryName, factory);
  options.nativeFactoryDeclarations?.push(declaration);

  return factoryName;
}

function structuralSiteCaptures(
  child: Extract<CanonicalChild, { kind: "conditional" | "list" }>,
): readonly CanonicalCapture[] {
  if (child.kind === "conditional") return child.captures;
  const ownBindings = new Set(patternBindingIds(child.parameter));

  return child.captures.filter((capture) => !ownBindings.has(capture.bindingId));
}

function structuralSiteManifestKey(continuationId: string, occurrence: string): string {
  return JSON.stringify([continuationId, occurrence]);
}

function collectStructuralSiteManifest(
  component: AnalyzedRenderComponent,
): GeneratedStructuralSiteManifestEntry[] {
  const entries: GeneratedStructuralSiteManifestEntry[] = [];
  const visited = new Set<string>();

  const visit = (child: CanonicalChild, continuationId: string): void => {
    if (child.kind === "conditional" || child.kind === "list") {
      const key = structuralSiteManifestKey(continuationId, child.occurrence);

      if (!visited.has(key)) {
        visited.add(key);
        const factorySlots: CanonicalStructuralFactorySlotLayout[] = [];

        if (child.kind === "list") {
          factorySlots.push({ slot: "body", captures: child.captures });
        } else {
          for (const slot of ["consequent", "alternate"] as const) {
            const branch = child[slot];

            if (branch && branch.kind !== "component")
              factorySlots.push({ slot, captures: child.captures });
          }
        }

        entries.push({
          continuationId,
          occurrence: child.occurrence,
          kind: child.kind,
          captures: structuralSiteCaptures(child),
          factorySlots,
          sourceChild: child,
        });
      }

      if (child.kind === "list") visit(child.body, continuationId);
      else {
        if (child.consequent) visit(child.consequent, continuationId);
        if (child.alternate) visit(child.alternate, continuationId);
      }

      return;
    }

    if (child.kind === "element" || child.kind === "fragment") {
      for (const item of child.children) visit(item, continuationId);
      return;
    }

    if (child.kind === "component" || child.kind === "await-child") {
      for (const prop of child.props) {
        if (prop.kind === "children") for (const item of prop.children) visit(item, continuationId);
        else if (prop.kind === "fallback" || prop.kind === "rendered")
          visit(prop.child, continuationId);
      }

      return;
    }

    if (child.kind === "raw-html" && child.host) visit(child.host, continuationId);
  };

  for (const continuation of component.continuations) {
    if (continuation.kind !== "render" || !continuation.value) continue;
    if (isCanonicalChild(continuation.value)) visit(continuation.value, continuation.id);

    for (const reconstruction of continuation.reconstructions)
      if (reconstruction.expression && isCanonicalChild(reconstruction.expression))
        visit(reconstruction.expression, continuation.id);
  }

  return entries;
}

function structuralCaptureManifestArray(
  captures: CanonicalStructuralSite["captures"],
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  return array(
    captures.map((capture) =>
      object(
        [
          property(
            "bindingId",
            literal(capture.bindingId, span, options.source),
            span,
            options.source,
          ),
          property("name", literal(capture.name, span, options.source), span, options.source),
        ],
        span,
        options.source,
      ),
    ),
    span,
    options.source,
  );
}

function structuralSiteManifestArray(
  entries: readonly GeneratedStructuralSiteManifestEntry[],
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  return array(
    entries.map((entry) =>
      object(
        [
          property(
            "continuationId",
            literal(entry.continuationId, span, options.source),
            span,
            options.source,
          ),
          property(
            "occurrence",
            literal(entry.occurrence, span, options.source),
            span,
            options.source,
          ),
          property("kind", literal(entry.kind, span, options.source), span, options.source),
          property(
            "captures",
            structuralCaptureManifestArray(entry.captures, span, options),
            span,
            options.source,
          ),
          property(
            "factorySlots",
            array(
              entry.factorySlots.map((factorySlot) =>
                object(
                  [
                    property(
                      "slot",
                      literal(factorySlot.slot, span, options.source),
                      span,
                      options.source,
                    ),
                    property(
                      "captures",
                      structuralCaptureManifestArray(factorySlot.captures, span, options),
                      span,
                      options.source,
                    ),
                  ],
                  span,
                  options.source,
                ),
              ),
              span,
              options.source,
            ),
            span,
            options.source,
          ),
        ],
        span,
        options.source,
      ),
    ),
    span,
    options.source,
  );
}

interface GeneratedStructuralSiteBinding {
  readonly name: string;
  readonly declarations: readonly GeneratedNode[];
}

interface GeneratedStructuralNativeFactory {
  readonly name: string;
  readonly declarations: readonly GeneratedNode[];
}

function structuralSiteBinding(
  child: Extract<CanonicalChild, { kind: "conditional" | "list" }>,
  options: IndexedGeneratedOptions,
  owner: GeneratedNode,
): GeneratedStructuralSiteBinding | undefined {
  if (!options.structuralSiteFrameName) return undefined;
  const component = options.renderComponent;
  const manifestName = options.structuralSiteManifestName;
  const indices = options.structuralSiteComponentIndices;
  const manifestRows = options.structuralSiteComponentRows;

  if (!component || !manifestName || !indices)
    throw new TypeError("A structural render site has no bound compiled Definition manifest");

  const continuationId = options.structuralContinuationId;
  // Initial output can precede branch selection; bind every actual reconstruction candidate.
  const candidateIndices = continuationId
    ? [indices.get(structuralSiteManifestKey(continuationId, child.occurrence))]
    : (manifestRows ?? [])
        .filter((row) => row.occurrence === child.occurrence)
        .map((row) => indices.get(structuralSiteManifestKey(row.continuationId, row.occurrence)));
  const entryIndices = candidateIndices.filter((index): index is number => index !== undefined);

  if (entryIndices.length === 0) {
    if (continuationId)
      throw new TypeError(
        "A structural render site is absent from its compiled Definition manifest",
      );

    return undefined;
  }

  if (continuationId && entryIndices.length !== 1)
    throw new TypeError("A resumed structural site requires one exact continuation entry");

  const manifestEntries = entryIndices.map((index) => ({
    type: "MemberExpression",
    object: identifier(manifestName, child.span, options.source),
    property: literal(index, child.span, options.source),
    computed: true,
    optional: false,
    ...loc(child.span, options.source),
  }));
  const entry =
    manifestEntries.length === 1
      ? manifestEntries[0]!
      : array(manifestEntries, child.span, options.source);
  const siteName = uniqueName("__hesperiaStructuralSite", collectNames(child));
  const rows: CanonicalStructuralFactorySlotLayout[] = [];

  if (child.kind === "list") rows.push({ slot: "body", captures: child.captures });
  else {
    for (const slot of ["consequent", "alternate"] as const) {
      const branch = child[slot];

      if (branch && branch.kind !== "component") rows.push({ slot, captures: child.captures });
    }
  }

  const declarations: GeneratedNode[] = [];
  const factories: GeneratedNode[] = [];
  const isResumed =
    options.structuralSiteClaimCallbacks === true ||
    (options.resumeContext !== undefined && options.resumeContinuation === true);
  const renderOptions: IndexedGeneratedOptions =
    options.renderTarget === "resume"
      ? {
          ...options,
          renderTarget: undefined,
          resumeContinuation: false,
          resumeContext: undefined,
          resumeRecordName: undefined,
        }
      : options;

  for (const row of rows) {
    const sourceChild =
      child.kind === "list"
        ? child.body
        : row.slot === "consequent"
          ? child.consequent!
          : child.alternate!;
    const renderFactory = generatedStructuralNativeFactory(
      sourceChild,
      renderOptions,
      "structural_" + child.occurrence + "_" + row.slot + "_render",
      row.captures,
    );

    declarations.push(...renderFactory.declarations);
    const pair = [
      property(
        "render",
        generatedStructuralFactoryCallback(
          renderFactory.name,
          sourceChild,
          row.captures,
          structuralSiteCaptures(child),
          options,
        ),
        sourceChild.span,
        options.source,
      ),
    ];

    if (isResumed) {
      const claimFactory = generatedStructuralNativeFactory(
        sourceChild,
        options,
        "structural_" + child.occurrence + "_" + row.slot + "_claim",
        row.captures,
      );

      declarations.push(...claimFactory.declarations);
      pair.push(
        property(
          "claim",
          generatedStructuralFactoryCallback(
            claimFactory.name,
            sourceChild,
            row.captures,
            structuralSiteCaptures(child),
            options,
          ),
          sourceChild.span,
          options.source,
        ),
      );
    }

    factories.push(
      property(
        row.slot,
        object(pair, sourceChild.span, options.source),
        sourceChild.span,
        options.source,
      ),
    );
  }

  const sourceSpan = child.span;
  const siteEntry = entry;

  declarations.push(
    constant(
      siteName,
      call(
        optionsRuntime(options),
        "bindStructuralSite",
        [
          identifier(options.structuralSiteFrameName, sourceSpan, options.source),
          owner,
          siteEntry,
          object(factories, sourceSpan, options.source),
        ],
        sourceSpan,
        options.source,
      ),
      options,
    ),
  );
  return { name: siteName, declarations };
}

function collectCanonicalBindingIds(
  value: unknown,
  ids = new Set<string>(),
  visited = new WeakSet<object>(),
): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectCanonicalBindingIds(item, ids, visited);
    return ids;
  }

  if (typeof value !== "object" || value === null || visited.has(value)) return ids;
  visited.add(value);
  const record = value as Record<string, unknown>;

  if (record.kind === "identifier" && typeof record.referenceId === "string")
    ids.add(record.referenceId);

  for (const [key, item] of Object.entries(record))
    if (key !== "span" && key !== "diagnostics") collectCanonicalBindingIds(item, ids, visited);

  return ids;
}

function generateStructuralSitePreparation(
  component: AnalyzedRenderComponent,
  options: IndexedGeneratedOptions,
): { readonly params: readonly GeneratedNode[]; readonly body: GeneratedNode } {
  const span = component.source.span;
  const names = collectResumeNames(component.source);
  const sourceOwnerName = uniqueName("__structuralSourceOwner", names);
  const recordName = uniqueName("__structuralRecord", names);
  const parentName = uniqueName("__structuralParent", names);
  const occurrenceName = uniqueName("__structuralOccurrence", names);
  const kindName = uniqueName("__structuralKind", names);
  const nativeScopeName = uniqueName("__structuralNativeScope", names);
  const manifestName = options.structuralSiteManifestNames?.get(component.source);
  const manifestRows = options.structuralSiteManifestRows?.get(component.source);
  const manifestIndices = options.structuralSiteManifestIndices?.get(component.source);

  if (!manifestName || !manifestRows || !manifestIndices)
    throw new TypeError("A structural site preparer has no exact compiled manifest");

  const cases: GeneratedNode[] = [];
  const makeCase = (
    continuation: AnalyzedRenderContinuation,
    row: GeneratedStructuralSiteManifestEntry,
  ): GeneratedNode => {
    const child = row.sourceChild;
    const siteSpan = child.span;
    const siteCaptures = structuralSiteCaptures(child);
    const siteCaptureIds = new Set(siteCaptures.map((capture) => capture.bindingId));
    const reconstructions = resumeBoundaryReconstructions(
      [child],
      continuation.reconstructions,
    ).filter((item) => item.expression !== child);
    const neededIds = collectCanonicalBindingIds([
      child,
      ...reconstructions.map((item) => item.declaration ?? item.expression),
    ]);

    for (const capture of siteCaptures) neededIds.add(capture.bindingId);

    const captureById = new Map(
      continuation.captures.map((capture) => [capture.id, capture] as const),
    );
    const captures = continuation.captures.filter((capture) => neededIds.has(capture.id));
    const aliases = new Map(options.bindingAliases ?? []);
    const cells = new Map(options.bindingCells ?? []);

    for (const bindingId of siteCaptureIds) {
      aliases.delete(bindingId);
      cells.delete(bindingId);
    }

    const captureAliases = new Map<string, string>();

    for (const capture of captures) {
      if (siteCaptureIds.has(capture.id)) continue;
      const alias = uniqueName("__structuralCapture_" + capture.name, names);

      captureAliases.set(capture.id, alias);
      aliases.set(capture.id, alias);
      if (capture.mutable) cells.set(capture.id, alias);
    }

    const reconstructionAliases = new Map<string, string>();

    for (const reconstruction of reconstructions) {
      const alias = uniqueName("__structuralValue_" + reconstruction.binding.name, names);

      reconstructionAliases.set(reconstruction.binding.id, alias);
      aliases.set(reconstruction.binding.id, alias);
      cells.delete(reconstruction.binding.id);
    }

    const preparedSourcesName = options.resumePreparedRecordSourcesName
      ? uniqueName("__structuralPreparedSources", names)
      : undefined;
    const nativeFactories = new Map<string, GeneratedNode>();
    const nativeFactoryDeclarations: GeneratedNode[] = [];
    const accessorMapName = uniqueName("__structuralScopeAccessors", names);
    const readScopeName = uniqueName("__structuralReadScope", names);
    const frameName = uniqueName("__structuralResumeFrame", names);
    const caseOptions: IndexedGeneratedOptions = {
      ...options,
      renderTarget: "resume",
      renderComponent: component,
      ownerName: parentName,
      resumeRecordName: recordName,
      resumeContinuation: true,
      resumeContext: { continuation },
      bindingAliases: aliases,
      bindingCells: cells,
      ...(preparedSourcesName === undefined
        ? {}
        : { resumePreparedSourcesName: preparedSourcesName }),
      structuralSiteManifestName: manifestName,
      structuralSiteComponentRows: manifestRows,
      structuralSiteComponentIndices: manifestIndices,
      structuralSiteFrameName: frameName,
      structuralContinuationId: continuation.id,
      structuralSiteNativeScopeName: accessorMapName,
      captureScope: new Set(siteCaptureIds),
      captureScopeName: readScopeName,
      nativeFactories,
      nativeFactoryDeclarations,
    };
    const sourceOwner = identifier(sourceOwnerName, siteSpan, options.source);
    const record = identifier(recordName, siteSpan, options.source);
    const actualParent = identifier(parentName, siteSpan, options.source);
    const nativeScope = identifier(nativeScopeName, siteSpan, options.source);
    const runtime = optionsRuntime(caseOptions);
    const captureRead = (capture: RenderCapture, cellValue: boolean): GeneratedNode => {
      let value: GeneratedNode;

      if (capture.sourceUseAlias === "awaited" && capture.sourceUseId) {
        value = call(
          runtime,
          "readResumeCapture",
          [sourceOwner, record, literal(capture.id, siteSpan, options.source)],
          siteSpan,
          options.source,
        );
      } else if (capture.sourceUseId && preparedSourcesName) {
        value = resumeSourceCacheGetExpression(
          capture.sourceUseId,
          preparedSourcesName,
          siteSpan,
          options.source,
        );
      } else {
        value = call(
          runtime,
          capture.mutable ? "readResumeCell" : "readResumeCapture",
          [sourceOwner, record, literal(capture.id, siteSpan, options.source)],
          siteSpan,
          options.source,
        );
      }

      return cellValue && capture.mutable
        ? member(value, "value", siteSpan, options.source)
        : value;
    };

    const captureStatements: GeneratedNode[] = captures
      .filter((capture) => !siteCaptureIds.has(capture.id))
      .map((capture) =>
        constant(captureAliases.get(capture.id)!, captureRead(capture, false), caseOptions),
      );
    const accessorProperties = siteCaptures.map((capture) => {
      const fallbackAlias = reconstructionAliases.get(capture.bindingId);
      const fallbackCapture = captureById.get(capture.bindingId);
      const fallback = fallbackAlias
        ? arrow([], identifier(fallbackAlias, siteSpan, options.source), siteSpan, options.source)
        : fallbackCapture
          ? arrow([], captureRead(fallbackCapture, true), siteSpan, options.source)
          : undefined;
      const nativeAccessor = {
        type: "MemberExpression",
        object: nativeScope,
        property: literal(capture.bindingId, siteSpan, options.source),
        computed: true,
        optional: false,
        ...loc(siteSpan, options.source),
      };

      return ownProperty(
        capture.bindingId,
        fallback
          ? {
              type: "LogicalExpression",
              operator: "??",
              left: nativeAccessor,
              right: fallback,
              ...loc(siteSpan, options.source),
            }
          : nativeAccessor,
        siteSpan,
        options.source,
      );
    });
    const readScopeProperties = siteCaptures.map((capture) =>
      ownProperty(
        capture.name,
        {
          type: "MemberExpression",
          object: identifier(accessorMapName, siteSpan, options.source),
          property: literal(capture.bindingId, siteSpan, options.source),
          computed: true,
          optional: false,
          ...loc(siteSpan, options.source),
        },
        siteSpan,
        options.source,
      ),
    );
    const dependencyStatements: GeneratedNode[] = [];
    const preparedFunctionBindingIds = new Set(
      requiredResumeFunctionReconstructions(continuation).map(
        (reconstruction) => reconstruction.binding.id,
      ),
    );

    for (const reconstruction of reconstructions) {
      const name = reconstructionAliases.get(reconstruction.binding.id)!;

      if (reconstruction.sourceUseId && preparedSourcesName) {
        dependencyStatements.push(
          constant(
            name,
            resumeSourceCacheGetExpression(
              reconstruction.sourceUseId,
              preparedSourcesName,
              siteSpan,
              options.source,
            ),
            caseOptions,
          ),
        );
      } else if (
        preparedFunctionBindingIds.has(reconstruction.binding.id) &&
        preparedSourcesName &&
        options.resumeFunctionCacheKeyName
      ) {
        dependencyStatements.push(
          constant(
            name,
            call(
              call(
                identifier(preparedSourcesName, siteSpan, options.source),
                "get",
                [identifier(options.resumeFunctionCacheKeyName, siteSpan, options.source)],
                siteSpan,
                options.source,
              ),
              "get",
              [literal(reconstruction.binding.id, siteSpan, options.source)],
              siteSpan,
              options.source,
            ),
            caseOptions,
          ),
        );
      } else if (reconstruction.declaration) {
        const generated = generateFunction(
          reconstruction.declaration,
          { ...caseOptions, resumeDeferredCallback: true },
          runtime,
          false,
        );

        dependencyStatements.push(
          generated.type === "FunctionDeclaration"
            ? {
                ...generated,
                id: identifier(name, siteSpan, options.source),
              }
            : {
                ...generated,
                declarations: (generated.declarations as GeneratedNode[]).map((declaration) => ({
                  ...declaration,
                  id: identifier(name, siteSpan, options.source),
                })),
              },
        );
      } else if (reconstruction.expression) {
        dependencyStatements.push(
          constant(
            name,
            isCanonicalChild(reconstruction.expression)
              ? generateChild(reconstruction.expression, caseOptions, actualParent)
              : generateExpression(reconstruction.expression, caseOptions),
            caseOptions,
          ),
        );
      }
    }

    const frameDeclaration = constant(
      frameName,
      call(
        runtime,
        "bindResumeStructuralSiteFrame",
        [sourceOwner, literal(continuation.id, siteSpan, options.source)],
        siteSpan,
        options.source,
      ),
      caseOptions,
    );
    const scopeDeclarations = [
      constant(accessorMapName, object(accessorProperties, siteSpan, options.source), caseOptions),
      constant(readScopeName, object(readScopeProperties, siteSpan, options.source), caseOptions),
    ];
    const binding = structuralSiteBinding(child, caseOptions, actualParent);

    if (!binding) throw new TypeError("A resumed structural site has no exact manifest binding");
    const region =
      child.kind === "list"
        ? generateStructuralListRegion(child, caseOptions, actualParent, binding.name)
        : generateStructuralConditionalRegion(child, caseOptions, actualParent, binding.name);
    const statements: GeneratedNode[] = [
      ...(preparedSourcesName && options.resumePreparedRecordSourcesName
        ? [
            constant(
              preparedSourcesName,
              call(
                identifier(options.resumePreparedRecordSourcesName, siteSpan, options.source),
                "get",
                [record],
                siteSpan,
                options.source,
              ),
              caseOptions,
            ),
          ]
        : []),
      ...captureStatements,
      ...scopeDeclarations,
      frameDeclaration,
      ...nativeFactoryDeclarations,
      ...dependencyStatements,
      ...binding.declarations,
      { type: "ExpressionStatement", expression: region, ...loc(siteSpan, options.source) },
      returnStatement(identifier(binding.name, siteSpan, options.source), siteSpan, options.source),
    ];
    const equal = (left: GeneratedNode, right: GeneratedNode): GeneratedNode => ({
      type: "BinaryExpression",
      operator: "===",
      left,
      right,
      ...loc(siteSpan, options.source),
    });
    const test = {
      type: "LogicalExpression",
      operator: "&&",
      left: equal(
        member(record, "continuationId", siteSpan, options.source),
        literal(continuation.id, siteSpan, options.source),
      ),
      right: {
        type: "LogicalExpression",
        operator: "&&",
        left: equal(
          identifier(occurrenceName, siteSpan, options.source),
          literal(row.occurrence, siteSpan, options.source),
        ),
        right: equal(
          identifier(kindName, siteSpan, options.source),
          literal(row.kind, siteSpan, options.source),
        ),
        ...loc(siteSpan, options.source),
      },
      ...loc(siteSpan, options.source),
    };

    return {
      type: "IfStatement",
      test,
      consequent: { type: "BlockStatement", body: statements, ...loc(siteSpan, options.source) },
      alternate: null,
      ...loc(siteSpan, options.source),
    };
  };

  for (const continuation of component.continuations) {
    if (continuation.kind !== "render") continue;

    for (const row of manifestRows) {
      if (row.continuationId !== continuation.id) continue;

      if (!manifestIndices.has(structuralSiteManifestKey(row.continuationId, row.occurrence)))
        throw new TypeError("A structural preparation entry is absent from its compiled manifest");

      cases.push(makeCase(continuation, row));
    }
  }

  return {
    params: [
      identifier(sourceOwnerName, span, options.source),
      identifier(recordName, span, options.source),
      identifier(parentName, span, options.source),
      identifier(occurrenceName, span, options.source),
      identifier(kindName, span, options.source),
      identifier(nativeScopeName, span, options.source),
    ],
    body: {
      type: "BlockStatement",
      body: [
        ...cases,
        returnStatement(resumeUndefinedValue(span, options.source), span, options.source),
      ],
      ...loc(span, options.source),
    },
  };
}

function collectCanonicalStructuralSiteKeys(
  value: unknown,
  keys = new Set<string>(),
  visited = new WeakSet<object>(),
): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectCanonicalStructuralSiteKeys(item, keys, visited);
    return keys;
  }

  if (typeof value !== "object" || value === null || visited.has(value)) return keys;
  visited.add(value);
  const record = value as Record<string, unknown>;

  if (
    (record.kind === "list" || record.kind === "conditional") &&
    typeof record.occurrence === "string"
  )
    keys.add(JSON.stringify([record.kind, record.occurrence]));

  for (const [key, item] of Object.entries(record))
    if (key !== "span" && key !== "diagnostics")
      collectCanonicalStructuralSiteKeys(item, keys, visited);

  return keys;
}

function collectCanonicalStructuralCaptures(
  value: unknown,
  captures = new Map<string, CanonicalCapture>(),
  visited = new WeakSet<object>(),
): Map<string, CanonicalCapture> {
  if (Array.isArray(value)) {
    for (const item of value) collectCanonicalStructuralCaptures(item, captures, visited);
    return captures;
  }

  if (typeof value !== "object" || value === null || visited.has(value)) return captures;
  visited.add(value);
  const record = value as Record<string, unknown>;

  if (record.kind === "list" || record.kind === "conditional") {
    const child = record as unknown as Extract<CanonicalChild, { kind: "conditional" | "list" }>;

    for (const capture of structuralSiteCaptures(child)) captures.set(capture.bindingId, capture);
  }

  for (const [key, item] of Object.entries(record))
    if (key !== "span" && key !== "diagnostics")
      collectCanonicalStructuralCaptures(item, captures, visited);

  return captures;
}

function generatedStructuralFactoryCallback(
  factoryName: string,
  child: CanonicalChild,
  factoryCaptures: readonly CanonicalCapture[],
  siteCaptures: readonly CanonicalCapture[],
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const nativeScopeName = options.structuralSiteNativeScopeName;

  if (!nativeScopeName) return identifier(factoryName, child.span, options.source);
  const names = collectNames(child);
  const ownerName = uniqueName("__preparedItemOwner", names);
  const scopeName = uniqueName("__preparedItemScope", names);
  const siteBindingIds = new Set(siteCaptures.map((capture) => capture.bindingId));
  const currentFactoryBindingIds = new Set(
    options.nativeFactoryCaptures?.map((capture) => capture.bindingId) ?? [],
  );
  const owner = identifier(ownerName, child.span, options.source);
  const itemScope = identifier(scopeName, child.span, options.source);
  const capturedScope = object(
    factoryCaptures.map((capture) => {
      let value: GeneratedNode;

      if (!siteBindingIds.has(capture.bindingId)) {
        value = member(itemScope, capture.name, child.span, options.source);
      } else if (currentFactoryBindingIds.has(capture.bindingId)) {
        value = member(
          identifier(options.captureScopeName ?? "scope", child.span, options.source),
          capture.name,
          child.span,
          options.source,
        );
      } else if (options.nativeFactoryCaptures) {
        value = arrow(
          [],
          identifier(capture.name, child.span, options.source),
          child.span,
          options.source,
        );
      } else {
        value = {
          type: "MemberExpression",
          object: identifier(nativeScopeName, child.span, options.source),
          property: literal(capture.bindingId, child.span, options.source),
          computed: true,
          optional: false,
          ...loc(child.span, options.source),
        };
      }

      return property(capture.name, value, child.span, options.source);
    }),
    child.span,
    options.source,
  );

  return arrow(
    [owner, itemScope],
    invoke(
      identifier(factoryName, child.span, options.source),
      [owner, capturedScope],
      child.span,
      options.source,
    ),
    child.span,
    options.source,
  );
}

function generatedStructuralNativeFactory(
  child: CanonicalChild,
  options: IndexedGeneratedOptions,
  identity: string,
  captures: readonly CanonicalCapture[],
): GeneratedStructuralNativeFactory {
  const declarations: GeneratedNode[] = [];
  const localOptions: IndexedGeneratedOptions = {
    ...options,
    nativeFactories: new Map<string, GeneratedNode>(),
    nativeFactoryDeclarations: declarations,
  };
  const name = nativeFactoryFor(child, localOptions, identity, captures);

  return { name, declarations };
}

function generateStructuralList(
  child: Extract<CanonicalChild, { kind: "list" }>,
  options: IndexedGeneratedOptions,
  owner: GeneratedNode,
): GeneratedNode | undefined {
  const binding = structuralSiteBinding(child, options, owner);

  if (!binding) return undefined;
  const region = generateStructuralListRegion(child, options, owner, binding.name);

  return invoke(
    arrow(
      [],
      {
        type: "BlockStatement",
        body: [...binding.declarations, returnStatement(region, child.span, options.source)],
        ...loc(child.span, options.source),
      },
      child.span,
      options.source,
    ),
    [],
    child.span,
    options.source,
  );
}

function generateStructuralListRegion(
  child: Extract<CanonicalChild, { kind: "list" }>,
  options: IndexedGeneratedOptions,
  owner: GeneratedNode,
  siteName: string,
): GeneratedNode {
  const ownBindingIds = new Set(patternBindingIds(child.parameter));
  const captures = child.captures;
  const keyOptions = options.captureScope
    ? {
        ...options,
        captureScope: new Set(
          [...options.captureScope].filter((bindingId) => !ownBindingIds.has(bindingId)),
        ),
      }
    : options;
  const scope = object(
    captures.map((capture) =>
      property(
        capture.name,
        ownBindingIds.has(capture.bindingId)
          ? identifier(capture.name, child.parameter.span, options.source)
          : generateExpression(
              {
                kind: "identifier",
                name: capture.name,
                referenceId: capture.bindingId,
                span: child.parameter.span,
              },
              options,
            ),
        child.span,
        options.source,
      ),
    ),
    child.span,
    options.source,
  );
  const slot = "list:" + child.occurrence;
  const item = call(
    optionsRuntime(options),
    "nativeStructuralItem",
    [
      identifier(siteName, child.span, options.source),
      literal("body", child.span, options.source),
      scope,
      literal(slot, child.span, options.source),
      generateExpression(child.key, keyOptions),
    ],
    child.span,
    options.source,
  );
  const mapped = arrow(
    [generatePattern(child.parameter, options)],
    item,
    child.span,
    options.source,
  );
  const read = arrow(
    [],
    call(
      generateExpression(child.collection, options),
      "map",
      [mapped],
      child.span,
      options.source,
    ),
    child.span,
    options.source,
  );

  return call(
    optionsRuntime(options),
    "region",
    [
      owner,
      literal(slot, child.span, options.source),
      read,
      resumeUndefinedValue(child.span, options.source),
      identifier(siteName, child.span, options.source),
    ],
    child.span,
    options.source,
  );
}

function generateStructuralConditional(
  child: Extract<CanonicalChild, { kind: "conditional" }>,
  options: IndexedGeneratedOptions,
  owner: GeneratedNode,
): GeneratedNode | undefined {
  const binding = structuralSiteBinding(child, options, owner);

  if (!binding) return undefined;
  const region = generateStructuralConditionalRegion(child, options, owner, binding.name);

  return invoke(
    arrow(
      [],
      {
        type: "BlockStatement",
        body: [...binding.declarations, returnStatement(region, child.span, options.source)],
        ...loc(child.span, options.source),
      },
      child.span,
      options.source,
    ),
    [],
    child.span,
    options.source,
  );
}

function generateStructuralConditionalRegion(
  child: Extract<CanonicalChild, { kind: "conditional" }>,
  options: IndexedGeneratedOptions,
  owner: GeneratedNode,
  siteName: string,
): GeneratedNode {
  const slot = "conditional:" + child.occurrence;
  const branch = (value: CanonicalChild | null, arm: "consequent" | "alternate"): GeneratedNode => {
    if (!value) return literal(null, child.span, options.source);

    if (value.kind === "component")
      return call(
        optionsRuntime(options),
        "componentItem",
        [
          generateExpression(value.reference, options),
          componentProps(value.props, options, owner),
          literal(slot, child.span, options.source),
        ],
        value.span,
        options.source,
      );

    return call(
      optionsRuntime(options),
      "nativeStructuralItem",
      [
        identifier(siteName, value.span, options.source),
        literal(arm, value.span, options.source),
        object(
          child.captures.map((capture) =>
            property(
              capture.name,
              generateExpression(
                {
                  kind: "identifier",
                  name: capture.name,
                  referenceId: capture.bindingId,
                  span: value.span,
                },
                options,
              ),
              value.span,
              options.source,
            ),
          ),
          value.span,
          options.source,
        ),
        literal(slot, value.span, options.source),
      ],
      value.span,
      options.source,
    );
  };
  const read = arrow(
    [],
    {
      type: "ConditionalExpression",
      test: generateExpression(child.test, options),
      consequent: branch(child.consequent, "consequent"),
      alternate: branch(child.alternate, "alternate"),
      ...loc(child.span, options.source),
    },
    child.span,
    options.source,
  );

  return call(
    optionsRuntime(options),
    "region",
    [
      owner,
      literal(slot, child.span, options.source),
      read,
      resumeUndefinedValue(child.span, options.source),
      identifier(siteName, child.span, options.source),
    ],
    child.span,
    options.source,
  );
}

function safeJSDocCommentText(value: string): string {
  return value.replace(/\*\//gu, "*\\/");
}

function collectResumeAsyncBoundaries(
  component: AnalyzedRenderComponent,
  bindings: AsyncBoundaryBindings,
): {
  readonly continuation: AnalyzedRenderContinuation;
  readonly child: Extract<CanonicalChild, { kind: "component" }>;
  readonly nativeScopeCaptures: readonly CanonicalCapture[];
}[] {
  const boundaries: {
    readonly continuation: AnalyzedRenderContinuation;
    readonly child: Extract<CanonicalChild, { kind: "component" }>;
    readonly nativeScopeCaptures: readonly CanonicalCapture[];
  }[] = [];

  for (const continuation of component.continuations) {
    if (continuation.kind !== "render" || continuation.value === null) continue;
    const reconstructions = new Map(
      continuation.reconstructions.map((item) => [item.binding.id, item] as const),
    );
    const visitedChildren = new WeakMap<object, Set<string>>();
    const visitedExpressions = new WeakMap<object, Set<string>>();
    const visitedReconstructions = new Set<string>();
    const boundariesBySite = new Map<
      string,
      {
        readonly child: Extract<CanonicalChild, { kind: "component" }>;
        readonly nativeScopeCaptures: Map<string, CanonicalCapture>;
      }
    >();
    const scopeIdentity = (nativeScopeCaptures: ReadonlyMap<string, CanonicalCapture>): string =>
      JSON.stringify([...nativeScopeCaptures.keys()].sort());
    const visitOnce = (
      visited: WeakMap<object, Set<string>>,
      value: object,
      nativeScopeCaptures: ReadonlyMap<string, CanonicalCapture>,
    ): boolean => {
      const identity = scopeIdentity(nativeScopeCaptures);
      const existing = visited.get(value) ?? new Set<string>();

      if (existing.has(identity)) return false;
      existing.add(identity);
      visited.set(value, existing);
      return true;
    };
    const recordBoundary = (
      child: Extract<CanonicalChild, { kind: "component" }>,
      nativeScopeCaptures: ReadonlyMap<string, CanonicalCapture>,
    ): void => {
      const identity = JSON.stringify([continuation.id, child.occurrence]);
      const existing = boundariesBySite.get(identity);

      if (existing) {
        for (const [bindingId, capture] of nativeScopeCaptures)
          if (!existing.nativeScopeCaptures.has(bindingId))
            existing.nativeScopeCaptures.set(bindingId, capture);

        return;
      }

      boundariesBySite.set(identity, {
        child,
        nativeScopeCaptures: new Map(nativeScopeCaptures),
      });
    };

    function visitChild(
      child: CanonicalChild,
      nativeScopeCaptures: ReadonlyMap<string, CanonicalCapture>,
    ): void {
      if (!visitOnce(visitedChildren, child, nativeScopeCaptures)) return;

      if (child.kind === "list") {
        const ownBindingIds = new Set(patternBindingIds(child.parameter));
        const nestedCaptures = new Map(nativeScopeCaptures);

        for (const capture of child.captures)
          if (ownBindingIds.has(capture.bindingId)) nestedCaptures.set(capture.bindingId, capture);

        visitChild(child.body, nestedCaptures);
        return;
      }

      if (child.kind === "conditional") {
        if (child.consequent) visitChild(child.consequent, nativeScopeCaptures);
        if (child.alternate) visitChild(child.alternate, nativeScopeCaptures);
        return;
      }

      if (child.kind === "element" || child.kind === "fragment") {
        for (const item of child.children) visitChild(item, nativeScopeCaptures);
        return;
      }

      if (child.kind === "dynamic-child") {
        visitExpression(child.expression, nativeScopeCaptures);
        return;
      }

      if (child.kind === "component" || child.kind === "await-child") {
        if (child.kind === "component" && isAsyncBoundaryReference(child.reference, bindings))
          recordBoundary(child, nativeScopeCaptures);

        for (const prop of child.props) {
          if (prop.kind === "children")
            for (const item of prop.children) visitChild(item, nativeScopeCaptures);
          else if (prop.kind === "fallback" || prop.kind === "rendered")
            visitChild(prop.child, nativeScopeCaptures);
          else if (prop.kind === "value") visitExpression(prop.expression, nativeScopeCaptures);
        }

        return;
      }

      if (child.kind === "raw-html" && child.host) visitChild(child.host, nativeScopeCaptures);
    }

    function visitExpression(
      value: unknown,
      nativeScopeCaptures: ReadonlyMap<string, CanonicalCapture>,
    ): void {
      if (Array.isArray(value)) {
        if (!visitOnce(visitedExpressions, value, nativeScopeCaptures)) return;
        for (const item of value) visitExpression(item, nativeScopeCaptures);
        return;
      }

      if (typeof value !== "object" || value === null) return;

      if (
        isCanonicalChild(value as CanonicalExpression | CanonicalChild | CanonicalStatementBlock)
      ) {
        visitChild(value as CanonicalChild, nativeScopeCaptures);
        return;
      }

      if (!visitOnce(visitedExpressions, value, nativeScopeCaptures)) return;
      const record = value as Record<string, unknown>;

      if (isFunction(record)) return;

      if (record.kind === "identifier" && typeof record.referenceId === "string") {
        const reconstruction = reconstructions.get(record.referenceId);
        const identity = JSON.stringify([record.referenceId, scopeIdentity(nativeScopeCaptures)]);

        if (reconstruction?.expression && !visitedReconstructions.has(identity)) {
          visitedReconstructions.add(identity);

          if (isCanonicalChild(reconstruction.expression))
            visitChild(reconstruction.expression, nativeScopeCaptures);
          else visitExpression(reconstruction.expression, nativeScopeCaptures);
        }

        return;
      }

      for (const [key, item] of Object.entries(record))
        if (key !== "span" && key !== "diagnostics") visitExpression(item, nativeScopeCaptures);
    }

    const emptyScope = new Map<string, CanonicalCapture>();

    if (isCanonicalChild(continuation.value)) visitChild(continuation.value, emptyScope);
    else visitExpression(continuation.value, emptyScope);

    for (const boundary of boundariesBySite.values())
      boundaries.push({
        continuation,
        child: boundary.child,
        nativeScopeCaptures: [...boundary.nativeScopeCaptures.values()],
      });
  }

  return boundaries;
}
function generateAsyncBoundary(
  child: Extract<CanonicalChild, { kind: "component" }>,
  options: IndexedGeneratedOptions,
  owner: GeneratedNode,
): GeneratedNode {
  const ownerNames = collectResumeNames(child);
  const loadingOwner = identifier(
    uniqueName("loadingOwner", ownerNames),
    child.span,
    options.source,
  );
  const contentOwner = identifier(
    uniqueName("contentOwner", ownerNames),
    child.span,
    options.source,
  );

  if (options.resumeContinuation) {
    if (!options.resumeContext)
      throw new TypeError("A resumed AsyncBoundary requires its compiled continuation scope");

    const claimOptions = { ...options, asyncBody: false };
    const fallback = child.props.find((prop) => prop.kind === "fallback");
    const content = child.props.find((prop) => prop.kind === "children");
    const claimLoading = arrow(
      [loadingOwner],
      fallback && fallback.kind === "fallback"
        ? generateChild(fallback.child, claimOptions, loadingOwner)
        : literal(null, child.span, options.source),
      child.span,
      options.source,
    );
    const claimContent = arrow(
      [contentOwner],
      content && content.kind === "children"
        ? array(
            content.children.map((item) => generateChild(item, claimOptions, contentOwner)),
            child.span,
            options.source,
          )
        : literal(null, child.span, options.source),
      child.span,
      options.source,
    );

    if (
      !options.renderComponent ||
      !options.resumeStructureComponents?.has(options.renderComponent.source) ||
      (!options.resumeStructureServerEmission &&
        !options.resumeStructureNames?.has(options.renderComponent.source))
    )
      throw new TypeError("A resumed AsyncBoundary has no prepublication structure descriptor");

    return call(
      optionsRuntime(options),
      "resumePreparedAsyncBoundary",
      [
        owner,
        literal(`async:${child.occurrence}`, child.span, options.source),
        claimLoading,
        claimContent,
      ],
      child.span,
      options.source,
    );
  }

  return call(
    optionsRuntime(options),
    "asyncBoundary",
    [
      owner,
      literal(`async:${child.occurrence}`, child.span, options.source),
      generateAsyncBoundaryWriter(child, "loading", options, loadingOwner),
      generateAsyncBoundaryWriter(child, "content", options, contentOwner),
    ],
    child.span,
    options.source,
  );
}

function generateResumeAsyncBoundaryWriter(
  child: Extract<CanonicalChild, { kind: "component" }>,
  kind: "loading" | "content",
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const names = collectResumeNames(options.resumeContext?.continuation.source ?? child);
  const parameterName = uniqueName(`${kind}Owner`, names);

  return generateAsyncBoundaryWriter(
    child,
    kind,
    options,
    identifier(parameterName, child.span, options.source),
  );
}

function generateAsyncBoundaryWriter(
  child: Extract<CanonicalChild, { kind: "component" }>,
  kind: "loading" | "content",
  options: IndexedGeneratedOptions,
  owner: GeneratedNode,
  ownerName = options.ownerName ?? "owner",
): GeneratedNode {
  const fallback = child.props.find((prop) => prop.kind === "fallback");
  const content = child.props.find((prop) => prop.kind === "children");
  const continuation = options.resumeContext?.continuation;
  const names = collectResumeNames(continuation?.source ?? child);
  const sourceValues =
    kind === "loading"
      ? fallback && fallback.kind === "fallback"
        ? [fallback.child]
        : []
      : content && content.kind === "children"
        ? content.children
        : [];
  const reconstructions = continuation
    ? resumeBoundaryReconstructions(sourceValues, continuation.reconstructions)
    : [];
  const isPreparedResumeWriter =
    continuation !== undefined && options.resumeNativeScopeGetterName !== undefined;
  const neededBindingIds = collectCanonicalBindingIds([
    ...sourceValues,
    ...reconstructions.map((item) => item.declaration ?? item.expression),
  ]);
  const siteCaptures = collectCanonicalStructuralCaptures([
    ...sourceValues,
    ...reconstructions.map((item) => item.declaration ?? item.expression),
  ]);
  const siteCaptureIds = new Set(siteCaptures.keys());

  for (const bindingId of siteCaptureIds) neededBindingIds.add(bindingId);
  const nativeScopeCaptures = isPreparedResumeWriter
    ? (options.resumeNativeScopeCaptures ?? []).filter((capture) =>
        neededBindingIds.has(capture.bindingId),
      )
    : [];
  const nativeScopeIds = new Set(nativeScopeCaptures.map((capture) => capture.bindingId));
  const continuationCaptures = (continuation?.captures ?? []).filter(
    (capture) => neededBindingIds.has(capture.id) && !nativeScopeIds.has(capture.id),
  );
  const captureById = new Map(
    (continuation?.captures ?? []).map((capture) => [capture.id, capture] as const),
  );
  const aliases = new Map(options.bindingAliases ?? []);
  const cells = new Map(options.bindingCells ?? []);

  for (const bindingId of nativeScopeIds) {
    aliases.delete(bindingId);
    cells.delete(bindingId);
  }

  const captureAliases = new Map<string, string>();

  for (const capture of continuationCaptures) {
    const alias = uniqueName("__resumeBoundaryCapture_" + capture.name, names);

    captureAliases.set(capture.id, alias);
    aliases.set(capture.id, alias);
    if (capture.mutable) cells.set(capture.id, alias);
  }

  const reconstructionAliases = new Map<string, string>();

  for (const reconstruction of reconstructions) {
    const alias = uniqueName("__resumeBoundary_" + reconstruction.binding.name, names);

    reconstructionAliases.set(reconstruction.binding.id, alias);
    aliases.set(reconstruction.binding.id, alias);
  }

  const preparedFunctionBindingIds = new Set(
    continuation
      ? requiredResumeFunctionReconstructions(continuation).map(
          (reconstruction) => reconstruction.binding.id,
        )
      : [],
  );
  const nativeScopeMapName =
    nativeScopeCaptures.length > 0 ? uniqueName("__resumeBoundaryNativeScope", names) : undefined;
  const readScopeName =
    nativeScopeCaptures.length > 0 ? uniqueName("__resumeBoundaryReadScope", names) : undefined;
  const structuralSiteAccessorsName =
    siteCaptureIds.size > 0 || nativeScopeCaptures.length > 0
      ? uniqueName("__resumeBoundarySiteAccessors", names)
      : undefined;
  const nativeFactories = new Map<string, GeneratedNode>();
  const nativeFactoryDeclarations: GeneratedNode[] = [];
  const writerOptions: IndexedGeneratedOptions = {
    ...options,
    ownerName,
    asyncBody: containsBoundaryAwait(sourceValues) || containsBoundaryAwait(reconstructions),
    resumeContinuation: false,
    resumeContext: undefined,
    bindingAliases: aliases,
    bindingCells: cells,
    nativeFactories,
    nativeFactoryDeclarations,
    ...(nativeScopeIds.size === 0
      ? {}
      : {
          captureScope: nativeScopeIds,
          captureScopeName: readScopeName,
        }),
    ...(structuralSiteAccessorsName === undefined || options.structuralSiteFrameName === undefined
      ? {}
      : {
          structuralSiteNativeScopeName: structuralSiteAccessorsName,
          structuralSiteClaimCallbacks: true,
        }),
  };
  const runtime = optionsRuntime(options);
  const sourceOwner = runtimeOwner(options, child.span);
  const resumeRecord =
    options.resumeRecordName === undefined
      ? undefined
      : identifier(options.resumeRecordName, child.span, options.source);
  const readCapture = (capture: RenderCapture, cellValue: boolean): GeneratedNode => {
    if (!resumeRecord)
      throw new TypeError("A prepared async boundary capture has no original resume record");

    let value: GeneratedNode;

    if (capture.sourceUseAlias === "awaited" && capture.sourceUseId) {
      value = call(
        runtime,
        "readResumeCapture",
        [sourceOwner, resumeRecord, literal(capture.id, child.span, options.source)],
        child.span,
        options.source,
      );
    } else if (capture.sourceUseId && options.resumePreparedSourcesName) {
      value = resumeSourceCacheGetExpression(
        capture.sourceUseId,
        options.resumePreparedSourcesName,
        child.span,
        options.source,
      );
    } else {
      value = call(
        runtime,
        capture.mutable ? "readResumeCell" : "readResumeCapture",
        [sourceOwner, resumeRecord, literal(capture.id, child.span, options.source)],
        child.span,
        options.source,
      );
    }

    return cellValue && capture.mutable
      ? member(value, "value", child.span, options.source)
      : value;
  };
  const captureDeclarations = continuationCaptures.map((capture) =>
    constant(captureAliases.get(capture.id)!, readCapture(capture, false), writerOptions),
  );
  const accessorIds = new Set(siteCaptureIds);

  for (const capture of nativeScopeCaptures) accessorIds.add(capture.bindingId);
  const accessorProperties: GeneratedNode[] = [];

  for (const bindingId of accessorIds) {
    const capture = captureById.get(bindingId);
    const captureAlias = captureAliases.get(bindingId);
    const reconstructionAlias = reconstructionAliases.get(bindingId);
    const fallback =
      capture?.mutable && captureAlias
        ? arrow(
            [],
            member(
              identifier(captureAlias, child.span, options.source),
              "value",
              child.span,
              options.source,
            ),
            child.span,
            options.source,
          )
        : reconstructionAlias
          ? arrow(
              [],
              identifier(reconstructionAlias, child.span, options.source),
              child.span,
              options.source,
            )
          : captureAlias
            ? arrow(
                [],
                identifier(captureAlias, child.span, options.source),
                child.span,
                options.source,
              )
            : capture
              ? arrow([], readCapture(capture, true), child.span, options.source)
              : undefined;
    const nativeAccessor =
      nativeScopeMapName && nativeScopeIds.has(bindingId)
        ? {
            type: "MemberExpression",
            object: identifier(nativeScopeMapName, child.span, options.source),
            property: literal(bindingId, child.span, options.source),
            computed: true,
            optional: false,
            ...loc(child.span, options.source),
          }
        : undefined;
    const value =
      nativeAccessor && fallback
        ? {
            type: "LogicalExpression",
            operator: "??",
            left: nativeAccessor,
            right: fallback,
            ...loc(child.span, options.source),
          }
        : (nativeAccessor ?? fallback);

    if (value) accessorProperties.push(ownProperty(bindingId, value, child.span, options.source));
  }

  const nativeScopeDeclaration =
    nativeScopeMapName && options.resumeNativeScopeGetterName
      ? constant(
          nativeScopeMapName,
          invoke(
            identifier(options.resumeNativeScopeGetterName, child.span, options.source),
            [],
            child.span,
            options.source,
          ),
          writerOptions,
        )
      : undefined;
  const readScopeDeclaration =
    readScopeName && nativeScopeMapName
      ? constant(
          readScopeName,
          object(
            nativeScopeCaptures.map((capture) =>
              ownProperty(
                capture.name,
                {
                  type: "MemberExpression",
                  object: identifier(
                    structuralSiteAccessorsName ?? nativeScopeMapName,
                    child.span,
                    options.source,
                  ),
                  property: literal(capture.bindingId, child.span, options.source),
                  computed: true,
                  optional: false,
                  ...loc(child.span, options.source),
                },
                child.span,
                options.source,
              ),
            ),
            child.span,
            options.source,
          ),
          writerOptions,
        )
      : undefined;
  const accessorMapDeclaration =
    structuralSiteAccessorsName !== undefined
      ? constant(
          structuralSiteAccessorsName,
          object(accessorProperties, child.span, options.source),
          writerOptions,
        )
      : undefined;
  const declarations: GeneratedNode[] = [];

  for (const reconstruction of reconstructions) {
    const name = reconstructionAliases.get(reconstruction.binding.id)!;

    if (reconstruction.sourceUseId && options.resumePreparedSourcesName) {
      declarations.push(
        constant(
          name,
          resumeSourceCacheGetExpression(
            reconstruction.sourceUseId,
            options.resumePreparedSourcesName,
            child.span,
            options.source,
          ),
          writerOptions,
        ),
      );
    } else if (
      preparedFunctionBindingIds.has(reconstruction.binding.id) &&
      options.resumePreparedSourcesName &&
      options.resumeFunctionCacheKeyName
    ) {
      declarations.push(
        constant(
          name,
          call(
            call(
              identifier(options.resumePreparedSourcesName, child.span, options.source),
              "get",
              [identifier(options.resumeFunctionCacheKeyName, child.span, options.source)],
              child.span,
              options.source,
            ),
            "get",
            [literal(reconstruction.binding.id, child.span, options.source)],
            child.span,
            options.source,
          ),
          writerOptions,
        ),
      );
    } else if (reconstruction.declaration) {
      const generated = generateFunction(
        reconstruction.declaration,
        writerOptions.renderTarget === "resume"
          ? { ...writerOptions, resumeDeferredCallback: true }
          : writerOptions,
        runtime,
        false,
        name,
      );

      declarations.push(
        generated.type === "FunctionDeclaration"
          ? {
              ...generated,
              id: identifier(name, child.span, options.source),
            }
          : generated,
      );
    } else if (reconstruction.expression) {
      const initializer = isCanonicalChild(reconstruction.expression)
        ? generateChild(reconstruction.expression, writerOptions, owner)
        : generateExpression(reconstruction.expression, writerOptions);

      declarations.push(constant(name, initializer, writerOptions));
    }
  }

  const rendered =
    kind === "loading"
      ? fallback && fallback.kind === "fallback"
        ? generateChild(fallback.child, writerOptions, owner)
        : literal(null, child.span, options.source)
      : content && content.kind === "children"
        ? array(
            content.children.map((item) => generateChild(item, writerOptions, owner)),
            child.span,
            options.source,
          )
        : literal(null, child.span, options.source);
  const body: GeneratedNode[] = [
    ...(nativeScopeDeclaration ? [nativeScopeDeclaration] : []),
    ...captureDeclarations,
    ...(readScopeDeclaration ? [readScopeDeclaration] : []),
    ...(accessorMapDeclaration ? [accessorMapDeclaration] : []),
    ...nativeFactoryDeclarations,
    ...declarations,
    returnStatement(rendered, child.span, options.source),
  ];

  if (!writerOptions.asyncBody)
    return arrow(
      [owner],
      { type: "BlockStatement", body, ...loc(child.span, options.source) },
      child.span,
      options.source,
    );

  return arrow(
    [owner],
    call(
      optionsRuntime(options),
      "runAsyncBody",
      [
        owner,
        {
          type: "FunctionExpression",
          id: null,
          generator: true,
          async: false,
          expression: false,
          params: [],
          body: { type: "BlockStatement", body, ...loc(child.span, options.source) },
          ...loc(child.span, options.source),
        },
      ],
      child.span,
      options.source,
    ),
    child.span,
    options.source,
  );
}
function resumeBoundaryReconstructions(
  values: readonly unknown[],
  reconstructions: readonly AnalyzedRenderContinuation["reconstructions"][number][],
): AnalyzedRenderContinuation["reconstructions"][number][] {
  const byBinding = new Map(reconstructions.map((item) => [item.binding.id, item] as const));
  const selected = new Set<string>();
  const visited = new Set<object>();
  const pending = [...values];

  while (pending.length) {
    const value = pending.pop();

    if (Array.isArray(value)) {
      pending.push(...value);
      continue;
    }

    if (typeof value !== "object" || value === null || visited.has(value)) continue;

    visited.add(value);
    const record = value as Record<string, unknown>;

    if (record.kind === "identifier" && typeof record.referenceId === "string") {
      const reconstruction = byBinding.get(record.referenceId);

      if (reconstruction && !selected.has(record.referenceId)) {
        selected.add(record.referenceId);
        pending.push(reconstruction.declaration ?? reconstruction.expression);
      }
    }

    for (const [key, item] of Object.entries(record))
      if (key !== "span" && key !== "diagnostics") pending.push(item);
  }

  return reconstructions.filter((item) => selected.has(item.binding.id));
}

function containsBoundaryAwait(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsBoundaryAwait);

  if (typeof value !== "object" || value === null) return false;

  const record = value as Record<string, unknown>;

  if (record.kind === "await-child" || record.kind === "await") return true;

  if (["arrow", "function", "function-expression"].includes(String(record.kind))) return false;

  return Object.entries(record).some(
    ([key, item]) => key !== "span" && key !== "diagnostics" && containsBoundaryAwait(item),
  );
}

function generateChild(
  child: CanonicalChild,
  options: IndexedGeneratedOptions,
  owner: GeneratedNode,
): GeneratedNode {
  if (child.kind === "fragment")
    return array(
      child.children.map((item) => generateChild(item, options, owner)),
      child.span,
      options.source,
    );

  if (child.kind === "text")
    return call(
      optionsRuntime(options),
      options.renderTarget ? "keyedText" : "text",
      [
        owner,
        ...(options.renderTarget ? [literal(child.occurrence, child.span, options.source)] : []),
        compatibleReader(
          child,
          arrow([], literal(child.value, child.span, options.source), child.span, options.source),
          options,
        ),
      ],
      child.span,
      options.source,
    );

  if (child.kind === "dynamic-child")
    return call(
      optionsRuntime(options),
      options.renderTarget ? "keyedChild" : "child",
      [
        owner,
        ...(options.renderTarget ? [literal(child.occurrence, child.span, options.source)] : []),
        compatibleReader(
          child,
          arrow([], generateExpression(child.expression, options), child.span, options.source),
          options,
        ),
      ],
      child.span,
      options.source,
    );

  if (
    child.kind === "component" &&
    isAsyncBoundaryReference(child.reference, options.asyncBoundaryBindings)
  )
    return generateAsyncBoundary(child, options, owner);

  if (child.kind === "component" && options.resumeContinuation) {
    const inputs = componentResumeChildren(child).map((input) =>
      generateChild(input, options, owner),
    );
    const claim = call(
      optionsRuntime(options),
      "claimComponentSlot",
      [owner, literal(`component:${child.occurrence}`, child.span, options.source)],
      child.span,
      options.source,
    );

    return inputs.length
      ? {
          type: "SequenceExpression",
          expressions: [...inputs, claim],
          ...loc(child.span, options.source),
        }
      : claim;
  }

  if (child.kind === "component")
    return call(
      optionsRuntime(options),
      "component",
      [
        owner,
        generateExpression(child.reference, options),
        componentProps(child.props, options, owner),
        ...(options.renderTarget
          ? [literal(`component:${child.occurrence}`, child.span, options.source)]
          : []),
      ],
      child.span,
      options.source,
    );

  if (child.kind === "raw-html") {
    const rawOwner = identifier(
      uniqueName("rawOwner", collectResumeNames(child.host)),
      child.span,
      options.source,
    );
    const host = child.host
      ? arrow(
          [rawOwner],
          generateChild(child.host, options, rawOwner),
          child.host.span,
          options.source,
        )
      : literal(null, child.span, options.source);
    const args: GeneratedNode[] = [
      owner,
      literal(`raw:${child.occurrence}`, child.span, options.source),
      arrow([], generateExpression(child.html, options), child.span, options.source),
      host,
    ];

    if (child.host) {
      args.push(literal(child.host.tag, child.host.span, options.source));

      if (child.host.namespace !== "html")
        args.push(
          literal(
            child.host.namespace === "svg"
              ? "http://www.w3.org/2000/svg"
              : "http://www.w3.org/1998/Math/MathML",
            child.host.span,
            options.source,
          ),
        );
    } else if (options.nativeContextTag) {
      args.push(literal(options.nativeContextTag, child.span, options.source));

      if (options.nativeContextNamespace)
        args.push(literal(options.nativeContextNamespace, child.span, options.source));
    }

    return call(optionsRuntime(options), "rawHTML", args, child.span, options.source);
  }

  if (child.kind === "await-child") {
    if (options.resumeContinuation)
      return call(
        optionsRuntime(options),
        "component",
        [
          owner,
          generateExpression(child.reference, options),
          componentProps(child.props, options, owner),
        ],
        child.span,
        options.source,
      );

    const awaited = call(
      optionsRuntime(options),
      "awaitComponent",
      [
        owner,
        generateExpression(child.reference, options),
        componentProps(child.props, options, owner),
        literal(`await:${child.occurrence}`, child.span, options.source),
      ],
      child.span,
      options.source,
    );

    return options.asyncBody
      ? {
          type: "YieldExpression",
          argument: awaited,
          delegate: false,
          ...loc(child.span, options.source),
        }
      : { type: "AwaitExpression", argument: awaited, ...loc(child.span, options.source) };
  }

  if (child.kind === "list") {
    const structural = generateStructuralList(child, options, owner);

    if (structural) return structural;
    const ownBindingIds = new Set(patternBindingIds(child.parameter));
    const captures = child.captures;
    const keyOptions = options.captureScope
      ? {
          ...options,
          captureScope: new Set(
            [...options.captureScope].filter((bindingId) => !ownBindingIds.has(bindingId)),
          ),
        }
      : options;
    const factoryName = nativeFactoryFor(child.body, options, `list_${child.occurrence}`, captures);
    const mapped = {
      type: "ArrowFunctionExpression",
      id: null,
      generator: false,
      async: false,
      expression: true,
      params: [generatePattern(child.parameter, options)],
      body: call(
        optionsRuntime(options),
        "nativeItem",
        [
          identifier(factoryName, child.span, options.source),
          object(
            captures.map((capture) =>
              property(
                capture.name,
                ownBindingIds.has(capture.bindingId)
                  ? identifier(capture.name, child.parameter.span, options.source)
                  : generateExpression(
                      {
                        kind: "identifier",
                        name: capture.name,
                        referenceId: capture.bindingId,
                        span: child.parameter.span,
                      },
                      options,
                    ),
                child.span,
                options.source,
              ),
            ),
            child.span,
            options.source,
          ),
          literal(`list:${child.occurrence}`, child.span, options.source),
          generateExpression(child.key, keyOptions),
        ],
        child.span,
        options.source,
      ),
      ...loc(child.span, options.source),
    };

    return call(
      optionsRuntime(options),
      "region",
      [
        owner,
        literal(`list:${child.occurrence}`, child.span, options.source),
        arrow(
          [],
          {
            type: "CallExpression",
            callee: {
              type: "MemberExpression",
              object: generateExpression(child.collection, options),
              property: identifier("map", child.span, options.source),
              computed: false,
              optional: false,
              ...loc(child.span, options.source),
            },
            arguments: [mapped],
            optional: false,
            ...loc(child.span, options.source),
          },
          child.span,
          options.source,
        ),
      ],
      child.span,
      options.source,
    );
  }

  if (child.kind === "conditional") {
    const structural = generateStructuralConditional(child, options, owner);

    if (structural) return structural;
    const branch = (
      value: CanonicalChild | null,
      arm: "consequent" | "alternate",
    ): GeneratedNode =>
      value && value.kind === "component"
        ? call(
            optionsRuntime(options),
            "componentItem",
            [
              generateExpression(value.reference, options),
              componentProps(value.props, options, owner),
              literal(`conditional:${child.occurrence}`, child.span, options.source),
            ],
            value.span,
            options.source,
          )
        : value
          ? call(
              optionsRuntime(options),
              "nativeItem",
              [
                identifier(
                  nativeFactoryFor(
                    value,
                    options,
                    `conditional_${child.occurrence}_${arm}`,
                    child.captures,
                  ),
                  value.span,
                  options.source,
                ),
                object(
                  child.captures.map((capture) =>
                    property(
                      capture.name,
                      generateExpression(
                        {
                          kind: "identifier",
                          name: capture.name,
                          referenceId: capture.bindingId,
                          span: value.span,
                        },
                        options,
                      ),
                      value.span,
                      options.source,
                    ),
                  ),
                  value.span,
                  options.source,
                ),
                literal(`conditional:${child.occurrence}`, value.span, options.source),
              ],
              value.span,
              options.source,
            )
          : literal(null, child.span, options.source);

    return call(
      optionsRuntime(options),
      "region",
      [
        owner,
        literal(`conditional:${child.occurrence}`, child.span, options.source),
        arrow(
          [],
          {
            type: "ConditionalExpression",
            test: generateExpression(child.test, options),
            consequent: branch(child.consequent, "consequent"),
            alternate: branch(child.alternate, "alternate"),
            ...loc(child.span, options.source),
          },
          child.span,
          options.source,
        ),
      ],
      child.span,
      options.source,
    );
  }

  if (child.kind === "element" && child.namespace === "html" && child.tag.toLowerCase() === "table")
    return generateTableElement(child, options, owner);

  if (child.kind === "element" && child.contentMode === "scalar-text")
    return generateScalarTextElement(child, options, owner);

  const props = child.attributes.length
    ? object(
        child.attributes.map((attribute) => attributeDescriptor(attribute, options)),
        child.span,
        options.source,
      )
    : object([], child.span, options.source);
  const childOptions: IndexedGeneratedOptions = {
    ...options,
    nativeContextTag: child.tag,
    nativeContextNamespace:
      child.namespace === "terminal"
        ? undefined
        : child.namespace === "svg"
          ? "http://www.w3.org/2000/svg"
          : child.namespace === "mathml"
            ? "http://www.w3.org/1998/Math/MathML"
            : "http://www.w3.org/1999/xhtml",
  };

  if (child.namespace === "html" && child.tag.toLowerCase() === "template") {
    const content: CanonicalFragment = {
      kind: "fragment",
      occurrence: child.occurrence,
      children: child.children,
      span: child.span,
    };
    const factoryDeclarations: GeneratedNode[] = [];
    const factoryOptions: IndexedGeneratedOptions = {
      ...childOptions,
      nativeFactoryDeclarations: factoryDeclarations,
    };
    const factoryName = nativeFactoryFor(
      content,
      factoryOptions,
      `template_${child.occurrence}`,
      options.nativeFactoryCaptures ?? [],
    );
    const factoryScope = options.captureScope
      ? identifier(options.captureScopeName ?? "scope", child.span, options.source)
      : object([], child.span, options.source);
    const template = call(
      optionsRuntime(options),
      "templateElement",
      [
        owner,
        literal(`component:${child.occurrence}`, child.span, options.source),
        props,
        identifier(factoryName, child.span, options.source),
        factoryScope,
      ],
      child.span,
      options.source,
    );

    return invoke(
      arrow(
        [],
        {
          type: "BlockStatement",
          body: [...factoryDeclarations, returnStatement(template, child.span, options.source)],
          ...loc(child.span, options.source),
        },
        child.span,
        options.source,
      ),
      [],
      child.span,
      options.source,
    );
  }

  const children = array(
    child.children.map((item) => generateChild(item, childOptions, owner)),
    child.span,
    options.source,
  );
  const args: GeneratedNode[] = [
    owner,
    ...(options.renderTarget ? [literal(child.occurrence, child.span, options.source)] : []),
    literal(child.tag, child.span, options.source),
    props,
    children,
  ];

  if (child.namespace !== "html" && child.namespace !== "terminal")
    args.push(
      literal(
        child.namespace === "svg"
          ? "http://www.w3.org/2000/svg"
          : "http://www.w3.org/1998/Math/MathML",
        child.span,
        options.source,
      ),
    );

  return call(
    optionsRuntime(options),
    options.renderTarget ? "keyedElement" : "element",
    args,
    child.span,
    options.source,
  );
}

function generateTableElement(
  child: CanonicalElement,
  options: IndexedGeneratedOptions,
  owner: GeneratedNode,
): GeneratedNode {
  const props = child.attributes.length
    ? object(
        child.attributes.map((attribute) => attributeDescriptor(attribute, options)),
        child.span,
        options.source,
      )
    : object([], child.span, options.source);
  const childOptions: IndexedGeneratedOptions = {
    ...options,
    nativeContextTag: child.tag,
    nativeContextNamespace: "http://www.w3.org/1999/xhtml",
  };
  const children = array(
    child.children.map((item) => generateChild(item, childOptions, owner)),
    child.span,
    options.source,
  );
  const impliedTbodyRanges = array(
    (child.impliedTbodyRanges ?? []).map((range) =>
      object(
        [
          property(
            "start",
            literal(range.start, child.span, options.source),
            child.span,
            options.source,
          ),
          property(
            "end",
            literal(range.end, child.span, options.source),
            child.span,
            options.source,
          ),
        ],
        child.span,
        options.source,
      ),
    ),
    child.span,
    options.source,
  );
  const args: GeneratedNode[] = [
    owner,
    props,
    children,
    impliedTbodyRanges,
    ...(options.renderTarget ? [literal(child.occurrence, child.span, options.source)] : []),
  ];

  return call(optionsRuntime(options), "tableElement", args, child.span, options.source);
}

function generateScalarTextElement(
  child: CanonicalElement,
  options: IndexedGeneratedOptions,
  owner: GeneratedNode,
): GeneratedNode {
  const props = child.attributes.length
    ? object(
        child.attributes.map((attribute) => attributeDescriptor(attribute, options)),
        child.span,
        options.source,
      )
    : object([], child.span, options.source);
  const readParts = arrow(
    [],
    array(scalarTextParts(child.children, options), child.span, options.source),
    child.span,
    options.source,
  );
  const args: GeneratedNode[] = [
    owner,
    literal(child.tag, child.span, options.source),
    props,
    readParts,
    ...(options.renderTarget ? [literal(child.occurrence, child.span, options.source)] : []),
  ];

  return call(optionsRuntime(options), "scalarElement", args, child.span, options.source);
}

function scalarTextParts(
  children: readonly CanonicalChild[],
  options: IndexedGeneratedOptions,
): GeneratedNode[] {
  return children.flatMap((child) => {
    if (child.kind === "fragment") return scalarTextParts(child.children, options);

    if (child.kind !== "text" && child.kind !== "dynamic-child")
      throw new Error("Invalid canonical child in an HTML scalar text context");

    const read =
      child.kind === "text"
        ? arrow([], literal(child.value, child.span, options.source), child.span, options.source)
        : arrow([], generateExpression(child.expression, options), child.span, options.source);

    return [
      call(
        optionsRuntime(options),
        "dynamic",
        [compatibleReader(child, read, options)],
        child.span,
        options.source,
      ),
    ];
  });
}

function componentProps(
  props: readonly import("./ir.ts").CanonicalComponentProp[],
  options: IndexedGeneratedOptions,
  owner: GeneratedNode,
): GeneratedNode {
  return object(
    props.map((prop) =>
      prop.kind === "children"
        ? property(
            "children",
            call(
              optionsRuntime(options),
              "dynamic",
              [
                arrow(
                  [],
                  array(
                    prop.children.map((child) => generateChild(child, options, owner)),
                    prop.span,
                    options.source,
                  ),
                  prop.span,
                  options.source,
                ),
              ],
              prop.span,
              options.source,
            ),
            prop.span,
            options.source,
          )
        : prop.kind === "fallback"
          ? property(
              "fallback",
              generateChild(prop.child, options, owner),
              prop.span,
              options.source,
            )
          : prop.kind === "rendered"
            ? ownProperty(
                prop.name,
                call(
                  optionsRuntime(options),
                  "dynamic",
                  [arrow([], generateChild(prop.child, options, owner), prop.span, options.source)],
                  prop.span,
                  options.source,
                ),
                prop.span,
                options.source,
              )
            : ownProperty(
                prop.name,
                prop.lazy
                  ? call(
                      optionsRuntime(options),
                      "dynamic",
                      [
                        arrow(
                          [],
                          generateExpression(prop.expression, options),
                          prop.span,
                          options.source,
                        ),
                      ],
                      prop.span,
                      options.source,
                    )
                  : generateExpression(prop.expression, options),
                prop.span,
                options.source,
              ),
    ),
    emptySpan(),
    options.source,
  );
}

function attributeDescriptor(
  attribute: CanonicalAttribute,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  if (attribute.kind === "static")
    return property(
      attribute.name,
      literal(attribute.value, attribute.span, options.source),
      attribute.span,
      options.source,
    );

  if (attribute.kind === "event") {
    const slot = options.compatibleComponent?.handlers.get(attribute);
    const isInlineFunction =
      attribute.expression.kind === "arrow" || attribute.expression.kind === "function-expression";
    const expressionOptions =
      isInlineFunction && options.functionCreationComponentSource
        ? {
            ...options,
            functionCreationRole: options.compatibleBinding
              ? ("rebind-result" as const)
              : ("component-inline" as const),
            functionCreationNameContext: {
              kind: "inferred" as const,
              name: `on:${attribute.name}`,
            },
          }
        : options;
    const expression = generateExpression(attribute.expression, expressionOptions);
    const read = arrow([], expression, attribute.span, options.source);

    if (slot && options.compatibleBinding) options.compatibleCallbacks?.handlers.set(slot, read);

    const initial = identifier(
      uniqueName("__compatibleInitialHandler", collectResumeNames(attribute.expression)),
      attribute.span,
      options.source,
    );
    const forwarding = {
      type: "CallExpression",
      callee: arrow(
        [initial],
        call(
          optionsRuntime(options),
          "compatibleHandler",
          [
            runtimeOwner(options, attribute.span),
            literal(slot ?? "", attribute.span, options.source),
            arrow([], initial, attribute.span, options.source),
          ],
          attribute.span,
          options.source,
        ),
        attribute.span,
        options.source,
      ),
      arguments: [expression],
      optional: false,
    };

    return property(
      `on:${attribute.name}`,
      slot && !options.compatibleBinding ? forwarding : expression,
      attribute.span,
      options.source,
    );
  }

  if (attribute.mode === "binding")
    return property(
      attribute.name,
      generateExpression(attribute.expression, options),
      attribute.span,
      options.source,
    );

  return property(
    attribute.name,
    call(
      optionsRuntime(options),
      "dynamic",
      [
        compatibleReader(
          attribute,
          arrow(
            [],
            generateExpression(attribute.expression, options),
            attribute.span,
            options.source,
          ),
          options,
        ),
      ],
      attribute.span,
      options.source,
    ),
    attribute.span,
    options.source,
  );
}

function generateQualifiedNativeUseCall(
  expression: Extract<CanonicalExpression, { readonly kind: "call" }>,
  options: IndexedGeneratedOptions,
): GeneratedNode | undefined {
  const context = options.nativeUseContext;
  const target = context?.callTargets.get(expression);

  if (!context || !target || !context.requiredCallables.has(target)) return undefined;
  const caller = options.nativeUseCallableSource;

  if (
    !caller ||
    !context.requiredCallables.has(caller) ||
    !options.nativeUseSpanName ||
    context.preBodyCalls.has(expression)
  ) {
    context.unprovedReasons.add(
      "A qualified native-use child call has no live generated parent span at its call site.",
    );
    return undefined;
  }

  if (
    expression.optional ||
    expression.callee.kind !== "identifier" ||
    expression.arguments.some((argument) => argument.kind === "spread") ||
    expression.callee.name === "eval"
  ) {
    context.unprovedReasons.add(
      "A qualified native-use child call changes optional, spread, direct-eval, or non-identifier call semantics.",
    );
    return undefined;
  }

  const binding = [...(options.compatibleAnalysis?.bindings.values() ?? [])].find(
    (candidate) => candidate.declaration === target || candidate.initializer === target,
  );
  const suggestedName = binding
    ? (options.bindingAliases?.get(binding.id) ?? binding.name)
    : (target as { readonly name?: unknown }).name;
  const calleeName = nativeUseCallableNameFor(
    target,
    options,
    typeof suggestedName === "string" ? suggestedName : undefined,
  );
  const callerName = options.nativeUseCallableName;

  if (!calleeName || !callerName) {
    context.unprovedReasons.add(
      "A qualified native-use child call has no exact generated callee identifier.",
    );
    return undefined;
  }

  const targetSpan = (target as { readonly span?: SourceSpan }).span;
  const callerSpan = (caller as { readonly span?: SourceSpan }).span;
  const validSourceSpan = (span: SourceSpan | undefined): span is SourceSpan =>
    span !== undefined &&
    Number.isSafeInteger(span.start) &&
    Number.isSafeInteger(span.end) &&
    span.start >= 0 &&
    span.end >= span.start;

  if (!validSourceSpan(targetSpan) || !validSourceSpan(callerSpan)) {
    context.unprovedReasons.add(
      "A qualified native-use child call has no exact callable source spans.",
    );
    return undefined;
  }

  const edgeId = context.assetAttemptId
    ? managedNativeUseSiteIdForSourceSite(
        context.filename,
        expression.span,
        `qualified-child:${calleeName}:${targetSpan.start}:${targetSpan.end}`,
        context.assetAttemptId,
      )
    : undefined;

  if (!edgeId) {
    context.unprovedReasons.add(
      "A qualified native-use child call has no attempt-scoped source identity.",
    );
    return undefined;
  }

  const names = options.generatedNames ?? collectNames(expression);
  const edgeName = uniqueName("__hesperiaQualifiedUseEdge", names);
  const pendingName = uniqueName("__hesperiaPendingChildUse", names);
  const calleeArgumentName = uniqueName("__hesperiaQualifiedCallee", names);
  const argumentNames = expression.arguments.map(() =>
    uniqueName("__hesperiaQualifiedArgument", names),
  );
  const port = identifier(context.portName, expression.span, options.source);
  const parentSpan = identifier(options.nativeUseSpanName, expression.span, options.source);
  const calleeArgument = identifier(calleeArgumentName, expression.span, options.source);
  const pending = identifier(pendingName, expression.span, options.source);
  const marker = constant(edgeName, literal(edgeId, expression.span, options.source), options);
  const pendingDeclaration = constant(
    pendingName,
    call(port, "enter", [parentSpan, calleeArgument], expression.span, options.source),
    options,
  );
  const argumentNodes = expression.arguments.map((argument) => generateArgument(argument, options));
  const invocation: GeneratedNode = {
    type: "CallExpression",
    callee: calleeArgument,
    arguments: argumentNames.map((name) => identifier(name, expression.span, options.source)),
    optional: false,
    ...loc(expression.span, options.source),
  };
  const leave = call(port, "leave", [pending], expression.span, options.source);
  const protectedLeave: GeneratedNode = {
    type: "TryStatement",
    block: {
      type: "BlockStatement",
      body: [
        { type: "ExpressionStatement", expression: leave, ...loc(expression.span, options.source) },
      ],
      ...loc(expression.span, options.source),
    },
    handler: {
      type: "CatchClause",
      param: null,
      body: { type: "BlockStatement", body: [], ...loc(expression.span, options.source) },
      ...loc(expression.span, options.source),
    },
    finalizer: null,
    ...loc(expression.span, options.source),
  };
  const childCall: GeneratedNode = {
    type: "TryStatement",
    block: {
      type: "BlockStatement",
      body: [returnStatement(invocation, expression.span, options.source)],
      ...loc(expression.span, options.source),
    },
    handler: null,
    finalizer: {
      type: "BlockStatement",
      body: [protectedLeave],
      ...loc(expression.span, options.source),
    },
    ...loc(expression.span, options.source),
  };
  const wrapper: GeneratedNode = {
    type: "CallExpression",
    callee: arrow(
      [
        calleeArgument,
        ...argumentNames.map((name) => identifier(name, expression.span, options.source)),
      ],
      {
        type: "BlockStatement",
        body: [marker, pendingDeclaration, childCall],
        ...loc(expression.span, options.source),
      },
      expression.span,
      options.source,
    ),
    arguments: [generateExpression(expression.callee, options), ...argumentNodes],
    optional: false,
    ...loc(expression.span, options.source),
  };

  context.qualifiedCalls.push(
    Object.freeze({
      actualCall: expression,
      actualCaller: caller,
      actualCallee: target,
      actualGeneratedWrapper: wrapper,
      edgeId,
      portName: context.portName,
      parentSpanName: options.nativeUseSpanName,
      callerName,
      calleeName,
      callSpan: Object.freeze({ ...expression.span }),
      callerSpan: Object.freeze({ ...callerSpan }),
      calleeSpan: Object.freeze({ ...targetSpan }),
      receiverKind: "none" as const,
    }),
  );
  return wrapper;
}

interface GeneratedResumeChainStep {
  readonly kind: "member" | "call";
  readonly expression: Extract<CanonicalExpression, { kind: "member" | "call" }>;
}

interface GeneratedResumeChainPath {
  readonly base: CanonicalExpression;
  readonly steps: readonly GeneratedResumeChainStep[];
  readonly foundTarget: boolean;
}

type ResumeSourceCallMode = "record" | "prepare" | "cached" | "graph" | undefined;

function resumeSourceUseForCall(
  expression: Extract<CanonicalExpression, { kind: "call" }>,
  options: IndexedGeneratedOptions,
): RenderSourceUse | undefined {
  const use =
    options.renderComponent?.sourceUseSites.get(expression) ??
    options.renderAnalysis?.sourceUseSites.get(expression);

  return use && !("resolution" in use) ? use : undefined;
}

function resumeSourceCallMode(
  expression: Extract<CanonicalExpression, { kind: "call" }>,
  use: RenderSourceUse | undefined,
  options: IndexedGeneratedOptions,
): ResumeSourceCallMode {
  if (!use) return;

  if (
    use.kind === "graph" &&
    (options.renderTarget === "server" || options.renderTarget === "resume") &&
    options.renderAnalysis?.graphCalls.has(expression)
  )
    return "graph";

  if (use.kind === "graph") return;
  if (options.renderTarget === "server" && !options.resumeContinuation) return "record";

  if (options.renderTarget === "resume" && options.resumeDeferredCallback && options.ownerName)
    return "record";

  if (options.renderTarget === "resume" && options.resumePreparingSourceFactoryIds?.has(use.id))
    return "prepare";

  if (options.renderTarget === "resume" && options.resumePreparedSourcesName) return "cached";
  return;
}

function resumeChainPath(
  root: CanonicalExpression,
  target: Extract<CanonicalExpression, { kind: "call" }> | undefined,
  options: IndexedGeneratedOptions,
  stopAtTarget: boolean,
): GeneratedResumeChainPath {
  const walk = (expression: CanonicalExpression, isRoot: boolean): GeneratedResumeChainPath => {
    if (!isRoot && options.optionalChainFacts?.roots.has(expression))
      return { base: expression, steps: [], foundTarget: false };

    if (expression.kind === "member") {
      const child = walk(expression.object, false);

      return {
        base: child.base,
        steps: [...child.steps, { kind: "member", expression }],
        foundTarget: child.foundTarget,
      };
    }

    if (expression.kind === "call") {
      const child = walk(expression.callee, false);
      const isTarget = expression === target;

      if (stopAtTarget && child.foundTarget) return child;
      return {
        base: child.base,
        steps: [...child.steps, { kind: "call", expression }],
        foundTarget: child.foundTarget || isTarget,
      };
    }

    return { base: expression, steps: [], foundTarget: false };
  };

  return walk(root, true);
}

function sourceUseIdsInExpression(
  value: unknown,
  options: IndexedGeneratedOptions,
  result = new Set<string>(),
): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) sourceUseIdsInExpression(item, options, result);
    return result;
  }

  if (!isRecord(value) || isFunction(value)) return result;

  if (value.kind === "call") {
    const use = resumeSourceUseForCall(
      value as unknown as Extract<CanonicalExpression, { kind: "call" }>,
      options,
    );

    if (use) result.add(use.id);
  }

  for (const [key, child] of Object.entries(value))
    if (key !== "span" && key !== "diagnostics") sourceUseIdsInExpression(child, options, result);

  return result;
}

function skippedResumeSourceUseIds(
  steps: readonly GeneratedResumeChainStep[],
  stepIndex: number,
  options: IndexedGeneratedOptions,
): Set<string> {
  const result = new Set<string>();
  const addExpression = (value: unknown): void => {
    for (const useId of sourceUseIdsInExpression(value, options)) result.add(useId);
  };

  const current = steps[stepIndex];

  if (current?.kind === "member") {
    const memberExpression = current.expression as Extract<CanonicalExpression, { kind: "member" }>;

    if (memberExpression.computed) addExpression(memberExpression.property);
  } else if (current?.kind === "call") {
    const callExpression = current.expression as Extract<CanonicalExpression, { kind: "call" }>;
    const use = resumeSourceUseForCall(callExpression, options);

    if (use) result.add(use.id);
    addExpression(callExpression.arguments);
  }

  for (let index = stepIndex + 1; index < steps.length; index++) {
    const step = steps[index]!;

    if (step.kind === "member") {
      const memberExpression = step.expression as Extract<CanonicalExpression, { kind: "member" }>;

      if (memberExpression.computed) addExpression(memberExpression.property);
    } else {
      const callExpression = step.expression as Extract<CanonicalExpression, { kind: "call" }>;
      const use = resumeSourceUseForCall(callExpression, options);

      if (use) result.add(use.id);
      addExpression(callExpression.arguments);
    }
  }

  return result;
}

function resumeSourceBranchCaptureId(continuationId: string, useId: string): string {
  const captureId = JSON.stringify(["hesperia:resume-source-branch:v1", continuationId, useId]);

  if (captureId === undefined)
    throw new TypeError("A resume source branch capture key could not be encoded");

  return captureId;
}

function resumeSourceBranchValue(
  useId: string,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  if (!options.resumeRecordName) return resumeUndefinedValue(span, options.source);
  const continuation = options.resumeContext?.continuation;

  if (!continuation)
    throw new TypeError("A resumed source branch requires its compiled continuation scope");

  const captureId = resumeSourceBranchCaptureId(continuation.id, useId);

  return call(
    optionsRuntime(options),
    "readResumeCapture",
    [
      runtimeOwner(options, span),
      identifier(options.resumeRecordName, span, options.source),
      literal(captureId, span, options.source),
    ],
    span,
    options.source,
  );
}

function markResumeSourceNoCall(
  useIds: ReadonlySet<string>,
  options: IndexedGeneratedOptions,
  names: Set<string>,
  span: SourceSpan,
): GeneratedNode[] {
  const statements: GeneratedNode[] = [];

  for (const useId of useIds) {
    statements.push(...resumeSourceBranchUpdateStatements(useId, false, options, names, span));

    if (
      options.renderTarget === "resume" &&
      options.resumePreparingSourceFactoryIds?.has(useId) &&
      options.resumePreparedSourcesName
    ) {
      const sources = identifier(options.resumePreparedSourcesName, span, options.source);
      const cached = call(
        sources,
        "has",
        [literal(useId, span, options.source)],
        span,
        options.source,
      );
      const aliases = options.resumePreparingAwaitedCaptureAliases?.get(useId) ?? [];
      const body: GeneratedNode[] = [
        {
          type: "ExpressionStatement",
          expression: call(
            sources,
            "set",
            [literal(useId, span, options.source), resumeUndefinedValue(span, options.source)],
            span,
            options.source,
          ),
          ...loc(span, options.source),
        },
      ];

      for (const alias of aliases)
        body.push({
          type: "ExpressionStatement",
          expression: {
            type: "AssignmentExpression",
            operator: "=",
            left: identifier(alias.aliasName, span, options.source),
            right: call(
              optionsRuntime(options),
              "readResumeCapture",
              [
                runtimeOwner(options, span),
                identifier(options.resumeRecordName ?? "record", span, options.source),
                literal(alias.captureId, span, options.source),
              ],
              span,
              options.source,
            ),
            ...loc(span, options.source),
          },
          ...loc(span, options.source),
        });

      statements.push({
        type: "IfStatement",
        test: {
          type: "UnaryExpression",
          operator: "!",
          prefix: true,
          argument: cached,
          ...loc(span, options.source),
        },
        consequent: { type: "BlockStatement", body, ...loc(span, options.source) },
        alternate: null,
        ...loc(span, options.source),
      });
    }
  }

  return statements;
}

function resumeUndefinedValue(span: SourceSpan, source: SourcePositions): GeneratedNode {
  return {
    type: "UnaryExpression",
    operator: "void",
    prefix: true,
    argument: literal(0, span, source),
    ...loc(span, source),
  };
}

function resumeNullishTest(
  valueName: string,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const value = identifier(valueName, span, options.source);

  return {
    type: "LogicalExpression",
    operator: "||",
    left: {
      type: "BinaryExpression",
      operator: "===",
      left: value,
      right: literal(null, span, options.source),
      ...loc(span, options.source),
    },
    right: {
      type: "BinaryExpression",
      operator: "===",
      left: identifier(valueName, span, options.source),
      right: {
        type: "UnaryExpression",
        operator: "void",
        prefix: true,
        argument: literal(0, span, options.source),
        ...loc(span, options.source),
      },
      ...loc(span, options.source),
    },
    ...loc(span, options.source),
  };
}

function generateResumeCheckedChain(
  root: CanonicalExpression,
  options: IndexedGeneratedOptions,
  target?: Extract<CanonicalExpression, { kind: "call" }>,
  stopAtTarget = false,
  returnReference = false,
): GeneratedNode {
  const span = root.span;
  const path = resumeChainPath(root, target, options, stopAtTarget);

  if (stopAtTarget && !path.foundTarget)
    throw new TypeError("A checked source call has no exact parser chain path");

  const names = collectNames(root);
  const statements: GeneratedNode[] = [];
  const preparingUseId =
    options.renderTarget === "resume" ? options.preparedSourceFactoryUseId : undefined;
  const candidateQueryCallStep =
    preparingUseId && options.resumeContext?.continuation !== undefined
      ? path.steps.find((step) => {
          if (step.kind !== "call") return false;
          const use = resumeSourceUseForCall(
            step.expression as Extract<CanonicalExpression, { kind: "call" }>,
            options,
          );

          return use?.id === preparingUseId && use.kind === "query";
        })
      : undefined;
  const candidateQueryCall =
    candidateQueryCallStep?.kind === "call"
      ? (candidateQueryCallStep.expression as Extract<CanonicalExpression, { kind: "call" }>)
      : undefined;
  const candidateQueryMemberStep =
    path.steps.length === 2 &&
    path.steps[0]?.kind === "member" &&
    path.steps[1] === candidateQueryCallStep
      ? path.steps[0]
      : undefined;
  const candidateQueryMember =
    candidateQueryMemberStep?.kind === "member"
      ? (candidateQueryMemberStep.expression as Extract<CanonicalExpression, { kind: "member" }>)
      : undefined;
  const candidateQueryBindingId =
    path.base.kind === "identifier" ? path.base.referenceId : undefined;
  const candidateQueryImport =
    candidateQueryBindingId &&
    !options.bindingCells?.has(candidateQueryBindingId) &&
    !options.bindingAliases?.has(candidateQueryBindingId)
      ? options.clientBindings.get(candidateQueryBindingId)
      : undefined;
  const candidateQueryMemberName =
    candidateQueryMember?.property.kind === "identifier"
      ? candidateQueryMember.property.name
      : undefined;
  const candidateQueryUse = candidateQueryCall
    ? resumeSourceUseForCall(candidateQueryCall, options)
    : undefined;
  const candidateQueryOrdinaryEligible = Boolean(
    candidateQueryCall &&
    candidateQueryCallStep === path.steps[1] &&
    path.steps.length === 2 &&
    path.base.kind === "identifier" &&
    candidateQueryBindingId &&
    !options.bindingCells?.has(candidateQueryBindingId) &&
    !options.bindingAliases?.has(candidateQueryBindingId) &&
    candidateQueryImport?.kind === "import" &&
    candidateQueryImport.mode === "direct" &&
    candidateQueryMember &&
    candidateQueryMember.object === path.base &&
    !candidateQueryMember.computed &&
    !candidateQueryMember.optional &&
    typeof candidateQueryMemberName === "string" &&
    candidateQueryMemberName.length > 0 &&
    candidateQueryUse?.kind === "query" &&
    candidateQueryUse.id === preparingUseId &&
    typeof candidateQueryUse.component === "string" &&
    candidateQueryUse.component.length > 0 &&
    !candidateQueryCall.optional &&
    !options.renderComponent?.metadataSourceSites.has(candidateQueryCall),
  );
  const candidateKindName = candidateQueryCall
    ? uniqueName("__resumeSourceCandidateKind", names)
    : undefined;
  const candidateKindTest = (kind: "ordinary" | "route"): GeneratedNode => ({
    type: "BinaryExpression",
    operator: "===",
    left: identifier(candidateKindName!, span, options.source),
    right: literal(kind, span, options.source),
    ...loc(span, options.source),
  });
  const throwTypeError = (message: string, location: SourceSpan): GeneratedNode => ({
    type: "ThrowStatement",
    argument: {
      type: "NewExpression",
      callee: identifier("TypeError", location, options.source),
      arguments: [literal(message, location, options.source)],
      ...loc(location, options.source),
    },
    ...loc(location, options.source),
  });

  if (candidateQueryCall && candidateKindName) {
    statements.push(
      constant(
        candidateKindName,
        call(
          optionsRuntime(options),
          "resumeSourceCandidateKind",
          [runtimeOwner(options, span)],
          span,
          options.source,
        ),
        options,
      ),
    );
    const candidateKindIsUnknown = {
      type: "LogicalExpression",
      operator: "&&",
      left: {
        type: "BinaryExpression",
        operator: "!==",
        left: identifier(candidateKindName, span, options.source),
        right: literal("ordinary", span, options.source),
        ...loc(span, options.source),
      },
      right: {
        type: "BinaryExpression",
        operator: "!==",
        left: identifier(candidateKindName, span, options.source),
        right: literal("route", span, options.source),
        ...loc(span, options.source),
      },
      ...loc(span, options.source),
    } as GeneratedNode;

    statements.push({
      type: "IfStatement",
      test: candidateKindIsUnknown,
      consequent: {
        type: "BlockStatement",
        body: [
          throwTypeError(
            "A checked Query preparation has no active ordinary or route candidate",
            candidateQueryCall.span,
          ),
        ],
        ...loc(candidateQueryCall.span, options.source),
      },
      alternate: null,
      ...loc(candidateQueryCall.span, options.source),
    });

    if (!candidateQueryOrdinaryEligible)
      statements.push({
        type: "IfStatement",
        test: candidateKindTest("ordinary"),
        consequent: {
          type: "BlockStatement",
          body: [
            throwTypeError(
              "An ordinary Query candidate is not a direct literal imported Query call",
              candidateQueryCall.span,
            ),
          ],
          ...loc(candidateQueryCall.span, options.source),
        },
        alternate: null,
        ...loc(candidateQueryCall.span, options.source),
      });
  }

  // The source-event switch has already matched this performed projection
  // and checked its earlier base. It runs before the continuation switch.
  const performed =
    options.performedFeedProjection?.expression === root
      ? options.performedFeedProjection
      : undefined;

  if (preparingUseId && preparingUseId !== performed?.use.id) {
    const preparingIndex = path.steps.findIndex(
      (step) =>
        step.kind === "call" &&
        resumeSourceUseForCall(
          step.expression as Extract<CanonicalExpression, { kind: "call" }>,
          options,
        )?.id === preparingUseId,
    );
    const hasEarlierSourceUse =
      sourceUseIdsInExpression(path.base, options).size > 0 ||
      preparingIndex < 0 ||
      path.steps
        .slice(0, preparingIndex)
        .some((step) => sourceUseIdsInExpression(step.expression, options).size > 0);

    if (!hasEarlierSourceUse) {
      const branchName = uniqueName("__resumeSourceBranch", names);

      statements.push(
        constant(branchName, resumeSourceBranchValue(preparingUseId, span, options), options),
      );
      statements.push({
        type: "IfStatement",
        test: {
          type: "BinaryExpression",
          operator: "===",
          left: identifier(branchName, span, options.source),
          right: literal(false, span, options.source),
          ...loc(span, options.source),
        },
        consequent: {
          type: "BlockStatement",
          body: [
            ...markResumeSourceNoCall(
              skippedResumeSourceUseIds(path.steps, preparingIndex, options),
              options,
              names,
              span,
            ),
            returnReference
              ? returnStatement(
                  array(
                    [
                      resumeUndefinedValue(span, options.source),
                      resumeUndefinedValue(span, options.source),
                    ],
                    span,
                    options.source,
                  ),
                  span,
                  options.source,
                )
              : returnStatement(resumeUndefinedValue(span, options.source), span, options.source),
          ],
          ...loc(span, options.source),
        },
        alternate: null,
        ...loc(span, options.source),
      });
    }
  }

  const cachedSteps = path.steps
    .map((step, index) => ({ step, index }))
    .filter(
      ({ step }) =>
        step.kind === "call" &&
        resumeSourceCallMode(
          step.expression as Extract<CanonicalExpression, { kind: "call" }>,
          resumeSourceUseForCall(
            step.expression as Extract<CanonicalExpression, { kind: "call" }>,
            options,
          ),
          options,
        ) === "cached",
    );
  let currentName: string;
  let receiverName: string | undefined;
  let startIndex = 0;

  if (cachedSteps.length > 0) {
    for (const { step } of cachedSteps) {
      const cachedCall = step.expression as Extract<CanonicalExpression, { kind: "call" }>;
      const cachedUse = resumeSourceUseForCall(cachedCall, options);

      if (!cachedUse) throw new TypeError("A cached resume call has no exact checked use");
      if (cachedUse === performed?.baseUse) continue;
      const branchName = uniqueName("__resumeSourceBranch", names);

      statements.push(
        constant(
          branchName,
          resumeSourceBranchValue(cachedUse.id, cachedCall.span, options),
          options,
        ),
      );
      statements.push({
        type: "IfStatement",
        test: {
          type: "BinaryExpression",
          operator: "===",
          left: identifier(branchName, cachedCall.span, options.source),
          right: literal(false, cachedCall.span, options.source),
          ...loc(cachedCall.span, options.source),
        },
        consequent: {
          type: "BlockStatement",
          body: [
            returnReference
              ? returnStatement(
                  array(
                    [
                      resumeUndefinedValue(cachedCall.span, options.source),
                      resumeUndefinedValue(cachedCall.span, options.source),
                    ],
                    cachedCall.span,
                    options.source,
                  ),
                  cachedCall.span,
                  options.source,
                )
              : returnStatement(
                  resumeUndefinedValue(cachedCall.span, options.source),
                  cachedCall.span,
                  options.source,
                ),
          ],
          ...loc(cachedCall.span, options.source),
        },
        alternate: null,
        ...loc(cachedCall.span, options.source),
      });
      statements.push({
        type: "IfStatement",
        test: {
          type: "BinaryExpression",
          operator: "!==",
          left: identifier(branchName, cachedCall.span, options.source),
          right: literal(true, cachedCall.span, options.source),
          ...loc(cachedCall.span, options.source),
        },
        consequent: {
          type: "BlockStatement",
          body: [
            {
              type: "ExpressionStatement",
              expression: call(
                optionsRuntime(options),
                "readResumeSource",
                [
                  runtimeOwner(options, cachedCall.span),
                  resumeSourceUseObject(
                    cachedUse,
                    cachedCall.span,
                    options.source,
                    options.resumeSourceUseNames,
                  ),
                ],
                cachedCall.span,
                options.source,
              ),
              ...loc(cachedCall.span, options.source),
            },
          ],
          ...loc(cachedCall.span, options.source),
        },
        alternate: null,
        ...loc(cachedCall.span, options.source),
      });
    }

    const last = cachedSteps[cachedSteps.length - 1]!;
    const cachedCall = last.step.expression as Extract<CanonicalExpression, { kind: "call" }>;
    const cachedUse = resumeSourceUseForCall(cachedCall, options)!;

    currentName = uniqueName("__resumeCachedSource", names);
    statements.push(
      constant(
        currentName,
        call(
          optionsRuntime(options),
          "readResumeSource",
          [
            runtimeOwner(options, cachedCall.span),
            resumeSourceUseObject(
              cachedUse,
              cachedCall.span,
              options.source,
              options.resumeSourceUseNames,
            ),
          ],
          cachedCall.span,
          options.source,
        ),
        options,
      ),
    );

    if (options.renderComponent?.metadataSourceSites.has(cachedCall)) {
      currentName = uniqueName("__resumeMetadataResult", names);
      statements.push(
        constant(currentName, resumeUndefinedValue(cachedCall.span, options.source), options),
      );
    }

    startIndex = last.index + 1;
  } else {
    if (path.base.kind === "super")
      throw new TypeError("A checked source chain cannot relocate a super reference");

    if (containsResumeSuspension(path.base))
      return invoke(
        arrow(
          [],
          {
            type: "BlockStatement",
            body: [
              {
                type: "ThrowStatement",
                argument: {
                  type: "NewExpression",
                  callee: identifier("TypeError", span, options.source),
                  arguments: [
                    literal(
                      "Checked source chain callee/base suspension is unsupported",
                      span,
                      options.source,
                    ),
                  ],
                  ...loc(span, options.source),
                },
                ...loc(span, options.source),
              },
            ],
            ...loc(span, options.source),
          },
          span,
          options.source,
        ),
        [],
        span,
        options.source,
      );

    const baseName = uniqueName("__resumeChainBase", names);
    const referenceBase =
      path.steps[0]?.kind === "call" &&
      path.base.kind === "member" &&
      options.optionalChainFacts?.roots.has(path.base);

    if (referenceBase) {
      statements.push(
        constant(
          baseName,
          generateResumeCheckedChain(path.base, options, undefined, false, true),
          options,
        ),
      );
      const calleeName = uniqueName("__resumeChainReferenceValue", names);
      const receiver = uniqueName("__resumeChainReferenceThis", names);

      statements.push(
        constant(
          calleeName,
          {
            type: "MemberExpression",
            object: identifier(baseName, span, options.source),
            property: literal(0, span, options.source),
            computed: true,
            optional: false,
            ...loc(span, options.source),
          },
          options,
        ),
      );
      statements.push(
        constant(
          receiver,
          {
            type: "MemberExpression",
            object: identifier(baseName, span, options.source),
            property: literal(1, span, options.source),
            computed: true,
            optional: false,
            ...loc(span, options.source),
          },
          options,
        ),
      );
      currentName = calleeName;
      receiverName = receiver;
    } else {
      const baseValue = generateExpression(path.base, options);

      statements.push(
        constant(
          baseName,
          candidateQueryOrdinaryEligible
            ? {
                type: "ConditionalExpression",
                test: candidateKindTest("route"),
                consequent: baseValue,
                alternate: resumeUndefinedValue(span, options.source),
                ...loc(span, options.source),
              }
            : baseValue,
          options,
        ),
      );
      currentName = baseName;
    }
  }

  for (let index = startIndex; index < path.steps.length; index++) {
    const step = path.steps[index]!;

    if (step.kind === "member") {
      const memberExpression = step.expression as Extract<CanonicalExpression, { kind: "member" }>;

      if (memberExpression.optional) {
        const skipped = skippedResumeSourceUseIds(path.steps, index, options);

        statements.push({
          type: "IfStatement",
          test: resumeNullishTest(currentName, memberExpression.span, options),
          consequent: {
            type: "BlockStatement",
            body: [
              ...markResumeSourceNoCall(skipped, options, names, memberExpression.span),
              returnReference
                ? returnStatement(
                    array(
                      [
                        resumeUndefinedValue(memberExpression.span, options.source),
                        resumeUndefinedValue(memberExpression.span, options.source),
                      ],
                      memberExpression.span,
                      options.source,
                    ),
                    memberExpression.span,
                    options.source,
                  )
                : returnStatement(
                    resumeUndefinedValue(memberExpression.span, options.source),
                    memberExpression.span,
                    options.source,
                  ),
            ],
            ...loc(memberExpression.span, options.source),
          },
          alternate: null,
          ...loc(memberExpression.span, options.source),
        });
      }

      const objectName = currentName;
      const propertyName = memberExpression.computed
        ? uniqueName("__resumeChainKey", names)
        : undefined;

      if (propertyName && containsResumeSuspension(memberExpression.property)) {
        statements.push({
          type: "ThrowStatement",
          argument: {
            type: "NewExpression",
            callee: identifier("TypeError", memberExpression.property.span, options.source),
            arguments: [
              literal(
                "Checked source computed-key suspension is unsupported on an actual branch",
                memberExpression.property.span,
                options.source,
              ),
            ],
            ...loc(memberExpression.property.span, options.source),
          },
          ...loc(memberExpression.property.span, options.source),
        });
        break;
      }

      if (propertyName)
        statements.push(
          constant(propertyName, generateExpression(memberExpression.property, options), options),
        );

      const propertyNode = propertyName
        ? identifier(propertyName, memberExpression.property.span, options.source)
        : generateExpression(memberExpression.property, options);
      const valueName = uniqueName("__resumeChainMember", names);
      const memberValue: GeneratedNode = {
        type: "MemberExpression",
        object: identifier(objectName, memberExpression.span, options.source),
        property: propertyNode,
        computed: memberExpression.computed,
        optional: false,
        ...loc(memberExpression.span, options.source),
      };

      statements.push(
        constant(
          valueName,
          candidateQueryOrdinaryEligible && memberExpression === candidateQueryMember
            ? {
                type: "ConditionalExpression",
                test: candidateKindTest("route"),
                consequent: memberValue,
                alternate: resumeUndefinedValue(memberExpression.span, options.source),
                ...loc(memberExpression.span, options.source),
              }
            : memberValue,
          options,
        ),
      );
      currentName = valueName;
      receiverName = objectName;
      continue;
    }

    const callExpression = step.expression as Extract<CanonicalExpression, { kind: "call" }>;
    const use = resumeSourceUseForCall(callExpression, options);
    const mode = resumeSourceCallMode(callExpression, use, options);
    const metadataUse = options.renderComponent?.metadataSourceSites.has(callExpression)
      ? use
      : undefined;

    if (!mode) {
      if (callExpression.optional) {
        statements.push({
          type: "IfStatement",
          test: resumeNullishTest(currentName, callExpression.span, options),
          consequent: {
            type: "BlockStatement",
            body: [
              ...markResumeSourceNoCall(
                skippedResumeSourceUseIds(path.steps, index, options),
                options,
                names,
                callExpression.span,
              ),
              returnReference
                ? returnStatement(
                    array(
                      [
                        resumeUndefinedValue(callExpression.span, options.source),
                        resumeUndefinedValue(callExpression.span, options.source),
                      ],
                      callExpression.span,
                      options.source,
                    ),
                    callExpression.span,
                    options.source,
                  )
                : returnStatement(
                    resumeUndefinedValue(callExpression.span, options.source),
                    callExpression.span,
                    options.source,
                  ),
            ],
            ...loc(callExpression.span, options.source),
          },
          alternate: null,
          ...loc(callExpression.span, options.source),
        });
      }

      if (
        callExpression.callee.kind === "identifier" &&
        callExpression.callee.name === "eval" &&
        !callExpression.optional
      ) {
        statements.push({
          type: "ThrowStatement",
          argument: {
            type: "NewExpression",
            callee: identifier("TypeError", callExpression.span, options.source),
            arguments: [
              literal(
                "Direct eval on a checked source chain cannot be relocated",
                callExpression.span,
                options.source,
              ),
            ],
            ...loc(callExpression.span, options.source),
          },
          ...loc(callExpression.span, options.source),
        });
        break;
      }

      if (containsResumeSuspension(callExpression.arguments)) {
        statements.push({
          type: "ThrowStatement",
          argument: {
            type: "NewExpression",
            callee: identifier("TypeError", callExpression.span, options.source),
            arguments: [
              literal(
                "Suspending arguments on an ordinary chain call cannot be lowered",
                callExpression.span,
                options.source,
              ),
            ],
            ...loc(callExpression.span, options.source),
          },
          ...loc(callExpression.span, options.source),
        });
        break;
      }

      const resultName = uniqueName("__resumeChainCall", names);

      if (receiverName) {
        const argsName = uniqueName("__resumeChainArgs", names);

        statements.push(
          constant(
            argsName,
            array(
              callExpression.arguments.map((item) => generateArgument(item, options)),
              callExpression.span,
              options.source,
            ),
            options,
          ),
        );
        statements.push(
          constant(
            resultName,
            call(
              optionsRuntime(options),
              "invokeResumeSource",
              [
                identifier(currentName, callExpression.span, options.source),
                identifier(receiverName, callExpression.span, options.source),
                identifier(argsName, callExpression.span, options.source),
              ],
              callExpression.span,
              options.source,
            ),
            options,
          ),
        );
      } else {
        statements.push(
          constant(
            resultName,
            {
              type: "CallExpression",
              callee: identifier(currentName, callExpression.span, options.source),
              arguments: callExpression.arguments.map((item) => generateArgument(item, options)),
              optional: false,
              ...loc(callExpression.span, options.source),
            },
            options,
          ),
        );
      }

      currentName = resultName;
      receiverName = undefined;
      continue;
    }

    const branchOutcome =
      (mode === "prepare" || mode === "cached") && use && use !== performed?.use
        ? resumeSourceBranchValue(use.id, callExpression.span, options)
        : undefined;

    if (branchOutcome) {
      const falseBranch = {
        type: "BinaryExpression",
        operator: "===",
        left: branchOutcome,
        right: literal(false, callExpression.span, options.source),
        ...loc(callExpression.span, options.source),
      };

      statements.push({
        type: "IfStatement",
        test: falseBranch,
        consequent: {
          type: "BlockStatement",
          body: [
            ...markResumeSourceNoCall(
              skippedResumeSourceUseIds(path.steps, index, options),
              options,
              names,
              callExpression.span,
            ),
            returnReference
              ? returnStatement(
                  array(
                    [
                      resumeUndefinedValue(callExpression.span, options.source),
                      resumeUndefinedValue(callExpression.span, options.source),
                    ],
                    callExpression.span,
                    options.source,
                  ),
                  callExpression.span,
                  options.source,
                )
              : returnStatement(
                  resumeUndefinedValue(callExpression.span, options.source),
                  callExpression.span,
                  options.source,
                ),
          ],
          ...loc(callExpression.span, options.source),
        },
        alternate: null,
        ...loc(callExpression.span, options.source),
      });
    }

    if (callExpression.optional) {
      statements.push({
        type: "IfStatement",
        test: resumeNullishTest(currentName, callExpression.span, options),
        consequent: {
          type: "BlockStatement",
          body: [
            ...markResumeSourceNoCall(
              skippedResumeSourceUseIds(path.steps, index, options),
              options,
              names,
              callExpression.span,
            ),
            returnReference
              ? returnStatement(
                  array(
                    [
                      resumeUndefinedValue(callExpression.span, options.source),
                      resumeUndefinedValue(callExpression.span, options.source),
                    ],
                    callExpression.span,
                    options.source,
                  ),
                  callExpression.span,
                  options.source,
                )
              : returnStatement(
                  resumeUndefinedValue(callExpression.span, options.source),
                  callExpression.span,
                  options.source,
                ),
          ],
          ...loc(callExpression.span, options.source),
        },
        alternate: null,
        ...loc(callExpression.span, options.source),
      });
    }

    const resultName = uniqueName("__resumeChainCall", names);

    if (mode === "cached") {
      if (!use) throw new TypeError("A prepared resume call has no checked source use");
      const sourceValue = call(
        identifier(options.resumePreparedSourcesName!, callExpression.span, options.source),
        "get",
        [literal(use.id, callExpression.span, options.source)],
        callExpression.span,
        options.source,
      );
      const readSource = call(
        optionsRuntime(options),
        "readResumeSource",
        [
          runtimeOwner(options, callExpression.span),
          resumeSourceUseObject(
            use,
            callExpression.span,
            options.source,
            options.resumeSourceUseNames,
          ),
        ],
        callExpression.span,
        options.source,
      );
      const branchValue = resumeSourceBranchValue(use.id, callExpression.span, options);

      statements.push(
        constant(
          resultName,
          {
            type: "ConditionalExpression",
            test: {
              type: "BinaryExpression",
              operator: "===",
              left: branchValue,
              right: literal(true, callExpression.span, options.source),
              ...loc(callExpression.span, options.source),
            },
            consequent: sourceValue,
            alternate: readSource,
            ...loc(callExpression.span, options.source),
          },
          options,
        ),
      );
      currentName = resultName;

      if (metadataUse) {
        currentName = uniqueName("__resumeMetadataResult", names);
        statements.push(
          constant(currentName, resumeUndefinedValue(callExpression.span, options.source), options),
        );
      }

      receiverName = undefined;
      continue;
    }

    const useObject = use
      ? resumeSourceUseObject(
          use,
          callExpression.span,
          options.source,
          options.resumeSourceUseNames,
        )
      : undefined;
    const argsName = uniqueName("__resumeChainArgs", names);
    const candidateFeedProjection =
      mode === "prepare" && use?.kind === "feed" && preparingUseId === use.id
        ? options.renderComponent?.feedProjectionCapturePlans.get(callExpression)
        : undefined;

    if (candidateFeedProjection) {
      if (!use || !useObject || !receiverName || !options.resumeRecordName)
        throw new TypeError("A Feed projection candidate lost its exact use, receiver, or record");

      const candidateFeedKindName = uniqueName("__resumeFeedProjectionCandidateKind", names);
      const candidateFeedKind = identifier(
        candidateFeedKindName,
        callExpression.span,
        options.source,
      );
      const feedOwner = runtimeOwner(options, callExpression.span);

      statements.push(
        constant(
          candidateFeedKindName,
          call(
            optionsRuntime(options),
            "resumeSourceCandidateKind",
            [feedOwner],
            callExpression.span,
            options.source,
          ),
          options,
        ),
      );
      const invalidFeedCandidate = {
        type: "LogicalExpression",
        operator: "&&",
        left: {
          type: "BinaryExpression",
          operator: "!==",
          left: candidateFeedKind,
          right: literal("ordinary", callExpression.span, options.source),
          ...loc(callExpression.span, options.source),
        },
        right: {
          type: "BinaryExpression",
          operator: "!==",
          left: candidateFeedKind,
          right: literal("route", callExpression.span, options.source),
          ...loc(callExpression.span, options.source),
        },
        ...loc(callExpression.span, options.source),
      } as GeneratedNode;

      statements.push({
        type: "IfStatement",
        test: invalidFeedCandidate,
        consequent: {
          type: "BlockStatement",
          body: [
            throwTypeError(
              "A checked Feed projection has no active ordinary or route candidate",
              callExpression.span,
            ),
          ],
        },
        alternate: null,
        ...loc(callExpression.span, options.source),
      });

      if (
        candidateFeedProjection.baseUse.kind !== "feed" ||
        candidateFeedProjection.baseUse.component !== use.component ||
        candidateFeedProjection.use.id !== use.id
      )
        throw new TypeError("A Feed projection recipe has another base or checked use");

      const baseUseObject = resumeSourceUseObject(
        candidateFeedProjection.baseUse,
        callExpression.span,
        options.source,
        options.resumeSourceUseNames,
      );
      const recipe = feedProjectionRecipeDescriptor(
        candidateFeedProjection,
        callExpression.span,
        options,
      );
      const projectMemberName = uniqueName("__resumeFeedProjectionMember", names);
      const projectReceiverName = uniqueName("__resumeFeedProjectionReceiver", names);
      const initialName = uniqueName("__resumeFeedProjectionInitial", names);
      const bindingRowsName = uniqueName("__resumeFeedProjectionBindings", names);
      const projectMember = identifier(projectMemberName, callExpression.span, options.source);
      const projectReceiver = identifier(projectReceiverName, callExpression.span, options.source);
      const initialValue = identifier(initialName, callExpression.span, options.source);
      const bindingRows = identifier(bindingRowsName, callExpression.span, options.source);
      const constructBody: GeneratedNode[] = [];
      const callbackAliases = new Map(options.bindingAliases ?? []);
      const callbackCells = new Map(options.bindingCells ?? []);

      for (
        let captureIndex = 0;
        captureIndex < candidateFeedProjection.captures.length;
        captureIndex += 1
      ) {
        const capture = candidateFeedProjection.captures[captureIndex]!;

        if (capture.sourceUseId || capture.sourceUseAlias)
          throw new TypeError("A Feed projection callback capture has an unsupported source alias");

        const entryName = uniqueName("__resumeFeedProjectionBinding", names);
        const entry = identifier(entryName, callExpression.span, options.source);

        constructBody.push(
          constant(
            entryName,
            {
              type: "MemberExpression",
              object: bindingRows,
              property: literal(captureIndex, callExpression.span, options.source),
              computed: true,
              optional: false,
              ...loc(callExpression.span, options.source),
            },
            options,
          ),
        );
        const captureId = member(entry, "captureId", callExpression.span, options.source);
        const aliasName = uniqueName("__resumeFeedProjectionCapture_" + capture.name, names);

        constructBody.push(
          constant(
            aliasName,
            call(
              optionsRuntime(options),
              capture.mutable ? "readResumeCell" : "readResumeCapture",
              [
                runtimeOwner(options, callExpression.span),
                identifier(options.resumeRecordName, callExpression.span, options.source),
                captureId,
              ],
              callExpression.span,
              options.source,
            ),
            options,
          ),
        );

        if (capture.mutable) callbackCells.set(capture.id, aliasName);
        else callbackAliases.set(capture.id, aliasName);
      }

      for (const reconstruction of candidateFeedProjection.reconstructions) {
        if (reconstruction.sourceUseId || reconstruction.binding.mutable)
          throw new TypeError(
            "A Feed projection callback has an unsupported mutable function binding",
          );

        callbackAliases.set(
          reconstruction.binding.id,
          uniqueName("__resumeFeedProjectionFunction_" + reconstruction.binding.name, names),
        );
      }

      const callbackOptions: IndexedGeneratedOptions = {
        ...options,
        performedFeedProjection: undefined,
        bindingAliases: callbackAliases,
        bindingCells: callbackCells,
        resumeDeferredCallback: true,
        resumeRecordName: options.resumeRecordName,
      };

      for (const reconstruction of candidateFeedProjection.reconstructions) {
        const aliasName = callbackAliases.get(reconstruction.binding.id)!;
        let functionValue: GeneratedNode;

        if (reconstruction.declaration) {
          const generated = generateFunction(
            reconstruction.declaration,
            callbackOptions,
            optionsRuntime(options),
            false,
            aliasName,
          );

          functionValue = {
            ...generated,
            type: "FunctionExpression",
            id: identifier(aliasName, reconstruction.declaration.span, options.source),
            expression: false,
          };
        } else if (reconstruction.expression && !isCanonicalChild(reconstruction.expression)) {
          functionValue = generateExpression(reconstruction.expression, callbackOptions);
        } else {
          throw new TypeError("A Feed projection callback function has no canonical body");
        }

        constructBody.push(constant(aliasName, functionValue, callbackOptions));
      }

      const policyProperties: GeneratedNode[] = candidateFeedProjection.policy.properties.map(
        (sourceProperty) => {
          if (sourceProperty.kind !== "property" || typeof sourceProperty.key !== "string")
            throw new TypeError("A Feed projection policy lost its canonical literal fields");

          const value =
            sourceProperty.key === "kind"
              ? literal("reduce", sourceProperty.span, options.source)
              : sourceProperty.key === "initial"
                ? initialValue
                : sourceProperty.key === "step"
                  ? generateExpression(candidateFeedProjection.step, callbackOptions)
                  : undefined;

          if (!value)
            throw new TypeError("A Feed projection policy has an unsupported literal field");

          return property(sourceProperty.key, value, sourceProperty.span, options.source);
        },
      );
      const policyValue = object(policyProperties, callExpression.span, options.source);

      constructBody.push(
        returnStatement(
          call(
            optionsRuntime(options),
            "invokeResumeSource",
            [
              projectMember,
              projectReceiver,
              array([policyValue], callExpression.span, options.source),
            ],
            callExpression.span,
            options.source,
          ),
          callExpression.span,
          options.source,
        ),
      );
      const construct = arrow(
        [projectMember, projectReceiver, initialValue, bindingRows],
        {
          type: "BlockStatement",
          body: constructBody,
          ...loc(callExpression.span, options.source),
        },
        callExpression.span,
        options.source,
      );
      const candidateProjectionResult = call(
        optionsRuntime(options),
        "prepareResumeFeedProjectionFromCandidate",
        [
          feedOwner,
          identifier(options.resumeRecordName, callExpression.span, options.source),
          useObject,
          baseUseObject,
          identifier(receiverName, callExpression.span, options.source),
          identifier(currentName, callExpression.span, options.source),
          identifier(receiverName, callExpression.span, options.source),
          recipe,
          construct,
        ],
        callExpression.span,
        options.source,
      );
      const resultName = uniqueName("__resumePreparedProjection", names);

      statements.push({
        type: "VariableDeclaration",
        kind: "let",
        declarations: [
          {
            type: "VariableDeclarator",
            id: identifier(resultName, callExpression.span, options.source),
            init: null,
          },
        ],
        ...loc(callExpression.span, options.source),
      });
      const routeArgumentHasSuspension = callExpression.arguments.some((item) =>
        containsResumeSuspension(item.kind === "spread" ? item.argument : item),
      );
      const routeBlock: GeneratedNode[] = routeArgumentHasSuspension
        ? [
            throwTypeError(
              "Suspending checked source call-argument is unsupported on an actual branch",
              callExpression.span,
            ),
          ]
        : [
            constant(
              argsName,
              array(
                callExpression.arguments.map((item) => generateArgument(item, options)),
                callExpression.span,
                options.source,
              ),
              options,
            ),
            {
              type: "ExpressionStatement",
              expression: {
                type: "AssignmentExpression",
                operator: "=",
                left: identifier(resultName, callExpression.span, options.source),
                right: call(
                  optionsRuntime(options),
                  "recordResumeSource",
                  [
                    runtimeOwner(options, callExpression.span),
                    useObject,
                    arrow(
                      [],
                      call(
                        optionsRuntime(options),
                        "invokeResumeSource",
                        [
                          identifier(currentName, callExpression.span, options.source),
                          identifier(receiverName, callExpression.span, options.source),
                          identifier(argsName, callExpression.span, options.source),
                        ],
                        callExpression.span,
                        options.source,
                      ),
                      callExpression.span,
                      options.source,
                    ),
                  ],
                  callExpression.span,
                  options.source,
                ),
                ...loc(callExpression.span, options.source),
              },
              ...loc(callExpression.span, options.source),
            },
          ];

      statements.push({
        type: "IfStatement",
        test: {
          type: "BinaryExpression",
          operator: "===",
          left: candidateFeedKind,
          right: literal("ordinary", callExpression.span, options.source),
          ...loc(callExpression.span, options.source),
        },
        consequent: {
          type: "BlockStatement",
          body: [
            {
              type: "ExpressionStatement",
              expression: {
                type: "AssignmentExpression",
                operator: "=",
                left: identifier(resultName, callExpression.span, options.source),
                right: candidateProjectionResult,
                ...loc(callExpression.span, options.source),
              },
              ...loc(callExpression.span, options.source),
            },
          ],
          ...loc(callExpression.span, options.source),
        },
        alternate: {
          type: "BlockStatement",
          body: routeBlock,
          ...loc(callExpression.span, options.source),
        },
        ...loc(callExpression.span, options.source),
      });

      if (use)
        statements.push(
          ...resumeSourceBranchUpdateStatements(use.id, true, options, names, callExpression.span),
        );

      if (mode === "prepare" && use)
        statements.push({
          type: "ExpressionStatement",
          expression: call(
            identifier(options.resumePreparedSourcesName!, callExpression.span, options.source),
            "set",
            [
              literal(use.id, callExpression.span, options.source),
              identifier(resultName, callExpression.span, options.source),
            ],
            callExpression.span,
            options.source,
          ),
          ...loc(callExpression.span, options.source),
        });

      currentName = resultName;
      receiverName = undefined;
      continue;
    }

    const candidateQueryPreparation = candidateQueryCall === callExpression;

    if (candidateQueryPreparation) {
      if (!candidateKindName) throw new TypeError("A Query candidate has no dispatch binding");
      const routeArgumentHasSuspension = callExpression.arguments.some((item) =>
        containsResumeSuspension(item.kind === "spread" ? item.argument : item),
      );

      statements.push({
        type: "VariableDeclaration",
        kind: "let",
        declarations: [
          {
            type: "VariableDeclarator",
            id: identifier(argsName, callExpression.span, options.source),
            init: null,
          },
        ],
        ...loc(callExpression.span, options.source),
      });
      const routeArgumentStatements = routeArgumentHasSuspension
        ? [
            throwTypeError(
              "Checked source call-argument suspension is unsupported on an actual branch",
              callExpression.span,
            ),
          ]
        : [
            {
              type: "ExpressionStatement",
              expression: {
                type: "AssignmentExpression",
                operator: "=",
                left: identifier(argsName, callExpression.span, options.source),
                right: array(
                  callExpression.arguments.map((item) => generateArgument(item, options)),
                  callExpression.span,
                  options.source,
                ),
                ...loc(callExpression.span, options.source),
              },
              ...loc(callExpression.span, options.source),
            },
          ];

      statements.push({
        type: "IfStatement",
        test: candidateKindTest("route"),
        consequent: {
          type: "BlockStatement",
          body: routeArgumentStatements,
          ...loc(callExpression.span, options.source),
        },
        alternate: null,
        ...loc(callExpression.span, options.source),
      });
    } else {
      if (
        callExpression.arguments.some((item) =>
          containsResumeSuspension(item.kind === "spread" ? item.argument : item),
        )
      ) {
        statements.push(
          throwTypeError(
            "Checked source call-argument suspension is unsupported on an actual branch",
            callExpression.span,
          ),
        );
        break;
      }

      statements.push(
        constant(
          argsName,
          array(
            callExpression.arguments.map((item) => generateArgument(item, options)),
            callExpression.span,
            options.source,
          ),
          options,
        ),
      );
    }

    if (mode === "graph") {
      if (!useObject) throw new TypeError("An optional Graph call has no checked source use");
      const graphArgs: GeneratedNode[] = [
        identifier(currentName, callExpression.span, options.source),
        {
          type: "SpreadElement",
          argument: identifier(argsName, callExpression.span, options.source),
        },
      ];
      let graphCall: GeneratedNode;

      if (options.renderTarget === "server" && options.nativeGraphBridgeSpecifier !== undefined) {
        const bridgeName = options.nativeGraphBridgeName;

        if (!bridgeName) throw new TypeError("A Graph call has no private bridge binding");
        graphCall = call(
          call(
            identifier(bridgeName, callExpression.span, options.source),
            "acquireGraphConstruction",
            [useObject],
            callExpression.span,
            options.source,
          ),
          "create",
          graphArgs,
          callExpression.span,
          options.source,
        );
      } else {
        graphCall = call(
          optionsRuntime(options),
          "createRecordedAeoliaGraph",
          [...graphArgs, useObject],
          callExpression.span,
          options.source,
        );
      }

      statements.push(constant(resultName, graphCall, options));
      currentName = resultName;
      receiverName = undefined;
      continue;
    }

    const invoke = metadataUse
      ? createMetadataSourceCall(
          callExpression,
          metadataUse,
          {
            type: "MemberExpression",
            object: identifier(argsName, callExpression.span, options.source),
            property: literal(0, callExpression.span, options.source),
            computed: true,
            optional: false,
            ...loc(callExpression.span, options.source),
          },
          options,
        )
      : call(
          optionsRuntime(options),
          "invokeResumeSource",
          [
            identifier(currentName, callExpression.span, options.source),
            receiverName
              ? identifier(receiverName, callExpression.span, options.source)
              : resumeUndefinedValue(callExpression.span, options.source),
            identifier(argsName, callExpression.span, options.source),
          ],
          callExpression.span,
          options.source,
        );
    let checked: GeneratedNode;

    if (candidateQueryPreparation) {
      if (
        !use ||
        use.kind !== "query" ||
        typeof use.component !== "string" ||
        !useObject ||
        !candidateKindName
      )
        throw new TypeError("A candidate Query has no exact checked use or owner dispatch");

      if (!options.resumeObservationCohortName)
        throw new TypeError("A prepared query has no candidate observation cohort");

      const routeChecked = call(
        optionsRuntime(options),
        "prepareResumeQuery",
        [
          runtimeOwner(options, callExpression.span),
          useObject,
          arrow([], invoke, callExpression.span, options.source),
          identifier(options.resumeObservationCohortName, callExpression.span, options.source),
        ],
        callExpression.span,
        options.source,
      );

      if (candidateQueryOrdinaryEligible) {
        const memberParameter = uniqueName("__resumeQueryMember", names);
        const receiverParameter = uniqueName("__resumeQueryReceiver", names);
        const capturedArgsParameter = uniqueName("__resumeQueryArgs", names);
        const construct = arrow(
          [
            identifier(memberParameter, callExpression.span, options.source),
            identifier(receiverParameter, callExpression.span, options.source),
            identifier(capturedArgsParameter, callExpression.span, options.source),
          ],
          call(
            optionsRuntime(options),
            "invokeResumeSource",
            [
              identifier(memberParameter, callExpression.span, options.source),
              identifier(receiverParameter, callExpression.span, options.source),
              identifier(capturedArgsParameter, callExpression.span, options.source),
            ],
            callExpression.span,
            options.source,
          ),
          callExpression.span,
          options.source,
        );
        const ordinaryChecked = call(
          optionsRuntime(options),
          "prepareResumeQueryFromCandidate",
          [
            runtimeOwner(options, callExpression.span),
            useObject,
            identifier(candidateQueryImport!.local, path.base.span, options.source),
            literal(candidateQueryMemberName!, candidateQueryMember!.property.span, options.source),
            construct,
            identifier(options.resumeObservationCohortName, callExpression.span, options.source),
          ],
          callExpression.span,
          options.source,
        );

        checked = {
          type: "ConditionalExpression",
          test: candidateKindTest("ordinary"),
          consequent: ordinaryChecked,
          alternate: routeChecked,
          ...loc(callExpression.span, options.source),
        };
      } else {
        checked = routeChecked;
      }
    } else {
      const checkedArguments: GeneratedNode[] = [
        runtimeOwner(options, callExpression.span),
        useObject ?? literal(null, callExpression.span, options.source),
        arrow([], invoke, callExpression.span, options.source),
      ];

      if (metadataUse && options.renderTarget === "server")
        checkedArguments.push(
          metadataResumeCaptureDescriptor(callExpression, metadataUse, options),
        );

      const derivedSourcePlan =
        mode === "record" && options.renderTarget === "server" && use?.kind === "derived"
          ? options.renderComponent?.derivedSourceCapturePlans.get(callExpression)
          : undefined;

      if (derivedSourcePlan) {
        if (
          metadataUse ||
          !use ||
          use.kind !== "derived" ||
          derivedSourcePlan.clientOperation !== "derived" ||
          derivedSourcePlan.expression !== callExpression ||
          derivedSourcePlan.use.kind !== "derived" ||
          derivedSourcePlan.use.id !== use.id ||
          derivedSourcePlan.use.component !== use.component ||
          derivedSourcePlan.compute !== callExpression.arguments[0] ||
          (derivedSourcePlan.compute.kind !== "arrow" &&
            derivedSourcePlan.compute.kind !== "function-expression") ||
          callExpression.arguments.length < 1 ||
          callExpression.arguments.length > 2 ||
          callExpression.arguments.some((argument) => argument.kind === "spread")
        )
          throw new TypeError(
            "A captured Derived source has no authenticated inline Client callback",
          );

        checkedArguments.push(
          derivedResumeCaptureDescriptor(
            derivedSourcePlan,
            {
              type: "MemberExpression",
              object: identifier(argsName, callExpression.span, options.source),
              property: literal(0, callExpression.span, options.source),
              computed: true,
              optional: false,
              ...loc(callExpression.span, options.source),
            },
            callExpression.span,
            options,
          ),
        );
      }

      const feedProjectionPlan =
        mode === "record" && options.renderTarget === "server"
          ? options.renderComponent?.feedProjectionCapturePlans.get(callExpression)
          : undefined;

      if (feedProjectionPlan) {
        if (
          metadataUse ||
          !use ||
          use.kind !== "feed" ||
          use.id !== feedProjectionPlan.use.id ||
          use.component !== feedProjectionPlan.use.component ||
          !use.component ||
          feedProjectionPlan.expression !== callExpression ||
          callExpression.arguments.length !== 1 ||
          callExpression.arguments[0]?.kind === "spread" ||
          feedProjectionPlan.policy !== callExpression.arguments[0]
        )
          throw new TypeError(
            "A captured Feed projection has no exact checked call and inline policy",
          );

        checkedArguments.push(
          object(
            [
              property(
                "feedProjection",
                feedProjectionRecipeDescriptor(
                  feedProjectionPlan,
                  callExpression.span,
                  options,
                  {
                    type: "MemberExpression",
                    object: identifier(argsName, callExpression.span, options.source),
                    property: literal(0, callExpression.span, options.source),
                    computed: true,
                    optional: false,
                    ...loc(callExpression.span, options.source),
                  },
                  true,
                ),
                callExpression.span,
                options.source,
              ),
            ],
            callExpression.span,
            options.source,
          ),
        );
      }

      if (mode === "prepare" && use?.kind === "query") {
        if (!options.resumeObservationCohortName)
          throw new TypeError("A prepared query has no candidate observation cohort");

        checkedArguments.push(
          identifier(options.resumeObservationCohortName, callExpression.span, options.source),
        );
      }

      checked = call(
        optionsRuntime(options),
        mode === "prepare" && use?.kind === "query" ? "prepareResumeQuery" : "recordResumeSource",
        checkedArguments,
        callExpression.span,
        options.source,
      );
    }

    const stateSite =
      options.renderTarget === "server"
        ? options.renderComponent?.stateSites.get(callExpression)
        : undefined;
    const recorded = stateSite
      ? call(
          optionsRuntime(options),
          "recordResumeState",
          [
            runtimeOwner(options, callExpression.span),
            literal(stateSite, callExpression.span, options.source),
            checked,
          ],
          callExpression.span,
          options.source,
        )
      : checked;

    if (use)
      statements.push(
        ...resumeSourceBranchUpdateStatements(use.id, true, options, names, callExpression.span),
      );

    statements.push(constant(resultName, recorded, options));

    if (mode === "prepare" && use) {
      const sources = identifier(
        options.resumePreparedSourcesName!,
        callExpression.span,
        options.source,
      );

      statements.push({
        type: "ExpressionStatement",
        expression: call(
          sources,
          "set",
          [
            literal(use.id, callExpression.span, options.source),
            identifier(resultName, callExpression.span, options.source),
          ],
          callExpression.span,
          options.source,
        ),
        ...loc(callExpression.span, options.source),
      });

      for (const alias of options.resumePreparingAwaitedCaptureAliases?.get(use.id) ?? [])
        statements.push({
          type: "ExpressionStatement",
          expression: {
            type: "AssignmentExpression",
            operator: "=",
            left: identifier(alias.aliasName, callExpression.span, options.source),
            right: call(
              optionsRuntime(options),
              "readResumeCapture",
              [
                runtimeOwner(options, callExpression.span),
                identifier(
                  options.resumeRecordName ?? "record",
                  callExpression.span,
                  options.source,
                ),
                literal(alias.captureId, callExpression.span, options.source),
              ],
              callExpression.span,
              options.source,
            ),
            ...loc(callExpression.span, options.source),
          },
          ...loc(callExpression.span, options.source),
        });
    }

    currentName = resultName;

    if (metadataUse) {
      currentName = uniqueName("__resumeMetadataResult", names);
      statements.push(
        constant(currentName, resumeUndefinedValue(callExpression.span, options.source), options),
      );
    }

    receiverName = undefined;
  }

  return invoke(
    arrow(
      [],
      {
        type: "BlockStatement",
        body: [
          ...statements,
          returnReference
            ? returnStatement(
                array(
                  [
                    identifier(currentName, span, options.source),
                    receiverName
                      ? identifier(receiverName, span, options.source)
                      : resumeUndefinedValue(span, options.source),
                  ],
                  span,
                  options.source,
                ),
                span,
                options.source,
              )
            : returnStatement(identifier(currentName, span, options.source), span, options.source),
        ],
        ...loc(span, options.source),
      },
      span,
      options.source,
    ),
    [],
    span,
    options.source,
  );
}

function generateExpression(
  expression: CanonicalExpression,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const unjoinedChain = options.optionalChainFacts?.unjoinedRoots.some(
    (fact) =>
      fact.expressionKind === expression.kind &&
      fact.expressionSpan.start === expression.span.start &&
      fact.expressionSpan.end === expression.span.end,
  );

  if (unjoinedChain && sourceUseIdsInExpression(expression, options).size > 0)
    throw new TypeError(
      "A checked source call has no unique parser-to-canonical optional-chain join",
    );

  const chainRootFact = options.optionalChainFacts?.roots.get(expression);

  if (chainRootFact) {
    const path = resumeChainPath(expression, undefined, options, false);
    const hasOptionalStep = path.steps.some((step) =>
      step.kind === "member" ? step.expression.optional : step.expression.optional,
    );
    const hasCheckedCall = path.steps.some((step) => {
      if (step.kind !== "call") return false;
      const callExpression = step.expression as Extract<CanonicalExpression, { kind: "call" }>;
      const use = resumeSourceUseForCall(callExpression, options);
      const mode = resumeSourceCallMode(callExpression, use, options);

      return mode !== undefined && (mode !== "graph" || hasOptionalStep);
    });

    if (
      hasCheckedCall ||
      (hasOptionalStep && sourceUseIdsInExpression(expression, options).size > 0)
    )
      return generateResumeCheckedChain(expression, options);
  }

  if (expression.kind === "call") {
    const use = resumeSourceUseForCall(expression, options);
    const mode = resumeSourceCallMode(expression, use, options);

    if (mode !== undefined) {
      const callFact = options.optionalChainFacts?.calls.get(expression);
      const callPath = callFact
        ? resumeChainPath(callFact.root as CanonicalExpression, expression, options, true)
        : resumeChainPath(expression, expression, options, true);
      const hasOptionalStep = callPath.steps.some((step) =>
        step.kind === "member" ? step.expression.optional : step.expression.optional,
      );

      if (mode !== "graph" || expression.optional || hasOptionalStep) {
        return callFact && callFact.root !== expression
          ? generateResumeCheckedChain(
              callFact.root as CanonicalExpression,
              options,
              expression,
              true,
            )
          : generateResumeCheckedChain(expression, options, expression, true);
      }
    }
  }

  switch (expression.kind) {
    case "identifier":
      {
        const preparedInput = options.preparedInputSites?.get(expression);

        if (preparedInput && options.resumeRecordName)
          return readPreparedResumeInput(preparedInput, expression.span, options);
      }

      if (
        expression.name === "arguments" &&
        (!expression.referenceId || expression.referenceId === "unresolved/arguments") &&
        options.importOperandContext
      )
        return importOperandCapture("arguments", expression.span, options);

      {
        const cell = expression.referenceId
          ? options.bindingCells?.get(expression.referenceId)
          : undefined;

        if (cell) {
          const value = member(
            identifier(cell, expression.span, options.source),
            "value",
            expression.span,
            options.source,
          );
          const imported = expression.referenceId
            ? options.clientBindings.get(expression.referenceId)
            : undefined;

          if (options.compatibleArtifact && imported?.kind === "import" && options.ownerName)
            return call(
              optionsRuntime(options),
              "bindImported",
              [
                runtimeOwner(options, expression.span),
                value,
                ...(imported.mode === "namespace"
                  ? [literal("namespace", expression.span, options.source)]
                  : []),
              ],
              expression.span,
              options.source,
            );

          return value;
        }

        const bindingAlias = expression.referenceId
          ? options.bindingAliases?.get(expression.referenceId)
          : undefined;

        if (bindingAlias) {
          const alias = identifier(bindingAlias, expression.span, options.source);

          return expression.referenceId &&
            options.metadataAwaitedReaders?.get(expression.referenceId) === bindingAlias
            ? invoke(alias, [], expression.span, options.source)
            : alias;
        }

        const preparedCapture = expression.referenceId
          ? options.resumePreparedCaptureBindings?.get(expression.referenceId)
          : undefined;

        if (preparedCapture && options.resumeRecordName) {
          const captured = call(
            optionsRuntime(options),
            preparedCapture.mutable ? "readResumeCell" : "readResumeCapture",
            [
              runtimeOwner(options, expression.span),
              identifier(options.resumeRecordName, expression.span, options.source),
              literal(preparedCapture.id, expression.span, options.source),
            ],
            expression.span,
            options.source,
          );

          return preparedCapture.mutable
            ? member(captured, "value", expression.span, options.source)
            : captured;
        }

        if (options.ownerName && isBeforeLeaveReference(expression, options.clientBindings))
          return ownerBoundBeforeLeaveValue(expression, options);

        const clientBinding = expression.referenceId
          ? options.clientBindings.get(expression.referenceId)
          : undefined;

        if (clientBinding && options.clientCapabilityName) {
          const capability =
            options.clientCapabilityInline && options.ownerName
              ? call(
                  optionsRuntime(options),
                  "createClient",
                  [identifier(options.ownerName, expression.span, options.source)],
                  expression.span,
                  options.source,
                )
              : identifier(options.clientCapabilityName, expression.span, options.source);

          if (clientBinding.kind === "namespace") return capability;

          if (clientBinding.kind === "operation")
            return {
              type: "MemberExpression",
              object: capability,
              property: identifier(clientBinding.operation, expression.span, options.source),
              computed: false,
              optional: false,
              ...loc(expression.span, options.source),
            };
        }

        if (clientBinding?.kind === "import" && options.ownerName) {
          return call(
            optionsRuntime(options),
            "bindImported",
            [
              identifier(options.ownerName, expression.span, options.source),
              identifier(clientBinding.local, expression.span, options.source),
              ...(clientBinding.mode === "namespace"
                ? [literal("namespace", expression.span, options.source)]
                : []),
            ],
            expression.span,
            options.source,
          );
        }
      }
      return options.captureScope?.has(expression.referenceId ?? "")
        ? call(
            identifier(options.captureScopeName ?? "scope", expression.span, options.source),
            expression.name,
            [],
            expression.span,
            options.source,
          )
        : identifier(expression.name, expression.span, options.source);
    case "undefined":
      return identifier("undefined", expression.span, options.source);
    case "this":
      if (options.importOperandContext)
        return importOperandCapture("this", expression.span, options);

      return { type: "ThisExpression", ...loc(expression.span, options.source) };
    case "super":
      return { type: "Super", ...loc(expression.span, options.source) };
    case "new-target":
      if (options.importOperandContext)
        return importOperandCapture("new.target", expression.span, options);

      return {
        type: "MetaProperty",
        meta: identifier("new", expression.span, options.source),
        property: identifier("target", expression.span, options.source),
        ...loc(expression.span, options.source),
      };
    case "import-meta":
      return {
        type: "MetaProperty",
        meta: identifier("import", expression.span, options.source),
        property: identifier("meta", expression.span, options.source),
        ...loc(expression.span, options.source),
      };
    case "private":
      return {
        type: "PrivateIdentifier",
        name: expression.name,
        ...loc(expression.span, options.source),
      };
    case "await":
      return options.asyncBody
        ? {
            type: "YieldExpression",
            argument: generateExpression(expression.expression, options),
            delegate: false,
            ...loc(expression.span, options.source),
          }
        : {
            type: "AwaitExpression",
            argument: generateExpression(expression.expression, options),
            ...loc(expression.span, options.source),
          };
    case "yield":
      return {
        type: "YieldExpression",
        argument: expression.expression ? generateExpression(expression.expression, options) : null,
        delegate: expression.delegate,
        ...loc(expression.span, options.source),
      };
    case "import-expression": {
      const registeredImport = call(
        identifier("_$", expression.span, options.source),
        "registerModuleImport",
        [generateImportExpression(expression, options)],
        expression.span,
        options.source,
      );
      const requestImportSite = options.requestImportSites?.get(expression);

      if (requestImportSite) requestImportSite.actualRegisteredImport = registeredImport;

      return registeredImport;
    }
    case "literal":
      return literal(expression.value, expression.span, options.source);
    case "regexp":
      return {
        type: "Literal",
        value: null,
        raw: `/${expression.pattern}/${expression.flags}`,
        regex: { pattern: expression.pattern, flags: expression.flags },
        ...loc(expression.span, options.source),
      };
    case "bigint":
      return {
        type: "Literal",
        value: expression.value,
        bigint: expression.value,
        raw: `${expression.value}n`,
        ...loc(expression.span, options.source),
      };
    case "template":
      return {
        type: "TemplateLiteral",
        quasis: expression.quasis.map((quasi, index) => ({
          type: "TemplateElement",
          value: { raw: quasi.raw, cooked: quasi.cooked },
          tail: index === expression.quasis.length - 1,
          ...loc(quasi.span, options.source),
        })),
        expressions: expression.expressions.map((item) => generateExpression(item, options)),
        ...loc(expression.span, options.source),
      };
    case "sequence":
      return {
        type: "SequenceExpression",
        expressions: expression.expressions.map((item) => generateExpression(item, options)),
        ...loc(expression.span, options.source),
      };
    case "member":
      {
        const preparedInput = options.preparedInputSites?.get(expression);

        if (preparedInput && options.resumeRecordName)
          return readPreparedResumeInput(preparedInput, expression.span, options);
      }

      if (options.ownerName && isBeforeLeaveReference(expression, options.clientBindings))
        return ownerBoundBeforeLeaveValue(expression, options);

      return {
        type: "MemberExpression",
        object: generateExpression(expression.object, options),
        property: generateExpression(expression.property, options),
        computed: expression.computed,
        optional: expression.optional,
        ...loc(expression.span, options.source),
      };
    case "call":
      {
        const preparedInput = options.preparedInputSites?.get(expression);

        if (preparedInput && options.resumeRecordName)
          return readPreparedResumeInput(preparedInput, expression.span, options);

        const metadataUse =
          (options.renderComponent?.metadataSourceSites.has(expression)
            ? options.renderComponent.sourceUseSites.get(expression)
            : undefined) ?? options.metadataSourceUses?.get(expression);

        if (metadataUse && !("resolution" in metadataUse)) {
          const firstArgument = expression.arguments[0];

          if (expression.arguments.length <= 1 && firstArgument?.kind !== "spread") {
            const input = firstArgument
              ? generateArgument(firstArgument, options)
              : identifier("undefined", expression.span, options.source);

            return {
              type: "SequenceExpression",
              expressions: [
                createMetadataSourceCall(expression, metadataUse, input, options),
                identifier("undefined", expression.span, options.source),
              ],
              ...loc(expression.span, options.source),
            };
          }

          // Keep spread and extra argument effects in the original call evaluation context.
          const inputName = uniqueName("__metadataInput", collectNames(expression));

          return invoke(
            arrow(
              [identifier(inputName, expression.span, options.source)],
              {
                type: "SequenceExpression",
                expressions: [
                  createMetadataSourceCall(
                    expression,
                    metadataUse,
                    identifier(inputName, expression.span, options.source),
                    options,
                  ),
                  identifier("undefined", expression.span, options.source),
                ],
                ...loc(expression.span, options.source),
              },
              expression.span,
              options.source,
            ),
            expression.arguments.map((argument) => generateArgument(argument, options)),
            expression.span,
            options.source,
          );
        }

        const slot = options.compatibleComponent?.effects.get(expression);

        if (slot) {
          const argument = expression.arguments[0];
          const run =
            argument && argument.kind !== "spread"
              ? generateArgument(
                  argument,
                  options,
                  options.compatibleBinding ? "rebind-result" : "component-inline",
                )
              : literal(null, expression.span, options.source);

          if (options.compatibleBinding) {
            options.compatibleCallbacks?.effects.set(slot, run);
            return literal(null, expression.span, options.source);
          }

          return call(
            optionsRuntime(options),
            "compatibleEffect",
            [
              runtimeOwner(options, expression.span),
              literal(slot, expression.span, options.source),
              run,
            ],
            expression.span,
            options.source,
          );
        }
      }

      const graphAnalysis =
        options.renderTarget === "server" || options.renderTarget === "resume"
          ? options.renderAnalysis
          : undefined;

      if (graphAnalysis && graphAnalysis.graphCalls.has(expression)) {
        const sourceUse = graphAnalysis.sourceUseSites.get(expression);

        if (!sourceUse || "resolution" in sourceUse)
          throw new TypeError("A checked Graph call has no resolved source-use entry");

        const checkedUse = resumeSourceUseObject(
          sourceUse,
          expression.span,
          options.source,
          options.resumeSourceUseNames,
        );
        const args = [
          generateExpression(expression.callee, options),
          generateArgument(expression.arguments[0]!, options),
        ];

        if (options.renderTarget === "server" && options.nativeGraphBridgeSpecifier !== undefined) {
          const bridgeName = options.nativeGraphBridgeName;

          if (bridgeName === undefined)
            throw new TypeError("A server Graph call has no generated private bridge binding");

          return call(
            call(
              identifier(bridgeName, expression.span, options.source),
              "acquireGraphConstruction",
              [checkedUse],
              expression.span,
              options.source,
            ),
            "create",
            args,
            expression.span,
            options.source,
          );
        }

        return call(
          optionsRuntime(options),
          "createRecordedAeoliaGraph",
          [...args, checkedUse],
          expression.span,
          options.source,
        );
      }

      if (options.renderTarget === "server" && !options.resumeContinuation) {
        const stateSite = options.renderComponent?.stateSites.get(expression);
        const sourceUse = options.renderComponent?.sourceUseSites.get(expression);
        const checkedSourceUse = sourceUse && !("resolution" in sourceUse) ? sourceUse : undefined;
        const checkedUse = checkedSourceUse
          ? resumeSourceUseObject(
              checkedSourceUse,
              expression.span,
              options.source,
              options.resumeSourceUseNames,
            )
          : undefined;
        const derivedSourcePlan =
          options.renderComponent?.derivedSourceCapturePlans.get(expression);

        if (derivedSourcePlan && !checkedSourceUse)
          throw new TypeError("A Derived resume plan has no exact checked source use");

        let actualSource: GeneratedNode;

        if (derivedSourcePlan && checkedSourceUse) {
          actualSource = recordResumeDerivedSourceCall(
            expression,
            checkedSourceUse,
            derivedSourcePlan,
            options,
            collectNames(options.renderComponent!.source),
          );
        } else {
          const actualCall: GeneratedNode = {
            type: "CallExpression",
            callee: generateExpression(expression.callee, options),
            arguments: expression.arguments.map((item) => generateArgument(item, options)),
            optional: expression.optional,
            ...loc(expression.span, options.source),
          };

          actualSource = checkedUse
            ? call(
                optionsRuntime(options),
                "recordResumeSource",
                [
                  runtimeOwner(options, expression.span),
                  checkedUse,
                  arrow([], actualCall, expression.span, options.source),
                ],
                expression.span,
                options.source,
              )
            : actualCall;
        }

        if (stateSite)
          return call(
            optionsRuntime(options),
            "recordResumeState",
            [
              runtimeOwner(options, expression.span),
              literal(stateSite, expression.span, options.source),
              actualSource,
            ],
            expression.span,
            options.source,
          );

        if (checkedUse) return actualSource;
      }

      if (
        options.renderTarget === "resume" &&
        options.resumeDeferredCallback &&
        options.ownerName
      ) {
        const deferredUse = options.renderComponent?.sourceUseSites.get(expression);

        if (
          deferredUse &&
          !("resolution" in deferredUse) &&
          (deferredUse.kind === "state" ||
            deferredUse.kind === "derived" ||
            deferredUse.kind === "query" ||
            deferredUse.kind === "channel" ||
            deferredUse.kind === "feed")
        ) {
          const deferredCall: GeneratedNode = {
            type: "CallExpression",
            callee: generateExpression(expression.callee, options),
            arguments: expression.arguments.map((item) => generateArgument(item, options)),
            optional: expression.optional,
            ...loc(expression.span, options.source),
          };
          const checkedUse = resumeSourceUseObject(
            deferredUse,
            expression.span,
            options.source,
            options.resumeSourceUseNames,
          );

          return call(
            optionsRuntime(options),
            "recordResumeSource",
            [
              runtimeOwner(options, expression.span),
              checkedUse,
              arrow([], deferredCall, expression.span, options.source),
            ],
            expression.span,
            options.source,
          );
        }
      }

      if (options.renderTarget === "resume" && options.resumePreparedSourcesName) {
        const sourceUse = options.renderComponent?.sourceUseSites.get(expression);

        if (
          sourceUse &&
          !("resolution" in sourceUse) &&
          sourceUse.id !== options.preparedSourceFactoryUseId
        )
          return {
            type: "CallExpression",
            callee: member(
              identifier(options.resumePreparedSourcesName, expression.span, options.source),
              "get",
              expression.span,
              options.source,
            ),
            arguments: [literal(sourceUse.id, expression.span, options.source)],
            optional: false,
            ...loc(expression.span, options.source),
          };
      }

      if (options.renderTarget === "server" && !options.resumeContinuation) {
        const continuation = options.renderComponent?.continuations.find(
          (item) => item.kind === "effect" && item.source === expression,
        );

        if (continuation)
          return call(
            optionsRuntime(options),
            "recordResumeEffect",
            [
              runtimeOwner(options, expression.span),
              literal(continuation.id, expression.span, options.source),
              arrow(
                [],
                captureValues(continuation.captures, expression.span, options, continuation),
                expression.span,
                options.source,
              ),
            ],
            expression.span,
            options.source,
          );
      }

      if (options.ownerName && isBeforeLeaveCall(expression, options.clientBindings)) {
        return call(
          optionsRuntime(options),
          "registerDeparture",
          [
            identifier(options.ownerName, expression.span, options.source),
            ...expression.arguments.map((item) => generateArgument(item, options)),
          ],
          expression.span,
          options.source,
        );
      }

      const qualifiedNativeUseCall = generateQualifiedNativeUseCall(expression, options);

      if (qualifiedNativeUseCall) return qualifiedNativeUseCall;

      return {
        type: "CallExpression",
        callee:
          (options.compatibleBinding || options.compatibleArtifact) &&
          expression.callee.kind === "identifier" &&
          options.bindingCells?.has(expression.callee.referenceId ?? "")
            ? {
                type: "SequenceExpression",
                expressions: [
                  literal(0, expression.span, options.source),
                  generateExpression(expression.callee, options),
                ],
              }
            : generateExpression(expression.callee, options),
        arguments: expression.arguments.map((item) => generateArgument(item, options)),
        optional: expression.optional,
        ...loc(expression.span, options.source),
      };
    case "new":
      return {
        type: "NewExpression",
        callee: generateExpression(expression.callee, options),
        arguments: expression.arguments.map((item) => generateArgument(item, options)),
        ...loc(expression.span, options.source),
      };
    case "assignment":
      return {
        type: "AssignmentExpression",
        operator: expression.operator,
        left: generateAssignmentTarget(expression.left, options),
        right: generateExpression(expression.right, options),
        ...loc(expression.span, options.source),
      };
    case "binary":
      return {
        type:
          expression.operator === "&&" ||
          expression.operator === "||" ||
          expression.operator === "??"
            ? "LogicalExpression"
            : "BinaryExpression",
        operator: expression.operator,
        left: generateExpression(expression.left, options),
        right: generateExpression(expression.right, options),
        ...loc(expression.span, options.source),
      };
    case "unary":
      return {
        type:
          expression.kind === "unary" && ["++", "--"].includes(expression.operator)
            ? "UpdateExpression"
            : "UnaryExpression",
        operator: expression.operator,
        argument: ["++", "--"].includes(expression.operator)
          ? generateAssignmentTarget(expression.argument, options)
          : generateExpression(expression.argument, options),
        prefix: expression.prefix,
        ...loc(expression.span, options.source),
      };
    case "conditional":
      return {
        type: "ConditionalExpression",
        test: generateExpression(expression.test, options),
        consequent: generateExpression(expression.consequent, options),
        alternate: generateExpression(expression.alternate, options),
        ...loc(expression.span, options.source),
      };
    case "arrow": {
      const callableName = nativeUseCallableNameFor(
        expression,
        options,
        options.nativeUseCallableSource === expression ? options.nativeUseCallableName : undefined,
      );
      const spanName = nativeUseSpanFor(expression, options, callableName, false, false);
      const callableOptions = {
        ...options,
        ...(options.renderTarget === "resume" && options.ownerName
          ? { resumeDeferredCallback: true }
          : {}),
        nativeUseSpanName: spanName,
        nativeUseCallableName: callableName,
        nativeUseCallableSource: expression,
        functionCreationNameContext: undefined,
      };
      const generated = generateArrowBody(expression, { ...callableOptions, asyncBody: false });
      const body =
        generated.type === "BlockStatement"
          ? generated
          : {
              type: "BlockStatement",
              body: [returnStatement(generated, expression.span, options.source)],
            };
      const instrumented = instrumentNativeUseBody(
        blockWithEntryBridges(body, metadataBridgeDeclarations(expression, callableOptions)),
        callableOptions,
        expression,
        callableName,
        spanName,
        expression.span,
      );
      const node = arrow(
        expression.parameters.map((item) => generatePattern(item, callableOptions)),
        instrumented,
        expression.span,
        options.source,
        expression.async,
      );

      recordNativeUseCallable(
        callableOptions,
        expression,
        node,
        callableName,
        expression.async,
        false,
        false,
      );
      return captureFunctionExpression(node, expression, options);
    }
    case "function-expression": {
      const callableName = nativeUseCallableNameFor(
        expression,
        options,
        expression.name ??
          (options.nativeUseCallableSource === expression
            ? options.nativeUseCallableName
            : undefined),
      );
      const spanName = nativeUseSpanFor(
        expression,
        options,
        callableName,
        expression.generator,
        false,
      );
      const functionOptions = {
        ...options,
        ...(options.renderTarget === "resume" && options.ownerName
          ? { resumeDeferredCallback: true }
          : {}),
        nativeUseSpanName: spanName,
        nativeUseCallableName: callableName,
        nativeUseCallableSource: expression,
        asyncBody: false,
        importOperandContext: undefined,
        functionCreationNameContext: undefined,
      };
      const generatedBody = block(expression.body, functionOptions, optionsRuntime(options));
      const node: GeneratedNode = {
        type: "FunctionExpression",
        id:
          expression.name === null
            ? null
            : identifier(expression.name, expression.span, options.source),
        generator: expression.generator,
        async: expression.async,
        expression: false,
        params: expression.parameters.map((item) => generatePattern(item, functionOptions)),
        body: instrumentNativeUseBody(
          blockWithEntryBridges(
            generatedBody,
            metadataBridgeDeclarations(expression, functionOptions),
          ),
          functionOptions,
          expression,
          callableName,
          spanName,
          expression.span,
        ),
        ...loc(expression.span, options.source),
      };

      recordNativeUseCallable(
        functionOptions,
        expression,
        node,
        callableName,
        expression.async,
        expression.generator,
        false,
      );
      return captureFunctionExpression(node, expression, options);
    }
    case "class":
      if (options.functionCreationComponentSource && options.nativeUseContext)
        options.nativeUseContext.unprovedReasons.add(
          "A compatible component contains class-created methods outside the finite callable-creation capture shape.",
        );

      return {
        type: "ClassExpression",
        id: expression.name ? identifier(expression.name, expression.span, options.source) : null,
        superClass: expression.superClass
          ? generateExpression(expression.superClass, options)
          : null,
        body: generateClassBody(expression.elements, options, {
          type: "Identifier",
          name: "_$",
          ...loc(expression.span, options.source),
        }),
        ...loc(expression.span, options.source),
      };
    case "object":
      return object(
        expression.properties.map((item) => propertyNode(item, options)),
        expression.span,
        options.source,
      );
    case "array":
      return array(
        expression.elements.map((item) => (item ? generateArgument(item, options) : null)),
        expression.span,
        options.source,
      );
  }
}

function generateArgument(
  argument: CanonicalArgument,
  options: IndexedGeneratedOptions,
  inlineRole: GeneratedFunctionCreationRole = options.functionCreationRole ?? "component-inline",
): GeneratedNode {
  if (argument.kind === "spread")
    return {
      type: "SpreadElement",
      argument: generateExpression(argument.argument, options),
      ...loc(argument.span, options.source),
    };

  const isFunctionArgument = argument.kind === "arrow" || argument.kind === "function-expression";

  return generateExpression(
    argument,
    isFunctionArgument && options.functionCreationComponentSource
      ? {
          ...options,
          functionCreationRole: inlineRole,
          functionCreationNameContext: { kind: "none" },
        }
      : options,
  );
}

function generateRequestOwnedImportExpression(
  expression: Extract<CanonicalExpression, { readonly kind: "import-expression" }>,
  site: RequestImportSiteBuilder,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const ownerName = options.ownerName;
  const ownerParameter = options.requestImportOwnerParameter;
  const bridgeName = options.requestImportBridgeName;
  const declarations = options.requestImportThunkDeclarations;

  if (!ownerName || !ownerParameter || !bridgeName || !declarations)
    throw new TypeError("A selected request import has no actual component Owner binding");

  if (options.renderComponent?.source !== site.actualComponent)
    throw new TypeError("A selected request import lost its checked component Owner");

  if (site.actualThunk) throw new TypeError("A selected request import was emitted more than once");

  const thunkImport = literalRequestImport(expression, site.specifier, options);
  const thunk = arrow([], thunkImport, site.span, options.source);
  const thunkDeclaration = constant(site.thunkName, thunk, options);
  const thunkDeclarators = thunkDeclaration.declarations;
  const thunkDeclarator = Array.isArray(thunkDeclarators)
    ? (thunkDeclarators[0] as GeneratedNode | undefined)
    : undefined;
  const thunkBinding = thunkDeclarator?.id;

  if (typeof thunkBinding !== "object" || thunkBinding === null)
    throw new TypeError("A request-import thunk has no generated const binding");

  const thunkReference = (): GeneratedNode => identifier(site.thunkName, site.span, options.source);
  const ownerReference = (): GeneratedNode => identifier(ownerName, site.span, options.source);
  const bridge = identifier(bridgeName, site.span, options.source);
  const ownerClassification = call(
    bridge,
    "isNativeRequestImportOwner",
    [ownerReference(), thunkReference()],
    site.span,
    options.source,
  );
  const ownedImport = call(
    identifier(bridgeName, site.span, options.source),
    "requestOwnedModuleImport",
    [ownerReference(), thunkReference()],
    site.span,
    options.source,
  );
  const fallbackImport = literalRequestImport(expression, site.specifier, options);

  site.actualOwnerParameter = ownerParameter;
  site.actualThunkDeclaration = thunkDeclaration;
  site.actualThunkBinding = thunkBinding as GeneratedNode;
  site.actualThunk = thunk;
  site.actualThunkImport = thunkImport;
  site.actualOwnerClassification = ownerClassification;
  site.actualOwnedImport = ownedImport;
  site.actualFallbackImport = fallbackImport;
  declarations.push(thunkDeclaration);

  return {
    type: "ConditionalExpression",
    test: ownerClassification,
    consequent: ownedImport,
    alternate: fallbackImport,
    ...loc(site.span, options.source),
  };
}

function literalRequestImport(
  expression: Extract<CanonicalExpression, { readonly kind: "import-expression" }>,
  specifier: string,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const node: GeneratedNode = {
    type: "ImportExpression",
    source: literal(specifier, expression.source.span, options.source),
    options: null,
    phase: null,
    ...loc(expression.span, options.source),
  };
  const capture = options.nativeImportCapture;

  if (capture)
    capture.facts.set(
      node,
      Object.freeze({
        kind: "dynamic-finite",
        importer: options.filename,
        specifiers: Object.freeze([specifier]),
        span: Object.freeze({ ...expression.span }),
      }),
    );

  return node;
}

function generateImportExpression(
  expression: Extract<CanonicalExpression, { kind: "import-expression" }>,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const requestImportSite = options.requestImportSites?.get(expression);

  if (requestImportSite)
    return generateRequestOwnedImportExpression(expression, requestImportSite, options);

  const constants = options.finiteImportConstants;

  if (!options.browserTarget || !constants) return generateNativeImport(expression, options);

  if (
    !options.nativeUseContext &&
    !options.nativeImportCapture &&
    expression.source.kind === "literal" &&
    typeof expression.source.value === "string" &&
    expression.options === null
  )
    return generateNativeImport(expression, options);

  const specifiers = enumerateFiniteImportSpecifiers(expression.source, constants);

  if (!specifiers?.length) return generateNativeImport(expression, options);

  const usedNames = options.generatedNames ?? new Set<string>();
  const sourceName = uniqueName("__hesperiaImportSource", usedNames);
  const optionsName = expression.options
    ? uniqueName("__hesperiaImportOptions", usedNames)
    : undefined;
  const errorName = uniqueName("__hesperiaImportError", usedNames);
  const hasAwait =
    containsAwaitExpression(expression.source) ||
    (expression.options !== null && containsAwaitExpression(expression.options));
  const componentOperands = hasAwait && options.asyncBody === true;
  const operandContext = componentOperands
    ? { captures: new Map<"this" | "arguments" | "new.target", string>(), names: usedNames }
    : undefined;
  const operandOptions = {
    ...options,
    asyncBody: componentOperands,
    ...(operandContext ? { importOperandContext: operandContext } : {}),
  };
  const sourceSpan = expression.source.span;
  const sourceDeclaration: GeneratedNode = {
    type: "VariableDeclaration",
    kind: "const",
    declarations: [
      {
        type: "VariableDeclarator",
        id: identifier(sourceName, sourceSpan, options.source),
        init: generateExpression(expression.source, operandOptions),
        ...loc(sourceSpan, options.source),
      },
    ],
    ...loc(sourceSpan, options.source),
  };
  const optionsDeclaration = expression.options
    ? {
        type: "VariableDeclaration",
        kind: "const",
        declarations: [
          {
            type: "VariableDeclarator",
            id: identifier(optionsName!, expression.options.span, options.source),
            init: generateExpression(expression.options, operandOptions),
            ...loc(expression.options.span, options.source),
          },
        ],
        ...loc(expression.options.span, options.source),
      }
    : null;
  const optionsValue = optionsName
    ? identifier(optionsName, expression.options!.span, options.source)
    : null;
  const branches = finiteImportBranches(specifiers, sourceName, optionsValue, expression, options);
  const statements: GeneratedNode[] = [];

  if (hasAwait && !componentOperands) {
    statements.push(sourceDeclaration);

    if (optionsDeclaration) statements.push(optionsDeclaration);

    statements.push({
      type: "ReturnStatement",
      argument: branches,
      ...loc(expression.span, options.source),
    });
  } else {
    statements.push({
      type: "TryStatement",
      block: {
        type: "BlockStatement",
        body: [
          sourceDeclaration,
          ...(optionsDeclaration ? [optionsDeclaration] : []),
          { type: "ReturnStatement", argument: branches, ...loc(expression.span, options.source) },
        ],
        ...loc(expression.span, options.source),
      },
      handler: {
        type: "CatchClause",
        param: identifier(errorName, expression.span, options.source),
        body: {
          type: "BlockStatement",
          body: [
            {
              type: "ReturnStatement",
              argument: rejectedPromise(errorName, expression.span, options),
              ...loc(expression.span, options.source),
            },
          ],
          ...loc(expression.span, options.source),
        },
        ...loc(expression.span, options.source),
      },
      finalizer: null,
      ...loc(expression.span, options.source),
    });
  }

  const captures = [...(operandContext?.captures ?? [])];
  const invocation: GeneratedNode = {
    type: "CallExpression",
    callee: {
      type: componentOperands ? "FunctionExpression" : "ArrowFunctionExpression",
      id: null,
      generator: componentOperands,
      async: hasAwait && !componentOperands,
      expression: false,
      params: captures.map(([, name]) => identifier(name, expression.span, options.source)),
      body: { type: "BlockStatement", body: statements, ...loc(expression.span, options.source) },
      ...loc(expression.span, options.source),
    },
    arguments: captures.map(([capture]) =>
      generateExpression(
        capture === "arguments"
          ? { kind: "identifier", name: "arguments", span: expression.span }
          : { kind: capture === "this" ? "this" : "new-target", span: expression.span },
        options,
      ),
    ),
    optional: false,
    ...loc(expression.span, options.source),
  };

  return componentOperands
    ? {
        type: "YieldExpression",
        argument: invocation,
        delegate: true,
        ...loc(expression.span, options.source),
      }
    : invocation;
}

function importOperandCapture(
  capture: "this" | "arguments" | "new.target",
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const context = options.importOperandContext!;
  let name = context.captures.get(capture);

  if (!name) {
    name = uniqueName(`__hesperiaImport_${capture.replace(".", "_")}`, context.names);

    context.captures.set(capture, name);
  }

  return identifier(name, span, options.source);
}

function generateNativeImport(
  expression: Extract<CanonicalExpression, { kind: "import-expression" }>,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const node: GeneratedNode = {
    type: "ImportExpression",
    source: generateExpression(expression.source, options),
    options: expression.options ? generateExpression(expression.options, options) : null,
    phase: null,
    ...loc(expression.span, options.source),
  };
  const capture = options.nativeImportCapture;

  if (options.nativeUseContext)
    options.nativeUseContext.unprovedReasons.add(
      "A native dynamic import has no finite emitted target site.",
    );

  if (capture) {
    const specifiers = enumerateFiniteImportSpecifiers(expression.source, capture.constants);
    const span = Object.freeze({ ...expression.span });

    capture.facts.set(
      node,
      specifiers?.length
        ? Object.freeze({
            kind: "dynamic-finite" as const,
            importer: options.filename,
            specifiers: Object.freeze([...specifiers]),
            span,
          })
        : Object.freeze({
            kind: "dynamic-unbounded" as const,
            importer: options.filename,
            span,
          }),
    );
  }

  return node;
}

function finiteImportBranches(
  specifiers: readonly string[],
  sourceName: string,
  optionsValue: GeneratedNode | null,
  expression: Extract<CanonicalExpression, { readonly kind: "import-expression" }>,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const span = expression.span;
  const fallback = rejectedPromiseWithMessage(
    "Dynamic import source escaped its finite target set.",
    span,
    options,
  );
  let alternate = fallback;

  for (let index = specifiers.length - 1; index >= 0; index--) {
    const specifier = specifiers[index]!;

    alternate = {
      type: "ConditionalExpression",
      test: {
        type: "BinaryExpression",
        operator: "===",
        left: identifier(sourceName, span, options.source),
        right: literal(specifier, span, options.source),
        ...loc(span, options.source),
      },
      consequent: trackedNativeUseImport(expression, specifier, optionsValue, span, options),
      alternate,
      ...loc(span, options.source),
    };
  }

  return alternate;
}

function trackedNativeUseImport(
  expression: Extract<CanonicalExpression, { readonly kind: "import-expression" }>,
  specifier: string,
  optionsValue: GeneratedNode | null,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const importNode: GeneratedNode = {
    type: "ImportExpression",
    source: literal(specifier, span, options.source),
    options: optionsValue,
    phase: null,
    ...loc(span, options.source),
  };
  const context = options.nativeUseContext;

  if (!context) return importNode;

  const siteId = managedNativeUseSiteId(context, expression, specifier);

  if (!siteId || !options.nativeUseSpanName || !options.nativeUseCallableSource) {
    context.unprovedReasons.add(
      "A finite native import has no exact generated execution-span owner.",
    );
    return importNode;
  }

  context.sites.push(
    Object.freeze({
      siteId,
      actualNode: importNode,
      actualSource: expression,
      span: Object.freeze({ ...span }),
      specifier,
      assetAttemptId: context.assetAttemptId!,
      callableSource: options.nativeUseCallableSource,
    }),
  );

  const names = options.generatedNames ?? new Set<string>();
  const ticketName = uniqueName("__hesperiaNativeImportTicket", names);
  const promiseName = uniqueName("__hesperiaNativeImportPromise", names);
  const errorName = uniqueName("__hesperiaNativeImportError", names);
  const port = identifier(context.portName, span, options.source);
  const ticket = identifier(ticketName, span, options.source);
  const promise = identifier(promiseName, span, options.source);
  const reportFailure = call(
    port,
    "threw",
    [ticket, identifier(errorName, span, options.source)],
    span,
    options.source,
  );
  const assignment: GeneratedNode = {
    type: "ExpressionStatement",
    expression: {
      type: "AssignmentExpression",
      operator: "=",
      left: promise,
      right: importNode,
      ...loc(span, options.source),
    },
    ...loc(span, options.source),
  };
  const catchBody: GeneratedNode = {
    type: "BlockStatement",
    body: [
      {
        type: "TryStatement",
        block: {
          type: "BlockStatement",
          body: [{ type: "ExpressionStatement", expression: reportFailure }],
        },
        handler: { type: "CatchClause", param: null, body: { type: "BlockStatement", body: [] } },
        finalizer: null,
      },
      {
        type: "ThrowStatement",
        argument: identifier(errorName, span, options.source),
        ...loc(span, options.source),
      },
    ],
    ...loc(span, options.source),
  };
  const observer = call(port, "observe", [ticket, promise], span, options.source);
  const body: GeneratedNode[] = [
    constant(
      ticketName,
      call(
        port,
        "reserve",
        [
          identifier(options.nativeUseSpanName, span, options.source),
          literal(siteId, span, options.source),
        ],
        span,
        options.source,
      ),
      options,
    ),
    {
      type: "VariableDeclaration",
      kind: "let",
      declarations: [
        { type: "VariableDeclarator", id: promise, init: null, ...loc(span, options.source) },
      ],
      ...loc(span, options.source),
    },
    {
      type: "TryStatement",
      block: { type: "BlockStatement", body: [assignment], ...loc(span, options.source) },
      handler: {
        type: "CatchClause",
        param: identifier(errorName, span, options.source),
        body: catchBody,
        ...loc(span, options.source),
      },
      finalizer: null,
      ...loc(span, options.source),
    },
    {
      type: "TryStatement",
      block: {
        type: "BlockStatement",
        body: [{ type: "ExpressionStatement", expression: observer }],
        ...loc(span, options.source),
      },
      handler: {
        type: "CatchClause",
        param: null,
        body: { type: "BlockStatement", body: [] },
        ...loc(span, options.source),
      },
      finalizer: null,
      ...loc(span, options.source),
    },
    returnStatement(promise, span, options.source),
  ];

  return {
    type: "CallExpression",
    callee: arrow(
      [],
      { type: "BlockStatement", body, ...loc(span, options.source) },
      span,
      options.source,
    ),
    arguments: [],
    optional: false,
    ...loc(span, options.source),
  };
}

function managedNativeUseSiteId(
  context: NativeUseGenerationContext,
  expression: Extract<CanonicalExpression, { readonly kind: "import-expression" }>,
  specifier: string,
): string | undefined {
  const siteId = managedNativeUseSiteIdForSourceSite(
    context.filename,
    expression.span,
    specifier,
    context.assetAttemptId,
  );

  if (!siteId) {
    context.unprovedReasons.add(
      "Native import sites require the original immutable UUIDv4 asset attempt.",
    );
    return undefined;
  }

  return siteId;
}

/** @internal Derive the same attempt-scoped identity for a genuine producer-owned UTF-16 site. */
export function managedNativeUseSiteIdForSourceSite(
  filename: string,
  span: SourceSpan,
  specifier: string,
  assetAttemptId: string | undefined,
): string | undefined {
  if (
    !filename ||
    !specifier ||
    !assetAttemptId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(assetAttemptId) ||
    !Number.isSafeInteger(span.start) ||
    !Number.isSafeInteger(span.end) ||
    span.start < 0 ||
    span.end <= span.start
  )
    return undefined;

  const identity = JSON.stringify([filename, span.start, span.end, specifier, assetAttemptId]);

  return createHash("sha256").update(identity, "utf8").digest("hex");
}

export function managedFunctionCreationSiteIdForSourceSite(
  filename: string,
  span: SourceSpan,
  role: GeneratedFunctionCreationRole,
  discriminator: string,
  assetAttemptId: string | undefined,
): string | undefined {
  if (
    !filename ||
    !discriminator ||
    !assetAttemptId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(assetAttemptId) ||
    !Number.isSafeInteger(span.start) ||
    !Number.isSafeInteger(span.end) ||
    span.start < 0 ||
    span.end <= span.start
  )
    return undefined;

  const identity = JSON.stringify([
    "hesperia-function-creation-v1",
    filename,
    span.start,
    span.end,
    role,
    discriminator,
    assetAttemptId,
  ]);

  return createHash("sha256").update(identity, "utf8").digest("hex");
}

function captureGeneratedFunctionCreation(
  actualFunction: GeneratedNode,
  actualCallable: GeneratedNode,
  actualOwner: GeneratedNode,
  actualSource: object,
  sourceSpan: SourceSpan,
  options: IndexedGeneratedOptions,
  role: GeneratedFunctionCreationRole,
  placement: GeneratedFunctionCreationPlacement,
  discriminator: string,
  functionName?: string,
): GeneratedNode {
  const context = options.nativeUseContext;
  const componentSource = options.functionCreationComponentSource;
  const preservation = componentSource && context?.componentPreservations.get(componentSource);
  const ordinal = context?.nextFunctionCreationOrdinal ?? 0;

  if (context) context.nextFunctionCreationOrdinal++;
  const siteDiscriminator = `${discriminator}:${ordinal}`;
  const siteId =
    context &&
    managedFunctionCreationSiteIdForSourceSite(
      context.filename,
      sourceSpan,
      role,
      siteDiscriminator,
      context.assetAttemptId,
    );
  const actualOwnerType = (actualOwner as { readonly type?: unknown }).type;
  const ownerKind =
    actualOwnerType === "Identifier"
      ? options.compatibleBinding
        ? ("owner-local" as const)
        : ("owner-binding" as const)
      : actualOwnerType === "CallExpression"
        ? ("environment-read" as const)
        : undefined;

  if (!context || !componentSource || !preservation || !siteId || !ownerKind) {
    context?.unprovedReasons.add(
      "A compatible callable creation has no exact attempt-scoped component site.",
    );
    return actualCallable;
  }

  const operation = call(
    optionsRuntime(options),
    "__captureDevelopmentCallable",
    [actualOwner, actualCallable, literal(siteId, sourceSpan, options.source)],
    sourceSpan,
    options.source,
  );

  context.functionCreations.push(
    Object.freeze({
      siteId,
      discriminator: siteDiscriminator,
      actualOperation: operation,
      actualFunction,
      actualCallable,
      actualOwner,
      actualSource,
      componentSource,
      componentPreservation: preservation,
      sourceSpan: Object.freeze({ ...sourceSpan }),
      role,
      placement,
      ownerKind,
      ...(functionName === undefined ? {} : { functionName }),
    }),
  );
  return operation;
}

function captureFunctionExpression(
  actualFunction: GeneratedNode,
  actualSource: CanonicalExpression,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const role = options.functionCreationRole;

  if (!options.functionCreationComponentSource) return actualFunction;
  if (options.functionCreationSuppressedSource === actualSource) return actualFunction;

  if (!role) {
    options.nativeUseContext?.unprovedReasons.add(
      "A compatible inline function has no finite compiler-qualified creation role.",
    );
    return actualFunction;
  }

  const nameContext = options.functionCreationNameContext;

  if (!nameContext) {
    options.nativeUseContext?.unprovedReasons.add(
      "A compatible inline function has no proven name-preserving creation context.",
    );
    return actualFunction;
  }

  const explicitName =
    actualFunction.type === "FunctionExpression" &&
    astGeneratedIdentifierName(actualFunction.id) !== undefined;
  const inferredName =
    nameContext.kind === "inferred" && !explicitName ? nameContext.name : undefined;
  let actualCallable = actualFunction;
  let placement: GeneratedFunctionCreationPlacement = "direct-expression";

  if (inferredName !== undefined) {
    const holder = object(
      [ownProperty(inferredName, actualFunction, actualSource.span, options.source)],
      actualSource.span,
      options.source,
    );

    actualCallable = {
      type: "MemberExpression",
      object: holder,
      property: literal(inferredName, actualSource.span, options.source),
      computed: true,
      optional: false,
      ...loc(actualSource.span, options.source),
    };
    placement = "property-value";
  }

  return captureGeneratedFunctionCreation(
    actualFunction,
    actualCallable,
    identifier(options.ownerName ?? "owner", actualSource.span, options.source),
    actualSource,
    actualSource.span,
    options,
    role,
    placement,
    `${role}:${actualSource.kind}`,
    inferredName,
  );
}

function astGeneratedIdentifierName(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as { readonly type?: unknown; readonly name?: unknown };

  return record.type === "Identifier" && typeof record.name === "string" ? record.name : undefined;
}

function rejectedPromise(
  errorName: string,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  return {
    type: "CallExpression",
    callee: {
      type: "ArrowFunctionExpression",
      id: null,
      generator: false,
      async: true,
      expression: false,
      params: [],
      body: {
        type: "BlockStatement",
        body: [
          {
            type: "ThrowStatement",
            argument: identifier(errorName, span, options.source),
            ...loc(span, options.source),
          },
        ],
        ...loc(span, options.source),
      },
      ...loc(span, options.source),
    },
    arguments: [],
    optional: false,
    ...loc(span, options.source),
  };
}

function rejectedPromiseWithMessage(
  message: string,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  return {
    type: "CallExpression",
    callee: {
      type: "ArrowFunctionExpression",
      id: null,
      generator: false,
      async: true,
      expression: false,
      params: [],
      body: {
        type: "BlockStatement",
        body: [
          {
            type: "ThrowStatement",
            argument: {
              type: "NewExpression",
              callee: identifier("TypeError", span, options.source),
              arguments: [literal(message, span, options.source)],
              ...loc(span, options.source),
            },
            ...loc(span, options.source),
          },
        ],
        ...loc(span, options.source),
      },
      ...loc(span, options.source),
    },
    arguments: [],
    optional: false,
    ...loc(span, options.source),
  };
}

function containsResumeSuspension(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsResumeSuspension);
  if (!isRecord(value) || isFunction(value)) return false;
  if (value.kind === "await" || value.kind === "yield") return true;
  return Object.entries(value).some(
    ([key, child]) => key !== "span" && key !== "diagnostics" && containsResumeSuspension(child),
  );
}

function containsAwaitExpression(value: CanonicalExpression): boolean {
  if (value.kind === "await") return true;

  if (value.kind === "yield")
    return value.expression ? containsAwaitExpression(value.expression) : false;

  if (value.kind === "arrow" || value.kind === "function-expression") return false;

  if (value.kind === "template") return value.expressions.some(containsAwaitExpression);

  if (value.kind === "sequence") return value.expressions.some(containsAwaitExpression);

  if (value.kind === "member")
    return (
      containsAwaitExpression(value.object) ||
      (value.computed && containsAwaitExpression(value.property))
    );

  if (value.kind === "call" || value.kind === "new")
    return (
      containsAwaitExpression(value.callee) ||
      value.arguments.some((item) =>
        containsResumeSuspension(item.kind === "spread" ? item.argument : item),
      )
    );

  if (value.kind === "assignment" || value.kind === "binary")
    return containsAwaitExpression(value.left) || containsAwaitExpression(value.right);

  if (value.kind === "unary") return containsAwaitExpression(value.argument);

  if (value.kind === "conditional")
    return (
      containsAwaitExpression(value.test) ||
      containsAwaitExpression(value.consequent) ||
      containsAwaitExpression(value.alternate)
    );

  if (value.kind === "object")
    return value.properties.some((item) =>
      item.kind === "spread"
        ? containsAwaitExpression(item.argument)
        : (item.computed && typeof item.key !== "string" && containsAwaitExpression(item.key)) ||
          containsAwaitExpression(item.value),
    );

  if (value.kind === "array")
    return value.elements.some(
      (item) =>
        item !== null && containsResumeSuspension(item.kind === "spread" ? item.argument : item),
    );

  return false;
}

function generateAssignmentTarget(
  expression: CanonicalExpression,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  if (expression.kind !== "identifier" && expression.kind !== "member")
    return generateExpression(expression, options);

  if (expression.kind === "identifier") {
    const cell = expression.referenceId
      ? options.bindingCells?.get(expression.referenceId)
      : undefined;

    if (cell)
      return member(
        identifier(cell, expression.span, options.source),
        "value",
        expression.span,
        options.source,
      );

    const alias = expression.referenceId
      ? options.bindingAliases?.get(expression.referenceId)
      : undefined;

    return identifier(alias ?? expression.name, expression.span, options.source);
  }

  return {
    type: "MemberExpression",
    object: generateExpression(expression.object, options),
    property: generateExpression(expression.property, options),
    computed: expression.computed,
    optional: false,
    ...loc(expression.span, options.source),
  };
}

function isBeforeLeaveCall(
  expression: Extract<CanonicalExpression, { kind: "call" }>,
  bindings: ReadonlyMap<string, ClientBinding>,
): boolean {
  return isBeforeLeaveReference(expression.callee, bindings);
}

function isBeforeLeaveReference(
  expression: CanonicalExpression,
  bindings: ReadonlyMap<string, ClientBinding>,
): boolean {
  if (expression.kind === "identifier" && expression.referenceId)
    return bindings.get(expression.referenceId)?.kind === "navigation-marker";

  if (
    expression.kind !== "member" ||
    expression.computed ||
    expression.property.kind !== "identifier" ||
    expression.property.name !== "beforeLeave"
  )
    return false;

  const namespace = expression.object;

  return (
    namespace.kind === "identifier" &&
    namespace.referenceId !== undefined &&
    bindings.get(namespace.referenceId)?.kind === "navigation-namespace"
  );
}

function ownerBoundBeforeLeaveValue(
  expression: CanonicalExpression,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const checkName = "__hesperiaDepartureCheck";
  const check = identifier(checkName, expression.span, options.source);

  return arrow(
    [check],
    call(
      optionsRuntime(options),
      "registerDeparture",
      [
        identifier(options.ownerName ?? "owner", expression.span, options.source),
        identifier(checkName, expression.span, options.source),
      ],
      expression.span,
      options.source,
    ),
    expression.span,
    options.source,
  );
}

function propertyNode(
  propertyValue: CanonicalProperty,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  if (propertyValue.kind === "spread")
    return {
      type: "SpreadElement",
      argument: generateExpression(propertyValue.argument, options),
      ...loc(propertyValue.span, options.source),
    };

  const isFunctionValue =
    propertyValue.value.kind === "arrow" || propertyValue.value.kind === "function-expression";
  const valueOptions =
    isFunctionValue && options.functionCreationComponentSource
      ? {
          ...options,
          functionCreationRole: options.functionCreationRole ?? "component-inline",
          functionCreationNameContext:
            propertyValue.method !== true &&
            typeof propertyValue.key === "string" &&
            (propertyValue.propertyKind ?? "init") === "init"
              ? { kind: "inferred" as const, name: propertyValue.key }
              : undefined,
        }
      : propertyValue.method === true
        ? { ...options, asyncBody: false }
        : options;
  const value = generateExpression(propertyValue.value, valueOptions);
  const result = property(
    typeof propertyValue.key === "string" ? propertyValue.key : "",
    value,
    propertyValue.span,
    options.source,
  );
  const withKey =
    typeof propertyValue.key === "string"
      ? result
      : {
          ...result,
          key: generateExpression(propertyValue.key, options),
          computed: propertyValue.computed,
        };

  return {
    ...withKey,
    kind: propertyValue.propertyKind ?? "init",
    method: propertyValue.method === true,
  };
}

function generateArrowBody(
  value: Extract<CanonicalExpression, { kind: "arrow" }>,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  if (!value.expressionBody)
    return block(value.body as CanonicalStatementBlock, options, optionsRuntime(options));

  if (isCanonicalChild(value.body))
    return generateChild(value.body, options, runtimeOwner(options, value.span));

  return generateExpression(value.body as CanonicalExpression, options);
}

function generateArrowComponent(
  value: Extract<CanonicalExpression, { kind: "arrow" }>,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  return generateComponentExpression(value, options);
}

function generateFunctionExpressionComponent(
  value: Extract<CanonicalExpression, { kind: "function-expression" }>,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  return generateComponentExpression(value, options);
}

function generateComponentValue(
  expression: CanonicalExpression,
  options: IndexedGeneratedOptions,
): GeneratedNode | undefined {
  if (!componentFactoryExpression(expression)) return;

  const lowerFinal = (value: CanonicalExpression): GeneratedNode => {
    if (value.kind === "sequence") {
      const finalIndex = value.expressions.length - 1;

      return {
        type: "SequenceExpression",
        expressions: value.expressions.map((item, index) =>
          index === finalIndex ? lowerFinal(item) : generateExpression(item, options),
        ),
        ...loc(value.span, options.source),
      };
    }

    if (isComponentArrow(value)) return generateArrowComponent(value, options);

    if (isComponentFunctionExpression(value))
      return generateFunctionExpressionComponent(value, options);

    return generateExpression(value, options);
  };

  return lowerFinal(expression);
}

type ComponentExpression =
  | Extract<CanonicalExpression, { kind: "arrow" }>
  | Extract<CanonicalExpression, { kind: "function-expression" }>;

function generateComponentExpression(
  value: ComponentExpression,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const usedNames = collectNames(value);
  const renderComponent = options.renderAnalysis?.components.get(value);
  const metadataBridgeNameMap =
    options.renderTarget === "server" && renderComponent
      ? metadataBridgeNames(renderComponent, usedNames)
      : undefined;
  const compatibleComponent = options.compatibleAnalysis?.facts.evaluationSafe
    ? options.compatibleAnalysis.components.get(value)
    : undefined;
  const ownerName = uniqueName("owner", usedNames);
  const owner = identifier(ownerName, value.span, options.source);
  const selfName =
    value.kind === "function-expression" && value.name !== null
      ? uniqueName("__component", usedNames)
      : undefined;
  const useCallableName = nativeUseCallableNameFor(
    value,
    options,
    (options.nativeUseCallableSource === value ? options.nativeUseCallableName : undefined) ??
      selfName,
  );
  const useSpanName = nativeUseSpanFor(value, options, useCallableName, false, value.async);
  const nativeUseOptions = options.nativeUseContext
    ? {
        nativeUseSpanName: useSpanName,
        nativeUseCallableName: useCallableName,
        nativeUseCallableSource: value,
      }
    : {};
  const bindingAliases = new Map(options.bindingAliases ?? []);

  if (value.kind === "function-expression" && selfName && value.nameBindingId)
    bindingAliases.set(value.nameBindingId, selfName);

  const clientCapability = generateClientCapability(
    options.clientBindings,
    ownerName,
    usedNames,
    value.span,
    options,
    optionsRuntime(options),
  );
  const clients = clientCapability?.declarations ?? [];
  const sourceBranchFlags = generatedResumeSourceBranchFlags(
    renderComponent,
    usedNames,
    value.span,
    options,
  );
  const bodyOptions: IndexedGeneratedOptions = {
    ...options,
    ...nativeUseOptions,
    resumeSourceBranchFlags: sourceBranchFlags.names,
    metadataBridgeNames: metadataBridgeNameMap,
    asyncBody: value.async,
    nativeFactories: new Map<string, GeneratedNode>(),
    nativeFactoryDeclarations: [],
    ownerName,
    requestImportOwnerParameter: owner,
    clientCapabilityName: clientCapability?.name,
    renderComponent,
    compatibleComponent,
    functionCreationComponentSource: compatibleComponent?.source,
    functionCreationNameContext: undefined,
    ...(bindingAliases.size ? { bindingAliases } : {}),
  };
  const generatedStatements =
    value.kind === "arrow" && value.expressionBody
      ? [
          returnStatement(
            renderComponent && options.renderTarget === "server"
              ? captureRender(
                  isCanonicalChild(value.body)
                    ? generateChild(value.body, bodyOptions, owner)
                    : generateExpression(value.body as CanonicalExpression, bodyOptions),
                  renderComponent.continuations.find((item) => item.source === value)!,
                  bodyOptions,
                )
              : isCanonicalChild(value.body)
                ? generateChild(value.body, bodyOptions, owner)
                : generateExpression(value.body as CanonicalExpression, bodyOptions),
            value.span,
            options.source,
          ),
        ]
      : ((block(value.body as CanonicalStatementBlock, bodyOptions, optionsRuntime(options))
          .body as GeneratedNode[]) ?? []);

  generatedStatements.push(...captureFallthrough(bodyOptions));
  const generatedBody: GeneratedNode = {
    type: "BlockStatement",
    body: [
      ...(!value.async
        ? styleOwnerBinding(
            owner,
            value.span,
            options,
            options.styleComponentName ??
              (value.kind === "function-expression" ? (value.name ?? undefined) : undefined),
          )
        : []),
      ...clients,
      ...compatibleEnvironment(bodyOptions),
      ...(bodyOptions.nativeFactoryDeclarations ?? []),
      ...sourceBranchFlags.declarations,
      ...(value.kind === "arrow" && value.expressionBody
        ? metadataBridgeDeclarations(value, bodyOptions)
        : []),
      ...generatedStatements,
    ],
    ...loc(value.span, options.source),
  };
  const body = instrumentNativeUseBody(
    generatedBody,
    bodyOptions,
    value,
    useCallableName,
    useSpanName,
    value.span,
  );
  const asyncGenerator: GeneratedNode = {
    type: "FunctionExpression",
    id: null,
    generator: true,
    async: false,
    expression: false,
    params: [],
    body,
    ...loc(value.span, options.source),
  };
  const factoryBody = value.async
    ? call(
        optionsRuntime(options),
        "runAsyncBody",
        [owner, asyncGenerator],
        value.span,
        options.source,
      )
    : body;
  const componentBodyCallable: GeneratedNode = {
    type: "ArrowFunctionExpression",
    id: null,
    generator: false,
    async: false,
    expression: false,
    params: [
      owner,
      ...value.parameters.map((item) =>
        generatePattern(item, {
          ...options,
          bindingAliases,
          ownerName,
          clientCapabilityName: clientCapability?.name,
          clientCapabilityInline: true,
        }),
      ),
    ],
    body: value.async
      ? {
          type: "BlockStatement",
          body: [
            ...styleOwnerBinding(
              owner,
              value.span,
              options,
              options.styleComponentName ??
                (value.kind === "function-expression" ? (value.name ?? undefined) : undefined),
            ),
            returnStatement(factoryBody, value.span, options.source),
          ],
          ...loc(value.span, options.source),
        }
      : factoryBody,
    ...loc(value.span, options.source),
  };
  const registered = projectPolicyDefinition(
    call(
      optionsRuntime(options),
      "defineComponent",
      [
        componentBodyCallable,
        ...componentOptions(value.props, value.async, value.span, {
          ...options,
          renderComponent,
          compatibleComponent,
        }),
      ],
      value.span,
      options.source,
    ),
    options,
    value.span,
  );

  const arrayDefinition = options.renderedArrayDefinitions?.get(value);
  const definition = arrayDefinition
    ? assignResumeDefinition(arrayDefinition, registered, value.span, options)
    : registered;

  recordNativeUseCallable(
    bodyOptions,
    value,
    componentBodyCallable,
    useCallableName,
    value.async,
    false,
    value.async,
  );

  if (!selfName) return definition;

  const self = identifier(selfName, value.span, options.source);
  const defineSelf: GeneratedNode = {
    type: "VariableDeclaration",
    kind: "const",
    declarations: [
      {
        type: "VariableDeclarator",
        id: self,
        init: definition,
        ...loc(value.span, options.source),
      },
    ],
    ...loc(value.span, options.source),
  };
  const factory = arrow(
    [],
    {
      type: "BlockStatement",
      body: [defineSelf, returnStatement(self, value.span, options.source)],
      ...loc(value.span, options.source),
    },
    value.span,
    options.source,
  );

  return {
    type: "CallExpression",
    callee: factory,
    arguments: [],
    optional: false,
    ...loc(value.span, options.source),
  };
}

function optionsRuntime(options: IndexedGeneratedOptions): GeneratedNode {
  return identifier("_$", emptySpan(), options.source);
}

function projectPolicyDefinition(
  definition: GeneratedNode,
  options: IndexedGeneratedOptions,
  span: SourceSpan,
): GeneratedNode {
  const policy = call(
    optionsRuntime(options),
    "registerProjectPolicy",
    [
      definition,
      object(
        [
          property(
            "allowUnsafeEmbed",
            literal(options.allowUnsafeEmbed === true, span, options.source),
            span,
            options.source,
          ),
          property(
            "channelDefaults",
            object(
              [
                property(
                  "sendTimeoutMs",
                  literal(options.channelDefaults.sendTimeoutMs, span, options.source),
                  span,
                  options.source,
                ),
                property(
                  "maxPendingSends",
                  literal(options.channelDefaults.maxPendingSends, span, options.source),
                  span,
                  options.source,
                ),
              ],
              span,
              options.source,
            ),
            span,
            options.source,
          ),
        ],
        span,
        options.source,
      ),
    ],
    span,
    options.source,
  );

  if (!options.styleRuntimeName || !options.styleEntryId) return policy;

  const local = identifier("__definition", span, options.source);

  return {
    type: "CallExpression",
    callee: arrow(
      [local],
      {
        type: "BlockStatement",
        body: [
          {
            type: "ExpressionStatement",
            expression: call(
              styleRuntime(options),
              "bindEntry",
              [local, literal(options.styleEntryId, span, options.source)],
              span,
              options.source,
            ),
          },
          returnStatement(local, span, options.source),
        ],
      },
      span,
      options.source,
    ),
    arguments: [policy],
    optional: false,
    ...loc(span, options.source),
  };
}

function styleRuntime(options: IndexedGeneratedOptions): GeneratedNode {
  if (!options.styleRuntimeName) throw new TypeError("Missing generated style runtime name");

  return {
    type: "MemberExpression",
    object: identifier(options.styleRuntimeName, emptySpan(), options.source),
    property: identifier("styles", emptySpan(), options.source),
    computed: false,
    optional: false,
  };
}

function styleOwnerBinding(
  owner: GeneratedNode,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
  name?: string,
): GeneratedNode[] {
  const ownerId = `${options.styleIdentity ?? options.filename}#${span.start}`;

  options.styleOwners?.set(ownerId, name);

  if (!options.styleRuntimeName) return [];

  return [
    {
      type: "ExpressionStatement",
      expression: call(
        styleRuntime(options),
        "bindStyles",
        [owner, literal(ownerId, span, options.source)],
        span,
        options.source,
      ),
      ...loc(span, options.source),
    },
  ];
}

function componentOptions(
  propsSchema: Readonly<Record<string, import("hesperia/runtime").PropSchema>> | undefined,
  async: boolean,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode[] {
  const entries: GeneratedNode[] = [];

  if (options.compatibleComponent) {
    const component = options.compatibleComponent;
    const fields: GeneratedNode[] = [
      property(
        "preservation",
        literal(component.preservation, span, options.source),
        span,
        options.source,
      ),
      property(
        "rebind",
        identifier(options.compatibleNames!.get(component.source)!, span, options.source),
        span,
        options.source,
      ),
    ];
    const creationContext = options.nativeUseContext;

    if (creationContext && creationContext.assetAttemptId) {
      const sites = creationContext.functionCreations.filter(
        (site) => site.componentSource === component.source,
      );
      const siteIds = sites.map((site) => site.siteId);
      const uniqueSiteIds = new Set(siteIds);

      if (uniqueSiteIds.size !== siteIds.length)
        creationContext.unprovedReasons.add(
          "A compatible component has duplicate function-creation site identities.",
        );

      const manifestProperty = property(
        "__hesperiaFunctionCreations",
        array(
          siteIds.map((siteId) => literal(siteId, span, options.source)),
          span,
          options.source,
        ),
        span,
        options.source,
      );

      fields.push(manifestProperty);
    }

    if (!options.compatibleArtifact)
      fields.push(
        property(
          "imports",
          identifier(options.compatibleImportsName!, span, options.source),
          span,
          options.source,
        ),
      );

    const compatibleOptions = object(fields, span, options.source);

    if (creationContext && creationContext.assetAttemptId) {
      const sites = creationContext.functionCreations.filter(
        (site) => site.componentSource === component.source,
      );

      creationContext.functionCreationManifests.push(
        Object.freeze({
          componentSource: component.source,
          componentPreservation: component.preservation,
          actualCompatibleOptions: compatibleOptions,
          actualManifestProperty: fields.find((field) => {
            const key = astGeneratedIdentifierName((field as { readonly key?: unknown }).key);

            return key === "__hesperiaFunctionCreations";
          })!,
          siteIds: Object.freeze(sites.map((site) => site.siteId)),
        }),
      );
    }

    entries.push(property("compatible", compatibleOptions, span, options.source));
  }

  if (options.renderComponent) {
    const manifestName = options.structuralSiteManifestNames?.get(options.renderComponent.source);

    if (manifestName)
      entries.push(
        property(
          "structuralSites",
          identifier(manifestName, span, options.source),
          span,
          options.source,
        ),
      );
  }

  if (options.renderComponent) {
    const prepareName = options.structuralSitePrepareNames?.get(options.renderComponent.source);

    if (prepareName)
      entries.push(
        property(
          "prepareStructuralSite",
          identifier(prepareName, span, options.source),
          span,
          options.source,
        ),
      );
  }

  if (options.renderTarget && options.renderComponent) {
    if (async) {
      const fragments: GeneratedNode[] = [];

      for (const continuation of options.renderComponent.continuations) {
        const output = continuation.value;

        if (
          continuation.kind !== "render" ||
          !output ||
          !isCanonicalChild(output) ||
          output.kind !== "fragment" ||
          !output.children.length ||
          !output.children.every((item) => item.kind === "element" && item.namespace === "html")
        )
          continue;

        const occurrences = output.children.map((item) => item.occurrence);

        if (new Set(occurrences).size !== occurrences.length) continue;

        fragments.push(
          object(
            [
              property(
                "continuationId",
                literal(continuation.id, span, options.source),
                span,
                options.source,
              ),
              property(
                "fragmentOccurrence",
                literal(output.occurrence, span, options.source),
                span,
                options.source,
              ),
              property(
                "elementOccurrences",
                array(
                  occurrences.map((id) => literal(id, span, options.source)),
                  span,
                  options.source,
                ),
                span,
                options.source,
              ),
            ],
            span,
            options.source,
          ),
        );
      }

      if (fragments.length)
        entries.push(
          property(
            "asyncSlotFragments",
            array(fragments, span, options.source),
            span,
            options.source,
          ),
        );
    }

    const aliases = options.renderComponent.continuations.flatMap((continuation) =>
      continuation.captures.flatMap((capture) =>
        capture.renderedArrayAlias
          ? [{ continuation, capture, alias: capture.renderedArrayAlias }]
          : [],
      ),
    );

    if (aliases.length)
      entries.push(
        property(
          "renderedArrayAliases",
          array(
            aliases.map(({ continuation, capture, alias }) =>
              object(
                [
                  property(
                    "continuationId",
                    literal(continuation.id, span, options.source),
                    span,
                    options.source,
                  ),
                  property(
                    "captureId",
                    literal(capture.id, span, options.source),
                    span,
                    options.source,
                  ),
                  property(
                    "bindingId",
                    literal(alias.bindingId, span, options.source),
                    span,
                    options.source,
                  ),
                  property(
                    "fragmentOccurrence",
                    literal(alias.fragmentOccurrence, span, options.source),
                    span,
                    options.source,
                  ),
                  property(
                    "elementOccurrences",
                    array(
                      alias.elementOccurrences.map((id) => literal(id, span, options.source)),
                      span,
                      options.source,
                    ),
                    span,
                    options.source,
                  ),
                ],
                span,
                options.source,
              ),
            ),
            span,
            options.source,
          ),
          span,
          options.source,
        ),
      );

    entries.push(
      property(
        "id",
        literal(options.renderComponent.id, span, options.source),
        span,
        options.source,
      ),
      property(
        "behavior",
        literal(options.renderComponent.behavior, span, options.source),
        span,
        options.source,
      ),
      property(
        "resume",
        identifier(options.resumeNames!.get(options.renderComponent.source)!, span, options.source),
        span,
        options.source,
      ),
      property(
        "sourceUses",
        identifier(
          options.resumeSourceUseArrayNames?.get(options.renderComponent.source) ??
            (() => {
              throw new TypeError("A rendered component has no source-use array binding");
            })(),
          span,
          options.source,
        ),
        span,
        options.source,
      ),
    );

    const prepareNames = options.renderTarget === "resume" ? options.resumePrepareNames : undefined;

    if (prepareNames && prepareNames.has(options.renderComponent.source))
      entries.push(
        property(
          "prepareResume",
          identifier(prepareNames.get(options.renderComponent.source)!, span, options.source),
          span,
          options.source,
        ),
      );

    const structureNames =
      options.renderTarget === "resume" ? options.resumeStructureNames : undefined;

    if (structureNames && structureNames.has(options.renderComponent.source))
      entries.push(
        property(
          "prepareResumeStructure",
          identifier(structureNames.get(options.renderComponent.source)!, span, options.source),
          span,
          options.source,
        ),
      );
  }

  if (async)
    entries.push(property("async", literal(true, span, options.source), span, options.source));

  if (propsSchema) {
    entries.push(
      property(
        "props",
        object(
          Object.entries(propsSchema).map(([name, schema]) =>
            ownProperty(
              name,
              object(
                [
                  property(
                    "kind",
                    literal(schema.kind, span, options.source),
                    span,
                    options.source,
                  ),
                  property(
                    "optional",
                    literal(schema.optional, span, options.source),
                    span,
                    options.source,
                  ),
                ],
                span,
                options.source,
              ),
              span,
              options.source,
            ),
          ),
          span,
          options.source,
        ),
        span,
        options.source,
      ),
    );
  }

  return entries.length ? [object(entries, span, options.source)] : [];
}

function constant(
  name: string,
  init: GeneratedNode,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  return {
    type: "VariableDeclaration",
    kind: "const",
    declarations: [
      {
        type: "VariableDeclarator",
        id: identifier(name, emptySpan(), options.source),
        init,
      },
    ],
  };
}

function compatibleImportLenses(
  bindings: readonly CompatibleBinding[],
  options: IndexedGeneratedOptions,
): GeneratedNode {
  return object(
    bindings.map((binding) =>
      ownProperty(
        binding.slot,
        object(
          [
            property(
              "read",
              arrow(
                [],
                identifier(binding.name, emptySpan(), options.source),
                emptySpan(),
                options.source,
              ),
              emptySpan(),
              options.source,
            ),
          ],
          emptySpan(),
          options.source,
        ),
        emptySpan(),
        options.source,
      ),
    ),
    emptySpan(),
    options.source,
  );
}

function compatibleEnvironment(options: IndexedGeneratedOptions): GeneratedNode[] {
  const component = options.compatibleComponent;

  if (!component || options.compatibleBinding) return [];

  const span = component.source.span;
  const names = collectResumeNames(component.source);
  const properties = component.environment.map((binding) => {
    const fields = [
      property(
        "read",
        arrow([], identifier(binding.name, span, options.source), span, options.source),
        span,
        options.source,
      ),
    ];

    if (binding.mutable) {
      const value = identifier(uniqueName("__compatibleValue", names), span, options.source);

      fields.push(
        property(
          "write",
          arrow(
            [value],
            {
              type: "AssignmentExpression",
              operator: "=",
              left: identifier(binding.name, span, options.source),
              right: value,
            },
            span,
            options.source,
          ),
          span,
          options.source,
        ),
      );
    }

    return ownProperty(binding.slot, object(fields, span, options.source), span, options.source);
  });

  properties.push(
    ownProperty(
      `${component.preservation}/owner`,
      object(
        [
          property(
            "read",
            arrow([], runtimeOwner(options, span), span, options.source),
            span,
            options.source,
          ),
        ],
        span,
        options.source,
      ),
      span,
      options.source,
    ),
  );

  return [
    {
      type: "ExpressionStatement",
      expression: call(
        optionsRuntime(options),
        "recordCompatibleEnvironment",
        [runtimeOwner(options, span), object(properties, span, options.source)],
        span,
        options.source,
      ),
    },
  ];
}

function compatibleReader(
  source: object,
  read: GeneratedNode,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const slot = options.compatibleComponent?.reads.get(source);

  if (!slot) return read;

  if (options.compatibleBinding) {
    options.compatibleCallbacks?.reads.set(slot, read);
    return read;
  }

  return call(
    optionsRuntime(options),
    "compatibleRead",
    [runtimeOwner(options, emptySpan()), literal(slot, emptySpan(), options.source), read],
    emptySpan(),
    options.source,
  );
}

function compatibleCell(
  lens: GeneratedNode,
  mutable: boolean,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const span = emptySpan();
  const getter = {
    ...property(
      "value",
      {
        type: "FunctionExpression",
        id: null,
        params: [],
        generator: false,
        async: false,
        body: {
          type: "BlockStatement",
          body: [
            returnStatement(call(lens, "read", [], span, options.source), span, options.source),
          ],
        },
      },
      span,
      options.source,
    ),
    kind: "get",
  };
  const fields: GeneratedNode[] = [getter];

  if (mutable) {
    const value = identifier("__compatibleValue", span, options.source);

    fields.push({
      ...property(
        "value",
        {
          type: "FunctionExpression",
          id: null,
          params: [value],
          generator: false,
          async: false,
          body: {
            type: "BlockStatement",
            body: [
              {
                type: "ExpressionStatement",
                expression: call(lens, "write", [value], span, options.source),
              },
            ],
          },
        },
        span,
        options.source,
      ),
      kind: "set",
    });
  }

  return object(fields, span, options.source);
}

function compatibleRebind(
  component: CompatibleComponentAnalysis,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const span = component.source.span;
  const names = collectResumeNames(component.source);
  const environmentName = uniqueName("__compatibleEnvironment", names);
  const ownerName = uniqueName("__compatibleOwner", names);
  const environment = identifier(environmentName, span, options.source);
  const cells = new Map(options.bindingCells ?? []);
  const aliases = new Map(options.bindingAliases ?? []);
  const body: GeneratedNode[] = [];
  const callbacks = {
    reads: new Map<string, GeneratedNode>(),
    handlers: new Map<string, GeneratedNode>(),
    effects: new Map<string, GeneratedNode>(),
  };
  const helpers: CompatibleBinding[] = [];

  for (const binding of component.environment) {
    if (
      binding.declaration ||
      binding.initializer?.kind === "arrow" ||
      binding.initializer?.kind === "function-expression"
    ) {
      aliases.set(binding.id, uniqueName("__compatibleHelper", names));
      cells.delete(binding.id);
      helpers.push(binding);
      continue;
    }

    const name = uniqueName("__compatibleCell", names);

    cells.set(binding.id, name);
    body.push(
      constant(
        name,
        compatibleCell(indexed(environment, binding.slot, options), binding.mutable, options),
        options,
      ),
    );
  }

  const binderOptions: IndexedGeneratedOptions = {
    ...options,
    compatibleComponent: component,
    compatibleBinding: true,
    compatibleCallbacks: callbacks,
    bindingAliases: aliases,
    bindingCells: cells,
    ownerName,
    functionCreationComponentSource: component.source,
    functionCreationNameContext: undefined,
    clientCapabilityName: "__inlineCompatibleClient",
    clientCapabilityInline: true,
    nativeFactories: new Map(),
    nativeFactoryDeclarations: [],
    captureScope: undefined,
    captureScopeName: undefined,
    nativeContextTag: undefined,
    nativeContextNamespace: undefined,
    asyncBody: false,
  };
  const ownerRead = (): GeneratedNode =>
    call(
      indexed(environment, `${component.preservation}/owner`, options),
      "read",
      [],
      span,
      options.source,
    );
  const ownerDeclaration = (): GeneratedNode => constant(ownerName, ownerRead(), options);

  for (const helper of helpers) {
    let generated = helper.declaration
      ? generateFunction(helper.declaration, binderOptions, optionsRuntime(options), false)
      : generateExpression(helper.initializer!, {
          ...binderOptions,
          functionCreationSuppressedSource: helper.initializer!,
        });
    const originalHelperSource = helper.declaration ?? helper.initializer!;
    let actualFunction: GeneratedNode | undefined;

    if (generated.type === "FunctionDeclaration") {
      generated = {
        ...generated,
        id: identifier(aliases.get(helper.id)!, span, options.source),
        body: {
          ...(generated.body as GeneratedNode),
          body: [
            ownerDeclaration(),
            ...((generated.body as GeneratedNode).body as GeneratedNode[]),
          ],
        },
      };
      actualFunction = generated;
    } else {
      const originalBody = generated.body as GeneratedNode;

      generated = {
        ...generated,
        expression: false,
        body: {
          type: "BlockStatement",
          body: [
            ownerDeclaration(),
            ...(originalBody.type === "BlockStatement"
              ? (originalBody.body as GeneratedNode[])
              : [returnStatement(originalBody, span, options.source)]),
          ],
        },
      };
      actualFunction = generated;
      generated = constant(aliases.get(helper.id)!, generated, options);
    }

    body.push(generated);

    if (
      actualFunction &&
      ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(
        actualFunction.type,
      )
    ) {
      body.push({
        type: "ExpressionStatement",
        expression: captureGeneratedFunctionCreation(
          actualFunction,
          identifier(aliases.get(helper.id)!, originalHelperSource.span, options.source),
          ownerRead(),
          originalHelperSource,
          originalHelperSource.span,
          binderOptions,
          "compatible-helper",
          actualFunction.type === "FunctionDeclaration" ? "post-declaration" : "post-binding",
          `binding:${helper.id}`,
        ),
        ...loc(originalHelperSource.span, options.source),
      });
    } else if (options.nativeUseContext) {
      options.nativeUseContext.unprovedReasons.add(
        "A regenerated compatible helper has no exact generated function binding to capture.",
      );
    }
  }

  const source = component.source;
  const roots =
    source.kind === "arrow" && source.expressionBody
      ? [source.body]
      : (source.body as CanonicalStatementBlock).body
          .filter((statement) => statement.kind === "return")
          .map((statement) => statement.argument);

  for (const root of roots)
    if (root && isCanonicalChild(root))
      generateChild(root, binderOptions, runtimeOwner(binderOptions, span));

  for (const effect of component.effects.keys())
    generateExpression(effect as CanonicalExpression, binderOptions);

  body.push(...(binderOptions.nativeFactoryDeclarations ?? []));

  const callbackSource = (
    kind: "reads" | "handlers" | "effects",
    slot: string,
  ): object | undefined =>
    [...component[kind]].find(([, candidateSlot]) => candidateSlot === slot)?.[0];
  const callbackMap = (kind: "reads" | "handlers" | "effects"): GeneratedNode =>
    object(
      [...callbacks[kind]].map(([slot, callback]) => {
        const result =
          kind === "effects"
            ? { type: "CallExpression", callee: callback, arguments: [], optional: false }
            : (callback.body as GeneratedNode);
        const value = arrow(
          [],
          {
            type: "BlockStatement",
            body: [ownerDeclaration(), returnStatement(result, span, options.source)],
          },
          span,
          options.source,
        );
        const sourceNode = callbackSource(kind, slot);
        const actualValue = sourceNode
          ? captureGeneratedFunctionCreation(
              value,
              {
                type: "MemberExpression",
                object: object([property(slot, value, span, options.source)], span, options.source),
                property: literal(slot, span, options.source),
                computed: true,
                optional: false,
                ...loc(span, options.source),
              },
              ownerRead(),
              sourceNode,
              (sourceNode as { readonly span?: SourceSpan }).span ?? span,
              binderOptions,
              "rebind-reader",
              "property-value",
              `${kind}:${slot}`,
              slot,
            )
          : value;

        if (!sourceNode)
          options.nativeUseContext?.unprovedReasons.add(
            "A regenerated compatible reader has no exact canonical component slot source.",
          );

        return ownProperty(slot, actualValue, span, options.source);
      }),
      span,
      options.source,
    );

  body.push(
    returnStatement(
      object(
        ["reads", "handlers", "effects"].map((kind) =>
          property(
            kind,
            callbackMap(kind as "reads" | "handlers" | "effects"),
            span,
            options.source,
          ),
        ),
        span,
        options.source,
      ),
      span,
      options.source,
    ),
  );

  return {
    type: "FunctionDeclaration",
    id: identifier(options.compatibleNames!.get(component.source)!, span, options.source),
    params: [environment],
    generator: false,
    async: false,
    body: { type: "BlockStatement", body },
  };
}

function managedNativeUseCallGraph(
  module: CanonicalModule,
  analysis: CompatibleAnalysis,
): {
  readonly callTargets: ReadonlyMap<object, object>;
  readonly callCallers: ReadonlyMap<object, object>;
  readonly requiredCallables: ReadonlySet<object>;
  readonly preBodyCalls: ReadonlySet<object>;
  readonly unprovedReasons: readonly string[];
} {
  const callTargets = new Map<object, object>();
  const callCallers = new Map<object, object>();
  const callEdges: { readonly caller: object; readonly target: object; readonly call: object }[] =
    [];
  const unknownCalls: { readonly caller: object; readonly call: object }[] = [];
  const importedCalls: { readonly caller: object; readonly call: object }[] = [];
  const preBodyCalls = new Set<object>();
  const callableSources = new Set<object>();
  const visitedCallables = new WeakSet<object>();
  const unprovedReasons = new Set<string>();

  const callableNode = (value: unknown): value is object => {
    if (typeof value !== "object" || value === null) return false;
    const kind = (value as { readonly kind?: unknown }).kind;

    return kind === "function" || kind === "arrow" || kind === "function-expression";
  };
  const bindingForReference = (value: unknown): CompatibleBinding | undefined => {
    const reference = isRecord(value) ? value : undefined;
    const id =
      reference?.kind === "identifier" && typeof reference.referenceId === "string"
        ? reference.referenceId
        : undefined;

    return id ? analysis.bindings.get(id) : undefined;
  };
  const resolveBinding = (
    binding: CompatibleBinding,
    seen = new Set<string>(),
  ): object | undefined => {
    if (binding.mutable || seen.has(binding.id)) return undefined;
    seen.add(binding.id);
    if (binding.declaration) return binding.declaration;
    const initializer = binding.initializer;

    if (initializer?.kind === "arrow" || initializer?.kind === "function-expression")
      return initializer;

    if (initializer?.kind === "identifier") {
      const next = bindingForReference(initializer);

      return next ? resolveBinding(next, seen) : undefined;
    }

    return undefined;
  };

  const visitCallable = (source: object): void => {
    if (visitedCallables.has(source)) return;
    visitedCallables.add(source);
    callableSources.add(source);
    const record = source as Record<string, unknown>;
    const parameters = Array.isArray(record.parameters) ? record.parameters : [];
    const scan = (value: unknown, parameterPhase: boolean, root = false): void => {
      if (Array.isArray(value)) {
        for (const item of value) scan(item, parameterPhase);
        return;
      }

      if (typeof value !== "object" || value === null) return;

      if (!root && callableNode(value)) {
        visitCallable(value);
        return;
      }

      const node = value as Record<string, unknown>;

      if (node.kind === "call") {
        const callee = node.callee;
        let target: object | undefined;

        if (callableNode(callee)) target = callee;
        else {
          const binding = bindingForReference(callee);

          if (binding) target = resolveBinding(binding);
          else target = undefined;
        }

        if (target && !analysis.components.has(target)) {
          callTargets.set(value, target);
          callCallers.set(value, source);
          callEdges.push({ caller: source, target, call: value });
          if (parameterPhase) preBodyCalls.add(value);
        } else if (!target) {
          const binding = bindingForReference(callee);

          if (binding?.imported) importedCalls.push({ caller: source, call: value });
          else unknownCalls.push({ caller: source, call: value });
        }
      }

      for (const [name, child] of Object.entries(node)) {
        if (name === "span" || name === "diagnostics" || name === "parameters") continue;
        scan(child, parameterPhase);
      }
    };

    scan(parameters, true);

    for (const [name, child] of Object.entries(record)) {
      if (name === "span" || name === "diagnostics" || name === "parameters") continue;
      scan(child, false);
    }
  };
  const visitModule = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visitModule(item);
      return;
    }

    if (typeof value !== "object" || value === null) return;

    if (callableNode(value)) {
      visitCallable(value);
      return;
    }

    for (const [name, child] of Object.entries(value))
      if (name !== "span" && name !== "diagnostics") visitModule(child);
  };

  visitModule(module);

  const requiredCallables = new Set(
    [...callableSources].filter((callable) => callableHasNativeImport(callable)),
  );
  let changed = true;

  while (changed) {
    changed = false;

    for (const edge of callEdges) {
      if (requiredCallables.has(edge.target) && !requiredCallables.has(edge.caller)) {
        requiredCallables.add(edge.caller);
        changed = true;
      }
    }
  }

  if (requiredCallables.size > 0) {
    if (unknownCalls.some((item) => requiredCallables.has(item.caller)))
      unprovedReasons.add(
        "A native-use callable has a call target without an exact immutable local function binding.",
      );

    if (importedCalls.some((item) => requiredCallables.has(item.caller)))
      unprovedReasons.add(
        "A native-use callable calls an imported function whose actual callee entry is outside this generated module.",
      );

    if (callEdges.some((edge) => requiredCallables.has(edge.caller) && preBodyCalls.has(edge.call)))
      unprovedReasons.add(
        "A qualified native-use child call occurs during parameter evaluation before its parent span exists.",
      );
  }

  return {
    callTargets,
    callCallers,
    requiredCallables,
    preBodyCalls,
    unprovedReasons: Object.freeze([...unprovedReasons]),
  };
}

function generateCompatibleFactory(
  module: CanonicalModule,
  options: IndexedGeneratedOptions,
): { code: string; name: string; useShape: GeneratedModuleUseShape } {
  const analysis = options.compatibleAnalysis!;
  const names = collectResumeNames(module);
  const name = uniqueName("createDefinitions", names);
  const capabilitiesName = uniqueName("__compatibleCapabilities", names);
  const moduleUsePortName = uniqueName("__compatibleModuleUsePort", names);
  const importName = uniqueName("__compatibleImports", names);
  const styleName =
    options.styleRuntimeName && options.styleEntryId
      ? uniqueName("__compatibleStyles", names)
      : undefined;
  const capabilities = identifier(capabilitiesName, emptySpan(), options.source);
  const moduleUsePort = identifier(moduleUsePortName, emptySpan(), options.source);
  const nativeUseCallGraph = managedNativeUseCallGraph(module, analysis);
  const unprovedReasons = new Set(nativeUseCallGraph.unprovedReasons);
  const nativeUseContext: NativeUseGenerationContext = {
    assetAttemptId: options.assetAttemptId,
    filename: options.filename,
    componentPreservations: new Map(
      [...analysis.components.values()].map(
        (component) => [component.source, component.preservation] as const,
      ),
    ),
    portName: moduleUsePortName,
    sites: [],
    callables: [],
    capturesAndCalls: [],
    callTargets: nativeUseCallGraph.callTargets,
    callCallers: nativeUseCallGraph.callCallers,
    requiredCallables: nativeUseCallGraph.requiredCallables,
    preBodyCalls: nativeUseCallGraph.preBodyCalls,
    qualifiedCalls: [],
    functionCreations: [],
    functionCreationManifests: [],
    nextFunctionCreationOrdinal: 0,
    unprovedReasons,
  };
  const body: GeneratedNode[] = [];
  const aliases = new Map<string, string>();
  const cells = new Map<string, string>();
  const definitions = new Map<object, string>();

  for (const component of analysis.components.values()) {
    const declaration = component.source;
    const binding = [...analysis.bindings.values()].find(
      (item) => item.declaration === declaration || item.initializer === declaration,
    );
    const local =
      declaration.kind === "function" ? uniqueName("__compatibleDefinition", names) : binding?.name;

    if (!local) continue;

    definitions.set(declaration, local);
    if (binding) aliases.set(binding.id, local);
  }

  const artifactOptions: IndexedGeneratedOptions = {
    ...options,
    compatibleArtifact: true,
    compatibleBinding: false,
    compatibleComponent: undefined,
    renderTarget: undefined,
    renderAnalysis: undefined,
    renderComponent: undefined,
    resumeContinuation: false,
    ownerName: undefined,
    clientCapabilityName: undefined,
    bindingAliases: aliases,
    bindingCells: cells,
    styleRuntimeName: styleName,
    styleEntryId: options.styleEntryId,
    styleComponentName: options.styleComponentName,
    nativeUseContext,
    captureScope: undefined,
    captureScopeName: undefined,
    nativeFactories: undefined,
    nativeFactoryDeclarations: undefined,
  };

  if (analysis.facts.evaluationSafe) {
    body.push(
      constant("_$", member(capabilities, "runtime", emptySpan(), options.source), options),
    );
    body.push(
      constant(importName, member(capabilities, "imports", emptySpan(), options.source), options),
    );

    if (styleName)
      body.push(
        constant(
          styleName,
          object(
            [
              property(
                "styles",
                member(capabilities, "styles", emptySpan(), options.source),
                emptySpan(),
                options.source,
              ),
            ],
            emptySpan(),
            options.source,
          ),
          options,
        ),
      );

    for (const binding of analysis.imports) {
      const local = uniqueName("__compatibleImport", names);

      cells.set(binding.id, local);
      body.push(
        constant(
          local,
          compatibleCell(
            indexed(identifier(importName, emptySpan(), options.source), binding.slot, options),
            false,
            options,
          ),
          options,
        ),
      );
    }

    for (const component of analysis.components.values())
      body.push(compatibleRebind(component, artifactOptions));

    for (const outer of module.body) {
      const statement = outer.kind === "export" ? outer.declaration : outer;

      if (statement.kind === "function") {
        body.push(
          generateFunction(
            statement,
            artifactOptions,
            optionsRuntime(options),
            false,
            definitions.get(statement),
          ),
        );
      } else if (
        statement.kind === "variable" &&
        statement.declarations.every(
          (declaration) =>
            declaration.initializer && analysis.components.has(declaration.initializer),
        )
      ) {
        body.push(
          variable(
            statement.declarationKind,
            statement.declarations,
            artifactOptions,
            optionsRuntime(options),
            statement.span,
          ),
        );
      }
    }
  }

  const entries = analysis.facts.evaluationSafe
    ? [...analysis.components.values()].map((component) =>
        ownProperty(
          component.preservation,
          identifier(definitions.get(component.source)!, emptySpan(), options.source),
          emptySpan(),
          options.source,
        ),
      )
    : [];

  body.push(
    returnStatement(
      object(
        [
          property(
            "components",
            object(entries, emptySpan(), options.source),
            emptySpan(),
            options.source,
          ),
        ],
        emptySpan(),
        options.source,
      ),
      emptySpan(),
      options.source,
    ),
  );

  const factorySpanName = options.assetAttemptId
    ? uniqueName("__hesperiaNativeUseFactorySpan", names)
    : undefined;
  const factoryBody: GeneratedNode = { type: "BlockStatement", body };
  const emittedFactoryBody = factorySpanName
    ? instrumentNativeUseBody(
        factoryBody,
        artifactOptions,
        module,
        name,
        factorySpanName,
        emptySpan(),
      )
    : factoryBody;
  const factoryNode: GeneratedNode = {
    type: "FunctionDeclaration",
    id: identifier(name, emptySpan(), options.source),
    params: [capabilities, moduleUsePort],
    generator: false,
    async: false,
    body: emittedFactoryBody,
  };

  if (
    options.browserTarget &&
    options.renderTarget === undefined &&
    options.assetAttemptId !== undefined
  )
    managedFactoryFacts.set(factoryNode, analysis.facts);

  const result = print(
    {
      type: "Program",
      sourceType: "module",
      body: [
        {
          type: "ExportNamedDeclaration",
          specifiers: [],
          source: null,
          declaration: factoryNode,
        },
      ],
    } as GeneratedNode,
    ts({ boundaryTokens: true }),
  );

  return {
    code: result.code,
    name,
    useShape: generatedModuleUseShape(
      nativeUseContext,
      factoryNode,
      analysis,
      factorySpanName
        ? Object.freeze({
            factoryName: name,
            portName: moduleUsePortName,
            spanName: factorySpanName,
            actualFactory: factoryNode,
          })
        : undefined,
    ),
  };
}

function generatedModuleUseShape(
  context: NativeUseGenerationContext,
  actualFactory: GeneratedNode,
  analysis: CompatibleAnalysis,
  factoryBoundary?: GeneratedModuleUseShape["factoryBoundary"],
): GeneratedModuleUseShape {
  const reasons = new Set(context.unprovedReasons);
  const siteIds = new Set<string>();

  for (const site of context.sites) {
    if (!/^[0-9a-f]{64}$/.test(site.siteId) || siteIds.has(site.siteId))
      reasons.add("Native import site identity is missing, malformed, or ambiguous.");

    siteIds.add(site.siteId);

    if (!context.callables.some((callable) => callable.actualSource === site.callableSource))
      reasons.add("A native import has no exact generated callable owner.");
  }

  if (context.callables.some((callable) => callable.completion === "unproved"))
    reasons.add("A generated native-use callable has no observed execution completion boundary.");

  const requiredCallEdges = [...context.callTargets].filter(([call, target]) => {
    const caller = context.callCallers.get(call);

    return (
      caller !== undefined &&
      context.requiredCallables.has(caller) &&
      context.requiredCallables.has(target)
    );
  });

  if (
    requiredCallEdges.length !== context.qualifiedCalls.length ||
    requiredCallEdges.some(
      ([call]) => context.qualifiedCalls.filter((edge) => edge.actualCall === call).length !== 1,
    )
  )
    reasons.add("A relevant local native-use call edge has no unique emitted child-entry wrapper.");

  const qualifiedEdgeIds = new Set<string>();

  for (const edge of context.qualifiedCalls) {
    if (
      !/^[0-9a-f]{64}$/.test(edge.edgeId) ||
      qualifiedEdgeIds.has(edge.edgeId) ||
      !context.callables.some((callable) => callable.actualSource === edge.actualCaller) ||
      !context.callables.some((callable) => callable.actualSource === edge.actualCallee) ||
      (edge.actualGeneratedWrapper as { readonly type?: unknown }).type !== "CallExpression"
    )
      reasons.add(
        "A qualified native-use child edge has no unique generated caller, callee, and wrapper relation.",
      );

    qualifiedEdgeIds.add(edge.edgeId);
  }

  const creationIds = new Set<string>();
  const creationRoleValues: readonly GeneratedFunctionCreationRole[] = [
    "component-inline",
    "compatible-helper",
    "rebind-reader",
    "rebind-result",
  ];
  const creationPlacementValues: readonly GeneratedFunctionCreationPlacement[] = [
    "direct-expression",
    "post-binding",
    "post-declaration",
    "property-value",
  ];
  const creationOwnerValues: readonly GeneratedFunctionCreationSite["ownerKind"][] = [
    "owner-binding",
    "owner-local",
    "environment-read",
  ];

  for (const creation of context.functionCreations) {
    const actualFunctionType = (creation.actualFunction as { readonly type?: unknown }).type;
    const actualOperationType = (creation.actualOperation as { readonly type?: unknown }).type;
    const actualOwnerType = (creation.actualOwner as { readonly type?: unknown }).type;

    if (
      !/^[0-9a-f]{64}$/.test(creation.siteId) ||
      creationIds.has(creation.siteId) ||
      actualOperationType !== "CallExpression" ||
      !["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(
        String(actualFunctionType),
      ) ||
      !creation.componentPreservation ||
      !creation.sourceSpan ||
      managedFunctionCreationSiteIdForSourceSite(
        context.filename,
        creation.sourceSpan,
        creation.role,
        creation.discriminator,
        context.assetAttemptId,
      ) !== creation.siteId ||
      !creationRoleValues.includes(creation.role) ||
      !creationPlacementValues.includes(creation.placement) ||
      !creationOwnerValues.includes(creation.ownerKind) ||
      (creation.ownerKind === "environment-read") !== (actualOwnerType === "CallExpression") ||
      (creation.ownerKind !== "environment-read" && actualOwnerType !== "Identifier") ||
      context.componentPreservations.get(creation.componentSource) !==
        creation.componentPreservation
    )
      reasons.add("A callable creation lacks a unique exact generated source and component site.");

    creationIds.add(creation.siteId);
  }

  const manifestComponents = new Set<object>();

  for (const manifest of context.functionCreationManifests) {
    const expectedIds = context.functionCreations
      .filter((creation) => creation.componentSource === manifest.componentSource)
      .map((creation) => creation.siteId);
    const optionsRecord = manifest.actualCompatibleOptions as {
      readonly type?: unknown;
      readonly properties?: unknown;
    };
    const manifestProperty = manifest.actualManifestProperty as {
      readonly type?: unknown;
      readonly key?: unknown;
      readonly value?: unknown;
    };
    const propertyKey = astGeneratedIdentifierName(manifestProperty.key);
    const values = (manifestProperty.value as { readonly elements?: unknown } | undefined)
      ?.elements;
    const manifestIds = Array.isArray(values)
      ? values.map((value) => {
          const record = value as { readonly type?: unknown; readonly value?: unknown } | null;

          return record?.type === "Literal" && typeof record.value === "string"
            ? record.value
            : undefined;
        })
      : [];

    if (
      manifestComponents.has(manifest.componentSource) ||
      context.componentPreservations.get(manifest.componentSource) !==
        manifest.componentPreservation ||
      optionsRecord.type !== "ObjectExpression" ||
      !Array.isArray(optionsRecord.properties) ||
      !(optionsRecord.properties as unknown[]).includes(manifest.actualManifestProperty) ||
      manifestProperty.type !== "Property" ||
      propertyKey !== "__hesperiaFunctionCreations" ||
      manifestIds.some((siteId) => siteId === undefined) ||
      JSON.stringify(manifestIds) !== JSON.stringify(expectedIds) ||
      JSON.stringify(manifest.siteIds) !== JSON.stringify(expectedIds)
    )
      reasons.add(
        "A compatible definition's private callable-site manifest does not exactly match its emitted source rows.",
      );

    manifestComponents.add(manifest.componentSource);
  }

  if (
    context.functionCreations.some((creation) => !manifestComponents.has(creation.componentSource))
  )
    reasons.add("A callable creation has no actual compatible definition manifest.");

  const callableEntries = context.callables.map((callable) =>
    Object.freeze({
      ...callable,
      nativeSiteIds: Object.freeze(
        context.sites
          .filter((site) => site.callableSource === callable.actualSource)
          .map((site) => site.siteId),
      ),
    }),
  );
  const capturesAndCalls = [...context.capturesAndCalls];

  for (const component of analysis.components.values()) {
    for (const call of component.componentCalls) {
      if (!call.callSite) {
        reasons.add("A compatible component call has no source span for native-use custody.");
        continue;
      }

      const target = call.component
        ? [...analysis.components.values()].find(
            (candidate) => candidate.preservation === call.component,
          )?.source
        : call.imported
          ? analysis.bindings.get(call.imported.binding)
          : undefined;

      if (!target) {
        reasons.add("A compatible component call has no exact generated or imported target.");
        continue;
      }

      capturesAndCalls.push(
        Object.freeze({
          from: component.source,
          to: target,
          kind: call.imported ? ("capture" as const) : ("call" as const),
          span: Object.freeze({ ...call.callSite }),
        }),
      );
    }

    if (!component.componentCallsComplete)
      reasons.add("A compatible component has an unresolved generated call edge.");
  }

  if (context.sites.length > 0 && !context.assetAttemptId)
    reasons.add("Native use sites have no immutable asset attempt origin.");

  return Object.freeze({
    actualFactory,
    ...(factoryBoundary ? { factoryBoundary } : {}),
    nativeSites: Object.freeze([...context.sites]),
    callableEntries: Object.freeze(callableEntries),
    capturesAndCalls: Object.freeze(capturesAndCalls),
    qualifiedCalls: Object.freeze([...context.qualifiedCalls]),
    functionCreations: Object.freeze([...context.functionCreations]),
    functionCreationManifests: Object.freeze([...context.functionCreationManifests]),
    complete: reasons.size === 0,
    unprovedReasons: Object.freeze([...reasons]),
  });
}

function generateResume(
  component: AnalyzedRenderComponent,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const span = component.source.span;
  const names = collectNames(component.source);
  const ownerName = uniqueName("__resumeOwner", names);
  const recordName = uniqueName("__resumeRecord", names);
  const effectName = uniqueName("__resumeEffect", names);
  const resultName = uniqueName("__resumeRendered", names);
  const preparedSourcesName = options.resumePreparedRecordSourcesName
    ? uniqueName("__resumePreparedSources", names)
    : undefined;
  const owner = identifier(ownerName, span, options.source);
  const record = identifier(recordName, span, options.source);
  const effect = identifier(effectName, span, options.source);
  const client = generateClientCapability(
    options.clientBindings,
    ownerName,
    names,
    span,
    options,
    optionsRuntime(options),
  );
  const resumeOptions: IndexedGeneratedOptions = {
    ...options,
    ownerName,
    renderComponent: component,
    renderTarget: "resume",
    asyncBody: false,
    resumeContinuation: true,
    resumeRecordName: recordName,
    clientCapabilityName: client?.name,
    ...(preparedSourcesName === undefined
      ? {}
      : { resumePreparedSourcesName: preparedSourcesName }),
    nativeFactories: new Map(),
    nativeFactoryDeclarations: [],
  };
  const dispatch = (
    kind: "render" | "effect",
    captureRecord: GeneratedNode,
    selector: string,
  ): GeneratedNode => ({
    type: "SwitchStatement",
    discriminant: member(captureRecord, selector, span, options.source),
    cases: [
      ...component.continuations
        .filter((item) => item.kind === kind)
        .map((continuation) => ({
          type: "SwitchCase",
          test: literal(continuation.id, span, options.source),
          consequent: [resumeContinuation(continuation, captureRecord, resumeOptions, names)],
        })),
      {
        type: "SwitchCase",
        test: null,
        consequent: [
          {
            type: "ThrowStatement",
            argument: {
              type: "NewExpression",
              callee: identifier("Error", span, options.source),
              arguments: [literal("Unknown compiled resume continuation", span, options.source)],
            },
          },
        ],
      },
    ],
  });
  const render = dispatch("render", record, "continuationId");
  const effects = dispatch("effect", effect, "id");
  const body: GeneratedNode[] = [
    ...styleOwnerBinding(owner, span, resumeOptions, component.name),
    ...(client?.declarations ?? []),
    ...(preparedSourcesName && options.resumePreparedRecordSourcesName
      ? [
          {
            type: "VariableDeclaration",
            kind: "const",
            declarations: [
              {
                type: "VariableDeclarator",
                id: identifier(preparedSourcesName, span, options.source),
                init: call(
                  identifier(options.resumePreparedRecordSourcesName, span, options.source),
                  "get",
                  [record],
                  span,
                  options.source,
                ),
              },
            ],
          },
        ]
      : []),
    ...(resumeOptions.nativeFactoryDeclarations ?? []),
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: identifier(resultName, span, options.source),
          init: {
            type: "CallExpression",
            callee: arrow([], { type: "BlockStatement", body: [render] }, span, options.source),
            arguments: [],
            optional: false,
          },
        },
      ],
    },
    {
      type: "ExpressionStatement",
      expression: call(
        optionsRuntime(options),
        "restoreMetadataHead",
        [owner, record],
        span,
        options.source,
      ),
      ...loc(span, options.source),
    },
    {
      type: "ForOfStatement",
      await: false,
      left: {
        type: "VariableDeclaration",
        kind: "const",
        declarations: [{ type: "VariableDeclarator", id: effect, init: null }],
      },
      right: member(record, "effects", span, options.source),
      body: {
        type: "BlockStatement",
        body: [
          {
            type: "ExpressionStatement",
            expression: {
              type: "CallExpression",
              callee: arrow([], { type: "BlockStatement", body: [effects] }, span, options.source),
              arguments: [],
              optional: false,
            },
          },
        ],
      },
    },
    returnStatement(identifier(resultName, span, options.source), span, options.source),
  ];

  return arrow([owner, record], { type: "BlockStatement", body }, span, options.source);
}

function generateResumePreparation(
  component: AnalyzedRenderComponent,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  if (
    !options.resumeLegacySourceCacheName ||
    !options.resumeCandidateSourceCacheName ||
    !options.resumePreparedRecordSourcesName ||
    !options.resumeMetadataSourceSlotKeyName
  )
    throw new TypeError("A generated resume source preparer has no private candidate cache");

  const span = component.source.span;
  const names = collectNames(component.source);
  const ownerName = uniqueName("__resumeOwner", names);
  const recordName = uniqueName("__resumeRecord", names);
  const preparedRecordName = uniqueName("__resumePreparedRecord", names);
  const cohortName = uniqueName("__resumeObservationCohort", names);
  const prepareRecordName = uniqueName("__prepareResumeRecord", names);
  const effectName = uniqueName("__resumeEffect", names);
  const sourcesName = uniqueName("__resumeSources", names);
  const metadataSourcesName = uniqueName("__resumeMetadataSources", names);
  const owner = identifier(ownerName, span, options.source);
  const record = identifier(recordName, span, options.source);
  const preparedRecord = identifier(preparedRecordName, span, options.source);
  const prepareRecord = identifier(prepareRecordName, span, options.source);
  const effect = identifier(effectName, span, options.source);
  const sources = identifier(sourcesName, span, options.source);
  const metadataSources = identifier(metadataSourcesName, span, options.source);
  const client = generateClientCapability(
    options.clientBindings,
    ownerName,
    names,
    span,
    options,
    optionsRuntime(options),
  );
  const prepareOptions: IndexedGeneratedOptions = {
    ...options,
    ownerName,
    renderComponent: component,
    renderTarget: "resume",
    resumeContinuation: true,
    resumeRecordName: preparedRecordName,
    resumeObservationCohortName: cohortName,
    resumePreparedSourcesName: sourcesName,
    clientCapabilityName: client?.name,
    nativeFactories: new Map(),
    nativeFactoryDeclarations: [],
  };
  const sourceCache = identifier(options.resumeLegacySourceCacheName!, span, options.source);
  const candidateSourceCache = identifier(
    options.resumeCandidateSourceCacheName!,
    span,
    options.source,
  );
  const preparedRecordSources = identifier(
    options.resumePreparedRecordSourcesName!,
    span,
    options.source,
  );
  const metadataSourceSlotKey = identifier(
    options.resumeMetadataSourceSlotKeyName!,
    span,
    options.source,
  );
  const cohortOwnersName = uniqueName("__resumeCandidateOwners", names);
  const cohortOwners = identifier(cohortOwnersName, span, options.source);
  const metadataOrderName = uniqueName("__resumeMetadataOrder", names);
  const metadataOrderItemName = uniqueName("__resumeMetadataOccurrence", names);
  const metadataOrderSeenName = uniqueName("__resumeMetadataSeen", names);
  const metadataOrderAllowedName = uniqueName("__resumeMetadataAllowed", names);
  const metadataCaptureName = uniqueName("__resumeMetadataCapture", names);
  const metadataCallsName = uniqueName("__resumeMetadataCalls", names);
  const metadataCallValueName = uniqueName("__resumeMetadataCallRow", names);
  const metadataCallCaptureName = uniqueName("__resumeMetadataCallCapture", names);
  const metadataCallSlotSeenName = uniqueName("__resumeMetadataSlotSeen", names);
  const metadataCallRankSeenName = uniqueName("__resumeMetadataRankSeen", names);
  const metadataCallPreviousRankName = uniqueName("__resumeMetadataPreviousRank", names);
  const metadataCallIndexName = uniqueName("__resumeMetadataIndex", names);
  const metadataOrderUseIds = new Set(
    [...component.metadataCapturePlans.values()].map((plan) => plan.use.id),
  );
  const sourceCallsName = uniqueName("__resumeSourceCalls", names);
  const sourceCallValueName = uniqueName("__resumeSourceCall", names);
  const sourceCallAllowedUseIdsName = uniqueName("__resumeSourceCallExpectedUses", names);
  const sourceCallSeenUseIdsName = uniqueName("__resumeSourceCallSeenUses", names);
  const sourceCallRepeatedUseIdsName = uniqueName("__resumeSourceCallRepeatedUses", names);
  const sourceCallGenericUseIdsName = uniqueName("__resumeSourceCallGenericUses", names);
  const sourceCallSelectedGenericUseIdsName = uniqueName(
    "__resumeSourceCallSelectedGenericUses",
    names,
  );
  const sourceCallSeenSlotsName = uniqueName("__resumeSourceCallSeenSlots", names);
  const sourceEventsName = uniqueName("__resumeSourceEvents", names);
  const sourceEventValueName = uniqueName("__resumeSourceEvent", names);
  const sourceEventSeenName = uniqueName("__resumeSourceEventSeen", names);
  const sourceEventSeenSlotsName = uniqueName("__resumeSourceEventSeenSlots", names);
  const sourceEventCallIndexName = uniqueName("__resumeSourceEventCallIndex", names);
  const sourceEventPreviousRankName = uniqueName("__resumeSourceEventPreviousRank", names);
  const throwTypeError = (message: string, location: SourceSpan = span): GeneratedNode => ({
    type: "ThrowStatement",
    argument: {
      type: "NewExpression",
      callee: identifier("TypeError", location, options.source),
      arguments: [literal(message, location, options.source)],
      ...loc(location, options.source),
    },
    ...loc(location, options.source),
  });
  const assignment = (left: GeneratedNode, right: GeneratedNode): GeneratedNode => ({
    type: "ExpressionStatement",
    expression: {
      type: "AssignmentExpression",
      operator: "=",
      left,
      right,
      ...loc(span, options.source),
    },
    ...loc(span, options.source),
  });
  const not = (value: GeneratedNode): GeneratedNode => ({
    type: "UnaryExpression",
    operator: "!",
    prefix: true,
    argument: value,
    ...loc(span, options.source),
  });
  const newMap = (): GeneratedNode => ({
    type: "NewExpression",
    callee: identifier("Map", span, options.source),
    arguments: [],
    ...loc(span, options.source),
  });
  const newWeakMap = (): GeneratedNode => ({
    type: "NewExpression",
    callee: identifier("WeakMap", span, options.source),
    arguments: [],
    ...loc(span, options.source),
  });
  const sourceMapDeclaration: GeneratedNode = {
    type: "VariableDeclaration",
    kind: "let",
    declarations: [{ type: "VariableDeclarator", id: sources, init: null }],
  };
  const initializeSourceMap: GeneratedNode = {
    type: "IfStatement",
    test: {
      type: "BinaryExpression",
      operator: "===",
      left: identifier(cohortName, span, options.source),
      right: resumeUndefinedValue(span, options.source),
      ...loc(span, options.source),
    },
    consequent: {
      type: "BlockStatement",
      body: [
        assignment(sources, call(sourceCache, "get", [owner], span, options.source)),
        {
          type: "IfStatement",
          test: not(sources),
          consequent: {
            type: "BlockStatement",
            body: [
              assignment(sources, newMap()),
              {
                type: "ExpressionStatement",
                expression: call(sourceCache, "set", [owner, sources], span, options.source),
                ...loc(span, options.source),
              },
            ],
            ...loc(span, options.source),
          },
          alternate: null,
          ...loc(span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
    alternate: {
      type: "BlockStatement",
      body: [
        {
          type: "VariableDeclaration",
          kind: "let",
          declarations: [
            {
              type: "VariableDeclarator",
              id: cohortOwners,
              init: call(
                candidateSourceCache,
                "get",
                [identifier(cohortName, span, options.source)],
                span,
                options.source,
              ),
            },
          ],
          ...loc(span, options.source),
        },
        {
          type: "IfStatement",
          test: not(cohortOwners),
          consequent: {
            type: "BlockStatement",
            body: [
              assignment(cohortOwners, newWeakMap()),
              {
                type: "ExpressionStatement",
                expression: call(
                  candidateSourceCache,
                  "set",
                  [identifier(cohortName, span, options.source), cohortOwners],
                  span,
                  options.source,
                ),
                ...loc(span, options.source),
              },
            ],
            ...loc(span, options.source),
          },
          alternate: null,
          ...loc(span, options.source),
        },
        assignment(sources, call(cohortOwners, "get", [owner], span, options.source)),
        {
          type: "IfStatement",
          test: not(sources),
          consequent: {
            type: "BlockStatement",
            body: [
              assignment(sources, newMap()),
              {
                type: "ExpressionStatement",
                expression: call(cohortOwners, "set", [owner, sources], span, options.source),
                ...loc(span, options.source),
              },
            ],
            ...loc(span, options.source),
          },
          alternate: null,
          ...loc(span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
    ...loc(span, options.source),
  };
  const discriminant: GeneratedNode = {
    type: "LogicalExpression",
    operator: "??",
    left: member(preparedRecord, "continuationId", span, options.source),
    right: member(preparedRecord, "id", span, options.source),
    ...loc(span, options.source),
  };
  const orderedName = uniqueName("__orderedRoute", names);
  const deferredName = uniqueName("__routeStates", names);
  const orderedRoute = identifier(orderedName, span, options.source);
  const deferred = identifier(deferredName, span, options.source);
  const capture = identifier(uniqueName("__routeOrder", names), span, options.source);
  const orderMarker = call(
    member(preparedRecord, "captures", span, options.source),
    "some",
    [
      arrow(
        [capture],
        {
          type: "BinaryExpression",
          operator: "===",
          left: member(capture, "id", span, options.source),
          right: literal("hesperia:route-source-order", span, options.source),
          ...loc(span, options.source),
        },
        span,
        options.source,
      ),
    ],
    span,
    options.source,
  );
  const routeActive: GeneratedNode = {
    type: "BinaryExpression",
    operator: "===",
    left: call(optionsRuntime(options), "resumeSourceCandidateKind", [owner], span, options.source),
    right: literal("route", span, options.source),
    ...loc(span, options.source),
  };
  const step = (expression: GeneratedNode): GeneratedNode => ({
    type: "ExpressionStatement",
    expression,
    ...loc(span, options.source),
  });
  const block = (body: GeneratedNode[]): GeneratedNode => ({
    type: "BlockStatement",
    body,
    ...loc(span, options.source),
  });
  const when = (
    test: GeneratedNode,
    yes: GeneratedNode[],
    no?: GeneratedNode[],
  ): GeneratedNode => ({
    type: "IfStatement",
    test,
    consequent: block(yes),
    alternate: no ? block(no) : null,
    ...loc(span, options.source),
  });
  const stateFactoryStep = (id: string, fallback: GeneratedNode[]): GeneratedNode => {
    const key = literal(id, span, options.source);

    return when(
      routeActive,
      [
        when(not(call(deferred, "has", [key], span, options.source)), [
          throwTypeError("A selected route State has no checked call"),
        ]),
        step(invoke(call(deferred, "get", [key], span, options.source), [], span, options.source)),
        step(call(deferred, "delete", [key], span, options.source)),
      ],
      fallback,
    );
  };
  const prepareState = (id: string, body: GeneratedNode[]): GeneratedNode[] => {
    const key = literal(id, span, options.source);
    const name = uniqueName("__prepareRouteState", names);
    const perform = identifier(name, span, options.source);

    return [
      constant(name, arrow([], block(body), span, options.source), options),
      when(
        orderedRoute,
        [
          when(call(deferred, "has", [key], span, options.source), [
            throwTypeError("A scheduled route State call is repeated"),
          ]),
          step(call(deferred, "set", [key, perform], span, options.source)),
        ],
        [step(invoke(perform, [], span, options.source))],
      ),
    ];
  };
  const cases = component.continuations
    .filter(
      (continuation) =>
        continuation.sourceFactories.length > 0 ||
        continuation.captures.some((capture) => capture.mutationTask),
    )
    .map((continuation) => {
      const aliases = new Map(options.bindingAliases ?? []);
      const factoryIds = new Set(continuation.sourceFactories.map((factory) => factory.use.id));
      const preparationRoots = resumeSourceFactoryPreparationRoots(continuation);
      const statements: GeneratedNode[] = [];
      const inputSitesByUse = new Map<string, ReadonlyMap<object, string>>();
      const preparedInputSites = new Map<object, string>();

      for (const factory of continuation.sourceFactories) {
        const inputSites = preparedResumeInputSites(
          factory.expression,
          component.source.parameters[0],
          component.sourceUseSites,
          component.propsSchema,
        );

        inputSitesByUse.set(factory.use.id, inputSites);
        for (const [operand, name] of inputSites) preparedInputSites.set(operand, name);
      }

      for (const factory of continuation.sourceFactories) {
        if (!factory.bindingId) continue;

        const aliasName = uniqueName(
          "__prepared_" + (factory.bindingName ?? factory.use.kind),
          names,
        );

        aliases.set(factory.bindingId, aliasName);

        for (const capture of continuation.captures)
          if (capture.sourceUseId === factory.use.id && capture.sourceUseAlias !== "awaited")
            aliases.set(capture.id, aliasName);

        statements.push({
          type: "VariableDeclaration",
          kind: "let",
          declarations: [
            {
              type: "VariableDeclarator",
              id: identifier(aliasName, factory.expression.span, options.source),
              init: null,
            },
          ],
        });
      }

      const requiredCaptureIds = new Set<string>();

      for (const factory of continuation.sourceFactories)
        collectSourceFactoryBindings(factory.expression, requiredCaptureIds);

      let reconstructionCaptureIds: Set<string> | undefined;
      const preparedCaptureBindings = new Map<string, RenderCapture>();
      const awaitedCaptureAliases = new Map<
        string,
        { readonly captureId: string; readonly aliasName: string }[]
      >();

      for (const capture of continuation.captures) {
        if (!requiredCaptureIds.has(capture.id)) continue;

        if (
          capture.sourceUseAlias === "awaited" &&
          capture.sourceUseId &&
          factoryIds.has(capture.sourceUseId)
        ) {
          const captureName = uniqueName("__capture_" + capture.name, names);

          aliases.set(capture.id, captureName);
          statements.push({
            type: "VariableDeclaration",
            kind: "let",
            declarations: [
              {
                type: "VariableDeclarator",
                id: identifier(captureName, span, options.source),
                init: null,
              },
            ],
          });
          const aliasesForUse = awaitedCaptureAliases.get(capture.sourceUseId) ?? [];

          aliasesForUse.push({ captureId: capture.id, aliasName: captureName });
          awaitedCaptureAliases.set(capture.sourceUseId, aliasesForUse);
          continue;
        }

        if (capture.sourceUseId && factoryIds.has(capture.sourceUseId)) continue;

        preparedCaptureBindings.set(capture.id, capture);
      }

      const functionReconstructions = requiredResumeFunctionReconstructions(continuation);

      if (functionReconstructions.length > 0) {
        const cacheKeyName = options.resumeFunctionCacheKeyName;

        if (!cacheKeyName)
          throw new TypeError("A required resume function has no private identity cache key");

        const functionCacheName = uniqueName("__resumeFunctions", names);
        const cacheKey = identifier(cacheKeyName, span, options.source);
        const functionCache = identifier(functionCacheName, span, options.source);

        statements.push({
          type: "VariableDeclaration",
          kind: "let",
          declarations: [
            {
              type: "VariableDeclarator",
              id: functionCache,
              init: call(sources, "get", [cacheKey], span, options.source),
            },
          ],
        });
        statements.push({
          type: "IfStatement",
          test: {
            type: "UnaryExpression",
            operator: "!",
            prefix: true,
            argument: functionCache,
            ...loc(span, options.source),
          },
          consequent: {
            type: "BlockStatement",
            body: [
              {
                type: "ExpressionStatement",
                expression: {
                  type: "AssignmentExpression",
                  operator: "=",
                  left: functionCache,
                  right: {
                    type: "NewExpression",
                    callee: identifier("Map", span, options.source),
                    arguments: [],
                  },
                  ...loc(span, options.source),
                },
                ...loc(span, options.source),
              },
              {
                type: "ExpressionStatement",
                expression: call(sources, "set", [cacheKey, functionCache], span, options.source),
                ...loc(span, options.source),
              },
            ],
            ...loc(span, options.source),
          },
          alternate: null,
          ...loc(span, options.source),
        });

        for (const reconstruction of functionReconstructions) {
          const aliasName = uniqueName("__executable_" + reconstruction.binding.name, names);

          aliases.set(reconstruction.binding.id, aliasName);
        }

        for (const reconstruction of functionReconstructions) {
          const aliasName = aliases.get(reconstruction.binding.id)!;
          const bindingId = literal(reconstruction.binding.id, span, options.source);
          const reconstructionSpan =
            reconstruction.declaration?.span ?? reconstruction.expression?.span ?? span;
          const functionOptions: IndexedGeneratedOptions = {
            ...prepareOptions,
            bindingAliases: aliases,
            resumeDeferredCallback: true,
          };
          let functionValue: GeneratedNode;

          if (reconstruction.declaration) {
            const generated = generateFunction(
              reconstruction.declaration,
              functionOptions,
              optionsRuntime(options),
              false,
            );

            functionValue = {
              ...generated,
              type: "FunctionExpression",
              id: identifier(aliasName, reconstruction.declaration.span, options.source),
              expression: false,
            };
          } else if (reconstruction.expression && !isCanonicalChild(reconstruction.expression)) {
            functionValue = generateExpression(reconstruction.expression, functionOptions);
          } else {
            throw new TypeError(
              "A required resume function reconstruction has no function expression",
            );
          }

          statements.push({
            type: "IfStatement",
            test: {
              type: "UnaryExpression",
              operator: "!",
              prefix: true,
              argument: call(functionCache, "has", [bindingId], span, options.source),
              ...loc(span, options.source),
            },
            consequent: {
              type: "BlockStatement",
              body: [
                {
                  type: "ExpressionStatement",
                  expression: call(
                    functionCache,
                    "set",
                    [bindingId, functionValue],
                    span,
                    options.source,
                  ),
                  ...loc(span, options.source),
                },
              ],
              ...loc(span, options.source),
            },
            alternate: null,
            ...loc(span, options.source),
          });
          statements.push({
            type: "VariableDeclaration",
            kind: "const",
            declarations: [
              {
                type: "VariableDeclarator",
                id: identifier(aliasName, reconstructionSpan, options.source),
                init: call(functionCache, "get", [bindingId], span, options.source),
              },
            ],
          });
        }
      }

      const groups: { start: number; body: GeneratedNode[] }[] = [];

      for (const factory of preparationRoots) {
        const factoryStatements: GeneratedNode[] = [];
        const groupUseIds = resumeSourceFactoryGroupIds(factory, continuation);
        const factoryOptions: IndexedGeneratedOptions = {
          ...prepareOptions,
          bindingAliases: aliases,
          preparedInputSites,
          resumePreparedCaptureBindings: preparedCaptureBindings,
          resumePreparingSourceFactoryIds: factoryIds,
          resumePreparingAwaitedCaptureAliases: awaitedCaptureAliases,
          preparedSourceFactoryUseId: factory.use.id,
          resumeContext: { continuation },
          resumeRecordName: preparedRecordName,
        };
        const sourceReplayGuard: GeneratedNode[] =
          factory.use.kind === "query"
            ? []
            : [
                {
                  type: "ExpressionStatement",
                  expression: call(
                    optionsRuntime(options),
                    "assertNoOrdinaryResumeSourceReplay",
                    [owner],
                    factory.expression.span,
                    options.source,
                  ),
                  ...loc(factory.expression.span, options.source),
                },
              ];
        // A selected Channel is reconstructed only by its earlier checked event.
        // Never print the opening expression into a missing-source fallback.
        const sourceReplayBody: GeneratedNode[] =
          factory.use.kind === "channel"
            ? [
                throwTypeError(
                  "A Channel is missing its original checked call",
                  factory.expression.span,
                ),
              ]
            : [
                ...sourceReplayGuard,
                {
                  type: "ExpressionStatement",
                  expression: generateExpression(factory.expression, factoryOptions),
                  ...loc(factory.expression.span, options.source),
                },
              ];
        let missingSourceBody = sourceReplayBody;

        if (factory.use.kind === "state" || factory.use.kind === "channel") {
          const branchName = uniqueName("__resumeSourceBranch", names);

          missingSourceBody = [
            constant(
              branchName,
              resumeSourceBranchValue(factory.use.id, factory.expression.span, factoryOptions),
              factoryOptions,
            ),
            {
              type: "IfStatement",
              test: {
                type: "BinaryExpression",
                operator: "===",
                left: identifier(branchName, factory.expression.span, options.source),
                right: literal(false, factory.expression.span, options.source),
                ...loc(factory.expression.span, options.source),
              },
              consequent: {
                type: "BlockStatement",
                body: markResumeSourceNoCall(
                  groupUseIds,
                  factoryOptions,
                  names,
                  factory.expression.span,
                ),
                ...loc(factory.expression.span, options.source),
              },
              alternate: {
                type: "BlockStatement",
                body:
                  factory.use.kind === "state"
                    ? [stateFactoryStep(factory.use.id, sourceReplayBody)]
                    : sourceReplayBody,
                ...loc(factory.expression.span, options.source),
              },
              ...loc(factory.expression.span, options.source),
            },
          ];
        }

        factoryStatements.push({
          type: "IfStatement",
          test: {
            type: "UnaryExpression",
            operator: "!",
            prefix: true,
            argument: call(
              sources,
              "has",
              [literal(factory.use.id, span, options.source)],
              span,
              options.source,
            ),
            ...loc(factory.expression.span, options.source),
          },
          consequent: {
            type: "BlockStatement",
            body: missingSourceBody,
            ...loc(factory.expression.span, options.source),
          },
          alternate: null,
          ...loc(factory.expression.span, options.source),
        });

        for (const capture of continuation.captures) {
          if (capture.sourceUseAlias !== "awaited" || !groupUseIds.has(capture.sourceUseId ?? ""))
            continue;

          const captureName = aliases.get(capture.id);

          if (!captureName && !requiredCaptureIds.has(capture.id)) {
            if (!reconstructionCaptureIds) {
              reconstructionCaptureIds = new Set<string>();

              for (const reconstruction of resumeBoundaryReconstructions(
                continuation.sourceFactories.map((item) => item.expression),
                continuation.reconstructions,
              ))
                collectSourceFactoryBindings(
                  reconstruction.declaration ?? reconstruction.expression,
                  reconstructionCaptureIds,
                );
            }

            if (!reconstructionCaptureIds.has(capture.id)) continue;
          }

          if (!captureName) throw new TypeError("An awaited query capture has no prepared alias");
          factoryStatements.push({
            type: "ExpressionStatement",
            expression: {
              type: "AssignmentExpression",
              operator: "=",
              left: identifier(captureName, factory.expression.span, options.source),
              right: call(
                optionsRuntime(options),
                "readResumeCapture",
                [
                  owner,
                  preparedRecord,
                  literal(capture.id, factory.expression.span, options.source),
                ],
                factory.expression.span,
                options.source,
              ),
              ...loc(factory.expression.span, options.source),
            },
            ...loc(factory.expression.span, options.source),
          });
        }

        for (const grouped of continuation.sourceFactories) {
          if (!groupUseIds.has(grouped.use.id) || !grouped.bindingId) continue;
          factoryStatements.push({
            type: "ExpressionStatement",
            expression: {
              type: "AssignmentExpression",
              operator: "=",
              left: identifier(
                aliases.get(grouped.bindingId)!,
                grouped.expression.span,
                options.source,
              ),
              right: call(
                sources,
                "get",
                [literal(grouped.use.id, span, options.source)],
                grouped.expression.span,
                options.source,
              ),
              ...loc(grouped.expression.span, options.source),
            },
            ...loc(grouped.expression.span, options.source),
          });
        }

        groups.push({ start: factory.expression.span.start, body: factoryStatements });
      }

      if (groups.some((group, index) => index > 0 && group.start < groups[index - 1]!.start)) {
        const steps = groups.map((group) => {
          const name = uniqueName("__prepareRouteStep", names);

          statements.push(
            constant(name, arrow([], block(group.body), span, options.source), options),
          );
          return {
            start: group.start,
            run: step(invoke(identifier(name, span, options.source), [], span, options.source)),
          };
        });

        statements.push(
          when(
            orderedRoute,
            [...steps].sort((a, b) => a.start - b.start).map((group) => group.run),
            steps.map((group) => group.run),
          ),
        );
      } else {
        for (const group of groups) statements.push(...group.body);
      }

      for (const capture of continuation.captures) {
        if (!capture.mutationTask) continue;

        statements.push(
          step(
            call(
              optionsRuntime(options),
              "prepareDormantMutationTask",
              [
                owner,
                record,
                preparedRecord,
                ...mutationTaskCaptureOperands(capture, span, options),
              ],
              span,
              options.source,
            ),
          ),
        );
      }

      return {
        type: "SwitchCase",
        test: literal(continuation.id, span, options.source),
        consequent: [...statements, { type: "BreakStatement", ...loc(span, options.source) }],
      };
    });
  const resumeStateFactories = new Map<string, RenderSourceFactory>();
  const addResumeStateFactory = (factory: RenderSourceFactory): void => {
    if (factory.use.kind !== "state") return;
    const previous = resumeStateFactories.get(factory.use.id);

    if (
      previous &&
      (previous.expression !== factory.expression ||
        previous.use.kind !== factory.use.kind ||
        previous.use.component !== factory.use.component ||
        (previous.clientOperation !== undefined &&
          factory.clientOperation !== undefined &&
          previous.clientOperation !== factory.clientOperation))
    )
      throw new TypeError("A checked State use has ambiguous factory expressions");

    if (!previous || previous.clientOperation === undefined)
      resumeStateFactories.set(factory.use.id, factory);
  };

  for (const continuation of component.continuations)
    for (const factory of continuation.sourceFactories) addResumeStateFactory(factory);

  for (const plan of component.metadataCapturePlans.values())
    for (const factory of plan.sourceFactories) addResumeStateFactory(factory);

  const safeStateFactories = [...resumeStateFactories.values()].filter((factory) => {
    const expression = factory.expression;
    const callee = expression.kind === "call" ? expression.callee : undefined;

    return (
      factory.use.kind === "state" &&
      factory.clientOperation === "state" &&
      typeof factory.use.component === "string" &&
      (callee?.kind === "identifier" ||
        (callee?.kind === "member" &&
          !callee.computed &&
          !callee.optional &&
          callee.property.kind === "identifier" &&
          callee.property.name === "state"))
    );
  });
  const resumeDerivedFactories = new Map<string, RenderSourceFactory>();

  for (const plan of component.derivedSourceCapturePlans.values()) {
    const previous = resumeDerivedFactories.get(plan.use.id);

    if (previous && previous.expression !== plan.expression)
      throw new TypeError("A checked Derived use has ambiguous factory expressions");

    if (!previous)
      resumeDerivedFactories.set(plan.use.id, {
        use: plan.use,
        clientOperation: plan.clientOperation,
        expression: plan.expression,
      });
  }

  const safeDerivedFactories = [...resumeDerivedFactories.values()].filter((factory) => {
    const expression = factory.expression;
    const callee = expression.kind === "call" ? expression.callee : undefined;
    const compute = expression.kind === "call" ? expression.arguments[0] : undefined;

    return (
      factory.use.kind === "derived" &&
      factory.clientOperation === "derived" &&
      typeof factory.use.component === "string" &&
      (callee?.kind === "identifier" ||
        (callee?.kind === "member" &&
          !callee.computed &&
          !callee.optional &&
          callee.property.kind === "identifier" &&
          callee.property.name === "derived")) &&
      (compute?.kind === "arrow" || compute?.kind === "function-expression")
    );
  });

  const resumeFeedFactories = new Map<string, RenderSourceFactory>();
  const addResumeFeedFactory = (factory: RenderSourceFactory): void => {
    if (factory.use.kind !== "feed") return;
    const previous = resumeFeedFactories.get(factory.use.id);

    if (previous && previous.expression !== factory.expression)
      throw new TypeError("A checked Feed use has ambiguous factory expressions");

    if (!previous) resumeFeedFactories.set(factory.use.id, factory);
  };

  for (const continuation of component.continuations)
    for (const factory of continuation.sourceFactories) addResumeFeedFactory(factory);

  for (const plan of component.metadataCapturePlans.values())
    for (const factory of plan.sourceFactories) addResumeFeedFactory(factory);

  const safeFeedFactories = [...resumeFeedFactories.values()].filter(
    (factory) =>
      factory.use.component === component.id &&
      directBaseFeedFactoryMember(factory, prepareOptions) !== undefined,
  );
  const resumeChannelFactories = new Map<string, RenderSourceFactory>();
  const addResumeChannelFactory = (factory: RenderSourceFactory): void => {
    if (factory.use.kind !== "channel") return;
    const previous = resumeChannelFactories.get(factory.use.id);

    if (previous && previous.expression !== factory.expression)
      throw new TypeError("A checked Channel use has ambiguous factory expressions");

    if (!previous) resumeChannelFactories.set(factory.use.id, factory);
  };

  for (const continuation of component.continuations)
    for (const factory of continuation.sourceFactories) addResumeChannelFactory(factory);

  for (const plan of component.metadataCapturePlans.values())
    for (const factory of plan.sourceFactories) addResumeChannelFactory(factory);

  const safeChannelFactories = [...resumeChannelFactories.values()].filter(
    (factory) =>
      factory.use.component === component.id &&
      directImportedChannelFactoryMember(factory, prepareOptions) !== undefined,
  );
  const safeFeedProjectionFactories = [...resumeFeedFactories.values()].filter((factory) => {
    const projection = component.feedProjectionCapturePlans.get(factory.expression);
    const baseFactory = projection ? resumeFeedFactories.get(projection.baseUse.id) : undefined;

    return (
      factory.use.component === component.id &&
      projection?.use.id === factory.use.id &&
      baseFactory !== undefined &&
      directBaseFeedFactoryMember(baseFactory, prepareOptions) !== undefined
    );
  });

  const metadataCallCases: GeneratedNode[] = [...component.metadataCapturePlans].map(
    ([site, plan]) => {
      const expression = site as Extract<CanonicalExpression, { kind: "call" }>;

      return {
        type: "SwitchCase",
        test: literal(plan.use.id, expression.span, options.source),
        consequent: [
          {
            type: "BlockStatement",
            body: metadataCallFactoryBody(
              plan,
              expression,
              identifier(sourceEventValueName, expression.span, options.source),
              owner,
              preparedRecord,
              sources,
              metadataSources,
              prepareOptions,
              names,
            ),
            ...loc(expression.span, options.source),
          },
          { type: "BreakStatement", ...loc(expression.span, options.source) },
        ],
        ...loc(expression.span, options.source),
      };
    },
  );
  const metadataCallCapturePresent = identifier(metadataCallCaptureName, span, options.source);
  const metadataCallRowsInit: GeneratedNode = {
    type: "ConditionalExpression",
    test: call(
      member(preparedRecord, "captures", span, options.source),
      "some",
      [
        arrow(
          [metadataCallCapturePresent],
          {
            type: "BinaryExpression",
            operator: "===",
            left: member(metadataCallCapturePresent, "id", span, options.source),
            right: literal("hesperia:metadata-calls", span, options.source),
            ...loc(span, options.source),
          },
          span,
          options.source,
        ),
      ],
      span,
      options.source,
    ),
    consequent: call(
      optionsRuntime(options),
      "readResumeCapture",
      [owner, preparedRecord, literal("hesperia:metadata-calls", span, options.source)],
      span,
      options.source,
    ),
    alternate: array([], span, options.source),
    ...loc(span, options.source),
  };
  const metadataCallValue = identifier(metadataCallValueName, span, options.source);
  const metadataCallSlotSeen = identifier(metadataCallSlotSeenName, span, options.source);
  const metadataCallRankSeen = identifier(metadataCallRankSeenName, span, options.source);
  const metadataCallPreviousRank = identifier(metadataCallPreviousRankName, span, options.source);
  const metadataCallIndex = identifier(metadataCallIndexName, span, options.source);
  const typeIs = (value: GeneratedNode, type: string): GeneratedNode => ({
    type: "BinaryExpression",
    operator: "===",
    left: { type: "UnaryExpression", operator: "typeof", prefix: true, argument: value },
    right: literal(type, span, options.source),
    ...loc(span, options.source),
  });
  const binary = (operator: string, left: GeneratedNode, right: GeneratedNode): GeneratedNode => ({
    type: "BinaryExpression",
    operator,
    left,
    right,
    ...loc(span, options.source),
  });
  const or = (values: readonly GeneratedNode[]): GeneratedNode =>
    values.slice(1).reduce<GeneratedNode>(
      (left, right) => ({
        type: "LogicalExpression",
        operator: "||",
        left,
        right,
        ...loc(span, options.source),
      }),
      values[0]!,
    );
  const metadataCallValidation: GeneratedNode[] = [
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: identifier(metadataCallsName, span, options.source),
          init: metadataCallRowsInit,
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "IfStatement",
      test: not(
        call(
          identifier("Array", span, options.source),
          "isArray",
          [identifier(metadataCallsName, span, options.source)],
          span,
          options.source,
        ),
      ),
      consequent: {
        type: "BlockStatement",
        body: [throwTypeError("Captured metadata calls must be an array")],
      },
      alternate: null,
      ...loc(span, options.source),
    },
    {
      type: "IfStatement",
      test: binary(
        "!==",
        member(identifier(metadataCallsName, span, options.source), "length", span, options.source),
        member(identifier(metadataOrderName, span, options.source), "length", span, options.source),
      ),
      consequent: {
        type: "BlockStatement",
        body: [throwTypeError("Metadata call rows do not match actual registration order")],
      },
      alternate: null,
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: metadataCallSlotSeen,
          init: {
            type: "NewExpression",
            callee: identifier("Set", span, options.source),
            arguments: [],
          },
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: metadataCallRankSeen,
          init: {
            type: "NewExpression",
            callee: identifier("Set", span, options.source),
            arguments: [],
          },
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "let",
      declarations: [
        {
          type: "VariableDeclarator",
          id: metadataCallPreviousRank,
          init: literal(-1, span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "let",
      declarations: [
        {
          type: "VariableDeclarator",
          id: metadataCallIndex,
          init: literal(0, span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "ForOfStatement",
      await: false,
      left: {
        type: "VariableDeclaration",
        kind: "const",
        declarations: [{ type: "VariableDeclarator", id: metadataCallValue, init: null }],
        ...loc(span, options.source),
      },
      right: identifier(metadataCallsName, span, options.source),
      body: {
        type: "BlockStatement",
        body: [
          {
            type: "IfStatement",
            test: or([
              not(typeIs(metadataCallValue, "object")),
              binary("===", metadataCallValue, literal(null, span, options.source)),
              not(typeIs(member(metadataCallValue, "occurrence", span, options.source), "string")),
              not(typeIs(member(metadataCallValue, "nativeSlot", span, options.source), "string")),
              binary(
                "===",
                member(
                  member(metadataCallValue, "nativeSlot", span, options.source),
                  "length",
                  span,
                  options.source,
                ),
                literal(0, span, options.source),
              ),
              not(
                invoke(
                  member(
                    identifier("Number", span, options.source),
                    "isSafeInteger",
                    span,
                    options.source,
                  ),
                  [member(metadataCallValue, "rank", span, options.source)],
                  span,
                  options.source,
                ),
              ),
              binary(
                "<",
                member(metadataCallValue, "rank", span, options.source),
                literal(0, span, options.source),
              ),
              binary(
                "<=",
                member(metadataCallValue, "rank", span, options.source),
                metadataCallPreviousRank,
              ),
              not(
                call(
                  identifier(metadataOrderAllowedName, span, options.source),
                  "has",
                  [member(metadataCallValue, "occurrence", span, options.source)],
                  span,
                  options.source,
                ),
              ),
              call(
                metadataCallSlotSeen,
                "has",
                [member(metadataCallValue, "nativeSlot", span, options.source)],
                span,
                options.source,
              ),
              call(
                metadataCallRankSeen,
                "has",
                [member(metadataCallValue, "rank", span, options.source)],
                span,
                options.source,
              ),
              not(
                call(
                  identifier("Array", span, options.source),
                  "isArray",
                  [member(metadataCallValue, "bindings", span, options.source)],
                  span,
                  options.source,
                ),
              ),
              not(typeIs(member(metadataCallValue, "input", span, options.source), "object")),
              binary(
                "===",
                member(metadataCallValue, "input", span, options.source),
                literal(null, span, options.source),
              ),
              not(
                or([
                  binary(
                    "===",
                    member(
                      member(metadataCallValue, "input", span, options.source),
                      "kind",
                      span,
                      options.source,
                    ),
                    literal("fixed", span, options.source),
                  ),
                  binary(
                    "===",
                    member(
                      member(metadataCallValue, "input", span, options.source),
                      "kind",
                      span,
                      options.source,
                    ),
                    literal("reader", span, options.source),
                  ),
                ]),
              ),
              {
                type: "LogicalExpression",
                operator: "&&",
                left: binary(
                  "===",
                  member(
                    member(metadataCallValue, "input", span, options.source),
                    "kind",
                    span,
                    options.source,
                  ),
                  literal("fixed", span, options.source),
                ),
                right: or([
                  not(
                    typeIs(
                      member(
                        member(metadataCallValue, "input", span, options.source),
                        "captureId",
                        span,
                        options.source,
                      ),
                      "string",
                    ),
                  ),
                  binary(
                    "===",
                    member(
                      member(
                        member(metadataCallValue, "input", span, options.source),
                        "captureId",
                        span,
                        options.source,
                      ),
                      "length",
                      span,
                      options.source,
                    ),
                    literal(0, span, options.source),
                  ),
                ]),
                ...loc(span, options.source),
              },
              binary(
                "!==",
                {
                  type: "MemberExpression",
                  object: identifier(metadataOrderName, span, options.source),
                  property: metadataCallIndex,
                  computed: true,
                  optional: false,
                  ...loc(span, options.source),
                },
                member(metadataCallValue, "occurrence", span, options.source),
              ),
            ]),
            consequent: {
              type: "BlockStatement",
              body: [
                throwTypeError(
                  "A metadata call row has invalid occurrence, rank, slot, or input data",
                ),
              ],
            },
            alternate: null,
            ...loc(span, options.source),
          },
          {
            type: "ExpressionStatement",
            expression: call(
              metadataCallSlotSeen,
              "add",
              [member(metadataCallValue, "nativeSlot", span, options.source)],
              span,
              options.source,
            ),
            ...loc(span, options.source),
          },
          {
            type: "ExpressionStatement",
            expression: call(
              metadataCallRankSeen,
              "add",
              [member(metadataCallValue, "rank", span, options.source)],
              span,
              options.source,
            ),
            ...loc(span, options.source),
          },
          assignment(
            metadataCallPreviousRank,
            member(metadataCallValue, "rank", span, options.source),
          ),
          assignment(
            metadataCallIndex,
            binary("+", metadataCallIndex, literal(1, span, options.source)),
          ),
        ],
        ...loc(span, options.source),
      },
      ...loc(span, options.source),
    },
  ];

  const sourceCallValue = identifier(sourceCallValueName, span, options.source);
  const sourceCallUseId = member(sourceCallValue, "useId", span, options.source);
  const sourceCallSlot = member(sourceCallValue, "nativeSlot", span, options.source);
  const sourceCallIsFeed = binary(
    "===",
    member(sourceCallValue, "kind", span, options.source),
    literal("feed", span, options.source),
  );
  const sourceCallIsChannel = binary(
    "===",
    member(sourceCallValue, "kind", span, options.source),
    literal("channel", span, options.source),
  );
  const sourceCallHasNoNativeSlot = or([sourceCallIsFeed, sourceCallIsChannel]);
  const sourceCallAllowedUseIds = identifier(sourceCallAllowedUseIdsName, span, options.source);
  const sourceCallSeenUseIds = identifier(sourceCallSeenUseIdsName, span, options.source);
  const sourceCallRepeatedUseIds = identifier(sourceCallRepeatedUseIdsName, span, options.source);
  const sourceCallGenericUseIds = identifier(sourceCallGenericUseIdsName, span, options.source);
  const sourceCallSelectedGenericUseIds = identifier(
    sourceCallSelectedGenericUseIdsName,
    span,
    options.source,
  );
  const sourceCallSeenSlots = identifier(sourceCallSeenSlotsName, span, options.source);
  const sourceCallRowsInit: GeneratedNode = {
    type: "ConditionalExpression",
    test: call(
      member(preparedRecord, "captures", span, options.source),
      "some",
      [
        arrow(
          [identifier(metadataCallCaptureName, span, options.source)],
          {
            type: "BinaryExpression",
            operator: "===",
            left: member(
              identifier(metadataCallCaptureName, span, options.source),
              "id",
              span,
              options.source,
            ),
            right: literal("hesperia:source-calls", span, options.source),
            ...loc(span, options.source),
          },
          span,
          options.source,
        ),
      ],
      span,
      options.source,
    ),
    consequent: call(
      optionsRuntime(options),
      "readResumeCapture",
      [owner, preparedRecord, literal("hesperia:source-calls", span, options.source)],
      span,
      options.source,
    ),
    alternate: array([], span, options.source),
    ...loc(span, options.source),
  };
  const sourceCallRows = identifier(sourceCallsName, span, options.source);
  const sourceCallValidation: GeneratedNode[] = [
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [{ type: "VariableDeclarator", id: sourceCallRows, init: sourceCallRowsInit }],
      ...loc(span, options.source),
    },
    {
      type: "IfStatement",
      test: not(
        call(
          identifier("Array", span, options.source),
          "isArray",
          [sourceCallRows],
          span,
          options.source,
        ),
      ),
      consequent: {
        type: "BlockStatement",
        body: [throwTypeError("Captured source calls must be an array")],
      },
      alternate: null,
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: sourceCallAllowedUseIds,
          init: {
            type: "NewExpression",
            callee: identifier("Set", span, options.source),
            arguments: [
              array(
                [
                  ...safeStateFactories,
                  ...safeDerivedFactories,
                  ...safeFeedFactories,
                  ...safeFeedProjectionFactories,
                  ...safeChannelFactories,
                ].map((factory) => literal(factory.use.id, span, options.source)),
                span,
                options.source,
              ),
            ],
          },
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: sourceCallSeenUseIds,
          init: {
            type: "NewExpression",
            callee: identifier("Set", span, options.source),
            arguments: [],
          },
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: sourceCallRepeatedUseIds,
          init: {
            type: "NewExpression",
            callee: identifier("Set", span, options.source),
            arguments: [],
          },
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: sourceCallGenericUseIds,
          init: {
            type: "NewExpression",
            callee: identifier("Map", span, options.source),
            arguments: [
              array(
                component.continuations.map((continuation) =>
                  array(
                    [
                      literal(continuation.id, span, options.source),
                      {
                        type: "NewExpression",
                        callee: identifier("Set", span, options.source),
                        arguments: [
                          array(
                            [
                              ...new Set(
                                continuation.sourceFactories.map((factory) => factory.use.id),
                              ),
                            ].map((id) => literal(id, span, options.source)),
                            span,
                            options.source,
                          ),
                        ],
                        ...loc(span, options.source),
                      },
                    ],
                    span,
                    options.source,
                  ),
                ),
                span,
                options.source,
              ),
            ],
          },
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: sourceCallSelectedGenericUseIds,
          init: {
            type: "ConditionalExpression",
            test: call(sourceCallGenericUseIds, "has", [discriminant], span, options.source),
            consequent: call(sourceCallGenericUseIds, "get", [discriminant], span, options.source),
            alternate: {
              type: "NewExpression",
              callee: identifier("Set", span, options.source),
              arguments: [],
            },
            ...loc(span, options.source),
          },
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: sourceCallSeenSlots,
          init: {
            type: "NewExpression",
            callee: identifier("Set", span, options.source),
            arguments: [],
          },
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "ForOfStatement",
      await: false,
      left: {
        type: "VariableDeclaration",
        kind: "const",
        declarations: [{ type: "VariableDeclarator", id: sourceCallValue, init: null }],
        ...loc(span, options.source),
      },
      right: sourceCallRows,
      body: {
        type: "BlockStatement",
        body: [
          {
            type: "IfStatement",
            test: or([
              not(typeIs(sourceCallValue, "object")),
              {
                type: "BinaryExpression",
                operator: "===",
                left: sourceCallValue,
                right: literal(null, span, options.source),
                ...loc(span, options.source),
              },
              not(typeIs(sourceCallUseId, "string")),
              not(typeIs(member(sourceCallValue, "componentId", span, options.source), "string")),
              not(
                or([
                  {
                    type: "BinaryExpression",
                    operator: "===",
                    left: member(sourceCallValue, "kind", span, options.source),
                    right: literal("state", span, options.source),
                    ...loc(span, options.source),
                  },
                  {
                    type: "BinaryExpression",
                    operator: "===",
                    left: member(sourceCallValue, "kind", span, options.source),
                    right: literal("derived", span, options.source),
                    ...loc(span, options.source),
                  },
                  sourceCallIsFeed,
                  sourceCallIsChannel,
                ]),
              ),
              {
                type: "LogicalExpression",
                operator: "&&",
                left: not(sourceCallHasNoNativeSlot),
                right: or([
                  not(typeIs(sourceCallSlot, "string")),
                  {
                    type: "BinaryExpression",
                    operator: "===",
                    left: member(sourceCallSlot, "length", span, options.source),
                    right: literal(0, span, options.source),
                    ...loc(span, options.source),
                  },
                ]),
                ...loc(span, options.source),
              },
              {
                type: "LogicalExpression",
                operator: "&&",
                left: sourceCallIsFeed,
                right: or([
                  not(typeIs(member(sourceCallValue, "ownerId", span, options.source), "string")),
                  {
                    type: "BinaryExpression",
                    operator: "===",
                    left: member(
                      member(sourceCallValue, "ownerId", span, options.source),
                      "length",
                      span,
                      options.source,
                    ),
                    right: literal(0, span, options.source),
                    ...loc(span, options.source),
                  },
                  {
                    type: "BinaryExpression",
                    operator: "!==",
                    left: member(sourceCallValue, "ownerId", span, options.source),
                    right: member(owner, "identity", span, options.source),
                    ...loc(span, options.source),
                  },
                  {
                    type: "BinaryExpression",
                    operator: "===",
                    left: member(sourceCallValue, "useId", span, options.source),
                    right: literal("", span, options.source),
                    ...loc(span, options.source),
                  },
                  {
                    type: "BinaryExpression",
                    operator: "===",
                    left: member(sourceCallValue, "componentId", span, options.source),
                    right: literal("", span, options.source),
                    ...loc(span, options.source),
                  },
                  not(typeIs(sourceCallSlot, "undefined")),
                ]),
                ...loc(span, options.source),
              },
              {
                type: "LogicalExpression",
                operator: "&&",
                left: sourceCallIsChannel,
                right: or([
                  not(typeIs(member(sourceCallValue, "ownerId", span, options.source), "string")),
                  {
                    type: "BinaryExpression",
                    operator: "===",
                    left: member(
                      member(sourceCallValue, "ownerId", span, options.source),
                      "length",
                      span,
                      options.source,
                    ),
                    right: literal(0, span, options.source),
                    ...loc(span, options.source),
                  },
                  {
                    type: "BinaryExpression",
                    operator: "!==",
                    left: member(sourceCallValue, "ownerId", span, options.source),
                    right: member(owner, "identity", span, options.source),
                    ...loc(span, options.source),
                  },
                  {
                    type: "BinaryExpression",
                    operator: "===",
                    left: member(sourceCallValue, "useId", span, options.source),
                    right: literal("", span, options.source),
                    ...loc(span, options.source),
                  },
                  {
                    type: "BinaryExpression",
                    operator: "===",
                    left: member(sourceCallValue, "componentId", span, options.source),
                    right: literal("", span, options.source),
                    ...loc(span, options.source),
                  },
                  {
                    type: "BinaryExpression",
                    operator: "!==",
                    left: member(sourceCallValue, "argumentCount", span, options.source),
                    right: literal(1, span, options.source),
                    ...loc(span, options.source),
                  },
                  not(typeIs(sourceCallSlot, "undefined")),
                ]),
                ...loc(span, options.source),
              },
              not(
                invoke(
                  member(
                    identifier("Number", span, options.source),
                    "isSafeInteger",
                    span,
                    options.source,
                  ),
                  [member(sourceCallValue, "argumentCount", span, options.source)],
                  span,
                  options.source,
                ),
              ),
              {
                type: "BinaryExpression",
                operator: "<",
                left: member(sourceCallValue, "argumentCount", span, options.source),
                right: literal(0, span, options.source),
                ...loc(span, options.source),
              },
              {
                type: "LogicalExpression",
                operator: "&&",
                left: not(sourceCallHasNoNativeSlot),
                right: {
                  type: "BinaryExpression",
                  operator: ">",
                  left: member(sourceCallValue, "argumentCount", span, options.source),
                  right: literal(2, span, options.source),
                  ...loc(span, options.source),
                },
                ...loc(span, options.source),
              },
              {
                type: "LogicalExpression",
                operator: "&&",
                left: {
                  type: "BinaryExpression",
                  operator: "===",
                  left: member(sourceCallValue, "kind", span, options.source),
                  right: literal("state", span, options.source),
                  ...loc(span, options.source),
                },
                right: or([
                  not(
                    or([
                      typeIs(member(sourceCallValue, "initial", span, options.source), "undefined"),
                      typeIs(member(sourceCallValue, "initial", span, options.source), "string"),
                      typeIs(member(sourceCallValue, "initial", span, options.source), "number"),
                      typeIs(member(sourceCallValue, "initial", span, options.source), "boolean"),
                      typeIs(member(sourceCallValue, "initial", span, options.source), "bigint"),
                      typeIs(member(sourceCallValue, "initial", span, options.source), "object"),
                    ]),
                  ),
                  {
                    type: "LogicalExpression",
                    operator: "&&",
                    left: {
                      type: "BinaryExpression",
                      operator: "===",
                      left: member(sourceCallValue, "argumentCount", span, options.source),
                      right: literal(0, span, options.source),
                      ...loc(span, options.source),
                    },
                    right: not(
                      typeIs(member(sourceCallValue, "initial", span, options.source), "undefined"),
                    ),
                    ...loc(span, options.source),
                  },
                ]),
                ...loc(span, options.source),
              },
              {
                type: "LogicalExpression",
                operator: "&&",
                left: {
                  type: "BinaryExpression",
                  operator: "===",
                  left: member(sourceCallValue, "kind", span, options.source),
                  right: literal("derived", span, options.source),
                  ...loc(span, options.source),
                },
                right: or([
                  {
                    type: "BinaryExpression",
                    operator: "===",
                    left: member(sourceCallValue, "argumentCount", span, options.source),
                    right: literal(0, span, options.source),
                    ...loc(span, options.source),
                  },
                  not(
                    call(
                      identifier("Array", span, options.source),
                      "isArray",
                      [member(sourceCallValue, "bindings", span, options.source)],
                      span,
                      options.source,
                    ),
                  ),
                ]),
                ...loc(span, options.source),
              },
              not(call(sourceCallAllowedUseIds, "has", [sourceCallUseId], span, options.source)),
              {
                type: "LogicalExpression",
                operator: "&&",
                left: not(sourceCallHasNoNativeSlot),
                right: call(sourceCallSeenSlots, "has", [sourceCallSlot], span, options.source),
                ...loc(span, options.source),
              },
            ]),
            consequent: {
              type: "BlockStatement",
              body: [
                throwTypeError(
                  "A captured source call row has invalid identity or State input data",
                ),
              ],
            },
            alternate: null,
            ...loc(span, options.source),
          },
          {
            type: "IfStatement",
            test: call(sourceCallSeenUseIds, "has", [sourceCallUseId], span, options.source),
            consequent: {
              type: "BlockStatement",
              body: [
                {
                  type: "ExpressionStatement",
                  expression: call(
                    sourceCallRepeatedUseIds,
                    "add",
                    [sourceCallUseId],
                    span,
                    options.source,
                  ),
                  ...loc(span, options.source),
                },
              ],
              ...loc(span, options.source),
            },
            alternate: {
              type: "BlockStatement",
              body: [
                {
                  type: "ExpressionStatement",
                  expression: call(
                    sourceCallSeenUseIds,
                    "add",
                    [sourceCallUseId],
                    span,
                    options.source,
                  ),
                  ...loc(span, options.source),
                },
              ],
              ...loc(span, options.source),
            },
            ...loc(span, options.source),
          },
          {
            type: "IfStatement",
            test: not(sourceCallHasNoNativeSlot),
            consequent: {
              type: "BlockStatement",
              body: [
                {
                  type: "ExpressionStatement",
                  expression: call(
                    sourceCallSeenSlots,
                    "add",
                    [sourceCallSlot],
                    span,
                    options.source,
                  ),
                  ...loc(span, options.source),
                },
              ],
              ...loc(span, options.source),
            },
            alternate: null,
            ...loc(span, options.source),
          },
        ],
        ...loc(span, options.source),
      },
      ...loc(span, options.source),
    },
  ];
  const sourceEventsCapturePresent = identifier(metadataCallCaptureName, span, options.source);
  const sourceEventsRowsInit: GeneratedNode = {
    type: "ConditionalExpression",
    test: call(
      member(preparedRecord, "captures", span, options.source),
      "some",
      [
        arrow(
          [sourceEventsCapturePresent],
          {
            type: "BinaryExpression",
            operator: "===",
            left: member(sourceEventsCapturePresent, "id", span, options.source),
            right: literal("hesperia:source-events", span, options.source),
            ...loc(span, options.source),
          },
          span,
          options.source,
        ),
      ],
      span,
      options.source,
    ),
    consequent: call(
      optionsRuntime(options),
      "readResumeCapture",
      [owner, preparedRecord, literal("hesperia:source-events", span, options.source)],
      span,
      options.source,
    ),
    alternate: array([], span, options.source),
    ...loc(span, options.source),
  };
  const sourceEvents = identifier(sourceEventsName, span, options.source);
  const sourceEvent = identifier(sourceEventValueName, span, options.source);
  const sourceEventSeen = identifier(sourceEventSeenName, span, options.source);
  const sourceEventSeenSlots = identifier(sourceEventSeenSlotsName, span, options.source);
  const sourceEventCallIndex = identifier(sourceEventCallIndexName, span, options.source);
  const sourceEventPreviousRank = identifier(sourceEventPreviousRankName, span, options.source);
  const sourceEventIsSourceCall = call(
    sourceCallRows,
    "includes",
    [sourceEvent],
    span,
    options.source,
  );
  const sourceEventIsMetadata = call(
    identifier(metadataCallsName, span, options.source),
    "includes",
    [sourceEvent],
    span,
    options.source,
  );
  const sourceEventNeedsNativeSlot: GeneratedNode = {
    type: "UnaryExpression",
    operator: "!",
    prefix: true,
    argument: {
      type: "LogicalExpression",
      operator: "&&",
      left: sourceEventIsSourceCall,
      right: or([
        binary(
          "===",
          member(sourceEvent, "kind", span, options.source),
          literal("feed", span, options.source),
        ),
        binary(
          "===",
          member(sourceEvent, "kind", span, options.source),
          literal("channel", span, options.source),
        ),
      ]),
      ...loc(span, options.source),
    },
    ...loc(span, options.source),
  };
  const sourceEventsValidation: GeneratedNode[] = [
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [{ type: "VariableDeclarator", id: sourceEvents, init: sourceEventsRowsInit }],
      ...loc(span, options.source),
    },
    {
      type: "IfStatement",
      test: not(
        call(
          identifier("Array", span, options.source),
          "isArray",
          [sourceEvents],
          span,
          options.source,
        ),
      ),
      consequent: {
        type: "BlockStatement",
        body: [throwTypeError("Captured source events must be an array")],
      },
      alternate: null,
      ...loc(span, options.source),
    },
    {
      type: "IfStatement",
      test: {
        type: "BinaryExpression",
        operator: "!==",
        left: member(sourceEvents, "length", span, options.source),
        right: {
          type: "BinaryExpression",
          operator: "+",
          left: member(sourceCallRows, "length", span, options.source),
          right: member(
            identifier(metadataCallsName, span, options.source),
            "length",
            span,
            options.source,
          ),
          ...loc(span, options.source),
        },
        ...loc(span, options.source),
      },
      consequent: {
        type: "BlockStatement",
        body: [throwTypeError("Captured source events do not cover both row arrays")],
      },
      alternate: null,
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: sourceEventSeen,
          init: {
            type: "NewExpression",
            callee: identifier("Set", span, options.source),
            arguments: [],
          },
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: sourceEventSeenSlots,
          init: {
            type: "NewExpression",
            callee: identifier("Set", span, options.source),
            arguments: [],
          },
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "let",
      declarations: [
        {
          type: "VariableDeclarator",
          id: metadataSources,
          init: call(sources, "get", [metadataSourceSlotKey], span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "IfStatement",
      test: not(metadataSources),
      consequent: {
        type: "BlockStatement",
        body: [
          assignment(metadataSources, {
            type: "NewExpression",
            callee: identifier("Map", span, options.source),
            arguments: [],
          }),
          {
            type: "ExpressionStatement",
            expression: call(
              sources,
              "set",
              [metadataSourceSlotKey, metadataSources],
              span,
              options.source,
            ),
            ...loc(span, options.source),
          },
        ],
        ...loc(span, options.source),
      },
      alternate: null,
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "let",
      declarations: [
        {
          type: "VariableDeclarator",
          id: sourceEventCallIndex,
          init: literal(0, span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "VariableDeclaration",
      kind: "let",
      declarations: [
        {
          type: "VariableDeclarator",
          id: sourceEventPreviousRank,
          init: literal(-1, span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
    {
      type: "ForOfStatement",
      await: false,
      left: {
        type: "VariableDeclaration",
        kind: "const",
        declarations: [{ type: "VariableDeclarator", id: sourceEvent, init: null }],
        ...loc(span, options.source),
      },
      right: sourceEvents,
      body: {
        type: "BlockStatement",
        body: [
          {
            type: "IfStatement",
            test: or([
              not(typeIs(sourceEvent, "object")),
              {
                type: "BinaryExpression",
                operator: "===",
                left: sourceEvent,
                right: literal(null, span, options.source),
                ...loc(span, options.source),
              },
              {
                type: "BinaryExpression",
                operator: "===",
                left: sourceEventIsSourceCall,
                right: sourceEventIsMetadata,
                ...loc(span, options.source),
              },
              call(sourceEventSeen, "has", [sourceEvent], span, options.source),
              {
                type: "LogicalExpression",
                operator: "&&",
                left: sourceEventNeedsNativeSlot,
                right: call(
                  sourceEventSeenSlots,
                  "has",
                  [member(sourceEvent, "nativeSlot", span, options.source)],
                  span,
                  options.source,
                ),
                ...loc(span, options.source),
              },
            ]),
            consequent: {
              type: "BlockStatement",
              body: [throwTypeError("A source event is not one unique captured row object")],
            },
            alternate: null,
            ...loc(span, options.source),
          },
          {
            type: "ExpressionStatement",
            expression: call(sourceEventSeen, "add", [sourceEvent], span, options.source),
            ...loc(span, options.source),
          },
          {
            type: "IfStatement",
            test: sourceEventNeedsNativeSlot,
            consequent: {
              type: "BlockStatement",
              body: [
                {
                  type: "ExpressionStatement",
                  expression: call(
                    sourceEventSeenSlots,
                    "add",
                    [member(sourceEvent, "nativeSlot", span, options.source)],
                    span,
                    options.source,
                  ),
                  ...loc(span, options.source),
                },
              ],
              ...loc(span, options.source),
            },
            alternate: null,
            ...loc(span, options.source),
          },
        ],
        ...loc(span, options.source),
      },
      ...loc(span, options.source),
    },
  ];
  const scheduledContinuations = component.continuations.flatMap((continuation) => {
    const roots = [...resumeSourceFactoryPreparationRoots(continuation)].sort(
      (a, b) => a.expression.span.start - b.expression.span.start,
    );

    if (
      !roots.some((factory) => factory.use.kind === "state") ||
      !roots.some((factory) => factory.use.kind === "query" || factory.use.kind === "derived")
    )
      return [];

    const selectedName = uniqueName("__activeRouteUses", names);
    const pendingName = uniqueName("__hasPrecedingSource", names);
    const requiredName = uniqueName("__needsRouteOrder", names);
    const inputName = uniqueName("__recordedRouteOrder", names);
    const selected = identifier(selectedName, span, options.source);
    const input = identifier(inputName, span, options.source);
    const pending = identifier(pendingName, span, options.source);
    const required = identifier(requiredName, span, options.source);
    const key = identifier(uniqueName("__checkedUseId", names), span, options.source);
    const index = identifier(uniqueName("__checkedUseIndex", names), span, options.source);
    const yes = literal(true, span, options.source);
    const no = literal(false, span, options.source);
    const setup: GeneratedNode[] = [
      constant(selectedName, array([], span, options.source), options),
      {
        type: "VariableDeclaration",
        kind: "let",
        declarations: [pending, required].map((id) => ({
          type: "VariableDeclarator",
          id,
          init: no,
          ...loc(span, options.source),
        })),
        ...loc(span, options.source),
      },
    ];

    for (const factory of roots) {
      const branch = call(
        optionsRuntime(options),
        "readResumeCapture",
        [
          owner,
          preparedRecord,
          literal(
            resumeSourceBranchCaptureId(continuation.id, factory.use.id),
            span,
            options.source,
          ),
        ],
        span,
        options.source,
      );
      const use = resumeSourceUseObject(
        factory.use,
        span,
        options.source,
        options.resumeSourceUseNames,
      );

      setup.push(
        when(binary("!==", branch, no), [
          step(
            call(selected, "push", [member(use, "id", span, options.source)], span, options.source),
          ),
          factory.use.kind === "state"
            ? when(pending, [assignment(required, yes)])
            : assignment(pending, yes),
        ]),
      );
    }

    setup.push(
      when(binary("!==", orderedRoute, required), [
        throwTypeError("A route source order is missing or unexpected"),
      ]),
      when(required, [
        constant(
          inputName,
          call(
            optionsRuntime(options),
            "readResumeCapture",
            [owner, preparedRecord, literal("hesperia:route-source-order", span, options.source)],
            span,
            options.source,
          ),
          options,
        ),
        when(
          or([
            binary(
              "!==",
              member(input, "length", span, options.source),
              member(selected, "length", span, options.source),
            ),
            call(
              selected,
              "some",
              [
                arrow(
                  [key, index],
                  binary("!==", key, {
                    type: "MemberExpression",
                    computed: true,
                    object: input,
                    property: index,
                    optional: false,
                    ...loc(span, options.source),
                  }),
                  span,
                  options.source,
                ),
              ],
              span,
              options.source,
            ),
          ]),
          [throwTypeError("A route source order disagrees with its checked continuation")],
        ),
      ]),
    );

    return [
      {
        type: "SwitchCase",
        test: literal(continuation.id, span, options.source),
        consequent: [block(setup), { type: "BreakStatement", ...loc(span, options.source) }],
        ...loc(span, options.source),
      },
    ];
  });
  const routePreflight = when(routeActive, [
    {
      type: "SwitchStatement",
      discriminant,
      cases: [
        ...scheduledContinuations,
        {
          type: "SwitchCase",
          test: null,
          consequent: [
            when(orderedRoute, [throwTypeError("A route order has no mixed continuation")]),
          ],
          ...loc(span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
  ]);
  const sourceCallFactoryCases: GeneratedNode[] = [
    ...safeStateFactories.map((factory) => {
      const factorySpan = factory.expression.span;
      const expectedComponentId = factory.use.component;

      if (expectedComponentId === undefined)
        throw new TypeError("A checked State factory has no component identity");

      const eventRow = identifier(sourceEventValueName, factorySpan, options.source);

      if (!client) throw new TypeError("A captured source has no safe generated Client factory");
      return {
        type: "SwitchCase",
        test: literal(factory.use.id, span, options.source),
        consequent: [
          {
            type: "IfStatement",
            test: {
              type: "BinaryExpression",
              operator: "!==",
              left: member(eventRow, "kind", factorySpan, options.source),
              right: literal("state", factorySpan, options.source),
              ...loc(factorySpan, options.source),
            },
            consequent: {
              type: "BlockStatement",
              body: [throwTypeError("A State event has another source kind")],
            },
            alternate: null,
            ...loc(factorySpan, options.source),
          },
          {
            type: "IfStatement",
            test: {
              type: "BinaryExpression",
              operator: "!==",
              left: member(eventRow, "componentId", factorySpan, options.source),
              right: literal(expectedComponentId, factorySpan, options.source),
              ...loc(factorySpan, options.source),
            },
            consequent: {
              type: "BlockStatement",
              body: [
                throwTypeError("A captured State call belongs to a different checked component"),
              ],
            },
            alternate: null,
            ...loc(factorySpan, options.source),
          },
          ...prepareState(
            factory.use.id,
            preparedStateResumeSourceCall(
              factory,
              eventRow,
              owner,
              sources,
              client.name,
              sourceCallRepeatedUseIds,
              prepareOptions,
              names,
            ),
          ),
          { type: "BreakStatement", ...loc(factorySpan, options.source) },
        ],
        ...loc(span, options.source),
      };
    }),
    ...safeDerivedFactories.map((factory) => {
      const factorySpan = factory.expression.span;
      const expectedComponentId = factory.use.component;

      if (expectedComponentId === undefined)
        throw new TypeError("A checked Derived factory has no component identity");

      const derivedPlan = component.derivedSourceCapturePlans.get(factory.expression);

      if (!derivedPlan)
        throw new TypeError("A captured Derived source has no body-free callback plan");

      const eventRow = identifier(sourceEventValueName, factorySpan, options.source);

      if (!client) throw new TypeError("A captured source has no safe generated Client factory");
      return {
        type: "SwitchCase",
        test: literal(factory.use.id, span, options.source),
        consequent: [
          {
            type: "IfStatement",
            test: {
              type: "BinaryExpression",
              operator: "!==",
              left: member(eventRow, "kind", factorySpan, options.source),
              right: literal("derived", factorySpan, options.source),
              ...loc(factorySpan, options.source),
            },
            consequent: {
              type: "BlockStatement",
              body: [throwTypeError("A Derived event has another source kind")],
            },
            alternate: null,
            ...loc(factorySpan, options.source),
          },
          {
            type: "IfStatement",
            test: {
              type: "BinaryExpression",
              operator: "!==",
              left: member(eventRow, "componentId", factorySpan, options.source),
              right: literal(expectedComponentId, factorySpan, options.source),
              ...loc(factorySpan, options.source),
            },
            consequent: {
              type: "BlockStatement",
              body: [
                throwTypeError("A captured Derived call belongs to a different checked component"),
              ],
            },
            alternate: null,
            ...loc(factorySpan, options.source),
          },
          ...preparedDerivedResumeSourceCall(
            derivedPlan,
            eventRow,
            owner,
            preparedRecord,
            sources,
            client.name,
            sourceCallRepeatedUseIds,
            prepareOptions,
            names,
          ),
          { type: "BreakStatement", ...loc(factorySpan, options.source) },
        ],
        ...loc(span, options.source),
      };
    }),
    ...safeFeedFactories.map((factory) => {
      const factorySpan = factory.expression.span;
      const expectedComponentId = factory.use.component;

      if (expectedComponentId === undefined)
        throw new TypeError("A checked Feed factory has no component identity");

      const directMember = directBaseFeedFactoryMember(factory, prepareOptions);

      if (!directMember)
        throw new TypeError("A Feed source event has no direct imported base member");

      const eventRow = identifier(sourceEventValueName, factorySpan, options.source);
      const candidateKindName = uniqueName("__resumeFeedCandidateKind", names);
      const memberParameter = uniqueName("__resumeFeedMember", names);
      const receiverParameter = uniqueName("__resumeFeedReceiver", names);
      const capturedArgsParameter = uniqueName("__resumeFeedArguments", names);
      const preparedFeedName = uniqueName("__preparedResumeFeed", names);
      const candidateKind = identifier(candidateKindName, factorySpan, options.source);
      const memberValue = identifier(memberParameter, factorySpan, options.source);
      const receiverValue = identifier(receiverParameter, factorySpan, options.source);
      const capturedArgs = identifier(capturedArgsParameter, factorySpan, options.source);
      const argumentCount = member(eventRow, "argumentCount", factorySpan, options.source);
      const construct = arrow(
        [memberValue, receiverValue, capturedArgs],
        {
          type: "BlockStatement",
          body: [
            {
              type: "IfStatement",
              test: {
                type: "BinaryExpression",
                operator: "!==",
                left: member(capturedArgs, "length", factorySpan, options.source),
                right: argumentCount,
                ...loc(factorySpan, options.source),
              },
              consequent: {
                type: "BlockStatement",
                body: [throwTypeError("A Feed event argument tuple changed arity", factorySpan)],
                ...loc(factorySpan, options.source),
              },
              alternate: null,
              ...loc(factorySpan, options.source),
            },
            returnStatement(
              call(
                optionsRuntime(options),
                "invokeResumeSource",
                [memberValue, receiverValue, capturedArgs],
                factorySpan,
                options.source,
              ),
              factorySpan,
              options.source,
            ),
          ],
          ...loc(factorySpan, options.source),
        },
        factorySpan,
        options.source,
      );
      const useObject = resumeSourceUseObject(
        factory.use,
        factorySpan,
        options.source,
        options.resumeSourceUseNames,
      );
      const preparedFeed = call(
        optionsRuntime(options),
        "prepareResumeFeedFromCandidate",
        [
          owner,
          useObject,
          identifier(directMember.rawImportedMarker.local, factorySpan, options.source),
          literal(directMember.memberName, factorySpan, options.source),
          construct,
          identifier(cohortName, factorySpan, options.source),
        ],
        factorySpan,
        options.source,
      );

      return {
        type: "SwitchCase",
        test: literal(factory.use.id, span, options.source),
        consequent: [
          constant(
            candidateKindName,
            call(
              optionsRuntime(options),
              "resumeSourceCandidateKind",
              [owner],
              factorySpan,
              options.source,
            ),
            options,
          ),
          {
            type: "IfStatement",
            test: {
              type: "BinaryExpression",
              operator: "!==",
              left: candidateKind,
              right: literal("ordinary", factorySpan, options.source),
              ...loc(factorySpan, options.source),
            },
            consequent: {
              type: "BlockStatement",
              body: [
                throwTypeError("A Feed source event has no active ordinary candidate", factorySpan),
              ],
              ...loc(factorySpan, options.source),
            },
            alternate: null,
            ...loc(factorySpan, options.source),
          },
          {
            type: "IfStatement",
            test: or([
              {
                type: "BinaryExpression",
                operator: "!==",
                left: member(eventRow, "kind", factorySpan, options.source),
                right: literal("feed", factorySpan, options.source),
                ...loc(factorySpan, options.source),
              },
              {
                type: "BinaryExpression",
                operator: "!==",
                left: member(eventRow, "ownerId", factorySpan, options.source),
                right: member(owner, "identity", factorySpan, options.source),
                ...loc(factorySpan, options.source),
              },
              {
                type: "BinaryExpression",
                operator: "!==",
                left: member(eventRow, "componentId", factorySpan, options.source),
                right: literal(expectedComponentId, factorySpan, options.source),
                ...loc(factorySpan, options.source),
              },
              not(
                invoke(
                  member(
                    identifier("Number", factorySpan, options.source),
                    "isSafeInteger",
                    factorySpan,
                    options.source,
                  ),
                  [argumentCount],
                  factorySpan,
                  options.source,
                ),
              ),
              {
                type: "BinaryExpression",
                operator: "<",
                left: argumentCount,
                right: literal(0, factorySpan, options.source),
                ...loc(factorySpan, options.source),
              },
            ]),
            consequent: {
              type: "BlockStatement",
              body: [
                throwTypeError(
                  "A captured Feed call row lost its exact use, Owner, or arity",
                  factorySpan,
                ),
              ],
              ...loc(factorySpan, options.source),
            },
            alternate: null,
            ...loc(factorySpan, options.source),
          },
          constant(preparedFeedName, preparedFeed, options),
          {
            type: "ExpressionStatement",
            expression: call(
              sources,
              "set",
              [
                literal(factory.use.id, factorySpan, options.source),
                identifier(preparedFeedName, factorySpan, options.source),
              ],
              factorySpan,
              options.source,
            ),
            ...loc(factorySpan, options.source),
          },
          { type: "BreakStatement", ...loc(factorySpan, options.source) },
        ],
        ...loc(span, options.source),
      };
    }),
    ...safeChannelFactories.map((factory) => {
      const factorySpan = factory.expression.span;
      const expectedComponentId = factory.use.component;

      if (expectedComponentId === undefined)
        throw new TypeError("A checked Channel factory has no component identity");

      const directMember = directImportedChannelFactoryMember(factory, prepareOptions);

      if (!directMember)
        throw new TypeError("A Channel source event has no direct imported member");

      const eventRow = identifier(sourceEventValueName, factorySpan, options.source);
      const candidateKindName = uniqueName("__resumeChannelCandidateKind", names);
      const memberParameter = uniqueName("__resumeChannelMember", names);
      const receiverParameter = uniqueName("__resumeChannelReceiver", names);
      const capturedArgsParameter = uniqueName("__resumeChannelArguments", names);
      const preparedChannelName = uniqueName("__preparedResumeChannel", names);
      const candidateKind = identifier(candidateKindName, factorySpan, options.source);
      const memberValue = identifier(memberParameter, factorySpan, options.source);
      const receiverValue = identifier(receiverParameter, factorySpan, options.source);
      const capturedArgs = identifier(capturedArgsParameter, factorySpan, options.source);
      const argumentCount = member(eventRow, "argumentCount", factorySpan, options.source);
      const construct = arrow(
        [memberValue, receiverValue, capturedArgs],
        {
          type: "BlockStatement",
          body: [
            {
              type: "IfStatement",
              test: or([
                not(
                  call(
                    identifier("Array", factorySpan, options.source),
                    "isArray",
                    [capturedArgs],
                    factorySpan,
                    options.source,
                  ),
                ),
                {
                  type: "BinaryExpression",
                  operator: "!==",
                  left: member(capturedArgs, "length", factorySpan, options.source),
                  right: literal(1, factorySpan, options.source),
                  ...loc(factorySpan, options.source),
                },
                {
                  type: "BinaryExpression",
                  operator: "!==",
                  left: argumentCount,
                  right: literal(1, factorySpan, options.source),
                  ...loc(factorySpan, options.source),
                },
              ]),
              consequent: {
                type: "BlockStatement",
                body: [
                  throwTypeError(
                    "A Channel event needs its one checked opening value",
                    factorySpan,
                  ),
                ],
                ...loc(factorySpan, options.source),
              },
              alternate: null,
              ...loc(factorySpan, options.source),
            },
            returnStatement(
              call(
                optionsRuntime(options),
                "invokeResumeSource",
                [memberValue, receiverValue, capturedArgs],
                factorySpan,
                options.source,
              ),
              factorySpan,
              options.source,
            ),
          ],
          ...loc(factorySpan, options.source),
        },
        factorySpan,
        options.source,
      );
      const useObject = resumeSourceUseObject(
        factory.use,
        factorySpan,
        options.source,
        options.resumeSourceUseNames,
      );
      const preparedChannel = call(
        optionsRuntime(options),
        "prepareResumeChannelFromCandidate",
        [
          owner,
          useObject,
          identifier(directMember.rawImportedMarker.local, factorySpan, options.source),
          literal(directMember.memberName, factorySpan, options.source),
          construct,
          identifier(cohortName, factorySpan, options.source),
        ],
        factorySpan,
        options.source,
      );

      return {
        type: "SwitchCase",
        test: literal(factory.use.id, span, options.source),
        consequent: [
          constant(
            candidateKindName,
            call(
              optionsRuntime(options),
              "resumeSourceCandidateKind",
              [owner],
              factorySpan,
              options.source,
            ),
            options,
          ),
          {
            type: "IfStatement",
            test: not(
              or([
                binary("===", candidateKind, literal("ordinary", factorySpan, options.source)),
                binary("===", candidateKind, literal("route", factorySpan, options.source)),
              ]),
            ),
            consequent: {
              type: "BlockStatement",
              body: [
                throwTypeError(
                  "A Channel source event has no active ordinary or route candidate",
                  factorySpan,
                ),
              ],
              ...loc(factorySpan, options.source),
            },
            alternate: null,
            ...loc(factorySpan, options.source),
          },
          {
            type: "IfStatement",
            test: or([
              {
                type: "BinaryExpression",
                operator: "!==",
                left: member(eventRow, "kind", factorySpan, options.source),
                right: literal("channel", factorySpan, options.source),
                ...loc(factorySpan, options.source),
              },
              {
                type: "BinaryExpression",
                operator: "!==",
                left: member(eventRow, "ownerId", factorySpan, options.source),
                right: member(owner, "identity", factorySpan, options.source),
                ...loc(factorySpan, options.source),
              },
              {
                type: "BinaryExpression",
                operator: "!==",
                left: member(eventRow, "componentId", factorySpan, options.source),
                right: literal(expectedComponentId, factorySpan, options.source),
                ...loc(factorySpan, options.source),
              },
              {
                type: "BinaryExpression",
                operator: "!==",
                left: member(eventRow, "useId", factorySpan, options.source),
                right: literal(factory.use.id, factorySpan, options.source),
                ...loc(factorySpan, options.source),
              },
              {
                type: "BinaryExpression",
                operator: "!==",
                left: argumentCount,
                right: literal(1, factorySpan, options.source),
                ...loc(factorySpan, options.source),
              },
            ]),
            consequent: {
              type: "BlockStatement",
              body: [
                throwTypeError(
                  "A captured Channel call row lost its exact use, Owner, or opening arity",
                  factorySpan,
                ),
              ],
              ...loc(factorySpan, options.source),
            },
            alternate: null,
            ...loc(factorySpan, options.source),
          },
          constant(preparedChannelName, preparedChannel, options),
          {
            type: "ExpressionStatement",
            expression: call(
              sources,
              "set",
              [
                literal(factory.use.id, factorySpan, options.source),
                identifier(preparedChannelName, factorySpan, options.source),
              ],
              factorySpan,
              options.source,
            ),
            ...loc(factorySpan, options.source),
          },
          { type: "BreakStatement", ...loc(factorySpan, options.source) },
        ],
        ...loc(span, options.source),
      };
    }),
    ...safeFeedProjectionFactories.map((factory) => {
      const factorySpan = factory.expression.span;
      const expectedComponentId = factory.use.component;
      const projection = component.feedProjectionCapturePlans.get(factory.expression);

      if (!projection || expectedComponentId === undefined)
        throw new TypeError("A Feed projection event has no exact checked recipe");

      const baseFactory = resumeFeedFactories.get(projection.baseUse.id);

      if (!baseFactory || !directBaseFeedFactoryMember(baseFactory, prepareOptions))
        throw new TypeError("A Feed projection event has no direct imported base factory");

      const eventRow = identifier(sourceEventValueName, factorySpan, options.source);
      const argumentCount = member(eventRow, "argumentCount", factorySpan, options.source);
      const baseObject =
        projection.expression.callee.kind === "member"
          ? projection.expression.callee.object
          : undefined;
      const projectionAliases = new Map(prepareOptions.bindingAliases ?? []);
      const baseAliasName =
        baseObject?.kind === "identifier"
          ? uniqueName("__preparedProjectionBase", names)
          : undefined;

      if (baseAliasName && baseObject?.kind === "identifier" && baseObject.referenceId)
        projectionAliases.set(baseObject.referenceId, baseAliasName);

      const projectionOptions: IndexedGeneratedOptions = {
        ...prepareOptions,
        bindingAliases: projectionAliases,
        performedFeedProjection: projection,
        preparedSourceFactoryUseId: factory.use.id,
        resumePreparingSourceFactoryIds: new Set([factory.use.id]),
        resumeRecordName: preparedRecordName,
      };
      const actualProjection = generateExpression(factory.expression, projectionOptions);
      const preparedProjectionName = uniqueName("__preparedResumeFeedProjection", names);
      const statements: GeneratedNode[] = [
        {
          type: "IfStatement",
          test: or([
            {
              type: "BinaryExpression",
              operator: "!==",
              left: member(eventRow, "kind", factorySpan, options.source),
              right: literal("feed", factorySpan, options.source),
              ...loc(factorySpan, options.source),
            },
            {
              type: "BinaryExpression",
              operator: "!==",
              left: member(eventRow, "ownerId", factorySpan, options.source),
              right: member(owner, "identity", factorySpan, options.source),
              ...loc(factorySpan, options.source),
            },
            {
              type: "BinaryExpression",
              operator: "!==",
              left: member(eventRow, "componentId", factorySpan, options.source),
              right: literal(expectedComponentId, factorySpan, options.source),
              ...loc(factorySpan, options.source),
            },
            {
              type: "BinaryExpression",
              operator: "!==",
              left: argumentCount,
              right: literal(1, factorySpan, options.source),
              ...loc(factorySpan, options.source),
            },
            not(
              call(
                sources,
                "has",
                [literal(projection.baseUse.id, factorySpan, options.source)],
                factorySpan,
                options.source,
              ),
            ),
          ]),
          consequent: {
            type: "BlockStatement",
            body: [
              throwTypeError(
                "A projected Feed event has no preceding exact base use or one-argument call",
                factorySpan,
              ),
            ],
          },
          alternate: null,
          ...loc(factorySpan, options.source),
        },
      ];

      if (baseAliasName)
        statements.push(
          constant(
            baseAliasName,
            call(
              sources,
              "get",
              [literal(projection.baseUse.id, factorySpan, options.source)],
              factorySpan,
              options.source,
            ),
            options,
          ),
        );

      statements.push(constant(preparedProjectionName, actualProjection, options));
      statements.push({
        type: "ExpressionStatement",
        expression: call(
          sources,
          "set",
          [
            literal(factory.use.id, factorySpan, options.source),
            identifier(preparedProjectionName, factorySpan, options.source),
          ],
          factorySpan,
          options.source,
        ),
        ...loc(factorySpan, options.source),
      });
      return {
        type: "SwitchCase",
        test: literal(factory.use.id, span, options.source),
        consequent: [
          ...statements,
          { type: "BreakStatement", ...loc(factorySpan, options.source) },
        ],
        ...loc(span, options.source),
      };
    }),
  ];
  const sourceEventsLoop: GeneratedNode = {
    type: "ForOfStatement",
    await: false,
    left: {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [{ type: "VariableDeclarator", id: sourceEvent, init: null }],
      ...loc(span, options.source),
    },
    right: sourceEvents,
    body: {
      type: "BlockStatement",
      body: [
        {
          type: "IfStatement",
          test: sourceEventIsSourceCall,
          consequent: {
            type: "BlockStatement",
            body: [
              {
                type: "IfStatement",
                test: {
                  type: "BinaryExpression",
                  operator: "!==",
                  left: sourceEvent,
                  right: {
                    type: "MemberExpression",
                    object: sourceCallRows,
                    property: sourceEventCallIndex,
                    computed: true,
                    optional: false,
                    ...loc(span, options.source),
                  },
                  ...loc(span, options.source),
                },
                consequent: {
                  type: "BlockStatement",
                  body: [throwTypeError("Source events do not preserve checked source order")],
                },
                alternate: null,
                ...loc(span, options.source),
              },
              assignment(sourceEventCallIndex, {
                type: "BinaryExpression",
                operator: "+",
                left: sourceEventCallIndex,
                right: literal(1, span, options.source),
                ...loc(span, options.source),
              }),
              {
                type: "IfStatement",
                test: or([
                  call(
                    sources,
                    "has",
                    [member(sourceEvent, "useId", span, options.source)],
                    span,
                    options.source,
                  ),
                  {
                    type: "LogicalExpression",
                    operator: "&&",
                    left: call(
                      sourceCallRepeatedUseIds,
                      "has",
                      [member(sourceEvent, "useId", span, options.source)],
                      span,
                      options.source,
                    ),
                    right: call(
                      sourceCallSelectedGenericUseIds,
                      "has",
                      [member(sourceEvent, "useId", span, options.source)],
                      span,
                      options.source,
                    ),
                    ...loc(span, options.source),
                  },
                ]),
                consequent: {
                  type: "BlockStatement",
                  body: [
                    throwTypeError("A repeated source use has no unique generic receiver alias"),
                  ],
                },
                alternate: null,
                ...loc(span, options.source),
              },
              {
                type: "SwitchStatement",
                discriminant: member(sourceEvent, "useId", span, options.source),
                cases: [
                  ...sourceCallFactoryCases,
                  {
                    type: "SwitchCase",
                    test: null,
                    consequent: [
                      throwTypeError("A captured source has no safe generated Client factory"),
                    ],
                  },
                ],
                ...loc(span, options.source),
              },
            ],
            ...loc(span, options.source),
          },
          alternate: {
            type: "BlockStatement",
            body: [
              {
                type: "IfStatement",
                test: {
                  type: "BinaryExpression",
                  operator: "<=",
                  left: member(sourceEvent, "rank", span, options.source),
                  right: sourceEventPreviousRank,
                  ...loc(span, options.source),
                },
                consequent: {
                  type: "BlockStatement",
                  body: [throwTypeError("Metadata events do not preserve registration rank order")],
                },
                alternate: null,
                ...loc(span, options.source),
              },
              assignment(
                sourceEventPreviousRank,
                member(sourceEvent, "rank", span, options.source),
              ),
              {
                type: "IfStatement",
                test: call(
                  metadataSources,
                  "has",
                  [member(sourceEvent, "nativeSlot", span, options.source)],
                  span,
                  options.source,
                ),
                consequent: {
                  type: "BlockStatement",
                  body: [
                    throwTypeError("A metadata source slot is already occupied during preparation"),
                  ],
                },
                alternate: null,
                ...loc(span, options.source),
              },
              {
                type: "SwitchStatement",
                discriminant: member(sourceEvent, "occurrence", span, options.source),
                cases: [
                  ...metadataCallCases,
                  {
                    type: "SwitchCase",
                    test: null,
                    consequent: [
                      throwTypeError("A performed metadata call has no generated receiver factory"),
                    ],
                  },
                ],
                ...loc(span, options.source),
              },
            ],
            ...loc(span, options.source),
          },
          ...loc(span, options.source),
        },
      ],
      ...loc(span, options.source),
    },
    ...loc(span, options.source),
  };

  const prepareOne = arrow(
    [preparedRecord, identifier(cohortName, span, options.source)],
    {
      type: "BlockStatement",
      body: [
        {
          type: "VariableDeclaration",
          kind: "const",
          declarations: [
            {
              type: "VariableDeclarator",
              id: identifier(metadataOrderName, span, options.source),
              init: {
                type: "ConditionalExpression",
                test: call(
                  member(preparedRecord, "captures", span, options.source),
                  "some",
                  [
                    arrow(
                      [identifier(metadataCaptureName, span, options.source)],
                      {
                        type: "BinaryExpression",
                        operator: "===",
                        left: member(
                          identifier(metadataCaptureName, span, options.source),
                          "id",
                          span,
                          options.source,
                        ),
                        right: literal("hesperia:metadata-order", span, options.source),
                        ...loc(span, options.source),
                      },
                      span,
                      options.source,
                    ),
                  ],
                  span,
                  options.source,
                ),
                consequent: call(
                  optionsRuntime(options),
                  "readResumeCapture",
                  [owner, preparedRecord, literal("hesperia:metadata-order", span, options.source)],
                  span,
                  options.source,
                ),
                alternate: array([], span, options.source),
                ...loc(span, options.source),
              },
            },
          ],
          ...loc(span, options.source),
        },
        {
          type: "IfStatement",
          test: not(
            call(
              identifier("Array", span, options.source),
              "isArray",
              [identifier(metadataOrderName, span, options.source)],
              span,
              options.source,
            ),
          ),
          consequent: {
            type: "BlockStatement",
            body: [throwTypeError("A captured metadata order must be an array")],
            ...loc(span, options.source),
          },
          alternate: null,
          ...loc(span, options.source),
        },
        {
          type: "VariableDeclaration",
          kind: "const",
          declarations: [
            {
              type: "VariableDeclarator",
              id: identifier(metadataOrderAllowedName, span, options.source),
              init: {
                type: "NewExpression",
                callee: identifier("Set", span, options.source),
                arguments: [
                  array(
                    [...metadataOrderUseIds].map((id) => literal(id, span, options.source)),
                    span,
                    options.source,
                  ),
                ],
                ...loc(span, options.source),
              },
            },
          ],
          ...loc(span, options.source),
        },
        {
          type: "VariableDeclaration",
          kind: "const",
          declarations: [
            {
              type: "VariableDeclarator",
              id: identifier(metadataOrderSeenName, span, options.source),
              init: {
                type: "NewExpression",
                callee: identifier("Set", span, options.source),
                arguments: [],
                ...loc(span, options.source),
              },
            },
          ],
          ...loc(span, options.source),
        },
        {
          type: "ForOfStatement",
          await: false,
          left: {
            type: "VariableDeclaration",
            kind: "const",
            declarations: [
              {
                type: "VariableDeclarator",
                id: identifier(metadataOrderItemName, span, options.source),
                init: null,
              },
            ],
            ...loc(span, options.source),
          },
          right: identifier(metadataOrderName, span, options.source),
          body: {
            type: "BlockStatement",
            body: [
              {
                type: "IfStatement",
                test: not(
                  call(
                    identifier(metadataOrderAllowedName, span, options.source),
                    "has",
                    [identifier(metadataOrderItemName, span, options.source)],
                    span,
                    options.source,
                  ),
                ),
                consequent: {
                  type: "BlockStatement",
                  body: [
                    throwTypeError(
                      "A captured metadata source has no unique generated receiver root",
                    ),
                  ],
                  ...loc(span, options.source),
                },
                alternate: null,
                ...loc(span, options.source),
              },
              {
                type: "ExpressionStatement",
                expression: call(
                  identifier(metadataOrderSeenName, span, options.source),
                  "add",
                  [identifier(metadataOrderItemName, span, options.source)],
                  span,
                  options.source,
                ),
                ...loc(span, options.source),
              },
            ],
            ...loc(span, options.source),
          },
          ...loc(span, options.source),
        },
        ...metadataCallValidation,
        ...sourceCallValidation,
        ...sourceEventsValidation,
        constant(orderedName, orderMarker, options),
        constant(deferredName, newMap(), options),
        routePreflight,
        sourceEventsLoop,
        {
          type: "IfStatement",
          test: {
            type: "BinaryExpression",
            operator: "!==",
            left: sourceEventCallIndex,
            right: member(sourceCallRows, "length", span, options.source),
            ...loc(span, options.source),
          },
          consequent: {
            type: "BlockStatement",
            body: [
              throwTypeError(
                "Captured source-call rows are not fully represented in source events",
              ),
            ],
          },
          alternate: null,
          ...loc(span, options.source),
        },
        {
          type: "ExpressionStatement",
          expression: call(
            preparedRecordSources,
            "set",
            [preparedRecord, sources],
            span,
            options.source,
          ),
          ...loc(span, options.source),
        },
        {
          type: "SwitchStatement",
          discriminant,
          cases: [...cases, { type: "SwitchCase", test: null, consequent: [] }],
          ...loc(span, options.source),
        },
        when(member(deferred, "size", span, options.source), [
          throwTypeError("A checked route State was never selected"),
        ]),
      ],
      ...loc(span, options.source),
    },
    span,
    options.source,
  );
  const body: GeneratedNode[] = [
    ...(client?.declarations ?? []),
    sourceMapDeclaration,
    initializeSourceMap,
    constant(prepareRecordName, prepareOne, options),
    {
      type: "ExpressionStatement",
      expression: invoke(
        prepareRecord,
        [record, identifier(cohortName, span, options.source)],
        span,
        options.source,
      ),
      ...loc(span, options.source),
    },
    {
      type: "ForOfStatement",
      await: false,
      left: {
        type: "VariableDeclaration",
        kind: "const",
        declarations: [{ type: "VariableDeclarator", id: effect, init: null }],
      },
      right: member(record, "effects", span, options.source),
      body: {
        type: "BlockStatement",
        body: [
          {
            type: "ExpressionStatement",
            expression: invoke(
              prepareRecord,
              [effect, identifier(cohortName, span, options.source)],
              span,
              options.source,
            ),
            ...loc(span, options.source),
          },
        ],
        ...loc(span, options.source),
      },
      ...loc(span, options.source),
    },
  ];

  return arrow(
    [
      identifier(ownerName, span, options.source),
      identifier(recordName, span, options.source),
      identifier(cohortName, span, options.source),
    ],
    {
      type: "BlockStatement",
      body,
    },
    span,
    options.source,
  );
}

function generateResumeStructure(
  component: AnalyzedRenderComponent,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  const span = component.source.span;
  const names = collectNames(component.source);
  const ownerName = uniqueName("__resumeOwner", names);
  const recordName = uniqueName("__resumeRecord", names);
  const parentOwnerName = uniqueName("__resumeParentOwner", names);
  const slotName = uniqueName("__resumeSlot", names);
  const readNativeScopeName = uniqueName("__readResumeNativeScope", names);
  const preparedSourcesName = options.resumePreparedRecordSourcesName
    ? uniqueName("__resumePreparedSources", names)
    : undefined;
  const owner = identifier(ownerName, span, options.source);
  const record = identifier(recordName, span, options.source);
  const parentOwner = identifier(parentOwnerName, span, options.source);
  const slot = identifier(slotName, span, options.source);
  const structuralSiteManifestName = options.structuralSiteManifestNames?.get(component.source);
  const structuralSiteManifestRows = options.structuralSiteManifestRows?.get(component.source);
  const structuralSiteManifestIndices = options.structuralSiteManifestIndices?.get(
    component.source,
  );
  const client = generateClientCapability(
    options.clientBindings,
    ownerName,
    names,
    span,
    options,
    optionsRuntime(options),
  );
  const structureOptions: IndexedGeneratedOptions = {
    ...options,
    ownerName,
    renderComponent: component,
    renderTarget: "resume",
    asyncBody: false,
    resumeContinuation: true,
    resumeRecordName: recordName,
    clientCapabilityName: client?.name,
    structuralSiteManifestName,
    structuralSiteComponentRows: structuralSiteManifestRows,
    structuralSiteComponentIndices: structuralSiteManifestIndices,
    ...(preparedSourcesName === undefined
      ? {}
      : { resumePreparedSourcesName: preparedSourcesName }),
    nativeFactories: new Map(),
    nativeFactoryDeclarations: [],
  };
  const cacheDeclaration =
    preparedSourcesName && options.resumePreparedRecordSourcesName
      ? constant(
          preparedSourcesName,
          call(
            identifier(options.resumePreparedRecordSourcesName, span, options.source),
            "get",
            [record],
            span,
            options.source,
          ),
          structureOptions,
        )
      : undefined;
  const discriminant: GeneratedNode = {
    type: "LogicalExpression",
    operator: "??",
    left: member(record, "continuationId", span, options.source),
    right: member(record, "id", span, options.source),
    ...loc(span, options.source),
  };
  const boundaries = collectResumeAsyncBoundaries(component, options.asyncBoundaryBindings);
  const cases = component.continuations
    .filter((continuation) => continuation.kind === "render")
    .flatMap((continuation) => {
      const entries = boundaries.filter((item) => item.continuation === continuation);

      if (!entries.length) return [];
      const checks = entries.map(({ child, nativeScopeCaptures }) => {
        const fallback = child.props.find((prop) => prop.kind === "fallback");
        const content = child.props.find((prop) => prop.kind === "children");
        const sourceValues: unknown[] = [
          ...(fallback && fallback.kind === "fallback" ? [fallback.child] : []),
          ...(content && content.kind === "children" ? content.children : []),
        ];
        const reconstructions = resumeBoundaryReconstructions(
          sourceValues,
          continuation.reconstructions,
        );
        const structuralSiteKeys = collectCanonicalStructuralSiteKeys([
          ...sourceValues,
          ...reconstructions.map((item) => item.declaration ?? item.expression),
        ]);
        const needsStructuralFrame =
          structuralSiteManifestRows?.some(
            (row) =>
              row.continuationId === continuation.id &&
              structuralSiteKeys.has(JSON.stringify([row.kind, row.occurrence])),
          ) === true;
        const structuralSiteFrameName = needsStructuralFrame
          ? uniqueName("__hesperiaResumeStructuralFrame", names)
          : undefined;
        const writerOptions: IndexedGeneratedOptions = {
          ...structureOptions,
          resumeContext: { continuation },
          resumeNativeScopeGetterName: readNativeScopeName,
          resumeNativeScopeCaptures: nativeScopeCaptures,
          ...(structuralSiteFrameName === undefined
            ? {}
            : {
                structuralSiteFrameName,
                structuralContinuationId: continuation.id,
                structuralSiteClaimCallbacks: true,
              }),
        };
        const loading = generateResumeAsyncBoundaryWriter(child, "loading", writerOptions);
        const contentWriter = generateResumeAsyncBoundaryWriter(child, "content", writerOptions);
        const frameDeclaration =
          structuralSiteFrameName === undefined
            ? []
            : [
                constant(
                  structuralSiteFrameName,
                  call(
                    optionsRuntime(options),
                    "bindResumeStructuralSiteFrame",
                    [owner, literal(continuation.id, child.span, options.source)],
                    child.span,
                    options.source,
                  ),
                  structureOptions,
                ),
              ];

        return {
          type: "IfStatement",
          test: {
            type: "BinaryExpression",
            operator: "===",
            left: slot,
            right: literal("async:" + child.occurrence, child.span, options.source),
            ...loc(child.span, options.source),
          },
          consequent: {
            type: "BlockStatement",
            body: [
              ...frameDeclaration,
              {
                type: "ExpressionStatement",
                expression: call(
                  optionsRuntime(options),
                  "prepareResumeAsyncBoundary",
                  [parentOwner, slot, loading, contentWriter],
                  child.span,
                  options.source,
                ),
                ...loc(child.span, options.source),
              },
              {
                type: "ReturnStatement",
                argument: literal(true, child.span, options.source),
                ...loc(child.span, options.source),
              },
            ],
            ...loc(child.span, options.source),
          },
          alternate: null,
          ...loc(child.span, options.source),
        };
      });

      return [
        {
          type: "SwitchCase",
          test: literal(continuation.id, span, options.source),
          consequent: [...checks, { type: "BreakStatement", ...loc(span, options.source) }],
        },
      ];
    });
  const body: GeneratedNode[] = [
    ...(client?.declarations ?? []),
    ...(cacheDeclaration ? [cacheDeclaration] : []),
    {
      type: "SwitchStatement",
      discriminant,
      cases: [...cases, { type: "SwitchCase", test: null, consequent: [] }],
      ...loc(span, options.source),
    },
    {
      type: "ReturnStatement",
      argument: literal(false, span, options.source),
      ...loc(span, options.source),
    },
  ];

  return arrow(
    [owner, record, parentOwner, slot, identifier(readNativeScopeName, span, options.source)],
    { type: "BlockStatement", body },
    span,
    options.source,
  );
}
function requiredResumeFunctionReconstructions(
  continuation: AnalyzedRenderContinuation,
): AnalyzedRenderContinuation["reconstructions"][number][] {
  const requiredBindingIds = new Set<string>();

  for (const factory of continuation.sourceFactories)
    collectSourceFactoryBindings(factory.expression, requiredBindingIds);

  return continuation.reconstructions.filter((reconstruction) => {
    if (!requiredBindingIds.has(reconstruction.binding.id) || reconstruction.sourceUseId)
      return false;

    if (reconstruction.declaration)
      return (
        reconstruction.declaration.component !== true &&
        reconstruction.declaration.props === undefined &&
        !isComponentBody(reconstruction.declaration.body)
      );

    const expression = reconstruction.expression;

    return Boolean(
      expression &&
      !isCanonicalChild(expression) &&
      (expression.kind === "arrow" || expression.kind === "function-expression") &&
      componentFactoryExpression(expression) === undefined,
    );
  });
}

function resumeSourceFactoryPreparationRoots(
  continuation: AnalyzedRenderContinuation,
): readonly RenderSourceFactory[] {
  const byExpression = new WeakMap<object, RenderSourceFactory>();

  for (const factory of continuation.sourceFactories) byExpression.set(factory.expression, factory);
  const nested = new Set<string>();

  for (const factory of continuation.sourceFactories) {
    const visit = (value: unknown, root = false): void => {
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }

      if (!isRecord(value)) return;
      if (!root && isFunction(value)) return;

      if (value.kind === "call" && value !== factory.expression) {
        const child = byExpression.get(value);

        if (child && child.use.id !== factory.use.id) nested.add(child.use.id);
      }

      for (const [key, child] of Object.entries(value))
        if (key !== "span" && key !== "diagnostics") visit(child);
    };

    visit(factory.expression, true);
  }

  return continuation.sourceFactories.filter((factory) => !nested.has(factory.use.id));
}

function resumeSourceFactoryGroupIds(
  root: RenderSourceFactory,
  continuation: AnalyzedRenderContinuation,
): ReadonlySet<string> {
  const byExpression = new WeakMap<object, RenderSourceFactory>();

  for (const factory of continuation.sourceFactories) byExpression.set(factory.expression, factory);
  const result = new Set<string>([root.use.id]);
  const visit = (value: unknown, currentRoot = false): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }

    if (!isRecord(value)) return;
    if (!currentRoot && isFunction(value)) return;

    if (value.kind === "call") {
      const child = byExpression.get(value);

      if (child) result.add(child.use.id);
    }

    for (const [key, child] of Object.entries(value))
      if (key !== "span" && key !== "diagnostics") visit(child);
  };

  visit(root.expression, true);
  return result;
}

function collectSourceFactoryBindings(expression: unknown, result: Set<string>): void {
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);

      return;
    }

    if (!isRecord(value)) return;

    if (value.kind === "identifier" && typeof value.referenceId === "string")
      result.add(value.referenceId);

    for (const [key, child] of Object.entries(value))
      if (key !== "span" && key !== "diagnostics") visit(child);
  };

  visit(expression);
}

function preparedResumeInputSites(
  expression: CanonicalExpression,
  parameter: CanonicalPattern | undefined,
  sourceUseSites: ReadonlyMap<object, RenderSourceUsePlanEntry>,
  propsSchema: Readonly<Record<string, import("hesperia/runtime").PropSchema>> | undefined,
): ReadonlyMap<object, string> {
  const result = new Map<object, string>();

  const propsBindingId = parameter?.kind === "identifier" ? parameter.bindingId : undefined;
  const inputBindings = new Map<
    string,
    {
      readonly name: string;
      readonly kind?: import("hesperia/runtime").PropSchema["kind"];
      readonly refused?: boolean;
    }
  >();
  const unadmittedName = (span: SourceSpan): string =>
    "\u0000hesperia-unadmitted-input:" + span.start + ":" + span.end;
  const refusePattern = (pattern: CanonicalPattern, span: SourceSpan): void => {
    for (const id of patternBindingIds(pattern))
      inputBindings.set(id, { name: unadmittedName(span), refused: true });
  };

  if (parameter?.kind === "object") {
    for (const property of parameter.properties) {
      if (property.value.kind !== "identifier" || !property.value.bindingId) {
        refusePattern(property.value, property.span);
        continue;
      }

      const schema = propsSchema?.[property.key];

      inputBindings.set(
        property.value.bindingId,
        schema
          ? { name: property.key, kind: schema.kind }
          : { name: unadmittedName(property.span), refused: true },
      );
    }

    if (parameter.rest) refusePattern(parameter.rest, parameter.rest.span);
  } else if (parameter && parameter.kind !== "identifier") {
    refusePattern(parameter, parameter.span);
  }

  const visit = (value: unknown, parent?: Record<string, unknown>): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, parent);
      return;
    }

    if (!isRecord(value) || isFunction(value)) return;

    if (value.kind === "member") {
      const memberExpression = value as unknown as Extract<CanonicalExpression, { kind: "member" }>;
      const isPropMember = Boolean(
        propsBindingId &&
        memberExpression.object.kind === "identifier" &&
        memberExpression.object.referenceId === propsBindingId,
      );

      if (isPropMember) {
        const staticName =
          !memberExpression.optional &&
          !memberExpression.computed &&
          memberExpression.property.kind === "identifier"
            ? memberExpression.property.name
            : !memberExpression.optional &&
                memberExpression.computed &&
                memberExpression.property.kind === "literal" &&
                typeof memberExpression.property.value === "string"
              ? memberExpression.property.value
              : undefined;

        if (!staticName) result.set(value, unadmittedName(memberExpression.span));
        else {
          const schema = propsSchema?.[staticName];

          if (!schema || schema.kind === "binding")
            result.set(value, unadmittedName(memberExpression.span));
          else if (schema.kind === "plain" || schema.kind === "callback")
            result.set(value, staticName);
        }
      } else if (value !== expression && !result.has(value)) {
        const parentUse =
          parent?.kind === "call" && parent.callee === value
            ? sourceUseSites.get(parent)
            : undefined;
        const admittedCallee =
          parentUse &&
          !("resolution" in parentUse) &&
          (parentUse.kind === "state" ||
            parentUse.kind === "derived" ||
            parentUse.kind === "query" ||
            parentUse.kind === "channel" ||
            parentUse.kind === "feed");

        if (!admittedCallee) result.set(value, unadmittedName(memberExpression.span));
      }
    } else if (value.kind === "call") {
      const callExpression = value as unknown as Extract<CanonicalExpression, { kind: "call" }>;
      const callee = callExpression.callee;

      if (
        propsBindingId &&
        callee.kind === "member" &&
        callee.object.kind === "identifier" &&
        callee.object.referenceId === propsBindingId
      ) {
        const staticName =
          !callee.optional &&
          !callExpression.optional &&
          !callee.computed &&
          callee.property.kind === "identifier"
            ? callee.property.name
            : !callee.optional &&
                !callExpression.optional &&
                callee.computed &&
                callee.property.kind === "literal" &&
                typeof callee.property.value === "string"
              ? callee.property.value
              : undefined;
        const schema = staticName ? propsSchema?.[staticName] : undefined;

        result.set(
          value,
          staticName && schema?.kind === "value" && callExpression.arguments.length === 0
            ? staticName
            : unadmittedName(callExpression.span),
        );
      } else if (
        callee.kind === "identifier" &&
        callee.referenceId &&
        inputBindings.has(callee.referenceId)
      ) {
        const input = inputBindings.get(callee.referenceId)!;

        result.set(
          value,
          input.kind === "value" &&
            !input.refused &&
            callExpression.arguments.length === 0 &&
            !callExpression.optional
            ? input.name
            : unadmittedName(callExpression.span),
        );
      } else if (value !== expression && !result.has(value)) {
        const use = sourceUseSites.get(value);
        const preparedConstructor =
          use &&
          !("resolution" in use) &&
          (use.kind === "state" ||
            use.kind === "derived" ||
            use.kind === "query" ||
            use.kind === "channel" ||
            use.kind === "feed");

        if (!preparedConstructor) result.set(value, unadmittedName(callExpression.span));
      }
    } else if (
      value !== expression &&
      (value.kind === "new" || value.kind === "await" || value.kind === "yield")
    ) {
      result.set(value, unadmittedName((value as { readonly span: SourceSpan }).span));
    } else if (value.kind === "identifier") {
      const identifierExpression = value as unknown as Extract<
        CanonicalExpression,
        { kind: "identifier" }
      >;
      const input = identifierExpression.referenceId
        ? inputBindings.get(identifierExpression.referenceId)
        : undefined;

      if (input) {
        if (input.refused) result.set(value, input.name);
        else if (input.kind === "plain" || input.kind === "callback") result.set(value, input.name);
        else if (!input.kind) result.set(value, unadmittedName(identifierExpression.span));
      } else if (
        propsBindingId &&
        identifierExpression.referenceId === propsBindingId &&
        !(parent?.kind === "member" && (parent.object as unknown) === value)
      ) {
        result.set(value, unadmittedName(identifierExpression.span));
      }
    }

    for (const [key, child] of Object.entries(value))
      if (key !== "span" && key !== "diagnostics") visit(child, value);
  };

  visit(expression);
  return result;
}

function readPreparedResumeInput(
  name: string,
  span: SourceSpan,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  if (!options.resumeRecordName)
    throw new TypeError("A prepared resume input has no exact candidate record");

  return call(
    optionsRuntime(options),
    "readPreparedResumeInput",
    [
      runtimeOwner(options, span),
      identifier(options.resumeRecordName, span, options.source),
      literal(name, span, options.source),
    ],
    span,
    options.source,
  );
}

function metadataBridgeBinding(
  component: AnalyzedRenderComponent | undefined,
  bindingId: string,
): boolean {
  if (!component) return false;

  for (const captures of component.metadataBridgeScopes.values())
    if (captures.some((capture) => capture.id === bindingId)) return true;

  return false;
}

function resumeContinuation(
  continuation: AnalyzedRenderContinuation,
  record: GeneratedNode,
  options: IndexedGeneratedOptions,
  names: Set<string>,
): GeneratedNode {
  const span = continuation.span;
  const aliases = new Map(options.bindingAliases ?? []);
  const cells = new Map(options.bindingCells ?? []);

  for (const capture of continuation.captures) {
    aliases.set(capture.id, uniqueName(`__capture_${capture.name}`, names));
    if (capture.mutable) cells.set(capture.id, aliases.get(capture.id)!);
  }

  for (const reconstruction of continuation.reconstructions)
    aliases.set(
      reconstruction.binding.id,
      uniqueName(`__executable_${reconstruction.binding.name}`, names),
    );

  const preparedFunctionBindingIds = new Set(
    requiredResumeFunctionReconstructions(continuation).map(
      (reconstruction) => reconstruction.binding.id,
    ),
  );

  const structuralSiteManifestName = options.renderComponent
    ? options.structuralSiteManifestNames?.get(options.renderComponent.source)
    : undefined;
  const structuralSiteManifestRows = options.renderComponent
    ? options.structuralSiteManifestRows?.get(options.renderComponent.source)
    : undefined;
  const structuralSiteManifestIndices = options.renderComponent
    ? options.structuralSiteManifestIndices?.get(options.renderComponent.source)
    : undefined;
  const hasStructuralSites =
    structuralSiteManifestRows?.some((row) => row.continuationId === continuation.id) === true;
  const structuralSiteFrameName = hasStructuralSites
    ? uniqueName("__hesperiaResumeStructuralFrame", names)
    : undefined;
  const continuationOptions = {
    ...options,
    bindingAliases: aliases,
    bindingCells: cells,
    resumeContext: { continuation },
    structuralSiteManifestName,
    structuralSiteComponentRows: structuralSiteManifestRows,
    structuralSiteComponentIndices: structuralSiteManifestIndices,
    structuralSiteFrameName,
    structuralContinuationId: continuation.id,
  };
  const statements: GeneratedNode[] = continuation.captures.map((capture) => {
    let initializer: GeneratedNode;

    if (metadataBridgeBinding(options.renderComponent, capture.id)) {
      initializer = capture.mutable
        ? call(
            optionsRuntime(options),
            "readResumeBindingCell",
            [runtimeOwner(options, span), record, literal(capture.id, span, options.source)],
            span,
            options.source,
          )
        : call(
            optionsRuntime(options),
            "readResumeCapture",
            [
              runtimeOwner(options, span),
              record,
              call(
                optionsRuntime(options),
                "readResumeBindingCaptureId",
                [runtimeOwner(options, span), record, literal(capture.id, span, options.source)],
                span,
                options.source,
              ),
            ],
            span,
            options.source,
          );
    } else if (capture.sourceUseAlias === "awaited" && capture.sourceUseId) {
      initializer = call(
        optionsRuntime(options),
        "readResumeCapture",
        [runtimeOwner(options, span), record, literal(capture.id, span, options.source)],
        span,
        options.source,
      );
    } else if (capture.sourceUseId && options.resumePreparedSourcesName) {
      initializer = resumeSourceCacheGetExpression(
        capture.sourceUseId,
        options.resumePreparedSourcesName,
        span,
        options.source,
      );
    } else {
      initializer = call(
        optionsRuntime(options),
        capture.mutable ? "readResumeCell" : "readResumeCapture",
        [runtimeOwner(options, span), record, literal(capture.id, span, options.source)],
        span,
        options.source,
      );
    }

    return {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: identifier(aliases.get(capture.id)!, span, options.source),
          init: initializer,
        },
      ],
    };
  });

  if (structuralSiteFrameName)
    statements.push(
      constant(
        structuralSiteFrameName,
        call(
          optionsRuntime(options),
          "bindResumeStructuralSiteFrame",
          [runtimeOwner(options, span), literal(continuation.id, span, options.source)],
          span,
          options.source,
        ),
        continuationOptions,
      ),
    );

  for (const reconstruction of continuation.reconstructions) {
    if (reconstruction.sourceUseId && options.resumePreparedSourcesName) {
      statements.push({
        type: "VariableDeclaration",
        kind: "const",
        declarations: [
          {
            type: "VariableDeclarator",
            id: identifier(aliases.get(reconstruction.binding.id)!, span, options.source),
            init: resumeSourceCacheGetExpression(
              reconstruction.sourceUseId,
              options.resumePreparedSourcesName,
              span,
              options.source,
            ),
          },
        ],
      });
    } else if (
      preparedFunctionBindingIds.has(reconstruction.binding.id) &&
      options.resumePreparedSourcesName &&
      options.resumeFunctionCacheKeyName
    ) {
      statements.push({
        type: "VariableDeclaration",
        kind: "const",
        declarations: [
          {
            type: "VariableDeclarator",
            id: identifier(aliases.get(reconstruction.binding.id)!, span, options.source),
            init: call(
              call(
                identifier(options.resumePreparedSourcesName, span, options.source),
                "get",
                [identifier(options.resumeFunctionCacheKeyName, span, options.source)],
                span,
                options.source,
              ),
              "get",
              [literal(reconstruction.binding.id, span, options.source)],
              span,
              options.source,
            ),
          },
        ],
      });
    } else if (reconstruction.declaration) {
      const generated = generateFunction(
        reconstruction.declaration,
        { ...continuationOptions, resumeDeferredCallback: true },
        optionsRuntime(options),
        false,
      );

      statements.push({
        ...generated,
        ...(generated.type === "VariableDeclaration"
          ? {
              declarations: (generated.declarations as GeneratedNode[]).map((declaration) => ({
                ...declaration,
                id: identifier(aliases.get(reconstruction.binding.id)!, span, options.source),
              })),
            }
          : { id: identifier(aliases.get(reconstruction.binding.id)!, span, options.source) }),
      });
    } else if (reconstruction.expression) {
      const aliasCaptures = continuation.captures.filter(
        (capture) => capture.renderedArrayAlias?.bindingId === reconstruction.binding.id,
      );

      if (aliasCaptures.length > 1)
        throw new TypeError("A rendered array has ambiguous captured aliases");

      const aliasCapture = aliasCaptures[0];
      const aliasFact = aliasCapture?.renderedArrayAlias;

      if (aliasCapture && aliasFact) {
        const fragment = reconstruction.expression;
        const capturedName = aliases.get(aliasCapture.id);
        const definitionName = options.renderComponent
          ? options.renderedArrayDefinitions?.get(options.renderComponent.source)
          : undefined;

        if (
          aliasCapture.kind !== "value" ||
          aliasCapture.mutable ||
          aliasCapture.sourceUseId ||
          reconstruction.sourceUseId ||
          metadataBridgeBinding(options.renderComponent, aliasCapture.id) ||
          !capturedName ||
          !definitionName ||
          !isCanonicalChild(fragment) ||
          fragment.kind !== "fragment" ||
          fragment.occurrence !== aliasFact.fragmentOccurrence ||
          fragment.children.length !== aliasFact.elementOccurrences.length ||
          fragment.children.some(
            (child, index) =>
              child.kind !== "element" ||
              child.namespace !== "html" ||
              child.occurrence !== aliasFact.elementOccurrences[index] ||
              child.attributes.some((attribute) => attribute.kind !== "static") ||
              child.children.some((item) => item.kind !== "text"),
          )
        )
          throw new TypeError("A rendered array lost its compiler-owned alias relation");

        const reconstructedName = uniqueName("__claimed_" + reconstruction.binding.name, names);

        statements.push(
          constant(
            reconstructedName,
            generateChild(fragment, continuationOptions, runtimeOwner(options, span)),
            continuationOptions,
          ),
        );
        statements.push(
          constant(
            aliases.get(reconstruction.binding.id)!,
            call(
              optionsRuntime(options),
              "rejoinCapturedRenderedArray",
              [
                runtimeOwner(options, span),
                record,
                literal(continuation.id, span, options.source),
                literal(aliasCapture.id, span, options.source),
                identifier(definitionName, span, options.source),
                identifier(capturedName, span, options.source),
                identifier(reconstructedName, span, options.source),
                array(
                  aliasFact.elementOccurrences.map((occurrence) =>
                    literal(occurrence, span, options.source),
                  ),
                  span,
                  options.source,
                ),
              ],
              span,
              options.source,
            ),
            continuationOptions,
          ),
        );
        continue;
      }

      statements.push({
        type: "VariableDeclaration",
        kind: "const",
        declarations: [
          {
            type: "VariableDeclarator",
            id: identifier(aliases.get(reconstruction.binding.id)!, span, options.source),
            init: isCanonicalChild(reconstruction.expression)
              ? generateChild(
                  reconstruction.expression,
                  continuationOptions,
                  runtimeOwner(options, span),
                )
              : generateExpression(reconstruction.expression, continuationOptions),
          },
        ],
      });
    }
  }

  const result = continuation.value
    ? isCanonicalChild(continuation.value)
      ? generateChild(continuation.value, continuationOptions, runtimeOwner(options, span))
      : generateExpression(continuation.value, continuationOptions)
    : literal(null, span, options.source);

  statements.push(returnStatement(result, span, options.source));
  return { type: "BlockStatement", body: statements, ...loc(span, options.source) };
}

function resumeSourceCacheGetExpression(
  useId: string,
  cacheName: string,
  span: SourceSpan,
  source: SourcePositions,
): GeneratedNode {
  return {
    type: "CallExpression",
    callee: member(identifier(cacheName, span, source), "get", span, source),
    arguments: [literal(useId, span, source)],
    optional: false,
    ...loc(span, source),
  };
}

function member(
  objectNode: GeneratedNode,
  name: string,
  span: SourceSpan,
  source: SourcePositions,
): GeneratedNode {
  return {
    type: "MemberExpression",
    object: objectNode,
    property: identifier(name, span, source),
    computed: false,
    optional: false,
  };
}

function runtimeOwner(options: IndexedGeneratedOptions, sourceSpan: SourceSpan): GeneratedNode {
  return identifier(options.ownerName ?? "owner", sourceSpan, options.source);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFunction(value: Record<string, unknown>): boolean {
  return (
    value.kind === "function" || value.kind === "arrow" || value.kind === "function-expression"
  );
}

function patternBindingIds(pattern: CanonicalPattern): string[] {
  if (pattern.kind === "identifier") return pattern.bindingId ? [pattern.bindingId] : [];

  if (pattern.kind === "rest") return patternBindingIds(pattern.argument);

  if (pattern.kind === "default") return patternBindingIds(pattern.left);

  if (pattern.kind === "array")
    return pattern.elements.flatMap((item) => (item ? patternBindingIds(item) : []));

  return pattern.properties
    .flatMap((item) => patternBindingIds(item.value))
    .concat(pattern.rest ? patternBindingIds(pattern.rest) : []);
}

function collectNames(value: unknown, names = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectNames(item, names);

    return names;
  }

  if (typeof value !== "object" || value === null) return names;

  const record = value as Record<string, unknown>;

  if (record.kind === "identifier" && typeof record.name === "string") names.add(record.name);

  for (const item of Object.values(record)) collectNames(item, names);

  return names;
}

function collectResumeNames(value: unknown, names = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectResumeNames(item, names);
    return names;
  }

  if (typeof value !== "object" || value === null) return names;

  const record = value as Record<string, unknown>;

  if (typeof record.name === "string") names.add(record.name);
  if (typeof record.local === "string") names.add(record.local);
  if (typeof record.exported === "string") names.add(record.exported);

  for (const item of Object.values(record)) collectResumeNames(item, names);
  return names;
}

function uniqueName(base: string, used: Set<string>): string {
  let name = base;
  let suffix = 0;

  while (used.has(name)) name = `${base}_${++suffix}`;

  used.add(name);

  return name;
}

function generateClientCapability(
  bindings: ReadonlyMap<string, ClientBinding>,
  ownerName: string,
  usedNames: Set<string>,
  sourceSpan: SourceSpan,
  options: IndexedGeneratedOptions,
  runtime: GeneratedNode,
): { readonly name: string; readonly declarations: readonly GeneratedNode[] } | null {
  if (
    ![...bindings.values()].some(
      (binding) => binding.kind === "namespace" || binding.kind === "operation",
    )
  )
    return null;

  const capabilityName = uniqueName("__client", usedNames);

  return {
    name: capabilityName,
    declarations: [
      {
        type: "VariableDeclaration",
        kind: "const",
        declarations: [
          {
            type: "VariableDeclarator",
            id: identifier(capabilityName, sourceSpan, options.source),
            init: call(
              runtime,
              "createClient",
              [identifier(ownerName, sourceSpan, options.source)],
              sourceSpan,
              options.source,
            ),
            ...loc(sourceSpan, options.source),
          },
        ],
        ...loc(sourceSpan, options.source),
      },
    ],
  };
}

function invoke(
  callee: GeneratedNode,
  args: readonly GeneratedNode[],
  sourceSpan: SourceSpan,
  source: SourcePositions,
): GeneratedNode {
  return {
    type: "CallExpression",
    callee,
    arguments: args,
    optional: false,
    ...loc(sourceSpan, source),
  };
}

function call(
  objectNode: GeneratedNode,
  name: string,
  args: readonly GeneratedNode[],
  sourceSpan: SourceSpan,
  source: SourcePositions,
): GeneratedNode {
  return {
    type: "CallExpression",
    callee: {
      type: "MemberExpression",
      object: objectNode,
      property: identifier(name, sourceSpan, source),
      computed: false,
      optional: false,
    },
    arguments: args,
    optional: false,
    ...loc(sourceSpan, source),
  };
}

function arrow(
  params: readonly GeneratedNode[],
  body: GeneratedNode,
  sourceSpan: SourceSpan,
  source: SourcePositions,
  async = false,
): GeneratedNode {
  return {
    type: "ArrowFunctionExpression",
    id: null,
    generator: false,
    async,
    expression: body.type !== "BlockStatement",
    params,
    body,
    ...loc(sourceSpan, source),
  };
}

function array(
  elements: readonly (GeneratedNode | null)[],
  sourceSpan: SourceSpan,
  source: SourcePositions,
): GeneratedNode {
  return { type: "ArrayExpression", elements, ...loc(sourceSpan, source) };
}

function object(
  properties: readonly GeneratedNode[],
  sourceSpan: SourceSpan,
  source: SourcePositions,
): GeneratedNode {
  return { type: "ObjectExpression", properties, ...loc(sourceSpan, source) };
}

function property(
  name: string,
  value: GeneratedNode,
  sourceSpan: SourceSpan,
  source: SourcePositions,
): GeneratedNode {
  return {
    type: "Property",
    key: /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)
      ? identifier(name, sourceSpan, source)
      : literal(name, sourceSpan, source),
    value,
    kind: "init",
    method: false,
    shorthand: false,
    computed: false,
    ...loc(sourceSpan, source),
  };
}

function ownProperty(
  name: string,
  value: GeneratedNode,
  sourceSpan: SourceSpan,
  source: SourcePositions,
): GeneratedNode {
  const result = property(name, value, sourceSpan, source);

  return name === "__proto__"
    ? { ...result, computed: true, key: literal(name, sourceSpan, source) }
    : result;
}

function literal(
  value: string | number | boolean | null,
  sourceSpan: SourceSpan,
  source: SourcePositions,
): GeneratedNode {
  return {
    type: "Literal",
    value,
    raw: typeof value === "string" ? JSON.stringify(value) : String(value),
    ...loc(sourceSpan, source),
  };
}

function identifier(name: string, sourceSpan: SourceSpan, source: SourcePositions): GeneratedNode {
  return { type: "Identifier", name, ...loc(sourceSpan, source) };
}

function exportNameNode(
  name: string,
  sourceSpan: SourceSpan,
  source: SourcePositions,
): GeneratedNode {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)
    ? identifier(name, sourceSpan, source)
    : literal(name, sourceSpan, source);
}

function generatePattern(
  pattern: CanonicalPattern,
  options: IndexedGeneratedOptions,
): GeneratedNode {
  if (pattern.kind === "identifier") return identifier(pattern.name, pattern.span, options.source);

  if (pattern.kind === "rest")
    return {
      type: "RestElement",
      argument: generatePattern(pattern.argument, options),
      ...loc(pattern.span, options.source),
    };

  if (pattern.kind === "default")
    return {
      type: "AssignmentPattern",
      left: generatePattern(pattern.left, options),
      right: generateExpression(pattern.right, options),
      ...loc(pattern.span, options.source),
    };

  if (pattern.kind === "array")
    return array(
      pattern.elements.map((item) => (item ? generatePattern(item, options) : null)),
      pattern.span,
      options.source,
    );

  const properties: GeneratedNode[] = pattern.properties.map((item) =>
    property(item.key, generatePattern(item.value, options), item.span, options.source),
  );

  if (pattern.rest)
    properties.push({
      type: "RestElement",
      argument: generatePattern(pattern.rest, options),
      ...loc(pattern.rest.span, options.source),
    });

  return object(properties, pattern.span, options.source);
}

function importNamespace(namespace: GeneratedNode, source: string): GeneratedNode {
  return {
    type: "ImportDeclaration",
    specifiers: [{ type: "ImportNamespaceSpecifier", local: namespace }],
    source: literal(source, emptySpan(), EMPTY_SOURCE_POSITIONS),
    phase: null,
    attributes: [],
  };
}

function createSourcePositions(source: string): SourcePositions {
  const lineStarts = [0];

  for (let index = 0; index < source.length; index++) {
    const code = source.charCodeAt(index);

    if (code === 13) {
      if (source.charCodeAt(index + 1) === 10) index++;

      lineStarts.push(index + 1);
    } else if (code === 10) {
      lineStarts.push(index + 1);
    }
  }

  return { source, lineStarts };
}

function loc(
  sourceSpan: SourceSpan,
  source: SourcePositions,
): { loc: { start: Position; end: Position } } {
  return {
    loc: { start: position(sourceSpan.start, source), end: position(sourceSpan.end, source) },
  };
}

function position(offset: number, positions: SourcePositions): Position {
  const requestedEnd = Math.max(0, offset);
  const end = Number.isNaN(requestedEnd)
    ? 0
    : Math.min(positions.source.length, Math.trunc(requestedEnd));

  if (
    end > 0 &&
    end < positions.source.length &&
    positions.source.charCodeAt(end - 1) === 13 &&
    positions.source.charCodeAt(end) === 10
  ) {
    return { line: lineStartIndexAtOrBefore(positions.lineStarts, end - 1) + 2, column: 0 };
  }

  const lineIndex = lineStartIndexAtOrBefore(positions.lineStarts, end);

  return { line: lineIndex + 1, column: end - positions.lineStarts[lineIndex]! };
}

function lineStartIndexAtOrBefore(lineStarts: readonly number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length;

  while (low < high) {
    const middle = Math.floor((low + high) / 2);

    if (lineStarts[middle]! <= offset) low = middle + 1;
    else high = middle;
  }

  return low - 1;
}

function emptySpan(): SourceSpan {
  return { start: 0, end: 0 };
}
