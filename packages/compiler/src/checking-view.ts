import { parseSync } from "oxc-parser";
import { createHash } from "node:crypto";
import { parseAuthoredSyntax } from "./authored-syntax.ts";
import type { CompilerDiagnostic, SourceSpan } from "./ir.ts";
import type { NativeEventHandlerContext } from "./event-options.ts";
import { childNamespace, namespaceForTag, type NamespaceContext } from "./namespace.ts";

/** Authored-to-checking source mapping shared by diagnostics and editor positions. */
export interface CheckingView {
  readonly source: string;
  readonly diagnostics: readonly CompilerDiagnostic[];
  readonly mapOffset: (offset: number) => number;
  readonly generatedOffset: (offset: number) => number;
}

/** A generated object property tied to the exact authored JSX attribute that produced it. */
export interface NativeMarkupPropertyProjection {
  readonly kind: "property" | "spread";
  readonly generatedSpan: SourceSpan;
  readonly authoredSpan: SourceSpan;
  readonly name?: string;
  readonly canonicalName?: string;
  readonly canonicalKind?: "attribute" | "event" | "ignored-key";
  readonly authoredNameSpan?: SourceSpan;
  readonly authoredValueSpan?: SourceSpan;
}

/** Exact authored and generated anchors retained while a native JSX call is lowered. */
export interface NativeMarkupProjection {
  readonly generatedCallSpan: SourceSpan;
  readonly generatedPropsSpan: SourceSpan;
  readonly authoredElementSpan: SourceSpan;
  readonly authoredTagSpan: SourceSpan;
  readonly tag: string;
  readonly namespace: "html" | "svg" | "mathml" | "terminal";
  readonly properties: readonly NativeMarkupPropertyProjection[];
  readonly complete: boolean;
}

/** @internal A native route declaration mode requested from Tooling's resolved route plan. */
export type RouteCheckingModeV1 = "request" | "static";

/**
 * @internal Scanner-bound type checking request copied from Tooling's resolved route plan.
 * This selection shapes native type projections and does not authorize route production.
 */
export interface RouteCheckingSelectionV1 {
  /** Normalized absolute path to the scanner-owned route source. */
  readonly filename: string;
  /** Exact scanner route ID for this source. */
  readonly routeId: string;
  /** Exact scanner pattern for this source. */
  readonly pattern: string;
  /** Native route declaration views to check for this source. */
  readonly modes: readonly RouteCheckingModeV1[];
  /** Scanner page IDs selected below this route for static loader input projection. */
  readonly matchedPageRouteIds?: readonly string[];
}

/** @internal Deterministic checker-only alias name and completeness for authored page props. */
export interface AuthoredDefaultPagePropsCapture {
  /** Alias appended to the matching checker view and referenced by PageDeclarations. */
  readonly alias: string;
  /** True only when one explicit supported default component parameter type was captured. */
  readonly complete: boolean;
}

/**
 * Derive the checker-only authored props alias shared with generated PageDeclarations.
 * Unsupported, ambiguous, generic, asserted, reassigned, or unannotated default component exports return an incomplete capture.
 * @param filename The same normalized absolute page filename supplied to PageDeclarations.
 * @param source The exact authored source bytes used to create its checking view.
 * @returns A deterministic alias name and whether the authored parameter type was captured.
 */
export function authoredDefaultPagePropsCapture(
  filename: string,
  source: string,
): AuthoredDefaultPagePropsCapture {
  const digest = createHash("sha256").update(filename).digest("hex").slice(0, 16);
  let alias = "__hesperia_authored_static_page_props_" + digest;
  let suffix = 0;

  while (source.includes(alias))
    alias = "__hesperia_authored_static_page_props_" + digest + "_" + ++suffix;

  try {
    const parsed = parseSync(filename, source, {
      lang: filename.endsWith(".tsx") ? "tsx" : "ts",
      astType: "ts",
      range: true,
      sourceType: "module",
    });
    const root = parsed.program as unknown as Syntax;
    const parameterType = defaultComponentParameterType(root);

    if (parsed.errors.some((error) => error.severity !== "Warning"))
      return Object.freeze({ alias, complete: false });

    return parameterType
      ? Object.freeze({ alias, complete: true })
      : Object.freeze({ alias, complete: false });
  } catch {
    return Object.freeze({ alias, complete: false });
  }
}
/** @internal Authenticated route-call source and generated-type anchors for one checking view. */
export interface CheckingViewRouteLoadProjection {
  /** Unique generated binding name for the original configuration expression. */
  readonly identifier: string;
  /** Actual local route factory import name used by the authored call. */
  readonly routeIdentifier: string;
  /** Scanner route ID bound to this source when available. */
  readonly routeId?: string;
  /** Exact scanner route pattern used to qualify authored pattern types. */
  readonly routePattern?: string;
  /** Native request or static declaration view represented by this projection. */
  readonly routeMode: RouteCheckingModeV1;
  /** Public route declaration contract used to context-check the configuration. */
  readonly declarationTypeName: "Declaration" | "StaticDeclaration";
  /** Selected matched-page input alias for the static load contract. */
  readonly staticLoadInputsType?: string;
  /** Source-derived input alias for this route's own entries rows. */
  readonly staticInputsType?: string;
  /** Exact authored own entries-property spans, if any. */
  readonly entriesDeclarations: readonly SourceSpan[];
  /** Whether the generated route call retains the existing admission witness. */
  readonly usesAdmissionWitness: boolean;
  /** Authored route() call and configuration expression locations. */
  readonly authoredCallSpan: SourceSpan;
  readonly authoredConfigurationSpan: SourceSpan;
  /** Type pattern source retained by the generated call. */
  readonly patternSource: "authored" | "factory-default" | "scanner";
  /** Exact original first generic argument when the author supplied one. */
  readonly authoredPatternSpan?: SourceSpan;
  /** Original source text of the first route generic argument. */
  readonly authoredPatternText?: string;
  readonly explicitRouteTypeArgument?: true;
  /** Exact authored request-mode type-argument list when it includes a configuration generic. */
  readonly authoredRouteTypeArgumentsSpan?: SourceSpan;
  /** Original source text of that complete request-mode type-argument list. */
  readonly authoredRouteTypeArgumentsText?: string;
  /** Exact authored second request generic argument preserved as the configuration type. */
  readonly authoredConfigurationTypeArgumentSpan?: SourceSpan;
  /** Original source text of the authored request configuration generic. */
  readonly authoredConfigurationTypeArgumentText?: string;
  /** Generated route call and configuration-expression locations. */
  readonly generatedCallSpan: SourceSpan;
  readonly generatedConfigurationSpan: SourceSpan;
  /** Synthetic satisfies keyword for a single argument excluded from every request overload. */
  readonly invalidArgumentConstraintSpan?: SourceSpan;
  /** Generated scanner or authored pattern type span in the configuration constraint. */
  readonly generatedConfigurationTypePatternSpan: SourceSpan;
  /** Generated request loader type span, when the request entries view needs it. */
  readonly generatedConfigurationTypeLoaderSpan?: SourceSpan;
  /** Generated selected-page input type span for a static loader. */
  readonly generatedConfigurationTypeLoadInputsSpan?: SourceSpan;
  /** Generated broad entries-input context span. */
  readonly generatedConfigurationTypeInputsSpan?: SourceSpan;
  /** Generated binding and identifier spans for native source authentication. */
  readonly generatedConfigurationBindingSpan: SourceSpan;
  readonly generatedConfigurationIdentifierSpan: SourceSpan;
  /** Exact generated route-call type-argument range. */
  readonly generatedTypeArgumentsSpan: SourceSpan;
  /** Generated typeof binding type span; absent when an authored config generic is preserved. */
  readonly generatedConfigTypeQuerySpan?: SourceSpan;
  /** Generated call argument and identifier spans. */
  readonly generatedArgumentSpan: SourceSpan;
  readonly generatedArgumentIdentifierSpan: SourceSpan;
  /** First pattern in the generated route call when checking a rendered return. */
  readonly generatedArgumentPatternSpan?: SourceSpan;
}

/** One authored TypeScript directive and the source line where it appears. */
export interface CheckingViewRouteLoadDirective {
  readonly kind: "ignore" | "expect-error";
  readonly commentSpan: SourceSpan;
  readonly lineNumber: number;
}

/** Original/generated source anchors for authenticated route-call projections. */
export interface CheckingViewRouteLoadCapture {
  /** Authored implementation parameter whose annotation actually received the loader context. */
  readonly pageLoaderParameterStart?: number;
  readonly authoredSource: string;
  readonly generatedSource: string;
  readonly complete: boolean;
  readonly requiresAdmissionWitness: boolean;
  readonly projections: readonly CheckingViewRouteLoadProjection[];
  readonly authoredLineStarts: readonly number[];
  readonly directives: readonly CheckingViewRouteLoadDirective[];
  readonly nativeMarkupProjections: readonly NativeMarkupProjection[];
}
/** Private lowerer output for one exact CheckingView instance. */
export interface CheckingViewNativeMarkupCapture {
  readonly source: string;
  readonly complete: boolean;
  readonly projections: readonly NativeMarkupProjection[];
}

const checkingViewNativeMarkupCaptures = new WeakMap<
  CheckingView,
  CheckingViewNativeMarkupCapture
>();
const checkingViewRouteLoadCaptures = new WeakMap<CheckingView, CheckingViewRouteLoadCapture>();

/** @internal Read the lowerer's exact anchors for this view without accepting caller data. */
export function checkingViewNativeMarkupCapture(
  view: CheckingView,
): CheckingViewNativeMarkupCapture | undefined {
  const capture = checkingViewNativeMarkupCaptures.get(view);

  return capture?.source === view.source ? capture : undefined;
}

/** @internal Read the checking-view route projection only from its captured view. */
export function checkingViewRouteLoadCapture(
  view: CheckingView,
): CheckingViewRouteLoadCapture | undefined {
  const capture = checkingViewRouteLoadCaptures.get(view);

  return capture?.generatedSource === view.source ? capture : undefined;
}
type Syntax = {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
};

interface RouteLoaderCandidate {
  readonly statement: Syntax;
  readonly bindingStart: number;
  readonly call: Syntax;
  readonly configuration: Syntax;
  readonly typeArguments?: Syntax;
  readonly authoredRouteTypeArgumentsText?: string;
  readonly authoredConfigurationTypeArgumentSpan?: SourceSpan;
  readonly pattern?: Syntax;
  readonly patternSource: "authored" | "factory-default" | "scanner";
  readonly patternText: string;
  readonly explicitRouteTypeArgument?: true;
  readonly declarationTypeName: "Declaration" | "StaticDeclaration";
  readonly routeMode: RouteCheckingModeV1;
  readonly routeId?: string;
  readonly routePattern?: string;
  readonly staticLoadInputsType?: string;
  readonly staticInputsType?: string;
  readonly entriesDeclarations: readonly SourceSpan[];
  readonly identifier: string;
  readonly routeIdentifier: string;
  readonly usesAdmissionWitness: boolean;
  readonly argumentRange: RouteLoaderReplacementRange;
}
interface Piece {
  text: string;
  offsets: number[];
  nativeMarkup: NativeMarkupProjection[];
}

