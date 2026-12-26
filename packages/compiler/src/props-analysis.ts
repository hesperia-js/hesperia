import {
  SignatureKind,
  SymbolFlags,
  TypeFlags,
  type Project,
  type Symbol,
  type Type,
} from "typescript/unstable/async";
import {
  isArrowFunction,
  isFunctionDeclaration,
  isFunctionExpression,
  isIdentifier,
  NodeFlags,
  SyntaxKind,
  type FunctionLikeDeclaration,
  type Node,
  type ParameterDeclaration,
  type SourceFile,
  type TypeReferenceNode,
} from "typescript/unstable/ast";
import { skipOuterExpressions } from "typescript/unstable/ast/is";
import type { PropSchema } from "hesperia/runtime";
import type {
  CanonicalChild,
  CanonicalComponentProp,
  CanonicalModule,
  CompilerDiagnostic,
} from "./ir.ts";
import { checkedDataEncoding } from "./checked-emission.ts";
import { readNativeDefaultPageParameter } from "./route-load-analysis.ts";
import {
  captureStructuralEvidence,
  retainComponentPropsTypeEvidence,
  type CheckedTypeEvidence,
  type ComponentPropTypeEvidence,
} from "./typing-inputs.ts";
import {
  retainNativeStateValueQueries,
  type NativeStateQueryCapture,
  type NativeStateValueQuery,
} from "./compatible-state-sites.ts";

/** Prop metadata for one authored component parameter. */
export interface ComponentPropsMetadata {
  /** Authored start of the first component parameter. */
  readonly parameterStart: number;
  /** Authored end of the first component parameter. */
  readonly parameterEnd: number;
  /** Runtime schema keyed by the declared prop name. */
  readonly props: Readonly<Record<string, PropSchema>>;
}

/** Native-checker results keyed by the authored first-parameter start offset. */
export interface ComponentPropsAnalysis {
  /** String keys keep the result serializable across compiler stages. */
  readonly byParameterStart: Readonly<Record<string, ComponentPropsMetadata>>;
  /** Unsupported branded prop types fail closed before generation. */
  readonly diagnostics: readonly CompilerDiagnostic[];
}

type RenderedProp = Extract<CanonicalComponentProp, { kind: "rendered" }>;
type RenderedComponent = Extract<CanonicalChild, { kind: "component" | "await-child" }>;
type CheckOrdinaryPageParameter = (parameter: Node) => Promise<boolean>;

const checkedRenderedProps = new WeakMap<
  ComponentPropsAnalysis,
  {
    readonly module: CanonicalModule;
    readonly encoding: string;
    readonly props: ReadonlySet<RenderedProp>;
  }
>();
const renderedPropMessage =
  "A JSX-valued component prop requires a checked ordinary Component.Props contract.";

/** @internal Identify the pending diagnostic marker; this check never grants admission. */
export function isPendingRenderedPropDiagnostic(diagnostic: CompilerDiagnostic): boolean {
  return diagnostic.code === "HES-EXPRESSION" && diagnostic.message === renderedPropMessage;
}

/**
 * @internal Diagnose retained JSX inputs without an unchanged native-issued contract.
 * Copied plain prop metadata cannot discharge a diagnostic.
 * @param analysis Prop analysis issued while checking the exact native Project.
 * @param module Original canonical graph supplied to that analysis.
 * @param mapOffset Converts canonical attribute offsets to the diagnostic source view.
 * @returns Blocking diagnostics for inputs outside the retained native association.
 */
export function unprovedRenderedPropDiagnostics(
  analysis: ComponentPropsAnalysis | undefined,
  module: CanonicalModule,
  mapOffset: (offset: number) => number = (offset) => offset,
): readonly CompilerDiagnostic[] {
  const checked = analysis && checkedRenderedProps.get(analysis);
  const admitted =
    checked?.module === module && checked.encoding === checkedDataEncoding(module, true)
      ? checked.props
      : undefined;

  return renderedPropCandidates(module).flatMap(({ prop }) =>
    admitted?.has(prop)
      ? []
      : [
          {
            code: "HES-EXPRESSION",
            severity: "error" as const,
            message: renderedPropMessage,
            span: { start: mapOffset(prop.span.start), end: mapOffset(prop.span.end) },
          },
        ],
  );
}

function renderedPropCandidates(
  module: CanonicalModule,
): readonly { readonly component: RenderedComponent; readonly prop: RenderedProp }[] {
  const candidates: { component: RenderedComponent; prop: RenderedProp }[] = [];
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);

    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }

    const record = value as Record<string, unknown>;

    if (
      (record.kind === "component" || record.kind === "await-child") &&
      Array.isArray(record.props)
    ) {
      const component = value as RenderedComponent;

      for (const prop of component.props)
        if (prop.kind === "rendered") candidates.push({ component, prop });
    }

    for (const child of Object.values(record)) visit(child);
  };

  visit(module);
  return candidates;
}

