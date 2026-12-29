import { InMemoryCache } from "@apollo/client";
import { ApolloLink } from "@apollo/client/link";
import type { TypedDocumentNode } from "@apollo/client";
import { HttpLink } from "@apollo/client/link/http";
import { GraphQLWsLink } from "@apollo/client/link/subscriptions";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { createClient } from "graphql-ws";
import { getOperationAST, parse } from "graphql";
import { affects, createGraph, defineContract } from "aeolia";
import { createGraphQLClient } from "@hesperia/graphql/client";
import type { GraphQLResult } from "@hesperia/graphql/client";
import type { Owner } from "hesperia/runtime";
import { withAeolia } from "hesperia/aeolia";

type EmptyVariables = Record<string, never>;

type PartialData = {
  readonly partial: { readonly ok: string; readonly broken: string | null };
};

type IncrementalBoardData = {
  readonly incrementalBoard: {
    readonly items: readonly {
      readonly id: string;
      readonly title: string;
      readonly details: string;
    }[];
  };
};

type StateData = {
  readonly state: {
    readonly __typename: "MutationState";
    readonly revision: number;
    readonly writes: readonly string[];
  };
};

type NativeCacheInput = { readonly scope: "shared" | "invalid" };

export type NativeCacheConsumerName = "first" | "second";

interface NativeCacheOwnerSnapshot {
  readonly state: string;
  readonly committed: boolean;
}

type NativeCacheIssueSnapshot =
  | { readonly kind: "schema"; readonly messages: readonly string[] }
  | { readonly kind: "processing"; readonly message: string; readonly causeMatches: boolean }
  | { readonly kind: "unknown" };

export interface NativeCacheSnapshot {
  readonly watchStarts: number;
  readonly watchStops: number;
  readonly activeWatches: number;
  readonly inputValidationCalls: number;
  readonly keyCalls: number;
  readonly pendingValidation: boolean;
  readonly owners: Readonly<Record<NativeCacheConsumerName, NativeCacheOwnerSnapshot>>;
  readonly issues: Readonly<Record<NativeCacheConsumerName, NativeCacheIssueSnapshot | null>>;
  readonly cachedState: StateData | null;
}

type WriteVariables = { readonly value: string };

type FailedWriteData = {
  readonly writeThenFail: { readonly value: string; readonly failure: string | null } | null;
};

type SuccessfulWriteData = {
  readonly writeThenFail: { readonly value: string } | null;
};

type GateData = { readonly waitAtGate: string };

type NativeEventsData = {
  readonly events: {
    readonly sequence: number;
    readonly value: string;
    readonly broken: string | null;
    readonly fatal: string;
  };
};

type NativeEventsVariables = { readonly id: string };

const session = new URLSearchParams(globalThis.location.search).get("session");

if (!session) throw new Error("The GraphQL browser fixture requires a session query parameter");

const partialDocument = parse(`
  query BrowserPartial {
    partial {
      ok
      broken
    }
  }
`) as TypedDocumentNode<PartialData, EmptyVariables>;

const incrementalBoardDocument = parse(`
  query BrowserIncrementalBoard {
    incrementalBoard {
      items @stream(initialCount: 1, label: "browser-board-items") {
        id
        title
        ... @defer(label: "browser-item-details") {
          details
        }
      }
    }
  }
`) as TypedDocumentNode<IncrementalBoardData, EmptyVariables>;

const stateDocument = parse(`
  query BrowserState {
    state {
      __typename
      revision
      writes
    }
  }
`) as TypedDocumentNode<StateData, EmptyVariables>;

const nativeCacheProcessingFault = new Error("fixture native cache processing fault");
let nativeCacheInputValidationCalls = 0;
let nativeCacheKeyCalls = 0;
let releasePendingNativeCacheValidation: (() => void) | undefined;

const nativeCacheInputSchema: StandardSchemaV1<NativeCacheInput, EmptyVariables> = {
  "~standard": {
    version: 1,
    vendor: "hesperia-browser-graphql",
    validate(input) {
      nativeCacheInputValidationCalls++;

      if (
        typeof input !== "object" ||
        input === null ||
        !("scope" in input) ||
        input.scope !== "shared"
      )
        return { issues: [{ message: "fixture native cache input rejected" }] };

      return { value: {} };
    },
  },
};

