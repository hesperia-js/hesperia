import {
  affects,
  createGraph,
  createMutation,
  createQuery,
  defineContract,
  type Contract,
  type Graph,
  type MutationDefinition,
  type MutationOptions,
  type OperationDefinition,
  type QueryDefinition,
  type StoreOptions,
} from "aeolia";
import type { ImportedApi } from "hesperia/aeolia";
import * as runtime from "hesperia/runtime";
import type {
  NativeCallSelection,
  NativeOperationCompletion,
  NativeOperationPolicy,
  OperationSchemaSelection,
  ValidationQueryView,
} from "hesperia/runtime";
import { isNonArrayObject, isNonNullObject } from "./utils.ts";
import type { AppRouteFact } from "./route-facts.ts";
import type { AppEffectFact, EffectRequest } from "./effect-facts.ts";

const { createNativeOperationPolicy, markImportedApi } = runtime;

type BindOperation = (operation: string, mapInput: (input: unknown) => unknown) => unknown;

type BindPolicyOperation = (
  operation: string,
  projection: {
    readonly projectCall: (
      input: unknown,
      options: unknown,
      assertCurrent: () => void,
    ) => { readonly input: unknown; readonly options: unknown };
  },
) => unknown;

interface RouteInvocation {
  readonly params: readonly PathCapture[];
  readonly request: unknown;
  readonly schemas?: OperationSchemaSelection;
  readonly completion?: NativeOperationCompletion;
}

interface RequestOptions {
  readonly query?: unknown;
  readonly headers?: unknown;
  readonly fetch?: { readonly signal: AbortSignal };
}

interface CapturedCallOptions {
  readonly schemas: OperationSchemaSelection;
  readonly options: unknown;
}

const emptySchemaSelection: OperationSchemaSelection = Object.freeze({
  input: undefined,
  output: undefined,
});

type RequestFields<Options> = Options extends object
  ? {
      [Key in keyof Options as Key extends "query" | "headers" ? Key : never]: Options[Key];
    }
  : {};

type MethodArguments<Method> = Method extends (...args: infer Args) => unknown ? Args : [];

type MethodOptions<MethodName extends string, Method> =
  MethodArguments<Method> extends infer Args extends readonly unknown[]
    ? MethodName extends "get" | "head"
      ? "0" extends keyof Args
        ? NonNullable<Args["0"]>
        : {}
      : "1" extends keyof Args
        ? NonNullable<Args["1"]>
        : {}
    : {};

type MethodBody<Method> =
  MethodArguments<Method> extends infer Args extends readonly unknown[]
    ? "0" extends keyof Args
      ? Args["0"]
      : never
    : never;

type BodyField<Body> = [Body] extends [never]
  ? {}
  : undefined extends Body
    ? { readonly body?: Exclude<Body, undefined> }
    : { readonly body: Body };

type RequestInput<MethodName extends string, Method> = EmptyToVoid<
  MethodName extends "get" | "head"
    ? RequestFields<MethodOptions<MethodName, Method>>
    : BodyField<MethodBody<Method>> & RequestFields<MethodOptions<MethodName, Method>>
>;

type RequiredKeys<Value extends object> = {
  [Key in keyof Value]-?: {} extends Pick<Value, Key> ? never : Key;
}[keyof Value];

type RequestArguments<Input> = Input extends void
  ? [request?: void]
  : Input extends object
    ? RequiredKeys<Input> extends never
      ? [request?: Input]
      : [request: Input]
    : [request: Input];

type MethodResponse<Method> = Method extends (...args: infer _Args) => infer Result
  ? Awaited<Result>
  : never;

type MethodData<Method> =
  Extract<MethodResponse<Method>, { readonly error: null }> extends {
    readonly data: infer Data;
  }
    ? Data
    : never;

type QueryContract<Input, Output> = Contract<{
  readonly value: QueryDefinition<Input, Output, string>;
}>;

type QueryMember<Input, Output> = ImportedApi<QueryContract<Input, Output>>["value"];

type QueryView<Input, Output> = ReturnType<QueryMember<Input, Output>>;

type MutationContract<Input, Output> = Contract<{
  readonly value: MutationDefinition<Input, Output>;
}>;

type MutationMember<Input, Output> = ImportedApi<MutationContract<Input, Output>>["value"];

type MutationTask<Input, Output> = ReturnType<MutationMember<Input, Output>>;

type MutationTaskView<Input, Output> = Omit<MutationTask<Input, Output>, "run"> & {
  readonly run: ((
    ...args: [...RequestArguments<Input>, options?: MutationOptions]
  ) => ReturnType<MutationTask<Input, Output>["run"]>) &
    ([Input] extends [void | undefined] ? MutationTask<Input, Output>["run"] : {});
};

type QueryMethod<Method> = ((
  ...args: [
    ...RequestArguments<RequestInput<"get", Method>>,
    options?: StoreOptions<MethodData<Method>>,
  ]
) => QueryView<RequestInput<"get", Method>, MethodData<Method>>) &
  ([RequestInput<"get", Method>] extends [void | undefined]
    ? QueryMember<RequestInput<"get", Method>, MethodData<Method>>
    : {});

type MutationMethod<Method> = () => MutationTaskView<
  RequestInput<"mutation", Method>,
  MethodData<Method>
>;

type IsTreatyMethod<Value> = Value extends (...args: infer _Args) => infer Result
  ? [Extract<Awaited<Result>, { readonly error: null }>] extends [never]
    ? false
    : true
  : false;

type IsPathBuilder<Value> = Value extends { readonly "~path": string }
  ? true
  : Value extends (...args: infer _Args) => infer Result
    ? Result extends { readonly "~path": string }
      ? true
      : false
    : false;

type RouteProperties<Value> = {
  readonly [
    Key in keyof Value as Key extends "~path"
      ? never
      : Key extends "subscribe"
        ? IsTreatyMethod<Value[Key]> extends true
          ? Key
          : IsPathBuilder<Value[Key]> extends true
            ? Key
            : never
        : Key
  ]: IsTreatyMethod<Value[Key]> extends true
    ? Key extends string
      ? Key extends "get" | "head"
        ? QueryMethod<Value[Key]>
        : MutationMethod<Value[Key]>
      : never
    : RouteFacade<Value[Key]>;
};

type RouteFacade<Value> = Value extends (...args: infer Args) => infer Result
  ? Result extends { readonly "~path": string }
    ? ((...args: Args) => RouteFacade<Result>) & RouteProperties<Value>
    : RouteProperties<Value>
  : RouteProperties<Value>;

type RootRouteProperties<Value> = Omit<RouteProperties<Value>, "then" | "catch" | "finally">;

/** Treaty-shaped owner-bound facade preserving the native Eden client surface. */
export type ElysiaHttpApi<Client> = Client extends (...args: infer Args) => infer Result
  ? ((...args: Args) => RouteFacade<Result>) & RootRouteProperties<Client>
  : RootRouteProperties<Client>;

type RuntimeSchema = NonNullable<OperationSchemaSelection["input"]>;
type InputSchemaFor<Input> = RuntimeSchema & {
  readonly "~standard": {
    readonly types?: { readonly input: unknown; readonly output: Input } | undefined;
  };
};

type OperationValidation<Input> = {
  readonly input?: InputSchemaFor<Input> | undefined;
  readonly output?: RuntimeSchema | undefined;
};

type DefaultAt<Defaults, Key extends PropertyKey> = Defaults extends object
  ? Key extends keyof Defaults
    ? Defaults[Key]
    : undefined
  : undefined;

