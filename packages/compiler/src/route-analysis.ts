import { resolve as resolvePath, dirname, join } from "node:path";
import {
  absolutePathKey as key,
  lfLineStarts as lineStarts,
  routeImportCandidates as extensions,
} from "./utils.ts";
import { parseSync } from "oxc-parser";
import { transformSync } from "oxc-transform";
import {
  LEAST_UPPER_BOUND,
  originalPositionFor,
  TraceMap,
  type Bias,
  type SourceMapInput,
} from "@jridgewell/trace-mapping";
import { canonicalize } from "./canonical.ts";
import { collectFiniteImportConstants, enumerateFiniteImportSpecifiers } from "./finite-imports.ts";
import { canonicalDebugSidecar, isCanonicalChild, type CanonicalDebugSidecar } from "./ir.ts";
import type {
  ModuleResolutionEdge,
  ModuleResolutionFailure,
  ModuleResolver,
} from "./module-resolution.ts";
import type {
  CanonicalArgument,
  CanonicalChild,
  CanonicalExpression,
  CanonicalImportSpecifier,
  CanonicalKeyedProperty,
  CanonicalModule,
  CanonicalPattern,
  CanonicalStatement,
  CanonicalStatementBlock,
  CompilerDiagnostic,
  SourceSpan,
} from "./ir.ts";

/** One immutable authored source available to route dependency analysis. */
export interface RouteSourceModule {
  /** Stable project-relative or absolute source identity used for import resolution and diagnostics. */
  readonly filename: string;
  /** Authored text from the immutable build snapshot. It is parsed but never evaluated. */
  readonly source: string;
}

/** Inputs for route guard extraction. The module set is the build's immutable source snapshot. */
export interface RouteAnalysisOptions {
  /** Route file identity; defaults to `+route.ts` for isolated analysis. */
  readonly filename?: string;
  /** Complete source snapshot used to resolve relative imports. Unlisted modules fail closed. */
  readonly modules?: readonly RouteSourceModule[];
  /** Optional immutable package resolver used by tooling when loading guard modules. */
  readonly resolution?: ModuleResolver;
}

/** A selected canonical module with request-time route declarations removed. */
export interface RouteGuardModule {
  /** Source identity retained for generated module paths and per-file diagnostics. */
  readonly filename: string;
  /** Canonical declarations selected by the guard's transitive binding closure. */
  readonly module: CanonicalModule;
  /** Authored source spans for canonical nodes; spans are debug metadata, not semantic identity. */
  readonly debug: CanonicalDebugSidecar;
  /** Normalized emission source and map consumed by generateModule; these are not canonical meaning. */
  readonly source: string;
  readonly map: unknown;
}

/** The browser artifact's entry binding and its transitive canonical declaration closure. */
export interface RouteGuardArtifact {
  /** The route module and resolved guard binding used as the generated artifact entry. */
  readonly entry: { readonly filename: string; readonly bindingId: string; readonly name: string };
  /** Generator-ready closure modules; route-time loaders, headers, and unrelated statements are absent. */
  readonly modules: readonly RouteGuardModule[];
}

/** A route-layer render constraint value; graph assembly resolves it against inherited facts. */
export type RouteRenderConstraintValue = "required" | "optional" | "forbidden";

/** One of the five author-declared route render constraint fields. */
export type RouteRenderField = "clientRender" | "ssr" | "stream" | "ssg" | "hydration";

/** One literal route constraint with resolver-compatible identity and exact authored provenance. */
export interface SourcedRouteRenderConstraint {
  /** The literal author-declared constraint. */
  readonly value: RouteRenderConstraintValue;
  /** Opaque `${filename}:${span.start}-${span.end}` identity passed to the route-plan resolver. */
  readonly source: string;
  /** Authored module containing the literal. */
  readonly filename: string;
  /** Exact authored range of the literal value. */
  readonly span: SourceSpan;
}

/** Partial facts from one route layer; omitted fields stay absent for graph resolution. */
export interface SourcedRouteRenderPolicy {
  /** Browser-rendering constraint authored at this route layer, if present. */
  readonly clientRender?: SourcedRouteRenderConstraint;
  /** Request-time rendering constraint authored at this route layer, if present. */
  readonly ssr?: SourcedRouteRenderConstraint;
  /** Progressive-delivery constraint authored at this route layer, if present. */
  readonly stream?: SourcedRouteRenderConstraint;
  /** Static-rendering constraint authored at this route layer, if present. */
  readonly ssg?: SourcedRouteRenderConstraint;
  /** Browser-adoption constraint authored at this route layer, if present. */
  readonly hydration?: SourcedRouteRenderConstraint;
}

/** Complete declaration-presence facts for request-only members of one route configuration. */
export interface RouteRequestMembers {
  /** Version of this source declaration projection. */
  readonly version: 1;
  /** Every matching literal member, including duplicates, methods, accessors and undefined values. */
  readonly declarations: readonly {
    /** Authored member name; presence does not prove that its value executes. */
    readonly field: "load" | "headers";
    /** Authored module owning this declaration. */
    readonly filename: string;
    /** Exact authored range of the complete property declaration. */
    readonly span: SourceSpan;
  }[];
}

/** One authored route header declaration retained as correlation metadata. */
export interface SourcedRouteHeaderDeclaration {
  /** Opaque filename-and-span correlation identity; it is not semantic authority. */
  readonly source: string;
  /** Authored module containing this declaration. */
  readonly filename: string;
  /** Exact authored range of the route configuration property. */
  readonly span: SourceSpan;
}

/** One exact own-property declaration of the route's entries member. */
export interface RouteEntriesDeclarationV1 {
  /** Authored module containing this entries property. */
  readonly filename: string;
  /** Exact authored range of the own configuration property. */
  readonly span: SourceSpan;
}

/** Complete syntax-only projection of the own route's entries member population. */
export interface RouteEntriesProjectionV1 {
  /** Projection schema version. */
  readonly version: 1;
  /** Empty proves no own declaration; omitted means the complete route shape was not proven. */
  readonly declarations: readonly RouteEntriesDeclarationV1[];
}

/** One exact own-property declaration of the route's inputs member. */
export interface RouteInputsDeclarationV1 {
  /** Authored module containing this inputs property. */
  readonly filename: string;
  /** Exact authored range of the own configuration property. */
  readonly span: SourceSpan;
}

/** Complete syntax-only projection of the own route's inputs member population. */
export interface RouteInputsProjectionV1 {
  /** Projection schema version. */
  readonly version: 1;
  /** Empty proves no own declaration; omitted means the complete route shape was not proven. */
  readonly declarations: readonly RouteInputsDeclarationV1[];
}

/** Literal-only projection of one route's authored headers configuration. */
export type RouteHeaderProjectionV1 =
  | { readonly version: 1; readonly kind: "none" }
  | {
      readonly version: 1;
      readonly kind: "literal";
      readonly declaration: SourcedRouteHeaderDeclaration;
      readonly entries: readonly (readonly [name: string, value: string])[];
    }
  | {
      readonly version: 1;
      readonly kind: "unproved";
      readonly declarations: readonly SourcedRouteHeaderDeclaration[];
    };

/** Checked literal tags on one authored route declaration. */
export type RouteTagProjectionV1 =
  | { readonly version: 1; readonly kind: "none" }
  | { readonly version: 1; readonly kind: "literal"; readonly tags: readonly string[] }
  | { readonly version: 1; readonly kind: "unproved" };

/** Route analysis result shared by manifest/build integration and diagnostics consumers. */
export interface RouteAnalysisResult {
  /** Route source identity used for the result and the scanner's route node. */
  readonly filename: string;
  /** Resolved canonical route module, including source-only declarations omitted from the artifact. */
  readonly ir: CanonicalModule;
  /** Authored debug spans for the complete route module. */
  readonly debug: CanonicalDebugSidecar;
  /** Build errors and refusal diagnostics. A route without a guard has no artifact and no error. */
  readonly diagnostics: readonly RouteDiagnostic[];
  /** Authored partial render constraints; absent unless this route declares `render`. */
  readonly renderPolicy?: SourcedRouteRenderPolicy;
  /** Complete inspected request-member list; absence means configuration shape was not proven. */
  readonly requestMembers?: RouteRequestMembers;
  /** Complete syntax-only entries declarations; an empty list proves no own member, not callback behavior. */
  readonly entries?: RouteEntriesProjectionV1;
  /** Complete syntax-only inputs declarations; this does not interpret descriptor or schema behavior. */
  readonly inputs?: RouteInputsProjectionV1;
  /** Literal-only request-header projection; absence means route shape was not proven. */
  readonly headerProjection?: RouteHeaderProjectionV1;
  /** Absent when the route shape itself was not proved. */
  readonly tagProjection?: RouteTagProjectionV1;
  /** Present only when route shape and the complete guard closure pass fail-closed analysis. */
  readonly artifact?: RouteGuardArtifact;
}

/** A route diagnostic retains the authored module that owns the reported span. */
export interface RouteDiagnostic extends CompilerDiagnostic {
  /** Authored module owning the diagnostic span, including transitive helper modules. */
  readonly filename: string;
}

interface ModuleSnapshot {
  readonly filename: string;
  readonly source: string;
  readonly module: CanonicalModule;
  readonly debug: CanonicalDebugSidecar;
  readonly mapOffset: (offset: number, bias?: Bias) => number;
  readonly normalizedSource: string;
  readonly normalizedMap: unknown;
}

interface BindingEntry {
  readonly module: ModuleSnapshot;
  readonly statement: CanonicalStatement;
  readonly specifier?: CanonicalImportSpecifier;
  readonly declaration?: {
    readonly pattern: CanonicalPattern;
    readonly initializer: CanonicalExpression | CanonicalChild | null;
    readonly span: SourceSpan;
  };
}

interface ModuleInfo extends ModuleSnapshot {
  readonly bindings: ReadonlyMap<string, BindingEntry>;
  readonly imports: ReadonlyMap<string, CanonicalImportSpecifier>;
  readonly exports: ReadonlyMap<string, string>;
  readonly reexports: ReadonlyMap<string, ReExportBinding>;
  readonly constants: ReadonlyMap<string, CanonicalExpression>;
}

interface ReExportBinding {
  readonly source: string;
  readonly imported: string;
  readonly span: SourceSpan;
}

interface SelectedExportList {
  readonly module: ModuleInfo;
  readonly names: Set<string>;
}

interface Reference {
  readonly id?: string;
  readonly name: string;
  readonly span: SourceSpan;
  readonly importSource?: CanonicalExpression;
}

interface PendingBinding {
  readonly filename: string;
  readonly bindingId: string;
}

