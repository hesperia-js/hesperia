import { parseSync } from "oxc-parser";
import { transformSync } from "oxc-transform";
import remapping from "@jridgewell/remapping";
import {
  decodedMappings,
  encodedMappings,
  type SourceMapSegment,
  originalPositionFor,
  traceSegment,
  TraceMap,
  type SourceMapInput,
} from "@jridgewell/trace-mapping";
import { snapshotChannelProjectDefaults, type ChannelProjectDefaults } from "hesperia/runtime";
import { canonicalize } from "./canonical.ts";
import type { CapabilityBindingKeys } from "./resolve.ts";
import {
  indexAuthoredSyntaxRoles,
  parseAuthoredSyntax,
  type AuthoredSyntaxNode,
  type AuthoredSyntaxRole,
} from "./authored-syntax.ts";
import {
  collectCanonicalSvgFacts,
  unavailableSvgAdvisoryFacts,
  type SvgAdvisoryFacts,
  type SvgSourceRangeResolver,
  type SvgSourceRole,
} from "./svg-advisory-facts.ts";
import {
  validateComponentBindingReads,
  validateComponentAsyncIteration,
  validateStructuralAssignments,
} from "./body-validation.ts";
import {
  canonicalDebugSidecar,
  inspectCanonicalSource,
  encodeCanonicalModule,
  type CanonicalDebugSidecar,
  type CanonicalModule,
  type CompilerDiagnostic,
  type SourceSpan,
} from "./ir.ts";
import {
  analysisFingerprint,
  checkedAnalysis,
  checkedDataEncoding,
  checkedOutputDataEncoding,
} from "./checked-emission.ts";
import {
  generatedNativeImportEdges,
  prepareGeneratedModule,
  printPreparedGeneratedModule,
  readUnprintedStyleOwners,
  readPreparedGeneratedModuleRequestImportDescriptorReexports,
  readPreparedGeneratedModuleRequestImportBootstrap,
  readPreparedGeneratedModuleRequestImportSites,
  readPreparedGeneratedModuleResumeExports,
  readPreparedGeneratedModuleUseShape,
  type ClientBinding,
  type GeneratedNativeImportEdge,
  type GeneratedRequestImportDescriptorReexport,
  type GeneratedRequestImportBootstrap,
  type GeneratedModuleUseShape,
  type GeneratedRequestImportSite,
  type PreparedGeneratedModule,
  type RequestImportDescriptorReexportV1,
  type RequestImportRootV1,
} from "./generate.ts";
import { analyzeRenderPlan, type CompiledRenderPlan, type RenderSourceUse } from "./render-plan.ts";
import {
  analyzeCompatiblePlan,
  compatibleImportOrigins,
  type CompatibleAnalysis,
  type CompatibleCompileOptions,
  type CompatibleComponentCall,
  type CompatibleImportOrigin,
} from "./compatible-plan.ts";
import {
  isPendingRenderedPropDiagnostic,
  unprovedRenderedPropDiagnostics,
  type ComponentPropsAnalysis,
  type ComponentPropsMetadata,
} from "./props-analysis.ts";
import {
  prepareCompatibleStateSites,
  retainCompatibleStateSites,
  sameFactoryStateSites,
} from "./compatible-state-sites.ts";
import type { OperationCallAnalysis, OperationCallMetadata } from "./operation-call-analysis.ts";
import { resolveModuleSemantics, type ModuleSemantics } from "./semantics.ts";
import { lfLineStarts as lineStarts } from "./utils.ts";
import { checkedNativeMarkupContextForEmission } from "./checking.ts";
import {
  checkedObjectProfileDiagnostics,
  inheritTarget,
  targetFor,
  terminalModuleDiagnostics,
  terminalOptionDiagnostics,
} from "./terminal-cli.ts";

interface SourceMap {
  readonly version: 3;
  readonly sources: string[];
  readonly names: string[];
  readonly mappings: string;
  readonly sourcesContent?: (string | null)[];
}

interface AuthoredModuleCapture {
  readonly hasDynamicImports: boolean;
  readonly source: string;
  readonly sourceDigest: string;
  readonly normalized: NonNullable<ModuleAnalysis["normalized"]>;
  readonly normalizedCode: string;
  readonly normalizedMap: unknown;
  readonly normalizedMapDigest: string | undefined;
  readonly mapOffset: ModuleAnalysis["mapOffset"];
  readonly canonicalEncodingDigest: string | undefined;
  readonly semantics: ModuleSemantics;
  readonly semanticsEncoding: string | undefined;
}

interface OptionalChainSpineNode {
  readonly kind: "member" | "call";
  readonly span: SourceSpan;
}

interface OptionalChainRootFact {
  readonly chainSpan: SourceSpan;
  readonly expressionSpan: SourceSpan;
  readonly expressionKind: "member" | "call";
  readonly spineNodes: readonly OptionalChainSpineNode[];
}

interface OptionalChainMembership {
  readonly root: object;
  readonly rootFact: OptionalChainRootFact;
}

interface OptionalChainFacts {
  readonly roots: WeakMap<object, OptionalChainRootFact>;
  readonly calls: WeakMap<object, OptionalChainMembership>;
  readonly memberships: WeakMap<object, OptionalChainMembership>;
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

const optionalChainFactsByModule = new WeakMap<object, OptionalChainFacts>();

function semanticHashWithOptionalChains(
  canonicalHash: string,
  optionalChains: OptionalChainFacts | undefined,
): string {
  if (!optionalChains?.semanticPaths.length) return canonicalHash;
  return sha256(
    canonicalHash + "\noptional-chain-paths:" + JSON.stringify(optionalChains.semanticPaths),
  );
}

function parserNode(
  value: unknown,
): { readonly type: string; readonly [key: string]: unknown } | null {
  return typeof value === "object" &&
    value !== null &&
    typeof (value as { type?: unknown }).type === "string"
    ? (value as { readonly type: string; readonly [key: string]: unknown })
    : null;
}

function parserSpan(value: { readonly [key: string]: unknown }): SourceSpan | undefined {
  return typeof value.start === "number" && typeof value.end === "number"
    ? Object.freeze({ start: value.start, end: value.end })
    : undefined;
}

function collectOptionalChainFacts(program: unknown, module: CanonicalModule): OptionalChainFacts {
  const parserFacts: OptionalChainRootFact[] = [];
  const visitParser = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visitParser(item);
      return;
    }

    const current = parserNode(value);

    if (!current) return;

    if (current.type === "ChainExpression") {
      const expression = parserNode(current.expression);
      const chainSpan = parserSpan(current);
      const expressionSpan = expression ? parserSpan(expression) : undefined;

      if (
        chainSpan &&
        expressionSpan &&
        (expression?.type === "MemberExpression" || expression?.type === "CallExpression")
      ) {
        const spineNodes: OptionalChainSpineNode[] = [];
        const visitSpine = (candidate: unknown): void => {
          const node = parserNode(candidate);

          if (!node || node.type === "ChainExpression" || node.type === "ParenthesizedExpression")
            return;

          if (node.type === "CallExpression") {
            const callSpan = parserSpan(node);

            if (callSpan) spineNodes.push(Object.freeze({ kind: "call", span: callSpan }));
            visitSpine(node.callee);
          } else if (node.type === "MemberExpression") {
            const memberSpan = parserSpan(node);

            if (memberSpan) spineNodes.push(Object.freeze({ kind: "member", span: memberSpan }));
            visitSpine(node.object);
          }
        };

        visitSpine(expression);
        parserFacts.push(
          Object.freeze({
            chainSpan,
            expressionSpan,
            expressionKind: expression.type === "MemberExpression" ? "member" : "call",
            spineNodes: Object.freeze(spineNodes),
          }),
        );
      }
    }

    for (const [key, child] of Object.entries(current))
      if (key !== "parent" && key !== "loc" && key !== "range") visitParser(child);
  };

  visitParser(program);

  const canonicalByKey = new Map<string, object[]>();
  const visitCanonical = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visitCanonical(item);
      return;
    }

    if (typeof value !== "object" || value === null) return;
    const current = value as Record<string, unknown>;

    if (
      (current.kind === "member" || current.kind === "call") &&
      typeof current.span === "object" &&
      current.span !== null
    ) {
      const span = current.span as SourceSpan;
      const key = current.kind + ":" + span.start + ":" + span.end;
      const candidates = canonicalByKey.get(key) ?? [];

      candidates.push(value);
      canonicalByKey.set(key, candidates);
    }

    for (const child of Object.values(current)) visitCanonical(child);
  };

  visitCanonical(module);

  const canonicalPaths = canonicalNodePaths(module);
  const roots = new WeakMap<object, OptionalChainRootFact>();
  const pendingMemberships = new Map<object, OptionalChainMembership[]>();
  const semanticPaths: {
    readonly root: readonly (string | number)[];
    readonly spine: readonly {
      readonly kind: "member" | "call";
      readonly path: readonly (string | number)[];
    }[];
  }[] = [];
  const unjoinedRoots: {
    readonly expressionKind: "member" | "call";
    readonly expressionSpan: SourceSpan;
  }[] = [];

  for (const fact of parserFacts) {
    const rootKey =
      fact.expressionKind + ":" + fact.expressionSpan.start + ":" + fact.expressionSpan.end;
    const rootCandidates = canonicalByKey.get(rootKey);

    if (!rootCandidates || rootCandidates.length !== 1) {
      unjoinedRoots.push(
        Object.freeze({ expressionKind: fact.expressionKind, expressionSpan: fact.expressionSpan }),
      );
      continue;
    }

    const root = rootCandidates[0]!;
    let spineJoined = true;
    const joinedSpine: {
      readonly kind: "member" | "call";
      readonly path: readonly (string | number)[];
    }[] = [];

    for (const spineNode of fact.spineNodes) {
      const candidates = canonicalByKey.get(
        spineNode.kind + ":" + spineNode.span.start + ":" + spineNode.span.end,
      );

      if (!candidates || candidates.length !== 1) {
        spineJoined = false;
        continue;
      }

      const node = candidates[0]!;
      const entries = pendingMemberships.get(node) ?? [];

      entries.push({ root, rootFact: fact });
      pendingMemberships.set(node, entries);
      const path = canonicalPaths.get(node);

      if (path) joinedSpine.push(Object.freeze({ kind: spineNode.kind, path }));
      else spineJoined = false;
    }

    const rootPath = canonicalPaths.get(root);

    if (rootPath && spineJoined) {
      roots.set(root, fact);
      semanticPaths.push(
        Object.freeze({
          root: Object.freeze([...rootPath]),
          spine: Object.freeze(joinedSpine),
        }),
      );
    } else {
      unjoinedRoots.push(
        Object.freeze({ expressionKind: fact.expressionKind, expressionSpan: fact.expressionSpan }),
      );
    }
  }

  const memberships = new WeakMap<object, OptionalChainMembership>();
  const calls = new WeakMap<object, OptionalChainMembership>();

  for (const [node, entries] of pendingMemberships) {
    const validEntries = entries.filter((entry) => roots.has(entry.root));

    if (validEntries.length !== 1) continue;
    const membership = Object.freeze(validEntries[0]!);

    memberships.set(node, membership);
    if ((node as { readonly kind?: unknown }).kind === "call") calls.set(node, membership);
  }

  return {
    roots,
    calls,
    memberships,
    semanticPaths: Object.freeze(semanticPaths),
    unjoinedRoots: Object.freeze(unjoinedRoots),
  };
}

function attachOptionalChainFacts(
  module: CanonicalModule,
  originalNodeFor: (node: object) => object | undefined,
  originalFacts: OptionalChainFacts | undefined,
): OptionalChainFacts | undefined {
  if (!originalFacts) return;
  const cloneForOriginal = new WeakMap<object, object>();
  const repeatedOriginals = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }

    if (typeof value !== "object" || value === null) return;

    const original = originalNodeFor(value);

    if (original) {
      if (cloneForOriginal.has(original)) repeatedOriginals.add(original);
      else cloneForOriginal.set(original, value);
    }

    for (const child of Object.values(value)) visit(child);
  };

  visit(module);

  const roots = new WeakMap<object, OptionalChainRootFact>();
  const calls = new WeakMap<object, OptionalChainMembership>();
  const memberships = new WeakMap<object, OptionalChainMembership>();
  const attach = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) attach(item);
      return;
    }

    if (typeof value !== "object" || value === null) return;

    const original = originalNodeFor(value);

    if (original && !repeatedOriginals.has(original)) {
      const rootFact = originalFacts.roots.get(original);

      if (rootFact) roots.set(value, rootFact);
      const membership = originalFacts.memberships.get(original);

      if (membership && !repeatedOriginals.has(membership.root)) {
        const rootClone = cloneForOriginal.get(membership.root);

        if (rootClone) {
          const cloneMembership = Object.freeze({ root: rootClone, rootFact: membership.rootFact });

          memberships.set(value, cloneMembership);

          if ((value as { readonly kind?: unknown }).kind === "call")
            calls.set(value, cloneMembership);
        }
      }
    }

    for (const child of Object.values(value)) attach(child);
  };

  attach(module);

  return {
    roots,
    calls,
    memberships,
    semanticPaths: originalFacts.semanticPaths,
    unjoinedRoots: originalFacts.unjoinedRoots,
  };
}

const authoredSourceByModule = new WeakMap<object, AuthoredModuleCapture>();

function parseNormalizedSyntax(filename: string, code: string) {
  return parseSync(filename, code, {
    lang: "jsx",
    astType: "js",
    range: true,
    sourceType: "module",
  });
}

export function authoredMarkupRangeResolver(
  analysis: ModuleAnalysis,
): SvgSourceRangeResolver | undefined {
  const captured = authoredSourceByModule.get(analysis.result.ir);
  const normalized = analysis.normalized;

  if (
    !captured ||
    !normalized ||
    captured.normalized !== normalized ||
    captured.normalizedCode !== normalized.code ||
    captured.normalizedMap !== normalized.map ||
    captured.mapOffset !== analysis.mapOffset ||
    captured.sourceDigest !== analysis.authoredSourceDigest ||
    captured.normalizedMapDigest === undefined
  )
    return undefined;

  const encoding = checkedDataEncoding(normalized.map, true);

  if (encoding === undefined || sha256(encoding) !== captured.normalizedMapDigest) return undefined;

  const filename = analysis.result.ir.filename;
  const parsed = parseNormalizedSyntax(filename, normalized.code);

  if (parsed.errors.some((error) => error.severity !== "Warning")) return undefined;

  return createSvgSourceRangeResolver(
    filename,
    captured.source,
    normalized.code,
    normalized.map,
    parsed.program,
  );
}

