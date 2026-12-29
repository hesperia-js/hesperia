import { ApolloClient, InMemoryCache } from "@apollo/client";
import { GraphQL17Alpha9Handler } from "@apollo/client/incremental";
import type {
  DefaultContext,
  ErrorPolicy,
  FetchPolicy,
  OperationVariables,
  TypedDocumentNode,
} from "@apollo/client";
import { CombinedGraphQLErrors } from "@apollo/client/errors";
import { ApolloLink } from "@apollo/client/link";
import { createMutation, createQuery, createStream } from "aeolia";
import type {
  CreateMutationInput,
  CreateQueryInput,
  CreateStreamInput,
  MutationDefinition,
  QueryDefinition,
  StreamDefinition,
} from "aeolia";
import { registerNativeQueryObservation, registerNativeQueryProfile } from "hesperia/runtime";
import type { NativeQueryDefinition, NativeQuerySchemas } from "hesperia/runtime";
import {
  createGraphQLCacheMissError,
  createGraphQLResultError,
  createResponseCaptureLink,
  isGraphQLExecutionResult,
} from "./response.ts";
import type { GraphQLProgress, GraphQLResult } from "./types.ts";
import { executeIncrementalQuery } from "./incremental.ts";
import { createCacheObservation } from "./native-observation.ts";
import { createSubscriptionLink, openGraphQLSubscription } from "./subscription.ts";

/** Configuration for a GraphQL operation-definition factory. */
export interface GraphQLClientOptions {
  /**
   * Native Apollo transport chain. For incremental queries, Hesperia owns each
   * ObservableQuery it creates. The supplied link must not refetch, reobserve,
   * reset or stop those instances. Links may forward and transform responses.
   */
  readonly link: ApolloLink;
  /**
   * Native context for this factory's security and representation scope.
   * Keep response-relevant values stable while a graph can reuse its queries.
   * Rebuild or reset that graph when its authority changes. Request cancellation
   * and capture metadata override the corresponding native context fields.
   */
  readonly context?: DefaultContext;
  /** Default native query error policy. Defaults to `all`. */
  readonly queryErrorPolicy?: ErrorPolicy;
  /** Default native mutation error policy. Defaults to `none`. */
  readonly mutationErrorPolicy?: ErrorPolicy;
  /** Default native subscription error policy. Defaults to `none`. */
  readonly subscriptionErrorPolicy?: ErrorPolicy;
  /**
   * Use this caller-owned cache for observations of committed query results.
   * Incremental requests require the effective fetch policy to be no-cache.
   */
  readonly nativeCache?: GraphQLNativeCacheOptions;
  /** Opt into Apollo's GraphQL 17 incremental response profile. */
  readonly experimentalIncremental?: GraphQLIncrementalOptions;
}

/** The experimental multipart response profile used by this factory. */
export interface GraphQLIncrementalOptions {
  /** GraphQL 17's `pending`/`incremental`/`completed` response format. */
  readonly profile: "graphql17-v0.2";
}

/** Explicit native cache selection for this factory's fixed context. */
export interface GraphQLNativeCacheOptions {
  /** Caller-owned Apollo cache for base-layer observations and native query policies. */
  readonly cache: InMemoryCache;
  /**
   * Finite Apollo query policy: cache-first, cache-only, network-only or no-cache.
   * Incremental queries require no-cache. Defaults to no-cache.
   */
  readonly fetchPolicy?: FetchPolicy;
}

/**
 * A typed GraphQL query declaration with Aeolia's ordinary key, freshness,
 * snapshot and equality options. The key must include every response-relevant
 * input dimension within the factory's fixed context scope.
 * @typeParam TData - The document's result data.
 * @typeParam TVariables - The document's native variables.
 * @typeParam TKey - The nonempty Aeolia key returned for those variables.
 */
export type GraphQLQueryOptions<
  TData,
  TVariables extends OperationVariables,
  TKey extends string = string,
  Progress = never,
