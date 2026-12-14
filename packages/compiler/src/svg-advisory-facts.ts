import type { CanonicalModule, CompilerDiagnostic, SourceSpan } from "./ir.ts";
import { childNamespace } from "./namespace.ts";

const ignoredRecordChildKeys = new Set([
  "kind",
  "span",
  "occurrence",
  "tag",
  "namespace",
  "attributes",
  "props",
  "reference",
  "diagnostics",
]);

/** Static SVG observations for one source. Runtime expansion remains unknown. */
export interface SvgAdvisoryFacts {
  /** Unavailable means there was no usable canonical or admitted markup tree. */
  readonly availability: "available" | "unavailable";
  /** Each encountered SVG namespace root has a separate record. */
  readonly roots: readonly SvgAdvisoryRootFacts[];
  /** Analysis-wide reasons facts could not be collected. */
  readonly unknowns: readonly SvgFactUnknown[];
}

/** Facts for one syntactically observed SVG root, not a rendered viewport or runtime instance. */
export interface SvgAdvisoryRootFacts {
  /** Deterministic within this source analysis, not stable across arbitrary edits. */
  readonly rootId: string;
  /** Compiler-input span when the analysis exposes one; original-source mapping is not implied. */
  readonly span?: SourceSpan;
  /** Each source choice retains its own branch. Counts are never summed across choices. */
  readonly branches: readonly SvgAdvisoryBranchFacts[];
}

/** Candidate facts for one root branch, without a synthetic runtime total. */
export interface SvgAdvisoryBranchFacts {
  /** A source branch identity; alternatives are never added together. */
  readonly branchId: string;
  /** SVG-namespace source element sites counted once; excludes visibility, expansion, and rendering. */
  readonly knownElementSites: number;
  /** Whether SVG source element sites and omitted or unsupported regions are fully accounted for. */
  readonly sourceExtent: SvgFactExtent;
  /** Per-path complete literal segment records; moveto and closepath are excluded. */
  readonly pathSites: readonly SvgPathSiteFact[];
  /** Per-image inline literal payload records; external resources have no byte value. */
  readonly imageSites: readonly SvgImageSiteFact[];
  /** Always unknown: runtime expansion, instances, and rendering are not measured. */
  readonly runtimeExtent: SvgRuntimeExtent;
}

/** Completeness of the statically represented source element sites. */
export interface SvgFactExtent {
  /** Whether all known element sites and unrepresented source regions are accounted for. */
  readonly complete: boolean;
  /** Reasons the extent is incomplete or deliberately not computed. */
  readonly unknowns: readonly SvgFactUnknown[];
}

/** Runtime extent is deliberately never asserted as complete by this collector. */
export interface SvgRuntimeExtent {
  /** This collector never estimates repetitions, component use, or rendering. */
  readonly status: "unknown";
  /** Static source contexts that leave runtime expansion unresolved. */
  readonly unknowns: readonly SvgFactUnknown[];
}

/** One explicit unknown fact; missing spans are represented by omission. */
export interface SvgFactUnknown {
  /** Reason a source fact or extent could not be established. */
  readonly reason: string;
  /** Source span only when mapped through the current analysis source. */
  readonly span?: SourceSpan;
}

/** Per-path fact for literal unqualified `d` attributes only. */
export interface SvgPathSiteFact {
  /** Canonical occurrence or markup-local site number. */
  readonly siteId: string;
  /** Element location in the source coordinate space named by its enclosing record. */
  readonly elementSpan?: SourceSpan;
  /** `d` or unresolved override location when the source exposes it. */
  readonly attributeSpan?: SourceSpan;
  /** Complete means the full literal matched SVG 2 path-data grammar; geometry is not validated. */
  readonly status: "absent" | "complete" | "unknown";
  /** Draw-to command groups plus implicit moveto-pair lines; moveto and closepath are excluded. */
  readonly segmentCount?: number;
  /** Why the site has no segment count. */
  readonly unknownReason?: string;
}

/**
 * Per-`image` fact for unqualified `href` or exact XLink `href`.
 * Other SVG image-like features are deferred.
 */
export interface SvgImageSiteFact {
  /** Canonical occurrence or markup-local site number. */
  readonly siteId: string;
  /** Element location in the source coordinate space named by its enclosing record. */
  readonly elementSpan?: SourceSpan;
  /** `href` or unresolved override location when the source exposes it. */
  readonly attributeSpan?: SourceSpan;
  /** Inline data is counted; external and absent sources do not have an octet value. */
  readonly status: "absent" | "external" | "inline-data" | "unknown";
  /** Decoded data-URL body octets excluding fragments; this is not a decoded-allocation measurement. */
  readonly payloadOctets?: number;
  /** Why the site has no payload octet count. */
  readonly unknownReason?: string;
}

/** Parsed, already admitted markup supplied by the caller. */
export interface SvgMarkupFactNode {
  /** `element` nodes are considered; text nodes are ignored. */
  readonly kind: string;
  /** Namespaced local tag name. */
  readonly localName?: string;
  /** Namespace URI used to include only SVG elements. */
  readonly namespace?: string;
  /** Parsed attributes; only unqualified `d`, unqualified `href`, and XLink `href` count. */
  readonly attributes?: readonly {
    readonly name?: string;
    readonly localName?: string;
    readonly namespace?: string;
    readonly value?: string;
    readonly sourceStart?: number;
    readonly sourceEnd?: number;
  }[];
  /** Already parsed child nodes; omitted ancestors are not traversed. */
  readonly children?: readonly SvgMarkupFactNode[];
  /** Parser source location when available; standalone SVG SAX parsing may omit it. */
  readonly sourceStart?: number;
  readonly sourceEnd?: number;
  /** Projection omission flag from existing markup validation. */
  readonly omit?: boolean;
}

/** Return unavailable facts when no usable tree was produced. */
export function unavailableSvgAdvisoryFacts(reason: string): SvgAdvisoryFacts {
  return {
    availability: "unavailable",
    roots: [],
    unknowns: [{ reason }],
  };
}

