import type { Accessor } from "../client.ts";
import type { Route } from "../routing/index.ts";
import type { ReadonlyQueryParams } from "../routing/query.ts";
import type { ComponentProps } from "./components.ts";

declare const pagePropsType: unique symbol;
declare const pagePatternType: unique symbol;
declare const pageRouteContextType: unique symbol;
declare const staticPagePropsType: unique symbol;
declare const staticPageRouteContextType: unique symbol;

/** Query declarations accepted by a page. Values remain native URL strings. */
export type PageQuerySchema = { readonly [name: string]: string | undefined };

/** Route values supplied by the filesystem router. */
export type PageRouteParams = {
  readonly [name: string]: string | readonly string[] | undefined;
};

/**
 * Results from successful ordinary loaders, keyed by canonical leading-slash route-node ID.
 * A present key with undefined is a completed result; a missing key has no completed loader value.
 */
export type PageRouteData = Readonly<Record<string, unknown>>;

/** Type-only descriptor emitted for a generated route context. */
export interface PageRouteContext<
  Params extends PageRouteParams,
  Data extends PageRouteData,
  ScannerPattern extends string = string,
  Availability extends "complete" | "partial" = "complete",
> {
  readonly [pageRouteContextType]: {
    readonly params: Params;
    readonly routeData: Data;
    readonly pattern: ScannerPattern;
    readonly patternInvariant: (pattern: ScannerPattern) => ScannerPattern;
    readonly availability: Availability;
  };
}

/**
 * Type-only route facts applied to StaticPage.Props by the compiler checker.
 * @internal
 * @typeParam Params - Scanner-selected route parameters.
 * @typeParam Inputs - Captured route-entry input type.
 * @typeParam Data - Successful own and ancestor loader results.
 * @typeParam ScannerPattern - Exact filesystem route pattern selected by the scanner.
 * @typeParam EntryState - Whether this route declares entries, has a proven implicit row, or is unproved.
 */
export interface StaticPageRouteContext<
  Params extends PageRouteParams,
  Inputs extends Route.StaticInputs,
  Data extends PageRouteData,
  ScannerPattern extends string = string,
  EntryState extends "declared" | "absent" | "unproved" = "unproved",
> {
  /** Private carrier used only in the generated checking view. */
  readonly [staticPageRouteContextType]: {
    /** Exact scanner-selected route pattern for this page. */
    readonly pattern: ScannerPattern;
    /** Own route-entry declaration state used for zero-dimension validation. */
    readonly entryState: EntryState;
    /** Exact params supplied by the selected route match. */
    readonly params: Params;
    /** Inputs retained from the selected route's checked entries program. */
    readonly inputs: Inputs;
    /** Successful loader results from this route and its ancestors. */
    readonly routeData: Data;
  };
}

/** Internal brand retaining the author's page input for compiler analysis. */
export type PagePropsBrand<P> = { readonly [pagePropsType]?: P };

/** @internal Inputs supplied by a composition after removing framework-owned Page fields. */
export type PageCompositionCallerInput<P> = Omit<
  P,
  "queryParams" | "routeData" | typeof pagePatternType
>;

type QueryNames<P> = P extends { readonly queryParams: infer Q } ? keyof Q & string : never;

type PageInput<P> = {
  readonly queryParams: P extends { readonly queryParams: infer Q }
    ? { readonly [K in keyof Q]: string | undefined }
    : PageQuerySchema;
};

type ExplicitPagePatternInput<Pattern extends string, Query extends PageQuerySchema> = {
  readonly queryParams: Query;
  readonly [pagePatternType]: Pattern;
};

type PageRouteParamsFrom<Context> =
  Context extends PageRouteContext<
    infer Params,
    PageRouteData,
    infer _ScannerPattern,
    infer _Availability
  >
    ? Params
    : Context extends PageRouteParams
      ? Context
      : {};

type PageRouteDataFrom<Context> =
  Context extends PageRouteContext<
    PageRouteParams,
    infer Data,
    infer _ScannerPattern,
    infer _Availability
  >
    ? Data
    : {};