/** Compiler-only route context used to specialize trusted Page.Props types. */
export interface CheckingViewOptions {
  /** @internal Use the compiler-owned creator terminal intrinsic namespace. */
  readonly terminalCli?: boolean;
  readonly pageRouteContext?: string;
  /** @internal Expose ordinary loader results only on the scanner Page's default parameter. */
  readonly scopePageLoadersToDefault?: true;
  /** @internal A null selection means the checked default could not be established. */
  readonly pageLoaderParameter?: {
    readonly start: number;
    readonly declarationName?: string;
  } | null;
  /** @internal Scanner-selected route identity for a route declaration being checked. */
  readonly routeId?: string;
  /** @internal Scanner-selected route pattern used for static entries typing. */
  readonly routePattern?: string;
  /** @internal Per-route mode from the actual resolved route plan. */
  readonly routeMode?: RouteCheckingModeV1 | "skip";
  /** @internal Type alias for selected matched StaticPage loader inputs. */
  readonly staticLoadInputsType?: string;
  /** @internal Type alias for this route's own entries-row inputs. */
  readonly staticInputsType?: string;
  /** @internal Separate trusted StaticPage route-data and input projection. */
  readonly staticPageRouteContext?: string;
  /** @internal Export the actual default page parameter type before context wrapping. */
  readonly authoredDefaultPropsAlias?: string;
  /** Exact import and export source replacements used by project resolution overrides. */
  readonly importReplacements?: Readonly<Record<string, string>>;
  /** Recognized inline native handlers that need tag-specific checker context. */
  readonly nativeEventHandlers?: readonly NativeEventHandlerContext[];
}

type ParsedCheckingSyntax = Pick<
  ReturnType<typeof parseAuthoredSyntax>,
  "program" | "comments" | "errors"
>;

/** @internal Capture a detached syntax copy for the second view of the same authored input. */
export function createCheckingViewPair(parse = parseAuthoredSyntax) {
  const pending = new Map<string, { source: string; syntax: ParsedCheckingSyntax }>();

  return {
    capture(
      source: string,
      filename: string,
      allowUnsafeHTML: boolean,
      options?: CheckingViewOptions,
    ): CheckingView {
      const parsed = parse(source, filename);

      if (parsed.errors.length === 0) {
        const { program, comments } = parsed;

        pending.set(filename, {
          source,
          syntax: structuredClone({ program, comments, errors: [] }),
        });
      } else {
        pending.delete(filename);
      }

      return lowerCheckingView(source, filename, allowUnsafeHTML, parsed, options);
    },
    reuse(
      source: string,
      filename: string,
      allowUnsafeHTML: boolean,
      options?: CheckingViewOptions,
    ): CheckingView {
      const captured = pending.get(filename);

      pending.delete(filename);

      const parsed = captured?.source === source ? captured.syntax : parse(source, filename);

      return lowerCheckingView(source, filename, allowUnsafeHTML, parsed, options);
    },
  };
}

/** Preserve author expressions while replacing JSX syntax with typed checking calls. */
export function checkingView(
  source: string,
  filename: string,
  allowUnsafeHTML: boolean,
  options: CheckingViewOptions = {},
): CheckingView {
  return lowerCheckingView(
    source,
    filename,
    allowUnsafeHTML,
    parseAuthoredSyntax(source, filename),
    options,
  );
}

