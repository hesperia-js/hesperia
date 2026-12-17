import type { Page, Rendered } from "hesperia";
import { cleanup } from "hesperia/client";
import * as client from "hesperia/client";
import type { PendingRouteValue, SharedRouteValue } from "../../+route.ts";

export default function PendingLayout(
  props: Page.Props<{ queryParams: { term?: string }; children: Rendered }>,
) {
  const renderOrigin = typeof window === "undefined" ? "server" : "browser";
  const rootRouteDataReader = props.routeData["/"];
  const ownRouteDataReader = props.routeData["/pending/[id]"];

  if (
    props.params.id === "route-42" ||
    props.params.id === "route-outcome" ||
    props.params.id === "metadata"
  )
    client.metadata(() => {
      if (
        props.params.id === "route-outcome" &&
        props.queryParams().get("term") === "metadata-error"
      )
        throw new Error("ROUTE_OUTCOME_LAYOUT_METADATA_FAILURE");

      return {
        title: "Pending layout <route> & waiting",
        meta: [{ name: "pending-layout-owner", content: props.params.id }],
        link: [{ rel: "alternate", href: "/pending/layout.json", type: "application/json" }],
      };
    });

  if (typeof window !== "undefined") cleanup(() => console.info("pending-route-layout-disposed"));

  const readRouteData = () => {
    const rootValue: SharedRouteValue | undefined = rootRouteDataReader();
    const ownValue: PendingRouteValue | undefined = ownRouteDataReader();
    const output = document.querySelector<HTMLOutputElement>("#layout-route-data-observation");

    if (!output) throw new Error("The layout route-data observation output is missing");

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
    <section id="pending-layout" data-render-origin={renderOrigin}>
      {props.params.id === "route-data" ? (
        <>
          <button id="read-layout-route-data" on:click={readRouteData}>
            Read layout route data
          </button>
          <output id="layout-route-data-observation" data-checked="false" />
        </>
      ) : null}
      {props.children()}
    </section>
  );
}