const nativeCacheOutputSchema: StandardSchemaV1<
  GraphQLResult<StateData>,
  GraphQLResult<StateData>
> = {
  "~standard": {
    version: 1,
    vendor: "hesperia-browser-graphql",
    validate(result) {
      if (!isStateResult(result))
        return { issues: [{ message: "fixture native cache state envelope required" }] };

      const revision = result.data?.state.revision;

      if (revision === 1)
        return { issues: [{ message: "fixture native cache schema rejected revision 1" }] };

      if (revision === 2) throw nativeCacheProcessingFault;

      if (revision === 5)
        return new Promise<StandardSchemaV1.Result<GraphQLResult<StateData>>>((resolve) => {
          releasePendingNativeCacheValidation = () => resolve({ value: result });
        });

      return { value: result };
    },
  },
};

const nativeCache = new InMemoryCache();
const nativeCacheWatchCounts = countCacheWatches(nativeCache);

nativeCache.writeQuery<StateData, EmptyVariables>({
  query: stateDocument,
  variables: {},
  data: { state: { __typename: "MutationState", revision: 0, writes: [] } },
});

const failedWriteDocument = parse(`
  mutation BrowserFailedWrite($value: String!) {
    writeThenFail(value: $value) {
      value
      failure
    }
  }
`) as TypedDocumentNode<FailedWriteData, WriteVariables>;

const successfulWriteDocument = parse(`
  mutation BrowserSuccessfulWrite($value: String!) {
    writeThenFail(value: $value) {
      value
    }
  }
`) as TypedDocumentNode<SuccessfulWriteData, WriteVariables>;

const gateDocument = parse(`
  mutation BrowserWaitAtGate($id: ID!) {
    waitAtGate(id: $id)
  }
`) as TypedDocumentNode<GateData, { readonly id: string }>;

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

const subscriptionWsUrl = new URLSearchParams(globalThis.location.search).get("subscription-ws");
const subscriptionSocket = subscriptionWsUrl
  ? createClient({ url: subscriptionWsUrl, connectionParams: { session }, lazy: false })
  : undefined;
const subscriptionLink = subscriptionSocket ? new GraphQLWsLink(subscriptionSocket) : undefined;
const httpLink = new HttpLink({ uri: "/__graphql-native/graphql" });
const graphqlLink = subscriptionLink
  ? ApolloLink.split(
      (operation) =>
        getOperationAST(operation.query, operation.operationName)?.operation === "subscription",
      subscriptionLink,
      httpLink,
    )
  : httpLink;

const graphql = createGraphQLClient({
  link: graphqlLink,
  context: { headers: { "x-fixture-session": session } },
});

const nativeGraphql = createGraphQLClient({
  link: new HttpLink({ uri: "/__graphql-native/graphql" }),
  context: { headers: { "x-fixture-session": session } },
  nativeCache: { cache: nativeCache },
});

const incrementalGraphql = createGraphQLClient({
  link: new HttpLink({ uri: "/__graphql-native/graphql-incremental" }),
  context: { headers: { "x-fixture-session": session } },
  experimentalIncremental: { profile: "graphql17-v0.2" },
});

const partial = graphql.query({
  name: "browser.graphql.partial",
  document: partialDocument,
  key: () => "partial",
  revalidateAfterMs: 60_000,
});

const state = graphql.query({
  name: "browser.graphql.state",
  document: stateDocument,
  key: () => "state",
  revalidateAfterMs: 60_000,
});

const nativeState = nativeGraphql.query({
  name: "browser.graphql.native-state",
  document: stateDocument,
  key: () => {
    nativeCacheKeyCalls++;

    return "native-state";
  },
  revalidateAfterMs: 60_000,
  validation: { input: nativeCacheInputSchema, output: nativeCacheOutputSchema },
});

const incrementalBoard = incrementalGraphql.query({
  name: "browser.graphql.incremental-board",
  document: incrementalBoardDocument,
  key: () => "incremental-board",
  revalidateAfterMs: 60_000,
});

