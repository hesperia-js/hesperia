import * as client from "hesperia/client";
import { closingReadiness, releasePending, releaseWatchStop, watchState } from "../../api";
import ObservedQuery from "../../observed-query";

export default function Page() {
  const mounted = client.state(true);
  const readiness = client.state("idle");
  const survivor = client.state("idle");
  const stopReceipt = client.state(
    JSON.stringify({ phase: "active", starts: watchState.starts, stops: watchState.stops }),
  );

  return (
    <main id="q15-watch-host">
      {mounted() ? <ObservedQuery /> : null}
      <button
        id="q15-remove-query"
        on:click={() => {
          watchState.onStop = () => {
            stopReceipt.set(
              JSON.stringify({
                phase: "pending",
                starts: watchState.starts,
                stops: watchState.stops,
              }),
            );
          };
          watchState.onStopSettled = () => {
            stopReceipt.set(
              JSON.stringify({
                phase: "settled",
                starts: watchState.starts,
                stops: watchState.stops,
              }),
            );
          };

          watchState.holdNextStop = true;
          const closing = closingReadiness();

          mounted.set(false);
          void closing.then((receipt) => readiness.set(receipt));
        }}
      >
        Remove Query component
      </button>
      <output id="q15-watch-stop">{stopReceipt()}</output>
      <output id="q20-closed">{readiness()}</output>
      <button
        id="q20-release"
        on:click={async () => {
          survivor.set(await releasePending());
        }}
      >
        Complete pending Query work
      </button>
      <output id="q20-survivor">{survivor()}</output>
      <button id="q15-release-watch-stop" on:click={releaseWatchStop}>
        Complete Query Watch stop
      </button>
    </main>
  );
}
