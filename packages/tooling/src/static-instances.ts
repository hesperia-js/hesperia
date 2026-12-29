import { createHash } from "node:crypto";
import { resolve as resolvePath } from "node:path";
import { matchRoute, type Route, type RouteManifest, type RouteNode } from "hesperia/routing";
import type { RouteResumeCarrierV3 } from "hesperia/runtime";
import type { ConcreteRoutePlan } from "@hesperia/hosting";
import {
  STATIC_VARIANT_HASH_SALT_V3,
  canonicalStaticVariantIdentityTextV2,
  canonicalStaticVariantIdentityTextV3,
  captureStaticIdentityGraphV1,
} from "@hesperia/hosting/internal";
import { resolvedStaticSsgPlan, type RoutePlanResolution } from "./route-plan.ts";

export { captureStaticIdentityGraphV1 } from "@hesperia/hosting/internal";
export type {
  StaticIdentityGraphObjectV1,
  StaticIdentityGraphPropertyV1,
  StaticIdentityGraphV1,
  StaticIdentityGraphValueV1,
} from "@hesperia/hosting/internal";

const URL_BASE = "https://hesperia.invalid";

/** Generation inputs retained as a separate readonly record. */
export type StaticInputsV1 = Route.StaticInputs;

/** URL query values, with repeated values kept in their supplied order. */
export type StaticSearchV1 = Route.StaticSearch;

/** One statically enumerated route row. The row is never flattened into the query or input record. */
export type StaticEntryRowV1<Inputs extends StaticInputsV1 = StaticInputsV1> = Route.StaticEntryRow<
  string,
  Inputs
>;

/** The existing complete SSG plan tuple selected by route policy resolution. */
export type StaticSsgRenderTargetV1 = Extract<ConcreteRoutePlan, { readonly producer: "ssg" }>;

/** One scanner-derived route parameter and its path segment form. */
export interface StaticParameterV1 {
  /** Parameter name from the selected route node. */
  readonly name: string;
  /** Whether the parameter is scalar or consumes zero-or-more path segments. */
  readonly kind: "param" | "optional" | "rest" | "optional-rest";
}

/** Authored or inferred type-origin location retained with row-field metadata. */
export interface StaticTypeOriginV1 {
  /** Whether the field comes from a property declaration or an inferred return row. */
  readonly kind: "property" | "inferred";
  /** Authored source file that supplies the field's type origin. */
  readonly filename: string;
  /** Exact source range for the type origin. */
  readonly span: StaticSourceSpanV1;
}

/** A source range used to correlate compiler-captured row metadata. */
export interface StaticSourceSpanV1 {
  /** Inclusive start offset. */
  readonly start: number;
  /** Exclusive end offset. */
  readonly end: number;
}

/** One checked field in a closed search or input record. */
export interface StaticRowFieldV1 {
  /** Exact property name in the corresponding search or input record. */
  readonly name: string;
  /** Whether the field must be present in each resolved row. */
  readonly required: boolean;
  /** Source-only type origin; the native Type and Symbol stay in the checking session. */
  readonly typeOrigin: StaticTypeOriginV1;
}

/** Search or input record whose complete field set was captured. */
export interface StaticClosedRowShapeV1 {
  /** Closed shape discriminator. */
  readonly kind: "closed";
  /** Every field admitted by this row shape, including an empty list. */
  readonly fields: readonly StaticRowFieldV1[];
}

/** Search or input record whose field set could not be proven closed. */
export interface StaticOpenRowShapeV1 {
  /** Open shape discriminator. */
  readonly kind: "open";
  /** Reason exact fields could not be captured. */
  readonly reason: "index-signature" | "any" | "unknown" | "unresolved" | "non-record";
}

/** Closed or open native row-shape evidence. Open is distinct from closed-empty. */
export type StaticRowShapeV1 = StaticClosedRowShapeV1 | StaticOpenRowShapeV1;

/** Scanner parameters and independent native row shapes for search and inputs. */
export interface StaticDeclaredDimensionsV1 {
  /** Path parameters derived from the selected scanner RouteNode. */
  readonly parameters: readonly StaticParameterV1[];
  /** Native checked row shape for URL search values. */
  readonly search: StaticRowShapeV1;
  /** Native checked row shape for generation inputs. */
  readonly inputs: StaticRowShapeV1;
}

/** Explicit variation source that binds an input to one URL query field. */
export interface StaticQueryVariationSourceV1 {
  /** Source kind discriminator. */
  readonly kind: "query";
  /** Exact search field name. */
  readonly name: string;
}

/** Explicit variation source naming a normalized HTTP header. */
export interface StaticHeaderVariationSourceV1 {
  /** Source kind discriminator. */
  readonly kind: "header";
  /** Header field name, normalized to lowercase during resolution. */
  readonly name: string;
}

/** Explicit variation source naming a case-sensitive cookie field. */
export interface StaticCookieVariationSourceV1 {
  /** Source kind discriminator. */
  readonly kind: "cookie";
  /** Exact cookie name. */
  readonly name: string;
}

/** Explicit variation source that uses only its resolved input value. */
export interface StaticInputVariationSourceV1 {
  /** Source kind discriminator. */
  readonly kind: "input";
}

/** One explicit query, header, cookie, or direct-input variation source. */
export type StaticVariationSourceV1 =
  | StaticQueryVariationSourceV1
  | StaticHeaderVariationSourceV1
  | StaticCookieVariationSourceV1
  | StaticInputVariationSourceV1;

/** Explicitly captured absence of a default value. */
export interface StaticDefaultAbsentV1 {
  /** Absence discriminator. */
  readonly kind: "absent";
}

/** Explicitly captured default value. Undefined is retained as a value. */
export interface StaticDefaultValuePresentV1 {
  /** Value discriminator. */
  readonly kind: "value";
  /** Exact captured default value. */
  readonly value: unknown;
}

/** Captured default state for one explicit variation mapping. */
export type StaticDefaultValueV1 = StaticDefaultAbsentV1 | StaticDefaultValuePresentV1;

/** One explicit input mapping and its post-default requiredness. */
export interface StaticVariationV1 {
  /** Exact generation-input field name. */
  readonly inputName: string;
  /** Explicit source; same-name fields are never bound implicitly. */
  readonly source: StaticVariationSourceV1;
  /** Whether resolution must produce this variation after defaults are applied. */
  readonly required: boolean;
  /** Authored or compiler-captured default state. */
  readonly defaultValue: StaticDefaultValueV1;
}

/** Explicit variation mappings and defaults, separate from native row-shape facts. */
export interface StaticDeclaredMappingsV1 {
  /** Explicit mappings only; an empty list proves no mapping was captured. */
  readonly variations: readonly StaticVariationV1[];
}

/** One own entries declaration located by the route analyzer. */
export interface StaticEntriesDeclarationRecordV1 {
  /** Authored route file containing the entries member. */
  readonly filename: string;
  /** Exact source range for the complete member declaration. */
  readonly span: StaticSourceSpanV1;
}

/** Raw source projection of own entries declaration presence. */
export interface StaticEntriesDeclarationV1 {
  /** Projection schema version. */
  readonly version: 1;
  /** Every own member declaration, including duplicates; empty is proved absence. */
  readonly declarations: readonly StaticEntriesDeclarationRecordV1[];
}

