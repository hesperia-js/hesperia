import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { version as typeScriptVersion } from "typescript";
import {
  SignatureKind,
  SymbolFlags,
  TypeFlags,
  type Project,
  type Signature,
  type Symbol,
  type TemplateLiteralType,
  type Type,
  type TypeParameter,
  type TypeReference,
  type TupleType,
  type UnionOrIntersectionType,
} from "typescript/unstable/async";
import type {
  BrowserModuleBindingsCapture,
  BrowserModuleBindingsEvidence,
  CheckedNativeMarkupContext,
  CapturedCheckingInput,
  CheckingSession,
  ProjectCheckingOptions,
  ProjectCheckingResult,
  VirtualModule,
} from "./checking.ts";
import {
  checkedSessionModuleResolver,
  checkedNativeMarkupContextForEmission,
  isCheckingSessionActive,
  isCurrentCheckedNativeMarkupContext,
  isRetainedCheckedNativeMarkupContext,
  readIssuedBrowserModuleBindings,
  browserExecutableModulesIntact,
} from "./checking.ts";
import type { CompileOptions, CompileResult, ModuleAnalysis } from "./compilation.ts";
import type { ProjectCompilation } from "./project-compilation.ts";
import { isRenderPlanComponent } from "./render-plan.ts";
import {
  checkedNativeMarkupJoinForEmission,
  retainedNativeMarkupJoinForSealedEmission,
  type NativeMarkupCompatibleAnalysisCapture,
} from "./compatible-plan.ts";
import {
  compareNativeMarkupEvidence,
  compareTypeEvidence,
  snapshotChannelProjectDefaults,
  type ChannelProjectDefaults,
  type CompiledProjectPolicy,
} from "hesperia/runtime";
import { encodeCanonicalCheckingInput, type CanonicalModule } from "./ir.ts";
import { checkingViewNativeMarkupCapture } from "./checking-view.ts";
import { normalizeFilename as normalizePath } from "./utils.ts";
import { compatibleStateSiteCapture } from "./compatible-state-sites.ts";
import {
  analysisFingerprint,
  checkedSourceOrigin,
  isCurrentCheckingFailure,
  type CheckedSourceOrigin,
} from "./checking-origin.ts";
import type { CheckingInputSnapshot } from "./checking-inputs.ts";
import {
  copyModuleResolutionEdgeV2,
  sameModuleResolutionEdgeV2,
  type BrowserBuildMode,
  type CapturedGeneratedAliasOrigin,
  type CapturedModuleSource,
  type CapturedPackageManifest,
  type ModuleResolutionEdge,
  ModuleResolver,
} from "./module-resolution.ts";
import {
  isIdentifier,
  isInterfaceDeclaration,
  isPropertySignatureDeclaration,
  isSourceFile,
  isTypeOperatorNode,
  isTypeParameterDeclaration,
  SyntaxKind,
  type InterfaceDeclaration,
  type Node,
  type PropertySignatureDeclaration,
} from "typescript/unstable/ast";
export type CheckerTypeAbi =
  | { readonly kind: "resolved"; readonly shape: CheckerTypeShape }
  | {
      readonly kind: "unresolved";
      readonly reason:
        | "checker-error"
        | "recursive-depth"
        | "type-parameter"
        | "index-signature"
        | "nominal-member"
        | "symbol-member"
        | "unsupported-type";
    };

/** Structural type facts emitted by the native checker without retaining checker objects. */
export type CheckerTypeShape =
  | {
      readonly kind: "primitive";
      readonly name:
        | "any"
        | "unknown"
        | "never"
        | "void"
        | "undefined"
        | "null"
        | "string"
        | "number"
        | "boolean";
    }
  | {
      readonly kind: "literal";
      readonly base: "string" | "number" | "boolean";
      readonly value: string | number | boolean;
    }
  | { readonly kind: "union" | "intersection"; readonly types: readonly CheckerTypeShape[] }
  | {
      readonly kind: "keyof";
      /** Type whose keys form this type. */ readonly target: CheckerTypeShape;
    }
  | {
      readonly kind: "indexed-access";
      /** Object side of the native `T[K]` access. */
      readonly object: CheckerTypeShape;
      /** Index side of the native `T[K]` access. */
      readonly index: CheckerTypeShape;
    }
  | {
      readonly kind: "conditional";
      /** Type tested by the conditional. */
      readonly check: CheckerTypeShape;
      /** Type required by the conditional constraint. */
      readonly extends: CheckerTypeShape;
      /** Resolved true branch. */
      readonly whenTrue: CheckerTypeShape;
      /** Resolved false branch. */
      readonly whenFalse: CheckerTypeShape;
    }
  | {
      readonly kind: "substitution";
      /** Original checker type before substitution. */
      readonly base: CheckerTypeShape;
      /** Constraint applied by the checker. */
      readonly constraint: CheckerTypeShape;
    }
  | {
      readonly kind: "template-literal";
      /** Literal text segments between the type spans. */
      readonly texts: readonly string[];
      /** Resolved type spans interspersed between text segments. */
      readonly types: readonly CheckerTypeShape[];
    }
  | {
      readonly kind: "string-mapping";
      /** Exact built-in string transformation represented by the checker type. */
      readonly operation: "Uppercase" | "Lowercase" | "Capitalize" | "Uncapitalize";
      /** Mapped string type's checker target. */
      readonly target: CheckerTypeShape;
    }
  | {
      readonly kind: "array";
      /** Whether the checker type is a readonly array. */
      readonly readonly: boolean;
      /** Resolved array element type. */
      readonly element: CheckerTypeShape;
      /** Exact declarations for the native Array or ReadonlyArray type. */
      readonly declarations: readonly CheckerTypeDeclarationShape[];
      /** Complete checker-visible array surface, including inherited and iterator members. */
      readonly surface: CheckerObjectShape;
    }
  | {
      readonly kind: "tuple";
      /** Whether the checker tuple rejects writes. */
      readonly readonly: boolean;
      /** Number of initial required tuple elements. */
      readonly fixedLength: number;
      /** Checker flags for required, optional, rest, and variadic tuple elements. */
      readonly elementFlags: readonly number[];
      /** Resolved tuple elements in source order. */
      readonly elements: readonly CheckerTypeShape[];
      /** Exact declarations for the tuple type and target. */
      readonly declarations: readonly CheckerTypeDeclarationShape[];
      /** Complete checker-visible tuple surface, including inherited and iterator members. */
      readonly surface: CheckerObjectShape;
    }
  | {
      readonly kind: "recursive";
      /** Structural path of the generic surface or recursive type definition. */
      readonly path: string;
      /** Actual checker type arguments at a recursive generic reference, when present. */
      readonly arguments?: readonly CheckerTypeShape[];
    }
  | {
      readonly kind: "reference";
      /** Exact type or alias declarations selected by the checker. */
      readonly declarations: readonly CheckerTypeDeclarationShape[];
      /** Resolved generic arguments or type-alias arguments. */
      readonly arguments: readonly CheckerTypeShape[];
      /** Resolved class/interface bases, when present. */
      readonly bases: readonly CheckerTypeShape[];
      /** Fully resolved public surface, including inherited and symbol-keyed members. */
      readonly surface: CheckerObjectShape;
    }
  | {
      readonly kind: "type-parameter";
      /** Stable structural identity shared by the parameter declaration and each use in its signature. */
      readonly identity: string;
      /** Exact type-parameter declarations and scope identity. */
      readonly declarations: readonly CheckerTypeDeclarationShape[];
      /** Resolved declared constraint, when present. */
      readonly constraint?: CheckerTypeShape;
      /** Resolved declared default, when present. */
      readonly default?: CheckerTypeShape;
    }
  | {
      readonly kind: "this";
      /** Checker-proven constraint of a synthetic polymorphic this type. */
      readonly constraint: CheckerTypeShape;
    }
  | CheckerObjectShape;

/** Complete resolved properties, signatures, and indexes of a checker object type. */
export interface CheckerObjectShape {
  /** Property members, including inherited, nominal, and computed-symbol declarations. */
  readonly kind: "object";
  readonly properties: readonly CheckerPropertyShape[];
  /** Callable surface of the object type. */
  readonly calls: readonly CheckerSignatureShape[];
  /** Constructable surface of the object type. */
  readonly constructs: readonly CheckerSignatureShape[];
  /** String or numeric index signatures, with their recursively resolved value types. */
  readonly indexes: readonly {
    /** Resolved key type of the index signature. */
    readonly key: CheckerTypeShape;
    /** Whether callers can write through this index. */
    readonly readonly: boolean;
    /** Resolved value type of the index signature. */
    readonly type: CheckerTypeShape;
    /** Exact syntax declaration for the index signature. */
    readonly declaration?: CheckerTypeDeclarationShape;
  }[];
}

/** Exact resolved declaration source that owns a referenced checker type. */
export interface CheckerTypeDeclarationShape {
  /** Source identity from the native checker project. */
  readonly filename: string;
  /** Declaration syntax kind from the native checker AST. */
  readonly kind: number;
  /** Exact start and end offsets within the owning source file. */
  readonly start: number;
  /** Exclusive end offset within the owning source file. */
  readonly end: number;
  /** Exact declaration text returned by the owning source node. */
  readonly source: string;
}

/** One named member of a resolved object type. */
export interface CheckerPropertyShape {
  /** Stable source spelling for string keys or computed member syntax for symbol keys. */
  readonly name: string;
  /** Exact checker declarations that establish this member's identity. */
  readonly declarations: readonly CheckerTypeDeclarationShape[];
  /** Whether the property can be omitted. */
  readonly optional: boolean;
  /** Whether the property declaration prevents writes. */
  readonly readonly: boolean;
  /** Resolved type of the property value. */
  readonly type: CheckerTypeShape;
}

/** One resolved call or construct signature. */
export interface CheckerSignatureShape {
  /** Signature declaration identity from the native checker program. */
  readonly declarations: readonly CheckerTypeDeclarationShape[];
  /** Fully resolved generic parameters declared by this signature. */
  readonly typeParameters: readonly CheckerTypeShape[];
  /** Explicit `this` parameter contract, when the signature declares one. */
  readonly thisType?: CheckerTypeShape;
  readonly parameters: readonly {
    /** Whether callers may omit this parameter. */
    readonly optional: boolean;
    /** Whether this parameter receives a rest argument list. */
    readonly rest: boolean;
    /** Resolved parameter type. */
    readonly type: CheckerTypeShape;
  }[];
  /** Type-predicate or assertion return semantics, when present. */
  readonly predicate?: {
    /** Native checker predicate or assertion kind. */
    readonly kind: number;
    /** Named parameter guarded by a predicate. */
    readonly parameterName?: string;
    /** Parameter position guarded by a predicate. */
    readonly parameterIndex?: number;
    /** Resolved predicate type, when declared. */
    readonly type?: CheckerTypeShape;
  };
  /** Resolved return type. */
  readonly returns: CheckerTypeShape;
}

type CheckerObjectAbiResult =
  | Extract<CheckerTypeAbi, { readonly kind: "unresolved" }>
  | { readonly kind: "resolved"; readonly shape: CheckerObjectShape };

/** Native-checker results keyed by the authored first-parameter start offset. */

interface FunctionLikeNode extends Node {
  readonly parameters?: readonly Node[];
}

interface TypeMemberNode extends Node {
  readonly name?: Node;
  readonly modifiers?: readonly Node[];
  readonly questionToken?: Node;
  readonly dotDotDotToken?: Node;
  readonly initializer?: Node;
}

interface ComputedNameNode extends Node {
  readonly expression?: Node;
}

interface PropertyAccessNode extends Node {
  readonly expression?: Node;
  readonly name?: Node;
}

interface ClassLikeNode extends Node {
  readonly members?: readonly Node[];
}

interface NamedTypeDeclarationNode extends Node {
  readonly name?: Node;
}

function semanticStructuralShape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(semanticStructuralShape);

  if (typeof value !== "object" || value === null) return value;

  const record = value as Record<string, unknown>;
  const normalized = Object.fromEntries(
    Object.keys(record)
      .filter((key) => key !== "declaration" && key !== "declarations")
      .sort()
      .map((key) => [key, semanticStructuralShape(record[key])]),
  );

  if (record.kind === "union" || record.kind === "intersection") {
    const types = (normalized as { types?: unknown }).types;

    if (Array.isArray(types))
      (normalized as { types: unknown[] }).types = [...types].sort((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right)),
      );
  } else if (record.kind === "object") {
    const shape = normalized as { indexes?: unknown[]; properties?: { name?: string }[] };

    if (Array.isArray(shape.properties))
      shape.properties = [...shape.properties].sort((left, right) =>
        String(left.name).localeCompare(String(right.name)),
      );

    if (Array.isArray(shape.indexes))
      shape.indexes = [...shape.indexes].sort((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right)),
      );
  }

  return normalized;
}

type StructuralBudget = {
  remaining: number;
  readonly reads?: ReturnType<typeof structuralCheckerReads>;
};

// Only retain successful checker answers during one live checking session.
// Recursive types still depend on the current path, bindings and remaining budget.
function structuralCheckerReads(project: Project, active: () => boolean) {
  const checker = project.checker;
  const assertCurrent = () => {
    if (!active()) throw new Error("The checking session changed during type capture");
  };

  function read<Input extends object, Answer>(
    lookup: (input: Input) => Promise<Answer>,
    retain: (answer: Answer) => boolean = (answer) => answer !== undefined,
  ) {
    // An unconstrained parameter or a signature without a predicate has a valid absent answer.
    const values = new WeakMap<Input, { readonly answer: Answer }>();

    return async (input: Input): Promise<Answer> => {
      assertCurrent();

      const saved = values.get(input);

      if (saved !== undefined) return saved.answer;

      const answer = await lookup(input);

      assertCurrent();
      if (retain(answer)) values.set(input, { answer });

      return answer;
    };
  }

  const signatures = (kind: SignatureKind) =>
    read(async (type: Type) => Object.freeze([...(await checker.getSignaturesOfType(type, kind))]));
  const calls = signatures(SignatureKind.Call);
  const constructs = signatures(SignatureKind.Construct);
  const validType = (type: Type | undefined) => type !== undefined && !type.isErrorType();
  const parameters = new Map<number, (signature: Signature) => Promise<Type | undefined>>();

  return {
    assertCurrent,
    getTypes: read(
      async (type: TemplateLiteralType | UnionOrIntersectionType) =>
        Object.freeze([...(await type.getTypes())]),
      (types) => types.every(validType),
    ),
    getConstraintOfTypeParameter: read(
      (parameter: TypeParameter) => checker.getConstraintOfTypeParameter(parameter),
      (constraint) => constraint === undefined || validType(constraint),
    ),
    getParameterType(signature: Signature, index: number) {
      let lookup = parameters.get(index);

      if (!lookup) {
        lookup = read((item: Signature) => checker.getParameterType(item, index), validType);
        parameters.set(index, lookup);
      }

      return lookup(signature);
    },
    getIndexInfosOfType: read(
      async (type: Type) => Object.freeze([...(await checker.getIndexInfosOfType(type))]),
      (items) => items.every((item) => validType(item.keyType) && validType(item.valueType)),
    ),
    getTypePredicateOfSignature: read(
      (signature: Signature) => checker.getTypePredicateOfSignature(signature),
      (predicate) => predicate?.type === undefined || validType(predicate.type),
    ),
    isArrayType: read((type: Type) => checker.isArrayType(type)),
    getTypeArguments: read(
      async (type: TypeReference) => Object.freeze([...(await checker.getTypeArguments(type))]),
      (args) => args.every(validType),
    ),
    getPropertiesOfType: read(async (type: Type) =>
      Object.freeze([...(await checker.getPropertiesOfType(type))]),
    ),
    getSignaturesOfType: (type: Type, kind: SignatureKind) =>
      kind === SignatureKind.Call ? calls(type) : constructs(type),
    getTypeOfSymbol: read((symbol: Symbol) => checker.getTypeOfSymbol(symbol), validType),
    getReturnTypeOfSignature: read(
      (signature: Signature) => checker.getReturnTypeOfSignature(signature),
      validType,
    ),
  };
}

async function checkerTypeAbi(
  project: Project,
  type: Type,
  path: string,
  active: ReadonlyMap<number, string>,
  depth: number,
  boundTypeParameters: ReadonlyMap<number, string>,
  budget: StructuralBudget,
): Promise<CheckerTypeAbi> {
  budget.remaining--;

  if (budget.remaining < 0) return { kind: "unresolved", reason: "recursive-depth" };
  if (type.isErrorType()) return { kind: "unresolved", reason: "checker-error" };
  if (depth > 64) return { kind: "unresolved", reason: "recursive-depth" };

  const prior = active.get(type.id);

  if (prior !== undefined) {
    if (type.isTypeReference())
      return checkerRecursiveReferenceAbi(
        project,
        type,
        path,
        prior,
        active,
        depth,
        boundTypeParameters,
        budget,
      );

    return { kind: "resolved", shape: { kind: "recursive", path: prior } };
  }

  if (type.isTypeReference()) {
    const target = await type.getTarget();
    const targetPath = active.get(target.id);

    if (targetPath !== undefined)
      return checkerRecursiveReferenceAbi(
        project,
        type,
        path,
        targetPath,
        active,
        depth,
        boundTypeParameters,
        budget,
      );
  }

  const flags = type.flags;
  const primitive: ReadonlyArray<
    readonly [
      number,
      "any" | "unknown" | "never" | "void" | "undefined" | "null" | "string" | "number" | "boolean",
    ]
  > = [
    [TypeFlags.Any, "any"],
    [TypeFlags.Unknown, "unknown"],
    [TypeFlags.Never, "never"],
    [TypeFlags.Void, "void"],
    [TypeFlags.Undefined, "undefined"],
    [TypeFlags.Null, "null"],
    [TypeFlags.String, "string"],
    [TypeFlags.Number, "number"],
    [TypeFlags.Boolean, "boolean"],
  ];

  for (const [flag, name] of primitive)
    if (flags & flag) return { kind: "resolved", shape: { kind: "primitive", name } };

  if (type.isStringLiteralType())
    return { kind: "resolved", shape: { kind: "literal", base: "string", value: type.value } };

  if (type.isNumberLiteralType())
    return { kind: "resolved", shape: { kind: "literal", base: "number", value: type.value } };

  if (type.isBooleanLiteralType())
    return { kind: "resolved", shape: { kind: "literal", base: "boolean", value: type.value } };

  if (type.isIndexType()) {
    const target = await checkerTypeAbi(
      project,
      await type.getTarget(),
      `${path}/target`,
      active,
      depth + 1,
      boundTypeParameters,
      budget,
    );

    return target.kind === "resolved"
      ? { kind: "resolved", shape: { kind: "keyof", target: target.shape } }
      : target;
  }

  if (type.isIndexedAccessType()) {
    const object = await checkerTypeAbi(
      project,
      await type.getObjectType(),
      `${path}/object`,
      active,
      depth + 1,
      boundTypeParameters,
      budget,
    );
    const index = await checkerTypeAbi(
      project,
      await type.getIndexType(),
      `${path}/index`,
      active,
      depth + 1,
      boundTypeParameters,
      budget,
    );

    if (object.kind === "unresolved" || index.kind === "unresolved")
      return object.kind === "unresolved" ? object : index;

    return {
      kind: "resolved",
      shape: { kind: "indexed-access", object: object.shape, index: index.shape },
    };
  }

  if (type.isConditionalType()) {
    const check = await checkerTypeAbi(
      project,
      await type.getCheckType(),
      `${path}/check`,
      active,
      depth + 1,
      boundTypeParameters,
      budget,
    );
    const extendsType = await checkerTypeAbi(
      project,
      await type.getExtendsType(),
      `${path}/extends`,
      active,
      depth + 1,
      boundTypeParameters,
      budget,
    );
    const whenTrue = await checkerTypeAbi(
      project,
      await type.getTrueType(),
      `${path}/true`,
      active,
      depth + 1,
      boundTypeParameters,
      budget,
    );
    const whenFalse = await checkerTypeAbi(
      project,
      await type.getFalseType(),
      `${path}/false`,
      active,
      depth + 1,
      boundTypeParameters,
      budget,
    );

    if (check.kind === "unresolved") return check;
    if (extendsType.kind === "unresolved") return extendsType;
    if (whenTrue.kind === "unresolved") return whenTrue;
    if (whenFalse.kind === "unresolved") return whenFalse;

    return {
      kind: "resolved",
      shape: {
        kind: "conditional",
        check: check.shape,
        extends: extendsType.shape,
        whenTrue: whenTrue.shape,
        whenFalse: whenFalse.shape,
      },
    };
  }

  if (type.isSubstitutionType()) {
    const base = await checkerTypeAbi(
      project,
      await type.getBaseType(),
      `${path}/base`,
      active,
      depth + 1,
      boundTypeParameters,
      budget,
    );
    const constraint = await checkerTypeAbi(
      project,
      await type.getConstraint(),
      `${path}/constraint`,
      active,
      depth + 1,
      boundTypeParameters,
      budget,
    );

    if (base.kind === "unresolved" || constraint.kind === "unresolved")
      return base.kind === "unresolved" ? base : constraint;

    return {
      kind: "resolved",
      shape: { kind: "substitution", base: base.shape, constraint: constraint.shape },
    };
  }

  if (type.isTemplateLiteralType()) {
    const types: CheckerTypeShape[] = [];

    for (const [index, member] of (
      await (budget.reads ? budget.reads.getTypes(type) : type.getTypes())
    ).entries()) {
      const result = await checkerTypeAbi(
        project,
        member,
        `${path}/span/${index}`,
        active,
        depth + 1,
        boundTypeParameters,
        budget,
      );

      if (result.kind === "unresolved") return result;

      types.push(result.shape);
    }

    return { kind: "resolved", shape: { kind: "template-literal", texts: type.texts, types } };
  }

  if (type.isStringMappingType()) {
    const operation = await checkerStringMappingOperation(project, type);

    if (!operation) return { kind: "unresolved", reason: "unsupported-type" };

    const target = await checkerTypeAbi(
      project,
      await type.getTarget(),
      `${path}/target`,
      active,
      depth + 1,
      boundTypeParameters,
      budget,
    );

    return target.kind === "resolved"
      ? { kind: "resolved", shape: { kind: "string-mapping", operation, target: target.shape } }
      : target;
  }

  if (type.isTypeParameter()) {
    const identity = boundTypeParameters.get(type.id);

    if (!identity && !type.isThisType) return { kind: "unresolved", reason: "type-parameter" };

    return checkerTypeParameterAbi(
      project,
      type,
      identity ?? `${path}/this`,
      path,
      active,
      depth,
      boundTypeParameters,
      budget,
    );
  }

  if (type.isUnionType() || type.isIntersectionType()) {
    const members = await (budget.reads ? budget.reads.getTypes(type) : type.getTypes());

    if (!members?.length) return { kind: "unresolved", reason: "checker-error" };

    const nextActive = new Map(active).set(type.id, path);
    const shapes: CheckerTypeShape[] = [];

    for (const [index, member] of members.entries()) {
      const result = await checkerTypeAbi(
        project,
        member,
        `${path}/${index}`,
        nextActive,
        depth + 1,
        boundTypeParameters,
        budget,
      );

      if (result.kind === "unresolved") return result;

      shapes.push(result.shape);
    }

    return {
      kind: "resolved",
      shape: { kind: type.isUnionType() ? "union" : "intersection", types: shapes },
    };
  }

  if (!(flags & TypeFlags.Object)) return { kind: "unresolved", reason: "unsupported-type" };

  const symbol = await type.getSymbol();
  const symbolName = symbol?.name;

  if (type.isTupleType()) {
    const tuple = type as TupleType;
    const target = await tuple.getTarget();
    const nextActive = new Map(active).set(type.id, path);
    const elements: CheckerTypeShape[] = [];

    const typeArguments = await (budget.reads ?? project.checker).getTypeArguments(tuple);

    for (const [index, element] of typeArguments.entries()) {
      const result = await checkerTypeAbi(
        project,
        element,
        `${path}/element/${index}`,
        nextActive,
        depth + 1,
        boundTypeParameters,
        budget,
      );

      if (result.kind === "unresolved") return result;

      elements.push(result.shape);
    }

    const targetSymbol = await target.getSymbol();
    const declarations = await checkerDeclarationShapes(project, [
      ...(symbol?.declarations ?? []),
      ...(targetSymbol?.declarations ?? []),
    ]);
    const surface = await checkerGenericObjectSurface(
      project,
      target,
      `${path}/surface`,
      active,
      depth + 1,
      boundTypeParameters,
      budget,
    );

    if (surface.kind === "unresolved") return surface;

    return {
      kind: "resolved",
      shape: {
        kind: "tuple",
        readonly: tuple.readonly,
        fixedLength: tuple.fixedLength,
        elementFlags: tuple.elementFlags,
        elements,
        declarations,
        surface: surface.shape,
      },
    };
  }

  if (await (budget.reads ?? project.checker).isArrayType(type)) {
    if (!type.isTypeReference())
      return (
        (await checkerReferenceAbi(
          project,
          type,
          path,
          active,
          depth,
          boundTypeParameters,
          budget,
        )) ?? { kind: "unresolved", reason: "unsupported-type" }
      );

    const arguments_ = await (budget.reads ?? project.checker).getTypeArguments(type);

    if (arguments_.length !== 1 || (symbolName !== "Array" && symbolName !== "ReadonlyArray"))
      return (
        (await checkerReferenceAbi(
          project,
          type,
          path,
          active,
          depth,
          boundTypeParameters,
          budget,
        )) ?? { kind: "unresolved", reason: "unsupported-type" }
      );

    const nextActive = new Map(active).set(type.id, path);
    const element = await checkerTypeAbi(
      project,
      arguments_[0]!,
      `${path}/element`,
      nextActive,
      depth + 1,
      boundTypeParameters,
      budget,
    );

    if (element.kind === "unresolved") return element;

    const declarations = await checkerDeclarationShapes(project, symbol?.declarations ?? []);

    if (!declarations.length) return { kind: "unresolved", reason: "checker-error" };

    const target = await type.getTarget();
    const surface = await checkerGenericObjectSurface(
      project,
      target,
      `${path}/surface`,
      active,
      depth + 1,
      boundTypeParameters,
      budget,
    );

    if (surface.kind === "unresolved") return surface;

    return {
      kind: "resolved",
      shape: {
        kind: "array",
        readonly: symbolName === "ReadonlyArray",
        element: element.shape,
        declarations,
        surface: surface.shape,
      },
    };
  }

  const reference = await checkerReferenceAbi(
    project,
    type,
    path,
    active,
    depth,
    boundTypeParameters,
    budget,
  );

  if (reference) return reference;

  return checkerObjectAbi(project, type, path, active, depth, boundTypeParameters, budget);
}

