import { writeSync } from "node:fs";
import { resolve } from "node:path";

type WorkerCall =
  | "plugin.changed.development"
  | "plugin.recovered.development"
  | "plugin.recovered.production"
  | "reload.first.editor"
  | "reload.second.editor"
  | "reload.second.check"
  | "reload.second.production"
  | "reload.third.editor"
  | "reload.invalid.editor"
  | "reload.blocked.editor";

interface Observation {
  readonly runId: string;
  readonly call: WorkerCall;
  readonly callId: number;
  readonly started: number;
  invocationId?: string;
  childPid?: number;
}

type SeedFields = {
  readonly seedCreateMs: number | null;
  readonly seedWriteMs: number | null;
  readonly seedTotalMs: number;
  readonly seedReturned: boolean;
};

type TimingDetail =
  | { readonly stage: "call.begin" | "seed.begin" | "spawn.return" }
  | ({ readonly stage: "seed.settled" } & SeedFields)
  | { readonly stage: "exit.observed"; readonly exitCode: number }
  | { readonly stage: "call.settled"; readonly outcome: "fulfilled" | "rejected" | "threw" };

export interface ProjectWorkerTiming {
  seed(started: number, created: number | undefined, returned: boolean): void;
  spawned(pid: number): void;
  exited(exitCode: number): void;
}

const active = new Map<string, Observation>();
let calls = 0;

function rootKey(path: string): string {
  const absolute = resolve(path);

  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function report(observation: Observation, detail: TimingDetail): void {
  try {
    const line = `Project worker timing ${JSON.stringify({
      runId: observation.runId,
      driverPid: process.pid,
      call: observation.call,
      callId: observation.callId,
      invocationId: observation.invocationId,
      childPid: observation.childPid,
      elapsedMs: Math.round(performance.now() - observation.started),
      ...detail,
    })}\n`;

    if (line.length <= 384) writeSync(2, line);
  } catch {
    // Observation must preserve the original operation and retirement outcomes.
  }
}

export function observeProjectWorkerCall<T>(
  root: string,
  call: WorkerCall,
  operation: () => Promise<T>,
): Promise<T> {
  const runId = process.env.HESPERIA_COVERAGE_RUN_ID;

  if (
    process.env.HESPERIA_COVERAGE_WORKER_CAPTURE !== "1" ||
    !runId ||
    !/^[a-f0-9-]{36}$/u.test(runId) ||
    calls >= 10
  )
    return operation();

  const key = rootKey(root);

  if (active.has(key)) return operation();

  const observation: Observation = { runId, call, callId: ++calls, started: performance.now() };

  active.set(key, observation);
  report(observation, { stage: "call.begin" });

  const finish = (outcome: "fulfilled" | "rejected" | "threw"): void => {
    active.delete(key);
    report(observation, { stage: "call.settled", outcome });
  };

  try {
    const result = operation();

    void result.then(
      () => finish("fulfilled"),
      () => finish("rejected"),
    );

    return result;
  } catch (error) {
    finish("threw");

    throw error;
  }
}

export function bindProjectWorkerTiming(
  cwd: unknown,
  invocationId: string,
): ProjectWorkerTiming | undefined {
  if (typeof cwd !== "string") return undefined;

  const observation = active.get(rootKey(cwd));

  if (!observation || observation.invocationId !== undefined) return undefined;

  observation.invocationId = invocationId;
  report(observation, { stage: "seed.begin" });

  return {
    seed(started, created, returned) {
      const done = performance.now();

      report(observation, {
        stage: "seed.settled",
        seedCreateMs: created === undefined ? null : Math.round(created - started),
        seedWriteMs: created === undefined ? null : Math.round(done - created),
        seedTotalMs: Math.round(done - started),
        seedReturned: returned,
      });
    },
    spawned(pid) {
      observation.childPid = pid;
      report(observation, { stage: "spawn.return" });
    },
    exited(exitCode) {
      report(observation, { stage: "exit.observed", exitCode });
    },
  };
}