/** Scanner-proved absence of a route declaration file. */
export interface ScannerAbsentEntriesV1 {
  /** Absence discriminator; no filename, digest, or fabricated source range exists. */
  readonly kind: "scanner-absent";
  /** Scanner route identity with no own +route declaration. */
  readonly routeId: string;
}

/** Analyzer projection for a scanner-selected +route file. */
export interface AnalyzedEntriesDeclarationV1 {
  /** Analysis discriminator for a real authored route source. */
  readonly kind: "analyzed";
  /** Scanner route identity that owns this +route file. */
  readonly routeId: string;
  /** Authored route filename selected by the scanner. */
  readonly routeFilename: string;
  /** Source digest retained for correlation only. */
  readonly sourceDigest: string;
  /** Raw route analyzer projection; this does not prove native callability. */
  readonly entries: StaticEntriesDeclarationV1;
}

/** Explicit scanner absence or analyzed source projection. */
export type StaticEntriesDeclarationCaptureV1 =
  | ScannerAbsentEntriesV1
  | AnalyzedEntriesDeclarationV1;

/** Correlation labels paired by Project with retained same-session native evidence. */
export interface StaticEntriesCaptureV1 {
  /** Capture record version. */
  readonly version: 1;
  /** Scanner route that owns this entries function. */
  readonly producingRouteId: string;
  /** Authored +route file containing the entries property. */
  readonly routeFilename: string;
  /** Route source digest retained for correlation only. */
  readonly sourceDigest: string;
  /** Authored entries property range. */
  readonly declarationSpan: StaticSourceSpanV1;
  /** Generated virtual importer path used in the checked source population. */
  readonly generatedArtifactPath: string;
  /** Authored route member name. */
  readonly exportName: "entries";
  /** Exact resolved filename retained by the checker owner. */
  readonly resolvedFilename: string;
  /** Resolved source digest retained for correlation only. */
  readonly resolvedSourceDigest: string;
}

/** Checked absence that can produce a singleton only for closed zero dimensions. */
export interface ImplicitStaticSingletonV1 {
  /** Selection discriminator. */
  readonly kind: "implicit-singleton";
  /** Analyzer-proved absence projection and route source correlation. */
  readonly declaration: StaticEntriesDeclarationCaptureV1;
}

/** One explicit entries declaration joined to its native checker evidence by Project. */
export interface CapturedStaticEntriesV1 {
  /** Selection discriminator. */
  readonly kind: "captured";
  /** Analyzer projection from the leaf's own +route file. */
  readonly declaration: AnalyzedEntriesDeclarationV1;
  /** Correlation labels paired with the retained native result. */
  readonly capture: StaticEntriesCaptureV1;
}

/** Explicit selection state for entries; missing or unproved metadata has no success state. */
export type StaticEntriesSelectionV1 = ImplicitStaticSingletonV1 | CapturedStaticEntriesV1;

/** One route selected for the complete SSG tuple in the current compiled route tree. */
export interface CompiledSsgRouteV1 {
  /** Compiled route record version. */
  readonly version: 1;
  /** Exact scanner node identity; this is also the current page identity. */
  readonly routeId: string;
  /** Actual leaf object from the one captured RouteManifest. */
  readonly route: RouteNode;
  /** Identity of the captured route tree shared by server and resume compilation. */
  readonly routeTreeIdentity: string;
  /** Identity of the compiled build containing the route. */
  readonly buildIdentity: string;
  /** Existing policy resolution; this module only narrows its selected SSG result. */
  readonly planResolution: RoutePlanResolution;
  /** Scanner parameters and independent native search/input row shapes. */
  readonly dimensions: StaticDeclaredDimensionsV1;
  /** Explicit source mappings and defaults; never inferred from field names. */
  readonly mappings: StaticDeclaredMappingsV1;
  /** Analyzer projection plus Project-joined capture labels. */
  readonly entries: StaticEntriesSelectionV1;
}

/** Standalone storage partition identity carried as metadata, not authority. */
export interface StaticPartitionV1 {
  /** Shared or private partition discriminator. */
  readonly kind: "shared" | "private";
  /** Actual selected provider partition ID. */
  readonly partitionId: string;
}

/** Projection of configured identity supplied by the selected issuer. */
export interface StaticConfigurationProjectionV1 {
  /** Configured application ID. */
  readonly applicationId: string;
  /** Configured publication ID. */
  readonly publicationId: string;
  /** Configured storage partition ID. */
  readonly partitionId: string;
  /** Configured publication revision. */
  readonly publicationRevision: string | number;
}

/** Configured partition representation used by the configured v3 identity. */
export interface StaticConfiguredPartitionV3 {
  /** Configured partition ID carried as identity metadata. */
  readonly partitionId: string;
}

/** Configured target scope copied from the selected issuer without a privacy-kind guess. */
export interface StaticConfiguredScopeV3 {
  /** Scope discriminator. */
  readonly kind: "configured";
  /** Existing configured scope key. */
  readonly scopeKey: string;
  /** Actual selected configuration projection. */
  readonly configuration: StaticConfigurationProjectionV1;
  /** Selected partition ID from the configured scope. */
  readonly partition: StaticConfiguredPartitionV3;
}

/** Standalone build scope with an explicit partition. */
export interface StaticStandaloneScopeV1 {
  /** Scope discriminator. */
  readonly kind: "standalone";
  /** Actual compiled build identity. */
  readonly buildIdentity: string;
  /** Explicit selected partition. */
  readonly partition: StaticPartitionV1;
}

/** Standalone v1 or configured v3 target scope; neither record grants provider authority. */
export type StaticVariantScopeV3 = StaticStandaloneScopeV1 | StaticConfiguredScopeV3;

/** Versionless canonical target identity derived from the selected row tuple. */
export interface ResolvedStaticVariantV1 {
  /** Current page identity, mapped from the scanner route ID. */
  readonly pageId: string;
  /** Exact scanner route node identity. */
  readonly routeId: string;
  /** Stable digest of the complete canonical variant tuple. */
  readonly variantId: string;
  /** Existing complete SSG plan selected by route policy resolution. */
  readonly renderTarget: StaticSsgRenderTargetV1;
}

/**
 * Canonical Stage 1 instance metadata. It does not establish a native target, generation start,
 * Hosting entry association, publication authority or generated output.
 */
export interface ResolvedStaticInstanceV1 {
  /** Instance record version. */
  readonly version: 1;
  /** Canonical mounted route request used by the existing resume carrier. */
  readonly route: RouteResumeCarrierV3["request"];
  /** Actual resolved input record; passive nested values retain their references. */
  readonly inputs: Readonly<Record<string, unknown>>;
  /** Canonical page/route/variant identity and selected SSG tuple. */
  readonly variant: ResolvedStaticVariantV1;
  /** Explicit target scope metadata; it does not grant authority. */
  readonly scope: StaticVariantScopeV3;
  /** Scanner leaf node identity. */
  readonly routeNodeId: string;
  /** Actual root-to-leaf route ancestry from the round-trip match. */
  readonly routeAncestorIds: readonly string[];
  /** Captured route-tree identity used for this resolved route. */
  readonly routeTreeIdentity: string;
  /** Compiled build identity used for this resolved route. */
  readonly buildIdentity: string;
  /** Canonical unmounted application-relative route pathname used for logical collision checks; no physical file path is established. */
  readonly destinationPath: string;
}

/** All canonical instances selected by one finite prebuild collection. */
export type StaticInstanceCollectionV1 = readonly ResolvedStaticInstanceV1[];

