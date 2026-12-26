import type { CompiledTypeEvidence } from "hesperia/runtime";
import { SyntaxKind, type Node, type SourceFile } from "typescript/unstable/ast";
import type { CompatibleAnalysis } from "./compatible-plan.ts";
import type { CheckedAnalysisOrigin } from "./checking-origin.ts";
import type { CheckedTypeEvidence } from "./typing-inputs.ts";
import type { RenderPlanAnalysis } from "./render-plan.ts";
import type { CanonicalModule } from "./ir.ts";

export interface NativeStateValueQuery {
  readonly source: SourceFile;
  readonly sourceText: string;
  readonly owner: Node;
  readonly call: Node;
  readonly callee: Node;
  readonly arguments: readonly Node[];
  readonly factoryVerified: boolean;
  readonly valueType: CheckedTypeEvidence;
}

export interface NativeStateQueryCapture {
  readonly source: SourceFile;
  readonly sourceText: string;
  readonly queries: readonly NativeStateValueQuery[];
  readonly complete: boolean;
}

interface CompatibleStateSiteLink {
  readonly component: object;
  readonly componentAnchor?: CanonicalFunctionAnchor;
  readonly componentPreservation: string;
  readonly site: string;
  readonly call: object;
  readonly callAnchor?: CanonicalCallAnchor;
  readonly slot: string;
  readonly fact: CompatibleAnalysis["facts"]["components"][number]["stateSlots"][number];
  readonly valueType: CheckedTypeEvidence;
}

export interface CompatibleStateSiteCapture {
  readonly facts: CompatibleAnalysis["facts"];
  readonly reasons: readonly string[];
  readonly links: readonly CompatibleStateSiteLink[];
  readonly complete: boolean;
  readonly stateValuesComplete: boolean;
}

type CheckingSource = Pick<CheckedAnalysisOrigin, "checkingViewSource" | "checkingViewMapOffset">;

type CanonicalNodePath = readonly (string | number)[];

interface PreparedStateSiteCapture extends CompatibleStateSiteCapture {
  readonly compatible: object;
  readonly ir: CanonicalModule;
}

interface CanonicalFunctionAnchor {
  readonly path: CanonicalNodePath;
  readonly node: object;
  readonly kind: unknown;
  readonly start: number;
  readonly end: number;
}

interface CanonicalCallAnchor {
  readonly path: CanonicalNodePath;
  readonly node: object;
  readonly kind: unknown;
  readonly optional: unknown;
  readonly start: number;
  readonly end: number;
  readonly callee: {
    readonly node: object;
    readonly kind: unknown;
    readonly start: number;
    readonly end: number;
  };
  readonly argumentsArray: readonly object[];
  readonly arguments: readonly {
    readonly node: object;
    readonly kind: unknown;
    readonly start: number;
    readonly end: number;
  }[];
}