function lowerCheckingView(
  source: string,
  filename: string,
  allowUnsafeHTML: boolean,
  parsed: ParsedCheckingSyntax,
  options: CheckingViewOptions = {},
): CheckingView {
  const diagnostics: CompilerDiagnostic[] = parsed.errors.map((error) => ({
    code: "HES-OXC",
    severity: error.severity === "Warning" ? "warning" : "error",
    message: error.message,
    ...(error.labels[0]
      ? { span: { start: error.labels[0].start, end: error.labels[0].end } }
      : {}),
  }));
  const root = parsed.program as unknown as Syntax;
  const importRanges = options.importReplacements
    ? importSourceRanges(root, options.importReplacements)
    : [];
  const routeTypeRanges =
    options.pageRouteContext || options.staticPageRouteContext
      ? parameterTypeRanges(root, options.pageLoaderParameter !== undefined)
      : [];
  const runtimeTypes = 'import("hesperia/runtime")';
  const routeContextType = runtimeTypes + ".PageRouteContext";
  const helperPageRouteContext =
    options.scopePageLoadersToDefault && options.pageRouteContext
      ? `${options.pageRouteContext} extends ${routeContextType}<infer Params extends ${runtimeTypes}.PageRouteParams, infer _Data extends ${runtimeTypes}.PageRouteData, infer Pattern extends string, infer Availability extends "complete" | "partial"> ? ${routeContextType}<Params, {}, Pattern, Availability> : never`
      : undefined;
  const authoredDefaultPropsType =
    options.authoredDefaultPropsAlias &&
    !diagnostics.some((item) => item.code === "HES-OXC" && item.severity === "error")
      ? defaultComponentParameterType(root)
      : undefined;
  const selectedPageParameters =
    helperPageRouteContext && options.pageLoaderParameter !== undefined
      ? pageLoaderParameterStarts(root, options.pageLoaderParameter, routeTypeRanges)
      : undefined;
  const routeLoaderCandidates = diagnostics.some(
    (item) => item.code === "HES-OXC" && item.severity === "error",
  )
    ? []
    : collectRouteLoaderCandidates(root, source, nodes(parsed.comments), options);
  const routeLoaderRanges: RouteLoaderReplacementRange[] = [];
  const routeLoaderCandidatesByStatement = new Map(
    routeLoaderCandidates.map((candidate) => [candidate.statement, candidate] as const),
  );

  for (const candidate of routeLoaderCandidates) {
    const bindingRange: RouteLoaderReplacementRange = {
      start: candidate.bindingStart,
      end: candidate.bindingStart,
      routeLoaderConfigBinding: candidate,
    };

    routeLoaderRanges.push(
      bindingRange,
      {
        start: candidate.typeArguments?.start ?? node(candidate.call.callee)!.end,
        end: candidate.typeArguments?.end ?? node(candidate.call.callee)!.end,
        routeLoaderTypeArguments: {
          identifier: candidate.identifier,
          patternSource: candidate.patternSource,
          ...(candidate.explicitRouteTypeArgument ? { explicitRouteTypeArgument: true } : {}),
          patternText: candidate.patternText,
          declarationTypeName: candidate.declarationTypeName,
          ...(candidate.staticLoadInputsType
            ? { staticLoadInputsType: candidate.staticLoadInputsType }
            : {}),
          ...(candidate.staticInputsType ? { staticInputsType: candidate.staticInputsType } : {}),
          ...(candidate.pattern
            ? { patternStart: candidate.pattern.start, patternEnd: candidate.pattern.end }
            : {}),
          ...(candidate.authoredRouteTypeArgumentsText
            ? { authoredRouteTypeArgumentsText: candidate.authoredRouteTypeArgumentsText }
            : {}),
        },
      },
      candidate.argumentRange,
    );
  }

  const handlerContextRanges = resolveNativeHandlerRanges(
    root,
    source,
    options.nativeEventHandlers ?? [],
  ).flatMap((context) => [
    { start: context.start, end: context.start, prefix: "(" },
    {
      start: context.end,
      end: context.end,
      suffix: `) satisfies HesperiaNativeEventHandler<${JSON.stringify(context.tag)},${JSON.stringify(context.namespace)},${JSON.stringify(context.eventName)}>`,
    },
  ]);
  const closingNames: { opening: Syntax; closing: Syntax }[] = [];
  const namespaces = new Set<string>();
  const functions = new Set<string>();

  for (const statement of nodes(root.body)) {
    if (statement.type !== "ImportDeclaration") continue;

    const module = node(statement.source)?.value;

    if (module !== "hesperia/client" && module !== "hesperia") continue;

    for (const specifier of nodes(statement.specifiers)) {
      const local = node(specifier.local)?.name;
      const imported = node(specifier.imported)?.name;

      if (typeof local !== "string") continue;

      if (
        (specifier.type === "ImportNamespaceSpecifier" && module === "hesperia/client") ||
        imported === "client"
      )
        namespaces.add(local);

      if (imported === "unsafeHTML") functions.add(local);
    }
  }

  walk(root, (item) => {
    if (allowUnsafeHTML || item.type !== "CallExpression") return;

    const callee = node(item.callee);
    const object = node(callee?.object);
    const property = node(callee?.property);
    const direct = callee?.type === "Identifier" && functions.has(String(callee.name));
    const member =
      callee?.type === "MemberExpression" &&
      object?.type === "Identifier" &&
      namespaces.has(String(object.name)) &&
      (property?.name === "unsafeHTML" || property?.value === "unsafeHTML");

    if (direct || member)
      diagnostics.push({
        code: "HES-RAW-DISABLED",
        severity: "error",
        message: "unsafeHTML requires allowUnsafeHTML in the project configuration.",
        span: { start: item.start, end: item.end },
      });
  });

  const literal = (text: string, anchor: number): Piece => ({
    text,
    offsets: Array(text.length).fill(anchor),
    nativeMarkup: [],
  });

  const copySource = (start: number, end: number): Piece => ({
    text: source.slice(start, end),
    offsets: Array.from({ length: end - start }, (_, index) => start + index),
    nativeMarkup: [],
  });

  const explicitRoutePattern = (patternStart: number, patternEnd: number): Piece =>
    concat(
      literal("([", patternStart),
      copySource(patternStart, patternEnd),
      literal("] extends [infer P extends string] ? P : string)", patternEnd),
    );

  const rootContext: NamespaceContext = { namespace: options.terminalCli ? "terminal" : "html" };

  let pageLoaderParameterStart: number | undefined;
  const copy = (
    start: number,
    end: number,
    excludedRange?: RouteLoaderReplacementRange,
    context: NamespaceContext = rootContext,
  ): Piece => {
    const ranges: RouteLoaderReplacementRange[] = [
      ...routeTypeRanges.map((range) => ({ ...range })),
      ...importRanges,
      ...handlerContextRanges,
      ...routeLoaderRanges,
    ]
      .filter(
        (replacementRange) =>
          replacementRange !== excludedRange &&
          replacementRange.start >= start &&
          replacementRange.end <= end,
      )
      .sort((a, b) => a.start - b.start || a.end - b.end);

    if (!ranges.length) return copySource(start, end);

    const parts: Piece[] = [];
    let cursor = start;

    for (const replacementRange of ranges) {
      if (replacementRange.start < cursor) continue;

      parts.push(copySource(cursor, replacementRange.start));

      if (
        replacementRange.start === replacementRange.end &&
        replacementRange.routeLoaderConfigBinding
      ) {
        const candidate = replacementRange.routeLoaderConfigBinding;
        const staticDeclaration =
          candidate.declarationTypeName === "StaticDeclaration" &&
          candidate.staticLoadInputsType !== undefined &&
          candidate.staticInputsType !== undefined;
        const requestEntriesDeclaration =
          candidate.declarationTypeName === "Declaration" &&
          candidate.routeMode === "request" &&
          candidate.entriesDeclarations.length > 0 &&
          candidate.staticInputsType !== undefined;
        const patternValue = candidate.explicitRouteTypeArgument
          ? explicitRoutePattern(candidate.pattern!.start, candidate.pattern!.end)
          : candidate.patternSource === "authored"
            ? copySource(candidate.pattern!.start, candidate.pattern!.end)
            : literal(candidate.patternText, candidate.configuration.end);

        parts.push(
          literal("\nconst " + candidate.identifier + " = (", replacementRange.start),
          range(
            candidate.configuration.start,
            candidate.configuration.end,
            candidate.configuration,
            context,
            candidate.argumentRange,
          ),
          literal(
            ') satisfies import("hesperia/routing").Route.' + candidate.declarationTypeName + "<",
            candidate.configuration.end,
          ),
          patternValue,
          ...(staticDeclaration
            ? [
                literal(", ", candidate.configuration.end),
                literal(candidate.staticLoadInputsType!, candidate.configuration.end),
                literal(", ", candidate.configuration.end),
                literal(staticEntriesContextType, candidate.configuration.end),
              ]
            : requestEntriesDeclaration
              ? [
                  literal(', import("hesperia/routing").Route.Load, ', candidate.configuration.end),
                  literal(staticEntriesContextType, candidate.configuration.end),
                ]
              : []),
          literal(
            ">" + routeLoaderConfigurationGuard(candidate, source) + ";\n",
            candidate.pattern?.start ?? candidate.configuration.end,
          ),
        );
      } else if (
        replacementRange.start === replacementRange.end &&
        replacementRange.routeLoaderTypeArguments
      ) {
        const typeArguments = replacementRange.routeLoaderTypeArguments;

        parts.push(literal(routeLoaderTypeArgumentsText(typeArguments), replacementRange.start));
      } else if (
        replacementRange.start !== replacementRange.end &&
        replacementRange.routeLoaderTypeArguments?.authoredRouteTypeArgumentsText
      ) {
        parts.push(copySource(replacementRange.start, replacementRange.end));
      } else if (
        replacementRange.start !== replacementRange.end &&
        (replacementRange.routeLoaderTypeArguments?.patternSource === "scanner" ||
          replacementRange.routeLoaderTypeArguments?.declarationTypeName === "StaticDeclaration")
      ) {
        const typeArguments = replacementRange.routeLoaderTypeArguments;

        parts.push(literal(routeLoaderTypeArgumentsText(typeArguments), replacementRange.start));
      } else if (replacementRange.start === replacementRange.end) {
        if (replacementRange.prefix)
          parts.push(literal(replacementRange.prefix, replacementRange.start));

        if (replacementRange.replacement !== undefined)
          parts.push(literal(JSON.stringify(replacementRange.replacement), replacementRange.start));

        if (replacementRange.suffix)
          parts.push(literal(replacementRange.suffix, replacementRange.start));
      } else if (replacementRange.routeLoaderTypeArguments) {
        const typeArguments = replacementRange.routeLoaderTypeArguments;
        const patternEnd = typeArguments.patternEnd!;

        parts.push(
          typeArguments.explicitRouteTypeArgument
            ? concat(
                copySource(replacementRange.start, typeArguments.patternStart!),
                explicitRoutePattern(typeArguments.patternStart!, patternEnd),
              )
            : copySource(replacementRange.start, patternEnd),
          literal(", typeof " + typeArguments.identifier, patternEnd),
          copySource(patternEnd, replacementRange.end),
        );
      } else if (replacementRange.routeLoaderConfigArgument !== undefined) {
        const argument = replacementRange.routeLoaderConfigArgument;

        parts.push(literal(routeLoaderArgumentText(argument), replacementRange.start));
      } else if (replacementRange.replacement !== undefined) {
        parts.push(literal(JSON.stringify(replacementRange.replacement), replacementRange.start));
      } else {
        const isDefaultParameter = selectedPageParameters
          ? replacementRange.parameterStart !== undefined &&
            selectedPageParameters.has(replacementRange.parameterStart)
          : authoredDefaultPropsType !== undefined &&
            authoredDefaultPropsType.start === replacementRange.start &&
            authoredDefaultPropsType.end === replacementRange.end;

        if (
          isDefaultParameter &&
          options.pageLoaderParameter &&
          replacementRange.parameterStart === options.pageLoaderParameter.start
        )
          pageLoaderParameterStart = options.pageLoaderParameter.start;

        const pageContext =
          helperPageRouteContext && !isDefaultParameter
            ? helperPageRouteContext
            : options.pageRouteContext;

        parts.push(
          ...(pageContext
            ? [literal('import("hesperia/runtime").AtPageRoute<', replacementRange.start)]
            : []),
          ...(options.staticPageRouteContext
            ? [literal('import("hesperia/runtime").AtStaticPageRoute<', replacementRange.start)]
            : []),
          copySource(replacementRange.start, replacementRange.end),
          ...(options.staticPageRouteContext
            ? [literal(`, ${options.staticPageRouteContext}>`, replacementRange.end)]
            : []),
          ...(pageContext
            ? [
                // Keep scanner-pattern constraint diagnostics on the authored props annotation.
                literal(`, ${pageContext}>`, replacementRange.start),
              ]
            : []),
        );
      }

      cursor = replacementRange.end;
    }

    parts.push(copySource(cursor, end));

    return concat(...parts);
  };

  const concat = (...parts: Piece[]): Piece => {
    const nativeMarkup: NativeMarkupProjection[] = [];
    let generatedOffset = 0;

    for (const part of parts) {
      nativeMarkup.push(
        ...part.nativeMarkup.map((projection) =>
          shiftNativeMarkupProjection(projection, generatedOffset),
        ),
      );
      generatedOffset += part.text.length;
    }

    return {
      text: parts.map((part) => part.text).join(""),
      offsets: parts.flatMap((part) => part.offsets),
      nativeMarkup,
    };
  };

  const join = (parts: Piece[], separator: string, anchor: number): Piece =>
    concat(
      ...parts.flatMap((part, index) => (index ? [literal(separator, anchor), part] : [part])),
    );

  function expression(item: Syntax | null, context: NamespaceContext): Piece {
    if (!item) return literal("undefined", 0);

    if (item.type === "JSXEmptyExpression")
      return concat(
        literal("undefined", item.start),
        copy(item.start, item.end, undefined, context),
      );

    return range(item.start, item.end, item, context);
  }

  function children(item: Syntax, context: NamespaceContext): Piece {
    const rendered: Piece[] = [];

    for (const child of nodes(item.children)) {
      if (child.type === "JSXText") {
        if (String(child.value).trim())
          rendered.push(literal(JSON.stringify(String(child.value)), child.start));
      } else if (child.type === "JSXExpressionContainer") {
        const value = node(child.expression);

        if (value) rendered.push(expression(value, context));
      } else rendered.push(jsx(child, context));
    }

    return concat(
      literal("[", item.start),
      join(rendered, ",", item.start),
      literal("]", item.end),
    );
  }

  function jsx(item: Syntax, context: NamespaceContext): Piece {
    if (item.type === "JSXFragment")
      return concat(
        literal("__hesperia_fragment(", item.start),
        children(item, context),
        literal(")", item.end),
      );

    const opening = node(item.openingElement);
    const nameNode = node(opening?.name);

    if (!opening || !nameNode) return copy(item.start, item.end);

    const name = source.slice(nameNode.start, nameNode.end);
    const typeArguments = node(opening.typeArguments);
    const native = /^[a-z]/.test(name) && !name.includes(".");
    const closing = node(node(item.closingElement)?.name);

    if (closing) closingNames.push({ opening: nameNode, closing });

    const current = namespaceForTag(context, name);
    const encodingAttribute = nodes(opening.attributes).find(
      (attribute) => node(attribute.name)?.name === "encoding",
    );
    const encodingNode = node(encodingAttribute?.value);
    const encoding =
      encodingNode?.type === "JSXExpressionContainer"
        ? node(encodingNode.expression)?.value
        : encodingNode?.value;
    const childContext = native
      ? childNamespace(typeof encoding === "string" ? { ...current, encoding } : current)
      : context;
    const props: Piece[] = [];
    const propertyProjections: Omit<NativeMarkupPropertyProjection, "generatedSpan">[] = [];
    let complete = true;
    const propertyNames = new Set<string>();

    for (const attribute of nodes(opening.attributes)) {
      if (attribute.type === "JSXSpreadAttribute") {
        const spread = concat(
          literal("...(", attribute.start),
          expression(node(attribute.argument), context),
          literal(")", attribute.end),
        );

        props.push(spread);
        propertyProjections.push({
          kind: "spread",
          authoredSpan: { start: attribute.start, end: attribute.end },
        });
        complete = false;

        continue;
      }

      const name = node(attribute.name);

      if (!name) {
        complete = false;
        continue;
      }

      const value = node(attribute.value);
      const rendered =
        value?.type === "JSXExpressionContainer"
          ? expression(node(value.expression), context)
          : value
            ? literal(JSON.stringify(value.value), value.start)
            : literal("true", attribute.end);
      const authoredValueNode =
        value?.type === "JSXExpressionContainer" ? node(value.expression) : value;

      const authoredName = source.slice(name.start, name.end);
      const property = concat(
        literal('"', name.start),
        copy(name.start, name.end),
        literal('":', name.end),
        rendered,
      );

      props.push(property);
      propertyProjections.push({
        kind: "property",
        authoredSpan: { start: attribute.start, end: attribute.end },
        name: authoredName,
        canonicalName: authoredName.startsWith("on:") ? authoredName.slice(3) : authoredName,
        canonicalKind:
          authoredName === "key"
            ? "ignored-key"
            : authoredName.startsWith("on:")
              ? "event"
              : "attribute",
        authoredNameSpan: { start: name.start, end: name.end },
        ...(authoredValueNode
          ? {
              authoredValueSpan: {
                start: authoredValueNode.start,
                end: authoredValueNode.end,
              },
            }
          : {}),
      });

      if (propertyNames.has(authoredName)) complete = false;
      propertyNames.add(authoredName);
    }

    if (!native && nodes(item.children).length)
      props.push(concat(literal("children:", item.start), children(item, childContext)));

    const callHeader = literal(
      native
        ? "__hesperia_element<" +
            JSON.stringify(name) +
            "," +
            JSON.stringify(current.namespace) +
            ">("
        : "__hesperia_component(",
      item.start,
    );
    const tagArgument = native
      ? concat(
          literal('"', nameNode.start),
          copy(nameNode.start, nameNode.end),
          literal('"', nameNode.end),
        )
      : copy(nameNode.start, typeArguments?.end ?? nameNode.end);
    const namespaceArgument = native
      ? literal("," + JSON.stringify(current.namespace), nameNode.start)
      : undefined;
    const propsOpening = literal(",{", typeArguments?.end ?? nameNode.end);
    const propsBody = join(props, ",", opening.start);
    const propsStart =
      callHeader.text.length + tagArgument.text.length + (namespaceArgument?.text.length ?? 0) + 1;
    const projectedProperties: NativeMarkupPropertyProjection[] = [];
    let propertyOffset = 0;

    for (let index = 0; index < propertyProjections.length; index++) {
      const propertyProjection = propertyProjections[index]!;
      const property = props[index]!;

      projectedProperties.push({
        ...propertyProjection,
        generatedSpan: {
          start: propsStart + 1 + propertyOffset,
          end: propsStart + 1 + propertyOffset + property.text.length,
        },
      });
      propertyOffset += property.text.length + (index + 1 < propertyProjections.length ? 1 : 0);
    }

    const result = concat(
      callHeader,
      tagArgument,
      ...(namespaceArgument ? [namespaceArgument] : []),
      propsOpening,
      propsBody,
      literal("}", opening.end),
      ...(native ? [literal(",", opening.end), children(item, childContext)] : []),
      literal(")", item.end),
    );

    if (native) {
      result.nativeMarkup.push({
        generatedCallSpan: { start: 0, end: result.text.length },
        generatedPropsSpan: {
          start: propsStart,
          end: propsStart + propertyOffset + 2,
        },
        authoredElementSpan: { start: item.start, end: item.end },
        authoredTagSpan: { start: nameNode.start, end: nameNode.end },
        tag: name,
        namespace: current.namespace,
        properties: projectedProperties,
        complete,
      });
    }

    return result;
  }

  function range(
    start: number,
    end: number,
    item: Syntax,
    context: NamespaceContext,
    excludedRange?: RouteLoaderReplacementRange,
  ): Piece {
    type Replacement =
      | { readonly kind: "route"; readonly candidate: RouteLoaderCandidate }
      | { readonly kind: "jsx"; readonly node: Syntax };

    const replacements: Replacement[] = [];

    function collect(value: Syntax): void {
      const candidate = routeLoaderCandidatesByStatement.get(value);

      if (candidate) {
        replacements.push({ kind: "route", candidate });

        return;
      }

      if (value.type === "JSXElement" || value.type === "JSXFragment") {
        replacements.push({ kind: "jsx", node: value });

        return;
      }

      for (const child of descendants(value)) collect(child);
    }

    collect(item);
    replacements.sort((left, right) => {
      const leftNode = left.kind === "route" ? left.candidate.statement : left.node;
      const rightNode = right.kind === "route" ? right.candidate.statement : right.node;

      return leftNode.start - rightNode.start || leftNode.end - rightNode.end;
    });

    const result: Piece[] = [];
    let cursor = start;

    for (const replacement of replacements) {
      const replacementNode =
        replacement.kind === "route" ? replacement.candidate.statement : replacement.node;

      if (replacementNode.start < cursor) continue;

      if (replacement.kind === "route") {
        result.push(copy(cursor, replacementNode.end, undefined, context));
      } else {
        result.push(
          copy(cursor, replacementNode.start, excludedRange, context),
          jsx(replacementNode, context),
        );
      }

      cursor = replacementNode.end;
    }

    result.push(copy(cursor, end, excludedRange, context));

    return concat(...result);
  }

  const baseResult = diagnostics.some(
    (item) => item.code === "HES-OXC" && item.severity === "error",
  )
    ? copy(0, source.length)
    : range(0, source.length, root, { namespace: options.terminalCli ? "terminal" : "html" });
  const result =
    options.authoredDefaultPropsAlias && authoredDefaultPropsType
      ? concat(
          baseResult,
          literal("\nexport type " + options.authoredDefaultPropsAlias + " = ", source.length),
          copySource(authoredDefaultPropsType.start, authoredDefaultPropsType.end),
          literal(";\n", authoredDefaultPropsType.end),
        )
      : baseResult;
  const reverse = new Map<number, number>();

  for (let offset = 0; offset < result.offsets.length; offset++) {
    const authored = result.offsets[offset]!;

    if (!reverse.has(authored)) reverse.set(authored, offset);
  }

  for (const { opening, closing } of closingNames) {
    for (let index = 0; index < closing.end - closing.start; index++) {
      const target = reverse.get(opening.start + index);

      if (target !== undefined) reverse.set(closing.start + index, target);
    }
  }

  const routeLoaderProjections: CheckingViewRouteLoadProjection[] = [];
  let routeLoaderCaptureComplete = true;

  const generatedSpan = (start: number, end: number): SourceSpan | undefined => {
    if (end <= start) return undefined;

    const generatedStart = result.offsets.indexOf(start);
    const generatedEnd = result.offsets.lastIndexOf(end - 1) + 1;

    return generatedStart >= 0 && generatedEnd >= generatedStart
      ? { start: generatedStart, end: generatedEnd }
      : undefined;
  };

  for (const candidate of routeLoaderCandidates) {
    const generatedCallSpan = generatedSpan(candidate.call.start, candidate.call.end);
    const generatedConfigurationSpan = generatedSpan(
      candidate.configuration.start,
      candidate.configuration.end,
    );
    const routeDeclarationPatternPrefix =
      ') satisfies import("hesperia/routing").Route.' + candidate.declarationTypeName + "<";
    const patternText = candidate.patternText;
    const generatedConfigurationTypePatternStart = generatedConfigurationSpan
      ? generatedConfigurationSpan.end + routeDeclarationPatternPrefix.length
      : undefined;
    const generatedConfigurationTypePatternSpan =
      generatedConfigurationSpan &&
      generatedConfigurationTypePatternStart !== undefined &&
      result.text.startsWith(routeDeclarationPatternPrefix, generatedConfigurationSpan.end)
        ? {
            start: generatedConfigurationTypePatternStart,
            end: generatedConfigurationTypePatternStart + patternText.length,
          }
        : undefined;
    const requestEntriesDeclaration =
      candidate.declarationTypeName === "Declaration" &&
      candidate.routeMode === "request" &&
      candidate.entriesDeclarations.length > 0 &&
      candidate.staticInputsType !== undefined;
    const requestLoaderTypeText = 'import("hesperia/routing").Route.Load';
    const generatedConfigurationTypeLoaderSpan =
      requestEntriesDeclaration && generatedConfigurationTypePatternSpan
        ? {
            start: generatedConfigurationTypePatternSpan.end + 2,
            end: generatedConfigurationTypePatternSpan.end + 2 + requestLoaderTypeText.length,
          }
        : undefined;
    const generatedConfigurationTypeLoadInputsSpan =
      candidate.declarationTypeName === "StaticDeclaration" &&
      generatedConfigurationTypePatternSpan &&
      candidate.staticLoadInputsType
        ? {
            start: generatedConfigurationTypePatternSpan.end + 2,
            end:
              generatedConfigurationTypePatternSpan.end + 2 + candidate.staticLoadInputsType.length,
          }
        : undefined;
    const generatedConfigurationTypeInputsSpan =
      candidate.declarationTypeName === "StaticDeclaration" &&
      generatedConfigurationTypeLoadInputsSpan &&
      candidate.staticInputsType
        ? {
            start: generatedConfigurationTypeLoadInputsSpan.end + 2,
            end: generatedConfigurationTypeLoadInputsSpan.end + 2 + staticEntriesContextType.length,
          }
        : requestEntriesDeclaration && generatedConfigurationTypeLoaderSpan
          ? {
              start: generatedConfigurationTypeLoaderSpan.end + 2,
              end: generatedConfigurationTypeLoaderSpan.end + 2 + staticEntriesContextType.length,
            }
          : undefined;
    const authoredPatternGuard = routeLoaderConfigurationGuard(candidate, source);
    const expectedStaticInputsSuffix =
      (candidate.declarationTypeName === "StaticDeclaration"
        ? ", " + candidate.staticLoadInputsType + ", " + staticEntriesContextType + ">"
        : requestEntriesDeclaration
          ? ", " + requestLoaderTypeText + ", " + staticEntriesContextType + ">"
          : ">") + authoredPatternGuard;
    const generatedConfigurationTypeEnd = generatedConfigurationTypePatternSpan
      ? generatedConfigurationTypePatternSpan.end + expectedStaticInputsSuffix.length
      : undefined;
    const generatedTypeArgumentsText =
      candidate.typeArguments &&
      candidate.pattern &&
      candidate.patternSource === "authored" &&
      candidate.declarationTypeName !== "StaticDeclaration" &&
      !candidate.authoredRouteTypeArgumentsText
        ? source.slice(candidate.typeArguments.start, candidate.pattern.start) +
          candidate.patternText +
          ", typeof " +
          candidate.identifier +
          source.slice(candidate.pattern.end, candidate.typeArguments.end)
        : routeLoaderTypeArgumentsText(candidate);
    const generatedTypeArgumentsStart = generatedCallSpan
      ? result.text.indexOf(generatedTypeArgumentsText, generatedCallSpan.start)
      : -1;
    const generatedTypeArgumentsSpan =
      generatedTypeArgumentsStart >= 0
        ? {
            start: generatedTypeArgumentsStart,
            end: generatedTypeArgumentsStart + generatedTypeArgumentsText.length,
          }
        : undefined;
    const occurrences: number[] = [];
    let occurrence = result.text.indexOf(candidate.identifier);

    while (occurrence >= 0) {
      occurrences.push(occurrence);
      occurrence = result.text.indexOf(
        candidate.identifier,
        occurrence + candidate.identifier.length,
      );
    }

    const generatedArgumentText = routeLoaderArgumentText(candidate);
    const generatedArgumentStart = generatedCallSpan
      ? result.text.lastIndexOf(generatedArgumentText, generatedCallSpan.end)
      : -1;
    const argumentPatternText =
      candidate.authoredRouteTypeArgumentsText && candidate.pattern
        ? source.slice(candidate.pattern.start, candidate.pattern.end)
        : patternText;
    const generatedArgumentPatternCandidate =
      candidate.usesAdmissionWitness &&
      candidate.patternSource !== "factory-default" &&
      generatedTypeArgumentsSpan
        ? result.text.indexOf(argumentPatternText, generatedTypeArgumentsSpan.start)
        : -1;
    const generatedArgumentPatternStart =
      generatedTypeArgumentsSpan &&
      generatedArgumentPatternCandidate >= generatedTypeArgumentsSpan.start &&
      generatedArgumentPatternCandidate < generatedTypeArgumentsSpan.end
        ? generatedArgumentPatternCandidate
        : -1;
    const generatedArgumentPatternSpan =
      generatedArgumentPatternStart >= 0
        ? {
            start: generatedArgumentPatternStart,
            end: generatedArgumentPatternStart + argumentPatternText.length,
          }
        : undefined;
    const generatedConfigTypeQueryIndex =
      generatedTypeArgumentsSpan && !candidate.authoredRouteTypeArgumentsText
        ? result.text.indexOf("typeof " + candidate.identifier, generatedTypeArgumentsSpan.start)
        : -1;
    const assertion = candidate.usesAdmissionWitness && candidate.routeMode === "request";
    const expectedOccurrences =
      (candidate.authoredRouteTypeArgumentsText ? 2 : 3) + (assertion ? 1 : 0);
    const generatedConfigTypeQueryStart =
      generatedConfigTypeQueryIndex >= 0 ? generatedConfigTypeQueryIndex + "typeof ".length : -1;

    if (
      !generatedCallSpan ||
      !generatedConfigurationSpan ||
      !generatedConfigurationTypePatternSpan ||
      !generatedTypeArgumentsSpan ||
      (candidate.declarationTypeName === "StaticDeclaration" &&
        (!generatedConfigurationTypeLoadInputsSpan ||
          result.text.slice(
            generatedConfigurationTypeLoadInputsSpan.start,
            generatedConfigurationTypeLoadInputsSpan.end,
          ) !== candidate.staticLoadInputsType ||
          !generatedConfigurationTypeInputsSpan ||
          result.text.slice(
            generatedConfigurationTypeInputsSpan.start,
            generatedConfigurationTypeInputsSpan.end,
          ) !== staticEntriesContextType)) ||
      (requestEntriesDeclaration &&
        (!generatedConfigurationTypeLoaderSpan ||
          result.text.slice(
            generatedConfigurationTypeLoaderSpan.start,
            generatedConfigurationTypeLoaderSpan.end,
          ) !== requestLoaderTypeText ||
          !generatedConfigurationTypeInputsSpan ||
          result.text.slice(
            generatedConfigurationTypeInputsSpan.start,
            generatedConfigurationTypeInputsSpan.end,
          ) !== staticEntriesContextType)) ||
      !generatedConfigurationTypeEnd ||
      !result.text.startsWith(
        expectedStaticInputsSuffix,
        generatedConfigurationTypePatternSpan.end,
      ) ||
      occurrences.length !== expectedOccurrences ||
      generatedArgumentStart < generatedCallSpan.start ||
      generatedArgumentStart + generatedArgumentText.length > generatedCallSpan.end ||
      (candidate.usesAdmissionWitness &&
        (candidate.patternSource === "factory-default"
          ? generatedArgumentPatternSpan !== undefined
          : !generatedArgumentPatternSpan ||
            result.text.slice(
              generatedArgumentPatternSpan.start,
              generatedArgumentPatternSpan.end,
            ) !== argumentPatternText)) ||
      (candidate.authoredRouteTypeArgumentsText
        ? generatedConfigTypeQueryStart !== -1
        : generatedConfigTypeQueryStart < generatedTypeArgumentsSpan.start ||
          generatedConfigTypeQueryStart + candidate.identifier.length >
            generatedTypeArgumentsSpan.end)
    ) {
      routeLoaderCaptureComplete = false;
      continue;
    }

    // Numeric and boolean literals cannot be string patterns, tag tuples or loaders.
    const literalValue =
      candidate.pattern?.type === "TSLiteralType"
        ? node(candidate.pattern.literal)?.value
        : undefined;
    const invalidArgument =
      candidate.routeMode === "request" &&
      candidate.explicitRouteTypeArgument &&
      !candidate.authoredConfigurationTypeArgumentSpan &&
      (typeof literalValue === "number" || typeof literalValue === "boolean");
    const constraintStart = generatedConfigurationSpan.end + ") ".length;

    routeLoaderProjections.push(
      Object.freeze({
        identifier: candidate.identifier,
        routeIdentifier: candidate.routeIdentifier,
        ...(candidate.routeId ? { routeId: candidate.routeId } : {}),
        ...(candidate.routePattern ? { routePattern: candidate.routePattern } : {}),
        routeMode: candidate.routeMode,
        declarationTypeName: candidate.declarationTypeName,
        ...(candidate.staticLoadInputsType
          ? { staticLoadInputsType: candidate.staticLoadInputsType }
          : {}),
        ...(candidate.staticInputsType ? { staticInputsType: candidate.staticInputsType } : {}),
        entriesDeclarations: Object.freeze(
          candidate.entriesDeclarations.map((span) => Object.freeze({ ...span })),
        ),
        usesAdmissionWitness: candidate.usesAdmissionWitness,
        authoredCallSpan: Object.freeze({ start: candidate.call.start, end: candidate.call.end }),
        authoredConfigurationSpan: Object.freeze({
          start: candidate.configuration.start,
          end: candidate.configuration.end,
        }),
        patternSource: candidate.patternSource,
        ...(candidate.explicitRouteTypeArgument ? { explicitRouteTypeArgument: true } : {}),
        ...(candidate.pattern
          ? {
              authoredPatternSpan: Object.freeze({
                start: candidate.pattern.start,
                end: candidate.pattern.end,
              }),
              authoredPatternText: source.slice(candidate.pattern.start, candidate.pattern.end),
            }
          : {}),
        ...(candidate.authoredRouteTypeArgumentsText && candidate.typeArguments
          ? {
              authoredRouteTypeArgumentsSpan: Object.freeze({
                start: candidate.typeArguments.start,
                end: candidate.typeArguments.end,
              }),
              authoredRouteTypeArgumentsText: candidate.authoredRouteTypeArgumentsText,
            }
          : {}),
        ...(candidate.authoredConfigurationTypeArgumentSpan
          ? {
              authoredConfigurationTypeArgumentSpan: Object.freeze({
                ...candidate.authoredConfigurationTypeArgumentSpan,
              }),
              authoredConfigurationTypeArgumentText: source.slice(
                candidate.authoredConfigurationTypeArgumentSpan.start,
                candidate.authoredConfigurationTypeArgumentSpan.end,
              ),
            }
          : {}),
        generatedCallSpan: Object.freeze(generatedCallSpan),
        generatedConfigurationSpan: Object.freeze(generatedConfigurationSpan),
        ...(invalidArgument
          ? {
              invalidArgumentConstraintSpan: Object.freeze({
                start: constraintStart,
                end: constraintStart + "satisfies".length,
              }),
            }
          : {}),
        generatedConfigurationTypePatternSpan: Object.freeze(generatedConfigurationTypePatternSpan),
        ...(generatedConfigurationTypeLoaderSpan
          ? {
              generatedConfigurationTypeLoaderSpan: Object.freeze(
                generatedConfigurationTypeLoaderSpan,
              ),
            }
          : {}),
        ...(generatedConfigurationTypeLoadInputsSpan
          ? {
              generatedConfigurationTypeLoadInputsSpan: Object.freeze(
                generatedConfigurationTypeLoadInputsSpan,
              ),
            }
          : {}),
        ...(generatedConfigurationTypeInputsSpan
          ? {
              generatedConfigurationTypeInputsSpan: Object.freeze(
                generatedConfigurationTypeInputsSpan,
              ),
            }
          : {}),
        generatedConfigurationBindingSpan: Object.freeze({
          start: occurrences[0]! - "\nconst ".length,
          end: generatedConfigurationTypeEnd,
        }),
        generatedConfigurationIdentifierSpan: Object.freeze({
          start: occurrences[0]!,
          end: occurrences[0]! + candidate.identifier.length,
        }),
        generatedTypeArgumentsSpan: Object.freeze(generatedTypeArgumentsSpan),
        ...(generatedConfigTypeQueryStart >= 0
          ? {
              generatedConfigTypeQuerySpan: Object.freeze({
                start: generatedConfigTypeQueryStart,
                end: generatedConfigTypeQueryStart + candidate.identifier.length,
              }),
            }
          : {}),
        generatedArgumentSpan: Object.freeze({
          start: generatedArgumentStart,
          end: generatedArgumentStart + generatedArgumentText.length,
        }),
        generatedArgumentIdentifierSpan: Object.freeze({
          start: generatedArgumentStart,
          end: generatedArgumentStart + candidate.identifier.length,
        }),
        ...(generatedArgumentPatternSpan
          ? { generatedArgumentPatternSpan: Object.freeze(generatedArgumentPatternSpan) }
          : {}),
      }),
    );
  }

  const view: CheckingView = {
    source: result.text,
    diagnostics,
    mapOffset: (offset) => result.offsets[offset] ?? source.length,
    generatedOffset: (offset) => reverse.get(offset) ?? result.text.length,
  };

  checkingViewNativeMarkupCaptures.set(
    view,
    Object.freeze({
      source: result.text,
      complete: !diagnostics.some((item) => item.code === "HES-OXC" && item.severity === "error"),
      projections: Object.freeze(result.nativeMarkup.map(freezeNativeMarkupProjection)),
    }),
  );

  const authoredLineStarts = sourceLineStarts(source);

  checkingViewRouteLoadCaptures.set(
    view,
    Object.freeze({
      authoredSource: source,
      generatedSource: result.text,
      ...(pageLoaderParameterStart === undefined ? {} : { pageLoaderParameterStart }),
      complete:
        routeLoaderCaptureComplete &&
        routeLoaderProjections.length === routeLoaderCandidates.length,
      requiresAdmissionWitness: routeLoaderCandidates.some(
        (candidate) => candidate.usesAdmissionWitness,
      ),
      projections: Object.freeze(routeLoaderProjections),
      authoredLineStarts: Object.freeze(authoredLineStarts),
      directives: Object.freeze(
        collectRouteLoadDirectives(source, nodes(parsed.comments), authoredLineStarts),
      ),
      nativeMarkupProjections: Object.freeze(result.nativeMarkup.map(freezeNativeMarkupProjection)),
    }),
  );

  return view;
}