interface NamedDeclarationNode extends Node {
  readonly name?: Node;
  readonly type?: Node;
}

interface ComputedNameNode extends Node {
  readonly expression?: Node;
}

interface ImportTypeNode extends Node {
  readonly typeArguments?: readonly Node[];
  readonly argument?: Node;
  readonly qualifier?: Node;
}

interface CallExpressionNode extends Node {
  readonly expression?: Node;
  readonly arguments?: readonly Node[];
}

interface PropertyAccessNode extends Node {
  readonly expression?: Node;
  readonly name?: Node;
}

interface StateReceiverDeclaration extends Node {
  readonly initializer?: Node;
}

interface ImportDeclarationNode extends Node {
  readonly moduleSpecifier?: Node;
  readonly importClause?: Node;
}

interface ImportClauseNode extends Node {
  readonly phaseModifier?: SyntaxKind;
  readonly name?: Node;
  readonly namedBindings?: Node;
}

interface NamedBindingsNode extends Node {
  readonly name?: Node;
  readonly elements?: readonly Node[];
}

interface ImportSpecifierNode extends Node {
  readonly isTypeOnly?: boolean;
  readonly propertyName?: Node;
  readonly name?: Node;
}

/** @internal Reuse JSX prop brand identities within one native checking project. */
export function createTrustedPropsBrandReader(project: Project) {
  let trusted: Awaited<ReturnType<typeof findTrustedBrands>> | undefined;

  return async () => (trusted ??= await findTrustedBrands(project));
}

/**
 * Recover runtime prop contracts from the native TypeScript checker.
 *
 * Syntax traversal stays local and deterministic. Semantic requests then run
 * sequentially in source order, and the result retains only plain data for
 * emission after the project snapshot is disposed.
 *
 * @param project Native TypeScript project from an open checking session.
 * @param filename Absolute authored source filename in that project.
 * @param mapOffset Converts checking-view offsets back to authored source offsets.
 * @param captureType Optional structural type reader owned by this checking session.
 * @param rendered Exact canonical input and checking view for named JSX prop admission.
 * @param ordinaryPageActive Live owner of a request Page view that scopes loaders to its default.
 * @param readTrustedBrands Optional brand reader bound to the same checking project.
 * @returns A promise for serializable prop metadata and diagnostics. Native checker failures reject
 * the promise and must be followed by disposal of the owning checking session.
 */
export async function analyzeComponentProps(
  project: Project,
  filename: string,
  mapOffset: (offset: number) => number = (offset) => offset,
  captureType?: (type: Type) => Promise<CheckedTypeEvidence>,
  rendered?: {
    readonly module: CanonicalModule;
    readonly mapOffset: (offset: number) => number;
    readonly checkingSource: string;
    readonly pageLoaderParameterStart?: number;
    readonly configuredPageParameter?: Node;
  },
  ordinaryPageActive?: () => boolean,
  readTrustedBrands = () => findTrustedBrands(project),
): Promise<ComponentPropsAnalysis> {
  const source = await project.program.getSourceFile(filename);

  if (!source) return { byParameterStart: {}, diagnostics: [] };

  const functions: FunctionLikeDeclaration[] = [];

  const collectFunctions = (node: Node): void => {
    // Overload signatures participate in checking. Only the implementation receives runtime props.
    if (
      (isFunctionDeclaration(node) && node.body !== undefined) ||
      isFunctionExpression(node) ||
      isArrowFunction(node)
    )
      functions.push(node);

    node.forEachChild(collectFunctions);
  };

  collectFunctions(source);

  const byParameterStart: Record<string, ComponentPropsMetadata> = {};
  const typeEvidenceByParameterStart: Record<string, ComponentPropTypeEvidence> =
    Object.create(null);
  const diagnostics: CompilerDiagnostic[] = [];
  const trusted = await readTrustedBrands();
  let ordinaryDefault: ReturnType<typeof readNativeDefaultPageParameter> | undefined;
  const checkOrdinaryPageParameter: CheckOrdinaryPageParameter | undefined = ordinaryPageActive
    ? async (parameter) => {
        if (
          !ordinaryPageActive() ||
          source.text !== rendered?.checkingSource ||
          rendered.pageLoaderParameterStart === undefined ||
          mapOffset(parameter.getStart(source)) !== rendered.pageLoaderParameterStart
        )
          return false;

        if (rendered.configuredPageParameter) return parameter === rendered.configuredPageParameter;

        ordinaryDefault ??= readNativeDefaultPageParameter(
          project,
          source,
          ordinaryPageActive,
          "implementation",
        );
        const bound = await ordinaryDefault;

        return ordinaryPageActive() && bound.kind === "bound" && bound.parameter === parameter;
      }
    : undefined;

  for (const functionNode of functions)
    await analyzeFunction(
      functionNode,
      source,
      project,
      trusted,
      byParameterStart,
      typeEvidenceByParameterStart,
      captureType,
      diagnostics,
      mapOffset,
      checkOrdinaryPageParameter,
    );

  const result = { byParameterStart, diagnostics };
  const encoding =
    rendered && renderedPropCandidates(rendered.module).length
      ? checkedDataEncoding(rendered.module, true)
      : undefined;

  if (rendered && encoding !== undefined && source.text === rendered.checkingSource) {
    const props = await admitRenderedProps(
      project,
      source,
      trusted,
      rendered.module,
      mapOffset,
      rendered.mapOffset,
    );

    if (encoding === checkedDataEncoding(rendered.module, true))
      checkedRenderedProps.set(result, { module: rendered.module, encoding, props });
  }

  if (captureType) {
    retainComponentPropsTypeEvidence(result, {
      byParameterStart: typeEvidenceByParameterStart,
    });
    let stateQueries: NativeStateQueryCapture;

    try {
      stateQueries = await captureStateValueQueries(project, source);
    } catch {
      stateQueries = { source, sourceText: source.text, queries: [], complete: false };
    }

    retainNativeStateValueQueries(result, stateQueries);
  }

  return result;
}

