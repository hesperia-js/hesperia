import type { Accessor } from "../client.ts";
import { Owner, RenderFault } from "../runtime/owner.ts";
import {
  beginDevelopmentMemberAcquisition,
  failDevelopmentSynchronousAcquisition,
  observeDevelopmentAcquisition,
  type DevelopmentMemberRetention,
  type DevelopmentRetentionRoot,
} from "../runtime/development-retention.ts";
import { installHistoryTracking, type HistoryEntry, type HistoryTracker } from "./history.ts";
import type { RouteParams } from "./manifest.ts";
import {
  associateRouteLoadValues,
  type MatchedRouteLoadValueV1,
  type PreparedRouteLoadDataV1,
  type RouteLoadFetchResultV1,
} from "../runtime/route-data.ts";
import { createQueryParams, readonlyQueryParams, type ReadonlyQueryParams } from "./query.ts";
import { PageCache } from "./page-cache.ts";
import type { RouteRenderFailure, RouteRenderFailureReader } from "./navigation-outcome.ts";
import {
  bindFirstReturn,
  installBrowserHistory,
  recordFirstReturn,
  type BrowserHistoryAdapter,
  type BrowserHistoryEntry,
} from "./browser-history.ts";
import type { NavigationHistoryObserver } from "./navigation-api.ts";
import { RoutePresentation } from "./presentation.ts";
import type { PresentationSnapshot } from "./presentation.ts";
import { isWithinMount, normalizeMountPath } from "./navigation-url.ts";
import {
  developmentRouteId,
  installDevelopmentReloadCheck,
  requiresDevelopmentReload,
} from "./development.ts";

/** Explicit guard outcome requesting a new route target. */
export interface Redirect {
  /** Destination resolved relative to the target whose guard returned this result. */
  readonly redirect: string;
}

/** Construct a guard redirect result; no navigation starts until the router receives it. */
export function redirect(target: string): Redirect {
  return Object.freeze({ redirect: target });
}

/** Immutable route inputs supplied to one guard or departure check. */
export interface NavigationContext {
  /** A fresh URL copy; mutating it cannot alter the transaction's selected target. */
  readonly url: URL;
  /** Decoded route parameters, copied and frozen. */
  readonly params: RouteParams;
  /** Immutable query snapshot for this navigation intent. */
  readonly queryParams: ReadonlyQueryParams;
  /** Aborted when this intent is superseded or cancelled. */
  readonly signal: AbortSignal;
}

/** A client-safe referenced guard decides only admission or redirect. */
export type RouteGuard = (
  context: NavigationContext,
) => boolean | Redirect | PromiseLike<boolean | Redirect>;

/** An outgoing owner may veto the transition before any incoming tree is prepared. */
export type DepartureCheck = (context: NavigationContext) => boolean | PromiseLike<boolean>;

type RouteGuardAdmission =
  | { readonly status: "allowed" }
  | { readonly status: "denied" }
  | { readonly status: "redirect"; readonly target: URL };

type AwaitRouteGuard = (
  guard: RouteGuard,
  context: NavigationContext,
) => Promise<boolean | Redirect>;

async function admitRouteGuards(
  candidate: RouteCandidate,
  target: URL,
  params: RouteParams,
  signal: AbortSignal,
  origin: string,
  awaitGuard: AwaitRouteGuard,
  assertCurrent: () => void,
): Promise<RouteGuardAdmission> {
  const queryParams = readonlyQueryParams(target.search);
  const context = () =>
    Object.freeze({
      url: new URL(target.href),
      params,
      queryParams,
      signal,
    });

  assertCurrent();

  for (const guard of candidate.guards ?? []) {
    const decision = await awaitGuard(guard, context());

    assertCurrent();

    if (decision === false) return { status: "denied" };
    if (decision === true) continue;

    if (!decision || typeof decision.redirect !== "string")
      throw new RenderFault("navigation-guard", "A guard must allow, deny, or return a redirect");

    const redirected = new URL(decision.redirect, target.href);

    if (redirected.origin !== origin)
      throw new RenderFault(
        "navigation-origin",
        "A client route redirect must remain in this navigation domain",
      );

    return { status: "redirect", target: redirected };
  }

  return { status: "allowed" };
}

const departures = new WeakMap<Owner, Set<DepartureCheck>>();

/**
 * Register a component's departure interest; registration disappears with that owner.
 * @returns An idempotent function that removes this registration early.
 */
export function registerDeparture(owner: Owner, check: DepartureCheck): () => void {
  owner.assertActive();

  const checks = departures.get(owner) ?? new Set<DepartureCheck>();

  checks.add(check);

  departures.set(owner, checks);

  const remove = () => {
    checks.delete(check);
  };

  owner.onRelease(remove);

  return remove;
}

/** Inputs passed into a staged page; queryParams remains live for in-place query updates. */
export interface RouteInputs {
  /** Route parameters remain constant for the complete page lifetime. */
  readonly params: RouteParams;
  /** Explicit reactive read of the current immutable query snapshot. */
  readonly queryParams: Accessor<ReadonlyQueryParams>;
  /** Aborted when preparation is cancelled or the installed route is replaced or disposed. */
  readonly signal: AbortSignal;
}

/** @internal A rendering fault already presented by a route error boundary. */
export type { RouteRenderFailure, RouteRenderFailureReader } from "./navigation-outcome.ts";

/** @internal Detached publication of route data into one installed page lifetime. */
export interface PreparedRouteDataStage {
  /** Recheck the retained candidate and every original routeData Map. */
  recheck(): void;
  /** Publish all staged role Maps without replacing component readers or owners. */
  publish(): void;
  /** Drop the detached stage. */
  discard(): void;
}

/** Validated route candidate. Installation must be a synchronous authority swap. */
export interface PreparedRoute {
  /** Internal selected-view capture, independent of its diagnostic failure marker. */
  readonly captureUpdateView?: () => InstalledRouteView | undefined;
  /** Page and layout roots; identities retained by the next prepared route survive disposal. */
  readonly owners: readonly Owner[];
  /** Route content fault caught by a boundary, available after preparation and effects. */
  readonly renderFailure?: RouteRenderFailure;

  /** @internal Stage fresh loader values for this installed page lifetime. */
  prepareRouteData?(values: readonly MatchedRouteLoadValueV1[]): PreparedRouteDataStage;

  /**
   * Install the validated candidate, then enable its effects. Reconciliation
   * recovery may execute a fresh body after outgoing cleanup, using the inputs
   * captured during preparation. Installation must not perform asynchronous work.
   */
  install(options?: PreparedRouteInstallOptions): void;

  /**
   * Temporarily remove this route from reactive delivery while preserving its
   * owners, DOM objects, bindings, and local state for a later restoration.
   * The host may keep shared owners active when they are listed in preserving.
   */
  readonly park?: (preserving?: ReadonlySet<Owner>) => void;
  /** Resume a route retained by {@link park} without executing component bodies. */
  readonly restore?: (preserving?: ReadonlySet<Owner>) => void;
  /** Prepare retained route resources for the actual current head before restore. */
  readonly prepareRestore?: (signal?: AbortSignal) => void | PromiseLike<void>;
  /** Ensure the selected candidate composition is ready before synchronous install. */
  readonly prepareInstall?: (signal?: AbortSignal) => void | PromiseLike<void>;

  /** Release owned work while retaining any shared layout owners included in preserving. */
  dispose(reason?: unknown, preserving?: ReadonlySet<Owner>): void;

  /** Document title selected for terminal commit. */
  readonly title?: string;
  /** Document language selected for terminal commit. */
  readonly language?: string;
  /** Optional focus selector; otherwise use the primary main landmark or heading. */
  readonly focusTarget?: string;
  /** Explicit position to restore after commit; ordinary navigation starts at the top. */
  readonly scroll?: readonly [number, number];
  /** Optional text delivered to the configured live announcement sink. */
  readonly announcement?: string;
}

/** @internal A production host's actual installed terminal and owner authority. */
export interface InstalledRouteView {
  /** Host-issued identity of the selected installed view. */
  readonly token: object;
  /** Actual owners whose eligibility bounds the selected view. */
  readonly owners: readonly Owner[];
  /** Optional host signal for natural view changes within the same admitted route. */
  readonly invalidationSignal?: AbortSignal;
  /** Require the same actual selected view and owner eligibility. */
  isCurrent(): boolean;
}

/** Internal installation controls used by the history page cache. */
export interface PreparedRouteInstallOptions {
  /** Outgoing owners that must remain alive for cancellation or history restore. */
  readonly preserving?: ReadonlySet<Owner>;
  /** Dispose the host's current candidate before installing this route. */
  readonly disposePrevious?: boolean;
}

/** Explicit matched candidate with its source-owned browser modules and guard set. */
export interface RouteCandidate {
  /** Decoded parameters from matching the immutable target URL. */
  readonly params: RouteParams;
  /** Referenced client-safe guards in root-to-leaf route order. */
  readonly guards?: readonly RouteGuard[];
  /** Prepare matched modules and exact-head resources before final guard admission. */
  readonly preload?: (signal: AbortSignal) => void | PromiseLike<void>;
  /** Release preload resources not transferred into a retained prepared route. */
  readonly release?: () => void;
  /**
   * Optionally build the intermediate loading composition after admission and
   * departure checks. It has no terminal history metadata and does not replace
   * the candidate returned by {@link prepare}.
   */
  readonly prepareLoading?: (inputs: RouteInputs) => PreparedRoute | PromiseLike<PreparedRoute>;

  /** Build detached candidate work only after admission and departure have succeeded. */
  prepare(inputs: RouteInputs): PreparedRoute | PromiseLike<PreparedRoute>;

  /** Owners being left when persistent layout ownership is narrower than the previous page roots. */
  readonly departingOwners?: readonly Owner[];
  /** @internal Exact checked source and Host-bound capability for later route-data GETs. */
  readonly routeLoad?: {
    readonly view: "page" | "not-found";
    readonly routeId: string;
    readonly actionRouteIds: readonly string[];
    fetch(
      target: URL,
      signal: AbortSignal,
      assertCurrent: () => void,
    ): Promise<RouteLoadFetchResultV1>;
    prepare(
      result: RouteLoadFetchResultV1,
      target: URL,
      signal: AbortSignal,
      assertCurrent: () => void,
    ): Promise<PreparedRouteLoadDataV1>;
  };
}

/** History disposition is explicit at each navigation or query update. */
export interface NavigationOptions {
  /** Push a new entry, replace the current entry, or leave the current entry untouched. */
  readonly history: "push" | "replace" | "none";
  /** Platform history state, kept separate from page route inputs. */
  readonly state?: unknown;
}

/** Terminal navigation result; denied and cancelled intents never install. */
export interface NavigationResult {
  /** Whether the candidate installed, a guard or departure check vetoed it, or its intent was cancelled. */
  readonly status: "committed" | "denied" | "cancelled";
  /** Selected destination for commit or denial; original requested destination for cancellation. */
  readonly url: string;
}

/** Browser dependencies and candidate resolver for one navigation domain. */
export interface RouterOptions {
  /** Owning browser window. */
  readonly window: Window;

  /** Match and load client declarations without executing request-time server code. */
  resolve(url: URL, signal: AbortSignal): RouteCandidate | PromiseLike<RouteCandidate>;

  /** Optional live-region announcement sink, invoked only after terminal route commit. */
  readonly announce?: (message: string) => void;
  /** Handle errors from native link-triggered navigation; programmatic navigate still rejects. */
  readonly onError?: (error: unknown) => void;
  /** Maximum number of inactive page lifetimes retained for history restoration. */
  readonly pageCacheSize?: number;
}

interface RouterDevelopmentRetention {
  readonly root: DevelopmentRetentionRoot;
  readonly member: DevelopmentMemberRetention;
  readonly assetAttemptId: string;
}

interface RouterStartupOptions {
  readonly deferPresentation?: boolean;
  readonly developmentRetention?: RouterDevelopmentRetention;
}

/** @internal Initial route authority shared with the filesystem resume transaction. */
export interface PreparedInitialRouteAdoption {
  /** The candidate produced by this Router's original resolver under the adopted lifetime. */
  readonly candidate: RouteCandidate;
  /** The actual route query reader and lifetime, allocated before graph decoding. */
  readonly inputs: RouteInputs;

  /** Retain candidate owners so abort still permits their ordinary cleanup reads. */
  retainOwners(owners: readonly Owner[]): void;

  /** Publish the restored route without invoking its candidate's preparation closure. */
  activate(prepared: PreparedRoute): NavigationResult;

  /** Revoke an unpublished transaction; an activated route uses ordinary Router disposal. */
  rollback(reason?: unknown): void;
}

/** @internal Actual retained Page data captured by its RouteHost candidate. */
export interface RetainedRouteDataSnapshot {
  readonly values: ReadonlyMap<string, unknown>;
  readonly isCurrent: () => boolean;
}

const retainedRouteDataReaders = new WeakMap<
  PreparedRoute,
  () => RetainedRouteDataSnapshot | undefined
>();

/** @internal Bind the exact prepared route to its actual host lifetime and decoded Maps. */
export function registerRetainedRouteDataReader(
  prepared: PreparedRoute,
  read: () => RetainedRouteDataSnapshot | undefined,
): void {
  retainedRouteDataReaders.set(prepared, read);
}

/** @internal Read outcome evidence from the exact prepared route's actual host. */
export function readRetainedRouteData(
  prepared: PreparedRoute,
): RetainedRouteDataSnapshot | undefined {
  return retainedRouteDataReaders.get(prepared)?.();
}

interface Active {
  cacheEligible?: boolean;
  url: string;
  controller: AbortController;
  prepared: PreparedRoute;
  query: ReturnType<typeof createQueryParams>;
  /** Hand the same query source's cleanup permission to its current actual owners. */
  readonly setQueryOwners: (owners: readonly Owner[]) => void;
  readonly queryController?: AbortController;
  state: unknown;
  entry: HistoryEntry | undefined;
  readonly candidate: RouteCandidate;
  readonly params: RouteParams;
  readonly keys: Set<number>;
  readonly park: () => void;
  readonly restore: () => void;
  readonly dispose: (reason?: unknown) => void;
}

interface RouteDataRefresh {
  readonly revision: number;
  active: Active;
  readonly controller: AbortController;
  detachOwner?: () => void;
}

