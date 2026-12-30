import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const effectsBuilds = [
  "build-server-effects",
  "refuse-conflicting-selectors",
  "build-client-override",
  "refuse-incomplete-client-pair",
  "refuse-host-capability",
  "refuse-transformed-dependency",
] as const;

export type EffectsBuild = (typeof effectsBuilds)[number];

type WorkerCall =
  | EffectsBuild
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
  readonly seedMode: "combined";
  readonly seedCreateMs: null;
  readonly seedWriteMs: null;
  readonly seedTotalMs: number;
  readonly seedReturned: boolean;
};

type PreloadTiming = {
  readonly stage: "child.preload";
  readonly configMs: number;
  readonly setupMs: number;
  readonly readyToExitMs?: number;
  readonly captureMs?: number;
  readonly lastMark: "ready" | "entered" | "returned" | "failed";
};

type TimingDetail =
  | PreloadTiming
  | { readonly stage: "call.begin" | "seed.begin" | "spawn.return" }
  | ({ readonly stage: "seed.settled" } & SeedFields)
  | { readonly stage: "exit.observed"; readonly exitCode: number }
  | { readonly stage: "call.settled"; readonly outcome: "fulfilled" | "rejected" | "threw" };

export interface ProjectWorkerTiming {
  seed(started: number, returned: boolean): void;
  spawned(pid: number): void;
  exited(exitCode: number): void;
  observePreload(captureDirectory: string): (() => void) | undefined;
}

const active = new Map<string, Observation>();
let calls = 0;
const effectCalls = new Set<EffectsBuild>();

// The worker's stderr is a product pipe. Use a private, fixed-size slot beside the seed template,
// outside both the coverage fragments and the strictly inventoried package receipts.
function clockPath(captureDirectory: string, invocationId: string): string {
  return join(dirname(captureDirectory), `timing-${invocationId}.bin`);
}

function transferSample(path: string, slot: Uint32Array, write: boolean): boolean {
  const entry = lstatSync(path, { throwIfNoEntry: false });

  if (!entry?.isFile() || entry.nlink !== 1 || entry.size !== slot.byteLength) return false;

  const fd = openSync(path, write ? "r+" : "r");

  try {
    const file = fstatSync(fd);

    if (!file.isFile() || file.dev !== entry.dev || file.ino !== entry.ino) return false;

    return (write ? writeSync(fd, slot) : readSync(fd, slot)) === slot.byteLength;
  } finally {
    closeSync(fd);
  }
}

export function preloadClock(): number | undefined {
  try {
    return performance.now();
  } catch {
    return undefined;
  }
}

export function observeChildPreload(
  captureDirectory: string,
  invocationId: string,
  started: number | undefined,
  configured: number | undefined,
): ((captured?: boolean) => void) | undefined {
  try {
    if (started === undefined || configured === undefined) return undefined;

    const ready = performance.now();
    const path = clockPath(captureDirectory, invocationId);
    const sample = new Uint32Array([
      process.pid,
      Math.round(configured - started),
      Math.round(ready - configured),
      0,
      0,
      1,
    ]);

    // The parent provisions the slot. Each mark is usable even if the next one is missing.
    if (!transferSample(path, sample, true)) return undefined;

    let terminal: number | undefined;

    return (captured) => {
      try {
        const now = performance.now();

        if (captured === undefined) {
          terminal = now;
          sample[3] = Math.round(now - ready);
          sample[5] = 2;
        } else {
          if (terminal === undefined) return;

          sample[4] = Math.round(now - terminal);
          sample[5] = captured ? 3 : 4;
        }

        transferSample(path, sample, true);
      } catch {
        // A missing observation cannot change the worker's exit or capture result.
      }
    };
  } catch {
    return undefined;
  }
}

function readChildSample(path: string, childPid: number | undefined): PreloadTiming | undefined {
  const slot = new Uint32Array(6);

  if (!transferSample(path, slot, false)) return undefined;

  const [pid, configMs, setupMs, readyToExitMs, captureMs, state] = slot;
  const lastMark = (["ready", "entered", "returned", "failed"] as const)[state! - 1];

  if (pid !== childPid || !lastMark) return;

  return {
    stage: "child.preload",
    configMs: configMs!,
    setupMs: setupMs!,
    ...(lastMark !== "ready" ? { readyToExitMs } : {}),
    ...(lastMark === "returned" || lastMark === "failed" ? { captureMs } : {}),
    lastMark,
  };
}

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
  const effects = effectsBuilds.find((label) => label === call);

  if (
    process.env.HESPERIA_COVERAGE_WORKER_CAPTURE !== "1" ||
    !runId ||
    !/^[a-f0-9-]{36}$/u.test(runId) ||
    (effects ? effectCalls.has(effects) : calls >= 10)
  )
    return operation();

  const key = rootKey(root);

  if (active.has(key)) return operation();

  // Test files may run in either order. Keep IDs 1 through 10 reserved for the existing controls.
  const observation: Observation = {
    runId,
    call,
    callId: effects ? 10 + effectCalls.add(effects).size : ++calls,
    started: performance.now(),
  };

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
    seed(started, returned) {
      const done = performance.now();

      report(observation, {
        stage: "seed.settled",
        seedMode: "combined",
        seedCreateMs: null,
        seedWriteMs: null,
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
    observePreload(captureDirectory) {
      try {
        const path = clockPath(captureDirectory, invocationId);

        writeFileSync(path, new Uint32Array(6), { flag: "wx", mode: 0o600 });

        return () => {
          try {
            const sample = readChildSample(path, observation.childPid);

            if (sample) report(observation, sample);
          } catch {
            // Retirement may run long after the original operation failed or timed out.
          }
        };
      } catch {
        return undefined;
      }
    },
  };
}
