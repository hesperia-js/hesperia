import { route, type Route } from "hesperia/routing";
import {
  hasRecordedRouteLoadRequest,
  sharedRouteValue,
  waitForRouteDataGate,
  type PendingRouteValue,
} from "../../+route.ts";

const browserGuard: Route.Guard<"/pending/[id]"> = ({ url, signal }) => {
  if (typeof window === "undefined")
    throw new Error("The browser guard ran during a server Request");

  window.name += "|child:" + url.pathname;

  if (window.name.includes("guard-hold-child")) {
    window.name += "|child-pending";

    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        window.name += "|child-aborted";
      };
      const onRelease = () => {
        signal.removeEventListener("abort", onAbort);
        window.name += "|child-released";
        resolve(true);
      };

      signal.addEventListener("abort", onAbort, { once: true });
      window.addEventListener("hesperia-guard-release", onRelease, { once: true });
    });
  }

  if (window.name.includes("guard-deny-child")) return false;

  return true;
};

async function loadPending({
  request,
  params,
}: Route.LoadContext): Promise<PendingRouteValue | undefined> {
  if (params.id === "route-42") {
    if (!hasRecordedRouteLoadRequest(request))
      throw new Error(
        "The root and child route loaders did not receive the same Request reference",
      );

    await waitForRouteDataGate("b", "guard-load-child", request);

    return undefined;
  }

  if (params.id !== "route-data") return undefined;

  const scenario = new URL(request.url).searchParams.get("routeData") ?? "complete";
  const key = scenario === "invalid" ? "route-data-own-invalid" : "route-data-own-" + scenario;

  await waitForRouteDataGate("b", key, request);

  if (scenario === "undefined") return undefined;

  return {
    marker: "route-data-own",
    unused: "child-unused-preserved",
    undefinedMember: undefined,
    shared: sharedRouteValue,
  };
}

export default route({
  guard: browserGuard,
  headers: {
    "x-route-child": "pending",
  },
  load: loadPending,
});