async function admitRenderedProps(
  project: Project,
  source: SourceFile,
  trusted: { readonly component: ReadonlySet<number>; readonly helperSource?: SourceFile },
  module: CanonicalModule,
  checkingOffset: (offset: number) => number,
  canonicalOffset: (offset: number) => number,
): Promise<ReadonlySet<RenderedProp>> {
  const admitted = new Set<RenderedProp>();

  if (!trusted.helperSource) return admitted;
  const calls = new Map<number, CallExpressionNode[]>();
  const visit = (node: Node): void => {
    if (node.kind === SyntaxKind.CallExpression) {
      const call = node as CallExpressionNode;

      if (call.expression?.getText(source) === "__hesperia_component") {
        const start = checkingOffset(call.getStart(source));

        calls.set(start, [...(calls.get(start) ?? []), call]);
      }
    }

    node.forEachChild(visit);
  };

  visit(source);

  for (const { component, prop } of renderedPropCandidates(module)) {
    if (prop.name === "bind" || prop.name === "key") continue;
    const matches = calls.get(canonicalOffset(component.span.start));

    if (matches?.length !== 1) continue;
    const call = matches[0]!;
    const reference = call.arguments?.[0];
    const inputs = call.arguments?.[1];

    if (
      !reference ||
      !inputs ||
      inputs.kind !== SyntaxKind.ObjectLiteralExpression ||
      checkingOffset(reference.getStart(source)) !== canonicalOffset(component.reference.span.start)
    )
      continue;

    const helper = call.expression && (await project.checker.getSymbolAtLocation(call.expression));

    if (!helper || helper.declarations.length === 0) continue;
    let trustedHelper = true;

    for (const handle of helper.declarations) {
      const declaration = await handle.resolve(project);

      if (!declaration || declaration.getSourceFile() !== trusted.helperSource)
        trustedHelper = false;
    }

    if (!trustedHelper) continue;
    const target = await project.checker.getTypeAtLocation(reference);

    if (!target) continue;
    const signatures = await project.checker.getSignaturesOfType(target, SignatureKind.Call);

    if (signatures.length !== 1) continue;
    const parameter = (await signatures[0]!.getParameters())[0];
    const mapped = parameter && (await project.checker.getTypeOfSymbol(parameter));
    const brand = mapped && (await findBrandProperty(project, mapped, trusted.component));
    const branded = brand && (await project.checker.getTypeOfSymbol(brand));
    const raw = branded && (await project.checker.getNonNullableType(branded));
    const member = raw && (await project.checker.getPropertyOfType(raw, prop.name));
    const expected = member && (await project.checker.getTypeOfSymbol(member));

    if (!expected || (await isCallable(project, expected))) continue;
    const properties = (inputs as Node & { readonly properties: readonly Node[] }).properties;
    const matching = properties.filter((property) => {
      if (
        property.kind !== SyntaxKind.PropertyAssignment ||
        checkingOffset(property.getStart(source)) !== canonicalOffset(prop.span.start)
      )
        return false;

      const name = (property as NamedDeclarationNode).name;

      if (!name || name.kind !== SyntaxKind.StringLiteral) return false;
      return (name as Node & { readonly text: string }).text === prop.name;
    });

    if (matching.length !== 1) continue;
    const initializer = (matching[0] as Node & { readonly initializer: Node }).initializer;

    if (checkingOffset(initializer.getStart(source)) !== canonicalOffset(prop.child.span.start))
      continue;

    const incoming = await project.checker.getTypeAtLocation(initializer);

    if (!incoming || incoming.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Never))
      continue;

    if (await project.checker.isTypeAssignableTo(incoming, expected)) admitted.add(prop);
  }

  return admitted;
}