type EffectiveSchema<
  Defaults,
  Override,
  Key extends "input" | "output",
> = Override extends undefined
  ? DefaultAt<Defaults, Key>
  : Key extends keyof Override
    ?
        | Exclude<Override[Key], undefined>
        | (undefined extends Override[Key] ? DefaultAt<Defaults, Key> : never)
    : DefaultAt<Defaults, Key>;

type SchemaInput<Schema, Fallback> = Schema extends RuntimeSchema
  ? NonNullable<Schema["~standard"]["types"]>["input"]
  : Fallback;

type SchemaOutput<Schema, Fallback> = Schema extends RuntimeSchema
  ? NonNullable<Schema["~standard"]["types"]>["output"]
  : Fallback;

type ValidatedInput<Name extends string, Method, Defaults, Override> = SchemaInput<
  EffectiveSchema<Defaults, Override, "input">,
  RequestInput<Name, Method>
>;

type ValidatedOutput<Method, Defaults, Override> = SchemaOutput<
  EffectiveSchema<Defaults, Override, "output">,
  MethodData<Method>
>;

type ExactSelection<Selection> = Selection extends undefined
  ? undefined
  : Selection & { readonly [Key in Exclude<keyof Selection, "input" | "output">]: never };

type ExactValidationTree<Shape, Value> = Shape extends RuntimeSchema | undefined
  ? Value extends Shape
    ? Value
    : never
  : Value extends (...args: any[]) => unknown
    ? never
    : Value extends object
      ? {
          readonly [Key in keyof Value]: Key extends keyof Shape
            ? ExactValidationTree<Shape[Key], Value[Key]>
            : never;
        }
      : never;

type ValidationRouteProperties<Value> = {
  readonly [Key in keyof RouteProperties<Value>]?: Key extends keyof Value
    ? IsTreatyMethod<Value[Key]> extends true
      ? Key extends string
        ? OperationValidation<RequestInput<Key, Value[Key]>>
        : never
      : ValidationRouteTree<Value[Key]>
    : never;
};

type ValidationRouteTree<Value> = ValidationRouteProperties<Value> &
  (Value extends (...args: any[]) => infer Result
    ? Result extends { readonly "~path": string }
      ? { readonly [pathParameters]?: ValidationRouteTree<Result> }
      : {}
    : {});

/** Schema defaults following native Treaty properties and callable path builders. */
export type ElysiaValidationTree<Client> = Omit<
  ValidationRouteTree<Client>,
  "then" | "catch" | "finally"
>;

/** Explicit schema opt-in; an empty tree enables per-call replacement alone. */
export interface ElysiaValidationOptions<Client, Defaults extends object> {
  /** Known route defaults whose transformed inputs fit the native request type. */
  readonly validation: Defaults & ExactValidationTree<ElysiaValidationTree<Client>, Defaults>;
}

type ValidationQueryMethod<Name extends string, Method, Defaults> = <
  const Override extends OperationValidation<RequestInput<Name, Method>> | undefined = undefined,
>(
  ...args: [
    ...RequestArguments<ValidatedInput<Name, Method, Defaults, Override>>,
    options?: StoreOptions<ValidatedOutput<Method, Defaults, Override>> & {
      readonly validation?: ExactSelection<Override>;
    },
  ]
) => ValidationQueryView<ValidatedOutput<Method, Defaults, Override>>;

type ValidationMutationMethod<Name extends string, Method, Defaults> = () => Omit<
  MutationTask<RequestInput<Name, Method>, unknown>,
  "run"
> & {
  readonly run: <
    const Override extends OperationValidation<RequestInput<Name, Method>> | undefined = undefined,
  >(
    ...args: [
      ...RequestArguments<ValidatedInput<Name, Method, Defaults, Override>>,
      options?: MutationOptions & { readonly validation?: ExactSelection<Override> },
    ]
  ) => ReturnType<MutationTask<unknown, ValidatedOutput<Method, Defaults, Override>>["run"]>;
};

type NativeRouteSchema = {
  readonly body: unknown;
  readonly params: unknown;
  readonly query: unknown;
  readonly headers: unknown;
  readonly response: unknown;
};

type DeclaredRoute<Routes, Segments extends readonly string[] = readonly []> = Routes extends object
  ? {
      [Key in keyof Routes & string]: Routes[Key] extends NativeRouteSchema
        ? { readonly segments: Segments; readonly method: Uppercase<Key> }
        : DeclaredRoute<Routes[Key], readonly [...Segments, Key]>;
    }[keyof Routes & string]
  : never;

type RouteAliases<
  Segments extends readonly string[],
  Prefix extends readonly PropertyKey[] = readonly [],
  InParameterGroup extends boolean = false,
> = Segments extends readonly [infer First extends string, ...infer Rest extends string[]]
  ? First extends `:${string}?`
    ?
        | RouteAliases<Rest, Prefix, InParameterGroup>
        | RouteAliases<
            Rest,
            InParameterGroup extends true ? Prefix : readonly [...Prefix, typeof pathParameters],
            true
          >
    : First extends `:${string}`
      ? RouteAliases<
          Rest,
          InParameterGroup extends true ? Prefix : readonly [...Prefix, typeof pathParameters],
          true
        >
      : RouteAliases<Rest, readonly [...Prefix, First], false>
  : Prefix;

type DefaultsAtPath<Defaults, Path extends readonly PropertyKey[]> = Path extends readonly [
  infer First extends PropertyKey,
  ...infer Rest extends PropertyKey[],
]
  ? DefaultsAtPath<DefaultAt<Defaults, First>, Rest>
  : Defaults;

type DefaultsAtAliases<Defaults, Alias, Name extends string> = Alias extends readonly PropertyKey[]
  ? DefaultAt<DefaultsAtPath<Defaults, Alias>, Name>
  : never;

type PresentDefaults<Selections> = [Exclude<Selections, undefined>] extends [never]
  ? undefined
  : Exclude<Selections, undefined>;

type DefaultsForDeclaredRoute<
  Route,
  Defaults,
  Path extends readonly PropertyKey[],
  Name extends string,
> = Route extends {
  readonly segments: infer Segments extends readonly string[];
  readonly method: Uppercase<Name>;
}
  ? Path extends RouteAliases<Segments>
    ? PresentDefaults<DefaultsAtAliases<Defaults, RouteAliases<Segments>, Name>>
    : never
  : never;

type DefaultsForCall<
  Routes,
  Defaults,
  Path extends readonly PropertyKey[],
  Name extends string,
> = keyof Defaults extends never
  ? undefined
  : DefaultsForDeclaredRoute<DeclaredRoute<Routes>, Defaults, Path, Name>;

type ConfiguredRouteProperties<Value, Defaults, Routes, Path extends readonly PropertyKey[]> = {
  readonly [Key in keyof RouteProperties<Value>]: Key extends keyof Value
    ? IsTreatyMethod<Value[Key]> extends true
      ? Key extends string
        ? Key extends "get" | "head"
          ? ValidationQueryMethod<Key, Value[Key], DefaultsForCall<Routes, Defaults, Path, Key>>
          : ValidationMutationMethod<Key, Value[Key], DefaultsForCall<Routes, Defaults, Path, Key>>
        : never
      : ValidationRouteFacade<Value[Key], Defaults, Routes, readonly [...Path, Key]>
    : never;
};

type ValidationRouteFacade<
  Value,
  Defaults,
  Routes,
  Path extends readonly PropertyKey[],