function shiftNativeMarkupProjection(
  projection: NativeMarkupProjection,
  offset: number,
): NativeMarkupProjection {
  return {
    ...projection,
    generatedCallSpan: shiftSpan(projection.generatedCallSpan, offset),
    generatedPropsSpan: shiftSpan(projection.generatedPropsSpan, offset),
    properties: projection.properties.map((property) => ({
      ...property,
      generatedSpan: shiftSpan(property.generatedSpan, offset),
    })),
  };
}

function shiftSpan(span: SourceSpan, offset: number): SourceSpan {
  return { start: span.start + offset, end: span.end + offset };
}

function freezeNativeMarkupProjection(projection: NativeMarkupProjection): NativeMarkupProjection {
  return Object.freeze({
    ...projection,
    generatedCallSpan: Object.freeze({ ...projection.generatedCallSpan }),
    generatedPropsSpan: Object.freeze({ ...projection.generatedPropsSpan }),
    authoredElementSpan: Object.freeze({ ...projection.authoredElementSpan }),
    authoredTagSpan: Object.freeze({ ...projection.authoredTagSpan }),
    properties: Object.freeze(
      projection.properties.map((property) =>
        Object.freeze({
          ...property,
          generatedSpan: Object.freeze({ ...property.generatedSpan }),
          authoredSpan: Object.freeze({ ...property.authoredSpan }),
          ...(property.authoredNameSpan
            ? { authoredNameSpan: Object.freeze({ ...property.authoredNameSpan }) }
            : {}),
          ...(property.authoredValueSpan
            ? { authoredValueSpan: Object.freeze({ ...property.authoredValueSpan }) }
            : {}),
        }),
      ),
    ),
  });
}

