import type { Route } from "hesperia/routing";
export const browserGuard: Route.Guard<"/"> = () => {
  if (typeof window === "undefined")
    throw new Error("The browser guard ran during a server Request");

  return false;
};
