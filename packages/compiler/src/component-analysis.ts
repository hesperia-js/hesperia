import {
  isCanonicalChild,
  type CanonicalChild,
  type CanonicalElement,
  type CanonicalExpression,
  type CanonicalModule,
  type CanonicalStatement,
  type CanonicalStatementBlock,
  type SourceSpan,
} from "./ir.ts";

export type ComponentFactoryExpression =
  | Extract<CanonicalExpression, { kind: "arrow" }>
  | Extract<CanonicalExpression, { kind: "function-expression" }>;

export interface LocalNativeTableChildrenProjection {
  readonly componentBindingId: string;
  readonly childrenBindingId: string;
  readonly table: CanonicalElement;
  readonly projectedChildrenSpan: SourceSpan;
  readonly callSiteSpans: readonly SourceSpan[];
}

interface ResolvedReferenceUse {
  readonly value: Record<string, unknown>;
  readonly parent: Record<string, unknown> | undefined;
  readonly parentKey: string | undefined;
}

function resolvedReferenceUses(value: unknown, bindingId: string): ResolvedReferenceUse[] {
  const uses: ResolvedReferenceUse[] = [];
  const visited = new WeakSet<object>();

  const visit = (current: unknown, parent?: Record<string, unknown>, parentKey?: string): void => {
    if (Array.isArray(current)) {
      for (const item of current) visit(item, parent, parentKey);

      return;
    }

    if (typeof current !== "object" || current === null || visited.has(current)) return;

    visited.add(current);

    const record = current as Record<string, unknown>;

    if (record.referenceId === bindingId) uses.push({ value: record, parent, parentKey });

    for (const [key, child] of Object.entries(record)) visit(child, record, key);
  };

  visit(value);

  return uses;
}

function isDirectComponentUse(use: ResolvedReferenceUse): use is ResolvedReferenceUse & {
  readonly parent: Record<string, unknown>;
} {
  return (
    use.value.kind === "identifier" &&
    use.parent?.kind === "component" &&
    use.parentKey === "reference" &&
    use.parent.reference === use.value
  );
}

function hasUnqualifiedChildrenProp(component: Record<string, unknown>): boolean {
  const props = component.props;

  if (!Array.isArray(props)) return true;

  let childrenCount = 0;

  for (const raw of props) {
    if (typeof raw !== "object" || raw === null) return true;

    const prop = raw as Record<string, unknown>;

    if (prop.kind === "children") childrenCount++;

    if ((prop.kind === "value" || prop.kind === "rendered") && prop.name === "children")
      return true;
  }

  return childrenCount > 1;
}

function isPropsChildrenCall(expression: CanonicalExpression, propsBindingId: string): boolean {
  if (expression.kind !== "call" || expression.optional || expression.arguments.length !== 0)
    return false;

  const callee = expression.callee;

  return (
    callee.kind === "member" &&
    !callee.computed &&
    !callee.optional &&
    callee.object.kind === "identifier" &&
    callee.object.referenceId === propsBindingId &&
    callee.property.kind === "identifier" &&
    callee.property.name === "children"
  );
}

function propsReadsAreDirectAccessors(
  value: unknown,
  propsBindingId: string,
  allowedNames: ReadonlySet<string>,
): boolean {
  const visited = new WeakSet<object>();

  const visit = (
    current: unknown,
    parent?: Record<string, unknown>,
    parentKey?: string,
    grandparent?: Record<string, unknown>,
  ): boolean => {
    if (Array.isArray(current))
      return current.every((item) => visit(item, parent, parentKey, grandparent));

    if (typeof current !== "object" || current === null || visited.has(current)) return true;

    visited.add(current);

    const record = current as Record<string, unknown>;

    if (record.kind === "identifier" && record.referenceId === propsBindingId) {
      const member = parent;
      const call = grandparent;
      const property = member?.property;

      if (
        parentKey !== "object" ||
        member?.kind !== "member" ||
        member.object !== record ||
        member.computed !== false ||
        member.optional !== false ||
        call?.kind !== "call" ||
        call.callee !== member ||
        call.optional !== false ||
        !Array.isArray(call.arguments) ||
        call.arguments.length !== 0 ||
        typeof property !== "object" ||
        property === null ||
        (property as Record<string, unknown>).kind !== "identifier" ||
        typeof (property as Record<string, unknown>).name !== "string" ||
        !allowedNames.has((property as Record<string, unknown>).name as string)
      )
        return false;
    }

    for (const [key, child] of Object.entries(record))
      if (!visit(child, record, key, parent)) return false;

    return true;
  };

  return visit(value);
}

/**
 * Prove a private local component forwards its exact children result into one
 * table root. Every component reference must be a direct resolved JSX use;
 * aliases, exports, writes, and alternate bodies remain unproved.
 */
