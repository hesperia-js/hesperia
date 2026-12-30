import { signal } from "aeolia";
import {
  dynamic,
  canPublishComponentExcept,
  componentResumeDescriptor,
  currentMappedRouteDataMap,
  defineComponent,
  hasFrameworkPageInput,
  instantiateComponent,
  prepareComponent,
  prepareRouteDataPublication,
  publishComponent,
  type CallerProps,
  type Component,
  type ComponentInstance,
  type PreparedComponent,
  type PreparedRouteDataPublication,
  type RouteMappedInputsRestoreContext,
} from "../runtime/components.ts";
import {
  adoptClaimedChild,
  append,
  bindNativeMetadataOwnerOverride,
  resolveNativeMetadataProjection,
  child,
  claimedRangeOutput,
  component,
  insertNativeLayoutOutput,
  moveNativeLayoutContents,
  nativeLayoutRangeFor,
  nativeLayoutSegmentsForOutput,
  publishNativeLayoutRange,
  prepareTree,
  type NativeDOMSegment,
  type Rendered,
  type RuntimeRoot,
} from "../runtime/dom.ts";
import type {
  PreparedProgressiveRouteBoundaryLive,
  PreparedRouteResumeTree,
  RouteInstanceRecordV1,
} from "../runtime/route-resume.ts";
import type { AsyncBoundaryClaimV1, ErrorBoundaryClaimV1 } from "../runtime/resume.ts";
import {
  routeDataForRole,
  routeLoadValuesForInputs,
  type MatchedRouteLoadValueV1,
} from "../runtime/route-data.ts";
import {
  asyncBoundary,
  asyncBoundaryControlFor,
  restoreAsyncBoundaryHost,
  type AsyncBoundaryWritersV1,
  type AsyncBoundaryControl,
  type RetiredLoadingWriter,
  type SelectedAsyncView,
  type RetainedAsyncContent,
} from "../runtime/async.ts";
import {
  errorBoundary,
  errorBoundaryControlFor,
  restoreErrorBoundaryHost,
  type ErrorBoundaryControl,
  type SelectedErrorView,
} from "../runtime/error-boundary.ts";
import {
  disposeOwnerSyncPreservingFailure,
  Owner,
  RenderFault,
  reportFault,
  type FaultReportResult,
} from "../runtime/owner.ts";
import { registerRetainedRouteDataReader } from "./navigation.ts";
import { refreshMetadataProjection } from "../runtime/metadata.ts";
import type {
  PreparedRoute,
  PreparedRouteDataStage,
  PreparedRouteInstallOptions,
  RetainedRouteDataSnapshot,
  InstalledRouteView,
  RouteInputs,
  RouteRenderFailure,
} from "./navigation.ts";

/** Internal component declaration paired with the scanner node that owns it. */
export interface RouteHostModule {
  /** Stable scanner node identity. */
  readonly node: object;
  /** Compiled browser component definition. */
  readonly definition: Component<unknown>;
  /** Nearest conventional error view, if this layer owns one. */
  readonly error?: Component<unknown>;
  /** Implicit waiting view for a filesystem page with asynchronous descendants. */
  readonly loading?: Component<unknown>;
  /** Scanner node that owns the nearest implicit loading declaration. */
  readonly loadingNode?: object;
  /** Style selection key for this module's conventional error boundary. */
  readonly errorStyleKey?: string;
  /** Map route inputs into the declaration's caller props. */
  readonly props?: (inputs: RouteInputs) => Record<string, unknown>;
}

function routeHostNodeId(module: RouteHostModule): string {
  const node = module.node;

  if (!node || (typeof node !== "object" && typeof node !== "function"))
    throw new RenderFault("route-adoption", "A matched route module has no scanner node identity");

  const descriptor = Object.getOwnPropertyDescriptor(node, "id");

  if (
    !descriptor ||
    !("value" in descriptor) ||
    !descriptor.enumerable ||
    typeof descriptor.value !== "string" ||
    descriptor.value.length === 0
  )
    throw new RenderFault(
      "route-adoption",
      "A matched route module has no exact scanner node identity",
    );

  return descriptor.value;
}

function routeHostModuleHasLayout(module: RouteHostModule): boolean {
  const node = module.node;

  if (!node || (typeof node !== "object" && typeof node !== "function"))
    throw new RenderFault("route-adoption", "A matched route layout has no scanner node");

  const files = Object.getOwnPropertyDescriptor(node, "files");

  if (
    !files ||
    !("value" in files) ||
    !files.enumerable ||
    typeof files.value !== "object" ||
    files.value === null ||
    Array.isArray(files.value)
  )
    throw new RenderFault(
      "route-adoption",
      "A matched route layout has no exact scanner file metadata",
    );

  const layout = Object.getOwnPropertyDescriptor(files.value, "layout");

  if (!layout) {
    if ("layout" in files.value)
      throw new RenderFault("route-adoption", "A matched route layout field is inherited");

    return false;
  }

  if (!("value" in layout) || !layout.enumerable)
    throw new RenderFault(
      "route-adoption",
      "A matched route layout field is not own enumerable data",
    );

  return Boolean(layout.value);
}

/** One internal filesystem match assembled for a route-host transaction. */
export interface RouteHostRoute {
  /** Normal layout declarations in root-to-leaf order. */
  readonly layouts: readonly RouteHostModule[];
  /** Leaf page declaration. */
  readonly page: RouteHostModule;
  /** Actual +error declarations, including route nodes without a normal layout. */
  readonly errorModules?: readonly RouteHostModule[];
  /** Exact checked +error tuples from the selected filesystem plan. */
  readonly checkedErrors?: readonly {
    readonly routeNodeId: string;
    readonly moduleId: string;
    readonly componentId: string;
    readonly styleCompositionId?: string;
  }[];
  /** Inputs captured by the Router for this candidate. */
  readonly inputs: RouteInputs;
  /** Matched leaf route identity retained when a boundary becomes the terminal Page. */
  readonly selectedPageRouteNodeId?: string;
  /** Private route CSS lifecycle; selection is synchronous at install and restore. */
  readonly styles?: RouteHostStyles;
  /** Existing error payload to reconstruct through the actual route boundary. */
  readonly selectedError?: { readonly value: unknown };
}

function checkedRouteHostErrors(
  route: RouteHostRoute,
): NonNullable<RouteHostRoute["checkedErrors"]> {
  const field = Object.getOwnPropertyDescriptor(route, "checkedErrors");

  if (!field) {
    if ("checkedErrors" in route)
      throw new RenderFault("route-adoption", "Checked +error roles must be an own data field");

    return [];
  }

  if (!("value" in field) || !field.enumerable || !Array.isArray(field.value))
    throw new RenderFault(
      "route-adoption",
      "Checked +error roles must be an enumerable data array",
    );

  const values = field.value as readonly unknown[];
  const keys = Reflect.ownKeys(values);

  if (
    keys.length !== values.length + 1 ||
    keys.some((key) => {
      if (key === "length") return false;
      if (typeof key !== "string") return true;
      const index = Number(key);

      return (
        !Number.isSafeInteger(index) || index < 0 || String(index) !== key || index >= values.length
      );
    })
  )
    throw new RenderFault("route-adoption", "Checked +error roles have sparse or extra entries");

  const routeIds = new Set<string>();
  const checked: NonNullable<RouteHostRoute["checkedErrors"]>[number][] = [];

  for (let index = 0; index < values.length; index++) {
    const entry = Object.getOwnPropertyDescriptor(values, String(index));

    if (!entry || !("value" in entry) || !entry.enumerable)
      throw new RenderFault(
        "route-adoption",
        "A checked +error role is not an enumerable data entry",
      );

    const value = entry.value;

    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new RenderFault("route-adoption", "A checked +error role has no data record");

    const routeNodeId = Object.getOwnPropertyDescriptor(value, "routeNodeId");
    const moduleId = Object.getOwnPropertyDescriptor(value, "moduleId");
    const componentId = Object.getOwnPropertyDescriptor(value, "componentId");
    const styleCompositionId = Object.getOwnPropertyDescriptor(value, "styleCompositionId");

    if (
      Reflect.ownKeys(value).some(
        (key) =>
          key !== "routeNodeId" &&
          key !== "moduleId" &&
          key !== "componentId" &&
          key !== "styleCompositionId",
      ) ||
      !routeNodeId ||
      !("value" in routeNodeId) ||
      !routeNodeId.enumerable ||
      typeof routeNodeId.value !== "string" ||
      !routeNodeId.value ||
      !moduleId ||
      !("value" in moduleId) ||
      !moduleId.enumerable ||
      typeof moduleId.value !== "string" ||
      !moduleId.value ||
      !componentId ||
      !("value" in componentId) ||
      !componentId.enumerable ||
      typeof componentId.value !== "string" ||
      !componentId.value ||
      (styleCompositionId !== undefined &&
        (!("value" in styleCompositionId) ||
          !styleCompositionId.enumerable ||
          typeof styleCompositionId.value !== "string" ||
          !styleCompositionId.value)) ||
      ("styleCompositionId" in value && styleCompositionId === undefined) ||
      routeIds.has(routeNodeId?.value as string)
    )
      throw new RenderFault(
        "route-adoption",
        "A checked +error role has conflicting identity fields",
      );

    routeIds.add(routeNodeId.value as string);
    checked.push(value as NonNullable<RouteHostRoute["checkedErrors"]>[number]);
  }

  return checked;
}

/** Prepared route CSS remains retained while its page is in the history cache. */
export interface RouteHostStyles {
  /** Reacquire the selected composition if the Document head changed while cached. */
  prepareRestore?(selection?: string, signal?: AbortSignal): void | PromiseLike<void>;

  /** Select the ready composition before incoming owners commit or resume. */
  activate(selection?: string): void;

  /** Release this candidate's retained CSS preparation. */
  release(): void;
}

/** @internal Selected real route-boundary view and its control for one live candidate. */
export type RouteHostBoundarySelection =
  | {
      readonly kind: "async";
      readonly control: AsyncBoundaryControl;
      readonly view: SelectedAsyncView;
    }
  | {
      readonly kind: "error";
      readonly control: ErrorBoundaryControl;
      readonly view: SelectedErrorView;
    };

/** @internal Result retained after one failed or cancelled progressive boundary terminal. */
export interface RouteHostProgressiveBoundaryResult {
  readonly report?: FaultReportResult;
  readonly cleanupFaults: readonly unknown[];
}

interface PreparedPart {
  readonly owner: Owner;
  readonly instance: ComponentInstance;
  readonly tree?: Pick<ReturnType<typeof prepareTree>, "fragment">;
  readonly children?: DocumentFragment;
  /** Actual content lifetime used for descendant route ownership. */
  readonly contentOwner: Owner;
  readonly errorBoundaryOwner?: Owner;
  readonly handledFailure: boolean;
  /** Mutable marker shared with the retained route entry after preparation. */
  readonly failureState: { handled: boolean; error?: unknown };
  readonly views?: PartViews;
  readonly ready?: Promise<void>;
}

interface PartViews {
  error?: ErrorBoundaryControl;
  fallback?: ComponentInstance;
  async?: AsyncBoundaryControl;
  loading?: ComponentInstance;
  loadingDefinition?: Component<unknown>;
  loadingNode?: object;
}

interface ParkedPageSelection {
  readonly page: PreparedPart;
  readonly asyncControl?: AsyncBoundaryControl;
  readonly retainedContent?: RetainedAsyncContent;
}

interface AdoptedErrorBoundaryWitness {
  readonly control: ErrorBoundaryControl;
  readonly selected?: {
    readonly errorOwner: Owner;
    readonly failure: unknown;
  };
}

interface AdoptedErrorPageState {
  readonly page: PreparedPart;
  readonly pageRole?: CandidateRouteRole;
  readonly boundaries: readonly AdoptedErrorBoundaryWitness[];
}

/** Structural owner for a conventional error boundary without a layout file. */
export const boundarySlot = defineComponent<{ children: Rendered }>(
  (owner, props) => child(owner, props.children),
  { props: { children: { kind: "value", optional: false } } },
);

interface Layer extends PreparedPart {
  readonly module: RouteHostModule;
}

/** The selected terminal view and exact Owner boundary for one installed route. */
export interface RouteHostTerminal {
  readonly kind: "page" | "error" | "loading";
  readonly module: RouteHostModule;
  readonly owner: Owner;
  readonly instance: ComponentInstance;
  readonly retireOwner: Owner;
  readonly error?: SelectedErrorView;
  readonly async?: SelectedAsyncView;
  readonly continuationOwners: readonly Owner[];
}

/** Exact physical route layers captured from the mounted RouteHost. */
export interface RouteHostReplacement extends InstalledRouteView {
  readonly layouts: readonly RouteHostModule[];
  readonly authoredLayouts: readonly RouteHostModule[];
  readonly page: RouteHostModule;
  readonly terminal?: RouteHostTerminal;
  readonly dependencies?: readonly Component<unknown>[];
  readonly originalPage?: RouteHostModule;
  cutAfterLayouts(count: number): number | undefined;
}

interface CandidateRouteRole {
  readonly routeNodeId: string;
  readonly role: "layout" | "page" | "error";
  readonly routeIndex: number;
  readonly ownerId: string;
  readonly moduleId: string;
  readonly componentId: string;
  readonly contentOwnerId?: string;
  readonly errorBoundaryOwnerId?: string;
  readonly childOutletId?: string;
}

interface CandidateErrorRole {
  readonly role: "layout" | "page" | "error";
  readonly routeIndex: number;
  readonly ownerId: string;
}

interface Candidate {
  readonly route: RouteHostRoute;
  common: readonly Layer[];
  commonProps: readonly PreparedComponent[];
  layerProps: readonly PreparedComponent[];
  layers: Layer[];
  layoutIndices?: readonly number[];
  childValues: readonly DocumentFragment[];
  page?: PreparedPart;
  parkedPageSelection?: ParkedPageSelection;
  parkedErrorViews?: readonly {
    readonly control: ErrorBoundaryControl;
    readonly viewOwner: Owner;
    readonly failure: unknown;
  }[];
  errorFallback?: PreparedPart;
  /** Actual selected error-prefix role when the response has no Page content. */
  errorPrefixOwner?: Owner;
  /** Actual role/outlet authority retained while a route continuation is hidden. */
  routeRoles?: readonly CandidateRouteRole[];
  /** Initial selected Error authority retained until an actual Page Owner transition. */
  adoptedErrorPageState?: AdoptedErrorPageState;
  routeRoleOwners?: ReadonlyMap<string, Owner>;
  outletOutputs?: ReadonlyMap<string, Rendered>;
  rootRoleOwner?: Owner;
  pendingPage?: {
    readonly owner: Owner;
    readonly contentOwner: Owner;
    readonly mappedInputsId?: string;
    readonly parentOutletId: string;
    readonly boundaryOwner?: Owner;
    readonly waitingBoundaryOwner?: Owner;
    readonly errorBoundaryOwner?: Owner;
    readonly failureState: { handled: boolean; error?: unknown };
  };
  staged: Owner[];
  root: Rendered;
  abort: () => void;
  build?: () => void;
  readonly recovery: boolean;
  readonly adoption?: true;
  readonly forcedReplacement?: true;
  styles?: RouteHostStyles;
  routeDataPublications?: readonly PreparedRouteDataPublication[];
  styleSelection?: string;
  styleReady?: Promise<void>;
  ready?: Promise<void>;
  installed: boolean;
  parked: boolean;
  parkedParent: Owner | null | undefined;
  parkedRoot: Owner | undefined;
  disposed: boolean;
  stylesReleased: boolean;
  park?: (preserving?: ReadonlySet<Owner>) => void;
  restore?: (preserving?: ReadonlySet<Owner>) => void;
}

function moduleProps(
  module: RouteHostModule,
  inputs: RouteInputs,
  children?: DocumentFragment,
): CallerProps<unknown> {
  const props = { ...module.props?.(inputs) };

  if (children !== undefined) props.children = dynamic(() => children);

  return props as CallerProps<unknown>;
}

function preparedModule(
  module: RouteHostModule,
  inputs: RouteInputs,
  selectedPageRouteNodeId: string,
  children?: DocumentFragment,
): PreparedComponent {
  const props = moduleProps(module, inputs, children);
  const implicit = new Map<string, unknown>();

  if (hasFrameworkPageInput(module.definition, "routeData")) {
    const roleRouteNodeId = routeHostNodeId(module);

    implicit.set(
      "routeData",
      routeDataForRole(routeLoadValuesForInputs(inputs), roleRouteNodeId, selectedPageRouteNodeId),
    );
  }

  return prepareComponent(module.definition, props, implicit);
}

