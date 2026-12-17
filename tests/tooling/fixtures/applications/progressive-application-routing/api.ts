import { createGraph, createPositionedStream, createQuery, defineContract } from "aeolia";
import type { PositionedStreamEvent, PositionedStreamSource } from "aeolia";
import { withAeolia } from "hesperia/aeolia";
import { apiOrigin } from "./api-base";
import { InMemoryCache } from "@apollo/client";
import type { Cache, OperationVariables, TypedDocumentNode } from "@apollo/client";
import { HttpLink } from "@apollo/client/link/http";
import { parse } from "graphql";
import { createGraphQLClient } from "@hesperia/graphql/client";

interface Message {
  readonly message: string;
}

async function requestMessage(
  resource: "a" | "b",
  id: string,
  abortSignal: AbortSignal,
): Promise<Message> {
  const side = typeof window === "undefined" ? "server" : "browser";
  const url = new URL("/api/progressive/" + resource + "/" + encodeURIComponent(id), apiOrigin);

  url.searchParams.set("side", side);

  const response = await fetch(url, { signal: abortSignal });

  if (!response.ok) throw new Error(await response.text());

  return (await response.json()) as Message;
}

const messageA = createQuery({
  name: "message",
  key: (id: string) => id,
  fetch: (id, { abortSignal }) => requestMessage("a", id, abortSignal),
});
const contractA = defineContract({
  namespace: "progressive-fixture-a",
  operations: { message: messageA },
});
const graphA = createGraph({ contract: contractA });

const messageB = createQuery({
  name: "message",
  key: (id: string) => id,
  fetch: (id, { abortSignal }) => requestMessage("b", id, abortSignal),
});
const contractB = defineContract({
  namespace: "progressive-fixture-b",
  operations: { message: messageB },
});
const graphB = createGraph({ contract: contractB });

export const apiA = withAeolia(graphA, contractA);
export const apiB = withAeolia(graphB, contractB);

const requiredMessage = createQuery({
  name: "message",
  key: (id: string) => id,
  snapshot: false,
  fetch: (id, { abortSignal }) => requestMessage("a", id, abortSignal),
});
const requiredContract = defineContract({
  namespace: "progressive-required-transfer",
  operations: { message: requiredMessage },
});
const requiredGraph = createGraph({ contract: requiredContract });

export const requiredApi = withAeolia(requiredGraph, requiredContract);

export function optionalRequiredMessage(): typeof requiredApi.message | undefined {
  return undefined;
}

interface PositionedFeedInput {
  readonly id: string;
}

interface PositionedFeedEvent {
  readonly message: string;
}

interface PositionedFeedReader {
  readonly id: string;
  readonly inputId: string;
  readonly after: number;
}

interface PositionedFeedReaderState {
  readonly controller: AbortController;
  lastAcknowledged: number;
}

const positionedFeedReaderStates = new WeakMap<object, PositionedFeedReaderState>();

function positionedFeedEndpoint(
  operation: "open" | "acquire" | "release",
  input: PositionedFeedInput,
  side: "server" | "browser",
  after?: number,
  reader?: PositionedFeedReader,
): URL {
  const url = new URL("/api/positioned-feed/" + operation, apiOrigin);

  url.searchParams.set("id", input.id);
  url.searchParams.set("side", side);
  if (after !== undefined) url.searchParams.set("after", String(after));
  if (reader) url.searchParams.set("reader", reader.id);

  return url;
}

const positionedFeedSourceBase = {
  async *open(input, options) {
    const side = typeof window === "undefined" ? "server" : "browser";
    const after = options.after ?? 0;
    const reader = options.reader as PositionedFeedReader | undefined;
    const response = await fetch(positionedFeedEndpoint("open", input, side, after, reader), {
      signal: options.abortSignal,
    });

    if (!response.ok) throw new Error(await response.text());

    const body = (await response.json()) as {
      readonly events: readonly PositionedStreamEvent<number, PositionedFeedEvent>[];
    };

    for (const event of body.events) yield event;
  },
  initialBoundary() {
    return { available: true as const, after: 0 };
  },
  readerLifetime(input, reader, after) {
    const state = positionedFeedReaderStates.get(reader);

    if (!state || reader.inputId !== input.id || reader.after !== after)
      throw new Error("The positioned Feed reader was not issued for this input and boundary");

    return { signal: state.controller.signal };
  },
  validateReader(input, reader, after, _checkpoint, seed) {
    const state = positionedFeedReaderStates.get(reader);

    return Boolean(
      state &&
      !state.controller.signal.aborted &&
      seed !== undefined &&
      reader.inputId === input.id &&
      reader.after === after &&
      state.lastAcknowledged === after,
    );
  },
  isReaderCurrent(input, reader, after) {
    const state = positionedFeedReaderStates.get(reader);

    return Boolean(
      state &&
      !state.controller.signal.aborted &&
      reader.inputId === input.id &&
      reader.after === after,
    );
  },
  acknowledge(input, reader, receipt) {
    const state = positionedFeedReaderStates.get(reader);

    if (
      !state ||
      state.controller.signal.aborted ||
      reader.inputId !== input.id ||
      !Number.isSafeInteger(receipt.position) ||
      receipt.position <= state.lastAcknowledged
    )
      throw new Error("The positioned Feed provider received an invalid fold receipt");

    state.lastAcknowledged = receipt.position;
  },
  releaseReader(input, reader) {
    const state = positionedFeedReaderStates.get(reader);

    if (!state) return;
    state.controller.abort();

    const side = typeof window === "undefined" ? "server" : "browser";
    const response = fetch(positionedFeedEndpoint("release", input, side, reader.after, reader));

    return response.then(async (result) => {
      if (!result.ok) throw new Error(await result.text());
    });
  },
} satisfies PositionedStreamSource<
  PositionedFeedInput,
  PositionedFeedEvent,
  number,
  PositionedFeedReader
