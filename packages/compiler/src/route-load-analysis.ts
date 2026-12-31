import {
  SignatureKind,
  SymbolFlags,
  TypeFlags,
  type Project,
  type Symbol as NativeSymbol,
  type Type,
} from "typescript/unstable/async";
import {
  isArrayLiteralExpression,
  isArrowFunction,
  isBlock,
  isCallExpression,
  isCaseClause,
  isExportDeclaration,
  isExportSpecifier,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isImportSpecifier,
  isNamedImports,
  isObjectLiteralExpression,
  isParameterDeclaration,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isReturnStatement,
  isShorthandPropertyAssignment,
  isStringLiteral,
  isSwitchStatement,
  isVariableDeclaration,
  NodeFlags,
  SyntaxKind,
  type Identifier,
  type ImportTypeNode,
  type LiteralTypeNode,
  type Node,
  type SourceFile,
  type StringLiteral,
  type TypeNode,
} from "typescript/unstable/ast";
import type { CompilerDiagnostic, SourceSpan } from "./ir.ts";
import type { CheckingSession } from "./checking.ts";
import { normalizeFilename } from "./utils.ts";
import { authoredDefaultPagePropsCapture, routePatternEqualityGuardText } from "./checking-view.ts";
import type {
  CheckingViewRouteLoadCapture,
  NativeMarkupProjection,
  RouteCheckingModeV1,
} from "./checking-view.ts";

type NativeCallSignatures = Awaited<ReturnType<Project["checker"]["getSignaturesOfType"]>>;
type NativeQuery = <Value>(operation: () => PromiseLike<Value>) => Promise<Value>;

const inactiveCheckingSession = Symbol("inactive checking session");

function createNativeQuery(isActive: () => boolean): NativeQuery {
  return async <Value>(operation: () => PromiseLike<Value>): Promise<Value> => {
    if (!isActive()) throw inactiveCheckingSession;

    const value = await operation();

    if (!isActive()) throw inactiveCheckingSession;

    return value;
  };
}

interface RouteLoadDiagnostic extends CompilerDiagnostic {
  readonly filename: string;
}

interface ExportAssignmentNode extends Node {
  readonly expression?: Node;
  readonly isExportEquals?: boolean;
}

interface CallExpressionNode extends Node {
  readonly arguments?: readonly Node[];
  readonly expression?: Node;
  readonly typeArguments?: readonly Node[];
}

interface RouteFactoryDeclarationNode extends Node {
  readonly parameters?: readonly Node[];
  readonly typeParameters?: readonly Node[];
}
interface RouteFactoryParameterNode extends Node {
  readonly type?: Node;
}
interface RouteFactoryTypeParameterNode extends Node {
  readonly name?: Node;
  readonly constraint?: Node;
  readonly default?: Node;
}

interface VariableDeclarationNode extends Node {
  readonly name?: Node;
  readonly initializer?: Node;
}
interface VariableDeclarationListNode extends Node {
  readonly declarations?: readonly Node[];
}

interface VariableStatementNode extends Node {
  readonly declarationList?: Node;
  readonly modifiers?: readonly Node[];
}

interface SatisfiesExpressionNode extends Node {
  readonly expression?: Node;
  readonly type?: Node;
}

interface ImportDeclarationNode extends Node {
  readonly importClause?: Node;
  readonly moduleSpecifier?: Node;
}

interface ImportClauseNode extends Node {
  readonly name?: Node;
  readonly namedBindings?: Node;
  readonly phaseModifier?: SyntaxKind;
}

interface NamedImportsNode extends Node {
  readonly elements?: readonly ImportSpecifierNode[];
}

interface ImportSpecifierNode extends Node {
  readonly name?: Node;
  readonly propertyName?: Node;
}

interface StringLikeNode extends Node {
  readonly text?: string;
}

interface ObjectLiteralExpressionNode extends Node {
  readonly properties?: readonly Node[];
}

interface ArrayLiteralExpressionNode extends Node {
  readonly elements?: readonly Node[];
}

interface VariableDeclarationListNode extends Node {
  readonly declarations?: readonly Node[];
}

interface VariableDeclarationInitializerNode extends Node {
  readonly initializer?: Node;
}

interface PropertyAssignmentNode extends Node {
  readonly name?: Node;
  readonly initializer?: Node;
}

interface ShorthandPropertyAssignmentNode extends Node {
  readonly name?: Node;
}

interface SpreadExpressionNode extends Node {
  readonly expression?: Node;
}

interface ConditionalExpressionNode extends Node {
  readonly whenTrue?: Node;
  readonly whenFalse?: Node;
}

interface BinaryExpressionNode extends Node {
  readonly left?: Node;
  readonly right?: Node;
  readonly operatorToken?: Node;
}

interface NewExpressionNode extends Node {
  readonly expression?: Node;
  readonly arguments?: readonly Node[];
}

interface PropertyAccessExpressionNode extends Node {
  readonly expression?: Node;
  readonly name?: Node;
}

interface ElementAccessExpressionNode extends Node {
  readonly expression?: Node;
  readonly argumentExpression?: Node;
}

interface NamedMemberNode extends Node {
  readonly name?: Node;
}

interface PropertyAssignmentNode extends NamedMemberNode {
  readonly initializer?: Node;
}

interface FunctionBodyNode extends Node {
  readonly body?: Node;
  readonly initializer?: Node;
  readonly asteriskToken?: Node;
}

interface ExpressionWrapperNode extends Node {
  readonly expression?: Node;
}

interface ReturnStatementNode extends Node {
  readonly expression?: Node;
}

interface TypeAliasNode extends Node {
  readonly name?: Node;
  readonly type?: TypeNode;
}
interface DefaultPageFunctionNode extends Node {
  readonly modifiers?: readonly Node[];
  readonly parameters?: readonly Node[];
  readonly typeParameters?: readonly Node[];
  readonly name?: Node;
  readonly body?: Node;
}
interface DefaultPageParameterNode extends Node {
  readonly dotDotDotToken?: Node;
  readonly type?: Node;
}
interface ImportTypePageNode extends Node {
  readonly argument?: Node;
  readonly qualifier?: Node;
}
interface NamedPageDeclarationNode extends Node {
  readonly name?: Node;
}
interface ComputedPageNameNode extends Node {
  readonly expression?: Node;
}

/** @internal Native AST and checker references for one validated default route call. */
export interface NativeRouteLoadSource {
  readonly sourceFile: SourceFile;
  readonly exportAssignment: Node;
  readonly routeFactory: NativeSymbol;
  readonly configuration: Node;
  readonly configurationType: Type;
  readonly factoryConfigurationType: Type;
}

/** @internal Exact load-member values retained from the route configuration object. */
export interface NativeRouteLoadValue extends NativeRouteLoadSource {
  readonly loadMember: NativeSymbol;
  readonly valueNode: Node;
  readonly valueType: Type;
  readonly expectedType: Type;
  readonly callSignatures: readonly NativeCallSignatures[number][];
  readonly artifact?: NativeRequestRouteLoadBinding;
}

/** @internal The exact generated import bound in the final live request session. */
export interface NativeRequestRouteLoadBinding {
  readonly session: CheckingSession;
  readonly routeSpecifier: string;
  readonly assertCurrent: () => void;
}

/** @internal A shape derived from one native entries-row dimension. */
export type StaticRowShapeV1 =
  | {
      /** A native record type without an index signature; an empty field list is proven empty. */
      readonly kind: "closed";
      readonly fields: readonly StaticRowFieldV1[];
    }
  | {
      /** The native type did not establish a finite record shape. */
      readonly kind: "open";
      readonly reason: "index-signature" | "any" | "unknown" | "unresolved" | "non-record";
    };

/** @internal One property fact with its original native declaration location. */
export interface StaticRowFieldV1 {
  /** Property name from the native checker. */
  readonly name: string;
  /** Whether the native property symbol is required. */
  readonly required: boolean;
  /** Authored declaration or inferred object-member source location. */
  readonly typeOrigin: {
    /** Whether the checker found an explicit property declaration or an inferred object member. */
    readonly kind: "property" | "inferred";
    /** Authored source file owning the declaration. */
    readonly filename: string;
    /** Authored source span for the declaration. */
    readonly span: SourceSpan;
  };
}

/** @internal Exact callback and row types retained by one live native project. */
export interface NativeRouteEntriesValue extends NativeRouteLoadSource {
  /** Native checking mode whose actual view supplied the route configuration. */
  readonly mode: RouteCheckingModeV1;
  /** The exact own entries member selected from the route configuration. */
  readonly entriesMember: NativeSymbol;
  /** Actual initializer after only transparent outer expression wrappers are removed. */
  readonly valueNode: Node;
  /** Native type of the authored initializer value. */
  readonly valueType: Type;
  /** Native type of the member in the selected public route overload. */
  readonly expectedType: Type;
  /** Authentic callback signatures retained from this same Program. */
  readonly callSignatures: readonly NativeCallSignatures[number][];
  /** Native Promise return type; the callback is never invoked to obtain it. */
  readonly returnType: Type;
  /** Empty preserves source/type evidence for zero rows; typed preserves element type evidence. */
  readonly rowState: "empty" | "typed";
  /** Native row element types for a finite array or tuple. */
  readonly rowTypes: readonly Type[];
  /** Search and input facts derived independently from the native row types. */
  readonly dimensions: {
    /** Authored search keys declared by each finite row. */
    readonly search: StaticRowShapeV1;
    /** Authored input keys declared by each finite row. */
    readonly inputs: StaticRowShapeV1;
  };
}

/** @internal One input field and its checked literal request source. */
export interface NativeRouteInputField {
  /** Own input key in the route declaration. */
  readonly name: string;
  /** Native symbol for the input key in the closed declaration type. */
  readonly member: NativeSymbol;
  /** Native source or declaration span for the input key. */
  readonly origin: { readonly filename: string; readonly span: SourceSpan };
  /** Type of this input's descriptor. */
  readonly descriptorType: Type;
  /** Exact descriptor object reached through supported const bindings. */
  readonly descriptorNode: Node;
  /** Const symbols followed to the descriptor object, when present. */
  readonly descriptorBindings: readonly NativeSymbol[];
  /** The one request source selected by the descriptor. */
  readonly sourceKind: "query" | "header" | "cookie";
  /** Native symbol for the descriptor's source property. */
  readonly sourceMember: NativeSymbol;
  /** Type of the source name expression. */
  readonly sourceNameType: Type;
  /** Exact literal request name. */
  readonly sourceName: string;
  /** Authored source location for the descriptor's source name. */
  readonly sourceNameOrigin: { readonly filename: string; readonly span: SourceSpan };
}

/** @internal Native `~standard.validate` references for one declared page schema. */
export interface NativeRouteInputsSchema {
  /** Own `$schema` member in the resolved inputs declaration. */
  readonly declaration: Node;
  /** Native symbol for the actual `$schema` member. */
  readonly schemaMember: NativeSymbol;
  /** Authored source range of `$schema`. */
  readonly origin: { readonly filename: string; readonly span: SourceSpan };
  /** `$schema` value expression in the resolved declaration. */
  readonly valueNode: Node;
  /** Authored source location for the resolved schema value, when it has a source expression. */
  readonly valueOrigin?: { readonly filename: string; readonly span: SourceSpan };
  /** Native schema value type. */
  readonly valueType: Type;
  /** Const symbols followed to the schema value, when present. */
  readonly valueBindings: readonly NativeSymbol[];
  /** Actual native `~standard` member. */
  readonly standardMember: NativeSymbol;
  /** Type of the actual native `~standard` member. */
  readonly standardType: Type;
  /** Actual native `validate` member. */
  readonly validateMember: NativeSymbol;
  /** Type of the actual native `validate` member. */
  readonly validateType: Type;
  /** One native call signature on `validate`; it is not invoked. */
  readonly validateSignature: NativeCallSignatures[number];
  /** Native declaration that owns the validated call signature. */
  readonly validateSignatureDeclaration: Node;
  /** Authored source location of that native signature declaration. */
  readonly validateSignatureOrigin: { readonly filename: string; readonly span: SourceSpan };
}

/** @internal Exact route declaration references retained for native input qualification. */
export interface NativeRouteInputsDeclaration extends NativeRouteLoadSource {
  /** Native checking mode whose route view supplied this declaration. */
  readonly mode: RouteCheckingModeV1;
  /** The exact own `inputs` member selected from the route configuration. */
  readonly inputsMember: NativeSymbol;
  /** Route configuration member in the native AST. */
  readonly declaration: Node;
  /** Authored filename and range for the own route member. */
  readonly declarationOrigin: { readonly filename: string; readonly span: SourceSpan };
  /** Value expression written on the route configuration member. */
  readonly valueNode: Node;
  /** Actual value expression reached through supported const bindings. */
  readonly resolvedValueNode: Node;
  /** Native type of the resolved value expression. */
  readonly valueType: Type;
  /** Native type of the public route overload's `inputs` member. */
  readonly expectedType: Type;
  /** Const symbols followed to the resolved value expression, when present. */
  readonly valueBindings: readonly NativeSymbol[];
}

/** @internal Actual generated route-input importer join retained in the same native Program. */
export interface NativeRouteInputsArtifactBinding {
  /** Exact generated importer source in this native Program. */
  readonly sourceFile: SourceFile;
  /** Exact default import declaration that resolves to the route module. */
  readonly importDeclaration: Node;
  /** Native alias for the authored route's default export. */
  readonly routeDefaultImport: NativeSymbol;
  /** Native symbol reached by following that default import alias. */
  readonly routeDefaultTarget: NativeSymbol;
  /** Native module symbol for the import specifier. */
  readonly routeModule: NativeSymbol;
  /** Exact generated `routeInputs` declaration. */
  readonly routeInputsDeclaration: Node;
  /** Native export symbol for `routeInputs`. */
  readonly routeInputsExport: NativeSymbol;
  /** Native property symbol read from the imported route default. */
  readonly routeInputsMember: NativeSymbol;
  /** Native type of the generated export initializer. */
  readonly routeInputsType: Type;
}

/** @internal Same-session result for an own route inputs declaration. */
export type CheckedRouteInputsResult =
  | {
      /** The native default route has no own inputs member; explicit undefined stays declared. */
      readonly kind: "absent";
      /** Authored route file that was inspected. */
      readonly filename: string;
      /** Exact native route call, configuration and selected overload retained for this result. */
      readonly source: NativeRouteLoadSource;
      /** Route diagnostics captured for the same authored module. */
      readonly diagnostics: readonly RouteLoadDiagnostic[];
    }
  | {
      /** One own inputs member and its closed request-source contract were proven. */
      readonly kind: "declared";
      /** Authored route file that was inspected. */
      readonly filename: string;
      /** Native route member, field, optional schema, and importer references. */
      readonly value: NativeRouteInputsValue;
      /** Route diagnostics captured for the same authored module. */
      readonly diagnostics: readonly RouteLoadDiagnostic[];
    }
  | {
      /** Available source could not establish the native inputs contract. */
      readonly kind: "unproved";
      /** Authored route file that was inspected. */
      readonly filename: string;
      /** Specific source/session condition that prevented qualification. */
      readonly reason: string;
      /** Native source when the Program retained it. */
      readonly sourceFile?: SourceFile;
      /** Route source references when a default route call was available. */
      readonly source?: NativeRouteLoadSource;
      /** Partial own member and native type references when the member was found. */
      readonly value?: NativeRouteInputsDeclaration;
      /** Route diagnostics captured for the same authored module. */
      readonly diagnostics: readonly RouteLoadDiagnostic[];
    };

/** @internal Fully qualified inputs value; every reference belongs to one active native Program. */
export interface NativeRouteInputsValue extends NativeRouteInputsDeclaration {
  /** The exact resolved declaration value shape; undefined has no fabricated object type. */
  readonly valueKind: "object" | "undefined";
  /** Closed descriptor fields; empty when the authored value is exactly undefined. */
  readonly fields: readonly NativeRouteInputField[];
  /** Actual optional Standard Schema contract, absent when no schema was authored. */
  readonly schema?: NativeRouteInputsSchema;
  /** Actual importer binding when a generated route-input artifact was supplied. */
  readonly artifact?: NativeRouteInputsArtifactBinding;
}

/** @internal Same-session result for an own route entries declaration. */
export type CheckedRouteEntriesResult =
  | {
      /** The actual default declaration has no own entries member. */
      readonly kind: "absent";
      /** Authored route file that was inspected. */
      readonly filename: string;
      /** Exact native route call, configuration and selected overload retained for this result. */
      readonly source: NativeRouteLoadSource;
      /** Route diagnostics captured for the same authored module. */
      readonly diagnostics: readonly RouteLoadDiagnostic[];
    }
  | {
      /** One own entries member and its native callback contract were proven. */
      readonly kind: "declared";
      /** Authored route file that was inspected. */
      readonly filename: string;
      /** Native callback and row references from the same Program. */
      readonly value: NativeRouteEntriesValue;
      /** Route diagnostics captured for the same authored module. */
      readonly diagnostics: readonly RouteLoadDiagnostic[];
    }
  | {
      /** Available source could not establish the native callback contract. */
      readonly kind: "unproved";
      /** Authored route file that was inspected. */
      readonly filename: string;
      /** Specific source/session condition that prevented qualification. */
      readonly reason: string;
      /** Native source when the Program retained it. */
      readonly sourceFile?: SourceFile;
      /** Route source references when a default route call was available. */
      readonly source?: NativeRouteLoadSource;
      /** Route diagnostics captured for the same authored module. */
      readonly diagnostics: readonly RouteLoadDiagnostic[];
    };

export type CheckedRouteLoadResult =
  | {
      readonly kind: "absent";
      readonly filename: string;
      readonly source: NativeRouteLoadSource;
      readonly diagnostics: readonly RouteLoadDiagnostic[];
    }
  | {
      readonly kind: "callable";
      readonly filename: string;
      readonly value: NativeRouteLoadValue;
      readonly diagnostics: readonly RouteLoadDiagnostic[];
    }
  | {
      readonly kind: "non-callable";
      readonly filename: string;
      readonly value: NativeRouteLoadValue;
      readonly diagnostics: readonly RouteLoadDiagnostic[];
    }
  | {
      readonly kind: "unproved";
      readonly filename: string;
      readonly sourceFile?: SourceFile;
      readonly source?: NativeRouteLoadSource;
      readonly value?: NativeRouteLoadValue;
      readonly diagnostics: readonly RouteLoadDiagnostic[];
    };

/**
 * Resolve one real default-exported route loader in the existing native project.
 * The source AST locates the configured member; TypeScript symbols and types
 * establish its factory, value, and call signatures.
 * @internal Call only through the `CheckingSession`-bound Tooling reader.
 */
export interface RouteLoadMarkupHelper {
  readonly filename: string;
  readonly source: string;
}

export async function analyzeRouteLoadInProject(
  project: Project,
  filename: string,
  nativeFilename: string,
  mapOffset: (offset: number) => number,
  isActive: () => boolean,
  routeLoadCapture?: CheckingViewRouteLoadCapture,
  markupHelper?: RouteLoadMarkupHelper,
): Promise<CheckedRouteLoadResult> {
  const query = createNativeQuery(isActive);

  try {
    return await query(() =>
      analyzeRouteLoad(
        project,
        filename,
        nativeFilename,
        mapOffset,
        query,
        routeLoadCapture,
        markupHelper,
      ),
    );
  } catch (error) {
    if (error === inactiveCheckingSession)
      return unproved(
        filename,
        "The route loader's checking session was disposed during native analysis.",
      );

    throw error;
  }
}

/**
 * Map native row declarations to their authored filenames and source offsets.
 * Return undefined when a generated location has no faithful authored mapping.
 * @param filename Native source filename containing the declaration.
 * @param span Native declaration offsets in that source file.
 * @returns Authored filename and offsets, or undefined when no exact mapping exists.
 */
export type RouteEntriesSourceSpanMapper = (
  filename: string,
  span: SourceSpan,
) => { readonly filename: string; readonly span: SourceSpan } | undefined;

/**
 * Read an own entries callback from an existing native Program without executing it.
 * @param project The exact native Program that checked this route view.
 * @param filename The authored route filename used in returned metadata.
 * @param nativeFilename The source filename retained by this Program.
 * @param mapOffset The route view mapping from generated offsets to authored offsets.
 * @param isActive Whether the owning checking session remains active.
 * @param routeLoadCapture The immutable route projection issued for this native view.
 * @param mapSourceSpan Maps property origins from any native source back to authored code.
 * @param mode The request or static view whose route declaration is being read.
 * @returns Same-session entries evidence or the reason it could not be proved.
 */
export async function analyzeRouteEntriesInProject(
  project: Project,
  filename: string,
  nativeFilename: string,
  mapOffset: (offset: number) => number,
  isActive: () => boolean,
  routeLoadCapture: CheckingViewRouteLoadCapture | undefined,
  mapSourceSpan: RouteEntriesSourceSpanMapper,
  mode: RouteCheckingModeV1,
): Promise<CheckedRouteEntriesResult> {
  const load = await analyzeRouteLoadInProject(
    project,
    filename,
    nativeFilename,
    mapOffset,
    isActive,
    routeLoadCapture,
  );
  const source =
    load.kind === "absent"
      ? load.source
      : load.kind === "callable" || load.kind === "non-callable"
        ? load.value
        : (load.value ?? load.source);

  if (!source)
    return unprovedRouteEntries(
      filename,
      "The route entries declaration has no authenticated default-route source in this native project.",
    );

  const query = createNativeQuery(isActive);

  try {
    return await query(() =>
      analyzeRouteEntries(
        project,
        filename,
        nativeFilename,
        mapOffset,
        source,
        routeLoadCapture,
        mapSourceSpan,
        mode,
        query,
      ),
    );
  } catch (error) {
    if (error === inactiveCheckingSession)
      return unprovedRouteEntries(
        filename,
        "The route entries checking session was disposed during native analysis.",
        source.sourceFile,
        source,
      );

    throw error;
  }
}

/**
 * Read one own route inputs declaration from an existing native Program without executing it.
 *
 * The returned members, types, schema signature and optional generated importer binding belong to
 * the exact active project queried here. Call only through the `CheckingSession`-bound Tooling
 * reader, and consume the result before that session is disposed.
 *
 * @param project The exact native Program that checked this route view.
 * @param filename The authored route filename used in returned metadata.
 * @param nativeFilename The route source filename retained by this Program.
 * @param artifactNativeFilename The generated route-input importer in this same Program, if any.
 * @param artifactExpectedSource Exact generated importer text captured by the checking session.
 * @param mapOffset The route view mapping from generated offsets to authored offsets.
 * @param isActive Whether the owning checking session remains active.
 * @param routeLoadCapture The immutable route projection issued for this native view.
 * @param mapSourceSpan Maps property origins from any native source back to authored code.
 * @param mode The request or static view whose route declaration is being read.
 * @returns Same-session inputs evidence or the reason it could not be proved.
 */
export async function analyzeRouteInputsInProject(
  project: Project,
  filename: string,
  nativeFilename: string,
  artifactNativeFilename: string | undefined,
  artifactExpectedSource: string | undefined,
  mapOffset: (offset: number) => number,
  isActive: () => boolean,
  routeLoadCapture: CheckingViewRouteLoadCapture | undefined,
  mapSourceSpan: RouteEntriesSourceSpanMapper,
  mode: RouteCheckingModeV1,
): Promise<CheckedRouteInputsResult> {
  const load = await analyzeRouteLoadInProject(
    project,
    filename,
    nativeFilename,
    mapOffset,
    isActive,
    routeLoadCapture,
  );
  const source =
    load.kind === "absent"
      ? load.source
      : load.kind === "callable" || load.kind === "non-callable"
        ? load.value
        : (load.value ?? load.source);

  if (!source)
    return unprovedRouteInputs(
      filename,
      "The route inputs declaration has no authenticated default-route source in this native project.",
    );

  const query = createNativeQuery(isActive);

  try {
    return await query(() =>
      analyzeRouteInputs(
        project,
        filename,
        nativeFilename,
        artifactNativeFilename,
        artifactExpectedSource,
        mapOffset,
        source,
        routeLoadCapture,
        mapSourceSpan,
        mode,
        query,
      ),
    );
  } catch (error) {
    if (error === inactiveCheckingSession)
      return unprovedRouteInputs(
        filename,
        "The route inputs checking session was disposed during native analysis.",
        source.sourceFile,
        source,
      );

    throw error;
  }
}

