import { H3 } from "h3";
import type { ServerOptions } from "node:http";
import type { TargetedHostResource } from "@hesperia/hosting";
import { createH3NodeHostServer } from "@hesperia/hosting/h3/node";

declare const resource: Extract<TargetedHostResource, { readonly kind: "server" }>;

const app = new H3();
const options = { keepAliveTimeout: 1_000 } satisfies ServerOptions;
const host = createH3NodeHostServer(resource, app, options);
const firstClose = host.close();

void host.server.listen;
void (firstClose === host.close());
