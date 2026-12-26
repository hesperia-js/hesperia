import { matchRoute, type Route, type RouteManifest, type RouteNode } from "hesperia/routing";
import type { ActualStaticSelectionScopeV1, StaticSelectedRowPayloadV1 } from "hesperia/runtime";
import type { ConcreteRoutePlan } from "./route-capabilities.ts";
import {
  resolveStaticInputs,
  resolveStaticInputsWithVary,
  resolveStaticTargetInputsV1,
  snapshotStaticTargetInputsV1,
  type StaticInputsResolution,
} from "./static-inputs.ts";
import {
  STATIC_VARIANT_HASH_SALT_V3,
  canonicalStaticVariantIdentityTextV2,
  canonicalStaticVariantIdentityTextV3,
  captureStaticIdentityGraphV1,
  restoreStaticIdentityGraphV1,
  type StaticIdentityGraphV1,
} from "./static-identity.ts";

const STATIC_URL_BASE = "https://hesperia.invalid";
const STATIC_VARIANT_HASH_SALT_V2 = "hesperia-static-variant-v2\\0";
const noVary = Object.freeze([] as string[]);

/** Complete SSG projections represented by the current static request path. */
export type StaticSelectionRenderTargetV1 =
  | (Extract<ConcreteRoutePlan, { readonly producer: "ssg" }> & {
      readonly activation: "none";
      readonly delivery: "complete";
      readonly hydrationMismatch: "client-remount";
    })
  | (Extract<ConcreteRoutePlan, { readonly producer: "ssg" }> & {
      readonly activation: "hydrate";
      readonly delivery: "complete";
      readonly hydrationMismatch: "fatal";
    });

/** Standalone partition representation retained by the v1 static identity. */
export interface StaticSelectionPartitionV1 {
  /** Existing standalone partition discriminator. */
  readonly kind: "shared" | "private";
  /** Standalone selected partition ID. */
  readonly partitionId: string;
}

/** Configured publication identity included in the v3 configured variant. */
export interface StaticSelectionConfigurationV1 {
  /** Configured application ID supplied for this selection. */
  readonly applicationId: string;
  /** Configured publication ID supplied for this selection. */
  readonly publicationId: string;
  /** Configured partition ID; it must equal the explicit partition ID. */
  readonly partitionId: string;
  /** Current publication revision supplied for this selection. */
  readonly publicationRevision: string | number;
}

/** Standalone scope metadata with an explicit partition. */
export interface StaticSelectionStandaloneScopeV1 {
  /** Standalone scope discriminator. */
  readonly kind: "standalone";
  /** Compiled build identity that must match the selected plan. */
  readonly buildIdentity: string;
  /** Explicit selected partition metadata. */
  readonly partition: StaticSelectionPartitionV1;
}

/** Configured partition representation used only by the configured v3 identity. */
export interface StaticSelectionConfiguredPartitionV3 {
  /** Selected configured partition ID. */
  readonly partitionId: string;
}

/** Configured scope metadata without a caller-classified shared/private partition kind. */
export interface StaticSelectionConfiguredScopeV3 {
  /** Configured scope discriminator. */
  readonly kind: "configured";
  /** Existing configured scope key. */
  readonly scopeKey: string;
  /** Configured application, publication, partition, and revision identity. */
  readonly configuration: StaticSelectionConfigurationV1;
  /** Selected partition ID included in the configured scope metadata. */
  readonly partition: StaticSelectionConfiguredPartitionV3;
}

/** Current scope shape: standalone v1 remains unchanged, configured uses v3 identity data. */
export type StaticSelectionScopeV3 =
  | StaticSelectionStandaloneScopeV1
  | StaticSelectionConfiguredScopeV3;

/** One checked page plan and its evaluated, page-owned request input declaration. */
export interface StaticSelectionPagePlanV1 {
  /** Checked static page plan version. */
  readonly version: 1;
  /** Scanner route ID selected for this page plan. */
  readonly routeId: string;
  /** Checked route-tree identity shared by the selected manifest. */
  readonly routeTreeIdentity: string;
  /** Checked build identity that owns the route plan and inputs declaration. */
  readonly buildIdentity: string;
  /** Complete SSG projection selected by the route resolver. */
  readonly renderTarget: StaticSelectionRenderTargetV1;
  /** Evaluated inputs declaration owned by this page; absence selects an empty record. */
  readonly inputsDeclaration?: Route.InputsDeclaration;
}

/** Frozen checked plan roster retained by a configured static provider entry. */
export interface StaticSelectionPlanRosterV1 {
  readonly routeTreeIdentity: string;
  readonly plans: readonly StaticSelectionPagePlanV1[];
}

/** Original transport and resume values, retained outside the variant identity. */
export interface StaticSelectionTransportV1 {
  /** Original absolute Fetch request URL, retained for the later owner handoff. */
  readonly requestUrl: string;
  /** Original application-mounted path and query used by the route-resume request. */
  readonly href: string;
  /** Canonical application mount used to interpret the path. */
  readonly mountPath: string;
  /** Original request query string, retained as transport metadata. */
  readonly querySearch: string;
}

/** Bounded standalone request-derived row carrier for later sealed generation work. */
export interface StaticSelectedRowCarrierV1 {
  /** Carrier schema version. */
  readonly version: 1;
  /** Standalone scope metadata used by the unchanged v2 variant identity. */
  readonly scope: StaticSelectionStandaloneScopeV1;
  /** Scanner route ID selected from the checked manifest. */
  readonly routeId: string;
  /** Matched route node ID returned by the route matcher. */
  readonly routeNodeId: string;
  /** Actual matched root-to-leaf route ancestry. */
  readonly routeAncestorIds: readonly string[];
  /** Checked route-tree identity for this selected plan. */
  readonly routeTreeIdentity: string;
  /** Checked build identity for this selected plan. */
  readonly buildIdentity: string;
  /** Complete SSG projection selected for this route. */
  readonly renderTarget: StaticSelectionRenderTargetV1;
  /** Canonical v2 static variant digest. */
  readonly variantId: string;
  /** Real request values retained separately from the variant identity. */
  readonly transport: StaticSelectionTransportV1;
  /** Passive graph snapshot whose root record contains matched params and resolved inputs. */
  readonly rowGraph: StaticIdentityGraphV1;
}