>;

const positionedFeedSource = {
  ...positionedFeedSourceBase,
  acquireReader(request) {
    const side = typeof window === "undefined" ? "server" : "browser";
    const after = request.checkpoint.boundary.after;
    const url = positionedFeedEndpoint("acquire", request.input, side, after);

    // The provider request can finish after local cancellation, so the framework must release a late lease.
    let revoked = request.signal.aborted;
    const onAbort = (): void => {
      revoked = true;
    };

    request.signal.addEventListener("abort", onAbort, { once: true });
    const original = fetch(url);

    return original
      .then(async (response) => {
        if (!response.ok) throw new Error(await response.text());

        const envelope = (await response.json()) as { readonly reader?: PositionedFeedReader };
        const reader = envelope.reader;

        if (
          !reader ||
          typeof reader !== "object" ||
          reader.inputId !== request.input.id ||
          reader.after !== after
        )
          throw new Error("The positioned Feed provider returned a mismatched reader");

        const controller = new AbortController();

        if (revoked) controller.abort();
        positionedFeedReaderStates.set(reader, { controller, lastAcknowledged: after });

        return { reader };
      })
      .finally(() => {
        request.signal.removeEventListener("abort", onAbort);
      });
  },
} satisfies PositionedStreamSource<
  PositionedFeedInput,
  PositionedFeedEvent,
  number,
  PositionedFeedReader
>;

const positionedFeedWithoutReader = createPositionedStream({
  name: "progressive.positioned-feed.missing-reader",
  key: (input: PositionedFeedInput) => input.id,
  source: positionedFeedSourceBase,
});
const positionedFeedWithReader = createPositionedStream({
  name: "progressive.positioned-feed.reader",
  key: (input: PositionedFeedInput) => input.id,
  source: positionedFeedSource,
});

const positionedFeedWithoutReaderContract = defineContract({
  namespace: "progressive-positioned-feed-missing-reader",
  operations: { events: positionedFeedWithoutReader },
});
const positionedFeedWithReaderContract = defineContract({
  namespace: "progressive-positioned-feed-reader",
  operations: { events: positionedFeedWithReader },
});

export const positionedFeedMissingApi = withAeolia(
  createGraph({ contract: positionedFeedWithoutReaderContract }),
  positionedFeedWithoutReaderContract,
);
export const positionedFeedApi = withAeolia(
  createGraph({ contract: positionedFeedWithReaderContract }),
  positionedFeedWithReaderContract,
);

interface ObservedGraphQLData {
  readonly gate: string;
}

interface ObservedGraphQLVariables {
  readonly id: string;
}

export const observedGraphQLInput: ObservedGraphQLVariables = Object.freeze({
  id: "observed-shared",
});

const observedGraphQLDocument = parse(
  "query ProgressiveObserved($id: ID!) { gate(id: $id) }",
) as TypedDocumentNode<ObservedGraphQLData, ObservedGraphQLVariables>;

class ObservedProgressiveCache extends InMemoryCache {
  starts = 0;
  active = 0;
  stops = 0;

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
      detach();
    };
  }
}

const observedGraphQLSide = typeof window === "undefined" ? "server" : "browser";
const observedGraphQLEndpoint = new URL("/graphql/progressive", apiOrigin);

observedGraphQLEndpoint.searchParams.set("side", observedGraphQLSide);

const observedGraphQLCache = new ObservedProgressiveCache();
const observedGraphQLClient = createGraphQLClient({
  link: new HttpLink({ uri: observedGraphQLEndpoint.href }),
  nativeCache: { cache: observedGraphQLCache },
});
const observedGraphQLDefinition = observedGraphQLClient.query({
  name: "progressive.observed",
  document: observedGraphQLDocument,
  key: ({ id }) => id,
  errorPolicy: "none",
  revalidateAfterMs: 60_000,
});
const observedGraphQLContract = defineContract({
  namespace: "progressive-observed-graphql",
  operations: { shared: observedGraphQLDefinition },
});
const observedGraphQL = createGraph({ contract: observedGraphQLContract });

export const observedApi = withAeolia(observedGraphQL, observedGraphQLContract);

/** Perform the real Apollo cache write used by the existing browser driver. */
export function writeObservedGraphQLCache(value: string): void {
  observedGraphQLCache.writeQuery({
    query: observedGraphQLDocument,
    variables: observedGraphQLInput,
    data: { gate: value },
  });
}

/** Read fixture counters and whether this browser Apollo cache is still cold. */
export function readObservedGraphQLStats(): {
  readonly starts: number;
  readonly active: number;
  readonly stops: number;
  readonly coldCache: boolean;
} {
  return {
    starts: observedGraphQLCache.starts,
    active: observedGraphQLCache.active,
    stops: observedGraphQLCache.stops,
    coldCache:
      observedGraphQLCache.readQuery({
        query: observedGraphQLDocument,
        variables: observedGraphQLInput,
      }) === null,
  };
}
