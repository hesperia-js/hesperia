import { componentFactoryExpression, isComponentBody } from "./component-analysis.ts";
import {
  isCanonicalChild,
  type CanonicalChild,
  type CanonicalExpression,
  type CanonicalModule,
  type CanonicalPattern,
  type CanonicalStatement,
  type CanonicalStatementBlock,
  type CompilerDiagnostic,
  type SourceSpan,
} from "./ir.ts";
import {
  collectAsyncBoundaryBindings,
  isAsyncBoundaryReference,
  type AsyncBoundaryBindings,
} from "./async-boundary-identity.ts";
import type { OperationCallMetadata } from "./operation-call-analysis.ts";
import type { ComponentPropsAnalysis } from "./props-analysis.ts";

/** An exact, direct dormant Mutation acquisition reconstructed for its consuming Owner. */
interface RenderMutationTaskCapture {
  readonly componentId: string;
  readonly useId: string;
  readonly importedBindingId: string;
  readonly memberName: string;
}

/** A captured lexical value; executable continuations remain generated module code. */
export type RenderSourceUseKind = "state" | "derived" | "query" | "feed" | "channel" | "graph";

/** One source occurrence tied to an actual component or module call node. */
export interface RenderSourceUse {
  readonly id: string;
  readonly component?: string;
  readonly kind: RenderSourceUseKind;
}

/** A source occurrence whose checked call kind remains unresolved. */
export interface UnresolvedRenderSourceUse extends RenderSourceUse {
  readonly span?: SourceSpan;
  readonly resolution: "unresolved";
  readonly reason: string;
}

export type RenderSourceUsePlanEntry =
  | (RenderSourceUse & { readonly span: SourceSpan })
  | (UnresolvedRenderSourceUse & { readonly span: SourceSpan });

/** A checked API call whose operation kind is not available to the render plan. */
export interface UnresolvedRenderOperation {
  readonly id: string;
  readonly component: string;
  readonly span: SourceSpan;
  readonly reason: string;
}

/** Actual constructor expression required to prepare one continuation before reads. */
export interface RenderSourceFactory {
  readonly use: RenderSourceUse;
  readonly bindingId?: string;
  readonly bindingName?: string;
  /** Resolved Client operation for this authentic source factory. */
  readonly clientOperation?: string;
  readonly expression: CanonicalExpression;
  /** Deferred metadata callbacks must not reorder actual registration call sites. */
  readonly metadataSource?: true;
}

export interface RenderCapture {
  /** Resolved canonical binding identity within the module snapshot. */
  readonly id: string;
  /** Authored spelling, retained for diagnostics and generated declarations. */
  readonly name: string;
  /** State and mapped props require framework restoration rather than function serialization. */
  readonly kind: "value" | "state" | "props";
  /** Whether callbacks can replace this lexical binding after browser activation. */
  readonly mutable: boolean;
  /** Checked source use that restores this capture. */
  readonly sourceUseId?: string;
  /** Component identity from the exact checked source use. */
  readonly sourceComponentId?: string;
  /** Projection of the exact checked accessor retained by a source capture. */
  readonly sourceProjection?: "accessor" | "native";
  /** How the actual source value is aliased into this capture. */
  readonly sourceUseAlias?: "awaited" | "base-feed" | "projected-feed" | "channel";
  /** The checked acquisition of a dormant, Owner-local Mutation controller. */
  readonly mutationTask?: RenderMutationTaskCapture;
  /** Direct immutable alias to an owned native fragment reconstruction. */
  readonly renderedArrayAlias?: {
    readonly bindingId: string;
    readonly fragmentOccurrence: string;
    readonly elementOccurrences: readonly string[];
  };
}

/** One generated return or effect continuation, selected by the server execution. */
export interface RenderContinuation {
  /** Deterministic canonical location, qualified by its component and module. */
  readonly id: string;
  /** Effects register behavior; returns claim the already rendered native range. */
  readonly kind: "render" | "effect";
  /** Values needed by this continuation and its generated executable dependencies. */
  readonly captures: readonly RenderCapture[];
  /** Checked source occurrences required by this exact continuation. */
  readonly sourceUses: readonly RenderSourceUsePlanEntry[];
  /** Checked API calls whose source kind is not retained. */
  readonly unresolvedOperations: readonly UnresolvedRenderOperation[];
}

/** One compiled component's transfer and native-addressing contract. */
export interface CompiledRenderComponent {
  /** Module-qualified canonical location, separate from each response's instance identity. */
  readonly id: string;
  /** Human-readable declaration name when the source supplies one. */
  readonly name?: string;
  /** Whether this component needs browser behavior after a server render. */
  readonly behavior: boolean;
  /** Generated continuations, with no authored component-body invocation on resume. */
  readonly continuations: readonly RenderContinuation[];
  /** Normalized offset of the first parameter, when present, for checked prop-ABI joining. */
  readonly propsParameterStart?: number;
  /** Authored-source offset of the same parameter, mapped through the owning compilation source map. */
  readonly authoredPropsParameterStart?: number;
  /** Native and structural occurrence IDs that the host must address with keyed markers. */
  readonly operations: readonly { readonly id: string; readonly kind: CanonicalChild["kind"] }[];
}

/** Serializable compiler facts consumed by the server build and resume entry producer. */
export interface CompiledRenderPlan {
  /** Version required by generated code and its runtime helpers. */
  readonly version: 1;
  /** Captured source identity, independent of the per-response render identity. */
  readonly moduleId: string;
  /** Canonical semantic digest supplied by the owning compilation snapshot. */
  readonly semanticHash: string;
  /** Whether any component can require generated browser behavior. */
  readonly behavior: boolean;
  /** Component descriptions in canonical traversal order. */
  readonly components: readonly CompiledRenderComponent[];
  /** Direct local module exports that resolve to actual compiled component definitions. */
  readonly exports: readonly { readonly exported: string; readonly componentId: string }[];
  /** Proven public Aeolia graph calls and the qualification still needed by opaque options. */
  readonly graphCreations: readonly GraphCreationDescription[];
  /** Source constructors and checked operation calls bound to original source nodes. */
  readonly sourceUses: readonly RenderSourceUsePlanEntry[];
  /** Exact checked operation call nodes without a supported source kind. */
  readonly unresolvedOperations: readonly UnresolvedRenderOperation[];
}

/** Qualification of one public Aeolia graph creation in the captured source. */
export interface GraphCreationDescription {
  /** Build/module-qualified canonical call location. */
  readonly id: string;
  /** Only recorded calls are lowered through the original-options recipe capture helper. */
  readonly qualification: "recorded" | "unresolved";
  /** Why an otherwise public factory call retains its ordinary uninstrumented behavior. */
  readonly reason?: "argument-shape" | "opaque-options" | "accessor-options" | "prototype-options";
}

type ComponentSource =
  | Extract<CanonicalStatement, { kind: "function" }>
  | Extract<CanonicalExpression, { kind: "arrow" | "function-expression" }>;

interface Binding {
  readonly id: string;
  readonly name: string;
  readonly span: SourceSpan;
  readonly initializer?: CanonicalExpression | CanonicalChild | null;
  readonly declaration?: Extract<CanonicalStatement, { kind: "function" }>;
  readonly parameter?: boolean;
  readonly imported?: boolean;
  readonly module?: boolean;
  readonly mutable?: boolean;
  readonly ownerFunction?: object;
  readonly directConst?: boolean;
}

/** Compiler-local data needed to rebuild one performed metadata reader without its component body. */
export interface MetadataSourceCapturePlan {
  /** Actual checked metadata call site, used only to select its generated factory. */
  readonly use: RenderSourceUse;
  /** Statically reconstructable callback expression; absent for a dynamic reader factory. */
  readonly readerExpression?: CanonicalExpression;
  /** Callback dependencies captured through lexical binding bridges at the actual call site. */
  readonly captures: readonly RenderCapture[];
  /** Known local function bindings used by the callback, reconstructed as code. */
  readonly reconstructions: readonly RenderReconstruction[];
  readonly sourceFactories: readonly RenderSourceFactory[];
}
/** Static callback recipe and lexical dependencies for one checked Derived source. */
export interface DerivedSourceCapturePlan {
  readonly use: RenderSourceUse;
  readonly clientOperation: "derived";
  readonly expression: Extract<CanonicalExpression, { kind: "call" }>;
  readonly compute: CanonicalExpression;
  readonly captures: readonly RenderCapture[];
  readonly reconstructions: readonly RenderReconstruction[];
  readonly sourceFactories: readonly RenderSourceFactory[];
  readonly unsupportedSourceUses: readonly RenderSourceUsePlanEntry[];
}

/** A checked positioned Feed projection with a body-free inline reduce callback recipe. */
export interface FeedProjectionCapturePlan {
  readonly use: RenderSourceUse;
  readonly baseUse: RenderSourceUse;
  readonly expression: Extract<CanonicalExpression, { kind: "call" }>;
  readonly policy: Extract<CanonicalExpression, { kind: "object" }>;
  readonly step: Extract<CanonicalExpression, { kind: "arrow" | "function-expression" }>;
  readonly captures: readonly RenderCapture[];
  readonly reconstructions: readonly RenderReconstruction[];
}

/** A reconstruction is emitted as code, never put into the transferred object graph. */
export interface RenderReconstruction {
  readonly binding: RenderCapture;
  readonly expression?: CanonicalExpression | CanonicalChild;
  readonly declaration?: Extract<CanonicalStatement, { kind: "function" }>;
  /** Checked derived source constructor, when this is a factory reconstruction. */
  readonly sourceUseId?: string;
}

/** Internal canonical nodes used to emit a public continuation description. */
export interface AnalyzedRenderContinuation extends RenderContinuation {
  readonly source: CanonicalStatement | CanonicalExpression;
  readonly value: CanonicalExpression | CanonicalChild | null;
  readonly reconstructions: readonly RenderReconstruction[];
  readonly sourceFactories: readonly RenderSourceFactory[];
  readonly span: SourceSpan;
}

/** Internal component analysis shared by server emission and browser resume emission. */
export interface AnalyzedRenderComponent extends Omit<CompiledRenderComponent, "continuations"> {
  readonly source: ComponentSource;
  readonly continuations: readonly AnalyzedRenderContinuation[];
  /** Proven state factory calls mapped to their canonical creation sites. */
  readonly stateSites: ReadonlyMap<object, string>;
  /** Original canonical call nodes mapped to checked source-use facts. */
  readonly sourceUseSites: ReadonlyMap<object, RenderSourceUsePlanEntry>;
  readonly unresolvedOperationSites: ReadonlyMap<object, UnresolvedRenderOperation>;
  /** Exact metadata intrinsic sites whose actual derived sources own browser projection effects. */
  readonly metadataSourceSites: ReadonlySet<object>;
  /** Metadata sites reached during component construction and retained as required roots. */
  readonly metadataSourceRootSites: ReadonlySet<object>;
  /** Per-call callback reconstruction plans, separate from ordinary return captures. */
  readonly metadataCapturePlans: ReadonlyMap<object, MetadataSourceCapturePlan>;
  /** Body-free callback recipes for checked Derived sources captured by metadata readers. */
  readonly derivedSourceCapturePlans: ReadonlyMap<object, DerivedSourceCapturePlan>;
  /** Inline reduce recipes for checked Feed projections captured by metadata readers. */
  readonly feedProjectionCapturePlans: ReadonlyMap<object, FeedProjectionCapturePlan>;
  /** Actual lexical scopes that issue one lazy binding bridge per activation. */
  readonly metadataBridgeScopes: ReadonlyMap<object, readonly RenderCapture[]>;
  readonly propsSchema?: Readonly<Record<string, import("hesperia/runtime").PropSchema>>;
}

