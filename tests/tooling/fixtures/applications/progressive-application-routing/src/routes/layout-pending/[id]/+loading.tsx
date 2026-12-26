import { reset } from "hesperia/aeolia";
import { apiA } from "../../../../api";

export default function LayoutPendingLoading() {
  return (
    <main id="layout-pending-loading">
      <output id="layout-pending-observer-status">
        {typeof window === "undefined" ? "server" : apiA.message("layout-observer").status()}
      </output>
      <button
        id="layout-pending-reset-first"
        on:click={async () => {
          await reset(apiA);
        }}
      >
        Reset the pending layout
      </button>
    </main>
  );
}
