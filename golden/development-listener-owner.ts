import type { ChildProcessByStdio } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

type DevelopmentJoinState = Readonly<{
  pid: number;
  marker: boolean;
  exitObserved: boolean;
  statusAvailable: boolean;
  stdoutEnded: boolean;
  stdoutClosed: boolean;
}>;

export function openDevelopmentListener({
  spawnChild,
  startupInterrupted,
  traceStartup,
  register,
  onReportedFailure,
  onJoined,
}: {
  spawnChild: () => ChildProcessByStdio<Writable, Readable, null>;
  startupInterrupted: Error;
  traceStartup: (phase: string, event: "begin" | "complete" | "interrupted" | "failed") => void;
  register: (
    stop: () => void,
    resource: { close(): Promise<void> },
    pendingJoin: () => DevelopmentJoinState | undefined,
  ) => void;
  onReportedFailure: () => void;
  onJoined: () => void;
}): Promise<URL> {
  const child = spawnChild();
  const ready = Promise.withResolvers<URL>();
  const joined = Promise.withResolvers<void>();
  let failure: Error | undefined;
  let reported = false;
  let stopping = false;
  let exited = false;
  let closed = false;
  let retired = false;

  function stop() {
    if (stopping) return;
    stopping = true;
    traceStartup("development-stop", "begin");
    if (!reported) ready.reject(startupInterrupted);
    if (!child.stdin.destroyed) child.stdin.end();
  }

  function pendingJoin(): DevelopmentJoinState | undefined {
    if (!stopping || retired || !child.pid) return undefined;

    return {
      pid: child.pid,
      marker: closed,
      exitObserved: exited,
      statusAvailable: child.exitCode !== null || child.signalCode !== null,
      stdoutEnded: child.stdout.readableEnded,
      stdoutClosed: child.stdout.closed,
    };
  }

  function fail() {
    failure ??= new Error("Golden development listener failed");
    ready.reject(failure);
    stop();
    if (reported) onReportedFailure();
  }

  register(
    stop,
    {
      async close() {
        stop();
        await joined.promise;
        if (failure) throw failure;
      },
    },
    pendingJoin,
  );

  child.on("error", fail);
  child.stdin.on("error", fail);
  child.stdout.on("error", fail);
  const lines = createInterface({ input: child.stdout });

  lines.on("error", fail);
  lines.on("line", (line) => {
    if (!child.pid) return fail();

    if (line === `closed ${child.pid}` && stopping && !closed) {
      traceStartup("development-closed-marker", "complete");
      closed = true;
      return;
    }

    const match = /^listening (\d+) (\d{1,5})$/.exec(line);

    if (!match || Number(match[1]) !== child.pid || reported || closed) return fail();
    const selectedPort = Number(match[2]);

    if (selectedPort < 1 || selectedPort > 65535) return fail();
    reported = true;

    if (stopping || exited || child.exitCode !== null || child.signalCode !== null) {
      if (!stopping) fail();
      return;
    }

    traceStartup("development-port-admitted", "complete");
    ready.resolve(new URL(`http://127.0.0.1:${selectedPort}/`));
  });
  child.once("exit", (code, signal) => {
    traceStartup(
      "development-exit",
      stopping && code === 0 && signal === null ? "complete" : "failed",
    );
    exited = true;
    if (!stopping || code !== 0 || signal !== null) fail();
  });
  child.once("close", (code, signal) => {
    retired = true;
    traceStartup(
      "development-pipes-close",
      stopping && exited && closed && code === 0 && signal === null ? "complete" : "failed",
    );
    onJoined();
    if (!stopping || !exited || !closed || code !== 0 || signal !== null) fail();
    joined.resolve();
  });

  return ready.promise;
}