/** Configured request-derived row carrier using the kind-free configured v3 identity. */
export interface StaticSelectedRowCarrierV2 {
  /** Carrier schema version. */
  readonly version: 2;
  /** Configured scope metadata used by the v3 variant identity. */
  readonly scope: StaticSelectionConfiguredScopeV3;
  /** Scanner route ID selected from the checked manifest. */
  readonly routeId: string;
  /** Matched route node ID returned by the route matcher. */
  readonly routeNodeId: string;
  /** Actual matched root-to-leaf route ancestry. */
  readonly routeAncestorIds: readonly string[];
  /** Checked route-tree identity for this selected plan. */
  readonly routeTreeIdentity: string;
  /** Checked build identity for this selected plan. */
  readonly buildIdentity: string;
  /** Complete SSG projection selected for this route. */
  readonly renderTarget: StaticSelectionRenderTargetV1;
  /** Canonical v3 configured static variant digest. */
  readonly variantId: string;
  /** Real request values retained separately from the variant identity. */
  readonly transport: StaticSelectionTransportV1;
  /** Passive graph snapshot whose root record contains matched params and resolved inputs. */
  readonly rowGraph: StaticIdentityGraphV1;
}

/** Versioned carrier union returned by static request selection. */
export type StaticSelectedRowCarrier = StaticSelectedRowCarrierV1 | StaticSelectedRowCarrierV2;

/** Detached params and canonical resolved inputs restored from one selected row graph. */
export interface StaticSelectionRowV1 {
  /** Actual params returned by `matchRoute`, detached through the passive graph snapshot. */
  readonly params: Readonly<Record<string, string | readonly string[] | undefined>>;
  /** Complete page-owned inputs returned by the declaration resolver. */
  readonly inputs: Route.StaticInputs;
}

/** Inputs for selecting one request against caller-supplied checked route data. */
export interface SelectStaticRequestInputV1 {
  /** Actual incoming Fetch request; its URL and headers drive route and input selection. */
  readonly request: Request;
  /** Exact captured route manifest used for matching. */
  readonly manifest: RouteManifest;
  /** Canonical application mount used to convert mounted URL paths into route paths. */
  readonly canonicalMount: string;
  /** Exact checked SSG page-plan population for the selected build and route tree. */
  readonly plans: readonly StaticSelectionPagePlanV1[];
  /** Explicit identity metadata; it does not authenticate an installed configuration. */
  readonly scope: StaticSelectionScopeV3;
}

/** A matched route without an SSG plan remains available to the caller's other route path. */
export type StaticRequestSelectionResultV1 =
  | {
      /** No route in the captured manifest matched the mounted request pathname. */
      readonly kind: "unmatched";
    }
  | {
      /** A route matched, but the selected plan population has no SSG plan for it. */
      readonly kind: "not-static";
      /** Matched non-SSG scanner route ID. */
      readonly routeId: string;
    }
  | Exclude<StaticInputsResolution, { readonly kind: "resolved" }>
  | {
      /** The matched SSG route and its declared request inputs resolved. */
      readonly kind: "selected";
      /** Actual matched scanner route node. */
      readonly route: RouteNode;
      /** Detached route params and complete resolved page inputs. */
      readonly row: StaticSelectionRowV1;
      /** Versioned passive carrier for later generation work. */
      readonly carrier: StaticSelectedRowCarrier;
    };

/** Actual selection together with the request headers used by its input snapshot. @internal */
export interface StaticRequestSelectionWithVaryV1 {
  readonly selection: StaticRequestSelectionResultV1;
  readonly vary: readonly string[];
  readonly routeId?: string;
}

/** Inputs required to restore a sealed selected row without invoking its schema again. */
export interface RestoreStaticSelectedRowInputV1 {
  /** Carrier received from the earlier request selection. */
  readonly carrier: unknown;
  /** Current captured route manifest used to revalidate the original route match. */
  readonly manifest: RouteManifest;
  /** Current canonical application mount. */
  readonly canonicalMount: string;
  /** Current checked SSG page-plan population. */
  readonly plans: readonly StaticSelectionPagePlanV1[];
  /** Current selected scope metadata supplied by the caller. */
  readonly scope: StaticSelectionScopeV3;
}

/** Actual selected plan and detached row restored from its checked carrier. */
export interface RestoredStaticSelectionV1 {
  /** Actual route node rematched from the retained transport path. */
  readonly route: RouteNode;
  /** Current actual matched root-to-leaf route ancestry. */
  readonly routeAncestorIds: readonly string[];
  /** Checked route-tree identity joined to the current plan. */
  readonly routeTreeIdentity: string;
  /** Checked build identity joined to the current plan. */
  readonly buildIdentity: string;
  /** Complete SSG projection joined to the current plan. */
  readonly renderTarget: StaticSelectionRenderTargetV1;
  /** Current scope metadata joined to the carrier. */
  readonly scope: StaticSelectionScopeV3;
  /** Recomputed v2 standalone or v3 configured static variant digest. */
  readonly variantId: string;
  /** Original URL and route-resume values retained by the carrier. */
  readonly transport: StaticSelectionTransportV1;
  /** Detached row restored without rerunning the input schema. */
  readonly row: StaticSelectionRowV1;
}

/** Restored requestless generation row without any original Request transport fields. */
export interface RestoredStaticGenerationRowV1 {
  readonly route: RouteNode;
  readonly routeAncestorIds: readonly string[];
  readonly routeTreeIdentity: string;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly renderTarget: StaticSelectionRenderTargetV1;
  readonly scope: StaticSelectionConfiguredScopeV3;
  readonly variantId: string;
  readonly canonicalPathname: string;
  readonly row: StaticSelectionRowV1;
}

/**
 * Match one actual request and resolve only the selected page's declared inputs.
 *
 * The result retains the actual request URL separately from its canonical variant identity.
 * Schema and extraction issues are returned unchanged; throws and rejections remain observable.
 *
 * @param input The actual request, captured manifest, checked SSG population, mount, and scope data.
 * @returns The selected row carrier, a typed input issue, a non-static route, or no match.
 * @throws TypeError for malformed checked plans, scope data, route metadata, or passive input values.
 */
export async function selectStaticRequestV1(
  input: SelectStaticRequestInputV1,
): Promise<StaticRequestSelectionResultV1> {
  return (await selectStaticRequestCore(input, false)).selection;
}