/** Result of lexical capture analysis, before generated code is printed. */
export interface RenderPlanAnalysis {
  readonly plan: CompiledRenderPlan;
  readonly components: ReadonlyMap<object, AnalyzedRenderComponent>;
  readonly diagnostics: readonly CompilerDiagnostic[];
  /** Original canonical calls whose options are fresh own-data object literals. */
  readonly graphCalls: ReadonlySet<object>;
  /** Original canonical call nodes retained for exact source-use emission. */
  readonly sourceUseSites: ReadonlyMap<object, RenderSourceUsePlanEntry>;
  readonly unresolvedOperationSites: ReadonlyMap<object, UnresolvedRenderOperation>;
}

interface ClientReference {
  readonly kind: string;
  readonly operation?: string;
}

function metadataReaderExpression(
  input: CanonicalExpression,
  bindings: ReadonlyMap<string, Binding>,
  visited = new Set<string>(),
): CanonicalExpression | undefined {
  if (input.kind === "arrow" || input.kind === "function-expression") return input;

  if (input.kind !== "identifier" || !input.referenceId || visited.has(input.referenceId))
    return undefined;

  visited.add(input.referenceId);
  const binding = bindings.get(input.referenceId);

  if (!binding) return input;

  if (binding.imported || binding.module || binding.declaration) return input;

  const initializer = binding.initializer;

  if (initializer?.kind === "arrow" || initializer?.kind === "function-expression") return input;

  return initializer?.kind === "identifier"
    ? metadataReaderExpression(initializer, bindings, visited)
    : undefined;
}

function metadataPatternBindings(pattern: CanonicalPattern, add: (id: string) => void): void {
  if (pattern.kind === "identifier") {
    if (pattern.bindingId) add(pattern.bindingId);
    return;
  }

  if (pattern.kind === "default") {
    metadataPatternBindings(pattern.left, add);
    return;
  }

  if (pattern.kind === "rest") {
    metadataPatternBindings(pattern.argument, add);
    return;
  }

  if (pattern.kind === "array") {
    for (const element of pattern.elements) if (element) metadataPatternBindings(element, add);
    return;
  }

  for (const property of pattern.properties) metadataPatternBindings(property.value, add);
  if (pattern.rest) metadataPatternBindings(pattern.rest, add);
}

function metadataContainsIdentity(root: unknown, target: object): boolean {
  const pending: unknown[] = [root];
  const seen = new Set<object>();

  while (pending.length > 0) {
    const value = pending.pop();

    if (value === target) return true;
    if (!isRecord(value) || seen.has(value)) continue;
    seen.add(value);

    for (const [key, child] of Object.entries(value))
      if (key !== "span" && key !== "diagnostics") pending.push(child);
  }

  return false;
}

/**
 * Assign metadata and captured Derived prerequisites to their actual lexical binding scopes.
 * Loop body bindings receive a fresh bridge per activation. Unproven header, switch-case, and
 * default-pattern scopes remain unbridged so descriptor generation fails closed.
 */
function collectMetadataBridgeScopes(
  source: ComponentSource,
  plans: ReadonlyMap<object, MetadataSourceCapturePlan>,
  metadataSites: ReadonlySet<object>,
  derivedPlans: ReadonlyMap<object, DerivedSourceCapturePlan>,
  feedProjectionCapturePlans: ReadonlyMap<object, FeedProjectionCapturePlan>,
): ReadonlyMap<object, readonly RenderCapture[]> {
  if (metadataSites.size === 0) return new Map();
  const selected = new Map<string, RenderCapture>();
  const select = (capture: RenderCapture): void => {
    const previous = selected.get(capture.id);

    if (
      previous &&
      (previous.kind !== capture.kind ||
        previous.mutable !== capture.mutable ||
        previous.sourceUseId !== capture.sourceUseId ||
        previous.sourceComponentId !== capture.sourceComponentId ||
        previous.sourceProjection !== capture.sourceProjection ||
        previous.sourceUseAlias !== capture.sourceUseAlias)
    )
      throw new TypeError("A lexical bridge has conflicting source provenance");

    if (!previous) selected.set(capture.id, capture);
  };

  for (const plan of plans.values()) for (const capture of plan.captures) select(capture);
  for (const plan of derivedPlans.values()) for (const capture of plan.captures) select(capture);

  for (const plan of feedProjectionCapturePlans.values())
    for (const capture of plan.captures) select(capture);

  const unsafe = new Set<string>();
  const markCapturedSites = (root: unknown): void => {
    for (const [site, plan] of plans)
      if (metadataContainsIdentity(root, site))
        for (const capture of plan.captures) unsafe.add(capture.id);

    for (const [site, plan] of derivedPlans)
      if (metadataContainsIdentity(root, site))
        for (const capture of plan.captures) unsafe.add(capture.id);

    for (const [site, plan] of feedProjectionCapturePlans)
      if (metadataContainsIdentity(root, site))
        for (const capture of plan.captures) unsafe.add(capture.id);
  };
  const markParameterDefaults = (pattern: CanonicalPattern): void => {
    if (pattern.kind === "default") {
      markCapturedSites(pattern.right);
      markParameterDefaults(pattern.left);
    } else if (pattern.kind === "rest") markParameterDefaults(pattern.argument);
    else if (pattern.kind === "array") {
      for (const element of pattern.elements) if (element) markParameterDefaults(element);
    } else if (pattern.kind === "object") {
      for (const property of pattern.properties) markParameterDefaults(property.value);
      if (pattern.rest) markParameterDefaults(pattern.rest);
    }
  };

  const scopes = new Map<object, Map<string, RenderCapture>>();
  const bindPattern = (pattern: CanonicalPattern, scope: object): void => {
    metadataPatternBindings(pattern, (id) => {
      const capture = selected.get(id);

      if (!capture || unsafe.has(id)) return;
      const values = scopes.get(scope) ?? new Map<string, RenderCapture>();

      values.set(id, capture);
      scopes.set(scope, values);
    });
  };

  const visitNode: (value: unknown, blockScope: object, functionScope: object) => void = (
    value,
    blockScope,
    functionScope,
  ) => {
    if (Array.isArray(value)) {
      for (const child of value) visitNode(child, blockScope, functionScope);
      return;
    }

    if (!isRecord(value)) return;

    if (value.kind === "function" && "parameters" in value && "body" in value) {
      const fn = value as unknown as Extract<CanonicalStatement, { kind: "function" }>;

      if (fn.bindingId) {
        const capture = selected.get(fn.bindingId);

        if (capture && !unsafe.has(fn.bindingId)) {
          const values = scopes.get(blockScope) ?? new Map<string, RenderCapture>();

          values.set(fn.bindingId, capture);
          scopes.set(blockScope, values);
        }
      }

      visitFunction(fn, blockScope);
      return;
    }

    if (
      (value.kind === "arrow" || value.kind === "function-expression") &&
      "parameters" in value &&
      "body" in value
    ) {
      visitFunctionExpression(value as unknown as CanonicalExpression, blockScope);
      return;
    }

    if (value.kind === "block" && Array.isArray(value.body)) {
      visitBlock(value as unknown as CanonicalStatementBlock, functionScope);
      return;
    }

    if (value.kind === "variable" && "declarations" in value) {
      const statement = value as unknown as Extract<CanonicalStatement, { kind: "variable" }>;
      const target = statement.declarationKind === "var" ? functionScope : blockScope;

      for (const declaration of statement.declarations) {
        markParameterDefaults(declaration.pattern);
        bindPattern(declaration.pattern, target);
        if (declaration.initializer) visitNode(declaration.initializer, blockScope, functionScope);
      }

      return;
    }

    if (value.kind === "for-of" || value.kind === "for-in") {
      const statement = value as unknown as Extract<
        CanonicalStatement,
        { kind: "for-of" | "for-in" }
      >;

      visitNode(statement.right, blockScope, functionScope);

      if (statement.left.kind === "declaration") {
        const target = statement.left.declarationKind === "var" ? functionScope : statement.body;

        bindPattern(statement.left.pattern, target);
      }

      visitNode(statement.body, blockScope, functionScope);
      return;
    }

    if (value.kind === "for") {
      const statement = value as unknown as Extract<CanonicalStatement, { kind: "for" }>;

      if (statement.init?.kind === "variable") {
        const target = statement.init.declarationKind === "var" ? functionScope : statement.body;

        for (const declaration of statement.init.declarations) {
          bindPattern(declaration.pattern, target);

          if (declaration.initializer)
            visitNode(declaration.initializer, blockScope, functionScope);
        }
      } else if (statement.init) visitNode(statement.init, blockScope, functionScope);

      if (statement.test) visitNode(statement.test, blockScope, functionScope);
      if (statement.update) visitNode(statement.update, blockScope, functionScope);
      visitNode(statement.body, blockScope, functionScope);
      return;
    }

    if (value.kind === "try") {
      const statement = value as unknown as Extract<CanonicalStatement, { kind: "try" }>;

      visitNode(statement.body, statement.body, functionScope);

      if (statement.handler) {
        if (statement.handler.param) bindPattern(statement.handler.param, statement.handler.body);
        visitNode(statement.handler.body, statement.handler.body, functionScope);
      }

      if (statement.finalizer) visitNode(statement.finalizer, statement.finalizer, functionScope);
      return;
    }

    if (value.kind === "switch") {
      const statement = value as unknown as Extract<CanonicalStatement, { kind: "switch" }>;

      visitNode(statement.discriminant, blockScope, functionScope);

      for (const item of statement.cases)
        for (const child of item.consequent) visitNode(child, statement, functionScope);

      return;
    }

    if (value.kind === "function" && "bindingId" in value) {
      const id = (value as { readonly bindingId?: string }).bindingId;

      if (id) {
        const capture = selected.get(id);

        if (capture && !unsafe.has(id)) {
          const values = scopes.get(blockScope) ?? new Map<string, RenderCapture>();

          values.set(id, capture);
          scopes.set(blockScope, values);
        }
      }
    }

    for (const [key, child] of Object.entries(value))
      if (key !== "span" && key !== "diagnostics") visitNode(child, blockScope, functionScope);
  };

  const visitBlock = (block: CanonicalStatementBlock, functionScope: object): void => {
    for (const statement of block.body) visitNode(statement, block, functionScope);
  };

  const visitFunction = (
    fn: Extract<CanonicalStatement, { kind: "function" }>,
    _parentScope: object,
  ): void => {
    for (const parameter of fn.parameters) markParameterDefaults(parameter);
    const bodyScope = fn.body;

    for (const parameter of fn.parameters) bindPattern(parameter, bodyScope);
    visitBlock(fn.body, bodyScope);
  };

  const visitFunctionExpression = (fn: CanonicalExpression, _parentScope: object): void => {
    const record = fn as unknown as {
      readonly parameters: readonly CanonicalPattern[];
      readonly body: unknown;
      readonly expressionBody?: boolean;
    };

    for (const parameter of record.parameters) markParameterDefaults(parameter);
    const bodyScope =
      isRecord(record.body) && record.body.kind === "block" ? (record.body as object) : fn;

    for (const parameter of record.parameters) bindPattern(parameter, bodyScope);
    visitNode(record.body, bodyScope, bodyScope);
  };

  if (source.kind === "function") visitFunction(source, source.body);
  else visitFunctionExpression(source, source);

  // A metadata call in a loop test/update runs before the body bridge for that iteration.
  const markUnsafeBridgeCallSites = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const child of value) markUnsafeBridgeCallSites(child);
      return;
    }

    if (!isRecord(value)) return;

    if (value.kind === "for") {
      const statement = value as unknown as Extract<CanonicalStatement, { kind: "for" }>;

      for (const header of [statement.init, statement.test, statement.update])
        if (header) markCapturedSites(header);
    } else if (value.kind === "for-of" || value.kind === "for-in") {
      const statement = value as unknown as Extract<
        CanonicalStatement,
        { kind: "for-of" | "for-in" }
      >;

      if (statement.left.kind === "declaration") markParameterDefaults(statement.left.pattern);
    } else if (value.kind === "switch") {
      const statement = value as unknown as Extract<CanonicalStatement, { kind: "switch" }>;

      for (const item of statement.cases) markCapturedSites(item);
    }

    for (const [key, child] of Object.entries(value))
      if (key !== "span" && key !== "diagnostics") markUnsafeBridgeCallSites(child);
  };

  markUnsafeBridgeCallSites(source.body);

  for (const id of unsafe) for (const values of scopes.values()) values.delete(id);

  return new Map(
    [...scopes].flatMap(([scope, values]) => {
      const retained = [...values.values()];

      return retained.length ? [[scope, retained] as const] : [];
    }),
  );
}

