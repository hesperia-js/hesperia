import type { RenderedRouteArgument } from "../runtime/compiler-runtime.ts";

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

declare const staticLoadValue: unique symbol;

// Object spread copies public keys in the inferred type, but cannot copy an invocation's identity.
declare class StaticLoadIdentity {
  private readonly invocation: never;
}

type CheckedStaticRouteConfiguration<
  Configuration,
  LoadInputs extends Route.StaticInputs,
> = "load" extends keyof Configuration
  ? Configuration extends { readonly load?: infer Loader }
    ? [NonNullable<Loader>] extends [never]
      ? unknown
      : [NonNullable<Loader>] extends [Route.StaticLoad<LoadInputs>]
        ? [
            Awaited<ReturnType<Extract<NonNullable<Loader>, Route.StaticLoad<LoadInputs>>>>,
          ] extends [never]
          ? unknown
          : [
                Route.StaticLoadValue<
                  ReturnType<Extract<NonNullable<Loader>, Route.StaticLoad<LoadInputs>>>
                >,
              ] extends [never]
            ? never
            : unknown
        : never
    : never
  : unknown;

// Keep both request and static fields available before the compiler selects a mode.
type CheckedRouteKeys<Configuration> = Record<
  Exclude<keyof Configuration, keyof Route.StaticDeclaration>,
  never
>;

// An omitted loader must stay absent for the generated Page route-data helpers.
type RouteConfigurationWithReadonlyTags<Configuration, Declaration> = Omit<
  Declaration,
  keyof Configuration | "load"
> &
  ("load" extends keyof Configuration ? unknown : { readonly load?: never }) &
  Omit<Configuration, "tags"> &
  Readonly<{
    [Key in keyof Configuration as Key extends "tags" ? Key : never]: Readonly<Configuration[Key]>;
  }>;

/** Typed route declaration inspected by the compiler; its server members never enter the browser manifest.
 * @typeParam Pattern - Scanner route pattern for the declaration.
 * @typeParam Configuration - Authored request-mode route members.
 * @param configuration The authored route members checked for request-time execution.
 * @returns The same route configuration object.
 */
export function route<
  Pattern extends string = string,
  const Configuration extends Route.Declaration<Pattern> = Route.Declaration<Pattern>,
>(
  configuration: Configuration &
    CheckedRouteKeys<NoInfer<Configuration>> &
    (
      | CheckedRouteConfiguration<NoInfer<Configuration>>
      | RenderedRouteArgument<NoInfer<Configuration>>
    ),
): RouteConfigurationWithReadonlyTags<Configuration, Route.Declaration<Pattern>>;

/**
 * Type-only static projection used by the compiler after an SSG plan is selected.
 * This overload preserves the same runtime route function and does not select a producer.
 * @typeParam Pattern - Scanner route pattern for the declaration.
 * @typeParam LoadInputs - Inputs accepted by the static loader for selected page routes.
 * @typeParam EntryInputs - Captured inputs returned by this route's own entries declaration.
 * @typeParam Loader - The original route callback checked in static mode.
 * @typeParam Configuration - The authored static route members.
 * @param configuration The authored route members checked with the selected static input contracts.
 * @returns The same route configuration object; this type projection does not select an SSG producer.
 */
export function route<
  Pattern extends string = string,
  LoadInputs extends Route.StaticInputs = Route.StaticInputs,
  EntryInputs extends Route.StaticInputs = LoadInputs,
  Loader extends Route.StaticLoad<LoadInputs> = Route.StaticLoad<LoadInputs>,
  // Two request type arguments can also match this overload. A required
  // loader cannot be static input data, whose identity excludes functions.
  const Configuration extends Route.StaticDeclaration<Pattern, LoadInputs, EntryInputs, Loader> =
    LoadInputs extends { readonly load: (...args: never[]) => unknown }
      ? never
      : Route.StaticDeclaration<Pattern, LoadInputs, EntryInputs, Loader>,
>(
  configuration: Configuration &
    CheckedRouteKeys<NoInfer<Configuration>> &
    CheckedStaticRouteConfiguration<NoInfer<Configuration>, LoadInputs>,
): RouteConfigurationWithReadonlyTags<
  Configuration,
  Route.StaticDeclaration<Pattern, LoadInputs, EntryInputs, Loader>
>;

/** Declare a request route with explicit tags and a loader type. */
export function route<
  const Tags extends readonly string[] = never,
  Loader extends Route.Load = never,