async function captureStateValueQueries(
  project: Project,
  source: SourceFile,
): Promise<NativeStateQueryCapture> {
  const sourceText = source.text;
  const targets = await trustedStateFactorySymbols(project, source);
  const queries: NativeStateValueQuery[] = [];
  let complete = targets.complete;

  const visit = async (node: Node, enclosingFunction?: Node): Promise<void> => {
    const owner = isFunctionLike(node) ? node : enclosingFunction;

    if (node.kind === SyntaxKind.CallExpression && owner) {
      const call = node as CallExpressionNode;
      const callee = call.expression;
      const arguments_ = call.arguments;

      if (callee && arguments_ && (await isTrustedStateCall(project, callee, source, targets))) {
        queries.push({
          source,
          sourceText,
          owner,
          call,
          callee,
          arguments: arguments_,
          factoryVerified: true,
          valueType: await stateAccessorValueType(project, call),
        });
      }
    }

    const children: Node[] = [];

    node.forEachChild(
      (child) => {
        children.push(child);
      },
      (nodes) => {
        children.push(...nodes);
      },
    );
    for (const child of children) await visit(child, owner);
  };

  await visit(source);

  return { source, sourceText, queries, complete };
}

function isFunctionLike(node: Node): boolean {
  return (
    node.kind === SyntaxKind.FunctionDeclaration ||
    node.kind === SyntaxKind.FunctionExpression ||
    node.kind === SyntaxKind.ArrowFunction
  );
}

interface TrustedStateFactorySymbols {
  readonly direct: ReadonlySet<number>;
  readonly clientMembers: ReadonlyMap<number, number>;
  readonly complete: boolean;
}

async function trustedStateFactorySymbols(
  project: Project,
  source: SourceFile,
): Promise<TrustedStateFactorySymbols> {
  const direct = new Set<number>();
  const clientMembers = new Map<number, number>();
  let complete = true;

  const addStateMember = async (local: Node | undefined): Promise<void> => {
    if (!local) {
      complete = false;
      return;
    }

    try {
      const receiver = await project.checker.getSymbolAtLocation(local);
      const type = await project.checker.getTypeAtLocation(local);

      if (!receiver || !type) {
        complete = false;
        return;
      }

      const members = (await project.checker.getPropertiesOfType(type)).filter(
        (property) => property.name === "state",
      );

      if (members.length !== 1) {
        complete = false;
        return;
      }

      clientMembers.set(receiver.id, members[0]!.id);
    } catch {
      // Missing or unsupported checker symbols leave the query unavailable.
      complete = false;
    }
  };

  for (const statement of source.statements ?? []) {
    if (statement.kind !== SyntaxKind.ImportDeclaration) continue;

    const declaration = statement as ImportDeclarationNode;
    const specifierText = declaration.moduleSpecifier?.getText(source);
    const moduleName = specifierText?.slice(1, -1);

    if (moduleName !== "hesperia" && moduleName !== "hesperia/client") continue;

    const clause = declaration.importClause as ImportClauseNode | undefined;

    if (clause?.phaseModifier === SyntaxKind.TypeKeyword) continue;

    const namedBindings = clause?.namedBindings as NamedBindingsNode | undefined;

    if (moduleName === "hesperia/client" && namedBindings?.kind === SyntaxKind.NamespaceImport)
      await addStateMember(namedBindings.name);

    if (moduleName === "hesperia/client" && clause?.name) await addStateMember(clause.name);

    if (namedBindings?.kind !== SyntaxKind.NamedImports) continue;

    for (const rawSpecifier of namedBindings.elements ?? []) {
      const imported = rawSpecifier as ImportSpecifierNode;
      const local = imported.name;
      const importedName = imported.propertyName?.getText(source) ?? local?.getText(source);

      if (imported.isTypeOnly || !local || !importedName) continue;

      if (moduleName === "hesperia/client" && importedName === "state") {
        try {
          const symbol = await project.checker.getSymbolAtLocation(local);
          const target =
            symbol && symbol.flags & SymbolFlags.Alias
              ? await project.checker.getAliasedSymbol(symbol)
              : symbol;

          if (target) direct.add(target.id);
          else complete = false;
        } catch {
          // The unresolved import cannot establish a state factory identity.
          complete = false;
        }
      }

      if (importedName === "client") await addStateMember(local);
    }
  }

  return { direct, clientMembers, complete };
}

async function isTrustedStateCall(
  project: Project,
  callee: Node,
  source: SourceFile,
  targets: TrustedStateFactorySymbols,
): Promise<boolean> {
  try {
    if (callee.kind === SyntaxKind.Identifier) {
      const symbol = await project.checker.getSymbolAtLocation(callee);
      const target =
        symbol && symbol.flags & SymbolFlags.Alias
          ? await project.checker.getAliasedSymbol(symbol)
          : symbol;

      return target !== undefined && targets.direct.has(target.id);
    }

    if (callee.kind === SyntaxKind.PropertyAccessExpression) {
      const { expression, name } = callee as PropertyAccessNode;

      if (!expression || !name || name.getText(source) !== "state") return false;

      const member = await importedStateMember(project, source, targets.clientMembers, expression);

      if (member === undefined) return false;

      return (await project.checker.getSymbolAtLocation(name))?.id === member;
    }
  } catch {
    return false;
  }

  return false;
}