/** Extract continuations from resolved canonical bindings without evaluating application code.
 * @param module Resolved canonical source for this compiler snapshot.
 * @param semanticHash Canonical semantic digest owned by the compilation snapshot.
 * @param clients Resolved Hesperia client-operation bindings.
 * @param renderIdentity Optional stable identity for generated continuation IDs.
 * @param mapAuthoredOffset Maps normalized canonical offsets to authored source positions.
 */
export function analyzeRenderPlan(
  module: CanonicalModule,
  semanticHash: string,
  clients: ReadonlyMap<string, ClientReference>,
  renderIdentity?: string,
  mapAuthoredOffset?: (offset: number) => number,
  checkedOperationCalls?: WeakMap<object, OperationCallMetadata>,
  componentProps?: ComponentPropsAnalysis,
): RenderPlanAnalysis {
  const bindings = new Map<string, Binding>();
  const asyncBoundaryBindings = collectAsyncBoundaryBindings(module);
  const components = new Map<object, AnalyzedRenderComponent>();
  const diagnostics: CompilerDiagnostic[] = [];
  const graphCalls = new Set<object>();
  const graphCreations: GraphCreationDescription[] = [];
  const sourceUseSites = new Map<object, RenderSourceUsePlanEntry>();
  const unresolvedOperationSites = new Map<object, UnresolvedRenderOperation>();
  const sourceUses: RenderSourceUsePlanEntry[] = [];
  const unresolvedOperations: UnresolvedRenderOperation[] = [];
  const graphImports = new Map<string, "factory" | "namespace">();

  for (const statement of module.body) {
    if (statement.kind !== "import" || !["aeolia", "aeolia/contract"].includes(statement.source))
      continue;

    for (const specifier of statement.specifiers) {
      if (!specifier.bindingId) continue;

      if (specifier.kind === "namespace") graphImports.set(specifier.bindingId, "namespace");
      else if (specifier.kind === "named" && specifier.imported === "createGraph")
        graphImports.set(specifier.bindingId, "factory");
    }
  }

  indexBindings(module.body, bindings, true);

  const addSourceUse = (
    node: object,
    use: RenderSourceUse | UnresolvedRenderSourceUse,
  ): RenderSourceUsePlanEntry => {
    const existing = sourceUseSites.get(node);

    if (existing) return existing;

    const span = (node as { readonly span?: SourceSpan }).span;
    const entry = span ? { ...use, span } : (use as RenderSourceUsePlanEntry);

    sourceUseSites.set(node, entry);
    sourceUses.push(entry);
    return entry;
  };

  const discover = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => discover(item, `${path}/${index}`));

      return;
    }

    if (!isRecord(value)) return;

    if (
      value.kind === "call" &&
      graphReference(
        (value as unknown as Extract<CanonicalExpression, { kind: "call" }>).callee,
        "factory",
        graphImports,
        bindings,
      )
    ) {
      const call = value as unknown as Extract<CanonicalExpression, { kind: "call" }>;
      const reason = graphOptionsQualification(call);
      const id = `${renderIdentity ? `${renderIdentity}:` : ""}${module.filename}#${path}`;

      addSourceUse(
        call,
        reason ? { id, kind: "graph", resolution: "unresolved", reason } : { id, kind: "graph" },
      );

      graphCreations.push({
        id,
        qualification: reason ? "unresolved" : "recorded",
        ...(reason ? { reason } : {}),
      });

      if (!reason) graphCalls.add(call);
    }

    if (isRenderPlanComponent(value)) {
      const source = value as unknown as ComponentSource;
      const id = `${renderIdentity ? `${renderIdentity}:` : ""}${module.filename}#${path}`;
      const continuations: AnalyzedRenderContinuation[] = [];
      const stateSites = new Map<object, string>();
      const componentSourceUseSites = new Map<object, RenderSourceUsePlanEntry>();
      const componentUnresolvedOperationSites = new Map<object, UnresolvedRenderOperation>();
      const metadataSourceSites = new Set<object>();
      const metadataSourceRootSites = new Set<object>();
      const operations: { id: string; kind: CanonicalChild["kind"] }[] = [];
      let behavior = false;
      const componentId = id;
      const collectSourceUses = (
        node: unknown,
        location: string,
        root = false,
        deferred = false,
      ): void => {
        if (Array.isArray(node)) {
          node.forEach((item, index) =>
            collectSourceUses(item, `${location}/${index}`, false, deferred),
          );

          return;
        }

        if (!isRecord(node) || (!root && isRenderPlanComponent(node))) return;
        const insideDeferredCallback = deferred || isFunction(node);

        if (node.kind === "call") {
          const call = node as unknown as Extract<CanonicalExpression, { kind: "call" }>;
          const sourceId = `${componentId}/${location}`;
          const operation = clientOperation(call, clients, bindings);

          if (operation === "state" || operation === "derived" || operation === "metadata") {
            const use: RenderSourceUse = {
              id: sourceId,
              component: componentId,
              kind: operation === "metadata" ? "derived" : operation,
            };

            componentSourceUseSites.set(node, addSourceUse(node, use));

            if (operation === "metadata") {
              behavior = true;
              metadataSourceSites.add(node);

              if (!insideDeferredCallback) {
                metadataSourceRootSites.add(node);
              }
            }
          } else if (graphReference(call.callee, "factory", graphImports, bindings)) {
            const reason = graphOptionsQualification(call);
            const use: RenderSourceUse | UnresolvedRenderSourceUse = reason
              ? {
                  id: sourceId,
                  component: componentId,
                  kind: "graph",
                  resolution: "unresolved",
                  reason,
                }
              : { id: sourceId, component: componentId, kind: "graph" };

            componentSourceUseSites.set(node, addSourceUse(node, use));
          } else {
            const checkedOperation = checkedOperationCalls?.get(node);

            if (
              checkedOperation?.kind === "query" ||
              checkedOperation?.kind === "channel" ||
              checkedOperation?.kind === "feed"
            ) {
              const use: RenderSourceUse = {
                id: sourceId,
                component: componentId,
                kind: checkedOperation.kind,
              };

              componentSourceUseSites.set(node, addSourceUse(node, use));
            } else if (checkedOperation && checkedOperation.kind === undefined) {
              const operation: UnresolvedRenderOperation = {
                id: sourceId,
                component: componentId,
                span: call.span,
                reason: "The checked operation call does not retain a supported source kind.",
              };

              componentUnresolvedOperationSites.set(node, operation);
              unresolvedOperationSites.set(node, operation);
              unresolvedOperations.push(operation);
            }
          }
        }

        for (const [key, child] of Object.entries(node))
          if (key !== "span" && key !== "diagnostics")
            collectSourceUses(child, `${location}/${key}`, false, insideDeferredCallback);
      };

      collectSourceUses(source.body, "body", true);

      const candidateFeedProjectionCapturePlans = new Map<object, FeedProjectionCapturePlan>();

      for (const [site, use] of componentSourceUseSites) {
        if ("resolution" in use || use.kind !== "feed") continue;
        const projection = createFeedProjectionCapturePlan(
          site as CanonicalExpression,
          use,
          bindings,
          clients,
          asyncBoundaryBindings,
          componentSourceUseSites,
          componentUnresolvedOperationSites,
        );

        if (projection) candidateFeedProjectionCapturePlans.set(site, projection);
      }

      const metadataCapturePlans = new Map<object, MetadataSourceCapturePlan>();

      for (const site of metadataSourceSites) {
        const use = componentSourceUseSites.get(site);
        const call = site as Extract<CanonicalExpression, { kind: "call" }>;

        if (!use || "resolution" in use)
          throw new TypeError("A metadata source site has no exact checked source use");

        const first = call.arguments[0];
        const input = first && first.kind !== "spread" ? first : undefined;
        const readerExpression = input ? metadataReaderExpression(input, bindings) : undefined;
        const callback =
          readerExpression && input
            ? captureDependencies(
                input,
                bindings,
                clients,
                diagnostics,
                asyncBoundaryBindings,
                componentSourceUseSites,
                componentUnresolvedOperationSites,
                true,
                candidateFeedProjectionCapturePlans,
              )
            : undefined;

        metadataCapturePlans.set(site, {
          use: use as RenderSourceUse,
          ...(readerExpression ? { readerExpression } : {}),
          captures: callback?.captures ?? [],
          reconstructions: callback?.reconstructions ?? [],
          sourceFactories: callback?.sourceFactories ?? [],
        });
      }

      const derivedSourceCapturePlans = new Map<object, DerivedSourceCapturePlan>();
      const derivedFactories = new Map<object, RenderSourceFactory>();

      for (const plan of metadataCapturePlans.values())
        for (const factory of plan.sourceFactories)
          if (
            factory.use.kind === "derived" &&
            factory.clientOperation === "derived" &&
            !factory.metadataSource
          )
            derivedFactories.set(factory.expression, factory);

      for (const factory of derivedFactories.values()) {
        if (factory.expression.kind !== "call") continue;
        const compute = factory.expression.arguments[0];

        if (
          !compute ||
          compute.kind === "spread" ||
          (compute.kind !== "arrow" && compute.kind !== "function-expression")
        )
          continue;

        const callback = captureDependencies(
          compute,
          bindings,
          clients,
          [],
          asyncBoundaryBindings,
          componentSourceUseSites,
          componentUnresolvedOperationSites,
          true,
          candidateFeedProjectionCapturePlans,
        );

        if (
          callback.captures.some(
            (capture) =>
              capture.sourceUseAlias === "base-feed" || capture.sourceUseAlias === "projected-feed",
          )
        )
          throw new TypeError("A Derived callback cannot capture a Feed source alias");

        const callbackFactoryUseIds = new Set(callback.sourceFactories.map((item) => item.use.id));

        derivedSourceCapturePlans.set(factory.expression, {
          use: factory.use,
          clientOperation: "derived",
          expression: factory.expression,
          compute,
          captures: callback.captures,
          reconstructions: callback.reconstructions,
          sourceFactories: callback.sourceFactories,
          unsupportedSourceUses: callback.sourceUses.filter(
            (item) => !callbackFactoryUseIds.has(item.id),
          ),
        });

        for (const dependency of callback.sourceFactories)
          if (
            dependency.use.kind === "derived" &&
            dependency.clientOperation === "derived" &&
            !dependency.metadataSource
          )
            derivedFactories.set(dependency.expression, dependency);
      }

      for (const [site, plan] of metadataCapturePlans) {
        const factories = new Map(
          plan.sourceFactories.map((factory) => [factory.use.id, factory] as const),
        );
        const pending = [...plan.sourceFactories];
        const seenFactories = new Set<object>();

        while (pending.length > 0) {
          const factory = pending.shift()!;

          if (seenFactories.has(factory.expression)) continue;
          seenFactories.add(factory.expression);
          const projection = candidateFeedProjectionCapturePlans.get(factory.expression);

          if (projection) {
            const baseSites = [...componentSourceUseSites].filter(
              ([, sourceUse]) => sourceUse === projection.baseUse,
            );

            if (baseSites.length !== 1)
              throw new TypeError("A Feed projection has no unique checked base factory");

            const baseExpression = baseSites[0]![0] as CanonicalExpression;
            const previous = factories.get(projection.baseUse.id);

            if (previous && previous.expression !== baseExpression)
              throw new TypeError("A Feed projection has an ambiguous checked base factory");

            if (!previous) {
              const baseFactory: RenderSourceFactory = {
                use: projection.baseUse,
                expression: baseExpression,
              };

              factories.set(projection.baseUse.id, baseFactory);
              pending.push(baseFactory);
            }
          }

          const derived = derivedSourceCapturePlans.get(factory.expression);

          if (!derived) continue;

          for (const dependency of derived.sourceFactories) {
            const previous = factories.get(dependency.use.id);

            if (previous && previous.expression !== dependency.expression)
              throw new TypeError("A metadata Derived closure has ambiguous source factories");

            if (!previous) factories.set(dependency.use.id, dependency);
            pending.push(dependency);
          }
        }

        metadataCapturePlans.set(site, {
          ...plan,
          sourceFactories: [...factories.values()],
        });
      }

      const feedProjectionCapturePlans = new Map<object, FeedProjectionCapturePlan>();

      for (const plan of metadataCapturePlans.values())
        for (const factory of plan.sourceFactories) {
          const projection = candidateFeedProjectionCapturePlans.get(factory.expression);

          if (!projection) continue;
          const previous = feedProjectionCapturePlans.get(factory.expression);

          if (
            previous &&
            (previous.use.id !== projection.use.id ||
              previous.baseUse.id !== projection.baseUse.id ||
              previous.step !== projection.step)
          )
            throw new TypeError("A checked Feed projection has ambiguous callback recipes");

          feedProjectionCapturePlans.set(factory.expression, projection);
        }

      const metadataBridgeScopes = collectMetadataBridgeScopes(
        source,
        metadataCapturePlans,
        metadataSourceSites,
        derivedSourceCapturePlans,
        feedProjectionCapturePlans,
      );
      const augmentFeedProjectionCaptures = (
        capture: ReturnType<typeof captureDependencies>,
      ): ReturnType<typeof captureDependencies> => {
        const captures = new Map(capture.captures.map((item) => [item.id, item] as const));
        const reconstructions = new Map(
          capture.reconstructions.map((item) => [item.binding.id, item] as const),
        );

        for (const factory of capture.sourceFactories) {
          const projection = feedProjectionCapturePlans.get(factory.expression);

          if (!projection) continue;

          for (const item of projection.captures) {
            const previous = captures.get(item.id);

            if (
              previous &&
              (previous.kind !== item.kind ||
                previous.mutable !== item.mutable ||
                previous.sourceUseId !== item.sourceUseId ||
                previous.sourceComponentId !== item.sourceComponentId ||
                previous.sourceProjection !== item.sourceProjection ||
                previous.sourceUseAlias !== item.sourceUseAlias)
            )
              throw new TypeError("A Feed projection recipe has conflicting lexical captures");

            if (!previous) captures.set(item.id, item);
          }

          for (const item of projection.reconstructions) {
            const previous = reconstructions.get(item.binding.id);

            if (
              previous &&
              (previous.expression !== item.expression ||
                previous.declaration !== item.declaration ||
                previous.sourceUseId !== item.sourceUseId)
            )
              throw new TypeError(
                "A Feed projection recipe has conflicting function reconstructions",
              );

            if (!previous) reconstructions.set(item.binding.id, item);
          }
        }

        return {
          ...capture,
          captures: [...captures.values()],
          reconstructions: [...reconstructions.values()],
        };
      };
      const inspect = (node: unknown, location: string, root = false): void => {
        if (Array.isArray(node)) {
          node.forEach((item, index) => inspect(item, `${location}/${index}`));

          return;
        }

        if (!isRecord(node)) return;

        if (!root && isFunction(node)) return;

        if (isCanonicalChild(node as unknown as CanonicalExpression)) {
          const child = node as unknown as CanonicalChild;

          operations.push({ id: child.occurrence, kind: child.kind });

          if (
            child.kind === "await-child" ||
            child.kind === "raw-html" ||
            (child.kind === "element" &&
              child.attributes.some(
                (item) =>
                  item.kind === "event" || (item.kind !== "static" && item.mode === "binding"),
              )) ||
            captureDependencies(child, bindings, clients, [], asyncBoundaryBindings).captures.some(
              (capture) => capture.kind === "state" || capture.kind === "props",
            )
          )
            behavior = true;
        }

        const effect =
          node.kind === "call" &&
          clientOperation(node as unknown as CanonicalExpression, clients, bindings) === "effect";

        if (
          node.kind === "call" &&
          clientOperation(node as unknown as CanonicalExpression, clients, bindings) === "state"
        )
          stateSites.set(node, `${id}/${location}`);

        if (effect || node.kind === "return") {
          const expression = effect
            ? (node as unknown as CanonicalExpression)
            : ((node.argument ?? null) as CanonicalExpression | CanonicalChild | null);
          const capture = augmentFeedProjectionCaptures(
            captureDependencies(
              expression,
              bindings,
              clients,
              diagnostics,
              asyncBoundaryBindings,
              componentSourceUseSites,
              componentUnresolvedOperationSites,
              false,
              feedProjectionCapturePlans,
            ),
          );

          continuations.push({
            id: `${id}/${location}`,
            kind: effect ? "effect" : "render",
            source: node as unknown as CanonicalStatement | CanonicalExpression,
            value: expression,
            captures: effect
              ? capture.captures
              : bindRenderedArrayAliases(
                  capture.captures,
                  capture.reconstructions,
                  bindings,
                  source,
                  metadataBridgeScopes,
                ),
            reconstructions: capture.reconstructions,
            sourceUses: capture.sourceUses,
            unresolvedOperations: capture.unresolvedOperations,
            sourceFactories: capture.sourceFactories,
            span: node.span as SourceSpan,
          });

          if (effect) behavior = true;
        }

        for (const [key, child] of Object.entries(node))
          if (key !== "span" && key !== "diagnostics") inspect(child, `${location}/${key}`);
      };

      if (source.kind === "arrow" && source.expressionBody) {
        const capture = augmentFeedProjectionCaptures(
          captureDependencies(
            source.body as CanonicalExpression | CanonicalChild,
            bindings,
            clients,
            diagnostics,
            asyncBoundaryBindings,
            componentSourceUseSites,
            componentUnresolvedOperationSites,
            false,
            feedProjectionCapturePlans,
          ),
        );

        continuations.push({
          id: `${id}/expression`,
          kind: "render",
          source,
          value: source.body as CanonicalExpression | CanonicalChild,
          ...capture,
          captures: bindRenderedArrayAliases(
            capture.captures,
            capture.reconstructions,
            bindings,
            source,
            metadataBridgeScopes,
          ),
          span: source.span,
        });
      }

      inspect(source.body, "body", true);

      if (!(source.kind === "arrow" && source.expressionBody)) {
        const capture = captureDependencies(
          null,
          bindings,
          clients,
          diagnostics,
          asyncBoundaryBindings,
          componentSourceUseSites,
          componentUnresolvedOperationSites,
        );

        continuations.push({
          id: `${id}/fallthrough`,
          kind: "render",
          source,
          value: null,
          ...capture,
          span: source.span,
        });
      }

      if (checkedOperationCalls && !(source.kind === "arrow" && source.expressionBody))
        bindDormantMutationCaptures(
          source.body as CanonicalStatementBlock,
          componentId,
          continuations,
          bindings,
          metadataBridgeScopes,
          checkedOperationCalls,
        );

      const propsParameter = source.parameters[0];
      const authoredParameterStart = propsParameter
        ? (mapAuthoredOffset?.(propsParameter.span.start) ?? propsParameter.span.start)
        : undefined;
      const propsSchema =
        authoredParameterStart === undefined
          ? undefined
          : componentProps?.byParameterStart[String(authoredParameterStart)]?.props;

      components.set(source, {
        id,
        ...("name" in source && source.name ? { name: source.name } : {}),
        ...(source.parameters[0]
          ? {
              propsParameterStart: source.parameters[0].span.start,
              authoredPropsParameterStart:
                mapAuthoredOffset?.(source.parameters[0].span.start) ??
                source.parameters[0].span.start,
              ...(propsSchema ? { propsSchema } : {}),
            }
          : {}),
        source,
        behavior,
        continuations,
        operations,
        stateSites,
        sourceUseSites: componentSourceUseSites,
        unresolvedOperationSites: componentUnresolvedOperationSites,
        metadataSourceSites,
        metadataSourceRootSites,
        metadataCapturePlans,
        derivedSourceCapturePlans,
        feedProjectionCapturePlans,
        metadataBridgeScopes,
      });
    }

    for (const [key, child] of Object.entries(value))
      if (key !== "span" && key !== "diagnostics") discover(child, `${path}/${key}`);
  };

  discover(module.body, "body");

  const reassignedBindings = new Set<string>();
  const writeTargets = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const child of value) writeTargets(child);

      return;
    }

    if (!isRecord(value)) return;

    if (value.kind === "identifier" && typeof value.referenceId === "string") {
      reassignedBindings.add(value.referenceId);

      return;
    }

    if (value.kind === "member") return;

    if (value.kind === "array") {
      if (Array.isArray(value.elements)) {
        for (const element of value.elements)
          if (isRecord(element))
            writeTargets(element.kind === "spread" ? element.argument : element);
      }

      return;
    }

    if (value.kind === "object") {
      if (Array.isArray(value.properties)) {
        for (const property of value.properties)
          if (isRecord(property))
            writeTargets(property.kind === "spread" ? property.argument : property.value);
      }

      return;
    }

    if (value.kind === "default") writeTargets(value.left);
    else if (value.kind === "rest") writeTargets(value.argument);
  };
  const collectWrites = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const child of value) collectWrites(child);

      return;
    }

    if (!isRecord(value)) return;

    if (value.kind === "assignment" && "operator" in value) writeTargets(value.left);
    else if (value.kind === "assignment" && "target" in value) writeTargets(value.target);
    else if (value.kind === "unary" && ["++", "--", "delete"].includes(String(value.operator)))
      writeTargets(value.argument);

    for (const [key, child] of Object.entries(value))
      if (key !== "span" && key !== "diagnostics") collectWrites(child);
  };

  collectWrites(module.body);

  const descriptions = [...components.values()].map(
    ({
      source: _source,
      stateSites: _stateSites,
      sourceUseSites: _sourceUseSites,
      unresolvedOperationSites: _unresolvedOperationSites,
      metadataSourceSites: _metadataSourceSites,
      metadataSourceRootSites: _metadataSourceRootSites,
      metadataCapturePlans: _metadataCapturePlans,
      derivedSourceCapturePlans: _derivedSourceCapturePlans,
      feedProjectionCapturePlans: _feedProjectionCapturePlans,
      metadataBridgeScopes: _metadataBridgeScopes,
      propsSchema: _propsSchema,
      ...component
    }) => ({
      ...component,
      continuations: component.continuations.map(
        ({ id, kind, captures, sourceUses, unresolvedOperations }) => ({
          id,
          kind,
          captures,
          sourceUses,
          unresolvedOperations,
        }),
      ),
    }),
  );
  const componentByBinding = new Map<string, string>();

  for (const binding of bindings.values()) {
    if (!binding.module) continue;

    const source =
      binding.declaration ??
      (binding.initializer && !isCanonicalChild(binding.initializer)
        ? binding.initializer
        : undefined);
    const component = source ? components.get(source) : undefined;

    if (component) componentByBinding.set(binding.id, component.id);
  }

  const componentFromBinding = (
    bindingId: string | undefined,
    visited = new Set<string>(),
  ): string | undefined => {
    if (!bindingId || visited.has(bindingId)) return undefined;

    const binding = bindings.get(bindingId);

    if (reassignedBindings.has(bindingId) || (binding?.mutable && !binding.declaration))
      return undefined;

    const direct = componentByBinding.get(bindingId);

    if (direct) return direct;

    visited.add(bindingId);
    if (binding?.declaration) return components.get(binding.declaration)?.id;

    const value = binding?.initializer;

    if (!value || isCanonicalChild(value)) return undefined;

    return componentFromValue(value, visited);
  };
  const componentFromValue = (
    expression: CanonicalExpression,
    visited: Set<string>,
  ): string | undefined => {
    const value = expression.kind === "sequence" ? expression.expressions.at(-1) : expression;

    if (!value) return undefined;

    if (value.kind === "arrow" || value.kind === "function-expression")
      return components.get(value)?.id;

    if (value.kind === "identifier") return componentFromBinding(value.referenceId, visited);

    return undefined;
  };

  const exportedComponents = new Map<string, string>();
  const ambiguousExports = new Set<string>();
  const addComponentExport = (name: string, componentId: string | undefined): void => {
    if (!componentId) return;

    if (exportedComponents.has(name)) {
      if (exportedComponents.get(name) === componentId) return;

      ambiguousExports.add(name);
      exportedComponents.delete(name);
      return;
    }

    if (!ambiguousExports.has(name)) exportedComponents.set(name, componentId);
  };
  const addExport = (name: string, bindingId: string | undefined): void =>
    addComponentExport(name, componentFromBinding(bindingId));

  for (const statement of module.body) {
    if (statement.kind === "export") {
      for (const binding of statement.exportedBindings ?? [])
        addExport(binding.exported, binding.referenceId);

      if (statement.exportKind === "default" && statement.declaration.kind === "expression") {
        addComponentExport(
          "default",
          componentFromValue(statement.declaration.expression, new Set()),
        );
      } else if (statement.exportKind === "default" && statement.declaration.kind === "function") {
        addComponentExport(
          "default",
          statement.declaration.bindingId && reassignedBindings.has(statement.declaration.bindingId)
            ? undefined
            : (components.get(statement.declaration)?.id ??
                componentFromBinding(statement.declaration.bindingId)),
        );
      }
    } else if (statement.kind === "export-list" && statement.source === null) {
      for (const specifier of statement.specifiers)
        addExport(specifier.exported, specifier.referenceId);
    }
  }

  const exports = [...exportedComponents].map(([exported, componentId]) => ({
    exported,
    componentId,
  }));

  return {
    plan: {
      version: 1,
      moduleId: module.filename,
      semanticHash,
      behavior: descriptions.some((component) => component.behavior),
      components: descriptions,
      exports,
      graphCreations,
      sourceUses,
      unresolvedOperations,
    },
    components,
    diagnostics,
    graphCalls,
    sourceUseSites,
    unresolvedOperationSites,
  };
}