async function analyzeRouteInputs(
  project: Project,
  filename: string,
  nativeFilename: string,
  artifactNativeFilename: string | undefined,
  artifactExpectedSource: string | undefined,
  mapOffset: (offset: number) => number,
  source: NativeRouteLoadSource,
  routeLoadCapture: CheckingViewRouteLoadCapture | undefined,
  mapSourceSpan: RouteEntriesSourceSpanMapper,
  mode: RouteCheckingModeV1,
  query: NativeQuery,
): Promise<CheckedRouteInputsResult> {
  const nativeSource = await query(() => project.program.getSourceFile(nativeFilename));

  if (
    !nativeSource ||
    nativeSource !== source.sourceFile ||
    normalized(nativeSource.fileName) !== normalized(nativeFilename)
  )
    return unprovedRouteInputs(
      filename,
      "The route inputs declaration is not bound to this exact native source.",
      nativeSource,
      source,
    );

  const projections = routeLoadCapture?.projections ?? [];
  const projection = projections.length === 1 ? projections[0] : undefined;

  if (
    !routeLoadCapture ||
    !routeLoadCapture.complete ||
    routeLoadCapture.authoredSource.length === 0 ||
    routeLoadCapture.generatedSource !== nativeSource.text ||
    !projection ||
    projection.routeMode !== mode ||
    projection.declarationTypeName !== (mode === "static" ? "StaticDeclaration" : "Declaration") ||
    !projection.routeId ||
    !projection.routePattern ||
    (mode === "static" && (!projection.staticLoadInputsType || !projection.staticInputsType))
  )
    return unprovedRouteInputs(
      filename,
      "The route inputs source has no complete scanner-bound checking-view projection.",
      nativeSource,
      source,
    );

  if (source.configuration.kind !== SyntaxKind.ObjectLiteralExpression)
    return unprovedRouteInputs(
      filename,
      "The native route configuration is not an object literal.",
      nativeSource,
      source,
    );

  const configuration = source.configuration as ObjectLiteralExpressionNode;
  const properties = configuration.properties ?? [];

  if (
    properties.some((property) => property.kind === SyntaxKind.SpreadAssignment) ||
    properties.some(
      (property) => (property as NamedMemberNode).name?.kind === SyntaxKind.ComputedPropertyName,
    )
  )
    return unprovedRouteInputs(
      filename,
      "The native route configuration contains a spread or computed member.",
      nativeSource,
      source,
    );

  const inputsMembers = properties.filter((property) => {
    const name = (property as NamedMemberNode).name;

    return name !== undefined && staticMemberName(name, nativeSource) === "inputs";
  });
  const nativeInputsMember = await query(() =>
    project.checker.getPropertyOfType(source.configurationType, "inputs"),
  );

  if (inputsMembers.length === 0) {
    const prototypeMember = properties.some((property) => {
      const name = (property as NamedMemberNode).name;

      return name !== undefined && staticMemberName(name, nativeSource) === "__proto__";
    });

    if (nativeInputsMember || prototypeMember)
      return unprovedRouteInputs(
        filename,
        "The native configuration may have an inputs member without one own authored declaration.",
        nativeSource,
        source,
      );

    if (artifactNativeFilename !== undefined)
      return unprovedRouteInputs(
        filename,
        "A generated route-input importer was supplied for a route with no own inputs member.",
        nativeSource,
        source,
      );

    return Object.freeze({
      kind: "absent",
      filename,
      source,
      diagnostics: Object.freeze([]),
    });
  }

  if (inputsMembers.length !== 1 || !nativeInputsMember)
    return unprovedRouteInputs(
      filename,
      "The native route configuration does not contain one unique own inputs member.",
      nativeSource,
      source,
    );

  const inputsMemberNode = inputsMembers[0]!;
  const configuredValue = configuredValueNode(inputsMemberNode);

  if (!configuredValue)
    return unprovedRouteInputs(
      filename,
      "The own route inputs member is an accessor or method rather than a value property.",
      nativeSource,
      source,
      undefined,
      inputsMemberNode,
      mapOffset,
    );

  const authoredDeclaration = mapSourceSpan(nativeSource.fileName, {
    start: inputsMemberNode.getStart(nativeSource),
    end: inputsMemberNode.getEnd(),
  });

  if (
    !authoredDeclaration ||
    authoredDeclaration.span.end <= authoredDeclaration.span.start ||
    authoredDeclaration.span.start < 0 ||
    authoredDeclaration.span.end > routeLoadCapture.authoredSource.length ||
    routeLoadCapture.authoredSource.slice(
      authoredDeclaration.span.start,
      authoredDeclaration.span.end,
    ) !== inputsMemberNode.getText(nativeSource)
  )
    return unprovedRouteInputs(
      filename,
      "The native own inputs member does not map to the captured authored route source.",
      nativeSource,
      source,
      undefined,
      inputsMemberNode,
      mapOffset,
    );

  const inputsDeclarations = await Promise.all(
    nativeInputsMember.declarations.map((declaration) => query(() => declaration.resolve(project))),
  );

  if (
    inputsDeclarations.length !== nativeInputsMember.declarations.length ||
    !inputsDeclarations.includes(inputsMemberNode)
  )
    return unprovedRouteInputs(
      filename,
      "The native inputs symbol is not declared by this default route configuration member.",
      nativeSource,
      source,
      undefined,
      inputsMemberNode,
      mapOffset,
    );

  const expectedInputsMember = await query(() =>
    project.checker.getPropertyOfType(source.factoryConfigurationType, "inputs"),
  );
  const expectedType = expectedInputsMember
    ? await query(() => project.checker.getTypeOfSymbol(expectedInputsMember))
    : undefined;
  const resolvedInputs = await resolveNativeRouteInputExpression(project, configuredValue, query);

  if (!expectedInputsMember || !expectedType || !resolvedInputs)
    return unprovedRouteInputs(
      filename,
      "The own inputs member or its public route contract has no resolved native type.",
      nativeSource,
      source,
      undefined,
      inputsMemberNode,
      mapOffset,
    );

  const valueDeclaration: NativeRouteInputsDeclaration = Object.freeze({
    ...source,
    mode,
    inputsMember: nativeInputsMember,
    declaration: inputsMemberNode,
    declarationOrigin: Object.freeze({
      filename: authoredDeclaration.filename,
      span: Object.freeze({ ...authoredDeclaration.span }),
    }),
    valueNode: configuredValue,
    resolvedValueNode: resolvedInputs.expression,
    valueType: resolvedInputs.type,
    expectedType,
    valueBindings: Object.freeze([...resolvedInputs.bindings]),
  });

  if (
    resolvedInputs.type.isErrorType() ||
    (await query(() => unresolvedContractType(expectedType, query)))
  )
    return unprovedRouteInputs(
      filename,
      "The inputs value or selected public route declaration type is unresolved.",
      nativeSource,
      source,
      valueDeclaration,
      inputsMemberNode,
      mapOffset,
    );

  if (!(await query(() => project.checker.isTypeAssignableTo(resolvedInputs.type, expectedType))))
    return unprovedRouteInputs(
      filename,
      "The native inputs value is not assignable to the selected public route declaration contract.",
      nativeSource,
      source,
      valueDeclaration,
      inputsMemberNode,
      mapOffset,
    );

  let valueKind: NativeRouteInputsValue["valueKind"];
  let fields: readonly NativeRouteInputField[];
  let schema: NativeRouteInputsSchema | undefined;

  if (nativeRouteInputTypeIsExactlyUndefined(resolvedInputs.type)) {
    valueKind = "undefined";
    fields = Object.freeze([]);
  } else {
    if (
      resolvedInputs.type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Null) ||
      (await query(() => unsupportedValueType(resolvedInputs.type, query)))
    )
      return unprovedRouteInputs(
        filename,
        "The native inputs value is any, unknown, erroneous, nullable, or conditionally present.",
        nativeSource,
        source,
        valueDeclaration,
        inputsMemberNode,
        mapOffset,
      );

    const literalInputProperties = nativeRouteInputLiteralProperties(resolvedInputs.expression);

    if (!literalInputProperties)
      return unprovedRouteInputs(
        filename,
        "The native inputs value does not resolve to one own literal property set.",
        nativeSource,
        source,
        valueDeclaration,
        inputsMemberNode,
        mapOffset,
      );

    const shape = await staticRowShape(project, resolvedInputs.type, query, mapSourceSpan);

    if (shape.kind !== "closed")
      return unprovedRouteInputs(
        filename,
        "The native inputs declaration does not have closed known own property names: " +
          shape.reason +
          ".",
        nativeSource,
        source,
        valueDeclaration,
        inputsMemberNode,
        mapOffset,
      );

    if (shape.fields.some((field) => field.typeOrigin.kind !== "inferred"))
      return unprovedRouteInputs(
        filename,
        "The native inputs fields do not resolve to own source declarations.",
        nativeSource,
        source,
        valueDeclaration,
        inputsMemberNode,
        mapOffset,
      );

    const inputProperties = await query(() =>
      project.checker.getPropertiesOfType(resolvedInputs.type),
    );

    if (
      inputProperties.length !== shape.fields.length ||
      shape.fields.some(
        (field) =>
          !inputProperties.some((property) => property.name === field.name) ||
          !literalInputProperties.some((property) => {
            const name = (property as NamedMemberNode).name;

            return (
              name !== undefined && staticMemberName(name, property.getSourceFile()) === field.name
            );
          }),
      ) ||
      literalInputProperties.length !== shape.fields.length
    )
      return unprovedRouteInputs(
        filename,
        "The native inputs member and its closed property type do not describe the same field set.",
        nativeSource,
        source,
        valueDeclaration,
        inputsMemberNode,
        mapOffset,
      );

    const inputFields: NativeRouteInputField[] = [];
    let schemaField: StaticRowFieldV1 | undefined;

    for (const field of shape.fields) {
      if (field.name === "$schema") {
        schemaField = field;
        continue;
      }

      if (!field.required)
        return unprovedRouteInputs(
          filename,
          "The native inputs field " + field.name + " is optional.",
          nativeSource,
          source,
          valueDeclaration,
          inputsMemberNode,
          mapOffset,
        );

      const member = inputProperties.find((property) => property.name === field.name);

      if (!member || field.name === "__proto__")
        return unprovedRouteInputs(
          filename,
          "The native inputs field " + field.name + " has no unique own member.",
          nativeSource,
          source,
          valueDeclaration,
          inputsMemberNode,
          mapOffset,
        );

      const descriptorValue = await nativeRouteInputMemberValue(
        project,
        member,
        query,
        mapSourceSpan,
      );
      const descriptorType = descriptorValue?.type;

      if (!descriptorValue || !descriptorType)
        return unprovedRouteInputs(
          filename,
          "The inputs field " + field.name + " has no resolved native descriptor value.",
          nativeSource,
          source,
          valueDeclaration,
          inputsMemberNode,
          mapOffset,
        );

      const descriptorShape = await staticRowShape(project, descriptorType, query, mapSourceSpan);
      const literalDescriptorProperties = nativeRouteInputLiteralProperties(
        descriptorValue.expression,
      );

      if (
        descriptorShape.kind !== "closed" ||
        descriptorShape.fields.length !== 1 ||
        descriptorShape.fields[0]?.typeOrigin.kind !== "inferred" ||
        !literalDescriptorProperties ||
        literalDescriptorProperties.length !== 1
      )
        return unprovedRouteInputs(
          filename,
          "The inputs field " + field.name + " must have one closed descriptor property.",
          nativeSource,
          source,
          valueDeclaration,
          inputsMemberNode,
          mapOffset,
        );

      const descriptorField = descriptorShape.fields[0]!;
      const sourceKind =
        descriptorField.name === "query" ||
        descriptorField.name === "header" ||
        descriptorField.name === "cookie"
          ? descriptorField.name
          : undefined;
      const sourceMember = await query(() =>
        project.checker.getPropertyOfType(descriptorType, descriptorField.name),
      );
      const sourceValue = sourceMember
        ? await nativeRouteInputMemberValue(project, sourceMember, query, mapSourceSpan)
        : undefined;
      const sourceNameType = sourceValue?.type;
      const sourceName = sourceValue ? nativeRouteInputStringName(sourceValue) : undefined;

      if (
        !sourceKind ||
        descriptorField.name !== sourceKind ||
        !descriptorField.required ||
        !sourceMember ||
        !sourceValue ||
        !sourceNameType ||
        sourceName === undefined
      )
        return unprovedRouteInputs(
          filename,
          "The inputs field " +
            field.name +
            " must select exactly one query, header, or cookie source with a known string name.",
          nativeSource,
          source,
          valueDeclaration,
          inputsMemberNode,
          mapOffset,
        );

      inputFields.push(
        Object.freeze({
          name: field.name,
          member,
          origin: Object.freeze({
            filename: field.typeOrigin.filename,
            span: Object.freeze({ ...field.typeOrigin.span }),
          }),
          descriptorType,
          descriptorNode: descriptorValue.expression,
          descriptorBindings: Object.freeze([...descriptorValue.bindings]),
          sourceKind,
          sourceMember,
          sourceNameType,
          sourceName,
          sourceNameOrigin: Object.freeze({
            filename: (sourceValue.valueOrigin ?? sourceValue.origin).filename,
            span: Object.freeze({ ...(sourceValue.valueOrigin ?? sourceValue.origin).span }),
          }),
        }),
      );
    }

    if (schemaField) {
      const schemaMember = inputProperties.find((property) => property.name === "$schema");

      if (!schemaMember || !schemaField.required)
        return unprovedRouteInputs(
          filename,
          "The native $schema member is optional in a way that does not establish its actual value.",
          nativeSource,
          source,
          valueDeclaration,
          inputsMemberNode,
          mapOffset,
        );

      const schemaValue = await nativeRouteInputMemberValue(
        project,
        schemaMember,
        query,
        mapSourceSpan,
      );

      if (!schemaValue)
        return unprovedRouteInputs(
          filename,
          "The native $schema member has no resolved value or type.",
          nativeSource,
          source,
          valueDeclaration,
          inputsMemberNode,
          mapOffset,
        );

      if (!nativeRouteInputTypeIsExactlyUndefined(schemaValue.type)) {
        const schemaResult = await nativeRouteInputsSchema(
          project,
          schemaMember,
          schemaField,
          schemaValue,
          expectedType,
          query,
          mapSourceSpan,
        );

        if (!schemaResult)
          return unprovedRouteInputs(
            filename,
            "The native $schema value does not expose one checked callable ~standard.validate member.",
            nativeSource,
            source,
            valueDeclaration,
            inputsMemberNode,
            mapOffset,
          );

        schema = schemaResult;
      }
    }

    valueKind = "object";
    fields = Object.freeze(inputFields);
  }

  let artifact: NativeRouteInputsArtifactBinding | undefined;

  if (artifactNativeFilename !== undefined) {
    const checkedArtifact = await nativeRouteInputsArtifactBinding(
      project,
      artifactNativeFilename,
      artifactExpectedSource,
      source,
      nativeInputsMember,
      inputsMemberNode,
      query,
    );

    if (checkedArtifact.kind !== "bound")
      return unprovedRouteInputs(
        filename,
        checkedArtifact.reason,
        nativeSource,
        source,
        valueDeclaration,
        inputsMemberNode,
        mapOffset,
      );

    artifact = checkedArtifact.binding;
  }

  return Object.freeze({
    kind: "declared",
    filename,
    value: Object.freeze({
      ...valueDeclaration,
      valueKind,
      fields,
      ...(schema === undefined ? {} : { schema }),
      ...(artifact === undefined ? {} : { artifact }),
    }),
    diagnostics: Object.freeze([]),
  });
}

interface ResolvedNativeRouteInputExpression {
  readonly expression: Node;
  readonly type: Type;
  readonly bindings: readonly NativeSymbol[];
}

interface NativeRouteInputMemberValue extends ResolvedNativeRouteInputExpression {
  readonly declaration: Node;
  readonly origin: { readonly filename: string; readonly span: SourceSpan };
  readonly valueOrigin?: { readonly filename: string; readonly span: SourceSpan };
}

type NativeRouteInputsArtifactInspection =
  | { readonly kind: "bound"; readonly binding: NativeRouteInputsArtifactBinding }
  | { readonly kind: "unproved"; readonly reason: string };

function nativeRouteInputLiteralProperties(expression: Node): readonly Node[] | undefined {
  if (expression.kind !== SyntaxKind.ObjectLiteralExpression) return undefined;

  const properties = (expression as ObjectLiteralExpressionNode).properties ?? [];
  const names = new Set<string>();

  for (const property of properties) {
    if (
      property.kind !== SyntaxKind.PropertyAssignment &&
      property.kind !== SyntaxKind.ShorthandPropertyAssignment
    )
      return undefined;

    const name = (property as NamedMemberNode).name;

    if (!name || name.kind === SyntaxKind.ComputedPropertyName) return undefined;

    const memberName = staticMemberName(name, property.getSourceFile());

    if (memberName === undefined || memberName === "__proto__" || names.has(memberName))
      return undefined;

    names.add(memberName);
  }

  return properties;
}

async function resolveNativeRouteInputExpression(
  project: Project,
  node: Node,
  query: NativeQuery,
  visited = new Set<number>(),
): Promise<ResolvedNativeRouteInputExpression | undefined> {
  const expression = unwrapRouteExpression(node);
  const type = await query(() => project.checker.getTypeAtLocation(expression));

  if (!type) return undefined;

  if (expression.kind !== SyntaxKind.Identifier)
    return { expression, type, bindings: Object.freeze([]) };

  const identifier = expression as StringLikeNode;

  if (type.flags & TypeFlags.Undefined && identifier.text === "undefined")
    return { expression, type, bindings: Object.freeze([]) };

  const alias = await query(() => project.checker.getSymbolAtLocation(expression));

  if (!alias) return undefined;

  const target = await followAlias(project, alias, query);

  if (visited.has(alias.id) || visited.has(target.id)) return undefined;

  visited.add(alias.id);
  visited.add(target.id);

  const declarations = await Promise.all(
    target.declarations.map((item) => query(() => item.resolve(project))),
  );

  if (declarations.length !== 1 || declarations[0]?.kind !== SyntaxKind.VariableDeclaration)
    return undefined;

  const declaration = declarations[0] as VariableDeclarationNode;
  const declarationList = declaration.parent;

  if (
    declarationList.kind !== SyntaxKind.VariableDeclarationList ||
    !(declarationList.flags & NodeFlags.Const) ||
    !declaration.initializer
  )
    return undefined;

  const resolved = await resolveNativeRouteInputExpression(
    project,
    declaration.initializer,
    query,
    visited,
  );

  if (!resolved) return undefined;

  return {
    ...resolved,
    bindings: Object.freeze([
      ...(alias.id === target.id ? [] : [alias]),
      target,
      ...resolved.bindings,
    ]),
  };
}

async function nativeRouteInputMemberValue(
  project: Project,
  member: NativeSymbol,
  query: NativeQuery,
  mapSourceSpan: RouteEntriesSourceSpanMapper,
): Promise<NativeRouteInputMemberValue | undefined> {
  const declarations = await Promise.all(
    member.declarations.map((item) => query(() => item.resolve(project))),
  );

  if (declarations.length !== member.declarations.length || declarations.length !== 1)
    return undefined;

  const declaration = declarations[0];

  if (!declaration) return undefined;

  const source = declaration.getSourceFile();
  const origin = mapSourceSpan(source.fileName, {
    start: declaration.getStart(source),
    end: declaration.getEnd(),
  });

  if (!origin) return undefined;

  const configuredValue = configuredValueNode(declaration);

  if (configuredValue) {
    const resolved = await resolveNativeRouteInputExpression(project, configuredValue, query);
    const valueSource = resolved?.expression.getSourceFile();
    const valueOrigin =
      resolved && valueSource
        ? mapSourceSpan(valueSource.fileName, {
            start: resolved.expression.getStart(valueSource),
            end: resolved.expression.getEnd(),
          })
        : undefined;

    return resolved
      ? Object.freeze({
          ...resolved,
          declaration,
          origin: Object.freeze({
            filename: origin.filename,
            span: Object.freeze({ ...origin.span }),
          }),
          ...(valueOrigin === undefined
            ? {}
            : {
                valueOrigin: Object.freeze({
                  filename: valueOrigin.filename,
                  span: Object.freeze({ ...valueOrigin.span }),
                }),
              }),
        })
      : undefined;
  }

  const type = await query(() => project.checker.getTypeOfSymbol(member));

  return type
    ? Object.freeze({
        expression: declaration,
        type,
        bindings: Object.freeze([]),
        declaration,
        origin: Object.freeze({
          filename: origin.filename,
          span: Object.freeze({ ...origin.span }),
        }),
      })
    : undefined;
}

function nativeRouteInputStringName(value: NativeRouteInputMemberValue): string | undefined {
  if (
    value.expression.kind !== SyntaxKind.StringLiteral &&
    value.expression.kind !== SyntaxKind.NoSubstitutionTemplateLiteral
  )
    return undefined;

  if (!(value.type.flags & TypeFlags.StringLike)) return undefined;

  return (value.expression as StringLikeNode).text;
}

function nativeRouteInputTypeIsExactlyUndefined(type: Type): boolean {
  return (
    (type.flags & TypeFlags.Undefined) !== 0 &&
    !type.isUnionType() &&
    !type.isIntersectionType() &&
    !(type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Null))
  );
}

async function nativeRouteInputsSchema(
  project: Project,
  schemaMember: NativeSymbol,
  schemaField: StaticRowFieldV1,
  schemaValue: NativeRouteInputMemberValue,
  expectedInputsType: Type,
  query: NativeQuery,
  mapSourceSpan: RouteEntriesSourceSpanMapper,
): Promise<NativeRouteInputsSchema | undefined> {
  const nonNullableInputsType = await query(() =>
    project.checker.getNonNullableType(expectedInputsType),
  );

  if (
    !nonNullableInputsType ||
    expectedInputsType.isErrorType() ||
    (await query(() => unresolvedContractType(nonNullableInputsType, query)))
  )
    return undefined;

  const expectedSchemaMember = await query(() =>
    project.checker.getPropertyOfType(nonNullableInputsType, "$schema"),
  );
  const expectedSchemaType = expectedSchemaMember
    ? await query(() => project.checker.getTypeOfSymbol(expectedSchemaMember))
    : undefined;
  const expectedNonNullable = expectedSchemaType
    ? await query(() => project.checker.getNonNullableType(expectedSchemaType))
    : undefined;

  if (
    !expectedSchemaType ||
    !expectedNonNullable ||
    expectedSchemaType.isErrorType() ||
    (await query(() => unresolvedContractType(expectedNonNullable, query))) ||
    (await query(() => unsupportedValueType(schemaValue.type, query))) ||
    !(await query(() => project.checker.isTypeAssignableTo(schemaValue.type, expectedNonNullable)))
  )
    return undefined;

  const standardMember = await query(() =>
    project.checker.getPropertyOfType(schemaValue.type, "~standard"),
  );

  if (!standardMember || standardMember.flags & SymbolFlags.Optional) return undefined;

  const schemaDeclarations = await Promise.all(
    schemaMember.declarations.map((item) => query(() => item.resolve(project))),
  );

  if (
    schemaDeclarations.length !== schemaMember.declarations.length ||
    !schemaDeclarations.includes(schemaValue.declaration)
  )
    return undefined;

  const standardValue = await nativeRouteInputMemberValue(
    project,
    standardMember,
    query,
    mapSourceSpan,
  );

  if (
    !standardValue ||
    standardValue.type.isErrorType() ||
    (await query(() => unresolvedContractType(standardValue.type, query))) ||
    (await query(() => unsupportedValueType(standardValue.type, query)))
  )
    return undefined;

  const validateMember = await query(() =>
    project.checker.getPropertyOfType(standardValue.type, "validate"),
  );
  const validateValue = validateMember
    ? await nativeRouteInputMemberValue(project, validateMember, query, mapSourceSpan)
    : undefined;

  if (
    !validateMember ||
    validateMember.flags & SymbolFlags.Optional ||
    !validateValue ||
    validateValue.type.isErrorType() ||
    (await query(() => unresolvedContractType(validateValue.type, query))) ||
    (await query(() => unsupportedValueType(validateValue.type, query)))
  )
    return undefined;

  const signatures = await query(() =>
    project.checker.getSignaturesOfType(validateValue.type, SignatureKind.Call),
  );

  if (signatures.length !== 1) return undefined;

  const validateSignature = signatures[0]!;
  const validateSignatureDeclaration = validateSignature.declaration
    ? await query(() => validateSignature.declaration!.resolve(project))
    : undefined;

  if (!validateSignatureDeclaration) return undefined;

  const validateSignatureSource = validateSignatureDeclaration.getSourceFile();
  const validateSignatureOrigin = mapSourceSpan(validateSignatureSource.fileName, {
    start: validateSignatureDeclaration.getStart(validateSignatureSource),
    end: validateSignatureDeclaration.getEnd(),
  });

  if (!validateSignatureOrigin) return undefined;

  return Object.freeze({
    declaration: schemaValue.declaration,
    schemaMember,
    origin: Object.freeze({
      filename: schemaField.typeOrigin.filename,
      span: Object.freeze({ ...schemaField.typeOrigin.span }),
    }),
    valueNode: schemaValue.expression,
    ...(schemaValue.valueOrigin === undefined ? {} : { valueOrigin: schemaValue.valueOrigin }),
    valueType: schemaValue.type,
    valueBindings: Object.freeze([...schemaValue.bindings]),
    standardMember,
    standardType: standardValue.type,
    validateMember,
    validateType: validateValue.type,
    validateSignature,
    validateSignatureDeclaration,
    validateSignatureOrigin: Object.freeze({
      filename: validateSignatureOrigin.filename,
      span: Object.freeze({ ...validateSignatureOrigin.span }),
    }),
  });
}

async function nativeRouteInputsArtifactBinding(
  project: Project,
  artifactFilename: string,
  expectedSource: string | undefined,
  route: NativeRouteLoadSource,
  inputsMember: NativeSymbol,
  inputsMemberNode: Node,
  query: NativeQuery,
): Promise<NativeRouteInputsArtifactInspection> {
  const artifactSource = await query(() => project.program.getSourceFile(artifactFilename));

  if (
    !artifactSource ||
    normalized(artifactSource.fileName) !== normalized(artifactFilename) ||
    artifactSource === route.sourceFile ||
    expectedSource === undefined ||
    artifactSource.text !== expectedSource
  )
    return {
      kind: "unproved",
      reason: "The route-input importer is not one exact source in this native project.",
    };

  const imports = artifactSource.statements.filter(
    (statement) => statement.kind === SyntaxKind.ImportDeclaration,
  );
  const variables = artifactSource.statements.filter(
    (statement) => statement.kind === SyntaxKind.VariableStatement,
  );
  const importStatement = imports[0] as ImportDeclarationNode | undefined;
  const variableStatement = variables[0] as VariableStatementNode | undefined;
  const declarationList = variableStatement?.declarationList as
    | VariableDeclarationListNode
    | undefined;
  const declaration = declarationList?.declarations?.[0] as VariableDeclarationNode | undefined;

  if (
    artifactSource.statements.length !== 2 ||
    imports.length !== 1 ||
    variables.length !== 1 ||
    !importStatement ||
    !variableStatement ||
    !(variableStatement.modifiers ?? []).some(
      (modifier) => modifier.kind === SyntaxKind.ExportKeyword,
    ) ||
    (variableStatement.modifiers ?? []).some(
      (modifier) => modifier.kind === SyntaxKind.DefaultKeyword,
    ) ||
    !declarationList ||
    declarationList.kind !== SyntaxKind.VariableDeclarationList ||
    !(declarationList.flags & NodeFlags.Const) ||
    declarationList.declarations?.length !== 1 ||
    !declaration?.name ||
    declaration.name.kind !== SyntaxKind.Identifier ||
    (declaration.name as StringLikeNode).text !== "routeInputs" ||
    !declaration.initializer
  )
    return {
      kind: "unproved",
      reason: "The route-input importer does not contain one exact exported const value.",
    };

  const initializer = declaration.initializer;

  if (initializer.kind !== SyntaxKind.PropertyAccessExpression)
    return {
      kind: "unproved",
      reason: "The routeInputs export does not directly read the authored route member.",
    };

  const memberAccess = initializer as PropertyAccessExpressionNode;
  const importedValue = importStatement.importClause as ImportClauseNode | undefined;
  const defaultImport = importedValue?.name;
  const importedName = defaultImport ? (defaultImport as StringLikeNode).text : undefined;
  const routeInputsName = memberAccess.name;

  if (
    !importedValue ||
    importedValue.phaseModifier === SyntaxKind.TypeKeyword ||
    importedValue.namedBindings ||
    !defaultImport ||
    defaultImport.kind !== SyntaxKind.Identifier ||
    !memberAccess.expression ||
    memberAccess.expression.kind !== SyntaxKind.Identifier ||
    (memberAccess.expression as StringLikeNode).text !== importedName ||
    !routeInputsName ||
    routeInputsName.kind !== SyntaxKind.Identifier ||
    (routeInputsName as StringLikeNode).text !== "inputs"
  )
    return {
      kind: "unproved",
      reason: "The routeInputs export does not read `.inputs` from one default route import.",
    };

  const moduleSpecifier = importStatement.moduleSpecifier;

  if (!moduleSpecifier || moduleSpecifier.kind !== SyntaxKind.StringLiteral)
    return {
      kind: "unproved",
      reason: "The route-input importer has no literal route module specifier.",
    };

  const routeDefaultImport = await query(() => project.checker.getSymbolAtLocation(defaultImport));

  if (!routeDefaultImport || !(routeDefaultImport.flags & SymbolFlags.Alias))
    return {
      kind: "unproved",
      reason: "The route-input default reference is not a native import alias.",
    };

  const routeDefaultTarget = await followAlias(project, routeDefaultImport, query);
  const routeDefaultDeclarations = await Promise.all(
    routeDefaultTarget.declarations.map((item) => query(() => item.resolve(project))),
  );
  const routeModule = await query(() => project.checker.getSymbolAtLocation(moduleSpecifier));
  const routeModuleDeclarations = routeModule
    ? await Promise.all(routeModule.declarations.map((item) => query(() => item.resolve(project))))
    : [];

  if (
    !routeDefaultDeclarations.includes(route.exportAssignment) ||
    !routeModule ||
    !routeModuleDeclarations.includes(route.sourceFile)
  )
    return {
      kind: "unproved",
      reason: "The route-input default import does not resolve to this exact authored route.",
    };

  const routeInputsMember = await query(() => project.checker.getSymbolAtLocation(routeInputsName));
  const originalInputDeclarations = await Promise.all(
    inputsMember.declarations.map((item) => query(() => item.resolve(project))),
  );
  const importedInputDeclarations = routeInputsMember
    ? await Promise.all(
        routeInputsMember.declarations.map((item) => query(() => item.resolve(project))),
      )
    : [];

  if (
    !routeInputsMember ||
    originalInputDeclarations.length !== inputsMember.declarations.length ||
    !originalInputDeclarations.includes(inputsMemberNode) ||
    importedInputDeclarations.length !== originalInputDeclarations.length ||
    importedInputDeclarations.some((item) => !item || !originalInputDeclarations.includes(item))
  )
    return {
      kind: "unproved",
      reason: "The generated `.inputs` read does not resolve to the route's own native member.",
    };

  const moduleSymbol = await query(() => project.checker.getSymbolAtLocation(artifactSource));
  const routeInputsExport = moduleSymbol
    ? await query(() => project.checker.getMemberInModuleExports(moduleSymbol, "routeInputs"))
    : undefined;
  const exportedDeclarations = routeInputsExport
    ? await Promise.all(
        routeInputsExport.declarations.map((item) => query(() => item.resolve(project))),
      )
    : [];
  const routeInputsType = await query(() => project.checker.getTypeAtLocation(initializer));

  if (!routeInputsExport || !exportedDeclarations.includes(declaration) || !routeInputsType)
    return {
      kind: "unproved",
      reason: "The route-input module export has no resolved native source/member/type join.",
    };

  const memberType = await query(() => project.checker.getTypeOfSymbol(inputsMember));

  if (
    !memberType ||
    !(await query(() => project.checker.isTypeAssignableTo(routeInputsType, memberType))) ||
    !(await query(() => project.checker.isTypeAssignableTo(memberType, routeInputsType)))
  )
    return {
      kind: "unproved",
      reason: "The generated routeInputs value type differs from the authored own inputs member.",
    };

  return {
    kind: "bound",
    binding: Object.freeze({
      sourceFile: artifactSource,
      importDeclaration: importStatement,
      routeDefaultImport,
      routeDefaultTarget,
      routeModule,
      routeInputsDeclaration: declaration,
      routeInputsExport,
      routeInputsMember,
      routeInputsType,
    }),
  };
}

function unprovedRouteInputs(
  filename: string,
  reason: string,
  sourceFile?: SourceFile,
  source?: NativeRouteLoadSource,
  value?: NativeRouteInputsDeclaration,
  _node?: Node,
  _mapOffset?: (offset: number) => number,
): CheckedRouteInputsResult {
  return Object.freeze({
    kind: "unproved",
    filename,
    reason,
    ...(sourceFile ? { sourceFile } : {}),
    ...(source ? { source } : {}),
    ...(value ? { value } : {}),
    diagnostics: Object.freeze([]),
  });
}

async function analyzeRouteEntries(
  project: Project,
  filename: string,
  nativeFilename: string,
  mapOffset: (offset: number) => number,
  source: NativeRouteLoadSource,
  routeLoadCapture: CheckingViewRouteLoadCapture | undefined,
  mapSourceSpan: RouteEntriesSourceSpanMapper,
  mode: RouteCheckingModeV1,
  query: NativeQuery,
): Promise<CheckedRouteEntriesResult> {
  const nativeSource = await query(() => project.program.getSourceFile(nativeFilename));

  if (
    !nativeSource ||
    nativeSource !== source.sourceFile ||
    normalized(nativeSource.fileName) !== normalized(nativeFilename)
  )
    return unprovedRouteEntries(
      filename,
      "The route entries declaration is not bound to this exact native source.",
      nativeSource,
      source,
    );

  const projections = routeLoadCapture?.projections ?? [];
  const projection = projections.length === 1 ? projections[0] : undefined;

  if (
    !routeLoadCapture ||
    !routeLoadCapture.complete ||
    routeLoadCapture.authoredSource.length === 0 ||
    !projection ||
    projection.routeMode !== mode ||
    projection.declarationTypeName !== (mode === "static" ? "StaticDeclaration" : "Declaration") ||
    !projection.routeId ||
    !projection.routePattern ||
    (mode === "static" && (!projection.staticLoadInputsType || !projection.staticInputsType))
  )
    return unprovedRouteEntries(
      filename,
      "The static entries source has no complete scanner-bound checking-view projection.",
      nativeSource,
      source,
    );

  if (source.configuration.kind !== SyntaxKind.ObjectLiteralExpression)
    return unprovedRouteEntries(
      filename,
      "The native route configuration is not an object literal.",
      nativeSource,
      source,
    );

  const configuration = source.configuration as ObjectLiteralExpressionNode;
  const properties = configuration.properties ?? [];

  if (
    properties.some((property) => property.kind === SyntaxKind.SpreadAssignment) ||
    properties.some(
      (property) => (property as NamedMemberNode).name?.kind === SyntaxKind.ComputedPropertyName,
    )
  )
    return unprovedRouteEntries(
      filename,
      "The native route configuration contains a spread or computed member.",
      nativeSource,
      source,
    );

  const entriesMembers = properties.filter((property) => {
    const name = (property as NamedMemberNode).name;

    return name !== undefined && staticMemberName(name, nativeSource) === "entries";
  });
  const nativeEntriesMember = await query(() =>
    project.checker.getPropertyOfType(source.configurationType, "entries"),
  );

  if (entriesMembers.length === 0)
    return nativeEntriesMember
      ? unprovedRouteEntries(
          filename,
          "The native route configuration type has entries without one own authored configuration member.",
          nativeSource,
          source,
        )
      : Object.freeze({
          kind: "absent",
          filename,
          source,
          diagnostics: Object.freeze([]),
        });

  if (entriesMembers.length !== 1 || !nativeEntriesMember)
    return unprovedRouteEntries(
      filename,
      "The native route configuration does not contain one unique own entries member.",
      nativeSource,
      source,
    );

  const entryMember = entriesMembers[0]!;
  const authoredEntrySpans = projection.entriesDeclarations;
  const authoredEntryStart = mapOffset(entryMember.getStart(nativeSource));
  const authoredEntryEnd = mapOffset(entryMember.getEnd());

  if (
    authoredEntrySpans.length !== 1 ||
    authoredEntrySpans[0]!.start !== authoredEntryStart ||
    authoredEntrySpans[0]!.end !== authoredEntryEnd
  )
    return unprovedRouteEntries(
      filename,
      "The entries member does not match the exact authored member captured by the checking view.",
      nativeSource,
      source,
    );

  const entryDeclarations = await Promise.all(
    nativeEntriesMember.declarations.map((declaration) =>
      query(() => declaration.resolve(project)),
    ),
  );

  if (
    entryDeclarations.length !== nativeEntriesMember.declarations.length ||
    !entryDeclarations.includes(entryMember)
  )
    return unprovedRouteEntries(
      filename,
      "The native entries symbol is not declared by this default route configuration member.",
      nativeSource,
      source,
    );

  const expectedEntriesMember = await query(() =>
    project.checker.getPropertyOfType(source.factoryConfigurationType, "entries"),
  );
  const expectedType = expectedEntriesMember
    ? await query(() => project.checker.getTypeOfSymbol(expectedEntriesMember))
    : undefined;
  const configuredValue = configuredValueNode(entryMember);
  const valueNode = configuredValue ? unwrapRouteExpression(configuredValue) : entryMember;
  const valueType = configuredValue
    ? await query(() => project.checker.getTypeAtLocation(valueNode))
    : await query(() => project.checker.getTypeOfSymbol(nativeEntriesMember));

  if (
    !expectedEntriesMember ||
    !expectedType ||
    !valueType ||
    (await query(() => unresolvedContractType(expectedType, query))) ||
    (await query(() => unsupportedValueType(valueType, query))) ||
    !(await query(() => project.checker.isTypeAssignableTo(valueType, expectedType)))
  )
    return unprovedRouteEntries(
      filename,
      "The native entries member is not assignable to the selected public route declaration contract.",
      nativeSource,
      source,
    );

  const callSignatures = await query(() =>
    project.checker.getSignaturesOfType(valueType, SignatureKind.Call),
  );

  if (callSignatures.length !== 1)
    return unprovedRouteEntries(
      filename,
      "The native entries member does not have one exact call signature.",
      nativeSource,
      source,
    );

  const signature = callSignatures[0]!;
  const signatureDeclaration = signature.declaration
    ? await query(() => signature.declaration!.resolve(project))
    : undefined;

  let callbackBodies: Node[] | undefined;
  let implementationSignature: NativeCallSignatures[number] | undefined;

  if (
    signatureDeclaration?.kind === SyntaxKind.FunctionType &&
    configuredValue === valueNode &&
    valueNode.kind === SyntaxKind.Identifier
  ) {
    callbackBodies = await routeLoadFunctionBodies(project, valueNode, query);
    const callbackFunction = callbackBodies.length === 1 ? callbackBodies[0] : undefined;

    implementationSignature = await checkedTypedEntriesImplementation(
      project,
      configuredValue,
      valueNode,
      valueType,
      signatureDeclaration,
      callbackFunction,
      nativeSource,
      query,
    );
  }

  if (
    !signatureDeclaration ||
    (!isRouteLoadFunction(signatureDeclaration) && !implementationSignature)
  )
    return unprovedRouteEntries(
      filename,
      "The native entries member does not resolve to one checked function body.",
      nativeSource,
      source,
    );

  callbackBodies ??= await routeLoadFunctionBodies(project, valueNode, query);
  const callbackBody =
    callbackBodies.length === 1 ? (callbackBodies[0] as FunctionBodyNode).body : undefined;
  const assertions: Node[] = [];

  if (callbackBody)
    routeLoadWalkNodes(callbackBody, (node) => {
      if (
        node.kind === SyntaxKind.AsExpression ||
        node.kind === SyntaxKind.TypeAssertionExpression ||
        node.kind === SyntaxKind.NonNullExpression
      )
        assertions.push(node);
    });

  let assertionsPreserveType = callbackBody !== undefined;

  for (const assertion of assertions) {
    const expression = (assertion as ExpressionWrapperNode).expression;
    const assertedType = await query(() => project.checker.getTypeAtLocation(assertion));

    if (
      assertion.kind === SyntaxKind.AsExpression &&
      (assertion as SatisfiesExpressionNode).type?.getText(assertion.getSourceFile()) === "const"
    )
      continue;

    const expressionType = expression
      ? await query(() => project.checker.getTypeAtLocation(expression))
      : undefined;

    if (
      !expressionType ||
      !assertedType ||
      expressionType.isErrorType() ||
      assertedType.isErrorType() ||
      !(await query(() => project.checker.isTypeAssignableTo(expressionType, assertedType))) ||
      !(await query(() => project.checker.isTypeAssignableTo(assertedType, expressionType)))
    ) {
      assertionsPreserveType = false;
      break;
    }
  }

  if (!callbackBody || !assertionsPreserveType)
    return unprovedRouteEntries(
      filename,
      "The native entries callback body is missing or relies on a type-changing assertion.",
      nativeSource,
      source,
    );

  const declaredRows = await readNativeEntriesRows(
    project,
    signature,
    callbackBody,
    query,
    mapSourceSpan,
  );

  if (declaredRows.kind === "unproved")
    return unprovedRouteEntries(filename, declaredRows.reason, nativeSource, source);

  const implementationRows = implementationSignature
    ? await readNativeEntriesRows(
        project,
        implementationSignature,
        callbackBody,
        query,
        mapSourceSpan,
      )
    : undefined;

  if (implementationRows?.kind === "unproved")
    return unprovedRouteEntries(filename, implementationRows.reason, nativeSource, source);

  if (
    implementationRows &&
    !(await query(() =>
      project.checker.isTypeAssignableTo(implementationRows.returnType, declaredRows.returnType),
    ))
  )
    return unprovedRouteEntries(
      filename,
      "The native entries implementation return does not match the declared return type.",
      nativeSource,
      source,
    );

  if (implementationRows?.noRowsByType && !implementationRows.directEmptyRows)
    return unprovedRouteEntries(
      filename,
      "The native entries implementation has an empty type without a direct empty return.",
      nativeSource,
      source,
    );

  const { returnType, rowTypes, emptyRows } = declaredRows;
  const dimensions =
    implementationRows && !implementationRows.noRowsByType
      ? Object.freeze({
          search: retainDeclaredEntriesShape(
            declaredRows.dimensions.search,
            implementationRows.dimensions.search,
          ),
          inputs: retainDeclaredEntriesShape(
            declaredRows.dimensions.inputs,
            implementationRows.dimensions.inputs,
          ),
        })
      : declaredRows.dimensions;

  const value: NativeRouteEntriesValue = Object.freeze({
    ...source,
    mode,
    entriesMember: nativeEntriesMember,
    valueNode,
    valueType,
    expectedType,
    callSignatures: Object.freeze([...callSignatures]),
    returnType,
    rowState: emptyRows || implementationRows?.noRowsByType ? "empty" : "typed",
    rowTypes: Object.freeze([...rowTypes]),
    dimensions,
  });

  return Object.freeze({
    kind: "declared",
    filename,
    value,
    diagnostics: Object.freeze([]),
  });
}