async function importedStateMember(
  project: Project,
  source: SourceFile,
  importedMembers: ReadonlyMap<number, number>,
  receiver: Node,
): Promise<number | undefined> {
  const visited = new Set<number>();
  let expression: Node | undefined = skipOuterExpressions(receiver);

  while (expression?.kind === SyntaxKind.Identifier) {
    const symbol: Symbol | undefined = await project.checker.getSymbolAtLocation(expression);

    if (!symbol || visited.has(symbol.id)) return undefined;

    const member = importedMembers.get(symbol.id);

    if (member !== undefined) return member;
    if (symbol.declarations.length !== 1) return undefined;

    visited.add(symbol.id);

    const declaration: StateReceiverDeclaration | undefined =
      await symbol.declarations[0]!.resolve(project);

    if (
      declaration?.kind !== SyntaxKind.VariableDeclaration ||
      declaration.getSourceFile() !== source ||
      declaration.parent.kind !== SyntaxKind.VariableDeclarationList ||
      !(declaration.parent.flags & NodeFlags.Const)
    )
      return undefined;

    expression = declaration.initializer && skipOuterExpressions(declaration.initializer);
  }
}

async function stateAccessorValueType(
  project: Project,
  call: CallExpressionNode,
): Promise<CheckedTypeEvidence> {
  try {
    const factorySignature = await project.checker.getResolvedSignature(call);
    const stateType = factorySignature
      ? await project.checker.getReturnTypeOfSignature(factorySignature)
      : undefined;

    if (!stateType) return { kind: "unproved", reason: "checker-error" };

    const accessors = await project.checker.getSignaturesOfType(stateType, SignatureKind.Call);

    if (accessors.length !== 1) return { kind: "unproved", reason: "unsupported-type" };

    const valueType = await project.checker.getReturnTypeOfSignature(accessors[0]!);

    return valueType
      ? await captureStructuralEvidence(project, valueType)
      : { kind: "unproved", reason: "checker-error" };
  } catch {
    return { kind: "unproved", reason: "checker-error" };
  }
}

async function analyzeFunction(
  functionNode: FunctionLikeDeclaration,
  source: SourceFile,
  project: Project,
  trusted: {
    readonly component: ReadonlySet<number>;
    readonly pageProps: ReadonlySet<number>;
    readonly staticPageProps: ReadonlySet<number>;
    readonly pageRouteDataSources: ReadonlySet<SourceFile>;
  },
  byParameterStart: Record<string, ComponentPropsMetadata>,
  typeEvidenceByParameterStart: Record<string, ComponentPropTypeEvidence>,
  captureType: ((type: Type) => Promise<CheckedTypeEvidence>) | undefined,
  diagnostics: CompilerDiagnostic[],
  mapOffset: (offset: number) => number,
  checkOrdinaryPageParameter: CheckOrdinaryPageParameter | undefined,
): Promise<void> {
  // TypeScript erases a leading `this` parameter before the runtime props are attached.
  const [first, second] = functionNode.parameters;
  const parameter =
    first && isIdentifier(first.name) && first.name.text === "this" ? second : first;

  if (!parameter) return;

  const mapped = await project.checker.getTypeAtLocation(parameter.type ?? parameter);

  if (!mapped) return;

  const staticPageBrand = await findBrandProperty(project, mapped, trusted.staticPageProps);
  const pageBrand = await findBrandProperty(project, mapped, trusted.pageProps);
  const brand = await findBrandProperty(project, mapped, trusted.component);

  if (!staticPageBrand && !pageBrand && !brand) {
    if (mapped.flags & TypeFlags.Never) {
      const input = await rejectedPageInput(parameter, project, trusted.pageRouteDataSources);

      if (input)
        await checkPageQuery(
          await project.checker.getPropertiesOfType(input),
          parameter,
          project,
          diagnostics,
          mapOffset,
        );
    }

    return;
  }

  if (staticPageBrand) {
    await analyzePageFunction(
      parameter,
      mapped,
      staticPageBrand,
      source,
      project,
      byParameterStart,
      typeEvidenceByParameterStart,
      captureType,
      diagnostics,
      mapOffset,
      trusted.pageRouteDataSources,
      true,
    );

    return;
  }

  if (pageBrand) {
    await analyzePageFunction(
      parameter,
      mapped,
      pageBrand,
      source,
      project,
      byParameterStart,
      typeEvidenceByParameterStart,
      captureType,
      diagnostics,
      mapOffset,
      trusted.pageRouteDataSources,
      false,
      checkOrdinaryPageParameter,
    );

    return;
  }

  if (!brand) return;

  const branded = await project.checker.getTypeOfSymbol(brand);
  const raw = branded ? await project.checker.getNonNullableType(branded) : undefined;

  if (!raw) {
    diagnostics.push(
      unsupported(parameter, mapOffset, "The component prop type could not be resolved."),
    );

    return;
  }

  const properties = await project.checker.getPropertiesOfType(raw);

  if (properties.length === 0 && !raw.isObjectType() && !raw.isTypeParameter()) {
    diagnostics.push(
      unsupported(parameter, mapOffset, "The component prop type could not be resolved."),
    );

    return;
  }

  if ((await project.checker.getIndexInfosOfType(raw)).length) {
    diagnostics.push(
      unsupported(
        parameter,
        mapOffset,
        "Component props must expose named properties so their runtime contract can be emitted.",
      ),
    );

    return;
  }

  const props: Record<string, PropSchema> = {};
  const mappedEvidence: Record<string, CheckedTypeEvidence> = Object.create(null);

  for (const property of properties) {
    const name = String(property.name);
    const type = await project.checker.getTypeOfSymbol(property);

    if (captureType)
      mappedEvidence[name] = type
        ? await captureType(type)
        : { kind: "unproved", reason: "checker-error" };

    Object.defineProperty(props, name, {
      configurable: true,
      enumerable: true,
      value: {
        kind:
          name === "bind"
            ? "binding"
            : type && (await isCallable(project, type))
              ? "callback"
              : "value",
        optional: Boolean(property.flags & SymbolFlags.Optional),
      },
      writable: true,
    });
  }

  const parameterStart = mapOffset(parameter.getStart(source));

  byParameterStart[String(parameterStart)] = {
    parameterStart,
    parameterEnd: mapOffset(parameter.end),
    props,
  };

  if (captureType)
    typeEvidenceByParameterStart[String(parameterStart)] = { mapped: mappedEvidence };
}

