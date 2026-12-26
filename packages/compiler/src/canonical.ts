import { parseSync, type Program } from "oxc-parser";
import { parseFragment } from "parse5";
import type {
  CanonicalArgument,
  CanonicalAttribute,
  CanonicalChild,
  CanonicalComponent,
  CanonicalComponentProp,
  CanonicalCatchClause,
  CanonicalClassElement,
  CanonicalElement,
  CanonicalForLeft,
  CanonicalExpression,
  CanonicalImportSpecifier,
  CanonicalModule,
  CanonicalPattern,
  CanonicalProperty,
  CanonicalTemplateQuasi,
  CanonicalStatement,
  CanonicalStatementBlock,
  CanonicalSwitchCase,
  CanonicalVariableDeclaration,
  CompilerDiagnostic,
  SourceSpan,
} from "./ir.ts";
import { isCanonicalChild } from "./ir.ts";
import { childNamespace, namespaceForTag, type NamespaceContext } from "./namespace.ts";
import { resolveModuleBindings, type CapabilityBindingKeys } from "./resolve.ts";
import {
  collectAsyncBoundaryBindings,
  isAsyncBoundaryReference,
} from "./async-boundary-identity.ts";
import {
  componentFactoryExpression,
  isConventionalComponentFilename,
  isComponentBody,
  localNativeTableChildrenProjections,
  localSingleUseRenderedChildBindings,
  type LocalNativeTableChildrenProjection,
} from "./component-analysis.ts";
import { analyzeNativeEventOptions } from "./event-options.ts";

type AstNode = { readonly type: string; readonly [key: string]: unknown };

interface MarkerImports {
  readonly unsafeFunctions: ReadonlySet<string>;
  readonly clientNamespaces: ReadonlySet<string>;
  readonly asyncBoundaryNames: ReadonlySet<string>;
  readonly asyncBoundaryNamespaces: ReadonlySet<string>;
  /** Private parse data keyed by prop spans, which the resolver preserves. */
  readonly pendingAsyncBoundaryFallbacks: WeakMap<
    SourceSpan,
    {
      readonly candidateDiagnostics: readonly CompilerDiagnostic[];
      readonly ordinaryDiagnostics: readonly CompilerDiagnostic[];
      readonly hasCandidateChild: boolean;
      readonly hasOrdinaryExpression: boolean;
    }
  >;
  readonly pendingAsyncBoundaryDiagnostics: WeakMap<SourceSpan, CompilerDiagnostic>;
  readonly componentParentNamespaces: Map<string, NamespaceContext>;
  readonly documentShell: boolean;
  readonly capabilityKeys?: CapabilityBindingKeys;
  readonly terminalCli?: boolean;
}

function node(value: unknown): AstNode | null {
  return typeof value === "object" && value !== null && "type" in value ? (value as AstNode) : null;
}

function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function span(input: AstNode): SourceSpan {
  return {
    start: typeof input.start === "number" ? input.start : 0,
    end: typeof input.end === "number" ? input.end : 0,
  };
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function exportName(value: unknown): string | null {
  const item = node(value);

  if (!item) return null;

  if (typeof item.name === "string") return item.name;

  return typeof item.value === "string" ? item.value : null;
}

/** Convert an Oxc AST into the tool-independent canonical render module. */
export interface CanonicalizeOptions {
  /** Permit the explicitly validated root document shell shape. */
  readonly documentShell?: boolean;
  /** @internal Traverse executable source without generating a render module. */
  readonly capabilityKeys?: CapabilityBindingKeys;
  /** @internal Select the fixed creator terminal schema before canonical lowering. */
  readonly terminalCli?: boolean;
}

/** Convert an Oxc AST into the tool-independent canonical render module. */
export function canonicalize(
  program: Program,
  filename: string,
  options: CanonicalizeOptions = {},
): CanonicalModule {
  const diagnostics: CompilerDiagnostic[] = [];
  const markers = {
    ...markerImports(program),
    capabilityKeys: options.capabilityKeys,
    documentShell: options.documentShell === true,
    terminalCli: options.terminalCli === true,
  };
  const body = list(program.body)
    .map((item) => statement(node(item), diagnostics, markers))
    .filter((item): item is CanonicalStatement => item !== null);
  const marked = isConventionalComponentFilename(filename)
    ? markConventionalDefaultComponent(body)
    : body;
  const resolved = resolveModuleBindings(
    { version: 1, filename, body: marked, diagnostics },
    markers.capabilityKeys,
  );
  const finalized = finalizeAsyncBoundaryComponents(resolved, markers);
  const projected = markers.terminalCli
    ? finalized
    : validateLocalNativeTableProjections(finalized, markers.componentParentNamespaces);
  const validated = markers.documentShell ? validateDocumentShell(projected) : projected;
  const assigned = assignOccurrences(validated);
  const nativeEvents = markers.terminalCli
    ? { diagnostics: [] }
    : analyzeNativeEventOptions(assigned);

  return {
    ...assigned,
    diagnostics: [...assigned.diagnostics, ...nativeEvents.diagnostics],
  };
}

function sourceSpanKey(span: SourceSpan): string {
  return `${span.start}:${span.end}`;
}

function sourceSpanNode(span: SourceSpan): AstNode {
  return { type: "CanonicalTableContext", start: span.start, end: span.end };
}

function resolveSingleUseRenderedChild(
  child: CanonicalChild,
  bindings: ReadonlyMap<string, CanonicalChild>,
  resolving = new Set<string>(),
): CanonicalChild {
  if (child.kind === "dynamic-child" && child.expression.kind === "identifier") {
    const bindingId = child.expression.referenceId;
    const initializer = bindingId === undefined ? undefined : bindings.get(bindingId);

    if (bindingId !== undefined && initializer && !resolving.has(bindingId)) {
      resolving.add(bindingId);
      const resolved = resolveSingleUseRenderedChild(initializer, bindings, resolving);

      resolving.delete(bindingId);

      return resolved;
    }
  }

  if (child.kind === "fragment")
    return {
      ...child,
      children: child.children.map((item) =>
        resolveSingleUseRenderedChild(item, bindings, resolving),
      ),
    };

  if (child.kind === "conditional")
    return {
      ...child,
      consequent: child.consequent
        ? resolveSingleUseRenderedChild(child.consequent, bindings, resolving)
        : null,
      alternate: child.alternate
        ? resolveSingleUseRenderedChild(child.alternate, bindings, resolving)
        : null,
    };

  if (child.kind === "list")
    return { ...child, body: resolveSingleUseRenderedChild(child.body, bindings, resolving) };

  if (child.kind === "element")
    return {
      ...child,
      children: child.children.map((item) =>
        resolveSingleUseRenderedChild(item, bindings, resolving),
      ),
    };

  return child;
}

interface CanonicalWalkContext {
  readonly insideComponentProps: boolean;
  readonly insideCallback: boolean;
  readonly componentBindings: ReadonlySet<string>;
  readonly parent?: Record<string, unknown>;
  readonly parentKey?: string;
  readonly grandparent?: Record<string, unknown>;
  readonly grandparentKey?: string;
}

function resolvedRenderComponentBindings(module: CanonicalModule): ReadonlySet<string> {
  const references = new Map<
    string,
    { componentUse: boolean; defaultExportUse: boolean; otherUse: boolean }
  >();
  const emptyContext: CanonicalWalkContext = {
    insideComponentProps: false,
    insideCallback: false,
    componentBindings: new Set(),
  };

  walkCanonicalValue(
    module.body,
    (record, _insideComponentProps, _insideCallback, context) => {
      if (record.kind !== "identifier" || typeof record.referenceId !== "string") return;

      const parent = context.parent;
      const isComponentUse =
        (parent?.kind === "component" || parent?.kind === "await-child") &&
        context.parentKey === "reference" &&
        parent.reference === record;
      const isDefaultExportUse =
        parent?.kind === "expression" &&
        context.parentKey === "expression" &&
        context.grandparent?.kind === "export" &&
        context.grandparentKey === "declaration" &&
        context.grandparent.exportKind === "default";
      const uses = references.get(record.referenceId) ?? {
        componentUse: false,
        defaultExportUse: false,
        otherUse: false,
      };

      uses.componentUse ||= isComponentUse;
      uses.defaultExportUse ||= isDefaultExportUse;
      uses.otherUse ||= !isComponentUse && !isDefaultExportUse;
      references.set(record.referenceId, uses);
    },
    emptyContext,
  );

  const componentBindings = new Set<string>();

  walkCanonicalValue(
    module.body,
    (record, _insideComponentProps, _insideCallback, context) => {
      if (record.kind === "function" && typeof record.bindingId === "string") {
        const uses = references.get(record.bindingId);
        const isDefaultExportDeclaration =
          context.parent?.kind === "export" &&
          context.parentKey === "declaration" &&
          context.parent.exportKind === "default";

        if (
          record.generator !== true &&
          uses?.otherUse !== true &&
          (record.component === true ||
            record.props !== undefined ||
            ((isDefaultExportDeclaration || uses?.componentUse === true) &&
              typeof record.body === "object" &&
              record.body !== null &&
              (record.body as Record<string, unknown>).kind === "block" &&
              isComponentBody(record.body as CanonicalStatementBlock)))
        )
          componentBindings.add(record.bindingId);
      }

      if (record.kind !== "variable" || record.declarationKind !== "const") return;

      const declarations = record.declarations;

      if (!Array.isArray(declarations)) return;

      for (const raw of declarations) {
        if (typeof raw !== "object" || raw === null) continue;

        const declaration = raw as Record<string, unknown>;
        const pattern = declaration.pattern;
        const initializer = declaration.initializer;

        if (
          typeof pattern !== "object" ||
          pattern === null ||
          (pattern as Record<string, unknown>).kind !== "identifier" ||
          typeof (pattern as Record<string, unknown>).bindingId !== "string" ||
          typeof initializer !== "object" ||
          initializer === null ||
          isCanonicalChild(initializer as CanonicalChild)
        )
          continue;

        const bindingId = (pattern as Record<string, unknown>).bindingId as string;
        const factory = componentFactoryExpression(initializer as CanonicalExpression);
        const uses = references.get(bindingId);

        if (
          factory &&
          uses?.otherUse !== true &&
          (factory.component === true ||
            factory.props !== undefined ||
            uses?.componentUse === true ||
            uses?.defaultExportUse === true)
        )
          componentBindings.add(bindingId);
      }
    },
    emptyContext,
  );

  return componentBindings;
}

function isResolvedComponentFunction(
  record: Record<string, unknown>,
  context: CanonicalWalkContext,
): boolean {
  if (record.kind === "function")
    return typeof record.bindingId === "string" && context.componentBindings.has(record.bindingId);

  if (
    (record.kind === "arrow" || record.kind === "function-expression") &&
    context.parentKey === "initializer" &&
    context.parent
  ) {
    const pattern = context.parent.pattern;

    const bindingId =
      typeof pattern === "object" &&
      pattern !== null &&
      (pattern as Record<string, unknown>).kind === "identifier" &&
      typeof (pattern as Record<string, unknown>).bindingId === "string" &&
      ((pattern as Record<string, unknown>).bindingId as string);

    if (typeof bindingId === "string") return context.componentBindings.has(bindingId);
  }

  const isDefaultExportExpression =
    context.parent?.kind === "expression" &&
    context.parentKey === "expression" &&
    context.grandparent?.kind === "export" &&
    context.grandparentKey === "declaration" &&
    context.grandparent.exportKind === "default";

  return (
    isDefaultExportExpression &&
    (record.component === true ||
      record.props !== undefined ||
      componentFactoryExpression(record as CanonicalExpression) !== undefined)
  );
}

function walkCanonicalValue(
  value: unknown,
  visit: (
    record: Record<string, unknown>,
    insideComponentProps: boolean,
    insideCallback: boolean,
    context: CanonicalWalkContext,
  ) => void,
  context: CanonicalWalkContext,
  seen = new WeakMap<object, Set<number>>(),
): void {
  if (Array.isArray(value)) {
    for (const item of value) walkCanonicalValue(item, visit, context, seen);

    return;
  }

  if (typeof value !== "object" || value === null) return;

  const contextId =
    Number(context.insideComponentProps) |
    (Number(context.insideCallback) << 1) |
    (Number(context.parentKey === "initializer") << 2) |
    (Number(
      (context.parent?.kind === "component" || context.parent?.kind === "await-child") &&
        context.parentKey === "reference",
    ) <<
      3) |
    (Number(
      context.parent?.kind === "expression" &&
        context.parentKey === "expression" &&
        context.grandparent?.kind === "export" &&
        context.grandparentKey === "declaration" &&
        context.grandparent.exportKind === "default",
    ) <<
      4);
  const contexts = seen.get(value) ?? new Set<number>();

  if (contexts.has(contextId)) return;

  contexts.add(contextId);
  seen.set(value, contexts);

  const record = value as Record<string, unknown>;

  visit(record, context.insideComponentProps, context.insideCallback, context);
  const callback =
    context.insideCallback ||
    ((record.kind === "function" ||
      record.kind === "arrow" ||
      record.kind === "function-expression") &&
      !isResolvedComponentFunction(record, context));

  for (const [key, child] of Object.entries(record))
    walkCanonicalValue(
      child,
      visit,
      {
        insideComponentProps:
          context.insideComponentProps || (record.kind === "component" && key === "props"),
        insideCallback: callback,
        componentBindings: context.componentBindings,
        grandparent: context.parent,
        grandparentKey: context.parentKey,
        parent: record,
        parentKey: key,
      },
      seen,
    );
}

function validateProjectedTableChildPositions(
  children: readonly CanonicalChild[],
  diagnostics: CompilerDiagnostic[],
  revalidatedSpans: Set<string>,
  renderedChildBindings: ReadonlyMap<string, CanonicalChild>,
): void {
  const tableContext: NamespaceContext = { namespace: "html", tag: "table" };

  for (const child of children) {
    if (child.kind === "fragment") {
      validateProjectedTableChildPositions(
        child.children,
        diagnostics,
        revalidatedSpans,
        renderedChildBindings,
      );

      continue;
    }

    if (child.kind === "conditional") {
      if (child.consequent)
        validateProjectedTableChildPositions(
          [child.consequent],
          diagnostics,
          revalidatedSpans,
          renderedChildBindings,
        );

      if (child.alternate)
        validateProjectedTableChildPositions(
          [child.alternate],
          diagnostics,
          revalidatedSpans,
          renderedChildBindings,
        );

      continue;
    }

    if (child.kind === "list") {
      validateProjectedTableChildPositions(
        [child.body],
        diagnostics,
        revalidatedSpans,
        renderedChildBindings,
      );

      continue;
    }

    if (child.kind === "element") {
      if (child.namespace !== "html" || !isTableStructureTag(child.tag.toLowerCase())) continue;

      revalidatedSpans.add(sourceSpanKey(child.span));
      validateParserShape(
        child.tag,
        sourceSpanNode(child.span),
        diagnostics,
        child.children,
        child.contentMode,
        child.impliedTbodyRanges,
        tableContext,
        namespaceForTag(tableContext, child.tag),
      );

      continue;
    }

    if (child.kind !== "component") continue;

    for (const prop of child.props) {
      if (prop.kind !== "fallback") continue;

      validateProjectedTableSequence(
        [prop.child],
        prop.span,
        diagnostics,
        revalidatedSpans,
        renderedChildBindings,
      );
    }
  }
}

function validateProjectedTableSequence(
  children: readonly CanonicalChild[],
  span: SourceSpan,
  diagnostics: CompilerDiagnostic[],
  revalidatedSpans: Set<string>,
  renderedChildBindings: ReadonlyMap<string, CanonicalChild>,
): void {
  const resolvedChildren = children.map((child) =>
    resolveSingleUseRenderedChild(child, renderedChildBindings),
  );
  const lowered = lowerStaticTableRows(resolvedChildren);

  validateParserShape(
    "table",
    sourceSpanNode(span),
    diagnostics,
    lowered.children,
    undefined,
    lowered.impliedTbodyRanges,
    { namespace: "html" },
    { namespace: "html", tag: "table" },
  );

  validateProjectedTableChildPositions(
    lowered.children,
    diagnostics,
    revalidatedSpans,
    renderedChildBindings,
  );
}

function validateLocalNativeTableProjections(
  module: CanonicalModule,
  componentParentNamespaces: ReadonlyMap<string, NamespaceContext>,
): CanonicalModule {
  const projections = localNativeTableChildrenProjections(module);

  if (projections.size === 0) return module;

  const callSiteContexts = new Map<
    string,
    { readonly componentBindingId: string; readonly isQualified: boolean }
  >();
  const walkContext: CanonicalWalkContext = {
    insideComponentProps: false,
    insideCallback: false,
    componentBindings: resolvedRenderComponentBindings(module),
  };

  walkCanonicalValue(
    module.body,
    (record, insideComponentProps, insideCallback) => {
      if (record.kind !== "component") return;

      const reference = record.reference;

      if (typeof reference !== "object" || reference === null) return;

      const referenceRecord = reference as Record<string, unknown>;

      if (
        referenceRecord.kind !== "identifier" ||
        typeof referenceRecord.referenceId !== "string" ||
        !projections.has(referenceRecord.referenceId)
      )
        return;

      const componentSpan = record.span;

      if (
        typeof componentSpan !== "object" ||
        componentSpan === null ||
        typeof (componentSpan as Record<string, unknown>).start !== "number" ||
        typeof (componentSpan as Record<string, unknown>).end !== "number"
      )
        return;

      const span = componentSpan as SourceSpan;
      const parentNamespace = componentParentNamespaces.get(sourceSpanKey(span));

      callSiteContexts.set(sourceSpanKey(span), {
        componentBindingId: referenceRecord.referenceId,
        isQualified:
          !insideComponentProps &&
          !insideCallback &&
          parentNamespace?.tag !== undefined &&
          isValidTableStructurePosition("table", parentNamespace),
      });
    },
    walkContext,
  );

  const activeProjections = new Map<string, LocalNativeTableChildrenProjection>();

  for (const [bindingId, projection] of projections) {
    if (
      projection.callSiteSpans.length > 0 &&
      projection.callSiteSpans.every(
        (span) => callSiteContexts.get(sourceSpanKey(span))?.isQualified === true,
      )
    )
      activeProjections.set(bindingId, projection);
  }

  if (activeProjections.size === 0) return module;

  const revalidatedSpans = new Set<string>();
  const projectionDiagnostics: CompilerDiagnostic[] = [];
  const renderedChildBindings = localSingleUseRenderedChildBindings(module);

  for (const projection of activeProjections.values()) {
    revalidatedSpans.add(sourceSpanKey(projection.table.span));
    validateParserShape(
      "table",
      sourceSpanNode(projection.table.span),
      projectionDiagnostics,
      projection.table.children,
      projection.table.contentMode,
      projection.table.impliedTbodyRanges,
      { namespace: "html" },
      { namespace: "html", tag: "table" },
      false,
      projection.projectedChildrenSpan,
    );
  }

  walkCanonicalValue(
    module.body,
    (record, insideComponentProps, insideCallback) => {
      if (insideComponentProps || insideCallback) return;
      if (record.kind !== "component") return;

      const reference = record.reference;

      if (typeof reference !== "object" || reference === null) return;

      const referenceRecord = reference as Record<string, unknown>;

      if (referenceRecord.kind !== "identifier" || typeof referenceRecord.referenceId !== "string")
        return;

      if (!activeProjections.has(referenceRecord.referenceId)) return;

      const componentSpan = record.span;

      if (
        typeof componentSpan !== "object" ||
        componentSpan === null ||
        typeof (componentSpan as Record<string, unknown>).start !== "number" ||
        typeof (componentSpan as Record<string, unknown>).end !== "number"
      )
        return;

      const sourceSpan = componentSpan as SourceSpan;
      const parentNamespace = componentParentNamespaces.get(sourceSpanKey(sourceSpan));

      if (!parentNamespace || !isValidTableStructurePosition("table", parentNamespace)) {
        projectionDiagnostics.push({
          code: "HES-HTML-CONTEXT",
          severity: "error",
          message:
            "<table> is rejected because HTML parser insertion rules are not modeled by this direct-DOM profile.",
          span: sourceSpan,
        });

        return;
      }

      if (!Array.isArray(record.props)) return;

      const childrenProp = record.props.find(
        (prop) =>
          typeof prop === "object" &&
          prop !== null &&
          (prop as Record<string, unknown>).kind === "children",
      ) as Extract<CanonicalComponentProp, { kind: "children" }> | undefined;

      if (childrenProp)
        validateProjectedTableSequence(
          childrenProp.children,
          childrenProp.span,
          projectionDiagnostics,
          revalidatedSpans,
          renderedChildBindings,
        );
    },
    walkContext,
  );

  return {
    ...module,
    diagnostics: [
      ...module.diagnostics.filter(
        (item) =>
          item.code !== "HES-HTML-CONTEXT" ||
          !item.span ||
          !revalidatedSpans.has(sourceSpanKey(item.span)),
      ),
      ...projectionDiagnostics,
    ],
  };
}

function directEvalMayWrite(args: readonly CanonicalArgument[]): boolean {
  const input = args[0];

  if (!input) return false;
  if (input.kind !== "literal") return true;
  if (typeof input.value !== "string") return false;

  const { program, errors } = parseSync("page-eval.js", input.value, { sourceType: "script" });

  return (
    errors.length !== 0 ||
    program.body.some(
      (statement) =>
        statement.type !== "EmptyStatement" &&
        (statement.type !== "ExpressionStatement" || statement.expression.type !== "Literal"),
    )
  );
}

/** Select the first parameter of the resolved conventional default component. @internal */
export function conventionalDefaultComponent(
  module: CanonicalModule,
):
  | Extract<
      CanonicalStatement | CanonicalExpression,
      { kind: "function" | "function-expression" | "arrow" }
    >
  | undefined {
  if (module.diagnostics.some((diagnostic) => diagnostic.severity === "error")) return undefined;
  const defaults: (CanonicalStatement | string)[] = [];

  for (const statement of module.body) {
    if (statement.kind === "export" && statement.exportKind === "default")
      defaults.push(statement.declaration);

    if (statement.kind === "export-list" && statement.source === null)
      for (const specifier of statement.specifiers)
        if (specifier.exported === "default" && specifier.referenceId)
          defaults.push(specifier.referenceId);
  }

  if (defaults.length !== 1) return undefined;
  const ids = new Set<string>();
  const originals = new Set<CanonicalVariableDeclaration>();
  let hasMutableDefaultBinding = false;
  const statements = module.body.map((s) => (s.kind === "export" ? s.declaration : s));
  const resolve = (id: string): CanonicalStatement | CanonicalExpression | undefined => {
    if (ids.has(id)) return undefined;
    ids.add(id);
    const found: (CanonicalStatement | CanonicalExpression)[] = [];

    for (const statement of statements) {
      if (statement.kind === "function" && statement.bindingId === id) found.push(statement);
      if (statement.kind !== "variable") continue;

      for (const declaration of statement.declarations) {
        if (
          declaration.pattern.kind !== "identifier" ||
          declaration.pattern.bindingId !== id ||
          !declaration.initializer ||
          isCanonicalChild(declaration.initializer)
        )
          continue;

        originals.add(declaration);
        if (statement.declarationKind !== "const") hasMutableDefaultBinding = true;
        found.push(finalSequenceValue(declaration.initializer));
      }
    }

    if (found.length !== 1) return undefined;
    const value = found[0]!;

    return value.kind === "identifier" && value.referenceId ? resolve(value.referenceId) : value;
  };
  let selected: CanonicalStatement | CanonicalExpression | string = defaults[0]!;

  if (typeof selected === "string") selected = resolve(selected) ?? "";
  if (typeof selected === "string") return undefined;
  if (selected.kind === "expression") selected = finalSequenceValue(selected.expression);

  if (selected.kind === "identifier")
    selected = selected.referenceId ? (resolve(selected.referenceId) ?? "") : "";

  if (typeof selected === "string") return undefined;

  if (
    selected.kind !== "function" &&
    selected.kind !== "function-expression" &&
    selected.kind !== "arrow"
  )
    return undefined;

  if (!selected.component || !selected.parameters[0]) return undefined;

  if (selected.kind === "function" && selected.bindingId) {
    ids.add(selected.bindingId);
    hasMutableDefaultBinding = true;
  }

  const targetWrites = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    const target = value as Record<string, unknown>;

    if (target.kind === "identifier")
      return typeof target.referenceId === "string" && ids.has(target.referenceId);

    if (target.kind === "member") return false;
    if (target.kind === "spread" || target.kind === "rest") return targetWrites(target.argument);
    if (target.kind === "assignment" || target.kind === "default") return targetWrites(target.left);

    if (target.kind === "array")
      return Array.isArray(target.elements) && target.elements.some(targetWrites);

    if (target.kind === "object")
      return (
        Array.isArray(target.properties) &&
        target.properties.some((property: Record<string, unknown>) =>
          targetWrites(property.kind === "spread" ? property.argument : property.value),
        )
      );

    return false;
  };
  const patternWrites = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    if (Array.isArray(value)) return value.some(patternWrites);
    const item = value as Record<string, unknown>;

    if (item.kind === "identifier")
      return typeof item.bindingId === "string" && ids.has(item.bindingId);

    return Object.entries(item).some(([key, child]) => key !== "span" && patternWrites(child));
  };
  const hasWrite = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    if (Array.isArray(value)) return value.some(hasWrite);
    const item = value as Record<string, unknown>;
    const callee = item.callee as Record<string, unknown> | undefined;

    if (
      hasMutableDefaultBinding &&
      item.kind === "call" &&
      item.optional !== true &&
      callee?.kind === "identifier" &&
      callee.referenceId === "unresolved/eval" &&
      directEvalMayWrite(item.arguments as readonly CanonicalArgument[])
    )
      return true;

    if (item.kind === "assignment" && targetWrites(item.left ?? item.target)) return true;

    if (
      item.kind === "unary" &&
      (item.operator === "++" || item.operator === "--") &&
      targetWrites(item.argument)
    )
      return true;

    if (
      (item.kind === "for-in" || item.kind === "for-of") &&
      item.left &&
      typeof item.left === "object"
    ) {
      const left = item.left as Record<string, unknown>;

      if (left.kind === "assignment" && targetWrites(left.target)) return true;
      if (left.kind === "declaration" && patternWrites(left.pattern)) return true;

      if (
        left.kind === "declaration" &&
        Array.isArray(left.hoistedBindingIds) &&
        left.hoistedBindingIds.some((id) => typeof id === "string" && ids.has(id))
      )
        return true;
    }

    if (item.kind === "variable" && Array.isArray(item.declarations))
      for (const declaration of item.declarations as CanonicalVariableDeclaration[]) {
        if (!declaration.initializer || originals.has(declaration)) continue;
        if (patternWrites(declaration.pattern)) return true;
        if (declaration.hoistedBindingIds?.some((id) => ids.has(id))) return true;
      }

    return Object.entries(item).some(([key, child]) => key !== "span" && hasWrite(child));
  };

  return hasWrite(module.body) ? undefined : selected;
}