declare const preparedAnalysisBrand: unique symbol;

/** @internal Opaque one-use emission state backed by a private WeakMap. */
export interface PreparedAnalysisEmission {
  /** Internal nominal brand; runtime state is held outside this object. */
  readonly [preparedAnalysisBrand]: never;
}

interface PreparedAnalysisEmissionState {
  readonly analysis: ModuleAnalysis;
  readonly options: CompileOptions;
  readonly authoredSourceCapture?: PreparedAnalysisAuthoredSource;
  readonly generated?: PreparedGeneratedModule;
  readonly diagnosticResult?: CompileResult;
  readonly finish: () => CompileResult;
  consumed: boolean;
}

interface PreparedAnalysisAuthoredSourceInput {
  readonly analysis: ModuleAnalysis;
  readonly source: string;
}

interface PreparedAnalysisAuthoredSource {
  readonly analysis: ModuleAnalysis;
  readonly source: string;
  readonly sourceDigest: string;
  readonly fingerprint: string;
  readonly originalNodeForEmission: (node: object) => object | undefined;
  readonly normalizedCode: string;
  readonly normalizedMap: unknown;
}

const preparedAnalysisEmissions = new WeakMap<object, PreparedAnalysisEmissionState>();

/** Options controlling one immutable compiler snapshot. */
export interface CompileOptions {
  /** Stable source name used in diagnostics and source maps. */
  readonly filename?: string;
  /** Runtime module imported by generated browser code. */
  readonly runtimeModule?: string;
  /** @internal Exact private native bridge import used for server Graph construction. */
  readonly nativeGraphBridgeSpecifier?: string;
  /** @internal Checked private native server-intrinsics alias used to seal request thunks. */
  readonly nativeRequestImportCarrierSpecifier?: string;
  /** @internal Exact selected Page roots authorized for request-import emission. */
  readonly requestImportRoots?: readonly RequestImportRootV1[];
  /** @internal Direct generated exports for checked Page descriptor bindings. */
  readonly requestImportDescriptorReexports?: readonly RequestImportDescriptorReexportV1[];
  /** @internal Candidate-only lowering of the checked Native entry or owner bridge. */
  readonly requestImportBootstrapRole?: "entry" | "bridge";
  /** Oxc target used for the final browser syntax lowering. */
  readonly target?: string;
  /** Permit the explicit unsafeHTML escape hatch in authored modules. */
  readonly allowUnsafeHTML?: boolean;
  /** Associate the project's embedded-document permission with compiled definitions. */
  readonly allowUnsafeEmbed?: boolean;
  /** Complete project channel fallback pair; omission uses 10000 ms and 64 unfinished sends. */
  readonly channelDefaults?: ChannelProjectDefaults;
  /** Permit the validated whole-document root shell in this module. */
  readonly documentShell?: boolean;
  /** Enable finite dynamic-import lowering for browser bundlers. */
  readonly browserTarget?: boolean;
  /** @internal Original managed browser attempt used to identify emitted native import sites. */
  readonly assetAttemptId?: string;
  /** @internal Emit keyed server operations or browser claim continuations instead of browser mount code. */
  readonly renderTarget?: "server" | "resume";
  /** @internal Captured build identity shared by the server and browser resume compilation. */
  readonly renderIdentity?: string;
  /** @internal Emit compatible-update facts and a separate inert definitions artifact. */
  readonly compatible?: CompatibleCompileOptions;
  /** @internal Shared private CSS plan module imported only by generated browser components. */
  readonly styleRuntimeModule?: string;
  /** @internal Stable module entry ID in the private CSS plan. */
  readonly styleEntryId?: string;
  /** @internal Only entries with nonempty static CSS closures need an inactive preload. */
  readonly stylePreloadEntry?: boolean;
  /** @internal Stable project-relative path used only for private CSS owner IDs. */
  readonly styleIdentity?: string;
}

/** Result of compiling one module, including canonical meaning and debug metadata. */
export interface CompileResult {
  /** Executable JavaScript, or an empty string when parsing or lowering reports an error. */
  readonly code: string;
  /** Composed source map back to authored source when the completed stages supply one. */
  readonly map: unknown;
  /**
   * Resolved canonical module with spans in normalized JavaScript coordinates.
   * Use `debug` for authored locations. Failed parsing supplies an empty module.
   */
  readonly ir: CanonicalModule;
  /** Compiler diagnostics; use the checking API separately for TypeScript diagnostics. */
  readonly diagnostics: readonly CompilerDiagnostic[];
  /** SHA-256 hex digest of canonical semantic encoding, excluding source locations. */
  readonly semanticHash: string;
  /** Collected import, declaration, export, and component names for this module. */
  readonly semantics: ModuleSemantics;
  /** @internal Generated component IDs and names used by the private CSS plan. */
  readonly styleOwners?: readonly { readonly id: string; readonly name?: string }[];
  /** @internal Server/resume plan from the same canonical and client-binding snapshot. */
  readonly renderPlan?: CompiledRenderPlan;
  /** @internal Actual generated resume module exports; absent outside resume emission. */
  readonly resumeExports?: {
    readonly descriptors: string;
    readonly definitions?: string;
  };
  /** @internal Same-analysis compatible facts and generated definition artifact. */
  readonly compatible?: {
    readonly facts: import("hesperia/runtime").CompiledCompatibleFacts;
    readonly reasons: readonly string[];
    readonly factoryCode: string;
    readonly factoryExport: string;
    readonly capabilitiesExport: string;
    readonly authoredSourceDigest: string;
    readonly preAttachmentSemanticHash: string;
    readonly emittedSemanticHash: string;
    /** Exact same-analysis metadata attached to the emitted canonical module. */
    readonly checkedMetadata: {
      readonly props: Readonly<Record<string, ComponentPropsMetadata>>;
      readonly operations: Readonly<Record<string, OperationCallMetadata>>;
    };
    readonly imports: readonly CompatibleImportOrigin[];
    readonly componentImports: readonly {
      readonly component: string;
      readonly origins: readonly string[];
    }[];
    readonly componentCalls: readonly {
      readonly component: string;
      readonly calls: readonly CompatibleComponentCall[];
      readonly complete: boolean;
    }[];
    /** Exact source-object intersection of the one render and compatible analysis. */
    readonly components: readonly {
      readonly canonicalPath: readonly (string | number)[];
      readonly emittedPath: readonly (string | number)[];
      readonly renderId: string;
      readonly preservation: string;
      readonly hasFirstParameter: boolean;
    }[];
  };
  /** Authored source spans keyed by deterministic canonical traversal IDs, not binding IDs. */
  readonly debug: CanonicalDebugSidecar;
}

/** One analyzed source snapshot, before executable generation. */
export interface ModuleAnalysis {
  /** Validated snapshot before executable emission; `code` is initially empty. */
  readonly result: CompileResult;
  /** @internal Source-derived SVG facts retained with this exact analysis. */
  readonly svgFacts?: SvgAdvisoryFacts;
  /** TypeScript-erased source and its map to authored source, when normalization succeeded. */
  readonly normalized?: { readonly code: string; readonly map?: unknown };
  /** @internal Digest of the exact authored bytes supplied to this compiler analysis. */
  readonly authoredSourceDigest?: string;
  /** Translate a normalized string offset to its authored offset for subsequent compiler stages. */
  readonly mapOffset?: (offset: number) => number;
  /** Native-checker prop contracts keyed by authored parameter offset. */
  readonly componentProps?: ComponentPropsAnalysis;
  /** @internal Checked operation arguments keyed by their exact authored call span. */
  readonly operationCalls?: OperationCallAnalysis;
}

/** Exact source/emission association retained for a genuine CompileResult object. */
export interface EmittedAnalysisReferenceSource {
  readonly actualAnalysis: ModuleAnalysis;
  readonly actualCompileResult: CompileResult;
  readonly filename: string;
  /** Exact private options snapshot used to generate this result. */
  readonly options: CompileOptions;
  /** Complete checked encoding of every retained option field. */
  readonly optionsEncoding: string;
  /** Comparison encoding with only the original attempt identity removed. */
  readonly optionsComparisonEncoding: string;
  readonly authoredSource: string;
  readonly normalizedSource: string;
  readonly emittedCode: string;
  readonly emittedMap: unknown;
  /** Complete checked encoding of the exact compiler map object, when present. */
  readonly emittedMapEncoding?: string;
  /** Complete checked encoding of the exact CompileResult object. */
  readonly compileResultEncoding: string;
  /** Comparison encoding with only separately compared emitted products removed. */
  readonly compileResultComparisonEncoding: string;
  readonly useShape?: GeneratedModuleUseShape;
  readonly requestImportSites?: readonly GeneratedRequestImportSite[];
  readonly requestImportDescriptorReexports?: readonly GeneratedRequestImportDescriptorReexport[];
}

interface EmittedAnalysisReferenceSourceBinding {
  readonly value: EmittedAnalysisReferenceSource;
  readonly authoredSourceDigest: string;
  readonly analysisFingerprint: string;
  readonly mapEncodingDigest?: string;
  readonly optionsEncoding: string;
  readonly optionsComparisonEncoding: string;
  readonly compileResultEncoding: string;
  readonly compileResultComparisonEncoding: string;
  readonly compatibleFactoryCode?: string;
}

const emittedAnalysisReferenceSources = new WeakMap<
  object,
  EmittedAnalysisReferenceSourceBinding
>();

function normalizeCompilerInput(filename: string, source: string) {
  return transformSync(filename, source, {
    lang: filename.endsWith(".tsx") ? "tsx" : "ts",
    jsx: "preserve",
    target: "esnext",
    sourcemap: true,
  });
}

/** @internal Check the normalized bytes separately from the authored startup coordinates. */
export function matchesStartupNormalization(
  filename: string,
  source: string,
  normalizedSource: string,
): boolean {
  try {
    const normalized = normalizeCompilerInput(filename, source);

    return normalized.errors.length === 0 && normalized.code === normalizedSource;
  } catch {
    return false;
  }
}

/** Share compiler validation and authored diagnostics with checking and editor snapshots. */
export function analyzeModule(source: string, options: CompileOptions = {}): ModuleAnalysis {
  return analyzeSource(source, options, "compile");
}

interface CapabilitySourceAnalysis {
  readonly result: Pick<CompileResult, "ir" | "diagnostics">;
  readonly mapOffset?: (offset: number) => number;
}

/** @internal Capability traversal reads only canonical bindings, diagnostics and locations. */
export function analyzeCapabilitySource(
  source: string,
  options: CompileOptions,
  capabilityKeys: CapabilityBindingKeys,
): CapabilitySourceAnalysis {
  return analyzeSource(source, options, { capabilityKeys });
}

function analyzeSource(source: string, options: CompileOptions, purpose: "compile"): ModuleAnalysis;
function analyzeSource(
  source: string,
  options: CompileOptions,
  purpose: { readonly capabilityKeys: CapabilityBindingKeys },
): CapabilitySourceAnalysis;
function analyzeSource(
  source: string,
  options: CompileOptions,
  purpose: "compile" | { readonly capabilityKeys: CapabilityBindingKeys },
): ModuleAnalysis | CapabilitySourceAnalysis {
  const compiling = purpose === "compile";
  const filename = options.filename ?? "module.tsx";
  const diagnostics: CompilerDiagnostic[] = terminalOptionDiagnostics(options);

  if (diagnostics.length)
    return retainAnalysisTarget({ result: failedResult(filename, diagnostics) }, options);

  const normalized = normalizeCompilerInput(filename, source);

  diagnostics.push(...oxcDiagnostics(normalized.errors));

  if (diagnostics.some((item) => item.severity === "error"))
    return retainAnalysisTarget(
      {
        result: failedResult(filename, diagnostics),
        ...(compiling
          ? { svgFacts: unavailableSvgAdvisoryFacts("analysis-unavailable-before-normalization") }
          : {}),
      },
      options,
    );

  const authoredOffset = offsetMapper(normalized.code, source, normalized.map);
  const normalizedMapEncoding = compiling ? checkedDataEncoding(normalized.map, true) : undefined;
  const normalizedMapDigest =
    normalizedMapEncoding === undefined ? undefined : sha256(normalizedMapEncoding);
  const parsed = parseNormalizedSyntax(filename, normalized.code);

  diagnostics.push(
    ...oxcDiagnostics(parsed.errors).map((item) => mapDiagnostic(item, authoredOffset)),
  );

  if (diagnostics.some((item) => item.severity === "error"))
    return retainAnalysisTarget(
      {
        result: failedResult(filename, diagnostics),
        ...(compiling
          ? { svgFacts: unavailableSvgAdvisoryFacts("analysis-unavailable-before-canonical-ir") }
          : {}),
      },
      options,
    );

  const ir = canonicalize(parsed.program, filename, {
    capabilityKeys: purpose === "compile" ? undefined : purpose.capabilityKeys,
    documentShell: options.documentShell,
    terminalCli: targetFor(options).kind === "terminal-cli",
  });
  const optionalChainFacts = compiling ? collectOptionalChainFacts(parsed.program, ir) : undefined;
  // Retain the exact graph before the exported analysis exposes mutable IR.
  const canonicalEncoding = compiling ? checkedDataEncoding(ir, true) : undefined;
  const canonicalEncodingDigest =
    canonicalEncoding === undefined ? undefined : sha256(canonicalEncoding);

  const resolveRange = svgSourceRangeResolver(
    filename,
    source,
    normalized.code,
    normalized.map,
    parsed.program,
  );

  diagnostics.push(
    ...ir.diagnostics.map((item) => {
      const exact =
        item.span && item.code === "HES-HTML-CONTEXT"
          ? resolveRange(item.span, { kind: "diagnostic", code: item.code })
          : undefined;

      return exact ? { ...item, span: exact } : mapDiagnostic(item, authoredOffset);
    }),
  );

  if (targetFor(options).kind === "terminal-cli")
    diagnostics.push(
      ...terminalModuleDiagnostics(ir).map((item) => mapDiagnostic(item, authoredOffset)),
    );

  diagnostics.push(
    ...validateComponentBindingReads(ir).map((item) => mapDiagnostic(item, authoredOffset)),
    ...validateStructuralAssignments(ir).map((item) => mapDiagnostic(item, authoredOffset)),
    ...validateComponentAsyncIteration(ir).map((item) => mapDiagnostic(item, authoredOffset)),
  );

  if (
    !options.allowUnsafeHTML &&
    hasUnsafeHTML(ir) &&
    !diagnostics.some((item) => item.code === "HES-RAW-DISABLED")
  )
    diagnostics.push({
      code: "HES-RAW-DISABLED",
      severity: "error",
      message: "unsafeHTML requires allowUnsafeHTML in the project configuration.",
    });

  // The browser closure needs every validation above, but never emits this analysis.
  if (!optionalChainFacts) return { result: { ir, diagnostics }, mapOffset: authoredOffset };

  const semanticHash = semanticHashWithOptionalChains(
    sha256(encodeCanonicalModule(ir)),
    optionalChainFacts,
  );
  const semantics = resolveModuleSemantics(ir);

  optionalChainFactsByModule.set(ir, optionalChainFacts);
  authoredSourceByModule.set(
    ir,
    Object.freeze({
      source,
      sourceDigest: sha256(source),
      normalized,
      hasDynamicImports: parsed.module.dynamicImports.length > 0,
      normalizedCode: normalized.code,
      normalizedMap: normalized.map,
      normalizedMapDigest,
      mapOffset: authoredOffset,
      canonicalEncodingDigest,
      semantics,
      semanticsEncoding: emittedSemanticsDataEncoding(semantics),
    }),
  );
  const { debug, mayHaveSvgFacts } = inspectCanonicalSource(ir);

  return retainAnalysisTarget(
    {
      normalized,
      authoredSourceDigest: sha256(source),
      mapOffset: authoredOffset,
      svgFacts:
        mayHaveSvgFacts || ir.diagnostics.length
          ? collectCanonicalSvgFacts(ir, resolveRange, ir.diagnostics)
          : { availability: "available" as const, roots: [], unknowns: [] },
      result: {
        code: "",
        map: normalized.map,
        ir,
        diagnostics,
        semanticHash,
        semantics,
        debug: authoredDebug(debug, authoredOffset),
      },
    },
    options,
  );
}

