import { resolveAppConfiguration } from "../application.ts";
import {
  filesystemCompositionForResume,
  createFilesystemRouter,
  type MatchedFilesystemComposition,
} from "../routing/filesystem.ts";
import { installHistoryTracking } from "../routing/history.ts";
import { reserveNavigation } from "../routing/navigation-api.ts";
import { createRouteHost } from "../routing/route-host.ts";
import type { RouteTable, RouteTableRouteLoadProgram } from "../routing/route-table.ts";
import type { PreparedInitialRouteAdoption, PreparedRoute } from "../routing/navigation.ts";
import { bindApplicationRoutes, bootstrapApplication } from "./application.ts";
import {
  componentResumeDescriptor,
  type Component,
  type ComponentInstance,
  type RouteMappedInputsRestoreContext,
} from "./components.ts";
import { createRuntimeRoot, type MountedApplication, type Rendered } from "./dom.ts";
import {
  prepareRequiredRouteResumeAdoption,
  prepareRequiredResumeSources,
  resumeNodeKey,
  type ComponentResumeDescriptor,
} from "./host.ts";
import { Owner, registerOwnerDisposalPromiseAlias, RenderFault, reportFault } from "./owner.ts";
import {
  installRootProjectPolicy,
  projectPolicyForDefinition,
  type ChannelProjectDefaults,
} from "./project-policy.ts";
import { bootstrapDataBindingRoot, captureStaticCacheRoot } from "../data/environment.ts";
import {
  preflightRouteResumeCarrier,
  preflightStaticRouteResumeCarrier,
  prepareRouteResumeTree,
  outletWithinProgressiveBoundary,
  type ProgressiveRouteVisibility,
  type PreparedRouteResumeTree,
  type PreparedProgressiveRouteBoundary,
  type RouteResumeCarrierV1,
  type RouteResumeCarrierV3,
  type RouteResumeGraphRootV1,
  type StaticRouteResumeBindingV1,
  type StaticRouteResumeCaptureV1,
} from "./route-resume.ts";
import { internalStyleBindingFor, type PreparedStyleGroupLease } from "./style.ts";
import type { ResolvedProgressivePolicyV1 } from "./progressive-source.ts";
import {
  matchesClosedClosureReference,
  readClosedClosureReferenceV2,
  sameClosedClosureBindings,
  type ClosedClosureReferenceV2,
} from "./closure-evidence.ts";
import {
  installRootGeneratedAssets,
  readFilesystemResumeDeployment,
  type FilesystemResumeDeployment,
} from "./generated-deployment.ts";
import {
  createProgressiveProtocolSession,
  type ProgressiveBoundaryTerminalFrameV1,
  type ProgressivePreparedAdmission,
  type ProgressiveProtocolLimits,
  type ProgressiveShellFrameV2,
} from "./progressive-protocol.ts";
import { observeProgressiveDocument } from "./progressive-resume.ts";
import {
  progressiveRouteQueryOwner,
  routeResumeStructuralQueryOwner,
  prepareProgressiveRouteResumeTree,
} from "./route-resume.ts";
import type { AsyncBoundaryClaimV1, ErrorBoundaryClaimV1 } from "./resume.ts";

function finishOwnerDisposal(
  ownerRetirements: readonly Promise<void>[],
  synchronousOwnerFailures: readonly unknown[],
  failures: readonly unknown[],
  message: string,
): Promise<void> {
  return Promise.allSettled(ownerRetirements).then((results) => {
    const allFailures = [...failures];

    const ownerFailures: unknown[] = [];

    for (const result of results) {
      if (result.status !== "rejected") continue;

      const reported =
        result.reason instanceof AggregateError &&
        result.reason.message === "Component cleanup failed"
          ? [...result.reason.errors]
          : [result.reason];

      ownerFailures.push(...reported);
    }

    for (const failure of synchronousOwnerFailures) {
      const duplicate = ownerFailures.findIndex((candidate) => Object.is(candidate, failure));

      if (duplicate >= 0) ownerFailures.splice(duplicate, 1);
    }

    allFailures.push(...ownerFailures);

    if (allFailures.length) throw new AggregateError(allFailures, message);
  });
}

interface CapturedComponentIdentity {
  readonly moduleId: string;
  readonly componentId: string;
}

interface CapturedRouteComponentIdentity extends CapturedComponentIdentity {
  readonly routeNodeId: string;
}

interface CapturedRouteErrorIdentity extends CapturedRouteComponentIdentity {
  readonly styleCompositionId?: string;
}

interface FilesystemResumeProjectionComplete {
  readonly producer: "ssr" | "ssg";
  readonly activation: "hydrate";
  readonly delivery: "complete";
  readonly hydrationMismatch: "client-remount" | "fatal";
}

interface FilesystemResumeProjectionProgressive {
  readonly producer: "ssr";
  readonly activation: "hydrate";
  readonly delivery: "progressive";
  readonly hydrationMismatch: "client-remount" | "fatal";
}

interface FilesystemResumeRoutePlanV1 {
  readonly version: 1;
  readonly routeId: string;
  readonly buildIdentity: string;
  readonly format: "document";
  readonly resumeAsset: string;
  readonly projection: FilesystemResumeProjectionComplete;
}

interface FilesystemResumeRoutePlanV2 {
  readonly version: 2;
  readonly routeId: string;
  readonly buildIdentity: string;
  readonly format: "document";
  readonly resumeAsset: string;
  readonly progressivePolicy: ResolvedProgressivePolicyV1;
  readonly projection: FilesystemResumeProjectionProgressive;
}

interface FilesystemResumeBootstrapPlanV3Base {
  readonly version: 3;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly serverClosure: ClosedClosureReferenceV2;
  readonly resumeClosure: ClosedClosureReferenceV2;
  readonly mismatchAction: "client-remount" | "fatal";
  /** Exact build-generated variants, present only for a complete static document. */
  readonly staticBindings?: readonly StaticRouteResumeBindingV1[];
  /** Selected terminal view; absence retains the legacy page role. */
  readonly view?: "page" | "not-found";
  /** Host-bound source metadata, present only for a complete checked route-view population. */
  readonly routeLoadPrograms?: readonly RouteTableRouteLoadProgram[];
  readonly composition: {
    readonly application: CapturedComponentIdentity;
    readonly layouts: readonly CapturedRouteComponentIdentity[];
    readonly page: CapturedRouteComponentIdentity;
    /** Checked root-to-leaf +error declarations for the selected view. */
    readonly errors?: readonly CapturedRouteErrorIdentity[];
    /** Checked nearest loading module, omitted when this matched route has no +loading role. */
    readonly loading?: CapturedRouteComponentIdentity;
    readonly guardModuleIds: readonly string[];
    readonly styleCompositionId?: string;
  };
}

/** @internal Versioned filesystem bootstrap with symbolic refs bound before authored loading. */
export type FilesystemResumeBootstrapPlanV3 = FilesystemResumeBootstrapPlanV3Base &
  (
    | {
        readonly routePlan: FilesystemResumeRoutePlanV1;
        readonly projection: FilesystemResumeProjectionComplete;
      }
    | {
        readonly routePlan: FilesystemResumeRoutePlanV2;
        readonly projection: FilesystemResumeProjectionProgressive;
      }
  );

/** @internal The only closure-bound bootstrap-plan version accepted by this runtime. */
export type FilesystemResumeBootstrapPlan = FilesystemResumeBootstrapPlanV3;

/** @internal Actual compiled declarations accompany the existing continuation export. */
export interface FilesystemResumeDeclarations {
  readonly descriptors: readonly (ComponentResumeDescriptor | Function)[];
  readonly definitions: readonly {
    /** Exact compiler module identity paired with this component declaration. */
    readonly moduleId: string;
    readonly componentId: string;
    readonly definition: Function;
  }[];
}

interface FilesystemResumeBootstrapInputBase {
  /** Resolved generated project settings, retained for adoption and client remount. */
  readonly channelDefaults?: ChannelProjectDefaults;
  readonly selectedMount: { readonly kind: "managed-resume-entry"; readonly entryURL: string };
  loadConfiguration(): unknown | PromiseLike<unknown>;
  loadShell(): Component<{ children: Rendered }> | PromiseLike<Component<{ children: Rendered }>>;
  loadRoutes(): RouteTable | PromiseLike<RouteTable>;
  loadDescriptors(): FilesystemResumeDeclarations | PromiseLike<FilesystemResumeDeclarations>;
  loadStyles(): void | PromiseLike<void>;
}

/** @internal Deferred authored loaders are invoked only after navigation and history reservation. */
export type FilesystemResumeBootstrapInput = FilesystemResumeBootstrapInputBase &
  (
    | {
        readonly plan: FilesystemResumeBootstrapPlanV3Base & {
          readonly routePlan: FilesystemResumeRoutePlanV1;
          readonly projection: FilesystemResumeProjectionComplete;
        };
        readonly carrierText: string;
        /** Exact finite native boundary limit captured from the selected target policy. */
        readonly maxBoundaryCount: number;
      }
    | {
        readonly plan: FilesystemResumeBootstrapPlanV3Base & {
          readonly routePlan: FilesystemResumeRoutePlanV2;
          readonly projection: FilesystemResumeProjectionProgressive;
        };
        readonly carrierText?: never;
      }
  );

function adoptionFault(message: string): never {
  throw new RenderFault("resume-route", message);
}

function closureEvidenceFault(message: string): never {
  throw new RenderFault("resume-closure-evidence", message);
}

function nonempty(value: string): boolean {
  return typeof value === "string" && value.length > 0;
}

function routeNodeSegments(value: string): readonly string[] | undefined {
  if (
    !value.startsWith("/") ||
    value.includes("//") ||
    value.includes(String.fromCharCode(92)) ||
    value.includes("?") ||
    value.includes("#") ||
    (value.length > 1 && value.endsWith("/"))
  )
    return undefined;

  return value === "/" ? [] : value.slice(1).split("/");
}

function routeNodeIsAncestorOrSelf(ancestor: string, descendant: string): boolean {
  const ancestorSegments = routeNodeSegments(ancestor);
  const descendantSegments = routeNodeSegments(descendant);

  return Boolean(
    ancestorSegments &&
    descendantSegments &&
    ancestorSegments.length <= descendantSegments.length &&
    ancestorSegments.every((segment, index) => segment === descendantSegments[index]),
  );
}

function selectedFilesystemResumePlanView(
  plan: FilesystemResumeBootstrapPlan,
): "page" | "not-found" {
  const descriptor = Object.getOwnPropertyDescriptor(plan, "view");

  if (!descriptor) {
    if ("view" in plan) adoptionFault("The filesystem resume view must be an own data field");
    return "page";
  }

  if (
    !descriptor.enumerable ||
    !("value" in descriptor) ||
    (descriptor.value !== "page" && descriptor.value !== "not-found")
  )
    adoptionFault("The selected filesystem resume view is not an exact page or not-found value");

  return descriptor.value;
}

function sameRouteLoadPrograms(
  left: readonly RouteTableRouteLoadProgram[] | undefined,
  right: readonly RouteTableRouteLoadProgram[] | undefined,
): boolean {
  return Boolean(
    left &&
    right &&
    left.length === right.length &&
    left.every((program, index) => {
      const other = right[index];

      return (
        other !== undefined &&
        program.view === other.view &&
        program.routeId === other.routeId &&
        program.actionRouteIds.length === other.actionRouteIds.length &&
        program.actionRouteIds.every(
          (routeId, actionIndex) => routeId === other.actionRouteIds[actionIndex],
        )
      );
    }),
  );
}

function bindRouteDataCapability(
  table: RouteTable,
  plan: FilesystemResumeBootstrapPlan,
): RouteTable {
  try {
    const routeLoadPrograms = plan.routeLoadPrograms;
    const view = selectedFilesystemResumePlanView(plan);

    if (
      !table.routeLoadPrograms ||
      !routeLoadPrograms ||
      !sameRouteLoadPrograms(table.routeLoadPrograms, routeLoadPrograms) ||
      !nonempty(plan.buildIdentity) ||
      !nonempty(plan.renderIdentity) ||
      plan.routePlan.buildIdentity !== plan.buildIdentity ||
      plan.serverClosure.buildIdentity !== plan.buildIdentity ||
      plan.resumeClosure.buildIdentity !== plan.buildIdentity ||
      !routeLoadPrograms.some(
        (program) => program.view === view && program.routeId === plan.routePlan.routeId,
      )
    )
      return table;

    return Object.freeze({
      ...table,
      routeDataCapability: Object.freeze({
        buildIdentity: plan.buildIdentity,
        renderIdentity: plan.renderIdentity,
        routeLoadPrograms,
      }),
    });
  } catch {
    return table;
  }
}