interface NativeNodeBaseline {
  readonly node: Node;
  readonly kind: number;
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface NativeQueryBaseline {
  readonly source: SourceFile;
  readonly sourceText: string;
  readonly owner: NativeNodeBaseline;
  readonly call: NativeNodeBaseline;
  readonly callee: NativeNodeBaseline;
  readonly arguments: readonly NativeNodeBaseline[];
  readonly valueType: string;
  readonly factoryVerified: boolean;
}

interface SourceRange {
  readonly start?: unknown;
  readonly end?: unknown;
}

interface NativeCallNode extends Node {
  readonly expression?: Node;
  readonly arguments?: readonly Node[];
}

const nativeStateQueries = new WeakMap<object, NativeStateQueryCapture>();
const nativeQueryBaselines = new WeakMap<object, NativeQueryBaseline>();
const compatibleStateSites = new WeakMap<object, PreparedStateSiteCapture>();

export function retainNativeStateValueQueries(
  analysis: object,
  capture: NativeStateQueryCapture,
): void {
  if (nativeStateQueries.has(analysis))
    throw new Error("Native state value queries were already retained.");

  const queries = capture.queries.map((query) => {
    const retained = Object.freeze({
      ...query,
      arguments: Object.freeze([...query.arguments]),
    });

    nativeQueryBaselines.set(retained, nativeQueryBaseline(retained));
    return retained;
  });

  nativeStateQueries.set(
    analysis,
    Object.freeze({
      source: capture.source,
      sourceText: capture.sourceText,
      queries: Object.freeze(queries),
      complete: capture.complete,
    }),
  );
}

export function prepareCompatibleStateSites(
  rendered: RenderPlanAnalysis,
  compatible: CompatibleAnalysis,
  emittedPaths: ReadonlyMap<object, CanonicalNodePath | undefined>,
  componentProps: object | undefined,
  authoredSource: string | undefined,
  normalizedSource: string | undefined,
  normalizedToAuthored: ((offset: number) => number) | undefined,
  checkingSource?: CheckingSource,
  canonicalModule?: CanonicalModule,
  originalNodes?: WeakMap<object, object>,
  factorySlotOrigins?: WeakMap<object, object>,
): CompatibleStateSiteCapture {
  const sourceQueries = componentProps ? nativeStateQueries.get(componentProps) : undefined;
  const factsByPreservation = new Map<string, CompatibleAnalysis["facts"]["components"][number]>();
  let complete = true;

  for (const fact of compatible.facts.components) {
    if (factsByPreservation.has(fact.preservation)) complete = false;
    factsByPreservation.set(fact.preservation, fact);
  }

  const pending: {
    readonly component: object;
    readonly componentPreservation: string;
    readonly site: string;
    readonly call: object;
    readonly slot: string;
    readonly fact: CompatibleAnalysis["facts"]["components"][number]["stateSlots"][number];
  }[] = [];
  const seenCalls = new Set<object>();
  const seenSites = new Set<string>();
  const factsWithSites = new Set<object>();

  for (const [component, renderedComponent] of rendered.components) {
    const compatibleComponent = compatible.components.get(component);
    const componentFact = compatibleComponent
      ? factsByPreservation.get(compatibleComponent.preservation)
      : undefined;

    if (!compatibleComponent || !componentFact) {
      complete = false;
      continue;
    }

    const componentStateLinks: typeof pending = [];
    const componentPath = emittedPaths.get(renderedComponent.source);
    const componentAnchor = componentPath
      ? canonicalFunctionAnchor(renderedComponent.source, componentPath)
      : undefined;

    for (const [call, site] of renderedComponent.stateSites) {
      if (
        typeof site !== "string" ||
        site.length === 0 ||
        seenCalls.has(call) ||
        seenSites.has(site)
      ) {
        complete = false;
        continue;
      }

      seenCalls.add(call);
      seenSites.add(site);
      const bindings = compatibleComponent.environment.filter(
        (binding) => binding.initializer === call,
      );

      if (bindings.length !== 1) {
        complete = false;
        continue;
      }

      const binding = bindings[0]!;
      const stateFacts = componentFact.stateSlots.filter(
        (fact) => fact.preservation === binding.slot,
      );

      if (stateFacts.length !== 1 || factsWithSites.has(stateFacts[0]!)) {
        complete = false;
        continue;
      }

      const stateFact = stateFacts[0]!;

      factsWithSites.add(stateFact);
      const callPath = emittedPaths.get(call);
      const callAnchor =
        componentPath &&
        callPath &&
        callPath.length > componentPath.length &&
        componentPath.every((key, index) => key === callPath[index])
          ? canonicalCallAnchor(call, callPath)
          : undefined;

      if (!componentAnchor || !callAnchor) complete = false;
      componentStateLinks.push({
        component,
        ...(componentAnchor ? { componentAnchor } : {}),
        componentPreservation: compatibleComponent.preservation,
        site,
        call,
        ...(callAnchor ? { callAnchor } : {}),
        slot: binding.slot,
        fact: stateFact,
      });
    }

    if (componentStateLinks.length !== componentFact.stateSlots.length) complete = false;
    pending.push(...componentStateLinks);
  }

  if (
    rendered.components.size !== compatible.components.size ||
    factsWithSites.size !==
      compatible.facts.components.reduce((count, fact) => count + fact.stateSlots.length, 0)
  )
    complete = false;

  const evidenceByFact = new Map<object, CheckedTypeEvidence>();
  const usedQueries = new Set<NativeStateValueQuery>();

  if (rendered.components.size > 0) {
    if (
      !sourceQueries ||
      !sourceQueries.complete ||
      !authoredSource ||
      !normalizedSource ||
      !normalizedToAuthored ||
      !checkingSource ||
      !canonicalModule ||
      !originalNodes ||
      !nativeSourceIsCurrent(sourceQueries, checkingSource.checkingViewSource)
    ) {
      complete = false;
    } else {
      const queries = sourceQueries.queries.filter((query) =>
        nativeQueryIsUnchanged(query, sourceQueries),
      );

      if (queries.length !== sourceQueries.queries.length) complete = false;

      for (const [component, renderedComponent] of rendered.components) {
        const componentLinks = pending.filter((link) => link.component === component);

        const inScope: readonly NativeStateValueQuery[] = queries.filter((query) =>
          functionScopeMatches(
            renderedComponent.source,
            canonicalModule,
            originalNodes,
            query.owner,
            sourceQueries.source,
            normalizedSource,
            authoredSource,
            normalizedToAuthored,
            checkingSource,
          ),
        );

        if (inScope.length !== renderedComponent.stateSites.size) {
          complete = false;
          continue;
        }

        if (componentLinks.length === 0) continue;

        const componentQueryUse = new Set<NativeStateValueQuery>();

        for (const link of componentLinks) {
          const matches = inScope.filter((query) =>
            callStructureMatches(
              link.call,
              query,
              sourceQueries.source,
              normalizedSource,
              authoredSource,
              normalizedToAuthored,
              checkingSource,
            ),
          );

          if (
            matches.length !== 1 ||
            !matches[0]!.factoryVerified ||
            componentQueryUse.has(matches[0]!)
          ) {
            complete = false;
            continue;
          }

          const query = matches[0]!;

          componentQueryUse.add(query);
          usedQueries.add(query);
          evidenceByFact.set(link.fact, query.valueType);
        }

        if (componentQueryUse.size !== inScope.length) complete = false;
      }

      if (usedQueries.size !== pending.length) complete = false;
    }
  }

  const copiedFacts = new Map<
    object,
    CompatibleAnalysis["facts"]["components"][number]["stateSlots"][number]
  >();
  const components = compatible.facts.components.map((component) => {
    const stateSlots = component.stateSlots.map((fact) => {
      const valueType = toCompiledTypeEvidence(evidenceByFact.get(fact));
      const copy = Object.freeze({ ...fact, valueType });

      copiedFacts.set(fact, copy);
      factorySlotOrigins?.set(copy, fact);
      return copy;
    });

    return Object.freeze({ ...component, stateSlots: Object.freeze(stateSlots) });
  });
  const allStateValuesStructural =
    complete &&
    components.every((component) =>
      component.stateSlots.every(
        (fact) =>
          fact.valueType.kind === "structural" && fact.valueType.algorithm === "ts-shape-v1",
      ),
    );
  const unresolvedStateValues = compatible.evaluation.stateValues.filter((obligation) => {
    const matches = pending.filter(
      (link) =>
        link.component === obligation.component &&
        link.componentPreservation === obligation.componentPreservation &&
        link.call === obligation.call &&
        link.slot === obligation.slot &&
        link.fact === obligation.fact,
    );
    const valueType = copiedFacts.get(obligation.fact)?.valueType;

    return (
      !complete ||
      matches.length !== 1 ||
      valueType?.kind !== "structural" ||
      valueType.algorithm !== "ts-shape-v1"
    );
  });
  const facts = Object.freeze({
    ...compatible.facts,
    evaluationSafe:
      compatible.evaluation.sourceQualified &&
      allStateValuesStructural &&
      unresolvedStateValues.length === 0,
    components: Object.freeze(components),
  }) as CompatibleAnalysis["facts"];
  const links = Object.freeze(
    pending.map((link) =>
      Object.freeze({
        ...link,
        fact: copiedFacts.get(link.fact) ?? link.fact,
        valueType: evidenceByFact.get(link.fact) ?? {
          kind: "unproved" as const,
          reason: "incomplete-capture" as const,
        },
      }),
    ),
  );

  return Object.freeze({
    facts,
    reasons: Object.freeze([
      ...compatible.reasons,
      ...unresolvedStateValues.map(
        (obligation) => `State ${obligation.slot} requires retained value-type qualification`,
      ),
    ]),
    links,
    complete,
    stateValuesComplete: allStateValuesStructural,
  });
}

export function sameFactoryStateSites(
  generated: CompatibleStateSiteCapture,
  verified: CompatibleStateSiteCapture,
  origins: WeakMap<object, object>,
): boolean {
  return (
    generated.links.length === verified.links.length &&
    generated.links.every((link, index) => {
      const current = verified.links[index]!;

      return (
        link.component === current.component &&
        link.componentPreservation === current.componentPreservation &&
        link.call === current.call &&
        link.site === current.site &&
        link.slot === current.slot &&
        origins.has(link.fact) &&
        origins.get(link.fact) === origins.get(current.fact) &&
        link.valueType === current.valueType &&
        canonicalLinkIsUnchanged(link)
      );
    })
  );
}

export function retainCompatibleStateSites(
  result: { readonly ir: CanonicalModule },
  compatible: object,
  capture: CompatibleStateSiteCapture,
): void {
  if (compatibleStateSites.has(result))
    throw new Error("Compatible state sites were already retained.");

  compatibleStateSites.set(
    result,
    Object.freeze({
      ...capture,
      compatible,
      ir: result.ir,
    }),
  );
}

export function compatibleStateSiteCapture(result: object): CompatibleStateSiteCapture | undefined {
  const capture = compatibleStateSites.get(result);

  if (!capture) return undefined;

  try {
    const emitted = result as {
      readonly ir?: object;
      readonly compatible?: { readonly facts?: unknown };
    };

    if (
      emitted.ir !== capture.ir ||
      emitted.compatible !== capture.compatible ||
      emitted.compatible.facts !== capture.facts ||
      capture.links.some((link) => !canonicalLinkIsUnchanged(link))
    )
      return undefined;

    const locations = new Map<object, CanonicalNodePath>();

    for (const link of capture.links) {
      locations.set(link.component, link.componentAnchor!.path);
      locations.set(link.call, link.callAnchor!.path);
    }

    if (!canonicalLocationsMatch(capture.ir, locations)) return undefined;

    for (const link of capture.links) {
      const facts = capture.facts.components.find(
        (component) => component.preservation === link.componentPreservation,
      );

      if (
        !facts ||
        !facts.stateSlots.some((fact) => fact === link.fact && fact.preservation === link.slot)
      )
        return undefined;
    }

    return capture;
  } catch {
    return undefined;
  }
}

function nativeSourceIsCurrent(capture: NativeStateQueryCapture, source: string): boolean {
  try {
    return capture.sourceText === source && capture.source.text === source;
  } catch {
    return false;
  }
}

function functionScopeMatches(
  canonicalSource: object,
  canonicalModule: CanonicalModule,
  originalNodes: WeakMap<object, object>,
  nativeOwner: Node,
  source: SourceFile,
  normalizedSource: string,
  authoredSource: string,
  normalizedToAuthored: (offset: number) => number,
  checkingSource: CheckingSource,
): boolean {
  const originalSource = originalNodes.get(canonicalSource);

  if (!originalSource) return false;

  const canonical = originalSource as { readonly kind?: unknown; readonly span?: SourceRange };
  const attached = canonicalSource as { readonly kind?: unknown; readonly span?: SourceRange };

  if (
    canonical.kind !== attached.kind ||
    !canonical.span ||
    !attached.span ||
    canonical.span.start !== attached.span.start ||
    canonical.span.end !== attached.span.end
  )
    return false;

  const exports = canonicalModule.body.filter(
    (statement) => statement.kind === "export" && statement.declaration === originalSource,
  );

  if (exports.length > 1) return false;

  const scopeSpan = exports[0]?.span ?? canonical.span;

  if (
    typeof scopeSpan.start !== "number" ||
    typeof scopeSpan.end !== "number" ||
    typeof canonical.span.start !== "number" ||
    typeof canonical.span.end !== "number" ||
    scopeSpan.start > canonical.span.start ||
    scopeSpan.end !== canonical.span.end
  )
    return false;

  const nativeKind = nativeOwner.kind;
  const matchingKind =
    (canonical.kind === "function" && nativeKind === SyntaxKind.FunctionDeclaration) ||
    (canonical.kind === "function-expression" && nativeKind === SyntaxKind.FunctionExpression) ||
    (canonical.kind === "arrow" && nativeKind === SyntaxKind.ArrowFunction);

  return (
    matchingKind &&
    mappedRangeMatches(
      scopeSpan,
      nativeOwner,
      source,
      normalizedSource,
      authoredSource,
      normalizedToAuthored,
      checkingSource,
      false,
    )
  );
}

function callStructureMatches(
  canonicalCall: object,
  query: NativeStateValueQuery,
  source: SourceFile,
  normalizedSource: string,
  authoredSource: string,
  normalizedToAuthored: (offset: number) => number,
  checkingSource: CheckingSource,
): boolean {
  const canonical = canonicalCall as {
    readonly kind?: unknown;
    readonly optional?: unknown;
    readonly span?: SourceRange;
    readonly callee?: { readonly span?: SourceRange };
    readonly arguments?: readonly { readonly span?: SourceRange }[];
  };
  const callSpan = canonical.span;
  const callee = canonical.callee;
  const calleeSpan = callee?.span;
  const arguments_ = canonical.arguments;
  const nativeCall = query.call as NativeCallNode;
  const nativeArguments = nativeCall.arguments;

  if (
    canonical.kind !== "call" ||
    canonical.optional !== false ||
    !callSpan ||
    !callee ||
    !calleeSpan ||
    !arguments_ ||
    !nativeCall.expression ||
    !nativeArguments ||
    nativeArguments.length !== arguments_.length ||
    !mappedRangeMatches(
      callSpan,
      query.call,
      source,
      normalizedSource,
      authoredSource,
      normalizedToAuthored,
      checkingSource,
      false,
    )
  )
    return false;

  if (
    !mappedRangeMatches(
      calleeSpan,
      query.callee,
      source,
      normalizedSource,
      authoredSource,
      normalizedToAuthored,
      checkingSource,
      true,
    ) ||
    !mappedRangeMatches(
      calleeSpan,
      nativeCall.expression,
      source,
      normalizedSource,
      authoredSource,
      normalizedToAuthored,
      checkingSource,
      true,
    )
  )
    return false;

  for (const [index, argument] of arguments_.entries()) {
    const nativeArgument = nativeArguments[index];
    const argumentSpan = argument.span;

    if (
      !nativeArgument ||
      !argumentSpan ||
      !query.arguments[index] ||
      !mappedRangeMatches(
        argumentSpan,
        nativeArgument,
        source,
        normalizedSource,
        authoredSource,
        normalizedToAuthored,
        checkingSource,
        true,
      ) ||
      !mappedRangeMatches(
        argumentSpan,
        query.arguments[index]!,
        source,
        normalizedSource,
        authoredSource,
        normalizedToAuthored,
        checkingSource,
        true,
      )
    )
      return false;
  }

  return query.source === source && query.sourceText === checkingSource.checkingViewSource;
}

function mappedRangeMatches(
  raw: SourceRange,
  native: Node,
  source: SourceFile,
  normalizedSource: string,
  authoredSource: string,
  normalizedToAuthored: (offset: number) => number,
  checkingSource: CheckingSource,
  requireExactText: boolean,
): boolean {
  if (typeof raw.start !== "number" || typeof raw.end !== "number" || raw.end <= raw.start)
    return false;

  const authoredStart = normalizedToAuthored(raw.start);
  // Source-map segments can collapse interior token columns to the token start.
  // Exact text preserves the token's UTF-16 width.
  const authoredEnd = requireExactText
    ? authoredStart + (raw.end - raw.start)
    : normalizedToAuthored(raw.end - 1) + 1;
  const nativeStart = native.getStart(source);

  const nativeAuthoredStart = checkingSource.checkingViewMapOffset(nativeStart);
  const nativeAuthoredEnd = checkingSource.checkingViewMapOffset(native.end - 1) + 1;

  if (authoredStart !== nativeAuthoredStart || authoredEnd !== nativeAuthoredEnd) return false;

  if (!requireExactText) return true;

  return (
    normalizedSource.slice(raw.start, raw.end) === native.getText(source) &&
    authoredSource.slice(authoredStart, authoredEnd) === native.getText(source)
  );
}

function toCompiledTypeEvidence(evidence: CheckedTypeEvidence | undefined): CompiledTypeEvidence {
  if (!evidence) return { kind: "unproved", reason: "incomplete-capture" };
  if (evidence.kind === "unproved") return evidence;
  if (evidence.algorithm !== "ts-shape-v1") return { kind: "unproved", reason: "unsupported-type" };

  return Object.freeze({
    kind: "structural",
    schema: 1,
    algorithm: evidence.algorithm,
    digest: evidence.digest,
  });
}

function canonicalFunctionAnchor(
  value: object,
  path: CanonicalNodePath,
): CanonicalFunctionAnchor | undefined {
  const node = value as { readonly kind?: unknown; readonly span?: SourceRange };
  const span = node.span;

  if (!span || typeof span.start !== "number" || typeof span.end !== "number") return undefined;

  return Object.freeze({ path, node: value, kind: node.kind, start: span.start, end: span.end });
}

function canonicalCallAnchor(
  value: object,
  path: CanonicalNodePath,
): CanonicalCallAnchor | undefined {
  const node = value as {
    readonly kind?: unknown;
    readonly optional?: unknown;
    readonly span?: SourceRange;
    readonly callee?: { readonly kind?: unknown; readonly span?: SourceRange };
    readonly arguments?: readonly { readonly kind?: unknown; readonly span?: SourceRange }[];
  };
  const span = node.span;
  const callee = node.callee;
  const calleeSpan = callee?.span;
  const arguments_ = node.arguments;

  if (
    !span ||
    typeof span.start !== "number" ||
    typeof span.end !== "number" ||
    !callee ||
    !calleeSpan ||
    typeof calleeSpan.start !== "number" ||
    typeof calleeSpan.end !== "number" ||
    !arguments_ ||
    arguments_.some((argument) => {
      const argumentSpan = argument.span;

      return (
        !argumentSpan ||
        typeof argumentSpan.start !== "number" ||
        typeof argumentSpan.end !== "number"
      );
    })
  )
    return undefined;

  const argumentAnchors: CanonicalCallAnchor["arguments"][number][] = [];

  for (const argument of arguments_) {
    const argumentSpan = argument.span;

    if (
      !argumentSpan ||
      typeof argumentSpan.start !== "number" ||
      typeof argumentSpan.end !== "number"
    )
      return undefined;

    argumentAnchors.push(
      Object.freeze({
        node: argument,
        kind: argument.kind,
        start: argumentSpan.start,
        end: argumentSpan.end,
      }),
    );
  }

  return Object.freeze({
    path,
    node: value,
    kind: node.kind,
    optional: node.optional,
    start: span.start,
    end: span.end,
    callee: Object.freeze({
      node: callee,
      kind: callee.kind,
      start: calleeSpan.start,
      end: calleeSpan.end,
    }),
    argumentsArray: arguments_,
    arguments: Object.freeze(argumentAnchors),
  });
}

function canonicalLinkIsUnchanged(link: CompatibleStateSiteLink): boolean {
  const callAnchor = link.callAnchor;
  const componentAnchor = link.componentAnchor;

  if (!callAnchor || !componentAnchor) return false;

  const component = link.component as { readonly kind?: unknown; readonly span?: SourceRange };
  const call = link.call as {
    readonly kind?: unknown;
    readonly optional?: unknown;
    readonly span?: SourceRange;
    readonly callee?: { readonly kind?: unknown; readonly span?: SourceRange };
    readonly arguments?: readonly { readonly kind?: unknown; readonly span?: SourceRange }[];
  };
  const componentSpan = component.span;
  const callSpan = call.span;
  const callee = call.callee;
  const calleeSpan = callee?.span;
  const callArguments = call.arguments;

  if (!componentSpan || !callSpan || !callee || !calleeSpan || !callArguments) return false;

  return (
    link.component === componentAnchor.node &&
    component.kind === componentAnchor.kind &&
    componentSpan.start === componentAnchor.start &&
    componentSpan.end === componentAnchor.end &&
    link.call === callAnchor.node &&
    call.kind === callAnchor.kind &&
    call.optional === callAnchor.optional &&
    callSpan.start === callAnchor.start &&
    callSpan.end === callAnchor.end &&
    callee === callAnchor.callee.node &&
    callee.kind === callAnchor.callee.kind &&
    calleeSpan.start === callAnchor.callee.start &&
    calleeSpan.end === callAnchor.callee.end &&
    callArguments === callAnchor.argumentsArray &&
    callArguments.length === callAnchor.arguments.length &&
    callArguments.every((argument, index) => {
      const baseline = callAnchor.arguments[index]!;
      const span = argument.span;

      if (!span) return false;
      return (
        argument === baseline.node &&
        argument.kind === baseline.kind &&
        span.start === baseline.start &&
        span.end === baseline.end
      );
    })
  );
}

function canonicalLocationsMatch(
  root: CanonicalModule,
  locations: Map<object, CanonicalNodePath>,
): boolean {
  const path: PropertyKey[] = [root.filename];
  const visited = new Set<object>();
  const visit = (value: unknown): void => {
    if (locations.size === 0 || typeof value !== "object" || value === null || visited.has(value))
      return;

    visited.add(value);
    const expected = locations.get(value);

    if (
      expected?.length === path.length &&
      expected.every((key, index) => String(key) === path[index])
    )
      locations.delete(value);

    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);

      if (!descriptor || !("value" in descriptor))
        throw new Error("Canonical IR contains an accessor.");

      path.push(key);
      visit(descriptor.value);
      path.pop();
    }
  };

  visit(root);
  return locations.size === 0;
}