/** Select a request and retain the headers used by the same input snapshot. @internal */
export async function selectStaticRequestWithVaryV1(
  input: SelectStaticRequestInputV1,
): Promise<StaticRequestSelectionWithVaryV1> {
  return selectStaticRequestCore(input, true);
}

async function selectStaticRequestCore(
  input: SelectStaticRequestInputV1,
  captureVary: boolean,
): Promise<StaticRequestSelectionWithVaryV1> {
  input.request.signal.throwIfAborted();

  const url = new URL(input.request.url);
  const requestUrl = url.href;
  const mountPath = normalizeCanonicalMount(input.canonicalMount);
  const routeTreeIdentity = await manifestRouteTreeIdentity(input.manifest);
  const plans = snapshotPlanPopulation(input.manifest, input.plans, routeTreeIdentity);

  input.request.signal.throwIfAborted();

  const target = matchStaticTarget(input.manifest, url, mountPath, plans);

  if (target.kind === "unmatched")
    return Object.freeze({
      selection: Object.freeze({ kind: "unmatched" as const }),
      vary: noVary,
    });

  if (target.kind === "not-static")
    return Object.freeze({
      selection: Object.freeze({ kind: "not-static" as const, routeId: target.routeId }),
      vary: noVary,
      routeId: target.routeId,
    });

  const { matched, plan } = target;
  const scope = snapshotScope(input.scope, plan.buildIdentity);
  const captured =
    plan.inputsDeclaration === undefined
      ? {
          result: { kind: "resolved" as const, inputs: {} as Route.StaticInputs },
          vary: noVary,
        }
      : captureVary
        ? await resolveStaticInputsWithVary(input.request, plan.inputsDeclaration)
        : {
            result: await resolveStaticInputs(input.request, plan.inputsDeclaration),
            vary: noVary,
          };
  const { result: resolved, vary } = captured;

  input.request.signal.throwIfAborted();

  if (resolved.kind !== "resolved")
    return Object.freeze({ selection: resolved, vary, routeId: matched.leaf.id });

  const {
    rowGraph,
    row,
    routeAncestorIds,
    variantId: variantIdPromise,
  } = resolveStaticTargetIdentity(matched, plan, scope, resolved.inputs);
  const variantId = await variantIdPromise;

  input.request.signal.throwIfAborted();
  const transport = Object.freeze({
    requestUrl,
    href: url.pathname + url.search,
    mountPath,
    querySearch: url.search,
  });
  const carrier: StaticSelectedRowCarrier =
    scope.kind === "configured"
      ? Object.freeze({
          version: 2,
          scope,
          routeId: plan.routeId,
          routeNodeId: matched.leaf.id,
          routeAncestorIds,
          routeTreeIdentity: plan.routeTreeIdentity,
          buildIdentity: plan.buildIdentity,
          renderTarget: plan.renderTarget,
          variantId,
          transport,
          rowGraph,
        })
      : Object.freeze({
          version: 1,
          scope,
          routeId: plan.routeId,
          routeNodeId: matched.leaf.id,
          routeAncestorIds,
          routeTreeIdentity: plan.routeTreeIdentity,
          buildIdentity: plan.buildIdentity,
          renderTarget: plan.renderTarget,
          variantId,
          transport,
          rowGraph,
        });

  return Object.freeze({
    selection: Object.freeze({
      kind: "selected" as const,
      route: matched.leaf,
      row,
      carrier,
    }),
    vary,
    routeId: matched.leaf.id,
  });
}

/** A canonical target selected from the same checked data as a real request. @internal */
export type StaticTargetSelectionV1 =
  | Exclude<StaticRequestSelectionResultV1, { readonly kind: "selected" }>
  | {
      readonly kind: "selected";
      readonly route: RouteNode;
      readonly row: StaticSelectionRowV1;
      readonly scope: StaticSelectionScopeV3;
      readonly plan: StaticSelectionPagePlanV1;
      readonly routeAncestorIds: readonly string[];
      readonly variantId: string;
      readonly rowGraph: StaticIdentityGraphV1;
    };

/**
 * Resolve an already canonical, mounted URL within caller-supplied checked scope data.
 * This selects identity only; it does not authenticate scope or dispatch generation.
 * @internal
 */
export async function selectStaticTargetV1(input: {
  readonly canonicalURL: URL;
  readonly inputs?: unknown;
  readonly signal: AbortSignal;
  readonly manifest: RouteManifest;
  readonly canonicalMount: string;
  readonly plans: readonly StaticSelectionPagePlanV1[];
  readonly scope: StaticSelectionScopeV3;
}): Promise<StaticTargetSelectionV1> {
  input.signal.throwIfAborted();
  const url = new URL(input.canonicalURL.href);
  const inputs = snapshotStaticTargetInputsV1(input.inputs === undefined ? {} : input.inputs);
  const mountPath = normalizeCanonicalMount(input.canonicalMount);
  const routeTreeIdentity = await manifestRouteTreeIdentity(input.manifest);
  const plans = snapshotPlanPopulation(input.manifest, input.plans, routeTreeIdentity);

  input.signal.throwIfAborted();
  const target = matchStaticTarget(input.manifest, url, mountPath, plans);

  if (target.kind === "unmatched") return Object.freeze({ kind: "unmatched" });
  if (target.kind === "not-static") return Object.freeze(target);

  const { matched, plan } = target;
  const scope = snapshotScope(input.scope, plan.buildIdentity);
  const resolved = await resolveStaticTargetInputsV1(
    url,
    plan.inputsDeclaration ?? {},
    inputs,
    input.signal,
  );

  input.signal.throwIfAborted();

  if (resolved.kind !== "resolved") return resolved;

  const { variantId: variantIdPromise, ...selected } = resolveStaticTargetIdentity(
    matched,
    plan,
    scope,
    resolved.inputs,
  );
  const variantId = await variantIdPromise;

  input.signal.throwIfAborted();

  return Object.freeze({
    kind: "selected",
    route: matched.leaf,
    scope,
    plan,
    ...selected,
    variantId,
  });
}