function unprovedRouteEntries(
  filename: string,
  message: string,
  sourceFile?: SourceFile,
  source?: NativeRouteLoadSource,
): CheckedRouteEntriesResult {
  return Object.freeze({
    kind: "unproved",
    filename,
    reason: message,
    ...(sourceFile ? { sourceFile } : {}),
    ...(source ? { source } : {}),
    diagnostics: Object.freeze([]),
  });
}

async function staticRowShape(
  project: Project,
  type: Type,
  query: NativeQuery,
  mapSourceSpan: RouteEntriesSourceSpanMapper,
): Promise<StaticRowShapeV1> {
  if (type.isErrorType()) return Object.freeze({ kind: "open", reason: "unresolved" });
  if (type.flags & TypeFlags.Any) return Object.freeze({ kind: "open", reason: "any" });
  if (type.flags & TypeFlags.Unknown) return Object.freeze({ kind: "open", reason: "unknown" });

  if (!(type.flags & TypeFlags.Object) || type.isUnionType() || type.isIntersectionType())
    return Object.freeze({ kind: "open", reason: "non-record" });

  const indexes = await query(() => project.checker.getIndexInfosOfType(type));

  if (indexes.length > 0) return Object.freeze({ kind: "open", reason: "index-signature" });

  const properties = await query(() => project.checker.getPropertiesOfType(type));
  const fields: StaticRowFieldV1[] = [];

  for (const property of properties) {
    const name = String(property.name);
    const declarations = await Promise.all(
      property.declarations.map((declaration) => query(() => declaration.resolve(project))),
    );

    if (
      name.startsWith("__@") ||
      name.startsWith("__#") ||
      declarations.length !== 1 ||
      !declarations[0]
    )
      return Object.freeze({ kind: "open", reason: "unresolved" });

    const declaration = declarations[0]!;
    const source = declaration.getSourceFile();
    const sourceOrigin = mapSourceSpan(source.fileName, {
      start: declaration.getStart(source),
      end: declaration.getEnd(),
    });

    if (!sourceOrigin) return Object.freeze({ kind: "open", reason: "unresolved" });
    const kind =
      declaration.kind === SyntaxKind.PropertyAssignment ||
      declaration.kind === SyntaxKind.ShorthandPropertyAssignment
        ? "inferred"
        : "property";

    fields.push(
      Object.freeze({
        name,
        required: (property.flags & SymbolFlags.Optional) === 0,
        typeOrigin: Object.freeze({
          kind,
          filename: sourceOrigin.filename,
          span: Object.freeze({ ...sourceOrigin.span }),
        }),
      }),
    );
  }

  return Object.freeze({ kind: "closed", fields: Object.freeze(fields) });
}

/** Native value references retained from one authenticated StaticPage default parameter. */
export interface NativeStaticPagePropsEvidence {
  /** Exact page SourceFile retained by the queried Program. */
  readonly sourceFile: SourceFile;
  /** Default-export declaration or expression whose call signature owns the props parameter. */
  readonly defaultExport: Node;
  /** Default component parameter whose source range matches the captured authored alias. */
  readonly defaultParameter: Node;
  /** Checker-only alias copied from the authored parameter annotation. */
  readonly authoredPropsAlias: Node;
  /** Native type of the authored StaticPage.Props parameter. */
  readonly propsType: Type;
  /** Native type of the actual body-facing params property. */
  readonly paramsType: Type;
  /** Native type of the actual body-facing inputs property. */
  readonly propsInputsType: Type;
  /** Property carrying the runtime-authenticated StaticPage props brand. */
  readonly brandProperty: NativeSymbol;
  /** Non-null payload of the trusted static page brand. */
  readonly brandType: Type;
  /** Authored route-pattern type carried by that brand. */
  readonly patternType: Type;
  /** Authored input type carried by that brand. */
  readonly inputsType: Type;
}

/** Same-Program result for one scanner-selected StaticPage module. */
export type CheckedStaticPagePropsResult =
  | {
      /** StaticPage brand, authored type and closed/open inputs shape were read from the Program. */
      readonly kind: "proved";
      /** Authored page path passed to the reader. */
      readonly filename: string;
      /** Scanner pattern matched by the native branded literal. */
      readonly pattern: string;
      /** Native params property shape, checked against the scanner parameter names. */
      readonly params: StaticRowShapeV1;
      /** Authored StaticPage input shape; open facts remain open. */
      readonly inputs: StaticRowShapeV1;
      /** Native source and types valid only while the owning Program is active. */
      readonly native: NativeStaticPagePropsEvidence;
    }
  | {
      /** The live source did not establish the required StaticPage contract. */
      readonly kind: "unproved";
      /** Authored page path passed to the reader. */
      readonly filename: string;
      /** Specific source, scanner or checker condition that prevented qualification. */
      readonly reason: string;
    };

/** Resolve the default Page's own parameter in the caller's live native Project. */
export async function readNativeDefaultPageParameter(
  project: Project,
  source: SourceFile,
  isActive: () => boolean,
  form: "signature" | "implementation" = "signature",
): Promise<
  | {
      readonly kind: "bound";
      readonly defaultExport: Node;
      readonly parameter: Node;
      readonly parameterTypeNode: Node;
    }
  | { readonly kind: "unproved"; readonly reason: string }
> {
  const query = createNativeQuery(isActive);
  const defaultFunctions = source.statements.filter(
    (statement) =>
      statement.kind === SyntaxKind.FunctionDeclaration &&
      hasModifier(statement, SyntaxKind.ExportKeyword) &&
      hasModifier(statement, SyntaxKind.DefaultKeyword),
  );
  const defaultAssignments = source.statements.filter(
    (statement) =>
      statement.kind === SyntaxKind.ExportAssignment &&
      !(statement as ExportAssignmentNode).isExportEquals,
  );
  const defaults = [...defaultFunctions, ...defaultAssignments];

  if (defaults.length > 1)
    return {
      kind: "unproved",
      reason: "The native page does not have one supported default function export.",
    };

  let exportedType: Type | undefined;
  let defaultExport: Node | undefined = defaults[0];

  if (defaultExport) {
    const exportedValue =
      defaultExport.kind === SyntaxKind.ExportAssignment
        ? (defaultExport as ExportAssignmentNode).expression
        : defaultExport;

    if (exportedValue)
      exportedType = await query(() => project.checker.getTypeAtLocation(exportedValue));
  } else {
    const module = await query(() => project.checker.getSymbolAtLocation(source));
    const exported = module
      ? await query(() => project.checker.getMemberInModuleExports(module, "default"))
      : undefined;
    const specifier =
      exported && exported.flags & SymbolFlags.Alias && exported.declarations.length === 1
        ? await query(() => exported.declarations[0]!.resolve(project))
        : undefined;
    const statement = specifier?.parent?.parent;

    if (
      !exported ||
      !specifier ||
      !isExportSpecifier(specifier) ||
      specifier.isTypeOnly ||
      specifier.getSourceFile() !== source ||
      !statement ||
      !isExportDeclaration(statement) ||
      statement.isTypeOnly ||
      statement.moduleSpecifier
    )
      return {
        kind: "unproved",
        reason: "The native page does not have one supported local default export.",
      };

    const target = await followAlias(project, exported, query);

    if (!(target.flags & SymbolFlags.Alias))
      exportedType = await query(() => project.checker.getTypeOfSymbol(target));

    defaultExport = specifier;
  }

  if (
    !exportedType ||
    exportedType.isErrorType() ||
    exportedType.flags & (TypeFlags.Any | TypeFlags.Unknown)
  )
    return {
      kind: "unproved",
      reason: "The default page value has no resolved native callable type.",
    };

  const signatures = await query(() =>
    project.checker.getSignaturesOfType(exportedType, SignatureKind.Call),
  );

  const firstSignature = signatures[0]?.declaration;

  if (!firstSignature || (form === "signature" && signatures.length !== 1))
    return {
      kind: "unproved",
      reason: "The default page value does not have one exact native call signature.",
    };

  let declaration = await query(() => firstSignature.resolve(project));

  if (form === "implementation" && declaration)
    declaration = await readNativePageImplementation(
      project,
      source,
      declaration,
      signatures,
      query,
    );

  const callable = declaration as DefaultPageFunctionNode | undefined;
  const parameters = callable?.parameters ?? [];
  const first = parameters[0];
  const receiver =
    first &&
    isParameterDeclaration(first) &&
    isIdentifier(first.name) &&
    first.name.text === "this";
  const parameter = parameters[receiver ? 1 : 0] as DefaultPageParameterNode | undefined;
  const parameterTypeNode = parameter?.type;
  const declarationSource = declaration?.getSourceFile();

  if (
    !declaration ||
    declarationSource !== source ||
    callable?.typeParameters?.length ||
    parameters.length !== (receiver ? 2 : 1) ||
    !parameter ||
    parameter.dotDotDotToken ||
    !parameterTypeNode
  )
    return {
      kind: "unproved",
      reason: "The default page signature is generic or has no one explicit props annotation.",
    };

  return { kind: "bound", defaultExport, parameter, parameterTypeNode };
}

async function readNativePageImplementation(
  project: Project,
  source: SourceFile,
  declaration: Node,
  signatures: NativeCallSignatures,
  query: NativeQuery,
): Promise<Node | undefined> {
  if (declaration.getSourceFile() !== source) return undefined;

  if (declaration.kind !== SyntaxKind.FunctionDeclaration)
    return signatures.length === 1 &&
      (declaration.kind === SyntaxKind.FunctionExpression ||
        declaration.kind === SyntaxKind.ArrowFunction)
      ? declaration
      : undefined;

  const callable = declaration as DefaultPageFunctionNode;

  if (signatures.length === 1 && callable.body) return declaration;

  const name = callable.name;

  if (!name) return undefined;

  const symbol = await query(() => project.checker.getSymbolAtLocation(name));

  if (!symbol) return undefined;

  const declarations = await Promise.all(
    symbol.declarations.map((handle) => query(() => handle.resolve(project))),
  );

  if (!declarations.includes(declaration)) return undefined;

  for (const signature of signatures.slice(1)) {
    const handle = signature.declaration;
    const overload = handle && (await query(() => handle.resolve(project)));

    if (!overload || overload.getSourceFile() !== source || !declarations.includes(overload))
      return undefined;
  }

  const implementations = declarations.filter(
    (candidate) =>
      candidate?.kind === SyntaxKind.FunctionDeclaration &&
      candidate.getSourceFile() === source &&
      (candidate as DefaultPageFunctionNode).body,
  );

  return implementations.length === 1 ? implementations[0] : undefined;
}

/**
 * Read the authored StaticPage props type in one actual native checking Program.
 * The checker-only alias is accepted only when its mapped source span is the actual default
 * component parameter annotation; matching names or generated declarations alone are not proof.
 * @internal Call only from the active static CheckingSession reader.
 * @param project Exact native project that checked the static page view.
 * @param filename Authored page filename reported by the scanner-owned source.
 * @param nativeFilename Exact page source path retained by the Program.
 * @param authoredSource Original captured page source used to create its checking view.
 * @param expectedPattern Exact route pattern from the route scanner.
 * @param expectedParameters Parameter names from that scanner route node.
 * @param mapSourceSpan Maps generated/native declaration ranges back to authored files.
 * @param isActive Whether the owning checking session is still live.
 * @returns The trusted authored input shape and same-Program source/type references, or an unproved reason.
 */
export async function analyzeStaticPagePropsInProject(
  project: Project,
  filename: string,
  nativeFilename: string,
  authoredSource: string,
  expectedPattern: string,
  expectedParameters: readonly string[],
  mapSourceSpan: RouteEntriesSourceSpanMapper,
  isActive: () => boolean,
): Promise<CheckedStaticPagePropsResult> {
  const unproved = (reason: string): CheckedStaticPagePropsResult =>
    Object.freeze({ kind: "unproved", filename, reason });
  const query = createNativeQuery(isActive);

  try {
    const source = await query(() => project.program.getSourceFile(nativeFilename));

    if (!source || normalized(source.fileName) !== normalized(nativeFilename))
      return unproved("The static page is not one exact source in the active native Program.");

    const capture = authoredDefaultPagePropsCapture(nativeFilename, authoredSource);

    if (!capture.complete)
      return unproved("The authored default page props annotation is unsupported or ambiguous.");

    const defaultParameter = await readNativeDefaultPageParameter(project, source, isActive);

    if (defaultParameter.kind === "unproved") return unproved(defaultParameter.reason);

    const { defaultExport, parameter, parameterTypeNode } = defaultParameter;

    const aliases = source.statements.filter(
      (statement) =>
        statement.kind === SyntaxKind.TypeAliasDeclaration &&
        (statement as TypeAliasNode).name?.getText(source) === capture.alias,
    );
    const authoredPropsAlias = aliases.length === 1 ? (aliases[0] as TypeAliasNode) : undefined;
    const aliasTypeNode = authoredPropsAlias?.type;

    if (!authoredPropsAlias || !aliasTypeNode)
      return unproved(
        "The exact authored props capture alias is missing from the native page view.",
      );

    const aliasOrigin = mapSourceSpan(source.fileName, {
      start: aliasTypeNode.getStart(source),
      end: aliasTypeNode.end,
    });
    const parameterOrigin = mapSourceSpan(source.fileName, {
      start: parameterTypeNode.getStart(source),
      end: parameterTypeNode.end,
    });

    if (
      !aliasOrigin ||
      !parameterOrigin ||
      aliasOrigin.filename !== parameterOrigin.filename ||
      aliasOrigin.span.start !== parameterOrigin.span.start ||
      aliasOrigin.span.end !== parameterOrigin.span.end
    )
      return unproved(
        "The captured props alias does not map to the actual default parameter annotation.",
      );

    const propsType = await query(() => project.checker.getTypeAtLocation(parameterTypeNode));

    if (
      !propsType ||
      propsType.isErrorType() ||
      propsType.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Never)
    )
      return unproved("The authored default page props annotation has no exact native type.");

    const props = await query(() => project.checker.getPropertiesOfType(propsType));

    if (props.some((property) => property.name === "queryParams" || property.name === "search"))
      return unproved("Static page props declare a request query or search dimension.");

    const paramsProperty = await query(() =>
      project.checker.getPropertyOfType(propsType, "params"),
    );
    const propsInputsProperty = await query(() =>
      project.checker.getPropertyOfType(propsType, "inputs"),
    );

    if (!paramsProperty || !propsInputsProperty)
      return unproved("The authored static page props do not expose both params and inputs.");

    const paramsType = await query(() => project.checker.getTypeOfSymbol(paramsProperty));
    const propsInputsType = await query(() => project.checker.getTypeOfSymbol(propsInputsProperty));

    if (
      !paramsType ||
      paramsType.isErrorType() ||
      paramsType.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Never) ||
      !propsInputsType ||
      propsInputsType.isErrorType() ||
      propsInputsType.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Never)
    )
      return unproved(
        "The authored static page params or inputs property has no exact native type.",
      );

    const brandSymbols = await trustedStaticPageBrandSymbols(project, query);

    if (brandSymbols.size === 0)
      return unproved(
        "The native project has no authenticated StaticPage props brand declaration.",
      );

    const brandProperty = await nativeStaticPageBrandProperty(
      project,
      propsType,
      brandSymbols,
      query,
    );

    if (!brandProperty)
      return unproved(
        "The default page props type does not carry the authenticated StaticPage brand.",
      );

    const brandedPropertyType = await query(() => project.checker.getTypeOfSymbol(brandProperty));
    const brandType = brandedPropertyType
      ? await query(() => project.checker.getNonNullableType(brandedPropertyType))
      : undefined;
    const patternProperty = brandType
      ? await query(() => project.checker.getPropertyOfType(brandType, "pattern"))
      : undefined;
    const inputsProperty = brandType
      ? await query(() => project.checker.getPropertyOfType(brandType, "inputs"))
      : undefined;
    const patternType = patternProperty
      ? await query(() => project.checker.getTypeOfSymbol(patternProperty))
      : undefined;
    const inputsType = inputsProperty
      ? await query(() => project.checker.getTypeOfSymbol(inputsProperty))
      : undefined;
    const patternLiteral = patternType as (Type & { readonly value?: unknown }) | undefined;

    if (
      !brandType ||
      !patternType ||
      patternType.isErrorType() ||
      !(patternType.flags & TypeFlags.StringLiteral) ||
      patternLiteral?.value !== expectedPattern ||
      !inputsType ||
      inputsType.isErrorType() ||
      inputsType.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Never)
    )
      return unproved(
        "The trusted StaticPage brand does not carry the scanner pattern and a resolved input type.",
      );

    const params = await staticRowShape(project, paramsType, query, mapSourceSpan);
    const inputs = await staticRowShape(project, inputsType, query, mapSourceSpan);
    const propsInputs = await staticRowShape(project, propsInputsType, query, mapSourceSpan);

    if (!staticRowNamesMatch(params, expectedParameters))
      return unproved(
        "The authored static page params shape does not match the scanner route parameters.",
      );

    if (!staticRowShapeEvidenceMatches(inputs, propsInputs))
      return unproved(
        "The authored static page inputs property disagrees with its trusted StaticPage brand.",
      );

    const native: NativeStaticPagePropsEvidence = Object.freeze({
      sourceFile: source,
      defaultExport,
      defaultParameter: parameter,
      authoredPropsAlias,
      propsType,
      paramsType,
      propsInputsType,
      brandProperty,
      brandType,
      patternType,
      inputsType,
    });

    return Object.freeze({
      kind: "proved",
      filename,
      pattern: expectedPattern,
      params,
      inputs,
      native,
    });
  } catch (error) {
    if (error === inactiveCheckingSession)
      return unproved("The static page checking session was disposed during native analysis.");

    throw error;
  }
}

async function trustedStaticPageBrandSymbols(
  project: Project,
  query: NativeQuery,
): Promise<ReadonlySet<number>> {
  const names = await query(() => project.program.getSourceFileNames());
  const declarations = names.filter((filename) =>
    filename.replaceAll("\\", "/").endsWith("/.hesperia/jsx.d.ts"),
  );

  if (declarations.length !== 1) return new Set();

  const jsxSource = await query(() => project.program.getSourceFile(declarations[0]!));

  if (!jsxSource) return new Set();

  const qualifiers: Node[] = [];
  const collect = (node: Node): void => {
    if (node.kind === SyntaxKind.ImportType) {
      const imported = node as ImportTypePageNode;

      if (
        imported.argument?.getText(jsxSource) === '"hesperia/runtime"' &&
        imported.qualifier?.getText(jsxSource) === "StaticPagePropsBrand"
      )
        qualifiers.push(imported.qualifier);
    }

    node.forEachChild(collect);
  };

  collect(jsxSource);

  if (qualifiers.length !== 1) return new Set();

  const imported = await query(() => project.checker.getSymbolAtLocation(qualifiers[0]!));

  if (!imported) return new Set();

  const target = await query(() => project.checker.getAliasedSymbol(imported));
  const brands = new Set<number>();

  for (const handle of target.declarations) {
    const declaration = (await query(() => handle.resolve(project))) as TypeAliasNode | undefined;

    if (!declaration || declaration.kind !== SyntaxKind.TypeAliasDeclaration || !declaration.type)
      continue;

    const expressions: Node[] = [];
    const collectBrands = (node: Node): void => {
      if (node.kind === SyntaxKind.PropertySignature) {
        const property = node as NamedPageDeclarationNode;
        const name = property.name as ComputedPageNameNode | undefined;

        if (name?.kind === SyntaxKind.ComputedPropertyName && name.expression)
          expressions.push(name.expression);
      }

      node.forEachChild(collectBrands);
    };

    collectBrands(declaration.type);

    for (const expression of expressions) {
      const brand = await query(() => project.checker.getSymbolAtLocation(expression));

      if (brand) brands.add(brand.id);
    }
  }

  return brands;
}

async function nativeStaticPageBrandProperty(
  project: Project,
  propsType: Type,
  brandSymbols: ReadonlySet<number>,
  query: NativeQuery,
): Promise<NativeSymbol | undefined> {
  const matches: NativeSymbol[] = [];

  for (const property of await query(() => project.checker.getPropertiesOfType(propsType))) {
    for (const handle of property.declarations) {
      const declaration = (await query(() => handle.resolve(project))) as
        | NamedPageDeclarationNode
        | undefined;
      const name = declaration?.name as ComputedPageNameNode | undefined;

      const expression = name?.expression;

      if (
        !declaration ||
        declaration.kind !== SyntaxKind.PropertySignature ||
        name?.kind !== SyntaxKind.ComputedPropertyName ||
        !expression
      )
        continue;

      const symbol = await query(() => project.checker.getSymbolAtLocation(expression));

      if (symbol && brandSymbols.has(symbol.id)) {
        matches.push(property);
        break;
      }
    }
  }

  return matches.length === 1 ? matches[0] : undefined;
}

function hasModifier(node: Node, kind: SyntaxKind): boolean {
  return ((node as DefaultPageFunctionNode).modifiers ?? []).some(
    (modifier) => modifier.kind === kind,
  );
}

function staticRowNamesMatch(shape: StaticRowShapeV1, expectedNames: readonly string[]): boolean {
  if (shape.kind !== "closed") return false;

  const actual = shape.fields.map((field) => field.name).sort();
  const expected = [...expectedNames].sort();

  return (
    actual.length === expected.length && actual.every((name, index) => name === expected[index])
  );
}

function staticRowShapeEvidenceMatches(left: StaticRowShapeV1, right: StaticRowShapeV1): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "open" && right.kind === "open") return left.reason === right.reason;
  if (left.kind === "open" || right.kind === "open") return false;

  const leftFields = [...left.fields].sort((a, b) => a.name.localeCompare(b.name));
  const rightFields = [...right.fields].sort((a, b) => a.name.localeCompare(b.name));

  return (
    leftFields.length === rightFields.length &&
    leftFields.every(
      (field, index) =>
        field.name === rightFields[index]!.name && field.required === rightFields[index]!.required,
    )
  );
}

/** @internal Merge native row shapes while preserving open evidence and field origins.
 * @param shapes Same-session row shapes derived from native types.
 * @returns The combined closed fields, or the first open shape when any dimension is unproved.
 */
export function mergeStaticRowShapes(shapes: readonly StaticRowShapeV1[]): StaticRowShapeV1 {
  if (shapes.length === 0) return Object.freeze({ kind: "open", reason: "non-record" });
  const open = shapes.find((shape) => shape.kind === "open");

  if (open) return open;

  const closed = shapes as readonly Extract<StaticRowShapeV1, { readonly kind: "closed" }>[];
  const fields = new Map<string, StaticRowFieldV1>();

  for (const shape of closed)
    for (const field of shape.fields) if (!fields.has(field.name)) fields.set(field.name, field);

  return Object.freeze({
    kind: "closed",
    fields: Object.freeze(
      [...fields.values()].map((field) =>
        Object.freeze({
          ...field,
          required: closed.every((shape) =>
            shape.fields.some((candidate) => candidate.name === field.name && candidate.required),
          ),
        }),
      ),
    ),
  });
}

async function analyzeRouteLoad(
  project: Project,
  filename: string,
  nativeFilename: string,
  mapOffset: (offset: number) => number,
  query: NativeQuery,
  routeLoadCapture?: CheckingViewRouteLoadCapture,
  markupHelper?: RouteLoadMarkupHelper,
): Promise<CheckedRouteLoadResult> {
  const source = await query(() => project.program.getSourceFile(nativeFilename));

  if (!source || normalized(source.fileName) !== normalized(nativeFilename))
    return unproved(filename, "The native project does not contain this exact route source.");

  const assignments = source.statements.filter(
    (statement) =>
      statement.kind === SyntaxKind.ExportAssignment &&
      !(statement as ExportAssignmentNode).isExportEquals,
  );

  if (assignments.length !== 1)
    return unproved(
      filename,
      "The route source does not have one native default export assignment.",
      source,
    );

  const exportAssignment = assignments[0]!;
  const routeExpression = (exportAssignment as ExportAssignmentNode).expression;

  if (!routeExpression || routeExpression.kind !== SyntaxKind.CallExpression)
    return unproved(
      filename,
      "The native default export is not a route factory call.",
      source,
      exportAssignment,
      mapOffset,
    );

  const routeCall = routeExpression as CallExpressionNode;
  const argumentsList = routeCall.arguments ?? [];
  const configurationArgument = argumentsList.length === 1 ? argumentsList[0] : undefined;

  if (!configurationArgument)
    return unproved(
      filename,
      "The native route factory call does not have one configuration argument.",
      source,
      routeExpression,
      mapOffset,
    );

  const routeFactory = await query(() =>
    importedRouteFactory(project, source, routeCall.expression, query),
  );

  if (!routeFactory)
    return unproved(
      filename,
      "The default route call is not bound to the Hesperia routing factory.",
      source,
      routeExpression,
      mapOffset,
    );

  const configuration =
    configurationArgument.kind === SyntaxKind.ObjectLiteralExpression
      ? configurationArgument
      : await projectedRouteConfiguration(
          project,
          source,
          routeCall,
          configurationArgument,
          routeFactory,
          routeLoadCapture,
          query,
        );

  if (!configuration)
    return unproved(
      filename,
      "The native route configuration is not an object literal or an authenticated checking-view projection.",
      source,
      configurationArgument,
      mapOffset,
    );

  const configurationType = await query(() =>
    project.checker.getTypeAtLocation(configurationArgument),
  );

  if (!configurationType || (await query(() => unresolvedContractType(configurationType, query))))
    return unproved(
      filename,
      "The native checker could not resolve the route configuration type.",
      source,
      configuration,
      mapOffset,
    );

  const configurationNode = configuration as ObjectLiteralExpressionNode;
  const properties = configurationNode.properties ?? [];
  const resolvedRouteSignature = await query(() => project.checker.getResolvedSignature(routeCall));
  const resolvedRouteDeclaration = resolvedRouteSignature?.declaration
    ? await query(() => resolvedRouteSignature.declaration!.resolve(project))
    : undefined;
  const routeFactoryDeclarations = await Promise.all(
    routeFactory.declarations.map((declaration) => query(() => declaration.resolve(project))),
  );
  const selectedRouteFactorySignature =
    resolvedRouteDeclaration &&
    routeFactoryDeclarations.some((declaration) => declaration === resolvedRouteDeclaration)
      ? resolvedRouteSignature
      : undefined;
  const parameterType = selectedRouteFactorySignature
    ? await query(() => project.checker.getParameterType(selectedRouteFactorySignature, 0))
    : undefined;

  if (
    !resolvedRouteSignature ||
    !selectedRouteFactorySignature ||
    !parameterType ||
    (await query(() => unresolvedContractType(parameterType, query)))
  )
    return unproved(
      filename,
      "The native default call is not bound to one resolved Hesperia route overload configuration signature.",
      source,
      routeExpression,
      mapOffset,
    );

  const base: NativeRouteLoadSource = Object.freeze({
    sourceFile: source,
    exportAssignment,
    routeFactory,
    configuration,
    configurationType,
    factoryConfigurationType: parameterType,
  });

  if (properties.some((property) => property.kind === SyntaxKind.SpreadAssignment))
    return unproved(
      filename,
      "The route configuration contains an unsupported spread member.",
      source,
      configuration,
      mapOffset,
      undefined,
      base,
    );

  if (
    properties.some((property) => {
      const name = (property as NamedMemberNode).name;

      return name?.kind === SyntaxKind.ComputedPropertyName;
    })
  )
    return unproved(
      filename,
      "The route configuration contains a computed member name.",
      source,
      configuration,
      mapOffset,
      undefined,
      base,
    );

  const loadMembers = properties.filter((property) => {
    const member = property as NamedMemberNode;

    return member.name !== undefined && staticMemberName(member.name, source!) === "load";
  });

  if (loadMembers.length === 0) {
    const prototypeMember = properties.some((property) => {
      const name = (property as NamedMemberNode).name;

      return name !== undefined && staticMemberName(name, source!) === "__proto__";
    });

    if (prototypeMember)
      return unproved(
        filename,
        "The native configuration may inherit a load member that has no unique authored declaration.",
        source,
        configuration,
        mapOffset,
        undefined,
        base,
      );

    // Source-level absence is valid only when the native config type also has no load property.
    const nativeLoadMember = await query(() =>
      project.checker.getPropertyOfType(configurationType, "load"),
    );

    if (nativeLoadMember)
      return unproved(
        filename,
        "The native configuration type has a load member without one unique authored property.",
        source,
        configuration,
        mapOffset,
        undefined,
        base,
      );

    return Object.freeze({
      kind: "absent",
      filename,
      source: base,
      diagnostics: Object.freeze([]),
    });
  }

  if (loadMembers.length !== 1)
    return unproved(
      filename,
      "The route configuration has ambiguous load members.",
      source,
      loadMembers[0],
      mapOffset,
      undefined,
      base,
    );

  const loadMember = loadMembers[0]!;
  const expectedLoadMember = parameterType
    ? await query(() => project.checker.getPropertyOfType(parameterType, "load"))
    : undefined;
  const expectedType = expectedLoadMember
    ? await query(() => project.checker.getTypeOfSymbol(expectedLoadMember))
    : undefined;

  if (!expectedLoadMember || !expectedType)
    return unproved(
      filename,
      "The native route factory does not expose a resolved public load type.",
      source,
      loadMember,
      mapOffset,
      undefined,
      base,
    );

  const declaredLoadMember = await query(() =>
    project.checker.getPropertyOfType(configurationType, "load"),
  );

  if (!declaredLoadMember)
    return unproved(
      filename,
      "The native load property does not resolve to the actual default configuration member.",
      source,
      loadMember,
      mapOffset,
      undefined,
      base,
    );

  let actualDeclaration = false;

  for (const handle of declaredLoadMember.declarations)
    if ((await query(() => handle.resolve(project))) === loadMember) actualDeclaration = true;

  if (!actualDeclaration)
    return unproved(
      filename,
      "The native load symbol is not declared by the default configuration member.",
      source,
      loadMember,
      mapOffset,
      undefined,
      base,
    );

  const configuredValue = configuredValueNode(loadMember);
  const valueNode = configuredValue ?? loadMember;
  const valueType = configuredValue
    ? await query(() => project.checker.getTypeAtLocation(configuredValue))
    : await query(() => project.checker.getTypeOfSymbol(declaredLoadMember));

  if (!valueType)
    return unproved(
      filename,
      "The native checker did not return a type for the route load member.",
      source,
      loadMember,
      mapOffset,
      undefined,
      base,
    );

  const callSignatures = await query(() =>
    project.checker.getSignaturesOfType(valueType, SignatureKind.Call),
  );
  const value: NativeRouteLoadValue = Object.freeze({
    ...base,
    loadMember: declaredLoadMember,
    valueNode,
    valueType,
    expectedType,
    callSignatures: Object.freeze([...callSignatures]),
  });

  if (await query(() => unsupportedValueType(valueType, query)))
    return unproved(
      filename,
      "The native route load type is any, unknown, erroneous, or nullable.",
      source,
      loadMember,
      mapOffset,
      value,
    );

  if (callSignatures.length === 0)
    return nonCallable(filename, value, loadMember, source, mapOffset);

  if (await query(() => unresolvedContractType(expectedType, query)))
    return unproved(
      filename,
      "The native route factory has no usable public load-context type.",
      source,
      loadMember,
      mapOffset,
      value,
    );

  if (!(await query(() => project.checker.isTypeAssignableTo(valueType, expectedType))))
    return unproved(
      filename,
      "The route load signatures are incompatible with the public Route.Load type.",
      source,
      loadMember,
      mapOffset,
      value,
    );

  const transfer = await routeLoaderReturnTypesAdmitted(
    project,
    value,
    query,
    routeLoadCapture,
    markupHelper,
  );

  if (!transfer.admitted)
    return unproved(
      filename,
      transfer.message,
      source,
      transfer.node ?? loadMember,
      mapOffset,
      value,
      base,
    );

  return Object.freeze({
    kind: "callable",
    filename,
    value,
    diagnostics: Object.freeze([]),
  });
}