interface CheckingReplacementRange {
  readonly start: number;
  readonly end: number;
  readonly replacement?: string;
  readonly prefix?: string;
  readonly suffix?: string;
}

interface RouteLoaderReplacementRange extends CheckingReplacementRange {
  readonly parameterStart?: number;
  readonly routeLoaderConfigBinding?: RouteLoaderCandidate;
  readonly routeLoaderConfigArgument?: {
    readonly identifier: string;
    readonly routeIdentifier: string;
    readonly patternText: string;
    readonly explicitRouteTypeArgument?: true;
    readonly patternSource: "authored" | "factory-default" | "scanner";
    readonly declarationTypeName: "Declaration" | "StaticDeclaration";
    readonly routeMode: RouteCheckingModeV1;
    readonly routeId?: string;
    readonly routePattern?: string;
    readonly staticLoadInputsType?: string;
    readonly staticInputsType?: string;
    readonly entriesDeclarations: readonly SourceSpan[];
    readonly authoredRouteTypeArgumentsText?: string;
    readonly patternStart?: number;
    readonly patternEnd?: number;
    readonly usesAdmissionWitness: boolean;
  };
  readonly routeLoaderTypeArguments?: {
    readonly identifier: string;
    readonly patternSource: "authored" | "factory-default" | "scanner";
    readonly patternText: string;
    readonly explicitRouteTypeArgument?: true;
    readonly declarationTypeName: "Declaration" | "StaticDeclaration";
    readonly staticLoadInputsType?: string;
    readonly staticInputsType?: string;
    readonly patternStart?: number;
    readonly patternEnd?: number;
    readonly authoredRouteTypeArgumentsText?: string;
  };
}

const staticEntriesContextType = 'import("hesperia/routing").Route.StaticInputs';

/**
 * @internal Emit a native type check requiring an authored route type to equal the scanner pattern.
 * @param patternText The original first route generic argument or scanner literal.
 * @param scannerPattern The exact pattern supplied by the route-file scanner.
 * @param explicitRouteTypeArgument Whether the authored argument can instead be tags or a loader.
 * @param secondTypeArgument The second authored argument of a request route pair, if present.
 * @returns A checker-only type suffix for the authored route declaration.
 */
