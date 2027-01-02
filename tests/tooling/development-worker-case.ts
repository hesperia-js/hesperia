import type { test } from "bun:test";
import {
  startEmittedServer,
  stopEmittedServer,
  waitForEmittedServerURL,
  waitWithin,
} from "./emitted-server.ts";

const selectedCase = process.env.HESPERIA_TOOLING_DEVELOPMENT_CASE;
const development = new URL(import.meta.resolve("@hesperia/tooling")).pathname.endsWith(
  "/dist/development/project-service.js",
);

export const developmentRetirementMs = 12_000;

type Retire = () => Promise<void>;
type Launch = (own: (close: Retire) => void) => Promise<URL>;

/** Request shutdown without waiting for the server's event stream to finish cancelling. */
export async function retireDevelopmentServer(
  cancel: () => Promise<void> | undefined,
  close: Retire,
): Promise<void> {
  const [reader, server] = await Promise.allSettled([
    Promise.resolve().then(cancel),
    Promise.resolve().then(close),
  ]);

  if (reader.status === "rejected" && server.status === "rejected")
    throw new AggregateError([reader.reason, server.reason], "Event and server retirement failed");

  if (reader.status === "rejected") throw reader.reason;

  if (server.status === "rejected") throw server.reason;
}

/** Retain the fixture from launch until the server and both output readers have retired. */
export function workerFixture(
  root: string,
  launch: Launch = (own) => startWorkerServer(root, own),
) {
  let started = false;
  let close: Retire | undefined;

  async function start(): Promise<URL> {
    if (started) throw new Error("Development fixture already started");

    started = true;

    return launch((retire) => {
      close = retire;
    });
  }

  async function run(
    exercise: () => Promise<void>,
    release: () => Promise<void>,
    cancel?: () => Promise<void> | undefined,
  ): Promise<void> {
    const failures: unknown[] = [];

    try {
      await exercise();
    } catch (error) {
      failures.push(error);
    }

    async function cancelEvents() {
      const pending = cancel?.();

      if (pending)
        await waitWithin(
          pending,
          developmentRetirementMs,
          `Development event cancellation unconfirmed: ${root}`,
        );
    }

    async function shutdown() {
      if (close) await close();
      else if (started) throw new Error(`Missing shutdown handle for development fixture: ${root}`);
    }

    try {
      await retireDevelopmentServer(cancelEvents, shutdown);
      await release();
    } catch (error) {
      failures.push(error);
    }

    if (failures.length > 1)
      throw new AggregateError(failures, `Development fixture or cleanup failed: ${root}`);

    if (failures.length) throw failures[0];
  }

  return { start, run };
}

async function startWorkerServer(root: string, own: (close: Retire) => void): Promise<URL> {
  if (development) {
    const { devProject }: typeof import("../../packages/tooling/dist/server.js") = await import(
      new URL("server.js", import.meta.resolve("@hesperia/tooling")).href
    );
    const server = await devProject(root, { port: 0 });

    own(() => server.close());

    return server.url;
  }

  const running = startEmittedServer(root, "dev", ["--conditions=development"]);

  async function close(): Promise<void> {
    const stop = await stopEmittedServer(running.child);

    await waitWithin(
      Promise.all([running.child.exited, running.stdoutTask, running.stderrTask]),
      1_000,
      "Development server did not retire with both output streams",
    );

    if (
      !stop.signalRequested ||
      stop.signalRequestError ||
      stop.forcedCleanup ||
      stop.exitCode !== 0 ||
      running.stdoutError ||
      running.stderrError
    )
      throw new Error(
        `Development server shutdown failed: ${JSON.stringify(stop)}\n` +
          `${String(running.stdoutError ?? "")} ${String(running.stderrError ?? "")}\n` +
          `${running.stderr}\n${running.stdout}`,
      );
  }

  own(close);

  try {
    return await waitForEmittedServerURL(running, "dev");
  } catch (failure) {
    throw new Error(`Development startup failed\n${running.stderr}\n${running.stdout}`, {
      cause: failure,
    });
  }
}

type Format = "typescript" | "json";

/** Keep the server, worker client and test spies in one natively selected development graph. */
export function developmentWorkerTest(file: string, register: typeof test) {
  return function caseWithWorker(
    title: string,
    run: (format: Format) => Promise<void>,
    timeout: number,
    formats: readonly Format[] = ["typescript"],
  ): void {
    register(
      title,
      async () => {
        if (selectedCase !== undefined) {
          if (!development || selectedCase !== title)
            throw new Error(`Unexpected development worker case or profile: ${title}`);

          await run("typescript");
          await Bun.write(Bun.stdout, `\nVerified development worker: ${title}\n`);

          return;
        }

        const deadline = performance.now() + timeout;

        for (const format of formats) {
          if (format === "json" || development) await run(format);
          else await runChild(file, title, deadline);
        }
      },
      timeout,
    );
  };
}

async function runChild(file: string, title: string, deadline: number): Promise<void> {
  if (deadline - performance.now() <= 3_000)
    throw new Error(`No development child retirement budget left for ${title}`);

  const pattern = title.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const child = Bun.spawn(
    [
      process.execPath,
      "test",
      "--conditions=development",
      file,
      `--test-name-pattern=^${pattern}$`,
    ],
    {
      env: { ...process.env, HESPERIA_TOOLING_DEVELOPMENT_CASE: title },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  let stdout = "";
  let stderr = "";
  const out = child.stdout.getReader();
  const err = child.stderr.getReader();
  const work = [
    child.exited,
    drain(out, (chunk) => {
      stdout += chunk;
    }),
    drain(err, (chunk) => {
      stderr += chunk;
    }),
  ] as const;

  try {
    const [status] = await waitWithin(
      Promise.all(work),
      Math.max(1, deadline - performance.now() - 3_000),
      "Development test child exceeded its run budget",
    );
    const receipts = stdout
      .split(/\r?\n/u)
      .filter((line) => line === `Verified development worker: ${title}`);

    if (status !== 0 || child.signalCode !== null || receipts.length !== 1)
      throw new Error(`Exit ${status}, signal ${child.signalCode}, receipts ${receipts.length}`);
  } catch (failure) {
    const causes: unknown[] = [failure];
    const forced = child.exitCode === null && child.signalCode === null;

    if (forced) {
      try {
        child.kill("SIGKILL");
      } catch (error) {
        causes.push(error);
      }
    }

    try {
      const joined = await waitWithin(
        Promise.allSettled([...work, out.cancel(), err.cancel()]),
        Math.max(1, deadline - performance.now() - 500),
        "Development child exit or pipe retirement is unconfirmed",
      );

      for (const item of joined) {
        if (item.status === "rejected" && item.reason !== failure) causes.push(item.reason);
      }
    } catch (error) {
      causes.push(error);
    }

    // Joining the runner and its pipes cannot prove retirement of descendants after a kill.
    if (forced || child.signalCode !== null || child.exitCode !== 0)
      causes.push(
        new Error(`Child ${child.pid} failed; worker or Chromium retirement is unconfirmed`),
      );

    throw new AggregateError(causes, `Development worker ${file} > ${title}\n${stderr}\n${stdout}`);
  }
}

async function drain(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  append: (chunk: string) => void,
): Promise<void> {
  const decoder = new TextDecoder();

  while (true) {
    const { value, done } = await reader.read();

    if (done) {
      append(decoder.decode());

      return;
    }

    append(decoder.decode(value, { stream: true }));
  }
}