> = Omit<CreateQueryInput<TVariables, GraphQLResult<TData>, TKey, Progress>, "fetch"> & {
  /** Typed native query document. Variables are borrowed under ordinary query rules. */
  readonly document: TypedDocumentNode<TData, TVariables>;
  /** Explicit native error policy for this declaration, overriding the factory default. */
  readonly errorPolicy?: ErrorPolicy;
};

/**
 * Schemas retained for Hesperia's query projection. A complete Watch event
 * supplies a fresh data-only envelope to the same output schema used for fetches.
 * Native Store options continue to apply to raw GraphQL envelopes.
 */
export type GraphQLProfileQueryOptions<
  TData,
  TVariables extends OperationVariables,
  TKey extends string = string,
  Raw = TVariables,
  Completed = GraphQLResult<TData>,
  Progress = never,
> = GraphQLQueryOptions<TData, TVariables, TKey, Progress> & {
  /** Exact input/output schema instances retained by the query profile. */
  readonly validation: NativeQuerySchemas<
    NoInfer<TVariables>,
    NoInfer<GraphQLResult<TData>>,
    Raw,
    Completed
  >;
};

/**
 * A typed GraphQL mutation declaration. Its ordinary Aeolia `affects` array
 * declares the selected query effects and predictions; none are inferred.
 * @typeParam TData - The document's result data.
 * @typeParam TVariables - The document's native variables.
 */
export type GraphQLMutationOptions<TData, TVariables extends OperationVariables> = Omit<
  CreateMutationInput<TVariables, GraphQLResult<TData>>,
  "run"
> & {
  /** Typed native mutation document. */
  readonly document: TypedDocumentNode<TData, TVariables>;
  /** Explicit native error policy for this declaration, overriding the factory default. */
  readonly errorPolicy?: ErrorPolicy;
};

/**
 * A typed incoming subscription with an ordinary Aeolia key and value options.
 * The supplied native link owns transport configuration; each opened keyed
 * stream owns one native subscription, independently of the shared socket.
 * @typeParam TData - The document's result data.
 * @typeParam TVariables - The document's native variables.
 * @typeParam TKey - The nonempty stream key derived from those variables.
 */
export type GraphQLSubscriptionOptions<
  TData,
  TVariables extends OperationVariables,
  TKey extends string = string,
> = Omit<CreateStreamInput<TVariables, GraphQLResult<TData>, TKey>, "open"> & {
  /** Typed native subscription document. */
  readonly document: TypedDocumentNode<TData, TVariables>;
  /** Native event error policy, overriding the factory's subscription default. */
  readonly errorPolicy?: ErrorPolicy;
};

type GraphQLProgressFor<TData, Incremental extends boolean> = [Incremental] extends [true]
  ? GraphQLProgress<TData>
  : never;

type GraphQLObservedMode<NativeCache extends boolean> = NativeCache extends true
  ? "observed"
  : "input";

type GraphQLQueryDefinition<
  TData,
  TVariables extends OperationVariables,
  TKey extends string,
  NativeCache extends boolean,
  Progress,
> = NativeCache extends true
  ? NativeQueryDefinition<
      TVariables,
      GraphQLResult<TData>,
      TKey,
      TVariables,
      GraphQLResult<TData>,
      Progress,
      "observed"
    >
  : QueryDefinition<TVariables, GraphQLResult<TData>, TKey, Progress>;

/**
 * Builds Aeolia definitions over one owned native client.
 * Declaring an operation performs no request. Put definitions in a public
 * Aeolia contract/graph and adapt that same pair with `hesperia/aeolia`.
 * @typeParam Incremental - Whether this factory enables incremental progress.
 * @typeParam NativeCache - Whether plain query definitions include a cache Watch.
 */
export interface GraphQLClient<
  Incremental extends boolean = false,
  NativeCache extends boolean = false,
