import { afterEach, expect, spyOn, test } from "bun:test";
import {
  affects,
  captureReactiveConstruction,
  computed,
  createGraph,
  createMutation,
  defineContract,
  Fault,
  prepareRequiredTransferAdoption,
  prepareRequiredTransferCapture,
  observeQueryCommits,
  queryStoreLifetime,
  type RequiredTransferCodec,
  signal,
  storeKey,
  subscribe,
} from "aeolia";
import type { Contract, Graph, OpenOptions } from "aeolia";
import { ApolloLink } from "@apollo/client/link";
import { HttpLink } from "@apollo/client/link/http";
import { GraphQLWsLink } from "@apollo/client/link/subscriptions";
import { ApolloClient, InMemoryCache } from "@apollo/client";
import { DocumentTransform } from "@apollo/client/utilities";
import {
  createFragmentRegistry,
  type DiffIncrementalInfo,
  type IgnoreModifier,
  type TypePolicies,
} from "@apollo/client/cache";
import type {
  ApolloCache,
  Cache,
  ObservableQuery,
  OperationVariables,
  TypedDocumentNode,
} from "@apollo/client";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { GraphQLError, parse } from "graphql";
import { Window } from "happy-dom";
import { createClient as createNativeWebSocketClient } from "graphql-ws";
import { Observable, Subject, tap } from "rxjs";
import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import {
  createGraphQLClient,
  GraphQLNativeOptimismCache,
  createGraphQLNativeOptimismApolloDriver,
  createGraphQLNativeOptimismDirectCacheDriver,
  createGraphQLNativeOptimismGraph,
  createGraphQLNativeOptimismWriter,
  enrollGraphQLNativeOptimismQuery,
} from "../../packages/graphql/src/index.ts";
import type { GraphQLResult, GraphQLResultError } from "../../packages/graphql/src/index.ts";
import { replayDirectResult } from "../../packages/graphql/src/confirmed-fields.ts";
import { withAeolia } from "hesperia/aeolia";
import type { ImportedApi } from "hesperia/aeolia";
import {
  bindImported,
  registerNativeQueryProfile,
  component,
  defineComponent,
  mount,
  Owner,
  text,
  type MountedApplication,
  type RuntimeContext,
} from "hesperia/runtime";
import { createDataApplication, type DataBindingRootControl } from "hesperia";

// Passive Query registrations belong to the same runtime instance as the mounted Owner.
const runtimeEntry = new URL(import.meta.resolve("hesperia/runtime"));

if (runtimeEntry.protocol !== "file:" || !runtimeEntry.pathname.endsWith("/runtime/index.js"))
  throw new Error("GraphQL integration requires the active Hesperia runtime entry");

const runtimeOwner = await import(new URL("./owner.js", runtimeEntry).href);

if (runtimeOwner.Owner !== Owner)
  throw new Error("The mounted GraphQL Owner must use the selected runtime");

const { prepareResumeQuery }: typeof import("../../packages/hesperia/dist/data/contract.js") =
  await import(new URL("../data/contract.js", runtimeEntry).href);
const {
  bindRawWatchNotificationDelivery,
  composePassiveQueryObservationPublication,
  createPassiveQueryObservationCohort,
  discardPassiveQueryObservationCohort,
}: typeof import("../../packages/hesperia/dist/data/observation.js") = await import(
  new URL("../data/observation.js", runtimeEntry).href
);
const {
  prepareAdoptedQueryOutcome,
  prepareQueryResumeSource,
}: typeof import("../../packages/hesperia/dist/data/query.js") = await import(
  new URL("../data/query.js", runtimeEntry).href
);

type EmptyVariables = Record<string, never>;

type ValueVariables = { readonly value: string };

type EchoData = { readonly echo: string };

type ContextEchoData = {
  readonly contextEcho: { readonly value: string; readonly identity: string | null };
};

type FullData = EchoData & ContextEchoData;

type PartialData = {
  readonly partial: {
    readonly __typename?: "PartialResult";
    readonly ok: string;
    readonly broken: string | null;
  };
};

type RootFailureData = { readonly rootFailure: string };
type DeferredRootFailureData = { readonly __typename: "Query"; readonly rootFailure: string };

type ServerStateData = {
  readonly state: { readonly revision: number; readonly writes: readonly string[] };
  readonly gate?: string;
};

type ServerStateVariables = { readonly gateId?: string; readonly holdGate?: boolean };

type WriteData = {
  readonly writeThenFail: { readonly value: string; readonly failure: string | null } | null;
};

type CleanWriteData = { readonly writeThenFail: { readonly value: string } | null };

type GateData = { readonly waitAtGate: string };

type WriteAtGateVariables = { readonly id: string };

type WriteAtGateData = { readonly writeAtGate: ServerStateData["state"] };

type IncrementalBoardData = {
  readonly incrementalBoard: {
    readonly items: readonly {
      readonly __typename?: "IncrementalItem";
      readonly id: string;
      readonly title: string;
      readonly details: string;
    }[];
  };
};

type IncrementalFailureData = {
  readonly incrementalFailureItems: readonly (string | null)[] | null;
};

type NativeEventsData = {
  readonly events: {
    readonly __typename?: "NativeEvent";
    readonly sequence: number;
    readonly value: string;
    readonly broken: string | null;
    readonly fatal: string;
  };
};

type NativeEventsVariables = { readonly id: string };

type FixtureReady = {
  readonly type: "ready";
  readonly host: string;
  readonly port: number;
  readonly instanceId: string;
  readonly graphqlUrl: string;
  readonly graphqlWsUrl: string;
  readonly controlUrl: string;
};

type GateSnapshot = {
  readonly id: string;
  readonly started: number;
  readonly aborted: number;
  readonly completed: number;
  readonly lateCompletions: number;
  readonly pending: boolean;
};

type FixtureSnapshot = {
  readonly instanceId: string;
  readonly graphqlWsUrl: string;
  readonly revision: number;
  readonly writes: readonly string[];
  readonly resolverCalls: {
    readonly echo: number;
    readonly contextEcho: number;
    readonly state: number;
    readonly incrementalBoard: number;
  };
  readonly gates: readonly GateSnapshot[];
};

type NativeSubscriptionSnapshot = {
  readonly id: string;
  readonly incarnation: number;
  readonly started: number;
  readonly finally: number;
  readonly emitted: number;
  readonly protocolComplete: number;
  readonly clientComplete: number;
  readonly socketClose: number;
  readonly active: boolean;
};

type NativeChild = ReturnType<typeof Bun.spawn>;

type ChildResource = { readonly child: NativeChild; controlUrl?: string };

const owners = new Set<Owner>();
const mounts: MountedApplication[] = [];
const windows: Window[] = [];
const graphs = new Set<{ dispose(): void }>();
const clients: Array<{ stop(): void }> = [];
const children: ChildResource[] = [];
const subscriptions: Array<() => void> = [];
const webSocketClients: Array<{ dispose(): void | Promise<void> }> = [];

const fullDocument = parse(`
  query Full($value: String!) {
    echo(value: $value)
    contextEcho(value: $value) {
      value
      identity
    }
  }
`) as TypedDocumentNode<FullData, ValueVariables>;

const partialDocument = parse(`
  query Partial {
    partial {
      ok
      broken
    }
  }
`) as TypedDocumentNode<PartialData, EmptyVariables>;

const rootFailureDocument = parse(`query RootFailure { rootFailure }`) as TypedDocumentNode<
  RootFailureData,
  EmptyVariables
>;

const deferredRootFailureDocument = parse(`
  query IncrementalDeferredRootFailure {
    __typename
    ... @defer(label: "deferred-root-failure") {
      rootFailure
    }
  }
`) as TypedDocumentNode<DeferredRootFailureData, EmptyVariables>;

const serverStateDocument = parse(
  `query ServerState($gateId: ID! = "", $holdGate: Boolean! = false) {
    state { revision writes }
    gate(id: $gateId) @include(if: $holdGate)
  }`,
) as TypedDocumentNode<ServerStateData, ServerStateVariables>;

const writeDocument = parse(`
  mutation WriteThenFail($value: String!) {
    writeThenFail(value: $value) {
      value
      failure
    }
  }
`) as TypedDocumentNode<WriteData, ValueVariables>;

const cleanWriteDocument = parse(`
  mutation Write($value: String!) {
    writeThenFail(value: $value) {
      value
    }
  }
`) as TypedDocumentNode<CleanWriteData, ValueVariables>;

const gateDocument = parse(`
  mutation WaitAtGate($id: ID!) {
    waitAtGate(id: $id)
  }
`) as TypedDocumentNode<GateData, { readonly id: string }>;

const writeAtGateDocument = parse(
  "mutation WriteAtGate($id: ID!) { writeAtGate(id: $id) { revision writes } }",
) as TypedDocumentNode<WriteAtGateData, WriteAtGateVariables>;

const incrementalBoardDocument = parse(`
  query IncrementalBoard {
    incrementalBoard {
      items @stream(initialCount: 1, label: "board-items") {
        id
        title
        ... @defer(label: "item-details") {
          details
        }
      }
    }
  }
`) as TypedDocumentNode<IncrementalBoardData, EmptyVariables>;

const incrementalPartialErrorDocument = parse(`
  query IncrementalPartialError {
    ... @defer(label: "partial-error") {
      partial {
        ok
        broken
      }
    }
  }
`) as TypedDocumentNode<PartialData, EmptyVariables>;

const incrementalStreamErrorDocument = parse(`
  query IncrementalStreamError {
    incrementalFailureItems @stream(initialCount: 1, label: "failure-items")
  }
`) as TypedDocumentNode<IncrementalFailureData, EmptyVariables>;

const nativeEventsDocument = parse(`
  subscription NativeEvents($id: ID!) {
    events(id: $id) {
      sequence
      value
      broken
      fatal
    }
  }
`) as TypedDocumentNode<NativeEventsData, NativeEventsVariables>;

function ownGraph<C extends Contract>(contract: C): Graph<C> {
  const graph = createGraph({ contract });

  graphs.add(graph);

  return graph;
}

function makeOwner(): Owner {
  const context = {
    document: {} as Document,
    container: {} as Element,
    onError: (error: unknown) => {
      throw error;
    },
    warn: () => undefined,
    nextGeneration: 0,
    scheduler: undefined,
  } as unknown as RuntimeContext;
  const owner = new Owner(context, null, "graphql-native-test");

  owner.commit();

  owners.add(owner);

  return owner;
}

function mountQueryOwners(
  setup: readonly ((owner: Owner, root: Owner) => void)[] = [() => undefined],
  dataApplication = createDataApplication(),
  render?: (index: number) => string,
): {
  readonly application: MountedApplication;
  readonly owners: readonly Owner[];
  readonly root: Owner;
  readonly control: DataBindingRootControl;
} {
  const window = new Window({ url: "https://graphql.test/" });
  const mountedOwners: Owner[] = [];
  const captured: { root?: Owner; control?: DataBindingRootControl } = {};

  windows.push(window);

  const Body = defineComponent((owner) => {
    const root = owner;

    captured.root = root;

    return setup.map((initialize, index) => {
      const Consumer = defineComponent((consumer) => {
        mountedOwners.push(consumer);
        initialize(consumer, root);

        return text(consumer, () => render?.(index) ?? "");
      });

      return component(owner, Consumer, {}, `query-consumer/${index}`);
    });
  });
  const application = mount(
    window.document.body as unknown as Element,
    Body,
    {},
    {
      dataBinding: {
        application: dataApplication,
        security: () => ({ kind: "none" }),
        attach: (control) => {
          captured.control = control;
        },
      },
    },
  );

  mounts.push(application);

  if (!captured.root || !captured.control || mountedOwners.length !== setup.length)
    throw new Error("The public mount did not prepare every query consumer and root control");

  return { application, owners: mountedOwners, root: captured.root, control: captured.control };
}

function bindOwner<C extends Contract>(owner: Owner, graph: Graph<C>, contract: C): ImportedApi<C> {
  return bindImported(owner, withAeolia(graph, contract)) as ImportedApi<C>;
}

function makeClient(uri: string, context?: { readonly headers: Record<string, string> }) {
  const client = createGraphQLClient({
    link: new HttpLink({ uri }),
    ...(context === undefined ? {} : { context }),
  });

  clients.push(client);

  return client;
}

function makeNativeWebSocketClient(uri: string, session: string) {
  const client = createNativeWebSocketClient({
    url: uri,
    connectionParams: { session },
    lazy: false,
  });

  webSocketClients.push(client);

  return client;
}

function makeGraphQLClientWithLink(link: ApolloLink) {
  const client = createGraphQLClient({ link });

  clients.push(client);

  return client;
}

async function disposeNativeWebSocketClient(client: {
  dispose(): void | Promise<void>;
}): Promise<void> {
  await client.dispose();

  const index = webSocketClients.indexOf(client);

  if (index >= 0) webSocketClients.splice(index, 1);
}

async function readReadyLine(child: NativeChild): Promise<string> {
  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let output = "";
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const stderr = new Response(child.stderr as ReadableStream<Uint8Array>).text();

  try {
    const line = await Promise.race([
      (async () => {
        while (true) {
          const chunk = await reader.read();

          if (chunk.done) {
            const [status, errors] = await Promise.all([child.exited, stderr]);

            throw new Error(
              `GraphQL Yoga fixture exited before readiness (${status})\n${output}\n${errors}`,
            );
          }

          output += decoder.decode(chunk.value, { stream: true });
          const newline = output.indexOf("\n");

          if (newline >= 0) return output.slice(0, newline);
        }
      })(),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Timed out waiting for the GraphQL Yoga fixture readiness line")),
          15_000,
        );
      }),
    ]);

    return line;
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);

    await reader.cancel().catch(() => undefined);

    reader.releaseLock();
  }
}

async function startFixture(): Promise<FixtureReady> {
  const nodeOverride = process.env.HESPERIA_GRAPHQL_NODE;

  if (nodeOverride !== undefined && !isAbsolute(nodeOverride)) {
    throw new Error(
      "HESPERIA_GRAPHQL_NODE must be an absolute Node 22.23.2 executable path when supplied",
    );
  }

  if (!isAbsolute(process.execPath) || Bun.version !== "1.4.4") {
    throw new Error("The GraphQL fixture launcher requires the pinned Bun 1.4.4 executable");
  }

  const fixturePath = resolve(import.meta.dir, "fixtures/graphql-server.fixture.mjs");
  const command =
    nodeOverride === undefined
      ? [process.execPath, "--no-env-file", "--no-install", fixturePath, "bun"]
      : [nodeOverride, fixturePath, "node"];
  const child = Bun.spawn(command, {
    cwd: resolve(import.meta.dir, "../.."),
    stdout: "pipe",
    stderr: "pipe",
  });
  const resource: ChildResource = { child };

  children.push(resource);

  const ready = JSON.parse(await readReadyLine(child)) as FixtureReady;

  if (
    ready.type !== "ready" ||
    ready.host !== "127.0.0.1" ||
    ready.port < 1 ||
    !ready.instanceId ||
    !ready.graphqlUrl ||
    !ready.graphqlWsUrl ||
    !ready.controlUrl
  ) {
    throw new Error(
      `GraphQL Yoga fixture returned invalid readiness data: ${JSON.stringify(ready)}`,
    );
  }

  resource.controlUrl = ready.controlUrl;

  return ready;
}

async function controlRequest<T>(
  fixture: FixtureReady,
  path: string,
  method: "GET" | "POST",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${fixture.controlUrl}/${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
    signal: AbortSignal.timeout(35_000),
  });
  const value = (await response.json()) as T & { error?: string };

  if (!response.ok)
    throw new Error(`GraphQL fixture control ${path} failed (${response.status}): ${value.error}`);

  return value;
}

async function waitForGate(
  fixture: FixtureReady,
  id: string,
  phase: "started" | "aborted" | "completed" | "lateCompletion",
  count = 1,
): Promise<GateSnapshot> {
  const search = new URLSearchParams({ gate: id, phase, count: String(count) });

  return controlRequest<GateSnapshot>(fixture, `wait?${search}`, "GET");
}

async function readFixtureState(fixture: FixtureReady): Promise<FixtureSnapshot> {
  return controlRequest<FixtureSnapshot>(fixture, "state", "GET");
}

function subscriptionQuery(session: string, id: string, extra?: Record<string, string>): string {
  return new URLSearchParams({ session, id, ...extra }).toString();
}

async function readSubscriptionSnapshot(
  fixture: FixtureReady,
  session: string,
  id: string,
  incarnation?: number,
): Promise<NativeSubscriptionSnapshot> {
  const extra = incarnation === undefined ? undefined : { incarnation: String(incarnation) };

  return controlRequest<NativeSubscriptionSnapshot>(
    fixture,
    `subscription?${subscriptionQuery(session, id, extra)}`,
    "GET",
  );
}

async function waitForSubscription(
  fixture: FixtureReady,
  session: string,
  id: string,
  phase: "started" | "finally" | "emitted" | "protocolComplete" | "clientComplete" | "socketClose",
  count = 1,
  incarnation?: number,
): Promise<NativeSubscriptionSnapshot> {
  const extra = {
    phase,
    count: String(count),
    ...(incarnation === undefined ? {} : { incarnation: String(incarnation) }),
  };

  return controlRequest<NativeSubscriptionSnapshot>(
    fixture,
    `wait-subscription?${subscriptionQuery(session, id, extra)}`,
    "GET",
  );
}

async function postSubscriptionControl(
  fixture: FixtureReady,
  route:
    | "subscription-event"
    | "subscription-finish"
    | "subscription-throw"
    | "subscription-cancel",
  session: string,
  id: string,
  body?: unknown,
  incarnation?: number,
): Promise<{
  readonly accepted: true;
  readonly id: string;
  readonly incarnation: number;
  readonly command?: string;
}> {
  const extra = incarnation === undefined ? undefined : { incarnation: String(incarnation) };

  return controlRequest(fixture, `${route}?${subscriptionQuery(session, id, extra)}`, "POST", body);
}

async function captureFailure<T>(promise: Promise<T>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

function requireGraphQLResult<T>(
  result: GraphQLResult<T> | undefined,
  description: string,
): GraphQLResult<T> {
  if (result === undefined) throw new Error(`Expected ${description} GraphQL result envelope`);

  return result;
}

function graphQLErrorMessages(error: unknown): string[] {
  const values = Array.isArray(error) ? error : [error];

  return values.flatMap((value) => {
    if (value instanceof Error) return [value.message];

    if (
      typeof value === "object" &&
      value !== null &&
      "message" in value &&
      typeof value.message === "string"
    )
      return [value.message];

    return [];
  });
}

async function stopChild(resource: ChildResource): Promise<void> {
  if (resource.controlUrl !== undefined) {
    try {
      const response = await fetch(`${resource.controlUrl}/shutdown`, {
        method: "POST",
        signal: AbortSignal.timeout(2_000),
      });

      await response.arrayBuffer();
    } catch {
      resource.child.kill();
    }
  } else {
    resource.child.kill();
  }

  let timeout: ReturnType<typeof setTimeout> | undefined;
  const exited = await Promise.race([
    resource.child.exited.then(() => true),
    new Promise<false>((resolveTimeout) => {
      timeout = setTimeout(() => resolveTimeout(false), 5_000);
    }),
  ]);

  if (timeout !== undefined) clearTimeout(timeout);

  if (!exited) {
    resource.child.kill();

    await resource.child.exited;
  }
}

afterEach(async () => {
  for (const stop of subscriptions.splice(0)) stop();

  for (const application of mounts.splice(0)) application.dispose();

  for (const owner of owners) {
    owners.delete(owner);

    owner.dispose();
  }

  for (const graph of graphs) {
    graphs.delete(graph);

    graph.dispose();
  }

  for (const client of clients.splice(0)) client.stop();

  for (const client of webSocketClients.splice(0)) await client.dispose();

  for (const child of children.splice(0)) await stopChild(child);

  for (const window of windows.splice(0)) window.close();
});

test("native GraphQL execution preserves full, partial, null, error, and extension results", async () => {
  const fixture = await startFixture();
  const native = makeClient(fixture.graphqlUrl, { headers: { "x-fixture-identity": "author-17" } });
  const operations = {
    full: native.query({
      name: "graphql-envelope.full",
      document: fullDocument,
      key: ({ value }) => value,
    }),
    partial: native.query({
      name: "graphql-envelope.partial",
      document: partialDocument,
      key: () => "partial",
    }),
    rootFailure: native.query({
      name: "graphql-envelope.root-failure",
      document: rootFailureDocument,
      key: () => "root-failure",
    }),
  };
  const contract = defineContract({ namespace: "graphql-envelope", operations });
  const graph = ownGraph(contract);
  const owner = makeOwner();
  const api = bindOwner(owner, graph, contract);
  const full = await api.full({ value: "Ada" }).ready;

  expect(full.data).toMatchObject({
    echo: "Ada",
    contextEcho: { value: "Ada", identity: "author-17" },
  });

  expect(full.errors).toBeUndefined();

  expect(full.extensions).toStrictEqual({ fixture: { instanceId: fixture.instanceId } });

  const partial = await api.partial({}).ready;

  expect(partial.data).toMatchObject({ partial: { ok: "partial-ok", broken: null } });

  expect(partial.errors?.map(({ message, path }) => ({ message, path }))).toStrictEqual([
    { message: "fixture partial field failure", path: ["partial", "broken"] },
  ]);

  expect(partial.extensions).toStrictEqual({ fixture: { instanceId: fixture.instanceId } });

  const rootFailure = await api.rootFailure({}).ready;

  expect(rootFailure.data).toBeNull();

  expect(rootFailure.errors?.map(({ message, path }) => ({ message, path }))).toStrictEqual([
    { message: "fixture root failure", path: ["rootFailure"] },
  ]);

  expect(rootFailure.extensions).toStrictEqual({ fixture: { instanceId: fixture.instanceId } });
});

test("native cache policies are factory-wide and distinguish cache results from requests", async () => {
  const fixture = await startFixture();
  const cache = new InMemoryCache();
  const cachedFull: FullData = {
    echo: "cached",
    contextEcho: { value: "cache-hit", identity: "cache" },
  };

  cache.writeQuery({ query: fullDocument, variables: { value: "cache-hit" }, data: cachedFull });
  const partialCacheData = { partial: { ok: "cached partial" } } as unknown as PartialData;

  cache.writeQuery({ query: partialDocument, data: partialCacheData });

  const sent: OperationVariables[] = [];
  const policyLink = () =>
    ApolloLink.from([
      new ApolloLink((operation, forward) => {
        if (!forward) throw new Error("Missing cache policy transport");

        sent.push({ ...operation.variables });

        return forward(operation);
      }),
      new HttpLink({ uri: fixture.graphqlUrl }),
    ]);

  const cacheFirstClient = createGraphQLClient({
    link: policyLink(),
    nativeCache: { cache, fetchPolicy: "cache-first" },
  });
  const cacheOnlyClient = createGraphQLClient({
    link: policyLink(),
    nativeCache: { cache, fetchPolicy: "cache-only" },
  });
  const networkOnlyCache = new InMemoryCache();
  const networkOnlyClient = createGraphQLClient({
    link: policyLink(),
    nativeCache: { cache: networkOnlyCache, fetchPolicy: "network-only" },
  });
  const defaultCache = new InMemoryCache();
  const defaultNoCacheClient = createGraphQLClient({
    link: policyLink(),
    nativeCache: { cache: defaultCache },
  });

  const incrementalClient = createGraphQLClient({
    link: policyLink(),
    nativeCache: { cache: defaultCache, fetchPolicy: "no-cache" },
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });

  clients.push(cacheFirstClient, cacheOnlyClient, networkOnlyClient, defaultNoCacheClient);
  clients.push(incrementalClient);

  expect(() =>
    createGraphQLClient({
      link: new HttpLink({ uri: fixture.graphqlUrl }),
      nativeCache: { cache: new InMemoryCache(), fetchPolicy: "standby" as never },
    }),
  ).toThrow("Unsupported GraphQL native cache fetch policy: standby");

  const cacheFirstFull = cacheFirstClient.query({
    name: "graphql-cache-policy.cache-first",
    document: fullDocument,
    key: ({ value }) => value,
  });
  const cacheFirstPartial = cacheFirstClient.query({
    name: "graphql-cache-policy.cache-first-partial",
    document: partialDocument,
    key: () => "partial",
  });
  const cacheOnlyFull = cacheOnlyClient.query({
    name: "graphql-cache-policy.cache-only",
    document: fullDocument,
    key: ({ value }) => "cache-only/full/" + value,
  });
  const cacheOnlyPartial = cacheOnlyClient.query({
    name: "graphql-cache-policy.cache-only-partial",
    document: partialDocument,
    key: () => "cache-only/partial",
  });
  const networkOnlyFull = networkOnlyClient.query({
    name: "graphql-cache-policy.network-only",
    document: fullDocument,
    key: ({ value }) => value,
  });
  const networkOnlyRootFailure = networkOnlyClient.query({
    name: "graphql-cache-policy.network-only-null",
    document: rootFailureDocument,
    key: () => "root-failure",
  });
  const defaultNoCacheFull = defaultNoCacheClient.query({
    name: "graphql-cache-policy.default-no-cache",
    document: fullDocument,
    key: ({ value }) => value,
  });
  const incrementalFull = incrementalClient.query({
    name: "graphql-cache-policy.incremental-no-cache",
    document: fullDocument,
    key: ({ value }) => "incremental/" + value,
  });
  const contract = defineContract({
    namespace: "graphql-cache-policy",
    operations: {
      cacheFirstFull,
      cacheFirstPartial,
      cacheOnlyFull,
      cacheOnlyPartial,
      networkOnlyFull,
      networkOnlyRootFailure,
      defaultNoCacheFull,
      incrementalFull,
    },
  });
  const graph = ownGraph(contract);
  const [owner] = mountQueryOwners().owners;

  if (!owner) throw new Error("Expected a real mounted cache-policy owner");

  const api = bindOwner(owner, graph, contract);

  const cacheFirstHit = await api.cacheFirstFull({ value: "cache-hit" }).ready;

  expect(Object.keys(cacheFirstHit)).toStrictEqual(["data"]);
  expect(cacheFirstHit.data).toMatchObject(cachedFull);
  expect(cacheFirstHit.errors).toBeUndefined();
  expect(cacheFirstHit.extensions).toBeUndefined();

  const cacheOnlyView = api.cacheOnlyFull({ value: "cache-hit" });
  const cacheOnlyReady = cacheOnlyView.ready;
  const cacheOnlyHit = await cacheOnlyReady;

  expect(Object.keys(cacheOnlyHit)).toStrictEqual(["data"]);
  expect(cacheOnlyHit.data).toMatchObject(cachedFull);
  expect(cacheOnlyHit.errors).toBeUndefined();
  expect(cacheOnlyHit.extensions).toBeUndefined();

  cache.evict({ id: "ROOT_QUERY", fieldName: "echo", args: { value: "cache-hit" } });
  await cacheOnlyView.revalidate();
  const retainedCacheOnlyError = cacheOnlyView.error();

  expect(retainedCacheOnlyError).toBeInstanceOf(Error);
  expect((retainedCacheOnlyError as Error).name).toBe("GraphQLCacheMissError");
  expect((retainedCacheOnlyError as Error).message).toBe(
    "The Apollo cache does not contain a complete result for fetchPolicy cache-only",
  );
  expect(cacheOnlyView.value()).toEqual({ data: cachedFull });
  expect(cacheOnlyView.status()).toBe("failed");
  expect(cacheOnlyView.pending()).toBe(false);
  expect(await cacheOnlyReady).toBe(cacheOnlyHit);

  const cacheOnlyEmptyMiss = await captureFailure(
    api.cacheOnlyFull({ value: "cache-only-miss" }).ready,
  );

  expect(cacheOnlyEmptyMiss).toBeInstanceOf(Error);
  expect((cacheOnlyEmptyMiss as Error).name).toBe("GraphQLCacheMissError");
  expect((cacheOnlyEmptyMiss as Error).message).toBe(
    "The Apollo cache does not contain a complete result for fetchPolicy cache-only",
  );
  expect(cacheOnlyEmptyMiss).not.toHaveProperty("result");

  const cacheOnlyPartialMiss = await captureFailure(api.cacheOnlyPartial({}).ready);

  expect(cacheOnlyPartialMiss).toBeInstanceOf(Error);
  expect((cacheOnlyPartialMiss as Error).message).toBe(
    "The Apollo cache does not contain a complete result for fetchPolicy cache-only",
  );
  expect(cacheOnlyPartialMiss).not.toHaveProperty("result");
  expect((await readFixtureState(fixture)).resolverCalls.echo).toBe(0);
  expect(sent).toEqual([]);

  const cacheFirstNetworkResult = await api.cacheFirstFull({ value: "cache-first-miss" }).ready;

  expect(sent).toEqual([{ value: "cache-first-miss" }]);
  expect(cacheFirstNetworkResult.data?.echo).toBe("cache-first-miss");
  expect(cacheFirstNetworkResult.errors).toBeUndefined();
  expect(cacheFirstNetworkResult.extensions).toStrictEqual({
    fixture: { instanceId: fixture.instanceId },
  });

  const cacheFirstPartialResult = await api.cacheFirstPartial({}).ready;

  expect(cacheFirstPartialResult.data).toMatchObject({
    partial: { ok: "partial-ok", broken: null },
  });
  expect(
    cacheFirstPartialResult.errors?.map(({ message, path }) => ({ message, path })),
  ).toStrictEqual([{ message: "fixture partial field failure", path: ["partial", "broken"] }]);
  expect(cacheFirstPartialResult.extensions).toStrictEqual({
    fixture: { instanceId: fixture.instanceId },
  });

  const networkOnlyNull = await api.networkOnlyRootFailure({}).ready;

  expect(networkOnlyNull.data).toBeNull();
  expect(networkOnlyNull.errors?.map(({ message, path }) => ({ message, path }))).toStrictEqual([
    { message: "fixture root failure", path: ["rootFailure"] },
  ]);
  expect(networkOnlyNull.extensions).toStrictEqual({
    fixture: { instanceId: fixture.instanceId },
  });

  const networkVariables = { value: "network-only" };
  const networkSeed = { query: fullDocument, variables: networkVariables };

  networkOnlyCache.writeQuery({ ...networkSeed, data: cachedFull });
  expect(networkOnlyCache.readQuery(networkSeed)).toMatchObject(cachedFull);

  const networkOnlyResult = await api.networkOnlyFull({ value: "network-only" }).ready;

  expect(networkOnlyResult.data?.echo).toBe("network-only");
  expect(networkOnlyResult.extensions).toStrictEqual({
    fixture: { instanceId: fixture.instanceId },
  });
  const networkOnlyDiff = networkOnlyCache.diff({
    query: fullDocument,
    variables: { value: "network-only" },
    returnPartialData: true,
    optimistic: false,
  });

  expect(networkOnlyDiff.complete).toBe(true);

  if (networkOnlyResult.data === null || networkOnlyResult.data === undefined)
    throw new Error("Expected the network-only query to return data");

  expect(networkOnlyDiff.result).toMatchObject(networkOnlyResult.data);

  const defaultNoCacheResult = await api.defaultNoCacheFull({ value: "default-no-cache" }).ready;

  expect(defaultNoCacheResult.data?.echo).toBe("default-no-cache");
  expect(defaultNoCacheResult.extensions).toStrictEqual({
    fixture: { instanceId: fixture.instanceId },
  });
  expect(
    defaultCache.diff({
      query: fullDocument,
      variables: { value: "default-no-cache" },
      returnPartialData: true,
      optimistic: false,
    }).complete,
  ).toBe(false);
  expect((await readFixtureState(fixture)).resolverCalls.echo).toBe(3);

  const variables = { value: "seeded-bypass" };

  defaultCache.writeQuery({ query: fullDocument, variables, data: cachedFull });

  const readSeed = () => defaultCache.readQuery({ query: fullDocument, variables });

  expect(readSeed()).toMatchObject(cachedFull);

  const ordinary = await api.defaultNoCacheFull(variables).ready;

  expect(ordinary.data?.echo).toBe(variables.value);
  expect(readSeed()).toMatchObject(cachedFull);
  expect(sent).toHaveLength(6);
  expect((await readFixtureState(fixture)).resolverCalls.echo).toBe(4);

  const incremental = await api.incrementalFull(variables).ready;

  expect(incremental.data?.echo).toBe(variables.value);
  expect(readSeed()).toMatchObject(cachedFull);
  expect(sent).toEqual([
    { value: "cache-first-miss" },
    {},
    {},
    networkVariables,
    { value: "default-no-cache" },
    variables,
    variables,
  ]);
  expect((await readFixtureState(fixture)).resolverCalls.echo).toBe(5);
});

test("opt-in GraphQL incremental progress follows one execution through prepared projections", async () => {
  const fixture = await startFixture();

  expect(() =>
    createGraphQLClient({
      link: new HttpLink({ uri: fixture.graphqlUrl }),
      experimentalIncremental: { profile: "graphql17-v0.1" } as never,
    }),
  ).toThrow("Unsupported GraphQL incremental profile: graphql17-v0.1");
  expect(() =>
    createGraphQLClient({
      link: new HttpLink({ uri: fixture.graphqlUrl }),
      experimentalIncremental: {} as never,
    }),
  ).toThrow("Unsupported GraphQL incremental profile: undefined");

  const client = createGraphQLClient({
    link: new HttpLink({
      uri: fixture.graphqlUrl.replace(/\/graphql$/, "/graphql-incremental"),
    }),
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });

  clients.push(client);

  const preparations = new Map<
    string,
    {
      readonly started: PromiseWithResolvers<void>;
      readonly result: PromiseWithResolvers<StandardSchemaV1.Result<EmptyVariables>>;
    }
  >();

  for (const value of ["wait-for-stream", "reject-before-acquisition"])
    preparations.set(value, {
      started: Promise.withResolvers<void>(),
      result: Promise.withResolvers<StandardSchemaV1.Result<EmptyVariables>>(),
    });

  const input: StandardSchemaV1<string, EmptyVariables> = {
    "~standard": {
      version: 1,
      vendor: "graphql-incremental-test",
      validate(value) {
        const preparation = typeof value === "string" ? preparations.get(value) : undefined;

        if (!preparation) return { issues: [{ message: "unexpected input" }] };

        preparation.started.resolve();

        return preparation.result.promise;
      },
    },
  };
  const outputIssues: readonly StandardSchemaV1.Issue[] = [
    { message: "incremental output validation rejected the completed response" },
  ];
  const rejectedOutput: StandardSchemaV1<
    GraphQLResult<IncrementalBoardData>,
    IncrementalBoardData
  > = {
    "~standard": {
      version: 1,
      vendor: "graphql-incremental-test",
      validate() {
        return { issues: outputIssues };
      },
    },
  };
  const query = client.query({
    name: "graphql-incremental.board",
    document: incrementalBoardDocument,
    key: () => "incremental-board",
    validation: { input },
    revalidateAfterMs: 60_000,
  });
  const outputRejected = client.query({
    name: "graphql-incremental.output-rejected",
    document: incrementalBoardDocument,
    key: () => "incremental-board-output-rejected",
    validation: { output: rejectedOutput },
    revalidateAfterMs: 60_000,
  });
  const contract = defineContract({
    namespace: "graphql-incremental",
    operations: { query, outputRejected },
  });
  const graph = ownGraph(contract);
  const [owner] = mountQueryOwners().owners;

  if (!owner) throw new Error("Expected a mounted query owner");

  const view = bindOwner(owner, graph, contract).query("wait-for-stream");
  let nativeReadySettled = false;
  const nativeReady = view.ready.then(
    () => {
      nativeReadySettled = true;
    },
    () => {
      nativeReadySettled = true;
    },
  );
  let coldAwaitSettled = false;
  const coldAwait = Promise.resolve(view).then(
    () => {
      coldAwaitSettled = true;
    },
    () => {
      coldAwaitSettled = true;
    },
  );
  const latest = view.project();
  const reducerInitial: Readonly<{ reports: number }> = Object.freeze({ reports: 0 });
  const reduced = view.project({
    kind: "reduce",
    initial: reducerInitial,
    step: (current) => ({ reports: current.reports + 1 }),
  });
  const accumulated = view.project({ kind: "accumulate", max: 8 });

  await preparations.get("wait-for-stream")!.started.promise;

  expect(latest.status()).toBe("pending");
  expect(latest.pending()).toBe(true);
  expect(reduced.value()).toBe(reducerInitial);
  expect(reduced.status()).toBe("pending");
  expect(reduced.pending()).toBe(true);
  expect(accumulated.value()).toEqual([]);
  expect(accumulated.status()).toBe("pending");
  expect(accumulated.pending()).toBe(true);
  expect((await readFixtureState(fixture)).resolverCalls.incrementalBoard).toBe(0);

  const preparation = preparations.get("wait-for-stream")!;

  preparation.result.resolve({ value: {} });

  const [initialProgress, firstGate] = await Promise.all([
    observed(latest.value, (value) => value?.dataState === "streaming"),
    waitForGate(fixture, "incremental-streamed-details", "started"),
  ]);

  if (initialProgress === undefined)
    throw new Error("Expected an initial streaming progress event");

  expect(initialProgress.data).toHaveProperty("incrementalBoard.items");
  expect(firstGate.started).toBe(1);
  expect(nativeReadySettled).toBe(false);
  expect(view.value()).toBeUndefined();
  expect(view.pending()).toBe(true);
  expect(latest.pending()).toBe(false);
  expect(reduced.value().reports).toBeGreaterThan(0);
  expect(accumulated.value().length).toBeGreaterThan(0);

  const source = view.source;

  if (!source) throw new Error("Expected the prepared query to acquire its native source");

  expect(coldAwaitSettled).toBe(false);

  await controlRequest(fixture, "release?gate=incremental-streamed-details", "POST");

  const result = await view.ready;

  await Promise.all([nativeReady, coldAwait]);
  const completeProgress = latest.value();
  const finalState = await readFixtureState(fixture);

  expect(result.data?.incrementalBoard.items).toHaveLength(2);
  expect(nativeReadySettled).toBe(true);
  expect(coldAwaitSettled).toBe(true);
  expect(result.data?.incrementalBoard.items[1]).toStrictEqual({
    __typename: "IncrementalItem",
    id: "streamed",
    title: "Streamed item",
    details: "released:incremental-streamed-details",
  });
  expect(result.extensions?.fixture).toStrictEqual({
    instanceId: fixture.instanceId,
    phase: "subsequent",
  });
  expect(completeProgress?.dataState).toBe("complete");
  expect(latest.status()).toBe("complete");
  expect(latest.pending()).toBe(false);
  expect(reduced.status()).toBe("complete");
  expect(accumulated.status()).toBe("complete");
  expect(accumulated.value().at(-1)?.dataState).toBe("complete");
  expect(finalState.resolverCalls.incrementalBoard).toBe(1);
  expect(finalState.gates.find(({ id }) => id === "incremental-streamed-details")).toMatchObject({
    started: 1,
    completed: 1,
    pending: false,
  });

  const rejectedView = bindOwner(owner, graph, contract).outputRejected({});
  const rejectedProgress = rejectedView.project();
  const rejectedReady = captureFailure(rejectedView.ready);
  const [rawStreaming, secondGate] = await Promise.all([
    observed(rejectedProgress.value, (value) => value?.dataState === "streaming"),
    waitForGate(fixture, "incremental-streamed-details", "started", 2),
  ]);

  if (rawStreaming === undefined)
    throw new Error("Expected streaming progress before output validation completed");

  expect(rawStreaming.data).toHaveProperty("incrementalBoard.items");
  expect(secondGate.started).toBe(2);
  expect(rejectedView.value()).toBeUndefined();
  expect(rejectedView.pending()).toBe(true);

  await controlRequest(fixture, "release?gate=incremental-streamed-details", "POST");

  expect(await rejectedReady).toBeDefined();
  expect(rejectedProgress.value()?.dataState).toBe("complete");
  expect(rejectedProgress.status()).toBe("failed");
  expect(rejectedProgress.pending()).toBe(false);
  expect(rejectedView.value()).toBeUndefined();

  const rejectedSource = rejectedView.source;
  const rejectedKeyed = graph.at("incremental-board-output-rejected");

  if (!rejectedSource || !rejectedKeyed) throw new Error("Expected the completed raw board Store");

  expect(Object.is(rejectedSource.value, rejectedKeyed.value)).toBe(true);
  expect(rejectedSource.available.get()).toBe(true);
  expect(await rejectedSource.ready).toMatchObject({
    data: {
      incrementalBoard: {
        items: expect.arrayContaining([expect.objectContaining({ id: "streamed" })]),
      },
    },
  });
  expect((await readFixtureState(fixture)).resolverCalls.incrementalBoard).toBe(2);

  const failedPreparation = bindOwner(owner, graph, contract).query("reject-before-acquisition");
  const failedReduced = failedPreparation.project({
    kind: "reduce",
    initial: reducerInitial,
    step: (current) => ({ reports: current.reports + 1 }),
  });
  const failedAccumulated = failedPreparation.project({ kind: "accumulate", max: 8 });

  await preparations.get("reject-before-acquisition")!.started.promise;

  expect(failedReduced.value()).toBe(reducerInitial);
  expect(failedReduced.pending()).toBe(true);
  expect(failedAccumulated.value()).toEqual([]);
  expect(failedAccumulated.pending()).toBe(true);

  preparations
    .get("reject-before-acquisition")!
    .result.resolve({ issues: [{ message: "input rejected" }] });

  expect(await captureFailure(failedPreparation.ready)).toBeDefined();
  expect(failedReduced.status()).toBe("failed");
  expect(failedReduced.pending()).toBe(false);
  expect(failedReduced.value()).toBe(reducerInitial);
  expect(failedAccumulated.status()).toBe("failed");
  expect(failedAccumulated.pending()).toBe(false);
  expect(failedAccumulated.value()).toEqual([]);
  expect((await readFixtureState(fixture)).resolverCalls.incrementalBoard).toBe(2);
});

test("incremental progress reports terminal null only for a completed response", async () => {
  const fixture = await startFixture();
  let nullResponseFrames = 0;
  let rootFailureLinkCompletions = 0;
  let missingDataResponsesWithoutData = 0;
  let missingDataLinkCompletions = 0;
  const rootFailureObserver = new ApolloLink((operation, forward) => {
    if (!forward) throw new Error("The root-failure observer has no forwarded link");

    return forward(operation).pipe(
      tap({
        next(result) {
          const response = result as {
            readonly data?: unknown;
            readonly errors?: readonly unknown[];
          };

          if (
            operation.operationName === "RootFailure" &&
            Object.prototype.hasOwnProperty.call(result, "data") &&
            response.data === null
          )
            nullResponseFrames += 1;

          if (
            operation.operationName === "IncrementalMissingData" &&
            !Object.prototype.hasOwnProperty.call(result, "data") &&
            Array.isArray(response.errors) &&
            response.errors.length > 0
          )
            missingDataResponsesWithoutData += 1;
        },
        complete() {
          if (operation.operationName === "RootFailure") rootFailureLinkCompletions += 1;

          if (operation.operationName === "IncrementalMissingData") missingDataLinkCompletions += 1;
        },
      }),
    );
  });
  const client = createGraphQLClient({
    link: ApolloLink.from([
      rootFailureObserver,
      new HttpLink({
        uri: fixture.graphqlUrl.replace(/\/graphql$/, "/graphql-incremental"),
      }),
    ]),
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });

  clients.push(client);

  const missingDataDocument = parse(
    "query IncrementalMissingData($value: String!) { echo(value: $value) }",
  ) as TypedDocumentNode<EmptyVariables, EmptyVariables>;
  const rejectedNullOutput: StandardSchemaV1<GraphQLResult<RootFailureData>, RootFailureData> = {
    "~standard": {
      version: 1,
      vendor: "graphql-terminal-null-test",
      validate() {
        return { issues: [{ message: "terminal null output validation rejected" }] };
      },
    },
  };
  const terminalNullAll = client.query({
    name: "graphql-incremental.terminal-null-all",
    document: rootFailureDocument,
    key: () => "terminal-null/all",
    errorPolicy: "all",
  });
  const terminalNullIgnore = client.query({
    name: "graphql-incremental.terminal-null-ignore",
    document: rootFailureDocument,
    key: () => "terminal-null/ignore",
    errorPolicy: "ignore",
  });
  const terminalNullNone = client.query({
    name: "graphql-incremental.terminal-null-none",
    document: rootFailureDocument,
    key: () => "terminal-null/none",
    errorPolicy: "none",
  });
  const terminalNullOutputRejected = client.query({
    name: "graphql-incremental.terminal-null-output-rejected",
    document: rootFailureDocument,
    key: () => "terminal-null/output-rejected",
    validation: { output: rejectedNullOutput },
  });
  const missingData = client.query({
    name: "graphql-incremental.missing-data",
    document: missingDataDocument,
    key: () => "missing-data",
  });
  const contract = defineContract({
    namespace: "graphql-incremental-terminal-null",
    operations: {
      terminalNullAll,
      terminalNullIgnore,
      terminalNullNone,
      terminalNullOutputRejected,
      missingData,
    },
  });
  const graph = ownGraph(contract);
  const [owner] = mountQueryOwners().owners;

  if (!owner) throw new Error("Expected a mounted terminal-null query owner");

  const api = bindOwner(owner, graph, contract);
  const terminalNullCases = [
    { run: () => api.terminalNullAll({}), hasErrors: true },
    { run: () => api.terminalNullIgnore({}), hasErrors: false },
  ] as const;

  for (const { run, hasErrors } of terminalNullCases) {
    const view = run();
    const progress = view.project();
    const previousFrames = nullResponseFrames;
    const previousCompletions = rootFailureLinkCompletions;
    const result = await view.ready;
    const value = progress.value();

    if (value === undefined) throw new Error("Expected terminal-null progress");

    expect(nullResponseFrames).toBe(previousFrames + 1);
    expect(rootFailureLinkCompletions).toBe(previousCompletions + 1);
    expect(result.data).toBeNull();
    expect(result.extensions).toMatchObject({ fixture: { instanceId: fixture.instanceId } });
    expect(value.dataState).toBe("empty");
    expect(value.data).toBeNull();
    expect(value.errors).toStrictEqual(result.errors);
    expect(value.extensions).toStrictEqual(result.extensions);
    expect(progress.status()).toBe("complete");
    expect(progress.pending()).toBe(false);

    if (hasErrors) {
      expect(value.errors?.map(({ message, path }) => ({ message, path }))).toStrictEqual([
        { message: "fixture root failure", path: ["rootFailure"] },
      ]);
    } else {
      expect("errors" in value).toBe(false);
    }
  }

  const noneView = api.terminalNullNone({});
  const noneProgress = noneView.project();
  const previousNoneFrames = nullResponseFrames;
  const noneFailure = await captureFailure(noneView.ready);
  const noneResult = (noneFailure as GraphQLResultError<RootFailureData> | undefined)?.result;

  expect(nullResponseFrames).toBe(previousNoneFrames + 1);
  expect(noneFailure).toBeInstanceOf(Error);
  expect(noneResult?.data).toBeNull();
  expect(noneResult?.errors?.map(({ message }) => message)).toStrictEqual(["fixture root failure"]);
  expect(noneProgress.value()).toBeUndefined();
  expect(noneProgress.status()).toBe("failed");
  expect(noneProgress.pending()).toBe(false);

  const outputRejectedView = api.terminalNullOutputRejected({});
  const outputRejectedProgress = outputRejectedView.project();
  const previousOutputFrames = nullResponseFrames;
  const previousOutputCompletions = rootFailureLinkCompletions;
  const outputFailure = await captureFailure(outputRejectedView.ready);

  expect(nullResponseFrames).toBe(previousOutputFrames + 1);
  expect(rootFailureLinkCompletions).toBe(previousOutputCompletions + 1);
  expect(outputFailure).toBeDefined();
  expect(outputRejectedProgress.value()?.dataState).toBe("empty");
  expect(outputRejectedProgress.value()?.data).toBeNull();
  expect(outputRejectedProgress.status()).toBe("failed");
  expect(outputRejectedProgress.pending()).toBe(false);

  const outputRejectedSource = outputRejectedView.source;
  const outputRejectedKeyed = graph.at("terminal-null/output-rejected");

  if (!outputRejectedSource || !outputRejectedKeyed)
    throw new Error("Expected the completed raw terminal-null Store");

  expect(Object.is(outputRejectedSource.value, outputRejectedKeyed.value)).toBe(true);
  expect(outputRejectedSource.available.get()).toBe(true);
  expect(await outputRejectedSource.ready).toMatchObject({ data: null });
  expect(outputRejectedView.value()).toBeUndefined();

  for (const outcome of ["success", "failure"] as const) {
    const first = Promise.withResolvers<StandardSchemaV1.Result<RootFailureData>>();
    const second = Promise.withResolvers<StandardSchemaV1.Result<RootFailureData>>();
    const started = Promise.withResolvers<void>();
    let calls = 0;
    const heldOutput: StandardSchemaV1<GraphQLResult<RootFailureData>, RootFailureData> = {
      "~standard": {
        version: 1,
        vendor: "graphql-held-output-test",
        validate(value: unknown) {
          const raw = value as GraphQLResult<RootFailureData>;

          if (raw.data) return { value: raw.data };

          calls++;
          started.resolve();

          return outcome === "failure" || calls === 1 ? first.promise : second.promise;
        },
      },
    };
    const query = registerNativeQueryProfile(
      client.query({
        name: `graphql-incremental.terminal-null-held-${outcome}`,
        document: rootFailureDocument,
        key: () => `terminal-null/held-${outcome}`,
        errorPolicy: "all",
      }),
      { output: heldOutput },
    );
    const heldContract = defineContract({
      namespace: `graphql-incremental-terminal-held-${outcome}`,
      operations: { query },
    });
    const heldGraph = ownGraph(heldContract);
    const api = bindOwner(owner, heldGraph, heldContract);
    const options = {
      equals: (left: GraphQLResult<RootFailureData>, right: GraphQLResult<RootFailureData>) =>
        left.data === right.data,
    };
    const heldView = api.query({}, options);
    const heldProgress = heldView.project();
    const ready = heldView.ready;
    const observedReady = captureFailure(ready);

    try {
      await Promise.race([
        started.promise,
        ready.then(() => {
          throw new Error("The Query became ready before output validation");
        }),
      ]);
      const source = heldView.source;
      const keyed = heldGraph.at(`terminal-null/held-${outcome}`);

      if (!source || !keyed) throw new Error("Expected the completed raw terminal-null Store");

      expect(Object.is(source.value, keyed.value)).toBe(true);
      expect(source.available.get()).toBe(true);
      const original = await source.ready;

      expect(original).toMatchObject({ data: null });
      expect(heldProgress.value()?.dataState).toBe("empty");
      expect(heldProgress.value()?.data).toBeNull();
      expect(heldProgress.status()).toBe("streaming");
      expect(heldProgress.pending()).toBe(false);

      const value = { rootFailure: "validated" };

      first.resolve(
        outcome === "success" ? { value } : { issues: [{ message: "held output rejected" }] },
      );

      if (outcome === "success") {
        expect(await ready).toStrictEqual(value);
        expect(heldProgress.status()).toBe("complete");

        await heldView.revalidate();
        expect(await source.ready).toBe(original);
        const joined = api.query({}, options);
        const unread = joined.project();

        expect(unread.status()).toBe("streaming");
        expect(heldProgress.status()).toBe("streaming");
        expect(calls).toBe(3);
        const retry = captureFailure(heldView.ready);

        second.resolve({ issues: [{ message: "repeated output rejected" }] });
        const rejected = await retry;

        expect(rejected).toBeDefined();
        expect(heldProgress.status()).toBe("failed");
        expect(heldProgress.error()).toBe(rejected);
        expect(unread.status()).toBe("failed");
        expect(unread.error()).toMatchObject({
          issues: [{ message: "repeated output rejected" }],
        });
        expect(calls).toBe(3);
      } else {
        const failure = await observedReady;

        expect(failure).toBeDefined();
        expect(heldProgress.status()).toBe("failed");
        expect(heldProgress.error()).toBe(failure);
        const manual = { rootFailure: "local edit" };

        source.set({ data: manual });
        await expect(heldView.ready).resolves.toBe(manual);
        expect(heldView.project().error()).toBe(failure);
        expect(heldProgress.status()).toBe("failed");
        const late = api.query({}, options);
        const lateProgress = late.project();

        await expect(late.ready).resolves.toBe(manual);
        expect(lateProgress.value()?.data).toBeNull();
        expect(await observed(lateProgress.status, (status) => status !== "streaming")).toBe(
          "failed",
        );
        expect(lateProgress.error()).toMatchObject({
          issues: [{ message: "held output rejected" }],
        });

        const unobserved = ownGraph(heldContract);
        const direct = unobserved.api.query({}, options);

        await expect(direct.ready).resolves.toMatchObject({ data: null });
        direct.set({ data: manual });
        const joined = bindOwner(owner, unobserved, heldContract).query({}, options);
        const historical = joined.project();

        await expect(joined.ready).resolves.toBe(manual);
        expect(historical.value()?.data).toBeNull();
        expect(historical.status()).toBe("failed");
        expect(historical.error()).toMatchObject({ kind: "query-unavailable" });
      }

      expect(heldProgress.value()?.dataState).toBe("empty");
      expect(heldProgress.value()?.data).toBeNull();
      expect(heldProgress.pending()).toBe(false);
    } finally {
      first.resolve({ issues: [{ message: "held output cleanup" }] });
      second.resolve({ issues: [{ message: "held refresh cleanup" }] });
      await observedReady;
    }
  }

  const missingDataView = api.missingData({});
  const missingDataProgress = missingDataView.project();
  const missingDataFailure = await captureFailure(missingDataView.ready);
  const missingDataResult = (missingDataFailure as GraphQLResultError<EmptyVariables> | undefined)
    ?.result;

  expect(missingDataFailure).toBeInstanceOf(Error);
  expect(missingDataResponsesWithoutData).toBe(1);
  expect(missingDataLinkCompletions).toBe(1);
  expect(missingDataResult?.data).toBeUndefined();
  expect(missingDataResult?.errors?.[0]?.message).toContain("$value");
  expect(missingDataProgress.value()).toBeUndefined();
  expect(missingDataProgress.status()).toBe("failed");
  expect(missingDataProgress.pending()).toBe(false);
});

test("incremental error policies retain actual patch and completion errors", async () => {
  const fixture = await startFixture();
  const client = createGraphQLClient({
    link: new HttpLink({
      uri: fixture.graphqlUrl.replace(/\/graphql$/, "/graphql-incremental"),
    }),
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });

  clients.push(client);

  const all = client.query({
    name: "graphql-incremental.errors.all",
    document: incrementalPartialErrorDocument,
    key: () => "partial/all",
    errorPolicy: "all",
  });
  const ignore = client.query({
    name: "graphql-incremental.errors.ignore",
    document: incrementalPartialErrorDocument,
    key: () => "partial/ignore",
    errorPolicy: "ignore",
  });
  const none = client.query({
    name: "graphql-incremental.errors.none",
    document: incrementalPartialErrorDocument,
    key: () => "partial/none",
    errorPolicy: "none",
  });
  const completed = client.query({
    name: "graphql-incremental.errors.completed",
    document: incrementalStreamErrorDocument,
    key: () => "stream/completed-error",
    errorPolicy: "all",
  });
  const contract = defineContract({
    namespace: "graphql-incremental-errors",
    operations: { all, ignore, none, completed },
  });
  const graph = ownGraph(contract);
  const owner = makeOwner();
  const api = bindOwner(owner, graph, contract);

  const allView = api.all({});
  const allProgress = allView.project();
  const allResult = await allView.ready;

  expect(allResult.data?.partial).toStrictEqual({
    __typename: "PartialResult",
    ok: "partial-ok",
    broken: null,
  });
  expect(allResult.errors?.map(({ message }) => message)).toStrictEqual([
    "fixture partial field failure",
  ]);
  expect(allResult.extensions?.fixture).toStrictEqual({
    instanceId: fixture.instanceId,
    phase: "subsequent",
  });
  expect(allProgress.value()?.dataState).toBe("complete");
  expect(allProgress.value()?.errors?.map(({ message }) => message)).toStrictEqual([
    "fixture partial field failure",
  ]);
  expect(allProgress.status()).toBe("complete");

  const ignoreView = api.ignore({});
  const ignoreProgress = ignoreView.project();
  const ignoreResult = await ignoreView.ready;

  expect(ignoreResult.data?.partial).toStrictEqual({
    __typename: "PartialResult",
    ok: "partial-ok",
    broken: null,
  });
  expect(ignoreResult.errors).toBeUndefined();
  expect(ignoreResult.extensions?.fixture).toStrictEqual({
    instanceId: fixture.instanceId,
    phase: "subsequent",
  });
  expect(ignoreProgress.value()?.dataState).toBe("complete");
  expect(ignoreProgress.value()?.errors).toBeUndefined();
  expect(ignoreProgress.status()).toBe("complete");

  const noneView = api.none({});
  const noneProgress = noneView.project();
  const noneError = await captureFailure(noneView.ready);
  const noneResult = (noneError as GraphQLResultError<unknown> | undefined)?.result;

  expect(noneError).toBeInstanceOf(Error);
  expect(noneResult?.data).toMatchObject({
    partial: { ok: "partial-ok", broken: null },
  });
  expect(noneResult?.errors?.map(({ message }) => message)).toStrictEqual([
    "fixture partial field failure",
  ]);
  expect(noneResult?.extensions?.fixture).toStrictEqual({
    instanceId: fixture.instanceId,
    phase: "subsequent",
  });
  expect(noneProgress.status()).toBe("failed");
  expect(noneProgress.pending()).toBe(false);

  const completedView = api.completed({});
  const completedProgress = completedView.project();
  const completedResult = await completedView.ready;

  expect(completedResult.data?.incrementalFailureItems).toStrictEqual(["initial failure item"]);
  expect(completedResult.errors?.map(({ message }) => message)).toStrictEqual([
    "fixture incremental stream failure",
  ]);
  expect(completedResult.extensions?.fixture).toStrictEqual({
    instanceId: fixture.instanceId,
    phase: "subsequent",
  });
  expect(completedProgress.value()?.dataState).toBe("complete");
  expect(completedProgress.value()?.data).toStrictEqual({
    incrementalFailureItems: ["initial failure item"],
  });
  expect(completedProgress.value()?.errors?.map(({ message }) => message)).toStrictEqual([
    "fixture incremental stream failure",
  ]);
  expect(completedProgress.status()).toBe("complete");
  expect(completedProgress.pending()).toBe(false);
});

test("a completed deferred error preserves Apollo streaming progress", async () => {
  const fixture = await startFixture();
  const deferredFrames: Array<{
    readonly hasNext: unknown;
    readonly hasExtensions: boolean;
    readonly extensions?: Record<string, unknown>;
    readonly pendingLabels: readonly string[];
    readonly completionErrorMessages: readonly string[];
  }> = [];
  let deferredLinkCompletions = 0;
  const deferredLinkObserver = new ApolloLink((operation, forward) => {
    if (!forward) throw new Error("The deferred Link observer has no forwarded link");

    return forward(operation).pipe(
      tap({
        next(result) {
          if (operation.operationName !== "IncrementalDeferredRootFailure") return;

          const frame = result as {
            readonly hasNext?: unknown;
            readonly extensions?: Record<string, unknown>;
            readonly pending?: readonly { readonly label?: unknown }[];
            readonly completed?: readonly {
              readonly errors?: readonly { readonly message?: unknown }[];
            }[];
          };

          deferredFrames.push({
            hasNext: frame.hasNext,
            hasExtensions: Object.prototype.hasOwnProperty.call(result, "extensions"),
            extensions: frame.extensions,
            pendingLabels: (frame.pending ?? []).flatMap(({ label }) =>
              typeof label === "string" ? [label] : [],
            ),
            completionErrorMessages: (frame.completed ?? []).flatMap(({ errors }) =>
              (errors ?? []).flatMap(({ message }) =>
                typeof message === "string" ? [message] : [],
              ),
            ),
          });
        },
        complete() {
          if (operation.operationName === "IncrementalDeferredRootFailure")
            deferredLinkCompletions += 1;
        },
      }),
    );
  });
  const client = createGraphQLClient({
    link: ApolloLink.from([
      deferredLinkObserver,
      new HttpLink({
        uri: fixture.graphqlUrl.replace("/graphql", "/graphql-incremental"),
      }),
    ]),
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });

  clients.push(client);

  let deferredOutputValidationCount = 0;
  let deferredOutputValidationInput: unknown;
  const rejectedDeferredOutput: StandardSchemaV1<
    GraphQLResult<DeferredRootFailureData>,
    DeferredRootFailureData
  > = {
    "~standard": {
      version: 1,
      vendor: "graphql-deferred-root-failure-test",
      validate(value) {
        deferredOutputValidationCount += 1;
        deferredOutputValidationInput = value;

        return { issues: [{ message: "deferred output validation rejected" }] };
      },
    },
  };
  const latestExtensions = (frames: typeof deferredFrames): Record<string, unknown> | undefined => {
    let latest: Record<string, unknown> | undefined;

    for (const frame of frames) {
      if (frame.hasExtensions) latest = frame.extensions;
    }

    return latest;
  };
  const cases = [
    { policy: "all", hasErrors: true },
    { policy: "ignore", hasErrors: false },
  ] as const;

  for (const { policy, hasErrors } of cases) {
    const query = client.query({
      name: "graphql-incremental.deferred-root-failure." + policy,
      document: deferredRootFailureDocument,
      key: () => "deferred-root-failure/" + policy,
      errorPolicy: policy,
    });
    const contract = defineContract({
      namespace: "graphql-incremental-deferred-failure-" + policy,
      operations: { query },
    });
    const graph = ownGraph(contract);
    const owner = makeOwner();
    const previousFrameCount = deferredFrames.length;
    const previousCompletionCount = deferredLinkCompletions;
    const view = bindOwner(owner, graph, contract).query({});
    const progress = view.project();
    const result = await view.ready;
    const requestFrames = deferredFrames.slice(previousFrameCount);
    const finalFrame = requestFrames.at(-1);
    const extensions = latestExtensions(requestFrames);
    const value = progress.value();

    if (!finalFrame) throw new Error("Expected raw deferred response frames");
    if (!extensions) throw new Error("Expected top-level fixture extensions");
    if (!value) throw new Error("Expected deferred progress");

    expect(deferredLinkCompletions).toBe(previousCompletionCount + 1);
    expect(
      requestFrames.some(({ pendingLabels }) => pendingLabels.includes("deferred-root-failure")),
    ).toBe(true);
    expect(
      requestFrames.some(
        ({ completionErrorMessages, hasNext }) =>
          completionErrorMessages.includes("fixture root failure") && hasNext === false,
      ),
    ).toBe(true);
    expect(finalFrame.hasNext).toBe(false);
    expect(extensions).toMatchObject({
      fixture: { instanceId: fixture.instanceId, phase: "subsequent" },
    });
    expect(result.extensions).toStrictEqual(extensions);
    expect(value.extensions).toStrictEqual(extensions);
    expect(value.dataState).toBe("streaming");
    expect(progress.status()).toBe("complete");
    expect(progress.pending()).toBe(false);

    if (hasErrors) {
      expect(result.errors?.map(({ message }) => message)).toContain("fixture root failure");
      expect(value.errors?.map(({ message }) => message)).toContain("fixture root failure");
    } else {
      expect("errors" in result).toBe(false);
      expect("errors" in value).toBe(false);
    }
  }

  const outputRejectedQuery = client.query({
    name: "graphql-incremental.deferred-root-failure.output-rejected",
    document: deferredRootFailureDocument,
    key: () => "deferred-root-failure/output-rejected",
    errorPolicy: "all",
    validation: { output: rejectedDeferredOutput },
  });
  const outputRejectedContract = defineContract({
    namespace: "graphql-incremental-deferred-failure-output",
    operations: { query: outputRejectedQuery },
  });
  const outputRejectedGraph = ownGraph(outputRejectedContract);
  const outputRejectedOwner = mountQueryOwners().owners[0];

  if (!outputRejectedOwner)
    throw new Error("Expected a mounted output-rejected deferred query owner");

  const previousOutputFrameCount = deferredFrames.length;
  const previousOutputCompletionCount = deferredLinkCompletions;
  const outputRejectedView = bindOwner(
    outputRejectedOwner,
    outputRejectedGraph,
    outputRejectedContract,
  ).query({});
  const outputRejectedProgress = outputRejectedView.project();
  const outputFailure = await captureFailure(outputRejectedView.ready);
  const outputFrames = deferredFrames.slice(previousOutputFrameCount);
  const outputFinalFrame = outputFrames.at(-1);
  const outputExtensions = latestExtensions(outputFrames);

  if (!outputFinalFrame) throw new Error("Expected raw output-rejected deferred frames");
  if (!outputExtensions) throw new Error("Expected output-rejected fixture extensions");

  expect(outputFailure).toBeInstanceOf(Error);
  expect(deferredOutputValidationCount).toBe(1);

  if (
    !deferredOutputValidationInput ||
    typeof deferredOutputValidationInput !== "object" ||
    !("errors" in deferredOutputValidationInput) ||
    !Array.isArray(deferredOutputValidationInput.errors)
  )
    throw new Error("Expected GraphQL errors at deferred output validation");

  expect(deferredOutputValidationInput.errors.map(({ message }) => message)).toContain(
    "fixture root failure",
  );
  expect(deferredLinkCompletions).toBe(previousOutputCompletionCount + 1);
  expect(outputFinalFrame.hasNext).toBe(false);
  expect(
    outputFrames.some(
      ({ completionErrorMessages, hasNext }) =>
        completionErrorMessages.includes("fixture root failure") && hasNext === false,
    ),
  ).toBe(true);
  expect(outputRejectedProgress.value()?.dataState).toBe("streaming");
  expect(outputExtensions).toMatchObject({
    fixture: { instanceId: fixture.instanceId, phase: "subsequent" },
  });
  expect(outputRejectedProgress.value()?.extensions).toStrictEqual(outputExtensions);
  expect(outputRejectedProgress.status()).toBe("failed");
  expect(outputRejectedProgress.pending()).toBe(false);

  const outputRejectedSource = outputRejectedView.source;
  const outputRejectedKeyed = outputRejectedGraph.at("deferred-root-failure/output-rejected");

  if (!outputRejectedSource || !outputRejectedKeyed)
    throw new Error("Expected the completed raw deferred-failure Store");

  expect(Object.is(outputRejectedSource.value, outputRejectedKeyed.value)).toBe(true);
  expect(outputRejectedSource.available.get()).toBe(true);
  const outputRejectedResult: GraphQLResult<Partial<DeferredRootFailureData>> =
    await outputRejectedSource.ready;

  expect(outputRejectedResult.data).toStrictEqual({ __typename: "Query" });
  expect(outputRejectedResult.errors?.map(({ message }) => message)).toContain(
    "fixture root failure",
  );
  expect(outputRejectedResult.extensions).toStrictEqual(outputExtensions);
  expect(outputRejectedView.value()).toBeUndefined();

  const noneQuery = client.query({
    name: "graphql-incremental.deferred-root-failure.none",
    document: deferredRootFailureDocument,
    key: () => "deferred-root-failure/none",
    errorPolicy: "none",
  });
  const noneContract = defineContract({
    namespace: "graphql-incremental-deferred-failure-none",
    operations: { query: noneQuery },
  });
  const noneGraph = ownGraph(noneContract);
  const noneOwner = makeOwner();
  const previousNoneFrameCount = deferredFrames.length;
  const noneView = bindOwner(noneOwner, noneGraph, noneContract).query({});
  const noneProgress = noneView.project();
  const noneFailure = await captureFailure(noneView.ready);
  const noneFrames = deferredFrames.slice(previousNoneFrameCount);

  expect(noneFailure).toBeInstanceOf(Error);
  expect(
    noneFrames.some(
      ({ completionErrorMessages, hasNext }) =>
        completionErrorMessages.includes("fixture root failure") && hasNext === false,
    ),
  ).toBe(true);
  const noneResult = (noneFailure as GraphQLResultError<DeferredRootFailureData>).result;

  expect(noneResult?.errors?.map(({ message }) => message)).toContain("fixture root failure");
  expect(noneProgress.status()).toBe("failed");
  expect(noneProgress.pending()).toBe(false);
});
test("an incremental response ending before a complete emission rejects instead of casting partial data", async () => {
  const fixture = await startFixture();
  const client = createGraphQLClient({
    link: new HttpLink({
      uri: fixture.graphqlUrl.replace(/\/graphql$/, "/graphql-incremental-truncated"),
    }),
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });

  clients.push(client);

  const query = client.query({
    name: "graphql-incremental.truncated",
    document: incrementalBoardDocument,
    key: () => "incremental-board-truncated",
    revalidateAfterMs: 60_000,
  });
  const contract = defineContract({
    namespace: "graphql-incremental-truncated",
    operations: { query },
  });
  const graph = ownGraph(contract);
  const owner = makeOwner();
  const view = bindOwner(owner, graph, contract).query({});
  const progress = view.project();
  const ready = view.ready;
  const readyFailure = captureFailure(ready);

  const [partial, gate] = await Promise.all([
    observed(progress.value, (value) => value?.dataState === "streaming"),
    waitForGate(fixture, "incremental-streamed-details", "started"),
  ]);

  if (partial === undefined)
    throw new Error("Expected streaming progress before the truncated response ended");

  expect(partial.data).toHaveProperty("incrementalBoard.items");
  expect(gate.started).toBe(1);
  expect(await readyFailure).toBeInstanceOf(Error);
  expect(progress.value()?.dataState).toBe("streaming");
  expect(progress.status()).toBe("failed");
  expect(progress.pending()).toBe(false);

  const finalState = await readFixtureState(fixture);

  expect(finalState.resolverCalls.incrementalBoard).toBe(1);
  expect(finalState.gates.find(({ id }) => id === "incremental-streamed-details")).toMatchObject({
    started: 1,
    completed: 1,
    pending: false,
  });
});

test("a preseeded Apollo cache cannot supply the complete witness for an interrupted execution", async () => {
  const fixture = await startFixture();
  const cache = new InMemoryCache();
  const cachedData: IncrementalBoardData = {
    incrementalBoard: {
      items: [{ id: "cached", title: "Cached item", details: "Cached details" }],
    },
  };

  cache.writeQuery({ query: incrementalBoardDocument, data: cachedData });

  const client = createGraphQLClient({
    link: new HttpLink({
      uri: fixture.graphqlUrl.replace(/\/graphql$/, "/graphql-incremental-truncated"),
    }),
    nativeCache: { cache },
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });

  clients.push(client);

  const query = client.query({
    name: "graphql-incremental.cache-witness",
    document: incrementalBoardDocument,
    key: () => "incremental-cache-witness",
    revalidateAfterMs: 60_000,
  });
  const contract = defineContract({
    namespace: "graphql-incremental-cache-witness",
    operations: { query },
  });
  const graph = ownGraph(contract);
  const store = graph.api.query({});
  const progressStates: string[] = [];

  subscriptions.push(
    subscribe(store.progress, (snapshot) => {
      if (snapshot.hasValue) progressStates.push(snapshot.value!.dataState);
    }),
  );
  const ready = captureFailure(store.ready);
  const [streaming, gate] = await Promise.all([
    observed(
      () => store.progress.get(),
      (snapshot) => snapshot.hasValue && snapshot.value?.dataState === "streaming",
    ),
    waitForGate(fixture, "incremental-streamed-details", "started"),
  ]);

  expect(streaming.value?.dataState).toBe("streaming");
  expect(gate.started).toBe(1);
  expect(progressStates).toContain("streaming");
  expect(progressStates).not.toContain("complete");
  expect(await ready).toBeInstanceOf(Error);
  expect(store.progress.peek().status).toBe("failed");
  expect(store.progress.peek().value?.dataState).toBe("streaming");
  expect(store.progress.peek().status).not.toBe("complete");
  expect(cache.readQuery({ query: incrementalBoardDocument })).toStrictEqual(cachedData);
});

test("finite Link nesting keeps captures separate and preserves caller context", async () => {
  const fixture = await startFixture();
  const callerSymbol = Symbol("caller context");
  const reservedStringKey = "__hesperia_graphql_response_capture__";
  const callerStringValue = "caller string value";
  const callerSymbolValue = "caller symbol value";
  const callerContext = {
    headers: { "x-fixture-identity": "caller" },
    [reservedStringKey]: callerStringValue,
  };

  Reflect.set(callerContext, callerSymbol, callerSymbolValue);
  let nestedQueryStarted = false;
  let nestedOutcome: "resolved" | "rejected" | undefined;
  let nestedResult: unknown;
  let nestedError: unknown;
  let nestedSettlement: Promise<void> | undefined;
  let downstreamLinkInvocations = 0;
  const linkContexts: Array<{
    readonly value: unknown;
    readonly reservedString: unknown;
    readonly callerSymbol: unknown;
    readonly identity: unknown;
  }> = [];
  const wireResults: Array<{
    readonly value: unknown;
    readonly data: unknown;
    readonly extensions: unknown;
  }> = [];
  const read = (target: unknown, key: PropertyKey): unknown =>
    typeof target === "object" && target !== null ? Reflect.get(target, key) : undefined;
  const reenteringLink = new ApolloLink((operation, forward) => {
    if (!forward) throw new Error("The nested-query Link has no forwarded link");

    downstreamLinkInvocations += 1;
    const operationContext = operation.getContext();
    const value = read(operation.variables, "value");

    linkContexts.push({
      value,
      reservedString: read(operationContext, reservedStringKey),
      callerSymbol: read(operationContext, callerSymbol),
      identity: read(read(operationContext, "headers"), "x-fixture-identity"),
    });

    if (value === "parent" && !nestedQueryStarted) {
      nestedQueryStarted = true;
      const nestedQuery = operation.client.query({
        query: operation.query,
        variables: { ...operation.variables, value: "nested" },
        context: operation.getContext(),
        fetchPolicy: "no-cache",
        errorPolicy: "all",
      });

      nestedSettlement = nestedQuery.then(
        (result) => {
          nestedOutcome = "resolved";
          nestedResult = result;
        },
        (error: unknown) => {
          nestedOutcome = "rejected";
          nestedError = error;
        },
      );
    }

    if (value === "nested") {
      operation.setContext({
        uri: fixture.graphqlUrl.replace("/graphql", "/graphql-incremental"),
      });
    }

    return forward(operation).pipe(
      tap({
        next(result) {
          wireResults.push({
            value,
            data: read(result, "data"),
            extensions: read(result, "extensions"),
          });
        },
      }),
    );
  });
  const makeLink = () =>
    ApolloLink.from([reenteringLink, new HttpLink({ uri: fixture.graphqlUrl })]);
  const client = createGraphQLClient({ link: makeLink(), context: callerContext });

  clients.push(client);

  const query = client.query({
    name: "graphql-capture-isolation.finite-parent",
    document: fullDocument,
    key: ({ value }) => value,
  });
  const contract = defineContract({
    namespace: "graphql-capture-isolation-finite-parent",
    operations: { query },
  });
  const graph = ownGraph(contract);
  const owner = makeOwner();
  const view = bindOwner(owner, graph, contract).query({ value: "parent" });
  const parentResult = await view.ready;

  if (!nestedSettlement) throw new Error("Expected the Link to settle its nested Apollo query");

  await nestedSettlement;

  expect(nestedOutcome).toBe("resolved");
  expect(nestedError).toBeUndefined();
  expect(nestedResult).toBeDefined();
  expect(downstreamLinkInvocations).toBe(2);
  expect(linkContexts).toHaveLength(2);
  expect(read(nestedResult, "data")).toMatchObject({
    echo: "nested",
    contextEcho: { value: "nested", identity: "caller" },
  });
  expect(parentResult.data).toMatchObject({
    echo: "parent",
    contextEcho: { value: "parent", identity: "caller" },
  });

  const parentWire = wireResults.find(({ value }) => value === "parent");
  const nestedWire = wireResults.find(({ value }) => value === "nested");

  if (!parentWire || !nestedWire) throw new Error("Expected both real HTTP responses");

  expect(wireResults).toHaveLength(2);
  expect<unknown>(parentResult.extensions).toStrictEqual(parentWire.extensions);
  expect(parentWire.extensions).not.toStrictEqual(nestedWire.extensions);
  expect(read(read(parentWire.extensions, "fixture"), "instanceId")).toBe(fixture.instanceId);
  expect(read(read(parentWire.extensions, "fixture"), "phase")).toBeUndefined();
  expect(read(read(nestedWire.extensions, "fixture"), "instanceId")).toBe(fixture.instanceId);
  expect(read(read(nestedWire.extensions, "fixture"), "phase")).toBe("complete");
  expect(linkContexts).toContainEqual(
    expect.objectContaining({
      value: "parent",
      reservedString: callerStringValue,
      callerSymbol: callerSymbolValue,
      identity: "caller",
    }),
  );
  expect(linkContexts).toContainEqual(
    expect.objectContaining({
      value: "nested",
      reservedString: callerStringValue,
      callerSymbol: callerSymbolValue,
      identity: "caller",
    }),
  );
});
test("an incremental Link cannot reobserve its Hesperia-owned query", async () => {
  const fixture = await startFixture();
  let reobserveScheduled = false;
  let downstreamLinkInvocations = 0;
  let refetchSettlement: Promise<void> | undefined;
  const reobservingLink = new ApolloLink((operation, forward) => {
    if (!forward) throw new Error("The reobserving Link has no forwarded link");

    downstreamLinkInvocations += 1;

    return forward(operation).pipe(
      tap({
        complete() {
          if (operation.operationName !== "Full" || reobserveScheduled) return;

          reobserveScheduled = true;
          queueMicrotask(() => {
            const activeQueries = [...operation.client.getObservableQueries()];

            if (activeQueries.length !== 1) {
              throw new Error("Expected the owned query to be active");
            }

            const activeQuery = activeQueries[0];

            if (!activeQuery) throw new Error("Expected the active query to exist");

            refetchSettlement = activeQuery.refetch().then(
              () => undefined,
              () => undefined,
            );
          });
        },
      }),
    );
  });
  const client = createGraphQLClient({
    link: ApolloLink.from([reobservingLink, new HttpLink({ uri: fixture.graphqlUrl })]),
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });

  clients.push(client);

  const query = client.query({
    name: "graphql-incremental.link-reobserve",
    document: fullDocument,
    key: ({ value }) => value,
  });
  const contract = defineContract({
    namespace: "graphql-incremental-link-reobserve",
    operations: { query },
  });
  const graph = ownGraph(contract);
  const owner = makeOwner();
  const view = bindOwner(owner, graph, contract).query({ value: "capture-reuse" });
  const progress = view.project();
  const failure = await captureFailure(view.ready);

  if (!refetchSettlement) throw new Error("Expected the Link to reobserve the owned query");

  await refetchSettlement;

  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toBe(
    "The incremental GraphQL operation reused its Link capture",
  );
  expect(downstreamLinkInvocations).toBe(2);
  expect(progress.value()).toBeUndefined();
  expect(progress.status()).toBe("failed");
  expect(progress.pending()).toBe(false);
});

test("incremental factories require no-cache and preserve Link failures", async () => {
  const fixture = await startFixture();
  const incrementalUri = fixture.graphqlUrl.replace("/graphql", "/graphql-incremental");

  let refusedDispatches = 0;
  const observedLink = ApolloLink.from([
    new ApolloLink((operation, forward) => {
      refusedDispatches++;

      if (!forward) throw new Error("Missing incremental policy transport");

      return forward(operation);
    }),
    new HttpLink({ uri: incrementalUri }),
  ]);

  for (const fetchPolicy of ["cache-first", "cache-only", "network-only"] as const) {
    expect(() =>
      createGraphQLClient({
        link: observedLink,
        nativeCache: { cache: new InMemoryCache(), fetchPolicy },
        experimentalIncremental: { profile: "graphql17-v0.2" },
      }),
    ).toThrow("Incremental GraphQL queries require nativeCache.fetchPolicy to be no-cache");
  }

  expect(refusedDispatches).toBe(0);

  let incrementalTransportLinkError: unknown;
  const incrementalTransportObserver = new ApolloLink((operation, forward) => {
    if (!forward) throw new Error("The incremental transport observer has no forwarded link");

    return forward(operation).pipe(
      tap({
        error(error) {
          incrementalTransportLinkError = error;
        },
      }),
    );
  });
  const incrementalIgnoredTransportClient = createGraphQLClient({
    link: ApolloLink.from([
      incrementalTransportObserver,
      new HttpLink({ uri: fixture.controlUrl + "/transport-error" }),
    ]),
    queryErrorPolicy: "ignore",
    nativeCache: { cache: new InMemoryCache(), fetchPolicy: "no-cache" },
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });

  const incrementalPostFrameLinkError = new Error("incremental Link failed after a response frame");
  let incrementalUndefinedLinkErrorObserved = false;
  const incrementalPostFrameLink = new ApolloLink(
    (operation) =>
      new Observable<ApolloLink.Result>((observer) => {
        const value = operation.variables.value as string;

        if (value === "undefined-null-frame") {
          observer.next({ data: null } as unknown as ApolloLink.Result);
          incrementalUndefinedLinkErrorObserved = true;
          observer.error(undefined);

          return;
        }

        observer.next({
          data: { echo: value, contextEcho: { value, identity: null } },
          hasNext: false,
        } as unknown as ApolloLink.Result);
        observer.error(incrementalPostFrameLinkError);
      }),
  );
  const incrementalPostFrameClient = createGraphQLClient({
    link: incrementalPostFrameLink,
    queryErrorPolicy: "ignore",
    nativeCache: { cache: new InMemoryCache(), fetchPolicy: "no-cache" },
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });

  clients.push(incrementalIgnoredTransportClient, incrementalPostFrameClient);

  const ignoredTransportQuery = incrementalIgnoredTransportClient.query({
    name: "graphql-incremental-policy.ignored-transport",
    document: incrementalBoardDocument,
    key: () => "ignored-transport",
    revalidateAfterMs: 60_000,
  });
  const incrementalPostFrameQuery = incrementalPostFrameClient.query({
    name: "graphql-incremental-policy.post-frame-error",
    document: fullDocument,
    key: ({ value }) => "post-frame-error/" + value,
    revalidateAfterMs: 60_000,
  });
  const incrementalUndefinedLinkQuery = incrementalPostFrameClient.query({
    name: "graphql-incremental-policy.undefined-null-frame-error",
    document: fullDocument,
    key: ({ value }) => "undefined-null-frame-error/" + value,
    revalidateAfterMs: 60_000,
  });
  const contract = defineContract({
    namespace: "graphql-incremental-policy",
    operations: { ignoredTransportQuery, incrementalPostFrameQuery, incrementalUndefinedLinkQuery },
  });
  const graph = ownGraph(contract);
  const owner = mountQueryOwners().owners[0];

  if (!owner) throw new Error("Expected a mounted incremental policy query owner");

  const api = bindOwner(owner, graph, contract);

  const ignoredTransportView = api.ignoredTransportQuery({});
  const ignoredTransportProgress = ignoredTransportView.project();
  const ignoredTransportFailure = await captureFailure(ignoredTransportView.ready);

  expect(ignoredTransportFailure).toBeInstanceOf(Error);
  expect((ignoredTransportFailure as Error).message).toBe(
    "The incremental GraphQL operation did not produce a complete result",
  );
  expect((ignoredTransportFailure as GraphQLResultError).cause).toBe(incrementalTransportLinkError);
  expect(incrementalTransportLinkError).toBeInstanceOf(Error);
  expect(ignoredTransportProgress.status()).toBe("failed");
  expect(ignoredTransportProgress.pending()).toBe(false);
  expect(ignoredTransportProgress.value()).toBeUndefined();

  const incrementalPostFrameView = api.incrementalPostFrameQuery({ value: "frame-error" });
  const incrementalPostFrameProgress = incrementalPostFrameView.project();
  const incrementalPostFrameFailure = await captureFailure(incrementalPostFrameView.ready);

  expect(incrementalPostFrameFailure).toBeInstanceOf(Error);
  expect(
    incrementalPostFrameFailure === incrementalPostFrameLinkError ||
      (incrementalPostFrameFailure as GraphQLResultError).cause === incrementalPostFrameLinkError,
  ).toBe(true);
  expect(incrementalPostFrameProgress.status()).toBe("failed");
  expect(incrementalPostFrameProgress.pending()).toBe(false);
  expect(incrementalPostFrameProgress.value()?.dataState).not.toBe("complete");

  const undefinedFrameView = api.incrementalUndefinedLinkQuery({
    value: "undefined-null-frame",
  });
  const undefinedFrameProgress = undefinedFrameView.project();
  const undefinedFrameOutcome = await undefinedFrameView.ready.then(
    () => "resolved",
    () => "rejected",
  );

  expect(incrementalUndefinedLinkErrorObserved).toBe(true);
  expect(undefinedFrameOutcome).toBe("rejected");
  expect(undefinedFrameProgress.value()).toBeUndefined();
  expect(undefinedFrameProgress.status()).toBe("failed");
  expect(undefinedFrameProgress.pending()).toBe(false);
});

test("aborting an incremental HTTP execution interrupts its observed progress", async () => {
  const fixture = await startFixture();
  let nativeSignal: AbortSignal | undefined;
  const signalObserver = new ApolloLink((operation, forward) => {
    if (!forward) throw new Error("The incremental signal observer has no forwarded link");
    nativeSignal = operation.getContext().fetchOptions?.signal;
    return forward(operation);
  });
  const client = createGraphQLClient({
    link: ApolloLink.from([
      signalObserver,
      new HttpLink({ uri: fixture.graphqlUrl.replace(/\/graphql$/, "/graphql-incremental") }),
    ]),
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });

  clients.push(client);
  const query = client.query({
    name: "graphql-incremental.interrupted",
    document: incrementalBoardDocument,
    key: () => "interrupted",
  });
  const contract = defineContract({
    namespace: "graphql-incremental-interrupted",
    operations: { query },
  });
  const graph = ownGraph(contract);
  const caller = new AbortController();
  const {
    application,
    owners: [owner],
  } = mountQueryOwners();

  if (!owner) throw new Error("Expected a mounted incremental query owner");

  const view = bindOwner(owner, graph, contract).query({}, { abortSignal: caller.signal });
  const progress = view.project();
  const failure = captureFailure(view.ready);

  try {
    const [partial, started] = await Promise.all([
      observed(progress.value, (value) => value?.dataState === "streaming"),
      waitForGate(fixture, "incremental-streamed-details", "started"),
    ]);

    expect(partial?.dataState).toBe("streaming");
    expect(started).toMatchObject({ started: 1, completed: 0, pending: true });
    if (!nativeSignal) throw new Error("The native HTTP request did not receive its abort signal");
    expect(nativeSignal.aborted).toBe(false);
    expect(view.value()).toBeUndefined();
    expect(progress.status()).toBe("streaming");

    const reason = new DOMException("caller interrupted incremental query", "AbortError");

    caller.abort(reason);
    expect(caller.signal.reason).toBe(reason);
    expect(nativeSignal.aborted).toBe(true);
    expect(nativeSignal.reason).toBe(reason);
    expect(await failure).toBe(nativeSignal.reason);
    const aborted = await waitForGate(fixture, "incremental-streamed-details", "aborted");

    expect(aborted.aborted).toBe(1);
    expect(progress.status()).toBe("interrupted");
    expect(progress.value()?.dataState).toBe("streaming");
    expect(progress.pending()).toBe(false);
    expect(view.value()).toBeUndefined();
  } finally {
    if (!caller.signal.aborted) caller.abort();
    await application.dispose();
  }
});

test("a synchronous progress reducer can revalidate without letting the old report replace the new execution", async () => {
  const fixture = await startFixture();
  const client = createGraphQLClient({
    link: new HttpLink({
      uri: fixture.graphqlUrl.replace(/\/graphql$/, "/graphql-incremental"),
    }),
    experimentalIncremental: { profile: "graphql17-v0.2" },
  });

  clients.push(client);

  const query = client.query({
    name: "graphql-incremental.revalidate-from-reducer",
    document: fullDocument,
    key: ({ value }) => `incremental-revalidate/${value}`,
    revalidateAfterMs: 60_000,
  });
  const contract = defineContract({
    namespace: "graphql-incremental-revalidate",
    operations: { query },
  });
  const graph = ownGraph(contract);
  const owner = makeOwner();
  const view = bindOwner(owner, graph, contract).query({ value: "revalidate" });
  let revalidation: ReturnType<typeof view.revalidate> | undefined;
  let requested = false;
  const reduced = view.project({
    kind: "reduce",
    initial: [] as string[],
    step: (previous, progress) => {
      if (!requested && progress.dataState === "complete") {
        requested = true;
        revalidation = view.revalidate();
      }

      return [...previous, progress.dataState];
    },
  });

  const initial = await view.ready;

  expect(initial.data?.echo).toBe("revalidate");
  expect(requested).toBe(true);

  if (!revalidation) throw new Error("The complete progress reducer did not request revalidation");

  await revalidation;

  const finalState = await readFixtureState(fixture);

  expect(finalState.resolverCalls.echo).toBe(2);
  expect(finalState.resolverCalls.contextEcho).toBe(2);
  expect(reduced.value()).toStrictEqual(["complete"]);
  expect(reduced.status()).toBe("complete");
  expect(reduced.pending()).toBe(false);
});

for (const mutationPolicy of ["all", "none"] as const) {
  test(`factory error policies preserve native result fields (mutation ${mutationPolicy === "all" ? "default" : "override"})`, async () => {
    const fixture = await startFixture();
    const native = createGraphQLClient({
      link: new HttpLink({ uri: fixture.graphqlUrl }),
      queryErrorPolicy: "none",
      mutationErrorPolicy: mutationPolicy,
    });

    clients.push(native);

    const contract = defineContract({
      namespace: "graphql-error-policy",
      operations: {
        all: native.query({
          name: "graphql-policy.all",
          document: partialDocument,
          key: () => "all",
          errorPolicy: "all",
        }),
        none: native.query({
          name: "graphql-policy.none",
          document: partialDocument,
          key: () => "none",
        }),
        ignore: native.query({
          name: "graphql-policy.ignore",
          document: partialDocument,
          key: () => "ignore",
          errorPolicy: "ignore",
        }),
        mutationAll: native.mutation({
          name: "graphql-policy.mutation-all",
          document: writeDocument,
          affects: [],
          ...(mutationPolicy === "none" ? { errorPolicy: "all" as const } : {}),
        }),
        mutationIgnore: native.mutation({
          name: "graphql-policy.mutation-ignore",
          document: writeDocument,
          affects: [],
          errorPolicy: "ignore",
        }),
      },
    });
    const graph = ownGraph(contract);
    const owner = makeOwner();
    const api = bindOwner(owner, graph, contract);

    const all = await api.all({}).ready;

    expect(all.data).toMatchObject({ partial: { ok: "partial-ok", broken: null } });

    expect(all.errors?.[0]?.message).toBe("fixture partial field failure");

    const noneFailure = await captureFailure(api.none({}).ready);

    expect(noneFailure).toBeInstanceOf(Error);

    const noneResult = (noneFailure as GraphQLResultError<PartialData>).result;

    expect(noneResult?.data).toMatchObject({ partial: { ok: "partial-ok", broken: null } });

    expect(noneResult?.errors?.[0]?.message).toBe("fixture partial field failure");

    const ignored = await api.ignore({}).ready;

    expect(ignored.data).toMatchObject({ partial: { ok: "partial-ok", broken: null } });

    expect("errors" in ignored).toBe(false);

    expect(ignored.extensions).toStrictEqual({ fixture: { instanceId: fixture.instanceId } });

    const mutationAll = await api.mutationAll().run({ value: "mutation-all" });

    expect(mutationAll.data).toMatchObject({
      writeThenFail: { value: "mutation-all", failure: null },
    });

    expect(mutationAll.errors?.[0]?.message).toBe("fixture mutation field failure");

    const mutationIgnore = await api.mutationIgnore().run({ value: "mutation-ignore" });

    expect(mutationIgnore.data).toMatchObject({
      writeThenFail: { value: "mutation-ignore", failure: null },
    });

    expect("errors" in mutationIgnore).toBe(false);
  });
}

test("native GraphQL WebSocket subscriptions preserve ordered execution envelopes and completion", async () => {
  const fixture = await startFixture();
  const session = `graphql-ws-envelope-${randomUUID()}`;
  const socket = makeNativeWebSocketClient(fixture.graphqlWsUrl, session);
  const native = makeGraphQLClientWithLink(new GraphQLWsLink(socket));
  const contract = defineContract({
    namespace: "graphql-native-ws-envelope",
    operations: {
      none: native.subscription({
        name: "graphql-ws-envelope.none",
        document: nativeEventsDocument,
        key: ({ id }) => id,
        errorPolicy: "none",
      }),
      all: native.subscription({
        name: "graphql-ws-envelope.all",
        document: nativeEventsDocument,
        key: ({ id }) => id,
        errorPolicy: "all",
      }),
      ignore: native.subscription({
        name: "graphql-ws-envelope.ignore",
        document: nativeEventsDocument,
        key: ({ id }) => id,
        errorPolicy: "ignore",
      }),
    },
  });
  const graph = ownGraph(contract);
  const owner = makeOwner();
  const api = bindOwner(owner, graph, contract);
  const none = api.none({ id: "policy-none" });
  const all = api.all({ id: "policy-all" });
  const ignore = api.ignore({ id: "policy-ignore" });
  const secondAll = bindOwner(makeOwner(), graph, contract).all({ id: "policy-all" });
  const ids = ["policy-none", "policy-all", "policy-ignore"];
  const instanceId = (await readFixtureState(fixture)).instanceId;
  const secondAllPartial = observed(
    () => secondAll.value(),
    (result) => result?.errors?.length === 1,
  );
  const partialResults = [
    observed(
      () => none.value(),
      (result) => result?.errors?.length === 1,
    ),
    observed(
      () => all.value(),
      (result) => result?.errors?.length === 1,
    ),
    observed(
      () => ignore.value(),
      (result) => result?.data?.events.sequence === 1,
    ),
  ];

  await Promise.all(ids.map((id) => waitForSubscription(fixture, session, id, "started")));

  expect((await readSubscriptionSnapshot(fixture, session, "policy-all")).started).toBe(1);

  await Promise.all(
    ids.map((id) =>
      postSubscriptionControl(fixture, "subscription-event", session, id, {
        sequence: 1,
        value: "partial",
        broken: true,
      }),
    ),
  );

  const [nonePartialResult, allPartialResult, ignoredPartialResult] =
    await Promise.all(partialResults);
  const nonePartial = requireGraphQLResult(nonePartialResult, "none policy partial");
  const allPartial = requireGraphQLResult(allPartialResult, "all policy partial");
  const ignoredPartial = requireGraphQLResult(ignoredPartialResult, "ignore policy partial");
  const secondAllPartialResult = requireGraphQLResult(
    await secondAllPartial,
    "shared all policy partial",
  );

  expect("data" in nonePartial).toBe(false);

  expect(nonePartial.errors?.[0]?.message).toBe("fixture subscription field failure");

  expect(nonePartial.extensions).toStrictEqual({ fixture: { instanceId } });

  expect(allPartial.data?.events).toStrictEqual({
    __typename: "NativeEvent",
    sequence: 1,
    value: "partial",
    broken: null,
    fatal: "ok",
  });

  expect(allPartial.errors?.[0]?.message).toBe("fixture subscription field failure");

  expect(allPartial.extensions).toStrictEqual({ fixture: { instanceId } });

  expect(secondAllPartialResult).toStrictEqual(allPartial);

  expect(ignoredPartial.data?.events).toStrictEqual({
    __typename: "NativeEvent",
    sequence: 1,
    value: "partial",
    broken: null,
    fatal: "ok",
  });

  expect("errors" in ignoredPartial).toBe(false);

  expect(ignoredPartial.extensions).toStrictEqual({ fixture: { instanceId } });

  const successResults = [
    observed(
      () => none.value(),
      (result) => result?.data?.events.sequence === 2,
    ),
    observed(
      () => all.value(),
      (result) => result?.data?.events.sequence === 2,
    ),
    observed(
      () => ignore.value(),
      (result) => result?.data?.events.sequence === 2,
    ),
  ];

  await Promise.all(
    ids.map((id) =>
      postSubscriptionControl(fixture, "subscription-event", session, id, {
        sequence: 2,
        value: "after-error",
      }),
    ),
  );

  const [noneSuccessResult, allSuccessResult, ignoredSuccessResult] =
    await Promise.all(successResults);
  const successEnvelopes = [
    requireGraphQLResult(noneSuccessResult, "none policy next"),
    requireGraphQLResult(allSuccessResult, "all policy next"),
    requireGraphQLResult(ignoredSuccessResult, "ignore policy next"),
  ];

  for (const result of successEnvelopes) {
    expect(result.data?.events).toStrictEqual({
      __typename: "NativeEvent",
      sequence: 2,
      value: "after-error",
      broken: null,
      fatal: "ok",
    });

    expect(result.errors).toBeUndefined();

    expect(result.extensions).toStrictEqual({ fixture: { instanceId } });
  }

  const nullResultPromise = observed(
    () => all.value(),
    (result) => result?.data === null,
  );

  await postSubscriptionControl(fixture, "subscription-event", session, "policy-all", {
    sequence: 3,
    value: "null-data",
    fatal: true,
  });

  const nullResult = requireGraphQLResult(await nullResultPromise, "null-data execution");

  expect(nullResult.data).toBeNull();

  expect(nullResult.errors?.[0]?.message).toBe("fixture subscription root failure");

  expect(nullResult.extensions).toStrictEqual({ fixture: { instanceId } });

  await Promise.all(
    ids.map((id) => postSubscriptionControl(fixture, "subscription-finish", session, id)),
  );

  const completionSnapshots = await Promise.all(
    ids.map((id) => waitForSubscription(fixture, session, id, "protocolComplete")),
  );
  const finalSnapshots = await Promise.all(
    ids.map((id) => waitForSubscription(fixture, session, id, "finally")),
  );
  const closedStatuses = await Promise.all([
    observed(
      () => none.status(),
      (status) => status === "closed",
    ),
    observed(
      () => all.status(),
      (status) => status === "closed",
    ),
    observed(
      () => ignore.status(),
      (status) => status === "closed",
    ),
  ]);

  expect(completionSnapshots.map(({ protocolComplete }) => protocolComplete)).toStrictEqual([
    1, 1, 1,
  ]);

  expect(completionSnapshots.map(({ started }) => started)).toStrictEqual([1, 1, 1]);

  expect(finalSnapshots.map(({ finally: finallyCount }) => finallyCount)).toStrictEqual([1, 1, 1]);

  expect(
    finalSnapshots.map(({ clientComplete, socketClose }) => [clientComplete, socketClose]),
  ).toStrictEqual([
    [0, 0],
    [0, 0],
    [0, 0],
  ]);

  expect(closedStatuses).toStrictEqual(["closed", "closed", "closed"]);
});

test("native request validation and generator errors terminate without protocol completion", async () => {
  const fixture = await startFixture();
  const session = `graphql-ws-errors-${randomUUID()}`;
  const socket = makeNativeWebSocketClient(fixture.graphqlWsUrl, session);
  const native = makeGraphQLClientWithLink(new GraphQLWsLink(socket));
  const invalidDocument = parse(`
    subscription InvalidNativeEvents($id: ID!) {
      events(id: $id) {
        absentField
      }
    }
  `) as TypedDocumentNode<NativeEventsData, NativeEventsVariables>;
  const contract = defineContract({
    namespace: "graphql-native-ws-errors",
    operations: {
      invalid: native.subscription({
        name: "graphql-ws-errors.invalid",
        document: invalidDocument,
        key: ({ id }) => id,
        errorPolicy: "all",
      }),
      thrown: native.subscription({
        name: "graphql-ws-errors.thrown",
        document: nativeEventsDocument,
        key: ({ id }) => id,
        errorPolicy: "ignore",
      }),
    },
  });
  const graph = ownGraph(contract);
  const owner = makeOwner();
  const api = bindOwner(owner, graph, contract);
  const invalid = api.invalid({ id: "invalid-request" });
  const invalidStatus = observed(
    () => invalid.status(),
    (status) => status === "failed",
  );

  expect(await invalidStatus).toBe("failed");

  const invalidMessages = graphQLErrorMessages(invalid.error());

  expect(
    invalidMessages.some((message) => message.includes('Cannot query field "absentField"')),
  ).toBe(true);

  expect(await readSubscriptionSnapshot(fixture, session, "invalid-request")).toMatchObject({
    started: 0,
    finally: 0,
    protocolComplete: 0,
    socketClose: 0,
  });

  const thrown = api.thrown({ id: "generator-throw" });
  const thrownStatus = observed(
    () => thrown.status(),
    (status) => status === "failed",
  );

  await waitForSubscription(fixture, session, "generator-throw", "started");

  await postSubscriptionControl(fixture, "subscription-throw", session, "generator-throw");

  expect(await thrownStatus).toBe("failed");

  expect(graphQLErrorMessages(thrown.error())).toContain(
    "fixture subscription failure: generator-throw",
  );

  const thrownFinal = await waitForSubscription(fixture, session, "generator-throw", "finally");

  expect(thrownFinal).toMatchObject({ protocolComplete: 0, active: false, socketClose: 0 });
});

test("subscription return, abort, client stop, and external socket disposal retain their owners", async () => {
  const fixture = await startFixture();
  const session = `graphql-ws-lifecycle-${randomUUID()}`;
  const socket = makeNativeWebSocketClient(fixture.graphqlWsUrl, session);
  const link = new GraphQLWsLink(socket);
  const firstClient = makeGraphQLClientWithLink(link);
  const manualReturn = firstClient.subscription({
    name: "graphql-ws-lifecycle.manual-return",
    document: nativeEventsDocument,
    key: ({ id }) => id,
  });
  const manualOptions: OpenOptions = {
    abortSignal: new AbortController().signal,
    graph: "graphql-ws-manual-return" as OpenOptions["graph"],
    key: storeKey("graphql-ws-manual-return"),
    reportGap: () => undefined,
  };
  const manualIterator = manualReturn
    .open({ id: "iterator-return" }, manualOptions)
    [Symbol.asyncIterator]();

  await waitForSubscription(fixture, session, "iterator-return", "started");

  expect(await manualIterator.return?.()).toStrictEqual({ done: true, value: undefined });

  const manualComplete = await waitForSubscription(
    fixture,
    session,
    "iterator-return",
    "clientComplete",
  );

  expect(manualComplete).toMatchObject({ clientComplete: 1, protocolComplete: 0, socketClose: 0 });

  await postSubscriptionControl(fixture, "subscription-cancel", session, "iterator-return");

  const manualFinally = await waitForSubscription(fixture, session, "iterator-return", "finally");

  expect(manualFinally).toMatchObject({
    finally: 1,
    emitted: 0,
    clientComplete: 1,
    protocolComplete: 0,
    socketClose: 0,
    active: false,
  });

  const abortedDefinition = firstClient.subscription({
    name: "graphql-ws-lifecycle.abort",
    document: nativeEventsDocument,
    key: ({ id }) => id,
  });
  const abortController = new AbortController();
  const abortOptions: OpenOptions = {
    abortSignal: abortController.signal,
    graph: "graphql-ws-abort" as OpenOptions["graph"],
    key: storeKey("graphql-ws-abort"),
    reportGap: () => undefined,
  };
  const abortedIterator = abortedDefinition
    .open({ id: "signal-abort" }, abortOptions)
    [Symbol.asyncIterator]();
  const abortRead = abortedIterator.next();

  await waitForSubscription(fixture, session, "signal-abort", "started");

  const abortReason = new Error("fixture subscription was aborted by its caller");

  abortController.abort(abortReason);

  expect(await captureFailure(abortRead)).toBe(abortReason);

  const abortedComplete = await waitForSubscription(
    fixture,
    session,
    "signal-abort",
    "clientComplete",
  );

  expect(abortedComplete.clientComplete).toBe(1);

  await postSubscriptionControl(fixture, "subscription-cancel", session, "signal-abort");

  expect(await waitForSubscription(fixture, session, "signal-abort", "finally")).toMatchObject({
    finally: 1,
    emitted: 0,
    clientComplete: 1,
    protocolComplete: 0,
    socketClose: 0,
    active: false,
  });

  const stopClient = makeGraphQLClientWithLink(link);
  const stopDefinition = stopClient.subscription({
    name: "graphql-ws-lifecycle.client-stop",
    document: nativeEventsDocument,
    key: ({ id }) => id,
  });
  const stopContract = defineContract({
    namespace: "graphql-native-ws-client-stop",
    operations: { events: stopDefinition },
  });
  const stopGraph = ownGraph(stopContract);
  const stopOwner = makeOwner();
  const stoppingFeed = bindOwner(stopOwner, stopGraph, stopContract).events({
    id: "client-stop",
  });

  await waitForSubscription(fixture, session, "client-stop", "started");

  const failedAfterStop = observed(
    () => stoppingFeed.status(),
    (status) => status === "failed",
  );

  stopClient.stop();

  expect(await failedAfterStop).toBe("failed");

  await waitForSubscription(fixture, session, "client-stop", "clientComplete");

  await postSubscriptionControl(fixture, "subscription-cancel", session, "client-stop");

  const stoppedFinally = await waitForSubscription(fixture, session, "client-stop", "finally");

  expect(stoppedFinally).toMatchObject({
    finally: 1,
    emitted: 0,
    clientComplete: 1,
    protocolComplete: 0,
    socketClose: 0,
    active: false,
  });

  const laterClient = makeGraphQLClientWithLink(link);
  const laterDefinition = laterClient.subscription({
    name: "graphql-ws-lifecycle.later-operation",
    document: nativeEventsDocument,
    key: ({ id }) => id,
  });
  const laterContract = defineContract({
    namespace: "graphql-native-ws-later-operation",
    operations: { events: laterDefinition },
  });
  const laterGraph = ownGraph(laterContract);
  const laterOwner = makeOwner();
  const laterFeed = bindOwner(laterOwner, laterGraph, laterContract).events({
    id: "later-operation",
  });
  const laterValue = observed(
    () => laterFeed.value(),
    (result) => result?.data?.events.sequence === 1,
  );

  await waitForSubscription(fixture, session, "later-operation", "started");

  await postSubscriptionControl(fixture, "subscription-event", session, "later-operation", {
    sequence: 1,
    value: "same-socket",
  });

  const laterEnvelope = requireGraphQLResult(await laterValue, "later same-socket subscription");

  expect(laterEnvelope.data?.events.value).toBe("same-socket");

  const socketClose = disposeNativeWebSocketClient(socket);
  const closedSnapshot = await waitForSubscription(
    fixture,
    session,
    "later-operation",
    "socketClose",
  );

  expect(closedSnapshot.socketClose).toBe(1);

  const closedAfterSocketClose = observed(
    () => laterFeed.status(),
    (status) => status === "closed",
  );

  await postSubscriptionControl(fixture, "subscription-cancel", session, "later-operation");

  await socketClose;

  expect(await waitForSubscription(fixture, session, "later-operation", "finally")).toMatchObject({
    finally: 1,
    emitted: 1,
    clientComplete: 0,
    protocolComplete: 0,
    socketClose: 1,
    active: false,
  });

  expect(await closedAfterSocketClose).toBe("closed");
});

test("a partially drained GraphQL backlog keeps later events in order before failure", async () => {
  const events = new Subject<ApolloLink.Result>();
  const client = makeGraphQLClientWithLink(new ApolloLink(() => events));
  const definition = client.subscription({
    name: "graphql-buffered.events",
    document: nativeEventsDocument,
    key: ({ id }) => id,
  });
  const iterator = definition
    .open(
      { id: "backlog" },
      {
        abortSignal: new AbortController().signal,
        graph: "graphql-buffered" as OpenOptions["graph"],
        key: storeKey("graphql-buffered"),
        reportGap: () => undefined,
      },
    )
    [Symbol.asyncIterator]();
  const failure = new Error("connection dropped");
  const emit = (sequence: number) =>
    events.next({ data: { events: { sequence, value: "event", broken: null, fatal: "ok" } } });

  for (let i = 0; i < 3000; i++) emit(i);

  for (let i = 0; i < 2000; i++) {
    const next = await iterator.next();

    expect(next.done ? undefined : next.value.data?.events.sequence).toBe(i);
  }

  for (let i = 3000; i < 3200; i++) emit(i);

  events.error(failure);

  for (let i = 2000; i < 3200; i++) {
    const next = await iterator.next();

    expect(next.done ? undefined : next.value.data?.events.sequence).toBe(i);
  }

  expect(await captureFailure(iterator.next())).toBe(failure);
});

test("pending subscription reads stay ordered across refill and all see the terminal error", async () => {
  const events = new Subject<ApolloLink.Result>();
  const client = makeGraphQLClientWithLink(new ApolloLink(() => events));
  const definition = client.subscription({
    name: "graphql-pending.events",
    document: nativeEventsDocument,
    key: ({ id }) => id,
  });
  const iterator = definition
    .open(
      { id: "pending" },
      {
        abortSignal: new AbortController().signal,
        graph: "graphql-pending" as OpenOptions["graph"],
        key: storeKey("graphql-pending"),
        reportGap: () => undefined,
      },
    )
    [Symbol.asyncIterator]();
  const read = () =>
    iterator.next().then((next) => (next.done ? undefined : next.value.data?.events.sequence));
  const emit = (sequence: number) =>
    events.next({ data: { events: { sequence, value: "event", broken: null, fatal: "ok" } } });
  const first = read();
  const second = read();

  emit(1);

  const third = read();

  emit(2);
  emit(3);

  expect(await Promise.all([first, second, third])).toStrictEqual([1, 2, 3]);

  const fourth = read();
  const pending = [captureFailure(read()), captureFailure(read())];
  const failure = new Error("connection dropped");

  emit(4);
  events.error(failure);

  expect(await fourth).toBe(4);

  for (const cause of await Promise.all(pending)) expect(cause).toBe(failure);

  expect(await captureFailure(read())).toBe(failure);
});

test.each(["abort", "return"] as const)(
  "pending GraphQL subscription reads settle together on %s",
  async (action) => {
    const events = new Subject<ApolloLink.Result>();
    const client = makeGraphQLClientWithLink(new ApolloLink(() => events));
    const definition = client.subscription({
      name: "graphql-pending-cancellation.events",
      document: nativeEventsDocument,
      key: ({ id }) => id,
    });
    const controller = new AbortController();
    const iterator = definition
      .open(
        { id: "pending-cancellation" },
        {
          abortSignal: controller.signal,
          graph: "graphql-pending-cancellation" as OpenOptions["graph"],
          key: storeKey("graphql-pending-cancellation"),
          reportGap: () => undefined,
        },
      )
      [Symbol.asyncIterator]();
    const first = iterator.next();
    const second = iterator.next();

    if (action === "abort") {
      const reason = new Error("subscription cancelled");
      const failures = [captureFailure(first), captureFailure(second)];

      controller.abort(reason);
      for (const cause of await Promise.all(failures)) expect(cause).toBe(reason);
      expect(await captureFailure(iterator.next())).toBe(reason);
    } else {
      expect(await iterator.return?.()).toStrictEqual({ done: true, value: undefined });
      expect(await Promise.all([first, second])).toStrictEqual([
        { done: true, value: undefined },
        { done: true, value: undefined },
      ]);
      expect(await iterator.next()).toStrictEqual({ done: true, value: undefined });
    }
  },
);

test("synchronous configured Apollo links preserve policy envelopes and release on completion", async () => {
  for (const policy of ["none", "all", "ignore"] as const) {
    const callbackOrder: string[] = [];
    const executionError = new GraphQLError(`fixture errors-only ${policy}`);
    let teardownCount = 0;
    const link = new ApolloLink(
      () =>
        new Observable<ApolloLink.Result>((observer) => {
          callbackOrder.push("subscribe");
          observer.next({
            errors: [executionError],
            extensions: { fixture: "errors-only" },
          } as unknown as ApolloLink.Result);
          callbackOrder.push("next:errors-only");
          observer.next({
            data: {
              events: { sequence: 1, value: "after-errors", broken: null, fatal: "ok" },
            },
            extensions: { fixture: "valid" },
          });
          callbackOrder.push("next:valid");
          callbackOrder.push("complete");
          observer.complete();

          return () => {
            teardownCount += 1;
            callbackOrder.push("teardown");
          };
        }),
    );
    const client = makeGraphQLClientWithLink(link);
    const definition = client.subscription({
      name: `graphql-sync-link.errors-only.${policy}`,
      document: nativeEventsDocument,
      key: ({ id }) => id,
      errorPolicy: policy,
    });
    const iterator = definition
      .open(
        { id: `errors-only-${policy}` },
        {
          abortSignal: new AbortController().signal,
          graph: `graphql-sync-link-${policy}` as OpenOptions["graph"],
          key: storeKey(`graphql-sync-link-${policy}`),
          reportGap: () => undefined,
        },
      )
      [Symbol.asyncIterator]();
    const values: Array<GraphQLResult<NativeEventsData>> = [];

    while (true) {
      const item = await iterator.next();

      if (item.done) break;

      values.push(item.value);
    }

    if (policy === "ignore") {
      expect(values).toStrictEqual([
        {
          data: {
            events: { sequence: 1, value: "after-errors", broken: null, fatal: "ok" },
          },
          extensions: { fixture: "valid" },
        },
      ]);
    } else {
      expect(values).toHaveLength(2);
      expect("data" in (values[0] ?? {})).toBe(false);
      expect(values[0]?.errors?.map(({ message }) => message)).toStrictEqual([
        `fixture errors-only ${policy}`,
      ]);
      expect(values[0]?.extensions).toStrictEqual({ fixture: "errors-only" });
      expect(values[1]?.data?.events).toStrictEqual({
        sequence: 1,
        value: "after-errors",
        broken: null,
        fatal: "ok",
      });
      expect(values[1]?.errors).toBeUndefined();
    }

    expect(teardownCount).toBe(1);
    expect(callbackOrder).toStrictEqual([
      "subscribe",
      "next:errors-only",
      "next:valid",
      "complete",
      "teardown",
    ]);
  }

  const bufferedError = new Error("fixture synchronous error after buffered events");
  let bufferedErrorTeardownCount = 0;
  const bufferedErrorLink = new ApolloLink(
    () =>
      new Observable<ApolloLink.Result>((observer) => {
        observer.next({
          data: {
            events: { sequence: 11, value: "buffered-first", broken: null, fatal: "ok" },
          },
          extensions: { fixture: "buffered-first" },
        });
        observer.next({
          data: {
            events: { sequence: 12, value: "buffered-second", broken: null, fatal: "ok" },
          },
          extensions: { fixture: "buffered-second" },
        });
        observer.error(bufferedError);

        return () => {
          bufferedErrorTeardownCount += 1;
        };
      }),
  );
  const bufferedErrorClient = makeGraphQLClientWithLink(bufferedErrorLink);
  const bufferedErrorDefinition = bufferedErrorClient.subscription({
    name: "graphql-sync-link.buffered-error",
    document: nativeEventsDocument,
    key: ({ id }) => id,
    errorPolicy: "ignore",
  });
  const bufferedErrorIterator = bufferedErrorDefinition
    .open(
      { id: "buffered-error-ignore" },
      {
        abortSignal: new AbortController().signal,
        graph: "graphql-sync-link-buffered-error" as OpenOptions["graph"],
        key: storeKey("graphql-sync-link-buffered-error"),
        reportGap: () => undefined,
      },
    )
    [Symbol.asyncIterator]();

  expect(bufferedErrorTeardownCount).toBe(1);

  expect(await bufferedErrorIterator.next()).toStrictEqual({
    done: false,
    value: {
      data: {
        events: { sequence: 11, value: "buffered-first", broken: null, fatal: "ok" },
      },
      extensions: { fixture: "buffered-first" },
    },
  });

  expect(await bufferedErrorIterator.next()).toStrictEqual({
    done: false,
    value: {
      data: {
        events: { sequence: 12, value: "buffered-second", broken: null, fatal: "ok" },
      },
      extensions: { fixture: "buffered-second" },
    },
  });

  expect(await captureFailure(bufferedErrorIterator.next())).toBe(bufferedError);

  expect(bufferedErrorTeardownCount).toBe(1);

  const controller = new AbortController();
  const callbackOrder: string[] = [];
  let teardownCount = 0;
  let forwardedSignal: AbortSignal | undefined;
  const link = new ApolloLink(
    (operation) =>
      new Observable<ApolloLink.Result>((observer) => {
        callbackOrder.push("subscribe");
        forwardedSignal = operation.getContext().fetchOptions?.signal as AbortSignal | undefined;

        callbackOrder.push("next:null");
        observer.next({
          data: null,
          errors: [new GraphQLError("fixture raw null result")],
          extensions: {},
        } as unknown as ApolloLink.Result);
        callbackOrder.push("next:event");
        observer.next({
          data: {
            events: { sequence: 2, value: "following", broken: null, fatal: "ok" },
          },
          extensions: {},
        } as unknown as ApolloLink.Result);
        callbackOrder.push("complete");
        observer.complete();

        return () => {
          teardownCount += 1;
          callbackOrder.push("teardown");
        };
      }),
  );
  const native = makeGraphQLClientWithLink(link);
  const definition = native.subscription({
    name: "graphql-sync-link.events",
    document: nativeEventsDocument,
    key: ({ id }) => id,
    errorPolicy: "ignore",
  });
  const actualOpenOptions: OpenOptions = {
    abortSignal: controller.signal,
    graph: "graphql-sync-link" as OpenOptions["graph"],
    key: storeKey("graphql-sync-link"),
    reportGap: () => undefined,
  };
  const iterator = definition
    .open({ id: "synchronous-link" }, actualOpenOptions)
    [Symbol.asyncIterator]();
  const first = await iterator.next();
  const second = await iterator.next();
  const complete = await iterator.next();

  expect(forwardedSignal).toBe(controller.signal);

  expect(first).toMatchObject({ done: false, value: { data: null, extensions: {} } });

  if (first.done) throw new Error("Expected the first synchronous native result");

  expect("data" in first.value).toBe(true);

  expect("extensions" in first.value).toBe(true);

  expect(first.value.extensions).toStrictEqual({});

  expect("errors" in first.value).toBe(false);

  expect(second).toStrictEqual({
    done: false,
    value: {
      data: { events: { sequence: 2, value: "following", broken: null, fatal: "ok" } },
      extensions: {},
    },
  });

  expect(complete).toStrictEqual({ done: true, value: undefined });

  expect(teardownCount).toBe(1);

  expect(callbackOrder).toStrictEqual([
    "subscribe",
    "next:null",
    "next:event",
    "complete",
    "teardown",
  ]);

  const abortController = new AbortController();
  const abortReason = new Error("fixture synchronous subscription abort");
  const abortOrder: string[] = [];
  let abortSignal: AbortSignal | undefined;
  let lateNextAttempted = false;
  let abortTeardownCount = 0;
  const abortLink = new ApolloLink(
    (operation) =>
      new Observable<ApolloLink.Result>((observer) => {
        abortOrder.push("subscribe");
        abortSignal = operation.getContext().fetchOptions?.signal as AbortSignal | undefined;
        observer.next({
          data: {
            events: { sequence: 3, value: "buffered", broken: null, fatal: "ok" },
          },
          extensions: {},
        });
        abortOrder.push("abort");
        abortController.abort(abortReason);
        lateNextAttempted = true;
        abortOrder.push("late-next");
        observer.next({
          data: {
            events: { sequence: 4, value: "late", broken: null, fatal: "ok" },
          },
          extensions: {},
        });

        return () => {
          abortTeardownCount += 1;
          abortOrder.push("teardown");
        };
      }),
  );
  const abortClient = makeGraphQLClientWithLink(abortLink);
  const abortDefinition = abortClient.subscription({
    name: "graphql-sync-link.abort",
    document: nativeEventsDocument,
    key: ({ id }) => id,
  });
  const abortOptions: OpenOptions = {
    abortSignal: abortController.signal,
    graph: "graphql-sync-link-abort" as OpenOptions["graph"],
    key: storeKey("graphql-sync-link-abort"),
    reportGap: () => undefined,
  };
  const abortIterator = abortDefinition
    .open({ id: "synchronous-abort" }, abortOptions)
    [Symbol.asyncIterator]();

  expect(abortSignal).toBe(abortController.signal);

  expect(await captureFailure(abortIterator.next())).toBe(abortReason);

  expect(await captureFailure(abortIterator.next())).toBe(abortReason);

  expect(lateNextAttempted).toBe(true);

  expect(abortTeardownCount).toBe(1);

  expect(abortOrder).toStrictEqual(["subscribe", "abort", "late-next", "teardown"]);

  expect(() => abortClient.stop()).not.toThrow();
});

test("request, malformed-response, and transport failures stay rejected without execution data", async () => {
  const fixture = await startFixture();
  const requestClient = makeClient(fixture.graphqlUrl, {
    headers: { accept: "application/graphql-response+json" },
  });
  const decodeClient = makeClient(`${fixture.controlUrl}/decode-error`);
  const transportClient = makeClient(`${fixture.controlUrl}/transport-error`);
  const ignoredTransportCache = new InMemoryCache();
  let ignoredTransportLinkError: unknown;
  const ignoredTransportObserver = new ApolloLink((operation, forward) => {
    if (!forward) throw new Error("The ignored transport observer has no forwarded link");

    return forward(operation).pipe(
      tap({
        error(error) {
          ignoredTransportLinkError = error;
        },
      }),
    );
  });
  const ignoredTransportClient = createGraphQLClient({
    link: ApolloLink.from([
      ignoredTransportObserver,
      new HttpLink({ uri: fixture.controlUrl + "/transport-error" }),
    ]),
    queryErrorPolicy: "ignore",
    nativeCache: { cache: ignoredTransportCache, fetchPolicy: "cache-first" },
  });

  const postFrameLinkError = new Error("fixture Link error after a response frame");
  let undefinedLinkErrorObserved = false;
  const postFrameErrorLink = new ApolloLink(
    (operation) =>
      new Observable<ApolloLink.Result>((observer) => {
        const value = operation.variables.value as string;

        observer.next({
          data: { echo: value, contextEcho: { value, identity: null } },
        } as unknown as ApolloLink.Result);

        if (value === "undefined-error") {
          undefinedLinkErrorObserved = true;
          observer.error(undefined);
        } else {
          observer.error(postFrameLinkError);
        }
      }),
  );
  const postFrameErrorClient = createGraphQLClient({
    link: postFrameErrorLink,
    queryErrorPolicy: "ignore",
    nativeCache: { cache: new InMemoryCache(), fetchPolicy: "network-only" },
  });

  const synchronousLinkError = new Error("fixture Link request threw synchronously");
  const synchronousThrowClient = createGraphQLClient({
    link: new ApolloLink(() => {
      throw synchronousLinkError;
    }),
    queryErrorPolicy: "ignore",
    nativeCache: { cache: new InMemoryCache(), fetchPolicy: "network-only" },
  });

  clients.push(ignoredTransportClient, postFrameErrorClient, synchronousThrowClient);
  const requestDocument = parse(`query InvalidField { absentField }`) as TypedDocumentNode<
    EmptyVariables,
    EmptyVariables
  >;
  const contract = defineContract({
    namespace: "graphql-request-failure",
    operations: {
      request: requestClient.query({
        name: "graphql-request.invalid-field",
        document: requestDocument,
        key: () => "invalid-field",
      }),
      decode: decodeClient.query({
        name: "graphql-request.decode",
        document: fullDocument,
        key: ({ value }) => value,
      }),
      transport: transportClient.query({
        name: "graphql-request.transport",
        document: fullDocument,
        key: ({ value }) => value,
      }),
      ignoredTransport: ignoredTransportClient.query({
        name: "graphql-request.transport-ignored",
        document: fullDocument,
        key: ({ value }) => value,
      }),
      postFrameFailure: postFrameErrorClient.query({
        name: "graphql-request.post-frame-link-error",
        document: fullDocument,
        key: ({ value }) => "post-frame/" + value,
      }),
      undefinedPostFrameFailure: postFrameErrorClient.query({
        name: "graphql-request.undefined-link-error",
        document: fullDocument,
        key: ({ value }) => "undefined-post-frame/" + value,
      }),
      synchronousThrow: synchronousThrowClient.query({
        name: "graphql-request.synchronous-link-throw",
        document: fullDocument,
        key: ({ value }) => "sync-throw/" + value,
      }),
    },
  });
  const graph = ownGraph(contract);
  const [owner] = mountQueryOwners().owners;

  if (!owner) throw new Error("Expected a real mounted request-failure owner");

  const api = bindOwner(owner, graph, contract);
  const requestFailure = await captureFailure(api.request({}).ready);

  expect(requestFailure).toBeInstanceOf(Error);

  const requestResult = (requestFailure as GraphQLResultError<EmptyVariables>).result;

  expect(requestResult?.data).toBeUndefined();

  expect(requestResult?.errors?.[0]?.message).toContain('Cannot query field "absentField"');

  const decodeFailure = await captureFailure(api.decode({ value: "decode" }).ready);

  expect(decodeFailure).toBeInstanceOf(Error);

  expect(decodeFailure).not.toHaveProperty("result");

  const transportFailure = await captureFailure(api.transport({ value: "transport" }).ready);

  expect(transportFailure).toBeInstanceOf(Error);

  expect(transportFailure).not.toHaveProperty("result");

  const ignoredTransportFailure = await captureFailure(
    api.ignoredTransport({ value: "ignored" }).ready,
  );

  expect(ignoredTransportFailure).toBeInstanceOf(Error);
  expect((ignoredTransportFailure as Error).message).toBe(
    "The GraphQL request did not produce an execution result",
  );
  expect(ignoredTransportFailure).not.toHaveProperty("result");
  expect((ignoredTransportFailure as GraphQLResultError).cause).toBe(ignoredTransportLinkError);
  expect(ignoredTransportLinkError).toBeInstanceOf(Error);

  const synchronousLinkFailure = await captureFailure(
    api.synchronousThrow({ value: "sync-throw" }).ready,
  );

  expect(synchronousLinkFailure).toBeInstanceOf(Error);
  expect((synchronousLinkFailure as GraphQLResultError).cause).toBe(synchronousLinkError);
  expect(synchronousLinkFailure).not.toHaveProperty("result");
  const postFrameFailure = await captureFailure(
    api.postFrameFailure({ value: "post-frame-error" }).ready,
  );

  expect(postFrameFailure).toBeInstanceOf(Error);
  expect((postFrameFailure as GraphQLResultError).cause).toBe(postFrameLinkError);
  expect(postFrameFailure).not.toHaveProperty("result");

  const undefinedPostFrameFailure = await captureFailure(
    api.undefinedPostFrameFailure({ value: "undefined-error" }).ready,
  );

  expect(undefinedLinkErrorObserved).toBe(true);
  expect(undefinedPostFrameFailure).toBeInstanceOf(Error);
  expect((undefinedPostFrameFailure as Error).message).toBe(
    "The GraphQL request did not produce an execution result",
  );
  expect((undefinedPostFrameFailure as GraphQLResultError).cause).toBeUndefined();
  expect(undefinedPostFrameFailure).not.toHaveProperty("result");
});

test("native request sharing stays graph-scoped while fixed auth contexts stay isolated", async () => {
  const fixture = await startFixture();
  const reset = await fetch(`${fixture.controlUrl}/reset`, { method: "POST" });

  expect(reset.status).toBe(200);

  const link = new HttpLink({ uri: fixture.graphqlUrl });
  const authorClient = createGraphQLClient({
    link,
    context: { headers: { "x-fixture-identity": "author" } },
  });
  const reviewerClient = createGraphQLClient({
    link,
    context: { headers: { "x-fixture-identity": "reviewer" } },
  });

  clients.push(authorClient, reviewerClient);

  const authorDefinition = authorClient.query({
    name: "graphql-context.author",
    document: fullDocument,
    key: ({ value }) => value,
  });
  const reviewerDefinition = reviewerClient.query({
    name: "graphql-context.reviewer",
    document: fullDocument,
    key: ({ value }) => value,
  });
  const authorContract = defineContract({
    namespace: "graphql-author",
    operations: { identity: authorDefinition },
  });
  const reviewerContract = defineContract({
    namespace: "graphql-reviewer",
    operations: { identity: reviewerDefinition },
  });
  const authorGraph = ownGraph(authorContract);
  const reviewerGraph = ownGraph(reviewerContract);
  const authorOwner = makeOwner();
  const reviewerOwner = makeOwner();
  const author = bindOwner(authorOwner, authorGraph, authorContract);
  const reviewer = bindOwner(reviewerOwner, reviewerGraph, reviewerContract);
  const variables = { value: "same query variables" };
  const [authorResult, reviewerResult] = await Promise.all([
    author.identity(variables).ready,
    reviewer.identity(variables).ready,
  ]);

  expect(authorResult.data).toMatchObject({
    contextEcho: { value: variables.value, identity: "author" },
  });

  expect(reviewerResult.data).toMatchObject({
    contextEcho: { value: variables.value, identity: "reviewer" },
  });

  expect((await readFixtureState(fixture)).resolverCalls.contextEcho).toBe(2);

  const sharedCache = new InMemoryCache();
  let sharedDispatches = 0;
  const sharedIdentityLink = new ApolloLink((operation, forward) => {
    if (!forward) throw new Error("The shared cache link chain has no HTTP link");

    const identity = `shared-${++sharedDispatches}`;

    operation.setContext((current) => ({
      headers: {
        ...(current.headers as Record<string, string> | undefined),
        "x-fixture-identity": identity,
      },
    }));

    return forward(operation);
  });
  const sharedClient = createGraphQLClient({
    link: ApolloLink.from([sharedIdentityLink, link]),
    context: { headers: { "x-fixture-identity": "shared" } },
    nativeCache: { cache: sharedCache, fetchPolicy: "network-only" },
  });

  clients.push(sharedClient);
  const sharedDefinition = sharedClient.query({
    name: "graphql-context.shared",
    document: fullDocument,
    key: ({ value }) => value,
  });
  const sharedContract = defineContract({
    namespace: "graphql-shared",
    operations: { identity: sharedDefinition },
  });
  const sharedGraph = ownGraph(sharedContract);
  const separateGraph = ownGraph(sharedContract);
  const [firstOwner, secondOwner, separateGraphOwner] = mountQueryOwners([
    () => undefined,
    () => undefined,
    () => undefined,
  ]).owners;

  if (!firstOwner || !secondOwner || !separateGraphOwner)
    throw new Error("Expected three real mounted shared-cache owners");

  const first = bindOwner(firstOwner, sharedGraph, sharedContract).identity(variables);
  const second = bindOwner(secondOwner, sharedGraph, sharedContract).identity(variables);
  const third = bindOwner(separateGraphOwner, separateGraph, sharedContract).identity(variables);
  const [firstResult, secondResult, thirdResult] = await Promise.all([
    first.ready,
    second.ready,
    third.ready,
  ]);

  expect(firstResult.data?.contextEcho.identity).toBe(secondResult.data?.contextEcho.identity);
  expect(firstResult.data?.contextEcho.identity).not.toBe(thirdResult.data?.contextEcho.identity);
  expect(firstResult.data?.contextEcho.identity).toMatch(/^shared-\d+$/);
  expect(thirdResult.data?.contextEcho.identity).toMatch(/^shared-\d+$/);
  expect(sharedDispatches).toBe(2);

  for (const result of [firstResult, secondResult, thirdResult]) {
    expect(result.data).toMatchObject({
      contextEcho: { value: variables.value },
    });

    expect(result.errors).toBeUndefined();

    expect(result.extensions).toStrictEqual({ fixture: { instanceId: fixture.instanceId } });
  }

  expect((await readFixtureState(fixture)).resolverCalls.contextEcho).toBe(4);

  const sharedDiff = sharedCache.diff({
    query: fullDocument,
    variables,
    returnPartialData: true,
    optimistic: false,
  });

  expect(sharedDiff.complete).toBe(true);
  expect(sharedDiff.result).toMatchObject({
    contextEcho: { value: variables.value },
  });
  expect([
    firstResult.data?.contextEcho.identity,
    thirdResult.data?.contextEcho.identity,
  ]).toContain((sharedDiff.result as FullData).contextEcho.identity);
});

test("mutation failure retires its prediction without pretending the server write rolled back", async () => {
  const fixture = await startFixture();
  const native = makeClient(fixture.graphqlUrl);
  const state = native.query({
    name: "graphql-mutation.state",
    document: serverStateDocument,
    key: () => "state",
  });
  const write = native.mutation({
    name: "graphql-mutation.write-then-fail",
    document: writeDocument,
    affects: [
      affects(state, {
        select: () => ({}),
        on: "revalidate",
        optimistic: () => ({ data: { state: { revision: 1, writes: ["predicted"] } } }),
      }),
    ],
  });
  const contract = defineContract({ namespace: "graphql-mutation", operations: { state, write } });
  const graph = ownGraph(contract);
  const owner = makeOwner();
  const api = bindOwner(owner, graph, contract);
  const stateView = api.state({});
  const initial = await stateView.ready;

  expect(initial.data).toMatchObject({ state: { revision: 0, writes: [] } });

  let stopPrediction: (() => void) | undefined;
  let predictionStopped = false;
  const disposePrediction = () => {
    if (predictionStopped) return;

    predictionStopped = true;
    stopPrediction?.();
  };
  const predictionObserved = new Promise<GraphQLResult<ServerStateData>>((resolvePrediction) => {
    stopPrediction = subscribe(stateView.source.value, (value) => {
      if (!value?.data?.state.writes.includes("predicted")) return;

      resolvePrediction(value);
    });
  });

  subscriptions.push(disposePrediction);

  const task = api.write();
  const run = task.run({ value: "persisted-on-server" });

  expect(task.pending()).toBe(true);

  await predictionObserved;

  expect(stateView.value()).toMatchObject({
    data: { state: { revision: 1, writes: ["predicted"] } },
  });

  const mutationFailure = await captureFailure(Promise.resolve(run));

  expect(mutationFailure).toBeInstanceOf(Error);

  const failure = mutationFailure as GraphQLResultError<WriteData>;

  expect(failure.result).toMatchObject({
    data: { writeThenFail: { value: "persisted-on-server", failure: null } },
    errors: [{ message: "fixture mutation field failure", path: ["writeThenFail", "failure"] }],
    extensions: { fixture: { instanceId: fixture.instanceId } },
  });

  expect(failure.cause).toBeDefined();

  expect(task.status()).toBe("failure");

  expect(task.error()).toBe(failure);

  expect(stateView.value()).toStrictEqual(initial);

  expect(stateView.pending()).toBe(false);

  expect(stateView.status()).toBe("ready");

  const serverState = await readFixtureState(fixture);

  expect(serverState.writes).toStrictEqual(["persisted-on-server"]);

  expect(serverState.revision).toBe(1);

  expect(serverState.resolverCalls.state).toBe(1);
});

test("successful native mutation publishes its typed result and runs its declared query effect", async () => {
  const fixture = await startFixture();
  const native = makeClient(fixture.graphqlUrl);
  const state = native.query({
    name: "graphql-mutation-success.state",
    document: serverStateDocument,
    key: () => "state",
  });
  const write = native.mutation({
    name: "graphql-mutation-success.write",
    document: cleanWriteDocument,
    affects: [affects(state, { select: () => ({}), on: "revalidate" })],
  });
  const contract = defineContract({
    namespace: "graphql-mutation-success",
    operations: { state, write },
  });
  const graph = ownGraph(contract);
  const owner = makeOwner();
  const api = bindOwner(owner, graph, contract);
  const stateView = api.state({});

  await stateView.ready;

  let stopRefresh: (() => void) | undefined;
  let refreshStopped = false;
  const disposeRefresh = () => {
    if (refreshStopped) return;

    refreshStopped = true;
    stopRefresh?.();
  };
  const refreshed = new Promise<GraphQLResult<ServerStateData>>((resolveRefresh) => {
    stopRefresh = subscribe(stateView.source.value, (value) => {
      if (!value?.data?.state.writes.includes("native-success")) return;

      disposeRefresh();
      resolveRefresh(value);
    });
  });

  subscriptions.push(disposeRefresh);

  const task = api.write();
  const result = await task.run({ value: "native-success" });

  expect(result.data).toMatchObject({ writeThenFail: { value: "native-success" } });

  expect(result.errors).toBeUndefined();

  expect(result.extensions).toStrictEqual({ fixture: { instanceId: fixture.instanceId } });

  const refreshedState = await refreshed;

  expect(refreshedState.data).toMatchObject({
    state: { revision: 1, writes: ["native-success"] },
  });

  expect((await readFixtureState(fixture)).resolverCalls.state).toBe(2);

  expect(task.status()).toBe("success");

  expect(task.value()).toStrictEqual(result);
});

test("caller abort cancels a held native mutation and a late resolver cannot publish success", async () => {
  const fixture = await startFixture();
  const native = makeClient(fixture.graphqlUrl);
  const waitAtGate = native.mutation({
    name: "graphql-cancellation.wait-at-gate",
    document: gateDocument,
    affects: [],
  });
  const contract = defineContract({
    namespace: "graphql-cancellation",
    operations: { waitAtGate },
  });
  const graph = ownGraph(contract);
  const owner = makeOwner();
  const api = bindOwner(owner, graph, contract);
  const task = api.waitAtGate();
  const caller = new AbortController();
  const run = task.run({ id: "caller-abort" }, { abortSignal: caller.signal });
  const outcome = Promise.resolve(run).then(
    () => ({ status: "resolved" as const }),
    (error: unknown) => ({ status: "rejected" as const, error }),
  );

  expect((await waitForGate(fixture, "caller-abort", "started")).started).toBe(1);

  caller.abort(new DOMException("caller stopped", "AbortError"));

  expect((await waitForGate(fixture, "caller-abort", "aborted")).aborted).toBe(1);

  const release = await fetch(`${fixture.controlUrl}/release?gate=caller-abort`, {
    method: "POST",
  });

  expect(release.status).toBe(200);

  expect((await waitForGate(fixture, "caller-abort", "lateCompletion")).lateCompletions).toBe(1);

  const settled = await outcome;

  expect(settled.status).toBe("rejected");

  if (settled.status !== "rejected")
    throw new Error("Expected the caller-aborted GraphQL mutation to reject");

  expect(settled.error).toHaveProperty("name", "AbortError");

  expect(task.status()).toBe("cancelled");

  expect(task.pending()).toBe(false);

  expect(task.error()).toBeUndefined();

  expect(task.value()).toBeUndefined();
});

class WatchedCache extends InMemoryCache {
  starts = 0;
  active = 0;
  stops = 0;
  private readonly stopWaiters: Array<{ readonly after: number; readonly resolve: () => void }> =
    [];

  waitForStopAfter(count: number): Promise<void> {
    if (this.stops > count) return Promise.resolve();

    return new Promise((resolve) => this.stopWaiters.push({ after: count, resolve }));
  }

  override watch<TData = unknown, TVariables extends OperationVariables = OperationVariables>(
    options: Cache.WatchOptions<TData, TVariables>,
  ): () => void {
    this.starts++;
    const detach = super.watch(options);
    let live = true;

    this.active++;

    return () => {
      if (!live) return;

      live = false;
      this.active--;
      this.stops++;

      try {
        detach();
      } finally {
        for (let index = this.stopWaiters.length - 1; index >= 0; index--) {
          const waiter = this.stopWaiters[index]!;

          if (this.stops > waiter.after) {
            this.stopWaiters.splice(index, 1);
            waiter.resolve();
          }
        }
      }
    };
  }
}

function observed<T>(read: () => T, accept: (value: T) => boolean): Promise<T> {
  const result = Promise.withResolvers<T>();
  const value = computed(read);
  let done = false;
  let stop: (() => void) | undefined;

  const check = (next: T): void => {
    if (done || !accept(next)) return;

    done = true;
    stop?.();
    result.resolve(next);
  };

  stop = subscribe(value, check);

  if (done) stop();
  else check(value.get());

  subscriptions.push(stop);

  return result.promise;
}

test("real base-cache observations share a publisher without completing or repairing native requests", async () => {
  const fixture = await startFixture();
  const cache = new WatchedCache();
  const client = createGraphQLClient({
    link: new HttpLink({ uri: fixture.graphqlUrl }),
    nativeCache: { cache },
  });

  clients.push(client);

  const document = parse(`query CacheGate($id: ID!) { gate(id: $id) }`) as TypedDocumentNode<
    { readonly gate: string },
    { readonly id: string }
  >;
  const query = client.query({
    name: "cache.gate",
    document,
    key: ({ id }) => `cache-gate/${id}` as const,
    errorPolicy: "none",
    revalidateAfterMs: 60_000,
  });
  const contract = defineContract({ namespace: "graphql-cache-gate", operations: { query } });
  const graph = ownGraph(contract);
  const [firstOwner, secondOwner] = mountQueryOwners([() => undefined, () => undefined]).owners;

  if (!firstOwner || !secondOwner) throw new Error("Expected two mounted cache consumers");

  const first = bindOwner(firstOwner, graph, contract).query({ id: "observation" });
  const second = bindOwner(secondOwner, graph, contract).query({ id: "observation" });
  let readySettled = false;
  const ready = first.ready.then((value) => {
    readySettled = true;

    return value;
  });

  await waitForGate(fixture, "observation", "started");
  expect(cache.starts).toBe(1);
  expect(cache.active).toBe(1);

  const firstSource = first.source;
  const secondSource = second.source;
  const keyed = graph.at("cache-gate/observation");

  if (!firstSource || !secondSource || !keyed)
    throw new Error("Expected two active callers of the keyed raw query");

  expect(firstSource).not.toBe(secondSource);
  expect(Object.is(firstSource.value, keyed.value)).toBe(true);
  expect(Object.is(secondSource.value, keyed.value)).toBe(true);

  expect(first.status()).toBe("fetching");
  expect(firstSource.status.get()).toBe("fetching");

  cache.writeQuery({
    query: document,
    variables: { id: "observation" },
    data: { gate: "base-one" },
  });
  await observed(first.value, (value) => value?.data?.gate === "base-one");
  expect(keyed.value.get()).toStrictEqual({ data: { gate: "base-one" } });
  expect(second.value()).toEqual({ data: { gate: "base-one" } });
  expect(Object.keys(first.value() ?? {})).toEqual(["data"]);
  expect(first.pending()).toBe(true);
  expect(first.status()).toBe("revalidating");
  expect(firstSource.status.get()).toBe("revalidating");
  expect(readySettled).toBe(false);

  cache.recordOptimisticTransaction((layer) => {
    layer.writeQuery({
      query: document,
      variables: { id: "observation" },
      data: { gate: "optimistic" },
    });
  }, "cache-optimism");
  expect(first.value()).toEqual({ data: { gate: "base-one" } });
  expect(keyed.value.get()).toStrictEqual({ data: { gate: "base-one" } });
  cache.removeOptimistic("cache-optimism");

  await controlRequest(fixture, "release?gate=observation", "POST");
  const result = await ready;

  expect(result.data?.gate).toBe("released:observation");
  expect(result.extensions).toBeDefined();
  expect(await firstSource.ready).toBe(result);
  expect(await secondSource.ready).toBe(result);

  const failedRefresh = first.revalidate();

  await waitForGate(fixture, "observation", "started", 2);
  await controlRequest(fixture, "release?gate=observation&outcome=fail", "POST");

  await failedRefresh;

  const retainedError = first.error();
  const failedStatus = first.status();

  expect(retainedError).toBeInstanceOf(Error);
  expect(failedStatus).toBe("failed");

  cache.writeQuery({
    query: document,
    variables: { id: "observation" },
    data: { gate: "base-two" },
  });
  await observed(first.value, (value) => value?.data?.gate === "base-two");
  expect(keyed.value.get()).toStrictEqual({ data: { gate: "base-two" } });
  expect(first.error()).toBe(retainedError);
  expect(first.status()).toBe(failedStatus);
  expect(first.pending()).toBe(false);

  firstOwner.dispose();
  expect(cache.active).toBe(1);
  cache.writeQuery({
    query: document,
    variables: { id: "observation" },
    data: { gate: "second-owner" },
  });
  await observed(second.value, (value) => value?.data?.gate === "second-owner");
  expect(second.source).toBe(secondSource);
  expect(keyed.value.get()).toStrictEqual({ data: { gate: "second-owner" } });
  secondOwner.dispose();
  expect(cache.active).toBe(0);
  expect(cache.stops).toBe(1);
});

test("direct-cache confirmation skips the Apollo client default prediction", async () => {
  const fixture = await startFixture();
  const cache = new InMemoryCache();
  const link = new HttpLink({ uri: fixture.graphqlUrl });
  const adapter = createGraphQLClient({ link, nativeCache: { cache } });

  clients.push(adapter);
  const client = new ApolloClient({ cache, link });

  clients.push(client);
  const source = adapter.mutation({
    name: "driver-defaults.write",
    affects: [],
    document: writeAtGateDocument,
  });
  const update: NonNullable<
    ApolloClient.MutateOptions<WriteAtGateData, WriteAtGateVariables>["update"]
  > = (target, result) => {
    const state = result.data?.writeAtGate;

    if (state) target.writeQuery({ query: serverStateDocument, variables: {}, data: { state } });
  };
  const options = { source, cache, client, options: { update } };
  const direct = createGraphQLNativeOptimismDirectCacheDriver({
    ...options,
    optimistic(target, input) {
      target.writeQuery({
        query: serverStateDocument,
        variables: {},
        data: { state: { revision: 0, writes: [input.id] } },
      });
    },
  });
  const apollo = createGraphQLNativeOptimismApolloDriver(options);
  const graph = ownGraph(
    defineContract({
      namespace: "driver-defaults",
      operations: {
        direct: createMutation({ name: "confirm-direct", affects: [], run: direct.run }),
        apollo: createMutation({ name: "confirm-apollo", affects: [], run: apollo.run }),
      },
    }),
  );
  const predictions: string[] = [];

  client.defaultOptions.mutate = {
    optimisticResponse: ({ id }: WriteAtGateVariables): WriteAtGateData => {
      predictions.push(id);

      return { writeAtGate: { revision: 0, writes: ["predicted"] } };
    },
  };

  const read = (optimistic: boolean) =>
    cache.readQuery({ query: serverStateDocument, variables: {}, optimistic })?.state.writes;

  for (const id of ["direct", "apollo"] as const) {
    const pending = graph.api[id]({ id });
    const gate = await Promise.race([
      waitForGate(fixture, id, "started"),
      pending.then(() => {
        throw new Error("Confirmation completed before the server released " + id);
      }),
    ]);
    const visible = read(true);
    const committed = read(false);

    await controlRequest(fixture, "release?gate=" + id, "POST");
    const result = await pending;
    const writes = id === "direct" ? ["direct"] : ["direct", "apollo"];

    expect(gate.started).toBe(1);
    expect(predictions).toStrictEqual(id === "direct" ? [] : ["apollo"]);
    expect(visible).toStrictEqual(id === "direct" ? undefined : ["predicted"]);
    expect(committed).toStrictEqual(id === "direct" ? undefined : ["direct"]);
    expect(result.data?.writeAtGate.writes).toStrictEqual(writes);
    expect(read(true)).toStrictEqual(writes);
    expect(read(false)).toStrictEqual(writes);
  }
});

for (const kind of ["inline", "registered", "rollback"] as const) {
  test(`removing an unrelated layer replays the preceding ${kind} selection`, () => {
    type Result = { cards: { __typename: "Card"; id: string; writes: string[] }[] };

    const fragments = createFragmentRegistry(
      parse("fragment CardList on Query { cards { __typename id writes } }"),
    );
    const cache = new GraphQLNativeOptimismCache({ fragments });
    const query = parse(
      kind === "registered"
        ? "query Cards { ...CardList }"
        : "query Cards { cards { __typename id writes } }",
    ) as TypedDocumentNode<Result, EmptyVariables>;
    const marker = parse("query Marker { marker }") as TypedDocumentNode<
      { marker: boolean },
      EmptyVariables
    >;
    const row = { __typename: "Card" as const, id: "1", writes: ["base"] };
    const options = { query, variables: {}, optimistic: true };
    const inputs: { read: string[]; diff: string[] }[] = [];
    const failure = new Error("replay failed");
    let refuse = false;

    cache.writeQuery({ query, data: { cards: [row] } });
    cache.recordOptimisticTransaction((target) => {
      target.writeQuery({ query: marker, data: { marker: true } });
    }, "application");
    cache.recordOptimisticTransaction((target) => {
      const card = target.readQuery(options)?.cards[0];
      const diff = target.diff(options);

      if (!card || !diff.complete || !diff.result.cards[0])
        throw new Error("The replay lost a complete card");

      inputs.push({ read: card.writes, diff: diff.result.cards[0].writes });

      if (refuse) throw failure;

      target.writeQuery({
        query,
        data: { cards: [{ ...card, writes: [...card.writes, "direct"] }] },
      });
    }, "direct");

    const visible = () => cache.readQuery(options)?.cards[0]?.writes;
    const markerVisible = () => cache.readQuery({ query: marker, optimistic: true })?.marker;
    const base = { read: ["base"], diff: ["base"] };

    expect(markerVisible()).toBe(true);
    expect(inputs).toStrictEqual([base]);
    expect(visible()).toStrictEqual(["base", "direct"]);

    if (kind === "rollback") {
      refuse = true;
      expect(() => cache.removeOptimistic("application")).toThrow(failure);
      expect(markerVisible()).toBe(true);
      expect(visible()).toStrictEqual(["base", "direct"]);
      refuse = false;
    }

    cache.removeOptimistic("application");
    expect(markerVisible()).toBeUndefined();
    expect(inputs).toStrictEqual(kind === "rollback" ? [base, base, base] : [base, base]);
    expect(visible()).toStrictEqual(["base", "direct"]);
    expect(cache.readQuery({ query, optimistic: false })?.cards[0]?.writes).toStrictEqual(["base"]);
    cache.removeOptimistic("direct");
    expect(visible()).toStrictEqual(["base"]);
  });
}

test("replay preserves the caller's incomplete document and the custom entity root", () => {
  const fragments = createFragmentRegistry(
    parse("fragment CardFields on Card { __typename id ...CardWrites }"),
    parse("fragment CardWrites on Card { writes }"),
  );
  const cache = new GraphQLNativeOptimismCache({
    fragments,
    dataIdFromObject: (record) =>
      record.__typename === "Card" ? "tenant/Card/" + String(record.id) : undefined,
  });
  const row = { __typename: "Card" as const, id: "1", writes: ["base"] };
  const id = cache.identify(row);

  if (id !== "tenant/Card/1") throw new Error("Expected the configured card address");

  const fragment = parse("fragment CardSnapshot on Card { ...CardFields }");
  const query = parse("query CardParent { ...CardFields absentMarker }");
  const marker = parse("query Application { marker }");
  const parents: string[][] = [];

  cache.writeFragment({ id, fragment, data: row });
  cache.recordOptimisticTransaction((target) => {
    target.writeQuery({ query: marker, data: { marker: true } });
  }, "marker");
  cache.recordOptimisticTransaction((target) => {
    const current = target.readFragment<typeof row>({ id, fragment, optimistic: true });
    const partial = target.diff<typeof row & { absentMarker: boolean }>({
      id,
      query,
      optimistic: true,
      returnPartialData: true,
    });

    if (!current || partial.complete || !partial.missing)
      throw new Error("Expected a complete entity and one missing marker");

    expect(partial.missing.query).toBe(query);
    expect(partial.missing.missing).toStrictEqual({ absentMarker: expect.any(String) });
    expect(partial.result?.writes).toStrictEqual(["base"]);
    parents.push([...current.writes]);
    target.writeFragment({
      id,
      fragment,
      data: { ...current, writes: [...current.writes, "direct"] },
    });
  }, "direct");

  const visible = () => cache.readFragment<typeof row>({ id, fragment, optimistic: true })?.writes;

  expect(visible()).toStrictEqual(["base", "direct"]);
  cache.removeOptimistic("marker");
  expect(parents).toStrictEqual([["base"], ["base"]]);
  expect(visible()).toStrictEqual(["base", "direct"]);
  expect(cache.extract(true)).not.toHaveProperty("Card:1");
  expect(cache.readFragment<typeof row>({ id, fragment, optimistic: false })?.writes).toStrictEqual(
    ["base"],
  );
  cache.removeOptimistic("direct");
  expect(visible()).toStrictEqual(["base"]);
});

test("normal native optimism joins real adapter and Apollo cache publications", async () => {
  const fixture = await startFixture();
  const cache = new GraphQLNativeOptimismCache();
  const stateCalls = signal(0);
  const stateResponses = signal(0);
  const pendingStateRequests = signal(0);
  const baseWriteCount = signal(0);
  const auditStateRequests = new ApolloLink((operation, forward) => {
    if (!forward) throw new Error("The GraphQL link chain did not provide its next link");
    if (operation.operationName !== "ServerState") return forward(operation);

    stateCalls.set(stateCalls.get() + 1);
    pendingStateRequests.set(pendingStateRequests.get() + 1);

    return new Observable((observer) => {
      let terminal = false;
      const finish = (): void => {
        if (terminal) return;
        terminal = true;
        pendingStateRequests.set(pendingStateRequests.get() - 1);
      };
      const subscription = forward(operation).subscribe({
        next(value) {
          stateResponses.set(stateResponses.get() + 1);
          observer.next(value);
        },
        error(cause) {
          finish();
          observer.error(cause);
        },
        complete() {
          finish();
          observer.complete();
        },
      });

      return () => {
        finish();
        subscription.unsubscribe();
      };
    });
  });
  const adapter = createGraphQLClient({
    link: ApolloLink.from([auditStateRequests, new HttpLink({ uri: fixture.graphqlUrl })]),
    nativeCache: { cache },
  });

  clients.push(adapter);
  const apollo = new ApolloClient({
    cache,
    link: new HttpLink({ uri: fixture.graphqlUrl }),
    queryDeduplication: false,
  });

  clients.push(apollo);

  const stateKey = "q226-normal-state";
  let onNextKey: (() => void) | undefined;
  let redirectAtLookup = 0;
  const queryInputChecks = { count: 0 };
  const stateInput: StandardSchemaV1<string, ServerStateVariables> = {
    "~standard": {
      version: 1,
      vendor: "graphql-native-optimism-query-input-test",
      validate(value) {
        queryInputChecks.count += 1;

        if (typeof value !== "string" || value.trim().length === 0)
          return { issues: [{ message: "A query enrollment name is required" }] };

        return { value: {} };
      },
    },
  };
  const stateOutput: StandardSchemaV1<GraphQLResult<ServerStateData>, ServerStateData["state"]> = {
    "~standard": {
      version: 1,
      vendor: "graphql-native-optimism-test",
      validate(value) {
        if (value === null || typeof value !== "object")
          return { issues: [{ message: "Expected the server state result object" }] };

        const data = Reflect.get(value, "data");

        if (data === null || typeof data !== "object")
          return { issues: [{ message: "Expected the server state data" }] };

        const state = Reflect.get(data, "state");

        if (state === null || typeof state !== "object")
          return { issues: [{ message: "Expected the server state value" }] };

        const revision = Reflect.get(state, "revision");
        const writesValue = Reflect.get(state, "writes");

        if (
          typeof revision !== "number" ||
          !Number.isInteger(revision) ||
          !Array.isArray(writesValue)
        )
          return { issues: [{ message: "Expected an integer revision and write list" }] };

        const writes: string[] = [];

        for (const item of writesValue) {
          if (typeof item !== "string")
            return { issues: [{ message: "Expected string write ids" }] };

          writes.push(item);
        }

        return { value: { revision, writes } };
      },
    },
  };
  const stateQuery = adapter.query({
    name: "graphql.native-optimism.state",
    document: serverStateDocument,
    key: () => {
      const inspect = onNextKey;

      onNextKey = undefined;
      inspect?.();

      if (redirectAtLookup > 0 && --redirectAtLookup === 0) return "q226-other-state";

      return stateKey;
    },
    errorPolicy: "none",
    revalidateAfterMs: 60_000,
    validation: { input: stateInput, output: stateOutput },
  });
  const appendState = (
    current: ServerStateData["state"],
    id: string,
  ): ServerStateData["state"] => ({
    revision: current.revision + 1,
    writes: [...current.writes, id],
  });
  const selectState = (_input: WriteAtGateVariables): EmptyVariables => ({});
  const rawPrediction = (
    current: GraphQLResult<ServerStateData> | undefined,
    input: WriteAtGateVariables,
  ): GraphQLResult<ServerStateData> => {
    const state = current?.data?.state;

    if (state === undefined) throw new Error("The native state prediction has no current base");

    return { ...current, data: { state: appendState(state, input.id) } };
  };
  const boundPrediction = (
    current: ServerStateData["state"] | undefined,
    input: WriteAtGateVariables,
  ): ServerStateData["state"] => {
    if (current === undefined) throw new Error("The profile prediction has no current base");

    return appendState(current, input.id);
  };
  const sourceMutation = adapter.mutation({
    name: "graphql.native-optimism.write-at-gate",
    document: writeAtGateDocument,
    errorPolicy: "none",
    affects: [
      affects(stateQuery, {
        select: selectState,
        on: "revalidate",
        optimistic: rawPrediction,
      }),
    ],
  });
  const apolloSourceMutation = adapter.mutation({
    name: "graphql.native-optimism.apollo-write-at-gate",
    document: writeAtGateDocument,
    errorPolicy: "none",
    affects: [affects(stateQuery, { select: selectState, on: "revalidate" })],
  });
  const adapterSourceMutation = adapter.mutation({
    name: "graphql.native-optimism.adapter-write-at-gate",
    document: writeAtGateDocument,
    errorPolicy: "none",
    affects: [
      affects(stateQuery, {
        select: selectState,
        on: "invalidate",
        optimistic: rawPrediction,
      }),
    ],
  });
  const failureSelect = (_input: ValueVariables): EmptyVariables => ({});
  const failureRawPrediction = (
    current: GraphQLResult<ServerStateData> | undefined,
    input: ValueVariables,
  ): GraphQLResult<ServerStateData> => {
    const state = current?.data?.state;

    if (state === undefined) throw new Error("The failure prediction has no current base");

    return { ...current, data: { state: appendState(state, input.value) } };
  };
  const failureSourceMutation = adapter.mutation({
    name: "graphql.native-optimism.write-then-fail",
    document: writeDocument,
    errorPolicy: "none",
    affects: [
      affects(stateQuery, {
        select: failureSelect,
        on: "revalidate",
        optimistic: failureRawPrediction,
      }),
    ],
  });
  const inputChecks = { count: 0 };
  const writerInputSchema: StandardSchemaV1<string, WriteAtGateVariables> = {
    "~standard": {
      version: 1,
      vendor: "graphql-native-optimism-test",
      validate(value) {
        inputChecks.count += 1;

        if (typeof value !== "string" || value.trim().length === 0)
          return Promise.resolve({ issues: [{ message: "A nonempty write gate id is required" }] });

        return Promise.resolve({ value: { id: value.trim() } });
      },
    },
  };
  let readRawState = (): ServerStateData["state"] | undefined => undefined;
  let readBoundState = (): ServerStateData["state"] | undefined => undefined;
  const unsettledResults = new Set<string>();
  const actualPromises = new Map<string, Promise<unknown>>();
  const actualStates = new Map<string, "pending" | "fulfilled" | "rejected">();
  const observeActualPromise = (id: string, actual: Promise<unknown>): void => {
    actualPromises.set(id, actual);
    actualStates.set(id, "pending");
    void actual.then(
      () => actualStates.set(id, "fulfilled"),
      () => actualStates.set(id, "rejected"),
    );
  };
  const awaitActualPromise = async (id: string): Promise<void> => {
    const actual = actualPromises.get(id);

    if (actual === undefined) throw new Error("Expected actual native promise for " + id);
    await actual;
    expect(actualStates.get(id)).toBe("fulfilled");
  };
  const basePublications: Array<{
    readonly baseWrites: readonly string[];
    readonly visibleWrites: readonly string[] | undefined;
    readonly actualStates: readonly (readonly [string, "pending" | "fulfilled" | "rejected"])[];
    readonly pendingActuals: readonly string[];
    readonly unsettledResults: readonly string[];
  }> = [];
  let equalValuedPhase:
    | {
        readonly cache: ServerStateData["state"] | undefined;
        readonly raw: ServerStateData["state"] | undefined;
        readonly bound: ServerStateData["state"] | undefined;
        readonly actualStates: readonly (readonly [string, "pending" | "fulfilled" | "rejected"])[];
      }
    | undefined;
  const viewTransitionCount = signal(0);
  const viewTransitions: Array<{
    readonly phase: "seed" | "change";
    readonly view: "raw" | "bound";
    readonly writes: readonly string[] | undefined;
    readonly unsettledResults: readonly string[];
    readonly actualStates: readonly (readonly [string, "pending" | "fulfilled" | "rejected"])[];
    readonly baseWrites: readonly string[];
  }> = [];
  const readCacheBase = (target: ApolloCache): ServerStateData["state"] | undefined => {
    const diff = target.diff({
      query: serverStateDocument,
      variables: {},
      optimistic: false,
    });

    return diff.complete ? diff.result.state : undefined;
  };
  const recordViewTransition = (
    view: "raw" | "bound",
    writes: readonly string[] | undefined,
    phase: "seed" | "change" = "change",
  ): void => {
    viewTransitions.push({
      phase,
      view,
      writes: writes === undefined ? undefined : [...writes],
      unsettledResults: [...unsettledResults],
      actualStates: [...actualStates.entries()].map(([id, state]) => [id, state] as const),
      baseWrites: [...(readCacheBase(cache)?.writes ?? [])],
    });
    viewTransitionCount.set(viewTransitions.length);
  };
  const updateActualCache: NonNullable<
    ApolloClient.MutateOptions<WriteAtGateData, WriteAtGateVariables>["update"]
  > = (target, result, options) => {
    const variables = options.variables;

    if (variables === undefined || typeof variables.id !== "string")
      throw new TypeError("A native write response must retain its actual variables");

    const state = result.data?.writeAtGate;

    if (state === undefined) return;

    target.writeQuery({
      query: serverStateDocument,
      variables: {},
      data: { state },
    });

    // The base watch records the post-broadcast view; this callback may run in an optimistic layer.
  };
  const optimisticResponse = (variables: WriteAtGateVariables): WriteAtGateData => {
    const current = cache.readQuery({
      query: serverStateDocument,
      variables: {},
      optimistic: true,
    })?.state;

    if (current === undefined) throw new Error("The Apollo prediction has no preceding cache data");

    return { writeAtGate: appendState(current, variables.id) };
  };
  const apolloDriver = createGraphQLNativeOptimismApolloDriver({
    source: apolloSourceMutation,
    cache,
    client: apollo,
    options: {
      optimisticResponse,
      update: updateActualCache,
    },
  });
  const partialStateQuery = parse("query ReplayParent { state { revision writes } absentMarker }");
  const replayParents: string[][] = [];
  let removingAppMarker = false;
  const directDriver = createGraphQLNativeOptimismDirectCacheDriver({
    source: sourceMutation,
    cache,
    client: apollo,
    options: { update: updateActualCache },
    optimistic: (target, input) => {
      const current = target.readQuery({ query: serverStateDocument, variables: {} });

      if (current === null) throw new Error("The direct cache transaction has no seeded base");

      if (removingAppMarker) {
        const partial = target.diff<ServerStateData & { absentMarker: boolean }>({
          query: partialStateQuery,
          optimistic: true,
          returnPartialData: true,
        });

        if (partial.complete || !partial.missing) throw new Error("Expected the missing marker");

        expect(partial.result?.state?.writes).toStrictEqual(["apollo", "adapter"]);
        expect(partial.missing.query).toBe(partialStateQuery);
        expect(partial.missing.missing).toStrictEqual({ absentMarker: expect.any(String) });
        expect(Object.keys(partial.missing.variables ?? {})).toStrictEqual([]);
        replayParents.push([...current.state.writes]);
      }

      target.writeQuery({
        query: serverStateDocument,
        variables: {},
        data: { state: appendState(current.state, input.id) },
      });
    },
  });
  const failedDirectDriver = createGraphQLNativeOptimismDirectCacheDriver({
    source: failureSourceMutation,
    cache,
    client: apollo,
    optimistic: (target, input) => {
      const current = target.readQuery({ query: serverStateDocument, variables: {} });

      if (current === null) throw new Error("The failing direct transaction has no seeded base");

      target.writeQuery({
        query: serverStateDocument,
        variables: {},
        data: { state: appendState(current.state, input.value) },
      });
    },
  });
  const effect = {
    query: stateQuery,
    select: selectState,
    rawOptimistic: rawPrediction,
  };
  const failureEffect = {
    query: stateQuery,
    select: failureSelect,
    rawOptimistic: failureRawPrediction,
  };

  type RuntimeWriterOptions = {
    readonly cache: InMemoryCache;
    readonly source: typeof sourceMutation;
    readonly effect: typeof effect;
  };
  const createWriterOptions = (
    prototype: object | null,
    additionalProperties: PropertyDescriptorMap = {},
  ): RuntimeWriterOptions =>
    Object.create(prototype, {
      cache: { enumerable: true, value: cache },
      source: { enumerable: true, value: sourceMutation },
      effect: { enumerable: true, value: effect },
      ...additionalProperties,
    }) as RuntimeWriterOptions;
  const getterReads = { inheritedInputSchema: 0, inheritedDriver: 0, inputSchema: 0, driver: 0 };
  const inheritedSchemaOptions = createWriterOptions({
    get inputSchema() {
      getterReads.inheritedInputSchema += 1;
      return writerInputSchema;
    },
  });
  const inheritedDriverOptions = createWriterOptions({
    get driver() {
      getterReads.inheritedDriver += 1;
      return apolloDriver;
    },
  });
  const accessorSchemaOptions = createWriterOptions(null, {
    inputSchema: {
      configurable: true,
      get() {
        getterReads.inputSchema += 1;
        return writerInputSchema;
      },
    },
  });
  const accessorDriverOptions = createWriterOptions(null, {
    driver: {
      configurable: true,
      get() {
        getterReads.driver += 1;
        return apolloDriver;
      },
    },
  });

  for (const options of [
    inheritedSchemaOptions,
    inheritedDriverOptions,
    accessorSchemaOptions,
    accessorDriverOptions,
  ])
    expect(() => createGraphQLNativeOptimismWriter(options)).toThrow(TypeError);

  expect(getterReads).toEqual({
    inheritedInputSchema: 0,
    inheritedDriver: 0,
    inputSchema: 0,
    driver: 0,
  });

  const rejectedApolloDriver = createGraphQLNativeOptimismApolloDriver({
    source: sourceMutation,
    cache,
    client: apollo,
    options: { optimisticResponse, update: updateActualCache },
  });

  // Compatibility fields are refused before an operation can dispatch.
  expect(() =>
    createGraphQLNativeOptimismWriter({
      cache,
      source: adapterSourceMutation,
      effect: { ...effect, boundOptimistic: boundPrediction },
    } as never),
  ).toThrow(TypeError);
  expect(() =>
    createGraphQLNativeOptimismWriter({
      cache,
      source: sourceMutation,
      effect,
      driver: rejectedApolloDriver,
    } as never),
  ).toThrow(TypeError);

  expect((await readFixtureState(fixture)).gates).toEqual([]);

  const adapterWriter = createGraphQLNativeOptimismWriter({
    cache,
    source: adapterSourceMutation,
    effect,
    name: "graphql.native-optimism.adapter",
    inputSchema: writerInputSchema,
  });
  const apolloWriter = createGraphQLNativeOptimismWriter({
    cache,
    source: apolloSourceMutation,
    effect: { query: stateQuery, select: selectState },
    name: "graphql.native-optimism.apollo",
    driver: apolloDriver,
    inputSchema: writerInputSchema,
  });
  const directWriter = createGraphQLNativeOptimismWriter({
    cache,
    source: sourceMutation,
    effect,
    name: "graphql.native-optimism.direct",
    driver: directDriver,
    inputSchema: writerInputSchema,
  });
  const failedWriter = createGraphQLNativeOptimismWriter({
    cache,
    source: failureSourceMutation,
    effect: failureEffect,
    name: "graphql.native-optimism.failure",
    driver: failedDirectDriver,
  });
  const contract = defineContract({
    namespace: "graphql-native-optimism",
    operations: {
      state: stateQuery,
      source: sourceMutation,
      apolloSource: apolloSourceMutation,
      adapterSource: adapterSourceMutation,
      adapterCarrier: adapterWriter.definition,
      apolloCarrier: apolloWriter.definition,
      directCarrier: directWriter.definition,
      failure: failureSourceMutation,
      failureCarrier: failedWriter.definition,
    },
  });
  const graph = createGraphQLNativeOptimismGraph({ contract });

  graphs.add(graph);
  const stateBinding: { view?: ReturnType<ImportedApi<typeof contract>["state"]> } = {};
  const mounted = mountQueryOwners([
    (consumer) => {
      stateBinding.view = bindOwner(consumer, graph, contract).state(" q226-authored-state ");
    },
  ]);
  const owner = mounted.owners[0];
  const stateView = stateBinding.view;

  if (!owner || !stateView) throw new Error("Expected the real mounted GraphQL query owner");
  await stateView.ready;

  const enrolledSource = stateView.source;

  if (!enrolledSource) throw new Error("Expected the acquired Query source");
  const rawCaller = graph.api.state({});

  await rawCaller.ready;
  const rawAt = graph.at(stateKey);

  const original = queryStoreLifetime(rawCaller);
  const sameStore = (store: { readonly value: object } | undefined) =>
    original.isCurrent() && store?.value === rawCaller.value;

  if (!sameStore(rawAt) || !sameStore(enrolledSource))
    throw new Error("The raw graph query caller did not retain its canonical store");

  const enrollment = await enrollGraphQLNativeOptimismQuery(
    graph,
    owner,
    contract,
    "state",
    cache,
    enrolledSource,
  );
  const enrolledAt = graph.at(stateKey);

  if (!sameStore(enrolledAt))
    throw new Error("Native optimism enrollment changed the raw query incarnation");

  const rawStore = rawCaller;

  const rawInitial = rawStore.value.get();
  const initialState = rawInitial?.data?.state;

  if (initialState === undefined) throw new Error("The raw query did not retain its actual result");
  const matchesState = (
    actual: ServerStateData["state"] | undefined,
    expected: ServerStateData["state"],
  ): boolean =>
    actual?.revision === expected.revision &&
    JSON.stringify(actual?.writes) === JSON.stringify(expected.writes);

  readRawState = () => rawStore.value.get()?.data?.state;
  readBoundState = () => stateView.value();
  cache.writeQuery({
    query: serverStateDocument,
    variables: {},
    data: { state: initialState },
  });
  const seededBoundValue = stateView.value();

  if (seededBoundValue === undefined)
    throw new Error("The bound query did not retain its actual seeded result");

  const initialBoundState = { revision: 0, writes: [] as string[] };
  const initialRawState = { __typename: "MutationState", revision: 0, writes: [] as string[] };

  expect(initialState).toStrictEqual(initialRawState);
  expect(seededBoundValue).toStrictEqual(initialBoundState);

  const seededRawWrites = [...initialState.writes];

  expect(matchesState(seededBoundValue, initialState)).toBe(true);
  recordViewTransition("raw", seededRawWrites, "seed");
  recordViewTransition("bound", seededBoundValue.writes, "seed");
  let valueStops: Array<() => void> = [];
  let valueStopsActive = false;
  const startValueObservers = (): void => {
    if (valueStopsActive) return;
    const started: Array<() => void> = [];

    try {
      started.push(
        subscribe(rawStore.value, (value) =>
          recordViewTransition("raw", value?.data?.state?.writes),
        ),
      );
      started.push(
        subscribe(computed(stateView.value), (value) =>
          recordViewTransition("bound", value?.writes),
        ),
      );
      valueStops = started;
      valueStopsActive = true;
    } catch (cause) {
      const cleanupErrors: unknown[] = [];

      for (const stop of started) {
        try {
          stop();
        } catch (cleanup) {
          cleanupErrors.push(cleanup);
        }
      }

      if (cleanupErrors.length > 0)
        throw new AggregateError(
          [cause, ...cleanupErrors],
          "Could not install both value observers",
        );

      throw cause;
    }
  };
  const stopValueObservers = (): void => {
    if (!valueStopsActive) return;
    valueStopsActive = false;
    const stops = valueStops;

    valueStops = [];
    const failures: unknown[] = [];

    for (const stop of stops) {
      try {
        stop();
      } catch (cause) {
        failures.push(cause);
      }
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Could not stop both value observers");
  };

  startValueObservers();
  subscriptions.push(stopValueObservers);
  subscriptions.push(
    cache.watch<ServerStateData, ServerStateVariables>({
      query: serverStateDocument,
      variables: {},
      optimistic: false,
      immediate: false,
      callback(diff) {
        if (!diff.complete) return;
        const state = diff.result.state;

        if (state === undefined) return;
        const actualStateSnapshot = [...actualStates.entries()].map(
          ([id, state]) => [id, state] as const,
        );

        const visible = cache.readQuery({
          query: serverStateDocument,
          variables: {},
          optimistic: true,
        });

        basePublications.push({
          baseWrites: [...state.writes],
          visibleWrites: visible ? [...visible.state.writes] : undefined,
          actualStates: actualStateSnapshot,
          pendingActuals: actualStateSnapshot
            .filter(([, state]) => state === "pending")
            .map(([id]) => id),
          unsettledResults: [...unsettledResults],
        });
        baseWriteCount.set(basePublications.length);
      },
    }),
  );

  const adapterRegistered = adapterWriter.register(
    graph,
    owner,
    contract,
    { source: "adapterSource", carrier: "adapterCarrier", query: "state" },
    enrollment,
  );
  const apolloRegistered = apolloWriter.register(
    graph,
    owner,
    contract,
    { source: "apolloSource", carrier: "apolloCarrier", query: "state" },
    enrollment,
  );
  const directRegistered = directWriter.register(
    graph,
    owner,
    contract,
    { source: "source", carrier: "directCarrier", query: "state" },
    enrollment,
  );
  const failedRegistered = failedWriter.register(
    graph,
    owner,
    contract,
    { source: "failure", carrier: "failureCarrier", query: "state" },
    enrollment,
  );

  await expect(Promise.resolve(adapterRegistered.prepare("  "))).rejects.toThrow();
  expect(inputChecks.count).toBe(1);
  expect((await readFixtureState(fixture)).gates).toEqual([]);

  for (const timing of ["before-start", "in-key"] as const) {
    const abort = new AbortController();
    const cause = new Error(timing);
    const cancelled = await adapterRegistered.prepare(timing, { abortSignal: abort.signal });
    let keyCalls = 0;

    onNextKey = () => {
      keyCalls++;
      abort.abort(cause);
    };
    if (timing === "before-start") abort.abort(cause);

    expect(() => cancelled.start()).toThrow(cause);
    await expect(cancelled.operation.result).rejects.toBe(cause);
    expect(keyCalls).toBe(timing === "before-start" ? 0 : 1);
    onNextKey = undefined;
    expect(cancelled.operation.raw).toBeUndefined();
    expect("bound" in cancelled.operation).toBe(false);
    expect(cancelled.operation.actual).toBeUndefined();
    expect(() => cancelled.start()).toThrow(
      "Prepared native optimism operation can start only once",
    );
  }

  expect((await readFixtureState(fixture)).gates).toEqual([]);

  const misdirected = await adapterRegistered.prepare("redirect-at-effect");
  const refused = misdirected.operation;
  const originalResult = refused.result;
  const refusalWatch = prepareQueryResumeSource(owner, stateView)?.snapshot().primaryWatch;

  if (!refusalWatch) throw new Error("Missing the enrolled Query transfer check");

  const beforeRefusal = refusalWatch.prepareTransferCheck();
  const pendingRefusal = "The observed Query has unresolved or changed mutation work";
  let checkedExclusion = false;
  let refusal: unknown;

  // Admission sees the enrolled key. Inspect transfer at the SDK's second lookup.
  onNextKey = () => {
    onNextKey = () => {
      expect(() => refusalWatch.prepareTransferCheck()).toThrow(pendingRefusal);
      checkedExclusion = true;
    };
  };
  redirectAtLookup = 2;

  try {
    misdirected.start();
  } catch (cause) {
    refusal = cause;
  }

  expect(redirectAtLookup).toBe(0);
  expect(checkedExclusion).toBe(true);
  expect(refusal).toBeInstanceOf(TypeError);
  expect(refusal).toHaveProperty("message", "Native optimism lost the enrolled Query Store");
  expect(refused.result).toBe(originalResult);
  expect(await captureFailure(originalResult)).toBe(refusal);
  expect(refused.raw).toBeUndefined();
  expect(refused.actual).toBeUndefined();
  expect(refused.protocolFailure).toBeUndefined();
  expect((await readFixtureState(fixture)).gates).toEqual([]);
  expect(readRawState()).toStrictEqual(initialState);
  expect(readRawState()).toStrictEqual(initialRawState);
  expect(readBoundState()).toStrictEqual(initialBoundState);

  if (!refused.retirement) throw new Error("Missing selector refusal retirement");

  await refused.retirement;
  expect(refused.retirementFailure).toBeUndefined();
  expect(beforeRefusal).toThrow(pendingRefusal);
  refusalWatch.prepareTransferCheck()();

  const adapterPrepared = await adapterRegistered.prepare(" adapter ");

  let inspected = false;

  onNextKey = () => {
    expect(adapterPrepared.operation.raw).toBeUndefined();
    expect(adapterPrepared.operation.actual).toBeUndefined();
    expect(() => adapterPrepared.start()).toThrow(
      "Prepared native optimism operation can start only once",
    );
    inspected = true;
  };

  unsettledResults.add("adapter");
  const adapterExecution = adapterPrepared.start();

  expect(inspected).toBe(true);

  void adapterExecution.result.then(
    () => unsettledResults.delete("adapter"),
    () => unsettledResults.delete("adapter"),
  );
  void adapterExecution.raw.catch(() => undefined);
  expect("bound" in adapterExecution).toBe(false);

  // An application transaction between the two writers must keep its own public name.
  const appName = "application-between-writers";
  const appDocument = parse("query LocalMarker { marker }") as TypedDocumentNode<
    { marker: string },
    EmptyVariables
  >;
  const appMarker = (optimistic: boolean) =>
    cache.readQuery({ query: appDocument, variables: {}, optimistic })?.marker;

  cache.recordOptimisticTransaction((target) => {
    const earlier = target.readQuery({
      query: serverStateDocument,
      variables: {},
      optimistic: true,
    });

    if (!earlier) throw new Error("The application layer lost the enrolled Query");

    target.writeQuery({
      query: appDocument,
      variables: {},
      data: { marker: earlier.state.writes.join("/") },
    });
  }, appName);
  subscriptions.push(() => cache.removeOptimistic(appName));
  expect(appMarker(true)).toBe("adapter");
  expect(appMarker(false)).toBeUndefined();

  const apolloPrepared = await apolloRegistered.prepare(" apollo ");

  unsettledResults.add("apollo");
  const apolloExecution = apolloPrepared.start();

  void apolloExecution.result.then(
    () => unsettledResults.delete("apollo"),
    () => unsettledResults.delete("apollo"),
  );
  void apolloExecution.raw.catch(() => undefined);
  expect("bound" in apolloExecution).toBe(false);

  const rollbackId = "apollo-rollback";
  const rollbackAbort = new AbortController();
  const rollback = (
    await apolloRegistered.prepare(rollbackId, { abortSignal: rollbackAbort.signal })
  ).start();

  if (!rollback.actual || !rollback.retirement)
    throw new Error("The rollback control requires an actual Apollo mutation and its cleanup");

  const rollbackOutcomes = Promise.allSettled([
    rollback.actual,
    rollback.result,
    rollback.raw,
    rollback.retirement,
  ] as const);
  const directPrepared = await directRegistered.prepare(" direct ");

  unsettledResults.add("direct");
  const directExecution = directPrepared.start();

  void directExecution.result.then(
    () => unsettledResults.delete("direct"),
    () => unsettledResults.delete("direct"),
  );
  void directExecution.raw.catch(() => undefined);
  expect("bound" in directExecution).toBe(false);

  const gateStarts = await Promise.all([
    waitForGate(fixture, "adapter", "started"),
    waitForGate(fixture, "apollo", "started"),
    waitForGate(fixture, "direct", "started"),
  ]);

  expect((await waitForGate(fixture, rollbackId, "started")).started).toBe(1);

  const visibleWrites = () =>
    cache.readQuery({ query: serverStateDocument, variables: {}, optimistic: true })?.state.writes;
  const withRollback = ["adapter", "apollo", rollbackId, "direct"];

  expect(visibleWrites()).toEqual(withRollback);
  expect(readBoundState()?.writes).toEqual(withRollback);
  expect(matchesState(await stateView.ready, initialState)).toBe(true);

  rollbackAbort.abort(new DOMException("Cancel only the second Apollo write", "AbortError"));
  const [actual, result, raw, cleanup] = await rollbackOutcomes;

  if (actual.status !== "rejected" || result.status !== "rejected")
    throw new Error("The cancelled Apollo mutation unexpectedly fulfilled");

  expect(result.reason).toBe(actual.reason);
  expect(raw.status).toBe("rejected");
  expect(cleanup.status).toBe("fulfilled");
  expect(rollback.retirementFailure).toBeUndefined();
  expect((await waitForGate(fixture, rollbackId, "aborted")).aborted).toBe(1);
  expect(visibleWrites()).toEqual(["adapter", "apollo", "direct"]);
  expect(readBoundState()?.writes).toEqual(["adapter", "apollo", "direct"]);
  expect(matchesState(await stateView.ready, initialState)).toBe(true);

  if (adapterExecution.actual === undefined)
    throw new Error("The adapter driver did not expose its actual promise");

  if (apolloExecution.actual === undefined)
    throw new Error("The Apollo driver did not expose its actual promise");

  if (directExecution.actual === undefined)
    throw new Error("The direct-cache driver did not expose its actual promise");

  observeActualPromise("adapter", adapterExecution.actual);
  observeActualPromise("apollo", apolloExecution.actual);
  observeActualPromise("direct", directExecution.actual);
  expect(actualStates.get("adapter")).toBe("pending");
  expect(actualStates.get("apollo")).toBe("pending");
  expect(actualStates.get("direct")).toBe("pending");
  // The validated committed result is distinct from any pending prediction.
  expect(matchesState(await stateView.ready, initialState)).toBe(true);
  await observed(
    () => readBoundState()?.writes,
    (writes) =>
      writes?.includes("adapter") === true &&
      writes.includes("apollo") &&
      writes.includes("direct"),
  );
  const rawBeforeFailure = readRawState();
  const boundBeforeFailure = readBoundState();
  const baseBeforeFailure = readCacheBase(cache);

  if (
    rawBeforeFailure === undefined ||
    boundBeforeFailure === undefined ||
    baseBeforeFailure === undefined
  )
    throw new Error("The failed-query control requires complete raw, bound, and base values");

  await controlRequest(fixture, "fail-next-state", "POST");
  const failedCalls = stateCalls.get();
  const failedResponses = stateResponses.get();
  const failedRefresh = rawCaller.revalidate();

  void failedRefresh.catch(() => undefined);
  await observed(
    () => stateCalls.get(),
    (count) => count > failedCalls,
  );
  await observed(
    () => stateResponses.get(),
    (count) => count > failedResponses,
  );
  await observed(
    () => pendingStateRequests.get(),
    (count) => count === 0,
  );
  await observed(
    () => rawStore.status.get(),
    (status) => status === "failed",
  );
  await Promise.allSettled([failedRefresh]);
  expect(await captureFailure(rawStore.ready)).toBeInstanceOf(Error);
  expect(matchesState(readRawState(), rawBeforeFailure)).toBe(true);
  expect(matchesState(readBoundState(), boundBeforeFailure)).toBe(true);
  expect(matchesState(readCacheBase(cache), baseBeforeFailure)).toBe(true);
  expect([...actualStates.entries()]).toEqual([
    ["adapter", "pending"],
    ["apollo", "pending"],
    ["direct", "pending"],
  ]);
  const olderQueryCalls = stateCalls.get();
  const olderQueryResponses = stateResponses.get();
  const olderQueryRefresh = stateView.revalidate();

  await observed(
    () => stateResponses.get(),
    (count) => count > olderQueryResponses,
  );
  await olderQueryRefresh;
  expect(stateCalls.get()).toBe(olderQueryCalls + 1);
  expect(pendingStateRequests.get()).toBe(0);
  expect(rawStore.status.get()).toBe("ready");
  expect(stateView.status()).toBe("ready");

  const recoveredBase = await rawStore.ready;

  expect(recoveredBase.data?.state).toStrictEqual(initialRawState);
  expect(await stateView.ready).toStrictEqual(initialBoundState);

  const rawRecoveryCalls = stateCalls.get();
  const rawRecoveryCaller = graph.api.state({});

  if (!sameStore(rawRecoveryCaller) || !queryStoreLifetime(rawRecoveryCaller).isCurrent())
    throw new Error("The failed raw query did not recover on the same target");

  expect(rawRecoveryCaller.status.get()).toBe("ready");
  expect(await rawRecoveryCaller.ready).toBe(recoveredBase);
  expect(stateCalls.get()).toBe(rawRecoveryCalls);
  await rawRecoveryCaller.revalidate();

  await observed(
    () => stateCalls.get(),
    (count) => count > rawRecoveryCalls,
  );
  const rawRecoveryResult = await rawRecoveryCaller.ready;

  await observed(
    () => pendingStateRequests.get(),
    (count) => count === 0,
  );
  expect(stateCalls.get()).toBe(rawRecoveryCalls + 1);
  const serverAfterRawRecovery = await readFixtureState(fixture);

  expect(
    matchesState(rawRecoveryResult.data?.state, {
      revision: serverAfterRawRecovery.revision,
      writes: serverAfterRawRecovery.writes,
    }),
  ).toBe(true);
  const pendingEqualValue: ServerStateData["state"] = {
    revision: 3,
    writes: ["adapter", "apollo", "direct"],
  };

  const pendingRawValue: ServerStateData["state"] = {
    revision: 2,
    writes: ["adapter", "direct"],
  };

  expect(matchesState(readRawState(), pendingRawValue)).toBe(true);
  expect(matchesState(readBoundState(), pendingEqualValue)).toBe(true);
  expect(matchesState(readCacheBase(cache), { revision: 0, writes: [] })).toBe(true);
  expect([...actualStates.entries()]).toEqual([
    ["adapter", "pending"],
    ["apollo", "pending"],
    ["direct", "pending"],
  ]);
  const optimisticStateDiff = cache.diff({
    query: serverStateDocument,
    variables: {},
    optimistic: true,
  });

  equalValuedPhase = {
    cache: optimisticStateDiff.complete ? optimisticStateDiff.result.state : undefined,
    raw: readRawState(),
    bound: readBoundState(),
    actualStates: [...actualStates.entries()].map(([id, state]) => [id, state] as const),
  };

  const supersededGateId = "q226-superseded-raw-state";
  const serverBeforeSuperseded = await readFixtureState(fixture);

  expect(serverBeforeSuperseded).toMatchObject({ revision: 0, writes: [] });
  const supersededRawCaller = graph.api.state({ gateId: supersededGateId, holdGate: true });

  if (!sameStore(supersededRawCaller) || !queryStoreLifetime(supersededRawCaller).isCurrent())
    throw new Error("The superseded request did not reuse the exact raw query target");

  const supersededCalls = stateCalls.get();
  const supersededRawRefresh = supersededRawCaller.revalidate();

  void supersededRawRefresh.catch(() => undefined);
  const supersededGateStarted = await waitForGate(fixture, supersededGateId, "started");

  expect(supersededGateStarted.started).toBe(1);
  await observed(
    () => stateCalls.get(),
    (count) => count > supersededCalls,
  );

  const apolloUpdates = baseWriteCount.get();

  await controlRequest(fixture, "release?gate=apollo", "POST");
  await waitForGate(fixture, "apollo", "completed");
  const apolloPublication = await observed(
    () => baseWriteCount.get(),
    (count) => count > apolloUpdates,
  );

  expect(apolloPublication).toBeGreaterThan(apolloUpdates);
  const apolloBaseWrite = basePublications.find(
    ({ baseWrites, actualStates }) =>
      baseWrites.includes("apollo") &&
      actualStates.some(([id, state]) => id === "apollo" && state === "pending"),
  );

  if (!apolloBaseWrite)
    throw new Error("Expected an Apollo base change while its actual promise was pending");

  await awaitActualPromise("apollo");
  const apolloResult = await apolloExecution.result;
  const apolloCommittedState = apolloResult.data?.writeAtGate;

  if (apolloCommittedState === undefined)
    throw new Error("The Apollo driver omitted its actual committed state");

  await apolloExecution.raw;

  if (apolloExecution.retirement === undefined)
    throw new Error("The started operation did not retain retirement");

  await apolloExecution.retirement;
  expect(appMarker(true)).toBe("apollo/adapter");
  expect(appMarker(false)).toBeUndefined();
  expect(visibleWrites()).toEqual(["apollo", "adapter", "direct"]);

  const callsBeforeMarkerRemoval = stateCalls.get();
  const rawBeforeMarkerRemoval = readRawState()?.writes.slice();
  const beforeRemoval = cache.diff<ServerStateData & { absentMarker: boolean }>({
    query: partialStateQuery,
    optimistic: true,
    returnPartialData: true,
  });

  expect(beforeRemoval.complete).toBe(false);
  expect(beforeRemoval.result?.state?.writes).toStrictEqual(["apollo", "adapter", "direct"]);
  expect(beforeRemoval.missing?.query).toBe(partialStateQuery);
  expect(rawBeforeMarkerRemoval?.filter((id) => id === "direct")).toHaveLength(1);

  removingAppMarker = true;

  try {
    cache.removeOptimistic(appName);
  } finally {
    removingAppMarker = false;
  }

  expect(replayParents).toStrictEqual([["apollo", "adapter"]]);
  expect(readRawState()?.writes).toStrictEqual(rawBeforeMarkerRemoval);
  expect(stateCalls.get()).toBe(callsBeforeMarkerRemoval);
  expect((await waitForGate(fixture, "direct", "started")).started).toBe(1);
  expect(appMarker(true)).toBeUndefined();
  expect(visibleWrites()).toEqual(["apollo", "adapter", "direct"]);
  expect(readBoundState()?.writes).toEqual(["apollo", "adapter", "direct"]);

  const boundCommittedAfterApollo = await stateView.ready;

  expect(matchesState(boundCommittedAfterApollo, apolloCommittedState)).toBe(true);
  const currentRawCaller = graph.api.state({});

  if (!sameStore(currentRawCaller) || !queryStoreLifetime(currentRawCaller).isCurrent())
    throw new Error("The current raw caller did not reuse the enrolled query target");

  const currentRawResponses = stateResponses.get();
  const currentRawRefresh = currentRawCaller.revalidate();

  void currentRawRefresh.catch(() => undefined);
  await observed(
    () => stateResponses.get(),
    (count) => count > currentRawResponses,
  );
  await currentRawRefresh;
  const currentRawCommittedAfterApollo = await currentRawCaller.ready;

  expect(matchesState(currentRawCommittedAfterApollo.data?.state, apolloCommittedState)).toBe(true);
  await waitForGate(fixture, supersededGateId, "aborted");
  const responsesBeforeLateSupersededCompletion = stateResponses.get();

  await controlRequest(fixture, "release?gate=" + supersededGateId, "POST");
  const lateSupersededCompletion = await waitForGate(fixture, supersededGateId, "lateCompletion");

  expect(lateSupersededCompletion.aborted).toBeGreaterThan(0);
  expect(stateResponses.get()).toBe(responsesBeforeLateSupersededCompletion);
  await Promise.allSettled([supersededRawRefresh, apolloExecution.raw]);
  await observed(
    () => pendingStateRequests.get(),
    (count) => count === 0,
  );
  expect(matchesState(readCacheBase(cache), apolloCommittedState)).toBe(true);
  const rebased = [...apolloCommittedState.writes, "adapter", "direct"];

  expect(visibleWrites()).toEqual(rebased);
  expect(readBoundState()?.writes).toEqual(rebased);
  expect(readRawState()?.writes).toEqual(rebased);

  for (const pending of [readRawState(), readBoundState()]) {
    if (pending === undefined)
      throw new Error("The superseded response removed a pending query value");

    expect(pending.revision).toBe(apolloCommittedState.revision + 2);
    expect(pending.writes.filter((id) => id === "apollo")).toHaveLength(1);
    expect(pending.writes.filter((id) => id === "direct")).toHaveLength(1);
    expect(pending.writes.filter((id) => id === "adapter")).toHaveLength(1);
  }

  expect([...actualStates.entries()]).toEqual([
    ["adapter", "pending"],
    ["apollo", "fulfilled"],
    ["direct", "pending"],
  ]);
  const directUpdates = baseWriteCount.get();
  const directResponses = stateResponses.get();

  await controlRequest(fixture, "release?gate=direct", "POST");
  await waitForGate(fixture, "direct", "completed");
  await observed(
    () => baseWriteCount.get(),
    (count) => count > directUpdates,
  );
  const directBaseWrite = basePublications.find(
    ({ baseWrites, actualStates }) =>
      baseWrites.includes("direct") &&
      actualStates.some(([id, state]) => id === "direct" && state === "pending"),
  );

  if (!directBaseWrite)
    throw new Error("Expected a direct-cache base change while its actual promise was pending");

  await awaitActualPromise("direct");
  const directResult = await directExecution.result;

  await directExecution.raw;
  await observed(
    () => stateResponses.get(),
    (count) => count > directResponses,
  );
  await observed(
    () => pendingStateRequests.get(),
    (count) => count === 0,
  );
  expect(directExecution.retirement).toBeDefined();
  await directExecution.retirement;
  expect(directExecution.retirementFailure).toBeUndefined();

  const directCommittedState = directResult.data?.writeAtGate;

  if (!directCommittedState) throw new Error("The direct mutation has no committed state");

  const confirmedDirect = [...directCommittedState.writes, "adapter"];

  expect(visibleWrites()).toEqual(confirmedDirect);
  expect(readBoundState()?.writes).toEqual(confirmedDirect);
  expect(readRawState()?.writes).toEqual(confirmedDirect);
  expect(matchesState(await stateView.ready, directCommittedState)).toBe(true);
  const observedStatuses: string[] = [];

  subscriptions.push(subscribe(rawStore.status, (status) => observedStatuses.push(status)));
  const statusStart = observedStatuses.length;
  const adapterOlderGateId = "q226-adapter-old-raw-state";

  stopValueObservers();
  const serverBeforeAdapter = await readFixtureState(fixture);

  expect(serverBeforeAdapter).toMatchObject({ revision: 2, writes: ["apollo", "direct"] });
  const adapterOlderRawCaller = graph.api.state({ gateId: adapterOlderGateId, holdGate: true });

  if (!sameStore(adapterOlderRawCaller) || !queryStoreLifetime(adapterOlderRawCaller).isCurrent())
    throw new Error("The adapter older request did not reuse the exact raw query target");

  const adapterOlderCalls = stateCalls.get();
  const adapterOlderRefresh = adapterOlderRawCaller.revalidate();

  void adapterOlderRefresh.catch(() => undefined);
  const adapterOlderGateStarted = await waitForGate(fixture, adapterOlderGateId, "started");

  expect(adapterOlderGateStarted.started).toBe(1);
  await observed(
    () => stateCalls.get(),
    (count) => count > adapterOlderCalls,
  );

  const stateCallsBeforeAdapterSuccess = stateCalls.get();

  await controlRequest(fixture, "release?gate=adapter", "POST");
  const adapterResult = await adapterExecution.result;

  await awaitActualPromise("adapter");
  expect(adapterResult.data?.writeAtGate.writes).toEqual(["apollo", "direct", "adapter"]);
  expect(adapterResult.extensions?.fixture).toStrictEqual({ instanceId: fixture.instanceId });
  const serverAfterAdapterSuccess = await readFixtureState(fixture);

  expect(serverAfterAdapterSuccess).toMatchObject({
    revision: 3,
    writes: ["apollo", "direct", "adapter"],
  });
  expect(serverAfterAdapterSuccess.gates.find(({ id }) => id === adapterOlderGateId)).toMatchObject(
    {
      started: 1,
      aborted: 0,
      pending: true,
    },
  );
  expect(stateCalls.get()).toBe(stateCallsBeforeAdapterSuccess);
  expect(enrolledSource.status.get()).toBe("revalidating");
  expect(stateView.status()).toBe("revalidating");
  expect(matchesState(readRawState(), serverAfterAdapterSuccess)).toBe(true);
  expect(matchesState(readBoundState(), serverAfterAdapterSuccess)).toBe(true);

  const adapterOlderResponses = stateResponses.get();

  await controlRequest(fixture, "release?gate=" + adapterOlderGateId, "POST");
  const acceptedOlderGateCompletion = await waitForGate(fixture, adapterOlderGateId, "completed");

  expect(acceptedOlderGateCompletion.aborted).toBe(0);
  expect(acceptedOlderGateCompletion.lateCompletions).toBe(0);
  await adapterOlderRefresh;
  await observed(
    () => stateResponses.get(),
    (count) => count > adapterOlderResponses,
  );
  const expectedFinalState: ServerStateData["state"] = {
    revision: 3,
    writes: ["apollo", "direct", "adapter"],
  };
  const acceptedOlderRaw = await adapterOlderRawCaller.ready;
  const stateBeforeAdapter = {
    revision: serverBeforeAdapter.revision,
    writes: serverBeforeAdapter.writes,
  };

  expect(matchesState(acceptedOlderRaw.data?.state, stateBeforeAdapter)).toBe(true);
  expect(enrolledSource.status.get()).toBe("ready");
  expect(stateView.status()).toBe("ready");
  expect(observedStatuses.slice(statusStart)).toEqual(["revalidating", "ready"]);
  expect(stateCalls.get()).toBe(stateCallsBeforeAdapterSuccess);
  expect(matchesState(readBoundState(), expectedFinalState)).toBe(true);

  expect(matchesState(readRawState(), expectedFinalState)).toBe(true);
  expect(matchesState(readBoundState(), expectedFinalState)).toBe(true);
  expect(readRawState()?.writes.filter((id) => id === "adapter")).toHaveLength(1);
  expect(readBoundState()?.writes.filter((id) => id === "adapter")).toHaveLength(1);
  const laterRawCaller = graph.api.state({});

  if (!sameStore(laterRawCaller) || !queryStoreLifetime(laterRawCaller).isCurrent())
    throw new Error("The later current raw caller did not reuse the enrolled query target");

  const laterResponses = stateResponses.get();
  const laterRawRefresh = laterRawCaller.revalidate();
  const laterBoundRefresh = stateView.revalidate();

  void laterRawRefresh.catch(() => undefined);
  void laterBoundRefresh.catch(() => undefined);
  await Promise.all([laterRawRefresh, laterBoundRefresh]);
  await observed(
    () => stateResponses.get(),
    (count) => count > laterResponses,
  );
  await observed(
    () => pendingStateRequests.get(),
    (count) => count === 0,
  );
  const rawCommitted = await laterRawCaller.ready;
  const boundCommitted = await stateView.ready;

  expect(matchesState(rawCommitted.data?.state, expectedFinalState)).toBe(true);
  expect(matchesState(boundCommitted, expectedFinalState)).toBe(true);
  expect(matchesState(readRawState(), expectedFinalState)).toBe(true);
  expect(matchesState(readBoundState(), expectedFinalState)).toBe(true);
  startValueObservers();
  await adapterExecution.raw;

  if (adapterExecution.retirement === undefined)
    throw new Error("The started operation did not retain retirement");

  await adapterExecution.retirement;
  await observed(
    () => rawStore.status.get(),
    (status) =>
      status === "ready" &&
      observedStatuses
        .slice(statusStart)
        .some((value) => value === "fetching" || value === "revalidating"),
  );
  expect(rawStore.value.get()?.extensions?.fixture).toStrictEqual({
    instanceId: fixture.instanceId,
  });
  expect(apolloResult.data?.writeAtGate.writes).toEqual(["apollo"]);
  expect(directResult.data?.writeAtGate.writes).toEqual(["apollo", "direct"]);
  expect(gateStarts.map(({ started }) => started)).toEqual([1, 1, 1]);
  expect([...actualStates.entries()]).toEqual([
    ["adapter", "fulfilled"],
    ["apollo", "fulfilled"],
    ["direct", "fulfilled"],
  ]);
  expect(stateCalls.get()).toBeGreaterThan(0);
  expect(unsettledResults.size).toBe(0);

  const survivorPrepared = await adapterRegistered.prepare(" survivor ");

  unsettledResults.add("survivor");
  const survivorExecution = survivorPrepared.start();

  void survivorExecution.result.then(
    () => unsettledResults.delete("survivor"),
    () => unsettledResults.delete("survivor"),
  );
  void survivorExecution.raw.catch(() => undefined);
  expect("bound" in survivorExecution).toBe(false);
  const survivorGate = await waitForGate(fixture, "survivor", "started");

  if (survivorExecution.actual === undefined)
    throw new Error("The surviving adapter operation did not expose its actual promise");

  observeActualPromise("survivor", survivorExecution.actual);

  const failedPrepared = await failedRegistered.prepare({ value: "external-failure" });

  unsettledResults.add("external-failure");
  const failedExecution = failedPrepared.start();

  void failedExecution.result.then(
    () => unsettledResults.delete("external-failure"),
    () => unsettledResults.delete("external-failure"),
  );
  void failedExecution.raw.catch(() => undefined);
  expect("bound" in failedExecution).toBe(false);

  if (failedExecution.actual === undefined)
    throw new Error("The failing direct-cache operation did not expose its actual promise");

  observeActualPromise("external-failure", failedExecution.actual);
  const pairedPrediction = readBoundState()?.writes;
  const failedOutcomes = await Promise.allSettled([
    failedExecution.actual,
    failedExecution.result,
    failedExecution.raw,
  ]);

  if (failedExecution.retirement === undefined)
    throw new Error("The failing direct-cache operation did not retain its layer retirement");

  await failedExecution.retirement;
  const failedRetirementFailure = failedExecution.retirementFailure;
  const serverAfterFailure = await readFixtureState(fixture);
  const survivorAfterFailure = readBoundState()?.writes;
  const responsesBeforeSurvivor = stateResponses.get();

  await controlRequest(fixture, "release?gate=survivor", "POST");
  const survivorCompleted = await waitForGate(fixture, "survivor", "completed");
  const survivorResult = await survivorExecution.result;

  await awaitActualPromise("survivor");
  await survivorExecution.raw;

  if (survivorExecution.retirement === undefined)
    throw new Error("The started operation did not retain retirement");

  await survivorExecution.retirement;
  await observed(
    () => stateResponses.get(),
    (count) => count > responsesBeforeSurvivor,
  );
  await observed(
    () => pendingStateRequests.get(),
    (count) => count === 0,
  );
  const rawAfterSurvivor = await rawStore.ready;
  const boundAfterSurvivor = await stateView.ready;
  const serverAfterSurvivor = await readFixtureState(fixture);
  const expectedAfterFailure: ServerStateData["state"] = {
    revision: expectedFinalState.revision + 1,
    writes: [...expectedFinalState.writes, "external-failure"],
  };
  const expectedAfterSurvivor: ServerStateData["state"] = {
    revision: expectedAfterFailure.revision + 1,
    writes: [...expectedAfterFailure.writes, "survivor"],
  };

  expect(failedOutcomes.map(({ status }) => status)).toEqual(["rejected", "rejected", "rejected"]);
  expect(actualStates.get("external-failure")).toBe("rejected");
  expect(failedExecution.protocolFailure).toBeUndefined();
  expect(failedRetirementFailure).toBeUndefined();
  expect(serverAfterFailure).toMatchObject({
    revision: expectedAfterFailure.revision,
    writes: expectedAfterFailure.writes,
  });
  expect(pairedPrediction?.filter((id) => id === "external-failure")).toHaveLength(1);
  expect(survivorAfterFailure?.filter((id) => id === "survivor")).toHaveLength(1);
  expect(survivorAfterFailure?.includes("external-failure")).toBe(false);
  expect(survivorGate.started).toBe(1);
  expect(survivorCompleted.completed).toBe(1);
  expect(survivorResult.data?.writeAtGate.writes).toEqual(expectedAfterSurvivor.writes);
  expect(actualStates.get("survivor")).toBe("fulfilled");
  expect(matchesState(rawAfterSurvivor.data?.state, expectedAfterSurvivor)).toBe(true);
  expect(matchesState(boundAfterSurvivor, expectedAfterSurvivor)).toBe(true);
  expect(serverAfterSurvivor).toMatchObject({
    revision: expectedAfterSurvivor.revision,
    writes: expectedAfterSurvivor.writes,
  });
  expect(unsettledResults.size).toBe(0);
  const traceFaults: string[] = [];
  const expectedEqualValue: ServerStateData["state"] = {
    revision: 3,
    writes: ["adapter", "apollo", "direct"],
  };
  const matchesExpectedState = (actual: ServerStateData["state"] | undefined): boolean =>
    actual?.revision === expectedEqualValue.revision &&
    JSON.stringify(actual?.writes) === JSON.stringify(expectedEqualValue.writes);

  if (equalValuedPhase === undefined)
    traceFaults.push("missing concurrent public cache/raw/view phase");
  else {
    const pendingEqualPromises: readonly (readonly [string, "pending"])[] = [
      ["adapter", "pending"],
      ["apollo", "pending"],
      ["direct", "pending"],
    ];

    if (JSON.stringify(equalValuedPhase.actualStates) !== JSON.stringify(pendingEqualPromises))
      traceFaults.push(
        "concurrent cache/raw/view phase was not held by all three original Promises",
      );

    if (!matchesExpectedState(equalValuedPhase.cache))
      traceFaults.push("the Apollo cache did not retain its actual ordered layers");

    if (!matchesState(equalValuedPhase.raw, { revision: 2, writes: ["adapter", "direct"] }))
      traceFaults.push(
        "the raw Store did not retain its SDK predictions without an Apollo prediction",
      );

    if (!matchesExpectedState(equalValuedPhase.bound))
      traceFaults.push("the validated Query view did not preserve the complete shared order");
  }

  const actualDriverPromises = ["adapter", "apollo", "direct"].map((id) => actualPromises.get(id));

  if (
    actualDriverPromises.some((actual) => actual === undefined) ||
    new Set(actualDriverPromises).size !== 3
  )
    traceFaults.push("the three driver calls did not retain three distinct original Promises");

  for (const [operationId, expectedWrites, expectedSiblings] of [
    ["apollo", ["apollo"], ["adapter", "direct"]],
    ["direct", ["apollo", "direct"], ["adapter"]],
  ] as const) {
    const publication = operationId === "apollo" ? apolloBaseWrite : directBaseWrite;

    if (publication === undefined) {
      traceFaults.push(
        operationId + " has no public base-watch record while its actual Promise was pending",
      );
      continue;
    }

    if (!publication.pendingActuals.includes(operationId))
      traceFaults.push(
        operationId + " base change did not precede its actual Promise confirmation",
      );

    if (!expectedSiblings.every((sibling) => publication.pendingActuals.includes(sibling)))
      traceFaults.push(operationId + " lost a pending sibling at base change");

    if (JSON.stringify(publication.baseWrites) !== JSON.stringify(expectedWrites))
      traceFaults.push(operationId + " exposed an unexpected public base-watch state");

    const expectedOrder = JSON.stringify([...expectedWrites, ...expectedSiblings]);

    if (JSON.stringify(publication.visibleWrites) !== expectedOrder)
      traceFaults.push(operationId + " cache layers hid or reordered an edit during confirmation");

    for (const view of ["raw", "bound"] as const) {
      const pendingTransitions = viewTransitions.filter(
        (transition) =>
          transition.phase === "change" &&
          transition.view === view &&
          transition.baseWrites.includes(operationId) &&
          transition.actualStates.some(
            ([pendingId, state]) => pendingId === operationId && state === "pending",
          ),
      );

      if (pendingTransitions.length === 0) {
        traceFaults.push(
          operationId + " had no " + view + " contribution while its actual Promise was pending",
        );
        continue;
      }

      for (const transition of pendingTransitions) {
        if (JSON.stringify(transition.writes) !== expectedOrder)
          traceFaults.push(operationId + " changed the pending edit order in " + view);

        const count = transition.writes?.filter((writeId) => writeId === operationId).length ?? 0;

        if (count !== 1)
          traceFaults.push(
            operationId +
              " appeared " +
              count +
              " times in " +
              view +
              " while its actual Promise was pending",
          );
      }
    }
  }

  // The cancelled resolver can still complete remotely after the other writes.
  await controlRequest(fixture, "release?gate=" + rollbackId, "POST");
  const late = await waitForGate(fixture, rollbackId, "lateCompletion");

  expect(late.lateCompletions).toBe(1);
  expect((await readFixtureState(fixture)).writes).toEqual([
    ...expectedAfterSurvivor.writes,
    rollbackId,
  ]);
  expect(visibleWrites()).not.toContain(rollbackId);
  expect(matchesState(readRawState(), expectedAfterSurvivor)).toBe(true);
  expect(matchesState(readBoundState(), expectedAfterSurvivor)).toBe(true);
  expect(matchesState(await stateView.ready, expectedAfterSurvivor)).toBe(true);
  expect(inputChecks.count).toBe(9);
  expect(queryInputChecks.count).toBe(1);

  if (traceFaults.length > 0)
    throw new Error(
      "Native optimistic base/prediction trace failed: " +
        JSON.stringify(
          {
            traceFaults,
            equalValuedPhase,
            actualStates: [...actualStates.entries()],
            basePublications,
            viewTransitions,
          },
          null,
          2,
        ),
    );
});

const bounded = async <T>(work: Promise<T>, step = "confirmation control"): Promise<T> => {
  let timeout: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`The ${step} did not settle`)), 5_000);
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
};

test("confirmed prediction replay reuses only the current envelope with no remaining field change", () => {
  type Envelope = {
    readonly data: { readonly state: { shade: string; revision: number } };
    readonly extensions?: { readonly source: string };
  };
  const current: Envelope = {
    data: Object.freeze({ state: Object.freeze({ shade: "red", revision: 102 }) }),
  };
  const coverage = { fields: new Map(), paths: [["data", "state", "shade"]] };
  const predict = (base: Envelope, revision = base.data.state.revision): Envelope => ({
    ...base,
    data: { ...base.data, state: { shade: "blue", revision } },
  });

  expect(replayDirectResult(current, predict(current), coverage)).toBe(current);

  const sameShade = { ...current, data: { ...current.data, state: { ...current.data.state } } };

  expect(replayDirectResult(current, sameShade, coverage)).toBe(current);

  const later = {
    data: Object.freeze({ state: Object.freeze({ ...current.data.state }) }),
  };

  expect(replayDirectResult(later, predict(later), coverage)).toBe(later);
  expect(later).not.toBe(current);

  const remaining = replayDirectResult(current, predict(current, 103), coverage);

  expect(remaining).not.toBe(current);
  expect(remaining.data.state).toStrictEqual({ shade: "red", revision: 103 });

  const withMetadata = { ...predict(current), extensions: { source: "predictor" } };

  expect(replayDirectResult(current, withMetadata, coverage)).toStrictEqual({
    ...current,
    extensions: withMetadata.extensions,
  });
});

test.each([
  "supplied",
  "copied",
  "first complete",
  "intervening edit",
  "modified entity",
  "unrelated edit",
  "uncached unrelated edit",
  "uncached intervening edit",
  "overlap",
  "held validation",
  "independent validation success first",
  "independent validation rejection first",
  "independent validation owner retirement",
  "independent validation edit old resolves",
  "independent validation edit old rejects",
  "independent validation edit later Watch old rejects",
  "independent validation edit after carrier retirement earlier Watch old rejects",
  "independent validation edit after carrier retirement later Watch old rejects",
  "independent validation edit ready then old resolves",
  "independent validation edit ready then old rejects",
  "independent validation edit reentrant old rejects",
  "independent validation edit Store old rejects",
  "independent validation edit cached Watch old rejects",
  "superseded validation",
  "rejected validation",
  "equivalent",
  "omitted",
  "partial",
  "no entity",
  "list match",
  "list unrelated",
  "list overlap",
  "split aliases",
  "custom list",
] as const)(
  "a normalized mutation confirms only supplied fields in the %s cache result",
  async (mode) => {
    type Read = {
      state: { __typename: "MutationState"; id: string; shade: string; revision: number };
      gate: string;
    };
    type Item = { __typename: "MutationState"; id?: string; paint: string };
    type Write = {
      writeAtGate: {
        __typename: "MutationState";
        id?: string;
        paint?: string;
        cards?: Item[];
        references?: { __typename: "MutationState"; id: string }[];
      };
    };
    type Input = {
      id: string;
      supply: boolean;
      anonymous?: boolean;
      list?: boolean;
      split?: boolean;
      ids?: string[];
    };
    const query = parse(`
      query CurrentColor($gateId: ID!) {
        state { __typename id revision ...CardColor }
        gate(id: $gateId)
      }
      fragment CardColor on MutationState { shade: color }
    `) as TypedDocumentNode<Read, { gateId: string }>;
    const mutation = parse(`
      mutation ConfirmColor(
        $id: ID!
        $supply: Boolean!
        $anonymous: Boolean! = false
        $list: Boolean! = false
        $split: Boolean! = false
        $ids: [ID!]! = []
      ) {
        writeAtGate(id: $id) {
          __typename
          id @skip(if: $anonymous)
          paint: color @include(if: $supply)
          cards: related(ids: $ids) @include(if: $list) {
            __typename
            id @skip(if: $split)
            ... on MutationState { paint: color }
          }
          references: related(ids: $ids) @include(if: $split) { __typename id }
        }
      }
    `) as TypedDocumentNode<Write, Input>;
    const fixture = await startFixture();
    const custom = mode === "custom list";
    const unrelatedEdit = mode === "unrelated edit" || mode === "uncached unrelated edit";
    const otherQuery = parse("query Unrelated { otherRevision }") as TypedDocumentNode<
      { otherRevision: number },
      EmptyVariables
    >;
    const inlineWatch = mode === "independent validation edit reentrant old rejects";
    const subscriberEdit = mode === "independent validation edit Store old rejects";
    const cache = new GraphQLNativeOptimismCache(
      custom
        ? {
            typePolicies: {
              MutationState: {
                fields: {
                  related: {
                    merge(_previous, incoming: readonly unknown[], { toReference }) {
                      const current = toReference({
                        __typename: "MutationState",
                        id: fixture.instanceId,
                      });

                      if (!current || incoming.length !== 2)
                        throw new Error("Expected two related cards");

                      return [incoming[0], current];
                    },
                  },
                },
              },
            },
          }
        : inlineWatch || mode === "uncached unrelated edit" || mode === "uncached intervening edit"
          ? { resultCaching: false }
          : undefined,
    );
    const edit =
      mode === "intervening edit" ||
      mode.startsWith("independent validation edit") ||
      mode === "uncached intervening edit" ||
      mode === "modified entity" ||
      unrelatedEdit;
    const http = new HttpLink({ uri: fixture.graphqlUrl });
    const requests: {
      name: string | undefined;
      gateId: unknown;
      replies: ApolloLink.Result[];
    }[] = [];
    const capture = new ApolloLink((operation, forward) => {
      const replies: ApolloLink.Result[] = [];

      requests.push({ name: operation.operationName, gateId: operation.variables.gateId, replies });
      return forward(operation).pipe(tap((result) => replies.push(result)));
    });
    const replyFor = (gateId: string, occurrence: 1 | 2) => {
      // Request order within this gate survives independent seed deliveries.
      const matching = requests.filter(
        (request) => request.name === "CurrentColor" && request.gateId === gateId,
      );
      const request = matching[occurrence - 1];

      if (!request) throw new Error(`Missing CurrentColor ${gateId} request ${occurrence}`);
      expect(request.replies).toHaveLength(1);

      return request.replies[0];
    };

    // The retiring writer refreshes its own Graph. Only Apollo's normalized
    // network write can carry that result to the surviving peer's Graph.
    const refreshCache = edit || mode === "independent validation owner retirement";
    const client = createGraphQLClient({
      link: refreshCache ? ApolloLink.from([capture, http]) : http,
      nativeCache: refreshCache ? { cache, fetchPolicy: "network-only" } : { cache },
    });
    const responses: unknown[] = [];
    const transforms: string[] = [];
    const wire = new ApolloLink((operation, forward) => {
      if (!forward) throw new Error("The color mutation requires its HTTP link");

      return forward(operation).pipe(
        tap({
          next(result) {
            responses.push(structuredClone(result.data));
          },
        }),
      );
    });
    const actualClient = new ApolloClient({
      cache,
      link: ApolloLink.from([wire, new HttpLink({ uri: fixture.graphqlUrl })]),
      documentTransform: new DocumentTransform(
        (document) => {
          transforms.push(responses.length ? "after response" : "before response");

          // Returning the input itself would hit Apollo's result-identity cache.
          return { ...document };
        },
        { cache: false },
      ),
      queryDeduplication: false,
    });

    clients.push(client, actualClient);

    const variables = { gateId: "refresh-" + mode };
    const secondVariables = { gateId: variables.gateId + "-second" };
    let onCache: (() => void) | undefined;
    const laterWatchEdit = mode.includes("later Watch");
    const afterCarrierRetirement = mode.startsWith(
      "independent validation edit after carrier retirement",
    );

    // This mode uses the application Watch installed after the provider below.
    if (edit && !laterWatchEdit) {
      subscriptions.push(
        cache.watch<Read, typeof variables>({
          query,
          variables,
          optimistic: true,
          callback: () => onCache?.(),
        }),
      );
    }

    const anonymous = mode === "no entity";
    const omitted = mode === "omitted" || anonymous;
    const split = mode === "split aliases";
    const list =
      split ||
      custom ||
      mode === "list match" ||
      mode === "list unrelated" ||
      mode === "list overlap";
    const unrelated = custom || mode === "list unrelated";
    const ids = ["other-card", unrelated ? "another-card" : fixture.instanceId];
    const input = {
      id: "color-" + mode,
      supply: !list && mode !== "copied" && !omitted,
      anonymous,
      ...(list ? { list: true, split, ids } : {}),
    };
    const expectedWrite = {
      __typename: "MutationState",
      ...(anonymous ? {} : { id: fixture.instanceId }),
      ...(input.supply ? { paint: "red" } : {}),
      ...(list
        ? {
            cards: ids.map((id) => ({
              __typename: "MutationState",
              ...(split ? {} : { id }),
              paint: "red",
            })),
          }
        : {}),
      ...(split ? { references: ids.map((id) => ({ __typename: "MutationState", id })) } : {}),
    };
    const select = (_input: Input) => variables;
    let heldBase: GraphQLResult<Read> | undefined;
    const equivalent = Promise.withResolvers<GraphQLResult<Read>>();
    const sameResult = (a: GraphQLResult<Read>, b: GraphQLResult<Read>): boolean => {
      if (a === b) return true;

      if (
        !a.data?.state ||
        !b.data?.state ||
        a.errors !== b.errors ||
        a.extensions !== b.extensions
      )
        return false;

      const left = a.data.state;
      const right = b.data.state;
      const equal =
        a.data.gate === b.data.gate &&
        left.__typename === right.__typename &&
        left.id === right.id &&
        left.shade === right.shade &&
        left.revision === right.revision;

      // The Watch wraps a cache hit in a new envelope. Observe its comparison with the actual base.
      if (equal && responses.length === 1 && a === heldBase) equivalent.resolve(b);
      return equal;
    };
    const superseded = mode === "superseded validation";
    const rejected = mode === "rejected validation";
    const independent = mode.startsWith("independent validation");
    const retiring = mode === "independent validation owner retirement";
    const independentEdit = mode.startsWith("independent validation edit");
    const reentrantEdit = inlineWatch || subscriberEdit;
    const held = mode === "held validation" || superseded || independent;
    const checked = held || rejected;
    const issues = [{ message: "Rejected the predicted revision" }];
    const displayed: (Read["state"] | undefined)[] = [];
    let firstResumed = 0;
    let secondResumed = 0;
    let delayed = 0;
    const started = Promise.withResolvers<Read["state"]>();
    const release = Promise.withResolvers<void>();
    const secondRelease = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();
    const retirement = {
      original: undefined as Promise<{ value: GraphQLResult<Read> }> | undefined,
    };
    const firstStops: (() => void)[] = [];
    const retainFirst = (stop: () => void) => {
      let active = true;
      const once = () => {
        if (!active) return;
        active = false;
        stop();
      };

      firstStops.push(once);
      return once;
    };
    let firstPublications = 0;
    let firstRenders = 0;
    let secondPublications = 0;
    let rawPublications = 0;

    type EditResult = { value: GraphQLResult<Read> };

    const makeEditChecks = () => ({
      oldStarted: Promise.withResolvers<void>(),
      oldRelease: Promise.withResolvers<void>(),
      newStarted: Promise.withResolvers<void>(),
      newRelease: Promise.withResolvers<void>(),
      newCalls: 0,
      firstNewCheck: undefined as { input: GraphQLResult<Read>; origin: Error } | undefined,
      outcomes: [] as Promise<[PromiseSettledResult<EditResult>]>[],
    });
    const firstChecks = makeEditChecks();
    const secondChecks = makeEditChecks();
    const oldFailure = new Error("The superseded validation rejected");
    const validateEdit = (
      value: GraphQLResult<Read>,
      checks: ReturnType<typeof makeEditChecks>,
    ) => {
      const revision = value.data?.state.revision;

      if (!independentEdit || (revision !== 2 && revision !== 102)) return undefined;

      if (revision === 102) {
        if (afterCarrierRetirement) {
          const first = checks.firstNewCheck;

          checks.firstNewCheck ??= { input: value, origin: new Error("First 102 validation") };
          expect(
            ++checks.newCalls,
            first
              ? "Duplicate 102 validation. Same input: " +
                  Object.is(first.input, value) +
                  ", same data: " +
                  Object.is(first.input.data, value.data) +
                  "\n" +
                  first.origin.stack
              : undefined,
          ).toBe(1);
        }

        checks.newStarted.resolve();
        return checks.newRelease.promise.then(() => ({ value }));
      }

      const original = checks.oldRelease.promise.then(() => {
        if (mode.endsWith("rejects")) throw oldFailure;
        return { value };
      });

      // Retain the receipt at creation so early cleanup also owns every rejection.
      checks.outcomes.push(Promise.allSettled([original]));
      checks.oldStarted.resolve();
      return original;
    };
    const output: StandardSchemaV1<GraphQLResult<Read>, GraphQLResult<Read>> = {
      "~standard": {
        version: 1,
        vendor: "graphql-confirmation",
        validate(input) {
          const value = input as GraphQLResult<Read>;
          const editCheck = validateEdit(value, firstChecks);

          if (editCheck) return editCheck;
          const item = value.data?.state;

          if (item?.shade !== "red" || item.revision !== -1) return { value };

          if (rejected) return { issues };

          delayed++;
          started.resolve(item);

          const original = release.promise.then(() => {
            firstResumed++;
            return { value };
          });

          if (retiring) {
            retirement.original = original;
            void original.catch(() => undefined);
          }

          return original;
        },
      },
    };
    const state = client.query({
      name: "graphql.normalized.state",
      ...(checked ? { validation: { output } } : {}),
      document: query,
      key: () => "normalized-state",
      ...(mode === "equivalent" ? { equals: sameResult } : {}),
    });
    const partial = mode === "partial" || mode === "list overlap";
    const overlap =
      edit || checked || mode === "overlap" || mode === "equivalent" || omitted || partial;
    const siblingInput = { id: "revision-overlap", supply: false };
    const predict = (current: Read, change: Input): Read => ({
      ...current,
      state:
        change.id === input.id
          ? { ...current.state, shade: "blue", ...(partial ? { revision: -2 } : {}) }
          : { ...current.state, revision: -1 },
    });
    const replaysAt102: { base: GraphQLResult<Read>; predicted: GraphQLResult<Read> }[] = [];
    const rawOptimistic = (
      current: GraphQLResult<Read> | undefined,
      change: Input,
    ): GraphQLResult<Read> => {
      if (!current?.data) throw new Error("The prediction needs the committed Query");
      const predicted = { ...current, data: predict(current.data, change) };

      if (afterCarrierRetirement && change.id === input.id && current.data.state.revision === 102) {
        replaysAt102.push({ base: current, predicted });
      }

      return predicted;
    };
    const source = client.mutation({
      name: "graphql.normalized.confirm",
      document: mutation,
      affects: [
        affects(state, {
          select,
          on: "revalidate",
          ...(overlap ? { optimistic: rawOptimistic } : {}),
        }),
      ],
    });
    const copied: string[] = [];
    const confirming = Promise.withResolvers<void>();
    const complete = Promise.withResolvers<void>();
    let selectedWatch: object | undefined;
    let observeFirstCallback: ((source: string) => void) | undefined;

    type SelectedState = NonNullable<ObservableQuery.Result<Read>["data"]>["state"] | undefined;

    let recordSelected: ((state: SelectedState) => void) | undefined;
    let observeEditCallback: ((source: string) => void) | undefined;
    let confirmations = 0;
    let sampleConfirmation: (() => void) | undefined;
    let atConfirmation: unknown;
    const driver = overlap
      ? createGraphQLNativeOptimismDirectCacheDriver({
          source,
          cache,
          client: actualClient,
          optimistic(target, change) {
            const prior = target.readQuery({ query, variables, optimistic: true });

            if (!prior) throw new Error("The prediction needs a normalized Query");
            target.writeQuery({ query, variables, data: predict(prior, change) });
          },
          options: {
            // Explicit inclusion keeps the actual mutation open even if Apollo skips an equal diff.
            refetchQueries: ["CurrentColor"],
            onQueryUpdated(watch) {
              if (watch !== selectedWatch) return false;
              sampleConfirmation?.();
              confirmations++;
              confirming.resolve();
              return complete.promise;
            },
          },
        })
      : createGraphQLNativeOptimismApolloDriver({
          source,
          cache,
          client: actualClient,
          options: {
            update(target) {
              const prior = target.readQuery({ query, variables, optimistic: false });

              if (!prior) throw new Error("The normalized Query must already be cached");

              expect(transforms).toContain("before response");
              expect(transforms).not.toContain("after response");
              copied.push(prior.state.shade);
              target.writeQuery({
                query,
                variables,
                data: { ...prior, state: { ...prior.state } },
              });
            },
          },
        });
    const writer = createGraphQLNativeOptimismWriter({
      cache,
      source,
      effect: { query: state, select, ...(overlap ? { rawOptimistic } : {}) },
      name: "graphql.normalized.writer",
      driver,
    });
    const contract = defineContract({
      namespace: "graphql-normalized",
      operations: { state, source, carrier: writer.definition },
    });
    const graph = createGraphQLNativeOptimismGraph({ contract });

    graphs.add(graph);
    // Separate schemas identify each real consumer's original validation without
    // relying on the order in which cache notifications reach the two graphs.
    const secondContract = independent
      ? defineContract({
          namespace: "graphql-normalized-second",
          operations: {
            state: client.query({
              name: "graphql.normalized.second-state",
              document: query,
              key: () => "normalized-state",
              validation: {
                output: {
                  "~standard": {
                    version: 1,
                    vendor: "graphql-confirmation-second",
                    validate(input: unknown) {
                      const value = input as GraphQLResult<Read>;
                      const editCheck = validateEdit(value, secondChecks);

                      if (editCheck) return editCheck;
                      const item = value.data?.state;

                      if (item?.shade !== "red" || item.revision !== -1) return { value };

                      delayed++;
                      secondStarted.resolve();
                      return secondRelease.promise.then(() => {
                        secondResumed++;
                        return retiring ? { value } : { issues };
                      });
                    },
                  },
                },
              },
            }),
          },
        })
      : contract;
    const secondGraph = independent
      ? createGraphQLNativeOptimismGraph({ contract: secondContract })
      : graph;

    if (independent) graphs.add(secondGraph);

    const binding: {
      view?: ReturnType<ImportedApi<typeof contract>["state"]>;
      firstOwner?: Owner;
      originalPeer?: ReturnType<ImportedApi<typeof secondContract>["state"]>;
      second?: ReturnType<ImportedApi<typeof secondContract>["state"]>;
    } = {};
    const mounted = mountQueryOwners(
      [
        (owner) => {
          binding.firstOwner = owner;
          binding.view = bindOwner(owner, graph, contract).state(variables);
        },
        ...(retiring
          ? [
              (owner: Owner) => {
                binding.originalPeer = bindOwner(owner, secondGraph, secondContract).state(
                  secondVariables,
                );
              },
            ]
          : []),
        ...(independent
          ? [
              (owner: Owner) => {
                binding.second = bindOwner(owner, secondGraph, secondContract).state(
                  secondVariables,
                );
              },
            ]
          : []),
      ],
      undefined,
      retiring
        ? (index) => {
            if (index !== 0) return "";
            firstRenders++;
            if (binding.firstOwner?.signal.aborted) return "";
            return binding.view?.value()?.data?.state.shade ?? "pending";
          }
        : undefined,
    );
    const owner = mounted.owners[0];
    const view = binding.view;

    if (!owner || !view) throw new Error("Expected a mounted normalized Query");

    const controller = new AbortController();
    const failures: unknown[] = [];
    let operation:
      | Awaited<ReturnType<ReturnType<typeof writer.register>["prepare"]>>["operation"]
      | undefined;

    const siblingAbort = new AbortController();
    let sibling: typeof operation;

    // Attach both reactions before releasing the refresh, even if a later probe fails.
    const retainReadiness = () => Promise.allSettled([view.ready]);
    let editReady: ReturnType<typeof retainReadiness> | undefined;

    const readEditReady = async () => {
      if (!editReady) throw new Error("Expected the pending Query readiness");
      const [outcome] = await bounded(editReady);

      editReady = undefined;
      if (outcome.status === "rejected") throw outcome.reason;

      return outcome.value;
    };

    try {
      await waitForGate(fixture, variables.gateId, "started");
      await controlRequest(fixture, "release?gate=" + variables.gateId, "POST");

      if (independent) {
        await waitForGate(fixture, secondVariables.gateId, "started");
        await controlRequest(fixture, "release?gate=" + secondVariables.gateId, "POST");
      }

      await bounded(view.ready);

      const secondView = binding.second;
      const secondSeed =
        independent && secondView ? (await bounded(secondView.ready))?.data : undefined;

      if (independent) {
        if (!secondView) throw new Error("Missing the independently checked consumer");
        const firstSeed = view.value()?.data?.state;

        if (!secondSeed || !firstSeed) throw new Error("Missing the independently acquired seeds");
        expect(secondSeed.state).toStrictEqual(firstSeed);
      }

      const raw = view.source;
      const seed = raw?.value.get()?.data;
      const secondSource = secondView?.source;

      if (!raw || !seed) throw new Error("Missing normalized Query seed");

      if (independent) {
        if (!secondSource) throw new Error("Missing the second raw Query Store");
        expect(secondSource).not.toBe(raw);
      }

      expect(seed.state).toStrictEqual({
        __typename: "MutationState",
        id: fixture.instanceId,
        shade: "red",
        revision: 0,
      });

      if (mode === "first complete") {
        // Keep the entity linked, but let the HTTP mutation supply the missing color.
        cache.writeQuery({
          query: parse(`query Partial($gateId: ID!) {
            state { __typename id revision }
            gate(id: $gateId)
          }`),
          variables,
          data: seed,
        });
        expect(cache.diff({ query, variables, optimistic: false }).complete).toBe(false);
      } else cache.writeQuery({ query, variables, data: seed });

      if (secondSeed) cache.writeQuery({ query, variables: secondVariables, data: secondSeed });

      if (mode === "independent validation edit cached Watch old rejects") {
        if (!secondSource || !secondView || !secondSeed) throw new Error("Missing the cache peer");

        const peers = [
          { name: "first owner", checked: view, source: raw, checks: firstChecks },
          { name: "second owner", checked: secondView, source: secondSource, checks: secondChecks },
        ];
        const assertPeerPending = (revision: 2 | 102) => {
          for (const { name, checked, source, checks } of peers) {
            expect(source.value.get()?.data?.state.revision, name).toBe(revision);

            const before = checks.outcomes.length;
            const boundary = `${name} at revision ${revision}`;

            expect(checked.value(), boundary).toBeUndefined();
            expect(checked.status(), boundary).toBe("validating");
            expect(checked.error(), boundary).toBeUndefined();

            if (revision === 2)
              expect(
                checks.outcomes.length,
                `${boundary}, ${before} checks before reading`,
              ).toBeGreaterThan(0);
          }
        };

        // Drive the outer write directly so its caller can compare the thrown
        // object with the inner failure before a transport can translate it.
        const probe = (target: InMemoryCache) => {
          const stops: (() => void)[] = [];
          const trace: number[] = [];
          const write = (revision: number) =>
            target.writeQuery({
              query,
              variables,
              data: { ...seed, state: { ...seed.state, revision } },
            });
          const current = (optimistic: boolean) =>
            target.readQuery({ query, variables, optimistic })?.state.revision;
          let entered = false;
          let returned = false;
          let recovering = false;
          let inner: unknown;
          let outer: unknown;
          const inline = () => {
            const revision = current(false);

            if (revision === undefined) throw new Error("Missing the normalized Watch selection");
            trace.push(revision);

            if (entered || revision !== 2) {
              if (target === cache && recovering && revision === 102) assertPeerPending(102);
              return;
            }

            entered = true;

            if (target === cache) assertPeerPending(2);

            try {
              write(102);
              returned = true;
            } catch (cause) {
              inner = cause;
              throw cause;
            }
          };

          if (target === cache) onCache = inline;
          else {
            // Match the earlier optimistic application Watch and the two
            // normalized selections with independent gate variables.
            stops.push(target.watch({ query, variables, optimistic: true, callback: inline }));
            target.writeQuery({ query, variables, data: seed });
            target.writeQuery({ query, variables: secondVariables, data: secondSeed });

            for (const input of [variables, secondVariables])
              stops.push(
                target.watch({
                  query,
                  variables: input,
                  optimistic: false,
                  immediate: true,
                  callback: (diff) => {
                    if (!diff.complete) throw new Error("Missing the Apollo reference selection");
                  },
                }),
              );

            trace.length = 0;
          }

          try {
            try {
              write(2);
            } catch (cause) {
              outer = cause;
            }

            expect(entered).toBe(true);
            expect(returned).toBe(false);
            expect(inner).toBeInstanceOf(Error);
            expect(outer).toBe(inner);
            // Installation precedes the failed recursive Watch delivery.
            expect(current(false)).toBe(102);
            expect(current(true)).toBe(102);
            const peer = target.readQuery({ query, variables: secondVariables });

            expect(peer?.state.revision).toBe(102);

            recovering = true;

            for (const revision of [104, 102]) {
              write(revision);
              expect(current(false)).toBe(revision);
              expect(current(true)).toBe(revision);
            }

            expect(trace).toStrictEqual([2, 104, 102]);
            return trace;
          } finally {
            onCache = undefined;
            for (const stop of stops) stop();
          }
        };
        const native = probe(new InMemoryCache());

        expect(probe(cache)).toStrictEqual(native);
        const latest = { ...seed.state, revision: 102 };

        await bounded(Promise.all(peers.map(({ checks }) => checks.newStarted.promise)));

        for (const { name, checks } of peers) {
          expect(checks.outcomes.length, `${name} after recovery`).toBeGreaterThan(0);
          checks.oldRelease.resolve();
        }

        for (const { name, checks } of peers) {
          for (const [outcome] of await bounded(Promise.all(checks.outcomes))) {
            expect(outcome.status, name).toBe("rejected");
            if (outcome.status === "rejected") expect(outcome.reason, name).toBe(oldFailure);
          }
        }

        assertPeerPending(102);

        for (const { checks } of peers) checks.newRelease.resolve();

        for (const { name, checked } of peers) {
          expect((await bounded(checked.ready))?.data?.state, name).toStrictEqual(latest);
          expect(checked.value()?.data?.state, name).toStrictEqual(latest);
          expect(checked.status(), name).toBe("ready");
          expect(checked.error(), name).toBeUndefined();
        }

        expect(raw.value.get()?.data?.state).toStrictEqual(latest);
        expect(secondSource.value.get()?.data?.state).toStrictEqual(latest);
        expect(requests).toHaveLength(2);
        return;
      }

      const entity = cache.identify(seed.state);

      if (!entity) throw new Error("Apollo must normalize the seeded entity");

      if (mode === "first complete")
        expect(cache.extract(false)[entity]).not.toHaveProperty("color");
      else expect(cache.extract(false)[entity]).toMatchObject({ color: "red" });

      const enrollment = await enrollGraphQLNativeOptimismQuery(
        graph,
        owner,
        contract,
        "state",
        cache,
        raw,
      );
      const registered = writer.register(
        graph,
        owner,
        contract,
        { source: "source", carrier: "carrier", query: "state" },
        enrollment,
      );
      const committed: string[] = [];
      const observedBase: string[] = [];

      subscriptions.push(
        observeQueryCommits(raw, (value) => {
          if (value.hasValue && value.value.data) committed.push(value.value.data.state.shade);
        }),
        cache.watch<Read, typeof variables>({
          query,
          variables,
          optimistic: false,
          immediate: true,
          callback(result) {
            if (result.complete) observedBase.push(result.result.state.shade);
          },
        }),
      );

      if (overlap) {
        const watching = actualClient.watchQuery({ query, variables, fetchPolicy: "cache-first" });

        selectedWatch = watching;
        const ready = Promise.withResolvers<void>();
        const subscription = watching.subscribe({
          next(result) {
            observeFirstCallback?.("watchQuery");
            recordSelected?.(result.data?.state);
            if (result.data?.state?.shade === "red") ready.resolve();
          },
          error: ready.reject,
        });

        subscriptions.push(() => subscription.unsubscribe());
        await bounded(ready.promise);
      }

      const prepared = await registered.prepare(input, { abortSignal: controller.signal });

      operation = prepared.operation;

      const execution = prepared.start();
      const settled = Promise.allSettled([
        execution.actual,
        execution.result,
        execution.raw,
        execution.retirement,
      ]);

      if (!execution.actual || !execution.retirement)
        throw new Error("Expected the actual mutation and cleanup");

      expect(operation.raw).toBe(execution.raw);
      expect(operation.result).toBe(execution.result);

      await waitForGate(fixture, input.id, "started");

      if (overlap) {
        let done = false;
        const markDone = () => {
          done = true;
        };

        void execution.actual.then(markDone, markDone);

        if (partial) {
          const firstPrediction = { ...seed.state, shade: "blue", revision: -2 };

          expect(cache.readQuery({ query, variables, optimistic: true })?.state).toStrictEqual(
            firstPrediction,
          );
          expect(raw.value.get()?.data?.state).toStrictEqual(firstPrediction);
          expect(view.value()?.data?.state).toStrictEqual(firstPrediction);
        }

        const next = await registered.prepare(siblingInput, { abortSignal: siblingAbort.signal });

        sibling = next.operation;
        const other = next.start();
        const otherSettled = Promise.allSettled([
          other.actual,
          other.result,
          other.raw,
          other.retirement,
        ] as const);

        if (!other.actual || !other.retirement)
          throw new Error("Missing second actual mutation or cleanup");

        expect(other.actual).not.toBe(execution.actual);
        await waitForGate(fixture, siblingInput.id, "started");
        const currentCommit = (source = raw) => {
          let envelope: GraphQLResult<Read> | undefined;
          const stop = observeQueryCommits(source, (snapshot) => {
            if (snapshot.hasValue) envelope = snapshot.value;
          });

          stop();
          if (!envelope) throw new Error("Expected an active committed Query");
          return envelope;
        };
        const committedState = () => currentCommit().data?.state;
        const display = () => cache.readQuery({ query, variables, optimistic: true })?.state;
        const both = { ...seed.state, shade: "blue", revision: -1 };

        expect(display()).toStrictEqual(both);
        expect(committedState()).toStrictEqual(seed.state);
        expect(raw.value.get()?.data?.state).toStrictEqual(both);
        expect(view.value()?.data?.state).toStrictEqual(both);
        expect((await bounded(view.ready))?.data?.state).toStrictEqual(seed.state);

        if (checked) {
          subscriptions.push(
            retainFirst(
              subscribe(computed(view.value), (value) => displayed.push(value?.data?.state)),
            ),
          );
        }

        heldBase = currentCommit();
        sampleConfirmation = () => {
          observeFirstCallback?.("onQueryUpdated");
          atConfirmation = {
            cache: display(),
            store: raw.value.get()?.data?.state,
            mounted: view.value()?.data?.state,
          };
        };

        if (mode === "equivalent") {
          expect(heldBase.errors).toBeUndefined();
          expect(heldBase.extensions).toBeUndefined();
          expect(heldBase.data).toStrictEqual(seed);
        }

        let firstCallback: unknown;
        const firstCallbackSources = new Set<string>();
        const delivery = Promise.withResolvers<void>();
        const receivedStates: SelectedState[] = [];
        const captureFirst = () => {
          if (firstCallback !== undefined) return;
          firstCallback = {
            cache: display(),
            raw: raw.value.get()?.data?.state,
            first: view.value()?.data?.state,
            firstStatus: view.status(),
            secondRaw: secondView?.source?.value.get()?.data?.state,
            second: secondView?.value()?.data?.state,
            secondStatus: secondView?.status(),
          };
        };

        if (independent) {
          if (!secondView) throw new Error("Missing the second checked consumer");
          let armed = false;

          observeFirstCallback = (source) => {
            if (!armed) return;
            firstCallbackSources.add(source);
            captureFirst();
          };
          recordSelected = (state) => {
            receivedStates.push(state && { ...state });
            if (state?.shade === "red" && state.revision === -1) delivery.resolve();
          };
          subscriptions.push(
            retainFirst(
              subscribe(computed(view.value), () => {
                firstPublications++;
                observeFirstCallback?.("mounted-first");
                observeEditCallback?.("mounted-first");
              }),
            ),
            subscribe(computed(secondView.value), () => {
              secondPublications++;
              observeFirstCallback?.("mounted-second");
              observeEditCallback?.("mounted-second");
            }),
            cache.watch<Read, typeof variables>({
              query,
              variables,
              optimistic: true,
              callback: () => {
                observeFirstCallback?.("cache");
                observeEditCallback?.("cache");
              },
            }),
            subscribe(raw.value, (value) => {
              rawPublications++;
              observeEditCallback?.("raw-first");

              if (value?.data?.state.shade === "red" && value.data.state.revision === -1)
                observeFirstCallback?.("raw");
            }),
          );
          if (!secondView.source) throw new Error("Missing the second raw Query Store");
          subscriptions.push(
            subscribe(secondView.source.value, () => observeEditCallback?.("raw-second")),
          );
          armed = true;
        }

        await controlRequest(fixture, "release?gate=" + input.id, "POST");

        const validating = held ? await bounded(started.promise) : undefined;

        if (!held) await bounded(confirming.promise);

        expect(responses).toStrictEqual([{ writeAtGate: expectedWrite }]);

        if (!held) expect(confirmations).toBe(1);

        expect(observedBase).toEqual(["red"]);
        expect(cache.readQuery({ query, variables, optimistic: false })?.state).toStrictEqual(
          seed.state,
        );
        // Only supplied fields can leave the first prediction while the
        // second writer still hides the revision.
        const first = {
          ...seed.state,
          shade: omitted ? "blue" : "red",
          revision: partial ? -2 : 0,
        };
        const remaining = { ...first, revision: -1 };

        if (held) {
          expect(validating).toStrictEqual(remaining);
          expect(view.pending()).toBe(true);
          expect(view.status()).toBe("validating");
          expect(view.value()).toBeUndefined();
          expect(displayed[0]).toStrictEqual(both);
          expect(displayed.at(-1)).toBeUndefined();
          expect(firstResumed + secondResumed).toBe(0);

          if (!superseded && !independent) release.resolve();
        } else if (rejected) {
          expect(view.value()).toBeUndefined();
          expect(view.status()).toBe("failed");
          expect(view.error()).toMatchObject({ name: "OperationValidationError", issues });
        } else {
          expect(atConfirmation).toStrictEqual({
            cache: remaining,
            store: remaining,
            mounted: remaining,
          });
        }

        expect(display()).toStrictEqual(remaining);

        if (mode === "equivalent") {
          const equalBase = await bounded(equivalent.promise);

          expect(equalBase).not.toBe(heldBase);
          expect(equalBase.errors).toBeUndefined();
          expect(equalBase.extensions).toBeUndefined();
          expect(equalBase.data?.state).toStrictEqual(seed.state);
          expect(equalBase.data?.gate).toBe(seed.gate);
          expect(currentCommit()).toBe(heldBase);
        } else if (!superseded && !rejected && !independent) {
          await bounded(
            observed(
              () => view.value()?.data?.state,
              (state) => state?.shade === remaining.shade && state?.revision === -1,
            ),
          );
        }

        if (independent) {
          if (!secondView || !secondSource) throw new Error("Missing the second checked consumer");

          const peerStore = secondSource;

          // Report a missing raw prediction before waiting for the schema it should start.
          expect(peerStore.value.get()?.data?.state).toStrictEqual(remaining);
          await bounded(secondStarted.promise);
          expect(delayed).toBe(2);
          expect(firstCallback).toStrictEqual({
            cache: remaining,
            raw: remaining,
            first: undefined,
            firstStatus: "validating",
            secondRaw: remaining,
            second: undefined,
            secondStatus: "validating",
          });
          const synchronous = ["cache", "raw", "onQueryUpdated", "mounted-first", "mounted-second"];

          // Apollo may schedule the selected ObservableQuery after the two validators start.
          const immediate = [...firstCallbackSources].filter((source) => source !== "watchQuery");

          expect(immediate.sort()).toStrictEqual(synchronous.sort());
          await bounded(delivery.promise, `${mode}: watchQuery red/-1`);
          recordSelected = undefined;

          for (const state of receivedStates) expect(state).toStrictEqual(remaining);
          expect([...firstCallbackSources].sort()).toStrictEqual(
            [...synchronous, "watchQuery"].sort(),
          );
          expect(delayed).toBe(2);
          expect(done).toBe(false);
          expect(view.status()).toBe("validating");
          expect(secondView.status()).toBe("validating");
          expect(view.value()).toBeUndefined();
          expect(secondView.value()).toBeUndefined();
          expect(currentCommit(peerStore).data?.state).toStrictEqual(seed.state);
          expect((await bounded(secondView.ready))?.data?.state).toStrictEqual(seed.state);

          if (retiring) {
            if (!retirement.original) throw new Error("Missing the original held validation");

            expect(display()).toStrictEqual(remaining);
            expect(raw.value.get()?.data?.state).toStrictEqual(remaining);
            expect(view.status()).toBe("validating");
            expect(secondView.status()).toBe("validating");
            expect(view.value()).toBeUndefined();
            expect(secondView.value()).toBeUndefined();

            // The first acquisition hosted the peer's physical Watch. Withdrawing
            // that caller must not expose the committed base to the surviving caller.
            const firstPeer = mounted.owners[1];

            if (!firstPeer || !binding.originalPeer?.source)
              throw new Error("Missing the first provider on the shared peer Query");

            expect(binding.originalPeer.source).not.toBe(peerStore);
            expect(binding.originalPeer.source.value).toBe(peerStore.value);
            expect(binding.originalPeer.source.value.get()?.data?.state).toStrictEqual(remaining);
            const peerDeliveries: (Read["state"] | undefined)[] = [];
            const stop = subscribe(peerStore.value, (value) => {
              peerDeliveries.push(value?.data?.state);
            });

            try {
              const closing = firstPeer.dispose();

              expect(firstPeer.signal.aborted).toBe(true);
              expect(peerStore.value.get()?.data?.state).toStrictEqual(remaining);
              await bounded(closing);
              expect(peerStore.value.get()?.data?.state).toStrictEqual(remaining);
              expect(currentCommit(peerStore).data?.state).toStrictEqual(seed.state);
              expect(secondView.status()).toBe("validating");
              expect(secondView.value()).toBeUndefined();
              for (const delivered of peerDeliveries) expect(delivered).toStrictEqual(remaining);
            } finally {
              stop();
            }

            // Disposal revokes this Owner. Its join need not wait for the
            // shared provider or for the other Owner to finish.
            expect(view.source).toBe(raw);
            expect(secondView.source).toBe(peerStore);
            for (const stop of firstStops) stop();

            const childRetirement = Promise.allSettled([owner.dispose()]);
            const rendersAtClose = firstRenders;

            expect(owner.signal.aborted).toBe(true);
            expect(peerStore.value.get()?.data?.state).toStrictEqual(remaining);
            expect(secondView.status()).toBe("validating");
            secondRelease.resolve();
            await bounded(observed(secondView.status, (status) => status === "ready"));
            expect(firstResumed).toBe(0);
            expect(secondResumed).toBe(1);
            expect(secondView.value()?.data?.state).toStrictEqual(remaining);
            expect(display()).toStrictEqual(remaining);
            expect(raw.value.get()?.data?.state).toStrictEqual(remaining);

            const before = { firstPublications, secondPublications, rawPublications };

            release.resolve();
            expect((await bounded(retirement.original)).value.data?.state).toStrictEqual(remaining);
            await new Promise<void>((resolve) => setImmediate(resolve));
            expect((await bounded(childRetirement))[0]?.status).toBe("fulfilled");
            expect(firstRenders).toBe(rendersAtClose);
            expect(peerStore.value.get()?.data?.state).toStrictEqual(remaining);
            expect(currentCommit(peerStore).data?.state).toStrictEqual(seed.state);
            expect(firstResumed).toBe(1);
            expect({ firstPublications, secondPublications, rawPublications }).toStrictEqual(
              before,
            );
            expect(secondView.value()?.data?.state).toStrictEqual(remaining);
            expect(raw.value.get()?.data?.state).toStrictEqual(remaining);
            expect(display()).toStrictEqual(remaining);
          } else {
            const settledView = (status: "ready" | "failed") =>
              bounded(
                Promise.race([
                  observed(view.status, (current) => current === status),
                  observed(secondView.status, (current) => current === status),
                ]),
              );

            if (independentEdit) {
              release.resolve();
              await bounded(observed(view.status, (status) => status === "ready"));
              expect(view.value()?.data?.state).toStrictEqual(remaining);
              expect(secondView.status()).toBe("validating");
              expect(secondView.value()).toBeUndefined();
              secondRelease.resolve();
            } else if (mode === "independent validation success first") {
              release.resolve();
              await settledView("ready");
              expect([view.status(), secondView.status()].sort()).toStrictEqual([
                "ready",
                "validating",
              ]);
              secondRelease.resolve();
            } else {
              secondRelease.resolve();
              await settledView("failed");
              expect([view.status(), secondView.status()].sort()).toStrictEqual([
                "failed",
                "validating",
              ]);
              release.resolve();
            }

            await settledView("ready");
            await settledView("failed");
            const failed = view.status() === "failed" ? view : secondView;
            const successful = failed === view ? secondView : view;

            expect(failed.value()).toBeUndefined();
            expect(failed.error()).toMatchObject({ name: "OperationValidationError", issues });
            expect(successful.value()?.data?.state).toStrictEqual(remaining);
            expect(firstResumed).toBe(1);
            expect(secondResumed).toBe(1);
          }
        }

        const liveView = retiring && secondView ? secondView : view;
        const liveStore = retiring ? secondSource : raw;

        if (!liveStore) throw new Error("Missing the surviving Query Store");
        expect(liveView.source).toBe(liveStore);
        expect(currentCommit(liveStore).data?.state).toStrictEqual(seed.state);
        expect(committed).not.toContain("blue");
        expect((await bounded(liveView.ready))?.data?.state).toStrictEqual(seed.state);

        if (superseded || rejected) expect(liveView.value()).toBeUndefined();
        else if (!independent || liveView.status() === "ready")
          expect(liveView.value()?.data?.state).toStrictEqual(remaining);
        else expect(liveView.status()).toBe("failed");

        expect(liveStore.value.get()?.data?.state).toStrictEqual(remaining);
        expect(done).toBe(false);
        expect(
          (await readFixtureState(fixture)).gates.find((gate) => gate.id === siblingInput.id),
        ).toMatchObject({ started: 1, completed: 0, pending: true });

        siblingAbort.abort(new DOMException("Discard the pending revision", "AbortError"));
        const [actual, result, carrier, siblingRetirement] = await bounded(otherSettled);

        expect(actual.status).toBe("rejected");
        expect(result.status).toBe("rejected");
        expect(carrier.status).toBe("rejected");
        expect(siblingRetirement.status).toBe("fulfilled");
        await waitForGate(fixture, siblingInput.id, "aborted");
        expect(display()).toStrictEqual(first);
        expect(currentCommit(liveStore).data?.state).toStrictEqual(seed.state);

        if (secondView?.source) {
          expect(secondView.source.value.get()?.data?.state).toStrictEqual(first);
          expect(currentCommit(secondView.source).data?.state).toStrictEqual(seed.state);
        }

        expect((await bounded(liveView.ready))?.data?.state).toStrictEqual(seed.state);
        expect(liveStore.value.get()?.data?.state).toStrictEqual(first);

        if (!independent || liveView.status() === "ready")
          expect(liveView.value()?.data?.state).toStrictEqual(first);
        else expect(liveView.value()).toBeUndefined();

        expect(done).toBe(false);

        if (superseded) {
          expect(firstResumed).toBe(0);
          release.resolve();
        }

        if (held) {
          await bounded(confirming.promise);
          expect(confirmations).toBe(1);
        }

        await controlRequest(fixture, "release?gate=" + siblingInput.id, "POST");
        await waitForGate(fixture, siblingInput.id, "lateCompletion");

        const samples: { source: string; revisions: (number | undefined)[] }[] = [];
        const sample = (source: string) => {
          samples.push({
            source,
            revisions: [
              raw.value.get()?.data?.state.revision,
              view.value()?.data?.state.revision,
              display()?.revision,
            ],
          });
        };
        let editAt = -1;

        if (edit && !independentEdit) {
          onCache = () => sample("cache");

          subscriptions.push(
            subscribe(raw.value, (value) => {
              if (value?.data?.state.revision !== 2 || editAt >= 0) {
                if (editAt >= 0) sample("store");

                return;
              }

              editAt = samples.length;

              sample("refresh");

              const data = cache.readQuery({ query, variables, optimistic: false });

              if (!data) throw new Error("Expected the refreshed Apollo base");

              if (mode === "modified entity") {
                const changed = cache.modify({
                  id: entity,
                  fields: { revision: () => 102 },
                });

                if (!changed) throw new Error("Expected the normalized revision to change");
              } else if (unrelatedEdit) {
                cache.writeQuery({
                  query: otherQuery,
                  data: { otherRevision: 102 },
                });
              } else {
                cache.writeQuery({
                  query,
                  variables,
                  data: { ...data, state: { ...data.state, revision: 102 } },
                });
              }

              sample("returned");
            }),
          );
        }

        complete.resolve();
        await waitForGate(fixture, variables.gateId, "started", 2);
        if (edit) editReady = retainReadiness();

        let firstPublication: unknown;
        let firstEditEnvelope: GraphQLResult<Read> | undefined;
        const boundaries = subscriberEdit ? ["raw-first", "raw-second"] : ["cache"];
        const beforeNested: { source: string }[] = [];
        const afterNested: { source: string }[] = [];
        const heldAtEdit: number[] = [];
        let watchReturned = false;
        let nested = false;

        if (independentEdit) {
          if (!secondView || !secondSource) throw new Error("Missing the refresh peer");

          // Capture live state inside each callback. Apollo owns the diff payload
          // when a nested update has already replaced the outer selection.
          const snapshot = (source: string) => ({
            source,
            cache: display(),
            base: cache.readQuery({ query, variables, optimistic: false })?.state,
            raw: raw.value.get()?.data?.state,
            secondRaw: secondSource.value.get()?.data?.state,
            first: view.value()?.data?.state,
            firstStatus: view.status(),
            second: secondView.value()?.data?.state,
            secondStatus: secondView.status(),
          });

          observeEditCallback = (source) => {
            if (!reentrantEdit) {
              if (!firstPublication) {
                firstPublication = snapshot(source);
                firstEditEnvelope = raw.value.peek();
              }

              return;
            }

            if (nested) {
              afterNested.push(snapshot(source));
              return;
            }

            beforeNested.push(snapshot(source));

            if (!boundaries.includes(source)) return;

            // An uncached Watch can reenter Apollo inline. With caching enabled,
            // the Store subscriber edits as the enclosing signal batch drains.
            nested = true;
            expect(watchReturned).toBe(subscriberEdit);
            heldAtEdit.push(firstChecks.outcomes.length, secondChecks.outcomes.length);

            const prior = cache.readQuery({ query, variables, optimistic: false });

            if (!prior) throw new Error("Missing the Apollo base inside the refresh callback");

            cache.writeQuery({
              query,
              variables,
              data: { ...prior, state: { ...prior.state, revision: 102 } },
            });

            afterNested.push(snapshot("returned"));
          };
          onCache = () => {
            observeEditCallback?.("cache");
            watchReturned = true;
          };
        }

        await controlRequest(fixture, "release?gate=" + variables.gateId, "POST");

        if (independentEdit) {
          if (!secondView || !secondSeed) throw new Error("Missing the second checked consumer");

          if (afterCarrierRetirement) {
            for (const outcome of await bounded(settled, "mutation retirement before edit"))
              if (outcome.status === "rejected") throw outcome.reason;
          }

          await bounded(
            Promise.all([firstChecks.oldStarted.promise, secondChecks.oldStarted.promise]),
          );
          const refreshed = { ...seed.state, revision: 2 };
          const latest = { ...seed.state, revision: 102 };

          expect(firstChecks.outcomes.length).toBeGreaterThan(0);
          expect(secondChecks.outcomes.length).toBeGreaterThan(0);
          expect(requests).toHaveLength(3);
          expect(replyFor(variables.gateId, 1)).toMatchObject({ data: seed });
          expect(replyFor(secondVariables.gateId, 1)).toMatchObject({ data: secondSeed });
          expect(replyFor(variables.gateId, 2)).toMatchObject({ data: { state: refreshed } });

          const assertPublication = (sample: unknown, state: Read["state"]) => {
            expect(sample).toStrictEqual({
              source: expect.any(String),
              cache: state,
              base: state,
              raw: state,
              secondRaw: state,
              first: undefined,
              firstStatus: "validating",
              second: undefined,
              secondStatus: "validating",
            });
          };

          const secondRaw = secondView.source;

          if (!secondRaw || secondRaw === raw) throw new Error("Expected distinct raw Stores");

          if (reentrantEdit) {
            const triggers = beforeNested.filter(({ source }) => boundaries.includes(source));

            expect(triggers).toHaveLength(1);
            expect(triggers[0]).toBe(beforeNested.at(-1));
            expect(beforeNested[0]?.source).toBe("cache");
            if (subscriberEdit) expect(triggers[0]?.source).toMatch(/^raw-/);
            expect(heldAtEdit[0]).toBeGreaterThan(0);
            expect(heldAtEdit[1]).toBeGreaterThan(0);

            for (const sample of beforeNested) assertPublication(sample, refreshed);

            const sources = afterNested.map(({ source }) => source);

            expect(sources).toContain("returned");
            expect(sources.some((source) => source.startsWith("raw-"))).toBe(true);

            for (const sample of afterNested) assertPublication(sample, latest);

            observeEditCallback = undefined;
            onCache = undefined;
          } else {
            assertPublication(firstPublication, refreshed);
            expect(display()).toStrictEqual(refreshed);
            expect(raw.value.get()?.data?.state).toStrictEqual(refreshed);
            expect(secondRaw.value.get()?.data?.state).toStrictEqual(refreshed);

            for (const checkedView of [view, secondView]) {
              expect(checkedView.status()).toBe("validating");
              expect(checkedView.value()).toBeUndefined();
            }

            const current = cache.readQuery({ query, variables, optimistic: false });

            if (!current) throw new Error("Missing the refreshed Apollo base");

            firstPublication = undefined;

            try {
              cache.writeQuery({ query, variables, data: { ...current, state: latest } });
            } finally {
              observeEditCallback = undefined;
              onCache = undefined;
            }

            assertPublication(firstPublication, latest);
            if (laterWatchEdit) expect(firstPublication).toMatchObject({ source: "cache" });
          }

          await bounded(
            Promise.all([firstChecks.newStarted.promise, secondChecks.newStarted.promise]),
          );
          const assertLatestPending = () => {
            expect(display()).toStrictEqual(latest);
            expect(raw.value.get()?.data?.state).toStrictEqual(latest);
            expect(secondRaw.value.get()?.data?.state).toStrictEqual(latest);

            for (const checkedView of [view, secondView]) {
              expect(checkedView.status()).toBe("validating");
              expect(checkedView.value()).toBeUndefined();
              expect(checkedView.error()).toBeUndefined();
            }
          };

          if (afterCarrierRetirement) {
            const committed = currentCommit();
            const peerCommit = currentCommit(secondRaw);

            expect(
              replaysAt102.some(
                ({ base, predicted }) =>
                  base === committed &&
                  predicted.data !== committed.data &&
                  predicted.data?.state.shade === "blue" &&
                  predicted.data.state.revision === 102,
              ),
            ).toBe(true);
            expect(firstEditEnvelope).toBe(committed);
            expect(raw.value.peek()).toBe(committed);
            expect(firstChecks.firstNewCheck?.input).toBe(committed);
            expect(firstChecks.firstNewCheck?.input.data).toBe(committed.data);
            expect(secondChecks.firstNewCheck?.input).toBe(peerCommit);
          }

          assertLatestPending();
          const oldAfterReady = mode.includes("ready then old");
          const finishNew = async () => {
            firstChecks.newRelease.resolve();
            await bounded(observed(view.status, (status) => status === "ready"));
            expect(view.value()?.data?.state).toStrictEqual(latest);
            expect(secondView.status()).toBe("validating");
            expect(secondView.value()).toBeUndefined();
            secondChecks.newRelease.resolve();
            await bounded(observed(secondView.status, (status) => status === "ready"));
            expect(secondView.value()?.data?.state).toStrictEqual(latest);
            expect(raw.value.get()?.data?.state).toStrictEqual(latest);
            expect(secondRaw.value.get()?.data?.state).toStrictEqual(latest);
            expect(display()).toStrictEqual(latest);
          };

          if (oldAfterReady) await finishNew();
          const publications = { firstPublications, secondPublications, rawPublications };
          const oldOutcomes = Promise.all([...firstChecks.outcomes, ...secondChecks.outcomes]);

          firstChecks.oldRelease.resolve();
          secondChecks.oldRelease.resolve();

          for (const [outcome] of await bounded(oldOutcomes)) {
            if (mode.endsWith("rejects")) {
              expect(outcome.status).toBe("rejected");
              if (outcome.status === "rejected") expect(outcome.reason).toBe(oldFailure);
            } else {
              expect(outcome.status).toBe("fulfilled");

              if (outcome.status === "fulfilled")
                expect(outcome.value.value.data?.state).toStrictEqual(refreshed);
            }
          }

          await new Promise<void>((resolve) => setImmediate(resolve));

          if (oldAfterReady) {
            for (const checkedView of [view, secondView]) {
              expect(checkedView.status()).toBe("ready");
              expect(checkedView.value()?.data?.state).toStrictEqual(latest);
              expect(checkedView.error()).toBeUndefined();
            }

            expect(raw.value.get()?.data?.state).toStrictEqual(latest);
            expect(secondRaw.value.get()?.data?.state).toStrictEqual(latest);
            expect(display()).toStrictEqual(latest);
          } else {
            assertLatestPending();
          }

          expect({ firstPublications, secondPublications, rawPublications }).toStrictEqual(
            publications,
          );
          if (!oldAfterReady) await finishNew();

          for (const outcome of await bounded(settled))
            if (outcome.status === "rejected") throw outcome.reason;

          expect((await readEditReady())?.data?.state).toStrictEqual(latest);
          expect(currentCommit().data?.state).toStrictEqual(latest);
          expect(currentCommit(secondRaw).data?.state).toStrictEqual(latest);

          if (afterCarrierRetirement)
            expect([firstChecks.newCalls, secondChecks.newCalls]).toStrictEqual([1, 1]);

          if (reentrantEdit) {
            expect(requests).toHaveLength(3);
            expect(replyFor(variables.gateId, 2)).toMatchObject({
              data: { state: refreshed },
              extensions: { fixture: { instanceId: fixture.instanceId } },
            });
          }

          expect((await readFixtureState(fixture)).revision).toBe(2);
          return;
        }

        for (const outcome of await bounded(settled))
          if (outcome.status === "rejected") throw outcome.reason;

        expect(done).toBe(true);
        expect(confirmations).toBe(1);

        expect(liveView.source).toBe(liveStore);
        expect(display()).toStrictEqual(
          cache.readQuery({ query, variables, optimistic: false })?.state,
        );
        const server = await readFixtureState(fixture);
        const refreshed = { ...seed.state, revision: server.revision };

        expect(server.writes).toContain(input.id);
        expect(server.revision).toBeGreaterThan(0);

        if (edit) {
          const revision = unrelatedEdit ? 2 : 102;
          const latest = { ...refreshed, revision };

          expect(server.revision).toBe(2);
          expect(requests).toHaveLength(2);
          expect(replyFor(variables.gateId, 1)).toMatchObject({ data: seed });
          expect(replyFor(variables.gateId, 2)).toMatchObject({
            data: { state: refreshed },
            extensions: { fixture: { instanceId: fixture.instanceId } },
          });
          expect(editAt).toBeGreaterThanOrEqual(0);
          expect(samples[editAt]).toStrictEqual({ source: "refresh", revisions: [2, 2, 2] });

          const after = samples.slice(editAt + 1);

          expect(after.some(({ source }) => source === "returned")).toBe(true);
          expect(after.some(({ source }) => source === "store")).toBe(true);

          if (!unrelatedEdit) expect(after[0]?.source).toBe("cache");

          for (const { revisions } of after)
            expect(revisions).toStrictEqual([revision, revision, revision]);

          expect((await readEditReady())?.data?.state).toStrictEqual(latest);
          expect(display()).toStrictEqual(latest);
          expect(committedState()).toStrictEqual(latest);
          expect(raw.value.get()?.data?.state).toStrictEqual(latest);
          expect(view.value()?.data?.state).toStrictEqual(latest);

          if (unrelatedEdit) {
            expect(cache.readQuery({ query: otherQuery })).toStrictEqual({ otherRevision: 102 });
            expect(currentCommit().extensions).toStrictEqual({
              fixture: { instanceId: fixture.instanceId },
            });
          }

          return;
        }

        if (retiring) {
          expect(cache.readQuery({ query, variables, optimistic: false })?.state).toStrictEqual(
            refreshed,
          );
          expect(currentCommit(liveStore).data?.state).toStrictEqual(refreshed);
        }

        expect((await bounded(liveView.ready))?.data?.state).toStrictEqual(refreshed);
        expect(currentCommit(liveStore).data?.state).toStrictEqual(refreshed);
        expect(liveStore.value.get()?.data?.state).toStrictEqual(refreshed);
        expect(liveView.value()?.data?.state).toStrictEqual(refreshed);

        if (held) {
          expect(delayed).toBeGreaterThan(0);
          expect(firstResumed + secondResumed).toBe(delayed);
        }

        if (superseded || rejected) expect(displayed).not.toContainEqual(remaining);
        else if (held && !retiring) expect(displayed).toContainEqual(remaining);

        if (retiring) {
          expect(requests).toHaveLength(3);
          expect(replyFor(secondVariables.gateId, 1)).toMatchObject({ data: secondSeed });
          expect(replyFor(variables.gateId, 2)).toMatchObject({ data: { state: refreshed } });
          expect(display()).toStrictEqual(refreshed);

          await bounded(mounted.application.dispose());
        }

        return;
      }

      raw.update((current) => {
        if (!current?.data) throw new Error("Expected the original Query value");

        return {
          ...current,
          data: { ...current.data, state: { ...current.data.state, shade: "blue", revision: -1 } },
        };
      });

      expect(committed.at(-1)).toBe("blue");
      expect(view.value()?.data?.state.shade).toBe("blue");

      const local = committed.length - 1;

      if (mode === "first complete")
        expect(cache.readQuery({ query, variables, optimistic: false })).toBeNull();
      else
        expect(cache.readQuery({ query, variables, optimistic: false })?.state.shade).toBe("red");

      await controlRequest(fixture, "release?gate=" + input.id, "POST");

      const refresh = await waitForGate(fixture, variables.gateId, "started", 2);

      expect(refresh).toMatchObject({ started: 2, completed: 1, pending: true });

      const result = (await bounded(execution.actual)).data?.writeAtGate;

      if (!result) throw new Error("The mutation did not return the selected entity");

      expect(responses).toStrictEqual([{ writeAtGate: expectedWrite }]);
      expect(cache.identify(result)).toBe(entity);
      expect(copied).toEqual(["red"]);
      expect(observedBase).toEqual(["red"]);
      expect(cache.readQuery({ query, variables, optimistic: false })?.state.shade).toBe("red");

      if (list) {
        const selected = cache.readFragment<{ related: { id: string }[] }>({
          id: entity,
          fragment: parse(
            "fragment Related on MutationState { related(ids: $ids) { __typename id } }",
          ),
          variables: { ids },
          optimistic: false,
        });

        expect(selected?.related.map((item) => item.id)).toStrictEqual(
          custom ? ["other-card", fixture.instanceId] : ids,
        );
      }

      const expected = mode === "copied" || unrelated || split ? "blue" : "red";

      await bounded(
        observed(
          () => view.value()?.data?.state.shade,
          (shade) => shade === expected,
        ),
      );

      if (expected === "blue") expect(committed.slice(local)).not.toContain("red");

      expect(committed.at(-1)).toBe(expected);
      expect(view.value()?.data?.state.shade).toBe(expected);
      expect(view.value()?.data?.state.revision).toBe(-1);
      expect(cache.readQuery({ query, variables, optimistic: false })?.state.revision).toBe(0);

      await controlRequest(fixture, "release?gate=" + variables.gateId, "POST");

      for (const outcome of await bounded(settled))
        if (outcome.status === "rejected") throw outcome.reason;

      expect(view.source).toBe(raw);
      expect((await bounded(view.ready))?.data?.state.shade).toBe("red");
      expect(
        (await readFixtureState(fixture)).gates.find((gate) => gate.id === input.id),
      ).toMatchObject({ started: 1, completed: 1, pending: false });
    } catch (cause) {
      failures.push(cause);
    }

    if (failures.length) {
      release.resolve();
      secondRelease.resolve();

      for (const checks of [firstChecks, secondChecks]) {
        checks.oldRelease.resolve();
        checks.newRelease.resolve();
      }

      complete.resolve();
      siblingAbort.abort();
      controller.abort();

      const joinSibling = sibling
        ? Promise.allSettled([sibling.actual, sibling.result, sibling.raw, sibling.retirement])
        : undefined;
      const join = operation
        ? Promise.allSettled([
            operation.actual,
            operation.result,
            operation.raw,
            operation.retirement,
          ])
        : undefined;

      try {
        const snapshot = await readFixtureState(fixture);

        for (const gate of snapshot.gates) {
          if (
            !gate.pending ||
            (gate.id !== input.id &&
              gate.id !== variables.gateId &&
              (!independent || gate.id !== secondVariables.gateId) &&
              (!overlap || gate.id !== siblingInput.id))
          )
            continue;

          try {
            await controlRequest(fixture, "release?gate=" + gate.id, "POST");
          } catch (cause) {
            failures.push(cause);
          }
        }
      } catch (cause) {
        failures.push(cause);
      }

      try {
        const [, , receipt] = await bounded(
          Promise.all([
            join,
            joinSibling,
            editReady,
            ...firstChecks.outcomes,
            ...secondChecks.outcomes,
          ]),
        );

        if (receipt?.[0].status === "rejected") failures.push(receipt[0].reason);
      } catch (cause) {
        failures.push(cause);
      }

      if (failures.length === 1) throw failures[0];

      throw new AggregateError(failures, "Normalized confirmation and cleanup failed");
    }
  },
);

test("a delayed normalized confirmation cannot replace a new prediction after Graph reset", async () => {
  type Read = {
    state: { __typename: "MutationState"; id: string; shade: string; revision: number };
  };
  type Write = { writeAtGate: { __typename: "MutationState"; id: string; paint: string } };
  type Input = { id: string };
  const query = parse(
    `query ResetColor { state { __typename id shade: color revision } }`,
  ) as TypedDocumentNode<Read, Record<string, never>>;
  const mutation = parse(`
    mutation ResetWrite($id: ID!) {
      writeAtGate(id: $id) { __typename id paint: color }
    }
  `) as TypedDocumentNode<Write, Input>;
  const fixture = await startFixture();
  const cache = new GraphQLNativeOptimismCache();
  const client = createGraphQLClient({
    link: new HttpLink({ uri: fixture.graphqlUrl }),
    nativeCache: { cache },
  });
  const oldInput = { id: "before-reset" };
  const responses: unknown[] = [];
  const received = Promise.withResolvers<AbortSignal>();
  const wire = new ApolloLink((operation, forward) => {
    if (!forward) throw new Error("The reset mutation requires its HTTP link");
    if (operation.variables.id !== oldInput.id) return forward(operation);

    const signal: unknown = operation.getContext().fetchOptions?.signal;

    if (!(signal instanceof AbortSignal)) throw new Error("Expected the mutation's own signal");

    return forward(operation).pipe(
      tap({
        next(result) {
          responses.push(structuredClone(result.data));
        },
        complete() {
          received.resolve(signal);
        },
      }),
    );
  });
  const actualClient = new ApolloClient({
    cache,
    link: ApolloLink.from([wire, new HttpLink({ uri: fixture.graphqlUrl })]),
    queryDeduplication: false,
  });

  clients.push(client, actualClient);

  const variables = {};
  const newInput = { id: "after-reset" };
  const validating = Promise.withResolvers<Read["state"]>();
  const resume = Promise.withResolvers<void>();
  let returned = false;
  const confirming = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let delayed = 0;
  const validationInputs: Read["state"][] = [];
  const output: StandardSchemaV1<GraphQLResult<Read>, GraphQLResult<Read>> = {
    "~standard": {
      version: 1,
      vendor: "graphql-reset",
      validate(input) {
        const value = input as GraphQLResult<Read>;
        const item = value.data?.state;

        if (item) validationInputs.push(item);

        // Only the matched confirmation can combine the server color with
        // a local revision that was never written to Apollo.
        if (item?.shade !== "red" || item.revision !== -17) return { value };

        delayed++;
        validating.resolve(item);
        return resume.promise.then(() => {
          returned = true;
          return { value };
        });
      },
    },
  };
  const state = client.query({
    name: "graphql.reset.state",
    document: query,
    key: () => "normalized-reset",
    validation: { output },
  });
  const select = (_input: Input) => variables;
  const predict = (current: Read, input: Input): Read => ({
    state: { ...current.state, shade: input.id === oldInput.id ? "blue" : "yellow" },
  });
  const rawOptimistic = (
    value: GraphQLResult<Read> | undefined,
    input: Input,
  ): GraphQLResult<Read> => {
    if (!value?.data) throw new Error("Expected the original Query data");
    return { ...value, data: predict(value.data, input) };
  };
  const source = client.mutation({
    name: "graphql.reset.write",
    document: mutation,
    affects: [affects(state, { select, on: "revalidate", optimistic: rawOptimistic })],
  });
  let activeWatch: object | undefined;
  const driver = createGraphQLNativeOptimismDirectCacheDriver({
    cache,
    source,
    client: actualClient,
    optimistic(target, input) {
      const prior = target.readQuery({ query, variables, optimistic: true });

      if (!prior) throw new Error("Expected the active normalized entity");
      target.writeQuery({ query, variables, data: predict(prior, input) });
    },
    options: {
      refetchQueries: ["ResetColor"],
      onQueryUpdated(watch) {
        if (watch !== activeWatch) return false;
        confirming.resolve();
        return finish.promise;
      },
    },
  });
  const declare = (name: string) =>
    createGraphQLNativeOptimismWriter({
      name,
      cache,
      source,
      driver,
      effect: { query: state, select, rawOptimistic },
    });
  const oldWriter = declare("graphql.reset.original");
  const successor = declare("graphql.reset.successor");
  const contract = defineContract({
    namespace: "graphql-reset",
    operations: { state, source, original: oldWriter.definition, successor: successor.definition },
  });
  const graph = createGraphQLNativeOptimismGraph({ contract });

  graphs.add(graph);

  const dataApplication = createDataApplication();
  const firstRoot = mountQueryOwners(undefined, dataApplication);
  const owner = firstRoot.owners[0];

  if (!owner) throw new Error("Expected the original mounted Query consumer");

  const original = bindOwner(owner, graph, contract).state(variables);
  const oldAbort = new AbortController();
  const newAbort = new AbortController();
  const failures: unknown[] = [];
  const joins: Promise<unknown>[] = [];

  try {
    const seed = (await bounded(original.ready, "reset: initial ready"))?.data;
    const raw = original.source;

    if (!seed || !raw) throw new Error("Expected the initial Query source");

    const committed = (store: NonNullable<typeof original.source>) => {
      let state: Read["state"] | undefined;
      const stop = observeQueryCommits(store, (value) => {
        if (value.hasValue) state = value.value.data?.state;
      });

      stop();
      return state;
    };
    const lifetime = queryStoreLifetime(raw);
    const epoch = graph.resetVersion.get();

    expect(lifetime.isCurrent()).toBe(true);
    expect(seed.state).toStrictEqual({
      __typename: "MutationState",
      id: fixture.instanceId,
      shade: "red",
      revision: 0,
    });
    cache.writeQuery({ query, variables, data: seed });

    const before = await enrollGraphQLNativeOptimismQuery(
      graph,
      owner,
      contract,
      "state",
      cache,
      raw,
    );
    const oldRegistration = oldWriter.register(
      graph,
      owner,
      contract,
      {
        source: "source",
        carrier: "original",
        query: "state",
      },
      before,
    );
    const watched = actualClient.watchQuery({ query, variables, fetchPolicy: "cache-first" });
    const reading = Promise.withResolvers<void>();

    activeWatch = watched;
    const subscription = watched.subscribe({
      next(result) {
        if (result.data?.state?.shade === "red") reading.resolve();
      },
      error: reading.reject,
    });

    subscriptions.push(() => subscription.unsubscribe());
    await bounded(reading.promise, "reset: initial watchQuery");
    raw.update((current) => {
      if (!current?.data) throw new Error("Expected the original committed value");
      return {
        ...current,
        data: { state: { ...current.data.state, shade: "orange", revision: -17 } },
      };
    });
    expect((await bounded(original.ready, "reset: edited seed"))?.data?.state).toMatchObject({
      shade: "orange",
      revision: -17,
    });
    expect(cache.readQuery({ query, variables, optimistic: false })).toStrictEqual(seed);

    expect(committed(raw)).toStrictEqual({ ...seed.state, shade: "orange", revision: -17 });

    const first = await oldRegistration.prepare(oldInput, { abortSignal: oldAbort.signal });
    const old = first.start();
    const completed = Promise.allSettled([
      old.actual,
      old.result,
      old.raw,
      old.retirement,
    ] as const);

    joins.push(completed);

    if (!old.actual || !old.retirement) throw new Error("Expected original dispatch and cleanup");

    await waitForGate(fixture, oldInput.id, "started");
    expect(cache.readQuery({ query, variables, optimistic: true })?.state.shade).toBe("blue");
    expect(delayed).toBe(0);
    await controlRequest(fixture, "release?gate=" + oldInput.id, "POST");
    // HttpLink removes its abort listener at completion. The Apollo callback
    // still owns the mutation Promise when reset cancels the old signal.
    const originalSignal = await bounded(received.promise, "reset: original signal");
    const response: Write["writeAtGate"] = {
      __typename: "MutationState",
      id: fixture.instanceId,
      paint: "red",
    };

    await bounded(confirming.promise, "reset: onQueryUpdated");
    expect(responses).toStrictEqual([{ writeAtGate: response }]);
    expect(originalSignal.aborted).toBe(false);

    try {
      expect(await bounded(validating.promise, "reset: output validation")).toStrictEqual({
        ...seed.state,
        revision: -17,
      });
    } catch (cause) {
      // A checked read could start validation. Inspect the raw Store only after the wait.
      if (cause instanceof Error) {
        Object.assign(cause, {
          validationInputs,
          committedState: committed(raw),
          visibleState: raw.value.get()?.data?.state,
        });
      }

      throw cause;
    }

    expect(delayed).toBe(1);
    expect(returned).toBe(false);
    expect(committed(raw)).toStrictEqual({ ...seed.state, shade: "orange", revision: -17 });
    expect(cache.readQuery({ query, variables, optimistic: false })).toStrictEqual(seed);

    const reset = graph.reset();

    joins.push(Promise.allSettled([reset]));
    expect(originalSignal.aborted).toBe(true);
    finish.resolve();
    await bounded(reset, "reset: graph.reset");
    expect(graph.resetVersion.get()).toBeGreaterThan(epoch);
    expect(lifetime.isCurrent()).toBe(false);
    expect(() => oldRegistration.prepare(newInput)).toThrow("graph was reset");

    const [actualBefore, sharedBefore, rawBefore, cleanupBefore] = await bounded(
      completed,
      "reset: original outcomes",
    );

    if (actualBefore.status === "rejected") throw actualBefore.reason;
    if (sharedBefore.status === "rejected") throw sharedBefore.reason;
    if (rawBefore.status === "rejected") throw rawBefore.reason;
    if (cleanupBefore.status === "rejected") throw cleanupBefore.reason;

    if (!actualBefore.value) throw new Error("The original mutation did not return a result");

    expect(actualBefore.value.data?.writeAtGate).toStrictEqual(response);
    expect(sharedBefore.value).toBe(actualBefore.value);
    expect(rawBefore.value).toBe(actualBefore.value);
    const nextRoot = mountQueryOwners(undefined, dataApplication);
    const replacement = nextRoot.owners[0];

    if (!replacement) throw new Error("Expected a new mounted Query consumer");

    const next = bindOwner(replacement, graph, contract).state(variables);

    await bounded(next.ready, "reset: successor ready");
    const current = next.source;

    if (!current) throw new Error("Expected a post-reset Query source");

    const nextLifetime = queryStoreLifetime(current);
    const base = { ...seed.state, shade: "green", revision: 7 };
    const prediction = { ...base, shade: "yellow" };

    expect(current.key).toBe(raw.key);
    expect(nextLifetime.isCurrent()).toBe(true);
    cache.writeQuery({ query, variables, data: { state: base } });
    await bounded(
      observed(
        () => next.value()?.data?.state.shade,
        (shade) => shade === "green",
      ),
      "reset: successor green",
    );
    expect((await bounded(next.ready, "reset: successor base"))?.data?.state).toStrictEqual(base);

    const after = await enrollGraphQLNativeOptimismQuery(
      graph,
      replacement,
      contract,
      "state",
      cache,
      current,
    );
    const nextRegistration = successor.register(
      graph,
      replacement,
      contract,
      {
        source: "source",
        carrier: "successor",
        query: "state",
      },
      after,
    );
    const pending = await nextRegistration.prepare(newInput, { abortSignal: newAbort.signal });
    const active = pending.start();
    const discarded = Promise.allSettled([
      active.actual,
      active.result,
      active.raw,
      active.retirement,
    ] as const);

    joins.push(discarded);

    if (!active.actual || !active.retirement)
      throw new Error("Expected successor dispatch and cleanup");

    expect(active.actual).not.toBe(old.actual);
    await waitForGate(fixture, newInput.id, "started");
    const commits: (Read["state"] | undefined)[] = [];
    const stop = observeQueryCommits(current, (snapshot) => {
      commits.push(snapshot.hasValue ? snapshot.value.data?.state : undefined);
    });

    subscriptions.push(stop);
    const assertSuccessor = async () => {
      expect(nextLifetime.isCurrent()).toBe(true);
      expect(next.source).toBe(current);
      expect(committed(current)).toStrictEqual(base);
      expect(cache.readQuery({ query, variables, optimistic: true })?.state).toStrictEqual(
        prediction,
      );
      expect(cache.readQuery({ query, variables, optimistic: false })?.state).toStrictEqual(base);
      expect(current.value.get()?.data?.state).toStrictEqual(prediction);
      expect(next.value()?.data?.state).toStrictEqual(prediction);
      expect((await bounded(next.ready, "reset: predicted base"))?.data?.state).toStrictEqual(base);
    };

    // Disposing this root joins the old Watch's processed result. The
    // successor uses its own root in the same application and partition.
    let disposed = false;
    const closing = firstRoot.application.dispose().then(() => {
      disposed = true;
    });

    joins.push(Promise.allSettled([closing]));
    await bounded(firstRoot.application.settled(), "reset: first root settled");
    await assertSuccessor();
    expect(disposed).toBe(false);
    expect(returned).toBe(false);
    resume.resolve();
    await bounded(closing, "reset: first root disposal");
    expect(returned).toBe(true);
    expect(disposed).toBe(true);
    const status = await readFixtureState(fixture);

    expect(delayed).toBe(1);
    expect(status.gates.find((gate) => gate.id === newInput.id)).toMatchObject({
      started: 1,
      pending: true,
      completed: 0,
    });
    await assertSuccessor();
    expect(commits.length).toBeGreaterThan(0);

    for (const value of commits) expect(value).toStrictEqual(base);

    newAbort.abort(new DOMException("Discard only the successor", "AbortError"));
    const [actual, result, carrier, cleanup] = await bounded(
      discarded,
      "reset: discarded outcomes",
    );

    expect(actual.status).toBe("rejected");
    expect(result.status).toBe("rejected");
    expect(carrier.status).toBe("rejected");
    expect(cleanup.status).toBe("fulfilled");
    await waitForGate(fixture, newInput.id, "aborted");
    await controlRequest(fixture, "release?gate=" + newInput.id, "POST");
    await waitForGate(fixture, newInput.id, "lateCompletion");
    expect(cache.readQuery({ query, variables, optimistic: true })?.state).toStrictEqual(base);
    expect(committed(current)).toStrictEqual(base);
    expect(current.value.get()?.data?.state).toStrictEqual(base);
    expect(next.value()?.data?.state).toStrictEqual(base);
    expect((await bounded(next.ready, "reset: restored base"))?.data?.state).toStrictEqual(base);
    await bounded(nextRoot.application.dispose(), "reset: next root disposal");
  } catch (cause) {
    failures.push(cause);
  }

  if (failures.length) {
    resume.resolve();
    finish.resolve();
    oldAbort.abort();
    newAbort.abort();

    for (const input of [oldInput, newInput]) {
      try {
        const snapshot = await readFixtureState(fixture);

        if (snapshot.gates.some((gate) => gate.id === input.id && gate.pending))
          await controlRequest(fixture, "release?gate=" + input.id, "POST");
      } catch (cause) {
        failures.push(cause);
      }
    }

    try {
      await bounded(Promise.allSettled(joins), "reset: cleanup joins");
    } catch (cause) {
      failures.push(cause);
    }

    if (failures.length === 1) throw failures[0];
    throw new AggregateError(failures, "Reset confirmation and cleanup failed");
  }
});

test("registered native optimism preserves actual lifecycle outcomes across scope changes", async () => {
  const fixture = await startFixture();

  for (const invalidation of [
    "park",
    "reset",
    "dispose",
    "context",
    "watch-failure",
    "occupied-layer",
    "reused-layer",
    "skipped-layer",
    "resumed-park",
    "callback-commit",
    "callback-prediction",
    "local-commit",
    "copied-commit",
    "validation-commit",
  ] as const) {
    const validating = invalidation === "validation-commit";
    const copy = invalidation === "copied-commit" || validating;
    const predicted = invalidation === "callback-prediction";
    const override = invalidation === "callback-commit" || predicted;
    const localCommit = invalidation === "local-commit" || copy || override;
    const layerIds: string[] = [];

    class RecordingCache extends GraphQLNativeOptimismCache {
      override recordOptimisticTransaction(
        update: Parameters<GraphQLNativeOptimismCache["recordOptimisticTransaction"]>[0],
        id: string,
      ): void {
        layerIds.push(id);

        if (invalidation === "occupied-layer") {
          // Occupy the actual ID Apollo selected, independent of its internal counter.
          this.batch({
            optimistic: id,
            update(target) {
              target.writeQuery({
                query: serverStateDocument,
                variables: {},
                data: { state: { revision: 98, writes: ["application"] } },
              });
            },
          });
        }

        super.recordOptimisticTransaction(update, id);
      }
    }

    const cache =
      invalidation === "watch-failure" ||
      invalidation === "occupied-layer" ||
      invalidation === "reused-layer" ||
      predicted
        ? new RecordingCache()
        : new GraphQLNativeOptimismCache();
    const client = createGraphQLClient({
      link: new HttpLink({ uri: fixture.graphqlUrl }),
      nativeCache: { cache },
    });

    clients.push(client);
    const actualClient = new ApolloClient({
      cache,
      link: new HttpLink({ uri: fixture.graphqlUrl }),
      queryDeduplication: false,
    });

    clients.push(actualClient);

    const key = "q226-inactive-" + invalidation;
    const checking = Promise.withResolvers<void>();
    const releaseValidation = Promise.withResolvers<void>();
    let heldValidation = false;
    const validationInputs: ServerStateData["state"][] = [];
    const output: StandardSchemaV1<
      GraphQLResult<ServerStateData>,
      GraphQLResult<ServerStateData>
    > = {
      "~standard": {
        version: 1,
        vendor: "graphql-watch",
        validate(input) {
          const value = input as GraphQLResult<ServerStateData>;

          if (value.data?.state) validationInputs.push(value.data.state);

          if (!heldValidation && value.data?.state.revision === -4) {
            heldValidation = true;
            checking.resolve();

            return releaseValidation.promise.then(() => ({ value }));
          }

          return { value };
        },
      },
    };
    const state = client.query({
      name: "graphql.native-optimism.inactive-state-" + invalidation,
      document: serverStateDocument,
      ...(validating ? { validation: { output } } : {}),
      key: () => key,
    });
    const queryGate =
      copy || override ? "confirm-full-query-" + invalidation : "confirm-full-query";
    const variables: ServerStateVariables = localCommit
      ? { gateId: queryGate, holdGate: true }
      : {};
    const select = (_input: WriteAtGateVariables): ServerStateVariables => variables;
    const source = client.mutation({
      name: "graphql.native-optimism.inactive-write-" + invalidation,
      document: writeAtGateDocument,
      errorPolicy: "none",
      affects: [affects(state, { select, on: "revalidate" })],
    });
    const updates: Array<{
      target: ApolloCache;
      result: ServerStateData["state"];
      write: {
        query: typeof serverStateDocument;
        variables: ServerStateVariables;
        data: ServerStateData;
      };
    }> = [];
    const actualUpdate: NonNullable<
      ApolloClient.MutateOptions<WriteAtGateData, WriteAtGateVariables>["update"]
    > = (target, result) => {
      const actualState = result.data?.writeAtGate;

      if (actualState === undefined) return;

      if (invalidation === "skipped-layer" && actualState.revision === -7) {
        const before = target.readQuery({
          query: serverStateDocument,
          variables,
          optimistic: true,
        });

        if (!before) throw new Error("The earlier callback lost its Query");

        target.writeQuery({
          query: serverStateDocument,
          variables,
          data: {
            state: {
              revision: before.state.revision + 1,
              writes: [...before.state.writes, ...actualState.writes],
            },
          },
        });

        return;
      }

      if (predicted && actualState.revision === -3) {
        target.writeQuery({
          query: serverStateDocument,
          variables,
          data: { state: actualState, gate: "prediction" },
        });

        return;
      }

      // Only the callback can change the sibling field here. The mutation returns state alone.
      const data: ServerStateData = { state: actualState };
      const write = {
        query: serverStateDocument,
        variables: copy || override ? variables : {},
        data,
      };

      if (copy) {
        const current = target.readQuery({
          query: serverStateDocument,
          variables,
          optimistic: false,
        });

        if (!current?.gate) throw new Error("The Apollo callback needs the original cached gate");

        write.data = { ...current, state: actualState };
      } else if (override) {
        write.data = {
          state: { ...actualState, revision: -2 },
          gate: "callback-only",
        };
      }

      if (localCommit) updates.push({ target, result: actualState, write });

      target.writeQuery(write);
    };
    const confirming = Promise.withResolvers<void>();
    const allowCompletion = Promise.withResolvers<void>();
    let selectedQuery: object | undefined;
    const driver =
      invalidation === "reused-layer"
        ? createGraphQLNativeOptimismDirectCacheDriver({
            source,
            cache,
            client: actualClient,
            options: { update: actualUpdate },
            optimistic(target, input) {
              target.writeQuery({
                query: serverStateDocument,
                variables: {},
                data: { state: { revision: 99, writes: [input.id] } },
              });
            },
          })
        : createGraphQLNativeOptimismApolloDriver({
            source,
            cache,
            client: actualClient,
            options: {
              update: actualUpdate,
              ...(override
                ? {
                    onQueryUpdated(query: object) {
                      if (query !== selectedQuery) return false;

                      if (predicted)
                        expect(() => cache.restore(cache.extract(false))).toThrow(
                          "Cannot replace the cache during a cache transaction",
                        );

                      confirming.resolve();
                      return allowCompletion.promise;
                    },
                  }
                : {}),
              ...(invalidation === "skipped-layer"
                ? {
                    optimisticResponse(
                      input: WriteAtGateVariables,
                      { IGNORE }: { IGNORE: IgnoreModifier },
                    ) {
                      return input.id === "pending-before-skip"
                        ? { writeAtGate: { revision: -7, writes: [input.id] } }
                        : IGNORE;
                    },
                  }
                : {}),
              ...(predicted
                ? { optimisticResponse: { writeAtGate: { revision: -3, writes: ["prediction"] } } }
                : {}),
              ...(invalidation === "watch-failure" || invalidation === "occupied-layer"
                ? { optimisticResponse: { writeAtGate: { revision: 99, writes: ["unconfirmed"] } } }
                : {}),
            },
          });
    const writer = createGraphQLNativeOptimismWriter({
      cache,
      source,
      effect: { query: state, select },
      name: "graphql.native-optimism.inactive-writer-" + invalidation,
      driver,
    });
    const contract = defineContract({
      namespace: "graphql-native-optimism-inactive-" + invalidation,
      operations: { state, source, carrier: writer.definition },
    });
    const graph = createGraphQLNativeOptimismGraph({ contract });

    graphs.add(graph);
    const binding: {
      view?: ReturnType<ImportedApi<typeof contract>["state"]>;
      cohort?: ReturnType<typeof createPassiveQueryObservationCohort>;
    } = {};
    const mounted = mountQueryOwners([
      (consumer) => {
        const api = bindOwner(consumer, graph, contract);

        if (invalidation !== "resumed-park") {
          binding.view = api.state(variables);
          return;
        }

        binding.cohort = createPassiveQueryObservationCohort(consumer);
        binding.view = prepareResumeQuery(
          consumer,
          Object.freeze({ kind: "query", id: "graphql/state" }),
          () => api.state({}),
          binding.cohort,
        );
      },
    ]);
    const owner = mounted.owners[0];
    const stateView = binding.view;

    if (!owner || !stateView)
      throw new Error("Expected the inactive control to bind a real mounted owner");

    if (binding.cohort) {
      const cohort = binding.cohort;
      const server = createGraphQLNativeOptimismGraph({ contract });
      const codec: RequiredTransferCodec = {
        encodeValue: (value) => JSON.stringify(value),
        decodeValue: (value) => JSON.parse(String(value)),
        encodeFailure() {
          throw new Error("Unexpected Query capture failure");
        },
        decodeFailure() {
          throw new Error("Unexpected Query adoption failure");
        },
      };

      try {
        const seed = server.api.state({});

        await seed.ready;
        expect(seed.status.get()).toBe("ready");
        const capture = prepareRequiredTransferCapture({
          graphs: [server],
          roots: [{ source: seed.status, construction: captureReactiveConstruction(seed.status) }],
          codec,
        });
        const sender = capture.seal();

        if (!sender) {
          capture.discard();
          throw new Error("Could not seal the original GraphQL Query");
        }

        sender.publish();
        sender.notifications.deliver();
        const source = prepareQueryResumeSource(owner, stateView);

        if (!source?.preparationDelivered) throw new Error("Missing passive Query delivery");
        await source.preparationDelivered;
        const prepared = source.snapshot();
        const passive = prepared.passivePreparation;

        if (!prepared.primaryWatch || !passive?.activate)
          throw new Error("Missing the registered passive Watch");

        const claim = passive.prepareSourceClaim("raw");
        const outcome = prepareAdoptedQueryOutcome(owner, stateView, {
          phase: "acquired",
          hasFailure: false,
        });
        const publication = composePassiveQueryObservationPublication(cohort);

        expect(capture.image.callers).toHaveLength(1);
        expect(capture.image.stores[0]?.hasValue).toBe(true);
        const adoption = prepareRequiredTransferAdoption(capture.image, {
          graphs: [graph],
          sources: capture.image.callers.map(({ slot }) => ({ slot, claim })),
          reactive: [],
          mappedStateWrites: [],
          codec,
        });

        try {
          passive.recheck();
          outcome.recheck();
          publication.recheck();
          const receiver = adoption.seal();

          if (!receiver) throw new Error("Could not seal the resumed GraphQL Query");
          const deliver = bindRawWatchNotificationDelivery(cohort, receiver.notifications);

          receiver.publish();
          publication.publish();
          passive.publish();
          outcome.publish();
          deliver();
          passive.activate();
          await Promise.all([adoption.retired, passive.retired]);
          expect(Object.is(stateView.source, claim.store)).toBe(true);
          expect(stateView.source?.value.get()).toEqual(seed.value.get());
        } finally {
          adoption.discard();
        }
      } finally {
        discardPassiveQueryObservationCohort(cohort);
        await server.retire();
      }
    }

    if (localCommit) {
      await waitForGate(fixture, queryGate, "started");

      await controlRequest(fixture, "release?gate=" + queryGate, "POST");
    }

    await stateView.ready;
    const enrolledSource = stateView.source;

    if (enrolledSource === undefined) throw new Error("The inactive control has no Query source");
    const rawStore = graph.api.state(variables);

    await Promise.all([rawStore.ready, stateView.ready]);

    if (invalidation === "resumed-park") {
      expect(enrolledSource.value).not.toBe(rawStore.value);
      expect(queryStoreLifetime(enrolledSource).isCurrent()).toBe(true);
      expect(enrolledSource.value.get()).toEqual(rawStore.value.get());
    } else expect(enrolledSource.value).toBe(rawStore.value);

    const rawInitial = rawStore.value.get()?.data?.state;

    if (rawInitial === undefined)
      throw new Error("The invalidation control has no actual raw seed");

    cache.writeQuery({
      query: serverStateDocument,
      variables,
      data: localCommit ? rawStore.value.get()!.data! : { state: rawInitial },
    });
    const enrollment = await enrollGraphQLNativeOptimismQuery(
      graph,
      owner,
      contract,
      "state",
      cache,
      enrolledSource,
    );
    const registered = writer.register(
      graph,
      owner,
      contract,
      { source: "source", carrier: "carrier", query: "state" },
      enrollment,
    );
    const operationId = "inactive-" + invalidation;

    if (localCommit) {
      const initial = "released:" + queryGate;

      expect(rawStore.value.get()?.data?.gate).toBe(initial);

      const committed: ServerStateData[] = [];
      const cacheBases: Array<{
        data: ServerStateData;
        update: (typeof updates)[number] | undefined;
      }> = [];
      const stops: Array<() => void> = [];
      const controller = new AbortController();
      let operation: Awaited<ReturnType<typeof registered.prepare>>["operation"] | undefined;
      const failures: unknown[] = [];

      try {
        if (override) {
          // Apollo waits for onQueryUpdated before settling the original mutation.
          const query = actualClient.watchQuery({
            query: serverStateDocument,
            variables,
            fetchPolicy: "cache-first",
          });
          const subscribed = Promise.withResolvers<void>();

          selectedQuery = query;
          const subscription = query.subscribe({
            next(value) {
              if (value.data?.gate === initial) subscribed.resolve();
            },
            error: subscribed.reject,
          });

          stops.push(() => subscription.unsubscribe());
          await bounded(subscribed.promise, `${invalidation}: watchQuery`);
        }

        stops.push(
          observeQueryCommits(rawStore, (snapshot) => {
            if (snapshot.hasValue && snapshot.value.data) committed.push(snapshot.value.data);
          }),
        );
        stops.push(
          cache.watch<ServerStateData, ServerStateVariables>({
            query: serverStateDocument,
            variables,
            optimistic: false,
            immediate: false,
            callback(diff) {
              if (!diff.complete) return;
              cacheBases.push({ data: diff.result, update: updates.at(-1) });

              if (validating && diff.result.state.revision === -4 && !updates.length) {
                expect(rawStore.value.get()?.data).toStrictEqual(diff.result);
                expect(stateView.status()).toBe("validating");
                expect(stateView.value()).toBeUndefined();
              }
            },
          }),
        );

        const waiting = { revision: -4, writes: ["before-admission"] };

        if (validating) {
          // Start checking a cache change before the shared mutation joins.
          committed.length = 0;
          cache.writeQuery({
            query: serverStateDocument,
            variables,
            data: { state: waiting, gate: initial },
          });

          try {
            await bounded(checking.promise, `${invalidation}: output validation`);
          } catch (cause) {
            if (cause instanceof Error) {
              Object.assign(cause, {
                validationInputs,
                cacheBase: cacheBases.at(-1)?.data.state,
                committedState: committed.at(-1)?.state,
                visibleState: rawStore.value.get()?.data?.state,
              });
            }

            throw cause;
          }

          expect(cacheBases.at(-1)?.data).toMatchObject({ state: waiting, gate: initial });
          expect(committed).toHaveLength(1);
          expect(committed.at(-1)).toMatchObject({ state: waiting, gate: initial });
          expect(stateView.status()).toBe("validating");
          expect(stateView.value()).toBeUndefined();
        }

        const prepared = await registered.prepare(
          { id: operationId },
          { abortSignal: controller.signal },
        );

        operation = prepared.operation;
        const execution = prepared.start();
        const completion = Promise.allSettled([
          execution.actual,
          execution.result,
          execution.raw,
          execution.retirement,
        ] as const);

        if (!execution.actual || !execution.retirement)
          throw new Error("The confirmation control needs a real Apollo mutation and cleanup");

        let retired = false;
        let settled = false;

        if (override) {
          const markRetired = () => {
            retired = true;
          };
          const markSettled = () => {
            settled = true;
          };

          void execution.retirement.then(markRetired, markRetired);
          void execution.actual.then(markSettled, markSettled);
        }

        const held = await waitForGate(fixture, operationId, "started");

        expect(held.started).toBe(1);

        rawStore.update((current) => {
          if (!current?.data?.state) throw new Error("The enrolled Query lost its committed state");

          return {
            ...current,
            data: {
              ...current.data,
              state: { ...current.data.state, revision: -1 },
              gate: "local-only",
            },
          };
        });

        expect(committed.at(-1)).toMatchObject({ state: { revision: -1 }, gate: "local-only" });
        expect(stateView.value()?.data).toMatchObject(
          predicted
            ? { state: { revision: -3 }, gate: "prediction" }
            : { state: { revision: -1 }, gate: "local-only" },
        );
        expect(
          cache.readQuery({ query: serverStateDocument, variables, optimistic: false }),
        ).toMatchObject({ state: validating ? waiting : rawInitial, gate: initial });

        if (validating) {
          releaseValidation.resolve();

          await bounded(
            observed(
              () => stateView.value()?.data?.state.writes,
              (writes) => writes?.[0] === "before-admission",
            ),
            `${invalidation}: before admission`,
          );
          expect(committed.at(-1)).toMatchObject({
            state: { revision: -1, writes: ["before-admission"] },
            gate: "local-only",
          });

          // The later application Watch admitted the provider base before its
          // own check. That check cannot undo the subsequent local revision.
          expect(committed.filter((data) => data.state.revision === -4)).toHaveLength(1);
          expect(committed[0]).toMatchObject({ state: waiting, gate: initial });
        }

        await controlRequest(fixture, "release?gate=" + operationId, "POST");

        if (override) {
          await bounded(confirming.promise, `${invalidation}: onQueryUpdated`);
          await bounded(
            observed(
              () => stateView.value()?.data?.gate,
              (gate) => gate === "callback-only",
            ),
            `${invalidation}: callback value`,
          );
          expect(committed.at(-1)).toMatchObject({
            state: { revision: -2 },
            gate: "callback-only",
          });
          expect(settled).toBe(false);
          expect(retired).toBe(false);

          rawStore.update((current) => {
            if (!current?.data) throw new Error("The confirmed Query must still be present");

            return { ...current, data: { ...current.data, gate: "after-confirmation" } };
          });

          expect(committed.at(-1)?.gate).toBe("after-confirmation");
          await bounded(
            observed(
              () => stateView.value()?.data?.gate,
              (gate) => gate === "after-confirmation",
            ),
            `${invalidation}: updated value`,
          );
          expect(
            cache.readQuery({ query: serverStateDocument, variables, optimistic: false })?.gate,
          ).toBe("callback-only");
          expect(settled).toBe(false);
          expect(retired).toBe(false);
          const watch = prepareQueryResumeSource(owner, stateView)?.snapshot().primaryWatch;

          if (!watch) throw new Error("The edited Query has no transfer check");

          expect(() => watch.prepareTransferCheck()).toThrow(
            "The observed Query has unresolved or changed mutation work",
          );

          if (predicted) {
            const [id] = layerIds;

            if (!id) throw new Error("The client supplied no layer name");

            let reused = false;

            expect(() =>
              cache.recordOptimisticTransaction(() => {
                reused = true;
              }, id),
            ).toThrow("The Apollo layer must have a unique identity");
            expect(reused).toBe(false);
          }

          allowCompletion.resolve();
        }

        // The mutation supplies state only. The complete Query is still held by the server.
        const refresh = await waitForGate(fixture, queryGate, "started", 2);

        expect(refresh).toMatchObject({ started: 2, completed: 1, pending: true });

        const actual = await bounded(execution.actual, `${invalidation}: actual mutation`);
        const confirmed = actual?.data?.writeAtGate;

        if (!confirmed) throw new Error("The mutation supplied no confirmed state");

        expect(confirmed.writes).toContain(operationId);
        expect(updates).toHaveLength(1);

        const [confirmedUpdate] = updates;

        expect(confirmedUpdate!.target).toBe(cache);
        expect(confirmedUpdate!.result).toEqual(confirmed);
        expect(confirmedUpdate!.write.query).toBe(serverStateDocument);
        expect(confirmedUpdate!.write.variables).toStrictEqual(copy || override ? variables : {});

        const expectedState = override ? { ...confirmed, revision: -2 } : confirmed;
        const apolloGate = override ? "callback-only" : initial;
        const localGate = override ? "after-confirmation" : "local-only";

        expect(confirmed.revision).not.toBe(-2);
        expect(confirmedUpdate!.write.data.state).toEqual(expectedState);

        if (!override) expect(confirmedUpdate!.write.data.state).toBe(confirmedUpdate!.result);

        expect(Object.hasOwn(confirmedUpdate!.write.data, "gate")).toBe(copy || override);

        if (copy || override) expect(confirmedUpdate!.write.data.gate).toBe(apolloGate);

        expect(cacheBases.at(-1)?.update).toBe(confirmedUpdate);
        expect(cacheBases.at(-1)?.data).toMatchObject({ state: expectedState, gate: apolloGate });
        expect(
          cache.readQuery({ query: serverStateDocument, variables, optimistic: false }),
        ).toMatchObject({
          state: expectedState,
          gate: apolloGate,
        });
        expect(committed.at(-1)).toMatchObject({ state: expectedState, gate: localGate });
        expect(stateView.value()?.data).toMatchObject({ state: expectedState, gate: localGate });

        // The full response now explicitly supplies gate as well as state.
        await controlRequest(fixture, "release?gate=" + queryGate, "POST");

        const outcomes = await bounded(completion, `${invalidation}: completion`);

        for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;

        expect(execution.retirementFailure).toBeUndefined();
        expect(updates).toHaveLength(1);
        expect(queryStoreLifetime(rawStore).isCurrent()).toBe(true);
        expect(stateView.source?.value).toBe(rawStore.value);
        expect(
          (await bounded(stateView.ready, `${invalidation}: state ready`))?.data,
        ).toMatchObject({
          state: confirmed,
          gate: initial,
        });
        expect(committed.at(-1)).toMatchObject({ state: confirmed, gate: initial });

        if (predicted) {
          const [id] = layerIds;

          if (!id) throw new Error("The completed mutation lost its layer name");

          let reused = false;

          cache.recordOptimisticTransaction(() => {
            reused = true;
          }, id);
          expect(reused).toBe(true);
          cache.removeOptimistic(id);
        }

        if (invalidation === "copied-commit") {
          // The writer has retired. An ordinary explicit cache write takes effect in full.
          rawStore.update((current) => {
            if (!current?.data) throw new Error("The refreshed Query is absent");

            return { ...current, data: { ...current.data, gate: "after-retirement" } };
          });

          expect(stateView.value()?.data?.gate).toBe("after-retirement");

          const ordinary = { ...confirmed, revision: -5 };

          cache.writeQuery({
            query: serverStateDocument,
            variables,
            data: { state: ordinary, gate: initial },
          });

          await bounded(
            observed(
              () => stateView.value()?.data?.state.revision,
              (revision) => revision === -5,
            ),
            `${invalidation}: ordinary edit`,
          );
          expect(cacheBases.at(-1)?.data).toMatchObject({ state: ordinary, gate: initial });
          expect(committed.at(-1)).toMatchObject({ state: ordinary, gate: initial });
          expect(stateView.value()?.data?.gate).toBe(initial);
        }

        const stateAfter = await readFixtureState(fixture);

        for (const [id, count] of [
          [operationId, 1],
          [queryGate, 2],
        ] as const)
          expect(stateAfter.gates.find((gate) => gate.id === id)).toMatchObject({
            started: count,
            completed: count,
            pending: false,
          });
      } catch (cause) {
        failures.push(cause);
      }

      allowCompletion.resolve();
      releaseValidation.resolve();

      for (const stop of stops.reverse()) {
        try {
          stop();
        } catch (cause) {
          failures.push(cause);
        }
      }

      if (failures.length) {
        controller.abort();

        try {
          const current = await readFixtureState(fixture);

          for (const gate of current.gates)
            if (gate.pending && (gate.id === operationId || gate.id === queryGate))
              await controlRequest(fixture, "release?gate=" + gate.id, "POST");
        } catch (cause) {
          failures.push(cause);
        }

        try {
          if (operation)
            await bounded(
              Promise.allSettled([
                operation.actual,
                operation.result,
                operation.raw,
                operation.retirement,
              ]),
              `${invalidation}: cleanup outcomes`,
            );
        } catch (cause) {
          failures.push(cause);
        }

        if (failures.length === 1) throw failures[0];

        throw new AggregateError(failures, "Concurrent confirmation and cleanup failed");
      }

      continue;
    }

    if (invalidation === "skipped-layer") {
      const earlier = "pending-before-skip";
      const abortEarlier = new AbortController();
      const abortLater = new AbortController();
      const visible = () =>
        cache.readQuery({ query: serverStateDocument, variables, optimistic: true })?.state;
      const failures: unknown[] = [];
      const issued: Array<Awaited<ReturnType<typeof registered.prepare>>["operation"]> = [];

      try {
        const pendingEdit = await registered.prepare(
          { id: earlier },
          { abortSignal: abortEarlier.signal },
        );

        issued.push(pendingEdit.operation);

        const first = pendingEdit.start();
        const pending = Promise.allSettled([
          first.actual,
          first.result,
          first.raw,
          first.retirement,
        ] as const);

        if (!first.actual || !first.retirement) throw new Error("Missing the pending operation");

        await waitForGate(fixture, earlier, "started");
        expect(visible()?.writes).toEqual([...rawInitial.writes, earlier]);

        const confirmingEdit = await registered.prepare(
          { id: operationId },
          { abortSignal: abortLater.signal },
        );

        issued.push(confirmingEdit.operation);

        const second = confirmingEdit.start();
        const completion = Promise.allSettled([
          second.actual,
          second.result,
          second.raw,
          second.retirement,
        ] as const);

        if (!second.actual || !second.retirement)
          throw new Error("Missing the confirming operation");

        await waitForGate(fixture, operationId, "started");
        expect(visible()?.writes).toEqual([...rawInitial.writes, earlier]);

        await controlRequest(fixture, "release?gate=" + operationId, "POST");
        const outcomes = await bounded(completion, `${invalidation}: later completion`);

        for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;

        const confirmed = (await second.actual).data?.writeAtGate;

        if (!confirmed) throw new Error("The second operation supplied no state");

        expect(confirmed.writes).toEqual([...rawInitial.writes, operationId]);
        expect(
          cache.readQuery({ query: serverStateDocument, variables, optimistic: false })?.state,
        ).toEqual(confirmed);
        expect(visible()?.writes).toEqual([...confirmed.writes, earlier]);
        expect(stateView.value()?.data?.state.writes).toEqual([...confirmed.writes, earlier]);

        abortEarlier.abort(new DOMException("Cancel the earlier edit", "AbortError"));
        const [actual, result, raw, retired] = await bounded(
          pending,
          `${invalidation}: earlier retirement`,
        );

        if (actual.status !== "rejected" || result.status !== "rejected")
          throw new Error("The earlier operation did not cancel");

        expect(result.reason).toBe(actual.reason);
        expect(raw.status).toBe("rejected");
        expect(retired.status).toBe("fulfilled");
        expect(visible()).toEqual(confirmed);
        expect(stateView.value()?.data?.state).toEqual(confirmed);
      } catch (cause) {
        failures.push(cause);
      }

      if (failures.length) {
        abortEarlier.abort();
        abortLater.abort();

        const join = Promise.allSettled(
          issued.flatMap((entry) => [entry.actual, entry.result, entry.raw, entry.retirement]),
        );

        try {
          const current = await readFixtureState(fixture);

          for (const gate of current.gates) {
            if (!gate.pending || (gate.id !== earlier && gate.id !== operationId)) continue;

            try {
              await controlRequest(fixture, "release?gate=" + gate.id, "POST");
            } catch (cause) {
              failures.push(cause);
            }
          }
        } catch (cause) {
          failures.push(cause);
        }

        try {
          await bounded(join, `${invalidation}: cleanup join`);
        } catch (cause) {
          failures.push(cause);
        }

        if (failures.length === 1) throw failures[0];

        throw new AggregateError(failures, "Skipped prediction and cleanup failed");
      }

      continue;
    }

    if (invalidation === "reused-layer") {
      const watch = prepareQueryResumeSource(owner, stateView)?.snapshot().primaryWatch;

      if (!watch) throw new Error("The mounted Query has no transfer check");

      const visible = () =>
        cache.readQuery({ query: serverStateDocument, variables: {}, optimistic: true })?.state;
      const base = () =>
        cache.readQuery({ query: serverStateDocument, variables: {}, optimistic: false })?.state;

      for (const mode of ["success", "fail", "reset", "restore"] as const) {
        const outcome = mode === "fail" ? "fail" : "success";
        const gate = operationId + "-" + mode;
        const index = layerIds.length;
        const priorBase = base();
        const controller = new AbortController();
        const prepared = await registered.prepare({ id: gate }, { abortSignal: controller.signal });
        const started = prepared.operation;
        const failures: unknown[] = [];

        try {
          const execution = prepared.start();

          if (!started.raw) throw new Error("The writer did not retain its issued raw promise");

          expect(execution.raw).toBe(started.raw);
          expect(execution.actual).toBe(started.actual);
          expect(execution.result).toBe(started.result);
          expect(execution.retirement).toBe(started.retirement);
        } catch (cause) {
          failures.push(cause);
          controller.abort(cause);
        }

        // The carrier can throw from start after issuing some of the original handles.
        const completed = Promise.allSettled([
          started.actual,
          started.result,
          started.raw,
          started.retirement,
        ] as const);
        const replacement = { revision: 100, writes: ["later-" + gate] };

        try {
          if (!started.actual || !started.raw || !started.retirement)
            throw new Error("The direct writer lost an execution or retirement promise");

          const activity = await waitForGate(fixture, gate, "started");
          const id = layerIds[index];

          if (!id || layerIds.length !== index + 1)
            throw new Error("Expected one original direct-cache transaction");

          expect(activity.started).toBe(1);
          expect(visible()).toEqual({ revision: 99, writes: [gate] });
          let ran = false;

          expect(() =>
            cache.recordOptimisticTransaction(() => {
              ran = true;
            }, id),
          ).toThrow("The Apollo layer must have a unique identity");
          expect(ran).toBe(false);
          expect(visible()).toEqual({ revision: 99, writes: [gate] });

          if (mode === "reset") await cache.reset();
          else if (mode === "restore") cache.restore(cache.extract(false));
          else cache.removeOptimistic(id);

          const remaining = mode === "reset" ? undefined : priorBase;

          expect(visible()).toEqual(remaining);
          cache.recordOptimisticTransaction((target) => {
            target.writeQuery({
              query: serverStateDocument,
              variables: {},
              data: { state: replacement },
            });
          }, id);
          expect(visible()).toEqual(replacement);
          expect(base()).toEqual(remaining);
          expect(() => watch.prepareTransferCheck()).toThrow(
            "The observed Query has unresolved or changed mutation work",
          );
        } catch (cause) {
          failures.push(cause);
        }

        try {
          await controlRequest(fixture, "release?gate=" + gate + "&outcome=" + outcome, "POST");
        } catch (cause) {
          failures.push(cause);
          controller.abort(cause);
        }

        let timer: ReturnType<typeof setTimeout> | undefined;

        try {
          const [actual, result, raw, cleanup] = await Promise.race([
            completed,
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () =>
                  reject(new Error(`${invalidation}/${mode}: direct writer retirement timed out`)),
                5_000,
              );
            }),
          ]);
          const expected = outcome === "success" ? "fulfilled" : "rejected";

          expect(actual.status).toBe(expected);
          expect(result.status).toBe(expected);
          expect(raw.status).toBe(expected);
          expect(cleanup.status).toBe("fulfilled");
          expect(started.retirementFailure).toBeUndefined();
          expect(visible()).toEqual(replacement);

          if (actual.status === "fulfilled") {
            expect(actual.value?.data?.writeAtGate?.writes).toContain(gate);
            expect(base()).toEqual(actual.value?.data?.writeAtGate);
          } else {
            if (result.status !== "rejected") throw new Error("A failed mutation resolved");

            expect(result.reason).toBe(actual.reason);
            expect(base()).toEqual(priorBase);
          }
        } catch (cause) {
          failures.push(cause);
          controller.abort(cause);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }

        try {
          const id = layerIds[index];

          if (id) cache.removeOptimistic(id);

          expect(visible()).toEqual(base());
        } catch (cause) {
          failures.push(cause);
        }

        if (failures.length === 1) throw failures[0];

        if (failures.length)
          throw new AggregateError(failures, "Direct-cache layer reuse and cleanup failed");
      }

      continue;
    }

    if (invalidation === "occupied-layer") {
      const watch = prepareQueryResumeSource(owner, stateView)?.snapshot().primaryWatch;

      if (!watch) throw new Error("The mounted Query has no transfer check");

      const before = watch.prepareTransferCheck();
      const pending = "The observed Query has unresolved or changed mutation work";

      try {
        const started = (await registered.prepare({ id: operationId })).start();

        if (!started.actual || !started.retirement)
          throw new Error("Missing the refused Apollo mutation or its cleanup");

        const completion = Promise.allSettled([
          started.actual,
          started.result,
          started.raw,
          started.retirement,
        ]);

        expect(() => watch.prepareTransferCheck()).toThrow(pending);
        const outcomes = await completion;
        const cause = started.retirementFailure?.cause;

        expect(cause).toBeInstanceOf(TypeError);
        expect(cause).toHaveProperty("message", "The Apollo layer must have a unique identity");

        for (const outcome of outcomes) {
          if (outcome.status !== "rejected") throw new Error("Expected an Apollo ID collision");

          expect(outcome.reason).toBe(cause);
        }

        expect(layerIds).toHaveLength(1);
        expect((await readFixtureState(fixture)).gates.map(({ id }) => id)).not.toContain(
          operationId,
        );
        expect(
          cache.readQuery({ query: serverStateDocument, variables: {}, optimistic: true })?.state
            .writes,
        ).toEqual(["application"]);
        expect(
          cache.readQuery({ query: serverStateDocument, variables: {}, optimistic: false })?.state
            .writes,
        ).toEqual(rawInitial.writes);
        expect(before).toThrow(pending);
        watch.recheck();
        watch.prepareTransferCheck()();
      } finally {
        for (const id of layerIds) cache.removeOptimistic(id);
      }

      continue;
    }

    if (invalidation === "watch-failure") {
      const watch = prepareQueryResumeSource(owner, stateView)?.snapshot().primaryWatch;

      if (!watch) throw new Error("The mounted Query has no transfer check");

      watch.recheck();
      const before = watch.prepareTransferCheck();
      const cause = new Error("watch failed during optimistic recording");
      let recordingWatchActive = true;
      let removed = false;

      subscriptions.push(() => {
        if (removed) return;

        for (const layer of layerIds) cache.removeOptimistic(layer);
      });

      const stop = cache.watch({
        query: serverStateDocument,
        variables: {},
        optimistic: true,
        immediate: false,
        callback(diff) {
          if (diff.complete && diff.result.state?.writes.includes("unconfirmed")) throw cause;
        },
      });

      try {
        const started = (await registered.prepare({ id: operationId })).start();

        if (!started.actual || !started.retirement)
          throw new Error("Missing the actual mutation or its cleanup");

        const outcomes = await Promise.allSettled([
          started.actual,
          started.result,
          started.raw,
          started.retirement,
        ]);

        for (const outcome of outcomes) {
          if (outcome.status !== "rejected") throw new Error("Expected original watch failure");

          expect(outcome.reason).toBe(cause);
        }

        expect(started.retirementFailure?.cause).toBe(cause);
        expect(
          cache.readQuery({ query: serverStateDocument, variables: {}, optimistic: true })?.state
            .writes,
        ).toEqual(["unconfirmed"]);
        expect(
          cache.readQuery({ query: serverStateDocument, variables: {}, optimistic: false })?.state
            .writes,
        ).toEqual(rawInitial.writes);
        expect((await readFixtureState(fixture)).gates.map(({ id }) => id)).not.toContain(
          operationId,
        );

        const [id] = layerIds;

        if (!id || layerIds.length !== 1) throw new Error("Expected one actual Apollo layer");

        const pending = "The observed Query has unresolved or changed mutation work";

        expect(() => watch.prepareTransferCheck()).toThrow(pending);

        cache.removeOptimistic("other-" + id);
        expect(() => watch.prepareTransferCheck()).toThrow(pending);

        stop();
        recordingWatchActive = false;
        expect(() => watch.prepareTransferCheck()).toThrow(pending);

        cache.batch({
          optimistic: false,
          update(target) {
            target.removeOptimistic(id);
          },
        });

        expect(
          cache.readQuery({ query: serverStateDocument, variables: {}, optimistic: true })?.state
            .writes,
        ).toEqual(["unconfirmed"]);
        expect(() => watch.prepareTransferCheck()).toThrow(pending);

        cache.removeOptimistic(id);
        removed = true;

        expect(
          cache.readQuery({ query: serverStateDocument, variables: {}, optimistic: true })?.state
            .writes,
        ).toEqual(rawInitial.writes);
        expect(before).toThrow(pending);
        watch.recheck();
        const after = watch.prepareTransferCheck();

        after();
        expect(started.retirementFailure?.cause).toBe(cause);
        await expect(started.retirement).rejects.toBe(cause);
        await expect(started.actual).rejects.toBe(cause);
      } finally {
        if (recordingWatchActive) stop();
      }

      continue;
    }

    const prepared = await registered.prepare({ id: operationId });
    const heldId = "held-" + invalidation;
    const heldPrepared = await registered.prepare({ id: heldId });
    const heldExecution = heldPrepared.start();

    if (heldExecution.actual === undefined)
      throw new Error("The held external operation did not retain its actual Promise");

    let actualState: "pending" | "fulfilled" | "rejected" = "pending";
    const readActualState = (): "pending" | "fulfilled" | "rejected" => actualState;

    void heldExecution.actual.then(
      () => {
        actualState = "fulfilled";
      },
      () => {
        actualState = "rejected";
      },
    );
    void heldExecution.result.catch(() => undefined);
    void heldExecution.raw.catch(() => undefined);
    expect("bound" in heldExecution).toBe(false);
    const heldGate = await waitForGate(fixture, heldId, "started");

    expect(heldGate.started).toBe(1);
    expect(readActualState()).toBe("pending");

    if (invalidation === "park" || invalidation === "resumed-park") owner.suspend();
    else if (invalidation === "reset") await graph.reset();
    else if (invalidation === "dispose") owner.dispose();
    else
      await mounted.control.replaceSecurity(mounted.control.generation, { kind: "none" }, () => {});

    expect(() => prepared.start()).toThrow();

    if (invalidation === "reset") {
      await waitForGate(fixture, heldId, "aborted");
      await expect(heldExecution.actual).rejects.toThrow();
      expect(readActualState()).toBe("rejected");
    } else {
      expect(readActualState()).toBe("pending");
    }

    const gateWhileInvalidated = (await readFixtureState(fixture)).gates.find(
      ({ id }) => id === heldId,
    );

    expect(gateWhileInvalidated).toMatchObject({
      started: 1,
      aborted: invalidation === "reset" ? 1 : 0,
      pending: true,
    });
    const gateIds = (await readFixtureState(fixture)).gates.map(({ id }) => id);

    expect(gateIds).not.toContain(operationId);

    await controlRequest(fixture, "release?gate=" + heldId, "POST");
    const completed = await waitForGate(fixture, heldId, "completed");
    const lateCompletion =
      invalidation === "reset" ? await waitForGate(fixture, heldId, "lateCompletion") : undefined;

    expect(completed.completed).toBe(1);

    if (invalidation === "reset") {
      expect(lateCompletion?.lateCompletions).toBe(1);
      expect(readActualState()).toBe("rejected");
    } else {
      const actualResult = await heldExecution.actual;

      expect(readActualState()).toBe("fulfilled");
      expect(actualResult.data?.writeAtGate.writes).toContain(heldId);
    }

    const serverAfterGate = await readFixtureState(fixture);

    expect(serverAfterGate.gates.find(({ id }) => id === heldId)).toMatchObject({
      started: 1,
      aborted: invalidation === "reset" ? 1 : 0,
      completed: 1,
      lateCompletions: invalidation === "reset" ? 1 : 0,
    });
    expect(serverAfterGate.writes).toContain(heldId);
    const cacheResult = cache.readQuery<ServerStateData, ServerStateVariables>({
      query: serverStateDocument,
      variables: {},
    });

    if (invalidation === "reset") expect(cacheResult?.state?.writes).not.toContain(heldId);
    else expect(cacheResult?.state?.writes).toEqual(serverAfterGate.writes);

    const outcomes = await Promise.allSettled([
      heldExecution.actual,
      heldExecution.result,
      heldExecution.raw,
    ]);

    if (heldExecution.retirement === undefined)
      throw new Error("The started operation did not retain retirement");

    await heldExecution.retirement;
    const [actualOutcome, sharedOutcome, rawOutcome] = outcomes;
    const expectedActualOutcome = invalidation === "reset" ? "rejected" : "fulfilled";

    expect(actualOutcome?.status).toBe(expectedActualOutcome);
    expect(sharedOutcome?.status).toBe(expectedActualOutcome);
    expect(rawOutcome?.status).toBe(expectedActualOutcome);
  }
});

test.each([
  "idle",
  "value once",
  "status once",
  "unsubscribed",
  "subscribed",
  "second owner read",
  "second owner subscribed",
  "second owner suspended",
  "second owner resumed",
  "earlier unchanged",
  "later unchanged",
  "earlier Watch",
  "later Watch",
  "earlier hook",
  "later hook",
  "earlier matching Watch",
  "later matching Watch",
  "earlier matching hook",
  "later matching hook",
] as const)("an ordinary cache edit with an output gate: %s", async (mode) => {
  type Data = { state: { __typename: "MutationState"; id: string; revision: number } };
  const document = parse(
    "query OrdinaryAdmission { state { __typename id revision } }",
  ) as TypedDocumentNode<Data, EmptyVariables>;
  const cache = new GraphQLNativeOptimismCache();
  const client = createGraphQLClient({
    link: new ApolloLink(
      () =>
        new Observable((observer) => {
          observer.error(new Error("The admission control escaped the cache"));
        }),
    ),
    nativeCache: { cache, fetchPolicy: "cache-first" },
  });

  clients.push(client);
  const write = (revision: number) =>
    cache.writeQuery({
      query: document,
      data: { state: { __typename: "MutationState", id: "admission", revision } },
    });

  write(2);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const issues = [{ message: "Rejected ordinary base" }];
  let invalidChecks = 0;
  const state = client.query({
    name: "admission.state",
    document,
    key: () => "state",
    validation: {
      output: {
        "~standard": {
          version: 1 as const,
          vendor: "admission",
          validate(input: unknown) {
            const value = input as GraphQLResult<Data>;

            if (value.data?.state.revision !== -4) return { value };
            invalidChecks++;
            started.resolve();
            return release.promise.then(() => ({ issues }));
          },
        },
      },
    },
  });
  const contract = defineContract({ namespace: "admission", operations: { state } });
  const graph = createGraphQLNativeOptimismGraph({ contract });

  graphs.add(graph);

  const early = mode.startsWith("earlier");
  const hook = mode.endsWith("hook");
  const delivered = hook || mode.endsWith("Watch");
  const calls: unknown[] = [];
  const narrow = parse(
    mode.endsWith("unchanged")
      ? "query AdmissionStatic { state { id } }"
      : "query AdmissionBoundary { state { revision } }",
  );
  const events: unknown[] = [];
  let sample: (() => void) | undefined;
  const firstDelivery = (diff: Cache.DiffResult<{ state: { revision?: number } }>) => {
    if (!sample) return;
    events.push(diff.result?.state?.revision);
    if (diff.result?.state?.revision === -4) sample();
  };
  const watch = () =>
    cache.watch<{ state: { revision?: number } }, EmptyVariables>({
      query: mode.includes("matching") ? document : narrow,
      optimistic: false,
      immediate: true,
      callback: firstDelivery,
    });
  let stopCache = early ? watch() : undefined;
  const [first, second] = mountQueryOwners([() => undefined, () => undefined]).owners;

  if (!first || !second) throw new Error("Missing admission Owners");

  const view = bindOwner(first, graph, contract).state({});
  const peer = bindOwner(second, graph, contract).state({});

  await bounded(Promise.all([view.ready, peer.ready]));
  const raw = view.source;

  if (!raw || !peer.source) throw new Error("Missing admission Stores");
  expect(peer.source.value).toBe(raw.value);
  expect(raw.value.get()?.data?.state.revision).toBe(2);
  const commits: number[] = [];
  const stopRaw = observeQueryCommits(raw, (snapshot) => {
    if (snapshot.hasValue && snapshot.value.data) commits.push(snapshot.value.data.state.revision);
  });
  let stop: (() => void) | undefined;

  try {
    if (mode === "value once") expect(view.value()?.data?.state.revision).toBe(2);
    if (mode === "status once") expect(view.status()).toBe("ready");

    if (mode === "subscribed" || mode === "unsubscribed") {
      const visible = computed(view.value);

      stop = subscribe(visible, () => undefined);
      expect(visible.get()?.data?.state.revision).toBe(2);

      if (mode === "unsubscribed") {
        stop();
        stop = undefined;
      }
    }

    if (mode === "second owner subscribed" || mode === "second owner suspended")
      stop = subscribe(computed(peer.value), () => undefined);

    if (mode.startsWith("second owner")) expect(peer.value()?.data?.state.revision).toBe(2);

    if (mode === "second owner suspended" || mode === "second owner resumed") {
      second.suspend();
      if (mode === "second owner resumed") second.resume();
    }

    // Checked subscriptions and unchanged selections alone do not admit an edit.
    // Capture actual application delivery both before and after the base Watch.
    if (mode.startsWith("later")) stopCache = watch();
    const snapshot = () => ({
      base: cache.readQuery({ query: document, optimistic: false })?.state.revision,
      raw: raw.value.get()?.data?.state.revision,
      commits: [...commits],
    });

    sample = () =>
      calls.push({
        base: cache.readQuery({ query: document, optimistic: false })?.state.revision,
        raw: raw.value.get()?.data?.state.revision,
        values: [view.value(), peer.value()],
        statuses: [view.status(), peer.status()],
      });
    commits.length = 0;

    if (hook) {
      cache.batch({
        update: () => write(-4),
        onWatchUpdated(watch, diff) {
          const value = diff.result as { state?: { revision?: number } } | undefined;

          if (value?.state?.revision !== -4) return;
          if (!calls.length) sample?.();
          if (watch.callback === firstDelivery) events.push("hook");
        },
      });
    } else write(-4);

    const returned = snapshot();
    const expectedEvents: unknown[] = [];

    if (hook) expectedEvents.push("hook");
    if (delivered) expectedEvents.push(-4);

    expect(events).toStrictEqual(expectedEvents);
    expect(returned).toStrictEqual(
      delivered ? { base: -4, raw: -4, commits: [-4] } : { base: -4, raw: 2, commits: [] },
    );
    await bounded(started.promise, "ordinary admission");
    const held = snapshot();

    release.resolve();
    expect(held).toStrictEqual(returned);

    if (delivered) {
      const outward = {
        base: -4,
        raw: -4,
        values: [undefined, undefined],
        statuses: ["validating", "validating"],
      };

      expect(calls).toStrictEqual(hook ? [outward, outward] : [outward]);
      await bounded(observed(view.status, (status) => status === "failed"));
      await bounded(observed(peer.status, (status) => status === "failed"));

      for (const checked of [view, peer]) {
        expect(checked.error()).toMatchObject({ name: "OperationValidationError", issues });
        expect(checked.value()).toBeUndefined();
      }

      expect(raw.value.get()?.data?.state.revision).toBe(-4);
      write(3);
      await bounded(observed(view.status, (status) => status === "ready"));
      await bounded(observed(peer.status, (status) => status === "ready"));
      expect(view.value()?.data?.state.revision).toBe(3);
      expect(peer.value()?.data?.state.revision).toBe(3);
      expect(commits).toStrictEqual([-4, 3]);
    } else {
      const issue = await bounded(
        observed(view.observationIssue, (current) => current?.kind === "schema"),
        "ordinary rejection",
      );

      expect(issue).toMatchObject({ kind: "schema", issues });
      expect(snapshot()).toStrictEqual(held);
      expect(view.value()?.data?.state.revision).toBe(2);
      write(3);
      await bounded(observed(view.observationIssue, (current) => current === undefined));
      expect(raw.value.get()?.data?.state.revision).toBe(3);
      expect(view.value()?.data?.state.revision).toBe(3);
      expect(commits).toStrictEqual([3]);
    }

    // The earlier delivery and its completed validation have no authority over
    // another edit. The same schema still answers asynchronously on this turn.
    stopCache?.();
    stopCache = undefined;
    commits.length = 0;

    const previousChecks = invalidChecks;
    const previousEvents = [...events];

    write(-4);
    expect(snapshot()).toStrictEqual({ base: -4, raw: 3, commits: [] });
    const again = await bounded(
      observed(view.observationIssue, (current) => current?.kind === "schema"),
      "ordinary rejection after recovery",
    );

    expect(again).toMatchObject({ kind: "schema", issues });
    expect(invalidChecks).toBeGreaterThan(previousChecks);
    expect(events).toStrictEqual(previousEvents);
    expect(snapshot()).toStrictEqual({ base: -4, raw: 3, commits: [] });
    expect(view.value()?.data?.state.revision).toBe(3);
  } finally {
    release.resolve();
    stop?.();
    stopCache?.();
    stopRaw();
  }
});

test("cache values use retained schemas, shared issues and ordered async validation without borrowing request authority", async () => {
  const fixture = await startFixture();
  const cache = new WatchedCache();
  const client = createGraphQLClient({
    link: new HttpLink({ uri: fixture.graphqlUrl }),
    nativeCache: { cache },
  });

  clients.push(client);
  const document = parse(
    `query CacheEcho($value: String!) { echo(value: $value) }`,
  ) as TypedDocumentNode<EchoData, ValueVariables>;
  const schemaIssues: readonly StandardSchemaV1.Issue[] = [
    { message: "cache echo is invalid", path: ["data", "echo"] },
  ];
  const processingCause = new Error("cache validator threw");
  const slow = Promise.withResolvers<StandardSchemaV1.Result<string | undefined>>();
  const slowStarted = Promise.withResolvers<void>();
  const incomplete = Promise.withResolvers<StandardSchemaV1.Result<string | undefined>>();
  const incompleteStarted = Promise.withResolvers<void>();
  const disposalValidation = Promise.withResolvers<StandardSchemaV1.Result<string | undefined>>();
  const disposalValidationStarted = Promise.withResolvers<void>();
  const keys: string[] = [];
  const diagnostics: unknown[] = [];
  let inputValidations = 0;
  const input: StandardSchemaV1<string, ValueVariables> = {
    "~standard": {
      version: 1,
      vendor: "graphql-cache-test",
      validate(value) {
        inputValidations++;

        return typeof value === "string"
          ? { value: { value: value.trim() } }
          : { issues: [{ message: "expected variables text" }] };
      },
    },
  };
  const output: StandardSchemaV1<GraphQLResult<EchoData>, string | undefined> = {
    "~standard": {
      version: 1,
      vendor: "graphql-cache-test",
      validate(value) {
        const data =
          typeof value === "object" && value !== null ? Reflect.get(value, "data") : undefined;
        const echo =
          typeof data === "object" && data !== null ? Reflect.get(data, "echo") : undefined;

        if (typeof echo !== "string" || echo === "invalid") return { issues: schemaIssues };
        if (echo === "fault") throw processingCause;

        if (echo === "dispose-held") {
          disposalValidationStarted.resolve();

          return disposalValidation.promise;
        }

        if (echo === "slow") {
          slowStarted.resolve();

          return slow.promise;
        }

        if (echo === "incomplete-after") {
          incompleteStarted.resolve();

          return incomplete.promise;
        }

        return { value: echo === "undefined" ? undefined : echo };
      },
    },
  };
  const query = client.query({
    name: "cache.schema",
    document,
    key: ({ value }) => {
      keys.push(value);

      return `cache-schema/${value}` as const;
    },
    validation: { input, output },
    revalidateAfterMs: 60_000,
  });
  const contract = defineContract({ namespace: "graphql-cache-schema", operations: { query } });
  const graph = createGraph({ contract, onUnobservedFault: (cause) => diagnostics.push(cause) });

  graphs.add(graph);
  const mounted = mountQueryOwners([() => undefined, () => undefined]);
  const [firstOwner, secondOwner] = mounted.owners;

  if (!firstOwner || !secondOwner) throw new Error("Expected two mounted schema consumers");

  const first = bindOwner(firstOwner, graph, contract).query(" network ");
  const second = bindOwner(secondOwner, graph, contract).query("network");

  expect(await first.ready).toBe("network");
  expect(await second.ready).toBe("network");
  expect(inputValidations).toBe(2);
  expect(keys.every((key) => key === "network")).toBe(true);

  const source = first.source;
  const secondSource = second.source;
  const keyed = graph.at("cache-schema/network");

  if (!source || !secondSource || !keyed)
    throw new Error("Expected two acquired raw queries and their shared keyed Store");

  expect(source).not.toBe(secondSource);
  expect(Object.is(source.value, keyed.value)).toBe(true);
  expect(Object.is(secondSource.value, keyed.value)).toBe(true);
  expect(await source.ready).toMatchObject({ data: { echo: "network" } });
  expect(await secondSource.ready).toBe(await source.ready);

  const published: Array<string | undefined> = [];
  const rawPublications: unknown[] = [];
  const stopDisplay = subscribe(computed(first.value), (value) => published.push(value));

  firstOwner.onRelease(stopDisplay);
  subscriptions.push(
    stopDisplay,
    subscribe(keyed.value, (value) => rawPublications.push(value)),
  );

  const write = (echo: string): void => {
    cache.writeQuery({ query: document, variables: { value: "network" }, data: { echo } });
  };

  write("valid");
  await observed(first.value, (value) => value === "valid");
  expect(keyed.value.get()).toStrictEqual({ data: { echo: "valid" } });
  expect(second.value()).toBe("valid");
  write("invalid");
  const issue = await observed(first.observationIssue, (value) => value?.kind === "schema");

  expect(second.observationIssue()).toBe(issue);

  if (issue?.kind !== "schema") throw new Error("Expected the native shared schema issue");

  expect(issue.issues).toBe(schemaIssues);
  expect(first.value()).toBe("valid");
  expect(keyed.value.get()).toStrictEqual({ data: { echo: "valid" } });
  expect(rawPublications).not.toContainEqual({ data: { echo: "invalid" } });
  await first.revalidate();
  expect(first.observationIssue()).toBe(issue);
  const originalReport = console.error;
  const applicationDiagnostics: unknown[] = [];
  const reporter = spyOn(console, "error").mockImplementation((...args) => {
    if (args.length === 1 && args[0] === processingCause)
      applicationDiagnostics.push(processingCause);
    else Reflect.apply(originalReport, console, args);
  });

  try {
    write("fault");
    const fault = await observed(first.observationIssue, (value) => value?.kind === "processing");

    if (fault?.kind !== "processing") throw new Error("Expected processing classification");

    expect(fault.cause).toBe(processingCause);
    expect(applicationDiagnostics).toHaveLength(1);
    expect(applicationDiagnostics[0]).toBe(processingCause);
    expect(diagnostics).not.toContain(processingCause);
    expect(rawPublications).not.toContainEqual({ data: { echo: "fault" } });
  } finally {
    reporter.mockRestore();
  }

  write("recovered");
  await observed(first.value, (value) => value === "recovered");
  expect(first.observationIssue()).toBeUndefined();

  write("slow");
  await slowStarted.promise;
  write("newer");
  await observed(first.value, (value) => value === "newer");
  slow.resolve({ value: "obsolete-slow" });
  await readFixtureState(fixture);
  expect(first.value()).toBe("newer");
  expect(published.includes("obsolete-slow")).toBe(false);
  expect(keyed.value.get()).toStrictEqual({ data: { echo: "newer" } });
  expect(rawPublications).not.toContainEqual({ data: { echo: "slow" } });

  write("incomplete-after");
  await incompleteStarted.promise;
  cache.evict({ id: "ROOT_QUERY", fieldName: "echo" });
  incomplete.resolve({ value: "obsolete-before-missing" });
  await readFixtureState(fixture);
  expect(first.value()).toBe("newer");
  expect(published.includes("obsolete-before-missing")).toBe(false);
  expect(keyed.value.get()).toStrictEqual({ data: { echo: "newer" } });
  expect(rawPublications).not.toContainEqual({ data: { echo: "incomplete-after" } });

  write("undefined");
  await observed(first.value, (value) => value === undefined);
  expect(source.available.get()).toBe(true);
  expect(source.value.get()).toStrictEqual({ data: { echo: "undefined" } });
  expect(Object.is(await source.ready, source.value.get())).toBe(true);
  expect(await first.ready).toBeUndefined();
  expect(await second.ready).toBeUndefined();

  type ApplicationDisposalOutcome =
    | { readonly status: "fulfilled" }
    | { readonly status: "rejected"; readonly cause: unknown };

  let applicationDisposalOutcome: Promise<ApplicationDisposalOutcome> | undefined;
  let disposalDiagnosticStart: number | undefined;
  let applicationDisposalSettled = false;

  const retirementCauses = (
    cause: unknown,
    actualDiagnostics: ReadonlySet<unknown>,
  ): readonly unknown[] => {
    if (actualDiagnostics.has(cause)) return [cause];
    if (!(cause instanceof AggregateError)) return [cause];

    if (
      cause.message !== "Component cleanup failed" &&
      cause.message !== "Raw Query pool retirement failed" &&
      cause.message !== "Native query observation retirement failed" &&
      cause.message !== "Native retirement cleanup failed"
    )
      return [cause];

    return [...cause.errors].flatMap((nested) => retirementCauses(nested, actualDiagnostics));
  };

  const assertDisposalDiagnostic = (cause: unknown): void => {
    if (cause instanceof Fault) {
      expect(cause.kind).toBe("disposed");
      expect(cause.involved).toStrictEqual(["cache-schema/network"]);

      return;
    }

    if (!(cause instanceof AggregateError))
      throw new Error("Expected a disposed cache-schema/network cleanup fault");

    expect(cause.errors.length).toBeGreaterThan(0);

    for (const nested of cause.errors) assertDisposalDiagnostic(nested);
  };

  try {
    write("dispose-held");
    await disposalValidationStarted.promise;

    expect(cache.active).toBe(1);

    const stopsBeforeDisposal = cache.stops;
    const watchStopped = cache.waitForStopAfter(stopsBeforeDisposal);

    disposalDiagnosticStart = diagnostics.length;

    let disposalOutcomePromise: Promise<ApplicationDisposalOutcome>;

    try {
      disposalOutcomePromise = mounted.application.dispose().then(
        () => {
          applicationDisposalSettled = true;

          return { status: "fulfilled" } as const;
        },
        (cause: unknown) => {
          applicationDisposalSettled = true;

          return { status: "rejected", cause } as const;
        },
      );
    } catch (cause) {
      applicationDisposalSettled = true;
      disposalOutcomePromise = Promise.resolve({ status: "rejected", cause } as const);
    }

    applicationDisposalOutcome = disposalOutcomePromise;

    await watchStopped;
    await mounted.application.settled();

    expect(cache.active).toBe(0);
    expect(cache.stops).toBe(cache.starts);
    expect(applicationDisposalSettled).toBe(false);

    disposalValidation.resolve({ value: "obsolete-after-application-dispose" });
    await disposalOutcomePromise;
    expect(published.includes("obsolete-after-application-dispose")).toBe(false);
    expect(rawPublications).not.toContainEqual({ data: { echo: "dispose-held" } });
  } finally {
    disposalValidation.resolve({ value: "obsolete-after-application-dispose" });

    if (applicationDisposalOutcome && disposalDiagnosticStart !== undefined) {
      const outcome = await applicationDisposalOutcome;
      const disposalDiagnostics = diagnostics.slice(disposalDiagnosticStart);

      expect(applicationDisposalSettled).toBe(true);

      for (const diagnostic of disposalDiagnostics) assertDisposalDiagnostic(diagnostic);

      if (outcome.status === "fulfilled") {
        expect(disposalDiagnostics).toStrictEqual([]);
      } else {
        const causes = retirementCauses(outcome.cause, new Set(disposalDiagnostics));

        expect(causes.length).toBeGreaterThan(0);
        expect(disposalDiagnostics).toHaveLength(causes.length);

        for (const [index, cause] of causes.entries())
          expect(disposalDiagnostics[index]).toBe(cause);
      }
    }
  }
});

test("real cache validations cannot cross owner parking, security replacement, or graph reset", async () => {
  const fixture = await startFixture();
  const cache = new WatchedCache();
  const client = createGraphQLClient({
    link: new HttpLink({ uri: fixture.graphqlUrl }),
    nativeCache: { cache },
  });

  clients.push(client);

  const { owners: mountedOwners, control } = mountQueryOwners();
  const owner = mountedOwners[0];

  if (!owner) throw new Error("Expected a mounted lifecycle consumer");

  const document = parse(
    `query FencedEcho($value: String!) { echo(value: $value) }`,
  ) as TypedDocumentNode<EchoData, ValueVariables>;
  const pending = new Map<
    string,
    {
      readonly started: PromiseWithResolvers<void>;
      readonly result: PromiseWithResolvers<StandardSchemaV1.Result<string>>;
    }
  >();

  for (const label of ["obsolete-park", "obsolete-context", "obsolete-reset"]) {
    pending.set(label, {
      started: Promise.withResolvers<void>(),
      result: Promise.withResolvers<StandardSchemaV1.Result<string>>(),
    });
  }

  const output: StandardSchemaV1<GraphQLResult<EchoData>, string> = {
    "~standard": {
      version: 1,
      vendor: "graphql-cache-test",
      validate(value) {
        const data =
          typeof value === "object" && value !== null ? Reflect.get(value, "data") : undefined;
        const echo =
          typeof data === "object" && data !== null ? Reflect.get(data, "echo") : undefined;

        if (typeof echo !== "string") return { issues: [{ message: "expected echo" }] };

        const held = pending.get(echo);

        if (held) {
          held.started.resolve();

          return held.result.promise;
        }

        return { value: echo };
      },
    },
  };
  const query = client.query({
    name: "cache.fences",
    document,
    key: ({ value }) => `cache-fences/${value}` as const,
    validation: { output },
    revalidateAfterMs: 60_000,
  });
  const contract = defineContract({ namespace: "graphql-cache-fences", operations: { query } });
  const graph = ownGraph(contract);
  const api = bindOwner(owner, graph, contract);
  const first = api.query({ value: "network" });
  const keyed = graph.at("cache-fences/network");

  if (!keyed) throw new Error("Expected the original keyed raw Store");

  const expectCurrent = async (view: typeof first, echo: string): Promise<void> => {
    const source = view.source;

    if (!source) throw new Error("Expected an active raw query after the lifecycle change");

    expect(Object.is(source.value, keyed.value)).toBe(true);
    expect(source.available.get()).toBe(true);
    expect(source.value.get()).toMatchObject({ data: { echo } });
    expect(view.value()).toBe(echo);
    expect(await view.ready).toBe(echo);
    expect(Object.is(await source.ready, source.value.get())).toBe(true);
  };

  expect(await first.ready).toBe("network");
  await expectCurrent(first, "network");

  const write = (echo: string): void => {
    cache.writeQuery({ query: document, variables: { value: "network" }, data: { echo } });
  };
  const park = pending.get("obsolete-park")!;

  write("obsolete-park");

  await park.started.promise;

  owner.suspend();

  expect(cache.active).toBe(0);

  write("after-park");
  owner.resume();

  await observed(first.value, (value) => value === "after-park");

  park.result.resolve({ value: "obsolete-park" });

  await readFixtureState(fixture);

  await expectCurrent(first, "after-park");
  expect(cache.active).toBe(1);

  const context = pending.get("obsolete-context")!;

  write("obsolete-context");

  await context.started.promise;
  await control.replaceSecurity(control.generation, { kind: "none" }, () => {});

  expect(cache.active).toBe(0);
  expect(() => first.value()).toThrow("environment");

  write("context-seed");

  const second = api.query({ value: "network" });

  await second.ready;

  write("after-context");

  await observed(second.value, (value) => value === "after-context");

  context.result.resolve({ value: "obsolete-context" });

  await readFixtureState(fixture);

  await expectCurrent(second, "after-context");

  const reset = pending.get("obsolete-reset")!;

  write("obsolete-reset");

  await reset.started.promise;
  await graph.reset();

  expect(cache.active).toBe(0);

  write("reset-seed");

  const third = api.query({ value: "network" });

  await third.ready;

  write("after-reset");

  await observed(third.value, (value) => value === "after-reset");

  reset.result.resolve({ value: "obsolete-reset" });

  await readFixtureState(fixture);

  await expectCurrent(third, "after-reset");
  expect(cache.active).toBe(1);

  owner.dispose();

  expect(cache.active).toBe(0);
  expect(cache.starts).toBe(cache.stops);
});

test("an immediate real cache delivery releases its late-returned watch when schema validation disposes the root", async () => {
  const fixture = await startFixture();
  const cache = new WatchedCache();
  const document = parse(
    `query ImmediateEcho($value: String!) { echo(value: $value) }`,
  ) as TypedDocumentNode<EchoData, ValueVariables>;

  cache.writeQuery({ query: document, variables: { value: "network" }, data: { echo: "dispose" } });
  let root: Owner | undefined;
  const disposalInputs: unknown[] = [];
  const rawPublications: unknown[] = [];
  const client = createGraphQLClient({
    link: new HttpLink({ uri: fixture.graphqlUrl }),
    nativeCache: { cache },
  });

  clients.push(client);
  const output: StandardSchemaV1<GraphQLResult<EchoData>, string> = {
    "~standard": {
      version: 1,
      vendor: "graphql-cache-test",
      validate(value) {
        const data =
          typeof value === "object" && value !== null ? Reflect.get(value, "data") : undefined;
        const echo =
          typeof data === "object" && data !== null ? Reflect.get(data, "echo") : undefined;

        if (typeof echo !== "string") return { issues: [{ message: "expected echo" }] };

        if (echo === "dispose") {
          if (!root) throw new Error("The cache delivery preceded public root preparation");

          disposalInputs.push(value);
          root.dispose();
        }

        return { value: echo };
      },
    },
  };
  const query = client.query({
    name: "cache.immediate",
    key: ({ value }) => `cache-immediate/${value}` as const,
    document,
    validation: { output },
  });
  const contract = defineContract({ namespace: "graphql-cache-immediate", operations: { query } });
  const graph = ownGraph(contract);
  const mounted = mountQueryOwners([
    (owner, actualRoot) => {
      root = actualRoot;
      const view = bindOwner(owner, graph, contract).query({ value: "network" });
      const source = view.source;
      const keyed = graph.at("cache-immediate/network");

      if (!source || !keyed) throw new Error("Expected the mounted caller's raw Store");

      expect(Object.is(source.value, keyed.value)).toBe(true);

      subscriptions.push(subscribe(keyed.value, (value) => rawPublications.push(value)));
      void view.ready.catch(() => undefined);

      expect(cache.starts).toBe(0);
    },
  ]);

  await readFixtureState(fixture);
  expect(mounted.root.signal.aborted).toBe(true);
  expect(disposalInputs).toStrictEqual([{ data: { echo: "dispose" } }]);
  expect(rawPublications).not.toContainEqual({ data: { echo: "dispose" } });
  expect(cache.starts).toBe(1);
  expect(cache.active).toBe(0);
  expect(cache.stops).toBe(1);
});

test.each(["initial", "added while observed", "uncached"] as const)(
  "custom Apollo policies refresh hidden dependencies across Graphs without re-diffing an ordinary reader: %s",
  async (registration) => {
    type State = { __typename: "MutationState"; id: string; shade: string };
    type Read = { state: State };
    type Ordinary = { state: { __typename: "MutationState"; id: string; revision: number } };
    type Write = { writeAtGate: { __typename: "MutationState"; id: string; color: string } };
    type Input = { id: string };
    const firstQuery = parse(
      "query HiddenFirst { state { __typename id shade: displayColor } }",
    ) as TypedDocumentNode<Read, EmptyVariables>;
    const secondQuery = firstQuery;
    const ordinaryQuery = parse(
      "query OrdinaryReader { state { __typename id revision } }",
    ) as TypedDocumentNode<Ordinary, EmptyVariables>;
    const seedQuery = parse(
      "query SeedPolicy { state { __typename id color displayColor revision } }",
    );
    const mutation = parse(
      "mutation PolicyWrite($id: ID!) { writeAtGate(id: $id) { __typename id color } }",
    ) as TypedDocumentNode<Write, Input>;
    const fixture = await startFixture();
    const calls = { key: 0, read: 0, merge: 0, network: 0 };
    const displayPolicy: TypePolicies = {
      MutationState: {
        fields: {
          displayColor: {
            read(_previous: string | undefined, { readField }) {
              calls.read++;
              // The visible selection contains displayColor, never the color field.
              return readField<string>("color");
            },
          },
        },
      },
    };
    const cache = new GraphQLNativeOptimismCache({
      ...(registration === "uncached" ? { resultCaching: false } : {}),
      typePolicies: {
        MutationState: {
          keyFields(_object, context) {
            calls.key++;
            const id = context.readField<string>("id");

            return id ? "MutationState:" + id : false;
          },
          fields: {
            color: {
              merge(_previous: string | undefined, incoming: string) {
                calls.merge++;
                return incoming;
              },
            },
            ...(registration === "added while observed" ? {} : displayPolicy.MutationState?.fields),
          },
        },
      },
    });
    const http = new HttpLink({ uri: fixture.graphqlUrl });
    const link = new ApolloLink((operation, forward) => {
      calls.network++;
      if (!forward) throw new Error("The policy fixture requires its HTTP link");
      return forward(operation);
    }).concat(http);
    const client = createGraphQLClient({
      link,
      nativeCache: { cache, fetchPolicy: "cache-first" },
    });
    const actualClient = new ApolloClient({ cache, link, queryDeduplication: false });

    clients.push(client, actualClient);
    cache.writeQuery({
      query: seedQuery,
      data: {
        state: {
          __typename: "MutationState",
          id: fixture.instanceId,
          color: "blue",
          displayColor: "blue",
          revision: 0,
        },
      },
    });
    const first = client.query({ name: "policy.first", document: firstQuery, key: () => "first" });
    const second = client.query({
      name: "policy.second",
      document: secondQuery,
      key: () => "second",
    });
    const ordinary = client.query({
      name: "policy.ordinary",
      document: ordinaryQuery,
      key: () => "ordinary",
    });
    const select = () => ({});
    const source = client.mutation({
      name: "policy.write",
      document: mutation,
      affects: [affects(first, { select, on: "revalidate" })],
    });
    const driver = createGraphQLNativeOptimismApolloDriver({
      source,
      cache,
      client: actualClient,
      options: { update() {} },
    });
    const writer = createGraphQLNativeOptimismWriter({
      cache,
      source,
      effect: { query: first, select },
      name: "policy.writer",
      driver,
    });
    const contract = defineContract({
      namespace: "policy",
      operations: { first, second, ordinary, source, carrier: writer.definition },
    });
    let samplePolicyCallback: ((source: string, shade?: string) => void) | undefined;

    subscriptions.push(
      cache.watch<Read, EmptyVariables>({
        query: firstQuery,
        variables: {},
        optimistic: false,
        callback: (result) =>
          samplePolicyCallback?.(
            "apollo",
            result.complete ? result.result.state?.shade : undefined,
          ),
      }),
    );
    const graph = createGraphQLNativeOptimismGraph({ contract });
    const peerGraph = createGraphQLNativeOptimismGraph({ contract });

    graphs.add(graph);
    graphs.add(peerGraph);
    const variables: EmptyVariables = {};
    const binding: {
      first?: ReturnType<ImportedApi<typeof contract>["first"]>;
      second?: ReturnType<ImportedApi<typeof contract>["second"]>;
      ordinary?: ReturnType<ImportedApi<typeof contract>["ordinary"]>;
    } = {};
    const mounted = mountQueryOwners([
      (owner) => {
        const bound = bindOwner(owner, graph, contract);

        binding.first = bound.first(variables);
        binding.ordinary = bound.ordinary(variables);
      },
      (peer) => {
        binding.second = bindOwner(peer, peerGraph, contract).second(variables);
      },
    ]);
    const owner = mounted.owners[0];
    const { first: firstView, second: secondView, ordinary: ordinaryView } = binding;

    if (!owner || !firstView || !secondView || !ordinaryView)
      throw new Error("Missing mounted policy readers");

    const controller = new AbortController();
    const diff = spyOn(cache, "diff");
    const writes = spyOn(cache, "write");

    try {
      const [firstReady, secondReady, ordinaryReady] = await bounded(
        Promise.all([firstView.ready, secondView.ready, ordinaryView.ready]),
      );

      expect(firstReady?.data?.state.shade).toBe("blue");
      expect(secondReady?.data?.state.shade).toBe("blue");
      expect(ordinaryReady?.data?.state.revision).toBe(0);

      if (registration === "added while observed") {
        const reads = calls.read;

        expect(reads).toBe(0);
        cache.policies.addTypePolicies(displayPolicy);
        // Invalidate the previously stored field so Apollo establishes the new
        // read dependency for the already-installed watches.
        expect(
          cache.evict({ id: "MutationState:" + fixture.instanceId, fieldName: "displayColor" }),
        ).toBe(true);
        expect(calls.read).toBeGreaterThan(reads);
        expect(firstView.value()?.data?.state.shade).toBe("blue");
        expect(secondView.value()?.data?.state.shade).toBe("blue");
      }

      const firstRaw = firstView.source;
      const secondRaw = secondView.source;
      const ordinaryRaw = ordinaryView.source;

      if (!firstRaw || !secondRaw || !ordinaryRaw) throw new Error("Missing policy Query Stores");
      expect(firstRaw).not.toBe(secondRaw);
      expect(secondQuery).toBe(firstQuery);
      const enrollment = await enrollGraphQLNativeOptimismQuery(
        graph,
        owner,
        contract,
        "first",
        cache,
        firstRaw,
      );
      const registered = writer.register(
        graph,
        owner,
        contract,
        { source: "source", carrier: "carrier", query: "first" },
        enrollment,
      );
      const prepared = await registered.prepare(
        { id: "policy-write" },
        { abortSignal: controller.signal },
      );
      const execution = prepared.start();
      const settled = Promise.allSettled([
        execution.actual,
        execution.result,
        execution.raw,
        execution.retirement,
      ]);

      await waitForGate(fixture, "policy-write", "started");
      expect(calls.network).toBe(1);
      expect(firstView.value()?.data?.state.shade).toBe("blue");
      expect(secondView.value()?.data?.state.shade).toBe("blue");
      const before = { ...calls };
      let firstCallback: unknown;

      subscriptions.push(
        subscribe(firstRaw.value, () => samplePolicyCallback?.("first-raw")),
        subscribe(secondRaw.value, () => samplePolicyCallback?.("second-raw")),
        subscribe(computed(firstView.value), () => samplePolicyCallback?.("first-view")),
        subscribe(computed(secondView.value), () => samplePolicyCallback?.("second-view")),
      );
      samplePolicyCallback = (source, shade) => {
        firstCallback ??= {
          source,
          apollo:
            source === "apollo"
              ? shade
              : cache.readQuery({ query: firstQuery, optimistic: false })?.state.shade,
          firstRaw: firstRaw.value.get()?.data?.state.shade,
          secondRaw: secondRaw.value.get()?.data?.state.shade,
          first: firstView.value()?.data?.state.shade,
          second: secondView.value()?.data?.state.shade,
        };
      };
      diff.mockClear();
      writes.mockClear();
      await controlRequest(fixture, "release?gate=policy-write", "POST");

      for (const outcome of await bounded(settled))
        if (outcome.status === "rejected") throw outcome.reason;

      // Apollo supplies a callback for watches and returnPartialData for QueryInfo reads.
      const localDiffs = diff.mock.calls.filter(
        ([options]) => !("callback" in options) && !("returnPartialData" in options),
      );
      const count = (name: string) =>
        localDiffs.filter(([options]) =>
          options.query.definitions.some(
            (definition) =>
              definition.kind === "OperationDefinition" && definition.name?.value === name,
          ),
        ).length;
      // Both Graphs observe the same document, variables and cache layer.
      const sharedDiffs = localDiffs.filter(([options]) =>
        options.query.definitions.some(
          (definition) =>
            definition.kind === "OperationDefinition" && definition.name?.value === "HiddenFirst",
        ),
      );

      expect(sharedDiffs).toHaveLength(1);
      const nativeDiffs = diff.mock.calls.filter(
        ([options]) =>
          "callback" in options &&
          options.query.definitions.some(
            (definition) =>
              definition.kind === "OperationDefinition" && definition.name?.value === "HiddenFirst",
          ),
      );

      // Apollo still performs its own watch diffs; these are outside the local budget.
      expect(nativeDiffs.length).toBeGreaterThan(0);
      const sharedOptions = sharedDiffs[0]?.[0];

      if (!sharedOptions) throw new Error("Missing the shared local diff");
      expect(sharedOptions.query).toBe(firstQuery);
      expect(sharedOptions.variables).toStrictEqual(variables);
      // Both base and optimistic observations are valid cache layers here.
      expect([false, true]).toContain(sharedOptions.optimistic ?? false);
      expect(count("OrdinaryReader")).toBe(0);
      expect(firstCallback).toStrictEqual({
        source: expect.any(String),
        apollo: "red",
        firstRaw: "red",
        secondRaw: "red",
        first: "red",
        second: "red",
      });
      expect(writes.mock.calls.length).toBe(1);
      expect(calls.key).toBeGreaterThan(before.key);
      expect(calls.merge).toBeGreaterThan(before.merge);
      expect(calls.read).toBeGreaterThan(before.read);
      expect(calls.network).toBe(1);
      expect(firstRaw.value.get()?.data?.state.shade).toBe("red");
      expect(secondRaw.value.get()?.data?.state.shade).toBe("red");
      expect(firstView.value()?.data?.state.shade).toBe("red");
      expect(secondView.value()?.data?.state.shade).toBe("red");
      expect(ordinaryRaw.value.get()?.data?.state.revision).toBe(0);
      expect(ordinaryView.value()?.data?.state.revision).toBe(0);
    } finally {
      samplePolicyCallback = undefined;
      writes.mockRestore();
      diff.mockRestore();
      controller.abort();
    }
  },
);

test.each(["veto", "nested"] as const)(
  "checked Graphs retain the current cache publication through %s Apollo callbacks",
  async (mode) => {
    type State = { __typename: "MutationState"; id: string; shade: string; revision: number };
    type Data = { state: State };
    const query = parse(
      "query NestedState { state { __typename id shade: color revision } }",
    ) as TypedDocumentNode<Data, EmptyVariables>;
    const seedQuery = parse("query NestedSeed { state { __typename id color revision trigger } }");
    const unrelated = parse("query NestedUnrelated { unrelatedRevision }");
    const gates = [0, 1].map(() => ({
      old: Promise.withResolvers<void>(),
      latest: Promise.withResolvers<void>(),
      oldStarted: Promise.withResolvers<void>(),
      latestStarted: Promise.withResolvers<void>(),
      original: undefined as Promise<StandardSchemaV1.Result<GraphQLResult<Data>>> | undefined,
    }));
    let nestedArmed = false;
    let nestedEdits = 0;
    let vetoes = 0;
    let network = 0;
    let observing = false;
    const cache: GraphQLNativeOptimismCache = new GraphQLNativeOptimismCache({
      typePolicies: {
        MutationState: {
          fields: {
            color: {
              read(existing: string | undefined, { readField }) {
                const revision = readField<number>("revision");

                readField<number>("trigger");

                if (nestedArmed && revision === 102) {
                  nestedArmed = false;
                  nestedEdits++;
                  const id = cache.identify({ __typename: "MutationState", id: "nested" });

                  if (!id || !cache.modify({ id, fields: { revision: () => 103 } }))
                    throw new Error("The nested Apollo edit did not change its entity");
                }

                return existing;
              },
            },
          },
        },
      },
    });
    const link = new ApolloLink(
      () =>
        new Observable((observer) => {
          network++;
          observer.error(new Error("Unexpected nested-publication network request"));
        }),
    );
    const client = createGraphQLClient({
      link,
      nativeCache: { cache, fetchPolicy: "cache-first" },
    });

    clients.push(client);
    const initial = {
      __typename: "MutationState",
      id: "nested",
      color: "red",
      revision: 2,
      trigger: 0,
    };

    cache.writeQuery({ query: seedQuery, data: { state: initial } });
    const contracts = gates.map((gate, index) =>
      defineContract({
        namespace: "nested-publication-" + index,
        operations: {
          state: client.query({
            name: "nested-publication.state-" + index,
            document: query,
            key: () => "state",
            validation: {
              output: {
                "~standard": {
                  version: 1 as const,
                  vendor: "nested-publication-" + index,
                  validate(input: unknown) {
                    const value = input as GraphQLResult<Data>;
                    const revision = value.data?.state.revision;

                    if (revision !== 102 && revision !== 103) return { value };
                    const started = revision === 102 ? gate.oldStarted : gate.latestStarted;
                    const release = revision === 102 ? gate.old : gate.latest;

                    started.resolve();
                    const result = release.promise.then(() => {
                      if (revision === 102 && index === 1)
                        throw new Error("Old nested check rejected");

                      return { value };
                    });

                    if (revision === 102) gate.original = result;
                    void result.catch(() => undefined);
                    return result;
                  },
                },
              },
            },
          }),
        },
      }),
    );
    const pairs = contracts.map((contract) => {
      const graph = createGraphQLNativeOptimismGraph({ contract });

      graphs.add(graph);
      return { contract, graph };
    });

    type View = ReturnType<ImportedApi<(typeof contracts)[number]>["state"]>;
    const views: View[] = [];
    const stops: (() => void)[] = [];
    const samples: {
      source: string;
      cache: number | undefined;
      raw: (number | undefined)[];
      status: string[];
      values: (number | undefined)[];
    }[] = [];
    const current = () => cache.readQuery({ query, optimistic: false })?.state.revision;
    const sample = (source: string) => {
      if (!observing || views.length !== 2) return;
      samples.push({
        source,
        cache: current(),
        raw: views.map((view) => view.source?.value.get()?.data?.state.revision),
        status: views.map((view) => view.status()),
        values: views.map((view) => view.value()?.data?.state.revision),
      });
    };
    const onApollo = () => sample("apollo");
    const foreignRoot = "MutationState:outside";
    const foreignEvents: number[] = [];
    const foreignState = (revision: number): State => ({
      __typename: "MutationState",
      id: "other",
      shade: "green",
      revision,
    });

    // A different root may legitimately use the same document and variables.
    // Its complete diff cannot publish into either Store for ROOT_QUERY.
    if (mode === "veto") {
      cache.write({
        dataId: foreignRoot,
        query,
        result: { state: foreignState(10) },
      });
      stops.push(
        cache.watch<Data>({
          query,
          id: foreignRoot,
          optimistic: false,
          callback(diff) {
            if (diff.complete) foreignEvents.push(diff.result.state.revision);
            sample("foreign");
          },
        }),
      );
    }

    stops.push(cache.watch({ query, optimistic: false, callback: onApollo }));
    const waitStatus = (
      index: number,
      status: View["status"] extends () => infer S ? S : never,
    ) => {
      const view = views[index];

      if (!view) throw new Error("Missing checked view");
      return bounded(observed(view.status, (actual) => actual === status));
    };

    try {
      mountQueryOwners(
        pairs.map(({ graph, contract }) => (owner) => {
          views.push(bindOwner(owner, graph, contract).state({}));
        }),
      );
      const raws = views.map((view) => {
        if (!view.source) throw new Error("Missing nested raw Store");
        return view.source;
      });

      expect(raws).toHaveLength(2);
      expect(raws[0]).not.toBe(raws[1]);
      await bounded(Promise.all(views.map((view) => view.ready)));
      expect(raws.map((raw) => raw.value.get()?.data?.state.revision)).toStrictEqual([2, 2]);
      expect(views.map((view) => view.value()?.data?.state.revision)).toStrictEqual([2, 2]);
      for (const raw of raws) stops.push(subscribe(raw.value, () => sample("raw")));

      for (const view of views)
        stops.push(subscribe(computed(view.value), () => sample("checked")));

      const write = (revision: number) =>
        cache.writeQuery({
          query,
          data: { state: { __typename: "MutationState", id: "nested", shade: "red", revision } },
        });

      observing = true;

      if (mode === "veto") {
        cache.write({
          dataId: foreignRoot,
          query,
          result: { state: foreignState(101) },
        });
        expect(foreignEvents).toStrictEqual([101]);
        expect(samples[0]).toStrictEqual({
          source: "foreign",
          cache: 2,
          raw: [2, 2],
          status: ["ready", "ready"],
          values: [2, 2],
        });
        cache.batch({
          update: () => write(102),
          onWatchUpdated(watch, diff) {
            const data = diff.result as Data | undefined;

            if (watch.callback === onApollo && diff.complete && data?.state.revision === 102) {
              vetoes++;
              return false;
            }
          },
        });
      } else {
        write(102);
      }

      await bounded(Promise.all(gates.map((gate) => gate.oldStarted.promise)));
      expect(current()).toBe(102);
      expect(raws.map((raw) => raw.value.get()?.data?.state.revision)).toStrictEqual([102, 102]);
      expect(views.map((view) => view.status())).toStrictEqual(["validating", "validating"]);
      expect(views.map((view) => view.value())).toStrictEqual([undefined, undefined]);

      if (mode === "veto") {
        expect(vetoes).toBeGreaterThan(0);
        write(2);
        cache.writeQuery({ query: unrelated, data: { unrelatedRevision: 1 } });
        expect(current()).toBe(2);
        expect(raws.map((raw) => raw.value.get()?.data?.state.revision)).toStrictEqual([2, 2]);
        expect(views.map((view) => view.value()?.data?.state.revision)).toStrictEqual([2, 2]);
      } else {
        nestedArmed = true;
        const id = cache.identify(initial);

        if (!id || !cache.modify({ id, fields: { trigger: () => 1 } }))
          throw new Error("The policy dependency did not change");

        expect(nestedEdits).toBe(1);
        await bounded(Promise.all(gates.map((gate) => gate.latestStarted.promise)));
        expect(current()).toBe(103);
        expect(raws.map((raw) => raw.value.get()?.data?.state.revision)).toStrictEqual([103, 103]);
        expect(views.map((view) => view.status())).toStrictEqual(["validating", "validating"]);
        expect(views.map((view) => view.value())).toStrictEqual([undefined, undefined]);
        gates[0]!.latest.resolve();
        await waitStatus(0, "ready");
        expect(views[1]!.status()).toBe("validating");
        expect(views[1]!.value()).toBeUndefined();
        gates[1]!.latest.resolve();
        await waitStatus(1, "ready");
      }

      const originals = gates.map((gate) => {
        if (!gate.original) throw new Error("Missing original nested validation");
        return gate.original;
      });

      for (const gate of gates) gate.old.resolve();
      const outcomes = await bounded(Promise.allSettled(originals));

      expect(outcomes.map((outcome) => outcome.status)).toStrictEqual(["fulfilled", "rejected"]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const expected = mode === "veto" ? 2 : 103;

      expect(current()).toBe(expected);
      expect(raws.map((raw) => raw.value.get()?.data?.state.revision)).toStrictEqual([
        expected,
        expected,
      ]);
      expect(views.map((view) => view.value()?.data?.state.revision)).toStrictEqual([
        expected,
        expected,
      ]);
      expect(samples.length).toBeGreaterThan(0);

      for (const event of samples) {
        expect(event.raw).toStrictEqual([event.cache, event.cache]);

        for (const [index, status] of event.status.entries()) {
          if (status === "validating") expect(event.values[index]).toBeUndefined();
          else {
            expect(status).toBe("ready");
            expect(event.values[index]).toBe(event.cache);
          }
        }
      }

      expect(network).toBe(0);
    } finally {
      observing = false;
      nestedArmed = false;

      for (const gate of gates) {
        gate.old.resolve();
        gate.latest.resolve();
      }

      for (const stop of stops) stop();
    }
  },
);

test.each(["cached", "uncached", "matching", "veto", "hook", "subscriber", "both"] as const)(
  "raw subscriber reentry preserves the newer checked publication with %s Apollo results",
  async (mode) => {
    type State = { __typename: "MutationState"; id: string; shade: string; revision: number };
    type Data = { state: State };
    const query = parse(
      "query SubscriberState { state { __typename id shade: color revision } }",
    ) as TypedDocumentNode<Data, EmptyVariables>;
    const earlier =
      mode === "matching" ? query : parse("query EarlierSubscriber { state { revision } }");
    const hookFailure = new Error("Rejected application delivery");
    const subscriberFailure = new Error("Rejected raw delivery");
    const seedQuery = parse("query SubscriberSeed { state { __typename id color revision } }");
    const gates = [0, 1].map(() => ({
      old: Promise.withResolvers<void>(),
      latest: Promise.withResolvers<void>(),
      oldStarted: Promise.withResolvers<void>(),
      latestStarted: Promise.withResolvers<void>(),
      original: undefined as Promise<StandardSchemaV1.Result<GraphQLResult<Data>>> | undefined,
    }));
    let oldRound = true;
    let nested = false;
    let nestedReturned = false;
    let observing = false;
    let network = 0;
    const cache = new GraphQLNativeOptimismCache(
      mode === "uncached" ? { resultCaching: false } : {},
    );
    const client = createGraphQLClient({
      link: new ApolloLink(
        () =>
          new Observable((observer) => {
            network++;
            observer.error(new Error("Unexpected subscriber-reentry network request"));
          }),
      ),
      nativeCache: { cache, fetchPolicy: "cache-first" },
    });

    clients.push(client);
    cache.writeQuery({
      query: seedQuery,
      data: { state: { __typename: "MutationState", id: "subscriber", color: "red", revision: 2 } },
    });
    const contracts = gates.map((gate, index) =>
      defineContract({
        namespace: "subscriber-reentry-" + index,
        operations: {
          state: client.query({
            name: "subscriber-reentry.state-" + index,
            document: query,
            key: () => "state",
            validation: {
              output: {
                "~standard": {
                  version: 1 as const,
                  vendor: "subscriber-reentry-" + index,
                  validate(input: unknown) {
                    const value = input as GraphQLResult<Data>;
                    const revision = value.data?.state.revision;

                    if (revision !== 103 && (revision !== 102 || !oldRound)) return { value };
                    const started = revision === 102 ? gate.oldStarted : gate.latestStarted;
                    const release = revision === 102 ? gate.old : gate.latest;

                    started.resolve();
                    const result = release.promise.then(() => {
                      if (revision === 102 && index === 1)
                        throw new Error("Superseded subscriber check rejected");

                      return { value };
                    });

                    if (revision === 102) gate.original ??= result;
                    void result.catch(() => undefined);
                    return result;
                  },
                },
              },
            },
          }),
        },
      }),
    );
    const pairs = contracts.map((contract) => {
      const graph = createGraphQLNativeOptimismGraph({ contract });

      graphs.add(graph);
      return { contract, graph };
    });

    type View = ReturnType<ImportedApi<(typeof contracts)[number]>["state"]>;
    const views: View[] = [];
    const stops: (() => void)[] = [];
    const samples: {
      source: string;
      payload: number | undefined;
      cache: number | undefined;
      raw: (number | undefined)[];
      status: string[];
      values: (number | undefined)[];
    }[] = [];
    const sample = (source: string, payload?: number) => {
      if (!observing || views.length !== 2) return;
      samples.push({
        source,
        payload,
        cache: cache.readQuery({ query, optimistic: false })?.state.revision,
        raw: views.map((view) => view.source?.value.get()?.data?.state.revision),
        status: views.map((view) => view.status()),
        values: views.map((view) => view.value()?.data?.state.revision),
      });
    };
    const write = (revision: number) =>
      cache.writeQuery({
        query,
        data: { state: { __typename: "MutationState", id: "subscriber", shade: "red", revision } },
      });

    // The first application Watch selects only a subset of the two readers' fields.
    const first = (diff: Cache.DiffResult<{ state: { revision: number } }>) =>
      sample("earlier", diff.result?.state?.revision);

    stops.push(
      cache.watch({ query: earlier, optimistic: false, immediate: true, callback: first }),
    );
    stops.push(
      cache.watch<Data>({
        query,
        optimistic: false,
        callback(diff) {
          sample("watch", diff.result?.state?.revision);
        },
      }),
    );
    const waitStatus = (index: number, status: ReturnType<View["status"]>) => {
      const view = views[index];

      if (!view) throw new Error("Missing checked subscriber view");
      return bounded(observed(view.status, (actual) => actual === status));
    };

    try {
      mountQueryOwners(
        pairs.map(({ graph, contract }) => (owner) => {
          views.push(bindOwner(owner, graph, contract).state({}));
        }),
      );
      const raws = views.map((view) => {
        if (!view.source) throw new Error("Missing raw subscriber Store");
        return view.source;
      });

      expect(raws).toHaveLength(2);
      expect(raws[0]).not.toBe(raws[1]);
      await bounded(Promise.all(views.map((view) => view.ready)));
      expect(views.map((view) => view.value()?.data?.state.revision)).toStrictEqual([2, 2]);
      expect(raws.map((raw) => raw.value.get()?.data?.state.revision)).toStrictEqual([2, 2]);

      for (const raw of raws)
        stops.push(
          subscribe(raw.value, (value) => {
            const revision = value?.data?.state.revision;

            sample("raw", revision);

            if (revision === 102 && !nested) {
              nested = true;
              if (mode === "subscriber" || mode === "both") throw subscriberFailure;
              write(103);
              nestedReturned = true;
              sample("nested-return");
            }
          }),
        );

      for (const view of views)
        stops.push(subscribe(computed(view.value), () => sample("checked")));

      const reads = spyOn(cache, "diff");
      let beforeHook: number | undefined;
      let thrown: unknown;

      observing = true;

      try {
        cache.batch({
          update: () => write(102),
          onWatchUpdated(watch, diff) {
            const data = diff.result as Data | undefined;

            beforeHook ??= reads.mock.calls.filter(
              ([input]) => !("callback" in input) && !("returnPartialData" in input),
            ).length;
            sample("hook", data?.state?.revision);
            if (watch.callback !== first || data?.state?.revision !== 102) return;
            if (mode === "veto") return false;
            if (mode === "hook" || mode === "both") throw hookFailure;
          },
        });
        sample("outer-return");
      } catch (cause) {
        thrown = cause;
        sample("outer-throw");
      } finally {
        reads.mockRestore();
      }

      expect(beforeHook).toBe(mode === "matching" ? 0 : 1);
      expect(samples[0]).toStrictEqual({
        source: "hook",
        payload: 102,
        cache: 102,
        raw: [102, 102],
        status: ["validating", "validating"],
        values: [undefined, undefined],
      });
      expect(nested).toBe(true);

      const deliveries = (source: string) =>
        samples.filter((event) => event.source === source).map((event) => event.payload);

      if (mode === "both") {
        expect(thrown).toBeInstanceOf(AggregateError);

        const errors = thrown instanceof AggregateError ? thrown.errors : [];

        expect(errors).toHaveLength(2);
        expect(errors[0]).toBe(hookFailure);
        expect(errors[1]).toBe(subscriberFailure);
      } else if (mode === "hook") expect(thrown).toBe(hookFailure);
      else if (mode === "subscriber") expect(thrown).toBe(subscriberFailure);
      else expect(thrown).toBeUndefined();

      const failedDelivery = mode === "both" || mode === "subscriber";

      if (failedDelivery) {
        expect(nestedReturned).toBe(false);
        expect(deliveries("earlier")).toStrictEqual(mode === "both" ? [] : [102]);
        expect(samples.at(-1)?.source).toBe("outer-throw");
        expect(raws.map((raw) => raw.value.get()?.data?.state.revision)).toStrictEqual([102, 102]);

        write(103);
        sample("recovered");
      } else {
        expect(samples.at(-1)?.source).toBe(mode === "hook" ? "outer-throw" : "outer-return");
        expect(nestedReturned).toBe(true);
      }

      const interrupted = mode === "hook" || mode === "both";
      const accepted = mode !== "veto" && !interrupted;

      expect(deliveries("earlier")).toStrictEqual(accepted ? [102, 103] : [103]);
      expect(deliveries("watch")).toStrictEqual(interrupted ? [103] : [102, 103]);
      await bounded(Promise.all(gates.map((gate) => gate.oldStarted.promise)));
      await bounded(Promise.all(gates.map((gate) => gate.latestStarted.promise)));
      expect(cache.readQuery({ query, optimistic: false })?.state.revision).toBe(103);
      expect(raws.map((raw) => raw.value.get()?.data?.state.revision)).toStrictEqual([103, 103]);
      expect(views.map((view) => view.status())).toStrictEqual(["validating", "validating"]);
      expect(views.map((view) => view.value())).toStrictEqual([undefined, undefined]);
      expect(samples.some((event) => event.source === "raw" && event.payload === 102)).toBe(true);
      expect(samples.some((event) => event.source === "hook")).toBe(true);
      expect(samples.some((event) => event.source === "watch" && event.cache === 103)).toBe(true);
      gates[0]!.latest.resolve();
      await waitStatus(0, "ready");
      expect(views[0]!.value()?.data?.state.revision).toBe(103);
      expect(views[1]!.status()).toBe("validating");
      expect(views[1]!.value()).toBeUndefined();
      gates[1]!.latest.resolve();
      await waitStatus(1, "ready");

      const originals = gates.map((gate) => {
        if (!gate.original) throw new Error("Missing superseded subscriber validation");
        return gate.original;
      });

      for (const gate of gates) gate.old.resolve();

      const outcomes = await bounded(Promise.allSettled(originals));

      expect(outcomes.map((outcome) => outcome.status)).toStrictEqual(["fulfilled", "rejected"]);

      if (outcomes[0]?.status !== "fulfilled" || !("value" in outcomes[0].value))
        throw new Error("Missing the original validated subscriber result");

      expect(outcomes[0].value.value.data?.state.revision).toBe(102);

      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(views.map((view) => view.value()?.data?.state.revision)).toStrictEqual([103, 103]);
      expect(raws.map((raw) => raw.value.get()?.data?.state.revision)).toStrictEqual([103, 103]);

      oldRound = false;
      write(102);
      await bounded(Promise.all(views.map((_, index) => waitStatus(index, "ready"))));
      expect(cache.readQuery({ query, optimistic: false })?.state.revision).toBe(102);
      expect(raws.map((raw) => raw.value.get()?.data?.state.revision)).toStrictEqual([102, 102]);
      expect(views.map((view) => view.value()?.data?.state.revision)).toStrictEqual([102, 102]);
      expect(deliveries("earlier")).toStrictEqual(accepted ? [102, 103, 102] : [103, 102]);
      expect(deliveries("watch")).toStrictEqual(interrupted ? [103, 102] : [102, 103, 102]);

      for (const event of samples) {
        if (event.source === "hook" || event.source === "earlier" || event.source === "watch")
          expect(event.payload).toBe(event.cache);

        expect(event.raw).toStrictEqual([event.cache, event.cache]);

        for (const [index, status] of event.status.entries()) {
          if (status === "validating") expect(event.values[index]).toBeUndefined();
          else {
            expect(status).toBe("ready");
            expect(event.values[index]).toBe(event.cache);
          }
        }
      }

      expect(network).toBe(0);
    } finally {
      observing = false;

      for (const gate of gates) {
        gate.old.resolve();
        gate.latest.resolve();
      }

      for (const stop of stops) stop();
    }
  },
);

test.each([
  "earlier hook",
  "later hook",
  "earlier Watch",
  "later Watch",
  "earlier delayed diff",
  "later delayed diff",
  "cached earlier hook",
  "cached later hook",
  "cached earlier Watch",
  "cached later Watch",
] as const)("a nested edit during %s preserves native Apollo delivery", async (mode) => {
  type Data = { revision: number };
  const document = parse("query ReentrantProvider { revision }") as TypedDocumentNode<
    Data,
    EmptyVariables
  >;
  const boundary = parse("query ReentrantApplication { revision }");
  const earlier = mode.includes("earlier");
  const hook = mode.endsWith("hook");
  const delayed = mode.endsWith("diff");
  const cached = mode.startsWith("cached");
  const options = cached ? {} : { resultCaching: false };
  const run = async (cache: InMemoryCache) => {
    const stops: (() => void)[] = [];
    const trace: { source: string; payload: number; live: number }[] = [];
    const write = (revision: number) => cache.writeQuery({ query: document, data: { revision } });
    const current = () => cache.readQuery({ query: document, optimistic: false })?.revision;
    const readers: (() => void)[] = [];
    const ready: (() => Promise<unknown>)[] = [];
    const stores: (() => number | undefined)[] = [];
    const old = Promise.withResolvers<void>();
    const latest = Promise.withResolvers<void>();
    const checks: Promise<StandardSchemaV1.Result<GraphQLResult<Data>>>[] = [];
    const rejection = new Error("Superseded application output");
    const starts: { reader: number; revision: number }[] = [];
    const history: number[][] = [];
    let network = 0;
    let active = false;
    let observing = false;
    let settled = false;
    let entered = false;
    let returned = false;
    let nestedError: unknown;
    let firstHook = true;
    let ordinal = 0;
    const inspect = (source: string, payload: number) => {
      const index = ordinal++;
      const live = current();

      if (live === undefined) throw new Error("Missing live Apollo revision");
      trace[index] = { source, payload, live };

      if (active && readers.length) {
        expect(stores.map((read) => read())).toStrictEqual([live, live]);
        expect(history).toStrictEqual([[], []]);
      }

      for (const read of readers) read();
    };
    const reenter = () => {
      if (entered) return;
      entered = true;

      try {
        write(103);
        returned = true;
        inspect("nested return", 103);
      } catch (cause) {
        nestedError = cause;
        throw cause;
      }
    };
    const application = (diff: Cache.DiffResult<Data>) => {
      if (!observing || !diff.complete) return;
      inspect("Watch", diff.result.revision);
      if (mode.endsWith("Watch") && diff.result.revision === 102) reenter();
    };
    const register = () =>
      cache.watch<Data>({
        query: boundary,
        optimistic: false,
        immediate: true,
        callback: application,
      });

    write(2);
    if (earlier) stops.push(register());

    try {
      if (cache instanceof GraphQLNativeOptimismCache) {
        const client = createGraphQLClient({
          link: new ApolloLink(
            () =>
              new Observable((observer) => {
                network++;
                observer.error(new Error("The application edit escaped the cache"));
              }),
          ),
          nativeCache: { cache, fetchPolicy: "cache-first" },
        });

        clients.push(client);

        for (const index of [0, 1]) {
          const contract = defineContract({
            namespace: "nested-application-" + index,
            operations: {
              state: client.query({
                name: "nested-application.state-" + index,
                document,
                key: () => "state",
                validation: {
                  output: {
                    "~standard": {
                      version: 1 as const,
                      vendor: "nested-application",
                      validate(input: unknown) {
                        const value = input as GraphQLResult<Data>;
                        const revision = value.data?.revision;

                        if (!active || (revision !== 102 && revision !== 103)) return { value };
                        starts.push({ reader: index, revision });
                        const gate = revision === 102 ? old : latest;
                        const check = gate.promise.then(() => {
                          if (revision === 102 && index === 1) throw rejection;

                          return { value };
                        });

                        checks.push(check);
                        void check.catch(() => undefined);
                        return check;
                      },
                    },
                  },
                },
              }),
            },
          });
          const graph = createGraphQLNativeOptimismGraph({ contract });
          const owner = mountQueryOwners().owners[0];

          graphs.add(graph);
          if (!owner) throw new Error("Missing application edit Owner");

          const view = bindOwner(owner, graph, contract).state({});

          await bounded(view.ready);
          expect(view.value()?.data?.revision).toBe(2);

          const raw = view.source;

          if (!raw) throw new Error("Missing reentrant application Store");

          const commits: number[] = [];

          history.push(commits);
          stops.push(
            observeQueryCommits(raw, (snapshot) => {
              if (active && snapshot.hasValue && snapshot.value.data)
                commits.push(snapshot.value.data.revision);
            }),
          );
          stores.push(() => raw.value.get()?.data?.revision);
          ready.push(() => bounded(observed(view.status, (status) => status === "ready")));
          readers.push(() => {
            const revision = current();

            expect(raw.value.get()?.data?.revision).toBe(revision);

            if (active && !settled && (revision === 102 || revision === 103)) {
              expect(view.status()).toBe("validating");
              expect(view.value()).toBeUndefined();
            } else {
              expect(view.status()).toBe("ready");
              expect(view.value()?.data?.revision).toBe(revision);
            }
          });
        }

        expect(readers).toHaveLength(2);
        expect(stores).toHaveLength(2);
        expect(history).toStrictEqual([[], []]);
      } else {
        // Give plain Apollo the same registration boundary and two real base readers.
        for (const index of [0, 1])
          stops.push(
            cache.watch({
              query: document,
              optimistic: false,
              immediate: true,
              callback(diff) {
                if (!diff.complete) throw new Error("Incomplete Apollo reference " + index);
              },
            }),
          );
      }

      if (!earlier) stops.push(register());

      let failure: unknown;
      let delayedReads = 0;
      const original = cache.diff.bind(cache);

      type IncrementalDiff = Record<
        Extract<keyof Parameters<InMemoryCache["write"]>[0], symbol>,
        DiffIncrementalInfo | undefined
      >;

      // Resume the real second base diff after the nested broadcast. When the
      // application registered last, the first provider's diff is already queued.
      function observeDiff<T, V extends OperationVariables>(
        options: Cache.DiffOptions<T, V> & IncrementalDiff,
      ): Cache.InternalDiffResultWithDataState<T>;
      function observeDiff<T, V extends OperationVariables>(
        options: Cache.DiffOptions<T, V>,
      ): Cache.DiffResult<T>;
      function observeDiff(
        options: Cache.DiffOptions,
      ): Cache.DiffResult<unknown> | Cache.InternalDiffResultWithDataState<unknown> {
        const diff = original<Data>(options);

        if (
          active &&
          !entered &&
          !options.optimistic &&
          "callback" in options &&
          options.callback !== application &&
          diff.result?.revision === 102 &&
          ++delayedReads === 2
        ) {
          if (stores.length)
            expect(stores.map((read) => read())).toStrictEqual(earlier ? [102, 102] : [2, 2]);

          reenter();
        }

        return diff;
      }

      const probe = delayed ? spyOn(cache, "diff").mockImplementation(observeDiff) : undefined;

      active = true;
      observing = true;

      try {
        if (hook) {
          cache.batch({
            update: () => write(102),
            onWatchUpdated(watch, diff) {
              const value = diff.result as Data | undefined;

              if (value?.revision !== 102) return;

              if (firstHook) {
                firstHook = false;
                inspect("first hook", value.revision);
              }

              if (watch.callback !== application) return;
              inspect("hook", value.revision);
              // Return normally and let Apollo decide whether to deliver its
              // original payload. The nested write uses no outer hook.
              reenter();
            },
          });
        } else write(102);
      } catch (cause) {
        failure = cause;
      } finally {
        probe?.mockRestore();
      }

      expect(entered).toBe(true);
      if (delayed) expect(delayedReads).toBe(2);
      expect(current()).toBe(103);

      if (cached) {
        // Apollo's active memoized Watch can reject recursive recomputation
        // after the normalized write. No application return is inferred here.
        expect(returned).toBe(false);
        expect(failure).toBe(nestedError);
        expect(failure).toMatchObject({ message: "already recomputing" });
      } else {
        expect(failure).toBeUndefined();
        expect(returned).toBe(true);
        for (const read of readers) read();

        if (readers.length) {
          // A display Watch can start a check even before its base diff is
          // admitted. A superseded base alone must never create a Store commit.
          const superseded = !earlier && delayed;
          const prior = starts.filter(({ revision }) => revision === 102);
          const newer = starts.filter(({ revision }) => revision === 103);
          const owners = (round: typeof starts) => round.map(({ reader }) => reader).sort();

          expect(owners(newer)).toStrictEqual([0, 1]);

          if (!superseded) expect(owners(prior)).toStrictEqual([0, 1]);
          else expect(new Set(owners(prior)).size).toBe(prior.length);

          expect(starts).toStrictEqual([...prior, ...newer]);

          // Capture the live revision at each application boundary, separately
          // from the payload Apollo saved before calling the update hook.
          const outward = trace.filter(({ source }) => source !== "nested return");
          const revisions = superseded ? [103] : [102, 103];

          expect(outward.map(({ live }) => live)).toStrictEqual(
            hook ? [102, 102, 103, 103] : revisions,
          );

          // The nested broadcast is inside the outer signal batch. The two
          // computed commit observers receive the single surviving snapshot.
          expect(history).toStrictEqual([[103], [103]]);
          latest.resolve();
          await bounded(Promise.all(ready.map((wait) => wait())));
          settled = true;
          for (const read of readers) read();
          old.resolve();
          const results = await bounded(Promise.allSettled(checks));

          expect(results).toHaveLength(starts.length);

          for (const [index, result] of results.entries()) {
            const check = starts[index];

            if (!check) throw new Error("Lost application check ownership");

            if (check.revision === 102 && check.reader === 1) {
              if (result.status !== "rejected") throw new Error("Lost late application rejection");

              expect(result.reason).toBe(rejection);
            } else {
              if (result.status !== "fulfilled" || !("value" in result.value))
                throw new Error("Lost the original application result");

              expect(result.value.value.data?.revision).toBe(check.revision);
            }
          }

          await new Promise<void>((resolve) => setImmediate(resolve));
          for (const read of readers) read();
        }
      }

      active = false;

      // Check a fresh revision and then a genuine return to the original
      // revision, independently of any older payload Apollo delivered.
      for (const revision of [104, 102]) {
        write(revision);
        expect(current()).toBe(revision);
        await bounded(Promise.all(ready.map((wait) => wait())));
        for (const read of readers) read();
      }

      for (const commits of history) {
        const newer = commits.indexOf(103);

        if (!cached) expect(newer).toBeGreaterThanOrEqual(0);
        if (newer >= 0) expect(commits.slice(newer)).toStrictEqual([103]);
      }

      expect(network).toBe(0);
      return trace;
    } finally {
      active = false;
      observing = false;
      for (const stop of stops) stop();
      old.resolve();
      latest.resolve();
      await bounded(Promise.allSettled(checks));
    }
  };

  const native = await run(new InMemoryCache(options));

  try {
    const actual = await run(new GraphQLNativeOptimismCache(options));

    expect(actual).toStrictEqual(native);
  } catch (cause) {
    process.stderr.write("Apollo reference " + JSON.stringify({ mode, native }) + "\n");
    throw cause;
  }

  const initial = delayed && !earlier ? 103 : 102;

  expect(native[0]).toStrictEqual({
    source: hook ? "first hook" : "Watch",
    payload: initial,
    live: initial,
  });
  expect(native.slice(-2)).toStrictEqual([
    { source: "Watch", payload: 104, live: 104 },
    { source: "Watch", payload: 102, live: 102 },
  ]);

  if (!cached) {
    expect(native).toContainEqual({ source: "nested return", payload: 103, live: 103 });
    expect(native).toContainEqual({ source: "Watch", payload: 103, live: 103 });

    if (hook)
      expect(native.slice(0, -2)).toContainEqual({ source: "Watch", payload: 102, live: 103 });
  }
});

test.each(["once", "veto", "hook", "both", "multiple", "repeated", "nested", "modify"] as const)(
  "an early selection failure preserves Apollo delivery and error identity: %s",
  async (mode) => {
    type Selected = { state: { __typename: "MutationState"; id: string; shade: string } };
    type Narrow = { state: { __typename: "MutationState"; id: string; revision: number } };
    const selected = parse(
      "query PolicySelection { state { __typename id shade: derivedColor } }",
    ) as TypedDocumentNode<Selected, EmptyVariables>;
    const peer = parse(
      "query SecondSelection { state { __typename id shade: derivedColor } }",
    ) as TypedDocumentNode<Selected, EmptyVariables>;
    const earlier = parse(
      "query EarlierPolicy { state { __typename id revision } }",
    ) as TypedDocumentNode<Narrow, EmptyVariables>;
    const selection = new Error("Selection failed");
    const peerFailure = new Error("Second selection failed");
    const hook = new Error("Application hook failed");
    const nested = new Error("Nested selection failed");
    const interrupt = mode === "hook" || mode === "both" || mode === "multiple";
    const attempts: number[] = [];
    const hooks: number[] = [];
    const deliveries: number[] = [];
    const failures: unknown[] = [];
    const cache = new GraphQLNativeOptimismCache({
      resultCaching: mode === "once",
      typePolicies: {
        MutationState: {
          fields: {
            derivedColor: {
              read(_stored: unknown, { readField }) {
                // The earlier Watch never selects this field and the checked
                // document depends on revision only through this application read.
                const revision = readField<number>("revision");

                if (revision === 102 || (mode === "nested" && revision === 103)) {
                  const first = !attempts.includes(revision);

                  attempts.push(revision);

                  if (mode !== "hook" && (first || mode === "repeated"))
                    throw revision === 102 ? selection : nested;

                  if (mode === "multiple" && attempts.length === 2) throw peerFailure;
                }

                return "shade-" + revision;
              },
            },
          },
        },
      },
    });
    const client = createGraphQLClient({
      link: new ApolloLink(
        () =>
          new Observable((observer) => {
            observer.error(new Error("Unexpected policy network request"));
          }),
      ),
      nativeCache: { cache, fetchPolicy: "cache-first" },
    });

    clients.push(client);
    const write = (revision: number) =>
      cache.writeQuery({
        query: earlier,
        data: { state: { __typename: "MutationState", id: "errors", revision } },
      });

    write(2);
    const first = (diff: Cache.DiffResult<Narrow>) => {
      const revision = diff.result?.state?.revision;

      if (revision !== undefined && revision !== 2) deliveries.push(revision);
    };
    const stop = cache.watch<Narrow, EmptyVariables>({
      query: earlier,
      optimistic: false,
      immediate: true,
      callback: first,
    });
    const contracts = [0, 1].map((index) =>
      defineContract({
        namespace: "selection-errors-" + index,
        operations: {
          selected: client.query({
            name: "selection.selected-" + index,
            document: mode === "multiple" && index === 1 ? peer : selected,
            key: () => "selected",
          }),
          revision: client.query({
            name: "selection.revision-" + index,
            document: earlier,
            key: () => "revision",
          }),
        },
      }),
    );

    type Api = ImportedApi<(typeof contracts)[number]>;
    const views: ReturnType<Api["selected"]>[] = [];
    const revisions: ReturnType<Api["revision"]>[] = [];
    let unsubscribe: (() => void) | undefined;

    try {
      mountQueryOwners(
        contracts.map((contract) => (owner) => {
          const graph = createGraphQLNativeOptimismGraph({ contract });
          const api = bindOwner(owner, graph, contract);

          graphs.add(graph);
          views.push(api.selected({}));
          revisions.push(api.revision({}));
        }),
      );
      await bounded(Promise.all([...views, ...revisions].map((view) => view.ready)));
      const raw = revisions[0]?.source;

      if (!raw) throw new Error("Missing the narrow Store");

      const current = () => revisions.map((view) => view.source?.value.get()?.data?.state.revision);
      const visible = () => views.map((view) => view.value()?.data?.state.shade);
      const hookSamples: unknown[] = [];

      expect(current()).toStrictEqual([2, 2]);
      expect(visible()).toStrictEqual(["shade-2", "shade-2"]);

      if (mode === "nested")
        unsubscribe = subscribe(raw.value, (value) => {
          if (value?.data?.state.revision !== 102) return;

          try {
            write(103);
          } catch (cause) {
            failures.push(cause);
          }
        });

      try {
        if (mode === "modify") {
          cache.modify({
            id: "MutationState:errors",
            fields: { revision: () => 102 },
          });
        } else {
          cache.batch({
            update: () => write(102),
            onWatchUpdated(watch, diff) {
              if (watch.callback !== first) return;
              const data = diff.result as Narrow | undefined;

              if (data?.state.revision !== 102) return;
              hooks.push(data.state.revision);
              hookSamples.push({
                raw: current(),
                cache: cache.readQuery({ query: earlier })?.state.revision,
                failures: [...attempts],
              });
              if (interrupt) throw hook;
              if (mode === "veto") return false;
            },
          });
        }
      } catch (cause) {
        failures.push(cause);
      }

      const reads = mode === "multiple" ? [102, 102] : [102];

      expect(hooks).toStrictEqual(mode === "modify" ? [] : [102]);
      expect(hookSamples).toStrictEqual(
        mode === "modify" ? [] : [{ raw: [102, 102], cache: 102, failures: reads }],
      );
      expect(deliveries).toStrictEqual(
        interrupt || mode === "veto" ? [] : mode === "nested" ? [102, 103] : [102],
      );
      expect(failures).toHaveLength(mode === "nested" ? 2 : 1);

      if (mode === "both" || mode === "multiple") {
        const [error] = failures;

        expect(error).toBeInstanceOf(AggregateError);
        if (!(error instanceof AggregateError)) throw error;

        const errors = error.errors;

        expect(errors).toHaveLength(mode === "multiple" ? 3 : 2);
        expect(errors[0]).toBe(hook);
        expect(errors[1]).toBe(selection);
        if (mode === "multiple") expect(errors[2]).toBe(peerFailure);
      } else {
        if (mode === "nested") expect(failures[0]).toBe(nested);
        expect(failures.at(-1)).toBe(mode === "hook" ? hook : selection);
      }

      if (mode === "repeated") expect(attempts.length).toBeGreaterThan(1);

      if (mode === "nested") {
        expect(cache.readQuery({ query: earlier })?.state.revision).toBe(103);
        expect(current()).toStrictEqual([103, 103]);
      }

      write(104);
      expect(deliveries.at(-1)).toBe(104);
      expect(current()).toStrictEqual([104, 104]);
      expect(visible()).toStrictEqual(["shade-104", "shade-104"]);
    } finally {
      unsubscribe?.();
      stop();
    }
  },
);

test.each([
  "cached hook",
  "uncached hook",
  "cached Watch",
  "uncached Watch",
  "cached layered hook",
  "uncached layered hook",
  "cached layered Watch",
  "uncached layered Watch",
  "cached later matching Watch",
  "uncached later matching Watch",
  "cached later narrow Watch",
  "uncached later narrow Watch",
  "cached later matching hook",
  "uncached later matching hook",
  "cached later narrow hook",
  "uncached later narrow hook",
  "cached direct earlier matching Watch",
  "cached direct later matching Watch",
  "cached direct earlier narrow Watch",
  "cached direct later narrow Watch",
  "cached direct earlier matching hook",
  "cached direct later matching hook",
  "cached direct earlier narrow hook",
  "cached direct later narrow hook",
] as const)("an ordinary refill reaches both checked readers before the first %s", async (mode) => {
  type Data = {
    state: { __typename: "MutationState"; id: string; shade: string; revision: number };
  };
  const document = parse(
    "query RefilledState { state { __typename id shade: color revision } }",
  ) as TypedDocumentNode<Data, EmptyVariables>;
  const earlier = parse("query EarlierRevision { state { revision } }");
  const unrelated: TypedDocumentNode<{ otherRevision: number }, EmptyVariables> = parse(
    "query UnrelatedLayer { otherRevision }",
  );
  const layered = mode.includes("layered");
  const direct = mode.includes("direct");
  const later = mode.includes("later");
  const matching = mode.includes("matching");
  const cache = new GraphQLNativeOptimismCache(
    mode.startsWith("uncached") ? { resultCaching: false } : {},
  );
  let network = 0;
  const client = createGraphQLClient({
    link: new ApolloLink(
      () =>
        new Observable((observer) => {
          network++;
          observer.error(new Error("The refill escaped the cache"));
        }),
    ),
    nativeCache: { cache, fetchPolicy: "cache-first" },
  });

  clients.push(client);
  const refill = (revision: number) =>
    cache.writeQuery({
      query: document,
      data: { state: { __typename: "MutationState", id: "subscriber", shade: "red", revision } },
    });

  refill(2);
  const releases = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const starts: number[] = [];
  const contracts = releases.map((release, index) =>
    defineContract({
      namespace: "refill-" + index,
      operations: {
        state: client.query({
          name: "refill.state-" + index,
          document,
          key: () => "state",
          validation: {
            output: {
              "~standard": {
                version: 1 as const,
                vendor: "checked-refill",
                validate(input: unknown) {
                  const value = input as GraphQLResult<Data>;

                  if (value.data?.state.revision !== 102) return { value };
                  starts.push(index);
                  return release.promise.then(() => ({ value }));
                },
              },
            },
          },
        }),
      },
    }),
  );
  const pairs = contracts.map((contract) => {
    const graph = createGraphQLNativeOptimismGraph({ contract });

    graphs.add(graph);
    return { contract, graph };
  });

  type View = ReturnType<ImportedApi<(typeof contracts)[number]>["state"]>;
  const views: View[] = [];
  const deliveries: string[] = [];
  const observe = (source: string, revision: number | undefined) => {
    if (revision !== 102) return;
    deliveries.push(source);
    expect(cache.readQuery({ query: document })?.state.revision).toBe(102);

    for (const view of views) {
      expect(view.source?.value.get()?.data?.state.revision).toBe(102);
      expect(view.status()).toBe("validating");
      expect(view.value()).toBeUndefined();
    }

    expect([...starts].sort()).toStrictEqual([0, 1]);
  };
  const first = (event: Cache.DiffResult<{ state: { revision: number } }>) =>
    observe("Watch", event.result?.state?.revision);

  const applicationWatch = () =>
    cache.watch<{ state: { revision: number } }, EmptyVariables>({
      query: matching ? document : earlier,
      optimistic: false,
      immediate: true,
      callback: first,
    });
  let stop = later ? undefined : applicationWatch();

  try {
    mountQueryOwners(
      pairs.map(({ graph, contract }) => (owner) => {
        views.push(bindOwner(owner, graph, contract).state({}));
      }),
    );
    expect(views).toHaveLength(2);
    await bounded(Promise.all(views.map((view) => view.ready)));

    const raw = () => views.map((view) => view.source?.value.get()?.data?.state.revision);
    const checked = () => views.map((view) => view.value()?.data?.state.revision);

    expect(raw()).toStrictEqual([2, 2]);
    expect(checked()).toStrictEqual([2, 2]);

    // Both base Watches have delivered 2 before this application Watch joins.
    // Its unchanged initial delivery cannot admit the next write.
    if (later) stop = applicationWatch();

    if (layered) {
      cache.recordOptimisticTransaction((layer) => {
        layer.writeQuery({ query: unrelated, data: { otherRevision: 73 } });
      }, "unrelated-refill");
    }

    if (!direct)
      expect(cache.evict({ id: "MutationState:subscriber", fieldName: "color" })).toBe(true);

    expect(cache.diff({ query: document, optimistic: false }).complete).toBe(direct);
    expect(raw()).toStrictEqual([2, 2]);
    expect(checked()).toStrictEqual([2, 2]);

    if (layered) {
      expect(cache.readQuery({ query: unrelated, optimistic: true })).toStrictEqual({
        otherRevision: 73,
      });
      expect(cache.readQuery({ query: unrelated, optimistic: false })).toBeNull();
    }

    expect(starts).toStrictEqual([]);

    if (mode.endsWith("hook")) {
      cache.batch({
        update: () => refill(102),
        onWatchUpdated(watch, diff) {
          const data = diff.result as Data | undefined;

          if (later && data?.state?.revision === 102 && !deliveries.length)
            observe("first hook", data.state.revision);

          if (watch.callback === first) observe("hook", data?.state?.revision);
        },
      });
      expect(deliveries).toStrictEqual(later ? ["first hook", "hook", "Watch"] : ["hook", "Watch"]);
    } else {
      refill(102);
      expect(deliveries).toStrictEqual(["Watch"]);
    }

    for (const [index, release] of releases.entries()) {
      const view = views[index];

      if (!view) throw new Error("Missing mounted refill reader");
      expect(view.status()).toBe("validating");
      release.resolve();
      await bounded(observed(view.status, (status) => status === "ready"));
      expect(view.value()?.data?.state.revision).toBe(102);

      if (index === 0) {
        expect(views[1]?.status()).toBe("validating");
        expect(views[1]?.value()).toBeUndefined();
      }
    }

    expect([...starts].sort()).toStrictEqual([0, 1]);
    expect(raw()).toStrictEqual([102, 102]);
    expect(checked()).toStrictEqual([102, 102]);

    if (layered)
      expect(cache.readQuery({ query: unrelated, optimistic: true })).toStrictEqual({
        otherRevision: 73,
      });

    expect(network).toBe(0);
  } finally {
    for (const release of releases) release.resolve();
    stop?.();
    if (layered) cache.removeOptimistic("unrelated-refill");
  }
});

test.each(["retire A", "replace A with C", "replace A with C and reject C"] as const)(
  "an earlier narrow Watch sees live B when a sampled reader leaves: %s",
  async (mode) => {
    type Data = {
      state: { __typename: "MutationState"; id: string; shade: string; revision: number };
    };
    const document = parse(
      "query RetirementWrite { state { __typename id shade: color revision } }",
    ) as TypedDocumentNode<Data, EmptyVariables>;
    const earlier = parse("query RetirementBoundary { state { revision } }");
    const cache = new GraphQLNativeOptimismCache();
    let network = 0;
    const client = createGraphQLClient({
      link: new ApolloLink(
        () =>
          new Observable((observer) => {
            network++;
            observer.error(new Error("The replacement escaped the cache"));
          }),
      ),
      nativeCache: { cache, fetchPolicy: "cache-first" },
    });

    clients.push(client);
    const write = (revision: number) =>
      cache.writeQuery({
        query: document,
        data: { state: { __typename: "MutationState", id: "cohort", shade: "red", revision } },
      });

    write(2);
    const gate = Promise.withResolvers<void>();
    const gateC = Promise.withResolvers<void>();
    const rejectionC = new Error("The resumed cohort view rejected 102");
    const rejectsC = mode === "replace A with C and reject C";
    const initialC: number[] = [];
    let checksB = 0;
    let checksC = 0;
    let resuming = false;
    let retirement: Promise<void> | undefined;

    const acquire = (label: "A" | "B" | "C") => {
      // Distinct documents keep the first internal sample local to A. B also
      // selects color, which the earlier application Watch never reads.
      const selection = parse(
        "query Cohort" + label + " { state { __typename id shade: color revision } }",
      ) as TypedDocumentNode<Data, EmptyVariables>;
      const contract = defineContract({
        namespace: "cohort-" + label,
        operations: {
          state: client.query({
            name: "cohort.state-" + label,
            document: selection,
            key: () => "state",
            validation: {
              output: {
                "~standard": {
                  version: 1 as const,
                  vendor: "checked-cohort",
                  validate(input: unknown) {
                    const value = input as GraphQLResult<Data>;

                    if (value.data?.state.revision !== 102) return { value };

                    if (label === "B") {
                      checksB++;
                      return gate.promise.then(() => ({ value }));
                    }

                    if (label === "C" && rejectsC) {
                      checksC++;
                      return gateC.promise.then(() => ({ value }));
                    }

                    return { value };
                  },
                },
              },
            },
          }),
        },
      });
      const graph = createGraphQLNativeOptimismGraph({ contract });
      const owner = mountQueryOwners().owners[0];

      graphs.add(graph);

      if (!owner) throw new Error("Missing the mounted cohort reader");
      const view = bindOwner(owner, graph, contract).state({});

      return { owner, view, selection };
    };
    const first = acquire("A");

    await bounded(first.view.ready);
    expect(first.view.value()?.data?.state.revision).toBe(2);
    const joining = mode === "retire A" ? undefined : acquire("C");

    if (joining) {
      await bounded(joining.view.ready);
      expect(joining.view.value()?.data?.state.revision).toBe(2);
      joining.owner.suspend();
    }

    // Register the outward Watch after A's readers and before either Watch of B.
    const boundary: unknown[] = [];
    const beforeRetirement: unknown[] = [];
    const order: string[] = [];
    const original = cache.diff.bind(cache);
    const diffs = spyOn(cache, "diff");
    let recording = false;
    let survivor: typeof first | undefined;

    const stop = cache.watch<{ state: { revision: number } }, EmptyVariables>({
      query: earlier,
      optimistic: false,
      immediate: true,
      callback(event) {
        if (!recording) return;
        const view = survivor?.view;

        order.push("outward");
        const live = view?.source?.value.get()?.data?.state;
        const status = view?.status();
        const visible = view?.value();
        const checkedC =
          rejectsC && joining
            ? {
                status: joining.view.status(),
                value: joining.view.value(),
                error: joining.view.error(),
                checks: checksC,
              }
            : undefined;

        boundary.push({
          revision: event.result?.state?.revision,
          retired: first.owner.signal.aborted,
          order: [...order],
          initialC: [...initialC],
          joinedRevision: joining?.view.source?.value.get()?.data?.state.revision,
          ...(rejectsC && { checkedC }),
          live: live && { ...live },
          status,
          visible,
          checksB,
        });
      },
    });

    try {
      const second = acquire("B");

      survivor = second;
      await bounded(second.view.ready);
      expect(second.view.value()?.data?.state.revision).toBe(2);

      type IncrementalDiff = Record<
        Extract<keyof Parameters<InMemoryCache["write"]>[0], symbol>,
        DiffIncrementalInfo | undefined
      >;

      // The narrow Watch diff runs before Apollo calls onWatchUpdated. In that
      // hook Hesperia applies A's queued delivery, then reads B's missing selection.
      // Retire A in B's real selection read, before its result can reach B.
      function observeDiff<T, V extends OperationVariables>(
        options: Cache.DiffOptions<T, V> & IncrementalDiff,
      ): Cache.InternalDiffResultWithDataState<T>;
      function observeDiff<T, V extends OperationVariables>(
        options: Cache.DiffOptions<T, V>,
      ): Cache.DiffResult<T>;
      function observeDiff(
        options: Cache.DiffOptions,
      ): Cache.DiffResult<unknown> | Cache.InternalDiffResultWithDataState<unknown> {
        const diff = original<{ state?: { revision?: number } }>(options);

        const revision = diff.result?.state?.revision;

        if (!recording || !diff.complete || revision !== 102 || options.optimistic) return diff;

        if ("callback" in options) {
          if (options.query === earlier) order.push("narrow diff");

          // C's own immediate Watch initializes it separately on resume.
          if (
            resuming &&
            options.query === joining?.selection &&
            "immediate" in options &&
            options.immediate
          ) {
            initialC.push(revision);
            order.push("C initial");
          }

          return diff;
        }

        if (options.query !== second.selection || retirement) return diff;
        const a = first.view.source?.value.get()?.data?.state.revision;
        const b = second.view.source?.value.get()?.data?.state.revision;

        beforeRetirement.push({ first: a, second: b });
        if (a !== 102 || b !== 2) return diff;
        order.push("B selection");
        retirement = first.owner.dispose();

        if (joining) {
          resuming = true;

          try {
            joining.owner.resume();
          } finally {
            resuming = false;
          }
        }

        return diff;
      }

      diffs.mockImplementation(observeDiff);

      recording = true;
      write(102);
      recording = false;

      // Both snapshots were taken inside the broadcast. Include B's first
      // delivery even if the setup was missed or its own later Watch repaired it.
      expect({ beforeRetirement, boundary }).toStrictEqual({
        beforeRetirement: [{ first: 102, second: 2 }],
        boundary: [
          {
            revision: 102,
            retired: true,
            order: joining
              ? ["narrow diff", "B selection", "C initial", "outward"]
              : ["narrow diff", "B selection", "outward"],
            initialC: joining ? [102] : [],
            joinedRevision: joining ? 102 : undefined,
            ...(rejectsC && {
              checkedC: { status: "validating", value: undefined, error: undefined, checks: 1 },
            }),
            checksB: 1,
            live: { __typename: "MutationState", id: "cohort", shade: "red", revision: 102 },
            status: "validating",
            visible: undefined,
          },
        ],
      });

      if (!retirement) throw new Error("The sampled reader did not retire");
      await bounded(retirement);
      retirement = undefined;

      const assertRejectedC = () => {
        if (!joining) throw new Error("Missing the resumed cohort reader");
        expect(joining.view.status()).toBe("failed");
        expect(joining.view.error()).toBe(rejectionC);
        expect(joining.view.value()).toBeUndefined();
        expect(joining.view.source?.value.get()?.data?.state.revision).toBe(102);
      };

      if (rejectsC) {
        if (!joining) throw new Error("Missing the resumed cohort reader");
        gateC.reject(rejectionC);
        await bounded(observed(joining.view.status, (status) => status === "failed"));
        assertRejectedC();
        expect(second.view.source?.value.get()?.data?.state.revision).toBe(102);
        expect(second.view.status()).toBe("validating");
        expect(second.view.value()).toBeUndefined();
        expect(second.view.error()).toBeUndefined();
      }

      gate.resolve();
      await bounded(observed(second.view.status, (status) => status === "ready"));
      expect(second.view.value()?.data?.state.revision).toBe(102);

      if (rejectsC) assertRejectedC();
      else if (joining) {
        await bounded(observed(joining.view.value, (next) => next?.data?.state.revision === 102));
        expect(joining.view.source?.value.get()?.data?.state.revision).toBe(102);
      }

      write(103);
      await bounded(observed(second.view.value, (value) => value?.data?.state.revision === 103));

      if (joining) {
        await bounded(observed(joining.view.value, (next) => next?.data?.state.revision === 103));

        if (rejectsC) {
          expect(joining.view.source?.value.get()?.data?.state.revision).toBe(103);
          expect(joining.view.status()).toBe("ready");
          expect(joining.view.error()).toBeUndefined();
        }
      }

      expect(checksB).toBe(1);
      expect(checksC).toBe(rejectsC ? 1 : 0);
      expect(initialC).toStrictEqual(joining ? [102] : []);
      expect(network).toBe(0);
    } finally {
      recording = false;
      diffs.mockRestore();
      stop();
      gate.resolve();
      gateC.resolve();
      if (retirement) await bounded(retirement);
    }
  },
);