/** Inputs for resolving one already enumerated or on-demand row. */
export interface ResolveStaticInstanceInputV1<Inputs extends StaticInputsV1 = StaticInputsV1> {
  /** Exact captured manifest used for route selection and URL round-trip matching. */
  readonly manifest: RouteManifest;
  /** Qualified SSG route record selected by Project. */
  readonly route: CompiledSsgRouteV1;
  /** Complete actual row supplied by the entries operation or on-demand owner. */
  readonly row: StaticEntryRowV1<Inputs>;
  /** Explicit selected build/configuration scope and partition. */
  readonly scope: StaticVariantScopeV3;
  /** Single canonical application mount supplied by the selected build. */
  readonly canonicalMount: string;
}

/** Inputs for validating a complete finite route-row collection before dispatch. */
type ResolveStaticInstanceUnknownRowInputV1 = Omit<ResolveStaticInstanceInputV1, "row"> & {
  readonly row: unknown;
};

export interface CollectStaticInstancesInputV1 {
  /** Exact captured manifest used for every route round trip. */
  readonly manifest: RouteManifest;
  /** Only routes with an already selected complete SSG plan. */
  readonly routes: readonly CompiledSsgRouteV1[];
  /** One key for each invoked entries function, including explicit empty results. */
  readonly rowsByRoute: ReadonlyMap<string, readonly unknown[]>;
  /** Explicit selected build/configuration scope and partition. */
  readonly scope: StaticVariantScopeV3;
  /** Single canonical application mount supplied by the selected build. */
  readonly canonicalMount: string;
  /** Caller-supplied canonical application-relative paths reserved for logical collision checks. */
  readonly reservedDestinations?: readonly string[];
}

/**
 * Resolve one complete row for prebuild or on-demand generation with the same canonical identity.
 *
 * This validates the scanner route, native row shapes, explicit mappings, selected SSG result,
 * mounted href and matchRoute round trip. It receives the row itself and never invokes entries.
 * The result contains canonical metadata and does not grant runtime or provider authority.
 *
 * @param input Captured route inputs and one complete actual row.
 * @returns The canonical versionless variant and Stage 1 route instance metadata.
 * @throws TypeError when route policy, dimensions, mappings, values or URL round-trip are invalid.
 */
export function resolveStaticInstanceV1<Inputs extends StaticInputsV1 = StaticInputsV1>(
  input: ResolveStaticInstanceInputV1<Inputs>,
): ResolvedStaticInstanceV1;
export function resolveStaticInstanceV1(
  input: ResolveStaticInstanceUnknownRowInputV1,
): ResolvedStaticInstanceV1;
export function resolveStaticInstanceV1(
  input: ResolveStaticInstanceUnknownRowInputV1,
): ResolvedStaticInstanceV1 {
  const route = validateCompiledRoute(input.manifest, input.route);
  const renderTarget = resolvedStaticSsgPlan(route.planResolution);

  if (!renderTarget)
    throw new TypeError("A static instance requires one already resolved complete SSG route plan");

  const dimensions = readDimensions(route.dimensions, route.route);
  const mappings = readMappings(route.mappings, dimensions);

  readEntriesSelection(route.entries, route.routeId, route.route.files.route);
  const scope = snapshotScope(input.scope, route.buildIdentity);
  const canonicalMount = normalizeCanonicalMount(input.canonicalMount);
  const values = resolveRowValues(input.row, dimensions, mappings);
  const localPath = formatRoutePath(route.route, values.params);
  const mountedPath = mountPath(canonicalMount, localPath);
  const querySearch = formatSearch(values.search);
  const href = mountedPath + querySearch;
  const mountedURL = new URL(href, URL_BASE);

  if (
    mountedURL.origin !== URL_BASE ||
    mountedURL.pathname !== mountedPath ||
    mountedURL.search !== querySearch ||
    mountedURL.hash.length !== 0
  )
    throw new TypeError("The static route URL changed during platform URL parsing");

  const matchURL = new URL(mountedURL.href);

  matchURL.pathname =
    canonicalMount === "/"
      ? mountedPath
      : mountedPath === canonicalMount
        ? "/"
        : mountedPath.slice(canonicalMount.length);

  const matched = matchRoute(input.manifest, matchURL);

  if (!matched || matched.leaf.id !== route.routeId)
    throw new TypeError("The canonical static URL does not round trip to its selected route");

  if (!sameParams(values.params, matched.params))
    throw new TypeError("The canonical static URL does not round trip to its selected parameters");

  const routeAncestorIds = Object.freeze(matched.chain.map((node) => node.id));
  const request: RouteResumeCarrierV3["request"] = Object.freeze({
    href,
    mountPath: canonicalMount,
    routeId: route.routeId,
    params: matched.params,
    querySearch,
  });
  const inputs = values.inputs;
  const identityRoute = {
    routeId: route.routeId,
    pattern: route.route.pattern,
    segments: route.route.segments.map((segment): readonly [string, string] => [
      segment.kind,
      segment.value,
    ]),
    ancestorIds: routeAncestorIds,
    routeTreeIdentity: route.routeTreeIdentity,
    buildIdentity: route.buildIdentity,
  };
  const identityText =
    scope.kind === "configured"
      ? canonicalStaticVariantIdentityTextV3({
          route: identityRoute,
          params: request.params,
          inputs,
          renderTarget,
          scope,
        })
      : canonicalStaticVariantIdentityTextV2({
          route: identityRoute,
          params: request.params,
          inputs,
          renderTarget,
          scope,
        });
  const variantId = createHash("sha256")
    .update(
      scope.kind === "configured" ? STATIC_VARIANT_HASH_SALT_V3 : "hesperia-static-variant-v2\\0",
    )
    .update(identityText)
    .digest("hex");
  const variant: ResolvedStaticVariantV1 = Object.freeze({
    pageId: route.routeId,
    routeId: route.routeId,
    variantId,
    renderTarget,
  });

  return Object.freeze({
    version: 1 as const,
    route: request,
    inputs,
    variant,
    scope,
    routeNodeId: route.routeId,
    routeAncestorIds,
    routeTreeIdentity: route.routeTreeIdentity,
    buildIdentity: route.buildIdentity,
    destinationPath: localPath,
  });
}

/**
 * Validate one complete finite entries result per selected route before generation is dispatched.
 *
 * Checked absent entries produce one row only when the route has no path parameters and its search,
 * inputs and explicit mappings are all closed-empty. Captured entries remain invoked even when their
 * finite result is empty. This function invokes no authored callback and grants no generation authority.
 *
 * @param input Captured routes, already resolved rows, target scope and caller-supplied reserved logical paths.
 * @returns All canonical Stage 1 instances, in route and authored row order.
 * @throws TypeError for unqualified absence, missing entry results, duplicate variants or reserved path conflicts.
 */