/** @internal The normalized syntax role whose authored range is requested. */
export type SvgSourceRole =
  | { readonly kind: "element"; readonly name: string }
  | { readonly kind: "attribute"; readonly name: string }
  | { readonly kind: "component" | "await-child" | "dynamic-child" | "raw-html" }
  | { readonly kind: "list" | "for" | "for-of" | "for-in" | "while" | "do-while" }
  | { readonly kind: "diagnostic"; readonly code: string };

/** @internal Resolve only ranges with an authenticated authored syntax owner. */
export type SvgSourceRangeResolver = (
  span: SourceSpan,
  role: SvgSourceRole,
) => SourceSpan | undefined;

/**
 * Collect facts from the existing canonical tree without evaluating source or invoking components.
 * @param module Canonical IR from the current successful compiler-analysis pass.
 * @param resolveRange Resolves normalized syntax ranges to proven authored ranges.
 * @param diagnostics Canonical diagnostics used only to mark unsupported spans unknown.
 * @returns Cloneable facts with each source branch and unresolved extent preserved.
 */
export function collectCanonicalSvgFacts(
  module: CanonicalModule,
  resolveRange: SvgSourceRangeResolver,
  diagnostics: readonly CompilerDiagnostic[],
): SvgAdvisoryFacts {
  try {
    return canonicalSvgFacts(module, resolveRange, diagnostics);
  } catch {
    return unavailableSvgAdvisoryFacts("canonical-svg-observation-failed");
  }
}

