import { createDataApplication, type DataBindingBootstrap } from "hesperia";

const application = createDataApplication();

export function dataBindingForRequest(request: Request): DataBindingBootstrap {
  if (!request.url) throw new TypeError("Private Query binding requires the original request URL");

  return { application, security: () => ({ kind: "none" }) };
}