function graphReference(
  expression: CanonicalExpression,
  expected: "factory" | "namespace",
  imports: ReadonlyMap<string, "factory" | "namespace">,
  bindings: ReadonlyMap<string, Binding>,
  visited = new Set<string>(),
): boolean {
  if (expression.kind === "sequence") {
    const final = expression.expressions.at(-1);

    return final ? graphReference(final, expected, imports, bindings, visited) : false;
  }

  if (expression.kind === "identifier") {
    const id = expression.referenceId ?? "";

    if (imports.get(id) === expected) return true;

    if (visited.has(id)) return false;

    visited.add(id);

    const binding = bindings.get(id);
    const initializer = binding?.initializer;

    return binding?.mutable !== true && initializer && !isCanonicalChild(initializer)
      ? graphReference(initializer, expected, imports, bindings, visited)
      : false;
  }

  return (
    expected === "factory" &&
    expression.kind === "member" &&
    ((!expression.computed &&
      expression.property.kind === "identifier" &&
      expression.property.name === "createGraph") ||
      (expression.computed &&
        expression.property.kind === "literal" &&
        expression.property.value === "createGraph")) &&
    graphReference(expression.object, "namespace", imports, bindings, visited)
  );
}

function graphOptionsQualification(
  expression: Extract<CanonicalExpression, { kind: "call" }>,
): GraphCreationDescription["reason"] {
  const options = expression.arguments[0];

  if (expression.optional || expression.arguments.length !== 1 || options?.kind === "spread")
    return "argument-shape";

  if (!options || options.kind !== "object") return "opaque-options";

  for (const property of options.properties) {
    if (property.kind === "spread") continue;

    if (property.propertyKind === "get" || property.propertyKind === "set")
      return "accessor-options";

    if (
      property.key === "__proto__" &&
      !property.computed &&
      !property.shorthand &&
      !property.method
    )
      return "prototype-options";
  }
}