export function collectStaticInstancesV1(
  input: CollectStaticInstancesInputV1,
): StaticInstanceCollectionV1 {
  if (!(input.rowsByRoute instanceof Map))
    throw new TypeError("Static entries results must be keyed by a native Map");

  if (!Array.isArray(input.routes)) throw new TypeError("Compiled SSG routes must be an array");

  const routeIds = new Set<string>();
  const knownRouteIds = new Set<string>();
  const variantIds = new Set<string>();
  const reserved = new Set(
    (input.reservedDestinations ?? []).map((value) => canonicalReservedPath(value)),
  );
  const result: ResolvedStaticInstanceV1[] = [];

  for (const compiledRoute of input.routes) {
    const route = validateCompiledRoute(input.manifest, compiledRoute);

    if (routeIds.has(route.routeId))
      throw new TypeError("The static route collection repeats route " + route.routeId);

    routeIds.add(route.routeId);
    knownRouteIds.add(route.routeId);

    const dimensionShape = readDimensions(route.dimensions, route.route);
    const mappings = readMappings(route.mappings, dimensionShape);
    const declaration = readEntriesSelection(route.entries, route.routeId, route.route.files.route);
    const hasRows: boolean = Map.prototype.has.call(input.rowsByRoute, route.routeId);
    const rows: unknown = Map.prototype.get.call(input.rowsByRoute, route.routeId);
    let selectedRows: readonly unknown[];

    if (declaration.kind === "implicit-singleton") {
      if (hasRows)
        throw new TypeError("A proved implicit singleton must not invoke an entries function");

      if (
        dimensionShape.parameters.length !== 0 ||
        !isClosedEmpty(dimensionShape.search) ||
        !isClosedEmpty(dimensionShape.inputs) ||
        mappings.variations.length !== 0
      )
        throw new TypeError(
          "An implicit singleton requires closed-empty search and input dimensions",
        );

      selectedRows = [
        Object.freeze({
          params: Object.freeze({}),
          search: Object.freeze({}),
          inputs: Object.freeze({}),
        }),
      ];
    } else {
      if (!hasRows || !isUnknownArray(rows))
        throw new TypeError("The captured entries function has no completed finite row array");

      selectedRows = snapshotStaticEntryRows(rows);
    }

    for (let rowIndex = 0; rowIndex < selectedRows.length; rowIndex++) {
      const row = selectedRows[rowIndex]!;
      const instance = resolveStaticInstanceV1({
        manifest: input.manifest,
        route,
        row,
        scope: input.scope,
        canonicalMount: input.canonicalMount,
      });

      if (variantIds.has(instance.variant.variantId))
        throw new TypeError(
          "The static entries result repeats canonical variant " + instance.variant.variantId,
        );

      variantIds.add(instance.variant.variantId);

      if (reserved.has(instance.destinationPath))
        throw new TypeError(
          "A static route path collides with a supplied reserved logical path " +
            instance.destinationPath,
        );

      result.push(instance);
    }
  }

  for (const routeId of Map.prototype.keys.call(input.rowsByRoute) as IterableIterator<unknown>) {
    if (typeof routeId !== "string" || !knownRouteIds.has(routeId))
      throw new TypeError("Static rows were supplied for an unselected route " + String(routeId));
  }

  return Object.freeze(result);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function snapshotStaticEntryRows(value: readonly unknown[]): readonly unknown[] {
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  const length = lengthDescriptor?.value;

  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0)
    throw new TypeError("The captured entries row array has an invalid length");

  const rows: unknown[] = [];

  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor || !("value" in descriptor))
      throw new TypeError("The captured entries row array must contain dense data rows");

    rows.push(descriptor.value);
  }

  return Object.freeze(rows);
}

function validateCompiledRoute(
  manifest: RouteManifest,
  route: CompiledSsgRouteV1,
): CompiledSsgRouteV1 {
  if (route.version !== 1 || typeof route.routeId !== "string" || route.route.id !== route.routeId)
    throw new TypeError("The compiled SSG route identity does not match its scanner node");

  if (
    manifest.routes.filter((candidate) => candidate.id === route.routeId).length !== 1 ||
    !manifest.routes.includes(route.route)
  )
    throw new TypeError(
      "The compiled SSG route is not the unique selected node in the captured manifest",
    );

  nonEmpty(route.routeTreeIdentity, "routeTreeIdentity");
  nonEmpty(route.buildIdentity, "buildIdentity");
  return route;
}

function readEntriesSelection(
  selection: StaticEntriesSelectionV1,
  routeId: string,
  routeFilename: string | undefined,
): StaticEntriesSelectionV1 {
  const value = asDataRecord(selection, "entries selection");

  if (value.kind !== "implicit-singleton" && value.kind !== "captured")
    throw new TypeError("The entries selection is unqualified");

  const declaration = readDeclarationCapture(value.declaration, routeId, routeFilename);

  if (value.kind === "implicit-singleton") {
    if (declaration.kind === "analyzed" && declaration.entries.declarations.length !== 0)
      throw new TypeError("An implicit singleton has an authored entries declaration");

    return Object.freeze({ kind: "implicit-singleton" as const, declaration });
  }

  if (declaration.kind !== "analyzed")
    throw new TypeError("Captured entries require the leaf's own analyzed +route declaration");

  if (declaration.entries.declarations.length !== 1)
    throw new TypeError(
      "A captured entries selection does not have one unique authored declaration",
    );

  const capture = asDataRecord(value.capture, "entries native capture");
  const captureRouteFilename = nonEmpty(capture.routeFilename, "entries capture route filename");
  const sourceDigest = nonEmpty(capture.sourceDigest, "entries capture source digest");
  const generatedArtifactPath = nonEmpty(
    capture.generatedArtifactPath,
    "entries generated artifact path",
  );
  const resolvedFilename = nonEmpty(capture.resolvedFilename, "entries resolved filename");
  const resolvedSourceDigest = nonEmpty(
    capture.resolvedSourceDigest,
    "entries resolved source digest",
  );
  const span = asDataRecord(capture.declarationSpan, "entries native declaration span");

  assertExactRecordKeys(span, ["start", "end"], "entries native declaration span");
  const only = declaration.entries.declarations[0]!;

  if (
    capture.version !== 1 ||
    capture.producingRouteId !== routeId ||
    resolvePath(captureRouteFilename) !== resolvePath(declaration.routeFilename) ||
    sourceDigest !== declaration.sourceDigest ||
    capture.exportName !== "entries" ||
    span.start !== only.span.start ||
    span.end !== only.span.end
  )
    throw new TypeError(
      "The entries correlation labels do not match the selected authored declaration",
    );

  return Object.freeze({
    kind: "captured" as const,
    declaration,
    capture: Object.freeze({
      version: 1 as const,
      producingRouteId: routeId,
      routeFilename: declaration.routeFilename,
      sourceDigest: declaration.sourceDigest,
      declarationSpan: Object.freeze({ start: only.span.start, end: only.span.end }),
      generatedArtifactPath,
      exportName: "entries" as const,
      resolvedFilename,
      resolvedSourceDigest,
    }),
  });
}

