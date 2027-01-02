import { resolve } from "node:path";
import {
  createTargetedHost,
  readTargetedBuild,
  type TargetedHostResource,
} from "@hesperia/hosting";

type BrowserTargetResource = Extract<TargetedHostResource, { kind: "browser" }>;

let browserResource: BrowserTargetResource | undefined;
let closeBrowserResource: Promise<void> | undefined;

export function handleHesperiaRequest(request: Request): Response | undefined {
  return browserResource?.host.handle(request);
}

export async function initializeHesperiaHost(root = process.cwd()): Promise<void> {
  const build = await readTargetedBuild(resolve(root, ".hesperia/build"));
  const resource = await createTargetedHost(build);

  if (resource.kind !== "browser") {
    await resource.close();
    throw new TypeError("The Creator Elysia host requires a browser/static build.");
  }

  browserResource = resource;
  closeBrowserResource = undefined;
}

export function closeHesperiaHost(): Promise<void> {
  if (closeBrowserResource) return closeBrowserResource;

  const resource = browserResource;

  browserResource = undefined;
  closeBrowserResource = resource?.close() ?? Promise.resolve();

  return closeBrowserResource;
}