async function checkerRecursiveReferenceAbi(
  project: Project,
  type: Type,
  path: string,
  recursivePath: string,
  active: ReadonlyMap<number, string>,
  depth: number,
  boundTypeParameters: ReadonlyMap<number, string>,
  budget: StructuralBudget,
): Promise<CheckerTypeAbi> {
  if (!type.isTypeReference())
    return { kind: "resolved", shape: { kind: "recursive", path: recursivePath } };

  const referenceArguments = await (budget.reads ?? project.checker).getTypeArguments(type);
  const aliasArguments = await type.getAliasTypeArguments();
  const arguments_ = referenceArguments.length ? referenceArguments : aliasArguments;
  const argumentShapes: CheckerTypeShape[] = [];
  const nextActive = new Map(active).set(type.id, path);

  for (const [index, argument] of arguments_.entries()) {
    const result = await checkerTypeAbi(
      project,
      argument,
      `${path}/typearg/${index}`,
      nextActive,
      depth + 1,
      boundTypeParameters,
      budget,
    );

    if (result.kind === "unresolved") return result;

    argumentShapes.push(result.shape);
  }

  return {
    kind: "resolved",
    shape: {
      kind: "recursive",
      path: recursivePath,
      ...(argumentShapes.length ? { arguments: argumentShapes } : {}),
    },
  };
}

async function checkerReferenceAbi(
  project: Project,
  type: Type,
  path: string,
  active: ReadonlyMap<number, string>,
  depth: number,
  boundTypeParameters: ReadonlyMap<number, string>,
  budget: StructuralBudget,
): Promise<CheckerTypeAbi | undefined> {
  const symbol = await type.getSymbol();

  const alias = await type.getAliasSymbol();

  if (!symbol && !alias) return undefined;

  const target =
    symbol && symbol.flags & SymbolFlags.Alias
      ? await project.checker.getAliasedSymbol(symbol)
      : symbol;
  const aliasTarget =
    alias && alias.flags & SymbolFlags.Alias
      ? await project.checker.getAliasedSymbol(alias)
      : alias;
  const declarations = [
    ...new Set([
      ...(symbol?.declarations ?? []),
      ...(target?.declarations ?? []),
      ...(alias?.declarations ?? []),
      ...(aliasTarget?.declarations ?? []),
    ]),
  ];

  if (!declarations.length) return undefined;

  if (await hasNominalDeclarationMembers(project, declarations))
    return { kind: "unresolved", reason: "nominal-member" };

  const declarationShapes = await checkerDeclarationShapes(project, declarations);

  if (declarationShapes.length !== declarations.length)
    return { kind: "unresolved", reason: "checker-error" };

  const referenceArguments = type.isTypeReference()
    ? await (budget.reads ?? project.checker).getTypeArguments(type)
    : [];
  const arguments_ = referenceArguments.length
    ? referenceArguments
    : await type.getAliasTypeArguments();
  const argumentShapes: CheckerTypeShape[] = [];
  const nextActive = new Map(active).set(type.id, path);

  const referenceTarget = type.isTypeReference() ? await type.getTarget() : undefined;
  const genericTarget =
    referenceTarget && (referenceTarget.isTupleType() || referenceTarget.isClassOrInterface())
      ? referenceTarget
      : undefined;

  if (genericTarget) nextActive.set(genericTarget.id, `${path}/surface`);

  for (const [index, argument] of arguments_.entries()) {
    const result = await checkerTypeAbi(
      project,
      argument,
      `${path}/typearg/${index}`,
      nextActive,
      depth + 1,
      boundTypeParameters,
      budget,
    );

    if (result.kind === "unresolved") return result;

    argumentShapes.push(result.shape);
  }

  const bases: CheckerTypeShape[] = [];

  if (type.isClassOrInterface()) {
    for (const [index, base] of ((await type.getBaseTypes()) ?? []).entries()) {
      const baseShape = await checkerTypeAbi(
        project,
        base,
        `${path}/base/${index}`,
        nextActive,
        depth + 1,
        boundTypeParameters,
        budget,
      );

      if (baseShape.kind === "unresolved") return baseShape;

      bases.push(baseShape.shape);
    }
  }

  const surface = genericTarget
    ? await checkerGenericObjectSurface(
        project,
        genericTarget,
        `${path}/surface`,
        nextActive,
        depth + 1,
        boundTypeParameters,
        budget,
      )
    : await checkerObjectAbi(
        project,
        type,
        path,
        nextActive,
        depth + 1,
        boundTypeParameters,
        budget,
      );

  if (surface.kind === "unresolved") return surface;

  return {
    kind: "resolved",
    shape: {
      kind: "reference",
      declarations: declarationShapes.sort(
        (left, right) => left.filename.localeCompare(right.filename) || left.start - right.start,
      ),
      arguments: argumentShapes,
      bases,
      surface: surface.shape,
    },
  };
}

async function checkerGenericObjectSurface(
  project: Project,
  target: Type,
  path: string,
  active: ReadonlyMap<number, string>,
  depth: number,
  boundTypeParameters: ReadonlyMap<number, string>,
  budget: StructuralBudget,
): Promise<CheckerObjectAbiResult> {
  let typeParameters: readonly TypeParameter[];

  if (target.isTupleType()) typeParameters = await target.getTypeParameters();
  else if (target.isClassOrInterface()) typeParameters = await target.getTypeParameters();
  else return { kind: "unresolved", reason: "unsupported-type" };

  const surfaceParameters = new Map(boundTypeParameters);

  for (const [index, parameter] of typeParameters.entries())
    surfaceParameters.set(parameter.id, `${path}/typeparam/${index}`);

  return checkerObjectAbi(project, target, path, active, depth, surfaceParameters, budget);
}

async function checkerTypeParameterAbi(
  project: Project,
  type: TypeParameter,
  identity: string,
  path: string,
  active: ReadonlyMap<number, string>,
  depth: number,
  boundTypeParameters: ReadonlyMap<number, string>,
  budget: StructuralBudget,
): Promise<CheckerTypeAbi> {
  if (type.isThisType) {
    const constraint = await (budget.reads ?? project.checker).getConstraintOfTypeParameter(type);

    if (!constraint) return { kind: "unresolved", reason: "type-parameter" };

    const constraintShape = await checkerTypeAbi(
      project,
      constraint,
      `${path}/this-constraint`,
      active,
      depth + 1,
      boundTypeParameters,
      budget,
    );

    if (constraintShape.kind === "unresolved") return constraintShape;

    return { kind: "resolved", shape: { kind: "this", constraint: constraintShape.shape } };
  }

  const symbol = await type.getSymbol();
  const declarations = await checkerDeclarationShapes(project, symbol?.declarations ?? []);

  if (!declarations.length) return { kind: "unresolved", reason: "checker-error" };

  const nextActive = new Map(active).set(type.id, path);
  const constraint = await (budget.reads ?? project.checker).getConstraintOfTypeParameter(type);
  const constraintShape = constraint
    ? await checkerTypeAbi(
        project,
        constraint,
        `${path}/constraint`,
        nextActive,
        depth + 1,
        boundTypeParameters,
        budget,
      )
    : undefined;

  if (constraintShape?.kind === "unresolved") return constraintShape;

  let defaultShape: CheckerTypeAbi | undefined;

  for (const handle of symbol?.declarations ?? []) {
    const declaration = await handle.resolve(project);

    if (!declaration || !isTypeParameterDeclaration(declaration)) continue;

    const defaultTypeNode = declaration.defaultType;

    if (!defaultTypeNode) continue;

    const defaultType = await project.checker.getTypeFromTypeNode(defaultTypeNode);

    if (!defaultType) return { kind: "unresolved", reason: "checker-error" };

    defaultShape = await checkerTypeAbi(
      project,
      defaultType,
      `${path}/default`,
      nextActive,
      depth + 1,
      boundTypeParameters,
      budget,
    );
    break;
  }

  if (defaultShape?.kind === "unresolved") return defaultShape;

  return {
    kind: "resolved",
    shape: {
      kind: "type-parameter",
      identity,
      declarations,
      ...(constraintShape?.kind === "resolved" ? { constraint: constraintShape.shape } : {}),
      ...(defaultShape?.kind === "resolved" ? { default: defaultShape.shape } : {}),
    },
  };
}

async function checkerObjectAbi(
  project: Project,
  type: Type,
  path: string,
  active: ReadonlyMap<number, string>,
  depth: number,
  boundTypeParameters: ReadonlyMap<number, string>,
  budget: StructuralBudget,
): Promise<CheckerObjectAbiResult> {
  const reads = budget.reads ?? project.checker;
  const properties = await reads.getPropertiesOfType(type);
  const nextActive = new Map(active).set(type.id, path);
  const propertyShapes: CheckerPropertyShape[] = [];

  for (const property of properties) {
    const resolved = await Promise.all(
      property.declarations.map((declaration) => declaration.resolve(project)),
    );
    const declarations = await checkerDeclarationShapes(project, property.declarations);
    const declarationNodes = resolved.filter(
      (declaration): declaration is Node => declaration !== undefined,
    );

    if (
      declarationNodes.some((declaration) => {
        const member = declaration as TypeMemberNode;

        return (
          member.name?.kind === SyntaxKind.PrivateIdentifier ||
          member.modifiers?.some(
            (modifier) =>
              modifier.kind === SyntaxKind.PrivateKeyword ||
              modifier.kind === SyntaxKind.ProtectedKeyword,
          ) === true
        );
      })
    )
      return { kind: "unresolved", reason: "nominal-member" };

    const name =
      declarationNodes
        .map((declaration) =>
          (declaration as TypeMemberNode).name?.getText(declaration.getSourceFile()),
        )
        .find((value) => value !== undefined) ?? String(property.name);

    if (String(property.name).startsWith("__#") || name.startsWith("#"))
      return { kind: "unresolved", reason: "nominal-member" };

    if (
      (name.startsWith("__@") || name.startsWith("[")) &&
      !(await isTrustedWellKnownSymbolMember(project, declarationNodes))
    )
      return { kind: "unresolved", reason: "symbol-member" };

    const memberType = await reads.getTypeOfSymbol(property);

    if (!memberType || declarations.length !== property.declarations.length)
      return { kind: "unresolved", reason: "checker-error" };

    const member = await checkerTypeAbi(
      project,
      memberType,
      `${path}/${name}`,
      nextActive,
      depth + 1,
      boundTypeParameters,
      budget,
    );

    if (member.kind === "unresolved") return member;

    propertyShapes.push({
      name,
      declarations,
      optional: Boolean(property.flags & SymbolFlags.Optional),
      readonly: declarationNodes.some((declaration) =>
        (declaration as TypeMemberNode).modifiers?.some(
          (modifier) => modifier.kind === SyntaxKind.ReadonlyKeyword,
        ),
      ),
      type: member.shape,
    });
  }

  const signatures: CheckerSignatureShape[][] = [];

  for (const kind of [SignatureKind.Call, SignatureKind.Construct]) {
    const shapes: CheckerSignatureShape[] = [];

    for (const signature of await reads.getSignaturesOfType(type, kind)) {
      const declaration = (await signature.declaration?.resolve(project)) as
        | FunctionLikeNode
        | undefined;

      if (!declaration) return { kind: "unresolved", reason: "checker-error" };

      const typeParameters = await signature.getTypeParameters();
      const signatureTypeParameters = new Map(boundTypeParameters);

      for (const [index, parameter] of typeParameters.entries())
        signatureTypeParameters.set(parameter.id, `${path}/typeparam/${index}`);

      const typeParameterShapes: CheckerTypeShape[] = [];

      for (const [index, parameter] of typeParameters.entries()) {
        const parameterShape = await checkerTypeAbi(
          project,
          parameter,
          `${path}/typeparam/${index}`,
          nextActive,
          depth + 1,
          signatureTypeParameters,
          budget,
        );

        if (parameterShape.kind === "unresolved") return parameterShape;

        typeParameterShapes.push(parameterShape.shape);
      }

      const parameters: CheckerSignatureShape["parameters"][number][] = [];

      for (const [index, parameter] of (declaration.parameters ?? []).entries()) {
        const parameterNode = parameter as TypeMemberNode;
        const parameterType = await reads.getParameterType(signature, index);

        if (!parameterType) return { kind: "unresolved", reason: "checker-error" };

        const parameterShape = await checkerTypeAbi(
          project,
          parameterType,
          `${path}/arg/${index}`,
          nextActive,
          depth + 1,
          signatureTypeParameters,
          budget,
        );

        if (parameterShape.kind === "unresolved") return parameterShape;

        parameters.push({
          optional:
            parameterNode.questionToken !== undefined || parameterNode.initializer !== undefined,
          rest: parameterNode.dotDotDotToken !== undefined,
          type: parameterShape.shape,
        });
      }

      const returnType = await reads.getReturnTypeOfSignature(signature);

      if (!returnType) return { kind: "unresolved", reason: "checker-error" };

      const returnShape = await checkerTypeAbi(
        project,
        returnType,
        `${path}/return`,
        nextActive,
        depth + 1,
        signatureTypeParameters,
        budget,
      );

      if (returnShape.kind === "unresolved") return returnShape;

      const declarations = await checkerDeclarationShapes(project, [signature.declaration!]);

      if (!declarations.length) return { kind: "unresolved", reason: "checker-error" };

      const thisParameter = await signature.getThisParameter();
      const thisType = thisParameter ? await reads.getTypeOfSymbol(thisParameter) : undefined;
      const thisShape = thisType
        ? await checkerTypeAbi(
            project,
            thisType,
            `${path}/this`,
            nextActive,
            depth + 1,
            signatureTypeParameters,
            budget,
          )
        : undefined;

      if (thisShape?.kind === "unresolved") return thisShape;

      const predicate = await reads.getTypePredicateOfSignature(signature);
      const predicateType = predicate?.type
        ? await checkerTypeAbi(
            project,
            predicate.type,
            `${path}/predicate`,
            nextActive,
            depth + 1,
            signatureTypeParameters,
            budget,
          )
        : undefined;

      if (predicateType?.kind === "unresolved") return predicateType;

      shapes.push({
        declarations,
        typeParameters: typeParameterShapes,
        ...(thisShape?.kind === "resolved" ? { thisType: thisShape.shape } : {}),
        parameters,
        ...(predicate
          ? {
              predicate: {
                kind: predicate.kind,
                ...("parameterName" in predicate && predicate.parameterName !== undefined
                  ? { parameterName: predicate.parameterName }
                  : {}),
                ...("parameterIndex" in predicate && predicate.parameterIndex !== undefined
                  ? { parameterIndex: predicate.parameterIndex }
                  : {}),
                ...(predicateType?.kind === "resolved" ? { type: predicateType.shape } : {}),
              },
            }
          : {}),
        returns: returnShape.shape,
      });
    }

    signatures.push(shapes);
  }

  const indexes = [] as CheckerObjectShape["indexes"] extends readonly (infer I)[] ? I[] : never;

  for (const info of await reads.getIndexInfosOfType(type)) {
    const key = await checkerTypeAbi(
      project,
      info.keyType,
      `${path}/index-key`,
      nextActive,
      depth + 1,
      boundTypeParameters,
      budget,
    );
    const value = await checkerTypeAbi(
      project,
      info.valueType,
      `${path}/index-value`,
      nextActive,
      depth + 1,
      boundTypeParameters,
      budget,
    );

    if (key.kind === "unresolved") return key;
    if (value.kind === "unresolved") return value;

    const declaration = info.declaration
      ? (await checkerDeclarationShapes(project, [info.declaration]))[0]
      : undefined;

    indexes.push({
      key: key.shape,
      readonly: info.isReadonly,
      type: value.shape,
      ...(declaration ? { declaration } : {}),
    });
  }

  return {
    kind: "resolved",
    shape: {
      kind: "object",
      properties: propertyShapes,
      calls: signatures[0]!,
      constructs: signatures[1]!,
      indexes,
    },
  };
}

async function checkerStringMappingOperation(
  project: Project,
  type: Type,
): Promise<"Uppercase" | "Lowercase" | "Capitalize" | "Uncapitalize" | undefined> {
  const intrinsic = await type.getSymbol();
  const operation = intrinsic?.name;

  if (
    operation !== "Uppercase" &&
    operation !== "Lowercase" &&
    operation !== "Capitalize" &&
    operation !== "Uncapitalize"
  )
    return undefined;

  const declarations = intrinsic
    ? await Promise.all(intrinsic.declarations.map((declaration) => declaration.resolve(project)))
    : [];

  if (
    !declarations.length ||
    declarations.some(
      (declaration) =>
        declaration?.kind !== SyntaxKind.TypeAliasDeclaration ||
        (declaration as NamedTypeDeclarationNode).name?.getText(declaration.getSourceFile()) !==
          operation,
    )
  )
    return undefined;

  for (const declaration of declarations)
    if (!(await project.program.isSourceFileDefaultLibrary(declaration!.getSourceFile())))
      return undefined;

  return operation;
}

async function hasNominalDeclarationMembers(
  project: Project,
  declarations: readonly { resolve(project: Project): Promise<Node | undefined> }[],
): Promise<boolean> {
  for (const handle of declarations) {
    const declaration = await handle.resolve(project);

    if (
      !declaration ||
      (declaration.kind !== SyntaxKind.ClassDeclaration &&
        declaration.kind !== SyntaxKind.ClassExpression)
    )
      continue;

    for (const member of (declaration as ClassLikeNode).members ?? []) {
      const node = member as TypeMemberNode;

      if (
        node.name?.kind === SyntaxKind.PrivateIdentifier ||
        node.modifiers?.some(
          (modifier) =>
            modifier.kind === SyntaxKind.PrivateKeyword ||
            modifier.kind === SyntaxKind.ProtectedKeyword,
        )
      )
        return true;
    }
  }

  return false;
}

async function isTrustedWellKnownSymbolMember(
  project: Project,
  declarations: readonly Node[],
): Promise<boolean> {
  if (!declarations.length) return false;

  for (const declaration of declarations) {
    const computed = (declaration as TypeMemberNode).name as ComputedNameNode | undefined;
    const access = computed?.expression as PropertyAccessNode | undefined;

    if (
      !computed ||
      computed.kind !== SyntaxKind.ComputedPropertyName ||
      !access ||
      access.kind !== SyntaxKind.PropertyAccessExpression ||
      !access.expression ||
      !access.name ||
      access.expression.kind !== SyntaxKind.Identifier ||
      access.expression.getText(access.expression.getSourceFile()) !== "Symbol"
    )
      return false;

    const memberName = access.name.getText(access.name.getSourceFile());

    if (
      memberName !== "iterator" &&
      memberName !== "asyncIterator" &&
      memberName !== "toStringTag" &&
      memberName !== "unscopables" &&
      memberName !== "dispose"
    )
      return false;

    const binding = await project.checker.getSymbolAtLocation(access.expression);

    if (!binding) return false;

    const target =
      binding.flags & SymbolFlags.Alias ? await project.checker.getAliasedSymbol(binding) : binding;
    const symbolType = await project.checker.getTypeOfSymbol(target);
    const selected = symbolType
      ? await project.checker.getPropertyOfType(symbolType, memberName)
      : undefined;
    const referenced = await project.checker.getSymbolAtLocation(access.name);

    if (!selected || !referenced || selected.id !== referenced.id || !selected.declarations.length)
      return false;

    const selectedDeclarations = await Promise.all(
      selected.declarations.map((handle) => handle.resolve(project)),
    );

    if (selectedDeclarations.length !== selected.declarations.length) return false;

    const intrinsicOwners: InterfaceDeclaration[] = [];
    const redeclarations: PropertySignatureDeclaration[] = [];

    for (const selectedDeclaration of selectedDeclarations) {
      if (!selectedDeclaration || !isPropertySignatureDeclaration(selectedDeclaration))
        return false;

      const owner = selectedDeclaration.parent;

      if (
        !owner ||
        !isInterfaceDeclaration(owner) ||
        owner.name.text !== "SymbolConstructor" ||
        !owner.parent ||
        !isSourceFile(owner.parent)
      )
        return false;

      if (await project.program.isSourceFileDefaultLibrary(selectedDeclaration.getSourceFile()))
        intrinsicOwners.push(owner);
      else redeclarations.push(selectedDeclaration);
    }

    const intrinsicOwner = intrinsicOwners[0];

    if (!intrinsicOwner) return false;

    if (redeclarations.length) {
      const intrinsicOwnerSymbol = await project.checker.getSymbolAtLocation(intrinsicOwner.name);

      if (!intrinsicOwnerSymbol) return false;

      for (const declaration of redeclarations)
        if (
          !(await isIntrinsicSymbolRedeclaration(
            project,
            declaration,
            memberName,
            selected,
            intrinsicOwnerSymbol,
          ))
        )
          return false;
    }
  }

  return true;
}

async function isIntrinsicSymbolRedeclaration(
  project: Project,
  declaration: PropertySignatureDeclaration,
  memberName: string,
  intrinsicMember: Symbol,
  intrinsicOwner: Symbol,
): Promise<boolean> {
  if (
    !isIdentifier(declaration.name) ||
    declaration.name.text !== memberName ||
    declaration.postfixToken ||
    !declaration.modifiers?.some((modifier) => modifier.kind === SyntaxKind.ReadonlyKeyword) ||
    !isTypeOperatorNode(declaration.type) ||
    declaration.type.operator !== SyntaxKind.UniqueKeyword ||
    declaration.type.type.kind !== SyntaxKind.SymbolKeyword
  )
    return false;

  const source = declaration.getSourceFile();
  const owner = declaration.parent;

  if (
    !source.isDeclarationFile ||
    !owner ||
    !isInterfaceDeclaration(owner) ||
    owner.name.text !== "SymbolConstructor" ||
    !owner.parent ||
    !isSourceFile(owner.parent)
  )
    return false;

  const ownerSymbol = await project.checker.getSymbolAtLocation(owner.name);
  const memberSymbol = await project.checker.getSymbolAtLocation(declaration.name);

  return ownerSymbol?.id === intrinsicOwner.id && memberSymbol?.id === intrinsicMember.id;
}

async function checkerDeclarationShapes(
  project: Project,
  handles: readonly { resolve(project: Project): Promise<Node | undefined> }[],
): Promise<CheckerTypeDeclarationShape[]> {
  const shapes = new Map<string, CheckerTypeDeclarationShape>();

  for (const handle of handles) {
    const declaration = await handle.resolve(project);

    if (!declaration) continue;

    const sourceFile = declaration.getSourceFile();
    const start = declaration.getStart(sourceFile);
    const end = declaration.getEnd();
    const key = `${sourceFile.fileName}\0${declaration.kind}\0${start}\0${end}`;

    if (shapes.has(key)) continue;

    shapes.set(key, {
      filename: sourceFile.fileName,
      kind: declaration.kind,
      start,
      end,
      source: declaration.getText(sourceFile),
    });
  }

  return [...shapes.values()].sort(
    (left, right) =>
      left.filename.localeCompare(right.filename) ||
      left.start - right.start ||
      left.end - right.end,
  );
}

export type {
  CheckerTypeAbi as StructuralTypeResolution,
  CheckerTypeShape as StructuralTypeShape,
  CheckerTypeDeclarationShape as StructuralDeclarationShape,
  CheckerObjectShape as StructuralObjectShape,
};

export type TypeEvidenceFailure =
  | "checker-error"
  | "unsupported-anchor"
  | "free-instantiation"
  | "inferred-dependency"
  | "incomplete-capture"
  | "capture-changed"
  | "ambiguous-join"
  | "nominal-origin"
  | "symbol-origin"
  | "unsupported-type"
  | "limit";

export type CheckedTypeEvidence =
  | {
      readonly kind: "structural";
      readonly schema: 1;
      readonly algorithm: "ts-shape-v1";
      readonly digest: string;
      /** Full native shape and declaration provenance stay in the private checked cohort. */
      readonly shape: CheckerTypeShape;
    }
  | { readonly kind: "unproved"; readonly reason: TypeEvidenceFailure };

export interface ComponentPropTypeEvidence {
  readonly mapped: Readonly<Record<string, CheckedTypeEvidence>>;
  readonly authored?: Readonly<Record<string, CheckedTypeEvidence>>;
}

export interface ComponentPropsTypeEvidence {
  readonly byParameterStart: Readonly<Record<string, ComponentPropTypeEvidence>>;
}

const propTypeEvidence = new WeakMap<object, ComponentPropsTypeEvidence>();

/** Internal association used only by the native prop analyzer and the sealed project issuer. */
export function retainComponentPropsTypeEvidence(
  analysis: object,
  evidence: ComponentPropsTypeEvidence,
): void {
  if (propTypeEvidence.has(analysis))
    throw new Error("Component type evidence was already retained.");

  propTypeEvidence.set(analysis, freezeComponentPropsTypeEvidence(evidence));
}

function componentPropsTypeEvidence(analysis: object): ComponentPropsTypeEvidence | undefined {
  return propTypeEvidence.get(analysis);
}

/** @internal Reuse checker reads for props and markup within the original Program.
 * Each root still gets its own recursion stack, type parameter bindings and budget.
 */
export function createStructuralTypeCapture(
  project: Project,
  active: () => boolean,
): (type: Type) => Promise<CheckedTypeEvidence> {
  const { program, checker } = project;
  const reads = structuralCheckerReads(
    project,
    () => active() && project.program === program && project.checker === checker,
  );

  return (type) => readStructuralEvidence(project, type, reads);
}

function checkedTypeEvidence(type: CheckerTypeAbi): CheckedTypeEvidence {
  if (type.kind === "unresolved") {
    const reason: TypeEvidenceFailure =
      type.reason === "checker-error"
        ? "checker-error"
        : type.reason === "recursive-depth"
          ? "limit"
          : type.reason === "type-parameter"
            ? "free-instantiation"
            : type.reason === "nominal-member"
              ? "nominal-origin"
              : type.reason === "symbol-member"
                ? "symbol-origin"
                : "unsupported-type";

    return Object.freeze({ kind: "unproved", reason });
  }

  const normalized = semanticStructuralShape(type.shape);
  const digest = `sha256-${createHash("sha256").update(JSON.stringify(normalized)).digest("hex")}`;

  return Object.freeze({
    kind: "structural",
    schema: 1,
    algorithm: "ts-shape-v1",
    digest,
    shape: deepFreeze(type.shape),
  });
}

export async function captureStructuralEvidence(
  project: Project,
  type: Type,
): Promise<CheckedTypeEvidence> {
  return readStructuralEvidence(project, type);
}

async function readStructuralEvidence(
  project: Project,
  type: Type,
  reads?: StructuralBudget["reads"],
): Promise<CheckedTypeEvidence> {
  try {
    // A primitive can finish without going through a cached checker lookup.
    reads?.assertCurrent();

    const budget: StructuralBudget = { remaining: 8192, ...(reads ? { reads } : {}) };

    const result = await checkerTypeAbi(project, type, "$", new Map(), 0, new Map(), budget);

    reads?.assertCurrent();

    return checkedTypeEvidence(result);
  } catch {
    return Object.freeze({ kind: "unproved", reason: "checker-error" });
  }
}

export type CompiledTypeEvidence =
  | {
      readonly kind: "structural";
      readonly schema: 1;
      readonly algorithm: "ts-shape-v1";
      readonly digest: string;
    }
  | {
      readonly kind: "unchanged-inputs";
      readonly schema: 1;
      readonly algorithm: "closed-type-inputs-v1";
      readonly queryDigest: string;
      readonly inputsDigest: string;
    }
  | { readonly kind: "unproved"; readonly reason: TypeEvidenceFailure };

function freezeComponentPropsTypeEvidence(
  evidence: ComponentPropsTypeEvidence,
): ComponentPropsTypeEvidence {
  const byParameterStart = Object.create(null) as Record<string, ComponentPropTypeEvidence>;

  for (const [parameterStart, record] of Object.entries(evidence.byParameterStart)) {
    byParameterStart[parameterStart] = Object.freeze({
      mapped: Object.freeze({ ...record.mapped }),
      ...(record.authored ? { authored: Object.freeze({ ...record.authored }) } : {}),
    });
  }

  return Object.freeze({ byParameterStart: Object.freeze(byParameterStart) });
}