function readDeclarationCapture(
  value: unknown,
  routeId: string,
  routeFilename: string | undefined,
): StaticEntriesDeclarationCaptureV1 {
  const capture = asDataRecord(value, "entries declaration capture");
  const capturedRouteId = capture.routeId;

  if (typeof capturedRouteId !== "string" || capturedRouteId !== routeId)
    throw new TypeError("The entries declaration capture does not match its scanner route");

  if (routeFilename === undefined) {
    assertExactRecordKeys(capture, ["kind", "routeId"], "scanner-absent entries projection");

    if (capture.kind !== "scanner-absent")
      throw new TypeError("A route without +route must carry explicit scanner absence");

    return Object.freeze({ kind: "scanner-absent" as const, routeId });
  }

  assertExactRecordKeys(
    capture,
    ["kind", "routeId", "routeFilename", "sourceDigest", "entries"],
    "analyzed entries declaration capture",
  );
  const capturedRouteFilename = capture.routeFilename;
  const sourceDigest = capture.sourceDigest;

  if (
    capture.kind !== "analyzed" ||
    typeof capturedRouteFilename !== "string" ||
    resolvePath(capturedRouteFilename) !== resolvePath(routeFilename) ||
    typeof sourceDigest !== "string" ||
    sourceDigest.length === 0
  )
    throw new TypeError("The analyzed entries declaration does not match its scanner route");

  const projection = asDataRecord(capture.entries, "entries declaration projection");

  assertExactRecordKeys(projection, ["version", "declarations"], "entries declaration projection");

  if (projection.version !== 1 || !Array.isArray(projection.declarations))
    throw new TypeError("The entries declaration projection is not a version 1 result");

  const declarations = projection.declarations.map((item: unknown) => {
    const declaration = asDataRecord(item, "entries declaration");

    assertExactRecordKeys(declaration, ["filename", "span"], "entries declaration");
    const span = asDataRecord(declaration.span, "entries declaration span");

    assertExactRecordKeys(span, ["start", "end"], "entries declaration span");

    if (
      declaration.filename !== capturedRouteFilename ||
      !Number.isSafeInteger(span.start) ||
      !Number.isSafeInteger(span.end) ||
      (span.start as number) < 0 ||
      (span.end as number) <= (span.start as number)
    )
      throw new TypeError("The entries declaration has an invalid source identity or span");

    return Object.freeze({
      filename: capturedRouteFilename,
      span: Object.freeze({ start: span.start as number, end: span.end as number }),
    });
  });

  if (
    new Set(declarations.map((item) => item.span.start + ":" + item.span.end)).size !==
    declarations.length
  )
    throw new TypeError("The entries projection repeats an authored declaration span");

  return Object.freeze({
    kind: "analyzed" as const,
    routeId,
    routeFilename: capturedRouteFilename,
    sourceDigest,
    entries: Object.freeze({ version: 1 as const, declarations: Object.freeze(declarations) }),
  });
}

function readDimensions(
  value: StaticDeclaredDimensionsV1,
  route: RouteNode,
): StaticDeclaredDimensionsV1 {
  const record = asDataRecord(value, "static dimensions");

  assertExactRecordKeys(record, ["parameters", "search", "inputs"], "static dimensions");

  if (!Array.isArray(record.parameters))
    throw new TypeError("Static dimensions require a parameter array");

  const routeParameters = new Map<string, StaticParameterV1["kind"]>();

  for (const segment of route.segments) {
    if (segment.kind === "static") continue;

    if (routeParameters.has(segment.value))
      throw new TypeError("The scanner route repeats parameter " + segment.value);

    routeParameters.set(segment.value, segment.kind);
  }

  const parameters: StaticParameterV1[] = record.parameters.map((item: unknown) => {
    const parameter = asDataRecord(item, "static parameter");

    assertExactRecordKeys(parameter, ["name", "kind"], "static parameter");

    if (
      typeof parameter.name !== "string" ||
      parameter.name.length === 0 ||
      !["param", "optional", "rest", "optional-rest"].includes(String(parameter.kind))
    )
      throw new TypeError("A static parameter declaration is malformed");

    return Object.freeze({
      name: parameter.name,
      kind: parameter.kind as StaticParameterV1["kind"],
    });
  });

  const seenParameters = new Set<string>();

  for (const parameter of parameters) {
    if (seenParameters.has(parameter.name))
      throw new TypeError("Static dimensions repeat parameter " + parameter.name);

    seenParameters.add(parameter.name);

    if (routeParameters.get(parameter.name) !== parameter.kind)
      throw new TypeError(
        "Static parameter dimensions differ from the scanner route " + parameter.name,
      );
  }

  if (seenParameters.size !== routeParameters.size)
    throw new TypeError("Static dimensions do not describe every scanner route parameter");

  return Object.freeze({
    parameters: Object.freeze(parameters),
    search: readRowShape(record.search, "search dimensions"),
    inputs: readRowShape(record.inputs, "input dimensions"),
  });
}

function readRowShape(value: unknown, label: string): StaticRowShapeV1 {
  const shape = asDataRecord(value, label);

  assertExactRecordKeys(
    shape,
    shape.kind === "open" ? ["kind", "reason"] : ["kind", "fields"],
    label,
  );

  if (shape.kind === "open") {
    const reason = shape.reason;

    if (
      reason === "index-signature" ||
      reason === "any" ||
      reason === "unknown" ||
      reason === "unresolved" ||
      reason === "non-record"
    )
      return Object.freeze({ kind: "open" as const, reason });

    throw new TypeError(label + " has an unknown open-shape reason");
  }

  if (shape.kind !== "closed" || !Array.isArray(shape.fields))
    throw new TypeError(label + " must be a closed or open row shape");

  const names = new Set<string>();
  const fields: StaticRowFieldV1[] = shape.fields.map((item: unknown) => {
    const field = asDataRecord(item, label + " field");

    assertExactRecordKeys(field, ["name", "required", "typeOrigin"], label + " field");
    if (typeof field.name !== "string") throw new TypeError(label + " field name must be a string");
    const name = field.name;

    if (names.has(name)) throw new TypeError(label + " repeats field " + name);
    names.add(name);
    const required = field.required;

    if (typeof required !== "boolean")
      throw new TypeError(label + " field required flag must be boolean");

    const origin = asDataRecord(field.typeOrigin, label + " field type origin");

    assertExactRecordKeys(origin, ["kind", "filename", "span"], label + " field type origin");

    if (origin.kind !== "property" && origin.kind !== "inferred")
      throw new TypeError(label + " field type origin kind is invalid");

    const filename = nonEmpty(origin.filename, label + " field type origin filename");
    const span = asDataRecord(origin.span, label + " field type origin span");

    assertExactRecordKeys(span, ["start", "end"], label + " field type origin span");

    if (
      !Number.isSafeInteger(span.start) ||
      !Number.isSafeInteger(span.end) ||
      (span.start as number) < 0 ||
      (span.end as number) <= (span.start as number)
    )
      throw new TypeError(label + " field type origin span is invalid");

    return Object.freeze({
      name,
      required,
      typeOrigin: Object.freeze({
        kind: origin.kind,
        filename,
        span: Object.freeze({ start: span.start as number, end: span.end as number }),
      }),
    });
  });

  return Object.freeze({ kind: "closed" as const, fields: Object.freeze(fields) });
}

function isClosedEmpty(shape: StaticRowShapeV1): boolean {
  return shape.kind === "closed" && shape.fields.length === 0;
}

