import { app } from "./server.ts";
import { closeHesperiaHost, initializeHesperiaHost } from "./server-internals.ts";

const port = Number(process.env.PORT ?? "3000");

if (!Number.isInteger(port) || port < 0 || port > 65535)
  throw new TypeError("PORT must be an integer from 0 to 65535");

await initializeHesperiaHost();

app.listen(port, ({ url }) => console.log("Hesperia Elysia: " + url.href));

let stopping: Promise<void> | undefined;

const stop = (): void => {
  stopping ??= (async () => {
    try {
      await app.stop();
    } finally {
      await closeHesperiaHost();
    }
  })().catch((error: unknown) => {
    console.error("Hesperia Elysia shutdown failed:", error);
    process.exitCode = 1;
  });
};

process.once("SIGINT", stop);
process.once("SIGTERM", stop);