function deepFreeze<T>(value: T): T {
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value) as T;
  }

  if (typeof value !== "object" || value === null) return value;

  for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item);

  return Object.freeze(value);
}

export type TypingHostOperation =
  | "readFile"
  | "fileExists"
  | "directoryExists"
  | "getAccessibleEntries"
  | "realpath";

export interface TypingHostObservation {
  readonly operation: TypingHostOperation;
  readonly path: string;
  readonly result:
    | string
    | boolean
    | null
    | undefined
    | {
        readonly files: readonly string[];
        readonly directories: readonly string[];
      };
}

export class TypingHostObservationRecorder {
  readonly #observations: TypingHostObservation[] = [];
  #snapshotRows: readonly TypingHostObservation[] | undefined;
  #closed = false;
  #lateObservation = false;
  #delegated = false;

  record(observation: TypingHostObservation): void {
    if (this.#closed) {
      this.#lateObservation = true;
      return;
    }

    if (observation.result === undefined) this.#delegated = true;

    const result =
      observation.operation === "readFile" && typeof observation.result === "string"
        ? sourceDigest(observation.result)
        : observation.result;

    this.#observations.push(
      deepFreeze({
        ...observation,
        result,
        ...(typeof result === "object" && result !== null
          ? {
              result: {
                files: [...result.files],
                directories: [...result.directories],
              },
            }
          : {}),
      }),
    );
    this.#snapshotRows = undefined;
  }

  close(): void {
    this.#closed = true;
  }

  ownsClosedObservations(observations: readonly TypingHostObservation[]): boolean {
    return (
      this.#closed &&
      !this.#delegated &&
      !this.#lateObservation &&
      observations.length === this.#observations.length &&
      observations.every((row, index) => row === this.#observations[index])
    );
  }

  snapshot(): {
    readonly observations: readonly TypingHostObservation[];
    readonly delegated: boolean;
    readonly lateObservation: boolean;
  } {
    this.#snapshotRows ??= Object.freeze([...this.#observations]);

    return Object.freeze({
      observations: this.#snapshotRows,
      delegated: this.#delegated,
      lateObservation: this.#lateObservation,
    });
  }
}

/** @internal Exact SDK and native executable bytes selected for one checking session. */
export interface NativeExecutableIdentity {
  /** Resolved TypeScript package root used by the Compiler module. */
  readonly typeScriptPackageRoot: string;
  /** Publicly resolved TypeScript package manifest path. */
  readonly typeScriptManifestPath: string;
  /** SHA-256 digest of the exact TypeScript package manifest bytes. */
  readonly typeScriptManifestDigest: string;
  /** Installed TypeScript package version. */
  readonly typeScriptVersion: string;
  /** Installed TypeScript source revision. */
  readonly typeScriptGitHead: string;
  /** Publicly resolved async API entry path. */
  readonly asyncApiEntryPath: string;
  /** SHA-256 digest of the exact async API entry bytes. */
  readonly asyncApiEntryDigest: string;
  /** Native platform package name selected from the current host tuple. */
  readonly nativePackageName: string;
  /** Resolved native platform package root. */
  readonly nativePackageRoot: string;
  /** Publicly resolved native platform package manifest path. */
  readonly nativeManifestPath: string;
  /** SHA-256 digest of the exact native package manifest bytes. */
  readonly nativeManifestDigest: string;
  /** Native platform package version. */
  readonly nativePackageVersion: string;
  /** Native platform package source revision. */
  readonly nativePackageGitHead: string;
  /** Operating-system tuple used for native package selection. */
  readonly platform: string;
  /** CPU architecture tuple used for native package selection. */
  readonly architecture: string;
  /** Canonical real path of the selected executable input. */
  readonly executableCanonicalPath: string;
  /** Source-traced path spelling passed to the public TypeScript API. */
  readonly executablePath: string;
  /** SHA-256 digest of the exact executable bytes. */
  readonly executableDigest: string;
}

/** @internal Initial and final executable observations retained without an acceptance flag. */
export interface NativeExecutableInputCapture {
  /** Exact identity captured before the API was constructed, when available. */
  readonly initial?: NativeExecutableIdentity;
  /** Exact identity re-captured after checker queries, when available. */
  readonly final?: NativeExecutableIdentity;
  /** Specific selection or re-capture gaps retained for this session. */
  readonly gaps: readonly string[];
}

/** @internal Result of optional Compiler-owned native executable selection. */
export interface NativeExecutableSelection {
  /** Exact selected input identity, absent when the installed package layout is unsupported. */
  readonly identity?: NativeExecutableIdentity;
  /** Specific source or filesystem reason that prevented selection. */
  readonly gaps: readonly string[];
}

const pinnedTypeScriptIdentity = Object.freeze({
  version: "7.0.2",
  gitHead: "2bd066d87f5bafd315be9f40889d0a60b9e58e0b",
});
const selectedNativeTuples = new Set(["linux-x64", "win32-x64"]);

/**
 * @internal Select and hash the installed SDK inputs for a requested evidence session.
 * The private TypeScript executable-path helper is not imported or called. Only the explicitly
 * reviewed Windows x64 and Linux x64 package tuples use the source-traced executable layout.
 * @returns Exact SDK and executable input identity, or a specific optional-evidence gap.
 */
export function captureNativeExecutableSelection(): NativeExecutableSelection {
  let failure = "native-sdk-resolution-unavailable";

  try {
    const compilerRequire = createRequire(import.meta.url);
    const manifestPath = compilerRequire.resolve("typescript/package.json");
    const apiEntryPath = compilerRequire.resolve("typescript/unstable/async");

    failure = "native-sdk-manifest-unavailable";
    const manifestBytes = readFileSync(manifestPath);
    const manifest = parseJsonRecord(manifestBytes.toString("utf8"));
    const packageRoot = realpathSync.native(dirname(manifestPath));
    const manifestIdentity = realpathSync.native(manifestPath);
    const apiEntryIdentity = realpathSync.native(apiEntryPath);
    const manifestName = manifest.name;
    const manifestVersion = manifest.version;
    const manifestGitHead = manifest.gitHead;

    if (
      manifestName !== "typescript" ||
      manifestVersion !== pinnedTypeScriptIdentity.version ||
      manifestVersion !== typeScriptVersion ||
      manifestGitHead !== pinnedTypeScriptIdentity.gitHead ||
      !isWithinPath(packageRoot, manifestIdentity)
    )
      return selectionGap("native-sdk-manifest-mismatch");

    if (typeof manifestVersion !== "string" || typeof manifestGitHead !== "string")
      return selectionGap("native-sdk-manifest-mismatch");

    const exports = asRecord(manifest.exports);
    const packageJsonExport = exports?.["./package.json"];
    const asyncExport = exports?.["./unstable/async"];
    const bin = asRecord(manifest.bin);

    if (
      packageJsonExport !== "./package.json" ||
      typeof asyncExport !== "string" ||
      !asyncExport.startsWith("./") ||
      !bin ||
      Object.keys(bin).length !== 1 ||
      bin.tsc !== "./bin/tsc" ||
      normalizePath(apiEntryIdentity) !==
        normalizePath(realpathSync.native(resolve(packageRoot, asyncExport))) ||
      !isWithinPath(packageRoot, apiEntryIdentity)
    )
      return selectionGap("native-sdk-public-export-mismatch");

    const platformTuple = `${process.platform}-${process.arch}`;

    if (!selectedNativeTuples.has(platformTuple))
      return selectionGap("native-platform-tuple-unqualified");

    failure = "native-sdk-api-entry-unavailable";
    const apiEntryBytes = readFileSync(apiEntryPath);
    const nativePackageName = `@typescript/typescript-${process.platform}-${process.arch}`;
    const nativeRequire = createRequire(manifestPath);

    failure = "native-platform-package-resolution-unavailable";
    const nativeManifestPath = nativeRequire.resolve(`${nativePackageName}/package.json`);

    failure = "native-platform-manifest-unavailable";
    const nativeManifestBytes = readFileSync(nativeManifestPath);
    const nativeManifest = parseJsonRecord(nativeManifestBytes.toString("utf8"));
    const nativeRoot = realpathSync.native(dirname(nativeManifestPath));
    const nativeManifestIdentity = realpathSync.native(nativeManifestPath);
    const optionalDependencies = asRecord(manifest.optionalDependencies);
    const nativeOperatingSystems = stringArray(nativeManifest.os);
    const nativeArchitectures = stringArray(nativeManifest.cpu);
    const nativeName = nativeManifest.name;
    const nativeVersion = nativeManifest.version;
    const nativeGitHead = nativeManifest.gitHead;

    if (
      nativeName !== nativePackageName ||
      nativeVersion !== manifestVersion ||
      nativeVersion !== optionalDependencies?.[nativePackageName] ||
      nativeGitHead !== manifestGitHead ||
      !nativeOperatingSystems?.includes(process.platform) ||
      !nativeArchitectures?.includes(process.arch) ||
      !isWithinPath(nativeRoot, nativeManifestIdentity)
    )
      return selectionGap("native-platform-manifest-mismatch");

    if (typeof nativeVersion !== "string" || typeof nativeGitHead !== "string")
      return selectionGap("native-platform-manifest-mismatch");

    const executableCandidate = join(
      dirname(nativeManifestPath),
      "lib",
      "tsc" + (process.platform === "win32" ? ".exe" : ""),
    );

    failure = "native-executable-unavailable";
    const executableCanonicalPath = realpathSync.native(executableCandidate);

    if (
      !statSync(executableCanonicalPath).isFile() ||
      !isWithinPath(nativeRoot, executableCanonicalPath)
    )
      return selectionGap("native-executable-outside-platform-package");

    const executableBytes = readFileSync(executableCanonicalPath);
    const executablePath =
      process.platform === "win32" && executableCandidate.length >= 248
        ? "\\\\?\\" + executableCandidate
        : executableCandidate;

    const identity: NativeExecutableIdentity = Object.freeze({
      typeScriptPackageRoot: packageRoot,
      typeScriptManifestPath: manifestPath,
      typeScriptManifestDigest: digestBytes(manifestBytes),
      typeScriptVersion: manifestVersion,
      typeScriptGitHead: manifestGitHead,
      asyncApiEntryPath: apiEntryPath,
      asyncApiEntryDigest: digestBytes(apiEntryBytes),
      nativePackageName,
      nativePackageRoot: nativeRoot,
      nativeManifestPath,
      nativeManifestDigest: digestBytes(nativeManifestBytes),
      nativePackageVersion: nativeVersion,
      nativePackageGitHead: nativeGitHead,
      platform: process.platform,
      architecture: process.arch,
      executableCanonicalPath,
      executablePath,
      executableDigest: digestBytes(executableBytes),
    });

    return Object.freeze({ identity, gaps: Object.freeze([]) });
  } catch {
    return selectionGap(failure);
  }
}

function selectionGap(gap: string): NativeExecutableSelection {
  return Object.freeze({ gaps: Object.freeze([gap]) });
}

