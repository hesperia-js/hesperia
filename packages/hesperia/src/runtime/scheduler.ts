import { afterPropagation, createObserver, type Observer } from "aeolia";
import type { Effect } from "../client.ts";
import { invokeDevelopmentOwnerFunction } from "./components.ts";
import { resumeBindings, suspendBindings } from "./binding.ts";
import { resumeFeeds, suspendFeeds } from "../data/feed.ts";
import {
  Owner,
  type RuntimeServices,
  ResetRenderSuspension,
  RenderFault,
  reportFault,
  resumeOwnerResources,
  runScheduledRenderContext,
  type ChannelSampleWindow,
  runCleanup,
  suspendOwnerResources,
  developmentOwnerRetentionFor,
} from "./owner.ts";
import {
  beginDevelopmentMemberAcquisition,
  completeDevelopmentSynchronousWork,
  failDevelopmentSynchronousWork,
  observeDevelopmentWorkResultIfNativePromise,
  observeDevelopmentAcquisition,
  recordDevelopmentObservationDebt,
  readDevelopmentOriginMembership,
  readCurrentDevelopmentOwnerExecutionOrigin,
  invokeDevelopmentOwnerCallback,
  type DevelopmentAcquisition,
  type DevelopmentAcquisitionKind,
  type DevelopmentOriginBinding,
} from "./development-retention.ts";

interface Work {
  claimSample?: object;
  readonly owner: Owner<RuntimeServices>;
  observer: Observer | undefined;
  run: () => unknown;
  readonly refresh: () => void;
  readonly compatibleReads: Set<Set<() => void>>;
  initial: boolean;
  active: boolean;
  cleanup: EffectCleanup | undefined;
  readonly kind: "render" | "structural" | "effect";
  effectIndex: number;
  effectGroup?: readonly Work[];
  developmentOriginAssetAttemptId?: string;
}

interface EffectCleanup {
  run(): void;
}

function reserveSchedulerAcquisition(
  owner: Owner<RuntimeServices>,
  kind: DevelopmentAcquisitionKind,
  actualCall: object,
  sourceAssetAttemptId?: string,
): DevelopmentAcquisition | undefined {
  const binding = developmentOwnerRetentionFor(owner);

  if (!binding) return undefined;

  const source =
    sourceAssetAttemptId ?? readCurrentDevelopmentOwnerExecutionOrigin(owner)?.assetAttemptId;

  if (!source || !binding.memberships.has(source)) {
    recordSchedulerObservationDebt(
      owner,
      actualCall,
      new TypeError("Scheduler acquisition lacks one exact admitted Owner source membership"),
      source,
    );
    return undefined;
  }

  try {
    return beginDevelopmentMemberAcquisition(binding.member, source, kind, actualCall);
  } catch (cause) {
    recordSchedulerObservationDebt(owner, actualCall, cause, source);
    return undefined;
  }
}

function observeSchedulerAcquisition(
  owner: Owner<RuntimeServices>,
  acquisition: DevelopmentAcquisition | undefined,
  actualCall: object,
  original: Promise<unknown>,
  sourceAssetAttemptId?: string,
): void {
  if (!acquisition) return;

  try {
    observeDevelopmentAcquisition(acquisition, original);
  } catch (cause) {
    recordSchedulerObservationDebt(owner, actualCall, cause, sourceAssetAttemptId);
  }
}

function completeSchedulerAcquisition(
  owner: Owner<RuntimeServices>,
  acquisition: DevelopmentAcquisition | undefined,
  actualCall: object,
  sourceAssetAttemptId?: string,
): void {
  if (!acquisition) return;

  try {
    completeDevelopmentSynchronousWork(acquisition);
  } catch (cause) {
    recordSchedulerObservationDebt(owner, actualCall, cause, sourceAssetAttemptId);
  }
}