function markConventionalDefaultComponent(
  body: readonly CanonicalStatement[],
): readonly CanonicalStatement[] {
  const names = new Set<string>();

  for (const statement of body) {
    if (statement.kind === "export" && statement.exportKind === "default") {
      const declaration = statement.declaration;

      if (declaration.kind === "expression") {
        const value = finalSequenceValue(declaration.expression);

        if (value.kind === "identifier") names.add(value.name);
      }
    }

    if (statement.kind === "export-list" && statement.source === null)
      for (const specifier of statement.specifiers)
        if (specifier.exported === "default") names.add(specifier.local);
  }

  const declarations = body.map((statement) =>
    statement.kind === "export" ? statement.declaration : statement,
  );

  for (const name of names) {
    for (const statement of declarations) {
      if (statement.kind !== "variable") continue;

      for (const declaration of statement.declarations) {
        const initializer = declaration.initializer;
        const value =
          initializer && !isCanonicalChild(initializer)
            ? finalSequenceValue(initializer)
            : undefined;

        if (
          declaration.pattern.kind === "identifier" &&
          declaration.pattern.name === name &&
          value?.kind === "identifier"
        ) {
          names.add(value.name);
        }
      }
    }
  }

  const mark = (statement: CanonicalStatement, isDefault = false): CanonicalStatement => {
    if (statement.kind === "export")
      return {
        ...statement,
        declaration: mark(statement.declaration, statement.exportKind === "default"),
      };

    if (statement.kind === "function" && (isDefault || names.has(statement.name)))
      return { ...statement, component: true };

    if (statement.kind === "expression" && isDefault) {
      const expression = statement.expression;
      const marked = markFinalSequenceValue(expression, (value) =>
        value.kind === "arrow" || value.kind === "function-expression"
          ? { ...value, component: true }
          : value,
      );

      if (marked !== expression) return { ...statement, expression: marked };
    }

    if (statement.kind !== "variable") return statement;

    const declarations = statement.declarations.map((item) => {
      if (
        item.pattern.kind !== "identifier" ||
        !names.has(item.pattern.name) ||
        !item.initializer ||
        isCanonicalChild(item.initializer)
      )
        return item;

      const marked = markFinalSequenceValue(item.initializer, (value) =>
        value.kind === "arrow" || value.kind === "function-expression"
          ? { ...value, component: true }
          : value,
      );

      if (marked === item.initializer) return item;

      return {
        ...item,
        initializer: marked,
      };
    });

    return declarations.some((item, index) => item !== statement.declarations[index])
      ? { ...statement, declarations }
      : statement;
  };

  return body.map((statement) => mark(statement));
}

function finalSequenceValue(expression: CanonicalExpression): CanonicalExpression {
  while (expression.kind === "sequence") {
    const value = expression.expressions.at(-1);

    if (!value) return expression;

    expression = value;
  }

  return expression;
}

function markFinalSequenceValue(
  expression: CanonicalExpression,
  mark: (value: CanonicalExpression) => CanonicalExpression,
): CanonicalExpression {
  if (expression.kind !== "sequence") return mark(expression);

  const finalIndex = expression.expressions.length - 1;

  if (finalIndex < 0) return expression;

  const expressions = expression.expressions.map((value, index) =>
    index === finalIndex ? markFinalSequenceValue(value, mark) : value,
  );

  return expressions.some((value, index) => value !== expression.expressions[index])
    ? { ...expression, expressions }
    : expression;
}

function assignOccurrences(module: CanonicalModule): CanonicalModule {
  return {
    ...module,
    body: module.body.map((item, index) => assignStatement(item, `s${index}`)),
  };
}

function assignStatement(statement: CanonicalStatement, path: string): CanonicalStatement {
  switch (statement.kind) {
    case "import":
      return statement;
    case "variable":
      return {
        ...statement,
        declarations: statement.declarations.map((declaration, index) => ({
          ...declaration,
          pattern: assignPattern(declaration.pattern, `${path}.d${index}.p`),
          initializer:
            declaration.initializer === null
              ? null
              : isCanonicalChild(declaration.initializer)
                ? assignChild(declaration.initializer, `${path}.d${index}`)
                : assignExpression(declaration.initializer, `${path}.d${index}`),
        })),
      };
    case "function":
      return {
        ...statement,
        parameters: statement.parameters.map((item, index) =>
          assignPattern(item, `${path}.p${index}`),
        ),
        body: assignBlock(statement.body, `${path}.b`),
      };
    case "class":
      return {
        ...statement,
        superClass: statement.superClass
          ? assignExpression(statement.superClass, `${path}.s`)
          : null,
        elements: statement.elements.map((item, index) =>
          assignClassElement(item, `${path}.e${index}`),
        ),
      };
    case "return":
      return {
        ...statement,
        argument:
          statement.argument === null
            ? null
            : isCanonicalChild(statement.argument)
              ? assignChild(statement.argument, `${path}.r`)
              : assignExpression(statement.argument, `${path}.r`),
      };
    case "expression":
      return { ...statement, expression: assignExpression(statement.expression, `${path}.e`) };
    case "if":
      return {
        ...statement,
        test: assignExpression(statement.test, `${path}.t`),
        consequent: assignStatement(statement.consequent, `${path}.c`),
        alternate: statement.alternate ? assignStatement(statement.alternate, `${path}.a`) : null,
      };
    case "switch":
      return {
        ...statement,
        discriminant: assignExpression(statement.discriminant, `${path}.d`),
        cases: statement.cases.map((item, index) => ({
          ...item,
          test: item.test ? assignExpression(item.test, `${path}.c${index}.t`) : null,
          consequent: item.consequent.map((entry, entryIndex) =>
            assignStatement(entry, `${path}.c${index}.s${entryIndex}`),
          ),
        })),
      };
    case "for":
      return {
        ...statement,
        init:
          statement.init === null
            ? null
            : statement.init.kind === "variable"
              ? (assignStatement(statement.init, `${path}.i`) as Extract<
                  CanonicalStatement,
                  { kind: "variable" }
                >)
              : assignExpression(statement.init, `${path}.i`),
        test: statement.test ? assignExpression(statement.test, `${path}.t`) : null,
        update: statement.update ? assignExpression(statement.update, `${path}.u`) : null,
        body: assignStatement(statement.body, `${path}.b`),
      };
    case "for-of":
    case "for-in":
      return {
        ...statement,
        left: assignForLeft(statement.left, `${path}.l`),
        right: assignExpression(statement.right, `${path}.r`),
        body: assignStatement(statement.body, `${path}.b`),
      };
    case "while":
      return {
        ...statement,
        test: assignExpression(statement.test, `${path}.t`),
        body: assignStatement(statement.body, `${path}.b`),
      };
    case "do-while":
      return {
        ...statement,
        body: assignStatement(statement.body, `${path}.b`),
        test: assignExpression(statement.test, `${path}.t`),
      };
    case "labeled":
      return { ...statement, body: assignStatement(statement.body, `${path}.b`) };
    case "break":
    case "continue":
      return statement;
    case "throw":
      return { ...statement, argument: assignExpression(statement.argument, `${path}.e`) };
    case "try":
      return {
        ...statement,
        body: assignBlock(statement.body, `${path}.t`),
        handler: statement.handler
          ? {
              ...statement.handler,
              param: statement.handler.param
                ? assignPattern(statement.handler.param, `${path}.c.p`)
                : null,
              body: assignBlock(statement.handler.body, `${path}.c.b`),
            }
          : null,
        finalizer: statement.finalizer ? assignBlock(statement.finalizer, `${path}.f`) : null,
      };
    case "block":
      return {
        ...statement,
        body: statement.body.map((item, index) => assignStatement(item, `${path}.b${index}`)),
      };
    case "export":
      return { ...statement, declaration: assignStatement(statement.declaration, `${path}.x`) };
    case "export-list":
    case "export-all":
      return statement;
  }
}

