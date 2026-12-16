import { createDataApplication, type AppConfiguration } from "hesperia";
import { graph, moduleIdentity, providerCalls, schemaCalls } from "./api";

const mode =
  typeof window === "undefined"
    ? "server"
    : (new URL(window.location.href).searchParams.get("seed") ?? "cold");

export const precommit =
  mode === "winner" || mode === "equal" || mode === "undefined"
    ? (() => {
        const callsBeforeAcquisition = providerCalls.count;
        const schemaBeforeAcquisition = schemaCalls.count;
        const store = graph.api.message("q15", { initial: { value: "browser-initial" } });
        const value = mode === "equal" ? "server-A" : "browser-B";

        store.set(mode === "undefined" ? undefined : { value });
        return Object.freeze({
          mode,
          moduleIdentity,
          graph,
          graphId: graph.id,
          store,
          callsBeforeAcquisition,
          callsAfterWrite: providerCalls.count,
          schemaBeforeAcquisition,
          schemaAfterWrite: schemaCalls.count,
        });
      })()
    : undefined;

export default {
  dataBinding: {
    application: createDataApplication(),
    security: () => ({ kind: "none" }),
  },
} satisfies AppConfiguration;