type PageRouteAvailabilityFrom<Context> =
  Context extends PageRouteContext<
    PageRouteParams,
    PageRouteData,
    infer _ScannerPattern,
    infer Availability
  >
    ? Availability
    : "complete";

type PageRouteContextConstraint<T> = typeof pagePropsType extends keyof T
  ? T extends PagePropsBrand<infer P>
    ? P extends { readonly [pagePatternType]: infer Pattern extends string }
      ? PageRouteContext<PageRouteParams, PageRouteData, Pattern, "complete" | "partial">
      : unknown
    : unknown
  : unknown;

type AvailableRouteDataKeys<Data extends PageRouteData> = Extract<
  {
    [RouteId in keyof Data]-?: [Data[RouteId]] extends [never] ? never : RouteId;
  }[keyof Data],
  string
>;

type PageRouteDataProps<
  Data extends PageRouteData,
  Availability extends "complete" | "partial" = "complete",
> =
  AvailableRouteDataKeys<Data> extends never
    ? {}
    : {
        readonly routeData: Readonly<
          Availability extends "partial"
            ? {
                readonly [RouteId in AvailableRouteDataKeys<Data>]?: Accessor<Data[RouteId]>;
              }
            : {
                readonly [RouteId in AvailableRouteDataKeys<Data>]: Accessor<Data[RouteId]>;
              }
        >;
      };

/**
 * Map an authored page input to its body-facing values.
 *
 * Route parameters stay plain immutable values. The query view remains a
 * reactive accessor. Route data includes own and ancestor loader results; error
 * contexts keep each slot optional until that route’s loader succeeds. A present
 * accessor can return undefined. Ordinary authored properties use Component.Props.
 */
export type PageProps<
  P extends PageInput<P> = {
    readonly queryParams: PageQuerySchema;
  },
  R extends PageRouteParams = P extends ExplicitPagePatternInput<infer Pattern, PageQuerySchema>
    ? Route.StaticEntryRow<Pattern>["params"]
    : {},
  Data extends PageRouteData = {},
  Availability extends "complete" | "partial" = "complete",
> = {
  readonly params: Readonly<R>;
} & {
  readonly queryParams: Accessor<ReadonlyQueryParams<QueryNames<P>>>;
} & PageRouteDataProps<Data, Availability> &
  ComponentProps<
    Omit<
      P,
      | "queryParams"
      | typeof pagePatternType
      | (AvailableRouteDataKeys<Data> extends never ? never : "routeData")
    >
  > &
  PagePropsBrand<P>;

/**
 * Internal brand retaining a static page's route-pattern and input contract.
 * @internal
 * @typeParam Pattern - Authored filesystem route pattern.
 * @typeParam Inputs - Authored input contract checked against selected entries.
 */
export type StaticPagePropsBrand<Pattern extends string, Inputs extends Route.StaticInputs> = {
  readonly [staticPagePropsType]?: {
    /** Authored scanner route pattern. */
    readonly pattern: Pattern;
    /** Authored input contract checked against the selected entries rows. */
    readonly inputs: Inputs;
  };
};

/**
 * Body-facing plain values for one compiler-selected static page route.
 * @internal
 * @typeParam Pattern - Filesystem route pattern.
 * @typeParam Inputs - Authored input contract compatible with every selected entry.
 * @typeParam R - Scanner-derived route parameters applied by the checking view.
 * @typeParam Data - Successful own and ancestor loader results.
 */
export type StaticPageProps<
  Pattern extends string,
  Inputs extends Route.StaticInputs,
  R extends PageRouteParams | Route.StaticEntryRow<Pattern, Inputs>["params"] =
    Route.StaticEntryRow<Pattern, Inputs>["params"],
  Data extends PageRouteData = {},
> = {
  /** Plain readonly values matched from the selected route pattern. */
  readonly params: Readonly<R>;
  /** Resolved readonly inputs; this is not the reactive query accessor. */
  readonly inputs: Readonly<Inputs>;
} & PageRouteDataProps<Data> &
  StaticPagePropsBrand<Pattern, Inputs>;

