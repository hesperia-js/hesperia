import * as client from "hesperia/client";
import { precommit } from "../../app.config.ts";
import { api, graph, moduleIdentity, providerCalls, schemaCalls } from "../../api";

function initialObservation(): string {
  if (typeof window !== "undefined") {
    window.performance.mark("q15-initializer-replay");
    return "client initialized";
  }

  return "server initialized";
}

export default async function Page() {
  const view = api.message("q15");
  const projected = await view;
  const observation = client.state(initialObservation());
  const origin = JSON.stringify({
    providerCalls: providerCalls.count,
    schemaCalls: schemaCalls.count,
  });

  return (
    <main>
      <output id="q15-origin">{origin}</output>
      <output id="q15-retained">{projected()}</output>
      <button
        id="q15-inspect"
        on:click={async () => {
          const source = view.source;

          if (!source) throw new Error("The checked Query has no original source");
          const ready = await view.ready;
          const before = {
            ready,
            sourceUndefined: source.value.peek() === undefined,
            seedUndefined: precommit ? precommit.store.value.peek() === undefined : null,
            sourceAvailable: source.available.peek(),
            sourceValue: source.value.peek()?.value ?? null,
            precommitAvailable: precommit?.store.available.peek() ?? null,
            precommitValue: precommit?.store.value.peek()?.value ?? null,
            projected: projected(),
            dom: document.getElementById("q15-retained")?.textContent ?? null,
            providerCalls: providerCalls.count,
            schemaCalls: schemaCalls.count,
          };
          const marker = { value: "q15-cross-handle-marker" };

          source.set(marker);
          const after = {
            sourceAvailable: source.available.peek(),
            sourceValue: source.value.peek()?.value ?? null,
            precommitAvailable: precommit?.store.available.peek() ?? null,
            precommitValue: precommit?.store.value.peek()?.value ?? null,
            providerCalls: providerCalls.count,
            schemaCalls: schemaCalls.count,
          };

          observation.set(
            JSON.stringify({
              mode: precommit?.mode ?? "cold",
              sameModule: precommit?.moduleIdentity === moduleIdentity,
              sameGraph: precommit?.graph === graph && precommit.graphId === graph.id,
              sourceGraph: source.graph === graph.id,
              sourceKey: source.key,
              precommitKey: precommit?.store.key ?? null,
              callsBeforeAcquisition: precommit?.callsBeforeAcquisition ?? 0,
              callsAfterWrite: precommit?.callsAfterWrite ?? 0,
              schemaBeforeAcquisition: precommit?.schemaBeforeAcquisition ?? 0,
              schemaAfterWrite: precommit?.schemaAfterWrite ?? 0,
              before,
              after,
            }),
          );
        }}
      >
        Inspect browser seed
      </button>
      <output id="q15-observation">{observation()}</output>
    </main>
  );
}