function errorRouteData(
  module: RouteHostModule,
  inputs: RouteInputs,
  selectedPageRouteNodeId: string,
): ReadonlyMap<string, unknown> | undefined {
  if (!module.error || !hasFrameworkPageInput(module.error, "routeData")) return;

  return routeDataForRole(
    routeLoadValuesForInputs(inputs),
    routeHostNodeId(module),
    selectedPageRouteNodeId,
  );
}

function preparedWithInputValue(
  prepared: PreparedComponent,
  name: string,
  value: unknown,
): PreparedComponent {
  const entries = prepared.entries.map(([entry, current]) =>
    entry === name
      ? Object.freeze([entry, value] as const)
      : Object.freeze([entry, current] as const),
  );

  return {
    definition: prepared.definition,
    entries: Object.freeze(entries),
    schema: prepared.schema,
  };
}

function preparedWithChildren(
  prepared: PreparedComponent,
  children: DocumentFragment,
): PreparedComponent {
  const entries = prepared.entries.map(([name, value]) =>
    name === "children"
      ? Object.freeze([name, children] as const)
      : Object.freeze([name, value] as const),
  );

  return {
    definition: prepared.definition,
    entries: Object.freeze(entries),
    schema: prepared.schema,
  };
}

function retainedComponentInputs(instance: ComponentInstance): PreparedComponent {
  return {
    definition: instance.definition,
    entries: Object.freeze(
      [...instance.slots]
        .filter(([, slot]) => slot.present)
        .map(([name, slot]) => Object.freeze([name, slot.current] as const)),
    ),
    schema: new Map([...instance.slots].map(([name, slot]) => [name, slot.schema])),
  };
}

/**
 * Give a filesystem page with +loading a real component lifetime. The
 * generated wrapper owns the waiting boundary while its region owns the page
 * occurrence, so route prop publication still reaches the retained wrapper
 * without executing the page body a second time.
 */
function asyncRouteDefinition(
  prepared: PreparedComponent,
  loading: Component<unknown>,
  onReady: (ready: Promise<void>) => void,
  onControl: (control: AsyncBoundaryControl) => void,
  onLoading: (instance: ComponentInstance) => void,
): Component<unknown> {
  const schema = Object.fromEntries(prepared.schema);

  return defineComponent(
    (owner, props) => {
      const incoming = Object.fromEntries(
        prepared.entries.map(([name]) => {
          const value =
            name === "routeData"
              ? (currentMappedRouteDataMap((props as Record<string, unknown>).routeData) ??
                prepared.entries.find(([entry]) => entry === "routeData")?.[1])
              : (props as Record<string, unknown>)[name];
          const slot = prepared.schema.get(name);

          return [
            name,
            slot?.kind === "value" && typeof value === "function"
              ? dynamic(() => (value as () => unknown)())
              : value,
          ];
        }),
      );

      return asyncBoundary(
        owner,
        "async:filesystem-loading",
        (loadingOwner) => {
          const loadingInstance = instantiateComponent(
            loadingOwner,
            prepareComponent(loading, {} as never),
          );

          onLoading(loadingInstance);

          return loadingInstance.output;
        },
        (contentOwner) =>
          component(contentOwner, prepared.definition, incoming as never, "filesystem-page"),
        onReady,
        onControl,
      );
    },
    { props: schema },
  );
}

function instantiatePart(
  owner: Owner,
  prepared: PreparedComponent,
  children?: DocumentFragment,
  module?: RouteHostModule,
  onContentFailure?: (module: RouteHostModule) => void | PromiseLike<void>,
  selectedError?: { readonly value: unknown },
  routeData?: ReadonlyMap<string, unknown>,
): PreparedPart & { readonly tree: Pick<ReturnType<typeof prepareTree>, "fragment"> } {
  let instance!: ComponentInstance;
  let contentOwner = owner;
  let handledFailure = false;
  const failureState: { handled: boolean; error?: unknown } = { handled: false };
  const views: PartViews = {};
  let ready: Promise<void> | undefined;
  const activePrepared = module?.loading
    ? prepareComponent(
        asyncRouteDefinition(
          prepared,
          module.loading,
          (value) => {
            ready = value;
          },
          (control) => {
            views.async = control;
          },
          (loadingInstance) => {
            views.loading = loadingInstance;
            views.loadingDefinition = module.loading;
            views.loadingNode = module.loadingNode ?? module.node;
          },
        ),
        Object.fromEntries(prepared.entries) as never,
      )
    : prepared;

  const incoming = () =>
    children === undefined ? activePrepared : preparedWithChildren(activePrepared, children);

  const content = (nextOwner: Owner): Rendered => {
    contentOwner = nextOwner;
    nextOwner.deferStructural = owner.deferStructural;
    instance = instantiateComponent(nextOwner, incoming());

    if (instance.output instanceof Promise) {
      void instance.output.catch(() => undefined);

      throw new RenderFault(
        "route-async",
        "Filesystem route components need an async boundary before route-host preparation",
      );
    }

    return instance.output;
  };

  const body = content;
  const styleBoundary = module?.errorStyleKey ? module : undefined;
  const notifyContentFailure = styleBoundary ? () => onContentFailure?.(styleBoundary) : undefined;
  const output =
    module?.error || selectedError
      ? errorBoundary(
          owner,
          "filesystem-error",
          (viewOwner, readError) => {
            const fallback = selectedError
              ? instantiateComponent(viewOwner, prepared)
              : instantiateComponent(
                  viewOwner,
                  prepareComponent(
                    module!.error!,
                    { error: readError() } as never,
                    routeData ? new Map([["routeData", routeData]]) : undefined,
                  ),
                );

            if (fallback.output instanceof Promise) {
              void fallback.output.catch(() => undefined);

              throw new RenderFault(
                "route-async",
                "Filesystem error views cannot be async without an enclosing boundary",
              );
            }

            views.fallback = fallback;

            return fallback.output;
          },
          body,
          (error) => {
            handledFailure = true;
            failureState.handled = true;
            failureState.error = error;
          },
          notifyContentFailure,
          {
            bind: (control) => {
              views.error = control;
            },
            ...(selectedError ? { selectedError } : {}),
          },
        )
      : body(owner);

  if (owner.state === "destroyed" || owner.state === "cleaning") {
    return {
      owner,
      tree: { fragment: runtimeDocument(owner) },
      instance,
      children,
      contentOwner,
      handledFailure: true,
      failureState: { handled: true, error: owner.signal.reason },
      views,
      ready,
    };
  }

  const tree = prepareTree(owner, () => output);

  return {
    owner,
    tree,
    instance,
    children,
    contentOwner,
    handledFailure,
    failureState,
    views,
    ready,
  };
}

function runtimeDocument(owner: Owner): DocumentFragment {
  return owner.context.document.createDocumentFragment();
}

function ownerIsWithin(owner: Owner, ancestorId: string): boolean {
  for (let current: Owner | null = owner; current; current = current.parent)
    if (current.identity === ancestorId) return true;

  return false;
}

function ownerIdentity(kind: "layout" | "page", index: number): string {
  return `route-${kind}:${index}`;
}

/** Internal persistent filesystem composition host used by Router candidates. */
export interface RouteHost {
  /** The actual structural owner used by the initial claim's owner map. */
  readonly owner: Owner;
  /** Stable outlet fragment containing the host's comment range. */
  readonly outlet: DocumentFragment;

  /** Stage a route while the current composition remains connected and active. */
  prepare(
    route: RouteHostRoute,
    replacement?: { readonly base: RouteHostReplacement; readonly cut: number },
  ): PreparedRoute;

  /** Capture the actual active page, error, or loading terminal and its Owners. */
  captureReplacement(): RouteHostReplacement | undefined;

  /** Retire a proved outgoing suffix before the candidate route modules load. */
  beginReplacement(
    base: RouteHostReplacement,
    cut: number,
  ): { readonly base: RouteHostReplacement; readonly faults: readonly unknown[] };

  /** Transfer the actual waiting boundary's loading writer while preserving its content continuation. */
  retireLoading(base: RouteHostReplacement, reason?: unknown): RetiredLoadingWriter;

  /** Install a candidate loading component through a retired waiting-boundary writer. */
  installLoading(
    base: RouteHostReplacement,
    writer: RetiredLoadingWriter,
    module: RouteHostModule,
    styles?: RouteHostStyles,
  ): readonly unknown[];

  /** @internal Seed the existing candidate and outlet without evaluating initial props or bodies. */
  adoptInitial(route: RouteHostRoute, restored: PreparedRouteResumeTree): PreparedRoute;

  /** Install one already claimed progressive range and its decoded route continuations. */
  publishProgressiveBoundary(
    prepared: PreparedRoute,
    boundary: PreparedProgressiveRouteBoundaryLive,
    assertResponseActive: () => void,
  ): Promise<RouteHostProgressiveBoundaryResult | void>;

  /** @internal Bind an actual filesystem loading host without entering route bodies. */
  restoreFilesystemAsyncBoundary(
    module: RouteHostModule,
    claim: AsyncBoundaryClaimV1,
    instances: ReadonlyMap<string, ComponentInstance>,
    mappings: RouteMappedInputsRestoreContext,
    mappingId: string,
  ): boolean;

  /** @internal Bind an actual filesystem error host without replaying its selected view. */
  restoreFilesystemErrorBoundary(module: RouteHostModule, claim: ErrorBoundaryClaimV1): boolean;

  /** Capture a selected boundary only when its Owner remains inside the active route candidate. */
  captureBoundary(owner: Owner): RouteHostBoundarySelection | undefined;

  /**
   * Owners whose departure checks should run for a proposed layout chain.
   * Retained common layouts are excluded; their descendants remain eligible.
   */
  departingOwners(layouts: readonly RouteHostModule[]): readonly Owner[];

  /** Release the active composition and join returned cleanup Promises. */
  dispose(reason?: unknown): Promise<void>;

  /** Release synchronously for an internal replacement or failure path. */
  disposeSync(reason?: unknown): void;
}

/**
 * Create a route composition host over one mounted runtime root.
 *
 * Preparation creates owners and DOM in detached fragments. A candidate owns
 * only its new suffix and page; common layout owners remain active until the
 * candidate commits. If a retained instance fails its publication check,
 * preparation captures the replacement inputs but defers that suffix's body
 * until installation. Installation first disposes the old suffix (thereby
 * running outgoing cleanup before its nodes leave the document), then builds
 * the deferred replacement, publishes the new outlet value, commits the staged
 * owners, and finally enables effects.
 * Filesystem loading/error assembly wraps asynchronous page occurrences before
 * this host installs them; its internal readiness handle keeps terminal route
 * publication behind the boundary while the loading composition is visible.
 */
