import { importDevelopmentDefinitions } from "#hesperia-development-definitions";
import { resolveAppConfiguration } from "../application.ts";
import { installHistoryTracking } from "../routing/history.ts";
import { createRouteHost } from "../routing/route-host.ts";
import { createFilesystemRouteLifecycle, createFilesystemRouter } from "../routing/filesystem.ts";
import type { RouteTable } from "../routing/route-table.ts";
import type { CompiledUpdateFacts, RetainedRuntimeEntry } from "./compatible-facts.ts";
import {
  DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION,
  DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
  decodeDevelopmentAuthorityEventTextV5,
  decodeDevelopmentStyleTransitionV5,
  decodeDevelopmentAuthorityInitializationV5,
  decodeDevelopmentEventText,
  decodeDevelopmentFacts,
  decodeDevelopmentRootInitializationV6,
  type ApplicationUpdateBridge,
  type Base,
  type Candidate,
  type CompatibleController,
  type DevelopmentAuthorityEventV5,
  type DevelopmentAuthorityInitializationV5,
  type DevelopmentAuthorityUpdateV5,
  type DevelopmentOfferV6,
  type DevelopmentPublicationTransition,
  type DevelopmentRootInitialization,
  type DevelopmentStyleRevisionPlan,
  type DevelopmentUpdateHandle,
  type DevelopmentUpdateEvent,
  type DevPublicationId,
  type InitializeDevelopmentRoot,
  type PrivateRouteLifecycle,
  type UpdateDefinitions,
  type UpdatePreparation,
} from "./update-protocol.ts";
import {
  admitDevelopmentControlTransport,
  canPrepareDevelopmentControlTransport,
  createDevelopmentControlSession,
  endDevelopmentControlSession,
  prepareDevelopmentControlTransport,
  readDevelopmentControlConnectionIdentity,
  readDevelopmentControlSessionState,
  type DevelopmentDeliveryOutcome,
  type DevelopmentControlSession,
  type DevelopmentControlTransport,
} from "./development-control.ts";
import {
  bindDevelopmentCandidateNativeSites,
  closeDevelopmentMembership,
  closeDevelopmentRootAdmissions,
  createDevelopmentModuleUsePort,
  createDevelopmentRetentionRoot,
  createDevelopmentRootStartupLifecycle,
  finishDevelopmentRootStartupNeverEntered,
  observeDevelopmentRootStartupNeverEntered,
  createDevelopmentStartupOrLoaderPermit,
  createDevelopmentStartupUseBinding,
  recordDevelopmentRootStartupCoreEntered,
  beginDevelopmentRootDisposal,
  bindDevelopmentRootStartupLifecyclePromise,
  recordDevelopmentRootStartupAdmissionOutcome,
  recordDevelopmentRootStartupDisconnectOutcome,
  recordDevelopmentRootStartupNeverEntered,
  recordDevelopmentRootStartupFailure,
  recordDevelopmentRootStartupOwnerCreated,
  recordDevelopmentRootStartupOwnerCreationFailure,
  recordDevelopmentRootStartupOwnerJoin,
  recordDevelopmentRootStartupOwnerJoinSettlement,
  recordDevelopmentRootStartupOwnerNoJoin,
  recordDevelopmentRootStartupOwnerSyncDisposal,
  recordDevelopmentRootStartupResourceCreated,
  recordDevelopmentRootStartupResourceCreationFailure,
  recordDevelopmentRootStartupResourceRelease,
  recordDevelopmentRootStartupSucceeded,
  observeDevelopmentRootDisposalSettlement,
  observeDevelopmentRootLifecycle,
  recordDevelopmentRootAdmissionOutcome,
  recordDevelopmentRootApplicationJoin,
  recordDevelopmentRootApplicationNoJoin,
  recordDevelopmentRootApplicationSettlement,
  recordDevelopmentRootDisposalFinalTransition,
  recordDevelopmentRootDisposalObservationFailure,
  recordDevelopmentRootDisposalStartFailure,
  recordDevelopmentRootDisconnectOutcome,
  readDevelopmentMemberRetention,
  invokeDevelopmentDefinitionsFactory,
  recordDevelopmentOfferResult,
  readDevelopmentOfferOperationDisposition,
  observeDevelopmentOfferOperation,
  revokeDevelopmentOffer,
  recordDevelopmentRootMounted,
  registerDevelopmentReceiver,
  type DevelopmentOwnerCleanupDisposition,
  type DevelopmentMemberRetention,
  type DevelopmentModuleUsePort,
  type DevelopmentRootDisposal,
  type DevelopmentRootStartupLifecycle,
  type DevelopmentRetentionRoot,
  type DevelopmentStartupCleanupAttempt,
  type DevelopmentStartupResourceKind,
  type DevelopmentStartupOrLoaderPermit,
  type DevelopmentAttemptRetention,
} from "./development-retention.ts";
import {
  createCompatibleRootBridge,
  instantiateComponent,
  prepareComponent,
  type CompatibleCapabilities,
  type Component,
} from "./components.ts";
import { createCompatibleController } from "./hot-update.ts";
import {
  createRuntimeRoot,
  installStyledDocument,
  prepareTree,
  type MountedApplication,
  type Rendered,
  type RuntimeRoot,
} from "./dom.ts";
import {
  registerMountedRouteClose,
  readOwnerCleanupDisposition,
  registerOwnerDisposalPromiseAlias,
  RenderFault,
} from "./owner.ts";
import {
  installRootProjectPolicy,
  projectPolicyFor,
  projectPolicyForDefinition,
  type ChannelProjectDefaults,
} from "./project-policy.ts";
import { compileDevelopmentStyleRevisionPlan, internalStyleBindingFor } from "./style.ts";
import {
  navigationReservationFor,
  reserveNavigation,
  reserveNavigationRelease,
} from "../routing/navigation-api.ts";
import { reserveRouterDisposal } from "../routing/navigation.ts";
import type { InternalStyleRuntime } from "./style.ts";
import { bootstrapDataBindingRoot } from "../data/environment.ts";
import { readResolvedGeneratedAssets, type ResolvedGeneratedAssets } from "./generated-assets.ts";
import {
  generatedAssetURL,
  installRootGeneratedAssets,
  rootGeneratedAssets,
  sameGeneratedAssets,
} from "./generated-deployment.ts";

const nativePromiseConstructor = Promise;
const nativePromiseAllSettled = Promise.allSettled;
const nativeReflectApply = Reflect.apply;

// A development transport can run authored callbacks while disconnecting.
const developmentRouteClosers = new WeakMap<MountedApplication, (reason: unknown) => void>();

/** @internal Attach the route resources to this mount's original root retirement. */
export function bindApplicationRoutes(
  owner: RuntimeRoot["owner"],
  reservation: ReturnType<typeof reserveNavigation>,
  router: ReturnType<typeof createFilesystemRouter>,
  releaseHistory: () => void,
  releaseResume?: (reason: unknown, attempt: (release: () => void) => void) => void,
): (reason: unknown, failures?: unknown[]) => void {
  let finish: (() => void) | undefined;
  let applicationFailures: unknown[] | undefined;
  let pendingCleanup: Promise<void> | undefined;
  const reserve = (reason: unknown, failures?: unknown[]): void => {
    if (failures) applicationFailures = failures;
    if (finish) return;

    const finishNavigation = reserveNavigationRelease(reservation, reason);
    const finishRouter = reserveRouterDisposal(router, reason, (completion) => {
      pendingCleanup = completion;
    });

    finish = () => {
      const sink = applicationFailures;
      const errors = sink ?? [];
      const attempt = (release: () => void): void => {
        try {
          release();
        } catch (error) {
          errors.push(error);
        }
      };

      if (releaseResume) attempt(() => releaseResume(reason, attempt));

      attempt(finishNavigation);
      attempt(finishRouter);

      // When the root is closed directly, there is no application error collector.
      if (!sink && errors.length === 1) throw errors[0];

      if (!sink && errors.length > 1) throw new AggregateError(errors, "Route disposal failed");
    };
  };

  registerMountedRouteClose(owner, (reason) => {
    reserve(reason);

    return finish!;
  });

  owner.onRelease(() => pendingCleanup);
  owner.onRelease(() => {
    if (!applicationFailures) releaseHistory();
  });

  return reserve;
}

