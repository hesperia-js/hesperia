import { createGraph, createQuery, defineContract } from "aeolia";
import { withAeolia } from "hesperia/aeolia";

export interface Message {
  readonly value: string;
}

export const moduleIdentity = Object.freeze({});
export const providerCalls = { count: 0 };

const message = createQuery({
  name: "q15.precommit.message",
  key: (input: string) => input,
  async fetch(_input) {
    providerCalls.count++;
    return { value: "server-A" };
  },
});

const contract = defineContract({
  namespace: "q15-precommit",
  operations: { message },
});

export const graph = createGraph({ contract });
export const api = withAeolia(graph, contract);