function failSchedulerAcquisition(
  owner: Owner<RuntimeServices>,
  acquisition: DevelopmentAcquisition | undefined,
  actualCall: object,
  originalCause: unknown,
  sourceAssetAttemptId?: string,
): void {
  if (!acquisition) return;

  try {
    failDevelopmentSynchronousWork(acquisition, originalCause);
  } catch (cause) {
    recordSchedulerObservationDebt(owner, actualCall, cause, sourceAssetAttemptId);
  }
}

function recordSchedulerObservationDebt(
  owner: Owner<RuntimeServices>,
  actualOperation: object,
  originalCause: unknown,
  sourceAssetAttemptId?: string,
): void {
  const binding = developmentOwnerRetentionFor(owner);

  if (!binding) return;

  try {
    recordDevelopmentObservationDebt(
      binding.member,
      binding.root,
      sourceAssetAttemptId && binding.memberships.has(sourceAssetAttemptId)
        ? sourceAssetAttemptId
        : undefined,
      actualOperation,
      originalCause,
    );
  } catch {
    // Keep bookkeeping failures from replacing the original scheduler result.
  }
}

function createEffectCleanup(
  owner: Owner<RuntimeServices>,
  cleanup: () => void,
  sourceAssetAttemptId?: string,
): EffectCleanup {
  const acquisition = reserveSchedulerAcquisition(
    owner,
    "effect-cleanup",
    cleanup,
    sourceAssetAttemptId,
  );
  let invoked = false;

  return Object.freeze({
    run(): void {
      if (invoked) return;

      invoked = true;

      try {
        const result = invokeDevelopmentOwnerFunction(owner, cleanup, undefined, []);

        if (acquisition) {
          try {
            if (!observeDevelopmentWorkResultIfNativePromise(acquisition, result))
              completeSchedulerAcquisition(owner, acquisition, cleanup, sourceAssetAttemptId);
          } catch (cause) {
            recordSchedulerObservationDebt(owner, cleanup, cause, sourceAssetAttemptId);
          }
        }
      } catch (cause) {
        failSchedulerAcquisition(owner, acquisition, cleanup, cause, sourceAssetAttemptId);
        throw cause;
      }
    },
  });
}

/** An inert scheduler effect replacement published only after its owner remains current. */
export interface PreparedEffectReplacement {
  isCurrent(): boolean;
  preparePublication(hasMatchingOwnerOriginStage: boolean): (() => void) | undefined;
  activate(): void;
}

/** The ordinary scheduler registration retained by a compatible component. */
export interface ScheduledEffect {
  isCurrent(): boolean;
  prepare(run: Effect, origin?: DevelopmentOriginBinding): PreparedEffectReplacement;
}

interface CompatibleFaultCapture {
  readonly faults: unknown[];
  readonly delivered: unknown[];
  release(): void;
}

interface NativeMutationWork {
  readonly active: Set<object>;
  readonly finish: () => void;
}

const nativeMutationWork = new WeakMap<Scheduler, NativeMutationWork>();

/** @internal Account one actual Owner-issued native mutation until it unwinds. */
export function beginNativeMutation(scheduler: Scheduler, mutation: object): void {
  nativeMutationWork.get(scheduler)!.active.add(mutation);
}

/** @internal Release only the actual native mutation that has unwound. */
export function finishNativeMutation(scheduler: Scheduler, mutation: object): void {
  const work = nativeMutationWork.get(scheduler)!;

  if (work.active.delete(mutation)) work.finish();
}

/**
 * Owner-tree scheduling over Aeolia's public observer API. Aeolia supplies
 * dependency facts; this scheduler owns observer work, effect order, and activation holds.
 */
export class Scheduler {
  private readonly root: Owner<RuntimeServices>;
  private readonly works = new Map<Owner<RuntimeServices>, Work[]>();
  private readonly renders = new Set<Work>();
  private readonly effects = new Map<Owner<RuntimeServices>, Work[]>();
  private readonly pendingEffects = new Set<Work>();
  private readonly pendingCommits = new Set<Owner<RuntimeServices>>();
  private readonly waiters: (() => void)[] = [];
  private readonly recreationCounts = new Map<string, number>();
  private readonly rawReplacementCounts = new Map<string, number>();
  private currentWork: Work | undefined;
  private readonly compatibleFaults = new Set<CompatibleFaultCapture>();

