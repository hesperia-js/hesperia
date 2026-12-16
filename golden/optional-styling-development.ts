import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const shutdown = Promise.withResolvers<void>();
let stopping = false;

function stop() {
  stopping = true;
  shutdown.resolve();
}

process.stdin.once("end", stop);
process.stdin.resume();
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

try {
  const entry = resolve(import.meta.dir, "../packages/tooling/dist/development/server.js");
  const { devProject }: typeof import("../packages/tooling/dist/server.js") = await import(
    pathToFileURL(entry).href
  );

  if (!stopping) {
    const root = resolve(import.meta.dir, "fixtures/optional-styling");
    const listener = await devProject(root, { port: 0 });

    try {
      const { url } = listener;

      if (url.href !== `http://127.0.0.1:${url.port}/` || !url.port)
        throw new Error("Unexpected Golden development listener origin");

      if (!stopping) console.log(`listening ${process.pid} ${url.port}`);
      await shutdown.promise;
    } finally {
      await listener.close();
    }
  }

  console.log(`closed ${process.pid}`);
} finally {
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  process.stdin.destroy();
}