export function localNativeTableChildrenProjections(
  module: CanonicalModule,
): ReadonlyMap<string, LocalNativeTableChildrenProjection> {
  const projections = new Map<string, LocalNativeTableChildrenProjection>();

  for (const statement of module.body) {
    if (
      statement.kind !== "function" ||
      !statement.bindingId ||
      statement.async ||
      statement.generator
    )
      continue;

    const parameter = statement.parameters[0];

    if (
      statement.parameters.length !== 1 ||
      parameter?.kind !== "identifier" ||
      !parameter.bindingId ||
      statement.body.kind !== "block"
    )
      continue;

    const body = statement.body.body;
    const returned = body.at(-1);
    const declaration = body.at(-2);

    if (
      returned?.kind !== "return" ||
      !returned.argument ||
      !isCanonicalChild(returned.argument) ||
      returned.argument.kind !== "element" ||
      returned.argument.namespace !== "html" ||
      returned.argument.tag.toLowerCase() !== "table" ||
      declaration?.kind !== "variable" ||
      declaration.declarationKind !== "const" ||
      declaration.declarations.length !== 1
    )
      continue;

    const binding = declaration.declarations[0];

    if (
      !binding ||
      binding.pattern.kind !== "identifier" ||
      !binding.pattern.bindingId ||
      !binding.initializer ||
      isCanonicalChild(binding.initializer) ||
      !isPropsChildrenCall(binding.initializer, parameter.bindingId)
    )
      continue;

    const childrenBindingId = binding.pattern.bindingId;

    if (
      body
        .slice(0, -2)
        .some(
          (item) =>
            item.kind !== "expression" ||
            item.expression.kind !== "call" ||
            item.expression.optional ||
            item.expression.arguments.length !== 0 ||
            item.expression.callee.kind !== "identifier",
        )
    )
      continue;

    if (
      !propsReadsAreDirectAccessors(
        returned.argument,
        parameter.bindingId,
        new Set(["id", "countId"]),
      )
    )
      continue;

    const projectedChildren = returned.argument.children.filter(
      (child) =>
        child.kind === "dynamic-child" &&
        child.expression.kind === "identifier" &&
        child.expression.referenceId === childrenBindingId,
    );

    if (
      projectedChildren.length !== 1 ||
      resolvedReferenceUses(returned.argument, childrenBindingId).length !== 1
    )
      continue;

    const references = resolvedReferenceUses(module, statement.bindingId);

    if (
      references.length === 0 ||
      references.some((use) => !isDirectComponentUse(use) || hasUnqualifiedChildrenProp(use.parent))
    )
      continue;

    const callSiteSpans: SourceSpan[] = [];
    let hasCompleteCallSiteSpans = true;

    for (const use of references) {
      const useParent = use.parent;
      const useSpan = useParent?.span;

      if (
        useParent?.kind !== "component" ||
        typeof useSpan !== "object" ||
        useSpan === null ||
        typeof (useSpan as Record<string, unknown>).start !== "number" ||
        typeof (useSpan as Record<string, unknown>).end !== "number"
      ) {
        hasCompleteCallSiteSpans = false;

        break;
      }

      callSiteSpans.push(useSpan as SourceSpan);
    }

    if (!hasCompleteCallSiteSpans || callSiteSpans.length !== references.length) continue;

    projections.set(statement.bindingId, {
      componentBindingId: statement.bindingId,
      childrenBindingId,
      table: returned.argument,
      projectedChildrenSpan: projectedChildren[0]!.span,
      callSiteSpans,
    });
  }

  return projections;
}

/** Return only const JSX values consumed once as their own rendered child. */
export function localSingleUseRenderedChildBindings(
  module: CanonicalModule,
): ReadonlyMap<string, CanonicalChild> {
  const declarations = new Map<string, CanonicalChild>();
  const visited = new WeakSet<object>();

  const visit = (current: unknown): void => {
    if (Array.isArray(current)) {
      for (const item of current) visit(item);

      return;
    }

    if (typeof current !== "object" || current === null || visited.has(current)) return;

    visited.add(current);

    const record = current as Record<string, unknown>;

    if (
      record.kind === "variable" &&
      record.declarationKind === "const" &&
      Array.isArray(record.declarations)
    )
      for (const raw of record.declarations) {
        if (typeof raw !== "object" || raw === null) continue;

        const declaration = raw as Record<string, unknown>;
        const pattern = declaration.pattern;
        const initializer = declaration.initializer;

        if (
          typeof pattern === "object" &&
          pattern !== null &&
          (pattern as Record<string, unknown>).kind === "identifier" &&
          typeof (pattern as Record<string, unknown>).bindingId === "string" &&
          typeof initializer === "object" &&
          initializer !== null &&
          isCanonicalChild(initializer as CanonicalChild)
        )
          declarations.set(
            (pattern as Record<string, unknown>).bindingId as string,
            initializer as CanonicalChild,
          );
      }

    for (const child of Object.values(record)) visit(child);
  };

  visit(module.body);

  const bindings = new Map<string, CanonicalChild>();

  for (const [bindingId, child] of declarations) {
    const uses = resolvedReferenceUses(module.body, bindingId);
    const use = uses[0];

    if (
      uses.length === 1 &&
      use?.value.kind === "identifier" &&
      use.parent?.kind === "dynamic-child" &&
      use.parentKey === "expression" &&
      use.parent.expression === use.value
    )
      bindings.set(bindingId, child);
  }

  return bindings;
}