export function routePatternEqualityGuardText(
  patternText: string,
  scannerPattern: string | undefined,
  explicitRouteTypeArgument?: true,
  secondTypeArgument?: string,
): string {
  const scannerText = JSON.stringify(scannerPattern);
  // A request pair can also match the static overload. Check its authored configuration here.
  const configuration =
    secondTypeArgument === undefined
      ? ""
      : " & (" +
        secondTypeArgument +
        ") & { [K in keyof (" +
        secondTypeArgument +
        ') as K extends keyof import("hesperia/routing").Route.StaticDeclaration ? never : K]-?: never }';

  if (explicitRouteTypeArgument) {
    const argument = `[${patternText}]`;
    const equality =
      scannerText === undefined
        ? "unknown"
        : `${argument} extends [${scannerText}] ? [${scannerText}] extends ${argument} ? unknown : never : never`;

    const tags =
      secondTypeArgument === undefined
        ? `{ readonly tags: ${patternText} }`
        : `{ readonly tags: ${patternText}; readonly load: ${secondTypeArgument} }`;
    const other =
      secondTypeArgument === undefined
        ? `${argument} extends [import("hesperia/routing").Route.Load] ? { readonly load: ${patternText} } : never`
        : "never";

    return (
      ` & (0 extends (1 & (${patternText})) ? never : ${argument} extends [never] ? never : ` +
      `${argument} extends [string] ? (${equality})${configuration} : ` +
      `${argument} extends [readonly string[]] ? ${tags} : ${other})`
    );
  }

  if (scannerText === undefined) return configuration;
  return (
    " & (0 extends (1 & (" +
    patternText +
    ")) ? never : [" +
    patternText +
    "] extends [" +
    scannerText +
    "] ? [" +
    scannerText +
    "] extends [" +
    patternText +
    "] ? unknown : never : never)" +
    configuration
  );
}

function routeLoaderConfigurationGuard(candidate: RouteLoaderCandidate, source: string): string {
  return candidate.patternSource === "authored" && candidate.pattern
    ? routePatternEqualityGuardText(
        source.slice(candidate.pattern.start, candidate.pattern.end),
        candidate.routePattern,
        candidate.explicitRouteTypeArgument,
        candidate.authoredConfigurationTypeArgumentSpan
          ? source.slice(
              candidate.authoredConfigurationTypeArgumentSpan.start,
              candidate.authoredConfigurationTypeArgumentSpan.end,
            )
          : undefined,
      )
    : "";
}

function routeLoaderArgumentText(argument: {
  readonly identifier: string;
  readonly routeMode: RouteCheckingModeV1;
  readonly usesAdmissionWitness: boolean;
}): string {
  const name = argument.identifier;

  if (!argument.usesAdmissionWitness || argument.routeMode !== "request") return name;

  return (
    name +
    ' as import("hesperia/internal/compiler-runtime").RenderedRouteArgument<typeof ' +
    name +
    ">"
  );
}

function routeLoaderTypeArgumentsText(
  typeArguments: Pick<
    NonNullable<RouteLoaderReplacementRange["routeLoaderTypeArguments"]>,
    | "identifier"
    | "patternText"
    | "declarationTypeName"
    | "staticLoadInputsType"
    | "staticInputsType"
    | "authoredRouteTypeArgumentsText"
  >,
): string {
  if (typeArguments.declarationTypeName !== "StaticDeclaration")
    return (
      typeArguments.authoredRouteTypeArgumentsText ??
      "<" + typeArguments.patternText + ", typeof " + typeArguments.identifier + ">"
    );

  const loadInputs = typeArguments.staticLoadInputsType;
  const entryInputs = typeArguments.staticInputsType;

  if (!loadInputs || !entryInputs) return "";

  return (
    "<" +
    typeArguments.patternText +
    ", " +
    loadInputs +
    ", " +
    staticEntriesContextType +
    ', import("hesperia/routing").Route.StaticLoad<' +
    loadInputs +
    ">, typeof " +
    typeArguments.identifier +
    ">"
  );
}

function routeMemberName(property: Syntax): string | undefined {
  if (
    (property.type !== "Property" &&
      property.type !== "ObjectProperty" &&
      property.type !== "ObjectMethod") ||
    property.computed === true
  )
    return undefined;

  const key = node(property.key);
  const name = key?.type === "Identifier" ? key.name : key?.value;

  return typeof name === "string" ? name : undefined;
}

function collectRouteLoaderCandidates(
  root: Syntax,
  source: string,
  comments: readonly Syntax[],
  options: Pick<
    CheckingViewOptions,
    "routeId" | "routePattern" | "routeMode" | "staticLoadInputsType" | "staticInputsType"
  >,
): RouteLoaderCandidate[] {
  if (options.routeMode === "skip") return [];

  const routeBindings = new Map<string, number[]>();
  const keyedElementBindings = new Set<string>();
  const body = nodes(root.body);

  for (const [statementIndex, statement] of body.entries()) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue;

    const moduleName = node(statement.source)?.value;

    if (moduleName !== "hesperia/routing" && moduleName !== "hesperia/runtime") continue;

    for (const specifier of nodes(statement.specifiers)) {
      if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue;

      const local = node(specifier.local);
      const imported = node(specifier.imported);
      const localName = typeof local?.name === "string" ? local.name : undefined;
      const importedName = typeof imported?.name === "string" ? imported.name : localName;

      if (importedName === "route" && localName && moduleName === "hesperia/routing") {
        const positions = routeBindings.get(localName) ?? [];

        positions.push(statementIndex);
        routeBindings.set(localName, positions);
      }

      if (importedName === "keyedElement" && localName && moduleName === "hesperia/runtime")
        keyedElementBindings.add(localName);
    }
  }

  if (routeBindings.size === 0) return [];

  const identifiers = new Set<string>();

  walk(root, (item) => {
    if (item.type === "Identifier" && typeof item.name === "string") identifiers.add(item.name);
  });

  const candidates: RouteLoaderCandidate[] = [];
  let identifierIndex = 0;

  for (const [statementIndex, statement] of body.entries()) {
    if (statement.type !== "ExportDefaultDeclaration") continue;

    const call = node(statement.declaration);
    const callee = node(call?.callee);

    if (call?.type !== "CallExpression" || callee?.type !== "Identifier") continue;
    if (typeof callee.name !== "string" || !routeBindings.get(callee.name)?.length) continue;

    const arguments_ = nodes(call.arguments);
    const configuration = arguments_.length === 1 ? arguments_[0] : undefined;
    const typeArguments = node(call.typeArguments);
    const patterns = nodes(typeArguments?.params);
    const pattern = patterns.length > 0 ? patterns[0] : undefined;

    if (!configuration || configuration.type !== "ObjectExpression") continue;

    const properties = nodes(configuration.properties);
    const members = properties.map(routeMemberName);
    const entriesDeclarations = properties.flatMap((property, index) =>
      members[index] === "entries" ? [{ start: property.start, end: property.end }] : [],
    );
    const entryDeclared = entriesDeclarations.length > 0;
    const routeMode = options.routeMode ?? "request";
    const authoredRouteTypeArgumentsText =
      routeMode === "request" && typeArguments && patterns.length === 2
        ? source.slice(typeArguments.start, typeArguments.end)
        : undefined;
    const authoredConfigurationTypeArgumentSpan =
      authoredRouteTypeArgumentsText && patterns[1]
        ? { start: patterns[1].start, end: patterns[1].end }
        : undefined;
    const supportedTypeArguments =
      !typeArguments ||
      (routeMode === "static"
        ? patterns.length === 1
        : patterns.length === 1 || patterns.length === 2);

    if (!supportedTypeArguments) continue;

    const useScannerPattern = options.routePattern !== undefined;
    const patternSource = useScannerPattern
      ? pattern
        ? ("authored" as const)
        : ("scanner" as const)
      : typeArguments
        ? pattern
          ? ("authored" as const)
          : undefined
        : ("factory-default" as const);

    if (!patternSource) continue;

    if (
      routeMode === "static" &&
      (!options.routeId ||
        !options.routePattern ||
        !options.staticLoadInputsType ||
        !options.staticInputsType)
    )
      continue;

    const explicitRouteTypeArgument =
      routeMode === "request" &&
      pattern !== undefined &&
      !(pattern.type === "TSLiteralType" && typeof node(pattern.literal)?.value === "string");

    // Without a scanned pattern or loader, TypeScript should select the authored tags overload.
    if (
      explicitRouteTypeArgument &&
      !useScannerPattern &&
      patterns.length === 1 &&
      members.includes("tags") &&
      !entryDeclared &&
      !members.some((name) => name === undefined || name === "load")
    )
      continue;

    const authoredPatternText = pattern && source.slice(pattern.start, pattern.end);
    const patternText =
      patternSource === "authored"
        ? explicitRouteTypeArgument
          ? "([" + authoredPatternText + "] extends [infer P extends string] ? P : string)"
          : authoredPatternText!
        : patternSource === "scanner"
          ? JSON.stringify(options.routePattern)
          : "string";
    const declarationTypeName = routeMode === "static" ? "StaticDeclaration" : "Declaration";

    let identifier = "__hesperia_checking_route_config_" + identifierIndex++;

    while (identifiers.has(identifier) || source.includes(identifier))
      identifier = "__hesperia_checking_route_config_" + identifierIndex++;

    identifiers.add(identifier);

    const routeIdentifier = String(callee.name);
    const usesAdmissionWitness = routeLoaderHasRenderedReturn(
      configuration,
      keyedElementBindings,
      root,
      call.start,
    );

    if (patternSource === "factory-default" && !usesAdmissionWitness && !entryDeclared) continue;

    const bindingStart = routeLoaderBindingStart(body, statementIndex, source, comments);
    const argumentRange: RouteLoaderReplacementRange = {
      start: configuration.start,
      end: configuration.end,
      routeLoaderConfigArgument: {
        identifier,
        routeIdentifier,
        patternText,
        ...(explicitRouteTypeArgument ? { explicitRouteTypeArgument: true } : {}),
        patternSource,
        declarationTypeName,
        routeMode,
        ...(options.routeId ? { routeId: options.routeId } : {}),
        ...(options.routePattern ? { routePattern: options.routePattern } : {}),
        ...(options.staticLoadInputsType
          ? { staticLoadInputsType: options.staticLoadInputsType }
          : {}),
        ...(options.staticInputsType ? { staticInputsType: options.staticInputsType } : {}),
        entriesDeclarations,
        ...(authoredRouteTypeArgumentsText ? { authoredRouteTypeArgumentsText } : {}),
        ...(pattern ? { patternStart: pattern.start, patternEnd: pattern.end } : {}),
        usesAdmissionWitness,
      },
    };

    candidates.push({
      statement,
      bindingStart,
      call,
      configuration,
      ...(typeArguments ? { typeArguments } : {}),
      ...(authoredRouteTypeArgumentsText ? { authoredRouteTypeArgumentsText } : {}),
      ...(authoredConfigurationTypeArgumentSpan ? { authoredConfigurationTypeArgumentSpan } : {}),
      ...(pattern ? { pattern } : {}),
      patternSource,
      patternText,
      ...(explicitRouteTypeArgument ? { explicitRouteTypeArgument: true } : {}),
      declarationTypeName,
      routeMode,
      ...(options.routeId ? { routeId: options.routeId } : {}),
      ...(options.routePattern ? { routePattern: options.routePattern } : {}),
      ...(options.staticLoadInputsType
        ? { staticLoadInputsType: options.staticLoadInputsType }
        : {}),
      ...(options.staticInputsType ? { staticInputsType: options.staticInputsType } : {}),
      entriesDeclarations,
      identifier,
      routeIdentifier,
      usesAdmissionWitness,
      argumentRange,
    });
  }

  return candidates.length === 1 ? candidates : [];
}