function retainAnalysisTarget(analysis: ModuleAnalysis, options: CompileOptions): ModuleAnalysis {
  inheritTarget(options, analysis);

  return analysis;
}

/**
 * @internal Whether a prepared analysis has a printable Program or retained blocking diagnostics.
 */
export type PreparedAnalysisOutcome =
  | {
      /** A generated Program is retained for one-use finalization. */
      readonly kind: "program";
    }
  | {
      /** No Program is available because preparation produced blocking diagnostics. */
      readonly kind: "diagnostics";
      /** Diagnostics retained by preparation without invoking its finish callback. */
      readonly diagnostics: readonly CompilerDiagnostic[];
    };

/** Emit one already analyzed canonical snapshot through esrap and Oxc browser lowering. */
export function emitAnalysis(
  analysis: ModuleAnalysis,
  options: CompileOptions = {},
): CompileResult {
  return emitPreparedAnalysis(prepareAnalysisEmission(analysis, options, false));
}

/** @internal Prepare exact emission inputs and generated Program without printing it.
 * @param captureNativeImports Collect requests only for the prepared native server path.
 * @param authoredSourceInput Exact checked source custody for prepared native source locations.
 */
export function prepareAnalysisEmission(
  analysis: ModuleAnalysis,
  inputOptions: CompileOptions = {},
  captureNativeImports = false,
  authoredSourceInput?: PreparedAnalysisAuthoredSourceInput,
): PreparedAnalysisEmission {
  const { result, normalized } = analysis;
  const profileDiagnostics = checkedObjectProfileDiagnostics(analysis, inputOptions);

  if (profileDiagnostics.length) {
    const options = snapshotCompileOptions(inputOptions, false);
    const diagnosticResult: CompileResult = {
      ...result,
      code: "",
      diagnostics: [...result.diagnostics, ...profileDiagnostics],
    };

    return createPreparedAnalysisEmission(
      analysis,
      options,
      () => diagnosticResult,
      undefined,
      diagnosticResult,
    );
  }

  const requestedNativeGraphBridgeSpecifier = inputOptions.nativeGraphBridgeSpecifier;

  if (
    requestedNativeGraphBridgeSpecifier !== undefined &&
    (typeof requestedNativeGraphBridgeSpecifier !== "string" ||
      !requestedNativeGraphBridgeSpecifier.trim() ||
      inputOptions.renderTarget !== "server")
  )
    throw new TypeError(
      "The private native Graph bridge requires a nonempty server-emission specifier",
    );

  const requestedNativeRequestImportCarrierSpecifier =
    inputOptions.nativeRequestImportCarrierSpecifier;

  if (
    requestedNativeRequestImportCarrierSpecifier !== undefined &&
    (typeof requestedNativeRequestImportCarrierSpecifier !== "string" ||
      !requestedNativeRequestImportCarrierSpecifier.trim() ||
      inputOptions.renderTarget !== "server")
  )
    throw new TypeError(
      "The private native request-import carrier requires a nonempty server-emission specifier",
    );

  const requestImportRoots = inputOptions.requestImportRoots ?? [];

  if (requestImportRoots.length > 0) {
    const filename = inputOptions.filename ?? result.ir.filename;
    const sourceDigest =
      authoredSourceInput?.analysis.authoredSourceDigest ?? analysis.authoredSourceDigest;

    if (
      inputOptions.renderTarget !== "server" ||
      inputOptions.browserTarget === true ||
      sourceDigest === undefined ||
      requestImportRoots.some(
        (root) =>
          root.sourceFilename !== filename || root.sourceDigest !== `sha256-${sourceDigest}`,
      )
    )
      throw new TypeError("Request import roots differ from the exact checked server source");
  }

  const requestImportDescriptorReexports = inputOptions.requestImportDescriptorReexports ?? [];

  if (requestImportDescriptorReexports.length > 0) {
    const filename = inputOptions.filename ?? result.ir.filename;
    const sourceDigest =
      authoredSourceInput?.analysis.authoredSourceDigest ?? analysis.authoredSourceDigest;

    if (
      inputOptions.renderTarget !== "server" ||
      inputOptions.browserTarget === true ||
      sourceDigest === undefined ||
      requestImportDescriptorReexports.some(
        (selection) =>
          selection.compositionFilename !== filename ||
          selection.compositionSourceDigest !== `sha256-${sourceDigest}`,
      )
    )
      throw new TypeError(
        "Page descriptor re-exports differ from the exact checked composition source",
      );
  }

  if (
    inputOptions.requestImportBootstrapRole !== undefined &&
    (inputOptions.renderTarget !== "server" || inputOptions.browserTarget === true)
  )
    throw new TypeError("A request-import bootstrap requires a checked server emission");

  // Server/resume emit a frozen data copy; admission belongs to its authenticated native source.
  const authoredSource = capturePreparedAnalysisAuthoredSource(analysis, authoredSourceInput);
  const renderedSource = authoredSource?.analysis ?? analysis;
  const renderedModule = renderedSource.result.ir;
  const pendingRendered = unprovedRenderedPropDiagnostics(
    undefined,
    renderedModule,
    renderedSource.mapOffset,
  );
  // The native projection was authenticated above. Direct emission needs its own live analysis.
  const renderedProof =
    pendingRendered.length > 0 && (authoredSource || checkedAnalysis(analysis))
      ? renderedSource.componentProps
      : undefined;
  const inputDiagnostics = [
    ...result.diagnostics.filter((item) => !isPendingRenderedPropDiagnostic(item)),
    ...(renderedProof
      ? unprovedRenderedPropDiagnostics(renderedProof, renderedModule, renderedSource.mapOffset)
      : pendingRendered),
  ];

  if (!normalized || inputDiagnostics.some((item) => item.severity === "error")) {
    const diagnosticResult = { ...result, code: "", diagnostics: inputDiagnostics };

    return createPreparedAnalysisEmission(
      analysis,
      inputOptions,
      () => diagnosticResult,
      undefined,
      diagnosticResult,
    );
  }

  const options = snapshotCompileOptions(inputOptions, false);

  const checkedOriginAtEmission = options.compatible ? checkedAnalysis(analysis) : undefined;
  const authoredModule = checkedOriginAtEmission
    ? authoredSourceByModule.get(result.ir)
    : undefined;
  const authoredCanonicalEncodingDigest = authoredModule?.canonicalEncodingDigest;
  const canonicalEncoding =
    authoredCanonicalEncodingDigest === undefined
      ? undefined
      : checkedDataEncoding(result.ir, true);
  const canonicalSourceIsUnchanged =
    authoredCanonicalEncodingDigest !== undefined &&
    canonicalEncoding !== undefined &&
    sha256(canonicalEncoding) === authoredCanonicalEncodingDigest;
  const authoredInputsAreUnchanged = (): boolean => {
    if (
      !authoredModule ||
      authoredModule.normalized !== normalized ||
      authoredModule.normalizedCode !== normalized.code ||
      authoredModule.normalizedMap !== normalized.map ||
      authoredModule.mapOffset !== analysis.mapOffset ||
      authoredModule.sourceDigest !== analysis.authoredSourceDigest ||
      authoredModule.normalizedMapDigest === undefined
    )
      return false;

    const currentMapEncoding = checkedDataEncoding(normalized.map, true);

    return (
      currentMapEncoding !== undefined &&
      sha256(currentMapEncoding) === authoredModule.normalizedMapDigest
    );
  };

  const filename = options.filename ?? "module.tsx";
  const targetProfile = targetFor(options);
  const runtimeModule =
    targetProfile.kind === "terminal-cli"
      ? targetProfile.runtimeModule
      : (options.runtimeModule ?? "hesperia/runtime");
  const attached = attachCheckedMetadata(
    result.ir,
    analysis.componentProps,
    analysis.operationCalls,
    analysis.mapOffset,
    renderedModule,
    renderedProof,
  );
  const ir = attached.module;
  const parserOptionalChainFacts = optionalChainFactsByModule.get(
    authoredSource?.analysis.result.ir ?? result.ir,
  );
  const originalNodeFor = (node: object): object | undefined => {
    const copiedFrom = attached.originalNodes.get(node) ?? (ir === result.ir ? node : undefined);

    return copiedFrom === undefined
      ? undefined
      : authoredSource
        ? authoredSource.originalNodeForEmission(copiedFrom)
        : copiedFrom;
  };
  const checkedSourceForRequestImports =
    authoredSourceInput === undefined ? undefined : checkedAnalysis(authoredSourceInput.analysis);
  const requestImportOriginalNodeFor =
    authoredSourceInput !== undefined &&
    checkedSourceForRequestImports !== undefined &&
    checkedSourceForRequestImports.fact.analysis === authoredSourceInput.analysis &&
    checkedSourceForRequestImports.fact.emissionAnalysis === analysis &&
    checkedSourceForRequestImports.fact.filename === filename &&
    checkedSourceForRequestImports.fact.sourceDigest === analysis.authoredSourceDigest &&
    sha256(authoredSourceInput.source) === checkedSourceForRequestImports.fact.sourceDigest
      ? (node: object): object | undefined => {
          const emissionNode =
            attached.originalNodes.get(node) ?? (ir === result.ir ? node : undefined);

          return emissionNode === undefined
            ? undefined
            : checkedSourceForRequestImports.fact.originalNodeForEmission(emissionNode);
        }
      : undefined;
  const optionalChainFacts = attachOptionalChainFacts(
    ir,
    originalNodeFor,
    parserOptionalChainFacts,
  );
  const canonicalPaths = canonicalNodePaths(result.ir);
  const emittedPaths = canonicalNodePaths(ir);
  const diagnostics = [
    ...inputDiagnostics,
    ...obsoleteNavigationDiagnostics(ir),
    ...(targetProfile.kind === "terminal-cli"
      ? terminalModuleDiagnostics(ir, true).map((item) =>
          mapDiagnostic(item, analysis.mapOffset ?? ((offset) => offset)),
        )
      : []),
  ];
  const clientBindings = resolveClientBindings(ir);
  const needsClientRenderAnalysis = [...clientBindings.values()].some(
    (binding) =>
      binding.kind === "namespace" ||
      (binding.kind === "operation" && binding.operation === "metadata"),
  );
  const semanticHash = semanticHashWithOptionalChains(
    sha256(encodeCanonicalModule(ir)),
    parserOptionalChainFacts,
  );
  const planAnalysis =
    options.renderTarget || options.compatible || needsClientRenderAnalysis
      ? analyzeRenderPlan(
          ir,
          semanticHash,
          clientBindings,
          options.renderIdentity,
          analysis.mapOffset,
          attached.checkedOperationCalls,
          analysis.componentProps,
        )
      : undefined;
  const renderAnalysis = options.renderTarget ? planAnalysis : undefined;
  const metadataSourceUses = planAnalysis
    ? new Map<object, RenderSourceUse>(
        [...planAnalysis.components.values()].flatMap((component) =>
          [...component.metadataSourceSites].flatMap((site) => {
            const use = component.sourceUseSites.get(site);

            return use && !("resolution" in use) ? [[site, use] as const] : [];
          }),
        ),
      )
    : undefined;
  const compatibleAnalysis: CompatibleAnalysis | undefined =
    options.compatible && planAnalysis && analysis.authoredSourceDigest !== undefined
      ? analyzeCompatiblePlan(
          ir,
          planAnalysis,
          clientBindings,
          options.compatible,
          authoredSourceInput?.analysis
            ? checkedNativeMarkupContextForEmission(
                authoredSourceInput.analysis,
                analysis,
                authoredSourceInput.source,
              )
            : undefined,
          analysis.mapOffset,
        )
      : undefined;

  diagnostics.push(
    ...(options.renderTarget
      ? (renderAnalysis?.diagnostics.map((item) =>
          mapDiagnostic(item, analysis.mapOffset ?? ((offset) => offset)),
        ) ?? [])
      : []),
  );

  if (diagnostics.some((item) => item.severity === "error")) {
    const diagnosticResult: CompileResult = {
      ...result,
      ir,
      semanticHash,
      diagnostics,
      ...(options.renderTarget || options.compatible ? { renderPlan: planAnalysis!.plan } : {}),
    };

    return createPreparedAnalysisEmission(
      analysis,
      options,
      () => diagnosticResult,
      undefined,
      diagnosticResult,
    );
  }

  const factorySlotOrigins =
    compatibleAnalysis &&
    options.browserTarget === true &&
    options.renderTarget === undefined &&
    options.assetAttemptId !== undefined
      ? new WeakMap<object, object>()
      : undefined;
  const captureStateSites = () => {
    if (!compatibleAnalysis || !planAnalysis) return undefined;

    const authoredSource = authoredModule?.source;
    const checkedOriginAtAssociation = checkedOriginAtEmission
      ? checkedAnalysis(analysis)
      : undefined;
    const checkingOriginIsUnchanged =
      checkedOriginAtEmission !== undefined &&
      checkedOriginAtAssociation?.origin === checkedOriginAtEmission.origin &&
      checkedOriginAtAssociation.fact === checkedOriginAtEmission.fact;
    const currentCanonicalEncoding =
      authoredCanonicalEncodingDigest === undefined
        ? undefined
        : checkedDataEncoding(result.ir, true);
    const sourceMatchesAnalysis =
      checkingOriginIsUnchanged &&
      canonicalSourceIsUnchanged &&
      authoredInputsAreUnchanged() &&
      authoredCanonicalEncodingDigest !== undefined &&
      currentCanonicalEncoding !== undefined &&
      sha256(currentCanonicalEncoding) === authoredCanonicalEncodingDigest &&
      authoredSource !== undefined &&
      analysis.authoredSourceDigest === sha256(authoredSource);

    return prepareCompatibleStateSites(
      planAnalysis,
      compatibleAnalysis,
      emittedPaths,
      analysis.componentProps,
      sourceMatchesAnalysis ? authoredSource : undefined,
      normalized.code,
      analysis.mapOffset,
      sourceMatchesAnalysis ? checkedOriginAtAssociation?.fact : undefined,
      sourceMatchesAnalysis ? result.ir : undefined,
      sourceMatchesAnalysis ? attached.originalNodes : undefined,
      factorySlotOrigins,
    );
  };
  const generationStateSites = captureStateSites();
  const generationCompatibleAnalysis =
    compatibleAnalysis && generationStateSites
      ? {
          ...compatibleAnalysis,
          facts: generationStateSites.facts,
          reasons: generationStateSites.reasons,
        }
      : compatibleAnalysis;
  const capturedOptions = snapshotCompileOptions(options);
  const generated = prepareGeneratedModule(
    ir,
    {
      optionalChainFacts,
      filename,
      runtimeModule,
      assetAttemptId: capturedOptions.assetAttemptId,
      nativeGraphBridgeSpecifier: capturedOptions.nativeGraphBridgeSpecifier,
      nativeRequestImportCarrierSpecifier: capturedOptions.nativeRequestImportCarrierSpecifier,
      requestImportRoots: capturedOptions.requestImportRoots,
      requestImportDescriptorReexports: capturedOptions.requestImportDescriptorReexports,
      requestImportBootstrapRole: capturedOptions.requestImportBootstrapRole,
      requestImportOriginalNodeFor,
      source: normalized.code,
      clientBindings,
      renderTarget: capturedOptions.renderTarget,
      renderAnalysis,
      metadataSourceUses,
      compatibleAnalysis: generationCompatibleAnalysis,
      browserTarget: capturedOptions.browserTarget,
      allowUnsafeEmbed: capturedOptions.allowUnsafeEmbed,
      channelDefaults: capturedOptions.channelDefaults,
      styleRuntimeModule: capturedOptions.styleRuntimeModule,
      styleEntryId: capturedOptions.styleEntryId,
      stylePreloadEntry: capturedOptions.stylePreloadEntry,
      styleIdentity: capturedOptions.styleIdentity,
    },
    captureNativeImports,
  );

  return createPreparedAnalysisEmission(
    analysis,
    capturedOptions,
    () => {
      const generatedOutput = printPreparedGeneratedModule(generated);
      const lowered = transformSync("generated.js", generatedOutput.code, {
        lang: "js",
        target: capturedOptions.target ?? "esnext",
        sourcemap: true,
      });

      diagnostics.push(...oxcDiagnostics(lowered.errors));

      const stages = [lowered.map, generatedOutput.map, normalized.map].filter(
        Boolean,
      ) as SourceMap[];
      const map = stages.length ? remapping(stages, () => null) : undefined;
      const input = authoredSourceByModule.get(result.ir);

      if (
        map &&
        capturedOptions.browserTarget &&
        stages.length === 3 &&
        input?.hasDynamicImports &&
        input.normalized === normalized &&
        input.normalizedCode === normalized.code &&
        input.normalizedMap === normalized.map &&
        !diagnostics.some((item) => item.severity === "error")
      ) {
        try {
          retainMappedLiteralEnds(
            map,
            stages,
            filename,
            input.source,
            normalized.code,
            generatedOutput.code,
            lowered.code,
          );
        } catch {
          // Unavailable syntax leaves the original map intact for strict consumers.
        }
      }

      const compatibleComponents =
        compatibleAnalysis && planAnalysis
          ? Object.freeze(
              [...planAnalysis.components]
                .flatMap(([source, rendered]) => {
                  const compatible = compatibleAnalysis.components.get(source);
                  const originalSource = attached.originalNodes.get(source) ?? source;
                  const canonicalPath = canonicalPaths.get(originalSource);
                  const emittedPath = emittedPaths.get(source);

                  return compatible && canonicalPath && emittedPath
                    ? [
                        {
                          canonicalPath,
                          emittedPath,
                          renderId: rendered.id,
                          preservation: compatible.preservation,
                          hasFirstParameter: rendered.source.parameters.length > 0,
                        },
                      ]
                    : [];
                })
                .map((component) => Object.freeze(component)),
            )
          : undefined;
      let emitted: CompileResult = {
        ...result,
        code: diagnostics.some((item) => item.severity === "error") ? "" : lowered.code,
        map,
        ir,
        semanticHash,
        styleOwners: generatedOutput.styleOwners,
        ...(options.renderTarget || options.compatible ? { renderPlan: planAnalysis!.plan } : {}),
        ...(generatedOutput.resumeExports ? { resumeExports: generatedOutput.resumeExports } : {}),
        ...(compatibleAnalysis &&
        generatedOutput.compatibleFactory &&
        analysis.authoredSourceDigest !== undefined
          ? {
              compatible: {
                facts: compatibleAnalysis.facts,
                reasons: compatibleAnalysis.reasons,
                factoryCode: generatedOutput.compatibleFactory.code,
                factoryExport: generatedOutput.compatibleFactory.name,
                capabilitiesExport: generatedOutput.compatibleFactory.capabilities,
                authoredSourceDigest: analysis.authoredSourceDigest,
                preAttachmentSemanticHash: result.semanticHash,
                emittedSemanticHash: semanticHash,
                checkedMetadata: snapshotCheckedMetadata(
                  analysis.componentProps,
                  analysis.operationCalls,
                ),
                imports: compatibleImportOrigins(compatibleAnalysis),
                componentImports: [...compatibleAnalysis.components.values()].map((component) => ({
                  component: component.preservation,
                  origins: component.importOrigins,
                })),
                componentCalls: [...compatibleAnalysis.components.values()].map((component) => ({
                  component: component.preservation,
                  calls: component.componentCalls,
                  complete: component.componentCallsComplete,
                })),
                components: compatibleComponents ?? [],
              },
            }
          : {}),
        diagnostics,
      };

      const finalStateSites = captureStateSites();

      if (generationStateSites && finalStateSites && emitted.compatible) {
        const verifyFactorySites =
          factorySlotOrigins !== undefined &&
          generationStateSites.complete &&
          finalStateSites.complete;
        const sitesChanged =
          verifyFactorySites &&
          (!readPreparedGeneratedModuleUseShape(generated, generationStateSites.facts) ||
            !sameFactoryStateSites(generationStateSites, finalStateSites, factorySlotOrigins));
        const evaluationSafe =
          !sitesChanged &&
          generationStateSites.facts.evaluationSafe &&
          finalStateSites.facts.evaluationSafe;
        // The factory was generated with this capture. A later verification can revoke it.
        const retainGeneratedFacts = verifyFactorySites && evaluationSafe;
        const stateSites = Object.freeze({
          ...(retainGeneratedFacts ? generationStateSites : finalStateSites),
          facts: retainGeneratedFacts
            ? generationStateSites.facts
            : Object.freeze({
                ...finalStateSites.facts,
                evaluationSafe,
              }),
          reasons: Object.freeze([
            ...new Set([
              ...generationStateSites.reasons,
              ...finalStateSites.reasons,
              ...(sitesChanged ? ["Compatible state sites changed after factory generation"] : []),
            ]),
          ]),
          complete: !sitesChanged && generationStateSites.complete && finalStateSites.complete,
          stateValuesComplete:
            !sitesChanged &&
            generationStateSites.stateValuesComplete &&
            finalStateSites.stateValuesComplete,
        });
        const compatibleResult = Object.freeze({
          ...emitted.compatible,
          facts: stateSites.facts,
          reasons: stateSites.reasons,
        });

        emitted = { ...emitted, compatible: compatibleResult };
        retainCompatibleStateSites(emitted, compatibleResult, stateSites);
      }

      return emitted;
    },
    generated,
    undefined,
    capturePreparedAnalysisAuthoredSource(analysis, authoredSourceInput),
  );
}

