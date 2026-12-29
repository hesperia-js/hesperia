import { create } from "@bufbuild/protobuf";
import { createRouterTransport } from "@connectrpc/connect";
import { browserGrpcChannel } from "@hesperia/grpc/browser";
import { createGraph, defineContract } from "aeolia";
import { withAeolia } from "hesperia/aeolia";
import { ServiceAll } from "./service-all_pb.ts";

export const activity = {
  starts: 0,
  stops: 0,
  openings: [] as boolean[],
  messages: [] as string[],
  aborted: false,
};

const router = createRouterTransport((service) => {
  service.rpc(ServiceAll.method.bidi, async function* (requests, context) {
    try {
      for await (const request of requests) {
        activity.messages.push(request.value);
        yield { value: request.value.length };
      }
    } finally {
      activity.stops++;
      activity.aborted = context.signal.aborted;

      if (typeof window !== "undefined")
        window.dispatchEvent(new Event("channel-transport-stopped"));
    }
  });
});

const channel = browserGrpcChannel(ServiceAll.method.bidi, {
  transport: {
    unary: (...args) => router.unary(...args),
    stream: (...args) => {
      activity.starts++;
      return router.stream(...args);
    },
  },
  key: (_opening: undefined) => "shared",
  nativeOptions(opening: undefined) {
    activity.openings.push(opening === undefined);
    return undefined;
  },
});

const contract = defineContract({ namespace: "channel-resume", operations: { chat: channel } });

export const graph = createGraph({ contract });
export const api = withAeolia(graph, contract);

export function messageFor(value: string) {
  return create(ServiceAll.method.bidi.input, { value });
}

export function receipt() {
  return JSON.stringify(activity);
}
