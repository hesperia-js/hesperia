import { createHash } from "node:crypto";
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
  | PhaseWindow
  | PhaseMapping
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

type CounterFile = Pick<CoverageFile, "path" | "fnMap" | "f"> &
  Partial<Pick<CoverageFile, "statementMap" | "s" | "__hesperiaInstrumentedSourceSha256">>;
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

const phaseCalls = new Set<WorkerCall>(["reload.second.production", "refuse-host-capability"]);

// The coordinates are authored Istanbul statement starts on signed #400.
const phaseSites = [
  ["tooling/src/project-worker.ts", 489, 22], // after loader, before request read
  ["tooling/src/project.ts", 5382, 24], // actual project configuration
  ["tooling/src/project.ts", 5384, 2], // config returned
  ["tooling/src/project.ts", 4637, 16], // authored source discovery
  ["tooling/src/project.ts", 4663, 18], // initial file walk returned
  ["tooling/src/project.ts", 4693, 2], // import loop returned
  ["tooling/src/project.ts", 27538, 33], // plugin source/config preparation
  ["tooling/src/project.ts", 27563, 2], // import preparation and transforms returned
  ["tooling/src/project.ts", 28158, 27], // authored checking entered
  ["tooling/src/project.ts", 28163, 2], // authored checking returned
  ["tooling/src/project.ts", 28606, 6], // final native checking entered
  ["tooling/src/project.ts", 28608, 4], // final session owned
  ["tooling/src/project.ts", 29684, 33], // browser compiler emission
  ["tooling/src/project.ts", 29688, 6], // browser compiler emission returned
  ["tooling/src/project.ts", 6376, 17], // actual browser Bun.build
  ["tooling/src/project.ts", 6641, 2], // Bun.build returned
] as const;

const phasePairs = [
  ["pre-entry", null, 0],
  ["entry", 0, 1],
  ["config", 1, 2],
  ["load", 3, 4],
  ["imports", 4, 5],
  ["inputs", 6, 7],
  ["check1", 8, 9],
  ["check2", 10, 11],
  ["emit", 12, 13],
  ["host", 14, 15],
] as const;

// Address every checkpoint in memory. Publish in-progress only at important boundaries.
const phaseFlushSites =
  (1 << 5) | (1 << 8) | (1 << 9) | (1 << 10) | (1 << 11) | (1 << 13) | (1 << 14) | (1 << 15);
const phaseHeaderWords = 5;
const phaseDataWords = phaseHeaderWords + 2 * phaseSites.length;
const phaseDigestWords = 8;
const phaseWords = phaseDataWords + phaseDigestWords;
const phaseMasks = (1 << phaseSites.length) - 1;

type PhaseWindow = {
  readonly stage: "child.phase";
  readonly phase: (typeof phasePairs)[number][0];
  readonly begin?: readonly [number | null, number];
  readonly end?: readonly [number | null, number];
  readonly terminal: boolean;
};

type PhaseMapping = {
  readonly stage: "child.phase-map";
} & (
  | { readonly available: false }
  | {
      readonly available: true;
      readonly seeded: number;
      readonly live: number;
      readonly invalid: number;
      readonly terminal: boolean;
    }
);

type StatementRow = Pick<CoverageFile, "path" | "statementMap" | "s"> &
  Pick<CoverageFile, "__hesperiaInstrumentedSourceSha256">;
type PhaseSite = NonNullable<ReturnType<typeof bindPhaseSite>>;

function bindPhaseSite(seed: Counters, root: string, index: number) {
  const [source, line, column] = phaseSites[index]!;
  const path = resolve(root, "packages", source);
  const file = seed[path];

  if (file?.path !== path) return;

  const statementMap = file.statementMap;

  if (!statementMap || !file.s) return;

  const keys = Object.keys(statementMap).filter((key) => {
    const { start, end } = statementMap[key]!;

    return start.line === line && start.column === column && end != null;
  });

  if (keys.length !== 1 || file.s[keys[0]!] !== 0) return;

  const key = keys[0]!;
  const end = statementMap[key]!.end!;
  const identity = file.__hesperiaInstrumentedSourceSha256;

  if (!identity) return;

  return { path, key, line, column, end, identity, bit: 1 << index };
}