/** @internal Read requests collected from this prepared Program. */
export function preparedAnalysisImportEdges(
  prepared: PreparedAnalysisEmission,
): readonly GeneratedNativeImportEdge[] {
  const state = preparedAnalysisEmissions.get(prepared);

  if (!state || !state.generated)
    throw new TypeError("Prepared analysis has no generated Program edge snapshot");

  return generatedNativeImportEdges(state.generated);
}

/**
 * @internal Map a prepared span only when exact source-map segments prove both boundaries.
 * @param prepared Opaque prepared emission handle that owns the generated Program and source map.
 * @param span Canonical normalized-source span captured from that Program.
 * @returns The authored span when exact segments map both boundaries to the captured source.
 */
export function preparedAnalysisAuthoredSpan(
  prepared: PreparedAnalysisEmission,
  span: SourceSpan,
): SourceSpan | undefined {
  const state = preparedAnalysisEmissions.get(prepared);
  const capture = state?.authoredSourceCapture;
  const normalized = state?.analysis.normalized;

  if (
    !state ||
    state.consumed ||
    !state.generated ||
    !capture ||
    !normalized ||
    normalized.code !== capture.normalizedCode ||
    normalized.map !== capture.normalizedMap ||
    analysisFingerprint(state.analysis) !== capture.fingerprint ||
    sha256(capture.source) !== capture.sourceDigest
  )
    return undefined;

  const checked = checkedAnalysis(capture.analysis);

  if (
    !checked ||
    checked.fact.emissionAnalysis !== state.analysis ||
    checked.fact.sourceDigest !== capture.sourceDigest ||
    checked.fact.normalizedMap !== normalized.map ||
    checked.fact.normalizedCode !== normalized.code ||
    state.options.filename !== checked.fact.filename
  )
    return undefined;

  if (
    !Number.isInteger(span.start) ||
    !Number.isInteger(span.end) ||
    span.start < 0 ||
    span.end < span.start ||
    span.end > normalized.code.length
  )
    return undefined;

  const authoredModule = authoredSourceByModule.get(capture.analysis.result.ir);
  const canonicalEncoding = checkedDataEncoding(capture.analysis.result.ir, true);

  if (
    !authoredModule ||
    authoredModule.source !== capture.source ||
    authoredModule.sourceDigest !== capture.sourceDigest ||
    authoredModule.normalized !== capture.analysis.normalized ||
    authoredModule.normalizedCode !== normalized.code ||
    authoredModule.normalizedMap !== normalized.map ||
    authoredModule.mapOffset !== checked.fact.mapOffset ||
    canonicalEncoding === undefined ||
    sha256(canonicalEncoding) !== authoredModule.canonicalEncodingDigest ||
    sha256(checked.fact.normalizedMapEncoding) !== authoredModule.normalizedMapDigest
  )
    return undefined;

  try {
    const trace = new TraceMap(normalized.map as SourceMapInput);
    const sourceName = trace.sources[0];
    const sourcesContent = trace.sourcesContent;

    if (
      trace.sources.length !== 1 ||
      sourceName !== state.options.filename ||
      (sourcesContent !== null &&
        sourcesContent !== undefined &&
        (sourcesContent.length !== 1 || sourcesContent[0] !== capture.source))
    )
      return undefined;

    const generatedLines = lineStarts(normalized.code);
    const authoredLines = [0];

    for (let index = 0; index < capture.source.length; index++) {
      if (capture.source[index] === "\r") {
        if (capture.source[index + 1] === "\n") index++;
        authoredLines.push(index + 1);
      } else if (capture.source[index] === "\n") {
        authoredLines.push(index + 1);
      }
    }

    const mapBoundary = (offset: number): number | undefined => {
      if (!Number.isInteger(offset) || offset < 0 || offset > normalized.code.length)
        return undefined;

      let low = 0;
      let high = generatedLines.length;

      while (low + 1 < high) {
        const middle = (low + high) >>> 1;

        if (generatedLines[middle]! <= offset) low = middle;
        else high = middle;
      }

      const generatedColumn = offset - generatedLines[low]!;
      const segment = traceSegment(trace, low, generatedColumn);

      if (
        !segment ||
        segment[0] !== generatedColumn ||
        segment.length < 4 ||
        !Number.isInteger(segment[1]) ||
        !Number.isInteger(segment[2]) ||
        !Number.isInteger(segment[3]) ||
        trace.sources[segment[1]!] !== sourceName ||
        segment[2]! < 0 ||
        segment[3]! < 0
      )
        return undefined;

      const authoredLine = segment[2]!;
      const authoredColumn = segment[3]!;
      const authoredLineStart = authoredLines[authoredLine];
      const nextAuthoredLineStart = authoredLines[authoredLine + 1];

      if (authoredLineStart === undefined) return undefined;

      let authoredLineEnd = nextAuthoredLineStart ?? capture.source.length;

      if (authoredLineEnd > authoredLineStart && capture.source[authoredLineEnd - 1] === "\n")
        authoredLineEnd--;

      if (authoredLineEnd > authoredLineStart && capture.source[authoredLineEnd - 1] === "\r")
        authoredLineEnd--;

      if (authoredColumn > authoredLineEnd - authoredLineStart) return undefined;

      return authoredLineStart + authoredColumn;
    };

    const start = mapBoundary(span.start);
    const end = mapBoundary(span.end);

    if (start === undefined || end === undefined || end < start) return undefined;

    return Object.freeze({ start, end });
  } catch {
    return undefined;
  }
}