/** @internal Create a fail-closed refusal when no native route evidence can be read. */
export function unprovedRouteLoad(filename: string, message: string): CheckedRouteLoadResult {
  return unproved(filename, message);
}

async function routeFactoryHasStringDefaultPattern(
  project: Project,
  routeFactory: NativeSymbol,
  query: NativeQuery,
): Promise<boolean> {
  const factoryType = await query(() => project.checker.getTypeOfSymbol(routeFactory));
  const signatures = factoryType
    ? await query(() => project.checker.getSignaturesOfType(factoryType, SignatureKind.Call))
    : [];

  for (const signature of signatures) {
    const declarationHandle = signature.declaration;

    if (!declarationHandle) continue;

    const declaration = await query(() => declarationHandle.resolve(project));

    if (!declaration || declaration.kind !== SyntaxKind.FunctionDeclaration) continue;

    const declarationFile = declaration.getSourceFile();
    const factoryDeclaration = declaration as RouteFactoryDeclarationNode;
    const typeParameters = factoryDeclaration.typeParameters ?? [];
    const parameters = factoryDeclaration.parameters ?? [];

    if (
      !declarationFile ||
      (typeParameters.length !== 2 && typeParameters.length !== 5) ||
      parameters.length !== 1
    )
      continue;

    const patternParameter = typeParameters[0] as RouteFactoryTypeParameterNode;
    const configurationParameter = typeParameters[
      typeParameters.length - 1
    ] as RouteFactoryTypeParameterNode;
    const patternName = patternParameter.name?.getText(declarationFile);
    const configurationName = configurationParameter.name?.getText(declarationFile);
    const parameterType = (parameters[0] as RouteFactoryParameterNode).type;

    if (
      !patternName ||
      !configurationName ||
      patternParameter.constraint?.getText(declarationFile) !== "string" ||
      patternParameter.default?.getText(declarationFile) !== "string" ||
      !parameterType
    )
      continue;

    let hasPatternInferenceSource = false;
    let hasConfigurationInferenceSource = false;

    routeLoadWalkNodes(parameterType, (item) => {
      if (item.kind !== SyntaxKind.Identifier) return;

      const name = item.getText(declarationFile);

      if (name === patternName) hasPatternInferenceSource = true;
      if (name === configurationName) hasConfigurationInferenceSource = true;
    });

    if (!hasPatternInferenceSource && hasConfigurationInferenceSource) return true;
  }

  return false;
}
async function projectedRouteConfiguration(
  project: Project,
  source: SourceFile,
  routeCall: CallExpressionNode,
  argument: Node,
  routeFactory: NativeSymbol,
  capture: CheckingViewRouteLoadCapture | undefined,
  query: NativeQuery,
): Promise<Node | undefined> {
  if (!capture || !capture.complete || capture.generatedSource !== source.text) return undefined;

  const callStart = routeCall.getStart(source);
  const projections = capture.projections.filter(
    (projection) =>
      projection.generatedCallSpan.start === callStart &&
      projection.generatedCallSpan.end === routeCall.end,
  );

  if (projections.length !== 1) return undefined;

  const projection = projections[0]!;
  const expectedDeclarationType =
    projection.routeMode === "static" ? "StaticDeclaration" : "Declaration";
  const generatedPatternSpan = projection.generatedConfigurationTypePatternSpan;
  const generatedConfigurationEnd = projection.generatedConfigurationBindingSpan.end;
  const staticDeclaration = projection.routeMode === "static";
  const explicitRouteTypeArgument = projection.explicitRouteTypeArgument;

  if (
    explicitRouteTypeArgument &&
    (projection.routeMode !== "request" ||
      projection.patternSource !== "authored" ||
      !projection.authoredPatternText)
  )
    return undefined;

  const patternText =
    projection.patternSource === "authored"
      ? explicitRouteTypeArgument
        ? "([" + projection.authoredPatternText + "] extends [infer P extends string] ? P : string)"
        : projection.authoredPatternText
      : projection.patternSource === "scanner"
        ? JSON.stringify(projection.routePattern)
        : "string";
  const authoredPatternGuard =
    projection.patternSource === "authored" && projection.authoredPatternText !== undefined
      ? routePatternEqualityGuardText(
          projection.authoredPatternText,
          projection.routePattern,
          explicitRouteTypeArgument,
          projection.authoredConfigurationTypeArgumentText,
        )
      : "";
  const requestEntriesDeclaration =
    projection.routeMode === "request" &&
    projection.entriesDeclarations.length > 0 &&
    projection.staticInputsType !== undefined;
  const requestLoaderTypeText = 'import("hesperia/routing").Route.Load';
  const staticEntriesContextType = 'import("hesperia/routing").Route.StaticInputs';
  const expectedTypeSuffix =
    (staticDeclaration
      ? ", " + projection.staticLoadInputsType + ", " + staticEntriesContextType + ">"
      : requestEntriesDeclaration
        ? ", " + requestLoaderTypeText + ", " + staticEntriesContextType + ">"
        : ">") + authoredPatternGuard;

  if (
    projection.declarationTypeName !== expectedDeclarationType ||
    generatedConfigurationEnd < generatedPatternSpan.end ||
    source.text.slice(generatedPatternSpan.end, generatedConfigurationEnd) !== expectedTypeSuffix
  )
    return undefined;

  if (staticDeclaration) {
    const loadSpan = projection.generatedConfigurationTypeLoadInputsSpan;
    const entriesSpan = projection.generatedConfigurationTypeInputsSpan;

    if (
      !projection.staticLoadInputsType ||
      !projection.staticInputsType ||
      !loadSpan ||
      !entriesSpan ||
      source.text.slice(loadSpan.start, loadSpan.end) !== projection.staticLoadInputsType ||
      source.text.slice(entriesSpan.start, entriesSpan.end) !== staticEntriesContextType
    )
      return undefined;
  } else if (requestEntriesDeclaration) {
    const loaderSpan = projection.generatedConfigurationTypeLoaderSpan;
    const entriesSpan = projection.generatedConfigurationTypeInputsSpan;

    if (
      !projection.staticInputsType ||
      !loaderSpan ||
      !entriesSpan ||
      source.text.slice(loaderSpan.start, loaderSpan.end) !== requestLoaderTypeText ||
      source.text.slice(entriesSpan.start, entriesSpan.end) !== staticEntriesContextType
    )
      return undefined;
  }

  const authoredPattern = projection.authoredPatternSpan;

  if (!patternText) return undefined;

  if (projection.patternSource === "authored") {
    if (
      !authoredPattern ||
      projection.authoredPatternText === undefined ||
      authoredPattern.start < projection.authoredCallSpan.start ||
      authoredPattern.end > projection.authoredCallSpan.end ||
      authoredPattern.end <= authoredPattern.start ||
      capture.authoredSource.slice(authoredPattern.start, authoredPattern.end) !==
        projection.authoredPatternText
    )
      return undefined;
  } else if (
    authoredPattern !== undefined ||
    projection.authoredPatternText !== undefined ||
    (projection.patternSource === "factory-default" &&
      !(await routeFactoryHasStringDefaultPattern(project, routeFactory, query)))
  ) {
    return undefined;
  }

  const authoredRouteTypeArgumentsSpan = projection.authoredRouteTypeArgumentsSpan;
  const authoredRouteTypeArgumentsText = projection.authoredRouteTypeArgumentsText;
  const authoredConfigurationTypeArgumentSpan = projection.authoredConfigurationTypeArgumentSpan;
  const authoredConfigurationTypeArgumentText = projection.authoredConfigurationTypeArgumentText;
  const hasAuthoredConfigurationTypeArgument = authoredRouteTypeArgumentsText !== undefined;

  if (
    hasAuthoredConfigurationTypeArgument !== (authoredRouteTypeArgumentsSpan !== undefined) ||
    hasAuthoredConfigurationTypeArgument !==
      (authoredConfigurationTypeArgumentSpan !== undefined) ||
    hasAuthoredConfigurationTypeArgument !==
      (authoredConfigurationTypeArgumentText !== undefined) ||
    (hasAuthoredConfigurationTypeArgument &&
      (!authoredRouteTypeArgumentsSpan ||
        !authoredConfigurationTypeArgumentSpan ||
        !authoredConfigurationTypeArgumentText ||
        authoredRouteTypeArgumentsSpan.start < projection.authoredCallSpan.start ||
        authoredRouteTypeArgumentsSpan.end > projection.authoredCallSpan.end ||
        authoredRouteTypeArgumentsSpan.end <= authoredRouteTypeArgumentsSpan.start ||
        authoredConfigurationTypeArgumentSpan.start < authoredRouteTypeArgumentsSpan.start ||
        authoredConfigurationTypeArgumentSpan.end > authoredRouteTypeArgumentsSpan.end ||
        authoredConfigurationTypeArgumentSpan.end <= authoredConfigurationTypeArgumentSpan.start ||
        capture.authoredSource.slice(
          authoredRouteTypeArgumentsSpan.start,
          authoredRouteTypeArgumentsSpan.end,
        ) !== authoredRouteTypeArgumentsText ||
        capture.authoredSource.slice(
          authoredConfigurationTypeArgumentSpan.start,
          authoredConfigurationTypeArgumentSpan.end,
        ) !== authoredConfigurationTypeArgumentText))
  )
    return undefined;

  const admissionArgument =
    !staticDeclaration &&
    projection.usesAdmissionWitness &&
    argument.kind === SyntaxKind.AsExpression
      ? (argument as SatisfiesExpressionNode).expression
      : argument.kind === SyntaxKind.Identifier
        ? argument
        : undefined;
  const authoredLength = capture.authoredSource.length;
  const authoredCall = projection.authoredCallSpan;
  const authoredConfiguration = projection.authoredConfigurationSpan;
  const generatedCall = projection.generatedCallSpan;
  const generatedConfiguration = projection.generatedConfigurationSpan;
  const generatedPattern = projection.generatedConfigurationTypePatternSpan;
  const generatedIdentifier = projection.generatedConfigurationIdentifierSpan;
  const generatedTypeArguments = projection.generatedTypeArgumentsSpan;
  const generatedTypeQuery = projection.generatedConfigTypeQuerySpan;
  const generatedArgument = projection.generatedArgumentSpan;

  if (
    authoredCall.start < 0 ||
    authoredCall.end > authoredLength ||
    authoredConfiguration.start < authoredCall.start ||
    authoredConfiguration.end > authoredCall.end ||
    authoredConfiguration.end <= authoredConfiguration.start ||
    generatedCall.start < 0 ||
    generatedCall.end > source.text.length ||
    generatedConfiguration.start < 0 ||
    generatedConfiguration.end > source.text.length ||
    generatedPattern.start < generatedConfiguration.end ||
    generatedPattern.end > source.text.length ||
    source.text.slice(generatedPattern.start, generatedPattern.end) !== patternText ||
    generatedIdentifier.start < 0 ||
    generatedIdentifier.end > source.text.length ||
    generatedTypeArguments.start < generatedCall.start ||
    generatedTypeArguments.end > generatedCall.end ||
    (generatedTypeQuery &&
      (generatedTypeQuery.start < generatedTypeArguments.start ||
        generatedTypeQuery.end > generatedTypeArguments.end)) ||
    generatedArgument.start < generatedCall.start ||
    generatedArgument.end > generatedCall.end ||
    projection.routeIdentifier !== routeCall.expression?.getText(source) ||
    projection.generatedArgumentIdentifierSpan.start < generatedArgument.start ||
    projection.generatedArgumentIdentifierSpan.end > generatedArgument.end
  )
    return undefined;

  const expectedRouteTypeArguments = staticDeclaration
    ? "<" +
      patternText +
      ", " +
      projection.staticLoadInputsType +
      ", " +
      staticEntriesContextType +
      ', import("hesperia/routing").Route.StaticLoad<' +
      projection.staticLoadInputsType +
      ">, typeof " +
      projection.identifier +
      ">"
    : (authoredRouteTypeArgumentsText ??
      "<" + patternText + ", typeof " + projection.identifier + ">");
  const expectedArgumentText =
    projection.usesAdmissionWitness && !staticDeclaration
      ? projection.identifier +
        ' as import("hesperia/internal/compiler-runtime").RenderedRouteArgument<typeof ' +
        projection.identifier +
        ">"
      : projection.identifier;

  if (
    (!hasAuthoredConfigurationTypeArgument && !generatedTypeQuery) ||
    (hasAuthoredConfigurationTypeArgument && generatedTypeQuery !== undefined) ||
    !admissionArgument ||
    admissionArgument.kind !== SyntaxKind.Identifier ||
    admissionArgument.getText(source) !== projection.identifier ||
    admissionArgument.getStart(source) !== projection.generatedArgumentIdentifierSpan.start ||
    admissionArgument.end !== projection.generatedArgumentIdentifierSpan.end ||
    argument.getStart(source) !== generatedArgument.start ||
    argument.end !== generatedArgument.end ||
    argument.getText(source) !== expectedArgumentText ||
    source.text.slice(generatedArgument.start, generatedArgument.end) !== expectedArgumentText ||
    source.text.slice(generatedCall.start, generatedCall.end) !== routeCall.getText(source)
  )
    return undefined;

  const typeArguments = (routeCall as CallExpressionNode).typeArguments ?? [];

  if (typeArguments.length !== (staticDeclaration ? 5 : 2)) return undefined;

  const pattern = typeArguments[0]!;
  const configType = typeArguments[staticDeclaration ? 4 : 1]!;
  const generatedTypeArgumentsText = source.text.slice(
    generatedTypeArguments.start,
    generatedTypeArguments.end,
  );
  const expectedTypeArgumentsText = expectedRouteTypeArguments;
  const staticTypeArgumentsMatch =
    !staticDeclaration ||
    (typeArguments[1]!.getText(source) === projection.staticLoadInputsType &&
      typeArguments[2]!.getText(source) === staticEntriesContextType &&
      typeArguments[3]!.getText(source) ===
        'import("hesperia/routing").Route.StaticLoad<' + projection.staticLoadInputsType + ">");

  if (
    pattern.getText(source) !==
      (hasAuthoredConfigurationTypeArgument ? projection.authoredPatternText : patternText) ||
    configType.getText(source) !==
      (authoredConfigurationTypeArgumentText ?? "typeof " + projection.identifier) ||
    (!hasAuthoredConfigurationTypeArgument &&
      (configType.getStart(source) > generatedTypeQuery!.start ||
        configType.end !== generatedTypeQuery!.end ||
        source.text.slice(generatedTypeQuery!.start, generatedTypeQuery!.end) !==
          projection.identifier)) ||
    generatedTypeArgumentsText !== expectedTypeArgumentsText ||
    !staticTypeArgumentsMatch
  )
    return undefined;

  const declarations: VariableDeclarationNode[] = [];

  for (const statement of source.statements) {
    if (statement.kind !== SyntaxKind.VariableStatement) continue;

    const variableStatement = statement as VariableStatementNode;
    const declarationList = variableStatement.declarationList;

    if (declarationList?.kind !== SyntaxKind.VariableDeclarationList) continue;

    for (const item of (declarationList as VariableDeclarationListNode).declarations ?? []) {
      const declaration = item as VariableDeclarationNode;

      if (declaration.name?.getText(source) === projection.identifier)
        declarations.push(declaration);
    }
  }

  if (declarations.length !== 1) return undefined;

  const declaration = declarations[0]!;
  const name = declaration.name;
  const declarationSymbol = name
    ? await query(() => project.checker.getSymbolAtLocation(name))
    : undefined;
  const argumentSymbol = admissionArgument
    ? await query(() => project.checker.getSymbolAtLocation(admissionArgument))
    : undefined;

  if (projection.usesAdmissionWitness && !staticDeclaration) {
    const assertion = (argument as SatisfiesExpressionNode).type;

    if (assertion?.kind !== SyntaxKind.ImportType) return undefined;

    const references: Node[] = [];

    routeLoadWalkNodes(assertion, (item) => {
      if (item.kind === SyntaxKind.Identifier && item.getText(source) === projection.identifier)
        references.push(item);
    });

    if (references.length !== 1 || references[0]!.end !== generatedArgument.end - 1)
      return undefined;

    const reference = await query(() => project.checker.getSymbolAtLocation(references[0]!));

    if (!declarationSymbol || reference?.id !== declarationSymbol.id) return undefined;
  }

  const initializer = declaration.initializer;
  const satisfies =
    initializer?.kind === SyntaxKind.SatisfiesExpression
      ? (initializer as SatisfiesExpressionNode)
      : undefined;
  const satisfiesType = satisfies?.type;
  const parenthesized = satisfies?.expression;
  const configuration =
    parenthesized?.kind === SyntaxKind.ParenthesizedExpression
      ? (parenthesized as ExpressionWrapperNode).expression
      : undefined;
  const expectedSatisfiesType =
    (staticDeclaration
      ? 'import("hesperia/routing").Route.StaticDeclaration<' +
        patternText +
        ", " +
        projection.staticLoadInputsType +
        ", " +
        staticEntriesContextType +
        ">"
      : requestEntriesDeclaration
        ? 'import("hesperia/routing").Route.Declaration<' +
          patternText +
          ', import("hesperia/routing").Route.Load, ' +
          staticEntriesContextType +
          ">"
        : 'import("hesperia/routing").Route.Declaration<' + patternText + ">") +
    authoredPatternGuard;

  if (
    !name ||
    name.getStart(source) !== generatedIdentifier.start ||
    name.end !== generatedIdentifier.end ||
    !declarationSymbol ||
    declarationSymbol.id !== argumentSymbol?.id ||
    declaration.end > generatedCall.start ||
    source.text.slice(generatedIdentifier.start, generatedIdentifier.end) !==
      projection.identifier ||
    !satisfiesType ||
    satisfiesType.getText(source) !== expectedSatisfiesType ||
    configuration?.kind !== SyntaxKind.ObjectLiteralExpression ||
    configuration.getStart(source) !== generatedConfiguration.start ||
    configuration.end !== generatedConfiguration.end ||
    generatedConfiguration.start < variableStatementStart(source, declaration) ||
    generatedConfiguration.end > generatedCall.start
  )
    return undefined;

  const authoredConfigurationText = capture.authoredSource.slice(
    authoredConfiguration.start,
    authoredConfiguration.end,
  );

  if (!authoredConfigurationText.startsWith("{") || !authoredConfigurationText.endsWith("}"))
    return undefined;

  return configuration;
}

function variableStatementStart(source: SourceFile, declaration: VariableDeclarationNode): number {
  const statement = source.statements.find(
    (candidate) =>
      candidate.kind === SyntaxKind.VariableStatement &&
      (
        (candidate as VariableStatementNode).declarationList as
          | VariableDeclarationListNode
          | undefined
      )?.declarations?.includes(declaration),
  );

  return statement?.getStart(source) ?? Number.POSITIVE_INFINITY;
}

async function importedRouteFactory(
  project: Project,
  source: SourceFile,
  expression: Node | undefined,
  query: NativeQuery,
): Promise<NativeSymbol | undefined> {
  if (!expression || expression.kind !== SyntaxKind.Identifier) return undefined;

  const callee = await query(() => project.checker.getSymbolAtLocation(expression));
  const calleeTarget = callee ? await query(() => followAlias(project, callee, query)) : undefined;

  if (!calleeTarget) return undefined;

  for (const statement of source.statements) {
    if (statement.kind !== SyntaxKind.ImportDeclaration) continue;

    const declaration = statement as ImportDeclarationNode;
    const moduleSpecifier = declaration.moduleSpecifier as StringLikeNode | undefined;

    if (moduleSpecifier?.text !== "hesperia/routing") continue;

    const module = await query(() => project.checker.getSymbolAtLocation(moduleSpecifier));
    const exported = module
      ? await query(() => project.checker.getMemberInModuleExports(module, "route"))
      : undefined;
    const exportedTarget = exported
      ? await query(() => followAlias(project, exported, query))
      : undefined;
    const clause = declaration.importClause as ImportClauseNode | undefined;
    const named = clause?.namedBindings;

    if (!exportedTarget || named?.kind !== SyntaxKind.NamedImports) continue;

    for (const specifier of (named as NamedImportsNode).elements ?? []) {
      const importedName = specifier.propertyName ?? specifier.name;

      if (!importedName || (importedName as StringLikeNode).text !== "route") continue;

      const localName = specifier.name;

      const local = localName
        ? await query(() => project.checker.getSymbolAtLocation(localName))
        : undefined;
      const localTarget = local ? await query(() => followAlias(project, local, query)) : undefined;

      if (localTarget?.id === exportedTarget.id && calleeTarget.id === exportedTarget.id)
        return exportedTarget;
    }
  }

  return undefined;
}

async function followAlias(
  project: Project,
  symbol: NativeSymbol,
  query: NativeQuery,
): Promise<NativeSymbol> {
  const visited = new Set<number>();
  let current = symbol;

  while (current.flags & SymbolFlags.Alias) {
    if (visited.has(current.id)) return current;

    visited.add(current.id);

    const target = await query(() => project.checker.getAliasedSymbol(current));

    if (!target || target.id === current.id) return current;

    current = target;
  }

  return current;
}

function staticMemberName(node: Node, source: SourceFile): string | undefined {
  if (node.kind === SyntaxKind.ComputedPropertyName) return undefined;

  if (
    node.kind === SyntaxKind.Identifier ||
    node.kind === SyntaxKind.StringLiteral ||
    node.kind === SyntaxKind.NoSubstitutionTemplateLiteral
  )
    return (node as StringLikeNode).text;

  return node.getText(source);
}

function configuredValueNode(member: Node): Node | undefined {
  if (member.kind === SyntaxKind.PropertyAssignment)
    return (member as PropertyAssignmentNode).initializer;

  if (member.kind === SyntaxKind.ShorthandPropertyAssignment)
    return (member as NamedMemberNode).name;

  return undefined;
}

interface RouteDataTypeAliases {
  readonly result: Type;
  readonly rawReturn: Type;
  readonly response: Type;
  readonly serverNode: Type;
  readonly responseSymbols: ReadonlySet<number>;
  readonly serverNodeSymbols: ReadonlySet<number>;
  readonly promiseSymbols: ReadonlySet<number>;
  readonly promiseLikeSymbols: ReadonlySet<number>;
  readonly staticWrapperSymbols: ReadonlySet<number>;
  readonly staticResultDeclarations: ReadonlySet<Node>;
}

interface RouteLoadAdmission {
  readonly admitted: boolean;
  readonly message: string;
  readonly node?: Node;
}

interface RouteLoadOutputOriginState {
  readonly source: SourceFile;
  readonly loaderBody: Node;
  readonly markupSpans: ReadonlySet<string>;
  readonly activeVariables: Set<number>;
  readonly operationTypes: Type[];
  readonly admittedTypes: Type[];
  readonly requireOperationOrigin: boolean;
}

interface RouteLoadNativeMarkupCall extends Node {
  readonly expression?: Node;
  readonly arguments?: readonly Node[];
  readonly typeArguments?: readonly Node[];
}

interface RouteLoadNativeMarkupFunction extends Node {
  readonly name?: Node;
  readonly parameters?: readonly Node[];
  readonly typeParameters?: readonly Node[];
}

interface RouteLoadNativeMarkupObject extends Node {
  readonly properties?: readonly Node[];
}

interface RouteLoadNativeMarkupProperty extends Node {
  readonly name?: Node;
}

async function routeLoaderAuthenticatedMarkupSpans(
  project: Project,
  value: NativeRouteLoadValue,
  capture: CheckingViewRouteLoadCapture | undefined,
  helper: RouteLoadMarkupHelper | undefined,
  query: NativeQuery,
): Promise<ReadonlySet<string>> {
  const authenticated = new Set<string>();

  if (
    !capture ||
    !capture.requiresAdmissionWitness ||
    !helper ||
    capture.generatedSource !== value.sourceFile.text
  )
    return authenticated;

  const projections = capture.nativeMarkupProjections;

  if (projections.length === 0) return authenticated;

  const helperFile = await query(() => project.program.getSourceFile(helper.filename));

  if (!helperFile || helperFile.text !== helper.source) return authenticated;

  const helperDeclarations: RouteLoadNativeMarkupFunction[] = [];

  routeLoadWalkNodes(helperFile, (item) => {
    if (
      item.kind === SyntaxKind.FunctionDeclaration &&
      (item as RouteLoadNativeMarkupFunction).name?.getText(helperFile) === "__hesperia_element"
    )
      helperDeclarations.push(item as RouteLoadNativeMarkupFunction);
  });
  const helperDeclaration = helperDeclarations[0];

  if (
    helperDeclarations.length !== 1 ||
    !helperDeclaration ||
    helperDeclaration.parameters?.length !== 4 ||
    helperDeclaration.typeParameters?.length !== 2
  )
    return authenticated;

  const source = value.sourceFile;
  const calls: RouteLoadNativeMarkupCall[] = [];

  routeLoadWalkNodes(source, (item) => {
    if (item.kind === SyntaxKind.CallExpression) calls.push(item as RouteLoadNativeMarkupCall);
  });

  for (const projection of projections) {
    if (
      !projection.complete ||
      projection.namespace === "terminal" ||
      !routeLoadNativeMarkupProjectionMatchesSource(capture.authoredSource, projection)
    )
      continue;

    const matches = calls.filter(
      (call) =>
        call.getStart(source) === projection.generatedCallSpan.start &&
        call.getEnd() === projection.generatedCallSpan.end,
    );

    if (matches.length !== 1) continue;

    const call = matches[0]!;
    const typeArguments = call.typeArguments ?? [];
    const arguments_ = call.arguments ?? [];
    const props = arguments_[2];
    const properties =
      props?.kind === SyntaxKind.ObjectLiteralExpression
        ? ((props as RouteLoadNativeMarkupObject).properties ?? [])
        : [];
    const validCallShape =
      call.expression?.getText(source) === "__hesperia_element" &&
      typeArguments.length === 2 &&
      typeArguments[0]?.getText(source) === JSON.stringify(projection.tag) &&
      typeArguments[1]?.getText(source) === JSON.stringify(projection.namespace) &&
      arguments_.length === 4 &&
      arguments_[0]?.getText(source) === JSON.stringify(projection.tag) &&
      arguments_[1]?.getText(source) === JSON.stringify(projection.namespace) &&
      props?.kind === SyntaxKind.ObjectLiteralExpression &&
      props.getStart(source) === projection.generatedPropsSpan.start &&
      props.getEnd() === projection.generatedPropsSpan.end &&
      properties.length === projection.properties.length;

    if (!validCallShape) continue;

    const propertiesMatch = projection.properties.every((projected, index) => {
      const property = properties[index];

      if (
        !property ||
        property.getStart(source) !== projected.generatedSpan.start ||
        property.getEnd() !== projected.generatedSpan.end
      )
        return false;

      if (projected.kind === "spread") return property.kind === SyntaxKind.SpreadAssignment;

      return (
        property.kind === SyntaxKind.PropertyAssignment &&
        (property as RouteLoadNativeMarkupProperty).name?.getText(source) ===
          JSON.stringify(projected.name)
      );
    });

    if (!propertiesMatch) continue;

    const symbol = call.expression
      ? await query(() => project.checker.getSymbolAtLocation(call.expression!))
      : undefined;
    const signature = await query(() => project.checker.getResolvedSignature(call));

    if (
      !symbol ||
      symbol.name !== "__hesperia_element" ||
      symbol.declarations.length !== 1 ||
      !signature?.declaration
    )
      continue;

    const [symbolDeclaration] = await Promise.all(
      symbol.declarations.map((declaration) => query(() => declaration.resolve(project))),
    );
    const signatureDeclaration = await query(() => signature.declaration!.resolve(project));

    if (symbolDeclaration !== helperDeclaration || signatureDeclaration !== helperDeclaration)
      continue;

    authenticated.add(
      routeLoadSpanKey(projection.generatedCallSpan.start, projection.generatedCallSpan.end),
    );
  }

  return authenticated;
}