  private effectHolds = 0;

  private flushCount = 0;
  private reconciliationDepth = 0;
  private domScheduled = false;
  private effectScheduled = false;
  private flushingDom = false;
  private flushingEffects = false;
  private resumedEffects: Set<Work> | undefined;
  private installationPending = false;
  private finishingInstallation = false;

  /** Create a scheduler for a single explicit root lifetime. */
  constructor(root: Owner<RuntimeServices>) {
    this.root = root;
    nativeMutationWork.set(this, { active: new Set(), finish: () => this.finishIfSettled() });
  }

  /** Track a native write immediately, then repeat after synchronous Aeolia settlement. */
  render(owner: Owner<RuntimeServices>, run: () => void, structural = false): void {
    const task = this.createWork(owner, run, structural ? "structural" : "render");

    if (structural && owner.deferStructural && owner.state === "building") {
      this.renders.add(task);

      return;
    }

    try {
      this.trackRender(task, run);

      task.initial = false;
    } catch (error) {
      if (!(error instanceof ResetRenderSuspension)) {
        const installation = this.root.context.installation;

        if (installation && this.root.context.executionGate?.open !== false)
          installation.fail(error);

        throw error;
      }
    } finally {
      this.finishInstallation();
    }
  }

  /** Observe claimed output without writing its initial browser-native value. */
  adopt(
    owner: Owner<RuntimeServices>,
    read: () => unknown,
    run: () => void,
    structural = false,
  ): void {
    const task = this.createWork(owner, run, structural ? "structural" : "render");

    this.trackRender(task, read);

    task.initial = false;
  }

  /** Register a component effect without running its body before DOM commit. */
  effect(owner: Owner<RuntimeServices>, run: Effect): ScheduledEffect | undefined {
    if (owner.context.target === "server") return;

    const task = this.createWork(owner, run, "effect");

    owner.onEffectCleanup(() => {
      const cleanup = task.cleanup;

      task.cleanup = undefined;

      cleanup?.run();
    });

    const effects = this.effects.get(owner) ?? [];

    task.effectIndex = effects.length;

    effects.push(task);

    task.effectGroup = effects;

    this.effects.set(owner, effects);

    this.pendingEffects.add(task);

    this.requestEffects();

    return {
      isCurrent: () => task.active,
      prepare: (replacement, origin) => {
        const previous = task.run;
        const previousOriginAssetAttemptId = task.developmentOriginAssetAttemptId;
        const binding = developmentOwnerRetentionFor(owner);
        const source =
          origin && binding ? readDevelopmentOriginMembership(binding.root, origin) : undefined;

        if (origin && binding && !source)
          throw new TypeError(
            "Prepared effect replacement lacks its exact candidate source origin",
          );

        const replacementOriginAssetAttemptId = source?.assetAttemptId;
        const isCurrent = (): boolean =>
          task.active &&
          task.run === previous &&
          task.developmentOriginAssetAttemptId === previousOriginAssetAttemptId;

        return {
          isCurrent,
          preparePublication: (hasMatchingOwnerOriginStage) => {
            if (
              !isCurrent() ||
              (replacementOriginAssetAttemptId !== undefined && !hasMatchingOwnerOriginStage)
            )
              return undefined;

            return () => {
              task.run = replacement;

              if (replacementOriginAssetAttemptId !== undefined)
                task.developmentOriginAssetAttemptId = replacementOriginAssetAttemptId;
            };
          },
          activate: task.refresh,
        };
      },
    };
  }