interface RouteDataContinuation {
  readonly refresh: RouteDataRefresh;
  readonly candidate: RouteCandidate;
  readonly data?: PreparedRouteLoadDataV1;
  readonly pendingFetch: boolean;
  readonly url: string;
  readonly guardSelectedFragment: boolean;
  readonly interaction: ReturnType<RoutePresentation["begin"]>;
}

function retainedRouteDataForCandidate(
  prepared: PreparedRoute,
  candidate: RouteCandidate,
): RetainedRouteDataSnapshot | undefined {
  const program = candidate.routeLoad;

  if (program?.view !== "page" || program.actionRouteIds.length === 0) return undefined;

  const snapshot = readRetainedRouteData(prepared);

  if (!snapshot || !snapshot.isCurrent() || snapshot.values.size !== program.actionRouteIds.length)
    return undefined;

  const keys = [...snapshot.values.keys()];

  return program.actionRouteIds.every((id, index) => keys[index] === id && snapshot.values.has(id))
    ? snapshot
    : undefined;
}

function sameRouteLoadProgram(left: RouteCandidate, right: RouteCandidate): boolean {
  const before = left.routeLoad;
  const after = right.routeLoad;

  return (
    before !== undefined &&
    after !== undefined &&
    before.view === "page" &&
    after.view === "page" &&
    before.routeId === after.routeId &&
    before.actionRouteIds.length === after.actionRouteIds.length &&
    before.actionRouteIds.every((id, index) => id === after.actionRouteIds[index])
  );
}

function matchesRouteLoadData(
  data: PreparedRouteLoadDataV1,
  candidate: RouteCandidate,
  target: URL,
): boolean {
  const program = candidate.routeLoad;

  return (
    data.status === 200 &&
    data.view === "page" &&
    data.failure === undefined &&
    program?.view === "page" &&
    data.routeId === program.routeId &&
    data.querySearch === target.search &&
    sameRouteParams(data.params, candidate.params) &&
    sameRouteDataRequestUri(new URL(data.finalUrl), target) &&
    data.values.length === program.actionRouteIds.length &&
    data.values.every((value, index) => value.producingRouteId === program.actionRouteIds[index])
  );
}

function sameRouteParams(left: RouteParams, right: RouteParams): boolean {
  const keys = Object.keys(left);

  return (
    keys.length === Object.keys(right).length &&
    keys.every((name) => {
      const before = left[name];
      const after = right[name];

      return typeof before === "string"
        ? before === after
        : before !== undefined &&
            after !== undefined &&
            typeof after !== "string" &&
            before.length === after.length &&
            before.every((value, index) => value === after[index]);
    })
  );
}

function sameRouteDataRequestUri(left: URL, right: URL): boolean {
  return (
    left.origin === right.origin &&
    left.username === right.username &&
    left.password === right.password &&
    left.pathname === right.pathname &&
    left.search === right.search
  );
}

function abortActiveRoute(active: Active, reason: unknown): void {
  active.controller.abort(reason);

  if (active.queryController !== active.controller) active.queryController?.abort(reason);
}

function disposeActiveRoute(
  active: Active,
  reason: unknown,
  preserving?: ReadonlySet<Owner>,
): void {
  try {
    active.prepared.dispose(reason, preserving);
  } finally {
    active.setQueryOwners([]);
  }
}

/** @internal Router-issued snapshot used only by the mounted route update lifecycle. */
export interface CurrentRouteReplacement {
  /** Router-issued identity for this exact installed route. */
  readonly token: object;
  /** Exact admitted URL and physical location captured together. */
  readonly href: string;
  /** Original resolver candidate whose admission and module closures were installed. */
  readonly candidate: RouteCandidate;
  /** Exact parameter snapshot passed to the active route's preparation. */
  readonly params: RouteParams;
  /** Exact immutable query snapshot currently published to the route owners. */
  readonly query: ReadonlyQueryParams;
  /** Actual prepared owners; no replacement owners are allocated by capture. */
  readonly owners: readonly Owner[];
  /** Revoked by navigation, query/history changes, disposal, or owner retirement. */
  readonly invalidationSignal: AbortSignal;
}

function snapshotParams(params: RouteParams): RouteParams {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(params).map(([name, value]) => [
        name,
        Array.isArray(value) ? Object.freeze([...value]) : value,
      ]),
    ),
  );
}

function browserHistoryEntry(entry: HistoryEntry): BrowserHistoryEntry {
  return {
    key: `hesperia-${entry.trackerId}-${entry.id}`,
    index: entry.position,
    url: entry.url,
    state: entry.state,
    position: entry.position,
    history: entry,
  };
}

const reserveDisposal = Symbol("Router.reserveDisposal");

/** @internal Close Router admission and reserve its once-only teardown. */
export function reserveRouterDisposal(
  router: Router,
  reason: unknown,
  retain: (completion: Promise<void>) => void,
): () => void {
  return router[reserveDisposal](reason, retain) ?? (() => {});
}

interface NavigationCleanup {
  readonly failures: unknown[];
  retirement?: PromiseWithResolvers<void>;
}

async function joinNavigationCleanup(pending: Promise<void>[]): Promise<void> {
  const results = await Promise.allSettled(pending);
  const errors = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason as unknown] : [],
  );

  if (errors.length === 1) throw errors[0];

  if (errors.length > 1) throw new AggregateError(errors, "Pending navigation cleanup failed");
}

/** Transactional browser navigation with explicit admission, departure, installation, and terminal phases. */
export class Router {
  private readonly options: RouterOptions;
  private readonly developmentRetention?: RouterDevelopmentRetention;
  private readonly history: HistoryTracker;
  private readonly pageCache: PageCache<number, Active>;
  private readonly presentation: RoutePresentation;
  private readonly presentationSnapshots = new Map<number, PresentationSnapshot>();
  private historyNavigation: BrowserHistoryAdapter | undefined;
  private readonly historyObservers = new Set<NavigationHistoryObserver>();
  private pending: AbortController | undefined;
  private readonly navigationCleanups = new Set<NavigationCleanup>();
  private routeDataRefresh: RouteDataRefresh | undefined;
  private restoreAfterCancellation: AbortController | undefined;
  private active: Active | undefined;
  private disposed = false;
  private navigationRevision = 0;
  private readonly listeners = new Set<() => void>();
  private routeReplacementAbort = new AbortController();
  private routeReplacement: CurrentRouteReplacement | undefined;
  private releaseRouteReplacement: (() => void) | undefined;
  private readonly replacements = new WeakMap<
    CurrentRouteReplacement,
    {
      readonly active: Active;
      readonly revision: number;
      readonly query: ReadonlyQueryParams;
      readonly history: HistoryEntry | undefined;
      readonly view?: InstalledRouteView;
    }
  >();

  private retiringRoute: Active | undefined;
  private replacementInstalling: Active | undefined;

  private reportRouteDataError(error: unknown): void {
    try {
      if (this.options.onError) this.options.onError(error);
      else
        queueMicrotask(() => {
          throw error;
        });
    } catch (reportError) {
      queueMicrotask(() => {
        throw reportError;
      });
    }
  }

  private revokeRouteDataRefresh(reason: unknown): void {
    const refresh = this.routeDataRefresh;

    if (!refresh) return;

    this.routeDataRefresh = undefined;
    refresh.detachOwner?.();
    refresh.controller.abort(reason);
  }

  private bindRouteDataRefreshOwner(refresh: RouteDataRefresh, active: Active): void {
    refresh.detachOwner?.();
    refresh.active = active;

    const signals = [
      ...new Set([
        active.controller.signal,
        ...(active.queryController ? [active.queryController.signal] : []),
      ]),
    ];
    const onOwnerAbort = () => {
      if (this.routeDataRefresh === refresh && refresh.active === active)
        this.revokeRouteDataRefresh(
          signals.find((signal) => signal.aborted)?.reason ??
            new RenderFault("disposed", "The route Owner was disposed"),
        );
    };
    let attached = true;

    refresh.detachOwner = () => {
      if (!attached) return;

      attached = false;
      for (const signal of signals) signal.removeEventListener("abort", onOwnerAbort);
    };

    for (const signal of signals) signal.addEventListener("abort", onOwnerAbort, { once: true });

    if (signals.some((signal) => signal.aborted)) onOwnerAbort();
  }

  private isCurrentRouteDataRefresh(refresh: RouteDataRefresh): boolean {
    return (
      !this.disposed &&
      this.routeDataRefresh === refresh &&
      this.navigationRevision === refresh.revision &&
      this.active === refresh.active &&
      !refresh.active.controller.signal.aborted &&
      !refresh.active.queryController?.signal.aborted &&
      !refresh.controller.signal.aborted
    );
  }

  private startRouteDataRefresh(
    active: Active,
    candidate: RouteCandidate,
    target: URL,
    revision: number,
    present: (commit: () => void, readFailure?: RouteRenderFailureReader) => void,
    deferPresentation: boolean,
    reconcileHistory: boolean,
  ): void {
    const routeLoad = candidate.routeLoad;

    if (!routeLoad || routeLoad.actionRouteIds.length === 0) return;

    this.revokeRouteDataRefresh(
      new RenderFault("navigation-superseded", "A newer admitted route superseded data refresh"),
    );

    const refresh: RouteDataRefresh = { revision, active, controller: new AbortController() };

    this.routeDataRefresh = refresh;
    this.bindRouteDataRefreshOwner(refresh, active);
    const refreshInteraction = this.presentation.begin();

    const assertCurrent = (): void => {
      if (!this.isCurrentRouteDataRefresh(refresh))
        throw (
          refresh.controller.signal.reason ??
          new RenderFault("route-data-stale", "The route-data refresh lost its page lifetime")
        );
    };

    const run = async (): Promise<void> => {
      let finalCandidate: RouteCandidate | undefined;
      let data: PreparedRouteLoadDataV1 | undefined;
      let dataStage: PreparedRouteDataStage | undefined;
      const releaseFinalCandidate = (): void => {
        const released = finalCandidate;

        finalCandidate = undefined;

        if (released && released !== candidate) released.release?.();
      };

      try {
        const redirects = new Set<string>([target.href]);
        let finalUrl = new URL(target.href);
        let prepareUrl: URL | undefined;
        let responseUrlAdmitted = false;
        let guardSelectedFragment = false;
        let fetched: RouteLoadFetchResultV1 | undefined = await routeLoad.fetch(
          target,
          refresh.controller.signal,
          assertCurrent,
        );
        let candidateGuardsAdmitted = false;
        const continueNavigation = async (pendingFetch: boolean): Promise<void> => {
          const continuation: RouteDataContinuation = {
            refresh,
            candidate: finalCandidate!,
            ...(data ? { data } : {}),
            pendingFetch,
            url: finalUrl.href,
            guardSelectedFragment,
            interaction: refreshInteraction,
          };

          finalCandidate = undefined;

          await this.navigateCore(
            finalUrl,
            { history: reconcileHistory ? "replace" : "none", state: refresh.active.state },
            undefined,
            undefined,
            redirects,
            deferPresentation ? present : undefined,
            undefined,
            false,
            undefined,
            continuation,
          );
          data = undefined;
        };

        while (true) {
          assertCurrent();

          if (fetched && !responseUrlAdmitted) {
            const requestedUrl = new URL(fetched.requestedUrl);
            const responseUrl = new URL(fetched.finalUrl, requestedUrl.href);

            if (
              responseUrl.origin !== this.options.window.location.origin ||
              (responseUrl.hash !== "" && responseUrl.hash !== requestedUrl.hash) ||
              (requestedUrl.hash !== "" &&
                (responseUrl.pathname !== requestedUrl.pathname ||
                  responseUrl.search !== requestedUrl.search))
            )
              throw new RenderFault(
                "route-data-redirect",
                "The refresh redirect left the selected fragment behavior",
              );

            if (
              responseUrl.hash === "" &&
              responseUrl.pathname === requestedUrl.pathname &&
              responseUrl.search === requestedUrl.search
            )
              responseUrl.hash = requestedUrl.hash;

            prepareUrl = responseUrl;
            responseUrlAdmitted = true;

            if (responseUrl.href !== requestedUrl.href && redirects.has(responseUrl.href))
              throw new RenderFault("navigation-redirect-cycle", "Route redirects formed a cycle");

            redirects.add(responseUrl.href);

            if (
              responseUrl.href === target.href &&
              !finalCandidate &&
              finalUrl.href === target.href
            ) {
              finalCandidate = candidate;
              candidateGuardsAdmitted = true;
            }

            if (responseUrl.href !== finalUrl.href) {
              releaseFinalCandidate();
              finalUrl = responseUrl;
              finalCandidate = await this.options.resolve(finalUrl, refresh.controller.signal);
              assertCurrent();
              await finalCandidate.preload?.(refresh.controller.signal);
              assertCurrent();
              candidateGuardsAdmitted = false;
            }
          }

          if (!finalCandidate) {
            finalCandidate = await this.options.resolve(finalUrl, refresh.controller.signal);
            assertCurrent();
            await finalCandidate.preload?.(refresh.controller.signal);
            assertCurrent();
          }

          if (!candidateGuardsAdmitted) {
            const admission = await admitRouteGuards(
              finalCandidate,
              finalUrl,
              snapshotParams(finalCandidate.params),
              refresh.controller.signal,
              target.origin,
              (guard, context) => Promise.resolve(guard(context)),
              assertCurrent,
            );

            if (admission.status === "denied") return;

            if (admission.status === "redirect") {
              const currentRequestUrl = prepareUrl ?? finalUrl;

              if (redirects.has(admission.target.href))
                throw new RenderFault(
                  "navigation-redirect-cycle",
                  "Route guards formed a redirect cycle",
                );

              redirects.add(admission.target.href);

              if (sameRouteDataRequestUri(admission.target, currentRequestUrl)) {
                guardSelectedFragment ||= admission.target.hash !== finalUrl.hash;
                finalUrl = admission.target;
                candidateGuardsAdmitted = false;
                continue;
              }

              releaseFinalCandidate();
              finalUrl = admission.target;
              fetched = undefined;
              prepareUrl = undefined;
              responseUrlAdmitted = false;
              guardSelectedFragment = false;
              candidateGuardsAdmitted = false;
              continue;
            }

            candidateGuardsAdmitted = true;
          }

          if (fetched) {
            const finalRouteLoad = finalCandidate.routeLoad;

            if (!finalRouteLoad || finalRouteLoad.actionRouteIds.length === 0)
              throw new RenderFault(
                "route-data-protocol",
                "The final route has no proved applicable loader program",
              );

            if (!prepareUrl)
              throw new RenderFault(
                "route-data-protocol",
                "The route-data response has no inspected URL",
              );

            data = await finalRouteLoad.prepare(
              fetched,
              new URL(prepareUrl.href),
              refresh.controller.signal,
              assertCurrent,
            );
            assertCurrent();
            break;
          }

          if (finalCandidate.routeLoad?.actionRouteIds.length) {
            await continueNavigation(true);
            return;
          }

          break;
        }

        if (!finalCandidate)
          throw new RenderFault("route-data-protocol", "The final route candidate is unavailable");

        const currentUrl = new URL(refresh.active.url);
        const finalRouteLoad = finalCandidate.routeLoad;
        const activeRouteLoad = refresh.active.candidate.routeLoad;

        if (
          data &&
          finalRouteLoad &&
          activeRouteLoad &&
          data.status === 200 &&
          data.view === "page" &&
          data.failure === undefined &&
          retainedRouteDataForCandidate(refresh.active.prepared, refresh.active.candidate) !==
            undefined &&
          finalRouteLoad.view === activeRouteLoad.view &&
          finalRouteLoad.routeId === activeRouteLoad.routeId &&
          finalRouteLoad.actionRouteIds.length === activeRouteLoad.actionRouteIds.length &&
          finalRouteLoad.actionRouteIds.every(
            (routeId, index) => routeId === activeRouteLoad.actionRouteIds[index],
          ) &&
          currentUrl.origin === finalUrl.origin &&
          currentUrl.pathname === finalUrl.pathname &&
          sameRouteParams(refresh.active.params, finalCandidate.params)
        ) {
          dataStage = refresh.active.prepared.prepareRouteData?.(data.values);

          if (!dataStage)
            throw new RenderFault(
              "route-data-publication",
              "The active route cannot publish matched loader values",
            );

          dataStage.recheck();

          const previousEntry = refresh.active.entry;
          const queryChanged = new URL(refresh.active.url).search !== finalUrl.search;
          let appliedEntry = previousEntry;

          if (finalUrl.href !== refresh.active.url && reconcileHistory) {
            if (previousEntry)
              this.presentationSnapshots.set(previousEntry.id, this.presentation.capture());

            const entry = this.createHistoryEntry(finalUrl.href, refresh.active.state, "replace");

            appliedEntry = this.applyHistory(
              { history: "replace", state: refresh.active.state },
              entry,
            );
          }

          dataStage.recheck();
          dataStage.publish();
          data = undefined;
          assertCurrent();

          if (previousEntry && previousEntry.id !== appliedEntry?.id)
            refresh.active.keys.delete(previousEntry.id);

          if (appliedEntry) refresh.active.keys.add(appliedEntry.id);
          refresh.active.url = finalUrl.href;
          refresh.active.state = appliedEntry ? appliedEntry.state : refresh.active.state;
          refresh.active.entry = appliedEntry;
          if (queryChanged) refresh.active.query.update(finalUrl.search);

          if (guardSelectedFragment && finalUrl.href !== currentUrl.href) {
            const fragmentTarget =
              guardSelectedFragment && finalUrl.hash !== "" && !deferPresentation;
            const terminalRoute = fragmentTarget
              ? { ...refresh.active.prepared, focusTarget: undefined, scroll: undefined }
              : refresh.active.prepared;
            const readRenderFailure = () => refresh.active.prepared.renderFailure;
            const restoration =
              guardSelectedFragment || !appliedEntry
                ? undefined
                : this.presentationSnapshots.get(appliedEntry.id);

            present(() => {
              if (
                this.disposed ||
                this.navigationRevision !== refresh.revision ||
                this.active !== refresh.active ||
                refresh.active.controller.signal.aborted ||
                refresh.controller.signal.aborted ||
                (this.routeDataRefresh !== undefined && this.routeDataRefresh !== refresh)
              )
                return;

              this.presentation.commit(
                terminalRoute,
                finalUrl.href,
                refreshInteraction,
                restoration,
              );
            }, readRenderFailure);
          }

          if (appliedEntry && reconcileHistory)
            this.notifyHistoryCommitted(appliedEntry, "replace");

          return;
        }

        await continueNavigation(false);
      } catch (error) {
        try {
          dataStage?.discard();
        } catch (cleanupError) {
          this.reportRouteDataError(
            new AggregateError([error, cleanupError], "Route-data refresh and cleanup failed"),
          );
          return;
        }

        if (refresh.controller.signal.aborted && error === refresh.controller.signal.reason) return;

        this.reportRouteDataError(error);
      } finally {
        try {
          releaseFinalCandidate();
        } catch (error) {
          this.reportRouteDataError(error);
        } finally {
          refresh.detachOwner?.();

          if (this.routeDataRefresh === refresh) this.routeDataRefresh = undefined;
        }
      }
    };

    void run();
  }