> = Value extends (...args: infer Args) => infer Result
  ? Result extends { readonly "~path": string }
    ? ((
        ...args: Args
      ) => ValidationRouteFacade<
        Result,
        Defaults,
        Routes,
        readonly [...Path, typeof pathParameters]
      >) &
        ConfiguredRouteProperties<Value, Defaults, Routes, Path>
    : ConfiguredRouteProperties<Value, Defaults, Routes, Path>
  : ConfiguredRouteProperties<Value, Defaults, Routes, Path>;

/** Treaty-shaped schema calls retaining native path captures and per-run result types. */
export type ElysiaValidationApi<Client, Defaults, Routes = never> = Client extends (
  ...args: infer Args
) => infer Result
  ? ((
      ...args: Args
    ) => ValidationRouteFacade<Result, Defaults, Routes, readonly [typeof pathParameters]>) &
      Omit<
        ConfiguredRouteProperties<Client, Defaults, Routes, readonly []>,
        "then" | "catch" | "finally"
      >
  : Omit<
      ConfiguredRouteProperties<Client, Defaults, Routes, readonly []>,
      "then" | "catch" | "finally"
    >;

type EmptyToVoid<Value> = keyof Value extends never ? void : Value;

interface RouteEntry extends AppRouteFact {
  readonly operation: string;
}

interface RoutePrefix {
  readonly routes: RouteEntry[];
  readonly children: Map<string, RoutePrefix>;
}

interface FacadeLookup {
  readonly methods: Set<string>;
  readonly byRoute: Map<string, RouteEntry>;
  readonly optionalRoutes: RouteEntry[];
  readonly matches: Map<string, RouteEntry>;
  readonly parameters: Map<string, readonly string[]>;
}

type FiniteDefinition = Extract<OperationDefinition, { readonly kind: "query" | "mutation" }>;

type ValidationPathSegment = string | typeof pathParameters;

interface ValidationRouteNode {
  readonly children: Set<ValidationPathSegment>;
  readonly methods: Map<string, RouteEntry[]>;
}

interface ValidationPathPosition {
  readonly index: number;
  readonly inParameterGroup: boolean;
}

/** Apply defaults after one native builder captures a group of path parameters. */
export const pathParameters: unique symbol = Symbol(
  "hesperia.elysia.pathParameters",
) as typeof pathParameters;

interface PathCapture {
  readonly pathIndex: number;
  readonly name: string;
  readonly value: string | number;
}

interface QueryRequestVariant {
  readonly id: string;
  readonly equalitySnapshot: string;
  readonly params: readonly PathCapture[];
  readonly query: Readonly<Record<string, string | readonly string[]>>;
  readonly headers: Readonly<Record<string, string>>;
}

interface QueryVariantRegistration {
  readonly bucket: string;
  readonly reference: WeakRef<QueryRequestVariant>;
}

interface QueryVariantRegistry {
  readonly byBucket: Map<string, Set<WeakRef<QueryRequestVariant>>>;
  readonly byInvocation: WeakMap<RouteInvocation, Map<string, QueryRequestVariant>>;
  readonly profileIdentities: WeakMap<object, number>;
  readonly finalizer: FinalizationRegistry<QueryVariantRegistration>;
  nextId: bigint;
  nextProfileId: number;
}

/**
 * Adapt a real Eden Treaty client and its checker-produced Elysia route facts
 * into owner-bound Hesperia query and mutation handles.
 *
 * The graph is shared by every component importing this adapted API instance.
 * Component owners receive projections of that graph; unmounting a component
 * does not dispose shared query or mutation state.
 *
 * @param client - Treaty client already configured for the Elysia App.
 * @param routeFacts - Browser-safe method and path facts emitted by the
 * configured Elysia project plugin.
 * @param effectFacts - Checked selector declarations published by that plugin.
 *   Their targets refer to the same query definitions used by route calls.
 * @param options - Optional route schema defaults. A supplied validation tree
 *   must match the checked route facts before the graph is created.
 * @returns A Treaty-shaped facade whose query and mutation handles belong to
 * the consuming component owner after compilation.
 * @throws {TypeError} If route metadata contains duplicate routes or an HTTP
 * `SUBSCRIBE` method, which Eden reserves for WebSocket transport, effect
 * metadata does not refer to configured mutation/query routes, or the requested
 * validation cannot be configured on this runtime.
 */
export function createElysiaHttpApi<Client extends object>(
  client: Client,
  routeFacts: readonly AppRouteFact[],
  effectFacts: readonly AppEffectFact[] = [],
  options?: { readonly validation: unknown },
): ElysiaHttpApi<Client> {
  const validationOptions =
    isNonArrayObject(options) && "validation" in options ? options : undefined;

  return buildElysiaHttpApi(client, routeFacts, effectFacts, undefined, validationOptions);
}

interface RouteQueryRecipe {
  readonly operation: string;
  readonly name: string;
  readonly key: (input: RouteInvocation) => string;
  readonly fetch: (input: RouteInvocation, signal: AbortSignal) => Promise<unknown>;
}

interface RouteMutationRecipe {
  readonly operation: string;
  readonly name: string;
  readonly run: (input: RouteInvocation, signal: AbortSignal) => Promise<unknown>;
  readonly effects: readonly {
    readonly target: string;
    readonly on: AppEffectFact["on"];
    readonly select: (input: RouteInvocation) => RouteInvocation;
  }[];
}

// Structural so the adapter's declarations also work with a runtime predating this capability.
type ProviderProjection = <Facade extends object>(
  namespace: string,
  reads: readonly RouteQueryRecipe[],
  writes: readonly RouteMutationRecipe[],
  project: (bound: object, bind: BindOperation) => Facade,
) => Facade;

type PolicyProjection = <C extends Contract, Facade extends object>(
  graph: Graph<C>,
  contract: C,
  project: (bound: object, bind: BindPolicyOperation) => Facade,
  policies: ReadonlyMap<FiniteDefinition, NativeOperationPolicy>,
) => Facade;

export function createElysiaProviderHttpApi<Client extends object>(
  client: Client,
  routeFacts: readonly AppRouteFact[],
  effectFacts: readonly AppEffectFact[],
  mark: ProviderProjection,
): ElysiaHttpApi<Client> {
  return buildElysiaHttpApi(client, routeFacts, effectFacts, mark);
}

