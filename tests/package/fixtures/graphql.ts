import { affects, createGraph, defineContract } from "aeolia";
import type { MutationDefinition, QueryDefinition, StoreOptions, StreamDefinition } from "aeolia";
import { ApolloClient } from "@apollo/client";
import type { TypedDocumentNode } from "@apollo/client";
import type { HttpLink } from "@apollo/client/link/http";
import { parse } from "graphql";
import {
  graphqlBrowser,
  type GraphQLBrowserBuild,
  type GraphQLBrowserDependencyInput,
} from "@hesperia/graphql/browser-build";
import {
  GraphQLNativeOptimismCache,
  createGraphQLNativeOptimismApolloDriver,
  createGraphQLNativeOptimismDirectCacheDriver,
  createGraphQLNativeOptimismGraph,
  createGraphQLNativeOptimismWriter,
  enrollGraphQLNativeOptimismQuery,
} from "@hesperia/graphql";
import type {
  GraphQLNativeOptimismCarrier,
  GraphQLNativeOptimismDriver,
  GraphQLNativeOptimismEffect,
  GraphQLNativeOptimismGraph,
  PreparedGraphQLNativeOptimism,
} from "@hesperia/graphql";
import type { NativeQuerySchemas, Owner } from "hesperia/runtime";
import {
  createGraphQLClient,
  type GraphQLClient,
  type GraphQLClientOptions,
  type GraphQLProgress,
  type GraphQLResult,
  type GraphQLResultError,
  type GraphQLNativeCacheOptions,
  type GraphQLProfileQueryOptions,
  type GraphQLSubscriptionOptions,
} from "@hesperia/graphql/client";
import { withAeolia } from "hesperia/aeolia";
import type {
  Feed,
  FeedProjection,
  QueryProgressProject,
  QueryProgressStatus,
  QueryProgressView,
} from "hesperia/aeolia";

export async function browserSources(application: string): Promise<ReadonlyMap<string, string>> {
  const selection: GraphQLBrowserBuild = graphqlBrowser();
  const inputs: readonly GraphQLBrowserDependencyInput[] =
    await selection.prepareBrowserInputs(application);

  return new Map(inputs.map(({ filename, browser }) => [filename, browser] as const));
}

type EchoVariables = { readonly value: string };

type EchoData = { readonly echo: string };

type ProductVariables = { readonly id: string };

type ProductData = {
  readonly product: {
    readonly id: string;
    readonly details: { readonly description: string };
  } | null;
};

type WriteVariables = { readonly value: string };

type WriteData = {
  readonly writeThenFail: { readonly value: string; readonly failure: string | null } | null;
};

type MessageVariables = { readonly channel: string };

type MessageData = {
  readonly messageAdded: { readonly id: string; readonly text: string } | null;
};

type WrongMessageData = { readonly messageAdded: string };

type WrongMessageKeyDefinition = StreamDefinition<
  MessageVariables,
  GraphQLResult<MessageData>,
  `room/${string}`
>;

type WrongWriteResult = GraphQLResult<{ readonly writeThenFail: string }>;

const echoDocument = parse(`
  query Echo($value: String!) {
    echo(value: $value)
  }
`) as TypedDocumentNode<EchoData, EchoVariables>;

const productDocument = parse(`
  query IncrementalProduct($id: ID!) {
    product(id: $id) {
      id
      details {
        ... @defer {
          description
        }
      }
    }
  }
`) as TypedDocumentNode<ProductData, ProductVariables>;

const writeDocument = parse(`
  mutation WriteThenFail($value: String!) {
    writeThenFail(value: $value) {
      value
      failure
    }
  }
`) as TypedDocumentNode<WriteData, WriteVariables>;

const messageDocument = parse(`
  subscription MessageAdded($channel: String!) {
    messageAdded(channel: $channel) {
      id
      text
    }
  }
`) as TypedDocumentNode<MessageData, MessageVariables>;

