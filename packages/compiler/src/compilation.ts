import { parseSync, Visitor, type JSXElement, type Program } from "oxc-parser";
import { transformSync } from "oxc-transform";
import remapping from "@jridgewell/remapping";
import {
  originalPositionFor,
  traceSegment,
  TraceMap,
  type SourceMapInput,
} from "@jridgewell/trace-mapping";
import type { ChannelProjectDefaults } from "hesperia/runtime";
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
  encodeCanonicalModule,
  inspectCanonicalSource,
  type CanonicalDebugSidecar,
  type CanonicalModule,
  type CompilerDiagnostic,
  type SourceSpan,
} from "./ir.ts";
import {
  prepareGeneratedModule,
  printPreparedGeneratedModule,
  type ClientBinding,
} from "./generate.ts";
import {
  isPendingRenderedPropDiagnostic,
  unprovedRenderedPropDiagnostics,
  type ComponentPropsAnalysis,
} from "./props-analysis.ts";
import type { OperationCallAnalysis } from "./operation-call-analysis.ts";
import { resolveModuleSemantics, type ModuleSemantics } from "./semantics.ts";
import { lfLineStarts as lineStarts } from "./utils.ts";
import { checkedAnalysisOrigin } from "./checking-origin.ts";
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

/** Options controlling one immutable compiler snapshot. */
export interface CompileOptions {
  /** Stable source name used in diagnostics and source maps. */
  readonly filename?: string;
  /** Runtime module imported by generated browser code. */
  readonly runtimeModule?: string;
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
  /** Authored source spans keyed by deterministic canonical traversal IDs, not binding IDs. */
  readonly debug: CanonicalDebugSidecar;
}