function matchStaticTarget(
  manifest: RouteManifest,
  url: URL,
  mountPath: string,
  plans: ReadonlyMap<string, StaticSelectionPagePlanV1>,
):
  | { readonly kind: "unmatched" }
  | { readonly kind: "not-static"; readonly routeId: string }
  | {
      readonly kind: "matched";
      readonly matched: NonNullable<ReturnType<typeof matchRoute>>;
      readonly plan: StaticSelectionPagePlanV1;
    } {
  const logicalPathname = removeMountPath(url.pathname, mountPath);

  if (logicalPathname === undefined) return { kind: "unmatched" };

  const matchURL = new URL(url.href);

  matchURL.pathname = logicalPathname;
  const matched = matchRoute(manifest, matchURL);

  if (!matched) return { kind: "unmatched" };

  const plan = plans.get(matched.leaf.id);

  if (!plan) return { kind: "not-static", routeId: matched.leaf.id };

  return { kind: "matched", matched, plan };
}

function resolveStaticTargetIdentity(
  matched: NonNullable<ReturnType<typeof matchRoute>>,
  plan: StaticSelectionPagePlanV1,
  scope: StaticSelectionScopeV3,
  inputs: Route.StaticInputs,
): {
  readonly rowGraph: StaticIdentityGraphV1;
  readonly row: StaticSelectionRowV1;
  readonly routeAncestorIds: readonly string[];
  readonly variantId: Promise<string>;
} {
  const rowGraph = captureStaticIdentityGraphV1({ params: matched.params, inputs });
  const row = readStaticSelectionRow(restoreStaticIdentityGraphV1(rowGraph));
  const routeAncestorIds = Object.freeze(matched.chain.map((route) => route.id));
  const identityText = staticVariantIdentityText({
    route: matched.leaf,
    routeAncestorIds,
    routeTreeIdentity: plan.routeTreeIdentity,
    buildIdentity: plan.buildIdentity,
    params: row.params,
    inputs: row.inputs,
    renderTarget: plan.renderTarget,
    scope,
  });
  const variantId = staticVariantId(identityText, scope);

  return { rowGraph, row, routeAncestorIds, variantId };
}

/**
 * Snapshot the row-independent checked SSG roster for one exact captured manifest.
 *
 * This validates plan identity and projection only. It does not authenticate a selected row or
 * turn a structurally supplied row into provider authority.
 */
export async function snapshotStaticSelectionPlanRosterV1(
  manifest: RouteManifest,
  values: readonly StaticSelectionPagePlanV1[],
  buildIdentity: string,
): Promise<StaticSelectionPlanRosterV1> {
  const routeTreeIdentity = await manifestRouteTreeIdentity(manifest);
  const roster = snapshotStaticSelectionPlansV1(manifest, values);

  if (
    roster.some(
      (plan) =>
        plan.buildIdentity !== buildIdentity || plan.routeTreeIdentity !== routeTreeIdentity,
    )
  )
    throw new TypeError("The configured static page roster belongs to a different build");

  return Object.freeze({ routeTreeIdentity, plans: roster });
}

/** Snapshot a generated request's static input plans; selection rechecks their manifest digest. */
export function snapshotStaticSelectionPlansV1(
  manifest: RouteManifest,
  values: readonly StaticSelectionPagePlanV1[],
): readonly StaticSelectionPagePlanV1[] {
  if (!Array.isArray(values) || values.length === 0)
    throw new TypeError("The configured static selection plans must be a non-empty array");

  const firstDescriptor = Object.getOwnPropertyDescriptor(values, "0");

  if (!firstDescriptor || !("value" in firstDescriptor) || !firstDescriptor.enumerable)
    throw new TypeError("The checked static plan roster must contain an own data entry");

  const first = readDataRecord(firstDescriptor.value, "checked static page plan");

  assertExactKeys(
    first,
    ["version", "routeId", "routeTreeIdentity", "buildIdentity", "renderTarget"],
    ["inputsDeclaration"],
    "checked static page plan",
  );
  const routeTreeIdentity = nonEmpty(first.routeTreeIdentity, "static route tree identity");
  const plans = snapshotPlanPopulation(manifest, values, routeTreeIdentity);

  return Object.freeze([...plans.values()]);
}

/**
 * Restore a selected row against the actual checked plan and scope without rerunning its schema.
 *
 * @param input The sealed carrier plus the currently selected manifest, plans, mount, and scope.
 * @returns The route and detached resolved row after its canonical variant identity is rechecked.
 * @throws TypeError if the carrier differs from the actual route, plan, scope, or variant identity.
 */
export async function restoreStaticSelectedRowV1(
  input: RestoreStaticSelectedRowInputV1,
): Promise<RestoredStaticSelectionV1> {
  const mountPath = normalizeCanonicalMount(input.canonicalMount);
  const routeTreeIdentity = await manifestRouteTreeIdentity(input.manifest);
  const plans = snapshotPlanPopulation(input.manifest, input.plans, routeTreeIdentity);
  const carrier = readStaticSelectedRowCarrier(input.carrier);

  if (carrier.transport.mountPath !== mountPath)
    throw new TypeError("The selected static row belongs to a different canonical mount");

  const transportURL = readStaticSelectionTransportURL(carrier.transport);
  const logicalPathname = removeMountPath(transportURL.pathname, mountPath);

  if (logicalPathname === undefined)
    throw new TypeError("The selected static row request is outside its canonical mount");

  const matchURL = new URL(transportURL.href);

  matchURL.pathname = logicalPathname;
  const matched = matchRoute(input.manifest, matchURL);

  if (!matched || matched.leaf.id !== carrier.routeNodeId || matched.leaf.id !== carrier.routeId)
    throw new TypeError("The selected static row request no longer matches its captured route");

  const plan = plans.get(matched.leaf.id);

  if (!plan) throw new TypeError("The selected static row has no current checked SSG plan");

  const scope = snapshotScope(input.scope, plan.buildIdentity);
  const carrierScope = snapshotScope(carrier.scope, plan.buildIdentity);

  if (staticGraphText(scope) !== staticGraphText(carrierScope))
    throw new TypeError("The selected static row belongs to a different configured scope");

  if (
    carrier.buildIdentity !== plan.buildIdentity ||
    carrier.routeTreeIdentity !== plan.routeTreeIdentity ||
    staticGraphText(carrier.renderTarget) !== staticGraphText(plan.renderTarget)
  )
    throw new TypeError("The selected static row differs from its current checked route plan");

  const routeAncestorIds = Object.freeze(matched.chain.map((route) => route.id));

  if (!sameStringArray(carrier.routeAncestorIds, routeAncestorIds))
    throw new TypeError("The selected static row has different route ancestry");

  const row = readStaticSelectionRow(restoreStaticIdentityGraphV1(carrier.rowGraph));

  if (
    staticGraphText(captureStaticIdentityGraphV1(matched.params)) !==
    staticGraphText(captureStaticIdentityGraphV1(row.params))
  )
    throw new TypeError("The selected static row params differ from the actual route match");

  if (
    staticGraphText(captureStaticIdentityGraphV1({ params: row.params, inputs: row.inputs })) !==
    staticGraphText(carrier.rowGraph)
  )
    throw new TypeError("The selected static row graph is not canonical");

  const identityText = staticVariantIdentityText({
    route: matched.leaf,
    routeAncestorIds,
    routeTreeIdentity: plan.routeTreeIdentity,
    buildIdentity: plan.buildIdentity,
    params: row.params,
    inputs: row.inputs,
    renderTarget: plan.renderTarget,
    scope,
  });
  const variantId = await staticVariantId(identityText, scope);

  if (variantId !== carrier.variantId)
    throw new TypeError("The selected static row has a different canonical variant identity");

  return Object.freeze({
    route: matched.leaf,
    routeAncestorIds,
    routeTreeIdentity: plan.routeTreeIdentity,
    buildIdentity: plan.buildIdentity,
    renderTarget: plan.renderTarget,
    scope,
    variantId,
    transport: carrier.transport,
    row,
  });
}