function createDevelopmentDisposal(
  disconnect: (reason: unknown) => void,
  owner: RuntimeRoot["owner"],
  application: MountedApplication,
  source?: {
    readonly retention: DevelopmentRetentionRoot;
    readonly installedPublication: () => DevPublicationId | null;
  },
): Pick<MountedApplication, "dispose" | "disposeSync"> {
  let disposal: Promise<void> | undefined;
  let rootDisposal: DevelopmentRootDisposal | undefined;
  let synchronousReporterFailure: unknown;
  let synchronousReporterFailed = false;
  let synchronousDisposalFailures: unknown[] = [];

  const begin = (
    reason: unknown,
    mode: "join" | "sync",
  ): { readonly first: boolean; readonly promise: Promise<void> } => {
    if (disposal) return { first: false, promise: disposal };

    let resolve!: () => void;
    let reject!: (error: unknown) => void;

    disposal = new nativePromiseConstructor<void>((accept, fail) => {
      resolve = accept;
      reject = fail;
    });
    const actualCachedJoin = disposal;
    const actualOperation = Object.freeze({ reason, mode, cachedJoin: actualCachedJoin });

    if (source) {
      try {
        rootDisposal = beginDevelopmentRootDisposal(
          source.retention,
          actualOperation,
          actualCachedJoin,
          owner,
          application,
          disconnect,
        );
      } catch (cause) {
        try {
          recordDevelopmentRootDisposalStartFailure(
            source.retention,
            actualOperation,
            actualCachedJoin,
            cause,
          );
        } catch {
          // The wrapper keeps its original outcome if source tracking cannot be bound.
        }
      }
    }

    registerOwnerDisposalPromiseAlias(owner, actualCachedJoin);
    if (mode === "sync") void disposal.catch(() => undefined);
    const failures: unknown[] = [];

    synchronousDisposalFailures = failures;
    developmentRouteClosers.get(application)?.(reason);
    const pending: Promise<void>[] = [];
    let actualApplicationJoin: Promise<void> | undefined;

    const track = (actual: unknown, observe: () => void): void => {
      if (!rootDisposal) return;

      try {
        observe();
      } catch (cause) {
        try {
          recordDevelopmentRootDisposalObservationFailure(rootDisposal, actual, cause);
        } catch {
          // The public disposal result remains owned by the original resolver.
        }
      }
    };

    if (source) {
      try {
        closeDevelopmentRootAdmissions(source.retention);
        track(actualOperation, () =>
          recordDevelopmentRootAdmissionOutcome(rootDisposal!, { state: "closed" }),
        );
      } catch (error) {
        failures.push(error);
        track(actualOperation, () =>
          recordDevelopmentRootAdmissionOutcome(rootDisposal!, { state: "failed", cause: error }),
        );
      }
    }

    try {
      disconnect(reason);
      track(disconnect, () =>
        recordDevelopmentRootDisconnectOutcome(rootDisposal!, disconnect, { state: "returned" }),
      );
    } catch (error) {
      failures.push(error);
      track(disconnect, () =>
        recordDevelopmentRootDisconnectOutcome(rootDisposal!, disconnect, {
          state: "threw",
          cause: error,
        }),
      );
    }

    if (mode === "sync") {
      try {
        application.disposeSync(reason);
      } catch (error) {
        synchronousReporterFailure = error;
        synchronousReporterFailed = true;
      }
    }

    try {
      actualApplicationJoin = application.dispose(reason);
      pending.push(actualApplicationJoin);
    } catch (error) {
      failures.push(error);
      track(application, () =>
        recordDevelopmentRootApplicationNoJoin(rootDisposal!, application, error),
      );
    }

    if (actualApplicationJoin) {
      track(actualApplicationJoin, () =>
        recordDevelopmentRootApplicationJoin(rootDisposal!, application, actualApplicationJoin!),
      );
    }

    const finish = (
      outcome:
        | { readonly state: "fulfilled" }
        | { readonly state: "rejected"; readonly cause: unknown },
      rejection?: unknown,
    ): void => {
      let finalInstalledPublication: DevPublicationId | null | undefined;
      let ownerDisposition: DevelopmentOwnerCleanupDisposition | undefined;

      if (source) {
        try {
          finalInstalledPublication = source.installedPublication();
        } catch (cause) {
          track(source.installedPublication, () => {
            throw cause;
          });
        }

        try {
          ownerDisposition = readOwnerCleanupDisposition(owner);
        } catch (cause) {
          track(owner, () => {
            throw cause;
          });
        }

        track(actualOperation, () =>
          recordDevelopmentRootDisposalFinalTransition(
            rootDisposal!,
            owner,
            outcome,
            finalInstalledPublication,
            ownerDisposition,
          ),
        );
      }

      if (outcome.state === "rejected") reject(rejection ?? outcome.cause);
      else resolve();

      track(actualCachedJoin, () => observeDevelopmentRootDisposalSettlement(rootDisposal!));
    };

    const allSettled = nativeReflectApply(nativePromiseAllSettled, nativePromiseConstructor, [
      pending,
    ]) as Promise<PromiseSettledResult<void>[]>;

    void allSettled.then(
      (results) => {
        const applicationResult = results[0];

        if (actualApplicationJoin && applicationResult) {
          if (applicationResult.status === "fulfilled") {
            track(actualApplicationJoin, () =>
              recordDevelopmentRootApplicationSettlement(
                rootDisposal!,
                application,
                actualApplicationJoin!,
                { state: "fulfilled" },
              ),
            );
          } else {
            track(actualApplicationJoin, () =>
              recordDevelopmentRootApplicationSettlement(
                rootDisposal!,
                application,
                actualApplicationJoin!,
                { state: "rejected", cause: applicationResult.reason },
              ),
            );
          }
        }

        for (const result of results) {
          if (result.status !== "rejected") continue;

          const reason = result.reason;

          if (
            reason instanceof AggregateError &&
            (reason.message === "Component cleanup failed" ||
              reason.message === "Application disposal failed")
          )
            failures.push(...reason.errors);
          else failures.push(reason);
        }

        if (failures.length)
          finish({
            state: "rejected",
            cause: new AggregateError(failures, "Development application disposal failed"),
          });
        else finish({ state: "fulfilled" });
      },
      (cause) => finish({ state: "rejected", cause }, cause),
    );

    return { first: true, promise: disposal };
  };

  return {
    dispose(reason) {
      return begin(reason, "join").promise;
    },
    disposeSync(reason) {
      const result = begin(reason, "sync");

      if (!result.first) return;

      const failures = [...synchronousDisposalFailures];

      if (synchronousReporterFailed) failures.unshift(synchronousReporterFailure);

      if (failures.length === 1) throw failures[0];

      if (failures.length > 1)
        throw new AggregateError(failures, "Development application synchronous disposal failed");
    },
  };
}

/** Deferred authored modules, evaluated only after browser history tracking is installed. */
export interface ApplicationModules {
  /** Load the optional root configuration, or return an empty object when absent. */
  configuration(): unknown | PromiseLike<unknown>;

  /** Load the compiled root HTML shell. */
  shell(): Component<{ children: Rendered }> | PromiseLike<Component<{ children: Rendered }>>;

  /** Load the generated route table without evaluating its lazy page modules. */
  routes(): RouteTable | PromiseLike<RouteTable>;
}

/** Private generated-startup options bound before authored modules are loaded. */
export interface BootstrapApplicationOptions {
  /** @internal Resolved generated project settings, checked against the compiled shell. */
  readonly channelDefaults?: ChannelProjectDefaults;
  /** Mounted route prefix used by the Navigation facade. Defaults to `/`. */
  readonly mountPath?: string;
  /**
   * Fixed host-resolved binding used by generated module loading and preparation.
   * Direct unmanaged callers may omit it; omission does not infer a binding or admit compatible code.
   */
  readonly generatedAssets?: ResolvedGeneratedAssets;
  /** @internal Verified same-capture dependencies of browser startup and route imports. */
  readonly modulePreloads?: Readonly<Record<string, readonly string[]>>;
  /** @internal Exact app-relative public-file paths captured by the browser build. */
  readonly publicFiles?: readonly string[];
}

/** Original generated runtime and stylesheet instances supplied to development startup. */
export interface DevelopmentBootstrapCapabilities<Runtime extends object> {
  /** Exact imported runtime namespace retained by this application. */
  readonly runtime: Readonly<Runtime>;
  /** Exact style runtime initialized by the original generated startup. */
  readonly styles?: InternalStyleRuntime;
}

/** Private initialization bound to the publication served with this document. */
export type BootstrapDevelopmentApplicationOptions<Runtime extends object> =
  DevelopmentRootInitialization<DevelopmentBootstrapCapabilities<Runtime>>;

/** Actual mounted application and its private root-bound development connection. */
export interface DevelopmentApplication {
  /** The same mounted application created by the ordinary bootstrap core. */
  readonly application: MountedApplication;
  /** Transport authority revoked when that application's root is disposed. */
  readonly updates: DevelopmentUpdateHandle;
}

interface DevelopmentConnection {
  readonly id: string;
  readonly endpoint: URL;
  readonly source: EventSource;
  readonly controlTransport: DevelopmentControlTransport;
  readonly isInitial: boolean;
  registered: boolean;
  readonly close: () => void;
}

type DevelopmentAuthorityConnectionV5 = Pick<
  DevelopmentConnection,
  "id" | "endpoint" | "source" | "close"
>;

interface DevelopmentAuthorityAttemptV5 {
  readonly connection: DevelopmentAuthorityConnectionV5;
  readonly publication: DevPublicationId;
  readonly controller: AbortController;
}

interface DevelopmentAttempt {
  readonly connection: DevelopmentConnection;
  readonly publication: DevPublicationId;
  readonly controller: AbortController;
  readonly transition?: DevelopmentPublicationTransition;
  readonly offer?: DevelopmentOfferV6 & { readonly kind: "candidate" };
}

interface DevelopmentStartupRuntime {
  readonly control: DevelopmentControlSession;
  readonly retention: DevelopmentRetentionRoot;
  readonly initialConnectionId: string;
}