function parseJsonRecord(source: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(source);
  const record = asRecord(parsed);

  if (!record) throw new TypeError("Expected a JSON object.");

  return record;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringArray(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((item): item is string => typeof item === "string")
    ? value
    : undefined;
}

function isWithinPath(root: string, filename: string): boolean {
  const path = relative(root, filename);

  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function digestBytes(value: Uint8Array): string {
  return `sha256-${createHash("sha256").update(value).digest("hex")}`;
}

const typingEvidenceCaptureRequests = new WeakSet<object>();

/** @internal Mark one actual checker options object for compiler-owned evidence capture. */
export function requestTypingEvidenceCapture<T extends ProjectCheckingOptions>(options: T): T {
  typingEvidenceCaptureRequests.add(options);
  return options;
}

export function hasRequestedTypingEvidenceCapture(options: ProjectCheckingOptions): boolean {
  return typingEvidenceCaptureRequests.has(options);
}

export interface CapturedTypingSourceFile {
  readonly filename: string;
  readonly source: string;
  readonly digest: string;
  readonly isDefaultLibrary: boolean;
  readonly isFromExternalLibrary: boolean;
  readonly packageJsonType: string;
  readonly packageJsonDirectory: string;
  readonly impliedNodeFormat: number;
}

export interface TypingInputEnvironment {
  readonly state: "incomplete-capture";
  readonly snapshotId: number;
  readonly projectId: string;
  readonly configFileName: string;
  readonly projectInputs: {
    readonly root: string;
    readonly additionalFiles: readonly {
      readonly filename: string;
      readonly source: string;
      readonly digest: string;
    }[];
    readonly checkingRoots: readonly {
      readonly filename: string;
      readonly source: string;
      readonly digest: string;
    }[];
    readonly routeSelections?: ProjectCheckingOptions["routeSelections"];
    readonly routeCheckingMode?: "request" | "static";
    readonly resolutionOverrides: Readonly<Record<string, string>>;
    readonly allowUnsafeHTML: boolean;
    readonly allowUnsafeEmbed: boolean;
    readonly staticProjectPolicy?: CompiledProjectPolicy;
    readonly documentShell: boolean;
    readonly browserTarget: boolean;
    readonly runtimeModule?: string;
    readonly styleRuntimeModule?: string;
    readonly styledEntryIds: readonly string[];
    readonly styleShellEntryId?: string;
    readonly styleIdentityRoot?: string;
    readonly externalResolverProvided: boolean;
  };
  readonly checkingInputs: readonly {
    readonly filename: string;
    readonly source: string;
    readonly digest: string;
    readonly digestMatchesSource: boolean;
  }[];
  readonly rootFiles: readonly string[];
  /** Canonically sorted effective conditions read from the actual retained resolver. */
  readonly resolutionConditions?: readonly string[];
  readonly projectCompilerOptions: Readonly<Record<string, unknown>>;
  readonly programCompilerOptions: Readonly<Record<string, unknown>>;
  readonly sourceFiles: readonly CapturedTypingSourceFile[];
  readonly host: {
    readonly observations: readonly TypingHostObservation[];
    readonly delegated: boolean;
    readonly lateObservation: boolean;
  };
  readonly typeScriptVersion: string;
  /** Initial and final SDK/executable input observations; this is not process-image evidence. */
  readonly nativeExecutableIdentity: NativeExecutableInputCapture;
  readonly gaps: readonly string[];
}

/** @internal A live session's unchanged input environment plus its current host observations. */
export interface LiveTypingInputCapture {
  /** Complete immutable checker environment, including its original incomplete state and gaps. */
  readonly environment: TypingInputEnvironment;
  /** Fresh host recorder snapshot taken while the exact checking session is still active. */
  readonly currentHost: ReturnType<TypingHostObservationRecorder["snapshot"]>;
}

/**
 * @internal Read the live compiler-owned typing environment without sealing or completing it.
 * @param session Exact active checking session registered with typing-input capture.
 * @param checkpoint Result and getter read by the enclosing synchronous binding owner check.
 * @returns Its unchanged environment and current host snapshot, or undefined when ownership changed.
 */
export function readLiveTypingInputCapture(
  session: CheckingSession,
  checkpoint?: {
    readonly getter: () => ProjectCheckingResult;
    readonly result: ProjectCheckingResult;
  },
): LiveTypingInputCapture | undefined {
  try {
    const state = sessionTypingState.get(session);

    if (
      !state ||
      state.isDisposed() ||
      session.project !== state.project ||
      Object.getOwnPropertyDescriptor(session, "result")?.get !== state.resultGetter ||
      state.environment.state !== "incomplete-capture" ||
      state.environment.snapshotId !== state.snapshotId ||
      state.environment.projectId !== String(state.project.id) ||
      !currentProjectSettingsMatch(state)
    )
      return undefined;

    // Project settings reads can re-enter before this checkpoint consumes the result.
    if (
      checkpoint &&
      (sessionTypingState.get(session) !== state ||
        state.isDisposed() ||
        session.project !== state.project ||
        Object.getOwnPropertyDescriptor(session, "result")?.get !== state.resultGetter)
    )
      return undefined;

    // A callback may append an input while reading the live Project settings.
    const result =
      checkpoint &&
      checkpoint.getter === state.resultGetter &&
      state.checkingInputs.ownsCaptured(checkpoint.result.checkingInputs)
        ? checkpoint.result
        : session.result;
    const origin = checkedSourceOrigin(session, result);

    if (
      !origin ||
      origin !== state.origin ||
      origin.session !== session ||
      origin.project !== state.project ||
      !origin.isActive() ||
      origin.inputSnapshot !== state.checkingInputs ||
      !hasBaselineCheckingInputs(state, result.checkingInputs) ||
      !origin.inputSnapshot.ownsCaptured(result.checkingInputs)
    )
      return undefined;

    const analysesMatch =
      state.analyses === session.analyses &&
      state.analysisEntries.length === session.analyses.size &&
      state.analysisEntries.every(
        ({
          filename,
          analysis,
          result: analysisResult,
          componentProps,
          normalized,
          operationCalls,
          mapOffset,
          fingerprint,
        }) =>
          session.analyses.get(filename) === analysis &&
          analysis.result === analysisResult &&
          analysis.componentProps === componentProps &&
          analysis.normalized === normalized &&
          analysis.operationCalls === operationCalls &&
          analysis.mapOffset === mapOffset &&
          moduleAnalysisFingerprint(analysis) === fingerprint,
      );

    if (
      !analysesMatch ||
      fingerprintCheckingResultWithoutInputs(result) !== state.baselineSessionResultFingerprint
    )
      return undefined;

    const filesystemGaps = [
      ...(state.checkingInputs.hasConflicts ? ["filesystem-observation-conflict"] : []),
      ...(state.checkingInputs.hasIncompleteObservations
        ? ["filesystem-positive-file-read-unavailable"]
        : []),
    ];
    const environment =
      filesystemGaps.length > 0
        ? addTypingEnvironmentGaps(state.environment, filesystemGaps)
        : state.environment;

    return Object.freeze({
      environment,
      currentHost: state.host.snapshot(),
    });
  } catch {
    return undefined;
  }
}

/**
 * @internal Capture one Program and its current owner observations without sealing the witness.
 * @param project Exact native Program owner retained by the checking session.
 * @param snapshotId Issued TypeScript snapshot identifier.
 * @param root Resolved project root used by the checking session.
 * @param options Compiler-owned options snapshot used to open the Project.
 * @param checkingInputs Exact first-observation filesystem owner for the Project.
 * @param host Recorder for every supplied filesystem callback.
 * @param nativeExecutableIdentity Initial SDK and executable input observations.
 * @param resolutionConditions Effective condition membership from the actual retained resolver.
 * @param additionalGaps Existing source-owned reasons that keep the environment incomplete.
 * @param sessionOwned Revalidate the fixed session and source-origin owner around each await.
 * @returns An immutable snapshot of options, source files, checking inputs, and host operations.
 */
export async function captureTypingInputEnvironment(
  project: Project,
  snapshotId: number,
  root: string,
  options: ProjectCheckingOptions,
  checkingInputs: CheckingInputSnapshot,
  host: TypingHostObservationRecorder,
  nativeExecutableIdentity: NativeExecutableInputCapture,
  resolutionConditions: readonly string[] | undefined,
  additionalGaps: readonly string[],
  sessionOwned: () => boolean,
  routeCheckingMode?: "request" | "static",
): Promise<TypingInputEnvironment> {
  return captureTypingInputEnvironmentOwned(
    project,
    snapshotId,
    root,
    options,
    checkingInputs,
    host,
    nativeExecutableIdentity,
    resolutionConditions,
    additionalGaps,
    sessionOwned,
    routeCheckingMode,
  );
}

async function captureTypingInputEnvironmentOwned(
  project: Project,
  snapshotId: number,
  root: string,
  options: ProjectCheckingOptions,
  checkingInputs: CheckingInputSnapshot,
  host: TypingHostObservationRecorder,
  nativeExecutableIdentity: NativeExecutableInputCapture,
  resolutionConditions: readonly string[] | undefined,
  additionalGaps: readonly string[],
  sessionOwned: () => boolean,
  routeCheckingMode?: "request" | "static",
): Promise<TypingInputEnvironment> {
  const initialStaticProjectPolicy = snapshotStaticProjectPolicy(options);
  const gaps = new Set<string>([
    "query-capsules-not-sealed",
    ...additionalGaps,
    ...nativeExecutableIdentity.gaps,
  ]);

  if (!resolutionConditions) gaps.add("module-resolution-conditions-unavailable");

  let projectCompilerOptions: Readonly<Record<string, unknown>> = Object.freeze({});
  let programCompilerOptions: Readonly<Record<string, unknown>> = Object.freeze({});
  const sourceFiles: CapturedTypingSourceFile[] = [];
  let rootFiles: readonly string[] = Object.freeze([]);

  let selected: Project["program"] | undefined;

  try {
    if (!sessionOwned()) gaps.add("final-program-owner-changed");
    else {
      selected = project.program;
      projectCompilerOptions = freezeCaptureValue(project.compilerOptions);
      programCompilerOptions = freezeCaptureValue(selected.getCompilerOptions());
      rootFiles = Object.freeze([...project.rootFiles]);
    }
  } catch {
    gaps.add("final-compiler-options-unavailable");
  }

  const program = selected;
  const ownsProgram = (): boolean => {
    try {
      return program !== undefined && sessionOwned() && project.program === program;
    } catch {
      return false;
    }
  };

  try {
    if (program && ownsProgram()) {
      const filenames = await program.getSourceFileNames();

      if (!ownsProgram()) {
        gaps.add("final-program-owner-changed");
        gaps.add("final-program-inventory-abandoned");
      } else {
        // Join every in-flight read before checking ownership or starting the next phase.
        // Keep the Program's order even when native requests complete out of order.
        const batchSize = 128;

        for (let start = 0; start < filenames.length; start += batchSize) {
          const names = filenames.slice(start, start + batchSize);

          if (!ownsProgram()) {
            gaps.add("final-program-owner-changed");
            break;
          }

          const sources = await Promise.allSettled(
            names.map(async (filename) => program.getSourceFile(filename)),
          );

          if (!ownsProgram()) {
            gaps.add("final-program-owner-changed");
            break;
          }

          const details = await Promise.allSettled(
            names.map(async (filename, index) =>
              sources[index]!.status === "fulfilled"
                ? program.getSourceFileMetadata(filename)
                : undefined,
            ),
          );

          if (!ownsProgram()) {
            gaps.add("final-program-owner-changed");
            break;
          }

          const captured: CapturedTypingSourceFile[] = [];

          for (const [index, filename] of names.entries()) {
            const file = sources[index]!;
            const info = details[index]!;

            if (file.status === "rejected" || info.status === "rejected") {
              gaps.add("final-program-source-unavailable");
              continue;
            }

            const source = file.value;
            const metadata = info.value;

            if (!source || !metadata) {
              gaps.add("final-program-source-missing");
              continue;
            }

            try {
              captured.push(
                Object.freeze({
                  filename,
                  source: source.text,
                  digest: sourceDigest(source.text),
                  isDefaultLibrary: metadata.isDefaultLibrary,
                  isFromExternalLibrary: metadata.isFromExternalLibrary,
                  packageJsonType: metadata.packageJsonType,
                  packageJsonDirectory: metadata.packageJsonDirectory,
                  impliedNodeFormat: metadata.impliedNodeFormat,
                }),
              );
            } catch {
              gaps.add("final-program-source-unavailable");
            }
          }

          if (!ownsProgram()) {
            gaps.add("final-program-owner-changed");
            break;
          }

          sourceFiles.push(...captured);
        }
      }
    } else gaps.add("final-program-owner-changed");
  } catch {
    gaps.add(ownsProgram() ? "final-program-inventory-unavailable" : "final-program-owner-changed");
  }

  const capturedInputs = checkingInputs.captured;
  const hostSnapshot = host.snapshot();

  if (checkingInputs.hasConflicts) gaps.add("filesystem-observation-conflict");

  if (checkingInputs.hasIncompleteObservations)
    gaps.add("filesystem-positive-file-read-unavailable");

  if (hostSnapshot.delegated) gaps.add("native-filesystem-fallback");

  if (hostSnapshot.lateObservation) gaps.add("late-filesystem-observation");
  const executableCapture = freezeNativeExecutableInputCapture(nativeExecutableIdentity);
  const staticProjectPolicy =
    initialStaticProjectPolicy &&
    sameStaticProjectPolicy(initialStaticProjectPolicy, snapshotStaticProjectPolicy(options))
      ? initialStaticProjectPolicy
      : undefined;

  return Object.freeze({
    state: "incomplete-capture",
    snapshotId,
    projectId: String(project.id),
    configFileName: project.configFileName,
    projectInputs: Object.freeze({
      root,
      additionalFiles: Object.freeze(
        (options.additionalFiles ?? []).map((file) =>
          Object.freeze({
            filename: file.filename,
            source: file.source,
            digest: sourceDigest(file.source),
          }),
        ),
      ),
      checkingRoots: Object.freeze(
        (options.checkingRoots ?? []).map((file) =>
          Object.freeze({
            filename: file.filename,
            source: file.source,
            digest: sourceDigest(file.source),
          }),
        ),
      ),
      ...(options.routeSelections
        ? {
            routeSelections: Object.freeze(
              options.routeSelections.map(
                ({ filename, routeId, pattern, modes, matchedPageRouteIds }) =>
                  Object.freeze({
                    filename,
                    routeId,
                    pattern,
                    modes: Object.freeze([...modes]),
                    ...(matchedPageRouteIds
                      ? { matchedPageRouteIds: Object.freeze([...matchedPageRouteIds]) }
                      : {}),
                  }),
              ),
            ),
          }
        : {}),
      ...(routeCheckingMode ? { routeCheckingMode } : {}),
      resolutionOverrides: Object.freeze({ ...options.resolutionOverrides?.browser }),
      allowUnsafeHTML: options.allowUnsafeHTML === true,
      allowUnsafeEmbed: options.allowUnsafeEmbed === true,
      ...(staticProjectPolicy ? { staticProjectPolicy } : {}),
      documentShell: options.documentShell === true,
      browserTarget: options.browserTarget === true,
      ...(options.runtimeModule ? { runtimeModule: options.runtimeModule } : {}),
      ...(options.styleRuntimeModule ? { styleRuntimeModule: options.styleRuntimeModule } : {}),
      styledEntryIds: Object.freeze([...(options.styledEntryIds ?? [])]),
      ...(options.styleShellEntryId ? { styleShellEntryId: options.styleShellEntryId } : {}),
      ...(options.styleIdentityRoot ? { styleIdentityRoot: options.styleIdentityRoot } : {}),
      externalResolverProvided: options.resolution !== undefined,
    }),
    checkingInputs: Object.freeze(
      capturedInputs.map(({ filename, source, digest }) => {
        const digestMatchesSource = digest === sourceDigest(source);

        if (!digestMatchesSource) gaps.add("checking-input-digest-mismatch");
        return Object.freeze({ filename, source, digest, digestMatchesSource });
      }),
    ),
    rootFiles,
    ...(resolutionConditions
      ? { resolutionConditions: Object.freeze([...resolutionConditions]) }
      : {}),
    projectCompilerOptions,
    programCompilerOptions,
    sourceFiles: Object.freeze(sourceFiles),
    host: hostSnapshot,
    typeScriptVersion,
    nativeExecutableIdentity: executableCapture,
    gaps: Object.freeze([...gaps].sort()),
  });
}

function freezeNativeExecutableInputCapture(
  capture: NativeExecutableInputCapture,
): NativeExecutableInputCapture {
  return Object.freeze({
    ...(capture.initial ? { initial: Object.freeze({ ...capture.initial }) } : {}),
    ...(capture.final ? { final: Object.freeze({ ...capture.final }) } : {}),
    gaps: Object.freeze([...new Set(capture.gaps)].sort()),
  });
}

export type CheckedPropsEvidence =
  | { readonly kind: "none" }
  | {
      readonly kind: "props";
      readonly entries: readonly {
        readonly name: string;
        readonly category: string;
        readonly optional: boolean;
        readonly mappedType: CheckedTypeEvidence;
        readonly authoredType?: CheckedTypeEvidence;
      }[];
    }
  | { readonly kind: "unproved"; readonly reason: TypeEvidenceFailure };

export interface CheckedComponentTypingEvidence {
  readonly canonicalPath: readonly (string | number)[];
  readonly emittedPath?: readonly (string | number)[];
  readonly renderId?: string;
  readonly preservation?: string;
  readonly canonicalSpan: { readonly start: number; readonly end: number };
  readonly emittedSpan?: { readonly start: number; readonly end: number };
  readonly parameterStart?: number;
  readonly parameterEnd?: number;
  readonly emittedParameterStart?: number;
  readonly parameterOrdinal: 0;
  readonly emittedComponentJoin: "matched" | "ambiguous" | "missing";
  readonly renderPlanComponentJoin: "matched" | "ambiguous" | "missing" | "unavailable";
  readonly props: CheckedPropsEvidence;
}

export interface SealedModuleTypingEvidence {
  readonly filename: string;
  readonly nativeFilename: string;
  readonly sourceJoin: boolean;
  readonly checkingAnalysisAvailable: boolean;
  readonly emittedModuleAvailable: boolean;
  readonly sourceDigest: string;
  readonly checkingViewDigest: string;
  readonly checkedSemanticHash: string;
  readonly checkedIrDigest: string;
  readonly checkedMetadataDigest: string;
  readonly emittedCodeDigest: string;
  readonly emittedSemanticHash: string;
  readonly emittedIrDigest: string;
  readonly renderPlanJoin: "matched" | "ambiguous" | "missing" | "unavailable";
  readonly components: readonly CheckedComponentTypingEvidence[];
}

/** Exact component-props checker queries retained from the original live Project analyses. */
export interface SealedTypingQueryCapsules {
  readonly schema: 1;
  readonly scope: "component-props";
  readonly modules: readonly {
    readonly filename: string;
    readonly sourceDigest: string;
    readonly analysisFingerprint: string;
    readonly checkedAnalysisFingerprint: string;
    readonly queries: readonly {
      readonly canonicalPath: readonly (string | number)[];
      readonly parameterStart?: number;
      readonly state: "no-parameter" | "captured";
      readonly resultDigest: string;
    }[];
  }[];
}

export interface SealedProjectTypingEvidence {
  readonly schema: 1;
  readonly state: "sealed";
  readonly snapshotId: number;
  readonly captureState: "incomplete-capture";
  readonly environment: TypingInputEnvironment;
  readonly modules: readonly SealedModuleTypingEvidence[];
  /** Type-query results linked to the exact original Analysis objects and final source cohort. */
  readonly queryCapsules?: SealedTypingQueryCapsules;
  readonly certificates: readonly [];
  /** Actual same-session browser binding observations, when the final emission join is complete. */
  readonly browserModuleBindings?: BrowserModuleBindingsEvidence;
  readonly staticProjectPolicy: StaticProjectPolicyEvidence;
  readonly unavailableTypeLocations: readonly (
    | "state-value"
    | "native-markup-context"
    | "native-binding"
    | "route-role-reference"
    | "render-plan-preservation"
  )[];
  readonly checkingHasErrors: boolean;
  readonly emissionHasErrors: boolean;
  readonly checkingResultJoin: boolean;
  readonly analysisJoin: boolean;
  readonly modulePopulationJoin: boolean;
}

/**
 * Current resolver data retained by one exact sealed browser compilation.
 * This snapshot records resolver decisions; it does not prove graph closure or publication.
 */
export interface BrowserCompilationResolutionSnapshot {
  readonly mode: BrowserBuildMode;
  readonly conditions: readonly string[];
  readonly sources: readonly CapturedModuleSource[];
  readonly manifests: readonly CapturedPackageManifest[];
  readonly edges: readonly ModuleResolutionEdge[];
  readonly generatedAliasOrigins: readonly CapturedGeneratedAliasOrigin[];
}

function snapshotStaticProjectPolicy(
  options: ProjectCheckingOptions | CompileOptions,
): CompiledProjectPolicy | undefined {
  try {
    const allowUnsafeEmbed = Reflect.getOwnPropertyDescriptor(options, "allowUnsafeEmbed");
    const channelDefaults = Reflect.getOwnPropertyDescriptor(options, "channelDefaults");

    if (
      !allowUnsafeEmbed ||
      !("value" in allowUnsafeEmbed) ||
      typeof allowUnsafeEmbed.value !== "boolean" ||
      !channelDefaults ||
      !("value" in channelDefaults)
    )
      return undefined;

    return Object.freeze({
      allowUnsafeEmbed: allowUnsafeEmbed.value,
      channelDefaults: snapshotChannelProjectDefaults(
        channelDefaults.value as ChannelProjectDefaults,
      ),
    });
  } catch {
    return undefined;
  }
}

function sameStaticProjectPolicy(
  left: CompiledProjectPolicy | undefined,
  right: CompiledProjectPolicy | undefined,
): boolean {
  return Boolean(
    left &&
    right &&
    left.allowUnsafeEmbed === right.allowUnsafeEmbed &&
    left.channelDefaults.sendTimeoutMs === right.channelDefaults.sendTimeoutMs &&
    left.channelDefaults.maxPendingSends === right.channelDefaults.maxPendingSends,
  );
}

function unprovedStaticProjectPolicy(): StaticProjectPolicyEvidence {
  return Object.freeze({ kind: "unproved" as const, reason: "missing-policy" as const });
}

function staticProjectPolicyForEmission(
  state: CheckingSessionTypingState,
  compilation: ProjectCompilation,
  moduleOptions: readonly DeferredEmissionModuleOptions[],
): StaticProjectPolicyEvidence {
  const checkedPolicy = state.staticProjectPolicy;

  if (
    !checkedPolicy ||
    !sameStaticProjectPolicy(snapshotStaticProjectPolicy(state.options), checkedPolicy) ||
    moduleOptions.length === 0 ||
    moduleOptions.length !== compilation.modules.size ||
    !sameOwnKeys(
      [...compilation.modules.keys()],
      moduleOptions.map(({ filename }) => filename),
    )
  )
    return unprovedStaticProjectPolicy();

  for (const { options, policy } of moduleOptions) {
    const currentPolicy = snapshotStaticProjectPolicy(options);

    if (
      !sameStaticProjectPolicy(currentPolicy, policy) ||
      !sameStaticProjectPolicy(policy, checkedPolicy)
    )
      return unprovedStaticProjectPolicy();
  }

  return Object.freeze({ kind: "checked" as const, policy: checkedPolicy });
}

/** Static policy captured from the exact checking and final emission options. */
export type StaticProjectPolicyEvidence =
  | {
      /** Both normalized policy values matched across the retained checking cohort and final emission. */
      readonly kind: "checked";
      readonly policy: CompiledProjectPolicy;
    }
  | {
      /** One or more authentic policy inputs were absent, invalid, changed, or mismatched. */
      readonly kind: "unproved";
      readonly reason: "missing-policy";
    };

declare const deferredProjectTypingEvidenceBrand: unique symbol;

/** Opaque one-shot handle for finalizing one exact deferred compilation before session disposal. */
export interface DeferredProjectTypingEvidence {
  readonly [deferredProjectTypingEvidenceBrand]: never;
}

type RenderPlanComponent = NonNullable<CompileResult["renderPlan"]>["components"][number];
type CompatibleRenderIdentity = NonNullable<CompileResult["compatible"]>["components"][number];

interface RenderPlanIdentityRecord {
  readonly component: CompatibleRenderIdentity;
  readonly plan: RenderPlanComponent;
}

interface RenderPlanIdentityJoin {
  readonly state: SealedModuleTypingEvidence["renderPlanJoin"];
  readonly components: readonly RenderPlanIdentityRecord[];
}

interface CompilationBinding {
  readonly evidence: SealedProjectTypingEvidence;
  readonly browserModuleBindings?: RetainedBrowserModuleBindings;
  readonly queryCapsules?: {
    readonly evidence: SealedTypingQueryCapsules;
    readonly fingerprint: string;
    readonly analyses: readonly {
      readonly filename: string;
      readonly analysis: ModuleAnalysis;
      readonly fingerprint: string;
    }[];
  };
  readonly nativeMarkupCaptures: readonly SealedNativeMarkupContextCapture[];
  readonly resolver: ModuleResolver | undefined;
  readonly resolutionConditions: readonly string[] | undefined;
  readonly moduleOptions: readonly DeferredEmissionModuleOptions[];
  readonly compilationKeys: readonly PropertyKey[];
  readonly checkingKeys: readonly PropertyKey[];
  readonly checking: ProjectCompilation["checking"];
  readonly modules: ProjectCompilation["modules"];
  readonly moduleOutputs: readonly {
    readonly filename: string;
    readonly keys: readonly PropertyKey[];
    readonly result: CompileResult;
    readonly fingerprint: string;
    readonly diagnosticsFingerprint: string;
  }[];
  readonly checkingFingerprint: string;
  readonly host: TypingHostObservationRecorder;
}

interface SealedNativeMarkupContextCaptureBase {
  readonly filename: string;
  readonly result: CompileResult;
  readonly resultFingerprint: string;
  readonly diagnosticsFingerprint: string;
  readonly sourceDigest: string;
  readonly viewDigest: string;
  readonly analysisFingerprint: string;
  readonly emissionFingerprint: string;
  readonly rowsFingerprint: string;
  readonly context: CheckedNativeMarkupContext;
}

interface SealedCompatibleNativeMarkupContextCapture extends SealedNativeMarkupContextCaptureBase {
  readonly kind: "compatible";
  readonly moduleFingerprint: string;
  readonly renderPlanFingerprint: string;
  readonly capture: NativeMarkupCompatibleAnalysisCapture;
}

interface SealedAbsentNativeMarkupContextCapture extends SealedNativeMarkupContextCaptureBase {
  readonly kind: "absent";
  readonly analysis: ModuleAnalysis;
  readonly canonicalIrDigest: string;
}

type SealedNativeMarkupContextCapture =
  | SealedCompatibleNativeMarkupContextCapture
  | SealedAbsentNativeMarkupContextCapture;

function nativeMarkupCompatibleComponentsMatch(
  capture: NativeMarkupCompatibleAnalysisCapture,
  result: CompileResult,
): boolean {
  const compatible = result.compatible;
  const capturedFacts = new Map(
    capture.analysis.facts.components.map((component) => [component.preservation, component]),
  );

  if (
    !compatible ||
    capture.rows.length !== capture.context.rows.length ||
    capture.rows.some((row) => !row.joined) ||
    new Set(capture.rows.map((row) => row.row)).size !== capture.rows.length ||
    compatible.components.length !== capture.compatibleComponents.length ||
    compatible.facts.components.length !== capture.compatibleComponents.length ||
    capture.analysis.facts.components.length !== capture.compatibleComponents.length ||
    capturedFacts.size !== capture.analysis.facts.components.length ||
    new Set(compatible.facts.components.map((component) => component.preservation)).size !==
      compatible.facts.components.length
  )
    return false;

  if (
    !capture.compatibleComponents.every(({ source, component, preservation }) => {
      const rendered = capture.renderedComponents.filter((entry) => entry.source === source);
      const identities = compatible.components.filter(
        (entry) => entry.preservation === preservation && entry.renderId === rendered[0]?.id,
      );
      const facts = compatible.facts.components.filter(
        (entry) => entry.preservation === preservation,
      );
      const originalFacts = capturedFacts.get(preservation);

      return (
        rendered.length === 1 &&
        identities.length === 1 &&
        facts.length === 1 &&
        component.preservation === preservation &&
        originalFacts !== undefined &&
        facts[0]!.nativeMarkup === originalFacts.nativeMarkup
      );
    })
  )
    return false;

  const rowJoins = capture.rows.every((row) => {
    const renderedComponent = row.renderedComponent;
    const operation = row.element?.occurrence;

    if (!row.preservation || !renderedComponent || !operation) return false;

    const identityMatches = compatible.components.filter(
      (component) =>
        component.preservation === row.preservation && component.renderId === renderedComponent.id,
    );
    const factMatches = compatible.facts.components.filter(
      (component) => component.preservation === row.preservation,
    );

    const facts = factMatches[0];
    const nativeMarkup = facts?.nativeMarkup;
    const nativeSites = nativeMarkup?.kind === "sites" ? nativeMarkup.entries : [];
    const siteMatches = operation ? nativeSites.filter((site) => site.operation === operation) : [];
    const query = row.row.contextualQuery;

    if (
      identityMatches.length !== 1 ||
      factMatches.length !== 1 ||
      nativeMarkup?.kind !== "sites" ||
      siteMatches.length !== 1 ||
      !query ||
      capture.context.rows[query.projectionIndex] !== row.row ||
      capture.context.viewCapture.projections[query.projectionIndex] !== row.row.projection
    )
      return false;

    const checked = row.row.propsType;
    const emitted = siteMatches[0]!.valueType;

    if (checked.kind === "unproved")
      return (
        checked.reason !== "checker-error" &&
        emitted.kind === "unproved" &&
        emitted.reason === checked.reason
      );

    return compareTypeEvidence(checked, emitted).kind === "same";
  });

  if (!rowJoins) return false;

  return compatible.facts.components.every((component) => {
    const expectedRows = capture.rows.filter((row) => row.preservation === component.preservation);
    const evidence = component.nativeMarkup;
    const originalEvidence = capturedFacts.get(component.preservation)?.nativeMarkup;

    if (evidence !== originalEvidence) return false;

    if (expectedRows.length === 0)
      return (
        evidence.kind === "none" && compareNativeMarkupEvidence(evidence, evidence).kind === "same"
      );

    if (evidence.kind !== "sites" || evidence.entries.length !== expectedRows.length) return false;

    const expectedOperations = expectedRows.map((row) => row.element!.occurrence).sort();

    return evidence.entries.every((site, index) => site.operation === expectedOperations[index]);
  });
}

function nativeMarkupHelperMatchesProgram(
  context: CheckedNativeMarkupContext,
  environment: TypingInputEnvironment,
): boolean {
  if (context.rows.length === 0) return true;

  const helper = context.rows[0]?.contextualQuery?.helper;
  const filename = normalizePath(join(environment.projectInputs.root, ".hesperia", "jsx.d.ts"));

  if (
    !helper ||
    helper.filename !== filename ||
    context.rows.some((row) => row.contextualQuery?.helper !== helper)
  )
    return false;

  const sources = environment.sourceFiles.filter(
    (file) => normalizePath(file.filename) === filename,
  );
  const source = sources[0];
  const { declarationSpan, propsParameterSpan } = helper;

  return (
    sources.length === 1 &&
    source !== undefined &&
    source.digest === helper.sourceDigest &&
    declarationSpan.start >= 0 &&
    declarationSpan.start < propsParameterSpan.start &&
    propsParameterSpan.start < propsParameterSpan.end &&
    propsParameterSpan.end < declarationSpan.end &&
    declarationSpan.end <= source.source.length
  );
}

function nativeMarkupContextMatchesModule(
  state: CheckingSessionTypingState,
  session: CheckingSession,
  module: VirtualModule,
  analysis: ModuleAnalysis,
  context: CheckedNativeMarkupContext,
): boolean {
  const nativeFilename = normalizePath(context.nativeFilename);
  const sourceViews = state.views.filter(
    (view) =>
      view.filename === module.filename && normalizePath(view.nativeFilename) === nativeFilename,
  );
  const originViews = state.origin.viewEntries.filter(
    ([filename, view]) => normalizePath(filename) === nativeFilename && view === context.view,
  );
  const population = state.origin.population.filter(
    (entry) => entry.filename === module.filename && entry.source === module.source,
  );

  return (
    context.session === session &&
    context.project === state.project &&
    nativeMarkupHelperMatchesProgram(context, state.environment) &&
    context.origin === state.origin &&
    context.sourceAnalysis === analysis &&
    context.filename === module.filename &&
    context.sourceDigest === nativeMarkupSourceDigest(module.source) &&
    sourceViews.length === 1 &&
    sourceViews[0]?.source === context.view.source &&
    originViews.length === 1 &&
    population.length === 1 &&
    session.views.get(nativeFilename) === context.view &&
    context.viewCapture === checkingViewNativeMarkupCapture(context.view) &&
    context.viewCapture.source === context.view.source
  );
}

function canonicalNativeMarkupSiteCount(module: CanonicalModule): number | undefined {
  const visited = new WeakSet<object>();

  const visit = (value: unknown): number | undefined => {
    if (value === null || typeof value !== "object") return 0;
    if (visited.has(value)) return undefined;
    visited.add(value);

    try {
      const prototype = Object.getPrototypeOf(value);
      const descriptors = Object.getOwnPropertyDescriptors(value);

      if (Array.isArray(value)) {
        if (
          prototype !== Array.prototype ||
          !descriptors.length ||
          !("value" in descriptors.length)
        )
          return undefined;

        let count = 0;
        const length = descriptors.length.value;

        if (!Number.isSafeInteger(length) || length < 0) return undefined;

        for (const key of Reflect.ownKeys(descriptors)) {
          if (key === "length") continue;
          if (typeof key !== "string" || !/^(?:0|[1-9]\d*)$/u.test(key)) return undefined;
          const index = Number(key);
          const descriptor = descriptors[key];

          if (
            !Number.isSafeInteger(index) ||
            index >= length ||
            !descriptor ||
            !("value" in descriptor)
          )
            return undefined;
        }

        for (let index = 0; index < length; index++) {
          const descriptor = descriptors[String(index)];

          if (!descriptor || !("value" in descriptor)) return undefined;
          const child = visit(descriptor.value);

          if (child === undefined) return undefined;
          count += child;
        }

        return count;
      }

      if (prototype !== Object.prototype && prototype !== null) return undefined;

      const kind = descriptors.kind;

      if (kind && !("value" in kind)) return undefined;
      let count = kind?.value === "element" && descriptors.namespace?.value !== "terminal" ? 1 : 0;

      for (const key of Reflect.ownKeys(descriptors)) {
        if (key === "span" || key === "diagnostics") continue;
        if (typeof key !== "string") return undefined;
        const descriptor = descriptors[key];

        if (!descriptor || !("value" in descriptor)) return undefined;
        const child = visit(descriptor.value);

        if (child === undefined) return undefined;
        count += child;
      }

      return count;
    } catch {
      return undefined;
    }
  };

  return visit(module);
}

interface DeferredEmissionModuleOptions {
  readonly filename: string;
  readonly options: CompileOptions;
  readonly resolver: ModuleResolver | undefined;
  readonly policy: CompiledProjectPolicy | undefined;
}

interface NativeMarkupModuleOptionSnapshot {
  readonly filename: string;
  readonly options: CompileOptions;
  readonly valid: boolean;
  readonly compatiblePropertyPresent: boolean;
  readonly compatibleOption: object | undefined;
  readonly compatibleIdentity?: string;
  readonly compatibleRevision?: string;
  readonly compatibleFingerprint?: string;
}

const nativeMarkupModuleOptionSnapshots = new WeakMap<
  DeferredEmissionModuleOptions,
  NativeMarkupModuleOptionSnapshot
>();
const nativeMarkupMapEntries = Map.prototype.entries;
const nativeMarkupMapSize = Object.getOwnPropertyDescriptor(Map.prototype, "size")?.get;

function readNativeMarkupCompilationModules(
  compilation: ProjectCompilation,
): readonly (readonly [string, CompileResult])[] | undefined {
  try {
    const modules = compilation.modules;

    if (
      !nativeMarkupMapSize ||
      Object.getPrototypeOf(modules) !== Map.prototype ||
      Reflect.ownKeys(modules).length !== 0
    )
      return undefined;

    const size = Reflect.apply(nativeMarkupMapSize, modules, []) as number;
    const entries = [...nativeMarkupMapEntries.call(modules as Map<string, CompileResult>)].map(
      ([filename, result]) => Object.freeze([filename, result] as const),
    );

    return size === entries.length ? Object.freeze(entries) : undefined;
  } catch {
    return undefined;
  }
}

function readNativeMarkupModuleOptionSnapshot(
  filename: string,
  options: CompileOptions,
): NativeMarkupModuleOptionSnapshot {
  try {
    const optionsPrototype = Object.getPrototypeOf(options);
    const filenameDescriptor = Object.getOwnPropertyDescriptor(options, "filename");
    const compatibleDescriptor = Object.getOwnPropertyDescriptor(options, "compatible");
    const compatiblePropertyPresent = compatibleDescriptor !== undefined;
    const invalid = (): NativeMarkupModuleOptionSnapshot => ({
      filename,
      options,
      valid: false,
      compatiblePropertyPresent,
      compatibleOption: undefined,
    });

    if (
      (optionsPrototype !== Object.prototype && optionsPrototype !== null) ||
      !filenameDescriptor ||
      !filenameDescriptor.enumerable ||
      !Object.prototype.hasOwnProperty.call(filenameDescriptor, "value") ||
      filenameDescriptor.value !== filename
    )
      return invalid();

    if (!compatibleDescriptor)
      return {
        filename,
        options,
        valid: true,
        compatiblePropertyPresent: false,
        compatibleOption: undefined,
      };

    if (
      !compatibleDescriptor.enumerable ||
      !Object.prototype.hasOwnProperty.call(compatibleDescriptor, "value")
    )
      return invalid();

    const compatibleOption = compatibleDescriptor.value;

    if (compatibleOption === undefined)
      return {
        filename,
        options,
        valid: true,
        compatiblePropertyPresent: true,
        compatibleOption: undefined,
      };

    if (
      typeof compatibleOption !== "object" ||
      compatibleOption === null ||
      Array.isArray(compatibleOption)
    )
      return invalid();

    const prototype = Object.getPrototypeOf(compatibleOption);
    const optionKeys = Reflect.ownKeys(compatibleOption);
    const allowedOptionKeys = new Set(["identity", "revision", "requiredCss", "dependencies"]);
    const identity = Object.getOwnPropertyDescriptor(compatibleOption, "identity");
    const revision = Object.getOwnPropertyDescriptor(compatibleOption, "revision");
    const requiredCss = Object.getOwnPropertyDescriptor(compatibleOption, "requiredCss");
    const dependencies = Object.getOwnPropertyDescriptor(compatibleOption, "dependencies");

    if (
      (prototype !== Object.prototype && prototype !== null) ||
      optionKeys.some((key) => typeof key !== "string" || !allowedOptionKeys.has(key)) ||
      !identity ||
      !identity.enumerable ||
      !Object.prototype.hasOwnProperty.call(identity, "value") ||
      typeof identity.value !== "string" ||
      identity.value.length === 0 ||
      !revision ||
      !revision.enumerable ||
      !Object.prototype.hasOwnProperty.call(revision, "value") ||
      typeof revision.value !== "string" ||
      revision.value.length === 0 ||
      (requiredCss !== undefined &&
        (!requiredCss.enumerable || !Object.prototype.hasOwnProperty.call(requiredCss, "value"))) ||
      (dependencies !== undefined &&
        (!dependencies.enumerable || !Object.prototype.hasOwnProperty.call(dependencies, "value")))
    )
      return invalid();

    const requiredCssPresent = requiredCss !== undefined;
    const requiredCssValue = requiredCss?.value;
    let requiredCssItems: string[] = [];

    if (requiredCssValue !== undefined) {
      if (!Array.isArray(requiredCssValue)) return invalid();
      const length = Object.getOwnPropertyDescriptor(requiredCssValue, "length");
      const keys = Reflect.ownKeys(requiredCssValue);

      if (
        Object.getPrototypeOf(requiredCssValue) !== Array.prototype ||
        !length ||
        !Object.prototype.hasOwnProperty.call(length, "value") ||
        !Number.isSafeInteger(length.value) ||
        (length.value as number) < 0 ||
        keys.length !== (length.value as number) + 1 ||
        !keys.includes("length")
      )
        return invalid();

      requiredCssItems = [];

      for (let index = 0; index < (length.value as number); index++) {
        const item = Object.getOwnPropertyDescriptor(requiredCssValue, String(index));

        if (
          !item ||
          !item.enumerable ||
          !Object.prototype.hasOwnProperty.call(item, "value") ||
          typeof item.value !== "string"
        )
          return invalid();

        requiredCssItems.push(item.value);
      }
    }

    const dependencyEntries: [string, string][] = [];
    const dependencyValue = dependencies?.value;

    if (dependencyValue !== undefined) {
      if (
        typeof dependencyValue !== "object" ||
        dependencyValue === null ||
        Array.isArray(dependencyValue) ||
        (Object.getPrototypeOf(dependencyValue) !== Object.prototype &&
          Object.getPrototypeOf(dependencyValue) !== null)
      )
        return invalid();

      for (const key of Reflect.ownKeys(dependencyValue)) {
        if (typeof key !== "string") return invalid();
        const dependency = Object.getOwnPropertyDescriptor(dependencyValue, key);

        if (
          !dependency ||
          !dependency.enumerable ||
          !Object.prototype.hasOwnProperty.call(dependency, "value") ||
          typeof dependency.value !== "string"
        )
          return invalid();

        dependencyEntries.push([key, dependency.value]);
      }

      dependencyEntries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    }

    const compatibleFingerprint = sourceDigest(
      JSON.stringify({
        identity: identity.value,
        revision: revision.value,
        requiredCssPresent,
        requiredCss: requiredCssItems,
        dependenciesPresent: dependencies !== undefined,
        dependencies: dependencyEntries,
      }),
    );

    return {
      filename,
      options,
      valid: true,
      compatiblePropertyPresent: true,
      compatibleOption,
      compatibleIdentity: identity.value,
      compatibleRevision: revision.value,
      compatibleFingerprint,
    };
  } catch {
    return {
      filename,
      options,
      valid: false,
      compatiblePropertyPresent: false,
      compatibleOption: undefined,
    };
  }
}

function nativeMarkupModuleOptionsMatch(
  modules: readonly { readonly filename: string }[],
  compilation: ProjectCompilation,
  moduleOptions: readonly DeferredEmissionModuleOptions[],
  captures?: readonly SealedNativeMarkupContextCapture[],
): boolean {
  try {
    const compilationModules = readNativeMarkupCompilationModules(compilation);

    if (
      modules.length === 0 ||
      !compilationModules ||
      !Object.isFrozen(moduleOptions) ||
      modules.length !== compilationModules.length ||
      modules.length !== moduleOptions.length ||
      (captures !== undefined && captures.length !== modules.length) ||
      new Set(modules.map(({ filename }) => filename)).size !== modules.length ||
      new Set(moduleOptions.map(({ options }) => options)).size !== modules.length ||
      new Set(moduleOptions).size !== modules.length ||
      !sameOwnKeys(
        compilationModules.map(([filename]) => filename),
        modules.map(({ filename }) => filename),
      )
    )
      return false;

    const compilationModulesByFilename = new Map(compilationModules);

    for (let index = 0; index < modules.length; index++) {
      const module = modules[index]!;
      const option = moduleOptions[index]!;
      const capture = captures?.[index];
      const snapshot = nativeMarkupModuleOptionSnapshots.get(option);
      const current = readNativeMarkupModuleOptionSnapshot(option.filename, option.options);
      const result = compilationModulesByFilename.get(module.filename);

      if (
        !Object.isFrozen(option) ||
        option.filename !== module.filename ||
        !snapshot?.valid ||
        !current.valid ||
        snapshot.filename !== current.filename ||
        snapshot.options !== current.options ||
        snapshot.compatiblePropertyPresent !== current.compatiblePropertyPresent ||
        snapshot.compatibleOption !== current.compatibleOption ||
        snapshot.compatibleIdentity !== current.compatibleIdentity ||
        snapshot.compatibleRevision !== current.compatibleRevision ||
        snapshot.compatibleFingerprint !== current.compatibleFingerprint ||
        (capture !== undefined && capture.filename !== module.filename) ||
        !result
      )
        return false;

      if (snapshot.compatibleOption === undefined) {
        if (result.compatible || (capture && capture.kind !== "absent")) return false;
      } else if (
        !result.compatible ||
        result.compatible.facts.revision !== snapshot.compatibleRevision ||
        (capture &&
          (capture.kind !== "compatible" ||
            capture.capture.compatibleIdentity !== snapshot.compatibleIdentity ||
            capture.capture.compatibleRevision !== snapshot.compatibleRevision))
      )
        return false;
    }

    return true;
  } catch {
    return false;
  }
}

interface DeferredProjectTypingEvidenceState {
  readonly managedResolution?: ModuleResolver;
  readonly handle: DeferredProjectTypingEvidence;
  readonly session: CheckingSession;
  readonly sessionState: CheckingSessionTypingState;
  readonly checking: ProjectCheckingResult;
  readonly compilation: ProjectCompilation;
  readonly compilationKeys: readonly PropertyKey[];
  readonly compilationChecking: ProjectCompilation["checking"];
  readonly checkingKeys: readonly PropertyKey[];
  readonly checkingFingerprint: string;
  readonly modules: ProjectCompilation["modules"];
  readonly moduleOutputs: CompilationBinding["moduleOutputs"];
  readonly moduleOptions: readonly DeferredEmissionModuleOptions[];
  mapped?: ProjectCompilation;
  consumed: boolean;
}

interface CheckingSessionTypingState {
  readonly project: Project;
  readonly origin: CheckedSourceOrigin;
  readonly checkingInputs: CheckingInputSnapshot;
  readonly environment: TypingInputEnvironment;
  readonly snapshotId: number;
  readonly root: string;
  readonly options: ProjectCheckingOptions;
  readonly routeCheckingMode?: "request" | "static";
  readonly staticProjectPolicy: CompiledProjectPolicy | undefined;
  readonly modules: readonly VirtualModule[];
  readonly views: readonly {
    readonly filename: string;
    readonly nativeFilename: string;
    readonly source: string;
  }[];
  readonly analyses: ReadonlyMap<string, ModuleAnalysis>;
  readonly resultGetter: (() => ProjectCheckingResult) | undefined;
  readonly isDisposed: () => boolean;
  readonly analysisEntries: readonly {
    readonly filename: string;
    readonly analysis: ModuleAnalysis;
    readonly result: ModuleAnalysis["result"];
    readonly componentProps: ModuleAnalysis["componentProps"];
    readonly normalized: ModuleAnalysis["normalized"];
    readonly operationCalls: ModuleAnalysis["operationCalls"];
    readonly mapOffset: ModuleAnalysis["mapOffset"];
    readonly fingerprint: string;
  }[];
  readonly baselineCheckingFingerprint: string;
  readonly baselineCheckingInputs: ProjectCheckingResult["checkingInputs"];
  readonly baselineSessionResultFingerprint: string;
  readonly baselineHasErrors: boolean;
  readonly host: TypingHostObservationRecorder;
  readonly resolver: ModuleResolver | undefined;
  readonly resolutionConditions: readonly string[] | undefined;
  readonly nativeExecutableSelection: NativeExecutableSelection;
  readonly browserModuleBindings?: RetainedBrowserModuleBindings;
}

interface RetainedBrowserModuleBindings {
  readonly capture: BrowserModuleBindingsCapture;
  readonly evidence: BrowserModuleBindingsEvidence;
  readonly evidenceFingerprint: string;
  readonly resolver: ModuleResolver;
  readonly resolution: BrowserCompilationResolutionSnapshot;
}

type FailedTypingState = Omit<CheckingSessionTypingState, "origin"> & {
  readonly origin: undefined;
};
const failedTypingState = new WeakMap<CheckingSession, FailedTypingState>();
const sessionTypingState = new WeakMap<CheckingSession, CheckingSessionTypingState>();
const compilationTypingBinding = new WeakMap<ProjectCompilation, CompilationBinding>();
// Only the original deferred output can carry its exact generated-source resolver.
const managedEmissionResolvers = new WeakMap<ProjectCompilation, ModuleResolver>();
const deferredProjectTypingEvidenceByCompilation = new WeakMap<
  ProjectCompilation,
  DeferredProjectTypingEvidenceState
>();
const deferredProjectTypingEvidenceHandles = new WeakMap<
  DeferredProjectTypingEvidence,
  DeferredProjectTypingEvidenceState
>();

function hasBaselineCheckingInputs(
  state: CheckingSessionTypingState,
  inputs: ProjectCheckingResult["checkingInputs"],
): boolean {
  return state.baselineCheckingInputs.every((input, index) => inputs[index] === input);
}

function analysisEntriesIntact(
  session: CheckingSession,
  state: CheckingSessionTypingState,
): boolean {
  return (
    state.analyses === session.analyses &&
    state.analysisEntries.length === session.analyses.size &&
    state.analysisEntries.every(
      ({
        filename,
        analysis,
        result,
        componentProps,
        normalized,
        operationCalls,
        mapOffset,
        fingerprint,
      }) =>
        session.analyses.get(filename) === analysis &&
        analysis.result === result &&
        analysis.componentProps === componentProps &&
        analysis.normalized === normalized &&
        analysis.operationCalls === operationCalls &&
        analysis.mapOffset === mapOffset &&
        moduleAnalysisFingerprint(analysis) === fingerprint,
    )
  );
}

function checkingSessionTypingOwnerIntact(
  session: CheckingSession,
  state: CheckingSessionTypingState,
): boolean {
  if (
    sessionTypingState.get(session) !== state ||
    state.isDisposed() ||
    session.project !== state.project ||
    Object.getOwnPropertyDescriptor(session, "result")?.get !== state.resultGetter ||
    state.origin.session !== session ||
    state.origin.project !== state.project ||
    state.origin.inputSnapshot !== state.checkingInputs ||
    !state.origin.isActive() ||
    !currentProjectSettingsMatch(state) ||
    !analysisEntriesIntact(session, state)
  )
    return false;

  const result = session.result;
  const origin = checkedSourceOrigin(session, result);

  return (
    origin === state.origin &&
    state.checkingInputs.ownsCaptured(result.checkingInputs) &&
    hasBaselineCheckingInputs(state, result.checkingInputs) &&
    fingerprintCheckingResultWithoutInputs(result) === state.baselineSessionResultFingerprint
  );
}

function currentProjectSettingsMatch(
  state: CheckingSessionTypingState | FailedTypingState,
): boolean {
  try {
    return (
      String(state.project.id) === state.environment.projectId &&
      state.project.configFileName === state.environment.configFileName &&
      JSON.stringify(canonicalCaptureValue(state.project.compilerOptions)) ===
        JSON.stringify(canonicalCaptureValue(state.environment.projectCompilerOptions)) &&
      JSON.stringify(canonicalCaptureValue(state.project.program.getCompilerOptions())) ===
        JSON.stringify(canonicalCaptureValue(state.environment.programCompilerOptions)) &&
      JSON.stringify(canonicalCaptureValue(state.project.rootFiles)) ===
        JSON.stringify(canonicalCaptureValue(state.environment.rootFiles))
    );
  } catch {
    return false;
  }
}

/**
 * @internal Finalize two live input captures after their public Project queries have completed.
 * @param browserSession Active browser checking session retained by the caller.
 * @param nativeSession Active target-conditioned checking session retained by the caller.
 * @returns A promise that resolves after both Programs are recaptured and callback recording closes.
 */
export async function finalizeCheckingSessionTypingInputCapturePair(
  browserSession: CheckingSession | undefined,
  nativeSession: CheckingSession | undefined,
): Promise<void> {
  if (!browserSession || !nativeSession || browserSession === nativeSession) return;

  const browserState = sessionTypingState.get(browserSession);
  const nativeState = sessionTypingState.get(nativeSession);

  if (!browserState || !nativeState) return;

  const bothOwnersIntact = (): boolean =>
    checkingSessionTypingOwnerIntact(browserSession, browserState) &&
    checkingSessionTypingOwnerIntact(nativeSession, nativeState);

  const captureFinal = async (
    state: CheckingSessionTypingState,
  ): Promise<TypingInputEnvironment> => {
    const currentConditions = state.resolver
      ? Object.freeze([...state.resolver.activeConditions])
      : undefined;
    const conditionGaps = sameStringList(state.resolutionConditions, currentConditions)
      ? []
      : ["module-resolution-conditions-changed"];
    const retainedGaps = state.environment.gaps.filter(
      (gap) => gap !== "native-executable-final-capture-pending",
    );

    return captureTypingInputEnvironmentOwned(
      state.project,
      state.snapshotId,
      state.root,
      state.options,
      state.checkingInputs,
      state.host,
      state.environment.nativeExecutableIdentity,
      currentConditions,
      [...retainedGaps, ...conditionGaps],
      bothOwnersIntact,
      state.routeCheckingMode,
    );
  };

  let browserEnvironment = browserState.environment;
  let nativeEnvironment = nativeState.environment;
  let completed = false;
  let browserIntact = false;
  let nativeIntact = false;

  try {
    browserEnvironment = await captureFinal(browserState);
    nativeEnvironment = await captureFinal(nativeState);

    const finalBrowserSelection = createFinalNativeExecutableCapture(
      browserState.nativeExecutableSelection,
      captureNativeExecutableSelection(),
    );
    const finalNativeSelection = createFinalNativeExecutableCapture(
      nativeState.nativeExecutableSelection,
      captureNativeExecutableSelection(),
    );
    const finalBrowserConditions = browserState.resolver
      ? Object.freeze([...browserState.resolver.activeConditions])
      : undefined;
    const finalNativeConditions = nativeState.resolver
      ? Object.freeze([...nativeState.resolver.activeConditions])
      : undefined;

    browserEnvironment = refreshFinalEnvironment(
      browserSession,
      browserState,
      browserEnvironment,
      finalBrowserSelection,
      finalBrowserConditions,
    );
    nativeEnvironment = refreshFinalEnvironment(
      nativeSession,
      nativeState,
      nativeEnvironment,
      finalNativeSelection,
      finalNativeConditions,
    );

    if (
      finalBrowserSelection.initial &&
      finalNativeSelection.initial &&
      finalBrowserSelection.final &&
      finalNativeSelection.final &&
      !sameExecutableIdentity(finalBrowserSelection.final, finalNativeSelection.final)
    ) {
      browserEnvironment = addTypingEnvironmentGaps(browserEnvironment, [
        "native-executable-identities-differ-between-sessions",
      ]);
      nativeEnvironment = addTypingEnvironmentGaps(nativeEnvironment, [
        "native-executable-identities-differ-between-sessions",
      ]);
    }

    browserIntact = checkingSessionTypingOwnerIntact(browserSession, browserState);
    nativeIntact = checkingSessionTypingOwnerIntact(nativeSession, nativeState);
    completed = true;
  } catch {
    browserEnvironment = failedPairedTypingInputCapture(browserState);
    nativeEnvironment = failedPairedTypingInputCapture(nativeState);

    browserIntact = checkingSessionTypingOwnerIntact(browserSession, browserState);
    nativeIntact = checkingSessionTypingOwnerIntact(nativeSession, nativeState);
  } finally {
    browserState.host.close();
    nativeState.host.close();
  }

  browserEnvironment = refreshClosedHostEnvironment(browserEnvironment, browserState.host);
  nativeEnvironment = refreshClosedHostEnvironment(nativeEnvironment, nativeState.host);

  if (completed && browserIntact)
    updateFinalCheckingSessionTypingState(browserSession, browserState, browserEnvironment);
  else if (!completed && browserIntact)
    updateCheckingSessionTypingEnvironment(browserSession, browserState, browserEnvironment);

  if (completed && nativeIntact)
    updateFinalCheckingSessionTypingState(nativeSession, nativeState, nativeEnvironment);
  else if (!completed && nativeIntact)
    updateCheckingSessionTypingEnvironment(nativeSession, nativeState, nativeEnvironment);
}

/**
 * @internal Finish one live checking session's input and native-executable observations.
 * @param session The exact active session whose source-specific producer will run next.
 * @returns A promise that resolves after current inputs and the native executable are re-read.
 * The host recorder stays open so the next same-session producer remains observable.
 * The native child image remains an explicit gap because this session does not observe a process.
 */
export async function finalizeCheckingSessionTypingInputCapture(
  session: CheckingSession | undefined,
): Promise<void> {
  if (!session) return;

  const state = sessionTypingState.get(session);

  if (!state || !checkingSessionTypingOwnerIntact(session, state)) return;

  const ownsSession = (): boolean => checkingSessionTypingOwnerIntact(session, state);
  const initialConditions = state.resolver
    ? Object.freeze([...state.resolver.activeConditions])
    : undefined;
  const conditionGaps = sameStringList(state.resolutionConditions, initialConditions)
    ? []
    : ["module-resolution-conditions-changed"];
  const retainedGaps = state.environment.gaps.filter(
    (gap) => gap !== "native-executable-final-capture-pending",
  );
  let environment = state.environment;
  let completed = false;

  try {
    environment = await captureTypingInputEnvironmentOwned(
      state.project,
      state.snapshotId,
      state.root,
      state.options,
      state.checkingInputs,
      state.host,
      state.environment.nativeExecutableIdentity,
      initialConditions,
      [...retainedGaps, ...conditionGaps],
      ownsSession,
      state.routeCheckingMode,
    );

    const finalSelection = createFinalNativeExecutableCapture(
      state.nativeExecutableSelection,
      captureNativeExecutableSelection(),
    );
    const finalConditions = state.resolver
      ? Object.freeze([...state.resolver.activeConditions])
      : undefined;

    environment = refreshFinalEnvironment(
      session,
      state,
      environment,
      finalSelection,
      finalConditions,
    );
    completed = ownsSession();

    if (!completed)
      environment = addTypingEnvironmentGaps(environment, ["final-input-owner-changed"]);
  } catch {
    environment = addTypingEnvironmentGaps(state.environment, [
      "final-input-capture-unavailable",
      "native-executable-final-recheck-unavailable",
    ]);
  }

  if (ownsSession()) {
    if (completed) updateFinalCheckingSessionTypingState(session, state, environment);
    else updateCheckingSessionTypingEnvironment(session, state, environment);
  }
}

function createFinalNativeExecutableCapture(
  initial: NativeExecutableSelection,
  final: NativeExecutableSelection,
): NativeExecutableInputCapture {
  const gaps = new Set([...initial.gaps, ...final.gaps]);

  gaps.delete("native-executable-final-capture-pending");

  if (!initial.identity) gaps.add("native-executable-identity-unobserved");

  if (!final.identity) gaps.add("native-executable-final-recheck-unavailable");

  if (
    initial.identity &&
    final.identity &&
    !sameExecutableIdentity(initial.identity, final.identity)
  )
    gaps.add("native-executable-identity-changed");

  return Object.freeze({
    ...(initial.identity ? { initial: initial.identity } : {}),
    ...(final.identity ? { final: final.identity } : {}),
    gaps: Object.freeze([...gaps].sort()),
  });
}

export function sameExecutableIdentity(
  left: NativeExecutableIdentity,
  right: NativeExecutableIdentity,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sameStringList(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  return left === undefined || right === undefined
    ? left === right
    : left.length === right.length && left.every((value, index) => value === right[index]);
}

function refreshFinalEnvironment(
  session: CheckingSession,
  state: CheckingSessionTypingState,
  environment: TypingInputEnvironment,
  executableIdentity: NativeExecutableInputCapture,
  resolutionConditions: readonly string[] | undefined,
): TypingInputEnvironment {
  if (!checkingSessionTypingOwnerIntact(session, state))
    return addTypingEnvironmentGaps(environment, ["paired-final-owner-changed"]);

  const result = session.result;
  const currentHost = state.host.snapshot();
  const gaps = new Set(environment.gaps);

  gaps.delete("native-executable-final-capture-pending");

  for (const gap of executableIdentity.gaps) gaps.add(gap);

  if (!sameCapturedInputValues(environment.checkingInputs, result.checkingInputs)) {
    gaps.add("paired-final-observations-changed-after-program-capture");
  }

  if (!sameHostObservationSnapshot(environment.host, currentHost)) {
    gaps.add("paired-final-observations-changed-after-program-capture");
  }

  if (!sameStringList(state.resolutionConditions, resolutionConditions))
    gaps.add("module-resolution-conditions-changed");

  if (state.checkingInputs.hasConflicts) gaps.add("filesystem-observation-conflict");

  if (state.checkingInputs.hasIncompleteObservations)
    gaps.add("filesystem-positive-file-read-unavailable");

  if (currentHost.delegated) gaps.add("native-filesystem-fallback");

  if (currentHost.lateObservation) gaps.add("late-filesystem-observation");

  const capturedInputs = result.checkingInputs.map(({ filename, source, digest }) =>
    Object.freeze({
      filename,
      source,
      digest,
      digestMatchesSource: digest === sourceDigest(source),
    }),
  );

  if (capturedInputs.some((input) => !input.digestMatchesSource))
    gaps.add("checking-input-digest-mismatch");

  if (!sameFixedProgramEnvironment(state.environment, environment))
    gaps.add("final-program-options-roots-or-prior-source-changed");

  const sourceFiles = mergeFinalProgramSources(state.environment, environment, gaps);

  return Object.freeze({
    ...environment,
    checkingInputs: Object.freeze(capturedInputs),
    resolutionConditions: resolutionConditions
      ? Object.freeze([...resolutionConditions])
      : undefined,
    sourceFiles,
    host: currentHost,
    nativeExecutableIdentity: executableIdentity,
    gaps: Object.freeze([...gaps].sort()),
  });
}

/** @internal Final input and recorder check after both role-specific resolver rechecks. */
export function ownsFinalBindingInputs(
  session: CheckingSession,
  project: Project,
  environment: TypingInputEnvironment,
  rows: ProjectCheckingResult["checkingInputs"],
): boolean {
  const state = sessionTypingState.get(session);

  return (
    state !== undefined &&
    !state.isDisposed() &&
    state.project === project &&
    state.environment === environment &&
    state.checkingInputs.ownsCaptured(rows) &&
    state.host.ownsClosedObservations(environment.host.observations)
  );
}

function refreshClosedHostEnvironment(
  environment: TypingInputEnvironment,
  host: TypingHostObservationRecorder,
): TypingInputEnvironment {
  const currentHost = host.snapshot();
  const gaps = new Set(environment.gaps);

  if (currentHost.delegated) gaps.add("native-filesystem-fallback");
  if (currentHost.lateObservation) gaps.add("late-filesystem-observation");

  return Object.freeze({
    ...environment,
    host: currentHost,
    gaps: Object.freeze([...gaps].sort()),
  });
}

function addTypingEnvironmentGaps(
  environment: TypingInputEnvironment,
  added: readonly string[],
): TypingInputEnvironment {
  return Object.freeze({
    ...environment,
    gaps: Object.freeze([...new Set([...environment.gaps, ...added])].sort()),
  });
}

function failedPairedTypingInputCapture(state: CheckingSessionTypingState): TypingInputEnvironment {
  const gaps = new Set(state.environment.gaps);
  const executableGaps = new Set(state.environment.nativeExecutableIdentity.gaps);

  gaps.delete("native-executable-final-capture-pending");
  executableGaps.delete("native-executable-final-capture-pending");
  gaps.add("paired-final-capture-unavailable");
  gaps.add("native-executable-final-recheck-unavailable");
  executableGaps.add("native-executable-final-recheck-unavailable");

  return Object.freeze({
    ...state.environment,
    nativeExecutableIdentity: Object.freeze({
      ...(state.nativeExecutableSelection.identity
        ? { initial: state.nativeExecutableSelection.identity }
        : {}),
      gaps: Object.freeze([...executableGaps].sort()),
    }),
    gaps: Object.freeze([...gaps].sort()),
  });
}

function sameCapturedInputValues(
  left: readonly { readonly filename: string; readonly source: string; readonly digest: string }[],
  right: readonly CapturedCheckingInput[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (input, index) =>
        input.filename === right[index]?.filename &&
        input.source === right[index]?.source &&
        input.digest === right[index]?.digest,
    )
  );
}

function sameHostObservationSnapshot(
  left: TypingInputEnvironment["host"],
  right: TypingInputEnvironment["host"],
): boolean {
  return (
    JSON.stringify(canonicalCaptureValue(left)) === JSON.stringify(canonicalCaptureValue(right))
  );
}

function sameFixedProgramEnvironment(
  initial: TypingInputEnvironment,
  final: TypingInputEnvironment,
): boolean {
  return (
    JSON.stringify(canonicalCaptureValue(initial.projectInputs)) ===
      JSON.stringify(canonicalCaptureValue(final.projectInputs)) &&
    JSON.stringify(canonicalCaptureValue(initial.rootFiles)) ===
      JSON.stringify(canonicalCaptureValue(final.rootFiles)) &&
    JSON.stringify(canonicalCaptureValue(initial.projectCompilerOptions)) ===
      JSON.stringify(canonicalCaptureValue(final.projectCompilerOptions)) &&
    JSON.stringify(canonicalCaptureValue(initial.programCompilerOptions)) ===
      JSON.stringify(canonicalCaptureValue(final.programCompilerOptions))
  );
}

function mergeFinalProgramSources(
  initial: TypingInputEnvironment,
  final: TypingInputEnvironment,
  gaps: Set<string>,
): TypingInputEnvironment["sourceFiles"] {
  const finalByPath = new Map(
    final.sourceFiles.map((source) => [normalizePath(source.filename), source]),
  );

  for (const previous of initial.sourceFiles) {
    const current = finalByPath.get(normalizePath(previous.filename));

    if (
      !current ||
      current.source !== previous.source ||
      current.digest !== previous.digest ||
      JSON.stringify(canonicalCaptureValue(current)) !==
        JSON.stringify(canonicalCaptureValue(previous))
    )
      gaps.add("final-program-prior-source-changed-or-missing");
  }

  return final.sourceFiles;
}

function updateFinalCheckingSessionTypingState(
  session: CheckingSession,
  state: CheckingSessionTypingState,
  environment: TypingInputEnvironment,
): void {
  if (!checkingSessionTypingOwnerIntact(session, state)) return;

  const result = session.result;

  sessionTypingState.set(
    session,
    Object.freeze({
      ...state,
      environment,
      baselineCheckingFingerprint: fingerprintCheckingResult(result),
    }),
  );
}

function updateCheckingSessionTypingEnvironment(
  session: CheckingSession,
  state: CheckingSessionTypingState,
  environment: TypingInputEnvironment,
): void {
  if (!checkingSessionTypingOwnerIntact(session, state)) return;

  sessionTypingState.set(session, Object.freeze({ ...state, environment }));
}

/**
 * @internal Register the initial immutable inputs owned by one real checking session.
 * @param session Exact session whose public result getter is tied to the checking origin.
 * @param input Initial Project, source, input, resolver, and executable owners for that session.
 * @returns Nothing. The registration is omitted when the input source owner cannot be verified.
 */
export function registerCheckingSessionTypingState(
  session: CheckingSession,
  input: {
    readonly project: Project;
    readonly origin: CheckedSourceOrigin | undefined;
    readonly checkingInputs: CheckingInputSnapshot;
    readonly environment: TypingInputEnvironment;
    readonly snapshotId: number;
    readonly root: string;
    readonly options: ProjectCheckingOptions;
    readonly routeCheckingMode?: "request" | "static";
    readonly modules: readonly VirtualModule[];
    readonly views: readonly {
      readonly filename: string;
      readonly nativeFilename: string;
      readonly source: string;
    }[];
    readonly analyses: ReadonlyMap<string, ModuleAnalysis>;
    readonly baseline: ProjectCheckingResult;
    readonly host: TypingHostObservationRecorder;
    readonly isDisposed: () => boolean;
    readonly resolver: ModuleResolver | undefined;
    readonly resolutionConditions: readonly string[] | undefined;
    readonly nativeExecutableSelection: NativeExecutableSelection;
  },
): void {
  try {
    registerCheckingSessionTypingStateUnchecked(session, input);
  } catch {
    sessionTypingState.delete(session);
  }
}

function registerCheckingSessionTypingStateUnchecked(
  session: CheckingSession,
  input: {
    readonly project: Project;
    readonly origin: CheckedSourceOrigin | undefined;
    readonly checkingInputs: CheckingInputSnapshot;
    readonly environment: TypingInputEnvironment;
    readonly snapshotId: number;
    readonly root: string;
    readonly options: ProjectCheckingOptions;
    readonly routeCheckingMode?: "request" | "static";
    readonly modules: readonly VirtualModule[];
    readonly views: readonly {
      readonly filename: string;
      readonly nativeFilename: string;
      readonly source: string;
    }[];
    readonly analyses: ReadonlyMap<string, ModuleAnalysis>;
    readonly baseline: ProjectCheckingResult;
    readonly host: TypingHostObservationRecorder;
    readonly isDisposed: () => boolean;
    readonly resolver: ModuleResolver | undefined;
    readonly resolutionConditions: readonly string[] | undefined;
    readonly nativeExecutableSelection: NativeExecutableSelection;
  },
): void {
  const modules = Object.freeze(
    input.modules.map(({ filename, source }) => Object.freeze({ filename, source })),
  );
  const views = Object.freeze(
    input.views.map(({ filename, nativeFilename, source }) =>
      Object.freeze({ filename, nativeFilename, source }),
    ),
  );
  const analysisEntries = Object.freeze(
    [...input.analyses].map(([filename, analysis]) =>
      Object.freeze({
        filename,
        analysis,
        result: analysis.result,
        componentProps: analysis.componentProps,
        normalized: analysis.normalized,
        operationCalls: analysis.operationCalls,
        mapOffset: analysis.mapOffset,
        fingerprint: moduleAnalysisFingerprint(analysis),
      }),
    ),
  );
  const resultGetter = Object.getOwnPropertyDescriptor(session, "result")?.get;
  const baselineOrigin = checkedSourceOrigin(session, input.baseline);

  if (
    !resultGetter ||
    baselineOrigin !== input.origin ||
    session.project !== input.project ||
    session.analyses !== input.analyses ||
    (input.origin
      ? input.origin.session !== session ||
        input.origin.project !== input.project ||
        input.origin.inputSnapshot !== input.checkingInputs ||
        !input.origin.isActive()
      : !isCurrentCheckingFailure(session, input.baseline, input.checkingInputs)) ||
    !input.checkingInputs.ownsCaptured(input.baseline.checkingInputs)
  )
    return;

  const state = {
    project: input.project,
    checkingInputs: input.checkingInputs,
    environment: input.environment,
    snapshotId: input.snapshotId,
    root: input.root,
    options: input.options,
    routeCheckingMode: input.routeCheckingMode,
    staticProjectPolicy: input.environment.projectInputs.staticProjectPolicy,
    modules,
    views,
    analyses: input.analyses,
    resultGetter,
    isDisposed: input.isDisposed,
    analysisEntries,
    baselineCheckingFingerprint: fingerprintCheckingResult(input.baseline),
    baselineCheckingInputs: input.baseline.checkingInputs,
    baselineSessionResultFingerprint: fingerprintCheckingResultWithoutInputs(input.baseline),
    baselineHasErrors: input.baseline.diagnostics.some((item) => item.severity === "error"),
    host: input.host,
    resolver: input.origin ? input.resolver : undefined,
    resolutionConditions: input.resolutionConditions
      ? Object.freeze([...input.resolutionConditions])
      : undefined,
    nativeExecutableSelection: Object.freeze({
      ...(input.nativeExecutableSelection.identity
        ? { identity: Object.freeze({ ...input.nativeExecutableSelection.identity }) }
        : {}),
      gaps: Object.freeze([...input.nativeExecutableSelection.gaps]),
    }),
  };

  if (input.origin) {
    sessionTypingState.set(session, Object.freeze({ ...state, origin: input.origin }));
  } else if (state.baselineHasErrors) {
    failedTypingState.set(session, Object.freeze({ ...state, origin: undefined }));
  }
}

/** @internal Snapshot actual prepared options before emission for one checking cohort. */
export function captureProjectTypingEvidenceModuleOption(
  filename: string,
  options: CompileOptions,
  resolver: ModuleResolver | undefined,
): DeferredEmissionModuleOptions {
  const capture = Object.freeze({
    filename,
    options,
    resolver,
    policy: snapshotStaticProjectPolicy(options),
  });

  nativeMarkupModuleOptionSnapshots.set(
    capture,
    readNativeMarkupModuleOptionSnapshot(filename, options),
  );
  return capture;
}

/** @internal Report whether this exact session has authentic compiler capture state. */
export function hasProjectTypingEvidenceCapture(session: CheckingSession): boolean {
  return sessionTypingState.has(session);
}

/**
 * @internal Retain a private browser binding capture from the exact live checking session.
 * @param session The active final checking session used by the browser build.
 * @param capture The opaque capture returned by the same session's browser binding producer.
 * @returns Whether the issued binding evidence and its original resolver population were retained.
 */
export async function retainBrowserModuleBindings(
  session: CheckingSession,
  capture: BrowserModuleBindingsCapture,
): Promise<boolean> {
  try {
    const state = sessionTypingState.get(session);

    if (
      !state ||
      state.browserModuleBindings ||
      !isCheckingSessionActive(session) ||
      !checkingSessionTypingOwnerIntact(session, state)
    )
      return false;

    const read = await readIssuedBrowserModuleBindings(session, capture);

    if (
      read.kind !== "complete" ||
      sessionTypingState.get(session) !== state ||
      !isCheckingSessionActive(session) ||
      !checkingSessionTypingOwnerIntact(session, state)
    )
      return false;

    const resolver = checkedSessionModuleResolver(session);
    const externalResolverWasSupplied = state.options.resolution === resolver;
    const completeness = read.evidence.bindingCompleteness;

    if (
      !resolver ||
      resolver !== state.resolver ||
      !state.resolutionConditions ||
      !resolver.activeConditions.includes("browser") ||
      !sameBrowserStrings(resolver.activeConditions, state.resolutionConditions) ||
      read.evidence.target !== "browser" ||
      read.evidence.session.projectId !== state.environment.projectId ||
      read.evidence.session.snapshotId !== state.snapshotId ||
      read.evidence.liveTyping.environment?.snapshotId !== state.snapshotId ||
      read.evidence.liveTyping.environment.projectId !== state.environment.projectId ||
      read.evidence.proofScope !== "browser-module-bindings" ||
      completeness.scope !== "browser-module-bindings" ||
      completeness.session !== "same-session-current" ||
      completeness.typingInputs !== "same-owner-current" ||
      completeness.sdkExecutableInputs !== "initial-final-match" ||
      completeness.host !== "current-without-delegation-or-late-observation" ||
      completeness.program !== "complete-source-inventory" ||
      completeness.roots !== "complete-owned-population" ||
      completeness.requestsAndDeclarations !== "complete-binding-population" ||
      completeness.executableModules !== "complete-package-closure" ||
      completeness.resolver !== "complete-same-session-population" ||
      completeness.queryCapsules !== "not-captured" ||
      completeness.routeRoles !== "not-captured" ||
      completeness.styleRoles !== "not-captured" ||
      read.evidence.liveTyping.currentHost?.delegated ||
      read.evidence.liveTyping.currentHost?.lateObservation ||
      read.evidence.resolverAssociation.kind !== "session-registered" ||
      !sameBrowserStrings(
        read.evidence.resolverAssociation.effectiveConditions,
        state.resolutionConditions ?? [],
      ) ||
      (externalResolverWasSupplied
        ? read.evidence.resolverAssociation.origin !== "checking-options" ||
          read.evidence.resolverAssociation.externalOwnershipClosure !==
            "same-session-object-and-complete-population"
        : read.evidence.resolverAssociation.origin !== "checker-created") ||
      !browserModuleBindingsMatchEnvironment(read.evidence, state.environment)
    )
      return false;

    const resolution = snapshotBrowserCompilationResolution(resolver);
    const retained: RetainedBrowserModuleBindings = Object.freeze({
      capture,
      evidence: read.evidence,
      evidenceFingerprint: sourceDigest(JSON.stringify(canonicalCaptureValue(read.evidence))),
      resolver,
      resolution,
    });

    if (
      !sameBrowserStrings(resolution.conditions, state.resolutionConditions) ||
      !sameBrowserBindingsResolver(read.evidence, resolution) ||
      !browserModuleBindingObservationsMatch(read.evidence, state.environment, resolution, resolver)
    )
      return false;

    sessionTypingState.set(session, Object.freeze({ ...state, browserModuleBindings: retained }));

    return true;
  } catch {
    return false;
  }
}

export function sealProjectTypingEvidence(
  session: CheckingSession,
  checkingAtEmission: ProjectCheckingResult,
  compilation: ProjectCompilation,
  moduleOptions: readonly DeferredEmissionModuleOptions[],
): void {
  try {
    sealProjectTypingEvidenceUnchecked(session, checkingAtEmission, compilation, moduleOptions);
  } catch {
    sessionTypingState.delete(session);
  }
}

/** @internal Retain one exact deferred emission until Tooling finishes its permitted projections. */
export function deferProjectTypingEvidenceCapture(
  session: CheckingSession,
  checking: ProjectCheckingResult,
  compilation: ProjectCompilation,
  moduleOptions: readonly DeferredEmissionModuleOptions[],
  managedResolution?: ModuleResolver,
): DeferredProjectTypingEvidence | undefined {
  try {
    const state = sessionTypingState.get(session);

    if (
      !state ||
      state.isDisposed() ||
      sessionTypingState.get(session) !== state ||
      deferredProjectTypingEvidenceByCompilation.has(compilation) ||
      !checkingSessionTypingOwnerIntact(session, state) ||
      checkedSourceOrigin(session, checking) !== state.origin ||
      checking.snapshotId !== state.snapshotId ||
      !state.checkingInputs.ownsCaptured(checking.checkingInputs) ||
      !hasBaselineCheckingInputs(state, checking.checkingInputs) ||
      fingerprintCheckingResult(checking) !== state.baselineCheckingFingerprint ||
      compilation.modules.size !== moduleOptions.length ||
      !sameOwnKeys(
        [...compilation.modules.keys()],
        moduleOptions.map(({ filename }) => filename),
      )
    )
      return undefined;

    const handle = Object.freeze({}) as DeferredProjectTypingEvidence;
    const moduleOutputs = Object.freeze(
      [...compilation.modules].map(([filename, result]) =>
        Object.freeze({
          filename,
          keys: Object.freeze(Reflect.ownKeys(result)),
          result,
          fingerprint: compileResultFingerprint(result),
          diagnosticsFingerprint: sourceDigest(
            JSON.stringify(canonicalCaptureValue(result.diagnostics)),
          ),
        }),
      ),
    );
    const deferred: DeferredProjectTypingEvidenceState = {
      ...(managedResolution ? { managedResolution } : {}),
      handle,
      session,
      sessionState: state,
      checking,
      compilation,
      compilationKeys: Object.freeze(Reflect.ownKeys(compilation)),
      compilationChecking: compilation.checking,
      checkingKeys: Object.freeze(Reflect.ownKeys(compilation.checking)),
      checkingFingerprint: fingerprintCheckingResult(compilation.checking),
      modules: compilation.modules,
      moduleOutputs,
      moduleOptions,
      consumed: false,
    };

    deferredProjectTypingEvidenceByCompilation.set(compilation, deferred);
    deferredProjectTypingEvidenceHandles.set(handle, deferred);

    return handle;
  } catch {
    return undefined;
  }
}

/** @internal Read the one-shot finalizer for the exact compilation returned by a deferred emission. */
export function deferredProjectTypingEvidence(
  compilation: ProjectCompilation,
): DeferredProjectTypingEvidence | undefined {
  const deferred = deferredProjectTypingEvidenceByCompilation.get(compilation);

  return deferred && !deferred.consumed ? deferred.handle : undefined;
}

/** @internal Seal one deferred emission and its previously validated Tooling projection exactly once. */
export function finalizeDeferredProjectTypingEvidence(
  handle: DeferredProjectTypingEvidence,
  mapped: ProjectCompilation,
): boolean {
  const deferred = deferredProjectTypingEvidenceHandles.get(handle);

  if (!deferred || deferred.consumed) return false;

  deferred.consumed = true;

  try {
    if (
      deferredProjectTypingEvidenceHandles.get(handle) !== deferred ||
      deferredProjectTypingEvidenceByCompilation.get(deferred.compilation) !== deferred ||
      deferred.mapped !== mapped ||
      !deferredProjectTypingEvidenceIntact(deferred) ||
      !isAllowedToolingProjection(deferred.compilation, mapped)
    )
      return false;

    sealProjectTypingEvidence(
      deferred.session,
      deferred.checking,
      deferred.compilation,
      deferred.moduleOptions,
    );

    if (!issuedProjectTypingEvidence(deferred.compilation)) return false;

    if (!registerMappedProjectCompilation(deferred.compilation, mapped)) return false;

    const { managedResolution, moduleOptions, sessionState } = deferred;
    const original = sessionState.resolver;
    const attempt = moduleOptions[0]?.options.assetAttemptId;

    if (
      original &&
      managedResolution &&
      managedResolution !== original &&
      managedResolution.mode === "development" &&
      original.mode === "development" &&
      ModuleResolver.prototype.preservesGeneratedForkOf.call(managedResolution, original) &&
      attempt &&
      moduleOptions.every(
        ({ options, resolver }) =>
          options.browserTarget === true &&
          options.assetAttemptId === attempt &&
          resolver === original,
      )
    )
      managedEmissionResolvers.set(deferred.compilation, managedResolution);

    return true;
  } catch {
    return false;
  }
}

function deferredProjectTypingEvidenceIntact(
  deferred: DeferredProjectTypingEvidenceState,
): boolean {
  const { compilation } = deferred;

  if (
    deferredProjectTypingEvidenceHandles.get(deferred.handle) !== deferred ||
    deferredProjectTypingEvidenceByCompilation.get(compilation) !== deferred ||
    sessionTypingState.get(deferred.session) !== deferred.sessionState ||
    deferred.sessionState.isDisposed() ||
    !checkingSessionTypingOwnerIntact(deferred.session, deferred.sessionState) ||
    deferred.checking.snapshotId !== deferred.sessionState.snapshotId ||
    checkedSourceOrigin(deferred.session, deferred.checking) !== deferred.sessionState.origin ||
    !deferred.sessionState.checkingInputs.ownsCaptured(deferred.checking.checkingInputs) ||
    !hasBaselineCheckingInputs(deferred.sessionState, deferred.checking.checkingInputs) ||
    fingerprintCheckingResult(deferred.checking) !==
      deferred.sessionState.baselineCheckingFingerprint ||
    !sameOwnKeys(Reflect.ownKeys(compilation), deferred.compilationKeys) ||
    compilation.checking !== deferred.compilationChecking ||
    !sameOwnKeys(Reflect.ownKeys(compilation.checking), deferred.checkingKeys) ||
    compilation.modules !== deferred.modules ||
    fingerprintCheckingResult(compilation.checking) !== deferred.checkingFingerprint ||
    compilation.modules.size !== deferred.moduleOutputs.length ||
    // Declaration-only inputs remain checked but have no executable emission options.
    !nativeMarkupModuleOptionsMatch(
      deferred.sessionState.analysisEntries,
      compilation,
      deferred.moduleOptions,
    )
  )
    return false;

  if (
    !sameOwnKeys(
      [...compilation.modules.keys()],
      deferred.moduleOutputs.map(({ filename }) => filename),
    )
  )
    return false;

  return deferred.moduleOutputs.every(
    ({ filename, result, keys, fingerprint, diagnosticsFingerprint }) => {
      const current = compilation.modules.get(filename);

      return Boolean(
        current === result &&
        sameOwnKeys(Reflect.ownKeys(current), keys) &&
        compileResultFingerprint(current) === fingerprint &&
        sourceDigest(JSON.stringify(canonicalCaptureValue(current.diagnostics))) ===
          diagnosticsFingerprint,
      );
    },
  );
}

function sealProjectTypingEvidenceUnchecked(
  session: CheckingSession,
  checkingAtEmission: ProjectCheckingResult,
  compilation: ProjectCompilation,
  moduleOptions: readonly DeferredEmissionModuleOptions[],
): void {
  const state = sessionTypingState.get(session) ?? failedTypingState.get(session);

  if (!state) return;
  failedTypingState.delete(session);

  state.host.close();

  const currentHost = state.host.snapshot();

  if (
    currentHost.lateObservation ||
    state.checkingInputs.hasConflicts ||
    state.checkingInputs.hasIncompleteObservations ||
    !sameHostObservationSnapshot(state.environment.host, currentHost)
  ) {
    sessionTypingState.delete(session);
    return;
  }

  if (
    session.project !== state.project ||
    Object.getOwnPropertyDescriptor(session, "result")?.get !== state.resultGetter ||
    state.isDisposed() ||
    !currentProjectSettingsMatch(state)
  ) {
    sessionTypingState.delete(session);
    return;
  }

  const analysesMatch =
    state.analyses === session.analyses &&
    state.analysisEntries.length === session.analyses.size &&
    state.analysisEntries.every(
      ({
        filename,
        analysis,
        result,
        componentProps,
        normalized,
        operationCalls,
        mapOffset,
        fingerprint,
      }) =>
        session.analyses.get(filename) === analysis &&
        analysis.result === result &&
        analysis.componentProps === componentProps &&
        analysis.normalized === normalized &&
        analysis.operationCalls === operationCalls &&
        analysis.mapOffset === mapOffset &&
        moduleAnalysisFingerprint(analysis) === fingerprint,
    );
  const checkingMatches =
    checkingAtEmission.snapshotId === state.snapshotId &&
    fingerprintCheckingResult(checkingAtEmission) === state.baselineCheckingFingerprint;
  const modulePopulationMatches =
    compilation.modules.size === state.analysisEntries.length &&
    sameOwnKeys(
      [...compilation.modules.keys()],
      state.analysisEntries.map((entry) => entry.filename),
    );

  // An erroneous check may seal its own diagnostics once, never output, bindings or query results.
  if (
    !state.origin &&
    (!state.baselineHasErrors ||
      !checkingMatches ||
      !analysesMatch ||
      checkingAtEmission !== compilation.checking ||
      compilation.modules.size !== 0 ||
      moduleOptions.length !== 0 ||
      !isCurrentCheckingFailure(session, checkingAtEmission, state.checkingInputs))
  )
    return;

  const cohortMatches =
    !state.baselineHasErrors && checkingMatches && analysesMatch && modulePopulationMatches;
  const nativeMarkupCaptures: SealedNativeMarkupContextCapture[] = [];
  const viewsByFilename = new Map<string, CheckingSessionTypingState["views"][number]>();
  const nativeFilenameCounts = new Map<string, number>();
  const nativeSources = new Map<string, CapturedTypingSourceFile>();

  for (const view of state.views) {
    const key = normalizePath(view.nativeFilename);

    if (!viewsByFilename.has(view.filename)) viewsByFilename.set(view.filename, view);

    nativeFilenameCounts.set(key, (nativeFilenameCounts.get(key) ?? 0) + 1);
  }

  for (const file of state.environment.sourceFiles) {
    const key = normalizePath(file.filename);

    if (nativeFilenameCounts.has(key) && !nativeSources.has(key)) nativeSources.set(key, file);
  }

  const modules = state.modules.map((module) => {
    const analysis = session.analyses.get(module.filename);
    const emitted = compilation.modules.get(module.filename);
    const view = viewsByFilename.get(module.filename);
    const sourceDigest_ = sourceDigest(module.source);
    const normalizedNativeFilename = view ? normalizePath(view.nativeFilename) : "";
    const nativeSource = nativeSources.get(normalizedNativeFilename);
    const sourceJoin = Boolean(
      analysis &&
      emitted &&
      view &&
      cohortMatches &&
      nativeSource &&
      nativeSource.source === view.source &&
      nativeFilenameCounts.get(normalizedNativeFilename) === 1,
    );
    const renderPlan = renderPlanIdentityJoin(
      module.filename,
      module.source,
      analysis,
      emitted,
      sourceJoin,
    );
    const nativeMarkupCapture = emitted?.renderPlan
      ? checkedNativeMarkupJoinForEmission(emitted.ir, emitted.renderPlan)
      : undefined;
    const checkedNativeMarkupContext = analysis
      ? checkedNativeMarkupContextForEmission(analysis, analysis, module.source)
      : undefined;
    const nativeMarkupContext = nativeMarkupCapture?.context ?? checkedNativeMarkupContext;

    if (
      sourceJoin &&
      analysis &&
      emitted?.renderPlan &&
      emitted.compatible &&
      renderPlan.state === "matched" &&
      nativeMarkupCapture &&
      nativeMarkupContext === nativeMarkupCapture.context &&
      isCurrentCheckedNativeMarkupContext(nativeMarkupContext) &&
      state.origin &&
      nativeMarkupContextMatchesModule(state, session, module, analysis, nativeMarkupContext) &&
      nativeMarkupContext.viewCapture.source === view?.source &&
      normalizePath(nativeMarkupContext.nativeFilename) === normalizedNativeFilename &&
      nativeMarkupCapture.module === emitted.ir &&
      nativeMarkupCapture.rendered.plan === emitted.renderPlan &&
      nativeMarkupCompatibleComponentsMatch(nativeMarkupCapture, emitted)
    )
      nativeMarkupCaptures.push(
        Object.freeze({
          kind: "compatible" as const,
          filename: module.filename,
          result: emitted,
          resultFingerprint: compileResultFingerprint(emitted),
          diagnosticsFingerprint: sourceDigest(
            JSON.stringify(canonicalCaptureValue(emitted.diagnostics)),
          ),
          sourceDigest: nativeMarkupContext.sourceDigest,
          viewDigest: sourceDigest(nativeMarkupContext.viewCapture.source),
          analysisFingerprint: nativeMarkupContext.analysisFingerprint,
          emissionFingerprint: nativeMarkupContext.emissionFingerprint,
          rowsFingerprint: nativeMarkupContext.rowsFingerprint,
          moduleFingerprint: nativeMarkupCapture.moduleFingerprint,
          renderPlanFingerprint: nativeMarkupCapture.renderPlanFingerprint,
          context: nativeMarkupContext,
          capture: nativeMarkupCapture,
        }),
      );
    else if (
      sourceJoin &&
      analysis &&
      emitted &&
      !emitted.compatible &&
      nativeMarkupContext &&
      isCurrentCheckedNativeMarkupContext(nativeMarkupContext) &&
      state.origin &&
      nativeMarkupContextMatchesModule(state, session, module, analysis, nativeMarkupContext) &&
      nativeMarkupContext.viewCapture.complete &&
      nativeMarkupContext.viewCapture.projections.length === 0 &&
      nativeMarkupContext.rows.length === 0 &&
      canonicalNativeMarkupSiteCount(analysis.result.ir) === 0
    )
      nativeMarkupCaptures.push(
        Object.freeze({
          kind: "absent" as const,
          filename: module.filename,
          result: emitted,
          resultFingerprint: compileResultFingerprint(emitted),
          diagnosticsFingerprint: sourceDigest(
            JSON.stringify(canonicalCaptureValue(emitted.diagnostics)),
          ),
          sourceDigest: nativeMarkupContext.sourceDigest,
          viewDigest: sourceDigest(nativeMarkupContext.viewCapture.source),
          analysisFingerprint: nativeMarkupContext.analysisFingerprint,
          emissionFingerprint: nativeMarkupContext.emissionFingerprint,
          rowsFingerprint: nativeMarkupContext.rowsFingerprint,
          context: nativeMarkupContext,
          analysis,
          canonicalIrDigest: digestCanonicalModule(analysis.result.ir),
        }),
      );

    const components = analysis
      ? componentEvidence(module.filename, analysis, emitted, sourceJoin, renderPlan)
      : Object.freeze([] as CheckedComponentTypingEvidence[]);
    const metadata = analysis?.componentProps
      ? {
          props: analysis.componentProps.byParameterStart,
          types: componentPropsTypeEvidence(analysis.componentProps),
          operations: analysis.operationCalls,
        }
      : (analysis?.operationCalls ?? null);

    return Object.freeze({
      filename: module.filename,
      nativeFilename: view?.nativeFilename ?? "",
      sourceJoin,
      checkingAnalysisAvailable: analysis !== undefined,
      emittedModuleAvailable: emitted !== undefined,
      sourceDigest: sourceDigest_,
      checkingViewDigest: view ? sourceDigest(view.source) : "",
      checkedSemanticHash: analysis?.result.semanticHash ?? "",
      checkedIrDigest: analysis ? digestCanonicalModule(analysis.result.ir) : "",
      checkedMetadataDigest: sourceDigest(JSON.stringify(canonicalCaptureValue(metadata))),
      emittedCodeDigest: emitted ? sourceDigest(emitted.code) : "",
      emittedSemanticHash: emitted?.semanticHash ?? "",
      emittedIrDigest: emitted ? digestCanonicalModule(emitted.ir) : "",
      renderPlanJoin: renderPlan.state,
      components,
    });
  });
  const allRenderPlansJoined =
    modules.length === state.modules.length &&
    modules.length > 0 &&
    modules.every((module) => module.renderPlanJoin === "matched");
  const allNativeMarkupContextsComplete =
    cohortMatches &&
    nativeMarkupModuleOptionsMatch(
      state.modules,
      compilation,
      moduleOptions,
      nativeMarkupCaptures,
    ) &&
    nativeMarkupCaptures.length === state.modules.length &&
    new Set(nativeMarkupCaptures.map((capture) => capture.filename)).size ===
      state.modules.length &&
    state.modules.every(
      (module, index) => nativeMarkupCaptures[index]?.filename === module.filename,
    ) &&
    nativeMarkupCaptures.every(
      (capture) =>
        capture.kind === "absent" ||
        capture.capture.analysis.facts.components.every(
          ({ nativeMarkup }) =>
            compareNativeMarkupEvidence(nativeMarkup, nativeMarkup).kind === "same",
        ),
    );
  const browserModuleBindings = state.origin
    ? retainedBrowserModuleBindingsForEmission(
        session,
        state,
        compilation,
        moduleOptions,
        currentHost,
      )
    : undefined;
  const allStateValuesComplete =
    cohortMatches &&
    compilation.modules.size > 0 &&
    [...compilation.modules.values()].every((emitted) => {
      const stateSites = compatibleStateSiteCapture(emitted);

      return stateSites?.complete === true && stateSites.stateValuesComplete;
    });
  const checkingHasErrors =
    state.baselineHasErrors ||
    compilation.checking.diagnostics.some((item) => item.severity === "error");
  const staticProjectPolicy = state.origin
    ? staticProjectPolicyForEmission(state, compilation, moduleOptions)
    : unprovedStaticProjectPolicy();
  const queryCapsuleCapture = state.origin
    ? captureTypingQueryCapsules(state, modules, analysesMatch, cohortMatches)
    : undefined;
  const evidence: SealedProjectTypingEvidence = Object.freeze({
    schema: 1,
    state: "sealed",
    snapshotId: state.snapshotId,
    captureState: "incomplete-capture",
    environment: state.environment,
    modules: Object.freeze(modules),
    ...(queryCapsuleCapture ? { queryCapsules: queryCapsuleCapture.evidence } : {}),
    certificates: Object.freeze([] as const),
    ...(browserModuleBindings ? { browserModuleBindings: browserModuleBindings.evidence } : {}),
    staticProjectPolicy,
    unavailableTypeLocations: Object.freeze([
      ...(allStateValuesComplete ? [] : ["state-value" as const]),
      ...(allNativeMarkupContextsComplete ? [] : ["native-markup-context" as const]),
      ...(browserModuleBindings ? [] : ["native-binding" as const]),
      "route-role-reference",
      ...(allRenderPlansJoined ? [] : ["render-plan-preservation" as const]),
    ] satisfies SealedProjectTypingEvidence["unavailableTypeLocations"]),
    checkingHasErrors,
    emissionHasErrors: [...compilation.modules.values()].some((result) =>
      result.diagnostics.some((item) => item.severity === "error"),
    ),
    checkingResultJoin: checkingMatches,
    analysisJoin: analysesMatch,
    modulePopulationJoin: modulePopulationMatches,
  });
  const moduleOutputs = Object.freeze(
    [...compilation.modules].map(([filename, result]) =>
      Object.freeze({
        filename,
        keys: Object.freeze(Reflect.ownKeys(result)),
        result,
        fingerprint: compileResultFingerprint(result),
        diagnosticsFingerprint: sourceDigest(
          JSON.stringify(canonicalCaptureValue(result.diagnostics)),
        ),
      }),
    ),
  );
  const sealedNativeMarkupCaptures = Object.freeze(nativeMarkupCaptures);

  compilationTypingBinding.set(compilation, {
    evidence,
    ...(browserModuleBindings ? { browserModuleBindings } : {}),
    ...(queryCapsuleCapture
      ? {
          queryCapsules: Object.freeze({
            evidence: queryCapsuleCapture.evidence,
            fingerprint: sourceDigest(
              JSON.stringify(canonicalCaptureValue(queryCapsuleCapture.evidence)),
            ),
            analyses: queryCapsuleCapture.analyses,
          }),
        }
      : {}),
    nativeMarkupCaptures: sealedNativeMarkupCaptures,
    resolver: state.resolver,
    resolutionConditions: state.resolutionConditions,
    moduleOptions,
    compilationKeys: Object.freeze(Reflect.ownKeys(compilation)),
    checkingKeys: Object.freeze(Reflect.ownKeys(compilation.checking)),
    checking: compilation.checking,
    modules: compilation.modules,
    moduleOutputs,
    checkingFingerprint: fingerprintCheckingResult(compilation.checking),
    host: state.host,
  });
  sessionTypingState.delete(session);
}

function retainedBrowserModuleBindingsForEmission(
  session: CheckingSession,
  state: CheckingSessionTypingState,
  compilation: ProjectCompilation,
  moduleOptions: readonly DeferredEmissionModuleOptions[],
  currentHost: ReturnType<TypingHostObservationRecorder["snapshot"]>,
): RetainedBrowserModuleBindings | undefined {
  const retained = state.browserModuleBindings;
  const resolver = checkedSessionModuleResolver(session);

  if (
    !retained ||
    !resolver ||
    resolver !== state.resolver ||
    resolver !== retained.resolver ||
    !isCheckingSessionActive(session) ||
    !checkingSessionTypingOwnerIntact(session, state) ||
    !sameBrowserStrings(resolver.activeConditions, state.resolutionConditions ?? []) ||
    !moduleOptions.every(
      ({ options, resolver: moduleResolver }) =>
        options.browserTarget === true && moduleResolver === resolver,
    ) ||
    moduleOptions.length !== compilation.modules.size ||
    !sameOwnKeys(
      [...compilation.modules.keys()],
      moduleOptions.map(({ filename }) => filename),
    ) ||
    sourceDigest(JSON.stringify(canonicalCaptureValue(retained.evidence))) !==
      retained.evidenceFingerprint ||
    !browserModuleBindingsCompletenessIntact(retained.evidence) ||
    !browserModuleBindingsMatchEnvironment(retained.evidence, state.environment) ||
    !sameBrowserBindingsResolver(retained.evidence, retained.resolution) ||
    !browserModuleBindingObservationsMatch(
      retained.evidence,
      state.environment,
      retained.resolution,
      resolver,
    ) ||
    !retained.evidence.liveTyping.currentHost ||
    !sameHostObservationSnapshot(retained.evidence.liveTyping.currentHost, currentHost)
  )
    return undefined;

  const first = snapshotBrowserCompilationResolution(resolver);
  const current = snapshotBrowserCompilationResolution(resolver);

  if (
    !sameBrowserCompilationResolution(first, retained.resolution) ||
    !sameBrowserCompilationResolution(current, retained.resolution) ||
    !browserBindingAnalysesMatch(retained.evidence, state)
  )
    return undefined;

  return retained;
}

function browserModuleBindingsCompletenessIntact(evidence: BrowserModuleBindingsEvidence): boolean {
  const completeness = evidence.bindingCompleteness;

  return (
    evidence.proofScope === "browser-module-bindings" &&
    completeness.scope === "browser-module-bindings" &&
    completeness.session === "same-session-current" &&
    completeness.typingInputs === "same-owner-current" &&
    completeness.sdkExecutableInputs === "initial-final-match" &&
    completeness.host === "current-without-delegation-or-late-observation" &&
    completeness.program === "complete-source-inventory" &&
    completeness.roots === "complete-owned-population" &&
    completeness.requestsAndDeclarations === "complete-binding-population" &&
    completeness.executableModules === "complete-package-closure" &&
    completeness.resolver === "complete-same-session-population" &&
    completeness.queryCapsules === "not-captured" &&
    completeness.routeRoles === "not-captured" &&
    completeness.styleRoles === "not-captured"
  );
}

function browserBindingAnalysesMatch(
  evidence: BrowserModuleBindingsEvidence,
  state: CheckingSessionTypingState,
): boolean {
  const analyses = new Map(
    evidence.analyses.map((analysis) => [normalizePath(analysis.filename), analysis]),
  );

  if (
    analyses.size !== evidence.analyses.length ||
    evidence.analyses.filter((analysis) => analysis.kind === "analyzed").length !==
      state.analysisEntries.length
  )
    return false;

  return state.analysisEntries.every(({ filename, analysis, fingerprint }) => {
    const captured = analyses.get(normalizePath(filename));
    const source = state.modules.find(
      (module) => normalizePath(module.filename) === normalizePath(filename),
    );

    return Boolean(
      captured?.kind === "analyzed" &&
      source &&
      captured.sourceDigest === sourceDigest(source.source) &&
      captured.fingerprint === analysisFingerprint(analysis) &&
      fingerprint === moduleAnalysisFingerprint(analysis),
    );
  });
}

export function issuedProjectTypingEvidence(
  compilation: ProjectCompilation,
): SealedProjectTypingEvidence | undefined {
  try {
    return issuedProjectTypingEvidenceUnchecked(compilation);
  } catch {
    return undefined;
  }
}

/**
 * Read the current resolver-owned inputs for this exact authenticated browser compilation.
 * The returned snapshot describes decisions from the retained resolver; callers must still join
 * its rows to actual compiler Programs and final emitted output before using them as evidence.
 */
export function readBrowserCompilationResolution(
  compilation: ProjectCompilation,
  expectedResolver: ModuleResolver,
  expectedAttempt?: string,
): BrowserCompilationResolutionSnapshot | undefined {
  const result = inspectBrowserCompilationResolution(
    compilation,
    expectedResolver,
    expectedAttempt,
  );

  return typeof result === "string" ? undefined : result;
}

/** @internal Explain a refusal from the same read without rerunning resolver observations. */
export function inspectBrowserCompilationResolution(
  compilation: ProjectCompilation,
  expectedResolver: ModuleResolver,
  expectedAttempt?: string,
): BrowserCompilationResolutionSnapshot | string {
  try {
    const evidence = issuedProjectTypingEvidenceUnchecked(compilation);
    const binding = compilationTypingBinding.get(compilation);

    if (!binding) {
      const deferred = deferredProjectTypingEvidenceByCompilation.get(compilation);

      if (!deferred) return "unregistered emission";
      if (!deferred.mapped) return "missing mapped projection";

      return deferred.consumed ? "typing seal refused" : "pending typing seal";
    }

    if (!evidence) return "stale typing evidence";
    if (!binding.resolver) return "missing checking resolver";

    if (binding.resolver !== expectedResolver) {
      if (managedEmissionResolvers.get(compilation) !== expectedResolver)
        return "unregistered generated resolver";

      if (
        !ModuleResolver.prototype.preservesGeneratedForkOf.call(expectedResolver, binding.resolver)
      )
        return "generated resolver ancestry";
    }

    if (!binding.resolutionConditions?.includes("browser")) return "missing browser conditions";

    if (
      expectedAttempt !== undefined &&
      (!binding.moduleOptions.length ||
        binding.moduleOptions.some(({ options }) => options.assetAttemptId !== expectedAttempt))
    )
      return "different emission attempt";

    if (
      binding.moduleOptions.length !== compilation.modules.size ||
      !sameOwnKeys(
        [...compilation.modules.keys()],
        binding.moduleOptions.map(({ filename }) => filename),
      ) ||
      binding.moduleOptions.some(
        ({ options, resolver: moduleResolver }) =>
          options.browserTarget !== true || moduleResolver !== binding.resolver,
      )
    )
      return "browser module population";

    const first = snapshotBrowserCompilationResolution(expectedResolver);

    if (
      !sameBrowserStrings(first.conditions, binding.resolutionConditions) ||
      !sameBrowserStrings(first.conditions, expectedResolver.activeConditions)
    )
      return "browser condition drift";

    const current = snapshotBrowserCompilationResolution(expectedResolver);

    if (
      !sameBrowserCompilationResolution(first, current) ||
      issuedProjectTypingEvidenceUnchecked(compilation) !== evidence
    )
      return "unstable resolution or evidence";

    return current;
  } catch {
    return "resolution read failed";
  }
}

function snapshotBrowserCompilationResolution(
  resolver: ModuleResolver,
): BrowserCompilationResolutionSnapshot {
  const conditions = Object.freeze([...resolver.activeConditions]);
  const sources = Object.freeze(
    resolver.capturedSources.map((source) => {
      if (source.digest !== sourceDigest(source.source))
        throw new TypeError("Browser resolver source digest changed");

      return Object.freeze({ ...source });
    }),
  );
  const manifests = Object.freeze(
    resolver.capturedManifests.map((manifest) => {
      if (manifest.digest !== sourceDigest(manifest.source))
        throw new TypeError("Browser resolver manifest digest changed");

      return Object.freeze({ ...manifest });
    }),
  );
  const edges = Object.freeze(resolver.capturedEdges.map(copyModuleResolutionEdgeV2));
  const generatedAliasOrigins = Object.freeze(
    resolver.capturedGeneratedAliasOrigins.map((origin) => {
      if (origin.selectionKind === "framework-package")
        return Object.freeze({
          ...origin,
          normalRequestEdge: copyModuleResolutionEdgeV2(origin.normalRequestEdge),
          effectiveConditions: Object.freeze([...origin.effectiveConditions]),
          conditionPath: Object.freeze([...origin.conditionPath]),
        });

      return Object.freeze({
        ...origin,
        effectiveConditions: Object.freeze([...origin.effectiveConditions]),
        conditionPath: Object.freeze([...origin.conditionPath]),
      });
    }),
  );

  if (
    new Set(sources.map(({ filename }) => normalizePath(filename))).size !== sources.length ||
    new Set(manifests.map(({ filename }) => normalizePath(filename))).size !== manifests.length ||
    new Set(edges.map(({ from, specifier }) => `${normalizePath(from)}\u0000${specifier}`)).size !==
      edges.length ||
    new Set(generatedAliasOrigins.map(({ aliasSpecifier }) => aliasSpecifier)).size !==
      generatedAliasOrigins.length
  )
    throw new TypeError("Browser resolver capture contains duplicate identities");

  return Object.freeze({
    mode: resolver.mode,
    conditions,
    sources,
    manifests,
    edges,
    generatedAliasOrigins,
  });
}

function browserModuleBindingsMatchEnvironment(
  evidence: BrowserModuleBindingsEvidence,
  environment: TypingInputEnvironment,
): boolean {
  const sources = new Map(
    environment.sourceFiles.map((source) => [normalizePath(source.filename), source]),
  );

  if (
    sources.size !== environment.sourceFiles.length ||
    evidence.programPopulation.length !== sources.size ||
    new Set(evidence.programPopulation.map((source) => normalizePath(source.filename))).size !==
      evidence.programPopulation.length
  )
    return false;

  return evidence.programPopulation.every((source) => {
    const current = sources.get(normalizePath(source.filename));

    return Boolean(
      current &&
      source.sourceDigest === current.digest &&
      source.isDefaultLibrary === current.isDefaultLibrary &&
      source.isFromExternalLibrary === current.isFromExternalLibrary &&
      source.packageJsonType === current.packageJsonType &&
      source.packageJsonDirectory === current.packageJsonDirectory &&
      source.impliedNodeFormat === current.impliedNodeFormat,
    );
  });
}

function browserModuleBindingObservationsMatch(
  evidence: BrowserModuleBindingsEvidence,
  environment: TypingInputEnvironment,
  resolution: BrowserCompilationResolutionSnapshot,
  resolver: ModuleResolver,
): boolean {
  if (!browserExecutableModulesIntact(evidence, resolver)) return false;

  const executables = new Map(
    evidence.executableModules.map((source) => [normalizePath(source.filename), source]),
  );
  const sourceByPath = new Map(
    environment.sourceFiles.map((source) => [normalizePath(source.filename), source]),
  );
  const resolverSources = new Map(
    resolution.sources.map((source) => [normalizePath(source.filename), source]),
  );

  if (
    sourceByPath.size !== environment.sourceFiles.length ||
    executables.size !== evidence.executableModules.length ||
    resolverSources.size !== resolution.sources.length ||
    evidence.roots.some((root) => {
      if (
        root.owner === "unowned" ||
        root.owner === "ambiguous" ||
        !root.programFilename ||
        !root.programSourceDigest
      )
        return true;

      const programSource = sourceByPath.get(normalizePath(root.programFilename));

      return !programSource || programSource.digest !== root.programSourceDigest;
    })
  )
    return false;

  for (const request of evidence.requests) {
    const importer = sourceByPath.get(normalizePath(request.importer.filename));

    if (!importer || importer.digest !== request.importer.sourceDigest) return false;

    const { start, end } = request.request.checkedSpan;

    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end > importer.source.length ||
      sourceDigest(importer.source.slice(start, end)) !== request.request.textDigest
    )
      return false;

    if (
      request.edge &&
      !resolution.edges.some((edge) => sameModuleResolutionEdgeV2(edge, request.edge!))
    )
      return false;

    if (request.selectedSource) {
      const key = normalizePath(request.selectedSource.filename);
      const selected = sourceByPath.get(key) ?? executables.get(key);
      const resolved = resolverSources.get(key);

      if (
        !selected ||
        !resolved ||
        selected.digest !==
          (request.managedRoute?.programSourceDigest ?? request.selectedSource.digest) ||
        resolved.digest !== request.selectedSource.digest
      )
        return false;
    }

    if (request.managedRoute) {
      const route = request.managedRoute;
      const member = route.defaultExport;
      const key = normalizePath(route.programFilename);
      const actual = sourceByPath.get(key);
      const authored = resolverSources.get(key);

      if (
        !actual ||
        !authored ||
        !request.selectedSource ||
        request.edge?.outcome !== "resolved" ||
        normalizePath(request.selectedSource.filename) !== key ||
        sourceDigest(authored.source) !== request.selectedSource.digest ||
        request.edge.resolvedDigest !== request.selectedSource.digest ||
        actual.digest !== route.programSourceDigest ||
        member.sourceDigest !== actual.digest ||
        normalizePath(member.filename) !== key ||
        member.start < 0 ||
        member.end < member.start ||
        member.end > actual.source.length ||
        sourceDigest(actual.source.slice(member.start, member.end)) !== member.textDigest ||
        evidence.roots.filter(
          (root) =>
            root.owner === "checked-module" &&
            root.programFilename &&
            normalizePath(root.programFilename) === key &&
            root.programSourceDigest === actual.digest &&
            root.sourceDigest === request.selectedSource?.digest,
        ).length !== 1
      )
        return false;
    }

    for (const declaration of request.declarations) {
      const source = sourceByPath.get(normalizePath(declaration.filename));

      if (
        !source ||
        source.digest !== declaration.sourceDigest ||
        declaration.start < 0 ||
        declaration.end <= declaration.start ||
        declaration.end > source.source.length ||
        sourceDigest(source.source.slice(declaration.start, declaration.end)) !==
          declaration.textDigest
      )
        return false;
    }

    if (
      request.generatedAliasOrigin &&
      !resolution.generatedAliasOrigins.some((origin) =>
        sameBrowserCompilationResolution(
          { ...resolution, generatedAliasOrigins: [origin] },
          { ...resolution, generatedAliasOrigins: [request.generatedAliasOrigin!] },
        ),
      )
    )
      return false;
  }

  return true;
}

function sameBrowserBindingsResolver(
  evidence: BrowserModuleBindingsEvidence,
  current: BrowserCompilationResolutionSnapshot,
): boolean {
  const resolver = evidence.resolver;

  if (
    !resolver ||
    resolver.generatedAliasOrigins.state !== "captured" ||
    resolver.effectiveConditions.length !== current.conditions.length ||
    !resolver.effectiveConditions.every((value, index) => value === current.conditions[index])
  )
    return false;

  const observed: BrowserCompilationResolutionSnapshot = Object.freeze({
    mode: current.mode,
    conditions: Object.freeze([...resolver.effectiveConditions]),
    sources: resolver.sources,
    manifests: resolver.manifests,
    edges: resolver.edges,
    generatedAliasOrigins: resolver.generatedAliasOrigins.records,
  });

  return sameBrowserCompilationResolution(observed, current);
}

function sameBrowserCompilationResolution(
  left: BrowserCompilationResolutionSnapshot,
  right: BrowserCompilationResolutionSnapshot,
): boolean {
  return (
    left.mode === right.mode &&
    sameBrowserStrings(left.conditions, right.conditions) &&
    left.sources.length === right.sources.length &&
    left.sources.every((source, index) => {
      const other = right.sources[index];

      return (
        other !== undefined &&
        source.filename === other.filename &&
        source.source === other.source &&
        source.digest === other.digest
      );
    }) &&
    left.manifests.length === right.manifests.length &&
    left.manifests.every((manifest, index) => {
      const other = right.manifests[index];

      return (
        other !== undefined &&
        manifest.filename === other.filename &&
        manifest.source === other.source &&
        manifest.digest === other.digest &&
        manifest.packageName === other.packageName &&
        manifest.exportsPresent === other.exportsPresent &&
        manifest.importsPresent === other.importsPresent
      );
    }) &&
    left.edges.length === right.edges.length &&
    left.edges.every((edge, index) => {
      const other = right.edges[index];

      return other !== undefined && sameModuleResolutionEdgeV2(edge, other);
    }) &&
    left.generatedAliasOrigins.length === right.generatedAliasOrigins.length &&
    left.generatedAliasOrigins.every((origin, index) => {
      const other = right.generatedAliasOrigins[index];

      return (
        other !== undefined &&
        (origin.selectionKind === "framework-package"
          ? other.selectionKind === "framework-package" &&
            sameModuleResolutionEdgeV2(origin.normalRequestEdge, other.normalRequestEdge)
          : other.selectionKind !== "framework-package") &&
        origin.aliasSpecifier === other.aliasSpecifier &&
        origin.issuerFilename === other.issuerFilename &&
        origin.issuerSourceDigest === other.issuerSourceDigest &&
        origin.requestSpecifier === other.requestSpecifier &&
        origin.resolvedFilename === other.resolvedFilename &&
        origin.resolvedDigest === other.resolvedDigest &&
        sameBrowserStrings(origin.effectiveConditions, other.effectiveConditions) &&
        sameBrowserStrings(origin.conditionPath, other.conditionPath) &&
        origin.packageName === other.packageName &&
        origin.packageSubpath === other.packageSubpath &&
        origin.packageManifest === other.packageManifest &&
        origin.packageManifestDigest === other.packageManifestDigest
      );
    })
  );
}

function sameBrowserStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/**
 * @internal Read the sealed private JSX-context coverage for this exact emitted compilation.
 * A confirmed query can retain an unproved type. It remains unavailable for hot replacement.
 * @param compilation The final compilation whose private evidence binding must still be current.
 * @returns One source-bound record per checked module, including authenticated zero-site modules,
 * or undefined when any module, view, or emitted identity is missing or changed.
 */
export function issuedNativeMarkupContextEvidence(
  compilation: ProjectCompilation,
): readonly SealedNativeMarkupContextCapture[] | undefined {
  try {
    const evidence = issuedProjectTypingEvidenceUnchecked(compilation);
    const binding = compilationTypingBinding.get(compilation);

    if (
      !evidence ||
      !binding ||
      binding.evidence !== evidence ||
      !nativeMarkupModuleOptionsMatch(
        evidence.modules,
        compilation,
        binding.moduleOptions,
        binding.nativeMarkupCaptures,
      ) ||
      binding.nativeMarkupCaptures.length !== evidence.modules.length ||
      !evidence.modules.every(
        (module, index) => binding.nativeMarkupCaptures[index]?.filename === module.filename,
      )
    )
      return undefined;

    for (const capture of binding.nativeMarkupCaptures) {
      const result = compilation.modules.get(capture.filename);

      if (
        !result ||
        result !== capture.result ||
        compileResultFingerprint(result) !== capture.resultFingerprint ||
        sourceDigest(JSON.stringify(canonicalCaptureValue(result.diagnostics))) !==
          capture.diagnosticsFingerprint ||
        capture.sourceDigest !== capture.context.sourceDigest ||
        capture.viewDigest !== sourceDigest(capture.context.viewCapture.source) ||
        capture.analysisFingerprint !== capture.context.analysisFingerprint ||
        capture.emissionFingerprint !== capture.context.emissionFingerprint ||
        capture.rowsFingerprint !== capture.context.rowsFingerprint ||
        !isRetainedCheckedNativeMarkupContext(capture.context)
      )
        return undefined;

      if (capture.kind === "compatible") {
        if (
          !result.renderPlan ||
          result.ir !== capture.capture.module ||
          result.renderPlan !== capture.capture.rendered.plan ||
          capture.moduleFingerprint !== capture.capture.moduleFingerprint ||
          capture.renderPlanFingerprint !== capture.capture.renderPlanFingerprint ||
          !retainedNativeMarkupJoinForSealedEmission(
            capture.capture,
            result.ir,
            result.renderPlan,
          ) ||
          !nativeMarkupCompatibleComponentsMatch(capture.capture, result)
        )
          return undefined;
      } else if (
        result.compatible ||
        capture.analysis !== capture.context.sourceAnalysis ||
        capture.canonicalIrDigest !== digestCanonicalModule(capture.analysis.result.ir) ||
        capture.context.viewCapture.complete !== true ||
        capture.context.viewCapture.projections.length !== 0 ||
        capture.context.rows.length !== 0 ||
        canonicalNativeMarkupSiteCount(capture.analysis.result.ir) !== 0
      )
        return undefined;
    }

    return binding.nativeMarkupCaptures;
  } catch {
    return undefined;
  }
}

function typingQueryCapsulesCurrent(binding: CompilationBinding): boolean {
  const retained = binding.queryCapsules;
  const evidence = binding.evidence.queryCapsules;

  if (Boolean(retained) !== Boolean(evidence)) return false;
  if (!retained || !evidence) return true;

  if (
    evidence !== retained.evidence ||
    sourceDigest(JSON.stringify(canonicalCaptureValue(evidence))) !== retained.fingerprint ||
    retained.analyses.length !== evidence.modules.length ||
    evidence.modules.length !== binding.evidence.modules.length
  )
    return false;

  return retained.analyses.every((captured, index) => {
    const capsule = evidence.modules[index];
    const module = binding.evidence.modules.find((item) => item.filename === captured.filename);

    return Boolean(
      capsule &&
      module &&
      capsule.filename === captured.filename &&
      capsule.sourceDigest === module.sourceDigest &&
      capsule.analysisFingerprint === captured.fingerprint &&
      capsule.checkedAnalysisFingerprint === analysisFingerprint(captured.analysis) &&
      capsule.queries.length === module.components.length &&
      moduleAnalysisFingerprint(captured.analysis) === captured.fingerprint,
    );
  });
}

function issuedProjectTypingEvidenceUnchecked(
  compilation: ProjectCompilation,
): SealedProjectTypingEvidence | undefined {
  const binding = compilationTypingBinding.get(compilation);

  if (
    !binding ||
    !sameOwnKeys(Reflect.ownKeys(compilation), binding.compilationKeys) ||
    compilation.checking !== binding.checking ||
    !sameOwnKeys(Reflect.ownKeys(compilation.checking), binding.checkingKeys) ||
    compilation.modules !== binding.modules ||
    fingerprintCheckingResult(compilation.checking) !== binding.checkingFingerprint ||
    compilation.modules.size !== binding.moduleOutputs.length
  )
    return undefined;

  if (
    !sameOwnKeys(
      [...compilation.modules.keys()],
      binding.moduleOutputs.map((item) => item.filename),
    )
  )
    return undefined;

  for (const output of binding.moduleOutputs) {
    const result = compilation.modules.get(output.filename);

    if (
      !result ||
      result !== output.result ||
      compileResultFingerprint(result) !== output.fingerprint ||
      sourceDigest(JSON.stringify(canonicalCaptureValue(result.diagnostics))) !==
        output.diagnosticsFingerprint
    )
      return undefined;

    if (!sameOwnKeys(Reflect.ownKeys(result), output.keys)) return undefined;
  }

  if (!typingQueryCapsulesCurrent(binding)) return undefined;

  const browserBindings = binding.browserModuleBindings;

  if (
    Boolean(browserBindings) !== Boolean(binding.evidence.browserModuleBindings) ||
    (browserBindings &&
      (binding.evidence.browserModuleBindings !== browserBindings.evidence ||
        sourceDigest(JSON.stringify(canonicalCaptureValue(browserBindings.evidence))) !==
          browserBindings.evidenceFingerprint ||
        !browserModuleBindingsCompletenessIntact(browserBindings.evidence) ||
        !browserBindings.resolver.activeConditions.includes("browser") ||
        binding.moduleOptions.length !== compilation.modules.size ||
        !binding.moduleOptions.every(
          ({ options, resolver }) =>
            options.browserTarget === true && resolver === browserBindings.resolver,
        ) ||
        !browserModuleBindingsMatchEnvironment(
          browserBindings.evidence,
          binding.evidence.environment,
        ) ||
        !sameBrowserBindingsResolver(browserBindings.evidence, browserBindings.resolution) ||
        !browserModuleBindingObservationsMatch(
          browserBindings.evidence,
          binding.evidence.environment,
          browserBindings.resolution,
          browserBindings.resolver,
        ) ||
        !sameBrowserCompilationResolution(
          snapshotBrowserCompilationResolution(browserBindings.resolver),
          browserBindings.resolution,
        ) ||
        binding.evidence.unavailableTypeLocations.includes("native-binding")))
  )
    return undefined;

  const host = binding.host.snapshot();

  if (host.lateObservation) return undefined;

  return binding.evidence;
}

const firstWorkerdProjection = new WeakMap<
  ProjectCompilation,
  (mapped: ProjectCompilation) => void
>();

/** @internal Observe the first accepted projection of the scoped Compiler emit. */
export function observeWorkerdFirstProjection(
  raw: ProjectCompilation,
  accept: (mapped: ProjectCompilation) => void,
): void {
  const deferred = deferredProjectTypingEvidenceByCompilation.get(raw);

  if (!deferred || deferred.consumed || deferred.mapped || firstWorkerdProjection.has(raw))
    throw new TypeError("Expected a new deferred Workerd emission");

  firstWorkerdProjection.set(raw, accept);
}

/** @internal Retain only the closed recorder and emission checks required after both sessions retire. */
export function retainWorkerdDeferredOwner(
  session: CheckingSession,
  raw: ProjectCompilation,
  mapped?: ProjectCompilation,
): (() => boolean) | undefined {
  const deferred = deferredProjectTypingEvidenceByCompilation.get(raw);

  if (
    !deferred ||
    deferred.consumed ||
    deferred.session !== session ||
    !deferredProjectTypingEvidenceIntact(deferred) ||
    (mapped && (deferred.mapped !== mapped || !isAllowedToolingProjection(raw, mapped)))
  )
    return undefined;

  const state = deferred.sessionState;
  const resolver = state.resolver;
  const environment = state.environment;

  if (!resolver || !state.host.ownsClosedObservations(environment.host.observations))
    return undefined;

  const resolution = snapshotBrowserCompilationResolution(resolver);
  const tables = resolver.retainWorkerdGeneratedTables(resolver);

  if (!tables) return undefined;
  const { host, isDisposed, checkingInputs } = state;
  const originalRows = deferred.checking.checkingInputs;

  return () => {
    if (
      !deferred.consumed ||
      !isDisposed() ||
      !tables() ||
      checkingInputs.hasConflicts ||
      checkingInputs.hasIncompleteObservations ||
      !checkingInputs.ownsCaptured(originalRows) ||
      !host.ownsClosedObservations(environment.host.observations) ||
      !sameBrowserCompilationResolution(resolution, snapshotBrowserCompilationResolution(resolver))
    )
      return false;

    const evidence = issuedProjectTypingEvidence(raw);

    return (
      !!evidence &&
      (!mapped || issuedProjectTypingEvidence(mapped) === evidence) &&
      host.ownsClosedObservations(environment.host.observations)
    );
  };
}

/** @internal An immediate fork is useful only when its selected population still agrees. */
export function retainWorkerdEmissionFork(
  session: CheckingSession,
  fork: ModuleResolver | undefined,
): (() => boolean) | undefined {
  const origin = sessionTypingState.get(session)?.resolver;

  if (!origin || !fork || !fork.preservesGeneratedForkOf(origin)) return undefined;
  const baseline = snapshotBrowserCompilationResolution(origin);
  const tables = fork.retainWorkerdGeneratedTables(origin);

  if (!tables) return undefined;
  const current = () =>
    tables() &&
    sameBrowserCompilationResolution(baseline, snapshotBrowserCompilationResolution(origin)) &&
    sameBrowserCompilationResolution(baseline, snapshotBrowserCompilationResolution(fork));

  return current() ? current : undefined;
}

/** Carry an issued cohort only across Tooling's validated diagnostic/source-map projection. */
export function registerMappedProjectCompilation(
  source: ProjectCompilation,
  mapped: ProjectCompilation,
): boolean {
  try {
    return registerMappedProjectCompilationUnchecked(source, mapped);
  } catch {
    return false;
  }
}

function registerMappedProjectCompilationUnchecked(
  source: ProjectCompilation,
  mapped: ProjectCompilation,
): boolean {
  const binding = compilationTypingBinding.get(source);

  if (!binding) {
    const deferred = deferredProjectTypingEvidenceByCompilation.get(source);

    if (
      !deferred ||
      deferred.consumed ||
      !deferredProjectTypingEvidenceIntact(deferred) ||
      !isAllowedToolingProjection(source, mapped) ||
      (deferred.mapped !== undefined && deferred.mapped !== mapped)
    )
      return false;

    const accept = firstWorkerdProjection.get(source);

    deferred.mapped = mapped;

    if (accept) {
      firstWorkerdProjection.delete(source);
      accept(mapped);
    }

    return true;
  }

  if (!issuedProjectTypingEvidence(source) || !isAllowedToolingProjection(source, mapped))
    return false;

  const nativeMarkupCaptures = Object.freeze(
    binding.nativeMarkupCaptures.flatMap((capture) => {
      const result = mapped.modules.get(capture.filename);

      if (!result || !isRetainedCheckedNativeMarkupContext(capture.context)) return [];

      if (capture.kind === "compatible") {
        if (
          !result.renderPlan ||
          result.ir !== capture.capture.module ||
          result.renderPlan !== capture.capture.rendered.plan ||
          !retainedNativeMarkupJoinForSealedEmission(
            capture.capture,
            result.ir,
            result.renderPlan,
          ) ||
          !nativeMarkupCompatibleComponentsMatch(capture.capture, result)
        )
          return [];
      } else if (
        result.compatible ||
        capture.analysis !== capture.context.sourceAnalysis ||
        capture.canonicalIrDigest !== digestCanonicalModule(capture.analysis.result.ir) ||
        capture.context.viewCapture.complete !== true ||
        capture.context.viewCapture.projections.length !== 0 ||
        capture.context.rows.length !== 0 ||
        canonicalNativeMarkupSiteCount(capture.analysis.result.ir) !== 0
      )
        return [];

      return [
        Object.freeze({
          ...capture,
          result,
          resultFingerprint: compileResultFingerprint(result),
          diagnosticsFingerprint: sourceDigest(
            JSON.stringify(canonicalCaptureValue(result.diagnostics)),
          ),
        }),
      ];
    }),
  );

  compilationTypingBinding.set(mapped, {
    evidence: binding.evidence,
    ...(binding.browserModuleBindings
      ? { browserModuleBindings: binding.browserModuleBindings }
      : {}),
    ...(binding.queryCapsules ? { queryCapsules: binding.queryCapsules } : {}),
    nativeMarkupCaptures,
    resolver: binding.resolver,
    resolutionConditions: binding.resolutionConditions,
    moduleOptions: binding.moduleOptions,
    compilationKeys: Object.freeze(Reflect.ownKeys(mapped)),
    checkingKeys: Object.freeze(Reflect.ownKeys(mapped.checking)),
    checking: mapped.checking,
    modules: mapped.modules,
    moduleOutputs: Object.freeze(
      [...mapped.modules].map(([filename, result]) =>
        Object.freeze({
          filename,
          keys: Object.freeze(Reflect.ownKeys(result)),
          result,
          fingerprint: compileResultFingerprint(result),
          diagnosticsFingerprint: sourceDigest(
            JSON.stringify(canonicalCaptureValue(result.diagnostics)),
          ),
        }),
      ),
    ),
    checkingFingerprint: fingerprintCheckingResult(mapped.checking),
    host: binding.host,
  });

  return true;
}

function isAllowedToolingProjection(
  source: ProjectCompilation,
  mapped: ProjectCompilation,
): boolean {
  if (
    !sameOwnKeys(Reflect.ownKeys(source), Reflect.ownKeys(mapped)) ||
    !sameOwnKeys(Reflect.ownKeys(source.checking), Reflect.ownKeys(mapped.checking)) ||
    source.checking.snapshotId !== mapped.checking.snapshotId ||
    source.checking.checkingInputs !== mapped.checking.checkingInputs ||
    source.checking.modules.length !== mapped.checking.modules.length ||
    source.modules.size !== mapped.modules.size
  )
    return false;

  for (const key of Reflect.ownKeys(source.checking)) {
    if (key === "diagnostics" || key === "modules") continue;

    if (
      (source.checking as unknown as Record<PropertyKey, unknown>)[key] !==
      (mapped.checking as unknown as Record<PropertyKey, unknown>)[key]
    )
      return false;
  }

  for (const [index, before] of source.checking.modules.entries()) {
    const after = mapped.checking.modules[index];

    if (
      !after ||
      !sameOwnKeys(Reflect.ownKeys(before), Reflect.ownKeys(after)) ||
      before.filename !== after.filename ||
      before.diagnostics.length !== after.diagnostics.length ||
      before.diagnostics.some(
        (item, diagnosticIndex) =>
          item.code !== after.diagnostics[diagnosticIndex]?.code ||
          item.severity !== after.diagnostics[diagnosticIndex]?.severity,
      )
    )
      return false;

    for (const key of Reflect.ownKeys(before)) {
      if (key === "diagnostics") continue;

      if (
        (before as unknown as Record<PropertyKey, unknown>)[key] !==
        (after as unknown as Record<PropertyKey, unknown>)[key]
      )
        return false;
    }
  }

  const mappedDiagnostics = mapped.checking.modules.flatMap((module) => module.diagnostics);

  if (
    mappedDiagnostics.length !== mapped.checking.diagnostics.length ||
    mappedDiagnostics.some(
      (item, index) => !sameDiagnostic(item, mapped.checking.diagnostics[index]),
    )
  )
    return false;

  const beforeEntries = [...source.modules];
  const afterEntries = [...mapped.modules];

  for (const [index, [filename, before]] of beforeEntries.entries()) {
    const afterEntry = afterEntries[index];

    if (!afterEntry || afterEntry[0] !== filename) return false;

    const after = afterEntry[1];
    const beforeKeys = Reflect.ownKeys(before);

    if (!sameOwnKeys(beforeKeys, Reflect.ownKeys(after))) return false;

    for (const key of beforeKeys) {
      if (key === "diagnostics" || key === "map") continue;

      if (
        (before as unknown as Record<PropertyKey, unknown>)[key] !==
        (after as unknown as Record<PropertyKey, unknown>)[key]
      )
        return false;
    }

    if (
      before.diagnostics.length !== after.diagnostics.length ||
      before.diagnostics.some(
        (item, diagnosticIndex) =>
          item.code !== after.diagnostics[diagnosticIndex]?.code ||
          item.severity !== after.diagnostics[diagnosticIndex]?.severity,
      )
    )
      return false;
  }

  return true;
}

function renderPlanIdentityJoin(
  filename: string,
  source: string,
  analysis: ModuleAnalysis | undefined,
  emitted: CompileResult | undefined,
  sourceJoin: boolean,
): RenderPlanIdentityJoin {
  const unavailable: RenderPlanIdentityJoin = {
    state: "unavailable",
    components: Object.freeze([]),
  };

  if (!sourceJoin || !analysis || !emitted?.renderPlan || !emitted.compatible) return unavailable;

  const plan = emitted.renderPlan;
  const compatible = emitted.compatible;
  const checkedMetadata = {
    props: analysis.componentProps?.byParameterStart ?? Object.create(null),
    operations: analysis.operationCalls?.bySpan ?? Object.create(null),
  };

  if (
    plan.moduleId !== filename ||
    plan.semanticHash !== emitted.semanticHash ||
    compatible.authoredSourceDigest !== sourceDigest(source) ||
    compatible.preAttachmentSemanticHash !== analysis.result.semanticHash ||
    compatible.emittedSemanticHash !== emitted.semanticHash ||
    JSON.stringify(canonicalCaptureValue(compatible.checkedMetadata)) !==
      JSON.stringify(canonicalCaptureValue(checkedMetadata))
  )
    return { state: "missing", components: Object.freeze([]) };

  const checked = canonicalComponents(analysis.result.ir, filename, analysis);
  const emittedComponents = canonicalComponents(emitted.ir, filename);
  const planComponents = plan.components;
  const identityComponents = compatible.components;
  const facts = compatible.facts.components;

  if (
    checked.length !== emittedComponents.length ||
    checked.length !== planComponents.length ||
    checked.length !== identityComponents.length ||
    checked.length !== facts.length
  )
    return { state: "missing", components: Object.freeze([]) };

  const planById = new Map<string, RenderPlanComponent>();

  for (const component of planComponents) {
    if (planById.has(component.id)) return { state: "ambiguous", components: Object.freeze([]) };
    planById.set(component.id, component);
  }

  const factsByPreservation = new Map<string, (typeof facts)[number]>();

  for (const fact of facts) {
    if (factsByPreservation.has(fact.preservation))
      return { state: "ambiguous", components: Object.freeze([]) };

    factsByPreservation.set(fact.preservation, fact);
  }

  const renderIds = new Set<string>();
  const preservations = new Set<string>();
  const matched: RenderPlanIdentityRecord[] = [];

  for (const component of identityComponents) {
    if (
      !component.renderId ||
      !component.preservation ||
      renderIds.has(component.renderId) ||
      preservations.has(component.preservation) ||
      identityComponents.some(
        (other) =>
          other !== component &&
          (sameCanonicalPath(other.canonicalPath, component.canonicalPath) ||
            sameCanonicalPath(other.emittedPath, component.emittedPath)),
      )
    )
      return { state: "ambiguous", components: Object.freeze([]) };

    renderIds.add(component.renderId);
    preservations.add(component.preservation);
    const planComponent = planById.get(component.renderId);
    const checkedMatches = checked.filter((item) =>
      sameCanonicalPath(item.path, component.canonicalPath),
    );
    const emittedMatches = emittedComponents.filter((item) =>
      sameCanonicalPath(item.path, component.emittedPath),
    );

    if (
      !planComponent ||
      !factsByPreservation.has(component.preservation) ||
      checkedMatches.length !== 1 ||
      emittedMatches.length !== 1
    )
      return { state: "missing", components: Object.freeze([]) };

    const checkedComponent = checkedMatches[0]!;
    const emittedComponent = emittedMatches[0]!;
    const checkedParameter = checkedComponent.parameters[0];
    const emittedParameter = emittedComponent.parameters[0];
    const authoredParameterStart = checkedParameter?.span
      ? (analysis.mapOffset?.(checkedParameter.span.start) ?? checkedParameter.span.start)
      : undefined;

    if (
      checkedComponent.kind !== emittedComponent.kind ||
      checkedComponent.span.start !== emittedComponent.span.start ||
      checkedComponent.span.end !== emittedComponent.span.end ||
      component.hasFirstParameter !== (checkedParameter !== undefined) ||
      component.hasFirstParameter !== (emittedParameter !== undefined) ||
      planComponent.propsParameterStart !== (emittedParameter?.span?.start ?? undefined) ||
      planComponent.authoredPropsParameterStart !== authoredParameterStart
    )
      return { state: "missing", components: Object.freeze([]) };

    matched.push(Object.freeze({ component, plan: planComponent }));
  }

  return { state: "matched", components: Object.freeze(matched) };
}

function sameCanonicalPath(
  left: readonly (string | number)[],
  right: readonly (string | number)[],
): boolean {
  return left.length === right.length && left.every((segment, index) => segment === right[index]);
}

function componentEvidence(
  filename: string,
  analysis: ModuleAnalysis,
  emitted: CompileResult | undefined,
  sourceJoin: boolean,
  renderPlan: RenderPlanIdentityJoin,
): readonly CheckedComponentTypingEvidence[] {
  const propAnalysis = analysis.componentProps;
  const propTypes = propAnalysis ? componentPropsTypeEvidence(propAnalysis) : undefined;
  const checked = canonicalComponents(analysis.result.ir, filename, analysis);
  const emittedComponents = emitted ? canonicalComponents(emitted.ir, filename) : [];

  return Object.freeze(
    checked.map((component) => {
      const first = component.parameters[0];
      const parameterStart = first?.span
        ? (analysis.mapOffset?.(first.span.start) ?? first.span.start)
        : undefined;
      const matches = emittedComponents.filter(
        (candidate) =>
          candidate.kind === component.kind &&
          candidate.span.start === component.span.start &&
          candidate.span.end === component.span.end,
      );
      const emittedComponent = matches.length === 1 ? matches[0] : undefined;
      const emittedFirst = emittedComponent?.parameters[0];
      const identity = renderPlan.components.find((item) =>
        sameCanonicalPath(item.component.canonicalPath, component.path),
      );
      const planParameterStart = identity?.plan.propsParameterStart;
      const authoredPlanParameterStart = identity?.plan.authoredPropsParameterStart;
      const hasFirstParameter = first !== undefined;
      const planParameterMatches = Boolean(
        identity &&
        emittedComponent &&
        sameCanonicalPath(identity.component.emittedPath, emittedComponent.path) &&
        identity.component.hasFirstParameter === hasFirstParameter &&
        planParameterStart === (emittedFirst?.span?.start ?? undefined) &&
        authoredPlanParameterStart === parameterStart,
      );
      const emittedComponentJoin: CheckedComponentTypingEvidence["emittedComponentJoin"] =
        !sourceJoin
          ? "ambiguous"
          : !emitted
            ? "missing"
            : matches.length === 0
              ? "missing"
              : matches.length !== 1 ||
                  (first?.span?.start ?? undefined) !== (emittedFirst?.span?.start ?? undefined)
                ? "ambiguous"
                : "matched";
      const renderPlanComponentJoin: CheckedComponentTypingEvidence["renderPlanComponentJoin"] =
        renderPlan.state !== "matched"
          ? renderPlan.state
          : !identity
            ? "missing"
            : emittedComponentJoin !== "matched" || !planParameterMatches
              ? "ambiguous"
              : "matched";
      let props: CheckedPropsEvidence;
      let parameterEnd: number | undefined;

      if (emittedComponentJoin !== "matched") {
        props = Object.freeze({ kind: "unproved", reason: "ambiguous-join" });
      } else if (!first) {
        props = Object.freeze({ kind: "none" });
      } else if (parameterStart === undefined) {
        props = Object.freeze({ kind: "unproved", reason: "ambiguous-join" });
      } else {
        const metadata = propAnalysis?.byParameterStart[String(parameterStart)];
        const types = propTypes?.byParameterStart[String(parameterStart)];

        if (!metadata) {
          props = Object.freeze({ kind: "unproved", reason: "unsupported-anchor" });
        } else {
          parameterEnd = metadata.parameterEnd;
          const entries = Object.keys(metadata.props)
            .sort(compareCodeUnits)
            .map((name) => {
              const mappedType = types?.mapped[name] ?? {
                kind: "unproved" as const,
                reason: "incomplete-capture" as const,
              };
              const authoredType =
                types?.authored && Object.hasOwn(types.authored, name)
                  ? types.authored[name]
                  : undefined;
              const prop = metadata.props[name]!;

              return Object.freeze({
                name,
                category: prop.kind,
                optional: prop.optional,
                mappedType,
                ...(authoredType ? { authoredType } : {}),
              });
            });

          props = Object.freeze({ kind: "props", entries: Object.freeze(entries) });
        }
      }

      return Object.freeze({
        canonicalPath: component.path,
        ...(emittedComponent ? { emittedPath: emittedComponent.path } : {}),
        ...(identity
          ? {
              renderId: identity.component.renderId,
              preservation: identity.component.preservation,
            }
          : {}),
        canonicalSpan: component.span,
        ...(emittedComponent ? { emittedSpan: emittedComponent.span } : {}),
        ...(parameterStart === undefined ? {} : { parameterStart }),
        ...(parameterEnd === undefined ? {} : { parameterEnd }),
        ...(emittedFirst?.span ? { emittedParameterStart: emittedFirst.span.start } : {}),
        parameterOrdinal: 0,
        emittedComponentJoin,
        renderPlanComponentJoin,
        props,
      });
    }),
  );
}

function captureTypingQueryCapsules(
  state: CheckingSessionTypingState,
  modules: readonly SealedModuleTypingEvidence[],
  analysesMatch: boolean,
  cohortMatches: boolean,
):
  | {
      readonly evidence: SealedTypingQueryCapsules;
      readonly analyses: readonly {
        readonly filename: string;
        readonly analysis: ModuleAnalysis;
        readonly fingerprint: string;
      }[];
    }
  | undefined {
  if (
    !analysesMatch ||
    !cohortMatches ||
    modules.length === 0 ||
    modules.length !== state.analysisEntries.length ||
    modules.some(
      (module) =>
        !module.sourceJoin ||
        !module.checkingAnalysisAvailable ||
        !module.emittedModuleAvailable ||
        module.renderPlanJoin !== "matched",
    )
  )
    return undefined;

  const moduleByFilename = new Map(modules.map((module) => [module.filename, module]));
  const rows: SealedTypingQueryCapsules["modules"][number][] = [];
  const analyses = state.analysisEntries.map(({ filename, analysis, fingerprint }) => {
    const module = moduleByFilename.get(filename);
    const source = state.modules.find((item) => item.filename === filename);
    const components = canonicalComponents(analysis.result.ir, filename, analysis);
    const checkedAnalysisFingerprint = analysisFingerprint(analysis);

    if (
      !module ||
      !source ||
      !checkedAnalysisFingerprint ||
      module.sourceDigest !== sourceDigest(source.source) ||
      components.length !== module.components.length
    )
      return undefined;

    const queries: SealedTypingQueryCapsules["modules"][number]["queries"][number][] = [];

    for (const component of components) {
      const checked = module.components.filter((item) =>
        sameCanonicalPath(item.canonicalPath, component.path),
      );

      if (checked.length !== 1) return undefined;

      const first = component.parameters[0];

      if (!first) {
        if (checked[0]!.props.kind !== "none" || checked[0]!.parameterStart !== undefined)
          return undefined;

        queries.push({
          canonicalPath: Object.freeze([...component.path]),
          state: "no-parameter",
          resultDigest: sourceDigest(JSON.stringify({ kind: "no-parameter" })),
        });
        continue;
      }

      if (!first.span) return undefined;

      const parameterStart = analysis.mapOffset?.(first.span.start) ?? first.span.start;
      const metadata = analysis.componentProps?.byParameterStart[String(parameterStart)];
      const typeEvidence = analysis.componentProps
        ? componentPropsTypeEvidence(analysis.componentProps)?.byParameterStart[
            String(parameterStart)
          ]
        : undefined;
      const propNames = metadata ? Object.keys(metadata.props).sort(compareCodeUnits) : [];
      const mappedNames = typeEvidence
        ? Object.keys(typeEvidence.mapped).sort(compareCodeUnits)
        : [];
      const checkedComponent = checked[0]!;

      if (
        !metadata ||
        checkedComponent.parameterStart !== parameterStart ||
        checkedComponent.props.kind !== "props" ||
        (propNames.length > 0 && !typeEvidence) ||
        propNames.length !== mappedNames.length ||
        propNames.some((name, index) => name !== mappedNames[index])
      )
        return undefined;

      queries.push({
        canonicalPath: Object.freeze([...component.path]),
        parameterStart,
        state: "captured",
        resultDigest: sourceDigest(
          JSON.stringify(
            canonicalCaptureValue({
              metadata,
              typeEvidence: typeEvidence ?? { mapped: Object.freeze({}) },
              checkedProps: checkedComponent.props,
            }),
          ),
        ),
      });
    }

    rows.push({
      filename,
      sourceDigest: module.sourceDigest,
      analysisFingerprint: fingerprint,
      checkedAnalysisFingerprint,
      queries: Object.freeze(queries),
    });

    return Object.freeze({ filename, analysis, fingerprint });
  });

  if (analyses.some((analysis) => analysis === undefined) || rows.length !== modules.length)
    return undefined;

  const evidence: SealedTypingQueryCapsules = Object.freeze({
    schema: 1,
    scope: "component-props",
    modules: Object.freeze(rows),
  });

  return Object.freeze({
    evidence,
    analyses: Object.freeze(
      analyses as {
        readonly filename: string;
        readonly analysis: ModuleAnalysis;
        readonly fingerprint: string;
      }[],
    ),
  });
}

interface CanonicalComponentOccurrence {
  readonly path: readonly (string | number)[];
  readonly kind: string;
  readonly span: { readonly start: number; readonly end: number };
  readonly parameters: readonly { readonly span?: { readonly start: number } }[];
}

function canonicalComponents(
  root: CanonicalModule,
  filename: string,
  analysis?: ModuleAnalysis,
): readonly CanonicalComponentOccurrence[] {
  const found: CanonicalComponentOccurrence[] = [];

  const visit = (value: unknown, path: readonly (string | number)[]): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, [...path, index]));
      return;
    }

    if (typeof value !== "object" || value === null) return;

    const node = value as {
      readonly kind?: string;
      readonly generator?: boolean;
      readonly span?: { readonly start: number; readonly end: number };
      readonly parameters?: readonly { readonly span?: { readonly start: number } }[];
    };
    const firstParameter = node.parameters?.[0];
    const firstParameterStart = firstParameter?.span
      ? (analysis?.mapOffset?.(firstParameter.span.start) ?? firstParameter.span.start)
      : undefined;
    const checkedPropsByParameterStart = analysis?.componentProps?.byParameterStart;
    const checkedPropsOffset =
      firstParameterStart !== undefined &&
      Number.isSafeInteger(firstParameterStart) &&
      firstParameterStart >= 0
        ? String(firstParameterStart)
        : undefined;
    const hasCheckedProps =
      checkedPropsOffset !== undefined &&
      checkedPropsByParameterStart !== undefined &&
      Object.prototype.hasOwnProperty.call(checkedPropsByParameterStart, checkedPropsOffset) &&
      checkedPropsByParameterStart[checkedPropsOffset] !== undefined;
    const checkedFunctionProps =
      node.kind === "function" && node.generator !== true && hasCheckedProps;

    if (
      node.span &&
      (node.kind === "function" || node.kind === "arrow" || node.kind === "function-expression") &&
      (checkedFunctionProps || isRenderPlanComponent(node))
    )
      found.push(
        Object.freeze({
          path: Object.freeze([...path]),
          kind: node.kind,
          span: Object.freeze({ start: node.span.start, end: node.span.end }),
          parameters: Object.freeze([...(node.parameters ?? [])]),
        }),
      );

    for (const [key, child] of Object.entries(value)) visit(child, [...path, key]);
  };

  visit(root, [filename]);
  return Object.freeze(found);
}

