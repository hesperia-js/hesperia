import { reset } from "hesperia/aeolia";
import { apiA } from "../../../../api";

export default function PendingLoading() {
  return (
    <main id="pending-loading">
      <output id="pending-observer-status">
        {typeof window === "undefined" ? "server" : apiA.message("pending-observer").status()}
      </output>
      <button
        id="pending-reset"
        on:click={async () => {
          await reset(apiA);
        }}
      >
        Reset pending route
      </button>
    </main>
  );
}