/**
 * @internal Inspect a prepared result without invoking its one-use finish callback.
 * @param prepared The opaque result returned by `prepareAnalysisEmission()`.
 * @returns Whether preparation retained a Program or blocking diagnostics.
 * @throws TypeError if the prepared result is unknown or contains neither outcome.
 */
export function preparedAnalysisOutcome(
  prepared: PreparedAnalysisEmission,
): PreparedAnalysisOutcome {
  const state = preparedAnalysisEmissions.get(prepared);

  if (!state) throw new TypeError("Unknown prepared analysis emission");

  if (state.generated) return Object.freeze({ kind: "program" as const });

  if (state.diagnosticResult)
    return Object.freeze({
      kind: "diagnostics" as const,
      diagnostics: state.diagnosticResult.diagnostics,
    });

  throw new TypeError("Prepared analysis has no generated Program or diagnostic result");
}

/** @internal Read the retained immutable options snapshot for project capture assembly. */
export function preparedAnalysisOptions(prepared: PreparedAnalysisEmission): CompileOptions {
  const state = preparedAnalysisEmissions.get(prepared);

  if (!state) throw new TypeError("Unknown prepared analysis emission");
  return state.options;
}

/** @internal Read exact compiler-owned request-import AST facts from a prepared module. */
export function preparedAnalysisRequestImportSites(
  prepared: PreparedAnalysisEmission,
): readonly GeneratedRequestImportSite[] {
  const state = preparedAnalysisEmissions.get(prepared);

  if (!state || state.consumed || !state.generated)
    throw new TypeError("Prepared analysis has no unconsumed generated request-import sites");

  return readPreparedGeneratedModuleRequestImportSites(state.generated);
}

/** @internal Read generated Page descriptor re-exports from an unconsumed prepared module. */
export function preparedAnalysisRequestImportDescriptorReexports(
  prepared: PreparedAnalysisEmission,
): readonly GeneratedRequestImportDescriptorReexport[] {
  const state = preparedAnalysisEmissions.get(prepared);

  if (!state || state.consumed || !state.generated)
    throw new TypeError("Prepared analysis has no unconsumed generated descriptor re-exports");

  return readPreparedGeneratedModuleRequestImportDescriptorReexports(state.generated);
}

/** @internal Read the candidate bootstrap relation from this exact prepared Program. */
export function preparedAnalysisRequestImportBootstrap(
  prepared: PreparedAnalysisEmission,
): GeneratedRequestImportBootstrap | undefined {
  const state = preparedAnalysisEmissions.get(prepared);

  if (!state || state.consumed || !state.generated)
    throw new TypeError("Prepared analysis has no unconsumed bootstrap Program");

  return readPreparedGeneratedModuleRequestImportBootstrap(state.generated);
}

/** @internal Read compiler-generated export names before the prepared Program is printed. */
export function preparedAnalysisResumeExports(
  prepared: PreparedAnalysisEmission,
): CompileResult["resumeExports"] {
  const state = preparedAnalysisEmissions.get(prepared);

  if (!state || state.consumed || !state.generated)
    throw new TypeError("Prepared analysis has no unconsumed generated module exports");

  return readPreparedGeneratedModuleResumeExports(state.generated);
}

/** @internal Use the same effective option normalization as the actual prepared browser Program. */
export function prospectiveBrowserOptionKey(options: CompileOptions): string | undefined {
  return checkedDataEncoding(snapshotCompileOptions(options), false);
}

/** @internal This read does not print or consume either preparation handle. */
export function preparedBrowserStyleOwners(prepared: PreparedAnalysisEmission) {
  const state = preparedAnalysisEmissions.get(prepared);

  return state &&
    !state.consumed &&
    state.generated &&
    state.options.browserTarget === true &&
    state.options.renderTarget === undefined
    ? readUnprintedStyleOwners(state.generated)
    : undefined;
}

/** @internal Consume a prepared Program before printing or lowering it. */
export function emitPreparedAnalysis(prepared: PreparedAnalysisEmission): CompileResult {
  const state = preparedAnalysisEmissions.get(prepared);

  if (!state || state.consumed)
    throw new TypeError("Prepared analysis emission is invalid or consumed");

  state.consumed = true;
  const result = state.finish();
  const authoredModule = authoredSourceByModule.get(state.analysis.result.ir);
  const normalizedSource = state.analysis.normalized?.code;

  if (
    authoredModule &&
    authoredSemanticsIntact(authoredModule, state.analysis.result) &&
    authoredSemanticsIntact(authoredModule, result) &&
    normalizedSource !== undefined &&
    result.code.length > 0 &&
    result.diagnostics.every((diagnostic) => diagnostic.severity !== "error")
  ) {
    const mapEncoding = emittedMapDataEncoding(result.map);
    const optionsEncoding = checkedDataEncoding(state.options, true);
    const optionsComparisonEncoding = checkedDataEncoding(
      withoutAssetAttemptId(state.options),
      false,
    );
    const compileResultEncoding = emittedResultDataEncoding(result);
    const compileResultComparisonEncoding = compileResultEmissionComparisonEncoding(result);
    const fingerprint = analysisFingerprint(state.analysis);
    const requestImportSites = state.generated
      ? readPreparedGeneratedModuleRequestImportSites(state.generated)
      : undefined;
    const requestImportDescriptorReexports = state.generated
      ? readPreparedGeneratedModuleRequestImportDescriptorReexports(state.generated)
      : undefined;

    if (
      fingerprint !== undefined &&
      optionsEncoding !== undefined &&
      optionsComparisonEncoding !== undefined &&
      compileResultEncoding !== undefined &&
      compileResultComparisonEncoding !== undefined &&
      (result.map === undefined || mapEncoding !== undefined)
    ) {
      const managedBrowserFactory =
        state.options.browserTarget === true &&
        state.options.renderTarget === undefined &&
        state.options.assetAttemptId !== undefined;
      const expectedFactoryFacts = managedBrowserFactory ? result.compatible?.facts : undefined;
      const useShape =
        state.generated && (!managedBrowserFactory || expectedFactoryFacts?.evaluationSafe === true)
          ? readPreparedGeneratedModuleUseShape(state.generated, expectedFactoryFacts)
          : undefined;
      const value: EmittedAnalysisReferenceSource = Object.freeze({
        actualAnalysis: state.analysis,
        actualCompileResult: result,
        filename: state.options.filename ?? "module.tsx",
        options: state.options,
        optionsEncoding,
        optionsComparisonEncoding,
        authoredSource: authoredModule.source,
        normalizedSource,
        emittedCode: result.code,
        emittedMap: result.map,
        ...(mapEncoding === undefined ? {} : { emittedMapEncoding: mapEncoding }),
        compileResultEncoding,
        compileResultComparisonEncoding,
        ...(state.generated ? { useShape } : {}),
        ...(requestImportSites?.length ? { requestImportSites } : {}),
        ...(requestImportDescriptorReexports?.length ? { requestImportDescriptorReexports } : {}),
      });

      emittedAnalysisReferenceSources.set(
        result,
        Object.freeze({
          value,
          authoredSourceDigest: authoredModule.sourceDigest,
          analysisFingerprint: fingerprint,
          ...(mapEncoding === undefined ? {} : { mapEncodingDigest: sha256(mapEncoding) }),
          optionsEncoding,
          optionsComparisonEncoding,
          compileResultEncoding,
          compileResultComparisonEncoding,
          ...(result.compatible === undefined
            ? {}
            : { compatibleFactoryCode: result.compatible.factoryCode }),
        }),
      );
    }
  }

  return result;
}

/** @internal Read the original generated source, map, factory, and native-use object relation. */
export function readEmittedAnalysisReferenceSource(
  actualAnalysis: ModuleAnalysis,
  actualCompileResult: CompileResult,
): EmittedAnalysisReferenceSource | undefined {
  const binding = actualCompileResult && emittedAnalysisReferenceSources.get(actualCompileResult);

  if (
    !binding ||
    binding.value.actualAnalysis !== actualAnalysis ||
    binding.value.actualCompileResult !== actualCompileResult ||
    binding.value.emittedCode !== actualCompileResult.code ||
    binding.value.emittedMap !== actualCompileResult.map ||
    binding.compatibleFactoryCode !== actualCompileResult.compatible?.factoryCode ||
    actualAnalysis.normalized?.code !== binding.value.normalizedSource ||
    checkedDataEncoding(binding.value.options, true) !== binding.optionsEncoding ||
    checkedDataEncoding(withoutAssetAttemptId(binding.value.options), false) !==
      binding.optionsComparisonEncoding ||
    emittedResultDataEncoding(actualCompileResult) !== binding.compileResultEncoding ||
    compileResultEmissionComparisonEncoding(actualCompileResult) !==
      binding.compileResultComparisonEncoding ||
    emittedMapDataEncoding(actualCompileResult.map) !== binding.value.emittedMapEncoding ||
    analysisFingerprint(actualAnalysis) !== binding.analysisFingerprint
  )
    return undefined;

  const authoredModule = authoredSourceByModule.get(actualAnalysis.result.ir);

  if (
    !authoredModule ||
    !authoredSemanticsIntact(authoredModule, actualAnalysis.result) ||
    authoredModule.source !== binding.value.authoredSource ||
    authoredModule.sourceDigest !== binding.authoredSourceDigest ||
    sha256(authoredModule.source) !== binding.authoredSourceDigest
  )
    return undefined;

  if (binding.mapEncodingDigest !== undefined) {
    const currentMapEncoding = emittedMapDataEncoding(actualCompileResult.map);

    if (!currentMapEncoding || sha256(currentMapEncoding) !== binding.mapEncodingDigest)
      return undefined;
  }

  return binding.value;
}

function withoutAssetAttemptId(
  options: CompileOptions,
): Readonly<Record<string, unknown>> | undefined {
  const fields: Record<string, unknown> = Object.create(null);

  for (const key of Reflect.ownKeys(options)) {
    if (typeof key !== "string") return undefined;
    if (key === "assetAttemptId") continue;
    const descriptor = Object.getOwnPropertyDescriptor(options, key);

    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return undefined;
    fields[key] = descriptor.value;
  }

  return fields;
}

function compileResultEmissionComparisonEncoding(result: CompileResult): string | undefined {
  if (!emittedResultMetadataValid(result)) return undefined;
  const fields: Record<string, unknown> = Object.create(null);

  for (const key of Reflect.ownKeys(result)) {
    if (typeof key !== "string") return undefined;
    if (key === "code" || key === "map") continue;
    const descriptor = Object.getOwnPropertyDescriptor(result, key);

    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return undefined;

    if (key !== "compatible" || typeof descriptor.value !== "object" || descriptor.value === null) {
      fields[key] = descriptor.value;
      continue;
    }

    const compatible: Record<string, unknown> = Object.create(null);

    for (const compatibleKey of Reflect.ownKeys(descriptor.value)) {
      if (typeof compatibleKey !== "string") return undefined;
      if (compatibleKey === "factoryCode") continue;
      const compatibleDescriptor = Object.getOwnPropertyDescriptor(descriptor.value, compatibleKey);

      if (
        !compatibleDescriptor ||
        !compatibleDescriptor.enumerable ||
        !("value" in compatibleDescriptor)
      )
        return undefined;

      compatible[compatibleKey] = compatibleDescriptor.value;
    }

    fields[key] = compatible;
  }

  try {
    return checkedOutputDataEncoding(fields, false);
  } catch {
    return undefined;
  }
}

const emittedMapEntries = Map.prototype.entries;
const emittedSetValues = Set.prototype.values;

function emittedDataProperties(
  value: unknown,
): readonly (readonly [string, PropertyDescriptor])[] | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const fields: (readonly [string, PropertyDescriptor])[] = [];

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor)) return undefined;
    fields.push([key, descriptor]);
  }

  return fields;
}

function emittedMapArray(value: unknown, kind: "string" | "nullable-string" | "index"): boolean {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return false;
  const length = Object.getOwnPropertyDescriptor(value, "length")?.value;

  if (!Number.isSafeInteger(length) || length < 0 || Reflect.ownKeys(value).length !== length + 1)
    return false;

  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor || !("value" in descriptor)) return false;
    const item: unknown = descriptor.value;

    if (kind === "index") {
      if (typeof item !== "number" || !Number.isSafeInteger(item) || item < 0) return false;
    } else if (typeof item !== "string" && !(kind === "nullable-string" && item === null))
      return false;
  }

  return true;
}

function emittedMapValid(value: unknown): boolean {
  if (value === undefined) return true;
  const fields = emittedDataProperties(value);

  if (!fields) return false;
  const names = new Set(fields.map(([key]) => key));

  if (!["version", "mappings", "names", "sources"].every((key) => names.has(key))) return false;

  for (const [key, descriptor] of fields) {
    const item: unknown = descriptor.value;
    const valid =
      key === "version"
        ? item === 3
        : key === "mappings"
          ? typeof item === "string"
          : key === "names"
            ? emittedMapArray(item, "string")
            : key === "sources"
              ? emittedMapArray(item, "nullable-string")
              : key === "sourcesContent"
                ? item === undefined || emittedMapArray(item, "nullable-string")
                : key === "ignoreList"
                  ? item === undefined || emittedMapArray(item, "index")
                  : key === "file"
                    ? item === undefined || item === null || typeof item === "string"
                    : key === "sourceRoot"
                      ? item === undefined || typeof item === "string"
                      : false;

    if (!valid) return false;
  }

  return true;
}