/** Resolve factory references and immutable aliases, without treating returned accessors as factories. */
export function clientOperation(
  expression: CanonicalExpression,
  clients: ReadonlyMap<string, ClientReference>,
  bindings: ReadonlyMap<string, Binding> = new Map(),
  visited = new Set<string>(),
): string | undefined {
  if (expression.kind === "call")
    return clientOperation(expression.callee, clients, bindings, visited);

  if (expression.kind === "identifier") {
    const id = expression.referenceId ?? "";
    const client = clients.get(id);

    if (client?.kind === "operation") return client.operation;

    if (visited.has(id)) return;

    visited.add(id);

    const binding = bindings.get(id);
    const initializer = binding?.initializer;

    return binding?.mutable !== true &&
      initializer &&
      initializer.kind !== "call" &&
      !isCanonicalChild(initializer)
      ? clientOperation(initializer, clients, bindings, visited)
      : undefined;
  }

  if (
    expression.kind === "member" &&
    !expression.computed &&
    expression.property.kind === "identifier" &&
    clientNamespace(expression.object, clients, bindings)
  )
    return expression.property.name;
}

function clientNamespace(
  expression: CanonicalExpression,
  clients: ReadonlyMap<string, ClientReference>,
  bindings: ReadonlyMap<string, Binding>,
  visited = new Set<string>(),
): boolean {
  if (expression.kind !== "identifier") return false;

  const id = expression.referenceId ?? "";

  if (clients.get(id)?.kind === "namespace") return true;

  if (visited.has(id)) return false;

  visited.add(id);

  const binding = bindings.get(id);
  const initializer = binding?.initializer;

  return binding?.mutable !== true && initializer && !isCanonicalChild(initializer)
    ? clientNamespace(initializer, clients, bindings, visited)
    : false;
}

function bindDormantMutationCaptures(
  body: CanonicalStatementBlock,
  componentId: string,
  continuations: AnalyzedRenderContinuation[],
  bindings: ReadonlyMap<string, Binding>,
  metadataBridgeScopes: ReadonlyMap<object, readonly RenderCapture[]>,
  checkedOperationCalls: WeakMap<object, OperationCallMetadata>,
): void {
  const tasks = new Map<string, RenderMutationTaskCapture>();

  // A direct body declaration executes at most once per component occurrence.
  for (const statement of body.body) {
    if (statement.kind !== "variable" || statement.declarationKind !== "const") continue;

    for (const { pattern, initializer } of statement.declarations) {
      if (
        pattern.kind !== "identifier" ||
        !pattern.bindingId ||
        initializer?.kind !== "call" ||
        initializer.optional ||
        initializer.arguments.length !== 0 ||
        checkedOperationCalls.get(initializer)?.kind !== "mutation"
      )
        continue;

      const callee = initializer.callee;

      if (
        callee.kind !== "member" ||
        callee.computed ||
        callee.optional ||
        callee.property.kind !== "identifier" ||
        callee.object.kind !== "identifier" ||
        !callee.object.referenceId ||
        bindings.get(callee.object.referenceId)?.imported !== true
      )
        continue;

      tasks.set(
        pattern.bindingId,
        Object.freeze({
          componentId,
          useId: componentId + "/mutation:" + String(initializer.span.start),
          importedBindingId: callee.object.referenceId,
          memberName: callee.property.name,
        }),
      );
    }
  }

  // Metadata uses their own lexical bridge and are outside this capture path.
  for (const captures of metadataBridgeScopes.values())
    for (const capture of captures) tasks.delete(capture.id);

  if (!tasks.size) return;

  for (const [index, continuation] of continuations.entries()) {
    const captures = continuation.captures.map((capture) => {
      const mutationTask = tasks.get(capture.id);

      return mutationTask && capture.kind === "value" && !capture.mutable && !capture.sourceUseId
        ? { ...capture, mutationTask }
        : capture;
    });

    continuations[index] = { ...continuation, captures };
  }
}

function clientValueOperation(
  expression: CanonicalExpression,
  clients: ReadonlyMap<string, ClientReference>,
  bindings: ReadonlyMap<string, Binding>,
  visited = new Set<string>(),
): string | undefined {
  if (expression.kind === "call") return clientOperation(expression, clients, bindings);

  if (expression.kind !== "identifier") return;

  const id = expression.referenceId ?? "";

  if (visited.has(id)) return;

  visited.add(id);

  const initializer = bindings.get(id)?.initializer;

  return initializer && !isCanonicalChild(initializer)
    ? clientValueOperation(initializer, clients, bindings, visited)
    : undefined;
}

interface ResolvedClientSourceFactory {
  readonly factory: RenderSourceFactory & { readonly use: RenderSourceUsePlanEntry };
  readonly sourceProjection: "accessor" | "native";
}