function readMappings(
  value: StaticDeclaredMappingsV1,
  dimensions: StaticDeclaredDimensionsV1,
): StaticDeclaredMappingsV1 {
  const record = asDataRecord(value, "static mappings");

  assertExactRecordKeys(record, ["variations"], "static mappings");

  if (!Array.isArray(record.variations))
    throw new TypeError("Static mappings require a variation array");

  const inputFields =
    dimensions.inputs.kind === "closed"
      ? new Set(dimensions.inputs.fields.map((field) => field.name))
      : undefined;
  const searchFields =
    dimensions.search.kind === "closed"
      ? new Set(dimensions.search.fields.map((field) => field.name))
      : undefined;
  const seenInputs = new Set<string>();
  const seenSources = new Set<string>();
  const variations: StaticVariationV1[] = record.variations.map((item: unknown) => {
    const variation = asDataRecord(item, "static variation mapping");

    assertExactRecordKeys(
      variation,
      ["inputName", "source", "required", "defaultValue"],
      "static variation mapping",
    );

    if (typeof variation.inputName !== "string")
      throw new TypeError("A variation inputName must be a string");

    const inputName = variation.inputName;

    if (seenInputs.has(inputName)) throw new TypeError("Static mappings repeat input " + inputName);
    seenInputs.add(inputName);

    if (inputFields && !inputFields.has(inputName))
      throw new TypeError("A static mapping names no declared input field " + inputName);

    const source = asDataRecord(variation.source, "static mapping source");

    assertExactRecordKeys(
      source,
      source.kind === "input" ? ["kind"] : ["kind", "name"],
      "static mapping source",
    );
    let normalizedSource: StaticVariationSourceV1;

    if (source.kind === "input") normalizedSource = Object.freeze({ kind: "input" as const });
    else if (
      (source.kind === "query" || source.kind === "header" || source.kind === "cookie") &&
      typeof source.name === "string" &&
      (source.kind === "query" || source.name.length > 0)
    ) {
      const name = source.kind === "header" ? normalizeHeaderName(source.name) : source.name;

      if (source.kind === "query" && searchFields && !searchFields.has(name))
        throw new TypeError("A static query mapping names no declared search field " + name);

      const sourceIdentity = JSON.stringify([source.kind, name]);

      if (seenSources.has(sourceIdentity))
        throw new TypeError("Static mappings repeat " + source.kind + " source " + name);

      seenSources.add(sourceIdentity);
      normalizedSource = Object.freeze({ kind: source.kind, name });
    } else throw new TypeError("A static mapping source is malformed");

    if (typeof variation.required !== "boolean")
      throw new TypeError("A static mapping required flag must be boolean");

    const defaultValue = asDataRecord(variation.defaultValue, "static mapping default");

    assertExactRecordKeys(
      defaultValue,
      defaultValue.kind === "absent" ? ["kind"] : ["kind", "value"],
      "static mapping default",
    );

    if (defaultValue.kind === "absent")
      return Object.freeze({
        inputName,
        source: normalizedSource,
        required: variation.required,
        defaultValue: Object.freeze({ kind: "absent" as const }),
      });

    if (defaultValue.kind !== "value" || !Object.hasOwn(defaultValue, "value"))
      throw new TypeError("A static mapping default is malformed");

    stableIdentityText(defaultValue.value);
    return Object.freeze({
      inputName,
      source: normalizedSource,
      required: variation.required,
      defaultValue: Object.freeze({ kind: "value" as const, value: defaultValue.value }),
    });
  });

  return Object.freeze({ variations: Object.freeze(variations) });
}

function normalizeHeaderName(value: string): string {
  assertCanonicalText(value, "header variation name");
  const name = value.toLowerCase();
  const punctuation = "!#$%&'*+-.^_|~";

  if (
    ![...name].every((character) => {
      const code = character.codePointAt(0)!;

      return (
        (code >= 48 && code <= 57) ||
        (code >= 97 && code <= 122) ||
        code === 96 ||
        punctuation.includes(character)
      );
    })
  )
    throw new TypeError("A header variation name is not a valid field name");

  return name;
}

function resolveRowValues(
  rowValue: unknown,
  dimensions: StaticDeclaredDimensionsV1,
  mappings: StaticDeclaredMappingsV1,
): {
  readonly params: Readonly<Record<string, string | readonly string[]>>;
  readonly search: StaticSearchV1;
  readonly inputs: Record<string, unknown>;
  readonly mappings: StaticDeclaredMappingsV1;
} {
  const row = asDataRecord(rowValue, "static entry row");
  const paramsRecord = asDataRecord(row.params, "entry params");
  const searchRecord = asDataRecord(row.search, "entry search");
  const inputsRecord = asDataRecord(row.inputs, "entry inputs");

  const parameterNames = new Set(dimensions.parameters.map((item) => item.name));

  assertOnlyRecordKeys(paramsRecord, parameterNames, "entry params");

  const normalizedParams: Record<string, string | readonly string[]> = Object.create(
    null,
  ) as Record<string, string | readonly string[]>;

  for (const parameter of dimensions.parameters) {
    const present =
      Object.hasOwn(paramsRecord, parameter.name) && paramsRecord[parameter.name] !== undefined;
    const value = present ? paramsRecord[parameter.name] : undefined;

    if (parameter.kind === "param") {
      normalizedParams[parameter.name] = routeParameter(value, parameter.name);
    } else if (parameter.kind === "optional") {
      if (present) normalizedParams[parameter.name] = routeParameter(value, parameter.name);
    } else if (parameter.kind === "rest") {
      normalizedParams[parameter.name] = routeRestParameter(value, parameter.name, false);
    } else if (present) {
      const rest = routeRestParameter(value, parameter.name, true);

      if (rest.length > 0) normalizedParams[parameter.name] = rest;
    }
  }

  const search = readStaticSearch(searchRecord, dimensions.search);
  const inputs = readStaticInputs(inputsRecord, dimensions.inputs);
  const resolved = applyStaticMappings(search, inputs, mappings, dimensions);

  return Object.freeze({
    params: Object.freeze(normalizedParams),
    search: Object.freeze(resolved.search) as StaticSearchV1,
    inputs: resolved.inputs,
    mappings,
  });
}

function readStaticSearch(
  value: Record<string, unknown>,
  shape: StaticRowShapeV1,
): Record<string, string | readonly string[]> {
  const fields = shape.kind === "closed" ? shape.fields : [];
  const allowed = new Set(fields.map((field) => field.name));

  if (shape.kind === "closed") assertOnlyRecordKeys(value, allowed, "entry search");

  const result: Record<string, string | readonly string[]> = Object.create(null) as Record<
    string,
    string | readonly string[]
  >;

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw new TypeError("A search field cannot use a symbol key");
    const item = value[key];

    if (item === undefined)
      throw new TypeError("A search field cannot be present with undefined: " + key);

    result[key] = readSearchValue(item, key);
  }

  return result;
}

function readStaticInputs(
  value: Record<string, unknown>,
  shape: StaticRowShapeV1,
): Record<string, unknown> {
  const fields = shape.kind === "closed" ? shape.fields : [];
  const allowed = new Set(fields.map((field) => field.name));

  if (shape.kind === "closed") assertOnlyRecordKeys(value, allowed, "entry inputs");

  stableIdentityText(value);
  return value;
}