>(
  configuration: Route.Declaration & {
    readonly tags: NoInfer<Tags>;
    readonly load: NoInfer<Loader>;
  } & (
      | CheckedRouteConfiguration<{ readonly load: NoInfer<Loader> }>
      | RenderedRouteArgument<{ readonly load: NoInfer<Loader> }>
    ),
): Omit<Route.Declaration, "tags" | "load"> & {
  readonly tags: Readonly<Tags>;
  readonly load: Loader;
};
/** Declare a request route with an explicit tag tuple. */
export function route<const Tags extends readonly string[] = never>(
  configuration: Route.Declaration & { readonly tags: NoInfer<Tags> },
): Omit<Route.Declaration, "tags"> & { readonly tags: Readonly<Tags> };
/** Declare a request route with an explicit loader type. */
export function route<Loader extends Route.Load = never>(
  configuration: Route.Declaration & { readonly load: NoInfer<Loader> } & (
      | CheckedRouteConfiguration<{ readonly load: NoInfer<Loader> }>
      | RenderedRouteArgument<{ readonly load: NoInfer<Loader> }>
    ),
): Omit<Route.Declaration, "load"> & { readonly load: Loader };
export function route(configuration: object): object {
  return configuration;
}

type IsAnyRouteResult<Value> = 0 extends 1 & Value ? true : false;

type IsUnknownRouteResult<Value> =
  IsAnyRouteResult<Value> extends true
    ? false
    : unknown extends Value
      ? [Value] extends [unknown]
        ? true
        : false
      : false;

type CheckedRouteConfiguration<Configuration> = Configuration extends {
  readonly load?: infer Loader;
}
  ? [Loader] extends [Route.Load]
    ? IsAnyRouteResult<Awaited<ReturnType<Extract<Loader, Route.Load>>>> extends true
      ? unknown
      : IsUnknownRouteResult<Awaited<ReturnType<Extract<Loader, Route.Load>>>> extends true
        ? unknown
        : [Awaited<ReturnType<Extract<Loader, Route.Load>>>] extends [never]
          ? unknown
          : [Route.LoadValue<ReturnType<Extract<Loader, Route.Load>>>] extends [never]
            ? never
            : unknown
    : unknown
  : unknown;

/** Types associated with a route declaration. */
export namespace Route {
  /** Optional per-field regeneration settings, resolved at the selected revision's startup. */
  export interface RegenerationSettings {
    /** Positive safe deadline in milliseconds; omission inherits the project or framework value. */
    readonly deadlineMs?: number;
    /** Nonnegative additional publication attempts; zero disables retries. */
    readonly publicationRetryLimit?: number;
    /**
     * Positive safe interval in milliseconds after successful generation, or false to disable age refresh.
     * Omission inherits the project value; if both omit it, age refresh is disabled.
     */
    readonly revalidateAfterMs?: number | false;
  }

  /** Author-declared render capability constraint; it is not a resolved artifact plan. */
  export type RenderConstraint = "required" | "optional" | "forbidden";

  /** Partial render constraints authored at one route layer. */
  export interface RenderPolicy {
    /** Whether this target may render the route in the browser. */
    readonly clientRender?: RenderConstraint;
    /** Whether this target may render the route for a request. */
    readonly ssr?: RenderConstraint;
    /** Whether progressive SSR delivery is allowed. */
    readonly stream?: RenderConstraint;
    /** Whether this target may render the route as a static artifact. */
    readonly ssg?: RenderConstraint;
    /** Whether the browser may adopt server-rendered or static output. */
    readonly hydration?: RenderConstraint;
  }

  /** Readonly named generation inputs supplied to a static page instance. */
  export type StaticInputs = Readonly<Record<string, unknown>>;

  /** One request source for a named static input. Exactly one source is present. */
  export type InputSource =
    | { readonly query: string; readonly header?: never; readonly cookie?: never }
    | { readonly header: string; readonly query?: never; readonly cookie?: never }
    | { readonly cookie: string; readonly query?: never; readonly header?: never };

  /** Standard Schema that validates and may transform the complete extracted input record. */
  export type InputsSchema<Output extends StaticInputs = StaticInputs> =
    import("@standard-schema/spec").StandardSchemaV1<unknown, Output>;

  /** One issue returned by a Standard Schema for the complete input record. */
  export type InputsSchemaIssue = import("@standard-schema/spec").StandardSchemaV1.Issue;