function canonicalSvgFacts(
  module: CanonicalModule,
  resolveRange: SvgSourceRangeResolver,
  diagnostics: readonly CompilerDiagnostic[],
): SvgAdvisoryFacts {
  const roots: MutableRoot[] = [];
  const allSites: MutableSite[] = [];
  const globalUnknowns: SvgFactUnknown[] = [];
  const incompleteRoots = new Map<MutableRoot, SvgFactUnknown>();
  const unresolvedSpreadRoots = new Map<MutableRoot, SvgFactUnknown>();
  let unknownSpreadLocation = false;
  let unknownJsxLocation = false;
  let nextRoot = 0;

  let nextChoice = 0;

  const visit = (value: unknown, context: VisitContext = {}): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, context);
      return;
    }

    if (!isRecord(value)) return;

    const kind = value.kind;

    if (kind === "element") {
      const namespace = value.namespace;
      const tag = typeof value.tag === "string" ? value.tag : "";
      let root = context.root;

      if (namespace === "svg" && !root && tag.toLowerCase() === "svg") {
        root = createRoot(
          `svg-${nextRoot++}`,
          authoredSpan(value.span, resolveRange, { kind: "element", name: tag }),
        );
        roots.push(root);
      }

      if (namespace === "svg" && root) {
        const branch = branchFor(root, context.branchId ?? "static");

        branch.knownElementSites++;
        const span = authoredSpan(value.span, resolveRange, { kind: "element", name: tag });
        const site: MutableSite = {
          root,
          branch,
          tag,
          siteId: stringOr(value.occurrence, `site-${root.nextSite++}`),
          ...(span ? { span } : {}),
        };

        allSites.push(site);
        for (const reason of context.runtimeUnknowns ?? []) addExtentUnknown(branch, reason, span);

        if (tag === "foreignObject") {
          const reason = unknownAt("foreignObject-content", span);

          addSourceExtentUnknown(branch, reason);
          addExtentUnknown(branch, reason);
        }

        if (
          [
            "use",
            "filter",
            "mask",
            "clipPath",
            "pattern",
            "marker",
            "symbol",
            "style",
            "defs",
          ].includes(tag)
        )
          addExtentUnknown(branch, unknownAt("reference-or-style-expansion", span));

        collectElementAttributes(value.attributes, tag, branch, site, resolveRange);
      } else if (namespace !== "svg" && context.root) {
        const branch = branchFor(context.root, context.branchId ?? "static");
        const reason = unknownAt(
          "namespace-transition",
          authoredSpan(value.span, resolveRange, { kind: "element", name: tag }),
        );

        addSourceExtentUnknown(branch, reason);
        addExtentUnknown(branch, reason);
      }

      // An attribute callback can declare its own SVG without rendering it under this element.
      if (Array.isArray(value.attributes)) {
        for (const attribute of value.attributes) {
          if (isRecord(attribute) && (attribute.kind === "event" || attribute.kind === "dynamic"))
            visit(attribute.expression, { ...context, root: undefined });
        }
      }

      const nestedRoot =
        namespace === "svg" && !childNamespace({ namespace, tag }).integration ? root : undefined;

      for (const child of Array.isArray(value.children) ? value.children : [])
        visit(child, { ...context, root: nestedRoot });

      return;
    }

    if (kind === "conditional" || kind === "if") {
      // Only JSX conditionals have an assigned render occurrence.
      const occurrence = stringOr(value.occurrence, `choice-${nextChoice++}`);

      visit(value.test, context);
      visit(value.consequent, withBranch(context, `${occurrence}:then`));
      visit(value.alternate, withBranch(context, `${occurrence}:else`));

      return;
    }

    if (
      (kind === "binary" && ["&&", "||", "??"].includes(String(value.operator))) ||
      (kind === "assignment" && ["&&=", "||=", "??="].includes(String(value.operator)))
    ) {
      visit(value.left, context);
      visit(value.right, withBranch(context, `choice-${nextChoice++}:right`));

      return;
    }

    if (kind === "switch" && Array.isArray(value.cases)) {
      const choice = nextChoice++;

      visit(value.discriminant, context);

      for (const [index, entry] of value.cases.entries()) {
        if (!isRecord(entry)) continue;

        visit(entry.test, withBranch(context, `choice-${choice}:test-${index}`));
        visit(entry.consequent, withBranch(context, `choice-${choice}:case-${index}`));
      }

      return;
    }

    if (
      kind === "list" ||
      kind === "for" ||
      kind === "for-of" ||
      kind === "for-in" ||
      kind === "while" ||
      kind === "do-while"
    ) {
      const span = authoredSpan(value.span, resolveRange, { kind });
      const reason = { reason: "runtime-repetition", ...(span ? { span } : {}) };

      visitRecordChildren(
        value,
        { ...context, runtimeUnknowns: [...(context.runtimeUnknowns ?? []), reason] },
        visit,
      );
      return;
    }

    if (kind === "component" || kind === "await-child") {
      const span = authoredSpan(value.span, resolveRange, { kind });
      const reason = { reason: "component-expansion", ...(span ? { span } : {}) };

      globalUnknowns.push(reason);

      if (context.root) {
        const branch = branchFor(context.root, context.branchId ?? "static");

        addSourceExtentUnknown(branch, reason);
        addExtentUnknown(branch, reason);
      }

      const componentContext = {
        ...context,
        root: undefined,
        runtimeUnknowns: [...(context.runtimeUnknowns ?? []), reason],
      };

      for (const prop of Array.isArray(value.props) ? value.props : []) {
        if (!isRecord(prop)) continue;

        if (prop.kind === "children") visit(prop.children, componentContext);
        else if (prop.kind === "fallback") visit(prop.child, componentContext);
        else if (prop.kind === "rendered") visit(prop.child, componentContext);
        else if (prop.kind === "value") visit(prop.expression, componentContext);
      }

      return;
    }

    if (kind === "dynamic-child" || kind === "raw-html") {
      const span = authoredSpan(value.span, resolveRange, { kind });
      const reason = {
        reason: kind === "dynamic-child" ? "dynamic-child" : "dynamic-html",
        ...(span ? { span } : {}),
      };

      if (!context.root) globalUnknowns.push(reason);

      if (context.root) {
        const branch = branchFor(context.root, context.branchId ?? "static");

        addSourceExtentUnknown(branch, reason);
        addExtentUnknown(branch, reason);
      }

      // Callback bodies can contain independent SVG roots. Never parse the runtime HTML string.
      if (kind === "raw-html" && value.host != null) visit(value.host, context);
      visit(kind === "dynamic-child" ? value.expression : value.html, {
        ...context,
        root: undefined,
        runtimeUnknowns: [...(context.runtimeUnknowns ?? []), reason],
      });
      return;
    }

    visitRecordChildren(value, context, visit);
  };

  for (const statement of module.body) visit(statement);

  const siteSpanIndex = createSpanIndex(allSites, (site) => site.span);
  const rootSpanIndex = createSpanIndex(roots, (root) => root.span);

  for (const diagnostic of diagnostics) {
    if (
      diagnostic.code !== "HES-SPREAD" &&
      diagnostic.code !== "HES-HTML-CONTEXT" &&
      diagnostic.code !== "HES-JSX-NAME"
    )
      continue;

    const span = authoredSpan(diagnostic.span, resolveRange, {
      kind: "diagnostic",
      code: diagnostic.code,
    });

    if (!span) {
      if (diagnostic.code === "HES-SPREAD") unknownSpreadLocation = true;
      else unknownJsxLocation = true;

      continue;
    }

    if (diagnostic.code === "HES-SPREAD") {
      const site = findSmallestContainingSpan(siteSpanIndex, span);

      if (site) {
        const reason = unknownAt("spread-attribute", span);

        addSourceExtentUnknown(site.branch, reason);
        addExtentUnknown(site.branch, reason);
        if (site.pathFact) markPathUnknown(site.pathFact, reason);
        if (site.imageFact) markImageUnknown(site.imageFact, reason);
      } else {
        const matchedRoot = findSmallestContainingSpan(rootSpanIndex, span);
        const reason = unknownAt("spread-attribute-location-unresolved", span);

        if (matchedRoot) unresolvedSpreadRoots.set(matchedRoot, reason);
        else unknownSpreadLocation = true;
      }
    } else if (diagnostic.code === "HES-HTML-CONTEXT" || diagnostic.code === "HES-JSX-NAME") {
      const matchedRoot = findSmallestContainingSpan(rootSpanIndex, span);
      const reason = unknownAt("unsupported-jsx-context", span);

      if (matchedRoot) incompleteRoots.set(matchedRoot, reason);
      else unknownJsxLocation = true;
    }
  }

  if (unknownSpreadLocation) {
    const reason = unknownAt("spread-attribute-location-unresolved");

    globalUnknowns.push(reason);
  }

  if (unknownJsxLocation) {
    const reason = unknownAt("unsupported-jsx-context-location-unavailable");

    globalUnknowns.push(reason);
    for (const root of roots) incompleteRoots.set(root, reason);
  }

  for (const [root, reason] of incompleteRoots) {
    for (const branch of root.branches.values()) {
      addSourceExtentUnknown(branch, reason);
      addExtentUnknown(branch, reason);
    }
  }

  const spreadRoots = unknownSpreadLocation
    ? roots.map((root) => [root, unknownAt("spread-attribute-location-unresolved")] as const)
    : [...unresolvedSpreadRoots.entries()];

  for (const [root, reason] of spreadRoots) {
    for (const branch of root.branches.values()) {
      addSourceExtentUnknown(branch, reason);
      addExtentUnknown(branch, reason);

      for (const site of branch.pathSites) markPathUnknown(site, reason);
      for (const site of branch.imageSites) markImageUnknown(site, reason);
    }
  }

  return { availability: "available", roots: roots.map(freezeRoot), unknowns: globalUnknowns };
}

/**
 * Inspect an admitted SVG tree synchronously without fetching resources or evaluating code.
 * A failed observation returns unavailable facts. Callers still own parsing and validation.
 * @param roots Existing parser nodes; this function does not parse or admit input.
 * @param hasExtractedStyles Whether projection metadata retained CSS outside the markup tree.
 * @returns Cloneable static facts; markup parser spans remain unavailable when absent.
 */
export function collectMarkupSvgFacts(
  roots: readonly SvgMarkupFactNode[],
  hasExtractedStyles = false,
): SvgAdvisoryFacts {
  try {
    return markupSvgFacts(roots, hasExtractedStyles);
  } catch {
    return unavailableSvgAdvisoryFacts("imported-svg-observation-failed");
  }
}