const SAFE_ROUTING_IMPORTS = new Set(["redirect"]);
const SERVER_BUILTINS = new Set([
  "assert",
  "child_process",
  "crypto",
  "fs",
  "http",
  "https",
  "net",
  "os",
  "path",
  "stream",
  "url",
  "util",
  "worker_threads",
]);

/** @internal Route discovery retains guard presence before its Program is open. */
export interface RouteModulePlan {
  readonly analysis: RouteAnalysisResult;
  readonly hasGuard: boolean;
  readonly needsGlobalProof: boolean;
}

/** @internal One exact occurrence in the guard closure, before global admission. */
export interface GuardGlobalReference {
  readonly filename: string;
  readonly source: string;
  readonly name: string;
  readonly span: SourceSpan;
}

interface GuardClosureCapture {
  readonly inputs: Map<string, RouteSourceModule>;
  readonly edges: Set<ModuleResolutionEdge>;
  inconsistent: boolean;
}

interface PendingGuardPlan {
  readonly artifact: RouteGuardArtifact;
  readonly references: readonly GuardGlobalReference[];
  readonly capture: GuardClosureCapture;
}

interface IssuedGuardAnalysis {
  readonly resolver: ModuleResolver;
  readonly inputs: readonly (RouteSourceModule & { readonly authored: boolean })[];
  readonly edges: ReadonlySet<ModuleResolutionEdge>;
  readonly fingerprint: string;
  readonly verifySdk?: () => boolean;
}

const pendingGuardPlans = new WeakMap<RouteModulePlan, PendingGuardPlan>();
const checkedGuardPlans = new WeakMap<RouteAnalysisResult, PendingGuardPlan>();
const issuedGuardAnalyses = new WeakMap<RouteAnalysisResult, IssuedGuardAnalysis>();

/** @internal Discover route facts without granting a pending guard an executable closure. */
export function planRouteModule(source: string, options: RouteAnalysisOptions): RouteModulePlan {
  const references: GuardGlobalReference[] = [];
  const capture: GuardClosureCapture = {
    inputs: new Map(),
    edges: new Set(),
    inconsistent: false,
  };
  const { artifact, ...analysis } = analyzeRouteModuleInternal(
    source,
    options,
    references,
    capture,
  );
  const plan = Object.freeze({
    analysis: Object.freeze(analysis),
    hasGuard: artifact !== undefined,
    needsGlobalProof: references.length > 0 && artifact !== undefined,
  });

  if (artifact) pendingGuardPlans.set(plan, { artifact, references, capture });

  return plan;
}

/** @internal Check every exact global occurrence before retaining a provisional closure. */
export async function checkRouteModulePlan(
  plan: RouteModulePlan,
  prove: (reference: GuardGlobalReference) => Promise<boolean>,
): Promise<RouteAnalysisResult> {
  const pending = pendingGuardPlans.get(plan);

  if (!pending) return plan.analysis;

  const unresolved: RouteDiagnostic[] = [];

  for (const reference of pending.references) {
    if (!(await prove(reference)))
      unresolved.push(
        routeDiagnostic(
          "HES-ROUTE-UNRESOLVED",
          "Route guard reference " + reference.name + " cannot be proven client-eligible.",
          reference.span,
          reference.filename,
        ),
      );
  }

  if (unresolved.length > 0)
    return { ...plan.analysis, diagnostics: [...plan.analysis.diagnostics, ...unresolved] };

  const result = Object.freeze({ ...plan.analysis, artifact: pending.artifact });

  checkedGuardPlans.set(result, pending);

  return result;
}

/** @internal Retain the closures checked by the live Program owner. */
export function issueCheckedRouteGuardAnalyses(
  results: Iterable<RouteAnalysisResult>,
  modules: readonly RouteSourceModule[],
  resolver: ModuleResolver,
  verifySdk: (() => boolean) | undefined,
): void {
  const population = guardSourcePopulation(modules, resolver);
  const issued = new Map<RouteAnalysisResult, IssuedGuardAnalysis>();
  let needsSdk = false;

  for (const result of results) {
    const pending = checkedGuardPlans.get(result);

    if (!pending) continue;

    const inputs = [...pending.capture.inputs.values()].map((item) => ({
      ...item,
      authored: population.authored?.has(guardSourceKey(item.filename, resolver)) === true,
    }));
    const origin: IssuedGuardAnalysis = {
      resolver,
      inputs,
      edges: pending.capture.edges,
      fingerprint: routeGuardFingerprint(result),
      ...(pending.references.length && verifySdk ? { verifySdk } : {}),
    };

    if (
      pending.capture.inconsistent ||
      !inputs.some((item) => key(item.filename) === key(result.filename) && item.authored) ||
      pending.artifact.modules.some(
        (module) => !pending.capture.inputs.has(key(module.filename)),
      ) ||
      ![...pending.capture.edges].every((edge) => population.edges.has(edge)) ||
      !guardSourcesAgree(origin, population, resolver)
    )
      throw new Error(
        "The checked route guard lost its exact source or resolver evidence: " + result.filename,
      );

    needsSdk ||= pending.references.length > 0;
    issued.set(result, origin);
  }

  if (needsSdk && !verifySdk?.())
    throw new Error("The checked route guard SDK or default library changed before issuance.");

  for (const [result, origin] of issued) issuedGuardAnalyses.set(result, origin);
}

/** @internal Admit only guards still bound to the publication inputs. */
export function readIssuedRouteGuardAnalyses(
  results: Iterable<RouteAnalysisResult>,
  modules: readonly RouteSourceModule[],
  resolution: ModuleResolver,
): ReadonlyMap<string, RouteAnalysisResult> {
  const admitted = new Map<string, RouteAnalysisResult>();
  const sdkChecks = new Map<() => boolean, boolean>();
  let population: ReturnType<typeof guardSourcePopulation> | undefined;

  for (const result of results) {
    const origin = issuedGuardAnalyses.get(result);

    if (!origin || !resolution.preservesGeneratedForkOf(origin.resolver)) continue;

    const selected = (population ??= guardSourcePopulation(modules, resolution));

    if (
      origin.fingerprint !== routeGuardFingerprint(result) ||
      ![...origin.edges].every((edge) => selected.edges.has(edge)) ||
      !guardSourcesAgree(origin, selected, resolution)
    )
      continue;

    if (origin.verifySdk) {
      if (!sdkChecks.has(origin.verifySdk)) sdkChecks.set(origin.verifySdk, origin.verifySdk());
      if (!sdkChecks.get(origin.verifySdk)) continue;
    }

    admitted.set(key(result.filename), result);
  }

  return admitted;
}

function guardSourceKey(filename: string, resolver: ModuleResolver): string {
  return key(resolver.capturedPathIdentity(filename)?.canonicalPath ?? filename);
}

function guardSourcePopulation(modules: readonly RouteSourceModule[], resolver: ModuleResolver) {
  const collect = (
    sources: readonly RouteSourceModule[],
  ): ReadonlyMap<string, string> | undefined => {
    const byPath = new Map<string, string>();

    for (const item of sources) {
      const filename = guardSourceKey(item.filename, resolver);
      const previous = byPath.get(filename);

      if (previous !== undefined && previous !== item.source) return undefined;
      byPath.set(filename, item.source);
    }

    return byPath;
  };

  return {
    authored: collect(modules),
    captured: collect(resolver.capturedSources),
    edges: new Set(resolver.capturedEdges),
  };
}

function guardSourcesAgree(
  origin: IssuedGuardAnalysis,
  population: ReturnType<typeof guardSourcePopulation>,
  resolution: ModuleResolver,
): boolean {
  const { authored, captured } = population;

  if (!authored || !captured) return false;

  return origin.inputs.every((item) => {
    const filename = guardSourceKey(item.filename, resolution);
    const callerSource = authored.get(filename);

    return (
      captured.get(filename) === item.source &&
      (callerSource === item.source || (!item.authored && callerSource === undefined))
    );
  });
}

function routeGuardFingerprint(result: RouteAnalysisResult): string {
  return JSON.stringify([
    result.artifact,
    result.renderPolicy,
    result.requestMembers,
    result.headerProjection,
    result.tagProjection,
    result.entries,
    result.inputs,
  ]);
}

/**
 * Inspect a +route.ts source without evaluating it. Only the referenced guard binding and the
 * declarations it reaches are returned; route render constraints are retained as literal sourced
 * facts, while the route object, loaders, headers, and unrelated module side effects never enter
 * the artifact. A route declaration without `guard` is valid and returns no artifact; an unproven
 * or forbidden guard dependency returns an error diagnostic instead. Route shape diagnostics and
 * whole import/re-export dependency diagnostics use authored Oxc AST spans; other canonical
 * dependency diagnostics use the normalized-source map. The selected module body is executable
 * closure data; its retained source/map sidecar is kept separately for later generated-module map
 * composition.
 */
export function analyzeRouteModule(
  source: string,
  options: RouteAnalysisOptions = {},
): RouteAnalysisResult {
  return analyzeRouteModuleInternal(source, options);
}