function routeLoaderHasRenderedReturn(
  configuration: Syntax,
  importedKeyedElementBindings: ReadonlySet<string>,
  root: Syntax,
  callStart: number,
): boolean {
  const properties = nodes(configuration.properties);
  const load = properties.find((property) => {
    if (property.type !== "Property" && property.type !== "ObjectProperty") return false;

    const key = node(property.key);
    const keyName = key?.type === "Identifier" ? key.name : key?.value;

    return keyName === "load";
  });
  const loadValue = node(load?.value);

  if (!loadValue) return false;

  const resolveLoader = (expression: Syntax, active: Set<string>): Syntax | undefined => {
    if (
      expression.type === "ArrowFunctionExpression" ||
      expression.type === "FunctionExpression" ||
      expression.type === "FunctionDeclaration"
    )
      return expression;

    if (expression.type !== "Identifier") return undefined;

    const name = String(expression.name);

    if (active.has(name)) return undefined;

    active.add(name);

    const matches: Syntax[] = [];

    for (const statement of nodes(root.body)) {
      if (statement.type === "FunctionDeclaration") {
        const declarationName = node(statement.id)?.name;

        if (declarationName === name && node(statement.body)) matches.push(statement);

        continue;
      }

      if (
        statement.type !== "VariableDeclaration" ||
        statement.kind !== "const" ||
        statement.start >= callStart
      )
        continue;

      for (const declaration of nodes(statement.declarations)) {
        const identifier = node(declaration.id);
        const initializer = node(declaration.init);

        if (identifier?.type === "Identifier" && identifier.name === name && initializer)
          matches.push(initializer);
      }
    }

    if (matches.length !== 1) return undefined;

    return resolveLoader(matches[0]!, active);
  };
  const loader = resolveLoader(loadValue, new Set());

  if (!loader) return false;

  const body = node(loader.body);

  if (!body) return false;

  const functions = new Set([
    "ArrowFunctionExpression",
    "FunctionExpression",
    "FunctionDeclaration",
  ]);
  const operationBindings = new Set<string>();
  const keyedElementBindings = new Set(importedKeyedElementBindings);
  const returned: Syntax[] = [];

  const containsOperation = (root: Syntax): boolean => {
    if (functions.has(root.type)) return false;

    let found = false;

    const visit = (current: Syntax, top = false): void => {
      if (found) return;
      if (!top && functions.has(current.type)) return;

      if (current.type === "JSXElement" || current.type === "JSXFragment") {
        found = true;
        return;
      }

      if (current.type === "CallExpression") {
        const callee = node(current.callee);

        if (callee?.type === "Identifier" && keyedElementBindings.has(String(callee.name))) {
          found = true;
          return;
        }
      }

      for (const child of descendants(current)) visit(child);
    };

    visit(root, true);

    return found;
  };

  const usesOperationBinding = (root: Syntax): boolean => {
    if (root.type === "Identifier") return operationBindings.has(String(root.name));
    if (functions.has(root.type)) return false;

    if (root.type === "Property" || root.type === "ObjectProperty") {
      const value = node(root.value);
      const key = node(root.key);

      if (value && value !== key) return usesOperationBinding(value);
      if (root.shorthand && key) return usesOperationBinding(key);
    }

    if (root.type === "MemberExpression") {
      const object = node(root.object);
      const property = node(root.property);

      return (
        !!object &&
        (usesOperationBinding(object) ||
          (root.computed === true && property !== null && usesOperationBinding(property)))
      );
    }

    return descendants(root).some((child) => usesOperationBinding(child));
  };

  const visitBody = (current: Syntax, top = false): void => {
    if (!top && functions.has(current.type)) return;

    if (current.type === "VariableDeclaration" && current.kind === "const") {
      for (const declaration of nodes(current.declarations)) {
        const id = node(declaration.id);
        const initializer = node(declaration.init);

        if (id?.type !== "Identifier" || !initializer) continue;

        if (initializer.type === "Identifier" && keyedElementBindings.has(String(initializer.name)))
          keyedElementBindings.add(String(id.name));

        if (containsOperation(initializer) || usesOperationBinding(initializer))
          operationBindings.add(String(id.name));
      }
    }

    if (current.type === "ReturnStatement") {
      const expression = node(current.argument);

      if (expression) returned.push(expression);
    }

    for (const child of descendants(current)) visitBody(child);
  };

  if (body.type === "BlockStatement") visitBody(body, true);
  else returned.push(body);

  return returned.some(
    (expression) => containsOperation(expression) || usesOperationBinding(expression),
  );
}

function sourceLineStarts(source: string): number[] {
  const starts = [0];

  for (let offset = 0; offset < source.length;) {
    const character = source[offset]!;
    const width =
      character === "\r" && source[offset + 1] === "\n"
        ? 2
        : character === "\r" ||
            character === "\n" ||
            character === "\u2028" ||
            character === "\u2029"
          ? 1
          : 0;

    offset += width || 1;

    if (width > 0) starts.push(offset);
  }

  return starts;
}

function collectRouteLoadDirectives(
  source: string,
  comments: readonly Syntax[],
  lineStarts: readonly number[],
): CheckingViewRouteLoadDirective[] {
  const directives: CheckingViewRouteLoadDirective[] = [];

  for (const comment of comments) {
    let directiveOffset = comment.start;

    if (comment.type === "Block") {
      for (let offset = comment.start; offset < comment.end;) {
        const character = source[offset]!;
        const width =
          character === "\r" && source[offset + 1] === "\n"
            ? 2
            : character === "\r" ||
                character === "\n" ||
                character === "\u2028" ||
                character === "\u2029"
              ? 1
              : 0;

        offset += width || 1;

        if (width > 0) directiveOffset = offset;
      }
    } else if (comment.type !== "Line") {
      continue;
    }

    let directiveIndex = directiveOffset;

    if (comment.type === "Line") {
      directiveIndex += 2;

      while (directiveIndex < comment.end && source[directiveIndex] === "/") directiveIndex++;
    } else {
      while (
        directiveIndex < comment.end &&
        (source[directiveIndex] === " " || source.charCodeAt(directiveIndex) === 9)
      )
        directiveIndex++;

      while (
        directiveIndex < comment.end &&
        (source[directiveIndex] === "/" || source[directiveIndex] === "*")
      )
        directiveIndex++;
    }

    while (
      directiveIndex < comment.end &&
      (source[directiveIndex] === " " || source.charCodeAt(directiveIndex) === 9)
    )
      directiveIndex++;

    if (source[directiveIndex] !== "@") continue;

    const directiveText = source.slice(directiveIndex + 1, comment.end);
    const kind = directiveText.startsWith("ts-expect-error")
      ? "expect-error"
      : directiveText.startsWith("ts-ignore")
        ? "ignore"
        : undefined;

    if (!kind) continue;
    let lineNumber = 0;

    while (lineNumber + 1 < lineStarts.length && lineStarts[lineNumber + 1]! <= directiveOffset)
      lineNumber++;

    directives.push(
      Object.freeze({
        kind,
        commentSpan: Object.freeze({ start: comment.start, end: comment.end }),
        lineNumber,
      }),
    );
  }

  return directives.sort(
    (left, right) =>
      left.lineNumber - right.lineNumber || left.commentSpan.start - right.commentSpan.start,
  );
}

function sourceLineBreak(
  source: string,
  start: number,
): { start: number; end: number } | undefined {
  for (let offset = start; offset < source.length; offset++) {
    const character = source[offset]!;

    if (character === "\r" && source[offset + 1] === "\n")
      return { start: offset, end: offset + 2 };

    if (
      character === "\r" ||
      character === "\n" ||
      character === "\u2028" ||
      character === "\u2029"
    )
      return { start: offset, end: offset + 1 };
  }

  return undefined;
}

function routeLoaderBindingStart(
  body: readonly Syntax[],
  statementIndex: number,
  source: string,
  comments: readonly Syntax[],
): number {
  const previous = body[statementIndex - 1];

  if (previous) return previous.end;

  let insertion = source.charCodeAt(0) === 0xfeff ? 1 : 0;

  if (source.startsWith("#!", insertion)) {
    const shebangBreak = sourceLineBreak(source, insertion);

    insertion = shebangBreak?.end ?? source.length;
  }

  const prefixEnd = insertion;

  const leadingComments: Syntax[] = [];

  for (const comment of [...comments].sort((left, right) => left.start - right.start)) {
    if (comment.start < insertion) continue;
    if (source.slice(insertion, comment.start).trim() !== "") break;

    leadingComments.push(comment);
    insertion = comment.end;
  }

  const fileHeader = leadingComments
    .filter((comment) => /(?:^|\s)@ts-(?:check|nocheck)\b/.test(String(comment.value ?? "")))
    .at(-1);

  if (!fileHeader) return prefixEnd;

  const lineBreak = sourceLineBreak(source, fileHeader.end);

  return !lineBreak || source.slice(fileHeader.end, lineBreak.start).trim() !== ""
    ? fileHeader.end
    : lineBreak.end;
}
function importSourceRanges(
  root: Syntax,
  replacements: Readonly<Record<string, string>>,
): readonly CheckingReplacementRange[] {
  const ranges: CheckingReplacementRange[] = [];

  walk(root, (item) => {
    if (
      item.type !== "ImportDeclaration" &&
      item.type !== "ExportNamedDeclaration" &&
      item.type !== "ExportAllDeclaration" &&
      item.type !== "ImportExpression"
    )
      return;

    const source = node(item.source);
    const value = source?.value;

    if (
      !source ||
      typeof value !== "string" ||
      !Object.prototype.hasOwnProperty.call(replacements, value)
    )
      return;

    ranges.push({ start: source.start, end: source.end, replacement: replacements[value] });
  });

  return ranges;
}

function directEvalMayWrite(item: Syntax): boolean {
  if (item.type !== "CallExpression" || item.optional === true) return false;

  let callee = node(item.callee);

  // Parentheses and erased TypeScript wrappers preserve a direct eval call.
  while (
    callee &&
    (callee.type === "ParenthesizedExpression" ||
      callee.type === "TSAsExpression" ||
      callee.type === "TSSatisfiesExpression" ||
      callee.type === "TSNonNullExpression" ||
      callee.type === "TSTypeAssertion" ||
      callee.type === "TSInstantiationExpression")
  )
    callee = node(callee.expression);

  if (callee?.type !== "Identifier" || callee.name !== "eval") return false;

  const [argument] = nodes(item.arguments);

  if (!argument) return false;
  if (argument.type !== "Literal") return true;
  if (typeof argument.value !== "string") return false;

  const { program, errors } = parseSync("page-eval.js", argument.value, { sourceType: "script" });

  return (
    errors.length !== 0 ||
    program.body.some(
      (statement) =>
        statement.type !== "EmptyStatement" &&
        (statement.type !== "ExpressionStatement" || statement.expression.type !== "Literal"),
    )
  );
}