function assignForLeft(left: CanonicalForLeft, path: string): CanonicalForLeft {
  return left.kind === "declaration"
    ? { ...left, pattern: assignPattern(left.pattern, `${path}.p`) }
    : { ...left, target: assignExpression(left.target, `${path}.t`) };
}

function assignBlock(block: CanonicalStatementBlock, path: string): CanonicalStatementBlock {
  return {
    ...block,
    body: block.body.map((item, index) => assignStatement(item, `${path}${index}`)),
  };
}

function assignPattern(pattern: CanonicalPattern, path: string): CanonicalPattern {
  if (pattern.kind === "identifier") return pattern;

  if (pattern.kind === "rest")
    return { ...pattern, argument: assignPattern(pattern.argument, `${path}.r`) };

  if (pattern.kind === "default") {
    return {
      ...pattern,
      left: assignPattern(pattern.left, `${path}.l`),
      right: assignExpression(pattern.right, `${path}.r`),
    };
  }

  if (pattern.kind === "array") {
    return {
      ...pattern,
      elements: pattern.elements.map((item, index) =>
        item ? assignPattern(item, `${path}.a${index}`) : null,
      ),
    };
  }

  return {
    ...pattern,
    rest: pattern.rest ? assignPattern(pattern.rest, `${path}.r`) : undefined,
    properties: pattern.properties.map((item, index) => ({
      ...item,
      value: assignPattern(item.value, `${path}.p${index}`),
    })),
  };
}

function assignExpression(expression: CanonicalExpression, path: string): CanonicalExpression {
  switch (expression.kind) {
    case "identifier":
    case "literal":
    case "regexp":
    case "bigint":
    case "undefined":
    case "this":
    case "super":
    case "new-target":
    case "import-meta":
    case "private":
      return expression;
    case "template":
      return {
        ...expression,
        expressions: expression.expressions.map((item, index) =>
          assignExpression(item, `${path}.e${index}`),
        ),
      };
    case "sequence":
      return {
        ...expression,
        expressions: expression.expressions.map((item, index) =>
          assignExpression(item, `${path}.e${index}`),
        ),
      };
    case "await":
      return { ...expression, expression: assignExpression(expression.expression, `${path}.a`) };
    case "yield":
      return {
        ...expression,
        expression: expression.expression
          ? assignExpression(expression.expression, `${path}.y`)
          : null,
      };
    case "member":
      return {
        ...expression,
        object: assignExpression(expression.object, `${path}.o`),
        property: assignExpression(expression.property, `${path}.p`),
      };
    case "call":
      return {
        ...expression,
        callee: assignExpression(expression.callee, `${path}.c`),
        arguments: expression.arguments.map((item, index) =>
          assignArgument(item, `${path}.a${index}`),
        ),
      };
    case "import-expression":
      return {
        ...expression,
        source: assignExpression(expression.source, `${path}.s`),
        options: expression.options ? assignExpression(expression.options, `${path}.o`) : null,
      };
    case "new":
      return {
        ...expression,
        callee: assignExpression(expression.callee, `${path}.c`),
        arguments: expression.arguments.map((item, index) =>
          assignArgument(item, `${path}.a${index}`),
        ),
      };
    case "assignment":
      return {
        ...expression,
        left: assignExpression(expression.left, `${path}.l`),
        right: assignExpression(expression.right, `${path}.r`),
      };
    case "binary":
      return {
        ...expression,
        left: assignExpression(expression.left, `${path}.l`),
        right: assignExpression(expression.right, `${path}.r`),
      };
    case "unary":
      return { ...expression, argument: assignExpression(expression.argument, `${path}.a`) };
    case "conditional":
      return {
        ...expression,
        test: assignExpression(expression.test, `${path}.t`),
        consequent: assignExpression(expression.consequent, `${path}.c`),
        alternate: assignExpression(expression.alternate, `${path}.a`),
      };
    case "arrow":
      return {
        ...expression,
        parameters: expression.parameters.map((item, index) =>
          assignPattern(item, `${path}.p${index}`),
        ),
        body: isCanonicalChild(expression.body)
          ? assignChild(expression.body, `${path}.b`)
          : expression.body.kind === "block"
            ? assignBlock(expression.body, `${path}.b`)
            : assignExpression(expression.body, `${path}.b`),
      };
    case "function-expression":
      return {
        ...expression,
        parameters: expression.parameters.map((item, index) =>
          assignPattern(item, `${path}.p${index}`),
        ),
        body: assignBlock(expression.body, `${path}.f`),
      };
    case "class":
      return {
        ...expression,
        superClass: expression.superClass
          ? assignExpression(expression.superClass, `${path}.s`)
          : null,
        elements: expression.elements.map((item, index) =>
          assignClassElement(item, `${path}.e${index}`),
        ),
      };
    case "object":
      return {
        ...expression,
        properties: expression.properties.map((item, index) =>
          assignProperty(item, `${path}.p${index}`),
        ),
      };
    case "array":
      return {
        ...expression,
        elements: expression.elements.map((item, index) =>
          item === null ? null : assignArgument(item, `${path}.a${index}`),
        ),
      };
  }
}

function assignArgument(argument: CanonicalArgument, path: string): CanonicalArgument {
  return argument.kind === "spread"
    ? { ...argument, argument: assignExpression(argument.argument, `${path}.s`) }
    : assignExpression(argument, path);
}

function assignClassElement(element: CanonicalClassElement, path: string): CanonicalClassElement {
  if (element.kind === "static-block")
    return { ...element, body: assignBlock(element.body, `${path}.b`) };

  const key =
    typeof element.key === "string" || typeof element.key === "number"
      ? element.key
      : assignExpression(element.key, `${path}.k`);

  if (element.kind === "field")
    return {
      ...element,
      key,
      initializer: element.initializer ? assignExpression(element.initializer, `${path}.v`) : null,
    };

  return {
    ...element,
    key,
    parameters: element.parameters.map((item, index) => assignPattern(item, `${path}.p${index}`)),
    body: assignBlock(element.body, `${path}.b`),
  };
}

function assignProperty(property: CanonicalProperty, path: string): CanonicalProperty {
  if (property.kind === "spread")
    return { ...property, argument: assignExpression(property.argument, `${path}.s`) };

  return {
    ...property,
    key:
      property.computed && typeof property.key !== "string"
        ? assignExpression(property.key, `${path}.k`)
        : property.key,
    value: assignExpression(property.value, `${path}.v`),
  };
}

function assignAttribute(attribute: CanonicalAttribute, path: string): CanonicalAttribute {
  return attribute.kind === "static"
    ? attribute
    : { ...attribute, expression: assignExpression(attribute.expression, `${path}.e`) };
}

function assignProp(prop: CanonicalComponentProp, path: string): CanonicalComponentProp {
  if (prop.kind === "value")
    return { ...prop, expression: assignExpression(prop.expression, `${path}.v`) };

  if (prop.kind === "fallback" || prop.kind === "rendered")
    return {
      ...prop,
      child: assignChild(prop.child, `${path}.${prop.kind === "fallback" ? "f" : "r"}`),
    };

  return {
    ...prop,
    children: prop.children.map((item, index) => assignChild(item, `${path}.c${index}`)),
  };
}

function assignChild(child: CanonicalChild, path: string): CanonicalChild {
  switch (child.kind) {
    case "element":
      return {
        ...child,
        occurrence: path,
        attributes: child.attributes.map((item, index) =>
          assignAttribute(item, `${path}.a${index}`),
        ),
        children: child.children.map((item, index) => assignChild(item, `${path}.c${index}`)),
      };
    case "fragment":
      return {
        ...child,
        occurrence: path,
        children: child.children.map((item, index) => assignChild(item, `${path}.c${index}`)),
      };
    case "text":
    case "dynamic-child":
      return child.kind === "text"
        ? { ...child, occurrence: path }
        : {
            ...child,
            occurrence: path,
            expression: assignExpression(child.expression, `${path}.e`),
          };
    case "component":
    case "await-child":
      return {
        ...child,
        occurrence: path,
        reference: assignExpression(child.reference, `${path}.r`),
        props: child.props.map((item, index) => assignProp(item, `${path}.p${index}`)),
      };
    case "raw-html":
      return {
        ...child,
        occurrence: path,
        host: child.host
          ? (assignChild(child.host, `${path}.h`) as Extract<CanonicalChild, { kind: "element" }>)
          : null,
        html: assignExpression(child.html, `${path}.e`),
      };
    case "conditional":
      return {
        ...child,
        occurrence: path,
        test: assignExpression(child.test, `${path}.t`),
        consequent: child.consequent ? assignChild(child.consequent, `${path}.c`) : null,
        alternate: child.alternate ? assignChild(child.alternate, `${path}.a`) : null,
      };
    case "list":
      return {
        ...child,
        occurrence: path,
        collection: assignExpression(child.collection, `${path}.v`),
        parameter: assignPattern(child.parameter, `${path}.p`),
        body: assignChild(child.body, `${path}.b`),
        key: assignExpression(child.key, `${path}.k`),
      };
  }
}

function isAsyncBoundaryCandidate(name: string, markers: MarkerImports): boolean {
  // This spelling prefilter retains parse data; the final classifier uses resolved import IDs.
  if (markers.asyncBoundaryNames.has(name)) return true;

  for (const namespace of markers.asyncBoundaryNamespaces) {
    if (name === `${namespace}.AsyncBoundary`) return true;
  }

  return false;
}

function markerImports(program: Program): MarkerImports {
  const unsafeFunctions = new Set<string>();
  const clientNamespaces = new Set<string>();
  const asyncBoundaryNames = new Set<string>();
  const asyncBoundaryNamespaces = new Set<string>();

  for (const raw of list((program as unknown as AstNode).body)) {
    const item = node(raw);

    if (!item || item.type !== "ImportDeclaration") continue;

    const source = node(item.source)?.value;

    if (source !== "hesperia/client" && source !== "hesperia") continue;

    if (item.importKind === "type") continue;

    for (const rawSpecifier of list(item.specifiers)) {
      const specifier = node(rawSpecifier);

      if (specifier?.importKind === "type") continue;

      const local = node(specifier?.local)?.name;
      const imported = node(specifier?.imported)?.name;

      if (typeof local !== "string") continue;

      if (
        (source === "hesperia/client" && specifier?.type === "ImportNamespaceSpecifier") ||
        imported === "client"
      )
        clientNamespaces.add(local);

      if (imported === "unsafeHTML") unsafeFunctions.add(local);

      if (source === "hesperia" && imported === "AsyncBoundary") asyncBoundaryNames.add(local);

      if (source === "hesperia" && specifier?.type === "ImportNamespaceSpecifier")
        asyncBoundaryNamespaces.add(local);
    }
  }

  return {
    unsafeFunctions,
    clientNamespaces,
    asyncBoundaryNames,
    asyncBoundaryNamespaces,
    pendingAsyncBoundaryFallbacks: new WeakMap(),
    pendingAsyncBoundaryDiagnostics: new WeakMap(),
    componentParentNamespaces: new Map(),
    documentShell: false,
  };
}

function finalizeAsyncBoundaryComponents(
  module: CanonicalModule,
  markers: MarkerImports,
): CanonicalModule {
  const bindings = collectAsyncBoundaryBindings(module);
  const diagnostics: CompilerDiagnostic[] = [];
  const removedDiagnostics = new Set<CompilerDiagnostic>();

  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);

    if (typeof value !== "object" || value === null) return value;

    const record = value as Record<string, unknown>;

    if (
      record.kind === "component" &&
      Array.isArray(record.props) &&
      typeof record.reference === "object" &&
      record.reference !== null &&
      typeof record.span === "object" &&
      record.span !== null
    ) {
      const intrinsic = isAsyncBoundaryReference(record.reference, bindings);
      const props: CanonicalComponentProp[] = [];

      for (const rawProp of record.props) {
        if (typeof rawProp !== "object" || rawProp === null) continue;

        const prop = rawProp as Record<string, unknown>;
        const propSpan = prop.span;
        const pending =
          typeof propSpan === "object" && propSpan !== null
            ? markers.pendingAsyncBoundaryFallbacks.get(propSpan as SourceSpan)
            : undefined;

        if (!pending) {
          props.push(visit(rawProp) as CanonicalComponentProp);

          continue;
        }

        if (intrinsic) {
          if (prop.kind === "fallback") {
            diagnostics.push(...pending.candidateDiagnostics);

            props.push(visit(rawProp) as CanonicalComponentProp);
          } else if (!pending.hasCandidateChild) {
            diagnostics.push(...pending.candidateDiagnostics);
          }

          continue;
        }

        if (prop.kind === "rendered") {
          diagnostics.push(
            renderedPropDiagnostic(
              rawProp as Extract<CanonicalComponentProp, { kind: "rendered" }>,
            ),
          );
          props.push(visit(rawProp) as CanonicalComponentProp);
        } else if (prop.kind === "value" && !pending.hasCandidateChild) {
          diagnostics.push(...pending.ordinaryDiagnostics);

          if (pending.hasOrdinaryExpression) props.push(visit(rawProp) as CanonicalComponentProp);
        }
      }

      const componentSpan = record.span as SourceSpan;
      const pendingDiagnostic = markers.pendingAsyncBoundaryDiagnostics.get(componentSpan);

      if (intrinsic && !props.some((prop) => prop.kind === "fallback") && !pendingDiagnostic) {
        diagnostics.push({
          code: "HES-ASYNC-BOUNDARY",
          severity: "error",
          message: "AsyncBoundary requires a JSX fallback prop.",
          span: componentSpan,
        });
      }

      if (!intrinsic && pendingDiagnostic) removedDiagnostics.add(pendingDiagnostic);

      return {
        ...record,
        reference: visit(record.reference),
        props,
      };
    }

    const mapped: Record<string, unknown> = {};

    for (const [key, nested] of Object.entries(record)) mapped[key] = visit(nested);

    return mapped;
  };

  return {
    ...module,
    body: visit(module.body) as readonly CanonicalStatement[],
    diagnostics: [
      ...module.diagnostics.filter((item) => !removedDiagnostics.has(item)),
      ...diagnostics,
    ],
  };
}

function diagnostic(
  diagnostics: CompilerDiagnostic[],
  code: string,
  message: string,
  input: AstNode | null,
): void {
  diagnostics.push({ code, severity: "error", message, ...(input ? { span: span(input) } : {}) });
}