  /**
   * Request inputs declared for one page. Each ordinary field maps to exactly one query,
   * header, or cookie name. `$schema`, when present, validates the complete extracted record
   * once; it is not itself an input field. The compiler and Hosting runtime validate this shape;
   * the open record type preserves the captured per-page field names.
   *
   * @typeParam Output - Resolved record produced by the optional whole-record schema.
   */
  export type InputsDeclaration<Output extends StaticInputs = StaticInputs> = Readonly<
    Record<string, InputSource | InputsSchema<Output> | undefined>
  > & {
    readonly $schema?: InputsSchema<Output>;
  };

  /** URL-string search values declared for one static route instance. */
  export type StaticSearch = Readonly<Record<string, string | readonly string[]>>;

  /**
   * One finite authored static route instance.
   * @typeParam Pattern - Scanner-selected route pattern used for the params property.
   * @typeParam Inputs - Complete resolved input record for the instance.
   */
  export interface StaticEntryRow<
    Pattern extends string = string,
    Inputs extends StaticInputs = StaticInputs,
  > {
    /** Complete readonly params matching the scanner-selected route pattern. */
    readonly params: Readonly<PatternParams<Pattern>>;
    /** Declared query values as URL strings, preserving repeated-value order. */
    readonly search: StaticSearch;
    /** Complete resolved readonly generation inputs for this instance. */
    readonly inputs: Readonly<Inputs>;
  }

  /**
   * Finite asynchronous enumeration owned by the route’s own +route.ts declaration.
   * The compiler checks its finite readonly rows against the scanner-selected route.
   * @typeParam Pattern - Scanner-selected route pattern.
   * @typeParam Inputs - Complete resolved input record shared by the rows.
   * @returns A promise for the finite readonly entry rows returned by this callback.
   */
  export type StaticEntries<
    Pattern extends string = string,
    Inputs extends StaticInputs = StaticInputs,
  > = () => Promise<readonly StaticEntryRow<Pattern, Inputs>[]>;

  /** Referenced client guard; the compiler validates path parameter names against the route pattern. */
  export type Guard<Pattern extends string = string> = (
    context: Omit<import("./navigation.ts").NavigationContext, "params"> & {
      readonly params: Readonly<PatternParams<Pattern>>;
    },
  ) =>
    | boolean
    | import("./navigation.ts").Redirect
    | PromiseLike<boolean | import("./navigation.ts").Redirect>;

  /** Original request and selected match shared by each root-to-leaf server loader call. */
  export interface LoadContext {
    /** Original request reference shared with every matched route loader. */
    readonly request: Request;
    /** Canonical mount path selected for this request. */
    readonly canonicalMount: string;
    /** Identifier of the matched page shared by every route layer in the match. */
    readonly routeId: string;
    /** Readonly parameters matched for the selected page. */
    readonly params: Readonly<import("./manifest.ts").RouteParams>;
    /** Original query search text for the selected request. */
    readonly querySearch: string;
  }

  /**
   * Request-time loader called for the matched routes in root-to-leaf order.
   * Return a terminal Response to end the route program, or an ordinary value
   * admitted by LoadValue; the runtime validates each value in its actual response context.
   */
  export type Load = (context: LoadContext) => unknown;

  /**
   * Opaque result created by the current static loader's `tags.result` method.
   * Return it directly or through a promise to supply the value and final dynamic tags together.
   * @typeParam Value - Page data or a terminal Response.
   */
  export interface StaticLoadResult<Value> extends StaticLoadIdentity {
    /** Preserves the payload type without exposing a readable field on the result. */
    readonly [staticLoadValue]: Value;
  }

  /**
   * Unwrap one resolved static loader result, leaving ordinary values intact.
   * @typeParam Value - Resolved loader return type before terminal responses are excluded.
   */
  export type StaticLoadData<Value> = Value extends StaticLoadResult<infer Data> ? Data : Value;