  /** Associate a generated reader with the real work that currently observes it. */
  observeCompatibleRead(refreshers: Set<() => void>): void {
    const work = this.currentWork;

    if (!work?.active || !work.observer) return;

    refreshers.add(work.refresh);
    work.compatibleReads.add(refreshers);
  }

  /** Collect faults delivered during compatible publication and activation. */
  captureCompatibleFaults(): CompatibleFaultCapture {
    const capture: CompatibleFaultCapture = {
      faults: [],
      delivered: [],
      release: () => {
        this.compatibleFaults.delete(capture);
      },
    };

    this.compatibleFaults.add(capture);

    return capture;
  }

  /** Hold ordered effects until a compatible publication has installed its structure. */
  holdEffects(): () => void {
    this.effectHolds++;
    let released = false;

    return () => {
      if (released) return;

      released = true;
      this.effectHolds--;

      if (!this.effectHolds) {
        this.requestEffects();

        this.finishIfSettled();
      }
    };
  }

  /** Schedule required-publication checks and pending effects after installed DOM. */
  requestEffects(): void {
    if (this.root.context.target === "server") return;

    if (!this.root.isDispatchEligible()) return;

    if (
      this.effectHolds ||
      this.effectScheduled ||
      this.flushingEffects ||
      this.root.state !== "mounted"
    )
      return;

    this.effectScheduled = true;

    queueMicrotask(() => {
      this.effectScheduled = false;

      this.flushEffects();
    });
  }