function statement(
  input: AstNode | null,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
): CanonicalStatement | null {
  if (!input) return null;

  switch (input.type) {
    case "EmptyStatement":
      return { kind: "block", body: [], span: span(input) };

    case "ImportDeclaration": {
      const source = node(input.source);
      const sourceText = source && stringValue(source.value);

      if (sourceText === null) {
        diagnostic(diagnostics, "HES-IMPORT", "Import source must be a string literal.", input);

        return null;
      }

      if (input.phase !== null && input.phase !== undefined) {
        diagnostic(
          diagnostics,
          "HES-IMPORT",
          "Deferred import phases are not supported by this compiler profile.",
          input,
        );

        return null;
      }

      if (list(input.attributes).length) {
        diagnostic(
          diagnostics,
          "HES-IMPORT",
          "Import attributes are not supported by this compiler profile.",
          input,
        );

        return null;
      }

      if (input.importKind === "type") return null;

      const specifiers: CanonicalImportSpecifier[] = [];

      for (const raw of list(input.specifiers)) {
        const item = node(raw);

        if (!item) {
          diagnostic(diagnostics, "HES-IMPORT", "Malformed import specifier.", input);

          continue;
        }

        if (item.importKind === "type") continue;

        const local = node(item.local);

        if (!local || typeof local.name !== "string") {
          diagnostic(
            diagnostics,
            "HES-IMPORT",
            "Import specifier is missing a local binding.",
            item,
          );

          continue;
        }

        if (item.type === "ImportSpecifier") {
          const imported = node(item.imported);

          if (imported && typeof imported.name === "string")
            specifiers.push({ kind: "named", imported: imported.name, local: local.name });
          else
            diagnostic(
              diagnostics,
              "HES-IMPORT",
              "Import specifier is missing its imported name.",
              item,
            );
        } else if (item.type === "ImportDefaultSpecifier") {
          specifiers.push({ kind: "default", local: local.name });
        } else if (item.type === "ImportNamespaceSpecifier") {
          specifiers.push({ kind: "namespace", local: local.name });
        } else {
          diagnostic(diagnostics, "HES-IMPORT", `Unsupported import specifier ${item.type}.`, item);
        }
      }

      return { kind: "import", specifiers, source: sourceText, span: span(input) };
    }
    case "VariableDeclaration": {
      if (input.kind !== "const" && input.kind !== "let" && input.kind !== "var") {
        diagnostic(
          diagnostics,
          "HES-VARIABLE",
          `Unsupported variable declaration kind ${String(input.kind)}.`,
          input,
        );

        return null;
      }

      const kind = input.kind;
      const declarations: CanonicalVariableDeclaration[] = [];

      for (const raw of list(input.declarations)) {
        const item = node(raw);

        if (!item) {
          diagnostic(diagnostics, "HES-VARIABLE", "Malformed variable declaration.", input);

          continue;
        }

        const pattern = patternOf(node(item.id), diagnostics, markers, markers.capabilityKeys);

        if (!pattern) {
          diagnostic(
            diagnostics,
            "HES-VARIABLE",
            "Variable declaration has no supported binding pattern.",
            item,
          );

          continue;
        }

        const init = node(item.init);

        declarations.push({
          pattern,
          initializer: init ? expressionOrChild(init, diagnostics, markers) : null,
          span: span(item),
        });
      }

      return { kind: "variable", declarationKind: kind, declarations, span: span(input) };
    }
    case "FunctionDeclaration": {
      const id = node(input.id);

      if (!id || typeof id.name !== "string") {
        diagnostic(
          diagnostics,
          "HES-FUNCTION",
          "Anonymous function declarations are not supported in a module body.",
          input,
        );

        return null;
      }

      const parameters: CanonicalPattern[] = [];

      for (const raw of list(input.params)) {
        const parameter = patternOf(node(raw), diagnostics, markers);

        if (parameter) parameters.push(parameter);
        else
          diagnostic(
            diagnostics,
            "HES-PARAMETER",
            "Function parameter has no supported binding pattern.",
            input,
          );
      }

      const block = blockOf(node(input.body), diagnostics, markers);

      if (!block) return null;

      return {
        kind: "function",
        name: id.name,
        parameters,
        body: block,
        async: input.async === true,
        generator: input.generator === true,
        span: span(input),
      };
    }
    case "ClassDeclaration": {
      const id = node(input.id);

      if (!id || typeof id.name !== "string") {
        diagnostic(diagnostics, "HES-CLASS", "Class declaration is missing its name.", input);

        return null;
      }

      const superClass = input.superClass
        ? expressionOf(node(input.superClass), diagnostics, markers)
        : null;

      if (input.superClass && !superClass) return null;

      const elements = classElements(node(input.body), diagnostics, markers);

      if (!elements) return null;

      return { kind: "class", name: id.name, superClass, elements, span: span(input) };
    }
    case "ReturnStatement": {
      const argument = node(input.argument);

      return {
        kind: "return",
        argument: argument ? expressionOrChild(argument, diagnostics, markers) : null,
        span: span(input),
      };
    }
    case "ExpressionStatement": {
      const value = node(input.expression);
      const assignment =
        markers.capabilityKeys && value
          ? destructuringStatement(value, diagnostics, markers)
          : null;
      const expr = assignment ?? expressionOf(value, diagnostics, markers);

      return expr ? { kind: "expression", expression: expr, span: span(input) } : null;
    }
    case "IfStatement": {
      const test = expressionOf(node(input.test), diagnostics, markers);
      const consequent = statement(node(input.consequent), diagnostics, markers);
      const alternateInput = node(input.alternate);
      const alternate = alternateInput ? statement(alternateInput, diagnostics, markers) : null;

      if (!test || !consequent || (alternateInput && !alternate)) return null;

      return { kind: "if", test, consequent, alternate, span: span(input) };
    }
    case "SwitchStatement": {
      const discriminant = expressionOf(node(input.discriminant), diagnostics, markers);
      const cases: CanonicalSwitchCase[] = [];
      let valid = discriminant !== null;

      for (const rawCase of list(input.cases)) {
        const item = node(rawCase);

        if (!item) {
          diagnostic(diagnostics, "HES-SWITCH", "Malformed switch case.", input);

          valid = false;
          continue;
        }

        const test =
          item.test === null || item.test === undefined
            ? null
            : expressionOf(node(item.test), diagnostics, markers);

        if (item.test !== null && item.test !== undefined && !test) valid = false;

        const consequent: CanonicalStatement[] = [];

        for (const rawStatement of list(item.consequent)) {
          const parsed = node(rawStatement);
          const entry = parsed ? statement(parsed, diagnostics, markers) : null;

          if (entry) consequent.push(entry);
          else valid = false;
        }

        cases.push({ test, consequent, span: span(item) });
      }

      if (!valid) return null;

      return { kind: "switch", discriminant: discriminant!, cases, span: span(input) };
    }
    case "ForStatement": {
      const initInput = node(input.init);
      const parsedInit =
        initInput?.type === "VariableDeclaration"
          ? statement(initInput, diagnostics, markers)
          : null;
      const init =
        initInput === null
          ? null
          : initInput?.type === "VariableDeclaration"
            ? parsedInit?.kind === "variable"
              ? parsedInit
              : null
            : initInput
              ? expressionOf(initInput, diagnostics, markers)
              : null;
      const testInput = node(input.test);
      const updateInput = node(input.update);
      const test = testInput ? expressionOf(testInput, diagnostics, markers) : null;
      const update = updateInput ? expressionOf(updateInput, diagnostics, markers) : null;
      const body = statement(node(input.body), diagnostics, markers);

      if (initInput && !init)
        diagnostic(diagnostics, "HES-FOR", "For initializer is unsupported.", initInput);

      if (testInput && !test)
        diagnostic(diagnostics, "HES-FOR", "For test is unsupported.", testInput);

      if (updateInput && !update)
        diagnostic(diagnostics, "HES-FOR", "For update is unsupported.", updateInput);

      if (!body) return null;

      return { kind: "for", init, test, update, body, span: span(input) };
    }
    case "ForOfStatement":
    case "ForInStatement": {
      const left = forLeft(node(input.left), diagnostics, markers);
      const right = expressionOf(node(input.right), diagnostics, markers);
      const body = statement(node(input.body), diagnostics, markers);

      if (!left || !right || !body) return null;

      if (input.type === "ForInStatement")
        return { kind: "for-in", left, right, body, span: span(input) };

      return { kind: "for-of", await: input.await === true, left, right, body, span: span(input) };
    }
    case "WhileStatement": {
      const test = expressionOf(node(input.test), diagnostics, markers);
      const body = statement(node(input.body), diagnostics, markers);

      if (!test || !body) return null;

      return { kind: "while", test, body, span: span(input) };
    }
    case "DoWhileStatement": {
      const body = statement(node(input.body), diagnostics, markers);
      const test = expressionOf(node(input.test), diagnostics, markers);

      if (!body || !test) return null;

      return { kind: "do-while", body, test, span: span(input) };
    }
    case "LabeledStatement": {
      const label = node(input.label);
      const body = statement(node(input.body), diagnostics, markers);

      if (!label || typeof label.name !== "string" || !body) {
        diagnostic(diagnostics, "HES-LABEL", "Labeled statement is malformed.", input);

        return null;
      }

      return { kind: "labeled", label: label.name, body, span: span(input) };
    }
    case "BreakStatement":
    case "ContinueStatement": {
      const label = node(input.label);

      if (
        input.label !== null &&
        input.label !== undefined &&
        (!label || typeof label.name !== "string")
      ) {
        diagnostic(diagnostics, "HES-LOOP-CONTROL", "Loop control label is malformed.", input);

        return null;
      }

      return {
        kind: input.type === "BreakStatement" ? "break" : "continue",
        label: label && typeof label.name === "string" ? label.name : null,
        span: span(input),
      };
    }
    case "ThrowStatement": {
      const argument = expressionOf(node(input.argument), diagnostics, markers);

      if (!argument) {
        diagnostic(diagnostics, "HES-THROW", "Throw statement is missing its value.", input);

        return null;
      }

      return { kind: "throw", argument, span: span(input) };
    }
    case "TryStatement": {
      const body = blockOf(node(input.block), diagnostics, markers);
      const handlerInput = node(input.handler);
      const finalizerInput = node(input.finalizer);
      let handler: CanonicalCatchClause | null = null;

      if (handlerInput) {
        const paramInput = node(handlerInput.param);
        const param = paramInput ? patternOf(paramInput, diagnostics, markers) : null;

        if (paramInput && !param)
          diagnostic(diagnostics, "HES-CATCH", "Catch binding pattern is unsupported.", paramInput);

        const handlerBody = blockOf(node(handlerInput.body), diagnostics, markers);

        if (!handlerBody) return null;

        handler = { param, body: handlerBody, span: span(handlerInput) };
      }

      const finalizer = finalizerInput ? blockOf(finalizerInput, diagnostics, markers) : null;

      if (!body || (finalizerInput && !finalizer)) return null;

      return { kind: "try", body, handler, finalizer, span: span(input) };
    }
    case "BlockStatement": {
      const items = list(input.body)
        .map((item) => {
          const parsed = node(item);

          if (!parsed) {
            diagnostic(diagnostics, "HES-STATEMENT", "Malformed statement in block.", input);

            return null;
          }

          return statement(parsed, diagnostics, markers);
        })
        .filter((item): item is CanonicalStatement => item !== null);

      return { kind: "block", body: items, span: span(input) };
    }
    case "ExportNamedDeclaration": {
      // Empty and type-only export declarations affect module classification but
      // have no runtime meaning in the generated module.
      if (input.exportKind === "type") return null;

      const rawSpecifiers = list(input.specifiers);

      if (rawSpecifiers.length === 0 && !input.declaration && input.source == null) return null;

      const declaration = statement(node(input.declaration), diagnostics, markers);

      if (declaration)
        return { kind: "export", exportKind: "named", declaration, span: span(input) };

      const sourceNode = node(input.source);
      const source = sourceNode ? stringValue(sourceNode.value) : null;

      if (input.source != null && source === null) {
        diagnostic(diagnostics, "HES-EXPORT", "Export source must be a string literal.", input);

        return null;
      }

      if (list(input.attributes).length) {
        diagnostic(
          diagnostics,
          "HES-EXPORT",
          "Export attributes are not supported by this compiler profile.",
          input,
        );

        return null;
      }

      const specifiers: { local: string; exported: string }[] = [];

      for (const raw of rawSpecifiers) {
        const item = node(raw);

        if (!item || item.type !== "ExportSpecifier") {
          diagnostic(diagnostics, "HES-EXPORT", "Malformed export specifier.", input);

          continue;
        }

        if (item.exportKind === "type" || item.importKind === "type") continue;

        const local = exportName(item.local);
        const exported = exportName(item.exported);

        if (local === null || exported === null) {
          diagnostic(diagnostics, "HES-EXPORT", "Export specifier is missing a name.", item);

          continue;
        }

        specifiers.push({ local, exported });
      }

      return specifiers.length || source !== null
        ? { kind: "export-list", source, specifiers, span: span(input) }
        : null;
    }
    case "ExportAllDeclaration": {
      const sourceNode = node(input.source);
      const source = sourceNode ? stringValue(sourceNode.value) : null;

      if (source === null) {
        diagnostic(diagnostics, "HES-EXPORT", "Export source must be a string literal.", input);

        return null;
      }

      if (list(input.attributes).length) {
        diagnostic(
          diagnostics,
          "HES-EXPORT",
          "Export attributes are not supported by this compiler profile.",
          input,
        );

        return null;
      }

      const exported =
        input.exported === null || input.exported === undefined ? null : exportName(input.exported);

      if (input.exported !== null && input.exported !== undefined && exported === null) {
        diagnostic(diagnostics, "HES-EXPORT", "Namespace export is missing a name.", input);

        return null;
      }

      return { kind: "export-all", source, exported, span: span(input) };
    }
    case "ExportDefaultDeclaration": {
      const declarationInput = node(input.declaration);
      const declaration =
        declarationInput &&
        (declarationInput.type === "FunctionDeclaration" ||
          declarationInput.type === "ClassDeclaration" ||
          declarationInput.type === "VariableDeclaration")
          ? statement(declarationInput, diagnostics, markers)
          : null;

      if (declaration)
        return { kind: "export", exportKind: "default", declaration, span: span(input) };

      const expression = expressionOrChild(node(input.declaration), diagnostics, markers);

      if (expression && !isCanonicalChild(expression))
        return {
          kind: "export",
          exportKind: "default",
          declaration: { kind: "expression", expression, span: span(input) },
          span: span(input),
        };

      if (expression)
        diagnostic(
          diagnostics,
          "HES-EXPORT-JSX",
          "Default-exported JSX must be returned by a component function in this profile.",
          input,
        );

      return null;
    }
    default:
      diagnostic(diagnostics, "HES-STATEMENT", `Unsupported statement kind ${input.type}.`, input);

      return null;
  }
}

function forLeft(
  input: AstNode | null,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
): CanonicalForLeft | null {
  if (!input) return null;

  if (input.type === "VariableDeclaration") {
    if (input.kind !== "const" && input.kind !== "let" && input.kind !== "var") {
      diagnostic(diagnostics, "HES-FOR", "Loop declaration kind is unsupported.", input);

      return null;
    }

    const declarations = list(input.declarations)
      .map(node)
      .filter((item): item is AstNode => item !== null);

    if (declarations.length !== 1) {
      diagnostic(
        diagnostics,
        "HES-FOR",
        "A loop declaration must contain exactly one binding.",
        input,
      );

      return null;
    }

    const declaration = declarations[0]!;

    if (declaration.init !== null && declaration.init !== undefined) {
      diagnostic(
        diagnostics,
        "HES-FOR",
        "A for-in/of binding cannot have an initializer.",
        declaration,
      );

      return null;
    }

    const pattern = patternOf(node(declaration.id), diagnostics, markers);

    if (!pattern) return null;

    return { kind: "declaration", declarationKind: input.kind, pattern, span: span(input) };
  }

  const target = expressionOf(input, diagnostics, markers);

  if (!target || (target.kind !== "identifier" && target.kind !== "member")) {
    diagnostic(
      diagnostics,
      "HES-FOR",
      "Loop assignment targets must be identifiers or members.",
      input,
    );

    return null;
  }

  return { kind: "assignment", target, span: span(input) };
}

function blockOf(
  input: AstNode | null,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
): CanonicalStatementBlock | null {
  if (!input || input.type !== "BlockStatement") {
    diagnostic(diagnostics, "HES-BLOCK", "Expected a block statement.", input);

    return null;
  }

  return {
    kind: "block",
    body: list(input.body)
      .map((item) => {
        const parsed = node(item);

        if (!parsed) {
          diagnostic(diagnostics, "HES-STATEMENT", "Malformed statement in block.", input);

          return null;
        }

        return statement(parsed, diagnostics, markers);
      })
      .filter((item): item is CanonicalStatement => item !== null),
    span: span(input),
  };
}

