import * as client from "hesperia/client";
import {
  api as pageApi,
  beginPageQuery,
  completePageQuery,
  inspectPageQuery,
  pageLifecycle,
  releasePageQuery,
  waitForPageQueryStart,
} from "../api";

export async function CachedQuery() {
  const view = pageApi.pageQuery("page");
  const source = view.source;

  if (!source) throw new Error("Missing original Page Query source");

  const absent = beginPageQuery(source);
  const value = await view;
  const prepared = completePageQuery(source, absent);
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
      <output id="page-query-prepared">{JSON.stringify(prepared)}</output>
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
