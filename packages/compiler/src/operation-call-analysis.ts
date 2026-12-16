import {
  SignatureKind,
  SymbolFlags,
  TypeFlags,
  type Project,
  type Symbol,
  type Type,
} from "typescript/unstable/async";
import {
  NodeFlags,
  SyntaxKind,
  type FunctionTypeNode,
  type Node,
  type SourceFile,
} from "typescript/unstable/ast";
import { isTypeNode } from "typescript/unstable/ast/is";
import type { CompilerDiagnostic, SourceSpan } from "./ir.ts";

export type OperationCallKind = "query" | "mutation" | "feed" | "channel";

/** Checked argument placement for an authored contract operation call. */
export interface OperationCallMetadata {
  /** Exact authored call span, independent of normalized JavaScript offsets. */
  readonly span: SourceSpan;
  /** Resolved declaration branch for the exact API operation signature. */
  readonly kind?: OperationCallKind;
  /** Explicit argument position required to preserve the checked interpretation. */
  readonly argument?: "input" | "options";
}

/** Serializable call decisions retained after the native checking snapshot is disposed. */
export interface OperationCallAnalysis {
  /** Decisions keyed by authored start and end offsets. */
  readonly bySpan: Readonly<Record<string, OperationCallMetadata>>;
  /** Unsupported options-only calls prevent emission. */
  readonly diagnostics: readonly CompilerDiagnostic[];
}

interface CallNode extends Node {
  readonly expression: Node;
  readonly arguments: readonly Node[];
}

interface MemberAccessNode extends Node {
  readonly expression?: Node;
  readonly name?: Node;
}

interface VariableDeclarationNode extends Node {
  readonly initializer?: Node;
  readonly name?: Node;
  readonly type?: Node;
}

interface FunctionNode extends Node {
  readonly body?: Node;
  readonly parameters?: readonly Node[];
}

interface BlockNode extends Node {
  readonly statements?: readonly Node[];
}

interface ReturnNode extends Node {
  readonly expression?: Node;
}

interface LiteralNode extends Node {
  readonly text?: string;
}

interface TypeNode extends Node {
  readonly typeName?: Node;
  readonly types?: readonly Node[];
  readonly qualifier?: Node;
  readonly argument?: Node;
  readonly literal?: Node;
  readonly checkType?: Node;
  readonly extendsType?: Node;
  readonly trueType?: Node;
  readonly falseType?: Node;
}

interface DeclarationNode extends Node {
  readonly type?: Node;
  readonly name?: Node;
}

interface ComputedNameNode extends Node {
  readonly expression?: Node;
}

interface ImportNode extends Node {
  readonly moduleSpecifier?: Node;
}

/**
 * Resolve the actual public contract declarations once for a checking project.
 * The returned analyzer retains native handles only while that project is open;
 * its results contain authored spans, placement decisions and diagnostics.
 */
export async function createOperationCallAnalyzer(
  project: Project,
): Promise<
  (filename: string, mapOffset: (offset: number) => number) => Promise<OperationCallAnalysis>