const failedWrite = graphql.mutation({
  name: "browser.graphql.failed-write",
  document: failedWriteDocument,
  affects: [
    affects(state, {
      select: () => ({}),
      on: "revalidate",
      optimistic: (): GraphQLResult<StateData> => ({
        data: {
          state: { __typename: "MutationState", revision: 1, writes: ["predicted-failed-write"] },
        },
      }),
    }),
  ],
});

const successfulWrite = graphql.mutation({
  name: "browser.graphql.successful-write",
  document: successfulWriteDocument,
  affects: [
    affects(state, {
      select: () => ({}),
      on: "revalidate",
      optimistic: (): GraphQLResult<StateData> => ({
        data: {
          state: {
            __typename: "MutationState",
            revision: 1,
            writes: ["predicted-successful-write"],
          },
        },
      }),
    }),
  ],
});

const waitAtGate = graphql.mutation({
  name: "browser.graphql.wait-at-gate",
  document: gateDocument,
  affects: [],
});

const browserEventsNone = graphql.subscription({
  name: "browser.graphql.events.none",
  document: nativeEventsDocument,
  key: ({ id }) => `browser-events/none/${id}`,
});

const browserEventsAll = graphql.subscription({
  name: "browser.graphql.events.all",
  document: nativeEventsDocument,
  key: ({ id }) => `browser-events/all/${id}`,
  errorPolicy: "all",
});

const browserEventsIgnore = graphql.subscription({
  name: "browser.graphql.events.ignore",
  document: nativeEventsDocument,
  key: ({ id }) => `browser-events/ignore/${id}`,
  errorPolicy: "ignore",
});

const contract = defineContract({
  namespace: "browser-graphql-native",
  operations: {
    partial,
    state,
    nativeState,
    incrementalBoard,
    failedWrite,
    successfulWrite,
    waitAtGate,
    browserEventsNone,
    browserEventsAll,
    browserEventsIgnore,
  },
});
const graph = createGraph({ contract });

export const api = withAeolia(graph, contract);

type NativeCacheQueryView = ReturnType<typeof api.nativeState>;

const nativeCacheOwners = new Map<NativeCacheConsumerName, Owner>();
const nativeCacheViews = new Map<NativeCacheConsumerName, NativeCacheQueryView>();

export function registerNativeCacheOwner(name: NativeCacheConsumerName, owner: Owner): void {
  nativeCacheOwners.set(name, owner);

  owner.onRelease(() => {
    if (nativeCacheOwners.get(name) === owner) nativeCacheOwners.delete(name);

    nativeCacheViews.delete(name);
  });
}

export function registerNativeCacheView(
  name: NativeCacheConsumerName,
  view: NativeCacheQueryView,
): void {
  nativeCacheViews.set(name, view);
}

export function formatNativeCacheIssue(issue: unknown): string {
  return JSON.stringify(snapshotNativeCacheIssue(issue)) ?? "null";
}

export function writeNativeCacheState(revision: number, writes: readonly string[]): void {
  nativeCache.writeQuery<StateData, EmptyVariables>({
    query: stateDocument,
    variables: {},
    data: { state: { __typename: "MutationState", revision, writes: [...writes] } },
  });
}

export function evictNativeCacheState(): void {
  nativeCache.evict({ id: "ROOT_QUERY", fieldName: "state" });
}

function readNativeCacheState(): StateData | null {
  return nativeCache.readQuery<StateData, EmptyVariables>({
    query: stateDocument,
    variables: {},
  });
}

export function releaseNativeCacheValidation(): void {
  const release = releasePendingNativeCacheValidation;

  releasePendingNativeCacheValidation = undefined;
  release?.();
}

export function suspendNativeCacheConsumer(name: NativeCacheConsumerName): void {
  const owner = nativeCacheOwners.get(name);

  if (!owner) throw new Error(`No committed native-cache consumer Owner named ${name}`);

  owner.suspend();
}

export function resumeNativeCacheConsumer(name: NativeCacheConsumerName): void {
  const owner = nativeCacheOwners.get(name);

  if (!owner) throw new Error(`No suspended native-cache consumer Owner named ${name}`);

  owner.resume();
}

