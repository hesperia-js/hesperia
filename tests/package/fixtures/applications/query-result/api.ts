import { createGraph, createQuery, defineContract } from "aeolia";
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

const contract = defineContract({ namespace: "q15-precommit", operations: { message } });

export const graph = createGraph({ contract });
export const api = withAeolia(graph, contract);