const checkPreparedOperation = (
  prepared: PreparedGraphQLNativeOptimism<GraphQLResult<WriteData>>,
): void => {
  const operation = prepared.operation;
  const result: Promise<GraphQLResult<WriteData>> = operation.result;
  const raw: Promise<GraphQLResult<WriteData>> | undefined = operation.raw;
  const actual: Promise<GraphQLResult<WriteData>> | undefined = operation.actual;
  const protocolFailure: { readonly cause: unknown } | undefined = operation.protocolFailure;

  // @ts-expect-error Query validation has no separate mutation handle
  void operation.bound;
  const retirement: Promise<void> | undefined = operation.retirement;
  const retirementFailure: { readonly cause: unknown } | undefined = operation.retirementFailure;
  // @ts-expect-error raw is absent until the original raw member returns
  const requiredRaw: Promise<GraphQLResult<WriteData>> = operation.raw;

  void [result, raw, actual, protocolFailure, retirement, retirementFailure, requiredRaw];
};

export function checkPublishedGraphQLTypes(link: HttpLink): void {
  const graphql = createGraphQLClient({ link, subscriptionErrorPolicy: "none" });
  const incrementalGraphql = createGraphQLClient({
    link,
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });
  const defaultClient: GraphQLClient<false, false> = graphql;
  const incrementalClient: GraphQLClient<true> = incrementalGraphql;
  // @ts-expect-error an ordinary client does not promise native-cache registration
  const invalidCacheClient: GraphQLClient<false, true> = graphql;
  const broadFactoryOptions: GraphQLClientOptions = {
    link,
    experimentalIncremental: { profile: "graphql17-v0.2" },
  };
  const broadGraphql = createGraphQLClient(broadFactoryOptions);
  const echo = defaultClient.query({
    name: "consumer.echo",
    document: echoDocument,
    key: ({ value }) => value,
  });
  const write = graphql.mutation({
    name: "consumer.write",
    document: writeDocument,
    affects: [
      affects(echo, {
        select: ({ value }) => ({ value }),
        on: "revalidate",
      }),
    ],
  });
  const messageOptions: GraphQLSubscriptionOptions<
    MessageData,
    MessageVariables,
    `channel/${string}`
  > = {
    name: "consumer.messageAdded",
    document: messageDocument,
    key: ({ channel }) => `channel/${channel}`,
    errorPolicy: "all",
    equals: (left, right) =>
      left.data?.messageAdded?.id === right.data?.messageAdded?.id &&
      left.errors?.length === right.errors?.length &&
      left.extensions?.cursor === right.extensions?.cursor,
  };
  const messages = graphql.subscription(messageOptions);
  const messageDefinition: StreamDefinition<
    MessageVariables,
    GraphQLResult<MessageData>,
    `channel/${string}`
  > = messages;
  // @ts-expect-error a subscription key retains its declared literal pattern
  const wrongMessageKey: WrongMessageKeyDefinition = messages;
  const contract = defineContract({
    namespace: "consumer",
    operations: { echo, write, messages },
  });
  const graph = createGraph({ contract });
  const api = withAeolia(graph, contract);
  const queryView = api.echo({ value: "Ada" });
  const result: GraphQLResult<EchoData> | undefined = queryView.value();
  // @ts-expect-error finite queries do not expose a progress projection

  queryView.project();

  const broadProduct = broadGraphql.query({
    name: "consumer.broad-incremental-product",
    document: productDocument,
    key: ({ id }) => `product/${id}` as const,
  });
  const broadProductDefinition: QueryDefinition<
    ProductVariables,
    GraphQLResult<ProductData>,
    `product/${string}`,
    never
  > = broadProduct;
  const broadContract = defineContract({
    namespace: "consumer-broad-incremental",
    operations: { product: broadProduct },
  });
  const broadGraph = createGraph({ contract: broadContract });
  const broadApi = withAeolia(broadGraph, broadContract);
  // @ts-expect-error a broad boolean capability cannot promise an incremental producer

  broadApi.product({ id: "p-1" }).project();

  const incrementalProduct = incrementalClient.query({
    name: "consumer.incremental-product",
    document: productDocument,
    key: ({ id }) => `product/${id}` as const,
  });
  const incrementalDefinition: QueryDefinition<
    ProductVariables,
    GraphQLResult<ProductData>,
    `product/${string}`,
    GraphQLProgress<ProductData>
  > = incrementalProduct;
  const incrementalContract = defineContract({
    namespace: "consumer-incremental",
    operations: { product: incrementalProduct },
  });
  const incrementalGraph = createGraph({ contract: incrementalContract });
  const incrementalApi = withAeolia(incrementalGraph, incrementalContract);
  const incrementalView = incrementalApi.product({ id: "p-1" });
  const progressProject: QueryProgressProject<GraphQLProgress<ProductData>> =
    incrementalView.project;
  const progressView = incrementalView.project();
  const typedProgressView: QueryProgressView<GraphQLProgress<ProductData> | undefined> =
    progressView;
  const progressValue: GraphQLProgress<ProductData> | undefined = progressView.value();
  const progressDataState: "streaming" | "empty" | "complete" | undefined =
    progressValue?.dataState;
  const emptyProgressData: null | undefined =
    progressValue?.dataState === "empty" ? progressValue.data : undefined;

  void [progressDataState, emptyProgressData];
  const partialProductId: string | undefined = progressValue?.data?.product?.id;
  const progressPending: boolean = progressView.pending();
  const progressError: unknown = progressView.error();
  const progressStatus: QueryProgressStatus = progressView.status();
  const completeProduct: GraphQLResult<ProductData> | undefined = incrementalView.value();
  const progressHistory = incrementalView.project({ kind: "accumulate", max: 3 });
  const historyValues: readonly GraphQLProgress<ProductData>[] = progressHistory.value();
  const progressReduction = incrementalView.project({
    kind: "reduce",
    initial: "",
    step: (current, progress) => {
      switch (progress.dataState) {
        case "streaming":
          return current + ".";
        case "empty": {
          const emptyData: null = progress.data;

          return current + (emptyData === null ? "?" : "!");
        }
        case "complete":
          return current + "!";
        default: {
          const exhaustive: never = progress;

          return exhaustive;
        }
      }
    },
  });
  const reductionValue: string = progressReduction.value();

  // @ts-expect-error partial progress cannot be consumed as the completed result
  const partialAsComplete: GraphQLResult<ProductData> | undefined = progressView.value();

  // @ts-expect-error query progress is a read-only non-awaitable view
  const awaitableProgress: PromiseLike<GraphQLProgress<ProductData>> = progressView;
  const rawMessages = graph.api.messages({ channel: "native" });
  const rawMessage: GraphQLResult<MessageData> | undefined = rawMessages.value.get();
  const messageFeed: Feed<GraphQLResult<MessageData>> = api.messages({ channel: "native" });
  const feedMessage: GraphQLResult<MessageData> | undefined = messageFeed.value();
  const messageHistory = messageFeed.project({ kind: "accumulate", max: 3 });
  const typedMessageHistory: FeedProjection<
    GraphQLResult<MessageData>,
    readonly GraphQLResult<MessageData>[]
  > = messageHistory;
  const latestHistoryMessage: GraphQLResult<MessageData> | undefined =
    typedMessageHistory.value()[0];
  const task = api.write();
  const mutationResult: PromiseLike<GraphQLResult<WriteData>> = task.run({ value: "Ada" });

  // @ts-expect-error the GraphQL document requires its variables
  api.echo();

  // @ts-expect-error GraphQL variable types come from the typed document
  api.echo({ value: 42 });

  // @ts-expect-error the mutation document requires its variables
  task.run();

  // @ts-expect-error mutation variable types come from the typed document
  task.run({ value: 42 });

  // @ts-expect-error the subscription document requires its variables
  api.messages({});

  // @ts-expect-error subscription variables come from the typed document
  api.messages({ channel: 42 });

  // @ts-expect-error the Hesperia feed retains the complete subscription envelope type
  const wrongMessageResult: GraphQLResult<WrongMessageData> | undefined = messageFeed.value();

  // @ts-expect-error the mutation result retains its complete data shape
  const wrongMutationResult: PromiseLike<WrongWriteResult> = task.run({ value: "Ada" });

  const failureResult = (
    error: GraphQLResultError<WriteData>,
  ): GraphQLResult<WriteData> | undefined => error.result;

  void [
    invalidCacheClient,
    messageDefinition,
    wrongMessageKey,
    rawMessage,
    feedMessage,
    latestHistoryMessage,
    result,
    incrementalDefinition,
    broadProductDefinition,
    progressProject,
    typedProgressView,
    partialProductId,
    progressDataState,
    progressPending,
    progressError,
    progressStatus,
    completeProduct,
    historyValues,
    reductionValue,
    partialAsComplete,
    awaitableProgress,
    mutationResult,
    wrongMessageResult,
    wrongMutationResult,
    failureResult,
  ];

  graph.dispose();
  broadGraph.dispose();
  incrementalGraph.dispose();
  graphql.stop();
  broadGraphql.stop();
  incrementalGraphql.stop();
}