type StaticInputsHaveKeys<Inputs> = [Inputs] extends [never]
  ? false
  : Inputs extends unknown
    ? keyof Inputs extends never
      ? false
      : true
    : never;

type StaticPagePatternMatches<Pattern extends string, ScannerPattern extends string> = [
  Pattern,
] extends [ScannerPattern]
  ? [ScannerPattern] extends [Pattern]
    ? true
    : false
  : false;

/**
 * Apply scanner-selected params, entry compatibility, and loader results to a trusted static page brand.
 * @internal
 * @typeParam T - Authored StaticPage.Props type.
 * @typeParam Context - Generated context for the selected SSG route.
 */
export type AtStaticPageRoute<T, Context> = typeof staticPagePropsType extends keyof T
  ? T extends StaticPagePropsBrand<infer Pattern, infer Inputs>
    ? Context extends StaticPageRouteContext<
        infer Params,
        infer CapturedInputs,
        infer Data,
        infer ScannerPattern,
        infer EntryState
      >
      ? StaticPagePatternMatches<Pattern, ScannerPattern> extends true
        ? [EntryState] extends [never]
          ? never
          : [EntryState] extends ["declared"]
            ? [CapturedInputs] extends [Inputs]
              ? StaticPageProps<Pattern, Inputs, Params, Data>
              : never
            : [EntryState] extends ["absent"]
              ? [StaticInputsHaveKeys<Inputs>] extends [false]
                ? [CapturedInputs] extends [Inputs]
                  ? StaticPageProps<Pattern, Inputs, Params, Data>
                  : never
                : never
              : never
        : never
      : never
    : T
  : T;

/** Apply a generated route context only to a trusted PageProps brand. */
export type AtPageRoute<
  T,
  Context extends PageRouteContextConstraint<T> = PageRouteContextConstraint<T>,
> = typeof pagePropsType extends keyof T
  ? T extends PagePropsBrand<infer P>
    ? P extends PageInput<P>
      ? PageProps<
          P,
          PageRouteParamsFrom<Context>,
          PageRouteDataFrom<Context>,
          PageRouteAvailabilityFrom<Context>
        >
      : T
    : T
  : T;

/** Types for authored page declarations. */
export namespace Page {
  /**
   * Declare page query inputs and let Hesperia infer the route pattern from the file.
   * Use `Page.Props<"/users/[id]", { tab?: string }>` to declare the pattern. The
   * compiler checks an explicit pattern against the scanner-selected route.
   *
   * `params` contains plain immutable values for this page lifetime. `queryParams`
   * is a reactive accessor whose get/getAll/has methods accept the declared keys.
   * Route data maps this route and its ancestors to accessors for successful
   * loader results. Error views keep unavailable slots optional; a present accessor
   * may return undefined. Query declarations do not validate the URL, and get still
   * returns null for an absent key. Other props follow Component.Props.
   * Per-file route inference requires Hesperia's checker/editor.
   * @typeParam P - Inferred Page inputs or an explicit filesystem route pattern.
   * @typeParam Query - Native query names used by the explicit route form.
   */
  export type Props<
    P extends string | PageInput<P> = { readonly queryParams: PageQuerySchema },
    Query extends PageQuerySchema = PageQuerySchema,
  > = P extends string
    ? PageProps<ExplicitPagePatternInput<P, Query>>
    : P extends PageInput<P>
      ? PageProps<P>
      : never;
}

/** Types for authored static page declarations. */
export namespace StaticPage {
  /**
   * Declare the scanner-selected route pattern and readonly inputs for a static page.
   *
   * `params` are plain immutable route values, `inputs` are resolved generation values, and
   * `routeData` contains the page and its matched ancestors' loader results. This type exposes
   * neither a request nor the live reactive query accessor.
   *
   * @typeParam Pattern - Filesystem route pattern used to type path parameters.
   * @typeParam Inputs - Readonly input contract for generated and on-demand instances.
   */
  export type Props<Pattern extends string, Inputs extends Route.StaticInputs> = StaticPageProps<
    Pattern,
    Inputs
  >;
}