function nativeQueryBaseline(query: NativeStateValueQuery): NativeQueryBaseline {
  return Object.freeze({
    source: query.source,
    sourceText: query.sourceText,
    owner: nativeNodeBaseline(query.owner, query.source),
    call: nativeNodeBaseline(query.call, query.source),
    callee: nativeNodeBaseline(query.callee, query.source),
    arguments: Object.freeze(query.arguments.map((node) => nativeNodeBaseline(node, query.source))),
    valueType: JSON.stringify(query.valueType),
    factoryVerified: query.factoryVerified,
  });
}

function nativeNodeBaseline(node: Node, source: SourceFile): NativeNodeBaseline {
  return Object.freeze({
    node,
    kind: node.kind,
    start: node.getStart(source),
    end: node.end,
    text: node.getText(source),
  });
}

function nativeQueryIsUnchanged(
  query: NativeStateValueQuery,
  capture: NativeStateQueryCapture,
): boolean {
  const baseline = nativeQueryBaselines.get(query);

  if (!baseline) return false;

  try {
    return (
      query.source === baseline.source &&
      capture.source === baseline.source &&
      query.source.text === baseline.sourceText &&
      capture.sourceText === baseline.sourceText &&
      query.factoryVerified === baseline.factoryVerified &&
      JSON.stringify(query.valueType) === baseline.valueType &&
      sameNativeNode(query.owner, baseline.owner, query.source) &&
      sameNativeNode(query.call, baseline.call, query.source) &&
      sameNativeNode(query.callee, baseline.callee, query.source) &&
      query.arguments.length === baseline.arguments.length &&
      query.arguments.every((node, index) =>
        sameNativeNode(node, baseline.arguments[index]!, query.source),
      )
    );
  } catch {
    return false;
  }
}

function sameNativeNode(node: Node, baseline: NativeNodeBaseline, source: SourceFile): boolean {
  return (
    node === baseline.node &&
    node.kind === baseline.kind &&
    node.getStart(source) === baseline.start &&
    node.end === baseline.end &&
    node.getText(source) === baseline.text
  );
}