function routeLoadNativeMarkupProjectionMatchesSource(
  source: string,
  projection: NativeMarkupProjection,
): boolean {
  const validSpan = (span: { readonly start: number; readonly end: number }): boolean =>
    Number.isSafeInteger(span.start) &&
    Number.isSafeInteger(span.end) &&
    span.start >= 0 &&
    span.end > span.start &&
    span.end <= source.length;
  const element = projection.authoredElementSpan;
  const tag = projection.authoredTagSpan;

  if (
    !validSpan(element) ||
    !validSpan(tag) ||
    tag.start < element.start ||
    tag.end > element.end ||
    source.slice(tag.start, tag.end) !== projection.tag
  )
    return false;

  let previous = element.start;

  for (const property of projection.properties) {
    if (
      !validSpan(property.authoredSpan) ||
      property.authoredSpan.start < previous ||
      property.authoredSpan.end > element.end
    )
      return false;

    previous = property.authoredSpan.end;

    if (property.kind === "spread") {
      if (property.name !== undefined || property.authoredNameSpan !== undefined) return false;
      continue;
    }

    if (
      property.name === undefined ||
      !property.authoredNameSpan ||
      !validSpan(property.authoredNameSpan) ||
      property.authoredNameSpan.start < property.authoredSpan.start ||
      property.authoredNameSpan.end > property.authoredSpan.end ||
      source.slice(property.authoredNameSpan.start, property.authoredNameSpan.end) !== property.name
    )
      return false;
  }

  return true;
}

function routeLoadWalkNodes(node: Node, visit: (node: Node) => void): void {
  visit(node);
  node.forEachChild((child) => routeLoadWalkNodes(child, visit));
}

function routeLoadSpanKey(start: number, end: number): string {
  return String(start) + ":" + String(end);
}

async function routeLoaderReturnTypesAdmitted(
  project: Project,
  value: NativeRouteLoadValue,
  query: NativeQuery,
  routeLoadCapture?: CheckingViewRouteLoadCapture,
  markupHelper?: RouteLoadMarkupHelper,
): Promise<RouteLoadAdmission> {
  if (value.callSignatures.length !== 1)
    return {
      admitted: false,
      message:
        "The native route loader has overloaded call signatures that the generated Awaited return alias cannot represent without dropping a signature.",
    };

  const signature = value.callSignatures[0]!;
  const signatureReturn = await query(() => project.checker.getReturnTypeOfSignature(signature));

  if (!signatureReturn)
    return {
      admitted: false,
      message: "The native checker did not return the route loader signature's result type.",
    };

  const staticLoad =
    routeLoadCapture?.complete === true &&
    routeLoadCapture.generatedSource === value.sourceFile.text &&
    routeLoadCapture.projections.length === 1 &&
    routeLoadCapture.projections[0]?.routeMode === "static";
  const aliases = await routeDataTypeAliasesForLoad(project, value, query, staticLoad);

  if (!aliases)
    return {
      admitted: false,
      message:
        "The generated route declaration does not retain an exact same-session result alias for this loader.",
    };

  const equivalentReturn =
    (await query(() => project.checker.isTypeAssignableTo(aliases.rawReturn, signatureReturn))) &&
    (await query(() => project.checker.isTypeAssignableTo(signatureReturn, aliases.rawReturn)));

  if (!equivalentReturn)
    return {
      admitted: false,
      message:
        "The generated route return alias does not match the actual checked loader call signature.",
    };

  const requiresOutputOrigin = routeLoadCapture?.requiresAdmissionWitness === true;
  const bodies = await routeLoadFunctionBodies(project, value.valueNode, query);
  const bodyNode = bodies.length === 1 ? bodies[0] : undefined;
  const body = bodyNode ? (bodyNode as FunctionBodyNode).body : undefined;
  const markupSpans =
    requiresOutputOrigin && bodies.length === 1 && body
      ? await routeLoaderAuthenticatedMarkupSpans(
          project,
          value,
          routeLoadCapture,
          markupHelper,
          query,
        )
      : new Set<string>();
  const returnExpressions = body ? routeLoadReturnExpressions(body) : [];
  const casts = await routeLoaderDirectCastsAdmitted(
    project,
    value,
    aliases,
    query,
    bodies,
    returnExpressions,
    markupSpans,
    routeLoadCapture,
  );

  if (!casts.admitted) return casts;

  let directReturnAdmitted = false;

  if (!requiresOutputOrigin) {
    directReturnAdmitted = !(await routeLoadTypeIsDynamic(aliases.result, query));

    if (directReturnAdmitted)
      for (const resolvedType of await routeLoadTypeMembers(aliases.result, query))
        if (
          !(await routeTransferTypeAdmitted(
            project,
            resolvedType,
            true,
            aliases,
            query,
            new Set(),
            {
              remaining: 512,
            },
          ))
        )
          directReturnAdmitted = false;
  }

  if (directReturnAdmitted && !requiresOutputOrigin) return { admitted: true, message: "" };

  if (bodies.length !== 1)
    return {
      admitted: false,
      message:
        "The route loader result is dynamically typed and its exact function body is unavailable.",
    };

  if (!bodyNode || !body || (bodyNode as FunctionBodyNode).asteriskToken)
    return {
      admitted: false,
      message:
        "The route loader result is dynamically typed and has no directly inspectable function body.",
    };

  const functionType = await query(() => project.checker.getTypeAtLocation(bodyNode));
  const functionSignatures = functionType
    ? await query(() => project.checker.getSignaturesOfType(functionType, SignatureKind.Call))
    : [];

  if (functionSignatures.length !== 1)
    return {
      admitted: false,
      message: "The route loader initializer does not expose one exact native call signature.",
    };

  const functionReturn = await query(() =>
    project.checker.getReturnTypeOfSignature(functionSignatures[0]!),
  );
  const resolvedFunctionReturn = functionReturn
    ? await routeLoadResolvedTypes(project, functionReturn, aliases, query)
    : undefined;

  if (!resolvedFunctionReturn)
    return {
      admitted: false,
      message:
        "The route loader initializer return type is not an authentic standard Promise or admitted value.",
    };

  let authenticatedOperations = 0;

  if (returnExpressions.length === 0)
    return directReturnAdmitted && !requiresOutputOrigin
      ? { admitted: true, message: "" }
      : {
          admitted: false,
          message: "The route loader has no returned expression to authenticate.",
        };

  for (const expression of returnExpressions) {
    const checkedExpression = unwrapRouteExpression(expression);
    const returnedType = await query(() => project.checker.getTypeAtLocation(checkedExpression));

    if (!returnedType || (await routeLoadTypeIsDynamic(returnedType, query)))
      return {
        admitted: false,
        message: "The route loader body contains a return without a precise native type.",
        node: expression,
      };

    const resolvedTypes = await routeLoadResolvedTypes(project, returnedType, aliases, query);

    if (!resolvedTypes)
      return {
        admitted: false,
        message:
          "The route loader body returns a custom thenable or another result without an exact resolved-type alias.",
        node: expression,
      };

    for (const resolvedType of resolvedTypes) {
      if (await routeLoadTypeIsDynamic(resolvedType, query))
        return {
          admitted: false,
          message:
            "The route loader body contains a resolved return whose native type remains any or unknown.",
          node: expression,
        };

      const origins: RouteLoadOutputOriginState = {
        source: value.sourceFile,
        loaderBody: body,
        markupSpans,
        activeVariables: new Set(),
        operationTypes: [],
        admittedTypes: [],
        requireOperationOrigin: requiresOutputOrigin,
      };

      if (
        !(await routeTransferExpressionAdmitted(
          project,
          expression,
          resolvedType,
          true,
          aliases,
          query,
          origins,
          { remaining: 512 },
        ))
      )
        return {
          admitted: false,
          message:
            "A directly inspected route loader return is not an admitted value or an authenticated framework output.",
          node: expression,
        };

      authenticatedOperations += origins.operationTypes.length;
    }
  }

  if (requiresOutputOrigin && authenticatedOperations === 0)
    return {
      admitted: false,
      message:
        "The generated route argument requests a framework-output witness, but no authenticated output occurs in a returned value.",
      node: bodyNode,
    };

  return { admitted: true, message: "" };
}

async function routeLoaderDirectCastsAdmitted(
  project: Project,
  value: NativeRouteLoadValue,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
  bodies: readonly Node[],
  returnExpressions: readonly Node[],
  markupSpans: ReadonlySet<string>,
  routeLoadCapture?: CheckingViewRouteLoadCapture,
): Promise<RouteLoadAdmission> {
  if (bodies.length !== 1) return { admitted: true, message: "" };

  const body = (bodies[0] as FunctionBodyNode).body;

  if (!body) return { admitted: true, message: "" };

  const requiresOutputOrigin = routeLoadCapture?.requiresAdmissionWitness === true;

  for (const returnExpression of returnExpressions) {
    for (const cast of await routeLoadCastExpressions(project, returnExpression, body, query)) {
      const castExpression = (cast as ExpressionWrapperNode).expression;

      if (!castExpression)
        return {
          admitted: false,
          message: "A route loader assertion has no original expression for native checking.",
          node: cast,
        };

      if (
        routeLoadIsConstAssertion(cast, value.sourceFile) &&
        isArrayLiteralExpression(castExpression) &&
        castExpression.elements.length === 0
      )
        continue;

      const originalExpression = unwrapRouteExpression(castExpression);
      const sourceType = await query(() => project.checker.getTypeAtLocation(originalExpression));
      const assertedType = await query(() => project.checker.getTypeAtLocation(cast));
      const topLevel = routeLoadCastIsTopLevel(returnExpression, cast);

      if (!sourceType || !assertedType)
        return {
          admitted: false,
          message: "A route loader assertion has no resolved original or asserted native type.",
          node: cast,
        };

      const sourceTypes = topLevel
        ? await routeLoadResolvedTypes(project, sourceType, aliases, query)
        : [sourceType];
      const assertedTypes = topLevel
        ? await routeLoadResolvedTypes(project, assertedType, aliases, query)
        : [assertedType];

      if (!sourceTypes || !assertedTypes)
        return {
          admitted: false,
          message:
            "A route loader assertion hides a custom thenable whose resolved type is not an authentic standard Promise.",
          node: cast,
        };

      for (const sourceValueType of sourceTypes) {
        if (await routeLoadTypeIsDynamic(sourceValueType, query))
          return {
            admitted: false,
            message: "A route loader assertion hides an any or unknown source value.",
            node: cast,
          };

        const sourceTypeAdmitted = await routeTransferTypeAdmitted(
          project,
          sourceValueType,
          topLevel,
          aliases,
          query,
          new Set(),
          { remaining: 512 },
        );

        if (!sourceTypeAdmitted) {
          const origins: RouteLoadOutputOriginState = {
            source: value.sourceFile,
            loaderBody: body,
            markupSpans,
            activeVariables: new Set(),
            operationTypes: [],
            admittedTypes: [],
            requireOperationOrigin: requiresOutputOrigin,
          };
          const sourceExpressionAdmitted =
            requiresOutputOrigin &&
            (await routeTransferExpressionAdmitted(
              project,
              originalExpression,
              sourceValueType,
              topLevel,
              aliases,
              query,
              origins,
              { remaining: 512 },
            ));

          if (!sourceExpressionAdmitted)
            return {
              admitted: false,
              message:
                "A route loader assertion hides a value outside the admitted transfer types or authenticated framework outputs.",
              node: cast,
            };
        }

        if (
          topLevel &&
          (await routeDataTypeMatches(project, sourceValueType, aliases.responseSymbols, query))
        )
          continue;

        if (routeLoadIsConstAssertion(cast, value.sourceFile)) continue;

        let targetIsDynamic = false;

        for (const assertedValueType of assertedTypes)
          if (await routeLoadTypeIsDynamic(assertedValueType, query)) targetIsDynamic = true;

        if (targetIsDynamic) continue;

        let compatible = false;

        for (const assertedValueType of assertedTypes)
          if (
            await query(() =>
              project.checker.isTypeAssignableTo(sourceValueType, assertedValueType),
            )
          ) {
            compatible = true;
            break;
          }

        if (!compatible)
          return {
            admitted: false,
            message: "A route loader assertion changes the type of its resolved source value.",
            node: cast,
          };
      }
    }
  }

  return { admitted: true, message: "" };
}

async function routeLoadCastExpressions(
  project: Project,
  expression: Node,
  loaderBody: Node,
  query: NativeQuery,
): Promise<Node[]> {
  const casts: Node[] = [];
  const castKeys = new Set<string>();
  const visitedVariables = new Set<number>();
  const source = loaderBody.getSourceFile();

  const visit = async (node: Node): Promise<void> => {
    if (node.kind === SyntaxKind.AsExpression || node.kind === SyntaxKind.TypeAssertionExpression) {
      const key = routeLoadSpanKey(node.getStart(source), node.getEnd());

      if (!castKeys.has(key)) {
        castKeys.add(key);
        casts.push(node);
      }
    }

    if (isRouteLoadNestedFunctionBoundary(node)) return;

    if (node.kind === SyntaxKind.Identifier) {
      const symbol = await query(() => project.checker.getSymbolAtLocation(node));

      if (symbol && !visitedVariables.has(symbol.id)) {
        visitedVariables.add(symbol.id);

        const declarations = await Promise.all(
          symbol.declarations.map((item) => query(() => item.resolve(project))),
        );

        if (declarations.length === 1 && declarations[0]?.kind === SyntaxKind.VariableDeclaration) {
          const declaration = declarations[0] as VariableDeclarationInitializerNode;
          const declarationList = declaration.parent;

          if (
            declarationList.kind === SyntaxKind.VariableDeclarationList &&
            declarationList.flags & NodeFlags.Const &&
            declaration.getStart(source) >= loaderBody.getStart(source) &&
            declaration.getEnd() <= loaderBody.getEnd() &&
            declaration.initializer
          )
            await visit(declaration.initializer);
        }
      }
    }

    const children: Node[] = [];

    node.forEachChild((child) => {
      children.push(child);
    });

    for (const child of children) await visit(child);
  };

  await visit(expression);

  return casts;
}
function routeLoadCastIsTopLevel(expression: Node, cast: Node): boolean {
  let current = expression;

  while (
    current.kind === SyntaxKind.ParenthesizedExpression ||
    current.kind === SyntaxKind.AsExpression ||
    current.kind === SyntaxKind.TypeAssertionExpression ||
    current.kind === SyntaxKind.SatisfiesExpression ||
    current.kind === SyntaxKind.NonNullExpression
  ) {
    if (current === cast) return true;

    const child = (current as ExpressionWrapperNode).expression;

    if (!child) return false;

    current = child;
  }

  return current === cast;
}

interface CastExpressionNode extends ExpressionWrapperNode {
  readonly type?: Node;
}

function routeLoadIsConstAssertion(cast: Node, source: SourceFile): boolean {
  return (
    cast.kind === SyntaxKind.AsExpression &&
    (cast as CastExpressionNode).type?.getText(source) === "const"
  );
}

async function routeDataTypeAliasesForLoad(
  project: Project,
  value: NativeRouteLoadValue,
  query: NativeQuery,
  staticLoad: boolean,
): Promise<RouteDataTypeAliases | undefined> {
  const generatedSymbol = await query(() =>
    project.checker.resolveName("__hesperia_route_data_response", SymbolFlags.Type),
  );

  if (!generatedSymbol || generatedSymbol.declarations.length !== 1) return undefined;

  const generatedDeclaration = await query(() => generatedSymbol.declarations[0]!.resolve(project));

  if (!generatedDeclaration || generatedDeclaration.kind !== SyntaxKind.TypeAliasDeclaration)
    return undefined;

  const generated = generatedDeclaration.getSourceFile();

  if (!generated.text.startsWith("// HESPERIA GENERATED PAGE ROUTES\n")) return undefined;

  const declarations = new Map<string, TypeAliasNode[]>();

  const visit = (node: Node): void => {
    if (node.kind === SyntaxKind.TypeAliasDeclaration) {
      const alias = node as TypeAliasNode;
      const name = alias.name?.getText(generated);

      if (name) {
        const matches = declarations.get(name) ?? [];

        matches.push(alias);
        declarations.set(name, matches);
      }
    }

    node.forEachChild(visit);
  };

  visit(generated);

  const uniqueAlias = (name: string): TypeAliasNode | undefined => {
    const matches = declarations.get(name);

    return matches?.length === 1 ? matches[0] : undefined;
  };
  const helperTypes: Readonly<Record<string, string>> = {
    __hesperia_route_data_return:
      "Loader extends (...args: never[]) => infer Result ? Result : never",
    __hesperia_route_data_return_from_configuration:
      "Configuration extends { readonly load: infer Loader } ? __hesperia_route_data_return<Loader> : never",
    __hesperia_route_data_value:
      "Loader extends (...args: never[]) => infer Result ? Exclude<Awaited<Result>, Response> : never",
    __hesperia_route_data_from_configuration:
      "Configuration extends { readonly load: infer Loader } ? __hesperia_route_data_value<Loader> : never",
    __hesperia_route_data_response: "Response",
    __hesperia_route_data_server_node: 'import("hesperia/runtime").ServerNode',
    __hesperia_route_data_promise: "Promise<unknown>",
    __hesperia_route_data_promise_like: "PromiseLike<unknown>",
  };

  for (const [name, expected] of Object.entries(helperTypes)) {
    const helper = uniqueAlias(name);

    if (!helper?.type || helper.type.getText(generated) !== expected) return undefined;
  }

  const staticWrapperSymbols = new Set<number>();
  const staticResultDeclarations = new Set<Node>();

  if (staticLoad) {
    const wrapper = uniqueAlias("__hesperia_route_data_static_wrapper");
    const tags = uniqueAlias("__hesperia_route_data_static_tags");
    const staticHelpers: Readonly<Record<string, string>> = {
      __hesperia_route_data_static_value:
        'Loader extends (...args: never[]) => infer Result ? Exclude<import("hesperia/routing").Route.StaticLoadData<Awaited<Result>>, Response> : never',
      __hesperia_route_data_static_from_configuration:
        "Configuration extends { readonly load: infer Loader } ? __hesperia_route_data_static_value<Loader> : never",
      __hesperia_route_data_static_wrapper:
        'import("hesperia/routing").Route.StaticLoadResult<unknown>',
      __hesperia_route_data_static_tags: 'import("hesperia/routing").Route.StaticLoadTags',
    };

    for (const [name, expected] of Object.entries(staticHelpers))
      if (uniqueAlias(name)?.type?.getText(generated) !== expected) return undefined;

    const wrapperType = await query(() => project.checker.getTypeFromTypeNode(wrapper!.type!));
    const tagsType = await query(() => project.checker.getTypeFromTypeNode(tags!.type!));

    if (!wrapperType || !tagsType) return undefined;

    for (const id of await routeDataTypeSymbolIds(project, wrapperType, query))
      staticWrapperSymbols.add(id);

    const result = await query(() => project.checker.getPropertyOfType(tagsType, "result"));

    if (staticWrapperSymbols.size === 0 || !result) return undefined;

    for (const declaration of result.declarations) {
      const node = await query(() => declaration.resolve(project));

      if (node) staticResultDeclarations.add(node);
    }

    if (staticResultDeclarations.size === 0) return undefined;
  }

  const responseAlias = uniqueAlias("__hesperia_route_data_response")!;
  const serverNodeAlias = uniqueAlias("__hesperia_route_data_server_node")!;
  const promiseAlias = uniqueAlias("__hesperia_route_data_promise")!;
  const promiseLikeAlias = uniqueAlias("__hesperia_route_data_promise_like")!;
  const response = await query(() => project.checker.getTypeFromTypeNode(responseAlias.type!));
  const serverNode = await query(() => project.checker.getTypeFromTypeNode(serverNodeAlias.type!));
  const promise = await query(() => project.checker.getTypeFromTypeNode(promiseAlias.type!));
  const promiseLike = await query(() =>
    project.checker.getTypeFromTypeNode(promiseLikeAlias.type!),
  );

  if (!response || !serverNode || !promise || !promiseLike) return undefined;

  const responseSymbols = await routeDataTypeSymbolIds(project, response, query);
  const serverNodeSymbols = await routeDataTypeSymbolIds(project, serverNode, query);
  const promiseSymbols = await routeDataTypeSymbolIds(project, promise, query);
  const promiseLikeSymbols = await routeDataTypeSymbolIds(project, promiseLike, query);

  if (
    responseSymbols.size === 0 ||
    serverNodeSymbols.size === 0 ||
    promiseSymbols.size === 0 ||
    promiseLikeSymbols.size === 0
  )
    return undefined;

  const routeAliases: RouteDataTypeAliases[] = [];
  const sourceNames = [...declarations.keys()].filter((name) =>
    /^__hesperia_route_data_source_\d+$/u.test(name),
  );

  for (const sourceName of sourceNames) {
    const suffix = sourceName.slice("__hesperia_route_data_source_".length);
    const sourceAlias = uniqueAlias(sourceName);
    const resultAlias = uniqueAlias(
      (staticLoad ? "__hesperia_route_data_static_result_" : "__hesperia_route_data_result_") +
        suffix,
    );
    const returnAlias = uniqueAlias("__hesperia_route_data_return_" + suffix);

    if (
      !sourceAlias?.type ||
      !resultAlias?.type ||
      !returnAlias?.type ||
      !sourceAlias.type.getText(generated).startsWith("typeof import(") ||
      !sourceAlias.type.getText(generated).endsWith(").default") ||
      resultAlias.type.getText(generated) !==
        (staticLoad
          ? "__hesperia_route_data_static_from_configuration<"
          : "__hesperia_route_data_from_configuration<") +
          sourceName +
          ">" ||
      returnAlias.type.getText(generated) !==
        "__hesperia_route_data_return_from_configuration<" + sourceName + ">"
    )
      continue;

    const configurationType = await query(() =>
      project.checker.getTypeFromTypeNode(sourceAlias.type!),
    );
    const loadMember = configurationType
      ? await query(() => project.checker.getPropertyOfType(configurationType, "load"))
      : undefined;

    if (!loadMember) continue;

    if (
      loadMember.id !== value.loadMember.id &&
      !(await routeDefaultRetainsLoadMember(project, sourceAlias.type, value, loadMember, query))
    )
      continue;

    const result = await query(() => project.checker.getTypeFromTypeNode(resultAlias.type!));
    const rawReturn = await query(() => project.checker.getTypeFromTypeNode(returnAlias.type!));

    if (!result || !rawReturn) continue;

    routeAliases.push({
      result,
      rawReturn,
      response,
      serverNode,
      responseSymbols,
      serverNodeSymbols,
      promiseSymbols,
      promiseLikeSymbols,
      staticWrapperSymbols,
      staticResultDeclarations,
    });
  }

  return routeAliases.length === 1 ? routeAliases[0] : undefined;
}

async function routeDefaultRetainsLoadMember(
  project: Project,
  sourceType: TypeNode,
  value: NativeRouteLoadValue,
  importedMember: NativeSymbol,
  query: NativeQuery,
): Promise<boolean> {
  try {
    return await readRouteDefaultLoadMember(project, sourceType, value, importedMember, query);
  } catch (error) {
    if (error === inactiveCheckingSession) throw error;
    return false;
  }
}

async function readRouteDefaultLoadMember(
  project: Project,
  sourceType: TypeNode,
  value: NativeRouteLoadValue,
  importedMember: NativeSymbol,
  query: NativeQuery,
): Promise<boolean> {
  if (sourceType.kind !== SyntaxKind.ImportType) return false;

  const imported = sourceType as ImportTypeNode;
  const argument = imported.argument;
  const qualifier = imported.qualifier;

  if (
    !imported.isTypeOf ||
    imported.attributes ||
    imported.typeArguments?.length ||
    argument.kind !== SyntaxKind.LiteralType ||
    !qualifier ||
    qualifier.kind !== SyntaxKind.Identifier ||
    qualifier.getText(sourceType.getSourceFile()) !== "default"
  )
    return false;

  const specifier = (argument as LiteralTypeNode).literal;

  if (specifier.kind !== SyntaxKind.StringLiteral) return false;

  const module = await query(() => project.checker.getSymbolAtLocation(specifier));

  if (!module || module.declarations.length !== 1) return false;

  const moduleDeclaration = await query(() => module.declarations[0]!.resolve(project));

  if (moduleDeclaration !== value.sourceFile) return false;

  const exported = await query(() => project.checker.getMemberInModuleExports(module, "default"));
  const qualified = await query(() => project.checker.getSymbolAtLocation(qualifier));

  if (!exported || !qualified) return false;

  const exportedTarget = await followAlias(project, exported, query);
  const qualifiedTarget = await followAlias(project, qualified, query);

  if (
    exportedTarget.flags & SymbolFlags.Alias ||
    qualifiedTarget.flags & SymbolFlags.Alias ||
    exportedTarget.id !== qualifiedTarget.id ||
    exportedTarget.declarations.length !== 1
  )
    return false;

  const defaultDeclaration = await query(() => exportedTarget.declarations[0]!.resolve(project));

  if (defaultDeclaration !== value.exportAssignment) return false;

  if (importedMember.declarations.length !== 1 || value.loadMember.declarations.length !== 1)
    return false;

  const importedDeclaration = await query(() => importedMember.declarations[0]!.resolve(project));
  const actualDeclaration = await query(() => value.loadMember.declarations[0]!.resolve(project));
  const configuration = value.configuration as ObjectLiteralExpressionNode;

  if (
    !actualDeclaration ||
    actualDeclaration.getSourceFile() !== value.sourceFile ||
    configuration.kind !== SyntaxKind.ObjectLiteralExpression ||
    !(configuration.properties ?? []).includes(actualDeclaration)
  )
    return false;

  if (importedDeclaration !== actualDeclaration) {
    const call = (value.exportAssignment as ExportAssignmentNode).expression as
      | CallExpressionNode
      | undefined;

    if (
      call?.kind !== SyntaxKind.CallExpression ||
      call.typeArguments?.length !== 2 ||
      importedDeclaration?.kind !== SyntaxKind.PropertySignature
    )
      return false;

    const signature = await query(() => project.checker.getResolvedSignature(call));
    const declaration = signature?.declaration
      ? await query(() => signature.declaration!.resolve(project))
      : undefined;

    if (!signature || !declaration) return false;

    const overloads = await Promise.all(
      value.routeFactory.declarations.map((item) => query(() => item.resolve(project))),
    );

    if (!overloads.includes(declaration)) return false;

    const parameter = await query(() => project.checker.getParameterType(signature, 0));

    if (!parameter || parameter.id !== value.factoryConfigurationType.id) return false;

    const returned = await query(() => project.checker.getReturnTypeOfSignature(signature));
    const member = returned
      ? await query(() => project.checker.getPropertyOfType(returned, "load"))
      : undefined;

    if (member?.id !== importedMember.id) return false;
  }

  const importedType = await query(() => project.checker.getTypeOfSymbol(importedMember));
  const actualType = await query(() => project.checker.getTypeOfSymbol(value.loadMember));

  return (
    !!importedType &&
    !!actualType &&
    !(await query(() => unresolvedContractType(importedType, query))) &&
    !(await query(() => unresolvedContractType(actualType, query))) &&
    (await query(() => project.checker.isTypeAssignableTo(importedType, actualType))) &&
    (await query(() => project.checker.isTypeAssignableTo(actualType, importedType))) &&
    (await query(() => project.checker.isTypeAssignableTo(importedType, value.valueType))) &&
    (await query(() => project.checker.isTypeAssignableTo(value.valueType, importedType)))
  );
}

async function routeDataTypeSymbolIds(
  project: Project,
  type: Type,
  query: NativeQuery,
): Promise<ReadonlySet<number>> {
  const ids = new Set<number>();

  for (const symbol of [
    await query(() => type.getAliasSymbol()),
    await query(() => type.getSymbol()),
  ]) {
    if (!symbol) continue;

    const target = await query(() => followAlias(project, symbol, query));

    ids.add(target.id);
  }

  return ids;
}

async function routeLoadResolvedTypes(
  project: Project,
  type: Type,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
  active = new Set<number>(),
  budget = { remaining: 512 },
): Promise<readonly Type[] | undefined> {
  if (budget.remaining-- <= 0 || type.isErrorType()) return undefined;

  const flags = type.flags;

  if (flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Never)) return [type];
  if (flags & (TypeFlags.Null | TypeFlags.Undefined)) return [type];

  if (type.isUnionType()) {
    const results: Type[] = [];

    for (const member of await query(() => type.getTypes())) {
      const resolved = await routeLoadResolvedTypes(
        project,
        member,
        aliases,
        query,
        active,
        budget,
      );

      if (!resolved) return undefined;

      results.push(...resolved);
    }

    return results;
  }

  if (type.isTypeParameter()) {
    const constraint = await query(() => project.checker.getConstraintOfTypeParameter(type));

    return constraint
      ? routeLoadResolvedTypes(project, constraint, aliases, query, active, budget)
      : [type];
  }

  const promise =
    (await routeDataTypeMatches(project, type, aliases.promiseSymbols, query)) ||
    (await routeDataTypeMatches(project, type, aliases.promiseLikeSymbols, query));

  if (promise) {
    if (!type.isTypeReference() || active.has(type.id)) return undefined;

    const arguments_ = await query(() => project.checker.getTypeArguments(type));

    if (arguments_.length !== 1) return undefined;

    active.add(type.id);

    try {
      return await routeLoadResolvedTypes(project, arguments_[0]!, aliases, query, active, budget);
    } finally {
      active.delete(type.id);
    }
  }

  if (await routeLoadHasCallableThen(project, type, query)) return undefined;

  return [type];
}

async function routeLoadHasCallableThen(
  project: Project,
  type: Type,
  query: NativeQuery,
): Promise<boolean> {
  if (type.isUnionType()) {
    for (const member of await query(() => type.getTypes()))
      if (await routeLoadHasCallableThen(project, member, query)) return true;

    return false;
  }

  if (type.isTypeParameter()) {
    const constraint = await query(() => project.checker.getConstraintOfTypeParameter(type));

    return constraint ? routeLoadHasCallableThen(project, constraint, query) : false;
  }

  const thenMember = await query(() => project.checker.getPropertyOfType(type, "then"));

  if (!thenMember) return false;

  const thenType = await query(() => project.checker.getTypeOfSymbol(thenMember));
  const signatures = thenType
    ? await query(() => project.checker.getSignaturesOfType(thenType, SignatureKind.Call))
    : [];

  return signatures.length > 0;
}

async function routeLoadTypeMembers(type: Type, query: NativeQuery): Promise<readonly Type[]> {
  return type.isUnionType() ? await query(() => type.getTypes()) : [type];
}