function emittedSemanticCollectionValid(value: unknown, map: boolean): boolean {
  if (
    typeof value !== "object" ||
    value === null ||
    Object.getPrototypeOf(value) !== (map ? Map.prototype : Set.prototype) ||
    Reflect.ownKeys(value).length !== 0
  )
    return false;

  if (map) {
    for (const [key, item] of emittedMapEntries.call(value as Map<unknown, unknown>))
      if (typeof key !== "string" || typeof item !== "string") return false;
  } else {
    for (const item of emittedSetValues.call(value as Set<unknown>))
      if (typeof item !== "string") return false;
  }

  return true;
}

function emittedSemanticsValid(value: unknown): boolean {
  const fields = emittedDataProperties(value);

  if (!fields || fields.length !== 5) return false;
  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) return false;
  const expected = new Set(["filename", "imports", "declarations", "exports", "components"]);

  for (const [key, descriptor] of fields) {
    if (!expected.has(key)) return false;

    if (key === "filename") {
      if (typeof descriptor.value !== "string") return false;
    } else if (!emittedSemanticCollectionValid(descriptor.value, key === "imports")) return false;
  }

  return true;
}

function emittedResultMetadataValid(result: CompileResult): boolean {
  try {
    const fields = emittedDataProperties(result);

    if (!fields) return false;
    const prototype = Object.getPrototypeOf(result);

    if (prototype !== Object.prototype && prototype !== null) return false;

    if (!fields.some(([key]) => key === "map") || !fields.some(([key]) => key === "semantics"))
      return false;

    for (const [key, descriptor] of fields) {
      if (key === "map") {
        if (!emittedMapValid(descriptor.value)) return false;
      } else if (key === "semantics") {
        if (!emittedSemanticsValid(descriptor.value)) return false;
      } else if (checkedDataEncoding(descriptor.value, true) === undefined) return false;
    }

    return true;
  } catch {
    return false;
  }
}

function emittedMapDataEncoding(value: unknown): string | undefined {
  try {
    return emittedMapValid(value) ? checkedOutputDataEncoding(value, true) : undefined;
  } catch {
    return undefined;
  }
}

function emittedResultDataEncoding(result: CompileResult): string | undefined {
  try {
    return emittedResultMetadataValid(result) ? checkedOutputDataEncoding(result, true) : undefined;
  } catch {
    return undefined;
  }
}

function emittedSemanticsDataEncoding(value: unknown): string | undefined {
  try {
    return emittedSemanticsValid(value) ? checkedOutputDataEncoding(value, true) : undefined;
  } catch {
    return undefined;
  }
}

function authoredSemanticsIntact(capture: AuthoredModuleCapture, result: CompileResult): boolean {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(result, "semantics");

    return (
      descriptor !== undefined &&
      "value" in descriptor &&
      descriptor.value === capture.semantics &&
      capture.semanticsEncoding !== undefined &&
      emittedSemanticsDataEncoding(descriptor.value) === capture.semanticsEncoding
    );
  } catch {
    return false;
  }
}

function createPreparedAnalysisEmission(
  analysis: ModuleAnalysis,
  options: CompileOptions,
  finish: () => CompileResult,
  generated?: PreparedGeneratedModule,
  diagnosticResult?: CompileResult,
  authoredSourceCapture?: PreparedAnalysisAuthoredSource,
): PreparedAnalysisEmission {
  const handle = Object.freeze({}) as PreparedAnalysisEmission;

  preparedAnalysisEmissions.set(handle, {
    analysis,
    options,
    authoredSourceCapture,
    generated,
    diagnosticResult,
    finish,
    consumed: false,
  });

  return handle;
}

function capturePreparedAnalysisAuthoredSource(
  analysis: ModuleAnalysis,
  input: PreparedAnalysisAuthoredSourceInput | undefined,
): PreparedAnalysisAuthoredSource | undefined {
  if (!input) return undefined;

  const checked = checkedAnalysis(input.analysis);
  const authoredModule = authoredSourceByModule.get(input.analysis.result.ir);
  const normalized = analysis.normalized;
  const fingerprint = analysisFingerprint(analysis);

  if (!checked || !authoredModule || !normalized || normalized.map === undefined) return undefined;

  const canonicalEncoding = checkedDataEncoding(input.analysis.result.ir, true);

  if (
    checked.fact.analysis !== input.analysis ||
    checked.fact.emissionAnalysis !== analysis ||
    checked.fact.normalizedMap !== normalized.map ||
    checked.fact.normalizedCode !== normalized.code ||
    checked.fact.sourceDigest !== analysis.authoredSourceDigest ||
    sha256(input.source) !== checked.fact.sourceDigest ||
    authoredModule.source !== input.source ||
    authoredModule.sourceDigest !== checked.fact.sourceDigest ||
    authoredModule.normalized !== input.analysis.normalized ||
    authoredModule.normalizedCode !== normalized.code ||
    authoredModule.normalizedMap !== normalized.map ||
    authoredModule.mapOffset !== checked.fact.mapOffset ||
    canonicalEncoding === undefined ||
    sha256(canonicalEncoding) !== authoredModule.canonicalEncodingDigest ||
    sha256(checked.fact.normalizedMapEncoding) !== authoredModule.normalizedMapDigest ||
    fingerprint !== checked.fact.emissionFingerprint
  )
    return undefined;

  const snapshot = Object.freeze({
    analysis: input.analysis,
    source: input.source,
    sourceDigest: checked.fact.sourceDigest,
    fingerprint,
    originalNodeForEmission: checked.fact.originalNodeForEmission,
    normalizedCode: normalized.code,
    normalizedMap: normalized.map,
  });

  return snapshot;
}

/** @internal Copy and freeze compiler options captured by deferred project emission. */
function snapshotCompileOptions(
  options: CompileOptions,
  snapshotChannelDefaults = true,
): CompileOptions {
  const compatible = options.compatible
    ? Object.freeze({
        identity: options.compatible.identity,
        revision: options.compatible.revision,
        ...(options.compatible.requiredCss === undefined
          ? {}
          : { requiredCss: Object.freeze([...options.compatible.requiredCss]) }),
        ...(options.compatible.dependencies === undefined
          ? {}
          : { dependencies: Object.freeze({ ...options.compatible.dependencies }) }),
      })
    : undefined;
  const channelDefaults =
    !snapshotChannelDefaults || options.channelDefaults === undefined
      ? undefined
      : snapshotChannelProjectDefaults(options.channelDefaults);
  const requestImportRoots = options.requestImportRoots
    ? Object.freeze(options.requestImportRoots.map((root) => Object.freeze({ ...root })))
    : undefined;
  const requestImportDescriptorReexports = options.requestImportDescriptorReexports
    ? Object.freeze(
        options.requestImportDescriptorReexports.map((selection) =>
          Object.freeze({ ...selection }),
        ),
      )
    : undefined;

  const snapshot = Object.freeze({
    filename: options.filename,
    runtimeModule: options.runtimeModule,
    nativeGraphBridgeSpecifier: options.nativeGraphBridgeSpecifier,
    nativeRequestImportCarrierSpecifier: options.nativeRequestImportCarrierSpecifier,
    requestImportBootstrapRole: options.requestImportBootstrapRole,
    target: options.target ?? "esnext",
    allowUnsafeHTML: options.allowUnsafeHTML,
    allowUnsafeEmbed: options.allowUnsafeEmbed,
    ...(options.channelDefaults === undefined
      ? {}
      : { channelDefaults: channelDefaults ?? options.channelDefaults }),
    documentShell: options.documentShell,
    browserTarget: options.browserTarget,
    assetAttemptId: options.assetAttemptId,
    renderTarget: options.renderTarget,
    renderIdentity: options.renderIdentity,
    ...(requestImportRoots === undefined ? {} : { requestImportRoots }),
    ...(requestImportDescriptorReexports === undefined ? {} : { requestImportDescriptorReexports }),
    ...(compatible === undefined ? {} : { compatible }),
    styleRuntimeModule: options.styleRuntimeModule,
    styleEntryId: options.styleEntryId,
    stylePreloadEntry: options.stylePreloadEntry,
    styleIdentity: options.styleIdentity,
  });

  inheritTarget(options, snapshot);

  return snapshot;
}

function snapshotCheckedMetadata(
  props: ComponentPropsAnalysis | undefined,
  operations: OperationCallAnalysis | undefined,
): {
  readonly props: Readonly<Record<string, ComponentPropsMetadata>>;
  readonly operations: Readonly<Record<string, OperationCallMetadata>>;
} {
  const checkedProps = Object.create(null) as Record<string, ComponentPropsMetadata>;

  for (const [key, metadata] of Object.entries(props?.byParameterStart ?? {})) {
    const schemas = Object.create(null) as Record<string, (typeof metadata.props)[string]>;

    for (const [name, schema] of Object.entries(metadata.props))
      schemas[name] = Object.freeze({ ...schema });

    checkedProps[key] = Object.freeze({
      parameterStart: metadata.parameterStart,
      parameterEnd: metadata.parameterEnd,
      props: Object.freeze(schemas),
    });
  }

  const checkedOperations = Object.create(null) as Record<string, OperationCallMetadata>;

  for (const [key, metadata] of Object.entries(operations?.bySpan ?? {}))
    checkedOperations[key] = Object.freeze({
      span: Object.freeze({ start: metadata.span.start, end: metadata.span.end }),
      ...(metadata.kind === undefined ? {} : { kind: metadata.kind }),
      ...(metadata.argument === undefined ? {} : { argument: metadata.argument }),
    });

  return Object.freeze({
    props: Object.freeze(checkedProps),
    operations: Object.freeze(checkedOperations),
  });
}

const CLIENT_OPERATIONS = new Set([
  "state",
  "derived",
  "metadata",
  "effect",
  "cleanup",
  "bind",
  "unsafeBind",
  "task",
  "form",
  "unsafeHTML",
]);

function resolveClientBindings(module: CanonicalModule): ReadonlyMap<string, ClientBinding> {
  const bindings = new Map<string, ClientBinding>();

  for (const statement of module.body) {
    if (statement.kind !== "import") continue;

    const hesperiaClient = statement.source === "hesperia/client";
    const hesperiaRoot = statement.source === "hesperia";
    const hesperiaNavigation = statement.source === "hesperia/navigation";

    if (!hesperiaClient && !hesperiaRoot) {
      for (const specifier of statement.specifiers) {
        if (!specifier.bindingId) continue;

        if (hesperiaNavigation && specifier.kind === "namespace") {
          bindings.set(specifier.bindingId, {
            bindingId: specifier.bindingId,
            local: specifier.local,
            kind: "navigation-namespace",
          });

          continue;
        }

        if (
          hesperiaNavigation &&
          specifier.kind === "named" &&
          specifier.imported === "beforeLeave"
        ) {
          bindings.set(specifier.bindingId, {
            bindingId: specifier.bindingId,
            local: specifier.local,
            kind: "navigation-marker",
          });

          continue;
        }

        bindings.set(specifier.bindingId, {
          bindingId: specifier.bindingId,
          local: specifier.local,
          kind: "import",
          mode: specifier.kind === "namespace" ? "namespace" : "direct",
        });
      }

      continue;
    }

    for (const specifier of statement.specifiers) {
      if (!specifier.bindingId) continue;

      if (specifier.kind === "namespace" || specifier.kind === "default") {
        if (hesperiaClient)
          bindings.set(specifier.bindingId, {
            bindingId: specifier.bindingId,
            local: specifier.local,
            kind: "namespace",
          });

        continue;
      }

      if (specifier.imported === "client") {
        bindings.set(specifier.bindingId, {
          bindingId: specifier.bindingId,
          local: specifier.local,
          kind: "namespace",
        });
      } else if (hesperiaClient && CLIENT_OPERATIONS.has(specifier.imported)) {
        bindings.set(specifier.bindingId, {
          bindingId: specifier.bindingId,
          local: specifier.local,
          kind: "operation",
          operation: specifier.imported,
        });
      }
    }
  }

  addNavigationAliases(module, bindings);

  return bindings;
}

function addNavigationAliases(module: CanonicalModule, bindings: Map<string, ClientBinding>): void {
  const declarations: {
    readonly bindingId: string;
    readonly local: string;
    readonly initializer: unknown;
  }[] = [];

  collectNavigationAliasDeclarations(module, declarations, new Set());

  let changed = true;

  while (changed) {
    changed = false;

    for (const declaration of declarations) {
      if (bindings.has(declaration.bindingId)) continue;

      const kind = navigationAliasKind(declaration.initializer, bindings);

      if (!kind) continue;

      bindings.set(declaration.bindingId, {
        bindingId: declaration.bindingId,
        local: declaration.local,
        kind,
      });

      changed = true;
    }
  }
}

function collectNavigationAliasDeclarations(
  value: unknown,
  declarations: {
    readonly bindingId: string;
    readonly local: string;
    readonly initializer: unknown;
  }[],
  visited: Set<object>,
): void {
  if (Array.isArray(value)) {
    for (const item of value) collectNavigationAliasDeclarations(item, declarations, visited);

    return;
  }

  if (typeof value !== "object" || value === null || visited.has(value)) return;

  visited.add(value);

  const record = value as Record<string, unknown>;

  if (record.kind === "variable" && record.declarationKind === "const") {
    const items = record.declarations;

    if (Array.isArray(items)) {
      for (const item of items) {
        if (typeof item !== "object" || item === null) continue;

        const declaration = item as Record<string, unknown>;
        const pattern = declaration.pattern;

        if (typeof pattern !== "object" || pattern === null) continue;

        const identifier = pattern as Record<string, unknown>;

        if (
          identifier.kind === "identifier" &&
          typeof identifier.bindingId === "string" &&
          typeof identifier.name === "string"
        )
          declarations.push({
            bindingId: identifier.bindingId,
            local: identifier.name,
            initializer: declaration.initializer,
          });
      }
    }
  }

  for (const item of Object.values(record))
    collectNavigationAliasDeclarations(item, declarations, visited);
}

