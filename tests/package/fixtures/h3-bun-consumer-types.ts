import { H3 } from "h3";
import type { TargetedHostResource } from "@hesperia/hosting";
import { createBunHostServer } from "@hesperia/hosting/bun";
import { createH3BunNativeMiddleware } from "@hesperia/hosting/h3/bun";

declare const resource: Extract<TargetedHostResource, { readonly kind: "server" }>;

const app = new H3();

app.use(createH3BunNativeMiddleware(resource));

const host = createBunHostServer(resource, { fetch: app.fetch });

void host;