function prepareDevelopmentStartupRuntime(
  window: Window,
  development: DevelopmentRootInitialization,
): DevelopmentStartupRuntime {
  const control = createDevelopmentControlSession(window, development.root, development.controlURL);

  try {
    const initialConnectionId = readDevelopmentControlConnectionIdentity(control);

    if (!initialConnectionId)
      throw new RenderFault(
        "development-connection",
        "The initial control connection identity was not reserved",
      );

    const retention = createDevelopmentRetentionRoot(window.document, control, {
      root: development.root,
      initialAssetAttemptId: development.initialAssetAttemptId,
      initialPublication: development.publication,
      nativeImportSites: development.nativeImportSites,
    });

    return { control, retention, initialConnectionId };
  } catch (cause) {
    const failures: unknown[] = [cause];

    try {
      const ending = endDevelopmentControlSession(control, cause);

      failures.push(...ending.abortFailures);
      if (ending.pagehideOutcome.state === "threw") failures.push(ending.pagehideOutcome.cause);

      if (
        ending.operations.length !== 0 ||
        readDevelopmentControlSessionState(control).pendingOperations !== 0
      )
        failures.push(
          new Error("Pre-core startup preparation left a native control operation unresolved"),
        );
    } catch (failure) {
      failures.push(failure);
    }

    if (failures.length > 1)
      throw new AggregateError(
        failures,
        "Development startup preparation and control cleanup failed",
        { cause },
      );

    throw cause;
  }
}

function bindDevelopmentStartupLoaders(
  modules: ApplicationModules,
  moduleUsePort: DevelopmentModuleUsePort,
  loaderPermit: DevelopmentStartupOrLoaderPermit,
): ApplicationModules {
  const invoke = <Result>(method: (...arguments_: unknown[]) => Result): Result =>
    Reflect.apply(method, modules, [moduleUsePort, loaderPermit]) as Result;

  return {
    configuration: () => invoke(modules.configuration as (...arguments_: unknown[]) => unknown),
    shell: () =>
      invoke(
        modules.shell as (
          ...arguments_: unknown[]
        ) => Component<{ children: Rendered }> | PromiseLike<Component<{ children: Rendered }>>,
      ),
    routes: () =>
      invoke(modules.routes as (...arguments_: unknown[]) => RouteTable | PromiseLike<RouteTable>),
  };
}

function openDevelopmentConnection(
  window: Window,
  control: DevelopmentControlSession,
  eventsURL: string | URL,
  connectionId: string,
  EventSourceConstructor: typeof EventSource,
  closeEventSource: EventSource["close"],
  isInitial: boolean,
  startup?: {
    readonly lifecycle: DevelopmentRootStartupLifecycle;
    readonly active: () => boolean;
  },
): DevelopmentConnection {
  const endpoint = new URL(
    eventsURL instanceof URL ? eventsURL.href : eventsURL,
    window.location.href,
  );

  endpoint.searchParams.set("protocol", String(DEVELOPMENT_UPDATE_PROTOCOL_VERSION));
  endpoint.searchParams.set("connection", connectionId);
  const trackStartupResource = (): boolean => startup !== undefined && startup.active();

  if (!canPrepareDevelopmentControlTransport(control, connectionId))
    throw new RangeError("Development connection identity cannot fit the canonical V6 ACK");

  let source: EventSource;

  try {
    source = new EventSourceConstructor(endpoint.href);
  } catch (cause) {
    if (trackStartupResource())
      recordDevelopmentRootStartupResourceCreationFailure(startup!.lifecycle, "connection", cause);

    throw cause;
  }

  if (trackStartupResource())
    recordDevelopmentRootStartupResourceCreated(startup!.lifecycle, "connection", source);

  let controlTransport: DevelopmentControlTransport;

  try {
    controlTransport = prepareDevelopmentControlTransport(control, source, connectionId);
  } catch (cause) {
    let cleanupFailure: unknown;

    try {
      Reflect.apply(closeEventSource, source, []);
    } catch (failure) {
      cleanupFailure = failure;
    }

    if (trackStartupResource())
      recordDevelopmentRootStartupResourceRelease(
        startup!.lifecycle,
        "connection",
        source,
        cleanupFailure === undefined
          ? { state: "returned" }
          : { state: "threw", cause: cleanupFailure },
      );

    if (cleanupFailure !== undefined)
      throw new AggregateError(
        [cause, cleanupFailure],
        "Development connection setup and cleanup failed",
        { cause },
      );

    throw cause;
  }

  return {
    id: connectionId,
    endpoint,
    source,
    controlTransport,
    isInitial,
    registered: false,
    close: () => {
      try {
        Reflect.apply(closeEventSource, source, []);
      } catch (cause) {
        if (trackStartupResource())
          recordDevelopmentRootStartupResourceRelease(startup!.lifecycle, "connection", source, {
            state: "threw",
            cause,
          });

        throw cause;
      }

      if (trackStartupResource())
        recordDevelopmentRootStartupResourceRelease(startup!.lifecycle, "connection", source, {
          state: "returned",
        });
    },
  };
}

function samePublication(left: DevPublicationId, right: DevPublicationId): boolean {
  return (
    left.epoch === right.epoch &&
    left.sequence === right.sequence &&
    left.buildIdentity === right.buildIdentity
  );
}

function nextPublication(base: DevPublicationId, candidate: DevPublicationId): boolean {
  return (
    base.epoch === candidate.epoch &&
    base.sequence < Number.MAX_SAFE_INTEGER &&
    candidate.sequence === base.sequence + 1
  );
}

function describeDevelopmentFault(error: unknown): string {
  try {
    return String(error);
  } catch {
    return "Unprintable development fault";
  }
}

function snapshotGeneratedAssets(value: unknown): ResolvedGeneratedAssets | undefined {
  if (value === undefined) return undefined;

  const binding = readResolvedGeneratedAssets(value);

  if (!binding)
    throw new RenderFault(
      "generated-assets",
      "Generated startup requires a complete resolved deployment binding",
    );

  return binding;
}

/**
 * Bootstrap an application with reload-only development authority.
 * The selected closure does not admit compatible definitions or invoke the
 * compatible update controller.
 * @param window Window reserved for this application.
 * @param modules Deferred authored modules used by ordinary application startup.
 * @param development Initial authority from the exact served publication.
 * @param options Resolved mount and generated project settings.
 * @returns The mounted application and its root-bound transport handle.
 * @throws The original startup failure after partial-root disposal.
 * @internal Generated development startup reaches this through the compiler-runtime
 * entry.
 */
