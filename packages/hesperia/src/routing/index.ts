export { Router, redirect, registerDeparture } from "./navigation.ts";
export type {
  RouteGuard,
  DepartureCheck,
  NavigationContext,
  RouteInputs,
  PreparedRoute,
  PreparedRouteInstallOptions,
  RouteCandidate,
  NavigationOptions,
  NavigationResult,
  RouterOptions,
  Redirect,
} from "./navigation.ts";
export { matchRoute, matchNotFound, compareRoutes } from "./manifest.ts";
export type {
  RouteManifest,
  RouteNode,
  RouteFiles,
  RouteSegment,
  RouteMatch,
  RouteParams,
} from "./manifest.ts";
export type { ReadonlyQueryParams } from "./query.ts";
export type {
  RouteTable,
  RouteTableFiles,
  RouteTableGuardModule,
  RouteTableModule,
  RouteTableNode,
} from "./route-table.ts";

type SegmentParams<S extends string> = S extends `[...${infer K}]`
  ? { [P in K]: readonly string[] }
  : S extends `[[...${infer K}]]`
    ? { [P in K]?: readonly string[] }
    : S extends `[[${infer K}]]`
      ? { [P in K]?: string }
      : S extends `[${infer K}]`
        ? { [P in K]: string }
        : {};

type PatternParams<S extends string> = string extends S
  ? import("./manifest.ts").RouteParams
  : S extends `${infer H}/${infer T}`
    ? SegmentParams<H> & PatternParams<T>
    : SegmentParams<S>;

/**
 * Declare a tagged route and retain its loader result for checking.
 * @typeParam Tags The authored literal tags.
 * @typeParam Loader The request loader.
 * @param configuration The authored route declaration.
 * @returns The same configuration with readonly tags and the original loader type.
 */
export function route<const Tags extends readonly string[], Loader extends Route.Load>(
  configuration: Route.Declaration & { readonly tags: Tags; readonly load: Loader },
): Omit<Route.Declaration, "tags" | "load"> & {
  readonly tags: Readonly<Tags>;
  readonly load: Loader;
};
/**
 * Declare a route with readonly literal tag types for compiler inspection.
 * Server members are not included in the browser manifest.
 * @typeParam Tags The authored literal tags.
 * @param configuration The authored route declaration.
 * @returns The same configuration object with readonly tag types.
 */
export function route<const Tags extends readonly string[]>(
  configuration: Route.Declaration & { readonly tags: Tags },
): Route.Declaration & { readonly tags: Readonly<Tags> };
/**
 * Declare a route and retain its loader result for checking.
 * @typeParam Loader The request loader.
 * @param configuration The authored route declaration.
 * @returns The same configuration with the original loader type.
 */
export function route<Loader extends Route.Load>(
  configuration: Route.Declaration & { readonly load: Loader },
): Omit<Route.Declaration, "load"> & { readonly load: Loader };
/**
 * Declare a route with an explicit path pattern for its guard parameters.
 * @typeParam Pattern Route path pattern.
 * @param configuration The authored route declaration.
 * @returns The same configuration object.
 */
export function route<Pattern extends string = string>(
  configuration: Route.Declaration<Pattern>,
): Route.Declaration<Pattern>;
/** @internal Retain the checked configuration for a literal explicit route pattern. */
export function route<Pattern extends string, Configuration extends Route.Declaration<Pattern>>(
  configuration: Route.Declaration<Pattern> &
    Configuration &
    Record<Exclude<keyof Configuration, keyof Route.Declaration<Pattern>>, never>,
): Omit<Route.Declaration<Pattern>, "load"> &
  (Configuration extends { readonly load: infer Loader extends Route.Load }
    ? { readonly load: Loader }
    : { readonly load?: Route.Load });
export function route(configuration: object): object {
  return configuration;
}

/** Types associated with a route declaration. */
export namespace Route {
  /** An authored requirement on a route rendering capability. */
  export type RenderConstraint = "required" | "optional" | "forbidden";

  /** Partial rendering constraints inherited by descendant routes. */
  export interface RenderPolicy {
    /** Browser rendering capability. */
    readonly clientRender?: RenderConstraint;
    /** Request-time rendering capability. */
    readonly ssr?: RenderConstraint;
    /** Progressive response delivery capability. */
    readonly stream?: RenderConstraint;
    /** Static generation capability. */
    readonly ssg?: RenderConstraint;
    /** Browser adoption of server or static output. */
    readonly hydration?: RenderConstraint;
  }

  /** Original request and selected match shared by each root-to-leaf server loader call. */
  export interface LoadContext {
    /** Original request shared with every matched loader. */
    readonly request: Request;
    /** Canonical mount path selected for this request. */
    readonly canonicalMount: string;
    /** Identifier of the matched page. */
    readonly routeId: string;
    /** Immutable parameters from the selected match. */
    readonly params: Readonly<Record<string, string | readonly string[] | undefined>>;
    /** Original query search string. */
    readonly querySearch: string;
  }

  /** Request-time loader for one matched route. */
  export type Load = (context: LoadContext) => unknown;

  /** Referenced client guard; the compiler validates path parameter names against the route pattern. */
  export type Guard<Pattern extends string = string> = (
    context: Omit<import("./navigation.ts").NavigationContext, "params"> & {
      readonly params: Readonly<PatternParams<Pattern>>;
    },
  ) =>
    | boolean
    | import("./navigation.ts").Redirect
    | PromiseLike<boolean | import("./navigation.ts").Redirect>;

  /** Statically inspected declaration; request-time loader execution remains a separate target. */
  export interface Declaration<Pattern extends string = string> {
    /** Literal rendering constraints inherited by descendant routes. */
    readonly render?: RenderPolicy;
    /** Identifier reference to a separately client-eligible guard binding. */
    readonly guard?: Guard<Pattern>;
    /** Server-only request loader, preserved for compiler target diagnostics rather than browser execution. */
    readonly load?: Load;
    /** Literal response policy inspected by the compiler. */
    readonly headers?: Readonly<Record<string, string>>;
    /** Literal tag declarations inspected by the compiler; generation does not yet publish them. */
    readonly tags?: readonly string[];
  }
}
