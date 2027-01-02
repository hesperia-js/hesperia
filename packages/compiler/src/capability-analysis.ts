import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { absolutePathKey as key } from "./utils.ts";
import { parseSync } from "oxc-parser";
import { decodedMappings, TraceMap } from "@jridgewell/trace-mapping";
import { analyzeCapabilitySource, analyzeModule } from "./compilation.ts";
import type { CapabilityBindingKey, CapabilityBindingKeys } from "./resolve.ts";
import {
  ModuleResolver,
  type CapturedGeneratedAliasOrigin,
  type CapturedModuleSource,
  type CapturedPackageManifest,
  type ModuleResolutionEdge,
  sameModuleResolutionEdgeV2,
} from "./module-resolution.ts";
import type { ProjectCompilation } from "./project-compilation.ts";
import {
  inspectBrowserCompilationResolution,
  readBrowserCompilationResolution,
  type BrowserCompilationResolutionSnapshot,
} from "./typing-inputs.ts";
import {
  collectFiniteImportConstants,
  enumerateFiniteImportSpecifiers,
  enumerateFiniteStrings,
} from "./finite-imports.ts";
import {
  isCanonicalChild,
  type CanonicalChild,
  type CanonicalClassElement,
  type CanonicalExpression,
  type CanonicalModule,
  type CanonicalPattern,
  type CanonicalStatement,
  type CanonicalStatementBlock,
  type CanonicalImportSpecifier,
  type CompilerDiagnostic,
  type SourceSpan,
} from "./ir.ts";
import { analyzeRouteModule } from "./route-analysis.ts";
import type { RouteGuardArtifact, RouteSourceModule } from "./route-analysis.ts";
import type { RouteEmissionResult } from "./route-emission.ts";

/** One source module in the immutable browser checking snapshot. */
export interface CapabilitySourceModule {
  /** Authored or captured source identity resolved relative to the analysis root. */
  readonly filename: string;
  /** Captured authored text analyzed for browser capability reachability. */
  readonly source: string;
}

/** A capability diagnostic retains the source module owning the reported span. */
export interface CapabilityDiagnostic extends CompilerDiagnostic {
  /** Source file owning the diagnostic span. */
  readonly filename: string;
}

/** Generated module bytes supplied by the real Tooling emission caller. */
export interface GeneratedManagedProgramSource {
  readonly filename: string;
  readonly source: string;
}

declare const managedImportSiteBrand: unique symbol;

/** Opaque site issued only after the original browser compilation and resolver are revalidated. */
export interface ManagedImportSite {
  readonly [managedImportSiteBrand]: never;
}

/** The generated operation either has one authenticated site or retains its refusal diagnostics. */
export type ManagedImportVerification =
  | { readonly kind: "verified"; readonly site: ManagedImportSite }
  | { readonly kind: "unproved"; readonly diagnostics: readonly CapabilityDiagnostic[] };

/** One exact emitted artifact supplied by Tooling from the real build output. */
export interface FinalManagedByteRow {
  readonly artifactPath: string;
  readonly moduleUrl: string;
  readonly bytes: Uint8Array;
}

/** One raw source-map artifact from the same browser BuildResult as its JavaScript output. */
export interface FinalManagedSourceMapRow {
  readonly artifactPath: string;
  readonly moduleUrl: string;
  readonly bytes: Uint8Array;
}

export interface ManagedRouteGuardOutputImport {
  readonly from: string;
  readonly path: string;
  readonly kind: string;
  readonly external?: boolean;
}

export interface ManagedRouteGuardOutput {
  readonly outputUrl: string;
  readonly artifactPath: string;
  readonly metadataPath: string;
  readonly kind: string;
  readonly mediaType: string;
  /** SHA-256 hex of the exact served output bytes. */
  readonly sha256: string;
  readonly bytes: Uint8Array;
  readonly imports: readonly ManagedRouteGuardOutputImport[];
  readonly entryPoint?: string;
  /** Exact original non-map Bun BuildArtifact bytes. */
  readonly rawBytes: Uint8Array;
}

/**
 * One separately built route guard. This projection is descriptive; the Tooling producer must
 * obtain it from the actual route-build result reader before passing it to Compiler.
 */
export interface ManagedRouteGuardCohortInput {
  readonly routeFilename: string;
  readonly outputUrl: string;
  readonly code: string;
  readonly artifact: RouteGuardArtifact;
  readonly emission: RouteEmissionResult;
  readonly sourceModules: readonly RouteSourceModule[];
  readonly runtimeEntry: {
    readonly filename: string;
    readonly source: string;
    readonly digest: string;
  };
  readonly resolverEdges: readonly ModuleResolutionEdge[];
  readonly entryAssociation: {
    readonly requestedEntryPoint: string;
    readonly resolvedModuleId: string;
    readonly namespace: "hesperia-route";
  };
  readonly outputs: readonly ManagedRouteGuardOutput[];
  readonly servedMap: { readonly url: string; readonly bytes: Uint8Array };
  readonly rawSourceMaps?: readonly FinalManagedSourceMapRow[];
}

/** A captured source named by a linked map and its actual resolver edges. */
export interface RuntimeSourceIdentity {
  readonly filename: string;
  readonly digest: string;
  readonly incomingEdges: readonly ModuleResolutionEdge[];
}

/** One same-build physical Runtime output module, tied back to resolver-captured inputs. */
export interface RuntimeEntryModule {
  readonly artifactPath: string;
  readonly moduleUrl: string;
  readonly byteDigest: string;
  readonly sources: readonly RuntimeSourceIdentity[];
}

/** One parsed edge in the actual physical Runtime output graph. */
export interface RuntimeEntryImport {
  readonly importerArtifactPath: string;
  readonly importerUrl: string;
  readonly kind: "static" | "re-export" | "dynamic";
  readonly specifier?: string;
  readonly span: SourceSpan;
  readonly targetUrls: readonly string[];
}

/** The unique original source site that authorizes the managed loader boundary. */
export interface RuntimeManagedLoaderBoundary {
  readonly importerArtifactPath: string;
  readonly importerUrl: string;
  readonly span: SourceSpan;
  readonly source: {
    readonly filename: string;
    readonly sourceDigest: string;
    readonly span: SourceSpan;
  };
}

/** Authenticated package selection used by the generated physical Runtime entry. */
export interface RuntimePackageSelection {
  readonly issuerFilename: string;
  readonly issuerDigest: string;
  readonly requestSpecifier: "hesperia/runtime";
  readonly resolvedFilename: string;
  readonly resolvedDigest: string;
  readonly packageName: "hesperia";
  readonly packageSubpath: "./runtime";
  readonly packageManifest: string;
  readonly packageManifestDigest: string;
  readonly effectiveConditions: readonly string[];
  readonly conditionPath: readonly string[];
}

/** Captured development-only bootstrap request made by the same physical Runtime issuer. */
export interface RuntimeBootstrapPackageSelection {
  readonly issuerFilename: string;
  readonly issuerDigest: string;
  readonly requestSpecifier: "./application.ts" | "./application.js";
  readonly resolvedFilename: string;
  readonly resolvedDigest: string;
  readonly exportName: "bootstrapDevelopmentApplication";
}

/** Complete descriptive graph rooted at the one selected package Runtime entry. */
export interface RuntimeEntryClosure {
  readonly entry: { readonly artifactPath: string; readonly moduleUrl: string };
  readonly modules: readonly RuntimeEntryModule[];
  readonly imports: readonly RuntimeEntryImport[];
  readonly managedLoader: RuntimeManagedLoaderBoundary;
  readonly packageSelection: RuntimePackageSelection;
  readonly bootstrapPackageSelection: RuntimeBootstrapPackageSelection;
  readonly closureHash: string;
}

/** Descriptive projection for a later candidate; it does not carry issuance authority. */
export type RuntimeClosureReference = RuntimeEntryClosure;

/** Candidate edge to one exact member of the parent's retained original Runtime closure. */
export interface PreloadedRuntimeImport {
  readonly importerArtifactPath: string;
  readonly importerUrl: string;
  readonly kind: "static" | "re-export" | "dynamic";
  readonly specifier: string;
  readonly span: SourceSpan;
  readonly targetUrl: string;
  readonly target: {
    readonly artifactPath: string;
    readonly byteDigest: string;
    readonly sources: readonly RuntimeSourceIdentity[];
  };
}

declare const physicalRuntimeClosureResultBrand: unique symbol;

/** Runtime closure analysis is descriptive and remains bound to its original compiler attempt. */
export type PhysicalRuntimeClosureResult =
  | {
      readonly [physicalRuntimeClosureResultBrand]: never;
      readonly kind: "complete";
      readonly closure: RuntimeEntryClosure;
      readonly diagnostics: readonly [];
    }
  | {
      readonly kind: "unproved";
      readonly diagnostics: readonly CapabilityDiagnostic[];
    };

/** One import site parsed from final emitted bytes. */
export interface FinalManagedByteImport {
  readonly importerArtifactPath: string;
  readonly importerUrl: string;
  readonly kind: "static" | "re-export" | "dynamic";
  readonly specifier?: string;
  readonly span: SourceSpan;
  readonly targetUrls: readonly string[];
  readonly sourceSiteTextMatch: boolean;
}

/** One string literal found by parsing the exact final UTF-8 JavaScript bytes. */
export interface FinalManagedJavaScriptReferenceLiteral {
  readonly kind: "string-literal" | "import-specifier";
  readonly decodedValue: string;
  /** OXC parser byte coordinates into the exact UTF-8 source. */
  readonly tokenSpan: SourceSpan;
  /** Present only when this literal is the source of a native import expression/declaration. */
  readonly importSpan?: SourceSpan;
  /** Present for an imported local binding, paired to its actual static ImportDeclaration. */
  readonly bindingName?: string;
  readonly bindingSpan?: SourceSpan;
}

export interface FinalManagedImportExpressionSite {
  /** OXC byte offsets used to join the exact final/native import edge. */
  readonly byteSpan: SourceSpan;
  /** UTF-16 offsets used by compiler producer site identities. */
  readonly span: SourceSpan;
  readonly operandByteSpan: SourceSpan;
  readonly operandSpan: SourceSpan;
  /** Exact source text of the original import operand, including its syntax. */
  readonly operandText: string;
  readonly literalValue?: string;
}

/** One compiler-owned native import reservation literal from the exact generated factory AST. */
export interface FinalManagedNativeUseReservation {
  readonly siteId: string;
  readonly tokenSpan: SourceSpan;
  readonly callSpan: SourceSpan;
  readonly specifier: string;
  readonly specifierSpan: SourceSpan;
  readonly guardSpecifierSpan: SourceSpan;
  readonly importSpan: SourceSpan;
}

/** Exact OXC spans for the generated factory's synchronous private use boundary. */
export interface FinalManagedNativeUseFactoryScope {
  readonly functionSpan: SourceSpan;
  readonly enterCallSpan: SourceSpan;
  readonly leaveCallSpan: SourceSpan;
}

/** Exact parser evidence for one compiler-generated qualified child-entry call. */
export interface FinalManagedQualifiedNativeUseCall {
  readonly edgeId: string;
  readonly wrapperSpan: SourceSpan;
  readonly markerSpan: SourceSpan;
  readonly invocationSpan: SourceSpan;
  readonly callerFunctionSpan: SourceSpan;
  readonly calleeFunctionSpan: SourceSpan;
}

export interface FinalManagedQualifiedNativeUseCallInput {
  readonly edgeId: string;
  readonly portName: string;
  readonly parentSpanName: string;
  readonly callerName: string;
  readonly calleeName: string;
}

/** Producer-owned native loader site whose original declaration is still available. */
export interface FinalManagedNativeProducerUseSite {
  readonly declarationKey: string;
  readonly siteId: string;
  readonly siteIdSpan: SourceSpan;
  readonly specifier: string;
  readonly specifierSpan: SourceSpan;
  readonly importSpan: SourceSpan;
  readonly callableIdentifier: string;
  readonly callableSpan: SourceSpan;
  readonly nativeUsePortName: string;
  readonly nativeUseSpanName?: string;
  readonly nativeUsePermitName?: string;
}

export type FinalManagedFunctionCreationRole =
  | "component-inline"
  | "compatible-helper"
  | "rebind-reader"
  | "rebind-result";

export type FinalManagedFunctionCreationPlacement =
  | "direct-expression"
  | "post-binding"
  | "post-declaration"
  | "property-value";

export type FinalManagedFunctionKind =
  | "FunctionDeclaration"
  | "FunctionExpression"
  | "ArrowFunctionExpression";

export type FinalManagedFunctionCallableKind = "direct-expression" | "property-value" | "binding";

export type FinalManagedFunctionOwnerKind = "owner-binding" | "owner-local" | "environment-read";

/** Compiler-owned creation description joined to one exact final AST operation. */
export interface FinalManagedFunctionCreationInput {
  readonly siteId: string;
  readonly componentPreservation: string;
  readonly role: FinalManagedFunctionCreationRole;
  readonly placement: FinalManagedFunctionCreationPlacement;
  readonly functionKind: FinalManagedFunctionKind;
  readonly callableKind: FinalManagedFunctionCallableKind;
  readonly callableName?: string;
  readonly functionName?: string;
  readonly ownerKind: FinalManagedFunctionOwnerKind;
  readonly ownerName?: string;
  readonly ownerSlot?: string;
}

/** Exact own compatible-options manifest expected for one analyzed component. */
export interface FinalManagedFunctionCreationManifestInput {
  readonly componentPreservation: string;
  readonly siteIds: readonly string[];
}

/** Parsed UTF-8 byte coordinates for one actual function-capture operation. */
export interface FinalManagedFunctionCreationEvidence {
  readonly siteId: string;
  readonly componentPreservation: string;
  readonly operationSpan: SourceSpan;
  readonly siteIdTokenSpan: SourceSpan;
  readonly functionSpan: SourceSpan;
}

/** Parsed source coordinates for a component's runtime-visible private creation manifest. */
export interface FinalManagedFunctionCreationManifestEvidence {
  readonly componentPreservation: string;
  readonly siteIds: readonly string[];
  readonly siteIdTokenSpans: readonly SourceSpan[];
  readonly rebindName: string;
  readonly compatibleOptionsSpan: SourceSpan;
  readonly manifestPropertySpan: SourceSpan;
  readonly siteIdsSpan: SourceSpan;
}

/** Closed parser result tying capture calls and manifests to the same final emitted factory. */
export interface FinalManagedFunctionCreationsEvidence {
  readonly creations: readonly FinalManagedFunctionCreationEvidence[];
  readonly manifests: readonly FinalManagedFunctionCreationManifestEvidence[];
}

/**
 * Parse final JavaScript with the same parser used for the managed import inventory and return
 * exact string-literal/import source spans. Callers must still join these spans to a genuine
 * producer source and source-map chain before treating one as an allowed changed reference.
 */
export function readFinalManagedJavaScriptReferenceLiterals(
  filename: string,
  source: string,
): readonly FinalManagedJavaScriptReferenceLiteral[] | undefined {
  return managedReferenceLiterals(filename, source, false);
}

function managedReferenceLiterals(
  filename: string,
  source: string,
  authoredStartup: boolean,
): readonly FinalManagedJavaScriptReferenceLiteral[] | undefined {
  try {
    const bytes = new TextEncoder().encode(source);
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);

    if (decoded !== source) return undefined;

    const parsed = parseManagedProgram(filename, source, authoredStartup);

    if (parsed.diagnostics.length > 0) return undefined;

    const bySpan = new Map<string, FinalManagedJavaScriptReferenceLiteral>();
    const add = (
      literal: AstRecord,
      kind: FinalManagedJavaScriptReferenceLiteral["kind"],
      importSpan?: SourceSpan,
      bindingName?: string,
      bindingSpan?: SourceSpan,
    ): void => {
      const value = astStringLiteral(literal);
      const span = astSpan(literal);

      if (
        value === undefined ||
        !validByteSpanInSource(bytes, span) ||
        (bindingSpan !== undefined && !validByteSpanInSource(bytes, bindingSpan))
      )
        return;

      const key = `${span.start}:${span.end}:${kind}:${bindingName ?? ""}:${bindingSpan?.start ?? ""}`;

      bySpan.set(
        key,
        Object.freeze({
          kind,
          decodedValue: value,
          tokenSpan: span,
          ...(importSpan ? { importSpan: Object.freeze({ ...importSpan }) } : {}),
          ...(bindingName ? { bindingName } : {}),
          ...(bindingSpan ? { bindingSpan: Object.freeze({ ...bindingSpan }) } : {}),
        }),
      );
    };

    walkAst(parsed.program, (node) => {
      if (astStringLiteral(node) !== undefined) add(node, "string-literal");

      if (node.type === "ImportExpression") {
        const sourceNode = astRecord(node.source);

        if (sourceNode) add(sourceNode, "import-specifier", astSpan(node));
      }
    });

    for (const statement of astArray(parsed.program.body) ?? []) {
      const node = astRecord(statement);

      if (!node) continue;

      if (
        node.type !== "ImportDeclaration" &&
        node.type !== "ExportNamedDeclaration" &&
        node.type !== "ExportAllDeclaration"
      )
        continue;

      const sourceNode = astRecord(node.source);

      if (!sourceNode) continue;
      const importSpan = astSpan(node);
      const specifiers = astArray(node.specifiers) ?? [];
      const bindings = specifiers.flatMap((value) => {
        const specifier = astRecord(value);

        if (specifier?.type !== "ImportSpecifier") return [];
        const local = astRecord(specifier.local);
        const name = astIdentifierName(local);

        return local && name ? [{ name, span: astSpan(local) }] : [];
      });

      if (bindings.length > 0) {
        for (const binding of bindings)
          add(sourceNode, "import-specifier", importSpan, binding.name, binding.span);
      } else {
        add(sourceNode, "import-specifier", importSpan);
      }
    }

    return Object.freeze(
      [...bySpan.values()].sort(
        (left, right) =>
          left.tokenSpan.start - right.tokenSpan.start ||
          left.tokenSpan.end - right.tokenSpan.end ||
          left.kind.localeCompare(right.kind),
      ),
    );
  } catch {
    return undefined;
  }
}

/** Read exact native ImportExpression and operand spans from one captured source string. */
export function readFinalManagedImportExpressionSites(
  filename: string,
  source: string,
): readonly FinalManagedImportExpressionSite[] | undefined {
  try {
    const bytes = new TextEncoder().encode(source);

    if (new TextDecoder("utf-8", { fatal: true }).decode(bytes) !== source) return undefined;
    const parsed = parseManagedProgram(filename, source);

    if (parsed.diagnostics.length > 0) return undefined;
    const result: FinalManagedImportExpressionSite[] = [];
    let invalidSite = false;

    walkAst(parsed.program, (node) => {
      if (node.type !== "ImportExpression") return;
      const operand = astRecord(node.source);

      if (!operand) {
        invalidSite = true;
        return;
      }

      const expressionByteSpan = astSpan(node);
      const operandByteSpan = astSpan(operand);

      if (
        !validByteSpanInSource(bytes, expressionByteSpan) ||
        !validByteSpanInSource(bytes, operandByteSpan)
      ) {
        invalidSite = true;
        return;
      }

      const expressionSpan = exactUtf16SpanFromByteSpan(source, expressionByteSpan);
      const operandSpan = exactUtf16SpanFromByteSpan(source, operandByteSpan);

      if (!expressionSpan || !operandSpan) {
        invalidSite = true;
        return;
      }

      const literalValue = astStringLiteral(operand);

      result.push(
        Object.freeze({
          byteSpan: Object.freeze({ ...expressionByteSpan }),
          span: expressionSpan,
          operandByteSpan: Object.freeze({ ...operandByteSpan }),
          operandSpan,
          operandText: source.slice(operandSpan.start, operandSpan.end),
          ...(literalValue !== undefined ? { literalValue } : {}),
        }),
      );
    });
    if (invalidSite) return undefined;
    return Object.freeze(
      result.sort(
        (left, right) =>
          left.byteSpan.start - right.byteSpan.start || left.byteSpan.end - right.byteSpan.end,
      ),
    );
  } catch {
    return undefined;
  }
}

function exactUtf16SpanFromByteSpan(source: string, span: SourceSpan): SourceSpan | undefined {
  const bytes = new TextEncoder().encode(source);

  if (!validByteSpanInSource(bytes, span)) return undefined;
  const toUtf16Offset = (offset: number): number | undefined => {
    try {
      const prefix = bytes.subarray(0, offset);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(prefix);

      return sameBytes(new TextEncoder().encode(text), prefix) ? text.length : undefined;
    } catch {
      return undefined;
    }
  };
  const start = toUtf16Offset(span.start);
  const end = toUtf16Offset(span.end);

  return start === undefined || end === undefined ? undefined : Object.freeze({ start, end });
}

/**
 * Find native site IDs only when a literal is the second argument to the compiler-generated
 * private-port `reserve` call inside the lexical scope of its generated factory parameter.
 */
export function readFinalManagedNativeUseReservations(
  filename: string,
  source: string,
): readonly FinalManagedNativeUseReservation[] | undefined {
  try {
    const bytes = new TextEncoder().encode(source);

    if (new TextDecoder("utf-8", { fatal: true }).decode(bytes) !== source) return undefined;
    const parsed = parseManagedProgram(filename, source);

    if (parsed.diagnostics.length > 0) return undefined;
    const reservations: {
      readonly siteId: string;
      readonly tokenSpan: SourceSpan;
      readonly callSpan: SourceSpan;
      readonly call: AstRecord;
    }[] = [];
    const visit = (value: unknown, inheritedPorts: ReadonlySet<string>): void => {
      if (Array.isArray(value)) {
        for (const item of value) visit(item, inheritedPorts);
        return;
      }

      const node = astRecord(value);

      if (!node) return;
      let activePorts = inheritedPorts;

      if (
        ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(
          String(node.type),
        )
      ) {
        const params = astArray(node.params) ?? [];
        const names = new Set(inheritedPorts);

        for (const parameter of params) {
          const pattern = astRecord(parameter);
          const name = astIdentifierName(pattern);

          if (name?.startsWith("__compatibleModuleUsePort")) names.add(name);
        }

        activePorts = names;
      }

      if (node.type === "CallExpression") {
        const callee = astRecord(node.callee);
        const receiver =
          callee?.type === "MemberExpression" && callee.computed !== true
            ? astIdentifierName(callee.object)
            : undefined;
        const method = astIdentifierName(callee?.property);
        const args = astArray(node.arguments) ?? [];
        const first = astIdentifierName(args[0]);
        const siteId = astStringLiteral(args[1]);
        const tokenNode = astRecord(args[1]);

        if (
          receiver &&
          activePorts.has(receiver) &&
          method === "reserve" &&
          first?.startsWith("__hesperiaNativeUseSpan") &&
          siteId &&
          /^[0-9a-f]{64}$/u.test(siteId) &&
          tokenNode
        ) {
          const tokenSpan = astSpan(tokenNode);
          const callSpan = astSpan(node);

          if (validByteSpanInSource(bytes, tokenSpan) && validByteSpanInSource(bytes, callSpan))
            reservations.push(Object.freeze({ siteId, tokenSpan, callSpan, call: node }));
        }
      }

      for (const [name, child] of Object.entries(node))
        if (name !== "loc" && name !== "comments" && name !== "tokens") visit(child, activePorts);
    };

    visit(parsed.program, new Set());
    const parents = new WeakMap<object, AstRecord>();
    const connectParents = (value: unknown, parent?: AstRecord): void => {
      if (Array.isArray(value)) {
        for (const item of value) connectParents(item, parent);
        return;
      }

      const node = astRecord(value);

      if (!node) return;
      if (parent) parents.set(node, parent);

      for (const [name, child] of Object.entries(node))
        if (name !== "loc" && name !== "comments" && name !== "tokens") connectParents(child, node);
    };

    connectParents(parsed.program);
    const complete: FinalManagedNativeUseReservation[] = [];

    for (const reservation of reservations) {
      let current: AstRecord | undefined = reservation.call;
      let importExpression: AstRecord | undefined;
      let importIifeCall: AstRecord | undefined;

      while (current) {
        const parent: AstRecord | undefined = parents.get(current);

        if (parent?.type === "CallExpression") {
          const callee = astUnparenthesized(parent.callee);

          if (callee?.type === "ArrowFunctionExpression") {
            const imports: AstRecord[] = [];

            walkAst(callee.body, (node) => {
              if (node.type === "ImportExpression") imports.push(node);
            });

            if (imports.length === 1) {
              importExpression = imports[0];
              importIifeCall = parent;
            }

            break;
          }
        }

        current = parent;
      }

      const sourceNode = astRecord(importExpression?.source);
      const specifier = astStringLiteral(sourceNode);

      if (!importExpression || !sourceNode || !specifier || !importIifeCall) return undefined;

      if (
        !isExactTrackedNativeUseIife(
          importIifeCall,
          reservation.call,
          reservation.siteId,
          importExpression,
        )
      )
        return undefined;

      const specifierSpan = astSpan(sourceNode);
      const importSpan = astSpan(importExpression);
      let branch: AstRecord | undefined = importIifeCall;
      let guardSpecifier: AstRecord | undefined;

      while (branch) {
        const parent: AstRecord | undefined = parents.get(branch);

        if (!parent) break;

        if (parent.type === "ConditionalExpression" && parent.consequent === branch) {
          const test = astRecord(parent.test);
          const right = astRecord(test?.right);

          if (
            test?.type === "BinaryExpression" &&
            test.operator === "===" &&
            astStringLiteral(right) === specifier &&
            astIdentifierName(test.left)
          )
            guardSpecifier = right;

          break;
        }

        branch = parent;
      }

      if (!guardSpecifier) return undefined;
      const guardSpecifierSpan = astSpan(guardSpecifier);

      if (!validByteSpanInSource(bytes, specifierSpan) || !validByteSpanInSource(bytes, importSpan))
        return undefined;

      if (!validByteSpanInSource(bytes, guardSpecifierSpan)) return undefined;
      complete.push(
        Object.freeze({
          siteId: reservation.siteId,
          tokenSpan: reservation.tokenSpan,
          callSpan: reservation.callSpan,
          specifier,
          specifierSpan,
          guardSpecifierSpan,
          importSpan,
        }),
      );
    }

    return Object.freeze(
      complete.sort((left, right) => left.tokenSpan.start - right.tokenSpan.start),
    );
  } catch {
    return undefined;
  }
}

function isExactTrackedNativeUseIife(
  iifeCall: AstRecord,
  reservationCall: AstRecord,
  siteId: string,
  importExpression: AstRecord,
): boolean {
  const arrow = astUnparenthesized(iifeCall.callee);
  const body = arrow && directStatements(arrow.body);
  const args = astArray(iifeCall.arguments) ?? [];

  if (
    arrow?.type !== "ArrowFunctionExpression" ||
    arrow.async === true ||
    arrow.generator === true ||
    args.length !== 0 ||
    !body ||
    body.length !== 5
  )
    return false;

  const ticketStatement = body[0]!;
  const ticketDeclarators = astArray(ticketStatement.declarations) ?? [];
  const ticketDeclarator =
    ticketDeclarators.length === 1 ? astRecord(ticketDeclarators[0]) : undefined;
  const ticketName = astIdentifierName(ticketDeclarator?.id);
  const reserve = astRecord(ticketDeclarator?.init);
  const reserveCallee = astRecord(reserve?.callee);
  const portName = astIdentifierName(reserveCallee?.object);
  const reserveArgs = astArray(reserve?.arguments) ?? [];
  const spanName = astIdentifierName(reserveArgs[0]);
  const reservedSiteId = astStringLiteral(reserveArgs[1]);
  const promiseStatement = body[1]!;
  const promiseDeclarators = astArray(promiseStatement.declarations) ?? [];
  const promiseDeclarator =
    promiseDeclarators.length === 1 ? astRecord(promiseDeclarators[0]) : undefined;
  const promiseName = astIdentifierName(promiseDeclarator?.id);

  if (
    ticketStatement.type !== "VariableDeclaration" ||
    ticketStatement.kind !== "const" ||
    ticketDeclarators.length !== 1 ||
    !ticketName ||
    reserve?.type !== "CallExpression" ||
    reserveCallee?.type !== "MemberExpression" ||
    reserveCallee.computed === true ||
    astIdentifierName(reserveCallee.property) !== "reserve" ||
    !portName?.startsWith("__compatibleModuleUsePort") ||
    !spanName?.startsWith("__hesperiaNativeUseSpan") ||
    reserveArgs.length !== 2 ||
    reservedSiteId !== siteId ||
    promiseStatement.type !== "VariableDeclaration" ||
    promiseStatement.kind !== "let" ||
    promiseDeclarators.length !== 1 ||
    !promiseName ||
    (promiseDeclarator?.init !== null && promiseDeclarator?.init !== undefined)
  )
    return false;

  const importTry = body[2]!;
  const importTryBlock = directStatements(importTry.block);
  const assignmentStatement = importTryBlock?.length === 1 ? importTryBlock[0] : undefined;
  const assignment = astRecord(assignmentStatement?.expression);
  const errorHandler = astRecord(importTry.handler);
  const errorName = astIdentifierName(errorHandler?.param);
  const errorStatements = errorHandler && directStatements(errorHandler.body);
  const reportTry = errorStatements?.length === 2 ? errorStatements[0] : undefined;
  const reportTryBlock = reportTry && directStatements(reportTry.block);
  const reportCall = astRecord(
    reportTryBlock?.length === 1 ? reportTryBlock[0]?.expression : undefined,
  );
  const reportCallee = astRecord(reportCall?.callee);
  const reportArgs = astArray(reportCall?.arguments) ?? [];
  const reportCatch = astRecord(reportTry?.handler);
  const originalThrow = astRecord(errorStatements?.[1]?.argument);

  if (
    importTry.type !== "TryStatement" ||
    (importTry.finalizer !== undefined && importTry.finalizer !== null) ||
    !importTryBlock ||
    importTryBlock.length !== 1 ||
    assignmentStatement?.type !== "ExpressionStatement" ||
    assignment?.type !== "AssignmentExpression" ||
    assignment.operator !== "=" ||
    astIdentifierName(assignment.left) !== promiseName ||
    assignment.right !== importExpression ||
    !errorHandler ||
    !errorName ||
    errorStatements?.length !== 2 ||
    reportTry?.type !== "TryStatement" ||
    !reportTryBlock ||
    reportTryBlock.length !== 1 ||
    reportCall?.type !== "CallExpression" ||
    reportCallee?.type !== "MemberExpression" ||
    reportCallee.computed === true ||
    astIdentifierName(reportCallee.object) !== portName ||
    astIdentifierName(reportCallee.property) !== "threw" ||
    (reportTry.finalizer !== undefined && reportTry.finalizer !== null) ||
    reportArgs.length !== 2 ||
    astIdentifierName(reportArgs[0]) !== ticketName ||
    astIdentifierName(reportArgs[1]) !== errorName ||
    reportCatch?.type !== "CatchClause" ||
    (reportCatch.param !== undefined && reportCatch.param !== null) ||
    directStatements(reportCatch.body)?.length !== 0 ||
    errorStatements[1]?.type !== "ThrowStatement" ||
    astIdentifierName(originalThrow) !== errorName
  )
    return false;

  const observeTry = body[3]!;
  const observeBlock = directStatements(observeTry.block);
  const observeStatement = observeBlock?.length === 1 ? observeBlock[0] : undefined;
  const observeCall = astRecord(observeStatement?.expression);
  const observeCallee = astRecord(observeCall?.callee);
  const observeArgs = astArray(observeCall?.arguments) ?? [];
  const observeCatch = astRecord(observeTry.handler);
  const returnStatement = body[4]!;

  return (
    observeTry.type === "TryStatement" &&
    (observeTry.finalizer === undefined || observeTry.finalizer === null) &&
    observeBlock?.length === 1 &&
    observeStatement?.type === "ExpressionStatement" &&
    observeCall?.type === "CallExpression" &&
    observeCallee?.type === "MemberExpression" &&
    observeCallee.computed !== true &&
    astIdentifierName(observeCallee.object) === portName &&
    astIdentifierName(observeCallee.property) === "observe" &&
    observeArgs.length === 2 &&
    astIdentifierName(observeArgs[0]) === ticketName &&
    astIdentifierName(observeArgs[1]) === promiseName &&
    observeCatch?.type === "CatchClause" &&
    (observeCatch.param !== undefined && observeCatch.param !== null) === false &&
    (observeTry.finalizer === undefined || observeTry.finalizer === null) &&
    directStatements(observeCatch.body)?.length === 0 &&
    returnStatement.type === "ReturnStatement" &&
    astIdentifierName(returnStatement.argument) === promiseName &&
    reservationCall === reserve
  );
}

/** Validate the exact emitted compatible factory entry and its synchronous finally exit. */
export function readFinalManagedNativeUseFactoryScope(
  filename: string,
  source: string,
  factoryName: string,
  portName: string,
  spanName: string,
): FinalManagedNativeUseFactoryScope | undefined {
  try {
    const bytes = new TextEncoder().encode(source);

    if (new TextDecoder("utf-8", { fatal: true }).decode(bytes) !== source) return undefined;
    const parsed = parseManagedProgram(filename, source);

    if (parsed.diagnostics.length > 0) return undefined;
    const declarations: AstRecord[] = [];

    walkAst(parsed.program, (node) => {
      if (node.type === "FunctionDeclaration" && astIdentifierName(node.id) === factoryName)
        declarations.push(node);
    });
    if (declarations.length !== 1) return undefined;
    const declaration = declarations[0]!;

    if (
      declaration.async === true ||
      declaration.generator === true ||
      !(astArray(declaration.params) ?? []).some(
        (parameter) => astIdentifierName(parameter) === portName,
      )
    )
      return undefined;

    const body = astRecord(declaration.body);
    const statements = astArray(body?.body) ?? [];
    const entryStatement = astRecord(statements[0]);
    const entryDeclaration = astRecord(astArray(entryStatement?.declarations)?.[0]);
    const entryCall = astRecord(entryDeclaration?.init);
    const entryCallee = astRecord(entryCall?.callee);
    const entryArguments = astArray(entryCall?.arguments) ?? [];

    if (
      entryStatement?.type !== "VariableDeclaration" ||
      astIdentifierName(entryDeclaration?.id) !== spanName ||
      entryCallee?.type !== "MemberExpression" ||
      entryCallee.computed === true ||
      astIdentifierName(entryCallee.object) !== portName ||
      astIdentifierName(entryCallee.property) !== "enter" ||
      astIdentifierName(entryArguments[0]) !== factoryName ||
      statements.length !== 3
    )
      return undefined;

    const finalStatement = astRecord(statements[2]);

    if (finalStatement?.type !== "TryStatement" || !finalStatement.finalizer) return undefined;
    const finalizerBody = astArray(astRecord(finalStatement.finalizer)?.body) ?? [];
    const guardedLeave = astRecord(finalizerBody[0]);

    if (
      finalizerBody.length !== 1 ||
      guardedLeave?.type !== "TryStatement" ||
      !guardedLeave.handler
    )
      return undefined;

    const leaves: AstRecord[] = [];

    walkAst(guardedLeave.block, (node) => {
      if (node.type !== "CallExpression") return;
      const callee = astRecord(node.callee);
      const args = astArray(node.arguments) ?? [];

      if (
        callee?.type === "MemberExpression" &&
        callee.computed !== true &&
        astIdentifierName(callee.object) === portName &&
        astIdentifierName(callee.property) === "leave" &&
        args.length === 2 &&
        astIdentifierName(args[0]) === spanName &&
        astIdentifierName(args[1])
      )
        leaves.push(node);
    });
    if (leaves.length !== 1) return undefined;
    const functionSpan = astSpan(declaration);
    const enterCallSpan = astSpan(entryCall!);
    const leaveCallSpan = astSpan(leaves[0]!);

    if (
      ![functionSpan, enterCallSpan, leaveCallSpan].every((span) =>
        validByteSpanInSource(bytes, span),
      )
    )
      return undefined;

    return Object.freeze({ functionSpan, enterCallSpan, leaveCallSpan });
  } catch {
    return undefined;
  }
}

/** Validate each emitted pending-child wrapper against the exact callable and port scopes. */
export function readFinalManagedQualifiedNativeUseCalls(
  filename: string,
  source: string,
  expectedEdges: readonly FinalManagedQualifiedNativeUseCallInput[],
): readonly FinalManagedQualifiedNativeUseCall[] | undefined {
  try {
    const bytes = new TextEncoder().encode(source);

    if (new TextDecoder("utf-8", { fatal: true }).decode(bytes) !== source) return undefined;
    const parsed = parseManagedProgram(filename, source);

    if (parsed.diagnostics.length > 0) return undefined;
    const parents = new WeakMap<object, AstRecord>();
    const connected = new WeakSet<object>();
    const nodes: AstRecord[] = [];
    const connect = (value: unknown, parent?: AstRecord): void => {
      if (Array.isArray(value)) {
        for (const item of value) connect(item, parent);
        return;
      }

      const node = astRecord(value);

      if (!node || connected.has(node)) return;
      connected.add(node);
      nodes.push(node);
      if (parent) parents.set(node, parent);

      for (const [name, child] of Object.entries(node))
        if (name !== "loc" && name !== "comments" && name !== "tokens") connect(child, node);
    };

    connect(parsed.program);
    const generatedEdgeMarkers = nodes.flatMap((node) => {
      if (node.type !== "VariableDeclarator") return [];
      const name = astIdentifierName(node.id);
      const edgeId = astStringLiteral(node.init);

      return name?.startsWith("__hesperiaQualifiedUseEdge") &&
        edgeId &&
        /^[0-9a-f]{64}$/u.test(edgeId)
        ? [{ name, edgeId }]
        : [];
    });
    const expectedIds = new Set(expectedEdges.map((edge) => edge?.edgeId));

    if (
      generatedEdgeMarkers.length !== expectedEdges.length ||
      expectedIds.size !== expectedEdges.length ||
      generatedEdgeMarkers.some((marker) => !expectedIds.has(marker.edgeId))
    )
      return undefined;

    const stringLiterals = readFinalManagedJavaScriptReferenceLiterals(filename, source);

    if (!stringLiterals) return undefined;

    const functionLike = (node: AstRecord): boolean =>
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression";
    const functionName = (node: AstRecord): string | undefined => {
      const ownName = astIdentifierName(node.id);

      if (ownName) return ownName;
      const parent = parents.get(node);

      if (parent?.type === "VariableDeclarator") return astIdentifierName(parent.id);
      if (parent?.type === "AssignmentExpression") return astIdentifierName(parent.left);
      return undefined;
    };
    const entryFor = (
      node: AstRecord,
      name: string,
      portName: string,
      spanName?: string,
    ): boolean => {
      const body = astRecord(node.body);
      const statements = astArray(body?.body)?.map(astRecord);

      if (!statements || statements.length !== 3) return false;
      const entryStatement = statements[0];
      const entryDeclaration = astRecord(astArray(entryStatement?.declarations)?.[0]);
      const entryCall = astRecord(entryDeclaration?.init);
      const entryCallee = astRecord(entryCall?.callee);
      const entryArguments = astArray(entryCall?.arguments) ?? [];
      const span = astIdentifierName(entryDeclaration?.id);

      if (
        entryStatement?.type !== "VariableDeclaration" ||
        entryStatement.kind !== "const" ||
        !span ||
        (spanName !== undefined && span !== spanName) ||
        entryCallee?.type !== "MemberExpression" ||
        entryCallee.computed === true ||
        astIdentifierName(entryCallee.object) !== portName ||
        astIdentifierName(entryCallee.property) !== "enter" ||
        entryArguments.length !== 1 ||
        astIdentifierName(entryArguments[0]) !== name
      )
        return false;

      const finalStatement = statements[2];

      if (finalStatement?.type !== "TryStatement" || !finalStatement.finalizer) return false;
      const finalizer = astArray(astRecord(finalStatement.finalizer)?.body) ?? [];
      const guarded = astRecord(finalizer[0]);

      if (
        finalizer.length !== 1 ||
        guarded?.type !== "TryStatement" ||
        !guarded.handler ||
        guarded.finalizer
      )
        return false;

      const leaves: AstRecord[] = [];

      walkAst(guarded.block, (child) => {
        if (child.type !== "CallExpression") return;
        const callee = astRecord(child.callee);
        const args = astArray(child.arguments) ?? [];

        if (
          callee?.type === "MemberExpression" &&
          callee.computed !== true &&
          astIdentifierName(callee.object) === portName &&
          astIdentifierName(callee.property) === "leave" &&
          args.length === 2 &&
          astIdentifierName(args[0]) === span &&
          astIdentifierName(args[1])
        )
          leaves.push(child);
      });
      return leaves.length === 1;
    };
    const wrapperFor = (
      node: AstRecord,
      expected: FinalManagedQualifiedNativeUseCallInput,
    ): { readonly marker: AstRecord; readonly invocation: AstRecord } | undefined => {
      if (node.type !== "CallExpression" || node.optional === true) return undefined;
      const arrow = astUnparenthesized(node.callee);

      if (
        arrow?.type !== "ArrowFunctionExpression" ||
        arrow.async === true ||
        arrow.generator === true ||
        arrow.expression === true
      )
        return undefined;

      const parameters = astArray(arrow.params)?.map(astIdentifierName);
      const args = astArray(node.arguments)?.map(astRecord);

      if (
        !parameters ||
        !args ||
        parameters.length !== args.length ||
        parameters.length === 0 ||
        parameters.some((name) => !name) ||
        args.some((arg) => !arg || arg.type === "SpreadElement") ||
        astIdentifierName(args[0]) !== expected.calleeName
      )
        return undefined;

      const body = astArray(astRecord(arrow.body)?.body)?.map(astRecord);

      if (!body || body.length !== 3) return undefined;
      const markerStatement = body[0];
      const markerDeclarations = astArray(markerStatement?.declarations);
      const markerDeclaration = astRecord(markerDeclarations?.[0]);
      const marker = astRecord(markerDeclaration?.init);

      if (
        markerStatement?.type !== "VariableDeclaration" ||
        markerStatement.kind !== "const" ||
        markerDeclarations?.length !== 1 ||
        !marker ||
        astStringLiteral(marker) !== expected.edgeId
      )
        return undefined;

      const pendingStatement = body[1];
      const pendingDeclarations = astArray(pendingStatement?.declarations);
      const pendingDeclaration = astRecord(pendingDeclarations?.[0]);
      const pendingName = astIdentifierName(pendingDeclaration?.id);
      const reserveCall = astRecord(pendingDeclaration?.init);
      const reserveCallee = astRecord(reserveCall?.callee);
      const reserveArgs = astArray(reserveCall?.arguments) ?? [];

      if (
        pendingStatement?.type !== "VariableDeclaration" ||
        pendingStatement.kind !== "const" ||
        !pendingName ||
        pendingDeclarations?.length !== 1 ||
        reserveCallee?.type !== "MemberExpression" ||
        reserveCallee.computed === true ||
        astIdentifierName(reserveCallee.object) !== expected.portName ||
        astIdentifierName(reserveCallee.property) !== "enter" ||
        reserveArgs.length !== 2 ||
        astIdentifierName(reserveArgs[0]) !== expected.parentSpanName ||
        astIdentifierName(reserveArgs[1]) !== parameters[0]
      )
        return undefined;

      const protectedCall = body[2];

      if (
        protectedCall?.type !== "TryStatement" ||
        protectedCall.handler ||
        !protectedCall.finalizer
      )
        return undefined;

      const protectedStatements = astArray(astRecord(protectedCall.block)?.body)?.map(astRecord);
      const returned = astRecord(protectedStatements?.[0]);
      const invocation = astRecord(returned?.argument);
      const invocationArguments = astArray(invocation?.arguments)?.map(astIdentifierName);

      if (
        protectedStatements?.length !== 1 ||
        returned?.type !== "ReturnStatement" ||
        !invocation ||
        invocation.type !== "CallExpression" ||
        invocation.optional === true ||
        astIdentifierName(invocation.callee) !== parameters[0] ||
        !invocationArguments ||
        invocationArguments.length !== parameters.length - 1 ||
        invocationArguments.some((name, index) => name !== parameters[index + 1])
      )
        return undefined;

      const finallyStatements = astArray(astRecord(protectedCall.finalizer)?.body)?.map(astRecord);
      const cancel = astRecord(finallyStatements?.[0]);
      const cancelHandler = astRecord(cancel?.handler);
      const cancelHandlerBody = astRecord(cancelHandler?.body);
      const cancelStatements = astArray(astRecord(cancel?.block)?.body)?.map(astRecord);
      const cancelExpression = astRecord(cancelStatements?.[0]?.expression);
      const cancelCallee = astRecord(cancelExpression?.callee);
      const cancelArgs = astArray(cancelExpression?.arguments) ?? [];

      if (
        finallyStatements?.length !== 1 ||
        cancel?.type !== "TryStatement" ||
        !cancelHandler ||
        cancel.finalizer ||
        cancelStatements?.length !== 1 ||
        cancelStatements[0]?.type !== "ExpressionStatement" ||
        cancelCallee?.type !== "MemberExpression" ||
        cancelCallee.computed === true ||
        astIdentifierName(cancelCallee.object) !== expected.portName ||
        astIdentifierName(cancelCallee.property) !== "leave" ||
        cancelArgs.length !== 1 ||
        astIdentifierName(cancelArgs[0]) !== pendingName ||
        (astArray(cancelHandlerBody?.body)?.length ?? -1) !== 0
      )
        return undefined;

      return { marker, invocation };
    };

    const edgeIds = new Set<string>();
    const results: FinalManagedQualifiedNativeUseCall[] = [];

    for (const expected of expectedEdges) {
      if (
        !expected ||
        !/^[0-9a-f]{64}$/u.test(expected.edgeId) ||
        edgeIds.has(expected.edgeId) ||
        !expected.portName ||
        !expected.parentSpanName ||
        !expected.callerName ||
        !expected.calleeName
      )
        return undefined;

      edgeIds.add(expected.edgeId);
      const markers: readonly FinalManagedJavaScriptReferenceLiteral[] = stringLiterals.filter(
        (literal) => literal.kind === "string-literal" && literal.decodedValue === expected.edgeId,
      );

      if (!markers || markers.length !== 1) return undefined;
      const candidates = nodes.filter((node) => wrapperFor(node, expected) !== undefined);

      if (candidates.length !== 1) return undefined;
      const wrapper = candidates[0]!;
      const wrapperEvidence = wrapperFor(wrapper, expected)!;
      const marker = wrapperEvidence.marker;
      const invocationSpan = astSpan(wrapperEvidence.invocation);
      const markerSpan = astSpan(marker);
      const wrapperSpan = astSpan(wrapper);
      const markerLiterals = markers.filter(
        (literal) =>
          literal.tokenSpan.start === markerSpan.start && literal.tokenSpan.end === markerSpan.end,
      );

      if (
        markerLiterals.length !== 1 ||
        !validByteSpanInSource(bytes, markerSpan) ||
        !validByteSpanInSource(bytes, wrapperSpan) ||
        !validByteSpanInSource(bytes, invocationSpan)
      )
        return undefined;

      let owner = parents.get(wrapper);

      while (owner && !functionLike(owner)) owner = parents.get(owner);

      if (
        !owner ||
        !entryFor(owner, expected.callerName, expected.portName, expected.parentSpanName)
      )
        return undefined;

      const callees = nodes.filter(
        (node) =>
          functionLike(node) &&
          functionName(node) === expected.calleeName &&
          entryFor(node, expected.calleeName, expected.portName),
      );

      if (callees.length !== 1) return undefined;
      const callerFunctionSpan = astSpan(owner);
      const calleeFunctionSpan = astSpan(callees[0]!);

      if (
        !validByteSpanInSource(bytes, callerFunctionSpan) ||
        !validByteSpanInSource(bytes, calleeFunctionSpan)
      )
        return undefined;

      results.push(
        Object.freeze({
          edgeId: expected.edgeId,
          wrapperSpan,
          markerSpan,
          invocationSpan,
          callerFunctionSpan,
          calleeFunctionSpan,
        }),
      );
    }

    return Object.freeze(results);
  } catch {
    return undefined;
  }
}

/** Join compiler-authenticated callable sites to their exact calls and component manifests. */
export function readFinalManagedFunctionCreations(
  filename: string,
  source: string,
  factoryName: string,
  factoryPortName: string,
  expectedCreations: readonly FinalManagedFunctionCreationInput[],
  expectedManifests: readonly FinalManagedFunctionCreationManifestInput[],
): FinalManagedFunctionCreationsEvidence | undefined {
  try {
    if (
      !factoryName ||
      !factoryPortName ||
      !Array.isArray(expectedCreations) ||
      !Array.isArray(expectedManifests)
    )
      return undefined;

    const bytes = new TextEncoder().encode(source);

    if (new TextDecoder("utf-8", { fatal: true }).decode(bytes) !== source) return undefined;
    const parsed = parseManagedProgram(filename, source);

    if (parsed.diagnostics.length > 0) return undefined;

    const parents = new WeakMap<object, AstRecord>();
    const connected = new WeakSet<object>();
    const nodes: AstRecord[] = [];
    const connect = (value: unknown, parent?: AstRecord): void => {
      if (Array.isArray(value)) {
        for (const item of value) connect(item, parent);
        return;
      }

      const node = astRecord(value);

      if (!node || connected.has(node)) return;
      connected.add(node);
      nodes.push(node);
      if (parent) parents.set(node, parent);

      for (const [name, child] of Object.entries(node))
        if (name !== "loc" && name !== "comments" && name !== "tokens") connect(child, node);
    };

    connect(parsed.program);
    const parentOf = (node: AstRecord): AstRecord | undefined => parents.get(node);
    const isWithin = (node: AstRecord, ancestor: AstRecord): boolean => {
      let current: AstRecord | undefined = node;

      while (current) {
        if (current === ancestor) return true;
        current = parentOf(current);
      }

      return false;
    };
    const ancestorsUntil = (node: AstRecord, stop: AstRecord): AstRecord[] => {
      const result: AstRecord[] = [];
      let current: AstRecord | undefined = node;

      while (current) {
        result.push(current);
        if (current === stop) return result;
        current = parentOf(current);
      }

      return [];
    };
    const unwrap = (value: unknown): AstRecord | undefined => {
      let current = astRecord(value);

      while (
        current &&
        [
          "Argument",
          "TSAsExpression",
          "TSTypeAssertion",
          "TSNonNullExpression",
          "ParenthesizedExpression",
        ].includes(String(current.type))
      )
        current = astRecord(current.expression);

      return current;
    };
    const argumentExpressions = (call: AstRecord): readonly (AstRecord | undefined)[] =>
      (astArray(call.arguments) ?? []).map(unwrap);
    const staticPropertyName = (value: unknown): string | undefined => {
      const node = astRecord(value);

      return astIdentifierName(node) ?? astStringLiteral(node);
    };
    const propertyNamed = (object: AstRecord, name: string): AstRecord | undefined => {
      if (!objectPropertyKeys(object)) return undefined;
      const matches = (astArray(object.properties) ?? []).flatMap((item) => {
        const property = astRecord(item);

        return property && staticPropertyName(property.key) === name ? [property] : [];
      });

      return matches.length === 1 ? matches[0] : undefined;
    };
    const memberPropertyName = (value: unknown): string | undefined => {
      const node = unwrap(value);

      return node?.type === "MemberExpression" ? staticPropertyName(node.property) : undefined;
    };
    const exactMember = (value: unknown, objectName: string, propertyName: string): boolean => {
      const node = unwrap(value);

      return (
        node?.type === "MemberExpression" &&
        node.computed !== true &&
        node.optional !== true &&
        astIdentifierName(node.object) === objectName &&
        astIdentifierName(node.property) === propertyName
      );
    };
    const functionLike = (node: AstRecord | undefined): node is AstRecord =>
      node !== undefined &&
      ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(
        String(node.type),
      );
    const bindingHasName = (value: unknown, wanted: string): boolean => {
      if (Array.isArray(value)) return value.some((item) => bindingHasName(item, wanted));
      const node = astRecord(value);

      if (!node) return false;
      if (node.type === "Identifier") return astIdentifierName(node) === wanted;

      if (
        node.type === "RestElement" ||
        node.type === "AssignmentPattern" ||
        node.type === "TSParameterProperty"
      )
        return bindingHasName(node.argument ?? node.left ?? node.parameter, wanted);

      if (node.type === "ArrayPattern") return bindingHasName(node.elements, wanted);

      if (node.type === "ObjectPattern")
        return (astArray(node.properties) ?? []).some((item) => {
          const property = astRecord(item);

          return property?.type === "RestElement"
            ? bindingHasName(property.argument, wanted)
            : bindingHasName(property?.value, wanted);
        });

      return false;
    };
    const runtimeBindingName = "_$";
    const factoryDeclarations = nodes.filter(
      (node) => node.type === "FunctionDeclaration" && astIdentifierName(node.id) === factoryName,
    );

    if (factoryDeclarations.length !== 1) return undefined;
    const factory = factoryDeclarations[0]!;
    const factoryParameters = (astArray(factory.params) ?? []).map(unwrap);

    if (
      factoryParameters.length !== 2 ||
      !astIdentifierName(factoryParameters[0]) ||
      astIdentifierName(factoryParameters[1]) !== factoryPortName ||
      (factoryParameters[0] as AstRecord).type !== "Identifier" ||
      (factoryParameters[1] as AstRecord).type !== "Identifier"
    )
      return undefined;

    const capabilitiesName = astIdentifierName(factoryParameters[0]);

    if (!capabilitiesName) return undefined;
    const factoryNodes = nodes.filter((node) => isWithin(node, factory));

    if (expectedCreations.length === 0 && expectedManifests.length === 0) {
      const unexpectedCaptureSurface = nodes.some(
        (node) =>
          (node.type === "MemberExpression" &&
            memberPropertyName(node) === "__captureDevelopmentCallable") ||
          ((node.type === "Property" || node.type === "ObjectProperty") &&
            staticPropertyName(node.key) === "__hesperiaFunctionCreations"),
      );

      return unexpectedCaptureSurface
        ? undefined
        : Object.freeze({ creations: Object.freeze([]), manifests: Object.freeze([]) });
    }

    const runtimeDeclarators = factoryNodes.filter(
      (node) =>
        node.type === "VariableDeclarator" && astIdentifierName(node.id) === runtimeBindingName,
    );

    if (runtimeDeclarators.length !== 1) return undefined;
    const runtimeDeclarator = runtimeDeclarators[0]!;
    const runtimeDeclaration = parentOf(runtimeDeclarator);
    const runtimeScope = runtimeDeclaration && parentOf(runtimeDeclaration);
    const runtimeInitializer = unwrap(runtimeDeclarator.init);

    if (
      runtimeDeclaration?.type !== "VariableDeclaration" ||
      runtimeDeclaration.kind !== "const" ||
      (astArray(runtimeDeclaration.declarations) ?? []).length !== 1 ||
      runtimeScope?.type !== "BlockStatement" ||
      !isWithin(runtimeScope, factory) ||
      !exactMember(runtimeInitializer, capabilitiesName, "runtime")
    )
      return undefined;

    const shadowedRuntimeBinding = factoryNodes.some((node) => {
      if (
        node.type === "VariableDeclarator" &&
        node !== runtimeDeclarator &&
        bindingHasName(node.id, runtimeBindingName)
      )
        return true;

      if (
        [
          "FunctionDeclaration",
          "FunctionExpression",
          "ClassDeclaration",
          "ClassExpression",
        ].includes(String(node.type)) &&
        node !== factory &&
        bindingHasName(node.id, runtimeBindingName)
      )
        return true;

      if (
        [
          "FunctionDeclaration",
          "FunctionExpression",
          "ArrowFunctionExpression",
          "ObjectMethod",
        ].includes(String(node.type)) &&
        (astArray(node.params) ?? []).some((parameter) =>
          bindingHasName(parameter, runtimeBindingName),
        )
      )
        return true;

      return node.type === "CatchClause" && bindingHasName(node.param, runtimeBindingName);
    });

    if (shadowedRuntimeBinding) return undefined;

    const expectedById = new Map<string, FinalManagedFunctionCreationInput>();

    for (const creation of expectedCreations) {
      if (
        !creation ||
        !/^[0-9a-f]{64}$/u.test(creation.siteId) ||
        !creation.componentPreservation ||
        !["component-inline", "compatible-helper", "rebind-reader", "rebind-result"].includes(
          creation.role,
        ) ||
        !["direct-expression", "post-binding", "post-declaration", "property-value"].includes(
          creation.placement,
        ) ||
        !["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(
          creation.functionKind,
        ) ||
        !["direct-expression", "property-value", "binding"].includes(creation.callableKind) ||
        !["owner-binding", "owner-local", "environment-read"].includes(creation.ownerKind) ||
        expectedById.has(creation.siteId)
      )
        return undefined;

      expectedById.set(creation.siteId, creation);
    }

    const expectedManifestByPreservation = new Map<
      string,
      FinalManagedFunctionCreationManifestInput
    >();

    for (const manifest of expectedManifests) {
      if (
        !manifest ||
        !manifest.componentPreservation ||
        !Array.isArray(manifest.siteIds) ||
        expectedManifestByPreservation.has(manifest.componentPreservation)
      )
        return undefined;

      const uniqueIds = new Set(manifest.siteIds);

      if (
        uniqueIds.size !== manifest.siteIds.length ||
        manifest.siteIds.some(
          (siteId: unknown) => typeof siteId !== "string" || !expectedById.has(siteId),
        )
      )
        return undefined;

      const expectedIds: readonly string[] = expectedCreations
        .filter((creation) => creation.componentPreservation === manifest.componentPreservation)
        .map((creation) => creation.siteId);

      if (
        expectedIds.length !== manifest.siteIds.length ||
        expectedIds.some((siteId, index) => siteId !== manifest.siteIds[index])
      )
        return undefined;

      expectedManifestByPreservation.set(manifest.componentPreservation, manifest);
    }

    if (
      expectedCreations.some(
        (creation) => !expectedManifestByPreservation.has(creation.componentPreservation),
      )
    )
      return undefined;

    const helperReferences = nodes.filter(
      (node) =>
        node.type === "MemberExpression" &&
        memberPropertyName(node) === "__captureDevelopmentCallable",
    );
    const helperCalls: AstRecord[] = [];

    for (const reference of helperReferences) {
      const parent = parentOf(reference);

      if (
        !isWithin(reference, factory) ||
        parent?.type !== "CallExpression" ||
        unwrap(parent.callee) !== reference ||
        !exactMember(reference, runtimeBindingName, "__captureDevelopmentCallable") ||
        parent.optional === true ||
        !isWithin(parent, runtimeScope)
      )
        return undefined;

      helperCalls.push(parent);
    }

    if (helperCalls.length !== expectedCreations.length) return undefined;

    interface ActualManifestContext {
      readonly preservation: string;
      readonly siteIds: readonly string[];
      readonly compatibleOptions: AstRecord;
      readonly manifestProperty: AstRecord;
      readonly siteIdsArray: AstRecord;
      readonly componentCallable: AstRecord;
      readonly rebindName: string;
      readonly rebindFunction: AstRecord;
      readonly environmentName: string;
    }
    const actualContexts: ActualManifestContext[] = [];
    const defineCalls = factoryNodes.filter(
      (node) =>
        node.type === "CallExpression" &&
        exactMember(node.callee, runtimeBindingName, "defineComponent"),
    );

    for (const call of defineCalls) {
      const args = argumentExpressions(call);
      const componentCallable = args[0];
      const options = astRecord(args[1]);

      if (!functionLike(componentCallable) || options?.type !== "ObjectExpression") continue;
      const compatibleProperty = propertyNamed(options, "compatible");

      if (!compatibleProperty) continue;
      const compatibleOptions = astRecord(compatibleProperty.value);

      if (compatibleOptions?.type !== "ObjectExpression") return undefined;
      const manifestProperty = propertyNamed(compatibleOptions, "__hesperiaFunctionCreations");

      if (!manifestProperty) continue;
      const siteIdsArray = astRecord(manifestProperty.value);
      const preservation = astStringLiteral(
        propertyNamed(compatibleOptions, "preservation")?.value,
      );
      const rebindName = astIdentifierName(propertyNamed(compatibleOptions, "rebind")?.value);
      const siteIdElements =
        siteIdsArray?.type === "ArrayExpression"
          ? (astArray(siteIdsArray.elements) ?? [])
          : undefined;
      const siteIds = siteIdElements ? siteIdElements.map(astStringLiteral) : undefined;

      if (
        !preservation ||
        !rebindName ||
        !siteIdsArray ||
        !siteIds ||
        siteIds.some((siteId) => siteId === undefined) ||
        !siteIdElements ||
        siteIdElements.some((item) => {
          const token = unwrap(item);

          return (
            token?.type !== "Literal" ||
            typeof token.value !== "string" ||
            !validByteSpanInSource(bytes, astSpan(token))
          );
        }) ||
        !Array.isArray(expectedManifestByPreservation.get(preservation)?.siteIds) ||
        siteIds.length !== expectedManifestByPreservation.get(preservation)!.siteIds.length ||
        siteIds.some(
          (siteId, index) =>
            siteId !== expectedManifestByPreservation.get(preservation)!.siteIds[index],
        ) ||
        !functionLike(componentCallable) ||
        astIdentifierName((astArray(componentCallable.params) ?? [])[0]) === undefined
      )
        return undefined;

      const rebindDeclarations = factoryNodes.filter(
        (node) => node.type === "FunctionDeclaration" && astIdentifierName(node.id) === rebindName,
      );

      if (rebindDeclarations.length !== 1) return undefined;
      const rebindFunction = rebindDeclarations[0]!;
      const rebindParameters = (astArray(rebindFunction.params) ?? []).map(unwrap);

      if (
        rebindParameters.length !== 1 ||
        astIdentifierName(rebindParameters[0]) === undefined ||
        rebindFunction.async === true ||
        rebindFunction.generator === true
      )
        return undefined;

      actualContexts.push(
        Object.freeze({
          preservation,
          siteIds: Object.freeze(siteIds as string[]),
          compatibleOptions,
          manifestProperty,
          siteIdsArray,
          componentCallable,
          rebindName,
          rebindFunction,
          environmentName: astIdentifierName(rebindParameters[0])!,
        }),
      );
    }

    const manifestProperties = factoryNodes.filter(
      (node) =>
        (node.type === "Property" || node.type === "ObjectProperty") &&
        staticPropertyName(node.key) === "__hesperiaFunctionCreations",
    );

    if (
      actualContexts.length !== expectedManifests.length ||
      manifestProperties.length !== expectedManifests.length ||
      new Set(actualContexts.map((context) => context.preservation)).size !== actualContexts.length
    )
      return undefined;

    const contextsByPreservation = new Map(
      actualContexts.map((context) => [context.preservation, context] as const),
    );
    const manifests: FinalManagedFunctionCreationManifestEvidence[] = [];

    for (const expected of expectedManifests) {
      const actual = contextsByPreservation.get(expected.componentPreservation);

      if (
        !actual ||
        expected.siteIds.length !== actual.siteIds.length ||
        expected.siteIds.some(
          (siteId: unknown, index: number) =>
            typeof siteId !== "string" || siteId !== actual.siteIds[index],
        )
      )
        return undefined;

      manifests.push(
        Object.freeze({
          componentPreservation: actual.preservation,
          siteIds: Object.freeze([...actual.siteIds]),
          siteIdTokenSpans: Object.freeze(
            (astArray(actual.siteIdsArray.elements) ?? []).map((item) => astSpan(astRecord(item)!)),
          ),
          rebindName: actual.rebindName,
          compatibleOptionsSpan: astSpan(actual.compatibleOptions),
          manifestPropertySpan: astSpan(actual.manifestProperty),
          siteIdsSpan: astSpan(actual.siteIdsArray),
        }),
      );
    }

    const isOwnerRead = (
      value: unknown,
      environmentName: string,
      preservation: string,
    ): boolean => {
      const call = unwrap(value);

      if (
        call?.type !== "CallExpression" ||
        call.optional === true ||
        argumentExpressions(call).length !== 0
      )
        return false;

      const read = unwrap(call.callee);

      if (
        read?.type !== "MemberExpression" ||
        read.computed === true ||
        read.optional === true ||
        astIdentifierName(read.property) !== "read"
      )
        return false;

      const slotAccess = unwrap(read.object);

      return (
        slotAccess?.type === "MemberExpression" &&
        slotAccess.computed === true &&
        slotAccess.optional !== true &&
        astIdentifierName(slotAccess.object) === environmentName &&
        astStringLiteral(slotAccess.property) === `${preservation}/owner`
      );
    };
    const ownerLocalScope = (
      operation: AstRecord,
      context: ActualManifestContext,
      ownerName: string,
    ): AstRecord | undefined => {
      for (const ancestor of ancestorsUntil(operation, context.rebindFunction)) {
        if (!functionLike(ancestor)) continue;
        const statements = directStatements(ancestor.body);

        if (!statements) continue;
        const matches = statements.flatMap((statement) => {
          if (statement.type !== "VariableDeclaration" || statement.kind !== "const") return [];
          return (astArray(statement.declarations) ?? []).flatMap((item) => {
            const declarator = astRecord(item);

            return declarator &&
              astIdentifierName(declarator.id) === ownerName &&
              isOwnerRead(declarator.init, context.environmentName, context.preservation)
              ? [declarator]
              : [];
          });
        });

        if (matches.length === 1) return ancestor;
      }

      return undefined;
    };
    const directiveCount = (statements: readonly AstRecord[]): number => {
      let count = 0;

      while (count < statements.length) {
        const statement = statements[count]!;
        const expression =
          statement.type === "ExpressionStatement" ? unwrap(statement.expression) : undefined;

        if (expression?.type !== "StringLiteral") break;
        count++;
      }

      return count;
    };
    const captureIdOfStatement = (statement: AstRecord): string | undefined => {
      const expression =
        statement.type === "ExpressionStatement" ? unwrap(statement.expression) : undefined;

      if (
        expression?.type !== "CallExpression" ||
        !exactMember(expression.callee, runtimeBindingName, "__captureDevelopmentCallable")
      )
        return undefined;

      const args = argumentExpressions(expression);

      return args.length === 3 ? astStringLiteral(args[2]) : undefined;
    };
    const creationEvidence: FinalManagedFunctionCreationEvidence[] = [];
    const callById = new Map<string, AstRecord>();
    const helperContexts = new Map<AstRecord, ActualManifestContext>();
    const ownerPreludes = new Map<AstRecord, ActualManifestContext>();

    for (const call of helperCalls) {
      const args = argumentExpressions(call);
      const siteId = args.length === 3 ? astStringLiteral(args[2]) : undefined;
      const expected = siteId ? expectedById.get(siteId) : undefined;

      if (
        !expected ||
        callById.has(expected.siteId) ||
        args.length !== 3 ||
        !args.every((argument) => argument !== undefined && argument.type !== "SpreadElement") ||
        !isWithin(call, runtimeScope)
      )
        return undefined;

      callById.set(expected.siteId, call);
    }

    if (callById.size !== expectedCreations.length) return undefined;

    for (const expected of expectedCreations) {
      const call = callById.get(expected.siteId);
      const context = contextsByPreservation.get(expected.componentPreservation);

      if (!call || !context) return undefined;
      const args = argumentExpressions(call);
      const ownerArgument = args[0];
      let callableArgument = args[1];

      if (!ownerArgument || !callableArgument) return undefined;
      let functionNode: AstRecord | undefined;
      let callableName: string | undefined;

      if (expected.callableKind === "direct-expression") {
        if (expected.placement !== "direct-expression" || expected.functionName !== undefined)
          return undefined;

        functionNode = callableArgument;
      } else if (expected.callableKind === "property-value") {
        if (expected.placement !== "property-value" || expected.functionName === undefined)
          return undefined;

        const member = callableArgument;
        const object = astRecord(member.object);
        const holder =
          object?.type === "ParenthesizedExpression" ? astRecord(object.expression) : object;
        const properties = astArray(holder?.properties) ?? [];
        const property = astRecord(properties[0]);
        const propertyKey = staticPropertyName(property?.key);
        const ownProtoDataProperty =
          expected.functionName === "__proto__" &&
          property?.computed === true &&
          propertyKey === "__proto__" &&
          astStringLiteral(property.key) === "__proto__";

        if (
          member.type !== "MemberExpression" ||
          member.computed !== true ||
          member.optional === true ||
          holder?.type !== "ObjectExpression" ||
          properties.length !== 1 ||
          !property ||
          (property.type !== "Property" && property.type !== "ObjectProperty") ||
          (property.computed === true && !ownProtoDataProperty) ||
          property.method === true ||
          (property.kind !== undefined && property.kind !== "init") ||
          propertyKey !== expected.functionName ||
          staticPropertyName(member.property) !== expected.functionName ||
          property.value === undefined
        )
          return undefined;

        functionNode = unwrap(property.value);

        if (!functionNode || (functionNode.id !== null && functionNode.id !== undefined))
          return undefined;
      } else {
        if (
          (expected.placement !== "post-binding" && expected.placement !== "post-declaration") ||
          !expected.callableName ||
          callableArgument.type !== "Identifier" ||
          astIdentifierName(callableArgument) !== expected.callableName
        )
          return undefined;

        callableName = expected.callableName;
        const expressionStatement = parentOf(call);
        const block =
          expressionStatement?.type === "ExpressionStatement" &&
          unwrap(expressionStatement.expression) === call
            ? parentOf(expressionStatement)
            : undefined;
        const statements = block?.type === "BlockStatement" ? directStatements(block) : undefined;
        const statementIndex = statements?.indexOf(expressionStatement!) ?? -1;

        if (!statements || statementIndex < 0) return undefined;

        if (expected.placement === "post-binding") {
          const previous = statements[statementIndex - 1];

          if (previous?.type !== "VariableDeclaration" || previous.kind !== "const")
            return undefined;

          const declarations = astArray(previous.declarations) ?? [];
          const declarator = astRecord(declarations[0]);

          if (
            declarations.length !== 1 ||
            !declarator ||
            astIdentifierName(declarator.id) !== callableName
          )
            return undefined;

          functionNode = unwrap(declarator.init);
        } else if (expected.role === "compatible-helper") {
          const previous = statements[statementIndex - 1];

          if (
            previous?.type !== "FunctionDeclaration" ||
            astIdentifierName(previous.id) !== callableName
          )
            return undefined;

          functionNode = previous;
        } else if (expected.role === "component-inline") {
          const declarations = statements.filter(
            (statement) =>
              statement.type === "FunctionDeclaration" &&
              astIdentifierName(statement.id) === callableName,
          );

          if (declarations.length !== 1) return undefined;
          const declarationIndex = statements.indexOf(declarations[0]!);
          let prologueEnd = directiveCount(statements);

          if (expected.ownerKind === "owner-local" && expected.ownerName && block) {
            const scope = ownerLocalScope(call, context, expected.ownerName);

            if (scope && scope.body === block) {
              const first = statements[0];
              const bindings = astArray(first?.declarations);
              const binding = astRecord(bindings?.[0]);

              if (
                first?.type !== "VariableDeclaration" ||
                first.kind !== "const" ||
                bindings?.length !== 1 ||
                binding?.type !== "VariableDeclarator" ||
                astIdentifierName(binding.id) !== expected.ownerName ||
                !isOwnerRead(binding.init, context.environmentName, context.preservation) ||
                bindingHasName(scope.id, context.environmentName) ||
                bindingHasName(scope.params, context.environmentName)
              )
                return undefined;

              ownerPreludes.set(scope, context);
              prologueEnd = 1;
            }
          }

          if (
            statementIndex < prologueEnd ||
            statementIndex >= declarationIndex ||
            !statements.slice(prologueEnd, statementIndex).every((statement) => {
              const captureId = captureIdOfStatement(statement);

              return captureId !== undefined && callById.has(captureId);
            })
          )
            return undefined;

          functionNode = declarations[0];
        } else {
          return undefined;
        }
      }

      if (
        !functionNode ||
        functionNode.type !== expected.functionKind ||
        !validByteSpanInSource(bytes, astSpan(call)) ||
        !validByteSpanInSource(bytes, astSpan(functionNode))
      )
        return undefined;

      if (expected.ownerKind === "owner-binding") {
        const ownerName = astIdentifierName(ownerArgument);
        const firstComponentParameter = astIdentifierName(
          (astArray(context.componentCallable.params) ?? [])[0],
        );

        if (
          !ownerName ||
          ownerName !== expected.ownerName ||
          ownerName !== firstComponentParameter ||
          !isWithin(call, context.componentCallable)
        )
          return undefined;

        const shadows = factoryNodes.some((node) => {
          if (
            node === context.componentCallable ||
            !isWithin(node, context.componentCallable) ||
            node === call
          )
            return false;

          if (node.type === "VariableDeclarator" && bindingHasName(node.id, ownerName)) return true;

          if (
            [
              "FunctionDeclaration",
              "FunctionExpression",
              "ClassDeclaration",
              "ClassExpression",
            ].includes(String(node.type)) &&
            node !== context.componentCallable &&
            bindingHasName(node.id, ownerName)
          )
            return true;

          if (
            [
              "FunctionDeclaration",
              "FunctionExpression",
              "ArrowFunctionExpression",
              "ObjectMethod",
            ].includes(String(node.type)) &&
            (astArray(node.params) ?? []).some((parameter) => bindingHasName(parameter, ownerName))
          )
            return true;

          return node.type === "CatchClause" && bindingHasName(node.param, ownerName);
        });

        if (shadows) return undefined;
      } else if (expected.ownerKind === "owner-local") {
        const ownerName = astIdentifierName(ownerArgument);

        if (
          !ownerName ||
          ownerName !== expected.ownerName ||
          !isWithin(call, context.rebindFunction) ||
          !ownerLocalScope(call, context, ownerName)
        )
          return undefined;
      } else {
        if (
          !isOwnerRead(ownerArgument, context.environmentName, context.preservation) ||
          (expected.ownerSlot !== undefined &&
            expected.ownerSlot !== `${context.preservation}/owner`) ||
          !isWithin(call, context.rebindFunction)
        )
          return undefined;
      }

      const operationSpan = astSpan(call);
      const siteIdTokenSpan = astSpan(args[2]!);
      const functionSpan = astSpan(functionNode);

      if (
        !validByteSpanInSource(bytes, siteIdTokenSpan) ||
        astStringLiteral(args[2]) !== expected.siteId
      )
        return undefined;

      if (
        expected.role === "compatible-helper" &&
        expected.ownerKind === "environment-read" &&
        expected.callableKind === "binding"
      )
        helperContexts.set(functionNode, context);

      creationEvidence.push(
        Object.freeze({
          siteId: expected.siteId,
          componentPreservation: expected.componentPreservation,
          operationSpan,
          siteIdTokenSpan,
          functionSpan,
        }),
      );
    }

    for (const [scope, context] of ownerPreludes) {
      if (helperContexts.get(scope) !== context) return undefined;
    }

    return Object.freeze({
      creations: Object.freeze(creationEvidence),
      manifests: Object.freeze(manifests),
    });
  } catch {
    return undefined;
  }
}

/** Bind a genuine startup/route loader site to its exact generated native-use wrapper. */
export function readFinalManagedNativeProducerUseSite(
  filename: string,
  source: string,
  expected: FinalManagedNativeProducerUseSite,
): boolean {
  return managedProducerUseSite(filename, source, expected, false);
}

/** @internal Syntax only. The startup producer writes typed input under a .js output name. */
export function readAuthoredStartupUseSite(
  filename: string,
  source: string,
  expected: FinalManagedNativeProducerUseSite,
): boolean {
  if (expected.nativeUseSpanName !== undefined || !expected.nativeUsePermitName) return false;

  return managedProducerUseSite(filename, source, expected, true);
}

function managedProducerUseSite(
  filename: string,
  source: string,
  expected: FinalManagedNativeProducerUseSite,
  authoredStartup: boolean,
): boolean {
  try {
    const bytes = new TextEncoder().encode(source);

    if (new TextDecoder("utf-8", { fatal: true }).decode(bytes) !== source) return false;
    const siteIdSpan = managedUtf16SpanToByteSpan(source, expected.siteIdSpan);
    const specifierSpan = managedUtf16SpanToByteSpan(source, expected.specifierSpan);
    const importSpan = managedUtf16SpanToByteSpan(source, expected.importSpan);
    const callableSpan = managedUtf16SpanToByteSpan(source, expected.callableSpan);

    if (
      !siteIdSpan ||
      !specifierSpan ||
      !importSpan ||
      !callableSpan ||
      !/^[0-9a-f]{64}$/u.test(expected.siteId) ||
      !expected.declarationKey ||
      !expected.callableIdentifier ||
      !expected.nativeUsePortName ||
      (expected.nativeUseSpanName === undefined) === (expected.nativeUsePermitName === undefined)
    )
      return false;

    const parsed = parseManagedProgram(filename, source, authoredStartup);

    if (parsed.diagnostics.length > 0) return false;
    const stringLiterals = managedReferenceLiterals(filename, source, authoredStartup);

    if (
      !stringLiterals ||
      stringLiterals.filter(
        (literal) =>
          literal.kind === "string-literal" &&
          literal.decodedValue === expected.siteId &&
          literal.tokenSpan.start === siteIdSpan.start &&
          literal.tokenSpan.end === siteIdSpan.end,
      ).length !== 1
    )
      return false;

    const callableNodes: AstRecord[] = [];
    const importNodes: AstRecord[] = [];
    const parents = new WeakMap<object, AstRecord>();
    const connectParents = (value: unknown, parent?: AstRecord): void => {
      if (Array.isArray(value)) {
        for (const item of value) connectParents(item, parent);
        return;
      }

      const node = astRecord(value);

      if (!node) return;
      if (parent) parents.set(node, parent);

      if (
        (node.type === "FunctionDeclaration" || node.type === "FunctionExpression") &&
        astIdentifierName(node.id) === expected.callableIdentifier
      ) {
        const span = astSpan(node);

        if (span.start === callableSpan.start && span.end === callableSpan.end)
          callableNodes.push(node);
      }

      if (node.type === "ImportExpression") importNodes.push(node);

      for (const [name, child] of Object.entries(node))
        if (name !== "loc" && name !== "comments" && name !== "tokens") connectParents(child, node);
    };

    connectParents(parsed.program);
    if (callableNodes.length !== 1) return false;
    const callable = callableNodes[0]!;
    const statements = directStatements(callable.body);

    if (!statements || callable.async === true || callable.generator === true) return false;

    if (expected.nativeUseSpanName !== undefined) {
      const portOwner = enclosingFunctionWithParameter(
        callable,
        parents,
        "createRouteTable",
        expected.nativeUsePortName,
      );

      return (
        portOwner !== undefined &&
        isExactGeneratedRouteLoader(
          callable,
          statements,
          expected,
          importNodes,
          bytes,
          siteIdSpan,
          specifierSpan,
          importSpan,
        )
      );
    }

    return (
      expected.nativeUsePermitName !== undefined &&
      isExactGeneratedStartupLoader(
        callable,
        statements,
        expected,
        importNodes,
        bytes,
        siteIdSpan,
        specifierSpan,
        importSpan,
      )
    );
  } catch {
    return false;
  }
}

function managedUtf16SpanToByteSpan(source: string, span: SourceSpan): SourceSpan | undefined {
  if (
    !Number.isSafeInteger(span.start) ||
    !Number.isSafeInteger(span.end) ||
    span.start < 0 ||
    span.end < span.start ||
    span.end > source.length ||
    (span.start > 0 &&
      source.charCodeAt(span.start) >= 0xdc00 &&
      source.charCodeAt(span.start) <= 0xdfff) ||
    (span.end > 0 &&
      source.charCodeAt(span.end - 1) >= 0xd800 &&
      source.charCodeAt(span.end - 1) <= 0xdbff)
  )
    return undefined;

  return Object.freeze({
    start: new TextEncoder().encode(source.slice(0, span.start)).length,
    end: new TextEncoder().encode(source.slice(0, span.end)).length,
  });
}

function enclosingFunctionWithParameter(
  node: AstRecord,
  parents: WeakMap<object, AstRecord>,
  name: string,
  parameter: string,
): AstRecord | undefined {
  let current: AstRecord | undefined = node;

  while (current) {
    if (
      (current.type === "FunctionDeclaration" || current.type === "FunctionExpression") &&
      astIdentifierName(current.id) === name &&
      (astArray(current.params) ?? []).filter((item) => astIdentifierName(item) === parameter)
        .length === 1
    )
      return current;

    current = parents.get(current);
  }

  return undefined;
}

function isExactGeneratedRouteLoader(
  callable: AstRecord,
  statements: readonly AstRecord[],
  expected: FinalManagedNativeProducerUseSite,
  imports: readonly AstRecord[],
  bytes: Uint8Array,
  siteIdSpan: SourceSpan,
  specifierSpan: SourceSpan,
  importSpan: SourceSpan,
): boolean {
  const port = expected.nativeUsePortName;
  const spanName = expected.nativeUseSpanName!;

  if ((astArray(callable.params) ?? []).length !== 0 || statements.length !== 3) return false;
  const spanDeclaration = variableDeclarator(statements[0]!, "const", spanName);
  const enter = astRecord(spanDeclaration?.init);
  const enterCallee = astRecord(enter?.callee);

  if (
    enter?.type !== "CallExpression" ||
    enterCallee?.type !== "MemberExpression" ||
    enterCallee.computed === true ||
    astIdentifierName(enterCallee.object) !== port ||
    astIdentifierName(enterCallee.property) !== "enter" ||
    (astArray(enter.arguments) ?? []).length !== 1 ||
    astIdentifierName((astArray(enter.arguments) ?? [])[0]) !== expected.callableIdentifier
  )
    return false;

  const endName = variableName(statements[1]!, "let");
  const endDeclaration = variableDeclarator(statements[1]!, "let", endName);

  if (!endName || !exactKindObject(endDeclaration?.init, "returned")) return false;
  const outer = statements[2]!;
  const outerBlock = directStatements(outer.block);

  if (
    outer.type !== "TryStatement" ||
    !outerBlock ||
    outerBlock.length !== 5 ||
    !isExactOriginalImportTry(
      outerBlock[2]!,
      port,
      "ticket",
      "original",
      expected.specifier,
      imports,
      bytes,
      specifierSpan,
      importSpan,
    ) ||
    !isExactObserveTry(outerBlock[3]!, port, "ticket", "original")
  )
    return false;

  const ticketDeclaration = variableDeclarator(outerBlock[0]!, "const", "ticket");
  const reserve = astRecord(ticketDeclaration?.init);
  const reserveCallee = astRecord(reserve?.callee);
  const reserveArgs = astArray(reserve?.arguments) ?? [];
  const token = astRecord(reserveArgs[1]);
  const originalDeclaration = variableDeclarator(outerBlock[1]!, "let", "original");
  const returnStatement = outerBlock[4]!;

  if (
    reserve?.type !== "CallExpression" ||
    reserveCallee?.type !== "MemberExpression" ||
    reserveCallee.computed === true ||
    astIdentifierName(reserveCallee.object) !== port ||
    astIdentifierName(reserveCallee.property) !== "reserve" ||
    reserveArgs.length !== 2 ||
    astIdentifierName(reserveArgs[0]) !== spanName ||
    astStringLiteral(token) !== expected.siteId ||
    astSpan(token!).start !== siteIdSpan.start ||
    astSpan(token!).end !== siteIdSpan.end ||
    !originalDeclaration ||
    (originalDeclaration.init !== null && originalDeclaration.init !== undefined) ||
    !isExpectedRouteReturn(returnStatement, expected.declarationKey, "original")
  )
    return false;

  const catchClause = astRecord(outer.handler);
  const catchName = astIdentifierName(catchClause?.param);
  const catchStatements = catchClause && directStatements(catchClause.body);
  const assignment = astRecord(catchStatements?.[0]?.expression);
  const leaveTry = directStatements(outer.finalizer)?.[0];
  const leaveTryBlock = leaveTry && directStatements(leaveTry.block);
  const leaveCall = astRecord(leaveTryBlock?.[0]?.expression);
  const leaveCallee = astRecord(leaveCall?.callee);

  return (
    catchClause?.type === "CatchClause" &&
    Boolean(catchName) &&
    catchStatements?.length === 2 &&
    catchStatements[0]?.type === "ExpressionStatement" &&
    assignment?.type === "AssignmentExpression" &&
    assignment.operator === "=" &&
    astIdentifierName(assignment.left) === endName &&
    exactKindCauseObject(assignment.right, "threw", catchName!) &&
    catchStatements[1]?.type === "ThrowStatement" &&
    astIdentifierName(catchStatements[1]?.argument) === catchName &&
    leaveTry?.type === "TryStatement" &&
    directStatements(leaveTryBlock?.[0]) === undefined &&
    leaveTryBlock?.length === 1 &&
    leaveCall?.type === "CallExpression" &&
    leaveCallee?.type === "MemberExpression" &&
    leaveCallee.computed !== true &&
    astIdentifierName(leaveCallee.object) === port &&
    astIdentifierName(leaveCallee.property) === "leave" &&
    checkedExpressionShapes(leaveCall.arguments, [spanName, endName]) &&
    directStatements(astRecord(leaveTry.handler)?.body)?.length === 0
  );
}

function isExactGeneratedStartupLoader(
  callable: AstRecord,
  statements: readonly AstRecord[],
  expected: FinalManagedNativeProducerUseSite,
  imports: readonly AstRecord[],
  bytes: Uint8Array,
  siteIdSpan: SourceSpan,
  specifierSpan: SourceSpan,
  importSpan: SourceSpan,
): boolean {
  const port = expected.nativeUsePortName;
  const permit = expected.nativeUsePermitName!;
  const params = astArray(callable.params) ?? [];

  if (
    params.length !== 2 ||
    astIdentifierName(params[0]) !== port ||
    astIdentifierName(params[1]) !== permit ||
    statements.length !== 6
  )
    return false;

  const guard = statements[0]!;
  const guardTerms = logicalTerms(guard.test, "||");
  const guardThrow = astRecord(guard.consequent);
  const throwValue = astRecord(guardThrow?.argument);
  const throwCallee = astRecord(throwValue?.callee);
  const throwArgs = astArray(throwValue?.arguments) ?? [];

  if (
    guard.type !== "IfStatement" ||
    (guard.alternate !== undefined && guard.alternate !== null) ||
    !guardTerms ||
    !sameStrings([...guardTerms].sort(), [`!${port}`, `!${permit}`].sort()) ||
    guardThrow?.type !== "ThrowStatement" ||
    throwValue?.type !== "NewExpression" ||
    astIdentifierName(throwCallee) !== "TypeError" ||
    throwArgs.length !== 1 ||
    astStringLiteral(throwArgs[0]) !== "Managed startup import has no original Runtime permit"
  )
    return false;

  const ticketDeclaration = variableDeclarator(statements[1]!, "const", "ticket");
  const reserve = astRecord(ticketDeclaration?.init);
  const reserveCallee = astRecord(reserve?.callee);
  const reserveArgs = astArray(reserve?.arguments) ?? [];
  const token = astRecord(reserveArgs[1]);
  const originalDeclaration = variableDeclarator(statements[2]!, "let", "original");

  if (
    reserve?.type !== "CallExpression" ||
    reserveCallee?.type !== "MemberExpression" ||
    reserveCallee.computed === true ||
    astIdentifierName(reserveCallee.object) !== port ||
    astIdentifierName(reserveCallee.property) !== "reserve" ||
    reserveArgs.length !== 2 ||
    astIdentifierName(reserveArgs[0]) !== permit ||
    astStringLiteral(token) !== expected.siteId ||
    !token ||
    astSpan(token).start !== siteIdSpan.start ||
    astSpan(token).end !== siteIdSpan.end ||
    !originalDeclaration ||
    (originalDeclaration.init !== null && originalDeclaration.init !== undefined) ||
    !isExactOriginalImportTry(
      statements[3]!,
      port,
      "ticket",
      "original",
      expected.specifier,
      imports,
      bytes,
      specifierSpan,
      importSpan,
    ) ||
    !isExactObserveTry(statements[4]!, port, "ticket", "original")
  )
    return false;

  return isExpectedStartupReturn(statements[5]!, expected.declarationKey, "original", port);
}

function isExactOriginalImportTry(
  value: AstRecord,
  port: string,
  ticket: string,
  promise: string,
  specifier: string,
  imports: readonly AstRecord[],
  bytes: Uint8Array,
  specifierSpan: SourceSpan,
  importSpan: SourceSpan,
): boolean {
  const block = directStatements(value.block);
  const assignmentStatement = block?.length === 1 ? block[0] : undefined;
  const assignment = astRecord(assignmentStatement?.expression);
  const importExpression = astRecord(assignment?.right);
  const sourceNode = astRecord(importExpression?.source);
  const catchClause = astRecord(value.handler);
  const cause = astIdentifierName(catchClause?.param);
  const catchStatements = catchClause && directStatements(catchClause.body);
  const reportTry = catchStatements?.length === 2 ? catchStatements[0] : undefined;
  const reportStatements = reportTry && directStatements(reportTry.block);
  const reportCall = astRecord(
    reportStatements?.length === 1 ? reportStatements[0]?.expression : undefined,
  );
  const reportCallee = astRecord(reportCall?.callee);
  const reportArgs = astArray(reportCall?.arguments) ?? [];
  const reportCatch = astRecord(reportTry?.handler);
  const originalThrow = catchStatements?.[1];

  if (
    value.type !== "TryStatement" ||
    (value.finalizer !== undefined && value.finalizer !== null) ||
    !block ||
    block.length !== 1 ||
    assignmentStatement?.type !== "ExpressionStatement" ||
    assignment?.type !== "AssignmentExpression" ||
    assignment.operator !== "=" ||
    astIdentifierName(assignment.left) !== promise ||
    !importExpression ||
    importExpression.type !== "ImportExpression" ||
    (importExpression.options !== undefined && importExpression.options !== null) ||
    !sourceNode ||
    astStringLiteral(sourceNode) !== specifier ||
    !cause ||
    imports.filter((node) => node === importExpression).length !== 1 ||
    astSpan(sourceNode).start !== specifierSpan.start ||
    astSpan(sourceNode).end !== specifierSpan.end ||
    astSpan(importExpression).start !== importSpan.start ||
    astSpan(importExpression).end !== importSpan.end ||
    !validByteSpanInSource(bytes, specifierSpan) ||
    !validByteSpanInSource(bytes, importSpan) ||
    reportTry?.type !== "TryStatement" ||
    !reportStatements ||
    reportStatements.length !== 1 ||
    reportCall?.type !== "CallExpression" ||
    reportCallee?.type !== "MemberExpression" ||
    reportCallee.computed === true ||
    astIdentifierName(reportCallee.object) !== port ||
    astIdentifierName(reportCallee.property) !== "threw" ||
    !checkedExpressionShapes(reportArgs, [ticket, cause]) ||
    reportCatch?.type !== "CatchClause" ||
    directStatements(reportCatch.body)?.length !== 0 ||
    (reportCatch.param !== undefined && reportCatch.param !== null) ||
    originalThrow?.type !== "ThrowStatement" ||
    astIdentifierName(originalThrow.argument) !== cause ||
    !catchStatements ||
    catchStatements.length !== 2
  )
    return false;

  return true;
}

function verifyManagedInitializationBootstrapBoundary(
  bootstrapBody: AstRecord,
  statements: readonly AstRecord[],
  windowName: string,
  developmentName: string,
  decoderName: string,
): boolean {
  const decoded = namedVariableDeclarator(bootstrapBody, "decodedDevelopment");
  const decodedCall = unwrapManagedInitializationExpression(decoded?.variable.init);
  const decodedArguments = astArray(decodedCall?.arguments) ?? [];
  const invalidGuard = statements[1];
  const assignmentStatement = statements[2];
  const assignment = astRecord(assignmentStatement?.expression);
  const facts = namedVariableDeclarator(bootstrapBody, "initialFacts");
  const factsConditional = astRecord(facts?.variable.init);
  const startup = namedVariableDeclarator(bootstrapBody, "startup");
  const factsGuardIndex = statements.findIndex((statement) =>
    guardedThrowRenderFaultTerms(statement, "&&", [
      `(${developmentName}.kind==="compatible")`,
      "!initialFacts",
    ]),
  );
  const factsGuard = factsGuardIndex >= 0 ? statements[factsGuardIndex] : undefined;
  const runtimeStatements = statements.filter(
    (statement) =>
      !["TSTypeAliasDeclaration", "TSInterfaceDeclaration", "EmptyStatement"].includes(
        String(statement.type),
      ),
  );

  return Boolean(
    decoded &&
    decoded.declaration.kind === "const" &&
    declarationInitializer(decoded.declaration, "decodedDevelopment") === decoded.variable.init &&
    decodedCall?.type === "CallExpression" &&
    expressionShape(decodedCall.callee) === decoderName &&
    decodedArguments.length === 2 &&
    expressionShape(decodedArguments[0]) === developmentName &&
    expressionShape(decodedArguments[1]) === `${windowName}.location.href` &&
    statements[0] === decoded.declaration &&
    runtimeStatements[0] === decoded.declaration &&
    invalidGuard?.type === "IfStatement" &&
    directThrowInIf(invalidGuard, "!decodedDevelopment") &&
    runtimeStatements[1] === invalidGuard &&
    assignmentStatement?.type === "ExpressionStatement" &&
    assignment?.type === "AssignmentExpression" &&
    assignment.operator === "=" &&
    expressionShape(assignment.left) === developmentName &&
    expressionShape(assignment.right) === "decodedDevelopment" &&
    runtimeStatements[2] === assignmentStatement &&
    facts &&
    facts.declaration.kind === "const" &&
    factsConditional?.type === "ConditionalExpression" &&
    expressionShape(factsConditional.test) === `(${developmentName}.kind==="compatible")` &&
    callExpressionHasArguments(factsConditional.consequent, "decodeDevelopmentFacts", [
      `${developmentName}.facts`,
    ]) &&
    expressionShape(factsConditional.alternate) === "undefined" &&
    factsGuardIndex > statements.indexOf(assignmentStatement!) &&
    factsGuardIndex > statements.indexOf(facts.declaration) &&
    startup &&
    startup.declaration.kind === "const" &&
    expressionShape(startup.variable.init) ===
      `prepareDevelopmentStartupRuntime(${windowName},${developmentName})` &&
    statements.indexOf(startup.declaration) > factsGuardIndex &&
    runtimeStatements[3] === facts.declaration &&
    runtimeStatements[4] === factsGuard &&
    runtimeStatements[11] === startup.declaration &&
    exactStartupPrelude(runtimeStatements, windowName, developmentName),
  );
}

function exactStartupPrelude(
  rows: readonly AstRecord[],
  windowName: string,
  developmentName: string,
): boolean {
  const initial = (index: number, name: string) => {
    const row = rows[index];

    return row?.kind === "const" ? declarationInitializer(row, name) : undefined;
  };
  const event = astRecord(initial(6, "EventSourceConstructor"));
  const options = astRecord(initial(10, "coreOptions"));
  const fields = astArray(options?.properties);
  const spread = astRecord(fields?.[0]);
  const assets = astRecord(fields?.[1]);

  return (
    expressionShape(initial(5, "generatedAssets")) ===
      "snapshotGeneratedAssets(options.generatedAssets)" &&
    event?.type === "MemberExpression" &&
    event.computed === false &&
    astIdentifierName(unwrapManagedInitializationExpression(event.object)) === windowName &&
    astIdentifierName(event.property) === "EventSource" &&
    expressionShape(initial(7, "closeEventSource")) === "EventSourceConstructor.prototype.close" &&
    expressionShape(initial(8, "createConnectionIdentity")) ===
      `${windowName}.crypto.randomUUID.bind(${windowName}.crypto)` &&
    expressionShape(initial(9, "initialEventsURL")) ===
      `new URL(${developmentName}.eventsURL,${windowName}.location.href)` &&
    options?.type === "ObjectExpression" &&
    fields?.length === 2 &&
    spread?.type === "SpreadElement" &&
    astIdentifierName(spread.argument) === "options" &&
    assets?.shorthand === true &&
    astIdentifierName(assets.value) === "generatedAssets"
  );
}

function verifyManagedInitializationDecoderSource(program: AstRecord, source: string): boolean {
  const decoders = namedFunctionDeclarations(program, "decodeDevelopmentRootInitializationV6");
  const decoder = decoders.length === 1 ? decoders[0] : undefined;
  const statements = directStatements(decoder?.body);
  const guardedTry = astRecord(statements?.[0]);
  const body = directStatements(guardedTry?.block);

  return Boolean(
    decoder &&
    functionCatchesAndReturnsUndefined(decoder) &&
    (astArray(decoder.params) ?? []).length === 2 &&
    functionParameterName(decoder, 0) === "value" &&
    functionParameterName(decoder, 1) === "documentURL" &&
    guardedTry?.type === "TryStatement" &&
    body?.length === 15 &&
    exactWireRecordBody(program) &&
    exactManagedWireString(program) &&
    exactManagedWireNonemptyString(program) &&
    exactManagedWireNullableString(program) &&
    exactManagedWireArrayDecoder(program) &&
    exactManagedWireStringArrayDecoder(program) &&
    exactManagedValidDigest(program, source) &&
    exactManagedTypeEvidenceDecoder(program) &&
    exactManagedPropsEvidenceDecoder(program) &&
    exactManagedNativeMarkupEvidenceDecoder(program) &&
    exactManagedRootInitializationBody(body) &&
    exactManagedNativeImportSitesDecoder(program, source) &&
    exactManagedSameOriginInitializationURLDecoder(program) &&
    exactManagedPublicationDecoder(program) &&
    exactManagedRuntimeEntryDecoder(program) &&
    exactManagedLocalCapabilitiesDecoder(program) &&
    exactManagedFactsDecoder(program) &&
    exactManagedCompatibleComponentDecoder(program) &&
    exactManagedCompositionDecoder(program) &&
    exactManagedRootPolicyDecoder(program) &&
    !hasTopLevelBinding(program, "URL") &&
    !hasTopLevelBinding(program, "Number") &&
    !hasTopLevelBinding(program, "Math"),
  );
}

function exactManagedRootInitializationBody(body: readonly AstRecord[]): boolean {
  const callWithWireRecord = (
    value: unknown,
    firstArgument: string,
    required: readonly string[],
    optional?: readonly string[],
  ): boolean => {
    const call = astRecord(value);
    const args = astArray(call?.arguments) ?? [];

    return (
      call?.type === "CallExpression" &&
      expressionShape(call.callee) === "exactWireRecord" &&
      args.length === (optional === undefined ? 2 : 3) &&
      expressionShape(args[0]) === firstArgument &&
      exactStringArray(args[1], required) &&
      (optional === undefined || exactStringArray(args[2], optional))
    );
  };
  const conditionalCall = (
    value: unknown,
    test: string,
    callee: string,
    args: readonly string[],
  ): boolean => {
    const conditional = astRecord(value);

    return (
      conditional?.type === "ConditionalExpression" &&
      expressionShape(conditional.test) === test &&
      callExpressionHasArguments(conditional.consequent, callee, args) &&
      expressionShape(conditional.alternate) === "undefined"
    );
  };
  const init = (index: number, name: string): AstRecord | undefined =>
    declarationInitializer(body[index]!, name);
  const base = astRecord(init(0, "base"));
  const headerCall = init(1, "header");
  const headerGuard = body[2]!;
  const authorityBranch = astRecord(body[3]);
  const compatibilityGuard = body[4]!;
  const recordCall = init(5, "record");
  const siteInit = init(6, "nativeImportSites");
  const publicationInit = init(7, "publication");
  const factsInit = init(8, "facts");
  const runtimeInit = init(9, "runtimeEntry");
  const capabilitiesInit = init(10, "capabilities");
  const eventsInit = init(11, "eventsURL");
  const controlInit = init(12, "controlURL");
  const invalidGuard = body[13]!;
  const returned = body[14]!;
  const authorityStatements = directStatements(authorityBranch?.consequent);
  const authorityRecord =
    authorityStatements && declarationInitializer(authorityStatements[0]!, "record");
  const authoritySites =
    authorityStatements && declarationInitializer(authorityStatements[1]!, "nativeImportSites");
  const authorityPublication =
    authorityStatements && declarationInitializer(authorityStatements[2]!, "publication");
  const authorityEvents =
    authorityStatements && declarationInitializer(authorityStatements[3]!, "eventsURL");
  const authorityControl =
    authorityStatements && declarationInitializer(authorityStatements[4]!, "controlURL");
  const compatibleRequired = [
    "kind",
    "root",
    "initialAssetAttemptId",
    "nativeImportSites",
    "eventsURL",
    "controlURL",
    "publication",
    "facts",
    "runtimeEntry",
    "capabilities",
  ];
  const authorityRequired = [
    "kind",
    "root",
    "initialAssetAttemptId",
    "nativeImportSites",
    "eventsURL",
    "controlURL",
    "publication",
  ];

  if (
    !newExpressionHasArguments(base, "URL", ["documentURL"]) ||
    !callWithWireRecord(
      headerCall,
      "value",
      ["kind"],
      [
        "root",
        "initialAssetAttemptId",
        "nativeImportSites",
        "eventsURL",
        "controlURL",
        "publication",
        "facts",
        "runtimeEntry",
        "capabilities",
      ],
    ) ||
    !guardedReturnUndefinedTerms(headerGuard, "||", ["!header"]) ||
    authorityBranch?.type !== "IfStatement" ||
    expressionShape(authorityBranch.test) !== '(header.kind==="authority-only")' ||
    (authorityBranch.alternate !== undefined && authorityBranch.alternate !== null) ||
    authorityStatements?.length !== 7 ||
    !callWithWireRecord(authorityRecord, "value", authorityRequired) ||
    !conditionalCall(authoritySites, "record", "decodeNativeImportSites", [
      "record.nativeImportSites",
    ]) ||
    !conditionalCall(authorityPublication, "record", "decodePublicationId", [
      "record.publication",
    ]) ||
    !conditionalCall(authorityEvents, "record", "decodeSameOriginInitializationURL", [
      "record.eventsURL",
      "base",
    ]) ||
    !conditionalCall(authorityControl, "record", "decodeSameOriginInitializationURL", [
      "record.controlURL",
      "base",
    ]) ||
    !exactManagedInitializationInvalidGuard(
      authorityStatements[5]!,
      "record",
      "nativeImportSites",
      [],
    ) ||
    !frozenObjectReturn(authorityStatements[6]!, {
      kind: '"authority-only"',
      root: "record.root",
      initialAssetAttemptId: "record.initialAssetAttemptId",
      nativeImportSites: "nativeImportSites",
      eventsURL: "eventsURL",
      controlURL: "controlURL",
      publication: "publication",
    }) ||
    !guardedReturnUndefinedTerms(compatibilityGuard, "||", ['(header.kind!=="compatible")']) ||
    !callWithWireRecord(recordCall, "value", compatibleRequired) ||
    !conditionalCall(siteInit, "record", "decodeNativeImportSites", ["record.nativeImportSites"]) ||
    !conditionalCall(publicationInit, "record", "decodePublicationId", ["record.publication"]) ||
    !conditionalCall(factsInit, "record", "decodeDevelopmentFacts", ["record.facts"]) ||
    !conditionalCall(runtimeInit, "record", "decodeRuntimeEntry", ["record.runtimeEntry"]) ||
    !conditionalCall(capabilitiesInit, "record", "decodeLocalRuntimeCapabilities", [
      "record.capabilities",
    ]) ||
    !conditionalCall(eventsInit, "record", "decodeSameOriginInitializationURL", [
      "record.eventsURL",
      "base",
    ]) ||
    !conditionalCall(controlInit, "record", "decodeSameOriginInitializationURL", [
      "record.controlURL",
      "base",
    ]) ||
    !exactManagedInitializationInvalidGuard(invalidGuard, "record", "nativeImportSites", [
      "!facts",
      "!runtimeEntry",
      "!capabilities",
    ]) ||
    !frozenObjectReturn(returned, {
      kind: '"compatible"',
      root: "record.root",
      initialAssetAttemptId: "record.initialAssetAttemptId",
      nativeImportSites: "nativeImportSites",
      eventsURL: "eventsURL",
      controlURL: "controlURL",
      publication: "publication",
      facts: "facts",
      runtimeEntry: "runtimeEntry",
      capabilities: "capabilities",
    })
  )
    return false;

  return true;
}

function exactManagedInitializationInvalidGuard(
  statement: AstRecord,
  recordName: string,
  sitesName: string,
  additionalTerms: readonly string[],
): boolean {
  if (
    statement.type !== "IfStatement" ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return false;

  const terms = logicalNodes(statement.test, "||");
  const body = ifConsequentNodes(statement);
  const returned = astRecord(body?.[0]);
  const siteChecks =
    terms?.filter((term) => {
      const call = astRecord(term);

      return (
        call?.type === "CallExpression" && expressionShape(call.callee) === `${sitesName}.some`
      );
    }) ?? [];
  const scalarTerms = (terms ?? [])
    .filter((term) => !siteChecks.includes(term))
    .map(expressionShape);
  const expected = [
    `!${recordName}`,
    `!wireNonemptyString(${recordName}.root)`,
    `!wireNonemptyString(${recordName}.initialAssetAttemptId)`,
    `!${sitesName}`,
    "!eventsURL",
    "!controlURL",
    "!publication",
    ...additionalTerms,
  ];
  const siteCheck = astRecord(siteChecks[0]);
  const callback = functionLike(astArray(siteCheck?.arguments)?.[0]);
  const callbackBody = functionBodyExpression(callback);

  return (
    terms !== undefined &&
    terms.length === expected.length + 1 &&
    siteChecks.length === 1 &&
    scalarTerms.every((term): term is string => term !== undefined) &&
    sameStrings([...(scalarTerms as string[])].sort(), [...expected].sort()) &&
    callback !== undefined &&
    functionParameterName(callback, 0) === "site" &&
    expressionShape(callbackBody) === "(site.assetAttemptId!==record.initialAssetAttemptId)" &&
    body?.length === 1 &&
    returned?.type === "ReturnStatement" &&
    astIdentifierName(returned.argument) === "undefined"
  );
}

function exactManagedFrozenObject(
  value: unknown,
  expected: Readonly<Record<string, string>>,
): boolean {
  const call = astRecord(value);
  const args = astArray(call?.arguments) ?? [];
  const object = astRecord(args[0]);
  const keys = object && objectPropertyKeys(object);

  return (
    call?.type === "CallExpression" &&
    expressionShape(call.callee) === "Object.freeze" &&
    args.length === 1 &&
    object?.type === "ObjectExpression" &&
    keys !== undefined &&
    keys.length === Object.keys(expected).length &&
    Object.keys(expected).every((name) => keys.includes(name)) &&
    Object.entries(expected).every(
      ([name, shape]) =>
        expressionShape(
          unwrapManagedInitializationExpression(uniqueObjectProperty(object, name)),
        ) === shape,
    )
  );
}

function exactManagedFrozenObjectReturn(
  statement: AstRecord,
  expected: Readonly<Record<string, string>>,
): boolean {
  return (
    statement.type === "ReturnStatement" && exactManagedFrozenObject(statement.argument, expected)
  );
}

function exactManagedAssignment(
  statement: unknown,
  name: string,
  operator: "=" | "+=",
  right: string,
): boolean {
  const node = astRecord(statement);
  const assignment = astRecord(node?.expression);

  return (
    node?.type === "ExpressionStatement" &&
    assignment?.type === "AssignmentExpression" &&
    assignment.operator === operator &&
    astIdentifierName(assignment.left) === name &&
    expressionShape(assignment.right) === right
  );
}

function exactManagedAuthoredTypeSpread(value: unknown): boolean {
  const spread = astRecord(value);
  const conditional = astUnparenthesized(spread?.argument);
  const present = astRecord(conditional?.consequent);
  const absent = astRecord(conditional?.alternate);
  const fields = astArray(present?.properties);
  const field = astRecord(fields?.[0]);

  return (
    spread?.type === "SpreadElement" &&
    conditional?.type === "ConditionalExpression" &&
    astIdentifierName(conditional.test) === "authoredType" &&
    present?.type === "ObjectExpression" &&
    fields?.length === 1 &&
    field?.type === "Property" &&
    field.kind === "init" &&
    !field.computed &&
    !field.method &&
    field.shorthand === true &&
    astIdentifierName(field.key) === "authoredType" &&
    astIdentifierName(field.value) === "authoredType" &&
    absent?.type === "ObjectExpression" &&
    astArray(absent.properties)?.length === 0
  );
}

function exactManagedWireRecordCall(
  value: unknown,
  firstArgument: string,
  required: readonly string[],
  optional?: readonly string[],
): boolean {
  const call = astRecord(value);
  const args = astArray(call?.arguments) ?? [];

  return (
    call?.type === "CallExpression" &&
    expressionShape(call.callee) === "exactWireRecord" &&
    args.length === (optional === undefined ? 2 : 3) &&
    expressionShape(args[0]) === firstArgument &&
    exactStringArray(args[1], required) &&
    (optional === undefined || exactStringArray(args[2], optional))
  );
}

function exactManagedConditionalCall(
  value: unknown,
  test: string,
  callee: string,
  args: readonly (string | readonly string[])[],
): boolean {
  const conditional = astRecord(value);

  return (
    conditional?.type === "ConditionalExpression" &&
    expressionShape(conditional.test) === test &&
    callExpressionHasArguments(conditional.consequent, callee, args) &&
    expressionShape(conditional.alternate) === "undefined"
  );
}

function exactManagedWireNonemptyString(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "wireNonemptyString");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const returned = astRecord(body?.[0]);

  return (
    fn !== undefined &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    body?.length === 1 &&
    returned?.type === "ReturnStatement" &&
    managedInitializationExpressionShape(returned.argument) ===
      '((typeof value==="string")&&(value.length>0))'
  );
}

function exactManagedWireString(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "wireString");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const returned = astRecord(body?.[0]);

  return (
    fn !== undefined &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    body?.length === 1 &&
    returned?.type === "ReturnStatement" &&
    managedInitializationExpressionShape(returned.argument) === '(typeof value==="string")'
  );
}

function exactManagedWireNullableString(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "wireNullableString");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const returned = astRecord(body?.[0]);

  return (
    fn !== undefined &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    body?.length === 1 &&
    returned?.type === "ReturnStatement" &&
    managedInitializationExpressionShape(returned.argument) ===
      '((value===null)||(typeof value==="string"))'
  );
}

function exactManagedWireArrayDecoder(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "wireArray");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const parameters = astArray(fn?.params) ?? [];
  const maximumLength = astRecord(parameters[1]);
  const maximumDefault = astRecord(maximumLength?.right);
  const body = directStatements(fn?.body);
  const loop = astRecord(body?.[6]);
  const loopInit = astRecord(loop?.init);
  const loopDeclarations = astArray(loopInit?.declarations) ?? [];
  const indexDeclaration = astRecord(loopDeclarations[0]);
  const loopBody = directStatements(loop?.body);
  const propertyGuard = astRecord(loopBody?.[1]);
  const push = astRecord(loopBody?.[2]?.expression);
  const pushArgs = astArray(push?.arguments) ?? [];
  const keysGuard = body?.[4];

  return Boolean(
    fn &&
    isSynchronousFunction(fn) &&
    parameters.length === 2 &&
    functionParameterName(fn, 0) === "value" &&
    functionParameterName(fn, 1) === "maximumLength" &&
    maximumLength?.type === "AssignmentPattern" &&
    astIdentifierName(maximumLength.left) === "maximumLength" &&
    expressionShape(maximumDefault) === "Number.MAX_SAFE_INTEGER" &&
    body?.length === 8 &&
    ["Array", "Number", "Object", "Reflect", "String"].every(
      (name) => !hasTopLevelBinding(program, name) && !hasNestedBindingName(fn, name),
    ) &&
    managedGuardedReturnUndefinedTerms(body[0]!, "||", [
      "!Array.isArray(value)",
      "!Number.isSafeInteger(maximumLength)",
      "(maximumLength<0)",
    ]) &&
    callExpressionHasArguments(
      declarationInitializer(body[1]!, "length"),
      "Object.getOwnPropertyDescriptor",
      ["value", '"length"'],
    ) &&
    managedGuardedReturnUndefinedTerms(body[2]!, "||", [
      "!length",
      '!Object.prototype.hasOwnProperty.call(length,"value")',
      "!Number.isSafeInteger(length.value)",
      "(length.value<0)",
      "(length.value>maximumLength)",
    ]) &&
    callExpressionHasArguments(declarationInitializer(body[3]!, "keys"), "Reflect.ownKeys", [
      "value",
    ]) &&
    managedGuardedReturnUndefinedTerms(keysGuard!, "||", [
      "(keys.length!==(length.value+1))",
      '!keys.includes("length")',
    ]) &&
    body[5]?.type === "VariableDeclaration" &&
    body[5]?.kind === "const" &&
    astArray(body[5]?.declarations)?.length === 1 &&
    astIdentifierName(astRecord(astArray(body[5]!.declarations)?.[0])?.id) === "result" &&
    astRecord(astRecord(astArray(body[5]!.declarations)?.[0])?.init)?.type === "ArrayExpression" &&
    loop?.type === "ForStatement" &&
    loopInit?.type === "VariableDeclaration" &&
    loopInit.kind === "let" &&
    loopDeclarations.length === 1 &&
    astIdentifierName(indexDeclaration?.id) === "index" &&
    expressionShape(indexDeclaration?.init) === "0" &&
    managedInitializationExpressionShape(loop.test) === "(index<length.value)" &&
    astRecord(loop.update)?.type === "UpdateExpression" &&
    astRecord(loop.update)?.operator === "++" &&
    astRecord(loop.update)?.prefix === false &&
    expressionShape(astRecord(loop.update)?.argument) === "index" &&
    loopBody?.length === 3 &&
    callExpressionHasArguments(
      declarationInitializer(loopBody[0]!, "property"),
      "Object.getOwnPropertyDescriptor",
      ["value", "String(index)"],
    ) &&
    managedGuardedReturnUndefinedTerms(propertyGuard!, "||", [
      "!property",
      "!property.enumerable",
      '!Object.prototype.hasOwnProperty.call(property,"value")',
    ]) &&
    push?.type === "CallExpression" &&
    expressionShape(push.callee) === "result.push" &&
    pushArgs.length === 1 &&
    expressionShape(pushArgs[0]) === "property.value" &&
    astRecord(body[7])?.type === "ReturnStatement" &&
    expressionShape(astRecord(body[7]!.argument)) === "result",
  );
}

function exactManagedWireStringArrayDecoder(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "wireStringArray");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const items = declarationInitializer(body?.[0] ?? (Object.create(null) as AstRecord), "items");
  const guard = astRecord(body?.[1]);
  const terms = guard?.type === "IfStatement" ? logicalNodes(guard.test, "||") : undefined;
  const someCall = astRecord(terms?.[1]);
  const someArgs = astArray(someCall?.arguments) ?? [];
  const callback = astRecord(someArgs[0]);
  const returned = astRecord(body?.[2]);
  const frozenCall = astRecord(unwrapManagedInitializationExpression(returned?.argument));
  const frozenArgs = astArray(frozenCall?.arguments) ?? [];
  const copied = astRecord(frozenArgs[0]);
  const copiedElements = astArray(copied?.elements) ?? [];

  return Boolean(
    fn &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    body?.length === 3 &&
    callExpressionHasArguments(items, "wireArray", ["value"]) &&
    guard?.type === "IfStatement" &&
    guard.alternate == null &&
    terms?.length === 2 &&
    managedInitializationExpressionShape(terms[0]) === "!items" &&
    someCall?.type === "CallExpression" &&
    expressionShape(someCall.callee) === "items.some" &&
    someArgs.length === 1 &&
    callback?.type === "ArrowFunctionExpression" &&
    isSynchronousFunction(callback) &&
    astArray(callback.params)?.length === 1 &&
    astIdentifierName(astArray(callback.params)?.[0]) === "item" &&
    managedInitializationExpressionShape(callback.body) === "!wireString(item)" &&
    ifConsequentNodes(guard)?.length === 1 &&
    astRecord(ifConsequentNodes(guard)?.[0])?.type === "ReturnStatement" &&
    astIdentifierName(astRecord(ifConsequentNodes(guard)?.[0])?.argument) === "undefined" &&
    returned?.type === "ReturnStatement" &&
    frozenCall?.type === "CallExpression" &&
    expressionShape(frozenCall.callee) === "Object.freeze" &&
    frozenArgs.length === 1 &&
    copied?.type === "ArrayExpression" &&
    copiedElements.length === 1 &&
    astRecord(copiedElements[0])?.type === "SpreadElement" &&
    expressionShape(astRecord(copiedElements[0])?.argument) === "items",
  );
}

function managedInitializationExpressionShape(value: unknown): string | undefined {
  const node = unwrapManagedInitializationExpression(value);

  if (!node) return undefined;

  if (
    node.type === "Identifier" ||
    node.type === "Literal" ||
    node.type === "StringLiteral" ||
    node.type === "NumericLiteral" ||
    node.type === "BooleanLiteral" ||
    node.type === "NullLiteral"
  )
    return expressionShape(node);

  if (node.type === "MemberExpression") {
    const object = managedInitializationExpressionShape(node.object);
    const property =
      node.computed === true
        ? managedInitializationExpressionShape(node.property)
        : (astIdentifierName(node.property) ?? astStringLiteral(node.property));

    return object !== undefined && property !== undefined
      ? node.computed === true
        ? `${object}[${property}]`
        : `${object}.${property}`
      : undefined;
  }

  if (node.type === "CallExpression" || node.type === "NewExpression") {
    const callee = managedInitializationExpressionShape(node.callee);
    const args = astArray(node.arguments) ?? [];

    if (
      callee === undefined ||
      args.some((argument) => astRecord(argument)?.type === "SpreadElement")
    )
      return undefined;

    const shapes = args.map(managedInitializationExpressionShape);

    if (shapes.some((shape) => shape === undefined)) return undefined;
    const prefix = node.type === "NewExpression" ? "new " : "";

    return `${prefix}${callee}(${(shapes as string[]).join(",")})`;
  }

  if (node.type === "UnaryExpression") {
    const argument = managedInitializationExpressionShape(node.argument);

    return typeof node.operator === "string" && argument !== undefined
      ? `${node.operator === "typeof" ? "typeof " : node.operator}${argument}`
      : undefined;
  }

  if (node.type === "BinaryExpression" || node.type === "LogicalExpression") {
    const left = managedInitializationExpressionShape(node.left);
    const right = managedInitializationExpressionShape(node.right);

    return typeof node.operator === "string" && left !== undefined && right !== undefined
      ? `(${left}${node.operator}${right})`
      : undefined;
  }

  if (node.type === "AwaitExpression") {
    const argument = managedInitializationExpressionShape(node.argument);

    return argument === undefined ? undefined : `await ${argument}`;
  }

  if (node.type === "SequenceExpression") {
    const expressions = (astArray(node.expressions) ?? []).map(
      managedInitializationExpressionShape,
    );

    return expressions.length === 0 || expressions.some((shape) => shape === undefined)
      ? undefined
      : `(${(expressions as string[]).join(",")})`;
  }

  return expressionShape(node);
}

function managedGuardedReturnUndefinedTerms(
  statement: AstRecord,
  operator: "&&" | "||",
  expectedTerms: readonly string[],
): boolean {
  if (
    statement.type !== "IfStatement" ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return false;

  const nodes = logicalNodes(statement.test, operator);
  const terms = nodes?.map(managedInitializationExpressionShape);
  const body = ifConsequentNodes(statement);
  const returned = astRecord(body?.[0]);

  return (
    terms !== undefined &&
    terms.every((term): term is string => term !== undefined) &&
    sameStrings([...(terms as string[])].sort(), [...expectedTerms].sort()) &&
    body?.length === 1 &&
    returned?.type === "ReturnStatement" &&
    astIdentifierName(returned.argument) === "undefined"
  );
}

function exactManagedNativeImportSitesDecoder(program: AstRecord, source: string): boolean {
  const functions = namedFunctionDeclarations(program, "decodeNativeImportSites");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const rows = declarationInitializer(body?.[0] ?? (Object.create(null) as AstRecord), "rows");
  const loop = astRecord(body?.[4]);
  const loopBody = directStatements(loop?.body);
  const record = declarationInitializer(
    loopBody?.[0] ?? (Object.create(null) as AstRecord),
    "record",
  );
  const rejected = astRecord(loopBody?.[1]);
  const rejectionTerms =
    rejected?.type === "IfStatement" ? logicalNodes(rejected.test, "||") : undefined;
  const regexFailure =
    rejectionTerms?.filter((term) => {
      const negation = astRecord(term);
      const call = astRecord(negation?.argument);
      const callee = astRecord(call?.callee);
      const args = astArray(call?.arguments) ?? [];
      const property = callee && staticMemberProperty(callee);

      return (
        negation?.type === "UnaryExpression" &&
        negation.operator === "!" &&
        call?.type === "CallExpression" &&
        callee !== undefined &&
        property === "test" &&
        args.length === 1 &&
        isRegExpLiteral(callee.object, source, "/^[0-9a-f]{64}$/") &&
        expressionShape(args[0]) === "record.siteId"
      );
    }) ?? [];
  const scalarTerms = (rejectionTerms ?? [])
    .filter((term) => !regexFailure.some((regex) => regex === term))
    .map(expressionShape);
  const siteIdAdd = astRecord(loopBody?.[2]?.expression);
  const decodedPush = astRecord(loopBody?.[3]?.expression);
  const decodedPushArgs = astArray(decodedPush?.arguments) ?? [];
  const loopVariable = astRecord(astArray(astRecord(loop?.left)?.declarations)?.[0]);

  return Boolean(
    fn &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    body?.length === 6 &&
    loop?.type === "ForOfStatement" &&
    loop.left &&
    astRecord(loop.left)?.type === "VariableDeclaration" &&
    astRecord(loop.left)?.kind === "const" &&
    astIdentifierName(loopVariable?.id) === "value" &&
    expressionShape(loop.right) === "rows" &&
    callExpressionHasArguments(rows, "wireArray", ["value", "MAX_COMPILED_NATIVE_MARKUP_SITES"]) &&
    guardedReturnUndefinedTerms(body[1]!, "||", ["!rows"]) &&
    newExpressionHasArguments(declarationInitializer(body[2]!, "siteIds"), "Set", []) &&
    astRecord(declarationInitializer(body[3]!, "decoded"))?.type === "ArrayExpression" &&
    (astArray(astRecord(declarationInitializer(body[3]!, "decoded"))?.elements) ?? []).length ===
      0 &&
    loopBody?.length === 4 &&
    exactManagedWireRecordCall(record, "value", ["siteId", "href", "assetAttemptId"]) &&
    rejected?.type === "IfStatement" &&
    rejectionTerms?.length === 6 &&
    regexFailure.length === 1 &&
    scalarTerms.every((term): term is string => term !== undefined) &&
    sameStrings(
      [...(scalarTerms as string[])].sort(),
      [
        "!record",
        '(typeof record.siteId!=="string")',
        "!wireNonemptyString(record.href)",
        "!wireNonemptyString(record.assetAttemptId)",
        "siteIds.has(record.siteId)",
      ].sort(),
    ) &&
    ifConsequentNodes(rejected)?.length === 1 &&
    astRecord(ifConsequentNodes(rejected)?.[0])?.type === "ReturnStatement" &&
    astIdentifierName(astRecord(ifConsequentNodes(rejected)?.[0])?.argument) === "undefined" &&
    callExpressionHasArguments(siteIdAdd, "siteIds.add", ["record.siteId"]) &&
    decodedPush?.type === "CallExpression" &&
    expressionShape(decodedPush.callee) === "decoded.push" &&
    decodedPushArgs.length === 1 &&
    exactManagedFrozenObject(decodedPushArgs[0], {
      siteId: "record.siteId",
      href: "record.href",
      assetAttemptId: "record.assetAttemptId",
    }) &&
    body[5]?.type === "ReturnStatement" &&
    expressionShape(astRecord(body[5]!.argument)?.callee) === "Object.freeze" &&
    expressionShape(astArray(astRecord(body[5]!.argument)?.arguments)?.[0]) === "decoded",
  );
}

function exactManagedSameOriginInitializationURLDecoder(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "decodeSameOriginInitializationURL");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const endpoint = declarationInitializer(
    body?.[1] ?? (Object.create(null) as AstRecord),
    "endpoint",
  );

  return Boolean(
    fn &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    functionParameterName(fn, 1) === "documentURL" &&
    body?.length === 4 &&
    guardedReturnUndefinedTerms(body[0]!, "||", ["!wireNonemptyString(value)"]) &&
    newExpressionHasArguments(endpoint, "URL", ["value", "documentURL"]) &&
    guardedReturnUndefinedTerms(body[2]!, "||", [
      '(documentURL.origin==="null")',
      "(endpoint.origin!==documentURL.origin)",
    ]) &&
    body[3]?.type === "ReturnStatement" &&
    expressionShape(body[3]!.argument) === "endpoint.href",
  );
}

function exactManagedPublicationDecoder(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "decodePublicationId");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const record = declarationInitializer(body?.[0] ?? (Object.create(null) as AstRecord), "record");

  return Boolean(
    fn &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    body?.length === 3 &&
    exactManagedWireRecordCall(record, "value", ["epoch", "sequence", "buildIdentity"]) &&
    managedGuardedReturnUndefinedTerms(body[1]!, "||", [
      "!record",
      "!wireNonemptyString(record.epoch)",
      "!Number.isSafeInteger(record.sequence)",
      "(record.sequence<0)",
      "!validDigest(record.buildIdentity)",
    ]) &&
    exactManagedFrozenObjectReturn(body[2]!, {
      epoch: "record.epoch",
      sequence: "record.sequence",
      buildIdentity: "record.buildIdentity",
    }),
  );
}

function exactManagedRuntimeEntryDecoder(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "decodeRuntimeEntry");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const record = declarationInitializer(body?.[0] ?? (Object.create(null) as AstRecord), "record");

  return Boolean(
    fn &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    body?.length === 3 &&
    exactManagedWireRecordCall(record, "value", ["asset", "closureHash"]) &&
    guardedReturnUndefinedTerms(body[1]!, "||", [
      "!record",
      "!wireNonemptyString(record.asset)",
      "!wireNonemptyString(record.closureHash)",
    ]) &&
    exactManagedFrozenObjectReturn(body[2]!, {
      asset: "record.asset",
      closureHash: "record.closureHash",
    }),
  );
}

function exactManagedLocalCapabilitiesDecoder(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "decodeLocalRuntimeCapabilities");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const record = declarationInitializer(body?.[0] ?? (Object.create(null) as AstRecord), "record");
  const runtime = declarationInitializer(
    body?.[1] ?? (Object.create(null) as AstRecord),
    "runtime",
  );
  const styles = declarationInitializer(body?.[2] ?? (Object.create(null) as AstRecord), "styles");
  const invalid = body?.[3];
  const invalidTerms =
    invalid?.type === "IfStatement" ? logicalTerms(invalid.test, "||") : undefined;

  return Boolean(
    fn &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    body?.length === 5 &&
    exactManagedWireRecordCall(record, "value", ["runtime"], ["styles"]) &&
    isManagedOptionalMember(runtime, "record", "runtime") &&
    isManagedOptionalMember(styles, "record", "styles") &&
    invalid?.type === "IfStatement" &&
    invalidTerms !== undefined &&
    sameStrings(
      [...invalidTerms].sort(),
      [
        "!record",
        "(runtime===null)",
        '((typeof runtime!=="object")&&(typeof runtime!=="function"))',
        '((styles!==undefined)&&((styles===null)||((typeof styles!=="object")&&(typeof styles!=="function"))))',
      ].sort(),
    ) &&
    ifConsequentNodes(invalid)?.length === 1 &&
    astRecord(ifConsequentNodes(invalid)?.[0])?.type === "ReturnStatement" &&
    astIdentifierName(astRecord(ifConsequentNodes(invalid)?.[0])?.argument) === "undefined" &&
    body[4]?.type === "ReturnStatement" &&
    expressionShape(unwrapManagedInitializationExpression(body[4]!.argument)) === "value",
  );
}

function exactManagedFactsDecoder(program: AstRecord): boolean {
  const wrapperFunctions = namedFunctionDeclarations(program, "decodeDevelopmentFacts");
  const wrapper = wrapperFunctions.length === 1 ? wrapperFunctions[0] : undefined;
  const wrapperStatements = directStatements(wrapper?.body);
  const wrapperTry = astRecord(wrapperStatements?.[0]);
  const wrapperTryBody = directStatements(wrapperTry?.block);
  const wrapperReturn = astRecord(wrapperTryBody?.[0]);
  const updateFunctions = namedFunctionDeclarations(program, "decodeUpdateFacts");
  const update = updateFunctions.length === 1 ? updateFunctions[0] : undefined;
  const updateBody = directStatements(update?.body);
  const updateRecord = declarationInitializer(
    updateBody?.[0] ?? (Object.create(null) as AstRecord),
    "record",
  );
  const rawComponents = declarationInitializer(
    updateBody?.[1] ?? (Object.create(null) as AstRecord),
    "rawComponents",
  );
  const requiredCss = declarationInitializer(
    updateBody?.[2] ?? (Object.create(null) as AstRecord),
    "requiredCss",
  );
  const rawCompositions = declarationInitializer(
    updateBody?.[3] ?? (Object.create(null) as AstRecord),
    "rawCompositions",
  );
  const components = declarationInitializer(
    updateBody?.[5] ?? (Object.create(null) as AstRecord),
    "components",
  );
  const componentPreservations = declarationInitializer(
    updateBody?.[6] ?? (Object.create(null) as AstRecord),
    "componentPreservations",
  );
  const nativeCount = astRecord(updateBody?.[7]);
  const componentLoop = astRecord(updateBody?.[8]);
  const componentLoopBody = directStatements(componentLoop?.body);
  const componentNativeMarkupBody = directStatements(astRecord(componentLoopBody?.[3])?.consequent);
  const component = declarationInitializer(
    componentLoopBody?.[0] ?? (Object.create(null) as AstRecord),
    "component",
  );
  const compositionLoop = astRecord(updateBody?.[10]);
  const compositionLoopBody = directStatements(compositionLoop?.body);
  const composition = declarationInitializer(
    compositionLoopBody?.[0] ?? (Object.create(null) as AstRecord),
    "composition",
  );
  const projectPolicy = declarationInitializer(
    updateBody?.[11] ?? (Object.create(null) as AstRecord),
    "projectPolicy",
  );
  const returned = astRecord(updateBody?.[13]);
  const frozenReturn = astRecord(unwrapManagedInitializationExpression(returned?.argument));
  const frozenArgs = astArray(frozenReturn?.arguments) ?? [];

  return Boolean(
    wrapper &&
    functionCatchesAndReturnsUndefined(wrapper) &&
    functionParameterName(wrapper, 0) === "value" &&
    wrapperTry?.type === "TryStatement" &&
    wrapperTryBody?.length === 1 &&
    wrapperReturn?.type === "ReturnStatement" &&
    callExpressionHasArguments(wrapperReturn.argument, "decodeUpdateFacts", ["value"]) &&
    update &&
    isSynchronousFunction(update) &&
    functionParameterName(update, 0) === "value" &&
    updateBody?.length === 14 &&
    exactManagedWireRecordCall(updateRecord, "value", [
      "version",
      "revision",
      "evaluationSafe",
      "requiredCss",
      "components",
      "updateVersion",
      "graphHash",
      "runtimeAbi",
      "hydrationAbi",
      "progressiveEncodingAbi",
      "styleTopologyHash",
      "projectPolicy",
      "compositions",
    ]) &&
    exactManagedConditionalCall(rawComponents, "record", "wireArray", ["record.components"]) &&
    exactManagedConditionalCall(requiredCss, "record", "wireStringArray", ["record.requiredCss"]) &&
    exactManagedConditionalCall(rawCompositions, "record", "wireArray", ["record.compositions"]) &&
    guardedReturnUndefinedTerms(updateBody![4]!, "||", [
      "!record",
      "(record.version!==3)",
      "(record.updateVersion!==5)",
      "!wireNonemptyString(record.revision)",
      '(typeof record.evaluationSafe!=="boolean")',
      "!requiredCss",
      "!wireNonemptyString(record.graphHash)",
      "!wireNullableString(record.runtimeAbi)",
      "!wireNullableString(record.hydrationAbi)",
      "!wireNullableString(record.progressiveEncodingAbi)",
      "!wireNullableString(record.styleTopologyHash)",
      "!rawComponents",
      "!rawCompositions",
    ]) &&
    astRecord(components)?.type === "ArrayExpression" &&
    newExpressionHasArguments(componentPreservations, "Set", []) &&
    nativeCount?.type === "VariableDeclaration" &&
    nativeCount.kind === "let" &&
    astArray(nativeCount.declarations)?.length === 1 &&
    astIdentifierName(astRecord(astArray(nativeCount.declarations)?.[0])?.id) ===
      "nativeMarkupSiteCount" &&
    expressionShape(astRecord(astArray(nativeCount.declarations)?.[0])?.init) === "0" &&
    componentLoop?.type === "ForOfStatement" &&
    astIdentifierName(astRecord(astArray(astRecord(componentLoop.left)?.declarations)?.[0])?.id) ===
      "rawComponent" &&
    expressionShape(componentLoop.right) === "rawComponents" &&
    componentLoopBody?.length === 5 &&
    callExpressionHasArguments(component, "decodeCompatibleComponent", [
      "rawComponent",
      "(MAX_COMPILED_NATIVE_MARKUP_SITES-nativeMarkupSiteCount)",
    ]) &&
    managedGuardedReturnUndefinedTerms(componentLoopBody[1]!, "||", [
      "!component",
      "componentPreservations.has(component.preservation)",
    ]) &&
    expressionShape(componentLoopBody[2]?.expression) ===
      "componentPreservations.add(component.preservation)" &&
    astRecord(componentLoopBody[3])?.type === "IfStatement" &&
    expressionShape(astRecord(componentLoopBody[3])?.test) ===
      '(component.nativeMarkup.kind==="sites")' &&
    componentNativeMarkupBody?.length === 2 &&
    exactManagedAssignment(
      componentNativeMarkupBody[0],
      "nativeMarkupSiteCount",
      "+=",
      "component.nativeMarkup.entries.length",
    ) &&
    managedGuardedReturnUndefinedTerms(componentNativeMarkupBody[1]!, "||", [
      "(nativeMarkupSiteCount>MAX_COMPILED_NATIVE_MARKUP_SITES)",
    ]) &&
    expressionShape(componentLoopBody[4]?.expression) === "components.push(component)" &&
    astRecord(declarationInitializer(updateBody![9]!, "compositions"))?.type ===
      "ArrayExpression" &&
    compositionLoop?.type === "ForOfStatement" &&
    astIdentifierName(
      astRecord(astArray(astRecord(compositionLoop.left)?.declarations)?.[0])?.id,
    ) === "rawComposition" &&
    expressionShape(compositionLoop.right) === "rawCompositions" &&
    compositionLoopBody?.length === 3 &&
    callExpressionHasArguments(composition, "decodeComposition", ["rawComposition"]) &&
    guardedReturnUndefined(compositionLoopBody[1]!, "!composition") &&
    expressionShape(compositionLoopBody[2]?.expression) === "compositions.push(composition)" &&
    callExpressionHasArguments(projectPolicy, "decodeRootPolicyEvidence", [
      "record.projectPolicy",
    ]) &&
    guardedReturnUndefined(updateBody![12]!, "!projectPolicy") &&
    returned?.type === "ReturnStatement" &&
    frozenReturn?.type === "CallExpression" &&
    expressionShape(frozenReturn.callee) === "Object.freeze" &&
    frozenArgs.length === 1 &&
    exactManagedFrozenObject(frozenReturn, {
      version: "3",
      revision: "record.revision",
      evaluationSafe: "record.evaluationSafe",
      requiredCss: "requiredCss",
      components: "Object.freeze(components)",
      updateVersion: "5",
      graphHash: "record.graphHash",
      runtimeAbi: "record.runtimeAbi",
      hydrationAbi: "record.hydrationAbi",
      progressiveEncodingAbi: "record.progressiveEncodingAbi",
      styleTopologyHash: "record.styleTopologyHash",
      projectPolicy: "projectPolicy",
      compositions: "Object.freeze(compositions)",
    }),
  );
}

function exactManagedCompatibleComponentDecoder(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "decodeCompatibleComponent");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const record = declarationInitializer(body?.[0] ?? (Object.create(null) as AstRecord), "record");
  const props = declarationInitializer(body?.[2] ?? (Object.create(null) as AstRecord), "props");
  const nativeMarkup = declarationInitializer(
    body?.[3] ?? (Object.create(null) as AstRecord),
    "nativeMarkup",
  );
  const rawSlots = declarationInitializer(
    body?.[4] ?? (Object.create(null) as AstRecord),
    "rawSlots",
  );
  const rawEffects = declarationInitializer(
    body?.[5] ?? (Object.create(null) as AstRecord),
    "rawEffects",
  );
  const slotLoop = astRecord(body?.[8]);
  const slotBody = directStatements(slotLoop?.body);
  const slot = declarationInitializer(slotBody?.[0] ?? (Object.create(null) as AstRecord), "slot");
  const slotType = declarationInitializer(
    slotBody?.[2] ?? (Object.create(null) as AstRecord),
    "valueType",
  );
  const slotPush = astRecord(slotBody?.[4]?.expression);
  const slotPushArgs = astArray(slotPush?.arguments) ?? [];
  const effectLoop = astRecord(body?.[10]);
  const effectBody = directStatements(effectLoop?.body);
  const effect = declarationInitializer(
    effectBody?.[0] ?? (Object.create(null) as AstRecord),
    "effect",
  );
  const effectPush = astRecord(effectBody?.[2]?.expression);
  const effectPushArgs = astArray(effectPush?.arguments) ?? [];
  const returned = astRecord(body?.[11]);
  const frozen = astRecord(unwrapManagedInitializationExpression(returned?.argument));
  const frozenArgs = astArray(frozen?.arguments) ?? [];

  return Boolean(
    fn &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    functionParameterName(fn, 1) === "remainingNativeMarkupSiteBudget" &&
    body?.length === 12 &&
    exactManagedWireRecordCall(record, "value", [
      "preservation",
      "ownerHash",
      "nativeHash",
      "captureHash",
      "rebindHash",
      "props",
      "nativeMarkup",
      "stateSlots",
      "effects",
    ]) &&
    managedGuardedReturnUndefinedTerms(body[1]!, "||", [
      "!record",
      "!wireNonemptyString(record.preservation)",
      "!wireNonemptyString(record.ownerHash)",
      "!wireNonemptyString(record.nativeHash)",
      "!wireNonemptyString(record.captureHash)",
      "!wireNonemptyString(record.rebindHash)",
    ]) &&
    callExpressionHasArguments(props, "decodePropsEvidence", ["record.props"]) &&
    callExpressionHasArguments(nativeMarkup, "decodeNativeMarkupEvidence", [
      "record.nativeMarkup",
      "remainingNativeMarkupSiteBudget",
    ]) &&
    exactManagedPropsEvidenceDecoder(program) &&
    exactManagedNativeMarkupEvidenceDecoder(program) &&
    callExpressionHasArguments(rawSlots, "wireArray", ["record.stateSlots"]) &&
    callExpressionHasArguments(rawEffects, "wireArray", ["record.effects"]) &&
    managedGuardedReturnUndefinedTerms(body[6]!, "||", [
      "!props",
      "!nativeMarkup",
      "!rawSlots",
      "!rawEffects",
    ]) &&
    astRecord(declarationInitializer(body[7]!, "stateSlots"))?.type === "ArrayExpression" &&
    slotLoop?.type === "ForOfStatement" &&
    astIdentifierName(astRecord(astArray(astRecord(slotLoop.left)?.declarations)?.[0])?.id) ===
      "rawSlot" &&
    expressionShape(slotLoop.right) === "rawSlots" &&
    slotBody?.length === 5 &&
    exactManagedWireRecordCall(slot, "rawSlot", [
      "preservation",
      "originHash",
      "configurationHash",
      "valueType",
      "initializerHash",
    ]) &&
    exactManagedTypeEvidenceDecoder(program) &&
    managedGuardedReturnUndefinedTerms(slotBody[1]!, "||", [
      "!slot",
      "!wireNonemptyString(slot.preservation)",
      "!wireNonemptyString(slot.originHash)",
      "!wireNonemptyString(slot.configurationHash)",
      "!wireNonemptyString(slot.initializerHash)",
    ]) &&
    callExpressionHasArguments(slotType, "decodeTypeEvidence", ["slot.valueType"]) &&
    guardedReturnUndefined(slotBody[3]!, "!valueType") &&
    slotPush?.type === "CallExpression" &&
    expressionShape(slotPush.callee) === "stateSlots.push" &&
    slotPushArgs.length === 1 &&
    exactManagedFrozenObject(slotPushArgs[0], {
      preservation: "slot.preservation",
      originHash: "slot.originHash",
      configurationHash: "slot.configurationHash",
      valueType: "valueType",
      initializerHash: "slot.initializerHash",
    }) &&
    astRecord(declarationInitializer(body[9]!, "effects"))?.type === "ArrayExpression" &&
    effectLoop?.type === "ForOfStatement" &&
    astIdentifierName(astRecord(astArray(astRecord(effectLoop.left)?.declarations)?.[0])?.id) ===
      "rawEffect" &&
    expressionShape(effectLoop.right) === "rawEffects" &&
    effectBody?.length === 3 &&
    exactManagedWireRecordCall(effect, "rawEffect", [
      "preservation",
      "scopeHash",
      "transitiveHash",
    ]) &&
    managedGuardedReturnUndefinedTerms(effectBody[1]!, "||", [
      "!effect",
      "!wireNonemptyString(effect.preservation)",
      "!wireNonemptyString(effect.scopeHash)",
      "!wireNonemptyString(effect.transitiveHash)",
    ]) &&
    effectPush?.type === "CallExpression" &&
    expressionShape(effectPush.callee) === "effects.push" &&
    effectPushArgs.length === 1 &&
    exactManagedFrozenObject(effectPushArgs[0], {
      preservation: "effect.preservation",
      scopeHash: "effect.scopeHash",
      transitiveHash: "effect.transitiveHash",
    }) &&
    returned?.type === "ReturnStatement" &&
    frozen?.type === "CallExpression" &&
    expressionShape(frozen.callee) === "Object.freeze" &&
    frozenArgs.length === 1 &&
    exactManagedFrozenObject(frozen, {
      preservation: "record.preservation",
      ownerHash: "record.ownerHash",
      nativeHash: "record.nativeHash",
      captureHash: "record.captureHash",
      rebindHash: "record.rebindHash",
      props: "props",
      nativeMarkup: "nativeMarkup",
      stateSlots: "Object.freeze(stateSlots)",
      effects: "Object.freeze(effects)",
    }),
  );
}

function exactManagedTypeEvidenceDecoder(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "decodeTypeEvidence");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const header = declarationInitializer(body?.[0] ?? (Object.create(null) as AstRecord), "header");
  const structuralBranch = astRecord(body?.[2]);
  const structuralBody = directStatements(structuralBranch?.consequent);
  const structuralRecord = declarationInitializer(
    structuralBody?.[0] ?? (Object.create(null) as AstRecord),
    "record",
  );
  const unchangedBranch = astRecord(body?.[3]);
  const unchangedBody = directStatements(unchangedBranch?.consequent);
  const unchangedRecord = declarationInitializer(
    unchangedBody?.[0] ?? (Object.create(null) as AstRecord),
    "record",
  );
  const unprovedBranch = astRecord(body?.[4]);
  const unprovedBody = directStatements(unprovedBranch?.consequent);
  const unprovedRecord = declarationInitializer(
    unprovedBody?.[0] ?? (Object.create(null) as AstRecord),
    "record",
  );
  const failures = namedVariableDeclarator(program, "typeEvidenceFailures");
  const failureValues = astArray(astRecord(failures?.variable.init)?.elements) ?? [];

  return Boolean(
    fn &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    body?.length === 6 &&
    callExpressionHasArguments(header, "wireVariantHeader", [
      "value",
      '"kind"',
      ["kind", "schema", "algorithm", "digest", "queryDigest", "inputsDigest", "reason"],
    ]) &&
    guardedReturnUndefined(body[1]!, "!header") &&
    structuralBranch?.type === "IfStatement" &&
    expressionShape(structuralBranch.test) === '(header.kind==="structural")' &&
    structuralBranch.alternate == null &&
    structuralBody?.length === 3 &&
    exactManagedWireRecordCall(structuralRecord, "value", [
      "kind",
      "schema",
      "algorithm",
      "digest",
    ]) &&
    managedGuardedReturnUndefinedTerms(structuralBody[1]!, "||", [
      "!record",
      "(record.schema!==1)",
      '((record.algorithm!=="ts-shape-v1")&&(record.algorithm!=="hir-state-primitive-v1"))',
      "!validDigest(record.digest)",
    ]) &&
    exactManagedFrozenObjectReturn(structuralBody[2]!, {
      kind: '"structural"',
      schema: "1",
      algorithm: "record.algorithm",
      digest: "record.digest",
    }) &&
    unchangedBranch?.type === "IfStatement" &&
    expressionShape(unchangedBranch.test) === '(header.kind==="unchanged-inputs")' &&
    unchangedBranch.alternate == null &&
    unchangedBody?.length === 3 &&
    exactManagedWireRecordCall(unchangedRecord, "value", [
      "kind",
      "schema",
      "algorithm",
      "queryDigest",
      "inputsDigest",
    ]) &&
    managedGuardedReturnUndefinedTerms(unchangedBody[1]!, "||", [
      "!record",
      "(record.schema!==1)",
      '(record.algorithm!=="closed-type-inputs-v1")',
      "!validDigest(record.queryDigest)",
      "!validDigest(record.inputsDigest)",
    ]) &&
    exactManagedFrozenObjectReturn(unchangedBody[2]!, {
      kind: '"unchanged-inputs"',
      schema: "1",
      algorithm: '"closed-type-inputs-v1"',
      queryDigest: "record.queryDigest",
      inputsDigest: "record.inputsDigest",
    }) &&
    unprovedBranch?.type === "IfStatement" &&
    expressionShape(unprovedBranch.test) === '(header.kind==="unproved")' &&
    unprovedBranch.alternate == null &&
    unprovedBody?.length === 3 &&
    exactManagedWireRecordCall(unprovedRecord, "value", ["kind", "reason"]) &&
    managedInitializationExpressionShape(astRecord(unprovedBody[1]?.test)) ===
      "(!record||!typeEvidenceFailures.includes(record.reason))" &&
    ifConsequentNodes(unprovedBody[1]!)?.length === 1 &&
    astRecord(ifConsequentNodes(unprovedBody[1]!)?.[0])?.type === "ReturnStatement" &&
    astIdentifierName(astRecord(ifConsequentNodes(unprovedBody[1]!)?.[0])?.argument) ===
      "undefined" &&
    frozenObjectReturn(unprovedBody[2]!, { kind: '"unproved"', reason: "record.reason" }) &&
    astRecord(body[5])?.type === "ReturnStatement" &&
    astIdentifierName(astRecord(body[5]!)?.argument) === "undefined" &&
    failures?.declaration.kind === "const" &&
    exactStringArray(failures.variable.init, [
      "checker-error",
      "unsupported-anchor",
      "free-instantiation",
      "inferred-dependency",
      "incomplete-capture",
      "capture-changed",
      "ambiguous-join",
      "nominal-origin",
      "symbol-origin",
      "unsupported-type",
      "limit",
    ]) &&
    failureValues.length === 11,
  );
}

function exactManagedPropsEvidenceDecoder(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "decodePropsEvidence");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const header = declarationInitializer(body?.[0] ?? (Object.create(null) as AstRecord), "header");
  const noneBranch = astRecord(body?.[2]);
  const noneReturn = astRecord(ifConsequentNodes(noneBranch!)?.[0]);
  const noneConditional = astRecord(noneReturn?.argument);
  const unprovedBranch = astRecord(body?.[3]);
  const unprovedBody = directStatements(unprovedBranch?.consequent);
  const unprovedRecord = declarationInitializer(
    unprovedBody?.[0] ?? (Object.create(null) as AstRecord),
    "record",
  );
  const record = declarationInitializer(body?.[5] ?? (Object.create(null) as AstRecord), "record");
  const rawEntries = declarationInitializer(
    body?.[6] ?? (Object.create(null) as AstRecord),
    "rawEntries",
  );
  const loop = astRecord(body?.[10]);
  const loopBody = directStatements(loop?.body);
  const entry = declarationInitializer(
    loopBody?.[0] ?? (Object.create(null) as AstRecord),
    "entry",
  );
  const mappedType = declarationInitializer(
    loopBody?.[2] ?? (Object.create(null) as AstRecord),
    "mappedType",
  );
  const authoredType = declarationInitializer(
    loopBody?.[3] ?? (Object.create(null) as AstRecord),
    "authoredType",
  );
  const valuesGuard = astRecord(loopBody?.[4]);
  const push = astRecord(loopBody?.[5]?.expression);
  const pushArgs = astArray(push?.arguments) ?? [];
  const pushedFreeze = astRecord(pushArgs[0]);
  const pushedFreezeArgs = astArray(pushedFreeze?.arguments) ?? [];
  const pushedObject = astRecord(pushedFreezeArgs[0]);
  const pushedProperties = astArray(pushedObject?.properties) ?? [];
  const pushedFields = { type: "ObjectExpression", properties: pushedProperties.slice(0, 4) };
  const returned = astRecord(body?.[11]);
  const frozen = astRecord(unwrapManagedInitializationExpression(returned?.argument));
  const frozenArgs = astArray(frozen?.arguments) ?? [];

  return Boolean(
    fn &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    body?.length === 12 &&
    callExpressionHasArguments(header, "wireVariantHeader", [
      "value",
      '"kind"',
      ["kind", "entries", "reason"],
    ]) &&
    guardedReturnUndefined(body[1]!, "!header") &&
    noneBranch?.type === "IfStatement" &&
    expressionShape(noneBranch.test) === '(header.kind==="none")' &&
    noneReturn?.type === "ReturnStatement" &&
    noneConditional?.type === "ConditionalExpression" &&
    exactManagedWireRecordCall(noneConditional.test, "value", ["kind"]) &&
    expressionShape(noneConditional.alternate) === "undefined" &&
    exactManagedFrozenObject(noneConditional.consequent, { kind: '"none"' }) &&
    unprovedBranch?.type === "IfStatement" &&
    expressionShape(unprovedBranch.test) === '(header.kind==="unproved")' &&
    unprovedBranch.alternate == null &&
    unprovedBody?.length === 3 &&
    exactManagedWireRecordCall(unprovedRecord, "value", ["kind", "reason"]) &&
    managedInitializationExpressionShape(astRecord(unprovedBody[1]?.test)) ===
      "(!record||!typeEvidenceFailures.includes(record.reason))" &&
    ifConsequentNodes(unprovedBody[1]!)?.length === 1 &&
    astRecord(ifConsequentNodes(unprovedBody[1]!)?.[0])?.type === "ReturnStatement" &&
    astIdentifierName(astRecord(ifConsequentNodes(unprovedBody[1]!)?.[0])?.argument) ===
      "undefined" &&
    frozenObjectReturn(unprovedBody[2]!, { kind: '"unproved"', reason: "record.reason" }) &&
    guardedReturnUndefined(body[4]!, '(header.kind!=="props")') &&
    exactManagedWireRecordCall(record, "value", ["kind", "entries"]) &&
    exactManagedConditionalCall(rawEntries, "record", "wireArray", ["record.entries"]) &&
    managedGuardedReturnUndefinedTerms(body[7]!, "||", ["!record", "!rawEntries"]) &&
    astRecord(declarationInitializer(body[8]!, "entries"))?.type === "ArrayExpression" &&
    astRecord(body[9])?.type === "VariableDeclaration" &&
    astRecord(body[9])?.kind === "let" &&
    astArray(astRecord(body[9])?.declarations)?.length === 1 &&
    astIdentifierName(astRecord(astArray(astRecord(body[9])?.declarations)?.[0])?.id) ===
      "previousName" &&
    astRecord(astArray(astRecord(body[9])?.declarations)?.[0])?.init == null &&
    loop?.type === "ForOfStatement" &&
    astIdentifierName(astRecord(astArray(astRecord(loop.left)?.declarations)?.[0])?.id) ===
      "rawEntry" &&
    expressionShape(loop.right) === "rawEntries" &&
    loopBody?.length === 7 &&
    exactManagedWireRecordCall(
      entry,
      "rawEntry",
      ["name", "category", "optional", "mappedType"],
      ["authoredType"],
    ) &&
    managedGuardedReturnUndefinedTerms(loopBody[1]!, "||", [
      "!entry",
      "!wireNonemptyString(entry.name)",
      "!propCategories.includes(entry.category)",
      '(typeof entry.optional!=="boolean")',
      "((previousName!==undefined)&&(previousName>=entry.name))",
    ]) &&
    callExpressionHasArguments(mappedType, "decodeTypeEvidence", ["entry.mappedType"]) &&
    exactManagedConditionalCall(
      authoredType,
      'Object.prototype.hasOwnProperty.call(entry,"authoredType")',
      "decodeTypeEvidence",
      ["entry.authoredType"],
    ) &&
    managedGuardedReturnUndefinedTerms(valuesGuard!, "||", [
      "!mappedType",
      '(Object.prototype.hasOwnProperty.call(entry,"authoredType")&&!authoredType)',
    ]) &&
    push?.type === "CallExpression" &&
    expressionShape(push.callee) === "entries.push" &&
    pushArgs.length === 1 &&
    pushedFreeze?.type === "CallExpression" &&
    expressionShape(pushedFreeze.callee) === "Object.freeze" &&
    pushedFreezeArgs.length === 1 &&
    pushedObject?.type === "ObjectExpression" &&
    pushedProperties.length === 5 &&
    pushedProperties.filter((item) => astRecord(item)?.type === "SpreadElement").length === 1 &&
    expressionShape(uniqueObjectProperty(pushedFields, "name")) === "entry.name" &&
    expressionShape(
      unwrapManagedInitializationExpression(uniqueObjectProperty(pushedFields, "category")),
    ) === "entry.category" &&
    expressionShape(uniqueObjectProperty(pushedFields, "optional")) === "entry.optional" &&
    expressionShape(uniqueObjectProperty(pushedFields, "mappedType")) === "mappedType" &&
    exactManagedAuthoredTypeSpread(pushedProperties[4]) &&
    exactManagedAssignment(loopBody[6], "previousName", "=", "entry.name") &&
    returned?.type === "ReturnStatement" &&
    frozen?.type === "CallExpression" &&
    expressionShape(frozen.callee) === "Object.freeze" &&
    frozenArgs.length === 1 &&
    exactManagedFrozenObject(frozen, { kind: '"props"', entries: "Object.freeze(entries)" }) &&
    exactManagedPropsCategories(program),
  );
}

function exactManagedPropsCategories(program: AstRecord): boolean {
  const found = namedVariableDeclarator(program, "propCategories");
  const initializer = astRecord(unwrapManagedInitializationExpression(found?.variable.init));
  const values = astArray(initializer?.elements) ?? [];

  return (
    found?.declaration.kind === "const" &&
    initializer?.type === "ArrayExpression" &&
    exactStringArray(initializer, ["value", "callback", "binding", "plain"]) &&
    values.length === 4
  );
}

function exactManagedNativeMarkupEvidenceDecoder(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "decodeNativeMarkupEvidence");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const header = declarationInitializer(body?.[0] ?? (Object.create(null) as AstRecord), "header");
  const noneBranch = astRecord(body?.[2]);
  const noneReturn = astRecord(ifConsequentNodes(noneBranch!)?.[0]);
  const noneConditional = astRecord(noneReturn?.argument);
  const unprovedBranch = astRecord(body?.[3]);
  const unprovedBody = directStatements(unprovedBranch?.consequent);
  const unprovedRecord = declarationInitializer(
    unprovedBody?.[0] ?? (Object.create(null) as AstRecord),
    "record",
  );
  const record = declarationInitializer(body?.[5] ?? (Object.create(null) as AstRecord), "record");
  const rawEntries = declarationInitializer(
    body?.[6] ?? (Object.create(null) as AstRecord),
    "rawEntries",
  );
  const rawEntriesConditional = astRecord(rawEntries);
  const wireArrayCall = astRecord(rawEntriesConditional?.consequent);
  const wireArrayArgs = astArray(wireArrayCall?.arguments) ?? [];
  const loop = astRecord(body?.[10]);
  const loopBody = directStatements(loop?.body);
  const entry = declarationInitializer(
    loopBody?.[0] ?? (Object.create(null) as AstRecord),
    "entry",
  );
  const valueType = declarationInitializer(
    loopBody?.[1] ?? (Object.create(null) as AstRecord),
    "valueType",
  );
  const valueTypeConditional = astRecord(valueType);
  const valueTypeCall = astRecord(valueTypeConditional?.consequent);
  const valueTypeArgs = astArray(valueTypeCall?.arguments) ?? [];
  const entryGuard = astRecord(loopBody?.[2]);
  const push = astRecord(loopBody?.[3]?.expression);
  const pushArgs = astArray(push?.arguments) ?? [];
  const returned = astRecord(body?.[11]);
  const frozen = astRecord(unwrapManagedInitializationExpression(returned?.argument));
  const frozenArgs = astArray(frozen?.arguments) ?? [];

  return Boolean(
    fn &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    functionParameterName(fn, 1) === "remainingSiteBudget" &&
    body?.length === 12 &&
    callExpressionHasArguments(header, "wireVariantHeader", [
      "value",
      '"kind"',
      ["kind", "reason", "entries"],
    ]) &&
    guardedReturnUndefined(body[1]!, "!header") &&
    noneBranch?.type === "IfStatement" &&
    expressionShape(noneBranch.test) === '(header.kind==="none")' &&
    noneReturn?.type === "ReturnStatement" &&
    noneConditional?.type === "ConditionalExpression" &&
    exactManagedWireRecordCall(noneConditional.test, "value", ["kind"]) &&
    expressionShape(noneConditional.alternate) === "undefined" &&
    exactManagedFrozenObject(noneConditional.consequent, { kind: '"none"' }) &&
    unprovedBranch?.type === "IfStatement" &&
    expressionShape(unprovedBranch.test) === '(header.kind==="unproved")' &&
    unprovedBranch.alternate == null &&
    unprovedBody?.length === 3 &&
    exactManagedWireRecordCall(unprovedRecord, "value", ["kind", "reason"]) &&
    managedInitializationExpressionShape(astRecord(unprovedBody[1]?.test)) ===
      "(!record||!typeEvidenceFailures.includes(record.reason))" &&
    ifConsequentNodes(unprovedBody[1]!)?.length === 1 &&
    astRecord(ifConsequentNodes(unprovedBody[1]!)?.[0])?.type === "ReturnStatement" &&
    astIdentifierName(astRecord(ifConsequentNodes(unprovedBody[1]!)?.[0])?.argument) ===
      "undefined" &&
    frozenObjectReturn(unprovedBody[2]!, { kind: '"unproved"', reason: "record.reason" }) &&
    guardedReturnUndefined(body[4]!, '(header.kind!=="sites")') &&
    exactManagedWireRecordCall(record, "value", ["kind", "entries"]) &&
    rawEntriesConditional?.type === "ConditionalExpression" &&
    expressionShape(rawEntriesConditional.test) === "record" &&
    wireArrayCall?.type === "CallExpression" &&
    expressionShape(wireArrayCall.callee) === "wireArray" &&
    expressionShape(wireArrayArgs[0]) === "record.entries" &&
    expressionShape(wireArrayArgs[1]) ===
      "Math.min(MAX_COMPILED_NATIVE_MARKUP_SITES,remainingSiteBudget)" &&
    wireArrayArgs.length === 2 &&
    expressionShape(rawEntriesConditional.alternate) === "undefined" &&
    managedGuardedReturnUndefinedTerms(body[7]!, "||", [
      "!record",
      "!rawEntries",
      "(rawEntries.length===0)",
      "(rawEntries.length>MAX_COMPILED_NATIVE_MARKUP_SITES)",
    ]) &&
    astRecord(declarationInitializer(body[8]!, "entries"))?.type === "ArrayExpression" &&
    astRecord(body[9])?.type === "VariableDeclaration" &&
    astRecord(body[9])?.kind === "let" &&
    astArray(astRecord(body[9])?.declarations)?.length === 1 &&
    astIdentifierName(astRecord(astArray(astRecord(body[9])?.declarations)?.[0])?.id) ===
      "previousOperation" &&
    astRecord(astArray(astRecord(body[9])?.declarations)?.[0])?.init == null &&
    loop?.type === "ForOfStatement" &&
    astIdentifierName(astRecord(astArray(astRecord(loop.left)?.declarations)?.[0])?.id) ===
      "rawEntry" &&
    expressionShape(loop.right) === "rawEntries" &&
    loopBody?.length === 5 &&
    exactManagedWireRecordCall(entry, "rawEntry", ["operation", "valueType"]) &&
    valueTypeConditional?.type === "ConditionalExpression" &&
    expressionShape(valueTypeConditional.test) === "entry" &&
    expressionShape(valueTypeConditional.alternate) === "undefined" &&
    valueTypeCall?.type === "CallExpression" &&
    expressionShape(valueTypeCall.callee) === "decodeTypeEvidence" &&
    valueTypeArgs.length === 1 &&
    expressionShape(valueTypeArgs[0]) === "entry.valueType" &&
    managedGuardedReturnUndefinedTerms(entryGuard!, "||", [
      "!entry",
      "!wireNonemptyString(entry.operation)",
      "(entry.operation.length>MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH)",
      "((previousOperation!==undefined)&&(previousOperation>=entry.operation))",
      "!valueType",
    ]) &&
    push?.type === "CallExpression" &&
    expressionShape(push.callee) === "entries.push" &&
    pushArgs.length === 1 &&
    exactManagedFrozenObject(pushArgs[0], {
      operation: "entry.operation",
      valueType: "valueType",
    }) &&
    exactManagedAssignment(loopBody[4], "previousOperation", "=", "entry.operation") &&
    returned?.type === "ReturnStatement" &&
    frozen?.type === "CallExpression" &&
    expressionShape(frozen.callee) === "Object.freeze" &&
    frozenArgs.length === 1 &&
    exactManagedFrozenObject(frozen, { kind: '"sites"', entries: "Object.freeze(entries)" }),
  );
}

function exactManagedValidDigest(program: AstRecord, source: string): boolean {
  const found = namedVariableDeclarator(program, "validDigest");
  const predicate = functionLike(found?.variable.init);
  const returned = functionBodyExpression(predicate);
  const conjunction = astRecord(returned);
  const regexCall = astRecord(conjunction?.right);
  const regexCallee = astRecord(regexCall?.callee);
  const args = astArray(regexCall?.arguments) ?? [];

  return (
    found?.declaration.kind === "const" &&
    predicate !== undefined &&
    predicate.async !== true &&
    predicate.generator !== true &&
    functionParameterName(predicate, 0) === "value" &&
    conjunction?.type === "LogicalExpression" &&
    conjunction.operator === "&&" &&
    managedInitializationExpressionShape(conjunction.left) === '(typeof value==="string")' &&
    regexCall?.type === "CallExpression" &&
    staticMemberProperty(regexCallee) === "test" &&
    isRegExpLiteral(regexCallee?.object, source, "/^sha256-[0-9a-f]{64}$/") &&
    args.length === 1 &&
    managedInitializationExpressionShape(args[0]) === "value"
  );
}

function exactManagedCompositionDecoder(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "decodeComposition");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const record = declarationInitializer(body?.[0] ?? (Object.create(null) as AstRecord), "record");
  const rawRoles = declarationInitializer(
    body?.[1] ?? (Object.create(null) as AstRecord),
    "rawRoles",
  );
  const rolesLoop = astRecord(body?.[4]);
  const loopBody = directStatements(rolesLoop?.body);
  const roleRecord = declarationInitializer(
    loopBody?.[0] ?? (Object.create(null) as AstRecord),
    "role",
  );
  const roleGuard = astRecord(loopBody?.[1]);
  const rolePush = astRecord(loopBody?.[2]?.expression);
  const rolePushArgs = astArray(rolePush?.arguments) ?? [];
  const returned = astRecord(body?.[5]);
  const frozen = astRecord(unwrapManagedInitializationExpression(returned?.argument));
  const frozenArgs = astArray(frozen?.arguments) ?? [];

  return Boolean(
    fn &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    body?.length === 6 &&
    exactManagedWireRecordCall(record, "value", [
      "identity",
      "routeId",
      "contractHash",
      "admissionHash",
      "roles",
    ]) &&
    exactManagedConditionalCall(rawRoles, "record", "wireArray", ["record.roles"]) &&
    managedGuardedReturnUndefinedTerms(body[2]!, "||", [
      "!record",
      "!wireNonemptyString(record.identity)",
      "!wireNonemptyString(record.routeId)",
      "!wireNonemptyString(record.contractHash)",
      "!wireNullableString(record.admissionHash)",
      "!rawRoles",
    ]) &&
    astRecord(declarationInitializer(body[3]!, "roles"))?.type === "ArrayExpression" &&
    rolesLoop?.type === "ForOfStatement" &&
    astIdentifierName(astRecord(astArray(astRecord(rolesLoop.left)?.declarations)?.[0])?.id) ===
      "rawRole" &&
    expressionShape(rolesLoop.right) === "rawRoles" &&
    loopBody?.length === 3 &&
    exactManagedWireRecordCall(roleRecord, "rawRole", ["slot", "nodeId", "component"]) &&
    managedGuardedReturnUndefinedTerms(roleGuard!, "||", [
      "!role",
      "!wireNonemptyString(role.slot)",
      "!wireNonemptyString(role.nodeId)",
      "!wireNonemptyString(role.component)",
    ]) &&
    rolePush?.type === "CallExpression" &&
    expressionShape(rolePush.callee) === "roles.push" &&
    rolePushArgs.length === 1 &&
    exactManagedFrozenObject(rolePushArgs[0], {
      slot: "role.slot",
      nodeId: "role.nodeId",
      component: "role.component",
    }) &&
    returned?.type === "ReturnStatement" &&
    frozen?.type === "CallExpression" &&
    expressionShape(frozen.callee) === "Object.freeze" &&
    frozenArgs.length === 1 &&
    exactManagedFrozenObject(frozen, {
      identity: "record.identity",
      routeId: "record.routeId",
      contractHash: "record.contractHash",
      admissionHash: "record.admissionHash",
      roles: "Object.freeze(roles)",
    }),
  );
}

function exactManagedRootPolicyDecoder(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "decodeRootPolicyEvidence");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const body = directStatements(fn?.body);
  const header = declarationInitializer(body?.[0] ?? (Object.create(null) as AstRecord), "header");
  const unprovedBranch = astRecord(body?.[2]);
  const unprovedBody = directStatements(unprovedBranch?.consequent);
  const unprovedRecord = declarationInitializer(
    unprovedBody?.[0] ?? (Object.create(null) as AstRecord),
    "record",
  );
  const resolvedRecord = declarationInitializer(
    body?.[4] ?? (Object.create(null) as AstRecord),
    "record",
  );
  const policy = declarationInitializer(body?.[5] ?? (Object.create(null) as AstRecord), "policy");
  const defaults = declarationInitializer(
    body?.[6] ?? (Object.create(null) as AstRecord),
    "defaults",
  );
  const generatedAssets = declarationInitializer(
    body?.[7] ?? (Object.create(null) as AstRecord),
    "generatedAssets",
  );
  const validGuard = astRecord(body?.[8]);
  const returned = astRecord(body?.[9]);
  const frozen = astRecord(unwrapManagedInitializationExpression(returned?.argument));
  const frozenArgs = astArray(frozen?.arguments) ?? [];
  const output = astRecord(frozenArgs[0]);
  const outputProperties = astArray(output?.properties) ?? [];
  const outputValues = new Map<string, unknown>();

  for (const item of outputProperties) {
    const property = astRecord(item);
    const name = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

    if (!property || !name || outputValues.has(name)) return false;
    outputValues.set(name, property.value);
  }

  const policyFreeze = astRecord(outputValues.get("policy"));
  const policyArgs = astArray(policyFreeze?.arguments) ?? [];
  const policyObject = astRecord(policyArgs[0]);
  const policyValues = new Map<string, unknown>();

  for (const item of astArray(policyObject?.properties) ?? []) {
    const property = astRecord(item);
    const name = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

    if (!property || !name || policyValues.has(name)) return false;
    policyValues.set(name, property.value);
  }

  const defaultsFreeze = astRecord(policyValues.get("channelDefaults"));
  const defaultsArgs = astArray(defaultsFreeze?.arguments) ?? [];

  return Boolean(
    fn &&
    isSynchronousFunction(fn) &&
    functionParameterName(fn, 0) === "value" &&
    body?.length === 10 &&
    callExpressionHasArguments(header, "wireVariantHeader", [
      "value",
      '"kind"',
      ["kind", "reason", "policy", "generatedAssets"],
    ]) &&
    guardedReturnUndefined(body[1]!, "!header") &&
    unprovedBranch?.type === "IfStatement" &&
    expressionShape(unprovedBranch.test) === '(header.kind==="unproved")' &&
    unprovedBranch.alternate == null &&
    unprovedBody?.length === 3 &&
    exactManagedWireRecordCall(unprovedRecord, "value", ["kind", "reason"]) &&
    managedInitializationExpressionShape(astRecord(unprovedBody[1]?.test)) ===
      '(!record||((record.reason!=="missing-policy")&&(record.reason!=="policy-join")))' &&
    ifConsequentNodes(unprovedBody[1]!)?.length === 1 &&
    astRecord(ifConsequentNodes(unprovedBody[1]!)?.[0])?.type === "ReturnStatement" &&
    astIdentifierName(astRecord(ifConsequentNodes(unprovedBody[1]!)?.[0])?.argument) ===
      "undefined" &&
    frozenObjectReturn(unprovedBody[2]!, { kind: '"unproved"', reason: "record.reason" }) &&
    guardedReturnUndefined(body[3]!, '(header.kind!=="resolved")') &&
    exactManagedWireRecordCall(resolvedRecord, "value", ["kind", "policy", "generatedAssets"]) &&
    exactManagedConditionalCall(policy, "record", "exactWireRecord", [
      "record.policy",
      ["allowUnsafeEmbed", "channelDefaults"],
    ]) &&
    exactManagedConditionalCall(defaults, "policy", "exactWireRecord", [
      "policy.channelDefaults",
      ["sendTimeoutMs", "maxPendingSends"],
    ]) &&
    exactManagedConditionalCall(generatedAssets, "record", "readResolvedGeneratedAssets", [
      "record.generatedAssets",
    ]) &&
    managedGuardedReturnUndefinedTerms(validGuard!, "||", [
      "!policy",
      '(typeof policy.allowUnsafeEmbed!=="boolean")',
      "!defaults",
      '(typeof defaults.sendTimeoutMs!=="number")',
      "!Number.isFinite(defaults.sendTimeoutMs)",
      "(defaults.sendTimeoutMs<=0)",
      "!Number.isSafeInteger(defaults.maxPendingSends)",
      "(defaults.maxPendingSends<=0)",
      "!generatedAssets",
    ]) &&
    returned?.type === "ReturnStatement" &&
    frozen?.type === "CallExpression" &&
    expressionShape(frozen.callee) === "Object.freeze" &&
    frozenArgs.length === 1 &&
    output?.type === "ObjectExpression" &&
    outputValues.size === 3 &&
    astStringLiteral(
      outputProperties.find((item) => astIdentifierName(astRecord(item)?.key) === "kind") &&
        astRecord(
          outputProperties.find((item) => astIdentifierName(astRecord(item)?.key) === "kind")!,
        )?.value,
    ) === "resolved" &&
    expressionShape(outputValues.get("generatedAssets")) === "generatedAssets" &&
    policyFreeze?.type === "CallExpression" &&
    expressionShape(policyFreeze.callee) === "Object.freeze" &&
    policyArgs.length === 1 &&
    policyObject?.type === "ObjectExpression" &&
    policyValues.size === 2 &&
    expressionShape(policyValues.get("allowUnsafeEmbed")) === "policy.allowUnsafeEmbed" &&
    defaultsFreeze?.type === "CallExpression" &&
    expressionShape(defaultsFreeze.callee) === "Object.freeze" &&
    defaultsArgs.length === 1 &&
    exactManagedFrozenObject(defaultsFreeze, {
      sendTimeoutMs: "defaults.sendTimeoutMs",
      maxPendingSends: "defaults.maxPendingSends",
    }),
  );
}

function isManagedOptionalMember(
  value: unknown,
  objectName: string,
  propertyName: string,
): boolean {
  let member = astRecord(value);

  if (member?.type === "ChainExpression") member = astRecord(member.expression);
  return (
    member?.type === "MemberExpression" &&
    member.optional === true &&
    expressionShape(member.object) === objectName &&
    astIdentifierName(member.property) === propertyName
  );
}

function isExactObserveTry(
  value: AstRecord,
  port: string,
  ticket: string,
  promise: string,
): boolean {
  const block = directStatements(value.block);
  const statement = block?.length === 1 ? block[0] : undefined;
  const call = astRecord(statement?.expression);
  const callee = astRecord(call?.callee);
  const args = astArray(call?.arguments) ?? [];
  const handler = astRecord(value.handler);

  return (
    value.type === "TryStatement" &&
    (value.finalizer === undefined || value.finalizer === null) &&
    statement?.type === "ExpressionStatement" &&
    call?.type === "CallExpression" &&
    callee?.type === "MemberExpression" &&
    callee.computed !== true &&
    astIdentifierName(callee.object) === port &&
    astIdentifierName(callee.property) === "observe" &&
    checkedExpressionShapes(args, [ticket, promise]) &&
    handler?.type === "CatchClause" &&
    (handler.param === undefined || handler.param === null) &&
    directStatements(handler.body)?.length === 0
  );
}

function isExpectedRouteReturn(value: AstRecord, declarationKey: string, promise: string): boolean {
  if (declarationKey.endsWith(":guard-import"))
    return value.type === "ReturnStatement" && astIdentifierName(value.argument) === promise;

  if (!declarationKey.endsWith(":route-import") || value.type !== "ReturnStatement") return false;
  return isModuleDefaultThen(value.argument, promise);
}

function isExpectedStartupReturn(
  value: AstRecord,
  declarationKey: string,
  promise: string,
  port: string,
): boolean {
  if (value.type !== "ReturnStatement") return false;
  const role =
    declarationKey === "startup:configuration" ||
    declarationKey === "startup:shell" ||
    declarationKey === "startup:routes"
      ? declarationKey.slice("startup:".length)
      : undefined;
  const then = astRecord(value.argument);
  const callee = astRecord(then?.callee);
  const args = astArray(then?.arguments) ?? [];
  const callback = astRecord(args[0]);
  const parameter = astArray(callback?.params)?.[0];
  const moduleName = astIdentifierName(parameter);
  const body = astRecord(callback?.body);

  if (
    !role ||
    then?.type !== "CallExpression" ||
    callee?.type !== "MemberExpression" ||
    callee.computed === true ||
    astIdentifierName(callee.object) !== promise ||
    astIdentifierName(callee.property) !== "then" ||
    args.length !== 1 ||
    callback?.type !== "ArrowFunctionExpression" ||
    callback.async === true ||
    callback.generator === true ||
    !moduleName ||
    astArray(callback.params)?.length !== 1
  )
    return false;

  if (role !== "routes")
    return (
      astIdentifierName(astRecord(body)?.object) === moduleName &&
      astIdentifierName(astRecord(body)?.property) === "default"
    );

  return (
    astRecord(body)?.type === "CallExpression" &&
    expressionShape(astRecord(body)?.callee) === `${moduleName}.createRouteTable` &&
    checkedExpressionShapes(astRecord(body)?.arguments, [port])
  );
}

function isModuleDefaultThen(value: unknown, promise: string): boolean {
  const call = astRecord(value);
  const callee = astRecord(call?.callee);
  const args = astArray(call?.arguments) ?? [];
  const callback = astRecord(args[0]);
  const parameter = astArray(callback?.params)?.[0];
  const moduleName = astIdentifierName(parameter);
  const body = astRecord(callback?.body);

  return (
    call?.type === "CallExpression" &&
    callee?.type === "MemberExpression" &&
    callee.computed !== true &&
    astIdentifierName(callee.object) === promise &&
    astIdentifierName(callee.property) === "then" &&
    args.length === 1 &&
    callback?.type === "ArrowFunctionExpression" &&
    callback.async !== true &&
    callback.generator !== true &&
    Boolean(moduleName) &&
    astArray(callback.params)?.length === 1 &&
    astIdentifierName(body?.object) === moduleName &&
    astIdentifierName(body?.property) === "default"
  );
}

function variableName(statement: AstRecord, kind: "const" | "let"): string | undefined {
  if (statement.type !== "VariableDeclaration" || statement.kind !== kind) return undefined;
  const declarations = astArray(statement.declarations) ?? [];

  return declarations.length === 1 ? astIdentifierName(astRecord(declarations[0])?.id) : undefined;
}

function variableDeclarator(
  statement: AstRecord,
  kind: "const" | "let",
  name: string | undefined,
): AstRecord | undefined {
  if (!name || statement.type !== "VariableDeclaration" || statement.kind !== kind)
    return undefined;

  const declarations = astArray(statement.declarations) ?? [];
  const declarator = declarations.length === 1 ? astRecord(declarations[0]) : undefined;

  return declarator && astIdentifierName(declarator.id) === name ? declarator : undefined;
}

function exactKindObject(value: unknown, kind: string): boolean {
  const object = astRecord(value);
  const properties = astArray(object?.properties) ?? [];

  if (object?.type !== "ObjectExpression" || properties.length !== 1) return false;
  const property = astRecord(properties[0]);
  const name = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

  return property?.type === "Property" || property?.type === "ObjectProperty"
    ? name === "kind" && astStringLiteral(property.value) === kind
    : false;
}

function exactKindCauseObject(value: unknown, kind: string, cause: string): boolean {
  const object = astRecord(value);
  const properties = astArray(object?.properties) ?? [];

  if (object?.type !== "ObjectExpression" || properties.length !== 2) return false;
  const values = new Map<string, unknown>();

  for (const item of properties) {
    const property = astRecord(item);
    const name = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

    if (!name || values.has(name)) return false;
    values.set(name, property.value);
  }

  return (
    astStringLiteral(values.get("kind")) === kind &&
    astIdentifierName(values.get("cause")) === cause
  );
}

function checkedExpressionShapes(values: unknown, expected: readonly string[]): boolean {
  const rows = astArray(values) ?? [];

  return (
    rows.length === expected.length &&
    rows.every((value, index) => expressionShape(value) === expected[index])
  );
}

function validByteSpanInSource(bytes: Uint8Array, span: SourceSpan): boolean {
  if (
    !Number.isSafeInteger(span.start) ||
    !Number.isSafeInteger(span.end) ||
    span.start < 0 ||
    span.end < span.start ||
    span.end > bytes.length
  )
    return false;

  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });

    decoder.decode(bytes.subarray(0, span.start));
    decoder.decode(bytes.subarray(span.start, span.end));
    decoder.decode(bytes.subarray(span.end));
    return true;
  } catch {
    return false;
  }
}

export interface FinalManagedByteModule {
  readonly artifactPath: string;
  readonly moduleUrl: string;
  readonly byteDigest: string;
  /** Static module-evaluation classification; a descriptive result, not publication authority. */
  readonly evaluation: "inert" | "unproved";
}

declare const finalManagedBytesResultBrand: unique symbol;

/** Reachable byte graph and parsed edges; Tooling still joins these rows to its actual BuildResult. */
export type FinalManagedBytesResult =
  | {
      readonly [finalManagedBytesResultBrand]: never;
      readonly kind: "analyzed";
      readonly entryUrl: string;
      readonly modules: readonly FinalManagedByteModule[];
      readonly imports: readonly FinalManagedByteImport[];
      readonly preloadedRuntimeImports: readonly PreloadedRuntimeImport[];
      readonly diagnostics: readonly CapabilityDiagnostic[];
      readonly managedSourceSite: {
        readonly filename: string;
        readonly sourceDigest: string;
        readonly span: SourceSpan;
      };
    }
  | { readonly kind: "unproved"; readonly diagnostics: readonly CapabilityDiagnostic[] };

interface ModuleSnapshot {
  readonly filename: string;
  readonly source: string;
  readonly ir: CanonicalModule;
  readonly mapOffset?: (offset: number) => number;
}

interface BindingEntry {
  readonly module: ModuleInfo;
  readonly statement: CanonicalStatement;
  readonly specifier?: CanonicalImportSpecifier;
  readonly declarations?: readonly {
    readonly pattern: CanonicalPattern;
    readonly initializer: CanonicalExpression | CanonicalChild | null;
    readonly span: SourceSpan;
  }[];
}

interface ModuleInfo extends ModuleSnapshot {
  readonly absoluteKey: string | undefined;
  readonly sourceError: CompilerDiagnostic | undefined;
  readonly bindingKeys: readonly CapabilityBindingKey[];
  readonly constants: ReadonlyMap<string, CanonicalExpression>;
  readonly bindings: ReadonlyMap<string, BindingEntry>;
  readonly exports: ReadonlyMap<string, string>;
  readonly reexports: Map<string, ExportReference>;
  readonly starExports: ExportReference[];
}

function modulePathKey(module: ModuleInfo): string {
  return module.absoluteKey ?? key(module.filename);
}

interface ExportReference {
  readonly source: string;
  /** Null denotes the source module's namespace. */
  readonly imported: string | null;
  readonly span: SourceSpan;
}

interface ResolvedExport {
  readonly module: ModuleInfo;
  /** Absent for a namespace export. */
  readonly bindingId?: string;
  readonly path: readonly string[];
}

interface Reference {
  readonly namespaceMember?: string;
  readonly id?: string;
  readonly name: string;
  readonly span: SourceSpan;
  readonly refusal?: "reflected-global" | "unknown-constructor" | "unresolved-write";
  readonly lintOwnedNativeCall?: boolean;
  readonly callTarget?: boolean;
  /** A module assignment contributes a value when its destination binding is retained. */
  readonly assignedValue?: CanonicalExpression;
  /** Destructuring reads are checked eagerly, including getters and escaping callbacks. */
  readonly destructured?: { readonly source: CanonicalExpression; readonly key?: string };
  readonly importSource?: CanonicalExpression;
}

interface PendingBinding {
  readonly module: ModuleInfo;
  readonly bindingId: string;
  readonly path: readonly string[];
}

const authoredImportScanner = new Bun.Transpiler({ loader: "tsx" });

// These names are the ECMAScript built-in callable values and standard namespace methods
// declared by the installed TypeScript 7.0.2 lib.es2025.* definitions. The table is deliberately
// limited to language built-ins; host APIs and arbitrary reflection remain unresolved.
const INTRINSIC_CALLABLE_GLOBALS = new Set([
  "AggregateError",
  "Array",
  "ArrayBuffer",
  "BigInt",
  "BigInt64Array",
  "BigUint64Array",
  "Boolean",
  "DataView",
  "Date",
  "Error",
  "EvalError",
  "FinalizationRegistry",
  "Float32Array",
  "Float64Array",
  "Function",
  "Int8Array",
  "Int16Array",
  "Int32Array",
  "Map",
  "Number",
  "Object",
  "Promise",
  "Proxy",
  "RangeError",
  "ReferenceError",
  "RegExp",
  "Set",
  "SharedArrayBuffer",
  "String",
  "Symbol",
  "SyntaxError",
  "TypeError",
  "Uint8Array",
  "Uint8ClampedArray",
  "Uint16Array",
  "Uint32Array",
  "URIError",
  "WeakMap",
  "WeakRef",
  "WeakSet",
]);

const INTRINSIC_CALLABLE_MEMBERS = new Map<string, ReadonlySet<string>>([
  ["Array", new Set(["from", "isArray", "of"])],
  ["ArrayBuffer", new Set(["isView"])],
  [
    "Atomics",
    new Set([
      "add",
      "and",
      "compareExchange",
      "exchange",
      "isLockFree",
      "load",
      "notify",
      "or",
      "store",
      "sub",
      "wait",
      "waitAsync",
      "wake",
      "xor",
    ]),
  ],
  ["Date", new Set(["now", "parse", "UTC"])],
  ["Function", new Set(["apply", "bind", "call", "toString"])],
  ["JSON", new Set(["isRawJSON", "parse", "rawJSON", "stringify"])],
  [
    "Math",
    new Set([
      "abs",
      "acos",
      "acosh",
      "asin",
      "asinh",
      "atan",
      "atan2",
      "atanh",
      "cbrt",
      "ceil",
      "clz32",
      "cos",
      "cosh",
      "exp",
      "expm1",
      "floor",
      "fround",
      "hypot",
      "imul",
      "log",
      "log10",
      "log1p",
      "log2",
      "max",
      "min",
      "pow",
      "random",
      "round",
      "sign",
      "sin",
      "sinh",
      "sqrt",
      "tan",
      "tanh",
      "trunc",
    ]),
  ],
  [
    "Number",
    new Set(["isFinite", "isInteger", "isNaN", "isSafeInteger", "parseFloat", "parseInt"]),
  ],
  [
    "Object",
    new Set([
      "assign",
      "create",
      "defineProperties",
      "defineProperty",
      "entries",
      "freeze",
      "fromEntries",
      "getOwnPropertyDescriptor",
      "getOwnPropertyDescriptors",
      "getOwnPropertyNames",
      "getOwnPropertySymbols",
      "getPrototypeOf",
      "groupBy",
      "hasOwn",
      "is",
      "isExtensible",
      "isFrozen",
      "isSealed",
      "keys",
      "preventExtensions",
      "seal",
      "setPrototypeOf",
      "values",
    ]),
  ],
  [
    "Promise",
    new Set(["all", "allSettled", "any", "race", "reject", "resolve", "try", "withResolvers"]),
  ],
  [
    "Reflect",
    new Set([
      "apply",
      "construct",
      "defineProperty",
      "deleteProperty",
      "get",
      "getOwnPropertyDescriptor",
      "getPrototypeOf",
      "has",
      "isExtensible",
      "ownKeys",
      "preventExtensions",
      "set",
      "setPrototypeOf",
    ]),
  ],
  ["RegExp", new Set(["escape"])],
  ["String", new Set(["fromCodePoint", "raw"])],
]);

const INTRINSIC_GLOBALS = new Set([
  ...INTRINSIC_CALLABLE_GLOBALS,
  ...INTRINSIC_CALLABLE_MEMBERS.keys(),
]);

const INTRINSIC_FUNCTION_PROTOTYPE_MEMBERS = new Set(["apply", "bind", "call", "toString"]);

// Package exports are resolved against the conditions used by browser ESM bundles. A package is
// safe only after its selected source and all of that source's dependencies pass this analysis.

const BROWSER_ROUTE_FILES = new Set([
  "+page.tsx",
  "+layout.tsx",
  "+loading.tsx",
  "+error.tsx",
  "+not-found.tsx",
]);

/**
 * Prove the absence of host capabilities for bindings reachable from browser entries.
 *
 * This is deliberately binding-granular: unused server-only function bindings do not taint a
 * safe export, while a referenced host binding produces a provenance path to its import or global.
 * The resolver supplies the same source snapshot used by bundling. Explicit entry filenames
 * let generated startup and runtime modules undergo the same analysis as authored entries;
 * each must be present in `modules`. Omission selects the root shell, configuration, and pages.
 */
export function analyzeBrowserCapabilities(
  modules: readonly CapabilitySourceModule[],
  root = process.cwd(),
  resolution: Pick<ModuleResolver, "resolve"> = new ModuleResolver(
    root,
    new Map(modules.map((module) => [module.filename, module.source])),
    "production",
  ),
  entryFilenames?: readonly string[],
): readonly CapabilityDiagnostic[] {
  return analyzeBrowserCapabilitiesInternal(modules, root, resolution, entryFilenames);
}

function analyzeBrowserCapabilitiesInternal(
  modules: readonly CapabilitySourceModule[],
  root: string,
  resolution: Pick<ModuleResolver, "resolve">,
  entryFilenames?: readonly string[],
  managedSite?: ManagedImportSiteBinding,
  pending?: PendingManagedImport[],
): readonly CapabilityDiagnostic[] {
  const table = new SourceTable(modules, root, resolution);
  const selected =
    entryFilenames && new Set(entryFilenames.map((filename) => key(resolvePath(root, filename))));
  const candidates = selected
    ? modules.filter((module) => selected.has(key(resolvePath(root, module.filename))))
    : modules;
  const entries = candidates
    .map((module) => table.load(module.filename))
    .filter((module): module is ModuleInfo => module !== undefined)
    .filter((module) => selected !== undefined || isBrowserEntry(module.filename, root));
  const diagnostics: CapabilityDiagnostic[] = [];

  for (const filename of entryFilenames ?? []) {
    if (
      modules.some(
        (module) => key(resolvePath(root, module.filename)) === key(resolvePath(root, filename)),
      )
    )
      continue;

    diagnostics.push({
      code: "HES-CAPABILITY-RESOLVE",
      severity: "error",
      message: `Browser entry ${filename} is absent from the captured source snapshot.`,
      filename,
      span: { start: 0, end: 0 },
    });
  }

  const analysis = new ClosureAnalysis(table, diagnostics, managedSite, pending);

  for (const module of entries) analysis.addModule(module);

  return diagnostics;
}

interface PendingManagedImport {
  readonly filename: string;
  readonly digest: string;
  readonly span: SourceSpan;
  readonly refuse: () => void;
}

interface ManagedImportSiteBinding {
  readonly compilation: ProjectCompilation;
  readonly resolver: ModuleResolver;
  readonly generatedProgram: GeneratedManagedProgramSource;
  readonly generatedProgramDigest: string;
  readonly physicalRuntimeProgram: GeneratedManagedProgramSource;
  readonly physicalRuntimeProgramDigest: string;
  readonly resolverSnapshot: BrowserCompilationResolutionSnapshot;
  readonly runtimePackageSelection: RuntimePackageSelection;
  readonly bootstrapPackageSelection: RuntimeBootstrapPackageSelection;
  readonly bootstrapExportSpan: SourceSpan;
  readonly managedSourceFilename: string;
  readonly managedSourceDigest: string;
  readonly managedSourceSpan: SourceSpan;
  readonly managedSourceExpressionSpan: SourceSpan;
  readonly managedSourceText: string;
}

interface ManagedFinalBytesResultBinding {
  readonly compilation: ProjectCompilation;
  readonly resolver: ModuleResolver;
  readonly generatedProgram: GeneratedManagedProgramSource;
  readonly physicalRuntimeProgram: GeneratedManagedProgramSource;
  readonly site: ManagedImportSite;
  readonly siteBinding: ManagedImportSiteBinding;
  readonly resolverSnapshot: BrowserCompilationResolutionSnapshot;
  readonly entryUrl: string;
  readonly deploymentBase: string;
  readonly physicalOutputs: readonly FinalManagedByteRow[];
  readonly guardCohorts: readonly ManagedRouteGuardCohortInput[];
  readonly outputs: readonly FinalManagedByteRow[];
  readonly sourceMaps: readonly FinalManagedSourceMapRow[];
  readonly physicalRuntimeResult: PhysicalRuntimeClosureResult;
  readonly runtimeReference: RuntimeClosureReference;
  readonly runtimeReferenceFingerprint: string;
}

export interface PhysicalManagedRuntimeClosureInput {
  readonly compilation: ProjectCompilation;
  readonly browserResolver: ModuleResolver;
  readonly generatedProgram: GeneratedManagedProgramSource;
  readonly physicalRuntimeProgram: GeneratedManagedProgramSource;
  readonly site: ManagedImportSite;
  readonly entry: { readonly artifactPath: string; readonly moduleUrl: string };
  readonly deploymentBase: string;
  readonly outputs: readonly FinalManagedByteRow[];
  readonly sourceMaps: readonly FinalManagedSourceMapRow[];
}

interface PhysicalManagedRuntimeClosureBinding {
  readonly compilation: ProjectCompilation;
  readonly resolver: ModuleResolver;
  readonly generatedProgram: GeneratedManagedProgramSource;
  readonly physicalRuntimeProgram: GeneratedManagedProgramSource;
  readonly site: ManagedImportSite;
  readonly siteBinding: ManagedImportSiteBinding;
  readonly resolverSnapshot: BrowserCompilationResolutionSnapshot;
  readonly entry: Readonly<{ artifactPath: string; moduleUrl: string }>;
  readonly deploymentBase: string;
  readonly outputs: readonly FinalManagedByteRow[];
  readonly sourceMaps: readonly FinalManagedSourceMapRow[];
  readonly result: PhysicalRuntimeClosureResult;
}

interface DecodedPhysicalRuntimeMap {
  readonly map: TraceMap;
  readonly sources: readonly RuntimeSourceIdentity[];
}

interface DecodedPhysicalRuntimeModule {
  readonly row: FinalManagedByteRow;
  readonly moduleUrl: string;
  readonly byteDigest: string;
  readonly map: DecodedPhysicalRuntimeMap;
  readonly imports: readonly RuntimeEntryImport[];
  readonly managedLoaderCandidates: readonly {
    readonly importEdge: RuntimeEntryImport;
    readonly source: {
      readonly filename: string;
      readonly sourceDigest: string;
      readonly span: SourceSpan;
    };
  }[];
  readonly diagnostics: readonly CapabilityDiagnostic[];
}

const managedImportSiteBindings = new WeakMap<object, ManagedImportSiteBinding>();
const managedFinalBytesResultBindings = new WeakMap<object, ManagedFinalBytesResultBinding>();
const physicalManagedRuntimeClosureBindings = new WeakMap<
  object,
  PhysicalManagedRuntimeClosureBinding
>();
const managedRouteGuardCohortSnapshots = new WeakMap<
  object,
  readonly ManagedRouteGuardCohortInput[]
>();

/**
 * Revalidate route guard descriptions against the original sealed browser compilation and resolver.
 * This establishes source and selected-binding correspondence only; the Tooling route producer
 * remains responsible for authenticating each description to its actual Bun BuildResult.
 */
export function readCurrentManagedRouteGuardCohorts(
  compilation: ProjectCompilation,
  browserResolver: ModuleResolver,
  site: ManagedImportSite,
  cohorts: readonly ManagedRouteGuardCohortInput[],
): readonly ManagedRouteGuardCohortInput[] | undefined {
  try {
    const siteBinding = site && managedImportSiteBindings.get(site);
    const snapshot = readBrowserCompilationResolution(compilation, browserResolver);

    if (
      !siteBinding ||
      siteBinding.compilation !== compilation ||
      siteBinding.resolver !== browserResolver ||
      !snapshot ||
      !sameBrowserResolutionSnapshot(siteBinding.resolverSnapshot, snapshot) ||
      !Array.isArray(cohorts) ||
      !isImmutableData(cohorts)
    )
      return undefined;

    const copied = cloneImmutableData(cohorts) as readonly ManagedRouteGuardCohortInput[];
    const prior = managedRouteGuardCohortSnapshots.get(cohorts as object);

    if (prior && !sameImmutableData(prior, copied)) return undefined;

    for (const cohort of copied)
      if (!managedRouteGuardCohortCurrent(cohort, compilation, browserResolver, snapshot))
        return undefined;

    if (!sameBrowserResolutionSnapshot(snapshot, snapshotFromResolver(browserResolver)))
      return undefined;

    if (!prior) managedRouteGuardCohortSnapshots.set(cohorts as object, copied);

    return cohorts;
  } catch {
    return undefined;
  }
}

function managedRouteGuardCohortCurrent(
  cohort: ManagedRouteGuardCohortInput,
  compilation: ProjectCompilation,
  browserResolver: ModuleResolver,
  snapshot: BrowserCompilationResolutionSnapshot,
): boolean {
  if (
    !cohort ||
    typeof cohort.routeFilename !== "string" ||
    typeof cohort.outputUrl !== "string" ||
    typeof cohort.code !== "string" ||
    !cohort.artifact ||
    !cohort.emission ||
    !Array.isArray(cohort.sourceModules) ||
    !cohort.runtimeEntry ||
    !Array.isArray(cohort.resolverEdges) ||
    !cohort.entryAssociation ||
    !Array.isArray(cohort.outputs) ||
    !cohort.servedMap ||
    !(cohort.servedMap.bytes instanceof Uint8Array) ||
    !cohort.artifact.entry ||
    !Array.isArray(cohort.artifact.modules) ||
    !Array.isArray(cohort.emission.modules) ||
    cohort.artifact.entry.bindingId.length === 0 ||
    cohort.artifact.entry.name.length === 0 ||
    key(resolvePath(cohort.artifact.entry.filename)) !== key(resolvePath(cohort.routeFilename)) ||
    cohort.emission.entryFilename !== cohort.artifact.entry.filename ||
    cohort.emission.modules.length !== cohort.artifact.modules.length ||
    cohort.entryAssociation.namespace !== "hesperia-route" ||
    cohort.entryAssociation.requestedEntryPoint.length === 0 ||
    cohort.entryAssociation.resolvedModuleId.length === 0 ||
    cohort.runtimeEntry.filename.length === 0 ||
    cohort.runtimeEntry.source.length === 0 ||
    cohort.runtimeEntry.digest !== digestText(cohort.runtimeEntry.source) ||
    (cohort.rawSourceMaps !== undefined && !Array.isArray(cohort.rawSourceMaps))
  )
    return false;

  const sourceByPath = new Map<string, RouteSourceModule>();

  for (const source of cohort.sourceModules) {
    if (!source || typeof source.filename !== "string" || typeof source.source !== "string")
      return false;

    const identity = key(resolvePath(source.filename));

    if (sourceByPath.has(identity)) return false;
    sourceByPath.set(identity, source);

    const captured = snapshot.sources.filter(
      (item) => key(resolvePath(item.filename)) === identity,
    );

    if (
      captured.length !== 1 ||
      captured[0]!.source !== source.source ||
      captured[0]!.digest !== digestText(source.source)
    )
      return false;
  }

  const routeSource = sourceByPath.get(key(resolvePath(cohort.routeFilename)));

  if (!routeSource) return false;

  const capturedRuntime = snapshot.sources.filter(
    (item) => key(resolvePath(item.filename)) === key(resolvePath(cohort.runtimeEntry.filename)),
  );

  if (
    capturedRuntime.length !== 1 ||
    capturedRuntime[0]!.source !== cohort.runtimeEntry.source ||
    capturedRuntime[0]!.digest !== cohort.runtimeEntry.digest
  )
    return false;

  const edgeKeys = new Set<string>();

  for (const edge of cohort.resolverEdges) {
    const identity = `${key(resolvePath(edge.from))}\n${edge.specifier}`;

    if (edgeKeys.has(identity)) return false;
    edgeKeys.add(identity);
    const current = snapshot.edges.filter(
      (item) =>
        key(resolvePath(item.from)) === key(resolvePath(edge.from)) &&
        item.specifier === edge.specifier,
    );

    if (current.length !== 1 || !sameModuleResolutionEdgeV2Local(current[0]!, edge)) return false;
  }

  if (
    !cohort.resolverEdges.some(
      (edge) =>
        edge.outcome === "resolved" &&
        key(resolvePath(edge.resolvedFilename)) ===
          key(resolvePath(cohort.runtimeEntry.filename)) &&
        edge.resolvedDigest === cohort.runtimeEntry.digest,
    )
  )
    return false;

  const routeResolver = browserResolver.forkWithGeneratedSources(new Map(), new Map());
  const analysis = analyzeRouteModule(routeSource.source, {
    filename: routeSource.filename,
    modules: cohort.sourceModules,
    resolution: routeResolver,
  });
  const routeSnapshot = snapshotFromResolver(routeResolver);

  if (
    !sameBrowserResolutionSnapshot(snapshot, routeSnapshot) ||
    analysis.artifact === undefined ||
    analysis.diagnostics.some((item) => item.severity === "error") ||
    !sameImmutableData(analysis.artifact, cohort.artifact)
  )
    return false;

  if (
    !capturedRouteResolverEdge(
      snapshot,
      cohort.resolverEdges,
      analysis.ir.filename,
      "hesperia/routing",
    )
  )
    return false;

  const compilationRows = [...compilation.modules].filter(
    ([filename, result]) =>
      key(resolvePath(filename)) === key(resolvePath(routeSource.filename)) &&
      key(resolvePath(result.ir.filename)) === key(resolvePath(routeSource.filename)),
  );

  if (compilationRows.length !== 1) return false;

  const compiledRoute = compilationRows[0]![1];

  if (
    compiledRoute.diagnostics.some((item) => item.severity === "error") ||
    !canonicalBindingMatches(
      compiledRoute.ir,
      cohort.artifact.entry.bindingId,
      cohort.artifact.entry.name,
    )
  )
    return false;

  const moduleNames = new Set<string>();

  for (let index = 0; index < cohort.artifact.modules.length; index++) {
    const artifactModule = cohort.artifact.modules[index]!;
    const emittedModule: RouteEmissionResult["modules"][number] = cohort.emission.modules[index]!;
    const identity = key(resolvePath(artifactModule.filename));
    const artifactSources = snapshot.sources.filter(
      (source) => key(resolvePath(source.filename)) === identity,
    );

    if (
      moduleNames.has(identity) ||
      identity !== key(resolvePath(emittedModule.filename)) ||
      artifactSources.length !== 1 ||
      artifactSources[0]!.digest !== digestText(artifactSources[0]!.source)
    )
      return false;

    moduleNames.add(identity);

    const matchingCompilation = [...compilation.modules].filter(
      ([filename, result]) =>
        key(resolvePath(filename)) === identity &&
        key(resolvePath(result.ir.filename)) === identity,
    );

    if (
      matchingCompilation.length !== 1 ||
      matchingCompilation[0]![1].diagnostics.some((item) => item.severity === "error") ||
      !canonicalBindingSetIsSubset(artifactModule.module, matchingCompilation[0]![1].ir)
    )
      return false;

    if (!routeModuleResolverEdgesCurrent(artifactModule.module, cohort, snapshot)) return false;

    if (
      typeof emittedModule.code !== "string" ||
      !Array.isArray(emittedModule.imports) ||
      !emittedModuleResolverEdgesCurrent(
        emittedModule.filename,
        emittedModule.code,
        cohort,
        snapshot,
      ) ||
      emittedModule.imports.some((item: unknown) => {
        const importRecord = astRecord(item);
        const source = importRecord?.source;
        const resolvedFilename = importRecord?.resolvedFilename;

        return (
          !importRecord ||
          typeof source !== "string" ||
          (resolvedFilename !== undefined && typeof resolvedFilename !== "string") ||
          !capturedRouteResolverEdge(
            snapshot,
            cohort.resolverEdges,
            emittedModule.filename,
            source,
            typeof resolvedFilename === "string" ? resolvedFilename : undefined,
          )
        );
      })
    )
      return false;
  }

  return managedRouteGuardOutputRowsCurrent(cohort);
}

function managedRouteGuardOutputRowsCurrent(cohort: ManagedRouteGuardCohortInput): boolean {
  if (
    cohort.servedMap.url !== `${cohort.outputUrl}.map` ||
    !Array.isArray(cohort.outputs) ||
    cohort.outputs.length === 0
  )
    return false;

  const outputPaths = new Set<string>();
  const outputUrls = new Set<string>();
  const metadataPaths = new Set<string>();
  const jsRows: FinalManagedByteRow[] = [];
  const entryRows = cohort.outputs.filter((output) => output.kind === "entry-point");
  const expectedEntryPoint = `${cohort.entryAssociation.namespace}:${cohort.entryAssociation.resolvedModuleId}`;

  if (
    entryRows.length !== 1 ||
    entryRows[0]!.outputUrl !== cohort.outputUrl ||
    entryRows[0]!.entryPoint !== expectedEntryPoint
  )
    return false;

  for (const output of cohort.outputs) {
    if (
      !output ||
      typeof output.outputUrl !== "string" ||
      typeof output.artifactPath !== "string" ||
      output.artifactPath.length === 0 ||
      typeof output.metadataPath !== "string" ||
      output.metadataPath.length === 0 ||
      typeof output.kind !== "string" ||
      typeof output.mediaType !== "string" ||
      output.mediaType.length === 0 ||
      typeof output.sha256 !== "string" ||
      !(output.bytes instanceof Uint8Array) ||
      !(output.rawBytes instanceof Uint8Array) ||
      !Array.isArray(output.imports)
    )
      return false;

    const pathIdentity = key(resolvePath(output.artifactPath));
    const urlIdentity = canonicalDevelopmentManagedAssetPath(output.outputUrl)
      ? output.outputUrl
      : undefined;
    const metadataIdentity = key(resolvePath(output.metadataPath));

    if (
      !urlIdentity ||
      outputPaths.has(pathIdentity) ||
      outputUrls.has(urlIdentity) ||
      metadataPaths.has(metadataIdentity) ||
      digestBytes(output.bytes) !== `sha256-${output.sha256}`
    )
      return false;

    outputPaths.add(pathIdentity);
    outputUrls.add(urlIdentity);
    metadataPaths.add(metadataIdentity);

    const isModule = output.kind === "entry-point" || output.kind === "chunk";

    if (!isModule && output.kind !== "asset") return false;

    if (
      (output.kind === "entry-point" || output.kind === "chunk") &&
      !isJavaScriptMediaType(output.mediaType)
    )
      return false;

    if (output.kind === "asset" && isJavaScriptMediaType(output.mediaType)) return false;

    if (output.kind !== "entry-point" && output.entryPoint !== undefined) return false;

    if (output.kind === "entry-point") {
      let rawText: string;
      let servedText: string;

      try {
        rawText = new TextDecoder("utf-8", { fatal: true }).decode(output.rawBytes);
        servedText = new TextDecoder("utf-8", { fatal: true }).decode(output.bytes);
      } catch {
        return false;
      }

      const outputPathname = new URL(output.outputUrl, "https://route.invalid").pathname;
      const outputBasename = outputPathname.slice(outputPathname.lastIndexOf("/") + 1);
      const expected = `${rawText}\n//# sourceMappingURL=${outputBasename}.map\n`;

      if (servedText !== expected || cohort.code !== expected) return false;
    } else if (!sameBytes(output.bytes, output.rawBytes)) {
      return false;
    }

    for (const item of output.imports)
      if (
        !item ||
        typeof item.from !== "string" ||
        typeof item.path !== "string" ||
        typeof item.kind !== "string" ||
        (item.external !== undefined && typeof item.external !== "boolean")
      )
        return false;

    if (isModule)
      jsRows.push(
        Object.freeze({
          artifactPath: output.artifactPath,
          moduleUrl: output.outputUrl,
          bytes: new Uint8Array(output.bytes),
        }),
      );
  }

  const mapUrl = canonicalDevelopmentManagedAssetPath(cohort.servedMap.url)
    ? cohort.servedMap.url
    : undefined;

  if (!mapUrl || outputUrls.has(mapUrl)) return false;

  let servedMap: unknown;

  try {
    servedMap = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(cohort.servedMap.bytes),
    ) as unknown;
  } catch {
    return false;
  }

  const map = astRecord(servedMap);

  if (
    !map ||
    map.version !== 3 ||
    !Array.isArray(map.sources) ||
    !map.sources.every((source) => typeof source === "string") ||
    typeof map.mappings !== "string" ||
    !Array.isArray(map.names) ||
    !map.names.every((name) => typeof name === "string") ||
    Object.prototype.hasOwnProperty.call(map, "sourcesContent")
  )
    return false;

  if (!sameBytes(cohort.servedMap.bytes, new TextEncoder().encode(JSON.stringify(map))))
    return false;

  return jsRows.length > 0;
}

function routeModuleResolverEdgesCurrent(
  module: CanonicalModule,
  cohort: ManagedRouteGuardCohortInput,
  snapshot: BrowserCompilationResolutionSnapshot,
  includeDynamic = true,
): boolean {
  const filename = module.filename;
  const requested = new Set<string>();
  const include = (specifier: string): boolean => {
    if (requested.has(specifier)) return true;
    requested.add(specifier);
    return capturedRouteResolverEdge(snapshot, cohort.resolverEdges, filename, specifier);
  };

  for (const statement of module.body) {
    if (statement.kind === "import" || statement.kind === "export-all") {
      if (!include(statement.source)) return false;
    } else if (statement.kind === "export-list" && statement.source !== null) {
      if (!include(statement.source)) return false;
    }
  }

  if (includeDynamic) {
    const constants = collectFiniteImportConstants(module);

    for (const expression of collectCanonicalImportExpressions(module)) {
      const specifiers = enumerateFiniteImportSpecifiers(expression.source, constants);

      if (!specifiers || specifiers.length === 0 || !specifiers.every(include)) return false;
    }
  }

  return true;
}

function capturedRouteResolverEdge(
  snapshot: BrowserCompilationResolutionSnapshot,
  cohortEdges: readonly ModuleResolutionEdge[],
  from: string,
  specifier: string,
  expectedFilename?: string,
): boolean {
  const matches = snapshot.edges.filter(
    (edge) =>
      key(resolvePath(edge.from)) === key(resolvePath(from)) && edge.specifier === specifier,
  );
  const carried = cohortEdges.filter(
    (edge) =>
      key(resolvePath(edge.from)) === key(resolvePath(from)) && edge.specifier === specifier,
  );

  if (
    matches.length !== 1 ||
    carried.length !== 1 ||
    matches[0]!.outcome !== "resolved" ||
    !sameModuleResolutionEdgeV2Local(matches[0]!, carried[0]!)
  )
    return false;

  return (
    expectedFilename === undefined ||
    key(resolvePath(matches[0]!.resolvedFilename)) === key(resolvePath(expectedFilename))
  );
}

function emittedModuleResolverEdgesCurrent(
  filename: string,
  source: string,
  cohort: ManagedRouteGuardCohortInput,
  snapshot: BrowserCompilationResolutionSnapshot,
): boolean {
  const parsed = parseManagedProgram(filename, source);

  if (parsed.diagnostics.length > 0) return false;

  for (const statement of astArray(parsed.program.body) ?? []) {
    const node = astRecord(statement);

    if (!node) continue;
    const sourceBearing =
      node.type === "ImportDeclaration" ||
      ((node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
        node.source !== undefined &&
        node.source !== null);

    if (!sourceBearing) continue;

    const specifier = astString(astRecord(node.source)?.value);

    if (
      !specifier ||
      !capturedRouteResolverEdge(snapshot, cohort.resolverEdges, filename, specifier)
    )
      return false;
  }

  return true;
}

function canonicalDevelopmentManagedAssetPath(path: string): boolean {
  if (
    !path.startsWith("/assets/") ||
    path.includes("\\") ||
    path.includes("?") ||
    path.includes("#") ||
    // oxlint-disable-next-line no-control-regex -- Asset paths reject ASCII control characters.
    /[\u0000-\u001f\u007f]/u.test(path)
  )
    return false;

  const rawSegments = path.slice("/assets/".length).split("/");

  if (rawSegments.length === 0 || rawSegments.some((segment) => segment.length === 0)) return false;
  const canonicalSegments: string[] = [];

  for (const segment of rawSegments) {
    let decoded: string;

    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return false;
    }

    if (
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      // oxlint-disable-next-line no-control-regex -- Asset paths reject ASCII control characters.
      /[\u0000-\u001f\u007f]/u.test(decoded)
    )
      return false;

    canonicalSegments.push(encodeURIComponent(decoded));
  }

  return `/assets/${canonicalSegments.join("/")}` === path;
}

function developmentManagedAssetURL(path: string, deploymentBase: string): string | undefined {
  try {
    if (!canonicalDevelopmentManagedAssetPath(path)) return undefined;

    const base = new URL(deploymentBase);
    const url = new URL(path.slice("/assets/".length), base);

    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (base.protocol !== "http:" && base.protocol !== "https:") ||
      url.origin !== base.origin ||
      !url.pathname.startsWith(base.pathname)
    )
      return undefined;

    return url.href;
  } catch {
    return undefined;
  }
}

function isJavaScriptMediaType(value: string): boolean {
  const essence = value.split(";", 1)[0]!.trim().toLowerCase();

  return (
    essence === "text/javascript" ||
    essence === "application/javascript" ||
    essence === "text/ecmascript" ||
    essence === "application/ecmascript"
  );
}

function snapshotFromResolver(resolver: ModuleResolver): BrowserCompilationResolutionSnapshot {
  return {
    mode: resolver.mode,
    conditions: resolver.activeConditions,
    sources: resolver.capturedSources,
    manifests: resolver.capturedManifests,
    edges: resolver.capturedEdges,
    generatedAliasOrigins: resolver.capturedGeneratedAliasOrigins,
  };
}

function canonicalBindingMatches(root: unknown, bindingId: string, name: string): boolean {
  let matches = 0;
  const count = (candidateId: unknown, candidateName: unknown): void => {
    if (candidateId === bindingId && candidateName === name) matches++;
  };

  const visitPattern = (value: unknown): void => {
    const pattern = astRecord(value);

    if (!pattern) return;

    if (pattern.kind === "identifier") {
      count(pattern.bindingId, pattern.name);
    } else if (pattern.kind === "object") {
      for (const property of astArray(pattern.properties) ?? [])
        visitPattern(astRecord(property)?.value);

      visitPattern(pattern.rest);
    } else if (pattern.kind === "array") {
      for (const element of astArray(pattern.elements) ?? []) visitPattern(element);
    } else if (pattern.kind === "rest") {
      visitPattern(pattern.argument);
    } else if (pattern.kind === "default") {
      visitPattern(pattern.left);
    }
  };

  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }

    const record = value as Record<string, unknown>;

    if (record.kind === "function" || record.kind === "class") count(record.bindingId, record.name);

    if (record.kind === "variable") {
      for (const declaration of astArray(record.declarations) ?? [])
        visitPattern(astRecord(declaration)?.pattern);
    }

    if (record.kind === "import") {
      for (const specifier of astArray(record.specifiers) ?? []) {
        const imported = astRecord(specifier);

        if (imported) count(imported.bindingId, imported.local);
      }
    }

    if (
      record.kind === "function" ||
      record.kind === "arrow" ||
      record.kind === "function-expression" ||
      record.kind === "method"
    )
      for (const parameter of astArray(record.parameters) ?? []) visitPattern(parameter);

    if (record.kind === "for-of" || record.kind === "for-in") {
      const left = astRecord(record.left);

      if (left?.kind === "declaration") visitPattern(left.pattern);
    }

    if (record.kind === "try") {
      visitPattern(astRecord(record.handler)?.param);
    }

    for (const item of Object.values(record)) visit(item);
  };

  visit(root);
  return matches === 1;
}

function canonicalBindingSetIsSubset(selected: unknown, original: unknown): boolean {
  const selectedIds = collectCanonicalBindingIds(selected);
  const originalIds = collectCanonicalBindingIds(original);

  return selectedIds.size > 0 && [...selectedIds].every((bindingId) => originalIds.has(bindingId));
}

function collectCanonicalBindingIds(root: unknown): Set<string> {
  const result = new Set<string>();
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }

    const record = value as Record<string, unknown>;

    if (typeof record.bindingId === "string") result.add(record.bindingId);
    for (const item of Object.values(record)) visit(item);
  };

  visit(root);
  return result;
}

function isImmutableData(value: unknown, seen = new WeakSet<object>()): boolean {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return true;

  if (typeof value !== "object" || seen.has(value)) return false;
  if (value instanceof Uint8Array) return true;
  seen.add(value);

  const array = Array.isArray(value);

  if (
    Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype) &&
    Object.getPrototypeOf(value) !== null
  )
    return false;

  for (const property of Reflect.ownKeys(value)) {
    if (array && property === "length") continue;
    if (typeof property !== "string") return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, property);

    if (
      !descriptor ||
      !("value" in descriptor) ||
      !descriptor.enumerable ||
      !isImmutableData(descriptor.value, seen)
    )
      return false;
  }

  seen.delete(value);
  return true;
}

function sameImmutableData(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;

  if (left instanceof Uint8Array || right instanceof Uint8Array)
    return left instanceof Uint8Array && right instanceof Uint8Array && sameBytes(left, right);

  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameImmutableData(item, right[index]))
    );

  if (
    !left ||
    !right ||
    typeof left !== "object" ||
    typeof right !== "object" ||
    Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)
  )
    return false;

  const leftKeys = Reflect.ownKeys(left);
  const rightKeys = Reflect.ownKeys(right);

  if (leftKeys.length !== rightKeys.length || leftKeys.some((key) => !rightKeys.includes(key)))
    return false;

  return leftKeys.every((key) => {
    const leftDescriptor = Object.getOwnPropertyDescriptor(left, key);
    const rightDescriptor = Object.getOwnPropertyDescriptor(right, key);

    return Boolean(
      leftDescriptor &&
      rightDescriptor &&
      "value" in leftDescriptor &&
      "value" in rightDescriptor &&
      sameImmutableData(leftDescriptor.value, rightDescriptor.value),
    );
  });
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/**
 * Authenticate the generated physical Runtime entry, selected bootstrap, and startup pass-through
 * against the actual development browser compilation and its resolver-owned package selections.
 *
 * Both generated sources are explicit inputs because Tooling emits them separately from the
 * ProjectCompilation. They are accepted only when the exact bytes and filenames are also present
 * in the resolver snapshot retained by that same compilation.
 */
export function verifyGeneratedManagedImport(input: {
  readonly compilation: ProjectCompilation;
  readonly browserResolver: ModuleResolver;
  readonly generatedProgram: GeneratedManagedProgramSource;
  readonly physicalRuntimeProgram: GeneratedManagedProgramSource;
  readonly generatedGraph?: {
    readonly modules: readonly CapabilitySourceModule[];
    readonly root: string;
    readonly resolution: Pick<ModuleResolver, "resolve">;
  };
}): ManagedImportVerification {
  const graph = input?.generatedGraph;

  if (!graph) return verifyCapturedManagedImport(input);

  const { generatedProgram, physicalRuntimeProgram, compilation, browserResolver } = input;
  const startup = { filename: generatedProgram.filename, source: generatedProgram.source };
  const runtime = {
    filename: physicalRuntimeProgram.filename,
    source: physicalRuntimeProgram.source,
  };
  const pending: PendingManagedImport[] = [];
  const modules = graph.modules.map(({ filename, source }) => ({ filename, source }));
  const entries = modules.filter((row) => key(row.filename) === key(startup.filename));
  const before = inspectBrowserCompilationResolution(compilation, browserResolver);
  const captured = new Map(
    typeof before === "string"
      ? []
      : before.sources.map((row) => [key(row.filename), row.source] as const),
  );

  const ownerFailure = (): string | undefined => {
    if (entries.length !== 1) return "startup population";
    if (entries[0]?.source !== startup.source) return "startup source";

    if (
      new Set(modules.map((row) => key(resolvePath(graph.root, row.filename)))).size !==
      modules.length
    )
      return "duplicate generated path";

    if (modules.some((row) => key(resolvePath(graph.root, row.filename)) === key(runtime.filename)))
      return "runtime in generated graph";

    if (typeof before === "string") return before;

    if (
      modules.some((row) => captured.get(key(resolvePath(graph.root, row.filename))) !== row.source)
    )
      return "generated source mismatch";

    return undefined;
  };

  const failure = ownerFailure();

  if (failure) {
    const diagnostics = analyzeBrowserCapabilitiesInternal(modules, graph.root, graph.resolution, [
      startup.filename,
    ]);

    return {
      kind: "unproved",
      diagnostics: [
        ...diagnostics,
        managedDiagnostic(
          startup.filename,
          "HES-CAPABILITY-RESOLVE",
          "The managed startup lost its checked source owner. Failed check: " + failure + ".",
        ),
      ],
    };
  }

  // Resolution of the actual generated graph captures the relative bootstrap and decoder edges.
  const diagnostics = analyzeBrowserCapabilitiesInternal(
    modules,
    graph.root,
    graph.resolution,
    [startup.filename],
    undefined,
    pending,
  );
  const proof = verifyCapturedManagedImport(
    { compilation, browserResolver, generatedProgram: startup, physicalRuntimeProgram: runtime },
    pending,
  );
  const binding = proof.kind === "verified" && managedImportSiteBindings.get(proof.site);

  for (const site of pending)
    if (
      !binding ||
      key(site.filename) !== key(binding.managedSourceFilename) ||
      site.digest !== binding.managedSourceDigest ||
      site.span.start !== binding.managedSourceSpan.start ||
      site.span.end !== binding.managedSourceSpan.end
    )
      site.refuse();

  if (diagnostics.length)
    return {
      kind: "unproved",
      diagnostics: [...diagnostics, ...(proof.kind === "unproved" ? proof.diagnostics : [])],
    };

  return proof;
}

function verifyCapturedManagedImport(
  input: Parameters<typeof verifyGeneratedManagedImport>[0],
  generatedWalk?: readonly PendingManagedImport[],
): ManagedImportVerification {
  const filename = input?.generatedProgram?.filename ?? "<generated-startup>";

  try {
    const snapshot = readBrowserCompilationResolution(input.compilation, input.browserResolver);

    if (!snapshot)
      return managedImportUnproved(
        filename,
        "The exact browser compilation no longer owns this resolver.",
      );

    if (
      snapshot.mode !== "development" ||
      !snapshot.conditions.includes("browser") ||
      !snapshot.conditions.includes("development")
    )
      return managedImportUnproved(
        filename,
        "Managed definitions require the captured development browser conditions.",
      );

    const generatedDigest = digestText(input.generatedProgram.source);
    const generatedRows = snapshot.sources.filter(
      (source) =>
        key(source.filename) === key(input.generatedProgram.filename) &&
        source.source === input.generatedProgram.source &&
        source.digest === generatedDigest,
    );

    if (generatedRows.length !== 1)
      return managedImportUnproved(
        filename,
        "The supplied generated startup is not one unique byte-for-byte source in the actual browser resolver.",
      );

    const startup = generatedRows[0]!;
    const parsedStartup = parseManagedProgram(startup.filename, startup.source);

    if (parsedStartup.diagnostics.length > 0)
      return { kind: "unproved", diagnostics: parsedStartup.diagnostics };

    const physicalRows = snapshot.sources.filter(
      (source) =>
        key(source.filename) === key(input.physicalRuntimeProgram.filename) &&
        source.source === input.physicalRuntimeProgram.source &&
        source.digest === digestText(input.physicalRuntimeProgram.source),
    );

    if (physicalRows.length !== 1)
      return managedImportUnproved(
        input.physicalRuntimeProgram.filename,
        "The supplied physical Runtime entry is not one unique byte-for-byte source in the actual browser resolver.",
      );

    const physicalEntry = physicalRows[0]!;
    const parsedPhysicalEntry = parseManagedProgram(physicalEntry.filename, physicalEntry.source);

    if (parsedPhysicalEntry.diagnostics.length > 0)
      return { kind: "unproved", diagnostics: parsedPhysicalEntry.diagnostics };

    const physicalShape = findPhysicalRuntimeEntryShape(parsedPhysicalEntry.program);

    if (!physicalShape)
      return managedImportUnproved(
        physicalEntry.filename,
        "The generated physical Runtime entry does not have the exact namespace/export/bootstrap shape.",
      );

    const startupEntryImport = findGeneratedPhysicalRuntimeImport(
      parsedStartup.program,
      physicalEntry.filename,
      snapshot,
      startup.filename,
      physicalEntry.digest,
    );

    if (!startupEntryImport)
      return managedImportUnproved(
        startup.filename,
        "The generated startup does not import Runtime and bootstrapDevelopmentApplication from the same captured physical entry.",
      );

    const bootstrap = findGeneratedBootstrapCall(
      parsedStartup.program,
      startupEntryImport.request,
      startupEntryImport.runtimeLocal,
    );

    if (!bootstrap || bootstrap.localName !== startupEntryImport.runtimeLocal)
      return managedImportUnproved(
        startup.filename,
        "The generated startup does not call bootstrapDevelopmentApplication on its imported public Runtime namespace.",
      );

    const startupRuntimeBinding = findGeneratedRuntimeNamespaceBinding(
      parsedStartup.program,
      bootstrap,
      startupEntryImport.request,
      startupEntryImport.runtimeLocal,
    );

    if (!startupRuntimeBinding)
      return managedImportUnproved(
        startup.filename,
        "The generated bootstrap does not receive the exact public Runtime namespace in compatible capabilities.",
        bootstrap.span,
      );

    const attemptGuard = directStatements(bootstrap.body)?.find(
      (statement) =>
        statement.type === "IfStatement" &&
        expressionShape(astRecord(statement.test)?.left) === "initial.initialAssetAttemptId",
    );
    const attempt = astStringLiteral(astRecord(attemptGuard?.test)?.right);

    if (
      !attempt ||
      !readBrowserCompilationResolution(input.compilation, input.browserResolver, attempt)
    )
      return managedImportUnproved(
        startup.filename,
        "Startup and emitted modules belong to different attempts.",
      );

    const startupEntryEdges = snapshot.edges.filter(
      (edge) =>
        key(edge.from) === key(startup.filename) && edge.specifier === startupEntryImport.request,
    );

    if (
      startupEntryEdges.length !== 1 ||
      startupEntryEdges[0]?.outcome !== "resolved" ||
      key(startupEntryEdges[0].resolvedFilename) !== key(physicalEntry.filename) ||
      startupEntryEdges[0].resolvedDigest !== physicalEntry.digest
    )
      return managedImportUnproved(
        startup.filename,
        "The generated startup entry request does not resolve to the exact captured physical Runtime source.",
        startupEntryImport.span,
      );

    if (startupEntryImport.request !== "hesperia/runtime")
      return managedImportUnproved(startup.filename, "The public Runtime must be a direct import.");

    const runtimeEdge = uniqueResolvedPackageEdge(
      snapshot,
      startup.filename,
      startupEntryImport.request,
      "./runtime",
    );

    if (!runtimeEdge)
      return managedImportUnproved(
        startup.filename,
        "The generated public Runtime namespace has no unique captured package selection.",
        startupEntryImport.span,
      );

    const manifest = manifestForEdge(snapshot, runtimeEdge);

    if (
      !manifest ||
      runtimeEdge.conditionPath[0] === "override" ||
      runtimeEdge.resolvedDigest !== physicalEntry.digest ||
      key(runtimeEdge.resolvedFilename) !== key(physicalEntry.filename) ||
      snapshot.generatedAliasOrigins.some(
        (origin) => origin.aliasSpecifier === startupEntryImport.request,
      )
    )
      return managedImportUnproved(
        startup.filename,
        "The public Runtime import differs from the direct development package selection.",
        startupEntryImport.span,
      );

    const request = physicalShape.bootstrapRequest;

    if (
      !physicalEntry.filename.endsWith(
        request === "./application.js" ? "/index.js" : "/index.ts",
      ) &&
      !physicalEntry.filename.endsWith(request === "./application.js" ? "\\index.js" : "\\index.ts")
    )
      return managedImportUnproved(physicalEntry.filename, "Runtime re-export profile changed.");

    const bootstrapEdges = snapshot.edges.filter(
      (edge) => key(edge.from) === key(physicalEntry.filename) && edge.specifier === request,
    );
    const bootstrapEdge = bootstrapEdges.length === 1 ? bootstrapEdges[0] : undefined;

    if (
      !bootstrapEdge ||
      bootstrapEdge.outcome !== "resolved" ||
      bootstrapEdge.conditionPath.length !== 0 ||
      bootstrapEdge.provenance.conditionPath.length !== 0 ||
      bootstrapEdge.provenance.packageName !== undefined ||
      bootstrapEdge.provenance.packageManifest !== undefined ||
      bootstrapEdge.provenance.packageSubpath !== undefined ||
      !sameStrings(bootstrapEdge.provenance.conditions, snapshot.conditions) ||
      key(bootstrapEdge.resolvedFilename) !==
        key(resolvePath(dirname(physicalEntry.filename), request)) ||
      !sourceForEdge(snapshot, bootstrapEdge)
    )
      return managedImportUnproved(
        physicalEntry.filename,
        "The public Runtime bootstrap re-export has no unique captured application-module edge.",
        physicalShape.bootstrapSpan,
      );

    const managedSite = findManagedSourceSite(snapshot, bootstrapEdge, runtimeEdge, manifest);

    if (!managedSite)
      return managedImportUnproved(
        bootstrapEdge.resolvedFilename,
        "The selected development bootstrap and physical Runtime closures do not contain one unique nonliteral managed import site.",
      );

    const siteBinding: ManagedImportSiteBinding = {
      compilation: input.compilation,
      resolver: input.browserResolver,
      generatedProgram: Object.freeze({
        filename: input.generatedProgram.filename,
        source: input.generatedProgram.source,
      }),
      generatedProgramDigest: startup.digest,
      physicalRuntimeProgram: Object.freeze({
        filename: input.physicalRuntimeProgram.filename,
        source: input.physicalRuntimeProgram.source,
      }),
      physicalRuntimeProgramDigest: physicalEntry.digest,
      resolverSnapshot: snapshot,
      runtimePackageSelection: Object.freeze({
        issuerFilename: startup.filename,
        issuerDigest: startup.digest,
        requestSpecifier: startupEntryImport.request,
        resolvedFilename: runtimeEdge.resolvedFilename,
        resolvedDigest: runtimeEdge.resolvedDigest,
        packageName: "hesperia",
        packageSubpath: "./runtime",
        packageManifest: runtimeEdge.provenance.packageManifest!,
        packageManifestDigest: manifest.digest,
        effectiveConditions: Object.freeze([...runtimeEdge.provenance.conditions]),
        conditionPath: Object.freeze([...runtimeEdge.conditionPath]),
      }),
      bootstrapPackageSelection: Object.freeze({
        issuerFilename: physicalEntry.filename,
        issuerDigest: physicalEntry.digest,
        requestSpecifier: request,
        resolvedFilename: bootstrapEdge.resolvedFilename,
        resolvedDigest: bootstrapEdge.resolvedDigest,
        exportName: "bootstrapDevelopmentApplication",
      }),
      bootstrapExportSpan: physicalShape.bootstrapSpan,
      managedSourceFilename: managedSite.filename,
      managedSourceDigest: managedSite.digest,
      managedSourceSpan: Object.freeze({ ...managedSite.span }),
      managedSourceExpressionSpan: Object.freeze({ ...managedSite.sourceExpressionSpan }),
      managedSourceText: managedSite.text,
    };
    // Generated modules can resolve an external import through their authored importer.
    // Replaying that walk with the physical resolver would invent a second issuer.
    const roots = [physicalEntry.filename, bootstrapEdge.resolvedFilename];

    if (!generatedWalk) roots.unshift(startup.filename);
    else if (
      !generatedWalk.some(
        (site) =>
          key(site.filename) === key(managedSite.filename) &&
          site.digest === managedSite.digest &&
          site.span.start === managedSite.span.start &&
          site.span.end === managedSite.span.end,
      )
    )
      return managedImportUnproved(
        startup.filename,
        "The generated walk did not reach the verified loader.",
      );

    const sourceDiagnostics = analyzeBrowserCapabilitiesInternal(
      snapshot.sources.map(({ filename: sourceFilename, source }) => ({
        filename: sourceFilename,
        source,
      })),
      process.cwd(),
      input.browserResolver,
      roots,
      siteBinding,
    );

    if (sourceDiagnostics.length > 0)
      return Object.freeze({
        kind: "unproved" as const,
        diagnostics: Object.freeze([...sourceDiagnostics]),
      });

    const current = readBrowserCompilationResolution(input.compilation, input.browserResolver);

    if (!current || !sameBrowserResolutionSnapshot(snapshot, current))
      return managedImportUnproved(
        startup.filename,
        "The checked Runtime graph changed during verification.",
      );

    const site = Object.freeze({}) as ManagedImportSite;

    managedImportSiteBindings.set(site, siteBinding);

    return Object.freeze({ kind: "verified" as const, site });
  } catch (cause) {
    return managedImportUnproved(
      filename,
      `Generated managed import verification failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}

/**
 * Parse the exact emitted bytes and inventory every static, re-export, and dynamic import edge.
 * This operation does not issue BuildResult or publication authority; the Tooling caller must join
 * the returned artifact rows to its actual completed build before treating the graph as closed.
 */
export interface ManagedFinalBytesInput {
  readonly compilation: ProjectCompilation;
  readonly browserResolver: ModuleResolver;
  readonly generatedProgram: GeneratedManagedProgramSource;
  readonly physicalRuntimeProgram: GeneratedManagedProgramSource;
  readonly site: ManagedImportSite;
  readonly entryUrl: string;
  readonly deploymentBase: string;
  readonly physicalOutputs: readonly FinalManagedByteRow[];
  readonly guardCohorts: readonly ManagedRouteGuardCohortInput[];
  readonly outputs: readonly FinalManagedByteRow[];
  readonly sourceMaps: readonly FinalManagedSourceMapRow[];
  readonly physicalRuntimeResult: PhysicalRuntimeClosureResult;
  readonly runtimeReference: RuntimeClosureReference;
}

export function analyzeManagedFinalBytes(input: ManagedFinalBytesInput): FinalManagedBytesResult {
  const siteBinding = input?.site && managedImportSiteBindings.get(input.site);
  const filename = siteBinding?.generatedProgram.filename ?? "<managed-output>";

  try {
    if (
      !siteBinding ||
      siteBinding.compilation !== input.compilation ||
      siteBinding.resolver !== input.browserResolver ||
      siteBinding.generatedProgram.filename !== input.generatedProgram.filename ||
      siteBinding.generatedProgram.source !== input.generatedProgram.source ||
      siteBinding.physicalRuntimeProgram.filename !== input.physicalRuntimeProgram.filename ||
      siteBinding.physicalRuntimeProgram.source !== input.physicalRuntimeProgram.source
    )
      return managedBytesUnproved(
        filename,
        "The managed import site is not owned by these original compiler objects.",
      );

    const physicalBinding =
      input.physicalRuntimeResult &&
      physicalManagedRuntimeClosureBindings.get(input.physicalRuntimeResult);

    if (!physicalBinding || input.physicalRuntimeResult.kind !== "complete")
      return managedBytesUnproved(
        filename,
        "The exact same-attempt physical Runtime closure is absent or incomplete.",
      );

    const physicalInput: PhysicalManagedRuntimeClosureInput = {
      compilation: input.compilation,
      browserResolver: input.browserResolver,
      generatedProgram: input.generatedProgram,
      physicalRuntimeProgram: input.physicalRuntimeProgram,
      site: input.site,
      entry: physicalBinding.entry,
      deploymentBase: input.deploymentBase,
      outputs: input.physicalOutputs,
      sourceMaps: input.sourceMaps,
    };

    if (
      readCurrentManagedPhysicalRuntimeClosureResult(input.physicalRuntimeResult, physicalInput) !==
      input.physicalRuntimeResult
    )
      return managedBytesUnproved(
        filename,
        "The same-attempt physical Runtime result or its exact raw inputs are stale.",
      );

    const current = readBrowserCompilationResolution(input.compilation, input.browserResolver);

    if (!current || !sameBrowserResolutionSnapshot(siteBinding.resolverSnapshot, current))
      return managedBytesUnproved(
        filename,
        "The original browser resolver changed after physical Runtime verification.",
      );

    const runtimeReference = cloneRuntimeClosureReference(input.runtimeReference);

    if (
      !runtimeReference ||
      !runtimeEntryClosureReferenceIsValid(runtimeReference, current) ||
      !sameRuntimePackageSelection(
        runtimeReference.packageSelection,
        siteBinding.runtimePackageSelection,
      ) ||
      !sameRuntimeBootstrapSelection(
        runtimeReference.bootstrapPackageSelection,
        siteBinding.bootstrapPackageSelection,
      ) ||
      !physicalRuntimeClosureMatchesReference(runtimeReference, input.physicalRuntimeResult.closure)
    )
      return managedBytesUnproved(
        filename,
        "The selected original Runtime reference is malformed, stale, or differs from the same-attempt physical Runtime source graph.",
      );

    if (
      !current ||
      !sameBrowserResolutionSnapshot(siteBinding.resolverSnapshot, current) ||
      digestText(input.generatedProgram.source) !== siteBinding.generatedProgramDigest ||
      digestText(input.physicalRuntimeProgram.source) !== siteBinding.physicalRuntimeProgramDigest
    )
      return managedBytesUnproved(
        filename,
        "The original generated startup or browser resolver changed after verification.",
      );

    const runtimeModulesByUrl = new Map(
      runtimeReference.modules.map((module) => [module.moduleUrl, module]),
    );
    const candidateRuntimeModulesByUrl =
      input.physicalRuntimeResult.kind === "complete"
        ? new Map(
            input.physicalRuntimeResult.closure.modules.map((module) => [module.moduleUrl, module]),
          )
        : new Map<string, RuntimeEntryModule>();

    const deploymentBase = new URL(input.deploymentBase);

    if (
      (deploymentBase.protocol !== "http:" && deploymentBase.protocol !== "https:") ||
      deploymentBase.href !== input.deploymentBase ||
      deploymentBase.username ||
      deploymentBase.password ||
      deploymentBase.search ||
      deploymentBase.hash
    )
      return managedBytesUnproved(
        filename,
        "The deployment base is not a canonical HTTP(S) URL without credentials, query, or fragment.",
      );

    const entry = new URL(input.entryUrl, deploymentBase);

    if (
      entry.href !== input.entryUrl &&
      (input.entryUrl.startsWith("http:") || input.entryUrl.startsWith("https:"))
    )
      return managedBytesUnproved(filename, "The entry URL is not in canonical serialized form.");

    if (
      entry.search ||
      entry.hash ||
      entry.username ||
      entry.password ||
      !urlWithinBase(entry.href, deploymentBase)
    )
      return managedBytesUnproved(
        filename,
        "The entry URL is outside the canonical deployment base or has a query or fragment.",
      );

    const entryUrl = entry.href;

    const currentGuardCohorts = readCurrentManagedRouteGuardCohorts(
      input.compilation,
      input.browserResolver,
      input.site,
      input.guardCohorts,
    );

    if (currentGuardCohorts !== input.guardCohorts)
      return managedBytesUnproved(
        filename,
        "The route guard source, binding, or producer snapshot is absent or stale.",
      );

    const guardEntryUrls: string[] = [];
    const guardOutputUrls = new Set<string>();
    const guardMapUrls = new Set<string>();
    const guardAssetUrls = new Set<string>();

    for (const cohort of currentGuardCohorts) {
      const url = developmentManagedAssetURL(cohort.outputUrl, input.deploymentBase);

      if (!url)
        return managedBytesUnproved(
          filename,
          "A route guard entry URL is outside the canonical deployment asset path.",
        );

      guardEntryUrls.push(url);

      for (const output of cohort.outputs) {
        const outputUrl = developmentManagedAssetURL(output.outputUrl, input.deploymentBase);

        if (!outputUrl || guardOutputUrls.has(outputUrl))
          return managedBytesUnproved(
            filename,
            "A route guard output URL is invalid or duplicated across cohorts.",
          );

        guardOutputUrls.add(outputUrl);
        if (output.kind === "asset") guardAssetUrls.add(outputUrl);
      }

      const mapUrl = developmentManagedAssetURL(cohort.servedMap.url, input.deploymentBase);

      if (!mapUrl || guardMapUrls.has(mapUrl))
        return managedBytesUnproved(
          filename,
          "A route guard source-map URL is invalid or duplicated across cohorts.",
        );

      guardMapUrls.add(mapUrl);
    }

    if ([...guardMapUrls].some((url) => guardOutputUrls.has(url)))
      return managedBytesUnproved(
        filename,
        "A route guard source-map URL collides with a route output URL.",
      );

    if (!Array.isArray(input.physicalOutputs) || !Array.isArray(input.outputs))
      return managedBytesUnproved(
        filename,
        "The main or candidate managed output inventory is absent.",
      );

    const expectedCandidateOutputs = [...input.physicalOutputs];

    for (const cohort of currentGuardCohorts)
      for (const output of cohort.outputs)
        if (output.kind === "entry-point" || output.kind === "chunk")
          expectedCandidateOutputs.push({
            artifactPath: output.artifactPath,
            moduleUrl: developmentManagedAssetURL(output.outputUrl, input.deploymentBase) ?? "",
            bytes: output.bytes,
          });

    if (!sameFinalManagedByteRows(expectedCandidateOutputs, input.outputs))
      return managedBytesUnproved(
        filename,
        "Candidate JavaScript bytes are not the exact main-then-route output union.",
      );

    const candidateModuleUrls = new Set(
      input.outputs.map((output) => new URL(output.moduleUrl, deploymentBase).href),
    );

    if ([...guardAssetUrls, ...guardMapUrls].some((url) => candidateModuleUrls.has(url)))
      return managedBytesUnproved(
        filename,
        "A route asset or source-map URL collides with candidate JavaScript output.",
      );

    if (!Array.isArray(input.outputs) || input.outputs.length === 0)
      return managedBytesUnproved(filename, "No final managed output bytes were supplied.");

    const outputKeys = new Set<string>();
    const urlKeys = new Set<string>();
    const decoded: {
      readonly row: FinalManagedByteRow;
      readonly moduleUrl: string;
      readonly source: string;
      readonly byteDigest: string;
      readonly program: AstRecord;
      readonly canonicalImports: readonly Extract<
        CanonicalExpression,
        { readonly kind: "import-expression" }
      >[];
      readonly importConstants: ReturnType<typeof collectFiniteImportConstants>;
      readonly parsed: boolean;
      readonly diagnostics: CapabilityDiagnostic[];
      readonly evaluation: "inert" | "unproved";
    }[] = [];

    for (const row of input.outputs) {
      if (
        !row ||
        typeof row.artifactPath !== "string" ||
        !row.artifactPath ||
        typeof row.moduleUrl !== "string" ||
        !(row.bytes instanceof Uint8Array)
      )
        return managedBytesUnproved(
          filename,
          "A final byte row is missing its artifact path, module URL, or byte array.",
        );

      const artifactKey = key(row.artifactPath);
      const module = new URL(row.moduleUrl, deploymentBase);
      const moduleUrl = module.href;

      if (
        ((row.moduleUrl.startsWith("http:") || row.moduleUrl.startsWith("https:")) &&
          moduleUrl !== row.moduleUrl) ||
        module.search ||
        module.hash ||
        module.username ||
        module.password
      )
        return managedBytesUnproved(
          row.artifactPath,
          "A final module URL is not canonical or contains a query, fragment, or credentials.",
        );

      if (outputKeys.has(artifactKey) || urlKeys.has(moduleUrl))
        return managedBytesUnproved(
          row.artifactPath,
          "Final byte rows contain duplicate artifact or URL identities.",
        );

      outputKeys.add(artifactKey);
      urlKeys.add(moduleUrl);

      if (
        module.protocol !== deploymentBase.protocol ||
        module.origin !== deploymentBase.origin ||
        !urlWithinBase(moduleUrl, deploymentBase)
      )
        return managedBytesUnproved(
          row.artifactPath,
          "A final module URL is outside the supplied deployment base.",
        );

      const bytes = new Uint8Array(row.bytes);

      let source: string;

      try {
        source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        return managedBytesUnproved(
          row.artifactPath,
          "A final JavaScript artifact is not valid UTF-8.",
        );
      }

      const parsed = parseManagedProgram(row.artifactPath, source);
      const rowDiagnostics = [...parsed.diagnostics];
      let canonicalImports: readonly Extract<
        CanonicalExpression,
        { readonly kind: "import-expression" }
      >[] = [];
      let importConstants: ReturnType<typeof collectFiniteImportConstants> = new Map();
      let evaluationDiagnostics: readonly CapabilityDiagnostic[] = [];
      let inventoryComplete = parsed.diagnostics.length === 0;

      if (inventoryComplete) {
        try {
          const analyzed = analyzeModule(source, { filename: row.artifactPath });

          canonicalImports = collectCanonicalImportExpressions(analyzed.result.ir);
          importConstants = collectFiniteImportConstants(analyzed.result.ir);
        } catch (cause) {
          inventoryComplete = false;
          rowDiagnostics.push(
            managedDiagnostic(
              row.artifactPath,
              "HES-CAPABILITY-RESOLVE",
              `Final module imports could not be inventoried: ${cause instanceof Error ? cause.message : String(cause)}`,
            ),
          );
        }

        evaluationDiagnostics = analyzeFinalModuleEvaluation(row.artifactPath, parsed.program);
        rowDiagnostics.push(...evaluationDiagnostics);
      }

      decoded.push({
        row: Object.freeze({ artifactPath: row.artifactPath, moduleUrl: row.moduleUrl, bytes }),
        moduleUrl,
        source,
        byteDigest: digestBytes(bytes),
        program: parsed.program,
        canonicalImports,
        importConstants,
        parsed: inventoryComplete,
        diagnostics: rowDiagnostics,
        evaluation: inventoryComplete && evaluationDiagnostics.length === 0 ? "inert" : "unproved",
      });
    }

    if (!urlKeys.has(entryUrl))
      return managedBytesUnproved(
        filename,
        "The declared entry URL has no matching final byte row.",
      );

    const imports: FinalManagedByteImport[] = [];

    for (const output of decoded) {
      if (!output.parsed) continue;

      const outputDiagnostics = output.diagnostics;
      const body = astArray(output.program.body) ?? [];

      for (const statement of body) {
        const node = astRecord(statement);

        if (!node) continue;
        const source = astRecord(node.source);
        const sourceBearing =
          node.type === "ImportDeclaration" ||
          ((node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
            node.source !== undefined &&
            node.source !== null);

        if (!sourceBearing) continue;

        const specifier = astString(source?.value);
        const span = astSpan(node);

        if (hasUnsupportedImportAttributes(node))
          outputDiagnostics.push(
            managedDiagnostic(
              output.row.artifactPath,
              "HES-CAPABILITY-IMPORT-ATTRIBUTES",
              "Final static import attributes or assertions are not part of the admitted browser loader grammar.",
              span,
            ),
          );

        if (specifier === undefined) {
          outputDiagnostics.push(
            managedDiagnostic(
              output.row.artifactPath,
              "HES-CAPABILITY-RESOLVE",
              "A final static import or re-export has an unsupported nonliteral source form.",
              span,
            ),
          );
          continue;
        }

        const typeOnly =
          node.type === "ImportDeclaration"
            ? node.importKind === "type"
            : node.exportKind === "type";

        if (
          (node.type === "ImportDeclaration" &&
            node.importKind !== undefined &&
            node.importKind !== "value" &&
            node.importKind !== "type") ||
          ((node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
            node.exportKind !== undefined &&
            node.exportKind !== "value" &&
            node.exportKind !== "type")
        )
          outputDiagnostics.push(
            managedDiagnostic(
              output.row.artifactPath,
              "HES-CAPABILITY-IMPORT-KIND",
              "A final import or re-export uses an unsupported import kind.",
              span,
            ),
          );

        if (typeOnly) continue;

        const kind = node.type === "ImportDeclaration" ? "static" : "re-export";
        const targetUrl = resolveManagedImportUrl(specifier, output.moduleUrl);

        imports.push(
          Object.freeze({
            importerArtifactPath: output.row.artifactPath,
            importerUrl: output.moduleUrl,
            kind,
            specifier,
            span,
            targetUrls: Object.freeze(targetUrl ? [targetUrl] : []),
            sourceSiteTextMatch: false,
          }),
        );
      }

      const canonicalBySpan = new Map<
        string,
        Extract<CanonicalExpression, { readonly kind: "import-expression" }>[]
      >();

      for (const canonical of output.canonicalImports) {
        const identity = `${canonical.span.start}:${canonical.span.end}`;
        const rows = canonicalBySpan.get(identity) ?? [];

        rows.push(canonical);
        canonicalBySpan.set(identity, rows);
      }

      walkAst(output.program, (node) => {
        if (node.type !== "ImportExpression") return;

        const span = astSpan(node);
        const expressionText = output.source.slice(span.start, span.end);
        const sourceSiteTextMatch = expressionText === siteBinding.managedSourceText;

        if (node.options !== undefined && node.options !== null)
          outputDiagnostics.push(
            managedDiagnostic(
              output.row.artifactPath,
              "HES-CAPABILITY-IMPORT-ATTRIBUTES",
              "Dynamic import options or attributes are not part of the admitted browser loader grammar.",
              span,
            ),
          );

        const canonicalRows = canonicalBySpan.get(`${span.start}:${span.end}`) ?? [];
        const canonical = canonicalRows.length === 1 ? canonicalRows[0] : undefined;
        const alternatives =
          node.options === undefined || node.options === null
            ? canonical && enumerateFiniteImportSpecifiers(canonical.source, output.importConstants)
            : undefined;

        if (alternatives && alternatives.length > 0) {
          for (const specifier of alternatives) {
            const targetUrl = resolveManagedImportUrl(specifier, output.moduleUrl);

            imports.push(
              Object.freeze({
                importerArtifactPath: output.row.artifactPath,
                importerUrl: output.moduleUrl,
                kind: "dynamic" as const,
                specifier,
                span,
                targetUrls: Object.freeze(targetUrl ? [targetUrl] : []),
                sourceSiteTextMatch,
              }),
            );
          }
        } else {
          imports.push(
            Object.freeze({
              importerArtifactPath: output.row.artifactPath,
              importerUrl: output.moduleUrl,
              kind: "dynamic" as const,
              span,
              targetUrls: Object.freeze([]),
              sourceSiteTextMatch,
            }),
          );
          outputDiagnostics.push(
            managedDiagnostic(
              output.row.artifactPath,
              "HES-CAPABILITY-DYNAMIC",
              sourceSiteTextMatch
                ? "A final dynamic import matches the managed source text, but final source association must come from Tooling's actual BuildResult."
                : "A final dynamic import has no finite literal target set.",
              span,
            ),
          );
        }
      });

      walkAst(output.program, (node) => {
        if (node.type !== "CallExpression") return;
        const callee = astRecord(node.callee);
        const name = astIdentifierName(callee) ?? staticMemberProperty(callee);

        if (name !== "require") return;

        outputDiagnostics.push(
          managedDiagnostic(
            output.row.artifactPath,
            "HES-CAPABILITY-IMPORT-FORM",
            "The final module contains a non-ESM require loader form.",
            astSpan(node),
          ),
        );
      });
    }

    const moduleRows = decoded.map(({ row, moduleUrl, byteDigest, evaluation }) =>
      Object.freeze({ artifactPath: row.artifactPath, moduleUrl, byteDigest, evaluation }),
    );
    const outputUrls = new Set(moduleRows.map(({ moduleUrl }) => moduleUrl));
    const moduleByUrl = new Map<string, (typeof decoded)[number]>();
    const importsByImporter = new Map<string, FinalManagedByteImport[]>();

    for (const output of decoded) moduleByUrl.set(output.moduleUrl, output);

    for (const edge of imports) {
      const importerEdges = importsByImporter.get(edge.importerUrl) ?? [];

      importerEdges.push(edge);
      importsByImporter.set(edge.importerUrl, importerEdges);
    }

    const reachableUrls = new Set<string>();
    const pendingUrls = [entryUrl, ...guardEntryUrls];
    const diagnostics: CapabilityDiagnostic[] = [];
    const preloadedRuntimeImports: PreloadedRuntimeImport[] = [];
    let pendingIndex = 0;

    for (const originalRuntimeModule of runtimeReference.modules) {
      const candidateAtOriginalUrl = decoded.find(
        (module) => module.moduleUrl === originalRuntimeModule.moduleUrl,
      );

      if (
        candidateAtOriginalUrl &&
        candidateAtOriginalUrl.byteDigest !== originalRuntimeModule.byteDigest
      )
        diagnostics.push(
          managedDiagnostic(
            candidateAtOriginalUrl.row.artifactPath,
            "HES-CAPABILITY-RESOLVE",
            `Candidate bytes shadow retained original Runtime URL ${originalRuntimeModule.moduleUrl}.`,
          ),
        );

      if (
        decoded.some(
          (module) =>
            key(module.row.artifactPath) === key(originalRuntimeModule.artifactPath) &&
            module.moduleUrl !== originalRuntimeModule.moduleUrl,
        )
      )
        diagnostics.push(
          managedDiagnostic(
            originalRuntimeModule.artifactPath,
            "HES-CAPABILITY-RESOLVE",
            `Candidate output remaps retained original Runtime artifact ${originalRuntimeModule.artifactPath} to another URL.`,
          ),
        );
    }

    while (pendingIndex < pendingUrls.length) {
      const currentUrl = pendingUrls[pendingIndex++]!;

      if (reachableUrls.has(currentUrl)) continue;
      reachableUrls.add(currentUrl);

      const currentOutput = moduleByUrl.get(currentUrl);

      if (!currentOutput) {
        diagnostics.push(
          managedDiagnostic(
            filename,
            "HES-CAPABILITY-RESOLVE",
            `Reachable final module ${currentUrl} has no supplied byte row.`,
          ),
        );
        continue;
      }

      diagnostics.push(...currentOutput.diagnostics);

      for (const edge of importsByImporter.get(currentUrl) ?? []) {
        if (edge.specifier !== undefined && edge.targetUrls.length === 0)
          diagnostics.push(
            managedDiagnostic(
              edge.importerArtifactPath,
              "HES-CAPABILITY-RESOLVE",
              `Final import ${edge.specifier} does not resolve to one canonical output URL.`,
              edge.span,
            ),
          );

        for (const target of edge.targetUrls) {
          const originalRuntimeModule = runtimeModulesByUrl.get(target);
          const candidatePhysicalRuntimeModule = candidateRuntimeModulesByUrl.get(target);

          if (candidatePhysicalRuntimeModule && !originalRuntimeModule) {
            diagnostics.push(
              managedDiagnostic(
                edge.importerArtifactPath,
                "HES-CAPABILITY-RESOLVE",
                `Candidate import ${target} resolves to a newly emitted Runtime member rather than the retained original Runtime namespace.`,
                edge.span,
              ),
            );
            continue;
          }

          if (originalRuntimeModule) {
            if (edge.specifier === undefined) {
              diagnostics.push(
                managedDiagnostic(
                  edge.importerArtifactPath,
                  "HES-CAPABILITY-RESOLVE",
                  "A retained Runtime edge must preserve its actual parsed import specifier.",
                  edge.span,
                ),
              );
              continue;
            }

            if (
              candidatePhysicalRuntimeModule &&
              !sameRuntimeEntryModule(originalRuntimeModule, candidatePhysicalRuntimeModule)
            ) {
              diagnostics.push(
                managedDiagnostic(
                  edge.importerArtifactPath,
                  "HES-CAPABILITY-RESOLVE",
                  `Candidate physical Runtime member ${target} differs from the retained original Runtime member.`,
                  edge.span,
                ),
              );
              continue;
            }

            const candidateRuntimeRow = moduleByUrl.get(target);

            if (
              candidateRuntimeRow &&
              candidateRuntimeRow.byteDigest !== originalRuntimeModule.byteDigest
            ) {
              diagnostics.push(
                managedDiagnostic(
                  edge.importerArtifactPath,
                  "HES-CAPABILITY-RESOLVE",
                  `Candidate output shadows retained original Runtime member ${target} with different bytes.`,
                  edge.span,
                ),
              );
              continue;
            }

            if (!runtimeModuleSourceCurrent(originalRuntimeModule, current)) {
              diagnostics.push(
                managedDiagnostic(
                  edge.importerArtifactPath,
                  "HES-CAPABILITY-RESOLVE",
                  `Retained original Runtime member ${target} no longer matches the prepared physical source relationship.`,
                  edge.span,
                ),
              );
              continue;
            }

            preloadedRuntimeImports.push(
              Object.freeze({
                importerArtifactPath: edge.importerArtifactPath,
                importerUrl: edge.importerUrl,
                kind: edge.kind,
                specifier: edge.specifier,
                span: Object.freeze({ ...edge.span }),
                targetUrl: target,
                target: Object.freeze({
                  artifactPath: originalRuntimeModule.artifactPath,
                  byteDigest: originalRuntimeModule.byteDigest,
                  sources: Object.freeze(
                    originalRuntimeModule.sources.map(cloneRuntimeSourceIdentity),
                  ),
                }),
              }),
            );
            continue;
          }

          if (!outputUrls.has(target))
            diagnostics.push(
              managedDiagnostic(
                edge.importerArtifactPath,
                "HES-CAPABILITY-RESOLVE",
                `Final import target ${target} is absent from the supplied output rows.`,
                edge.span,
              ),
            );
          else pendingUrls.push(target);
        }
      }
    }

    const reachableModules = Object.freeze(
      moduleRows.filter((module) => reachableUrls.has(module.moduleUrl)),
    );
    const reachableImports = Object.freeze(
      imports.filter((edge) => reachableUrls.has(edge.importerUrl)),
    );

    const result = Object.freeze({
      kind: "analyzed" as const,
      entryUrl,
      modules: reachableModules,
      imports: reachableImports,
      preloadedRuntimeImports: Object.freeze(
        preloadedRuntimeImports.sort(comparePreloadedRuntimeImport),
      ),
      diagnostics: Object.freeze(diagnostics),
      managedSourceSite: Object.freeze({
        filename: siteBinding.managedSourceFilename,
        sourceDigest: siteBinding.managedSourceDigest,
        span: siteBinding.managedSourceSpan,
      }),
    }) as FinalManagedBytesResult;

    managedFinalBytesResultBindings.set(result, {
      compilation: input.compilation,
      resolver: input.browserResolver,
      generatedProgram: Object.freeze({ ...input.generatedProgram }),
      physicalRuntimeProgram: Object.freeze({ ...input.physicalRuntimeProgram }),
      site: input.site,
      siteBinding,
      resolverSnapshot: current,
      entryUrl: input.entryUrl,
      deploymentBase: input.deploymentBase,
      physicalOutputs: Object.freeze(
        input.physicalOutputs.map((row) =>
          Object.freeze({
            artifactPath: row.artifactPath,
            moduleUrl: row.moduleUrl,
            bytes: new Uint8Array(row.bytes),
          }),
        ),
      ),
      guardCohorts: cloneImmutableData(input.guardCohorts),
      outputs: Object.freeze(decoded.map(({ row }) => row)),
      sourceMaps: Object.freeze(
        input.sourceMaps.map((row) =>
          Object.freeze({
            artifactPath: row.artifactPath,
            moduleUrl: row.moduleUrl,
            bytes: new Uint8Array(row.bytes),
          }),
        ),
      ),
      physicalRuntimeResult: input.physicalRuntimeResult,
      runtimeReference,
      runtimeReferenceFingerprint: runtimeEntryClosureHash(runtimeReference),
    });

    return result;
  } catch (cause) {
    return managedBytesUnproved(
      filename,
      `Managed final byte analysis failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}

/**
 * Re-read one genuine final-byte analysis while its original compilation, resolver, site, and
 * exact byte rows remain current. This returns the same Compiler-issued result object and does not
 * resolve imports, parse sources, or create another analysis record.
 *
 * @param result Exact result returned by `analyzeManagedFinalBytes`.
 * @param input Original analysis objects and the current BuildResult byte rows.
 * @returns The same result when every input is still identical, or `undefined` when it is stale,
 * fabricated, or associated with another compilation.
 */
/**
 * Analyze the complete emitted physical Runtime closure using raw JavaScript and linked source
 * maps from one real browser BuildResult. A complete result records a unique source-map-proved
 * managed-loader boundary; it does not classify Runtime initialization as inert or issue Host
 * authority.
 */
export function analyzeManagedPhysicalRuntimeClosure(
  input: PhysicalManagedRuntimeClosureInput,
): PhysicalRuntimeClosureResult {
  const siteBinding = input?.site && managedImportSiteBindings.get(input.site);
  const filename = siteBinding?.physicalRuntimeProgram.filename ?? "<physical-runtime-entry>";

  try {
    if (
      !siteBinding ||
      siteBinding.compilation !== input.compilation ||
      siteBinding.resolver !== input.browserResolver ||
      siteBinding.generatedProgram.filename !== input.generatedProgram.filename ||
      siteBinding.generatedProgram.source !== input.generatedProgram.source ||
      siteBinding.physicalRuntimeProgram.filename !== input.physicalRuntimeProgram.filename ||
      siteBinding.physicalRuntimeProgram.source !== input.physicalRuntimeProgram.source ||
      digestText(input.physicalRuntimeProgram.source) !== siteBinding.physicalRuntimeProgramDigest
    )
      return physicalRuntimeUnproved(
        filename,
        "The physical Runtime entry is not owned by these original compiler objects.",
      );

    const current = readBrowserCompilationResolution(input.compilation, input.browserResolver);

    if (!current || !sameBrowserResolutionSnapshot(siteBinding.resolverSnapshot, current))
      return physicalRuntimeUnproved(
        filename,
        "The original browser resolver changed after physical Runtime verification.",
      );

    const deploymentBase = canonicalManagedHttpBase(input.deploymentBase);

    if (!deploymentBase)
      return physicalRuntimeUnproved(
        filename,
        "The deployment base is not a canonical HTTP(S) URL.",
      );

    const entryUrl = canonicalManagedModuleUrl(input.entry.moduleUrl, deploymentBase);

    if (!entryUrl)
      return physicalRuntimeUnproved(
        input.entry.artifactPath,
        "The physical Runtime entry URL is outside the canonical deployment base.",
      );

    if (
      !Array.isArray(input.outputs) ||
      input.outputs.length === 0 ||
      !Array.isArray(input.sourceMaps)
    )
      return physicalRuntimeUnproved(
        filename,
        "The same-build JavaScript and linked source-map rows are required.",
      );

    const sourceByPath = new Map(
      current.sources.map((source) => [key(resolvePath(source.filename)), source]),
    );

    if (sourceByPath.size !== current.sources.length)
      return physicalRuntimeUnproved(
        filename,
        "The captured resolver contains duplicate canonical source identities.",
      );

    const mapRowsByUrl = new Map<string, FinalManagedSourceMapRow>();
    const mapArtifactKeys = new Set<string>();

    for (const row of input.sourceMaps) {
      if (
        !row ||
        typeof row.artifactPath !== "string" ||
        !row.artifactPath ||
        typeof row.moduleUrl !== "string" ||
        !(row.bytes instanceof Uint8Array)
      )
        return physicalRuntimeUnproved(
          filename,
          "A raw source-map row is missing its artifact path, URL, or bytes.",
        );

      const moduleUrl = canonicalManagedModuleUrl(row.moduleUrl, deploymentBase);
      const artifactKey = key(row.artifactPath);

      if (!moduleUrl || mapRowsByUrl.has(moduleUrl) || mapArtifactKeys.has(artifactKey))
        return physicalRuntimeUnproved(
          row.artifactPath,
          "Source-map rows contain a duplicate or noncanonical identity.",
        );

      mapArtifactKeys.add(artifactKey);
      mapRowsByUrl.set(
        moduleUrl,
        Object.freeze({
          artifactPath: row.artifactPath,
          moduleUrl,
          bytes: new Uint8Array(row.bytes),
        }),
      );
    }

    const outputRowsByUrl = new Map<string, FinalManagedByteRow>();
    const outputArtifactKeys = new Set<string>();
    const decoded: DecodedPhysicalRuntimeModule[] = [];
    const consumedMapUrls = new Set<string>();
    const diagnostics: CapabilityDiagnostic[] = [];

    for (const row of input.outputs) {
      if (
        !row ||
        typeof row.artifactPath !== "string" ||
        !row.artifactPath ||
        typeof row.moduleUrl !== "string" ||
        !(row.bytes instanceof Uint8Array)
      )
        return physicalRuntimeUnproved(
          filename,
          "A physical Runtime JavaScript row is missing its path, URL, or bytes.",
        );

      const moduleUrl = canonicalManagedModuleUrl(row.moduleUrl, deploymentBase);
      const artifactKey = key(row.artifactPath);

      if (!moduleUrl || outputRowsByUrl.has(moduleUrl) || outputArtifactKeys.has(artifactKey))
        return physicalRuntimeUnproved(
          row.artifactPath,
          "JavaScript rows contain a duplicate or noncanonical identity.",
        );

      const bytes = new Uint8Array(row.bytes);
      const source = decodeManagedUtf8(row.artifactPath, bytes);

      if (source === undefined)
        return physicalRuntimeUnproved(
          row.artifactPath,
          "A physical Runtime JavaScript artifact is not valid UTF-8.",
        );

      const sourceMapReference = linkedSourceMapReference(source);

      if (!sourceMapReference)
        return physicalRuntimeUnproved(
          row.artifactPath,
          "A physical Runtime JavaScript artifact has no unique trailing linked sourceMappingURL.",
        );

      const sourceMapUrl = canonicalLinkedSourceMapUrl(
        sourceMapReference,
        moduleUrl,
        deploymentBase,
      );

      if (!sourceMapUrl)
        return physicalRuntimeUnproved(
          row.artifactPath,
          "The linked sourceMappingURL is not a canonical same-origin URL within the deployment base.",
        );

      const mapRow = mapRowsByUrl.get(sourceMapUrl);

      if (!mapRow || consumedMapUrls.has(sourceMapUrl))
        return physicalRuntimeUnproved(
          row.artifactPath,
          "The linked sourceMappingURL does not identify exactly one supplied raw map artifact.",
        );

      consumedMapUrls.add(sourceMapUrl);
      outputArtifactKeys.add(artifactKey);
      const normalizedRow = Object.freeze({ artifactPath: row.artifactPath, moduleUrl, bytes });

      outputRowsByUrl.set(moduleUrl, normalizedRow);

      const parsed = parseManagedProgram(row.artifactPath, source);

      if (parsed.diagnostics.length > 0) continue;

      const moduleDiagnostics: CapabilityDiagnostic[] = [];

      let canonicalImports: readonly Extract<
        CanonicalExpression,
        { readonly kind: "import-expression" }
      >[] = [];
      let importConstants: ReturnType<typeof collectFiniteImportConstants> = new Map();

      try {
        const analyzed = analyzeModule(source, { filename: row.artifactPath });

        canonicalImports = collectCanonicalImportExpressions(analyzed.result.ir);
        importConstants = collectFiniteImportConstants(analyzed.result.ir);
      } catch (cause) {
        moduleDiagnostics.push(
          managedDiagnostic(
            row.artifactPath,
            "HES-CAPABILITY-RESOLVE",
            `Physical Runtime imports could not be inventoried: ${cause instanceof Error ? cause.message : String(cause)}`,
          ),
        );
      }

      const mapResult = decodePhysicalRuntimeSourceMap(
        mapRow,
        row.artifactPath,
        sourceMapUrl,
        sourceByPath,
        current.edges,
      );

      if (mapResult.kind !== "complete") continue;

      const parsedImports = parsePhysicalRuntimeImports(
        row.artifactPath,
        moduleUrl,
        source,
        parsed.program,
        canonicalImports,
        importConstants,
        mapResult.map,
        siteBinding,
      );

      moduleDiagnostics.push(...parsedImports.diagnostics);
      decoded.push(
        Object.freeze({
          row: normalizedRow,
          moduleUrl,
          byteDigest: digestBytes(bytes),
          map: mapResult.map,
          imports: parsedImports.imports,
          managedLoaderCandidates: parsedImports.managedLoaderCandidates,
          diagnostics: Object.freeze(moduleDiagnostics),
        }),
      );
    }

    if (consumedMapUrls.size !== mapRowsByUrl.size)
      diagnostics.push(
        managedDiagnostic(
          filename,
          "HES-CAPABILITY-RESOLVE",
          "The supplied source-map rows do not pair one-to-one with the JavaScript rows.",
        ),
      );

    if (!outputRowsByUrl.has(entryUrl))
      diagnostics.push(
        managedDiagnostic(
          input.entry.artifactPath,
          "HES-CAPABILITY-RESOLVE",
          "The physical Runtime entry URL has no matching same-build JavaScript row.",
        ),
      );

    const entryRows = [...outputRowsByUrl.values()].filter(
      (row) =>
        key(row.artifactPath) === key(input.entry.artifactPath) && row.moduleUrl === entryUrl,
    );

    if (entryRows.length !== 1)
      diagnostics.push(
        managedDiagnostic(
          input.entry.artifactPath,
          "HES-CAPABILITY-RESOLVE",
          "The physical Runtime entry must identify exactly one actual output row.",
        ),
      );

    const entryModule = decoded.find(
      (module) =>
        module.moduleUrl === entryUrl &&
        key(module.row.artifactPath) === key(input.entry.artifactPath),
    );

    if (!entryModule)
      diagnostics.push(
        managedDiagnostic(
          input.entry.artifactPath,
          "HES-CAPABILITY-RESOLVE",
          "The physical Runtime entry could not be parsed with its exact linked map.",
        ),
      );

    const mappedEntrySourceCount =
      entryModule?.map.sources.filter(
        (sourceIdentity) =>
          key(sourceIdentity.filename) === key(siteBinding.physicalRuntimeProgram.filename) &&
          sourceIdentity.digest === siteBinding.physicalRuntimeProgramDigest,
      ).length ?? 0;

    if (mappedEntrySourceCount !== 1)
      diagnostics.push(
        managedDiagnostic(
          input.entry.artifactPath,
          "HES-CAPABILITY-SOURCE-MAP",
          "The physical entry map must identify its exact captured generated source once.",
        ),
      );

    const outputUrls = new Set(outputRowsByUrl.keys());
    const moduleByUrl = new Map(decoded.map((module) => [module.moduleUrl, module]));
    const reachableUrls = new Set<string>();
    const pendingUrls = [entryUrl];
    const pendingIndex = 0;
    let cursor = pendingIndex;

    while (cursor < pendingUrls.length) {
      const currentUrl = pendingUrls[cursor++]!;

      if (reachableUrls.has(currentUrl)) continue;
      reachableUrls.add(currentUrl);

      const currentModule = moduleByUrl.get(currentUrl);

      if (!currentModule) {
        diagnostics.push(
          managedDiagnostic(
            filename,
            "HES-CAPABILITY-RESOLVE",
            `Reachable physical Runtime module ${currentUrl} has no parsed same-build byte/map row.`,
          ),
        );
        continue;
      }

      diagnostics.push(...currentModule.diagnostics);

      for (const edge of currentModule.imports) {
        const managedBoundary = currentModule.managedLoaderCandidates.some(
          (candidate) => candidate.importEdge === edge,
        );

        if (edge.specifier !== undefined && edge.targetUrls.length === 0 && !managedBoundary)
          diagnostics.push(
            managedDiagnostic(
              edge.importerArtifactPath,
              "HES-CAPABILITY-RESOLVE",
              `Physical Runtime import ${edge.specifier} has no finite canonical target.`,
              edge.span,
            ),
          );

        if (managedBoundary) continue;

        for (const target of edge.targetUrls) {
          if (!outputUrls.has(target)) {
            diagnostics.push(managedTargetMissingDiagnostic(edge, target));
            continue;
          }

          pendingUrls.push(target);
        }
      }
    }

    const reachableModules = decoded.filter((module) => reachableUrls.has(module.moduleUrl));
    const managedLoaderCandidates = reachableModules.flatMap(
      (module) => module.managedLoaderCandidates,
    );

    if (managedLoaderCandidates.length !== 1)
      diagnostics.push(
        managedDiagnostic(
          filename,
          "HES-CAPABILITY-SOURCE-MAP",
          "The reachable physical Runtime graph must contain exactly one source-map-proved managed loader boundary.",
        ),
      );

    if (diagnostics.length > 0)
      return Object.freeze({ kind: "unproved" as const, diagnostics: Object.freeze(diagnostics) });

    const loader = managedLoaderCandidates[0]!;
    const modules = Object.freeze(
      reachableModules
        .map((module) =>
          Object.freeze({
            artifactPath: module.row.artifactPath,
            moduleUrl: module.moduleUrl,
            byteDigest: module.byteDigest,
            sources: Object.freeze([...module.map.sources].sort(compareRuntimeSourceIdentity)),
          }),
        )
        .sort(compareRuntimeEntryModule),
    );
    const imports = Object.freeze(
      reachableModules.flatMap((module) => module.imports).sort(compareRuntimeEntryImport),
    );
    const managedLoader = Object.freeze({
      importerArtifactPath: loader.importEdge.importerArtifactPath,
      importerUrl: loader.importEdge.importerUrl,
      span: Object.freeze({ ...loader.importEdge.span }),
      source: Object.freeze({ ...loader.source, span: Object.freeze({ ...loader.source.span }) }),
    });
    const closureBody = {
      entry: Object.freeze({ artifactPath: input.entry.artifactPath, moduleUrl: entryUrl }),
      modules,
      imports,
      managedLoader,
      packageSelection: siteBinding.runtimePackageSelection,
      bootstrapPackageSelection: siteBinding.bootstrapPackageSelection,
    };
    const closure: RuntimeEntryClosure = Object.freeze({
      ...closureBody,
      closureHash: runtimeEntryClosureHash(closureBody),
    });
    const result = Object.freeze({
      kind: "complete" as const,
      closure,
      diagnostics: Object.freeze([]) as readonly [],
    }) as PhysicalRuntimeClosureResult;

    physicalManagedRuntimeClosureBindings.set(
      result,
      Object.freeze({
        compilation: input.compilation,
        resolver: input.browserResolver,
        generatedProgram: Object.freeze({ ...input.generatedProgram }),
        physicalRuntimeProgram: Object.freeze({ ...input.physicalRuntimeProgram }),
        site: input.site,
        siteBinding,
        resolverSnapshot: current,
        entry: Object.freeze({
          artifactPath: input.entry.artifactPath,
          moduleUrl: input.entry.moduleUrl,
        }),
        deploymentBase: input.deploymentBase,
        outputs: Object.freeze([
          // oxlint-disable-next-line unicorn/no-useless-spread -- Snapshot custody requires a plain array for subclass inputs.
          ...input.outputs.map((row) =>
            Object.freeze({
              artifactPath: row.artifactPath,
              moduleUrl: row.moduleUrl,
              bytes: new Uint8Array(row.bytes),
            }),
          ),
        ]),
        sourceMaps: Object.freeze([
          // oxlint-disable-next-line unicorn/no-useless-spread -- Snapshot custody requires a plain array for subclass inputs.
          ...input.sourceMaps.map((row) =>
            Object.freeze({
              artifactPath: row.artifactPath,
              moduleUrl: row.moduleUrl,
              bytes: new Uint8Array(row.bytes),
            }),
          ),
        ]),
        result,
      }),
    );

    return result;
  } catch (cause) {
    return physicalRuntimeUnproved(
      filename,
      `Physical Runtime closure analysis failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}

/** Return the exact Compiler-issued physical closure while its original inputs remain current. */
export function readCurrentManagedPhysicalRuntimeClosureResult(
  result: PhysicalRuntimeClosureResult,
  input: PhysicalManagedRuntimeClosureInput,
): PhysicalRuntimeClosureResult | undefined {
  try {
    const binding = result && physicalManagedRuntimeClosureBindings.get(result);

    if (
      !binding ||
      binding.result !== result ||
      binding.compilation !== input.compilation ||
      binding.resolver !== input.browserResolver ||
      binding.site !== input.site ||
      binding.entry.artifactPath !== input.entry.artifactPath ||
      binding.entry.moduleUrl !== input.entry.moduleUrl ||
      binding.deploymentBase !== input.deploymentBase ||
      binding.generatedProgram.filename !== input.generatedProgram.filename ||
      binding.generatedProgram.source !== input.generatedProgram.source ||
      binding.physicalRuntimeProgram.filename !== input.physicalRuntimeProgram.filename ||
      binding.physicalRuntimeProgram.source !== input.physicalRuntimeProgram.source ||
      !sameFinalManagedByteRows(binding.outputs, input.outputs) ||
      !sameFinalManagedSourceMapRows(binding.sourceMaps, input.sourceMaps)
    )
      return undefined;

    const current = readBrowserCompilationResolution(input.compilation, input.browserResolver);

    if (
      !current ||
      !sameBrowserResolutionSnapshot(binding.resolverSnapshot, current) ||
      managedImportSiteBindings.get(input.site) !== binding.siteBinding ||
      digestText(input.generatedProgram.source) !== binding.siteBinding.generatedProgramDigest ||
      digestText(input.physicalRuntimeProgram.source) !==
        binding.siteBinding.physicalRuntimeProgramDigest
    )
      return undefined;

    return result;
  } catch {
    return undefined;
  }
}

function physicalRuntimeUnproved(
  filename: string,
  message: string,
  span: SourceSpan = { start: 0, end: 0 },
): PhysicalRuntimeClosureResult {
  return Object.freeze({
    kind: "unproved" as const,
    diagnostics: Object.freeze([
      managedDiagnostic(filename, "HES-CAPABILITY-SOURCE-MAP", message, span),
    ]),
  });
}

function canonicalManagedHttpBase(value: string): URL | undefined {
  try {
    const base = new URL(value);

    return (base.protocol === "http:" || base.protocol === "https:") &&
      base.href === value &&
      !base.username &&
      !base.password &&
      !base.search &&
      !base.hash
      ? base
      : undefined;
  } catch {
    return undefined;
  }
}

function canonicalManagedModuleUrl(value: string, deploymentBase: URL): string | undefined {
  try {
    const url = new URL(value, deploymentBase);

    if (
      ((value.startsWith("http:") || value.startsWith("https:")) && url.href !== value) ||
      url.protocol !== deploymentBase.protocol ||
      url.origin !== deploymentBase.origin ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      !urlWithinBase(url.href, deploymentBase)
    )
      return undefined;

    return url.href;
  } catch {
    return undefined;
  }
}

function canonicalLinkedSourceMapUrl(
  reference: string,
  moduleUrl: string,
  deploymentBase: URL,
): string | undefined {
  try {
    const url = new URL(reference, moduleUrl);

    if (
      url.protocol !== deploymentBase.protocol ||
      url.origin !== deploymentBase.origin ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      !urlWithinBase(url.href, deploymentBase)
    )
      return undefined;

    return url.href;
  } catch {
    return undefined;
  }
}

function linkedSourceMapReference(source: string): string | undefined {
  const line = /(?:^|\r?\n)[\t ]*\/\/[#@]\s*sourceMappingURL=([^\r\n]+)[\t ]*$/u.exec(source);
  const block = /\/\*[#@]\s*sourceMappingURL=([^*]+)\*\/[\t\r\n ]*$/u.exec(source);
  const references = [line?.[1]?.trim(), block?.[1]?.trim()].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );

  return references.length === 1 ? references[0] : undefined;
}

function decodeManagedUtf8(_filename: string, bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function decodePhysicalRuntimeSourceMap(
  row: FinalManagedSourceMapRow,
  importerFilename: string,
  mapUrl: string,
  sourceByPath: ReadonlyMap<string, CapturedModuleSource>,
  resolutionEdges: readonly ModuleResolutionEdge[],
):
  | { readonly kind: "complete"; readonly map: DecodedPhysicalRuntimeMap }
  | { readonly kind: "unproved"; readonly diagnostics: readonly CapabilityDiagnostic[] } {
  const diagnostics: CapabilityDiagnostic[] = [];
  const text = decodeManagedUtf8(row.artifactPath, row.bytes);

  if (text === undefined)
    return {
      kind: "unproved",
      diagnostics: Object.freeze([
        managedDiagnostic(
          row.artifactPath,
          "HES-CAPABILITY-SOURCE-MAP",
          "The linked source-map artifact is not valid UTF-8.",
        ),
      ]),
    };

  let parsed: unknown;

  try {
    parsed = JSON.parse(text) as unknown;
  } catch (cause) {
    return {
      kind: "unproved",
      diagnostics: Object.freeze([
        managedDiagnostic(
          row.artifactPath,
          "HES-CAPABILITY-SOURCE-MAP",
          `The linked source map is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      ]),
    };
  }

  const raw = astRecord(parsed);
  const sources = astArray(raw?.sources);
  const sourcesContent = astArray(raw?.sourcesContent);

  if (
    raw?.version !== 3 ||
    typeof raw.mappings !== "string" ||
    raw.sections !== undefined ||
    !sources ||
    sources.length === 0 ||
    !sourcesContent ||
    sourcesContent.length !== sources.length ||
    sources.some((source) => typeof source !== "string") ||
    sourcesContent.some((source) => typeof source !== "string")
  )
    return {
      kind: "unproved",
      diagnostics: Object.freeze([
        managedDiagnostic(
          row.artifactPath,
          "HES-CAPABILITY-SOURCE-MAP",
          "The linked source map must be a non-sectioned version-3 map with complete source content.",
        ),
      ]),
    };

  let trace: TraceMap;

  try {
    trace = new TraceMap(raw as never, mapUrl);
    decodedMappings(trace);
  } catch (cause) {
    return {
      kind: "unproved",
      diagnostics: Object.freeze([
        managedDiagnostic(
          row.artifactPath,
          "HES-CAPABILITY-SOURCE-MAP",
          `The linked source-map mappings could not be decoded: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      ]),
    };
  }

  const sourceRoot = typeof raw.sourceRoot === "string" ? raw.sourceRoot : "";
  const identities: RuntimeSourceIdentity[] = [];
  const identityKeys = new Set<string>();

  for (let index = 0; index < sources.length; index++) {
    const sourceName = sources[index];
    const content = sourcesContent[index];

    if (typeof sourceName !== "string" || typeof content !== "string") continue;

    const resolvedPath = sourceMapSourceFilename(sourceName, sourceRoot, row.artifactPath);

    if (!resolvedPath) {
      diagnostics.push(
        managedDiagnostic(
          row.artifactPath,
          "HES-CAPABILITY-SOURCE-MAP",
          `Source-map source ${sourceName} does not identify a captured local module.`,
        ),
      );
      continue;
    }

    const identity = key(resolvePath(resolvedPath));
    const candidates = [...sourceByPath.entries()].filter(
      ([capturedPath]) => capturedPath === identity,
    );
    const captured = candidates.length === 1 ? candidates[0]?.[1] : undefined;

    if (!captured || captured.source !== content || captured.digest !== digestText(content)) {
      diagnostics.push(
        managedDiagnostic(
          row.artifactPath,
          "HES-CAPABILITY-SOURCE-MAP",
          `Source-map source ${sourceName} does not match one exact resolver-captured path, digest, and sourcesContent value.`,
        ),
      );
      continue;
    }

    if (identityKeys.has(identity)) {
      diagnostics.push(
        managedDiagnostic(
          row.artifactPath,
          "HES-CAPABILITY-SOURCE-MAP",
          `Source-map source ${sourceName} duplicates a canonical captured path.`,
        ),
      );
      continue;
    }

    identityKeys.add(identity);

    const capturedEdges = Object.freeze(
      // The source map proves the file identity; the snapshot edges show how this compilation
      // actually selected it. These rows are descriptive and do not replace those resolver facts.
      resolutionEdges
        .filter(
          (edge) =>
            edge.outcome === "resolved" &&
            key(resolvePath(edge.resolvedFilename)) === identity &&
            edge.resolvedDigest === captured.digest,
        )
        .slice()
        .sort(compareModuleResolutionEdge)
        .map((edge) => cloneImmutableData(edge)),
    );

    identities.push(
      Object.freeze({
        filename: captured.filename,
        digest: captured.digest,
        incomingEdges: capturedEdges,
      }),
    );
  }

  if (diagnostics.length > 0 || identities.length !== sources.length)
    return {
      kind: "unproved",
      diagnostics: Object.freeze(
        diagnostics.length > 0
          ? diagnostics
          : [
              managedDiagnostic(
                importerFilename,
                "HES-CAPABILITY-SOURCE-MAP",
                "Not every source-map source was bound to one captured input.",
              ),
            ],
      ),
    };

  return {
    kind: "complete",
    map: Object.freeze({
      map: trace,
      sources: Object.freeze(identities),
    }),
  };
}

function sourceMapSourceFilename(
  source: string,
  sourceRoot: string,
  mapArtifactPath: string,
): string | undefined {
  // Match only the two custom Bun namespaces that Tooling resolves back to captured source paths.
  const namespacePrefix = source.startsWith("hesperia-resolved:")
    ? "hesperia-resolved:"
    : source.startsWith("hesperia-generated:")
      ? "hesperia-generated:"
      : undefined;
  const namespacePath =
    namespacePrefix === undefined ? undefined : source.slice(namespacePrefix.length);

  if (namespacePath !== undefined && namespacePath.length === 0) return undefined;

  const sourceIsNamespacedPath = namespacePath !== undefined;
  const sourcePath = namespacePath ?? source;
  const sourceIsAbsolute =
    isAbsolute(sourcePath) || /^[A-Za-z]:[\\/]/u.test(sourcePath) || sourcePath.startsWith("\\\\");
  const value =
    sourceIsAbsolute || sourceIsNamespacedPath || /^[A-Za-z][A-Za-z\d+.-]*:/u.test(sourcePath)
      ? sourcePath
      : sourceRoot
        ? `${sourceRoot.replace(/[\\/]+$/u, "")}/${sourcePath}`
        : sourcePath;

  if (!sourceIsNamespacedPath && /^file:/iu.test(value)) {
    try {
      return fileURLToPath(value);
    } catch {
      return undefined;
    }
  }

  const valueIsAbsolute =
    isAbsolute(value) || /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith("\\\\");

  if (!valueIsAbsolute && /^[A-Za-z][A-Za-z\d+.-]*:/u.test(value)) return undefined;

  try {
    return valueIsAbsolute || sourceIsNamespacedPath
      ? resolvePath(value)
      : resolvePath(dirname(mapArtifactPath), value);
  } catch {
    return undefined;
  }
}

function parsePhysicalRuntimeImports(
  filename: string,
  moduleUrl: string,
  source: string,
  program: AstRecord,
  canonicalImports: readonly Extract<CanonicalExpression, { readonly kind: "import-expression" }>[],
  importConstants: ReturnType<typeof collectFiniteImportConstants>,
  map: DecodedPhysicalRuntimeMap,
  siteBinding: ManagedImportSiteBinding,
): {
  readonly imports: readonly RuntimeEntryImport[];
  readonly managedLoaderCandidates: readonly {
    readonly importEdge: RuntimeEntryImport;
    readonly source: {
      readonly filename: string;
      readonly sourceDigest: string;
      readonly span: SourceSpan;
    };
  }[];
  readonly diagnostics: readonly CapabilityDiagnostic[];
} {
  const imports: RuntimeEntryImport[] = [];
  const managedLoaderCandidates: {
    readonly importEdge: RuntimeEntryImport;
    readonly source: {
      readonly filename: string;
      readonly sourceDigest: string;
      readonly span: SourceSpan;
    };
  }[] = [];
  const diagnostics: CapabilityDiagnostic[] = [];
  const body = astArray(program.body) ?? [];

  for (const item of body) {
    const node = astRecord(item);

    if (!node) continue;
    const sourceNode = astRecord(node.source);
    const sourceBearing =
      node.type === "ImportDeclaration" ||
      ((node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
        node.source != null);

    if (!sourceBearing) continue;

    const specifier = astString(sourceNode?.value);
    const span = astSpan(node);

    if (hasUnsupportedImportAttributes(node))
      diagnostics.push(
        managedDiagnostic(
          filename,
          "HES-CAPABILITY-IMPORT-ATTRIBUTES",
          "Physical Runtime static import attributes or assertions are not admitted.",
          span,
        ),
      );

    if (specifier === undefined) {
      diagnostics.push(
        managedDiagnostic(
          filename,
          "HES-CAPABILITY-RESOLVE",
          "A physical Runtime static import or re-export has a nonliteral source.",
          span,
        ),
      );
      continue;
    }

    const typeOnly =
      node.type === "ImportDeclaration" ? node.importKind === "type" : node.exportKind === "type";

    if (typeOnly) continue;
    const importKind = node.type === "ImportDeclaration" ? "static" : "re-export";
    const targetUrl = resolveManagedImportUrl(specifier, moduleUrl);

    imports.push(
      Object.freeze({
        importerArtifactPath: filename,
        importerUrl: moduleUrl,
        kind: importKind,
        specifier,
        span: Object.freeze({ ...span }),
        targetUrls: Object.freeze(targetUrl ? [targetUrl] : []),
      }),
    );
  }

  const canonicalBySpan = new Map<
    string,
    Extract<CanonicalExpression, { readonly kind: "import-expression" }>[]
  >();

  for (const canonical of canonicalImports) {
    const identity = `${canonical.span.start}:${canonical.span.end}`;
    const rows = canonicalBySpan.get(identity) ?? [];

    rows.push(canonical);
    canonicalBySpan.set(identity, rows);
  }

  walkAst(program, (node) => {
    if (node.type !== "ImportExpression") return;
    const span = astSpan(node);

    if (node.options != null)
      diagnostics.push(
        managedDiagnostic(
          filename,
          "HES-CAPABILITY-IMPORT-ATTRIBUTES",
          "Physical Runtime dynamic import options or attributes are not admitted.",
          span,
        ),
      );

    const canonicalRows = canonicalBySpan.get(`${span.start}:${span.end}`) ?? [];
    const canonical = canonicalRows.length === 1 ? canonicalRows[0] : undefined;
    const alternatives =
      node.options == null && canonical
        ? enumerateFiniteImportSpecifiers(canonical.source, importConstants)
        : undefined;

    if (alternatives && alternatives.length > 0) {
      for (const specifier of alternatives) {
        const targetUrl = resolveManagedImportUrl(specifier, moduleUrl);

        imports.push(
          Object.freeze({
            importerArtifactPath: filename,
            importerUrl: moduleUrl,
            kind: "dynamic" as const,
            specifier,
            span: Object.freeze({ ...span }),
            targetUrls: Object.freeze(targetUrl ? [targetUrl] : []),
          }),
        );
      }

      return;
    }

    const mappedSource = mapImportExpressionToManagedSite(source, node, map, siteBinding);
    const edge = Object.freeze({
      importerArtifactPath: filename,
      importerUrl: moduleUrl,
      kind: "dynamic" as const,
      span: Object.freeze({ ...span }),
      targetUrls: Object.freeze([]),
    });

    imports.push(edge);

    if (mappedSource)
      managedLoaderCandidates.push(
        Object.freeze({
          importEdge: edge,
          source: Object.freeze({
            filename: mappedSource.filename,
            sourceDigest: mappedSource.digest,
            span: Object.freeze({ ...mappedSource.span }),
          }),
        }),
      );
    else
      diagnostics.push(
        managedDiagnostic(
          filename,
          "HES-CAPABILITY-DYNAMIC",
          "A physical Runtime nonfinite dynamic import does not map exactly to the one captured managed loader site.",
          span,
        ),
      );
  });

  walkAst(program, (node) => {
    if (node.type !== "CallExpression") return;
    const callee = astRecord(node.callee);
    const name = astIdentifierName(callee) ?? staticMemberProperty(callee);

    if (name === "require")
      diagnostics.push(
        managedDiagnostic(
          filename,
          "HES-CAPABILITY-IMPORT-FORM",
          "The physical Runtime graph contains a non-ESM require loader form.",
          astSpan(node),
        ),
      );
  });

  return Object.freeze({
    imports: Object.freeze(imports),
    managedLoaderCandidates: Object.freeze(managedLoaderCandidates),
    diagnostics: Object.freeze(diagnostics),
  });
}

function mapImportExpressionToManagedSite(
  generatedSource: string,
  generatedNode: AstRecord,
  map: DecodedPhysicalRuntimeMap,
  siteBinding: ManagedImportSiteBinding,
): { readonly filename: string; readonly digest: string; readonly span: SourceSpan } | undefined {
  const sourceRows = map.sources.filter(
    (source) =>
      key(source.filename) === key(siteBinding.managedSourceFilename) &&
      source.digest === siteBinding.managedSourceDigest,
  );

  if (sourceRows.length !== 1) return undefined;
  const source = sourceRows[0]!;
  const sourceIndex = map.sources.indexOf(source);

  if (sourceIndex < 0) return undefined;
  const originalSourceRows = siteBinding.resolverSnapshot.sources.filter(
    (item) =>
      key(item.filename) === key(siteBinding.managedSourceFilename) &&
      item.digest === siteBinding.managedSourceDigest,
  );

  if (originalSourceRows.length !== 1) return undefined;
  const originalSource = originalSourceRows[0]!;

  const generatedSpan = astSpan(generatedNode);
  const generatedSourceNode = astRecord(generatedNode.source);

  if (!generatedSourceNode) return undefined;
  const generatedExpressionSpan = astSpan(generatedSourceNode);

  const generatedStart = managedByteOffsetToPosition(generatedSource, generatedSpan.start);
  const generatedEnd = managedByteOffsetToPosition(generatedSource, generatedSpan.end);
  const originalStart = managedByteOffsetToPosition(
    originalSource.source,
    siteBinding.managedSourceSpan.start,
  );
  const originalEnd = managedByteOffsetToPosition(
    originalSource.source,
    siteBinding.managedSourceSpan.end,
  );
  const originalExpressionStart = managedByteOffsetToPosition(
    originalSource.source,
    siteBinding.managedSourceExpressionSpan.start,
  );
  const originalExpressionEnd = managedByteOffsetToPosition(
    originalSource.source,
    siteBinding.managedSourceExpressionSpan.end,
  );
  const generatedExpressionStart = managedByteOffsetToPosition(
    generatedSource,
    generatedExpressionSpan.start,
  );
  const generatedExpressionEnd = managedByteOffsetToPosition(
    generatedSource,
    generatedExpressionSpan.end,
  );

  if (
    !generatedStart ||
    !generatedEnd ||
    !originalStart ||
    !originalEnd ||
    !generatedExpressionStart ||
    !generatedExpressionEnd ||
    !originalExpressionStart ||
    !originalExpressionEnd
  )
    return undefined;

  const start = exactSourceMapBoundary(map.map, generatedStart, sourceIndex);
  const end = exactSourceMapBoundary(map.map, generatedEnd, sourceIndex);
  const expressionStart = exactSourceMapBoundary(map.map, generatedExpressionStart, sourceIndex);
  const expressionEnd = exactSourceMapBoundary(map.map, generatedExpressionEnd, sourceIndex);

  if (
    !start ||
    !end ||
    !expressionStart ||
    !expressionEnd ||
    start.line !== originalStart.line ||
    start.column !== originalStart.column ||
    end.line !== originalEnd.line ||
    end.column !== originalEnd.column ||
    expressionStart.line !== originalExpressionStart.line ||
    expressionStart.column !== originalExpressionStart.column ||
    expressionEnd.line !== originalExpressionEnd.line ||
    expressionEnd.column !== originalExpressionEnd.column
  )
    return undefined;

  return Object.freeze({
    filename: source.filename,
    digest: source.digest,
    span: Object.freeze({ ...siteBinding.managedSourceSpan }),
  });
}

function exactSourceMapBoundary(
  map: TraceMap,
  generated: { readonly line: number; readonly column: number },
  expectedSourceIndex: number,
): { readonly line: number; readonly column: number } | undefined {
  const lines = decodedMappings(map);
  const segments = lines[generated.line - 1] ?? [];
  const matches = segments.filter((segment) => segment[0] === generated.column);

  if (matches.length !== 1) return undefined;
  const segment = matches[0];

  if (
    !segment ||
    segment.length < 4 ||
    segment[1] !== expectedSourceIndex ||
    typeof segment[2] !== "number" ||
    typeof segment[3] !== "number"
  )
    return undefined;

  return Object.freeze({ line: segment[2] + 1, column: segment[3] });
}

function managedByteOffsetToPosition(
  source: string,
  byteOffset: number,
): { readonly line: number; readonly column: number } | undefined {
  if (!Number.isSafeInteger(byteOffset) || byteOffset < 0) return undefined;
  const bytes = new TextEncoder().encode(source);

  if (byteOffset > bytes.length) return undefined;
  let line = 1;
  let lineStart = 0;

  for (let index = 0; index < byteOffset; index++) {
    if (bytes[index] === 0x0a) {
      line++;
      lineStart = index + 1;
    } else if (bytes[index] === 0x0d) {
      if (bytes[index + 1] !== 0x0a) {
        line++;
        lineStart = index + 1;
      }
    } else if (
      bytes[index] === 0xe2 &&
      bytes[index + 1] === 0x80 &&
      (bytes[index + 2] === 0xa8 || bytes[index + 2] === 0xa9)
    ) {
      line++;
      lineStart = index + 3;
      index += 2;
    }
  }

  try {
    const columnText = new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(lineStart, byteOffset),
    );

    return Object.freeze({ line, column: columnText.length });
  } catch {
    return undefined;
  }
}

function compareRuntimeSourceIdentity(
  left: RuntimeSourceIdentity,
  right: RuntimeSourceIdentity,
): number {
  return (
    key(left.filename).localeCompare(key(right.filename)) || left.digest.localeCompare(right.digest)
  );
}

function compareRuntimeEntryModule(left: RuntimeEntryModule, right: RuntimeEntryModule): number {
  return (
    left.moduleUrl.localeCompare(right.moduleUrl) ||
    key(left.artifactPath).localeCompare(key(right.artifactPath))
  );
}

function compareRuntimeEntryImport(left: RuntimeEntryImport, right: RuntimeEntryImport): number {
  return (
    left.importerUrl.localeCompare(right.importerUrl) ||
    left.span.start - right.span.start ||
    left.span.end - right.span.end ||
    left.kind.localeCompare(right.kind) ||
    (left.specifier ?? "").localeCompare(right.specifier ?? "") ||
    left.targetUrls.join("\n").localeCompare(right.targetUrls.join("\n"))
  );
}

function compareModuleResolutionEdge(
  left: ModuleResolutionEdge,
  right: ModuleResolutionEdge,
): number {
  return (
    key(left.from).localeCompare(key(right.from)) ||
    left.specifier.localeCompare(right.specifier) ||
    left.outcome.localeCompare(right.outcome)
  );
}

function managedTargetMissingDiagnostic(
  edge: RuntimeEntryImport,
  target: string,
): CapabilityDiagnostic {
  return managedDiagnostic(
    edge.importerArtifactPath,
    "HES-CAPABILITY-RESOLVE",
    `Reachable physical Runtime import target ${target} is absent from the supplied same-build outputs.`,
    edge.span,
  );
}

function sameFinalManagedSourceMapRows(
  left: readonly FinalManagedSourceMapRow[],
  right: readonly FinalManagedSourceMapRow[],
): boolean {
  return (
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((row, index) => {
      const other = right[index];

      if (
        !other ||
        row.artifactPath !== other.artifactPath ||
        row.moduleUrl !== other.moduleUrl ||
        !(other.bytes instanceof Uint8Array) ||
        row.bytes.length !== other.bytes.length
      )
        return false;

      return row.bytes.every((byte, byteIndex) => byte === other.bytes[byteIndex]);
    })
  );
}

function cloneImmutableData<T>(value: T): T {
  if (value instanceof Uint8Array) return new Uint8Array(value) as T;

  if (Array.isArray(value))
    return Object.freeze(value.map((item) => cloneImmutableData(item))) as T;

  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};

    for (const [name, item] of Object.entries(value as Record<string, unknown>))
      copy[name] = cloneImmutableData(item);

    return Object.freeze(copy) as T;
  }

  return value;
}

function cloneRuntimeSourceIdentity(source: RuntimeSourceIdentity): RuntimeSourceIdentity {
  return Object.freeze({
    filename: source.filename,
    digest: source.digest,
    incomingEdges: Object.freeze(source.incomingEdges.map((edge) => cloneImmutableData(edge))),
  });
}

function cloneRuntimeClosureReference(
  reference: RuntimeClosureReference,
): RuntimeClosureReference | undefined {
  if (!reference || typeof reference !== "object") return undefined;

  if (
    !reference.entry ||
    !Array.isArray(reference.modules) ||
    !Array.isArray(reference.imports) ||
    !reference.managedLoader ||
    !reference.packageSelection ||
    !reference.bootstrapPackageSelection
  )
    return undefined;

  return Object.freeze({
    entry: Object.freeze({ ...reference.entry }),
    modules: Object.freeze(
      reference.modules.map((module) =>
        Object.freeze({
          artifactPath: module.artifactPath,
          moduleUrl: module.moduleUrl,
          byteDigest: module.byteDigest,
          sources: Object.freeze(module.sources.map(cloneRuntimeSourceIdentity)),
        }),
      ),
    ),
    imports: Object.freeze(
      reference.imports.map((edge) =>
        Object.freeze({
          importerArtifactPath: edge.importerArtifactPath,
          importerUrl: edge.importerUrl,
          kind: edge.kind,
          ...(edge.specifier === undefined ? {} : { specifier: edge.specifier }),
          span: Object.freeze({ ...edge.span }),
          targetUrls: Object.freeze([...edge.targetUrls]),
        }),
      ),
    ),
    managedLoader: Object.freeze({
      importerArtifactPath: reference.managedLoader.importerArtifactPath,
      importerUrl: reference.managedLoader.importerUrl,
      span: Object.freeze({ ...reference.managedLoader.span }),
      source: Object.freeze({
        filename: reference.managedLoader.source.filename,
        sourceDigest: reference.managedLoader.source.sourceDigest,
        span: Object.freeze({ ...reference.managedLoader.source.span }),
      }),
    }),
    packageSelection: Object.freeze({
      ...reference.packageSelection,
      effectiveConditions: Object.freeze([...reference.packageSelection.effectiveConditions]),
      conditionPath: Object.freeze([...reference.packageSelection.conditionPath]),
    }),
    bootstrapPackageSelection: Object.freeze({
      issuerFilename: reference.bootstrapPackageSelection.issuerFilename,
      issuerDigest: reference.bootstrapPackageSelection.issuerDigest,
      requestSpecifier: reference.bootstrapPackageSelection.requestSpecifier,
      resolvedFilename: reference.bootstrapPackageSelection.resolvedFilename,
      resolvedDigest: reference.bootstrapPackageSelection.resolvedDigest,
      exportName: reference.bootstrapPackageSelection.exportName,
    }),
    closureHash: reference.closureHash,
  });
}

/** @internal Recompute the complete original physical Runtime closure fingerprint. */
export function runtimeEntryClosureHash(closure: Omit<RuntimeEntryClosure, "closureHash">): string {
  const canonical = {
    schema: "hesperia-physical-runtime-closure-v1",
    entry: {
      artifactPath: closure.entry.artifactPath,
      moduleUrl: closure.entry.moduleUrl,
    },
    modules: [...closure.modules]
      .map((module) => ({
        artifactPath: module.artifactPath,
        moduleUrl: module.moduleUrl,
        byteDigest: module.byteDigest,
        sources: [...module.sources]
          .map((source) => ({
            filename: source.filename,
            digest: source.digest,
            incomingEdges: [...source.incomingEdges].sort(compareModuleResolutionEdge),
          }))
          .sort(compareRuntimeSourceIdentity),
      }))
      .sort(compareRuntimeEntryModule),
    imports: [...closure.imports]
      .map((edge) => ({
        importerArtifactPath: edge.importerArtifactPath,
        importerUrl: edge.importerUrl,
        kind: edge.kind,
        ...(edge.specifier === undefined ? {} : { specifier: edge.specifier }),
        span: { start: edge.span.start, end: edge.span.end },
        targetUrls: [...edge.targetUrls].sort(),
      }))
      .sort(compareRuntimeEntryImport),
    managedLoader: {
      importerArtifactPath: closure.managedLoader.importerArtifactPath,
      importerUrl: closure.managedLoader.importerUrl,
      span: { start: closure.managedLoader.span.start, end: closure.managedLoader.span.end },
      source: {
        filename: closure.managedLoader.source.filename,
        sourceDigest: closure.managedLoader.source.sourceDigest,
        span: {
          start: closure.managedLoader.source.span.start,
          end: closure.managedLoader.source.span.end,
        },
      },
    },
    packageSelection: {
      issuerFilename: closure.packageSelection.issuerFilename,
      issuerDigest: closure.packageSelection.issuerDigest,
      requestSpecifier: closure.packageSelection.requestSpecifier,
      resolvedFilename: closure.packageSelection.resolvedFilename,
      resolvedDigest: closure.packageSelection.resolvedDigest,
      packageName: closure.packageSelection.packageName,
      packageSubpath: closure.packageSelection.packageSubpath,
      packageManifest: closure.packageSelection.packageManifest,
      packageManifestDigest: closure.packageSelection.packageManifestDigest,
      effectiveConditions: [...closure.packageSelection.effectiveConditions],
      conditionPath: [...closure.packageSelection.conditionPath],
    },
    bootstrapPackageSelection: {
      issuerFilename: closure.bootstrapPackageSelection.issuerFilename,
      issuerDigest: closure.bootstrapPackageSelection.issuerDigest,
      requestSpecifier: closure.bootstrapPackageSelection.requestSpecifier,
      resolvedFilename: closure.bootstrapPackageSelection.resolvedFilename,
      resolvedDigest: closure.bootstrapPackageSelection.resolvedDigest,
      exportName: closure.bootstrapPackageSelection.exportName,
    },
  };

  return digestText(JSON.stringify(canonical));
}

function runtimeEntryClosureReferenceIsValid(
  reference: RuntimeClosureReference,
  snapshot: BrowserCompilationResolutionSnapshot,
): boolean {
  if (
    !reference ||
    !/^sha256-[0-9a-f]{64}$/u.test(reference.closureHash) ||
    !reference.entry.artifactPath ||
    !reference.entry.moduleUrl ||
    reference.modules.length === 0 ||
    reference.managedLoader.importerUrl.length === 0 ||
    !/^sha256-[0-9a-f]{64}$/u.test(reference.packageSelection.issuerDigest) ||
    !/^sha256-[0-9a-f]{64}$/u.test(reference.packageSelection.resolvedDigest) ||
    !/^sha256-[0-9a-f]{64}$/u.test(reference.packageSelection.packageManifestDigest) ||
    !/^sha256-[0-9a-f]{64}$/u.test(reference.bootstrapPackageSelection.issuerDigest) ||
    !/^sha256-[0-9a-f]{64}$/u.test(reference.bootstrapPackageSelection.resolvedDigest) ||
    reference.bootstrapPackageSelection.exportName !== "bootstrapDevelopmentApplication"
  )
    return false;

  const moduleUrls = new Set<string>();
  const artifactPaths = new Set<string>();
  let entryMatches = 0;

  for (const module of reference.modules) {
    if (
      !module.artifactPath ||
      !module.moduleUrl ||
      !/^sha256-[0-9a-f]{64}$/u.test(module.byteDigest) ||
      moduleUrls.has(module.moduleUrl) ||
      artifactPaths.has(key(module.artifactPath)) ||
      !Array.isArray(module.sources) ||
      module.sources.length === 0
    )
      return false;

    moduleUrls.add(module.moduleUrl);
    artifactPaths.add(key(module.artifactPath));

    if (
      module.artifactPath === reference.entry.artifactPath &&
      module.moduleUrl === reference.entry.moduleUrl
    )
      entryMatches++;

    const sourceKeys = new Set<string>();

    for (const source of module.sources) {
      const sourceKey = key(resolvePath(source.filename));
      const captured = snapshot.sources.filter(
        (item) => key(resolvePath(item.filename)) === sourceKey && item.digest === source.digest,
      );

      if (
        !source.filename ||
        !/^sha256-[0-9a-f]{64}$/u.test(source.digest) ||
        captured.length !== 1 ||
        sourceKeys.has(sourceKey) ||
        !source.incomingEdges.every((edge: ModuleResolutionEdge) =>
          snapshot.edges.some((current) => sameModuleResolutionEdgeV2Local(edge, current)),
        )
      )
        return false;

      sourceKeys.add(sourceKey);
    }
  }

  if (entryMatches !== 1 || !moduleUrls.has(reference.managedLoader.importerUrl)) return false;

  if (
    reference.imports.filter(
      (edge) =>
        edge.kind === "dynamic" &&
        edge.importerUrl === reference.managedLoader.importerUrl &&
        edge.span.start === reference.managedLoader.span.start &&
        edge.span.end === reference.managedLoader.span.end &&
        edge.targetUrls.length === 0,
    ).length !== 1
  )
    return false;

  const selection = reference.packageSelection;
  const bootstrapSelection = reference.bootstrapPackageSelection;
  const packageSourceRows = reference.modules
    .flatMap((module) => module.sources)
    .filter(
      (source) =>
        key(source.filename) === key(selection.resolvedFilename) &&
        source.digest === selection.resolvedDigest,
    );
  const packageManifests = snapshot.manifests.filter(
    (manifest) =>
      key(manifest.filename) === key(selection.packageManifest) &&
      manifest.digest === selection.packageManifestDigest &&
      manifest.packageName === selection.packageName &&
      manifest.exportsPresent,
  );
  const packageEdges = snapshot.edges.filter(
    (edge) =>
      key(edge.from) === key(selection.issuerFilename) &&
      edge.specifier === selection.requestSpecifier &&
      edge.outcome === "resolved" &&
      key(edge.resolvedFilename) === key(selection.resolvedFilename) &&
      edge.resolvedDigest === selection.resolvedDigest &&
      edge.provenance.packageName === selection.packageName &&
      edge.provenance.packageSubpath === selection.packageSubpath &&
      edge.provenance.packageManifest !== undefined &&
      key(edge.provenance.packageManifest) === key(selection.packageManifest) &&
      sameStrings(edge.provenance.conditions, selection.effectiveConditions) &&
      sameStrings(edge.conditionPath, selection.conditionPath),
  );
  const bootstrapEdges = snapshot.edges.filter(
    (edge) =>
      key(edge.from) === key(bootstrapSelection.issuerFilename) &&
      edge.specifier === bootstrapSelection.requestSpecifier &&
      edge.outcome === "resolved" &&
      key(edge.resolvedFilename) === key(bootstrapSelection.resolvedFilename) &&
      edge.resolvedDigest === bootstrapSelection.resolvedDigest,
  );
  const bootstrapEdge = bootstrapEdges.length === 1 ? bootstrapEdges[0] : undefined;
  const bootstrapSourceRows = reference.modules
    .flatMap((module) => module.sources)
    .filter(
      (source) =>
        key(source.filename) === key(bootstrapSelection.resolvedFilename) &&
        source.digest === bootstrapSelection.resolvedDigest,
    );
  const bootstrapSelectionMatches = Boolean(
    bootstrapEdge?.outcome === "resolved" &&
    key(bootstrapEdge.from) === key(bootstrapSelection.issuerFilename) &&
    key(bootstrapEdge.resolvedFilename) === key(bootstrapSelection.resolvedFilename) &&
    bootstrapEdge.resolvedDigest === bootstrapSelection.resolvedDigest &&
    bootstrapSelection.exportName === "bootstrapDevelopmentApplication",
  );
  const direct = uniqueResolvedPackageEdge(
    snapshot,
    selection.issuerFilename,
    "hesperia/runtime",
    "./runtime",
  );

  if (
    !direct ||
    direct.conditionPath[0] === "override" ||
    selection.requestSpecifier !== "hesperia/runtime" ||
    !snapshot.sources.some(
      (source) =>
        key(source.filename) === key(selection.issuerFilename) &&
        source.digest === selection.issuerDigest,
    ) ||
    key(bootstrapSelection.issuerFilename) !== key(selection.resolvedFilename) ||
    bootstrapSelection.issuerDigest !== selection.resolvedDigest ||
    key(bootstrapSelection.resolvedFilename) !==
      key(resolvePath(dirname(selection.resolvedFilename), bootstrapSelection.requestSpecifier)) ||
    packageSourceRows.length === 0 ||
    packageManifests.length !== 1 ||
    packageEdges.length !== 1 ||
    !bootstrapSelectionMatches ||
    bootstrapSourceRows.length === 0
  )
    return false;

  const runtimeSourceClosure = resolverSourceClosure(
    snapshot,
    selection.resolvedFilename,
    selection.resolvedDigest,
  );
  const bootstrapSourceClosure = resolverSourceClosure(
    snapshot,
    bootstrapSelection.resolvedFilename,
    bootstrapSelection.resolvedDigest,
  );

  if (!runtimeSourceClosure || !bootstrapSourceClosure) return false;
  const allowedSources = new Set([...runtimeSourceClosure, ...bootstrapSourceClosure]);
  const generatedEntryKey = `${key(resolvePath(selection.issuerFilename))}\n${selection.issuerDigest}`;

  allowedSources.add(generatedEntryKey);

  if (
    reference.modules.some((module) =>
      module.sources.some(
        (source) => !allowedSources.has(`${key(resolvePath(source.filename))}\n${source.digest}`),
      ),
    )
  )
    return false;

  const body = {
    entry: reference.entry,
    modules: reference.modules,
    imports: reference.imports,
    managedLoader: reference.managedLoader,
    packageSelection: reference.packageSelection,
    bootstrapPackageSelection: reference.bootstrapPackageSelection,
  };

  return runtimeEntryClosureHash(body) === reference.closureHash;
}

function sameRuntimePackageSelection(
  left: RuntimePackageSelection,
  right: RuntimePackageSelection,
): boolean {
  return (
    left.issuerFilename === right.issuerFilename &&
    left.issuerDigest === right.issuerDigest &&
    left.requestSpecifier === right.requestSpecifier &&
    left.resolvedFilename === right.resolvedFilename &&
    left.resolvedDigest === right.resolvedDigest &&
    left.packageName === right.packageName &&
    left.packageSubpath === right.packageSubpath &&
    left.packageManifest === right.packageManifest &&
    left.packageManifestDigest === right.packageManifestDigest &&
    sameStrings(left.effectiveConditions, right.effectiveConditions) &&
    sameStrings(left.conditionPath, right.conditionPath)
  );
}

function sameRuntimeBootstrapSelection(
  left: RuntimeBootstrapPackageSelection,
  right: RuntimeBootstrapPackageSelection,
): boolean {
  return (
    left.issuerFilename === right.issuerFilename &&
    left.issuerDigest === right.issuerDigest &&
    left.requestSpecifier === right.requestSpecifier &&
    left.resolvedFilename === right.resolvedFilename &&
    left.resolvedDigest === right.resolvedDigest &&
    left.exportName === right.exportName
  );
}

function resolverSourceClosure(
  snapshot: BrowserCompilationResolutionSnapshot,
  rootFilename: string,
  rootDigest: string,
): ReadonlySet<string> | undefined {
  const sourcesByPath = new Map<string, CapturedModuleSource>();

  for (const source of snapshot.sources) {
    const sourceKey = key(resolvePath(source.filename));

    if (sourcesByPath.has(sourceKey)) return undefined;
    sourcesByPath.set(sourceKey, source);
  }

  const rootKey = key(resolvePath(rootFilename));
  const root = sourcesByPath.get(rootKey);

  if (!root || root.digest !== rootDigest) return undefined;

  const pending = [root.filename];
  const visited = new Set<string>();

  while (pending.length > 0) {
    const filename = pending.pop()!;
    const identity = key(resolvePath(filename));

    if (visited.has(identity)) continue;
    visited.add(identity);

    const outgoing = snapshot.edges.filter((edge) => key(resolvePath(edge.from)) === identity);
    const requests = new Set<string>();

    for (const edge of outgoing) {
      if (requests.has(edge.specifier) || edge.outcome !== "resolved") return undefined;
      requests.add(edge.specifier);

      const targetKey = key(resolvePath(edge.resolvedFilename));
      const target = sourcesByPath.get(targetKey);

      if (!target || target.digest !== edge.resolvedDigest) return undefined;
      pending.push(target.filename);
    }
  }

  return new Set(
    [...visited].map((identity) => {
      const source = sourcesByPath.get(identity)!;

      return `${identity}\n${source.digest}`;
    }),
  );
}

function runtimeModuleSourceCurrent(
  module: RuntimeEntryModule,
  snapshot: BrowserCompilationResolutionSnapshot,
): boolean {
  return module.sources.every((source) => {
    const candidates = snapshot.sources.filter(
      (item) =>
        key(resolvePath(item.filename)) === key(resolvePath(source.filename)) &&
        item.digest === source.digest,
    );

    return (
      candidates.length === 1 &&
      source.incomingEdges.every((edge) =>
        snapshot.edges.some((current) => sameModuleResolutionEdgeV2Local(edge, current)),
      )
    );
  });
}

function sameRuntimeEntryModule(left: RuntimeEntryModule, right: RuntimeEntryModule): boolean {
  return (
    left.artifactPath === right.artifactPath &&
    left.moduleUrl === right.moduleUrl &&
    left.byteDigest === right.byteDigest &&
    left.sources.length === right.sources.length &&
    left.sources.every((source, index) => {
      const other = right.sources[index];

      return Boolean(
        other &&
        source.filename === other.filename &&
        source.digest === other.digest &&
        source.incomingEdges.length === other.incomingEdges.length &&
        source.incomingEdges.every((edge, edgeIndex) => {
          const otherEdge = other.incomingEdges[edgeIndex];

          return otherEdge !== undefined && sameModuleResolutionEdgeV2Local(edge, otherEdge);
        }),
      );
    })
  );
}

function physicalRuntimeClosureMatchesReference(
  reference: RuntimeClosureReference,
  current: RuntimeEntryClosure,
): boolean {
  const originalByUrl = new Map(reference.modules.map((module) => [module.moduleUrl, module]));
  const originalSources = new Set(
    reference.modules.flatMap((module) =>
      module.sources.map((source) => `${key(resolvePath(source.filename))}\n${source.digest}`),
    ),
  );

  for (const module of current.modules) {
    const originalAtUrl = originalByUrl.get(module.moduleUrl);

    if (originalAtUrl && !sameRuntimeEntryModule(originalAtUrl, module)) return false;

    const overlapsOriginalSource = module.sources.some((source) =>
      originalSources.has(`${key(resolvePath(source.filename))}\n${source.digest}`),
    );

    if (overlapsOriginalSource && !originalAtUrl) return false;
  }

  return reference.modules.every((original) => {
    const currentAtUrl = current.modules.find((module) => module.moduleUrl === original.moduleUrl);

    return !currentAtUrl || sameRuntimeEntryModule(original, currentAtUrl);
  });
}

function comparePreloadedRuntimeImport(
  left: PreloadedRuntimeImport,
  right: PreloadedRuntimeImport,
): number {
  return (
    left.importerUrl.localeCompare(right.importerUrl) ||
    left.span.start - right.span.start ||
    left.kind.localeCompare(right.kind) ||
    left.specifier.localeCompare(right.specifier) ||
    left.targetUrl.localeCompare(right.targetUrl)
  );
}

export function readCurrentManagedFinalBytesResult(
  result: FinalManagedBytesResult,
  input: ManagedFinalBytesInput,
): FinalManagedBytesResult | undefined {
  try {
    const binding = result && managedFinalBytesResultBindings.get(result);

    if (
      !binding ||
      binding.compilation !== input.compilation ||
      binding.resolver !== input.browserResolver ||
      binding.site !== input.site ||
      binding.entryUrl !== input.entryUrl ||
      binding.deploymentBase !== input.deploymentBase ||
      binding.generatedProgram.filename !== input.generatedProgram.filename ||
      binding.generatedProgram.source !== input.generatedProgram.source ||
      binding.physicalRuntimeProgram.filename !== input.physicalRuntimeProgram.filename ||
      binding.physicalRuntimeProgram.source !== input.physicalRuntimeProgram.source ||
      binding.physicalRuntimeResult !== input.physicalRuntimeResult ||
      binding.runtimeReference.closureHash !== input.runtimeReference.closureHash ||
      runtimeEntryClosureHash(input.runtimeReference) !== binding.runtimeReferenceFingerprint ||
      managedImportSiteBindings.get(input.site) !== binding.siteBinding ||
      !sameFinalManagedByteRows(binding.physicalOutputs, input.physicalOutputs) ||
      !sameImmutableData(binding.guardCohorts, input.guardCohorts) ||
      !sameFinalManagedByteRows(binding.outputs, input.outputs) ||
      !sameFinalManagedSourceMapRows(binding.sourceMaps, input.sourceMaps)
    )
      return undefined;

    if (
      readCurrentManagedRouteGuardCohorts(
        input.compilation,
        input.browserResolver,
        input.site,
        input.guardCohorts,
      ) !== input.guardCohorts
    )
      return undefined;

    const current = readBrowserCompilationResolution(input.compilation, input.browserResolver);
    const physicalBinding = physicalManagedRuntimeClosureBindings.get(input.physicalRuntimeResult);
    const physicalInput = physicalBinding && {
      compilation: input.compilation,
      browserResolver: input.browserResolver,
      generatedProgram: input.generatedProgram,
      physicalRuntimeProgram: input.physicalRuntimeProgram,
      site: input.site,
      entry: physicalBinding.entry,
      deploymentBase: input.deploymentBase,
      outputs: input.physicalOutputs,
      sourceMaps: input.sourceMaps,
    };

    if (
      !current ||
      !sameBrowserResolutionSnapshot(binding.resolverSnapshot, current) ||
      digestText(input.generatedProgram.source) !== binding.siteBinding.generatedProgramDigest ||
      digestText(input.physicalRuntimeProgram.source) !==
        binding.siteBinding.physicalRuntimeProgramDigest ||
      !runtimeEntryClosureReferenceIsValid(input.runtimeReference, current) ||
      !sameRuntimePackageSelection(
        input.runtimeReference.packageSelection,
        binding.siteBinding.runtimePackageSelection,
      ) ||
      !sameRuntimeBootstrapSelection(
        input.runtimeReference.bootstrapPackageSelection,
        binding.siteBinding.bootstrapPackageSelection,
      ) ||
      !physicalInput ||
      readCurrentManagedPhysicalRuntimeClosureResult(input.physicalRuntimeResult, physicalInput) !==
        input.physicalRuntimeResult
    )
      return undefined;

    return result;
  } catch {
    return undefined;
  }
}

function sameFinalManagedByteRows(
  left: readonly FinalManagedByteRow[],
  right: readonly FinalManagedByteRow[],
): boolean {
  return (
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((row, index) => {
      const other = right[index];

      if (
        !other ||
        row.artifactPath !== other.artifactPath ||
        row.moduleUrl !== other.moduleUrl ||
        !(other.bytes instanceof Uint8Array) ||
        row.bytes.length !== other.bytes.length
      )
        return false;

      return row.bytes.every((byte, byteIndex) => byte === other.bytes[byteIndex]);
    })
  );
}

type AstRecord = Record<string, unknown>;

interface ParsedManagedProgram {
  readonly program: AstRecord;
  readonly diagnostics: readonly CapabilityDiagnostic[];
}

interface GeneratedBootstrapCall {
  readonly request: string;
  readonly localName: string;
  readonly function: AstRecord;
  readonly call: AstRecord;
  readonly body: AstRecord;
  readonly span: SourceSpan;
}

interface RuntimeNamespaceRequest {
  readonly request: string;
  readonly span: SourceSpan;
}

interface PhysicalRuntimeEntryShape {
  readonly bootstrapRequest: RuntimeBootstrapPackageSelection["requestSpecifier"];
  readonly bootstrapSpan: SourceSpan;
}

interface StartupPhysicalRuntimeImport {
  readonly request: string;
  readonly runtimeLocal: string;
  readonly span: SourceSpan;
}

interface ManagedSourceSite {
  readonly filename: string;
  readonly digest: string;
  readonly span: SourceSpan;
  readonly sourceExpressionSpan: SourceSpan;
  readonly text: string;
}

function managedImportUnproved(
  filename: string,
  message: string,
  span: SourceSpan = { start: 0, end: 0 },
): ManagedImportVerification {
  return Object.freeze({
    kind: "unproved" as const,
    diagnostics: Object.freeze([
      managedDiagnostic(filename, "HES-CAPABILITY-RESOLVE", message, span),
    ]),
  });
}

function managedBytesUnproved(
  filename: string,
  message: string,
  span: SourceSpan = { start: 0, end: 0 },
): FinalManagedBytesResult {
  return Object.freeze({
    kind: "unproved" as const,
    diagnostics: Object.freeze([
      managedDiagnostic(filename, "HES-CAPABILITY-RESOLVE", message, span),
    ]),
  });
}

function managedDiagnostic(
  filename: string,
  code: string,
  message: string,
  span: SourceSpan = { start: 0, end: 0 },
): CapabilityDiagnostic {
  return Object.freeze({
    code,
    severity: "error" as const,
    message,
    filename,
    span: Object.freeze({ start: span.start, end: span.end }),
  });
}

function digestText(source: string): string {
  return `sha256-${createHash("sha256").update(source).digest("hex")}`;
}

function digestBytes(bytes: Uint8Array): string {
  return `sha256-${createHash("sha256").update(bytes).digest("hex")}`;
}

function parseManagedProgram(
  filename: string,
  source: string,
  authoredStartup = false,
): ParsedManagedProgram {
  const parsed = parseSync(filename, source, {
    lang: authoredStartup
      ? "ts"
      : /\.(?:tsx|jsx)$/u.test(filename)
        ? "tsx"
        : /\.(?:js|mjs|cjs)$/u.test(filename)
          ? "js"
          : "ts",
    astType: "ts",
    range: true,
    sourceType: "module",
  });
  const diagnostics = parsed.errors
    .filter((error) => error.severity === "Error")
    .map((error) => {
      const label = error.labels[0];

      return managedDiagnostic(filename, "HES-OXC", error.message, {
        start: label?.start ?? 0,
        end: label?.end ?? label?.start ?? 0,
      });
    });
  const program = astRecord(parsed.program);

  return {
    program: program ?? (Object.create(null) as AstRecord),
    diagnostics: Object.freeze(diagnostics),
  };
}

function collectCanonicalImportExpressions(
  module: CanonicalModule,
): readonly Extract<CanonicalExpression, { readonly kind: "import-expression" }>[] {
  const imports: Extract<CanonicalExpression, { readonly kind: "import-expression" }>[] = [];
  const seen = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }

    const record = astRecord(value);

    if (!record || seen.has(record)) return;
    seen.add(record);

    if (record.kind === "import-expression")
      imports.push(
        record as unknown as Extract<CanonicalExpression, { readonly kind: "import-expression" }>,
      );

    for (const child of Object.values(record)) visit(child);
  };

  visit(module);
  return Object.freeze(imports);
}

function hasUnsupportedImportAttributes(node: AstRecord): boolean {
  for (const name of ["attributes", "assertions"] as const) {
    const value = node[name];

    if (value === undefined || value === null) continue;
    if (!Array.isArray(value) || value.length > 0) return true;
  }

  return false;
}

function staticMemberProperty(node: AstRecord | undefined): string | undefined {
  if (node?.type !== "MemberExpression" || node.computed === true) return undefined;
  return astIdentifierName(node.property) ?? astStringLiteral(node.property);
}

function analyzeFinalModuleEvaluation(
  filename: string,
  program: AstRecord,
): readonly CapabilityDiagnostic[] {
  const diagnostics: CapabilityDiagnostic[] = [];
  const body = astArray(program.body) ?? [];
  const imported = new Set<string>();
  const functionBindings = new Set<string>();
  const declared = new Set<string>();

  const collectFunction = (value: unknown): void => {
    const node = astRecord(value);

    if (node?.type !== "FunctionDeclaration" || (astArray(node.decorators)?.length ?? 0) > 0)
      return;

    const name = astIdentifierName(node.id);

    if (name) {
      functionBindings.add(name);
      declared.add(name);
    }
  };

  for (const value of body) {
    const statement = astRecord(value);

    if (statement?.type === "FunctionDeclaration") collectFunction(statement);
    else if (statement?.type === "ExportNamedDeclaration") collectFunction(statement.declaration);
    else if (statement?.type === "ImportDeclaration")
      for (const specifierValue of astArray(statement.specifiers) ?? []) {
        const specifier = astRecord(specifierValue);
        const local = astIdentifierName(specifier?.local);

        if (local && specifier?.importKind !== "type" && statement.importKind !== "type") {
          imported.add(local);
          declared.add(local);
        }
      }
    else if (statement?.type === "VariableDeclaration")
      for (const declaratorValue of astArray(statement.declarations) ?? []) {
        const declarator = astRecord(declaratorValue);
        const name = astIdentifierName(declarator?.id);

        if (name) declared.add(name);
      }
  }

  const initialized = new Set([...imported, ...functionBindings]);
  const report = (node: AstRecord, message: string): void => {
    diagnostics.push(
      managedDiagnostic(filename, "HES-CAPABILITY-EVALUATION", message, astSpan(node)),
    );
  };
  const checkVariableDeclaration = (node: AstRecord): void => {
    if (node.kind !== "const") {
      report(node, "Final module evaluation contains a mutable top-level declaration.");
      return;
    }

    for (const item of astArray(node.declarations) ?? []) {
      const declaration = astRecord(item);
      const name = astIdentifierName(declaration?.id);
      const initializer = astRecord(declaration?.init);

      if (!declaration || !name || !initializer || !isInertInitializer(initializer, initialized)) {
        report(
          declaration ?? node,
          "A top-level constant is not initialized by an admitted inert expression.",
        );
        continue;
      }

      initialized.add(name);
    }
  };

  for (const value of body) {
    const statement = astRecord(value);

    if (!statement) {
      diagnostics.push(
        managedDiagnostic(
          filename,
          "HES-CAPABILITY-EVALUATION",
          "The final module has an unknown top-level form.",
        ),
      );
      continue;
    }

    switch (statement.type) {
      case "EmptyStatement":
      case "ImportDeclaration":
      case "ExportAllDeclaration":
        break;
      case "FunctionDeclaration":
        if (!functionBindings.has(astIdentifierName(statement.id) ?? ""))
          report(statement, "A top-level function declaration could not be safely inspected.");

        break;
      case "VariableDeclaration":
        checkVariableDeclaration(statement);
        break;
      case "ExportNamedDeclaration":
        if (statement.source !== undefined && statement.source !== null) {
          break;
        }

        if (statement.declaration !== undefined && statement.declaration !== null) {
          const declaration = astRecord(statement.declaration);

          if (declaration?.type === "FunctionDeclaration") {
            if (!functionBindings.has(astIdentifierName(declaration.id) ?? ""))
              report(
                declaration,
                "An exported function declaration is not in the admitted ordinary-function form.",
              );
          } else if (declaration?.type === "VariableDeclaration")
            checkVariableDeclaration(declaration);
          else if (declaration)
            report(
              declaration,
              "An exported top-level declaration has an unsupported evaluation form.",
            );
          else report(statement, "An exported top-level declaration could not be inspected.");
        } else {
          for (const item of astArray(statement.specifiers) ?? []) {
            const specifier = astRecord(item);
            const local = astIdentifierName(specifier?.local);

            if (specifier?.exportKind === "type") continue;

            if (!local || !declared.has(local))
              report(
                specifier ?? statement,
                "A local export does not resolve to one captured top-level binding.",
              );
          }
        }

        break;
      case "ExportDefaultDeclaration": {
        const declaration = astRecord(statement.declaration);

        if (
          declaration?.type === "FunctionDeclaration" &&
          (astArray(declaration.decorators)?.length ?? 0) === 0
        )
          break;

        if (declaration && isInertInitializer(declaration, initialized)) break;
        report(statement, "The default export performs unsupported module-evaluation work.");
        break;
      }
      case "ExpressionStatement": {
        const expression = astRecord(statement.expression);

        if (
          expression?.type === "StringLiteral" ||
          (expression?.type === "Literal" && typeof expression.value === "string")
        )
          break;

        report(statement, "A top-level expression executes during module evaluation.");
        break;
      }
      default:
        report(
          statement,
          "Final module evaluation contains a call, construction, await, mutation, class, or unsupported statement.",
        );
        break;
    }
  }

  return Object.freeze(diagnostics);
}

function isInertInitializer(node: AstRecord, initialized: ReadonlySet<string>): boolean {
  switch (node.type) {
    case "StringLiteral":
    case "NumericLiteral":
    case "BooleanLiteral":
    case "NullLiteral":
    case "BigIntLiteral":
    case "RegExpLiteral":
      return true;
    case "Literal":
      return (
        node.regex !== undefined ||
        node.value === null ||
        typeof node.value === "string" ||
        typeof node.value === "number" ||
        typeof node.value === "boolean"
      );
    case "TemplateLiteral":
      return (
        (astArray(node.expressions)?.length ?? 0) === 0 &&
        (astArray(node.quasis) ?? []).every((item) => {
          const quasi = astRecord(item);
          const value = astRecord(quasi?.value);

          return typeof value?.cooked === "string";
        })
      );
    case "Identifier": {
      const name = astIdentifierName(node);

      return name !== undefined && initialized.has(name);
    }
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      return (astArray(node.decorators)?.length ?? 0) === 0;
    case "UnaryExpression": {
      if (
        node.operator !== "+" &&
        node.operator !== "-" &&
        node.operator !== "!" &&
        node.operator !== "~"
      )
        return false;

      const argument = astRecord(node.argument);

      return (
        argument !== undefined &&
        ["NumericLiteral", "BooleanLiteral", "NullLiteral", "Literal"].includes(
          String(argument.type),
        )
      );
    }
    case "ArrayExpression":
      return (astArray(node.elements) ?? []).every(
        (item) =>
          item === null ||
          item === undefined ||
          (astRecord(item)?.type !== "SpreadElement" &&
            astRecord(item) !== undefined &&
            isInertInitializer(astRecord(item)!, initialized)),
      );
    case "ObjectExpression":
      return (astArray(node.properties) ?? []).every((item) => {
        const property = astRecord(item);
        const keyNode = astRecord(property?.key);
        const key =
          astIdentifierName(keyNode) ?? astStringLiteral(keyNode) ?? astString(keyNode?.value);
        const value = astRecord(property?.value);

        return (
          property !== undefined &&
          (property.type === "Property" || property.type === "ObjectProperty") &&
          property.kind === "init" &&
          property.computed !== true &&
          property.method !== true &&
          key !== undefined &&
          key !== "__proto__" &&
          value !== undefined &&
          isInertInitializer(value, initialized)
        );
      });
    default:
      return false;
  }
}

function astRecord(value: unknown): AstRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as AstRecord)
    : undefined;
}

function astUnparenthesized(value: unknown): AstRecord | undefined {
  let node = astRecord(value);

  while (node?.type === "ParenthesizedExpression") node = astRecord(node.expression);

  return node;
}

function astArray(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function astString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function astSpan(node: AstRecord): SourceSpan {
  const start = typeof node.start === "number" ? node.start : 0;
  const end = typeof node.end === "number" ? node.end : start;

  return Object.freeze({ start, end });
}

function astIdentifierName(value: unknown): string | undefined {
  const node = astRecord(value);

  return node?.type === "Identifier" ? astString(node.name) : undefined;
}

function astStringLiteral(value: unknown): string | undefined {
  const node = astRecord(value);

  return node?.type === "Literal" ? astString(node.value) : undefined;
}

function walkAst(
  value: unknown,
  visit: (node: AstRecord) => void,
  seen = new WeakSet<object>(),
): void {
  if (Array.isArray(value)) {
    for (const item of value) walkAst(item, visit, seen);

    return;
  }

  const node = astRecord(value);

  if (!node || seen.has(node)) return;

  seen.add(node);

  if (typeof node.type === "string") visit(node);

  for (const [name, child] of Object.entries(node))
    if (name !== "loc" && name !== "comments" && name !== "tokens") walkAst(child, visit, seen);
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameBrowserResolutionSnapshot(
  left: BrowserCompilationResolutionSnapshot,
  right: BrowserCompilationResolutionSnapshot,
): boolean {
  return (
    left.mode === right.mode &&
    sameStrings(left.conditions, right.conditions) &&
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

      return other !== undefined && sameModuleResolutionEdgeV2Local(edge, other);
    }) &&
    left.generatedAliasOrigins.length === right.generatedAliasOrigins.length &&
    left.generatedAliasOrigins.every((origin, index) => {
      const other = right.generatedAliasOrigins[index];

      return other !== undefined && sameGeneratedAliasOrigin(origin, other);
    })
  );
}

function sameModuleResolutionEdgeV2Local(
  left: ModuleResolutionEdge,
  right: ModuleResolutionEdge,
): boolean {
  return sameModuleResolutionEdgeV2(left, right);
}

function sameGeneratedAliasOrigin(
  left: CapturedGeneratedAliasOrigin,
  right: CapturedGeneratedAliasOrigin,
): boolean {
  return (
    left.aliasSpecifier === right.aliasSpecifier &&
    left.issuerFilename === right.issuerFilename &&
    left.issuerSourceDigest === right.issuerSourceDigest &&
    left.requestSpecifier === right.requestSpecifier &&
    left.resolvedFilename === right.resolvedFilename &&
    left.resolvedDigest === right.resolvedDigest &&
    sameStrings(left.effectiveConditions, right.effectiveConditions) &&
    sameStrings(left.conditionPath, right.conditionPath) &&
    left.packageName === right.packageName &&
    left.packageSubpath === right.packageSubpath &&
    left.packageManifest === right.packageManifest &&
    left.packageManifestDigest === right.packageManifestDigest
  );
}

function uniqueResolvedPackageEdge(
  snapshot: BrowserCompilationResolutionSnapshot,
  from: string,
  specifier: string,
  packageSubpath: string,
): Extract<ModuleResolutionEdge, { readonly outcome: "resolved" }> | undefined {
  const edges = snapshot.edges.filter(
    (edge) => key(edge.from) === key(from) && edge.specifier === specifier,
  );

  if (edges.length !== 1) return undefined;

  const edge = edges[0];

  if (
    !edge ||
    edge.outcome !== "resolved" ||
    edge.provenance.packageName !== "hesperia" ||
    edge.provenance.packageSubpath !== packageSubpath ||
    !sameStrings(edge.provenance.conditions, snapshot.conditions) ||
    !sameStrings(edge.conditionPath, edge.provenance.conditionPath) ||
    !edge.conditionPath.includes("development") ||
    !edge.conditionPath.includes("import") ||
    !manifestForEdge(snapshot, edge) ||
    !sourceForEdge(snapshot, edge)
  )
    return undefined;

  return edge;
}

function generatedAliasEdgeMatches(
  snapshot: BrowserCompilationResolutionSnapshot,
  from: string,
  origin: CapturedGeneratedAliasOrigin,
): boolean {
  const edges = snapshot.edges.filter(
    (edge) => key(edge.from) === key(from) && edge.specifier === origin.aliasSpecifier,
  );

  if (edges.length !== 1) return false;

  const edge = edges[0];
  const path = edge?.provenance?.conditionPath;

  return (
    edge?.outcome === "resolved" &&
    edge.resolvedFilename === origin.resolvedFilename &&
    edge.resolvedDigest === origin.resolvedDigest &&
    edge.provenance !== undefined &&
    sameStrings(edge.provenance.conditions, snapshot.conditions) &&
    path !== undefined &&
    (path[0] === "generated-entry" || path[0] === "compiler-entry") &&
    path[1] === origin.aliasSpecifier &&
    edge.provenance.packageName === undefined &&
    edge.provenance.packageSubpath === undefined &&
    edge.provenance.packageManifest === undefined &&
    sourceForEdge(snapshot, edge) !== undefined
  );
}

function manifestForEdge(
  snapshot: BrowserCompilationResolutionSnapshot,
  edge: Extract<ModuleResolutionEdge, { readonly outcome: "resolved" }>,
): CapturedPackageManifest | undefined {
  const manifestPath = edge.provenance.packageManifest;

  if (!manifestPath) return undefined;

  const rows = snapshot.manifests.filter(
    (manifest) => key(manifest.filename) === key(manifestPath),
  );

  return rows.length === 1 && rows[0]?.exportsPresent && rows[0].packageName === "hesperia"
    ? rows[0]
    : undefined;
}

function sourceForEdge(
  snapshot: BrowserCompilationResolutionSnapshot,
  edge: Extract<ModuleResolutionEdge, { readonly outcome: "resolved" }>,
): CapturedModuleSource | undefined {
  const rows = snapshot.sources.filter(
    (source) =>
      key(source.filename) === key(edge.resolvedFilename) && source.digest === edge.resolvedDigest,
  );

  return rows.length === 1 ? rows[0] : undefined;
}

function filenameInsidePackage(filename: string, packageRoot: string): boolean {
  const displacement = relative(resolvePath(packageRoot), resolvePath(filename));

  return (
    displacement !== "" &&
    displacement !== ".." &&
    !displacement.startsWith(`..${sep}`) &&
    !isAbsolute(displacement)
  );
}

function findGeneratedBootstrapCall(
  program: AstRecord,
  expectedRequest: string,
  expectedRuntimeLocal: string,
): GeneratedBootstrapCall | undefined {
  const body = astArray(program.body) ?? [];
  const startDeclarations = body
    .map(astRecord)
    .filter((node): node is AstRecord => node?.type === "ExportNamedDeclaration")
    .map((node) => astRecord(node.declaration))
    .filter(
      (node): node is AstRecord =>
        node?.type === "FunctionDeclaration" && astIdentifierName(node.id) === "start",
    );

  if (startDeclarations.length !== 1) return undefined;
  const startBody = astRecord(startDeclarations[0]!.body);

  if (!startBody) return undefined;
  const calls: AstRecord[] = [];

  walkAst(startBody, (node) => {
    if (node.type !== "CallExpression") return;
    const callee = astRecord(node.callee);

    if (
      callee?.type !== "MemberExpression" ||
      callee.computed === true ||
      astIdentifierName(callee.object) !== expectedRuntimeLocal ||
      astIdentifierName(callee.property) !== "bootstrapDevelopmentApplication"
    )
      return;

    calls.push(node);
  });
  const runtimeExports = body.flatMap((item) => {
    const statement = astRecord(item);

    if (
      statement?.type !== "ExportNamedDeclaration" ||
      statement.source != null ||
      statement.declaration != null
    )
      return [];

    return (astArray(statement.specifiers) ?? []).flatMap((value) => {
      const specifier = astRecord(value);

      return specifier &&
        astIdentifierName(specifier.local) === expectedRuntimeLocal &&
        astIdentifierName(specifier.exported) === "Runtime" &&
        specifier.exportKind !== "type"
        ? [specifier]
        : [];
    });
  });

  if (
    calls.length !== 1 ||
    runtimeExports.length !== 1 ||
    hasNestedBindingName(startDeclarations[0], expectedRuntimeLocal) ||
    functionHasParameterName(startDeclarations[0], expectedRuntimeLocal)
  )
    return undefined;

  const call = calls[0]!;
  const span = astSpan(call);

  return {
    request: expectedRequest,
    localName: expectedRuntimeLocal,
    function: startDeclarations[0]!,
    body: startBody,
    call,
    span,
  };
}

function findGeneratedRuntimeNamespaceBinding(
  program: AstRecord,
  bootstrap: GeneratedBootstrapCall,
  expectedRequest: string,
  expectedRuntimeLocal: string,
): RuntimeNamespaceRequest | undefined {
  const body = astArray(program.body) ?? [];
  const runtimeImports: { local: string; request: string; span: SourceSpan }[] = [];

  for (const item of body) {
    const statement = astRecord(item);

    if (statement?.type !== "ImportDeclaration") continue;
    const request = astString(astRecord(statement.source)?.value);

    if (request !== expectedRequest || hasUnsupportedImportAttributes(statement)) continue;

    for (const value of astArray(statement.specifiers) ?? []) {
      const specifier = astRecord(value);
      const local = astIdentifierName(specifier?.local);

      if (
        specifier?.type === "ImportNamespaceSpecifier" &&
        local &&
        specifier.importKind !== "type"
      )
        runtimeImports.push({ request, local, span: astSpan(specifier) });
    }
  }

  const callArguments = astArray(bootstrap.call.arguments) ?? [];
  const developmentName = astIdentifierName(callArguments[2]);
  const developmentVariable = developmentName
    ? namedVariableDeclarator(bootstrap.body, developmentName)
    : undefined;
  const development = astRecord(developmentVariable?.variable.init);
  const consequent = astRecord(development?.consequent);
  const properties =
    consequent?.type === "ObjectExpression" ? (astArray(consequent.properties) ?? []) : [];
  const spreadInitial = properties.filter((value) => {
    const property = astRecord(value);

    return property?.type === "SpreadElement" && astIdentifierName(property.argument) === "initial";
  });
  const capabilityProperty = properties
    .map(astRecord)
    .find(
      (property) =>
        property &&
        (astIdentifierName(property.key) ?? astStringLiteral(property.key)) === "capabilities",
    );
  const capabilities = astRecord(capabilityProperty?.value);
  const capabilityProperties = astArray(capabilities?.properties) ?? [];
  const runtimeProperty = capabilityProperties
    .map(astRecord)
    .find(
      (property) =>
        property &&
        (astIdentifierName(property.key) ?? astStringLiteral(property.key)) === "runtime",
    );
  const capabilitySpreads = capabilityProperties
    .map(astRecord)
    .filter((property) => property?.type === "SpreadElement");
  const test = astRecord(development?.test);
  const alternate = astRecord(development?.alternate);
  const selectedCall = astRecord(bootstrap.call.callee);
  const matches = runtimeImports.filter((item) => item.local === expectedRuntimeLocal);

  if (
    matches.length !== 1 ||
    !developmentName ||
    hasTopLevelBinding(program, "JSON") ||
    hasTopLevelBinding(program, "Object") ||
    hasNestedBindingName(bootstrap.function, "JSON") ||
    hasNestedBindingName(bootstrap.function, "Object") ||
    !verifyGeneratedManagedInitializationStart(bootstrap.body, developmentName)
  )
    return undefined;

  if (
    callArguments.length !== 4 ||
    developmentVariable?.declaration.kind !== "const" ||
    development?.type !== "ConditionalExpression" ||
    expressionShape(test) !== '(initial.kind==="compatible")' ||
    spreadInitial.length !== 1 ||
    properties.length !== 2 ||
    capabilities?.type !== "ObjectExpression" ||
    capabilityProperties.length !== 2 ||
    capabilitySpreads.length !== 1 ||
    astIdentifierName(runtimeProperty?.value) !== expectedRuntimeLocal ||
    expressionShape(alternate) !== "initial" ||
    selectedCall?.type !== "MemberExpression" ||
    selectedCall.computed === true ||
    astIdentifierName(selectedCall.object) !== expectedRuntimeLocal ||
    astIdentifierName(selectedCall.property) !== "bootstrapDevelopmentApplication"
  )
    return undefined;

  const selected = matches[0]!;

  return Object.freeze({
    request: selected.request,
    span: selected.span,
  });
}

function unwrapManagedInitializationExpression(value: unknown): AstRecord | undefined {
  let current = astRecord(value);

  while (
    current &&
    [
      "TSAsExpression",
      "TSTypeAssertion",
      "TSSatisfiesExpression",
      "ParenthesizedExpression",
    ].includes(String(current.type))
  )
    current = astRecord(current.expression);

  return current;
}

function verifyGeneratedManagedInitializationStart(
  startBody: AstRecord,
  developmentName: string,
): boolean {
  const statements = directStatements(startBody);
  const initial = namedVariableDeclarator(startBody, "initial");
  const styles = namedVariableDeclarator(startBody, "styles");
  const development = namedVariableDeclarator(startBody, developmentName);
  const initialValue = unwrapManagedInitializationExpression(initial?.variable.init);
  const initialArguments = astArray(initialValue?.arguments) ?? [];

  if (
    !statements ||
    !initial ||
    !styles ||
    !development ||
    unwrapManagedInitializationExpression(
      declarationInitializer(initial.declaration, "initial"),
    ) !== initialValue ||
    initialValue?.type !== "CallExpression" ||
    expressionShape(initialValue.callee) !== "JSON.parse" ||
    initialArguments.length !== 1 ||
    expressionShape(initialArguments[0]) !==
      'requiredMeta("hesperia-development-initialization").content'
  )
    return false;

  const rawCapabilitiesTest = 'Object.hasOwn(initial,"capabilities")';
  const rawCapabilitiesGuards = statements.filter(
    (statement) =>
      statement.type === "IfStatement" && expressionShape(statement.test) === rawCapabilitiesTest,
  );

  if (
    rawCapabilitiesGuards.length !== 1 ||
    !directThrowInIf(rawCapabilitiesGuards[0]!, rawCapabilitiesTest)
  )
    return false;

  const attemptGuards = statements.filter((statement) => {
    if (statement.type !== "IfStatement") return false;
    const test = astRecord(statement.test);
    const bakedAttempt = astStringLiteral(test?.right);
    const testShape = expressionShape(test);

    return (
      test?.type === "BinaryExpression" &&
      test.operator === "!==" &&
      expressionShape(test.left) === "initial.initialAssetAttemptId" &&
      typeof bakedAttempt === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(bakedAttempt) &&
      testShape !== undefined &&
      directThrowInIf(statement, testShape)
    );
  });

  if (attemptGuards.length !== 1) return false;

  const initialIndex = statements.indexOf(initial.declaration);
  const rawCapabilitiesIndex = statements.indexOf(rawCapabilitiesGuards[0]!);
  const attemptIndex = statements.indexOf(attemptGuards[0]!);
  const stylesIndex = statements.indexOf(styles.declaration);
  const developmentIndex = statements.indexOf(development.declaration);
  const styleInitializer =
    stylesIndex >= 0 ? declarationInitializer(statements[stylesIndex]!, "styles") : undefined;

  return (
    initial.declaration.kind === "const" &&
    styles.declaration.kind === "const" &&
    development.declaration.kind === "const" &&
    (expressionShape(styleInitializer) === "initialStyles" ||
      expressionShape(styleInitializer) === "undefined") &&
    initialIndex >= 0 &&
    rawCapabilitiesIndex === initialIndex + 1 &&
    attemptIndex === rawCapabilitiesIndex + 1 &&
    stylesIndex === attemptIndex + 1 &&
    developmentIndex === stylesIndex + 1
  );
}

function findPhysicalRuntimeEntryShape(program: AstRecord): PhysicalRuntimeEntryShape | undefined {
  const body = astArray(program.body);

  if (!body) return undefined;

  const bootstrapExports: {
    readonly request: string;
    readonly imported: string;
    readonly exported: string;
    readonly span: SourceSpan;
  }[] = [];

  for (const item of body) {
    const statement = astRecord(item);

    if (
      statement?.type !== "ExportNamedDeclaration" ||
      statement.exportKind === "type" ||
      statement.declaration != null ||
      hasUnsupportedImportAttributes(statement)
    )
      continue;

    const request = astString(astRecord(statement.source)?.value);

    if (!request) continue;

    for (const value of astArray(statement.specifiers) ?? []) {
      const specifier = astRecord(value);

      if (!specifier || specifier.exportKind === "type") continue;
      const imported = astIdentifierName(specifier.local) ?? astStringLiteral(specifier.local);
      const exported =
        astIdentifierName(specifier.exported) ?? astStringLiteral(specifier.exported);

      if (imported === "bootstrapDevelopmentApplication" && exported === imported)
        bootstrapExports.push({ request, imported, exported, span: astSpan(statement) });
    }
  }

  const request = bootstrapExports[0]?.request;

  if (
    bootstrapExports.length !== 1 ||
    (request !== "./application.ts" && request !== "./application.js")
  )
    return undefined;

  const bootstrapExport = bootstrapExports[0]!;

  return Object.freeze({
    bootstrapRequest: request,
    bootstrapSpan: bootstrapExport.span,
  });
}

function findGeneratedPhysicalRuntimeImport(
  program: AstRecord,
  physicalFilename: string,
  snapshot: BrowserCompilationResolutionSnapshot,
  startupFilename: string,
  physicalDigest: string,
): StartupPhysicalRuntimeImport | undefined {
  const candidates: StartupPhysicalRuntimeImport[] = [];
  const runtimeImports: { readonly request: string; readonly local: string }[] = [];

  for (const item of astArray(program.body) ?? []) {
    const statement = astRecord(item);

    if (statement?.type !== "ImportDeclaration" || hasUnsupportedImportAttributes(statement))
      continue;

    const request = astString(astRecord(statement.source)?.value);

    if (!request) continue;

    const specifiers = astArray(statement.specifiers) ?? [];
    const runtime = specifiers.flatMap((value) => {
      const specifier = astRecord(value);
      const local = astIdentifierName(specifier?.local);

      return specifier?.type === "ImportNamespaceSpecifier" &&
        local &&
        specifier.importKind !== "type"
        ? [local]
        : [];
    });

    runtimeImports.push(...runtime.map((local) => ({ request, local })));
    if (runtime.length !== 1 || specifiers.length !== 1) continue;

    const edges = snapshot.edges.filter(
      (edge) => key(edge.from) === key(startupFilename) && edge.specifier === request,
    );

    if (
      edges.length !== 1 ||
      edges[0]?.outcome !== "resolved" ||
      key(edges[0].resolvedFilename) !== key(physicalFilename) ||
      edges[0].resolvedDigest !== physicalDigest
    )
      continue;

    candidates.push({
      request,
      runtimeLocal: runtime[0]!,
      span: astSpan(statement),
    });
  }

  // The generated module has a distinct Compiler import as well as the public Runtime.
  const internal = "hesperia/internal/compiler-runtime";
  const origins = snapshot.generatedAliasOrigins.filter(
    (row) => key(row.issuerFilename) === key(startupFilename) && row.requestSpecifier === internal,
  );
  const origin = origins.length === 1 ? origins[0] : undefined;
  const internalEdge = uniqueResolvedPackageEdge(
    snapshot,
    startupFilename,
    internal,
    "./internal/compiler-runtime",
  );
  const entry = uniqueResolvedPackageEdge(
    snapshot,
    startupFilename,
    "hesperia/runtime",
    "./runtime",
  );
  const issuer = snapshot.sources.filter((row) => key(row.filename) === key(startupFilename));

  if (
    !origin ||
    !internalEdge ||
    !entry ||
    issuer.length !== 1 ||
    issuer[0]?.digest !== origin.issuerSourceDigest ||
    origin.packageName !== "hesperia" ||
    origin.packageSubpath !== "./internal/compiler-runtime" ||
    origin.packageManifest !== entry.provenance.packageManifest ||
    origin.packageManifest !== internalEdge.provenance.packageManifest ||
    origin.packageManifestDigest !== manifestForEdge(snapshot, entry)?.digest ||
    origin.resolvedFilename !== internalEdge.resolvedFilename ||
    origin.resolvedDigest !== internalEdge.resolvedDigest ||
    !sameStrings(origin.effectiveConditions, snapshot.conditions) ||
    !sameStrings(origin.conditionPath, internalEdge.conditionPath) ||
    internalEdge.conditionPath[0] === "override" ||
    !/^hesperia:compiler-runtime:project:[0-9a-f]{16}$/u.test(origin.aliasSpecifier) ||
    !generatedAliasEdgeMatches(snapshot, startupFilename, origin) ||
    runtimeImports.length !== 2 ||
    runtimeImports.filter((item) => item.request === origin.aliasSpecifier).length !== 1 ||
    runtimeImports.filter((item) => item.request === "hesperia/runtime").length !== 1 ||
    candidates.length !== 1 ||
    candidates[0]?.request !== "hesperia/runtime"
  )
    return undefined;

  return candidates[0];
}

function objectPropertyKeys(object: AstRecord): readonly string[] | undefined {
  if (object.type !== "ObjectExpression") return undefined;
  const keys: string[] = [];

  for (const item of astArray(object.properties) ?? []) {
    const property = astRecord(item);
    const key = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

    if (
      !property ||
      (property.type !== "Property" && property.type !== "ObjectProperty") ||
      typeof key !== "string" ||
      property.computed === true ||
      property.method === true ||
      (property.kind !== undefined && property.kind !== "init")
    )
      return undefined;

    keys.push(key);
  }

  return new Set(keys).size === keys.length ? Object.freeze(keys) : undefined;
}

function uniqueObjectProperty(object: AstRecord, wanted: string): unknown | undefined {
  if (!objectPropertyKeys(object)) return undefined;

  const values = (astArray(object.properties) ?? []).flatMap((item) => {
    const property = astRecord(item);
    const key = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

    return key === wanted && property ? [property.value] : [];
  });

  return values.length === 1 ? values[0] : undefined;
}

interface ManagedBootstrapOwner {
  readonly source: CapturedModuleSource;
  readonly fn: AstRecord;
  readonly program: AstRecord;
}

const developmentDefinitionsRequest = "#hesperia-development-definitions";
const developmentDefinitionsImport = "importDevelopmentDefinitions";

/** @internal Check the exact issuer and browser package selection retained by the source map. */
export function matchesMappedDevelopmentDefinitionsEdge(
  issuer: string,
  packageSelection: Pick<
    RuntimePackageSelection,
    "packageManifest" | "packageManifestDigest" | "effectiveConditions"
  >,
  mapped: RuntimeSourceIdentity,
): boolean {
  const edges = mapped.incomingEdges.filter(
    (edge) => key(edge.from) === key(issuer) && edge.specifier === developmentDefinitionsRequest,
  );
  const edge = edges[0];

  if (edges.length !== 1 || edge?.outcome !== "resolved") return false;

  const scope = edge.packageImportScope;
  const provenance = edge.provenance;
  const extension = issuer.endsWith(".js") ? "js" : "ts";
  const expectedLeaf = resolvePath(dirname(issuer), "development-definitions.browser." + extension);
  const conditionPath = [developmentDefinitionsRequest, "development", "browser"];

  return (
    key(mapped.filename) === key(expectedLeaf) &&
    edge.resolvedFilename === mapped.filename &&
    edge.resolvedDigest === mapped.digest &&
    provenance.packageName === "hesperia" &&
    provenance.packageSubpath === undefined &&
    provenance.packageImport === developmentDefinitionsRequest &&
    provenance.packageManifest === packageSelection.packageManifest &&
    sameStrings(provenance.conditions, packageSelection.effectiveConditions) &&
    sameStrings(provenance.conditionPath, conditionPath) &&
    sameStrings(edge.conditionPath, conditionPath) &&
    scope?.kind === "walked" &&
    scope.issuer.canonical === edge.from &&
    scope.terminal.kind === "manifest" &&
    scope.terminal.path.canonical === packageSelection.packageManifest &&
    scope.terminal.digest === packageSelection.packageManifestDigest &&
    scope.selection.kind === "target" &&
    scope.selection.key === developmentDefinitionsRequest &&
    sameStrings(scope.selection.conditionPath, conditionPath) &&
    scope.selection.targetPath?.canonical === mapped.filename
  );
}

function verifyManagedDefinitionsImport(
  source: CapturedModuleSource,
  site: ManagedSourceSite,
): boolean {
  const { program, diagnostics } = parseManagedProgram(source.filename, source.source);
  const body = astArray(program.body) ?? [];
  const emitted = source.filename.endsWith(".js");
  const statement = astRecord(body[emitted ? 1 : 0]);
  const fn = astRecord(statement?.declaration);
  const parameters = astArray(fn?.params);
  const statements = directStatements(fn?.body);
  const returnedImport = astRecord(statements?.[0]?.argument);

  return (
    diagnostics.length === 0 &&
    body.length === (emitted ? 2 : 1) &&
    statement?.type === "ExportNamedDeclaration" &&
    fn?.type === "FunctionDeclaration" &&
    fn.async !== true &&
    fn.generator !== true &&
    astIdentifierName(fn.id) === developmentDefinitionsImport &&
    parameters?.length === 1 &&
    astIdentifierName(parameters[0]) === "definitionsURL" &&
    statements?.length === 1 &&
    statements[0]?.type === "ReturnStatement" &&
    returnedImport?.type === "ImportExpression" &&
    returnedImport.options == null &&
    astSpan(returnedImport).start === site.span.start &&
    astSpan(returnedImport).end === site.span.end &&
    verifiedLoaderArgument(source, program, astRecord(returnedImport.source))
  );
}

function findManagedSourceSite(
  snapshot: BrowserCompilationResolutionSnapshot,
  bootstrapEdge: Extract<ModuleResolutionEdge, { readonly outcome: "resolved" }>,
  runtimeEdge: Extract<ModuleResolutionEdge, { readonly outcome: "resolved" }>,
  manifest: CapturedPackageManifest,
): ManagedSourceSite | undefined {
  const sourceByPath = new Map(snapshot.sources.map((source) => [key(source.filename), source]));
  const dependencies = new Map<string, string[]>();

  for (const edge of snapshot.edges) {
    if (edge.outcome !== "resolved") continue;

    const target = key(edge.resolvedFilename);

    if (!sourceByPath.has(target)) continue;

    const origin = key(edge.from);
    const targets = dependencies.get(origin);

    if (targets) targets.push(target);
    else dependencies.set(origin, [target]);
  }

  const closure = (entry: string): Set<string> => {
    const seen = new Set([key(entry)]);

    for (const identity of seen)
      for (const target of dependencies.get(identity) ?? []) seen.add(target);

    return seen;
  };
  const bootstrapClosure = closure(bootstrapEdge.resolvedFilename);
  const runtimeClosure = closure(runtimeEdge.resolvedFilename);
  const bootstrapOwners: ManagedBootstrapOwner[] = [];
  const sites: ManagedSourceSite[] = [];

  const readBootstrapModule = (identity: string) => {
    const source = sourceByPath.get(identity);

    if (!source) return undefined;
    const parsed = parseManagedProgram(source.filename, source.source);

    if (parsed.diagnostics.length > 0) return undefined;

    for (const fn of namedFunctionDeclarations(parsed.program, "bootstrapDevelopmentApplication"))
      bootstrapOwners.push({ source, fn, program: parsed.program });

    return { source, program: parsed.program };
  };

  for (const identity of bootstrapClosure) {
    if (!runtimeClosure.has(identity)) continue;

    const entry = readBootstrapModule(identity);

    if (!entry) return undefined;
    const { source, program } = entry;

    walkAst(program, (node) => {
      if (node.type !== "ImportExpression") return;
      if (astString(astRecord(node.source)?.value) !== undefined) return;
      const span = astSpan(node);
      const sourceExpression = astRecord(node.source);

      if (!sourceExpression) return;
      const sourceExpressionSpan = astSpan(sourceExpression);
      const text = source.source.slice(span.start, span.end);

      if (text)
        sites.push({
          filename: source.filename,
          digest: source.digest,
          span,
          sourceExpressionSpan,
          text,
        });
    });
  }

  if (sites.length !== 1) return undefined;

  for (const identity of bootstrapClosure)
    if (!runtimeClosure.has(identity) && !readBootstrapModule(identity)) return undefined;

  if (bootstrapOwners.length !== 1) return undefined;

  const site = sites[0]!;
  const owner = bootstrapOwners[0]!;
  const loader = sourceByPath.get(key(site.filename));
  const incomingEdges = snapshot.edges.filter(
    (edge) =>
      key(edge.from) === key(owner.source.filename) &&
      edge.specifier === developmentDefinitionsRequest,
  );

  if (
    !loader ||
    !matchesMappedDevelopmentDefinitionsEdge(
      owner.source.filename,
      {
        packageManifest: manifest.filename,
        packageManifestDigest: manifest.digest,
        effectiveConditions: snapshot.conditions,
      },
      { filename: loader.filename, digest: loader.digest, incomingEdges },
    ) ||
    !verifyManagedDefinitionsImport(loader, site)
  )
    return undefined;

  return verifyManagedOperationFlow(snapshot, sourceByPath, owner, bootstrapEdge)
    ? Object.freeze(site)
    : undefined;
}

function expressionShape(value: unknown): string | undefined {
  const node = astUnparenthesized(value);

  if (!node) return undefined;

  switch (node.type) {
    case "Identifier":
      return astIdentifierName(node);
    case "Literal":
      return node.value === null ||
        typeof node.value === "string" ||
        typeof node.value === "boolean" ||
        (typeof node.value === "number" && Number.isFinite(node.value))
        ? JSON.stringify(node.value)
        : undefined;
    case "StringLiteral":
      return typeof node.value === "string" ? JSON.stringify(node.value) : undefined;
    case "NumericLiteral":
    case "BooleanLiteral":
      return typeof node.value === "string" ||
        typeof node.value === "number" ||
        typeof node.value === "boolean"
        ? String(node.value)
        : undefined;
    case "NullLiteral":
      return "null";
    case "MemberExpression": {
      const object = expressionShape(node.object);
      const property =
        node.computed === true
          ? expressionShape(node.property)
          : (astIdentifierName(node.property) ?? astStringLiteral(node.property));

      return object !== undefined && property !== undefined
        ? node.computed === true
          ? `${object}[${property}]`
          : `${object}.${property}`
        : undefined;
    }
    case "CallExpression": {
      const callee = expressionShape(node.callee);
      const args = astArray(node.arguments) ?? [];

      if (
        callee === undefined ||
        args.some((argument) => astRecord(argument)?.type === "SpreadElement")
      )
        return undefined;

      const shapes = args.map(expressionShape);

      return shapes.some((shape) => shape === undefined)
        ? undefined
        : `${callee}(${shapes.join(",")})`;
    }
    case "NewExpression": {
      const callee = expressionShape(node.callee);
      const args = astArray(node.arguments) ?? [];

      if (
        callee === undefined ||
        args.some((argument) => astRecord(argument)?.type === "SpreadElement")
      )
        return undefined;

      const shapes = args.map(expressionShape);

      return shapes.some((shape) => shape === undefined)
        ? undefined
        : `new ${callee}(${shapes.join(",")})`;
    }
    case "UnaryExpression": {
      const argument = expressionShape(node.argument);

      return typeof node.operator === "string" && argument !== undefined
        ? `${node.operator}${node.operator === "typeof" ? " " : ""}${argument}`
        : undefined;
    }
    case "BinaryExpression":
    case "LogicalExpression": {
      const left = expressionShape(node.left);
      const right = expressionShape(node.right);

      return typeof node.operator === "string" && left !== undefined && right !== undefined
        ? `(${left}${node.operator}${right})`
        : undefined;
    }
    case "AwaitExpression": {
      const argument = expressionShape(node.argument);

      return argument === undefined ? undefined : `await ${argument}`;
    }
    case "SequenceExpression": {
      const expressions = (astArray(node.expressions) ?? []).map(expressionShape);

      return expressions.length === 0 || expressions.some((shape) => shape === undefined)
        ? undefined
        : `(${expressions.join(",")})`;
    }
    default:
      return undefined;
  }
}

function logicalTerms(value: unknown, operator: "&&" | "||"): readonly string[] | undefined {
  const node = astUnparenthesized(value);

  if (!node) return undefined;

  if (node.type === "LogicalExpression" && node.operator === operator) {
    const left = logicalTerms(node.left, operator);
    const right = logicalTerms(node.right, operator);

    return left && right ? Object.freeze([...left, ...right]) : undefined;
  }

  const shape = expressionShape(node);

  return shape === undefined ? undefined : Object.freeze([shape]);
}

function functionLike(value: unknown): AstRecord | undefined {
  const node = astRecord(value);

  return node &&
    [
      "FunctionDeclaration",
      "FunctionExpression",
      "ArrowFunctionExpression",
      "ObjectMethod",
    ].includes(String(node.type))
    ? node
    : undefined;
}

function isSynchronousFunction(value: unknown): boolean {
  const node = functionLike(value);

  return node !== undefined && node.async !== true && node.generator !== true;
}

function functionBodyExpression(value: unknown): unknown | undefined {
  const node = functionLike(value);

  if (!node) return undefined;
  const body = astRecord(node.body);

  if (!body) return undefined;
  if (body.type !== "BlockStatement") return body;
  const statements = astArray(body.body) ?? [];

  if (statements.length !== 1) return undefined;
  const statement = astRecord(statements[0]);

  return statement?.type === "ReturnStatement" ? statement.argument : undefined;
}

function namedFunctionDeclarations(program: AstRecord, name: string): readonly AstRecord[] {
  const found: AstRecord[] = [];

  for (const value of astArray(program.body) ?? []) {
    const statement = astRecord(value);
    const direct = statement?.type === "FunctionDeclaration" ? statement : undefined;
    const exported =
      statement?.type === "ExportNamedDeclaration" ? astRecord(statement.declaration) : undefined;

    for (const node of [direct, exported])
      if (node?.type === "FunctionDeclaration" && astIdentifierName(node.id) === name)
        found.push(node);
  }

  return Object.freeze(found);
}

function namedVariableFunction(
  scope: AstRecord,
  name: string,
):
  | {
      readonly declaration: AstRecord;
      readonly variable: AstRecord;
      readonly function: AstRecord;
    }
  | undefined {
  const found: { declaration: AstRecord; variable: AstRecord; function: AstRecord }[] = [];

  walkAst(scope, (node) => {
    if (node.type !== "VariableDeclaration") return;

    for (const value of astArray(node.declarations) ?? []) {
      const variable = astRecord(value);

      if (astIdentifierName(variable?.id) !== name) continue;
      const functionNode = functionLike(variable?.init);

      if (functionNode)
        found.push({ declaration: node, variable: variable!, function: functionNode });
    }
  });

  return found.length === 1 && found[0]?.declaration.kind === "const" ? found[0] : undefined;
}

function namedVariableDeclarator(
  scope: AstRecord,
  name: string,
):
  | {
      readonly declaration: AstRecord;
      readonly variable: AstRecord;
    }
  | undefined {
  const found: { declaration: AstRecord; variable: AstRecord }[] = [];

  walkAst(scope, (node) => {
    if (node.type !== "VariableDeclaration") return;

    for (const value of astArray(node.declarations) ?? []) {
      const variable = astRecord(value);

      if (astIdentifierName(variable?.id) === name && variable)
        found.push({ declaration: node, variable });
    }
  });
  return found.length === 1 ? found[0] : undefined;
}

function objectFunctionMember(object: AstRecord, name: string): AstRecord | undefined {
  const matches: AstRecord[] = [];

  for (const value of astArray(object.properties) ?? []) {
    const property = astRecord(value);
    const propertyName =
      property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

    if (propertyName !== name) continue;
    const candidate =
      property?.type === "ObjectMethod"
        ? property
        : property?.type === "Property" || property?.type === "ObjectProperty"
          ? functionLike(property.value)
          : undefined;

    if (candidate) matches.push(candidate);
  }

  return matches.length === 1 ? matches[0] : undefined;
}

function directStatements(value: unknown): readonly AstRecord[] | undefined {
  const node = astRecord(value);

  if (node?.type !== "BlockStatement") return undefined;
  const statements = astArray(node.body)?.map(astRecord);

  return statements && statements.every((item): item is AstRecord => item !== undefined)
    ? Object.freeze(statements)
    : undefined;
}

function directThrowInIf(statement: AstRecord, expectedTest: string): boolean {
  if (
    statement.type !== "IfStatement" ||
    expressionShape(statement.test) !== expectedTest ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return false;

  const consequent = astRecord(statement.consequent);
  const statements =
    consequent?.type === "BlockStatement"
      ? (astArray(consequent.body) ?? []).map(astRecord)
      : [consequent];

  return statements.length === 1 && statements[0]?.type === "ThrowStatement";
}

function hasReturnOrThrow(statement: AstRecord): boolean {
  const consequent = astRecord(statement.consequent);

  if (!consequent) return false;
  const statements =
    consequent.type === "BlockStatement"
      ? (astArray(consequent.body) ?? []).map(astRecord)
      : [consequent];

  return statements.some(
    (item) => item?.type === "ReturnStatement" || item?.type === "ThrowStatement",
  );
}

function findCapturedImport(
  snapshot: BrowserCompilationResolutionSnapshot,
  sourceByPath: ReadonlyMap<string, CapturedModuleSource>,
  importerFilename: string,
  importedName: string,
  packageRoot: string,
): { readonly localName: string; readonly source: CapturedModuleSource } | undefined {
  const importer = sourceByPath.get(key(importerFilename));

  if (!importer || !filenameInsidePackage(importer.filename, packageRoot)) return undefined;
  const parsed = parseManagedProgram(importer.filename, importer.source);

  if (parsed.diagnostics.length > 0) return undefined;
  const candidates: { localName: string; source: CapturedModuleSource }[] = [];

  for (const value of astArray(parsed.program.body) ?? []) {
    const statement = astRecord(value);

    if (
      statement?.type !== "ImportDeclaration" ||
      statement.importKind === "type" ||
      hasUnsupportedImportAttributes(statement)
    )
      continue;

    const request = astString(astRecord(statement.source)?.value);

    if (!request) continue;

    const named = (astArray(statement.specifiers) ?? []).flatMap((specifierValue) => {
      const specifier = astRecord(specifierValue);
      const imported =
        astIdentifierName(specifier?.imported) ?? astStringLiteral(specifier?.imported);
      const localName = astIdentifierName(specifier?.local);

      return specifier?.type === "ImportSpecifier" &&
        imported === importedName &&
        localName &&
        specifier.importKind !== "type"
        ? [localName]
        : [];
    });

    if (named.length !== 1) continue;

    const routing =
      importedName === "reserveNavigation"
        ? "navigation-api"
        : importedName === "installHistoryTracking"
          ? "history"
          : importedName === "createFilesystemRouter"
            ? "filesystem"
            : undefined;
    const extension = importer.filename.endsWith(".js") ? "js" : "ts";
    const runtime =
      importedName === "readResolvedGeneratedAssets"
        ? "generated-assets"
        : importedName === "generatedAssetURL"
          ? "generated-deployment"
          : importedName === "createRuntimeRoot"
            ? "dom"
            : importedName === "readOwnerCleanupDisposition"
              ? "owner"
              : importedName.startsWith("decodeDevelopment")
                ? "update-protocol"
                : "development-retention";
    const expected = routing ? `../routing/${routing}.${extension}` : `./${runtime}.${extension}`;
    const edges = snapshot.edges.filter(
      (edge) => key(edge.from) === key(importer.filename) && edge.specifier === request,
    );

    if (
      edges.length !== 1 ||
      edges[0]?.outcome !== "resolved" ||
      request !== expected ||
      key(edges[0].resolvedFilename) !== key(resolvePath(dirname(importer.filename), request)) ||
      edges[0].provenance.conditionPath.length !== 0 ||
      edges[0].provenance.packageName !== undefined ||
      edges[0].provenance.packageSubpath !== undefined ||
      edges[0].provenance.packageManifest !== undefined ||
      edges[0].conditionPath.length !== 0 ||
      !sameStrings(edges[0].provenance.conditions, snapshot.conditions)
    )
      continue;

    const selected = sourceForEdge(snapshot, edges[0]);

    const scope = routing ? resolvePath(packageRoot, "../routing") : packageRoot;

    if (selected && filenameInsidePackage(selected.filename, scope))
      candidates.push({ localName: named[0]!, source: selected });
  }

  return candidates.length === 1 ? Object.freeze(candidates[0]!) : undefined;
}

function functionParameterName(value: unknown, index: number): string | undefined {
  const node = functionLike(value);
  let parameter = astRecord((astArray(node?.params) ?? [])[index]);

  while (
    parameter &&
    ["AssignmentPattern", "RestElement", "TSParameterProperty"].includes(String(parameter.type))
  )
    parameter = astRecord(parameter.left ?? parameter.argument ?? parameter.parameter);

  return astIdentifierName(parameter);
}

function unwrapTypeScriptNonNull(value: unknown): AstRecord | undefined {
  let node = astRecord(value);

  while (node?.type === "TSNonNullExpression") node = astRecord(node.expression);
  return node;
}

function functionHasParameterName(value: unknown, wanted: string): boolean {
  const node = functionLike(value);

  return (astArray(node?.params) ?? []).some(
    (parameter) => astIdentifierName(parameter) === wanted,
  );
}

function containsCallNamed(value: unknown, name: string): boolean {
  let found = false;

  walkAst(value, (node) => {
    if (
      (node.type === "CallExpression" || node.type === "NewExpression") &&
      astIdentifierName(node.callee) === name
    )
      found = true;
  });
  return found;
}

function callExpressionsNamed(value: unknown, name: string): readonly AstRecord[] {
  const matches: AstRecord[] = [];

  walkAst(value, (node) => {
    if (node.type === "CallExpression" && astIdentifierName(node.callee) === name)
      matches.push(node);
  });

  return Object.freeze(matches);
}

function hasAwaitOutsideNestedFunctions(value: unknown, isRoot = true): boolean {
  if (Array.isArray(value))
    return value.some((item) => hasAwaitOutsideNestedFunctions(item, isRoot));

  const node = astRecord(value);

  if (!node) return false;
  if (node.type === "AwaitExpression") return true;

  if (
    !isRoot &&
    [
      "FunctionDeclaration",
      "FunctionExpression",
      "ArrowFunctionExpression",
      "ObjectMethod",
    ].includes(String(node.type))
  )
    return false;

  return Object.entries(node).some(
    ([name, child]) =>
      name !== "loc" &&
      name !== "comments" &&
      name !== "tokens" &&
      hasAwaitOutsideNestedFunctions(child, false),
  );
}

function ifWithTerms(
  statements: readonly AstRecord[],
  operator: "&&" | "||",
  expectedTerms: readonly string[],
  before: number,
): number | undefined {
  for (let index = 0; index < before; index++) {
    const statement = statements[index];

    if (statement?.type !== "IfStatement" || !hasReturnOrThrow(statement)) continue;
    const terms = logicalTerms(statement.test, operator);

    if (terms && sameStrings([...terms].sort(), [...expectedTerms].sort())) return index;
  }

  return undefined;
}

function ifWithExactTest(
  statements: readonly AstRecord[],
  test: string,
  before: number,
): number | undefined {
  for (let index = 0; index < before; index++) {
    const statement = statements[index];

    if (
      statement?.type === "IfStatement" &&
      expressionShape(statement.test) === test &&
      hasReturnOrThrow(statement)
    )
      return index;
  }

  return undefined;
}

function logicalNodes(value: unknown, operator: "&&" | "||"): readonly AstRecord[] | undefined {
  const node = astRecord(value);

  if (!node) return undefined;
  if (node.type !== "LogicalExpression" || node.operator !== operator) return Object.freeze([node]);

  const left = logicalNodes(node.left, operator);
  const right = logicalNodes(node.right, operator);

  return left && right ? Object.freeze([...left, ...right]) : undefined;
}

function statementBodyNodes(value: unknown): readonly AstRecord[] | undefined {
  const body = astRecord(value);

  if (body?.type !== "BlockStatement") return body ? Object.freeze([body]) : undefined;
  const statements = astArray(body.body)?.map(astRecord);

  return statements && statements.every((item): item is AstRecord => item !== undefined)
    ? Object.freeze(statements)
    : undefined;
}

function ifConsequentNodes(statement: AstRecord): readonly AstRecord[] | undefined {
  return statement.type === "IfStatement" ? statementBodyNodes(statement.consequent) : undefined;
}

function guardedReturnUndefined(statement: AstRecord, test: string): boolean {
  if (
    statement.type !== "IfStatement" ||
    expressionShape(statement.test) !== test ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return false;

  const body = ifConsequentNodes(statement);
  const returned = astRecord(body?.[0]);

  return (
    body?.length === 1 &&
    returned?.type === "ReturnStatement" &&
    astIdentifierName(returned.argument) === "undefined"
  );
}

function guardedReturnUndefinedTerms(
  statement: AstRecord,
  operator: "&&" | "||",
  expectedTerms: readonly string[],
): boolean {
  if (
    statement.type !== "IfStatement" ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return false;

  const terms = logicalTerms(statement.test, operator);
  const body = ifConsequentNodes(statement);
  const returned = astRecord(body?.[0]);

  return (
    terms !== undefined &&
    sameStrings([...terms].sort(), [...expectedTerms].sort()) &&
    body?.length === 1 &&
    returned?.type === "ReturnStatement" &&
    astIdentifierName(returned.argument) === "undefined"
  );
}

function guardedThrowRenderFaultTerms(
  statement: AstRecord,
  operator: "&&" | "||",
  expectedTerms: readonly string[],
): boolean {
  if (
    statement.type !== "IfStatement" ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return false;

  const terms = logicalTerms(statement.test, operator);
  const body = ifConsequentNodes(statement);
  const thrown = astRecord(body?.[0]);
  const error = astRecord(thrown?.argument);

  return (
    terms !== undefined &&
    sameStrings([...terms].sort(), [...expectedTerms].sort()) &&
    body?.length === 1 &&
    thrown?.type === "ThrowStatement" &&
    error?.type === "NewExpression" &&
    astIdentifierName(error.callee) === "RenderFault"
  );
}

function guardedThrowRenderFault(statement: AstRecord, test: string): boolean {
  if (
    statement.type !== "IfStatement" ||
    expressionShape(statement.test) !== test ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return false;

  const body = ifConsequentNodes(statement);
  const thrown = astRecord(body?.[0]);
  const error = astRecord(thrown?.argument);

  return (
    body?.length === 1 &&
    thrown?.type === "ThrowStatement" &&
    error?.type === "NewExpression" &&
    astIdentifierName(error.callee) === "RenderFault"
  );
}

function ifThrowsRenderFault(statement: AstRecord): boolean {
  if (
    statement.type !== "IfStatement" ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return false;

  const body = ifConsequentNodes(statement);
  const thrown = astRecord(body?.[0]);
  const error = astRecord(thrown?.argument);

  return (
    body?.length === 1 &&
    thrown?.type === "ThrowStatement" &&
    error?.type === "NewExpression" &&
    astIdentifierName(error.callee) === "RenderFault"
  );
}

function declarationInitializer(statement: AstRecord, name: string): AstRecord | undefined {
  if (statement.type !== "VariableDeclaration" || statement.kind !== "const") return undefined;
  const declarations = astArray(statement.declarations) ?? [];

  if (declarations.length !== 1) return undefined;
  const declaration = astRecord(declarations[0]);

  return astIdentifierName(declaration?.id) === name ? astRecord(declaration?.init) : undefined;
}

function newExpressionHasArguments(
  value: unknown,
  callee: string,
  expectedArguments: readonly string[],
): boolean {
  const expression = astRecord(value);

  if (expression?.type !== "NewExpression" || expressionShape(expression.callee) !== callee)
    return false;

  const args = astArray(expression.arguments) ?? [];

  return (
    args.length === expectedArguments.length &&
    args.every((argument, index) => expressionShape(argument) === expectedArguments[index])
  );
}

function callExpressionHasArguments(
  value: unknown,
  callee: string,
  expectedArguments: readonly (string | readonly string[])[],
): boolean {
  const expression = astRecord(value);

  if (expression?.type !== "CallExpression" || expressionShape(expression.callee) !== callee)
    return false;

  const args = astArray(expression.arguments) ?? [];

  return (
    args.length === expectedArguments.length &&
    args.every((argument, index) => {
      const expected = expectedArguments[index]!;

      return typeof expected === "string"
        ? expressionShape(argument) === expected
        : exactStringArray(argument, expected);
    })
  );
}

function exactStringArray(value: unknown, expected: readonly string[]): boolean {
  const node = astRecord(value);

  if (node?.type !== "ArrayExpression") return false;
  const elements = astArray(node.elements) ?? [];

  return (
    elements.length === expected.length &&
    elements.every((element, index) => astStringLiteral(element) === expected[index])
  );
}

function frozenObjectReturn(
  statement: AstRecord,
  expected: Readonly<Record<string, string>>,
): boolean {
  if (statement.type !== "ReturnStatement") return false;
  const returned = astRecord(statement.argument);

  if (returned?.type !== "CallExpression" || expressionShape(returned.callee) !== "Object.freeze")
    return false;

  const args = astArray(returned.arguments) ?? [];

  if (args.length !== 1) return false;
  const object = astRecord(args[0]);
  const keys = object && objectPropertyKeys(object);

  if (
    !object ||
    !keys ||
    keys.length !== Object.keys(expected).length ||
    !Object.keys(expected).every((keyName) => keys.includes(keyName))
  )
    return false;

  return Object.entries(expected).every(
    ([keyName, shape]) => expressionShape(uniqueObjectProperty(object, keyName)) === shape,
  );
}

function isRegExpLiteral(value: unknown, source: string, expectedText: string): boolean {
  const node = astRecord(value);

  if (
    !node ||
    (node.type !== "RegExpLiteral" && !(node.type === "Literal" && node.regex !== undefined))
  )
    return false;

  if (source.slice(astSpan(node).start, astSpan(node).end) === expectedText) return true;

  const expectedPatternEnd = expectedText.lastIndexOf("/");

  if (!expectedText.startsWith("/") || expectedPatternEnd <= 0) return false;
  const expectedPattern = expectedText.slice(1, expectedPatternEnd);
  const expectedFlags = expectedText.slice(expectedPatternEnd + 1);
  const regex = astRecord(node.regex);

  return (
    regex !== undefined &&
    astString(regex.pattern) === expectedPattern &&
    astString(regex.flags) === expectedFlags
  );
}

function isGeneratedAssetURLBody(program: AstRecord, source: string): boolean {
  const nativeUrl = declarationInitializerFromProgram(program, "NativeURL");
  const functions = namedFunctionDeclarations(program, "generatedAssetURL");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const statements = directStatements(fn?.body);

  if (
    !nativeUrl ||
    expressionShape(nativeUrl) !== "URL" ||
    hasTopLevelBinding(program, "URL") ||
    !fn ||
    !isSynchronousFunction(fn) ||
    (astArray(fn.params) ?? []).length !== 3 ||
    !sameStrings(
      [0, 1, 2].map((index) => functionParameterName(fn, index) ?? ""),
      ["documentOrigin", "binding", "asset"],
    ) ||
    !statements ||
    statements.length !== 7
  )
    return false;

  const rootInit = declarationInitializer(statements[0]!, "root");
  const rootConditional = astRecord(rootInit);
  const rootTest = rootConditional && expressionShape(rootConditional.test);
  const rootConsequent = rootConditional && astRecord(rootConditional.consequent);
  const rootAlternate = rootConditional && astRecord(rootConditional.alternate);
  const unsafeAsset = logicalNodes(astRecord(statements[1])?.test, "||");
  const unsafeAssetRegexCall = astRecord(unsafeAsset?.[2]);
  const unsafeAssetRegexCallee = astRecord(unsafeAssetRegexCall?.callee);
  const unsafeAssetRegexArgs = astArray(unsafeAssetRegexCall?.arguments) ?? [];
  const keyInit = declarationInitializer(statements[2]!, "key");
  const resolvedInit = declarationInitializer(statements[4]!, "resolved");
  const resolvedGuard = [
    "!resolved.href.startsWith(root.href)",
    "resolved.search",
    "resolved.hash",
  ];

  if (
    rootConditional?.type !== "ConditionalExpression" ||
    rootTest !== '(binding.root.kind==="path")' ||
    !newExpressionHasArguments(rootConsequent, "NativeURL", [
      "binding.root.pathname",
      "documentOrigin",
    ]) ||
    !newExpressionHasArguments(rootAlternate, "NativeURL", ["binding.root.href"]) ||
    unsafeAsset?.length !== 3 ||
    expressionShape(unsafeAsset[0]) !== '!asset.startsWith("/assets/")' ||
    expressionShape(unsafeAsset[1]) !== 'asset.endsWith("/")' ||
    unsafeAssetRegexCall?.type !== "CallExpression" ||
    staticMemberProperty(unsafeAssetRegexCallee) !== "test" ||
    unsafeAssetRegexArgs.length !== 1 ||
    expressionShape(unsafeAssetRegexArgs[0]) !== "asset" ||
    !isRegExpLiteral(unsafeAssetRegexCallee?.object, source, "/[?#\\\\]/u") ||
    !ifThrowsRenderFault(statements[1]!) ||
    !newExpressionHasArguments(keyInit, "NativeURL", ["asset", '"https://hesperia.invalid"']) ||
    !guardedThrowRenderFault(statements[3]!, "(key.pathname!==asset)") ||
    !newExpressionHasArguments(resolvedInit, "NativeURL", ["asset.slice(1)", "root"]) ||
    !guardedThrowRenderFaultTerms(statements[5]!, "||", resolvedGuard) ||
    astRecord(statements[6])?.type !== "ReturnStatement" ||
    expressionShape(astRecord(statements[6])?.argument) !== "resolved"
  )
    return false;

  return (
    namedVariableDeclarator(fn, "NativeURL") === undefined &&
    !functionHasParameterName(fn, "NativeURL") &&
    !hasNestedBindingName(fn, "NativeURL") &&
    sameStrings(
      ["root", "key", "resolved"],
      statements
        .slice(0, 6)
        .filter((statement) => statement.type === "VariableDeclaration")
        .flatMap((statement) =>
          (astArray(statement.declarations) ?? []).flatMap((declaration) => {
            const node = astRecord(declaration);
            const name = astIdentifierName(node?.id);

            return name ? [name] : [];
          }),
        ),
    )
  );
}

function hasIfBody(
  statement: AstRecord,
  test: string,
  expectedBodyLength: number,
): readonly AstRecord[] | undefined {
  if (
    statement.type !== "IfStatement" ||
    expressionShape(statement.test) !== test ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return undefined;

  const body = directStatements(statement.consequent);

  return body?.length === expectedBodyLength ? body : undefined;
}

function exactOwnRecordCall(value: unknown, fields: readonly string[]): boolean {
  const expression = astRecord(value);
  const args = astArray(expression?.arguments) ?? [];

  return (
    expression?.type === "CallExpression" &&
    expressionShape(expression.callee) === "ownRecord" &&
    args.length === 2 &&
    expressionShape(args[0]) === "value" &&
    exactStringArray(args[1], fields)
  );
}

function ownRecordKeysGuard(statement: AstRecord): boolean {
  if (
    statement.type !== "IfStatement" ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return false;

  const test = astRecord(statement.test);
  const left =
    test?.type === "LogicalExpression" && test.operator === "||" ? astRecord(test.left) : undefined;
  const right =
    test?.type === "LogicalExpression" && test.operator === "||"
      ? astRecord(test.right)
      : undefined;
  const someArgs = astArray(right?.arguments) ?? [];
  const arrow = astRecord(someArgs[0]);
  const arrowTerms = arrow && logicalNodes(arrow.body, "||");
  const body = ifConsequentNodes(statement);
  const returned = astRecord(body?.[0]);

  return (
    expressionShape(left) === "(keys.length!==fields.length)" &&
    right?.type === "CallExpression" &&
    expressionShape(right.callee) === "keys.some" &&
    someArgs.length === 1 &&
    arrow?.type === "ArrowFunctionExpression" &&
    sameStrings(
      (astArray(arrow.params) ?? []).map((parameter) => astIdentifierName(parameter) ?? ""),
      ["key"],
    ) &&
    arrowTerms?.length === 2 &&
    expressionShape(arrowTerms[0]) === '(typeof key!=="string")' &&
    expressionShape(arrowTerms[1]) === "!fields.includes(key)" &&
    body?.length === 1 &&
    returned?.type === "ReturnStatement" &&
    astIdentifierName(returned.argument) === "undefined"
  );
}

function ownRecordLoop(statement: AstRecord): boolean {
  if (statement.type !== "ForOfStatement" || statement.await === true) return false;
  const left = astRecord(statement.left);
  const declarations = astArray(left?.declarations) ?? [];
  const declaration = astRecord(declarations[0]);
  const body = directStatements(statement.body);

  if (
    left?.type !== "VariableDeclaration" ||
    left.kind !== "const" ||
    declarations.length !== 1 ||
    astIdentifierName(declaration?.id) !== "field" ||
    expressionShape(statement.right) !== "fields" ||
    !body ||
    body.length !== 3 ||
    !callExpressionHasArguments(
      declarationInitializer(body[0]!, "property"),
      "Object.getOwnPropertyDescriptor",
      ["value", "field"],
    )
  )
    return false;

  const descriptorGuard = [
    "!property",
    "!property.enumerable",
    '!Object.prototype.hasOwnProperty.call(property,"value")',
  ];
  const assignment = astRecord(body[2]?.expression);

  return (
    guardedReturnUndefinedTerms(body[1]!, "||", descriptorGuard) &&
    assignment?.type === "AssignmentExpression" &&
    assignment.operator === "=" &&
    expressionShape(assignment.left) === "snapshot[field]" &&
    expressionShape(assignment.right) === "property.value"
  );
}

function exactOwnRecordBody(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "ownRecord");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const statements = directStatements(fn?.body);

  if (
    !fn ||
    !isSynchronousFunction(fn) ||
    (astArray(fn.params) ?? []).length !== 2 ||
    ["Array", "Object", "Reflect"].some((name) => hasTopLevelBinding(program, name)) ||
    !sameStrings(
      [0, 1].map((index) => functionParameterName(fn, index) ?? ""),
      ["value", "fields"],
    ) ||
    !statements ||
    statements.length !== 8
  )
    return false;

  const inputTerms = ["(value===null)", '(typeof value!=="object")', "Array.isArray(value)"];
  const prototypeGuard = ["(prototype!==Object.prototype)", "(prototype!==null)"];

  return (
    guardedReturnUndefinedTerms(statements[0]!, "||", inputTerms) &&
    callExpressionHasArguments(
      declarationInitializer(statements[1]!, "prototype"),
      "Object.getPrototypeOf",
      ["value"],
    ) &&
    guardedReturnUndefinedTerms(statements[2]!, "&&", prototypeGuard) &&
    callExpressionHasArguments(declarationInitializer(statements[3]!, "keys"), "Reflect.ownKeys", [
      "value",
    ]) &&
    ownRecordKeysGuard(statements[4]!) &&
    callExpressionHasArguments(
      declarationInitializer(statements[5]!, "snapshot"),
      "Object.create",
      ["null"],
    ) &&
    ownRecordLoop(statements[6]!) &&
    astRecord(statements[7])?.type === "ReturnStatement" &&
    expressionShape(astRecord(statements[7])?.argument) === "snapshot"
  );
}

function exactWireRecordKeysGuard(statement: AstRecord): boolean {
  if (
    statement.type !== "IfStatement" ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return false;

  const test = astRecord(statement.test);
  const args = astArray(test?.arguments) ?? [];
  const arrow = astRecord(args[0]);
  const arrowTerms = arrow && logicalNodes(arrow.body, "||");
  const body = ifConsequentNodes(statement);
  const returned = astRecord(body?.[0]);

  return (
    test?.type === "CallExpression" &&
    expressionShape(test.callee) === "keys.some" &&
    args.length === 1 &&
    arrow?.type === "ArrowFunctionExpression" &&
    sameStrings(
      (astArray(arrow.params) ?? []).map((parameter) => astIdentifierName(parameter) ?? ""),
      ["key"],
    ) &&
    arrowTerms?.length === 2 &&
    expressionShape(arrowTerms[0]) === '(typeof key!=="string")' &&
    expressionShape(arrowTerms[1]) === "!allowed.has(key)" &&
    body?.length === 1 &&
    returned?.type === "ReturnStatement" &&
    astIdentifierName(returned.argument) === "undefined"
  );
}

function requiredWireKeyLoop(statement: AstRecord): boolean {
  if (statement.type !== "ForOfStatement" || statement.await === true) return false;
  const left = astRecord(statement.left);
  const declarations = astArray(left?.declarations) ?? [];
  const declaration = astRecord(declarations[0]);
  const body = statementBodyNodes(statement.body);
  const guard = astRecord(body?.[0]);

  return (
    left?.type === "VariableDeclaration" &&
    left.kind === "const" &&
    declarations.length === 1 &&
    astIdentifierName(declaration?.id) === "key" &&
    expressionShape(statement.right) === "required" &&
    body?.length === 1 &&
    guard?.type === "IfStatement" &&
    guardedReturnUndefined(guard, "!Object.prototype.hasOwnProperty.call(value,key)")
  );
}

function capturedWireKeyLoop(statement: AstRecord): boolean {
  if (statement.type !== "ForOfStatement" || statement.await === true) return false;
  const left = astRecord(statement.left);
  const declarations = astArray(left?.declarations) ?? [];
  const declaration = astRecord(declarations[0]);
  const body = directStatements(statement.body);
  const keyGuardTerms = ['(typeof key!=="string")'];

  if (
    left?.type !== "VariableDeclaration" ||
    left.kind !== "const" ||
    declarations.length !== 1 ||
    astIdentifierName(declaration?.id) !== "key" ||
    expressionShape(statement.right) !== "keys" ||
    !body ||
    body.length !== 4 ||
    !guardedReturnUndefinedTerms(body[0]!, "||", keyGuardTerms) ||
    !callExpressionHasArguments(
      declarationInitializer(body[1]!, "property"),
      "Object.getOwnPropertyDescriptor",
      ["value", "key"],
    ) ||
    !guardedReturnUndefinedTerms(body[2]!, "||", [
      "!property",
      "!property.enumerable",
      '!Object.prototype.hasOwnProperty.call(property,"value")',
    ])
  )
    return false;

  const assignment = astRecord(body[3]?.expression);

  return (
    assignment?.type === "AssignmentExpression" &&
    assignment.operator === "=" &&
    expressionShape(assignment.left) === "result[key]" &&
    expressionShape(assignment.right) === "property.value"
  );
}

function exactWireRecordBody(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "exactWireRecord");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const statements = directStatements(fn?.body);
  const parameters = astArray(fn?.params) ?? [];
  const optionalParameter = astRecord(parameters[2]);
  const optionalDefault = astRecord(optionalParameter?.right);

  if (
    !fn ||
    !isSynchronousFunction(fn) ||
    parameters.length !== 3 ||
    !sameStrings(
      [0, 1, 2].map((index) => functionParameterName(fn, index) ?? ""),
      ["value", "required", "optional"],
    ) ||
    optionalParameter?.type !== "AssignmentPattern" ||
    astIdentifierName(optionalParameter.left) !== "optional" ||
    optionalDefault?.type !== "ArrayExpression" ||
    (astArray(optionalDefault.elements) ?? []).length !== 0 ||
    !statements ||
    statements.length !== 10 ||
    ["Array", "Object", "Reflect", "Set"].some((name) => hasTopLevelBinding(program, name))
  )
    return false;

  const inputTerms = ["(value===null)", '(typeof value!=="object")', "Array.isArray(value)"];
  const prototypeGuard = ["(prototype!==Object.prototype)", "(prototype!==null)"];
  const allowedInit = declarationInitializer(statements[3]!, "allowed");
  const allowedArgs = astArray(astRecord(allowedInit)?.arguments) ?? [];
  const allowedArray = astRecord(allowedArgs[0]);
  const allowedElements = astArray(allowedArray?.elements) ?? [];
  const resultInit = declarationInitializer(statements[6]!, "result");

  return (
    guardedReturnUndefinedTerms(statements[0]!, "||", inputTerms) &&
    callExpressionHasArguments(
      declarationInitializer(statements[1]!, "prototype"),
      "Object.getPrototypeOf",
      ["value"],
    ) &&
    guardedReturnUndefinedTerms(statements[2]!, "&&", prototypeGuard) &&
    astRecord(allowedInit)?.type === "NewExpression" &&
    expressionShape(astRecord(allowedInit)?.callee) === "Set" &&
    allowedArgs.length === 1 &&
    allowedArray?.type === "ArrayExpression" &&
    allowedElements.length === 2 &&
    astRecord(allowedElements[0])?.type === "SpreadElement" &&
    expressionShape(astRecord(allowedElements[0])?.argument) === "required" &&
    astRecord(allowedElements[1])?.type === "SpreadElement" &&
    expressionShape(astRecord(allowedElements[1])?.argument) === "optional" &&
    callExpressionHasArguments(declarationInitializer(statements[4]!, "keys"), "Reflect.ownKeys", [
      "value",
    ]) &&
    exactWireRecordKeysGuard(statements[5]!) &&
    callExpressionHasArguments(resultInit, "Object.create", ["null"]) &&
    requiredWireKeyLoop(statements[7]!) &&
    capturedWireKeyLoop(statements[8]!) &&
    astRecord(statements[9])?.type === "ReturnStatement" &&
    expressionShape(astRecord(statements[9])?.argument) === "result"
  );
}

function guardedCallReturnsUndefined(
  value: unknown,
  calleeName: string,
  argumentShape: string,
): boolean {
  const guards: AstRecord[] = [];

  walkAst(value, (node) => {
    if (
      node.type !== "IfStatement" ||
      (node.alternate !== undefined && node.alternate !== null) ||
      !containsCallNamed(node.test, calleeName)
    )
      return;

    const body = ifConsequentNodes(node);
    const returned = astRecord(body?.[0]);

    if (
      body?.length === 1 &&
      returned?.type === "ReturnStatement" &&
      astIdentifierName(returned.argument) === "undefined"
    )
      guards.push(node);
  });

  if (guards.length !== 1) return false;
  const calls: AstRecord[] = [];

  walkAst(guards[0]!.test, (node) => {
    if (node.type === "CallExpression" && astIdentifierName(node.callee) === calleeName)
      calls.push(node);
  });
  const args = astArray(calls[0]?.arguments) ?? [];

  return calls.length === 1 && args.length === 1 && expressionShape(args[0]) === argumentShape;
}

function functionCatchesAndReturnsUndefined(fn: AstRecord): boolean {
  const statements = directStatements(fn.body);
  const attempt = astRecord(statements?.[0]);
  const handler = astRecord(attempt?.handler);
  const catchBody = directStatements(handler?.body);
  const returned = astRecord(catchBody?.[0]);

  return (
    isSynchronousFunction(fn) &&
    statements?.length === 1 &&
    attempt?.type === "TryStatement" &&
    (attempt.finalizer === undefined || attempt.finalizer === null) &&
    handler?.type === "CatchClause" &&
    (handler.param === undefined || handler.param === null) &&
    catchBody?.length === 1 &&
    returned?.type === "ReturnStatement" &&
    astIdentifierName(returned.argument) === "undefined"
  );
}

function readRootPathBranch(statement: AstRecord): boolean {
  const body = hasIfBody(statement, "path", 4);

  if (!body) return false;
  const pathGuard = [
    '(path.kind!=="path")',
    '(typeof path.pathname!=="string")',
    '!path.pathname.startsWith("/")',
    'path.pathname.startsWith("//")',
    '!path.pathname.endsWith("/")',
  ];
  const pathUrlGuard = [
    '(url.origin!=="https://hesperia.invalid")',
    "(url.pathname!==path.pathname)",
    "url.search",
    "url.hash",
  ];

  return (
    guardedReturnUndefinedTerms(body[0]!, "||", pathGuard) &&
    newExpressionHasArguments(declarationInitializer(body[1]!, "url"), "URL", [
      "path.pathname",
      '"https://hesperia.invalid"',
    ]) &&
    guardedReturnUndefinedTerms(body[2]!, "||", pathUrlGuard) &&
    frozenObjectReturn(body[3]!, { kind: '"path"', pathname: "path.pathname" })
  );
}

function optionalMemberIs(value: unknown, object: string, property: string): boolean {
  let node = astRecord(value);

  if (node?.type === "ChainExpression") node = astRecord(node.expression);
  return (
    node?.type === "MemberExpression" &&
    node.optional === true &&
    expressionShape(node.object) === object &&
    (astIdentifierName(node.property) ?? astStringLiteral(node.property)) === property
  );
}

function readRootAbsoluteGuard(statement: AstRecord): boolean {
  if (
    statement.type !== "IfStatement" ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return false;

  const test = astRecord(statement.test);
  const left =
    test?.type === "LogicalExpression" && test.operator === "||" ? astRecord(test.left) : undefined;
  const right =
    test?.type === "LogicalExpression" && test.operator === "||"
      ? astRecord(test.right)
      : undefined;
  const typeofTest = astRecord(right?.left);
  const body = ifConsequentNodes(statement);
  const returned = astRecord(body?.[0]);

  return (
    left?.type === "BinaryExpression" &&
    left.operator === "!==" &&
    optionalMemberIs(left.left, "absolute", "kind") &&
    astStringLiteral(left.right) === "url" &&
    right?.type === "BinaryExpression" &&
    right.operator === "!==" &&
    typeofTest?.type === "UnaryExpression" &&
    typeofTest.operator === "typeof" &&
    expressionShape(typeofTest.argument) === "absolute.href" &&
    astStringLiteral(right.right) === "string" &&
    body?.length === 1 &&
    returned?.type === "ReturnStatement" &&
    astIdentifierName(returned.argument) === "undefined"
  );
}

function exactReadRootBody(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "readRoot");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const statements = directStatements(fn?.body);

  if (
    !fn ||
    !isSynchronousFunction(fn) ||
    (astArray(fn.params) ?? []).length !== 1 ||
    hasTopLevelBinding(program, "URL") ||
    hasTopLevelBinding(program, "Object") ||
    functionParameterName(fn, 0) !== "value" ||
    !statements ||
    statements.length !== 7
  )
    return false;

  const pathFields = ["kind", "pathname"];
  const absoluteFields = ["kind", "href"];
  const pathInitializer = declarationInitializer(statements[0]!, "path");
  const absoluteInitializer = declarationInitializer(statements[2]!, "absolute");

  return (
    exactOwnRecordCall(pathInitializer, pathFields) &&
    readRootPathBranch(statements[1]!) &&
    exactOwnRecordCall(absoluteInitializer, absoluteFields) &&
    readRootAbsoluteGuard(statements[3]!) &&
    newExpressionHasArguments(declarationInitializer(statements[4]!, "url"), "URL", [
      "absolute.href",
    ]) &&
    guardedReturnUndefinedTerms(statements[5]!, "||", [
      '((url.protocol!=="http:")&&(url.protocol!=="https:"))',
      "(url.href!==absolute.href)",
      '!url.pathname.endsWith("/")',
      "url.username",
      "url.password",
      'absolute.href.includes("?")',
      'absolute.href.includes("#")',
    ]) &&
    frozenObjectReturn(statements[6]!, { kind: '"url"', href: "absolute.href" })
  );
}

function exactReadResolvedGeneratedAssetsBody(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "readResolvedGeneratedAssets");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const statements = directStatements(fn?.body);
  const tryStatement = astRecord(statements?.[0]);
  const tryBody = tryStatement && directStatements(tryStatement.block);
  const catchClause = astRecord(tryStatement?.handler);
  const catchBody = directStatements(catchClause?.body);

  if (
    !fn ||
    !isSynchronousFunction(fn) ||
    (astArray(fn.params) ?? []).length !== 1 ||
    functionParameterName(fn, 0) !== "value" ||
    !statements ||
    statements.length !== 1 ||
    ["Object", "Reflect", "Array", "URL"].some((name) => hasTopLevelBinding(program, name)) ||
    tryStatement?.type !== "TryStatement" ||
    (tryStatement.finalizer !== undefined && tryStatement.finalizer !== null) ||
    catchClause?.type !== "CatchClause" ||
    (catchClause.param !== undefined && catchClause.param !== null) ||
    !catchBody ||
    catchBody.length !== 1 ||
    astRecord(catchBody[0])?.type !== "ReturnStatement" ||
    astIdentifierName(astRecord(catchBody[0])?.argument) !== "undefined" ||
    !tryBody ||
    tryBody.length !== 7
  )
    return false;

  const pairOne = astRecord(tryBody[4]?.test);
  const pairTwo = astRecord(tryBody[5]?.test);
  const pairOneBody = ifConsequentNodes(tryBody[4]!);
  const pairTwoBody = ifConsequentNodes(tryBody[5]!);

  return (
    exactOwnRecordCall(declarationInitializer(tryBody[0]!, "record"), [
      "root",
      "moduleCredentials",
      "credentials",
    ]) &&
    guardedReturnUndefined(tryBody[1]!, "!record") &&
    callExpressionHasArguments(declarationInitializer(tryBody[2]!, "root"), "readRoot", [
      "record.root",
    ]) &&
    guardedReturnUndefined(tryBody[3]!, "!root") &&
    pairOne?.type === "LogicalExpression" &&
    pairOne.operator === "&&" &&
    sameStrings(
      [...(logicalTerms(pairOne, "&&") ?? [])].sort(),
      ['(record.moduleCredentials==="anonymous")', '(record.credentials==="same-origin")'].sort(),
    ) &&
    pairOneBody?.length === 1 &&
    frozenObjectReturn(pairOneBody[0]!, {
      root: "root",
      moduleCredentials: '"anonymous"',
      credentials: '"same-origin"',
    }) &&
    pairTwo?.type === "LogicalExpression" &&
    pairTwo.operator === "&&" &&
    sameStrings(
      [...(logicalTerms(pairTwo, "&&") ?? [])].sort(),
      ['(record.moduleCredentials==="use-credentials")', '(record.credentials==="include")'].sort(),
    ) &&
    pairTwoBody?.length === 1 &&
    frozenObjectReturn(pairTwoBody[0]!, {
      root: "root",
      moduleCredentials: '"use-credentials"',
      credentials: '"include"',
    }) &&
    astRecord(tryBody[6])?.type === "ReturnStatement" &&
    astIdentifierName(astRecord(tryBody[6])?.argument) === "undefined"
  );
}

function exactSnapshotGeneratedAssetsBody(program: AstRecord, readerLocalName: string): boolean {
  const functions = namedFunctionDeclarations(program, "snapshotGeneratedAssets");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const statements = directStatements(fn?.body);

  if (
    !fn ||
    !isSynchronousFunction(fn) ||
    (astArray(fn.params) ?? []).length !== 1 ||
    functionParameterName(fn, 0) !== "value" ||
    !statements ||
    statements.length !== 4 ||
    functionHasParameterName(fn, readerLocalName) ||
    namedVariableDeclarator(fn, readerLocalName) !== undefined ||
    hasNestedBindingName(fn, readerLocalName)
  )
    return false;

  const bindingInit = declarationInitializer(statements[1]!, "binding");
  const bindingArgs = astArray(astRecord(bindingInit)?.arguments) ?? [];

  return (
    guardedReturnUndefined(statements[0]!, "(value===undefined)") &&
    astRecord(bindingInit)?.type === "CallExpression" &&
    astIdentifierName(astRecord(bindingInit)?.callee) === readerLocalName &&
    bindingArgs.length === 1 &&
    expressionShape(bindingArgs[0]) === "value" &&
    guardedThrowRenderFault(statements[2]!, "!binding") &&
    astRecord(statements[3])?.type === "ReturnStatement" &&
    expressionShape(astRecord(statements[3])?.argument) === "binding"
  );
}

function exactBooleanReturnGuard(
  statement: AstRecord | undefined,
  operator: "&&" | "||",
  expectedTerms: readonly string[],
  returnedValue: "false" | "true",
): boolean {
  if (
    !statement ||
    statement.type !== "IfStatement" ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return false;

  const body = ifConsequentNodes(statement);
  const returned = astRecord(body?.[0]);
  const terms = logicalTerms(statement.test, operator);

  return (
    terms !== undefined &&
    sameStrings([...terms].sort(), [...expectedTerms].sort()) &&
    body?.length === 1 &&
    returned?.type === "ReturnStatement" &&
    expressionShape(returned.argument) === returnedValue
  );
}

function exactTypeErrorThrowGuard(
  statement: AstRecord | undefined,
  expectedTerms: readonly string[],
): boolean {
  if (
    !statement ||
    statement.type !== "IfStatement" ||
    (statement.alternate !== undefined && statement.alternate !== null)
  )
    return false;

  const body = ifConsequentNodes(statement);
  const thrown = astRecord(body?.[0]);

  return (
    sameStrings(
      [...(logicalTerms(statement.test, "||") ?? [])].sort(),
      [...expectedTerms].sort(),
    ) &&
    body?.length === 1 &&
    thrown?.type === "ThrowStatement" &&
    newExpressionHasArguments(thrown.argument, "TypeError", ['"Unsafe asset path segment"'])
  );
}

function exactHasControlCharactersBody(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "hasControlCharacters");
  const fn = functions.length === 1 ? functions[0] : undefined;
  const statements = directStatements(fn?.body);
  const loop = astRecord(statements?.[0]);
  const left = astRecord(loop?.left);
  const declarations = astArray(left?.declarations) ?? [];
  const declaration = astRecord(declarations[0]);
  const loopBody = directStatements(loop?.body);
  const guard = astRecord(loopBody?.[1]);

  return (
    fn !== undefined &&
    isSynchronousFunction(fn) &&
    (astArray(fn.params) ?? []).length === 1 &&
    functionParameterName(fn, 0) === "value" &&
    statements?.length === 2 &&
    loop?.type === "ForOfStatement" &&
    loop.await !== true &&
    left?.type === "VariableDeclaration" &&
    left.kind === "const" &&
    declarations.length === 1 &&
    astIdentifierName(declaration?.id) === "character" &&
    expressionShape(loop.right) === "value" &&
    loopBody?.length === 2 &&
    callExpressionHasArguments(
      unwrapTypeScriptNonNull(declarationInitializer(loopBody[0]!, "codePoint")),
      "character.codePointAt",
      ["0"],
    ) &&
    exactBooleanReturnGuard(
      guard!,
      "||",
      ["(codePoint<=31)", "((codePoint>=127)&&(codePoint<=159))"],
      "true",
    ) &&
    astRecord(statements[1])?.type === "ReturnStatement" &&
    expressionShape(astRecord(statements[1])?.argument) === "false" &&
    !hasNestedBindingName(fn, "value")
  );
}

function templateLiteralWithOneExpression(
  value: unknown,
  expectedExpression: string,
  expectedPrefix: string,
  expectedSuffix: string,
): boolean {
  const node = astRecord(value);
  const quasis = astArray(node?.quasis) ?? [];
  const expressions = astArray(node?.expressions) ?? [];
  const prefix = astRecord(astRecord(quasis[0])?.value);
  const suffix = astRecord(astRecord(quasis[1])?.value);

  return (
    node?.type === "TemplateLiteral" &&
    quasis.length === 2 &&
    expressions.length === 1 &&
    expressionShape(expressions[0]) === expectedExpression &&
    prefix?.cooked === expectedPrefix &&
    prefix.raw === expectedPrefix &&
    suffix?.cooked === expectedSuffix &&
    suffix.raw === expectedSuffix
  );
}

function exactCanonicalAssetPathBody(program: AstRecord): boolean {
  const canonicalFunctions = namedFunctionDeclarations(program, "canonicalAssetPath");
  const controlFunctions = namedFunctionDeclarations(program, "hasControlCharacters");
  const fn = canonicalFunctions.length === 1 ? canonicalFunctions[0] : undefined;
  const statements = directStatements(fn?.body);
  const guard = astRecord(statements?.[0]);
  const attempt = astRecord(statements?.[1]);
  const attemptBody = attempt && directStatements(attempt.block);
  const handler = astRecord(attempt?.handler);
  const handlerBody = directStatements(handler?.body);
  const segmentDeclaration = astRecord(attemptBody?.[0]);
  const segmentInitializer = segmentDeclaration
    ? declarationInitializer(segmentDeclaration, "segments")
    : undefined;
  const mapCall = astRecord(segmentInitializer);
  const mapArguments = astArray(mapCall?.arguments) ?? [];
  const mapCallback = astRecord(mapArguments[0]);
  const callbackBody = directStatements(mapCallback?.body);
  const decodedDeclaration = astRecord(callbackBody?.[0]);
  const unsafeSegment = astRecord(callbackBody?.[1]);
  const encodeStatement = astRecord(callbackBody?.[2]);
  const pathAssignment = astRecord(attemptBody?.[2]?.expression);

  if (
    canonicalFunctions.length !== 1 ||
    controlFunctions.length !== 1 ||
    !fn ||
    !isSynchronousFunction(fn) ||
    (astArray(fn.params) ?? []).length !== 1 ||
    functionParameterName(fn, 0) !== "value" ||
    !statements ||
    statements.length !== 2 ||
    ["URL", "TypeError", "decodeURIComponent", "encodeURIComponent"].some(
      (name) => hasTopLevelBinding(program, name) || hasNestedBindingName(fn, name),
    ) ||
    namedVariableDeclarator(program, "canonicalAssetPath") !== undefined ||
    namedVariableDeclarator(program, "hasControlCharacters") !== undefined ||
    !exactBooleanReturnGuard(
      guard,
      "||",
      [
        '(typeof value!=="string")',
        '!value.startsWith("/assets/")',
        'value.includes("?")',
        'value.includes("#")',
        `value.includes(${JSON.stringify("\\")})`,
        "hasControlCharacters(value)",
      ],
      "false",
    ) ||
    attempt?.type !== "TryStatement" ||
    (attempt.finalizer !== undefined && attempt.finalizer !== null) ||
    handler?.type !== "CatchClause" ||
    (handler.param !== undefined && handler.param !== null) ||
    handlerBody?.length !== 1 ||
    astRecord(handlerBody[0])?.type !== "ReturnStatement" ||
    expressionShape(astRecord(handlerBody[0])?.argument) !== "false" ||
    !attemptBody ||
    attemptBody.length !== 4 ||
    mapCall?.type !== "CallExpression" ||
    expressionShape(mapCall.callee) !== 'value.slice(1).split("/").map' ||
    mapArguments.length !== 1 ||
    mapCallback?.type !== "ArrowFunctionExpression" ||
    mapCallback.async === true ||
    (astArray(mapCallback.params) ?? []).length !== 1 ||
    functionParameterName(mapCallback, 0) !== "segment" ||
    !callbackBody ||
    callbackBody.length !== 4 ||
    !decodedDeclaration ||
    !callExpressionHasArguments(
      declarationInitializer(decodedDeclaration, "decoded"),
      "decodeURIComponent",
      ["segment"],
    ) ||
    !exactTypeErrorThrowGuard(unsafeSegment, [
      "!decoded",
      '(decoded===".")',
      '(decoded==="..")',
      'decoded.includes("/")',
      `decoded.includes(${JSON.stringify("\\")})`,
      "hasControlCharacters(decoded)",
    ]) ||
    encodeStatement?.type !== "ExpressionStatement" ||
    !callExpressionHasArguments(encodeStatement.expression, "encodeURIComponent", ["decoded"]) ||
    astRecord(callbackBody[3])?.type !== "ReturnStatement" ||
    expressionShape(astRecord(callbackBody[3])?.argument) !== 'decoded.replaceAll("%","%25")' ||
    !newExpressionHasArguments(declarationInitializer(attemptBody[1]!, "url"), "URL", [
      '"https://hesperia.invalid"',
    ]) ||
    pathAssignment?.type !== "AssignmentExpression" ||
    pathAssignment.operator !== "=" ||
    expressionShape(pathAssignment.left) !== "url.pathname" ||
    !templateLiteralWithOneExpression(pathAssignment.right, 'segments.join("/")', "/", "") ||
    astRecord(attemptBody[3])?.type !== "ReturnStatement" ||
    expressionShape(astRecord(attemptBody[3])?.argument) !== "(url.pathname===value)" ||
    hasNestedBindingName(fn, "hasControlCharacters")
  )
    return false;

  return exactHasControlCharactersBody(program);
}

function declarationInitializerFromProgram(
  program: AstRecord,
  name: string,
): AstRecord | undefined {
  const values = astArray(program.body) ?? [];
  const matches = values.flatMap((value) => {
    const statement = astRecord(value);
    const initializer = statement && declarationInitializer(statement, name);

    return initializer ? [initializer] : [];
  });

  return matches.length === 1 ? matches[0] : undefined;
}

function hasTopLevelBinding(program: AstRecord, name: string): boolean {
  const bindingMatches = (declarationValue: unknown): boolean => {
    const declaration = astRecord(declarationValue);

    if (!declaration) return false;

    if (declaration.type === "VariableDeclaration")
      return (astArray(declaration.declarations) ?? []).some((value) =>
        bindingPatternContains(astRecord(value)?.id, name),
      );

    return (
      [
        "FunctionDeclaration",
        "ClassDeclaration",
        "TSEnumDeclaration",
        "TSModuleDeclaration",
      ].includes(String(declaration.type)) && astIdentifierName(declaration.id) === name
    );
  };

  return (astArray(program.body) ?? []).some((value) => {
    const statement = astRecord(value);

    if (statement?.type === "ImportDeclaration")
      return (astArray(statement.specifiers) ?? []).some(
        (value) => astIdentifierName(astRecord(value)?.local) === name,
      );

    if (statement?.type === "ExportNamedDeclaration") return bindingMatches(statement.declaration);
    return bindingMatches(statement);
  });
}

function bindingPatternContains(value: unknown, name: string): boolean {
  const node = astRecord(value);

  if (!node) return false;
  if (node.type === "Identifier") return astString(node.name) === name;
  if (node.type === "RestElement") return bindingPatternContains(node.argument, name);
  if (node.type === "AssignmentPattern") return bindingPatternContains(node.left, name);
  if (node.type === "TSParameterProperty") return bindingPatternContains(node.parameter, name);

  if (node.type === "ArrayPattern")
    return (astArray(node.elements) ?? []).some((item) => bindingPatternContains(item, name));

  if (node.type === "ObjectPattern")
    return (astArray(node.properties) ?? []).some((item) => {
      const property = astRecord(item);

      return property?.type === "RestElement"
        ? bindingPatternContains(property.argument, name)
        : bindingPatternContains(property?.value, name);
    });

  return false;
}

function hasNestedBindingName(scope: unknown, name: string): boolean {
  const root = astRecord(scope);

  if (!root) return false;
  let found = false;

  walkAst(root, (node) => {
    if (node === root) return;
    if (node.type === "VariableDeclarator" && bindingPatternContains(node.id, name)) found = true;

    if (
      [
        "FunctionDeclaration",
        "FunctionExpression",
        "ArrowFunctionExpression",
        "ObjectMethod",
      ].includes(String(node.type))
    ) {
      if (
        astIdentifierName(node.id) === name ||
        (astArray(node.params) ?? []).some((parameter) => bindingPatternContains(parameter, name))
      )
        found = true;
    }

    if (
      ["ClassDeclaration", "ClassExpression"].includes(String(node.type)) &&
      astIdentifierName(node.id) === name
    )
      found = true;

    if (node.type === "CatchClause" && bindingPatternContains(node.param, name)) found = true;
  });
  return found;
}

function verifiedLoaderArgument(
  source: CapturedModuleSource,
  program: AstRecord,
  value: AstRecord | undefined,
): boolean {
  if (source.filename.endsWith(".ts")) return expressionShape(value) === "definitionsURL.href";

  const helper = "__rewriteRelativeImportExtension";
  const call = astRecord(value);
  const args = astArray(call?.arguments);
  const declaration = astRecord(astArray(program.body)?.[0]);
  const declarations = astArray(declaration?.declarations);
  const variable = astRecord(declarations?.[0]);
  const bootstrap = astRecord(astUnparenthesized(astRecord(variable?.init)?.left)?.right);
  const references: AstRecord[] = [];

  walkAst(program, (node) => {
    if (astIdentifierName(node) === helper) references.push(node);
  });

  // TypeScript 7.0.2's emitted helper is part of the selected ESM issuer.
  return (
    source.filename.endsWith(".js") &&
    program.sourceType === "module" &&
    declaration?.type === "VariableDeclaration" &&
    declaration.kind === "var" &&
    declarations?.length === 1 &&
    declaration.start === 0 &&
    digestText(source.source.slice(0, astSpan(declaration).end).replaceAll("\r\n", "\n")) ===
      "sha256-c740072d5b1ffc359bab6a0ae2c40b1d80697cf600a232b5d969f4940eff0c35" &&
    call?.type === "CallExpression" &&
    call.optional !== true &&
    astIdentifierName(call.callee) === helper &&
    args?.length === 2 &&
    expressionShape(args[0]) === "definitionsURL.href" &&
    astRecord(args[0])?.computed === false &&
    astRecord(args[0])?.optional !== true &&
    astRecord(args[1])?.value === true &&
    references.length === 3 &&
    references.some((node) => node === variable?.id) &&
    references.some((node) => node === bootstrap?.property) &&
    references.some((node) => node === call.callee)
  );
}

function verifyManagedOperationFlow(
  snapshot: BrowserCompilationResolutionSnapshot,
  sourceByPath: ReadonlyMap<string, CapturedModuleSource>,
  owner: ManagedBootstrapOwner,
  bootstrapEdge: Extract<ModuleResolutionEdge, { readonly outcome: "resolved" }>,
): boolean {
  const packageRoot = dirname(bootstrapEdge.resolvedFilename);

  if (
    key(owner.source.filename) !== key(bootstrapEdge.resolvedFilename) ||
    owner.source.digest !== bootstrapEdge.resolvedDigest ||
    !filenameInsidePackage(owner.source.filename, packageRoot)
  )
    return false;

  const bootstrapBody = astRecord(owner.fn.body);
  const bootstrapStatements = directStatements(owner.fn.body);
  const windowName = functionParameterName(owner.fn, 0);
  const developmentName = functionParameterName(owner.fn, 2);
  const optionsName = functionParameterName(owner.fn, 3);
  const handleOfferBinding = bootstrapBody && namedVariableFunction(bootstrapBody, "handleOffer");

  if (
    !bootstrapBody ||
    !bootstrapStatements ||
    !windowName ||
    !developmentName ||
    !optionsName ||
    !handleOfferBinding
  )
    return false;

  const bootstrapParameters = astArray(owner.fn.params) ?? [];
  const defaultOptions = astRecord(bootstrapParameters[3]);
  const defaultOptionsValue = astRecord(defaultOptions?.right);

  if (
    owner.fn.async !== true ||
    bootstrapParameters.length !== 4 ||
    functionParameterName(owner.fn, 0) !== "window" ||
    functionParameterName(owner.fn, 1) !== "modules" ||
    functionParameterName(owner.fn, 2) !== "development" ||
    defaultOptions?.type !== "AssignmentPattern" ||
    astIdentifierName(defaultOptions.left) !== "options" ||
    defaultOptionsValue?.type !== "ObjectExpression" ||
    (astArray(defaultOptionsValue.properties) ?? []).length !== 0 ||
    ["window", "modules", "development", "options"].some((name) =>
      hasNestedBindingName(owner.fn, name),
    )
  )
    return false;

  const initializationDecoderImport = findCapturedImport(
    snapshot,
    sourceByPath,
    owner.source.filename,
    "decodeDevelopmentRootInitializationV6",
    packageRoot,
  );

  const factsImport = findCapturedImport(
    snapshot,
    sourceByPath,
    owner.source.filename,
    "decodeDevelopmentFacts",
    packageRoot,
  );

  if (
    initializationDecoderImport?.localName !== "decodeDevelopmentRootInitializationV6" ||
    factsImport?.localName !== "decodeDevelopmentFacts" ||
    factsImport.source !== initializationDecoderImport.source ||
    hasNestedBindingName(owner.fn, factsImport.localName) ||
    hasNestedBindingName(owner.fn, initializationDecoderImport.localName) ||
    !verifyManagedInitializationBootstrapBoundary(
      bootstrapBody,
      bootstrapStatements,
      windowName,
      developmentName,
      initializationDecoderImport.localName,
    )
  )
    return false;

  const initializationDecoderProgram = parseManagedProgram(
    initializationDecoderImport.source.filename,
    initializationDecoderImport.source.source,
  );
  const initializationAssetReaderImport = findCapturedImport(
    snapshot,
    sourceByPath,
    initializationDecoderImport.source.filename,
    "readResolvedGeneratedAssets",
    packageRoot,
  );

  if (
    initializationDecoderProgram.diagnostics.length > 0 ||
    !verifyManagedInitializationDecoderSource(
      initializationDecoderProgram.program,
      initializationDecoderImport.source.source,
    ) ||
    initializationAssetReaderImport?.localName !== "readResolvedGeneratedAssets"
  )
    return false;

  const initializationAssetReaderProgram = parseManagedProgram(
    initializationAssetReaderImport.source.filename,
    initializationAssetReaderImport.source.source,
  );

  if (
    initializationAssetReaderProgram.diagnostics.length > 0 ||
    !exactReadResolvedGeneratedAssetsBody(initializationAssetReaderProgram.program)
  )
    return false;

  const handleOffer = handleOfferBinding.function;
  const handleBody = astRecord(handleOffer.body);
  const handleStatements = directStatements(handleOffer.body);
  const expectedName = functionParameterName(handleOffer, 0);
  const offerName = functionParameterName(handleOffer, 1);
  const planName = functionParameterName(handleOffer, 2);

  if (
    !handleBody ||
    !handleStatements ||
    !expectedName ||
    !offerName ||
    !planName ||
    handleOffer.async !== true
  )
    return false;

  const generatedAssetsVariable = namedVariableDeclarator(bootstrapBody, "generatedAssets");
  const generatedAssetsName = "generatedAssets";
  const generatedAssetsCall = astRecord(generatedAssetsVariable?.variable.init);
  const generatedAssetsArgs = astArray(generatedAssetsCall?.arguments) ?? [];

  if (
    generatedAssetsVariable?.declaration.kind !== "const" ||
    generatedAssetsCall?.type !== "CallExpression" ||
    astIdentifierName(generatedAssetsCall.callee) !== "snapshotGeneratedAssets" ||
    expressionShape(generatedAssetsArgs[0]) !== `${optionsName}.generatedAssets`
  )
    return false;

  const definitionsURLVariable = namedVariableDeclarator(handleBody, "definitionsURL");
  const definitionsURLCall = astRecord(definitionsURLVariable?.variable.init);
  const definitionsURLArgs = astArray(definitionsURLCall?.arguments) ?? [];

  if (
    definitionsURLVariable?.declaration.kind !== "const" ||
    definitionsURLCall?.type !== "CallExpression" ||
    astIdentifierName(definitionsURLCall.callee) !== "generatedAssetURL" ||
    expressionShape(definitionsURLArgs[0]) !== `${windowName}.location.origin` ||
    expressionShape(definitionsURLArgs[1]) !== generatedAssetsName ||
    expressionShape(definitionsURLArgs[2]) !== `${offerName}.definitionsAsset`
  )
    return false;

  const urlDeclarationIndex = handleStatements.findIndex((statement) =>
    (astArray(statement.declarations) ?? []).some(
      (declaration) => astIdentifierName(astRecord(declaration)?.id) === "definitionsURL",
    ),
  );

  if (urlDeclarationIndex < 0) return false;

  const expectedCurrent = functionParameterName(handleOffer, 0)!;
  const initialIndex = ifWithTerms(
    handleStatements,
    "||",
    [
      `!current(${expectedCurrent})`,
      `(${offerName}.root!==${developmentName}.root)`,
      `(${offerName}.connection!==${expectedCurrent}.connection.id)`,
    ],
    urlDeclarationIndex,
  );
  const baseMismatchIndex = ifWithExactTest(
    handleStatements,
    `!samePublication(${offerName}.base,accepted)`,
    urlDeclarationIndex,
  );
  const nextPublicationIndex = ifWithExactTest(
    handleStatements,
    `!nextPublication(${offerName}.base,${offerName}.candidate)`,
    urlDeclarationIndex,
  );
  const reloadOnlyIndex = ifWithExactTest(
    handleStatements,
    `(${offerName}.kind==="reload-only")`,
    urlDeclarationIndex,
  );
  const incompatibleTerms = [
    `(${developmentName}.kind!=="compatible")`,
    "!controller",
    "!bridge",
    "!plan",
    "!generatedAssets",
  ];
  const compatibleIndex = ifWithTerms(
    handleStatements,
    "||",
    incompatibleTerms,
    urlDeclarationIndex,
  );
  const baseVariable = namedVariableDeclarator(handleBody, "base");
  const baseCall = astRecord(baseVariable?.variable.init);
  const baseIndex = handleStatements.findIndex((statement) =>
    (astArray(statement.declarations) ?? []).some(
      (declaration) => astIdentifierName(astRecord(declaration)?.id) === "base",
    ),
  );
  const baseCurrentIndex = ifWithTerms(
    handleStatements,
    "||",
    ["!base", "!bridge.isCurrent(base)"],
    urlDeclarationIndex,
  );

  if (
    initialIndex === undefined ||
    baseMismatchIndex === undefined ||
    nextPublicationIndex === undefined ||
    reloadOnlyIndex === undefined ||
    compatibleIndex === undefined ||
    baseIndex < 0 ||
    baseCurrentIndex === undefined ||
    !(
      initialIndex < baseMismatchIndex &&
      baseMismatchIndex < nextPublicationIndex &&
      nextPublicationIndex < reloadOnlyIndex &&
      reloadOnlyIndex < compatibleIndex &&
      compatibleIndex < baseIndex &&
      baseIndex < baseCurrentIndex &&
      baseCurrentIndex < urlDeclarationIndex
    ) ||
    baseVariable?.declaration.kind !== "const" ||
    baseCall?.type !== "CallExpression" ||
    expressionShape(baseCall) !== "controller.readBase()" ||
    handleStatements
      .slice(0, urlDeclarationIndex)
      .some((statement) => hasAwaitOutsideNestedFunctions(statement))
  )
    return false;

  const transitionVariable = namedVariableDeclarator(handleBody, "transition");
  const transitionObject = astRecord(transitionVariable?.variable.init);
  const candidateAttemptVariable = namedVariableDeclarator(handleBody, "candidateAttempt");
  const candidateAttemptObject = astRecord(candidateAttemptVariable?.variable.init);
  const candidateVariable = namedVariableDeclarator(handleBody, "candidate");
  const candidateObject = astRecord(candidateVariable?.variable.init);

  if (
    transitionVariable?.declaration.kind !== "const" ||
    transitionObject?.type !== "ObjectExpression" ||
    candidateAttemptVariable?.declaration.kind !== "const" ||
    candidateAttemptObject?.type !== "ObjectExpression" ||
    candidateVariable?.declaration.kind !== "const" ||
    candidateObject?.type !== "ObjectExpression"
  )
    return false;

  const transitionProperties = Object.fromEntries(
    (astArray(transitionObject.properties) ?? []).flatMap((item) => {
      const property = astRecord(item);
      const name = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

      return property && name ? [[name, property.value]] : [];
    }),
  );

  if (
    Object.keys(transitionProperties).length !== 5 ||
    expressionShape(transitionProperties.root) !== `${developmentName}.root` ||
    expressionShape(transitionProperties.offer) !== `${offerName}.offer` ||
    expressionShape(transitionProperties.connection) !== `${offerName}.connection` ||
    expressionShape(transitionProperties.base) !== `${offerName}.base` ||
    expressionShape(transitionProperties.candidate) !== `${offerName}.candidate`
  )
    return false;

  const candidateAttemptProperties = astArray(candidateAttemptObject.properties) ?? [];

  if (
    candidateAttemptProperties.length !== 3 ||
    !candidateAttemptProperties.some(
      (item) =>
        astRecord(item)?.type === "SpreadElement" &&
        expressionShape(astRecord(item)?.argument) === expectedName,
    ) ||
    !candidateAttemptProperties.some((item) => {
      const property = astRecord(item);
      const name = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

      return (
        property !== undefined &&
        name === "transition" &&
        expressionShape(property.value) === "transition"
      );
    }) ||
    !candidateAttemptProperties.some((item) => {
      const property = astRecord(item);
      const name = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

      return (
        property !== undefined && name === "offer" && expressionShape(property.value) === offerName
      );
    })
  )
    return false;

  const candidateIndex = handleStatements.findIndex((statement) =>
    (astArray(statement.declarations) ?? []).some(
      (declaration) => astIdentifierName(astRecord(declaration)?.id) === "candidate",
    ),
  );
  const attemptAssignmentIndex = handleStatements.findIndex((statement) => {
    const expression = astRecord(statement.expression);

    return (
      statement.type === "ExpressionStatement" &&
      expression?.type === "AssignmentExpression" &&
      expressionShape(expression.left) === "attempt" &&
      expressionShape(expression.right) === "candidateAttempt"
    );
  });
  const transitionIndex = handleStatements.findIndex((statement) =>
    (astArray(statement.declarations) ?? []).some(
      (declaration) => astIdentifierName(astRecord(declaration)?.id) === "transition",
    ),
  );
  const candidateAttemptIndex = handleStatements.findIndex((statement) =>
    (astArray(statement.declarations) ?? []).some(
      (declaration) => astIdentifierName(astRecord(declaration)?.id) === "candidateAttempt",
    ),
  );

  if (
    candidateIndex <= urlDeclarationIndex ||
    transitionIndex <= urlDeclarationIndex ||
    candidateAttemptIndex <= transitionIndex ||
    attemptAssignmentIndex <= candidateAttemptIndex ||
    candidateIndex <= attemptAssignmentIndex ||
    handleStatements
      .slice(urlDeclarationIndex, candidateIndex + 1)
      .some((statement) => hasAwaitOutsideNestedFunctions(statement))
  )
    return false;

  const loader = objectFunctionMember(candidateObject, "loadDefinitions");
  const loaderBody = loader && directStatements(loader.body);
  const loaderCapabilities = functionParameterName(loader, 0);
  const signalName = functionParameterName(loader, 1);
  const loaderPortName = functionParameterName(loader, 2);
  const loaderPermitName = functionParameterName(loader, 3);

  if (
    !loader ||
    loader.async !== true ||
    !loaderBody ||
    loaderBody.length !== 16 ||
    !loaderCapabilities ||
    !signalName ||
    !loaderPortName ||
    !loaderPermitName
  )
    return false;

  const currentBinding = namedVariableFunction(bootstrapBody, "current");
  const rootLiveBinding = namedVariableFunction(bootstrapBody, "rootLive");
  const currentParam = functionParameterName(currentBinding?.function, 0);
  const currentTerms =
    currentBinding && logicalTerms(functionBodyExpression(currentBinding.function), "&&");
  const rootTerms =
    rootLiveBinding && logicalTerms(functionBodyExpression(rootLiveBinding.function), "&&");
  const expectedCurrentTerms = currentParam
    ? [
        "rootLive()",
        `(connection===${currentParam}.connection)`,
        `(attempt===${currentParam})`,
        `!${currentParam}.controller.signal.aborted`,
        `samePublication(accepted,${currentParam}.publication)`,
      ]
    : [];

  if (
    !currentBinding ||
    !rootLiveBinding ||
    !currentTerms ||
    !sameStrings([...currentTerms].sort(), [...expectedCurrentTerms].sort()) ||
    !rootTerms ||
    !sameStrings(
      [...rootTerms].sort(),
      [
        "(runtime!==undefined)",
        "!closed",
        "!runtime.owner.signal.aborted",
        "runtime.owner.isDispatchEligible()",
      ].sort(),
    )
  )
    return false;

  const module = owner.program;
  const definitionsImports = (astArray(module.body) ?? [])
    .map(astRecord)
    .filter(
      (statement) =>
        statement?.type === "ImportDeclaration" &&
        astStringLiteral(statement.source) === developmentDefinitionsRequest,
    );
  const definitionsImport = definitionsImports[0];
  const definitionsBindings = astArray(definitionsImport?.specifiers);
  const definitionsBinding = astRecord(definitionsBindings?.[0]);

  if (
    definitionsImports.length !== 1 ||
    !definitionsImport ||
    definitionsImport.importKind === "type" ||
    hasUnsupportedImportAttributes(definitionsImport) ||
    definitionsBindings?.length !== 1 ||
    definitionsBinding?.type !== "ImportSpecifier" ||
    definitionsBinding.importKind === "type" ||
    astIdentifierName(definitionsBinding.imported) !== developmentDefinitionsImport ||
    astIdentifierName(definitionsBinding.local) !== developmentDefinitionsImport ||
    functionHasParameterName(owner.fn, developmentDefinitionsImport) ||
    hasNestedBindingName(owner.fn, developmentDefinitionsImport) ||
    callExpressionsNamed(owner.fn, developmentDefinitionsImport).length !== 1
  )
    return false;

  const lifecycleIssuerNames = [
    "createDevelopmentRetentionRoot",
    "createDevelopmentRootStartupLifecycle",
    "bindDevelopmentRootStartupLifecyclePromise",
    "closeDevelopmentRootAdmissions",
    "recordDevelopmentRootStartupResourceCreated",
    "recordDevelopmentRootStartupResourceCreationFailure",
    "recordDevelopmentRootStartupResourceRelease",
    "recordDevelopmentRootStartupOwnerCreated",
    "recordDevelopmentRootStartupOwnerCreationFailure",
    "recordDevelopmentRootStartupFailure",
    "recordDevelopmentRootStartupOwnerSyncDisposal",
    "recordDevelopmentRootStartupOwnerJoin",
    "recordDevelopmentRootStartupOwnerNoJoin",
    "recordDevelopmentRootStartupOwnerJoinSettlement",
    "recordDevelopmentRootStartupSucceeded",
    "observeDevelopmentRootLifecycle",
    "recordDevelopmentRootDisposalStartFailure",
    "invokeDevelopmentDefinitionsFactory",
    "registerDevelopmentReceiver",
  ] as const;
  const lifecycleIssuerImports = lifecycleIssuerNames.map((name) =>
    findCapturedImport(snapshot, sourceByPath, owner.source.filename, name, packageRoot),
  );
  const lifecycleRetentionSource = lifecycleIssuerImports[0]?.source;
  const startupResourceImports = [
    findCapturedImport(
      snapshot,
      sourceByPath,
      owner.source.filename,
      "reserveNavigation",
      packageRoot,
    ),
    findCapturedImport(
      snapshot,
      sourceByPath,
      owner.source.filename,
      "installHistoryTracking",
      packageRoot,
    ),
    findCapturedImport(
      snapshot,
      sourceByPath,
      owner.source.filename,
      "createRuntimeRoot",
      packageRoot,
    ),
    findCapturedImport(
      snapshot,
      sourceByPath,
      owner.source.filename,
      "createFilesystemRouter",
      packageRoot,
    ),
  ];
  const ownerCleanupImport = findCapturedImport(
    snapshot,
    sourceByPath,
    owner.source.filename,
    "readOwnerCleanupDisposition",
    packageRoot,
  );

  if (
    lifecycleIssuerImports.some(
      (captured, index) =>
        !captured ||
        captured.localName !== lifecycleIssuerNames[index] ||
        captured.source.filename !== lifecycleRetentionSource?.filename ||
        captured.source.source !== lifecycleRetentionSource?.source,
    ) ||
    startupResourceImports.some(
      (captured, index) =>
        captured?.localName !==
        [
          "reserveNavigation",
          "installHistoryTracking",
          "createRuntimeRoot",
          "createFilesystemRouter",
        ][index],
    ) ||
    ownerCleanupImport?.localName !== "readOwnerCleanupDisposition"
  )
    return false;

  if (
    !lifecycleRetentionSource ||
    !verifyDevelopmentDefinitionsFactoryHelper(lifecycleRetentionSource)
  )
    return false;

  if (!verifyDevelopmentStartupUseWiring(module, bootstrapBody, windowName, developmentName))
    return false;

  const samePublicationFunctions = namedFunctionDeclarations(module, "samePublication");
  const nextPublicationFunctions = namedFunctionDeclarations(module, "nextPublication");
  const samePublicationParams =
    samePublicationFunctions[0] &&
    [0, 1].map((index) => functionParameterName(samePublicationFunctions[0], index));
  const nextPublicationParams =
    nextPublicationFunctions[0] &&
    [0, 1].map((index) => functionParameterName(nextPublicationFunctions[0], index));
  const samePublicationTerms =
    samePublicationFunctions[0] &&
    logicalTerms(functionBodyExpression(samePublicationFunctions[0]), "&&");
  const nextPublicationTerms =
    nextPublicationFunctions[0] &&
    logicalTerms(functionBodyExpression(nextPublicationFunctions[0]), "&&");

  if (
    samePublicationFunctions.length !== 1 ||
    nextPublicationFunctions.length !== 1 ||
    !samePublicationParams?.[0] ||
    !samePublicationParams[1] ||
    !nextPublicationParams?.[0] ||
    !nextPublicationParams[1] ||
    !samePublicationTerms ||
    !nextPublicationTerms ||
    !sameStrings(
      [...samePublicationTerms].sort(),
      [
        `(${samePublicationParams[0]}.epoch===${samePublicationParams[1]}.epoch)`,
        `(${samePublicationParams[0]}.sequence===${samePublicationParams[1]}.sequence)`,
        `(${samePublicationParams[0]}.buildIdentity===${samePublicationParams[1]}.buildIdentity)`,
      ].sort(),
    ) ||
    !sameStrings(
      [...nextPublicationTerms].sort(),
      [
        `(${nextPublicationParams[0]}.epoch===${nextPublicationParams[1]}.epoch)`,
        `(${nextPublicationParams[0]}.sequence<Number.MAX_SAFE_INTEGER)`,
        `(${nextPublicationParams[1]}.sequence===(${nextPublicationParams[0]}.sequence+1))`,
      ].sort(),
    )
  )
    return false;

  const candidateAttemptName = "candidateAttempt";
  const abortGuardTerms = [`!current(${candidateAttemptName})`, `${signalName}.aborted`];
  const portGuard = astRecord(loaderBody[0]);
  const portGuardTerms =
    portGuard?.type === "IfStatement" ? logicalTerms(portGuard.test, "||") : undefined;
  const sitesVariable = namedVariableDeclarator(loader, "sites");
  const sitesFilter = astRecord(sitesVariable?.variable.init);
  const filterArguments = astArray(sitesFilter?.arguments) ?? [];
  const filterCallback = functionLike(filterArguments[0]);
  const filterParameter = functionParameterName(filterCallback, 0);
  const sitesGuard = astRecord(loaderBody[2]);
  const sitesGuardTerms =
    sitesGuard?.type === "IfStatement" ? logicalTerms(sitesGuard.test, "||") : undefined;
  const definitionsSiteVariable = namedVariableDeclarator(loader, "definitionsSite");
  const definitionsSiteURLVariable = namedVariableDeclarator(loader, "definitionsSiteURL");
  const siteURLTry = astRecord(loaderBody[5]);
  const siteURLTryBody = directStatements(siteURLTry?.block);
  const siteURLAssign = astRecord(siteURLTryBody?.[0]?.expression);
  const siteURLGuard = astRecord(loaderBody[6]);
  const siteURLGuardTerms =
    siteURLGuard?.type === "IfStatement" ? logicalTerms(siteURLGuard.test, "||") : undefined;
  const ticketVariable = namedVariableDeclarator(loader, "ticket");
  const originalVariable = namedVariableDeclarator(loader, "original");
  const importTry = astRecord(loaderBody[9]);
  const importTryBody = directStatements(importTry?.block);
  const importAssign = astRecord(importTryBody?.[0]?.expression);
  const nativeImportCall = astRecord(importAssign?.right);
  const nativeImportArguments = astArray(nativeImportCall?.arguments);
  const importCatch = astRecord(importTry?.handler);
  const importCatchStatements = directStatements(importCatch?.body);
  const reportTry = astRecord(importCatchStatements?.[0]);
  const reportTryBody = directStatements(reportTry?.block);
  const reportTryExpression = astRecord(reportTryBody?.[0]?.expression);
  const reportCatch = astRecord(reportTry?.handler);
  const reportCatchStatements = directStatements(reportCatch?.body);
  const observeTry = astRecord(loaderBody[10]);
  const observeTryBody = directStatements(observeTry?.block);
  const observeExpression = astRecord(observeTryBody?.[0]?.expression);
  const observeCatch = astRecord(observeTry?.handler);
  const observeCatchStatements = directStatements(observeCatch?.body);
  const loadedDeclaration = astRecord(loaderBody[11]);
  const loadedDeclarators = astArray(loadedDeclaration?.declarations) ?? [];
  const loadedDeclarator =
    loadedDeclarators.length === 1 ? astRecord(loadedDeclarators[0]) : undefined;
  const loadedName = astIdentifierName(loadedDeclarator?.id);
  const awaitExpression = astRecord(loadedDeclarator?.init);
  const postImportGuard = astRecord(loaderBody[12]);
  const postImportGuardTerms =
    postImportGuard?.type === "IfStatement" ? logicalTerms(postImportGuard.test, "||") : undefined;
  const resultGuard = astRecord(loaderBody[13]);
  const resultGuardTerms =
    resultGuard?.type === "IfStatement" ? logicalTerms(resultGuard.test, "||") : undefined;
  const actualFactoryVariable = namedVariableDeclarator(loader, "actualFactory");
  const actualFactoryCall = astRecord(actualFactoryVariable?.variable.init);
  const resultReturn = astRecord(loaderBody[15]);
  const resultInvocation = astRecord(resultReturn?.argument);
  const resultInvocationArguments = astArray(resultInvocation?.arguments) ?? [];
  const values = astRecord(resultInvocationArguments[3]);
  const resultInvocationValues =
    values?.type === "ArrayExpression" ? astArray(values.elements) : undefined;
  const importCause = astIdentifierName(importCatch?.param);

  if (
    !sameStrings(
      [...(portGuardTerms ?? [])].sort(),
      [`!${loaderPortName}`, `!${loaderPermitName}`].sort(),
    ) ||
    portGuard?.type !== "IfStatement" ||
    !hasReturnOrThrow(portGuard) ||
    sitesVariable?.declaration.kind !== "const" ||
    sitesFilter?.type !== "CallExpression" ||
    expressionShape(sitesFilter.callee) !== "offer.nativeImportSites.filter" ||
    !filterCallback ||
    !filterParameter ||
    expressionShape(filterCallback.body) !==
      `(${filterParameter}.siteId===offer.definitionsImportSiteId)` ||
    sitesGuard?.type !== "IfStatement" ||
    !hasReturnOrThrow(sitesGuard) ||
    !sameStrings([...(sitesGuardTerms ?? [])].sort(), ["(sites.length!==1)"].sort()) ||
    definitionsSiteVariable?.declaration.kind !== "const" ||
    expressionShape(definitionsSiteVariable.variable.init) !== "sites[0]" ||
    definitionsSiteURLVariable?.declaration.kind !== "let" ||
    siteURLTry?.type !== "TryStatement" ||
    siteURLTryBody?.length !== 1 ||
    siteURLAssign?.type !== "AssignmentExpression" ||
    siteURLAssign.operator !== "=" ||
    expressionShape(siteURLAssign.left) !== "definitionsSiteURL" ||
    expressionShape(siteURLAssign.right) !== "new URL(definitionsSite.href,window.location.href)" ||
    siteURLGuard?.type !== "IfStatement" ||
    !hasReturnOrThrow(siteURLGuard) ||
    !sameStrings(
      [...(siteURLGuardTerms ?? [])].sort(),
      [
        "(definitionsSiteURL.href!==definitionsURL.href)",
        "(definitionsSiteURL.origin!==definitionsURL.origin)",
        "(definitionsSite.assetAttemptId!==offer.offer)",
      ].sort(),
    ) ||
    ticketVariable?.declaration.kind !== "const" ||
    expressionShape(ticketVariable.variable.init) !==
      `${loaderPortName}.reserve(${loaderPermitName},definitionsSite.siteId)` ||
    originalVariable?.declaration.kind !== "let" ||
    originalVariable.variable.init != null ||
    importTry?.type !== "TryStatement" ||
    importTryBody?.length !== 1 ||
    importAssign?.type !== "AssignmentExpression" ||
    importAssign.operator !== "=" ||
    expressionShape(importAssign.left) !== "original" ||
    nativeImportCall?.type !== "CallExpression" ||
    nativeImportCall.optional === true ||
    astIdentifierName(nativeImportCall.callee) !== developmentDefinitionsImport ||
    nativeImportArguments?.length !== 1 ||
    astIdentifierName(nativeImportArguments[0]) !== "definitionsURL" ||
    !importCause ||
    importCatchStatements?.length !== 2 ||
    reportTry?.type !== "TryStatement" ||
    reportTryBody?.length !== 1 ||
    expressionShape(reportTryExpression) !== `${loaderPortName}.threw(ticket,${importCause})` ||
    (reportCatchStatements?.length ?? 0) !== 0 ||
    importCatchStatements?.[1]?.type !== "ThrowStatement" ||
    expressionShape(astRecord(importCatchStatements[1]!.argument)) !== importCause ||
    observeTry?.type !== "TryStatement" ||
    observeTryBody?.length !== 1 ||
    expressionShape(observeExpression) !== `${loaderPortName}.observe(ticket,original)` ||
    (observeCatchStatements?.length ?? 0) !== 0 ||
    loadedDeclaration?.type !== "VariableDeclaration" ||
    loadedDeclaration.kind !== "const" ||
    !loadedName ||
    awaitExpression?.type !== "AwaitExpression" ||
    expressionShape(awaitExpression.argument) !== "original" ||
    !sameStrings([...(postImportGuardTerms ?? [])].sort(), abortGuardTerms.sort()) ||
    postImportGuard?.type !== "IfStatement" ||
    !hasReturnOrThrow(postImportGuard) ||
    !sameStrings(
      [...(resultGuardTerms ?? [])].sort(),
      [
        `(typeof ${loadedName}!=="object")`,
        `(${loadedName}===null)`,
        `!("createDefinitions"in${loadedName})`,
        `(typeof ${loadedName}.createDefinitions!=="function")`,
      ].sort(),
    ) ||
    resultGuard?.type !== "IfStatement" ||
    !hasReturnOrThrow(resultGuard) ||
    !actualFactoryVariable ||
    actualFactoryVariable.declaration !== loaderBody[14] ||
    actualFactoryVariable.declaration.kind !== "const" ||
    expressionShape(actualFactoryCall) !== `${loadedName}.createDefinitions` ||
    resultReturn?.type !== "ReturnStatement" ||
    resultInvocation?.type !== "CallExpression" ||
    expressionShape(resultInvocation.callee) !== "invokeDevelopmentDefinitionsFactory" ||
    resultInvocationArguments.length !== 4 ||
    expressionShape(resultInvocationArguments[0]) !== loaderPortName ||
    expressionShape(resultInvocationArguments[1]) !== loadedName ||
    expressionShape(resultInvocationArguments[2]) !== "actualFactory" ||
    resultInvocationValues?.length !== 3 ||
    expressionShape(resultInvocationValues[0]) !== loaderCapabilities ||
    expressionShape(resultInvocationValues[1]) !== `${developmentName}.runtimeEntry` ||
    expressionShape(resultInvocationValues[2]) !== loaderPortName ||
    callExpressionsNamed(loader, "invokeDevelopmentDefinitionsFactory").length !== 1
  )
    return false;

  const generatedAssetImport = findCapturedImport(
    snapshot,
    sourceByPath,
    owner.source.filename,
    "generatedAssetURL",
    packageRoot,
  );
  const decodeImport = findCapturedImport(
    snapshot,
    sourceByPath,
    owner.source.filename,
    "decodeDevelopmentEventText",
    packageRoot,
  );
  const assetReaderImport = findCapturedImport(
    snapshot,
    sourceByPath,
    owner.source.filename,
    "readResolvedGeneratedAssets",
    packageRoot,
  );

  if (
    !generatedAssetImport ||
    !decodeImport ||
    !assetReaderImport ||
    generatedAssetImport.localName !== "generatedAssetURL" ||
    decodeImport.localName !== "decodeDevelopmentEventText" ||
    decodeImport.source !== initializationDecoderImport.source ||
    hasNestedBindingName(owner.fn, decodeImport.localName) ||
    assetReaderImport.localName !== "readResolvedGeneratedAssets" ||
    key(initializationAssetReaderImport.source.filename) !==
      key(assetReaderImport.source.filename) ||
    initializationAssetReaderImport.source.source !== assetReaderImport.source.source
  )
    return false;

  const generatedAssetProgram = parseManagedProgram(
    generatedAssetImport.source.filename,
    generatedAssetImport.source.source,
  ).program;
  const decodeProgram = parseManagedProgram(
    decodeImport.source.filename,
    decodeImport.source.source,
  ).program;
  const assetReaderProgram = parseManagedProgram(
    assetReaderImport.source.filename,
    assetReaderImport.source.source,
  ).program;
  const generatedAssetFunction = namedFunctionDeclarations(
    generatedAssetProgram,
    "generatedAssetURL",
  );
  const decodeFunction = namedFunctionDeclarations(decodeProgram, "decodeDevelopmentEvent");
  const decodeUpdateFunction = namedFunctionDeclarations(decodeProgram, "decodeDevelopmentUpdate");
  const assetReaderFunction = namedFunctionDeclarations(
    assetReaderProgram,
    "readResolvedGeneratedAssets",
  );
  const snapshotAssetsFunction = namedFunctionDeclarations(module, "snapshotGeneratedAssets");
  const startupAssetsCall = bootstrapStatements.some((statement) => {
    const variable = astArray(statement.declarations)
      ?.map(astRecord)
      .find((item) => astIdentifierName(item?.id) === generatedAssetsName);

    return (
      variable !== undefined &&
      expressionShape(variable.init) === `snapshotGeneratedAssets(${optionsName}.generatedAssets)`
    );
  });

  if (
    generatedAssetFunction.length !== 1 ||
    decodeFunction.length !== 1 ||
    decodeUpdateFunction.length !== 1 ||
    assetReaderFunction.length !== 1 ||
    snapshotAssetsFunction.length !== 1 ||
    !startupAssetsCall ||
    !isGeneratedAssetURLBody(generatedAssetProgram, generatedAssetImport.source.source) ||
    !exactOwnRecordBody(assetReaderProgram) ||
    !exactReadRootBody(assetReaderProgram) ||
    !exactReadResolvedGeneratedAssetsBody(assetReaderProgram) ||
    !exactWireRecordBody(decodeProgram) ||
    !exactCanonicalAssetPathBody(decodeProgram) ||
    !functionCatchesAndReturnsUndefined(decodeFunction[0]!) ||
    !functionCatchesAndReturnsUndefined(decodeUpdateFunction[0]!) ||
    namedFunctionDeclarations(decodeProgram, "canonicalAssetPath").length !== 1 ||
    functionHasParameterName(decodeFunction[0], "exactWireRecord") ||
    functionHasParameterName(decodeUpdateFunction[0], "exactWireRecord") ||
    functionHasParameterName(decodeFunction[0], "decodeDevelopmentUpdate") ||
    functionHasParameterName(decodeUpdateFunction[0], "canonicalAssetPath") ||
    namedVariableDeclarator(decodeFunction[0]!, "exactWireRecord") !== undefined ||
    namedVariableDeclarator(decodeFunction[0]!, "decodeDevelopmentUpdate") !== undefined ||
    namedVariableDeclarator(decodeUpdateFunction[0]!, "exactWireRecord") !== undefined ||
    namedVariableDeclarator(decodeUpdateFunction[0]!, "canonicalAssetPath") !== undefined ||
    hasNestedBindingName(decodeFunction[0]!, "exactWireRecord") ||
    hasNestedBindingName(decodeFunction[0]!, "decodeDevelopmentUpdate") ||
    hasNestedBindingName(decodeUpdateFunction[0]!, "exactWireRecord") ||
    hasNestedBindingName(decodeUpdateFunction[0]!, "canonicalAssetPath") ||
    callExpressionsNamed(decodeUpdateFunction[0]!, "canonicalAssetPath").length !== 1 ||
    !guardedCallReturnsUndefined(
      decodeUpdateFunction[0],
      "canonicalAssetPath",
      "record.definitionsAsset",
    ) ||
    !exactSnapshotGeneratedAssetsBody(module, assetReaderImport.localName) ||
    functionHasParameterName(handleOffer, generatedAssetImport.localName) ||
    namedVariableDeclarator(handleBody, generatedAssetImport.localName) !== undefined ||
    hasNestedBindingName(handleBody, generatedAssetImport.localName) ||
    functionHasParameterName(owner.fn, "snapshotGeneratedAssets") ||
    namedVariableDeclarator(bootstrapBody, "snapshotGeneratedAssets") !== undefined ||
    !containsCallNamed(generatedAssetFunction[0], "NativeURL") ||
    !containsCallNamed(decodeFunction[0], "exactWireRecord") ||
    !containsCallNamed(decodeFunction[0], "decodeDevelopmentUpdate") ||
    !containsCallNamed(decodeUpdateFunction[0], "exactWireRecord") ||
    !containsCallNamed(assetReaderFunction[0], "ownRecord") ||
    !containsCallNamed(snapshotAssetsFunction[0], "readResolvedGeneratedAssets")
  )
    return false;

  return verifyManagedEventDispatch(
    owner.source,
    bootstrapBody,
    decodeProgram,
    decodeImport.source,
  );
}

// The current V6 listener admits and queues data before dispatch. The V5 authority listener
// lives in a separate bootstrap and cannot establish admission for this loader.
function verifyManagedEventDispatch(
  source: CapturedModuleSource,
  body: AstRecord,
  protocol: AstRecord,
  decoder: CapturedModuleSource,
): boolean {
  const start = namedVariableFunction(body, "startOffer");
  const processEvent = namedVariableFunction(body, "processDevelopmentEvent");
  const flush = namedVariableFunction(body, "flushPendingMessages");
  const attach = namedVariableFunction(body, "attachConnection");
  const connect = namedVariableFunction(body, "connect");
  const parser = namedFunctionDeclarations(protocol, "parseDuplicateSafeJson");
  const text = namedFunctionDeclarations(protocol, "decodeDevelopmentEventText");
  const js = source.filename.endsWith(".js");

  if (
    !start ||
    !processEvent ||
    !flush ||
    !attach ||
    !connect ||
    parser.length !== 1 ||
    text.length !== 1 ||
    decoder.filename.endsWith(".js") !== js ||
    !containsCallNamed(text[0], "parseDuplicateSafeJson") ||
    !containsCallNamed(text[0], "decodeDevelopmentEvent") ||
    callExpressionsNamed(body, "handleOffer").length !== 1 ||
    callExpressionsNamed(body, "startOffer").length !== 2 ||
    callExpressionsNamed(body, "processDevelopmentEvent").length !== 2 ||
    callExpressionsNamed(body, "attachConnection").length !== 2 ||
    callExpressionsNamed(body, "decodeDevelopmentEventText").length !== 1 ||
    !containsCallNamed(attach.function, "decodeDevelopmentEventText") ||
    !containsCallNamed(attach.function, "processDevelopmentEvent") ||
    !containsCallNamed(flush.function, "processDevelopmentEvent") ||
    !containsCallNamed(processEvent.function, "startOffer") ||
    !containsCallNamed(start.function, "handleOffer")
  )
    return false;

  const excerpt = (input: CapturedModuleSource, first: AstRecord, last = first) =>
    digestText(
      input.source.slice(astSpan(first).start, astSpan(last).end).replaceAll("\r\n", "\n"),
    );

  // Retain exact duplicate-key refusal, admission, queued and live delivery, and rejection observation.
  return (
    excerpt(decoder, parser[0]!) ===
      (js
        ? "sha256-43a73875d5b2623f5b0fb88c1b41b004ff6a352f93f8ca5341fed1ea8986252c"
        : "sha256-f5575c894f1104a41224bab5e4cab5615c61ddd1ec40c3f71486d9d31c30484e") &&
    excerpt(decoder, text[0]!) ===
      (js
        ? "sha256-faa8ca19d03539f85871d2aab8785f624d93c0bf46b1cf167b1fbd2cad3d8f19"
        : "sha256-53893b2a196656157e30ab1231fc56a24617431d9238bea646c5201f14a140b6") &&
    excerpt(source, start.declaration, connect.declaration) ===
      (js
        ? "sha256-a789dcbf01170cf8211fc0d8f658467693db20eda26d8bdc575b31197977b7cf"
        : "sha256-65ddd1b9fc012a2f2652f33c6ff05eb0f5dd84b33d6e2b5b70f31b285e2bab5e")
  );
}

function verifyDevelopmentDefinitionsFactoryHelper(source: {
  readonly filename: string;
  readonly source: string;
}): boolean {
  const parsed = parseManagedProgram(source.filename, source.source);

  if (parsed.diagnostics.length !== 0) return false;
  const functions = namedFunctionDeclarations(
    parsed.program,
    "invokeDevelopmentDefinitionsFactory",
  );
  const helper = functions.length === 1 ? functions[0] : undefined;
  const body = helper && directStatements(helper.body);
  const readObject = (value: unknown): Map<string, unknown> | undefined => {
    const object = astRecord(value);

    if (object?.type !== "ObjectExpression") return undefined;
    const result = new Map<string, unknown>();

    for (const item of astArray(object.properties) ?? []) {
      const property = astRecord(item);
      const name = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

      if (!property || !name || property.type === "SpreadElement" || result.has(name))
        return undefined;

      result.set(name, property.value ?? property.key);
    }

    return result;
  };
  const sameKeys = (value: Map<string, unknown> | undefined, names: readonly string[]): boolean =>
    value !== undefined && value.size === names.length && names.every((name) => value.has(name));
  const assignmentShape = (value: unknown): string | undefined => {
    const assignment = astRecord(value);
    const left =
      assignment?.type === "AssignmentExpression" && assignment.operator === "="
        ? expressionShape(assignment.left)
        : undefined;
    const right =
      assignment?.type === "AssignmentExpression" && assignment.operator === "="
        ? expressionShape(assignment.right)
        : undefined;

    return left !== undefined && right !== undefined ? `${left}=${right}` : undefined;
  };
  const unwrap = (value: unknown): unknown => {
    let current = astRecord(value);

    while (
      current &&
      ["TSAsExpression", "TSTypeAssertion", "ParenthesizedExpression"].includes(
        String(current.type),
      )
    )
      current = astRecord(current.expression);

    return current;
  };
  const binding = helper && namedVariableDeclarator(helper, "binding");
  const bindingCall = astRecord(binding?.variable.init);
  const invalid = astRecord(body?.[1]);
  const flattenLogical = (value: unknown, operator: "||"): unknown[] => {
    const node = astRecord(value);

    if (node?.type === "LogicalExpression" && node.operator === operator)
      return [...flattenLogical(node.left, operator), ...flattenLogical(node.right, operator)];

    return [value];
  };
  const invalidTerms =
    invalid?.type === "IfStatement" ? flattenLogical(invalid.test, "||") : undefined;
  const invalidSomeTerms =
    invalidTerms?.filter((term) => {
      const negation = astRecord(term);
      const call = astRecord(negation?.argument);
      const callee = astRecord(call?.callee);

      return (
        negation?.type === "UnaryExpression" &&
        negation.operator === "!" &&
        call?.type === "CallExpression" &&
        callee?.type === "MemberExpression" &&
        expressionShape(callee.object) === "actualArguments" &&
        astIdentifierName(callee.property) === "some"
      );
    }) ?? [];
  const invalidSomeCall = astRecord(astRecord(invalidSomeTerms[0])?.argument);
  const invalidSomeCallback = functionLike(unwrap(astArray(invalidSomeCall?.arguments)?.[0]));
  const invalidSomeParameter = functionParameterName(invalidSomeCallback, 0);
  const invalidBody = ifConsequentNodes(invalid!);
  const invalidCause = declarationInitializer(
    invalidBody?.[0] ?? (Object.create(null) as AstRecord),
    "cause",
  );
  const invalidCauseArguments = astArray(astRecord(invalidCause)?.arguments) ?? [];
  const invalidAdmission = astRecord(invalidBody?.[1]);
  const invalidAdmissionCall = astRecord(ifConsequentNodes(invalidAdmission!)?.[0]?.expression);
  const invalidThrow = astRecord(invalidBody?.[2]);
  const originBinding = helper && namedVariableDeclarator(helper, "originBinding");
  const originBindingCall = astRecord(unwrap(originBinding?.variable.init));
  const originBindingArguments = astArray(originBindingCall?.arguments) ?? [];
  const scope = helper && namedVariableDeclarator(helper, "scope");
  const scopeObject = readObject(scope?.variable.init);
  const factoryOrigin = helper && namedVariableDeclarator(helper, "factoryOrigin");
  const factoryOriginObject = readObject(factoryOrigin?.variable.init);
  const factoryOriginOrigins = astRecord(factoryOriginObject?.get("origins"));
  const factoryOriginOriginsArguments = astArray(factoryOriginOrigins?.arguments) ?? [];
  const factoryOriginOriginsArray = astRecord(factoryOriginOriginsArguments[0]);
  const factoryOriginOriginRecord = astRecord(astArray(factoryOriginOriginsArray?.elements)?.[0]);
  const factoryOriginOriginArguments = astArray(factoryOriginOriginRecord?.arguments) ?? [];
  const originRegistration = astRecord(body?.[5]?.expression);
  const activeScopePush = astRecord(body?.[6]?.expression);
  const result = helper && namedVariableDeclarator(helper, "result");
  const invokeTry = astRecord(body?.[8]);
  const invokeTryBody = directStatements(invokeTry?.block);
  const invokeAssignment = astRecord(invokeTryBody?.[0]?.expression);
  const finallyBody = directStatements(invokeTry?.finalizer);
  const scopeClosed = finallyBody?.[0]?.expression;
  const scopeIndex = declarationInitializer(
    finallyBody?.[1] ?? (Object.create(null) as AstRecord),
    "index",
  );
  const scopeRemoval = astRecord(finallyBody?.[2]);
  const scopeRemovalCall = astRecord(ifConsequentNodes(scopeRemoval!)?.[0]?.expression);
  const outstandingSpanGuard = astRecord(finallyBody?.[3]);
  const outstandingSpanBody = directStatements(outstandingSpanGuard?.consequent);
  const outstandingSpanCause = declarationInitializer(
    outstandingSpanBody?.[0] ?? (Object.create(null) as AstRecord),
    "cause",
  );
  const outstandingSpanFor = astRecord(outstandingSpanBody?.[1]);
  const outstandingSpanBinding = astRecord(outstandingSpanFor?.left);
  const outstandingSpanDeclarators = astArray(outstandingSpanBinding?.declarations) ?? [];
  const outstandingSpanDeclarator = astRecord(outstandingSpanDeclarators[0]);
  const outstandingSpanForBodyNode = astRecord(outstandingSpanFor?.body);
  const outstandingSpanForBody =
    outstandingSpanForBodyNode?.type === "ExpressionStatement"
      ? [outstandingSpanForBodyNode]
      : directStatements(outstandingSpanForBodyNode);
  const outstandingSpanDebtCall = astRecord(outstandingSpanForBody?.[0]?.expression);
  const outstandingSpanClear = outstandingSpanBody?.[2]?.expression;
  const returned = astRecord(body?.[9]);
  const capturedApply = namedVariableDeclarator(parsed.program, "nativeReflectApply");
  const portBindings = namedVariableDeclarator(parsed.program, "moduleUsePortBindings");
  const originBindings = namedVariableDeclarator(parsed.program, "originBindings");
  const activeFactories = namedVariableDeclarator(
    parsed.program,
    "activeDevelopmentDefinitionFactories",
  );

  if (
    !helper ||
    functions.length !== 1 ||
    helper.async === true ||
    helper.generator === true ||
    body?.length !== 10 ||
    [0, 1, 2, 3].map((index) => functionParameterName(helper, index)).join("\0") !==
      "actualPort\0actualReceiver\0actualFactory\0actualArguments" ||
    binding?.declaration.kind !== "const" ||
    !callExpressionHasArguments(bindingCall, "moduleUsePortBindings.get", ["actualPort"]) ||
    invalid?.type !== "IfStatement" ||
    !invalidTerms ||
    invalidTerms.length !== 5 ||
    invalidSomeTerms.length !== 1 ||
    !invalidSomeCallback ||
    invalidSomeCallback.async === true ||
    !invalidSomeParameter ||
    expressionShape(unwrap(functionBodyExpression(invalidSomeCallback))) !==
      `(${invalidSomeParameter}===actualPort)` ||
    !sameStrings(
      invalidTerms
        .filter((term) => term !== invalidSomeTerms[0])
        .map((term) => expressionShape(term) ?? "")
        .sort(),
      [
        "!binding",
        "!actualReceiver",
        '(typeof actualFactory!=="function")',
        "!Array.isArray(actualArguments)",
      ].sort(),
    ) ||
    invalidBody?.length !== 3 ||
    astRecord(invalidCause)?.type !== "NewExpression" ||
    expressionShape(astRecord(invalidCause)?.callee) !== "TypeError" ||
    invalidCauseArguments.length !== 1 ||
    astStringLiteral(invalidCauseArguments[0]) !==
      "Definitions factory call requires its exact issued module-use port and callable" ||
    invalidAdmission?.type !== "IfStatement" ||
    expressionShape(invalidAdmission.test) !== "binding" ||
    ifConsequentNodes(invalidAdmission)?.length !== 1 ||
    !callExpressionHasArguments(invalidAdmissionCall, "markObservationDebt", [
      "binding.root",
      "binding.membership",
      "actualFactory",
      "cause",
    ]) ||
    invalidThrow?.type !== "ThrowStatement" ||
    expressionShape(invalidThrow.argument) !== "cause" ||
    originBinding?.declaration.kind !== "const" ||
    originBindingCall?.type !== "CallExpression" ||
    expressionShape(originBindingCall.callee) !== "Object.freeze" ||
    originBindingArguments.length !== 1 ||
    astRecord(originBindingArguments[0])?.type !== "ObjectExpression" ||
    scope?.declaration.kind !== "const" ||
    !sameKeys(scopeObject, [
      "port",
      "binding",
      "actualFactory",
      "originBinding",
      "activeSpans",
      "closed",
    ]) ||
    expressionShape(scopeObject?.get("port")) !== "actualPort" ||
    expressionShape(scopeObject?.get("binding")) !== "binding" ||
    expressionShape(scopeObject?.get("actualFactory")) !== "actualFactory" ||
    expressionShape(scopeObject?.get("originBinding")) !== "originBinding" ||
    astRecord(scopeObject?.get("activeSpans"))?.type !== "ArrayExpression" ||
    (astArray(astRecord(scopeObject?.get("activeSpans"))?.elements) ?? []).length !== 0 ||
    expressionShape(scopeObject?.get("closed")) !== "false" ||
    factoryOrigin?.declaration.kind !== "const" ||
    !sameKeys(factoryOriginObject, [
      "root",
      "binding",
      "origins",
      "sourceMembership",
      "sourceAttempt",
      "originBinding",
      "actualFactory",
      "definitionFactoryScope",
    ]) ||
    expressionShape(factoryOriginObject?.get("root")) !== "binding.root" ||
    expressionShape(factoryOriginObject?.get("binding")) !== "binding" ||
    expressionShape(factoryOriginObject?.get("sourceMembership")) !== "binding.membership" ||
    expressionShape(factoryOriginObject?.get("sourceAttempt")) !== "binding.attempt" ||
    factoryOriginOrigins?.type !== "CallExpression" ||
    expressionShape(factoryOriginOrigins.callee) !== "Object.freeze" ||
    factoryOriginOriginsArguments.length !== 1 ||
    factoryOriginOriginsArray?.type !== "ArrayExpression" ||
    (astArray(factoryOriginOriginsArray.elements) ?? []).length !== 1 ||
    factoryOriginOriginRecord?.type !== "CallExpression" ||
    expressionShape(factoryOriginOriginRecord.callee) !== "originRecord" ||
    factoryOriginOriginArguments.length !== 2 ||
    expressionShape(factoryOriginOriginArguments[0]) !== "binding.root" ||
    expressionShape(factoryOriginOriginArguments[1]) !== "binding.sourceAssetAttemptId" ||
    expressionShape(factoryOriginObject?.get("originBinding")) !== "originBinding" ||
    expressionShape(factoryOriginObject?.get("actualFactory")) !== "actualFactory" ||
    expressionShape(factoryOriginObject?.get("definitionFactoryScope")) !== "scope" ||
    !callExpressionHasArguments(originRegistration, "originBindings.set", [
      "originBinding",
      "factoryOrigin",
    ]) ||
    !callExpressionHasArguments(activeScopePush, "activeDevelopmentDefinitionFactories.push", [
      "scope",
    ]) ||
    portBindings?.declaration.kind !== "const" ||
    expressionShape(portBindings.variable.init) !== "new WeakMap()" ||
    originBindings?.declaration.kind !== "const" ||
    expressionShape(originBindings.variable.init) !== "new WeakMap()" ||
    activeFactories?.declaration.kind !== "const" ||
    astRecord(activeFactories.variable.init)?.type !== "ArrayExpression" ||
    (astArray(astRecord(activeFactories.variable.init)?.elements) ?? []).length !== 0 ||
    result?.declaration.kind !== "let" ||
    result.variable.init != null ||
    invokeTry?.type !== "TryStatement" ||
    invokeTryBody?.length !== 1 ||
    invokeTry.finalizer == null ||
    finallyBody?.length !== 4 ||
    invokeAssignment?.type !== "AssignmentExpression" ||
    expressionShape(invokeAssignment.left) !== "result" ||
    !callExpressionHasArguments(unwrap(invokeAssignment.right), "nativeReflectApply", [
      "actualFactory",
      "actualReceiver",
      "Array.from(actualArguments)",
    ]) ||
    capturedApply?.declaration.kind !== "const" ||
    expressionShape(capturedApply.variable.init) !== "Reflect.apply" ||
    assignmentShape(scopeClosed) !== "scope.closed=true" ||
    !callExpressionHasArguments(scopeIndex, "activeDevelopmentDefinitionFactories.lastIndexOf", [
      "scope",
    ]) ||
    scopeRemoval?.type !== "IfStatement" ||
    expressionShape(scopeRemoval.test) !== "(index!==-1)" ||
    ifConsequentNodes(scopeRemoval)?.length !== 1 ||
    !callExpressionHasArguments(scopeRemovalCall, "activeDevelopmentDefinitionFactories.splice", [
      "index",
      "1",
    ]) ||
    outstandingSpanGuard?.type !== "IfStatement" ||
    expressionShape(outstandingSpanGuard.test) !== "scope.activeSpans.length" ||
    outstandingSpanGuard.alternate != null ||
    outstandingSpanBody?.length !== 3 ||
    !newExpressionHasArguments(outstandingSpanCause, "TypeError", [
      '"Definitions factory returned while generated source spans remained active"',
    ]) ||
    outstandingSpanFor?.type !== "ForOfStatement" ||
    outstandingSpanBinding?.type !== "VariableDeclaration" ||
    outstandingSpanBinding.kind !== "const" ||
    outstandingSpanDeclarators.length !== 1 ||
    astIdentifierName(outstandingSpanDeclarator?.id) !== "span" ||
    expressionShape(outstandingSpanFor.right) !== "scope.activeSpans" ||
    outstandingSpanForBody?.length !== 1 ||
    !callExpressionHasArguments(outstandingSpanDebtCall, "markObservationDebt", [
      "binding.root",
      "span.sourceMembership",
      "actualFactory",
      "cause",
    ]) ||
    assignmentShape(outstandingSpanClear) !== "scope.activeSpans.length=0" ||
    returned?.type !== "ReturnStatement" ||
    expressionShape(returned.argument) !== "result"
  )
    return false;

  return true;
}

function verifyDevelopmentStartupConnection(program: AstRecord): boolean {
  const functions = namedFunctionDeclarations(program, "openDevelopmentConnection");

  if (functions.length !== 1) return false;
  const open = functions[0]!;
  const parameters = [0, 1, 2, 3, 4, 5, 6, 7].map((index) => functionParameterName(open, index));
  const body = directStatements(open.body);
  const endpoint = namedVariableDeclarator(open, "endpoint");
  const endpointNew = astRecord(endpoint?.variable.init);
  const endpointArguments = astArray(endpointNew?.arguments) ?? [];
  const endpointInput = astRecord(endpointArguments[0]);
  const endpointInputTest = astRecord(endpointInput?.test);
  const endpointProtocol = astRecord(body?.[1]?.expression);
  const endpointConnection = astRecord(body?.[2]?.expression);
  const trackStartup = namedVariableDeclarator(open, "trackStartupResource");
  const trackStartupFunction = functionLike(trackStartup?.variable.init);
  const startupBudgetGuard = astRecord(body?.[4]);
  const startupBudgetBody = ifConsequentNodes(startupBudgetGuard!);
  const startupBudgetThrow = astRecord(startupBudgetBody?.[0]?.argument);
  const startupBudgetArguments = astArray(startupBudgetThrow?.arguments) ?? [];
  const sourceDeclaration = astRecord(body?.[5]);
  const sourceTry = astRecord(body?.[6]);
  const sourceTryBody = directStatements(sourceTry?.block);
  const sourceAssignment = astRecord(sourceTryBody?.[0]?.expression);
  const sourceConstructor = astRecord(sourceAssignment?.right);
  const sourceConstructorArguments = astArray(sourceConstructor?.arguments) ?? [];
  const sourceCatch = astRecord(sourceTry?.handler);
  const sourceCatchBody = directStatements(sourceCatch?.body);
  const sourceCreationRecord = astRecord(sourceCatchBody?.[0]);
  const sourceCreated = astRecord(body?.[7]);
  const sourceCreatedCall = astRecord(ifConsequentNodes(sourceCreated!)?.[0]?.expression);
  const controlTransportDeclaration = astRecord(body?.[8]);
  const transportTry = astRecord(body?.[9]);
  const transportTryBody = directStatements(transportTry?.block);
  const transportAssignment = astRecord(transportTryBody?.[0]?.expression);
  const transportCatch = astRecord(transportTry?.handler);
  const transportCatchBody = directStatements(transportCatch?.body);
  const cleanupFailureDeclaration = astRecord(transportCatchBody?.[0]);
  const cleanupFailureDeclarators = astArray(cleanupFailureDeclaration?.declarations) ?? [];
  const cleanupFailureDeclarator = astRecord(cleanupFailureDeclarators[0]);
  const cleanupTry = astRecord(transportCatchBody?.[1]);
  const cleanupTryBody = directStatements(cleanupTry?.block);
  const cleanupCloseCall = astRecord(cleanupTryBody?.[0]?.expression);
  const cleanupCloseArguments = astArray(cleanupCloseCall?.arguments) ?? [];
  const cleanupCloseArray = astRecord(cleanupCloseArguments[2]);
  const cleanupCatch = astRecord(cleanupTry?.handler);
  const cleanupCatchBody = directStatements(cleanupCatch?.body);
  const cleanupFailureAssignment = astRecord(cleanupCatchBody?.[0]?.expression);
  const transportReleaseGuard = astRecord(transportCatchBody?.[2]);
  const transportReleaseCall = astRecord(
    ifConsequentNodes(transportReleaseGuard!)?.[0]?.expression,
  );
  const transportReleaseArguments = astArray(transportReleaseCall?.arguments) ?? [];
  const transportReleaseOutcome = astRecord(transportReleaseArguments[3]);
  const transportReleaseOutcomeTest = astRecord(transportReleaseOutcome?.test);

  function readObjectFromConnection(value: unknown): Map<string, unknown> | undefined {
    const object = astRecord(value);

    if (object?.type !== "ObjectExpression") return undefined;
    const result = new Map<string, unknown>();

    for (const item of astArray(object.properties) ?? []) {
      const property = astRecord(item);
      const name = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

      if (!property || !name || property.type === "SpreadElement" || result.has(name))
        return undefined;

      result.set(name, property.value ?? property.key);
    }

    return result;
  }
  const transportReleaseReturned = readObjectFromConnection(transportReleaseOutcome?.consequent);
  const transportReleaseThrew = readObjectFromConnection(transportReleaseOutcome?.alternate);
  const cleanupFailureGuard = astRecord(transportCatchBody?.[3]);
  const cleanupFailureGuardThrow = astRecord(
    ifConsequentNodes(cleanupFailureGuard!)?.[0]?.argument,
  );
  const cleanupFailureGuardArguments = astArray(cleanupFailureGuardThrow?.arguments) ?? [];
  const transportRethrow = astRecord(transportCatchBody?.[4]);
  const cleanupFailureArray = astRecord(cleanupFailureGuardArguments[0]);
  const cleanupFailureValues = astArray(cleanupFailureArray?.elements) ?? [];
  const cleanupFailureAggregateCause = readObjectFromConnection(cleanupFailureGuardArguments[2]);
  const connectionReturn = astRecord(body?.[10]);
  const returned = astRecord(connectionReturn?.argument);
  const closeFunction = returned && objectFunctionMember(returned, "close");
  const closeBody = directStatements(closeFunction?.body);
  const closeTry = astRecord(closeBody?.[0]);
  const closeTryBody = directStatements(closeTry?.block);
  const closeCall = astRecord(closeTryBody?.[0]?.expression);
  const closeCallArguments = astArray(closeCall?.arguments) ?? [];
  const closeCallArray = astRecord(closeCallArguments[2]);
  const closeCatch = astRecord(closeTry?.handler);
  const closeCatchBody = directStatements(closeCatch?.body);
  const closeCatchRelease = astRecord(closeCatchBody?.[0]);
  const closeCatchReleaseCall = astRecord(ifConsequentNodes(closeCatchRelease!)?.[0]?.expression);
  const closeCatchReleaseArguments = astArray(closeCatchReleaseCall?.arguments) ?? [];
  const closeCatchReleaseOutcome = readObjectFromConnection(closeCatchReleaseArguments[3]);
  const closeCatchThrow = astRecord(closeCatchBody?.[1]);
  const closeRelease = astRecord(closeBody?.[1]);
  const closeReleaseCall = astRecord(ifConsequentNodes(closeRelease!)?.[0]?.expression);
  const closeReleaseArguments = astArray(closeReleaseCall?.arguments) ?? [];
  const closeReleaseOutcome = readObjectFromConnection(closeReleaseArguments[3]);
  const unwrap = (value: unknown): unknown => {
    let current = astRecord(value);

    while (
      current &&
      [
        "TSAsExpression",
        "TSTypeAssertion",
        "TSNonNullExpression",
        "ParenthesizedExpression",
      ].includes(String(current.type))
    )
      current = astRecord(current.expression);

    return current;
  };
  const shape = (value: unknown): string | undefined => {
    const node = astRecord(value);

    if (!node) return undefined;

    if (
      [
        "TSAsExpression",
        "TSTypeAssertion",
        "TSNonNullExpression",
        "ParenthesizedExpression",
      ].includes(String(node.type))
    )
      return shape(node.expression);

    if (node.type === "MemberExpression") {
      const object = shape(node.object);
      const property =
        node.computed === true
          ? shape(node.property)
          : (astIdentifierName(node.property) ?? astStringLiteral(node.property));

      return object === undefined || property === undefined
        ? undefined
        : node.computed === true
          ? `${object}[${property}]`
          : `${object}.${property}`;
    }

    return expressionShape(node);
  };
  const callMatches = (
    value: unknown,
    callee: string,
    expectedArguments: readonly string[],
  ): boolean => {
    const call = astRecord(value);

    if (call?.type !== "CallExpression" || expressionShape(call.callee) !== callee) return false;
    const args = astArray(call.arguments) ?? [];

    return (
      args.length === expectedArguments.length &&
      args.every((argument, index) => shape(unwrap(argument)) === expectedArguments[index])
    );
  };

  const readObject = (value: unknown): Map<string, unknown> | undefined => {
    const object = astRecord(value);

    if (object?.type !== "ObjectExpression") return undefined;
    const result = new Map<string, unknown>();

    for (const item of astArray(object.properties) ?? []) {
      const property = astRecord(item);
      const name = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

      if (!property || !name || property.type === "SpreadElement" || result.has(name))
        return undefined;

      result.set(name, property.value ?? property.key);
    }

    return result;
  };
  const sameKeys = (value: Map<string, unknown> | undefined, names: readonly string[]): boolean =>
    value !== undefined && value.size === names.length && names.every((name) => value.has(name));
  const assignmentShape = (value: unknown): string | undefined => {
    const assignment = astRecord(value);

    if (assignment?.type !== "AssignmentExpression" || assignment.operator !== "=")
      return undefined;

    const left = shape(assignment.left);
    const right = shape(assignment.right);

    return left !== undefined && right !== undefined ? `${left}=${right}` : undefined;
  };
  const openReturnObject = readObject(returned);

  return (
    open.async !== true &&
    open.generator !== true &&
    body?.length === 11 &&
    parameters.join("\0") ===
      "window\0control\0eventsURL\0connectionId\0EventSourceConstructor\0closeEventSource\0isInitial\0startup" &&
    endpoint?.declaration.kind === "const" &&
    endpointNew?.type === "NewExpression" &&
    expressionShape(endpointNew.callee) === "URL" &&
    endpointArguments.length === 2 &&
    endpointInput?.type === "ConditionalExpression" &&
    endpointInputTest?.type === "BinaryExpression" &&
    endpointInputTest.operator === "instanceof" &&
    expressionShape(endpointInputTest.left) === "eventsURL" &&
    expressionShape(endpointInputTest.right) === "URL" &&
    expressionShape(endpointInput.consequent) === "eventsURL.href" &&
    expressionShape(endpointInput.alternate) === "eventsURL" &&
    expressionShape(endpointArguments[1]) === "window.location.href" &&
    callExpressionHasArguments(endpointProtocol, "endpoint.searchParams.set", [
      '"protocol"',
      "String(DEVELOPMENT_UPDATE_PROTOCOL_VERSION)",
    ]) &&
    callExpressionHasArguments(endpointConnection, "endpoint.searchParams.set", [
      '"connection"',
      "connectionId",
    ]) &&
    trackStartup?.declaration.kind === "const" &&
    trackStartupFunction !== undefined &&
    trackStartupFunction.async !== true &&
    (astArray(trackStartupFunction.params) ?? []).length === 0 &&
    sameStrings(
      [...(logicalTerms(functionBodyExpression(trackStartupFunction), "&&") ?? [])].sort(),
      ["(startup!==undefined)", "startup.active()"].sort(),
    ) &&
    startupBudgetGuard?.type === "IfStatement" &&
    expressionShape(startupBudgetGuard.test) ===
      "!canPrepareDevelopmentControlTransport(control,connectionId)" &&
    startupBudgetGuard.alternate == null &&
    startupBudgetBody?.length === 1 &&
    startupBudgetBody[0]?.type === "ThrowStatement" &&
    startupBudgetThrow?.type === "NewExpression" &&
    expressionShape(startupBudgetThrow.callee) === "RangeError" &&
    startupBudgetArguments.length === 1 &&
    astStringLiteral(startupBudgetArguments[0]) ===
      "Development connection identity cannot fit the canonical V6 ACK" &&
    sourceDeclaration?.type === "VariableDeclaration" &&
    sourceDeclaration.kind === "let" &&
    (astArray(sourceDeclaration.declarations) ?? []).length === 1 &&
    astIdentifierName(astRecord(astArray(sourceDeclaration.declarations)?.[0])?.id) === "source" &&
    astRecord(astArray(sourceDeclaration.declarations)?.[0])?.init == null &&
    sourceTry?.type === "TryStatement" &&
    sourceTry.finalizer == null &&
    sourceTryBody?.length === 1 &&
    sourceAssignment?.type === "AssignmentExpression" &&
    sourceAssignment.operator === "=" &&
    expressionShape(sourceAssignment.left) === "source" &&
    sourceConstructor?.type === "NewExpression" &&
    expressionShape(sourceConstructor.callee) === "EventSourceConstructor" &&
    sourceConstructorArguments.length === 1 &&
    expressionShape(sourceConstructorArguments[0]) === "endpoint.href" &&
    sourceCatch?.type === "CatchClause" &&
    sourceCatchBody?.length === 2 &&
    sourceCreationRecord?.type === "IfStatement" &&
    expressionShape(sourceCreationRecord.test) === "trackStartupResource()" &&
    callMatches(
      ifConsequentNodes(sourceCreationRecord)?.[0]?.expression,
      "recordDevelopmentRootStartupResourceCreationFailure",
      ["startup.lifecycle", '"connection"', astIdentifierName(sourceCatch.param) ?? ""],
    ) &&
    sourceCatchBody[1]?.type === "ThrowStatement" &&
    expressionShape(sourceCatchBody[1]!.argument) === astIdentifierName(sourceCatch.param) &&
    sourceCreated?.type === "IfStatement" &&
    expressionShape(sourceCreated.test) === "trackStartupResource()" &&
    callMatches(sourceCreatedCall, "recordDevelopmentRootStartupResourceCreated", [
      "startup.lifecycle",
      '"connection"',
      "source",
    ]) &&
    controlTransportDeclaration?.type === "VariableDeclaration" &&
    controlTransportDeclaration.kind === "let" &&
    (astArray(controlTransportDeclaration.declarations) ?? []).length === 1 &&
    astIdentifierName(astRecord(astArray(controlTransportDeclaration.declarations)?.[0])?.id) ===
      "controlTransport" &&
    astRecord(astArray(controlTransportDeclaration.declarations)?.[0])?.init == null &&
    transportTry?.type === "TryStatement" &&
    transportTry.finalizer == null &&
    transportTryBody?.length === 1 &&
    transportAssignment?.type === "AssignmentExpression" &&
    transportAssignment.operator === "=" &&
    expressionShape(transportAssignment.left) === "controlTransport" &&
    callExpressionHasArguments(transportAssignment.right, "prepareDevelopmentControlTransport", [
      "control",
      "source",
      "connectionId",
    ]) &&
    transportCatch?.type === "CatchClause" &&
    astIdentifierName(transportCatch.param) === "cause" &&
    transportCatchBody?.length === 5 &&
    cleanupFailureDeclaration?.type === "VariableDeclaration" &&
    cleanupFailureDeclaration.kind === "let" &&
    cleanupFailureDeclarators.length === 1 &&
    astIdentifierName(cleanupFailureDeclarator?.id) === "cleanupFailure" &&
    cleanupFailureDeclarator?.init == null &&
    cleanupTry?.type === "TryStatement" &&
    cleanupTry.finalizer == null &&
    cleanupTryBody?.length === 1 &&
    cleanupCloseCall?.type === "CallExpression" &&
    expressionShape(cleanupCloseCall.callee) === "Reflect.apply" &&
    cleanupCloseArguments.length === 3 &&
    shape(cleanupCloseArguments[0]) === "closeEventSource" &&
    shape(cleanupCloseArguments[1]) === "source" &&
    cleanupCloseArray?.type === "ArrayExpression" &&
    (astArray(cleanupCloseArray.elements) ?? []).length === 0 &&
    cleanupCatch?.type === "CatchClause" &&
    astIdentifierName(cleanupCatch.param) === "failure" &&
    cleanupCatchBody?.length === 1 &&
    assignmentShape(cleanupFailureAssignment) === "cleanupFailure=failure" &&
    transportReleaseGuard?.type === "IfStatement" &&
    expressionShape(transportReleaseGuard.test) === "trackStartupResource()" &&
    transportReleaseGuard.alternate == null &&
    ifConsequentNodes(transportReleaseGuard)?.length === 1 &&
    transportReleaseCall?.type === "CallExpression" &&
    expressionShape(transportReleaseCall.callee) ===
      "recordDevelopmentRootStartupResourceRelease" &&
    transportReleaseArguments.length === 4 &&
    shape(transportReleaseArguments[0]) === "startup.lifecycle" &&
    astStringLiteral(transportReleaseArguments[1]) === "connection" &&
    expressionShape(transportReleaseArguments[2]) === "source" &&
    transportReleaseOutcome?.type === "ConditionalExpression" &&
    expressionShape(transportReleaseOutcomeTest) === "(cleanupFailure===undefined)" &&
    sameKeys(transportReleaseReturned, ["state"]) &&
    astStringLiteral(transportReleaseReturned?.get("state")) === "returned" &&
    sameKeys(transportReleaseThrew, ["state", "cause"]) &&
    astStringLiteral(transportReleaseThrew?.get("state")) === "threw" &&
    expressionShape(transportReleaseThrew?.get("cause")) === "cleanupFailure" &&
    cleanupFailureGuard?.type === "IfStatement" &&
    expressionShape(cleanupFailureGuard.test) === "(cleanupFailure!==undefined)" &&
    cleanupFailureGuard.alternate == null &&
    ifConsequentNodes(cleanupFailureGuard)?.length === 1 &&
    cleanupFailureGuardThrow?.type === "NewExpression" &&
    expressionShape(cleanupFailureGuardThrow.callee) === "AggregateError" &&
    cleanupFailureGuardArguments.length === 3 &&
    cleanupFailureArray?.type === "ArrayExpression" &&
    cleanupFailureValues.length === 2 &&
    expressionShape(cleanupFailureValues[0]) === "cause" &&
    expressionShape(cleanupFailureValues[1]) === "cleanupFailure" &&
    astStringLiteral(cleanupFailureGuardArguments[1]) ===
      "Development connection setup and cleanup failed" &&
    sameKeys(cleanupFailureAggregateCause, ["cause"]) &&
    expressionShape(cleanupFailureAggregateCause?.get("cause")) === "cause" &&
    transportRethrow?.type === "ThrowStatement" &&
    expressionShape(transportRethrow.argument) === "cause" &&
    sameKeys(openReturnObject, [
      "id",
      "endpoint",
      "source",
      "controlTransport",
      "isInitial",
      "registered",
      "close",
    ]) &&
    expressionShape(openReturnObject?.get("id")) === "connectionId" &&
    expressionShape(openReturnObject?.get("endpoint")) === "endpoint" &&
    expressionShape(openReturnObject?.get("source")) === "source" &&
    expressionShape(openReturnObject?.get("controlTransport")) === "controlTransport" &&
    expressionShape(openReturnObject?.get("isInitial")) === "isInitial" &&
    expressionShape(openReturnObject?.get("registered")) === "false" &&
    closeFunction !== undefined &&
    closeFunction.async !== true &&
    closeFunction.generator !== true &&
    (astArray(closeFunction.params) ?? []).length === 0 &&
    closeBody?.length === 2 &&
    closeTry?.type === "TryStatement" &&
    closeTry.finalizer == null &&
    closeTryBody?.length === 1 &&
    closeCall?.type === "CallExpression" &&
    expressionShape(closeCall.callee) === "Reflect.apply" &&
    closeCallArguments.length === 3 &&
    shape(closeCallArguments[0]) === "closeEventSource" &&
    shape(closeCallArguments[1]) === "source" &&
    closeCallArray?.type === "ArrayExpression" &&
    (astArray(closeCallArray.elements) ?? []).length === 0 &&
    closeCatch?.type === "CatchClause" &&
    astIdentifierName(closeCatch.param) === "cause" &&
    closeCatchBody?.length === 2 &&
    closeCatchRelease?.type === "IfStatement" &&
    expressionShape(closeCatchRelease.test) === "trackStartupResource()" &&
    closeCatchRelease.alternate == null &&
    ifConsequentNodes(closeCatchRelease)?.length === 1 &&
    closeCatchReleaseCall?.type === "CallExpression" &&
    expressionShape(closeCatchReleaseCall.callee) ===
      "recordDevelopmentRootStartupResourceRelease" &&
    closeCatchReleaseArguments.length === 4 &&
    shape(closeCatchReleaseArguments[0]) === "startup.lifecycle" &&
    astStringLiteral(closeCatchReleaseArguments[1]) === "connection" &&
    expressionShape(closeCatchReleaseArguments[2]) === "source" &&
    sameKeys(closeCatchReleaseOutcome, ["state", "cause"]) &&
    astStringLiteral(closeCatchReleaseOutcome?.get("state")) === "threw" &&
    expressionShape(closeCatchReleaseOutcome?.get("cause")) === "cause" &&
    closeCatchThrow?.type === "ThrowStatement" &&
    expressionShape(closeCatchThrow.argument) === "cause" &&
    closeRelease?.type === "IfStatement" &&
    expressionShape(closeRelease.test) === "trackStartupResource()" &&
    closeRelease.alternate == null &&
    ifConsequentNodes(closeRelease)?.length === 1 &&
    closeReleaseCall?.type === "CallExpression" &&
    expressionShape(closeReleaseCall.callee) === "recordDevelopmentRootStartupResourceRelease" &&
    closeReleaseArguments.length === 4 &&
    shape(closeReleaseArguments[0]) === "startup.lifecycle" &&
    astStringLiteral(closeReleaseArguments[1]) === "connection" &&
    expressionShape(closeReleaseArguments[2]) === "source" &&
    sameKeys(closeReleaseOutcome, ["state"]) &&
    astStringLiteral(closeReleaseOutcome?.get("state")) === "returned"
  );
}

function verifyDevelopmentPreCoreFailureBoundary(bootstrapBody: AstRecord): boolean {
  const failureVariable = namedVariableDeclarator(bootstrapBody, "failBeforeCore");
  const failure = functionLike(failureVariable?.variable.init);
  const body = directStatements(failure?.body);

  function unwrapStartup(value: unknown): unknown {
    let current = astRecord(value);

    while (
      current &&
      ["TSAsExpression", "TSTypeAssertion", "ParenthesizedExpression"].includes(
        String(current.type),
      )
    )
      current = astRecord(current.expression);

    return current;
  }
  function readObjectFromStartup(value: unknown): Map<string, unknown> | undefined {
    const object = astRecord(value);

    if (object?.type !== "ObjectExpression") return undefined;
    const result = new Map<string, unknown>();

    for (const item of astArray(object.properties) ?? []) {
      const property = astRecord(item);
      const name = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

      if (!property || !name || property.type === "SpreadElement" || result.has(name))
        return undefined;

      result.set(name, property.value ?? property.key);
    }

    return result;
  }
  function assignmentShapeStartup(value: unknown): string | undefined {
    const assignment = astRecord(value);

    if (assignment?.type !== "AssignmentExpression" || assignment.operator !== "=")
      return undefined;

    const left = expressionShape(assignment.left);
    const right = expressionShape(assignment.right);

    return left !== undefined && right !== undefined ? `${left}=${right}` : undefined;
  }
  const causeName = functionParameterName(failure, 0);
  const failures = namedVariableDeclarator(failure!, "failures");
  const failuresArray = astRecord(failures?.variable.init);
  const failuresElements = astArray(failuresArray?.elements) ?? [];
  const recordTry = astRecord(body?.[1]);
  const recordTryBody = directStatements(recordTry?.block);
  const recordCall = astRecord(recordTryBody?.[0]?.expression);
  const recordCatch = astRecord(recordTry?.handler);
  const recordCatchBody = directStatements(recordCatch?.body);
  const closeBoundary = astRecord(body?.[2]?.expression);
  const observeTry = astRecord(body?.[4]);
  const observeTryBody = directStatements(observeTry?.block);
  const observeCall = astRecord(observeTryBody?.[0]?.expression);
  const observeCatch = astRecord(observeTry?.handler);
  const observeCatchBody = directStatements(observeCatch?.body);
  const endingTry = astRecord(body?.[5]);
  const endingBody = directStatements(endingTry?.block);
  const ending = declarationInitializer(
    endingBody?.[0] ?? (Object.create(null) as AstRecord),
    "ending",
  );
  const endingCall = astRecord(ending);
  const endingRelease = astRecord(endingBody?.[1]?.expression);
  const endingReleaseArguments = astArray(endingRelease?.arguments) ?? [];
  const endingReleaseSpread = astRecord(endingReleaseArguments[0]);
  const endingPagehide = astRecord(endingBody?.[2]);
  const endingPagehideCall = astRecord(ifConsequentNodes(endingPagehide!)?.[0]?.expression);
  const settledPromise = endingBody?.[3] && declarationInitializer(endingBody[3], "settledPromise");
  const settledCall = astRecord(unwrapStartup(settledPromise));
  const settledArguments = astArray(settledCall?.arguments) ?? [];
  const settled = endingBody?.[4] && declarationInitializer(endingBody[4], "settled");
  const settledAwait = astRecord(unwrapStartup(settled));
  const settledOperations = astRecord(settledArguments[2]);
  const settledResultsLoop = astRecord(endingBody?.[5]);
  const settledResultsLoopBody = directStatements(settledResultsLoop?.body);
  const settledResultBinding = astRecord(settledResultsLoop?.left);
  const settledResultDeclarators = astArray(settledResultBinding?.declarations) ?? [];
  const settledResultDeclarator = astRecord(settledResultDeclarators[0]);
  const settledResultGuard = astRecord(settledResultsLoopBody?.[0]);
  const settledRejectedCall = astRecord(ifConsequentNodes(settledResultGuard!)?.[0]?.expression);
  const settledFulfilledGuard = astRecord(settledResultGuard?.alternate);
  const settledFulfilledCall = astRecord(
    ifConsequentNodes(settledFulfilledGuard!)?.[0]?.expression,
  );
  const endingCatch = astRecord(endingTry?.handler);
  const finishTry = astRecord(body?.[6]);
  const finishTryBody = directStatements(finishTry?.block);
  const finishCall = astRecord(finishTryBody?.[0]?.expression);
  const finishCatch = astRecord(finishTry?.handler);
  const finishCatchBody = directStatements(finishCatch?.body);
  const finalAdmissionFailures = astRecord(body?.[7]?.expression);
  const finalAdmissionArguments = astArray(finalAdmissionFailures?.arguments) ?? [];
  const finalAdmissionSpread = astRecord(finalAdmissionArguments[0]);
  const aggregateGuard = astRecord(body?.[8]);
  const aggregateThrow = astRecord(ifConsequentNodes(aggregateGuard!)?.[0]?.argument);
  const aggregateArguments = astArray(aggregateThrow?.arguments) ?? [];
  const aggregateCause = readObjectFromStartup(aggregateArguments[2]);
  const finalThrow = astRecord(body?.[9]);
  const exactFailuresPush = (value: unknown, args: readonly string[]): boolean =>
    callExpressionHasArguments(value, "failures.push", args);

  return (
    failureVariable?.declaration.kind === "const" &&
    failure?.async === true &&
    failure.generator !== true &&
    causeName === "originalFailure" &&
    body?.length === 10 &&
    failures?.declaration.kind === "const" &&
    failuresArray?.type === "ArrayExpression" &&
    failuresElements.length === 1 &&
    expressionShape(failuresElements[0]) === causeName &&
    recordTry?.type === "TryStatement" &&
    recordTry.finalizer == null &&
    recordTryBody?.length === 1 &&
    callExpressionHasArguments(recordCall, "recordDevelopmentRootStartupNeverEntered", [
      "startupLifecycleHandle",
      "startupCoreOperation",
      causeName,
    ]) &&
    recordCatch?.type === "CatchClause" &&
    recordCatchBody?.length === 1 &&
    exactFailuresPush(recordCatchBody[0]?.expression, [
      astIdentifierName(recordCatch.param) ?? "",
    ]) &&
    callExpressionHasArguments(closeBoundary, "closeStartupBoundary", [causeName]) &&
    assignmentShapeStartup(body[3]?.expression) === "startupBoundaryActive=false" &&
    observeTry?.type === "TryStatement" &&
    observeTry.finalizer == null &&
    observeTryBody?.length === 1 &&
    callExpressionHasArguments(observeCall, "observeDevelopmentRootStartupNeverEntered", [
      "startupLifecycleHandle",
      "startupCoreOperation",
      "startup.control",
    ]) &&
    observeCatch?.type === "CatchClause" &&
    observeCatchBody?.length === 1 &&
    exactFailuresPush(observeCatchBody[0]?.expression, [
      astIdentifierName(observeCatch.param) ?? "",
    ]) &&
    endingTry?.type === "TryStatement" &&
    endingTry.finalizer == null &&
    endingBody?.length === 6 &&
    callExpressionHasArguments(endingCall, "endDevelopmentControlSession", [
      "startup.control",
      causeName,
    ]) &&
    endingRelease?.type === "CallExpression" &&
    expressionShape(endingRelease.callee) === "failures.push" &&
    endingReleaseArguments.length === 1 &&
    endingReleaseSpread?.type === "SpreadElement" &&
    expressionShape(endingReleaseSpread.argument) === "ending.abortFailures" &&
    endingPagehide?.type === "IfStatement" &&
    expressionShape(endingPagehide.test) === '(ending.pagehideOutcome.state==="threw")' &&
    exactFailuresPush(endingPagehideCall, ["ending.pagehideOutcome.cause"]) &&
    settledAwait?.type === "AwaitExpression" &&
    astIdentifierName(unwrapStartup(settledAwait.argument)) === "settledPromise" &&
    settledCall?.type === "CallExpression" &&
    expressionShape(settledCall.callee) === "nativeReflectApply" &&
    settledArguments.length === 3 &&
    expressionShape(settledArguments[0]) === "nativePromiseAllSettled" &&
    expressionShape(settledArguments[1]) === "nativePromiseConstructor" &&
    settledOperations?.type === "ArrayExpression" &&
    (astArray(settledOperations.elements) ?? []).length === 1 &&
    expressionShape(astArray(settledOperations.elements)?.[0]) === "ending.operations" &&
    settledResultsLoop?.type === "ForOfStatement" &&
    settledResultBinding?.type === "VariableDeclaration" &&
    settledResultBinding.kind === "const" &&
    settledResultDeclarators.length === 1 &&
    astIdentifierName(settledResultDeclarator?.id) === "result" &&
    expressionShape(settledResultsLoop.right) === "settled" &&
    settledResultsLoopBody?.length === 1 &&
    settledResultGuard?.type === "IfStatement" &&
    expressionShape(settledResultGuard.test) === '(result.status==="rejected")' &&
    exactFailuresPush(settledRejectedCall, ["result.reason"]) &&
    settledFulfilledGuard?.type === "IfStatement" &&
    expressionShape(settledFulfilledGuard.test) === '(result.value.kind==="failed")' &&
    exactFailuresPush(settledFulfilledCall, ["result.value.cause"]) &&
    endingCatch?.type === "CatchClause" &&
    directStatements(endingCatch.body)?.length === 1 &&
    exactFailuresPush(directStatements(endingCatch.body)?.[0]?.expression, [
      astIdentifierName(endingCatch.param) ?? "",
    ]) &&
    finishTry?.type === "TryStatement" &&
    finishTry.finalizer == null &&
    finishTryBody?.length === 1 &&
    callExpressionHasArguments(finishCall, "finishDevelopmentRootStartupNeverEntered", [
      "startupLifecycleHandle",
      "startupCoreOperation",
      "startup.control",
    ]) &&
    finishCatch?.type === "CatchClause" &&
    finishCatchBody?.length === 1 &&
    exactFailuresPush(finishCatchBody[0]?.expression, [
      astIdentifierName(finishCatch.param) ?? "",
    ]) &&
    finalAdmissionFailures?.type === "CallExpression" &&
    expressionShape(finalAdmissionFailures.callee) === "failures.push" &&
    finalAdmissionArguments.length === 1 &&
    finalAdmissionSpread?.type === "SpreadElement" &&
    expressionShape(finalAdmissionSpread.argument) === "startupBoundaryFailures" &&
    aggregateGuard?.type === "IfStatement" &&
    expressionShape(aggregateGuard.test) === "(failures.length>1)" &&
    aggregateThrow?.type === "NewExpression" &&
    expressionShape(aggregateThrow.callee) === "AggregateError" &&
    aggregateArguments.length === 3 &&
    expressionShape(aggregateArguments[0]) === "failures" &&
    astStringLiteral(aggregateArguments[1]) === "Development pre-core startup and cleanup failed" &&
    readObjectFromStartup(aggregateArguments[2]) !== undefined &&
    expressionShape(readObjectFromStartup(aggregateArguments[2])?.get("cause")) === causeName &&
    aggregateCause?.size === 1 &&
    finalThrow?.type === "ThrowStatement" &&
    expressionShape(finalThrow.argument) === causeName
  );
}

function verifyDevelopmentStartupBoundaryCloser(bootstrapBody: AstRecord): boolean {
  const closeVariable = namedVariableDeclarator(bootstrapBody, "closeStartupBoundary");
  const close = functionLike(closeVariable?.variable.init);
  const reasonName = functionParameterName(close, 0);
  const body = directStatements(close?.body);
  const guard = astRecord(body?.[0]);
  const admission = astRecord(body?.[1]);
  const disconnect = astRecord(body?.[2]);
  const admissionTry = astRecord(ifConsequentNodes(admission!)?.[0]);
  const admissionTryBody = directStatements(admissionTry?.block);
  const admissionCatch = astRecord(admissionTry?.handler);
  const admissionCatchBody = directStatements(admissionCatch?.body);
  const admissionOutcome = astRecord(admissionTryBody?.[1]?.expression);
  const admissionCatchOutcome = astRecord(admissionCatchBody?.[0]?.expression);
  const admissionCatchPush = astRecord(admissionCatchBody?.[1]?.expression);
  const admissionRecord = astRecord(ifConsequentNodes(admission!)?.[1]?.expression);
  const disconnectTry = astRecord(ifConsequentNodes(disconnect!)?.[0]);
  const disconnectTryBody = directStatements(disconnectTry?.block);
  const disconnectCatch = astRecord(disconnectTry?.handler);
  const disconnectCatchBody = directStatements(disconnectCatch?.body);
  const disconnectOutcome = astRecord(disconnectTryBody?.[1]?.expression);
  const disconnectCatchOutcome = astRecord(disconnectCatchBody?.[0]?.expression);
  const disconnectCatchPush = astRecord(disconnectCatchBody?.[1]?.expression);
  const disconnectRecord = astRecord(ifConsequentNodes(disconnect!)?.[1]?.expression);
  const objectMap = (value: unknown): Map<string, unknown> | undefined => {
    const object = astRecord(value);

    if (object?.type !== "ObjectExpression") return undefined;
    const result = new Map<string, unknown>();

    for (const item of astArray(object.properties) ?? []) {
      const property = astRecord(item);
      const name = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

      if (!property || !name || property.type === "SpreadElement" || result.has(name))
        return undefined;

      result.set(name, property.value ?? property.key);
    }

    return result;
  };
  const admissionOutcomeAssignment = astRecord(admissionOutcome);
  const failedAdmissionAssignment = astRecord(admissionCatchOutcome);
  const disconnectOutcomeAssignment = astRecord(disconnectOutcome);
  const failedDisconnectAssignment = astRecord(disconnectCatchOutcome);
  const returnedAdmission = objectMap(astRecord(admissionOutcome?.right));
  const failedAdmission = objectMap(astRecord(admissionCatchOutcome?.right));
  const returnedDisconnect = objectMap(astRecord(disconnectOutcome?.right));
  const failedDisconnect = objectMap(astRecord(disconnectCatchOutcome?.right));

  return (
    closeVariable?.declaration.kind === "const" &&
    close !== undefined &&
    close.async !== true &&
    close.generator !== true &&
    reasonName === "reason" &&
    body?.length === 3 &&
    guard?.type === "IfStatement" &&
    sameStrings(
      [...(logicalTerms(guard.test, "||") ?? [])].sort(),
      ["!startupLifecycle", "!startupBoundaryActive"].sort(),
    ) &&
    guard.alternate == null &&
    hasReturnOrThrow(guard) &&
    admission?.type === "IfStatement" &&
    expressionShape(admission.test) === "!startupAdmissionOutcome" &&
    admission.alternate == null &&
    ifConsequentNodes(admission)?.length === 2 &&
    directStatements(astRecord(ifConsequentNodes(admission)?.[0])?.block)?.length === 2 &&
    admissionTry?.type === "TryStatement" &&
    admissionTry.finalizer == null &&
    admissionTryBody?.length === 2 &&
    callExpressionHasArguments(admissionTryBody[0]?.expression, "closeDevelopmentRootAdmissions", [
      "startup.retention",
    ]) &&
    admissionOutcomeAssignment?.type === "AssignmentExpression" &&
    admissionOutcomeAssignment.operator === "=" &&
    expressionShape(admissionOutcomeAssignment.left) === "startupAdmissionOutcome" &&
    admissionCatch?.type === "CatchClause" &&
    astIdentifierName(admissionCatch.param) === "cause" &&
    admissionCatchBody?.length === 2 &&
    failedAdmissionAssignment?.type === "AssignmentExpression" &&
    failedAdmissionAssignment.operator === "=" &&
    expressionShape(failedAdmissionAssignment.left) === "startupAdmissionOutcome" &&
    callExpressionHasArguments(admissionCatchPush, "startupBoundaryFailures.push", ["cause"]) &&
    callExpressionHasArguments(admissionRecord, "recordDevelopmentRootStartupAdmissionOutcome", [
      "startupLifecycle",
      "closeDevelopmentRootAdmissions",
      "startupAdmissionOutcome",
    ]) &&
    disconnect?.type === "IfStatement" &&
    expressionShape(disconnect.test) === "!startupDisconnectOutcome" &&
    disconnect.alternate == null &&
    ifConsequentNodes(disconnect)?.length === 2 &&
    directStatements(astRecord(ifConsequentNodes(disconnect)?.[0])?.block)?.length === 2 &&
    disconnectTry?.type === "TryStatement" &&
    disconnectTry.finalizer == null &&
    disconnectTryBody?.length === 2 &&
    callExpressionHasArguments(disconnectTryBody[0]?.expression, "disconnect", [reasonName]) &&
    disconnectOutcomeAssignment?.type === "AssignmentExpression" &&
    disconnectOutcomeAssignment.operator === "=" &&
    expressionShape(disconnectOutcomeAssignment.left) === "startupDisconnectOutcome" &&
    disconnectCatch?.type === "CatchClause" &&
    astIdentifierName(disconnectCatch.param) === "cause" &&
    disconnectCatchBody?.length === 2 &&
    failedDisconnectAssignment?.type === "AssignmentExpression" &&
    failedDisconnectAssignment.operator === "=" &&
    expressionShape(failedDisconnectAssignment.left) === "startupDisconnectOutcome" &&
    callExpressionHasArguments(disconnectCatchPush, "startupBoundaryFailures.push", ["cause"]) &&
    callExpressionHasArguments(disconnectRecord, "recordDevelopmentRootStartupDisconnectOutcome", [
      "startupLifecycle",
      "disconnect",
      "startupDisconnectOutcome",
    ]) &&
    returnedAdmission?.size === 1 &&
    astStringLiteral(returnedAdmission.get("state")) === "returned" &&
    failedAdmission?.size === 2 &&
    astStringLiteral(failedAdmission.get("state")) === "threw" &&
    expressionShape(failedAdmission.get("cause")) === "cause" &&
    returnedDisconnect?.size === 1 &&
    astStringLiteral(returnedDisconnect.get("state")) === "returned" &&
    failedDisconnect?.size === 2 &&
    astStringLiteral(failedDisconnect.get("state")) === "threw" &&
    expressionShape(failedDisconnect.get("cause")) === "cause"
  );
}

function verifyDevelopmentStartupUseWiring(
  program: AstRecord,
  bootstrapBody: AstRecord,
  windowName: string,
  developmentName: string,
): boolean {
  const readObject = (value: unknown): Map<string, unknown> | undefined => {
    const object = astRecord(value);

    if (object?.type !== "ObjectExpression") return undefined;
    const result = new Map<string, unknown>();

    for (const item of astArray(object.properties) ?? []) {
      const property = astRecord(item);
      const name = property && (astIdentifierName(property.key) ?? astStringLiteral(property.key));

      if (!property || !name || property.type === "SpreadElement" || result.has(name))
        return undefined;

      result.set(name, property.value ?? property.key);
    }

    return result;
  };
  const sameKeys = (value: Map<string, unknown> | undefined, names: readonly string[]): boolean =>
    value !== undefined && value.size === names.length && names.every((name) => value.has(name));

  if (
    !verifyDevelopmentStartupConnection(program) ||
    !verifyDevelopmentStartupBoundaryCloser(bootstrapBody) ||
    !verifyDevelopmentPreCoreFailureBoundary(bootstrapBody)
  )
    return false;

  const assignmentShape = (value: unknown): string | undefined => {
    const assignment = astRecord(value);

    if (assignment?.type !== "AssignmentExpression" || assignment.operator !== "=")
      return undefined;

    const left = expressionShape(assignment.left);
    const right = expressionShape(assignment.right);

    return left !== undefined && right !== undefined ? `${left}=${right}` : undefined;
  };
  const unwrap = (value: unknown): unknown => {
    let current = astRecord(value);

    while (
      current &&
      ["TSAsExpression", "TSTypeAssertion", "ParenthesizedExpression"].includes(
        String(current.type),
      )
    )
      current = astRecord(current.expression);

    return current;
  };

  const startup = namedVariableDeclarator(bootstrapBody, "startup");
  const startupModules = namedVariableDeclarator(bootstrapBody, "startupModules");
  const startupLifecycleHandle = namedVariableDeclarator(bootstrapBody, "startupLifecycleHandle");
  const corePromise = namedVariableDeclarator(bootstrapBody, "corePromise");
  const startupCall = astRecord(startup?.variable.init);
  const startupLifecycleCall = astRecord(startupLifecycleHandle?.variable.init);
  const coreCall = astRecord(corePromise?.variable.init);
  const startupArguments = astArray(startupCall?.arguments) ?? [];
  const startupLifecycleArguments = astArray(startupLifecycleCall?.arguments) ?? [];
  const coreArguments = astArray(coreCall?.arguments) ?? [];
  const startupUse = readObject(coreArguments[5]);
  const initialize = astRecord(coreArguments[3]);
  const initializeParameters = astArray(initialize?.params) ?? [];
  const initializeBody = directStatements(initialize?.body);
  const retainedRuntime = namedVariableDeclarator(bootstrapBody, "runtime");
  const registration = astRecord(initializeBody?.[1]?.expression);
  const registrationArgs = astArray(registration?.arguments) ?? [];
  const initialOwner = astRecord(registrationArgs[3]);
  const bootstrapStatements = directStatements(bootstrapBody) ?? [];
  const startupCoreOperation = namedVariableDeclarator(bootstrapBody, "startupCoreOperation");
  const startupLifecycleOperation = astRecord(startupCoreOperation?.variable.init);
  const startupLifecycleOperationArgs = astArray(startupLifecycleOperation?.arguments) ?? [];
  const startupLifecycleOperationObject = astRecord(startupLifecycleOperationArgs[0]);
  const startupLifecycleOperationMap = readObject(startupLifecycleOperationArgs[0]);
  const startupLifecycleIndex = startupLifecycleHandle
    ? bootstrapStatements.indexOf(startupLifecycleHandle.declaration)
    : -1;
  const startupLifecycleAssignmentIndex = bootstrapStatements.findIndex(
    (statement) =>
      statement.type === "ExpressionStatement" &&
      assignmentShape(statement.expression) === "startupLifecycle=startupLifecycleHandle",
  );
  const startupBoundaryActiveIndex = bootstrapStatements.findIndex(
    (statement) =>
      statement.type === "ExpressionStatement" &&
      assignmentShape(statement.expression) === "startupBoundaryActive=true",
  );
  const corePromiseIndex = corePromise ? bootstrapStatements.indexOf(corePromise.declaration) : -1;
  const lifecycleBind = astRecord(bootstrapStatements[corePromiseIndex + 1]?.expression);
  const moduleUsePort = namedVariableDeclarator(bootstrapBody, "moduleUsePort");
  const loaderPermit = namedVariableDeclarator(bootstrapBody, "loaderPermit");
  const startupUseSetupRows = bootstrapStatements.flatMap((statement, index) => {
    const candidate = astRecord(statement);
    const body = directStatements(candidate?.block);

    return candidate?.type === "TryStatement" &&
      assignmentShape(body?.[3]?.expression) ===
        "startupModules=bindDevelopmentStartupLoaders(modules,moduleUsePort,loaderPermit)"
      ? [{ candidate, body, index }]
      : [];
  });
  const startupUseSetup = startupUseSetupRows[0];
  const startupUseSetupBinding = declarationInitializer(
    startupUseSetup?.body?.[0] ?? (Object.create(null) as AstRecord),
    "binding",
  );
  const startupUseSetupBody = startupUseSetup?.body;
  const startupUseSetupCatch = astRecord(startupUseSetup?.candidate.handler);
  const startupUseSetupCatchBody = directStatements(startupUseSetupCatch?.body);
  const startupUseSetupAwait = astRecord(startupUseSetupCatchBody?.[0]?.expression);
  const initialConnectionTryRows = bootstrapStatements.flatMap((statement, index) => {
    const candidate = astRecord(statement);
    const body = directStatements(candidate?.block);
    const assignment = astRecord(body?.[0]?.expression);
    const call = astRecord(assignment?.right);

    return candidate?.type === "TryStatement" &&
      assignment?.type === "AssignmentExpression" &&
      expressionShape(assignment.left) === "connection" &&
      call?.type === "CallExpression" &&
      astIdentifierName(call.callee) === "openDevelopmentConnection"
      ? [{ candidate, body, index, assignment, call }]
      : [];
  });
  const initialConnectionTry = initialConnectionTryRows[0];
  const initialConnectionArguments = astArray(initialConnectionTry?.call.arguments) ?? [];
  const initialConnectionOptions = readObject(initialConnectionArguments[7]);
  const initialConnectionActive = functionLike(initialConnectionOptions?.get("active"));
  const initialConnectionTryCatch = astRecord(initialConnectionTry?.candidate.handler);
  const initialConnectionTryCatchBody = directStatements(initialConnectionTryCatch?.body);
  const initialConnectionTryCatchAwait = astRecord(initialConnectionTryCatchBody?.[0]?.expression);
  const coreEnteredTryRows = bootstrapStatements.flatMap((statement, index) => {
    const candidate = astRecord(statement);
    const body = directStatements(candidate?.block);
    const call = astRecord(body?.[0]?.expression);

    return candidate?.type === "TryStatement" &&
      body?.length === 1 &&
      call?.type === "CallExpression" &&
      astIdentifierName(call.callee) === "recordDevelopmentRootStartupCoreEntered"
      ? [{ candidate, body, index, call }]
      : [];
  });
  const coreEnteredTry = coreEnteredTryRows[0];
  const coreEnteredArguments = astArray(coreEnteredTry?.call.arguments) ?? [];
  const coreEnteredCatch = astRecord(coreEnteredTry?.candidate.handler);
  const coreEnteredCatchBody = directStatements(coreEnteredCatch?.body);
  const coreEnteredCatchAwait = astRecord(coreEnteredCatchBody?.[0]?.expression);
  const isAwaitedFailure = (
    awaitExpression: AstRecord | undefined,
    cause: string | undefined,
  ): boolean =>
    awaitExpression?.type === "AwaitExpression" &&
    !!cause &&
    callExpressionHasArguments(awaitExpression.argument, "failBeforeCore", [cause]);

  if (
    startup?.declaration.kind !== "const" ||
    startupCall?.type !== "CallExpression" ||
    astIdentifierName(startupCall.callee) !== "prepareDevelopmentStartupRuntime" ||
    expressionShape(startupArguments[0]) !== windowName ||
    startupArguments.length !== 2 ||
    expressionShape(startupArguments[1]) !== developmentName ||
    startupModules?.declaration.kind !== "let" ||
    startupModules.variable.init != null ||
    corePromise?.declaration.kind !== "const" ||
    coreCall?.type !== "CallExpression" ||
    astIdentifierName(coreCall.callee) !== "bootstrapApplicationCore" ||
    coreArguments.length !== 6 ||
    expressionShape(coreArguments[0]) !== windowName ||
    expressionShape(coreArguments[1]) !== "startupModules" ||
    astIdentifierName(coreArguments[2]) !== "coreOptions" ||
    initialize?.type !== "ArrowFunctionExpression" ||
    !isSynchronousFunction(initialize) ||
    initializeParameters.length !== 1 ||
    astIdentifierName(initializeParameters[0]) !== "root" ||
    retainedRuntime?.declaration.kind !== "let" ||
    retainedRuntime.variable.init != null ||
    initializeBody?.[0]?.type !== "ExpressionStatement" ||
    assignmentShape(initializeBody[0].expression) !== "runtime=root" ||
    initializeBody?.[1]?.type !== "ExpressionStatement" ||
    registration?.type !== "CallExpression" ||
    registration.optional === true ||
    astIdentifierName(registration.callee) !== "registerDevelopmentReceiver" ||
    hasNestedBindingName(bootstrapBody, "bootstrapApplicationCore") ||
    hasNestedBindingName(bootstrapBody, "registerDevelopmentReceiver") ||
    hasNestedBindingName(initialize, "startup") ||
    hasNestedBindingName(initialize, "runtime") ||
    registrationArgs.length !== 4 ||
    expressionShape(registrationArgs[0]) !== "startup.retention" ||
    expressionShape(registrationArgs[1]) !== "root.owner" ||
    astStringLiteral(registrationArgs[2]) !== "owner" ||
    !initialOwner ||
    objectPropertyKeys(initialOwner)?.length !== 3 ||
    astStringLiteral(uniqueObjectProperty(initialOwner, "kind")) !== "initial" ||
    expressionShape(uniqueObjectProperty(initialOwner, "installedPublication")) !==
      `${developmentName}.publication` ||
    expressionShape(uniqueObjectProperty(initialOwner, "assetAttemptId")) !==
      `${developmentName}.initialAssetAttemptId` ||
    !sameKeys(startupUse, [
      "moduleUsePort",
      "startupPermit",
      "retentionRoot",
      "initialAssetAttemptId",
      "startupLifecycle",
    ]) ||
    expressionShape(startupUse?.get("moduleUsePort")) !== "moduleUsePort" ||
    expressionShape(startupUse?.get("startupPermit")) !== "loaderPermit" ||
    expressionShape(startupUse?.get("retentionRoot")) !== "startup.retention" ||
    expressionShape(startupUse?.get("initialAssetAttemptId")) !==
      `${developmentName}.initialAssetAttemptId` ||
    expressionShape(startupUse?.get("startupLifecycle")) !== "startupLifecycleHandle" ||
    startupLifecycleHandle?.declaration.kind !== "const" ||
    startupLifecycleCall?.type !== "CallExpression" ||
    expressionShape(startupLifecycleCall.callee) !== "createDevelopmentRootStartupLifecycle" ||
    startupLifecycleArguments.length !== 5 ||
    expressionShape(startupLifecycleArguments[0]) !== "startup.retention" ||
    startupCoreOperation?.declaration.kind !== "const" ||
    expressionShape(startupLifecycleArguments[1]) !== "startupCoreOperation" ||
    startupLifecycleOperation?.type !== "CallExpression" ||
    expressionShape(startupLifecycleOperation.callee) !== "Object.freeze" ||
    startupLifecycleOperationArgs.length !== 1 ||
    startupLifecycleOperationObject?.type !== "ObjectExpression" ||
    !sameKeys(startupLifecycleOperationMap, ["kind"]) ||
    astStringLiteral(startupLifecycleOperationMap?.get("kind")) !== "managed-core-startup" ||
    expressionShape(startupLifecycleArguments[2]) !== "closeDevelopmentRootAdmissions" ||
    expressionShape(startupLifecycleArguments[3]) !== "disconnect" ||
    expressionShape(startupLifecycleArguments[4]) !== "startup.control" ||
    callExpressionsNamed(bootstrapBody, "createDevelopmentRootStartupLifecycle").length !== 1 ||
    callExpressionsNamed(bootstrapBody, "bindDevelopmentRootStartupLifecyclePromise").length !==
      1 ||
    startupLifecycleAssignmentIndex !== startupLifecycleIndex + 1 ||
    startupBoundaryActiveIndex !== startupLifecycleAssignmentIndex + 1 ||
    moduleUsePort?.declaration.kind !== "let" ||
    moduleUsePort.variable.init != null ||
    loaderPermit?.declaration.kind !== "let" ||
    loaderPermit.variable.init != null ||
    startupUseSetupRows.length !== 1 ||
    !startupUseSetup ||
    startupUseSetup.candidate.finalizer != null ||
    startupUseSetupBody?.length !== 4 ||
    !callExpressionHasArguments(startupUseSetupBinding, "createDevelopmentStartupUseBinding", [
      "startup.retention",
      "modules",
      `${developmentName}.initialAssetAttemptId`,
      `${developmentName}.nativeImportSites`,
    ]) ||
    assignmentShape(startupUseSetupBody[1]?.expression) !==
      "moduleUsePort=createDevelopmentModuleUsePort(binding)" ||
    assignmentShape(startupUseSetupBody[2]?.expression) !==
      "loaderPermit=createDevelopmentStartupOrLoaderPermit(binding)" ||
    assignmentShape(startupUseSetupBody[3]?.expression) !==
      "startupModules=bindDevelopmentStartupLoaders(modules,moduleUsePort,loaderPermit)" ||
    startupUseSetupCatch?.type !== "CatchClause" ||
    startupUseSetupCatchBody?.length !== 1 ||
    !isAwaitedFailure(startupUseSetupAwait, astIdentifierName(startupUseSetupCatch.param)) ||
    startupUseSetup.index <= startupBoundaryActiveIndex ||
    initialConnectionTryRows.length !== 1 ||
    !initialConnectionTry ||
    initialConnectionTry.candidate.finalizer != null ||
    initialConnectionTry.body?.length !== 2 ||
    initialConnectionArguments.length !== 8 ||
    expressionShape(initialConnectionArguments[0]) !== windowName ||
    expressionShape(initialConnectionArguments[1]) !== "startup.control" ||
    expressionShape(initialConnectionArguments[2]) !== "initialEventsURL" ||
    expressionShape(initialConnectionArguments[3]) !== "startup.initialConnectionId" ||
    expressionShape(initialConnectionArguments[4]) !== "EventSourceConstructor" ||
    expressionShape(initialConnectionArguments[5]) !== "closeEventSource" ||
    expressionShape(initialConnectionArguments[6]) !== "true" ||
    !sameKeys(initialConnectionOptions, ["lifecycle", "active"]) ||
    expressionShape(initialConnectionOptions?.get("lifecycle")) !== "startupLifecycleHandle" ||
    !initialConnectionActive ||
    initialConnectionActive.async === true ||
    (astArray(initialConnectionActive.params) ?? []).length !== 0 ||
    expressionShape(functionBodyExpression(initialConnectionActive)) !== "startupBoundaryActive" ||
    expressionShape(initialConnectionTry.body[1]?.expression) !== "attachConnection(connection)" ||
    initialConnectionTryCatch?.type !== "CatchClause" ||
    initialConnectionTryCatchBody?.length !== 1 ||
    !isAwaitedFailure(
      initialConnectionTryCatchAwait,
      astIdentifierName(initialConnectionTryCatch.param),
    ) ||
    initialConnectionTry.index <= startupUseSetup.index ||
    coreEnteredTryRows.length !== 1 ||
    !coreEnteredTry ||
    coreEnteredTry.candidate.finalizer != null ||
    coreEnteredArguments.length !== 2 ||
    expressionShape(coreEnteredArguments[0]) !== "startupLifecycleHandle" ||
    expressionShape(coreEnteredArguments[1]) !== "startupCoreOperation" ||
    coreEnteredCatch?.type !== "CatchClause" ||
    coreEnteredCatchBody?.length !== 1 ||
    !isAwaitedFailure(coreEnteredCatchAwait, astIdentifierName(coreEnteredCatch.param)) ||
    coreEnteredTry.index <= initialConnectionTry.index ||
    corePromiseIndex !== coreEnteredTry.index + 1 ||
    !callExpressionHasArguments(lifecycleBind, "bindDevelopmentRootStartupLifecyclePromise", [
      "startupLifecycleHandle",
      "corePromise",
    ]) ||
    bootstrapStatements[corePromiseIndex + 1]?.type !== "ExpressionStatement"
  )
    return false;

  const prepareFunctions = namedFunctionDeclarations(program, "prepareDevelopmentStartupRuntime");

  if (prepareFunctions.length !== 1) return false;
  const prepare = prepareFunctions[0]!;
  const prepareParameters = [0, 1].map((index) => functionParameterName(prepare, index));
  const prepareBody = directStatements(prepare.body);
  const prepareScope = astRecord(prepare.body);
  const control = prepareScope && namedVariableDeclarator(prepareScope, "control");
  const controlCall = astRecord(control?.variable.init);
  const preparationTry = astRecord(prepareBody?.[1]);
  const preparationStatements = directStatements(preparationTry?.block);
  const preparationScope = astRecord(preparationTry?.block);
  const initialConnection =
    preparationScope && namedVariableDeclarator(preparationScope, "initialConnectionId");
  const initialConnectionCall = astRecord(initialConnection?.variable.init);
  const connectionGuard = astRecord(preparationStatements?.[1]);
  const connectionGuardBody = ifConsequentNodes(connectionGuard!);
  const connectionFailure = astRecord(connectionGuardBody?.[0]?.argument);
  const connectionFailureArguments = astArray(connectionFailure?.arguments) ?? [];
  const retention = preparationScope && namedVariableDeclarator(preparationScope, "retention");
  const retentionCall = astRecord(retention?.variable.init);
  const retentionArguments = astArray(retentionCall?.arguments) ?? [];
  const retentionOptions = readObject(retentionArguments[2]);
  const preparationReturn = astRecord(preparationStatements?.[3]);
  const returned = readObject(astRecord(preparationReturn?.argument));
  const preparationCatch = astRecord(preparationTry?.handler);
  const preparationCatchBody = directStatements(preparationCatch?.body);
  const preparationFailures = declarationInitializer(
    preparationCatchBody?.[0] ?? (Object.create(null) as AstRecord),
    "failures",
  );
  const preparationFailuresArray = astRecord(preparationFailures);
  const preparationFailuresValues = astArray(preparationFailuresArray?.elements) ?? [];
  const preparationCause = astIdentifierName(preparationCatch?.param);
  const preparationCleanupTry = astRecord(preparationCatchBody?.[1]);
  const preparationCleanupBody = directStatements(preparationCleanupTry?.block);
  const preparationEnding = declarationInitializer(
    preparationCleanupBody?.[0] ?? (Object.create(null) as AstRecord),
    "ending",
  );
  const preparationRelease = astRecord(preparationCleanupBody?.[1]?.expression);
  const preparationReleaseArguments = astArray(preparationRelease?.arguments) ?? [];
  const preparationReleaseSpread = astRecord(preparationReleaseArguments[0]);
  const preparationPagehide = astRecord(preparationCleanupBody?.[2]);
  const preparationPagehideCall = astRecord(
    ifConsequentNodes(preparationPagehide!)?.[0]?.expression,
  );
  const preparationOperations = astRecord(preparationCleanupBody?.[3]);
  const preparationOperationsCall = astRecord(
    ifConsequentNodes(preparationOperations!)?.[0]?.expression,
  );
  const preparationCleanupCatch = astRecord(preparationCleanupTry?.handler);
  const preparationCleanupCatchBody = directStatements(preparationCleanupCatch?.body);
  const preparationCleanupCause = astIdentifierName(preparationCleanupCatch?.param);
  const preparationAggregate = astRecord(preparationCatchBody?.[2]);
  const preparationAggregateThrow = astRecord(
    ifConsequentNodes(preparationAggregate!)?.[0]?.argument,
  );
  const preparationAggregateArguments = astArray(preparationAggregateThrow?.arguments) ?? [];
  const preparationAggregateCause = readObject(preparationAggregateArguments[2]);
  const preparationRethrow = astRecord(preparationCatchBody?.[3]);

  if (
    prepare.async === true ||
    prepare.generator === true ||
    !prepareBody ||
    prepareBody.length !== 2 ||
    prepareParameters[0] !== "window" ||
    prepareParameters[1] !== "development" ||
    !control ||
    control.declaration !== prepareBody[0] ||
    control.declaration.kind !== "const" ||
    !callExpressionHasArguments(controlCall, "createDevelopmentControlSession", [
      "window",
      "development.root",
      "development.controlURL",
    ]) ||
    preparationTry?.type !== "TryStatement" ||
    preparationTry.finalizer != null ||
    preparationStatements?.length !== 4 ||
    !initialConnection ||
    initialConnection.declaration !== preparationStatements[0] ||
    initialConnection.declaration.kind !== "const" ||
    !callExpressionHasArguments(initialConnectionCall, "readDevelopmentControlConnectionIdentity", [
      "control",
    ]) ||
    connectionGuard?.type !== "IfStatement" ||
    expressionShape(connectionGuard.test) !== "!initialConnectionId" ||
    connectionGuard.alternate != null ||
    connectionGuardBody?.length !== 1 ||
    connectionGuardBody[0]?.type !== "ThrowStatement" ||
    connectionFailure?.type !== "NewExpression" ||
    expressionShape(connectionFailure.callee) !== "RenderFault" ||
    connectionFailureArguments.length !== 2 ||
    astStringLiteral(connectionFailureArguments[0]) !== "development-connection" ||
    astStringLiteral(connectionFailureArguments[1]) !==
      "The initial control connection identity was not reserved" ||
    !retention ||
    retention.declaration !== preparationStatements[2] ||
    retention.declaration.kind !== "const" ||
    retentionCall?.type !== "CallExpression" ||
    astIdentifierName(retentionCall.callee) !== "createDevelopmentRetentionRoot" ||
    retentionArguments.length !== 3 ||
    expressionShape(retentionArguments[0]) !== "window.document" ||
    expressionShape(retentionArguments[1]) !== "control" ||
    !sameKeys(retentionOptions, [
      "root",
      "initialAssetAttemptId",
      "initialPublication",
      "nativeImportSites",
    ]) ||
    expressionShape(retentionOptions?.get("root")) !== "development.root" ||
    expressionShape(retentionOptions?.get("initialAssetAttemptId")) !==
      "development.initialAssetAttemptId" ||
    expressionShape(retentionOptions?.get("initialPublication")) !== "development.publication" ||
    expressionShape(retentionOptions?.get("nativeImportSites")) !==
      "development.nativeImportSites" ||
    preparationReturn?.type !== "ReturnStatement" ||
    !returned ||
    !sameKeys(returned, ["control", "retention", "initialConnectionId"]) ||
    [...returned].some(([name, value]) => expressionShape(value) !== name) ||
    preparationCatch?.type !== "CatchClause" ||
    !preparationCause ||
    preparationCatchBody?.length !== 4 ||
    preparationFailuresArray?.type !== "ArrayExpression" ||
    preparationFailuresValues.length !== 1 ||
    expressionShape(preparationFailuresValues[0]) !== preparationCause ||
    preparationCleanupTry?.type !== "TryStatement" ||
    preparationCleanupTry.finalizer != null ||
    preparationCleanupBody?.length !== 4 ||
    !callExpressionHasArguments(preparationEnding, "endDevelopmentControlSession", [
      "control",
      preparationCause,
    ]) ||
    preparationRelease?.type !== "CallExpression" ||
    expressionShape(preparationRelease.callee) !== "failures.push" ||
    preparationReleaseArguments.length !== 1 ||
    preparationReleaseSpread?.type !== "SpreadElement" ||
    expressionShape(preparationReleaseSpread.argument) !== "ending.abortFailures" ||
    preparationPagehide?.type !== "IfStatement" ||
    preparationPagehide.alternate != null ||
    expressionShape(preparationPagehide.test) !== '(ending.pagehideOutcome.state==="threw")' ||
    ifConsequentNodes(preparationPagehide)?.length !== 1 ||
    !callExpressionHasArguments(preparationPagehideCall, "failures.push", [
      "ending.pagehideOutcome.cause",
    ]) ||
    preparationOperations?.type !== "IfStatement" ||
    preparationOperations.alternate != null ||
    !sameStrings(
      [...(logicalTerms(preparationOperations.test, "||") ?? [])].sort(),
      [
        "(ending.operations.length!==0)",
        "(readDevelopmentControlSessionState(control).pendingOperations!==0)",
      ].sort(),
    ) ||
    ifConsequentNodes(preparationOperations)?.length !== 1 ||
    !callExpressionHasArguments(preparationOperationsCall, "failures.push", [
      'new Error("Pre-core startup preparation left a native control operation unresolved")',
    ]) ||
    preparationCleanupCatch?.type !== "CatchClause" ||
    !preparationCleanupCause ||
    preparationCleanupCatchBody?.length !== 1 ||
    !callExpressionHasArguments(preparationCleanupCatchBody[0]?.expression, "failures.push", [
      preparationCleanupCause,
    ]) ||
    preparationAggregate?.type !== "IfStatement" ||
    preparationAggregate.alternate != null ||
    expressionShape(preparationAggregate.test) !== "(failures.length>1)" ||
    ifConsequentNodes(preparationAggregate)?.length !== 1 ||
    preparationAggregateThrow?.type !== "NewExpression" ||
    expressionShape(preparationAggregateThrow.callee) !== "AggregateError" ||
    preparationAggregateArguments.length !== 3 ||
    expressionShape(preparationAggregateArguments[0]) !== "failures" ||
    astStringLiteral(preparationAggregateArguments[1]) !==
      "Development startup preparation and control cleanup failed" ||
    !sameKeys(preparationAggregateCause, ["cause"]) ||
    expressionShape(preparationAggregateCause?.get("cause")) !== preparationCause ||
    preparationRethrow?.type !== "ThrowStatement" ||
    expressionShape(preparationRethrow.argument) !== preparationCause
  )
    return false;

  const bindFunctions = namedFunctionDeclarations(program, "bindDevelopmentStartupLoaders");

  if (bindFunctions.length !== 1) return false;
  const bind = bindFunctions[0]!;
  const bindBody = directStatements(bind.body);
  const bindScope = astRecord(bind.body);
  const invokeVariable = bindScope && namedVariableDeclarator(bindScope, "invoke");
  const invoke = functionLike(invokeVariable?.variable.init);
  const invokeParameter = functionParameterName(invoke, 0);
  const invokeBody = functionBodyExpression(invoke);
  const invokeCall = astRecord(unwrap(invokeBody));
  const invokeArgs = astArray(invokeCall?.arguments) ?? [];
  const invokeArray = astRecord(invokeArgs[2]);
  const invokeList =
    invokeArray?.type === "ArrayExpression" ? astArray(invokeArray.elements) : undefined;
  const bindReturn = bindBody?.find((statement) => statement.type === "ReturnStatement");
  const wrappers = readObject(astRecord(bindReturn?.argument));
  const wrapperMethods = ["configuration", "shell", "routes"];

  if (
    bind.async === true ||
    bindBody?.length !== 2 ||
    invokeVariable?.declaration.kind !== "const" ||
    !invoke ||
    !invokeParameter ||
    invokeCall?.type !== "CallExpression" ||
    expressionShape(invokeCall.callee) !== "Reflect.apply" ||
    invokeArgs.length !== 3 ||
    expressionShape(invokeArgs[0]) !== invokeParameter ||
    expressionShape(invokeArgs[1]) !== "modules" ||
    invokeList?.length !== 2 ||
    expressionShape(invokeList[0]) !== "moduleUsePort" ||
    expressionShape(invokeList[1]) !== "loaderPermit" ||
    !sameKeys(wrappers, wrapperMethods) ||
    wrapperMethods.some((method) => {
      const wrapper = functionLike(wrappers?.get(method));
      const wrapperCall = astRecord(unwrap(functionBodyExpression(wrapper)));
      const wrapperArgs = astArray(wrapperCall?.arguments) ?? [];

      return (
        !wrapper ||
        wrapper.async === true ||
        wrapper.generator === true ||
        wrapperCall?.type !== "CallExpression" ||
        astIdentifierName(wrapperCall.callee) !== "invoke" ||
        wrapperArgs.length !== 1 ||
        expressionShape(unwrap(wrapperArgs[0])) !== `modules.${method}`
      );
    })
  )
    return false;

  const coreFunctions = namedFunctionDeclarations(program, "bootstrapApplicationCore");

  if (coreFunctions.length !== 1) return false;
  const core = coreFunctions[0]!;
  const coreModules = functionParameterName(core, 1);
  const startupUseName = functionParameterName(core, 5);
  const coreBody = directStatements(core.body);

  if (
    !core.async ||
    !coreModules ||
    !startupUseName ||
    !coreBody ||
    functionParameterName(core, 2) !== "options"
  )
    return false;

  const coreScope = astRecord(core.body)!;
  const coreTry = coreBody.map(astRecord).find((statement) => statement?.type === "TryStatement");
  const coreTryBody = directStatements(coreTry?.block);
  const coreCatch = astRecord(coreTry?.handler);
  const coreCatchBody = directStatements(coreCatch?.body);
  const coreFailureGuard = astRecord(coreCatchBody?.[0]);
  const coreFailureCall = astRecord(ifConsequentNodes(coreFailureGuard!)?.[0]?.expression);
  const coreFailureCause = astIdentifierName(coreCatch?.param);
  const startupResourceReleaseCalls = callExpressionsNamed(
    coreCatch?.body,
    "recordDevelopmentRootStartupResourceRelease",
  );
  const ownerSyncDisposalCalls = callExpressionsNamed(
    coreCatch?.body,
    "recordDevelopmentRootStartupOwnerSyncDisposal",
  );
  const ownerJoinCalls = callExpressionsNamed(
    coreCatch?.body,
    "recordDevelopmentRootStartupOwnerJoin",
  );
  const ownerNoJoinCalls = callExpressionsNamed(
    coreCatch?.body,
    "recordDevelopmentRootStartupOwnerNoJoin",
  );
  const ownerJoinSettlementCalls = callExpressionsNamed(
    coreCatch?.body,
    "recordDevelopmentRootStartupOwnerJoinSettlement",
  );
  const ownerSyncDisposalCall =
    ownerSyncDisposalCalls.length === 1 ? ownerSyncDisposalCalls[0] : undefined;
  const ownerJoinCall = ownerJoinCalls.length === 1 ? ownerJoinCalls[0] : undefined;
  const ownerNoJoinCall = ownerNoJoinCalls.length === 1 ? ownerNoJoinCalls[0] : undefined;
  const ownerJoinSettlementCall =
    ownerJoinSettlementCalls.length === 1 ? ownerJoinSettlementCalls[0] : undefined;

  if (!ownerSyncDisposalCall || !ownerJoinCall || !ownerNoJoinCall || !ownerJoinSettlementCall)
    return false;

  const ownerSyncDisposalSpan = astSpan(ownerSyncDisposalCall);
  const ownerJoinSpan = astSpan(ownerJoinCall);
  const ownerNoJoinSpan = astSpan(ownerNoJoinCall);
  const ownerJoinSettlementSpan = astSpan(ownerJoinSettlementCall);
  const hasStartupResourceRelease = (resource: string, value: string): boolean =>
    startupResourceReleaseCalls.filter((call) => {
      const args = astArray(call.arguments) ?? [];

      return (
        args.length === 4 &&
        expressionShape(args[0]) === `${startupUseName}.startupLifecycle` &&
        astStringLiteral(args[1]) === resource &&
        expressionShape(args[2]) === value &&
        expressionShape(args[3]) === "outcome"
      );
    }).length === 1;
  const startupResourceVariable = namedVariableDeclarator(coreScope, "createStartupResource");
  const startupResource = functionLike(startupResourceVariable?.variable.init);
  const startupResourceBody = directStatements(startupResource?.body);
  const startupResourceTry = astRecord(startupResourceBody?.[0]);
  const startupResourceTryBody = directStatements(startupResourceTry?.block);
  const startupResourceCreate = declarationInitializer(
    startupResourceTryBody?.[0] ?? (Object.create(null) as AstRecord),
    "resource",
  );
  const startupResourceCreated = astRecord(startupResourceTryBody?.[1]);
  const startupResourceCreatedCall = astRecord(
    ifConsequentNodes(startupResourceCreated!)?.[0]?.expression,
  );
  const startupResourceReturn = astRecord(startupResourceTryBody?.[2]);
  const startupResourceCatch = astRecord(startupResourceTry?.handler);
  const startupResourceCatchBody = directStatements(startupResourceCatch?.body);
  const startupResourceFailure = astRecord(startupResourceCatchBody?.[0]);
  const startupResourceFailureCall = astRecord(
    ifConsequentNodes(startupResourceFailure!)?.[0]?.expression,
  );
  const startupResourceCause = astIdentifierName(startupResourceCatch?.param);
  const startupResourceCreateCall = astRecord(startupResourceCreate);
  const startupResourceCreateArguments = astArray(startupResourceCreateCall?.arguments) ?? [];
  const configurationInit = namedVariableDeclarator(coreScope, "configuration");
  const shellTableInit = (coreTryBody ?? []).flatMap((statement) => {
    if (statement.type !== "VariableDeclaration") return [];
    const declarator = (astArray(statement.declarations) ?? [])
      .map(astRecord)
      .find((item) => astRecord(item?.id)?.type === "ArrayPattern");

    return declarator ? [{ statement, declarator }] : [];
  });
  const configurationLoad = astRecord(configurationInit?.variable.init);
  const awaitedConfiguration = astArray(configurationLoad?.arguments)?.[0];
  const shellTable = shellTableInit.length === 1 ? shellTableInit[0] : undefined;
  const allAwait = astRecord(shellTable?.declarator.init);
  const allCall = astRecord(allAwait?.argument);
  const allArguments = astArray(allCall?.arguments) ?? [];
  const loadArray = astRecord(allArguments[0]);
  const loadCalls = astArray(loadArray?.elements) ?? [];
  const startupConfigurationCalls: AstRecord[] = [];
  const startupShellCalls: AstRecord[] = [];
  const startupRouteCalls: AstRecord[] = [];
  let initializerWritten = false;
  let initializerCalls = 0;
  let preloadCalls = 0;

  walkAst(core.body, (node) => {
    if (
      ((node.type === "AssignmentExpression" ||
        node.type === "ForInStatement" ||
        node.type === "ForOfStatement") &&
        bindingPatternContains(node.left, "initializeRoot")) ||
      (node.type === "UpdateExpression" && astIdentifierName(node.argument) === "initializeRoot")
    )
      initializerWritten = true;

    if (node.type !== "CallExpression") return;
    const shape = expressionShape(node.callee);

    if (shape === "initializeRoot") initializerCalls++;
    if (shape === "prepareModule") preloadCalls++;

    if (shape === `${coreModules}.configuration`) startupConfigurationCalls.push(node);
    if (shape === `${coreModules}.shell`) startupShellCalls.push(node);
    if (shape === `${coreModules}.routes`) startupRouteCalls.push(node);
  });
  const routeUseVariable = namedVariableDeclarator(coreScope, "routeUse");
  const routeUseGuard = astRecord(routeUseVariable?.variable.init);
  const routeUseInvoke = astRecord(routeUseGuard?.consequent);
  const routeUseFunction = astUnparenthesized(routeUseInvoke?.callee);
  const routeUseBody = directStatements(routeUseFunction?.body);
  const routeUseReturn = routeUseBody?.find((statement) => statement.type === "ReturnStatement");
  const routeUseObject = readObject(astRecord(routeUseReturn?.argument));
  const routeUseRetention = readObject(routeUseObject?.get("retention"));
  const routeUseAlternates = astRecord(routeUseGuard?.alternate);
  const retentionRootVariable =
    routeUseFunction && namedVariableDeclarator(astRecord(routeUseFunction.body)!, "retentionRoot");
  const assetAttemptVariable =
    routeUseFunction &&
    namedVariableDeclarator(astRecord(routeUseFunction.body)!, "assetAttemptId");
  const memberVariable =
    routeUseFunction && namedVariableDeclarator(astRecord(routeUseFunction.body)!, "member");
  const memberConditional = astRecord(memberVariable?.variable.init);
  const memberRead = astRecord(memberConditional?.consequent);
  const routeUseGuardStatement = (routeUseBody ?? []).find(
    (statement) => statement.type === "IfStatement",
  );
  const routeUseGuardTerms =
    routeUseGuardStatement && logicalTerms(routeUseGuardStatement.test, "||");
  const routerCalls: AstRecord[] = [];

  walkAst(coreTry?.block, (node) => {
    if (
      node.type === "CallExpression" &&
      astIdentifierName(node.callee) === "createFilesystemRouter"
    )
      routerCalls.push(node);
  });
  const routerArguments = astArray(routerCalls[0]?.arguments) ?? [];
  const routerPreloads = astRecord(routerArguments[7]);
  const bindRoutes = namedVariableDeclarator(coreScope, "bindRoutes");
  const bindIndex = (coreTryBody ?? []).findIndex((row) => row === bindRoutes?.declaration);
  const optionalCall = (value: unknown) => {
    const node = astRecord(value);
    const call = node?.type === "ChainExpression" ? astRecord(node.expression) : node;

    return call?.type === "CallExpression" && call.optional === true ? call : undefined;
  };
  const configurationIndex = (coreTryBody ?? []).findIndex((statement) =>
    (astArray(statement.declarations) ?? []).some(
      (item) => astIdentifierName(astRecord(item)?.id) === "configuration",
    ),
  );
  const generatedAssetsAssignment = astRecord(coreTryBody?.[0]?.expression);
  const activeNavigationReservation = declarationInitializer(
    coreTryBody?.[1] ?? (Object.create(null) as AstRecord),
    "activeNavigationReservation",
  );
  const navigationFactoryCall = astRecord(activeNavigationReservation);
  const navigationFactoryArguments = astArray(navigationFactoryCall?.arguments) ?? [];
  const navigationFactory = functionLike(navigationFactoryArguments[1]);
  const navigationFactoryBody = functionBodyExpression(navigationFactory);
  const navigationReservationAssignment = astRecord(coreTryBody?.[2]?.expression);
  const historyAssignment = astRecord(coreTryBody?.[3]?.expression);
  const historyFactoryCall = astRecord(historyAssignment?.right);
  const historyFactoryArguments = astArray(historyFactoryCall?.arguments) ?? [];
  const historyFactory = functionLike(historyFactoryArguments[1]);
  const historyFactoryBody = functionBodyExpression(historyFactory);
  const historyTrackerCall = astRecord(coreTryBody?.[4]?.expression);
  const preloadRow = coreTryBody?.[5];
  const preload = preloadRow && declarationInitializer(preloadRow, "prepareModule");
  const preparesModule = (index: number, name: string): boolean => {
    const statement = coreTryBody?.[index];
    const call = optionalCall(statement?.expression);

    return (
      statement?.type === "ExpressionStatement" &&
      callExpressionHasArguments(call, "prepareModule", [JSON.stringify(name)])
    );
  };
  const routerStatement =
    routerCalls.length === 1
      ? (coreTryBody ?? []).find((statement) => {
          let includesRouterCall = false;

          walkAst(statement, (node) => {
            if (node === routerCalls[0]) includesRouterCall = true;
          });
          return includesRouterCall;
        })
      : undefined;
  const routerAssignment = astRecord(routerStatement?.expression);
  const routerResourceCall = astRecord(routerAssignment?.right);
  const routerResourceArguments = astArray(routerResourceCall?.arguments) ?? [];
  const routerFactory = functionLike(routerResourceArguments[1]);
  const shellTableIndex = shellTable ? (coreTryBody ?? []).indexOf(shellTable.statement) : -1;
  const runtimeCreationStatements = (coreTryBody ?? []).filter((statement) => {
    const outerTry = astRecord(statement);
    const innerBody = directStatements(outerTry?.block);
    const assignment = astRecord(innerBody?.[0]?.expression);

    return (
      outerTry?.type === "TryStatement" &&
      assignment?.type === "AssignmentExpression" &&
      expressionShape(assignment.left) === "runtime" &&
      expressionShape(assignment.right) === "createRuntimeRoot(window.document)"
    );
  });
  const runtimeCreationStatement =
    runtimeCreationStatements.length === 1 ? runtimeCreationStatements[0] : undefined;
  const runtimeCreationIndex = runtimeCreationStatement
    ? (coreTryBody ?? []).indexOf(runtimeCreationStatement)
    : -1;
  const runtimeCreationTry = astRecord(runtimeCreationStatement);
  const runtimeCreationBody = directStatements(runtimeCreationTry?.block);
  const runtimeOwnerAssignment = astRecord(runtimeCreationBody?.[0]?.expression);
  const runtimeOwnerCreated = astRecord(runtimeCreationBody?.[1]);
  const runtimeOwnerCreatedCall = astRecord(
    ifConsequentNodes(runtimeOwnerCreated!)?.[0]?.expression,
  );
  const runtimeCreationCatch = astRecord(runtimeCreationTry?.handler);
  const runtimeCreationCatchBody = directStatements(runtimeCreationCatch?.body);
  const runtimeOwnerFailure = astRecord(runtimeCreationCatchBody?.[0]);
  const runtimeOwnerFailureCall = astRecord(
    ifConsequentNodes(runtimeOwnerFailure!)?.[0]?.expression,
  );
  const runtimeOwnerFailureCause = astIdentifierName(runtimeCreationCatch?.param);
  const routeUseIndex = routeUseVariable
    ? (coreTryBody ?? []).findIndex((statement) =>
        (astArray(statement.declarations) ?? []).some(
          (item) => astIdentifierName(astRecord(item)?.id) === "routeUse",
        ),
      )
    : -1;
  const routerIndex =
    routerCalls.length === 1
      ? (coreTryBody ?? []).findIndex((statement) => {
          let includesRouterCall = false;

          walkAst(statement, (node) => {
            if (node === routerCalls[0]) includesRouterCall = true;
          });
          return includesRouterCall;
        })
      : -1;

  if (
    !configurationInit ||
    expressionShape(configurationLoad?.callee) !== "resolveAppConfiguration" ||
    astRecord(awaitedConfiguration)?.type !== "AwaitExpression" ||
    expressionShape(astRecord(awaitedConfiguration)?.argument) !==
      `${coreModules}.configuration()` ||
    coreCatch?.type !== "CatchClause" ||
    !coreFailureCause ||
    !coreCatchBody ||
    coreFailureGuard?.type !== "IfStatement" ||
    expressionShape(coreFailureGuard.test) !== "startupUse" ||
    ifConsequentNodes(coreFailureGuard!)?.length !== 1 ||
    !callExpressionHasArguments(coreFailureCall, "recordDevelopmentRootStartupFailure", [
      `${startupUseName}.startupLifecycle`,
      coreFailureCause,
    ]) ||
    callExpressionsNamed(coreCatch?.body, "recordDevelopmentRootStartupFailure").length !== 1 ||
    startupResourceReleaseCalls.length !== 3 ||
    !hasStartupResourceRelease("navigation", "navigationReservation") ||
    !hasStartupResourceRelease("router", "router") ||
    !hasStartupResourceRelease("history", "history") ||
    !callExpressionHasArguments(
      ownerSyncDisposalCall,
      "recordDevelopmentRootStartupOwnerSyncDisposal",
      [`${startupUseName}.startupLifecycle`, "runtime.owner", "synchronousDisposal"],
    ) ||
    !callExpressionHasArguments(ownerJoinCall, "recordDevelopmentRootStartupOwnerJoin", [
      `${startupUseName}.startupLifecycle`,
      "runtime.owner",
      "actualOwnerJoin",
    ]) ||
    !callExpressionHasArguments(ownerNoJoinCall, "recordDevelopmentRootStartupOwnerNoJoin", [
      `${startupUseName}.startupLifecycle`,
      "runtime.owner",
      "failure",
      "disposition",
    ]) ||
    !callExpressionHasArguments(
      ownerJoinSettlementCall,
      "recordDevelopmentRootStartupOwnerJoinSettlement",
      [
        `${startupUseName}.startupLifecycle`,
        "runtime.owner",
        "actualOwnerJoin",
        "outcome",
        "disposition",
      ],
    ) ||
    !(
      ownerSyncDisposalSpan.start < ownerJoinSpan.start &&
      ownerJoinSpan.start < ownerNoJoinSpan.start &&
      ownerNoJoinSpan.start < ownerJoinSettlementSpan.start
    ) ||
    callExpressionsNamed(coreCatch?.body, "readOwnerCleanupDisposition").length !== 2 ||
    startupResourceVariable?.declaration.kind !== "const" ||
    !startupResource ||
    startupResource.async === true ||
    startupResource.generator === true ||
    functionParameterName(startupResource, 0) !== "kind" ||
    functionParameterName(startupResource, 1) !== "create" ||
    startupResourceBody?.length !== 1 ||
    startupResourceTry?.type !== "TryStatement" ||
    startupResourceTry.finalizer != null ||
    startupResourceTryBody?.length !== 3 ||
    startupResourceCreateCall?.type !== "CallExpression" ||
    expressionShape(startupResourceCreateCall.callee) !== "create" ||
    startupResourceCreateArguments.length !== 0 ||
    startupResourceCreated?.type !== "IfStatement" ||
    expressionShape(startupResourceCreated.test) !== "startupUse" ||
    ifConsequentNodes(startupResourceCreated!)?.length !== 1 ||
    !callExpressionHasArguments(
      startupResourceCreatedCall,
      "recordDevelopmentRootStartupResourceCreated",
      [`${startupUseName}.startupLifecycle`, "kind", "resource"],
    ) ||
    startupResourceReturn?.type !== "ReturnStatement" ||
    expressionShape(astRecord(startupResourceReturn.argument)) !== "resource" ||
    startupResourceCatch?.type !== "CatchClause" ||
    !startupResourceCause ||
    startupResourceCatchBody?.length !== 2 ||
    startupResourceFailure?.type !== "IfStatement" ||
    expressionShape(startupResourceFailure.test) !== "startupUse" ||
    ifConsequentNodes(startupResourceFailure!)?.length !== 1 ||
    !callExpressionHasArguments(
      startupResourceFailureCall,
      "recordDevelopmentRootStartupResourceCreationFailure",
      [`${startupUseName}.startupLifecycle`, "kind", startupResourceCause],
    ) ||
    startupResourceCatchBody[1]?.type !== "ThrowStatement" ||
    expressionShape(astRecord(startupResourceCatchBody[1]!.argument)) !== startupResourceCause ||
    callExpressionsNamed(core.body, "recordDevelopmentRootStartupResourceCreated").length !== 1 ||
    callExpressionsNamed(core.body, "recordDevelopmentRootStartupResourceCreationFailure")
      .length !== 1 ||
    generatedAssetsAssignment?.type !== "AssignmentExpression" ||
    generatedAssetsAssignment.operator !== "=" ||
    expressionShape(generatedAssetsAssignment.left) !== "generatedAssets" ||
    expressionShape(generatedAssetsAssignment.right) !==
      "snapshotGeneratedAssets(options.generatedAssets)" ||
    navigationFactoryCall?.type !== "CallExpression" ||
    expressionShape(navigationFactoryCall.callee) !== "createStartupResource" ||
    navigationFactoryArguments.length !== 2 ||
    astStringLiteral(navigationFactoryArguments[0]) !== "navigation" ||
    navigationFactory?.type !== "ArrowFunctionExpression" ||
    navigationFactory.async === true ||
    navigationFactory.generator === true ||
    (astArray(navigationFactory.params) ?? []).length !== 0 ||
    !callExpressionHasArguments(navigationFactoryBody, "reserveNavigation", [
      "window",
      "options.mountPath",
      "options.publicFiles",
    ]) ||
    navigationReservationAssignment?.type !== "AssignmentExpression" ||
    navigationReservationAssignment.operator !== "=" ||
    expressionShape(navigationReservationAssignment.left) !== "navigationReservation" ||
    expressionShape(navigationReservationAssignment.right) !== "activeNavigationReservation" ||
    historyAssignment?.type !== "AssignmentExpression" ||
    historyAssignment.operator !== "=" ||
    expressionShape(historyAssignment.left) !== "history" ||
    historyFactoryCall?.type !== "CallExpression" ||
    expressionShape(historyFactoryCall.callee) !== "createStartupResource" ||
    historyFactoryArguments.length !== 2 ||
    astStringLiteral(historyFactoryArguments[0]) !== "history" ||
    !historyFactory ||
    historyFactory.async === true ||
    historyFactory.generator === true ||
    (astArray(historyFactory.params) ?? []).length !== 0 ||
    !callExpressionHasArguments(historyFactoryBody, "installHistoryTracking", ["window"]) ||
    !callExpressionHasArguments(
      historyTrackerCall,
      "activeNavigationReservation.setHistoryTracker",
      ["history"],
    ) ||
    astIdentifierName(astArray(core.params)?.[3]) !== "initializeRoot" ||
    initializerWritten ||
    hasNestedBindingName(core, "initializeRoot") ||
    bindRoutes?.declaration.kind !== "const" ||
    bindIndex <= runtimeCreationIndex ||
    bindIndex >= routeUseIndex ||
    !callExpressionHasArguments(optionalCall(bindRoutes.variable.init), "initializeRoot", [
      "runtime",
    ]) ||
    initializerCalls !== 1 ||
    preloadCalls !== 3 ||
    preload?.type !== "ConditionalExpression" ||
    expressionShape(preload.test) !==
      "((generatedAssets&&options.modulePreloads)&&!initializeRoot)" ||
    !callExpressionHasArguments(preload.consequent, "browserModulePreparer", [
      "window",
      "generatedAssets",
      "options.modulePreloads",
    ]) ||
    expressionShape(preload.alternate) !== "undefined" ||
    !preparesModule(6, "configuration") ||
    configurationIndex !== 7 ||
    !preparesModule(8, "shell") ||
    !preparesModule(9, "routes") ||
    shellTableIndex !== 10 ||
    shellTableInit.length !== 1 ||
    allAwait?.type !== "AwaitExpression" ||
    allCall?.type !== "CallExpression" ||
    expressionShape(allCall.callee) !== "Promise.all" ||
    loadArray?.type !== "ArrayExpression" ||
    loadCalls.length !== 2 ||
    expressionShape(loadCalls[0]) !== `${coreModules}.shell()` ||
    expressionShape(loadCalls[1]) !== `${coreModules}.routes()` ||
    startupConfigurationCalls.length !== 1 ||
    startupShellCalls.length !== 1 ||
    startupRouteCalls.length !== 1 ||
    configurationIndex < 0 ||
    shellTableIndex <= configurationIndex ||
    runtimeCreationIndex <= shellTableIndex ||
    runtimeCreationStatements.length !== 1 ||
    runtimeCreationTry?.type !== "TryStatement" ||
    runtimeCreationTry.finalizer != null ||
    runtimeCreationBody?.length !== 2 ||
    runtimeOwnerAssignment?.type !== "AssignmentExpression" ||
    runtimeOwnerAssignment.operator !== "=" ||
    expressionShape(runtimeOwnerAssignment.left) !== "runtime" ||
    expressionShape(runtimeOwnerAssignment.right) !== "createRuntimeRoot(window.document)" ||
    runtimeOwnerCreated?.type !== "IfStatement" ||
    expressionShape(runtimeOwnerCreated.test) !== "startupUse" ||
    ifConsequentNodes(runtimeOwnerCreated!)?.length !== 1 ||
    !callExpressionHasArguments(
      runtimeOwnerCreatedCall,
      "recordDevelopmentRootStartupOwnerCreated",
      [`${startupUseName}.startupLifecycle`, "runtime.owner"],
    ) ||
    runtimeCreationCatch?.type !== "CatchClause" ||
    !runtimeOwnerFailureCause ||
    runtimeCreationCatchBody?.length !== 2 ||
    runtimeOwnerFailure?.type !== "IfStatement" ||
    expressionShape(runtimeOwnerFailure.test) !== "startupUse" ||
    ifConsequentNodes(runtimeOwnerFailure!)?.length !== 1 ||
    !callExpressionHasArguments(
      runtimeOwnerFailureCall,
      "recordDevelopmentRootStartupOwnerCreationFailure",
      [`${startupUseName}.startupLifecycle`, runtimeOwnerFailureCause],
    ) ||
    runtimeCreationCatchBody[1]?.type !== "ThrowStatement" ||
    expressionShape(astRecord(runtimeCreationCatchBody[1]!.argument)) !==
      runtimeOwnerFailureCause ||
    routeUseIndex <= runtimeCreationIndex ||
    routerIndex < routeUseIndex ||
    routeUseGuard?.type !== "ConditionalExpression" ||
    expressionShape(routeUseGuard.test) !== startupUseName ||
    expressionShape(routeUseAlternates) !== "undefined" ||
    routeUseInvoke?.type !== "CallExpression" ||
    routeUseInvoke.optional === true ||
    astArray(routeUseInvoke.arguments)?.length !== 0 ||
    routeUseFunction?.type !== "ArrowFunctionExpression" ||
    astArray(routeUseFunction.params)?.length !== 0 ||
    routeUseFunction.async === true ||
    routeUseFunction.generator === true ||
    routeUseBody?.length !== 5 ||
    !sameKeys(routeUseObject, ["port", "permit", "retention"]) ||
    retentionRootVariable?.declaration.kind !== "const" ||
    expressionShape(retentionRootVariable.variable.init) !== `${startupUseName}.retentionRoot` ||
    assetAttemptVariable?.declaration.kind !== "const" ||
    expressionShape(assetAttemptVariable.variable.init) !==
      `${startupUseName}.initialAssetAttemptId` ||
    memberVariable?.declaration.kind !== "const" ||
    memberConditional?.type !== "ConditionalExpression" ||
    expressionShape(memberConditional.test) !== "retentionRoot" ||
    expressionShape(memberConditional.alternate) !== "undefined" ||
    expressionShape(memberRead?.callee) !== "readDevelopmentMemberRetention" ||
    expressionShape(astArray(memberRead?.arguments)?.[0]) !== "retentionRoot" ||
    expressionShape(astArray(memberRead?.arguments)?.[1]) !== "runtime.owner" ||
    routeUseGuardStatement?.type !== "IfStatement" ||
    !hasReturnOrThrow(routeUseGuardStatement) ||
    !sameStrings(
      [...(routeUseGuardTerms ?? [])].sort(),
      ["!retentionRoot", "!assetAttemptId", "!member"].sort(),
    ) ||
    expressionShape(routeUseObject?.get("port")) !== `${startupUseName}.moduleUsePort` ||
    expressionShape(routeUseObject?.get("permit")) !== `${startupUseName}.startupPermit` ||
    !sameKeys(routeUseRetention, ["root", "member", "assetAttemptId"]) ||
    expressionShape(routeUseRetention?.get("root")) !== "retentionRoot" ||
    expressionShape(routeUseRetention?.get("member")) !== "member" ||
    expressionShape(routeUseRetention?.get("assetAttemptId")) !== "assetAttemptId" ||
    routerCalls.length !== 1 ||
    routerArguments.length !== 9 ||
    !routerPreloads ||
    objectPropertyKeys(routerPreloads)?.length !== 1 ||
    astIdentifierName(uniqueObjectProperty(routerPreloads, "prepareModule")) !== "prepareModule" ||
    expressionShape(routerArguments[8]) !== "routeUse" ||
    routerAssignment?.type !== "AssignmentExpression" ||
    routerAssignment.operator !== "=" ||
    expressionShape(routerAssignment.left) !== "router" ||
    routerResourceCall?.type !== "CallExpression" ||
    expressionShape(routerResourceCall.callee) !== "createStartupResource" ||
    routerResourceArguments.length !== 2 ||
    astStringLiteral(routerResourceArguments[0]) !== "router" ||
    routerFactory?.type !== "ArrowFunctionExpression" ||
    routerFactory.async === true ||
    routerFactory.generator === true ||
    (astArray(routerFactory.params) ?? []).length !== 0 ||
    functionBodyExpression(routerFactory) !== routerCalls[0] ||
    callExpressionsNamed(core.body, "createStartupResource").length !== 3
  )
    return false;

  return true;
}

function urlWithinBase(targetValue: string, base: URL): boolean {
  const target = new URL(targetValue);
  const basePath = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`;

  return (
    target.origin === base.origin &&
    (target.pathname === base.pathname || target.pathname.startsWith(basePath))
  );
}

function resolveManagedImportUrl(specifier: string, importerUrl: string): string | undefined {
  if (
    !specifier.startsWith("./") &&
    !specifier.startsWith("../") &&
    !specifier.startsWith("/") &&
    !/^[A-Za-z][A-Za-z\d+.-]*:/u.test(specifier)
  )
    return undefined;

  try {
    return new URL(specifier, importerUrl).href;
  } catch {
    return undefined;
  }
}

class SourceTable {
  readonly #sources = new Map<string, CapabilitySourceModule>();
  readonly #authored = new Set<string>();
  readonly #snapshots = new Map<string, ModuleInfo>();

  readonly #root: string;
  readonly #resolution: Pick<ModuleResolver, "resolve">;

  constructor(
    modules: readonly CapabilitySourceModule[],
    root: string,
    resolution: Pick<ModuleResolver, "resolve">,
  ) {
    this.#root = resolvePath(root);
    this.#resolution = resolution;

    for (const module of modules) {
      const identity = key(resolvePath(root, module.filename));

      this.#sources.set(identity, module);

      this.#authored.add(identity);
    }
  }

  load(filename: string): ModuleInfo | undefined {
    const source = this.#sources.get(key(resolvePath(this.#root, filename)));

    if (!source) return undefined;

    const resolvedFilename = resolvePath(this.#root, source.filename);
    const sourceKey = key(resolvedFilename);
    const existing = this.#snapshots.get(sourceKey);

    if (existing) return existing;

    const bindingKeys: CapabilityBindingKeys = new Map();
    const analysis = analyzeCapabilitySource(
      source.source,
      {
        filename: source.filename,
        documentShell: sourceKey === key(join(this.#root, "app.tsx")),
      },
      bindingKeys,
    );
    const snapshot: ModuleSnapshot = {
      filename: source.filename,
      source: source.source,
      ir: analysis.result.ir,
      mapOffset: analysis.mapOffset,
    };
    const bindings = new Map<string, BindingEntry>();
    const constants = new Map<string, CanonicalExpression>();
    const exports = new Map<string, string>();
    const info: ModuleInfo = {
      ...snapshot,
      absoluteKey: snapshot.filename === resolvedFilename ? sourceKey : undefined,
      sourceError: analysis.result.diagnostics.find((item) => item.severity === "error"),
      bindingKeys: [...bindingKeys.values()],
      bindings,
      constants,
      exports,
      reexports: new Map(),
      starExports: [],
    };

    for (const statement of snapshot.ir.body) indexStatement(statement, info, bindings, exports);

    indexNestedBindings(snapshot.ir, info, bindings, exports, constants);

    this.#snapshots.set(sourceKey, info);

    return info;
  }

  resolveImport(from: string, specifier: string): ModuleInfo | undefined {
    const result = this.resolve(from, specifier);

    if (result.kind === "failure") return undefined;

    if (!this.#sources.has(key(result.filename))) this.#sources.set(key(result.filename), result);

    return this.load(result.filename);
  }

  authoredImport(from: string, specifier: string): ModuleInfo | undefined {
    if (!specifier.startsWith(".")) return undefined;

    const resolution = this.#resolution.resolve(from, specifier);

    if (resolution.kind === "failure" || !this.#authored.has(key(resolution.filename)))
      return undefined;

    return this.load(resolution.filename);
  }

  resolve(from: string, specifier: string) {
    return this.#resolution.resolve(from, specifier);
  }
}

// Oxc can map the closing parentheses to the preceding token. Require the actual
// canonical import and operand, both mapped starts and both original token widths.
function managedImportSpan(module: ModuleInfo, reference: Reference): SourceSpan | undefined {
  const operand = reference.importSource;

  if (!module.mapOffset || !operand) return undefined;

  const matches = collectCanonicalImportExpressions(module.ir).filter(
    (item) => item.span === reference.span && item.source === operand && item.options === null,
  );

  if (matches.length !== 1) return undefined;

  const start = module.mapOffset(reference.span.start);
  const end = start + reference.span.end - reference.span.start;
  const argumentStart = module.mapOffset(operand.span.start);
  const argumentEnd = argumentStart + operand.span.end - operand.span.start;
  const text = module.source.slice(start, end);

  if (
    start < 0 ||
    end > module.source.length ||
    argumentStart !== start + "import(".length ||
    argumentEnd !== end - 1 ||
    (text !== "import(definitionsURL.href)" &&
      text !== "import(__rewriteRelativeImportExtension(definitionsURL.href, true))")
  )
    return undefined;

  return { start, end };
}

class ClosureAnalysis {
  readonly #sources: SourceTable;
  readonly #diagnostics: CapabilityDiagnostic[];
  readonly #managedSite?: ManagedImportSiteBinding;
  readonly #pending?: PendingManagedImport[];
  readonly #queued = new Set<string>();
  readonly #checkedModules = new Set<string>();
  readonly #checkedNamespaces = new Set<string>();
  readonly #reported = new Set<string>();
  readonly #checkedAuthoredImports = new Set<string>();
  readonly #queue: PendingBinding[] = [];
  readonly #assignedValues = new Map<string, CanonicalExpression[]>();
  readonly #checkedDestructuringSources = new WeakSet<CanonicalExpression>();
  readonly #lintOwnedEvalAliases = new WeakMap<ModuleInfo, ReadonlyMap<number, number>>();

  constructor(
    sources: SourceTable,
    diagnostics: CapabilityDiagnostic[],
    managedSite?: ManagedImportSiteBinding,
    pending?: PendingManagedImport[],
  ) {
    this.#pending = pending;
    this.#sources = sources;
    this.#diagnostics = diagnostics;
    this.#managedSite = managedSite;
  }

  addModule(module: ModuleInfo): void {
    this.checkModuleEvaluation(module, [displayFile(module.filename)]);

    if (module.exports.has("default") || module.reexports.has("default"))
      this.enqueueExport(module, "default", [displayFile(module.filename), "default"]);
    else this.enqueueNamespace(module, [displayFile(module.filename), "export"]);

    this.drain();
  }

  private drain(): void {
    while (this.#queue.length) {
      const pending = this.#queue.shift()!;
      const entry = pending.module.bindings.get(pending.bindingId);

      if (!entry) {
        this.error(
          pending.module,
          "HES-CAPABILITY-RESOLVE",
          `Browser binding ${pending.path.join(" -> ")} cannot be resolved.`,
          { start: 0, end: 0 },
        );

        continue;
      }

      if (entry.specifier) {
        this.resolveImport(pending.module, entry.specifier, pending.path);

        continue;
      }

      const references: Reference[] = [];

      if (entry.declarations) {
        for (const declaration of entry.declarations) {
          visitPatternDefaults(declaration.pattern, (expression) =>
            collectExpression(expression, references, entry.module),
          );

          if (declaration.initializer)
            collectValue(declaration.initializer, references, entry.module);
        }
      } else collectStatementReferences(entry.statement, references, entry.module);

      for (const value of this.#assignedValues.get(
        `${modulePathKey(entry.module)}#${pending.bindingId}`,
      ) ?? [])
        collectExpression(value, references, entry.module);

      for (const reference of references)
        this.resolveReference(entry.module, reference, pending.path);
    }
  }

  private enqueue(module: ModuleInfo, bindingId: string, path: readonly string[]): void {
    const item = `${modulePathKey(module)}#${bindingId}`;

    if (this.#queued.has(item)) return;

    this.#queued.add(item);

    this.#queue.push({ module, bindingId, path });
  }

  private checkModuleEvaluation(module: ModuleInfo, path: readonly string[]): void {
    const moduleKey = modulePathKey(module);

    if (this.#checkedModules.has(moduleKey)) return;

    this.#checkedModules.add(moduleKey);

    if (module.sourceError) {
      const { code, message, span } = module.sourceError;

      this.error(
        module,
        "HES-CAPABILITY-UNRESOLVED",
        `Browser binding ${path.join(" -> ")} contains executable syntax whose provenance cannot be classified. [${code}] ${message}`,
        span ?? { start: 0, end: 0 },
        true,
      );

      return;
    }

    this.checkAuthoredEnvImports(module, path);

    for (const statement of module.ir.body) {
      if (
        statement.kind === "import" ||
        statement.kind === "export-all" ||
        (statement.kind === "export-list" && statement.source !== null)
      ) {
        const dependency = this.dependency(module, statement.source!, path, statement.span);

        if (dependency && statement.kind === "import") {
          for (const specifier of statement.specifiers) {
            if (specifier.kind === "namespace") continue;

            const name = specifier.kind === "default" ? "default" : specifier.imported;

            this.requiredExport(
              dependency,
              name,
              [...path, `${statement.source}.${name}`],
              module,
              statement.span,
            );
          }
        }

        continue;
      }

      collectStatementEvaluation(
        statement,
        (reference) => this.resolveReference(module, reference, path),
        module,
      );
    }

    for (const [name, reference] of module.reexports)
      this.requiredExport(module, name, [...path, name], module, reference.span);

    // Binding reads can run getters, including in otherwise unused declarations.
    for (const key of module.bindingKeys) {
      this.resolveReference(module, key, path);

      if (!key.reads?.length || !this.isSymbolBinding(module, key, path)) {
        this.error(
          module,
          "HES-CAPABILITY-UNRESOLVED",
          `Browser binding ${path.join(" -> ")} cannot establish the source and constant Symbol.for key of a computed binding.`,
          key.span,
        );

        continue;
      }

      for (const source of key.reads) this.checkDestructuringRead(module, { source }, path);
    }
  }

  private isSymbolBinding(
    module: ModuleInfo,
    key: CapabilityBindingKey,
    path: readonly string[],
  ): boolean {
    if (!key.id) return false;

    const binding = module.bindings.get(key.id);
    let value = module.constants.get(key.id);

    if (binding?.statement.kind === "import" && binding.specifier?.kind === "named") {
      const { source, span } = binding.statement;
      const dependency = this.dependency(module, source, path, span);

      if (!dependency) return false;

      const target = this.requiredExport(
        dependency,
        binding.specifier.imported,
        [...path, source],
        module,
        key.span,
      );

      if (!target?.bindingId) return false;

      value = target.module.constants.get(target.bindingId);
    }

    if (value?.kind !== "call" || value.optional || value.arguments.length !== 1) return false;

    const {
      callee,
      arguments: [argument],
    } = value;

    return (
      callee.kind === "member" &&
      !callee.computed &&
      !callee.optional &&
      callee.object.kind === "identifier" &&
      unboundIdentifier(callee.object) === "Symbol" &&
      callee.property.kind === "identifier" &&
      callee.property.name === "for" &&
      argument?.kind === "literal" &&
      typeof argument.value === "string"
    );
  }

  private checkAuthoredEnvImports(module: ModuleInfo, path: readonly string[]): void {
    const identity = modulePathKey(module);

    if (this.#checkedAuthoredImports.has(identity)) return;

    this.#checkedAuthoredImports.add(identity);

    for (const span of authoredEnvValueImports(module.filename, module.source))
      this.error(
        module,
        "HES-CAPABILITY",
        `Browser binding ${path.join(" -> ")} reaches host capability hesperia/env.`,
        span,
        true,
      );

    let requests: ReturnType<Bun.Transpiler["scanImports"]>;

    try {
      requests = authoredImportScanner.scanImports(module.source);
    } catch {
      return;
    }

    for (const request of requests) {
      if (request.kind !== "import-statement") continue;

      const dependency = this.#sources.authoredImport(module.filename, request.path);

      if (dependency) this.checkAuthoredEnvImports(dependency, [...path, request.path]);
    }
  }

  private resolveReference(
    module: ModuleInfo,
    reference: Reference,
    path: readonly string[],
  ): void {
    if (reference.importSource) {
      const specifiers = enumerateFiniteImportSpecifiers(reference.importSource, module.constants);

      if (!specifiers) {
        const mapped =
          this.#managedSite || this.#pending ? managedImportSpan(module, reference) : undefined;

        if (
          mapped &&
          this.#managedSite &&
          modulePathKey(module) === key(this.#managedSite.managedSourceFilename) &&
          digestText(module.source) === this.#managedSite.managedSourceDigest &&
          mapped.start === this.#managedSite.managedSourceSpan.start &&
          mapped.end === this.#managedSite.managedSourceSpan.end
        )
          return;

        const refuse = () =>
          this.error(
            module,
            "HES-CAPABILITY-DYNAMIC",
            `Browser binding ${path.join(" -> ")} contains a dynamic import whose complete target set cannot be determined.`,
            reference.span,
          );

        if (this.#pending && mapped)
          this.#pending.push({
            filename: module.filename,
            digest: digestText(module.source),
            span: mapped,
            refuse,
          });
        else refuse();

        return;
      }

      for (const source of specifiers) {
        const dependency = this.dependency(module, source, path, reference.span);

        if (dependency) this.enqueueNamespace(dependency, [...path, `import(${source})`]);
      }

      return;
    }

    const assignedValue = reference.destructured
      ? this.checkDestructuringRead(module, reference.destructured, [...path, reference.name])
      : reference.assignedValue;

    if (assignedValue && reference.id && module.bindings.has(reference.id)) {
      const bindingKey = `${modulePathKey(module)}#${reference.id}`;
      const values = this.#assignedValues.get(bindingKey) ?? [];

      values.push(assignedValue);

      this.#assignedValues.set(bindingKey, values);

      if (this.#queued.has(bindingKey))
        for (const item of collectExpression(assignedValue, [], module))
          this.resolveReference(module, item, [...path, reference.name]);

      return;
    }

    if (!reference.id || reference.id.startsWith("unresolved/")) {
      if (reference.refusal === "unresolved-write")
        this.error(
          module,
          "HES-CAPABILITY-UNRESOLVED",
          `Browser binding ${path.join(" -> ")} cannot resolve a destructuring assignment target.`,
          reference.span,
        );
      else if (reference.refusal === "unknown-constructor")
        this.error(
          module,
          "HES-CAPABILITY-DYNAMIC",
          `Browser binding ${path.join(" -> ")} reaches an unknown function constructor whose execution cannot be classified.`,
          reference.span,
        );
      else if (reference.refusal === "reflected-global" || reference.name === "Reflect.get")
        this.error(
          module,
          "HES-CAPABILITY-DYNAMIC",
          `Browser binding ${path.join(" -> ")} reaches a reflected global property whose execution cannot be classified.`,
          reference.span,
        );
      else if (
        !reference.lintOwnedNativeCall &&
        (reference.name === "Function" ||
          (reference.name === "eval" && !this.isLintOwnedEvalAlias(module, reference.span)))
      )
        this.error(
          module,
          "HES-CAPABILITY-DYNAMIC",
          `Browser binding ${path.join(" -> ")} reaches native ${reference.name}, which can execute code outside the checked module graph.`,
          reference.span,
        );

      if (reference.name === "process" || reference.name === "Bun" || reference.name === "Deno")
        this.error(
          module,
          "HES-CAPABILITY",
          `Browser binding ${path.join(" -> ")} reaches host capability ${reference.name}.`,
          reference.span,
        );

      return;
    }

    const entry = module.bindings.get(reference.id);

    if (!entry) return;

    if (
      reference.namespaceMember !== undefined &&
      entry.specifier?.kind === "namespace" &&
      entry.specifier.bindingId === reference.id &&
      entry.statement.kind === "import"
    ) {
      const { source, span } = entry.statement;
      const dependency = this.dependency(module, source, path, span);

      if (!dependency) return;

      const name = reference.namespaceMember;
      const targets = this.resolveExport(dependency, name, [...path, source, name], new Set());

      // A later escape still needs the entire namespace, even after a precise read.
      if (targets?.length === 1 && targets[0]?.bindingId) {
        this.enqueueResolved(targets[0]);

        return;
      }

      this.enqueueNamespace(dependency, [...path, source]);

      return;
    }

    this.enqueue(module, reference.id, [...path, reference.name]);
  }

  private checkDestructuringRead(
    module: ModuleInfo,
    { source, key }: NonNullable<Reference["destructured"]>,
    path: readonly string[],
  ): CanonicalExpression {
    // Each key selects a different property, but the source runs only once.
    if (!this.#checkedDestructuringSources.has(source)) {
      this.#checkedDestructuringSources.add(source);

      for (const item of collectExpression(source, [], module)) {
        this.resolveReference(module, item, path);

        if (item.span !== source.span || key === undefined) {
          const value: CanonicalExpression = {
            kind: "identifier",
            name: item.name,
            referenceId: item.id,
            span: item.span,
          };

          if (isGlobalObjectExpression(value, module))
            this.resolveReference(module, { name: "Reflect.get", span: item.span }, path);
        }
      }
    }

    if (key === undefined) return source;

    const read: CanonicalExpression = {
      kind: "member",
      object: source,
      property: { kind: "literal", value: key, span: source.span },
      computed: true,
      optional: false,
      span: source.span,
    };
    const reference = isNativeFunctionConstructor(read, module)
      ? { name: "Function", span: source.span }
      : (unresolvedConstructorMember(read, module) ??
        unresolvedFunctionMember(read, module) ??
        nativeGlobalMember(read, module));

    if (reference) this.resolveReference(module, reference, path);
    else if (isGlobalObjectExpression(source, module))
      this.error(
        module,
        "HES-CAPABILITY-UNRESOLVED",
        `Browser binding ${path.join(" -> ")} cannot establish the value copied from a global object.`,
        source.span,
      );

    return read;
  }

  private isLintOwnedEvalAlias(module: ModuleInfo, span: SourceSpan): boolean {
    let aliases = this.#lintOwnedEvalAliases.get(module);

    if (!aliases) {
      aliases = collectLintOwnedEvalAliases(module);

      this.#lintOwnedEvalAliases.set(module, aliases);
    }

    return aliases.get(span.start) === span.end;
  }

  private resolveImport(
    module: ModuleInfo,
    specifier: CanonicalImportSpecifier,
    path: readonly string[],
  ): void {
    const statement = module.bindings.get(specifier.bindingId ?? "")?.statement;

    if (!statement || statement.kind !== "import") return;

    const source = statement.source;
    const dependency = this.dependency(module, source, path, statement.span);

    if (!dependency) return;

    if (specifier.kind === "namespace") {
      this.enqueueNamespace(dependency, [...path, source]);

      return;
    }

    const name = specifier.kind === "default" ? "default" : specifier.imported;

    this.enqueueExport(dependency, name, [...path, `${source}.${name}`], module, statement.span);
  }

  private dependency(
    module: ModuleInfo,
    source: string,
    path: readonly string[],
    span: SourceSpan,
  ): ModuleInfo | undefined {
    const resolution = this.#sources.resolve(module.filename, source);
    const dependency = this.#sources.resolveImport(module.filename, source);

    if (!dependency && resolution.kind === "failure" && resolution.code === "HOST_IMPORT") {
      this.error(
        module,
        "HES-CAPABILITY",
        `Browser binding ${path.join(" -> ")} reaches host capability ${source}.`,
        span,
      );

      return;
    }

    if (!dependency) {
      const resolutionDetail =
        resolution.kind === "failure" &&
        source.startsWith("hesperia:plugin/") &&
        (resolution.code === "PACKAGE_NOT_FOUND" || resolution.code === "MODULE_NOT_FOUND")
          ? ` ${resolution.message}`
          : "";

      this.error(
        module,
        "HES-CAPABILITY-RESOLVE",
        `Browser binding ${path.join(" -> ")} imports missing module ${source}.${resolutionDetail}`,
        span,
      );

      return;
    }

    if (/(?:^|[\\/])\+route\.ts$/u.test(dependency.filename)) {
      this.error(
        dependency,
        "HES-ROUTE-SERVER",
        `Browser binding ${path.join(" -> ")} imports a server-only route declaration. Only its separately extracted guard may enter the browser.`,
        { start: 0, end: 0 },
      );

      return;
    }

    this.checkModuleEvaluation(dependency, [...path, source]);

    return dependency.sourceError ? undefined : dependency;
  }

  private enqueueNamespace(module: ModuleInfo, path: readonly string[]): void {
    const moduleKey = modulePathKey(module);

    if (this.#checkedNamespaces.has(moduleKey)) return;

    this.#checkedNamespaces.add(moduleKey);

    for (const name of this.exportNames(module, path)) {
      const targets = this.resolveExport(module, name, path, new Set());

      // Ambiguous star exports are absent from a native module namespace.
      if (targets?.length === 1) this.enqueueResolved(targets[0]!);
    }
  }

  private enqueueExport(
    module: ModuleInfo,
    name: string,
    path: readonly string[],
    requester = module,
    span: SourceSpan = { start: 0, end: 0 },
  ): void {
    const target = this.requiredExport(module, name, path, requester, span);

    if (target) this.enqueueResolved(target);
  }

  private requiredExport(
    module: ModuleInfo,
    name: string,
    path: readonly string[],
    requester: ModuleInfo,
    span: SourceSpan,
  ): ResolvedExport | undefined {
    const targets = this.resolveExport(module, name, path, new Set());

    if (!targets) return;

    if (targets.length !== 1) {
      this.error(
        requester,
        "HES-CAPABILITY-RESOLVE",
        `Browser binding ${path.join(" -> ")} imports ${targets.length ? "ambiguous" : "missing"} export ${name} from ${displayFile(module.filename)}.`,
        span,
      );

      return;
    }

    return targets[0];
  }

  private enqueueResolved(target: ResolvedExport): void {
    if (target.bindingId) this.enqueue(target.module, target.bindingId, target.path);
    else this.enqueueNamespace(target.module, target.path);
  }

  private resolveExport(
    module: ModuleInfo,
    name: string,
    path: readonly string[],
    seen: ReadonlySet<string>,
  ): ResolvedExport[] | undefined {
    const token = `${modulePathKey(module)}#${name}`;

    if (seen.has(token)) return [];

    const visited = new Set(seen).add(token);
    const bindingId = module.exports.get(name);

    if (bindingId) {
      const entry = module.bindings.get(bindingId);

      if (entry?.specifier && entry.statement.kind === "import") {
        const source = entry.statement.source;
        const dependency = this.dependency(module, source, path, entry.statement.span);

        if (!dependency) return undefined;

        const imported =
          entry.specifier.kind === "default"
            ? "default"
            : entry.specifier.kind === "named"
              ? entry.specifier.imported
              : null;
        const nextPath = [...path, `${source}.${imported ?? "*"}`];

        return imported === null
          ? [{ module: dependency, path: nextPath }]
          : this.resolveExport(dependency, imported, nextPath, visited);
      }

      return [{ module, bindingId, path }];
    }

    const indirect = module.reexports.get(name);

    if (indirect) {
      const dependency = this.dependency(module, indirect.source, path, indirect.span);

      if (!dependency) return undefined;

      const nextPath = [...path, `${indirect.source}.${indirect.imported ?? "*"}`];

      return indirect.imported === null
        ? [{ module: dependency, path: nextPath }]
        : this.resolveExport(dependency, indirect.imported, nextPath, visited);
    }

    if (name === "default") return [];

    const found = new Map<string, ResolvedExport>();

    for (const star of module.starExports) {
      const dependency = this.dependency(module, star.source, path, star.span);

      if (!dependency) return undefined;

      const targets = this.resolveExport(
        dependency,
        name,
        [...path, `${star.source}.${name}`],
        visited,
      );

      if (!targets) return undefined;

      for (const target of targets)
        found.set(`${modulePathKey(target.module)}#${target.bindingId ?? "*"}`, target);
    }

    return [...found.values()];
  }

  private exportNames(
    module: ModuleInfo,
    path: readonly string[],
    seen = new Set<string>(),
  ): Set<string> {
    const moduleKey = modulePathKey(module);

    if (seen.has(moduleKey)) return new Set();

    seen.add(moduleKey);

    const names = new Set([...module.exports.keys(), ...module.reexports.keys()]);

    for (const star of module.starExports) {
      const dependency = this.dependency(module, star.source, path, star.span);

      if (!dependency) continue;

      for (const name of this.exportNames(dependency, [...path, star.source], seen))
        if (name !== "default") names.add(name);
    }

    return names;
  }

  private error(
    module: ModuleInfo,
    code: string,
    message: string,
    span: SourceSpan,
    alreadyAuthored = false,
  ): void {
    const mapped = alreadyAuthored ? span : authoredSpan(module, span);
    const item =
      code === "HES-CAPABILITY" && message.endsWith("host capability hesperia/env.")
        ? `${code}:${module.filename}:hesperia/env`
        : `${code}:${module.filename}:${mapped.start}:${mapped.end}`;

    if (this.#reported.has(item)) return;

    this.#reported.add(item);

    this.#diagnostics.push({
      code,
      severity: "error",
      message,
      span: mapped,
      filename: module.filename,
    });
  }
}

function authoredEnvValueImports(filename: string, source: string): readonly SourceSpan[] {
  try {
    if (!authoredImportScanner.scanImports(source).some((item) => item.path === "hesperia/env"))
      return [];
  } catch {
    if (!source.includes("hesperia") && !source.includes("\\u")) return [];
  }

  const parsed = parseSync(filename, source, {
    lang: /\.(?:tsx|jsx)$/u.test(filename) ? "tsx" : "ts",
    astType: "ts",
    range: true,
    sourceType: "module",
  });
  const spans: SourceSpan[] = [];

  for (const statement of parsed.program.body) {
    if (
      statement.type !== "ImportDeclaration" &&
      statement.type !== "ExportNamedDeclaration" &&
      statement.type !== "ExportAllDeclaration"
    )
      continue;

    if (statement.source?.value !== "hesperia/env") continue;

    if (statement.type === "ImportDeclaration") {
      if (statement.importKind === "type") continue;

      if (
        statement.specifiers.length > 0 &&
        statement.specifiers.every(
          (specifier) => specifier.type === "ImportSpecifier" && specifier.importKind === "type",
        )
      )
        continue;
    } else {
      if (statement.exportKind === "type") continue;

      if (
        statement.type === "ExportNamedDeclaration" &&
        statement.specifiers.length > 0 &&
        statement.specifiers.every((specifier) => specifier.exportKind === "type")
      )
        continue;
    }

    spans.push({ start: statement.source.start, end: statement.source.end });
  }

  return spans;
}

function indexStatement(
  statement: CanonicalStatement,
  module: ModuleInfo,
  bindings: Map<string, BindingEntry>,
  exports: Map<string, string>,
): void {
  if (statement.kind === "import") {
    for (const specifier of statement.specifiers)
      if (specifier.bindingId) bindings.set(specifier.bindingId, { module, statement, specifier });

    return;
  }

  if (statement.kind === "export") {
    indexStatement(statement.declaration, module, bindings, exports);

    for (const item of statement.exportedBindings ?? [])
      exports.set(item.exported, item.referenceId);

    if (statement.exportKind === "default" && statement.declaration.kind === "expression") {
      const expression = statement.declaration.expression;

      if (expression.kind === "identifier" && expression.referenceId)
        exports.set("default", expression.referenceId);
      else {
        const bindingId = "export/default";

        bindings.set(bindingId, { module, statement: statement.declaration });

        exports.set("default", bindingId);
      }
    }

    return;
  }

  if (statement.kind === "export-list") {
    for (const item of statement.specifiers) {
      if (statement.source !== null)
        module.reexports.set(item.exported, {
          source: statement.source,
          imported: item.local,
          span: statement.span,
        });
      else if (item.referenceId) exports.set(item.exported, item.referenceId);
    }

    return;
  }

  if (statement.kind === "export-all") {
    const reference = { source: statement.source, imported: null, span: statement.span };

    if (statement.exported !== null) module.reexports.set(statement.exported, reference);
    else module.starExports.push(reference);

    return;
  }

  if (statement.kind === "function" || statement.kind === "class") {
    if (statement.bindingId) bindings.set(statement.bindingId, { module, statement });

    if (statement.kind === "function") {
      for (const child of statement.body.body) indexStatement(child, module, bindings, exports);
    }

    return;
  }

  if (statement.kind === "variable") {
    for (const declaration of statement.declarations) {
      for (const bindingId of patternBindingIds(declaration.pattern))
        bindings.set(bindingId, {
          module,
          statement,
          declarations: [...(bindings.get(bindingId)?.declarations ?? []), declaration],
        });

      for (const bindingId of declaration.hoistedBindingIds ?? [])
        if (!bindings.has(bindingId))
          bindings.set(bindingId, { module, statement, declarations: [] });
    }

    return;
  }

  if (statement.kind === "block") {
    for (const child of statement.body) indexStatement(child, module, bindings, exports);
  } else if (statement.kind === "switch") {
    for (const branch of statement.cases)
      for (const child of branch.consequent) indexStatement(child, module, bindings, exports);
  } else if (statement.kind === "try") {
    indexStatement(statement.body, module, bindings, exports);

    if (statement.handler) {
      const { param, body, span } = statement.handler;

      if (param)
        for (const bindingId of patternBindingIds(param))
          bindings.set(bindingId, {
            module,
            statement,
            declarations: [{ pattern: param, initializer: null, span }],
          });

      indexStatement(body, module, bindings, exports);
    }

    if (statement.finalizer) indexStatement(statement.finalizer, module, bindings, exports);
  } else if (statement.kind === "if") {
    indexStatement(statement.consequent, module, bindings, exports);

    if (statement.alternate) indexStatement(statement.alternate, module, bindings, exports);
  } else if (statement.kind === "for") {
    if (statement.init?.kind === "variable")
      indexStatement(statement.init, module, bindings, exports);

    indexStatement(statement.body, module, bindings, exports);
  } else if (statement.kind === "for-of" || statement.kind === "for-in") {
    if (statement.left.kind === "declaration") {
      for (const bindingId of patternBindingIds(statement.left.pattern))
        bindings.set(bindingId, {
          module,
          statement,
          declarations: [
            ...(bindings.get(bindingId)?.declarations ?? []),
            {
              pattern: statement.left.pattern,
              initializer: statement.right,
              span: statement.left.span,
            },
          ],
        });

      for (const bindingId of statement.left.hoistedBindingIds ?? [])
        if (!bindings.has(bindingId))
          bindings.set(bindingId, { module, statement, declarations: [] });
    }

    indexStatement(statement.body, module, bindings, exports);
  } else if (
    statement.kind === "while" ||
    statement.kind === "do-while" ||
    statement.kind === "labeled"
  ) {
    indexStatement(statement.body, module, bindings, exports);
  }
}

function indexNestedBindings(
  value: unknown,
  module: ModuleInfo,
  bindings: Map<string, BindingEntry>,
  exports: Map<string, string>,
  constants: Map<string, CanonicalExpression>,
): void {
  if (!value || typeof value !== "object") return;

  if (Array.isArray(value)) {
    for (const item of value) indexNestedBindings(item, module, bindings, exports, constants);

    return;
  }

  const record = value as Record<string, unknown>;

  if (record.kind === "arrow" || record.kind === "function-expression") {
    const body = record.body;

    if (
      body &&
      typeof body === "object" &&
      (body as { readonly kind?: unknown }).kind === "block"
    ) {
      for (const statement of (body as CanonicalStatementBlock).body)
        indexStatement(statement, module, bindings, exports);
    }
  }

  if (record.kind === "variable" && record.declarationKind === "const") {
    for (const declaration of (value as Extract<CanonicalStatement, { kind: "variable" }>)
      .declarations)
      if (
        declaration.pattern.kind === "identifier" &&
        declaration.pattern.bindingId &&
        declaration.initializer &&
        !isCanonicalChild(declaration.initializer)
      )
        constants.set(declaration.pattern.bindingId, declaration.initializer);
  }

  if (record.kind === "class") {
    // Static blocks execute at definition time. Method bodies also need their
    // own bindings so a later read can retain a locally assigned callback.
    for (const element of (value as ClassContents).elements)
      if (element.kind === "static-block" || element.kind === "method")
        indexStatement(element.body, module, bindings, exports);
  }

  for (const item of Object.values(record))
    indexNestedBindings(item, module, bindings, exports, constants);
}

function collectStatementReferences(
  statement: CanonicalStatement,
  references: Reference[],
  module?: ModuleInfo,
): void {
  switch (statement.kind) {
    case "switch":
      collectExpression(statement.discriminant, references, module);

      for (const branch of statement.cases) {
        if (branch.test) collectExpression(branch.test, references, module);

        for (const child of branch.consequent)
          collectStatementReferences(child, references, module);
      }

      return;
    case "class":
      collectClassReferences(statement, references, module);

      return;
    case "try":
      collectBlock(statement.body, references, module);

      if (statement.handler) {
        if (statement.handler.param)
          visitPatternDefaults(statement.handler.param, (expression) =>
            collectExpression(expression, references, module),
          );

        collectBlock(statement.handler.body, references, module);
      }

      if (statement.finalizer) collectBlock(statement.finalizer, references, module);

      return;
    case "variable":
      for (const declaration of statement.declarations) {
        visitPatternDefaults(declaration.pattern, (expression) =>
          collectExpression(expression, references, module),
        );

        if (declaration.initializer) collectValue(declaration.initializer, references, module);
      }

      return;
    case "function":
      for (const parameter of statement.parameters)
        visitPatternDefaults(parameter, (expression) =>
          collectExpression(expression, references, module),
        );

      collectBlock(statement.body, references, module);

      return;
    case "return":
      if (statement.argument) collectValue(statement.argument, references, module);

      return;
    case "expression":
      collectExpression(statement.expression, references, module);

      return;
    case "if":
      collectExpression(statement.test, references, module);

      collectStatementReferences(statement.consequent, references, module);

      if (statement.alternate) collectStatementReferences(statement.alternate, references, module);

      return;
    case "throw":
      collectExpression(statement.argument, references, module);

      return;
    case "for":
      if (statement.init?.kind === "variable")
        collectStatementReferences(statement.init, references, module);
      else if (statement.init) collectExpression(statement.init, references, module);

      if (statement.test) collectExpression(statement.test, references, module);

      if (statement.update) collectExpression(statement.update, references, module);

      collectStatementReferences(statement.body, references, module);

      return;
    case "for-of":
    case "for-in":
      collectExpression(statement.right, references, module);

      if (statement.left.kind === "declaration")
        visitPatternDefaults(statement.left.pattern, (expression) =>
          collectExpression(expression, references, module),
        );
      else
        collectAssignmentTarget(
          statement.left.target,
          (reference) => references.push(reference),
          module,
        );

      collectStatementReferences(statement.body, references, module);

      return;
    case "while":
    case "do-while":
      collectExpression(statement.test, references, module);

      collectStatementReferences(statement.body, references, module);

      return;
    case "labeled":
      collectStatementReferences(statement.body, references, module);

      return;
    case "break":
    case "continue":
      return;
    case "block":
      collectBlock(statement, references, module);

      return;
    case "export":
      collectStatementReferences(statement.declaration, references, module);

      return;
    case "import":
    case "export-list":
    case "export-all":
      return;
  }
}

function collectStatementEvaluation(
  statement: CanonicalStatement,
  visit: (reference: Reference) => void,
  module?: ModuleInfo,
): void {
  switch (statement.kind) {
    case "switch":
      collectEvaluationExpression(statement.discriminant, visit, module);

      for (const branch of statement.cases) {
        if (branch.test) collectEvaluationExpression(branch.test, visit, module);

        for (const child of branch.consequent) collectStatementEvaluation(child, visit, module);
      }

      return;
    case "class":
      collectClassEvaluation(statement, visit, module);

      return;
    case "try":
      collectStatementEvaluation(statement.body, visit, module);

      if (statement.handler) {
        if (statement.handler.param)
          visitPatternDefaults(statement.handler.param, (expression) =>
            collectEvaluationExpression(expression, visit, module),
          );

        collectStatementEvaluation(statement.handler.body, visit, module);
      }

      if (statement.finalizer) collectStatementEvaluation(statement.finalizer, visit, module);

      return;
    case "variable":
      for (const declaration of statement.declarations) {
        visitPatternDefaults(declaration.pattern, (expression) =>
          collectEvaluationExpression(expression, visit, module),
        );

        if (declaration.initializer) collectEvaluationValue(declaration.initializer, visit, module);
      }

      return;
    case "expression":
      collectEvaluationExpression(statement.expression, visit, module);

      return;
    case "if":
      collectExpression(statement.test, [], module).forEach(visit);

      collectStatementEvaluation(statement.consequent, visit, module);

      if (statement.alternate) collectStatementEvaluation(statement.alternate, visit, module);

      return;
    case "throw":
      collectExpression(statement.argument, [], module).forEach(visit);

      return;
    case "for":
      if (statement.init?.kind === "variable")
        collectStatementEvaluation(statement.init, visit, module);
      else if (statement.init) collectEvaluationExpression(statement.init, visit, module);

      if (statement.test) collectEvaluationExpression(statement.test, visit, module);

      if (statement.update) collectEvaluationExpression(statement.update, visit, module);

      collectStatementEvaluation(statement.body, visit, module);

      return;
    case "for-of":
    case "for-in":
      collectEvaluationExpression(statement.right, visit, module);

      if (statement.left.kind === "declaration")
        visitPatternDefaults(statement.left.pattern, (expression) =>
          collectEvaluationExpression(expression, visit, module),
        );
      else {
        const target = statement.left.target;

        if (target.kind === "identifier")
          visit({
            id: target.referenceId,
            name: target.name,
            span: target.span,
            assignedValue: statement.right,
          });
        else {
          collectAssignmentTarget(target, visit, module);

          collectExpression(statement.right, [], module).forEach(visit);
        }
      }

      collectStatementEvaluation(statement.body, visit, module);

      return;
    case "while":
    case "do-while":
      collectEvaluationExpression(statement.test, visit, module);

      collectStatementEvaluation(statement.body, visit, module);

      return;
    case "labeled":
      collectStatementEvaluation(statement.body, visit, module);

      return;
    case "break":
    case "continue":
      return;
    case "export":
      collectStatementEvaluation(statement.declaration, visit, module);

      return;
    case "block":
      for (const item of statement.body) collectStatementEvaluation(item, visit, module);

      return;
    case "function":
    case "return":
    case "import":
    case "export-list":
    case "export-all":
      return;
  }
}

function collectEvaluationValue(
  value: CanonicalExpression | CanonicalChild,
  visit: (reference: Reference) => void,
  module?: ModuleInfo,
): void {
  if (isCanonicalChild(value)) {
    const references: Reference[] = [];

    collectChild(value, references, module);

    references.forEach(visit);

    return;
  }

  collectEvaluationExpression(value, visit, module);
}

function directNamespaceRead(
  expression: Extract<CanonicalExpression, { kind: "member" }>,
  module: ModuleInfo | undefined,
): Reference | undefined {
  if (
    expression.optional ||
    expression.computed ||
    expression.property.kind !== "identifier" ||
    expression.property.name === "constructor" ||
    expression.object.kind !== "identifier" ||
    !expression.object.referenceId ||
    module?.bindings.get(expression.object.referenceId)?.specifier?.kind !== "namespace"
  )
    return undefined;

  return {
    id: expression.object.referenceId,
    name: expression.object.name,
    span: expression.object.span,
    namespaceMember: expression.property.name,
  };
}

function collectEvaluationExpression(
  expression: CanonicalExpression,
  visit: (reference: Reference) => void,
  module?: ModuleInfo,
  valueRead = false,
): void {
  if (expression.kind === "import-expression") {
    visit({ name: "import", span: expression.span, importSource: expression.source });

    collectEvaluationExpression(expression.source, visit, module);

    if (expression.options) collectEvaluationExpression(expression.options, visit, module);

    return;
  }

  if (expression.kind === "class") return collectClassEvaluation(expression, visit, module);

  if (expression.kind === "arrow" || expression.kind === "function-expression") return;

  if (expression.kind === "identifier") {
    visit({ id: expression.referenceId, name: expression.name, span: expression.span });

    return;
  }

  if (expression.kind === "template") {
    for (const item of expression.expressions) collectEvaluationExpression(item, visit, module);

    return;
  }

  if (expression.kind === "sequence") {
    for (const item of expression.expressions) collectEvaluationExpression(item, visit, module);

    return;
  }

  if (expression.kind === "await")
    return collectEvaluationExpression(expression.expression, visit, module);

  if (expression.kind === "yield") {
    if (expression.expression) collectEvaluationExpression(expression.expression, visit, module);

    return;
  }

  if (expression.kind === "member") {
    const metadataConstructor = unknownFunctionMetadataConstructor(expression, module);

    if (metadataConstructor) {
      collectSequencePrefixes(expression.object, (prefix) =>
        collectEvaluationExpression(prefix, visit, module),
      );

      collectEvaluationExpression(metadataConstructor.object, visit, module);

      if (metadataConstructor.computed)
        collectEvaluationExpression(metadataConstructor.property, visit, module);

      if (expression.computed) collectEvaluationExpression(expression.property, visit, module);

      return;
    }

    if (isFunctionMetadata(expression, module)) {
      if (!isIntrinsicNativeFunctionValue(expression.object, module))
        collectEvaluationExpression(expression.object, visit, module);
      else
        collectComputedMemberOperands(expression.object, (child) =>
          collectEvaluationExpression(child, visit, module),
        );

      if (expression.computed) collectEvaluationExpression(expression.property, visit, module);

      return;
    }

    if (isNativeFunctionConstructor(expression, module)) {
      collectSequencePrefixes(expression.object, (prefix) =>
        collectEvaluationExpression(prefix, visit, module),
      );

      visit({ name: "Function", span: expression.span });

      if (expression.computed) collectEvaluationExpression(expression.property, visit, module);

      return;
    }

    const unresolvedConstructor = unresolvedConstructorMember(expression, module);

    if (unresolvedConstructor) {
      collectSequencePrefixes(expression.object, (prefix) =>
        collectEvaluationExpression(prefix, visit, module),
      );

      visit(unresolvedConstructor);

      if (expression.computed) collectEvaluationExpression(expression.property, visit, module);

      return;
    }

    const unresolved = unresolvedFunctionMember(expression, module);

    if (unresolved) {
      collectSequencePrefixes(expression.object, (prefix) =>
        collectEvaluationExpression(prefix, visit, module),
      );

      visit(unresolved);

      if (expression.computed) collectEvaluationExpression(expression.property, visit, module);

      return;
    }

    const native = nativeGlobalMember(expression, module);

    if (native) {
      collectSequencePrefixes(expression.object, (prefix) =>
        collectEvaluationExpression(prefix, visit, module),
      );

      visit(native);

      if (expression.computed) collectEvaluationExpression(expression.property, visit, module);

      return;
    }

    const selected = valueRead && directNamespaceRead(expression, module);

    if (selected) return visit(selected);

    collectEvaluationExpression(expression.object, visit, module);

    if (expression.computed) collectEvaluationExpression(expression.property, visit, module);

    return;
  }

  if (expression.kind === "call" || expression.kind === "new") {
    if (expression.kind === "call") {
      const native = reflectedNativeExecution(expression, module);

      if (native) visit(native);
    }

    collectExpression(expression, [], module).forEach(visit);

    return;
  }

  if (expression.kind === "assignment") {
    if (collectDestructuringWrites(expression, visit, module)) return;

    if (expression.left.kind === "identifier" && expression.left.referenceId) {
      visit({
        id: expression.left.referenceId,
        name: expression.left.name,
        span: expression.left.span,
        assignedValue: expression.right,
      });

      if (expression.operator !== "=") collectEvaluationExpression(expression.left, visit, module);
    } else {
      collectAssignmentTarget(expression.left, (reference) => visit(reference), module);

      collectExpression(expression.right, [], module).forEach(visit);
    }

    collectEvaluationExpression(expression.right, visit, module);

    return;
  }

  if (expression.kind === "binary") {
    collectEvaluationExpression(expression.left, visit, module);

    collectEvaluationExpression(expression.right, visit, module);

    return;
  }

  if (expression.kind === "unary") {
    if (
      collectTypeofConstructorOperands(
        expression,
        (operand) => collectEvaluationExpression(operand, visit, module),
        module,
      )
    )
      return;

    return collectEvaluationExpression(
      expression.argument,
      visit,
      module,
      expression.operator === "typeof",
    );
  }

  if (expression.kind === "conditional") {
    collectEvaluationExpression(expression.test, visit, module);

    collectEvaluationExpression(expression.consequent, visit, module, true);

    collectEvaluationExpression(expression.alternate, visit, module, true);

    return;
  }

  if (expression.kind === "object") {
    for (const property of expression.properties) {
      if (property.kind === "spread") collectEvaluationExpression(property.argument, visit, module);
      else {
        if (property.computed && typeof property.key !== "string")
          collectEvaluationExpression(property.key, visit, module);

        collectEvaluationValue(property.value, visit, module);
      }
    }

    return;
  }

  if (expression.kind === "array") {
    for (const item of expression.elements)
      if (item)
        collectEvaluationValue(item.kind === "spread" ? item.argument : item, visit, module);
  }
}

function collectValue(
  value: CanonicalExpression | CanonicalChild,
  references: Reference[],
  module?: ModuleInfo,
): void {
  if (isCanonicalChild(value)) collectChild(value, references, module);
  else collectExpression(value, references, module);
}

function collectComputedMemberOperands(
  expression: CanonicalExpression,
  visit: (expression: CanonicalExpression) => void,
): void {
  if (expression.kind === "sequence") {
    for (const item of expression.expressions.slice(0, -1)) visit(item);

    const value = expression.expressions.at(-1);

    if (value) collectComputedMemberOperands(value, visit);

    return;
  }

  if (expression.kind !== "member") {
    if (!(expression.kind === "identifier" && unboundIdentifier(expression) === "Function"))
      visit(expression);

    return;
  }

  if (expression.computed) visit(expression.property);

  collectComputedMemberOperands(expression.object, visit);
}

function collectSequencePrefixes(
  expression: CanonicalExpression,
  collectPrefix: (expression: CanonicalExpression) => void,
): void {
  if (expression.kind === "sequence") {
    for (const item of expression.expressions.slice(0, -1)) collectPrefix(item);

    const final = expression.expressions.at(-1);

    if (final) collectSequencePrefixes(final, collectPrefix);
  } else {
    for (const child of expressionChildren(expression))
      collectSequencePrefixes(child, collectPrefix);
  }
}

function collectDestructuringWrites(
  { left, right }: Extract<CanonicalExpression, { kind: "assignment" }>,
  visit: (reference: Reference) => void,
  module?: ModuleInfo,
): boolean {
  if (left.kind !== "object" && left.kind !== "array") return false;

  const write = (target: CanonicalExpression, source: CanonicalExpression, key?: string) => {
    if (
      target.kind !== "identifier" ||
      !target.referenceId ||
      target.referenceId.startsWith("unresolved/")
    ) {
      visit({ name: "assignment", refusal: "unresolved-write", span: target.span });

      return;
    }

    // An array literal can assign a dormant function to a known binding.
    // Retain that exact value for later uses, just as for an ordinary assignment.
    const deferred =
      key === undefined &&
      (source.kind === "arrow" || source.kind === "function-expression") &&
      module?.bindings.has(target.referenceId);

    visit({
      name: target.name,
      id: target.referenceId,
      span: target.span,
      ...(deferred ? { assignedValue: source } : { destructured: { source, key } }),
    });
  };

  if (left.kind === "object") {
    for (const property of left.properties) {
      if (property.kind !== "property" || typeof property.key !== "string") {
        visit({ name: "assignment", refusal: "unresolved-write", span: property.span });

        continue;
      }

      write(property.value, right, property.key);
    }
  } else {
    for (const [i, target] of left.elements.entries()) {
      const value = right.kind === "array" && right.elements[i];

      if (!target || target.kind === "spread" || !value || value.kind === "spread")
        visit({ name: "assignment", refusal: "unresolved-write", span: left.span });
      else write(target, value);
    }
  }

  return true;
}

function collectTypeofConstructorOperands(
  expression: Extract<CanonicalExpression, { kind: "unary" }>,
  collect: (operand: CanonicalExpression) => void,
  module?: ModuleInfo,
): boolean {
  if (expression.operator !== "typeof") return false;

  const constructor = unknownConstructorMember(expression.argument, module);

  if (!constructor) return false;

  let argument = expression.argument;

  while (argument.kind === "sequence") {
    for (const prefix of argument.expressions.slice(0, -1)) collect(prefix);

    argument = argument.expressions.at(-1)!;
  }

  collect(constructor.object);

  if (constructor.computed) collect(constructor.property);

  return true;
}

function collectAssignmentTarget(
  expression: CanonicalExpression,
  visit: (reference: Reference) => void,
  module?: ModuleInfo,
): void {
  if (expression.kind === "member") {
    collectExpression(expression.object, [], module).forEach(visit);

    if (expression.computed) collectExpression(expression.property, [], module).forEach(visit);

    return;
  }

  collectExpression(expression, [], module).forEach(visit);
}

function collectExpression(
  expression: CanonicalExpression,
  references: Reference[],
  module?: ModuleInfo,
  valueRead = false,
): Reference[] {
  switch (expression.kind) {
    case "import-expression":
      references.push({ name: "import", span: expression.span, importSource: expression.source });

      collectExpression(expression.source, references, module);

      if (expression.options) collectExpression(expression.options, references, module);

      break;
    case "class":
      collectClassReferences(expression, references, module);

      break;
    case "identifier":
      references.push({ id: expression.referenceId, name: expression.name, span: expression.span });

      break;
    case "template":
      for (const item of expression.expressions) collectExpression(item, references, module);

      break;
    case "sequence":
      for (const item of expression.expressions) collectExpression(item, references, module);

      break;
    case "await":
      collectExpression(expression.expression, references, module);

      break;
    case "yield":
      if (expression.expression) collectExpression(expression.expression, references, module);

      break;
    case "member":
      {
        const metadataConstructor = unknownFunctionMetadataConstructor(expression, module);

        if (metadataConstructor) {
          collectSequencePrefixes(expression.object, (prefix) =>
            collectExpression(prefix, references, module),
          );

          collectExpression(metadataConstructor.object, references, module);

          if (metadataConstructor.computed)
            collectExpression(metadataConstructor.property, references, module);

          if (expression.computed) collectExpression(expression.property, references, module);

          break;
        }
      }

      if (isFunctionMetadata(expression, module)) {
        if (!isIntrinsicNativeFunctionValue(expression.object, module))
          collectExpression(expression.object, references, module);
        else
          collectComputedMemberOperands(expression.object, (child) =>
            collectExpression(child, references, module),
          );

        if (expression.computed) collectExpression(expression.property, references, module);

        break;
      }

      if (isNativeFunctionConstructor(expression, module)) {
        collectSequencePrefixes(expression.object, (prefix) =>
          collectExpression(prefix, references, module),
        );

        references.push({ name: "Function", span: expression.span });

        if (expression.computed) collectExpression(expression.property, references, module);

        break;
      }

      {
        const unresolvedConstructor = unresolvedConstructorMember(expression, module);

        if (unresolvedConstructor) {
          collectSequencePrefixes(expression.object, (prefix) =>
            collectExpression(prefix, references, module),
          );

          references.push(unresolvedConstructor);

          if (expression.computed) collectExpression(expression.property, references, module);

          break;
        }
      }
      {
        const unresolved = unresolvedFunctionMember(expression, module);

        if (unresolved) {
          collectSequencePrefixes(expression.object, (prefix) =>
            collectExpression(prefix, references, module),
          );

          references.push(unresolved);

          if (expression.computed) collectExpression(expression.property, references, module);

          break;
        }
      }
      {
        const native = nativeGlobalMember(expression, module);

        if (native) {
          collectSequencePrefixes(expression.object, (prefix) =>
            collectExpression(prefix, references, module),
          );

          references.push(native);

          if (expression.computed) collectExpression(expression.property, references, module);

          break;
        }
      }

      if (valueRead) {
        const selected = directNamespaceRead(expression, module);

        if (selected) {
          references.push(selected);

          break;
        }
      }

      collectExpression(expression.object, references, module);

      if (expression.computed) collectExpression(expression.property, references, module);

      break;
    case "call":
    case "new": {
      if (expression.kind === "call") {
        const native = reflectedNativeExecution(expression, module);

        if (native) references.push(native);
      }

      const callee = sequenceValue(expression.callee);
      const nativeTarget = lintOwnedNativeExecutionTarget(expression, callee);
      const target =
        nativeTarget ??
        (expression.kind === "call" && callee.kind === "identifier" ? callee : undefined);

      if (target) {
        collectSequencePrefixes(expression.callee, (prefix) =>
          collectExpression(prefix, references, module),
        );

        references.push({
          id: target.referenceId,
          name: target.name,
          span: target.span,
          callTarget: true,
          lintOwnedNativeCall: nativeTarget !== undefined,
        });
      } else collectExpression(expression.callee, references, module);

      for (const item of expression.arguments)
        collectExpression(item.kind === "spread" ? item.argument : item, references, module);

      break;
    }
    case "binary":
    case "assignment":
      if (
        expression.kind === "assignment" &&
        collectDestructuringWrites(expression, (reference) => references.push(reference), module)
      )
        break;

      if (expression.kind === "assignment")
        collectAssignmentTarget(expression.left, (reference) => references.push(reference), module);
      else collectExpression(expression.left, references, module);

      collectExpression(expression.right, references, module);

      break;
    case "unary":
      if (
        collectTypeofConstructorOperands(
          expression,
          (operand) => collectExpression(operand, references, module),
          module,
        )
      )
        break;

      collectExpression(expression.argument, references, module, expression.operator === "typeof");

      break;
    case "conditional":
      collectExpression(expression.test, references, module);

      collectExpression(expression.consequent, references, module, true);

      collectExpression(expression.alternate, references, module, true);

      break;
    case "arrow":
      for (const parameter of expression.parameters)
        visitPatternDefaults(parameter, (expression) =>
          collectExpression(expression, references, module),
        );

      if (isCanonicalChild(expression.body)) collectChild(expression.body, references, module);
      else if (expression.body.kind === "block") collectBlock(expression.body, references, module);
      else collectExpression(expression.body, references, module);

      break;
    case "function-expression":
      for (const parameter of expression.parameters)
        visitPatternDefaults(parameter, (expression) =>
          collectExpression(expression, references, module),
        );

      collectBlock(expression.body, references, module);

      break;
    case "object":
      for (const property of expression.properties) {
        if (property.kind === "spread") collectExpression(property.argument, references, module);
        else {
          if (property.computed && typeof property.key !== "string")
            collectExpression(property.key, references, module);

          collectExpression(property.value, references, module);
        }
      }

      break;
    case "array":
      for (const item of expression.elements)
        if (item) collectValue(item.kind === "spread" ? item.argument : item, references, module);

      break;
    case "literal":
    case "regexp":
    case "bigint":
    case "undefined":
    case "this":
    case "super":
    case "private":
    case "new-target":
    case "import-meta":
      break;
  }

  return references;
}

function unboundIdentifier(expression: CanonicalExpression): string | undefined {
  expression = sequenceValue(expression);

  if (expression.kind !== "identifier") return;

  if (!expression.referenceId || expression.referenceId.startsWith("unresolved/"))
    return expression.name;
}

function lintOwnedNativeExecutionTarget(
  expression: Extract<CanonicalExpression, { kind: "call" | "new" }>,
  callee: CanonicalExpression,
): Extract<CanonicalExpression, { kind: "identifier" }> | undefined {
  if (callee.kind === "identifier") {
    const name = unboundIdentifier(callee);

    if (
      (name === "eval" && expression.kind === "call") ||
      (name === "Function" &&
        expression.callee === callee &&
        (expression.kind === "new" || !expression.optional))
    )
      return callee;
  } else if (
    expression.kind === "call" &&
    !expression.optional &&
    expression.callee === callee &&
    callee.kind === "member" &&
    !callee.optional &&
    !callee.computed &&
    callee.object.kind === "identifier" &&
    unboundIdentifier(callee.object) === "Function"
  ) {
    const method = memberName(callee);

    if (method === "call" || method === "apply" || method === "bind") return callee.object;
  }
}

function collectLintOwnedEvalAliases(module: ModuleInfo): ReadonlyMap<number, number> {
  const candidates = new Map<string, SourceSpan>();
  const exported = new Set(module.exports.values());

  for (const [id, binding] of module.bindings) {
    if (
      exported.has(id) ||
      binding.statement.kind !== "variable" ||
      binding.statement.declarationKind !== "const" ||
      binding.declarations?.length !== 1
    )
      continue;

    const { pattern, initializer } = binding.declarations[0]!;

    if (
      pattern.kind === "identifier" &&
      pattern.bindingId === id &&
      initializer?.kind === "identifier" &&
      unboundIdentifier(initializer) === "eval"
    )
      candidates.set(id, initializer.span);
  }

  const result = new Map<number, number>();

  if (!candidates.size) return result;

  // A call and its initializer can be reached through separate entries in the binding queue.
  const references: Reference[] = [];

  for (const statement of module.ir.body) collectStatementReferences(statement, references, module);

  const called = new Set<string>();

  for (const reference of references) {
    if (!reference.id || !candidates.has(reference.id)) continue;

    if (reference.callTarget) called.add(reference.id);
    else candidates.delete(reference.id);
  }

  for (const [id, span] of candidates) if (called.has(id)) result.set(span.start, span.end);

  return result;
}

function memberName(
  expression: Extract<CanonicalExpression, { kind: "member" }>,
): string | undefined {
  if (!expression.computed && expression.property.kind === "identifier")
    return expression.property.name;

  if (
    expression.computed &&
    expression.property.kind === "literal" &&
    typeof expression.property.value === "string"
  )
    return expression.property.value;
}

function nativeGlobalMember(
  expression: CanonicalExpression,
  module?: ModuleInfo,
): Reference | undefined {
  if (expression.kind !== "member") return;

  if (!isGlobalObjectExpression(expression.object, module)) return;

  const names = memberNames(expression, module);

  if (!names) return { name: "Reflect.get", span: expression.span };

  const hostCapability = names.find(
    (name) => name === "process" || name === "Bun" || name === "Deno",
  );

  if (hostCapability) return { name: hostCapability, span: expression.span };

  const dynamicExecution = names.find((name) => name === "eval" || name === "Function");

  if (dynamicExecution) return { name: dynamicExecution, span: expression.span };
}

function isNativeGlobalFunctionValue(
  expression: CanonicalExpression,
  module?: ModuleInfo,
): boolean {
  expression = sequenceValue(expression);
  const names =
    expression.kind === "member" && isGlobalObjectExpression(expression.object, module)
      ? memberNames(expression, module)
      : undefined;

  return names !== undefined && names.length === 1 && names[0] === "Function";
}

function memberNames(
  expression: Extract<CanonicalExpression, { kind: "member" }>,
  module?: ModuleInfo,
): readonly string[] | undefined {
  const direct = memberName(expression);

  return direct === undefined
    ? expression.computed
      ? finiteStringValues(expression.property, module)
      : undefined
    : [direct];
}

function isFunctionMetadata(
  expression: Extract<CanonicalExpression, { kind: "member" }>,
  module?: ModuleInfo,
): boolean {
  const names = memberNames(expression, module);

  return (
    names !== undefined &&
    names.every((name) => name === "prototype" || name === "name" || name === "length") &&
    isNativeFunctionValue(expression.object, module)
  );
}

function intrinsicGlobalName(
  expression: CanonicalExpression,
  module?: ModuleInfo,
  seen = new Set<string>(),
): string | undefined {
  expression = sequenceValue(expression);
  const direct = unboundIdentifier(expression);

  if (direct && INTRINSIC_GLOBALS.has(direct)) return direct;

  if (expression.kind === "member") {
    const names = memberNames(expression, module);

    if (
      names?.length === 1 &&
      isGlobalObjectExpression(expression.object, module) &&
      INTRINSIC_GLOBALS.has(names[0]!)
    )
      return names[0];

    return;
  }

  if (expression.kind !== "identifier" || !module || !expression.referenceId) return;

  if (seen.has(expression.referenceId)) return;

  seen.add(expression.referenceId);

  const binding = module.bindings.get(expression.referenceId);

  if (binding?.statement.kind !== "variable" || binding.statement.declarationKind !== "const")
    return;

  const declarations = binding.declarations ?? [];

  if (declarations.length !== 1) return;

  const initializer = declarations[0]?.initializer;

  if (!initializer || isCanonicalChild(initializer)) return;

  return intrinsicGlobalName(initializer, module, seen);
}

function isIntrinsicCallableValue(
  expression: CanonicalExpression,
  module?: ModuleInfo,
  seen = new Set<string>(),
): boolean {
  expression = sequenceValue(expression);
  const root = intrinsicGlobalName(expression, module);

  if (root && INTRINSIC_CALLABLE_GLOBALS.has(root)) return true;

  if (expression.kind === "identifier" && module && expression.referenceId) {
    if (seen.has(expression.referenceId)) return false;

    seen.add(expression.referenceId);

    const binding = module.bindings.get(expression.referenceId);

    if (binding?.statement.kind === "variable" && binding.statement.declarationKind === "const") {
      const declarations = binding.declarations ?? [];

      if (declarations.length === 1) {
        const initializer = declarations[0]?.initializer;

        if (initializer && !isCanonicalChild(initializer))
          return isIntrinsicCallableValue(initializer, module, seen);
      }
    }
  }

  if (expression.kind === "call") {
    return (
      expression.callee.kind === "member" &&
      memberNames(expression.callee, module)?.length === 1 &&
      memberNames(expression.callee, module)?.[0] === "bind" &&
      isIntrinsicCallableValue(expression.callee.object, module, seen)
    );
  }

  if (expression.kind !== "member") return false;

  const names = memberNames(expression, module);

  if (!names || names.length !== 1) return false;

  const name = names[0]!;

  if (name === "constructor") {
    if (root !== undefined || isIntrinsicCallableValue(expression.object, module, seen))
      return true;

    return (
      expression.object.kind === "member" &&
      memberNames(expression.object, module)?.length === 1 &&
      memberNames(expression.object, module)?.[0] === "prototype" &&
      intrinsicGlobalName(expression.object.object, module) !== undefined
    );
  }

  const namespace = intrinsicGlobalName(expression.object, module);

  if (namespace === "Function" && name === "prototype") return true;

  if (
    INTRINSIC_FUNCTION_PROTOTYPE_MEMBERS.has(name) &&
    isIntrinsicCallableValue(expression.object, module, seen)
  )
    return true;

  return namespace !== undefined && INTRINSIC_CALLABLE_MEMBERS.get(namespace)?.has(name) === true;
}

function isNativeFunctionValue(expression: CanonicalExpression, module?: ModuleInfo): boolean {
  return (
    unboundIdentifier(expression) === "Function" ||
    isNativeGlobalFunctionValue(expression, module) ||
    isIntrinsicCallableValue(expression, module) ||
    isFunctionObjectExpression(expression, module) ||
    isNativeFunctionConstructor(expression, module)
  );
}

function isIntrinsicNativeFunctionValue(
  expression: CanonicalExpression,
  module?: ModuleInfo,
): boolean {
  return (
    unboundIdentifier(expression) === "Function" ||
    isNativeGlobalFunctionValue(expression, module) ||
    isNativeFunctionConstructor(expression, module)
  );
}

function isFunctionObjectExpression(expression: CanonicalExpression, module?: ModuleInfo): boolean {
  expression = sequenceValue(expression);

  if (expression.kind === "arrow" || expression.kind === "function-expression") return true;

  return (
    module !== undefined &&
    expression.kind === "identifier" &&
    expression.referenceId !== undefined &&
    isFunctionBinding(expression.referenceId, module)
  );
}

function unresolvedFunctionMember(
  expression: Extract<CanonicalExpression, { kind: "member" }>,
  module?: ModuleInfo,
): Reference | undefined {
  if (!isFunctionObjectExpression(expression.object, module)) return;

  if (memberNames(expression, module) !== undefined) return;

  return { name: "Reflect.get", span: expression.span };
}

function isNativeFunctionConstructor(
  expression: CanonicalExpression,
  module?: ModuleInfo,
): boolean {
  expression = sequenceValue(expression);

  if (
    unboundIdentifier(expression) === "Function" ||
    isNativeGlobalFunctionValue(expression, module)
  )
    return true;

  if (expression.kind !== "member") return false;

  const names = memberNames(expression, module);

  if (!names || !names.includes("constructor")) return false;

  const object = expression.object;

  if (object.kind === "arrow" || object.kind === "function-expression") return true;

  if (
    module &&
    object.kind === "identifier" &&
    object.referenceId &&
    isFunctionBinding(object.referenceId, module) &&
    !hasActiveCustomPropertyOverride(
      module,
      object.referenceId,
      "constructor",
      expression.span.start,
    )
  )
    return true;

  return isIntrinsicCallableValue(object, module);
}

function isConstructorMember(
  expression: CanonicalExpression,
  module?: ModuleInfo,
): expression is Extract<CanonicalExpression, { kind: "member" }> {
  return (
    expression.kind === "member" &&
    memberNames(expression, module)?.length === 1 &&
    memberNames(expression, module)?.[0] === "constructor"
  );
}

function mayBeConstructorMember(expression: CanonicalExpression, module?: ModuleInfo): boolean {
  if (expression.kind !== "member") return false;

  const names = memberNames(expression, module);

  return names?.includes("constructor") === true;
}

function isKnownSafeConstructorValue(value: CanonicalExpression, module: ModuleInfo): boolean {
  value = sequenceValue(value);
  return (
    isFunctionObjectExpression(value, module) ||
    (isIntrinsicCallableValue(value, module) && !isNativeFunctionConstructor(value, module))
  );
}

type KnownConstructorState = boolean | "unknown";

function knownOwnConstructorState(
  expression: CanonicalExpression,
  module: ModuleInfo,
  seen = new Set<string>(),
): KnownConstructorState {
  expression = sequenceValue(expression);

  if (expression.kind === "object") {
    let state: KnownConstructorState = false;

    for (const property of expression.properties) {
      if (property.kind === "spread") {
        const spread = knownOwnConstructorState(property.argument, module, seen);

        if (spread === "unknown") state = "unknown";
        else if (spread) state = true;

        continue;
      }

      const names = property.computed
        ? finiteStringValues(property.key as CanonicalExpression, module)
        : typeof property.key === "string"
          ? [property.key]
          : undefined;

      if (!names) {
        if (property.computed) state = "unknown";

        continue;
      }

      if (!names.includes("constructor")) continue;

      if (names.length !== 1) {
        state = "unknown";
        continue;
      }

      state = isKnownSafeConstructorValue(property.value, module) ? true : "unknown";
    }

    return state;
  }

  if (expression.kind !== "identifier" || !expression.referenceId) return "unknown";

  if (seen.has(expression.referenceId)) return "unknown";

  seen.add(expression.referenceId);

  const binding = module.bindings.get(expression.referenceId);

  if (binding?.statement.kind !== "variable" || binding.statement.declarationKind !== "const")
    return "unknown";

  const declarations = binding.declarations ?? [];

  if (declarations.length !== 1) return "unknown";

  const initializer = declarations[0]?.initializer;

  return initializer && !isCanonicalChild(initializer)
    ? knownOwnConstructorState(initializer, module, seen)
    : "unknown";
}

function isKnownOwnConstructorMember(
  expression: CanonicalExpression,
  module?: ModuleInfo,
  seen = new Set<string>(),
): boolean {
  expression = sequenceValue(expression);

  if (!module) return false;

  if (expression.kind === "object") return knownOwnConstructorState(expression, module) === true;

  if (expression.kind !== "identifier" || !expression.referenceId) return false;

  if (
    isFunctionBinding(expression.referenceId, module) &&
    hasActiveCustomPropertyOverride(
      module,
      expression.referenceId,
      "constructor",
      expression.span.start,
    )
  )
    return true;

  if (seen.has(expression.referenceId)) return false;

  seen.add(expression.referenceId);

  const binding = module.bindings.get(expression.referenceId);

  if (binding?.statement.kind !== "variable" || binding.statement.declarationKind !== "const")
    return false;

  const declarations = binding.declarations ?? [];

  if (declarations.length !== 1) return false;

  const initializer = declarations[0]?.initializer;
  const initial = knownOwnConstructorState(expression, module);
  const active =
    initializer !== null &&
    initializer !== undefined &&
    !isCanonicalChild(initializer) &&
    initial === true;

  return hasActiveCustomPropertyOverride(
    module,
    expression.referenceId,
    "constructor",
    expression.span.start,
    active,
  );
}

function isKnownOrdinaryConstructorMember(
  expression: CanonicalExpression,
  module?: ModuleInfo,
): boolean {
  expression = sequenceValue(expression);

  if (!isConstructorMember(expression, module)) return false;

  const object = expression.object;

  if (intrinsicGlobalName(object, module) && !isIntrinsicCallableValue(object, module)) return true;

  return (
    object.kind === "member" &&
    memberNames(object, module)?.length === 1 &&
    memberNames(object, module)?.[0] === "prototype" &&
    intrinsicGlobalName(object.object, module) !== undefined &&
    !isIntrinsicCallableValue(object, module)
  );
}

function unresolvedConstructorMember(
  expression: CanonicalExpression,
  module?: ModuleInfo,
): Reference | undefined {
  expression = sequenceValue(expression);

  if (
    !mayBeConstructorMember(expression, module) ||
    (isConstructorMember(expression, module) &&
      (isNativeFunctionConstructor(expression, module) ||
        isKnownOwnConstructorMember(expression.object, module) ||
        isKnownOrdinaryConstructorMember(expression, module)))
  )
    return;

  return { name: "Function", span: expression.span, refusal: "unknown-constructor" };
}

function unknownFunctionMetadataConstructor(
  expression: CanonicalExpression,
  module?: ModuleInfo,
): Extract<CanonicalExpression, { kind: "member" }> | undefined {
  if (expression.kind !== "member") return;

  const names = memberNames(expression, module);

  if (names === undefined || !names.every((name) => name === "name" || name === "length")) return;

  return unknownConstructorMember(expression.object, module);
}

function unknownConstructorMember(
  expression: CanonicalExpression,
  module?: ModuleInfo,
): Extract<CanonicalExpression, { kind: "member" }> | undefined {
  const constructor = sequenceValue(expression);

  if (
    isConstructorMember(constructor, module) &&
    !isNativeFunctionConstructor(constructor, module) &&
    !isKnownOwnConstructorMember(constructor.object, module) &&
    !isKnownOrdinaryConstructorMember(constructor, module)
  )
    return constructor;
}

function isFunctionBinding(
  bindingId: string,
  module: ModuleInfo,
  seen = new Set<string>(),
): boolean {
  if (seen.has(bindingId)) return false;

  seen.add(bindingId);

  const binding = module.bindings.get(bindingId);

  if (!binding) return false;

  if (binding.statement.kind === "function" || binding.statement.kind === "class") return true;

  if (binding.statement.kind !== "variable") return false;

  const declarations = binding.declarations ?? [];

  return (
    declarations.length > 0 &&
    declarations.every((declaration) => {
      if (declaration.initializer === null || isCanonicalChild(declaration.initializer))
        return false;

      const initializer = sequenceValue(declaration.initializer);

      return (
        initializer.kind === "arrow" ||
        initializer.kind === "function-expression" ||
        (initializer.kind === "identifier" &&
          initializer.referenceId !== undefined &&
          isFunctionBinding(initializer.referenceId, module, new Set(seen)))
      );
    })
  );
}

function hasActiveCustomPropertyOverride(
  module: ModuleInfo,
  bindingId: string,
  property: string,
  accessStart: number,
  initiallyActive = false,
): boolean {
  const path = containingBlockPath(module.ir.body, accessStart);
  let active = initiallyActive;

  for (const body of path) {
    for (const statement of body) {
      if (statement.span.start >= accessStart) break;

      for (const mutation of statementPropertyMutations(statement, bindingId, property, module)) {
        if (mutation.span.end > accessStart) continue;

        active = mutation.kind === "set" && mutation.safe === true;
      }
    }
  }

  return active;
}

function containingBlockPath(
  body: readonly CanonicalStatement[],
  accessStart: number,
): readonly (readonly CanonicalStatement[])[] {
  return findContainingBlockPath(body, accessStart, [body]) ?? [body];
}

function findContainingBlockPath(
  body: readonly CanonicalStatement[],
  accessStart: number,
  path: readonly (readonly CanonicalStatement[])[],
): readonly (readonly CanonicalStatement[])[] | undefined {
  for (const statement of body) {
    if (!containsOffset(statement.span, accessStart)) continue;

    const nested = findContainingStatementPath(statement, accessStart, path);

    return nested ?? path;
  }
}

function findContainingStatementPath(
  statement: CanonicalStatement,
  accessStart: number,
  path: readonly (readonly CanonicalStatement[])[],
): readonly (readonly CanonicalStatement[])[] | undefined {
  if (statement.kind === "function")
    return containsOffset(statement.body.span, accessStart)
      ? findContainingBlockPath(statement.body.body, accessStart, [...path, statement.body.body])
      : undefined;

  if (statement.kind === "block")
    return findContainingBlockPath(statement.body, accessStart, [...path, statement.body]);

  if (statement.kind === "export")
    return findContainingStatementPath(statement.declaration, accessStart, path);

  if (statement.kind === "if") {
    return (
      findContainingExpressionPath(statement.test, accessStart, path) ??
      findContainingStatementPath(statement.consequent, accessStart, path) ??
      (statement.alternate !== null
        ? findContainingStatementPath(statement.alternate, accessStart, path)
        : undefined)
    );
  }

  if (statement.kind === "switch") {
    for (const branch of statement.cases) {
      const nested =
        (branch.test !== null
          ? findContainingExpressionPath(branch.test, accessStart, path)
          : undefined) ??
        findContainingBlockPath(branch.consequent, accessStart, [...path, branch.consequent]);

      if (nested) return nested;
    }

    return;
  }

  if (statement.kind === "try") {
    const nested = findContainingBlockPath(statement.body.body, accessStart, [
      ...path,
      statement.body.body,
    ]);

    if (nested) return nested;

    if (statement.handler) {
      const handler = findContainingBlockPath(statement.handler.body.body, accessStart, [
        ...path,
        statement.handler.body.body,
      ]);

      if (handler) return handler;
    }

    if (statement.finalizer)
      return findContainingBlockPath(statement.finalizer.body, accessStart, [
        ...path,
        statement.finalizer.body,
      ]);

    return;
  }

  if (statement.kind === "for") {
    const nestedInit =
      statement.init !== null && statement.init.kind === "variable"
        ? findContainingStatementPath(statement.init, accessStart, path)
        : statement.init !== null
          ? findContainingExpressionPath(statement.init, accessStart, path)
          : undefined;

    return (
      nestedInit ??
      (statement.test !== null
        ? findContainingExpressionPath(statement.test, accessStart, path)
        : undefined) ??
      (statement.update !== null
        ? findContainingExpressionPath(statement.update, accessStart, path)
        : undefined) ??
      findContainingStatementPath(statement.body, accessStart, path)
    );
  }

  if (statement.kind === "for-of" || statement.kind === "for-in")
    return (
      findContainingExpressionPath(statement.right, accessStart, path) ??
      (statement.left.kind === "assignment"
        ? findContainingExpressionPath(statement.left.target, accessStart, path)
        : undefined) ??
      findContainingStatementPath(statement.body, accessStart, path)
    );

  if (statement.kind === "while")
    return (
      findContainingExpressionPath(statement.test, accessStart, path) ??
      findContainingStatementPath(statement.body, accessStart, path)
    );

  if (statement.kind === "do-while")
    return (
      findContainingStatementPath(statement.body, accessStart, path) ??
      findContainingExpressionPath(statement.test, accessStart, path)
    );

  if (statement.kind === "labeled")
    return findContainingStatementPath(statement.body, accessStart, path);

  if (statement.kind === "return" || statement.kind === "throw")
    return statement.argument !== null && !isCanonicalChild(statement.argument)
      ? findContainingExpressionPath(statement.argument, accessStart, path)
      : undefined;

  if (statement.kind === "expression")
    return findContainingExpressionPath(statement.expression, accessStart, path);

  if (statement.kind === "variable")
    for (const declaration of statement.declarations)
      if (declaration.initializer && !isCanonicalChild(declaration.initializer)) {
        const nested = findContainingExpressionPath(declaration.initializer, accessStart, path);

        if (nested) return nested;
      }
}

function findContainingExpressionPath(
  expression: CanonicalExpression,
  accessStart: number,
  path: readonly (readonly CanonicalStatement[])[],
): readonly (readonly CanonicalStatement[])[] | undefined {
  if (!containsOffset(expression.span, accessStart)) return;

  if (expression.kind === "arrow" || expression.kind === "function-expression") {
    if (expression.body.kind === "block" && containsOffset(expression.body.span, accessStart))
      return findContainingBlockPath(expression.body.body, accessStart, [
        ...path,
        expression.body.body,
      ]);

    return;
  }

  for (const child of expressionChildren(expression)) {
    const nested = findContainingExpressionPath(child, accessStart, path);

    if (nested) return nested;
  }
}

function containsOffset(span: SourceSpan, offset: number): boolean {
  return span.start <= offset && offset < span.end;
}

function statementPropertyMutations(
  statement: CanonicalStatement,
  bindingId: string,
  property: string,
  module: ModuleInfo,
): readonly PropertyMutation[] {
  if (statement.kind === "export")
    return statementPropertyMutations(statement.declaration, bindingId, property, module);

  if (statement.kind === "expression") {
    return expressionPropertyMutations(statement.expression, bindingId, property, module);
  }

  if (statement.kind === "variable") {
    return statement.declarations.flatMap((declaration) => {
      const initializer = declaration.initializer;

      return initializer !== null && !isCanonicalChild(initializer)
        ? expressionPropertyMutations(initializer, bindingId, property, module)
        : [];
    });
  }

  if (statement.kind === "if") {
    return statementMayMutateProperty(statement.consequent, bindingId, property, module) ||
      (statement.alternate !== null &&
        statementMayMutateProperty(statement.alternate, bindingId, property, module))
      ? [{ kind: "unknown", span: statement.span }]
      : [];
  }

  if (
    statement.kind === "for" ||
    statement.kind === "for-of" ||
    statement.kind === "for-in" ||
    statement.kind === "while" ||
    statement.kind === "do-while" ||
    statement.kind === "switch" ||
    statement.kind === "try"
  )
    return statementMayMutateProperty(statement, bindingId, property, module)
      ? [{ kind: "unknown", span: statement.span }]
      : [];

  if (statement.kind === "block") {
    return statement.body.flatMap((child) =>
      statementPropertyMutations(child, bindingId, property, module),
    );
  }

  return [];
}

type PropertyMutation = {
  readonly kind: "set" | "delete" | "unknown";
  readonly safe?: boolean;
  readonly span: SourceSpan;
};

function expressionPropertyMutations(
  expression: CanonicalExpression,
  bindingId: string,
  property: string,
  module: ModuleInfo,
): readonly PropertyMutation[] {
  if (expression.kind === "assignment") {
    const left = expression.left;
    const target =
      left.kind === "member" &&
      left.object.kind === "identifier" &&
      left.object.referenceId === bindingId
        ? propertyMutationTarget(left, property, module)
        : "other";

    if (expression.operator === "=" && target === "match")
      return [
        {
          kind: "set",
          safe: isKnownSafeConstructorValue(expression.right, module),
          span: expression.span,
        },
      ];

    return expressionMayMutateProperty(expression, bindingId, property, module)
      ? [{ kind: "unknown", span: expression.span }]
      : [];
  }

  if (
    expression.kind === "unary" &&
    expression.operator === "delete" &&
    expression.argument.kind === "member" &&
    expression.argument.object.kind === "identifier" &&
    expression.argument.object.referenceId === bindingId
  )
    return propertyMutationTarget(expression.argument, property, module) === "match"
      ? [{ kind: "delete", span: expression.span }]
      : propertyMutationTarget(expression.argument, property, module) === "unknown"
        ? [{ kind: "unknown", span: expression.span }]
        : [];

  return expressionMayMutateProperty(expression, bindingId, property, module)
    ? [{ kind: "unknown", span: expression.span }]
    : [];
}

type PropertyMutationTarget = "match" | "other" | "unknown";

function propertyMutationTarget(
  expression: Extract<CanonicalExpression, { kind: "member" }>,
  property: string,
  module: ModuleInfo,
): PropertyMutationTarget {
  const names = memberNames(expression, module);

  if (!names) return "unknown";

  if (!names.includes(property)) return "other";

  return names.length === 1 ? "match" : "unknown";
}

function statementMayMutateProperty(
  statement: CanonicalStatement,
  bindingId: string,
  property: string,
  module: ModuleInfo,
): boolean {
  if (statement.kind === "export")
    return statementMayMutateProperty(statement.declaration, bindingId, property, module);

  if (statement.kind === "expression")
    return expressionMayMutateProperty(statement.expression, bindingId, property, module);

  if (statement.kind === "variable")
    return statement.declarations.some(
      (declaration) =>
        declaration.initializer !== null &&
        !isCanonicalChild(declaration.initializer) &&
        expressionMayMutateProperty(declaration.initializer, bindingId, property, module),
    );

  if (statement.kind === "if")
    return (
      expressionMayMutateProperty(statement.test, bindingId, property, module) ||
      statementMayMutateProperty(statement.consequent, bindingId, property, module) ||
      (statement.alternate !== null &&
        statementMayMutateProperty(statement.alternate, bindingId, property, module))
    );

  if (statement.kind === "block")
    return statement.body.some((child) =>
      statementMayMutateProperty(child, bindingId, property, module),
    );

  if (statement.kind === "switch")
    return (
      expressionMayMutateProperty(statement.discriminant, bindingId, property, module) ||
      statement.cases.some(
        (entry) =>
          (entry.test !== null &&
            expressionMayMutateProperty(entry.test, bindingId, property, module)) ||
          entry.consequent.some((child) =>
            statementMayMutateProperty(child, bindingId, property, module),
          ),
      )
    );

  if (statement.kind === "for")
    return (
      (statement.init !== null &&
        ("kind" in statement.init && statement.init.kind === "variable"
          ? statementMayMutateProperty(statement.init, bindingId, property, module)
          : expressionMayMutateProperty(statement.init, bindingId, property, module))) ||
      (statement.test !== null &&
        expressionMayMutateProperty(statement.test, bindingId, property, module)) ||
      (statement.update !== null &&
        expressionMayMutateProperty(statement.update, bindingId, property, module)) ||
      statementMayMutateProperty(statement.body, bindingId, property, module)
    );

  if (statement.kind === "for-of" || statement.kind === "for-in")
    return (
      expressionMayMutateProperty(statement.right, bindingId, property, module) ||
      (statement.left.kind === "assignment" &&
        expressionMayMutateProperty(statement.left.target, bindingId, property, module)) ||
      statementMayMutateProperty(statement.body, bindingId, property, module)
    );

  if (statement.kind === "while")
    return (
      expressionMayMutateProperty(statement.test, bindingId, property, module) ||
      statementMayMutateProperty(statement.body, bindingId, property, module)
    );

  if (statement.kind === "do-while")
    return (
      statementMayMutateProperty(statement.body, bindingId, property, module) ||
      expressionMayMutateProperty(statement.test, bindingId, property, module)
    );

  if (statement.kind === "labeled")
    return statementMayMutateProperty(statement.body, bindingId, property, module);

  if (statement.kind === "return" || statement.kind === "throw")
    return (
      statement.argument !== null &&
      !isCanonicalChild(statement.argument) &&
      expressionMayMutateProperty(statement.argument, bindingId, property, module)
    );

  if (statement.kind === "try")
    return (
      statement.body.body.some((child) =>
        statementMayMutateProperty(child, bindingId, property, module),
      ) ||
      (statement.handler !== null &&
        statement.handler.body.body.some((child) =>
          statementMayMutateProperty(child, bindingId, property, module),
        )) ||
      (statement.finalizer !== null &&
        statement.finalizer.body.some((child) =>
          statementMayMutateProperty(child, bindingId, property, module),
        ))
    );

  if (statement.kind === "function" || statement.kind === "class") return false;

  return false;
}

function expressionMayMutateProperty(
  expression: CanonicalExpression,
  bindingId: string,
  property: string,
  module: ModuleInfo,
): boolean {
  if (expression.kind === "assignment") {
    const left = expression.left;

    if (
      left.kind === "member" &&
      left.object.kind === "identifier" &&
      left.object.referenceId === bindingId &&
      propertyMutationTarget(left, property, module) !== "other"
    )
      return true;
  }

  if (
    expression.kind === "unary" &&
    expression.operator === "delete" &&
    expression.argument.kind === "member" &&
    expression.argument.object.kind === "identifier" &&
    expression.argument.object.referenceId === bindingId &&
    propertyMutationTarget(expression.argument, property, module) !== "other"
  )
    return true;

  if (expression.kind === "arrow" || expression.kind === "function-expression") return false;

  return expressionChildren(expression).some((child) =>
    expressionMayMutateProperty(child, bindingId, property, module),
  );
}

function expressionChildren(expression: CanonicalExpression): readonly CanonicalExpression[] {
  switch (expression.kind) {
    case "member":
      return expression.computed ? [expression.object, expression.property] : [expression.object];
    case "call":
    case "new":
      return [
        expression.callee,
        ...expression.arguments.flatMap((item) =>
          item.kind === "spread" ? [item.argument] : [item],
        ),
      ];
    case "import-expression":
      return expression.options ? [expression.source, expression.options] : [expression.source];
    case "await":
      return [expression.expression];
    case "yield":
      return expression.expression ? [expression.expression] : [];
    case "unary":
      return [expression.argument];
    case "binary":
    case "assignment":
      return [expression.left, expression.right];
    case "conditional":
      return [expression.test, expression.consequent, expression.alternate];
    case "template":
      return expression.expressions;
    case "sequence":
      return expression.expressions;
    case "object":
      return expression.properties.flatMap((property) =>
        property.kind === "spread"
          ? [property.argument]
          : [
              ...(property.computed && typeof property.key !== "string" ? [property.key] : []),
              property.value,
            ],
      );
    case "array":
      return expression.elements.flatMap((item) =>
        item ? [item.kind === "spread" ? item.argument : item] : [],
      );
    default:
      return [];
  }
}

function isGlobalObjectExpression(
  expression: CanonicalExpression,
  module: ModuleInfo | undefined,
  seen = new Set<string>(),
): boolean {
  expression = sequenceValue(expression);
  const name = unboundIdentifier(expression);

  if (name === "globalThis" || name === "window" || name === "self") return true;

  if (expression.kind !== "identifier" || !module || !expression.referenceId) return false;

  if (seen.has(expression.referenceId)) return false;

  seen.add(expression.referenceId);

  const binding = module.bindings.get(expression.referenceId);

  if (binding?.statement.kind !== "variable" || binding.statement.declarationKind !== "const")
    return false;

  const declarations = binding.declarations ?? [];

  return (
    declarations.length > 0 &&
    declarations.every(
      (declaration) =>
        declaration.initializer !== null &&
        !isCanonicalChild(declaration.initializer) &&
        isGlobalObjectExpression(declaration.initializer, module, new Set(seen)),
    )
  );
}

function intrinsicCallableMember(
  expression: CanonicalExpression,
  module?: ModuleInfo,
  seen = new Set<string>(),
): { readonly namespace: string; readonly name: string } | undefined {
  expression = sequenceValue(expression);

  if (expression.kind === "member") {
    const namespace = intrinsicGlobalName(expression.object, module);
    const names = memberNames(expression, module);

    if (
      namespace !== undefined &&
      names?.length === 1 &&
      INTRINSIC_CALLABLE_MEMBERS.get(namespace)?.has(names[0]!)
    )
      return { namespace, name: names[0]! };

    return;
  }

  if (expression.kind !== "identifier" || !module || !expression.referenceId) return;

  if (seen.has(expression.referenceId)) return;

  seen.add(expression.referenceId);

  const binding = module.bindings.get(expression.referenceId);

  if (binding?.statement.kind !== "variable" || binding.statement.declarationKind !== "const")
    return;

  const declarations = binding.declarations ?? [];

  if (declarations.length !== 1) return;

  const initializer = declarations[0]?.initializer;

  return initializer && !isCanonicalChild(initializer)
    ? intrinsicCallableMember(initializer, module, seen)
    : undefined;
}

function reflectedNativeExecution(
  expression: Extract<CanonicalExpression, { kind: "call" }>,
  module?: ModuleInfo,
): Reference | undefined {
  const callable = intrinsicCallableMember(expression.callee, module);
  const readsGlobalProperty = callable?.namespace === "Reflect" && callable.name === "get";
  const readsGlobalDescriptor =
    (callable?.namespace === "Object" || callable?.namespace === "Reflect") &&
    callable.name === "getOwnPropertyDescriptor";

  if ((!readsGlobalProperty && !readsGlobalDescriptor) || expression.arguments.length < 2) return;

  const object = expression.arguments[0];
  const property = expression.arguments[1];

  if (!object || !property || object.kind === "spread" || property.kind === "spread") return;

  if (!isGlobalObjectExpression(object, module)) return;

  const name = constantString(property, module);

  if (
    name === "eval" ||
    name === "Function" ||
    name === "process" ||
    name === "Bun" ||
    name === "Deno"
  )
    return {
      name,
      span: expression.span,
      ...(name === "eval" || name === "Function" ? { refusal: "reflected-global" as const } : {}),
    };

  return readsGlobalProperty ? { name: "Reflect.get", span: expression.span } : undefined;
}

function constantString(
  expression: CanonicalExpression,
  module: ModuleInfo | undefined,
): string | undefined {
  const values = finiteStringValues(expression, module);

  return values?.length === 1 ? values[0] : undefined;
}

function finiteStringValues(
  expression: CanonicalExpression,
  module: ModuleInfo | undefined,
): readonly string[] | undefined {
  return module ? enumerateFiniteStrings(sequenceValue(expression), module.constants) : undefined;
}

function sequenceValue(expression: CanonicalExpression): CanonicalExpression {
  while (expression.kind === "sequence") {
    const value = expression.expressions.at(-1);

    if (!value) return expression;

    expression = value;
  }

  return expression;
}

function collectBlock(
  block: CanonicalStatementBlock,
  references: Reference[],
  module?: ModuleInfo,
): void {
  for (const statement of block.body) collectStatementReferences(statement, references, module);
}

interface ClassContents {
  readonly superClass: CanonicalExpression | null;
  readonly elements: readonly CanonicalClassElement[];
}

function collectClassReferences(
  value: ClassContents,
  references: Reference[],
  module?: ModuleInfo,
): void {
  if (value.superClass) collectExpression(value.superClass, references, module);

  for (const element of value.elements) {
    if (element.kind === "static-block") {
      collectBlock(element.body, references, module);

      continue;
    }

    if (element.computed && typeof element.key === "object")
      collectExpression(element.key, references, module);

    if (element.kind === "field") {
      if (element.initializer) collectExpression(element.initializer, references, module);
    } else {
      for (const parameter of element.parameters)
        visitPatternDefaults(parameter, (expression) =>
          collectExpression(expression, references, module),
        );

      collectBlock(element.body, references, module);
    }
  }
}

function collectClassEvaluation(
  value: ClassContents,
  visit: (reference: Reference) => void,
  module?: ModuleInfo,
): void {
  if (value.superClass) collectEvaluationExpression(value.superClass, visit, module);

  for (const element of value.elements) {
    if (element.kind === "static-block") {
      collectStatementEvaluation(element.body, visit, module);

      continue;
    }

    if (element.computed && typeof element.key === "object")
      collectEvaluationExpression(element.key, visit, module);

    if (element.kind === "field" && element.static && element.initializer)
      collectEvaluationExpression(element.initializer, visit, module);
  }
}

function collectChild(child: CanonicalChild, references: Reference[], module?: ModuleInfo): void {
  switch (child.kind) {
    case "element":
      for (const attribute of child.attributes)
        if (attribute.kind !== "static")
          collectExpression(attribute.expression, references, module);

      for (const item of child.children) collectChild(item, references, module);

      return;
    case "fragment":
      for (const item of child.children) collectChild(item, references, module);

      return;
    case "text":
      return;
    case "dynamic-child":
      collectExpression(child.expression, references, module);

      return;
    case "component":
    case "await-child":
      collectExpression(child.reference, references, module);

      for (const prop of child.props) {
        if (prop.kind === "value") collectExpression(prop.expression, references, module);
        else if (prop.kind === "children")
          for (const item of prop.children) collectChild(item, references);
        else collectChild(prop.child, references);
      }

      return;
    case "raw-html":
      if (child.host) collectChild(child.host, references);

      collectExpression(child.html, references, module);

      return;
    case "conditional":
      collectExpression(child.test, references, module);

      if (child.consequent) collectChild(child.consequent, references);

      if (child.alternate) collectChild(child.alternate, references);

      return;
    case "list":
      collectExpression(child.collection, references, module);

      visitPatternDefaults(child.parameter, (expression) =>
        collectExpression(expression, references, module),
      );

      collectExpression(child.key, references, module);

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

  return [
    ...pattern.properties.flatMap((item) => patternBindingIds(item.value)),
    ...(pattern.rest ? patternBindingIds(pattern.rest) : []),
  ];
}

function visitPatternDefaults(
  pattern: CanonicalPattern,
  visit: (expression: CanonicalExpression) => void,
): void {
  if (pattern.kind === "identifier") return;

  if (pattern.kind === "rest") return visitPatternDefaults(pattern.argument, visit);

  if (pattern.kind === "default") {
    visit(pattern.right);

    visitPatternDefaults(pattern.left, visit);
  } else if (pattern.kind === "array") {
    for (const element of pattern.elements) if (element) visitPatternDefaults(element, visit);
  } else {
    for (const property of pattern.properties) visitPatternDefaults(property.value, visit);

    if (pattern.rest) visitPatternDefaults(pattern.rest, visit);
  }
}

function isBrowserEntry(filename: string, root: string): boolean {
  const absolute = key(resolvePath(root, filename));

  if (absolute === key(join(root, "app.tsx")) || absolute === key(join(root, "app.config.ts")))
    return true;

  const routeRoot = `${key(resolvePath(root, "src/routes"))}/`;

  if (!absolute.startsWith(routeRoot)) return false;

  return BROWSER_ROUTE_FILES.has(absolute.slice(absolute.lastIndexOf("/") + 1).toLowerCase());
}

function authoredSpan(module: ModuleInfo, span: SourceSpan): SourceSpan {
  if (!module.mapOffset) return span;

  const start = module.mapOffset(span.start);

  if (span.end <= span.start) return { start, end: start };

  const end = module.mapOffset(span.end);
  const previous = module.mapOffset(span.end - 1);

  return { start, end: end > previous ? end : previous + 1 };
}

function displayFile(filename: string): string {
  return filename.replaceAll("\\", "/");
}