/** Whether a resolved function body produces a native render value. */
export function isComponentBody(block: CanonicalStatementBlock, trusted = false): boolean {
  return trusted || hasRenderedReturn(block.body, new Set<string>());
}

function hasRenderedReturn(
  statements: readonly CanonicalStatement[],
  renderedBindings: Set<string>,
): boolean {
  for (const statement of statements) {
    if (statement.kind === "switch") {
      for (const branch of statement.cases) {
        const branchBindings = new Set(renderedBindings);

        if (hasRenderedReturn(branch.consequent, branchBindings)) return true;

        for (const id of branchBindings) renderedBindings.add(id);
      }

      continue;
    }

    if (statement.kind === "try") {
      for (const block of [statement.body, statement.handler?.body, statement.finalizer]) {
        if (!block) continue;

        const blockBindings = new Set(renderedBindings);

        if (hasRenderedReturn(block.body, blockBindings)) return true;

        for (const id of blockBindings) renderedBindings.add(id);
      }

      continue;
    }

    if (statement.kind === "variable") {
      for (const declaration of statement.declarations) {
        if (declaration.pattern.kind !== "identifier" || !declaration.pattern.bindingId) continue;

        if (declaration.initializer && isCanonicalChild(declaration.initializer))
          renderedBindings.add(declaration.pattern.bindingId);
        else if (
          declaration.initializer?.kind === "identifier" &&
          declaration.initializer.referenceId !== undefined &&
          renderedBindings.has(declaration.initializer.referenceId)
        )
          renderedBindings.add(declaration.pattern.bindingId);
      }

      continue;
    }

    if (statement.kind === "return") {
      if (statement.argument === null) continue;

      if (isCanonicalChild(statement.argument)) return true;

      if (
        statement.argument.kind === "identifier" &&
        statement.argument.referenceId !== undefined &&
        renderedBindings.has(statement.argument.referenceId)
      )
        return true;

      continue;
    }

    if (statement.kind === "if") {
      const consequentBindings = new Set(renderedBindings);

      if (hasRenderedReturn([statement.consequent], consequentBindings)) return true;

      for (const id of consequentBindings) renderedBindings.add(id);

      if (statement.alternate) {
        const alternateBindings = new Set(renderedBindings);

        if (hasRenderedReturn([statement.alternate], alternateBindings)) return true;

        for (const id of alternateBindings) renderedBindings.add(id);
      }

      continue;
    }

    if (statement.kind === "block") {
      const blockBindings = new Set(renderedBindings);

      if (hasRenderedReturn(statement.body, blockBindings)) return true;

      for (const id of blockBindings) renderedBindings.add(id);
    }

    if (
      statement.kind === "for" ||
      statement.kind === "for-of" ||
      statement.kind === "for-in" ||
      statement.kind === "while" ||
      statement.kind === "do-while" ||
      statement.kind === "labeled"
    ) {
      const bodyBindings = new Set(renderedBindings);

      if (hasRenderedReturn([statement.body], bodyBindings)) return true;

      for (const id of bodyBindings) renderedBindings.add(id);
    }
  }

  return false;
}

/** Whether a resolved arrow expression is a component factory. */
export function isComponentArrow(
  expression: CanonicalExpression,
): expression is Extract<CanonicalExpression, { kind: "arrow" }> {
  if (expression.kind !== "arrow") return false;

  if (expression.component === true || expression.props !== undefined) return true;

  if (isCanonicalChild(expression.body)) return true;

  return expression.body.kind === "block" && isComponentBody(expression.body);
}

/** Whether a resolved function expression is a component factory. */
export function isComponentFunctionExpression(
  expression: CanonicalExpression,
): expression is Extract<CanonicalExpression, { kind: "function-expression" }> {
  return (
    expression.kind === "function-expression" &&
    !expression.generator &&
    (expression.component === true ||
      expression.props !== undefined ||
      isComponentBody(expression.body))
  );
}

/** Return the component factory that supplies an expression's final value. */
export function componentFactoryExpression(
  expression: CanonicalExpression,
): ComponentFactoryExpression | undefined {
  while (expression.kind === "sequence") {
    const final = expression.expressions.at(-1);

    if (!final) return;

    expression = final;
  }

  if (isComponentArrow(expression) || isComponentFunctionExpression(expression)) return expression;
}

/** Whether a source file is a conventional browser component entry. */
export function isConventionalComponentFilename(filename: string): boolean {
  const normalized = filename.replaceAll("\\", "/").toLowerCase();

  return (
    normalized === "app.tsx" ||
    /(?:^|\/)(?:\+page|\+layout|\+loading|\+error|\+not-found)\.tsx$/u.test(normalized)
  );
}
