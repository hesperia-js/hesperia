import * as client from "hesperia/client";
import { precommit } from "../../app.config";
import { graph, moduleIdentity, providerCalls } from "../../api";

export default function Page() {
  const observation = client.state("not observed");

  return (
    <main>
      <output id="q15-retained">Server document</output>
      <button
        id="q15-inspect"
        on:click={() => {
          observation.set(
            JSON.stringify({
              seeded: precommit !== undefined,
              sameModule: precommit?.moduleIdentity === moduleIdentity,
              sameGraph: precommit?.graph === graph && precommit.graphId === graph.id,
              storeGraph: precommit?.store.graph === graph.id,
              value: precommit?.store.value.get()?.value,
              callsBeforeWrite: precommit?.callsBeforeWrite,
              callsAfterWrite: precommit?.callsAfterWrite,
              callsAtInspection: providerCalls.count,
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
