import { RenderFault, type Owner } from "./owner.ts";
import { encodeServerResumeGraph } from "./resume.ts";

/** One successful ordinary result from the selected root-to-leaf route-loader program. */
export interface MatchedRouteLoadValueV1 {
  /** Canonical leading-slash identity of the route that produced this value. */
  readonly producingRouteId: string;
  /** The original result reference; successful undefined remains a present result. */
  readonly value: unknown;
}

/** @internal A valid loader failure and its actual producing route. */
export interface MatchedRouteLoadFailureV1 {
  readonly producingRouteId: string;
  readonly error: unknown;
}

/** @internal Native Fetch result before candidate-specific graph materialization. */
export interface RouteLoadFetchResultV1 {
  readonly requestedUrl: string;
  readonly finalUrl: string;
  readonly httpStatus: number;
  readonly payload: unknown;
}

/** @internal Validated ordinary route data decoded for one admitted navigation. */
export interface PreparedRouteLoadDataV1 {
  readonly finalUrl: string;
  readonly view: "page" | "not-found";
  readonly routeId: string;
  readonly params: Readonly<Record<string, string | readonly string[]>>;
  readonly querySearch: string;
  readonly status: 200 | 404 | 500;
  readonly values: readonly MatchedRouteLoadValueV1[];
  readonly failure?: MatchedRouteLoadFailureV1;
}

const routeLoadValuesByInput = new WeakMap<object, readonly MatchedRouteLoadValueV1[]>();
const routeLoadFailuresByInput = new WeakMap<object, MatchedRouteLoadFailureV1>();
const emptyRouteLoadValues: readonly MatchedRouteLoadValueV1[] = Object.freeze([]);

/** @internal Associate validated data with one candidate input snapshot without changing its public shape. */
export function associateRouteLoadValues(
  inputs: object,
  values: readonly MatchedRouteLoadValueV1[],
  failure?: MatchedRouteLoadFailureV1,
): void {
  routeLoadValuesByInput.set(inputs, Object.freeze([...values]));

  if (failure) routeLoadFailuresByInput.set(inputs, failure);
}

/** @internal Read the exact values associated with one candidate input snapshot. */
export function routeLoadValuesForInputs(inputs: object): readonly MatchedRouteLoadValueV1[] {
  return routeLoadValuesByInput.get(inputs) ?? emptyRouteLoadValues;
}

/** @internal Read the valid loader failure associated with one candidate input snapshot. */
export function routeLoadFailureForInputs(inputs: object): MatchedRouteLoadFailureV1 | undefined {
  return routeLoadFailuresByInput.get(inputs);
}

/** Validate an ordinary route result in its actual response context before another loader runs. */
export function validateServerRouteLoadValue(owner: Owner, value: unknown): void {
  owner.assertActive();

  if (owner.context.target !== "server")
    throw new RenderFault("route-data", "A route loader result requires its active server Owner");

  const graph = encodeServerResumeGraph(value, owner.context);

  if (
    graph.objects.some(
      (entry) => entry.type === "native-reference" || entry.type === "render-reference",
    )
  )
    throw new RenderFault("route-data", "A route loader result cannot contain rendered references");

  owner.assertActive();
}

function routeSegments(routeNodeId: string): readonly string[] {
  if (
    !routeNodeId.startsWith("/") ||
    routeNodeId.includes("//") ||
    routeNodeId.includes(String.fromCharCode(92)) ||
    routeNodeId.includes("?") ||
    routeNodeId.includes("#") ||
    (routeNodeId.length > 1 && routeNodeId.endsWith("/"))
  )
    throw new RenderFault("route-data", "A route result has a non-canonical route-node identity");

  return routeNodeId === "/" ? [] : routeNodeId.slice(1).split("/");
}

function isAncestorOrSelf(ancestor: readonly string[], descendant: readonly string[]): boolean {
  return (
    ancestor.length <= descendant.length &&
    ancestor.every((segment, index) => segment === descendant[index])
  );
}

/** Compare canonical route-node ancestry without treating a partial segment as a parent. */
export function routeNodeIsAncestorOrSelf(
  ancestorRouteNodeId: string,
  descendantRouteNodeId: string,
): boolean {
  return isAncestorOrSelf(routeSegments(ancestorRouteNodeId), routeSegments(descendantRouteNodeId));
}

/** Build one role own/ancestor view from the actual matched successful results. */
export function routeDataForRole(
  values: readonly MatchedRouteLoadValueV1[],
  roleRouteNodeId: string,
  selectedPageRouteNodeId: string,
): ReadonlyMap<string, unknown> {
  const roleSegments = routeSegments(roleRouteNodeId);
  const pageSegments = routeSegments(selectedPageRouteNodeId);

  if (!isAncestorOrSelf(roleSegments, pageSegments))
    throw new RenderFault("route-data", "A route role is outside the selected page route ancestry");

  const result = new Map<string, unknown>();
  const seen = new Set<string>();
  let previous: readonly string[] | undefined;

  for (const value of values) {
    if (!value || typeof value !== "object")
      throw new RenderFault("route-data", "A matched route result has no producing route identity");

    const routeIdProperty = Object.getOwnPropertyDescriptor(value, "producingRouteId");
    const resultProperty = Object.getOwnPropertyDescriptor(value, "value");

    if (
      !routeIdProperty ||
      !("value" in routeIdProperty) ||
      typeof routeIdProperty.value !== "string" ||
      !resultProperty ||
      !("value" in resultProperty)
    )
      throw new RenderFault(
        "route-data",
        "A matched route result must retain its route identity and completed value",
      );

    const routeNodeId = routeIdProperty.value;
    const segments = routeSegments(routeNodeId);

    if (
      !isAncestorOrSelf(segments, pageSegments) ||
      seen.has(routeNodeId) ||
      (previous !== undefined &&
        (!isAncestorOrSelf(previous, segments) || previous.length >= segments.length))
    )
      throw new RenderFault(
        "route-data",
        "Matched route results are not a unique root-to-leaf ancestry",
      );

    seen.add(routeNodeId);
    previous = segments;

    if (isAncestorOrSelf(segments, roleSegments)) result.set(routeNodeId, resultProperty.value);
  }

  return result;
}