export function createRouteHost(
  runtime: RuntimeRoot,
  target: Node,
  options: { readonly adoption?: boolean } = {},
): RouteHost {
  const hostOwner = new Owner(runtime.context, runtime.owner, "route-host");
  const rootOutput = signal<Rendered>(null);
  const restoredFilesystemAsyncHosts = new WeakMap<
    Owner,
    {
      readonly claim: AsyncBoundaryClaimV1;
      readonly control: AsyncBoundaryControl;
    }
  >();
  const restoredFilesystemErrorHosts = new WeakMap<
    Owner,
    {
      readonly claim: ErrorBoundaryClaimV1;
      readonly control: ErrorBoundaryControl;
    }
  >();
  let rootFragment = options.adoption
    ? runtime.context.document.createDocumentFragment()
    : child(hostOwner, () => rootOutput.get());
  let connected = false;

  // Install the tracked outlet before the shell is mounted. A startup shell may
  // consume this fragment into its own detached tree; the comment range keeps
  // routing output stable when that tree is later installed.
  if (!options.adoption) {
    const outletStart = rootFragment.firstChild;

    append(target, rootFragment, runtime.context.document);

    connected =
      outletStart !== null && outletStart !== undefined && outletStart.parentNode !== null;
  }

  let active: Candidate | undefined;
  let buildingCandidate: Candidate | undefined;
  let disposed = false;
  let revision = 0;
  const candidates = new Set<Candidate>();
  const preparedCandidates = new WeakMap<PreparedRoute, Candidate>();

  const candidateIsCurrent = (candidate: Candidate, expectedRevision = revision): boolean =>
    candidate.installed &&
    active === candidate &&
    revision === expectedRevision &&
    !candidate.disposed &&
    !candidate.parked &&
    !disposed &&
    hostOwner.isDispatchEligible() &&
    !candidate.route.inputs.signal.aborted;

  const appendVisibleMetadataOwner = (owner: Owner, seen: Set<Owner>, output: Owner[]): void => {
    if (
      owner.context !== runtime.context ||
      owner.state !== "mounted" ||
      owner.commitDeferred ||
      !owner.isDispatchEligible() ||
      seen.has(owner)
    )
      return;

    seen.add(owner);
    output.push(owner);

    const asyncControl = asyncBoundaryControlFor(owner);

    if (asyncControl) {
      const selected = asyncControl.captureView();

      if (selected?.isCurrent()) appendVisibleMetadataOwner(selected.viewOwner, seen, output);

      return;
    }

    const errorControl = errorBoundaryControlFor(owner);
    const selectedError = errorControl?.captureError();

    if (selectedError) {
      if (selectedError.isCurrent())
        appendVisibleMetadataOwner(selectedError.viewOwner, seen, output);

      return;
    }

    for (const childOwner of owner.children) appendVisibleMetadataOwner(childOwner, seen, output);
  };

  const visibleMetadataOwners = (candidate: Candidate): readonly Owner[] => {
    if (!candidateIsCurrent(candidate)) return Object.freeze([]);

    const snapshot = replacementSnapshot(candidate);
    const roots = [...snapshot.owners];
    const pending = candidate.pendingPage;

    if (pending && !candidate.page) {
      const asyncHost = restoredFilesystemAsyncHosts.get(pending.contentOwner);
      const selected = asyncHost?.control.captureView();

      if (
        selected?.kind === "loading" &&
        selected.isCurrent() &&
        selected.boundaryOwner === pending.waitingBoundaryOwner
      )
        roots.push(selected.boundaryOwner);

      const errorHost = pending.errorBoundaryOwner
        ? restoredFilesystemErrorHosts.get(pending.errorBoundaryOwner)
        : undefined;
      const selectedError = errorHost?.control.captureError();

      if (selectedError?.isCurrent() && selectedError.boundaryOwner === pending.errorBoundaryOwner)
        roots.push(selectedError.boundaryOwner);
    }

    if (candidate.errorPrefixOwner && !candidate.page && !candidate.pendingPage)
      roots.push(candidate.errorPrefixOwner);

    const owners: Owner[] = [];
    const seen = new Set<Owner>();

    for (const owner of new Set(roots)) appendVisibleMetadataOwner(owner, seen, owners);

    return Object.freeze(owners);
  };

  const sameMetadataOwnerSet = (left: readonly Owner[], right: readonly Owner[]): boolean => {
    if (left.length !== right.length) return false;

    const rightSet = new Set(right);

    return left.every((owner) => rightSet.has(owner));
  };

  const captureVisibleMetadataSelection = (candidate = active, expectedRevision = revision) => {
    if (!candidate) return undefined;

    if (!candidateIsCurrent(candidate, expectedRevision)) return undefined;

    const owners = visibleMetadataOwners(candidate);

    return {
      owners,
      isCurrent: () =>
        candidateIsCurrent(candidate, expectedRevision) &&
        sameMetadataOwnerSet(owners, visibleMetadataOwners(candidate)),
    };
  };

  const readVisibleMetadataOwners = (): readonly Owner[] =>
    captureVisibleMetadataSelection()?.owners ?? Object.freeze([]);

  bindNativeMetadataOwnerOverride(runtime.owner, hostOwner, readVisibleMetadataOwners);

  const refreshNativeMetadata = (): void => {
    if (runtime.owner.isDispatchEligible()) refreshMetadataProjection(runtime.owner);
  };

  const layerForLayout = (candidate: Candidate, routeIndex: number): Layer | undefined => {
    const position = candidate.layoutIndices?.indexOf(routeIndex) ?? routeIndex;

    return position < 0 ? undefined : candidate.layers[position];
  };

  const revokeCandidates = (): void => {
    if (disposed) return;

    disposed = true;
    const failures: unknown[] = [];
    const retained = [...candidates];

    for (const candidate of retained) {
      try {
        candidate.abort();
      } catch (error) {
        failures.push(error);
      }

      if (!candidate.stylesReleased) {
        candidate.stylesReleased = true;

        try {
          candidate.styles?.release();
        } catch (error) {
          failures.push(error);
        }
      }

      candidate.disposed = true;
    }

    candidates.clear();

    active = undefined;

    if (failures.length) throw new AggregateError(failures, "Route candidate revocation failed");
  };

  hostOwner.onRelease(() => revokeCandidates());

  const disposeStaged = (candidate: Candidate, reason: unknown): void => {
    const root = candidate.staged[0];

    if (root) root.disposeSync(reason);
  };

  const disposeInstalled = (candidate: Candidate, reason: unknown, firstLayer = 0): void => {
    if (candidate.parked && candidate.parkedRoot) {
      candidate.parkedRoot.disposeSync(reason);

      return;
    }

    const root =
      candidate.layers[firstLayer]?.owner ??
      candidate.page?.owner ??
      candidate.pendingPage?.owner ??
      candidate.errorPrefixOwner ??
      candidate.rootRoleOwner;

    if (!root) return;

    root.disposeSync(reason);
  };

  const disposeCandidate = (candidate: Candidate, reason: unknown): void => {
    if (candidate.disposed) return;

    candidate.disposed = true;

    candidate.abort();

    if (!candidate.stylesReleased) {
      candidate.stylesReleased = true;

      candidate.styles?.release();
    }

    for (const publication of candidate.routeDataPublications ?? []) publication.discard();

    candidates.delete(candidate);

    if (candidate.installed) {
      disposeInstalled(candidate, reason);

      if (active === candidate) {
        active = undefined;
        revision++;
      }

      return;
    }

    disposeStaged(candidate, reason);
  };

  const departingOwners = (layouts: readonly RouteHostModule[]): readonly Owner[] => {
    if (!active) return [];

    let common = 0;

    while (common < layouts.length) {
      const layer = layerForLayout(active, common);

      if (
        !layer ||
        layouts[common]!.node !== layer.module.node ||
        layouts[common]!.definition !== layer.module.definition
      )
        break;

      common++;
    }

    return Object.freeze(
      [
        layerForLayout(active, common)?.owner ??
          active.page?.owner ??
          active.pendingPage?.waitingBoundaryOwner ??
          active.pendingPage?.owner ??
          active.errorPrefixOwner ??
          active.rootRoleOwner,
      ].filter(Boolean) as Owner[],
    );
  };

  const adoptedErrorPageTransitioned = (
    candidate: Candidate,
    selected: AdoptedErrorPageState,
  ): boolean => {
    const page = candidate.page;

    const role = selected.pageRole;

    return Boolean(
      role &&
      page &&
      page !== selected.page &&
      page.instance !== selected.page.instance &&
      page.instance.owner !== selected.page.instance.owner &&
      page.instance.definition === candidate.route.page.definition &&
      page.owner.identity === role.ownerId &&
      page.instance.owner.identity === role.contentOwnerId,
    );
  };

  const selectedAdoptedErrorStillActive = (
    candidate: Candidate,
    selected: AdoptedErrorPageState,
  ): boolean => {
    for (const boundary of selected.boundaries) {
      if (
        boundary.selected &&
        boundary.control.matchesSelectedError(
          boundary.selected.errorOwner,
          boundary.selected.failure,
        )
      )
        return true;
    }

    if (candidate.parked) {
      return (
        candidate.parkedErrorViews?.some((view) =>
          selected.boundaries.some(
            (boundary) =>
              boundary.control === view.control &&
              boundary.control.matchesSelectedError(view.viewOwner, view.failure),
          ),
        ) ?? false
      );
    }

    return selected.boundaries.some((boundary) => boundary.control.captureError() !== undefined);
  };

  const refreshAdoptedErrorPageRole = (candidate: Candidate): void => {
    const selected = candidate.adoptedErrorPageState;

    if (
      selected &&
      adoptedErrorPageTransitioned(candidate, selected) &&
      !selectedAdoptedErrorStillActive(candidate, selected)
    )
      candidate.adoptedErrorPageState = undefined;
  };

  const readRetainedPageMap = (candidate: Candidate) => {
    if (
      !candidate.installed ||
      candidate.disposed ||
      (!candidate.parked && active !== candidate) ||
      candidate.route.inputs.signal.aborted
    )
      return;

    refreshAdoptedErrorPageRole(candidate);

    if (
      candidate.adoptedErrorPageState ||
      candidate.errorPrefixOwner ||
      candidate.route.selectedError ||
      candidate.pendingPage
    )
      return;

    const page = candidate.page;

    if (
      !page ||
      candidate.layers.some((layer) => layer.failureState.handled) ||
      page.failureState.handled ||
      page.views?.error?.captureError()
    )
      return;

    let retainedContent: RetainedAsyncContent | undefined;

    if (candidate.parked) {
      const parked = candidate.parkedPageSelection;

      if (!parked || parked.page !== page) return;

      if (parked.retainedContent) {
        if (!parked.retainedContent.isCurrent() || parked.asyncControl !== page.views?.async)
          return;

        retainedContent = parked.retainedContent;
      } else if (page.views?.async) {
        return;
      }
    } else {
      const terminal = replacementSnapshot(candidate).terminal;

      if (
        terminal?.kind !== "page" ||
        terminal.owner !== page.owner ||
        terminal.instance !== page.instance
      )
        return;

      if (page.views?.async) {
        retainedContent = page.views.async.captureRetainedContent();

        if (
          !retainedContent ||
          !terminal.async ||
          retainedContent.boundaryOwner !== terminal.async.boundaryOwner ||
          retainedContent.contentOwner !== terminal.async.contentOwner ||
          retainedContent.generation !== terminal.async.generation
        )
          return;
      }
    }

    const owners = [
      ...candidate.layers.flatMap((layer) => [
        layer.owner,
        layer.contentOwner,
        layer.instance.owner,
      ]),
      page.owner,
      page.contentOwner,
      page.instance.owner,
    ];

    if (owners.some((owner) => owner.state !== "mounted" && owner.state !== "suspended")) return;

    const slot = page.instance.slots.get("routeData");

    if (!slot) return;
    const values = slot.current;

    if (!(values instanceof Map)) return;

    return { page, instance: page.instance, slot, values, retainedContent };
  };

  const sameRetainedMapEntries = (
    values: ReadonlyMap<string, unknown>,
    expected: readonly (readonly [string, unknown])[],
  ): boolean => {
    if (values.size !== expected.length) return false;

    const current = values.entries();

    for (const [key, value] of expected) {
      const entry = current.next();

      if (entry.done || entry.value[0] !== key || !Object.is(entry.value[1], value)) return false;
    }

    return current.next().done === true;
  };

  const retainedPageData = (candidate: Candidate): RetainedRouteDataSnapshot | undefined => {
    const selected = readRetainedPageMap(candidate);

    if (!selected) return;

    const entries = [...selected.values.entries()];

    return Object.freeze({
      values: selected.values,
      isCurrent: () => {
        const current = readRetainedPageMap(candidate);

        if (!current) return false;

        return (
          current.page === selected.page &&
          current.instance === selected.instance &&
          current.slot === selected.slot &&
          current.values === selected.values &&
          current.retainedContent?.boundaryOwner === selected.retainedContent?.boundaryOwner &&
          current.retainedContent?.contentOwner === selected.retainedContent?.contentOwner &&
          current.retainedContent?.generation === selected.retainedContent?.generation &&
          (!selected.retainedContent || selected.retainedContent.isCurrent()) &&
          sameRetainedMapEntries(current.values, entries)
        );
      },
    });
  };

  const replacementSnapshot = (previous: Candidate): RouteHostReplacement => {
    const expectedRevision = revision;
    const failedIndex = previous.layers.findIndex((layer) => layer.failureState.handled);
    const failed =
      failedIndex >= 0
        ? previous.layers[failedIndex]
        : previous.page?.failureState.handled
          ? previous.page
          : undefined;
    const error = failed?.views?.error?.captureError();
    const asynchronous = !failed ? previous.page?.views?.async?.captureView() : undefined;
    const visibleLayers =
      failedIndex >= 0 ? previous.layers.slice(0, failedIndex) : previous.layers;
    const layouts = Object.freeze(visibleLayers.map((layer) => layer.module));
    const subtree = (owner: Owner): Owner[] => [owner, ...owner.children.flatMap(subtree)];
    let terminal: RouteHostTerminal | undefined;

    if (failed && error && failed.views?.fallback) {
      const module = failedIndex >= 0 ? previous.layers[failedIndex]!.module : previous.route.page;

      terminal = {
        kind: "error",
        module: { node: module.node, definition: failed.views.fallback.definition },
        owner: error.viewOwner,
        instance: failed.views.fallback,
        retireOwner: failed.owner,
        error,
        continuationOwners: [],
      };
    } else if (
      !failed &&
      previous.page &&
      asynchronous?.kind === "loading" &&
      previous.page.views?.loading
    ) {
      terminal = {
        kind: "loading",
        module: {
          node:
            previous.page.views.loadingNode ??
            previous.route.page.loadingNode ??
            previous.route.page.node,
          definition: previous.page.views.loadingDefinition ?? previous.route.page.loading!,
        },
        owner: asynchronous.viewOwner,
        instance: previous.page.views.loading,
        retireOwner: previous.page.owner,
        async: asynchronous,
        continuationOwners: asynchronous.contentOwner ? subtree(asynchronous.contentOwner) : [],
      };
    } else if (
      !failed &&
      previous.page &&
      (!previous.page.views?.async || asynchronous?.kind === "content")
    ) {
      terminal = {
        kind: "page",
        module: previous.route.page,
        owner: previous.page.owner,
        instance: previous.page.instance,
        retireOwner: previous.page.owner,
        ...(asynchronous ? { async: asynchronous } : {}),
        continuationOwners: [],
      };
    }

    const owners = [
      ...visibleLayers.map((layer) => layer.owner),
      ...(terminal ? [terminal.retireOwner, terminal.owner] : []),
    ];
    const committedTree = (owner: Owner): boolean =>
      owner.isCommitted() && owner.children.every((child) => committedTree(child));
    const view = terminal?.error ?? terminal?.async;
    const dependencies = [...previous.route.layouts, previous.route.page].flatMap((module) => [
      ...(module.definition === boundarySlot ? [] : [module.definition]),
      ...(module.error ? [module.error] : []),
      ...(module.loading ? [previous.page?.views?.loadingDefinition ?? module.loading] : []),
    ]);

    return Object.freeze({
      token: {},
      layouts,
      authoredLayouts: Object.freeze(
        layouts.filter((module) => module.definition !== boundarySlot),
      ),
      page: terminal?.module ?? previous.route.page,
      terminal,
      originalPage: previous.route.page,
      dependencies: Object.freeze(dependencies),
      ...(view ? { invalidationSignal: view.invalidationSignal } : {}),
      owners: Object.freeze([...new Set(owners)]),
      cutAfterLayouts(count: number) {
        if (!Number.isSafeInteger(count) || count < 0) return undefined;

        if (!count) return 0;

        let authored = 0;

        for (let index = 0; index < layouts.length; index++) {
          if (layouts[index]!.definition !== boundarySlot && ++authored === count) return index + 1;
        }

        return undefined;
      },
      isCurrent: () =>
        active === previous &&
        revision === expectedRevision &&
        !previous.disposed &&
        !previous.parked &&
        hostOwner.state === "mounted" &&
        owners.every((owner) => owner.isCommitted()) &&
        (view ? view.isCurrent() : !previous.page || (!!terminal && owners.every(committedTree))),
    });
  };

  const belongsToCandidate = (candidate: Candidate, owner: Owner): boolean => {
    for (let current: Owner | null = owner; current; current = current.parent)
      if (
        candidate.layers.some((layer) => layer.owner === current) ||
        candidate.page?.owner === current ||
        candidate.pendingPage?.owner === current ||
        candidate.errorPrefixOwner === current ||
        candidate.rootRoleOwner === current ||
        [...(candidate.routeRoles ?? [])].some(
          (role) => candidate.routeRoleOwners?.get(role.ownerId) === current,
        )
      )
        return true;

    return false;
  };

  const installDeliveredLayout = (
    candidate: Candidate,
    role: CandidateRouteRole,
    instance: ComponentInstance,
  ): void => {
    const owner = candidate.routeRoleOwners?.get(role.ownerId);
    const module = candidate.route.layouts[role.routeIndex];
    const errorBoundaryOwner = role.errorBoundaryOwnerId
      ? candidate.routeRoleOwners?.get(role.errorBoundaryOwnerId)
      : undefined;
    const children = role.childOutletId
      ? candidate.outletOutputs?.get(role.childOutletId)
      : undefined;

    if (
      role.role !== "layout" ||
      !owner ||
      !module ||
      instance.definition !== module.definition ||
      !role.childOutletId ||
      typeof children !== "object" ||
      children === null ||
      !("nodeType" in children) ||
      children.nodeType !== 11 ||
      instance.slots.get("children")?.current !== children ||
      (role.errorBoundaryOwnerId !== undefined && !errorBoundaryOwner)
    )
      throw new RenderFault(
        "route-adoption",
        "A delivered layout has no exact role, Owner or child outlet",
      );

    const layer: Layer = {
      owner,
      instance,
      children: children as DocumentFragment,
      contentOwner: instance.owner,
      ...(errorBoundaryOwner ? { errorBoundaryOwner } : {}),
      handledFailure: false,
      failureState: { handled: false },
      module,
    };
    const existingPosition = candidate.layoutIndices?.indexOf(role.routeIndex) ?? role.routeIndex;

    if (existingPosition >= 0 && existingPosition < candidate.layers.length) {
      candidate.layers = candidate.layers.map((entry, index) =>
        index === existingPosition ? layer : entry,
      );
    } else {
      const entries = candidate.layers.map((entry, index) => ({
        routeIndex: candidate.layoutIndices?.[index] ?? index,
        layer: entry,
      }));

      entries.push({ routeIndex: role.routeIndex, layer });
      entries.sort((left, right) => left.routeIndex - right.routeIndex);
      candidate.layers = entries.map((entry) => entry.layer);
      candidate.layoutIndices = entries.map((entry) => entry.routeIndex);
    }

    candidate.common = candidate.common.map((entry) => (entry.owner === owner ? layer : entry));
    candidate.childValues = candidate.layers.map((entry) => entry.children!);
    candidate.layerProps = candidate.layers.map((entry) =>
      preparedWithChildren(retainedComponentInputs(entry.instance), entry.children!),
    );
    candidate.commonProps = candidate.common.map((entry) =>
      preparedWithChildren(retainedComponentInputs(entry.instance), entry.children!),
    );
  };

  const captureBoundary = (owner: Owner): RouteHostBoundarySelection | undefined => {
    const candidate = active;

    if (
      !candidate ||
      candidate.disposed ||
      candidate.parked ||
      owner.signal.aborted ||
      !belongsToCandidate(candidate, owner)
    )
      return undefined;

    const asyncControl = asyncBoundaryControlFor(owner);
    const asyncView = asyncControl?.captureView();

    if (asyncControl && asyncView?.isCurrent())
      return { kind: "async", control: asyncControl, view: asyncView };

    const errorControl = errorBoundaryControlFor(owner);
    const errorView = errorControl?.captureError();

    if (errorControl && errorView?.isCurrent())
      return { kind: "error", control: errorControl, view: errorView };

    return undefined;
  };

  const publishProgressiveBoundary = async (
    prepared: PreparedRoute,
    boundary: PreparedProgressiveRouteBoundaryLive,
    assertResponseActive: () => void,
  ): Promise<RouteHostProgressiveBoundaryResult | void> => {
    assertResponseActive();
    const candidate = preparedCandidates.get(prepared);

    if (
      !candidate ||
      candidate !== active ||
      !candidate.installed ||
      candidate.disposed ||
      candidate.parked ||
      candidate.route.inputs.signal.aborted ||
      !belongsToCandidate(candidate, boundary.owner) ||
      (boundary.frame.outcome !== "cancelled" && boundary.owner.signal.aborted)
    )
      throw new RenderFault(
        "route-adoption-stale",
        "A progressive boundary no longer belongs to the active route candidate",
      );

    if (boundary.frame.outcome === "client-deferred")
      throw new RenderFault(
        "route-adoption-cancelled",
        "The active route has no client deferral authority",
      );

    if (boundary.frame.outcome === "cancelled") {
      const cancellation = boundary.cancelledBoundary;

      if (!cancellation)
        throw new RenderFault(
          "route-adoption",
          "A cancelled boundary has no retained actual host control",
        );

      const cleanupFaults = cancellation.control.cancelClaim(
        cancellation.selectedOwner,
        new RenderFault("route-update-cancelled", "The original route boundary was cancelled"),
      );

      assertResponseActive();
      boundary.commit();
      return { cleanupFaults };
    }

    if (boundary.failedBoundary) {
      const failed = boundary.failedBoundary;
      const adoption = failed.control.adoptFailure(failed.selectedOwner, failed.failure);

      assertResponseActive();
      boundary.commit();
      const cleanupFaults = [...adoption.cleanupFaults];

      try {
        runtime.context.scheduler.flush();
        runtime.context.scheduler.requestEffects();
      } catch (error) {
        cleanupFaults.push(error);
      }

      return { report: adoption.report, cleanupFaults };
    }

    if (!boundary.region)
      throw new RenderFault(
        "route-adoption",
        "A rendered progressive boundary has no verified native region",
      );

    const range = boundary.range;
    const rangeOutput = claimedRangeOutput(range.start, range.end, range.segments);
    const rangeSegments = (): readonly NativeDOMSegment[] | undefined =>
      nativeLayoutSegmentsForOutput(rangeOutput);
    const rangeIsCurrent = (): boolean => {
      const segments = rangeSegments();

      return Boolean(
        segments?.length &&
        segments.every(
          (segment, index) =>
            segment.ordinal === index &&
            segment.start.parentNode === segment.parent &&
            segment.end.parentNode === segment.parent &&
            runtime.context.container.contains(segment.start),
        ),
      );
    };

    if (!rangeIsCurrent())
      throw new RenderFault(
        "route-adoption-stale",
        "A progressive route range is no longer connected to its claim",
      );

    const cleanupFaults: unknown[] = [];

    if (boundary.selectedError) {
      const adoptedCleanupFaults = await boundary.selectedError.control.adoptFailure(
        boundary.selectedError.contentOwner,
        boundary.selectedError.failure,
        boundary.selectedError.errorOwner,
      );

      cleanupFaults.push(...adoptedCleanupFaults);
      assertResponseActive();

      if (cleanupFaults.length)
        throw new AggregateError(cleanupFaults, "Progressive error-boundary cleanup failed");

      const adoptedErrorMatches = boundary.selectedError.control.matchesSelectedError(
        boundary.selectedError.errorOwner,
        boundary.selectedError.failure,
      );

      if (
        candidate !== active ||
        candidate.disposed ||
        candidate.parked ||
        !candidate.installed ||
        candidate.route.inputs.signal.aborted ||
        boundary.selectedError.owner.signal.aborted ||
        !adoptedErrorMatches ||
        !rangeIsCurrent()
      )
        throw new RenderFault(
          "route-adoption-stale",
          "The route candidate changed while error cleanup settled",
        );
    } else {
      const control = boundary.boundaryHost?.control;
      const selected = control?.captureView();

      if (
        !control ||
        !selected ||
        selected.kind !== "loading" ||
        !control.adoptContent ||
        !boundary.boundaryHost
      )
        throw new RenderFault(
          "route-adoption",
          "A progressive async boundary has no selected loading control",
        );

      cleanupFaults.push(...control.adoptContent(selected, boundary.boundaryHost.contentOwner));
    }

    assertResponseActive();

    if (cleanupFaults.length)
      throw new AggregateError(cleanupFaults, "Progressive route boundary cleanup failed");

    if (!rangeIsCurrent())
      throw new RenderFault(
        "route-adoption-stale",
        "A progressive route range changed before publication",
      );

    const nativeRange = nativeLayoutRangeFor(rangeOutput);

    if (nativeRange) {
      const regionRange = nativeLayoutRangeFor(boundary.region);
      const regionParts = regionRange ? [boundary.region] : [...boundary.region.childNodes];

      publishNativeLayoutRange(nativeRange, boundary.region, regionParts, nativeRange.revision + 1);
    } else {
      const retired = range.start.ownerDocument.createDocumentFragment();

      moveNativeLayoutContents(rangeOutput, retired);
      insertNativeLayoutOutput(rangeOutput, boundary.region);
    }

    boundary.markPublished();
    boundary.commit();

    for (const host of boundary.newBoundaryHosts) {
      if (!host.control)
        throw new RenderFault(
          "route-adoption",
          "A newly visible async range has no actual restored host",
        );
    }

    const pendingPage = candidate.pendingPage;

    if (pendingPage && boundary.frame.outcome === "fulfilled") {
      const allocations = boundary.frame.inputAllocations ?? [];
      const pageHost = boundary.newBoundaryHosts.find(
        (host) =>
          host.contentOwner === pendingPage.contentOwner &&
          host.descriptor.slot === "async:filesystem-loading",
      );

      if (pageHost) {
        const allocation = allocations.find(
          (entry) => entry.ownerId === pendingPage.contentOwner.identity,
        );

        if (!allocation)
          throw new RenderFault(
            "route-adoption",
            "A delivered Page loading host has no exact input allocation",
          );

        candidate.pendingPage = {
          ...pendingPage,
          mappedInputsId: allocation.id,
          boundaryOwner: pageHost.owner,
          waitingBoundaryOwner: pageHost.owner,
        };
      } else {
        let nearest: PreparedProgressiveRouteBoundaryLive["newBoundaryHosts"][number] | undefined;
        const depth = (owner: Owner): number => {
          let count = 0;

          for (let current: Owner | null = owner; current; current = current.parent) count++;
          return count;
        };

        for (const host of boundary.newBoundaryHosts) {
          if (
            host.contentOwner === pendingPage.contentOwner ||
            !ownerIsWithin(pendingPage.contentOwner, host.contentOwner.identity)
          )
            continue;

          if (!nearest || depth(host.contentOwner) > depth(nearest.contentOwner)) nearest = host;
        }

        if (nearest)
          candidate.pendingPage = { ...pendingPage, waitingBoundaryOwner: nearest.owner };
      }
    }

    const newOwners = new Set(boundary.newOwners);
    const roots = boundary.newOwners.filter(
      (owner) => !owner.parent || !newOwners.has(owner.parent),
    );

    for (const owner of boundary.newOwners) owner.commitDeferred = false;

    for (const owner of roots)
      if (owner.state === "building" || owner.state === "mounted") owner.commit();

    if (boundary.frame.outcome === "fulfilled") {
      for (const role of candidate.routeRoles ?? []) {
        const contentOwnerId = role.contentOwnerId;

        if (!contentOwnerId) continue;
        const instance = boundary.newInstances.get(contentOwnerId);

        if (!instance) continue;
        const owner = candidate.routeRoleOwners?.get(role.ownerId);
        const module =
          role.role === "page" ? candidate.route.page : candidate.route.layouts[role.routeIndex];

        if (
          !owner ||
          !module ||
          instance.definition !== module.definition ||
          instance.output instanceof Promise
        )
          throw new RenderFault(
            "route-adoption",
            "A delivered route continuation has another actual role or definition",
          );

        const errorBoundaryOwner = role.errorBoundaryOwnerId
          ? candidate.routeRoleOwners?.get(role.errorBoundaryOwnerId)
          : undefined;

        if (role.errorBoundaryOwnerId && !errorBoundaryOwner)
          throw new RenderFault(
            "route-adoption",
            "A delivered route role lost its actual error Owner",
          );

        if (role.role === "page") {
          const failureState = candidate.pendingPage?.failureState ?? { handled: false };

          candidate.page = {
            owner,
            instance,
            contentOwner: instance.owner,
            ...(errorBoundaryOwner ? { errorBoundaryOwner } : {}),
            handledFailure: failureState.handled,
            failureState,
          };
          candidate.pendingPage = undefined;
          if (candidate.errorPrefixOwner === owner) candidate.errorPrefixOwner = undefined;
          continue;
        }

        installDeliveredLayout(candidate, role, instance);
        if (candidate.errorPrefixOwner === owner) candidate.errorPrefixOwner = undefined;
      }
    }

    if (boundary.selectedError) {
      const page = candidate.pendingPage ?? candidate.page;
      const viewOwnerId =
        boundary.selectedError.selection.kind === "error"
          ? boundary.selectedError.selection.viewOwnerId
          : undefined;
      const fallback =
        viewOwnerId && page?.errorBoundaryOwner === boundary.selectedError.owner
          ? [...boundary.newInstances.values()].find(
              (instance) =>
                candidate.route.page.error === instance.definition &&
                ownerIsWithin(instance.owner, viewOwnerId),
            )
          : undefined;

      if (page && fallback) {
        const failureState = page.failureState;

        candidate.page = {
          owner: page.owner,
          instance: fallback,
          contentOwner: fallback.owner,
          ...(page.errorBoundaryOwner ? { errorBoundaryOwner: page.errorBoundaryOwner } : {}),
          handledFailure: failureState.handled,
          failureState,
        };
        candidate.pendingPage = undefined;
      }
    }

    refreshAdoptedErrorPageRole(candidate);
    runtime.context.scheduler.flush();
    runtime.context.scheduler.requestEffects();
  };

  const restoreFilesystemAsyncBoundary = (
    module: RouteHostModule,
    claim: AsyncBoundaryClaimV1,
    instances: ReadonlyMap<string, ComponentInstance>,
    mappings: RouteMappedInputsRestoreContext,
    mappingId: string,
  ): boolean => {
    if (!module.loading || claim.descriptor.slot !== "async:filesystem-loading") return false;

    let currentInstance = instances.get(claim.contentOwner.identity);

    if (
      currentInstance &&
      (currentInstance.owner !== claim.contentOwner ||
        currentInstance.definition !== module.definition)
    )
      currentInstance = undefined;

    const publishCurrentInstance = (instance: ComponentInstance): void => {
      currentInstance = instance;
      const candidate = active;

      if (
        !candidate ||
        !candidate.installed ||
        candidate.disposed ||
        candidate.parked ||
        candidate.route.inputs.signal.aborted ||
        instance.definition !== module.definition ||
        !belongsToCandidate(candidate, claim.boundaryOwner)
      )
        return;

      const layerIndex = candidate.layers.findIndex(
        (layer) =>
          layer.module.definition === module.definition &&
          ownerIsWithin(claim.boundaryOwner, layer.owner.identity),
      );
      const pagePart = candidate.page ?? candidate.pendingPage;
      const isPage =
        candidate.route.page.definition === module.definition &&
        pagePart !== undefined &&
        ownerIsWithin(claim.boundaryOwner, pagePart.owner.identity);
      const ownerDepth = (owner: Owner): number => {
        let depth = 0;

        for (let current: Owner | null = owner; current; current = current.parent) depth++;
        return depth;
      };
      const layerDepth = layerIndex < 0 ? -1 : ownerDepth(candidate.layers[layerIndex]!.owner);
      const pageDepth = isPage ? ownerDepth(pagePart!.owner) : -1;

      if (layerDepth < 0 && pageDepth < 0) {
        const role = candidate.routeRoles?.find(
          (entry) =>
            entry.role === "layout" && entry.contentOwnerId === claim.contentOwner.identity,
        );

        if (role) installDeliveredLayout(candidate, role, instance);
        return;
      }

      if (pageDepth > layerDepth) {
        candidate.page = {
          owner: pagePart!.owner,
          instance,
          contentOwner: instance.owner,
          ...(pagePart!.errorBoundaryOwner
            ? { errorBoundaryOwner: pagePart!.errorBoundaryOwner }
            : {}),
          handledFailure: false,
          failureState: pagePart!.failureState,
        };
        candidate.pendingPage = undefined;
        refreshAdoptedErrorPageRole(candidate);
        return;
      }

      const prior = candidate.layers[layerIndex]!;
      const children = instance.slots.get("children")?.current;
      const childValue =
        typeof children === "object" &&
        children !== null &&
        "nodeType" in children &&
        children.nodeType === 11
          ? (children as DocumentFragment)
          : (candidate.childValues[layerIndex] ??
            prior.children ??
            runtime.context.document.createDocumentFragment());
      const replacement: Layer = {
        ...prior,
        instance,
        contentOwner: instance.owner,
        children: childValue,
        handledFailure: false,
        failureState: { handled: false },
      };

      candidate.layers = candidate.layers.map((layer, index) =>
        index === layerIndex ? replacement : layer,
      );
      candidate.common = candidate.common.map((layer) =>
        layer.owner === prior.owner ? replacement : layer,
      );
      candidate.childValues = candidate.childValues.map((value, index) =>
        index === layerIndex ? childValue : value,
      );
      const prepared = preparedWithChildren(retainedComponentInputs(instance), childValue);

      candidate.layerProps = candidate.layerProps.map((value, index) =>
        index === layerIndex ? prepared : value,
      );
      candidate.commonProps = candidate.commonProps.map((value, index) =>
        candidate.common[index]?.owner === replacement.owner ? prepared : value,
      );
    };

    const writers: AsyncBoundaryWritersV1 = {
      loading(owner) {
        const instance = instantiateComponent(
          owner,
          prepareComponent(module.loading!, {} as never),
        );

        return instance.output;
      },
      content(owner) {
        const current =
          currentInstance &&
          currentInstance.owner !== claim.contentOwner &&
          currentInstance.definition === module.definition &&
          ownerIsWithin(currentInstance.owner, claim.boundaryOwner.identity)
            ? currentInstance
            : undefined;
        const prepared = current
          ? retainedComponentInputs(current)
          : mappings.readPreparedInputs(
              claim.contentOwner,
              module.definition,
              mappingId,
              owner,
              claim.boundaryOwner,
            );
        const incoming = Object.fromEntries(
          prepared.entries.map(([name, value]) => {
            const slot = prepared.schema.get(name);

            return [
              name,
              slot?.kind === "value" && typeof value === "function"
                ? dynamic(() => value())
                : value,
            ];
          }),
        );

        return component(
          owner,
          module.definition,
          incoming as never,
          "filesystem-page",
          publishCurrentInstance,
        );
      },
    };
    const control = restoreAsyncBoundaryHost(claim, writers);

    if (restoredFilesystemAsyncHosts.has(claim.contentOwner))
      throw new RenderFault(
        "route-adoption",
        "A filesystem content Owner already has a restored async host",
      );

    restoredFilesystemAsyncHosts.set(claim.contentOwner, { claim, control });
    return true;
  };

  const restoreFilesystemErrorBoundary = (
    module: RouteHostModule,
    claim: ErrorBoundaryClaimV1,
  ): boolean => {
    if (!module.error || claim.descriptor.slot !== "filesystem-error") return false;

    const routePart = (
      candidate: Candidate,
    ): { role: CandidateErrorRole; owner: Owner } | undefined => {
      const role = candidate.routeRoles?.find((entry) => {
        const errorOwner = entry.errorBoundaryOwnerId
          ? candidate.routeRoleOwners?.get(entry.errorBoundaryOwnerId)
          : undefined;

        return errorOwner === claim.boundaryOwner;
      });
      const owner = role ? candidate.routeRoleOwners?.get(role.ownerId) : undefined;

      if (role?.role === "error") {
        const currentError = module.error;
        const checked = candidate.route.checkedErrors?.find(
          (entry) => entry.routeNodeId === role.routeNodeId,
        );
        const declaration = [
          ...(candidate.route.errorModules ?? []),
          ...candidate.route.layouts,
          candidate.route.page,
        ].find((entry) => routeHostNodeId(entry) === role.routeNodeId && entry.error !== undefined);

        if (
          !owner ||
          !checked ||
          !currentError ||
          role.moduleId !== checked.moduleId ||
          role.componentId !== checked.componentId ||
          routeHostNodeId(module) !== role.routeNodeId ||
          declaration?.error !== currentError ||
          componentResumeDescriptor(currentError).componentId !== checked.componentId
        )
          throw new RenderFault(
            "route-adoption",
            "The selected error role differs from its checked declaration or actual route Owner",
          );
      }

      if (role && owner)
        return {
          role: { role: role.role, routeIndex: role.routeIndex, ownerId: role.ownerId },
          owner,
        };

      const layoutPosition = candidate.layers.findIndex(
        (layer) =>
          layer.module.error === module.error &&
          ownerIsWithin(claim.boundaryOwner, layer.owner.identity),
      );

      if (layoutPosition >= 0) {
        const layer = candidate.layers[layoutPosition]!;
        const routeIndex = candidate.layoutIndices?.[layoutPosition] ?? layoutPosition;

        return {
          role: {
            role: "layout",
            routeIndex,
            ownerId: layer.owner.identity,
          },
          owner: layer.owner,
        };
      }

      const page = candidate.page ?? candidate.pendingPage;

      if (
        candidate.route.page.error === module.error &&
        page &&
        ownerIsWithin(claim.boundaryOwner, page.owner.identity)
      )
        return {
          role: {
            role: "page",
            routeIndex: 0,
            ownerId: page.owner.identity,
          },
          owner: page.owner,
        };

      return undefined;
    };

    const markFailure = (failure: unknown): void => {
      const candidate = active;

      if (
        !candidate ||
        candidate.disposed ||
        candidate.parked ||
        candidate.route.inputs.signal.aborted
      )
        return;

      const part = routePart(candidate);

      if (!part) return;
      const selected =
        part.role.role === "error"
          ? candidate.errorFallback
          : part.role.role === "page"
            ? (candidate.page ?? candidate.pendingPage)
            : candidate.layers[
                candidate.layoutIndices?.indexOf(part.role.routeIndex) ?? part.role.routeIndex
              ];

      if (selected && "failureState" in selected) {
        selected.failureState.handled = true;
        selected.failureState.error = failure;
      }
    };

    const updateFallback = (instance: ComponentInstance): void => {
      const candidate = active;

      if (
        !candidate ||
        !candidate.installed ||
        candidate.disposed ||
        candidate.parked ||
        candidate.route.inputs.signal.aborted ||
        instance.definition !== module.error
      )
        return;

      const part = routePart(candidate);

      if (!part) return;
      const prior =
        part.role.role === "error"
          ? candidate.errorFallback
          : part.role.role === "page"
            ? (candidate.page ?? candidate.pendingPage)
            : candidate.layers[
                candidate.layoutIndices?.indexOf(part.role.routeIndex) ?? part.role.routeIndex
              ];
      const failureState =
        prior && "failureState" in prior ? prior.failureState : { handled: false };
      const replacement: PreparedPart = {
        owner: part.owner,
        instance,
        contentOwner: instance.owner,
        errorBoundaryOwner: claim.boundaryOwner,
        handledFailure: failureState.handled,
        failureState,
      };

      if (part.role.role === "error") {
        candidate.errorFallback = replacement;
        return;
      }

      if (part.role.role === "page") {
        candidate.page = replacement;
        candidate.pendingPage = undefined;
        return;
      }

      const index = candidate.layoutIndices?.indexOf(part.role.routeIndex) ?? part.role.routeIndex;

      if (index < 0 || index >= candidate.layers.length) return;
      const priorLayer = candidate.layers[index]!;
      const children = priorLayer.children ?? candidate.childValues[index];

      if (!children)
        throw new RenderFault(
          "route-adoption",
          "A restored layout error view lost its actual child outlet",
        );

      const layer: Layer = {
        ...replacement,
        ...(children ? { children } : {}),
        module: candidate.route.layouts[part.role.routeIndex]!,
      };

      candidate.layers = candidate.layers.map((entry, item) => (item === index ? layer : entry));
      const props = preparedWithChildren(retainedComponentInputs(instance), children);

      candidate.layerProps = candidate.layerProps.map((entry, item) =>
        item === index ? props : entry,
      );
      candidate.common = candidate.common.map((entry) =>
        entry.owner === part.owner ? layer : entry,
      );
      candidate.commonProps = candidate.commonProps.map((entry, item) =>
        candidate.common[item]?.owner === part.owner ? props : entry,
      );
    };

    const selectErrorStyles = (): void | PromiseLike<void> => {
      const candidate = active;

      if (
        !module.errorStyleKey ||
        !candidate ||
        candidate.disposed ||
        candidate.parked ||
        candidate.route.inputs.signal.aborted
      )
        return;

      candidate.styleSelection = module.errorStyleKey;
      const preparation = candidate.styles?.prepareRestore?.(
        candidate.styleSelection,
        candidate.route.inputs.signal,
      );

      if (preparation) {
        const ready = Promise.resolve(preparation).then(() => {
          if (
            !candidate.route.inputs.signal.aborted &&
            !candidate.disposed &&
            (candidate.installed ? active === candidate : buildingCandidate === candidate)
          )
            candidate.styles?.activate(candidate.styleSelection);
        });

        candidate.styleReady = candidate.styleReady
          ? Promise.all([candidate.styleReady, ready]).then(() => undefined)
          : ready;
        return ready;
      }

      if (candidate.installed && active === candidate)
        candidate.styles?.activate(candidate.styleSelection);
    };

    const control = restoreErrorBoundaryHost(
      claim,
      (owner, readError) =>
        component(
          owner,
          module.error!,
          { error: readError() } as never,
          "filesystem-error",
          updateFallback,
        ),
      markFailure,
      selectErrorStyles,
    );

    restoredFilesystemErrorHosts.set(claim.boundaryOwner, { claim, control });
    return true;
  };

  const finishCandidate = (
    candidate: Candidate,
    previous: Candidate | undefined,
    preparedRevision: number,
  ): PreparedRoute => {
    const route = candidate.route;
    const common = candidate.common;
    const staged = candidate.staged;

    const onAbort = () => disposeCandidate(candidate, route.inputs.signal.reason);

    candidates.add(candidate);

    route.inputs.signal.addEventListener("abort", onAbort, { once: true });

    candidate.abort = () => route.inputs.signal.removeEventListener("abort", onAbort);

    if (route.inputs.signal.aborted) onAbort();

    const routeRoot = (): Owner | undefined =>
      layerForLayout(candidate, common.length)?.owner ??
      candidate.page?.owner ??
      candidate.pendingPage?.owner ??
      candidate.errorPrefixOwner ??
      candidate.rootRoleOwner;

    const reparent = (owner: Owner, parent: Owner): void => {
      owner.reparent(parent);
    };

    candidate.park = (preserving) => {
      if (!candidate.installed || candidate.parked || candidate.disposed) return;

      const retained = preserving ?? new Set<Owner>();
      const root =
        candidate.layers.find((layer) => !retained.has(layer.owner))?.owner ??
        candidate.page?.owner ??
        candidate.pendingPage?.owner ??
        candidate.errorPrefixOwner ??
        candidate.rootRoleOwner ??
        routeRoot();

      if (!root) return;

      if (root === candidate.rootRoleOwner && candidate.root === rootFragment) {
        // The claimed outlet stays with the host. Keep this route's logical parts
        // before the next installation publishes its own content into that outlet.
        const outlet = nativeLayoutRangeFor(rootFragment);

        if (!outlet || outlet.owner !== hostOwner)
          throw new RenderFault("route-adoption", "The claimed root outlet lost its host");

        candidate.root = outlet.parts;
      }

      const terminal = replacementSnapshot(candidate).terminal;
      const asyncControl = candidate.page?.views?.async;
      const retainedContent = asyncControl?.captureRetainedContent();

      candidate.parkedPageSelection =
        terminal?.kind === "page" &&
        terminal.instance === candidate.page?.instance &&
        (!asyncControl || retainedContent)
          ? {
              page: candidate.page!,
              ...(asyncControl && retainedContent ? { asyncControl, retainedContent } : {}),
            }
          : undefined;
      candidate.parkedErrorViews = candidate.adoptedErrorPageState?.boundaries.flatMap(
        ({ control }) => {
          const view = control.captureError();

          return view ? [{ control, viewOwner: view.viewOwner, failure: view.error }] : [];
        },
      );

      candidate.parkedParent = root.parent;

      root.suspend();

      if (root.parent !== hostOwner) reparent(root, hostOwner);

      candidate.parkedRoot = root;
      candidate.parked = true;
      refreshNativeMetadata();
    };
    candidate.restore = () => {
      if (!candidate.installed || !candidate.parked || candidate.disposed) return;

      // A parked candidate has already completed style readiness. Select its
      // vector before any outlet publication or Owner resume can run effects.
      candidate.styles?.activate(candidate.styleSelection);

      const root = candidate.parkedRoot ?? routeRoot();

      if (!root) return;

      const parent =
        candidate.parkedParent && candidate.parkedParent.state !== "destroyed"
          ? candidate.parkedParent
          : hostOwner;
      const detached: Array<readonly [Owner, Owner]> = [];
      const suspendedAncestors: Owner[] = [];

      if (root.parent !== parent && root.parent) reparent(root, hostOwner);

      let ancestor: Owner | null = parent;

      while (ancestor && ancestor.state === "suspended") {
        suspendedAncestors.push(ancestor);

        for (const child of ancestor.children.slice()) {
          if (child.state === "suspended" && child !== root) {
            reparent(child, hostOwner);

            detached.push([child, ancestor]);
          }
        }

        const prior: Owner | null = ancestor.parent;

        if (prior && prior.state === "suspended") {
          reparent(ancestor, hostOwner);

          detached.push([ancestor, prior]);
        }

        ancestor = prior;
      }

      for (let index = 0; index < candidate.layers.length; index++) {
        const layer = candidate.layers[index]!;
        const props = candidate.layerProps[index];

        if (props && layer.owner.state !== "destroyed")
          runtime.context.scheduler.reconcile(() => publishComponent(layer.instance, props));
      }

      if (candidate.common.length) {
        for (let index = 0; index < candidate.common.length; index++) {
          const layer = candidate.common[index]!;

          runtime.context.scheduler.reconcile(() => {
            publishComponent(layer.instance, candidate.commonProps[index]!);
          });
        }
      } else {
        rootOutput.set(candidate.root);
      }

      runtime.context.scheduler.flush();

      // Publish the retained native range while every suspended owner is
      // still paused. Rebinding before this point would inspect a detached
      // target and turn a cache restore into a false binding fault.
      for (const item of suspendedAncestors.slice().reverse()) item.resume();

      for (const [owner, prior] of detached.slice().reverse()) {
        if (owner.state === "suspended" && prior.state === "mounted") reparent(owner, prior);
      }

      if (root.parent !== parent) reparent(root, parent);

      if (root.state === "suspended") root.resume();

      candidate.parked = false;
      candidate.parkedRoot = undefined;
      candidate.parkedPageSelection = undefined;
      candidate.parkedErrorViews = undefined;
      refreshAdoptedErrorPageRole(candidate);
      active = candidate;
      revision++;
      refreshNativeMetadata();

      runtime.context.scheduler.requestEffects();
    };

    const prepared: PreparedRoute & { readonly ready?: Promise<void> } = {
      get ready(): Promise<void> | undefined {
        return candidate.ready;
      },

      get title(): string | undefined {
        const expectedRevision = revision;

        while (candidateIsCurrent(candidate, expectedRevision)) {
          const selection = captureVisibleMetadataSelection(candidate, expectedRevision);

          if (!selection) return undefined;

          const metadata = resolveNativeMetadataProjection(runtime.owner);

          if (!candidateIsCurrent(candidate, expectedRevision)) return undefined;

          const current = captureVisibleMetadataSelection(candidate, expectedRevision);

          if (!current) return undefined;

          if (sameMetadataOwnerSet(selection.owners, current.owners)) return metadata.title;
        }

        return undefined;
      },

      captureUpdateView() {
        if (!candidate.installed || active !== candidate || candidate.disposed || candidate.parked)
          return undefined;

        const snapshot = replacementSnapshot(candidate);

        return snapshot.terminal && snapshot.isCurrent() ? snapshot : undefined;
      },

      get renderFailure(): RouteRenderFailure | undefined {
        const failure = [...candidate.layers, ...(candidate.page ? [candidate.page] : [])].find(
          (part) => part.failureState.handled,
        );

        return failure ? { error: failure.failureState.error } : undefined;
      },

      get owners(): readonly Owner[] {
        return Object.freeze([...common.map((layer) => layer.owner), ...staged]);
      },

      prepareRouteData(values: readonly MatchedRouteLoadValueV1[]): PreparedRouteDataStage {
        if (!candidate.installed || active !== candidate || candidate.disposed || candidate.parked)
          throw new RenderFault(
            "route-data-stale",
            "The route-data candidate is not the active route",
          );

        const expectedRevision = revision;
        const selectedPageRouteNodeId =
          route.selectedPageRouteNodeId ?? routeHostNodeId(route.page);
        const publications: ReturnType<typeof prepareRouteDataPublication>[] = [];
        const seen = new Set<ComponentInstance>();

        const stage = (instance: ComponentInstance | undefined, routeNodeId: string): void => {
          if (
            !instance ||
            seen.has(instance) ||
            !hasFrameworkPageInput(instance.definition, "routeData")
          )
            return;

          if (instance.owner.state === "cleaning" || instance.owner.state === "destroyed") return;

          seen.add(instance);
          const data = routeDataForRole(values, routeNodeId, selectedPageRouteNodeId);
          const publication = prepareRouteDataPublication(instance, data);

          if (publication) publications.push(publication);
        };

        for (const layer of candidate.layers) {
          const routeNodeId = routeHostNodeId(layer.module);

          stage(layer.instance, routeNodeId);
          stage(layer.views?.fallback, routeNodeId);
        }

        const page = candidate.page;

        if (page) {
          const routeNodeId = routeHostNodeId(route.page);

          stage(page.instance, routeNodeId);
          stage(page.views?.fallback, routeNodeId);
        }

        if (candidate.errorFallback) {
          const module = [...(route.errorModules ?? []), ...route.layouts, route.page].find(
            (entry) =>
              entry.definition === candidate.errorFallback!.instance.definition ||
              entry.error === candidate.errorFallback!.instance.definition,
          );

          if (module) stage(candidate.errorFallback.instance, routeHostNodeId(module));
        }

        let status: "staged" | "published" | "discarded" = "staged";
        const assertCurrent = (): void => {
          if (
            status !== "staged" ||
            disposed ||
            !candidate.installed ||
            candidate.disposed ||
            candidate.parked ||
            active !== candidate ||
            revision !== expectedRevision ||
            route.inputs.signal.aborted
          )
            throw new RenderFault(
              "route-data-stale",
              "The active route changed before route-data publication",
            );
        };

        return {
          recheck() {
            assertCurrent();

            for (const publication of publications) publication?.recheck();
          },

          publish() {
            assertCurrent();

            for (const publication of publications) publication?.recheck();
            for (const publication of publications) publication?.publish();

            status = "published";

            for (const publication of publications) publication?.notify();
          },

          discard() {
            if (status !== "staged") return;

            for (const publication of publications) publication?.discard();
            status = "discarded";
          },
        };
      },

      prepareRestore(signal?: AbortSignal) {
        return candidate.styles?.prepareRestore?.(candidate.styleSelection, signal);
      },

      prepareInstall(signal?: AbortSignal) {
        return candidate.styles?.prepareRestore?.(candidate.styleSelection, signal);
      },

      install(_options?: PreparedRouteInstallOptions) {
        if (disposed || hostOwner.state === "cleaning" || hostOwner.state === "destroyed")
          throw new RenderFault("disposed", "The route host runtime has been disposed");

        if (candidate.disposed)
          throw new RenderFault("disposed", "The route candidate was disposed");

        if (candidate.installed || revision !== preparedRevision)
          throw new RenderFault("route-stale", "The route candidate is no longer current");

        if (candidate.adoption) {
          candidate.styles?.activate(candidate.styleSelection);

          candidate.installed = true;
          active = candidate;
          revision++;
          refreshNativeMetadata();

          return;
        }

        const failedCommonIndex = common.findIndex((layer) => layer.failureState.handled);

        if (failedCommonIndex >= 0) {
          const retainedCount = failedCommonIndex + 1;

          candidate.common = common.slice(0, retainedCount);
          candidate.layers = candidate.layers.slice(0, retainedCount);
          candidate.layoutIndices = candidate.layoutIndices?.slice(0, retainedCount);
          candidate.commonProps = candidate.commonProps.slice(0, retainedCount);
          candidate.layerProps = candidate.layerProps.slice(0, retainedCount);
          candidate.childValues = candidate.childValues.slice(0, retainedCount);
        }

        const validationCommon =
          failedCommonIndex >= 0 ? candidate.common.slice(0, failedCommonIndex) : candidate.common;
        const invalid = validationCommon.findIndex(
          (layer, index) =>
            !canPublishComponentExcept(
              layer.instance,
              candidate.commonProps[index]!,
              new Set(["children"]),
            ),
        );

        if (invalid >= 0) {
          const error = new RenderFault(
            "route-props",
            `A retained route component at layer ${invalid} can no longer accept its captured props snapshot`,
          );

          disposeCandidate(candidate, error);

          throw error;
        }

        if (candidate.recovery)
          runtime.context.scheduler.requestRecreation(
            (previous ? layerForLayout(previous, candidate.common.length)?.owner : undefined) ??
              previous?.page?.owner ??
              previous?.pendingPage?.owner ??
              previous?.errorPrefixOwner ??
              previous?.rootRoleOwner ??
              hostOwner,
          );

        if (!connected) {
          append(target, rootFragment, runtime.context.document);

          connected = true;
        }

        if (previous && !previous.disposed) {
          previous.abort();

          if (_options?.preserving && !_options.disposePrevious)
            previous.park?.(_options.preserving);
          else {
            const retainedOutgoing = layerForLayout(previous, candidate.common.length)?.owner;
            const outgoing =
              retainedOutgoing &&
              retainedOutgoing.state !== "destroyed" &&
              retainedOutgoing.state !== "cleaning"
                ? retainedOutgoing
                : (previous.page?.owner ??
                  previous.pendingPage?.owner ??
                  previous.errorPrefixOwner);

            if (
              !outgoing &&
              (!candidate.forcedReplacement ||
                previous.page ||
                previous.layers.length !== candidate.common.length)
            )
              throw new RenderFault("route-invalid", "The active route has no root owner");

            if (outgoing)
              outgoing.disposeSync(new RenderFault("route-replaced", "The route was replaced"));

            previous.disposed = true;

            candidates.delete(previous);
          }
        }

        try {
          candidate.build?.();

          if (route.inputs.signal.aborted) throw route.inputs.signal.reason;

          candidate.styles?.activate(candidate.styleSelection);

          for (const publication of candidate.routeDataPublications ?? []) publication.recheck();
          for (const publication of candidate.routeDataPublications ?? []) publication.publish();
          for (const publication of candidate.routeDataPublications ?? []) publication.notify();
        } catch (error) {
          if (candidate.forcedReplacement) {
            const failures = [error];

            if (previous) {
              previous.disposed = true;
              candidates.delete(previous);

              if (!previous.parked && !previous.stylesReleased) {
                previous.stylesReleased = true;

                try {
                  previous.styles?.release();
                } catch (cleanupError) {
                  failures.push(cleanupError);
                }
              }
            }

            try {
              candidate.common[0]?.owner.disposeSync(error);
            } catch (cleanupError) {
              failures.push(cleanupError);
            }

            try {
              rootOutput.set(null);
            } catch (cleanupError) {
              failures.push(cleanupError);
            }

            candidate.abort();
            candidate.disposed = true;

            if (!candidate.stylesReleased) {
              candidate.stylesReleased = true;

              try {
                candidate.styles?.release();
              } catch (cleanupError) {
                failures.push(cleanupError);
              }
            }

            candidates.delete(candidate);

            if (active === previous || active === candidate) {
              active = undefined;
              revision++;
            }

            try {
              disposeStaged(candidate, error);
            } catch (cleanupError) {
              failures.push(cleanupError);
            }

            throw failures.length === 1
              ? error
              : new AggregateError(failures, "Route replacement failed");
          }

          candidate.abort();

          candidate.disposed = true;

          if (!candidate.stylesReleased) {
            candidate.stylesReleased = true;

            candidate.styles?.release();
          }

          candidates.delete(candidate);

          if (active === previous) {
            active = undefined;
            revision++;
          }

          disposeStaged(candidate, error);

          throw error;
        }

        if (previous && !previous.parked && !previous.stylesReleased) {
          previous.stylesReleased = true;

          previous.styles?.release();
        }

        if (candidate.common.length) {
          if (failedCommonIndex < 0)
            for (let index = 0; index < candidate.common.length; index++) {
              const layer = candidate.common[index]!;

              runtime.context.scheduler.reconcile(() =>
                publishComponent(layer.instance, candidate.commonProps[index]!),
              );
            }
        } else {
          rootOutput.set(candidate.root);
        }

        // A page can finish through an enclosing route error boundary before
        // its terminal candidate installs. The boundary has already replaced
        // the visible tree, so retain the last live layout owner as the
        // candidate root rather than treating the handled page teardown as a
        // malformed route.
        const first =
          layerForLayout(candidate, candidate.common.length)?.owner ??
          ((
            candidate.page?.owner ??
            candidate.pendingPage?.owner ??
            candidate.errorPrefixOwner ??
            candidate.rootRoleOwner
          )?.state !== "destroyed" &&
          (
            candidate.page?.owner ??
            candidate.pendingPage?.owner ??
            candidate.errorPrefixOwner ??
            candidate.rootRoleOwner
          )?.state !== "cleaning"
            ? (candidate.page?.owner ??
              candidate.pendingPage?.owner ??
              candidate.errorPrefixOwner ??
              candidate.rootRoleOwner)
            : undefined) ??
          candidate.layers
            .slice()
            .reverse()
            .find((layer) => layer.owner.state !== "destroyed" && layer.owner.state !== "cleaning")
            ?.owner;

        if (!first) throw new RenderFault("route-invalid", "The route candidate has no root owner");

        first.commitDeferred = false;

        if (hostOwner.state === "building") hostOwner.commit();
        else if (first.state === "building") first.commit();

        candidate.installed = true;
        active = candidate;
        revision++;
        refreshNativeMetadata();

        runtime.context.scheduler.flush();

        runtime.context.scheduler.requestEffects();
      },

      park: candidate.park,
      restore: candidate.restore,

      dispose(reason, preserving) {
        if (candidate.disposed) return;

        if (candidate.installed && preserving) {
          candidate.abort();

          const retained = new Set(preserving);
          const pageOwner =
            candidate.page?.owner ??
            candidate.pendingPage?.owner ??
            candidate.errorPrefixOwner ??
            candidate.rootRoleOwner;
          const first = candidate.layers.findIndex((layer) => !retained.has(layer.owner));

          if (first >= 0) disposeInstalled(candidate, reason, first);
          else if (pageOwner && !retained.has(pageOwner)) pageOwner.disposeSync(reason);

          candidate.disposed = true;

          candidates.delete(candidate);

          if (active === candidate) {
            active = undefined;
            revision++;
          }

          return;
        }

        disposeCandidate(
          candidate,
          reason ?? new RenderFault("cancelled", "Route candidate disposed"),
        );
      },
    };

    registerRetainedRouteDataReader(prepared, () => retainedPageData(candidate));
    preparedCandidates.set(prepared, candidate);
    return prepared;
  };

  const prepare = (
    route: RouteHostRoute,
    replacement?: { readonly base: RouteHostReplacement; readonly cut: number },
  ): PreparedRoute => {
    if (disposed || hostOwner.state === "cleaning" || hostOwner.state === "destroyed")
      throw new RenderFault("disposed", "The route host runtime has been disposed");

    if (route.inputs.signal.aborted) throw route.inputs.signal.reason;

    const previous = active;

    if (
      replacement &&
      (!replacement.base.isCurrent() ||
        !Number.isSafeInteger(replacement.cut) ||
        replacement.cut < 0 ||
        replacement.cut > route.layouts.length ||
        replacement.cut > replacement.base.layouts.length)
    )
      throw new RenderFault("route-remount", "The forced route prefix is no longer current");

    const preparedRevision = revision;
    const identityCommon: Layer[] = [];
    let failedLayer = -1;

    if (previous) {
      for (let index = 0; index < route.layouts.length; index++) {
        const layer = layerForLayout(previous, index);

        if (
          !layer ||
          layer.failureState.handled ||
          layer.owner.state === "cleaning" ||
          layer.owner.state === "destroyed"
        ) {
          failedLayer = index;
          break;
        }
      }
    }

    for (let index = 0; index < route.layouts.length; index++) {
      if (index >= failedLayer && failedLayer >= 0) break;

      const old = previous ? layerForLayout(previous, index) : undefined;
      const next = route.layouts[index];

      if (
        !old ||
        !next ||
        old.instance.owner.state === "cleaning" ||
        old.instance.owner.state === "destroyed" ||
        old.module.node !== next.node ||
        old.module.definition !== next.definition ||
        old.module.error !== next.error
      )
        break;

      identityCommon.push(replacement ? old : { ...old, module: next });
    }

    if (replacement && identityCommon.length < replacement.cut)
      throw new RenderFault(
        "route-remount",
        "The forced prefix requires the actual live layout objects",
      );

    const selectedPageRouteNodeId =
      route.selectedPageRouteNodeId ??
      (route.layouts.some(
        (module) =>
          hasFrameworkPageInput(module.definition, "routeData") ||
          (module.error && hasFrameworkPageInput(module.error, "routeData")),
      ) ||
      hasFrameworkPageInput(route.page.definition, "routeData") ||
      (route.page.error && hasFrameworkPageInput(route.page.error, "routeData"))
        ? routeHostNodeId(route.page)
        : "");
    const emptyChildren = runtime.context.document.createDocumentFragment();
    const nextLayoutRouteData: (ReadonlyMap<string, unknown> | undefined)[] = [];
    const layoutPrepared = route.layouts.map((module, index) => {
      if (replacement && index < replacement.cut)
        return retainedComponentInputs(identityCommon[index]!.instance);

      const prepared = preparedModule(module, route.inputs, selectedPageRouteNodeId, emptyChildren);

      if (
        !replacement &&
        identityCommon[index] &&
        hasFrameworkPageInput(module.definition, "routeData")
      ) {
        const next = prepared.entries.find(([name]) => name === "routeData")?.[1];
        const previous = identityCommon[index]!.instance.slots.get("routeData")?.current;

        if (next instanceof Map && previous instanceof Map) {
          nextLayoutRouteData[index] = next;
          return preparedWithInputValue(prepared, "routeData", previous);
        }
      }

      return prepared;
    });
    const pagePrepared = preparedModule(route.page, route.inputs, selectedPageRouteNodeId);
    let commonCount = identityCommon.length;

    if (replacement) commonCount = replacement.cut;

    for (let index = 0; index < (replacement ? replacement.cut : identityCommon.length); index++) {
      if (
        !canPublishComponentExcept(
          identityCommon[index]!.instance,
          layoutPrepared[index]!,
          new Set(["children"]),
        )
      ) {
        if (replacement && index < replacement.cut)
          throw new RenderFault(
            "route-remount",
            "A retained layout cannot accept its mapped inputs",
          );

        commonCount = index;
        break;
      }
    }

    const common = identityCommon.slice(0, commonCount);
    const routeDataPublications: PreparedRouteDataPublication[] = [];

    for (let index = 0; index < commonCount; index++) {
      const next = nextLayoutRouteData[index];

      if (next) {
        const publication = prepareRouteDataPublication(identityCommon[index]!.instance, next);

        if (publication) routeDataPublications.push(publication);
      }
    }

    const suffixModules = route.layouts.slice(commonCount);
    const staged: Owner[] = [];

    try {
      let page: ReturnType<typeof instantiatePart> | undefined;
      let childValue = runtime.context.document.createDocumentFragment();
      let suffixLayers: Layer[] = [];
      let built = false;

      const candidate: Candidate = {
        route,
        common,
        routeDataPublications,
        commonProps: [],
        layerProps: [],
        layers: [...common],
        layoutIndices: common.map((_, index) => index),
        childValues: [],
        page: undefined,
        staged,
        root: childValue,
        abort: () => undefined,
        recovery: !replacement && commonCount < identityCommon.length,
        ...(replacement ? { forcedReplacement: true as const } : {}),
        ...(route.styles ? { styles: route.styles } : {}),
        styleSelection: undefined,
        installed: false,
        parked: false,
        parkedParent: undefined,
        parkedRoot: undefined,
        disposed: false,
        stylesReleased: false,
      };

      const build = (): void => {
        if (built) return;

        const contentFailure = (module: RouteHostModule): void | PromiseLike<void> => {
          if (!module.errorStyleKey) return;

          const selected = buildingCandidate ?? active ?? candidate;
          const shouldActivate =
            buildingCandidate === selected || (selected.installed && active === selected);

          selected.styleSelection = module.errorStyleKey;

          if (!selected.styles) return;

          const preparation = selected.styles.prepareRestore?.(
            selected.styleSelection,
            selected.route.inputs.signal,
          );

          if (preparation) {
            const ready = Promise.resolve(preparation).then(() => {
              if (selected.route.inputs.signal.aborted || selected.disposed || !shouldActivate)
                return;

              selected.styles?.activate(selected.styleSelection);
            });

            selected.styleReady = selected.styleReady
              ? Promise.all([selected.styleReady, ready]).then(() => undefined)
              : ready;
            return ready;
          }

          if (shouldActivate) selected.styles.activate(selected.styleSelection);
        };

        // Materialize component bodies from the retained parent boundary toward
        // the page. DOM fragments are assembled afterwards, so a failing layout
        // body cannot execute or commit an invisible descendant page body.
        const suffixChildOutlets: DocumentFragment[] = [];
        const suffixParts: ReturnType<typeof instantiatePart>[] = [];
        let parent = common.at(-1)?.contentOwner ?? common.at(-1)?.owner ?? hostOwner;
        let parentHandledFailure = common.at(-1)?.handledFailure ?? false;

        for (let index = 0; index < suffixModules.length; index++) {
          if (parentHandledFailure) break;

          const owner = new Owner(
            runtime.context,
            parent,
            ownerIdentity("layout", common.length + index),
          );

          owner.deferStructural = true;

          staged.push(owner);

          const childOutlet = runtime.context.document.createDocumentFragment();
          const moduleIndex = commonCount + index;
          const part = instantiatePart(
            owner,
            layoutPrepared[moduleIndex]!,
            childOutlet,
            suffixModules[index]!,
            contentFailure,
            undefined,
            errorRouteData(suffixModules[index]!, route.inputs, selectedPageRouteNodeId),
          );

          if (part.owner.state === "destroyed" || part.owner.state === "cleaning") {
            parentHandledFailure = true;
            break;
          }

          suffixChildOutlets.push(childOutlet);

          suffixParts.push(part);

          parent = part.contentOwner;
          parentHandledFailure = part.handledFailure;
        }

        if (!parentHandledFailure) {
          const pageOwner = new Owner(
            runtime.context,
            parent,
            ownerIdentity("page", route.layouts.length),
          );

          staged.push(pageOwner);

          if (staged[0]) staged[0].commitDeferred = true;

          try {
            page = instantiatePart(
              pageOwner,
              pagePrepared,
              undefined,
              route.page,
              contentFailure,
              route.selectedError,
              errorRouteData(route.page, route.inputs, selectedPageRouteNodeId),
            );
          } catch (error) {
            // A page is allocated beneath the preceding layout's boundary
            // content owner. Route preparation itself is outside that helper, so
            // forward a body fault through the actual owner chain before deciding
            // whether the candidate can continue with the boundary's fallback.
            let reportFailure: unknown;
            let reportFailed = false;

            try {
              reportFault(pageOwner, error);
            } catch (failure) {
              reportFailure = failure;
              reportFailed = true;
            }

            let cleanupFailure: unknown;
            let cleanupFailed = false;

            try {
              pageOwner.disposeSync(error);
            } catch (failure) {
              cleanupFailure = failure;
              cleanupFailed = true;
            }

            if (reportFailed && !cleanupFailed && Object.is(reportFailure, error))
              throw reportFailure;

            if (reportFailed || cleanupFailed) {
              const failures: unknown[] = [error];

              if (cleanupFailed) failures.push(cleanupFailure);
              if (reportFailed && !Object.is(reportFailure, error)) failures.push(reportFailure);

              throw new AggregateError(failures, "Route preparation and cleanup reporting failed");
            }

            page = undefined;
          }
        }

        childValue = page?.tree.fragment ?? runtime.context.document.createDocumentFragment();

        if (suffixParts.length) {
          for (let index = suffixParts.length - 1; index >= 0; index--) {
            const part = suffixParts[index]!;

            const outlet = suffixChildOutlets[index]!;

            if (nativeLayoutSegmentsForOutput(outlet)) insertNativeLayoutOutput(outlet, childValue);
            else append(outlet, childValue, outlet.ownerDocument);

            childValue = part.tree.fragment;
          }
        }

        suffixLayers = suffixParts.map((part, index) => ({
          ...part,
          module: suffixModules[index]!,
        }));
        const suffixChildValues = suffixChildOutlets;

        candidate.layers = [...common, ...suffixLayers];
        candidate.layoutIndices = candidate.layers.map((layer) =>
          route.layouts.findIndex((module) => module.node === layer.module.node),
        );
        candidate.page = page;
        candidate.ready = Promise.all([page?.ready, candidate.styleReady]).then(() => undefined);
        candidate.root = childValue;
        const commonChildValues = common.map((_, index) =>
          index === common.length - 1
            ? childValue
            : (previous?.childValues[index] ?? runtime.context.document.createDocumentFragment()),
        );

        candidate.childValues = [...commonChildValues, ...suffixChildValues];
        candidate.layerProps = route.layouts.map((_, index) =>
          preparedWithChildren(layoutPrepared[index]!, candidate.childValues[index]!),
        );
        candidate.commonProps = common.map((layer, index) => {
          return preparedWithChildren(layoutPrepared[index]!, candidate.childValues[index]!);
        });
        built = true;
      };

      candidate.build = () => {
        const previousBuilding = buildingCandidate;

        buildingCandidate = candidate;

        try {
          build();
        } finally {
          buildingCandidate = previousBuilding;
        }
      };

      if (!replacement && commonCount === identityCommon.length) candidate.build();
      else {
        candidate.commonProps = common.map((_, index) =>
          preparedWithChildren(
            layoutPrepared[index]!,
            previous?.childValues[index] ?? runtime.context.document.createDocumentFragment(),
          ),
        );
      }

      return finishCandidate(candidate, previous, preparedRevision);
    } catch (error) {
      disposeOwnerSyncPreservingFailure(staged[0]!, error);

      throw error;
    }
  };

  const adoptInitial = (
    route: RouteHostRoute,
    restored: PreparedRouteResumeTree,
  ): PreparedRoute => {
    if (!options.adoption || disposed || active || candidates.size || connected)
      throw new RenderFault("route-adoption", "The route host is not awaiting its initial claim");

    if (route.inputs.signal.aborted) throw route.inputs.signal.reason;
    const checkedErrors = checkedRouteHostErrors(route);

    if (restored.claim.root !== runtime || restored.claim.owners.get("route-host") !== hostOwner)
      throw new RenderFault("route-adoption", "The claim belongs to another route host lifetime");

    const rootRange = restored.outlets.get(restored.root.routeHost.rootOutletId);

    if (!rootRange) throw new RenderFault("route-adoption", "The claimed root outlet is missing");

    const records = restored.root.instances;
    const layoutRecords = records.filter((record) => record.role === "layout");
    const pageRecords = records.filter((record) => record.role === "page");
    const allRouteNodes = restored.root.routeNodes;
    const lastCapturedRole = allRouteNodes.at(-1);
    const selectedErrorRole = lastCapturedRole?.role === "error" ? lastCapturedRole : undefined;
    const routeNodes = allRouteNodes.filter(
      (node) => node.role === "layout" || node.role === "page",
    );
    const layoutNodes = routeNodes.filter((node) => node.role === "layout");
    const pageNodes = routeNodes.filter((node) => node.role === "page");
    const lastRouteNode = routeNodes.at(-1);
    const legacyErrorPrefixOwnerId =
      restored.root.routeHost.activeRole === "error" &&
      pageRecords.length === 0 &&
      (lastRouteNode?.role === "layout" || lastRouteNode?.role === "page") &&
      lastRouteNode.errorBoundaryOwnerId &&
      !lastRouteNode.contentOwnerId
        ? lastRouteNode.ownerId
        : undefined;
    const errorPrefixOwnerId =
      restored.root.routeHost.activeRole === "error" && pageRecords.length === 0
        ? (selectedErrorRole?.ownerId ?? legacyErrorPrefixOwnerId)
        : undefined;
    const isErrorPrefix = errorPrefixOwnerId !== undefined;
    const legacyPageErrorPrefix =
      !selectedErrorRole && isErrorPrefix && lastRouteNode?.role === "page";

    if (
      (!isErrorPrefix && (pageRecords.length !== 1 || pageNodes.length !== 1)) ||
      (isErrorPrefix &&
        (pageRecords.length !== 0 ||
          (legacyPageErrorPrefix ? pageNodes.length !== 1 : pageNodes.length !== 0))) ||
      layoutNodes.length > route.layouts.length
    )
      throw new RenderFault(
        "route-adoption",
        "The restored route roles do not match the selected route",
      );

    const legacyLayoutErrorPrefix =
      !selectedErrorRole && isErrorPrefix && lastRouteNode?.role === "layout";
    const expectedLayoutRecordCount = legacyLayoutErrorPrefix
      ? Math.max(0, layoutNodes.length - 1)
      : layoutNodes.length;

    if (
      (!restored.progressive && layoutRecords.length !== expectedLayoutRecordCount) ||
      (restored.progressive && layoutRecords.length > expectedLayoutRecordCount)
    )
      throw new RenderFault(
        "route-adoption",
        "The restored layout instances do not match their delivered route roles",
      );

    for (let index = 0; index < layoutNodes.length; index++) {
      const layoutModule = route.layouts[index];

      if (
        !layoutModule ||
        layoutNodes[index]!.routeNodeId !== routeHostNodeId(layoutModule) ||
        !routeHostModuleHasLayout(layoutModule) ||
        layoutNodes[index]!.componentId !==
          componentResumeDescriptor(layoutModule.definition).componentId
      )
        throw new RenderFault(
          "route-adoption",
          "A restored layout role has another matched definition",
        );
    }

    if (
      pageNodes[0] &&
      (pageNodes[0]!.routeNodeId !== routeHostNodeId(route.page) ||
        pageNodes[0]!.componentId !== componentResumeDescriptor(route.page.definition).componentId)
    )
      throw new RenderFault(
        "route-adoption",
        "The restored Page role has another matched definition",
      );

    if (selectedErrorRole) {
      const selectedErrorOwner = restored.claim.owners.get(selectedErrorRole.ownerId);
      const parentOwner = restored.claim.owners.get(selectedErrorRole.parentOwnerId);
      const boundaryOwner = selectedErrorRole.errorBoundaryOwnerId
        ? restored.claim.owners.get(selectedErrorRole.errorBoundaryOwnerId)
        : undefined;
      const structuralParentRouteNode = layoutNodes.at(-1);
      const expectedParentOutletId = structuralParentRouteNode
        ? structuralParentRouteNode.childOutletId
        : restored.root.routeHost.rootOutletId;
      const structuralParentOutlet = restored.root.outlets.find(
        (outlet) => outlet.id === expectedParentOutletId,
      );
      const structuralParentOwnerId =
        structuralParentRouteNode?.contentOwnerId ?? structuralParentOutlet?.ownerId;
      const structuralParentOwner = structuralParentOwnerId
        ? restored.claim.owners.get(structuralParentOwnerId)
        : undefined;
      const parentOutlet = restored.root.outlets.find(
        (outlet) => outlet.id === selectedErrorRole.parentOutletId,
      );
      const checkedMatches = checkedErrors.filter(
        (entry) => entry.routeNodeId === selectedErrorRole.routeNodeId,
      );
      let selectedErrorParentWithinPrefix = false;

      if (structuralParentOwner) {
        let ownerCursor: Owner | null = parentOwner ?? null;

        while (ownerCursor) {
          if (ownerCursor === structuralParentOwner) {
            selectedErrorParentWithinPrefix = true;
            break;
          }

          ownerCursor = ownerCursor.parent;
        }
      }

      const selectedErrorModule = [
        ...(route.errorModules ?? []),
        ...route.layouts,
        route.page,
      ].find(
        (module) =>
          routeHostNodeId(module) === selectedErrorRole.routeNodeId && module.error !== undefined,
      );

      if (
        layoutNodes.some((node) => node.routeNodeId === selectedErrorRole.routeNodeId) ||
        restored.root.routeHost.activeRole !== "error" ||
        !isErrorPrefix ||
        !selectedErrorRole.errorBoundaryOwnerId ||
        selectedErrorRole.contentOwnerId !== undefined ||
        selectedErrorRole.childOutletId !== undefined ||
        selectedErrorRole.boundaryNodeId !== undefined ||
        checkedMatches.length !== 1 ||
        selectedErrorRole.moduleId !== checkedMatches[0]!.moduleId ||
        selectedErrorRole.componentId !== checkedMatches[0]!.componentId ||
        !selectedErrorModule?.error ||
        componentResumeDescriptor(selectedErrorModule.error).componentId !==
          selectedErrorRole.componentId ||
        (selectedErrorModule.errorStyleKey !== undefined &&
          selectedErrorModule.errorStyleKey !== selectedErrorRole.routeNodeId) ||
        Boolean(checkedMatches[0]!.styleCompositionId) !==
          Boolean(selectedErrorModule.errorStyleKey) ||
        !selectedErrorOwner ||
        !parentOwner ||
        selectedErrorOwner.parent !== parentOwner ||
        parentOwner.identity !== selectedErrorRole.parentOwnerId ||
        !boundaryOwner ||
        boundaryOwner.parent !== selectedErrorOwner ||
        !structuralParentOutlet ||
        !structuralParentOwner ||
        !selectedErrorParentWithinPrefix ||
        selectedErrorRole.parentOutletId !== expectedParentOutletId ||
        !parentOutlet ||
        parentOutlet.ownerId !== structuralParentOwner.identity ||
        parentOutlet.childRole !== "error"
      )
        throw new RenderFault(
          "route-adoption",
          "The terminal error role has no exact checked declaration, Owner or parent outlet",
        );
    } else if (isErrorPrefix && errorPrefixOwnerId) {
      const prefixOwner = restored.claim.owners.get(errorPrefixOwnerId);
      const boundaryOwner = lastRouteNode?.errorBoundaryOwnerId
        ? restored.claim.owners.get(lastRouteNode.errorBoundaryOwnerId)
        : undefined;

      if (
        (lastRouteNode?.role !== "layout" && !legacyPageErrorPrefix) ||
        (legacyPageErrorPrefix &&
          (!route.page.error ||
            lastRouteNode?.routeNodeId !== routeHostNodeId(route.page) ||
            lastRouteNode?.contentOwnerId !== undefined)) ||
        !lastRouteNode?.errorBoundaryOwnerId ||
        !prefixOwner ||
        !boundaryOwner ||
        boundaryOwner.parent !== prefixOwner
      )
        throw new RenderFault(
          "route-adoption",
          "The legacy error prefix has no actual boundary Owner",
        );
    }

    const fragmentFor = (id: string): DocumentFragment => {
      const output = restored.outletOutputs.get(id);

      if (
        typeof output !== "object" ||
        output === null ||
        !("nodeType" in output) ||
        output.nodeType !== 11
      )
        throw new RenderFault("route-adoption", "An outlet has no canonical complete range output");

      return output as DocumentFragment;
    };

    const partFor = (
      record: Pick<RouteInstanceRecordV1, "routeNodeId" | "ownerId">,
      module: RouteHostModule,
      childId?: string,
    ): PreparedPart => {
      const routeNode = restored.root.routeNodes.find(
        (node) => node.routeNodeId === record.routeNodeId,
      );
      const instance = restored.instances.get(record.ownerId);
      const owner = routeNode ? restored.claim.owners.get(routeNode.ownerId) : undefined;

      if (
        !routeNode ||
        !owner ||
        routeNode.contentOwnerId !== record.ownerId ||
        !instance ||
        instance.definition !== module.definition ||
        instance.output instanceof Promise
      )
        throw new RenderFault("route-adoption", "A restored route instance has another definition");

      const children = childId === undefined ? undefined : fragmentFor(childId);

      if (children !== undefined && instance.slots.get("children")?.current !== children)
        throw new RenderFault("route-adoption", "The restored layout has another child outlet");

      return {
        owner,
        instance,
        ...(children ? { children } : {}),
        contentOwner: instance.owner,
        ...(routeNode.errorBoundaryOwnerId
          ? { errorBoundaryOwner: restored.claim.owners.get(routeNode.errorBoundaryOwnerId)! }
          : {}),
        handledFailure: false,
        failureState: { handled: false },
      };
    };

    const layerEntries: { readonly routeIndex: number; readonly layer: Layer }[] = [];

    for (const record of layoutRecords) {
      if (record.childOutletIds.length !== 1)
        throw new RenderFault("route-adoption", "A restored layout needs its exact child outlet");

      const nodeIndex = layoutNodes.findIndex((node) => node.routeNodeId === record.routeNodeId);
      const module = nodeIndex >= 0 ? route.layouts[nodeIndex] : undefined;

      if (!module)
        throw new RenderFault(
          "route-adoption",
          "A restored layout is outside the matched route prefix",
        );

      if (!restored.instances.has(record.ownerId)) {
        if (!restored.progressive && !restored.pendingRouteOwners.has(record.ownerId))
          throw new RenderFault(
            "route-adoption",
            "A complete layout has no actual resumed instance",
          );

        continue;
      }

      layerEntries.push({
        routeIndex: nodeIndex,
        layer: { ...partFor(record, module, record.childOutletIds[0]), module },
      });
    }

    layerEntries.sort((left, right) => left.routeIndex - right.routeIndex);
    const layers = layerEntries.map((entry) => entry.layer);
    const layoutIndices = layerEntries.map((entry) => entry.routeIndex);
    const pageRecord = pageRecords[0];
    const pageInstance = pageRecord ? restored.instances.get(pageRecord.ownerId) : undefined;
    let page: PreparedPart | undefined;
    let pendingPage: Candidate["pendingPage"];
    let errorPrefixOwner: Owner | undefined;
    const candidateRouteRoles: CandidateRouteRole[] = [];
    let layoutRouteIndex = 0;

    for (const routeNode of allRouteNodes) {
      if (routeNode.role !== "layout" && routeNode.role !== "page" && routeNode.role !== "error")
        throw new RenderFault(
          "route-adoption",
          "A restored route role uses an unsupported structural role",
        );

      const routeIndex =
        routeNode.role === "layout"
          ? layoutRouteIndex++
          : routeNode.role === "page"
            ? 0
            : layoutRouteIndex;

      candidateRouteRoles.push({
        routeNodeId: routeNode.routeNodeId,
        role: routeNode.role,
        routeIndex,
        ownerId: routeNode.ownerId,
        moduleId: routeNode.moduleId,
        componentId: routeNode.componentId,
        ...(routeNode.contentOwnerId ? { contentOwnerId: routeNode.contentOwnerId } : {}),
        ...(routeNode.errorBoundaryOwnerId
          ? { errorBoundaryOwnerId: routeNode.errorBoundaryOwnerId }
          : {}),
        ...(routeNode.childOutletId ? { childOutletId: routeNode.childOutletId } : {}),
      });
    }

    if (pageRecord && pageInstance) page = partFor(pageRecord, route.page);
    else if (pageRecord && restored.progressive) {
      const routeNode = routeNodes.find(
        (node) => node.role === "page" && node.routeNodeId === pageRecord.routeNodeId,
      );
      const mappingId = pageRecord.mappedInputsId;
      const mapping =
        mappingId !== undefined
          ? restored.root.mappedInputs.find((input) => input.id === mappingId)
          : undefined;
      const allocation =
        mappingId !== undefined ? restored.progressive.initialAllocationFor(mappingId) : undefined;

      if (
        mappingId !== undefined &&
        (!mapping ||
          !allocation ||
          mapping.id !== mappingId ||
          allocation.id !== mappingId ||
          mapping.responseIdentity !== restored.root.responseIdentity ||
          allocation.responseIdentity !== restored.root.responseIdentity ||
          mapping.ownerId !== pageRecord.ownerId ||
          allocation.ownerId !== pageRecord.ownerId ||
          mapping.componentId !== pageRecord.componentId ||
          allocation.componentId !== pageRecord.componentId)
      )
        throw new RenderFault(
          "route-adoption",
          "A pending Page mapping is missing or differs from its initial allocation",
        );

      const host = allocation?.waitingBoundaryOwnerId
        ? [...restored.progressive.asyncBoundaries.values()].find(
            (entry) => entry.record.boundary.ownerId === allocation.waitingBoundaryOwnerId,
          )
        : undefined;
      const owner = routeNode ? restored.claim.owners.get(routeNode.ownerId) : undefined;
      const contentOwner = routeNode?.contentOwnerId
        ? restored.claim.owners.get(routeNode.contentOwnerId)
        : undefined;
      const boundaryOwner = host?.boundaryOwner;
      const boundaryRange = host
        ? restored.progressive.boundaries.get(
            JSON.stringify([
              host.record.boundary.ownerId,
              host.record.boundary.slot,
              host.record.boundary.key,
            ]),
          )
        : undefined;
      const enclosingHost =
        mappingId === undefined
          ? [...restored.progressive.boundaryHosts.values()].find(
              (entry) =>
                entry.contentOwner.identity !== contentOwner?.identity &&
                contentOwner !== undefined &&
                ownerIsWithin(contentOwner, entry.contentOwner.identity),
            )
          : undefined;
      const enclosingBoundaryOwner = enclosingHost
        ? restored.progressive.boundaries.get(
            JSON.stringify([
              enclosingHost.descriptor.ownerId,
              enclosingHost.descriptor.slot,
              enclosingHost.descriptor.key,
            ]),
          )?.owner
        : undefined;

      if (
        !routeNode ||
        !routeNode.contentOwnerId ||
        !contentOwner ||
        !owner ||
        pageRecord.ownerId !== routeNode.contentOwnerId ||
        pageRecord.parentOutletId !== routeNode.parentOutletId ||
        pageRecord.componentId !== componentResumeDescriptor(route.page.definition).componentId
      )
        throw new RenderFault(
          "route-adoption",
          "A pending Page has no actual route role and content Owner",
        );

      if (
        mappingId !== undefined &&
        (!allocation ||
          allocation.ownerId !== routeNode.contentOwnerId ||
          allocation.componentId !== pageRecord.componentId ||
          allocation.waitingBoundaryOwnerId === undefined ||
          !host ||
          host.record.selected !== "loading" ||
          host.record.boundary.slot !== "async:filesystem-loading" ||
          host.record.boundary.ownerId !== allocation.waitingBoundaryOwnerId ||
          !boundaryOwner ||
          boundaryOwner.identity !== host.record.boundary.ownerId ||
          boundaryOwner.parent?.identity !== host.record.parentOwnerId ||
          host.record.loadingOwnerId !== host.loadingOwner.identity ||
          host.record.contentOwnerId !== host.contentOwner.identity ||
          host.loadingOwner.parent !== boundaryOwner ||
          host.contentOwner !== contentOwner ||
          host.contentOwner.parent !== boundaryOwner ||
          !boundaryRange ||
          boundaryRange.owner !== boundaryOwner ||
          boundaryRange.descriptor.ownerId !== host.record.boundary.ownerId ||
          boundaryRange.descriptor.slot !== host.record.boundary.slot ||
          boundaryRange.descriptor.key !== host.record.boundary.key ||
          boundaryRange.range.start !== host.range.start ||
          boundaryRange.range.end !== host.range.end ||
          !ownerIsWithin(boundaryOwner, owner.identity) ||
          !ownerIsWithin(host.loadingOwner, boundaryOwner.identity) ||
          !ownerIsWithin(host.contentOwner, boundaryOwner.identity))
      )
        throw new RenderFault(
          "route-adoption",
          "A pending Page mapping has no exact selected loading host",
        );

      if (enclosingHost && !enclosingBoundaryOwner)
        throw new RenderFault(
          "route-adoption",
          "A hidden Page has no exact enclosing loading range",
        );

      if (
        mappingId === undefined &&
        (restored.outlets.has(pageRecord.parentOutletId) || !enclosingHost)
      )
        throw new RenderFault(
          "route-adoption",
          "A hidden Page has no actual enclosing loading boundary authority",
        );

      if (
        host &&
        (!ownerIsWithin(contentOwner, host.contentOwner.identity) ||
          host.record.boundary.slot !== "async:filesystem-loading")
      )
        throw new RenderFault(
          "route-adoption",
          "A pending Page is outside its actual loading Owner",
        );

      const waitingBoundaryOwner = boundaryOwner ?? enclosingBoundaryOwner;

      pendingPage = {
        owner,
        contentOwner,
        ...(mappingId !== undefined ? { mappedInputsId: mappingId } : {}),
        parentOutletId: pageRecord.parentOutletId,
        ...(boundaryOwner ? { boundaryOwner } : {}),
        ...(waitingBoundaryOwner ? { waitingBoundaryOwner } : {}),
        ...(routeNode.errorBoundaryOwnerId
          ? { errorBoundaryOwner: restored.claim.owners.get(routeNode.errorBoundaryOwnerId)! }
          : {}),
        failureState: { handled: false },
      };
    } else if (pageRecord && restored.pendingRouteOwners.has(pageRecord.ownerId)) {
      const routeNode = pageNodes.find((node) => node.routeNodeId === pageRecord.routeNodeId);
      const owner = routeNode ? restored.claim.owners.get(routeNode.ownerId) : undefined;
      const contentOwner = routeNode?.contentOwnerId
        ? restored.claim.owners.get(routeNode.contentOwnerId)
        : undefined;
      const mapping = pageRecord.mappedInputsId
        ? restored.root.mappedInputs.find((input) => input.id === pageRecord.mappedInputsId)
        : undefined;
      const host = contentOwner ? restoredFilesystemAsyncHosts.get(contentOwner) : undefined;
      const claim = host?.claim;

      if (
        !routeNode ||
        !owner ||
        !contentOwner ||
        !claim ||
        !pageRecord.mappedInputsId ||
        !restored.pendingRouteMappings.has(pageRecord.mappedInputsId) ||
        !mapping ||
        mapping.ownerId !== pageRecord.ownerId ||
        mapping.componentId !== pageRecord.componentId ||
        pageRecord.componentId !== componentResumeDescriptor(route.page.definition).componentId ||
        routeNode.contentOwnerId !== pageRecord.ownerId ||
        pageRecord.parentOutletId !== routeNode.parentOutletId ||
        !restored.outlets.has(pageRecord.parentOutletId) ||
        claim.selected !== "loading" ||
        claim.descriptor.slot !== "async:filesystem-loading" ||
        claim.contentOwner !== contentOwner ||
        claim.parentOwner.identity !== pageRecord.parentOwnerId ||
        claim.boundaryOwner.parent !== claim.parentOwner ||
        !ownerIsWithin(claim.boundaryOwner, owner.identity)
      )
        throw new RenderFault(
          "route-adoption",
          "A complete pending Page has no exact selected loading host and mapping",
        );

      pendingPage = {
        owner,
        contentOwner,
        mappedInputsId: pageRecord.mappedInputsId,
        parentOutletId: pageRecord.parentOutletId,
        boundaryOwner: claim.boundaryOwner,
        waitingBoundaryOwner: claim.boundaryOwner,
        ...(routeNode.errorBoundaryOwnerId
          ? { errorBoundaryOwner: restored.claim.owners.get(routeNode.errorBoundaryOwnerId)! }
          : {}),
        failureState: { handled: false },
      };
    } else if (isErrorPrefix && errorPrefixOwnerId) {
      errorPrefixOwner = restored.claim.owners.get(errorPrefixOwnerId);
    } else {
      throw new RenderFault(
        "route-adoption",
        "The progressive route has no actual Page continuation or selected error prefix",
      );
    }

    const pageOwner = page?.owner ?? pendingPage?.owner ?? errorPrefixOwner;
    let selectedErrorStyle: string | undefined;

    for (const routeNode of allRouteNodes) {
      if (!routeNode.errorBoundaryOwnerId) continue;
      const boundaryOwner = restored.claim.owners.get(routeNode.errorBoundaryOwnerId);
      const restoredError = boundaryOwner
        ? restoredFilesystemErrorHosts.get(boundaryOwner)
        : undefined;

      if (
        !restoredError ||
        restoredError.claim.selected !== "error" ||
        !restoredError.control.matchesSelectedError(
          restoredError.claim.errorOwner,
          restoredError.claim.failure.value,
        )
      )
        continue;

      const module =
        routeNode.role === "error"
          ? (route.errorModules ?? []).find(
              (entry) => routeHostNodeId(entry) === routeNode.routeNodeId,
            )
          : routeNode.role === "page"
            ? route.page
            : route.layouts[
                layoutNodes.findIndex((node) => node.routeNodeId === routeNode.routeNodeId)
              ];

      selectedErrorStyle = module?.errorStyleKey;
      if (selectedErrorStyle) break;
    }

    const rootRoleOwnerId = candidateRouteRoles[0]?.ownerId;
    const rootRoleOwner = rootRoleOwnerId ? restored.claim.owners.get(rootRoleOwnerId) : undefined;

    if (!pageOwner && !rootRoleOwner)
      throw new RenderFault(
        "route-adoption",
        "The selected route has no Page, error-prefix or structural route Owner",
      );

    if (!rootRoleOwner)
      throw new RenderFault("route-adoption", "The actual route prefix has no root role Owner");

    const adoptedPageRole =
      restored.root.routeHost.activeRole === "error" && page
        ? candidateRouteRoles.find(
            (role) => role.role === "page" && role.routeNodeId === routeHostNodeId(route.page),
          )
        : undefined;
    const adoptedErrorControls: AdoptedErrorBoundaryWitness[] = [];
    const seenErrorControls = new Set<ErrorBoundaryControl>();

    for (const role of candidateRouteRoles) {
      if (!role.errorBoundaryOwnerId) continue;
      const boundaryOwner = restored.claim.owners.get(role.errorBoundaryOwnerId);
      const restoredError = boundaryOwner
        ? restoredFilesystemErrorHosts.get(boundaryOwner)
        : undefined;

      if (!restoredError || seenErrorControls.has(restoredError.control)) continue;
      seenErrorControls.add(restoredError.control);
      adoptedErrorControls.push({
        control: restoredError.control,
        ...(restoredError.claim.selected === "error"
          ? {
              selected: {
                errorOwner: restoredError.claim.errorOwner,
                failure: restoredError.claim.failure.value,
              },
            }
          : {}),
      });
    }

    const adoptedErrorPageState =
      restored.root.routeHost.activeRole === "error" && page
        ? {
            page,
            ...(adoptedPageRole ? { pageRole: adoptedPageRole } : {}),
            boundaries: Object.freeze(adoptedErrorControls),
          }
        : undefined;
    const staged = [rootRoleOwner];
    const routeRootOutput = restored.outletOutputs.get(restored.root.routeHost.rootOutletId);

    if (!layers.length && routeRootOutput === undefined)
      throw new RenderFault(
        "route-adoption",
        "The progressive route has no claimed root outlet output",
      );

    const candidate: Candidate = {
      route,
      common: [],
      commonProps: [],
      layerProps: layers.map((layer) => retainedComponentInputs(layer.instance)),
      layers,
      layoutIndices,
      childValues: layers.map((layer) => layer.children!),
      ...(page ? { page } : {}),
      ...(errorPrefixOwner ? { errorPrefixOwner } : {}),
      ...(pendingPage ? { pendingPage } : {}),
      routeRoles: candidateRouteRoles,
      ...(adoptedErrorPageState ? { adoptedErrorPageState } : {}),
      routeRoleOwners: restored.claim.owners,
      outletOutputs: restored.outletOutputs,
      rootRoleOwner,
      staged,
      root: routeRootOutput as Rendered,
      abort: () => undefined,
      recovery: false,
      adoption: true,
      ...(route.styles ? { styles: route.styles } : {}),
      ...(selectedErrorStyle ? { styleSelection: selectedErrorStyle } : {}),
      installed: false,
      parked: false,
      parkedParent: undefined,
      parkedRoot: undefined,
      disposed: false,
      stylesReleased: false,
    };

    rootOutput.set(candidate.root);

    rootFragment = adoptClaimedChild(hostOwner, rootRange, () => rootOutput.get());
    connected = true;

    return finishCandidate(candidate, undefined, revision);
  };

  const captureReplacement = (): RouteHostReplacement | undefined => {
    const previous = active;

    if (!previous || previous.disposed || previous.parked) return undefined;

    const snapshot = replacementSnapshot(previous);

    return snapshot.terminal && snapshot.isCurrent() ? snapshot : undefined;
  };

  const retireLoading = (base: RouteHostReplacement, reason?: unknown): RetiredLoadingWriter => {
    if (
      !base.isCurrent() ||
      base.terminal?.kind !== "loading" ||
      !base.terminal.async ||
      !active?.page?.views?.async
    )
      throw new RenderFault("route-update-stale", "The selected loading route changed");

    return active.page.views.async.retireLoading(base.terminal.async, reason);
  };

  const installLoading = (
    base: RouteHostReplacement,
    writer: RetiredLoadingWriter,
    module: RouteHostModule,
    styles?: RouteHostStyles,
  ): readonly unknown[] => {
    const candidate = active;
    const part = candidate?.page;

    if (
      !candidate ||
      candidate.disposed ||
      !part?.views ||
      part.owner !== base.terminal?.retireOwner ||
      part.owner.signal.aborted
    )
      throw new RenderFault("route-update-stale", "The retained loading boundary changed");

    const views = part.views;
    const faults: unknown[] = [];

    if (styles) {
      styles.activate(candidate.styleSelection);
      const previousStyles = candidate.styles;

      candidate.styles = styles;

      try {
        previousStyles?.release();
      } catch (error) {
        faults.push(error);
      }
    }

    views.loadingDefinition = module.definition;
    views.loadingNode = module.node;

    try {
      writer.install((owner) => {
        const instance = instantiateComponent(
          owner,
          prepareComponent(module.definition, {} as never),
        );

        if (instance.output instanceof Promise) {
          void instance.output.catch(() => undefined);

          throw new RenderFault("route-async", "Filesystem loading views cannot be asynchronous");
        }

        views.loading = instance;

        return instance.output;
      });
    } catch (error) {
      faults.push(error);
    }

    revision++;
    refreshNativeMetadata();

    return Object.freeze(faults);
  };

  const beginReplacement = (
    base: RouteHostReplacement,
    cut: number,
  ): { readonly base: RouteHostReplacement; readonly faults: readonly unknown[] } => {
    const previous = active;

    if (
      !previous ||
      !base.isCurrent() ||
      !Number.isSafeInteger(cut) ||
      cut < 0 ||
      cut > previous.layers.length
    )
      throw new RenderFault("route-remount", "The outgoing suffix no longer belongs to this host");

    const faults: unknown[] = [];
    const outgoing = previous.layers[cut]?.owner ?? previous.page?.owner;
    const empty = runtime.context.document.createDocumentFragment();

    previous.abort();

    try {
      faults.push(
        ...(outgoing?.disposeWithErrors(
          new RenderFault("route-updated", "The route suffix was retired before native loading"),
        ) ?? []),
      );
    } catch (error) {
      faults.push(error);
    }

    previous.layers = previous.layers.slice(0, cut);
    previous.page = undefined;
    previous.childValues = previous.childValues.slice(0, cut);

    try {
      const retained = previous.layers.at(-1);

      if (retained) {
        runtime.context.scheduler.reconcile(() =>
          publishComponent(
            retained.instance,
            preparedWithChildren(retainedComponentInputs(retained.instance), empty),
          ),
        );
        previous.childValues = [...previous.childValues.slice(0, -1), empty];
      } else rootOutput.set(null);
    } catch (error) {
      faults.push(error);
    }

    revision++;
    refreshNativeMetadata();

    try {
      runtime.context.scheduler.flush();
    } catch (error) {
      faults.push(error);
    }

    return { base: replacementSnapshot(previous), faults: Object.freeze(faults) };
  };

  return {
    owner: hostOwner,

    get outlet() {
      return rootFragment;
    },

    prepare,
    captureReplacement,
    beginReplacement,
    retireLoading,
    installLoading,
    adoptInitial,
    publishProgressiveBoundary,
    restoreFilesystemAsyncBoundary,
    restoreFilesystemErrorBoundary,
    captureBoundary,
    departingOwners,

    dispose(reason = new RenderFault("disposed", "Route host disposed")) {
      const retirement = hostOwner.dispose(reason);

      revokeCandidates();

      return retirement;
    },

    disposeSync(reason = new RenderFault("disposed", "Route host disposed")) {
      hostOwner.disposeSync(reason);
      revokeCandidates();
    },
  };
}