function classElements(
  input: AstNode | null,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
): CanonicalClassElement[] | null {
  if (!input || input.type !== "ClassBody") {
    diagnostic(diagnostics, "HES-CLASS", "Expected a class body.", input);

    return null;
  }

  const elements: CanonicalClassElement[] = [];

  for (const raw of list(input.body)) {
    const item = node(raw);

    if (!item) {
      diagnostic(diagnostics, "HES-CLASS", "Malformed class element.", input);

      return null;
    }

    if (item.type === "StaticBlock") {
      const body: CanonicalStatementBlock = {
        kind: "block",
        body: list(item.body)
          .map((rawStatement) => {
            const parsed = node(rawStatement);

            if (!parsed) {
              diagnostic(
                diagnostics,
                "HES-STATEMENT",
                "Malformed statement in static block.",
                item,
              );

              return null;
            }

            return statement(parsed, diagnostics, markers);
          })
          .filter((entry): entry is CanonicalStatement => entry !== null),
        span: span(item),
      };

      elements.push({ kind: "static-block", body, span: span(item) });

      continue;
    }

    const decorators = list(item.decorators);

    if (decorators.length || item.declare === true || item.abstract === true) {
      diagnostic(
        diagnostics,
        "HES-CLASS",
        "Decorated, abstract, and ambient class elements are unsupported.",
        item,
      );

      return null;
    }

    if (item.type === "MethodDefinition") {
      const value = node(item.value);
      const key = classKey(node(item.key), item.computed === true, diagnostics, markers);

      if (!value || value.type !== "FunctionExpression" || key === null) {
        diagnostic(diagnostics, "HES-CLASS", "Class method is malformed.", item);

        return null;
      }

      // Capability analysis walks the parameters and every yield operand without printing the method.
      if (value.generator === true && !markers.capabilityKeys) {
        diagnostic(
          diagnostics,
          "HES-CLASS",
          "Generator class methods are unsupported by this profile.",
          item,
        );

        return null;
      }

      const parameters: CanonicalPattern[] = [];
      let valid = true;

      for (const rawParameter of list(value.params)) {
        const parameter = patternOf(node(rawParameter), diagnostics, markers);

        if (parameter) parameters.push(parameter);
        else valid = false;
      }

      const body = blockOf(node(value.body), diagnostics, markers);
      const methodKind = item.kind;

      if (
        !valid ||
        !body ||
        (methodKind !== "constructor" &&
          methodKind !== "method" &&
          methodKind !== "get" &&
          methodKind !== "set")
      )
        return null;

      elements.push({
        kind: "method",
        key,
        computed: item.computed === true,
        static: item.static === true,
        methodKind,
        parameters,
        body,
        async: value.async === true,
        span: span(item),
      });

      continue;
    }

    if (item.type === "PropertyDefinition") {
      const key = classKey(node(item.key), item.computed === true, diagnostics, markers);
      const value = node(item.value);
      const initializer = value ? expressionOf(value, diagnostics, markers) : null;

      if (key === null || (value && !initializer)) return null;

      elements.push({
        kind: "field",
        key,
        computed: item.computed === true,
        static: item.static === true,
        initializer,
        span: span(item),
      });

      continue;
    }

    diagnostic(diagnostics, "HES-CLASS", `Unsupported class element ${item.type}.`, item);

    return null;
  }

  return elements;
}

function classKey(
  input: AstNode | null,
  computed: boolean,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
): string | number | CanonicalExpression | null {
  if (!input) return null;

  if (input.type === "PrivateIdentifier" && typeof input.name === "string")
    return { kind: "private", name: input.name, span: span(input) };

  if (!computed && input.type === "Identifier" && typeof input.name === "string") return input.name;

  if (!computed && input.type === "Literal") {
    if (typeof input.value === "string" || typeof input.value === "number") return input.value;
  }

  return expressionOf(input, diagnostics, markers);
}

// This analysis-only form records writes to existing lexical names. A declaration
// pattern would incorrectly introduce bindings for those names.
function destructuringStatement(
  input: AstNode,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
): CanonicalExpression | null {
  if (input.type === "ParenthesizedExpression") {
    const inner = node(input.expression);

    return inner ? destructuringStatement(inner, diagnostics, markers) : null;
  }

  if (input.type !== "AssignmentExpression" || input.operator !== "=") return null;

  const target = node(input.left);
  const source = node(input.right);
  let type: "ArrayExpression" | "ObjectExpression";

  if (target?.type === "ObjectPattern") {
    const properties = list(target.properties);

    if (
      !properties.length ||
      !properties.every((raw) => {
        const property = node(raw);

        return (
          property?.type === "Property" &&
          property.shorthand === true &&
          property.computed !== true &&
          node(property.key)?.type === "Identifier" &&
          node(property.value)?.type === "Identifier"
        );
      })
    )
      return null;

    type = "ObjectExpression";
  } else if (target?.type === "ArrayPattern" && source?.type === "ArrayExpression") {
    const targets = list(target.elements);
    const values = list(source.elements);

    if (
      !targets.length ||
      targets.length !== values.length ||
      !targets.every((raw) => node(raw)?.type === "Identifier") ||
      !values.every((raw) => raw !== null && node(raw)?.type !== "SpreadElement")
    )
      return null;

    type = "ArrayExpression";
  } else return null;

  const left = expressionOf({ ...target, type }, diagnostics, markers);
  const right = expressionOf(source, diagnostics, markers);

  return left && right
    ? { kind: "assignment", operator: "=", left, right, span: span(input) }
    : null;
}

function patternOf(
  input: AstNode | null,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
  bindingKeys?: CapabilityBindingKeys,
): CanonicalPattern | null {
  if (!input) return null;

  if (input.type === "Identifier" && typeof input.name === "string")
    return { kind: "identifier", name: input.name, span: span(input) };

  if (input.type === "AssignmentPattern") {
    const left = patternOf(node(input.left), diagnostics, markers, bindingKeys);
    const right = expressionOf(node(input.right), diagnostics, markers);

    return left && right ? { kind: "default", left, right, span: span(input) } : null;
  }

  if (input.type === "RestElement") {
    const argument = patternOf(node(input.argument), diagnostics, markers);

    return argument ? { kind: "rest", argument, span: span(input) } : null;
  }

  if (input.type === "ObjectPattern") {
    const properties: {
      key: string;
      value: CanonicalPattern;
      computed: boolean;
      span: SourceSpan;
    }[] = [];
    let rest: CanonicalPattern | undefined;
    let valid = true;

    for (const raw of list(input.properties)) {
      const item = node(raw);

      if (!item) {
        diagnostic(diagnostics, "HES-PATTERN", "Malformed object binding entry.", input);

        valid = false;
        continue;
      }

      if (item.type === "RestElement") {
        const argument = patternOf(node(item.argument), diagnostics, markers);

        if (!argument || rest) valid = false;
        else rest = argument;

        continue;
      }

      if (item.type !== "Property") {
        diagnostic(
          diagnostics,
          "HES-PATTERN",
          `Unsupported object binding entry ${item.type}.`,
          item,
        );

        valid = false;
        continue;
      }

      const key = node(item.key);
      const value = patternOf(node(item.value), diagnostics, markers, bindingKeys);
      const keyName =
        key && typeof key.name === "string"
          ? key.name
          : key && typeof key.value === "string"
            ? key.value
            : key && typeof key.value === "number"
              ? String(key.value)
              : null;

      const location = span(item);

      if (item.computed === true && bindingKeys && key?.type === "Identifier" && keyName !== null) {
        bindingKeys.set(location, { name: keyName, span: span(key) });
      } else if (item.computed === true) {
        diagnostic(
          diagnostics,
          "HES-PATTERN",
          "Computed object binding keys are not supported by this compiler profile.",
          item,
        );

        valid = false;
        continue;
      }

      if (keyName === null || !value) {
        if (keyName === null)
          diagnostic(
            diagnostics,
            "HES-PATTERN",
            "Object binding keys must be identifiers or string literals.",
            item,
          );
        else
          diagnostic(
            diagnostics,
            "HES-PATTERN",
            "Object binding property is missing a supported value pattern.",
            item,
          );

        valid = false;
        continue;
      }

      properties.push({ key: keyName, value, computed: item.computed === true, span: location });
    }

    if (!valid) return null;

    return { kind: "object", properties, ...(rest ? { rest } : {}), span: span(input) };
  }

  if (input.type === "ArrayPattern") {
    const elements: (CanonicalPattern | null)[] = [];
    let valid = true;

    for (const raw of list(input.elements)) {
      // A null array entry is an authored elision and is part of the pattern.
      if (raw === null || raw === undefined) {
        elements.push(null);

        continue;
      }

      const item = node(raw);

      if (item?.type === "RestElement") {
        const rest = patternOf(item, diagnostics, markers);

        if (!rest) valid = false;

        elements.push(rest);

        continue;
      }

      if (!item) {
        diagnostic(diagnostics, "HES-PATTERN", "Malformed array binding entry.", input);

        valid = false;
        continue;
      }

      const element = patternOf(item, diagnostics, markers);

      if (!element) valid = false;

      elements.push(element);
    }

    if (!valid) return null;

    return {
      kind: "array",
      elements,
      span: span(input),
    };
  }

  diagnostic(diagnostics, "HES-PATTERN", `Unsupported binding pattern ${input.type}.`, input);

  return null;
}

function expressionOrChild(
  input: AstNode | null,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
  namespace: NamespaceContext = { namespace: "html" },
): CanonicalExpression | CanonicalChild | null {
  if (!input) return null;

  if (input.type === "JSXEmptyExpression") return null;

  const rawHTML = unsafeHTMLChild(input, diagnostics, markers, namespace);

  if (rawHTML) return rawHTML;

  if (
    input.type === "AwaitExpression" &&
    (node(input.argument)?.type === "JSXElement" || node(input.argument)?.type === "JSXFragment")
  ) {
    const awaited = expressionOrChild(node(input.argument), diagnostics, markers, namespace);

    if (awaited?.kind === "component")
      return {
        kind: "await-child",
        occurrence: "",
        reference: awaited.reference,
        props: awaited.props,
        span: span(input),
      };

    diagnostic(
      diagnostics,
      "HES-AWAIT-CHILD",
      "Only a component JSX render can be awaited in an async component body.",
      input,
    );

    return null;
  }

  const listChild = keyedList(input, diagnostics, markers, namespace);

  if (listChild) return listChild;

  if (input.type === "JSXElement") return jsxElement(input, diagnostics, markers, namespace);

  if (input.type === "JSXFragment")
    return {
      kind: "fragment",
      occurrence: "",
      children: jsxChildren(input, diagnostics, markers, namespace),
      span: span(input),
    };

  if (input.type === "ConditionalExpression") {
    const test = expressionOf(node(input.test), diagnostics, markers);
    const consequentValue = expressionOrChild(
      node(input.consequent),
      diagnostics,
      markers,
      namespace,
    );
    const alternateValue = expressionOrChild(
      node(input.alternate),
      diagnostics,
      markers,
      namespace,
    );
    const consequent = isNullLiteral(consequentValue) ? null : consequentValue;
    const alternate = isNullLiteral(alternateValue) ? null : alternateValue;

    if (test && isChildOrNull(consequent) && isChildOrNull(alternate)) {
      return {
        kind: "conditional",
        occurrence: "",
        test,
        consequent,
        alternate,
        captures: [],
        span: span(input),
      };
    }
  }

  return expressionOf(input, diagnostics, markers);
}

function keyedList(
  input: AstNode,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
  namespace: NamespaceContext,
): CanonicalChild | null {
  if (input.type !== "CallExpression") return null;

  const callee = node(input.callee);

  if (!callee || callee.type !== "MemberExpression" || node(callee.property)?.name !== "map")
    return null;

  const collection = expressionOf(node(callee.object), diagnostics, markers);
  const callback = node(list(input.arguments)[0]);

  if (
    !collection ||
    !callback ||
    (callback.type !== "ArrowFunctionExpression" && callback.type !== "FunctionExpression")
  )
    return null;

  const bodyNode = node(callback.body);
  const structuralBody =
    bodyNode?.type === "JSXElement" ||
    bodyNode?.type === "JSXFragment" ||
    (bodyNode?.type === "BlockStatement" &&
      list(bodyNode.body).some((raw) => {
        const item = node(raw);

        return (
          item?.type === "ReturnStatement" &&
          (node(item.argument)?.type === "JSXElement" ||
            node(item.argument)?.type === "JSXFragment")
        );
      }));

  if (!structuralBody) return null;

  if (list(input.arguments).length !== 1) {
    diagnostic(
      diagnostics,
      "HES-LIST",
      "Keyed JSX list callbacks cannot be accompanied by extra map arguments.",
      input,
    );

    return null;
  }

  if (list(callback.params).length !== 1) {
    diagnostic(
      diagnostics,
      "HES-LIST",
      "Keyed JSX list callbacks must declare exactly one item parameter.",
      callback,
    );

    return null;
  }

  const parameter = patternOf(node(list(callback.params)[0]), diagnostics, markers);

  if (!parameter || !bodyNode) {
    diagnostic(
      diagnostics,
      "HES-LIST",
      "Keyed JSX list callback is missing its item body.",
      callback,
    );

    return null;
  }

  const childNode =
    bodyNode.type === "BlockStatement"
      ? (() => {
          const statements = list(bodyNode.body).map(node);

          if (statements.length !== 1 || statements[0]?.type !== "ReturnStatement") {
            diagnostic(
              diagnostics,
              "HES-LIST",
              "Keyed JSX list callbacks must contain one return statement.",
              bodyNode,
            );

            return null;
          }

          return node(statements[0].argument);
        })()
      : bodyNode;
  const body = expressionOrChild(childNode, diagnostics, markers, namespace);

  if (!body || !isCanonicalChild(body)) return null;

  const key = jsxKey(childNode ?? bodyNode, diagnostics, markers);

  if (!key) {
    diagnostic(diagnostics, "HES-KEY", "Every JSX list item needs an explicit key.", bodyNode);

    return null;
  }

  return {
    kind: "list",
    occurrence: "",
    collection,
    parameter,
    body,
    key,
    captures: [],
    span: span(input),
  };
}

function unsafeHTMLChild(
  input: AstNode,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
  namespace: NamespaceContext,
): CanonicalChild | null {
  if (input.type !== "CallExpression") return null;

  const callee = node(input.callee);

  if (!callee) return null;

  const property =
    callee.type === "MemberExpression"
      ? node(callee.property)
      : callee.type === "Identifier"
        ? callee
        : null;
  const propertyName = property?.name ?? property?.value;
  const isDirect = callee.type === "Identifier" && markers.unsafeFunctions.has(String(callee.name));
  const isMember =
    callee.type === "MemberExpression" &&
    node(callee.object)?.type === "Identifier" &&
    markers.clientNamespaces.has(String(node(callee.object)?.name)) &&
    propertyName === "unsafeHTML";

  if (!isDirect && !isMember) return null;

  const args = list(input.arguments).map(node);

  if (args.length !== 2 || !args[0] || !args[1]) {
    diagnostic(
      diagnostics,
      "HES-RAW",
      "unsafeHTML requires exactly a JSX host or fragment and an HTML expression.",
      input,
    );

    return null;
  }

  const hostInput = args[0];
  const html = expressionOf(args[1], diagnostics, markers);

  if (!html || !hostInput) return null;

  if (hostInput.type === "JSXFragment")
    return { kind: "raw-html", occurrence: "", host: null, html, span: span(input) };

  if (hostInput.type !== "JSXElement") {
    diagnostic(
      diagnostics,
      "HES-RAW-HOST",
      "unsafeHTML requires an intrinsic JSX host element or fragment as its first argument.",
      hostInput,
    );

    return null;
  }

  const host = jsxElement(hostInput, diagnostics, markers, namespace);

  if (!host || host.kind !== "element") {
    diagnostic(
      diagnostics,
      "HES-RAW-HOST",
      "unsafeHTML requires an intrinsic JSX host element or fragment as its first argument.",
      hostInput,
    );

    return null;
  }

  if (host.children.length) {
    diagnostic(
      diagnostics,
      "HES-RAW-HOST",
      "An unsafeHTML host must be empty; its children would be discarded on replacement.",
      hostInput,
    );

    return null;
  }

  return { kind: "raw-html", occurrence: "", host, html, span: span(input) };
}

function jsxKey(
  input: AstNode,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
): CanonicalExpression | null {
  if (input.type !== "JSXElement") return null;

  const opening = node(input.openingElement);

  if (!opening) return null;

  for (const raw of list(opening.attributes)) {
    const attr = node(raw);

    if (!attr || attr.type === "JSXSpreadAttribute") continue;

    const name = jsxAttributeName(node(attr.name));

    if (name !== "key") continue;

    const value = node(attr.value);

    if (!value) {
      diagnostic(diagnostics, "HES-KEY", "List keys must be string or number values.", attr);

      return null;
    }

    if (value.type === "JSXExpressionContainer") {
      const expression = expressionOf(node(value.expression), diagnostics, markers);

      if (
        expression?.kind === "literal" &&
        typeof expression.value !== "string" &&
        typeof expression.value !== "number"
      ) {
        diagnostic(diagnostics, "HES-KEY", "List keys must be string or number values.", value);

        return null;
      }

      return expression;
    }

    if (
      value.type === "Literal" &&
      (typeof value.value === "string" || typeof value.value === "number")
    )
      return { kind: "literal", value: value.value, span: span(value) };

    diagnostic(diagnostics, "HES-KEY", "List keys must be string or number values.", value);

    return null;
  }

  return null;
}

function isChildOrNull(
  value: CanonicalExpression | CanonicalChild | null,
): value is CanonicalChild | null {
  return value === null || isCanonicalChild(value);
}

function isNullLiteral(
  value: CanonicalExpression | CanonicalChild | null,
): value is Extract<CanonicalExpression, { kind: "literal" }> {
  return value?.kind === "literal" && value.value === null;
}

