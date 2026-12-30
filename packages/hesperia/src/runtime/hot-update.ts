import { compareUpdateFacts } from "./compatible-facts.ts";
import type {
  CompiledCompatiblePlan,
  CompiledRouteRemountProof,
  CompiledUpdateComparison,
  CompiledUpdateFacts,
} from "./compatible-facts.ts";
import type {
  ApplicationUpdateBridge,
  Base,
  Candidate,
  CodeLease,
  CompatibleController,
  Definition,
  DevelopmentMembership,
  InertRouteLoader,
  LiveRouteBase,
  PreparedCompatibleUpdate,
  PrivateRouteLifecycle,
  PublicationPreparation,
  Receipt,
  RouteRemountLease,
  StyleCommitResult,
  StyleLease,
  UpdateDefinitions,
  UpdatePreparation,
} from "./update-protocol.ts";
import {
  beginDevelopmentAttemptAcquisition,
  beginDevelopmentControllerAttempt,
  beginDevelopmentResourceRelease,
  beginDevelopmentResourceReleaseForSlot,
  closeDevelopmentControllerAdmission,
  createDevelopmentAttemptUseBinding,
  createDevelopmentModuleUsePort,
  createDevelopmentStartupOrLoaderPermit,
  failDevelopmentSynchronousAcquisition,
  failDevelopmentSynchronousResourceRelease,
  observeDevelopmentAcquisition,
  observeDevelopmentAttemptTerminal,
  observeDevelopmentControllerClose,
  observeDevelopmentResourceRelease,
  recordDevelopmentAttemptTerminalization,
  recordDevelopmentObservationDebt,
  recordDevelopmentOfferResult,
  recordDevelopmentSynchronousAcquisition,
  registerDevelopmentReceiver,
  transferDevelopmentAcquisition,
  completeDevelopmentSynchronousResourceRelease,
  type DevelopmentAcquisition,
  type DevelopmentAcquisitionKind,
  type DevelopmentAttemptRetention,
  type DevelopmentMemberRetention,
  type DevelopmentModuleUsePort,
  type DevelopmentRetentionRoot,
  type DevelopmentResourceRelease,
  type DevelopmentStartupOrLoaderPermit,
} from "./development-retention.ts";

const nativeReflectApply = Reflect.apply;

export type {
  Base,
  Candidate,
  CodeLease,
  CompatibleController,
  Definition,
  PreparedCompatibleUpdate,
  PublicationPreparation,
  RootBridge,
  RuntimeCapabilities,
  StyleCommitResult,
  StyleLease,
} from "./update-protocol.ts";

type RejectedPhase = Extract<Receipt, { readonly outcome: "rejected" }>["phase"];

type AttemptState = "preparing" | "prepared" | "revoking" | "committing" | "terminal";

interface UpdateAttempt<Capabilities extends object, Module extends object> {
  readonly id: number;
  readonly base: Base<Capabilities>;
  readonly candidate: Candidate<Capabilities, Module>;
  readonly controller: AbortController;
  readonly terminalPromise: Promise<Receipt>;
  readonly resolveTerminal: (receipt: Receipt) => void;
  readonly terminalWaiters: Set<() => void>;
  readonly unlinkers: (() => void)[];
  readonly ownedReleaseFailures: unknown[];
  developmentRetention?: DevelopmentAttemptRetention;
  moduleUsePort?: DevelopmentModuleUsePort;
  loaderPermit?: DevelopmentStartupOrLoaderPermit;
  definitionsAcquisition?: DevelopmentAcquisition;
  routeLoaderAcquisition?: DevelopmentAcquisition;
  codeAcquisition?: DevelopmentAcquisition;
  routeAcquisition?: DevelopmentAcquisition;
  styleAcquisition?: DevelopmentAcquisition;
  state: AttemptState;
  phase: RejectedPhase;
  cancelled: boolean;
  cancelReason?: unknown;
  plan?: CompiledCompatiblePlan;
  remount?: CompiledRouteRemountProof;
  routeLifecycle?: PrivateRouteLifecycle<Capabilities>;
  routeBase?: LiveRouteBase<Capabilities>;
  routeLoader?: InertRouteLoader;
  routeLease?: RouteRemountLease;
  codeLease?: CodeLease;
  styleLease?: StyleLease;
  cleanupPromise?: Promise<void>;
  terminalReceipt?: Receipt;
  rootPublished?: boolean;
  publicationFailure?: { readonly actualCall: object; readonly cause: unknown };
}

/** Private root binding supplied only by the managed Runtime application. */
export interface CompatibleControllerRetentionInput {
  readonly root: DevelopmentRetentionRoot;
  readonly initialMembership: DevelopmentMembership;
}

class CompatibleControllerCleanupIncomplete extends Error {
  readonly kind = "compatible-controller-cleanup-incomplete";
  readonly incomplete = true;

  constructor(readonly cause: unknown) {
    super("The controller could not observe completion of its owned cleanup obligations");

    this.name = "CompatibleControllerCleanupIncomplete";
  }
}

/** @internal Authenticated cleanup state of one controller created by this Runtime module. */
export type CompatibleControllerCleanupDispositionV1 =
  | { readonly state: "not-started" }
  | { readonly state: "pending" }
  | { readonly state: "settled" }
  | { readonly state: "incomplete" };

