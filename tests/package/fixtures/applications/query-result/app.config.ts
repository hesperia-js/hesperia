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

const roots = new WeakSet<AbortSignal>();
let attachments = 0;

function rootMark(name: string): void {
  try {
    window.performance.mark("q15-root-" + name);
  } catch {
    // The observation must not change root setup or release.
  }
}

export default {
  pageCacheSize: 5,
  dataBinding: {
    application: createDataApplication(),
    security: () => ({ kind: "none" }),
    attach({ signal }) {
      if (typeof window === "undefined" || attachments >= 2) return;

      try {
        const id = ++attachments;

        rootMark(id + (roots.has(signal) ? "-reused" : "-attached"));
        roots.add(signal);
        // Root teardown calls detach before it aborts the original Owner signal.
        signal.addEventListener("abort", () => rootMark(id + "-aborted"), { once: true });
        return () => rootMark(id + "-detached");
      } catch {
        rootMark("unavailable");
        return;
      }
    },
  },
} satisfies AppConfiguration;