function analyzeRouteModuleInternal(
  source: string,
  options: RouteAnalysisOptions,
  references?: GuardGlobalReference[],
  capture?: GuardClosureCapture,
): RouteAnalysisResult {
  const filename = options.filename ?? "+route.ts";
  const sources = new SourceTable(source, filename, options.modules, options.resolution, capture);
  const root = sources.load(filename);

  if (!root)
    return failedRouteResult(filename, [
      {
        code: "HES-ROUTE-SOURCE",
        severity: "error",
        message: "Route source is not present in the immutable module snapshot.",
        span: { start: 0, end: source.length },
        filename,
      },
    ]);

  const diagnostics: RouteDiagnostic[] =
    root.module.body.length === 0
      ? root.module.diagnostics.map((item) =>
          toRouteDiagnostic(root.filename, mapDiagnostic(item, root.mapOffset)),
        )
      : [];
  const routeImportIds = new Set<string>();

  for (const statement of root.module.body) {
    if (statement.kind !== "import" || statement.source !== "hesperia/routing") continue;

    for (const specifier of statement.specifiers)
      if (specifier.kind === "named" && specifier.imported === "route" && specifier.bindingId)
        routeImportIds.add(specifier.bindingId);
  }

  const routeExpression = defaultExpression(root.module);
  const routeCall = routeExpression && isCall(routeExpression) ? routeExpression : null;

  if (!routeCall || !isIdentifier(routeCall.callee) || !routeCall.callee.referenceId) {
    diagnostics.push(
      routeDiagnostic(
        "HES-ROUTE-SHAPE",
        "A route file must default-export route(...).",
        authoredRouteSpan(root, "route") ??
          authoredSpan(root, routeExpression?.span ?? moduleSpan(root.module)),
        root.filename,
      ),
    );

    return resultWithDiagnostics(root, diagnostics);
  }

  if (!routeImportIds.has(routeCall.callee.referenceId)) {
    diagnostics.push(
      routeDiagnostic(
        "HES-ROUTE-FACTORY",
        "The default route declaration must call the route factory imported from hesperia/routing.",
        authoredRouteSpan(root, "callee") ?? authoredSpan(root, routeCall.callee.span),
        root.filename,
      ),
    );

    return resultWithDiagnostics(root, diagnostics);
  }

  const configuration = routeCall.arguments[0];

  if (
    !configuration ||
    configuration.kind === "spread" ||
    configuration.kind !== "object" ||
    routeCall.arguments.length !== 1
  ) {
    diagnostics.push(
      routeDiagnostic(
        "HES-ROUTE-SHAPE",
        "route(...) requires one object configuration argument.",
        authoredRouteSpan(root, "route") ?? authoredSpan(root, routeCall.span),
        root.filename,
      ),
    );

    return resultWithDiagnostics(root, diagnostics);
  }

  if (
    configuration.properties.some((property) => property.kind === "spread" || property.computed)
  ) {
    diagnostics.push(
      routeDiagnostic(
        "HES-ROUTE-SHAPE",
        "The route configuration must use statically inspectable literal property names; spreads and computed properties are not allowed.",
        authoredRouteSpan(root, "config") ?? authoredSpan(root, configuration.span),
        root.filename,
      ),
    );

    return resultWithDiagnostics(root, diagnostics);
  }

  const occurrences = { load: 0, headers: 0, entries: 0, inputs: 0 };
  const declarations: RouteRequestMembers["declarations"][number][] = [];

  for (const property of configuration.properties) {
    if (property.kind !== "property" || (property.key !== "load" && property.key !== "headers"))
      continue;

    const field = property.key;
    const occurrence = occurrences[field]++;

    declarations.push({
      field,
      filename: root.filename,
      span:
        authoredRouteSpan(root, "configuration-member", field, occurrence) ??
        authoredSpan(root, property.span),
    });
  }

  const requestMembers: RouteRequestMembers = { version: 1, declarations };
  const entriesProjection: RouteEntriesProjectionV1 = Object.freeze({
    version: 1,
    declarations: Object.freeze(
      configuration.properties.flatMap((property) => {
        if (property.kind !== "property" || property.computed || property.key !== "entries")
          return [];

        const span =
          authoredRouteSpan(root, "configuration-member", "entries", occurrences.entries++) ??
          authoredSpan(root, property.span);

        return [Object.freeze({ filename: root.filename, span: Object.freeze(span) })];
      }),
    ),
  });
  const inputsProjection: RouteInputsProjectionV1 = Object.freeze({
    version: 1,
    declarations: Object.freeze(
      configuration.properties.flatMap((property) => {
        if (property.kind !== "property" || property.computed || property.key !== "inputs")
          return [];

        const span =
          authoredRouteSpan(root, "configuration-member", "inputs", occurrences.inputs++) ??
          authoredSpan(root, property.span);

        return [Object.freeze({ filename: root.filename, span: Object.freeze(span) })];
      }),
    ),
  });
  const headerProjection = extractRouteHeaderProjection(
    root,
    configuration,
    declarations.filter((declaration) => declaration.field === "headers"),
  );
  const tagProjection = extractRouteTagProjection(root, configuration);
  const duplicateInputs = inputsProjection.declarations[1];

  if (duplicateInputs)
    diagnostics.push(
      routeDiagnostic(
        "HES-ROUTE-INPUTS",
        "The route configuration may declare inputs only once.",
        duplicateInputs.span,
        duplicateInputs.filename,
      ),
    );

  const renderExtraction = extractRouteRenderPolicy(root, configuration);

  diagnostics.push(...renderExtraction.diagnostics);

  if (renderExtraction.diagnostics.length > 0 || duplicateInputs)
    return resultWithDiagnostics(
      root,
      diagnostics,
      undefined,
      requestMembers,
      headerProjection,
      entriesProjection,
      inputsProjection,
      tagProjection,
    );

  const renderPolicy = renderExtraction.policy;

  const guardProperty = configuration.properties.find(
    (property) => property.kind === "property" && !property.computed && property.key === "guard",
  );

  if (!guardProperty || guardProperty.kind !== "property")
    return resultWithDiagnostics(
      root,
      diagnostics,
      renderPolicy,
      requestMembers,
      headerProjection,
      entriesProjection,
      inputsProjection,
      tagProjection,
    );

  if (!isIdentifier(guardProperty.value)) {
    diagnostics.push(
      routeDiagnostic(
        "HES-ROUTE-GUARD",
        "The route guard must be a binding referenced by identifier; inline functions are not allowed.",
        authoredRouteSpan(root, "guard") ?? authoredSpan(root, guardProperty.value.span),
        root.filename,
      ),
    );

    return resultWithDiagnostics(
      root,
      diagnostics,
      renderPolicy,
      requestMembers,
      headerProjection,
      entriesProjection,
      inputsProjection,
      tagProjection,
    );
  }

  const guardId = guardProperty.value.referenceId;

  if (!guardId) {
    diagnostics.push(
      routeDiagnostic(
        "HES-ROUTE-GUARD",
        "The route guard reference could not be resolved.",
        authoredRouteSpan(root, "guard") ?? authoredSpan(root, guardProperty.value.span),
        root.filename,
      ),
    );

    return resultWithDiagnostics(
      root,
      diagnostics,
      renderPolicy,
      requestMembers,
      headerProjection,
      entriesProjection,
      inputsProjection,
      tagProjection,
    );
  }

  const analysis = new ClosureAnalysis(sources, diagnostics, false, references);
  const entry = analysis.add(root, guardId, guardProperty.value.name);

  diagnostics.push(...analysis.relevantDiagnostics());

  if (!entry || diagnostics.some((item) => item.severity === "error"))
    return resultWithDiagnostics(
      root,
      diagnostics,
      renderPolicy,
      requestMembers,
      headerProjection,
      entriesProjection,
      inputsProjection,
      tagProjection,
    );

  const artifact = analysis.artifact(entry);

  capture?.inputs.set(key(root.filename), { filename: root.filename, source: root.source });
  return {
    ...resultWithDiagnostics(
      root,
      diagnostics,
      renderPolicy,
      requestMembers,
      headerProjection,
      entriesProjection,
      inputsProjection,
      tagProjection,
    ),
    artifact,
  };
}

function extractRouteTagProjection(
  root: ModuleInfo,
  configuration: Extract<CanonicalExpression, { kind: "object" }>,
): RouteTagProjectionV1 {
  const unproved = () => Object.freeze({ version: 1 as const, kind: "unproved" as const });

  if (
    root.module.diagnostics.some(
      (diagnostic) =>
        diagnostic.span !== undefined && overlaps(diagnostic.span, configuration.span),
    ) ||
    configuration.properties.some(
      (property) =>
        property.kind === "property" &&
        !property.computed &&
        property.key === "__proto__" &&
        property.propertyKind === undefined &&
        property.method !== true &&
        !property.shorthand,
    )
  )
    return unproved();

  const declarations = configuration.properties.filter(
    (property): property is CanonicalKeyedProperty =>
      property.kind === "property" && !property.computed && property.key === "tags",
  );

  if (declarations.length === 0) return Object.freeze({ version: 1, kind: "none" });

  const declaration = declarations[0];

  if (
    declarations.length !== 1 ||
    !declaration ||
    declaration.propertyKind !== undefined ||
    declaration.method === true ||
    declaration.shorthand ||
    declaration.value.kind !== "array"
  )
    return unproved();

  const tags = new Set<string>();

  for (const element of declaration.value.elements) {
    if (!element) return unproved();
    let value: unknown;

    if (element.kind === "literal") value = element.value;
    else if (element.kind === "identifier" && element.referenceId) {
      const binding = root.bindings.get(element.referenceId);
      const initializer = binding?.declaration?.initializer;

      if (
        !binding ||
        binding.statement.kind !== "variable" ||
        binding.statement.declarationKind !== "const" ||
        binding.statement.span.end > configuration.span.start ||
        binding.declaration?.pattern.kind !== "identifier" ||
        !initializer ||
        initializer.kind !== "literal"
      )
        return unproved();

      value = initializer.value;
    } else return unproved();

    if (typeof value !== "string" || !value) return unproved();
    tags.add(value);
  }

  return Object.freeze({ version: 1, kind: "literal", tags: Object.freeze([...tags]) });
}

function extractRouteHeaderProjection(
  root: ModuleInfo,
  configuration: Extract<CanonicalExpression, { kind: "object" }>,
  declarations: readonly RouteRequestMembers["declarations"][number][],
): RouteHeaderProjectionV1 {
  const declarationRefs = Object.freeze(
    declarations.map((declaration) =>
      sourcedRouteHeaderDeclaration(declaration.filename, declaration.span),
    ),
  );
  const prototypeSetter = configuration.properties.find(
    (property): property is CanonicalKeyedProperty =>
      property.kind === "property" &&
      !property.computed &&
      property.key === "__proto__" &&
      property.propertyKind === undefined &&
      property.method !== true &&
      !property.shorthand,
  );
  const configurationHasDiagnostics = root.module.diagnostics.some(
    (diagnostic) => diagnostic.span !== undefined && overlaps(diagnostic.span, configuration.span),
  );

  if (declarations.length === 0) {
    if (!prototypeSetter && !configurationHasDiagnostics)
      return Object.freeze({ version: 1, kind: "none" });

    const sourceSpan = prototypeSetter
      ? authoredSpan(root, prototypeSetter.span)
      : authoredSpan(root, configuration.span);
    const sourceRefs = Object.freeze([sourcedRouteHeaderDeclaration(root.filename, sourceSpan)]);

    return Object.freeze({ version: 1, kind: "unproved", declarations: sourceRefs });
  }

  if (declarations.length !== 1)
    return Object.freeze({ version: 1, kind: "unproved", declarations: declarationRefs });

  const headerProperties = configuration.properties.filter(
    (property): property is CanonicalKeyedProperty =>
      property.kind === "property" && !property.computed && property.key === "headers",
  );
  const headerProperty = headerProperties[0];

  if (
    headerProperties.length !== 1 ||
    !headerProperty ||
    headerProperty.propertyKind !== undefined ||
    headerProperty.method === true ||
    headerProperty.shorthand ||
    headerProperty.value.kind !== "object"
  )
    return Object.freeze({ version: 1, kind: "unproved", declarations: declarationRefs });

  if (
    root.module.diagnostics.some(
      (diagnostic) =>
        diagnostic.span !== undefined && overlaps(diagnostic.span, headerProperty.value.span),
    )
  )
    return Object.freeze({ version: 1, kind: "unproved", declarations: declarationRefs });

  const entries: (readonly [name: string, value: string])[] = [];
  const names = new Set<string>();

  for (const property of headerProperty.value.properties) {
    if (
      property.kind !== "property" ||
      property.computed ||
      typeof property.key !== "string" ||
      property.key === "__proto__" ||
      property.propertyKind !== undefined ||
      property.method === true ||
      property.shorthand ||
      property.value.kind !== "literal" ||
      typeof property.value.value !== "string"
    )
      return Object.freeze({ version: 1, kind: "unproved", declarations: declarationRefs });

    if (names.has(property.key))
      return Object.freeze({ version: 1, kind: "unproved", declarations: declarationRefs });

    names.add(property.key);
    entries.push(Object.freeze([property.key, property.value.value] as const));
  }

  return Object.freeze({
    version: 1,
    kind: "literal",
    declaration: declarationRefs[0]!,
    entries: Object.freeze(entries),
  });
}