function runtimeParameters(parameters: readonly Syntax[]): readonly Syntax[] {
  const first = parameters[0];

  return first?.type === "Identifier" && first.name === "this" ? parameters.slice(1) : parameters;
}

function defaultComponentParameterType(root: Syntax): Syntax | undefined {
  const body = nodes(root.body);
  const defaults: Syntax[] = [];

  for (const statement of body) {
    if (statement.type === "ExportDefaultDeclaration") {
      const declaration = node(statement.declaration);

      if (declaration) defaults.push(declaration);
    } else if (
      statement.type === "ExportNamedDeclaration" &&
      !node(statement.source) &&
      statement.exportKind !== "type"
    ) {
      for (const specifier of nodes(statement.specifiers)) {
        const exported = node(specifier.exported);
        const local = node(specifier.local);

        if (
          specifier.exportKind !== "type" &&
          (exported?.name ?? exported?.value) === "default" &&
          local?.type === "Identifier"
        )
          defaults.push(local);
      }
    }
  }

  if (defaults.length !== 1) return undefined;

  const selectedBindings = new Set<string>();
  let mutableDefaultBinding: string | undefined;
  const unwrap = (expression: Syntax): Syntax => {
    let current = expression;

    while (current.type === "ParenthesizedExpression" || current.type === "TSSatisfiesExpression") {
      const nested = node(current.expression);

      if (!nested) break;
      current = nested;
    }

    return current;
  };

  const functionKinds = new Set([
    "FunctionDeclaration",
    "FunctionExpression",
    "ArrowFunctionExpression",
  ]);
  const functionParameterType = (expression: Syntax): Syntax | undefined => {
    const current = unwrap(expression);

    if (!functionKinds.has(current.type)) return undefined;
    if (nodes(node(current.typeParameters)?.params).length > 0) return undefined;

    const parameters = runtimeParameters(nodes(current.params));

    if (parameters.length !== 1 || parameters[0]?.rest === true) return undefined;

    const annotation = node(parameters[0]?.typeAnnotation);
    const type = node(annotation?.typeAnnotation);

    return type ?? undefined;
  };

  const resolveBinding = (name: string, active: Set<string>): Syntax | undefined => {
    if (active.has(name)) return undefined;
    active.add(name);
    selectedBindings.add(name);

    const matches: Syntax[] = [];

    for (const statement of body) {
      const local =
        statement.type === "ExportNamedDeclaration" ? node(statement.declaration) : statement;

      if (!local) continue;

      if (local.type === "FunctionDeclaration") {
        if (node(local.id)?.name === name) matches.push(local);
        continue;
      }

      if (local.type !== "VariableDeclaration" || local.kind !== "const") continue;

      for (const declaration of nodes(local.declarations))
        if (node(declaration.id)?.name === name && node(declaration.init))
          matches.push(node(declaration.init)!);
    }

    if (matches.length !== 1) return undefined;

    const match = unwrap(matches[0]!);

    if (match.type === "Identifier" && typeof match.name === "string")
      return resolveBinding(match.name, active);

    if (match.type === "FunctionDeclaration") mutableDefaultBinding = name;

    return match;
  };

  const declaration = defaults[0]!;

  if (declaration.type === "FunctionDeclaration") {
    const name = node(declaration.id)?.name;

    if (typeof name === "string") {
      selectedBindings.add(name);
      mutableDefaultBinding = name;
    }
  }

  const selected =
    declaration.type === "Identifier" && typeof declaration.name === "string"
      ? resolveBinding(declaration.name, new Set())
      : declaration;
  const parameterType = selected ? functionParameterType(selected) : undefined;

  if (!parameterType) return undefined;

  const lexicalDeclarationIncludes = (item: Syntax | null, name: string): boolean =>
    item?.type === "VariableDeclaration" &&
    (item.kind === "let" || item.kind === "const") &&
    bindingPatternIncludes(item, name);

  const assigned = (item: Syntax, name: string): boolean => {
    if (
      (item.type === "BlockStatement" &&
        nodes(item.body).some((statement) => lexicalDeclarationIncludes(statement, name))) ||
      (item.type === "ForStatement" && lexicalDeclarationIncludes(node(item.init), name)) ||
      ((item.type === "ForInStatement" || item.type === "ForOfStatement") &&
        lexicalDeclarationIncludes(node(item.left), name))
    )
      return false;

    if (
      (name === mutableDefaultBinding && directEvalMayWrite(item)) ||
      (item.type === "AssignmentExpression" && bindingPatternIncludes(node(item.left), name)) ||
      (item.type === "UpdateExpression" && bindingPatternIncludes(node(item.argument), name)) ||
      ((item.type === "ForInStatement" || item.type === "ForOfStatement") &&
        bindingPatternIncludes(node(item.left), name))
    )
      return true;

    // Keep inspecting the parameter syntax and expressions evaluated inside assignment targets.
    const shadowedBody =
      (functionKinds.has(item.type) &&
        nodes(item.params).some((parameter) => bindingPatternIncludes(parameter, name))) ||
      (item.type === "CatchClause" && bindingPatternIncludes(node(item.param), name))
        ? node(item.body)
        : null;

    return descendants(item).some((child) => child !== shadowedBody && assigned(child, name));
  };

  for (const name of selectedBindings) if (assigned(root, name)) return undefined;

  return parameterType;
}

function bindingPatternIncludes(pattern: Syntax | null, name: string): boolean {
  switch (pattern?.type) {
    case "Identifier":
      return pattern.name === name;
    case "VariableDeclaration":
      return (
        pattern.declare !== true &&
        nodes(pattern.declarations).some((declaration) =>
          bindingPatternIncludes(node(declaration.id), name),
        )
      );
    case "AssignmentPattern":
      return bindingPatternIncludes(node(pattern.left), name);
    case "RestElement":
      return bindingPatternIncludes(node(pattern.argument), name);
    case "ArrayPattern":
      return nodes(pattern.elements).some((element) => bindingPatternIncludes(element, name));
    case "ObjectPattern":
      return nodes(pattern.properties).some((property) =>
        bindingPatternIncludes(
          property.type === "Property" ? node(property.value) : property,
          name,
        ),
      );
    case "TSParameterProperty":
      return bindingPatternIncludes(node(pattern.parameter), name);
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSNonNullExpression":
    case "TSSatisfiesExpression":
    case "TSTypeAssertion":
      return bindingPatternIncludes(node(pattern.expression), name);
    default:
      return false;
  }
}

function pageLoaderParameterStarts(
  root: Syntax,
  selected: CheckingViewOptions["pageLoaderParameter"],
  ranges: readonly RouteLoaderReplacementRange[],
): ReadonlySet<number> {
  const starts = new Set<number>();

  if (!selected || !ranges.some((range) => range.parameterStart === selected.start)) return starts;

  starts.add(selected.start);
  if (!selected.declarationName) return starts;

  for (const statement of nodes(root.body)) {
    const declaration =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? node(statement.declaration)
        : statement;

    if (
      declaration?.type !== "TSDeclareFunction" ||
      declaration.declare === true ||
      node(declaration.id)?.name !== selected.declarationName
    )
      continue;

    const props = runtimeParameters(nodes(declaration.params))[0];

    if (props) starts.add(props.start);
  }

  return starts;
}

function parameterTypeRanges(
  root: Syntax,
  resolvedPage: boolean,
): readonly RouteLoaderReplacementRange[] {
  const ranges: RouteLoaderReplacementRange[] = [];

  walk(root, (item) => {
    const parameters = (item as Syntax & { readonly params?: readonly Syntax[] }).params;

    if (!parameters) return;

    const runtime = runtimeParameters(parameters);
    const eligible =
      resolvedPage &&
      (item.type === "TSDeclareFunction" ||
        ((item.type === "FunctionDeclaration" ||
          item.type === "FunctionExpression" ||
          item.type === "ArrowFunctionExpression") &&
          runtime.length === 1 &&
          runtime[0]?.type !== "RestElement" &&
          !nodes(node(item.typeParameters)?.params).length));

    for (const parameter of runtime) {
      const typed = parameter.type === "AssignmentPattern" ? node(parameter.left) : parameter;
      const annotation = node(typed?.typeAnnotation);
      const type = node(annotation?.typeAnnotation);

      if (type && typed) {
        ranges.push({
          start: type.start,
          end: type.end,
          ...(eligible && parameter === runtime[0] ? { parameterStart: typed.start } : {}),
        });
      }
    }
  });

  return ranges.sort((a, b) => a.start - b.start || b.end - a.end);
}

function resolveNativeHandlerRanges(
  root: Syntax,
  source: string,
  contexts: readonly NativeEventHandlerContext[],
): readonly { start: number; end: number; tag: string; namespace: string; eventName: string }[] {
  const openings: { readonly tag: string; readonly attributes: readonly Syntax[] }[] = [];
  const allFunctions: Syntax[] = [];

  walk(root, (item) => {
    if (item.type === "ArrowFunctionExpression" || item.type === "FunctionExpression")
      allFunctions.push(item);

    if (item.type !== "JSXOpeningElement") return;

    const name = node(item.name);

    if (!name) return;

    openings.push({ tag: source.slice(name.start, name.end), attributes: nodes(item.attributes) });
  });

  const distance = (
    left: { start: number; end: number },
    right: { start: number; end: number },
  ): number => Math.abs(left.start - right.start) + Math.abs(left.end - right.end);

  const resolved: {
    start: number;
    end: number;
    tag: string;
    namespace: string;
    eventName: string;
  }[] = [];

  for (const context of contexts) {
    const attributes = openings
      .filter((opening) => opening.tag === context.tag)
      .flatMap((opening) =>
        opening.attributes
          .filter((attribute) => {
            const name = node(attribute.name);

            return (
              name !== null && source.slice(name.start, name.end) === `on:${context.eventName}`
            );
          })
          .map((attribute) => ({ attribute, opening })),
      )
      .sort(
        (left, right) =>
          distance(left.attribute, context.attributeSpan) -
          distance(right.attribute, context.attributeSpan),
      );
    const selected = attributes[0]?.attribute;
    const value = node(selected?.value);
    const expression = value?.type === "JSXExpressionContainer" ? node(value.expression) : null;

    if (!expression) continue;

    const functions: Syntax[] = [];

    walk(expression, (item) => {
      if (item.type === "ArrowFunctionExpression" || item.type === "FunctionExpression")
        functions.push(item);
    });

    functions.sort((left, right) => distance(left, context.span) - distance(right, context.span));

    const handler =
      functions[0] ??
      allFunctions.find(
        (item) => item.start === context.span.start && Math.abs(item.end - context.span.end) <= 2,
      );

    if (!handler) continue;

    resolved.push({
      start: handler.start,
      end: handler.end,
      tag: context.tag,
      namespace: context.namespace,
      eventName: context.eventName,
    });
  }

  return resolved;
}

function node(value: unknown): Syntax | null {
  return typeof value === "object" && value !== null && "type" in value ? (value as Syntax) : null;
}

function nodes(value: unknown): Syntax[] {
  return Array.isArray(value) ? value.flatMap((item) => node(item) ?? []) : [];
}

function descendants(value: Syntax): Syntax[] {
  return Object.values(value).flatMap((item) =>
    Array.isArray(item) ? nodes(item) : (node(item) ?? []),
  );
}

function walk(value: Syntax, visit: (item: Syntax) => void): void {
  visit(value);

  for (const child of descendants(value)) walk(child, visit);
}