// Invalid Page.Props inputs reduce to never before the generated route wrappers
// can retain a brand. Recover the argument for diagnostics only.
async function rejectedPageInput(
  parameter: ParameterDeclaration,
  project: Project,
  sources: ReadonlySet<SourceFile>,
): Promise<Type | undefined> {
  let annotation: Node | undefined = parameter.type;

  while (annotation?.kind === SyntaxKind.ImportType) {
    const wrapper = annotation as ImportTypeNode;
    const source = annotation.getSourceFile();
    const name = wrapper.qualifier?.getText(source);

    if (
      wrapper.argument?.getText(source) !== '"hesperia/runtime"' ||
      (name !== "AtPageRoute" && name !== "AtStaticPageRoute")
    )
      return undefined;

    annotation = wrapper.typeArguments?.[0];
  }

  if (annotation?.kind !== SyntaxKind.TypeReference) return undefined;

  const reference = annotation as TypeReferenceNode;
  const input = reference.typeArguments?.[0];

  if (!input || reference.typeArguments?.length !== 1) return undefined;

  const symbol = await project.checker.getSymbolAtLocation(reference.typeName);

  if (!symbol) return undefined;

  const target =
    symbol.flags & SymbolFlags.Alias ? await project.checker.getAliasedSymbol(symbol) : symbol;

  if (target.declarations.length !== 1) return undefined;

  const declaration = await target.declarations[0]!.resolve(project);

  if (!declaration || declaration.kind !== SyntaxKind.TypeAliasDeclaration) return undefined;

  const source = declaration.getSourceFile();
  const namespace = declaration.parent.parent;

  if (
    !sources.has(source) ||
    (declaration as NamedDeclarationNode).name?.getText(source) !== "Props" ||
    declaration.parent.kind !== SyntaxKind.ModuleBlock ||
    namespace.kind !== SyntaxKind.ModuleDeclaration ||
    (namespace as NamedDeclarationNode).name?.getText(source) !== "Page"
  )
    return undefined;

  return project.checker.getTypeAtLocation(input);
}

async function checkPageQuery(
  authoredProperties: readonly Symbol[],
  parameter: ParameterDeclaration,
  project: Project,
  diagnostics: CompilerDiagnostic[],
  mapOffset: (offset: number) => number,
): Promise<boolean> {
  const authoredQuery = authoredProperties.find(
    (property) => String(property.name) === "queryParams",
  );

  if (authoredQuery) {
    const queryType = await project.checker.getTypeOfSymbol(authoredQuery);
    const query = queryType ? await project.checker.getNonNullableType(queryType) : undefined;

    if (!query) return false;

    for (const property of await project.checker.getPropertiesOfType(query)) {
      const type = await project.checker.getTypeOfSymbol(property);

      if (!type || !(await isStringOrUndefined(type))) {
        diagnostics.push(
          unsupported(
            parameter,
            mapOffset,
            `Page query parameter ${String(property.name)} must be string or optional string.`,
          ),
        );

        break;
      }
    }
  }

  return true;
}