function markupSvgFacts(
  roots: readonly SvgMarkupFactNode[],
  hasExtractedStyles: boolean,
): SvgAdvisoryFacts {
  const mutableRoots: MutableRoot[] = [];
  const unknowns: SvgFactUnknown[] = [];
  let nextRoot = 0;

  const visit = (node: SvgMarkupFactNode, active?: MutableRoot): void => {
    if (node.kind !== "element") return;

    if (node.omit) {
      const reason = unknownAt("omitted-markup", sourceSpan(node.sourceStart, node.sourceEnd));

      if (active) addSourceExtentUnknown(branchFor(active, "static"), reason);
      else unknowns.push(reason);

      return;
    }

    let root = active;
    const inSvg = node.namespace === svgNamespace;

    if (!inSvg && active) {
      const branch = branchFor(active, "static");
      const reason = unknownAt(
        "namespace-transition",
        sourceSpan(node.sourceStart, node.sourceEnd),
      );

      addSourceExtentUnknown(branch, reason);
      addExtentUnknown(branch, reason);
    }

    if (inSvg && !root) {
      root = createRoot(`markup-svg-${nextRoot++}`, sourceSpan(node.sourceStart, node.sourceEnd));
      mutableRoots.push(root);
    }

    if (inSvg && root) {
      const branch = branchFor(root, "static");
      const tag = node.localName ?? "";

      branch.knownElementSites++;
      const span = sourceSpan(node.sourceStart, node.sourceEnd);
      const site: MutableSite = {
        root,
        branch,
        tag,
        siteId: `markup-site-${root.nextSite++}`,
        ...(span ? { span } : {}),
      };

      if (tag === "foreignObject") {
        const reason = unknownAt("foreignObject-content", span);

        addSourceExtentUnknown(branch, reason);
        addExtentUnknown(branch, reason);
      }

      if (
        [
          "use",
          "filter",
          "mask",
          "clipPath",
          "pattern",
          "marker",
          "symbol",
          "style",
          "defs",
        ].includes(tag)
      )
        addExtentUnknown(branch, unknownAt("reference-or-style-expansion", span));

      collectMarkupAttributes(node.attributes ?? [], tag, branch, site);
    }

    for (const child of node.children ?? []) visit(child, inSvg ? root : undefined);
  };

  for (const node of roots) visit(node);

  if (hasExtractedStyles)
    for (const root of mutableRoots)
      for (const branch of root.branches.values())
        addExtentUnknown(branch, unknownAt("extracted-runtime-style"));

  return { availability: "available", roots: mutableRoots.map(freezeRoot), unknowns };
}

const svgNamespace = "http://www.w3.org/2000/svg";
const xlinkNamespace = "http://www.w3.org/1999/xlink";

interface MutableBranch {
  branchId: string;
  knownElementSites: number;
  sourceExtentUnknowns: SvgFactUnknown[];
  sourceExtentUnknownKeys: Set<string>;
  runtimeExtentUnknowns: SvgFactUnknown[];
  runtimeExtentUnknownKeys: Set<string>;
  pathSites: MutablePathSite[];
  imageSites: MutableImageSite[];
}

interface MutableRoot {
  rootId: string;
  span?: SourceSpan;
  nextSite: number;
  branches: Map<string, MutableBranch>;
}

interface MutableSite {
  root: MutableRoot;
  branch: MutableBranch;
  tag: string;
  siteId: string;
  span?: SourceSpan;
  pathFact?: MutablePathSite;
  imageFact?: MutableImageSite;
}

interface SpanIndex<T> {
  readonly entries: readonly { readonly value: T; readonly span: SourceSpan }[];
  readonly leafCount: number;
  readonly maxEnd: readonly number[];
}

interface MutablePathSite {
  siteId: string;
  elementSpan?: SourceSpan;
  attributeSpan?: SourceSpan;
  status: "absent" | "complete" | "unknown";
  segmentCount?: number;
  unknownReason?: string;
}

interface MutableImageSite {
  siteId: string;
  elementSpan?: SourceSpan;
  attributeSpan?: SourceSpan;
  status: "absent" | "external" | "inline-data" | "unknown";
  payloadOctets?: number;
  unknownReason?: string;
}

interface VisitContext {
  root?: MutableRoot;
  branchId?: string;
  runtimeUnknowns?: readonly SvgFactUnknown[];
}

function createRoot(rootId: string, span?: SourceSpan): MutableRoot {
  return { rootId, ...(span ? { span } : {}), nextSite: 0, branches: new Map() };
}

function branchFor(root: MutableRoot, branchId: string): MutableBranch {
  let branch = root.branches.get(branchId);

  if (!branch) {
    branch = {
      branchId,
      knownElementSites: 0,
      sourceExtentUnknowns: [],
      sourceExtentUnknownKeys: new Set(),
      runtimeExtentUnknowns: [unknownAt("runtime-not-evaluated")],
      runtimeExtentUnknownKeys: new Set([unknownKey(unknownAt("runtime-not-evaluated"))]),
      pathSites: [],
      imageSites: [],
    };
    root.branches.set(branchId, branch);
  }

  return branch;
}

function withBranch(context: VisitContext, suffix: string): VisitContext {
  const prefix = context.branchId;

  return { ...context, branchId: prefix ? `${prefix}/${suffix}` : suffix };
}

function visitRecordChildren(
  value: Record<string, unknown>,
  context: VisitContext,
  recurse: (child: unknown, context: VisitContext) => void,
): void {
  for (const [key, child] of Object.entries(value)) {
    if (ignoredRecordChildKeys.has(key)) continue;
    recurse(child, context);
  }
}

function literalAttributeValue(attribute: Record<string, unknown>): string | undefined {
  if (attribute.kind === "static")
    return typeof attribute.value === "string" ? attribute.value : undefined;

  // JSX expression containers keep their own expression, even for a string literal.
  const expression = attribute.expression;

  if (attribute.kind !== "dynamic" || !isRecord(expression)) return undefined;

  if (expression.kind === "literal" && typeof expression.value === "string")
    return expression.value;

  if (
    expression.kind === "template" &&
    Array.isArray(expression.expressions) &&
    expression.expressions.length === 0 &&
    Array.isArray(expression.quasis) &&
    expression.quasis.length === 1
  ) {
    const part = expression.quasis[0];

    if (isRecord(part) && typeof part.cooked === "string") return part.cooked;
  }

  return undefined;
}

