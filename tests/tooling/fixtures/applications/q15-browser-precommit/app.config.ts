import { graph, moduleIdentity, providerCalls } from "./api";

export const precommit =
  typeof window !== "undefined" &&
  new URL(window.location.href).searchParams.get("seed") === "winner"
    ? (() => {
        const store = graph.api.message("q15", { initial: { value: "browser-initial" } });
        const callsBeforeWrite = providerCalls.count;

        store.set({ value: "browser-B" });

        return Object.freeze({
          moduleIdentity,
          graph,
          graphId: graph.id,
          store,
          callsBeforeWrite,
          callsAfterWrite: providerCalls.count,
        });
      })()
    : undefined;

export default {};