function resolveClientSourceFactory(
  expression: CanonicalExpression | CanonicalChild | null | undefined,
  sourceUseSites: ReadonlyMap<object, RenderSourceUsePlanEntry>,
  clients: ReadonlyMap<string, ClientReference>,
  bindings: ReadonlyMap<string, Binding>,
  visited = new Set<string>(),
): ResolvedClientSourceFactory | undefined {
  if (!expression || isCanonicalChild(expression)) return;

  if (expression.kind === "call") {
    const use = sourceUseSites.get(expression);
    const operation = clientOperation(expression, clients, bindings);

    if (
      use &&
      !("resolution" in use) &&
      (use.kind === "state" || use.kind === "derived") &&
      operation === use.kind
    )
      return {
        factory: { use, expression, clientOperation: operation },
        sourceProjection: "accessor",
      };

    return;
  }

  if (expression.kind === "member") {
    if (
      expression.computed ||
      expression.optional ||
      expression.property.kind !== "identifier" ||
      expression.property.name !== "source"
    )
      return;

    const accessor = resolveClientSourceFactory(
      expression.object,
      sourceUseSites,
      clients,
      bindings,
      visited,
    );

    return accessor?.sourceProjection === "accessor"
      ? { factory: accessor.factory, sourceProjection: "native" }
      : undefined;
  }

  if (expression.kind !== "identifier") return;

  const id = expression.referenceId ?? "";

  if (!id || visited.has(id)) return;
  visited.add(id);
  const binding = bindings.get(id);

  if (!binding || binding.mutable || !binding.initializer) return;

  return resolveClientSourceFactory(
    binding.initializer,
    sourceUseSites,
    clients,
    bindings,
    visited,
  );
}

function positionedBaseFeedUse(
  expression: CanonicalExpression | CanonicalChild | null | undefined,
  sourceUseSites: ReadonlyMap<object, RenderSourceUsePlanEntry>,
  bindings: ReadonlyMap<string, Binding>,
  visited = new Set<string>(),
): RenderSourceUsePlanEntry | undefined {
  if (!expression || isCanonicalChild(expression)) return;

  if (expression.kind === "call") {
    const use = sourceUseSites.get(expression);
    const callee = expression.callee;

    if (
      !use ||
      "resolution" in use ||
      use.kind !== "feed" ||
      expression.optional ||
      callee.kind !== "member" ||
      callee.computed ||
      callee.optional ||
      callee.property.kind !== "identifier" ||
      callee.property.name === "project" ||
      callee.object.kind !== "identifier"
    )
      return;

    return use;
  }

  if (expression.kind !== "identifier") return;
  const id = expression.referenceId ?? "";

  if (!id || visited.has(id)) return;
  const binding = bindings.get(id);

  if (
    !binding ||
    binding.mutable ||
    binding.imported ||
    binding.module ||
    !binding.initializer ||
    isCanonicalChild(binding.initializer)
  )
    return;

  visited.add(id);
  return positionedBaseFeedUse(binding.initializer, sourceUseSites, bindings, visited);
}

function feedProjectionStepHasUnsupportedLexical(
  step: Extract<CanonicalExpression, { kind: "arrow" | "function-expression" }>,
): boolean {
  const rootArrow = step.kind === "arrow";
  const visit = (value: unknown, lexicalThis: boolean): boolean => {
    if (Array.isArray(value)) return value.some((item) => visit(item, lexicalThis));
    if (!isRecord(value)) return false;
    if (value === step) lexicalThis = rootArrow;
    if (value.kind === "super") return true;
    if (lexicalThis && (value.kind === "this" || value.kind === "new-target")) return true;

    if (
      lexicalThis &&
      value.kind === "identifier" &&
      (value.name === "arguments" || value.referenceId === "unresolved/arguments")
    )
      return true;

    if (
      value.kind === "call" &&
      isRecord(value.callee) &&
      value.callee.kind === "identifier" &&
      value.callee.name === "eval"
    )
      return true;

    const nestedLexicalThis =
      value !== step && value.kind === "function-expression" ? false : lexicalThis;

    for (const [key, child] of Object.entries(value))
      if (key !== "span" && key !== "diagnostics" && visit(child, nestedLexicalThis)) return true;

    return false;
  };

  return visit(step, rootArrow);
}

function createFeedProjectionCapturePlan(
  expression: CanonicalExpression,
  use: RenderSourceUse,
  bindings: ReadonlyMap<string, Binding>,
  clients: ReadonlyMap<string, ClientReference>,
  asyncBoundaryBindings: AsyncBoundaryBindings,
  sourceUseSites: ReadonlyMap<object, RenderSourceUsePlanEntry>,
  unresolvedOperationSites: ReadonlyMap<object, UnresolvedRenderOperation>,
): FeedProjectionCapturePlan | undefined {
  if (
    use.kind !== "feed" ||
    typeof use.component !== "string" ||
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
    callee.property.name !== "project"
  )
    return;

  const baseUse = positionedBaseFeedUse(callee.object, sourceUseSites, bindings);
  const policy = expression.arguments[0];

  if (
    !baseUse ||
    baseUse.kind !== "feed" ||
    baseUse.component !== use.component ||
    !policy ||
    policy.kind !== "object" ||
    policy.properties.length !== 3
  )
    return;

  const fields = new Map<string, CanonicalExpression>();

  for (const property of policy.properties) {
    if (
      property.kind !== "property" ||
      property.computed ||
      typeof property.key !== "string" ||
      property.key === "__proto__" ||
      property.method === true ||
      (property.propertyKind !== undefined && property.propertyKind !== "init") ||
      fields.has(property.key)
    )
      return;

    fields.set(property.key, property.value);
  }

  const kind = fields.get("kind");
  const initial = fields.get("initial");
  const step = fields.get("step");

  if (
    !kind ||
    kind.kind !== "literal" ||
    kind.value !== "reduce" ||
    !initial ||
    !step ||
    (step.kind !== "arrow" && step.kind !== "function-expression") ||
    step.async ||
    (step.kind === "function-expression" && step.generator)
  )
    return;

  if (feedProjectionStepHasUnsupportedLexical(step)) return;

  const callback = captureDependencies(
    step,
    bindings,
    clients,
    [],
    asyncBoundaryBindings,
    sourceUseSites,
    unresolvedOperationSites,
    true,
  );

  if (
    callback.sourceFactories.length > 0 ||
    callback.sourceUses.length > 0 ||
    callback.unresolvedOperations.length > 0
  )
    return;

  return {
    use,
    baseUse,
    expression,
    policy,
    step,
    captures: callback.captures,
    reconstructions: callback.reconstructions,
  };
}

