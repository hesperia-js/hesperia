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
import type { CoverageFile } from "../../../scripts/ci/coverage-collector.ts";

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
  | EntrySample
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

// The checking wrapper opens a session itself. "open2" means a second entry, not a
// particular target. Names here describe function entries, never completion or duration.
const entries = [
  ["check", "compiler/src/checking.ts", "checkProjectModules", 1],
  ["merge", "tooling/src/project.ts", "mergeVirtualFiles", 1],
  ["open2", "compiler/src/checking.ts", "openCheckingProject", 2],
  ["app", "elysia/src/app-analysis.ts", "analyzeConfiguredApp", 1],
  ["effects", "elysia/src/effect-analysis.ts", "analyzeConfiguredEffects", 1],
  ["refs", "tooling/src/project.ts", "referencedProjectIds", 1],
  ["emit", "compiler/src/project-compilation.ts", "emitCheckingSession", 1],
  ["frame", "tooling/src/project-worker.ts", "writeWorkerFrame", 1],
] as const;

type CounterFile = Pick<CoverageFile, "path" | "fnMap" | "f">;
type Counters = Readonly<Record<string, CounterFile>>;
type EntrySample = {
  readonly stage: "child.sample";
  readonly afterMs: number | null;
  readonly byMs: number;
  readonly marks: readonly string[];
};

// Keep the six original clock words. A group with no hit mask is incomplete.
// Recovery on forced termination is best effort, with no atomic-write assumption.
const headerWords = 6;
const extendedWords = headerWords + 3 * entries.length;

/** Read the existing worker counters without changing their values or installing hooks on them. */
export function workerEntrySampler(
  root: string,
  seed: Counters,
  current: () => Counters | undefined,
): (slot: Uint32Array, elapsed: () => number) => boolean {
  const probes = entries.map(([, source, name, threshold], index) => {
    const path = resolve(root, "packages", source);
    const prepared = seed[path];

    if (prepared?.path !== path) return;

    const matches = Object.keys(prepared.fnMap).filter((key) => prepared.fnMap[key]!.name === name);

    if (matches.length !== 1) return;

    const key = matches[0]!;
    const { line, column } = prepared.fnMap[key]!.decl.start;

    return { path, name, threshold, key, line, column, bit: 1 << index };
  });

  let seen = 0;
  let nextGroup = headerWords;
  let previousClear = 0;
  let previousStart = 0;

  return (slot: Uint32Array, elapsed: () => number): boolean => {
    try {
      const beforeMs = Math.floor(elapsed());
      const coverage = current();
      let clear = 0;
      let hits = 0;

      for (const probe of probes) {
        if (!coverage || !probe || (seen & probe.bit) !== 0) continue;

        const file = Object.getOwnPropertyDescriptor(coverage, probe.path)?.value as
          | CounterFile
          | undefined;
        const location = file?.fnMap[probe.key];
        const count = file && Object.getOwnPropertyDescriptor(file.f, probe.key)?.value;

        if (
          file?.path !== probe.path ||
          location?.name !== probe.name ||
          location.decl.start.line !== probe.line ||
          location.decl.start.column !== probe.column ||
          typeof count !== "number" ||
          !Number.isSafeInteger(count) ||
          count < 0
        )
          continue;

        if (count >= probe.threshold) hits |= probe.bit;
        else clear |= probe.bit;
      }

      // A synchronous stretch may span several entries. Publish one window for the whole
      // group. A lower bound requires a previous, readable below-threshold count for each.
      const afterMs = Math.ceil(elapsed());

      if (
        !Number.isSafeInteger(beforeMs) ||
        beforeMs < previousStart ||
        afterMs < beforeMs ||
        !Number.isSafeInteger(afterMs) ||
        afterMs >= 0xffff_ffff
      )
        return false;

      if (hits) {
        const offset = nextGroup;

        slot[offset] = (previousClear & hits) === hits ? previousStart + 1 : 0;
        slot[offset + 1] = afterMs + 1;
        slot[offset + 2] = hits;
        nextGroup += 3;
        seen |= hits;
      }

      previousClear = clear;
      previousStart = beforeMs;

      return hits !== 0;
    } catch {
      previousClear = 0;

      return false;
    }
  };
}

// Only the six effects calls have room for observations. At most eight polls publish,
// after the mutable counters have been read. The timer cannot keep a worker alive.
function startSampling(
  path: string,
  slot: Uint32Array,
  ready: number,
  prepare: () => ReturnType<typeof workerEntrySampler>,
): (() => void) | undefined {
  try {
    const sample = prepare();
    let polls = 0;
    let stopped = false;

    const elapsed = () => performance.now() - ready;

    const tick = () => {
      if (stopped) return;

      try {
        const changed = sample(slot, elapsed);

        polls++;

        if ((changed && !transferSample(path, slot, true)) || polls >= 360) {
          stopped = true;
          clearInterval(timer);
        }
      } catch {
        stopped = true;
        clearInterval(timer);
      }
    };

    const timer = setInterval(tick, 250);

    try {
      timer.unref();
    } catch {
      clearInterval(timer);

      return undefined;
    }

    return () => {
      stopped = true;
      clearInterval(timer);
      sample(slot, elapsed);
    };
  } catch {
    return undefined;
  }
}

/** Decode first observations. Missing counters and truncated tails remain unknown. */
export function readWorkerEntries(slot: Uint32Array): EntrySample[] {
  const groups: EntrySample[] = [];
  let seen = 0;

  for (let offset = headerWords; offset + 2 < slot.length; offset += 3) {
    const after = slot[offset]!;
    const by = slot[offset + 1]!;
    const hits = slot[offset + 2]!;

    if (!by || after > by || !hits || hits >= 1 << entries.length || (seen & hits) !== 0) break;

    seen |= hits;
    groups.push({
      stage: "child.sample",
      afterMs: after === 0 ? null : after - 1,
      byMs: by - 1,
      marks: entries.filter((_, i) => (hits & (1 << i)) !== 0).map(([label]) => label),
    });
  }

  return groups;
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
  prepare: () => ReturnType<typeof workerEntrySampler>,
): ((captured?: boolean) => void) | undefined {
  try {
    if (started === undefined || configured === undefined) return undefined;

    const ready = performance.now();
    const path = clockPath(captureDirectory, invocationId);
    const extended =
      lstatSync(path, { throwIfNoEntry: false })?.size ===
      extendedWords * Uint32Array.BYTES_PER_ELEMENT;
    const sample = new Uint32Array(extended ? extendedWords : headerWords);

    sample.set([
      process.pid,
      Math.round(configured - started),
      Math.round(ready - configured),
      0,
      0,
      1,
    ]);

    // The parent provisions the slot. Each mark is usable even if the next one is missing.
    if (!transferSample(path, sample, true)) return undefined;

    const stop = extended ? startSampling(path, sample, ready, prepare) : undefined;
    let terminal: number | undefined;

    return (captured) => {
      try {
        const now = performance.now();

        if (captured === undefined) {
          terminal = now;
          sample[3] = Math.round(now - ready);
          sample[5] = 2;
          stop?.();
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

function readChildSample(
  path: string,
  childPid: number | undefined,
  slot: Uint32Array,
): PreloadTiming | undefined {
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
        const slot = new Uint32Array(
          effectsBuilds.some((name) => name === observation.call) ? extendedWords : headerWords,
        );

        writeFileSync(path, slot, { flag: "wx", mode: 0o600 });

        return () => {
          try {
            const sample = readChildSample(path, observation.childPid, slot);

            if (!sample) return;

            report(observation, sample);

            for (const group of readWorkerEntries(slot)) report(observation, group);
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
