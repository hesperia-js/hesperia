import type { Page } from "hesperia";
import { apiA } from "../../../../api";
import * as client from "hesperia/client";
import type { PendingRouteValue, SharedRouteValue } from "../../+route.ts";

export default async function PendingPage(
  props: Page.Props<{ queryParams: { term?: string; mode?: string } }>,
) {
  const routeId = props.params.id;
  const term = props.queryParams().get("term") ?? "missing";
  const rootRouteDataReader = props.routeData["/"];
  const ownRouteDataReader = props.routeData["/pending/[id]"];

  if ((routeId === "metadata" || routeId === "route-outcome") && typeof window !== "undefined")
    client.cleanup(() => {
      window.name += "|pending-metadata-disposed";
    });

  const messageKey =
    routeId === "route-outcome" && props.queryParams().get("mode") === "page"
      ? "pending:route-outcome-page-refresh:" + term
      : "pending:" + routeId + ":" + term;
  const message = routeId === "route-data" ? undefined : await apiA.message(messageKey);
  const metadataTitle =
    routeId === "route-42" || routeId === "route-outcome" || routeId === "metadata"
      ? client.state("Pending Page: " + routeId + " | " + term)
      : undefined;

  if (metadataTitle)
    client.metadata(() => {
      return {
        title: metadataTitle(),
        meta: [
          { name: "pending-page-owner", content: routeId },
          { name: "pending-page-term", content: term },
        ],
        link: [
          {
            rel: "alternate",
            href: "/pending/" + routeId + ".json",
            type: "application/json",
          },
        ],
      };
    });

  const readRouteData = () => {
    const rootValue: SharedRouteValue | undefined = rootRouteDataReader();
    const ownValue: PendingRouteValue | undefined = ownRouteDataReader();
    const output = document.querySelector<HTMLOutputElement>("#route-data-observation");

    if (!output) throw new Error("The route-data observation output is missing");

    output.dataset.checked = "true";
    output.dataset.rootReaderIdentity = String(rootRouteDataReader === props.routeData["/"]);
    output.dataset.ownReaderIdentity = String(
      ownRouteDataReader === props.routeData["/pending/[id]"],
    );
    output.dataset.rootMarker = rootValue?.marker ?? "missing";
    output.dataset.rootUnused = rootValue?.unused ?? "missing";
    output.dataset.rootUndefinedMember = String(
      rootValue !== undefined &&
        Object.hasOwn(rootValue, "undefinedMember") &&
        rootValue.undefinedMember === undefined,
    );
    output.dataset.rootCycle = String(rootValue !== undefined && rootValue.self === rootValue);
    output.dataset.ownAvailable = String(Object.hasOwn(props.routeData, "/pending/[id]"));
    output.dataset.ownMarker = ownValue?.marker ?? "whole-undefined";
    output.dataset.ownUnused = ownValue?.unused ?? "whole-undefined";
    output.dataset.ownUndefinedMember = String(
      ownValue !== undefined &&
        Object.hasOwn(ownValue, "undefinedMember") &&
        ownValue.undefinedMember === undefined,
    );
    output.dataset.sharedAlias = String(
      rootValue !== undefined && ownValue !== undefined && ownValue.shared === rootValue,
    );
  };

  return (
    <main id="pending-result">
      {metadataTitle ? (
        <button
          id="pending-metadata-update"
          on:click={() => metadataTitle.update((value) => value + " updated")}
        >
          Update route metadata
        </button>
      ) : null}
      <output id="pending-value">
        {routeId}|{term}|{routeId === "route-data" ? "route-data" : message!().message}
      </output>
      {routeId === "route-data" ? (
        <>
          <button id="read-route-data" on:click={readRouteData}>
            Read route data
          </button>
          <output id="route-data-observation" data-checked="false" />
        </>
      ) : null}
    </main>
  );
}