function collectElementAttributes(
  rawAttributes: unknown,
  tag: string,
  branch: MutableBranch,
  site: MutableSite,
  resolveRange: SvgSourceRangeResolver,
): void {
  if ((tag !== "path" && !isImageResourceElement(tag)) || !Array.isArray(rawAttributes)) return;

  // Event records store the name without the on: prefix.
  const attributes = rawAttributes.filter(
    (item): item is Record<string, unknown> =>
      isRecord(item) && (item.kind === "static" || item.kind === "dynamic"),
  );

  if (tag === "path") {
    const values = attributes.filter((item) => item.name === "d");

    if (values.length > 1) {
      const reason = unknownAt("ambiguous-path-attribute", site.span);

      site.pathFact = {
        siteId: site.siteId,
        status: "unknown",
        ...(site.span ? { elementSpan: site.span } : {}),
        unknownReason: reason.reason,
      };
      branch.pathSites.push(site.pathFact);
    } else if (values[0]) {
      const attribute = values[0];
      const attributeSpan = authoredSpan(attribute.span, resolveRange, {
        kind: "attribute",
        name: "d",
      });

      const data = literalAttributeValue(attribute);

      if (data === undefined) {
        const reason = unknownAt("dynamic-path-data", attributeSpan);

        site.pathFact = {
          siteId: site.siteId,
          status: "unknown",
          ...(site.span ? { elementSpan: site.span } : {}),
          ...(attributeSpan ? { attributeSpan } : {}),
          unknownReason: reason.reason,
        };
        branch.pathSites.push(site.pathFact);
      } else {
        const segments = countPathSegments(data);

        if (segments === undefined) {
          const reason = unknownAt("malformed-literal-path", attributeSpan);

          site.pathFact = {
            siteId: site.siteId,
            status: "unknown",
            ...(site.span ? { elementSpan: site.span } : {}),
            ...(attributeSpan ? { attributeSpan } : {}),
            unknownReason: reason.reason,
          };
          branch.pathSites.push(site.pathFact);
        } else {
          site.pathFact = {
            siteId: site.siteId,
            status: "complete",
            segmentCount: segments,
            ...(site.span ? { elementSpan: site.span } : {}),
            ...(attributeSpan ? { attributeSpan } : {}),
          };
          branch.pathSites.push(site.pathFact);
        }
      }
    } else {
      site.pathFact = {
        siteId: site.siteId,
        status: "absent",
        ...(site.span ? { elementSpan: site.span } : {}),
      };
      branch.pathSites.push(site.pathFact);
    }
  }

  if (!isImageResourceElement(tag)) return;
  const plain = attributes.filter((item) => item.name === "href");
  const hrefs = plain.length ? plain : attributes.filter((item) => item.name === "xlink:href");

  if (hrefs.length > 1) {
    const reason = unknownAt("ambiguous-image-href", site.span);

    site.imageFact = {
      siteId: site.siteId,
      status: "unknown",
      ...(site.span ? { elementSpan: site.span } : {}),
      unknownReason: reason.reason,
    };
    branch.imageSites.push(site.imageFact);
    return;
  }

  const href = hrefs[0];

  if (!href) {
    site.imageFact = {
      siteId: site.siteId,
      status: "absent",
      ...(site.span ? { elementSpan: site.span } : {}),
    };
    branch.imageSites.push(site.imageFact);
    return;
  }

  const attributeSpan = authoredSpan(href.span, resolveRange, {
    kind: "attribute",
    name: String(href.name),
  });

  const url = literalAttributeValue(href);

  if (url === undefined) {
    const reason = unknownAt("dynamic-image-href", attributeSpan);

    site.imageFact = {
      siteId: site.siteId,
      status: "unknown",
      ...(site.span ? { elementSpan: site.span } : {}),
      ...(attributeSpan ? { attributeSpan } : {}),
      unknownReason: reason.reason,
    };
    branch.imageSites.push(site.imageFact);
    return;
  }

  const result = decodedInlineDataUrlOctets(url);

  if (result.kind === "known") {
    site.imageFact = {
      siteId: site.siteId,
      status: "inline-data",
      payloadOctets: result.octets,
      ...(site.span ? { elementSpan: site.span } : {}),
      ...(attributeSpan ? { attributeSpan } : {}),
    };
    branch.imageSites.push(site.imageFact);
  } else if (result.kind === "none") {
    site.imageFact = {
      siteId: site.siteId,
      status: url ? "external" : "absent",
      ...(site.span ? { elementSpan: site.span } : {}),
      ...(attributeSpan ? { attributeSpan } : {}),
    };
    branch.imageSites.push(site.imageFact);
  } else {
    const reason = unknownAt("unsupported-inline-data-url", attributeSpan);

    site.imageFact = {
      siteId: site.siteId,
      status: "unknown",
      ...(site.span ? { elementSpan: site.span } : {}),
      ...(attributeSpan ? { attributeSpan } : {}),
      unknownReason: reason.reason,
    };
    branch.imageSites.push(site.imageFact);
  }
}