function expressionOf(
  input: AstNode | null,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
): CanonicalExpression | null {
  if (!input) return null;

  if (input.type === "ChainExpression")
    return expressionOf(node(input.expression), diagnostics, markers);

  if (input.type === "ParenthesizedExpression")
    return expressionOf(node(input.expression), diagnostics, markers);

  if (input.type === "AwaitExpression") {
    const expression = expressionOf(node(input.argument), diagnostics, markers);

    if (expression) return { kind: "await", expression, span: span(input) };

    diagnostic(
      diagnostics,
      "HES-EXPRESSION",
      "Await expression is missing a supported argument.",
      input,
    );

    return null;
  }

  if (input.type === "YieldExpression") {
    const argument = input.argument
      ? expressionOf(node(input.argument), diagnostics, markers)
      : null;

    if (input.argument && !argument) {
      diagnostic(diagnostics, "HES-YIELD", "Yield expression has no supported operand.", input);

      return null;
    }

    return {
      kind: "yield",
      expression: argument,
      delegate: input.delegate === true,
      span: span(input),
    };
  }

  if (input.type === "Identifier" && typeof input.name === "string") {
    return input.name === "undefined"
      ? { kind: "undefined", span: span(input) }
      : { kind: "identifier", name: input.name, span: span(input) };
  }

  if (input.type === "PrivateIdentifier" && typeof input.name === "string")
    return { kind: "private", name: input.name, span: span(input) };

  if (input.type === "Super") return { kind: "super", span: span(input) };

  if (input.type === "MetaProperty") {
    const meta = node(input.meta);
    const property = node(input.property);

    if (meta?.name === "new" && property?.name === "target")
      return { kind: "new-target", span: span(input) };

    if (meta?.name === "import" && property?.name === "meta")
      return { kind: "import-meta", span: span(input) };

    diagnostic(
      diagnostics,
      "HES-EXPRESSION",
      "Only new.target and import.meta are supported as meta properties.",
      input,
    );

    return null;
  }

  if (input.type === "ThisExpression") return { kind: "this", span: span(input) };

  if (input.type === "Literal") {
    const bigint = input.bigint;

    if (typeof bigint === "string") return { kind: "bigint", value: bigint, span: span(input) };

    const regex = input.regex;

    if (
      typeof regex === "object" &&
      regex !== null &&
      typeof (regex as { pattern?: unknown }).pattern === "string" &&
      typeof (regex as { flags?: unknown }).flags === "string"
    )
      return {
        kind: "regexp",
        pattern: (regex as { pattern: string }).pattern,
        flags: (regex as { flags: string }).flags,
        span: span(input),
      };

    const value = input.value;

    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    )
      return { kind: "literal", value, span: span(input) };
  }

  if (input.type === "TemplateLiteral") {
    const quasis: CanonicalTemplateQuasi[] = [];
    let valid = true;

    for (const rawQuasi of list(input.quasis)) {
      const quasi = node(rawQuasi);
      const value = quasi?.value;

      if (
        !quasi ||
        typeof value !== "object" ||
        value === null ||
        typeof (value as { raw?: unknown }).raw !== "string"
      ) {
        diagnostic(diagnostics, "HES-TEMPLATE", "Template segment is malformed.", quasi ?? input);

        valid = false;
        continue;
      }

      const cooked = (value as { cooked?: unknown }).cooked;

      quasis.push({
        raw: (value as { raw: string }).raw,
        cooked: typeof cooked === "string" ? cooked : null,
        span: span(quasi),
      });
    }

    const expressions: CanonicalExpression[] = [];

    for (const rawExpression of list(input.expressions)) {
      const expression = expressionOf(node(rawExpression), diagnostics, markers);

      if (expression) expressions.push(expression);
      else valid = false;
    }

    if (quasis.length !== expressions.length + 1) {
      diagnostic(
        diagnostics,
        "HES-TEMPLATE",
        "Template segments and interpolations do not match.",
        input,
      );

      valid = false;
    }

    if (valid) return { kind: "template", quasis, expressions, span: span(input) };
  }

  if (input.type === "SequenceExpression") {
    const expressions = list(input.expressions).map((raw) =>
      expressionOf(node(raw), diagnostics, markers),
    );

    if (expressions.length < 2 || expressions.some((item) => item === null)) {
      diagnostic(
        diagnostics,
        "HES-EXPRESSION",
        "Sequence expression must contain at least two supported operands.",
        input,
      );

      return null;
    }

    return {
      kind: "sequence",
      expressions: expressions as CanonicalExpression[],
      span: span(input),
    };
  }

  if (input.type === "ImportExpression") {
    if (input.phase !== null && input.phase !== undefined) {
      diagnostic(
        diagnostics,
        "HES-EXPRESSION",
        "Import phases are not supported by this compiler profile.",
        input,
      );

      return null;
    }

    const source = expressionOf(node(input.source), diagnostics, markers);
    const optionsInput = node(input.options);
    const options = optionsInput ? expressionOf(optionsInput, diagnostics, markers) : null;

    if (!source || (optionsInput && !options)) return null;

    return { kind: "import-expression", source, options, span: span(input) };
  }

  if (input.type === "MemberExpression") {
    const object = expressionOf(node(input.object), diagnostics, markers);
    const property = expressionOf(node(input.property), diagnostics, markers);

    if (object && property)
      return {
        kind: "member",
        object,
        property,
        computed: input.computed === true,
        optional: input.optional === true,
        span: span(input),
      };
  }

  if (input.type === "NewExpression") {
    const callee = expressionOf(node(input.callee), diagnostics, markers);
    const args: CanonicalArgument[] = [];
    let valid = callee !== null;

    for (const raw of list(input.arguments)) {
      const argument = node(raw);

      if (!argument) {
        diagnostic(diagnostics, "HES-NEW", "Malformed constructor argument.", input);

        valid = false;
        continue;
      }

      if (argument.type === "JSXElement" || argument.type === "JSXFragment") {
        diagnostic(
          diagnostics,
          "HES-NEW",
          "JSX constructor arguments are not supported by this compiler profile.",
          argument,
        );

        valid = false;
        continue;
      }

      if (argument.type === "SpreadElement") {
        const spread = expressionOf(node(argument.argument), diagnostics, markers);

        if (spread) args.push({ kind: "spread", argument: spread, span: span(argument) });
        else valid = false;

        continue;
      }

      const arrowBody =
        argument.type === "ArrowFunctionExpression" || argument.type === "FunctionExpression"
          ? node(argument.body)
          : null;

      if (arrowBody && (arrowBody.type === "JSXElement" || arrowBody.type === "JSXFragment")) {
        diagnostic(
          diagnostics,
          "HES-NEW",
          "JSX returned from a constructor callback requires an explicit structural profile.",
          arrowBody,
        );

        valid = false;
      }

      const expression = expressionOf(argument, diagnostics, markers);

      if (expression) args.push(expression);
      else valid = false;
    }

    if (valid && callee) return { kind: "new", callee, arguments: args, span: span(input) };

    return null;
  }

  if (input.type === "CallExpression") {
    const callee = expressionOf(node(input.callee), diagnostics, markers);
    const args = list(input.arguments).map((item) => {
      const arg = node(item);
      const arrowBody =
        arg && (arg.type === "ArrowFunctionExpression" || arg.type === "FunctionExpression")
          ? node(arg.body)
          : null;

      if (arrowBody && (arrowBody.type === "JSXElement" || arrowBody.type === "JSXFragment"))
        diagnostic(
          diagnostics,
          "HES-LIST",
          "JSX returned from an expression callback requires keyed structural list lowering.",
          arrowBody,
        );

      if (arg?.type === "SpreadElement") {
        const spread = expressionOf(node(arg.argument), diagnostics, markers);

        return spread ? ({ kind: "spread", argument: spread, span: span(arg) } as const) : null;
      }

      if (!arg) {
        diagnostic(diagnostics, "HES-CALL", "Malformed call argument.", input);

        return null;
      }

      return expressionOf(arg, diagnostics, markers);
    });

    if (callee && args.every((item): item is CanonicalExpression => item !== null))
      return {
        kind: "call",
        callee,
        arguments: args,
        optional: input.optional === true,
        span: span(input),
      };
  }

  if (input.type === "AssignmentExpression") {
    const leftInput = node(input.left);

    if (!leftInput || (leftInput.type !== "Identifier" && leftInput.type !== "MemberExpression")) {
      diagnostic(
        diagnostics,
        "HES-ASSIGN",
        "Only identifier and member assignment targets are supported by this compiler profile.",
        leftInput ?? input,
      );

      return null;
    }

    const left = expressionOf(leftInput, diagnostics, markers);
    const right = expressionOf(node(input.right), diagnostics, markers);

    if (!left || !right || (left.kind !== "identifier" && left.kind !== "member")) {
      diagnostic(diagnostics, "HES-ASSIGN", "Assignment target or value is unsupported.", input);

      return null;
    }

    if (left.kind === "member" && left.optional) {
      diagnostic(
        diagnostics,
        "HES-ASSIGN",
        "Optional member assignment is unsupported.",
        leftInput,
      );

      return null;
    }

    if (typeof input.operator !== "string") {
      diagnostic(diagnostics, "HES-ASSIGN", "Assignment operator is missing.", input);

      return null;
    }

    return { kind: "assignment", operator: input.operator, left, right, span: span(input) };
  }

  if (input.type === "BinaryExpression" || input.type === "LogicalExpression") {
    const left = expressionOf(node(input.left), diagnostics, markers);
    const right = expressionOf(node(input.right), diagnostics, markers);

    if (left && right && typeof input.operator === "string")
      return { kind: "binary", operator: input.operator, left, right, span: span(input) };
  }

  if (input.type === "UnaryExpression" || input.type === "UpdateExpression") {
    const argument = expressionOf(node(input.argument), diagnostics, markers);

    if (argument && typeof input.operator === "string")
      return {
        kind: "unary",
        operator: input.operator,
        argument,
        prefix: input.prefix !== false,
        span: span(input),
      };
  }

  if (input.type === "ConditionalExpression") {
    const test = expressionOf(node(input.test), diagnostics, markers);
    const consequent = expressionOf(node(input.consequent), diagnostics, markers);
    const alternate = expressionOf(node(input.alternate), diagnostics, markers);

    if (test && consequent && alternate)
      return { kind: "conditional", test, consequent, alternate, span: span(input) };
  }

  if (input.type === "FunctionExpression") {
    const parameters: CanonicalPattern[] = [];
    let validParameters = true;

    for (const raw of list(input.params)) {
      const parameter = patternOf(node(raw), diagnostics, markers);

      if (parameter) parameters.push(parameter);
      else {
        validParameters = false;

        diagnostic(
          diagnostics,
          "HES-PARAMETER",
          "Function parameter has no supported binding pattern.",
          input,
        );
      }
    }

    const body = blockOf(node(input.body), diagnostics, markers);

    if (!validParameters || !body) return null;

    const id = node(input.id);

    return {
      kind: "function-expression",
      name: id && typeof id.name === "string" ? id.name : null,
      parameters,
      body,
      async: input.async === true,
      generator: input.generator === true,
      span: span(input),
    };
  }

  if (input.type === "ClassExpression") {
    const id = node(input.id);

    if (input.superClass === null || input.superClass === undefined) {
      const elements = classElements(node(input.body), diagnostics, markers);

      if (!elements) return null;

      return {
        kind: "class",
        name: id && typeof id.name === "string" ? id.name : null,
        superClass: null,
        elements,
        span: span(input),
      };
    }

    const superClass = expressionOf(node(input.superClass), diagnostics, markers);
    const elements = classElements(node(input.body), diagnostics, markers);

    if (!superClass || !elements) return null;

    return {
      kind: "class",
      name: id && typeof id.name === "string" ? id.name : null,
      superClass,
      elements,
      span: span(input),
    };
  }

  if (input.type === "ArrowFunctionExpression") {
    const parameters: CanonicalPattern[] = [];
    let validParameters = true;

    for (const raw of list(input.params)) {
      const parameter = patternOf(node(raw), diagnostics, markers);

      if (parameter) parameters.push(parameter);
      else {
        validParameters = false;

        diagnostic(
          diagnostics,
          "HES-PARAMETER",
          "Function parameter has no supported binding pattern.",
          input,
        );
      }
    }

    if (!validParameters) return null;

    if (input.generator === true) {
      diagnostic(
        diagnostics,
        "HES-FUNCTION",
        "Generator functions are not supported by this compiler profile.",
        input,
      );

      return null;
    }

    const bodyNode = node(input.body);

    if (bodyNode) {
      const body =
        bodyNode.type === "BlockStatement"
          ? blockOf(bodyNode, diagnostics, markers)
          : expressionOrChild(bodyNode, diagnostics, markers);

      if (body)
        return {
          kind: "arrow",
          parameters,
          body,
          expressionBody: bodyNode.type !== "BlockStatement",
          async: input.async === true,
          span: span(input),
        };
    } else diagnostic(diagnostics, "HES-ARROW", "Function expression is missing its body.", input);

    return null;
  }

  if (input.type === "ObjectExpression") {
    const properties: CanonicalProperty[] = [];

    for (const raw of list(input.properties)) {
      const item = node(raw);

      if (!item) {
        diagnostic(diagnostics, "HES-OBJECT", "Malformed object entry.", input);

        continue;
      }

      if (item.type === "SpreadElement") {
        const argument = expressionOf(node(item.argument), diagnostics, markers);

        if (argument) properties.push({ kind: "spread", argument, span: span(item) });
        else
          diagnostic(
            diagnostics,
            "HES-OBJECT",
            "Object spread is missing a supported argument.",
            item,
          );

        continue;
      }

      if (item.type !== "Property") {
        diagnostic(diagnostics, "HES-OBJECT", `Unsupported object entry ${item.type}.`, item);

        continue;
      }

      const value = expressionOf(node(item.value), diagnostics, markers);
      const key = node(item.key);

      if (!value || !key) {
        diagnostic(diagnostics, "HES-OBJECT", "Object property is missing its key or value.", item);

        continue;
      }

      const keyValue =
        item.computed === true
          ? expressionOf(key, diagnostics, markers)
          : typeof key.name === "string"
            ? key.name
            : typeof key.value === "string"
              ? key.value
              : null;

      if (keyValue === null) {
        diagnostic(
          diagnostics,
          "HES-OBJECT",
          "Object key cannot be represented in the supported expression profile.",
          item,
        );

        continue;
      }

      const propertyKind =
        item.kind === "get" || item.kind === "set" ? item.kind : ("init" as const);

      if (propertyKind === "get" && list(node(item.value)?.params).length !== 0) {
        diagnostic(diagnostics, "HES-OBJECT", "Object getter must not declare parameters.", item);

        continue;
      }

      if (propertyKind === "set" && list(node(item.value)?.params).length !== 1) {
        diagnostic(diagnostics, "HES-OBJECT", "Object setter must declare one parameter.", item);

        continue;
      }

      properties.push({
        kind: "property",
        key: keyValue,
        value,
        computed: item.computed === true,
        shorthand: item.shorthand === true,
        ...(propertyKind === "init" ? {} : { propertyKind }),
        ...(item.method === true ? { method: true } : {}),
        span: span(item),
      });
    }

    return { kind: "object", properties, span: span(input) };
  }

  if (input.type === "ArrayExpression") {
    const elements: (CanonicalArgument | null)[] = [];

    for (const raw of list(input.elements)) {
      if (raw === null || raw === undefined) {
        elements.push(null);

        continue;
      }

      const item = node(raw);

      if (!item) {
        diagnostic(diagnostics, "HES-ARRAY", "Malformed array expression entry.", input);

        continue;
      }

      if (item.type === "SpreadElement") {
        const argument = expressionOf(node(item.argument), diagnostics, markers);

        if (argument) elements.push({ kind: "spread", argument, span: span(item) });
        else
          diagnostic(
            diagnostics,
            "HES-ARRAY",
            "Array spread is missing a supported argument.",
            item,
          );

        continue;
      }

      const element = expressionOf(item, diagnostics, markers);

      if (element) elements.push(element);
    }

    return {
      kind: "array",
      elements,
      span: span(input),
    };
  }

  diagnostic(diagnostics, "HES-EXPRESSION", `Unsupported expression kind ${input.type}.`, input);

  return null;
}