async function analyzePageFunction(
  parameter: ParameterDeclaration,
  mapped: Type,
  pageBrand: Symbol,
  sourceFile: SourceFile,
  project: Project,
  byParameterStart: Record<string, ComponentPropsMetadata>,
  typeEvidenceByParameterStart: Record<string, ComponentPropTypeEvidence>,
  captureType: ((type: Type) => Promise<CheckedTypeEvidence>) | undefined,
  diagnostics: CompilerDiagnostic[],
  mapOffset: (offset: number) => number,
  pageRouteDataSources: ReadonlySet<SourceFile>,
  staticPage: boolean,
  checkOrdinaryPageParameter?: CheckOrdinaryPageParameter,
): Promise<void> {
  const authoredType = await project.checker.getTypeOfSymbol(pageBrand);
  const authored = authoredType
    ? await project.checker.getNonNullableType(authoredType)
    : undefined;

  if (!authored) {
    diagnostics.push(
      unsupported(parameter, mapOffset, "The page prop type could not be resolved."),
    );

    return;
  }

  const authoredProperties = await project.checker.getPropertiesOfType(authored);

  if (!(await checkPageQuery(authoredProperties, parameter, project, diagnostics, mapOffset)))
    return;

  if ((await project.checker.getIndexInfosOfType(authored)).length) {
    diagnostics.push(
      unsupported(
        parameter,
        mapOffset,
        "Page props must expose named properties so their runtime contract can be emitted.",
      ),
    );

    return;
  }

  const mappedProperties = await project.checker.getPropertiesOfType(mapped);
  const props: Record<string, PropSchema> = {};
  const mappedEvidence: Record<string, CheckedTypeEvidence> = Object.create(null);
  const authoredEvidence: Record<string, CheckedTypeEvidence> = Object.create(null);

  for (const property of mappedProperties) {
    const name = String(property.name);

    if (name.startsWith("__@")) continue;

    if (captureType) {
      const mappedType = await project.checker.getTypeOfSymbol(property);

      mappedEvidence[name] = mappedType
        ? await captureType(mappedType)
        : { kind: "unproved", reason: "checker-error" };
    }

    const hasFrameworkRouteData =
      name === "routeData" &&
      (await hasFrameworkRouteDataDeclaration(project, property, pageRouteDataSources));
    const frameworkRouteData =
      hasFrameworkRouteData &&
      (!checkOrdinaryPageParameter || (await checkOrdinaryPageParameter(parameter)));
    const authoredProperty = frameworkRouteData
      ? undefined
      : authoredProperties.find((candidate) => String(candidate.name) === name);

    if (hasFrameworkRouteData && !frameworkRouteData && !authoredProperty) {
      diagnostics.push(
        unsupported(
          parameter,
          mapOffset,
          "Framework route data requires the checked default Page parameter.",
        ),
      );
      return;
    }

    if (captureType && authoredProperty) {
      const authoredPropType = await project.checker.getTypeOfSymbol(authoredProperty);

      authoredEvidence[name] = authoredPropType
        ? await captureType(authoredPropType)
        : { kind: "unproved", reason: "checker-error" };
    }

    const plain =
      name === "params" ||
      name === "queryParams" ||
      frameworkRouteData ||
      (staticPage && name === "inputs");
    let callback = false;

    if (!plain && name !== "bind" && authoredProperty) {
      const authoredType = await project.checker.getTypeOfSymbol(authoredProperty);

      callback = Boolean(authoredType && (await isCallable(project, authoredType)));
    }

    Object.defineProperty(props, name, {
      configurable: true,
      enumerable: true,
      value: {
        kind: plain ? "plain" : name === "bind" ? "binding" : callback ? "callback" : "value",
        optional: authoredProperty
          ? Boolean(authoredProperty.flags & SymbolFlags.Optional)
          : name === "bind",
      },
      writable: true,
    });
  }

  const parameterStart = mapOffset(parameter.getStart(sourceFile));

  byParameterStart[String(parameterStart)] = {
    parameterStart,
    parameterEnd: mapOffset(parameter.end),
    props,
  };

  if (captureType)
    typeEvidenceByParameterStart[String(parameterStart)] = {
      mapped: mappedEvidence,
      ...(Object.keys(authoredEvidence).length ? { authored: authoredEvidence } : {}),
    };
}

async function hasFrameworkRouteDataDeclaration(
  project: Project,
  property: Symbol,
  pageSources: ReadonlySet<SourceFile>,
): Promise<boolean> {
  for (const handle of property.declarations) {
    const declaration = await handle.resolve(project);

    if (declaration?.kind !== SyntaxKind.PropertySignature) continue;

    const source = declaration.getSourceFile();

    if (!pageSources.has(source)) continue;

    const literal = declaration.parent;
    const conditional = literal.parent;
    const alias = conditional.parent as NamedDeclarationNode;

    if (
      literal.kind === SyntaxKind.TypeLiteral &&
      conditional.kind === SyntaxKind.ConditionalType &&
      alias.kind === SyntaxKind.TypeAliasDeclaration &&
      alias.name?.getText(source) === "PageRouteDataProps"
    )
      return true;
  }

  return false;
}