function buildElysiaHttpApi<Client extends object>(
  client: Client,
  routeFacts: readonly AppRouteFact[],
  effectFacts: readonly AppEffectFact[],
  mark?: ProviderProjection,
  validationOptions?: { readonly validation: unknown },
): ElysiaHttpApi<Client> {
  const { routes, root, lookup } = makeRouteEntries(routeFacts);
  const effects = checkedRouteEffects(lookup.byRoute, effectFacts);
  const validation = validationOptions
    ? captureValidationOptions(routes, validationOptions)
    : undefined;
  const variants = createQueryVariantRegistry();
  const reads: RouteQueryRecipe[] = [];
  const writes: RouteMutationRecipe[] = [];

  for (const route of routes) {
    const name = "elysia." + route.method.toLowerCase() + "." + route.path;

    if (isReadMethod(route.method)) {
      reads.push({
        operation: route.operation,
        name,
        key: (input) => queryKey(route, input, variants),
        fetch: (input, signal) =>
          requestEden(client, route, input, signal, internQueryVariant(route, input, variants)),
      });
    } else {
      writes.push({
        operation: route.operation,
        name,
        run: (input, signal) => requestEden(client, route, input, signal),
        effects: (effects.get(route.operation) ?? []).map(({ fact, target }) => ({
          target: target.operation,
          on: fact.on,
          select: (input) => selectedEffectInvocation(target, fact.select(effectRequest(input))),
        })),
      });
    }
  }

  const namespace = "hesperia.elysia.http";
  const project = (bound: object, bind: BindOperation) =>
    createRouteFacade(
      bound,
      bind,
      bindRouteMember,
      lookup,
      root.routes,
      [],
      [],
      root.children,
    ) as unknown as ElysiaHttpApi<Client>;

  if (routes.length >= 16 && mark && validation === undefined)
    return mark(namespace, reads, writes, project);

  const operations: Record<string, OperationDefinition> = Object.create(null);
  const queries = new Map<string, QueryDefinition<RouteInvocation, unknown, string>>();

  for (const { operation, name, key, fetch } of reads) {
    const definition = createQuery<RouteInvocation, unknown, string>({
      name,
      key,
      fetch: validation
        ? (input, { abortSignal }) => completeNativeCall(input, fetch(input, abortSignal))
        : (input, { abortSignal }) => fetch(input, abortSignal),
    });

    queries.set(operation, definition);
    operations[operation] = definition;

    if (validation) validation.policies.set(definition, validation.policy);
  }

  for (const { operation, name, run, effects: selected } of writes) {
    const definition = createMutation<RouteInvocation, unknown>({
      name,
      run: validation
        ? (input, { abortSignal }) => completeNativeCall(input, run(input, abortSignal))
        : (input, { abortSignal }) => run(input, abortSignal),
      affects: selected.map(({ target, on, select }) =>
        affects(queries.get(target)!, { on, select }),
      ),
    });

    operations[operation] = definition;

    if (validation) validation.policies.set(definition, validation.policy);
  }

  const contract = defineContract({ namespace, operations });
  const graph = createGraph({ contract });

  if (validation) {
    const bindValidatedRoute = (
      bound: object,
      bind: BindPolicyOperation,
      route: RouteEntry,
      captures: readonly PathCapture[],
    ) =>
      bindValidatedRouteMember(
        bound,
        bind,
        route,
        captures,
        validation.defaults.get(route.operation),
      );
    const projectPolicy = (bound: object, bind: BindPolicyOperation) =>
      createRouteFacade(
        bound,
        bind,
        bindValidatedRoute,
        lookup,
        root.routes,
        [],
        [],
        root.children,
      ) as unknown as ElysiaHttpApi<Client>;

    return validation.mark(graph, contract, projectPolicy, validation.policies);
  }

  return markImportedApi(graph, contract, project);
}

function captureValidationOptions(
  routes: readonly RouteEntry[],
  options: { readonly validation: unknown },
) {
  const mark: PolicyProjection | undefined = Reflect.get(runtime, "markProjectedPolicyApi");

  if (typeof mark !== "function")
    throw new TypeError("Elysia route validation requires a compatible Hesperia runtime.");

  return {
    mark,
    defaults: captureRouteValidationDefaults(routes, Reflect.get(options, "validation")),
    policy: createNativeOperationPolicy(readRouteCall),
    policies: new Map<FiniteDefinition, NativeOperationPolicy>(),
  };
}

function checkedRouteEffects(
  byRoute: ReadonlyMap<string, RouteEntry>,
  facts: readonly AppEffectFact[],
): ReadonlyMap<string, readonly { readonly fact: AppEffectFact; readonly target: RouteEntry }[]> {
  const effects = new Map<
    string,
    { readonly fact: AppEffectFact; readonly target: RouteEntry }[]
  >();

  for (const fact of facts) {
    const source = byRoute.get(routeKey(normalizeRoutePath(fact.source.path), fact.source.method));
    const target = byRoute.get(routeKey(normalizeRoutePath(fact.target.path), fact.target.method));

    if (!source || isReadMethod(source.method) || !target || !isReadMethod(target.method))
      throw new TypeError("An Elysia effect must refer to a configured mutation and query route.");

    if (typeof fact.select !== "function" || (fact.on !== "invalidate" && fact.on !== "revalidate"))
      throw new TypeError("An Elysia effect must declare a selector and a supported effect mode.");

    const entries = effects.get(source.operation) ?? [];

    entries.push({ fact, target });

    effects.set(source.operation, entries);
  }

  return effects;
}

function effectRequest(input: RouteInvocation): EffectRequest {
  const request = normalizeRequest(input.request);

  return {
    params: Object.fromEntries(input.params.map(({ name, value }) => [name, value])),
    body: readProperty(request, "body"),
    query: readProperty(request, "query"),
    headers: readProperty(request, "headers"),
  };
}

function selectedEffectInvocation(route: RouteEntry, value: unknown): RouteInvocation {
  if (!isNonArrayObject(value))
    throw new TypeError("An Elysia effect selector must return query request fields.");

  const selected = readPathParams(readProperty(value, "params"));
  const params: PathCapture[] = [];
  let pathIndex = 0;

  for (const segment of route.path.split("/").filter(Boolean)) {
    if (segment.startsWith(":")) {
      const name = pathParameterName(segment);
      const captured = selected[name];

      if (captured === undefined) {
        if (isOptionalPathParameter(segment)) continue;

        throw new TypeError(`Missing selected Eden path parameter ${name} for ${route.path}.`);
      }

      params.push({ pathIndex, name, value: captured });
    }

    pathIndex++;
  }

  return {
    params,
    request: {
      query: readProperty(value, "query"),
      headers: readProperty(value, "headers"),
    },
  };
}

function makeRouteEntries(routeFacts: readonly AppRouteFact[]) {
  const root: RoutePrefix = { routes: [], children: new Map() };
  const lookup: FacadeLookup = {
    methods: new Set(),
    byRoute: new Map(),
    optionalRoutes: [],
    matches: new Map(),
    parameters: new Map(),
  };

  const routes = routeFacts.map((fact, index) => {
    const method = fact.method.toUpperCase();
    const path = normalizeRoutePath(fact.path);

    if (method === "SUBSCRIBE")
      throw new TypeError(
        `HTTP SUBSCRIBE route ${path} cannot be adapted through @elysia/eden: Treaty reserves ".subscribe()" for WebSocket transport.`,
      );

    const key = routeKey(path, method);

    if (lookup.byRoute.has(key))
      throw new TypeError(`Duplicate Elysia route metadata for ${method} ${path}.`);

    const route = Object.freeze({ method, path, operation: `route${index}` });

    lookup.byRoute.set(key, route);
    lookup.methods.add(method);

    if (path.includes("?")) lookup.optionalRoutes.push(route);

    // Keep the whole suffix eligible from the first parameter, even when
    // an optional capture is skipped in favor of a literal sibling.
    let prefix = root;

    for (const segment of path.split("/").filter(Boolean)) {
      if (segment.startsWith(":")) break;

      let child = prefix.children.get(segment);

      if (!child) {
        child = { routes: [], children: new Map() };

        prefix.children.set(segment, child);
      }

      prefix = child;
    }

    prefix.routes.push(route);

    return route;
  });

  return { routes, root, lookup };
}

function routeKey(path: string, method: string): string {
  return `${path}\u0000${method.toUpperCase()}`;
}

function normalizeRoutePath(path: string): string {
  const segments = path.split("/").filter(Boolean);

  return segments.length === 0 ? "/" : `/${segments.join("/")}`;
}