function jsxElement(
  input: AstNode,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
  parentNamespace: NamespaceContext = { namespace: "html" },
): CanonicalElement | CanonicalComponent | null {
  const opening = node(input.openingElement);

  if (!opening) {
    diagnostic(diagnostics, "HES-JSX-NAME", "JSX element is missing its opening element.", input);

    return null;
  }

  const openingName = node(opening.name);
  const name = jsxName(openingName);

  if (!name || !openingName) {
    diagnostic(diagnostics, "HES-JSX-NAME", "JSX element name is not supported.", input);

    return null;
  }

  const attributes: CanonicalAttribute[] = [];
  const props: CanonicalComponentProp[] = [];

  for (const raw of list(opening.attributes)) {
    const attr = node(raw);

    if (!attr) {
      diagnostic(diagnostics, "HES-JSX-ATTRIBUTE", "Malformed JSX attribute.", opening);

      continue;
    }

    if (attr.type === "JSXSpreadAttribute") {
      diagnostic(
        diagnostics,
        "HES-SPREAD",
        "JSX spread attributes are deferred until the props ABI is finalized.",
        attr,
      );

      continue;
    }

    const attrName = jsxAttributeName(node(attr.name));

    if (!attrName) {
      diagnostic(diagnostics, "HES-JSX-ATTRIBUTE", "JSX attribute name is not supported.", attr);

      continue;
    }

    if (!(/^[A-Z]/.test(name) || name.includes(".")) && attrName === "key") continue;

    const value = node(attr.value);
    const isAsyncFallback =
      isAsyncBoundaryCandidate(name, markers) &&
      attrName === "fallback" &&
      value?.type === "JSXExpressionContainer";
    const componentTag = /^[A-Z]/.test(name) || name.includes(".");
    const incoming =
      value?.type === "JSXExpressionContainer" && !isAsyncFallback
        ? componentTag
          ? expressionOrChild(node(value.expression), diagnostics, markers, parentNamespace)
          : expressionOf(node(value.expression), diagnostics, markers)
        : null;
    const rendered = incoming !== null && isCanonicalChild(incoming) ? incoming : null;
    const expression = incoming !== null && !isCanonicalChild(incoming) ? incoming : null;

    if (componentTag) {
      if (isAsyncFallback && value?.type === "JSXExpressionContainer") {
        const fallbackDiagnostics: CompilerDiagnostic[] = [];
        const ordinaryDiagnostics: CompilerDiagnostic[] = [];
        const fallback = expressionOrChild(
          node(value.expression),
          fallbackDiagnostics,
          markers,
          parentNamespace,
        );
        const ordinaryExpression = expressionOf(
          node(value.expression),
          ordinaryDiagnostics,
          markers,
        );
        const fallbackSpan = span(attr);

        markers.pendingAsyncBoundaryFallbacks.set(fallbackSpan, {
          candidateDiagnostics: fallbackDiagnostics,
          ordinaryDiagnostics,
          hasCandidateChild: fallback !== null && isCanonicalChild(fallback),
          hasOrdinaryExpression: ordinaryExpression !== null,
        });

        // Preserve both interpretations in source order until resolved bindings select one.
        if (fallback !== null && isCanonicalChild(fallback)) {
          props.push({ kind: "fallback", child: fallback, span: fallbackSpan });
          props.push({ kind: "rendered", name: attrName, child: fallback, span: fallbackSpan });
        }

        props.push({
          kind: "value",
          name: attrName,
          expression: ordinaryExpression ?? { kind: "undefined", span: fallbackSpan },
          lazy:
            ordinaryExpression !== null &&
            !isLiteral(ordinaryExpression) &&
            ordinaryExpression.kind !== "arrow",
          span: fallbackSpan,
        });

        continue;
      }

      if (value === null || value === undefined)
        props.push({
          kind: "value",
          name: attrName,
          expression: { kind: "literal", value: true, span: span(attr) },
          lazy: false,
          span: span(attr),
        });
      else if (
        value.type === "Literal" &&
        (typeof value.value === "string" ||
          typeof value.value === "number" ||
          typeof value.value === "boolean")
      )
        props.push({
          kind: "value",
          name: attrName,
          expression: { kind: "literal", value: value.value, span: span(value) },
          lazy: false,
          span: span(attr),
        });
      else if (rendered) {
        const prop = {
          kind: "rendered" as const,
          name: attrName,
          child: rendered,
          span: span(attr),
        };

        props.push(prop);
        diagnostics.push(renderedPropDiagnostic(prop));
      } else if (expression)
        props.push({
          kind: "value",
          name: attrName,
          expression,
          lazy: attrName !== "bind" && !isLiteral(expression) && expression.kind !== "arrow",
          span: span(attr),
        });

      continue;
    }

    if (attrName.startsWith("on:")) {
      if (expression)
        attributes.push({ kind: "event", name: attrName.slice(3), expression, span: span(attr) });

      continue;
    }

    if (value === null || value === undefined) {
      attributes.push({ kind: "static", name: attrName, value: true, span: span(attr) });
    } else if (
      value.type === "Literal" &&
      (typeof value.value === "string" || typeof value.value === "boolean")
    ) {
      attributes.push({ kind: "static", name: attrName, value: value.value, span: span(attr) });
    } else if (expression) {
      attributes.push({
        kind: "dynamic",
        name: attrName,
        expression,
        mode:
          attrName === "bind"
            ? "binding"
            : markers.terminalCli || propertyName(attrName)
              ? "property"
              : "attribute",
        span: span(attr),
      });
    }
  }

  const namespaceContext = namespaceForTag(
    markers.terminalCli ? { namespace: "terminal" } : parentNamespace,
    name,
  );
  const encodingAttribute = attributes.find(
    (attribute) => attribute.kind === "static" && attribute.name.toLowerCase() === "encoding",
  );
  const encoding = encodingAttribute?.kind === "static" ? encodingAttribute.value : undefined;

  if (
    namespaceContext.namespace === "mathml" &&
    name.toLowerCase() === "annotation-xml" &&
    attributes.some(
      (attribute) => attribute.kind === "dynamic" && attribute.name.toLowerCase() === "encoding",
    ) &&
    list(input.children).some(annotationChildHasUnknownNamespace)
  )
    diagnostic(
      diagnostics,
      "HES-HTML-CONTEXT",
      "Dynamic annotation-xml encoding cannot determine the namespace of its JSX children.",
      input,
    );

  const elementContext =
    typeof encoding === "string" ? { ...namespaceContext, encoding } : namespaceContext;
  const elementChildrenNamespace = childNamespace(elementContext);

  // HTML starts a template containing literal rows in table-body mode.
  // A different sibling can change the insertion mode before a later row.
  const templateRows =
    name === "template" &&
    elementContext.namespace === "html" &&
    list(input.children).every((raw) => {
      const child = node(raw);

      if (child?.type === "JSXText")
        return typeof child.value === "string" && isHtmlWhitespace(child.value);

      if (child?.type !== "JSXElement") return false;
      const opening = node(child.openingElement);

      return jsxName(node(opening?.name)) === "tr";
    });

  const authoredChildren = jsxChildren(
    input,
    diagnostics,
    markers,
    /^[A-Z]/.test(name) || name.includes(".")
      ? parentNamespace
      : templateRows
        ? { ...elementChildrenNamespace, templateRows: true }
        : elementChildrenNamespace,
  );
  const tableLowering =
    !/^[A-Z]/.test(name) &&
    !name.includes(".") &&
    elementContext.namespace === "html" &&
    name.toLowerCase() === "table"
      ? lowerStaticTableRows(authoredChildren)
      : undefined;
  const children = tableLowering?.children ?? authoredChildren;
  const impliedTbodyRanges = tableLowering?.impliedTbodyRanges;

  if (/^[A-Z]/.test(name) || name.includes(".")) {
    const componentSpan = span(input);

    if (
      isAsyncBoundaryCandidate(name, markers) &&
      !props.some((prop) => prop.kind === "fallback")
    ) {
      const pendingDiagnostic: CompilerDiagnostic = {
        code: "HES-ASYNC-BOUNDARY",
        severity: "error",
        message: "AsyncBoundary requires a JSX fallback prop.",
        span: componentSpan,
      };

      markers.pendingAsyncBoundaryDiagnostics.set(componentSpan, pendingDiagnostic);
      diagnostics.push(pendingDiagnostic);
    }

    if (children.length) props.push({ kind: "children", children, span: span(input) });

    markers.componentParentNamespaces.set(sourceSpanKey(componentSpan), parentNamespace);

    return {
      kind: "component",
      occurrence: "",
      reference: jsxReference(openingName),
      props,
      span: componentSpan,
    };
  }

  const contentMode = isScalarTextElement(name.toLowerCase(), elementContext, attributes, children)
    ? "scalar-text"
    : undefined;

  if (!markers.terminalCli)
    validateParserShape(
      name,
      input,
      diagnostics,
      children,
      contentMode,
      impliedTbodyRanges,
      parentNamespace,
      elementContext,
      markers.documentShell,
    );

  if (!markers.terminalCli && ["iframe", "embed", "object"].includes(name.toLowerCase()))
    diagnostic(
      diagnostics,
      "HES-EMBED",
      "Use Hesperia's official Embed component from hesperia/embed instead of authored embedded-document markup.",
      input,
    );

  const element: CanonicalElement = {
    kind: "element",
    occurrence: "",
    tag: name,
    namespace: elementContext.namespace,
    ...(contentMode ? { contentMode } : {}),
    ...(impliedTbodyRanges?.length ? { impliedTbodyRanges } : {}),
    attributes,
    children,
    span: span(input),
  };

  return element;
}

function renderedPropDiagnostic(
  prop: Extract<CanonicalComponentProp, { kind: "rendered" }>,
): CompilerDiagnostic {
  return {
    code: "HES-EXPRESSION",
    severity: "error",
    message: "A JSX-valued component prop requires a checked ordinary Component.Props contract.",
    span: prop.span,
  };
}

function annotationChildHasUnknownNamespace(raw: unknown): boolean {
  const child = node(raw);

  if (!child) return false;

  if (child.type === "JSXElement" || child.type === "JSXFragment") return true;

  if (child.type !== "JSXExpressionContainer") return false;

  const expression = node(child.expression);

  return expression !== null && expression.type !== "Literal";
}

function jsxChildren(
  input: AstNode,
  diagnostics: CompilerDiagnostic[],
  markers: MarkerImports,
  parentNamespace: NamespaceContext = { namespace: "html" },
): CanonicalChild[] {
  return list(input.children).flatMap((raw): CanonicalChild[] => {
    const child = node(raw);

    if (!child) {
      diagnostic(diagnostics, "HES-JSX-CHILD", "Malformed JSX child.", input);

      return [];
    }

    if (child.type === "JSXText") {
      const rawText = typeof child.value === "string" ? child.value : "";
      const value = cleanJsxText(rawText);

      return value ? [{ kind: "text", occurrence: "", value, span: span(child) }] : [];
    }

    if (child.type === "JSXEmptyExpression") return [];

    if (child.type === "JSXExpressionContainer") {
      const expression = expressionOrChild(
        node(child.expression),
        diagnostics,
        markers,
        parentNamespace,
      );

      if (expression && isCanonicalChild(expression)) return [expression];

      return expression
        ? [{ kind: "dynamic-child", occurrence: "", expression, span: span(child) }]
        : [];
    }

    const nested = expressionOrChild(child, diagnostics, markers, parentNamespace);

    return nested && isCanonicalChild(nested) ? [nested] : [];
  });
}

function validateParserShape(
  name: string,
  input: AstNode,
  diagnostics: CompilerDiagnostic[],
  children: readonly CanonicalChild[],
  contentMode: CanonicalElement["contentMode"],
  impliedTbodyRanges: CanonicalElement["impliedTbodyRanges"],
  parentNamespace: NamespaceContext,
  namespace: NamespaceContext,
  documentShell = false,
  projectedChildrenSpan?: SourceSpan,
): void {
  const normalized = name.toLowerCase();

  if (isTableStructureTag(normalized)) {
    if (namespace.namespace !== "html") return;

    if (
      !isValidTableStructurePosition(normalized, parentNamespace) ||
      !isValidTableStructureChildren(
        normalized,
        children,
        impliedTbodyRanges,
        projectedChildrenSpan,
      )
    )
      diagnostic(
        diagnostics,
        "HES-HTML-CONTEXT",
        `<${name}> is rejected because HTML parser insertion rules are not modeled by this direct-DOM profile.`,
        input,
      );

    return;
  }

  // parse5 is used only as a browser-tree oracle during lowering. The emitted
  // program still creates native nodes directly and never embeds this string.
  const fragment = parseFragment(`<${name}></${name}>`);
  const shellIntrinsic =
    namespace.namespace === "html" &&
    new Set(["html", "head", "body", "meta", "title", "link"]).has(normalized);
  const paragraphSafe =
    namespace.namespace !== "html" || normalized !== "p" || parserShapeMatches(name, input);

  if (
    (!documentShell || !shellIntrinsic) &&
    ((!parserVoidElements.has(normalized) && fragment.childNodes.length !== 1) ||
      parserSensitive(name, namespace, contentMode) ||
      !paragraphSafe)
  ) {
    diagnostic(
      diagnostics,
      "HES-HTML-CONTEXT",
      `<${name}> is rejected because HTML parser insertion rules are not modeled by this direct-DOM profile.`,
      input,
    );
  }
}

interface ParserShape {
  readonly name: string;
  readonly children: readonly ParserShape[];
}

/**
 * Compare paragraph markup with parse5's fragment tree. Paragraphs have an
 * optional end tag and the browser closes them before block content; checking
 * the authored shape keeps valid phrasing content while rejecting a tree that
 * the browser would rearrange.
 */
function parserShapeMatches(name: string, input: AstNode): boolean {
  const children = parserChildren(input.children);

  if (!children) return false;

  const markup = `<${name}>${children.markup}</${name}>`;
  const expected: ParserShape = {
    name: name.toLowerCase(),
    children: children.shapes,
  };
  const parsed = parseFragment(markup) as unknown as { readonly childNodes?: readonly unknown[] };
  const actual = parserShapes(parsed.childNodes ?? []);

  return actual.length === 1 && sameParserShape(actual[0]!, expected);
}

interface ParserFragment {
  readonly markup: string;
  readonly shapes: readonly ParserShape[];
}

const parserVoidElements = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

function parserChildren(raw: unknown): ParserFragment | null {
  let markup = "";
  const shapes: ParserShape[] = [];

  for (const value of list(raw)) {
    const child = parserChild(node(value));

    if (!child) return null;

    markup += child.markup;

    shapes.push(...child.shapes);
  }

  return { markup, shapes };
}

function parserChild(child: AstNode | null): ParserFragment | null {
  if (!child) return null;

  if (child.type === "JSXText")
    return { markup: escapeParserText(stringValue(child.value) ?? ""), shapes: [] };

  if (child.type === "JSXEmptyExpression") return { markup: "", shapes: [] };

  if (child.type === "JSXFragment") return parserChildren(child.children);

  if (child.type === "JSXExpressionContainer") {
    // Expressions become direct DOM values at runtime and never pass through
    // the HTML parser. A text marker models their parser-independent shape.
    return { markup: "x", shapes: [] };
  }

  if (child.type !== "JSXElement") return null;

  const opening = node(child.openingElement);
  const name = jsxName(node(opening?.name));

  if (!name || /^[A-Z]/.test(name) || name.includes(".")) return null;

  const nested = parserChildren(child.children);
  const lowerName = name.toLowerCase();

  if (!nested || (parserVoidElements.has(lowerName) && nested.markup !== "")) return null;

  const markup = parserVoidElements.has(lowerName)
    ? `<${name}>`
    : `<${name}>${nested.markup}</${name}>`;

  return { markup, shapes: [{ name: lowerName, children: nested.shapes }] };
}

function parserShapes(nodes: readonly unknown[]): ParserShape[] {
  return nodes.flatMap((raw) => {
    const item = raw as { readonly nodeName?: unknown; readonly childNodes?: readonly unknown[] };

    if (typeof item.nodeName !== "string" || item.nodeName === "#text") return [];

    return [{ name: item.nodeName.toLowerCase(), children: parserShapes(item.childNodes ?? []) }];
  });
}

function sameParserShape(actual: ParserShape, expected: ParserShape): boolean {
  return (
    actual.name === expected.name &&
    actual.children.length === expected.children.length &&
    actual.children.every((child, index) => sameParserShape(child, expected.children[index]!))
  );
}