function sourcedRouteHeaderDeclaration(
  filename: string,
  span: SourceSpan,
): SourcedRouteHeaderDeclaration {
  const frozenSpan = Object.freeze({ start: span.start, end: span.end });

  return Object.freeze({
    source: `${filename}:${frozenSpan.start}-${frozenSpan.end}`,
    filename,
    span: frozenSpan,
  });
}

function extractRouteRenderPolicy(
  root: ModuleInfo,
  configuration: Extract<CanonicalExpression, { kind: "object" }>,
): {
  readonly policy?: SourcedRouteRenderPolicy;
  readonly diagnostics: readonly RouteDiagnostic[];
} {
  const diagnostics: RouteDiagnostic[] = [];
  const renderProperties = configuration.properties.filter(
    (property): property is CanonicalKeyedProperty =>
      property.kind === "property" &&
      !property.computed &&
      typeof property.key === "string" &&
      property.key === "render",
  );

  if (renderProperties.length === 0) return { diagnostics };

  if (renderProperties.length > 1) {
    const duplicate = renderProperties[1]!;

    diagnostics.push(
      routeDiagnostic(
        "HES-ROUTE-RENDER",
        "The route configuration may declare render only once.",
        authoredSpan(root, duplicate.span),
        root.filename,
      ),
    );

    return { diagnostics };
  }

  const renderProperty = renderProperties[0]!;
  const renderValueSpan =
    authoredRouteSpan(root, "render") ?? authoredSpan(root, renderProperty.value.span);

  if (renderProperty.propertyKind || renderProperty.method) {
    diagnostics.push(
      routeDiagnostic(
        "HES-ROUTE-RENDER",
        "The route render policy must be an ordinary object property.",
        authoredSpan(root, renderProperty.span),
        root.filename,
      ),
    );

    return { diagnostics };
  }

  if (renderProperty.value.kind !== "object") {
    diagnostics.push(
      routeDiagnostic(
        "HES-ROUTE-RENDER",
        "The route render policy must be a static object literal.",
        renderValueSpan,
        root.filename,
      ),
    );

    return { diagnostics };
  }

  const fields: Partial<Record<RouteRenderField, SourcedRouteRenderConstraint>> = {};
  const seen = new Set<string>();
  const allowedFields = new Set<RouteRenderField>([
    "clientRender",
    "ssr",
    "stream",
    "ssg",
    "hydration",
  ]);

  for (const property of renderProperty.value.properties) {
    if (property.kind === "spread") {
      diagnostics.push(
        routeDiagnostic(
          "HES-ROUTE-RENDER",
          "Route render policies cannot contain spreads.",
          authoredSpan(root, property.span),
          root.filename,
        ),
      );

      continue;
    }

    if (property.computed || typeof property.key !== "string") {
      diagnostics.push(
        routeDiagnostic(
          "HES-ROUTE-RENDER",
          "Route render policies require statically named fields.",
          authoredSpan(root, property.span),
          root.filename,
        ),
      );

      continue;
    }

    if (seen.has(property.key)) {
      diagnostics.push(
        routeDiagnostic(
          "HES-ROUTE-RENDER",
          `Route render field ${property.key} may be declared only once.`,
          authoredSpan(root, property.span),
          root.filename,
        ),
      );

      continue;
    }

    seen.add(property.key);

    if (!allowedFields.has(property.key as RouteRenderField)) {
      diagnostics.push(
        routeDiagnostic(
          "HES-ROUTE-RENDER",
          `Unknown route render field ${property.key}.`,
          authoredSpan(root, property.span),
          root.filename,
        ),
      );

      continue;
    }

    if (property.propertyKind || property.method) {
      diagnostics.push(
        routeDiagnostic(
          "HES-ROUTE-RENDER",
          `Route render field ${property.key} must be an ordinary object property.`,
          authoredSpan(root, property.span),
          root.filename,
        ),
      );

      continue;
    }

    if (
      property.value.kind !== "literal" ||
      typeof property.value.value !== "string" ||
      !["required", "optional", "forbidden"].includes(property.value.value)
    ) {
      diagnostics.push(
        routeDiagnostic(
          "HES-ROUTE-RENDER",
          `Route render field ${property.key} must be the literal required, optional, or forbidden.`,
          authoredRouteSpan(root, "render-field", property.key) ??
            authoredSpan(root, property.value.span),
          root.filename,
        ),
      );

      continue;
    }

    const field = property.key as RouteRenderField;
    const span =
      authoredRouteSpan(root, "render-field", field) ?? authoredSpan(root, property.value.span);

    fields[field] = {
      value: property.value.value as RouteRenderConstraintValue,
      source: `${root.filename}:${span.start}-${span.end}`,
      filename: root.filename,
      span,
    };
  }

  return diagnostics.length > 0 ? { diagnostics } : { diagnostics, policy: fields };
}

/**
 * Select checker-resolved top-level bindings and their shared used dependencies.
 *
 * @internal The Elysia project analyzer uses this service for its configured
 * effects declarations. The caller resolves import/export aliases through the
 * retained checker before supplying the declaration's local name and filename.
 * Inline selectors may instead provide their exact authored function span and a
 * private binding name. Their existing canonical function node is reused, so
 * unrelated declarations in the containing effects array are not selected.
 * This extracts canonical declarations without evaluating a module; it does not
 * prove browser eligibility. The selected closure must pass browser-capability
 * analysis before its code or maps are published. Unlike route guards, global
 * references are left to that capability analysis.
 */
export function extractBindingClosure(
  modules: readonly RouteSourceModule[],
  bindings: readonly {
    readonly filename: string;
    readonly name: string;
    readonly expressionSpan?: SourceSpan;
  }[],
  options: Pick<RouteAnalysisOptions, "resolution"> = {},
): Pick<RouteAnalysisResult, "diagnostics" | "artifact"> & {
  readonly entries?: readonly RouteGuardArtifact["entry"][];
} {
  const first = bindings[0];
  const source = first && modules.find((item) => key(item.filename) === key(first.filename));

  if (!first || !source)
    return {
      diagnostics: [
        routeDiagnostic(
          "HES-BINDING-SOURCE",
          "The selected binding is absent from the immutable module snapshot.",
          { start: 0, end: 0 },
          first?.filename ?? "",
        ),
      ],
    };

  const sources = new SourceTable(source.source, source.filename, modules, options.resolution);
  const diagnostics: RouteDiagnostic[] = [];
  const analysis = new ClosureAnalysis(sources, diagnostics, true);
  const entries: {
    readonly module: ModuleInfo;
    readonly bindingId: string;
    readonly name: string;
  }[] = [];

  for (const selected of bindings) {
    const root = selected.expressionSpan
      ? sources.selectFunctionExpression(selected.filename, selected.name, selected.expressionSpan)
      : sources.load(selected.filename);
    const binding =
      root &&
      [...root.bindings].find(([, entry]) =>
        entry.specifier
          ? entry.specifier.local === selected.name
          : entry.declaration
            ? entry.declaration.pattern.kind === "identifier" &&
              entry.declaration.pattern.name === selected.name
            : (entry.statement.kind === "function" || entry.statement.kind === "class") &&
              entry.statement.name === selected.name,
      );

    if (!root || !binding) {
      diagnostics.push(
        routeDiagnostic(
          "HES-BINDING-RESOLVE",
          `The selected top-level binding ${selected.name} could not be resolved.`,
          { start: 0, end: root?.source.length ?? 0 },
          selected.filename,
        ),
      );

      continue;
    }

    const entry = analysis.add(root, binding[0], selected.name);

    if (entry) entries.push(entry);
  }

  diagnostics.push(...analysis.relevantDiagnostics());

  if (entries.length !== bindings.length || diagnostics.some((item) => item.severity === "error"))
    return { diagnostics };

  return {
    diagnostics,
    artifact: analysis.artifact(entries[0]!),
    entries: entries.map(({ module, bindingId, name }) => ({
      filename: module.filename,
      bindingId,
      name,
    })),
  };
}

class SourceTable {
  readonly #sources = new Map<string, RouteSourceModule>();
  readonly #snapshots = new Map<string, ModuleInfo>();
  readonly #resolution?: ModuleResolver;
  readonly #guardCapture?: GuardClosureCapture;

  constructor(
    source: string,
    filename: string,
    modules: readonly RouteSourceModule[] | undefined,
    resolution: ModuleResolver | undefined,
    capture?: GuardClosureCapture,
  ) {
    this.#resolution = resolution;
    this.#guardCapture = capture;

    this.add({ filename, source });

    for (const item of modules ?? []) this.add(item);
  }

  add(item: RouteSourceModule): void {
    this.#sources.set(key(item.filename), item);

    this.#sources.set(key(resolvePath(item.filename)), item);
  }

  load(filename: string): ModuleInfo | undefined {
    const source = this.#sources.get(key(filename));

    if (!source) return undefined;

    const sourceKey = key(source.filename);
    const existing = this.#snapshots.get(sourceKey);

    if (existing) return existing;

    const parsed = parseModule(source.source, source.filename);
    const snapshot: ModuleSnapshot = {
      filename: source.filename,
      source: source.source,
      module: parsed.module,
      debug: parsed.debug,
      mapOffset: parsed.mapOffset,
      normalizedSource: parsed.normalizedSource,
      normalizedMap: parsed.normalizedMap,
    };
    const bindings = new Map<string, BindingEntry>();
    const imports = new Map<string, CanonicalImportSpecifier>();
    const exports = new Map<string, string>();
    const reexports = new Map<string, ReExportBinding>();

    for (const statement of parsed.module.body)
      indexStatement(statement, snapshot, bindings, imports, exports, reexports);

    const info: ModuleInfo = {
      ...snapshot,
      bindings,
      imports,
      exports,
      reexports,
      constants: collectFiniteImportConstants(parsed.module),
    };

    this.#snapshots.set(sourceKey, info);

    return info;
  }