function validationPathPositions(
  segments: readonly string[],
  prefix: readonly ValidationPathSegment[],
): readonly ValidationPathPosition[] {
  const expand = (initial: readonly ValidationPathPosition[]): ValidationPathPosition[] => {
    const positions = new Map<string, ValidationPathPosition>();
    const pending = [...initial];

    while (pending.length > 0) {
      const position = pending.pop()!;
      const key = `${position.index}:${position.inParameterGroup ? 1 : 0}`;

      if (positions.has(key)) continue;

      positions.set(key, position);

      const segment = segments[position.index];

      if (segment?.startsWith(":")) {
        if (segment.endsWith("?")) pending.push({ ...position, index: position.index + 1 });

        if (position.inParameterGroup)
          pending.push({ index: position.index + 1, inParameterGroup: true });
      }
    }

    return [...positions.values()];
  };

  let positions = expand([{ index: 0, inParameterGroup: false }]);

  for (const part of prefix) {
    const next: ValidationPathPosition[] = [];

    for (const position of positions) {
      const segment = segments[position.index];

      if (segment === undefined) continue;

      if (segment.startsWith(":")) {
        if (!position.inParameterGroup && part === pathParameters)
          next.push({ index: position.index + 1, inParameterGroup: true });
      } else if (part === segment) {
        next.push({ index: position.index + 1, inParameterGroup: false });
      }
    }

    positions = expand(next);
  }

  return positions;
}

function createValidationRouteNode(
  routes: readonly RouteEntry[],
  prefix: readonly ValidationPathSegment[],
): ValidationRouteNode {
  const node: ValidationRouteNode = { children: new Set(), methods: new Map() };

  for (const route of routes) {
    const segments = route.path.split("/").filter(Boolean);

    for (const position of validationPathPositions(segments, prefix)) {
      const segment = segments[position.index];

      if (segment === undefined) {
        const method = routeMethodProperty(route.method);
        const entries = node.methods.get(method) ?? [];

        if (!entries.includes(route)) entries.push(route);

        node.methods.set(method, entries);
      } else if (!segment.startsWith(":")) {
        node.children.add(segment);
      } else if (!position.inParameterGroup) {
        node.children.add(pathParameters);
      }
    }
  }

  return node;
}

function routeMethodProperty(method: string): string {
  return treatyLowercaseMethods.has(method) ? method.toLowerCase() : method;
}

function captureRouteValidationDefaults(
  routes: readonly RouteEntry[],
  value: unknown,
): ReadonlyMap<string, OperationSchemaSelection> {
  if (!isNonArrayObject(value))
    throw new TypeError("Elysia validation defaults must be a route tree object.");

  const defaults = new Map<string, OperationSchemaSelection>();

  const visit = (tree: object, prefix: readonly ValidationPathSegment[]): void => {
    const node = createValidationRouteNode(routes, prefix);
    const properties = new Set(Reflect.ownKeys(tree));

    for (const property of [...node.children, ...node.methods.keys()]) {
      if (hasConfiguredProperty(tree, property)) properties.add(property);
    }

    for (const property of properties) {
      if (typeof property === "symbol" && property !== pathParameters)
        throw new TypeError("Elysia validation defaults only support the pathParameters symbol.");

      const methodRoutes = typeof property === "string" ? node.methods.get(property) : undefined;
      const child = node.children.has(property as ValidationPathSegment);

      if (methodRoutes && child)
        throw new TypeError(
          `Elysia validation defaults are ambiguous at ${String(property)}; a route method and path segment share that key.`,
        );

      if (methodRoutes) {
        const selection = readValidationSelection(Reflect.get(tree, property));

        for (const route of methodRoutes) {
          const previous = defaults.get(route.operation);

          if (previous && !sameSchemaSelection(previous, selection))
            throw new TypeError(
              `Elysia route ${route.method} ${route.path} has conflicting validation defaults.`,
            );

          defaults.set(route.operation, selection);
        }

        continue;
      }

      if (child) {
        const subtree = Reflect.get(tree, property);

        if (!isNonArrayObject(subtree))
          throw new TypeError(
            `Elysia validation route segment ${String(property)} must be an object.`,
          );

        visit(subtree, [...prefix, property as ValidationPathSegment]);
        continue;
      }

      throw new TypeError(
        `Elysia validation defaults do not match a configured route at ${String(property)}.`,
      );
    }
  };

  visit(value, []);

  return defaults;
}

function hasConfiguredProperty(value: object, property: PropertyKey): boolean {
  let current: object | null = value;

  while (current !== null && current !== Object.prototype) {
    if (Object.hasOwn(current, property)) return true;

    current = Object.getPrototypeOf(current) as object | null;
  }

  return false;
}

function readValidationSelection(
  value: unknown,
  assertCurrent: () => void = () => {},
): OperationSchemaSelection {
  if (!isNonArrayObject(value))
    throw new TypeError("Elysia validation route defaults must be an input/output object.");

  const properties = Reflect.ownKeys(value);

  assertCurrent();

  for (const property of properties) {
    if (property !== "input" && property !== "output")
      throw new TypeError(
        "Elysia validation route defaults only support input and output schemas.",
      );
  }

  const input = Reflect.get(value, "input");

  assertCurrent();
  const output = Reflect.get(value, "output");

  assertCurrent();
  return Object.freeze({ input, output }) as OperationSchemaSelection;
}

function sameSchemaSelection(
  left: OperationSchemaSelection,
  right: OperationSchemaSelection,
): boolean {
  return left.input === right.input && left.output === right.output;
}

function captureCallOptions(
  defaults: OperationSchemaSelection | undefined,
  options: unknown,
  assertCurrent: () => void,
): CapturedCallOptions {
  const base = defaults ?? emptySchemaSelection;

  if (!isNonArrayObject(options)) return { schemas: base, options };

  const descriptor = Reflect.getOwnPropertyDescriptor(options, "validation");

  assertCurrent();
  const hasValidation = descriptor !== undefined || Reflect.has(options, "validation");

  assertCurrent();

  if (!hasValidation) return { schemas: base, options };

  const value = Reflect.get(options, "validation");

  assertCurrent();
  const overrides = value === undefined ? undefined : readValidationSelection(value, assertCurrent);

  return {
    schemas: Object.freeze({
      input: overrides?.input !== undefined ? overrides.input : base.input,
      output: overrides?.output !== undefined ? overrides.output : base.output,
    }),
    options: copyOptionsWithoutValidation(options, assertCurrent),
  };
}

function copyOptionsWithoutValidation(options: object, assertCurrent: () => void): object {
  const prototype = Object.getPrototypeOf(options);

  assertCurrent();
  const copy = Object.create(prototype) as object;
  const properties = Reflect.ownKeys(options);

  assertCurrent();

  for (const property of properties) {
    if (property === "validation") continue;

    const descriptor = Reflect.getOwnPropertyDescriptor(options, property);

    assertCurrent();
    if (!descriptor) continue;

    if (!("value" in descriptor)) {
      const getter = descriptor.get;
      const setter = descriptor.set;

      Object.defineProperty(copy, property, {
        ...descriptor,
        get: getter
          ? function (this: unknown) {
              const value = Reflect.apply(getter, options, []);

              assertCurrent();
              return value;
            }
          : undefined,
        set: setter
          ? function (this: unknown, value: unknown) {
              const result = Reflect.apply(setter, options, [value]);

              assertCurrent();
              return result;
            }
          : undefined,
      });
      continue;
    }

    Object.defineProperty(copy, property, descriptor);
  }

  const hasValidation = Reflect.has(copy, "validation");

  assertCurrent();

  if (hasValidation)
    Object.defineProperty(copy, "validation", {
      configurable: true,
      enumerable: false,
      value: undefined,
      writable: true,
    });

  const extensible = Object.isExtensible(options);

  assertCurrent();
  if (!extensible) Object.preventExtensions(copy);

  return new Proxy(copy, {
    get(_target, property) {
      if (property === "validation") return undefined;

      const value = Reflect.get(options, property, options);

      assertCurrent();
      return value;
    },
  });
}

