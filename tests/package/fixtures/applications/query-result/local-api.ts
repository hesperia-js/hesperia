import { createGraph, createQuery, defineContract } from "aeolia";
import { withAeolia } from "hesperia/aeolia";
import { registerNativeQueryProfile } from "hesperia/runtime";

const message = registerNativeQueryProfile(
  createQuery({
    name: "local.message",
    key: (id: string) => id,
    snapshot: false,
    async fetch() {
      return { text: "hello", privateData: "server-only-raw" };
    },
  }),
  {
    output: {
      "~standard": {
        version: 1,
        vendor: "local-message",
        validate(value: unknown) {
          if (
            typeof value !== "object" ||
            value === null ||
            !("text" in value) ||
            typeof value.text !== "string"
          )
            return { issues: [{ message: "Expected a message" }] };

          // The label can render, but serializing this terminal result must fail.
          return {
            value: {
              label: "checked:" + value.text,
              localTag: "server-only-result",
              local: () => value.text,
            },
          };
        },
      },
    },
  },
);

const notice = registerNativeQueryProfile(
  createQuery({
    name: "local.notice",
    key: (id: string) => id,
    async fetch() {
      return "published";
    },
  }),
  {
    output: {
      "~standard": {
        version: 1,
        vendor: "public-notice",
        validate(value: unknown) {
          return typeof value === "string"
            ? { value: "checked:" + value }
            : { issues: [{ message: "Expected a notice" }] };
        },
      },
    },
  },
);

const contract = defineContract({ namespace: "local-query", operations: { message, notice } });

const graph = createGraph({ contract });

export const api = withAeolia(graph, contract);