export function snapshotNativeCache(): NativeCacheSnapshot {
  return {
    ...nativeCacheWatchCounts,
    inputValidationCalls: nativeCacheInputValidationCalls,
    keyCalls: nativeCacheKeyCalls,
    pendingValidation: releasePendingNativeCacheValidation !== undefined,
    owners: {
      first: snapshotNativeCacheOwner(nativeCacheOwners.get("first")),
      second: snapshotNativeCacheOwner(nativeCacheOwners.get("second")),
    },
    issues: {
      first: snapshotNativeCacheIssue(nativeCacheViews.get("first")?.observationIssue()),
      second: snapshotNativeCacheIssue(nativeCacheViews.get("second")?.observationIssue()),
    },
    cachedState: readNativeCacheState(),
  };
}

export function disposeGraphQL(): void {
  const failures: unknown[] = [];

  for (const release of [
    releaseNativeCacheValidation,
    () => graph.dispose(),
    () => graphql.stop(),
    () => nativeGraphql.stop(),
    () => incrementalGraphql.stop(),
  ]) {
    try {
      release();
    } catch (cause) {
      failures.push(cause);
    }
  }

  if (failures.length > 0)
    throw new AggregateError(
      failures,
      "The GraphQL browser fixture could not stop every operation factory",
    );
}

export async function resetGraphQLGraph(): Promise<void> {
  await graph.reset();
}

export function disposeGraphQLGraph(): void {
  graph.dispose();
}

let subscriptionSocketDisposal: Promise<void> | undefined;

export function disposeGraphQLSocket(): Promise<void> {
  const disposal = subscriptionSocketDisposal ?? Promise.resolve(subscriptionSocket?.dispose());

  subscriptionSocketDisposal = disposal;

  return disposal;
}

function isStateResult(value: unknown): value is GraphQLResult<StateData> {
  if (typeof value !== "object" || value === null || !("data" in value)) return false;

  const data = value.data;

  if (typeof data !== "object" || data === null || !("state" in data)) return false;

  const state = data.state;

  return (
    typeof state === "object" &&
    state !== null &&
    "__typename" in state &&
    state.__typename === "MutationState" &&
    "revision" in state &&
    typeof state.revision === "number" &&
    "writes" in state &&
    Array.isArray(state.writes) &&
    state.writes.every((entry: unknown) => typeof entry === "string")
  );
}

function countCacheWatches(cache: InMemoryCache): {
  watchStarts: number;
  watchStops: number;
  activeWatches: number;
} {
  const counts = { watchStarts: 0, watchStops: 0, activeWatches: 0 };
  const watch = cache.watch.bind(cache);

  cache.watch = ((...args: Parameters<InMemoryCache["watch"]>) => {
    const stop = watch(...args);

    counts.watchStarts++;
    counts.activeWatches++;
    let stopped = false;

    return () => {
      if (stopped) return;

      stopped = true;
      counts.watchStops++;
      counts.activeWatches--;
      stop();
    };
  }) as InMemoryCache["watch"];

  return counts;
}

function snapshotNativeCacheOwner(owner: Owner | undefined): NativeCacheOwnerSnapshot {
  return owner
    ? { state: owner.state, committed: owner.isCommitted() }
    : { state: "absent", committed: false };
}

function snapshotNativeCacheIssue(issue: unknown): NativeCacheIssueSnapshot | null {
  if (typeof issue !== "object" || issue === null || !("kind" in issue)) return null;

  if (issue.kind === "schema" && "issues" in issue && Array.isArray(issue.issues)) {
    return {
      kind: "schema",
      messages: issue.issues.map((entry) =>
        typeof entry === "object" && entry !== null && "message" in entry
          ? String(entry.message)
          : String(entry),
      ),
    };
  }

  if (issue.kind === "processing" && "cause" in issue) {
    const cause = issue.cause;

    return {
      kind: "processing",
      message: cause instanceof Error ? `${cause.name}:${cause.message}` : String(cause),
      causeMatches: cause === nativeCacheProcessingFault,
    };
  }

  return { kind: "unknown" };
}