function navigationAliasKind(
  value: unknown,
  bindings: ReadonlyMap<string, ClientBinding>,
): "navigation-marker" | "navigation-namespace" | undefined {
  if (typeof value !== "object" || value === null) return undefined;

  const expression = value as Record<string, unknown>;

  if (expression.kind === "identifier" && typeof expression.referenceId === "string") {
    const binding = bindings.get(expression.referenceId);

    return binding?.kind === "navigation-marker" || binding?.kind === "navigation-namespace"
      ? binding.kind
      : undefined;
  }

  if (expression.kind !== "member" || expression.computed === true) return undefined;

  const property = expression.property;
  const object = expression.object;

  if (
    typeof property !== "object" ||
    property === null ||
    (property as Record<string, unknown>).kind !== "identifier" ||
    (property as Record<string, unknown>).name !== "beforeLeave" ||
    typeof object !== "object" ||
    object === null
  )
    return undefined;

  const namespace = object as Record<string, unknown>;

  if (namespace.kind !== "identifier" || typeof namespace.referenceId !== "string")
    return undefined;

  return bindings.get(namespace.referenceId)?.kind === "navigation-namespace"
    ? "navigation-marker"
    : undefined;
}

function obsoleteNavigationDiagnostics(module: CanonicalModule): CompilerDiagnostic[] {
  const diagnostics: CompilerDiagnostic[] = [];
  const clientBindings = new Set<string>();

  for (const statement of module.body) {
    if (statement.kind !== "import") continue;

    if (statement.source === "hesperia/client") {
      for (const specifier of statement.specifiers)
        if ((specifier.kind === "default" || specifier.kind === "namespace") && specifier.bindingId)
          clientBindings.add(specifier.bindingId);
    } else if (statement.source === "hesperia") {
      for (const specifier of statement.specifiers)
        if (specifier.kind === "named" && specifier.imported === "client" && specifier.bindingId)
          clientBindings.add(specifier.bindingId);
    } else if (statement.source === "hesperia/routing") {
      for (const specifier of statement.specifiers)
        if (specifier.kind === "named" && specifier.imported === "beforeLeave")
          diagnostics.push({
            code: "HES-NAVIGATION-IMPORT",
            severity: "error",
            message:
              'Import beforeLeave from "hesperia/navigation"; "hesperia/routing" is for route declarations and types.',
            span: statement.span,
          });
    }
  }

  if (!clientBindings.size) return diagnostics;

  const visit = (value: unknown, visited: Set<object>): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, visited);

      return;
    }

    if (typeof value !== "object" || value === null || visited.has(value)) return;

    visited.add(value);

    const expression = value as Record<string, unknown>;

    if (
      expression.kind === "call" &&
      isLegacyClientNavigationCall(
        value as Parameters<typeof isLegacyClientNavigationCall>[0],
        clientBindings,
      )
    )
      diagnostics.push({
        code: "HES-NAVIGATION-CLIENT-MEMBER",
        severity: "error",
        message:
          'Use beforeLeave from "hesperia/navigation"; client.navigation.beforeLeave is no longer an authored API.',
        span: (expression.span as SourceSpan | undefined) ?? { start: 0, end: 0 },
      });

    for (const item of Object.values(expression)) visit(item, visited);
  };

  visit(module, new Set());

  return diagnostics;
}

function isLegacyClientNavigationCall(
  expression: {
    readonly kind: string;
    readonly callee?: unknown;
  },
  clientBindings: ReadonlySet<string>,
): boolean {
  const callee = expression.callee;

  if (typeof callee !== "object" || callee === null) return false;

  const beforeLeave = callee as Record<string, unknown>;

  if (beforeLeave.kind !== "member" || beforeLeave.computed === true) return false;

  const beforeLeaveProperty = beforeLeave.property;
  const navigation = beforeLeave.object;

  if (
    typeof beforeLeaveProperty !== "object" ||
    beforeLeaveProperty === null ||
    (beforeLeaveProperty as Record<string, unknown>).kind !== "identifier" ||
    (beforeLeaveProperty as Record<string, unknown>).name !== "beforeLeave" ||
    typeof navigation !== "object" ||
    navigation === null
  )
    return false;

  const navigationMember = navigation as Record<string, unknown>;

  if (navigationMember.kind !== "member" || navigationMember.computed === true) return false;

  const navigationProperty = navigationMember.property;
  const client = navigationMember.object;

  return (
    typeof navigationProperty === "object" &&
    navigationProperty !== null &&
    (navigationProperty as Record<string, unknown>).kind === "identifier" &&
    (navigationProperty as Record<string, unknown>).name === "navigation" &&
    typeof client === "object" &&
    client !== null &&
    (client as Record<string, unknown>).kind === "identifier" &&
    typeof (client as Record<string, unknown>).referenceId === "string" &&
    clientBindings.has((client as Record<string, unknown>).referenceId as string)
  );
}

function authoredDebug(
  debug: CanonicalDebugSidecar,
  mapOffset: (offset: number) => number,
): CanonicalDebugSidecar {
  return {
    ...debug,
    spans: Object.fromEntries(
      Object.entries(debug.spans).map(([id, span]) => [id, mapAuthoredSpan(span, mapOffset)]),
    ),
  };
}

function mapDiagnostic(
  diagnostic: CompilerDiagnostic,
  mapOffset: (offset: number) => number,
): CompilerDiagnostic {
  return diagnostic.span
    ? {
        ...diagnostic,
        span: mapAuthoredSpan(diagnostic.span, mapOffset),
      }
    : diagnostic;
}

function mapAuthoredSpan(span: SourceSpan, mapOffset: (offset: number) => number): SourceSpan {
  const start = mapOffset(span.start);
  const end = mapOffset(span.end);

  if (span.end <= span.start) return { start, end };

  const previous = mapOffset(span.end - 1);

  return { start, end: end > previous ? end : previous + 1 };
}

function svgSourceRangeResolver(
  filename: string,
  source: string,
  generated: string,
  map: unknown,
  normalizedProgram: unknown,
): SvgSourceRangeResolver {
  let resolver: SvgSourceRangeResolver | undefined;

  return (span, role) => {
    resolver ??= createSvgSourceRangeResolver(filename, source, generated, map, normalizedProgram);
    return resolver(span, role);
  };
}

function literalMapPoints(source: string, filename: string) {
  const parsed = parseAuthoredSyntax(source, filename);

  if (parsed.errors.some((error) => error.severity !== "Warning")) return undefined;

  const starts = [0];
  const literals = new Map<number, AuthoredSyntaxRole>();

  for (const match of source.matchAll(/\r\n?|[\n\u2028\u2029]/gu)) {
    starts.push(match.index + match[0].length);
  }

  for (const role of indexAuthoredSyntaxRoles(parsed.program)) {
    const { node, parent, parentField } = role;

    if (
      node.type === "Literal" &&
      typeof node.value === "string" &&
      ((parent?.type === "ImportExpression" && parentField === "source") ||
        (parent?.type === "BinaryExpression" &&
          (parent.operator === "===" || parent.operator === "!==")))
    )
      literals.set(node.start, role);
  }

  return { starts, literals };
}

function retainMappedLiteralEnds(
  map: ReturnType<typeof remapping>,
  stages: readonly SourceMap[],
  filename: string,
  original: string,
  normalized: string,
  printed: string,
  output: string,
) {
  if (
    typeof map.mappings !== "string" ||
    map.sources.length !== 1 ||
    map.sources[0] !== filename ||
    map.sourcesContent?.length !== 1 ||
    map.sourcesContent[0] !== original
  )
    return;

  const inputs = [printed, normalized, original];
  const links: {
    source: string;
    points: NonNullable<ReturnType<typeof literalMapPoints>>;
    trace: TraceMap;
  }[] = [];

  for (const [index, stage] of stages.entries()) {
    const source = inputs[index]!;

    if (
      stage.sources.length !== 1 ||
      stage.sourcesContent?.length !== 1 ||
      stage.sourcesContent[0] !== source
    )
      return;

    const points = literalMapPoints(source, index === 2 ? filename : "generated.js");

    if (!points) return;

    links.push({ source, points, trace: new TraceMap(stage) });
  }

  const generated = literalMapPoints(output, "generated.js");

  if (!generated || !generated.literals.size) return;

  const rows = decodedMappings(new TraceMap({ ...map, mappings: map.mappings }));
  const references = new Map<number, number>();
  const starts = links[2]!.points.starts;

  for (const row of rows) {
    for (const segment of row) {
      if (segment.length === 1 || segment[1] !== 0) continue;

      const offset = starts[segment[2]]! + segment[3];

      references.set(offset, (references.get(offset) ?? 0) + 1);
    }
  }

  const followsLiteral = (
    role: AuthoredSyntaxRole,
    raw: string,
    line: number,
    column: number,
    segment: SourceMapSegment,
  ) => {
    for (const { source, points, trace } of links) {
      const link = traceSegment(trace, line, column);

      if (!link || link.length === 1 || link[0] !== column || link[1] !== 0) return false;

      line = link[2];
      column = link[3];
      const prior = points.literals.get(points.starts[line]! + column);

      if (
        !prior ||
        prior.parent?.type !== role.parent?.type ||
        prior.parent?.operator !== role.parent?.operator ||
        prior.parentField !== role.parentField ||
        prior.node.value !== role.node.value ||
        source.slice(prior.node.start, prior.node.end) !== raw
      )
        return false;
    }

    return line === segment[2] && column === segment[3];
  };

  let changed = false;

  const mappings = rows.map((row, line) => {
    const updated: SourceMapSegment[] = [];

    for (const [index, segment] of row.entries()) {
      updated.push(segment);

      if (segment.length === 1 || segment[1] !== 0 || row[index - 1]?.[0] === segment[0]) continue;

      const offset = starts[segment[2]]! + segment[3];
      const role = generated.literals.get(generated.starts[line]! + segment[0]);

      if (!role || references.get(offset) !== 1) continue;

      const raw = output.slice(role.node.start, role.node.end);
      const end = segment[0] + raw.length;

      if (
        /[\r\n\u2028\u2029]/u.test(raw) ||
        (row[index + 1]?.[0] ?? Infinity) <= end ||
        !followsLiteral(role, raw, line, segment[0], segment)
      )
        continue;

      let occupied = false;

      for (let at = offset + 1; at <= offset + raw.length; at++) {
        if (references.has(at)) {
          occupied = true;
          break;
        }
      }

      if (occupied) continue;

      updated.push([end, 0, segment[2], segment[3] + raw.length]);
      changed = true;
    }

    return updated;
  });

  if (changed) map.mappings = encodedMappings(new TraceMap({ ...map, mappings }));
}

function createSvgSourceRangeResolver(
  filename: string,
  source: string,
  generated: string,
  map: unknown,
  normalizedProgram: unknown,
): SvgSourceRangeResolver {
  const unavailable: SvgSourceRangeResolver = () => undefined;

  if (!map) return unavailable;

  let trace: TraceMap;
  let authoredProgram: unknown;

  try {
    trace = new TraceMap(map as SourceMapInput);
    const content = trace.sourcesContent;

    if (
      trace.sources.length !== 1 ||
      trace.sources[0] !== filename ||
      (content != null && (content.length !== 1 || content[0] !== source))
    )
      return unavailable;

    const parsed = parseAuthoredSyntax(source, filename);

    if (parsed.errors.some((error) => error.severity !== "Warning")) return unavailable;
    authoredProgram = parsed.program;
  } catch {
    return unavailable;
  }

  const normalizedRoles = indexAuthoredSyntaxRoles(normalizedProgram);
  const authoredRoles = indexAuthoredSyntaxRoles(authoredProgram);
  const normalizedByNode = new Map(normalizedRoles.map((role) => [role.node, role]));
  const authoredByNode = new Map(authoredRoles.map((role) => [role.node, role]));
  const normalizedBySpan = new Map<string, AuthoredSyntaxRole[]>();
  const authoredByStart = new Map<number, AuthoredSyntaxRole[]>();

  for (const role of normalizedRoles) {
    const key = `${role.node.start}:${role.node.end}`;
    const group = normalizedBySpan.get(key) ?? [];

    group.push(role);
    normalizedBySpan.set(key, group);
  }

  for (const role of authoredRoles) {
    const group = authoredByStart.get(role.node.start) ?? [];

    group.push(role);
    authoredByStart.set(role.node.start, group);
  }

  const generatedLines = lineStarts(generated);
  const authoredLines = lineStarts(source);
  const associations = new Map<AuthoredSyntaxNode, AuthoredSyntaxRole | undefined>();
  const active = new Set<AuthoredSyntaxNode>();

  const exactStart = (offset: number): number | undefined => {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > generated.length) return undefined;
    let line = 0;
    let high = generatedLines.length;

    while (line + 1 < high) {
      const middle = (line + high) >>> 1;

      if (generatedLines[middle]! <= offset) line = middle;
      else high = middle;
    }

    const column = offset - generatedLines[line]!;
    const segment = traceSegment(trace, line, column);

    if (!segment || segment[0] !== column || segment.length === 1) return undefined;
    const sourceIndex = segment[1];
    const sourceLine = segment[2];
    const sourceColumn = segment[3];

    if (
      sourceIndex !== 0 ||
      !Number.isSafeInteger(sourceLine) ||
      !Number.isSafeInteger(sourceColumn) ||
      sourceLine < 0 ||
      sourceColumn < 0
    )
      return undefined;

    const start = authoredLines[sourceLine];

    if (start === undefined) return undefined;
    let end = authoredLines[sourceLine + 1] ?? source.length;

    if (end > start && source[end - 1] === "\n") end--;
    if (end > start && source[end - 1] === "\r") end--;
    if (sourceColumn > end - start) return undefined;
    return start + sourceColumn;
  };

  // An exact map segment establishes a start anchor, but multiple generated
  // nodes at that anchor must not be paired with one authored node by order.
  const normalizedByAuthoredStart = new Map<number, AuthoredSyntaxRole[]>();

  for (const role of normalizedRoles) {
    const start = exactStart(role.node.start);

    if (start === undefined) continue;
    const group = normalizedByAuthoredStart.get(start) ?? [];

    group.push(role);
    normalizedByAuthoredStart.set(start, group);
  }

  const enclosingElement = (
    role: AuthoredSyntaxRole,
    index: ReadonlyMap<AuthoredSyntaxNode, AuthoredSyntaxRole>,
  ): AuthoredSyntaxRole | undefined => {
    if (role.nearestElement && role.nearestElement !== role.node)
      return index.get(role.nearestElement);

    let parent = role.parent;

    while (parent) {
      const parentRole = index.get(parent);

      if (!parentRole) return undefined;
      if (parent.type === "JSXElement") return parentRole;
      parent = parentRole.parent;
    }

    return undefined;
  };

  const sameOwner = (normalized: AuthoredSyntaxRole, authored: AuthoredSyntaxRole): boolean => {
    const normalizedOwner = enclosingElement(normalized, normalizedByNode);
    const authoredOwner = enclosingElement(authored, authoredByNode);

    if (!normalizedOwner || !authoredOwner) return !normalizedOwner && !authoredOwner;
    return associate(normalizedOwner)?.node === authoredOwner.node;
  };

  const associate = (normalized: AuthoredSyntaxRole): AuthoredSyntaxRole | undefined => {
    const node = normalized.node;

    if (associations.has(node)) return associations.get(node);
    if (active.has(node)) return undefined;
    active.add(node);
    let result: AuthoredSyntaxRole | undefined;
    const start = exactStart(node.start);

    if (start !== undefined) {
      const candidates = (authoredByStart.get(start) ?? []).filter(
        (candidate) =>
          candidate.node.type === node.type &&
          validSyntaxRange(candidate.node, source.length) &&
          sameSvgSyntax(node, candidate.node) &&
          sameOwner(normalized, candidate),
      );

      if (candidates.length === 1) {
        const candidate = candidates[0]!;
        const claimants = (normalizedByAuthoredStart.get(start) ?? []).filter(
          (other) => sameSvgSyntax(other.node, candidate.node) && sameOwner(other, candidate),
        );

        if (claimants.length === 1 && claimants[0]?.node === node) result = candidate;
      }
    }

    if (!result && node.type === "JSXExpressionContainer") {
      const parent = normalized.parent && normalizedByNode.get(normalized.parent);

      if (parent?.node.type === "JSXAttribute" && normalized.parentField === "value") {
        const matchedParent = associate(parent);
        const value = syntaxNode(matchedParent?.node.value);
        const candidate = value && authoredByNode.get(value);

        if (candidate?.node.type === "JSXExpressionContainer" && sameOwner(normalized, candidate))
          result = candidate;
      }

      if (!result) {
        const expression = syntaxNode(node.expression);
        const expressionRole = expression && normalizedByNode.get(expression);
        let child = expressionRole && associate(expressionRole);

        while (child?.parent && child.parentField === "expression") {
          const parentRole = authoredByNode.get(child.parent);

          if (!parentRole) break;

          if (parentRole.node.type === "JSXExpressionContainer") {
            if (sameOwner(normalized, parentRole)) result = parentRole;
            break;
          }

          if (!transparentTypeScriptExpression(parentRole.node.type)) break;
          child = parentRole;
        }
      }
    }

    active.delete(node);
    associations.set(node, result);
    return result;
  };

  return (span, role) => {
    if (!validSyntaxRange(span, generated.length)) return undefined;
    const matches = (normalizedBySpan.get(`${span.start}:${span.end}`) ?? []).filter((candidate) =>
      svgRoleMatches(candidate.node, role),
    );

    if (matches.length !== 1) return undefined;
    const authored = associate(matches[0]!);

    return authored && validSyntaxRange(authored.node, source.length)
      ? { start: authored.node.start, end: authored.node.end }
      : undefined;
  };
}

