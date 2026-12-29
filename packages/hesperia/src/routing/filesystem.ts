import { resolveAppConfiguration, type AppConfiguration } from "../application.ts";
import {
  componentPreservationFor,
  defineComponent,
  hasFrameworkPageInput,
  type Component,
} from "../runtime/components.ts";
import type { RuntimeRoot } from "../runtime/dom.ts";
import type {
  DevelopmentMemberRetention,
  DevelopmentModuleUsePort,
  DevelopmentRetentionRoot,
  DevelopmentStartupOrLoaderPermit,
} from "../runtime/development-retention.ts";
import { RenderFault } from "../runtime/owner.ts";
import type {
  CompiledRouteCompositionFacts,
  CompiledUpdateFacts,
  RetainedRuntimeEntry,
} from "../runtime/compatible-facts.ts";
import type {
  Base,
  InertRouteLoader,
  LiveRouteBase,
  PrivateRouteLifecycle,
  RouteRemountLease,
} from "../runtime/update-protocol.ts";
import type {
  InternalStyleRuntime,
  PreparedStyleGroupLease,
  StyleCompositionId,
} from "../runtime/style.ts";
import type {
  RouteTable,
  RouteTableGuardModule,
  RouteTableModule,
  RouteTableNode,
  RouteTableRouteLoadProgram,
} from "./route-table.ts";
import { matchNotFound, matchRoute, type RouteManifest, type RouteParams } from "./manifest.ts";
import {
  Router,
  type CurrentRouteReplacement,
  type PreparedRoute,
  type RouteCandidate,
  type RouteGuard,
  type RouteInputs,
} from "./navigation.ts";
import { isWithinMount, normalizeMountPath } from "./navigation-url.ts";
import { decodeResumeGraph } from "../runtime/resume.ts";
import {
  routeLoadFailureForInputs,
  type MatchedRouteLoadValueV1,
  type RouteLoadFetchResultV1,
} from "../runtime/route-data.ts";
import { bindDevelopmentRouteMatcher } from "./development.ts";
import {
  boundarySlot,
  type RouteHost,
  type RouteHostModule,
  type RouteHostReplacement,
  type RouteHostStyles,
} from "./route-host.ts";

/** Runtime dependencies used by the generated filesystem router. */
export interface FilesystemRouterConfiguration extends AppConfiguration {
  readonly pageCacheSize?: number;
}

const emptyRoute = defineComponent(() => null);
const emptyNode = {};

interface TableMatch {
  readonly leaf: RouteTableNode;
  readonly chain: readonly RouteTableNode[];
  readonly params: RouteParams;
}

/** @internal The real filesystem match retained for initial route adoption. */
export interface MatchedFilesystemComposition {
  readonly routeId: string;
  readonly params: RouteParams;
  readonly chain: readonly RouteTableNode[];
  readonly notFound: boolean;
  readonly layouts: readonly RouteHostModule[];
  readonly page: RouteHostModule;
  readonly styleCompositionId?: StyleCompositionId;
  readonly styles?: RouteHostStyles;
}

interface FilesystemCandidateMatch {
  readonly match: TableMatch;
  readonly notFound: boolean;
  readonly layouts: readonly RouteHostModule[];
  readonly styleCompositionId?: StyleCompositionId;
  /** Exact route-table node for the selected nearest loading definition. */
  loadingNode?: object;
  pageDefinition?: Component<unknown>;
  loadingDefinition?: Component<unknown>;
  selectedDefinition?: Component<unknown>;
  loadPage(): Promise<Component<unknown>>;
  prepareStyles(signal: AbortSignal): Promise<RouteHostStyles | undefined>;
  prepareLoadingStyles(signal: AbortSignal): Promise<RouteHostStyles | undefined>;
  prepareReplacement(
    inputs: RouteInputs,
    replacement: {
      readonly base: RouteHostReplacement;
      readonly cut: number;
      readonly selectedError?: { readonly node: object; readonly value: unknown };
    },
  ): Promise<PreparedRoute>;
}

const filesystemMatches = new WeakMap<RouteCandidate, FilesystemCandidateMatch>();

interface FilesystemModuleUseContext {
  readonly port: DevelopmentModuleUsePort;
  readonly permit: DevelopmentStartupOrLoaderPermit;
  readonly retention?: {
    readonly root: DevelopmentRetentionRoot;
    readonly member: DevelopmentMemberRetention;
    readonly assetAttemptId: string;
  };
}

interface FilesystemUpdateAuthority {
  table: RouteTable;
  nodes: Map<string, object>;
  retained: Map<string, RouteHostModule>;
  compositions: readonly CompiledRouteCompositionFacts[];
  loader?: InertRouteLoader;
  moduleUse?: FilesystemModuleUseContext;
  readonly mountPath: string;
}

const filesystemUpdates = new WeakMap<Router, FilesystemUpdateAuthority>();