function applyStaticMappings(
  search: Record<string, string | readonly string[]>,
  inputs: Record<string, unknown>,
  mappings: StaticDeclaredMappingsV1,
  dimensions: StaticDeclaredDimensionsV1,
): {
  readonly search: Record<string, string | readonly string[]>;
  readonly inputs: Record<string, unknown>;
} {
  let resolvedInputs = inputs;
  let copiedInputs = false;

  const setDefault = (name: string, value: unknown): void => {
    if (!copiedInputs) {
      resolvedInputs = copyInputRecordWithValue(resolvedInputs, name, value);
      copiedInputs = true;
      return;
    }

    Object.defineProperty(resolvedInputs, name, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  };

  for (const mapping of mappings.variations) {
    const hasInput = Object.hasOwn(resolvedInputs, mapping.inputName);
    let inputValue = hasInput ? resolvedInputs[mapping.inputName] : undefined;
    const hasDefault = mapping.defaultValue.kind === "value";
    const defaultValue = hasDefault ? mapping.defaultValue.value : undefined;

    if (mapping.source.kind !== "query") {
      if (!hasInput && hasDefault) {
        setDefault(mapping.inputName, defaultValue);
        inputValue = defaultValue;
      }

      if (!Object.hasOwn(resolvedInputs, mapping.inputName) && mapping.required)
        throw new TypeError("A required mapped input is missing " + mapping.inputName);

      if (
        (mapping.source.kind === "header" || mapping.source.kind === "cookie") &&
        Object.hasOwn(resolvedInputs, mapping.inputName) &&
        inputValue !== undefined &&
        typeof inputValue !== "string"
      )
        throw new TypeError(
          "A mapped " + mapping.source.kind + " value must be a string: " + mapping.inputName,
        );

      continue;
    }

    let hasSearch = Object.hasOwn(search, mapping.source.name);
    let searchValue = hasSearch ? search[mapping.source.name] : undefined;
    let hasResolvedInput = Object.hasOwn(resolvedInputs, mapping.inputName);

    if (hasDefault && !hasResolvedInput && hasSearch) {
      setDefault(mapping.inputName, defaultValue);
      hasResolvedInput = true;
      inputValue = defaultValue;
    } else if (hasDefault && hasResolvedInput && !hasSearch) {
      if (!sameInputValue(inputValue, defaultValue))
        throw new TypeError(
          "A mapped query input conflicts with its captured default for " + mapping.source.name,
        );

      if (defaultValue !== undefined) {
        searchValue = queryDefaultValue(defaultValue, mapping.source.name);
        search[mapping.source.name] = searchValue;
        hasSearch = true;
      }
    } else if (hasDefault && !hasResolvedInput && !hasSearch) {
      setDefault(mapping.inputName, defaultValue);
      hasResolvedInput = true;
      inputValue = defaultValue;

      if (defaultValue !== undefined) {
        searchValue = queryDefaultValue(defaultValue, mapping.source.name);
        search[mapping.source.name] = searchValue;
        hasSearch = true;
      }
    }

    if (mapping.required && !hasResolvedInput)
      throw new TypeError("A required query input is missing " + mapping.inputName);

    if (mapping.required && !hasSearch)
      throw new TypeError("A required query value is missing " + mapping.source.name);

    if (hasResolvedInput && !hasSearch && inputValue === undefined && !mapping.required) continue;
    if (!hasResolvedInput && !hasSearch && !mapping.required) continue;

    if (!hasResolvedInput || !hasSearch)
      throw new TypeError(
        "A mapped query and input must be supplied together for " + mapping.source.name,
      );

    if (!sameQueryValues(searchValue!, inputValue))
      throw new TypeError("A mapped query and input disagree for " + mapping.source.name);
  }

  requireRowFields(search, dimensions.search, "search");
  requireRowFields(resolvedInputs, dimensions.inputs, "generation input");
  return { search, inputs: resolvedInputs };
}

function requireRowFields(
  record: Record<string, unknown>,
  shape: StaticRowShapeV1,
  label: string,
): void {
  if (shape.kind !== "closed") return;

  for (const field of shape.fields)
    if (!Object.hasOwn(record, field.name) && field.required)
      throw new TypeError("A required " + label + " field is missing " + field.name);
}

function copyInputRecordWithValue(
  source: Record<string, unknown>,
  name: string,
  value: unknown,
): Record<string, unknown> {
  const copy = Object.create(Object.getPrototypeOf(source)) as Record<string, unknown>;

  for (const key of Reflect.ownKeys(source)) {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);

    if (!descriptor) throw new TypeError("A mapped input descriptor disappeared");
    Object.defineProperty(copy, key, descriptor);
  }

  Object.defineProperty(copy, name, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return copy;
}

function queryDefaultValue(value: unknown, name: string): string | readonly string[] {
  if (typeof value === "string") return readSearchValue(value, name);

  if (Array.isArray(value) && value.every((part) => typeof part === "string"))
    return readSearchValue(value, name);

  throw new TypeError("A mapped query default must be a string or string array: " + name);
}

function sameQueryValues(searchValue: string | readonly string[], inputValue: unknown): boolean {
  const searchParts = typeof searchValue === "string" ? [searchValue] : searchValue;

  if (typeof inputValue === "string")
    return searchParts.length === 1 && searchParts[0] === inputValue;

  if (!Array.isArray(inputValue) || inputValue.length !== searchParts.length) return false;

  for (let index = 0; index < inputValue.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(inputValue, String(index));

    if (
      !descriptor ||
      !("value" in descriptor) ||
      typeof descriptor.value !== "string" ||
      descriptor.value !== searchParts[index]
    )
      return false;
  }

  return true;
}

function sameInputValue(left: unknown, right: unknown): boolean {
  return stableIdentityText(left) === stableIdentityText(right);
}

function formatRoutePath(
  route: RouteNode,
  params: Readonly<Record<string, string | readonly string[]>>,
): string {
  const segments: string[] = [];

  for (const segment of route.segments) {
    if (segment.kind === "static") {
      segments.push(encodePathComponent(segment.value, "static route segment"));
      continue;
    }

    const value = params[segment.value];

    if (segment.kind === "param" || segment.kind === "optional") {
      if (value === undefined) {
        if (segment.kind === "param")
          throw new TypeError("A required route parameter is missing " + segment.value);

        continue;
      }

      if (typeof value !== "string")
        throw new TypeError("A scalar route parameter must be a string " + segment.value);

      segments.push(encodePathComponent(value, segment.value));
      continue;
    }

    if (value === undefined) {
      if (segment.kind === "rest")
        throw new TypeError("A required rest parameter is missing " + segment.value);

      continue;
    }

    if (!Array.isArray(value))
      throw new TypeError("A rest route parameter must be an array " + segment.value);

    if (segment.kind === "rest" && value.length === 0)
      throw new TypeError("A required rest parameter cannot be empty " + segment.value);

    for (let index = 0; index < value.length; index++)
      segments.push(encodePathComponent(value[index]!, segment.value));
  }

  return segments.length === 0 ? "/" : "/" + segments.join("/");
}

function formatSearch(search: StaticSearchV1): string {
  const query = new URLSearchParams();
  const names = Object.keys(search).sort(compareText);

  for (const name of names) {
    assertCanonicalText(name, "query name");
    const value = search[name]!;

    if (typeof value === "string") query.append(name, value);
    else if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) query.append(name, value[index]!);
    } else throw new TypeError("A query value must be a string or string array: " + name);
  }

  const text = query.toString();

  return text.length === 0 ? "" : "?" + text;
}

function mountPath(mount: string, path: string): string {
  if (mount === "/") return path;
  return path === "/" ? mount + "/" : mount + path;
}

function normalizeCanonicalMount(value: string): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//"))
    throw new TypeError("The static generation mount must be an absolute pathname");

  if (
    value.includes("?") ||
    value.includes("#") ||
    value.includes("\\") ||
    /%(?:2f|5c)/i.test(value)
  )
    throw new TypeError("The static generation mount must be a canonical pathname");

  for (const rawSegment of value.split("/")) {
    let decoded: string;

    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      throw new TypeError("The static generation mount contains invalid escaping");
    }

    if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\"))
      throw new TypeError("The static generation mount contains a dot or separator segment");
  }

  let parsed: URL;

  try {
    parsed = new URL(value, URL_BASE);
  } catch {
    throw new TypeError("The static generation mount must be a valid pathname");
  }

  if (parsed.origin !== URL_BASE || parsed.search || parsed.hash)
    throw new TypeError("The static generation mount must be a pathname only");

  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";

  for (const segment of pathname.split("/")) {
    let decoded: string;

    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new TypeError("The static generation mount contains invalid escaping");
    }

    if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\"))
      throw new TypeError("The static generation mount contains an invalid segment");
  }

  return pathname;
}