function phaseCount(site: PhaseSite, coverage: Counters): number | "invalid" | undefined {
  const file = Object.getOwnPropertyDescriptor(coverage, site.path)?.value as
    | StatementRow
    | undefined;

  if (!file) return;
  if (file.path !== site.path || !file.statementMap || !file.s) return "invalid";

  // The worker entry can exit before its generated identity footer runs. The exact
  // prepared coordinate still binds its bootstrap row under the admitted loader.
  if (
    file.__hesperiaInstrumentedSourceSha256 !== undefined &&
    file.__hesperiaInstrumentedSourceSha256 !== site.identity
  )
    return "invalid";

  const location = file.statementMap[site.key];
  const count = Object.getOwnPropertyDescriptor(file.s, site.key)?.value;

  if (
    !location?.end ||
    location.start.line !== site.line ||
    location.start.column !== site.column ||
    location.end.line !== site.end.line ||
    location.end.column !== site.end.column ||
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 0
  )
    return "invalid";

  return count;
}

function createPhaseSampler(root: string, seed: Counters, current: () => Counters | undefined) {
  // Only called for the two focused children after their parent provisions the side slot.
  const probes = phaseSites.map((_, index) => bindPhaseSite(seed, root, index));
  const seeded = probes.reduce((mask, site) => mask | (site?.bit ?? 0), 0);
  let first = true;
  let previousClear = 0;
  let previousStart = 0;
  let seen = 0;
  let confirmed = 0;
  let invalid = 0;

  return (slot: Uint32Array, time: () => number): boolean => {
    try {
      const before = Math.floor(time());
      const live = current();
      let hits = 0;
      let clear = 0;
      let lost = 0;

      for (const site of probes) {
        if (!live || !site) continue;
        const count = phaseCount(site, live);

        if (count === undefined) {
          if (confirmed & site.bit) lost |= site.bit;
          continue;
        }

        if (count === "invalid") {
          lost |= site.bit;
          continue;
        }

        confirmed |= site.bit;

        if (count === 0) {
          if (seen & site.bit) lost |= site.bit;
          clear |= site.bit;
        } else if (count === 1) {
          hits |= site.bit;
        } else {
          lost |= site.bit;
        }
      }

      if (!live) lost |= confirmed;

      const after = Math.ceil(time());

      if (
        !Number.isSafeInteger(before) ||
        !Number.isSafeInteger(after) ||
        before < previousStart ||
        after < before ||
        after >= 0xffff_ffff
      )
        return false;

      const newlyInvalid = lost & ~invalid;

      invalid |= lost;
      const entered = hits & ~seen & ~invalid;

      for (let i = 0; i < probes.length; i++) {
        if ((entered & (1 << i)) === 0) continue;
        const offset = phaseHeaderWords + 2 * i;

        slot[offset] = previousClear & (1 << i) ? previousStart + 1 : 0;
        slot[offset + 1] = after + 1;
      }

      slot[1] = 1;
      slot[2] = invalid;
      slot[3] = seeded;
      slot[4] = confirmed;
      previousClear = clear;
      previousStart = before;
      seen |= hits;

      const publish = first || newlyInvalid !== 0 || (entered & phaseFlushSites) !== 0;

      first = false;
      return publish;
    } catch {
      previousClear = 0;
      return false;
    }
  };
}

function phasePayload(slot: Uint32Array): Uint8Array {
  return new Uint8Array(slot.buffer, slot.byteOffset, phaseDataWords * 4);
}

function phaseDigest(slot: Uint32Array): Uint8Array {
  return new Uint8Array(slot.buffer, slot.byteOffset + phaseDataWords * 4, phaseDigestWords * 4);
}

function sealPhaseSlot(slot: Uint32Array): void {
  phaseDigest(slot).set(createHash("sha256").update(phasePayload(slot)).digest());
}

function phaseMapping(slot: Uint32Array, childPid: number | undefined): PhaseMapping {
  const [pid, state, invalid, seeded, live] = slot;

  if (
    pid !== childPid ||
    (state !== 1 && state !== 2) ||
    seeded! > phaseMasks ||
    ((invalid! | live!) & ~seeded!) !== 0
  )
    return { stage: "child.phase-map", available: false };

  const expected = createHash("sha256").update(phasePayload(slot)).digest();
  const saved = phaseDigest(slot);

  if (!expected.every((byte, index) => byte === saved[index]))
    return { stage: "child.phase-map", available: false };

  return {
    stage: "child.phase-map",
    available: true,
    seeded: seeded!,
    live: live!,
    invalid: invalid!,
    terminal: state === 2,
  };
}

function readPhaseWindows(slot: Uint32Array): PhaseWindow[] {
  const bound = (index: number): readonly [number | null, number] | undefined => {
    if (slot[2]! & (1 << index)) return;
    const offset = phaseHeaderWords + 2 * index;
    const after = slot[offset]!;
    const by = slot[offset + 1]!;

    return by && after <= by ? [after ? after - 1 : null, by - 1] : undefined;
  };

  return phasePairs.flatMap(([phase, start, finish]) => {
    const begin = start === null ? ([0, 0] as const) : bound(start);
    const end = bound(finish);

    if ((!begin && !end) || (start === null && !end)) return [];
    if (begin && end && end[1] < begin[1]) return [];
    return [
      {
        stage: "child.phase" as const,
        phase,
        ...(begin ? { begin } : {}),
        ...(end ? { end } : {}),
        terminal: slot[1] === 2,
      },
    ];
  });
}