> {
  const declarations = new Set<string>();
  const operationKinds = new Map<string, OperationCallKind>();
  const feedProjectDeclarations = new Set<string>();
  const feedOperationDeclarations = new Set<string>();
  const queryDefinitionSymbols = new Set<number>();
  const mutationDefinitionSymbols = new Set<number>();
  const streamDefinitionSymbols = new Set<number>();
  const nativeStreamDefinitionSymbols = new Set<number>();
  const positionedStreamDefinitionSymbols = new Set<number>();
  const feedTypeSymbols = new Set<number>();
  const channelOperationDeclarations = new Set<string>();
  const channelDefinitionSymbols = new Set<number>();
  const channelViewSymbols = new Set<number>();
  const importedApiSymbols = new Set<number>();
  const importedApiTargets = new Map<number, Symbol>();
  const withAeoliaDeclarationKeys = new Set<string>();
  const withAeoliaSymbols = new Set<number>();
  const adapterModules = new Set<number>();
  let positionedFeedSignatureProved = false;
  const optionSymbols = new Set<number>();
  const brands = new Set<number>();
  const visited = new Set<string>();

  const followAlias = async (symbol: Symbol): Promise<Symbol> =>
    symbol.flags & SymbolFlags.Alias ? project.checker.getAliasedSymbol(symbol) : symbol;

  const typeMatchesSymbols = async (
    type: Type | undefined,
    symbols: ReadonlySet<number>,
  ): Promise<boolean> => {
    if (!type) return false;

    for (const symbol of [await type.getAliasSymbol(), await type.getSymbol()]) {
      if (!symbol) continue;

      const target = await followAlias(symbol);

      if (symbols.has(target.id)) return true;
    }

    if (type.isUnionType()) {
      const members = await type.getTypes();

      return (
        members.length > 0 &&
        (await Promise.all(members.map((member) => typeMatchesSymbols(member, symbols)))).every(
          Boolean,
        )
      );
    }

    return false;
  };

  const operationKindForType = async (
    type: Node | undefined,
    adaptedFeed = false,
  ): Promise<OperationCallKind | undefined> => {
    if (!type) return undefined;

    if (type.kind === SyntaxKind.UnionType && adaptedFeed) {
      const members = (type as TypeNode).types ?? [];

      if (!members.length) return undefined;

      for (const member of members)
        if ((await operationKindForType(member, adaptedFeed)) !== "feed") return undefined;

      return "feed";
    }

    if (type.kind !== SyntaxKind.TypeReference) return undefined;

    const name = (type as TypeNode).typeName;
    const symbol = name ? await project.checker.getSymbolAtLocation(name) : undefined;

    if (!symbol) return undefined;

    const target = await followAlias(symbol);

    if (queryDefinitionSymbols.has(target.id)) return "query";
    if (mutationDefinitionSymbols.has(target.id)) return "mutation";
    if (adaptedFeed && positionedStreamDefinitionSymbols.has(target.id)) return "feed";

    return undefined;
  };

  const collectFeedProjectSignatures = async (symbol: Symbol): Promise<void> => {
    const target = await followAlias(symbol);

    feedTypeSymbols.add(target.id);

    for (const handle of target.declarations) {
      const declaration = (await handle.resolve(project)) as Node | undefined;

      if (declaration?.kind !== SyntaxKind.InterfaceDeclaration) continue;

      const members: Node[] = [];

      declaration.forEachChild((child) => {
        members.push(child);
      });

      for (const member of members) {
        const property = member as DeclarationNode;

        if (
          member.kind !== SyntaxKind.PropertySignature ||
          property.name?.getText(declaration.getSourceFile()) !== "project" ||
          !property.type
        )
          continue;

        const callable = await project.checker.getTypeAtLocation(property.type);

        if (!callable) continue;

        for (const signature of await project.checker.getSignaturesOfType(
          callable,
          SignatureKind.Call,
        )) {
          const projectDeclaration = await signature.declaration?.resolve(project);

          if (!projectDeclaration) continue;

          const key = nodeKey(projectDeclaration);

          declarations.add(key);
          feedProjectDeclarations.add(key);
        }
      }
    }
  };

  const collectOperationKinds = async (root: Node, adaptedFeed = false): Promise<void> => {
    const visit = async (node: Node, inherited?: OperationCallKind): Promise<void> => {
      if (node.kind === SyntaxKind.ConditionalType) {
        const conditional = node as TypeNode;

        if (conditional.checkType) await visit(conditional.checkType, inherited);
        const branchKind =
          (await operationKindForType(conditional.extendsType, adaptedFeed)) ?? inherited;

        if (conditional.trueType) await visit(conditional.trueType, branchKind);
        if (conditional.falseType) await visit(conditional.falseType, inherited);
        return;
      }

      if (node.kind === SyntaxKind.FunctionType) {
        let kind = inherited;

        if (!kind && adaptedFeed) {
          // Return types mark Feed pass-through signatures; they never create source kinds.
          const callable = await project.checker.getTypeAtLocation(node);
          const signature = callable
            ? (await project.checker.getSignaturesOfType(callable, SignatureKind.Call))[0]
            : undefined;
          const returnType = signature
            ? await project.checker.getReturnTypeOfSignature(signature)
            : undefined;
          const returnSymbol = await returnType?.getSymbol();

          if (returnSymbol) {
            const id = (await followAlias(returnSymbol)).id;

            if (feedTypeSymbols.has(id)) feedOperationDeclarations.add(nodeKey(node));

            if (channelViewSymbols.has(id)) channelOperationDeclarations.add(nodeKey(node));
          }
        }

        if (kind) operationKinds.set(nodeKey(node), kind);
      }

      const children: Node[] = [];

      node.forEachChild((child) => {
        children.push(child);
      });
      for (const child of children) await visit(child, inherited);
    };

    await visit(root);
  };

  const collectAlias = async (symbol: Symbol, adaptedFeed = false): Promise<void> => {
    const target = await followAlias(symbol);
    const visitKey = String(target.id) + (adaptedFeed ? ":adapted-feed" : ":ordinary");

    if (visited.has(visitKey)) return;

    visited.add(visitKey);

    for (const handle of target.declarations) {
      const declaration = (await handle.resolve(project)) as DeclarationNode | undefined;

      if (declaration?.kind !== SyntaxKind.TypeAliasDeclaration || !declaration.type) continue;

      const references: Node[] = [];

      const walk = (node: Node): void => {
        if (node.kind === SyntaxKind.FunctionType) declarations.add(nodeKey(node));

        if (node.kind === SyntaxKind.TypeReference) {
          const name = (node as TypeNode).typeName;

          if (name) references.push(name);
        } else if (node.kind === SyntaxKind.ImportType) {
          const qualifier = (node as TypeNode).qualifier;

          if (qualifier) references.push(qualifier);
        }

        node.forEachChild(walk);
      };

      walk(declaration.type);
      await collectOperationKinds(declaration.type, adaptedFeed);

      for (const reference of references) {
        const referenced = await project.checker.getSymbolAtLocation(reference);

        if (referenced) await collectAlias(referenced, adaptedFeed);
      }
    }
  };

  const sourceNames = await project.program.getSourceFileNames();
  const anchorName = sourceNames.find((name) =>
    name.replaceAll("\\", "/").endsWith("/.hesperia/jsx.d.ts"),
  );
  const anchor = anchorName ? await project.program.getSourceFile(anchorName) : undefined;

  if (anchor) {
    const imports: TypeNode[] = [];

    const collect = (node: Node): void => {
      if (node.kind === SyntaxKind.ImportType) imports.push(node as TypeNode);

      node.forEachChild(collect);
    };

    collect(anchor);

    for (const item of imports) {
      if (!item.qualifier || item.argument?.getText(anchor) !== '"aeolia"') continue;
      const moduleArgument = (item.argument as TypeNode).literal ?? item.argument;
      const module = await project.checker.getSymbolAtLocation(moduleArgument);

      for (const [name, target] of [
        ["QueryDefinition", queryDefinitionSymbols],
        ["MutationDefinition", mutationDefinitionSymbols],
        ["StreamDefinition", streamDefinitionSymbols],
        ["NativeStreamDefinition", nativeStreamDefinitionSymbols],
        ["PositionedStreamDefinition", positionedStreamDefinitionSymbols],
      ] as const) {
        const exported = module
          ? await project.checker.getMemberInModuleExports(module, name)
          : undefined;

        if (exported) target.add((await followAlias(exported)).id);
      }
    }

    for (const item of imports) {
      if (!item.qualifier) continue;

      const moduleName = item.argument?.getText(anchor);
      const exportName = item.qualifier.getText(anchor);

      if (moduleName !== '"aeolia"' && moduleName !== '"hesperia/aeolia"') continue;

      const symbol = await project.checker.getSymbolAtLocation(item.qualifier);

      if (!symbol) continue;

      const target = await followAlias(symbol);

      if (exportName === "StoreOptions" || exportName === "MutationOptions")
        optionSymbols.add(target.id);
      else if (exportName === "ContractApi") await collectAlias(target);
      else if (exportName === "ImportedApi") {
        if (moduleName !== '"hesperia/aeolia"') continue;

        importedApiSymbols.add(target.id);
        importedApiTargets.set(target.id, target);

        const argument = item.argument;

        if (!argument) continue;

        const moduleArgument = (argument as TypeNode).literal ?? argument;
        const module = await project.checker.getSymbolAtLocation(moduleArgument);
        const feed = module
          ? await project.checker.getMemberInModuleExports(module, "Feed")
          : undefined;
        const channelDefinition = module
          ? await project.checker.getMemberInModuleExports(module, "ChannelDeclaration")
          : undefined;
        const channelView = module
          ? await project.checker.getMemberInModuleExports(module, "ChannelView")
          : undefined;

        if (channelDefinition)
          channelDefinitionSymbols.add((await followAlias(channelDefinition)).id);

        if (channelView) channelViewSymbols.add((await followAlias(channelView)).id);

        const adapter = module
          ? await project.checker.getMemberInModuleExports(module, "withAeolia")
          : undefined;

        if (feed) {
          const feedTarget = await followAlias(feed);

          feedTypeSymbols.add(feedTarget.id);
          await collectFeedProjectSignatures(feedTarget);
        }

        if (adapter) {
          const adapterTarget = await followAlias(adapter);

          withAeoliaSymbols.add(adapterTarget.id);
          if (module) adapterModules.add((await followAlias(module)).id);

          for (const handle of adapterTarget.declarations) {
            const declaration = (await handle.resolve(project)) as DeclarationNode | undefined;
            const returnTypeNode = declaration?.type;
            const returnType =
              returnTypeNode && isTypeNode(returnTypeNode)
                ? await project.checker.getTypeFromTypeNode(returnTypeNode)
                : undefined;

            if (declaration && (await typeMatchesSymbols(returnType, importedApiSymbols)))
              withAeoliaDeclarationKeys.add(nodeKey(declaration));
          }
        }

        await collectAlias(target, true);
      } else if (exportName === "Feed" && moduleName === '"hesperia/aeolia"') {
        const feedTarget = await followAlias(target);

        feedTypeSymbols.add(feedTarget.id);
        await collectFeedProjectSignatures(feedTarget);
      } else if (exportName === "queryOptions") {
        for (const handle of target.declarations) {
          const declaration = await handle.resolve(project);

          if (!declaration) continue;

          const names: Node[] = [];

          const walk = (node: Node): void => {
            if (node.kind === SyntaxKind.ComputedPropertyName) {
              const expression = (node as ComputedNameNode).expression;

              if (expression) names.push(expression);
            }

            node.forEachChild(walk);
          };

          const returnType = (declaration as DeclarationNode).type;

          if (returnType) walk(returnType);

          for (const name of names) {
            const brand = await project.checker.getSymbolAtLocation(name);

            if (brand) brands.add((await followAlias(brand)).id);
          }
        }
      }
    }
  }

  // The optional provider contributes its actual resolved public type, only when loaded.
  const sourceBatchSize = 16;

  for (let start = 0; start < sourceNames.length; start += sourceBatchSize) {
    const names = sourceNames.slice(start, start + sourceBatchSize);
    // Join outstanding reads before disposal and handle failures in Program order.
    const files = await Promise.allSettled(
      names.map(async (name) => project.program.getSourceFile(name)),
    );

    for (const file of files) {
      if (file.status === "rejected") throw file.reason;

      const source = file.value;

      if (!source) continue;

      for (const statement of source.statements) {
        if (statement.kind !== SyntaxKind.ImportDeclaration) continue;

        const specifier = (statement as ImportNode).moduleSpecifier;

        if (specifier?.getText(source).slice(1, -1) !== "@hesperia/elysia/client") continue;

        const module = await project.checker.getSymbolAtLocation(specifier);
        const exported = module
          ? await project.checker.getMemberInModuleExports(module, "ElysiaHttpApi")
          : undefined;

        if (exported) await collectAlias(exported);
      }
    }
  }

  const isPositionedFeedConstraint = async (node: Node | undefined): Promise<boolean> => {
    if (!node) return false;

    // The public adapter shares one Feed signature across both Stream definitions.
    const members = node.kind === SyntaxKind.UnionType ? ((node as TypeNode).types ?? []) : [node];
    let positioned = false;

    for (const member of members) {
      if (member.kind !== SyntaxKind.TypeReference) return false;

      const name = (member as TypeNode).typeName;
      const symbol = name ? await project.checker.getSymbolAtLocation(name) : undefined;

      if (!symbol) return false;
      const target = await followAlias(symbol);

      if (
        positionedStreamDefinitionSymbols.has(target.id) ||
        nativeStreamDefinitionSymbols.has(target.id)
      )
        positioned = true;
      else if (!streamDefinitionSymbols.has(target.id)) return false;
    }

    return positioned;
  };

  const typeNodeReturnsFeed = async (node: Node): Promise<boolean> => {
    let found = false;

    const visit = async (current: Node): Promise<void> => {
      if (found) return;

      if (current.kind === SyntaxKind.FunctionType) {
        const callable = await project.checker.getTypeAtLocation(current);

        if (callable)
          for (const signature of await project.checker.getSignaturesOfType(
            callable,
            SignatureKind.Call,
          )) {
            const returned = await project.checker.getReturnTypeOfSignature(signature);

            if (await typeMatchesSymbols(returned, feedTypeSymbols)) {
              found = true;
              return;
            }
          }
      }

      const children: Node[] = [];

      current.forEachChild((child) => {
        children.push(child);
      });
      for (const child of children) await visit(child);
    };

    await visit(node);
    return found;
  };

  const provesPositionedFeedSignature = async (
    symbol: Symbol,
    visitedTypes = new Set<number>(),
  ): Promise<boolean> => {
    const target = await followAlias(symbol);

    if (visitedTypes.has(target.id)) return false;
    visitedTypes.add(target.id);

    for (const handle of target.declarations) {
      const declaration = (await handle.resolve(project)) as DeclarationNode | undefined;

      if (declaration?.kind !== SyntaxKind.TypeAliasDeclaration || !declaration.type) continue;

      const references: Symbol[] = [];
      let provesBranch = false;

      const walk = async (node: Node): Promise<void> => {
        if (node.kind === SyntaxKind.ConditionalType) {
          const conditional = node as TypeNode;

          if (
            (await isPositionedFeedConstraint(conditional.extendsType)) &&
            conditional.trueType &&
            (await typeNodeReturnsFeed(conditional.trueType))
          )
            provesBranch = true;
        }

        if (node.kind === SyntaxKind.TypeReference) {
          const name = (node as TypeNode).typeName;
          const referenced = name ? await project.checker.getSymbolAtLocation(name) : undefined;

          if (referenced) references.push(await followAlias(referenced));
        }

        const children: Node[] = [];

        node.forEachChild((child) => {
          children.push(child);
        });
        for (const child of children) await walk(child);
      };

      await walk(declaration.type);

      if (provesBranch) return true;

      for (const reference of references)
        if (await provesPositionedFeedSignature(reference, visitedTypes)) return true;
    }

    return false;
  };

  for (const target of importedApiTargets.values())
    if (await provesPositionedFeedSignature(target)) positionedFeedSignatureProved = true;

  const positionedDefinition = async (type: Type | undefined): Promise<boolean> => {
    if (!type || !(await typeMatchesSymbols(type, positionedStreamDefinitionSymbols))) return false;

    const kind = await project.checker.getPropertyOfType(type, "kind");
    const kindType = kind ? await project.checker.getTypeOfSymbol(kind) : undefined;

    if (!kind || !kindType || !(kindType.flags & TypeFlags.StringLiteral)) return false;

    for (const handle of kind.declarations) {
      const declaration = (await handle.resolve(project)) as DeclarationNode | undefined;
      const typeNode = declaration?.type as TypeNode | undefined;
      const literal = typeNode?.literal as LiteralNode | undefined;

      if (typeNode?.kind === SyntaxKind.LiteralType && literal?.text === "positioned-stream")
        return true;
    }

    return false;
  };

  const ordinaryStreamDefinition = async (type: Type | undefined): Promise<boolean> => {
    if (!type || !(await typeMatchesSymbols(type, streamDefinitionSymbols))) return false;

    const kind = await project.checker.getPropertyOfType(type, "kind");
    const kindType = kind ? await project.checker.getTypeOfSymbol(kind) : undefined;

    if (!kind || !kindType || !(kindType.flags & TypeFlags.StringLiteral)) return false;

    for (const handle of kind.declarations) {
      const declaration = (await handle.resolve(project)) as DeclarationNode | undefined;
      const typeNode = declaration?.type as TypeNode | undefined;
      const literal = typeNode?.literal as LiteralNode | undefined;

      if (typeNode?.kind === SyntaxKind.LiteralType && literal?.text === "stream") return true;
    }

    return false;
  };

  const isFeedAdapter = async (callee: Node, visited = new Set<number>()): Promise<boolean> => {
    if (callee.kind === SyntaxKind.PropertyAccessExpression) {
      const { expression, name } = callee as MemberAccessNode;

      if (expression?.kind !== SyntaxKind.Identifier || !name) return false;
      const receiver = await project.checker.getSymbolAtLocation(expression);
      const member = await project.checker.getSymbolAtLocation(name);

      return (
        !!receiver &&
        !!member &&
        adapterModules.has((await followAlias(receiver)).id) &&
        withAeoliaSymbols.has((await followAlias(member)).id)
      );
    }

    if (callee.kind !== SyntaxKind.Identifier) return false;
    const symbol = await project.checker.getSymbolAtLocation(callee);
    const target = symbol ? await followAlias(symbol) : undefined;

    if (!target || visited.has(target.id)) return false;
    if (withAeoliaSymbols.has(target.id)) return true;
    visited.add(target.id);

    if (target.declarations.length !== 1) return false;
    const declaration = (await target.declarations[0]!.resolve(project)) as
      | VariableDeclarationNode
      | undefined;

    if (
      declaration?.kind !== SyntaxKind.VariableDeclaration ||
      !declaration.initializer ||
      declaration.parent.kind !== SyntaxKind.VariableDeclarationList ||
      !(declaration.parent.flags & NodeFlags.Const)
    )
      return false;

    return isFeedAdapter(declaration.initializer, visited);
  };

  const importedApiOrigin = async (
    expression: Node,
    channel: boolean,
    visitedValues = new Set<number>(),
  ): Promise<{ readonly contract: Node; readonly apiType: Type } | undefined> => {
    if (expression.kind === SyntaxKind.Identifier) {
      const symbol = await project.checker.getSymbolAtLocation(expression);
      const target = symbol ? await followAlias(symbol) : undefined;

      if (!target || visitedValues.has(target.id)) return undefined;
      visitedValues.add(target.id);

      const resolved = await Promise.all(
        target.declarations.map((handle) => handle.resolve(project)),
      );

      if (resolved.length !== 1 || resolved[0]?.kind !== SyntaxKind.VariableDeclaration)
        return undefined;

      const declaration = resolved[0] as VariableDeclarationNode;
      const declarationList = declaration.parent;

      if (
        declaration.initializer &&
        declarationList.kind === SyntaxKind.VariableDeclarationList &&
        declarationList.flags & NodeFlags.Const
      ) {
        return importedApiOrigin(declaration.initializer, channel, visitedValues);
      }

      return undefined;
    }

    if (expression.kind !== SyntaxKind.CallExpression) return undefined;

    const call = expression as CallNode;
    const resolved = await project.checker.getResolvedSignature(call);
    const declaration = (await resolved?.declaration?.resolve(project)) as
      | DeclarationNode
      | undefined;

    if (!resolved || !declaration || !withAeoliaDeclarationKeys.has(nodeKey(declaration)))
      return undefined;

    if (call.arguments.length !== 2) return undefined;

    // The mapped API can lose its alias when instantiated. The callee must
    // still be the actual adapter, including when another function shares its type.
    if (!channel && !(await isFeedAdapter(call.expression))) return undefined;

    const apiType = await project.checker.getTypeAtLocation(expression);

    return apiType ? { contract: call.arguments[1]!, apiType } : undefined;
  };

  const importedApiMember = async (
    expression: Node,
    channel: boolean,
    visitedValues = new Set<number>(),
  ): Promise<
    | {
        readonly contract: Node;
        readonly apiType: Type;
        readonly memberName: string;
        readonly memberType: Type;
      }
    | undefined
  > => {
    if (expression.kind === SyntaxKind.Identifier) {
      const symbol = await project.checker.getSymbolAtLocation(expression);
      const target = symbol ? await followAlias(symbol) : undefined;

      if (!target || visitedValues.has(target.id)) return undefined;
      visitedValues.add(target.id);

      const resolved = await Promise.all(
        target.declarations.map((handle) => handle.resolve(project)),
      );

      if (resolved.length !== 1 || resolved[0]?.kind !== SyntaxKind.VariableDeclaration)
        return undefined;

      const declaration = resolved[0] as VariableDeclarationNode;
      const declarationList = declaration.parent;

      if (
        !declaration.initializer ||
        declarationList.kind !== SyntaxKind.VariableDeclarationList ||
        !(declarationList.flags & NodeFlags.Const)
      )
        return undefined;

      return importedApiMember(declaration.initializer, channel, visitedValues);
    }

    if (expression.kind !== SyntaxKind.PropertyAccessExpression) return undefined;

    const access = expression as MemberAccessNode;

    if (!access.expression || !access.name) return undefined;

    const origin = await importedApiOrigin(access.expression, channel);

    if (origin) {
      const rawReceiverType = await project.checker.getTypeAtLocation(access.expression);
      const receiverType = rawReceiverType
        ? await project.checker.getNonNullableType(rawReceiverType)
        : undefined;

      if (
        !receiverType ||
        !(await project.checker.isTypeAssignableTo(receiverType, origin.apiType)) ||
        !(await project.checker.isTypeAssignableTo(origin.apiType, receiverType))
      )
        return undefined;

      const member = await project.checker.getSymbolAtLocation(access.name);
      const selected = member
        ? await project.checker.getPropertyOfType(receiverType, member.name)
        : undefined;
      const memberType = selected ? await project.checker.getTypeOfSymbol(selected) : undefined;

      if (!member || !selected || selected.id !== member.id || !memberType) return undefined;

      return {
        contract: origin.contract,
        apiType: origin.apiType,
        memberName: member.name,
        memberType,
      };
    }

    const property = await project.checker.getSymbolAtLocation(access.name);

    if (!property) return undefined;

    const returnExpressions: Node[] = [];

    for (const handle of property.declarations) {
      const declaration = (await handle.resolve(project)) as FunctionNode | undefined;

      if (declaration?.kind !== SyntaxKind.GetAccessor || !declaration.body) continue;

      const statements = (declaration.body as BlockNode).statements;

      if (
        !statements ||
        statements.length !== 1 ||
        statements[0]?.kind !== SyntaxKind.ReturnStatement
      )
        continue;

      const returned = (statements[0] as ReturnNode).expression;

      if (returned) returnExpressions.push(returned);
    }

    if (returnExpressions.length !== 1) return undefined;

    return importedApiMember(returnExpressions[0]!, channel, visitedValues);
  };

  const actualImportedApiOperation = async (
    call: CallNode,
    resolvedKey: string,
  ): Promise<"positioned" | "ordinary" | "channel" | undefined> => {
    const channel = channelOperationDeclarations.has(resolvedKey);

    if (!channel && !positionedFeedSignatureProved) return undefined;

    const member = await importedApiMember(call.expression, channel);

    if (!member) return undefined;

    let matchedSignature = false;

    for (const signature of await project.checker.getSignaturesOfType(
      member.memberType,
      SignatureKind.Call,
    )) {
      const declaration = await signature.declaration?.resolve(project);

      if (!declaration || nodeKey(declaration) !== resolvedKey) continue;

      const returned = await project.checker.getReturnTypeOfSignature(signature);

      if (await typeMatchesSymbols(returned, channel ? channelViewSymbols : feedTypeSymbols))
        matchedSignature = true;
    }

    if (!matchedSignature) return undefined;

    const contractType = await project.checker.getTypeAtLocation(member.contract);
    const operationsMember = contractType
      ? await project.checker.getPropertyOfType(contractType, "operations")
      : undefined;
    const operationsType = operationsMember
      ? await project.checker.getTypeOfSymbol(operationsMember)
      : undefined;
    const operationMember = operationsType
      ? await project.checker.getPropertyOfType(operationsType, member.memberName)
      : undefined;
    const definitionType = operationMember
      ? await project.checker.getTypeOfSymbol(operationMember)
      : undefined;

    if (channel)
      return (await typeMatchesSymbols(definitionType, channelDefinitionSymbols))
        ? "channel"
        : undefined;

    if (await positionedDefinition(definitionType)) return "positioned";
    if (await ordinaryStreamDefinition(definitionType)) return "ordinary";
    return undefined;
  };

  const feedFunctionReturn = async (expression: Node): Promise<Node | undefined> => {
    if (expression.kind !== SyntaxKind.CallExpression) return undefined;

    const call = expression as CallNode;

    if (call.expression.kind !== SyntaxKind.Identifier || call.arguments.length !== 0)
      return undefined;

    const symbol = await project.checker.getSymbolAtLocation(call.expression);
    const target = symbol ? await followAlias(symbol) : undefined;

    if (!target) return undefined;

    const resolved = await Promise.all(
      target.declarations.map((handle) => handle.resolve(project)),
    );

    if (resolved.length !== 1 || resolved[0]?.kind !== SyntaxKind.VariableDeclaration)
      return undefined;

    const declaration = resolved[0] as VariableDeclarationNode;
    const declarationList = declaration.parent;
    const initializer = declaration.initializer as FunctionNode | undefined;

    if (
      !initializer ||
      declarationList.kind !== SyntaxKind.VariableDeclarationList ||
      !(declarationList.flags & NodeFlags.Const) ||
      (initializer.parameters?.length ?? 0) !== 0
    )
      return undefined;

    if (
      initializer.kind !== SyntaxKind.ArrowFunction &&
      initializer.kind !== SyntaxKind.FunctionExpression
    )
      return undefined;

    if (initializer.body?.kind !== SyntaxKind.Block) return initializer.body;

    const statements = (initializer.body as BlockNode).statements;

    if (statements?.length !== 1 || statements[0]?.kind !== SyntaxKind.ReturnStatement)
      return undefined;

    return (statements[0] as ReturnNode).expression;
  };

  const feedOrigin = async (
    expression: Node,
    visitedValues = new Set<number>(),
  ): Promise<"positioned" | "ordinary" | undefined> => {
    if (expression.kind === SyntaxKind.CallExpression) {
      const call = expression as CallNode;
      const resolved = await project.checker.getResolvedSignature(call);
      const declaration = (await resolved?.declaration?.resolve(project)) as
        | DeclarationNode
        | undefined;

      if (declaration) {
        const apiKind = await actualImportedApiOperation(call, nodeKey(declaration));

        if (apiKind && apiKind !== "channel") return apiKind;
      }

      const returned = await feedFunctionReturn(expression);

      return returned ? await feedOrigin(returned, visitedValues) : undefined;
    }

    if (expression.kind !== SyntaxKind.Identifier) return undefined;

    const symbol = await project.checker.getSymbolAtLocation(expression);
    const target = symbol ? await followAlias(symbol) : undefined;

    if (!target || visitedValues.has(target.id)) return undefined;
    visitedValues.add(target.id);

    const resolved = await Promise.all(
      target.declarations.map((handle) => handle.resolve(project)),
    );

    if (resolved.length !== 1 || resolved[0]?.kind !== SyntaxKind.VariableDeclaration)
      return undefined;

    const declaration = resolved[0] as VariableDeclarationNode;
    const declarationList = declaration.parent;

    if (
      !declaration.initializer ||
      declarationList.kind !== SyntaxKind.VariableDeclarationList ||
      !(declarationList.flags & NodeFlags.Const)
    )
      return undefined;

    return feedOrigin(declaration.initializer, visitedValues);
  };
  const isOptions = async (type: Type): Promise<boolean> => {
    const raw = await project.checker.getNonNullableType(type);
    const symbol = await raw?.getSymbol();

    return symbol !== undefined && optionSymbols.has(symbol.id);
  };

  const isInputless = async (type: Type): Promise<boolean> => {
    if (type.isUnionType()) {
      const members = await type.getTypes();

      for (const member of members) if (!(await isInputless(member))) return false;

      return members.length !== 0;
    }

    return Boolean(type.flags & (TypeFlags.Void | TypeFlags.Undefined));
  };

  const hasUnresolvedInput = async (type: Type): Promise<boolean> => {
    if (type.isUnionType() || type.isIntersectionType()) {
      const members = await type.getTypes();

      for (const member of members) if (await hasUnresolvedInput(member)) return true;

      return members.length === 0;
    }

    return (
      type.isErrorType() ||
      Boolean(type.flags & (TypeFlags.AnyOrUnknown | TypeFlags.Never | TypeFlags.Instantiable))
    );
  };

  const isBranded = async (type: Type): Promise<boolean> => {
    for (const property of await project.checker.getPropertiesOfType(type)) {
      for (const handle of property.declarations) {
        const declaration = (await handle.resolve(project)) as DeclarationNode | undefined;
        const name = declaration?.name as ComputedNameNode | undefined;

        if (name?.kind !== SyntaxKind.ComputedPropertyName || !name.expression) continue;

        const symbol = await project.checker.getSymbolAtLocation(name.expression);

        if (symbol && brands.has((await followAlias(symbol)).id)) return true;
      }
    }

    return false;
  };

  const optionsFirstDeclarations = new Map<string, boolean>();

  const declaresOptionsFirst = async (declaration: FunctionTypeNode): Promise<boolean> => {
    const first = declaration.parameters[0];

    if (!first?.type || first.dotDotDotToken) return false;

    const key = nodeKey(declaration);
    const cached = optionsFirstDeclarations.get(key);

    if (cached !== undefined) return cached;

    // A type parameter instantiated with options is still the operation's declared input.
    const declared = await project.checker.getTypeFromTypeNode(first.type);

    if (!declared) return false;

    const members = declared.isUnionType() ? await declared.getTypes() : [declared];
    let optionsFirst = members.length > 0;

    for (const member of members) {
      if (
        member.flags & TypeFlags.TypeParameter ||
        (!(await isOptions(member)) && !(await isBranded(member)))
      ) {
        optionsFirst = false;
        break;
      }
    }

    optionsFirstDeclarations.set(key, optionsFirst);
    return optionsFirst;
  };

  return async (filename, mapOffset) => {
    const bySpan: Record<string, OperationCallMetadata> = {};
    const diagnostics: CompilerDiagnostic[] = [];
    const source = await project.program.getSourceFile(filename);

    if (!source || declarations.size === 0) return { bySpan, diagnostics };

    const calls: CallNode[] = [];

    const collect = (node: Node): void => {
      if (node.kind === SyntaxKind.CallExpression) calls.push(node as CallNode);

      node.forEachChild(collect);
    };

    collect(source);

    for (const call of calls) {
      const callable = await project.checker.getTypeAtLocation(call.expression);

      if (!callable) continue;

      const resolved = await project.checker.getResolvedSignature(call);
      const resolvedDeclaration = (await resolved?.declaration?.resolve(project)) as
        | DeclarationNode
        | undefined;

      if (!resolvedDeclaration) continue;
      const resolvedKey = nodeKey(resolvedDeclaration);
      const kind = operationKinds.get(resolvedKey);
      const span = authoredSpan(call, source, mapOffset);
      const spanKey = String(span.start) + ":" + String(span.end);
      const retain = (argument?: "input" | "options"): void => {
        bySpan[spanKey] = {
          span,
          ...(kind === undefined ? {} : { kind }),
          ...(argument === undefined ? {} : { argument }),
        };
      };

      if (feedProjectDeclarations.has(resolvedKey)) {
        const receiver = (call.expression as MemberAccessNode).expression;
        const lineage = receiver ? await feedOrigin(receiver) : undefined;

        if (lineage === "positioned") bySpan[spanKey] = { span, kind: "feed" };
        continue;
      }

      const importedApiKind = await actualImportedApiOperation(call, resolvedKey);

      if (importedApiKind === "channel") {
        bySpan[spanKey] = { span, kind: "channel" };
        continue;
      }

      if (importedApiKind === "positioned") {
        bySpan[spanKey] = { span, kind: "feed" };
        continue;
      }

      if (
        importedApiKind === "ordinary" ||
        feedOperationDeclarations.has(resolvedKey) ||
        kind === "feed"
      )
        continue;

      if (!declarations.has(resolvedKey)) continue;

      if (
        call.arguments.length > 2 ||
        call.arguments.some((item) => item.kind === SyntaxKind.SpreadElement)
      )
        continue;

      if (call.arguments.length === 0) {
        if (kind) retain();
        continue;
      }

      const argument = call.arguments[0]!;
      const fault = (message: string): void => {
        diagnostics.push({ code: "HES-API-CALL", severity: "error", message, span });
      };
      const misplacedBrand =
        "This operation declares an input. Supply its input and queryOptions in separate arguments.";

      if (call.arguments.length === 2) {
        const options = await project.checker.getParameterType(resolved!, 1);

        if (!options || !(await isOptions(options))) {
          if (kind) retain();
          continue;
        }

        const type = await project.checker.getTypeAtLocation(argument);

        if (
          type &&
          !type.isErrorType() &&
          resolvedDeclaration.kind === SyntaxKind.FunctionType &&
          (await isBranded(type)) &&
          !(await declaresOptionsFirst(resolvedDeclaration as FunctionTypeNode))
        ) {
          const input = await project.checker.getParameterType(resolved!, 0);

          if (input && !(await hasUnresolvedInput(input)) && !(await isInputless(input))) {
            fault(misplacedBrand);
            continue;
          }
        }

        retain();
        continue;
      }

      const candidates: { input: Type; options: Type }[] = [];
      const optionsOnly: Type[] = [];

      for (const signature of await project.checker.getSignaturesOfType(
        callable,
        SignatureKind.Call,
      )) {
        const declaration = await signature.declaration?.resolve(project);

        if (!declaration || !declarations.has(nodeKey(declaration))) continue;

        const input = await project.checker.getParameterType(signature, 0);

        if (!input) continue;

        const functionType =
          declaration.kind === SyntaxKind.FunctionType
            ? (declaration as FunctionTypeNode)
            : undefined;
        const options = await project.checker.getParameterType(signature, 1);
        const definedOptions =
          options && (await isOptions(options))
            ? await project.checker.getNonNullableType(options)
            : undefined;
        const singleParameter =
          functionType?.parameters.length === 1 && !functionType.parameters[0]?.dotDotDotToken;

        if (!singleParameter && !definedOptions) continue;

        if (functionType && (await declaresOptionsFirst(functionType))) {
          optionsOnly.push(input);
        } else if (definedOptions) {
          candidates.push({ input, options: definedOptions });
        }
      }

      if (!candidates.length) {
        if (kind) retain();
        continue;
      }

      const type = await project.checker.getTypeAtLocation(argument);

      if (!type || type.isErrorType()) {
        if (kind) retain();
        continue;
      }

      const branded = await isBranded(type);
      let inputMatch = false;
      let optionsMatch = false;
      let inputless = true;

      for (const candidate of candidates) {
        inputMatch ||= await project.checker.isTypeAssignableTo(type, candidate.input);
        optionsMatch ||= await project.checker.isTypeAssignableTo(type, candidate.options);
        inputless &&= await isInputless(candidate.input);
      }

      if (branded) {
        if (!inputless) fault(misplacedBrand);
        else {
          let accepted = false;

          for (const options of optionsOnly)
            accepted ||= await project.checker.isTypeAssignableTo(type, options);

          if (accepted) retain("options");
          else fault("Supply options for this operation in the second argument.");
        }
      } else if (inputMatch) {
        retain("input");
      } else if (inputless && optionsMatch) {
        fault(
          optionsOnly.length
            ? "Use queryOptions for a single options argument, or pass undefined and options separately."
            : "Supply options for this operation in the second argument.",
        );
      } else if (optionsMatch) {
        fault(
          "This operation declares an input. Supply its input and options explicitly as two arguments.",
        );
      } else retain();
    }

    return { bySpan, diagnostics };
  };
}

function nodeKey(node: Node): string {
  const source = node.getSourceFile();

  return `${source.fileName.replaceAll("\\", "/").toLowerCase()}:${node.getStart(source)}:${node.end}`;
}

function authoredSpan(
  node: Node,
  source: SourceFile,
  mapOffset: (offset: number) => number,
): SourceSpan {
  const start = mapOffset(node.getStart(source));

  return { start, end: Math.max(start, mapOffset(node.end - 1) + 1) };
}