function routeParameter(value: unknown, name: string): string {
  if (typeof value !== "string") throw new TypeError("A route parameter must be a string " + name);
  encodePathComponent(value, name);
  return value;
}

function routeRestParameter(value: unknown, name: string, optional: boolean): readonly string[] {
  if (!Array.isArray(value)) throw new TypeError("A rest route parameter must be an array " + name);
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  const length = lengthDescriptor?.value;

  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0)
    throw new TypeError("A rest route parameter has an invalid array length " + name);

  if (!optional && length === 0)
    throw new TypeError("A required rest parameter cannot be empty " + name);

  const segments: string[] = [];

  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "string")
      throw new TypeError("A rest route array must contain dense string values: " + name);

    encodePathComponent(descriptor.value, name);
    segments.push(descriptor.value);
  }

  return Object.freeze(segments);
}

function encodePathComponent(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError("A path component must be a nonempty string " + label);

  if (
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\") ||
    Array.from(value).some((part) => {
      const code = part.codePointAt(0)!;

      return code === 0 || (code >= 1 && code <= 31) || code === 127;
    })
  )
    throw new TypeError("A path component contains a forbidden route value " + label);

  try {
    return encodeURIComponent(value);
  } catch {
    throw new TypeError("A path component is not valid Unicode " + label);
  }
}

function readSearchValue(value: unknown, name: string): string | readonly string[] {
  if (typeof value === "string") {
    assertCanonicalText(value, name);
    return value;
  }

  if (!Array.isArray(value))
    throw new TypeError("A query entry must be a string or string array: " + name);

  const values: string[] = [];

  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "string")
      throw new TypeError("A query array must contain dense string values: " + name);

    assertCanonicalText(descriptor.value, name);
    values.push(descriptor.value);
  }

  return Object.freeze(values);
}

function sameParams(
  expected: Readonly<Record<string, string | readonly string[]>>,
  actual: Readonly<Record<string, string | readonly string[]>>,
): boolean {
  const left = Object.keys(expected).sort(compareText);
  const right = Object.keys(actual).sort(compareText);

  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return false;
  }

  for (let index = 0; index < left.length; index++) {
    const key = left[index]!;
    const a = expected[key]!;
    const b = actual[key]!;

    if (typeof a === "string") {
      if (a !== b) return false;
      continue;
    }

    if (!Array.isArray(b) || a.length !== b.length) return false;

    for (let valueIndex = 0; valueIndex < a.length; valueIndex++) {
      if (a[valueIndex] !== b[valueIndex]) return false;
    }
  }

  return true;
}

function snapshotScope(value: StaticVariantScopeV3, buildIdentity: string): StaticVariantScopeV3 {
  const scope = asDataRecord(value, "static variant scope");

  if (scope.kind === "standalone") {
    const partitionRecord = asDataRecord(scope.partition, "static partition");

    if (
      (partitionRecord.kind !== "shared" && partitionRecord.kind !== "private") ||
      typeof partitionRecord.partitionId !== "string" ||
      partitionRecord.partitionId.length === 0
    )
      throw new TypeError("A static partition must name its selected partition");

    const partition = Object.freeze({
      kind: partitionRecord.kind,
      partitionId: partitionRecord.partitionId,
    });

    if (scope.buildIdentity !== buildIdentity)
      throw new TypeError("A standalone static scope must match the compiled build identity");

    return Object.freeze({
      kind: "standalone" as const,
      buildIdentity,
      partition,
    });
  }

  if (scope.kind !== "configured") throw new TypeError("A static variant scope kind is invalid");

  assertExactRecordKeys(
    scope,
    ["kind", "scopeKey", "configuration", "partition"],
    "configured static scope",
  );

  const partitionRecord = asDataRecord(scope.partition, "configured static partition");

  assertExactRecordKeys(partitionRecord, ["partitionId"], "configured static partition");
  const partitionId = nonEmpty(partitionRecord.partitionId, "configured partitionId");
  const configuration = asDataRecord(scope.configuration, "static configuration scope");

  assertExactRecordKeys(
    configuration,
    ["applicationId", "publicationId", "partitionId", "publicationRevision"],
    "static configuration scope",
  );
  const applicationId = nonEmpty(configuration.applicationId, "configuration applicationId");
  const publicationId = nonEmpty(configuration.publicationId, "configuration publicationId");
  const configurationPartitionId = nonEmpty(configuration.partitionId, "configuration partitionId");
  const publicationRevision = configuration.publicationRevision;

  if (
    (typeof publicationRevision !== "string" && typeof publicationRevision !== "number") ||
    publicationRevision === "" ||
    (typeof publicationRevision === "number" && !Number.isFinite(publicationRevision))
  )
    throw new TypeError("A configured static scope has an invalid publication revision");

  if (configurationPartitionId !== partitionId)
    throw new TypeError("The static scope and selected partition disagree");

  return Object.freeze({
    kind: "configured" as const,
    scopeKey: nonEmpty(scope.scopeKey, "configuration scopeKey"),
    configuration: Object.freeze({
      applicationId,
      publicationId,
      partitionId: configurationPartitionId,
      publicationRevision,
    }),
    partition: Object.freeze({ partitionId }),
  });
}

function canonicalReservedPath(value: string): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//"))
    throw new TypeError("A reserved logical route path must be application-relative");

  if (
    value.includes("?") ||
    value.includes("#") ||
    value.includes("\\") ||
    /%(?:2f|5c)/i.test(value)
  )
    throw new TypeError("A reserved logical route path must be canonical");

  const parsed = new URL(value, URL_BASE);

  if (parsed.origin !== URL_BASE || parsed.search || parsed.hash || parsed.pathname !== value)
    throw new TypeError("A reserved logical route path changed during URL parsing");

  return parsed.pathname;
}

function assertExactRecordKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  label: string,
): void {
  assertOnlyRecordKeys(value, new Set(keys), label);

  if (Reflect.ownKeys(value).length !== keys.length)
    throw new TypeError(label + " has missing fields");
}

function assertOnlyRecordKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  for (const key of Reflect.ownKeys(value))
    if (typeof key !== "string" || !allowed.has(key))
      throw new TypeError(label + " contains an undeclared key " + String(key));
}

function asDataRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(label + " must be a plain object");

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError(label + " must be a plain object");

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw new TypeError(label + " must not contain symbol keys");
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new TypeError(label + " must not contain accessor properties");
  }

  return value as Record<string, unknown>;
}

function stableIdentityText(value: unknown): string {
  try {
    return JSON.stringify(captureStaticIdentityGraphV1(value));
  } catch (error) {
    if (error instanceof TypeError) throw error;
    throw new TypeError("Static input identity could not inspect passive data");
  }
}
function assertCanonicalText(value: string, label: string): void {
  if (typeof value !== "string") throw new TypeError(label + " must be a string");

  try {
    encodeURIComponent(value);
  } catch {
    throw new TypeError(label + " is not valid Unicode");
  }
}

function nonEmpty(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(label + " must be a nonempty string");

  return value;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