const staticSelectedRowMismatches = new WeakSet<object>();

/** @internal Distinguish a checked received-row mismatch from a setup or observation fault. */
export function isStaticSelectedRowMismatch(value: unknown): boolean {
  return typeof value === "object" && value !== null && staticSelectedRowMismatches.has(value);
}

function staticSelectedRowMismatch(message: string): TypeError {
  const error = new TypeError(message);

  staticSelectedRowMismatches.add(error);
  return error;
}

/** Restore a minimized durable row against the exact STATIC roster and Runtime scope. */
export async function restoreStaticGenerationRowV1(input: {
  readonly selectedRow: StaticSelectedRowPayloadV1;
  readonly manifest: RouteManifest;
  readonly canonicalMount: string;
  readonly plans: readonly StaticSelectionPagePlanV1[];
  readonly scope: ActualStaticSelectionScopeV1;
  readonly renderIdentity: string;
  readonly planDigest: string;
}): Promise<RestoredStaticGenerationRowV1> {
  const rowRecord = readDataRecord(input.selectedRow, "admitted static selected row");

  assertExactKeys(
    rowRecord,
    [
      "version",
      "buildIdentity",
      "renderIdentity",
      "routeTreeIdentity",
      "routeId",
      "routeNodeId",
      "routeAncestorIds",
      "canonicalPathname",
      "variantId",
      "rowGraph",
      "planDigest",
      "scopeKey",
      "applicationId",
      "publicationId",
      "partitionId",
      "publicationRevision",
    ],
    [],
    "admitted static selected row",
  );

  if (rowRecord.version !== 1)
    throw new TypeError("The admitted static selected row has an unsupported version");

  const buildIdentity = nonEmpty(rowRecord.buildIdentity, "static selected row build identity");
  const renderIdentity = nonEmpty(rowRecord.renderIdentity, "static selected row render identity");
  const routeTreeIdentity = await manifestRouteTreeIdentity(input.manifest);
  const plans = snapshotPlanPopulation(input.manifest, input.plans, routeTreeIdentity);
  const routeId = nonEmpty(rowRecord.routeId, "static selected row route id");
  const routeNodeId = nonEmpty(rowRecord.routeNodeId, "static selected row route node id");
  const canonicalPathname = normalizeCanonicalStaticPathname(rowRecord.canonicalPathname);
  const variantId = nonEmpty(rowRecord.variantId, "static selected row variant id");
  const plan = plans.get(routeId);

  if (!plan)
    throw new TypeError("The admitted static selected row has no current checked page plan");

  const currentScope = snapshotScope(input.scope, buildIdentity);
  const payloadScope = snapshotScope(
    {
      kind: "configured",
      scopeKey: rowRecord.scopeKey,
      configuration: {
        applicationId: rowRecord.applicationId,
        publicationId: rowRecord.publicationId,
        partitionId: rowRecord.partitionId,
        publicationRevision: rowRecord.publicationRevision,
      },
      partition: { partitionId: rowRecord.partitionId },
    },
    buildIdentity,
  );

  if (
    currentScope.kind !== "configured" ||
    payloadScope.kind !== "configured" ||
    staticGraphText(currentScope) !== staticGraphText(payloadScope) ||
    input.renderIdentity !== renderIdentity ||
    rowRecord.planDigest !== input.planDigest ||
    rowRecord.buildIdentity !== plan.buildIdentity ||
    rowRecord.routeTreeIdentity !== routeTreeIdentity
  )
    throw new TypeError("The admitted static selected row differs from its current scope or plan");

  const matched = matchRoute(input.manifest, new URL(canonicalPathname, STATIC_URL_BASE));

  if (!matched || matched.leaf.id !== routeId || matched.leaf.id !== routeNodeId)
    throw staticSelectedRowMismatch(
      "The admitted static selected pathname no longer matches its route",
    );

  const routeAncestorIds = Object.freeze(matched.chain.map((route) => route.id));

  if (
    !sameStringArray(
      readStringArray(rowRecord.routeAncestorIds, "static route ancestry"),
      routeAncestorIds,
    )
  )
    throw staticSelectedRowMismatch(
      "The admitted static selected row has different route ancestry",
    );

  const row = readStaticSelectionRow(restoreStaticIdentityGraphV1(rowRecord.rowGraph));

  if (
    staticGraphText(captureStaticIdentityGraphV1(matched.params)) !==
      staticGraphText(captureStaticIdentityGraphV1(row.params)) ||
    staticGraphText(captureStaticIdentityGraphV1({ params: row.params, inputs: row.inputs })) !==
      staticGraphText(rowRecord.rowGraph)
  )
    throw staticSelectedRowMismatch(
      "The admitted static selected row graph differs from its actual route match",
    );

  const identityText = staticVariantIdentityText({
    route: matched.leaf,
    routeAncestorIds,
    routeTreeIdentity: plan.routeTreeIdentity,
    buildIdentity: plan.buildIdentity,
    params: row.params,
    inputs: row.inputs,
    renderTarget: plan.renderTarget,
    scope: currentScope,
  });
  const actualVariantId = await staticVariantId(identityText, currentScope);

  if (actualVariantId !== variantId)
    throw staticSelectedRowMismatch(
      "The admitted static selected row has a different canonical variant identity",
    );

  return Object.freeze({
    route: matched.leaf,
    routeAncestorIds,
    routeTreeIdentity,
    buildIdentity,
    renderIdentity,
    renderTarget: plan.renderTarget,
    scope: payloadScope,
    variantId,
    canonicalPathname,
    row,
  });
}