function tableNodes(table: RouteTable): Map<string, object> {
  const nodes = new Map<string, object>();
  const visit = (node: RouteTableNode): void => {
    if (nodes.has(node.id)) return;

    nodes.set(node.id, node);

    for (const child of node.children) visit(child);
  };

  visit(table.root);

  for (const node of table.routes) visit(node);

  return nodes;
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

const routeLoadDataAccept = "application/vnd.hesperia.route-data+json;version=1";

function sameRouteLoadProgram(
  left: RouteTableRouteLoadProgram,
  right: RouteTableRouteLoadProgram,
): boolean {
  return (
    left.view === right.view &&
    left.routeId === right.routeId &&
    left.actionRouteIds.length === right.actionRouteIds.length &&
    left.actionRouteIds.every((routeId, index) => routeId === right.actionRouteIds[index])
  );
}

function sameRouteLoadPrograms(
  left: readonly RouteTableRouteLoadProgram[],
  right: readonly RouteTableRouteLoadProgram[],
): boolean {
  return (
    left.length === right.length &&
    left.every((program, index) => {
      const other = right[index];

      return !!other && sameRouteLoadProgram(program, other);
    })
  );
}

function routeLoadProgramFor(
  table: RouteTable,
  view: RouteTableRouteLoadProgram["view"],
  routeId: string,
):
  | {
      readonly program: RouteTableRouteLoadProgram;
      readonly buildIdentity: string;
      readonly renderIdentity: string;
    }
  | undefined {
  const sourcePrograms = table.routeLoadPrograms;
  const capability = table.routeDataCapability;

  if (
    !sourcePrograms ||
    !capability ||
    !sameRouteLoadPrograms(sourcePrograms, capability.routeLoadPrograms)
  )
    return;

  const selected = sourcePrograms.filter(
    (program) => program.view === view && program.routeId === routeId,
  );

  if (selected.length !== 1 || selected[0]!.actionRouteIds.length === 0) return;

  return {
    program: selected[0]!,
    buildIdentity: capability.buildIdentity,
    renderIdentity: capability.renderIdentity,
  };
}

function isDataRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactDataFields(
  value: unknown,
  expected: readonly string[],
): value is Record<string, unknown> {
  if (!isDataRecord(value)) return false;

  const keys = Reflect.ownKeys(value);

  return (
    keys.length === expected.length &&
    keys.every((key) => {
      if (typeof key !== "string" || !expected.includes(key)) return false;

      const descriptor = Object.getOwnPropertyDescriptor(value, key);

      return !!descriptor && descriptor.enumerable && "value" in descriptor;
    })
  );
}

function routeLoadFault(kind: string, message: string, cause?: unknown): RenderFault {
  const fault = new RenderFault(kind, message);

  if (cause !== undefined) Object.defineProperty(fault, "cause", { value: cause });

  return fault;
}

function hasRouteLoadMediaType(value: string | null): boolean {
  if (!value) return false;

  const [mediaType, ...parameters] = value.split(";").map((part) => part.trim().toLowerCase());

  return (
    mediaType === "application/vnd.hesperia.route-data+json" && parameters.includes("version=1")
  );
}

function applicationPathname(url: URL, mountPath: string): string | undefined {
  if (!isWithinMount(url.pathname, mountPath)) return undefined;

  return mountPath === "/" ? url.pathname : url.pathname.slice(mountPath.length) || "/";
}

/** @internal Use the original resolver's matched module closures without matching or preparing again. */
export async function filesystemCompositionForResume(
  candidate: RouteCandidate,
  signal: AbortSignal,
): Promise<MatchedFilesystemComposition> {
  const selected = filesystemMatches.get(candidate);

  if (!selected)
    throw new RenderFault(
      "route-adoption",
      "The current document has no captured filesystem match",
    );

  const definition = await selected.loadPage();

  if (signal.aborted) throw signal.reason;

  const styles = await selected.prepareStyles(signal);

  if (signal.aborted) {
    styles?.release();

    throw signal.reason;
  }

  const page = pageModule(selected.match.leaf, definition);

  return {
    routeId: selected.match.leaf.id,
    params: selected.match.params,
    chain: selected.match.chain,
    notFound: selected.notFound,
    layouts: selected.layouts,
    page: {
      ...page,
      ...(selected.loadingDefinition && selected.loadingNode
        ? { loading: selected.loadingDefinition, loadingNode: selected.loadingNode }
        : {}),
    },
    ...(selected.styleCompositionId ? { styleCompositionId: selected.styleCompositionId } : {}),
    ...(styles ? { styles } : {}),
  };
}

function assertComponent(value: unknown, filename: string): Component<unknown> {
  if (typeof value !== "function")
    throw new RenderFault(
      "route-module",
      `Route module ${filename} must default-export a component`,
    );

  return value as Component<unknown>;
}

async function loadComponent(
  module: RouteTableModule,
  signal: AbortSignal,
  moduleUse?: FilesystemModuleUseContext,
  prepareModule?: (filename: string) => void,
): Promise<Component<unknown>> {
  if (!moduleUse) prepareModule?.(module.filename);

  const value = await (moduleUse
    ? Reflect.apply(module.load, module, [moduleUse.port, moduleUse.permit])
    : module.load());

  if (signal.aborted) throw signal.reason;

  return assertComponent(value, module.filename);
}

function routeModules(
  match: TableMatch,
  definitions: ReadonlyMap<RouteTableNode, Component<unknown>>,
  errors: ReadonlyMap<RouteTableNode, Component<unknown>>,
  errorStyleKeys: ReadonlyMap<string, string>,
): RouteHostModule[] {
  const modules: RouteHostModule[] = [];

  for (let index = 0; index < match.chain.length; index++) {
    const node = match.chain[index]!;
    const definition = definitions.get(node);
    const fallback = errors.get(node);

    if (definition && node.files.layout)
      modules.push({
        node,
        definition,
        error: fallback,
        props: (inputs) => ({
          ...(hasFrameworkPageInput(definition, "params") ? { params: inputs.params } : {}),
          ...(hasFrameworkPageInput(definition, "queryParams")
            ? { queryParams: inputs.queryParams }
            : {}),
        }),
        ...(errorStyleKeys.has(node.id) ? { errorStyleKey: errorStyleKeys.get(node.id)! } : {}),
      });
    else if (fallback)
      modules.push({
        node,
        definition: boundarySlot as Component<unknown>,
        error: fallback,
        ...(errorStyleKeys.has(node.id) ? { errorStyleKey: errorStyleKeys.get(node.id)! } : {}),
      });
  }

  return modules;
}

async function loadGuard(
  module: RouteTableGuardModule,
  signal: AbortSignal,
  moduleUse?: FilesystemUpdateAuthority["moduleUse"],
  prepareModule?: (filename: string) => void,
): Promise<RouteGuard> {
  if (!moduleUse) prepareModule?.(module.filename);

  const value = await (moduleUse
    ? Reflect.apply(module.load, module, [moduleUse.port, moduleUse.permit])
    : module.load());

  if (signal.aborted) throw signal.reason;

  const guard =
    value && typeof value === "object" && "default" in value
      ? (value as { default?: unknown }).default
      : value;

  if (typeof guard !== "function")
    throw new RenderFault(
      "route-guard",
      `Client guard ${module.filename} must default-export a function`,
    );

  return guard as RouteGuard;
}

function pageModule(node: RouteTableNode, definition: Component<unknown>): RouteHostModule {
  return {
    node,
    definition,
    props: (inputs) => ({ params: inputs.params, queryParams: inputs.queryParams }),
  };
}

function routeMatch(
  table: RouteTable,
  url: URL,
  mountPath: string,
): { match: TableMatch; notFound: boolean } | null {
  if (!isWithinMount(url.pathname, mountPath)) return null;

  const manifest = table as unknown as RouteManifest;
  const routeUrl = new URL(url.href);

  if (mountPath !== "/") routeUrl.pathname = routeUrl.pathname.slice(mountPath.length) || "/";

  const ordinary = matchRoute(manifest, routeUrl);

  if (ordinary) return { match: ordinary as unknown as TableMatch, notFound: false };

  const fallback = matchNotFound(manifest, routeUrl);

  return fallback ? { match: fallback as unknown as TableMatch, notFound: true } : null;
}

/** Create the browser Router over the generated conventional route table. */
export function createFilesystemRouter(
  window: Window,
  runtime: RuntimeRoot,
  host: RouteHost,
  table: RouteTable,
  configuration: FilesystemRouterConfiguration = resolveAppConfiguration({}),
  styleRuntime?: InternalStyleRuntime,
  mountPath = "/",
  startup: {
    readonly adoption?: boolean;
    readonly prepareModule?: ((filename: string) => void) | undefined;
  } = {},
  moduleUse?: FilesystemUpdateAuthority["moduleUse"],
): Router {
  const normalizedMount = normalizeMountPath(mountPath);
  const authority: FilesystemUpdateAuthority = {
    table,
    nodes: tableNodes(table),
    retained: new Map(),
    compositions: [],
    moduleUse,
    mountPath: normalizedMount,
  };
  const selectRoute = (url: URL) => routeMatch(authority.table, url, normalizedMount);

  const resolve = async (url: URL, signal: AbortSignal): Promise<RouteCandidate> => {
    const selected = selectRoute(url);

    if (!selected)
      return {
        params: Object.freeze({}),
        prepare: () => {
          throw new RenderFault("route-not-found", `No route matched ${url.pathname}`);
        },
      };

    const { match, notFound } = selected;
    const layoutDefinitions = new Map<RouteTableNode, Component<unknown>>();

    await Promise.all(
      match.chain.map(async (node) => {
        if (!node.files.layout) return;

        const retained = authority.retained.get(node.id);

        layoutDefinitions.set(
          node,
          retained?.definition ??
            (await loadComponent(
              node.files.layout,
              signal,
              authority.moduleUse,
              startup.prepareModule,
            )),
        );
      }),
    );

    const errorDefinitions = new Map<RouteTableNode, Component<unknown>>();

    await Promise.all(
      match.chain.map(async (node) => {
        const module = node.files.error;

        if (module)
          errorDefinitions.set(
            node,
            authority.retained.get(node.id)?.error ??
              (await loadComponent(module, signal, authority.moduleUse, startup.prepareModule)),
          );
      }),
    );

    const viewStyles = notFound ? match.leaf.viewStyles?.notFound : match.leaf.viewStyles?.page;
    const errorStyleKeys = new Map(
      (viewStyles?.errors ?? []).map(({ boundaryNodeId }) => [boundaryNodeId, boundaryNodeId]),
    );
    const identities = new Map<object, object>(
      match.chain.map((node) => [node, authority.nodes.get(node.id) ?? node]),
    );
    const layouts = routeModules(match, layoutDefinitions, errorDefinitions, errorStyleKeys).map(
      (module) => ({ ...module, node: identities.get(module.node) ?? module.node }),
    );
    const guards: RouteGuard[] = [];

    for (const node of match.chain) {
      if (node.files.guard)
        guards.push(
          await loadGuard(node.files.guard, signal, authority.moduleUse, startup.prepareModule),
        );
    }

    const loadingNode = match.chain
      .slice()
      .reverse()
      .find((node) => node.files.loading);
    const loading = loadingNode?.files.loading;
    const loadingDefinition = loading
      ? await loadComponent(loading, signal, authority.moduleUse, startup.prepareModule)
      : undefined;
    const loadingComposition = viewStyles?.loading;
    const styleRecords = new Map<
      StyleCompositionId,
      { head: HTMLHeadElement; lease: PreparedStyleGroupLease; references: number }
    >();
    let stylesPrepared = false;
    let stylePreloadFailed = false;
    let baseStylesReleased = false;

    const releaseStyleReference = (compositionId: StyleCompositionId): void => {
      const record = styleRecords.get(compositionId);

      if (!record) return;

      record.references--;

      if (record.references === 0) {
        record.lease.release();

        styleRecords.delete(compositionId);
      }
    };

    const releaseBaseStyles = (): void => {
      if (baseStylesReleased) return;

      baseStylesReleased = true;

      if (loadingComposition) releaseStyleReference(loadingComposition);
    };

    const ensureStyles = async (compositionId: StyleCompositionId, nextSignal?: AbortSignal) => {
      if (!styleRuntime)
        throw new RenderFault(
          "style-runtime",
          "Generated route CSS metadata requires a style runtime bound to the root shell",
        );

      const head = runtime.context.document.head;
      const current = styleRecords.get(compositionId);

      if (current?.head === head) return current;

      const lease = await styleRuntime.prepareInstalledHead(compositionId, head, nextSignal);

      if (stylePreloadFailed || nextSignal?.aborted) {
        lease.release();

        throw (
          nextSignal?.reason ??
          new RenderFault("style-preload", "Stylesheet preparation was abandoned")
        );
      }

      const record = {
        head,
        lease,
        references: current?.references ?? 0,
      };

      styleRecords.set(compositionId, record);

      current?.lease.release();

      return record;
    };

    const createRouteStyles = async (
      defaultComposition: StyleCompositionId | undefined,
      nextSignal: AbortSignal,
    ): Promise<RouteHostStyles | undefined> => {
      if (!viewStyles || !defaultComposition) return undefined;

      if (defaultComposition === loadingComposition && !stylesPrepared)
        throw new RenderFault("style-preload", "Loading styles were not prepared before admission");

      const errors = new Map(
        viewStyles.errors.map(({ boundaryNodeId, compositionId }) => [
          boundaryNodeId,
          compositionId,
        ]),
      );
      const held = new Set<StyleCompositionId>();

      const retain = async (
        compositionId: StyleCompositionId,
        signal = nextSignal,
      ): Promise<void> => {
        const record = await ensureStyles(compositionId, signal);

        if (held.has(compositionId)) return;

        record.references++;

        held.add(compositionId);
      };

      await retain(defaultComposition);

      let released = false;

      const selectedComposition = (selection?: string): StyleCompositionId => {
        if (selection === undefined) return defaultComposition;

        const composition = errors.get(selection);

        if (!composition)
          throw new RenderFault(
            "style-composition",
            `No error stylesheet composition exists for route boundary ${selection}`,
          );

        return composition;
      };

      return {
        async prepareRestore(selection, nextSignal) {
          if (released)
            throw new RenderFault("style-lease", "A released route style lease cannot restore");

          await retain(selectedComposition(selection), nextSignal);
        },

        activate(selection) {
          if (released)
            throw new RenderFault("style-lease", "A released route style lease cannot activate");

          const record = styleRecords.get(selectedComposition(selection));

          if (!record)
            throw new RenderFault(
              "style-composition",
              `The selected route stylesheet composition ${selectedComposition(selection)} is unavailable`,
            );

          record.lease.activate(runtime.owner);
        },

        release() {
          if (released) return;

          released = true;

          for (const compositionId of held) releaseStyleReference(compositionId);
        },
      };
    };

    let selectedMatch!: FilesystemCandidateMatch;

    const loadPage = () => {
      const module = notFound ? match.leaf.files.notFound : match.leaf.files.page;

      if (!module)
        throw new RenderFault("route-page", `Route ${match.leaf.pattern} has no page module`);

      return loadComponent(module, signal, authority.moduleUse, startup.prepareModule).then(
        (definition) => {
          selectedMatch.pageDefinition = definition;

          return definition;
        },
      );
    };

    const makeRoute = async (
      inputs: RouteInputs,
      page: RouteHostModule,
      defaultComposition: StyleCompositionId | undefined,
      replacement?: { readonly base: RouteHostReplacement; readonly cut: number },
      selection?: { readonly layouts: readonly RouteHostModule[]; readonly error: unknown },
    ): Promise<ReturnType<RouteHost["prepare"]>> => {
      const styles = await createRouteStyles(defaultComposition, inputs.signal);
      let prepared: ReturnType<RouteHost["prepare"]> & { readonly ready?: Promise<void> };

      try {
        prepared = host.prepare(
          {
            layouts: selection?.layouts ?? layouts,
            page: { ...page, node: identities.get(page.node) ?? page.node },
            inputs,
            selectedPageRouteNodeId: match.leaf.id,
            ...(styles ? { styles } : {}),
            ...(selection ? { selectedError: { value: selection.error } } : {}),
          },
          replacement,
        ) as typeof prepared;
        // Terminal route metadata waits for an async page boundary to settle.
        if (!replacement) await prepared.ready;
        return prepared;
      } catch (error) {
        try {
          styles?.release();
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], "Route style cleanup failed");
        }

        throw error;
      }
    };

    const preparePage = async (
      inputs: RouteInputs,
      replacement?: { readonly base: RouteHostReplacement; readonly cut: number },
    ) =>
      makeRoute(
        inputs,
        {
          ...pageModule(match.leaf, await loadPage()),
          loading: loading ? loadingDefinition! : emptyRoute,
          loadingNode: loadingNode ? (identities.get(loadingNode) ?? loadingNode) : emptyNode,
        },
        viewStyles?.destination,
        replacement,
      );

    const prepareLoaderFailure = async (
      inputs: RouteInputs,
      failure: NonNullable<ReturnType<typeof routeLoadFailureForInputs>>,
    ): Promise<PreparedRoute> => {
      const failedIndex = match.chain.findIndex((node) => node.id === failure.producingRouteId);

      if (failedIndex < 0)
        throw new RenderFault(
          "route-loader-outcome",
          "The loader failure has no matched producing route",
        );

      const boundary = layouts
        .map((module) => ({
          module,
          routeIndex: match.chain.findIndex(
            (node) => node.id === (module.node as { id?: unknown }).id,
          ),
        }))
        .filter(
          ({ module, routeIndex }) => module.error && routeIndex >= 0 && routeIndex <= failedIndex,
        )
        .sort((left, right) => right.routeIndex - left.routeIndex)[0]?.module;

      if (!boundary?.error) throw failure.error;

      const boundaryIndex = layouts.findIndex((module) => module.node === boundary.node);
      const declarationNode = match.chain.find(
        (node) => node.id === (boundary.node as { id?: unknown }).id,
      );
      const errorStyles = viewStyles?.errors.find(
        (entry) => entry.boundaryNodeId === declarationNode?.id,
      )?.compositionId;

      selectedMatch.selectedDefinition = boundary.error;

      return makeRoute(
        inputs,
        {
          node: boundary.node,
          definition: boundary.error,
          props: () => ({ error: failure.error }),
        },
        errorStyles,
        undefined,
        { layouts: layouts.slice(0, boundaryIndex), error: failure.error },
      );
    };

    const routeLoadView = notFound ? "not-found" : "page";
    const routeLoadCapability = routeLoadProgramFor(authority.table, routeLoadView, match.leaf.id);
    const routeLoad = routeLoadCapability
      ? {
          view: routeLoadCapability.program.view,
          routeId: routeLoadCapability.program.routeId,
          actionRouteIds: routeLoadCapability.program.actionRouteIds,
          async fetch(target: URL, requestSignal: AbortSignal, assertCurrent: () => void) {
            assertCurrent();

            if (requestSignal.aborted) throw requestSignal.reason;

            let response: Response;

            try {
              response = await window.fetch(target.href, {
                headers: { Accept: routeLoadDataAccept },
                signal: requestSignal,
              });
            } catch (error) {
              if (requestSignal.aborted && error === requestSignal.reason) throw error;

              throw routeLoadFault(
                "route-data-transport",
                "The framework route-data request failed",
                error,
              );
            }

            try {
              assertCurrent();

              if (!hasRouteLoadMediaType(response.headers.get("content-type")))
                throw routeLoadFault(
                  "route-data-protocol",
                  "The route-data request returned a different representation",
                );

              let payload: unknown;

              try {
                payload = await response.json();
              } catch (error) {
                if (requestSignal.aborted && error === requestSignal.reason) throw error;

                throw routeLoadFault(
                  "route-data-protocol",
                  "The route-data frame could not be decoded",
                  error,
                );
              }

              assertCurrent();

              if (!response.url)
                throw routeLoadFault(
                  "route-data-protocol",
                  "The route-data response has no final URL",
                );

              return {
                requestedUrl: target.href,
                finalUrl: response.url,
                httpStatus: response.status,
                payload,
              };
            } catch (error) {
              try {
                if (response.body && !response.bodyUsed) await response.body.cancel(error);
              } catch (cleanupError) {
                throw new AggregateError(
                  [error, cleanupError],
                  "Route-data response rejection and original body cancellation failed",
                  { cause: error },
                );
              }

              throw error;
            }
          },

          async prepare(
            result: RouteLoadFetchResultV1,
            target: URL,
            requestSignal: AbortSignal,
            assertCurrent: () => void,
          ) {
            assertCurrent();

            if (requestSignal.aborted) throw requestSignal.reason;

            if (!isDataRecord(result.payload))
              throw routeLoadFault(
                "route-data-protocol",
                "The route-data frame has no object payload",
              );

            const frame = result.payload;
            const field = (name: string): unknown => {
              const descriptor = Object.getOwnPropertyDescriptor(frame, name);

              if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
                throw routeLoadFault(
                  "route-data-protocol",
                  "The route-data frame has no own " + name + " field",
                );

              return descriptor.value;
            };
            const allowedFields = new Set([
              "version",
              "kind",
              "buildIdentity",
              "renderIdentity",
              "view",
              "routeId",
              "params",
              "querySearch",
              "status",
              "transfer",
              "failure",
            ]);

            if (
              Reflect.ownKeys(frame).some(
                (key) => typeof key !== "string" || !allowedFields.has(key),
              )
            )
              throw routeLoadFault(
                "route-data-protocol",
                "The route-data frame has unknown fields",
              );

            const version = field("version");
            const kind = field("kind");
            const buildIdentity = field("buildIdentity");
            const renderIdentity = field("renderIdentity");
            const frameView = field("view");
            const frameRouteId = field("routeId");
            const frameParams = field("params");
            const querySearch = field("querySearch");
            const frameStatus = field("status");
            const transferPayload = field("transfer");
            const finalUrl = new URL(result.finalUrl, result.requestedUrl);
            const requestedUrl = new URL(result.requestedUrl);

            if (
              version !== 1 ||
              kind !== "route-data" ||
              buildIdentity !== routeLoadCapability.buildIdentity ||
              renderIdentity !== routeLoadCapability.renderIdentity ||
              frameView !== routeLoadCapability.program.view ||
              frameRouteId !== routeLoadCapability.program.routeId ||
              frameView !== routeLoadView ||
              frameRouteId !== match.leaf.id ||
              !isDataRecord(frameParams) ||
              !sameRouteParams(frameParams as RouteParams, match.params) ||
              typeof querySearch !== "string" ||
              result.httpStatus !== frameStatus ||
              (frameStatus !== 200 && frameStatus !== 404 && frameStatus !== 500) ||
              !isDataRecord(transferPayload)
            )
              throw routeLoadFault(
                "route-data-protocol",
                "The route-data frame does not match its admitted destination",
              );

            if (
              finalUrl.origin !== window.location.origin ||
              (finalUrl.hash !== "" && finalUrl.hash !== requestedUrl.hash) ||
              (requestedUrl.hash !== "" &&
                (finalUrl.pathname !== requestedUrl.pathname ||
                  finalUrl.search !== requestedUrl.search))
            )
              throw routeLoadFault(
                "route-data-redirect",
                "A route-data redirect left the selected fragment behavior",
              );

            if (
              finalUrl.hash === "" &&
              finalUrl.pathname === requestedUrl.pathname &&
              finalUrl.search === requestedUrl.search
            )
              finalUrl.hash = requestedUrl.hash;

            if (querySearch !== finalUrl.search || target.href !== finalUrl.href)
              throw routeLoadFault(
                "route-data-protocol",
                "The route-data query or final URL does not match the resolved route",
              );

            const failureValue = Object.getOwnPropertyDescriptor(frame, "failure");
            let failure: { readonly producingRouteId: string; readonly error: unknown } | undefined;

            if (frameStatus === 500) {
              if (
                !failureValue ||
                !("value" in failureValue) ||
                !hasExactDataFields(failureValue.value, ["producingRouteId", "error"])
              )
                throw routeLoadFault(
                  "route-data-protocol",
                  "A loader failure frame has no safe failure record",
                );

              const producingRouteId = Object.getOwnPropertyDescriptor(
                failureValue.value,
                "producingRouteId",
              )!;
              const error = Object.getOwnPropertyDescriptor(failureValue.value, "error")!;

              if (
                typeof producingRouteId.value !== "string" ||
                !routeLoadCapability.program.actionRouteIds.includes(producingRouteId.value)
              )
                throw routeLoadFault(
                  "route-data-protocol",
                  "The loader failure has no applicable producing route",
                );

              failure = { producingRouteId: producingRouteId.value, error: error.value };
            } else if (failureValue) {
              throw routeLoadFault(
                "route-data-protocol",
                "A successful route-data frame contains a failure",
              );
            }

            if (frameStatus === 404 && frameView !== "not-found")
              throw routeLoadFault(
                "route-data-protocol",
                "A framework 404 does not match a not-found route view",
              );

            if (!hasExactDataFields(transferPayload, ["version", "graph"]))
              throw routeLoadFault(
                "route-data-protocol",
                "The route-data transfer has unknown or missing fields",
              );

            const transferVersion = Object.getOwnPropertyDescriptor(
              transferPayload,
              "version",
            )!.value;
            const graphPayload = Object.getOwnPropertyDescriptor(transferPayload, "graph")!.value;

            if (
              transferVersion !== 1 ||
              !hasExactDataFields(graphPayload, ["version", "root", "objects"])
            )
              throw routeLoadFault(
                "route-data-protocol",
                "The route-data graph has an invalid frame",
              );

            const graphVersion = Object.getOwnPropertyDescriptor(graphPayload, "version")!.value;
            const graphObjects = Object.getOwnPropertyDescriptor(graphPayload, "objects")!.value;

            if (graphVersion !== 1 || !Array.isArray(graphObjects))
              throw routeLoadFault(
                "route-data-protocol",
                "The route-data graph has an invalid object table",
              );

            for (const entry of graphObjects) {
              const type = isDataRecord(entry)
                ? Object.getOwnPropertyDescriptor(entry, "type")?.value
                : undefined;

              if (
                type === "native-reference" ||
                type === "render-reference" ||
                type === "route-recipe"
              )
                throw routeLoadFault(
                  "route-data-protocol",
                  "The route-data graph contains a framework reference",
                );
            }

            assertCurrent();

            let decoded: unknown;

            try {
              decoded = decodeResumeGraph(graphPayload);
            } catch (error) {
              throw routeLoadFault(
                "route-data-protocol",
                "The route-data object graph could not be decoded",
                error,
              );
            }

            assertCurrent();

            if (!Array.isArray(decoded))
              throw routeLoadFault(
                "route-data-protocol",
                "The route-data graph root is not a loader value list",
              );

            const failureIndex = failure
              ? routeLoadCapability.program.actionRouteIds.indexOf(failure.producingRouteId)
              : undefined;
            const expectedValuesLength =
              failureIndex ?? routeLoadCapability.program.actionRouteIds.length;

            if (failureIndex === -1 || decoded.length !== expectedValuesLength)
              throw routeLoadFault(
                "route-data-protocol",
                "The route-data values do not match the selected loader program",
              );

            for (let index = 0; index < decoded.length; index++) {
              const value = decoded[index];
              const routeId = routeLoadCapability.program.actionRouteIds[index];

              if (
                !hasExactDataFields(value, ["producingRouteId", "value"]) ||
                Object.getOwnPropertyDescriptor(value, "producingRouteId")!.value !== routeId
              )
                throw routeLoadFault(
                  "route-data-protocol",
                  "The route-data values are not the completed loader prefix",
                );
            }

            return {
              finalUrl: finalUrl.href,
              view: frameView as "page" | "not-found",
              routeId: frameRouteId,
              params: match.params,
              querySearch: querySearch as string,
              status: frameStatus as 200 | 404 | 500,
              values: decoded as readonly MatchedRouteLoadValueV1[],
              ...(failure ? { failure } : {}),
            };
          },
        }
      : undefined;

    const candidate: RouteCandidate = {
      params: match.params,
      guards: Object.freeze(guards),
      departingOwners: host.departingOwners(layouts),
      ...(routeLoad ? { routeLoad } : {}),
      preload: async (nextSignal) => {
        if (!viewStyles) return;

        if (!styleRuntime)
          throw new RenderFault(
            "style-runtime",
            "Generated route CSS metadata requires a style runtime bound to the root shell",
          );

        try {
          const head = runtime.context.document.head;
          const lease = await styleRuntime.prepareInstalledHead(
            viewStyles.loading,
            head,
            nextSignal,
          );

          if (stylePreloadFailed || nextSignal.aborted) {
            lease.release();

            throw (
              nextSignal.reason ??
              new RenderFault("style-preload", "Stylesheet preparation was abandoned")
            );
          }

          styleRecords.set(viewStyles.loading, { head, lease, references: 1 });

          stylesPrepared = true;
        } catch (error) {
          stylePreloadFailed = true;

          for (const record of styleRecords.values()) record.lease.release();

          styleRecords.clear();

          baseStylesReleased = true;
          throw error;
        }
      },
      release: releaseBaseStyles,
      ...(loading || !routeLoad
        ? {
            prepareLoading: async (inputs: RouteInputs) => {
              let page: RouteHostModule;

              if (loading) {
                // Loading views are boundary content, so they receive no page route
                // params or query accessor.
                page = { node: match.leaf, definition: loadingDefinition! };
              } else {
                runtime.context.warn(
                  `Route ${match.leaf.pattern} has no +loading.tsx; the loading area is empty. Add a root loading skeleton for a visible transition.`,
                );

                page = { node: emptyNode, definition: emptyRoute as Component<unknown> };
              }

              return makeRoute(inputs, page, viewStyles?.loading);
            },
          }
        : {}),
      prepare: (inputs) => {
        const failure = routeLoadFailureForInputs(inputs);

        return failure ? prepareLoaderFailure(inputs, failure) : preparePage(inputs);
      },
    };

    selectedMatch = {
      match,
      notFound,
      layouts,
      ...(viewStyles ? { styleCompositionId: viewStyles.destination } : {}),
      ...(loadingNode ? { loadingNode: identities.get(loadingNode) ?? loadingNode } : {}),
      ...(loadingDefinition ? { loadingDefinition } : {}),
      loadPage,
      prepareStyles: (nextSignal) => createRouteStyles(viewStyles?.destination, nextSignal),
      prepareLoadingStyles: (nextSignal) => createRouteStyles(viewStyles?.loading, nextSignal),
      prepareReplacement: async (inputs, replacement) => {
        if (!replacement.selectedError) return preparePage(inputs, replacement);

        const selection = replacement.selectedError;
        const index = layouts.findIndex((module) => module.node === selection.node && module.error);
        const boundary = layouts[index];

        if (!boundary?.error)
          throw new RenderFault(
            "route-update-definition",
            "The selected error has no candidate boundary declaration",
          );

        const declarationNode = match.chain.find(
          (node) => (identities.get(node) ?? node) === selection.node,
        )!;
        const errorStyles = viewStyles?.errors.find(
          (entry) => entry.boundaryNodeId === declarationNode.id,
        )?.compositionId;

        selectedMatch.selectedDefinition = boundary.error;

        return makeRoute(
          inputs,
          {
            node: boundary.node,
            definition: boundary.error,
            props: () => ({ error: selection.value }),
          },
          errorStyles,
          replacement,
          { layouts: layouts.slice(0, index), error: selection.value },
        );
      },
    };
    filesystemMatches.set(candidate, selectedMatch);

    return candidate;
  };

  const router = new Router(
    {
      window,
      resolve,
      pageCacheSize: configuration.pageCacheSize,
      onError: runtime.context.onError,
    },
    {
      deferPresentation: startup.adoption,
      ...(moduleUse?.retention ? { developmentRetention: moduleUse.retention } : {}),
    },
  );

  bindDevelopmentRouteMatcher(router, (url) => selectRoute(url)?.match.leaf.id);

  filesystemUpdates.set(router, authority);

  runtime.owner.onRelease(() => {
    try {
      authority.loader?.release(runtime.owner.signal.reason);
    } finally {
      filesystemUpdates.delete(router);
    }
  });

  return router;
}