  /** Invocation-bound dynamic tag contribution for one static route loader. */
  export interface StaticLoadTags {
    /**
     * Replace this loader's contribution synchronously, before the loader first returns.
     * An invalid array throws without changing the contribution.
     * @param values Exact tag strings for this loader.
     */
    set(values: readonly string[]): void;
    /**
     * Update this loader's immutable snapshot synchronously, before the loader first returns.
     * An invalid result throws without changing the contribution.
     * @param next Synchronous callback returning the next tag array.
     */
    update(next: (current: readonly string[]) => readonly string[]): void;
    /**
     * Pair a resolved value with a snapshot of this loader's final dynamic tags, even after an await.
     * Only returning this result from the same loader replaces its contribution. An empty list clears it.
     * @typeParam Value - Ordinary route data or a terminal Response.
     * @param value The value to deliver unchanged to the route executor.
     * @param finalTags Complete list of nonempty tag strings for this loader.
     * @returns A frozen result belonging to this invocation.
     * @throws TypeError synchronously if the list is invalid. Throws if the invocation has expired.
     */
    result<Value>(value: Value, finalTags: readonly string[]): StaticLoadResult<Value>;
  }

  /**
   * Requestless context used when the compiler checks a selected SSG route.
   * It has no live request query; canonical inputs are supplied separately.
   * Shared route fields keep their ordinary types; the executor owns the cancellation signal.
   * @typeParam Inputs - Declared static input contract across matched pages, including on-demand values.
   */
  export type StaticLoadContext<Inputs extends StaticInputs = StaticInputs> = Omit<
    LoadContext,
    "request" | "querySearch"
  > & {
    /** Static work has no Fetch Request. */
    readonly request: undefined;
    /** Declared static inputs accepted by matched pages; prebuild entries may cover a subset. */
    readonly inputs: Readonly<Inputs>;
    /** Use set and update before returning or suspending. Return final tags with result after await. */
    readonly tags: StaticLoadTags;
  };

  /**
   * Loader callback checked against StaticLoadContext in the compiler-selected SSG view.
   * @typeParam Inputs - Declared static input contract across matched pages, including on-demand values.
   * @param context Requestless route context with the selected matched pages' static inputs.
   * @returns The loader value, subject to route output admission.
   */
  export type StaticLoad<Inputs extends StaticInputs = StaticInputs> = (
    context: StaticLoadContext<Inputs>,
  ) => unknown;

  type IsAny<Value> = 0 extends 1 & Value ? true : false;

  type IsUnknown<Value> =
    IsAny<Value> extends true
      ? false
      : unknown extends Value
        ? [Value] extends [unknown]
          ? true
          : false
        : false;

  type IsEveryLoadObjectPropertyAdmitted<Value extends object, Seen> = [keyof Value] extends [never]
    ? true
    : [Extract<keyof Value, symbol>] extends [never]
      ? false extends {
          [Key in keyof Value]-?: IsAdmittedLoadValue<Value[Key], Seen | Value, false>;
        }[keyof Value]
        ? false
        : true
      : false;

  type IsLoadValueMemberAdmitted<Value, Seen, TopLevel extends boolean> = [Value] extends [Seen]
    ? true
    : Value extends Response
      ? TopLevel
      : // The compiler checks rendered elements against their creation sites. Never traverse the DOM as data.
        Value extends Element | PromiseLike<unknown>
        ? false
        : Value extends null | undefined | void | string | number | boolean | bigint
          ? true
          : Value extends Date
            ? IsEveryLoadObjectPropertyAdmitted<Omit<Value, keyof Date>, Seen | Value>
            : Value extends ReadonlyMap<infer Key, infer Entry>
              ? IsAdmittedLoadValue<Key, Seen | Value, false> extends true
                ? IsAdmittedLoadValue<Entry, Seen | Value, false> extends true
                  ? IsEveryLoadObjectPropertyAdmitted<
                      Omit<Value, keyof Map<unknown, unknown>>,
                      Seen | Value
                    >
                  : false
                : false
              : Value extends ReadonlySet<infer Entry>
                ? IsAdmittedLoadValue<Entry, Seen | Value, false> extends true
                  ? IsEveryLoadObjectPropertyAdmitted<Omit<Value, keyof Set<unknown>>, Seen | Value>
                  : false
                : Value extends readonly (infer Entry)[]
                  ? IsAdmittedLoadValue<Entry, Seen | Value, false> extends true
                    ? IsEveryLoadObjectPropertyAdmitted<
                        Omit<
                          Value,
                          Value extends unknown[] ? keyof unknown[] : keyof (readonly unknown[])
                        >,
                        Seen | Value
                      >
                    : false
                  : Value extends (...args: never[]) => unknown
                    ? false
                    : Value extends symbol
                      ? false
                      : Value extends object
                        ? IsEveryLoadObjectPropertyAdmitted<Value, Seen>
                        : false;