async function routeLoadTypeIsDynamic(type: Type, query: NativeQuery): Promise<boolean> {
  if (type.isErrorType() || type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;

  if (!type.isUnionType()) return false;

  for (const member of await query(() => type.getTypes()))
    if (await routeLoadTypeIsDynamic(member, query)) return true;

  return false;
}

async function routeLoadTypesEquivalent(
  project: Project,
  left: Type,
  right: Type,
  query: NativeQuery,
): Promise<boolean> {
  if (
    left.isErrorType() ||
    right.isErrorType() ||
    (await routeLoadTypeIsDynamic(left, query)) ||
    (await routeLoadTypeIsDynamic(right, query))
  )
    return false;

  return (
    (await query(() => project.checker.isTypeAssignableTo(left, right))) &&
    (await query(() => project.checker.isTypeAssignableTo(right, left)))
  );
}

async function routeTransferTypeMembersAdmitted(
  project: Project,
  type: Type,
  admittedTypes: readonly Type[],
  topLevel: boolean,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
): Promise<boolean> {
  if (await routeLoadTypeIsDynamic(type, query)) return false;

  for (const member of await routeLoadTypeMembers(type, query)) {
    if (
      await routeTransferTypeAdmitted(project, member, topLevel, aliases, query, new Set(), {
        remaining: 512,
      })
    )
      continue;

    let matched = false;

    for (const admittedType of admittedTypes)
      if (await query(() => project.checker.isTypeAssignableTo(admittedType, member))) {
        matched = true;
        break;
      }

    if (!matched) return false;
  }

  return true;
}

async function routeLoaderKeyedElementCallAuthenticated(
  project: Project,
  source: SourceFile,
  call: Node,
  loaderBody: Node,
  query: NativeQuery,
  activeVariables = new Set<number>(),
  bindingExpression?: Node,
): Promise<boolean> {
  const expression = bindingExpression ?? (call as CallExpressionNode).expression;

  if (!expression || expression.kind !== SyntaxKind.Identifier) return false;

  const found = await query(() => project.checker.getSymbolAtLocation(expression));

  if (!found) return false;

  let target: NativeSymbol | undefined;

  if (found.flags & SymbolFlags.Alias) {
    target = await query(() => project.checker.getAliasedSymbol(found));

    if (
      !target ||
      (await query(() => project.checker.isUnknownSymbol(target!))) ||
      target.name !== "keyedElement"
    )
      return false;

    const declarationNodes = await Promise.all(
      found.declarations.map((item) => query(() => item.resolve(project))),
    );
    const importSpecifiers = declarationNodes.filter(
      (item) => item?.kind === SyntaxKind.ImportSpecifier,
    ) as ImportSpecifierNode[];

    let authenticatedImport = false;

    for (const specifier of importSpecifiers) {
      const localName = specifier.name;
      const importedName = specifier.propertyName ?? localName;

      if (
        !localName ||
        !importedName ||
        localName.getText(source) !== expression.getText(source) ||
        importedName.getText(source) !== "keyedElement"
      )
        continue;

      let importDeclaration = specifier.parent;

      while (importDeclaration && importDeclaration.kind !== SyntaxKind.ImportDeclaration)
        importDeclaration = importDeclaration.parent;

      const declaration = importDeclaration as ImportDeclarationNode | undefined;
      const moduleSpecifier = declaration?.moduleSpecifier;

      if (
        !declaration ||
        !moduleSpecifier ||
        (moduleSpecifier as StringLikeNode).text !== "hesperia/runtime"
      )
        continue;

      const moduleSymbol = await query(() => project.checker.getSymbolAtLocation(moduleSpecifier));

      if (!moduleSymbol) continue;

      const exported = await query(() =>
        project.checker.getMemberInModuleExports(moduleSymbol, "keyedElement"),
      );

      if (!exported) continue;

      const exportedTarget =
        exported.flags & SymbolFlags.Alias
          ? await query(() => project.checker.getAliasedSymbol(exported))
          : exported;

      if (exportedTarget.id === target.id) {
        authenticatedImport = true;
        break;
      }
    }

    if (!authenticatedImport) return false;
  } else {
    if (activeVariables.has(found.id)) return false;

    activeVariables.add(found.id);

    try {
      const declarations = await Promise.all(
        found.declarations.map((item) => query(() => item.resolve(project))),
      );

      if (declarations.length !== 1 || declarations[0]?.kind !== SyntaxKind.VariableDeclaration)
        return false;

      const declaration = declarations[0] as VariableDeclarationInitializerNode;
      const declarationList = declaration.parent;

      if (
        declarationList.kind !== SyntaxKind.VariableDeclarationList ||
        !(declarationList.flags & NodeFlags.Const) ||
        declaration.getStart(source) < loaderBody.getStart(source) ||
        declaration.getEnd() > loaderBody.getEnd()
      )
        return false;

      const initializer = declaration.initializer;

      if (!initializer || initializer.kind !== SyntaxKind.Identifier) return false;

      return routeLoaderKeyedElementCallAuthenticated(
        project,
        source,
        call,
        loaderBody,
        query,
        activeVariables,
        initializer,
      );
    } finally {
      activeVariables.delete(found.id);
    }
  }

  const signature = await query(() => project.checker.getResolvedSignature(call));

  if (!signature?.declaration) return false;

  const signatureDeclaration = await query(() => signature.declaration!.resolve(project));

  if (!signatureDeclaration) return false;

  const targetDeclarations = await Promise.all(
    target.declarations.map((item) => query(() => item.resolve(project))),
  );

  return targetDeclarations.some((item) => item === signatureDeclaration);
}

async function routeTransferExpressionAdmitted(
  project: Project,
  expression: Node,
  type: Type,
  topLevel: boolean,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
  origins: RouteLoadOutputOriginState,
  budget: { remaining: number },
): Promise<boolean> {
  if (budget.remaining-- <= 0 || (await routeLoadTypeIsDynamic(type, query))) return false;

  if (
    await routeTransferTypeAdmitted(project, type, topLevel, aliases, query, new Set(), {
      remaining: budget.remaining,
    })
  ) {
    origins.admittedTypes.push(type);
    return true;
  }

  const current = unwrapRouteExpression(expression);

  if (
    topLevel &&
    current.kind === SyntaxKind.CallExpression &&
    (await routeDataTypeMatches(project, type, aliases.staticWrapperSymbols, query))
  ) {
    const call = current as CallExpressionNode;
    const signature = await query(() => project.checker.getResolvedSignature(call));
    const declaration = signature?.declaration
      ? await query(() => signature.declaration!.resolve(project))
      : undefined;

    if (declaration && aliases.staticResultDeclarations.has(declaration)) {
      const value = call.arguments?.[0];
      const arguments_ = type.isTypeReference()
        ? await query(() => project.checker.getTypeArguments(type))
        : [];
      const valueType = value
        ? await query(() => project.checker.getTypeAtLocation(value))
        : undefined;

      if (
        !value ||
        !valueType ||
        arguments_.length !== 1 ||
        (await routeLoadTypeIsDynamic(arguments_[0]!, query)) ||
        !(await query(() => project.checker.isTypeAssignableTo(valueType, arguments_[0]!)))
      )
        return false;

      const valueAliases = { ...aliases, staticWrapperSymbols: new Set<number>() };

      if (
        !(await routeTransferExpressionAdmitted(
          project,
          value,
          valueType,
          true,
          valueAliases,
          query,
          origins,
          budget,
        ))
      )
        return false;

      origins.admittedTypes.push(type);
      return true;
    }
  }

  if (
    origins.requireOperationOrigin &&
    current.kind === SyntaxKind.CallExpression &&
    origins.markupSpans.has(routeLoadSpanKey(current.getStart(origins.source), current.getEnd()))
  ) {
    const callType = await query(() => project.checker.getTypeAtLocation(current));

    if (
      !callType ||
      !(await query(() => project.checker.isTypeAssignableTo(callType, type))) ||
      !(await routeTransferTypeMembersAdmitted(project, type, [callType], topLevel, aliases, query))
    )
      return false;

    origins.operationTypes.push(callType);
    origins.admittedTypes.push(type);
    return true;
  }

  if (
    origins.requireOperationOrigin &&
    current.kind === SyntaxKind.CallExpression &&
    (await routeLoaderKeyedElementCallAuthenticated(
      project,
      origins.source,
      current,
      origins.loaderBody,
      query,
    ))
  ) {
    const callType = await query(() => project.checker.getTypeAtLocation(current));

    if (!callType || !(await routeLoadTypesEquivalent(project, type, callType, query)))
      return false;

    origins.operationTypes.push(callType);
    origins.admittedTypes.push(type);
    return true;
  }

  if (current.kind === SyntaxKind.ConditionalExpression) {
    const conditional = current as ConditionalExpressionNode;
    const whenTrue = conditional.whenTrue;
    const whenFalse = conditional.whenFalse;

    if (!whenTrue || !whenFalse) return false;

    const beforeTypes = origins.admittedTypes.length;
    const trueType = await query(() => project.checker.getTypeAtLocation(whenTrue));
    const falseType = await query(() => project.checker.getTypeAtLocation(whenFalse));

    if (
      !trueType ||
      !falseType ||
      !(await routeTransferExpressionAdmitted(
        project,
        whenTrue,
        trueType,
        topLevel,
        aliases,
        query,
        origins,
        budget,
      )) ||
      !(await routeTransferExpressionAdmitted(
        project,
        whenFalse,
        falseType,
        topLevel,
        aliases,
        query,
        origins,
        budget,
      )) ||
      !(await routeTransferTypeMembersAdmitted(
        project,
        type,
        origins.admittedTypes.slice(beforeTypes),
        topLevel,
        aliases,
        query,
      ))
    )
      return false;

    origins.admittedTypes.push(type);
    return true;
  }

  if (current.kind === SyntaxKind.BinaryExpression) {
    const binary = current as BinaryExpressionNode;
    const left = binary.left;
    const right = binary.right;
    const operator = binary.operatorToken?.kind;

    if (!left || !right || !operator) return false;

    if (operator === SyntaxKind.CommaToken) {
      const rightType = await query(() => project.checker.getTypeAtLocation(right));

      if (
        !rightType ||
        !(await routeTransferExpressionAdmitted(
          project,
          right,
          rightType,
          topLevel,
          aliases,
          query,
          origins,
          budget,
        ))
      )
        return false;

      origins.admittedTypes.push(type);
      return true;
    }

    if (
      operator !== SyntaxKind.BarBarToken &&
      operator !== SyntaxKind.AmpersandAmpersandToken &&
      operator !== SyntaxKind.QuestionQuestionToken
    )
      return false;

    const beforeTypes = origins.admittedTypes.length;
    const leftType = await query(() => project.checker.getTypeAtLocation(left));
    const rightType = await query(() => project.checker.getTypeAtLocation(right));

    if (
      !leftType ||
      !rightType ||
      !(await routeTransferExpressionAdmitted(
        project,
        left,
        leftType,
        topLevel,
        aliases,
        query,
        origins,
        budget,
      )) ||
      !(await routeTransferExpressionAdmitted(
        project,
        right,
        rightType,
        topLevel,
        aliases,
        query,
        origins,
        budget,
      )) ||
      !(await routeTransferTypeMembersAdmitted(
        project,
        type,
        origins.admittedTypes.slice(beforeTypes),
        topLevel,
        aliases,
        query,
      ))
    )
      return false;

    origins.admittedTypes.push(type);
    return true;
  }

  if (current.kind === SyntaxKind.AwaitExpression) {
    const operand = (current as ExpressionWrapperNode).expression;

    if (!operand) return false;

    const promiseArguments = await routeLoadStandardPromiseResolveArguments(
      project,
      operand,
      query,
    );
    const beforeTypes = origins.admittedTypes.length;

    if (promiseArguments) {
      for (const argument of promiseArguments) {
        const argumentType = await query(() => project.checker.getTypeAtLocation(argument));
        const resolvedArgumentTypes = argumentType
          ? await routeLoadResolvedTypes(project, argumentType, aliases, query)
          : undefined;

        if (!resolvedArgumentTypes) return false;

        for (const resolvedArgumentType of resolvedArgumentTypes)
          if (
            !(await routeTransferExpressionAdmitted(
              project,
              argument,
              resolvedArgumentType,
              topLevel,
              aliases,
              query,
              origins,
              budget,
            ))
          )
            return false;
      }
    } else {
      const operandType = await query(() => project.checker.getTypeAtLocation(operand));
      const resolvedOperandTypes = operandType
        ? await routeLoadResolvedTypes(project, operandType, aliases, query)
        : undefined;

      if (!resolvedOperandTypes) return false;

      for (const resolvedType of resolvedOperandTypes)
        if (
          !(await routeTransferExpressionAdmitted(
            project,
            operand,
            resolvedType,
            topLevel,
            aliases,
            query,
            origins,
            budget,
          ))
        )
          return false;
    }

    if (
      !(await routeTransferTypeMembersAdmitted(
        project,
        type,
        origins.admittedTypes.slice(beforeTypes),
        topLevel,
        aliases,
        query,
      ))
    )
      return false;

    origins.admittedTypes.push(type);
    return true;
  }

  if (current.kind === SyntaxKind.CallExpression) {
    const promiseArguments = await routeLoadStandardPromiseResolveArguments(
      project,
      current,
      query,
    );

    if (promiseArguments) {
      const beforeTypes = origins.admittedTypes.length;

      for (const argument of promiseArguments) {
        const argumentType = await query(() => project.checker.getTypeAtLocation(argument));
        const resolvedArgumentTypes = argumentType
          ? await routeLoadResolvedTypes(project, argumentType, aliases, query)
          : undefined;

        if (!resolvedArgumentTypes) return false;

        for (const resolvedArgumentType of resolvedArgumentTypes)
          if (
            !(await routeTransferExpressionAdmitted(
              project,
              argument,
              resolvedArgumentType,
              topLevel,
              aliases,
              query,
              origins,
              budget,
            ))
          )
            return false;
      }

      if (
        !(await routeTransferTypeMembersAdmitted(
          project,
          type,
          origins.admittedTypes.slice(beforeTypes),
          topLevel,
          aliases,
          query,
        ))
      )
        return false;

      origins.admittedTypes.push(type);
      return true;
    }
  }

  if (current.kind === SyntaxKind.Identifier) {
    const found = await query(() => project.checker.getSymbolAtLocation(current));

    if (!found) return false;

    return routeTransferLocalConstantAdmitted(
      project,
      found,
      type,
      topLevel,
      aliases,
      query,
      origins,
      budget,
    );
  }

  if (current.kind === SyntaxKind.ObjectLiteralExpression) {
    const admitted = await routeTransferObjectLiteralAdmitted(
      project,
      current,
      type,
      topLevel,
      aliases,
      query,
      origins,
      budget,
    );

    if (admitted) origins.admittedTypes.push(type);

    return admitted;
  }

  if (current.kind === SyntaxKind.ArrayLiteralExpression) {
    const admitted = await routeTransferArrayLiteralAdmitted(
      project,
      current,
      type,
      topLevel,
      aliases,
      query,
      origins,
      budget,
    );

    if (admitted) origins.admittedTypes.push(type);

    return admitted;
  }

  if (current.kind === SyntaxKind.NewExpression) {
    const admitted = await routeTransferNativeCollectionAdmitted(
      project,
      current,
      type,
      topLevel,
      aliases,
      query,
      origins,
      budget,
    );

    if (admitted) origins.admittedTypes.push(type);

    return admitted;
  }

  return routeTransferSelectedProperty(
    project,
    current,
    type,
    topLevel,
    aliases,
    query,
    origins,
    budget,
  );
}

async function routeLoadStandardPromiseResolveArguments(
  project: Project,
  expression: Node,
  query: NativeQuery,
): Promise<readonly Node[] | undefined> {
  if (expression.kind !== SyntaxKind.CallExpression) return undefined;

  const call = expression as CallExpressionNode;
  const property = call.expression as PropertyAccessExpressionNode | undefined;
  const receiver = property?.expression;
  const name = property?.name;

  if (
    !property ||
    property.kind !== SyntaxKind.PropertyAccessExpression ||
    receiver?.kind !== SyntaxKind.Identifier ||
    name?.getText(expression.getSourceFile()) !== "resolve"
  )
    return undefined;

  const promiseSymbol = await query(() => project.checker.getSymbolAtLocation(receiver));
  const resolveSymbol = await query(() => project.checker.getSymbolAtLocation(name));

  if (
    !(await isNativeStandardType(
      project,
      promiseSymbol,
      ["Promise"],
      "lib.es2015.promise.d.ts",
      query,
    )) ||
    !(await isNativeStandardType(
      project,
      resolveSymbol,
      ["resolve"],
      "lib.es2015.promise.d.ts",
      query,
    ))
  )
    return undefined;

  const signature = await query(() => project.checker.getResolvedSignature(expression));

  if (!signature?.declaration) return undefined;

  const signatureDeclaration = await query(() => signature.declaration!.resolve(project));
  const resolveDeclarations = resolveSymbol
    ? await Promise.all(
        resolveSymbol.declarations.map((item) => query(() => item.resolve(project))),
      )
    : [];

  if (
    !signatureDeclaration ||
    !resolveDeclarations.some((declaration) => declaration === signatureDeclaration)
  )
    return undefined;

  return call.arguments ?? [];
}

async function routeTransferLocalConstantAdmitted(
  project: Project,
  symbol: NativeSymbol,
  expectedType: Type,
  topLevel: boolean,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
  origins: RouteLoadOutputOriginState,
  budget: { remaining: number },
): Promise<boolean> {
  if (origins.activeVariables.has(symbol.id)) return false;

  origins.activeVariables.add(symbol.id);

  try {
    const declarations = await Promise.all(
      symbol.declarations.map((item) => query(() => item.resolve(project))),
    );

    if (declarations.length !== 1 || declarations[0]?.kind !== SyntaxKind.VariableDeclaration)
      return false;

    const declaration = declarations[0] as VariableDeclarationInitializerNode;
    const declarationList = declaration.parent;

    if (
      declarationList.kind !== SyntaxKind.VariableDeclarationList ||
      !(declarationList.flags & NodeFlags.Const) ||
      declaration.getStart(origins.source) < origins.loaderBody.getStart(origins.source) ||
      declaration.getEnd() > origins.loaderBody.getEnd()
    )
      return false;

    const initializer = declaration.initializer;

    if (!initializer) return false;

    const initializerType = await query(() => project.checker.getTypeAtLocation(initializer));

    if (!initializerType || (await routeLoadTypeIsDynamic(initializerType, query))) return false;

    if (
      (await routeLoadTypeRequiresAggregateStability(project, initializerType, aliases, query)) &&
      !(await routeLoadAggregateBindingStable(
        project,
        symbol,
        declaration as VariableDeclarationNode,
        origins.loaderBody,
        aliases,
        query,
      ))
    )
      return false;

    const assignableInitializer = await query(() =>
      project.checker.isTypeAssignableTo(initializerType, expectedType),
    );
    const collectionView = assignableInitializer
      ? true
      : await routeLoadCollectionTypesCompatible(project, expectedType, initializerType, query);

    if (!collectionView) return false;

    const sameType = await routeLoadTypesEquivalent(project, expectedType, initializerType, query);
    const actualAdmitted = await routeTransferExpressionAdmitted(
      project,
      initializer,
      initializerType,
      topLevel,
      aliases,
      query,
      origins,
      budget,
    );

    if (!actualAdmitted) return false;

    if (
      !sameType &&
      !(await routeTransferExpressionAdmitted(
        project,
        initializer,
        expectedType,
        topLevel,
        aliases,
        query,
        origins,
        budget,
      ))
    )
      return false;

    origins.admittedTypes.push(expectedType);

    return true;
  } finally {
    origins.activeVariables.delete(symbol.id);
  }
}

async function routeLoadCollectionTypesCompatible(
  project: Project,
  expected: Type,
  actual: Type,
  query: NativeQuery,
): Promise<boolean> {
  const mapExpected = await isNativeTypeIdentity(
    project,
    expected,
    ["Map", "ReadonlyMap"],
    "lib.es2015.collection.d.ts",
    query,
  );
  const mapActual = await isNativeTypeIdentity(
    project,
    actual,
    ["Map", "ReadonlyMap"],
    "lib.es2015.collection.d.ts",
    query,
  );
  const setExpected = await isNativeTypeIdentity(
    project,
    expected,
    ["Set", "ReadonlySet"],
    "lib.es2015.collection.d.ts",
    query,
  );
  const setActual = await isNativeTypeIdentity(
    project,
    actual,
    ["Set", "ReadonlySet"],
    "lib.es2015.collection.d.ts",
    query,
  );

  if ((!mapExpected || !mapActual) && (!setExpected || !setActual)) return false;

  const expectedReference = expected.isTypeReference() ? expected : undefined;
  const actualReference = actual.isTypeReference() ? actual : undefined;

  if (!expectedReference || !actualReference) return false;

  const expectedArguments = await query(() => project.checker.getTypeArguments(expectedReference));
  const actualArguments = await query(() => project.checker.getTypeArguments(actualReference));

  if (expectedArguments.length !== actualArguments.length) return false;

  for (let index = 0; index < expectedArguments.length; index++)
    if (
      !(await routeLoadTypesEquivalent(
        project,
        expectedArguments[index]!,
        actualArguments[index]!,
        query,
      ))
    )
      return false;

  return true;
}

async function routeLoadResolveConstantExpression(
  project: Project,
  expression: Node,
  loaderBody: Node,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
  visited = new Set<number>(),
): Promise<Node | undefined> {
  const current = unwrapRouteExpression(expression);

  if (
    current.kind === SyntaxKind.ArrayLiteralExpression ||
    current.kind === SyntaxKind.ObjectLiteralExpression
  )
    return current;

  if (current.kind !== SyntaxKind.Identifier) return undefined;

  const found = await routeLoadIdentifierValueSymbol(project, current, query);
  const symbol = found ? await query(() => followAlias(project, found, query)) : undefined;

  if (!symbol || visited.has(symbol.id)) return undefined;

  visited.add(symbol.id);

  try {
    const declaration = await routeLoadLocalConstDeclaration(project, symbol, loaderBody, query);
    const initializer = declaration?.initializer;

    if (!declaration || !initializer) return undefined;

    const initializerType = await query(() => project.checker.getTypeAtLocation(current));

    if (
      !initializerType ||
      !(await routeLoadTypeRequiresAggregateStability(project, initializerType, aliases, query)) ||
      !(await routeLoadAggregateBindingStable(
        project,
        symbol,
        declaration,
        loaderBody,
        aliases,
        query,
      ))
    )
      return undefined;

    return routeLoadResolveConstantExpression(
      project,
      initializer,
      loaderBody,
      aliases,
      query,
      visited,
    );
  } finally {
    visited.delete(symbol.id);
  }
}

async function routeTransferNativeCollectionAdmitted(
  project: Project,
  expression: Node,
  type: Type,
  topLevel: boolean,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
  origins: RouteLoadOutputOriginState,
  budget: { remaining: number },
): Promise<boolean> {
  const map = await isNativeTypeIdentity(
    project,
    type,
    ["Map", "ReadonlyMap"],
    "lib.es2015.collection.d.ts",
    query,
  );
  const set = await isNativeTypeIdentity(
    project,
    type,
    ["Set", "ReadonlySet"],
    "lib.es2015.collection.d.ts",
    query,
  );

  if (!map && !set) return false;

  const reference = type.isTypeReference() ? type : undefined;
  const constructor = (expression as NewExpressionNode).expression;

  if (!reference || !constructor) return false;

  const constructorSymbol = await query(() => project.checker.getSymbolAtLocation(constructor));

  if (
    map
      ? !(await isNativeStandardType(
          project,
          constructorSymbol,
          ["Map"],
          "lib.es2015.collection.d.ts",
          query,
        ))
      : !(await isNativeStandardType(
          project,
          constructorSymbol,
          ["Set"],
          "lib.es2015.collection.d.ts",
          query,
        ))
  )
    return false;

  const typeArguments = await query(() => project.checker.getTypeArguments(reference));
  const arguments_ = (expression as NewExpressionNode).arguments ?? [];
  const expectedArgumentCount = map ? 2 : 1;

  if (typeArguments.length !== expectedArgumentCount || arguments_.length !== 1) return false;

  const sourceExpression = await routeLoadResolveConstantExpression(
    project,
    arguments_[0]!,
    origins.loaderBody,
    aliases,
    query,
  );

  if (!sourceExpression || sourceExpression.kind !== SyntaxKind.ArrayLiteralExpression)
    return false;

  const entries = (sourceExpression as ArrayLiteralExpressionNode).elements ?? [];
  const keyAdmittedTypes: Type[] = [];
  const valueAdmittedTypes: Type[] = [];
  const elementAdmittedTypes: Type[] = [];
  const keyType = map ? typeArguments[0] : undefined;
  const valueType = map ? typeArguments[1] : undefined;
  const elementType = set ? typeArguments[0] : undefined;

  for (const entry of entries) {
    if (entry.kind === SyntaxKind.SpreadElement) return false;

    if (map) {
      const tuple = await routeLoadResolveConstantExpression(
        project,
        entry,
        origins.loaderBody,
        aliases,
        query,
      );

      if (!tuple || tuple.kind !== SyntaxKind.ArrayLiteralExpression) return false;

      const tupleElements = (tuple as ArrayLiteralExpressionNode).elements ?? [];

      if (tupleElements.length !== 2) return false;

      const keyExpression = tupleElements[0]!;
      const memberExpression = tupleElements[1]!;
      const entryKeyType = await query(() => project.checker.getTypeAtLocation(keyExpression));
      const entryValueType = await query(() => project.checker.getTypeAtLocation(memberExpression));

      const keyAdmittedStart = origins.admittedTypes.length;

      if (
        !entryKeyType ||
        !entryValueType ||
        !(await routeTransferExpressionAdmitted(
          project,
          keyExpression,
          entryKeyType,
          false,
          aliases,
          query,
          origins,
          budget,
        ))
      )
        return false;

      keyAdmittedTypes.push(...origins.admittedTypes.slice(keyAdmittedStart));

      const valueAdmittedStart = origins.admittedTypes.length;

      if (
        !(await routeTransferExpressionAdmitted(
          project,
          memberExpression,
          entryValueType,
          false,
          aliases,
          query,
          origins,
          budget,
        ))
      )
        return false;

      valueAdmittedTypes.push(...origins.admittedTypes.slice(valueAdmittedStart));
    } else {
      const memberType = await query(() => project.checker.getTypeAtLocation(entry));
      const elementAdmittedStart = origins.admittedTypes.length;

      if (
        !memberType ||
        !(await routeTransferExpressionAdmitted(
          project,
          entry,
          memberType,
          false,
          aliases,
          query,
          origins,
          budget,
        ))
      )
        return false;

      elementAdmittedTypes.push(...origins.admittedTypes.slice(elementAdmittedStart));
    }
  }

  if (
    map &&
    keyType &&
    valueType &&
    !(await routeTransferTypeMembersAdmitted(
      project,
      keyType,
      keyAdmittedTypes,
      false,
      aliases,
      query,
    ))
  )
    return false;

  if (
    map &&
    valueType &&
    !(await routeTransferTypeMembersAdmitted(
      project,
      valueType,
      valueAdmittedTypes,
      false,
      aliases,
      query,
    ))
  )
    return false;

  if (
    set &&
    elementType &&
    !(await routeTransferTypeMembersAdmitted(
      project,
      elementType,
      elementAdmittedTypes,
      false,
      aliases,
      query,
    ))
  )
    return false;

  return true;
}

async function routeLoadResolvePropertyName(
  project: Project,
  name: Node,
  query: NativeQuery,
): Promise<string | undefined> {
  if (name.kind === SyntaxKind.Identifier) return name.getText(name.getSourceFile());

  if (
    name.kind === SyntaxKind.StringLiteral ||
    name.kind === SyntaxKind.NumericLiteral ||
    name.kind === SyntaxKind.NoSubstitutionTemplateLiteral
  )
    return (name as StringLikeNode).text;

  const constant = await query(() => project.checker.getConstantValue(name));

  return typeof constant === "string" || typeof constant === "number"
    ? String(constant)
    : undefined;
}

async function routeTransferObjectLiteralAdmitted(
  project: Project,
  expression: Node,
  type: Type,
  topLevel: boolean,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
  origins: RouteLoadOutputOriginState,
  budget: { remaining: number },
): Promise<boolean> {
  const properties = (expression as ObjectLiteralExpressionNode).properties ?? [];
  const shape = await routeTransferRecordShapeAdmitted(project, type, aliases, query);

  if (!shape) return false;

  const covered = new Set<string>();

  for (const property of properties) {
    if (property.kind === SyntaxKind.SpreadAssignment) {
      const spreadExpression = (property as SpreadExpressionNode).expression;
      const spreadType = spreadExpression
        ? await query(() => project.checker.getTypeAtLocation(spreadExpression))
        : undefined;

      if (
        !spreadExpression ||
        !spreadType ||
        !(await routeTransferExpressionAdmitted(
          project,
          spreadExpression,
          spreadType,
          false,
          aliases,
          query,
          origins,
          budget,
        ))
      )
        return false;

      for (const sourceMember of await query(() =>
        project.checker.getPropertiesOfType(spreadType),
      )) {
        const name = String(sourceMember.name);
        const member = await query(() => project.checker.getPropertyOfType(type, name));
        const memberType = member
          ? await query(() => project.checker.getTypeOfSymbol(member))
          : await routeTransferIndexValueType(project, type, name, query);
        const valueResolution = await routeLoadResolveObjectProperty(
          project,
          spreadExpression,
          name,
          aliases,
          origins.loaderBody,
          query,
          new Set(),
        );

        if (!memberType || valueResolution.kind === "unproved") return false;

        if (valueResolution.kind === "absent") {
          if (
            sourceMember.flags & SymbolFlags.Optional &&
            (await routeTransferTypeAdmitted(
              project,
              memberType,
              false,
              aliases,
              query,
              new Set(),
              { remaining: budget.remaining },
            ))
          )
            continue;

          return false;
        }

        if (
          !(await routeTransferExpressionAdmitted(
            project,
            valueResolution.expression,
            memberType,
            false,
            aliases,
            query,
            origins,
            budget,
          ))
        )
          return false;

        covered.add(name);
      }

      continue;
    }

    if (property.kind === SyntaxKind.PropertyAssignment) {
      const assignment = property as PropertyAssignmentNode;
      const name = assignment.name
        ? await routeLoadResolvePropertyName(project, assignment.name, query)
        : undefined;
      const initializer = assignment.initializer;

      if (!name || name === "__proto__" || !initializer) return false;

      const member = await query(() => project.checker.getPropertyOfType(type, name));
      const memberType = member
        ? await query(() => project.checker.getTypeOfSymbol(member))
        : await routeTransferIndexValueType(project, type, name, query);
      const initializerType = await query(() => project.checker.getTypeAtLocation(initializer));

      if (!memberType || !initializerType || (await routeLoadTypeIsDynamic(memberType, query)))
        return false;

      const admittedStart = origins.admittedTypes.length;

      if (
        !(await routeTransferExpressionAdmitted(
          project,
          initializer,
          initializerType,
          false,
          aliases,
          query,
          origins,
          budget,
        ))
      )
        return false;

      if (
        !(await routeTransferTypeMembersAdmitted(
          project,
          memberType,
          origins.admittedTypes.slice(admittedStart),
          false,
          aliases,
          query,
        ))
      )
        return false;

      covered.add(name);
      continue;
    }

    if (property.kind === SyntaxKind.ShorthandPropertyAssignment) {
      const shorthand = property as ShorthandPropertyAssignmentNode;
      const name = shorthand.name?.getText(expression.getSourceFile());

      if (!name) return false;

      const member = await query(() => project.checker.getPropertyOfType(type, name));
      const memberType = member
        ? await query(() => project.checker.getTypeOfSymbol(member))
        : await routeTransferIndexValueType(project, type, name, query);
      const valueSymbol = await query(() =>
        project.checker.getShorthandAssignmentValueSymbol(property),
      );
      const valueType = valueSymbol
        ? await query(() => project.checker.getTypeOfSymbolAtLocation(valueSymbol, property))
        : undefined;

      if (
        !memberType ||
        !valueSymbol ||
        !valueType ||
        (await routeLoadTypeIsDynamic(memberType, query))
      )
        return false;

      const admittedStart = origins.admittedTypes.length;
      const valueIsOrdinary = await routeTransferTypeAdmitted(
        project,
        valueType,
        false,
        aliases,
        query,
        new Set(),
        { remaining: budget.remaining },
      );

      if (
        !valueIsOrdinary &&
        !(await routeTransferLocalConstantAdmitted(
          project,
          valueSymbol,
          valueType,
          false,
          aliases,
          query,
          origins,
          budget,
        ))
      )
        return false;

      if (
        !(await routeTransferTypeMembersAdmitted(
          project,
          memberType,
          origins.admittedTypes.slice(admittedStart),
          false,
          aliases,
          query,
        ))
      )
        return false;

      covered.add(name);
      continue;
    }

    return false;
  }

  for (const property of shape) {
    const name = String(property.name);

    if (covered.has(name)) continue;

    if (property.flags & SymbolFlags.Optional) {
      const memberType = await query(() => project.checker.getTypeOfSymbol(property));

      if (
        memberType &&
        (await routeTransferTypeAdmitted(project, memberType, false, aliases, query, new Set(), {
          remaining: budget.remaining,
        }))
      )
        continue;
    }

    return false;
  }

  return true;
}

async function routeTransferRecordShapeAdmitted(
  project: Project,
  type: Type,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
): Promise<readonly NativeSymbol[] | undefined> {
  if (type.isUnionType() || type.isIntersectionType() || !(type.flags & TypeFlags.Object))
    return undefined;

  const symbol = await query(() => type.getSymbol());
  const declarations = symbol
    ? await Promise.all(symbol.declarations.map((item) => query(() => item.resolve(project))))
    : [];

  if (
    declarations.some(
      (declaration) =>
        declaration?.kind === SyntaxKind.ClassDeclaration ||
        declaration?.kind === SyntaxKind.ClassExpression,
    )
  )
    return undefined;

  const calls = await query(() => project.checker.getSignaturesOfType(type, SignatureKind.Call));
  const constructors = await query(() =>
    project.checker.getSignaturesOfType(type, SignatureKind.Construct),
  );

  if (calls.length > 0 || constructors.length > 0) return undefined;

  const properties = await query(() => project.checker.getPropertiesOfType(type));
  const indexes = await query(() => project.checker.getIndexInfosOfType(type));

  if (properties.length === 0 && indexes.length === 0)
    return (await routeLoadEmptyRecordEvidence(project, type, query)) ? properties : undefined;

  for (const property of properties) {
    const name = String(property.name);

    if (name.startsWith("__@") || name.startsWith("__#")) return undefined;

    const memberDeclarations = await Promise.all(
      property.declarations.map((item) => query(() => item.resolve(project))),
    );

    if (
      memberDeclarations.length !== property.declarations.length ||
      memberDeclarations.some(
        (declaration) =>
          declaration === undefined ||
          declaration.kind === SyntaxKind.GetAccessor ||
          declaration.kind === SyntaxKind.SetAccessor,
      )
    )
      return undefined;
  }

  for (const index of indexes) {
    const keyType = index.keyType;
    const keys = keyType.isUnionType() ? await query(() => keyType.getTypes()) : [keyType];

    if (
      keys.length === 0 ||
      keys.some((key) => !(key.flags & (TypeFlags.StringLike | TypeFlags.NumberLike))) ||
      !(await routeTransferTypeAdmitted(
        project,
        index.valueType,
        false,
        aliases,
        query,
        new Set(),
        { remaining: 512 },
      ))
    )
      return undefined;
  }

  return properties;
}

async function routeTransferIndexValueType(
  project: Project,
  type: Type,
  name: string,
  query: NativeQuery,
): Promise<Type | undefined> {
  const indexes = await query(() => project.checker.getIndexInfosOfType(type));
  const numeric = /^\d+$/u.test(name);

  return indexes.find(
    (index) => index.keyType.flags & (numeric ? TypeFlags.NumberLike : TypeFlags.StringLike),
  )?.valueType;
}

async function routeTransferArrayLiteralAdmitted(
  project: Project,
  expression: Node,
  type: Type,
  topLevel: boolean,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
  origins: RouteLoadOutputOriginState,
  budget: { remaining: number },
): Promise<boolean> {
  const tuple = await query(() => project.checker.isTupleType(type));
  const array = tuple || (await query(() => project.checker.isArrayType(type)));

  if (!array || !type.isTypeReference()) return false;

  if (!tuple) {
    const symbol = await query(() => type.getSymbol());

    if (
      !symbol ||
      !(await isNativeStandardType(
        project,
        symbol,
        ["Array", "ReadonlyArray"],
        "lib.es5.d.ts",
        query,
        { allowMergedDeclarations: true },
      ))
    )
      return false;
  }

  const expectedTypes = await query(() => project.checker.getTypeArguments(type));
  const elements = (expression as ArrayLiteralExpressionNode).elements ?? [];

  if (tuple && expectedTypes.length !== elements.length) return false;
  if (!tuple && expectedTypes.length !== 1) return false;

  const admittedTypesByElement: Type[][] = [];

  for (const [index, element] of elements.entries()) {
    if (element.kind === SyntaxKind.OmittedExpression) {
      admittedTypesByElement.push([]);
      continue;
    }

    const child =
      element.kind === SyntaxKind.SpreadElement
        ? (element as SpreadExpressionNode).expression
        : element;
    const childType = child
      ? await query(() => project.checker.getTypeAtLocation(child))
      : undefined;
    const admittedStart = origins.admittedTypes.length;

    if (
      !child ||
      !childType ||
      !(await routeTransferExpressionAdmitted(
        project,
        child,
        childType,
        false,
        aliases,
        query,
        origins,
        budget,
      ))
    )
      return false;

    const childAdmittedTypes = origins.admittedTypes.slice(admittedStart);

    if (
      tuple &&
      !(await routeTransferTypeMembersAdmitted(
        project,
        expectedTypes[index]!,
        childAdmittedTypes,
        false,
        aliases,
        query,
      ))
    )
      return false;

    admittedTypesByElement.push(childAdmittedTypes);
  }

  if (!tuple) {
    const elementAdmittedTypes = admittedTypesByElement.flat();

    return routeTransferTypeMembersAdmitted(
      project,
      expectedTypes[0]!,
      elementAdmittedTypes,
      false,
      aliases,
      query,
    );
  }

  return true;
}

async function routeTransferSelectedProperty(
  project: Project,
  expression: Node,
  type: Type,
  topLevel: boolean,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
  origins: RouteLoadOutputOriginState,
  budget: { remaining: number },
): Promise<boolean> {
  const memberExpression =
    expression.kind === SyntaxKind.PropertyAccessExpression
      ? (expression as PropertyAccessExpressionNode).name
      : expression.kind === SyntaxKind.ElementAccessExpression
        ? (expression as ElementAccessExpressionNode).argumentExpression
        : undefined;
  const objectExpression =
    expression.kind === SyntaxKind.PropertyAccessExpression
      ? (expression as PropertyAccessExpressionNode).expression
      : expression.kind === SyntaxKind.ElementAccessExpression
        ? (expression as ElementAccessExpressionNode).expression
        : undefined;
  const name = memberExpression
    ? await routeLoadResolvePropertyName(project, memberExpression, query)
    : undefined;

  if (!objectExpression || name === undefined) return false;

  const valueResolution = await routeLoadResolveObjectProperty(
    project,
    objectExpression,
    name,
    aliases,
    origins.loaderBody,
    query,
    new Set(),
  );

  if (valueResolution.kind !== "value") return false;

  const valueExpression = valueResolution.expression;
  const valueType = await query(() => project.checker.getTypeAtLocation(valueExpression));
  const admittedStart = origins.admittedTypes.length;

  if (
    !valueType ||
    !(await routeTransferExpressionAdmitted(
      project,
      valueExpression,
      valueType,
      false,
      aliases,
      query,
      origins,
      budget,
    ))
  )
    return false;

  return routeTransferTypeMembersAdmitted(
    project,
    type,
    origins.admittedTypes.slice(admittedStart),
    topLevel,
    aliases,
    query,
  );
}

type RouteLoadObjectPropertyResolution =
  | { readonly kind: "value"; readonly expression: Node }
  | { readonly kind: "absent" }
  | { readonly kind: "unproved" };

async function routeLoadResolveObjectProperty(
  project: Project,
  objectExpression: Node,
  name: string,
  aliases: RouteDataTypeAliases,
  loaderBody: Node,
  query: NativeQuery,
  visited: Set<number>,
): Promise<RouteLoadObjectPropertyResolution> {
  const current = unwrapRouteExpression(objectExpression);

  if (current.kind === SyntaxKind.ObjectLiteralExpression) {
    const properties = (current as ObjectLiteralExpressionNode).properties ?? [];

    for (let index = properties.length - 1; index >= 0; index--) {
      const property = properties[index]!;

      if (property.kind === SyntaxKind.SpreadAssignment) {
        const spread = (property as SpreadExpressionNode).expression;

        if (!spread) return { kind: "unproved" };

        const selected = await routeLoadResolveObjectProperty(
          project,
          spread,
          name,
          aliases,
          loaderBody,
          query,
          visited,
        );

        if (selected.kind !== "absent") return selected;

        continue;
      }

      const memberName = (property as NamedMemberNode).name;

      if (!memberName) return { kind: "unproved" };

      const propertyName = await routeLoadResolvePropertyName(project, memberName, query);

      if (propertyName === undefined) return { kind: "unproved" };
      if (propertyName !== name) continue;

      if (property.kind === SyntaxKind.PropertyAssignment) {
        const initializer = (property as PropertyAssignmentNode).initializer;

        return initializer ? { kind: "value", expression: initializer } : { kind: "unproved" };
      }

      if (property.kind === SyntaxKind.ShorthandPropertyAssignment) {
        return { kind: "value", expression: (property as ShorthandPropertyAssignmentNode).name! };
      }

      return { kind: "unproved" };
    }

    return { kind: "absent" };
  }

  if (current.kind === SyntaxKind.Identifier) {
    const found = await query(() => project.checker.getSymbolAtLocation(current));
    const symbol = found ? await query(() => followAlias(project, found, query)) : undefined;

    if (!symbol || visited.has(symbol.id)) return { kind: "unproved" };

    visited.add(symbol.id);

    try {
      const declaration = await routeLoadLocalConstDeclaration(project, symbol, loaderBody, query);

      if (
        !declaration ||
        !declaration.initializer ||
        !(await routeLoadAggregateBindingStable(
          project,
          symbol,
          declaration,
          loaderBody,
          aliases,
          query,
        ))
      )
        return { kind: "unproved" };

      return routeLoadResolveObjectProperty(
        project,
        declaration.initializer,
        name,
        aliases,
        loaderBody,
        query,
        visited,
      );
    } finally {
      visited.delete(symbol.id);
    }
  }

  return { kind: "unproved" };
}

async function routeLoadLocalConstDeclaration(
  project: Project,
  symbol: NativeSymbol,
  loaderBody: Node,
  query: NativeQuery,
): Promise<VariableDeclarationNode | undefined> {
  const declarations = await Promise.all(
    symbol.declarations.map((item) => query(() => item.resolve(project))),
  );

  if (declarations.length !== 1 || declarations[0]?.kind !== SyntaxKind.VariableDeclaration)
    return undefined;

  const declaration = declarations[0] as VariableDeclarationNode;
  const declarationList = declaration.parent;
  const source = loaderBody.getSourceFile();

  return declarationList.kind === SyntaxKind.VariableDeclarationList &&
    !!(declarationList.flags & NodeFlags.Const) &&
    declaration.getStart(source) >= loaderBody.getStart(source) &&
    declaration.getEnd() <= loaderBody.getEnd()
    ? declaration
    : undefined;
}

async function routeLoadIdentifierValueSymbol(
  project: Project,
  node: Node,
  query: NativeQuery,
): Promise<NativeSymbol | undefined> {
  const parent = node.parent;
  const shorthand =
    parent.kind === SyntaxKind.ShorthandPropertyAssignment &&
    (parent as ShorthandPropertyAssignmentNode).name === node;

  return shorthand
    ? await query(() => project.checker.getShorthandAssignmentValueSymbol(parent))
    : await query(() => project.checker.getSymbolAtLocation(node));
}

function routeLoadContainsNode(parent: Node, child: Node): boolean {
  let current = child;

  while (current !== parent && current.parent !== current) current = current.parent;

  return current === parent;
}

function routeLoadReturnBelongsToLoaderBody(statement: Node, loaderBody: Node): boolean {
  let current = statement;

  while (current !== loaderBody && current.parent !== current) {
    current = current.parent;

    if (current !== loaderBody && isRouteLoadNestedFunctionBoundary(current)) return false;
  }

  return current === loaderBody;
}

function routeLoadTransparentExpressionParent(node: Node): Node | undefined {
  const parent = node.parent;

  return (parent.kind === SyntaxKind.ParenthesizedExpression ||
    parent.kind === SyntaxKind.AsExpression ||
    parent.kind === SyntaxKind.TypeAssertionExpression ||
    parent.kind === SyntaxKind.SatisfiesExpression ||
    parent.kind === SyntaxKind.NonNullExpression) &&
    (parent as ExpressionWrapperNode).expression === node
    ? parent
    : undefined;
}

async function routeLoadNativeCollectionConstructorArgument(
  project: Project,
  expression: Node,
  query: NativeQuery,
): Promise<boolean> {
  let current = expression;

  while (true) {
    const parent = routeLoadTransparentExpressionParent(current);

    if (!parent) break;

    current = parent;
  }

  const construction = current.parent;

  if (construction.kind !== SyntaxKind.NewExpression) return false;

  const arguments_ = (construction as NewExpressionNode).arguments ?? [];

  if (arguments_.length !== 1 || unwrapRouteExpression(arguments_[0]!) !== current) return false;

  const constructor = (construction as NewExpressionNode).expression;

  if (!constructor) return false;

  const symbol = await query(() => project.checker.getSymbolAtLocation(constructor));

  return (
    (await isNativeStandardType(project, symbol, ["Map"], "lib.es2015.collection.d.ts", query)) ||
    (await isNativeStandardType(project, symbol, ["Set"], "lib.es2015.collection.d.ts", query))
  );
}

async function routeLoadTypeRequiresAggregateStability(
  project: Project,
  type: Type,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
): Promise<boolean> {
  const members = type.isUnionType() ? await query(() => type.getTypes()) : [type];

  for (const member of members) {
    const tuple = await query(() => project.checker.isTupleType(member));
    const array = tuple || (await query(() => project.checker.isArrayType(member)));

    if (array) {
      if (tuple) return true;

      const symbol = await query(() => member.getSymbol());

      if (
        symbol &&
        (await isNativeStandardType(
          project,
          symbol,
          ["Array", "ReadonlyArray"],
          "lib.es5.d.ts",
          query,
          { allowMergedDeclarations: true },
        ))
      )
        return true;
    }

    if (
      (await isNativeTypeIdentity(
        project,
        member,
        ["Map", "ReadonlyMap"],
        "lib.es2015.collection.d.ts",
        query,
      )) ||
      (await isNativeTypeIdentity(
        project,
        member,
        ["Set", "ReadonlySet"],
        "lib.es2015.collection.d.ts",
        query,
      ))
    )
      return true;

    if (await routeTransferRecordShapeAdmitted(project, member, aliases, query)) return true;
  }

  return false;
}

async function routeLoadAggregateBindingStable(
  project: Project,
  symbol: NativeSymbol,
  declaration: VariableDeclarationNode,
  loaderBody: Node,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
): Promise<boolean> {
  const pending: Array<{ symbol: NativeSymbol; declaration: VariableDeclarationNode }> = [
    { symbol, declaration },
  ];
  const visited = new Set<number>();
  const identifiers: Node[] = [];

  routeLoadWalkNodes(loaderBody, (item) => {
    if (item.kind === SyntaxKind.Identifier) identifiers.push(item);
  });

  while (pending.length > 0) {
    const current = pending.pop()!;
    const target = await query(() => followAlias(project, current.symbol, query));

    if (visited.has(target.id)) continue;

    visited.add(target.id);

    if (current.declaration.name && current.declaration.name.kind === SyntaxKind.Identifier) {
      const declarationSymbol = await routeLoadIdentifierValueSymbol(
        project,
        current.declaration.name,
        query,
      );

      if (
        !declarationSymbol ||
        (await query(() => followAlias(project, declarationSymbol, query))).id !== target.id
      )
        return false;
    }

    for (const reference of identifiers) {
      if (reference === current.declaration.name) continue;

      const found = await routeLoadIdentifierValueSymbol(project, reference, query);

      if (!found) continue;

      const referenceSymbol = await query(() => followAlias(project, found, query));

      if (referenceSymbol.id !== target.id) continue;

      let node = reference;
      let sawMemberRead = false;
      let sawSpreadRead = false;
      let classified = false;

      while (node !== loaderBody) {
        const parent = node.parent;
        const transparentParent = routeLoadTransparentExpressionParent(node);

        if (transparentParent) {
          node = transparentParent;
          continue;
        }

        if (
          (parent.kind === SyntaxKind.PropertyAccessExpression &&
            (parent as PropertyAccessExpressionNode).expression === node) ||
          (parent.kind === SyntaxKind.ElementAccessExpression &&
            (parent as ElementAccessExpressionNode).expression === node)
        ) {
          sawMemberRead = true;
          node = parent;
          continue;
        }

        if (parent.kind === SyntaxKind.BinaryExpression) {
          const operator = (parent as BinaryExpressionNode).operatorToken?.getText(
            parent.getSourceFile(),
          );

          if (
            operator === "=" ||
            operator === "+=" ||
            operator === "-=" ||
            operator === "*=" ||
            operator === "/=" ||
            operator === "%=" ||
            operator === "**=" ||
            operator === "<<=" ||
            operator === ">>=" ||
            operator === ">>>=" ||
            operator === "&=" ||
            operator === "|=" ||
            operator === "^=" ||
            operator === "&&=" ||
            operator === "||=" ||
            operator === "??="
          )
            return false;

          node = parent;
          continue;
        }

        if (
          parent.kind === SyntaxKind.PrefixUnaryExpression ||
          parent.kind === SyntaxKind.PostfixUnaryExpression
        ) {
          const operator = parent.getText(parent.getSourceFile()).slice(0, 8);

          if (
            operator.startsWith("++") ||
            operator.startsWith("--") ||
            operator.startsWith("delete")
          )
            return false;

          node = parent;
          continue;
        }

        if (parent.kind === SyntaxKind.CallExpression) return false;

        if (parent.kind === SyntaxKind.NewExpression) {
          if (!(await routeLoadNativeCollectionConstructorArgument(project, reference, query)))
            return false;

          classified = true;
          break;
        }

        if (parent.kind === SyntaxKind.VariableDeclaration) {
          const aliasDeclaration = parent as VariableDeclarationNode;
          const initializer = aliasDeclaration.initializer;
          const aliasName = aliasDeclaration.name;
          const aliasSymbol =
            aliasName?.kind === SyntaxKind.Identifier
              ? await routeLoadIdentifierValueSymbol(project, aliasName, query)
              : undefined;
          const aliasBinding =
            aliasSymbol && initializer && routeLoadContainsNode(initializer, reference)
              ? await routeLoadLocalConstDeclaration(
                  project,
                  await query(() => followAlias(project, aliasSymbol, query)),
                  loaderBody,
                  query,
                )
              : undefined;
          const directAlias = !!initializer && unwrapRouteExpression(initializer) === reference;
          const initializerType =
            aliasBinding && initializer
              ? await query(() => project.checker.getTypeAtLocation(initializer))
              : undefined;
          const aggregateAlias = initializerType
            ? await routeLoadTypeRequiresAggregateStability(
                project,
                initializerType,
                aliases,
                query,
              )
            : false;

          if (aliasBinding && aliasSymbol && (directAlias || aggregateAlias)) {
            pending.push({ symbol: aliasSymbol, declaration: aliasBinding });
            classified = true;
            break;
          }

          if (sawMemberRead || sawSpreadRead) {
            classified = true;
            break;
          }

          return false;
        }

        if (parent.kind === SyntaxKind.ReturnStatement) {
          const expression = (parent as ReturnStatementNode).expression;

          if (
            !expression ||
            !routeLoadContainsNode(expression, node) ||
            !routeLoadReturnBelongsToLoaderBody(parent, loaderBody)
          )
            return false;

          classified = true;
          break;
        }

        if (
          parent.kind === SyntaxKind.PropertyAssignment ||
          parent.kind === SyntaxKind.ShorthandPropertyAssignment
        ) {
          node = parent;
          continue;
        }

        if (
          parent.kind === SyntaxKind.SpreadAssignment ||
          parent.kind === SyntaxKind.SpreadElement
        ) {
          sawSpreadRead = true;
          node = parent;
          continue;
        }

        if (
          parent.kind === SyntaxKind.ObjectLiteralExpression ||
          parent.kind === SyntaxKind.ArrayLiteralExpression ||
          parent.kind === SyntaxKind.ConditionalExpression
        ) {
          node = parent;
          continue;
        }

        return false;
      }

      if (!classified) return false;
    }
  }

  return true;
}

async function routeTransferTypeAdmitted(
  project: Project,
  type: Type,
  topLevel: boolean,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
  active: Set<string>,
  budget: { remaining: number },
): Promise<boolean> {
  if (budget.remaining-- <= 0 || type.isErrorType()) return false;

  const flags = type.flags;

  if (flags & (TypeFlags.Any | TypeFlags.Unknown)) return false;
  if (flags & TypeFlags.Never) return true;

  const activeKey = String(type.id) + ":" + String(topLevel);

  if (active.has(activeKey)) return true;

  active.add(activeKey);

  try {
    if (
      topLevel &&
      (await routeDataTypeMatches(project, type, aliases.staticWrapperSymbols, query))
    ) {
      if (!type.isTypeReference()) return false;

      const arguments_ = await query(() => project.checker.getTypeArguments(type));

      if (arguments_.length !== 1) return false;

      return await routeTransferTypeAdmitted(
        project,
        arguments_[0]!,
        true,
        { ...aliases, staticWrapperSymbols: new Set<number>() },
        query,
        active,
        budget,
      );
    }

    if (topLevel && (await routeDataTypeMatches(project, type, aliases.responseSymbols, query)))
      return true;

    if (await routeDataTypeMatches(project, type, aliases.responseSymbols, query)) return false;
    if (await routeDataTypeMatches(project, type, aliases.serverNodeSymbols, query)) return false;

    return await routeTransferTypeAdmittedActive(
      project,
      type,
      topLevel,
      aliases,
      query,
      active,
      budget,
    );
  } finally {
    active.delete(activeKey);
  }
}

async function routeTransferTypeAdmittedActive(
  project: Project,
  type: Type,
  topLevel: boolean,
  aliases: RouteDataTypeAliases,
  query: NativeQuery,
  active: Set<string>,
  budget: { remaining: number },
): Promise<boolean> {
  const flags = type.flags;

  if (type.isUnionType() || type.isIntersectionType()) {
    const members = await query(() => type.getTypes());

    if (members.length === 0) return false;

    if (
      topLevel &&
      type.isIntersectionType() &&
      (await query(() => project.checker.isTypeAssignableTo(type, aliases.response)))
    )
      return true;

    for (const member of members) {
      if (topLevel && (await routeDataTypeMatches(project, member, aliases.responseSymbols, query)))
        continue;

      if (
        !(await routeTransferTypeAdmitted(
          project,
          member,
          topLevel,
          aliases,
          query,
          active,
          budget,
        ))
      )
        return false;
    }

    return true;
  }

  if (type.isTypeParameter()) {
    const constraint = await query(() => project.checker.getConstraintOfTypeParameter(type));

    return (
      constraint !== undefined &&
      routeTransferTypeAdmitted(project, constraint, topLevel, aliases, query, active, budget)
    );
  }

  if (
    flags &
    (TypeFlags.StringLike |
      TypeFlags.NumberLike |
      TypeFlags.BooleanLike |
      TypeFlags.BigIntLike |
      TypeFlags.EnumLike |
      TypeFlags.Null |
      TypeFlags.Undefined |
      TypeFlags.Void)
  )
    return true;

  if (!(flags & TypeFlags.Object)) return false;

  if (await query(() => project.checker.isTupleType(type))) {
    if (!type.isTypeReference()) return false;

    const elements = await query(() => project.checker.getTypeArguments(type));

    for (const element of elements)
      if (
        !(await routeTransferTypeAdmitted(project, element, false, aliases, query, active, budget))
      )
        return false;

    return true;
  }

  if (await isNativeTypeIdentity(project, type, ["Date"], "lib.es5.d.ts", query)) return true;

  if (
    await isNativeTypeIdentity(
      project,
      type,
      ["Map", "ReadonlyMap"],
      "lib.es2015.collection.d.ts",
      query,
    )
  ) {
    if (!type.isTypeReference()) return false;

    const arguments_ = await query(() => project.checker.getTypeArguments(type));

    if (arguments_.length !== 2) return false;

    for (const argument of arguments_)
      if (
        !(await routeTransferTypeAdmitted(project, argument, false, aliases, query, active, budget))
      )
        return false;

    return true;
  }

  if (
    await isNativeTypeIdentity(
      project,
      type,
      ["Set", "ReadonlySet"],
      "lib.es2015.collection.d.ts",
      query,
    )
  ) {
    if (!type.isTypeReference()) return false;

    const arguments_ = await query(() => project.checker.getTypeArguments(type));

    return (
      arguments_.length === 1 &&
      routeTransferTypeAdmitted(project, arguments_[0]!, false, aliases, query, active, budget)
    );
  }

  if (await query(() => project.checker.isArrayType(type))) {
    const symbol = await query(() => type.getSymbol());

    if (
      !symbol ||
      !(await isNativeStandardType(
        project,
        symbol,
        ["Array", "ReadonlyArray"],
        "lib.es5.d.ts",
        query,
        { allowMergedDeclarations: true },
      ))
    )
      return false;

    if (!type.isTypeReference()) return false;

    const arguments_ = await query(() => project.checker.getTypeArguments(type));

    return (
      arguments_.length === 1 &&
      routeTransferTypeAdmitted(project, arguments_[0]!, false, aliases, query, active, budget)
    );
  }

  const symbol = await query(() => type.getSymbol());
  const declarations = symbol
    ? await Promise.all(symbol.declarations.map((item) => query(() => item.resolve(project))))
    : [];

  if (
    declarations.some(
      (declaration) =>
        declaration?.kind === SyntaxKind.ClassDeclaration ||
        declaration?.kind === SyntaxKind.ClassExpression,
    )
  )
    return false;

  const calls = await query(() => project.checker.getSignaturesOfType(type, SignatureKind.Call));
  const constructors = await query(() =>
    project.checker.getSignaturesOfType(type, SignatureKind.Construct),
  );

  if (calls.length || constructors.length) return false;

  const properties = await query(() => project.checker.getPropertiesOfType(type));
  const indexes = await query(() => project.checker.getIndexInfosOfType(type));

  if (properties.length === 0 && indexes.length === 0)
    return routeLoadEmptyRecordEvidence(project, type, query);

  for (const property of properties) {
    const name = String(property.name);

    if (name.startsWith("__@") || name.startsWith("__#")) return false;

    const memberDeclarations = await Promise.all(
      property.declarations.map((item) => query(() => item.resolve(project))),
    );

    if (
      memberDeclarations.length !== property.declarations.length ||
      memberDeclarations.some(
        (declaration) =>
          declaration === undefined ||
          declaration.kind === SyntaxKind.GetAccessor ||
          declaration.kind === SyntaxKind.SetAccessor,
      )
    )
      return false;

    const memberType = await query(() => project.checker.getTypeOfSymbol(property));

    if (
      !memberType ||
      !(await routeTransferTypeAdmitted(project, memberType, false, aliases, query, active, budget))
    )
      return false;
  }

  for (const index of indexes) {
    const keyType = index.keyType;
    const keys = keyType.isUnionType() ? await query(() => keyType.getTypes()) : [keyType];

    if (
      keys.length === 0 ||
      keys.some((key) => !(key.flags & (TypeFlags.StringLike | TypeFlags.NumberLike)))
    )
      return false;

    if (
      !(await routeTransferTypeAdmitted(
        project,
        index.valueType,
        false,
        aliases,
        query,
        active,
        budget,
      ))
    )
      return false;
  }

  return true;
}

async function routeLoadEmptyRecordEvidence(
  project: Project,
  type: Type,
  query: NativeQuery,
): Promise<boolean> {
  const symbol = await query(() => type.getSymbol());

  if (!symbol) return false;

  const declarations = await Promise.all(
    symbol.declarations.map((item) => query(() => item.resolve(project))),
  );

  return declarations.some(
    (declaration) =>
      declaration?.kind === SyntaxKind.ObjectLiteralExpression &&
      ((declaration as ObjectLiteralExpressionNode).properties ?? []).length === 0,
  );
}

async function routeDataTypeMatches(
  project: Project,
  type: Type,
  expectedSymbols: ReadonlySet<number>,
  query: NativeQuery,
): Promise<boolean> {
  if (expectedSymbols.size === 0) return false;

  const actual = await routeDataTypeSymbolIds(project, type, query);

  for (const id of actual) if (expectedSymbols.has(id)) return true;

  return false;
}

async function isNativeTypeIdentity(
  project: Project,
  type: Type,
  names: readonly string[],
  libraryFile: string,
  query: NativeQuery,
  options?: { readonly allowMergedDeclarations: true },
): Promise<boolean> {
  const symbols = [await query(() => type.getSymbol()), await query(() => type.getAliasSymbol())];

  for (const symbol of symbols)
    if (await isNativeStandardType(project, symbol, names, libraryFile, query, options))
      return true;

  return false;
}

async function isNativeStandardType(
  project: Project,
  symbol: NativeSymbol | undefined,
  names: readonly string[],
  libraryFile: string,
  query: NativeQuery,
  options?: { readonly allowMergedDeclarations: true },
): Promise<boolean> {
  if (!symbol) return false;

  const target =
    symbol.flags & SymbolFlags.Alias
      ? await query(() => project.checker.getAliasedSymbol(symbol))
      : symbol;

  if (!target || !names.includes(target.name)) return false;

  const declarations = await Promise.all(
    target.declarations.map((item) => query(() => item.resolve(project))),
  );

  if (declarations.length === 0 || declarations.some((declaration) => declaration === undefined))
    return false;

  let hasExpectedLibrary = false;

  for (const declaration of declarations) {
    const source = declaration!.getSourceFile();
    const standardLibrary = await query(() => project.program.isSourceFileDefaultLibrary(source));

    if (!standardLibrary && !options?.allowMergedDeclarations) return false;

    if (standardLibrary && normalized(source.fileName).endsWith("/" + libraryFile))
      hasExpectedLibrary = true;
  }

  return hasExpectedLibrary;
}

async function checkedTypedEntriesImplementation(
  project: Project,
  configuredValue: Node | undefined,
  valueNode: Node,
  valueType: Type,
  signatureDeclaration: Node,
  callbackFunction: Node | undefined,
  nativeSource: SourceFile,
  query: NativeQuery,
): Promise<NativeCallSignatures[number] | undefined> {
  if (
    signatureDeclaration.kind !== SyntaxKind.FunctionType ||
    configuredValue !== valueNode ||
    valueNode.kind !== SyntaxKind.Identifier ||
    !callbackFunction ||
    (callbackFunction.kind !== SyntaxKind.ArrowFunction &&
      callbackFunction.kind !== SyntaxKind.FunctionExpression) ||
    callbackFunction.getSourceFile() !== nativeSource ||
    !(callbackFunction as FunctionBodyNode).body
  )
    return undefined;

  const symbol = await routeLoadIdentifierValueSymbol(project, valueNode, query);

  if (!symbol || symbol.flags & SymbolFlags.Alias || symbol.declarations.length !== 1)
    return undefined;

  const declaration = await query(() => symbol.declarations[0]!.resolve(project));

  if (
    !declaration ||
    declaration.kind !== SyntaxKind.VariableDeclaration ||
    declaration.getSourceFile() !== nativeSource ||
    declaration.parent.kind !== SyntaxKind.VariableDeclarationList ||
    !(declaration.parent.flags & NodeFlags.Const) ||
    (declaration as VariableDeclarationNode).initializer !== callbackFunction
  )
    return undefined;

  const implementationType = await query(() => project.checker.getTypeAtLocation(callbackFunction));
  const implementationSignature = await query(() =>
    project.checker.getSignatureFromDeclaration(callbackFunction),
  );
  const implementationDeclaration = implementationSignature?.declaration
    ? await query(() => implementationSignature.declaration!.resolve(project))
    : undefined;

  if (
    !implementationType ||
    (await unsupportedValueType(implementationType, query)) ||
    implementationDeclaration !== callbackFunction ||
    !(await query(() => project.checker.isTypeAssignableTo(implementationType, valueType)))
  )
    return undefined;

  return implementationSignature;
}

function retainDeclaredEntriesShape(
  declared: StaticRowShapeV1,
  implementation: StaticRowShapeV1,
): StaticRowShapeV1 {
  if (
    implementation.kind === "open" &&
    (implementation.reason === "any" ||
      implementation.reason === "unknown" ||
      implementation.reason === "unresolved")
  )
    return implementation;

  if (declared.kind === "open") return declared;
  if (implementation.kind === "open") return implementation;
  const merged = mergeStaticRowShapes([declared, implementation]);

  if (merged.kind === "open") return merged;
  const declaredNames = new Set(declared.fields.map((field) => field.name));

  return Object.freeze({
    kind: "closed",
    fields: Object.freeze(merged.fields.filter((field) => declaredNames.has(field.name))),
  });
}

type NativeEntriesRows =
  | { readonly kind: "unproved"; readonly reason: string }
  | {
      readonly kind: "resolved";
      readonly returnType: Type;
      readonly rowTypes: readonly Type[];
      readonly emptyRows: boolean;
      readonly noRowsByType: boolean;
      readonly directEmptyRows: boolean;
      readonly dimensions: { readonly search: StaticRowShapeV1; readonly inputs: StaticRowShapeV1 };
    };

async function readNativeEntriesRows(
  project: Project,
  signature: NativeCallSignatures[number],
  callbackBody: Node,
  query: NativeQuery,
  mapSourceSpan: RouteEntriesSourceSpanMapper,
): Promise<NativeEntriesRows> {
  const returnType = await query(() => project.checker.getReturnTypeOfSignature(signature));

  if (
    !returnType ||
    returnType.isErrorType() ||
    (await query(() => unresolvedContractType(returnType, query))) ||
    !(await isNativeTypeIdentity(
      project,
      returnType,
      ["Promise"],
      "lib.es2015.promise.d.ts",
      query,
    )) ||
    !returnType.isTypeReference()
  )
    return {
      kind: "unproved",
      reason: "The native entries callback does not return one authentic standard Promise.",
    };

  const promiseArguments = await query(() => project.checker.getTypeArguments(returnType));
  const returnedCollection = promiseArguments.length === 1 ? promiseArguments[0] : undefined;

  if (
    !returnedCollection ||
    returnedCollection.isErrorType() ||
    returnedCollection.flags & (TypeFlags.Any | TypeFlags.Unknown)
  )
    return {
      kind: "unproved",
      reason: "The native entries Promise does not resolve to a concrete finite array type.",
    };

  const isTuple = await query(() => project.checker.isTupleType(returnedCollection));
  const isArray = isTuple || (await query(() => project.checker.isArrayType(returnedCollection)));
  const arrayArguments = returnedCollection.isTypeReference()
    ? await query(() => project.checker.getTypeArguments(returnedCollection))
    : [];

  if (
    !isArray ||
    !returnedCollection.isTypeReference() ||
    (!isTuple &&
      !(await isNativeTypeIdentity(
        project,
        returnedCollection,
        ["Array", "ReadonlyArray"],
        "lib.es5.d.ts",
        query,
        { allowMergedDeclarations: true },
      ))) ||
    (!isTuple && arrayArguments.length !== 1)
  )
    return {
      kind: "unproved",
      reason: "The native entries Promise does not resolve to a finite standard array or tuple.",
    };

  const rowTypes = isTuple ? arrayArguments : [arrayArguments[0]!];
  const returnExpressions = routeLoadReturnExpressions(callbackBody);
  const directEmptyRows =
    returnExpressions.length > 0 &&
    returnExpressions.every((expression) => {
      const result = unwrapRouteExpression(expression);

      return (
        result.kind === SyntaxKind.ArrayLiteralExpression &&
        ((result as ArrayLiteralExpressionNode).elements ?? []).length === 0
      );
    });
  const noRowsByType =
    (isTuple && rowTypes.length === 0) ||
    (!isTuple && rowTypes.length === 1 && (rowTypes[0]!.flags & TypeFlags.Never) !== 0);
  const emptyRows = directEmptyRows || noRowsByType;
  const unresolvedEmptyRows = (noRows: boolean): NativeEntriesRows => {
    const open = Object.freeze({ kind: "open" as const, reason: "unresolved" as const });

    return {
      kind: "resolved",
      returnType,
      rowTypes: Object.freeze([]),
      emptyRows: true,
      noRowsByType: noRows,
      directEmptyRows,
      dimensions: Object.freeze({ search: open, inputs: open }),
    };
  };

  if (emptyRows && noRowsByType) return unresolvedEmptyRows(true);

  const rowDimensions: { readonly search: StaticRowShapeV1; readonly inputs: StaticRowShapeV1 }[] =
    [];

  for (const rowType of rowTypes) {
    if (
      rowType.isErrorType() ||
      rowType.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Never)
    ) {
      if (emptyRows) return unresolvedEmptyRows(false);
      return {
        kind: "unproved",
        reason: "The native entries array has an any, unknown, erroneous, or empty row type.",
      };
    }

    const searchProperty = await query(() => project.checker.getPropertyOfType(rowType, "search"));
    const inputsProperty = await query(() => project.checker.getPropertyOfType(rowType, "inputs"));

    if (!searchProperty || !inputsProperty) {
      if (emptyRows) return unresolvedEmptyRows(false);
      return {
        kind: "unproved",
        reason:
          "The native entries row does not expose both declared search and inputs dimensions.",
      };
    }

    const searchType = await query(() => project.checker.getTypeOfSymbol(searchProperty));
    const inputsType = await query(() => project.checker.getTypeOfSymbol(inputsProperty));

    if (!searchType || !inputsType) {
      if (emptyRows) return unresolvedEmptyRows(false);
      return {
        kind: "unproved",
        reason: "The native entries row dimensions do not have exact checked types.",
      };
    }

    rowDimensions.push({
      search: await staticRowShape(project, searchType, query, mapSourceSpan),
      inputs: await staticRowShape(project, inputsType, query, mapSourceSpan),
    });
  }

  return {
    kind: "resolved",
    returnType,
    rowTypes,
    emptyRows,
    noRowsByType,
    directEmptyRows,
    dimensions: Object.freeze({
      search: mergeStaticRowShapes(rowDimensions.map((row) => row.search)),
      inputs: mergeStaticRowShapes(rowDimensions.map((row) => row.inputs)),
    }),
  };
}