/** @internal Bind compatible route replacement to the Router and RouteHost that own this root. */
export function createFilesystemRouteLifecycle<Capabilities extends object>(
  runtime: RuntimeRoot,
  router: Router,
  host: RouteHost,
  facts: CompiledUpdateFacts,
  runtimeEntry: RetainedRuntimeEntry,
  readRoot: () => Base<Capabilities> | undefined,
  isRootCurrent: (base: Base<Capabilities>) => boolean,
): PrivateRouteLifecycle<Capabilities> {
  const authority = filesystemUpdates.get(router);

  if (!authority || host.owner.context !== runtime.context || host.owner.parent !== runtime.owner)
    throw new RenderFault(
      "route-update-root",
      "Route updates require the original Router and host root",
    );

  authority.compositions = facts.compositions;
  const entry = Object.freeze({ ...runtimeEntry });
  let live:
    | {
        readonly base: LiveRouteBase<Capabilities>;
        readonly route: CurrentRouteReplacement;
        readonly host: RouteHostReplacement;
      }
    | undefined;

  type Proof = Parameters<PrivateRouteLifecycle<Capabilities>["stageRouteRemount"]>[1];
  type StagedRoute = {
    readonly expected: LiveRouteBase<Capabilities>;
    readonly route: CurrentRouteReplacement;
    readonly host: RouteHostReplacement;
    readonly proof: Proof;
    readonly routes: InertRouteLoader;
    readonly moduleUse?: FilesystemModuleUseContext;
    readonly controller: AbortController;
    readonly selected: { readonly match: TableMatch; readonly notFound: boolean };
    readonly cut: number | undefined;
    readonly loadingOnly: boolean;
    readonly nextNodes: Map<string, object>;
    readonly nextRetained: Map<string, RouteHostModule>;
    readonly nextCompositions: readonly CompiledRouteCompositionFacts[];
    readonly oldTable: RouteTable;
    readonly oldLoader: InertRouteLoader | undefined;
    readonly detachPreparation: () => void;
    readonly detach: () => void;
    published: boolean;
    installing: boolean;
  };
  const staged = new Map<RouteRemountLease, StagedRoute>();
  const sameEntry = (value: RetainedRuntimeEntry) =>
    value.asset === entry.asset && value.closureHash === entry.closureHash;
  const matches = (
    composition: CompiledRouteCompositionFacts,
    snapshot: RouteHostReplacement,
    nodes = authority.nodes,
  ): boolean => {
    const modules = [...snapshot.authoredLayouts, snapshot.page];

    return (
      composition.roles.length === modules.length &&
      composition.roles.every(
        (role, index) =>
          nodes.get(role.nodeId) === modules[index]!.node &&
          componentPreservationFor(modules[index]!.definition) === role.component,
      )
    );
  };
  const isCurrent = (expected: LiveRouteBase<Capabilities>): boolean =>
    !!live &&
    live.base === expected &&
    readRoot() === expected.root &&
    isRootCurrent(expected.root) &&
    expected.root.generation === runtime.owner.generation &&
    !runtime.owner.signal.aborted &&
    !expected.invalidationSignal.aborted &&
    router.isCurrentRouteReplacement(live.route) &&
    live.host.isCurrent();

  let disposed = false;
  let disposalErrors: unknown[] = [];
  const dispose = (
    reason = runtime.owner.signal.reason ?? new RenderFault("disposed", "Route root disposed"),
  ) => {
    if (disposed) return;

    disposed = true;
    const errors: unknown[] = [];

    for (const record of staged.values()) {
      record.detach();
      record.controller.abort(reason);

      if (!record.published) {
        try {
          record.routes.release(reason);
        } catch (error) {
          errors.push(error);
        }
      }

      try {
        record.oldLoader?.release(reason);
      } catch (error) {
        errors.push(error);
      }
    }

    staged.clear();
    live = undefined;

    try {
      authority.loader?.release(reason);
    } catch (error) {
      errors.push(error);
    }

    authority.loader = undefined;
    filesystemUpdates.delete(router);
    disposalErrors = errors;
  };

  const onRootAbort = () => dispose();

  runtime.owner.signal.addEventListener("abort", onRootAbort, { once: true });
  runtime.owner.onRelease(() => {
    runtime.owner.signal.removeEventListener("abort", onRootAbort);
    dispose();

    if (disposalErrors.length)
      throw new AggregateError(disposalErrors, "Route update disposal failed");
  });

  return {
    readRouteBase() {
      if (
        disposed ||
        [...staged.values()].some((record) => record.published) ||
        runtime.owner.signal.aborted
      )
        return undefined;

      const root = readRoot();
      const route = router.captureCurrentRouteReplacement();

      if (!root || !isRootCurrent(root) || root.generation !== runtime.owner.generation || !route)
        return undefined;

      if (live?.base.root === root && live.route === route && live.host.isCurrent())
        return live.base;

      const snapshot = host.captureReplacement();
      const selected = filesystemMatches.get(route.candidate);

      if (!snapshot || !snapshot.isCurrent() || !selected) return undefined;

      const compositions = authority.compositions.filter(
        (composition) =>
          composition.routeId === selected.match.leaf.id && matches(composition, snapshot),
      );

      if (compositions.length !== 1) return undefined;

      const base: LiveRouteBase<Capabilities> = Object.freeze({
        root,
        token: {},
        href: route.href,
        composition: compositions[0]!.identity,
        invalidationSignal: route.invalidationSignal,
        runtimeEntry: entry,
      });

      live = { base, route, host: snapshot };

      return base;
    },

    isCurrent,

    async stageRouteRemount(expected, proof, definitions, signal, moduleUse?) {
      if (
        disposed ||
        !isCurrent(expected) ||
        signal.aborted ||
        proof.baseRevision !== expected.root.revision ||
        proof.candidateRevision !== definitions.routes.revision ||
        !sameEntry(proof.runtimeEntry) ||
        !sameEntry(definitions.routes.runtimeEntry)
      )
        throw (
          signal.reason ??
          new RenderFault("route-update-stale", "The route or physical runtime authority changed")
        );

      const captured = live!;
      const routes = definitions.routes;
      const url = new URL(expected.href);
      const selected = routeMatch(routes.table, url, authority.mountPath);
      const pathname = applicationPathname(url, authority.mountPath);
      const affected = proof.affected.find((pair) => pair.base.identity === expected.composition);
      const cut = affected
        ? captured.host.cutAfterLayouts(affected.retainedLayoutCount)
        : undefined;
      const nextComposition =
        affected?.candidate ??
        authority.compositions.find((composition) => composition.identity === expected.composition);
      const admitted = filesystemMatches.get(captured.route.candidate);

      if (
        !selected ||
        pathname === undefined ||
        (routes.table.publicFilePaths ?? []).includes(pathname) ||
        !nextComposition ||
        !admitted ||
        !sameRouteParams(captured.route.params, selected.match.params) ||
        selected.match.leaf.id !== nextComposition.routeId ||
        (affected &&
          (cut === undefined ||
            !matches(affected.base, captured.host) ||
            !sameRouteParams(admitted.match.params, captured.route.params)))
      )
        throw new RenderFault(
          "route-update-match",
          "The candidate table does not preserve the captured admitted URL",
        );

      const nextNodes = tableNodes(routes.table);

      for (const [id] of nextNodes) {
        const original = authority.nodes.get(id);

        if (original) nextNodes.set(id, original);
      }

      const retainedComponents = new Set(proof.retained.map((pair) => pair.baseComponent));
      const globallyAffected = new Set(proof.affected.flatMap((pair) => pair.baseComponents));
      const loadingOnly =
        captured.host.terminal?.kind === "loading" &&
        cut === captured.host.layouts.length &&
        retainedComponents.has(
          componentPreservationFor(captured.host.originalPage!.definition) ?? "",
        ) &&
        captured.host.terminal.continuationOwners.every((owner) => {
          const component = owner.context.compatible?.owners.get(owner)?.preservation;

          return component === undefined || retainedComponents.has(component);
        }) &&
        (captured.host.dependencies ?? []).every(
          (definition) =>
            definition === captured.host.terminal!.module.definition ||
            retainedComponents.has(componentPreservationFor(definition) ?? ""),
        );
      const captures = (module: RouteHostModule) => [
        ...(module.definition === boundarySlot ? [] : [module.definition]),
        ...(module.error ? [module.error] : []),
        ...(module.loading ? [module.loading] : []),
      ];

      if (
        !affected &&
        [...captured.host.layouts, captured.host.page].some((module) =>
          captures(module).some((definition) =>
            globallyAffected.has(componentPreservationFor(definition) ?? ""),
          ),
        )
      )
        throw new RenderFault(
          "route-update-composition",
          "The live composition captures an affected definition without a proved cut",
        );

      const nextRetained = new Map(
        [...authority.retained].filter(
          ([id, module]) =>
            nextNodes.has(id) &&
            captures(module).every((definition) =>
              retainedComponents.has(componentPreservationFor(definition) ?? ""),
            ),
        ),
      );

      if (affected) {
        const authored = captured.host.authoredLayouts;

        for (let index = 0; index < affected.retainedLayoutCount; index++) {
          const role = affected.base.roles[index]!;
          const module = authored[index]!;

          if (!retainedComponents.has(role.component) || nextNodes.get(role.nodeId) !== module.node)
            throw new RenderFault(
              "route-update-prefix",
              "The retained prefix has no actual owner correspondence",
            );
        }

        for (const module of captured.host.layouts.slice(0, cut!)) {
          const id = [...authority.nodes].find(([, node]) => node === module.node)?.[0];

          if (
            !id ||
            captures(module).some((definition) => {
              const identity = componentPreservationFor(definition);

              return (
                !identity || globallyAffected.has(identity) || !retainedComponents.has(identity)
              );
            })
          )
            throw new RenderFault(
              "route-update-prefix",
              "A retained framework boundary captures an affected or unproved definition",
            );

          nextRetained.set(id, module);
        }
      }

      const replacements = new Map(
        proof.affected.map((pair) => [pair.base.identity, pair.candidate]),
      );
      const nextCompositions = authority.compositions.map(
        (composition) => replacements.get(composition.identity) ?? composition,
      );
      const controller = new AbortController();
      const preparationSignals = [signal, expected.root.invalidationSignal];
      const lifetimeSignals = [expected.invalidationSignal, runtime.owner.signal];
      const subscriptions = [...preparationSignals, ...lifetimeSignals].map((source) => {
        const onAbort = () => controller.abort(source.reason);

        source.addEventListener("abort", onAbort, { once: true });

        if (source.aborted) onAbort();

        return { source, remove: () => source.removeEventListener("abort", onAbort) };
      });
      const lease: RouteRemountLease = Object.freeze({
        baseToken: expected.root.token,
        baseRevision: proof.baseRevision,
        candidateRevision: proof.candidateRevision,
        rootGeneration: runtime.owner.generation,
        routeToken: expected.token,
      });
      const record: StagedRoute = {
        expected,
        route: captured.route,
        host: captured.host,
        proof,
        routes,
        moduleUse: moduleUse ?? authority.moduleUse,
        controller,
        selected,
        cut,
        loadingOnly,
        nextNodes,
        nextRetained,
        nextCompositions,
        oldTable: authority.table,
        oldLoader: authority.loader,
        detachPreparation: () => {
          for (const subscription of subscriptions)
            if (preparationSignals.includes(subscription.source)) subscription.remove();
        },
        detach: () => {
          for (const subscription of subscriptions) subscription.remove();
        },
        published: false,
        installing: false,
      };

      staged.set(lease, record);

      if (controller.signal.aborted) {
        staged.delete(lease);
        record.detach();

        throw (
          controller.signal.reason ??
          new RenderFault("route-update-stale", "The route was retired while staging")
        );
      }

      return lease;
    },

    prepareRouteCommit(expected, lease) {
      const record = staged.get(lease);

      if (
        !record ||
        record.published ||
        record.controller.signal.aborted ||
        record.expected !== expected ||
        authority.table !== record.oldTable ||
        authority.loader !== record.oldLoader ||
        !isCurrent(expected)
      )
        return {
          ready: false,
          fault: new RenderFault(
            "route-update-stale",
            "The prepared route authority is no longer current",
          ),
        };

      return {
        ready: true,
        commit() {
          record.detachPreparation();
          authority.table = record.routes.table;
          authority.nodes = record.nextNodes;
          authority.retained = record.nextRetained;
          authority.compositions = record.nextCompositions;
          authority.loader = record.routes;
          authority.moduleUse = record.moduleUse;
          record.published = true;
        },
      };
    },

    async installRouteRemount(lease) {
      const record = staged.get(lease);

      if (!record?.published || record.installing)
        throw new RenderFault(
          "route-update-lease",
          "Route activation requires its published lease exactly once",
        );

      record.installing = true;
      const faults: unknown[] = [];
      const reason = new RenderFault(
        "route-updated",
        "A compiler-proved route suffix was replaced",
      );
      let finishView: ((installed?: boolean) => void) | undefined;
      let installedView = false;

      try {
        record.routes.activate();

        if (
          record.controller.signal.aborted ||
          !router.isCurrentRouteReplacement(record.route) ||
          !record.host.isCurrent()
        )
          throw (
            record.controller.signal.reason ??
            new RenderFault("route-update-stale", "Navigation superseded the published route")
          );

        const retired = new Set(record.proof.affected.flatMap((pair) => pair.baseComponents));
        const retireCache = () => {
          try {
            router.retireRouteReplacements((candidate) => {
              const selected = filesystemMatches.get(candidate);
              const components = selected
                ? [
                    ...selected.layouts.flatMap((module) => [
                      module.definition,
                      ...(module.error ? [module.error] : []),
                      ...(module.loading ? [module.loading] : []),
                    ]),
                    ...(selected.pageDefinition ? [selected.pageDefinition] : []),
                    ...(selected.loadingDefinition ? [selected.loadingDefinition] : []),
                  ]
                : [];

              return components.some((definition) =>
                retired.has(componentPreservationFor(definition) ?? ""),
              );
            }, reason);
          } catch (error) {
            faults.push(error);
          }
        };

        if (record.loadingOnly) {
          const handoff = router.handoffCurrentRouteView(record.route);

          finishView = handoff.finish;
          const writer = host.retireLoading(record.host, reason);

          faults.push(...writer.faults);
          retireCache();

          type Loaded = {
            readonly candidate: RouteCandidate;
            readonly selected: FilesystemCandidateMatch;
            readonly styles: RouteHostStyles | undefined;
          };
          let accepted: Loaded | undefined;
          let abandoned = false;
          let produced: Loaded | undefined;
          const release = (loaded: Loaded, retained = false) => {
            const errors: unknown[] = [];

            try {
              if (!retained) loaded.styles?.release();
            } catch (error) {
              errors.push(error);
            }

            try {
              loaded.candidate.release?.();
            } catch (error) {
              errors.push(error);
            }

            if (errors.length)
              throw new AggregateError(errors, "Loading replacement cleanup failed");
          };
          const work = (async (): Promise<Loaded> => {
            const candidate = await router.resolveRouteReplacement(
              record.route.href,
              record.controller.signal,
            );

            try {
              const selected = filesystemMatches.get(candidate);
              const composition = record.proof.affected.find(
                (pair) => pair.base.identity === record.expected.composition,
              )!.candidate;
              const terminal = composition.roles.at(-1)!;
              const node = selected?.match.chain
                .slice()
                .reverse()
                .find((item) => item.files.loading);

              if (
                !selected?.loadingDefinition ||
                !node ||
                authority.nodes.get(node.id) !== authority.nodes.get(terminal.nodeId) ||
                componentPreservationFor(selected.loadingDefinition) !== terminal.component
              )
                throw new RenderFault(
                  "route-update-definition",
                  "The native loading declaration does not match its compiler role",
                );

              await candidate.preload?.(record.controller.signal);

              return {
                candidate,
                selected,
                styles: await selected.prepareLoadingStyles(record.controller.signal),
              };
            } catch (error) {
              try {
                candidate.release?.();
              } catch (cleanupError) {
                throw new AggregateError([error, cleanupError], "Loading candidate cleanup failed");
              }

              throw error;
            }
          })().then((loaded) => {
            if (abandoned) {
              try {
                release(loaded);
              } catch (error) {
                runtime.context.onError(error);
              }
            } else produced = loaded;

            return loaded;
          });
          let cancel!: () => void;
          const cancellation = new Promise<undefined>((resolve) => {
            cancel = () => resolve(undefined);
          });

          record.controller.signal.addEventListener("abort", cancel, { once: true });

          if (record.controller.signal.aborted) cancel();

          let installed = false;

          try {
            accepted = await Promise.race([work, cancellation]);

            if (!accepted || !handoff.isCurrent() || record.controller.signal.aborted)
              throw (
                record.controller.signal.reason ??
                new RenderFault("route-update-stale", "Navigation retired the loading update")
              );

            faults.push(
              ...host.installLoading(
                record.host,
                writer,
                {
                  node: authority.nodes.get(
                    record.proof.affected
                      .find((pair) => pair.base.identity === record.expected.composition)!
                      .candidate.roles.at(-1)!.nodeId,
                  )!,
                  definition: accepted.selected.loadingDefinition!,
                },
                accepted.styles,
              ),
            );
            installed = true;

            const admitted = filesystemMatches.get(record.route.candidate);

            if (admitted) admitted.loadingDefinition = accepted.selected.loadingDefinition;

            installedView =
              faults.length === 0 && handoff.isCurrent() && !record.controller.signal.aborted;
          } finally {
            abandoned = true;
            record.controller.signal.removeEventListener("abort", cancel);
            writer.release(reason);

            if (accepted) release(accepted, installed);
            else if (produced) release(produced);
          }
        } else if (record.cut !== undefined) {
          let prefix = record.host;

          faults.push(
            ...(await router.installCurrentRouteReplacement(
              record.route,
              record.controller.signal,
              record.selected.match.params,
              record.cut > 0,
              () => {
                const retired = host.beginReplacement(record.host, record.cut!);

                prefix = retired.base;
                retireCache();

                return retired.faults;
              },
              async (inputs) => {
                const candidate = await router.resolveRouteReplacement(
                  record.route.href,
                  inputs.signal,
                );

                try {
                  const selected = filesystemMatches.get(candidate);
                  const composition = record.proof.affected.find(
                    (pair) => pair.base.identity === record.expected.composition,
                  )!.candidate;
                  const errorSelection =
                    record.host.terminal?.kind === "error" ? record.host.terminal.error : undefined;
                  const candidateTerminalNode = authority.nodes.get(
                    composition.roles.at(-1)!.nodeId,
                  );
                  const errorIndex = errorSelection
                    ? selected?.layouts.findIndex(
                        (module) => module.node === candidateTerminalNode && module.error,
                      )
                    : undefined;
                  const actualLayouts =
                    errorIndex !== undefined && errorIndex >= 0
                      ? selected?.layouts.slice(0, errorIndex)
                      : selected?.layouts;
                  const modules =
                    actualLayouts?.filter((module) => module.definition !== boundarySlot) ?? [];

                  if (
                    !selected ||
                    selected.match.leaf.id !== composition.routeId ||
                    modules.length !== composition.roles.length - 1 ||
                    modules.some(
                      (module, index) =>
                        componentPreservationFor(module.definition) !==
                          composition.roles[index]?.component ||
                        authority.nodes.get(composition.roles[index]!.nodeId) !== module.node,
                    )
                  )
                    throw new RenderFault(
                      "route-update-definition",
                      "Native route modules do not match their compiler composition",
                    );

                  await candidate.preload?.(inputs.signal);

                  const prepared = await selected.prepareReplacement(inputs, {
                    base: prefix,
                    cut: record.cut!,
                    ...(errorSelection
                      ? {
                          selectedError: {
                            node: candidateTerminalNode!,
                            value: errorSelection.error,
                          },
                        }
                      : {}),
                  });
                  const terminalDefinition = errorSelection
                    ? selected.selectedDefinition
                    : record.host.terminal?.kind === "loading"
                      ? selected.loadingDefinition
                      : selected.pageDefinition;
                  const terminalNode =
                    errorSelection || record.host.terminal?.kind === "loading"
                      ? errorSelection
                        ? candidateTerminalNode
                        : authority.nodes.get(
                            selected.match.chain
                              .slice()
                              .reverse()
                              .find((node) => node.files.loading)?.id ?? "",
                          )
                      : authority.nodes.get(selected.match.leaf.id);

                  if (
                    !terminalDefinition ||
                    componentPreservationFor(terminalDefinition) !==
                      composition.roles.at(-1)?.component ||
                    authority.nodes.get(composition.roles.at(-1)!.nodeId) !== terminalNode
                  ) {
                    const error = new RenderFault(
                      "route-update-definition",
                      "The native page does not match its compiler role",
                    );

                    try {
                      prepared.dispose(error);
                    } catch (cleanupError) {
                      throw new AggregateError(
                        [error, cleanupError],
                        "Unproved native route cleanup failed",
                      );
                    }

                    throw error;
                  }

                  return { candidate, prepared };
                } catch (error) {
                  try {
                    candidate.release?.();
                  } catch (cleanupError) {
                    throw new AggregateError(
                      [error, cleanupError],
                      "Native route candidate cleanup failed",
                    );
                  }

                  throw error;
                }
              },
            )),
          );
        } else retireCache();
      } catch (error) {
        faults.push(error);
      } finally {
        record.detach();
        staged.delete(lease);
        live = undefined;

        try {
          if (record.oldLoader !== record.routes) record.oldLoader?.release(reason);
        } catch (error) {
          faults.push(error);
        }

        try {
          finishView?.(installedView && faults.length === 0 && !record.controller.signal.aborted);
        } catch (error) {
          faults.push(error);
        }
      }

      return faults;
    },

    releaseRouteRemount(lease, reason) {
      const record = staged.get(lease);

      if (!record) return;

      record.detach();
      staged.delete(lease);

      if (!record.published) {
        const errors: unknown[] = [];

        record.controller.abort(reason);

        try {
          record.routes.release(reason);
        } catch (error) {
          errors.push(error);
        }

        if (errors.length) throw new AggregateError(errors, "Unpublished route cleanup failed");
      }
    },
  };
}