function captureDependencies(
  value: unknown,
  bindings: ReadonlyMap<string, Binding>,
  clients: ReadonlyMap<string, ClientReference>,
  diagnostics: CompilerDiagnostic[],
  asyncBoundaryBindings: AsyncBoundaryBindings,
  sourceUseSites: ReadonlyMap<object, RenderSourceUsePlanEntry> = new Map(),
  unresolvedOperationSites: ReadonlyMap<object, UnresolvedRenderOperation> = new Map(),
  metadataSourceBindings = false,
  feedProjectionPlans: ReadonlyMap<object, FeedProjectionCapturePlan> = new Map(),
): {
  captures: RenderCapture[];
  reconstructions: RenderReconstruction[];
  sourceUses: RenderSourceUsePlanEntry[];
  unresolvedOperations: UnresolvedRenderOperation[];
  sourceFactories: RenderSourceFactory[];
} {
  const captures = new Map<string, RenderCapture>();
  const reconstructions = new Map<string, RenderReconstruction>();
  const usedSourceUses = new Map<string, RenderSourceUsePlanEntry>();
  const usedUnresolvedOperations = new Map<string, UnresolvedRenderOperation>();
  const sourceFactories = new Map<string, RenderSourceFactory>();
  const visited = new Set<string>();
  const local = new Map<string, Binding>();

  indexBindings(value, local, false);

  const visit = (node: unknown, componentSlots = true, deferred = false): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item, componentSlots, deferred);

      return;
    }

    if (!isRecord(node)) return;
    const insideDeferredCallback = deferred || isFunction(node);

    if (node.kind === "call") {
      const use = sourceUseSites.get(node);

      if (use) {
        usedSourceUses.set(use.id, use);
        const resolvedClientOperation = clientOperation(
          node as unknown as CanonicalExpression,
          clients,
          bindings,
        );
        const metadataSource = resolvedClientOperation === "metadata";

        if (
          !insideDeferredCallback &&
          !metadataSource &&
          (use.kind === "state" ||
            use.kind === "derived" ||
            use.kind === "query" ||
            use.kind === "channel" ||
            use.kind === "feed") &&
          !("resolution" in use) &&
          !sourceFactories.has(use.id)
        )
          sourceFactories.set(use.id, {
            use,
            expression: node as unknown as CanonicalExpression,
            ...(resolvedClientOperation === undefined
              ? {}
              : { clientOperation: resolvedClientOperation }),
          });
      }

      const unresolvedOperation = unresolvedOperationSites.get(node);

      if (unresolvedOperation)
        usedUnresolvedOperations.set(unresolvedOperation.id, unresolvedOperation);
    }

    if (
      componentSlots &&
      node.kind === "component" &&
      !isAsyncBoundaryReference(node.reference, asyncBoundaryBindings)
    ) {
      const inputs = componentResumeChildren(
        node as unknown as Extract<CanonicalChild, { kind: "component" }>,
      );

      for (const child of inputs) visit(child, componentSlots, insideDeferredCallback);

      return;
    }

    if (node.kind === "identifier" && typeof node.referenceId === "string") {
      const id = node.referenceId;
      const binding = bindings.get(id);

      // Only owner-local values belong in a response graph; module bindings remain live ESM references.
      if (
        !binding ||
        binding.imported ||
        binding.module ||
        local.has(id) ||
        clients.has(id) ||
        visited.has(id)
      )
        return;

      visited.add(id);

      const initializer = binding.initializer;
      const operation =
        initializer && !isCanonicalChild(initializer)
          ? clientValueOperation(initializer, clients, bindings)
          : undefined;
      const resolvedInitializer = binding.mutable
        ? undefined
        : resolveClientSourceFactory(initializer, sourceUseSites, clients, bindings);
      const resolvedInitializerFactory = resolvedInitializer?.factory;
      const initializerUse =
        initializer && typeof initializer === "object"
          ? (sourceUseSites.get(initializer) ?? resolvedInitializerFactory?.use)
          : resolvedInitializerFactory?.use;
      const initializerIsMetadataSource =
        initializer?.kind === "call" &&
        clientOperation(initializer, clients, bindings) === "metadata";
      const awaitedQueryCall =
        initializer?.kind === "await" && initializer.expression.kind === "call"
          ? initializer.expression
          : undefined;
      const awaitedQueryUse = awaitedQueryCall ? sourceUseSites.get(awaitedQueryCall) : undefined;
      const projectedFeedUse =
        !binding.mutable &&
        initializer?.kind === "call" &&
        !initializer.optional &&
        initializerUse &&
        !("resolution" in initializerUse) &&
        initializerUse.kind === "feed" &&
        initializer.callee.kind === "member" &&
        !initializer.callee.computed &&
        !initializer.callee.optional &&
        initializer.callee.property.kind === "identifier" &&
        initializer.callee.property.name === "project" &&
        feedProjectionPlans.has(initializer)
          ? initializerUse
          : undefined;

      // A rendered projection can be the only reference to its checked base.
      if (
        projectedFeedUse &&
        initializer?.kind === "call" &&
        initializer.callee.kind === "member"
      ) {
        const base = positionedBaseFeedUse(initializer.callee.object, sourceUseSites, bindings);

        if (!base || base !== feedProjectionPlans.get(initializer)?.baseUse)
          throw new TypeError("A captured Feed projection lost its checked base");

        usedSourceUses.set(base.id, base);
      }

      const baseFeedUse =
        !binding.mutable &&
        initializer?.kind === "call" &&
        !initializer.optional &&
        initializerUse &&
        !("resolution" in initializerUse) &&
        initializerUse.kind === "feed" &&
        initializer.callee.kind === "member" &&
        !initializer.callee.computed &&
        !initializer.callee.optional &&
        initializer.callee.object.kind === "identifier" &&
        bindings.get(initializer.callee.object.referenceId ?? "")?.imported === true &&
        initializer.callee.property.kind === "identifier" &&
        initializer.callee.property.name !== "project"
          ? initializerUse
          : undefined;
      const channelUse =
        !binding.mutable &&
        initializer?.kind === "call" &&
        !initializer.optional &&
        initializerUse &&
        !("resolution" in initializerUse) &&
        initializerUse.kind === "channel" &&
        initializer.callee.kind === "member" &&
        !initializer.callee.computed &&
        !initializer.callee.optional &&
        initializer.callee.object.kind === "identifier" &&
        bindings.get(initializer.callee.object.referenceId ?? "")?.imported === true &&
        initializer.callee.property.kind === "identifier" &&
        initializer.arguments.length === 1 &&
        initializer.arguments[0]?.kind !== "spread"
          ? initializerUse
          : undefined;

      if (baseFeedUse && typeof baseFeedUse.component !== "string")
        throw new TypeError("A base Feed capture has no exact checked component identity");

      const initializerFactories = initializer
        ? collectNodeSourceFactories(initializer, sourceUseSites, clients, bindings)
        : [];

      if (
        resolvedInitializerFactory &&
        !initializerFactories.some(
          (factory) => factory.use.id === resolvedInitializerFactory.use.id,
        )
      )
        initializerFactories.push(resolvedInitializerFactory);

      if (initializer) {
        for (const use of collectNodeSourceUses(initializer, sourceUseSites))
          usedSourceUses.set(use.id, use);

        for (const operation of collectNodeUnresolvedOperations(
          initializer,
          unresolvedOperationSites,
        ))
          usedUnresolvedOperations.set(operation.id, operation);
      }

      if (initializerUse) usedSourceUses.set(initializerUse.id, initializerUse);
      const sourceUseId =
        !initializerIsMetadataSource &&
        initializerUse &&
        !("resolution" in initializerUse) &&
        (initializerUse.kind === "state" ||
          initializerUse.kind === "derived" ||
          initializerUse.kind === "query" ||
          initializerUse.kind === "channel" ||
          initializerUse.kind === "feed")
          ? initializerUse.id
          : awaitedQueryUse &&
              !("resolution" in awaitedQueryUse) &&
              awaitedQueryUse.kind === "query"
            ? awaitedQueryUse.id
            : undefined;

      if (initializerUse && !("resolution" in initializerUse) && initializerUse.kind === "query")
        visit(initializer, true, true);
      else if (
        awaitedQueryUse &&
        !("resolution" in awaitedQueryUse) &&
        awaitedQueryUse.kind === "query"
      )
        visit(awaitedQueryCall, true, true);

      if (
        awaitedQueryUse &&
        !("resolution" in awaitedQueryUse) &&
        awaitedQueryUse.kind === "query"
      ) {
        usedSourceUses.set(awaitedQueryUse.id, awaitedQueryUse);
        sourceFactories.set(awaitedQueryUse.id, {
          use: awaitedQueryUse,
          expression: awaitedQueryCall as CanonicalExpression,
        });
      }

      for (const factory of initializerFactories) {
        const directBinding =
          initializer === factory.expression &&
          !(
            factory.expression.kind === "call" &&
            clientOperation(factory.expression, clients, bindings) === "metadata"
          );

        sourceFactories.set(
          factory.use.id,
          directBinding ? { ...factory, bindingId: id, bindingName: binding.name } : factory,
        );
      }

      if (sourceUseId && initializerUse) usedSourceUses.set(sourceUseId, initializerUse);

      if (
        awaitedQueryUse &&
        !("resolution" in awaitedQueryUse) &&
        awaitedQueryUse.kind === "query" &&
        typeof awaitedQueryUse.component !== "string"
      )
        throw new TypeError("An awaited Query capture has no exact checked component identity");

      const description: RenderCapture = {
        id,
        name: binding.name,
        kind: binding.parameter ? "props" : operation === "state" ? "state" : "value",
        mutable: binding.mutable === true,
        ...(sourceUseId === undefined ? {} : { sourceUseId }),
        ...(sourceUseId === undefined || !resolvedInitializer
          ? {}
          : { sourceProjection: resolvedInitializer.sourceProjection }),
        ...(awaitedQueryUse &&
        !("resolution" in awaitedQueryUse) &&
        awaitedQueryUse.kind === "query"
          ? { sourceUseAlias: "awaited" as const, sourceComponentId: awaitedQueryUse.component! }
          : projectedFeedUse
            ? {
                sourceUseAlias: "projected-feed" as const,
                sourceComponentId: projectedFeedUse.component!,
              }
            : baseFeedUse
              ? { sourceUseAlias: "base-feed" as const, sourceComponentId: baseFeedUse.component! }
              : channelUse
                ? { sourceUseAlias: "channel" as const, sourceComponentId: channelUse.component! }
                : {}),
      };
      const executable =
        initializer && (initializer.kind === "arrow" || initializer.kind === "function-expression");
      const metadataDerivedSource =
        metadataSourceBindings && operation === "derived" && sourceUseId !== undefined;

      if (
        binding.declaration ||
        executable ||
        (initializer && isCanonicalChild(initializer)) ||
        (operation === "derived" && !metadataDerivedSource)
      ) {
        if (binding.module && (binding.declaration || executable)) return;

        reconstructions.set(id, {
          binding: description,
          ...(binding.declaration ? { declaration: binding.declaration } : {}),
          ...(initializer ? { expression: initializer } : {}),
          ...(sourceUseId === undefined ? {} : { sourceUseId }),
        });

        indexBindings(binding.declaration ?? initializer, local, false);

        visit(binding.declaration ?? initializer, true, insideDeferredCallback);

        return;
      }

      if (metadataDerivedSource) {
        captures.set(id, description);
        return;
      }

      if (initializer && knownUnsupported(initializer, operation === "state", bindings))
        diagnostics.push({
          code: "HES-RESUME-TRANSFER",
          severity: "error",
          message: `Captured binding ${binding.name} contains a value that cannot be transferred for browser resumption.`,
          span: binding.span,
        });

      if (operation === "state" && initializer && !isCanonicalChild(initializer))
        visit(initializer);

      captures.set(id, description);
    }

    // Structural factories still evaluate their captured component inputs.
    const nestedSlots = componentSlots && node.kind !== "list" && node.kind !== "conditional";

    for (const [key, child] of Object.entries(node))
      if (key !== "span" && key !== "diagnostics")
        visit(child, nestedSlots, insideDeferredCallback);
  };

  visit(value);

  return {
    captures: [...captures.values()],
    reconstructions: [...reconstructions.values()].reverse(),
    sourceUses: [...usedSourceUses.values()],
    unresolvedOperations: [...usedUnresolvedOperations.values()],
    sourceFactories: orderSourceFactories(
      [...sourceFactories.values()],
      sourceUseSites,
      [...captures.values()],
      [...reconstructions.values()],
    ),
  };
}

/** Caller-owned JSX output still attaches when the callee's recorded slot is claimed. */
export function componentResumeChildren(
  component: Extract<CanonicalChild, { kind: "component" }>,
): readonly CanonicalChild[] {
  return component.props.flatMap((prop) =>
    prop.kind === "children"
      ? prop.children
      : prop.kind === "fallback" || prop.kind === "rendered"
        ? [prop.child]
        : [],
  );
}

function bindRenderedArrayAliases(
  captures: readonly RenderCapture[],
  reconstructions: readonly RenderReconstruction[],
  bindings: ReadonlyMap<string, Binding>,
  owner: ComponentSource,
  metadataBridgeScopes: ReadonlyMap<object, readonly RenderCapture[]>,
): readonly RenderCapture[] {
  const candidates = new Map<string, { captureId: string; fragment: CanonicalChild }[]>();

  for (const capture of captures) {
    const alias = bindings.get(capture.id);
    const initializer = alias?.initializer;

    if (
      capture.kind !== "value" ||
      capture.mutable ||
      capture.sourceUseId ||
      [...metadataBridgeScopes.values()].some((items) =>
        items.some((item) => item.id === capture.id),
      ) ||
      !alias?.directConst ||
      alias.ownerFunction !== owner ||
      !initializer ||
      isCanonicalChild(initializer) ||
      initializer.kind !== "identifier" ||
      !initializer.referenceId ||
      initializer.referenceId === capture.id
    )
      continue;

    const target = bindings.get(initializer.referenceId);
    const reconstruction = reconstructions.find(
      (item) => item.binding.id === initializer.referenceId,
    );
    const fragment = target?.initializer;

    if (
      !target?.directConst ||
      target.ownerFunction !== owner ||
      !fragment ||
      !isCanonicalChild(fragment) ||
      fragment.kind !== "fragment" ||
      !fragment.children.length ||
      !reconstruction ||
      reconstruction.expression !== fragment ||
      reconstruction.sourceUseId ||
      !fragment.children.every(
        (child) =>
          child.kind === "element" &&
          child.namespace === "html" &&
          child.attributes.every((attribute) => attribute.kind === "static") &&
          child.children.every((item) => item.kind === "text"),
      )
    )
      continue;

    const current = candidates.get(target.id) ?? [];

    current.push({ captureId: capture.id, fragment });
    candidates.set(target.id, current);
  }

  return captures.map((capture) => {
    for (const [bindingId, matches] of candidates) {
      if (matches.length !== 1 || matches[0]!.captureId !== capture.id) continue;
      const fragment = matches[0]!.fragment;

      if (fragment.kind !== "fragment") continue;
      const elementOccurrences = fragment.children.map((child) => child.occurrence);

      if (new Set(elementOccurrences).size !== elementOccurrences.length) continue;

      return {
        ...capture,
        renderedArrayAlias: {
          bindingId,
          fragmentOccurrence: fragment.occurrence,
          elementOccurrences,
        },
      };
    }

    return capture;
  });
}

function indexBindings(
  value: unknown,
  result: Map<string, Binding>,
  module: boolean,
  ownerFunction?: object,
): void {
  if (Array.isArray(value)) {
    for (const item of value) indexBindings(item, result, module, ownerFunction);

    return;
  }

  if (!isRecord(value)) return;

  const addPattern = (
    pattern: CanonicalPattern,
    metadata: Omit<Binding, "id" | "name" | "span">,
  ): void => {
    if (pattern.kind === "identifier") {
      if (pattern.bindingId)
        result.set(pattern.bindingId, {
          id: pattern.bindingId,
          name: pattern.name,
          span: pattern.span,
          ...metadata,
        });

      return;
    }

    if (pattern.kind === "default") return addPattern(pattern.left, metadata);

    if (pattern.kind === "rest") return addPattern(pattern.argument, metadata);

    if (pattern.kind === "array") {
      for (const item of pattern.elements) if (item) addPattern(item, metadata);

      return;
    }

    for (const property of pattern.properties) addPattern(property.value, metadata);

    if (pattern.rest) addPattern(pattern.rest, metadata);
  };

  if (value.kind === "import") {
    const statement = value as unknown as Extract<CanonicalStatement, { kind: "import" }>;

    for (const specifier of statement.specifiers)
      if (specifier.bindingId)
        result.set(specifier.bindingId, {
          id: specifier.bindingId,
          name: specifier.local,
          imported: true,
          span: statement.span,
        });

    return;
  }

  if (value.kind === "variable") {
    const statement = value as unknown as Extract<CanonicalStatement, { kind: "variable" }>;

    for (const declaration of statement.declarations)
      addPattern(declaration.pattern, {
        initializer: declaration.initializer,
        module,
        mutable: statement.declarationKind !== "const",
        ...(ownerFunction === undefined ? {} : { ownerFunction }),
        directConst:
          statement.declarationKind === "const" && declaration.pattern.kind === "identifier",
      });
  }

  if (value.kind === "function") {
    const declaration = value as unknown as Extract<CanonicalStatement, { kind: "function" }>;

    if (declaration.bindingId)
      result.set(declaration.bindingId, {
        id: declaration.bindingId,
        name: declaration.name,
        span: declaration.span,
        declaration,
        module,
        mutable: true,
      });
  }

  if (isFunction(value)) {
    for (const parameter of value.parameters as readonly CanonicalPattern[])
      addPattern(parameter, { parameter: isRenderPlanComponent(value), mutable: true });

    module = false;
    ownerFunction = value;
  }

  if (value.param && isRecord(value.body) && value.body.kind === "block")
    addPattern(value.param as CanonicalPattern, { module: false, mutable: true });

  if (value.kind === "declaration" && value.pattern)
    addPattern(value.pattern as CanonicalPattern, {
      module: false,
      mutable: value.declarationKind !== "const",
    });

  for (const [key, child] of Object.entries(value))
    if (key !== "span" && key !== "diagnostics")
      indexBindings(child, result, module, ownerFunction);
}

