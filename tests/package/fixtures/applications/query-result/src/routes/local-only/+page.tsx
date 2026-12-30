import * as client from "hesperia/client";
import { api as pageApi, inspectPageQuery } from "../../../api";
import { api } from "../../../local-api";

export default async function Page() {
  const message = await api.message("local-only");
  const notice = await api.notice("transferable");
  const invalidate = pageApi.invalidatePage();
  const receipt = client.state("idle");

  return (
    <main>
      <output id="local-query">{message()?.label}</output>
      <output id="public-query">{notice()}</output>
      <button
        id="page-query-invalidate"
        on:click={async () => {
          await invalidate.run(undefined);
          receipt.set(JSON.stringify(inspectPageQuery()));
        }}
      >
        Invalidate parked Query
      </button>
      <output id="page-query-parked">{receipt()}</output>
      <button id="page-query-return" on:click={() => window.history.back()}>
        Restore Page
      </button>
    </main>
  );
}