  private trackDevelopmentNavigation<T>(invoke: () => Promise<T>): Promise<T> {
    const retained = this.developmentRetention;

    if (!retained) return invoke();

    const actualOperation = Object.freeze({});
    const acquisition = beginDevelopmentMemberAcquisition(
      retained.member,
      retained.assetAttemptId,
      "work",
      actualOperation,
    );
    let original: Promise<T>;

    try {
      original = invoke();
    } catch (cause) {
      failDevelopmentSynchronousAcquisition(acquisition, cause);
      throw cause;
    }

    observeDevelopmentAcquisition(acquisition, original);

    return original;
  }

  /** Construct a router; the initial route is installed through navigate with replace history. */
  constructor(options: RouterOptions, startup: RouterStartupOptions = {}) {
    this.options = options;
    this.developmentRetention = startup.developmentRetention;
    const limit = options.pageCacheSize ?? 5;

    if (!Number.isSafeInteger(limit) || limit < 0)
      throw new RenderFault(
        "navigation-cache",
        "pageCacheSize must be a non-negative safe integer",
      );

    this.pageCache = new PageCache(limit);
    this.history = installHistoryTracking(options.window);
    this.presentation = new RoutePresentation(
      options.window,
      options.announce,
      startup.deferPresentation,
    );
    const removeHistoryObserver = this.history.observeNativeWrites((entry, disposition) => {
      if (this.disposed) return;

      this.revokeRouteDataRefresh(
        new RenderFault(
          "navigation-superseded",
          "A native history write superseded route-data refresh",
        ),
      );
      this.invalidateRouteReplacement();

      if (this.active) {
        const activeUrl = new URL(this.active.url);
        const entryUrl = new URL(entry.url);

        if (activeUrl.origin === entryUrl.origin && activeUrl.pathname === entryUrl.pathname) {
          this.active.url = entry.url;
          this.active.state = entry.state;
          this.active.entry = entry;

          this.active.keys.add(entry.id);
        }
      }

      this.notifyHistoryCommitted(entry, disposition, false);
    });

    this.listeners.add(removeHistoryObserver);

    const invalidRoutes = new Set<string>();
    let invalidShared = false;

    const matchesInvalidRoute = (url: URL): boolean => {
      const routeId = developmentRouteId(this, url);

      return (
        url.origin === options.window.location.origin &&
        routeId !== undefined &&
        (invalidShared || invalidRoutes.has(routeId))
      );
    };

    this.listeners.add(installDevelopmentReloadCheck(options.window, matchesInvalidRoute));

    const sourceRemoval = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail;

      if (
        typeof detail !== "object" ||
        detail === null ||
        !("routeIds" in detail) ||
        !("reloadAll" in detail) ||
        !Array.isArray(detail.routeIds) ||
        detail.routeIds.some((id) => typeof id !== "string") ||
        typeof detail.reloadAll !== "boolean"
      )
        return;

      for (const id of detail.routeIds) invalidRoutes.add(id);

      invalidShared ||= detail.reloadAll;

      this.pageCache.deleteMatching(
        (page) => matchesInvalidRoute(new URL(page.url)),
        new RenderFault(
          "development-dependency-removed",
          "A development source dependency was removed",
        ),
      );

      if (this.active && matchesInvalidRoute(new URL(this.active.url))) {
        const request = new (
          options.window as Window & { CustomEvent: typeof CustomEvent }
        ).CustomEvent("hesperia:dev-hard-reload", {
          cancelable: true,
          detail: { sourceRemoval: true },
        });

        if (options.window.dispatchEvent(request)) options.window.location.reload();
      }
    };

    options.window.addEventListener("hesperia:dev-source-removal", sourceRemoval);