const controllerCleanupDispositionReaders = new WeakMap<
  object,
  () => CompatibleControllerCleanupDispositionV1
>();

/** @internal Read an actual controller's retained cleanup status without inspecting rejection shape. */
export function readCompatibleControllerCleanupDisposition(
  controller: object,
): CompatibleControllerCleanupDispositionV1 {
  const read = controllerCleanupDispositionReaders.get(controller);

  if (!read)
    throw new TypeError("Controller cleanup disposition requires an actual compatible controller");

  return read();
}

/** Coordinate logical comparison and staged leases; runtime operations stay in the root bridge. */
export function createCompatibleController<
  Capabilities extends object,
  Module extends UpdateDefinitions,
>(
  rootBridge: ApplicationUpdateBridge<Capabilities, Module>,
  initialFacts: CompiledUpdateFacts,
  development?: CompatibleControllerRetentionInput,
): CompatibleController<Capabilities, Module> {
  let acceptedFacts = initialFacts;
  const firstBase = rootBridge.readBase();
  let acceptedBase =
    firstBase && firstBase.revision === initialFacts.revision && rootBridge.isCurrent(firstBase)
      ? firstBase
      : undefined;
  let nextAttemptId = 0;
  let activeAttempt: UpdateAttempt<Capabilities, Module> | undefined;
  const attempts = new Set<UpdateAttempt<Capabilities, Module>>();
  let closing = false;
  let closePromise: Promise<void> | undefined;
  let closeDispositionState: CompatibleControllerCleanupDispositionV1["state"] = "not-started";
  let developmentMember: DevelopmentMemberRetention | undefined;

  const sameBase = (left: Base<Capabilities>, right: Base<Capabilities>): boolean =>
    left.token === right.token &&
    left.revision === right.revision &&
    left.generation === right.generation &&
    left.capabilities === right.capabilities &&
    left.invalidationSignal === right.invalidationSignal;

  const currentBase = (base: Base<Capabilities>): boolean => {
    if (closing) return false;

    const current = rootBridge.readBase();

    if (closing) return false;

    return (
      current !== undefined &&
      sameBase(base, current) &&
      !base.invalidationSignal.aborted &&
      rootBridge.isCurrent(base)
    );
  };

  const readBase = (): Base<Capabilities> | undefined => {
    if (closing) return undefined;

    const current = rootBridge.readBase();

    if (closing) return undefined;

    if (
      !current ||
      !acceptedBase ||
      current.revision !== acceptedFacts.revision ||
      !sameBase(current, acceptedBase) ||
      !currentBase(current)
    )
      return undefined;

    return closing ? undefined : current;
  };

  const unlink = (attempt: UpdateAttempt<Capabilities, Module>): void => {
    for (const remove of attempt.unlinkers.splice(0)) remove();
  };

  const terminalize = (attempt: UpdateAttempt<Capabilities, Module>, receipt: Receipt): void => {
    if (attempt.state === "terminal") return;

    attempt.state = "terminal";
    attempt.terminalReceipt = receipt;
    unlink(attempt);

    if (attempt.developmentRetention && development && developmentMember) {
      try {
        recordDevelopmentAttemptTerminalization(attempt.developmentRetention, receipt);
        observeDevelopmentAttemptTerminal(attempt.developmentRetention, attempt.terminalPromise);
      } catch (cause) {
        recordDevelopmentObservationDebt(
          developmentMember,
          development.root,
          attempt.candidate.publication.offer,
          attempt,
          cause,
        );
      }
    }

    if (activeAttempt === attempt) activeAttempt = undefined;

    attempt.resolveTerminal(receipt);
    for (const resolve of attempt.terminalWaiters) resolve();
    attempt.terminalWaiters.clear();
    attempts.delete(attempt);
  };

  const actualBaseFields = (
    errors: unknown[],
  ): { readonly actualBaseRevision?: string; readonly actualRootGeneration?: number } => {
    try {
      const current = rootBridge.readBase();

      return current
        ? {
            actualBaseRevision: current.revision,
            actualRootGeneration: current.generation,
          }
        : {};
    } catch (error) {
      errors.push(error);

      return {};
    }
  };

  const invokeTrackedAsyncRelease = async <Arguments extends unknown[]>(
    target: object,
    method: (...arguments_: Arguments) => void | Promise<void>,
    releases: readonly DevelopmentResourceRelease[],
    ...arguments_: Arguments
  ): Promise<void> => {
    let original: void | Promise<void>;

    try {
      original = nativeReflectApply(method, target, arguments_);
    } catch (cause) {
      for (const release of releases) failDevelopmentSynchronousResourceRelease(release, cause);
      throw cause;
    }

    if (original === undefined) {
      for (const release of releases) completeDevelopmentSynchronousResourceRelease(release);
      return;
    }

    for (const release of releases) observeDevelopmentResourceRelease(release, original);

    await original;
  };

  const releaseRejectedResources = async (
    attempt: UpdateAttempt<Capabilities, Module>,
    reason: unknown,
    phase: RejectedPhase,
  ): Promise<void> => {
    if (attempt.cleanupPromise) return attempt.cleanupPromise;

    attempt.state = "revoking";
    unlink(attempt);

    if (!attempt.controller.signal.aborted) attempt.controller.abort(reason);

    const errors: unknown[] = [];
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const cleanupPromise = new Promise<void>((accept, fail) => {
      resolve = accept;
      reject = fail;
    });

    attempt.cleanupPromise = cleanupPromise;

    const release = async (): Promise<void> => {
      if (attempt.styleLease) {
        try {
          const styleLease = attempt.styleLease;
          const releases = attempt.styleAcquisition
            ? [beginDevelopmentResourceRelease(attempt.styleAcquisition, styleLease.release)]
            : [];

          await invokeTrackedAsyncRelease(styleLease, styleLease.release, releases, reason);
          attempt.styleAcquisition = undefined;
        } catch (error) {
          errors.push(error);
        }
      }

      if (attempt.routeLease && attempt.routeLifecycle) {
        try {
          const releases: DevelopmentResourceRelease[] = [];

          if (attempt.routeAcquisition)
            releases.push(
              beginDevelopmentResourceRelease(
                attempt.routeAcquisition,
                attempt.routeLifecycle.releaseRouteRemount,
              ),
            );

          if (development && attempt.developmentRetention)
            releases.push(
              ...beginDevelopmentResourceReleaseForSlot(
                development.root,
                attempt.routeLease,
                attempt.routeLifecycle.releaseRouteRemount,
              ),
            );

          await invokeTrackedAsyncRelease(
            attempt.routeLifecycle,
            attempt.routeLifecycle.releaseRouteRemount,
            releases,
            attempt.routeLease,
            reason,
          );
          attempt.routeAcquisition = undefined;
        } catch (error) {
          errors.push(error);
        }
      }

      if (attempt.routeLoader) {
        let release: DevelopmentResourceRelease | undefined;

        try {
          const routeLoader = attempt.routeLoader;

          release = attempt.routeLoaderAcquisition
            ? beginDevelopmentResourceRelease(attempt.routeLoaderAcquisition, routeLoader.release)
            : undefined;

          routeLoader.release(reason);
          if (release) completeDevelopmentSynchronousResourceRelease(release);
          attempt.routeLoader = undefined;
          attempt.routeLoaderAcquisition = undefined;
        } catch (error) {
          if (release) failDevelopmentSynchronousResourceRelease(release, error);

          errors.push(error);
        }
      }

      if (attempt.codeLease) {
        try {
          const codeLease = attempt.codeLease;
          const releases: DevelopmentResourceRelease[] = [];

          if (attempt.codeAcquisition)
            releases.push(
              beginDevelopmentResourceRelease(attempt.codeAcquisition, rootBridge.releaseCode),
            );
          else if (development && attempt.developmentRetention)
            releases.push(
              ...beginDevelopmentResourceReleaseForSlot(
                development.root,
                codeLease,
                rootBridge.releaseCode,
              ),
            );

          await invokeTrackedAsyncRelease(
            rootBridge,
            rootBridge.releaseCode,
            releases,
            codeLease,
            reason,
          );
          attempt.codeAcquisition = undefined;
        } catch (error) {
          errors.push(error);
        }
      }

      const actual = actualBaseFields(errors);

      terminalize(attempt, {
        outcome: "rejected",
        phase,
        baseRevision: attempt.base.revision,
        candidateRevision: attempt.candidate.facts.revision,
        rootGeneration: attempt.base.generation,
        ...actual,
        reason,
        cleanupErrors: errors,
      });
    };

    void release().then(resolve, reject);

    return cleanupPromise;
  };

  const invalidate = (attempt: UpdateAttempt<Capabilities, Module>, reason: unknown): void => {
    if (
      attempt.state === "terminal" ||
      attempt.state === "committing" ||
      attempt.state === "revoking"
    )
      return;

    attempt.cancelled = true;
    attempt.cancelReason = reason;
    unlink(attempt);

    if (!attempt.controller.signal.aborted) attempt.controller.abort(reason);

    if (attempt.state === "prepared") void releaseRejectedResources(attempt, reason, "prepared");
  };

  const assertCanContinue = (attempt: UpdateAttempt<Capabilities, Module>): void => {
    if (closing) throw new Error("Compatible controller is closing");

    if (attempt.cancelled)
      throw attempt.cancelReason ?? new Error("Compatible candidate was revoked");

    if (attempt.controller.signal.aborted)
      throw attempt.controller.signal.reason ?? new Error("Compatible candidate was aborted");

    if (activeAttempt !== attempt || attempt.id !== nextAttemptId)
      throw new Error("Compatible candidate was superseded");

    if (
      attempt.base.revision !== acceptedFacts.revision ||
      !acceptedBase ||
      !sameBase(attempt.base, acceptedBase) ||
      !currentBase(attempt.base)
    )
      throw new Error("Compatible candidate base is stale or disposed");

    if (
      attempt.routeBase &&
      (!attempt.routeLifecycle ||
        attempt.routeBase.invalidationSignal.aborted ||
        !sameBase(attempt.base, attempt.routeBase.root) ||
        rootBridge.readRouteLifecycle() !== attempt.routeLifecycle ||
        !attempt.routeLifecycle.isCurrent(attempt.routeBase))
    )
      throw new Error("Route candidate base is stale or disposed");
  };

  const invokeAcquisition = <Arguments extends unknown[], Result>(
    attempt: UpdateAttempt<Capabilities, Module>,
    kind: DevelopmentAcquisitionKind,
    target: object,
    method: (...arguments_: Arguments) => Result,
    ...arguments_: Arguments
  ): { readonly value: Result; readonly acquisition?: DevelopmentAcquisition } => {
    assertCanContinue(attempt);

    const retained =
      attempt.developmentRetention && developmentMember
        ? beginDevelopmentAttemptAcquisition(attempt.developmentRetention, kind, method, [
            attempt.candidate.publication.offer,
          ])
        : undefined;
    let value: Result;

    try {
      value = nativeReflectApply(method, target, arguments_) as Result;
    } catch (cause) {
      if (retained) failDevelopmentSynchronousAcquisition(retained, cause);
      throw cause;
    }

    if (retained) observeDevelopmentAcquisition(retained, value as Promise<unknown>);

    return { value, ...(retained ? { acquisition: retained } : {}) };
  };

  const assertLease = (
    lease: CodeLease | StyleLease,
    attempt: UpdateAttempt<Capabilities, Module>,
  ): void => {
    if (
      lease.baseToken !== attempt.base.token ||
      lease.baseRevision !== attempt.base.revision ||
      lease.candidateRevision !== attempt.candidate.facts.revision ||
      lease.rootGeneration !== attempt.base.generation
    )
      throw new Error("Prepared authority does not match the candidate base and generation");
  };

  const reportPostCommitFault = (fault: unknown, faults: unknown[], report = true): void => {
    faults.push(fault);

    if (!report) return;

    try {
      rootBridge.reportFault(fault);
    } catch (reportError) {
      faults.push(reportError);
    }
  };

  const finishApplied = async (
    attempt: UpdateAttempt<Capabilities, Module>,
    postCommitFaults: unknown[],
    activation: void | Promise<readonly unknown[]>,
  ): Promise<void> => {
    try {
      const activationFaults = await activation;

      for (const fault of activationFaults ?? []) reportPostCommitFault(fault, postCommitFaults);
    } catch (error) {
      reportPostCommitFault(error, postCommitFaults);
    }

    if (attempt.styleLease) {
      const styleLease = attempt.styleLease;
      const release = attempt.styleAcquisition
        ? beginDevelopmentResourceRelease(attempt.styleAcquisition, styleLease.release)
        : undefined;
      let observerInstalled = false;

      try {
        const originalRelease = styleLease.release();

        if (release) {
          if (originalRelease === undefined) completeDevelopmentSynchronousResourceRelease(release);
          else observeDevelopmentResourceRelease(release, originalRelease);

          observerInstalled = true;
        }

        await originalRelease;
        attempt.styleAcquisition = undefined;
      } catch (error) {
        if (release && !observerInstalled)
          failDevelopmentSynchronousResourceRelease(release, error);

        attempt.ownedReleaseFailures.push(error);
        reportPostCommitFault(error, postCommitFaults, !closing);
      }
    }

    const readErrors: unknown[] = [];
    const actual = actualBaseFields(readErrors);

    for (const error of readErrors) reportPostCommitFault(error, postCommitFaults);

    terminalize(attempt, {
      outcome: "applied",
      phase: "published",
      baseRevision: attempt.base.revision,
      candidateRevision: attempt.candidate.facts.revision,
      rootGeneration: attempt.base.generation,
      ...actual,
      postCommitFaults,
    });
  };

  const commitAttempt = (attempt: UpdateAttempt<Capabilities, Module>): void => {
    if (attempt.state !== "prepared" || !attempt.plan || !attempt.codeLease || !attempt.styleLease)
      return;

    let codePreparation: PublicationPreparation;
    let stylePreparation: StyleCommitResult;
    let routePreparation: PublicationPreparation | undefined;
    let publicationPreparation: PublicationPreparation;

    attempt.state = "committing";
    const invokePreparation = <Arguments extends unknown[], Result>(
      target: object,
      method: (...arguments_: Arguments) => Result,
      ...arguments_: Arguments
    ): Result => {
      assertCanContinue(attempt);

      return nativeReflectApply(method, target, arguments_) as Result;
    };

    try {
      codePreparation = invokePreparation(
        rootBridge,
        rootBridge.prepareCodeCommit,
        attempt.base,
        attempt.candidate.facts.revision,
        attempt.plan,
        attempt.codeLease,
      );
      assertCanContinue(attempt);

      if (!codePreparation.ready) {
        void releaseRejectedResources(attempt, codePreparation.fault, "prepared");

        return;
      }

      if (attempt.remount) {
        if (!attempt.routeLifecycle || !attempt.routeBase || !attempt.routeLease)
          throw new Error("Route candidate has no prepared route authority");

        routePreparation = invokePreparation(
          attempt.routeLifecycle,
          attempt.routeLifecycle.prepareRouteCommit,
          attempt.routeBase,
          attempt.routeLease,
        );
        assertCanContinue(attempt);

        if (!routePreparation.ready) {
          void releaseRejectedResources(attempt, routePreparation.fault, "prepared");

          return;
        }
      }

      stylePreparation = invokePreparation(attempt.styleLease, attempt.styleLease.prepareCommit);
      assertCanContinue(attempt);

      if (!stylePreparation.ready) {
        void releaseRejectedResources(attempt, stylePreparation.fault, "prepared");

        return;
      }

      publicationPreparation = invokePreparation(
        rootBridge,
        rootBridge.preparePublicationCommit,
        attempt.base,
        attempt.candidate.publication,
      );
      assertCanContinue(attempt);

      if (!publicationPreparation.ready) {
        void releaseRejectedResources(attempt, publicationPreparation.fault, "prepared");

        return;
      }
    } catch (error) {
      void releaseRejectedResources(attempt, error, "prepared");

      return;
    }

    unlink(attempt);

    const postCommitFaults: unknown[] = [];

    let actualCommitCall: object = codePreparation.commit;

    try {
      codePreparation.commit();
      attempt.rootPublished = true;

      if (routePreparation?.ready) {
        actualCommitCall = routePreparation.commit;
        routePreparation.commit();
      }

      actualCommitCall = stylePreparation.commit;
      stylePreparation.commit();
      actualCommitCall = publicationPreparation.commit;
      publicationPreparation.commit();
    } catch (cause) {
      attempt.publicationFailure = Object.freeze({ actualCall: actualCommitCall, cause });

      if (attempt.developmentRetention && development && developmentMember) {
        try {
          recordDevelopmentObservationDebt(
            developmentMember,
            development.root,
            attempt.candidate.publication.offer,
            actualCommitCall,
            cause,
          );
        } catch (debtError) {
          attempt.ownedReleaseFailures.push(debtError);
        }
      }

      throw cause;
    }

    if (developmentMember && attempt.developmentRetention) {
      try {
        if (attempt.codeAcquisition && attempt.codeLease) {
          transferDevelopmentAcquisition(
            attempt.codeAcquisition,
            developmentMember,
            attempt.candidate.publication.offer,
            attempt.codeLease,
          );
          attempt.codeAcquisition = undefined;
        }

        if (attempt.routeAcquisition && attempt.routeLease) {
          transferDevelopmentAcquisition(
            attempt.routeAcquisition,
            developmentMember,
            attempt.candidate.publication.offer,
            attempt.routeLease,
          );
          attempt.routeAcquisition = undefined;
        }
      } catch (error) {
        reportPostCommitFault(error, postCommitFaults);
      }
    }

    const transition = attempt.candidate.publication;

    if (development && attempt.developmentRetention && transition.root && transition.offer) {
      recordDevelopmentOfferResult(
        development.root,
        transition.offer,
        transition.base,
        transition.candidate,
        "installed",
        transition.candidate,
      );
    }

    acceptedFacts = attempt.candidate.facts;

    let nextBase: Base<Capabilities> | undefined;
    let nextBaseIsCurrent = false;
    let baseReadFailed = false;

    try {
      nextBase = rootBridge.readBase();

      nextBaseIsCurrent = Boolean(
        nextBase &&
        nextBase.revision === attempt.candidate.facts.revision &&
        nextBase.generation === attempt.base.generation &&
        rootBridge.isCurrent(nextBase),
      );
    } catch (error) {
      baseReadFailed = true;
      reportPostCommitFault(error, postCommitFaults);
    }

    if (nextBase && nextBaseIsCurrent) acceptedBase = nextBase;
    else {
      acceptedBase = undefined;

      if (!baseReadFailed)
        reportPostCommitFault(
          new Error("Published compatible candidate is not the root's current base"),
          postCommitFaults,
        );
    }

    if (activeAttempt === attempt) activeAttempt = undefined;

    let activation: void | Promise<readonly unknown[]>;

    try {
      activation = rootBridge.activate(
        attempt.candidate,
        attempt.plan,
        attempt.codeLease,
        attempt.routeLifecycle && attempt.routeLease
          ? { lifecycle: attempt.routeLifecycle, lease: attempt.routeLease }
          : undefined,
      );
    } catch (error) {
      reportPostCommitFault(error, postCommitFaults);
      activation = undefined;
    }

    void finishApplied(attempt, postCommitFaults, activation);
  };

  const makeHandle = (attempt: UpdateAttempt<Capabilities, Module>): PreparedCompatibleUpdate => ({
    commit: () => commitAttempt(attempt),
    revoke: (reason) =>
      invalidate(
        attempt,
        reason === undefined ? new Error("Compatible candidate was revoked") : reason,
      ),
    terminalPromise: attempt.terminalPromise,
  });

  const prepare = async (
    attempt: UpdateAttempt<Capabilities, Module>,
    comparison: Exclude<CompiledUpdateComparison, { readonly kind: "reload" }>,
  ): Promise<PreparedCompatibleUpdate> => {
    try {
      attempt.phase = "preflight";
      assertCanContinue(attempt);

      if (attempt.remount && (!attempt.routeLifecycle || !attempt.routeBase))
        throw new Error("Mounted route authority is unavailable for preparation");

      const plan = comparison.kind === "compatible" ? comparison.plan : comparison.remainder;

      if (
        plan.baseRevision !== attempt.base.revision ||
        plan.candidateRevision !== attempt.candidate.facts.revision
      )
        throw new Error("Compatible plan does not match the expected base and candidate revisions");

      assertCanContinue(attempt);

      attempt.plan = plan;

      attempt.phase = "definitions";
      const loadDefinitions = attempt.candidate.loadDefinitions;

      assertCanContinue(attempt);
      const definitionsAcquisition =
        attempt.developmentRetention && developmentMember
          ? beginDevelopmentAttemptAcquisition(
              attempt.developmentRetention,
              "work",
              loadDefinitions,
              [attempt.candidate.publication.offer],
            )
          : undefined;
      let definitionsPromise: Promise<Definition<Module>>;

      try {
        const arguments_: unknown[] = [attempt.base.capabilities, attempt.controller.signal];

        if (attempt.moduleUsePort && attempt.loaderPermit)
          arguments_.push(attempt.moduleUsePort, attempt.loaderPermit);

        definitionsPromise = nativeReflectApply(
          loadDefinitions,
          attempt.candidate,
          arguments_,
        ) as Promise<Definition<Module>>;
      } catch (cause) {
        if (definitionsAcquisition)
          failDevelopmentSynchronousAcquisition(definitionsAcquisition, cause);

        throw cause;
      }

      if (definitionsAcquisition) {
        attempt.definitionsAcquisition = definitionsAcquisition;
        observeDevelopmentAcquisition(definitionsAcquisition, definitionsPromise);
      }

      const definitions = await definitionsPromise;

      if (definitions.routes) {
        attempt.routeLoader = definitions.routes;

        if (attempt.developmentRetention)
          attempt.routeLoaderAcquisition = beginDevelopmentAttemptAcquisition(
            attempt.developmentRetention,
            "route-loader",
            definitions.routes.release,
            [attempt.candidate.publication.offer],
          );

        if (attempt.routeLoaderAcquisition)
          recordDevelopmentSynchronousAcquisition(
            attempt.routeLoaderAcquisition,
            definitions.routes,
          );
      }

      assertCanContinue(attempt);

      if (attempt.remount) {
        const routes = definitions.routes;

        if (
          !routes ||
          routes.revision !== attempt.candidate.facts.revision ||
          routes.runtimeEntry.asset !== attempt.remount.runtimeEntry.asset ||
          routes.runtimeEntry.closureHash !== attempt.remount.runtimeEntry.closureHash
        )
          throw new Error(
            "Route definitions do not match the candidate revision and physical runtime",
          );
      } else if (attempt.routeLoader) {
        const routeLoader = attempt.routeLoader;
        const release = attempt.routeLoaderAcquisition
          ? beginDevelopmentResourceRelease(attempt.routeLoaderAcquisition, routeLoader.release)
          : undefined;

        try {
          routeLoader.release(attempt.controller.signal.reason);
          if (release) completeDevelopmentSynchronousResourceRelease(release);
        } catch (cause) {
          if (release) failDevelopmentSynchronousResourceRelease(release, cause);
          throw cause;
        }

        attempt.routeLoader = undefined;
        attempt.routeLoaderAcquisition = undefined;
        assertCanContinue(attempt);
      }

      attempt.phase = "code";
      const codeStaging = invokeAcquisition(
        attempt,
        "code-lease",
        rootBridge,
        rootBridge.stageCode,
        attempt.base,
        attempt.candidate,
        plan,
        definitions,
        attempt.controller.signal,
        attempt.remount,
      );

      attempt.codeAcquisition = codeStaging.acquisition;
      attempt.codeLease = await codeStaging.value;
      assertLease(attempt.codeLease, attempt);
      assertCanContinue(attempt);

      if (attempt.codeAcquisition && developmentMember) {
        transferDevelopmentAcquisition(
          attempt.codeAcquisition,
          developmentMember,
          attempt.candidate.publication.offer,
          attempt.codeLease,
        );
        attempt.codeAcquisition = undefined;
      }

      if (attempt.remount) {
        if (!attempt.routeLifecycle || !attempt.routeBase || !attempt.routeLoader)
          throw new Error("Route candidate has no captured route authority");

        const routeStaging = invokeAcquisition(
          attempt,
          "route-lease",
          attempt.routeLifecycle,
          attempt.routeLifecycle.stageRouteRemount,
          attempt.routeBase,
          attempt.remount,
          { components: definitions.components, routes: attempt.routeLoader },
          attempt.controller.signal,
          attempt.moduleUsePort && attempt.loaderPermit
            ? { port: attempt.moduleUsePort, permit: attempt.loaderPermit }
            : undefined,
        );

        attempt.routeAcquisition = routeStaging.acquisition;
        attempt.routeLease = await routeStaging.value;
        assertLease(attempt.routeLease, attempt);

        if (attempt.routeLease.routeToken !== attempt.routeBase.token)
          throw new Error("Prepared route authority does not match the captured route token");

        assertCanContinue(attempt);

        if (attempt.routeLoaderAcquisition && attempt.developmentRetention && developmentMember)
          transferDevelopmentAcquisition(
            attempt.routeLoaderAcquisition,
            developmentMember,
            attempt.candidate.publication.offer,
            attempt.routeLease,
          );

        if (attempt.routeLoaderAcquisition) {
          attempt.routeLoaderAcquisition = undefined;
          attempt.routeLoader = undefined;
        }

        if (attempt.routeAcquisition && developmentMember) {
          transferDevelopmentAcquisition(
            attempt.routeAcquisition,
            developmentMember,
            attempt.candidate.publication.offer,
            attempt.routeLease,
          );
          attempt.routeAcquisition = undefined;
        }
      }

      attempt.phase = "styles";
      const prepareStyles = attempt.candidate.prepareStyles as (
        capabilities: Capabilities,
        base: Base<Capabilities>,
        signal: AbortSignal,
        developmentAttempt?: DevelopmentAttemptRetention,
      ) => Promise<StyleLease>;
      const styleStaging = invokeAcquisition(
        attempt,
        "style-lease",
        attempt.candidate,
        prepareStyles,
        attempt.base.capabilities,
        attempt.base,
        attempt.controller.signal,
        attempt.developmentRetention,
      );

      attempt.styleAcquisition = styleStaging.acquisition;
      attempt.styleLease = await styleStaging.value;
      assertLease(attempt.styleLease, attempt);
      assertCanContinue(attempt);

      attempt.phase = "prepared";
      attempt.state = "prepared";
    } catch (reason) {
      const phase = attempt.phase;
      const rejection = reason ?? new Error("Compatible candidate preparation failed");

      await releaseRejectedResources(attempt, rejection, phase);
    }

    return makeHandle(attempt);
  };

  const prepareUpdate = async (
    expectedBase: Base<Capabilities>,
    candidate: Candidate<Capabilities, Module>,
    signal?: AbortSignal,
  ): Promise<UpdatePreparation> => {
    if (closing) throw new Error("Compatible controller is closing");

    const prior = activeAttempt;

    nextAttemptId++;

    if (prior) invalidate(prior, new Error("Compatible candidate was superseded"));

    if (closing) throw new Error("Compatible controller is closing");

    const createAttempt = (): UpdateAttempt<Capabilities, Module> => {
      let resolveTerminal!: (receipt: Receipt) => void;
      const terminalPromise = new Promise<Receipt>((resolve) => {
        resolveTerminal = resolve;
      });

      const attempt: UpdateAttempt<Capabilities, Module> = {
        id: nextAttemptId,
        base: expectedBase,
        candidate,
        controller: new AbortController(),
        terminalPromise,
        resolveTerminal,
        terminalWaiters: new Set(),
        unlinkers: [],
        ownedReleaseFailures: [],
        state: "preparing",
        phase: "preflight",
        cancelled: false,
      };

      if (development && developmentMember) {
        try {
          const transition = candidate.publication;
          const retainedAttempt = beginDevelopmentControllerAttempt(
            developmentMember,
            attempt,
            candidate,
            attempt.controller.signal,
            transition.root,
            transition.offer,
            transition.base,
            transition.candidate,
          );
          const binding = createDevelopmentAttemptUseBinding(retainedAttempt, candidate);

          attempt.developmentRetention = retainedAttempt;
          attempt.moduleUsePort = createDevelopmentModuleUsePort(binding);
          attempt.loaderPermit = createDevelopmentStartupOrLoaderPermit(binding);
        } catch (cause) {
          if (attempt.developmentRetention) {
            terminalize(attempt, {
              outcome: "rejected",
              phase: "preflight",
              baseRevision: attempt.base.revision,
              candidateRevision: attempt.candidate.facts.revision,
              rootGeneration: attempt.base.generation,
              reason: cause,
              cleanupErrors: [],
            });
          } else {
            recordDevelopmentObservationDebt(
              developmentMember,
              development.root,
              candidate.publication.offer,
              attempt,
              cause,
            );
          }

          throw cause;
        }
      }

      activeAttempt = attempt;
      attempts.add(attempt);

      return attempt;
    };

    const assertExpectedBase = (): void => {
      if (closing) throw new Error("Compatible controller is closing");

      const current = readBase();

      if (!current || !sameBase(expectedBase, current))
        throw new Error("Update candidate base is stale or disposed");

      if (signal?.aborted)
        throw signal.reason ?? new Error("Update candidate preparation was aborted");

      if (closing) throw new Error("Compatible controller is closing");
    };

    let comparison: CompiledUpdateComparison;
    let routeLifecycle: PrivateRouteLifecycle<Capabilities> | undefined;
    let routeBase: LiveRouteBase<Capabilities> | undefined;

    try {
      assertExpectedBase();
      comparison = compareUpdateFacts(acceptedFacts, candidate.facts, candidate.confinement);
      assertExpectedBase();

      if (comparison.kind === "route-remount") {
        routeLifecycle = rootBridge.readRouteLifecycle();
        routeBase = routeLifecycle?.readRouteBase();
      }

      assertExpectedBase();
    } catch (reason) {
      if (closing) throw reason ?? new Error("Compatible controller is closing");

      const attempt = createAttempt();

      await releaseRejectedResources(attempt, reason, "preflight");

      return { kind: "prepared", update: makeHandle(attempt) };
    }

    assertExpectedBase();

    if (comparison.kind === "reload")
      return { kind: "reload-required", classification: comparison };

    if (
      comparison.kind === "route-remount" &&
      routeBase &&
      (routeBase.runtimeEntry.asset !== comparison.proof.runtimeEntry.asset ||
        routeBase.runtimeEntry.closureHash !== comparison.proof.runtimeEntry.closureHash)
    )
      return {
        kind: "reload-required",
        classification: {
          kind: "reload",
          categories: ["unknown"],
          reasons: ["Route confinement does not bind the mounted root's physical runtime"],
        },
      };

    if (closing) throw new Error("Compatible controller is closing");

    const attempt = createAttempt();

    if (comparison.kind === "route-remount") {
      attempt.remount = comparison.proof;
      attempt.routeLifecycle = routeLifecycle;
      attempt.routeBase = routeBase;
    }

    const observeAbort = (source: AbortSignal): void => {
      const onAbort = (): void =>
        invalidate(
          attempt,
          source.reason ?? new Error("Compatible candidate preparation was aborted"),
        );

      if (source.aborted) {
        onAbort();

        return;
      }

      source.addEventListener("abort", onAbort, { once: true });
      attempt.unlinkers.push(() => source.removeEventListener("abort", onAbort));
    };

    observeAbort(expectedBase.invalidationSignal);

    if (routeBase) observeAbort(routeBase.invalidationSignal);

    if (signal) observeAbort(signal);

    return { kind: "prepared", update: await prepare(attempt, comparison) };
  };

  const close = (
    reason: unknown = new Error("Compatible controller was closed"),
  ): Promise<void> => {
    if (closePromise) return closePromise;

    let resolve!: () => void;
    let reject!: (error: unknown) => void;

    closePromise = new Promise<void>((accept, fail) => {
      resolve = accept;
      reject = fail;
    });
    closing = true;
    closeDispositionState = "pending";

    if (developmentMember) {
      closeDevelopmentControllerAdmission(developmentMember);
      observeDevelopmentControllerClose(developmentMember, closePromise, () => {
        if (closeDispositionState !== "settled" && closeDispositionState !== "incomplete")
          throw new Error("Controller close observation requires a terminal disposition");

        return Object.freeze({ state: closeDispositionState });
      });
    }

    const retained = [...attempts];

    for (const attempt of retained) invalidate(attempt, reason);

    const closeOwned = retained.filter((attempt) => !attempt.rootPublished);

    const terminalWait = (attempt: UpdateAttempt<Capabilities, Module>): Promise<void> => {
      if (attempt.publicationFailure) return Promise.reject(attempt.publicationFailure.cause);
      if (attempt.state === "terminal") return Promise.resolve();

      return new Promise<void>((done) => {
        attempt.terminalWaiters.add(done);

        if (attempt.state === "terminal") {
          attempt.terminalWaiters.delete(done);
          done();
        }
      });
    };
    const observeOwnedCleanup = async (): Promise<
      | { readonly state: "settled"; readonly failure?: unknown }
      | { readonly state: "incomplete"; readonly failure: unknown }
    > => {
      try {
        await Promise.all(closeOwned.map(terminalWait));

        const cleanups = closeOwned.flatMap((attempt) =>
          attempt.cleanupPromise ? [attempt.cleanupPromise] : [],
        );
        const cleanupResults = await Promise.allSettled(cleanups);
        const failures: unknown[] = [];
        const publicationFailures = retained.flatMap((attempt) =>
          attempt.publicationFailure ? [attempt.publicationFailure.cause] : [],
        );

        if (publicationFailures.length)
          return {
            state: "incomplete",
            failure: new CompatibleControllerCleanupIncomplete(
              new AggregateError(
                publicationFailures,
                "Compatible publication stopped after its commit boundary",
              ),
            ),
          };

        for (const attempt of closeOwned) {
          if (attempt.terminalReceipt?.outcome === "rejected")
            failures.push(...attempt.terminalReceipt.cleanupErrors);

          failures.push(...attempt.ownedReleaseFailures);
        }

        for (const result of cleanupResults)
          if (result.status === "rejected") failures.push(result.reason);

        if (failures.length)
          return {
            state: "settled",
            failure: new AggregateError(failures, "Compatible controller cleanup failed"),
          };

        return { state: "settled" };
      } catch (error) {
        return {
          state: "incomplete",
          failure: new CompatibleControllerCleanupIncomplete(error),
        };
      }
    };

    void observeOwnedCleanup().then(
      (disposition) => {
        closeDispositionState = disposition.state;

        if (disposition.state === "incomplete") reject(disposition.failure);
        else if (disposition.failure !== undefined) reject(disposition.failure);
        else resolve();
      },
      (error: unknown) => {
        closeDispositionState = "incomplete";
        reject(new CompatibleControllerCleanupIncomplete(error));
      },
    );

    return closePromise;
  };

  const controller = { readBase, prepareUpdate, close };

  if (development)
    developmentMember = registerDevelopmentReceiver(
      development.root,
      controller,
      "compatible-controller",
      development.initialMembership,
    );

  controllerCleanupDispositionReaders.set(controller, () =>
    Object.freeze({ state: closeDispositionState }),
  );

  return controller;
}