> {
  /** The Store keeps the envelope while the owner-bound view exposes validated output. */
  query<
    TData,
    TVariables extends OperationVariables,
    TKey extends string,
    Raw = TVariables,
    Completed = GraphQLResult<TData>,
  >(
    options: GraphQLProfileQueryOptions<
      TData,
      TVariables,
      TKey,
      Raw,
      Completed,
      GraphQLProgressFor<TData, Incremental>
    > & {
      readonly validation: {
        readonly output: NonNullable<
          NativeQuerySchemas<TVariables, GraphQLResult<TData>, Raw, Completed>["output"]
        >;
      };
    },
  ): NativeQueryDefinition<
    TVariables,
    GraphQLResult<TData>,
    TKey,
    Raw,
    Completed,
    GraphQLProgressFor<TData, Incremental>,
    "derived"
  >;
  /** An input schema does not change the raw result domain. */
  query<TData, TVariables extends OperationVariables, TKey extends string, Raw = TVariables>(
    options: GraphQLProfileQueryOptions<
      TData,
      TVariables,
      TKey,
      Raw,
      GraphQLResult<TData>,
      GraphQLProgressFor<TData, Incremental>
    > & { readonly validation: { readonly output?: undefined } },
  ): NativeQueryDefinition<
    TVariables,
    GraphQLResult<TData>,
    TKey,
    Raw,
    GraphQLResult<TData>,
    GraphQLProgressFor<TData, Incremental>,
    GraphQLObservedMode<NativeCache>
  >;
  query<
    TData,
    TVariables extends OperationVariables,
    TKey extends string,
    Raw = TVariables,
    Completed = GraphQLResult<TData>,
  >(
    options: GraphQLProfileQueryOptions<
      TData,
      TVariables,
      TKey,
      Raw,
      Completed,
      GraphQLProgressFor<TData, Incremental>
    >,
  ): NativeQueryDefinition<
    TVariables,
    GraphQLResult<TData>,
    TKey,
    Raw,
    Completed,
    GraphQLProgressFor<TData, Incremental>,
    GraphQLObservedMode<NativeCache> | "derived"
  >;
  /**
   * Declare a query whose value is the available execution envelope.
   * Field errors resolve by default; errors before execution reject. Explicit
   * native error policies retain their meanings. Transport/decode/cancellation
   * failures remain failures and do not commit a new query value.
   * @param options - Typed document and ordinary query declaration options.
   * @returns A dormant public Aeolia query definition.
   */
  query<TData, TVariables extends OperationVariables, TKey extends string>(
    options: GraphQLQueryOptions<TData, TVariables, TKey, GraphQLProgressFor<TData, Incremental>>,
  ): GraphQLQueryDefinition<
    TData,
    TVariables,
    TKey,
    NativeCache,
    GraphQLProgressFor<TData, Incremental>
  >;
  /**
   * Declare a finite mutation. Execution errors reject by default, preserving
   * the available envelope on an ordinary Error and the native error as cause.
   * Failed mutations use Aeolia's existing prediction/effect failure rules;
   * rejection does not mean a backend write was rolled back.
   * @param options - Typed document and explicitly declared effects.
   * @returns A dormant public Aeolia mutation definition.
   */
  mutation<TData, TVariables extends OperationVariables>(
    options: GraphQLMutationOptions<TData, TVariables>,
  ): MutationDefinition<TVariables, GraphQLResult<TData>>;
  /**
   * Declare an incoming subscription. Declaration does not open an operation.
   * A graph opens one native subscription for each shared keyed stream session.
   * Execution-error events remain nonterminal: `none` omits their data, `all`
   * retains partial data and errors, and `ignore` omits execution errors.
   * A protocol or transport error fails the source under every policy.
   * Returning its iterator or aborting that session unsubscribes the operation.
   * The caller owns socket configuration and disposal.
   * @param options - Typed document, shared key and native event error policy.
   * @returns A dormant public Aeolia stream definition.
   */
  subscription<TData, TVariables extends OperationVariables, TKey extends string>(
    options: GraphQLSubscriptionOptions<TData, TVariables, TKey>,
  ): StreamDefinition<TVariables, GraphQLResult<TData>, TKey>;
  /**
   * Stop the owned Apollo client and active Watches after disposing its graphs.
   * Repeated calls are harmless. Later definition callbacks reject without
   * starting native work. This is not proof of remote rollback or cancellation.
   */
  stop(): void;
}

