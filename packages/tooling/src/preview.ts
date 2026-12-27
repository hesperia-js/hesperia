import { resolve } from "node:path";
import { createHost, readBuild, type HostSelection } from "@hesperia/hosting";

/** A local server handle owns its file watchers and connected development clients. */
export interface ProjectServer {
  /** Loopback origin and selected port; valid while the server remains open. */
  readonly url: URL;

  /** Stop listening, close reload streams, and release every filesystem watcher. */
  close(): Promise<void>;
}

/** Start a loopback preview of the most recent successful build. Port zero selects a free port. */
export async function previewProject(
  root: string,
  port = 4173,
  selection?: HostSelection,
): Promise<ProjectServer> {
  const build = await readBuild(resolve(root, ".hesperia/build"));
  const host = await createHost(build, selection);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: (request) => host.handle(request) ?? new Response(null, { status: 404 }),
  });
  return {
    url: server.url,

    async close() {
      await server.stop(true);
    },
  };
}
