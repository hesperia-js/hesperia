import { createHash } from "node:crypto";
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

  const { ProjectError } = await import("@hesperia/tooling/project-service");

  if (!stopping) {
    const root = resolve(import.meta.dir, "fixtures/optional-styling");
    const listener = await devProject(root, { port: 0 }).catch((cause: unknown) => {
      if (cause instanceof ProjectError && process.env.HESPERIA_GOLDEN_OWNER_PIPE === "1") {
        try {
          const diagnostics = cause.diagnostics.slice(0, 8).map((item) => ({
            code: /^(?:HES-[A-Z0-9-]{1,64}|TS[0-9]{1,6})$/u.test(item.code) ? item.code : "other",
            severity: item.severity,
            start: item.span?.start,
            end: item.span?.end,
            fileHash: item.filename && createHash("sha256").update(item.filename).digest("hex"),
            messageHash: createHash("sha256").update(item.message).digest("hex"),
          }));
          const record = { pid: process.pid, count: cause.diagnostics.length, diagnostics };

          console.error(`[hesperia-golden-development] ${JSON.stringify(record)}`);
        } catch {
          // Preserve the original worker refusal even if the observer fails.
        }
      }

      throw cause;
    });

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