function isReadMethod(method: string): boolean {
  return method === "GET" || method === "HEAD";
}

const treatyLowercaseMethods = new Set([
  "GET",
  "HEAD",
  "OPTIONS",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);

function createQueryVariantRegistry(): QueryVariantRegistry {
  const byBucket = new Map<string, Set<WeakRef<QueryRequestVariant>>>();
  const finalizer = new FinalizationRegistry<QueryVariantRegistration>(({ bucket, reference }) => {
    const variants = byBucket.get(bucket);

    if (!variants) return;

    variants.delete(reference);

    if (variants.size === 0) byBucket.delete(bucket);
  });

  return {
    byBucket,
    byInvocation: new WeakMap(),
    profileIdentities: new WeakMap(),
    finalizer,
    nextId: 0n,
    nextProfileId: 0,
  };
}

function queryKey(
  route: RouteEntry,
  input: RouteInvocation,
  registry: QueryVariantRegistry,
): string {
  const variant = internQueryVariant(route, input, registry);

  return `elysia:${route.operation}:${variant.id}`;
}

function queryVariantBucket(operation: string, snapshot: string): string {
  let hash = 0;

  for (let index = 0; index < snapshot.length; index++) {
    hash = (Math.imul(hash, 31) + snapshot.charCodeAt(index)) | 0;
  }

  return `${operation}:${hash}`;
}

function internQueryVariant(
  route: RouteEntry,
  input: RouteInvocation,
  registry: QueryVariantRegistry,
): QueryRequestVariant {
  const invocationVariants = registry.byInvocation.get(input);
  const retained = invocationVariants?.get(route.operation);

  if (retained) return retained;

  const request = normalizeRequest(input.request);
  const params = snapshotPathParams(input.params);
  const query = snapshotQuery(readProperty(request, "query"));
  const headers = snapshotExplicitHeaders(readProperty(request, "headers"));
  const requestIdentity = JSON.stringify([params.signature, query.signature, headers.signature]);
  const profileIdentity = input.completion
    ? identityFor(input.completion.profile, registry)
    : undefined;
  const equalitySnapshot = requireSnapshotSignature(
    profileIdentity === undefined
      ? requestIdentity
      : JSON.stringify([requestIdentity, "validation-profile", profileIdentity]),
  );
  const bucket = queryVariantBucket(route.operation, equalitySnapshot);
  const bucketVariants = registry.byBucket.get(bucket);

  if (bucketVariants) {
    for (const reference of bucketVariants) {
      const variant = reference.deref();

      if (!variant) {
        bucketVariants.delete(reference);

        continue;
      }

      if (variant.equalitySnapshot !== equalitySnapshot) continue;

      rememberInvocationVariant(registry, input, route.operation, variant);

      return variant;
    }
  }

  registry.nextId += 1n;
  const variant = Object.freeze({
    id: registry.nextId.toString(36),
    equalitySnapshot,
    params: params.value,
    query: query.value,
    headers: headers.value,
  });
  const reference = new WeakRef(variant);
  const variants = bucketVariants ?? new Set<WeakRef<QueryRequestVariant>>();

  variants.add(reference);

  registry.byBucket.set(bucket, variants);

  registry.finalizer.register(variant, { bucket, reference }, reference);

  rememberInvocationVariant(registry, input, route.operation, variant);

  return variant;
}

function identityFor(identity: object, registry: QueryVariantRegistry): number {
  const retained = registry.profileIdentities.get(identity);

  if (retained !== undefined) return retained;

  registry.nextProfileId++;

  const assigned = registry.nextProfileId;

  registry.profileIdentities.set(identity, assigned);

  return assigned;
}

interface RequestValueSnapshot {
  readonly value: Readonly<Record<string, string | readonly string[]>>;
  readonly signature: string;
}

function rememberInvocationVariant(
  registry: QueryVariantRegistry,
  input: RouteInvocation,
  routeId: string,
  variant: QueryRequestVariant,
): void {
  let variants = registry.byInvocation.get(input);

  if (!variants) {
    variants = new Map();

    registry.byInvocation.set(input, variants);
  }

  variants.set(routeId, variant);
}

function snapshotPathParams(value: readonly PathCapture[]): {
  readonly value: readonly PathCapture[];
  readonly signature: string;
} {
  const snapshot = Object.freeze(
    value.map((capture) => Object.freeze({ ...capture, value: String(capture.value) })),
  );

  return {
    value: snapshot,
    signature: requireSnapshotSignature(JSON.stringify(snapshot)),
  };
}

function snapshotQuery(value: unknown): RequestValueSnapshot {
  const snapshot: Record<string, string | readonly string[]> = Object.create(null);

  if (value !== null && value !== undefined) {
    for (const [name, entry] of Object.entries(Object(value))) {
      if (entry === null || entry === undefined) continue;

      if (Array.isArray(entry)) {
        const values = entry
          .filter((item) => item !== null && item !== undefined)
          .map(serializeTreatyQueryValue);

        if (values.length > 0) snapshot[name] = Object.freeze(values);
      } else {
        snapshot[name] = serializeTreatyQueryValue(entry);
      }
    }
  }

  return {
    value: Object.freeze(snapshot),
    signature: requireSnapshotSignature(JSON.stringify(snapshot)),
  };
}

function serializeTreatyQueryValue(value: unknown): string {
  if (value instanceof Date) return value.toISOString();

  if (isNonNullObject(value)) return String(JSON.stringify(value));

  if (typeof value === "symbol") throw new TypeError("Cannot convert a Symbol value to a string.");

  return (value as string) + "";
}

function snapshotExplicitHeaders(value: unknown): {
  readonly value: Readonly<Record<string, string>>;
  readonly signature: string;
} {
  const snapshot: Record<string, string> = Object.create(null);

  appendExplicitHeaders(value, snapshot);

  return {
    value: Object.freeze(snapshot),
    signature: requireSnapshotSignature(JSON.stringify(snapshot)),
  };
}

function appendExplicitHeaders(value: unknown, snapshot: Record<string, string>): void {
  if (!value) return;

  if (value instanceof Headers) {
    value.forEach((entry, name) => {
      snapshot[name.toLowerCase()] = entry;
    });

    return;
  }

  if (typeof value === "function")
    throw new TypeError(
      "Elysia per-request header callbacks cannot be snapshotted for a query key.",
    );

  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!Array.isArray(entry)) {
        appendExplicitHeaders(entry, snapshot);

        continue;
      }

      const [first, second] = entry;

      if (typeof first === "string") {
        snapshot[first.toLowerCase()] = String(second);
        continue;
      }

      if (first !== null && typeof first === "object" && Symbol.iterator in first) {
        for (const [name, headerValue] of first as Iterable<readonly [string, unknown]>)
          snapshot[name.toLowerCase()] = String(headerValue);
      }
    }

    return;
  }

  if (typeof value === "object") {
    for (const [name, entry] of Object.entries(value)) snapshot[name.toLowerCase()] = String(entry);
  }
}

function requireSnapshotSignature(signature: string | undefined): string {
  if (signature === undefined)
    throw new TypeError("Eden query request variant could not be identified.");

  return signature;
}