function collectMarkupAttributes(
  attributes: SvgMarkupFactNode["attributes"],
  tag: string,
  branch: MutableBranch,
  site: MutableSite,
): void {
  if (tag === "path") {
    const values = (attributes ?? []).filter((item) => item.localName === "d" && !item.namespace);

    if (values.length > 1) {
      const reason = unknownAt("ambiguous-path-attribute", site.span);

      site.pathFact = {
        siteId: site.siteId,
        status: "unknown",
        ...(site.span ? { elementSpan: site.span } : {}),
        unknownReason: reason.reason,
      };
      branch.pathSites.push(site.pathFact);
    } else if (values[0]) {
      const value = values[0];
      const attributeSpan = sourceSpan(value.sourceStart, value.sourceEnd);

      if (typeof value.value !== "string") {
        const reason = unknownAt("unavailable-path-data", attributeSpan);

        site.pathFact = {
          siteId: site.siteId,
          status: "unknown",
          ...(site.span ? { elementSpan: site.span } : {}),
          ...(attributeSpan ? { attributeSpan } : {}),
          unknownReason: reason.reason,
        };
        branch.pathSites.push(site.pathFact);
        return;
      }

      const segments = countPathSegments(value.value);

      if (segments === undefined) {
        const reason = unknownAt("malformed-literal-path", attributeSpan);

        site.pathFact = {
          siteId: site.siteId,
          status: "unknown",
          ...(site.span ? { elementSpan: site.span } : {}),
          ...(attributeSpan ? { attributeSpan } : {}),
          unknownReason: reason.reason,
        };
        branch.pathSites.push(site.pathFact);
      } else {
        site.pathFact = {
          siteId: site.siteId,
          status: "complete",
          segmentCount: segments,
          ...(site.span ? { elementSpan: site.span } : {}),
          ...(attributeSpan ? { attributeSpan } : {}),
        };
        branch.pathSites.push(site.pathFact);
      }
    } else {
      site.pathFact = {
        siteId: site.siteId,
        status: "absent",
        ...(site.span ? { elementSpan: site.span } : {}),
      };
      branch.pathSites.push(site.pathFact);
    }
  }

  if (!isImageResourceElement(tag)) return;
  // SVG 2 uses the unqualified href whenever it is present, even if its value is empty.
  const plain = (attributes ?? []).filter((item) => item.localName === "href" && !item.namespace);
  const hrefs = plain.length
    ? plain
    : (attributes ?? []).filter(
        (item) => item.localName === "href" && item.namespace === xlinkNamespace,
      );

  if (hrefs.length > 1) {
    const reason = unknownAt("ambiguous-image-href", site.span);

    site.imageFact = {
      siteId: site.siteId,
      status: "unknown",
      ...(site.span ? { elementSpan: site.span } : {}),
      unknownReason: reason.reason,
    };
    branch.imageSites.push(site.imageFact);
    return;
  }

  const href = hrefs[0];

  if (!href) {
    site.imageFact = {
      siteId: site.siteId,
      status: "absent",
      ...(site.span ? { elementSpan: site.span } : {}),
    };
    branch.imageSites.push(site.imageFact);
    return;
  }

  const attributeSpan = sourceSpan(href.sourceStart, href.sourceEnd);

  if (typeof href.value !== "string") {
    const reason = unknownAt("unavailable-image-href", attributeSpan);

    site.imageFact = {
      siteId: site.siteId,
      status: "unknown",
      ...(site.span ? { elementSpan: site.span } : {}),
      ...(attributeSpan ? { attributeSpan } : {}),
      unknownReason: reason.reason,
    };
    branch.imageSites.push(site.imageFact);
    return;
  }

  const value = href.value;
  const result = decodedInlineDataUrlOctets(value);

  if (result.kind === "known") {
    site.imageFact = {
      siteId: site.siteId,
      status: "inline-data",
      payloadOctets: result.octets,
      ...(site.span ? { elementSpan: site.span } : {}),
      ...(attributeSpan ? { attributeSpan } : {}),
    };
    branch.imageSites.push(site.imageFact);
  } else if (result.kind === "none") {
    site.imageFact = {
      siteId: site.siteId,
      status: value ? "external" : "absent",
      ...(site.span ? { elementSpan: site.span } : {}),
      ...(attributeSpan ? { attributeSpan } : {}),
    };
    branch.imageSites.push(site.imageFact);
  } else {
    const reason = unknownAt("unsupported-inline-data-url", attributeSpan);

    site.imageFact = {
      siteId: site.siteId,
      status: "unknown",
      ...(site.span ? { elementSpan: site.span } : {}),
      ...(attributeSpan ? { attributeSpan } : {}),
      unknownReason: reason.reason,
    };
    branch.imageSites.push(site.imageFact);
  }
}

const inlineDataUrlMetadata =
  /^(?:[a-z0-9!$&'*+.^_`|~-]+\/[a-z0-9!$&'*+.^_`|~-]+)?(?:;[a-z0-9!$&'*+.^_`|~-]+=[a-z0-9!$&'*+.^_`|~-]+)*(?:;base64)?$/iu;

function decodedInlineDataUrlOctets(
  value: string,
): { kind: "none" } | { kind: "unknown" } | { kind: "known"; octets: number } {
  if (!/^data:/iu.test(value)) {
    // URL parsing trims leading controls and ignores tabs and newlines within a scheme.
    let matched = 0;

    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);

      if ((matched === 0 && code <= 0x20) || code === 9 || code === 10 || code === 13) continue;

      if (value[index]!.toLowerCase() !== "data:"[matched]) break;

      if (++matched === 5) return { kind: "unknown" };
    }

    return { kind: "none" };
  }

  const comma = value.indexOf(",", 5);

  if (comma < 0) return { kind: "unknown" };

  for (let index = 5; index < comma; index++) {
    const code = value.charCodeAt(index);

    if (code < 0x21 || code > 0x7e || code === 0x25) return { kind: "unknown" };
  }

  if (!inlineDataUrlMetadata.test(value.slice(5, comma))) return { kind: "unknown" };
  const base64 = comma >= 12 && value.slice(comma - 7, comma).toLowerCase() === ";base64";
  let octets = 0;
  let alphabetLength = 0;
  let padding = 0;

  // Stop at a literal fragment delimiter before decoding escapes such as %23.
  for (let index = comma + 1; index < value.length;) {
    let byte = value.charCodeAt(index);

    if (byte === 0x23) break;

    if (
      byte === 0x09 ||
      byte === 0x0a ||
      byte === 0x0d ||
      byte === 0x3f ||
      (byte <= 0x20 && index === value.length - 1)
    )
      return { kind: "unknown" };

    if (byte === 0x25) {
      if (!isHexPair(value, index + 1)) return { kind: "unknown" };

      byte = (hexValue(value.charCodeAt(index + 1)) << 4) | hexValue(value.charCodeAt(index + 2));
      index += 3;
    } else if (byte > 0x7f) {
      if (base64) return { kind: "unknown" };

      const codePoint = value.codePointAt(index)!;

      octets += utf8OctetLength(codePoint);
      index += codePoint > 0xffff ? 2 : 1;
      continue;
    } else index++;

    if (!base64) {
      octets++;
      continue;
    }

    if (isAsciiWhitespace(byte)) continue;

    if (byte === 0x3d) {
      padding++;
      if (padding > 2) return { kind: "unknown" };
      continue;
    }

    if (padding !== 0 || !isBase64Byte(byte)) return { kind: "unknown" };
    alphabetLength++;
  }

  if (!base64) return { kind: "known", octets };
  const total = alphabetLength + padding;

  if (
    padding &&
    (total % 4 !== 0 ||
      (padding === 1 && alphabetLength % 4 !== 3) ||
      (padding === 2 && alphabetLength % 4 !== 2))
  )
    return { kind: "unknown" };

  if (!padding && alphabetLength % 4 === 1) return { kind: "unknown" };
  return { kind: "known", octets: Math.floor((alphabetLength * 6) / 8) };
}