function escapeParserText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function validateDocumentShell(module: CanonicalModule): CanonicalModule {
  const parents = new Map<CanonicalElement, CanonicalElement | null>();

  const visit = (value: unknown, parent: CanonicalElement | null): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, parent);

      return;
    }

    if (typeof value !== "object" || value === null) return;

    const record = value as Record<string, unknown>;
    const current = record.kind === "element" ? (record as unknown as CanonicalElement) : parent;

    if (record.kind === "element") {
      parents.set(current as CanonicalElement, parent);
    }

    for (const [key, nested] of Object.entries(record)) {
      if (key !== "span" && key !== "diagnostics")
        visit(nested, current as CanonicalElement | null);
    }
  };

  visit(module.body, null);

  const htmlRoots = defaultRenderRoots(module).filter(
    (element) => element.namespace === "html" && element.tag.toLowerCase() === "html",
  );

  if (htmlRoots.length === 0) {
    return withShellDiagnostics(module, [
      shellDiagnostic(
        "HES-DOCUMENT-SHELL",
        "Document-shell mode requires one root <html> element.",
        module.body[0]?.span,
      ),
    ]);
  }

  const errors: CompilerDiagnostic[] = [];

  const add = (code: string, message: string, sourceSpan: SourceSpan | undefined): void => {
    errors.push(shellDiagnostic(code, message, sourceSpan));
  };

  if (htmlRoots.length > 1) {
    for (const element of htmlRoots.slice(1))
      add(
        "HES-DOCUMENT-SHELL",
        "Document-shell mode permits only one root <html> element.",
        element.span,
      );
  }

  const root = htmlRoots[0]!;
  const directChildren = root.children.filter(isElement);

  for (const child of root.children)
    if (!isElement(child))
      add(
        "HES-DOCUMENT-SHELL",
        "The root <html> element may contain only direct <head> and <body> children.",
        child.span,
      );

  const heads = directChildren.filter(
    (element) => element.namespace === "html" && element.tag.toLowerCase() === "head",
  );
  const bodies = directChildren.filter(
    (element) => element.namespace === "html" && element.tag.toLowerCase() === "body",
  );

  if (heads.length !== 1)
    add(
      "HES-DOCUMENT-SHELL",
      "The root <html> element must contain exactly one direct <head> element.",
      (heads[1] ?? root).span,
    );

  if (bodies.length !== 1)
    add(
      "HES-DOCUMENT-SHELL",
      "The root <html> element must contain exactly one direct <body> element.",
      (bodies[1] ?? root).span,
    );

  if (heads.length === 1 && bodies.length === 1) {
    const headIndex = directChildren.indexOf(heads[0]!);
    const bodyIndex = directChildren.indexOf(bodies[0]!);

    if (headIndex > bodyIndex)
      add(
        "HES-DOCUMENT-SHELL",
        "The direct <head> element must precede the direct <body> element.",
        heads[0]!.span,
      );
  }

  for (const element of directChildren) {
    const tag = element.tag.toLowerCase();

    if (element.namespace !== "html" || (tag !== "head" && tag !== "body"))
      add(
        "HES-DOCUMENT-SHELL",
        `Only direct <head> and <body> children are allowed under <html>; found <${element.tag}>.`,
        element.span,
      );
  }

  if (heads.length === 1) validateDocumentHead(heads[0]!, add);

  for (const [element, parent] of parents) {
    const tag = element.tag.toLowerCase();

    if (element.namespace === "html" && tag === "html" && element !== root)
      add(
        "HES-DOCUMENT-SHELL",
        "Nested or duplicate <html> elements are not allowed in document-shell mode.",
        element.span,
      );

    if (
      element.namespace === "html" &&
      (tag === "head" || tag === "body") &&
      !directChildren.includes(element)
    )
      add(
        "HES-DOCUMENT-SHELL",
        `<${tag}> must be a direct child of the root <html> element.`,
        element.span,
      );

    if (
      element.namespace === "html" &&
      ["meta", "title", "link"].includes(tag) &&
      parent !== heads[0]
    )
      add(
        "HES-DOCUMENT-SHELL",
        `<${tag}> is only allowed as a direct child of <head>.`,
        element.span,
      );
  }

  return withShellDiagnostics(module, errors);
}

function defaultRenderRoots(module: CanonicalModule): CanonicalElement[] {
  const exported = module.body.find(
    (item) => item.kind === "export" && item.exportKind === "default",
  );

  if (!exported || exported.kind !== "export" || exported.declaration.kind !== "function")
    return [];

  const children = returnedChildren(exported.declaration.body);

  return children.filter(isElement);
}

function returnedChildren(block: CanonicalStatementBlock): CanonicalChild[] {
  const children: CanonicalChild[] = [];

  for (const statement of block.body) {
    if (statement.kind === "return" && statement.argument && isCanonicalChild(statement.argument))
      children.push(statement.argument);
    else if (statement.kind === "block") children.push(...returnedChildren(statement));
  }

  return children;
}

function validateDocumentHead(
  head: CanonicalElement,
  add: (code: string, message: string, sourceSpan: SourceSpan | undefined) => void,
): void {
  const titles = head.children.filter(
    (child): child is CanonicalElement =>
      isElement(child) && child.namespace === "html" && child.tag.toLowerCase() === "title",
  );

  for (const title of titles.slice(1))
    add("HES-DOCUMENT-SHELL", "Document-shell mode permits only one <title> element.", title.span);

  for (const child of head.children) {
    if (!isElement(child)) {
      add(
        "HES-DOCUMENT-SHELL",
        "The document <head> may contain only <meta>, <title>, <link>, <style>, and inert JSON script elements.",
        child.span,
      );

      continue;
    }

    const tag = child.tag.toLowerCase();

    if (
      child.namespace !== "html" ||
      (!["meta", "title", "link", "style"].includes(tag) &&
        !(tag === "script" && isInertJsonScript(child.attributes)))
    )
      add(
        "HES-DOCUMENT-SHELL",
        `Unsupported <${child.tag}> in document <head>; use <meta>, <title>, <link>, <style>, or an inert JSON script.`,
        child.span,
      );

    if (child.namespace === "html" && (tag === "meta" || tag === "link") && child.children.length)
      add(
        "HES-DOCUMENT-SHELL",
        `<${tag}> cannot contain children in document-shell mode.`,
        child.span,
      );

    if (child.namespace === "html" && tag === "title" && child.contentMode !== "scalar-text")
      add("HES-DOCUMENT-SHELL", "Document <title> content must be scalar text.", child.span);
  }
}

function isElement(value: CanonicalChild): value is CanonicalElement {
  return value.kind === "element";
}

function shellDiagnostic(
  code: string,
  message: string,
  sourceSpan: SourceSpan | undefined,
): CompilerDiagnostic {
  return { code, severity: "error", message, ...(sourceSpan ? { span: sourceSpan } : {}) };
}

function withShellDiagnostics(
  module: CanonicalModule,
  diagnostics: readonly CompilerDiagnostic[],
): CanonicalModule {
  return diagnostics.length
    ? { ...module, diagnostics: [...module.diagnostics, ...diagnostics] }
    : module;
}

function jsxReference(input: AstNode): CanonicalExpression {
  if (input.type === "JSXIdentifier" && typeof input.name === "string")
    return { kind: "identifier", name: input.name, span: span(input) };

  if (input.type === "JSXMemberExpression") {
    const object = node(input.object);
    const property = node(input.property);

    if (object && property) {
      const resolvedObject = jsxReference(object);
      const resolvedProperty = jsxReference(property);

      if (resolvedProperty.kind !== "identifier")
        throw new TypeError("A JSX member name has a non-identifier property.");

      return {
        kind: "member",
        object: resolvedObject,
        property: resolvedProperty,
        computed: false,
        optional: false,
        span: span(input),
      };
    }
  }

  throw new TypeError("A validated JSX component name has no canonical reference.");
}

function jsxName(input: AstNode | null): string | null {
  if (!input) return null;

  if (input.type === "JSXIdentifier" && typeof input.name === "string") return input.name;

  if (input.type === "JSXMemberExpression") {
    const object = jsxName(node(input.object));
    const property = jsxName(node(input.property));

    return object && property ? `${object}.${property}` : null;
  }

  return null;
}

function jsxAttributeName(input: AstNode | null): string | null {
  if (!input) return null;

  if (input.type === "JSXIdentifier" && typeof input.name === "string") return input.name;

  if (input.type === "JSXNamespacedName") {
    const namespace = node(input.namespace);
    const name = node(input.name);

    return namespace && name && typeof namespace.name === "string" && typeof name.name === "string"
      ? `${namespace.name}:${name.name}`
      : null;
  }

  return null;
}

function cleanJsxText(raw: string): string {
  const leading = /^[ \t]+[^ \t\r\n]/.test(raw);
  const trailing = /[^ \t\r\n][ \t]+$/.test(raw);
  const value = raw
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");

  if (!value) return "";

  return `${leading ? " " : ""}${value}${trailing ? " " : ""}`;
}

function isLiteral(expression: CanonicalExpression): boolean {
  return expression.kind === "literal" || expression.kind === "undefined";
}

function propertyName(name: string): boolean {
  return new Set([
    "value",
    "checked",
    "selected",
    "muted",
    "disabled",
    "textContent",
    "className",
    "htmlFor",
  ]).has(name);
}

function parserSensitive(
  name: string,
  namespace: NamespaceContext,
  contentMode: CanonicalElement["contentMode"],
): boolean {
  const normalized = name.toLowerCase();

  if (normalized === "title" && namespace.namespace !== "html") return false;

  if (normalized === "template" && namespace.namespace === "html") return false;

  if (contentMode === "scalar-text") return false;

  return new Set(["template", "textarea", "title", "script", "style"]).has(normalized);
}

function isTableStructureTag(name: string): boolean {
  return new Set([
    "table",
    "caption",
    "colgroup",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "td",
    "th",
    "col",
  ]).has(name);
}

function isValidTableStructurePosition(name: string, parent: NamespaceContext): boolean {
  if (parent.namespace !== "html" && parent.integration === undefined) return false;

  const parentTag = parent.tag?.toLowerCase();

  // The caller owns validation when a component output enters an opaque table position.
  if (parentTag === undefined) return true;

  if (name === "table") {
    const invalidParents = new Set([
      "head",
      "html",
      "select",
      "option",
      "optgroup",
      "table",
      "thead",
      "tbody",
      "tfoot",
      "tr",
      "caption",
      "colgroup",
    ]);

    return !invalidParents.has(parentTag ?? "");
  }

  if (["caption", "colgroup", "thead", "tbody", "tfoot"].includes(name))
    return parentTag === "table";

  if (name === "tr")
    return (
      (parentTag === "template" && parent.namespace === "html" && parent.templateRows === true) ||
      new Set(["table", "thead", "tbody", "tfoot"]).has(parentTag ?? "")
    );

  if (name === "td" || name === "th") return parentTag === "tr";

  return name === "col" && parentTag === "colgroup";
}

function isHtmlWhitespace(value: string): boolean {
  return /^[\t\n\f\r ]*$/.test(value);
}

function isTableOpaqueOutput(child: CanonicalChild): boolean {
  return child.kind === "component" || child.kind === "await-child";
}

function isTableAuxiliaryElement(child: CanonicalChild): boolean {
  if (child.kind !== "element" || child.namespace !== "html") return false;
  const name = child.tag.toLowerCase();

  if (name === "template") return true;
  if (name === "style") return child.contentMode === "scalar-text";
  return (
    name === "script" && child.contentMode === "scalar-text" && isInertJsonScript(child.attributes)
  );
}

function isTableRowPositionOutput(
  child: CanonicalChild,
  projectedChildrenSpan?: SourceSpan,
): boolean {
  if (
    child.kind === "dynamic-child" &&
    projectedChildrenSpan !== undefined &&
    sourceSpanKey(child.span) === sourceSpanKey(projectedChildrenSpan)
  )
    return true;

  if (child.kind === "text") return isHtmlWhitespace(child.value);
  if (isTableAuxiliaryElement(child) || isTableOpaqueOutput(child)) return true;

  if (child.kind === "element")
    return child.namespace === "html" && child.tag.toLowerCase() === "tr";

  if (child.kind === "fragment")
    return child.children.every(
      (item) =>
        isHtmlWhitespaceChild(item) || isTableRowPositionOutput(item, projectedChildrenSpan),
    );

  if (child.kind === "conditional")
    return (
      (child.consequent === null ||
        isTableRowPositionOutput(child.consequent, projectedChildrenSpan)) &&
      (child.alternate === null || isTableRowPositionOutput(child.alternate, projectedChildrenSpan))
    );

  if (child.kind === "list") return isTableRowPositionOutput(child.body, projectedChildrenSpan);
  return false;
}

function isTableColumnOutput(child: CanonicalChild): boolean {
  if (isTableAuxiliaryElement(child)) return true;
  if (child.kind === "text") return isHtmlWhitespace(child.value);
  if (isTableOpaqueOutput(child)) return true;

  if (child.kind === "element")
    return child.namespace === "html" && child.tag.toLowerCase() === "col";

  if (child.kind === "fragment")
    return child.children.every((item) => isHtmlWhitespaceChild(item) || isTableColumnOutput(item));

  return false;
}

function isTableCellOutput(child: CanonicalChild): boolean {
  if (isTableAuxiliaryElement(child)) return true;
  if (child.kind === "text") return isHtmlWhitespace(child.value);
  if (isTableOpaqueOutput(child)) return true;

  if (child.kind === "element")
    return child.namespace === "html" && new Set(["td", "th"]).has(child.tag.toLowerCase());

  return false;
}

function isValidTableStructureChildren(
  name: string,
  children: readonly CanonicalChild[],
  impliedTbodyRanges: CanonicalElement["impliedTbodyRanges"],
  projectedChildrenSpan?: SourceSpan,
): boolean {
  const isWhitespace = (child: CanonicalChild): boolean =>
    child.kind === "text" && isHtmlWhitespace(child.value);

  if (name === "td" || name === "th" || name === "caption") return true;

  if (name === "col") return children.length === 0;

  if (name === "table") {
    const ranges = impliedTbodyRanges ?? [];
    const expectedRanges = staticTableRowRanges(children);

    if (
      ranges.length !== expectedRanges.length ||
      ranges.some(
        (range, index) =>
          range.start !== expectedRanges[index]?.start || range.end !== expectedRanges[index]?.end,
      )
    )
      return false;

    let phase = 0;
    let hasCaption = false;
    let hasHead = false;
    let hasFoot = false;
    let rangeIndex = 0;

    for (let index = 0; index < children.length;) {
      const range = ranges[rangeIndex];

      if (range?.start === index) {
        if (phase > 3) return false;

        phase = 3;
        rangeIndex++;
        index = range.end;

        continue;
      }

      const child = children[index]!;

      if (isWhitespace(child)) {
        index++;

        continue;
      }

      if (isTableAuxiliaryElement(child)) {
        index++;

        continue;
      }

      if (isTableRowPositionOutput(child, projectedChildrenSpan)) {
        if (phase > 3) return false;

        phase = 3;
        index++;

        continue;
      }

      if (child.kind !== "element" || child.namespace !== "html") return false;

      const tag = child.tag.toLowerCase();

      if (tag === "caption") {
        if (phase > 0 || hasCaption) return false;

        hasCaption = true;
        phase = 1;
      } else if (tag === "colgroup") {
        if (phase > 1) return false;

        phase = 1;
      } else if (tag === "thead") {
        if (phase > 2 || hasHead) return false;

        hasHead = true;
        phase = 2;
      } else if (tag === "tbody") {
        if (phase > 3) return false;

        phase = 3;
      } else if (tag === "tfoot") {
        if (phase > 3 || hasFoot) return false;

        hasFoot = true;
        phase = 4;
      } else return false;

      index++;
    }

    return rangeIndex === ranges.length;
  }

  if (name === "colgroup") return children.every(isTableColumnOutput);

  if (name === "tr") return children.every(isTableCellOutput);

  return children.every(
    (child) => isWhitespace(child) || isTableRowPositionOutput(child, projectedChildrenSpan),
  );
}

function flattenTableFragments(children: readonly CanonicalChild[]): CanonicalChild[] {
  return children.flatMap((child) =>
    child.kind === "fragment" ? flattenTableFragments(child.children) : [child],
  );
}

function staticTableRowRanges(
  children: readonly CanonicalChild[],
): readonly { readonly start: number; readonly end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  let runStart: number | undefined;

  const flush = (end: number): void => {
    if (runStart === undefined) return;

    ranges.push({ start: runStart, end });
    runStart = undefined;
  };

  // HTML parsing keeps leading table whitespace at table level and row-run whitespace inside tbody.
  for (let index = 0; index < children.length; index++) {
    const child = children[index]!;
    const isRow =
      child.kind === "element" && child.namespace === "html" && child.tag.toLowerCase() === "tr";

    if (isRow) {
      runStart ??= index;
    } else if (runStart !== undefined && isHtmlWhitespaceChild(child)) {
      continue;
    } else flush(index);
  }

  flush(children.length);
  return ranges;
}

function isHtmlWhitespaceChild(child: CanonicalChild): boolean {
  return child.kind === "text" && isHtmlWhitespace(child.value);
}

function lowerStaticTableRows(children: readonly CanonicalChild[]): {
  readonly children: readonly CanonicalChild[];
  readonly impliedTbodyRanges: readonly { readonly start: number; readonly end: number }[];
} {
  const flattened = flattenTableFragments(children);

  return { children: flattened, impliedTbodyRanges: staticTableRowRanges(flattened) };
}

function isScalarTextElement(
  name: string,
  namespace: NamespaceContext,
  attributes: readonly CanonicalAttribute[],
  children: readonly CanonicalChild[],
): boolean {
  if (namespace.namespace !== "html" || !["title", "style", "script", "textarea"].includes(name))
    return false;

  if (name === "script" && !isInertJsonScript(attributes)) return false;

  return children.every(isScalarContentChild);
}

function isInertJsonScript(attributes: readonly CanonicalAttribute[]): boolean {
  const types = attributes.filter((attribute) => attribute.name.toLowerCase() === "type");
  const type = types[0];

  return (
    types.length === 1 &&
    type?.kind === "static" &&
    typeof type.value === "string" &&
    type.value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "").toLowerCase() === "application/json"
  );
}

function isScalarContentChild(child: CanonicalChild): boolean {
  if (child.kind === "text" || child.kind === "dynamic-child") return true;

  return child.kind === "fragment" && child.children.every(isScalarContentChild);
}