function snapshotPlanPopulation(
  manifest: RouteManifest,
  values: readonly StaticSelectionPagePlanV1[],
  expectedRouteTreeIdentity: string,
): ReadonlyMap<string, StaticSelectionPagePlanV1> {
  if (!Array.isArray(values)) throw new TypeError("The checked static page plans must be an array");

  const routeIds = new Set(manifest.routes.map((route) => route.id));
  const plans = new Map<string, StaticSelectionPagePlanV1>();
  let populationBuildIdentity: string | undefined;
  let populationRouteTreeIdentity: string | undefined;

  for (let index = 0; index < values.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(values, String(index));

    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
      throw new TypeError("The checked static plan roster must be dense own data");

    const record = readDataRecord(descriptor.value, "checked static page plan");

    assertExactKeys(
      record,
      ["version", "routeId", "routeTreeIdentity", "buildIdentity", "renderTarget"],
      ["inputsDeclaration"],
      "checked static page plan",
    );

    if (record.version !== 1)
      throw new TypeError("The checked static page plan has an unsupported version");

    const routeId = nonEmpty(record.routeId, "static page route id");
    const routeTreeIdentity = nonEmpty(record.routeTreeIdentity, "static route tree identity");
    const buildIdentity = nonEmpty(record.buildIdentity, "static build identity");

    if (!routeIds.has(routeId))
      throw new TypeError("A checked static page plan names no route in the selected manifest");

    if (routeTreeIdentity !== expectedRouteTreeIdentity)
      throw new TypeError(
        "A checked static page plan has a different manifest route-tree identity",
      );

    if (plans.has(routeId)) throw new TypeError("The checked static page plans repeat a route");

    if (populationBuildIdentity !== undefined && populationBuildIdentity !== buildIdentity)
      throw new TypeError("The checked static page plans belong to different builds");

    if (
      populationRouteTreeIdentity !== undefined &&
      populationRouteTreeIdentity !== routeTreeIdentity
    )
      throw new TypeError("The checked static page plans belong to different route trees");

    populationBuildIdentity = buildIdentity;
    populationRouteTreeIdentity = routeTreeIdentity;

    const inputsDeclaration = record.inputsDeclaration;

    if (
      inputsDeclaration !== undefined &&
      (inputsDeclaration === null ||
        typeof inputsDeclaration !== "object" ||
        Array.isArray(inputsDeclaration))
    )
      throw new TypeError("The checked page inputs declaration must be an object record");

    plans.set(
      routeId,
      Object.freeze({
        version: 1,
        routeId,
        routeTreeIdentity,
        buildIdentity,
        renderTarget: snapshotRenderTarget(record.renderTarget),
        ...(inputsDeclaration === undefined
          ? {}
          : { inputsDeclaration: inputsDeclaration as Route.InputsDeclaration }),
      }),
    );
  }

  return plans;
}

function snapshotRenderTarget(value: unknown): StaticSelectionRenderTargetV1 {
  const record = readDataRecord(value, "static render target");

  assertExactKeys(
    record,
    ["producer", "activation", "delivery", "hydrationMismatch"],
    [],
    "static render target",
  );

  if (record.producer !== "ssg" || record.delivery !== "complete")
    throw new TypeError("The selected route has no supported complete SSG projection");

  if (record.activation === "none" && record.hydrationMismatch === "client-remount")
    return Object.freeze({
      producer: "ssg",
      activation: "none",
      delivery: "complete",
      hydrationMismatch: "client-remount",
    });

  if (record.activation === "hydrate" && record.hydrationMismatch === "fatal")
    return Object.freeze({
      producer: "ssg",
      activation: "hydrate",
      delivery: "complete",
      hydrationMismatch: "fatal",
    });

  throw new TypeError("The selected route has no supported complete SSG projection");
}

function snapshotScope(value: unknown, buildIdentity: string): StaticSelectionScopeV3 {
  const scope = readDataRecord(value, "static selection scope");

  if (scope.kind === "standalone") {
    assertExactKeys(scope, ["kind", "buildIdentity", "partition"], [], "standalone static scope");

    const partitionRecord = readDataRecord(scope.partition, "static selection partition");

    assertExactKeys(partitionRecord, ["kind", "partitionId"], [], "static selection partition");

    if (
      (partitionRecord.kind !== "shared" && partitionRecord.kind !== "private") ||
      typeof partitionRecord.partitionId !== "string" ||
      partitionRecord.partitionId.length === 0
    )
      throw new TypeError(
        "A static selection partition must name its explicit partition kind and id",
      );

    if (scope.buildIdentity !== buildIdentity)
      throw new TypeError("A standalone static scope must match its selected build identity");

    return Object.freeze({
      kind: "standalone",
      buildIdentity,
      partition: Object.freeze({
        kind: partitionRecord.kind,
        partitionId: partitionRecord.partitionId,
      }),
    });
  }

  if (scope.kind !== "configured")
    throw new TypeError("A static selection scope has an invalid kind");

  assertExactKeys(
    scope,
    ["kind", "scopeKey", "configuration", "partition"],
    [],
    "configured static scope",
  );

  const partitionRecord = readDataRecord(scope.partition, "configured static selection partition");

  assertExactKeys(partitionRecord, ["partitionId"], [], "configured static selection partition");
  const partitionId = nonEmpty(partitionRecord.partitionId, "configured partition id");

  const configuration = readDataRecord(scope.configuration, "static selection configuration");

  assertExactKeys(
    configuration,
    ["applicationId", "publicationId", "partitionId", "publicationRevision"],
    [],
    "static selection configuration",
  );

  const applicationId = nonEmpty(configuration.applicationId, "configuration application id");
  const publicationId = nonEmpty(configuration.publicationId, "configuration publication id");
  const configurationPartitionId = nonEmpty(
    configuration.partitionId,
    "configuration partition id",
  );
  const publicationRevision = configuration.publicationRevision;

  if (
    (typeof publicationRevision !== "string" && typeof publicationRevision !== "number") ||
    publicationRevision === "" ||
    (typeof publicationRevision === "number" && !Number.isFinite(publicationRevision))
  )
    throw new TypeError("A configured static scope has an invalid publication revision");

  if (configurationPartitionId !== partitionId)
    throw new TypeError("The configured static scope and partition disagree");

  return Object.freeze({
    kind: "configured",
    scopeKey: nonEmpty(scope.scopeKey, "configuration scope key"),
    configuration: Object.freeze({
      applicationId,
      publicationId,
      partitionId: configurationPartitionId,
      publicationRevision,
    }),
    partition: Object.freeze({ partitionId }),
  });
}