function countPathSegments(value: string): number | undefined {
  const scanner = new PathScanner(value);
  let command = "";
  let segments = 0;
  let hasMoveto = false;

  while (true) {
    scanner.skipWhitespace();
    if (scanner.done) return segments;
    const next = scanner.peek();

    if (isPathCommand(next)) {
      command = next;
      scanner.advance();

      if (command === "Z" || command === "z") {
        if (!hasMoveto) return undefined;
        command = "";
        continue;
      }

      const count = scanner.readCommandGroups(command);

      if (count === undefined || count === 0) return undefined;

      if (command === "M" || command === "m") {
        hasMoveto = true;
        segments += count - 1;
      } else {
        if (!hasMoveto) return undefined;
        segments += count;
      }

      command = scanner.takeImplicitCommand(command);
      continue;
    }

    if (!command || !hasMoveto) return undefined;
    // SVG's moveto grammar changes subsequent coordinate pairs into implicit lineto segments.
    const count = scanner.readCommandGroups(command);

    if (count === undefined || count === 0) return undefined;
    segments += count;
    command = scanner.takeImplicitCommand(command);
  }
}

class PathScanner {
  private index = 0;
  constructor(private readonly source: string) {}
  get done(): boolean {
    return this.index >= this.source.length;
  }

  peek(): string {
    return this.source[this.index] ?? "";
  }

  advance(): void {
    this.index++;
  }

  skipWhitespace(): void {
    while (isPathWhitespace(this.peek())) this.index++;
  }

  takeImplicitCommand(command: string): string {
    return command === "M" ? "L" : command === "m" ? "l" : command;
  }

  readCommandGroups(command: string): number | undefined {
    const lower = command.toLowerCase();
    const arity: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7 };
    const values = arity[lower];

    if (!values) return undefined;
    let groups = 0;

    while (true) {
      if (!this.readTuple(lower, values)) return undefined;
      groups++;
      const saved = this.index;

      this.skipWhitespace();
      if (this.done || isPathCommand(this.peek())) return groups;

      if (this.peek() === ",") {
        this.index++;
        this.skipWhitespace();
        if (!isNumberStart(this.peek())) return undefined;
      } else if (this.index === saved && !isNumberStart(this.peek())) {
        return undefined;
      } else if (!isNumberStart(this.peek())) {
        return undefined;
      }
    }
  }

  private readTuple(command: string, arity: number): boolean {
    for (let index = 0; index < arity; index++) {
      const allowAdjacentDigit = command === "a" && index > 2;

      if (!this.prepareParameter(index === 0, allowAdjacentDigit)) return false;

      if (command === "a" && (index === 3 || index === 4)) {
        const flag = this.peek();

        if (flag !== "0" && flag !== "1") return false;
        this.advance();
      } else if (!this.readNumber()) return false;
    }

    return true;
  }

  private prepareParameter(first: boolean, allowAdjacentDigit: boolean): boolean {
    const before = this.index;

    this.skipWhitespace();
    const hadWhitespace = this.index > before;

    if (this.peek() === ",") {
      if (first) return false;
      this.index++;
      this.skipWhitespace();
      return isNumberStart(this.peek()) || (allowAdjacentDigit && isDigit(this.peek()));
    }

    if (first || hadWhitespace) return true;
    return isNumberStart(this.peek()) || (allowAdjacentDigit && isDigit(this.peek()));
  }

  private readNumber(): boolean {
    const start = this.index;

    if (this.peek() === "+" || this.peek() === "-") this.index++;
    let digits = 0;

    while (isDigit(this.peek())) {
      this.index++;
      digits++;
    }

    if (this.peek() === ".") {
      this.index++;
      let fractionalDigits = 0;

      while (isDigit(this.peek())) {
        this.index++;
        digits++;
        fractionalDigits++;
      }

      if (fractionalDigits === 0) {
        this.index = start;
        return false;
      }
    }

    if (!digits) {
      this.index = start;
      return false;
    }

    if (this.peek() === "e" || this.peek() === "E") {
      this.index++;
      if (this.peek() === "+" || this.peek() === "-") this.index++;
      let exponentDigits = 0;

      while (isDigit(this.peek())) {
        this.index++;
        exponentDigits++;
      }

      if (!exponentDigits) {
        this.index = start;
        return false;
      }
    }

    return true;
  }
}

function freezeRoot(root: MutableRoot): SvgAdvisoryRootFacts {
  return {
    rootId: root.rootId,
    ...(root.span ? { span: root.span } : {}),
    branches: [...root.branches.values()].map((branch) => ({
      branchId: branch.branchId,
      knownElementSites: branch.knownElementSites,
      sourceExtent: {
        complete: branch.sourceExtentUnknowns.length === 0,
        unknowns: branch.sourceExtentUnknowns,
      },
      pathSites: branch.pathSites,
      imageSites: branch.imageSites,
      runtimeExtent: {
        status: "unknown" as const,
        unknowns: branch.runtimeExtentUnknowns,
      },
    })),
  };
}

