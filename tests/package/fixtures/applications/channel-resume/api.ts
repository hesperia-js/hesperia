import { create } from "@bufbuild/protobuf";
import { createRouterTransport } from "@connectrpc/connect";
import { browserGrpcChannel } from "@hesperia/grpc/browser";
import { createGraph, defineContract } from "aeolia";
import { withAeolia } from "hesperia/aeolia";
import { ServiceAll } from "./service-all_pb.ts";

const shortIdle =
  typeof window !== "undefined" &&
  new URL(window.location.href).searchParams.get("channel-idle") === "short";
const cleanupGate = shortIdle ? Promise.withResolvers<void>() : undefined;

if (cleanupGate)
  window.addEventListener("channel-release-cleanup", () => cleanupGate.resolve(), { once: true });

export const activity = {
  idlePolicy: shortIdle ? "short" : "default",
  starts: 0,
  stops: 0,
  openings: [] as boolean[],
  messages: [] as string[],
  aborted: false,
  aborts: 0,
  pendingReads: 0,
  cleanupStarted: 0,
  cleanups: [] as string[],
};

function report(event: string): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(event));
}

export function recordPanelCleanup(name: string): void {
  activity.cleanups.push(name);

  if (typeof window !== "undefined")
    document.documentElement.dataset.channelViewCleanups = String(activity.cleanups.length);
}

function reportResponseDrain(): void {
  if (activity.aborts > 0 && activity.pendingReads === 0) report("channel-response-drained");
}

function observeResponses<Value>(source: AsyncIterable<Value>): AsyncIterable<Value> {
  return {
    [Symbol.asyncIterator]() {
      const iterator = source[Symbol.asyncIterator]();

      return {
        async next() {
          activity.pendingReads++;

          try {
            return await iterator.next();
          } finally {
            activity.pendingReads--;
            reportResponseDrain();
          }
        },
      };
    },
  };
}

const router = createRouterTransport((service) => {
  service.rpc(ServiceAll.method.bidi, async function* (requests, context) {
    try {
      for await (const request of requests) {
        activity.messages.push(request.value);
        yield { value: request.value.length };
      }
    } finally {
      activity.cleanupStarted++;
      report("channel-cleanup-started");
      if (cleanupGate) await cleanupGate.promise;

      activity.stops++;
      activity.aborted = context.signal.aborted;

      report("channel-transport-stopped");
    }
  });
});

const channel = browserGrpcChannel(ServiceAll.method.bidi, {
  transport: {
    unary: (...args) => router.unary(...args),
    stream: async (...args) => {
      activity.starts++;
      args[1]?.addEventListener(
        "abort",
        () => {
          activity.aborts++;
          reportResponseDrain();
        },
        { once: true },
      );
      const response = await router.stream(...args);

      return { ...response, message: observeResponses(response.message) };
    },
  },
  key: (_opening: undefined) => "shared",
  nativeOptions(opening: undefined) {
    activity.openings.push(opening === undefined);
    return undefined;
  },
});

const contract = defineContract({ namespace: "channel-resume", operations: { chat: channel } });

export const graph = shortIdle ? createGraph({ contract, idleMs: 250 }) : createGraph({ contract });
export const api = withAeolia(graph, contract);

export function messageFor(value: string) {
  return create(ServiceAll.method.bidi.input, { value });
}

export function receipt() {
  return JSON.stringify({ ...activity, graphActive: graph.active });
}
