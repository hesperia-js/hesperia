import * as client from "hesperia/client";
import { precommit } from "../../app.config.ts";
import {
  api,
  graph,
  inspectPageQuery,
  moduleIdentity,
  pageLifecycle,
  preparePageQuery,
  providerCalls,
  releasePageQuery,
  waitForPageQueryStart,
  schemaCalls,
} from "../../api";

function initialObservation(): string {
  if (typeof window !== "undefined") {
    window.performance.mark("q15-initializer-replay");
    return "client initialized";
  }

  return "server initialized";
}

async function CachedQuery() {
  const view = api.pageQuery("page");
  const value = await view;
  const receipt = client.state("idle");

  pageLifecycle.mounts++;

  client.cleanup(() => {
    pageLifecycle.cleanups++;
  });

  client.effect(() => {
    value();
    pageLifecycle.effects++;

    return () => {
      pageLifecycle.effectCleanups++;
    };
  });

  return (
    <section id="page-query-owner">
      <output id="page-query-value">{value()?.value ?? "committed undefined"}</output>
      <a id="page-query-away" href="/local-only">
        Park Page
      </a>
      <button
        id="page-query-inspect"
        on:click={() => receipt.set(JSON.stringify(inspectPageQuery()))}
      >
        Inspect Page Query
      </button>
      <button
        id="page-query-await-start"
        on:click={async () => {
          await waitForPageQueryStart();
          receipt.set(JSON.stringify(inspectPageQuery()));
        }}
      >
        Wait for Page Query
      </button>
      <button id="page-query-release" on:click={releasePageQuery}>
        Release Page Query
      </button>
      <output id="page-query-receipt">{receipt()}</output>
    </section>
  );
}

export default async function Page() {
  const view = api.message("q15");
  const projected = await view;
  const observation = client.state(initialObservation());
  const cached = client.state(false);
  const prepared = client.state("idle");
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
      <button
        id="page-query-start"
        on:click={async () => {
          prepared.set(JSON.stringify(await preparePageQuery()));
          cached.set(true);
        }}
      >
        Start cached Query journey
      </button>
      <output id="page-query-prepared">{prepared()}</output>
      {cached() ? <CachedQuery /> : null}
      <button id="page-query-stop" on:click={() => cached.set(false)}>
        Retire Query
      </button>
      <button
        id="page-query-final"
        on:click={() => prepared.set(JSON.stringify(inspectPageQuery()))}
      >
        Inspect retired Query
      </button>
    </main>
  );
}