function markPathUnknown(site: MutablePathSite, reason: SvgFactUnknown): void {
  if (site.status === "unknown") return;
  site.status = "unknown";
  site.unknownReason = reason.reason;
  if (reason.span) site.attributeSpan = reason.span;
  delete site.segmentCount;
}

function markImageUnknown(site: MutableImageSite, reason: SvgFactUnknown): void {
  if (site.status === "unknown") return;
  site.status = "unknown";
  site.unknownReason = reason.reason;
  if (reason.span) site.attributeSpan = reason.span;
  delete site.payloadOctets;
}

function addSourceExtentUnknown(branch: MutableBranch, unknown: SvgFactUnknown): void {
  const key = unknownKey(unknown);

  if (branch.sourceExtentUnknownKeys.has(key)) return;
  branch.sourceExtentUnknownKeys.add(key);
  branch.sourceExtentUnknowns.push(unknown);
}

function addExtentUnknown(
  branch: MutableBranch,
  unknown: SvgFactUnknown,
  fallback?: SourceSpan,
): void {
  const withFallback = unknown.span || !fallback ? unknown : { ...unknown, span: fallback };
  const key = unknownKey(withFallback);

  if (branch.runtimeExtentUnknownKeys.has(key)) return;
  branch.runtimeExtentUnknownKeys.add(key);
  branch.runtimeExtentUnknowns.push(withFallback);
}

function unknownKey(unknown: SvgFactUnknown): string {
  return JSON.stringify([unknown.reason, unknown.span?.start, unknown.span?.end]);
}

function unknownAt(reason: string, span?: SourceSpan): SvgFactUnknown {
  return { reason, ...(span ? { span } : {}) };
}

function spanOf(value: unknown): SourceSpan | undefined {
  if (!isRecord(value) || typeof value.start !== "number" || typeof value.end !== "number")
    return undefined;

  return { start: value.start, end: value.end };
}

function authoredSpan(
  value: unknown,
  resolveRange: SvgSourceRangeResolver,
  role: SvgSourceRole,
): SourceSpan | undefined {
  const span = spanOf(value);

  return span ? resolveRange(span, role) : undefined;
}

function sourceSpan(start?: number, end?: number): SourceSpan | undefined {
  return start !== undefined && end !== undefined ? { start, end } : undefined;
}

function createSpanIndex<T>(
  values: readonly T[],
  getSpan: (value: T) => SourceSpan | undefined,
): SpanIndex<T> {
  const ordered = values
    .flatMap((value) => {
      const span = getSpan(value);

      return span ? [{ value, span }] : [];
    })
    .sort((left, right) =>
      left.span.start === right.span.start
        ? right.span.end - left.span.end
        : left.span.start - right.span.start,
    );
  let leafCount = 1;

  while (leafCount < ordered.length) leafCount *= 2;
  const maxEnd = Array(leafCount * 2).fill(Number.NEGATIVE_INFINITY) as number[];

  for (let index = 0; index < ordered.length; index++)
    maxEnd[leafCount + index] = ordered[index]!.span.end;

  for (let index = leafCount - 1; index > 0; index--)
    maxEnd[index] = Math.max(maxEnd[index * 2]!, maxEnd[index * 2 + 1]!);

  return { entries: ordered, leafCount, maxEnd };
}

function findSmallestContainingSpan<T>(index: SpanIndex<T>, target: SourceSpan): T | undefined {
  let low = 0;
  let high = index.entries.length;

  while (low < high) {
    const middle = (low + high) >>> 1;

    if (index.entries[middle]!.span.start <= target.start) low = middle + 1;
    else high = middle;
  }

  const last = findRightmostContainingIndex(index, 1, 0, index.leafCount - 1, low - 1, target.end);

  if (last < 0) return undefined;
  const candidate = index.entries[last];

  return candidate && contains(candidate.span, target) ? candidate.value : undefined;
}

function findRightmostContainingIndex(
  index: SpanIndex<unknown>,
  node: number,
  start: number,
  end: number,
  maxIndex: number,
  targetEnd: number,
): number {
  if (start > maxIndex || index.maxEnd[node]! < targetEnd) return -1;
  if (start === end) return start < index.entries.length ? start : -1;
  const middle = (start + end) >>> 1;
  const right = findRightmostContainingIndex(
    index,
    node * 2 + 1,
    middle + 1,
    end,
    maxIndex,
    targetEnd,
  );

  if (right >= 0) return right;
  return findRightmostContainingIndex(index, node * 2, start, middle, maxIndex, targetEnd);
}

function contains(outer?: SourceSpan, inner?: SourceSpan): boolean {
  return Boolean(outer && inner && outer.start <= inner.start && outer.end >= inner.end);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : fallback;
}

function isPathCommand(value: string): boolean {
  return "MmZzLlHhVvCcSsQqTtAa".includes(value) && value.length === 1;
}

function isNumberStart(value: string): boolean {
  return isDigit(value) || value === "+" || value === "-" || value === ".";
}

function isDigit(value: string): boolean {
  return value >= "0" && value <= "9";
}

function isPathWhitespace(value: string): boolean {
  return value === " " || value === "\t" || value === "\n" || value === "\r" || value === "\f";
}

function isHexPair(value: string, index: number): boolean {
  return isHex(value[index] ?? "") && isHex(value[index + 1] ?? "");
}

function isHex(value: string): boolean {
  return isDigit(value) || (value >= "a" && value <= "f") || (value >= "A" && value <= "F");
}

function hexValue(value: number): number {
  if (value >= 0x30 && value <= 0x39) return value - 0x30;
  if (value >= 0x41 && value <= 0x46) return value - 0x41 + 10;
  return value - 0x61 + 10;
}

function utf8OctetLength(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

function isAsciiWhitespace(value: number): boolean {
  return value === 0x09 || value === 0x0a || value === 0x0c || value === 0x0d || value === 0x20;
}

function isBase64Byte(value: number): boolean {
  return (
    (value >= 0x41 && value <= 0x5a) ||
    (value >= 0x61 && value <= 0x7a) ||
    (value >= 0x30 && value <= 0x39) ||
    value === 0x2b ||
    value === 0x2f
  );
}

function isImageResourceElement(tag: string): boolean {
  return tag === "image";
}