function fingerprintCheckingResult(result: ProjectCheckingResult): string {
  return JSON.stringify(
    canonicalCaptureValue({
      snapshotId: result.snapshotId,
      diagnostics: result.diagnostics,
      checkingInputs: result.checkingInputs,
      modules: result.modules,
    }),
  );
}

function fingerprintCheckingResultWithoutInputs(result: ProjectCheckingResult): string {
  return JSON.stringify(
    canonicalCaptureValue({
      snapshotId: result.snapshotId,
      diagnostics: result.diagnostics,
      modules: result.modules,
    }),
  );
}

function sameDiagnostic(left: unknown, right: unknown): boolean {
  return (
    JSON.stringify(canonicalCaptureValue(left)) === JSON.stringify(canonicalCaptureValue(right))
  );
}

function sameOwnKeys(left: readonly PropertyKey[], right: readonly PropertyKey[]): boolean {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

function digestCanonicalModule(module: CanonicalModule): string {
  return sourceDigest(encodeCanonicalCheckingInput(module));
}

function moduleAnalysisFingerprint(analysis: ModuleAnalysis): string {
  const componentProps = analysis.componentProps;

  return sourceDigest(
    JSON.stringify(
      canonicalCaptureValue({
        result: {
          semanticHash: analysis.result.semanticHash,
          ir: digestCanonicalModule(analysis.result.ir),
          diagnostics: analysis.result.diagnostics,
        },
        normalized: analysis.normalized,
        componentProps: componentProps
          ? {
              byParameterStart: componentProps.byParameterStart,
              diagnostics: componentProps.diagnostics,
              typeEvidence: componentPropsTypeEvidence(componentProps),
            }
          : null,
        operationCalls: analysis.operationCalls,
      }),
    ),
  );
}

export function compileResultFingerprint(result: CompileResult): string {
  const fields: Record<string, unknown> = Object.create(null);

  for (const key of Reflect.ownKeys(result)) {
    if (typeof key !== "string" || key === "diagnostics" || key === "map") continue;

    const value = (result as unknown as Record<string, unknown>)[key];

    fields[key] =
      key === "ir" && typeof value === "object" && value !== null
        ? digestCanonicalModule(value as CanonicalModule)
        : canonicalCaptureValue(value);
  }

  return JSON.stringify(fields);
}

function sourceDigest(source: string): string {
  return `sha256-${createHash("sha256").update(source).digest("hex")}`;
}

function nativeMarkupSourceDigest(source: string): string {
  return sourceDigest(source);
}

function freezeCaptureValue(value: unknown): Readonly<Record<string, unknown>> {
  const normalized = canonicalCaptureValue(value);

  return normalized && typeof normalized === "object" && !Array.isArray(normalized)
    ? deepFreeze(normalized as Record<string, unknown>)
    : Object.freeze({});
}

function canonicalCaptureValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalCaptureValue);

  if (typeof value !== "object" || value === null) return value;

  if (value instanceof Map)
    return {
      kind: "map",
      entries: [...value].map(([key, item]) => [
        canonicalCaptureValue(key),
        canonicalCaptureValue(item),
      ]),
    };

  if (value instanceof Set) return { kind: "set", values: [...value].map(canonicalCaptureValue) };

  const record = value as Record<string, unknown>;
  const result: Record<string, unknown> = Object.create(null);

  for (const key of Object.keys(record).sort(compareCodeUnits)) {
    const item = canonicalCaptureValue(record[key]);

    if (item !== undefined) result[key] = item;
  }

  return result;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