export async function bootstrapDevelopmentAuthorityApplication(
  window: Window,
  modules: ApplicationModules,
  development: DevelopmentAuthorityInitializationV5,
  options: BootstrapApplicationOptions = {},
): Promise<DevelopmentApplication> {
  if (!development || development.kind !== "authority-only")
    throw new RenderFault(
      "development-authority",
      "The authority-only entry requires reload-only initialization",
    );

  const authority = decodeDevelopmentAuthorityInitializationV5(development);

  if (!authority)
    throw new RenderFault(
      "development-authority",
      "The legacy authority initialization is malformed or contains V6 fields",
    );

  const generatedAssets = snapshotGeneratedAssets(options.generatedAssets);
  const EventSourceConstructor = (window as Window & { EventSource: typeof EventSource })
    .EventSource;
  const closeEventSource = EventSourceConstructor.prototype.close;
  const createConnectionIdentity = window.crypto.randomUUID.bind(window.crypto);
  let runtime: RuntimeRoot | undefined;
  let connection: DevelopmentAuthorityConnectionV5 | undefined;
  let attempt: DevelopmentAuthorityAttemptV5 | undefined;
  let reconnectTimer: number | undefined;
  let accepted = Object.freeze({ ...authority.publication });
  let closed = false;

  const rootLive = (): boolean =>
    runtime !== undefined &&
    !closed &&
    !runtime.owner.signal.aborted &&
    runtime.owner.isDispatchEligible();
  const current = (expected: DevelopmentAuthorityAttemptV5): boolean =>
    rootLive() &&
    connection === expected.connection &&
    attempt === expected &&
    !expected.controller.signal.aborted &&
    samePublication(accepted, expected.publication);
  const warn = (error: unknown): void => runtime?.context.warn(describeDevelopmentFault(error));
  const runOfferWithWarning = (operation: () => void | Promise<void>): void => {
    try {
      void Promise.resolve(operation()).catch(warn);
    } catch (error) {
      warn(error);
    }
  };
  const supersede = (reason: unknown): void => {
    attempt?.controller.abort(reason);
    attempt = undefined;
  };
  const disconnect = (reason: unknown): void => {
    supersede(reason);

    if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);

    reconnectTimer = undefined;
    const previous = connection;

    connection = undefined;

    previous?.close();
  };
  const requestReload = (expected: DevelopmentAuthorityAttemptV5): void => {
    if (!current(expected)) return;

    navigationReservationFor(window)?.requestDevelopmentReload(() => current(expected));
  };
  const connect = (eventsURL: URL): void => {
    if (!rootLive()) return;

    disconnect(new RenderFault("compatible-connection", "Development connection was replaced"));

    const endpoint = new URL(eventsURL.href);
    const id = createConnectionIdentity();

    endpoint.searchParams.set("protocol", String(DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION));
    endpoint.searchParams.set("connection", id);

    const source = new EventSourceConstructor(endpoint.href);
    const installed: DevelopmentAuthorityConnectionV5 = {
      id,
      endpoint,
      source,
      close: () => Reflect.apply(closeEventSource, source, []),
    };

    connection = installed;

    source.onmessage = (event) => {
      if (!rootLive() || connection !== installed) return;

      let decoded: DevelopmentAuthorityEventV5 | undefined;

      try {
        decoded = decodeDevelopmentAuthorityEventTextV5(event.data);
      } catch (error) {
        warn(error);

        return;
      }

      if (decoded === undefined) return;

      if (decoded === "reload") {
        connect(installed.endpoint);

        return;
      }

      if ("type" in decoded && decoded.type === "diagnostic") {
        console.error(decoded.message);

        return;
      }

      const offer = "kind" in decoded ? decoded : undefined;

      if (offer && offer.connection !== installed.id) return;

      if (offer?.kind === "resynchronize" && samePublication(offer.current, accepted)) return;

      supersede(new RenderFault("compatible-attempt", "A newer development event was received"));

      const expected: DevelopmentAuthorityAttemptV5 = {
        connection: installed,
        publication: accepted,
        controller: new AbortController(),
      };

      attempt = expected;

      if ("type" in decoded && decoded.type === "source-removal") {
        const Constructor = (window as Window & { CustomEvent: typeof CustomEvent }).CustomEvent;

        window.dispatchEvent(new Constructor("hesperia:dev-source-removal", { detail: decoded }));

        return;
      }

      if ("type" in decoded && decoded.type === "style-revision") {
        const transition = decodeDevelopmentStyleTransitionV5(event.lastEventId, installed.id);

        if (event.lastEventId && (!transition || !samePublication(transition.base, accepted))) {
          connect(installed.endpoint);
          return;
        }

        const Constructor = (window as Window & { CustomEvent: typeof CustomEvent }).CustomEvent;
        let resolve!: () => void;
        let reject!: (error: unknown) => void;
        const settled = new Promise<void>((accept, fail) => {
          resolve = accept;
          reject = fail;
        });
        const revisionEvent = new Constructor("hesperia:style-revision", {
          cancelable: true,
          detail: { plan: decoded.plan, resolve, reject },
        });

        if (window.dispatchEvent(revisionEvent)) requestReload(expected);
        else
          void settled.then(
            () => {
              if (transition && current(expected)) accepted = transition.candidate;
            },
            (error: unknown) => {
              if (transition) requestReload(expected);

              warn(error);
            },
          );

        return;
      }

      if ("kind" in decoded) {
        const offer = decoded;

        runOfferWithWarning(() => handleOffer(expected, offer));
      }
    };
    source.onerror = () => {
      if (!rootLive() || connection !== installed) return;

      disconnect(new RenderFault("compatible-connection", "Development connection was lost"));

      reconnectTimer = window.setTimeout(() => connect(installed.endpoint), 1000);
    };
  };
  const handleOffer = (
    expected: DevelopmentAuthorityAttemptV5,
    offer: DevelopmentAuthorityUpdateV5,
  ): void => {
    if (!current(expected) || offer.connection !== expected.connection.id) return;

    if (offer.kind === "resynchronize") {
      if (!samePublication(offer.current, accepted)) requestReload(expected);

      return;
    }

    if (!samePublication(offer.base, accepted)) {
      connect(expected.connection.endpoint);

      return;
    }

    if (!nextPublication(offer.base, offer.candidate)) {
      connect(expected.connection.endpoint);

      return;
    }

    requestReload(expected);
  };

  const application = await bootstrapApplicationCore(
    window,
    modules,
    { ...options, generatedAssets },
    (root) => {
      runtime = root;

      root.owner.signal.addEventListener(
        "abort",
        () => {
          closed = true;
          disconnect(root.owner.signal.reason);
        },
        { once: true },
      );
    },
  );

  return {
    application: {
      ...createDevelopmentDisposal(
        (reason) => {
          closed = true;
          disconnect(reason);
        },
        runtime!.owner,
        application,
      ),
      settled: () => application.settled(),
    },
    updates: { connect },
  };
}

/**
 * Bootstrap one actual application and install its development authority before
 * authored data-binding setup. Authority-only startup never admits compatible code.
 * This function requires the development package profile. The default profile
 * rejects the returned Promise.
 * @param window Window reserved for this application.
 * @param modules Deferred authored modules used by ordinary application startup.
 * @param development Initial authority from the exact served publication.
 * @param options Resolved mount and generated project settings.
 * @returns The mounted application and its root-bound transport handle.
 * @throws The original startup failure after partial-root disposal, or if called
 * through the default package profile.
 */
