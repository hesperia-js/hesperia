import type { Cache, InMemoryCache, OperationVariables } from "@apollo/client";
import type { DocumentNode } from "graphql";
import type { GraphQLResponseCapture } from "./response.ts";
import { queryWrite } from "./confirmed-fields.ts";

interface Refresh {
  readonly representation: object;
  readonly document: DocumentNode;
  readonly input: OperationVariables;
  readonly execution: object;
  readonly signal: AbortSignal;
  readonly capture: GraphQLResponseCapture;
}

type QueryWrite = Cache.WriteOptions<unknown, OperationVariables>;

const requests = new WeakMap<InMemoryCache, Set<Refresh>>();

export function trackRefresh(cache: InMemoryCache, request: Refresh): () => void {
  let pending = requests.get(cache);

  if (!pending) requests.set(cache, (pending = new Set()));

  pending.add(request);

  return () => {
    pending.delete(request);
  };
}

export function sameVariables(input: unknown, variables: OperationVariables): boolean {
  if (input === variables) return true;
  if (input === null || typeof input !== "object") return false;

  const keys = Object.keys(input);

  return (
    keys.length === Object.keys(variables).length &&
    keys.every((key) => {
      const source = Object.getOwnPropertyDescriptor(input, key);
      const target = Object.getOwnPropertyDescriptor(variables, key);

      return (
        !!source &&
        "value" in source &&
        !!target &&
        "value" in target &&
        Object.is(source.value, target.value)
      );
    })
  );
}

export function matchRefresh(cache: InMemoryCache, write: QueryWrite) {
  const pending = requests.get(cache);

  if (!pending?.size || !write.variables || !write.result) return;

  let match: Refresh | undefined;

  for (const request of pending) {
    const response = request.capture.getResult();

    if (
      request.signal.aborted ||
      response?.data !== write.result ||
      response.errors ||
      cache.transformDocument(request.document) !== write.query ||
      !sameVariables(request.input, write.variables)
    )
      continue;

    if (match) return;

    match = request;
  }

  if (!match) return;

  const request = match;
  const response = request.capture.getResult();

  return {
    representation: request.representation,
    input: request.input,
    execution: request.execution,
    fields: queryWrite(cache, request.document, request.input, response?.data),
    current() {
      const state = request.capture.getLinkState();

      return (
        pending.has(request) &&
        !request.signal.aborted &&
        request.capture.getResult() === response &&
        state.invocationCount === 1 &&
        !state.hasNextPresent &&
        (state.status === "pending" || state.status === "complete")
      );
    },
  };
}

export type QueryRefresh = NonNullable<ReturnType<typeof matchRefresh>>;