  selectFunctionExpression(
    filename: string,
    name: string,
    span: SourceSpan,
  ): ModuleInfo | undefined {
    const module = this.load(filename);

    if (!module) return undefined;

    const authored = parseSync(module.filename, module.source, {
      lang: module.filename.endsWith(".tsx") ? "tsx" : "ts",
      astType: "js",
      range: true,
      sourceType: "module",
    });

    if (authored.errors.some((item) => item.severity === "Error")) return undefined;

    const authoredFunctions: unknown[] = [];

    collectMatchingFunctions(
      authored.program,
      (node) =>
        (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression") &&
        node.start === span.start &&
        node.end === span.end,
      authoredFunctions,
    );

    if (authoredFunctions.length !== 1) return undefined;

    const matches: unknown[] = [];

    collectMatchingFunctions(
      module.module.body,
      (node) => {
        if (node.kind !== "arrow" && node.kind !== "function-expression") return false;

        const expression = node as unknown as CanonicalExpression;
        // Type erasure and printed parentheses can leave function boundaries between mappings.
        // The exact authored function and unique match disambiguate those mapping segments.
        const startLower = module.mapOffset(expression.span.start);
        const startUpper = module.mapOffset(expression.span.start, LEAST_UPPER_BOUND);
        const endLower = module.mapOffset(expression.span.end);
        const endUpper = module.mapOffset(expression.span.end, LEAST_UPPER_BOUND);

        return (
          (startLower === span.start ||
            (startLower < span.start && startUpper > span.start && startUpper < span.end)) &&
          (endLower === span.end ||
            (endLower > span.start && endLower < span.end && endUpper >= span.end))
        );
      },
      matches,
    );

    if (matches.length !== 1) return undefined;

    const expression = matches[0] as Extract<
      CanonicalExpression,
      { kind: "arrow" | "function-expression" }
    >;

    for (const entry of module.bindings.values()) {
      if (
        entry.specifier?.local === name ||
        (entry.declaration?.pattern.kind === "identifier" &&
          entry.declaration.pattern.name === name) ||
        ((entry.statement.kind === "function" || entry.statement.kind === "class") &&
          entry.statement.name === name)
      )
        return undefined;
    }

    let index = 0;

    while (module.bindings.has(`m/b${index}`)) index++;

    const statement: Extract<CanonicalStatement, { kind: "variable" }> = {
      kind: "variable",
      declarationKind: "const",
      declarations: [
        {
          pattern: { kind: "identifier", name, bindingId: `m/b${index}`, span: expression.span },
          initializer: expression,
          span: expression.span,
        },
      ],
      span: expression.span,
    };
    const bindings = new Map(module.bindings);
    const selected: ModuleInfo = {
      ...module,
      module: { ...module.module, body: [...module.module.body, statement] },
      bindings,
    };

    indexStatement(statement, selected, bindings, new Map(), new Map(), new Map());

    this.#snapshots.set(key(module.filename), selected);

    return selected;
  }

  get usesResolution(): boolean {
    return this.#resolution !== undefined;
  }

  resolveImport(
    from: string,
    specifier: string,
  ): { readonly module?: ModuleInfo; readonly failure?: ModuleResolutionFailure } {
    if (this.#resolution) {
      const result = this.#resolution.resolve(from, specifier);

      if (result.kind === "failure") return { failure: result };

      const existing = this.#sources.get(key(result.filename));
      const item = existing ?? { filename: result.filename, source: result.source };

      if (!existing) this.add(item);

      if (this.#guardCapture) {
        const edge = this.#resolution.capturedRequestEdge(from, specifier);

        if (edge) this.#guardCapture.edges.add(edge);
        if (!edge || result.source !== item.source) this.#guardCapture.inconsistent = true;

        this.#guardCapture.inputs.set(key(item.filename), item);
      }

      return { module: this.load(item.filename) };
    }

    if (!specifier.startsWith(".")) return {};

    const base = resolvePath(dirname(from), specifier);
    const candidates = [base, ...extensions(base), ...extensions(join(base, "index"))];

    for (const candidate of candidates) {
      const loaded = this.load(candidate);

      if (loaded) return { module: loaded };
    }

    return {};
  }
}

function collectMatchingFunctions(
  value: unknown,
  matches: (node: Record<string, unknown>) => boolean,
  result: unknown[],
): void {
  if (!value || typeof value !== "object") return;

  if (Array.isArray(value)) {
    for (const child of value) collectMatchingFunctions(child, matches, result);

    return;
  }

  if (matches(value as Record<string, unknown>)) result.push(value);

  for (const child of Object.values(value)) collectMatchingFunctions(child, matches, result);
}

class ClosureAnalysis {
  readonly #sources: SourceTable;
  readonly #diagnostics: RouteDiagnostic[];
  readonly #bindingClosure: boolean;
  readonly #globalReferences: GuardGlobalReference[] | undefined;
  readonly #selected = new Map<string, Set<string>>();
  readonly #selectedExports = new Map<string, SelectedExportList>();
  readonly #entries = new Map<string, BindingEntry>();
  readonly #queued = new Set<string>();
  readonly #queue: PendingBinding[] = [];
  readonly #reported = new Set<string>();
  readonly #completeModules = new Map<string, ModuleInfo>();
  readonly #dynamicBindingDependencies = new Map<
    string,
    {
      readonly module: ModuleInfo;
      readonly dependency: ModuleInfo;
      readonly source: string;
      readonly span: SourceSpan;
    }
  >();

  constructor(
    sources: SourceTable,
    diagnostics: RouteDiagnostic[],
    bindingClosure = false,
    globalReferences?: GuardGlobalReference[],
  ) {
    this.#sources = sources;
    this.#diagnostics = diagnostics;
    this.#bindingClosure = bindingClosure;
    this.#globalReferences = globalReferences;
  }