export async function bootstrapDevelopmentApplication<Runtime extends object>(
  window: Window,
  modules: ApplicationModules,
  development: BootstrapDevelopmentApplicationOptions<Runtime>,
  options: BootstrapApplicationOptions = {},
): Promise<DevelopmentApplication> {
  const decodedDevelopment = decodeDevelopmentRootInitializationV6<
    DevelopmentBootstrapCapabilities<Runtime>
  >(development, window.location.href);

  if (!decodedDevelopment)
    throw new RenderFault(
      "development-initialization",
      "The managed development initialization is malformed or unsupported",
    );

  development = decodedDevelopment;

  type Capabilities = CompatibleCapabilities<Runtime>;
  const initialFacts =
    development.kind === "compatible" ? decodeDevelopmentFacts(development.facts) : undefined;

  if (development.kind === "compatible" && !initialFacts)
    throw new RenderFault(
      "compatible-initial-facts",
      "Initial compatible facts are malformed or unsupported",
    );

  const generatedAssets = snapshotGeneratedAssets(options.generatedAssets);
  const EventSourceConstructor = (window as Window & { EventSource: typeof EventSource })
    .EventSource;
  const closeEventSource = EventSourceConstructor.prototype.close;
  const createConnectionIdentity = window.crypto.randomUUID.bind(window.crypto);
  const initialEventsURL = new URL(development.eventsURL, window.location.href);
  const coreOptions = { ...options, generatedAssets };
  const startup = prepareDevelopmentStartupRuntime(window, development);
  let startupModules!: ApplicationModules;
  let moduleUsePort!: DevelopmentModuleUsePort;
  let loaderPermit!: DevelopmentStartupOrLoaderPermit;
  const usedConnectionIds = new Set([startup.initialConnectionId]);
  let runtime: RuntimeRoot | undefined;
  let bridge: ApplicationUpdateBridge<Capabilities, UpdateDefinitions> | undefined;
  let controller: CompatibleController<Capabilities, UpdateDefinitions> | undefined;
  let controllerRetention: DevelopmentMemberRetention | undefined;
  let lifecycle: PrivateRouteLifecycle<Capabilities> | undefined;
  let connection: DevelopmentConnection | undefined;
  let attempt: DevelopmentAttempt | undefined;
  let reconnectTimer: number | undefined;
  let installedOffer: string | undefined;
  let startupLifecycle: DevelopmentRootStartupLifecycle | undefined;
  let startupBoundaryActive = false;
  let startupAdmissionOutcome: DevelopmentStartupCleanupAttempt | undefined;
  let startupDisconnectOutcome: DevelopmentStartupCleanupAttempt | undefined;
  const startupBoundaryFailures: unknown[] = [];
  let rootReady = false;
  let startupAttachPending = true;
  const pendingMessages: {
    readonly connection: DevelopmentConnection;
    readonly event: DevelopmentUpdateEvent;
  }[] = [];
  let accepted = Object.freeze({ ...development.publication });
  let closed = false;

  const rootLive = (): boolean =>
    runtime !== undefined &&
    !closed &&
    !runtime.owner.signal.aborted &&
    runtime.owner.isDispatchEligible();
  const current = (expected: DevelopmentAttempt): boolean =>
    rootLive() &&
    connection === expected.connection &&
    attempt === expected &&
    !expected.controller.signal.aborted &&
    samePublication(accepted, expected.publication);
  const warn = (error: unknown): void => runtime?.context.warn(describeDevelopmentFault(error));
  const supersede = (reason: unknown): void => {
    attempt?.controller.abort(reason);
    attempt = undefined;
  };
  const disconnect = (reason: unknown): void => {
    supersede(reason);

    if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);

    reconnectTimer = undefined;
    const previous = connection;

    connection = undefined;

    previous?.close();
  };
  const closeStartupBoundary = (reason: unknown): void => {
    if (!startupLifecycle || !startupBoundaryActive) return;

    if (!startupAdmissionOutcome) {
      try {
        closeDevelopmentRootAdmissions(startup.retention);
        startupAdmissionOutcome = { state: "returned" };
      } catch (cause) {
        startupAdmissionOutcome = { state: "threw", cause };
        startupBoundaryFailures.push(cause);
      }

      recordDevelopmentRootStartupAdmissionOutcome(
        startupLifecycle,
        closeDevelopmentRootAdmissions,
        startupAdmissionOutcome,
      );
    }

    if (!startupDisconnectOutcome) {
      try {
        disconnect(reason);
        startupDisconnectOutcome = { state: "returned" };
      } catch (cause) {
        startupDisconnectOutcome = { state: "threw", cause };
        startupBoundaryFailures.push(cause);
      }

      recordDevelopmentRootStartupDisconnectOutcome(
        startupLifecycle,
        disconnect,
        startupDisconnectOutcome,
      );
    }
  };
  const startupCoreOperation = Object.freeze({ kind: "managed-core-startup" });
  const startupLifecycleHandle = createDevelopmentRootStartupLifecycle(
    startup.retention,
    startupCoreOperation,
    closeDevelopmentRootAdmissions,
    disconnect,
    startup.control,
  );

  startupLifecycle = startupLifecycleHandle;
  startupBoundaryActive = true;
  const failBeforeCore = async (originalFailure: unknown): Promise<never> => {
    const failures: unknown[] = [originalFailure];

    try {
      recordDevelopmentRootStartupNeverEntered(
        startupLifecycleHandle,
        startupCoreOperation,
        originalFailure,
      );
    } catch (cause) {
      failures.push(cause);
    }

    closeStartupBoundary(originalFailure);
    startupBoundaryActive = false;

    try {
      observeDevelopmentRootStartupNeverEntered(
        startupLifecycleHandle,
        startupCoreOperation,
        startup.control,
      );
    } catch (cause) {
      failures.push(cause);
    }

    try {
      const ending = endDevelopmentControlSession(startup.control, originalFailure);

      failures.push(...ending.abortFailures);
      if (ending.pagehideOutcome.state === "threw") failures.push(ending.pagehideOutcome.cause);

      const settledPromise = nativeReflectApply<
        PromiseConstructor,
        [readonly Promise<DevelopmentDeliveryOutcome>[]],
        Promise<PromiseSettledResult<DevelopmentDeliveryOutcome>[]>
      >(nativePromiseAllSettled, nativePromiseConstructor, [ending.operations]);
      const settled = await settledPromise;

      for (const result of settled) {
        if (result.status === "rejected") failures.push(result.reason);
        else if (result.value.kind === "failed") failures.push(result.value.cause);
      }
    } catch (cause) {
      failures.push(cause);
    }

    try {
      finishDevelopmentRootStartupNeverEntered(
        startupLifecycleHandle,
        startupCoreOperation,
        startup.control,
      );
    } catch (cause) {
      failures.push(cause);
    }

    failures.push(...startupBoundaryFailures);

    if (failures.length > 1)
      throw new AggregateError(failures, "Development pre-core startup and cleanup failed", {
        cause: originalFailure,
      });

    throw originalFailure;
  };

  try {
    const binding = createDevelopmentStartupUseBinding(
      startup.retention,
      modules,
      development.initialAssetAttemptId,
      development.nativeImportSites,
    );

    moduleUsePort = createDevelopmentModuleUsePort(binding);
    loaderPermit = createDevelopmentStartupOrLoaderPermit(binding);
    startupModules = bindDevelopmentStartupLoaders(modules, moduleUsePort, loaderPermit);
  } catch (error) {
    await failBeforeCore(error);
  }

  const nextConnectionIdentity = (): string => {
    const id = createConnectionIdentity();

    if (!id || usedConnectionIds.has(id))
      throw new RenderFault(
        "development-connection",
        "The native Runtime reused a control connection identity",
      );

    usedConnectionIds.add(id);

    return id;
  };
  const requestReload = (expected: DevelopmentAttempt): void => {
    if (!current(expected)) return;

    navigationReservationFor(window)?.requestDevelopmentReload(() => current(expected));
  };

  const handleOffer = async (
    expected: DevelopmentAttempt,
    offer: Exclude<DevelopmentOfferV6, { readonly kind: "revoke" }>,
    plan?: DevelopmentStyleRevisionPlan,
  ): Promise<void> => {
    if (
      !current(expected) ||
      offer.root !== development.root ||
      offer.connection !== expected.connection.id
    )
      return;

    if (offer.kind === "resynchronize") {
      if (!samePublication(offer.current, accepted)) requestReload(expected);

      return;
    }

    if (!samePublication(offer.base, accepted)) {
      connect(expected.connection.endpoint);

      return;
    }

    if (!nextPublication(offer.base, offer.candidate)) {
      connect(expected.connection.endpoint);

      return;
    }

    if (offer.kind === "reload-only") {
      requestReload(expected);

      return;
    }

    if (development.kind !== "compatible" || !controller || !bridge || !plan || !generatedAssets) {
      requestReload(expected);

      return;
    }

    const base = controller.readBase();

    if (!base || !bridge.isCurrent(base)) return;

    const definitionsURL = generatedAssetURL(
      window.location.origin,
      generatedAssets,
      offer.definitionsAsset,
    );
    const transition: DevelopmentPublicationTransition = {
      root: development.root,
      offer: offer.offer,
      connection: offer.connection,
      base: offer.base,
      candidate: offer.candidate,
    };
    const candidateAttempt: DevelopmentAttempt = { ...expected, transition, offer };

    attempt = candidateAttempt;
    const candidate: Candidate<Capabilities, UpdateDefinitions> = {
      facts: offer.facts,
      publication: transition,
      ...(offer.confinement ? { confinement: offer.confinement } : {}),
      async loadDefinitions(
        capabilities,
        signal,
        moduleUsePort?: DevelopmentModuleUsePort,
        loaderPermit?: DevelopmentStartupOrLoaderPermit,
      ) {
        if (!moduleUsePort || !loaderPermit)
          throw new RenderFault(
            "compatible-use-port",
            "Candidate definitions require the original private use port",
          );

        const sites = offer.nativeImportSites.filter(
          (site) => site.siteId === offer.definitionsImportSiteId,
        );

        if (sites.length !== 1)
          throw new RenderFault(
            "compatible-definitions-site",
            "Candidate definitions lack one exact admitted native import site",
          );

        const definitionsSite = sites[0]!;
        let definitionsSiteURL: URL;

        try {
          definitionsSiteURL = new URL(definitionsSite.href, window.location.href);
        } catch {
          throw new RenderFault(
            "compatible-definitions-site",
            "Candidate definitions site has an invalid final URL",
          );
        }

        if (
          definitionsSiteURL.href !== definitionsURL.href ||
          definitionsSiteURL.origin !== definitionsURL.origin ||
          definitionsSite.assetAttemptId !== offer.offer
        )
          throw new RenderFault(
            "compatible-definitions-site",
            "Candidate definitions site differs from its exact served asset origin",
          );

        const ticket = moduleUsePort.reserve(loaderPermit, definitionsSite.siteId);
        let original: Promise<unknown>;

        try {
          original = importDevelopmentDefinitions(definitionsURL);
        } catch (cause) {
          try {
            moduleUsePort.threw(ticket, cause);
          } catch {
            // The original native import failure remains the public result.
          }

          throw cause;
        }

        try {
          moduleUsePort.observe(ticket, original);
        } catch {
          // Runtime records admission/observation debt without replacing the native Promise.
        }

        const loaded: unknown = await original;

        if (!current(candidateAttempt) || signal.aborted)
          throw (
            signal.reason ??
            new RenderFault("compatible-base", "Definitions preparation was revoked")
          );

        if (
          typeof loaded !== "object" ||
          loaded === null ||
          !("createDefinitions" in loaded) ||
          typeof loaded.createDefinitions !== "function"
        )
          throw new RenderFault(
            "compatible-definitions",
            "The emitted definitions factory is missing",
          );

        const actualFactory = loaded.createDefinitions;

        return invokeDevelopmentDefinitionsFactory<UpdateDefinitions>(
          moduleUsePort,
          loaded,
          actualFactory,
          [capabilities, development.runtimeEntry, moduleUsePort],
        );
      },
      async prepareStyles(
        capabilities,
        styleBase,
        signal,
        developmentAttempt?: DevelopmentAttemptRetention,
      ) {
        if (!capabilities.styles)
          throw new RenderFault("compatible-styles", "The original root has no stylesheet runtime");

        const next = compileDevelopmentStyleRevisionPlan(plan, definitionsURL);
        const required = offer.facts.requiredCss.map((id) => {
          const asset = next.assets.find((item) => item.id === id);

          if (!asset)
            throw new RenderFault(
              "compatible-styles",
              "Required CSS is absent from the captured candidate plan",
            );

          return asset.id;
        });
        const prepared = await capabilities.styles.prepareRevision(
          next,
          window.document.head,
          signal,
          required,
          developmentAttempt ? { kind: "attempt", attempt: developmentAttempt } : undefined,
        );

        return {
          baseToken: styleBase.token,
          baseRevision: styleBase.revision,
          candidateRevision: offer.facts.revision,
          rootGeneration: styleBase.generation,
          prepareCommit: () => prepared.prepareCommit(),
          release: () => prepared.release(),
        };
      },
    };

    if (
      !controllerRetention ||
      !bindDevelopmentCandidateNativeSites(
        startup.retention,
        candidate,
        development.root,
        offer.offer,
        offer.base,
        offer.candidate,
        offer.nativeImportSites,
      )
    ) {
      requestReload(candidateAttempt);

      return;
    }

    const recordWillNotInstall = (): void => {
      recordDevelopmentOfferResult(
        startup.retention,
        offer.offer,
        offer.base,
        offer.candidate,
        "will-not-install",
        accepted,
      );
    };
    let prepared: UpdatePreparation;

    try {
      prepared = await controller.prepareUpdate(base, candidate, expected.controller.signal);
    } catch (error) {
      recordWillNotInstall();
      throw error;
    }

    if (!current(candidateAttempt) || !bridge.isCurrent(base)) {
      if (prepared.kind === "prepared") {
        prepared.update.revoke();

        const staleReceipt = await prepared.update.terminalPromise;

        if (staleReceipt.outcome === "rejected") recordWillNotInstall();
      } else {
        recordWillNotInstall();
      }

      return;
    }

    if (prepared.kind === "reload-required") {
      recordWillNotInstall();
      requestReload(candidateAttempt);

      return;
    }

    const previousInstalledOffer = installedOffer;

    prepared.update.commit();

    if (
      installedOffer === offer.offer &&
      previousInstalledOffer &&
      previousInstalledOffer !== offer.offer
    )
      closeDevelopmentMembership(controllerRetention, previousInstalledOffer);

    const receipt = await prepared.update.terminalPromise;

    if (receipt.outcome !== "applied") recordWillNotInstall();

    if (rootLive() && connection === candidateAttempt.connection)
      warn(
        JSON.stringify({
          type: "compatible-update",
          ...receipt,
          ...(receipt.outcome === "applied"
            ? { postCommitFaults: receipt.postCommitFaults.map(describeDevelopmentFault) }
            : {
                reason: describeDevelopmentFault(receipt.reason),
                cleanupErrors: receipt.cleanupErrors.map(describeDevelopmentFault),
              }),
        }),
      );
  };

  const startOffer = (
    expected: DevelopmentAttempt,
    offer: Exclude<DevelopmentOfferV6, { readonly kind: "revoke" }>,
    plan?: DevelopmentStyleRevisionPlan,
  ): void => {
    const originalOperation = handleOffer(expected, offer, plan);

    try {
      if (offer.kind === "candidate") {
        const disposition = readDevelopmentOfferOperationDisposition(
          startup.retention,
          offer.offer,
          offer.base,
          offer.candidate,
        );

        if (disposition === "retained" || disposition === "closed") {
          const currentAttempt = attempt;
          const currentOffer = currentAttempt?.offer;

          if (
            currentAttempt &&
            currentOffer &&
            currentAttempt.connection === expected.connection &&
            currentOffer.root === offer.root &&
            currentOffer.connection === offer.connection &&
            currentOffer.offer === offer.offer &&
            samePublication(currentOffer.base, offer.base) &&
            samePublication(currentOffer.candidate, offer.candidate)
          )
            observeDevelopmentOfferOperation(
              startup.retention,
              offer.offer,
              offer.base,
              offer.candidate,
              currentAttempt.controller,
              originalOperation,
            );
        }
      }
    } catch (error) {
      warn(error);
    } finally {
      void originalOperation.catch(warn);
    }
  };

  const processDevelopmentEvent = (
    installed: DevelopmentConnection,
    decoded: DevelopmentUpdateEvent,
  ): void => {
    if (!rootReady || !rootLive() || connection !== installed || !installed.registered) return;

    if (decoded === "reload") {
      connect(installed.endpoint);

      return;
    }

    const offer =
      "kind" in decoded
        ? decoded
        : decoded.type === "style-revision"
          ? decoded.hotUpdate
          : undefined;

    if (offer && (offer.root !== development.root || offer.connection !== installed.id)) return;

    if (offer?.kind === "resynchronize" && samePublication(offer.current, accepted)) return;

    if (offer?.kind === "revoke") {
      const currentOffer = attempt?.offer;
      const actualCurrentController =
        attempt &&
        currentOffer &&
        attempt.connection === installed &&
        currentOffer.root === offer.root &&
        currentOffer.connection === offer.connection &&
        currentOffer.offer === offer.offer &&
        samePublication(currentOffer.base, offer.base) &&
        samePublication(currentOffer.candidate, offer.candidate)
          ? attempt.controller
          : undefined;

      revokeDevelopmentOffer(
        startup.retention,
        offer.offer,
        offer.base,
        offer.candidate,
        offer.fence,
        new RenderFault("compatible-attempt", "A newer development event was received"),
        actualCurrentController,
      );

      return;
    }

    if (offer?.kind === "candidate") {
      const disposition = readDevelopmentOfferOperationDisposition(
        startup.retention,
        offer.offer,
        offer.base,
        offer.candidate,
      );

      switch (disposition) {
        case "absent":
          break;
        case "retained":
        case "closed":
        case "conflict":
          return;
      }
    }

    supersede(new RenderFault("compatible-attempt", "A newer development event was received"));

    const expected: DevelopmentAttempt = {
      connection: installed,
      publication: accepted,
      controller: new AbortController(),
    };

    attempt = expected;

    if ("type" in decoded && decoded.type === "source-removal") {
      const Constructor = (window as Window & { CustomEvent: typeof CustomEvent }).CustomEvent;

      window.dispatchEvent(new Constructor("hesperia:dev-source-removal", { detail: decoded }));

      return;
    }

    if ("type" in decoded && decoded.type === "style-revision") {
      if (offer) {
        startOffer(expected, offer, decoded.plan);
      } else {
        const Constructor = (window as Window & { CustomEvent: typeof CustomEvent }).CustomEvent;
        let resolve!: () => void;
        let reject!: (error: unknown) => void;
        const settled = new Promise<void>((accept, fail) => {
          resolve = accept;
          reject = fail;
        });
        const event = new Constructor("hesperia:style-revision", {
          cancelable: true,
          detail: { plan: decoded.plan, resolve, reject },
        });

        if (window.dispatchEvent(event)) requestReload(expected);
        else void settled.catch(warn);
      }

      return;
    }

    if (offer) startOffer(expected, offer);
  };
  const flushPendingMessages = (): void => {
    if (!rootReady) return;

    for (const pending of pendingMessages.splice(0))
      if (pending.connection === connection)
        processDevelopmentEvent(pending.connection, pending.event);
  };
  const attachConnection = (installed: DevelopmentConnection): void => {
    installed.source.onmessage = (event) => {
      if (closed || connection !== installed) return;

      let decoded: DevelopmentUpdateEvent | undefined;

      try {
        decoded = decodeDevelopmentEventText(event.data);
      } catch (error) {
        warn(error);

        return;
      }

      if (decoded === undefined) return;

      const offered =
        decoded === "reload"
          ? undefined
          : "kind" in decoded
            ? decoded
            : decoded.type === "style-revision"
              ? decoded.hotUpdate
              : undefined;

      if (!installed.registered) {
        if (
          offered?.kind !== "resynchronize" ||
          !admitDevelopmentControlTransport(installed.controlTransport, offered)
        )
          return;

        installed.registered = true;
      }

      if (!rootReady) {
        pendingMessages.push({ connection: installed, event: decoded });

        return;
      }

      processDevelopmentEvent(installed, decoded);
    };
    installed.source.onerror = () => {
      if (closed || connection !== installed) return;

      disconnect(new RenderFault("compatible-connection", "Development connection was lost"));

      reconnectTimer = window.setTimeout(() => connect(installed.endpoint), 1000);
    };
  };
  const connect = (eventsURL: URL): void => {
    if (closed) return;

    const requested = new URL(eventsURL.href, window.location.href);

    if (startupAttachPending && requested.href === initialEventsURL.href) {
      startupAttachPending = false;
      rootReady = true;
      flushPendingMessages();

      return;
    }

    disconnect(new RenderFault("compatible-connection", "Development connection was replaced"));

    const installed = openDevelopmentConnection(
      window,
      startup.control,
      requested,
      nextConnectionIdentity(),
      EventSourceConstructor,
      closeEventSource,
      false,
    );

    connection = installed;
    attachConnection(installed);
  };

  try {
    connection = openDevelopmentConnection(
      window,
      startup.control,
      initialEventsURL,
      startup.initialConnectionId,
      EventSourceConstructor,
      closeEventSource,
      true,
      { lifecycle: startupLifecycleHandle, active: () => startupBoundaryActive },
    );
    attachConnection(connection);
  } catch (error) {
    await failBeforeCore(error);
  }

  let application: MountedApplication;

  try {
    recordDevelopmentRootStartupCoreEntered(startupLifecycleHandle, startupCoreOperation);
  } catch (error) {
    await failBeforeCore(error);
  }

  const corePromise = bootstrapApplicationCore<Capabilities>(
    window,
    startupModules,
    coreOptions,
    (root) => {
      runtime = root;
      registerDevelopmentReceiver(startup.retention, root.owner, "owner", {
        kind: "initial",
        installedPublication: development.publication,
        assetAttemptId: development.initialAssetAttemptId,
      });

      root.owner.signal.addEventListener(
        "abort",
        () => {
          closed = true;
          lifecycle = undefined;

          if (startupBoundaryActive) closeStartupBoundary(root.owner.signal.reason);
          else {
            closeDevelopmentRootAdmissions(startup.retention);
            disconnect(root.owner.signal.reason);
          }
        },
        { once: true },
      );

      if (development.kind !== "compatible") return;

      const facts = initialFacts;

      if (!facts)
        throw new RenderFault(
          "compatible-initial-facts",
          "Initial compatible facts are unavailable",
        );

      const installedAssets = rootGeneratedAssets(root.owner);
      const installedPolicy = projectPolicyFor(root.owner);
      const evidence = facts.projectPolicy;
      const retainedAssets =
        evidence.kind === "resolved"
          ? readResolvedGeneratedAssets(evidence.generatedAssets)
          : undefined;
      const retainedPolicy = evidence.kind === "resolved" ? evidence.policy : undefined;

      if (
        !installedAssets ||
        !retainedAssets ||
        !sameGeneratedAssets(installedAssets, retainedAssets) ||
        !retainedPolicy ||
        retainedPolicy.allowUnsafeEmbed !== installedPolicy.allowUnsafeEmbed ||
        retainedPolicy.channelDefaults.sendTimeoutMs !==
          installedPolicy.channelDefaults.sendTimeoutMs ||
        retainedPolicy.channelDefaults.maxPendingSends !==
          installedPolicy.channelDefaults.maxPendingSends
      )
        throw new RenderFault(
          "compatible-project-policy",
          "The initial compatible facts do not match the actual root deployment binding",
        );

      const physical = createCompatibleRootBridge(
        root.owner,
        facts.revision,
        development.capabilities.runtime,
        development.capabilities.styles,
      );

      bridge = {
        ...physical,
        readRouteLifecycle: () => lifecycle,
        preparePublicationCommit(base, transition) {
          const captured = attempt;

          if (
            !captured ||
            !current(captured) ||
            captured.transition !== transition ||
            !physical.isCurrent(base) ||
            transition.connection !== captured.connection.id ||
            !samePublication(transition.base, accepted) ||
            !nextPublication(transition.base, transition.candidate)
          )
            return {
              ready: false,
              fault: new RenderFault("compatible-publication", "Publication authority is stale"),
            };

          const next = Object.freeze({ ...transition.candidate });
          let committed = false;

          return {
            ready: true,
            commit() {
              if (committed) return;

              committed = true;
              accepted = next;
              installedOffer = transition.offer;
            },
          };
        },
      };
      controller = createCompatibleController(bridge, facts, {
        root: startup.retention,
        initialMembership: {
          kind: "initial",
          installedPublication: development.publication,
          assetAttemptId: development.initialAssetAttemptId,
        },
      });
      controllerRetention = readDevelopmentMemberRetention(startup.retention, controller);

      if (!controllerRetention)
        throw new RenderFault(
          "compatible-controller",
          "The actual compatible controller was not retained",
        );

      root.owner.onCleanup(() => controller?.close?.(root.owner.signal.reason));
      let bound = false;

      return (routes) => {
        if (bound || !rootLive())
          throw new RenderFault(
            "compatible-root",
            "The route lifecycle can bind only once to its live root",
          );

        bound = true;
        lifecycle = routes;
      };
    },
    development.kind === "compatible" && initialFacts
      ? {
          facts: initialFacts,
          runtimeEntry: development.runtimeEntry,
          readRoot: () => bridge?.readBase(),
          isRootCurrent: (base) => bridge?.isCurrent(base) ?? false,
        }
      : undefined,
    {
      moduleUsePort,
      startupPermit: loaderPermit,
      retentionRoot: startup.retention,
      initialAssetAttemptId: development.initialAssetAttemptId,
      startupLifecycle: startupLifecycleHandle,
    },
  );

  bindDevelopmentRootStartupLifecyclePromise(startupLifecycleHandle, corePromise);

  try {
    application = await corePromise;
  } catch (error) {
    closeStartupBoundary(error);
    startupBoundaryActive = false;

    try {
      observeDevelopmentRootLifecycle(startup.retention, startupLifecycleHandle, corePromise, null);
    } catch (cause) {
      recordDevelopmentRootDisposalStartFailure(
        startup.retention,
        startupLifecycleHandle,
        corePromise,
        cause,
      );
    }

    if (startupBoundaryFailures.length)
      throw new AggregateError(
        [error, ...startupBoundaryFailures],
        "Development startup and root closure failed",
        { cause: error },
      );

    throw error;
  }

  recordDevelopmentRootStartupSucceeded(startupLifecycleHandle, corePromise);
  startupBoundaryActive = false;

  recordDevelopmentRootMounted(
    startup.retention,
    development.publication,
    development.initialAssetAttemptId,
  );
  rootReady = true;
  flushPendingMessages();

  return {
    application: {
      ...createDevelopmentDisposal(
        (reason) => {
          closed = true;
          disconnect(reason);
        },
        runtime!.owner,
        application,
        {
          retention: startup.retention,
          installedPublication: () => accepted,
        },
      ),
      settled: () => application.settled(),
    },
    updates: { connect },
  };
}

