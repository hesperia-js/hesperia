import { readResolvedGeneratedAssets, type ResolvedGeneratedAssets } from "./generated-assets.ts";
import { resolveAppConfiguration } from "../application.ts";
import { installHistoryTracking } from "../routing/history.ts";
import { createRouteHost } from "../routing/route-host.ts";
import { createFilesystemRouter } from "../routing/filesystem.ts";
import type { RouteTable } from "../routing/route-table.ts";
import { instantiateComponent, prepareComponent, type Component } from "./components.ts";
import {
  createRuntimeRoot,
  installStyledDocument,
  prepareTree,
  type MountedApplication,
  type Rendered,
} from "./dom.ts";
import {
  disposeOwnerWithAdmissionClose,
  registerOwnerDisposalPromiseAlias,
  RenderFault,
} from "./owner.ts";
import { bootstrapDataBindingRoot } from "../data/environment.ts";
import {
  installRootProjectPolicy,
  projectPolicyForDefinition,
  type ChannelProjectDefaults,
} from "./project-policy.ts";
import { internalStyleBindingFor } from "./style.ts";
import { reserveNavigation, reserveNavigationRelease } from "../routing/navigation-api.ts";
import { reserveRouterDisposal } from "../routing/navigation.ts";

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
  /** @internal The immutable binding carried by the hosting startup wrapper. */
  readonly generatedAssets?: ResolvedGeneratedAssets;
  /** @internal Verified paths for required imports in the captured browser build. */
  readonly modulePreloads?: Readonly<Record<string, readonly string[]>>;
  /** @internal Generated project fallbacks, checked against the compiled shell. */
  readonly channelDefaults?: ChannelProjectDefaults;
  /** Mounted route prefix used by the Navigation facade. Defaults to `/`. */
  readonly mountPath?: string;
  /** @internal Exact app-relative public-file paths captured by Tooling. */
  readonly publicFiles?: readonly string[];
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
  const generatedAssets = readResolvedGeneratedAssets(options.generatedAssets);

  if (options.generatedAssets !== undefined && !generatedAssets)
    throw new RenderFault(
      "generated-assets",
      "The browser startup received an invalid asset binding",
    );

  const prepareModule =
    generatedAssets && options.modulePreloads
      ? browserModulePreparer(window, generatedAssets, options.modulePreloads)
      : undefined;
  const navigationReservation = reserveNavigation(window, options.mountPath, options.publicFiles);
  let history: ReturnType<typeof installHistoryTracking> | undefined;
  let runtime: ReturnType<typeof createRuntimeRoot> | undefined;
  let router: ReturnType<typeof createFilesystemRouter> | undefined;

  try {
    history = installHistoryTracking(window);

    navigationReservation.setHistoryTracker(history);

    prepareModule?.("configuration");

    const configuration = resolveAppConfiguration(await modules.configuration());

    prepareModule?.("shell");
    prepareModule?.("routes");

    const [shell, table] = await Promise.all([modules.shell(), modules.routes()]);

    runtime = createRuntimeRoot(window.document);

    installRootProjectPolicy(
      runtime.owner,
      shell as Component<unknown>,
      projectPolicyForDefinition(shell, options.channelDefaults),
    );

    await bootstrapDataBindingRoot(runtime.owner, configuration.dataBinding, "async");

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

    router = createFilesystemRouter(
      window,
      runtime,
      host,
      table,
      configuration,
      styleBinding?.runtime,
      navigationReservation.mountPath,
      prepareModule,
    );

    navigationReservation.attachRouter(
      router,
      {
        settled: () => runtime!.context.scheduler.settled(),
      },
      runtime.owner,
    );

    const initialNavigation = router.navigate(window.location.href, { history: "replace" });

    await navigationReservation.beginInitialNavigation(initialNavigation);

    router.installHistoryNavigation(navigationReservation.mountPath, (event) =>
      navigationReservation.isDocumentHandoff(event),
    );

    navigationReservation.historyAdapterInstalled();

    router.listenToLinks(navigationReservation.mountPath, (url) => {
      if (!navigationReservation.isPublicFile(url)) return false;

      const result = navigationReservation.facade.navigate(url);

      void result.finished.catch(() => undefined);

      return true;
    });

    const mountedRuntime = runtime;
    const mountedRouter = router;
    let disposal: Promise<void> | undefined;
    let synchronousFailures: unknown[] = [];
    let reporterFailure: { readonly cause: unknown } | undefined;

    const beginDisposal = (reason: unknown, mode: "join" | "sync"): Promise<void> => {
      if (disposal) return disposal;

      let resolve!: () => void;
      let reject!: (cause: unknown) => void;

      disposal = new Promise<void>((accept, fail) => {
        resolve = accept;
        reject = fail;
      });
      registerOwnerDisposalPromiseAlias(mountedRuntime.owner, disposal);

      if (mode === "sync") void disposal.catch(() => undefined);

      let ownerRetirement: Promise<void> | undefined;

      try {
        ownerRetirement = disposeOwnerWithAdmissionClose(mountedRuntime.owner, mode, reason, () => {
          const finishNavigation = reserveNavigationRelease(navigationReservation, reason);
          const finishRouter = reserveRouterDisposal(mountedRouter, reason);

          return () => {
            for (const release of [finishNavigation, finishRouter]) {
              try {
                release();
              } catch (cause) {
                synchronousFailures.push(cause);
              }
            }
          };
        });
      } catch (cause) {
        if (mode === "sync") {
          reporterFailure = { cause };

          try {
            ownerRetirement = mountedRuntime.owner.dispose(reason);
          } catch (failure) {
            synchronousFailures.push(failure);
          }
        } else {
          synchronousFailures.push(cause);
        }
      }

      for (const release of [() => history?.release()]) {
        try {
          release();
        } catch (cause) {
          synchronousFailures.push(cause);
        }
      }

      void Promise.allSettled(ownerRetirement ? [ownerRetirement] : []).then((outcomes) => {
        const failures = outcomes.flatMap((outcome) => {
          if (outcome.status === "fulfilled") return [];

          const cause: unknown = outcome.reason;

          return cause instanceof AggregateError && cause.message === "Component cleanup failed"
            ? [...cause.errors]
            : [cause];
        });

        failures.push(...synchronousFailures);

        if (failures.length) reject(new AggregateError(failures, "Application disposal failed"));
        else resolve();
      }, reject);

      return disposal;
    };

    return {
      dispose(reason) {
        return beginDisposal(reason, "join");
      },

      disposeSync(reason) {
        if (disposal) return;

        beginDisposal(reason, "sync");
        const failures = reporterFailure
          ? [reporterFailure.cause, ...synchronousFailures]
          : synchronousFailures;

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(failures, "Application synchronous disposal failed");
      },

      settled: () => mountedRuntime.context.scheduler.settled(),
    };
  } catch (error) {
    const failures: unknown[] = [];

    for (const release of [
      () => navigationReservation.release(error),
      () => router?.dispose(error),
      () => runtime?.owner.disposeSync(error),
      () => history?.release(),
    ]) {
      try {
        release();
      } catch (cause) {
        failures.push(cause);
      }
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