async function findBrandProperty(
  project: Project,
  mapped: Type,
  expected: ReadonlySet<number>,
): Promise<Symbol | undefined> {
  if (expected.size === 0) return undefined;

  for (const property of await project.checker.getPropertiesOfType(mapped)) {
    for (const handle of property.declarations) {
      const declaration = (await handle.resolve(project)) as NamedDeclarationNode | undefined;
      const name = declaration?.name as ComputedNameNode | undefined;

      if (!declaration || declaration.kind !== SyntaxKind.PropertySignature) continue;

      if (!name || name.kind !== SyntaxKind.ComputedPropertyName || !name.expression) continue;

      const brand = await project.checker.getSymbolAtLocation(name.expression);

      if (brand && expected.has(brand.id)) return property;
    }
  }

  return undefined;
}

async function findTrustedBrands(project: Project): Promise<{
  readonly component: ReadonlySet<number>;
  readonly pageProps: ReadonlySet<number>;
  readonly staticPageProps: ReadonlySet<number>;
  readonly pageRouteDataSources: ReadonlySet<SourceFile>;
  readonly helperSource?: SourceFile;
}> {
  const component = new Set<number>();
  const pageProps = new Set<number>();
  const staticPageProps = new Set<number>();
  const pageRouteDataSources = new Set<SourceFile>();
  const virtualSource = (await project.program.getSourceFileNames()).find((filename) =>
    filename.replaceAll("\\", "/").endsWith("/.hesperia/jsx.d.ts"),
  );

  if (!virtualSource) return { component, pageProps, staticPageProps, pageRouteDataSources };

  const source = await project.program.getSourceFile(virtualSource);

  if (!source) return { component, pageProps, staticPageProps, pageRouteDataSources };

  const imports: { readonly qualifier: Node; readonly name: string }[] = [];

  const collectImports = (node: Node): void => {
    if (node.kind === SyntaxKind.ImportType) {
      const importType = node as ImportTypeNode;
      const qualifier = importType.qualifier;
      const name = qualifier?.getText(source);

      if (
        qualifier &&
        importType.argument?.getText(source) === '"hesperia/runtime"' &&
        (name === "ComponentProps" || name === "PagePropsBrand" || name === "StaticPagePropsBrand")
      )
        imports.push({ qualifier, name });
    }

    node.forEachChild(collectImports);
  };

  collectImports(source);

  for (const item of imports) {
    const exported = await project.checker.getSymbolAtLocation(item.qualifier);

    if (!exported) continue;

    const target =
      item.name === "ComponentProps"
        ? component
        : item.name === "PagePropsBrand"
          ? pageProps
          : staticPageProps;

    await addBrandSymbols(
      project,
      await project.checker.getAliasedSymbol(exported),
      target,
      item.name === "ComponentProps" ? undefined : pageRouteDataSources,
    );
  }

  return { component, pageProps, staticPageProps, pageRouteDataSources, helperSource: source };
}

async function addBrandSymbols(
  project: Project,
  target: Symbol,
  brands: Set<number>,
  declarationSources?: Set<SourceFile>,
): Promise<void> {
  for (const handle of target.declarations) {
    const declaration = (await handle.resolve(project)) as NamedDeclarationNode | undefined;

    if (!declaration || declaration.kind !== SyntaxKind.TypeAliasDeclaration || !declaration.type)
      continue;

    declarationSources?.add(declaration.getSourceFile());
    const expressions: Node[] = [];

    const collectBrandExpressions = (node: Node): void => {
      if (node.kind === SyntaxKind.PropertySignature) {
        const property = node as NamedDeclarationNode;
        const name = property.name as ComputedNameNode | undefined;

        if (name?.kind === SyntaxKind.ComputedPropertyName && name.expression)
          expressions.push(name.expression);
      }

      node.forEachChild(collectBrandExpressions);
    };

    collectBrandExpressions(declaration.type);

    for (const expression of expressions) {
      const brand = await project.checker.getSymbolAtLocation(expression);

      if (brand) brands.add(brand.id);
    }
  }
}

async function isCallable(project: Project, type: Type): Promise<boolean> {
  return (await project.checker.getSignaturesOfType(type, SignatureKind.Call)).length !== 0;
}

async function isStringOrUndefined(type: Type): Promise<boolean> {
  if (!type.isUnionType())
    return Boolean(type.flags & (TypeFlags.StringLike | TypeFlags.Undefined));

  const types = await type.getTypes();

  if (!types) return false;

  for (const member of types) if (!(await isStringOrUndefined(member))) return false;

  return true;
}

function unsupported(
  parameter: Node,
  mapOffset: (offset: number) => number,
  message: string,
): CompilerDiagnostic {
  return {
    code: "HES-PROPS",
    severity: "error",
    message,
    span: {
      start: mapOffset(parameter.getStart(parameter.getSourceFile())),
      end: mapOffset(parameter.end),
    },
  };
}