function createRouteFacade<Binder>(
  bound: object,
  bindOperation: Binder,
  bindRoute: (
    bound: object,
    bind: Binder,
    route: RouteEntry,
    captures: readonly PathCapture[],
  ) => unknown,
  lookup: FacadeLookup,
  routes: readonly RouteEntry[],
  pathSegments: readonly string[],
  captures: readonly PathCapture[],
  children?: ReadonlyMap<string, RoutePrefix>,
): object {
  const pathBuilder = (..._args: readonly unknown[]): unknown => undefined;

  return new Proxy(pathBuilder, {
    get(_target, property) {
      if (typeof property !== "string" || isReservedRouteProperty(property, pathSegments.length))
        return undefined;

      const route = findRouteForFacade(lookup, routes, pathSegments, property, captures);

      if (route) return bindRoute(bound, bindOperation, route, captures);

      const child = children?.get(property);

      return createRouteFacade(
        bound,
        bindOperation,
        bindRoute,
        lookup,
        child ? [...routes, ...child.routes] : routes,
        [...pathSegments, property],
        captures,
        child?.children,
      );
    },

    apply(_target, _thisArgument, args) {
      const provided = readPathParams(args[0]);
      const additions = nextDynamicCaptures(lookup, pathSegments, captures, provided, routes);

      return createRouteFacade(
        bound,
        bindOperation,
        bindRoute,
        lookup,
        routes,
        [...pathSegments, ...additions.map(({ name }) => `:${name}`)],
        [...captures, ...additions],
        additions.length === 0 ? children : undefined,
      );
    },
  });
}

// Distinguish literal ":id" from a capture without retaining owners or request values.
function facadeKey(
  segments: readonly string[],
  captures: readonly PathCapture[],
  selector: string | readonly string[],
): string {
  const positions = captures.map(({ pathIndex, name }) => [pathIndex, name]);

  return JSON.stringify([segments, positions, selector]);
}

function rememberMatch<T>(matches: Map<string, T>, key: string, value: T): void {
  if (matches.size >= 64) matches.clear();

  matches.set(key, value);
}

function findRouteForFacade(
  lookup: FacadeLookup,
  routes: readonly RouteEntry[],
  pathSegments: readonly string[],
  method: string,
  captures: readonly PathCapture[],
): RouteEntry | undefined {
  const upper = method.toUpperCase();

  if (!lookup.methods.has(upper) || routes.length === 0) return undefined;

  const key = facadeKey(pathSegments, captures, upper);
  const known = lookup.matches.get(key);

  if (known) return known;

  let candidates = routes;

  // Only optional parameters can change the spelling of a matched path.
  // Even an exact hit must pass the segment and capture checks below.
  if (lookup.optionalRoutes.length < routes.length) {
    const exact = lookup.byRoute.get(routeKey(pathFromSegments(pathSegments), upper));

    candidates =
      exact && !exact.path.includes("?")
        ? [exact, ...lookup.optionalRoutes]
        : lookup.optionalRoutes;
  }

  const matches = candidates.filter(
    (route) => route.method === upper && routePathMatches(route.path, pathSegments, captures),
  );

  if (matches.length > 1)
    throw new TypeError(
      `Eden route access is ambiguous for ${upper} ${pathFromSegments(pathSegments)}.`,
    );

  if (matches[0]) rememberMatch(lookup.matches, key, matches[0]);

  return matches[0];
}

function routePathMatches(
  routePath: string,
  pathSegments: readonly string[],
  captures: readonly PathCapture[],
): boolean {
  const routeSegments = routePath.split("/").filter(Boolean);
  const matchedPrefix = routePathPrefixPosition(routeSegments, pathSegments, captures);

  if (matchedPrefix === undefined) return false;

  for (let routeIndex = matchedPrefix; routeIndex < routeSegments.length; routeIndex++) {
    if (!isOptionalPathParameter(routeSegments[routeIndex]!)) return false;
  }

  return captures.length === pathSegments.filter((segment) => segment.startsWith(":")).length;
}

function nextDynamicCaptures(
  lookup: FacadeLookup,
  current: readonly string[],
  captures: readonly PathCapture[],
  provided: Readonly<Record<string, string | number>>,
  routes: readonly RouteEntry[],
): readonly PathCapture[] {
  const names = Object.keys(provided);

  if (names.length === 0) return [];

  const key = facadeKey(current, captures, names);
  const known = lookup.parameters.get(key);

  if (known)
    return known.map((name, offset) => ({
      pathIndex: current.length + offset,
      name,
      value: provided[name]!,
    }));

  const candidates: PathCapture[][] = [];

  for (const route of routes) {
    const routeSegments = route.path.split("/").filter(Boolean);
    const nextRouteIndex = routePathPrefixPosition(routeSegments, current, captures);

    if (nextRouteIndex === undefined) continue;

    const additions: PathCapture[] = [];
    const usedNames = new Set<string>();
    let pathIndex = current.length;

    for (let routeIndex = nextRouteIndex; routeIndex < routeSegments.length; routeIndex++) {
      const segment = routeSegments[routeIndex]!;

      if (!segment.startsWith(":")) break;

      const name = pathParameterName(segment);

      if (Object.hasOwn(provided, name) && !usedNames.has(name)) {
        additions.push({ pathIndex, name, value: provided[name]! });

        usedNames.add(name);

        pathIndex++;
        continue;
      }

      if (isOptionalPathParameter(segment)) continue;

      break;
    }

    if (!names.every((name) => usedNames.has(name))) continue;

    if (additions.length > 0) candidates.push(additions);
  }

  if (candidates.length === 0)
    throw new TypeError(
      `Eden path parameters do not match a route after ${pathFromSegments(current)}.`,
    );

  const byShape = new Map<string, readonly PathCapture[]>();

  for (const candidate of candidates) {
    const shape = JSON.stringify(candidate.map(({ pathIndex, name }) => [pathIndex, name]));

    byShape.set(shape, candidate);
  }

  if (byShape.size > 1)
    throw new TypeError(
      `Eden path parameter position is ambiguous after ${pathFromSegments(current)}.`,
    );

  const result = candidates[0]!;

  rememberMatch(
    lookup.parameters,
    key,
    result.map(({ name }) => name),
  );

  return result;
}

function routePathPrefixPosition(
  routeSegments: readonly string[],
  pathSegments: readonly string[],
  captures: readonly PathCapture[],
): number | undefined {
  let routeIndex = 0;

  for (let pathIndex = 0; pathIndex < pathSegments.length; pathIndex++) {
    const actual = pathSegments[pathIndex]!;
    let expected = routeSegments[routeIndex];

    while (
      expected !== undefined &&
      isOptionalPathParameter(expected) &&
      !pathSegmentMatches(expected, actual, pathIndex, captures)
    ) {
      routeIndex++;
      expected = routeSegments[routeIndex];
    }

    if (expected === undefined || !pathSegmentMatches(expected, actual, pathIndex, captures))
      return undefined;

    routeIndex++;
  }

  return routeIndex;
}

function pathSegmentMatches(
  routeSegment: string,
  pathSegment: string,
  pathIndex: number,
  captures: readonly PathCapture[],
): boolean {
  if (!routeSegment.startsWith(":"))
    return (
      routeSegment === pathSegment && !captures.some((capture) => capture.pathIndex === pathIndex)
    );

  const name = pathParameterName(routeSegment);

  return (
    pathSegment === `:${name}` &&
    captures.some((capture) => capture.pathIndex === pathIndex && capture.name === name)
  );
}