    this.listeners.add(() =>
      options.window.removeEventListener("hesperia:dev-source-removal", sourceRemoval),
    );
  }

  /** Latest committed URL; pending target URLs never replace this value. */
  get url(): string {
    return this.active?.url ?? this.options.window.location.href;
  }

  /** Author-supplied state from the latest committed history entry. */
  get state(): unknown {
    if (this.active) return this.active.state;

    const entry = this.history.read();

    return entry ? entry.state : this.options.window.history.state;
  }

  private invalidateRouteReplacement(
    reason: unknown = new RenderFault(
      "route-update-stale",
      "The installed route authority changed",
    ),
  ): void {
    this.releaseRouteReplacement?.();
    this.releaseRouteReplacement = undefined;
    this.routeReplacement = undefined;
    this.routeReplacementAbort.abort(reason);
    this.routeReplacementAbort = new AbortController();
  }

  private releaseRetiringRoute(reason: unknown, preserving?: ReadonlySet<Owner>): void {
    const previous = this.retiringRoute;

    this.retiringRoute = undefined;

    if (!previous) return;

    try {
      disposeActiveRoute(previous, reason, preserving);
    } finally {
      abortActiveRoute(previous, reason);
    }
  }

  /** @internal Capture installed admission, inputs, history, and actual owner authority. */
  captureCurrentRouteReplacement(): CurrentRouteReplacement | undefined {
    if (this.routeReplacement && this.isCurrentRouteReplacement(this.routeReplacement))
      return this.routeReplacement;

    const active = this.active;
    const view = active?.prepared.captureUpdateView?.();

    if (
      this.disposed ||
      this.pending ||
      !active ||
      active.controller.signal.aborted ||
      active.url !== this.options.window.location.href ||
      (active.prepared.captureUpdateView ? !view : active.prepared.renderFailure !== undefined)
    )
      return undefined;

    const owners = view?.owners ?? active.prepared.owners;

    if (owners.some((owner) => owner.state !== "mounted")) return undefined;

    this.invalidateRouteReplacement();

    const snapshot: CurrentRouteReplacement = Object.freeze({
      token: {},
      href: active.url,
      candidate: active.candidate,
      params: active.params,
      query: active.query.read(),
      owners: Object.freeze([...owners]),
      invalidationSignal: this.routeReplacementAbort.signal,
    });
    const onAbort = () => {
      if (this.replacementInstalling !== active) this.invalidateRouteReplacement();
    };

    for (const owner of owners) owner.signal.addEventListener("abort", onAbort, { once: true });

    view?.invalidationSignal?.addEventListener("abort", onAbort, { once: true });

    this.releaseRouteReplacement = () => {
      for (const owner of owners) owner.signal.removeEventListener("abort", onAbort);

      view?.invalidationSignal?.removeEventListener("abort", onAbort);
    };
    this.replacements.set(snapshot, {
      active,
      revision: this.navigationRevision,
      query: active.query.read(),
      history: this.history.read(),
      view,
    });
    this.routeReplacement = snapshot;

    return snapshot;
  }

  /** @internal Require the same Router-issued snapshot and physical route inputs. */
  isCurrentRouteReplacement(expected: CurrentRouteReplacement): boolean {
    const recorded = this.replacements.get(expected);
    const history = this.history.read();

    return (
      !!recorded &&
      !this.disposed &&
      !this.pending &&
      !expected.invalidationSignal.aborted &&
      this.active === recorded.active &&
      !recorded.active.controller.signal.aborted &&
      this.navigationRevision === recorded.revision &&
      expected.href === this.options.window.location.href &&
      recorded.active.query.read() === recorded.query &&
      expected.query === recorded.query &&
      expected.params === recorded.active.params &&
      expected.owners.every((owner) => owner.state === "mounted") &&
      (recorded.view?.isCurrent() ?? true) &&
      history?.trackerId === recorded.history?.trackerId &&
      history?.id === recorded.history?.id &&
      history?.position === recorded.history?.position &&
      history?.url === recorded.history?.url &&
      history?.navigationState === recorded.history?.navigationState
    );
  }

  /** @internal Keep a waiting route's admission while its real loading writer changes. */
  handoffCurrentRouteView(expected: CurrentRouteReplacement): {
    isCurrent(): boolean;
    finish(installed?: boolean): void;
  } {
    if (!this.isCurrentRouteReplacement(expected))
      throw new RenderFault("route-update-stale", "The installed route view changed");

    const recorded = this.replacements.get(expected)!;

    recorded.active.cacheEligible = false;
    this.releaseRouteReplacement?.();
    this.releaseRouteReplacement = undefined;
    let finished = false;
    const isCurrent = () => {
      const history = this.history.read();

      return (
        !this.disposed &&
        !expected.invalidationSignal.aborted &&
        !this.pending &&
        this.active === recorded.active &&
        this.navigationRevision === recorded.revision &&
        expected.href === this.options.window.location.href &&
        !recorded.active.controller.signal.aborted &&
        recorded.active.query.read() === recorded.query &&
        history?.trackerId === recorded.history?.trackerId &&
        history?.id === recorded.history?.id &&
        history?.position === recorded.history?.position &&
        history?.url === recorded.history?.url &&
        history?.navigationState === recorded.history?.navigationState
      );
    };

    return {
      isCurrent,
      finish: (installed = false) => {
        if (finished) return;

        finished = true;
        recorded.active.cacheEligible = installed && isCurrent();
        const reason = new RenderFault(
          "route-updated",
          "The retired loading route has no installed candidate writer",
        );

        try {
          if (!recorded.active.cacheEligible) {
            const faults: unknown[] = [];

            if (this.active === recorded.active) {
              this.active = undefined;

              try {
                disposeActiveRoute(recorded.active, reason);
              } catch (error) {
                faults.push(error);
              } finally {
                abortActiveRoute(recorded.active, reason);
              }
            }

            try {
              this.pageCache.deleteMatching((entry) => entry === recorded.active, reason);
            } catch (error) {
              faults.push(error);
            }

            if (faults.length)
              throw new AggregateError(faults, "Retired loading route cleanup failed");
          }
        } finally {
          if (this.active === recorded.active)
            this.active.setQueryOwners(this.active.prepared.owners);

          if (this.routeReplacement === expected) this.invalidateRouteReplacement();
        }
      },
    };
  }

  /** @internal Retire cached route candidates through the ordinary page-cache owner. */
  retireRouteReplacements(matches: (candidate: RouteCandidate) => boolean, reason: unknown): void {
    this.pageCache.deleteMatching((entry) => matches(entry.candidate), reason);
  }

  /** @internal Resolve candidate route modules under an already admitted route lifetime. */
  async resolveRouteReplacement(href: string, signal: AbortSignal): Promise<RouteCandidate> {
    if (this.disposed || signal.aborted)
      throw signal.reason ?? new RenderFault("disposed", "Router disposed");

    return this.options.resolve(new URL(href), signal);
  }

  /** @internal Replace one admitted route structurally after publication. */
  async installCurrentRouteReplacement(
    expected: CurrentRouteReplacement,
    signal: AbortSignal,
    params: RouteParams,
    preserveInputs: boolean,
    begin: () => readonly unknown[],
    prepare: (
      inputs: RouteInputs,
    ) => Promise<{ readonly candidate: RouteCandidate; readonly prepared: PreparedRoute }>,
  ): Promise<readonly unknown[]> {
    if (!this.isCurrentRouteReplacement(expected) || signal.aborted)
      throw (
        signal.reason ??
        new RenderFault(
          "route-update-stale",
          "The published route no longer matches its admitted base",
        )
      );

    const previous = this.active!;
    const revision = this.navigationRevision;
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal.reason);

    signal.addEventListener("abort", onAbort, { once: true });

    this.pending = controller;
    let queryOwners: readonly Owner[] = [];
    let prepared: PreparedRoute | undefined;
    const queryController = preserveInputs
      ? (previous.queryController ?? previous.controller)
      : undefined;
    const setQueryOwners = preserveInputs
      ? previous.setQueryOwners
      : (owners: readonly Owner[]) => {
          queryOwners = owners;
        };
    const query = preserveInputs
      ? previous.query
      : createQueryParams(new URL(expected.href).search, controller.signal, () =>
          queryOwners.some((owner) => owner.state === "cleaning"),
        );
    const inputs = Object.freeze({
      params: preserveInputs ? previous.params : snapshotParams(params),
      queryParams: query.read,
      signal: controller.signal,
    });
    let candidate: RouteCandidate | undefined;
    let installed = false;
    const faults: unknown[] = [];
    let abandoned = false;
    let produced:
      | { readonly candidate: RouteCandidate; readonly prepared: PreparedRoute }
      | undefined;
    let consumed = false;
    let cancel!: () => void;
    const cancelled = new Promise<{ readonly cancelled: true }>((resolve) => {
      cancel = () => resolve({ cancelled: true });
    });

    controller.signal.addEventListener("abort", cancel, { once: true });

    const assertCurrent = () => {
      if (
        this.disposed ||
        controller.signal.aborted ||
        this.pending !== controller ||
        this.navigationRevision !== revision ||
        this.active !== undefined ||
        expected.href !== this.options.window.location.href
      )
        throw (
          controller.signal.reason ??
          new RenderFault("route-update-stale", "Navigation superseded route activation")
        );
    };

    const wait = async <T>(work: T | PromiseLike<T>): Promise<T> => {
      const outcome = await Promise.race([
        Promise.resolve(work).then((value) => ({ value })),
        cancelled,
      ]);

      if ("cancelled" in outcome) throw controller.signal.reason;

      assertCurrent();

      return outcome.value;
    };

    const releaseLate = (result: {
      readonly candidate: RouteCandidate;
      readonly prepared: PreparedRoute;
    }): void => {
      const errors: unknown[] = [];

      try {
        result.prepared.dispose(controller.signal.reason);
      } catch (error) {
        errors.push(error);
      }

      try {
        result.candidate.release?.();
      } catch (error) {
        errors.push(error);
      }

      if (errors.length)
        queueMicrotask(() => {
          const error = new AggregateError(
            [controller.signal.reason, ...errors],
            "Late route update cleanup failed",
          );

          if (this.options.onError) this.options.onError(error);
          else throw error;
        });
    };

    try {
      this.retiringRoute = previous;
      this.replacementInstalling = previous;

      try {
        faults.push(...begin());
      } finally {
        this.replacementInstalling = undefined;
      }

      this.active = undefined;

      const reason = new RenderFault("route-updated", "The outgoing route suffix was retired");

      if (previous.controller !== queryController) previous.controller.abort(reason);

      if (!preserveInputs) previous.queryController?.abort(reason);

      if (!preserveInputs) previous.setQueryOwners([]);

      assertCurrent();

      const preparation = prepare(inputs).then((result) => {
        if (abandoned) releaseLate(result);
        else produced = result;

        return result;
      });
      const result = await wait(preparation);

      consumed = true;
      candidate = result.candidate;
      prepared = result.prepared;
      const routePrepared = result.prepared;

      queryOwners = routePrepared.owners;

      assertCurrent();

      await wait(routePrepared.prepareInstall?.(controller.signal));

      assertCurrent();

      routePrepared.install({ disposePrevious: true });

      assertCurrent();

      installed = true;
      setQueryOwners(routePrepared.owners);
      const current = routePrepared;
      const replacement: Active = {
        ...previous,
        controller,
        candidate,
        prepared: routePrepared,
        query,
        queryController,
        setQueryOwners,
        params: inputs.params,
        cacheEligible: true,
        keys: new Set(previous.keys),
        park: () => current.park?.(),
        restore: () => current.restore?.(),
        dispose: (reason) => {
          abortActiveRoute(replacement, reason);
          disposeActiveRoute(replacement, reason);
        },
      };

      this.active = replacement;
      this.pending = undefined;
      this.retiringRoute = undefined;

      signal.removeEventListener("abort", onAbort);

      this.invalidateRouteReplacement();
    } catch (error) {
      faults.push(error);

      if (!installed) {
        controller.abort(error);

        try {
          prepared?.dispose(error);
        } catch (cleanupError) {
          faults.push(cleanupError);
        }

        if (
          this.active === previous ||
          (this.active === undefined &&
            this.pending === controller &&
            this.navigationRevision === revision)
        ) {
          this.active = undefined;

          try {
            this.releaseRetiringRoute(error);
          } catch (cleanupError) {
            faults.push(cleanupError);
          }

          this.invalidateRouteReplacement(error);
        }
      }
    } finally {
      abandoned = true;

      if (produced && !consumed) releaseLate(produced);

      signal.removeEventListener("abort", onAbort);
      controller.signal.removeEventListener("abort", cancel);

      if (this.pending === controller) this.pending = undefined;

      try {
        candidate?.release?.();
      } catch (error) {
        faults.push(error);
      }
    }

    return Object.freeze(faults);
  }

  /** @internal Stage the first route's real controller and query source before resume decoding. */
  async prepareInitialAdoption(target: URL): Promise<PreparedInitialRouteAdoption | undefined> {
    if (this.disposed || this.active || this.pending)
      throw new RenderFault("route-adoption", "Initial adoption requires an unused live Router");

    const selected = target.href;

    if (selected !== this.options.window.location.href)
      throw new RenderFault("route-adoption", "The adopted route must be the current document URL");

    const controller = new AbortController();
    const revision = ++this.navigationRevision;
    let candidate: RouteCandidate | undefined;
    let removeAbort: (() => void) | undefined;

    this.pending = controller;

    try {
      const cancelled = new Promise<undefined>((resolve) => {
        const onAbort = () => resolve(undefined);

        controller.signal.addEventListener("abort", onAbort, { once: true });

        removeAbort = () => controller.signal.removeEventListener("abort", onAbort);
      });
      const resolved = Promise.resolve(this.options.resolve(new URL(selected), controller.signal));

      void resolved.then(
        (late) => {
          if (!controller.signal.aborted) return;

          try {
            late.release?.();
          } catch (error) {
            queueMicrotask(() => {
              if (this.options.onError) this.options.onError(error);
              else throw error;
            });
          }
        },
        () => undefined,
      );

      candidate = await Promise.race([resolved, cancelled]);

      if (!candidate || controller.signal.aborted) return undefined;
    } catch (error) {
      if (controller.signal.aborted) return undefined;

      controller.abort(error);

      if (this.pending === controller) this.pending = undefined;

      candidate?.release?.();

      throw error;
    } finally {
      removeAbort?.();

      if (controller.signal.aborted && this.pending === controller) this.pending = undefined;
    }

    const resolvedCandidate = candidate;
    const params = snapshotParams(resolvedCandidate.params);
    let queryOwners: readonly Owner[] = [];
    const setQueryOwners = (owners: readonly Owner[]) => {
      queryOwners = owners;
    };
    const query = createQueryParams(target.search, controller.signal, () =>
      queryOwners.some((owner) => owner.state === "cleaning"),
    );
    const inputs = Object.freeze({ params, queryParams: query.read, signal: controller.signal });
    let activated = false;
    let rolledBack = false;
    let resourcesReleased = false;

    const releaseResources = (): void => {
      if (resourcesReleased) return;

      resourcesReleased = true;

      resolvedCandidate.release?.();
    };

    const assertCurrent = (): void => {
      if (
        this.disposed ||
        this.active ||
        this.pending !== controller ||
        this.navigationRevision !== revision ||
        controller.signal.aborted ||
        rolledBack ||
        activated ||
        selected !== this.options.window.location.href
      )
        throw new RenderFault("route-adoption-stale", "The initial adoption is no longer current");
    };

    return {
      candidate: resolvedCandidate,
      inputs,

      retainOwners: (owners) => {
        assertCurrent();

        setQueryOwners(owners);
      },

      activate: (prepared) => {
        assertCurrent();

        const adoptedPrepared = prepared;
        let entry = this.history.read(selected);

        if (!entry || entry.url !== selected)
          throw new RenderFault(
            "route-adoption-history",
            "The physical history entry changed before adoption",
          );

        setQueryOwners(adoptedPrepared.owners);
        const adopted: Active = {
          url: selected,
          controller,
          prepared: adoptedPrepared,
          query,
          setQueryOwners,
          state: entry.state,
          entry,
          candidate: resolvedCandidate,
          params,
          keys: new Set([entry.id]),
          park: () => adoptedPrepared.park?.(),
          restore: () => adoptedPrepared.restore?.(),
          dispose: (reason) => {
            controller.abort(reason);

            try {
              adoptedPrepared.dispose(reason);
            } finally {
              setQueryOwners([]);
            }
          },
        };

        this.active = adopted;

        try {
          this.presentation.activate();

          adoptedPrepared.install();

          entry = this.history.commitInitial();

          if (!entry || entry.url !== selected || selected !== this.options.window.location.href)
            throw new RenderFault(
              "route-adoption-history",
              "Initial activation reached another physical entry",
            );

          adopted.entry = entry;
          adopted.state = entry.state;
          adopted.keys.add(entry.id);
        } catch (error) {
          if (this.active === adopted) this.active = undefined;

          throw error;
        }

        activated = true;

        if (this.pending === controller) this.pending = undefined;

        releaseResources();

        this.notifyHistoryCommitted(entry, "none");

        return { status: "committed", url: selected };
      },

      rollback: (
        reason = new RenderFault("route-adoption-cancelled", "Initial adoption was cancelled"),
      ) => {
        if (activated || rolledBack) return;

        rolledBack = true;

        controller.abort(reason);

        if (this.pending === controller) this.pending = undefined;

        releaseResources();
      },
    };
  }

  /**
   * Start a route transition, even when only query parameters differ. A hash-only
   * target keeps the active page lifetime and native nodes, runs its guards, and
   * applies the fragment's terminal focus and scroll behavior without departure
   * checks or route preparation.
   * A newer intent cancels pending work without waiting for its outstanding promises.
   * @returns The committed, denied, or cancelled outcome. Unexpected preparation, callback,
   * or platform errors reject the promise; an outgoing cleanup error can reject after commit.
   */
  navigate(target: string | URL, options: NavigationOptions): Promise<NavigationResult> {
    try {
      return this.trackDevelopmentNavigation(() => this.navigateCore(target, options));
    } catch (cause) {
      return Promise.reject(cause);
    }
  }

  /**
   * @internal Run a navigation commit or an admission-only document reload check.
   * The latter returns admission status without invoking `onCommit`; `onAdmitted` performs the
   * admitted browser reload synchronously before the router transaction releases its authority.
   */
  navigateWithCommit(
    target: string | URL,
    options: NavigationOptions,
    onCommit: (entry: BrowserHistoryEntry, readRenderFailure: RouteRenderFailureReader) => void,
    reloadAdmission?: {
      readonly applicationOwner?: Owner;
      readonly signal?: AbortSignal;
      readonly documentDestination?: boolean;
      readonly onAdmitted?: () => void;
    },
  ): Promise<NavigationResult> {
    try {
      return this.trackDevelopmentNavigation(() =>
        this.navigateCore(
          target,
          options,
          undefined,
          reloadAdmission?.signal,
          new Set(),
          undefined,
          (entry, readRenderFailure) =>
            onCommit(browserHistoryEntry(entry), readRenderFailure ?? (() => undefined)),
          options.history === "none",
          reloadAdmission,
        ),
      );
    } catch (cause) {
      return Promise.reject(cause);
    }
  }

  private async navigateCore(
    target: string | URL,
    options: NavigationOptions,
    historyOverride?: {
      readonly url: string;
      readonly entry: HistoryEntry | undefined;
      readonly state: unknown;
    },
    externalSignal?: AbortSignal,
    redirectTrail = new Set<string>(),
    deferPresentation?: (commit: () => void, readRenderFailure: RouteRenderFailureReader) => void,
    onHistoryCommit?: (entry: HistoryEntry, readRenderFailure?: RouteRenderFailureReader) => void,
    reload = false,
    reloadAdmission?: {
      readonly applicationOwner?: Owner;
      readonly signal?: AbortSignal;
      readonly documentDestination?: boolean;
      readonly onAdmitted?: () => void;
    },
    routeDataContinuation?: RouteDataContinuation,
  ): Promise<NavigationResult> {
    const entry = routeDataContinuation ? this.history.read(routeDataContinuation.url) : undefined;
    const retained = entry ? this.pageCache.get(entry.id) : undefined;
    const ownsContinuationCandidate =
      routeDataContinuation !== undefined &&
      routeDataContinuation.candidate !== this.active?.candidate &&
      routeDataContinuation.candidate !== retained?.candidate;

    let failed = false;
    let failure: unknown;

    const cleanup: NavigationCleanup = { failures: [] };

    this.navigationCleanups.add(cleanup);

    try {
      return await this.navigateCoreTransaction(
        cleanup,
        target,
        options,
        historyOverride,
        externalSignal,
        redirectTrail,
        deferPresentation,
        onHistoryCommit,
        reload,
        reloadAdmission,
        routeDataContinuation,
      );
    } catch (error) {
      failed = true;
      failure = error;
      throw error;
    } finally {
      try {
        if (ownsContinuationCandidate) {
          try {
            routeDataContinuation!.candidate.release?.();
          } catch (error) {
            cleanup.failures.push(error);

            if (failed) {
              // oxlint-disable-next-line no-unsafe-finally -- Preserve the navigation and release failures.
              throw new AggregateError([failure, error], "Navigation and candidate release failed");
            }

            // oxlint-disable-next-line no-unsafe-finally -- Report the release failure after navigation.
            throw error;
          }
        }
      } finally {
        this.navigationCleanups.delete(cleanup);

        if (cleanup.retirement) {
          const errors = cleanup.failures;

          if (errors.length === 0) cleanup.retirement.resolve();
          else if (errors.length === 1) cleanup.retirement.reject(errors[0]);
          else cleanup.retirement.reject(new AggregateError(errors, "Navigation cleanup failed"));
        }
      }
    }
  }

  private async navigateCoreTransaction(
    cleanup: NavigationCleanup,
    target: string | URL,
    options: NavigationOptions,
    historyOverride?: {
      readonly url: string;
      readonly entry: HistoryEntry | undefined;
      readonly state: unknown;
    },
    externalSignal?: AbortSignal,
    redirectTrail = new Set<string>(),
    deferPresentation?: (commit: () => void, readRenderFailure: RouteRenderFailureReader) => void,
    onHistoryCommit?: (entry: HistoryEntry, readRenderFailure?: RouteRenderFailureReader) => void,
    reload = false,
    reloadAdmission?: {
      readonly applicationOwner?: Owner;
      readonly signal?: AbortSignal;
      readonly documentDestination?: boolean;
      readonly onAdmitted?: () => void;
    },
    routeDataContinuation?: RouteDataContinuation,
  ): Promise<NavigationResult> {
    if (this.disposed) throw new RenderFault("disposed", "The router was disposed");

    if (!routeDataContinuation) {
      this.revokeRouteDataRefresh(
        new RenderFault(
          "navigation-superseded",
          "A newer navigation superseded route-data refresh",
        ),
      );
      this.restoreAfterCancellation = undefined;
    } else if (!this.isCurrentRouteDataRefresh(routeDataContinuation.refresh)) {
      throw routeDataContinuation.refresh.controller.signal.reason;
    }

    const revision = routeDataContinuation?.refresh.revision ?? ++this.navigationRevision;

    this.invalidateRouteReplacement();
    const url = new URL(routeDataContinuation?.url ?? String(target), this.url);

    if (url.origin !== this.options.window.location.origin)
      throw new RenderFault("navigation-origin", "This router handles only same-origin navigation");

    if (!reload && !reloadAdmission && requiresDevelopmentReload(this.options.window, url)) {
      const detail: {
        sourceRemoval: true;
        target: string;
        history: NavigationOptions["history"];
        result?: { readonly committed: Promise<unknown> };
      } = { sourceRemoval: true, target: url.href, history: options.history };
      const request = new (
        this.options.window as Window & { CustomEvent: typeof CustomEvent }
      ).CustomEvent("hesperia:dev-hard-reload", {
        cancelable: true,
        detail,
      });

      if (this.options.window.dispatchEvent(request)) {
        if (url.href === this.options.window.location.href) this.options.window.location.reload();
        else this.options.window.location.assign(url.href);
      }

      if (detail.result) await detail.result.committed;

      return { status: "committed", url: url.href };
    }

    const override = historyOverride?.url === url.href ? historyOverride : undefined;
    const state = override
      ? override.state
      : Object.prototype.hasOwnProperty.call(options, "state")
        ? options.state
        : null;
    const history = { history: options.history, state: structuredClone(state) };

    if (!routeDataContinuation)
      this.pending?.abort(
        new RenderFault("navigation-superseded", "A newer navigation superseded this intent"),
      );

    // Superseding a navigation can synchronously dispose this Router.
    if (this.disposed) throw new RenderFault("disposed", "The router was disposed");

    const controller = routeDataContinuation?.refresh.controller ?? new AbortController();
    const abortFromExternal = routeDataContinuation
      ? undefined
      : externalSignal
        ? () =>
            controller.abort(
              externalSignal.reason ??
                new RenderFault("navigation-superseded", "Browser traversal superseded"),
            )
        : undefined;

    if (externalSignal?.aborted) abortFromExternal?.();
    else externalSignal?.addEventListener("abort", abortFromExternal!, { once: true });

    this.pending = controller;
    let prepared: PreparedRoute | undefined;
    let loadingPrepared: PreparedRoute | undefined;
    let retainedStage: PreparedRouteDataStage | undefined;
    let loadingInstalled = false;
    let parkedOutgoing: Active | undefined;
    let installed = false;
    let departureAdmitted = false;
    let transactionFailed = false;
    let transactionFailure: unknown;
    let candidateResources: RouteCandidate | undefined;
    const releaseCandidateResources = (): void => {
      const resources = candidateResources;

      candidateResources = undefined;

      if (resources && resources !== routeDataContinuation?.candidate) resources.release?.();
    };
    let resolveCancelled!: () => void;
    const cancellation = new Promise<void>((resolve) => {
      resolveCancelled = resolve;
    });

    if (controller.signal.aborted) resolveCancelled();
    else controller.signal.addEventListener("abort", resolveCancelled, { once: true });

    const assertCurrent = () => {
      if (routeDataContinuation) {
        if (
          controller.signal.aborted ||
          !this.isCurrentRouteDataRefresh(routeDataContinuation.refresh)
        )
          throw controller.signal.reason;
      } else if (controller.signal.aborted || this.pending !== controller)
        throw controller.signal.reason;
    };

    const wait = async <T>(value: T | PromiseLike<T>): Promise<T> => {
      const outcome = await Promise.race([
        Promise.resolve(value).then((value) => ({ value })),
        cancellation.then(() => ({ cancelled: true as const })),
      ]);

      if (!installed) assertCurrent();

      return (outcome as { value: T }).value;
    };

    const present = (
      commit: () => void,
      readRenderFailure: RouteRenderFailureReader = () => undefined,
    ): void => {
      const guarded = () => {
        if (this.disposed || this.navigationRevision !== revision) {
          recordFirstReturn(this, "presentation-superseded");
          return;
        }

        recordFirstReturn(this, "presentation-start");
        commit();

        recordFirstReturn(this, "presentation-end");
      };

      recordFirstReturn(this, "presentation-scheduled", () => ({
        fields: {
          deferred: deferPresentation !== undefined,
        },
      }));

      if (deferPresentation) deferPresentation(guarded, readRenderFailure);
      else guarded();
    };

    try {
      if (reloadAdmission) {
        assertCurrent();

        const currentUrl = reloadAdmission.documentDestination
          ? url
          : new URL(this.options.window.location.href);
        const contextParams = reloadAdmission.documentDestination
          ? snapshotParams({})
          : (this.active?.params ?? snapshotParams({}));
        const queryParams = readonlyQueryParams(currentUrl.search);

        const context = () =>
          Object.freeze({
            url: new URL(currentUrl.href),
            params: contextParams,
            queryParams,
            signal: controller.signal,
          });

        const checks = new Set<DepartureCheck>();

        const collect = (owner: Owner) => {
          if (owner.state !== "mounted") return;

          for (const check of departures.get(owner) ?? []) checks.add(check);

          for (const child of owner.children) collect(child);
        };

        const reloadOwners = [
          ...(reloadAdmission.applicationOwner ? [reloadAdmission.applicationOwner] : []),
          ...(this.active?.prepared.owners ?? []),
        ];

        for (const owner of reloadOwners) collect(owner);

        const outcomes = await wait(
          Promise.allSettled(
            [...checks].map(async (check) => {
              const decision = await check(context());

              if (decision !== true && decision !== false)
                throw new RenderFault(
                  "navigation-departure",
                  "A departure check must allow or veto",
                );

              return decision;
            }),
          ),
        );

        assertCurrent();

        const failure = outcomes.find((outcome) => outcome.status === "rejected");

        if (failure?.status === "rejected") throw failure.reason;

        if (outcomes.some((outcome) => outcome.status === "fulfilled" && !outcome.value))
          return { status: "denied", url: currentUrl.href };

        reloadAdmission.onAdmitted?.();

        departureAdmitted = true;
        return { status: "committed", url: currentUrl.href };
      }

      const interaction = routeDataContinuation?.interaction ?? this.presentation.begin();
      const destinationEntry =
        options.history === "none"
          ? override
            ? override.entry
            : this.history.read(url.href)
          : undefined;
      const activeUrl = this.active ? new URL(this.active.url) : undefined;
      const fragmentOnly =
        this.active !== undefined &&
        activeUrl !== undefined &&
        activeUrl.origin === url.origin &&
        activeUrl.pathname === url.pathname &&
        activeUrl.search === url.search &&
        activeUrl.hash !== url.hash;
      const queryOnly =
        this.active !== undefined &&
        activeUrl !== undefined &&
        activeUrl.origin === url.origin &&
        activeUrl.pathname === url.pathname &&
        activeUrl.search !== url.search &&
        activeUrl.hash === url.hash;
      const routeDataQueryChanged =
        activeUrl !== undefined &&
        activeUrl.origin === url.origin &&
        activeUrl.pathname === url.pathname &&
        activeUrl.search !== url.search;
      const activeAlias = reload
        ? undefined
        : ((destinationEntry &&
          destinationEntry.url === url.href &&
          this.active?.keys.has(destinationEntry.id) &&
          new URL(this.active.url).pathname === url.pathname
            ? this.active
            : undefined) ??
          (!destinationEntry && (fragmentOnly || queryOnly) ? this.active : undefined));

      if (
        !routeDataContinuation &&
        activeAlias &&
        (destinationEntry || fragmentOnly || queryOnly)
      ) {
        const previousEntry = activeAlias.entry;

        if (previousEntry)
          this.presentationSnapshots.set(previousEntry.id, this.presentation.capture());

        const params = activeAlias.params;
        const querySnapshot = readonlyQueryParams(url.search);

        const context = () =>
          Object.freeze({
            url: new URL(url.href),
            params,
            queryParams: querySnapshot,
            signal: controller.signal,
          });

        for (const guard of activeAlias.candidate.guards ?? []) {
          const decision = await wait(guard(context()));

          if (decision === false) return { status: "denied", url: url.href };

          if (decision !== true) {
            if (!decision || typeof decision.redirect !== "string")
              throw new RenderFault(
                "navigation-guard",
                "A guard must allow, deny, or return a redirect",
              );

            const redirected = new URL(decision.redirect, url.href);

            if (redirected.origin !== url.origin)
              throw new RenderFault(
                "navigation-origin",
                "A client route redirect must remain in this navigation domain",
              );

            if (redirectTrail.has(url.href))
              throw new RenderFault(
                "navigation-redirect-cycle",
                "Route guards formed a redirect cycle",
              );

            redirectTrail.add(url.href);

            return this.navigateCore(
              redirected,
              (fragmentOnly || queryOnly) && options.history !== "none"
                ? { history: options.history, state: history.state }
                : { history: "none", state: activeAlias.state },
              undefined,
              externalSignal,
              redirectTrail,
              deferPresentation,
              onHistoryCommit,
            );
          }
        }

        activeAlias.query.update(url.search);

        const inPlace = fragmentOnly || queryOnly;
        const nextEntry =
          inPlace && options.history !== "none"
            ? this.createHistoryEntry(url.href, history.state, history.history)
            : destinationEntry;
        const appliedEntry =
          inPlace && options.history !== "none" ? this.applyHistory(history, nextEntry) : nextEntry;

        activeAlias.url = url.href;
        activeAlias.state = appliedEntry ? appliedEntry.state : history.state;
        activeAlias.entry = appliedEntry;

        if (appliedEntry) activeAlias.keys.add(appliedEntry.id);

        this.active = activeAlias;
        this.pending = undefined;
        const fragmentTarget = fragmentOnly && url.hash !== "" && deferPresentation === undefined;
        const terminalRoute = fragmentTarget
          ? { ...activeAlias.prepared, focusTarget: undefined, scroll: undefined }
          : activeAlias.prepared;

        const readRenderFailure = () => activeAlias.prepared.renderFailure;

        if (fragmentOnly || destinationEntry !== undefined)
          present(
            () =>
              this.presentation.commit(
                terminalRoute,
                url.href,
                interaction,
                appliedEntry ? this.presentationSnapshots.get(appliedEntry.id) : undefined,
              ),
            readRenderFailure,
          );

        if (appliedEntry) {
          this.notifyHistoryCommitted(
            appliedEntry,
            history.history,
            destinationEntry === undefined,
          );

          onHistoryCommit?.(appliedEntry, readRenderFailure);
        }

        if (routeDataQueryChanged)
          this.startRouteDataRefresh(
            activeAlias,
            activeAlias.candidate,
            url,
            revision,
            present,
            deferPresentation !== undefined,
            options.history !== "none" || historyOverride !== undefined,
          );

        return { status: "committed", url: url.href };
      }

      const destinationMatchesTarget = destinationEntry ? destinationEntry.url === url.href : false;
      const cached =
        destinationEntry && destinationMatchesTarget
          ? this.pageCache.get(destinationEntry.id)
          : undefined;

      recordFirstReturn(this, "cache-lookup", () => ({
        fields: {
          hasDestination: destinationEntry !== undefined,
          destinationMatchesTarget,
          hasCached: cached !== undefined,
        },
        tracked: destinationEntry,
      }));

      if (
        cached &&
        !routeDataContinuation &&
        (!cached.candidate.routeLoad?.actionRouteIds.length ||
          retainedRouteDataForCandidate(cached.prepared, cached.candidate))
      ) {
        recordFirstReturn(this, "cached-route-eligible");

        const params = cached.params;
        const querySnapshot = readonlyQueryParams(url.search);

        const context = () =>
          Object.freeze({
            url: new URL(url.href),
            params,
            queryParams: querySnapshot,
            signal: controller.signal,
          });

        for (const guard of cached.candidate.guards ?? []) {
          const decision = await wait(guard(context()));

          if (decision === false) return { status: "denied", url: url.href };

          if (decision !== true) {
            if (!decision || typeof decision.redirect !== "string")
              throw new RenderFault(
                "navigation-guard",
                "A guard must allow, deny, or return a redirect",
              );

            const redirected = new URL(decision.redirect, url.href);

            if (redirected.origin !== url.origin)
              throw new RenderFault(
                "navigation-origin",
                "A client route redirect must remain in this navigation domain",
              );

            if (redirectTrail.has(url.href))
              throw new RenderFault(
                "navigation-redirect-cycle",
                "Route guards formed a redirect cycle",
              );

            redirectTrail.add(url.href);

            return this.navigateCore(
              redirected,
              { history: "none", state: cached.state },
              undefined,
              externalSignal,
              redirectTrail,
              deferPresentation,
              onHistoryCommit,
            );
          }
        }

        const checks = new Set<DepartureCheck>();

        const collect = (owner: Owner) => {
          for (const check of departures.get(owner) ?? []) checks.add(check);

          for (const child of owner.children) collect(child);
        };

        const currentOwners = this.active?.prepared.owners ?? [];
        const restoredOwners = new Set(cached.prepared.owners);

        for (const owner of currentOwners) {
          if (!restoredOwners.has(owner)) collect(owner);
        }

        const permitted = await wait(
          new Promise<boolean>((resolve, reject) => {
            let remaining = checks.size;

            if (!remaining) resolve(true);

            for (const check of checks) {
              Promise.resolve()
                .then(() => check(context()))
                .then((decision) => {
                  if (decision === false) resolve(false);
                  else if (decision !== true)
                    reject(
                      new RenderFault(
                        "navigation-departure",
                        "A departure check must allow or veto",
                      ),
                    );
                  else if (--remaining === 0) resolve(true);
                }, reject);
            }
          }),
        );

        if (!permitted) return { status: "denied", url: url.href };

        recordFirstReturn(this, "cached-prepare-restore-start", () => ({
          method: [cached.prepared, "prepareRestore"],
        }));
        await wait(cached.prepared.prepareRestore?.(controller.signal));
        recordFirstReturn(this, "cached-prepare-restore-end");

        const previous = this.active;
        const previousSnapshot = previous?.entry ? this.presentation.capture() : undefined;
        let parkedPrevious = false;

        if (previous && previous !== cached) {
          parkedPrevious =
            previous.prepared.park !== undefined && previous.prepared.restore !== undefined;

          if (parkedPrevious) {
            const shared = new Set(
              previous.prepared.owners.filter((owner) => cached.prepared.owners.includes(owner)),
            );

            previous.prepared.park?.(shared);
          }
        }

        try {
          recordFirstReturn(this, "cached-restore-start", () => ({
            method: [cached.prepared, "restore"],
          }));
          cached.prepared.restore?.(new Set(previous?.prepared.owners ?? []));
          recordFirstReturn(this, "cached-restore-end");
        } catch (error) {
          if (parkedPrevious) {
            try {
              previous!.prepared.restore?.();
            } catch (rollbackError) {
              throw new AggregateError(
                [error, rollbackError],
                "The cached route failed to restore and the outgoing route could not be restored",
              );
            }
          }

          throw error;
        }

        // Keep the destination in cache until its restore succeeds. The outgoing
        // route remains recoverable until then, even when it will not be cached.
        this.pageCache.release(cached);

        if (previous?.entry && previousSnapshot)
          this.presentationSnapshots.set(previous.entry.id, previousSnapshot);

        this.active = cached;

        if (previous && previous !== cached) {
          const preserve =
            previous.cacheEligible !== false &&
            this.pageCache.limit > 0 &&
            parkedPrevious &&
            previous.prepared.park !== undefined &&
            previous.prepared.restore !== undefined;

          if (!preserve) {
            const reason = new RenderFault("navigation-replaced", "The route was replaced");

            abortActiveRoute(previous, reason);
            disposeActiveRoute(previous, reason, new Set(cached.prepared.owners));
          }

          if (preserve && previous.entry) {
            this.pageCache.add(previous.entry.id, previous);

            for (const key of previous.keys) this.pageCache.alias(key, previous);
          }
        }

        cached.query.update(url.search);

        cached.url = url.href;
        cached.state = destinationEntry!.state;
        cached.entry = destinationEntry!;
        this.active = cached;
        this.pending = undefined;

        present(
          () =>
            this.presentation.commit(
              cached.prepared,
              url.href,
              interaction,
              this.presentationSnapshots.get(destinationEntry!.id),
            ),
          () => cached.prepared.renderFailure,
        );

        if (cached.candidate.routeLoad?.actionRouteIds.length)
          this.startRouteDataRefresh(
            cached,
            cached.candidate,
            url,
            revision,
            present,
            deferPresentation !== undefined,
            options.history !== "none" || historyOverride !== undefined,
          );

        return { status: "committed", url: url.href };
      }

      recordFirstReturn(this, "cached-route-skipped");

      const redirects = redirectTrail;
      let selected = routeDataContinuation?.url ?? url.href;
      let guardSelectedFragment = routeDataContinuation?.guardSelectedFragment ?? false;
      let candidate!: RouteCandidate;
      let params!: RouteParams;
      let context!: () => NavigationContext;
      let routeLoadData = routeDataContinuation?.data;

      const setRouteContext = (target: URL): void => {
        const queryParams = readonlyQueryParams(target.search);

        context = () =>
          Object.freeze({
            url: new URL(target.href),
            params,
            queryParams,
            signal: controller.signal,
          });
      };

      if (routeDataContinuation) {
        candidate = routeDataContinuation.candidate;
        params = snapshotParams(candidate.params);
        setRouteContext(new URL(selected));
      } else {
        while (true) {
          if (redirects.has(selected))
            throw new RenderFault(
              "navigation-redirect-cycle",
              "Route guards formed a redirect cycle",
            );

          redirects.add(selected);

          candidate = await wait(this.options.resolve(new URL(selected), controller.signal));
          candidateResources = candidate;

          await wait(candidate.preload?.(controller.signal));

          params = snapshotParams(candidate.params);
          setRouteContext(new URL(selected));
          const admission = await admitRouteGuards(
            candidate,
            new URL(selected),
            params,
            controller.signal,
            url.origin,
            (guard, guardContext) => wait(guard(guardContext)),
            assertCurrent,
          );

          if (admission.status === "denied") return { status: "denied", url: selected };
          if (admission.status === "allowed") break;

          candidate.release?.();

          candidateResources = undefined;
          selected = admission.target.href;
        }
      }

      const checks = new Set<DepartureCheck>();

      const collect = (owner: Owner) => {
        for (const check of departures.get(owner) ?? []) checks.add(check);

        for (const child of owner.children) collect(child);
      };

      for (const owner of candidate.departingOwners ?? this.active?.prepared.owners ?? [])
        collect(owner);

      const permitted = await wait(
        new Promise<boolean>((resolve, reject) => {
          let remaining = checks.size;

          if (!remaining) resolve(true);

          for (const check of checks) {
            Promise.resolve()
              .then(() => check(context()))
              .then((decision) => {
                if (decision === false) resolve(false);
                else if (decision !== true)
                  reject(
                    new RenderFault("navigation-departure", "A departure check must allow or veto"),
                  );
                else if (--remaining === 0) resolve(true);
              }, reject);
          }
        }),
      );

      if (!permitted) return { status: "denied", url: selected };
      let departureAdmittedUrl = selected;

      const fetchRouteLoad = (
        routeCandidate: RouteCandidate,
        target: URL,
      ): Promise<RouteLoadFetchResultV1> | undefined => {
        const routeLoad = routeCandidate.routeLoad;

        if (!routeLoad || routeLoad.actionRouteIds.length === 0) return undefined;

        const request = routeLoad.fetch(new URL(target.href), controller.signal, assertCurrent);

        void request.catch((error: unknown) => {
          if (controller.signal.aborted && error === controller.signal.reason) return;

          if (controller.signal.aborted || this.pending !== controller)
            this.reportRouteDataError(error);
        });

        return request;
      };

      const outgoingSnapshot = this.active ? this.presentation.capture() : undefined;
      let queryOwners: readonly Owner[] = [];
      const setQueryOwners = (owners: readonly Owner[]) => {
        queryOwners = owners;
      };
      const query = createQueryParams(new URL(selected).search, controller.signal, () =>
        queryOwners.some((owner) => owner.state === "cleaning"),
      );

      const admitFinalDeparture = async (): Promise<boolean> => {
        if (departureAdmittedUrl === selected) return true;

        const checks = new Set<DepartureCheck>();
        const collectFinalDeparture = (owner: Owner) => {
          for (const check of departures.get(owner) ?? []) checks.add(check);

          for (const child of owner.children) collectFinalDeparture(child);
        };

        for (const owner of candidate.departingOwners ?? this.active?.prepared.owners ?? [])
          collectFinalDeparture(owner);

        const permitted = await wait(
          new Promise<boolean>((resolve, reject) => {
            let remaining = checks.size;

            if (!remaining) resolve(true);

            for (const check of checks) {
              Promise.resolve()
                .then(() => check(context()))
                .then((decision) => {
                  if (decision === false) resolve(false);
                  else if (decision !== true)
                    reject(
                      new RenderFault(
                        "navigation-departure",
                        "A departure check must allow or veto",
                      ),
                    );
                  else if (--remaining === 0) resolve(true);
                }, reject);
            }
          }),
        );

        if (permitted) departureAdmittedUrl = selected;

        return permitted;
      };

      let loadingTarget: string | undefined;
      const disposeLoading = (reason: unknown): void => {
        const loading = loadingPrepared;

        loadingPrepared = undefined;
        loadingInstalled = false;

        loading?.dispose(
          reason,
          new Set([
            ...(parkedOutgoing?.prepared.owners ?? []),
            ...(this.active?.prepared.owners ?? []),
          ]),
        );
      };
      const retireLoading = (): void => {
        if (!loadingPrepared) return;

        disposeLoading(
          new RenderFault("navigation-replaced", "The admitted loading target changed"),
        );
        assertCurrent();

        if (parkedOutgoing && this.active === parkedOutgoing) parkedOutgoing.prepared.restore?.();

        parkedOutgoing = undefined;
      };
      const selectLoading = async (): Promise<void> => {
        if (loadingTarget === selected) return;

        retireLoading();
        loadingTarget = selected;

        if (!candidate.prepareLoading) return;

        let produced: PreparedRoute | undefined;
        let abandoned = false;
        let disposed = false;
        const discard = (result: PreparedRoute): void => {
          if (disposed) return;

          disposed = true;
          result.dispose(
            controller.signal.reason,
            new Set([
              ...(this.active?.prepared.owners ?? []),
              ...(parkedOutgoing?.prepared.owners ?? []),
            ]),
          );
        };
        const operation = Promise.resolve(
          candidate.prepareLoading(
            Object.freeze({ params, queryParams: query.read, signal: controller.signal }),
          ),
        );

        void operation.then(
          (result) => {
            produced = result;

            if (abandoned || controller.signal.aborted || this.navigationRevision !== revision) {
              try {
                discard(result);
              } catch (error) {
                this.reportRouteDataError(error);
              }
            }
          },
          (error: unknown) => {
            if (
              (abandoned || controller.signal.aborted || this.navigationRevision !== revision) &&
              error !== controller.signal.reason
            )
              this.reportRouteDataError(error);
          },
        );

        try {
          const result = await wait(operation);

          assertCurrent();
          loadingPrepared = result;
          const outgoing = this.active;

          parkedOutgoing = outgoing;
          const shared = outgoing
            ? new Set(outgoing.prepared.owners.filter((owner) => result.owners.includes(owner)))
            : undefined;

          outgoing?.prepared.park?.(shared);

          try {
            result.install(outgoing ? { preserving: shared } : undefined);
            loadingInstalled = true;
          } catch (error) {
            outgoing?.prepared.restore?.();
            throw error;
          }
        } catch (error) {
          abandoned = true;

          if (produced && loadingPrepared !== produced) {
            try {
              discard(produced);
            } catch (cleanupError) {
              throw new AggregateError([error, cleanupError], "Loading preparation cleanup failed");
            }
          }

          throw error;
        }
      };

      let retainedActive: Active | undefined;
      const retainedSnapshot = (active: Active): RetainedRouteDataSnapshot | undefined => {
        const program = candidate.routeLoad;
        const activeUrl = new URL(active.url);
        const target = new URL(selected);

        if (
          !program?.actionRouteIds.length ||
          !sameRouteLoadProgram(active.candidate, candidate) ||
          activeUrl.origin !== target.origin ||
          activeUrl.pathname !== target.pathname ||
          !sameRouteParams(active.params, params) ||
          active.controller.signal.aborted ||
          active.queryController?.signal.aborted
        )
          return undefined;

        return retainedRouteDataForCandidate(active.prepared, candidate);
      };
      const restoreRetained = async (data?: PreparedRouteLoadDataV1): Promise<boolean> => {
        if (data && !matchesRouteLoadData(data, candidate, new URL(selected))) return false;

        const entry = this.history.read(selected);
        const current = this.active;
        const cached =
          current && retainedSnapshot(current)
            ? current
            : entry?.url === selected
              ? this.pageCache.get(entry.id)
              : undefined;
        const witness = cached && retainedSnapshot(cached);

        recordFirstReturn(this, "retained-data-lookup", () => ({
          fields: {
            hasCached: cached !== undefined,
            eligible: witness !== undefined,
            active: cached !== undefined && cached === current,
          },
          tracked: entry,
        }));

        if (!cached || !witness) return false;

        if (cached !== current) {
          recordFirstReturn(this, "retained-data-prepare-restore-start", () => ({
            method: [cached.prepared, "prepareRestore"],
          }));
          await wait(cached.prepared.prepareRestore?.(controller.signal));
          recordFirstReturn(this, "retained-data-prepare-restore-end");
          assertCurrent();

          if (!witness.isCurrent()) return false;

          retireLoading();
          const previous = this.active;
          const preserving = new Set(cached.prepared.owners);
          const canPark =
            previous?.prepared.park !== undefined && previous.prepared.restore !== undefined;
          let restored = false;

          if (canPark) previous!.prepared.park?.(preserving);

          try {
            recordFirstReturn(this, "retained-data-restore-start", () => ({
              method: [cached.prepared, "restore"],
            }));
            cached.prepared.restore?.(new Set(previous?.prepared.owners ?? []));
            recordFirstReturn(this, "retained-data-restore-end");
            restored = true;
            assertCurrent();

            if (!retainedSnapshot(cached)) {
              cached.prepared.park?.(new Set(previous?.prepared.owners ?? []));
              restored = false;

              if (canPark) previous!.prepared.restore?.();

              return false;
            }

            if (data) {
              retainedStage = cached.prepared.prepareRouteData?.(data.values);

              if (!retainedStage)
                throw new RenderFault(
                  "route-data-publication",
                  "The cached Page cannot stage loader values",
                );

              retainedStage.recheck();
            }
          } catch (error) {
            const failures = [error];

            try {
              retainedStage?.discard();
            } catch (cleanupError) {
              failures.push(cleanupError);
            }

            retainedStage = undefined;

            if (
              !controller.signal.aborted &&
              this.navigationRevision === revision &&
              this.active === previous
            ) {
              try {
                if (restored) cached.prepared.park?.(new Set(previous?.prepared.owners ?? []));

                if (canPark) previous!.prepared.restore?.();
              } catch (rollbackError) {
                failures.push(rollbackError);
              }
            }

            if (failures.length > 1)
              throw new AggregateError(
                failures,
                "The retained Page failed to restore or roll back",
              );

            throw error;
          }

          this.active = cached;

          if (routeDataContinuation)
            this.bindRouteDataRefreshOwner(routeDataContinuation.refresh, cached);

          assertCurrent();
          this.pageCache.release(cached);
          parkedOutgoing = undefined;

          if (previous && previous !== cached) {
            if (previous.entry && outgoingSnapshot)
              this.presentationSnapshots.set(previous.entry.id, outgoingSnapshot);

            const preserve =
              previous.cacheEligible !== false &&
              this.pageCache.limit > 0 &&
              previous.entry !== undefined &&
              canPark;

            if (preserve) {
              this.pageCache.add(previous.entry!.id, previous);

              for (const key of previous.keys) this.pageCache.alias(key, previous);
            } else {
              const reason = new RenderFault("navigation-replaced", "The route was replaced");

              abortActiveRoute(previous, reason);
              disposeActiveRoute(previous, reason, new Set(cached.prepared.owners));
            }
          }
        } else {
          retireLoading();
        }

        if (candidateResources === cached.candidate) candidateResources = undefined;

        retainedActive = cached;
        cached.query.update(new URL(selected).search);
        cached.url = selected;

        if (entry) {
          cached.entry = entry;
          cached.state = entry.state;
          cached.keys.add(entry.id);
        }

        present(
          () =>
            this.presentation.commit(
              cached.prepared,
              selected,
              interaction,
              entry ? this.presentationSnapshots.get(entry.id) : undefined,
            ),
          () => cached.prepared.renderFailure,
        );

        return true;
      };

      let routeLoadFetch: Promise<RouteLoadFetchResultV1> | undefined;

      if (!routeDataContinuation || routeDataContinuation.pendingFetch) {
        const retained = await restoreRetained();

        if (!retained) retireLoading();

        routeLoadFetch = fetchRouteLoad(candidate, new URL(selected));

        if (!retained) await selectLoading();
      }

      if (routeLoadFetch) {
        let fetched: RouteLoadFetchResultV1 | undefined = await wait(routeLoadFetch);
        let prepareUrl: URL | undefined;
        let responseUrlAdmitted = false;
        let candidateGuardsAdmitted = true;

        while (true) {
          if (fetched && !responseUrlAdmitted) {
            const requestedUrl = new URL(fetched.requestedUrl);
            const responseUrl = new URL(fetched.finalUrl, requestedUrl.href);

            if (
              responseUrl.origin !== url.origin ||
              (responseUrl.hash !== "" && responseUrl.hash !== requestedUrl.hash) ||
              (requestedUrl.hash !== "" &&
                (responseUrl.pathname !== requestedUrl.pathname ||
                  responseUrl.search !== requestedUrl.search))
            )
              throw new RenderFault(
                "route-data-redirect",
                "The final route-data destination is outside the selected fragment behavior",
              );

            if (
              responseUrl.hash === "" &&
              responseUrl.pathname === requestedUrl.pathname &&
              responseUrl.search === requestedUrl.search
            )
              responseUrl.hash = requestedUrl.hash;

            prepareUrl = responseUrl;
            responseUrlAdmitted = true;

            if (responseUrl.href !== requestedUrl.href && redirects.has(responseUrl.href))
              throw new RenderFault("navigation-redirect-cycle", "Route redirects formed a cycle");

            redirects.add(responseUrl.href);

            if (responseUrl.href !== selected) {
              releaseCandidateResources();
              selected = responseUrl.href;
              candidate = await wait(this.options.resolve(responseUrl, controller.signal));
              candidateResources = candidate;

              await wait(candidate.preload?.(controller.signal));

              params = snapshotParams(candidate.params);
              setRouteContext(responseUrl);
              query.update(responseUrl.search);
              candidateGuardsAdmitted = false;
            }
          }

          if (!candidateGuardsAdmitted) {
            const admission = await admitRouteGuards(
              candidate,
              new URL(selected),
              params,
              controller.signal,
              url.origin,
              (guard, guardContext) => wait(guard(guardContext)),
              assertCurrent,
            );

            if (admission.status === "denied") return { status: "denied", url: selected };

            if (admission.status === "redirect") {
              const currentRequestUrl = prepareUrl ?? new URL(selected);

              if (redirects.has(admission.target.href))
                throw new RenderFault(
                  "navigation-redirect-cycle",
                  "Route guards formed a redirect cycle",
                );

              redirects.add(admission.target.href);

              if (sameRouteDataRequestUri(admission.target, currentRequestUrl)) {
                guardSelectedFragment ||= admission.target.hash !== new URL(selected).hash;
                selected = admission.target.href;
                setRouteContext(admission.target);
                query.update(admission.target.search);
                candidateGuardsAdmitted = false;
                continue;
              }

              releaseCandidateResources();
              guardSelectedFragment = false;
              selected = admission.target.href;
              candidate = await wait(this.options.resolve(admission.target, controller.signal));
              candidateResources = candidate;

              await wait(candidate.preload?.(controller.signal));

              params = snapshotParams(candidate.params);
              setRouteContext(admission.target);
              query.update(admission.target.search);
              fetched = undefined;
              prepareUrl = undefined;
              responseUrlAdmitted = false;
              candidateGuardsAdmitted = false;
              continue;
            }

            candidateGuardsAdmitted = true;
          }

          if (!(await admitFinalDeparture())) return { status: "denied", url: selected };

          if (fetched) {
            if (
              loadingTarget &&
              !sameRouteDataRequestUri(new URL(loadingTarget), new URL(selected))
            )
              retireLoading();

            const finalRouteLoad = candidate.routeLoad;

            if (!finalRouteLoad || finalRouteLoad.actionRouteIds.length === 0)
              throw new RenderFault(
                "route-data-protocol",
                "The final route has no proved applicable loader program",
              );

            if (!prepareUrl)
              throw new RenderFault(
                "route-data-protocol",
                "The route-data response has no inspected URL",
              );

            routeLoadData = await wait(
              finalRouteLoad.prepare(
                fetched,
                new URL(prepareUrl.href),
                controller.signal,
                assertCurrent,
              ),
            );
            break;
          }

          const retained = await restoreRetained();

          if (!retained) retireLoading();

          const nextFetch = fetchRouteLoad(candidate, new URL(selected));

          if (!retained) await selectLoading();

          if (!nextFetch) break;

          fetched = await wait(nextFetch);
          prepareUrl = undefined;
          responseUrlAdmitted = false;
          candidateGuardsAdmitted = true;
        }
      }

      if (routeLoadData && (await restoreRetained(routeLoadData))) {
        const active = retainedActive!;
        const stage = retainedStage ?? active.prepared.prepareRouteData?.(routeLoadData.values);

        retainedStage = undefined;

        if (!stage)
          throw new RenderFault(
            "route-data-publication",
            "The retained Page cannot publish loader values",
          );

        try {
          assertCurrent();
          stage.recheck();
          stage.publish();
          assertCurrent();
        } catch (error) {
          stage.discard();
          throw error;
        }

        const committedEntry =
          override && selected === url.href
            ? override.entry
            : this.createHistoryEntry(selected, history.state, history.history);
        const appliedEntry =
          override && selected === url.href
            ? committedEntry
            : this.applyHistory(history, committedEntry);

        if (appliedEntry) {
          active.entry = appliedEntry;
          active.state = appliedEntry.state;
          active.keys.add(appliedEntry.id);
          this.notifyHistoryCommitted(appliedEntry, history.history, override === undefined);
          onHistoryCommit?.(appliedEntry, () => active.prepared.renderFailure);
        }

        installed = true;
        this.pending = undefined;

        return { status: "committed", url: selected };
      }

      const inputs = Object.freeze({ params, queryParams: query.read, signal: controller.signal });

      if (routeLoadData)
        associateRouteLoadValues(inputs, routeLoadData.values, routeLoadData.failure);

      const preparation = Promise.resolve(candidate.prepare(inputs));

      void preparation.then(
        (result) => {
          setQueryOwners(result.owners);

          if (controller.signal.aborted) result.dispose(controller.signal.reason);
        },
        () => undefined,
      );

      prepared = await wait(preparation);

      assertCurrent();

      const committed = prepared;

      if (committed.focusTarget) this.options.window.document.querySelector(committed.focusTarget);

      const previous = this.active;
      const destinationOverride = override && selected === url.href ? override : undefined;
      const committedEntry = destinationOverride
        ? destinationOverride.entry
        : this.createHistoryEntry(selected, history.state, history.history);
      const replacingCurrent =
        (history.history === "replace" || reload) &&
        previous?.entry !== undefined &&
        committedEntry?.id === previous.entry.id;
      const retainedPreviousKeys = previous
        ? [...previous.keys].filter((key) => !replacingCurrent || key !== committedEntry?.id)
        : [];

      if (replacingCurrent && previous && committedEntry) previous.keys.delete(committedEntry.id);

      const preservePrevious =
        previous?.cacheEligible !== false &&
        this.pageCache.limit > 0 &&
        previous?.entry !== undefined &&
        previous.prepared.park !== undefined &&
        previous.prepared.restore !== undefined &&
        retainedPreviousKeys.length > 0;

      recordFirstReturn(this, "outgoing-cache-decision", () => ({
        fields: {
          hasPrevious: previous !== undefined,
          preservePrevious,
          hasRetainedKeys: retainedPreviousKeys.length > 0,
        },
        tracked: previous?.entry,
      }));

      if (previous?.entry && outgoingSnapshot)
        this.presentationSnapshots.set(previous.entry.id, outgoingSnapshot);

      if (preservePrevious && previous) {
        parkedOutgoing = previous;

        previous.prepared.park?.(
          new Set(previous.prepared.owners.filter((owner) => committed.owners.includes(owner))),
        );
      }

      await wait(committed.prepareInstall?.(controller.signal));

      committed.install(
        preservePrevious && previous
          ? {
              preserving: new Set(
                previous.prepared.owners.filter((owner) => committed.owners.includes(owner)),
              ),
              disposePrevious: loadingInstalled,
            }
          : undefined,
      );

      installed = true;
      parkedOutgoing = undefined;
      setQueryOwners(committed.owners);
      const nextActive: Active = {
        url: selected,
        controller,
        prepared: committed,
        query,
        setQueryOwners,
        state: committedEntry
          ? committedEntry.state
          : destinationOverride
            ? destinationOverride.state
            : history.state,
        entry: committedEntry,
        candidate,
        params,
        keys: new Set(committedEntry ? [committedEntry.id] : []),
        park: () => committed.park?.(),
        restore: () => committed.restore?.(),
        dispose: (reason) => {
          controller.abort(reason);

          try {
            committed.dispose(reason);
          } finally {
            setQueryOwners([]);
          }
        },
      };

      this.active = nextActive;

      if (routeDataContinuation)
        this.bindRouteDataRefreshOwner(routeDataContinuation.refresh, nextActive);

      this.pending = undefined;
      let cleanupFailed = false;
      let cleanupError: unknown;

      if (previous) {
        if (preservePrevious && previous.entry) {
          try {
            const [first, ...aliases] = retainedPreviousKeys;

            this.pageCache.add(first!, previous);

            for (const key of aliases) this.pageCache.alias(key, previous);
          } catch (error) {
            cleanupFailed = true;
            cleanupError = error;
          }
        } else {
          const reason = new RenderFault("navigation-replaced", "The route was replaced");

          abortActiveRoute(previous, reason);

          try {
            disposeActiveRoute(previous, reason, new Set(committed.owners));
          } catch (error) {
            cleanupFailed = true;
            cleanupError = error;
          }
        }
      }

      const appliedEntry = destinationOverride
        ? committedEntry
        : this.applyHistory(history, committedEntry);

      if (appliedEntry && this.active) {
        this.active.entry = appliedEntry;
        this.active.state = appliedEntry.state;
      }

      const restoringHistory =
        destinationOverride !== undefined ||
        (options.history === "none" && this.options.window.location.href === selected);
      const restoration =
        restoringHistory && committedEntry
          ? this.presentationSnapshots.get(committedEntry.id)
          : undefined;

      const readRenderFailure = () => committed.renderFailure;
      const presentationRoute =
        guardSelectedFragment && new URL(selected).hash !== "" && deferPresentation === undefined
          ? { ...committed, focusTarget: undefined, scroll: undefined }
          : committed;

      present(
        () => this.presentation.commit(presentationRoute, selected, interaction, restoration),
        readRenderFailure,
      );

      if (appliedEntry) {
        this.notifyHistoryCommitted(
          appliedEntry,
          history.history,
          destinationOverride === undefined,
        );

        onHistoryCommit?.(appliedEntry, readRenderFailure);
      }

      if (cleanupFailed) throw cleanupError;

      return { status: "committed", url: selected };
    } catch (error) {
      if (
        controller.signal.aborted &&
        !installed &&
        (error === controller.signal.reason || error === undefined)
      )
        return { status: "cancelled", url: url.href };

      transactionFailed = true;
      transactionFailure = error;
      throw error;
    } finally {
      const shouldRestoreAfterCancellation = this.restoreAfterCancellation === controller;
      const stillCurrent =
        !this.disposed &&
        (shouldRestoreAfterCancellation ||
          (this.pending === controller && this.navigationRevision === revision));

      if (shouldRestoreAfterCancellation) this.restoreAfterCancellation = undefined;

      const cleanupErrors = cleanup.failures;
      const clean = (invoke: () => void): void => {
        try {
          invoke();
        } catch (error) {
          cleanupErrors.push(error);
        }
      };

      clean(() => controller.signal.removeEventListener("abort", resolveCancelled));

      if (abortFromExternal)
        clean(() => externalSignal?.removeEventListener("abort", abortFromExternal));

      clean(releaseCandidateResources);
      clean(() => retainedStage?.discard());

      if (this.pending === controller) this.pending = undefined;

      if (!installed && !departureAdmitted) {
        clean(() =>
          controller.abort(new RenderFault("navigation-cancelled", "The candidate did not commit")),
        );

        clean(() => prepared?.dispose(controller.signal.reason));
        clean(() =>
          loadingPrepared?.dispose(
            controller.signal.reason,
            new Set([
              ...(parkedOutgoing?.prepared.owners ?? []),
              ...(this.active?.prepared.owners ?? []),
            ]),
          ),
        );

        // Only the current transaction may resume the route it parked.
        if (stillCurrent) clean(() => parkedOutgoing?.prepared.restore?.());
      }

      if (cleanupErrors.length) {
        if (transactionFailed)
          // oxlint-disable-next-line no-unsafe-finally -- Preserve the navigation and cleanup failures.
          throw new AggregateError(
            [transactionFailure, ...cleanupErrors],
            "Navigation and cleanup failed",
          );

        // oxlint-disable-next-line no-unsafe-finally -- Report the cleanup failure after navigation.
        if (cleanupErrors.length === 1) throw cleanupErrors[0];

        // oxlint-disable-next-line no-unsafe-finally -- Report every cleanup failure after navigation.
        throw new AggregateError(cleanupErrors, "Navigation cleanup failed");
      }
    }
  }

  private navigateFromHistory(
    entry: BrowserHistoryEntry,
    signal: AbortSignal,
  ): Promise<{
    status: "committed" | "denied" | "cancelled";
    url: string;
    afterCommit?: () => void;
    readRenderFailure?: RouteRenderFailureReader;
  }> {
    try {
      return this.trackDevelopmentNavigation(() => this.navigateFromHistoryCore(entry, signal));
    } catch (cause) {
      return Promise.reject(cause);
    }
  }

  private async navigateFromHistoryCore(
    entry: BrowserHistoryEntry,
    signal: AbortSignal,
  ): Promise<{
    status: "committed" | "denied" | "cancelled";
    url: string;
    afterCommit?: () => void;
    readRenderFailure?: RouteRenderFailureReader;
  }> {
    recordFirstReturn(this, "route-history-enter", () => ({ fields: { aborted: signal.aborted } }));

    if (signal.aborted) return { status: "cancelled", url: entry.url };

    const tracked =
      entry.history ??
      this.history.read(entry.url, entry.state) ??
      (entry.key.startsWith("hesperia-") ? this.history.read(entry.url) : undefined);

    recordFirstReturn(this, "route-history-tracked", () => ({
      fields: { found: tracked !== undefined },
      tracked,
    }));

    const override = {
      url: entry.url,
      entry: tracked,
      state: tracked ? tracked.state : entry.state,
    };
    let afterCommit: (() => void) | undefined;
    let readRenderFailure: RouteRenderFailureReader | undefined;

    try {
      const result = await this.navigateCore(
        entry.url,
        { history: "none", state: override.state },
        override,
        signal,
        new Set<string>(),
        (commit, readFailure) => {
          afterCommit = commit;
          readRenderFailure = readFailure;
        },
      );

      recordFirstReturn(this, "route-history-result", () => ({
        fields: {
          status: result.status,
          hasAfterCommit: afterCommit !== undefined,
        },
      }));

      return { ...result, afterCommit, readRenderFailure };
    } catch (error) {
      if (signal.aborted) return { status: "cancelled", url: entry.url };

      throw error;
    }
  }

  /** @internal Handle an admitted same-document Navigation API event. */
  async handleNavigationEvent(
    event: NavigateEvent,
    afterCommit: (commit: () => void, readRenderFailure?: RouteRenderFailureReader) => void,
  ): Promise<{
    readonly status: "committed" | "denied" | "cancelled";
    readonly url: string;
    readonly reason?: unknown;
  }> {
    const destination = event.destination;

    if (destination.url === null)
      return { status: "cancelled", url: this.options.window.location.href };

    const result = await this.navigateFromHistory(
      {
        key: destination.key,
        index: destination.index,
        url: destination.url,
        state: destination.getState(),
      },
      event.signal,
    );

    if (result.afterCommit) afterCommit(() => result.afterCommit?.(), result.readRenderFailure);

    return {
      status: result.status,
      url: result.url,
    };
  }

  /** @internal Connect the History-based Navigation facade to committed Router outcomes. */
  observeHistory(observer: NavigationHistoryObserver): () => void {
    if (this.disposed) throw new RenderFault("disposed", "The router was disposed");

    this.historyObservers.add(observer);

    const remove = () => {
      this.historyObservers.delete(observer);

      this.listeners.delete(remove);
    };

    this.listeners.add(remove);

    return remove;
  }

  private notifyHistoryCommitted(
    entry: HistoryEntry,
    disposition: "push" | "replace" | "none",
    reportRouteCommit = true,
  ): void {
    const browserEntry = browserHistoryEntry(entry);

    this.historyNavigation?.notifyCommitted(browserEntry);

    if (reportRouteCommit)
      for (const observer of this.historyObservers)
        observer.entryCommitted(browserEntry, disposition);
  }

  /** @internal Install Back/Forward handling after generated startup has committed its first route. */
  installHistoryNavigation(
    mountPath = "/",
    isDocumentHandoff?: (event: NavigateEvent) => boolean,
  ): () => void {
    if (this.disposed) throw new RenderFault("disposed", "The router was disposed");

    if (this.historyNavigation) return () => this.historyNavigation?.dispose();

    const normalizedMount = normalizeMountPath(mountPath);
    const adapter = installBrowserHistory({
      window: this.options.window,
      ownsDocumentEvent: isDocumentHandoff,
      canNavigate: (entry, event) => {
        if (this.disposed) return false;

        const target = new URL(entry.url, this.options.window.location.href);

        if (requiresDevelopmentReload(this.options.window, target)) return false;

        if (event.navigationType !== "traverse") return true;

        return (
          target.origin === this.options.window.location.origin &&
          isWithinMount(target.pathname, normalizedMount)
        );
      },
      readEntry: (url) => {
        const entry = this.history.read(url);

        return entry ? browserHistoryEntry(entry) : undefined;
      },
      onTraverse: (entry, signal) => this.navigateFromHistory(entry, signal),
      onTraversalAccepted: (entry) => {
        for (const observer of this.historyObservers) observer.traversalAccepted(entry);
      },
      onCommit: (entry, result) => {
        recordFirstReturn(this, "adapter-commit", () => ({ tracked: entry.history }));
        this.historyNavigation?.notifyCommitted(entry);

        for (const observer of this.historyObservers)
          observer.traversalCommitted(entry, result?.readRenderFailure);
      },
      onTraversalRejected: (entry, error) => {
        for (const observer of this.historyObservers) observer.traversalRejected(entry, error);
      },
      onError: this.options.onError,
    });

    this.historyNavigation = adapter;

    bindFirstReturn(this, adapter);

    const remove = () => {
      if (this.historyNavigation === adapter) {
        this.historyNavigation = undefined;

        adapter.dispose();
      }

      this.listeners.delete(remove);
    };

    this.listeners.add(remove);

    return remove;
  }

  /**
   * Merge one query key in place, retaining page owners and applying only the requested history change.
   * A string replaces the key's values, an array preserves its supplied value order, and null removes it.
   * This cancels pending navigation and publishes a new immutable query snapshot to the active page.
   */
  updateQuery(
    name: string,
    value: string | readonly string[] | null,
    options: NavigationOptions,
  ): void {
    if (!this.active || this.disposed)
      throw new RenderFault("navigation-inactive", "Query updates require an active route");

    this.revokeRouteDataRefresh(
      new RenderFault("navigation-superseded", "A query update superseded route-data refresh"),
    );
    this.navigationRevision++;
    this.invalidateRouteReplacement();
    this.restoreAfterCancellation = this.pending;

    this.pending?.abort(
      new RenderFault("navigation-superseded", "A query update superseded the pending navigation"),
    );

    const url = new URL(this.active.url);

    url.searchParams.delete(name);

    if (typeof value === "string") url.searchParams.append(name, value);
    else if (value) for (const item of value) url.searchParams.append(name, item);

    const suppliedState = Object.prototype.hasOwnProperty.call(options, "state")
      ? options.state
      : null;

    if (this.active.entry)
      this.presentationSnapshots.set(this.active.entry.id, this.presentation.capture());

    const state = structuredClone(suppliedState);
    const entry = this.createHistoryEntry(url.href, state, options.history);

    this.applyHistory(options, entry);

    this.active.url = url.href;
    this.active.state = entry ? entry.state : state;
    this.active.entry = entry;

    if (entry) this.active.keys.add(entry.id);

    this.active.query.update(url.search);

    if (entry) this.notifyHistoryCommitted(entry, options.history);
  }

  /**
   * Intercept ordinary same-origin primary-button links while preserving native modified, download, and other-target behavior.
   * @returns An idempotent listener removal function. Disposing the router also removes the listener.
   */
  listenToLinks(mountPath = "/", onPublicFile?: (url: URL) => boolean): () => void {
    if (this.disposed) throw new RenderFault("disposed", "The router was disposed");

    const normalizedMount = normalizeMountPath(mountPath);
    const document = this.options.window.document;

    const listener = (event: MouseEvent) => {
      if (
        this.disposed ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;

      const anchor = event
        .composedPath()
        .find(
          (node) =>
            typeof node === "object" &&
            node !== null &&
            "nodeType" in node &&
            node.nodeType === 1 &&
            "localName" in node &&
            node.localName === "a",
        ) as HTMLAnchorElement | undefined;

      if (!anchor || !anchor.hasAttribute("href") || anchor.hasAttribute("download")) return;

      const target =
        anchor.getAttribute("target") ??
        document.querySelector("base[target]")?.getAttribute("target");

      if (target && target.toLowerCase() !== "_self") return;

      let url: URL;

      try {
        url = new URL(anchor.getAttribute("href")!, anchor.baseURI);
      } catch {
        return;
      }

      if (
        url.origin !== this.options.window.location.origin ||
        (url.protocol !== "http:" && url.protocol !== "https:")
      )
        return;

      if (!isWithinMount(url.pathname, normalizedMount)) return;

      if (onPublicFile?.(url)) {
        event.preventDefault();

        return;
      }

      if (url.href === this.options.window.location.href && url.href.includes("#")) return;

      event.preventDefault();

      void this.navigate(url, { history: "push" }).catch((error: unknown) => {
        if (this.options.onError) this.options.onError(error);
        else
          queueMicrotask(() => {
            throw error;
          });
      });
    };

    document.addEventListener("click", listener);

    const remove = () => {
      document.removeEventListener("click", listener);

      this.listeners.delete(remove);
    };

    this.listeners.add(remove);

    return remove;
  }

  /** Cancel only pending navigation, preserving the committed page and its history entry. */
  cancel(reason: unknown = new RenderFault("navigation-cancelled", "Navigation cancelled")): void {
    this.revokeRouteDataRefresh(reason);
    this.navigationRevision++;
    this.restoreAfterCancellation = this.pending;

    this.pending?.abort(reason);
  }

  /** Cancel pending intent and release the committed route exactly once. */
  dispose(reason?: unknown): void {
    this[reserveDisposal](reason)?.();
  }

  [reserveDisposal](
    reason?: unknown,
    retain?: (completion: Promise<void>) => void,
  ): (() => void) | undefined {
    if (this.disposed) return undefined;

    this.disposed = true;
    this.navigationRevision++;
    this.restoreAfterCancellation = undefined;

    // A replaced intent may still be unwinding. Join every live cleanup,
    // without waiting for an authored page that depends on cancellation.
    if (retain && this.navigationCleanups.size) {
      const pending: Promise<void>[] = [];

      for (const cleanup of this.navigationCleanups) {
        cleanup.retirement = Promise.withResolvers<void>();
        pending.push(cleanup.retirement.promise);
      }

      const retirement = joinNavigationCleanup(pending);

      void retirement.catch(() => undefined);
      retain(retirement);
    }

    let started = false;

    return () => {
      if (started) return;

      started = true;
      this.finishDisposal(reason);
    };
  }

  private finishDisposal(reason: unknown = new RenderFault("disposed", "Router disposed")): void {
    const cleanupErrors: unknown[] = [];
    const release = (run: () => void) => {
      try {
        run();
      } catch (error) {
        cleanupErrors.push(error);
      }
    };

    release(() => this.revokeRouteDataRefresh(reason));
    release(() => this.invalidateRouteReplacement(reason));
    this.restoreAfterCancellation = undefined;

    for (const remove of this.listeners) release(remove);

    this.listeners.clear();
    release(() => this.presentation.dispose());
    release(() => this.pending?.abort(reason));
    release(() => this.historyNavigation?.dispose());
    this.historyNavigation = undefined;
    this.presentationSnapshots.clear();
    const active = this.active;

    this.active = undefined;

    if (active) {
      release(() => abortActiveRoute(active, reason));
      release(() => disposeActiveRoute(active, reason));
    }

    release(() => this.pageCache.clear(reason));
    release(() => this.history.release());

    if (cleanupErrors.length === 1) throw cleanupErrors[0];

    if (cleanupErrors.length > 1) throw new AggregateError(cleanupErrors, "Router disposal failed");
  }

  private createHistoryEntry(
    url: string,
    state: unknown,
    disposition: NavigationOptions["history"],
  ): HistoryEntry | undefined {
    return this.history.create(url, state, disposition);
  }

  private applyHistory(
    options: NavigationOptions,
    entry: HistoryEntry | undefined,
  ): HistoryEntry | undefined {
    if (!entry) return undefined;

    return this.history.apply(entry, options.history);
  }
}