/**
 * Create typed GraphQL definitions using an adapter-owned Apollo Client.
 *
 * Aeolia owns Query Stores and declared mutation effects. Apollo queries use
 * the selected cache policy and default to no-cache. Mutations use no-cache.
 * The supplied link and context are never copied from an opaque existing client.
 * The response link retains successful query extensions before native result
 * transformation. Different authority contexts require correctly scoped graphs.
 *
 * @param options - Native link, explicit fixed context and error-policy defaults.
 * @returns A dormant definition factory. Dispose its graphs before calling `stop`.
 * @throws A TypeError for an unsupported error policy or incremental profile.
 */
export function createGraphQLClient(
  options: GraphQLClientOptions & {
    readonly nativeCache: GraphQLNativeCacheOptions;
    readonly experimentalIncremental: GraphQLIncrementalOptions;
  },
): GraphQLClient<true, true>;
export function createGraphQLClient(
  options: GraphQLClientOptions & {
    readonly nativeCache: GraphQLNativeCacheOptions;
    readonly experimentalIncremental?: undefined;
  },
): GraphQLClient<false, true>;
export function createGraphQLClient(
  options: GraphQLClientOptions & {
    readonly nativeCache?: undefined;
    readonly experimentalIncremental: GraphQLIncrementalOptions;
  },
): GraphQLClient<true, false>;
export function createGraphQLClient(
  options: GraphQLClientOptions & {
    readonly nativeCache?: undefined;
    readonly experimentalIncremental?: undefined;
  },
): GraphQLClient<false, false>;
export function createGraphQLClient(options: GraphQLClientOptions): GraphQLClient<boolean, boolean>;
export function createGraphQLClient(
  options: GraphQLClientOptions,
): GraphQLClient<boolean, boolean> {
  const captureLink = createResponseCaptureLink();
  const context = { ...options.context };
  const queryPolicy = checkPolicy(options.queryErrorPolicy ?? "all");
  const mutationPolicy = checkPolicy(options.mutationErrorPolicy ?? "none");
  const subscriptionPolicy = checkPolicy(options.subscriptionErrorPolicy ?? "none");
  const cache = options.nativeCache?.cache;
  const configuredFetchPolicy = options.nativeCache?.fetchPolicy;
  const nativeQueryFetchPolicy = checkFetchPolicy(
    configuredFetchPolicy === undefined ? "no-cache" : configuredFetchPolicy,
  );
  const incrementalEnabled = checkIncrementalProfile(options.experimentalIncremental) !== undefined;

  if (incrementalEnabled && nativeQueryFetchPolicy !== "no-cache")
    throw new TypeError(
      "Incremental GraphQL queries require nativeCache.fetchPolicy to be no-cache",
    );

  const terminations = new Set<() => void>();
  const native = new ApolloClient({
    link: ApolloLink.from([captureLink.link, createSubscriptionLink(), options.link]),
    cache: cache ?? new InMemoryCache(),
    queryDeduplication: false,
    devtools: { enabled: false },
    ...(incrementalEnabled ? { incrementalHandler: new GraphQL17Alpha9Handler() } : {}),
  });
  let stopped = false;

  async function request<TData, TVariables extends OperationVariables>(
    kind: "query" | "mutation",
    document: TypedDocumentNode<TData, TVariables>,
    variables: TVariables,
    abortSignal: AbortSignal,
    policy: ErrorPolicy,
    reportProgress?: (value: GraphQLProgress<TData>) => void,
  ): Promise<GraphQLResult<TData>> {
    if (stopped) throw new Error("The GraphQL client has been stopped");

    abortSignal.throwIfAborted();

    const capture = captureLink.createCapture<TData>(context);
    const requestContext: DefaultContext = {
      ...context,
      ...capture.context,
      queryDeduplication: false,
      fetchOptions: { ...context.fetchOptions, signal: abortSignal },
    };

    try {
      if (kind === "query" && incrementalEnabled) {
        if (!reportProgress)
          throw new Error("Incremental GraphQL queries require an Aeolia progress reporter");

        return await executeIncrementalQuery({
          client: native,
          document,
          variables,
          context: requestContext,
          abortSignal,
          errorPolicy: policy,
          capture,
          fetchPolicy: "no-cache",
          reportProgress,
        });
      }

      const result =
        kind === "query"
          ? await native.query<TData, TVariables>({
              query: document,
              variables,
              context: requestContext,
              fetchPolicy: nativeQueryFetchPolicy,
              errorPolicy: policy,
            })
          : await native.mutate<TData, TVariables>({
              mutation: document,
              variables,
              context: requestContext,
              fetchPolicy: "no-cache",
              errorPolicy: policy,
            });

      abortSignal.throwIfAborted();

      const linkState = capture.getLinkState();

      if (kind === "query" && linkState.status === "error") {
        if (policy === "ignore")
          throw createGraphQLResultError(
            "The GraphQL request did not produce an execution result",
            undefined,
            linkState.error,
          );

        throw linkState.error;
      }

      if (result.error && !CombinedGraphQLErrors.is(result.error)) throw result.error;

      const captured = capture.getResult();

      if (kind === "query" && linkState.invocationCount > 1)
        throw createGraphQLResultError(
          "The GraphQL query reused its Link capture",
          undefined,
          result.error,
        );

      if (kind === "query" && captured !== undefined && linkState.status !== "complete")
        throw createGraphQLResultError(
          "The GraphQL response stream did not complete",
          applyPolicy(captured, policy),
          result.error,
        );

      if (
        kind === "query" &&
        captured === undefined &&
        linkState.status === "not-started" &&
        !result.error
      ) {
        if (nativeQueryFetchPolicy === "cache-only" && result.data === undefined) {
          throw createGraphQLCacheMissError();
        }

        if (
          (nativeQueryFetchPolicy === "cache-first" || nativeQueryFetchPolicy === "cache-only") &&
          result.data !== undefined
        ) {
          return { data: result.data };
        }
      }

      const envelope = captured && applyPolicy(captured, policy);

      if (!envelope || !isGraphQLExecutionResult(envelope)) {
        throw createGraphQLResultError(
          "The GraphQL request did not produce an execution result",
          envelope,
          policy === "ignore" ? undefined : result.error,
        );
      }

      return envelope;
    } catch (cause) {
      abortSignal.throwIfAborted();

      if (CombinedGraphQLErrors.is(cause)) {
        const available = capture.getResult() ?? {
          ...(cause.data === undefined ? {} : { data: cause.data as TData | null }),
          errors: cause.errors,
          extensions: cause.extensions,
        };

        throw createGraphQLResultError(cause.message, applyPolicy(available, policy), cause);
      }

      throw cause;
    } finally {
      capture.dispose();
    }
  }

  const client = {
    query<
      TData,
      TVariables extends OperationVariables,
      TKey extends string,
      Raw = TVariables,
      Completed = GraphQLResult<TData>,
    >(
      input: GraphQLQueryOptions<TData, TVariables, TKey, GraphQLProgress<TData>> & {
        readonly validation?: NativeQuerySchemas<TVariables, GraphQLResult<TData>, Raw, Completed>;
      },
    ) {
      const { document, errorPolicy = queryPolicy, validation, ...definition } = input;
      const policy = checkPolicy(errorPolicy);

      const query = createQuery<TVariables, GraphQLResult<TData>, TKey, GraphQLProgress<TData>>({
        ...definition,
        fetch: (variables, { abortSignal, reportProgress }) =>
          request("query", document, variables, abortSignal, policy, reportProgress),
      });

      if (cache !== undefined) {
        const representation = Object.freeze({ document, context });
        const observation = createCacheObservation(cache, document, native, representation, {
          stopped: () => stopped,
          terminations,
        });

        return registerNativeQueryObservation(query, { ...observation, schemas: validation });
      }

      return validation === undefined ? query : registerNativeQueryProfile(query, validation);
    },
    mutation<TData, TVariables extends OperationVariables>(
      input: GraphQLMutationOptions<TData, TVariables>,
    ) {
      const { document, errorPolicy = mutationPolicy, ...definition } = input;
      const policy = checkPolicy(errorPolicy);

      return createMutation({
        ...definition,
        run: (variables, { abortSignal }) =>
          request("mutation", document, variables, abortSignal, policy),
      });
    },
    subscription<TData, TVariables extends OperationVariables, TKey extends string>(
      input: GraphQLSubscriptionOptions<TData, TVariables, TKey>,
    ): StreamDefinition<TVariables, GraphQLResult<TData>, TKey> {
      const { document, errorPolicy = subscriptionPolicy, ...definition } = input;
      const policy = checkPolicy(errorPolicy);

      return createStream<TVariables, GraphQLResult<TData>, TKey>({
        ...definition,
        open(variables, { abortSignal }) {
          if (stopped) throw new Error("The GraphQL client has been stopped");

          return openGraphQLSubscription(
            native,
            document,
            variables,
            abortSignal,
            policy,
            context,
            terminations,
          );
        },
      });
    },
    stop() {
      if (stopped) return;

      stopped = true;
      const failures: unknown[] = [];

      for (const terminate of terminations) {
        try {
          terminate();
        } catch (cause) {
          failures.push(cause);
        }
      }

      try {
        native.stop();
      } catch (cause) {
        if (failures.length === 0) throw cause;
        failures.push(cause);
      }

      if (failures.length > 0)
        throw new AggregateError(
          failures,
          "The GraphQL client could not release every native resource",
        );
    },
  };

  return client as unknown as GraphQLClient<boolean, boolean>;
}

