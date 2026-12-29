import express, { type Express } from "express";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createExpressHostServer } from "@hesperia/hosting/express/node";

export async function createInstalledExpressServer(
  buildDirectory: string,
  application: Express,
): Promise<void> {
  const captured = await readTargetedBuild(buildDirectory);
  const resource = await createTargetedHost(captured);

  if (resource.kind !== "server") throw new TypeError("Expected a server host resource");

  const host = createExpressHostServer(resource, application);

  host.server.listen(0, "127.0.0.1");
  await host.close();
}

const application = express();

application.use((_request, _response, next) => next());