function knownUnsupported(
  expression: CanonicalExpression | CanonicalChild,
  state: boolean,
  bindings: ReadonlyMap<string, Binding>,
  visited = new Set<string>(),
): boolean {
  if (state && expression.kind === "call") {
    const initial = expression.arguments[0];

    return initial !== undefined && initial.kind !== "spread"
      ? knownUnsupported(initial, false, bindings, visited)
      : false;
  }

  if (
    expression.kind === "regexp" ||
    expression.kind === "arrow" ||
    expression.kind === "function-expression" ||
    expression.kind === "class" ||
    expression.kind === "import-expression"
  )
    return true;

  if (expression.kind === "new")
    return (
      expression.callee.kind !== "identifier" ||
      expression.callee.referenceId?.startsWith("unresolved/") !== true ||
      !["Date", "Map", "Set"].includes(expression.callee.name) ||
      expression.arguments.some((item) =>
        knownUnsupported(
          item.kind === "spread" ? item.argument : item,
          false,
          bindings,
          new Set(visited),
        ),
      )
    );

  if (expression.kind === "identifier") {
    const id = expression.referenceId ?? "";

    if (visited.has(id)) return false;

    visited.add(id);

    const initializer = bindings.get(id)?.initializer;

    return initializer ? knownUnsupported(initializer, false, bindings, visited) : false;
  }

  if (
    expression.kind === "call" &&
    expression.callee.kind === "identifier" &&
    expression.callee.referenceId === "unresolved/Symbol"
  )
    return true;

  if (expression.kind === "object")
    return expression.properties.some((property) =>
      knownUnsupported(
        property.kind === "spread" ? property.argument : property.value,
        false,
        bindings,
        new Set(visited),
      ),
    );

  if (expression.kind === "array")
    return expression.elements.some(
      (item) =>
        item !== null &&
        knownUnsupported(
          item.kind === "spread" ? item.argument : item,
          false,
          bindings,
          new Set(visited),
        ),
    );

  return false;
}

export function isRenderPlanComponent(value: Record<string, unknown>): boolean {
  if (value.kind === "function") {
    const statement = value as unknown as Extract<CanonicalStatement, { kind: "function" }>;

    return (
      !statement.generator &&
      (statement.component === true ||
        statement.props !== undefined ||
        isComponentBody(statement.body))
    );
  }

  return (
    (value.kind === "arrow" || value.kind === "function-expression") &&
    componentFactoryExpression(value as unknown as CanonicalExpression) !== undefined
  );
}

function isFunction(value: Record<string, unknown>): boolean {
  return ["function", "arrow", "function-expression"].includes(value.kind as string);
}

function orderSourceFactories(
  factories: readonly RenderSourceFactory[],
  sourceUseSites: ReadonlyMap<object, RenderSourceUsePlanEntry>,
  captures: readonly RenderCapture[],
  reconstructions: readonly RenderReconstruction[],
): RenderSourceFactory[] {
  const byId = new Map(factories.map((factory) => [factory.use.id, factory]));
  const factoryByBindingId = new Map(
    factories
      .filter((factory) => factory.bindingId !== undefined)
      .map((factory) => [factory.bindingId!, factory.use.id] as const),
  );
  const reconstructionsById = new Map(
    reconstructions.map((reconstruction) => [reconstruction.binding.id, reconstruction] as const),
  );
  const awaitedAliases = new Map(
    captures
      .filter(
        (capture) => capture.sourceUseAlias === "awaited" && capture.sourceUseId !== undefined,
      )
      .map((capture) => [capture.id, capture.sourceUseId!] as const),
  );
  const dependencies = new Map<string, Set<string>>();
  const sourceDependenciesForBinding = (
    bindingId: string,
    seen = new Set<string>(),
  ): Set<string> => {
    const result = new Set<string>();

    if (seen.has(bindingId)) return result;
    seen.add(bindingId);
    const reconstruction = reconstructionsById.get(bindingId);

    if (
      reconstruction &&
      (reconstruction.declaration
        ? isRenderPlanComponent(reconstruction.declaration as unknown as Record<string, unknown>)
        : reconstruction.expression
          ? isRenderPlanComponent(reconstruction.expression as unknown as Record<string, unknown>)
          : false)
    )
      return result;

    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }

      if (!value || typeof value !== "object") return;
      const node = value as Record<string, unknown>;

      if (node.kind === "identifier" && typeof node.referenceId === "string") {
        const awaitedUseId = awaitedAliases.get(node.referenceId);

        if (awaitedUseId) result.add(awaitedUseId);
        const factoryUseId = factoryByBindingId.get(node.referenceId);

        if (factoryUseId) result.add(factoryUseId);

        if (reconstructionsById.has(node.referenceId))
          for (const dependency of sourceDependenciesForBinding(node.referenceId, seen))
            result.add(dependency);
      }

      for (const [key, child] of Object.entries(node))
        if (key !== "span" && key !== "diagnostics") visit(child);
    };

    if (reconstruction) visit(reconstruction.declaration ?? reconstruction.expression);
    return result;
  };

  for (const factory of factories) {
    const required = new Set<string>();

    if (factory.metadataSource) {
      dependencies.set(factory.use.id, required);
      continue;
    }

    const visit = (value: unknown, root = false, insideFunction = false): void => {
      if (Array.isArray(value)) {
        for (const item of value) visit(item, false, insideFunction);

        return;
      }

      if (!value || typeof value !== "object") return;

      const node = value as Record<string, unknown>;

      if (
        !root &&
        (node.kind === "arrow" || node.kind === "function-expression" || node.kind === "function")
      ) {
        for (const [key, child] of Object.entries(node))
          if (key !== "span" && key !== "diagnostics") visit(child, false, true);

        return;
      }

      if (node.kind === "identifier" && typeof node.referenceId === "string") {
        const awaitedUseId = awaitedAliases.get(node.referenceId);

        if (awaitedUseId && awaitedUseId !== factory.use.id && byId.has(awaitedUseId))
          required.add(awaitedUseId);

        const factoryUseId = factoryByBindingId.get(node.referenceId);

        if (factoryUseId && factoryUseId !== factory.use.id && byId.has(factoryUseId))
          required.add(factoryUseId);

        if (reconstructionsById.has(node.referenceId))
          for (const dependency of sourceDependenciesForBinding(node.referenceId))
            if (dependency !== factory.use.id && byId.has(dependency)) required.add(dependency);
      }

      if (!insideFunction && node.kind === "call") {
        const use = sourceUseSites.get(node);

        if (use && use.id !== factory.use.id && byId.has(use.id)) required.add(use.id);
      }

      for (const [key, child] of Object.entries(node))
        if (key !== "span" && key !== "diagnostics") visit(child, false, insideFunction);
    };

    visit(factory.expression, true);
    dependencies.set(factory.use.id, required);
  }

  const remaining = new Set(byId.keys());
  const ordered: RenderSourceFactory[] = [];

  while (remaining.size) {
    const ready = [...remaining]
      .filter((id) =>
        [...(dependencies.get(id) ?? [])].every((dependency) => !remaining.has(dependency)),
      )
      .map((id) => byId.get(id)!)
      .sort((left, right) => left.expression.span.start - right.expression.span.start);
    const batch = ready.length
      ? ready
      : [...remaining]
          .map((id) => byId.get(id)!)
          .sort((left, right) => left.expression.span.start - right.expression.span.start);

    for (const factory of batch) {
      ordered.push(factory);
      remaining.delete(factory.use.id);
    }
  }

  return ordered;
}

function collectNodeSourceFactories(
  value: unknown,
  sourceUseSites: ReadonlyMap<object, RenderSourceUsePlanEntry>,
  clients: ReadonlyMap<string, ClientReference>,
  bindings: ReadonlyMap<string, Binding>,
): RenderSourceFactory[] {
  const factories = new Map<string, RenderSourceFactory>();
  const visit = (node: unknown, root = false): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }

    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;

    if (!root && ["arrow", "function-expression", "function"].includes(String(record.kind))) return;
    const use = sourceUseSites.get(record);

    if (
      use &&
      !("resolution" in use) &&
      (use.kind === "state" ||
        use.kind === "derived" ||
        use.kind === "query" ||
        use.kind === "channel" ||
        use.kind === "feed")
    ) {
      const expression = record as unknown as CanonicalExpression;
      const resolvedClientOperation =
        expression.kind === "call" ? clientOperation(expression, clients, bindings) : undefined;

      factories.set(use.id, {
        use,
        expression,
        ...(resolvedClientOperation === undefined
          ? {}
          : { clientOperation: resolvedClientOperation }),
        ...(resolvedClientOperation === "metadata" ? { metadataSource: true as const } : {}),
      });
    }

    for (const [key, child] of Object.entries(record))
      if (key !== "span" && key !== "diagnostics") visit(child);
  };

  visit(value, true);
  return [...factories.values()];
}

function collectNodeUnresolvedOperations(
  value: unknown,
  unresolvedOperationSites: ReadonlyMap<object, UnresolvedRenderOperation>,
): UnresolvedRenderOperation[] {
  const operations = new Map<string, UnresolvedRenderOperation>();
  const visit = (node: unknown, root = false): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }

    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;

    if (!root && ["arrow", "function-expression", "function"].includes(String(record.kind))) return;
    const operation = unresolvedOperationSites.get(record);

    if (operation) operations.set(operation.id, operation);

    for (const [key, child] of Object.entries(record))
      if (key !== "span" && key !== "diagnostics") visit(child);
  };

  visit(value, true);
  return [...operations.values()];
}

function collectNodeSourceUses(
  value: unknown,
  sourceUseSites: ReadonlyMap<object, RenderSourceUsePlanEntry>,
): RenderSourceUsePlanEntry[] {
  const uses = new Map<string, RenderSourceUsePlanEntry>();
  const visit = (node: unknown, root = false): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);

      return;
    }

    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;

    if (!root && ["arrow", "function-expression", "function"].includes(String(record.kind))) return;
    const use = sourceUseSites.get(record);

    if (use) uses.set(use.id, use);

    for (const [key, child] of Object.entries(record))
      if (key !== "span" && key !== "diagnostics") visit(child);
  };

  visit(value, true);
  return [...uses.values()];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