  type IsAdmittedLoadValue<Value, Seen = never, TopLevel extends boolean = false> =
    IsAny<Value> extends true
      ? true
      : IsUnknown<Value> extends true
        ? true
        : [Value] extends [never]
          ? true
          : false extends (
                Value extends unknown ? IsLoadValueMemberAdmitted<Value, Seen, TopLevel> : never
              )
            ? false
            : true;

  /**
   * Type-level guard for a resolved route-loader source value. A top-level Response is terminal;
   * ordinary values retain their inferred type and still undergo live response-graph validation.
   * unknown and any remain dynamic and are validated in the actual request context.
   * The declaration guard rejects known unsupported members without transforming the loader type.
   */
  export type LoadValue<Value> =
    IsAdmittedLoadValue<Awaited<Value>, never, true> extends true ? Value : never;

  /**
   * Admit a static loader return using the payload of a top-level tagged result.
   * @typeParam Value - The authored return type, including any promise and result wrapper.
   */
  export type StaticLoadValue<Value> =
    IsAdmittedLoadValue<StaticLoadData<Awaited<Value>>, never, true> extends true ? Value : never;

  type CheckedStaticLoader<Loader extends (...args: never[]) => unknown> = [
    ReturnType<Loader>,
  ] extends [never]
    ? Loader
    : [StaticLoadValue<ReturnType<Loader>>] extends [never]
      ? never
      : Loader;

  type CheckedLoader<Loader extends Load> =
    IsAdmittedLoadValue<Awaited<ReturnType<Loader>>, never, true> extends true ? Loader : never;

  /**
   * Statically inspected declaration; request-time loader execution remains a separate target.
   * The entries member is data only and never selects an SSG producer.
   * @typeParam Pattern - Scanner route pattern.
   * @typeParam Loader - Request-time callback retaining LoadContext.request as Request.
   * @typeParam EntryInputs - Inputs type used for this route's entries declaration.
   */
  export interface Declaration<
    Pattern extends string = string,
    Loader extends Load = Load,
    EntryInputs extends StaticInputs = StaticInputs,
  > {
    /** Identifier reference to a separately client-eligible guard binding. */
    readonly guard?: Guard<Pattern>;
    /** Partial author constraints; omitted fields remain undeclared for graph resolution. */
    readonly render?: RenderPolicy;
    /** Server-only request loader, preserved for compiler target diagnostics rather than browser execution. */
    readonly load?: Loader & CheckedLoader<Loader>;
    /** Optional finite entries; presence does not select static generation. */
    readonly entries?: StaticEntries<Pattern, EntryInputs>;
    /** Literal page tags contributed by this route to each generated output. */
    readonly tags?: readonly string[];
    /**
     * Per-page values used to select a static variant from a request. Missing values are omitted;
     * query repetitions retain their order using native URLSearchParams values, headers use native
     * case-insensitive lookup, and cookie names are case-sensitive. A selected cookie name must
     * occur exactly once. No defaults, requiredness, or domain conversion are implied by this
     * declaration.
     */
    readonly inputs?: InputsDeclaration;
    /** Literal response policy inspected by the compiler. */
    readonly headers?: Readonly<Record<string, string>>;
  }

  /**
   * Route members checked with a requestless static load context after the compiler has selected
   * an SSG plan. The projection does not select or authorize runtime generation.
   * @typeParam Pattern - Scanner route pattern.
   * @typeParam LoadInputs - Inputs accepted by the static loader for selected page routes.
   * @typeParam EntryInputs - Inputs emitted by this route's own entries, defaulting to LoadInputs.
   * @typeParam Loader - Original callback checked with StaticLoadContext.
   */
  export interface StaticDeclaration<
    Pattern extends string = string,
    LoadInputs extends StaticInputs = StaticInputs,
    EntryInputs extends StaticInputs = LoadInputs,
    Loader extends StaticLoad<LoadInputs> = StaticLoad<LoadInputs>,
  > extends Omit<Declaration<Pattern, Load, EntryInputs>, "load"> {
    /** Same loader callback checked against selected page inputs and request: undefined. */
    readonly load?: Loader & CheckedStaticLoader<Loader>;
    /** Per-field regeneration overrides; omitted fields inherit the project or framework value. */
    readonly regeneration?: RegenerationSettings;
    /** Page freshness choice; omission or undefined inherits the project setting. */
    readonly freshness?: "revoke" | "retain";
    /** Positive finite retention limit in milliseconds; omission or undefined inherits the project limit. */
    readonly staleRetentionMs?: number;
  }
}