/**
 * Start a generated browser application. History tracking precedes every authored
 * module. The shell stays hidden and its effects wait for its installed-head CSS
 * before initial routing begins. Rejection disposes any partially built component
 * tree and releases the history lease.
 */
export async function bootstrapApplication(
  window: Window,
  modules: ApplicationModules,
  options: BootstrapApplicationOptions = {},
): Promise<MountedApplication> {
  return bootstrapApplicationCore(window, modules, options);
}

async function bootstrapApplicationCore<Capabilities extends object = object>(
  window: Window,
  modules: ApplicationModules,
  options: BootstrapApplicationOptions,
  initializeRoot?: InitializeDevelopmentRoot<Capabilities>,
  routeUpdate?: {
    readonly facts: CompiledUpdateFacts;
    readonly runtimeEntry: RetainedRuntimeEntry;
    readonly readRoot: () => Base<Capabilities> | undefined;
    readonly isRootCurrent: (base: Base<Capabilities>) => boolean;
  },
  startupUse?: {
    readonly moduleUsePort: DevelopmentModuleUsePort;
    readonly startupPermit: DevelopmentStartupOrLoaderPermit;
    readonly retentionRoot?: DevelopmentRetentionRoot;
    readonly initialAssetAttemptId?: string;
    readonly startupLifecycle: DevelopmentRootStartupLifecycle;
  },
): Promise<MountedApplication> {
  let generatedAssets: ResolvedGeneratedAssets | undefined;
  let navigationReservation: ReturnType<typeof reserveNavigation> | undefined;
  let history: ReturnType<typeof installHistoryTracking> | undefined;
  let runtime: ReturnType<typeof createRuntimeRoot> | undefined;
  let router: ReturnType<typeof createFilesystemRouter> | undefined;

  const createStartupResource = <T extends object>(
    kind: DevelopmentStartupResourceKind,
    create: () => T,
  ): T => {
    try {
      const resource = create();

      if (startupUse)
        recordDevelopmentRootStartupResourceCreated(startupUse.startupLifecycle, kind, resource);

      return resource;
    } catch (cause) {
      if (startupUse)
        recordDevelopmentRootStartupResourceCreationFailure(
          startupUse.startupLifecycle,
          kind,
          cause,
        );

      throw cause;
    }
  };

  try {
    generatedAssets = snapshotGeneratedAssets(options.generatedAssets);
    const activeNavigationReservation = createStartupResource("navigation", () =>
      reserveNavigation(window, options.mountPath, options.publicFiles),
    );

    navigationReservation = activeNavigationReservation;
    history = createStartupResource("history", () => installHistoryTracking(window));

    activeNavigationReservation.setHistoryTracker(history);

    const prepareModule =
      generatedAssets && options.modulePreloads && !initializeRoot
        ? browserModulePreparer(window, generatedAssets, options.modulePreloads)
        : undefined;

    prepareModule?.("configuration");
    const configuration = resolveAppConfiguration(await modules.configuration());

    prepareModule?.("shell");
    prepareModule?.("routes");
    const [shell, table] = await Promise.all([modules.shell(), modules.routes()]);

    try {
      runtime = createRuntimeRoot(window.document);

      if (startupUse)
        recordDevelopmentRootStartupOwnerCreated(startupUse.startupLifecycle, runtime.owner);
    } catch (cause) {
      if (startupUse)
        recordDevelopmentRootStartupOwnerCreationFailure(startupUse.startupLifecycle, cause);

      throw cause;
    }

    if (generatedAssets) installRootGeneratedAssets(runtime.owner, generatedAssets);

    installRootProjectPolicy(
      runtime.owner,
      shell as Component<unknown>,
      projectPolicyForDefinition(shell, options.channelDefaults),
    );

    const bindRoutes = initializeRoot?.(runtime);

    await bootstrapDataBindingRoot(
      runtime.owner,
      configuration.dataBinding,
      "async",
      configuration.staticCache,
    );

    const outlet = window.document.createDocumentFragment();
    const host = createRouteHost(runtime, outlet);
    const tree = prepareTree(runtime.owner, () => {
      const output = instantiateComponent(
        runtime!.owner,
        prepareComponent(shell, { children: outlet }),
      ).output;

      if (output instanceof Promise) {
        void output.catch(() => undefined);

        throw new RenderFault("document-shell", "The root HTML shell must render synchronously");
      }

      return output;
    });

    const styleBinding = internalStyleBindingFor(shell);

    if (styleBinding) {
      await installStyledDocument(tree, window.document, styleBinding.runtime, {
        entryId: styleBinding.entryId,
      });
    } else tree.install(window.document);

    const routeUse = startupUse
      ? (() => {
          const retentionRoot = startupUse.retentionRoot;
          const assetAttemptId = startupUse.initialAssetAttemptId;
          const member = retentionRoot
            ? readDevelopmentMemberRetention(retentionRoot, runtime!.owner)
            : undefined;

          if (!retentionRoot || !assetAttemptId || !member)
            throw new RenderFault(
              "development-route-use",
              "The initial router lacks its exact retained Owner source",
            );

          return {
            port: startupUse.moduleUsePort,
            permit: startupUse.startupPermit,
            retention: { root: retentionRoot, member, assetAttemptId },
          };
        })()
      : undefined;

    router = createStartupResource("router", () =>
      createFilesystemRouter(
        window,
        runtime!,
        host,
        table,
        configuration,
        styleBinding?.runtime,
        activeNavigationReservation.mountPath,
        { prepareModule },
        routeUse,
      ),
    );

    activeNavigationReservation.attachRouter(
      router,
      {
        settled: () => runtime!.context.scheduler.settled(),
      },
      runtime.owner,
    );

    if (bindRoutes && routeUpdate)
      bindRoutes(
        createFilesystemRouteLifecycle(
          runtime,
          router,
          host,
          routeUpdate.facts,
          routeUpdate.runtimeEntry,
          routeUpdate.readRoot,
          routeUpdate.isRootCurrent,
        ),
      );

    const initialNavigation = router.navigate(window.location.href, { history: "replace" });

    await activeNavigationReservation.beginInitialNavigation(initialNavigation);

    router.installHistoryNavigation(activeNavigationReservation.mountPath, (event) =>
      activeNavigationReservation.isDocumentHandoff(event),
    );

    activeNavigationReservation.historyAdapterInstalled();

    router.listenToLinks(activeNavigationReservation.mountPath, (url) => {
      if (!activeNavigationReservation.isPublicFile(url)) return false;

      const result = activeNavigationReservation.facade.navigate(url);

      void result.finished.catch(() => undefined);

      return true;
    });

    const mountedRuntime = runtime;
    const mountedRouter = router;
    const closeRoutes = bindApplicationRoutes(
      mountedRuntime.owner,
      activeNavigationReservation,
      mountedRouter,
      () => history?.release(),
    );
    let disposal: Promise<void> | undefined;
    let synchronousReporterFailure: unknown;
    let synchronousReporterFailed = false;
    let synchronousDisposalFailures: unknown[] = [];
    const beginDisposal = (
      reason: unknown,
      mode: "join" | "sync",
    ): { readonly first: boolean; readonly promise: Promise<void> } => {
      if (disposal) return { first: false, promise: disposal };

      let resolve!: () => void;
      let reject!: (error: unknown) => void;

      disposal = new Promise<void>((accept, fail) => {
        resolve = accept;
        reject = fail;
      });
      registerOwnerDisposalPromiseAlias(mountedRuntime.owner, disposal);
      if (mode === "sync") void disposal.catch(() => undefined);

      const ownerRetirements: Promise<void>[] = [];
      const synchronousFailures: unknown[] = [];

      synchronousDisposalFailures = synchronousFailures;

      closeRoutes(reason, synchronousFailures);

      if (mode === "sync") {
        try {
          mountedRuntime.owner.disposeSync(reason);
        } catch (error) {
          synchronousReporterFailure = error;
          synchronousReporterFailed = true;
        }
      }

      try {
        ownerRetirements.push(mountedRuntime.owner.dispose(reason));
      } catch (error) {
        synchronousFailures.push(error);
      }

      try {
        history?.release();
      } catch (error) {
        synchronousFailures.push(error);
      }

      void Promise.allSettled(ownerRetirements).then((results) => {
        const failures: unknown[] = [];

        for (const result of results)
          if (result.status === "rejected") {
            const reason = result.reason;

            if (reason instanceof AggregateError && reason.message === "Component cleanup failed")
              failures.push(...reason.errors);
            else failures.push(reason);
          }

        failures.push(...synchronousFailures);

        if (failures.length) reject(new AggregateError(failures, "Application disposal failed"));
        else resolve();
      }, reject);

      return { first: true, promise: disposal };
    };

    const mounted: MountedApplication = {
      dispose(reason) {
        return beginDisposal(reason, "join").promise;
      },

      disposeSync(reason) {
        const result = beginDisposal(reason, "sync");

        if (!result.first) return;

        const failures = [...synchronousDisposalFailures];

        if (synchronousReporterFailed) failures.unshift(synchronousReporterFailure);

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(failures, "Application synchronous disposal failed");
      },

      settled: () => mountedRuntime.context.scheduler.settled(),
    };

    if (initializeRoot) developmentRouteClosers.set(mounted, closeRoutes);

    return mounted;
  } catch (error) {
    if (startupUse) recordDevelopmentRootStartupFailure(startupUse.startupLifecycle, error);

    const failures: unknown[] = [];

    if (navigationReservation) {
      let outcome: DevelopmentStartupCleanupAttempt;

      try {
        navigationReservation.release(error);
        outcome = { state: "returned" };
      } catch (failure) {
        outcome = { state: "threw", cause: failure };
        failures.push(failure);
      }

      if (startupUse)
        recordDevelopmentRootStartupResourceRelease(
          startupUse.startupLifecycle,
          "navigation",
          navigationReservation,
          outcome,
        );
    }

    if (router) {
      let outcome: DevelopmentStartupCleanupAttempt;

      try {
        router.dispose(error);
        outcome = { state: "returned" };
      } catch (failure) {
        outcome = { state: "threw", cause: failure };
        failures.push(failure);
      }

      if (startupUse)
        recordDevelopmentRootStartupResourceRelease(
          startupUse.startupLifecycle,
          "router",
          router,
          outcome,
        );
    }

    if (runtime) {
      let synchronousDisposal: DevelopmentStartupCleanupAttempt;

      try {
        runtime.owner.disposeSync(error);
        synchronousDisposal = { state: "returned" };
      } catch (failure) {
        synchronousDisposal = { state: "threw", cause: failure };
        failures.push(failure);
      }

      if (startupUse)
        recordDevelopmentRootStartupOwnerSyncDisposal(
          startupUse.startupLifecycle,
          runtime.owner,
          synchronousDisposal,
        );

      let actualOwnerJoin: Promise<void> | undefined;

      try {
        actualOwnerJoin = runtime.owner.dispose(error);

        if (startupUse)
          recordDevelopmentRootStartupOwnerJoin(
            startupUse.startupLifecycle,
            runtime.owner,
            actualOwnerJoin,
          );
      } catch (failure) {
        let disposition: DevelopmentOwnerCleanupDisposition | undefined;

        try {
          disposition = readOwnerCleanupDisposition(runtime.owner);
        } catch {
          disposition = undefined;
        }

        if (startupUse)
          recordDevelopmentRootStartupOwnerNoJoin(
            startupUse.startupLifecycle,
            runtime.owner,
            failure,
            disposition,
          );

        if (failure instanceof AggregateError && failure.message === "Component cleanup failed")
          failures.push(...failure.errors);
        else failures.push(failure);
      }

      if (actualOwnerJoin) {
        let outcome:
          | { readonly state: "fulfilled" }
          | { readonly state: "rejected"; readonly cause: unknown };

        try {
          await actualOwnerJoin;
          outcome = { state: "fulfilled" };
        } catch (failure) {
          outcome = { state: "rejected", cause: failure };

          if (failure instanceof AggregateError && failure.message === "Component cleanup failed")
            failures.push(...failure.errors);
          else failures.push(failure);
        }

        let disposition: DevelopmentOwnerCleanupDisposition | undefined;

        try {
          disposition = readOwnerCleanupDisposition(runtime.owner);
        } catch {
          disposition = undefined;
        }

        if (startupUse)
          recordDevelopmentRootStartupOwnerJoinSettlement(
            startupUse.startupLifecycle,
            runtime.owner,
            actualOwnerJoin,
            outcome,
            disposition,
          );
      }
    }

    if (history) {
      let outcome: DevelopmentStartupCleanupAttempt;

      try {
        history.release();
        outcome = { state: "returned" };
      } catch (failure) {
        outcome = { state: "threw", cause: failure };
        failures.push(failure);
      }

      if (startupUse)
        recordDevelopmentRootStartupResourceRelease(
          startupUse.startupLifecycle,
          "history",
          history,
          outcome,
        );
    }

    if (failures.length)
      throw new AggregateError([error, ...failures], "Application startup and cleanup failed", {
        cause: error,
      });

    throw error;
  }
}

function browserModulePreparer(
  window: Window,
  deployment: ResolvedGeneratedAssets,
  imports: Readonly<Record<string, readonly string[]>>,
): (key: string) => void {
  const root =
    deployment.root.kind === "url"
      ? deployment.root.href
      : new URL(deployment.root.pathname, window.location.origin).href;
  const prepared = new Set<string>();

  return (key) => {
    if (!Object.hasOwn(imports, key)) return;
    const head = window.document.head;

    if (!head) return;

    for (const path of imports[key]!) {
      if (prepared.has(path)) continue;
      prepared.add(path);

      const link = window.document.createElement("link");

      link.rel = "modulepreload";
      link.crossOrigin = deployment.moduleCredentials;
      link.href = root + path.slice(1);
      head.append(link);
    }
  };
}
