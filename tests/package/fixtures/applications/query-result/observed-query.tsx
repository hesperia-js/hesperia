import * as client from "hesperia/client";
import { precommit } from "./app.config.ts";
import {
  api,
  graph,
  moduleIdentity,
  pairApi,
  providerCalls,
  publishWatch,
  repeatWatch,
  schemaCalls,
  snapshotOriginalWatch,
  equalRefresh,
  equalRejectionRecovery,
  cleanupSavedControls,
  runSavedControl,
  assertSavedControlActive,
  rejectPair,
  releasePair,
  startPair,
  startSibling,
  startRefresh,
  startValidation,
  watchState,
} from "./api";

function initialObservation(): string {
  if (typeof window !== "undefined") {
    window.performance.mark("q15-initializer-replay");
    return "client initialized";
  }

  return "server initialized";
}

export default async function ObservedQuery() {
  const view = api.message("q15");
  const projected = await view;
  const live = client.derived(() => view.value());
  const saved = client.derived(() => view.value());
  const savedInitial = saved();
  const observation = client.state(initialObservation());
  const origin = JSON.stringify({
    providerCalls: providerCalls.count,
    schemaCalls: schemaCalls.count,
  });
  const watchReceipt = client.state("not observed");
  const refreshReceipt = client.state("idle");
  const pairedReceipt = client.state("idle");
  const equalReceipt = client.state("idle");
  const rejectedEqualReceipt = client.state("idle");
  const cleanupReceipt = client.state("idle");

  return (
    <section>
      <output id="q15-origin">{origin}</output>
      <output id="q15-retained">{projected()}</output>
      <output id="q15-derived">{live()}</output>
      <output id="q20-saved-initial">{savedInitial}</output>
      <button
        id="q15-watch-repeat"
        on:click={() => {
          const before = {
            providerCalls: providerCalls.count,
            schemaCalls: schemaCalls.count,
            starts: watchState.starts,
            stops: watchState.stops,
            receiver: watchState.receiver !== undefined,
          };
          let stage = "entered";
          let original: Parameters<typeof repeatWatch>[0];
          let sameRaw: boolean | undefined;
          let failure: unknown;

          try {
            if (before.providerCalls !== 0 || before.schemaCalls !== 0)
              throw new Error("The browser fetched or validated before the first Watch repeat");

            if (before.starts !== 1 || before.stops !== 0 || !before.receiver)
              throw new Error("Expected one active Watch receiver before the first repeat");

            const source = view.source;

            if (!source) throw new Error("Missing adopted Query source");
            original = source.value.peek();

            stage = "notifying";
            repeatWatch(original);
            stage = "notify-returned";
            sameRaw = source.value.peek() === original;
            if (!sameRaw) throw new Error("The raw value changed");
          } catch (cause) {
            failure = cause;
            throw cause;
          } finally {
            try {
              const raw = original && Object.getOwnPropertyDescriptor(original, "value")?.value;

              console.debug(
                "Q15_WATCH_REPEAT_HANDLER " +
                  JSON.stringify({
                    stage,
                    raw: typeof raw === "string" ? raw.slice(0, 80) : null,
                    sameRaw,
                    before,
                    schemaCalls: schemaCalls.count,
                    providerCalls: providerCalls.count,
                    failure: failure instanceof Error ? failure.message.slice(0, 200) : undefined,
                  }),
              );
            } catch {
              // A diagnostic must never change the handler's outcome.
            }
          }
        }}
      >
        Repeat the original Watch value
      </button>
      <button
        id="q15-watch-update"
        on:click={async () => {
          const ready = await view.ready;

          watchReceipt.set(
            JSON.stringify({
              ready,
              starts: watchState.starts,
              stops: watchState.stops,
              providerCalls: providerCalls.count,
              schemaCalls: schemaCalls.count,
            }),
          );
          publishWatch({ value: "browser-watch" });
        }}
      >
        Publish Watch value
      </button>
      <output id="q15-watch-counters">{watchReceipt()}</output>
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
        id="q20-revalidate"
        on:click={() => {
          const source = view.source;

          if (!source) throw new Error("Missing the adopted Query source");
          refreshReceipt.set(
            startRefresh(
              source,
              () => view.revalidate(),
              () => view.ready,
            ),
          );
        }}
      >
        Refresh this Query
      </button>
      <button
        id="q20-validate"
        on:click={async () => {
          const source = view.source;

          if (!source) throw new Error("Missing the adopted Query source");
          refreshReceipt.set(await startValidation(source, () => view.ready));
        }}
      >
        Hold validation after a raw write
      </button>
      <output id="q20-refresh">{refreshReceipt()}</output>
      <button
        id="q20-equal-refresh"
        on:click={() =>
          runSavedControl(async () => {
            const result = await equalRefresh(view, saved);

            assertSavedControlActive();
            equalReceipt.set(result);
          })
        }
      >
        Refresh the equal raw value
      </button>
      <output id="q20-equal">{equalReceipt()}</output>
      <button
        id="q20-rejected-equal"
        on:click={() =>
          runSavedControl(async () => {
            const result = await equalRejectionRecovery(view, saved);

            assertSavedControlActive();
            rejectedEqualReceipt.set(result);
          })
        }
      >
        Reject and recover the equal raw value
      </button>
      <output id="q20-rejected-equal-result">{rejectedEqualReceipt()}</output>
      <button
        id="q20-cleanup-saved"
        on:click={async () => {
          cleanupReceipt.set("running");

          try {
            await cleanupSavedControls();
            cleanupReceipt.set(JSON.stringify({ phase: "done" }));
          } catch (error) {
            cleanupReceipt.set(
              JSON.stringify({
                phase: "failed",
                message: error instanceof Error ? error.message : String(error),
              }),
            );
          }
        }}
      >
        Retire saved Query controls
      </button>
      <output id="q20-cleanup-saved-result">{cleanupReceipt()}</output>
      <button
        id="q20-paired-start"
        on:click={() => {
          try {
            console.debug('Q20_PAIR_STAGE {"stage":"sibling-starting"}');
          } catch {
            // A diagnostic must not change Query behavior.
          }

          pairedReceipt.set("starting");
          return runSavedControl(async () => {
            const original = snapshotOriginalWatch();
            const pairedView = pairApi.message("q15");
            const sibling = pairApi.message("q15");

            try {
              console.debug('Q20_PAIR_STAGE {"stage":"sibling-returned"}');
            } catch {
              // A diagnostic must not change Query behavior.
            }

            const result = await startPair(pairedView, sibling, original);

            assertSavedControlActive();
            pairedReceipt.set(result);
          });
        }}
      >
        Refresh the saved Watch after reset
      </button>
      <button
        id="q20-paired-sibling"
        on:click={() => {
          pairedReceipt.set("starting");
          return runSavedControl(async () => {
            const result = await startSibling();

            assertSavedControlActive();
            pairedReceipt.set(result);
          });
        }}
      >
        Complete the sibling refresh
      </button>
      <button
        id="q20-paired-release"
        on:click={() => {
          pairedReceipt.set("starting");
          return runSavedControl(async () => {
            const result = await releasePair();

            assertSavedControlActive();
            pairedReceipt.set(result);
          });
        }}
      >
        Complete the original refresh
      </button>
      <button
        id="q20-paired-reject"
        on:click={() => {
          pairedReceipt.set("starting");
          return runSavedControl(async () => {
            const result = await rejectPair();

            assertSavedControlActive();
            pairedReceipt.set(result);
          });
        }}
      >
        Reject the original and recover the sibling
      </button>
      <output id="q20-paired">{pairedReceipt()}</output>
    </section>
  );
}
