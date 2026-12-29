import { app } from "./server.ts";
import { initializeHesperiaHost, shutdownHesperiaHost } from "./server-internals.ts";

const port = Number(process.env.PORT ?? "3000");

if (!Number.isInteger(port) || port < 0 || port > 65535)
  throw new TypeError("PORT must be an integer from 0 to 65535");

/**
 * Close browser admission and join claimed-body completion with listener shutdown.
 * @returns The same cached promise for every call.
 * @throws Rejection with the original single failure reason, including `undefined`, or an
 * `AggregateError` ordered as browser-close then listener-stop reasons when both fail.
 */
export function shutdown(): Promise<void> {
  return shutdownHesperiaHost(() => app.stop());
}

function stopOnSignal(): void {
  void shutdown().catch((error: unknown) => {
    console.error("Hesperia Elysia shutdown failed", error);
    process.exitCode = 1;
  });
}

async function start(): Promise<URL> {
  try {
    await initializeHesperiaHost();

    process.on("SIGINT", stopOnSignal);
    process.on("SIGTERM", stopOnSignal);

    app.listen(port);

    const url = app.server?.url;

    if (!url) throw new Error("Elysia did not expose its listening URL");

    console.log("Hesperia Elysia: " + url.href);

    return url;
  } catch (startupError) {
    try {
      await shutdown();
    } catch (cleanupError) {
      throw new AggregateError(
        [startupError, cleanupError],
        "Hesperia Elysia startup and cleanup failed",
        { cause: startupError },
      );
    }

    throw startupError;
  }
}

await start();