function syntaxNode(value: unknown): AuthoredSyntaxNode | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const node = value as Record<string, unknown>;

  return typeof node.type === "string" &&
    typeof node.start === "number" &&
    typeof node.end === "number"
    ? (node as AuthoredSyntaxNode)
    : undefined;
}

function validSyntaxRange(span: SourceSpan, length: number): boolean {
  return (
    Number.isSafeInteger(span.start) &&
    Number.isSafeInteger(span.end) &&
    span.start >= 0 &&
    span.end >= span.start &&
    span.end <= length
  );
}

function jsxSyntaxName(value: unknown): string | undefined {
  const node = syntaxNode(value);

  if (!node) return undefined;

  if (node.type === "JSXIdentifier" || node.type === "Identifier")
    return typeof node.name === "string" ? node.name : undefined;

  if (node.type === "JSXNamespacedName") {
    const namespace = jsxSyntaxName(node.namespace);
    const name = jsxSyntaxName(node.name);

    return namespace && name ? `${namespace}:${name}` : undefined;
  }

  if (node.type === "JSXMemberExpression") {
    const object = jsxSyntaxName(node.object);
    const property = jsxSyntaxName(node.property);

    return object && property ? `${object}.${property}` : undefined;
  }

  return undefined;
}

function jsxElementSyntaxName(node: AuthoredSyntaxNode): string | undefined {
  return jsxSyntaxName(syntaxNode(node.openingElement)?.name);
}

function transparentTypeScriptExpression(type: string): boolean {
  return (
    type === "TSAsExpression" ||
    type === "TSTypeAssertion" ||
    type === "TSNonNullExpression" ||
    type === "TSSatisfiesExpression" ||
    type === "TSInstantiationExpression" ||
    type === "ParenthesizedExpression"
  );
}

function syntaxExpressionShape(value: unknown, depth = 0): string | undefined {
  if (depth > 32) return undefined;
  const node = syntaxNode(value);

  if (!node) return undefined;

  if (transparentTypeScriptExpression(node.type))
    return syntaxExpressionShape(node.expression, depth + 1);

  if (node.type === "Identifier" || node.type === "JSXIdentifier")
    return typeof node.name === "string" ? `identifier:${node.name}` : undefined;

  if (node.type === "Literal") {
    const literal = node.value;

    return literal === null || ["string", "number", "boolean"].includes(typeof literal)
      ? `literal:${JSON.stringify(literal)}`
      : undefined;
  }

  if (node.type === "MemberExpression") {
    const object = syntaxExpressionShape(node.object, depth + 1);
    const property = syntaxExpressionShape(node.property, depth + 1);

    return object && property
      ? `member:${node.computed === true}:${object}:${property}`
      : undefined;
  }

  if (node.type === "CallExpression") {
    const callee = syntaxExpressionShape(node.callee, depth + 1);

    return callee ? `call:${callee}` : undefined;
  }

  if (node.type === "ThisExpression" || node.type === "Super") return node.type;
  return undefined;
}

function sameSvgSyntax(left: AuthoredSyntaxNode, right: AuthoredSyntaxNode): boolean {
  if (left.type !== right.type) return false;

  if (left.type === "JSXElement") {
    const name = jsxElementSyntaxName(left);

    return name !== undefined && name === jsxElementSyntaxName(right);
  }

  if (left.type === "JSXAttribute") {
    const name = jsxSyntaxName(left.name);

    return name !== undefined && name === jsxSyntaxName(right.name);
  }

  if (left.type === "CallExpression") {
    const shape = syntaxExpressionShape(left.callee);

    return shape !== undefined && shape === syntaxExpressionShape(right.callee);
  }

  if (left.type === "Identifier" || left.type === "JSXIdentifier")
    return typeof left.name === "string" && left.name === right.name;

  if (left.type === "Literal") {
    const shape = syntaxExpressionShape(left);

    return shape !== undefined && shape === syntaxExpressionShape(right);
  }

  return true;
}

function svgRoleMatches(node: AuthoredSyntaxNode, role: SvgSourceRole): boolean {
  switch (role.kind) {
    case "element":
      return node.type === "JSXElement" && jsxElementSyntaxName(node) === role.name;
    case "attribute":
      return node.type === "JSXAttribute" && jsxSyntaxName(node.name) === role.name;
    case "component":
      return node.type === "JSXElement";
    case "await-child":
      return node.type === "AwaitExpression";
    case "dynamic-child":
      return node.type === "JSXExpressionContainer";
    case "raw-html":
      return node.type === "CallExpression";
    case "list": {
      const callee = syntaxNode(node.callee);

      return (
        node.type === "CallExpression" &&
        callee?.type === "MemberExpression" &&
        jsxSyntaxName(callee.property) === "map"
      );
    }
    case "for":
      return node.type === "ForStatement";
    case "for-of":
      return node.type === "ForOfStatement";
    case "for-in":
      return node.type === "ForInStatement";
    case "while":
      return node.type === "WhileStatement";
    case "do-while":
      return node.type === "DoWhileStatement";
    case "diagnostic":
      return role.code === "HES-SPREAD"
        ? node.type === "JSXSpreadAttribute"
        : (role.code === "HES-HTML-CONTEXT" || role.code === "HES-JSX-NAME") &&
            node.type === "JSXElement";
  }
}

function offsetMapper(generated: string, source: string, map: unknown): (offset: number) => number {
  if (!map) return (offset) => offset;

  const trace = new TraceMap(map as SourceMapInput);
  const generatedLines = lineStarts(generated);
  const sourceLines = lineStarts(source);

  return (offset) => {
    let low = 0;
    let high = generatedLines.length;

    while (low + 1 < high) {
      const middle = (low + high) >>> 1;

      if (generatedLines[middle]! <= offset) low = middle;
      else high = middle;
    }

    const original = originalPositionFor(trace, {
      line: low + 1,
      column: offset - generatedLines[low]!,
    });

    return original.line === null || original.column === null
      ? 0
      : (sourceLines[original.line - 1] ?? source.length) + original.column;
  };
}

function failedResult(filename: string, diagnostics: readonly CompilerDiagnostic[]): CompileResult {
  const ir: CanonicalModule = { version: 1, filename, body: [], diagnostics };

  return {
    code: "",
    map: undefined,
    ir,
    diagnostics,
    semanticHash: sha256(encodeCanonicalModule(ir)),
    semantics: resolveModuleSemantics(ir),
    debug: canonicalDebugSidecar(ir),
  };
}

function oxcDiagnostics(
  errors: readonly {
    readonly severity: string;
    readonly message: string;
    readonly labels: readonly { readonly start: number; readonly end: number }[];
  }[],
): CompilerDiagnostic[] {
  return errors.map((error) => ({
    code: "HES-OXC",
    severity: error.severity === "Warning" ? "warning" : "error",
    message: error.message,
    ...(error.labels[0]
      ? { span: { start: error.labels[0].start, end: error.labels[0].end } }
      : {}),
  }));
}

function sha256(value: string): string {
  const hasher = new Bun.CryptoHasher("sha256");

  hasher.update(value);

  return `sha256-${hasher.digest("hex")}`;
}

function canonicalNodePaths(
  root: CanonicalModule,
): Map<object, readonly (string | number)[] | undefined> {
  const paths = new Map<object, readonly (string | number)[] | undefined>();
  const repeated = new Set<object>();
  const visit = (value: unknown, path: readonly (string | number)[]): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, [...path, index]));
      return;
    }

    if (typeof value !== "object" || value === null) return;

    if (paths.has(value)) repeated.add(value);
    else paths.set(value, Object.freeze([...path]));

    for (const [key, child] of Object.entries(value)) visit(child, [...path, key]);
  };

  visit(root, [root.filename]);
  for (const value of repeated) paths.set(value, undefined);
  return paths;
}

function attachCheckedMetadata(
  module: CanonicalModule,
  analysis: ComponentPropsAnalysis | undefined,
  operationCalls: OperationCallAnalysis | undefined,
  normalizedToAuthored: ((offset: number) => number) | undefined,
  renderedModule: CanonicalModule,
  renderedProof: ComponentPropsAnalysis | undefined,
): {
  readonly module: CanonicalModule;
  readonly originalNodes: WeakMap<object, object>;
  readonly checkedOperationCalls: WeakMap<object, OperationCallMetadata>;
} {
  const originalNodes = new WeakMap<object, object>();
  const checkedOperationCalls = new WeakMap<object, OperationCallMetadata>();

  if (!analysis && !operationCalls) return { module, originalNodes, checkedOperationCalls };

  const map = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(map);

    if (typeof value !== "object" || value === null) return value;

    const source = value as Record<string, unknown>;
    const copy: Record<string, unknown> = {};

    originalNodes.set(copy, source);

    for (const [key, child] of Object.entries(source)) copy[key] = map(child);

    if (
      (source.kind === "function" ||
        source.kind === "arrow" ||
        source.kind === "function-expression") &&
      Array.isArray(source.parameters)
    ) {
      const parameter = source.parameters[0] as { span?: { start: number } } | undefined;
      const authored = parameter?.span
        ? (normalizedToAuthored?.(parameter.span.start) ?? parameter.span.start)
        : undefined;
      const metadata =
        authored === undefined ? undefined : analysis?.byParameterStart[String(authored)];

      if (metadata) copy.props = metadata.props;
    }

    if (source.kind === "call" && Array.isArray(source.arguments)) {
      const span = source.span as SourceSpan;
      const start = normalizedToAuthored?.(span.start) ?? span.start;
      const end =
        normalizedToAuthored?.(span.end - 1) === undefined
          ? span.end
          : normalizedToAuthored(span.end - 1) + 1;
      const metadata = operationCalls?.bySpan[`${start}:${end}`];

      if (metadata) {
        checkedOperationCalls.set(copy, metadata);

        if (
          metadata.argument !== undefined &&
          source.arguments.length === 1 &&
          !(metadata.kind === "query" && metadata.argument === "input")
        ) {
          const empty = { kind: "undefined", span: { start: span.start, end: span.start } };
          const args = copy.arguments as readonly unknown[];

          copy.arguments = metadata.argument === "options" ? [empty, ...args] : [...args, empty];
        }
      }
    }

    return copy;
  };

  const mapped = map(module) as CanonicalModule;

  return {
    module: {
      ...mapped,
      diagnostics: [
        ...mapped.diagnostics.filter((item) => !isPendingRenderedPropDiagnostic(item)),
        ...unprovedRenderedPropDiagnostics(renderedProof, renderedModule),
      ],
    },
    originalNodes,
    checkedOperationCalls,
  };
}

function hasUnsafeHTML(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasUnsafeHTML);

  if (typeof value !== "object" || value === null) return false;

  const item = value as Record<string, unknown>;

  if (item.kind === "raw-html") return true;

  return Object.entries(item).some(
    ([key, child]) => key !== "span" && key !== "diagnostics" && hasUnsafeHTML(child),
  );
}