async function routeLoadFunctionBodies(
  project: Project,
  valueNode: Node,
  query: NativeQuery,
  visited = new Set<number>(),
): Promise<Node[]> {
  const node = unwrapRouteExpression(valueNode);

  if (isRouteLoadFunction(node)) return [node];

  if (
    node.kind !== SyntaxKind.Identifier &&
    node.kind !== SyntaxKind.PropertyAccessExpression &&
    node.kind !== SyntaxKind.ElementAccessExpression
  )
    return [];

  const found = await routeLoadIdentifierValueSymbol(project, node, query);

  if (!found) return [];

  const symbol = await query(() => followAlias(project, found, query));

  if (visited.has(symbol.id)) return [];

  visited.add(symbol.id);

  const bodies: Node[] = [];

  for (const handle of symbol.declarations) {
    const declaration = await query(() => handle.resolve(project));

    if (!declaration) continue;

    if (isRouteLoadFunction(declaration)) {
      if ((declaration as FunctionBodyNode).body) bodies.push(declaration);
      continue;
    }

    if (
      declaration.kind !== SyntaxKind.VariableDeclaration &&
      declaration.kind !== SyntaxKind.PropertyDeclaration
    )
      continue;

    const initializer = (declaration as FunctionBodyNode).initializer;

    if (initializer)
      bodies.push(...(await routeLoadFunctionBodies(project, initializer, query, visited)));
  }

  return bodies;
}