function readStaticSelectedRowCarrier(value: unknown): StaticSelectedRowCarrier {
  const record = readDataRecord(value, "selected static row carrier");

  assertExactKeys(
    record,
    [
      "version",
      "scope",
      "routeId",
      "routeNodeId",
      "routeAncestorIds",
      "routeTreeIdentity",
      "buildIdentity",
      "renderTarget",
      "variantId",
      "transport",
      "rowGraph",
    ],
    [],
    "selected static row carrier",
  );

  if (record.version !== 1 && record.version !== 2)
    throw new TypeError("The selected static row carrier version is unsupported");

  const rawScope = readDataRecord(record.scope, "selected static row scope");

  if (record.version === 1 && rawScope.kind !== "standalone")
    throw new TypeError("Version 1 configured static row carriers are unsupported");

  if (record.version === 2 && rawScope.kind !== "configured")
    throw new TypeError("Version 2 static row carriers require a configured scope");

  const routeAncestorIds = readStringArray(record.routeAncestorIds, "selected route ancestry");
  const transportRecord = readDataRecord(record.transport, "selected static row transport");

  assertExactKeys(
    transportRecord,
    ["requestUrl", "href", "mountPath", "querySearch"],
    [],
    "selected static row transport",
  );

  const transport = Object.freeze({
    requestUrl: nonEmpty(transportRecord.requestUrl, "original request URL"),
    href: nonEmpty(transportRecord.href, "original request href"),
    mountPath: nonEmpty(transportRecord.mountPath, "original request mount"),
    querySearch: readQuerySearch(transportRecord.querySearch),
  });
  const scope = snapshotScope(rawScope, nonEmpty(record.buildIdentity, "static build identity"));
  const renderTarget = snapshotRenderTarget(record.renderTarget);
  const variantId = nonEmpty(record.variantId, "static variant id");

  if (!/^[0-9a-f]{64}$/.test(variantId))
    throw new TypeError("The selected static row variant id is not a SHA-256 digest");

  const common = {
    routeId: nonEmpty(record.routeId, "static route id"),
    routeNodeId: nonEmpty(record.routeNodeId, "static route node id"),
    routeAncestorIds,
    routeTreeIdentity: nonEmpty(record.routeTreeIdentity, "static route tree identity"),
    buildIdentity: nonEmpty(record.buildIdentity, "static build identity"),
    renderTarget,
    variantId,
    transport,
    rowGraph: record.rowGraph as StaticIdentityGraphV1,
  };

  if (record.version === 1 && scope.kind === "standalone")
    return Object.freeze({ version: 1, scope, ...common });

  if (record.version === 2 && scope.kind === "configured")
    return Object.freeze({ version: 2, scope, ...common });

  throw new TypeError("The selected static row carrier version does not match its scope");
}

function readStaticSelectionRow(value: unknown): StaticSelectionRowV1 {
  const record = readPassiveDataRecord(value, "restored static selection row");

  assertExactKeys(record, ["params", "inputs"], [], "restored static selection row");

  const params = readPassiveDataRecord(record.params, "restored static route params");
  const inputs = readPassiveDataRecord(record.inputs, "restored static route inputs");

  for (const name of Reflect.ownKeys(params)) {
    if (typeof name !== "string")
      throw new TypeError("Restored static route params cannot contain symbol keys");

    const descriptor = Object.getOwnPropertyDescriptor(params, name);

    if (!descriptor || !("value" in descriptor))
      throw new TypeError("Restored static route params cannot contain accessors");

    const value = descriptor.value;

    if (value === undefined || typeof value === "string") continue;

    if (!Array.isArray(value))
      throw new TypeError("Restored static route params contain an invalid value " + name);

    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");

    if (
      !lengthDescriptor ||
      !("value" in lengthDescriptor) ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      (lengthDescriptor.value as number) < 0
    )
      throw new TypeError("Restored static rest params have an invalid array length " + name);

    for (let index = 0; index < (lengthDescriptor.value as number); index++) {
      const item = Object.getOwnPropertyDescriptor(value, String(index));

      if (!item || !("value" in item) || typeof item.value !== "string")
        throw new TypeError("Restored static rest params contain an invalid value " + name);
    }
  }

  return { params: params as StaticSelectionRowV1["params"], inputs: inputs as Route.StaticInputs };
}

function readPassiveDataRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("The " + label + " must be a plain record");

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("The " + label + " has an unsupported prototype");

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string")
      throw new TypeError("The " + label + " cannot contain symbol keys");

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new TypeError("The " + label + " cannot contain accessor properties");
  }

  return value as Record<string, unknown>;
}

function readDataRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("The " + label + " must be a plain record");

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("The " + label + " has an unsupported prototype");

  const result: Record<string, unknown> = Object.create(null);

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string")
      throw new TypeError("The " + label + " cannot contain symbol keys");

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new TypeError("The " + label + " cannot contain accessor properties");

    Object.defineProperty(result, key, {
      value: descriptor.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return result;
}

function assertExactKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): void {
  const allowed = new Set([...required, ...optional]);
  const keys = Reflect.ownKeys(record);

  if (
    keys.length < required.length ||
    keys.length > allowed.size ||
    keys.some((key) => typeof key !== "string" || !allowed.has(key)) ||
    required.some((key) => !Object.hasOwn(record, key))
  )
    throw new TypeError("The " + label + " has missing or unexpected fields");
}