/** One analyzed source snapshot, before executable generation. */
export interface ModuleAnalysis {
  /** Validated snapshot before executable emission; `code` is initially empty. */
  readonly result: CompileResult;
  /** Static SVG observations for this input. Check availability before using the roots. */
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

/** Share compiler validation and authored diagnostics with checking and editor snapshots. */
export function analyzeModule(source: string, options: CompileOptions = {}): ModuleAnalysis {
  return analyzeSource(source, options, "compile");
}

/** @internal Capability traversal reads only canonical bindings, diagnostics and locations. */
export function analyzeCapabilitySource(
  source: string,
  options: CompileOptions,
  capabilityKeys: CapabilityBindingKeys,
): ModuleAnalysis {
  return analyzeSource(source, options, { capabilityKeys });
}

function analyzeSource(
  source: string,
  options: CompileOptions,
  purpose: "compile" | { readonly capabilityKeys: CapabilityBindingKeys },
): ModuleAnalysis {
  const filename = options.filename ?? "module.tsx";
  const diagnostics = terminalOptionDiagnostics(options);

  if (diagnostics.length)
    return retainAnalysisTarget(
      {
        result: failedResult(filename, diagnostics),
        svgFacts: unavailableSvgAdvisoryFacts("analysis-unavailable-before-normalization"),
      },
      options,
    );

  const normalized = transformSync(filename, source, {
    lang: filename.endsWith(".tsx") ? "tsx" : "ts",
    jsx: "preserve",
    target: "esnext",
    sourcemap: true,
  });

  diagnostics.push(...oxcDiagnostics(normalized.errors));

  if (diagnostics.some((item) => item.severity === "error"))
    return retainAnalysisTarget(
      {
        result: failedResult(filename, diagnostics),
        svgFacts: unavailableSvgAdvisoryFacts("analysis-unavailable-before-normalization"),
      },
      options,
    );

  const authoredOffset = offsetMapper(normalized.code, source, normalized.map);
  const parsed = parseSync(filename, normalized.code, {
    lang: "jsx",
    astType: "js",
    range: true,
    sourceType: "module",
  });

  diagnostics.push(
    ...oxcDiagnostics(parsed.errors).map((item) => mapDiagnostic(item, authoredOffset)),
  );

  if (diagnostics.some((item) => item.severity === "error"))
    return retainAnalysisTarget(
      {
        result: failedResult(filename, diagnostics),
        svgFacts: unavailableSvgAdvisoryFacts("analysis-unavailable-before-canonical-ir"),
      },
      options,
    );

  const program = parsed.program;
  const terminal = targetFor(options).kind === "terminal-cli";
  const ir = canonicalize(program, filename, {
    capabilityKeys: purpose === "compile" ? undefined : purpose.capabilityKeys,
    documentShell: options.documentShell,
    terminalCli: terminal,
  });
  let htmlRanges: ReadonlyMap<CompilerDiagnostic, SourceSpan> | undefined;

  diagnostics.push(
    ...ir.diagnostics.map((item) => {
      if (item.code === "HES-HTML-CONTEXT" && item.span) {
        htmlRanges ??= authoredHtmlContextRanges(
          filename,
          source,
          normalized.code,
          program,
          ir.diagnostics,
          authoredOffset,
        );

        const span = htmlRanges.get(item);

        if (span) return { ...item, span };
      }

      return mapDiagnostic(item, authoredOffset);
    }),
  );

  if (terminal)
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

  const semanticHash = sha256(encodeCanonicalModule(ir));
  const semantics = resolveModuleSemantics(ir);
  const { debug, mayHaveSvgFacts } = inspectCanonicalSource(ir);

  const analysis: ModuleAnalysis = {
    // Dependency analysis may retain methods the render emitter cannot represent.
    normalized: purpose === "compile" ? normalized : undefined,
    authoredSourceDigest: sha256(source),
    mapOffset: authoredOffset,
    ...(purpose === "compile"
      ? {
          svgFacts:
            mayHaveSvgFacts || ir.diagnostics.length
              ? collectCanonicalSvgFacts(
                  ir,
                  svgSourceRangeResolver(
                    filename,
                    source,
                    normalized.code,
                    normalized.map,
                    program,
                  ),
                  ir.diagnostics,
                )
              : { availability: "available" as const, roots: [], unknowns: [] },
        }
      : {}),
    result: {
      code: "",
      map: normalized.map,
      ir,
      diagnostics,
      semanticHash,
      semantics,
      debug: authoredDebug(debug, authoredOffset),
    },
  };

  return retainAnalysisTarget(analysis, options);
}

function retainAnalysisTarget(analysis: ModuleAnalysis, options: CompileOptions): ModuleAnalysis {
  inheritTarget(options, analysis);
  return analysis;
}

/** Emit one already analyzed canonical snapshot through esrap and Oxc browser lowering. */
export function emitAnalysis(
  analysis: ModuleAnalysis,
  options: CompileOptions = {},
): CompileResult {
  const { result, normalized } = analysis;
  const profileDiagnostics = checkedObjectProfileDiagnostics(analysis, options);

  if (profileDiagnostics.length)
    return { ...result, code: "", diagnostics: [...result.diagnostics, ...profileDiagnostics] };

  const pendingRendered = unprovedRenderedPropDiagnostics(undefined, result.ir, analysis.mapOffset);
  const renderedProof =
    pendingRendered.length > 0 && checkedAnalysisOrigin(analysis)
      ? analysis.componentProps
      : undefined;

  const inputDiagnostics = [
    ...result.diagnostics.filter((item) => !isPendingRenderedPropDiagnostic(item)),
    ...(renderedProof
      ? unprovedRenderedPropDiagnostics(renderedProof, result.ir, analysis.mapOffset)
      : pendingRendered),
  ];

  if (!normalized || inputDiagnostics.some((item) => item.severity === "error"))
    return { ...result, code: "", diagnostics: inputDiagnostics };

  const filename = options.filename ?? "module.tsx";
  const profile = targetFor(options);
  const runtimeModule =
    profile.kind === "terminal-cli"
      ? profile.runtimeModule
      : (options.runtimeModule ?? "hesperia/runtime");
  const ir = attachCheckedMetadata(
    result.ir,
    analysis.componentProps,
    analysis.operationCalls,
    analysis.mapOffset,
    renderedProof,
  );
  const diagnostics = [...inputDiagnostics, ...obsoleteNavigationDiagnostics(ir)];

  if (profile.kind === "terminal-cli")
    diagnostics.push(
      ...terminalModuleDiagnostics(ir, true).map((item) =>
        mapDiagnostic(item, analysis.mapOffset ?? ((offset) => offset)),
      ),
    );

  const clientBindings = resolveClientBindings(ir);
  const prepared = prepareGeneratedModule(ir, {
    filename,
    runtimeModule,
    source: normalized.code,
    clientBindings,
    browserTarget: options.browserTarget,
    allowUnsafeEmbed: options.allowUnsafeEmbed,
    channelDefaults: options.channelDefaults,
    styleRuntimeModule: options.styleRuntimeModule,
    styleEntryId: options.styleEntryId,
    stylePreloadEntry: options.stylePreloadEntry,
    styleIdentity: options.styleIdentity,
  });
  const generated = printPreparedGeneratedModule(prepared);
  const lowered = transformSync("generated.js", generated.code, {
    lang: "js",
    target: options.target ?? "esnext",
    sourcemap: true,
  });

  diagnostics.push(...oxcDiagnostics(lowered.errors));

  const stages = [lowered.map, generated.map, normalized.map].filter(Boolean) as SourceMap[];
  const map = stages.length ? remapping(stages, () => null) : undefined;

  return {
    ...result,
    code: diagnostics.some((item) => item.severity === "error") ? "" : lowered.code,
    map,
    ir,
    semanticHash: sha256(encodeCanonicalModule(ir)),
    styleOwners: generated.styleOwners,
    diagnostics,
  };
}

const CLIENT_OPERATIONS = new Set([
  "state",
  "derived",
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

function authoredHtmlContextRanges(
  filename: string,
  source: string,
  normalized: string,
  program: Program,
  diagnostics: readonly CompilerDiagnostic[],
  mapOffset: (offset: number) => number,
): ReadonlyMap<CompilerDiagnostic, SourceSpan> {
  const ranges = new Map<CompilerDiagnostic, SourceSpan>();
  const normalizedElements = new Map<number, JSXElement>();

  new Visitor({
    JSXElement(element) {
      normalizedElements.set(element.start, element);
    },
  }).visit(program);

  const authored = parseSync(filename, source, {
    lang: filename.endsWith(".tsx") ? "tsx" : "ts",
    range: true,
    sourceType: "module",
  });

  if (authored.errors.length !== 0) return ranges;

  const authoredElements = new Map<number, JSXElement>();

  new Visitor({
    JSXElement(element) {
      authoredElements.set(element.start, element);
    },
  }).visit(authored.program);

  for (const diagnostic of diagnostics) {
    const span = diagnostic.span;

    if (diagnostic.code !== "HES-HTML-CONTEXT" || !span) continue;

    const element = normalizedElements.get(span.start);

    if (!element || element.end !== span.end) continue;

    const original = authoredElements.get(mapOffset(element.start));

    if (!original || !sameMappedElement(original, element, source, normalized, mapOffset)) continue;

    ranges.set(diagnostic, { start: original.start, end: original.end });
  }

  return ranges;
}

function sameMappedElement(
  authored: JSXElement,
  normalized: JSXElement,
  source: string,
  generated: string,
  mapOffset: (offset: number) => number,
): boolean {
  const authoredName = authored.openingElement.name;
  const generatedName = normalized.openingElement.name;

  if (
    authoredName.start !== mapOffset(generatedName.start) ||
    source.slice(authoredName.start, authoredName.end) !==
      generated.slice(generatedName.start, generatedName.end)
  )
    return false;

  const authoredClose = authored.closingElement?.name;
  const generatedClose = normalized.closingElement?.name;

  // Oxc maps tag names, while the marker for the final `>` can be absent.
  if (authoredClose && generatedClose)
    return authoredClose.start === mapOffset(generatedClose.start);

  return !authoredClose && !generatedClose;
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

function attachCheckedMetadata(
  module: CanonicalModule,
  analysis: ComponentPropsAnalysis | undefined,
  operationCalls: OperationCallAnalysis | undefined,
  normalizedToAuthored: ((offset: number) => number) | undefined,
  renderedProof: ComponentPropsAnalysis | undefined,
): CanonicalModule {
  if (!analysis && !operationCalls) return module;

  const map = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(map);

    if (typeof value !== "object" || value === null) return value;

    const source = value as Record<string, unknown>;
    const copy: Record<string, unknown> = {};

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

    if (
      source.kind === "call" &&
      Array.isArray(source.arguments) &&
      source.arguments.length === 1
    ) {
      const span = source.span as SourceSpan;
      const start = normalizedToAuthored?.(span.start) ?? span.start;
      const end =
        normalizedToAuthored?.(span.end - 1) === undefined
          ? span.end
          : normalizedToAuthored(span.end - 1) + 1;
      const metadata = operationCalls?.bySpan[`${start}:${end}`];

      if (metadata) {
        const empty = { kind: "undefined", span: { start: span.start, end: span.start } };
        const args = copy.arguments as readonly unknown[];

        copy.arguments = metadata.argument === "options" ? [empty, ...args] : [...args, empty];
      }
    }

    return copy;
  };

  const mapped = map(module) as CanonicalModule;

  return {
    ...mapped,
    diagnostics: [
      ...mapped.diagnostics.filter((item) => !isPendingRenderedPropDiagnostic(item)),
      ...unprovedRenderedPropDiagnostics(renderedProof, module),
    ],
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