function checkIncrementalProfile(
  options: GraphQLIncrementalOptions | undefined,
): GraphQLIncrementalOptions["profile"] | undefined {
  if (options === undefined) return undefined;
  const profile =
    options !== null && typeof options === "object" ? Reflect.get(options, "profile") : undefined;

  if (profile !== "graphql17-v0.2")
    throw new TypeError(`Unsupported GraphQL incremental profile: ${String(profile)}`);

  return profile;
}

function checkFetchPolicy(policy: unknown): FetchPolicy {
  if (
    policy !== "cache-first" &&
    policy !== "cache-only" &&
    policy !== "network-only" &&
    policy !== "no-cache"
  ) {
    throw new TypeError("Unsupported GraphQL native cache fetch policy: " + String(policy));
  }

  return policy;
}

function checkPolicy(policy: ErrorPolicy): ErrorPolicy {
  if (policy !== "all" && policy !== "none" && policy !== "ignore") {
    throw new TypeError(`Unsupported GraphQL error policy: ${String(policy)}`);
  }

  return policy;
}

function applyPolicy<TData>(
  result: GraphQLResult<TData>,
  policy: ErrorPolicy,
): GraphQLResult<TData> {
  if (policy !== "ignore") return result;

  const { errors: _ignored, ...available } = result;

  return available;
}

export type { GraphQLProgress, GraphQLResult, GraphQLResultError } from "./types.ts";