function readStringArray(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value)) throw new TypeError("The " + label + " must be an array");

  const result: string[] = [];

  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "string")
      throw new TypeError("The " + label + " contains an invalid value");

    result.push(descriptor.value);
  }

  return Object.freeze(result);
}

function readQuerySearch(value: unknown): string {
  if (typeof value !== "string" || (value !== "" && !value.startsWith("?")))
    throw new TypeError("The selected static row query is invalid");

  return value;
}

function readStaticSelectionTransportURL(transport: StaticSelectionTransportV1): URL {
  if (
    !transport.href.startsWith("/") ||
    transport.href.startsWith("//") ||
    transport.href.includes("\\") ||
    transport.href.includes("#")
  )
    throw new TypeError("The selected static row href is not application-relative");

  let url: URL;
  let originalUrl: URL;

  try {
    url = new URL(transport.href, STATIC_URL_BASE);
    originalUrl = new URL(transport.requestUrl);
  } catch {
    throw new TypeError("The selected static row contains an invalid transport URL");
  }

  if (
    url.origin !== STATIC_URL_BASE ||
    url.hash !== "" ||
    url.pathname + url.search !== transport.href ||
    url.search !== transport.querySearch ||
    originalUrl.hash !== "" ||
    originalUrl.pathname + originalUrl.search !== transport.href
  )
    throw new TypeError("The selected static row transport no longer matches its original URL");

  return url;
}

function normalizeCanonicalMount(value: string): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//"))
    throw new TypeError("The static selection mount must be an absolute pathname");

  if (
    value.includes("?") ||
    value.includes("#") ||
    value.includes("\\") ||
    /%(?:2f|5c)/i.test(value)
  )
    throw new TypeError("The static selection mount must be a canonical pathname");

  for (const segment of value.split("/")) {
    let decoded: string;

    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new TypeError("The static selection mount contains invalid escaping");
    }

    if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\"))
      throw new TypeError("The static selection mount contains a dot or separator segment");
  }

  const parsed = new URL(value, STATIC_URL_BASE);

  if (parsed.origin !== STATIC_URL_BASE || parsed.search !== "" || parsed.hash !== "")
    throw new TypeError("The static selection mount must be a pathname only");

  return parsed.pathname.replace(/\/+$/, "") || "/";
}

function normalizeCanonicalStaticPathname(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("?") ||
    value.includes("#") ||
    value.includes("\\") ||
    /%(?:2f|5c)/i.test(value)
  )
    throw new TypeError("The static generation pathname must be a canonical app-relative path");

  if (value === "/") return value;

  if (value.endsWith("/"))
    throw new TypeError("The static generation pathname must not end with an empty segment");

  for (const rawSegment of value.slice(1).split("/")) {
    if (!rawSegment)
      throw new TypeError("The static generation pathname contains an empty segment");

    let decoded: string;

    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      throw new TypeError("The static generation pathname contains invalid escaping");
    }

    if (
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      Array.from(decoded).some((part) => {
        const code = part.codePointAt(0)!;

        return code === 0 || (code >= 1 && code <= 31) || code === 127;
      }) ||
      encodeURIComponent(decoded) !== rawSegment
    )
      throw new TypeError("The static generation pathname contains a noncanonical segment");
  }

  const parsed = new URL(value, STATIC_URL_BASE);

  if (
    parsed.origin !== STATIC_URL_BASE ||
    parsed.pathname !== value ||
    parsed.search ||
    parsed.hash
  )
    throw new TypeError("The static generation pathname is not canonical");

  return value;
}

function removeMountPath(pathname: string, mountPath: string): string | undefined {
  if (mountPath === "/") return pathname;
  if (pathname === mountPath || pathname === mountPath + "/") return "/";
  if (!pathname.startsWith(mountPath + "/")) return undefined;

  return pathname.slice(mountPath.length);
}

function staticVariantIdentityText(input: {
  readonly route: RouteNode;
  readonly routeAncestorIds: readonly string[];
  readonly routeTreeIdentity: string;
  readonly buildIdentity: string;
  readonly params: StaticSelectionRowV1["params"];
  readonly inputs: Route.StaticInputs;
  readonly renderTarget: StaticSelectionRenderTargetV1;
  readonly scope: StaticSelectionScopeV3;
}): string {
  const route = {
    routeId: input.route.id,
    pattern: input.route.pattern,
    segments: input.route.segments.map((segment): readonly [string, string] => [
      segment.kind,
      segment.value,
    ]),
    ancestorIds: input.routeAncestorIds,
    routeTreeIdentity: input.routeTreeIdentity,
    buildIdentity: input.buildIdentity,
  };

  if (input.scope.kind === "configured")
    return canonicalStaticVariantIdentityTextV3({
      route,
      params: input.params,
      inputs: input.inputs,
      renderTarget: input.renderTarget,
      scope: input.scope,
    });

  return canonicalStaticVariantIdentityTextV2({
    route,
    params: input.params,
    inputs: input.inputs,
    renderTarget: input.renderTarget,
    scope: input.scope,
  });
}

async function staticVariantId(
  identityText: string,
  scope: StaticSelectionScopeV3,
): Promise<string> {
  const salt =
    scope.kind === "configured" ? STATIC_VARIANT_HASH_SALT_V3 : STATIC_VARIANT_HASH_SALT_V2;

  return digestSha256Hex(salt + identityText);
}

/**
 * Match Project's serialized-manifest checksum for static route-tree correlation.
 *
 * This digest binds plan data to the supplied manifest representation. It does not authenticate
 * compiler output, native source bytes, or an installed owner.
 *
 * @param manifest Actual captured route manifest used by request matching.
 * @returns The existing `sha256-`-prefixed identity for its exact JSON UTF-8 representation.
 * @internal
 */
export async function manifestRouteTreeIdentity(manifest: RouteManifest): Promise<string> {
  const serialized = JSON.stringify(manifest);

  if (serialized === undefined)
    throw new TypeError("The selected route manifest has no JSON tree representation");

  return "sha256-" + (await digestSha256Hex(serialized));
}

async function digestSha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function staticGraphText(value: unknown): string {
  const text = JSON.stringify(captureStaticIdentityGraphV1(value));

  if (text === undefined) throw new TypeError("The static selection identity has no graph text");

  return text;
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) return false;

  return true;
}

function nonEmpty(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError("The " + label + " is empty");

  return value;
}
