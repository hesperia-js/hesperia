import {
  affects,
  createGraph,
  createMutation,
  createQuery,
  defineContract,
  observeQueryCommits,
  type QueryStore,
} from "aeolia";
import { withAeolia } from "hesperia/aeolia";
import { registerNativeQueryProfile } from "hesperia/runtime";

export interface Message {
  readonly value: string;
}

export const moduleIdentity = Object.freeze({});
export const providerCalls = { count: 0 };
export const schemaCalls = { count: 0 };

const definition = createQuery<string, Message | undefined, string>({
  name: "q15.precommit.message",
  key: (input) => input,
  equals: (left, right) => left?.value === right?.value,
  async fetch() {
    providerCalls.count++;
    return { value: "server-A" };
  },
});

const message = registerNativeQueryProfile(definition, {
  output: {
    "~standard": {
      version: 1,
      vendor: "q15-precommit",
      validate(value: unknown) {
        schemaCalls.count++;
        if (value === undefined) return { value: "projected:undefined" };

        if (
          typeof value !== "object" ||
          value === null ||
          !("value" in value) ||
          typeof value.value !== "string"
        )
          return { issues: [{ message: "Expected a message or undefined" }] };

        return { value: "projected:" + value.value };
      },
    },
  },
});

const pageJourney = { calls: 0, mounts: 0, cleanups: 0, effects: 0, effectCleanups: 0 };

export const pageLifecycle = pageJourney;

let pageSource: QueryStore<Message | undefined> | undefined;
let pageResponse: PromiseWithResolvers<Message> | undefined;
const pageStarted = Promise.withResolvers<void>();

const pageQuery = registerNativeQueryProfile(
  createQuery<string, Message | undefined, string>({
    name: "q15.page-restore",
    key: (key) => key,
    async fetch() {
      pageJourney.calls++;

      if (pageJourney.calls === 1) return undefined;
      if (pageJourney.calls !== 2) throw new Error("Unexpected Page Query request");

      pageResponse = Promise.withResolvers<Message>();
      pageStarted.resolve();
      return pageResponse.promise;
    },
  }),
  {
    output: {
      "~standard": {
        version: 1,
        vendor: "page-restore",
        validate(value: unknown) {
          if (value === undefined) return { value };

          if (
            typeof value !== "object" ||
            value === null ||
            !("value" in value) ||
            typeof value.value !== "string"
          )
            return { issues: [{ message: "Expected a Page message or undefined" }] };

          return { value: value as Message };
        },
      },
    },
  },
);

const invalidatePage = createMutation({
  name: "q15.page-invalidate",
  run: async () => undefined,
  affects: [affects(pageQuery, { select: () => "page", on: "invalidate" })],
});

function pageCommitFor(source: QueryStore<Message | undefined>) {
  let result: { hasValue: boolean; valueUndefined: boolean; value?: Message } | undefined;
  const stop = observeQueryCommits(source, (snapshot) => {
    result = {
      hasValue: snapshot.hasValue,
      valueUndefined: snapshot.hasValue && snapshot.value === undefined,
      ...(snapshot.hasValue && snapshot.value !== undefined ? { value: snapshot.value } : {}),
    };
  });

  stop();
  if (!result) throw new Error("Missing Page Query commit snapshot");

  return result;
}

export function beginPageQuery(source: QueryStore<Message | undefined>) {
  if (pageSource) throw new Error("Page Query already prepared");

  return pageCommitFor(source);
}

export function completePageQuery(
  source: QueryStore<Message | undefined>,
  absent: ReturnType<typeof beginPageQuery>,
) {
  pageSource = source;

  // Keep the counters observable even if the parked owner has already been disposed.
  if (typeof window !== "undefined")
    window.addEventListener(
      "q15-page-snapshot",
      () => {
        window.performance.mark("q15-page-lifecycle", { detail: { ...pageJourney } });
      },
      { once: true },
    );

  return { absent, committed: pageCommitFor(source), calls: pageJourney.calls };
}

export function inspectPageQuery() {
  if (!pageSource) throw new Error("Missing original Page Query source");

  return {
    ...pageJourney,
    status: pageSource.status.peek(),
    available: pageSource.available.peek(),
    commit: pageCommitFor(pageSource),
    providerHeld: !!pageResponse,
  };
}

export function waitForPageQueryStart() {
  return pageStarted.promise;
}

export function releasePageQuery() {
  if (!pageResponse) throw new Error("The Page Query provider has not started");

  pageResponse.resolve({ value: "page-refreshed" });
}

const contract = defineContract({
  namespace: "q15-precommit",
  operations: { message, pageQuery, invalidatePage },
});

export const graph = createGraph({ contract });
export const api = withAeolia(graph, contract);