/** Read the existing worker counters without changing their values or installing hooks on them. */
type SampleCounters = (slot: Uint32Array, elapsed: () => number) => boolean;
type EntrySampler = SampleCounters & { readonly phases: () => SampleCounters };

export function workerEntrySampler(
  root: string,
  seed: Counters,
  current: () => Counters | undefined,
): EntrySampler {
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

  const sample: SampleCounters = (slot, elapsed) => {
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

  return Object.assign(sample, { phases: () => createPhaseSampler(root, seed, current) });
}

// Use the original unref-ed 250 ms timer and limit. The two targeted calls may also
// publish phase brackets through the same slot, after both counter sweeps finish.
function startSampling(
  path: string,
  slot: Uint32Array,
  ready: number,
  prepare: () => ReturnType<typeof workerEntrySampler>,
  entriesSlot: Uint32Array | undefined,
  phaseSlot: Uint32Array | undefined,
): (() => void) | undefined {
  try {
    const sample = prepare();
    let samplePhases: SampleCounters | undefined;

    try {
      if (phaseSlot) samplePhases = sample.phases();
    } catch {
      // An unavailable phase map cannot suppress the existing entry sampler.
    }

    let phaseWrites = 0;
    let polls = 0;
    let stopped = false;

    const elapsed = () => performance.now() - ready;

    const tick = () => {
      if (stopped) return;

      try {
        const changed = entriesSlot ? sample(entriesSlot, elapsed) : false;
        const phaseChanged = phaseSlot && samplePhases?.(phaseSlot, elapsed);

        polls++;

        const publishPhase = phaseChanged && phaseWrites < 8;

        if (publishPhase && !changed) phaseWrites++;

        let published = true;

        if (changed || publishPhase) {
          try {
            if (phaseSlot?.[1] === 1) sealPhaseSlot(phaseSlot);
          } catch {
            // Continue recording the original header and entries if phase sealing fails.
            phaseSlot?.fill(0);
            samplePhases = undefined;
          }

          published = transferSample(path, slot, true);
        }

        if (!published || polls >= 360) {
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
      if (entriesSlot) sample(entriesSlot, elapsed);

      if (phaseSlot && samplePhases) {
        try {
          const previousState = phaseSlot[1]!;

          phaseSlot[1] = 0;
          samplePhases(phaseSlot, elapsed);

          if (phaseSlot.at(1) === 1) phaseSlot[1] = 2;
          else phaseSlot[1] = previousState;

          if (phaseSlot[1]) sealPhaseSlot(phaseSlot);
        } catch {
          phaseSlot.fill(0);
        }
      }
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
    const words =
      (lstatSync(path, { throwIfNoEntry: false })?.size ?? 0) / Uint32Array.BYTES_PER_ELEMENT;
    const extended = words === extendedWords || words === extendedWords + phaseWords;
    const originalWords = extended ? extendedWords : headerWords;
    const phases = words === originalWords + phaseWords;

    if (words !== originalWords && !phases) return undefined;

    const sample = new Uint32Array(words);
    const phaseSlot = phases ? sample.subarray(originalWords) : undefined;

    if (phaseSlot) phaseSlot[0] = process.pid;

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

    const stop =
      extended || phaseSlot
        ? startSampling(
            path,
            sample,
            ready,
            prepare,
            extended ? sample.subarray(0, extendedWords) : undefined,
            phaseSlot,
          )
        : undefined;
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
        const originalWords = effectsBuilds.some((name) => name === observation.call)
          ? extendedWords
          : headerWords;
        const phases = phaseCalls.has(observation.call);
        const slot = new Uint32Array(originalWords + (phases ? phaseWords : 0));

        writeFileSync(path, slot, { flag: "wx", mode: 0o600 });

        return () => {
          try {
            const sample = readChildSample(path, observation.childPid, slot);

            if (sample) {
              report(observation, sample);

              for (const group of readWorkerEntries(slot.subarray(0, originalWords))) {
                report(observation, group);
              }
            }

            if (phases) {
              const phaseSlot = slot.subarray(originalWords);
              const mapping = sample
                ? phaseMapping(phaseSlot, observation.childPid)
                : ({ stage: "child.phase-map", available: false } as const);

              report(observation, mapping);

              if (mapping.available) {
                for (const window of readPhaseWindows(phaseSlot)) report(observation, window);
              }
            }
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