export function checkPublishedNativeCacheTypes(link: HttpLink): void {
  const nativeCache: GraphQLNativeCacheOptions = { cache: new GraphQLNativeOptimismCache() };
  const graphql = createGraphQLClient({ link, nativeCache });
  const typedCacheClient: GraphQLClient<false, true> = graphql;
  const both: GraphQLClient<true, true> = createGraphQLClient({
    link,
    nativeCache,
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });
  const cacheOnly = typedCacheClient.query({
    name: "consumer.cached-no-progress",
    document: productDocument,
    key: ({ id }) => `cached/${id}` as const,
  });
  const completeOnly: QueryDefinition<
    ProductVariables,
    GraphQLResult<ProductData>,
    `cached/${string}`,
    never
  > = cacheOnly;

  type CachedEchoOptions = GraphQLProfileQueryOptions<
    EchoData,
    EchoVariables,
    `cache/${string}`,
    string,
    number
  >;

  const options: CachedEchoOptions & {
    readonly validation: Required<CachedEchoOptions["validation"]>;
  } = {
    name: "consumer.cached-echo",
    document: echoDocument,
    key: ({ value }) => `cache/${value}`,
    equals: (left, right) => left.data?.echo === right.data?.echo,
    validation: {
      input: {
        "~standard": {
          version: 1,
          vendor: "consumer",
          validate: (value) =>
            typeof value === "string"
              ? { value: { value: value.trim() } }
              : { issues: [{ message: "expected text" }] },
        },
      },
      output: {
        "~standard": {
          version: 1,
          vendor: "consumer",
          validate(value) {
            const data =
              typeof value === "object" && value !== null ? Reflect.get(value, "data") : undefined;
            const echo =
              typeof data === "object" && data !== null ? Reflect.get(data, "echo") : undefined;

            return typeof echo === "string"
              ? { value: echo.length }
              : { issues: [{ message: "expected echo" }] };
          },
        },
      },
    },
  };
  const query = graphql.query(options);
  const optimismSelect = (input: WriteVariables): EchoVariables => ({ value: input.value });
  const optimismRawOptimistic = (
    _current: GraphQLResult<EchoData> | undefined,
    input: WriteVariables,
  ): GraphQLResult<EchoData> => ({ data: { echo: input.value } });
  const optimismSource = graphql.mutation({
    name: "consumer-cache.optimism-source",
    document: writeDocument,
    affects: [
      affects(query, {
        select: optimismSelect,
        on: "revalidate",
        optimistic: optimismRawOptimistic,
      }),
    ],
  });
  const sourceEffect = optimismSource.affects[0];

  if (!sourceEffect) throw new Error("Expected the original optimism query effect");
  const optimismApolloSource = graphql.mutation({
    name: "consumer-cache.optimism-apollo",
    document: writeDocument,
    affects: [affects(query, { select: optimismSelect, on: "revalidate" })],
  });
  const optimismApolloEffect: GraphQLNativeOptimismEffect<WriteVariables, typeof query> = {
    query,
    select: optimismSelect,
  };
  const optimismRawEffect: GraphQLNativeOptimismEffect<WriteVariables, typeof query> = {
    query,
    select: optimismSelect,
    rawOptimistic: optimismRawOptimistic,
  };
  const rejectedRawEffect: GraphQLNativeOptimismEffect<WriteVariables, typeof query> = {
    query,
    select: optimismSelect,
    // @ts-expect-error a raw prediction must produce the GraphQL response
    rawOptimistic: () => 3,
  };
  const rejectedBoundEffect: GraphQLNativeOptimismEffect<WriteVariables, typeof query> = {
    query,
    select: optimismSelect,
    rawOptimistic: optimismRawOptimistic,
    // @ts-expect-error the output schema owns the completed value
    boundOptimistic: () => 3,
  };
  const optimismCache = nativeCache.cache;
  const optimismApolloClient = new ApolloClient({ cache: optimismCache, link });
  const optimismApolloDriver = createGraphQLNativeOptimismApolloDriver({
    source: optimismApolloSource,
    cache: optimismCache,
    client: optimismApolloClient,
    options: {
      optimisticResponse: (variables) => ({
        writeThenFail: { value: variables.value, failure: null },
      }),
    },
  });
  const optimismDirectCacheDriver = createGraphQLNativeOptimismDirectCacheDriver({
    source: optimismSource,
    cache: optimismCache,
    client: optimismApolloClient,
    optimistic: () => undefined,
  });
  const writerInputSchema: NonNullable<
    NativeQuerySchemas<WriteVariables, unknown, string>["input"]
  > = {
    "~standard": {
      version: 1,
      vendor: "consumer-cache-optimism",
      validate(value) {
        return typeof value === "string"
          ? { value: { value: value.trim() } }
          : { issues: [{ message: "expected authored text" }] };
      },
    },
  };
  const adapterWriter = createGraphQLNativeOptimismWriter({
    cache: optimismCache,
    source: optimismSource,
    effect: optimismRawEffect,
    name: "consumer-cache-optimism.adapter",
  });
  const schemaWriter = createGraphQLNativeOptimismWriter({
    cache: optimismCache,
    source: optimismSource,
    effect: optimismRawEffect,
    inputSchema: writerInputSchema,
    name: "consumer-cache-optimism.schema",
  });
  const apolloWriter = createGraphQLNativeOptimismWriter({
    cache: optimismCache,
    source: optimismApolloSource,
    effect: optimismApolloEffect,
    driver: optimismApolloDriver,
    name: "consumer-cache-optimism.apollo",
  });
  const directCacheWriter = createGraphQLNativeOptimismWriter({
    cache: optimismCache,
    source: optimismSource,
    effect: optimismRawEffect,
    driver: optimismDirectCacheDriver,
    name: "consumer-cache-optimism.direct",
  });
  const noSchemaWriter = createGraphQLNativeOptimismWriter({
    cache: optimismCache,
    source: optimismSource,
    effect: optimismRawEffect,
    name: "consumer-cache-optimism.no-schema",
  });
  const optimismContract = defineContract({
    namespace: "consumer-cache-optimism",
    operations: {
      query,
      source: optimismSource,
      apolloSource: optimismApolloSource,
      adapter: adapterWriter.definition,
      schema: schemaWriter.definition,
      apollo: apolloWriter.definition,
      direct: directCacheWriter.definition,
      noSchema: noSchemaWriter.definition,
    },
  });
  const optimismGraph: GraphQLNativeOptimismGraph<typeof optimismContract> =
    createGraphQLNativeOptimismGraph({ contract: optimismContract });
  const unissuedOptimismGraph = createGraph({ contract: optimismContract });
  const contract = defineContract({ namespace: "consumer-cache", operations: { query } });
  const graph = createGraph({ contract });
  const rawOptions: StoreOptions<GraphQLResult<EchoData>> = {
    initial: { data: { echo: "raw-seed" } },
    equals: (left, right) => left.data?.echo === right.data?.echo,
  };
  const completedOptions: StoreOptions<number> = {
    initial: 0,
    equals: (left, right) => left === right,
  };
  const raw = graph.api.query({ value: "raw" }, rawOptions);
  const nativeValue: GraphQLResult<EchoData> | undefined = raw.value.get();
  const api = withAeolia(graph, contract);
  const view = api.query(" authored ", rawOptions);
  const optimismApi = withAeolia(optimismGraph, optimismContract);
  const optimismView = optimismApi.query(" authored ", rawOptions);
  const checkNativeOptimismRegistration = async (owner: Owner): Promise<void> => {
    const boundStore = optimismView.source;

    if (boundStore === undefined) throw new Error("Expected the real bound query store");
    const enrollment = await enrollGraphQLNativeOptimismQuery(
      optimismGraph,
      owner,
      optimismContract,
      "query",
      optimismCache,
      boundStore,
    );
    const noSchemaRegistered = noSchemaWriter.register(
      optimismGraph,
      owner,
      optimismContract,
      { source: "source", carrier: "noSchema", query: "query" },
      enrollment,
    );
    const noSchemaInput = noSchemaRegistered.prepare({ value: "Ada" });
    // @ts-expect-error without an input schema, prepare accepts the native input shape

    noSchemaRegistered.prepare(" authored ");
    const adapterRegistered = adapterWriter.register(
      optimismGraph,
      owner,
      optimismContract,
      { source: "source", carrier: "adapter", query: "query" },
      enrollment,
    );
    const checkRegisteredPrepared = (
      prepared: ReturnType<typeof adapterRegistered.prepare>,
    ): void => {
      if (!(prepared instanceof Promise)) checkPreparedOperation(prepared);
    };
    const schemaRegistered = schemaWriter.register(
      optimismGraph,
      owner,
      optimismContract,
      { source: "source", carrier: "schema", query: "query" },
      enrollment,
    );
    const schemaInput = schemaRegistered.prepare(" authored ");
    // @ts-expect-error the schema writer accepts authored strings, not native variables

    schemaRegistered.prepare({ value: "Ada" });
    const apolloRegistered = apolloWriter.register(
      optimismGraph,
      owner,
      optimismContract,
      { source: "apolloSource", carrier: "apollo", query: "query" },
      enrollment,
    );
    const directRegistered = directCacheWriter.register(
      optimismGraph,
      owner,
      optimismContract,
      { source: "source", carrier: "direct", query: "query" },
      enrollment,
    );

    adapterWriter.register(
      // @ts-expect-error only a constructor-issued Graph can register native optimism
      unissuedOptimismGraph,
      owner,
      optimismContract,
      { source: "source", carrier: "adapter", query: "query" },
      enrollment,
    );
    adapterWriter.register(
      optimismGraph,
      owner,
      optimismContract,
      {
        source: "source",
        // @ts-expect-error a query key cannot occupy the carrier mutation position
        carrier: "query",
        query: "query",
      },
      enrollment,
    );
    adapterWriter.register(
      optimismGraph,
      owner,
      optimismContract,
      {
        source: "source",
        carrier: "adapter",
        // @ts-expect-error a mutation key cannot occupy the native query position
        query: "source",
      },
      enrollment,
    );
    return void [
      noSchemaInput,
      adapterRegistered,
      schemaInput,
      apolloRegistered,
      directRegistered,
      checkPreparedOperation,
      checkRegisteredPrepared,
    ];
  };
  const noDriverResultOptions = {
    cache: optimismCache,
    source: optimismSource,
    effect: optimismRawEffect,
  };
  const wrongResultFactory = createGraphQLNativeOptimismWriter<
    WriteVariables,
    GraphQLResult<WriteData>,
    typeof query,
    WrongWriteResult
  >;
  // @ts-expect-error a no-driver writer cannot select an unrelated result type
  const rejectedResultWriter = wrongResultFactory(noDriverResultOptions);
  const rawInputWriterFactory = createGraphQLNativeOptimismWriter<
    WriteVariables,
    GraphQLResult<WriteData>,
    typeof query,
    Awaited<ReturnType<typeof optimismApolloDriver.run>>,
    string
  >;
  const noSchemaRawInputOptions = {
    cache: optimismCache,
    source: optimismApolloSource,
    effect: optimismApolloEffect,
    driver: optimismApolloDriver,
  };
  const rawInputSchemaWriter = rawInputWriterFactory({
    ...noSchemaRawInputOptions,
    inputSchema: writerInputSchema,
  });
  // @ts-expect-error a distinct RawInput requires its matching input schema
  const rejectedRawInputWriter = rawInputWriterFactory(noSchemaRawInputOptions);
  const counterfeitedDriver = {
    run: async (): Promise<GraphQLResult<WriteData>> => ({ data: { writeThenFail: null } }),
  };
  // @ts-expect-error only the Apollo driver factories issue an accepted driver
  const rejectedStructuralDriver: GraphQLNativeOptimismDriver<
    WriteVariables,
    GraphQLResult<WriteData>
  > = counterfeitedDriver;
  const issuedCarrier: MutationDefinition<
    GraphQLNativeOptimismCarrier,
    GraphQLResult<WriteData>
  > = adapterWriter.definition;
  // @ts-expect-error carrier declarations do not accept ordinary mutation input
  const wrongCarrierResult: MutationDefinition<
    WriteVariables,
    GraphQLResult<WriteData>
  > = adapterWriter.definition;
  // @ts-expect-error a writer without a captured driver preserves the source result type
  const wrongNoDriverResult: MutationDefinition<GraphQLNativeOptimismCarrier, WrongWriteResult> =
    adapterWriter.definition;
  const adapterRawEffect: GraphQLNativeOptimismEffect<WriteVariables, typeof query> =
    optimismRawEffect;
  const directRawEffect: GraphQLNativeOptimismEffect<WriteVariables, typeof query> =
    optimismRawEffect;

  void [rejectedRawEffect, rejectedBoundEffect, adapterRawEffect, directRawEffect];
  const completed: number | undefined = view.value();
  const ready: Promise<number> = view.ready;
  const sourceValue: GraphQLResult<EchoData> | undefined = view.source?.value.get();
  const issue = view.observationIssue();
  const definition: QueryDefinition<
    EchoVariables,
    GraphQLResult<EchoData>,
    `cache/${string}`
  > = query;

  // @ts-expect-error the adapted facade accepts authored input from the schema
  api.query({ value: "raw" });

  // @ts-expect-error the raw native member still requires validated native variables
  graph.api.query("authored");

  // @ts-expect-error the adapted seed remains a raw GraphQL envelope
  api.query("authored", { initial: 0 });

  // @ts-expect-error the adapted equality compares raw GraphQL envelopes
  api.query("authored", { equals: completedOptions.equals });

  // @ts-expect-error a derived query exposes no direct setter for completed values
  view.set(0);

  // @ts-expect-error a derived query exposes no direct updater for completed values
  view.update(() => 0);

  // @ts-expect-error the acquired Store retains the native envelope
  const wrongSource: number | undefined = view.source?.value.get();

  // @ts-expect-error the raw native seed remains a GraphQL envelope
  graph.api.query({ value: "raw" }, { initial: 0 });

  // @ts-expect-error the raw native equality compares GraphQL envelopes
  graph.api.query({ value: "raw" }, { equals: completedOptions.equals });

  // @ts-expect-error transformed output is not a native GraphQL envelope
  const wrong: GraphQLResult<EchoData> | undefined = view.value();

  void [
    completeOnly,
    nativeValue,
    completed,
    ready,
    sourceValue,
    issue,
    definition,
    wrong,
    wrongSource,
    checkNativeOptimismRegistration,
    rejectedStructuralDriver,
    issuedCarrier,
    wrongCarrierResult,
    wrongNoDriverResult,
    rejectedRawEffect,
    rejectedBoundEffect,
    rejectedRawInputWriter,
    rawInputSchemaWriter,
    rejectedResultWriter,
  ];
  graph.dispose();
  optimismGraph.dispose();
  unissuedOptimismGraph.dispose();
  both.stop();
  graphql.stop();
}