function validatePlan(plan: FilesystemResumeBootstrapPlan): void {
  if (plan.version !== 3)
    closureEvidenceFault("The resume entry does not use the closure-bound bootstrap plan version");

  if (!nonempty(plan.buildIdentity) || !nonempty(plan.renderIdentity))
    adoptionFault("The resume entry has no admitted build and render identity");

  const serverClosure = readClosedClosureReferenceV2(plan.serverClosure);
  const resumeClosure = readClosedClosureReferenceV2(plan.resumeClosure);

  if (
    !serverClosure ||
    !resumeClosure ||
    serverClosure.buildIdentity !== plan.buildIdentity ||
    serverClosure.target !== "server" ||
    resumeClosure.buildIdentity !== plan.buildIdentity ||
    resumeClosure.target !== "resume"
  )
    closureEvidenceFault("The resume entry has no matching symbolic target closure references");

  selectedFilesystemResumePlanView(plan);
  const route = plan.routePlan;
  const projection = plan.projection;
  let validDelivery = false;

  if (route.version === 1) {
    validDelivery =
      (route.projection.producer === "ssr" ||
        (route.projection.producer === "ssg" && plan.staticBindings !== undefined)) &&
      route.projection.activation === "hydrate" &&
      route.projection.delivery === "complete" &&
      projection.delivery === "complete";
  } else if (route.version === 2) {
    const policy = route.progressivePolicy;
    const limits = [
      policy.maxBoundaryCount,
      policy.maxBoundaryBytes,
      policy.maxQueuedBytes,
      policy.maxQueuedEvents,
      policy.maxFrameBytes,
      policy.maxRegionNodes,
      policy.maxRegionTextBytes,
    ];

    validDelivery =
      route.projection.producer === "ssr" &&
      route.projection.activation === "hydrate" &&
      route.projection.delivery === "progressive" &&
      projection.delivery === "progressive" &&
      policy.version === 1 &&
      policy.identity === "hesperia.progressive/native/1" &&
      policy.revision === 1 &&
      limits.every((limit) => Number.isSafeInteger(limit) && limit > 0);
  }

  if (
    !validDelivery ||
    (route.projection.producer === "ssr" && plan.staticBindings !== undefined) ||
    (route.projection.producer === "ssg" &&
      (route.version !== 1 ||
        !Array.isArray(plan.staticBindings) ||
        plan.staticBindings.length !== 1 ||
        plan.mismatchAction !== "fatal")) ||
    route.buildIdentity !== plan.buildIdentity ||
    route.format !== "document" ||
    !nonempty(route.routeId) ||
    projection.producer !== route.projection.producer ||
    projection.activation !== route.projection.activation ||
    projection.delivery !== route.projection.delivery ||
    projection.hydrationMismatch !== route.projection.hydrationMismatch ||
    plan.mismatchAction !== projection.hydrationMismatch ||
    !["client-remount", "fatal"].includes(plan.mismatchAction)
  )
    adoptionFault(
      "The resume entry does not carry an admitted complete or progressive hydrated projection",
    );

  if (
    !route.resumeAsset.startsWith("/assets/") ||
    route.resumeAsset.endsWith("/") ||
    /[?#\\]/u.test(route.resumeAsset)
  )
    adoptionFault("The resume asset is not an exact managed asset pathname");

  const asset = new URL(route.resumeAsset, "https://hesperia.invalid");

  if (asset.pathname !== route.resumeAsset || asset.origin !== "https://hesperia.invalid")
    adoptionFault("The resume asset pathname is not canonical");

  const hasLoadingRole = Object.prototype.hasOwnProperty.call(plan.composition, "loading");
  const loadingRole = plan.composition.loading;

  if (hasLoadingRole !== (loadingRole !== undefined))
    adoptionFault("The captured loading role is not an exact optional composition field");

  if (
    loadingRole !== undefined &&
    (!loadingRole ||
      typeof loadingRole !== "object" ||
      Array.isArray(loadingRole) ||
      !nonempty(loadingRole.moduleId) ||
      !nonempty(loadingRole.componentId) ||
      !nonempty(loadingRole.routeNodeId))
  )
    adoptionFault("The captured loading role has no exact module, component or route identity");

  for (const module of [
    plan.composition.application,
    ...plan.composition.layouts,
    plan.composition.page,
    ...(loadingRole ? [loadingRole] : []),
  ]) {
    if (!nonempty(module.moduleId) || !nonempty(module.componentId))
      adoptionFault("The captured filesystem composition has no exact module/component identity");
  }

  if (
    plan.composition.page.routeNodeId !== route.routeId ||
    plan.composition.layouts.some((layout) => !nonempty(layout.routeNodeId)) ||
    (loadingRole !== undefined && !nonempty(loadingRole.routeNodeId))
  )
    adoptionFault("The captured filesystem roles do not belong to the selected route");

  const errorsField = Object.getOwnPropertyDescriptor(plan.composition, "errors");

  if (!errorsField && "errors" in plan.composition)
    adoptionFault("The captured +error role list must be an own data field");

  if (
    errorsField &&
    (!("value" in errorsField) || !errorsField.enumerable || !Array.isArray(errorsField.value))
  )
    adoptionFault("The captured +error role list is not an exact array field");

  const errorRoles = errorsField ? (errorsField.value as readonly unknown[]) : [];
  const errorRoleKeys = Reflect.ownKeys(errorRoles);

  if (
    errorRoleKeys.length !== errorRoles.length + 1 ||
    errorRoleKeys.some((key) => {
      if (key === "length") return false;
      if (typeof key !== "string") return true;
      const index = Number(key);

      return (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        String(index) !== key ||
        index >= errorRoles.length
      );
    })
  )
    adoptionFault("The captured +error role array has inherited, sparse or extra entries");

  const errorRouteIds = new Set<string>();
  let previousErrorRouteId: string | undefined;

  for (let index = 0; index < errorRoles.length; index++) {
    const entry = Object.getOwnPropertyDescriptor(errorRoles, String(index));

    if (!entry || !("value" in entry) || !entry.enumerable)
      adoptionFault("A captured +error role entry is not an own data field");

    const value = entry.value;

    if (!value || typeof value !== "object" || Array.isArray(value))
      adoptionFault("A captured +error role is not a data record");

    const routeNodeIdField = Object.getOwnPropertyDescriptor(value, "routeNodeId");
    const moduleIdField = Object.getOwnPropertyDescriptor(value, "moduleId");
    const componentIdField = Object.getOwnPropertyDescriptor(value, "componentId");
    const styleField = Object.getOwnPropertyDescriptor(value, "styleCompositionId");

    if (
      Reflect.ownKeys(value).some(
        (key) =>
          key !== "routeNodeId" &&
          key !== "moduleId" &&
          key !== "componentId" &&
          key !== "styleCompositionId",
      ) ||
      !routeNodeIdField ||
      !("value" in routeNodeIdField) ||
      !routeNodeIdField.enumerable ||
      !nonempty(routeNodeIdField.value) ||
      !moduleIdField ||
      !("value" in moduleIdField) ||
      !moduleIdField.enumerable ||
      !nonempty(moduleIdField.value) ||
      !componentIdField ||
      !("value" in componentIdField) ||
      !componentIdField.enumerable ||
      !nonempty(componentIdField.value) ||
      (styleField !== undefined && (!("value" in styleField) || !styleField.enumerable)) ||
      ("styleCompositionId" in value && styleField === undefined) ||
      (styleField && !nonempty(styleField.value))
    )
      adoptionFault(
        "A captured +error role has no exact module, component, route or style identity",
      );

    const routeNodeId = routeNodeIdField.value;

    if (
      errorRouteIds.has(routeNodeId) ||
      !routeNodeIsAncestorOrSelf(routeNodeId, plan.composition.page.routeNodeId) ||
      (previousErrorRouteId !== undefined &&
        (previousErrorRouteId === routeNodeId ||
          !routeNodeIsAncestorOrSelf(previousErrorRouteId, routeNodeId)))
    )
      adoptionFault(
        "The captured +error roles are not unique root-to-leaf ancestors of the selected route",
      );

    errorRouteIds.add(routeNodeId);
    previousErrorRouteId = routeNodeId;
  }

  if (plan.composition.guardModuleIds.length)
    throw new RenderFault(
      "route-adoption-guard",
      "Guarded initial adoption has no admitted policy",
    );
}

function selectedDeployment(
  window: Window,
  input: FilesystemResumeBootstrapInput,
): FilesystemResumeDeployment {
  if (input.selectedMount.kind !== "managed-resume-entry")
    adoptionFault("The managed resume entry has no selected mount reference");

  const deployment = readFilesystemResumeDeployment(
    window,
    input.selectedMount.entryURL,
    input.plan.routePlan.resumeAsset,
  );
  const serverReference = readClosedClosureReferenceV2(input.plan.serverClosure);
  const resumeReference = readClosedClosureReferenceV2(input.plan.resumeClosure);

  if (
    !serverReference ||
    !resumeReference ||
    !matchesClosedClosureReference(deployment.closureBindings.serverClosure, serverReference) ||
    !matchesClosedClosureReference(deployment.closureBindings.resumeClosure, resumeReference)
  )
    closureEvidenceFault(
      "The deployment closure bindings do not match the compiled symbolic references",
    );

  return deployment;
}

function captureStaticDocument(
  window: Window,
  carrierText: string,
): { readonly recheck: () => void } {
  const document = window.document;
  const carriers = document.querySelectorAll<HTMLScriptElement>(
    'script[type="application/json"][data-hesperia-resume]',
  );
  const entries = window.performance.getEntriesByType("navigation");

  if (
    document.defaultView !== window ||
    carriers.length !== 1 ||
    carriers[0]?.textContent !== carrierText ||
    entries.length !== 1
  )
    return adoptionFault("The static carrier has no unique actual document delivery");

  const carrier = carriers[0]!;
  const entry = entries[0]!;
  const currentHref = window.location.href;
  let delivered: URL;
  let current: URL;

  try {
    delivered = new URL(entry.name);
    current = new URL(currentHref);
  } catch {
    return adoptionFault("The static document has no valid original navigation URL");
  }

  if (
    delivered.origin !== current.origin ||
    delivered.pathname !== current.pathname ||
    delivered.search !== current.search
  )
    return adoptionFault("The current URL differs from the delivered static document");

  const recheck = (): void => {
    const currentCarriers = document.querySelectorAll<HTMLScriptElement>(
      'script[type="application/json"][data-hesperia-resume]',
    );
    const currentEntries = window.performance.getEntriesByType("navigation");

    if (
      window.document !== document ||
      document.defaultView !== window ||
      carrier.ownerDocument !== document ||
      !carrier.isConnected ||
      currentCarriers.length !== 1 ||
      currentCarriers[0] !== carrier ||
      carrier.textContent !== carrierText ||
      currentEntries.length !== 1 ||
      currentEntries[0] !== entry ||
      entry.name !== delivered.href ||
      window.location.href !== currentHref
    )
      adoptionFault("The delivered static document is no longer current");
  };

  recheck();

  return Object.freeze({ recheck });
}

function assertStaticNoDataTransfer(transfer: unknown): void {
  if (typeof transfer !== "object" || transfer === null || Array.isArray(transfer))
    adoptionFault("A no-Data static transfer is not an owned source image");

  const queries = Object.getOwnPropertyDescriptor(transfer, "queries");
  const channels = Object.getOwnPropertyDescriptor(transfer, "channels");
  const feeds = Object.getOwnPropertyDescriptor(transfer, "feeds");

  if (
    !queries ||
    !("value" in queries) ||
    !Array.isArray(queries.value) ||
    queries.value.length !== 0 ||
    channels !== undefined ||
    (feeds &&
      (!("value" in feeds) ||
        (feeds.value !== undefined && (!Array.isArray(feeds.value) || feeds.value.length !== 0))))
  )
    adoptionFault("A no-Data static transfer contains Data sources");
}

function sameParams(
  left: RouteResumeCarrierV1["request"]["params"],
  right: RouteResumeCarrierV1["request"]["params"],
): boolean {
  const keys = Object.keys(left).sort();
  const expected = Object.keys(right).sort();

  return (
    keys.length === expected.length &&
    keys.every((key, index) => {
      if (key !== expected[index]) return false;

      const value = left[key];
      const other = right[key];

      return Array.isArray(value)
        ? Array.isArray(other) &&
            value.length === other.length &&
            value.every((part, item) => part === other[item])
        : value === other;
    })
  );
}

function componentIdentity(definition: Function): string {
  return componentResumeDescriptor(definition as Component<unknown>).componentId;
}

function matchedFilesystemNode(matched: MatchedFilesystemComposition, node: object) {
  const actualNode = matched.chain.find((candidate) => candidate === node);

  if (!actualNode) adoptionFault("A filesystem module has no actual matched route node");

  return actualNode;
}

function matchedFilesystemLayouts(matched: MatchedFilesystemComposition) {
  return matched.layouts.filter((module) =>
    Boolean(matchedFilesystemNode(matched, module.node).files.layout),
  );
}

function validateMatch(
  plan: FilesystemResumeBootstrapPlan,
  matched: MatchedFilesystemComposition,
  completeBoundaryRestore = false,
): void {
  const progressive = plan.routePlan.version === 2;
  const view = selectedFilesystemResumePlanView(plan);
  const matchedLayouts = matchedFilesystemLayouts(matched);

  if (
    matched.notFound !== (view === "not-found") ||
    matched.routeId !== plan.routePlan.routeId ||
    matchedLayouts.length !== plan.composition.layouts.length ||
    matched.styleCompositionId !== plan.composition.styleCompositionId
  )
    adoptionFault("The actual filesystem match differs from the captured composition");

  for (const [index, module] of matchedLayouts.entries()) {
    const expected = plan.composition.layouts[index]!;
    const node = matched.chain.find((node) => node === module.node);

    if (
      !node ||
      node.id !== expected.routeNodeId ||
      !node.files.layout ||
      componentIdentity(module.definition) !== expected.componentId
    )
      adoptionFault("A matched layout differs from its captured module role");

    if (
      !progressive &&
      ((module.error && !completeBoundaryRestore) ||
        (module.loadingNode !== undefined && !completeBoundaryRestore))
    )
      adoptionFault("The selected layout boundary has no restored live authority");
  }

  if (
    componentIdentity(matched.page.definition) !== plan.composition.page.componentId ||
    matched.page.node !== matched.chain.at(-1)
  )
    adoptionFault("The matched Page differs from its captured component role");

  const actualLoadingNode = matched.chain
    .slice()
    .reverse()
    .find((node) => node.files.loading);
  const actualLoadingDefinition = matched.page.loading;
  const loadingRole = plan.composition.loading;

  if (Boolean(loadingRole) !== Boolean(actualLoadingNode))
    adoptionFault("The checked composition does not declare the actual nearest loading module");

  if (loadingRole) {
    if (
      !actualLoadingNode ||
      !actualLoadingNode.files.loading ||
      !actualLoadingDefinition ||
      matched.page.loadingNode !== actualLoadingNode ||
      loadingRole.routeNodeId !== actualLoadingNode.id ||
      loadingRole.componentId !== componentIdentity(actualLoadingDefinition)
    )
      adoptionFault("The checked loading role differs from the actual nearest route module");
  } else if (actualLoadingDefinition !== undefined || matched.page.loadingNode !== undefined) {
    adoptionFault("A route without a checked loading role carries an unplanned loading module");
  }

  const checkedErrors = plan.composition.errors ?? [];
  const actualErrors = [...matched.layouts, matched.page].filter(
    (module) => module.error !== undefined,
  );

  if (actualErrors.length !== checkedErrors.length)
    adoptionFault("The matched route error declarations differ from the checked composition");

  const selectedViewStyles =
    view === "page"
      ? matched.chain.at(-1)?.viewStyles?.page
      : matched.chain.at(-1)?.viewStyles?.notFound;

  for (const checked of checkedErrors) {
    const node = matched.chain.find((entry) => entry.id === checked.routeNodeId);
    const actual = actualErrors.find((module) => module.node === node);
    const styleCompositionId = selectedViewStyles?.errors.find(
      (entry) => entry.boundaryNodeId === checked.routeNodeId,
    )?.compositionId;

    if (
      !node?.files.error ||
      !actual?.error ||
      componentIdentity(actual.error) !== checked.componentId ||
      (actual.errorStyleKey !== undefined && actual.errorStyleKey !== checked.routeNodeId) ||
      styleCompositionId !== checked.styleCompositionId
    )
      adoptionFault("A checked +error identity differs from its actual matched declaration");
  }

  if (
    !progressive &&
    ((matched.page.error && !completeBoundaryRestore) ||
      matched.chain.some(
        (node) => (node.files.error || node.files.loading) && !completeBoundaryRestore,
      ))
  )
    adoptionFault("The selected error/loading boundary has no restored live authority");
}

function validateComposition(
  graph: RouteResumeGraphRootV1,
  plan: FilesystemResumeBootstrapPlan,
  owners: ReadonlyMap<string, Owner>,
  completeV3?: {
    readonly carrier: RouteResumeCarrierV3 | StaticRouteResumeCaptureV1;
    readonly matched: MatchedFilesystemComposition;
  },
): void {
  if (plan.routePlan.version === 2 || completeV3) {
    validateProgressiveComposition(graph, plan, owners);

    if (completeV3)
      validateCompleteBoundaryInventory(
        graph,
        plan,
        completeV3.matched,
        owners,
        completeV3.carrier,
      );

    return;
  }

  const routeNodes = graph.routeNodes;
  const lastRole = routeNodes.at(-1);
  const selectedErrorRole = lastRole?.role === "error" ? lastRole : undefined;
  const selectedErrorIdentity = selectedErrorRole
    ? plan.composition.errors?.find(
        (role) =>
          role.routeNodeId === selectedErrorRole.routeNodeId &&
          role.moduleId === selectedErrorRole.moduleId &&
          role.componentId === selectedErrorRole.componentId,
      )
    : undefined;

  if (selectedErrorRole && !selectedErrorIdentity)
    adoptionFault("The selected terminal error is not a checked composition declaration");

  const expectedLayouts = selectedErrorRole
    ? plan.composition.layouts.filter(
        (layout) =>
          layout.routeNodeId !== selectedErrorRole.routeNodeId &&
          routeNodeIsAncestorOrSelf(layout.routeNodeId, selectedErrorRole.routeNodeId),
      )
    : plan.composition.layouts;
  const expectedRoles = [
    ...expectedLayouts.map((layout, index) => ({
      ...layout,
      role: "layout" as const,
      ownerId: `route-layout:${index}`,
    })),
    ...(!selectedErrorRole
      ? [
          {
            ...plan.composition.page,
            role: "page" as const,
            ownerId: `route-page:${expectedLayouts.length}`,
          },
        ]
      : []),
  ];

  if (
    graph.application.role !== "application-shell" ||
    graph.application.ownerId !== "root" ||
    graph.application.parentOwnerId !== null ||
    graph.application.moduleId !== plan.composition.application.moduleId ||
    graph.application.componentId !== plan.composition.application.componentId ||
    graph.application.output.kind !== "component-output" ||
    graph.application.output.ownerId !== "root" ||
    graph.routeHost.ownerId !== "route-host" ||
    graph.routeHost.parentOwnerId !== "root" ||
    graph.routeHost.activeRole !== (selectedErrorRole ? "error" : "page") ||
    graph.routeHost.styleCompositionId !== plan.composition.styleCompositionId ||
    graph.routeNodes.length !== expectedRoles.length + (selectedErrorRole ? 1 : 0) ||
    graph.instances.length !== expectedRoles.length ||
    graph.outlets.length !== expectedLayouts.length + 1
  )
    adoptionFault(
      "The decoded shell, route roles or outlet inventory differs from the captured composition",
    );

  const rootOwner = owners.get("route-host");

  if (!rootOwner) adoptionFault("The real RouteHost owner is missing");

  const rootKey = resumeNodeKey(rootOwner, "filesystem-route:root");

  if (graph.routeHost.rootOutletId !== rootKey || graph.application.childOutletId !== rootKey)
    adoptionFault("App and RouteHost do not reference the same complete root outlet");

  const rootOutlet = graph.outlets[0];

  if (
    !rootOutlet ||
    rootOutlet.id !== rootKey ||
    rootOutlet.key !== rootKey ||
    rootOutlet.ownerId !== "route-host" ||
    rootOutlet.occurrence !== "filesystem-route:root" ||
    rootOutlet.parentOutletId !== undefined ||
    rootOutlet.childRole !== routeNodes[0]?.role
  )
    adoptionFault("The complete root outlet has conflicting range authority");

  let parentOwnerId = "route-host";
  let parentOutletId = rootKey;

  for (const [index, expected] of expectedRoles.entries()) {
    const role = graph.routeNodes[index]!;
    const instance = graph.instances[index]!;
    const owner = owners.get(expected.ownerId);
    const outlet = graph.outlets[index]!;

    if (
      !owner ||
      owner.parent?.identity !== parentOwnerId ||
      role.role !== expected.role ||
      role.routeNodeId !== expected.routeNodeId ||
      role.moduleId !== expected.moduleId ||
      role.componentId !== expected.componentId ||
      role.boundaryNodeId !== undefined ||
      role.ownerId !== expected.ownerId ||
      role.parentOwnerId !== parentOwnerId ||
      role.parentOutletId !== parentOutletId ||
      instance.role !== role.role ||
      instance.routeNodeId !== role.routeNodeId ||
      instance.moduleId !== role.moduleId ||
      instance.componentId !== role.componentId ||
      instance.ownerId !== role.ownerId ||
      instance.parentOwnerId !== role.parentOwnerId ||
      instance.parentOutletId !== parentOutletId ||
      instance.output.kind !== "component-output" ||
      instance.output.ownerId !== owner.identity ||
      outlet.id !== parentOutletId ||
      outlet.key !== parentOutletId ||
      outlet.ownerId !== parentOwnerId ||
      outlet.childRole !== expected.role
    )
      adoptionFault(
        "A decoded route layer has conflicting source, owner or parent-outlet provenance",
      );

    if (index === 0) {
      if (outlet.occurrence !== "filesystem-route:root" || outlet.parentOutletId !== undefined)
        adoptionFault("The root route outlet has conflicting ancestry");
    }

    if (expected.role === "layout") {
      const occurrence = `filesystem-route:layout-child:${expected.routeNodeId}`;
      const key = resumeNodeKey(owner, occurrence);
      const nextOutlet = graph.outlets[index + 1]!;

      if (
        role.childOutletId !== key ||
        instance.childOutletIds.length !== 1 ||
        instance.childOutletIds[0] !== key ||
        nextOutlet.occurrence !== occurrence ||
        nextOutlet.parentOutletId !== parentOutletId ||
        nextOutlet.childRole !== routeNodes[index + 1]?.role
      )
        adoptionFault("A retained layout has no exact complete child outlet");

      parentOutletId = key;
      parentOwnerId = owner.identity;
    } else if (role.childOutletId !== undefined || instance.childOutletIds.length) {
      adoptionFault("The selected Page cannot own another filesystem child outlet");
    }
  }

  if (selectedErrorRole) {
    const errorOwner = owners.get(selectedErrorRole.ownerId);
    const parentOwner = owners.get(selectedErrorRole.parentOwnerId);
    const boundaryOwner = owners.get(selectedErrorRole.errorBoundaryOwnerId!);

    if (
      !selectedErrorIdentity ||
      selectedErrorRole.routeNodeId !== selectedErrorIdentity.routeNodeId ||
      selectedErrorRole.moduleId !== selectedErrorIdentity.moduleId ||
      selectedErrorRole.componentId !== selectedErrorIdentity.componentId ||
      selectedErrorRole.parentOutletId !== parentOutletId ||
      selectedErrorRole.contentOwnerId !== undefined ||
      selectedErrorRole.childOutletId !== undefined ||
      selectedErrorRole.boundaryNodeId !== undefined ||
      !selectedErrorRole.errorBoundaryOwnerId ||
      !routeNodeIsAncestorOrSelf(
        selectedErrorRole.routeNodeId,
        plan.composition.page.routeNodeId,
      ) ||
      !errorOwner ||
      !parentOwner ||
      errorOwner.parent !== parentOwner ||
      parentOwner.identity !== selectedErrorRole.parentOwnerId ||
      !boundaryOwner ||
      boundaryOwner.parent !== errorOwner
    )
      adoptionFault(
        "The selected complete error has no actual declared boundary Owner or route prefix",
      );
  }
}

function validateCompleteBoundaryInventory(
  graph: RouteResumeGraphRootV1,
  plan: FilesystemResumeBootstrapPlan,
  matched: MatchedFilesystemComposition,
  owners: ReadonlyMap<string, Owner>,
  carrier: RouteResumeCarrierV3 | StaticRouteResumeCaptureV1,
): void {
  const errorHosts = carrier.errorBoundaries.filter(
    (entry) => entry.boundary.slot === "filesystem-error",
  );
  const asyncHosts = carrier.asyncBoundaries.filter(
    (entry) => entry.boundary.slot === "async:filesystem-loading",
  );
  const checkedErrors = plan.composition.errors ?? [];
  const lastRole = graph.routeNodes.at(-1);
  const selectedErrorRole = lastRole?.role === "error" ? lastRole : undefined;
  const selectedLayoutErrorRole =
    !selectedErrorRole &&
    graph.routeHost.activeRole === "error" &&
    lastRole?.role === "layout" &&
    !lastRole.contentOwnerId &&
    lastRole.errorBoundaryOwnerId
      ? lastRole
      : undefined;
  const selectedPageErrorRole =
    !selectedErrorRole &&
    !selectedLayoutErrorRole &&
    graph.routeHost.activeRole === "error" &&
    lastRole?.role === "page" &&
    lastRole.errorBoundaryOwnerId
      ? lastRole
      : undefined;
  const selectedErrorRoleForInventory =
    selectedErrorRole ?? selectedLayoutErrorRole ?? selectedPageErrorRole;
  const selectedErrorOwnerId = selectedErrorRoleForInventory?.errorBoundaryOwnerId;
  const selectedErrorRouteId =
    selectedErrorRoleForInventory?.routeNodeId ?? plan.composition.page.routeNodeId;
  const expectedErrorCount = checkedErrors.filter((role) =>
    routeNodeIsAncestorOrSelf(role.routeNodeId, selectedErrorRouteId),
  ).length;

  if (errorHosts.length !== expectedErrorCount)
    adoptionFault("The complete error boundary inventory differs from its checked route prefix");

  if (
    selectedErrorRole &&
    !checkedErrors.some(
      (role) =>
        role.routeNodeId === selectedErrorRole.routeNodeId &&
        role.moduleId === selectedErrorRole.moduleId &&
        role.componentId === selectedErrorRole.componentId,
    )
  )
    adoptionFault("The selected complete error is not its checked declared route role");

  const targetOwnerId =
    selectedErrorRoleForInventory?.ownerId ??
    graph.routeNodes.find((role) => role.role === "page")?.contentOwnerId ??
    graph.routeNodes.find((role) => role.role === "page")?.ownerId;
  const targetOwner = targetOwnerId ? owners.get(targetOwnerId) : undefined;

  if (!targetOwner)
    adoptionFault("The complete error boundary inventory has no actual route target Owner");

  const seenErrorOwners = new Set<string>();

  for (const entry of errorHosts) {
    if (seenErrorOwners.has(entry.boundary.ownerId))
      adoptionFault("The complete error boundary inventory repeats one actual Owner");

    seenErrorOwners.add(entry.boundary.ownerId);
    const boundaryOwner = owners.get(entry.boundary.ownerId);
    const selectedOwnerId = entry.kind === "error" ? entry.viewOwnerId : entry.contentOwnerId;
    const selectedOwner = owners.get(selectedOwnerId);

    if (!boundaryOwner || !selectedOwner || selectedOwner.parent !== boundaryOwner)
      adoptionFault("A complete error boundary selection has another actual Owner range");

    if (entry.boundary.ownerId === selectedErrorOwnerId) {
      if (entry.kind !== "error" || boundaryOwner.parent !== targetOwner)
        adoptionFault("The selected complete error range differs from its actual role Owner");
    } else if (entry.kind !== "content" || !ownerWithin(targetOwner, boundaryOwner)) {
      adoptionFault("A complete outer error range is outside its actual selected route prefix");
    }
  }

  if (
    selectedErrorOwnerId &&
    errorHosts.filter((entry) => entry.boundary.ownerId === selectedErrorOwnerId).length !== 1
  )
    adoptionFault("The selected complete error has no unique actual boundary Owner");

  if (!selectedErrorOwnerId && errorHosts.some((entry) => entry.kind === "error"))
    adoptionFault("A complete route boundary selects an unclaimed error view");

  const usedAsync = new Set<string>();

  for (const module of [...matched.layouts, matched.page]) {
    const route = graph.routeNodes.find(
      (entry) => matched.chain.find((node) => node === module.node)?.id === entry.routeNodeId,
    );

    if (!route) continue;

    if (module.error) {
      if (!route.errorBoundaryOwnerId)
        adoptionFault("A complete route error module has no restored error range");

      const selected = errorHosts.filter(
        (entry) => entry.boundary.ownerId === route.errorBoundaryOwnerId,
      );

      if (
        selected.length !== 1 ||
        (selected[0]!.kind === "error" ? route.contentOwnerId !== undefined : !route.contentOwnerId)
      )
        adoptionFault(
          "A complete route error range differs from its actual selected content or fallback",
        );
    } else if (route.errorBoundaryOwnerId !== undefined) {
      adoptionFault("A complete route error range has no matched error module");
    }

    if (module.loadingNode && route.contentOwnerId) {
      const selected = asyncHosts.filter((entry) => entry.contentOwnerId === route.contentOwnerId);

      if (selected.length !== 1)
        adoptionFault("A complete route loading module has no unique selected loading host");

      usedAsync.add(selected[0]!.boundary.ownerId);
    }
  }

  if (usedAsync.size !== asyncHosts.length)
    adoptionFault("A complete route loading sidecar has no matched filesystem module role");
}

function validateProgressiveComposition(
  graph: RouteResumeGraphRootV1,
  plan: FilesystemResumeBootstrapPlan,
  owners: ReadonlyMap<string, Owner>,
  visibility?: ProgressiveRouteVisibility,
): void {
  const routeNodes = graph.routeNodes;
  const lastRole = routeNodes.at(-1);
  const selectedErrorRole = lastRole?.role === "error" ? lastRole : undefined;
  const selectedErrorIdentity = selectedErrorRole
    ? plan.composition.errors?.find(
        (role) =>
          role.routeNodeId === selectedErrorRole.routeNodeId &&
          role.moduleId === selectedErrorRole.moduleId &&
          role.componentId === selectedErrorRole.componentId,
      )
    : undefined;

  if (selectedErrorRole && !selectedErrorIdentity)
    adoptionFault("The selected terminal error is not a checked composition declaration");

  const expectedLayouts = selectedErrorRole
    ? plan.composition.layouts.filter(
        (layout) =>
          layout.routeNodeId !== selectedErrorRole.routeNodeId &&
          routeNodeIsAncestorOrSelf(layout.routeNodeId, selectedErrorRole.routeNodeId),
      )
    : plan.composition.layouts;
  const expectedRoles = [
    ...expectedLayouts.map((layout, index) => ({
      ...layout,
      role: "layout" as const,
      ownerId: `route-layout:${index}`,
    })),
    ...(!selectedErrorRole
      ? [
          {
            ...plan.composition.page,
            role: "page" as const,
            ownerId: `route-page:${expectedLayouts.length}`,
          },
        ]
      : []),
  ];

  if (
    graph.application.role !== "application-shell" ||
    graph.application.ownerId !== "root" ||
    graph.application.parentOwnerId !== null ||
    graph.application.moduleId !== plan.composition.application.moduleId ||
    graph.application.componentId !== plan.composition.application.componentId ||
    graph.application.output.kind !== "component-output" ||
    graph.application.output.ownerId !== "root" ||
    graph.routeHost.ownerId !== "route-host" ||
    graph.routeHost.parentOwnerId !== "root" ||
    graph.routeHost.styleCompositionId !== plan.composition.styleCompositionId
  )
    adoptionFault("The progressive shell root does not match the captured application composition");

  const routeHost = owners.get("route-host");

  if (!routeHost || routeHost.parent?.identity !== "root")
    adoptionFault("The progressive route root has no actual RouteHost Owner");

  const rootKey = resumeNodeKey(routeHost, "filesystem-route:root");

  if (graph.routeHost.rootOutletId !== rootKey || graph.application.childOutletId !== rootKey)
    adoptionFault("The application and progressive RouteHost do not share one exact root outlet");

  if (!routeNodes.length || routeNodes.length > expectedRoles.length + (selectedErrorRole ? 1 : 0))
    adoptionFault("The progressive route role prefix is empty or exceeds its matched composition");

  const pageNode = routeNodes.find((node) => node.role === "page");
  const layoutErrorPrefix =
    !selectedErrorRole &&
    !pageNode &&
    graph.routeHost.activeRole === "error" &&
    routeNodes.length <= plan.composition.layouts.length &&
    lastRole?.role === "layout" &&
    !lastRole.contentOwnerId &&
    Boolean(lastRole.errorBoundaryOwnerId);

  if (!pageNode && !layoutErrorPrefix && !selectedErrorRole)
    adoptionFault(
      "The progressive shell omitted a route role without a selected error declaration",
    );

  if (
    selectedErrorRole &&
    (graph.routeHost.activeRole !== "error" ||
      pageNode ||
      routeNodes.length !== expectedLayouts.length + 1 ||
      selectedErrorRole.contentOwnerId !== undefined ||
      selectedErrorRole.childOutletId !== undefined ||
      selectedErrorRole.boundaryNodeId !== undefined ||
      !selectedErrorRole.errorBoundaryOwnerId ||
      !routeNodeIsAncestorOrSelf(
        selectedErrorRole.routeNodeId,
        plan.composition.page.routeNodeId,
      ) ||
      routeNodes.some((node, index) => index < routeNodes.length - 1 && node.role !== "layout") ||
      graph.instances.some((instance) => instance.role === "page"))
  )
    adoptionFault("The selected error role has an incomplete checked route prefix");

  if (!selectedErrorRole && pageNode && routeNodes.length !== expectedRoles.length)
    adoptionFault("The progressive shell has an incomplete route role chain ending at its Page");

  if (
    graph.routeHost.activeRole === "error" &&
    pageNode &&
    pageNode.contentOwnerId &&
    !pageNode.errorBoundaryOwnerId
  )
    adoptionFault("A selected Page error has no actual outer error-boundary Owner");

  if (graph.routeHost.activeRole !== "error" && !pageNode)
    adoptionFault("A normal progressive route has no actual Page role");

  const outlets = new Map(graph.outlets.map((outlet) => [outlet.id, outlet]));

  if (outlets.size !== graph.outlets.length || outlets.size === 0)
    adoptionFault("The progressive route has duplicate or missing outlet records");

  const rootOutlet = outlets.get(rootKey);

  if (
    !rootOutlet ||
    rootOutlet.ownerId !== "route-host" ||
    rootOutlet.occurrence !== "filesystem-route:root" ||
    rootOutlet.key !== rootKey ||
    rootOutlet.parentOutletId !== undefined ||
    rootOutlet.childRole !== routeNodes[0]?.role
  )
    adoptionFault("The progressive root outlet has conflicting range authority");

  let parentOwnerId = "route-host";
  let parentOutletId = rootKey;
  let expectedOutletCount = 1;
  const structuralRows = selectedErrorRole ? routeNodes.slice(0, -1) : routeNodes;

  for (const [index, role] of structuralRows.entries()) {
    const expected = expectedRoles[index]!;
    const owner = owners.get(role.ownerId);
    const hiddenRole = Boolean(
      visibility &&
      !visibility.visibleOutletIds.has(role.parentOutletId) &&
      outletWithinProgressiveBoundary(graph, role.parentOutletId, visibility.boundaryHosts),
    );

    if (
      role.role !== expected.role ||
      role.routeNodeId !== expected.routeNodeId ||
      role.moduleId !== expected.moduleId ||
      role.componentId !== expected.componentId ||
      role.ownerId !== expected.ownerId ||
      role.parentOwnerId !== parentOwnerId ||
      role.parentOutletId !== parentOutletId ||
      (!owner && !hiddenRole) ||
      (owner && owner.parent?.identity !== parentOwnerId)
    )
      adoptionFault("A progressive route role has conflicting module, Owner or outlet provenance");

    if (role.contentOwnerId) {
      const contentOwner = owners.get(role.contentOwnerId);
      const deferredInstance = graph.instances.find(
        (instance) =>
          instance.routeNodeId === role.routeNodeId &&
          instance.ownerId === role.contentOwnerId &&
          instance.mappedInputsId === undefined,
      );

      if (
        (!contentOwner || !owner || !ownerWithin(contentOwner, owner)) &&
        !(hiddenRole && deferredInstance)
      )
        adoptionFault("A progressive route role has another content Owner ancestry");

      if (role.errorBoundaryOwnerId) {
        const errorOwner = owners.get(role.errorBoundaryOwnerId);

        if (
          (!errorOwner ||
            !owner ||
            !contentOwner ||
            errorOwner.parent !== owner ||
            !ownerWithin(contentOwner, errorOwner)) &&
          !(hiddenRole && deferredInstance)
        )
          adoptionFault("A progressive route content Owner bypasses its selected error boundary");
      }
    }

    if (role.role === "layout" && role.contentOwnerId && role.childOutletId) {
      const occurrence = `filesystem-route:layout-child:${role.routeNodeId}`;
      const contentOwner = owners.get(role.contentOwnerId);
      const key = contentOwner ? resumeNodeKey(contentOwner, occurrence) : role.childOutletId;
      const outlet = outlets.get(role.childOutletId);
      const nextRole = routeNodes[index + 1];

      if (
        role.childOutletId !== key ||
        !outlet ||
        outlet.ownerId !== role.contentOwnerId ||
        outlet.occurrence !== occurrence ||
        outlet.key !== key ||
        outlet.parentOutletId !== parentOutletId ||
        (nextRole && outlet.childRole !== nextRole.role)
      )
        adoptionFault("A progressive layout child outlet has conflicting native range provenance");

      expectedOutletCount++;
      parentOwnerId = role.contentOwnerId;
      parentOutletId = role.childOutletId;
    } else if (role.role === "layout" && role.contentOwnerId && routeNodes[index + 1]) {
      adoptionFault("A progressive layout has no child outlet for its delivered route suffix");
    } else if (role.role === "page" && role.childOutletId !== undefined) {
      adoptionFault("The progressive Page cannot own another filesystem child outlet");
    }
  }

  if (selectedErrorRole) {
    const errorOwner = owners.get(selectedErrorRole.ownerId);
    const parentOwner = owners.get(selectedErrorRole.parentOwnerId);
    const boundaryOwner = owners.get(selectedErrorRole.errorBoundaryOwnerId!);
    const routePrefixOwner = parentOwnerId === "route-host" ? routeHost : owners.get(parentOwnerId);

    if (
      !selectedErrorIdentity ||
      selectedErrorRole.routeNodeId !== selectedErrorIdentity.routeNodeId ||
      selectedErrorRole.moduleId !== selectedErrorIdentity.moduleId ||
      selectedErrorRole.componentId !== selectedErrorIdentity.componentId ||
      selectedErrorRole.parentOutletId !== parentOutletId ||
      !errorOwner ||
      !parentOwner ||
      errorOwner.parent !== parentOwner ||
      !routePrefixOwner ||
      !ownerWithin(errorOwner, routePrefixOwner) ||
      !boundaryOwner ||
      boundaryOwner.parent !== errorOwner
    )
      adoptionFault(
        "The selected terminal error has no actual declared boundary Owner or route prefix",
      );
  }

  if (outlets.size !== expectedOutletCount)
    adoptionFault("The progressive route outlet inventory is incomplete or contains hidden roles");
}

function ownerWithin(owner: Owner, ancestor: Owner): boolean {
  for (let current: Owner | null = owner; current; current = current.parent)
    if (current === ancestor) return true;

  return false;
}

function declarationsFor(
  closure: FilesystemResumeDeclarations,
  shell: Component<{ children: Rendered }>,
  matched: MatchedFilesystemComposition,
  plan: FilesystemResumeBootstrapPlan,
): ReadonlyMap<string, Component<unknown>> {
  const definitions = new Map<string, Component<unknown>>();
  const add = (id: string, definition: Function): void => {
    if (componentIdentity(definition) !== id)
      adoptionFault("A captured declaration has another compiled component identity");

    const existing = definitions.get(id);

    if (existing && existing !== definition)
      adoptionFault("Two runtime declarations claim the same captured component identity");

    definitions.set(id, definition as Component<unknown>);
  };

  add(plan.composition.application.componentId, shell);

  const matchedLayouts = matchedFilesystemLayouts(matched);

  for (const [index, layout] of matchedLayouts.entries())
    add(plan.composition.layouts[index]!.componentId, layout.definition);

  add(plan.composition.page.componentId, matched.page.definition);

  for (const module of [...matched.layouts, matched.page]) {
    if (module.error) add(componentIdentity(module.error), module.error);
    if (module.loading) add(componentIdentity(module.loading), module.loading);
  }

  for (const checked of plan.composition.errors ?? []) {
    const actual = [...matched.layouts, matched.page].find(
      (module) =>
        matchedFilesystemNode(matched, module.node).id === checked.routeNodeId &&
        module.error !== undefined,
    )?.error;
    const paired = closure.definitions.filter(
      (entry) => entry.moduleId === checked.moduleId && entry.componentId === checked.componentId,
    );

    if (paired.length !== 1 || paired[0]!.definition !== actual)
      adoptionFault("A checked +error role has no exact paired original declaration");
  }

  const loadingRole = plan.composition.loading;

  if (loadingRole) {
    const loadingDefinitions = closure.definitions.filter(
      (entry) =>
        entry.moduleId === loadingRole.moduleId && entry.componentId === loadingRole.componentId,
    );

    if (
      loadingDefinitions.length !== 1 ||
      loadingDefinitions[0]!.definition !== matched.page.loading
    )
      adoptionFault(
        "The checked loading role has no exact paired declaration for the selected module",
      );
  }

  for (const entry of closure.definitions) add(entry.componentId, entry.definition);

  for (const input of closure.descriptors) {
    const descriptor =
      typeof input === "function" ? componentResumeDescriptor(input as Component<unknown>) : input;
    const definition = definitions.get(descriptor.componentId);

    // Lexical descriptors can be absent from this response. Decode requires an
    // actual declaration for every represented component's complete input record.
    if (definition && componentResumeDescriptor(definition).resume !== descriptor.resume)
      adoptionFault("A resume continuation conflicts with its compiled declaration");
  }

  return definitions;
}

type ProgressiveFilesystemResumeInput = FilesystemResumeBootstrapInputBase & {
  readonly plan: FilesystemResumeBootstrapPlanV3Base & {
    readonly routePlan: FilesystemResumeRoutePlanV2;
    readonly projection: FilesystemResumeProjectionProgressive;
  };
  readonly carrierText?: never;
};

function isProgressiveFilesystemResumeInput(
  input: FilesystemResumeBootstrapInput,
): input is ProgressiveFilesystemResumeInput {
  return input.plan.routePlan.version === 2;
}

type FilesystemResumeStart =
  | {
      readonly kind: "mounted";
      readonly application: MountedApplication;
      readonly waitForResponse?: () => Promise<void>;
    }
  | {
      readonly kind: "progressive";
      readonly application: MountedApplication;
      readonly waitForResponse: () => Promise<void>;
    }
  | {
      readonly kind: "departed";
      readonly reason: unknown;
      readonly waitForDeparture: () => Promise<void>;
    };

async function bootstrapProgressiveFilesystemResume(
  window: Window,
  input: ProgressiveFilesystemResumeInput,
  deployment: FilesystemResumeDeployment,
  generatedEntry: boolean,
): Promise<FilesystemResumeStart> {
  const mountPath = deployment.mountPath;
  const policy = input.plan.routePlan.progressivePolicy;
  const limits: ProgressiveProtocolLimits = {
    maxBoundaryCount: policy.maxBoundaryCount,
    maxBoundaryBytes: policy.maxBoundaryBytes,
    maxFrameBytes: policy.maxFrameBytes,
    maxQueuedBytes: policy.maxQueuedBytes,
    maxQueuedEvents: policy.maxQueuedEvents,
    maxRegionNodes: policy.maxRegionNodes,
    maxRegionTextBytes: policy.maxRegionTextBytes,
  };
  const observationController = new AbortController();
  const observation = observeProgressiveDocument(
    window.document,
    limits,
    observationController.signal,
  );
  const modules = {
    configuration: () => input.loadConfiguration(),
    shell: () => input.loadShell(),
    routes: async () => bindRouteDataCapability(await input.loadRoutes(), input.plan),
  };
  const reservation = (() => {
    try {
      return reserveNavigation(window, mountPath);
    } catch (error) {
      observationController.abort(error);
      observation.dispose(error);
      throw error;
    }
  })();
  let history: ReturnType<typeof installHistoryTracking> | undefined;
  let runtime: ReturnType<typeof createRuntimeRoot> | undefined;
  let router: ReturnType<typeof createFilesystemRouter> | undefined;
  let stage: PreparedInitialRouteAdoption | undefined;
  let restored: PreparedRouteResumeTree | undefined;
  let matched: MatchedFilesystemComposition | undefined;
  let host: ReturnType<typeof createRouteHost> | undefined;
  let preparedRoute: PreparedRoute | undefined;
  let documentStyles: PreparedStyleGroupLease | undefined;
  let session: ReturnType<typeof createProgressiveProtocolSession> | undefined;
  let routeAbortSignal: AbortSignal | undefined;
  let routeAbortListener: (() => void) | undefined;
  let stylesTransferred = false;
  let shellCommitted = false;
  let shellSettled = false;
  let responseDeparted = false;
  let expectedResponseAbortReasonSet = false;
  let expectedResponseAbortReason: unknown;
  let responseFailureSet = false;
  let responseFailure: unknown;
  let responseFailureCause: unknown;
  const responseFailureDetails = new Set<unknown>();
  let startupTask: Promise<void> | undefined;
  let consumingTask: Promise<void> | undefined;
  let responseAbortTask: Promise<void> | undefined;
  let released = false;
  let disposed = false;
  let applicationDisposal: Promise<void> | undefined;
  let synchronousReporterFailure: unknown;
  let synchronousReporterFailed = false;
  const ownerRetirements: Promise<void>[] = [];
  let synchronousOwnerFailures: unknown[] = [];
  let releaseFailures: unknown[] = [];
  let resolveShell!: () => void;
  let rejectShell!: (reason: unknown) => void;
  const shellReady = new Promise<void>((resolve, reject) => {
    resolveShell = resolve;
    rejectShell = reject;
  });

  void shellReady.catch(() => undefined);

  let closeRoutes: ReturnType<typeof bindApplicationRoutes>;
  const releaseResume = (
    reason: unknown,
    beforeActivation: boolean,
    attempt: (release: () => void) => void,
  ): void => {
    if (routeAbortSignal && routeAbortListener)
      attempt(() => routeAbortSignal!.removeEventListener("abort", routeAbortListener!));

    if (generatedEntry) {
      attempt(() => observation.dispose(reason));
      attempt(() => observationController.abort(reason));
    } else {
      attempt(() => observationController.abort(reason));
      attempt(() => observation.dispose(reason));
    }

    if (beforeActivation && restored) attempt(() => restored!.rollback(reason));
    attempt(() => stage?.rollback(reason));
  };
  const release = (
    reason: unknown,
    beforeActivation: boolean,
    mode: "collect" | "join" | "sync" = "collect",
  ): unknown[] => {
    if (released) return releaseFailures;
    released = true;
    const failures: unknown[] = [];
    const attempt = (run: () => void) => {
      try {
        run();
      } catch (error) {
        failures.push(error);
      }
    };

    if (mode === "sync") {
      synchronousReporterFailed = false;
      synchronousReporterFailure = undefined;
    }

    if (mode !== "collect" && runtime) closeRoutes(reason, failures);

    if (mode === "join" && runtime) {
      try {
        ownerRetirements.push(runtime.owner.dispose(reason));
      } catch (error) {
        failures.push(error);
      }
    } else if (mode === "sync" && runtime) {
      try {
        runtime.owner.disposeSync(reason);
      } catch (error) {
        synchronousReporterFailure = error;
        synchronousReporterFailed = true;
      }

      try {
        ownerRetirements.push(runtime.owner.dispose(reason));
      } catch (error) {
        failures.push(error);
      }
    }

    if (mode === "collect" || !runtime) {
      releaseResume(reason, beforeActivation, attempt);
      attempt(() => reservation.release(reason));

      if (router) attempt(() => router!.dispose(reason));
    }

    if (runtime && mode === "collect") {
      const rootFailures = [...runtime.owner.disposeWithErrors(reason)];

      synchronousOwnerFailures.push(...rootFailures);
      failures.push(...rootFailures);
      ownerRetirements.push(runtime.owner.dispose(reason));
    }

    if (!stylesTransferred) attempt(() => matched?.styles?.release());
    attempt(() => history?.release());
    releaseFailures = failures;

    return failures;
  };
  const isExpectedAbortDuplicateAggregate = (reason: unknown): boolean => {
    if (
      !generatedEntry ||
      !expectedResponseAbortReasonSet ||
      !(reason instanceof AggregateError) ||
      reason.cause !== expectedResponseAbortReason
    )
      return false;

    const errors: unknown = reason.errors;

    return (
      Array.isArray(errors) &&
      errors.length > 0 &&
      errors.every((error) => Object.is(error, expectedResponseAbortReason))
    );
  };
  const recordResponseFailure = (reason: unknown, alreadyReported = false): void => {
    if (routeAbortSignal?.aborted && Object.is(reason, routeAbortSignal.reason)) return;

    if (generatedEntry && expectedResponseAbortReasonSet) {
      if (Object.is(reason, expectedResponseAbortReason)) return;
      if (isExpectedAbortDuplicateAggregate(reason)) return;
    }

    if (responseFailureSet) {
      if (responseFailureDetails.has(reason)) return;
      responseFailureDetails.add(reason);
      responseFailure = new AggregateError(
        [responseFailure, reason],
        "Progressive response reported an additional failure",
        { cause: responseFailureCause },
      );
      return;
    }

    responseFailureSet = true;
    responseFailure = reason;
    responseFailureCause = reason;
    responseFailureDetails.add(reason);
    if (!shellSettled) rejectShell(reason);
    if (!runtime || alreadyReported) return;

    try {
      reportFault(runtime.owner, reason);
    } catch {
      // The failure remains the progressive MountedApplication settlement result.
    }
  };
  const retainResponseAbort = (reason: unknown): Promise<void> | undefined => {
    if (!session || session.complete) return responseAbortTask;

    if (!responseAbortTask) {
      try {
        responseAbortTask = session.abort(reason);
      } catch (error) {
        responseAbortTask = Promise.reject(error);
      }

      void responseAbortTask.catch(() => undefined);
    }

    return responseAbortTask;
  };
  const settleKnownTasks = async (): Promise<void> => {
    const reason = responseFailureSet
      ? responseFailure
      : routeAbortSignal?.aborted
        ? routeAbortSignal.reason
        : undefined;
    const abort = retainResponseAbort(reason);
    const pending = [
      ...(startupTask ? [startupTask] : []),
      ...(consumingTask ? [consumingTask] : []),
      ...(abort ? [abort] : []),
      ...(runtime ? [runtime.context.scheduler.settled()] : []),
    ];
    const results = await Promise.allSettled(pending);

    for (const result of results)
      if (result.status === "rejected") recordResponseFailure(result.reason, true);
  };
  const joinResponseFailure = async (): Promise<never> => {
    await settleKnownTasks();
    throw responseFailure;
  };
  const settleDepartedResponse = async (): Promise<void> => {
    await settleKnownTasks();
    if (responseFailureSet) throw responseFailure;
  };
  const isRouteDeparture = (reason: unknown): boolean =>
    responseDeparted &&
    routeAbortSignal?.aborted === true &&
    Object.is(reason, routeAbortSignal.reason);
  const routeCancellationReason = (message: string): unknown =>
    routeAbortSignal?.aborted
      ? routeAbortSignal.reason
      : new RenderFault("route-adoption-cancelled", message);
  const settled = async (): Promise<void> => {
    if (responseFailureSet) return joinResponseFailure();
    if (responseDeparted || disposed) return settleDepartedResponse();

    if (startupTask) {
      try {
        await startupTask;
      } catch (error) {
        if (responseFailureSet) return joinResponseFailure();
        if (responseDeparted || disposed) return settleDepartedResponse();
        recordResponseFailure(error);
        return joinResponseFailure();
      }
    }

    if (responseFailureSet) return joinResponseFailure();

    try {
      await runtime!.context.scheduler.settled();
    } catch (error) {
      if (responseFailureSet) {
        recordResponseFailure(error, true);
        return joinResponseFailure();
      }

      if (responseDeparted || disposed) {
        recordResponseFailure(error, true);
        return settleDepartedResponse();
      }

      throw error;
    }

    if (responseFailureSet) return joinResponseFailure();
    if (responseDeparted || disposed) return settleDepartedResponse();
  };
  const beginApplicationDisposal = (
    reason: unknown,
    mode: "join" | "sync",
  ): { readonly first: boolean; readonly promise: Promise<void> } => {
    if (applicationDisposal) return { first: false, promise: applicationDisposal };

    let resolve!: () => void;
    let reject!: (error: unknown) => void;

    applicationDisposal = new Promise<void>((accept, fail) => {
      resolve = accept;
      reject = fail;
    });
    if (runtime) registerOwnerDisposalPromiseAlias(runtime.owner, applicationDisposal);
    if (mode === "sync") void applicationDisposal.catch(() => undefined);

    disposed = true;
    const failures = release(reason, false, mode);
    const abort = retainResponseAbort(reason);

    if (abort) void abort.catch((error) => recordResponseFailure(error, true));

    void finishOwnerDisposal(
      ownerRetirements,
      synchronousOwnerFailures,
      failures,
      "Progressive filesystem application disposal failed",
    ).then(resolve, reject);

    return { first: true, promise: applicationDisposal };
  };
  const mountedApplication = (): MountedApplication => {
    return {
      dispose: (reason) => beginApplicationDisposal(reason, "join").promise,
      disposeSync(reason) {
        const result = beginApplicationDisposal(reason, "sync");

        if (!result.first) return;

        const failures = [...releaseFailures];

        if (synchronousReporterFailed) failures.unshift(synchronousReporterFailure);

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(
            failures,
            "Progressive filesystem application synchronous disposal failed",
          );
      },
      settled,
    };
  };
  let responseEnd: Promise<void> | undefined;
  const waitForResponse = (): Promise<void> => {
    if (responseEnd) return responseEnd;
    responseEnd = consumingTask!.then(
      async () => {
        if (responseFailureSet) return joinResponseFailure();
        if (responseDeparted || disposed) return settleDepartedResponse();
      },
      async (error: unknown) => {
        if (isRouteDeparture(error)) return settleDepartedResponse();
        recordResponseFailure(error, true);
        return joinResponseFailure();
      },
    );
    void responseEnd.catch(() => undefined);
    return responseEnd;
  };
  let departureEnd: Promise<void> | undefined;
  const waitForDeparture = (): Promise<void> => {
    if (departureEnd) return departureEnd;
    departureEnd = settleKnownTasks().then(() => {
      if (responseFailureSet) throw responseFailure;
    });
    void departureEnd.catch(() => undefined);
    return departureEnd;
  };
  let expectedAbortEnd: Promise<void> | undefined;
  const waitForExpectedResponseAbort = (): Promise<void> => {
    if (expectedAbortEnd) return expectedAbortEnd;
    expectedAbortEnd = (async () => {
      try {
        await settleKnownTasks();
      } catch (error) {
        recordResponseFailure(error, true);
      }

      if (responseFailureSet) throw responseFailure;
    })();
    void expectedAbortEnd.catch(() => undefined);
    return expectedAbortEnd;
  };
  const collectGeneratedCleanupFailures = async (
    reason: unknown,
    immediateFailures: readonly unknown[],
  ): Promise<unknown[]> => {
    try {
      await settleKnownTasks();
    } catch (error) {
      recordResponseFailure(error, true);
    }

    const failures: unknown[] = [];
    const add = (failure: unknown): void => {
      if (failures.some((known) => Object.is(known, failure))) return;
      failures.push(failure);
    };

    failures.push(...immediateFailures);
    for (const failure of responseFailureDetails) if (!Object.is(failure, reason)) add(failure);
    return failures;
  };
  const throwGeneratedPreShellFailure = async (
    reason: unknown,
    immediateFailures: readonly unknown[],
  ): Promise<never> => {
    const failures = await collectGeneratedCleanupFailures(reason, immediateFailures);

    if (failures.length)
      throw new AggregateError(
        [reason, ...failures],
        "Progressive filesystem startup and cleanup failed",
        {
          cause: reason,
        },
      );

    throw reason;
  };

  try {
    history = installHistoryTracking(window, { deferInitialWrite: true });
    reservation.setHistoryTracker(history);

    const configuration = resolveAppConfiguration(await modules.configuration());
    const [shell, table] = await Promise.all([modules.shell(), modules.routes()]);

    runtime = createRuntimeRoot(window.document);
    installRootGeneratedAssets(runtime.owner, deployment.generatedAssets);
    installRootProjectPolicy(
      runtime.owner,
      shell as Component<unknown>,
      projectPolicyForDefinition(shell, input.channelDefaults),
    );
    await bootstrapDataBindingRoot(
      runtime.owner,
      configuration.dataBinding,
      "async",
      configuration.staticCache,
    );

    host = createRouteHost(runtime, window.document, { adoption: true });
    const styleBinding = internalStyleBindingFor(shell);

    router = createFilesystemRouter(
      window,
      runtime,
      host,
      table,
      configuration,
      styleBinding?.runtime,
      mountPath,
      { adoption: true },
    );
    reservation.attachRouter(
      router,
      { settled: () => runtime!.context.scheduler.settled() },
      runtime.owner,
    );

    stage = await router.prepareInitialAdoption(new URL(window.location.href));

    if (!stage)
      throw new RenderFault(
        "route-adoption-cancelled",
        "Initial progressive adoption was cancelled before matching",
      );

    matched = await filesystemCompositionForResume(stage.candidate, stage.inputs.signal);
    validateMatch(input.plan, matched);
    await input.loadStyles();

    const closure = await input.loadDescriptors();
    const definitions = declarationsFor(closure, shell, matched, input.plan);
    const request: RouteResumeCarrierV1["request"] = {
      href: window.location.href,
      mountPath,
      routeId: matched.routeId,
      params: stage.inputs.params,
      querySearch: window.location.search,
    };

    if (request.routeId !== input.plan.routePlan.routeId)
      adoptionFault("The current request does not match the selected progressive route");

    if (styleBinding) {
      documentStyles = styleBinding.documentCompositionId
        ? await styleBinding.runtime.prepareInstalledHead(
            styleBinding.documentCompositionId,
            window.document.head,
            stage.inputs.signal,
          )
        : await styleBinding.runtime.preloadEntry(styleBinding.entryId, window.document.head);
      const lease = documentStyles;

      runtime.owner.onRelease(() => lease.release());
    }

    let owners: ReadonlyMap<string, Owner> = new Map();
    const routeModules = [...matched.layouts, matched.page];
    const restoreFilesystemBoundary = (
      claim: AsyncBoundaryClaimV1,
      routeNode: RouteResumeGraphRootV1["routeNodes"][number],
      instances: ReadonlyMap<string, ComponentInstance>,
      mappings: import("./components.ts").RouteMappedInputsRestoreContext,
      mappingId: string,
    ): boolean => {
      const entry = routeModules.find((candidate) => {
        const actual = matched!.chain.find((node) => node === candidate.node);

        return actual?.id === routeNode.routeNodeId;
      });

      if (!entry) return false;
      const expectedRole = entry === matched!.page ? "page" : "layout";

      if (
        routeNode.role !== expectedRole ||
        componentIdentity(entry.definition) !== routeNode.componentId
      )
        adoptionFault("A progressive filesystem boundary belongs to another matched route role");

      return host!.restoreFilesystemAsyncBoundary(entry, claim, instances, mappings, mappingId);
    };
    const restoreFilesystemErrorBoundary = (
      claim: ErrorBoundaryClaimV1,
      routeNode: RouteResumeGraphRootV1["routeNodes"][number],
    ): boolean => {
      const actualMatch = matched;

      if (!actualMatch) adoptionFault("The restored error boundary has no actual filesystem match");

      const checked = input.plan.composition.errors?.find(
        (role) => role.routeNodeId === routeNode.routeNodeId,
      );
      const errorEntry = routeModules.find(
        (candidate) =>
          matchedFilesystemNode(actualMatch, candidate.node).id === routeNode.routeNodeId &&
          candidate.error !== undefined,
      );

      if (!checked || !errorEntry?.error) return false;
      const paired = closure.definitions.filter(
        (entry) => entry.moduleId === checked.moduleId && entry.componentId === checked.componentId,
      );

      if (paired.length !== 1 || paired[0]!.definition !== errorEntry.error)
        adoptionFault("A restored +error boundary differs from its checked original declaration");

      if (routeNode.role === "error") {
        if (
          routeNode.moduleId !== checked.moduleId ||
          routeNode.componentId !== checked.componentId ||
          routeNode.contentOwnerId !== undefined ||
          routeNode.errorBoundaryOwnerId !== claim.descriptor.ownerId
        )
          adoptionFault(
            "A selected error role differs from its checked declaration or boundary Owner",
          );
      } else {
        const structuralEntry =
          routeNode.role === "page"
            ? actualMatch.page
            : routeNode.role === "layout"
              ? actualMatch.layouts.find((candidate) => {
                  const node = matchedFilesystemNode(actualMatch, candidate.node);

                  return node.id === routeNode.routeNodeId && Boolean(node.files.layout);
                })
              : undefined;

        if (
          !structuralEntry ||
          componentIdentity(structuralEntry.definition) !== routeNode.componentId ||
          routeNode.errorBoundaryOwnerId !== claim.descriptor.ownerId
        )
          adoptionFault(
            "A progressive filesystem error boundary belongs to another matched route role",
          );
      }

      return host!.restoreFilesystemErrorBoundary(errorEntry, claim);
    };

    session = createProgressiveProtocolSession({
      responseIdentity: deployment.responseIdentity,
      buildIdentity: input.plan.buildIdentity,
      renderIdentity: input.plan.renderIdentity,
      closureBindings: deployment.closureBindings,
      request,
      limits,
      hooks: {
        async prepareShell(frame: ProgressiveShellFrameV2): Promise<ProgressivePreparedAdmission> {
          if (!runtime || !router || !stage || !matched || !host)
            adoptionFault("The progressive shell arrived before route authorities were prepared");

          if (stage.inputs.signal.aborted || responseDeparted)
            throw routeCancellationReason("The initial route was replaced");

          if (frame.version !== 2)
            closureEvidenceFault(
              "The progressive shell does not use its selected closure-bound version",
            );

          if (!sameClosedClosureBindings(frame.closureBindings, deployment.closureBindings))
            closureEvidenceFault(
              "The progressive shell does not carry the selected deployment closure bindings",
            );

          if (
            frame.responseIdentity !== deployment.responseIdentity ||
            frame.buildIdentity !== input.plan.buildIdentity ||
            frame.renderIdentity !== input.plan.renderIdentity ||
            frame.request.href !== request.href ||
            frame.request.mountPath !== request.mountPath ||
            frame.request.routeId !== request.routeId ||
            frame.request.querySearch !== request.querySearch ||
            !sameParams(frame.request.params, request.params)
          )
            adoptionFault(
              "The progressive shell does not match the selected deployment and route transaction",
            );

          restored = await prepareProgressiveRouteResumeTree(
            window.document.documentElement,
            frame,
            {
              responseIdentity: deployment.responseIdentity,
              buildIdentity: input.plan.buildIdentity,
              renderIdentity: input.plan.renderIdentity,
              request,
              root: runtime,
              signal: stage.inputs.signal,
              prepareRequiredResumeSources,
              definitions,
              descriptors: closure.descriptors,
              existingOwners: [host.owner],
              query: {
                routeNodeId: matched.routeId,
                ownerId: progressiveRouteQueryOwner(frame),
                read: stage.inputs.queryParams,
              },
              onOwners(current) {
                owners = current;
                stage!.retainOwners([...current.values()]);
              },
              validateComposition(graph, visibility) {
                validateProgressiveComposition(graph, input.plan, owners, visibility);
              },
              restoreFilesystemBoundary,
              restoreFilesystemErrorBoundary,
            },
          );

          if (!restored.progressive)
            adoptionFault("The progressive shell has no persistent route continuation state");

          preparedRoute = host.adoptInitial(
            {
              layouts: matchedFilesystemLayouts(matched),
              errorModules: [
                ...matched.layouts.filter((module) => module.error !== undefined),
                ...(matched.page.error ? [matched.page] : []),
              ],
              checkedErrors: input.plan.composition.errors ?? [],
              page: matched.page,
              inputs: stage.inputs,
              ...(matched.styles ? { styles: matched.styles } : {}),
            },
            restored,
          );
          await preparedRoute.prepareInstall?.(stage.inputs.signal);

          if (stage.inputs.signal.aborted || responseDeparted || !preparedRoute)
            throw routeCancellationReason("The initial route was replaced");

          stylesTransferred = true;
          closeRoutes = bindApplicationRoutes(
            runtime!.owner,
            reservation,
            router!,
            () => history?.release(),
            (reason, attempt) => {
              if (!shellCommitted || (released && !applicationDisposal)) return;

              disposed = true;
              releaseResume(reason, false, attempt);
            },
          );

          const publication = restored.publication;
          const observationCohort = restored.claim.observationCohort;
          const needsNative =
            publication?.requiredTransfer !== undefined ||
            Boolean(publication?.mappedStateWrites.length);
          let nativePlan:
            | Awaited<ReturnType<typeof prepareRequiredRouteResumeAdoption>>
            | undefined;
          let nativeSeal:
            | Awaited<ReturnType<typeof prepareRequiredRouteResumeAdoption>>["seal"]
            | undefined;
          let publishNativeLocal: () => void = () => {};
          let recheckNative: () => void = () => {};
          let activateNative: () => void = () => {};
          const publishLogical = publication ? publication.publish : () => {};

          return {
            admission: "live",
            boundaries: frame.boundaries,
            boundaryHosts: frame.boundaryHosts,
            errorBoundaries: frame.errorBoundaries,
            asyncBoundaries: [...restored.progressive.asyncBoundaries.values()].map(
              (entry) => entry.record,
            ),
            requiresNative: needsNative,
            ...(needsNative
              ? {
                  seal() {
                    return nativeSeal!();
                  },
                }
              : {}),
            async preparePublication(assertResponseActive: () => void) {
              if (shellCommitted || !preparedRoute || !stage || !restored || !runtime)
                adoptionFault("The progressive shell lost its pending publication candidate");

              if (stage.inputs.signal.aborted || responseDeparted)
                throw routeCancellationReason("The initial route was replaced");

              assertResponseActive();

              if (needsNative)
                nativePlan = await prepareRequiredRouteResumeAdoption(
                  runtime.owner,
                  publication!.requiredTransfer,
                  restored.claim.owners,
                  publication!.decode,
                  publication!.mappedStateWrites,
                  publication!.mappings,
                  observationCohort,
                );

              nativeSeal = nativePlan ? nativePlan.seal.bind(nativePlan) : undefined;
              publishNativeLocal = nativePlan ? nativePlan.publishLocal.bind(nativePlan) : () => {};
              recheckNative = nativePlan ? nativePlan.recheck.bind(nativePlan) : () => {};
              activateNative = nativePlan ? nativePlan.activate.bind(nativePlan) : () => {};
            },
            recheck() {
              if (shellCommitted || !stage || stage.inputs.signal.aborted || responseDeparted)
                throw routeCancellationReason("The initial route was replaced");

              publication?.recheck();
              recheckNative();
            },
            publish() {
              publishNativeLocal();
              publishLogical();
              shellCommitted = true;
            },
            async activate(assertResponseActive: () => void) {
              activateNative();

              if (!shellCommitted || !preparedRoute || !stage || !restored || !router || !runtime)
                adoptionFault(
                  "The progressive shell admission was already resolved or lost its route candidate",
                );

              if (stage.inputs.signal.aborted || responseDeparted)
                throw routeCancellationReason("The initial route was replaced");

              assertResponseActive();
              documentStyles?.activate(runtime.owner);
              const outcome = stage.activate(preparedRoute);

              restored.activate();
              const initialNavigation = reservation.beginInitialNavigation(
                Promise.resolve(outcome),
              );

              startupTask = initialNavigation;
              void initialNavigation.catch((error: unknown) => {
                recordResponseFailure(error);
                observationController.abort(error);
                observation.dispose(error);
                const abort = retainResponseAbort(responseFailureSet ? responseFailure : error);

                if (abort)
                  void abort.catch((cleanupFailure) => recordResponseFailure(cleanupFailure, true));
              });
              router.installHistoryNavigation(mountPath);
              reservation.historyAdapterInstalled();
              router.listenToLinks(mountPath);
              await initialNavigation;
              assertResponseActive();
              shellSettled = true;
              resolveShell();
            },
            rollback(reason) {
              if (shellCommitted) return;
              const failures: unknown[] = [];

              try {
                nativePlan?.discard();
              } catch (error) {
                failures.push(error);
              }

              try {
                restored?.rollback(reason);
              } catch (error) {
                failures.push(error);
              }

              if (failures.length)
                throw new AggregateError(failures, "Pending shell cleanup failed", {
                  cause: reason,
                });
            },
          };
        },
        async prepareBoundary(
          frame: ProgressiveBoundaryTerminalFrameV1,
          region?: DocumentFragment,
        ): Promise<ProgressivePreparedAdmission> {
          if (!restored?.progressive || !preparedRoute || !host)
            adoptionFault("A progressive terminal arrived before its shell route was installed");

          if (stage?.inputs.signal.aborted || responseDeparted)
            throw routeCancellationReason("The initial route was replaced");

          const boundary: PreparedProgressiveRouteBoundary =
            await restored.progressive.prepareBoundaryWithSourceGate(frame, region);
          const observationCohort = boundary.observationCohort;
          const needsNative =
            boundary.admission === "live" &&
            (boundary.requiredTransfer !== undefined || boundary.mappedStateWrites.length > 0);
          let nativePlan:
            | Awaited<ReturnType<typeof prepareRequiredRouteResumeAdoption>>
            | undefined;
          let nativeSeal:
            | Awaited<ReturnType<typeof prepareRequiredRouteResumeAdoption>>["seal"]
            | undefined;
          let publishNativeLocal: () => void = () => {};
          let recheckNative: () => void = () => {};
          let activateNative: () => void = () => {};
          const prepareLogical = boundary.preparePublication;
          const recheckLogical = boundary.recheck;
          const publishLogical = boundary.publish;
          let committed = false;

          return {
            admission: boundary.admission,
            boundaries: boundary.boundaries,
            asyncBoundaries: boundary.asyncBoundaries,
            ...(boundary.boundaryHosts ? { boundaryHosts: boundary.boundaryHosts } : {}),
            ...(boundary.errorBoundaries ? { errorBoundaries: boundary.errorBoundaries } : {}),
            requiresNative: needsNative,
            ...(needsNative
              ? {
                  seal() {
                    return nativeSeal!();
                  },
                }
              : {}),
            async preparePublication(assertResponseActive: () => void) {
              if (stage?.inputs.signal.aborted || responseDeparted)
                throw routeCancellationReason("The initial route was replaced");

              assertResponseActive();
              prepareLogical();

              if (needsNative)
                nativePlan = await prepareRequiredRouteResumeAdoption(
                  runtime!.owner,
                  boundary.requiredTransfer,
                  boundary.owners,
                  boundary.decodeRequiredTransfer,
                  boundary.mappedStateWrites,
                  boundary.mappings,
                  observationCohort,
                );

              nativeSeal = nativePlan ? nativePlan.seal.bind(nativePlan) : undefined;
              publishNativeLocal = nativePlan ? nativePlan.publishLocal.bind(nativePlan) : () => {};
              recheckNative = nativePlan ? nativePlan.recheck.bind(nativePlan) : () => {};
              activateNative = nativePlan ? nativePlan.activate.bind(nativePlan) : () => {};
            },
            recheck() {
              if (stage?.inputs.signal.aborted || responseDeparted)
                throw routeCancellationReason("The initial route was replaced");

              recheckLogical();
              recheckNative();
            },
            publish() {
              publishNativeLocal();
              publishLogical();
              committed = true;
            },
            async activate(assertResponseActive: () => void) {
              activateNative();

              if (boundary.admission === "wire-only") {
                boundary.activate();
                return;
              }

              if (boundary.admission !== "live")
                adoptionFault("A progressive terminal has no explicit route admission state");

              if (stage?.inputs.signal.aborted || responseDeparted)
                throw routeCancellationReason("The initial route was replaced");

              assertResponseActive();

              if (frame.outcome === "cancelled" || frame.outcome === "client-deferred") {
                const result = await host!.publishProgressiveBoundary(
                  preparedRoute!,
                  boundary,
                  assertResponseActive,
                );

                assertResponseActive();
                restored!.progressive!.captureInitialSelections();

                if (result?.report?.kind === "root") {
                  recordResponseFailure(result.report.failure, true);
                  observationController.abort(result.report.failure);
                  observation.dispose(result.report.failure);
                }

                if (result?.cleanupFaults.length)
                  throw new AggregateError(
                    result.cleanupFaults,
                    "Progressive boundary cleanup failed",
                  );

                return;
              }

              const result = await host!.publishProgressiveBoundary(
                preparedRoute!,
                boundary,
                assertResponseActive,
              );

              assertResponseActive();
              restored!.progressive!.captureInitialSelections();

              if (result?.report?.kind === "root") {
                recordResponseFailure(result.report.failure, true);
                observationController.abort(result.report.failure);
                observation.dispose(result.report.failure);
              }

              if (result?.cleanupFaults.length)
                throw new AggregateError(
                  result.cleanupFaults,
                  "Progressive boundary cleanup failed",
                );
            },
            rollback(reason) {
              if (committed) return;
              const failures: unknown[] = [];

              try {
                nativePlan?.discard();
              } catch (error) {
                failures.push(error);
              }

              try {
                boundary.rollback(reason);
              } catch (error) {
                failures.push(error);
              }

              if (failures.length)
                throw new AggregateError(failures, "Pending boundary cleanup failed", {
                  cause: reason,
                });
            },
          };
        },
        isDescendant(parent, child) {
          return Boolean(restored?.progressive?.isDescendant(parent, child));
        },
        isErrorViewDescendant(viewOwnerId, child) {
          return Boolean(restored?.progressive?.isErrorViewDescendant(viewOwnerId, child));
        },
        allowsClientDeferred(boundary) {
          return restored?.progressive?.allowsClientDeferred(boundary) ?? false;
        },
        graphObjectCount() {
          return restored?.progressive?.graphObjectCount() ?? 0;
        },
        finish() {
          if (!restored?.progressive)
            adoptionFault("The progressive completion marker has no active route graph");

          if (stage?.inputs.signal.aborted || responseDeparted)
            throw routeCancellationReason("The initial route was replaced");

          restored.progressive.finish();
        },
        async abort(reason) {
          if (generatedEntry) {
            observation.dispose(reason);
            observationController.abort(reason);
          } else {
            observationController.abort(reason);
            observation.dispose(reason);
          }

          if (responseDeparted || released || disposed) return;

          if (shellCommitted) {
            recordResponseFailure(reason);
            return;
          }

          const failures = release(reason, !shellCommitted);

          if (failures.length)
            throw new AggregateError(failures, "Progressive route response cleanup failed");
        },
      },
    });

    routeAbortSignal = stage.inputs.signal;
    routeAbortListener = () => {
      const signal = routeAbortSignal;

      if (!signal?.aborted) return;
      const reason = signal.reason;

      responseDeparted = true;
      observation.dispose(reason);
      observationController.abort(reason);
      if (!shellSettled) rejectShell(reason);
      const abort = retainResponseAbort(reason);

      if (abort) void abort.catch((error) => recordResponseFailure(error, true));
    };

    if (routeAbortSignal.aborted) routeAbortListener();
    else routeAbortSignal.addEventListener("abort", routeAbortListener, { once: true });

    consumingTask = observation.consume(session);
    void consumingTask.catch((error: unknown) => {
      if (!shellSettled) {
        if (shellCommitted) recordResponseFailure(error, true);
        rejectShell(error);
      } else recordResponseFailure(error, true);
    });
    await shellReady;
    return { kind: "progressive", application: mountedApplication(), waitForResponse };
  } catch (error) {
    if (shellCommitted) {
      recordResponseFailure(error);
      if (!shellSettled) rejectShell(responseFailureSet ? responseFailure : error);
      const abort = retainResponseAbort(responseFailureSet ? responseFailure : error);

      if (abort) void abort.catch((cleanupFailure) => recordResponseFailure(cleanupFailure, true));
      return { kind: "progressive", application: mountedApplication(), waitForResponse };
    }

    const clientRemount =
      input.plan.mismatchAction === "client-remount" &&
      error instanceof RenderFault &&
      error.kind !== "resume-closure-evidence" &&
      error.kind.startsWith("resume-");

    if (generatedEntry && clientRemount) {
      expectedResponseAbortReasonSet = true;
      expectedResponseAbortReason = error;
    }

    disposed = true;

    if (!shellSettled) {
      shellSettled = true;
      rejectShell(error);
    }

    retainResponseAbort(error);
    const failures = release(error, !shellCommitted);

    if (isRouteDeparture(error)) {
      if (!generatedEntry && failures.length)
        throw new AggregateError(
          [error, ...failures],
          "Progressive filesystem adoption and cleanup failed",
        );

      if (generatedEntry) {
        const cleanupFailures = await collectGeneratedCleanupFailures(error, failures);

        if (cleanupFailures.length)
          throw new AggregateError(
            [error, ...cleanupFailures],
            "Progressive filesystem adoption and cleanup failed",
            { cause: error },
          );
      }

      return { kind: "departed", reason: error, waitForDeparture };
    }

    if (!generatedEntry && failures.length)
      throw new AggregateError(
        [error, ...failures],
        "Progressive filesystem adoption and cleanup failed",
      );

    if (generatedEntry && failures.length) return throwGeneratedPreShellFailure(error, failures);

    if (clientRemount) {
      if (!generatedEntry) {
        return {
          kind: "mounted",
          application: await bootstrapApplication(window, modules, {
            mountPath,
            channelDefaults: input.channelDefaults,
            generatedAssets: deployment.generatedAssets,
          }),
        };
      }

      try {
        const application = await bootstrapApplication(window, modules, {
          mountPath,
          channelDefaults: input.channelDefaults,
          generatedAssets: deployment.generatedAssets,
        });

        return { kind: "mounted", application, waitForResponse: waitForExpectedResponseAbort };
      } catch (error) {
        try {
          await waitForExpectedResponseAbort();
        } catch {
          const failures = [
            error,
            ...[...responseFailureDetails].filter((failure) => !Object.is(failure, error)),
          ];

          if (failures.length > 1)
            throw new AggregateError(
              failures,
              "Filesystem client remount and response cleanup failed",
              {
                cause: error,
              },
            );
        }

        throw error;
      }
    }

    if (generatedEntry) return throwGeneratedPreShellFailure(error, []);
    throw error;
  }
}

async function startFilesystemResume(
  window: Window,
  input: FilesystemResumeBootstrapInput,
  generatedEntry: boolean,
): Promise<FilesystemResumeStart> {
  validatePlan(input.plan);

  if (isProgressiveFilesystemResumeInput(input)) {
    const deployment = selectedDeployment(window, input);

    return bootstrapProgressiveFilesystemResume(window, input, deployment, generatedEntry);
  }

  if (!Number.isSafeInteger(input.maxBoundaryCount) || input.maxBoundaryCount < 1)
    adoptionFault("The complete resume entry has no valid captured async-boundary limit");

  const deployment = selectedDeployment(window, input);

  const mountPath = deployment.mountPath;
  const modules = {
    configuration: () => input.loadConfiguration(),
    shell: () => input.loadShell(),
    routes: async () => bindRouteDataCapability(await input.loadRoutes(), input.plan),
  };
  let carrier: RouteResumeCarrierV3 | StaticRouteResumeCaptureV1;
  let staticDocument: ReturnType<typeof captureStaticDocument> | undefined;
  let staticData: ReturnType<typeof captureStaticCacheRoot> | undefined;
  const staticBindings = input.plan.staticBindings;
  const staticBinding = staticBindings?.[0];
  const staticPlanText = staticBinding ? JSON.stringify(input.plan) : undefined;
  const assertStaticCurrent = (): void => {
    staticDocument?.recheck();
    staticData?.recheck();

    if (staticBinding && (!staticPlanText || JSON.stringify(input.plan) !== staticPlanText))
      adoptionFault("The selected static resume plan is no longer current");
  };

  try {
    const expected = {
      ...input.plan,
      maxBoundaryCount: input.maxBoundaryCount,
      closureBindings: deployment.closureBindings,
    };

    if (staticBinding) {
      staticDocument = captureStaticDocument(window, input.carrierText);
      const captured = preflightStaticRouteResumeCarrier(input.carrierText, {
        ...expected,
        binding: staticBinding,
      });

      carrier = captured.route;

      if (
        captured.binding.mountPath !== mountPath ||
        captured.binding.routeId !== input.plan.routePlan.routeId ||
        carrier.responseIdentity !== deployment.responseIdentity
      )
        adoptionFault("The static variant does not match its delivered document");

      assertStaticCurrent();
    } else {
      const dynamicCarrier = preflightRouteResumeCarrier(input.carrierText, expected);

      carrier = dynamicCarrier;

      if (
        dynamicCarrier.version !== 3 ||
        !sameClosedClosureBindings(dynamicCarrier.closureBindings, deployment.closureBindings)
      )
        closureEvidenceFault(
          "The complete carrier does not carry the selected deployment closure bindings",
        );

      if (
        dynamicCarrier.responseIdentity !== deployment.responseIdentity ||
        dynamicCarrier.request.href !== window.location.href ||
        dynamicCarrier.request.mountPath !== mountPath ||
        dynamicCarrier.request.routeId !== input.plan.routePlan.routeId ||
        dynamicCarrier.request.querySearch !== window.location.search
      )
        adoptionFault(
          "The server request does not match the executing managed entry and current document",
        );
    }
  } catch (error) {
    if (
      input.plan.mismatchAction === "client-remount" &&
      !(error instanceof RenderFault && error.kind === "resume-closure-evidence")
    )
      return {
        kind: "mounted",
        application: await bootstrapApplication(window, modules, {
          mountPath,
          channelDefaults: input.channelDefaults,
          generatedAssets: deployment.generatedAssets,
        }),
      };

    throw error;
  }

  const reservation = reserveNavigation(window, mountPath);
  let history: ReturnType<typeof installHistoryTracking> | undefined;
  let runtime: ReturnType<typeof createRuntimeRoot> | undefined;
  let router: ReturnType<typeof createFilesystemRouter> | undefined;
  let stage: PreparedInitialRouteAdoption | undefined;
  let restored: PreparedRouteResumeTree | undefined;
  let logicalPublished = false;
  let nativePlan: Awaited<ReturnType<typeof prepareRequiredRouteResumeAdoption>> | undefined;
  let matched: MatchedFilesystemComposition | undefined;
  let stylesTransferred = false;
  let released = false;
  let applicationDisposal: Promise<void> | undefined;
  let synchronousReporterFailure: unknown;
  let synchronousReporterFailed = false;
  const ownerRetirements: Promise<void>[] = [];
  let synchronousOwnerFailures: unknown[] = [];
  let releaseFailures: unknown[] = [];
  let closeRoutes: ReturnType<typeof bindApplicationRoutes>;
  const releaseResume = (
    reason: unknown,
    beforeActivation: boolean,
    attempt: (release: () => void) => void,
  ): void => {
    if (beforeActivation && restored) attempt(() => restored!.rollback(reason));

    attempt(() => stage?.rollback(reason));
  };
  const release = (
    reason: unknown,
    beforeActivation: boolean,
    mode: "collect" | "join" | "sync" = "collect",
  ): unknown[] => {
    if (released) return releaseFailures;

    released = true;
    const failures: unknown[] = [];
    const attempt = (run: () => void) => {
      try {
        run();
      } catch (error) {
        failures.push(error);
      }
    };

    if (mode === "sync") {
      synchronousReporterFailed = false;
      synchronousReporterFailure = undefined;
    }

    if (mode !== "collect" && runtime) closeRoutes(reason, failures);

    if (mode === "join" && runtime) {
      try {
        ownerRetirements.push(runtime.owner.dispose(reason));
      } catch (error) {
        failures.push(error);
      }
    } else if (mode === "sync" && runtime) {
      try {
        runtime.owner.disposeSync(reason);
      } catch (error) {
        synchronousReporterFailure = error;
        synchronousReporterFailed = true;
      }

      try {
        ownerRetirements.push(runtime.owner.dispose(reason));
      } catch (error) {
        failures.push(error);
      }
    }

    if (mode === "collect" || !runtime) {
      releaseResume(reason, beforeActivation, attempt);
      attempt(() => reservation.release(reason));

      if (router) attempt(() => router!.dispose(reason));
    }

    if (runtime && mode === "collect") {
      const rootFailures = [...runtime.owner.disposeWithErrors(reason)];

      synchronousOwnerFailures.push(...rootFailures);
      failures.push(...rootFailures);
      ownerRetirements.push(runtime.owner.dispose(reason));
    }

    if (!stylesTransferred) attempt(() => matched?.styles?.release());

    attempt(() => history?.release());

    releaseFailures = failures;

    return failures;
  };

  try {
    history = installHistoryTracking(window, { deferInitialWrite: true });

    reservation.setHistoryTracker(history);

    const configuration = resolveAppConfiguration(await modules.configuration());

    assertStaticCurrent();
    const [shell, table] = await Promise.all([modules.shell(), modules.routes()]);

    assertStaticCurrent();
    runtime = createRuntimeRoot(window.document);
    installRootGeneratedAssets(runtime.owner, deployment.generatedAssets);

    installRootProjectPolicy(
      runtime.owner,
      shell as Component<unknown>,
      projectPolicyForDefinition(shell, input.channelDefaults),
    );

    await bootstrapDataBindingRoot(
      runtime.owner,
      configuration.dataBinding,
      "async",
      configuration.staticCache,
    );
    assertStaticCurrent();

    if (staticBinding) {
      if (staticBinding.data === "associated" && staticBinding.scope === null)
        adoptionFault("A static Data binding has no selected scope");

      staticData = captureStaticCacheRoot(
        runtime.owner,
        staticBinding.data === "associated" && staticBinding.scope !== null
          ? { kind: "associated", scope: staticBinding.scope }
          : { kind: "none" },
      );
      assertStaticCurrent();
    }

    const host = createRouteHost(runtime, window.document, { adoption: true });
    const styleBinding = internalStyleBindingFor(shell);

    router = createFilesystemRouter(
      window,
      runtime,
      host,
      table,
      configuration,
      styleBinding?.runtime,
      mountPath,
      { adoption: true },
    );

    reservation.attachRouter(
      router,
      { settled: () => runtime!.context.scheduler.settled() },
      runtime.owner,
    );

    stage = await router.prepareInitialAdoption(new URL(window.location.href));
    assertStaticCurrent();

    if (!stage)
      throw new RenderFault(
        "route-adoption-cancelled",
        "Initial adoption was cancelled before matching",
      );

    matched = await filesystemCompositionForResume(stage.candidate, stage.inputs.signal);
    assertStaticCurrent();

    validateMatch(input.plan, matched, carrier.version === 3);
    const matchedComposition = matched;

    if (!sameParams(carrier.request.params, stage.inputs.params))
      adoptionFault("The server params do not match the actual filesystem route");

    await input.loadStyles();
    assertStaticCurrent();

    const closure = await input.loadDescriptors();

    assertStaticCurrent();
    const definitions = declarationsFor(closure, shell, matched, input.plan);
    const routeModules = [...matched.layouts, matched.page];
    const restoreFilesystemBoundary = (
      claim: AsyncBoundaryClaimV1,
      routeNode: RouteResumeGraphRootV1["routeNodes"][number],
      instances: ReadonlyMap<string, ComponentInstance>,
      mappings: RouteMappedInputsRestoreContext,
      mappingId: string,
    ): boolean => {
      const entry = routeModules.find((candidate) => {
        const actual = matched!.chain.find((node) => node === candidate.node);

        return actual?.id === routeNode.routeNodeId;
      });

      if (!entry) return false;
      const expectedRole = entry === matched!.page ? "page" : "layout";

      if (
        routeNode.role !== expectedRole ||
        componentIdentity(entry.definition) !== routeNode.componentId
      )
        adoptionFault("A complete filesystem boundary belongs to another matched route role");

      return host.restoreFilesystemAsyncBoundary(entry, claim, instances, mappings, mappingId);
    };
    const restoreFilesystemErrorBoundary = (
      claim: ErrorBoundaryClaimV1,
      routeNode: RouteResumeGraphRootV1["routeNodes"][number],
    ): boolean => {
      const entry = routeModules.find(
        (candidate) =>
          matched!.chain.find((node) => node === candidate.node)?.id === routeNode.routeNodeId,
      );
      const checked = input.plan.composition.errors?.find(
        (role) => role.routeNodeId === routeNode.routeNodeId,
      );

      if (!entry?.error || !checked) return false;
      const paired = closure.definitions.filter(
        (definition) =>
          definition.moduleId === checked.moduleId &&
          definition.componentId === checked.componentId,
      );

      if (paired.length !== 1 || paired[0]!.definition !== entry.error)
        adoptionFault("A complete restored +error differs from its checked original declaration");

      if (routeNode.role === "error") {
        if (
          routeNode.moduleId !== checked.moduleId ||
          routeNode.componentId !== checked.componentId ||
          routeNode.contentOwnerId !== undefined ||
          routeNode.errorBoundaryOwnerId !== claim.descriptor.ownerId
        )
          adoptionFault(
            "A selected complete error differs from its checked declaration or boundary Owner",
          );
      } else {
        const expectedRole = entry === matched!.page ? "page" : "layout";

        if (
          routeNode.role !== expectedRole ||
          componentIdentity(entry.definition) !== routeNode.componentId ||
          routeNode.errorBoundaryOwnerId !== claim.descriptor.ownerId
        )
          adoptionFault(
            "A complete filesystem error boundary belongs to another matched route role",
          );
      }

      return host.restoreFilesystemErrorBoundary(entry, claim);
    };
    let documentStyles: PreparedStyleGroupLease | undefined;

    if (styleBinding) {
      documentStyles = styleBinding.documentCompositionId
        ? await styleBinding.runtime.prepareInstalledHead(
            styleBinding.documentCompositionId,
            window.document.head,
            stage.inputs.signal,
          )
        : await styleBinding.runtime.preloadEntry(styleBinding.entryId, window.document.head);
      assertStaticCurrent();

      const lease = documentStyles;

      runtime.owner.onRelease(() => lease.release());
    }

    let owners: ReadonlyMap<string, Owner> = new Map();

    restored = await prepareRouteResumeTree(window.document.documentElement, carrier, {
      responseIdentity: carrier.responseIdentity,
      buildIdentity: input.plan.buildIdentity,
      renderIdentity: input.plan.renderIdentity,
      request: staticBinding
        ? carrier.request
        : {
            href: window.location.href,
            mountPath,
            routeId: matched.routeId,
            params: stage.inputs.params,
            querySearch: window.location.search,
          },
      root: runtime,
      signal: stage.inputs.signal,
      prepareRequiredResumeSources: staticBinding
        ? async (context) => {
            assertStaticCurrent();

            if (staticBinding.data === "none") assertStaticNoDataTransfer(context.requiredTransfer);

            await prepareRequiredResumeSources({
              ...context,
              assertCurrent() {
                context.assertCurrent();
                assertStaticCurrent();
              },
            });
            assertStaticCurrent();
          }
        : prepareRequiredResumeSources,
      definitions,
      descriptors: closure.descriptors,
      existingOwners: [host.owner],
      query: {
        routeNodeId: matched.routeId,
        ownerId:
          carrier.version === 3
            ? routeResumeStructuralQueryOwner(carrier.graph)
            : `route-page:${matchedFilesystemLayouts(matched).length}`,
        read: stage.inputs.queryParams,
      },
      onOwners: (current) => {
        owners = current;

        stage!.retainOwners([...current.values()]);
      },
      validateComposition: (graph) =>
        validateComposition(
          graph,
          input.plan,
          owners,
          carrier.version === 3 ? { carrier, matched: matchedComposition } : undefined,
        ),
      restoreFilesystemBoundary,
      restoreFilesystemErrorBoundary,
    });
    assertStaticCurrent();
    const prepared = host.adoptInitial(
      {
        layouts: matchedFilesystemLayouts(matched),
        errorModules: [
          ...matched.layouts.filter((module) => module.error !== undefined),
          ...(matched.page.error ? [matched.page] : []),
        ],
        checkedErrors: input.plan.composition.errors ?? [],
        page: matched.page,
        inputs: stage.inputs,
        ...(matched.styles ? { styles: matched.styles } : {}),
      },
      restored,
    );

    await prepared.prepareInstall?.(stage.inputs.signal);
    assertStaticCurrent();

    if (stage.inputs.signal.aborted)
      throw (
        stage.inputs.signal.reason ??
        new RenderFault("route-adoption-cancelled", "The initial route was replaced")
      );

    stylesTransferred = true;
    closeRoutes = bindApplicationRoutes(
      runtime.owner,
      reservation,
      router,
      () => history?.release(),
      (reason, attempt) => {
        if (!logicalPublished || (released && !applicationDisposal)) return;

        releaseResume(reason, false, attempt);
      },
    );

    const publication = restored.publication;
    const observationCohort = restored.claim.observationCohort;
    const publishLogical = publication ? publication.publish : () => {};
    const requiresNative =
      publication?.requiredTransfer !== undefined || Boolean(publication?.mappedStateWrites.length);

    if (staticBinding?.data === "none" && publication?.requiredTransfer !== undefined)
      assertStaticNoDataTransfer(publication.requiredTransfer);

    if (requiresNative)
      nativePlan = await prepareRequiredRouteResumeAdoption(
        runtime.owner,
        publication!.requiredTransfer,
        restored.claim.owners,
        publication!.decode,
        publication!.mappedStateWrites,
        publication!.mappings,
        observationCohort,
      );

    assertStaticCurrent();

    const sealNative = nativePlan ? nativePlan.seal.bind(nativePlan) : undefined;
    const publishNativeLocal = nativePlan ? nativePlan.publishLocal.bind(nativePlan) : () => {};
    const recheckNative = nativePlan ? nativePlan.recheck.bind(nativePlan) : () => {};
    const activateNative = nativePlan ? nativePlan.activate.bind(nativePlan) : () => {};
    let notificationFailed = false;
    let notificationFailure: unknown;

    publication?.recheck();
    recheckNative();
    assertStaticCurrent();

    if (stage.inputs.signal.aborted)
      throw (
        stage.inputs.signal.reason ??
        new RenderFault("route-adoption-cancelled", "The initial route was replaced")
      );

    if (sealNative) {
      const commit = sealNative();

      if (!commit) adoptionFault("Required native adoption refused the pending complete route");

      commit.publish();
      publishNativeLocal();
      publishLogical();
      logicalPublished = true;

      try {
        commit.notifications.deliver();
      } catch (error) {
        notificationFailed = true;
        notificationFailure = error;
      }
    } else {
      publishNativeLocal();
      publishLogical();
      logicalPublished = true;
    }

    try {
      activateNative();
    } catch (error) {
      if (notificationFailed)
        throw new AggregateError(
          [notificationFailure, error],
          "Complete route notification and Data activation failed",
          { cause: notificationFailure },
        );

      throw error;
    }

    if (notificationFailed) throw notificationFailure;

    documentStyles?.activate(runtime.owner);

    const outcome = stage.activate(prepared);

    restored.activate();

    await reservation.beginInitialNavigation(Promise.resolve(outcome));
    assertStaticCurrent();

    router.installHistoryNavigation(mountPath);

    reservation.historyAdapterInstalled();

    router.listenToLinks(mountPath);

    const beginApplicationDisposal = (
      reason: unknown,
      mode: "join" | "sync",
    ): { readonly first: boolean; readonly promise: Promise<void> } => {
      if (applicationDisposal) return { first: false, promise: applicationDisposal };

      let resolve!: () => void;
      let reject!: (error: unknown) => void;

      applicationDisposal = new Promise<void>((accept, fail) => {
        resolve = accept;
        reject = fail;
      });
      registerOwnerDisposalPromiseAlias(runtime!.owner, applicationDisposal);
      if (mode === "sync") void applicationDisposal.catch(() => undefined);

      const failures = release(reason, false, mode);

      void finishOwnerDisposal(
        ownerRetirements,
        synchronousOwnerFailures,
        failures,
        "Filesystem application disposal failed",
      ).then(resolve, reject);

      return { first: true, promise: applicationDisposal };
    };

    return {
      kind: "mounted",
      application: {
        dispose: (reason) => beginApplicationDisposal(reason, "join").promise,
        disposeSync(reason) {
          const result = beginApplicationDisposal(reason, "sync");

          if (!result.first) return;

          const failures = [...releaseFailures];

          if (synchronousReporterFailed) failures.unshift(synchronousReporterFailure);

          if (failures.length === 1) throw failures[0];

          if (failures.length > 1)
            throw new AggregateError(
              failures,
              "Filesystem application synchronous disposal failed",
            );
        },

        settled: () => runtime!.context.scheduler.settled(),
      },
    };
  } catch (error) {
    const transferFailures: unknown[] = [];

    if (!logicalPublished) {
      try {
        nativePlan?.discard();
      } catch (failure) {
        transferFailures.push(failure);
      }
    }

    const failures = [...transferFailures, ...release(error, !logicalPublished)];

    if (failures.length)
      throw new AggregateError([error, ...failures], "Filesystem adoption and cleanup failed");

    if (
      !logicalPublished &&
      input.plan.mismatchAction === "client-remount" &&
      error instanceof RenderFault &&
      error.kind.startsWith("resume-")
    )
      return {
        kind: "mounted",
        application: await bootstrapApplication(window, modules, {
          mountPath,
          channelDefaults: input.channelDefaults,
          generatedAssets: deployment.generatedAssets,
        }),
      };

    throw error;
  }
}

/** @internal Adopt the real filesystem route before enabling its native behavior and effects. */
export async function bootstrapFilesystemResume(
  window: Window,
  input: FilesystemResumeBootstrapInput,
): Promise<MountedApplication> {
  const result = await startFilesystemResume(window, input, false);

  if (result.kind === "departed") throw result.reason;
  return result.application;
}

/** @internal Keep generated module evaluation pending until its progressive response is consumed. */
export async function bootstrapFilesystemResumeEntry(
  window: Window,
  input: FilesystemResumeBootstrapInput,
): Promise<void> {
  const result = await startFilesystemResume(window, input, true);

  if (result.kind === "progressive") await result.waitForResponse();
  else if (result.kind === "departed") await result.waitForDeparture();
  else if (result.waitForResponse) await result.waitForResponse();
}
