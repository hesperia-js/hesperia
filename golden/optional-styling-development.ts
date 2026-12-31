import { createHash } from "node:crypto";
import { writeSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const traceEnabled =
  process.env.HESPERIA_GOLDEN_OWNER_PIPE === "1" &&
  (process.env.HESPERIA_GOLDEN_STARTUP_TRACE === "1" ||
    (process.env.HESPERIA_GOLDEN_STARTUP_TRACE === undefined &&
      process.env.GITHUB_ACTIONS === "true" &&
      Boolean(process.env.GOLDEN_PROJECT)));
const traceOrigin = traceEnabled ? performance.now() : undefined;
let traceCount = 0;

function trace(phase: string, event: "begin" | "complete" | "failed" | "interrupted"): void {
  if (traceOrigin === undefined || traceCount >= 16) return;

  traceCount++;

  try {
    const line = `[hesperia-golden-development-trace] ${JSON.stringify({
      pid: process.pid,
      sequence: traceCount,
      elapsedMs: Math.round(performance.now() - traceOrigin),
      phase,
      event,
    })}`;

    // An asynchronous write here could itself give an idle loop more work.
    if (phase === "before-exit" || phase === "exit-hook" || phase === "cleanup-turn")
      writeSync(2, line + "\n");
    else console.error(line);
  } catch {
    // Preserve the original setup or retirement result.
  }
}

const shutdown = Promise.withResolvers<void>();
let stopping = false;

function stop(cause: "owner-eof" | "sigint" | "sigterm"): void {
  if (stopping) return;
  stopping = true;
  trace(cause, "begin");
  shutdown.resolve();
}

function onInterrupt(): void {
  stop("sigint");
}

function onTerminate(): void {
  stop("sigterm");
}

if (traceEnabled) {
  process.stdin.once("close", () => trace("stdin-close", "complete"));
  process.once("beforeExit", () => trace("before-exit", "begin"));
  process.once("exit", () => trace("exit-hook", "begin"));
}

process.stdin.once("end", () => stop("owner-eof"));
process.stdin.resume();
process.on("SIGINT", onInterrupt);
process.on("SIGTERM", onTerminate);

try {
  trace("module-import", "begin");
  const entry = resolve(import.meta.dir, "../packages/tooling/dist/development/server.js");
  const { devProject }: typeof import("../packages/tooling/dist/server.js") = await import(
    pathToFileURL(entry).href
  );

  const { ProjectError } = await import("@hesperia/tooling/project-service");

  trace("module-import", "complete");

  if (!stopping) {
    const root = resolve(import.meta.dir, "fixtures/optional-styling");

    trace("dev-project", "begin");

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

      trace("dev-project", "failed");
      throw cause;
    });

    trace("dev-project", "complete");

    try {
      const { url } = listener;

      if (url.href !== `http://127.0.0.1:${url.port}/` || !url.port)
        throw new Error("Unexpected Golden development listener origin");

      if (!stopping) console.log(`listening ${process.pid} ${url.port}`);
      await shutdown.promise;
    } finally {
      let closed = false;

      trace("listener-close", "begin");

      try {
        await listener.close();
        closed = true;
      } finally {
        trace("listener-close", closed ? "complete" : "failed");
      }
    }
  }

  console.log(`closed ${process.pid}`);
  trace("closed-marker", "complete");
} finally {
  trace("process-cleanup", "begin");
  process.off("SIGINT", onInterrupt);
  process.off("SIGTERM", onTerminate);
  process.stdin.destroy();
  trace("process-cleanup", "complete");
}

// Sample once without holding the child open. Only the owner can confirm exit and pipe closure.
if (traceEnabled) {
  let sample: ReturnType<typeof setTimeout> | undefined;

  try {
    sample = setTimeout(() => trace("cleanup-turn", "complete"), 1000);
    sample.unref();
  } catch {
    // Observability must not leave a referenced timer if unref is unavailable.
    if (sample) clearTimeout(sample);
  }
}