function routeLoadReturnExpressions(body: Node): Node[] {
  if (body.kind !== SyntaxKind.Block) return [body];

  const expressions: Node[] = [];

  const visit = (node: Node): void => {
    if (node !== body && isRouteLoadNestedFunctionBoundary(node)) return;

    if (node.kind === SyntaxKind.ReturnStatement) {
      const expression = (node as ReturnStatementNode).expression;

      if (expression) expressions.push(expression);
      return;
    }

    node.forEachChild(visit);
  };

  visit(body);
  return expressions;
}

function isRouteLoadFunction(node: Node): boolean {
  return (
    node.kind === SyntaxKind.FunctionDeclaration ||
    node.kind === SyntaxKind.FunctionExpression ||
    node.kind === SyntaxKind.ArrowFunction ||
    node.kind === SyntaxKind.MethodDeclaration
  );
}

function isRouteLoadNestedFunctionBoundary(node: Node): boolean {
  return (
    isRouteLoadFunction(node) ||
    node.kind === SyntaxKind.GetAccessor ||
    node.kind === SyntaxKind.SetAccessor ||
    node.kind === SyntaxKind.Constructor
  );
}

function unwrapRouteExpression(node: Node): Node {
  let current = node;

  while (
    current.kind === SyntaxKind.ParenthesizedExpression ||
    current.kind === SyntaxKind.AsExpression ||
    current.kind === SyntaxKind.TypeAssertionExpression ||
    current.kind === SyntaxKind.SatisfiesExpression ||
    current.kind === SyntaxKind.NonNullExpression
  ) {
    const expression = (current as ExpressionWrapperNode).expression;

    if (!expression) return current;
    current = expression;
  }

  return current;
}

async function unsupportedValueType(type: Type, query: NativeQuery): Promise<boolean> {
  const members = type.isUnionType() ? await query(() => type.getTypes()) : [type];

  if (
    members.some(
      (member) => member.isErrorType() || member.flags & (TypeFlags.Any | TypeFlags.Unknown),
    )
  )
    return true;

  return (
    type.isUnionType() &&
    members.some((member) => member.flags & (TypeFlags.Null | TypeFlags.Undefined))
  );
}

async function unresolvedContractType(type: Type, query: NativeQuery): Promise<boolean> {
  const members = type.isUnionType() ? await query(() => type.getTypes()) : [type];

  return members.some(
    (member) => member.isErrorType() || member.flags & (TypeFlags.Any | TypeFlags.Unknown),
  );
}

function nonCallable(
  filename: string,
  value: NativeRouteLoadValue,
  node: Node,
  source: SourceFile,
  mapOffset: (offset: number) => number,
): CheckedRouteLoadResult {
  return Object.freeze({
    kind: "non-callable",
    filename,
    value,
    diagnostics: Object.freeze([
      diagnostic(
        filename,
        "HES-ROUTE-LOAD",
        "The route's default load member is present but has no callable signature.",
        node,
        source,
        mapOffset,
      ),
    ]),
  });
}

function unproved(
  filename: string,
  message: string,
  sourceFile?: SourceFile,
  node?: Node,
  mapOffset?: (offset: number) => number,
  value?: NativeRouteLoadValue,
  routeSource?: NativeRouteLoadSource,
): CheckedRouteLoadResult {
  return Object.freeze({
    kind: "unproved",
    filename,
    ...(sourceFile ? { sourceFile } : {}),
    ...(routeSource ? { source: routeSource } : {}),
    ...(value ? { value } : {}),
    diagnostics: Object.freeze([
      diagnostic(filename, "HES-ROUTE-LOAD-UNPROVED", message, node, sourceFile, mapOffset),
    ]),
  });
}

function diagnostic(
  filename: string,
  code: string,
  message: string,
  node?: Node,
  source?: SourceFile,
  mapOffset?: (offset: number) => number,
): RouteLoadDiagnostic {
  let span: RouteLoadDiagnostic["span"];

  if (node && source && mapOffset) {
    try {
      const start = mapOffset(node.getStart(source));
      const end = mapOffset(node.end);

      if (start <= end) span = { start, end };
    } catch {
      span = undefined;
    }
  }

  return {
    code,
    severity: "error",
    filename,
    message,
    ...(span ? { span } : {}),
  };
}

function normalized(filename: string): string {
  return filename.replaceAll("\\", "/").toLowerCase();
}

async function nativeRouteDefaultImportOrigin(
  project: Project,
  defaultImport: Node,
  moduleSpecifier: Node,
  route: NativeRouteLoadSource,
  query: NativeQuery,
): Promise<
  { readonly kind: "not-alias" } | { readonly kind: "wrong-origin" } | { readonly kind: "bound" }
> {
  const routeDefaultImport = await query(() => project.checker.getSymbolAtLocation(defaultImport));

  if (!routeDefaultImport || !(routeDefaultImport.flags & SymbolFlags.Alias))
    return { kind: "not-alias" };

  const routeDefaultTarget = await followAlias(project, routeDefaultImport, query);
  const routeDefaultDeclarations = await Promise.all(
    routeDefaultTarget.declarations.map((item) => query(() => item.resolve(project))),
  );
  const routeModule = await query(() => project.checker.getSymbolAtLocation(moduleSpecifier));
  const routeModuleDeclarations = routeModule
    ? await Promise.all(routeModule.declarations.map((item) => query(() => item.resolve(project))))
    : [];

  if (
    !routeDefaultDeclarations.includes(route.exportAssignment) ||
    !routeModule ||
    !routeModuleDeclarations.includes(route.sourceFile)
  )
    return { kind: "wrong-origin" };

  return { kind: "bound" };
}

function nativeDispatcherInput(dispatcher: SourceFile) {
  const factories = dispatcher.statements
    .filter(isFunctionDeclaration)
    .filter((node) => node.name?.text === "createEntryInput");
  const returns = factories[0]?.body?.statements.filter(isReturnStatement);
  const input = returns?.[0]?.expression;

  if (
    factories.length !== 1 ||
    returns?.length !== 1 ||
    !input ||
    !isObjectLiteralExpression(input)
  )
    throw new TypeError("The configured dispatcher has no unique checked entry input");

  return input;
}

export function checkedNativeDiscoveryDispatch(dispatcher: SourceFile) {
  const input = nativeDispatcherInput(dispatcher);
  const loaders = input.properties.filter(
    (member) =>
      "name" in member &&
      member.name &&
      isIdentifier(member.name) &&
      member.name.text === "loadComposition",
  );
  const imports = new Map<string, StringLiteral>();

  let first: { view: string; routeId: string } | undefined;

  if (loaders.length === 0) return { pages: imports, first };

  const loader = loaders[0];
  const arrow = loader && isPropertyAssignment(loader) ? loader.initializer : undefined;
  const switches =
    arrow && isArrowFunction(arrow) && isBlock(arrow.body)
      ? arrow.body.statements.filter(isSwitchStatement)
      : undefined;

  if (loaders.length !== 1 || switches?.length !== 1)
    throw new TypeError("The configured dispatcher has no unique checked composition dispatcher");

  for (const clause of switches[0]!.caseBlock.clauses) {
    if (!isCaseClause(clause)) continue;
    const label = clause.expression;
    const key: unknown = isStringLiteral(label) ? JSON.parse(label.text) : undefined;
    const statement = clause.statements[0];
    const call = statement && isReturnStatement(statement) ? statement.expression : undefined;
    const importCall = call && isCallExpression(call) ? call : undefined;
    const target = importCall?.arguments[0];

    if (
      !Array.isArray(key) ||
      key.length !== 2 ||
      (key[0] !== "page" && key[0] !== "not-found") ||
      typeof key[1] !== "string" ||
      clause.statements.length !== 1 ||
      !importCall ||
      importCall.expression.kind !== SyntaxKind.ImportKeyword ||
      importCall.arguments.length !== 1 ||
      !target ||
      !isStringLiteral(target)
    )
      throw new TypeError("The configured dispatcher has an invalid checked composition case");

    first ??= { view: key[0], routeId: key[1] };
    if (key[0] !== "page") continue;

    if (imports.has(key[1]))
      throw new TypeError("The configured dispatcher has a duplicate checked Page case");

    imports.set(key[1], target);
  }

  return { pages: imports, first };
}

export function checkedNativePageDispatchImports(
  dispatcher: SourceFile,
): ReadonlyMap<string, StringLiteral> {
  return checkedNativeDiscoveryDispatch(dispatcher).pages;
}

function generatedFrozenValue(node: Node | undefined): Node | undefined {
  if (!node || !isCallExpression(node) || node.arguments.length !== 1) return undefined;

  const call = node.expression;

  if (
    isPropertyAccessExpression(call) &&
    call.name.text === "freeze" &&
    isIdentifier(call.expression) &&
    call.expression.text === "Object"
  )
    return node.arguments[0];
}

function generatedProgramProperty(node: Node | undefined, key: string): Node | undefined {
  if (!node || !isObjectLiteralExpression(node)) return undefined;

  const matches = node.properties
    .filter(isPropertyAssignment)
    .filter(({ name }) => isIdentifier(name) && name.text === key);

  return matches.length === 1 ? matches[0]?.initializer : undefined;
}

interface NativePageLoadAction {
  readonly routeId: string;
  readonly load: Identifier;
}

export async function checkedNativePageLoadActionRows(
  project: Project,
  dispatcher: SourceFile,
  isActive: () => boolean,
): Promise<ReadonlyMap<string, readonly NativePageLoadAction[]>> {
  const query = createNativeQuery(isActive);
  const input = nativeDispatcherInput(dispatcher);
  const properties = input.properties
    .filter(isShorthandPropertyAssignment)
    .filter(({ name }) => isIdentifier(name) && name.text === "routeLoadPrograms");
  const property = properties[0];

  if (properties.length !== 1 || !property)
    throw new TypeError("The configured dispatcher lost its checked loader programs");

  const symbol = await query(() => project.checker.getShorthandAssignmentValueSymbol(property));
  const declarations = symbol
    ? await Promise.all(symbol.declarations.map((handle) => query(() => handle.resolve(project))))
    : [];
  const declaration = declarations[0];

  if (
    declarations.length !== 1 ||
    !declaration ||
    !isVariableDeclaration(declaration) ||
    declaration.getSourceFile() !== dispatcher
  )
    throw new TypeError("The configured loader programs have no checked dispatcher declaration");

  const programRows = generatedFrozenValue(declaration.initializer);

  if (!programRows || !isArrayLiteralExpression(programRows))
    throw new TypeError("The configured dispatcher has no checked loader program array");

  const rows = new Map<string, NativePageLoadAction[]>();

  for (const expression of programRows.elements) {
    const row = generatedFrozenValue(expression);
    const view = generatedProgramProperty(row, "view");
    const routeId = generatedProgramProperty(row, "routeId");

    if (!view || !isStringLiteral(view) || !routeId || !isStringLiteral(routeId))
      throw new TypeError("The configured dispatcher has an invalid checked loader row");

    if (view.text !== "page") continue;

    if (rows.has(routeId.text))
      throw new TypeError("The configured dispatcher has duplicate checked Page loader rows");

    const program = generatedFrozenValue(generatedProgramProperty(row, "program"));
    const actions = generatedFrozenValue(generatedProgramProperty(program, "actions"));

    if (!actions || !isArrayLiteralExpression(actions))
      throw new TypeError("The configured Page has no checked loader action array");

    rows.set(
      routeId.text,
      actions.elements.map((expression) => {
        const action = generatedFrozenValue(expression);
        const producingRouteId = generatedProgramProperty(action, "producingRouteId");
        const load = generatedProgramProperty(action, "load");

        if (!producingRouteId || !isStringLiteral(producingRouteId) || !load || !isIdentifier(load))
          throw new TypeError("The configured Page has an invalid checked loader action");

        return { routeId: producingRouteId.text, load };
      }),
    );
  }

  return rows;
}

async function checkedNativeModuleImport(
  project: Project,
  importedSpecifier: StringLiteral,
  selected: SourceFile,
  query: NativeQuery,
): Promise<NativeSymbol> {
  const imported = await query(() => project.checker.getSymbolAtLocation(importedSpecifier));
  const expected = await query(() => project.checker.getSymbolAtLocation(selected));

  if (!imported || !expected || imported.id !== expected.id)
    throw new TypeError("The configured native import selected a different native module");

  const sources = await Promise.all(
    imported.declarations.map((handle) => query(() => handle.resolve(project))),
  );

  if (!sources.includes(selected))
    throw new TypeError("The configured native import lost its selected source declaration");

  return expected;
}

/** Check the composition's actual value import against the selected default in one live Program. */
export async function assertNativePageDefaultImport(
  project: Project,
  composition: SourceFile,
  compositionImport: StringLiteral,
  page: SourceFile,
  specifier: string,
  isActive: () => boolean,
): Promise<void> {
  const query = createNativeQuery(isActive);
  const imports = composition.statements
    .filter(isImportDeclaration)
    .filter((item) => item.importClause?.name?.text === "Page");
  const declaration = imports[0];
  const clause = declaration?.importClause;
  const defaultName = clause?.name;

  if (
    imports.length !== 1 ||
    !declaration ||
    !defaultName ||
    !clause ||
    clause.phaseModifier === SyntaxKind.TypeKeyword ||
    clause.namedBindings ||
    !isStringLiteral(declaration.moduleSpecifier) ||
    declaration.moduleSpecifier.text !== specifier
  )
    throw new TypeError("The checked composition lost its selected Page value import");

  await checkedNativeModuleImport(project, compositionImport, composition, query);

  const pageModule = await checkedNativeModuleImport(
    project,
    declaration.moduleSpecifier,
    page,
    query,
  );
  const defaultExport = await query(() =>
    project.checker.getMemberInModuleExports(pageModule, "default"),
  );
  const importedPage = await query(() => project.checker.getSymbolAtLocation(defaultName));

  if (!defaultExport || !importedPage || !(importedPage.flags & SymbolFlags.Alias))
    throw new TypeError("The checked composition has no original native Page default to bind");

  const expected = await followAlias(project, defaultExport, query);
  const selected = await followAlias(project, importedPage, query);
  const expectedDeclarations = await Promise.all(
    expected.declarations.map((handle) => query(() => handle.resolve(project))),
  );
  const selectedDeclarations = await Promise.all(
    selected.declarations.map((handle) => query(() => handle.resolve(project))),
  );

  if (
    expected.id !== selected.id ||
    expected.flags & SymbolFlags.Alias ||
    expectedDeclarations.length === 0 ||
    expectedDeclarations.length !== selectedDeclarations.length ||
    expectedDeclarations.some(
      (node) => !node || node.getSourceFile() !== page || !selectedDeclarations.includes(node),
    )
  )
    throw new TypeError(
      "The checked composition Page import did not bind the selected native default",
    );
}

export async function assertNativePageLoadAction(
  project: Project,
  load: Identifier,
  specifier: string,
  sourceFile: SourceFile,
  exportSymbol: NativeSymbol,
  isActive: () => boolean,
): Promise<void> {
  const query = createNativeQuery(isActive);
  const alias = await query(() => project.checker.getSymbolAtLocation(load));

  if (!alias || !(alias.flags & SymbolFlags.Alias) || alias.declarations.length !== 1)
    throw new TypeError("The configured Page action has no original value import alias");

  const declaration = await query(() => alias.declarations[0]!.resolve(project));
  const imports = load
    .getSourceFile()
    .statements.filter(isImportDeclaration)
    .filter((statement) => {
      const clause = statement.importClause;
      const bindings = clause?.namedBindings;

      return (
        clause?.phaseModifier !== SyntaxKind.TypeKeyword &&
        bindings &&
        isNamedImports(bindings) &&
        declaration &&
        isImportSpecifier(declaration) &&
        !declaration.isTypeOnly &&
        (declaration.propertyName ?? declaration.name).text === "routeLoad" &&
        bindings.elements.includes(declaration)
      );
    });
  const imported = imports[0]?.moduleSpecifier;

  if (
    imports.length !== 1 ||
    !imported ||
    !isStringLiteral(imported) ||
    imported.text !== specifier
  )
    throw new TypeError("The configured Page action lost its selected native loader import");

  await checkedNativeModuleImport(project, imported, sourceFile, query);

  if ((await followAlias(project, alias, query)).id !== exportSymbol.id)
    throw new TypeError("The configured Page action did not bind the selected routeLoad export");
}

export async function bindNativeRouteLoadArtifactInProject(
  project: Project,
  artifactFilename: string,
  expectedSource: string,
  route: NativeRouteLoadValue,
  isActive: () => boolean,
): Promise<
  | {
      readonly kind: "bound";
      readonly routeSpecifier: string;
      readonly sourceFile: SourceFile;
      readonly exportSymbol: NativeSymbol;
    }
  | { readonly kind: "unproved"; readonly reason: string }
> {
  const query = createNativeQuery(isActive);
  const unproved = (reason: string) => ({ kind: "unproved" as const, reason });

  try {
    const artifactSource = await query(() => project.program.getSourceFile(artifactFilename));

    if (
      !artifactSource ||
      normalizeFilename(artifactSource.fileName) !== normalizeFilename(artifactFilename) ||
      artifactSource === route.sourceFile ||
      artifactSource.text !== expectedSource
    )
      return unproved("The route-load importer is not one exact source in this native project.");

    const imports = artifactSource.statements.filter(
      (item) => item.kind === SyntaxKind.ImportDeclaration,
    );
    const variables = artifactSource.statements.filter(
      (item) => item.kind === SyntaxKind.VariableStatement,
    );
    const importStatement = imports[0] as ImportDeclarationNode | undefined;
    const variableStatement = variables[0] as VariableStatementNode | undefined;
    const declarationList = variableStatement?.declarationList as
      | VariableDeclarationListNode
      | undefined;
    const declaration = declarationList?.declarations?.[0] as VariableDeclarationNode | undefined;

    if (
      artifactSource.statements.length !== 2 ||
      imports.length !== 1 ||
      variables.length !== 1 ||
      !importStatement ||
      !variableStatement ||
      !(variableStatement.modifiers ?? []).some(
        (modifier) => modifier.kind === SyntaxKind.ExportKeyword,
      ) ||
      (variableStatement.modifiers ?? []).some(
        (modifier) => modifier.kind === SyntaxKind.DefaultKeyword,
      ) ||
      !declarationList ||
      declarationList.kind !== SyntaxKind.VariableDeclarationList ||
      !(declarationList.flags & NodeFlags.Const) ||
      declarationList.declarations?.length !== 1 ||
      !declaration?.name ||
      declaration.name.kind !== SyntaxKind.Identifier ||
      (declaration.name as StringLikeNode).text !== "routeLoad" ||
      declaration.initializer?.kind !== SyntaxKind.NonNullExpression
    )
      return unproved(
        "The route-load importer does not contain one exact generated exported const value.",
      );

    const initializer = declaration.initializer;
    const access = (initializer as ExpressionWrapperNode).expression;
    const importClause = importStatement.importClause as ImportClauseNode | undefined;
    const defaultImport = importClause?.name;
    const memberAccess = access as PropertyAccessExpressionNode | undefined;
    const memberName = memberAccess?.name;

    if (
      !access ||
      access.kind !== SyntaxKind.PropertyAccessExpression ||
      !importClause ||
      importClause.phaseModifier === SyntaxKind.TypeKeyword ||
      importClause.namedBindings ||
      !defaultImport ||
      defaultImport.kind !== SyntaxKind.Identifier ||
      !memberAccess?.expression ||
      memberAccess.expression.kind !== SyntaxKind.Identifier ||
      (memberAccess.expression as StringLikeNode).text !== (defaultImport as StringLikeNode).text ||
      !memberName ||
      memberName.kind !== SyntaxKind.Identifier ||
      (memberName as StringLikeNode).text !== "load"
    )
      return unproved(
        "The routeLoad export does not directly read `.load` from one value default import.",
      );

    const moduleSpecifier = importStatement.moduleSpecifier;

    if (!moduleSpecifier || moduleSpecifier.kind !== SyntaxKind.StringLiteral)
      return unproved("The route-load importer has no literal route module specifier.");

    const origin = await nativeRouteDefaultImportOrigin(
      project,
      defaultImport,
      moduleSpecifier,
      route,
      query,
    );

    if (origin.kind === "not-alias")
      return unproved("The route-load default reference is not a native import alias.");

    if (origin.kind === "wrong-origin")
      return unproved(
        "The route-load default import does not resolve to this exact authored route.",
      );

    const returnedExpression = (route.exportAssignment as ExportAssignmentNode).expression;
    const returnedType = returnedExpression
      ? await query(() => project.checker.getTypeAtLocation(returnedExpression))
      : undefined;
    const returnedLoadMember = returnedType
      ? await query(() => project.checker.getPropertyOfType(returnedType, "load"))
      : undefined;

    if (!returnedLoadMember)
      return unproved("The exact checked route default does not retain its load member.");

    const ownMembers = (
      (route.configuration as ObjectLiteralExpressionNode).properties ?? []
    ).filter((property) => {
      const name = (property as NamedMemberNode).name;

      return name !== undefined && staticMemberName(name, route.sourceFile) === "load";
    });
    const routeLoadMember = await query(() => project.checker.getSymbolAtLocation(memberName));
    const originalDeclarations = await Promise.all(
      route.loadMember.declarations.map((item) => query(() => item.resolve(project))),
    );
    const returnedDeclarations = await Promise.all(
      returnedLoadMember.declarations.map((item) => query(() => item.resolve(project))),
    );
    const importedDeclarations = routeLoadMember
      ? await Promise.all(
          routeLoadMember.declarations.map((item) => query(() => item.resolve(project))),
        )
      : [];

    if (
      ownMembers.length !== 1 ||
      !routeLoadMember ||
      originalDeclarations.length === 0 ||
      originalDeclarations.length !== route.loadMember.declarations.length ||
      originalDeclarations.some((item) => !item || item.getSourceFile() !== route.sourceFile) ||
      !originalDeclarations.includes(ownMembers[0]) ||
      returnedDeclarations.length === 0 ||
      returnedDeclarations.some((item) => !item) ||
      importedDeclarations.length !== returnedDeclarations.length ||
      importedDeclarations.some((item) => !item || !returnedDeclarations.includes(item))
    )
      return unproved(
        "The generated `.load` read does not resolve to the checked route return member.",
      );

    const moduleSymbol = await query(() => project.checker.getSymbolAtLocation(artifactSource));
    const routeLoadExport = moduleSymbol
      ? await query(() => project.checker.getMemberInModuleExports(moduleSymbol, "routeLoad"))
      : undefined;
    const exportedDeclarations = routeLoadExport
      ? await Promise.all(
          routeLoadExport.declarations.map((item) => query(() => item.resolve(project))),
        )
      : [];
    const routeLoadType = await query(() => project.checker.getTypeAtLocation(initializer));
    const signatures = routeLoadType
      ? await query(() => project.checker.getSignaturesOfType(routeLoadType, SignatureKind.Call))
      : [];

    if (
      !routeLoadExport ||
      !exportedDeclarations.includes(declaration) ||
      !routeLoadType ||
      (await unsupportedValueType(routeLoadType, query)) ||
      signatures.length === 0 ||
      !(await query(() => project.checker.isTypeAssignableTo(routeLoadType, route.valueType))) ||
      !(await query(() => project.checker.isTypeAssignableTo(route.valueType, routeLoadType)))
    )
      return unproved("The generated routeLoad export has no compatible checked callable member.");

    return {
      kind: "bound",
      routeSpecifier: (moduleSpecifier as StringLikeNode).text!,
      sourceFile: artifactSource,
      exportSymbol: routeLoadExport,
    };
  } catch (error) {
    if (error === inactiveCheckingSession)
      return unproved("The route-load binding owner changed during native analysis.");

    throw error;
  }
}
