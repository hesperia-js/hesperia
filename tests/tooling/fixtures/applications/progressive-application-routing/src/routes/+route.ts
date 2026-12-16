import { redirect, route, type Route } from "hesperia/routing";
import { apiOrigin } from "../../api-base";

const routeLoadRequests = new WeakSet<Request>();

export function hasRecordedRouteLoadRequest(request: Request): boolean {
  return routeLoadRequests.has(request);
}

const browserGuard: Route.Guard<"/"> = ({ url }) => {
  if (typeof window === "undefined")
    throw new Error("The browser guard ran during a server Request");

  window.name += "|root:" + url.pathname;

  if (url.pathname === "/pending/route-data" && window.name.includes("guard-initial-deny"))
    return false;

  if (url.pathname === "/pending/route-42" && window.name.includes("guard-parent-deny"))
    return false;

  if (url.pathname === "/pending/route-42" && window.name.includes("guard-redirect-root"))
    return redirect("/shared?phase=feed-live-negative&guard-redirect=1");

  return true;
};

export interface SharedRouteValue {
  readonly marker: string;
  readonly unused: string;
  readonly undefinedMember: undefined;
  self?: SharedRouteValue;
}

export interface PendingRouteValue {
  readonly marker: string;
  readonly unused: string;
  readonly undefinedMember: undefined;
  readonly shared: SharedRouteValue;
}

export const sharedRouteValue: SharedRouteValue = {
  marker: "route-data-root",
  unused: "root-unused-preserved",
  undefinedMember: undefined,
};
sharedRouteValue.self = sharedRouteValue;

export async function waitForRouteDataGate(
  resource: "a" | "b",
  key: string,
  request: Request,
): Promise<void> {
  const url = new URL("/api/progressive/" + resource + "/" + encodeURIComponent(key), apiOrigin);

  url.searchParams.set("side", "server");

  const response = await fetch(url, { signal: request.signal });

  if (!response.ok) throw new Error(await response.text());
  await response.json();
}

async function loadRoot({ request }: Route.LoadContext): Promise<SharedRouteValue | undefined> {
  const url = new URL(request.url);

  if (url.pathname === "/pending/route-42") {
    routeLoadRequests.add(request);

    await waitForRouteDataGate("a", "guard-load-root", request);

    return undefined;
  }

  if (url.pathname !== "/pending/route-data") return undefined;

  const scenario = url.searchParams.get("routeData") ?? "complete";
  const key = scenario === "invalid" ? "route-data-root-invalid" : "route-data-root-" + scenario;

  await waitForRouteDataGate("a", key, request);

  if (scenario === "invalid") {
    const invalid: SharedRouteValue = {
      marker: "invalid-route-data-root",
      unused: "invalid-root-unused",
      undefinedMember: undefined,
    };

    Object.defineProperty(invalid, "unusedRuntimeMember", {
      value: () => "this runtime-only function must be rejected",
      enumerable: true,
    });
    return invalid;
  }

  return sharedRouteValue;
}

export default route({
  render: {
    clientRender: "required",
    ssr: "required",
    stream: "required",
    ssg: "forbidden",
    hydration: "required",
  },
  guard: browserGuard,
  headers: {
    "x-route-root": "root",
  },
  load: loadRoot,
});