  /** Resolve at quiescence; useful to consumers that must inspect post-effect state. */
  settled(): Promise<void> {
    if (!this.hasPendingWork()) return Promise.resolve();

    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** Hold native delivery until all validated input values have been published. */
  reconcile<T>(run: () => T): T {
    this.reconciliationDepth++;
    this.installationPending ||= this.root.context.installation !== undefined;

    try {
      return run();
    } catch (error) {
      const installation = this.root.context.installation;

      if (installation && this.root.context.executionGate?.open !== false) installation.fail(error);

      throw error;
    } finally {
      this.reconciliationDepth--;

      if (!this.reconciliationDepth) this.flushDom();

      this.finishInstallation();
    }
  }

  /** @internal Commit only after the explicit terminal host has installed its native root. */
  commit(owner: Owner<RuntimeServices>): void {
    owner.assertActive();

    if (!this.root.context.installation) {
      owner.commit();

      return;
    }

    this.pendingCommits.add(owner);
    this.installationPending = true;

    this.finishInstallation();
  }

  private finishInstallation(): void {
    if (
      this.finishingInstallation ||
      this.reconciliationDepth ||
      this.flushingDom ||
      this.currentWork ||
      !this.root.isDispatchEligible()
    )
      return;

    const installation = this.root.context.installation;

    if (!installation) {
      this.installationPending = false;

      return;
    }

    this.finishingInstallation = true;

    try {
      while (this.installationPending && this.root.isDispatchEligible()) {
        this.installationPending = false;

        installation.finish();

        const commits = [...this.pendingCommits];

        this.pendingCommits.clear();

        for (const owner of commits) {
          if (!owner.isDispatchEligible()) continue;

          owner.commit();
        }
      }
    } catch (error) {
      if (this.root.context.executionGate?.open === false) throw error;

      installation.fail(error);
    } finally {
      this.finishingInstallation = false;
    }
  }

  /** Flush detached structural work after a route host has installed its root range. */
  flush(): void {
    this.flushDom();
  }

  /** Pause one mounted owner subtree while retaining its state and native nodes. */
  suspend(root: Owner<RuntimeServices>): void {
    if (root.state !== "mounted") return;

    const owners = this.subtree(root);

    for (const owner of owners) owner.state = "suspended";

    const errors: unknown[] = [];

    for (const owner of owners) {
      try {
        owner.suspendStyles();
      } catch (error) {
        errors.push(error);
      }

      try {
        suspendBindings(owner);
      } catch (error) {
        errors.push(error);
      }

      try {
        suspendFeeds(owner);
      } catch (error) {
        errors.push(error);
      }

      for (const task of this.tasks(owner)) {
        this.renders.delete(task);

        this.pendingEffects.delete(task);

        this.detachCompatibleReads(task);

        task.observer?.dispose();

        task.observer = undefined;

        if (task.cleanup) {
          const cleanup = task.cleanup;

          task.cleanup = undefined;

          try {
            runCleanup(cleanup.run);
          } catch (error) {
            errors.push(error);
          }
        }
      }
    }

    for (const owner of owners.slice().reverse()) {
      if (owner.state !== "suspended") continue;

      try {
        suspendOwnerResources(owner);
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length)
      this.deliverFault(root, new AggregateError(errors, "Component suspension failed"));
  }

  /** Resume one suspended owner subtree and refresh its latest DOM/effects. */
  resume(root: Owner<RuntimeServices>): void {
    root.assertActive();

    if (root.state !== "suspended") return;

    let ancestor = root.parent;

    while (ancestor) {
      if (ancestor.state !== "mounted")
        throw new RenderFault(
          "owner-state",
          "A suspended owner cannot resume beneath an inactive parent",
        );

      ancestor = ancestor.parent;
    }

    const owners = this.subtree(root);

    for (const owner of owners) owner.state = "mounted";

    const resourceErrors: unknown[] = [];

    for (const owner of owners) {
      try {
        owner.resumeStyles();
      } catch (error) {
        resourceErrors.push(error);
      }

      try {
        if (!this.root.context.installation) resumeBindings(owner);
      } catch (error) {
        resourceErrors.push(error);
      }

      try {
        resumeFeeds(owner);
      } catch (error) {
        resourceErrors.push(error);
      }

      for (const task of this.tasks(owner)) {
        task.observer = this.makeObserver(task);

        if (task.owner.state !== "mounted") continue;

        if (this.renders.has(task)) this.renders.delete(task);

        if (this.isRegisteredEffect(task)) {
          task.initial = true;

          // The old dispatch list still holds this work, but resume replaced its observer.
          if (this.flushingEffects) {
            this.resumedEffects ??= new Set<Work>();
            this.resumedEffects.add(task);
          }

          this.pendingEffects.add(task);
        } else {
          try {
            this.trackRender(task);

            task.initial = false;
          } catch (error) {
            if (!(error instanceof ResetRenderSuspension)) {
              try {
                this.deliverFault(task.owner, error);
              } catch (deliveryError) {
                resourceErrors.push(deliveryError);
              }
            }
          }
        }
      }
    }

    this.finishInstallation();

    for (const owner of owners) {
      if (owner.state !== "mounted") continue;

      try {
        resumeOwnerResources(owner);
      } catch (error) {
        resourceErrors.push(error);
      }
    }

    this.requestEffects();

    if (resourceErrors.length)
      this.deliverFault(
        root,
        new AggregateError(resourceErrors, "Component resource resumption failed"),
      );
  }

  /** Warn on repeated raw replacements without applying the component recreation limit. */
  requestRawReplacement(owner: Owner<RuntimeServices>): void {
    const count = (this.rawReplacementCounts.get(owner.identity) ?? 0) + 1;

    this.rawReplacementCounts.set(owner.identity, count);

    if (count === 2)
      owner.context.warn(`Second raw HTML replacement of ${owner.identity} in one render frame`);
  }

  /** Apply the three-render rule to a logical identity across this entire connected frame. */
  requestRecreation(owner: Owner<RuntimeServices>): void {
    const count = (this.recreationCounts.get(owner.identity) ?? 0) + 1;

    if (count >= 3)
      throw new RenderFault(
        "recreation-limit",
        `Third recreation of ${owner.identity} in one render frame`,
      );

    this.recreationCounts.set(owner.identity, count);

    if (count === 2)
      owner.context.warn(`Second recreation of ${owner.identity} in one render frame`);
  }

  private createWork(owner: Owner<RuntimeServices>, run: () => unknown, kind: Work["kind"]): Work {
    owner.assertActive();
    const source = readCurrentDevelopmentOwnerExecutionOrigin(owner);

    const work: Work = {
      owner,
      run,
      observer: undefined,
      initial: true,
      active: true,
      cleanup: undefined,
      kind,
      effectIndex: -1,
      ...(source ? { developmentOriginAssetAttemptId: source.assetAttemptId } : {}),
      compatibleReads: new Set(),
      refresh: () => {
        delete work.claimSample;
        if (!work.active || !owner.isDispatchEligible()) return;

        work.initial = true;

        if (this.isRegisteredEffect(work)) this.pendingEffects.add(work);
        else this.renders.add(work);

        this.requestEffects();
      },
    };

    work.observer = this.makeObserver(work);

    const works = this.works.get(owner) ?? [];

    works.push(work);

    this.works.set(owner, works);

    owner.onRelease(() => {
      work.active = false;
      delete work.effectGroup;

      this.detachCompatibleReads(work);

      work.observer?.dispose();

      work.observer = undefined;

      this.renders.delete(work);

      this.pendingEffects.delete(work);

      this.effects.delete(owner);

      const remaining = this.works.get(owner);

      if (remaining) {
        const index = remaining.lastIndexOf(work);

        if (index >= 0) remaining.splice(index, 1);

        if (remaining.length === 0) this.works.delete(owner);
      }
    });

    return work;
  }

  private trackRender(task: Work, run: () => unknown = task.run): unknown {
    if (!this.permitRun(task)) return;

    this.installationPending ||= this.root.context.installation !== undefined;

    this.detachCompatibleReads(task);

    const previous = this.currentWork;

    this.currentWork = task;
    delete task.claimSample;
    const observer = task.observer;
    const sample: { window?: ChannelSampleWindow } = {};

    try {
      const result = observer?.track(() => {
        const value = runScheduledRenderContext(
          task.owner,
          () =>
            task.developmentOriginAssetAttemptId
              ? invokeDevelopmentOwnerCallback(
                  task.owner,
                  task.developmentOriginAssetAttemptId,
                  run,
                  undefined,
                  [],
                )
              : run(),
          (window) => {
            sample.window = window;
            task.claimSample = window;
            return () =>
              task.active &&
              task.observer === observer &&
              task.claimSample === window &&
              !this.renders.has(task);
          },
        );

        // Nested observers have already attached. Aeolia can attach even on
        // error, so only a normal callback return opens this interval.
        if (sample.window) sample.window.attaching = true;
        return value;
      });

      if (sample.window) sample.window.tracked = true;
      return result;
    } finally {
      if (sample.window) sample.window.attaching = false;
      this.currentWork = previous;
    }
  }

  private detachCompatibleReads(task: Work): void {
    for (const refreshers of task.compatibleReads) refreshers.delete(task.refresh);

    task.compatibleReads.clear();
  }

  private deliverFault(owner: Owner<RuntimeServices>, error: unknown): void {
    const captures = [...this.compatibleFaults];

    for (const capture of captures) {
      capture.faults.push(error);
      capture.delivered.push(error);
    }

    try {
      reportFault(owner, error);
    } catch (deliveryError) {
      if (!captures.length) throw deliveryError;

      if (deliveryError !== error) {
        for (const capture of captures) {
          capture.faults.push(deliveryError);
          capture.delivered.push(deliveryError);
        }
      }
    }
  }

  private permitRun(task: Work): boolean {
    if (
      !task.active ||
      !task.owner.isDispatchEligible() ||
      task.observer === undefined ||
      task.owner.state === "suspended" ||
      task.owner.state === "cleaning" ||
      task.owner.state === "destroyed"
    )
      return false;

    return true;
  }

  private beginPass(): boolean {
    if (++this.flushCount <= 64) return true;

    for (const task of new Set([...this.renders, ...this.pendingEffects])) {
      task.active = false;

      this.detachCompatibleReads(task);

      task.observer?.dispose();

      task.observer = undefined;
    }

    this.renders.clear();

    this.pendingEffects.clear();

    this.deliverFault(
      this.root,
      new RenderFault("render-cycle", "Reactive work exceeded 64 successive flushes"),
    );

    return false;
  }

  private flushDom(effectPassStart = false): void {
    if (!this.root.isDispatchEligible()) {
      if (this.root.context.executionGate?.open === false) {
        this.pendingCommits.clear();
        this.installationPending = false;
      }

      this.finishIfSettled();

      return;
    }

    if (this.flushingDom || this.reconciliationDepth) return;

    this.flushingDom = true;

    try {
      while (this.renders.size) {
        const batch = [...this.renders].filter(
          (task) => !this.flushingEffects || effectPassStart || task.kind !== "structural",
        );

        if (!batch.length) break;

        if (!this.flushingEffects && !this.beginPass()) break;

        for (const task of batch) this.renders.delete(task);

        for (const task of batch) {
          if (!this.permitRun(task)) continue;

          try {
            if (task.initial) {
              this.trackRender(task);

              task.initial = false;
            } else if (task.observer?.check()) this.trackRender(task);
          } catch (error) {
            if (!(error instanceof ResetRenderSuspension)) this.deliverFault(task.owner, error);
          }
        }
      }
    } finally {
      this.flushingDom = false;

      try {
        this.finishInstallation();
      } finally {
        this.finishIfSettled();
      }
    }
  }

  private visit(owner: Owner<RuntimeServices>, run: (owner: Owner<RuntimeServices>) => void): void {
    for (const child of owner.children.slice()) this.visit(child, run);

    run(owner);
  }

  private flushEffects(): void {
    if (this.effectHolds) return;

    if (!this.root.isDispatchEligible()) {
      this.finishIfSettled();

      return;
    }

    if (this.flushingEffects) return;

    this.flushingEffects = true;

    try {
      if (!this.beginPass()) return;

      this.flushDom(true);

      // Restorations during DOM work belong to the batch we are about to order.
      this.resumedEffects?.clear();

      const ordered: Work[] = [];
      let visitTree = true;

      // A small batch from one registered owner can use its append-only order.
      if (this.pendingEffects.size > 0 && this.pendingEffects.size <= 32) {
        const pending = [...this.pendingEffects];
        const first = pending[0]!;
        const group = this.effects.get(first.owner);

        if (
          group &&
          pending.every(
            (task) =>
              task.owner === first.owner &&
              this.isRegisteredEffect(task) &&
              group[task.effectIndex] === task,
          )
        ) {
          let owner: Owner<RuntimeServices> | null = first.owner;

          while (owner && owner !== this.root && owner.parent?.children.includes(owner)) {
            owner = owner.parent;
          }

          if (owner === this.root) {
            visitTree = false;

            if (first.owner.isCommitted()) {
              pending.sort((a, b) => a.effectIndex - b.effectIndex);
              ordered.push(...pending);
            }
          }
        }
      }

      if (visitTree) {
        this.visit(this.root, (owner) => {
          if (!owner.isCommitted()) return;

          for (const task of this.effects.get(owner) ?? []) {
            if (this.pendingEffects.has(task)) ordered.push(task);
          }
        });
      }

      for (const task of ordered) {
        if (this.resumedEffects?.has(task) || !task.owner.isCommitted()) continue;

        this.pendingEffects.delete(task);

        if (!this.permitRun(task)) continue;

        try {
          const observer = task.observer;

          if (!task.initial && !observer?.check()) continue;
          if (task.observer !== observer) continue;

          const cleanup = task.cleanup;

          task.cleanup = undefined;

          if (cleanup) {
            runCleanup(cleanup.run);
            if (task.observer !== observer || !task.active) continue;
          }

          task.initial = false;

          const workAcquisition = reserveSchedulerAcquisition(
            task.owner,
            "work",
            task.run,
            task.developmentOriginAssetAttemptId,
          );
          let result: unknown;

          try {
            const run = (): unknown =>
              invokeDevelopmentOwnerFunction(task.owner, task.run, undefined, []);

            result = observer?.track(run);
          } catch (error) {
            failSchedulerAcquisition(
              task.owner,
              workAcquisition,
              task.run,
              error,
              task.developmentOriginAssetAttemptId,
            );
            throw error;
          }

          if (result && typeof result === "object" && "then" in result) {
            observeSchedulerAcquisition(
              task.owner,
              workAcquisition,
              task.run,
              result as Promise<unknown>,
              task.developmentOriginAssetAttemptId,
            );
            throw new RenderFault("async-effect", "Effects must return synchronously");
          }

          completeSchedulerAcquisition(
            task.owner,
            workAcquisition,
            task.run,
            task.developmentOriginAssetAttemptId,
          );

          if (typeof result === "function") {
            const cleanup = createEffectCleanup(
              task.owner,
              result as () => void,
              task.developmentOriginAssetAttemptId,
            );

            task.cleanup = cleanup;
          }
        } catch (error) {
          this.deliverFault(task.owner, error);
        }
      }

      this.visit(this.root, (owner) => {
        if (!owner.isCommitted()) return;

        for (const check of owner.publicationChecks) {
          if (!owner.isCommitted()) break;

          try {
            check();
          } catch (error) {
            this.deliverFault(owner, error);
          }
        }
      });
    } finally {
      this.resumedEffects = undefined;
      this.flushingEffects = false;

      if (this.hasRunnableEffects() || this.renders.size) this.requestEffects();

      this.finishIfSettled();
    }
  }

  private hasPendingWork(): boolean {
    if (nativeMutationWork.get(this)!.active.size > 0) return true;
    if (!this.root.isDispatchEligible()) return false;

    return (
      this.domScheduled ||
      this.effectScheduled ||
      this.flushingDom ||
      this.flushingEffects ||
      this.effectHolds > 0 ||
      this.reconciliationDepth > 0 ||
      this.installationPending ||
      this.finishingInstallation ||
      this.pendingCommits.size > 0 ||
      this.renders.size > 0 ||
      this.hasRunnableEffects()
    );
  }

  private hasRunnableEffects(): boolean {
    return [...this.pendingEffects].some((task) => task.active && task.owner.isCommitted());
  }

  private isRegisteredEffect(task: Work): boolean {
    return task.effectGroup !== undefined && this.effects.get(task.owner) === task.effectGroup;
  }

  private makeObserver(task: Work): Observer {
    return createObserver({
      notify: () => {
        delete task.claimSample;

        if (task.active && task.owner.isDispatchEligible()) {
          if (task.owner.state === "suspended") return;

          if (this.isRegisteredEffect(task)) {
            this.pendingEffects.add(task);

            this.requestEffects();
          } else {
            this.renders.add(task);

            if (!this.domScheduled) {
              this.domScheduled = true;

              afterPropagation(() => {
                this.domScheduled = false;

                this.flushDom();
              });
            }
          }
        }
      },
    });
  }

  private tasks(owner: Owner<RuntimeServices>): Work[] {
    return [...(this.works.get(owner) ?? [])];
  }

  private subtree(root: Owner<RuntimeServices>): Owner<RuntimeServices>[] {
    const owners: Owner<RuntimeServices>[] = [];

    const visit = (owner: Owner<RuntimeServices>): void => {
      owners.push(owner);

      for (const child of owner.children.slice()) visit(child);
    };

    visit(root);

    return owners;
  }

  private finishIfSettled(): void {
    if (this.hasPendingWork()) return;

    this.recreationCounts.clear();

    this.rawReplacementCounts.clear();

    this.flushCount = 0;

    for (const resolve of this.waiters.splice(0)) resolve();
  }
}