function pathParameterName(segment: string): string {
  return segment.slice(1).replace(/\?$/u, "");
}

function isOptionalPathParameter(segment: string): boolean {
  return segment.startsWith(":") && segment.endsWith("?");
}

function isReservedRouteProperty(property: string, pathDepth: number): boolean {
  return (
    property === "~path" ||
    (pathDepth === 0 && (property === "then" || property === "catch" || property === "finally"))
  );
}

function pathFromSegments(segments: readonly string[]): string {
  return segments.length === 0 ? "/" : `/${segments.join("/")}`;
}

function readPathParams(value: unknown): Readonly<Record<string, string | number>> {
  if (value === undefined) return {};

  if (!isNonArrayObject(value)) throw new TypeError("Eden path parameters must be an object.");

  const result: Record<string, string | number> = Object.create(null);

  for (const [name, entry] of Object.entries(value)) {
    if (typeof entry !== "string" && typeof entry !== "number")
      throw new TypeError(`Eden path parameter ${name} must be a string or number.`);

    result[name] = entry;
  }

  return result;
}

function bindRouteMember(
  bound: object,
  bind: BindOperation,
  route: RouteEntry,
  captures: readonly PathCapture[],
): unknown {
  const factory = bind(route.operation, (input): RouteInvocation => ({
    params: captures,
    request: normalizeRequest(input),
  }));

  return makeRouteMember(bound, factory, route);
}

function bindValidatedRouteMember(
  bound: object,
  bind: BindPolicyOperation,
  route: RouteEntry,
  captures: readonly PathCapture[],
  defaults: OperationSchemaSelection | undefined,
): unknown {
  const factory = bind(route.operation, {
    projectCall(input, options, assertCurrent) {
      const captured = captureCallOptions(defaults, options, assertCurrent);
      const schemas = captured.schemas;
      const hasValidation = schemas.input !== undefined || schemas.output !== undefined;

      return {
        input: {
          params: captures,
          request: hasValidation ? input : normalizeRequest(input),
          schemas,
        } satisfies RouteInvocation,
        options: captured.options,
      };
    },
  });

  return makeRouteMember(bound, factory, route);
}

function makeRouteMember(bound: object, factory: unknown, route: RouteEntry): unknown {
  if (typeof factory !== "function")
    throw new TypeError("Hesperia route operation is unavailable.");

  if (isReadMethod(route.method)) {
    return (...args: [request?: unknown, options?: unknown]): unknown =>
      Reflect.apply(factory, bound, args);
  }

  return () => {
    const task = Reflect.apply(factory, bound, []);

    if (task === null || typeof task !== "object")
      throw new TypeError("Hesperia mutation operation did not return a task.");

    const run = Reflect.get(task, "run");

    if (typeof run !== "function") throw new TypeError("Hesperia mutation task has no run method.");

    return Object.freeze({
      value: Reflect.get(task, "value"),
      pending: Reflect.get(task, "pending"),
      error: Reflect.get(task, "error"),
      status: Reflect.get(task, "status"),

      run(...args: [request?: unknown, options?: unknown]) {
        return Reflect.apply(run, task, args);
      },
    });
  };
}

function normalizeRequest(request: unknown): unknown {
  return request === undefined ? {} : request;
}

function readRouteCall(rawEnvelope: unknown): NativeCallSelection {
  if (!isNonArrayObject(rawEnvelope))
    throw new TypeError("Elysia native operation received an invalid invocation envelope.");

  const params = Reflect.get(rawEnvelope, "params");
  const request = Reflect.get(rawEnvelope, "request");
  const schemas = Reflect.get(rawEnvelope, "schemas");

  if (!Array.isArray(params) || !isNonArrayObject(schemas))
    throw new TypeError("Elysia native operation received an invalid invocation envelope.");

  const selection = schemas as OperationSchemaSelection;

  return {
    input: request,
    schemas: selection,
    replace: (input, completion) =>
      ({
        params: params as readonly PathCapture[],
        request: normalizeRequest(input),
        schemas: selection,
        completion,
      }) satisfies RouteInvocation,
  };
}

function completeNativeCall(input: RouteInvocation, request: Promise<unknown>): Promise<unknown> {
  const complete = input.completion?.complete;

  return complete === undefined ? request : request.then((value) => complete(value));
}

async function requestEden<Client extends object>(
  client: Client,
  route: AppRouteFact,
  input: RouteInvocation,
  abortSignal: AbortSignal,
  queryVariant?: QueryRequestVariant,
): Promise<unknown> {
  const method = resolveTreatyMethod(client, route, queryVariant?.params ?? input.params);
  const request = normalizeRequest(input.request);
  const options: RequestOptions = {
    query: queryVariant ? queryVariant.query : readProperty(request, "query"),
    headers: queryVariant ? queryVariant.headers : readProperty(request, "headers"),
    fetch: { signal: abortSignal },
  };
  let result: unknown;

  if (isReadMethod(route.method)) {
    result = await (method as (options: RequestOptions) => Promise<unknown>)(options);
  } else {
    result = await (method as (body: unknown, options: RequestOptions) => Promise<unknown>)(
      readProperty(request, "body"),
      options,
    );
  }

  return readTreatySuccess(result);
}

function resolveTreatyMethod<Client extends object>(
  client: Client,
  route: AppRouteFact,
  captures: readonly PathCapture[],
): unknown {
  let current: unknown = client;
  let captureIndex = 0;
  let pathIndex = 0;
  const segments = route.path.split("/").filter(Boolean);

  for (const segment of segments) {
    if (segment.startsWith(":")) {
      const name = pathParameterName(segment);
      const capture = captures[captureIndex];
      const matchesCurrentPosition =
        capture !== undefined && capture.pathIndex === pathIndex && capture.name === name;

      if (!matchesCurrentPosition && isOptionalPathParameter(segment)) continue;

      if (capture === undefined)
        throw new TypeError(`Missing Eden path parameter ${name} for ${route.path}.`);

      if (!matchesCurrentPosition)
        throw new TypeError(`Unexpected Eden path parameter ${capture.name} for ${route.path}.`);

      if (typeof current !== "function")
        throw new TypeError(`Eden path parameter ${name} cannot be applied at ${route.path}.`);

      current = (current as (value: Readonly<Record<string, string | number>>) => unknown)({
        [name]: capture.value,
      });
      captureIndex++;
      pathIndex++;
      continue;
    }

    current = readProperty(current, segment);
    pathIndex++;
  }

  if (captureIndex !== captures.length)
    throw new TypeError(`Unexpected Eden path parameters for ${route.path}.`);

  const methodName = treatyLowercaseMethods.has(route.method)
    ? route.method.toLowerCase()
    : route.method;
  const method = readProperty(current, methodName);

  if (typeof method !== "function")
    throw new TypeError(`The Treaty client does not expose ${route.method} ${route.path}.`);

  return method;
}

function readTreatySuccess(result: unknown): unknown {
  if (!isNonNullObject(result) || !("error" in result))
    throw new TypeError("Eden Treaty returned an invalid HTTP response result.");

  if (Reflect.get(result, "error") !== null) throw Reflect.get(result, "error");

  if (!("data" in result)) throw new TypeError("Eden Treaty success result has no data field.");

  return Reflect.get(result, "data");
}

function readProperty(value: unknown, property: PropertyKey): unknown {
  if ((typeof value !== "object" && typeof value !== "function") || value === null)
    throw new TypeError(`Cannot read ${String(property)} from a non-object value.`);

  return Reflect.get(value, property);
}