  add(
    module: ModuleInfo,
    bindingId: string,
    name: string,
  ): { module: ModuleInfo; bindingId: string; name: string } | undefined {
    this.enqueue(module, bindingId);

    while (this.#queue.length) {
      const pending = this.#queue.shift()!;
      const current = this.#sources.load(pending.filename);

      if (!current) {
        this.error(
          module,
          "HES-ROUTE-RESOLVE",
          "A route guard dependency is not present in the immutable module snapshot.",
          { start: 0, end: 0 },
        );

        continue;
      }

      const entry = current.bindings.get(pending.bindingId);

      if (!entry) {
        this.error(
          current,
          "HES-ROUTE-RESOLVE",
          `Could not resolve guard binding ${pending.bindingId}.`,
          { start: 0, end: 0 },
        );

        continue;
      }

      this.#entries.set(bindingKey(current, pending.bindingId), entry);

      if (entry.specifier) {
        this.resolveImport(current, entry.specifier);

        continue;
      }

      const references: Reference[] = [];

      if (entry.declaration) {
        collectPatternReferences(entry.declaration.pattern, references);

        if (entry.declaration.initializer) collectValue(entry.declaration.initializer, references);
      } else collectStatementReferences(entry.statement, references);

      for (const reference of references) this.resolveReference(current, reference);
    }

    if (this.#diagnostics.some((item) => item.severity === "error")) return undefined;

    return { module, bindingId, name };
  }

  relevantDiagnostics(): readonly RouteDiagnostic[] {
    for (const { module, dependency, source, span } of this.#dynamicBindingDependencies.values()) {
      const selected = this.#selectedExports.get(key(dependency.filename))?.names;
      const exports = [...dependency.exports.keys(), ...dependency.reexports.keys()];

      if (
        exports.length > 0 &&
        exports.every((name) => selected?.has(name)) &&
        !dependency.module.body.some((statement) => statement.kind === "export-all")
      )
        continue;

      this.error(
        module,
        "HES-ROUTE-UNRESOLVED",
        `The browser binding closure cannot establish the used exported bindings of dynamic dependency ${source}; its complete module will not be published.`,
        span,
      );
    }

    const diagnostics: RouteDiagnostic[] = [];

    for (const module of this.#completeModules.values())
      for (const diagnostic of module.module.diagnostics)
        diagnostics.push(
          toRouteDiagnostic(module.filename, mapDiagnostic(diagnostic, module.mapOffset)),
        );

    for (const entry of this.#entries.values()) {
      const selectedSpan = entry.declaration?.span ?? entry.statement.span;

      for (const item of entry.module.module.diagnostics) {
        if (!item.span || overlaps(item.span, selectedSpan))
          diagnostics.push(
            toRouteDiagnostic(
              entry.module.filename,
              item.span ? { ...item, span: authoredSpan(entry.module, item.span) } : item,
            ),
          );
      }
    }

    return diagnostics;
  }

  artifact(entry: { module: ModuleInfo; bindingId: string; name: string }): RouteGuardArtifact {
    const modules: RouteGuardModule[] = [];
    const infos = new Map<string, ModuleInfo>(this.#completeModules);

    for (const pending of this.#entries.keys()) {
      const filename = pending.slice(0, pending.lastIndexOf("#"));
      const info = this.#sources.load(filename);

      if (info) infos.set(key(info.filename), info);
    }

    for (const selected of this.#selectedExports.values())
      infos.set(key(selected.module.filename), selected.module);

    for (const info of infos.values()) {
      const selected = this.#selected.get(key(info.filename)) ?? new Set<string>();
      const selectedExports =
        this.#selectedExports.get(key(info.filename))?.names ?? new Set<string>();
      const body = this.#completeModules.has(key(info.filename))
        ? [...info.module.body]
        : info.module.body.flatMap((statement) =>
            projectStatement(statement, selected, selectedExports),
          );

      if (!this.#bindingClosure && key(info.filename) === key(entry.module.filename))
        body.push({
          kind: "export",
          exportKind: "default",
          declaration: {
            kind: "expression",
            expression: {
              kind: "identifier",
              name: entry.name,
              referenceId: entry.bindingId,
              span: moduleSpan(info.module),
            },
            span: moduleSpan(info.module),
          },
          span: moduleSpan(info.module),
        });

      modules.push({
        filename: info.filename,
        module: { ...info.module, body, diagnostics: [] },
        debug: info.debug,
        source: info.normalizedSource,
        map: info.normalizedMap,
      });
    }

    modules.sort((a, b) => a.filename.localeCompare(b.filename));

    return {
      entry: { filename: entry.module.filename, bindingId: entry.bindingId, name: entry.name },
      modules,
    };
  }

  private enqueue(module: ModuleInfo, bindingId: string): void {
    const item = `${key(module.filename)}#${bindingId}`;

    if (this.#queued.has(item)) return;

    this.#queued.add(item);

    this.#selected.set(
      key(module.filename),
      new Set(this.#selected.get(key(module.filename)) ?? []).add(bindingId),
    );

    this.#queue.push({ filename: module.filename, bindingId });
  }

  private resolveReference(module: ModuleInfo, reference: Reference): void {
    if (reference.importSource) {
      const targets = enumerateFiniteImportSpecifiers(reference.importSource, module.constants);

      if (!targets) {
        this.error(
          module,
          "HES-CAPABILITY-DYNAMIC",
          "A route guard dynamic import must have a complete, statically enumerable target set.",
          reference.span,
        );

        return;
      }

      for (const target of targets) this.includeCompleteDependency(module, target, reference.span);

      return;
    }

    if (!reference.id || reference.id.startsWith("unresolved/")) {
      if (this.#bindingClosure) return;

      if (reference.name === "process" || reference.name === "Bun" || reference.name === "Deno")
        this.error(
          module,
          "HES-ROUTE-CAPABILITY",
          `Route guard references server capability ${reference.name}.`,
          reference.span,
        );
      else if (this.#globalReferences)
        this.#globalReferences.push(
          Object.freeze({
            filename: module.filename,
            source: module.source,
            name: reference.name,
            span: Object.freeze(authoredSpan(module, reference.span)),
          }),
        );
      else
        this.error(
          module,
          "HES-ROUTE-UNRESOLVED",
          `Route guard reference ${reference.name} cannot be proven client-eligible.`,
          reference.span,
        );

      return;
    }

    if (!isModuleBinding(reference.id)) return;

    this.enqueue(module, reference.id);
  }

  private includeCompleteDependency(module: ModuleInfo, source: string, span: SourceSpan): void {
    const resolved = this.#sources.resolveImport(module.filename, source);

    if (resolved.failure || !resolved.module) {
      this.error(
        module,
        resolved.failure?.code === "HOST_IMPORT" ? "HES-ROUTE-CAPABILITY" : "HES-ROUTE-RESOLVE",
        resolved.failure?.message ??
          `Route guard dependency ${source} is missing from the immutable module snapshot.`,
        span,
      );

      return;
    }

    const dependency = resolved.module;

    if (/(?:^|[\\/])\+route\.ts$/u.test(dependency.filename)) {
      this.error(
        module,
        "HES-ROUTE-SERVER",
        "Route declarations cannot be imported into a browser guard; only the extracted guard is browser code.",
        span,
      );

      return;
    }

    if (this.#bindingClosure) {
      this.#dynamicBindingDependencies.set(`${key(module.filename)}#${source}`, {
        module,
        dependency,
        source,
        span,
      });

      return;
    }

    if (this.#completeModules.has(key(dependency.filename))) return;

    this.#completeModules.set(key(dependency.filename), dependency);

    for (const statement of dependency.module.body) {
      if (
        statement.kind === "import" ||
        statement.kind === "export-all" ||
        (statement.kind === "export-list" && statement.source !== null)
      )
        this.includeCompleteDependency(dependency, statement.source!, statement.span);

      const references: Reference[] = [];

      collectStatementReferences(statement, references);

      for (const reference of references) {
        if (!reference.importSource) continue;

        const targets = enumerateFiniteImportSpecifiers(
          reference.importSource,
          dependency.constants,
        );

        // Reachable unknown targets are rejected by capability checking of the emitted closure.
        for (const target of targets ?? [])
          this.includeCompleteDependency(dependency, target, reference.span);
      }
    }
  }

  private resolveImport(module: ModuleInfo, specifier: CanonicalImportSpecifier): void {
    const importStatement = module.bindings.get(specifier.bindingId ?? "")?.statement;

    if (!importStatement || importStatement.kind !== "import") return;

    const source = importStatement.source;

    if (
      source === "hesperia/routing" &&
      specifier.kind === "named" &&
      SAFE_ROUTING_IMPORTS.has(specifier.imported)
    )
      return;

    if (isServerImport(source)) {
      this.error(
        module,
        "HES-ROUTE-CAPABILITY",
        `Route guard imports server capability ${source}.`,
        importStatement.span,
      );

      return;
    }

    if (!source.startsWith(".") && !this.#sources.usesResolution) {
      this.error(
        module,
        "HES-ROUTE-UNRESOLVED",
        `Route guard dependency ${source} is not a proven client module.`,
        importStatement.span,
      );

      return;
    }

    if (specifier.kind === "namespace") {
      this.error(
        module,
        "HES-ROUTE-UNRESOLVED",
        "Namespace imports in route guards cannot be resolved at binding granularity.",
        importStatement.span,
      );

      return;
    }

    const resolved = this.#sources.resolveImport(module.filename, source);

    if (resolved.failure) {
      this.error(
        module,
        resolved.failure.code === "HOST_IMPORT" ? "HES-ROUTE-CAPABILITY" : "HES-ROUTE-RESOLVE",
        resolved.failure.message,
        importStatement.span,
      );

      return;
    }

    const dependency = resolved.module;

    if (!dependency) {
      this.error(
        module,
        "HES-ROUTE-RESOLVE",
        `Route guard dependency ${source} is missing from the immutable module snapshot.`,
        importStatement.span,
      );

      return;
    }

    const imported = specifier.kind === "default" ? "default" : specifier.imported;

    this.resolveExport(
      dependency,
      imported,
      { module, source, name: imported, span: importStatement.span },
      new Set(),
    );
  }

  private resolveExport(
    module: ModuleInfo,
    name: string,
    request: {
      readonly module: ModuleInfo;
      readonly source: string;
      readonly name: string;
      readonly span: SourceSpan;
    },
    seen: ReadonlySet<string>,
  ): void {
    const token = `${key(module.filename)}#${name}`;

    if (seen.has(token)) {
      this.error(
        request.module,
        "HES-ROUTE-RESOLVE",
        `Module ${request.source} does not export ${request.name}.`,
        request.span,
      );

      return;
    }

    this.selectExport(module, name);

    const bindingId = module.exports.get(name);

    if (bindingId) {
      this.enqueue(module, bindingId);

      return;
    }

    const reexport = module.reexports.get(name);

    if (!reexport) {
      this.error(
        request.module,
        "HES-ROUTE-RESOLVE",
        `Module ${request.source} does not export ${request.name}.`,
        request.span,
      );

      return;
    }

    if (isServerImport(reexport.source)) {
      this.error(
        module,
        "HES-ROUTE-CAPABILITY",
        `Route guard imports server capability ${reexport.source}.`,
        reexport.span,
      );

      return;
    }

    if (!reexport.source.startsWith(".") && !this.#sources.usesResolution) {
      this.error(
        module,
        "HES-ROUTE-UNRESOLVED",
        `Route guard dependency ${reexport.source} is not a proven client module.`,
        reexport.span,
      );

      return;
    }

    const resolved = this.#sources.resolveImport(module.filename, reexport.source);

    if (resolved.failure) {
      this.error(
        module,
        resolved.failure.code === "HOST_IMPORT" ? "HES-ROUTE-CAPABILITY" : "HES-ROUTE-RESOLVE",
        resolved.failure.message,
        reexport.span,
      );

      return;
    }

    if (!resolved.module) {
      this.error(
        module,
        "HES-ROUTE-RESOLVE",
        `Route guard dependency ${reexport.source} is missing from the immutable module snapshot.`,
        reexport.span,
      );

      return;
    }

    this.resolveExport(
      resolved.module,
      reexport.imported,
      { module, source: reexport.source, name: reexport.imported, span: reexport.span },
      new Set(seen).add(token),
    );
  }

  private selectExport(module: ModuleInfo, name: string): void {
    const moduleKey = key(module.filename);
    const selected = this.#selectedExports.get(moduleKey);

    if (selected) selected.names.add(name);
    else this.#selectedExports.set(moduleKey, { module, names: new Set([name]) });
  }

  private error(module: ModuleInfo, code: string, message: string, span: SourceSpan): void {
    const mapped = authoredSpan(module, span);
    const key = `${code}:${module.filename}:${mapped.start}:${mapped.end}:${message}`;

    if (this.#reported.has(key)) return;

    this.#reported.add(key);

    this.#diagnostics.push({
      code,
      severity: "error",
      message,
      span: mapped,
      filename: module.filename,
    });
  }
}

function parseModule(
  source: string,
  filename: string,
): {
  module: CanonicalModule;
  debug: CanonicalDebugSidecar;
  mapOffset: (offset: number) => number;
  normalizedSource: string;
  normalizedMap: unknown;
} {
  const normalized = transformSync(filename, source, {
    lang: filename.endsWith(".tsx") ? "tsx" : "ts",
    jsx: "preserve",
    target: "esnext",
    sourcemap: true,
  });
  const mapper = authoredOffset(normalized.code, source, normalized.map);
  const diagnostics = oxcDiagnostics(normalized.errors);

  if (diagnostics.some((item) => item.severity === "error"))
    return emptyModule(filename, diagnostics, mapper, normalized.code, normalized.map);

  const parsed = parseSync(filename, normalized.code, {
    lang: "jsx",
    astType: "js",
    range: true,
    sourceType: "module",
  });

  diagnostics.push(...oxcDiagnostics(parsed.errors));

  if (diagnostics.some((item) => item.severity === "error"))
    return emptyModule(filename, diagnostics, mapper, normalized.code, normalized.map);

  const normalizedModule = canonicalize(parsed.program, filename);

  return {
    module: { ...normalizedModule, diagnostics: [...diagnostics, ...normalizedModule.diagnostics] },
    debug: mapDebug(canonicalDebugSidecar(normalizedModule), mapper),
    mapOffset: mapper,
    normalizedSource: normalized.code,
    normalizedMap: normalized.map,
  };
}

function emptyModule(
  filename: string,
  diagnostics: readonly CompilerDiagnostic[],
  mapOffset: (offset: number) => number,
  normalizedSource: string,
  normalizedMap: unknown,
): {
  module: CanonicalModule;
  debug: CanonicalDebugSidecar;
  mapOffset: (offset: number) => number;
  normalizedSource: string;
  normalizedMap: unknown;
} {
  const module: CanonicalModule = { version: 1, filename, body: [], diagnostics };

  return {
    module,
    debug: canonicalDebugSidecar(module),
    mapOffset,
    normalizedSource,
    normalizedMap,
  };
}

function defaultExpression(module: CanonicalModule): CanonicalExpression | null {
  for (const statement of module.body)
    if (
      statement.kind === "export" &&
      statement.exportKind === "default" &&
      statement.declaration.kind === "expression"
    )
      return statement.declaration.expression;

  return null;
}

function indexStatement(
  statement: CanonicalStatement,
  module: ModuleSnapshot,
  bindings: Map<string, BindingEntry>,
  imports: Map<string, CanonicalImportSpecifier>,
  exports: Map<string, string>,
  reexports: Map<string, ReExportBinding>,
): void {
  if (statement.kind === "import") {
    for (const specifier of statement.specifiers)
      if (specifier.bindingId) {
        bindings.set(specifier.bindingId, { module, statement, specifier });

        imports.set(specifier.bindingId, specifier);
      }

    return;
  }

  if (statement.kind === "export") {
    indexStatement(statement.declaration, module, bindings, imports, exports, reexports);

    if (
      statement.exportKind === "default" &&
      statement.declaration.kind === "expression" &&
      statement.declaration.expression.kind === "identifier" &&
      statement.declaration.expression.referenceId
    )
      exports.set("default", statement.declaration.expression.referenceId);

    for (const item of statement.exportedBindings ?? [])
      exports.set(item.exported, item.referenceId);

    return;
  }

  if (statement.kind === "export-list") {
    for (const specifier of statement.specifiers) {
      if (statement.source === null) {
        if (specifier.referenceId) exports.set(specifier.exported, specifier.referenceId);
      } else {
        reexports.set(specifier.exported, {
          source: statement.source,
          imported: specifier.local,
          span: statement.span,
        });
      }
    }

    return;
  }

  if (statement.kind === "function") {
    if (statement.bindingId) bindings.set(statement.bindingId, { module, statement });

    return;
  }

  if (statement.kind === "class") {
    if (statement.bindingId) bindings.set(statement.bindingId, { module, statement });

    return;
  }

  if (statement.kind === "variable") {
    for (const declaration of statement.declarations)
      for (const bindingId of patternBindingIds(declaration.pattern))
        bindings.set(bindingId, {
          module,
          statement,
          declaration: {
            pattern: declaration.pattern,
            initializer: declaration.initializer,
            span: declaration.span,
          },
        });
  }
}

function projectStatement(
  statement: CanonicalStatement,
  selected: ReadonlySet<string>,
  selectedExports: ReadonlySet<string>,
): CanonicalStatement[] {
  if (statement.kind === "import") {
    const specifiers = statement.specifiers.filter(
      (item) => item.bindingId && selected.has(item.bindingId),
    );

    return specifiers.length ? [{ ...statement, specifiers }] : [];
  }

  if (statement.kind === "export-list") {
    const specifiers = statement.specifiers.filter((item) => selectedExports.has(item.exported));

    return specifiers.length ? [{ ...statement, specifiers }] : [];
  }

  if (statement.kind === "export") {
    if (
      statement.exportKind === "default" &&
      statement.declaration.kind === "expression" &&
      statement.declaration.expression.kind === "identifier" &&
      statement.declaration.expression.referenceId &&
      selected.has(statement.declaration.expression.referenceId)
    )
      return [statement];

    const projected = projectStatement(statement.declaration, selected, selectedExports);

    return projected.map((declaration) => ({
      kind: "export",
      exportKind: statement.exportKind,
      declaration,
      exportedBindings: statement.exportedBindings,
      span: statement.span,
    }));
  }

  if (statement.kind === "function")
    return statement.bindingId && selected.has(statement.bindingId) ? [statement] : [];

  if (statement.kind === "class")
    return statement.bindingId && selected.has(statement.bindingId) ? [statement] : [];

  if (statement.kind === "variable") {
    const declarations = statement.declarations.filter((item) =>
      patternBindingIds(item.pattern).some((id) => selected.has(id)),
    );

    return declarations.length ? [{ ...statement, declarations }] : [];
  }

  return [];
}

function collectStatementReferences(statement: CanonicalStatement, references: Reference[]): void {
  switch (statement.kind) {
    case "variable":
      for (const declaration of statement.declarations) {
        collectPatternReferences(declaration.pattern, references);

        if (declaration.initializer) collectValue(declaration.initializer, references);
      }

      return;
    case "function":
      for (const parameter of statement.parameters) collectPatternReferences(parameter, references);

      collectBlock(statement.body, references);

      return;
    case "class":
      collectClassReferences(statement.superClass, statement.elements, references);

      return;
    case "return":
      if (statement.argument) collectValue(statement.argument, references);

      return;
    case "expression":
      collectExpression(statement.expression, references);

      return;
    case "if":
      collectExpression(statement.test, references);

      collectStatementReferences(statement.consequent, references);

      if (statement.alternate) collectStatementReferences(statement.alternate, references);

      return;
    case "switch":
      collectExpression(statement.discriminant, references);

      for (const item of statement.cases) {
        if (item.test) collectExpression(item.test, references);

        for (const entry of item.consequent) collectStatementReferences(entry, references);
      }

      return;
    case "for":
      if (statement.init) {
        if (statement.init.kind === "variable") {
          for (const declaration of statement.init.declarations) {
            collectPatternReferences(declaration.pattern, references);

            if (declaration.initializer) collectValue(declaration.initializer, references);
          }
        } else collectExpression(statement.init, references);
      }

      if (statement.test) collectExpression(statement.test, references);

      if (statement.update) collectExpression(statement.update, references);

      collectStatementReferences(statement.body, references);

      return;
    case "for-of":
    case "for-in":
      if (statement.left.kind === "declaration")
        collectPatternReferences(statement.left.pattern, references);
      else collectExpression(statement.left.target, references);

      collectExpression(statement.right, references);

      collectStatementReferences(statement.body, references);

      return;
    case "while":
      collectExpression(statement.test, references);

      collectStatementReferences(statement.body, references);

      return;
    case "do-while":
      collectStatementReferences(statement.body, references);

      collectExpression(statement.test, references);

      return;
    case "try":
      collectBlock(statement.body, references);

      if (statement.handler) {
        if (statement.handler.param) collectPatternReferences(statement.handler.param, references);

        collectBlock(statement.handler.body, references);
      }

      if (statement.finalizer) collectBlock(statement.finalizer, references);

      return;
    case "labeled":
      collectStatementReferences(statement.body, references);

      return;
    case "break":
    case "continue":
      return;
    case "throw":
      collectExpression(statement.argument, references);

      return;
    case "block":
      collectBlock(statement, references);

      return;
    case "export":
      collectStatementReferences(statement.declaration, references);

      return;
    case "import":
      return;
  }
}

function collectValue(value: CanonicalExpression | CanonicalChild, references: Reference[]): void {
  if (isCanonicalChild(value)) {
    collectChild(value, references);

    return;
  }

  collectExpression(value, references);
}

function collectExpression(expression: CanonicalExpression, references: Reference[]): void {
  switch (expression.kind) {
    case "identifier":
      references.push({ id: expression.referenceId, name: expression.name, span: expression.span });

      return;
    case "literal":
    case "regexp":
    case "bigint":
    case "undefined":
    case "this":
    case "super":
    case "new-target":
    case "import-meta":
    case "private":
      return;
    case "template":
      for (const item of expression.expressions) collectExpression(item, references);

      return;
    case "sequence":
      for (const item of expression.expressions) collectExpression(item, references);

      return;
    case "await":
      collectExpression(expression.expression, references);

      return;
    case "yield":
      if (expression.expression) collectExpression(expression.expression, references);

      return;
    case "import-expression":
      references.push({ name: "import", span: expression.span, importSource: expression.source });

      collectExpression(expression.source, references);

      if (expression.options) collectExpression(expression.options, references);

      return;
    case "member":
      collectExpression(expression.object, references);

      if (expression.computed) collectExpression(expression.property, references);

      return;
    case "call":
      collectExpression(expression.callee, references);

      for (const item of expression.arguments) collectArgument(item, references);

      return;
    case "new":
      collectExpression(expression.callee, references);

      for (const item of expression.arguments) collectArgument(item, references);

      return;
    case "assignment":
      collectExpression(expression.left, references);

      collectExpression(expression.right, references);

      return;
    case "binary":
      collectExpression(expression.left, references);

      collectExpression(expression.right, references);

      return;
    case "unary":
      collectExpression(expression.argument, references);

      return;
    case "conditional":
      collectExpression(expression.test, references);

      collectExpression(expression.consequent, references);

      collectExpression(expression.alternate, references);

      return;
    case "arrow":
      for (const parameter of expression.parameters)
        collectPatternReferences(parameter, references);

      if (isChildLike(expression.body)) collectChild(expression.body, references);
      else if (expression.body.kind === "block") collectBlock(expression.body, references);
      else collectExpression(expression.body, references);

      return;
    case "function-expression":
      for (const parameter of expression.parameters)
        collectPatternReferences(parameter, references);

      collectBlock(expression.body, references);

      return;
    case "class":
      collectClassReferences(expression.superClass, expression.elements, references);

      return;
    case "object":
      for (const property of expression.properties) {
        if (property.kind === "spread") collectExpression(property.argument, references);
        else {
          if (property.computed && typeof property.key !== "string")
            collectExpression(property.key, references);

          collectExpression(property.value, references);
        }
      }

      return;
    case "array":
      for (const item of expression.elements)
        if (item) collectExpression(item.kind === "spread" ? item.argument : item, references);

      return;
  }
}

function collectClassReferences(
  superClass: CanonicalExpression | null,
  elements: readonly import("./ir.ts").CanonicalClassElement[],
  references: Reference[],
): void {
  if (superClass) collectExpression(superClass, references);

  for (const element of elements) {
    if (element.kind === "static-block") collectBlock(element.body, references);
    else {
      if (typeof element.key === "object") collectExpression(element.key, references);

      if (element.kind === "field") {
        if (element.initializer) collectExpression(element.initializer, references);
      } else {
        for (const parameter of element.parameters) collectPatternReferences(parameter, references);

        collectBlock(element.body, references);
      }
    }
  }
}

function collectArgument(argument: CanonicalArgument, references: Reference[]): void {
  collectExpression(argument.kind === "spread" ? argument.argument : argument, references);
}

function collectBlock(block: CanonicalStatementBlock, references: Reference[]): void {
  for (const statement of block.body) collectStatementReferences(statement, references);
}

function collectPatternReferences(pattern: CanonicalPattern, references: Reference[]): void {
  if (pattern.kind === "rest") {
    collectPatternReferences(pattern.argument, references);

    return;
  }

  if (pattern.kind === "default") {
    collectPatternReferences(pattern.left, references);

    collectExpression(pattern.right, references);

    return;
  }

  if (pattern.kind === "array") {
    for (const item of pattern.elements) if (item) collectPatternReferences(item, references);

    return;
  }

  if (pattern.kind === "object")
    for (const item of pattern.properties) collectPatternReferences(item.value, references);

  if (pattern.kind === "object" && pattern.rest) collectPatternReferences(pattern.rest, references);
}

function collectChild(child: CanonicalChild, references: Reference[]): void {
  switch (child.kind) {
    case "element":
      for (const attribute of child.attributes)
        if (attribute.kind !== "static") collectExpression(attribute.expression, references);

      for (const item of child.children) collectChild(item, references);

      return;
    case "fragment":
      for (const item of child.children) collectChild(item, references);

      return;
    case "text":
      return;
    case "dynamic-child":
      collectExpression(child.expression, references);

      return;
    case "component":
    case "await-child":
      collectExpression(child.reference, references);

      for (const prop of child.props) {
        if (prop.kind === "value") collectExpression(prop.expression, references);
        else if (prop.kind === "children")
          for (const item of prop.children) collectChild(item, references);
        else collectChild(prop.child, references);
      }

      return;
    case "raw-html":
      if (child.host) collectChild(child.host, references);

      collectExpression(child.html, references);

      return;
    case "conditional":
      collectExpression(child.test, references);

      if (child.consequent) collectChild(child.consequent, references);

      if (child.alternate) collectChild(child.alternate, references);

      return;
    case "list":
      collectExpression(child.collection, references);

      collectExpression(child.key, references);

      collectPatternReferences(child.parameter, references);

      collectChild(child.body, references);

      return;
  }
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

function isCall(
  expression: CanonicalExpression,
): expression is Extract<CanonicalExpression, { kind: "call" }> {
  return expression.kind === "call";
}

function isIdentifier(
  expression: CanonicalExpression,
): expression is Extract<CanonicalExpression, { kind: "identifier" }> {
  return expression.kind === "identifier";
}

function isChildLike(
  value: CanonicalExpression | CanonicalChild | CanonicalStatementBlock,
): value is CanonicalChild {
  return isCanonicalChild(value);
}

function isModuleBinding(bindingId: string): boolean {
  return /^m\/b\d+$/u.test(bindingId);
}

function bindingKey(module: ModuleInfo, bindingId: string): string {
  return `${module.filename}#${bindingId}`;
}

function isServerImport(source: string): boolean {
  return source.startsWith("node:") || source.startsWith("bun:") || SERVER_BUILTINS.has(source);
}

function moduleSpan(module: CanonicalModule): SourceSpan {
  const first = module.body[0];

  return first?.span ?? { start: 0, end: 0 };
}

type RouteSpanPart =
  | "route"
  | "callee"
  | "config"
  | "guard"
  | "render"
  | "render-field"
  | "configuration-member";

type RawNode = { readonly type: string; readonly [key: string]: unknown };

function authoredRouteSpan(
  module: ModuleSnapshot,
  part: RouteSpanPart,
  renderField?: string,
  occurrence = 0,
): SourceSpan | undefined {
  const parsed = parseSync(module.filename, module.source, {
    lang: module.filename.endsWith(".tsx") ? "tsx" : "ts",
    astType: "js",
    range: true,
    sourceType: "module",
  });

  for (const raw of rawList((parsed.program as unknown as RawNode).body)) {
    const statement = rawNode(raw);

    if (statement?.type !== "ExportDefaultDeclaration") continue;

    const declaration = unwrapRawExpression(statement.declaration);

    if (declaration?.type !== "CallExpression") continue;

    const configuration = unwrapRawExpression(rawList(declaration.arguments)[0]);
    const routeProperties =
      configuration?.type === "ObjectExpression"
        ? rawList(configuration.properties).map(rawNode)
        : [];
    const guard = routeProperties.find(
      (property) => property?.type === "Property" && rawPropertyName(property) === "guard",
    );
    const render = routeProperties.find(
      (property) => property?.type === "Property" && rawPropertyName(property) === "render",
    );
    const configurationMember =
      part === "configuration-member"
        ? routeProperties.filter(
            (property) =>
              property?.type === "Property" && rawPropertyName(property) === renderField,
          )[occurrence]
        : undefined;
    const renderObject = unwrapRawExpression(render?.value);
    const renderPolicyField =
      renderObject?.type === "ObjectExpression"
        ? rawList(renderObject.properties)
            .map(rawNode)
            .find(
              (property) =>
                property?.type === "Property" && rawPropertyName(property) === renderField,
            )
        : undefined;
    const selected =
      part === "configuration-member"
        ? configurationMember
        : part === "route"
          ? declaration
          : part === "callee"
            ? rawNode(declaration.callee)
            : part === "config"
              ? configuration
              : part === "guard"
                ? rawNode(guard?.value)
                : part === "render"
                  ? rawNode(render?.value)
                  : rawNode(renderPolicyField?.value);

    return selected && typeof selected.start === "number" && typeof selected.end === "number"
      ? { start: selected.start, end: selected.end }
      : undefined;
  }

  return undefined;
}

function rawPropertyName(property: RawNode): string | undefined {
  const key = rawNode(property.key);

  if (typeof key?.name === "string") return key.name;

  return typeof key?.value === "string" ? key.value : undefined;
}

function rawNode(value: unknown): RawNode | null {
  return typeof value === "object" && value !== null && "type" in value ? (value as RawNode) : null;
}

function unwrapRawExpression(value: unknown): RawNode | null {
  let current = rawNode(value);

  while (
    current &&
    (current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSNonNullExpression")
  )
    current = rawNode(current.expression);

  return current;
}

function rawList(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function routeDiagnostic(
  code: string,
  message: string,
  span: SourceSpan,
  filename = "",
): RouteDiagnostic {
  return { code, severity: "error", message, span, filename };
}

function authoredSpan(module: ModuleSnapshot, span: SourceSpan): SourceSpan {
  const statementSpan = authoredStatementSpan(module, span);

  if (statementSpan) return statementSpan;

  const start = module.mapOffset(span.start);
  const mappedEnd = module.mapOffset(span.end);

  return {
    start,
    end: mappedEnd > start ? mappedEnd : start + Math.max(0, span.end - span.start),
  };
}

function authoredStatementSpan(module: ModuleSnapshot, span: SourceSpan): SourceSpan | undefined {
  const canonical = module.module.body.find(
    (statement) => statement.span.start === span.start && statement.span.end === span.end,
  );
  let statement = canonical;

  while (statement?.kind === "export") statement = statement.declaration;

  const expectedType =
    statement?.kind === "import"
      ? "ImportDeclaration"
      : statement?.kind === "export-list"
        ? "ExportNamedDeclaration"
        : undefined;
  const expectedSource =
    statement?.kind === "import"
      ? statement.source
      : statement?.kind === "export-list"
        ? statement.source
        : undefined;

  if (expectedType === undefined || typeof expectedSource !== "string") return undefined;

  const authoredStart = module.mapOffset(span.start);
  const parsed = parseSync(module.filename, module.source, {
    lang: module.filename.endsWith(".tsx") ? "tsx" : "ts",
    astType: "js",
    range: true,
    sourceType: "module",
  });

  if (parsed.errors.some((item) => item.severity === "Error")) return undefined;

  let match: SourceSpan | undefined;
  let matchCount = 0;

  for (const item of rawList((parsed.program as unknown as RawNode).body)) {
    const candidate = rawNode(item);

    if (
      candidate?.type !== expectedType ||
      candidate.start !== authoredStart ||
      rawNode(candidate.source)?.value !== expectedSource ||
      typeof candidate.start !== "number" ||
      typeof candidate.end !== "number"
    )
      continue;

    match = { start: candidate.start, end: candidate.end };
    matchCount++;
  }

  return matchCount === 1 ? match : undefined;
}

function overlaps(a: SourceSpan, b: SourceSpan): boolean {
  return a.start < b.end && b.start < a.end;
}

function resultWithDiagnostics(
  root: ModuleInfo,
  diagnostics: readonly RouteDiagnostic[],
  renderPolicy?: SourcedRouteRenderPolicy,
  requestMembers?: RouteRequestMembers,
  headerProjection?: RouteHeaderProjectionV1,
  entries?: RouteEntriesProjectionV1,
  inputs?: RouteInputsProjectionV1,
  tagProjection?: RouteTagProjectionV1,
): RouteAnalysisResult {
  return {
    filename: root.filename,
    ir: root.module,
    debug: root.debug,
    diagnostics,
    ...(renderPolicy === undefined ? {} : { renderPolicy }),
    ...(requestMembers === undefined ? {} : { requestMembers }),
    ...(headerProjection === undefined ? {} : { headerProjection }),
    ...(entries === undefined ? {} : { entries }),
    ...(inputs === undefined ? {} : { inputs }),
    ...(tagProjection === undefined ? {} : { tagProjection }),
  };
}

function failedRouteResult(
  filename: string,
  diagnostics: readonly RouteDiagnostic[],
): RouteAnalysisResult {
  const module: CanonicalModule = { version: 1, filename, body: [], diagnostics };

  return { filename, ir: module, debug: canonicalDebugSidecar(module), diagnostics };
}

function toRouteDiagnostic(filename: string, diagnostic: CompilerDiagnostic): RouteDiagnostic {
  return { ...diagnostic, filename };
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

function mapDiagnostic(
  item: CompilerDiagnostic,
  mapper: (offset: number) => number,
): CompilerDiagnostic {
  return item.span
    ? { ...item, span: { start: mapper(item.span.start), end: mapper(item.span.end) } }
    : item;
}

function authoredOffset(
  generated: string,
  source: string,
  map: unknown,
): (offset: number, bias?: Bias) => number {
  if (!map) return (offset) => offset;

  const trace = new TraceMap(map as SourceMapInput);
  const generatedLines = lineStarts(generated);
  const sourceLines = lineStarts(source);

  return (offset, bias) => {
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
      ...(bias === undefined ? {} : { bias }),
    });

    return original.line === null || original.column === null
      ? 0
      : (sourceLines[original.line - 1] ?? source.length) + original.column;
  };
}

function mapDebug(
  debug: CanonicalDebugSidecar,
  mapper: (offset: number) => number,
): CanonicalDebugSidecar {
  return {
    ...debug,
    spans: Object.fromEntries(
      Object.entries(debug.spans).map(([id, span]) => [
        id,
        { start: mapper(span.start), end: mapper(span.end) },
      ]),
    ),
  };
}
