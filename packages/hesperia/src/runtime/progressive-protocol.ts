import type { TransferPublication } from "aeolia";
import { RenderFault } from "./owner.ts";
import type { RouteMappedInputsAllocation } from "./components.ts";
import type { AsyncBoundaryHostRecordV1, ResumeGraphDeltaV1 } from "./resume.ts";
import type { RouteResumeObjectV1, RouteResumeRequestV1 } from "./route-resume.ts";
import {
  readClosedClosureBindingsV1,
  sameClosedClosureBindings,
  type ClosedClosureBindingsV1,
} from "./closure-evidence.ts";

/** @internal Versioned digest chain shared by the browser consumer and Tooling encoder. */
export const PROGRESSIVE_DIGEST_ALGORITHM = "hesperia-progressive-chain-sha256-v1";
const PROGRESSIVE_DIGEST_DOMAIN = "hesperia-progressive-frame-v1\0";
const EMPTY_DIGEST = "0".repeat(64);

/** @internal Actual boundary Owner, generated slot and keyed shell range identity. */
export interface ProgressiveBoundaryIdentityV1 {
  readonly ownerId: string;
  readonly slot: string;
  readonly key: string;
}

/** @internal Actual loading and content Owners for one admitted async range. */
export interface ProgressiveBoundaryHostV1 {
  readonly boundary: ProgressiveBoundaryIdentityV1;
  readonly loadingOwnerId: string;
  readonly contentOwnerId: string;
}

/** @internal Actual error-boundary range identity; its slot is generated separately from async slots. */
export interface ProgressiveErrorBoundaryIdentityV1 {
  readonly ownerId: string;
  readonly slot: string;
  readonly key: string;
}

/** @internal Actual selected content or error Owner at one error-boundary range. */
export type ProgressiveErrorBoundarySelectionV1 =
  | {
      readonly boundary: ProgressiveErrorBoundaryIdentityV1;
      readonly kind: "content";
      readonly contentOwnerId: string;
    }
  | {
      readonly boundary: ProgressiveErrorBoundaryIdentityV1;
      readonly kind: "error";
      readonly viewOwnerId: string;
    };

/** @internal A server-rendered selected fallback paired with its genuine error range. */
export interface ProgressiveErrorViewV1 {
  readonly boundary: ProgressiveErrorBoundaryIdentityV1;
  readonly viewOwnerId: string;
  readonly nativeOutputDigest: string;
  readonly graphDelta: ProgressiveRouteGraphDeltaV1;
  readonly inputAllocations: readonly ProgressiveRouteMappedInputsAllocationV1[];
  readonly declaredBoundaries: readonly ProgressiveBoundaryIdentityV1[];
  readonly boundaryHosts: readonly ProgressiveBoundaryHostV1[];
  /** Every actual async host selected within this delivered fallback output. */
  readonly asyncBoundaries: readonly AsyncBoundaryHostRecordV1[];
  readonly errorBoundaries: readonly ProgressiveErrorBoundarySelectionV1[];
}

/** @internal Terminal outcomes supported by the progressive runtime protocol. */
export type ProgressiveOutcomeV1 = "fulfilled" | "failed" | "cancelled" | "client-deferred";
/** @internal One append-only delta in the response-wide route object table. */
export type ProgressiveRouteGraphDeltaV1 = ResumeGraphDeltaV1<RouteResumeObjectV1>;

/** @internal Metadata-only allocation plus the exact actual boundary gating a pending mapping. */
export type ProgressiveRouteMappedInputsAllocationV1 = RouteMappedInputsAllocation & {
  readonly waitingBoundaryOwnerId?: string;
};

/** @internal Initial route authority and only the boundaries reachable in its shell output. */
export interface ProgressiveShellFrameV1 {
  readonly kind: "shell";
  readonly version: 1;
  readonly sequence: 0;
  readonly responseIdentity: string;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly request: RouteResumeRequestV1;
  readonly graphDelta: ProgressiveRouteGraphDeltaV1;
  /** Every actual async host selected within the delivered shell output. */
  readonly asyncBoundaries: readonly AsyncBoundaryHostRecordV1[];
  readonly boundaries: readonly ProgressiveBoundaryIdentityV1[];
  readonly boundaryHosts: readonly ProgressiveBoundaryHostV1[];
  readonly errorBoundaries: readonly ProgressiveErrorBoundarySelectionV1[];
  readonly inputAllocations: readonly ProgressiveRouteMappedInputsAllocationV1[];
}

/** @internal Closure-bound shell required by the filesystem progressive bootstrap. */
export interface ProgressiveShellFrameV2 extends Omit<ProgressiveShellFrameV1, "version"> {
  readonly version: 2;
  readonly closureBindings: ClosedClosureBindingsV1;
}

/** @internal The closure-bound shell required by the filesystem progressive consumer. */
export type ProgressiveShellFrame = ProgressiveShellFrameV2;

/** @internal One terminal for an already declared boundary and its reachable children. */
export interface ProgressiveBoundaryTerminalFrameV1 {
  readonly kind: "boundary-terminal";
  readonly version: 1;
  readonly sequence: number;
  readonly responseIdentity: string;
  readonly boundary: ProgressiveBoundaryIdentityV1;
  readonly outcome: ProgressiveOutcomeV1;
  readonly declaredBoundaries: readonly ProgressiveBoundaryIdentityV1[];
  /** Every actual async host selected within a fulfilled delivered output. */
  readonly asyncBoundaries?: readonly AsyncBoundaryHostRecordV1[];
  readonly boundaryHosts?: readonly ProgressiveBoundaryHostV1[];
  readonly errorBoundaries?: readonly ProgressiveErrorBoundarySelectionV1[];
  readonly errorView?: ProgressiveErrorViewV1;
  readonly inputAllocations?: readonly ProgressiveRouteMappedInputsAllocationV1[];
  readonly graphDelta?: ProgressiveRouteGraphDeltaV1;
  readonly nativeOutputDigest?: string;
}

/** @internal Final counts, object-table size and digest for the complete frame prefix. */
export interface ProgressiveCompleteFrameV1 {
  readonly kind: "complete";
  readonly version: 1;
  readonly sequence: number;
  readonly responseIdentity: string;
  readonly registeredCount: number;
  readonly terminalCount: number;
  readonly objectCount: number;
  readonly fulfilledCount: number;
  readonly failedCount: number;
  readonly cancelledCount: number;
  readonly clientDeferredCount: number;
  readonly digestAlgorithm: typeof PROGRESSIVE_DIGEST_ALGORITHM;
  readonly digest: string;
}

/** @internal One versioned shell, terminal or completion record. */
export type ProgressiveFrameV1 =
  | ProgressiveShellFrameV1
  | ProgressiveBoundaryTerminalFrameV1
  | ProgressiveCompleteFrameV1;

/** @internal Current per-kind wire set; only terminal and completion records remain V1. */
export type ProgressiveFrame =
  | ProgressiveShellFrameV2
  | ProgressiveBoundaryTerminalFrameV1
  | ProgressiveCompleteFrameV1;

/** @internal Resolved finite limits enforced before native output admission. */
export interface ProgressiveProtocolLimits {
  /** Maximum actual declared boundary count in one response. */
  readonly maxBoundaryCount: number;
  /** Maximum estimated retained carrier bytes for one terminal event and native region. */
  readonly maxBoundaryBytes: number;
  /** Maximum UTF-8 bytes in one canonical JSON frame. */
  readonly maxFrameBytes: number;
  /** Maximum in-memory estimate for all observed unconsumed carriers. */
  readonly maxQueuedBytes: number;
  /** Maximum complete frames retained before the ordered consumer catches up. */
  readonly maxQueuedEvents: number;
  /** Maximum parsed native nodes in one fulfilled template region. */
  readonly maxRegionNodes: number;
  /** Maximum UTF-8 text and comment bytes in one fulfilled region. */
  readonly maxRegionTextBytes: number;
}

/** @internal A detached route preparation held until boundary and ancestry checks pass. */
export interface ProgressivePreparedAdmission {
  /** Distinguish actual route publication from authentic wire-only settlement of a revoked branch. */
  readonly admission: "live" | "wire-only";
  /** True when actual required native image or live mapped State writes participate. */
  readonly requiresNative?: boolean;
  /** Actual runtime identities discovered by the staged shell or terminal output. */
  readonly boundaries: readonly ProgressiveBoundaryIdentityV1[];
  /** Exact async host selections visible in this frame's delivered native output. */
  readonly asyncBoundaries: readonly AsyncBoundaryHostRecordV1[];
  /** Actual newly reachable error ranges created by the selected output. */
  readonly errorBoundaries?: readonly ProgressiveErrorBoundarySelectionV1[];
  /** Actual Owners/ranges for newly reachable async descriptors. */
  readonly boundaryHosts?: readonly ProgressiveBoundaryHostV1[];
  /** Finish fallible target and native preparation while the candidate is pending. */
  preparePublication(assertActive: () => void): void | PromiseLike<void>;
  /** Recheck local and source authority immediately before native seal. */
  recheck(): void;
  /** Native currentness seal; wire-only admissions do not call this port. */
  seal?(): ReturnType<TransferPublication["seal"]>;
  /** Swap only prebuilt logical roots and fields. */
  publish(): void;
  /** Deliver attachment, DOM, history, Owner and notification work after publication. */
  activate(assertActive: () => void): void | PromiseLike<void>;
  /** Release detached candidate state only before successful logical publication. */
  rollback(reason: unknown): void | PromiseLike<void>;
}

/** @internal Actual route hooks for staged shell, boundary, completion and response retirement. */
export interface ProgressiveProtocolHooks {
  /** Prepare the existing initial route claim without publishing it. */
  prepareShell(
    frame: ProgressiveShellFrame,
  ): ProgressivePreparedAdmission | PromiseLike<ProgressivePreparedAdmission>;
  /** Prepare one already-declared route range and its decoded graph delta. */
  prepareBoundary(
    frame: ProgressiveBoundaryTerminalFrameV1,
    region?: DocumentFragment,
  ): ProgressivePreparedAdmission | PromiseLike<ProgressivePreparedAdmission>;
  /** The route runtime proves the child Owner descends from this still-pending owner. */
  isDescendant(
    parent: ProgressiveBoundaryIdentityV1,
    child: ProgressiveBoundaryIdentityV1,
  ): boolean;
  /** The actual selected error-view Owner must contain any async range it introduces. */
  isErrorViewDescendant(viewOwnerId: string, child: ProgressiveBoundaryIdentityV1): boolean;
  /** Derived from the already selected actual AsyncBoundary/defer policy. */
  allowsClientDeferred(boundary: ProgressiveBoundaryIdentityV1): boolean;
  /** Number of definitions in the active append-only graph after the last commit. */
  graphObjectCount(): number;
  /** Validate and finalize all admitted mappings and route owners. */
  finish(frame: ProgressiveCompleteFrameV1): void | PromiseLike<void>;
  /** Revoke future publication and retire any unpublished candidate. */
  abort(reason: unknown): void | PromiseLike<void>;
}

/** @internal Request-scoped protocol authorities and already-resolved limits. */
export interface ProgressiveProtocolOptions {
  /** Exact request-local response identity from the selected navigation. */
  readonly responseIdentity: string;
  /** Build identity selected by the managed entry. */
  readonly buildIdentity: string;
  /** Render identity selected by the managed entry. */
  readonly renderIdentity: string;
  /** Actual deployment pair expected on the strict filesystem shell V2, when required. */
  readonly closureBindings: ClosedClosureBindingsV1;
  /** Canonical route request captured by the active Router transaction. */
  readonly request: RouteResumeRequestV1;
  /** Finite resolved limits; missing or unbounded limits refuse progressive adoption. */
  readonly limits: ProgressiveProtocolLimits;
  /** Authorities backed by the existing route claim, not synthetic route state. */
  readonly hooks: ProgressiveProtocolHooks;
}

/** @internal Serial response consumer; calls must remain ordered and unique. */
export interface ProgressiveProtocolSession {
  /** Consume one canonical ordered frame; mismatch invalidates the response session. */
  accept(canonicalText: string, region?: DocumentFragment): Promise<ProgressiveFrame>;
  /** Reject EOF unless an exact complete marker has closed all declared boundaries. */
  eof(): Promise<void>;
  /** Revoke publication on request abort, disconnect or parser failure. */
  abort(reason: unknown): Promise<void>;
  /** True only after the complete frame and all closure checks succeeded. */
  readonly complete: boolean;
  /** Digest chain state for diagnostics; not a separate acceptance signal. */
  readonly digest: string;
  /** Number of actual reachable boundary identities admitted so far. */
  readonly registeredCount: number;
  /** Number of exact terminal outcomes admitted so far. */
  readonly terminalCount: number;
}

function protocolFault(message: string): never {
  throw new RenderFault("resume-progressive", message);
}

function closureEvidenceFault(message: string): never {
  throw new RenderFault("resume-closure-evidence", message);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return protocolFault("Invalid progressive frame record");

  return value as Record<string, unknown>;
}

function asArray(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) return protocolFault("Invalid progressive frame sequence");
  return value;
}

function asString(value: unknown): string {
  if (typeof value !== "string" || !value)
    return protocolFault("Invalid progressive frame identity");

  return value;
}

function asCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    return protocolFault("Invalid progressive frame count");

  return value;
}

function exact(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  if (
    required.some((key) => !Object.prototype.hasOwnProperty.call(value, key)) ||
    Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))
  )
    protocolFault("Unexpected or missing progressive frame fields");
}

type CanonicalTask =
  | { readonly kind: "value"; readonly value: unknown }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "leave"; readonly value: object };

/** @internal Emit the protocol's sorted-key JSON spelling and enforce its UTF-8 byte bound. */
export function canonicalProgressiveFrameText(
  frame: unknown,
  maxBytes = Number.MAX_SAFE_INTEGER,
): string {
  const parts: string[] = [];
  const active = new Set<object>();
  const tasks: CanonicalTask[] = [{ kind: "value", value: frame }];
  let bytes = 0;
  const append = (value: string): void => {
    const size = utf8Length(value, maxBytes - bytes);

    bytes += size;
    parts.push(value);
  };
  const quote = (value: string, maximum: number): string => {
    const parts = ['"'];
    let size = 1;
    const push = (part: string): void => {
      size += utf8Length(part, maximum - size);
      parts.push(part);
    };

    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);

      if (code === 0x22) push('\\"');
      else if (code === 0x5c) push("\\\\");
      else if (code === 0x08) push("\\b");
      else if (code === 0x09) push("\\t");
      else if (code === 0x0a) push("\\n");
      else if (code === 0x0c) push("\\f");
      else if (code === 0x0d) push("\\r");
      else if (code < 0x20) push("\\u00" + code.toString(16).padStart(2, "0"));
      else if (code === 0x3c) push("\\u003c");
      else if (code === 0x2028 || code === 0x2029) push("\\u" + code.toString(16));
      else if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(index + 1);

        if (next >= 0xdc00 && next <= 0xdfff) {
          push(value[index]! + value[index + 1]!);
          index++;
        } else push("\\u" + code.toString(16));
      } else if (code >= 0xdc00 && code <= 0xdfff) push("\\u" + code.toString(16));
      else push(value[index]!);
    }

    push('"');
    return parts.join("");
  };

  while (tasks.length) {
    const task = tasks.pop()!;

    if (task.kind === "text") {
      append(task.value);
      continue;
    }

    if (task.kind === "leave") {
      active.delete(task.value);
      continue;
    }

    const value = task.value;

    if (value === null || typeof value === "boolean" || typeof value === "string") {
      append(typeof value === "string" ? quote(value, maxBytes - bytes) : JSON.stringify(value));
      continue;
    }

    if (typeof value === "number") {
      if (!Number.isFinite(value))
        return protocolFault("Progressive frames require finite JSON numbers");

      append(JSON.stringify(value));
      continue;
    }

    if (Array.isArray(value)) {
      if (active.has(value)) return protocolFault("A progressive frame cannot contain a cycle");
      active.add(value);
      tasks.push({ kind: "leave", value });
      tasks.push({ kind: "text", value: "]" });

      for (let index = value.length - 1; index >= 0; index--) {
        tasks.push({ kind: "value", value: value[index] });
        if (index > 0) tasks.push({ kind: "text", value: "," });
      }

      tasks.push({ kind: "text", value: "[" });
      continue;
    }

    if (typeof value !== "object" || value === undefined)
      return protocolFault("Progressive frames require JSON data");

    if (active.has(value)) return protocolFault("A progressive frame cannot contain a cycle");
    const prototype = Object.getPrototypeOf(value);

    if (prototype !== Object.prototype && prototype !== null)
      return protocolFault("Progressive frames require plain JSON records");

    active.add(value);
    const entries = Object.keys(value).sort();

    tasks.push({ kind: "leave", value });
    tasks.push({ kind: "text", value: "}" });

    for (let index = entries.length - 1; index >= 0; index--) {
      const key = entries[index]!;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);

      if (!descriptor || !("value" in descriptor))
        return protocolFault("Progressive frames cannot contain accessors");

      tasks.push({ kind: "value", value: descriptor.value });
      tasks.push({ kind: "text", value: ":" });
      tasks.push({ kind: "value", value: key });
      if (index > 0) tasks.push({ kind: "text", value: "," });
    }

    tasks.push({ kind: "text", value: "{" });
  }

  return parts.join("");
}
function readBoundary(value: unknown): ProgressiveBoundaryIdentityV1 {
  const input = asRecord(value);

  exact(input, ["ownerId", "slot", "key"]);
  const slot = asString(input.slot);

  if (!slot.startsWith("async:"))
    return protocolFault("A progressive boundary has no generated async slot");

  return { ownerId: asString(input.ownerId), slot, key: asString(input.key) };
}

function boundaryIdentity(value: ProgressiveBoundaryIdentityV1): string {
  return JSON.stringify([value.ownerId, value.slot, value.key]);
}

function readBoundaries(value: unknown): readonly ProgressiveBoundaryIdentityV1[] {
  const entries = asArray(value).map(readBoundary);
  const identities = new Set(entries.map(boundaryIdentity));

  if (identities.size !== entries.length)
    return protocolFault("A progressive frame repeats a boundary identity");

  return entries;
}

function readBoundaryHost(value: unknown): ProgressiveBoundaryHostV1 {
  const input = asRecord(value);

  exact(input, ["boundary", "loadingOwnerId", "contentOwnerId"]);
  return {
    boundary: readBoundary(input.boundary),
    loadingOwnerId: asString(input.loadingOwnerId),
    contentOwnerId: asString(input.contentOwnerId),
  };
}

function readBoundaryHosts(
  value: unknown,
  descriptors: readonly ProgressiveBoundaryIdentityV1[],
): readonly ProgressiveBoundaryHostV1[] {
  const hosts = asArray(value).map(readBoundaryHost);
  const descriptorIds = new Set(descriptors.map(boundaryIdentity));
  const hostIds = new Set(hosts.map((host) => boundaryIdentity(host.boundary)));

  if (
    descriptorIds.size !== hosts.length ||
    hostIds.size !== hosts.length ||
    descriptors.some((boundary) => !hostIds.has(boundaryIdentity(boundary)))
  )
    return protocolFault(
      "Progressive async boundary Owners do not close their descriptor inventory",
    );

  return hosts;
}

function readAsyncBoundaryHosts(value: unknown): readonly AsyncBoundaryHostRecordV1[] {
  const hosts = asArray(value).map((entry): AsyncBoundaryHostRecordV1 => {
    const input = asRecord(entry);

    exact(input, ["boundary", "parentOwnerId", "loadingOwnerId", "contentOwnerId", "selected"]);

    if (input.selected !== "loading" && input.selected !== "content")
      return protocolFault("Invalid selected progressive async host state");

    return {
      boundary: readBoundary(input.boundary),
      parentOwnerId: asString(input.parentOwnerId),
      loadingOwnerId: asString(input.loadingOwnerId),
      contentOwnerId: asString(input.contentOwnerId),
      selected: input.selected,
    };
  });

  if (new Set(hosts.map((host) => boundaryIdentity(host.boundary))).size !== hosts.length)
    return protocolFault("A progressive output repeats an actual async host");

  return hosts;
}

function assertPendingHostsVisible(
  descriptors: readonly ProgressiveBoundaryIdentityV1[],
  pendingHosts: readonly ProgressiveBoundaryHostV1[],
  selectedHosts: readonly AsyncBoundaryHostRecordV1[],
): void {
  const selectedByIdentity = new Map(
    selectedHosts.map((host) => [boundaryIdentity(host.boundary), host]),
  );
  const pendingIdentities = new Set(pendingHosts.map((host) => boundaryIdentity(host.boundary)));

  for (const pending of pendingHosts) {
    const selected = selectedByIdentity.get(boundaryIdentity(pending.boundary));

    if (
      !selected ||
      selected.selected !== "loading" ||
      selected.loadingOwnerId !== pending.loadingOwnerId ||
      selected.contentOwnerId !== pending.contentOwnerId
    )
      protocolFault("A pending boundary is absent from its delivered selected-host inventory");
  }

  const loadingHosts = selectedHosts.filter((host) => host.selected === "loading");

  if (
    pendingHosts.length !== descriptors.length ||
    loadingHosts.length !== descriptors.length ||
    loadingHosts.some((host) => !pendingIdentities.has(boundaryIdentity(host.boundary)))
  )
    protocolFault("A pending boundary has no loading/content host metadata");
}

function equalAsyncBoundaryHosts(
  expected: readonly AsyncBoundaryHostRecordV1[],
  actual: readonly AsyncBoundaryHostRecordV1[],
): boolean {
  return (
    expected.length === actual.length &&
    expected.every((value, index) => {
      const candidate = actual[index]!;

      return (
        boundaryIdentity(value.boundary) === boundaryIdentity(candidate.boundary) &&
        value.parentOwnerId === candidate.parentOwnerId &&
        value.loadingOwnerId === candidate.loadingOwnerId &&
        value.contentOwnerId === candidate.contentOwnerId &&
        value.selected === candidate.selected
      );
    })
  );
}

function readErrorBoundaryIdentity(value: unknown): ProgressiveErrorBoundaryIdentityV1 {
  const input = asRecord(value);

  exact(input, ["ownerId", "slot", "key"]);
  return { ownerId: asString(input.ownerId), slot: asString(input.slot), key: asString(input.key) };
}

function errorBoundaryIdentity(value: ProgressiveErrorBoundaryIdentityV1): string {
  return JSON.stringify([value.ownerId, value.slot, value.key]);
}

function readErrorBoundarySelections(
  value: unknown,
): readonly ProgressiveErrorBoundarySelectionV1[] {
  const selections = asArray(value).map((entry): ProgressiveErrorBoundarySelectionV1 => {
    const input = asRecord(entry);
    const boundary = readErrorBoundaryIdentity(input.boundary);

    if (input.kind === "content") {
      exact(input, ["boundary", "kind", "contentOwnerId"]);
      return { boundary, kind: "content", contentOwnerId: asString(input.contentOwnerId) };
    }

    if (input.kind === "error") {
      exact(input, ["boundary", "kind", "viewOwnerId"]);
      return { boundary, kind: "error", viewOwnerId: asString(input.viewOwnerId) };
    }

    return protocolFault("Invalid selected error-boundary state");
  });
  const identities = new Set(
    selections.map((selection) => errorBoundaryIdentity(selection.boundary)),
  );

  if (identities.size !== selections.length)
    return protocolFault("A progressive frame repeats an error-boundary range");

  return selections;
}

function readErrorView(value: unknown, responseIdentity: string): ProgressiveErrorViewV1 {
  const input = asRecord(value);

  exact(input, [
    "boundary",
    "viewOwnerId",
    "nativeOutputDigest",
    "graphDelta",
    "inputAllocations",
    "declaredBoundaries",
    "boundaryHosts",
    "asyncBoundaries",
    "errorBoundaries",
  ]);

  if (
    typeof input.nativeOutputDigest !== "string" ||
    !/^[0-9a-f]{64}$/.test(input.nativeOutputDigest)
  )
    return protocolFault("Invalid selected error-view native output digest");

  const declaredBoundaries = readBoundaries(input.declaredBoundaries);
  const boundaryHosts = readBoundaryHosts(input.boundaryHosts, declaredBoundaries);
  const asyncBoundaries = readAsyncBoundaryHosts(input.asyncBoundaries);

  assertPendingHostsVisible(declaredBoundaries, boundaryHosts, asyncBoundaries);
  return {
    boundary: readErrorBoundaryIdentity(input.boundary),
    viewOwnerId: asString(input.viewOwnerId),
    nativeOutputDigest: input.nativeOutputDigest,
    graphDelta: readGraphDelta(input.graphDelta),
    inputAllocations: readInputAllocations(input.inputAllocations, responseIdentity),
    declaredBoundaries,
    boundaryHosts,
    asyncBoundaries,
    errorBoundaries: readErrorBoundarySelections(input.errorBoundaries),
  };
}

function readRequest(value: unknown): RouteResumeRequestV1 {
  const input = asRecord(value);

  exact(input, ["href", "mountPath", "routeId", "params", "querySearch"]);
  const params = asRecord(input.params);
  const copied: Record<string, string | readonly string[]> = Object.create(null) as Record<
    string,
    string | readonly string[]
  >;

  for (const [key, entry] of Object.entries(params)) {
    if (typeof entry === "string") copied[key] = entry;
    else if (Array.isArray(entry) && entry.every((part) => typeof part === "string"))
      copied[key] = Object.freeze([...entry]) as readonly string[];
    else return protocolFault("Invalid progressive route params");
  }

  return {
    href: asString(input.href),
    mountPath: asString(input.mountPath),
    routeId: asString(input.routeId),
    params: copied,
    querySearch:
      typeof input.querySearch === "string"
        ? input.querySearch
        : protocolFault("Invalid progressive route query"),
  };
}

function readGraphDelta(value: unknown): ProgressiveRouteGraphDeltaV1 {
  const input = asRecord(value);

  exact(input, ["version", "objectStart", "root", "objects"], ["requiredTransfer"]);
  if (input.version !== 1) return protocolFault("Unsupported progressive graph version");
  return {
    version: 1,
    objectStart: asCount(input.objectStart),
    root: input.root as ProgressiveRouteGraphDeltaV1["root"],
    objects: asArray(input.objects) as ProgressiveRouteGraphDeltaV1["objects"],
    ...(input.requiredTransfer === undefined ? {} : { requiredTransfer: input.requiredTransfer }),
  };
}

function readInputSlotKind(
  value: unknown,
): RouteMappedInputsAllocation["slots"][number]["schema"]["kind"] {
  switch (value) {
    case "value":
    case "plain":
    case "callback":
    case "binding":
      return value;
    default:
      return protocolFault("Invalid metadata-only route input allocation");
  }
}

function readInputAllocations(
  value: unknown,
  responseIdentity: string,
): readonly ProgressiveRouteMappedInputsAllocationV1[] {
  const allocations = asArray(value).map((entry) => {
    const input = asRecord(entry);

    exact(
      input,
      ["id", "responseIdentity", "componentId", "ownerId", "slots"],
      ["waitingBoundaryOwnerId"],
    );
    const id = asString(input.id);

    if (input.responseIdentity !== responseIdentity)
      return protocolFault("A route input allocation belongs to another response");

    const slots = asArray(input.slots).map((slotValue) => {
      const slot = asRecord(slotValue);

      exact(slot, ["name", "schema", "present", "defined"]);
      const schema = asRecord(slot.schema);

      exact(schema, ["kind", "optional"]);

      if (
        typeof slot.name !== "string" ||
        slot.name === "key" ||
        typeof slot.present !== "boolean" ||
        typeof slot.defined !== "boolean" ||
        (slot.defined && !slot.present) ||
        typeof schema.optional !== "boolean"
      )
        return protocolFault("Invalid metadata-only route input allocation");

      const kind = readInputSlotKind(schema.kind);

      if (!schema.optional && !slot.present)
        return protocolFault("Invalid metadata-only route input allocation");

      return {
        name: slot.name,
        schema: { kind, optional: schema.optional },
        present: slot.present,
        defined: slot.defined,
      };
    });

    if (new Set(slots.map((slot) => slot.name)).size !== slots.length)
      return protocolFault("A route input allocation repeats a slot name");

    return {
      id,
      responseIdentity,
      componentId: asString(input.componentId),
      ownerId: asString(input.ownerId),
      ...(input.waitingBoundaryOwnerId === undefined
        ? {}
        : { waitingBoundaryOwnerId: asString(input.waitingBoundaryOwnerId) }),
      slots,
    };
  });
  const ids = new Set(allocations.map((allocation) => allocation.id));

  if (ids.size !== allocations.length)
    return protocolFault("A progressive frame repeats a route input mapping allocation");

  return allocations;
}

function readShell(input: Record<string, unknown>): ProgressiveShellFrameV2 {
  if (input.version !== 2)
    return closureEvidenceFault(
      "The progressive shell is missing its required closure-bound version",
    );

  const closureBindings = readClosedClosureBindingsV1(input.closureBindings);

  if (!closureBindings)
    return closureEvidenceFault("The progressive shell has no canonical closure-binding pair");

  const common = [
    "kind",
    "version",
    "sequence",
    "responseIdentity",
    "buildIdentity",
    "renderIdentity",
    "request",
    "graphDelta",
    "asyncBoundaries",
    "boundaries",
    "boundaryHosts",
    "errorBoundaries",
    "inputAllocations",
  ];

  exact(input, [...common, "closureBindings"]);
  if (input.sequence !== 0) return protocolFault("Invalid progressive shell sequence");
  const graphDelta = readGraphDelta(input.graphDelta);

  if (graphDelta.objectStart !== 0)
    return protocolFault("The progressive shell graph must begin at object identity zero");

  const responseIdentity = asString(input.responseIdentity);
  const asyncBoundaries = readAsyncBoundaryHosts(input.asyncBoundaries);
  const boundaries = readBoundaries(input.boundaries);
  const boundaryHosts = readBoundaryHosts(input.boundaryHosts, boundaries);

  assertPendingHostsVisible(boundaries, boundaryHosts, asyncBoundaries);
  const shell: Omit<ProgressiveShellFrameV2, "version" | "closureBindings"> = {
    kind: "shell",
    sequence: 0,
    responseIdentity,
    buildIdentity: asString(input.buildIdentity),
    renderIdentity: asString(input.renderIdentity),
    request: readRequest(input.request),
    graphDelta,
    asyncBoundaries,
    boundaries,
    boundaryHosts,
    errorBoundaries: readErrorBoundarySelections(input.errorBoundaries),
    inputAllocations: readInputAllocations(input.inputAllocations, responseIdentity),
  };

  return { ...shell, kind: "shell" as const, version: 2 as const, closureBindings };
}

function readTerminal(input: Record<string, unknown>): ProgressiveBoundaryTerminalFrameV1 {
  exact(
    input,
    [
      "kind",
      "version",
      "sequence",
      "responseIdentity",
      "boundary",
      "outcome",
      "declaredBoundaries",
    ],
    [
      "graphDelta",
      "nativeOutputDigest",
      "inputAllocations",
      "asyncBoundaries",
      "boundaryHosts",
      "errorBoundaries",
      "errorView",
    ],
  );
  if (input.version !== 1) return protocolFault("Unsupported progressive terminal version");
  const outcome = input.outcome;

  if (
    outcome !== "fulfilled" &&
    outcome !== "failed" &&
    outcome !== "cancelled" &&
    outcome !== "client-deferred"
  )
    return protocolFault("Invalid progressive terminal outcome");

  const hasGraphDelta = Object.prototype.hasOwnProperty.call(input, "graphDelta");
  const hasNativeDigest = Object.prototype.hasOwnProperty.call(input, "nativeOutputDigest");
  const hasInputAllocations = Object.prototype.hasOwnProperty.call(input, "inputAllocations");
  const hasAsyncBoundaries = Object.prototype.hasOwnProperty.call(input, "asyncBoundaries");
  const hasBoundaryHosts = Object.prototype.hasOwnProperty.call(input, "boundaryHosts");
  const hasErrorBoundaries = Object.prototype.hasOwnProperty.call(input, "errorBoundaries");
  const hasErrorView = Object.prototype.hasOwnProperty.call(input, "errorView");
  const failedWithoutView = outcome === "failed" && !hasErrorView;

  if (
    (outcome === "fulfilled" || failedWithoutView) !== hasGraphDelta ||
    (outcome === "fulfilled") !== hasNativeDigest
  )
    return protocolFault(
      "A progressive rendered or failed outcome has an invalid graph or output digest",
    );

  if ((outcome === "fulfilled") !== hasInputAllocations)
    return protocolFault("Only a fulfilled progressive terminal may carry input allocations");

  if ((outcome === "fulfilled") !== hasAsyncBoundaries)
    return protocolFault(
      "Only a fulfilled progressive terminal may carry selected async host metadata",
    );

  if (
    (outcome === "fulfilled") !== hasBoundaryHosts ||
    (outcome === "fulfilled") !== hasErrorBoundaries
  )
    return protocolFault("Only a fulfilled progressive terminal may declare newly reachable hosts");

  if (hasErrorView && outcome !== "failed")
    return protocolFault("Only a failed terminal may carry an error-view replacement");

  const declaredBoundaries = readBoundaries(input.declaredBoundaries);

  if (outcome !== "fulfilled" && declaredBoundaries.length !== 0)
    return protocolFault("Only a fulfilled terminal may declare top-level child boundaries");

  if (
    hasNativeDigest &&
    (typeof input.nativeOutputDigest !== "string" ||
      !/^[0-9a-f]{64}$/.test(input.nativeOutputDigest))
  )
    return protocolFault("Invalid progressive native output digest");

  const responseIdentity = asString(input.responseIdentity);
  const asyncBoundaries = hasAsyncBoundaries
    ? readAsyncBoundaryHosts(input.asyncBoundaries)
    : undefined;
  const boundaryHosts = hasBoundaryHosts
    ? readBoundaryHosts(input.boundaryHosts, declaredBoundaries)
    : undefined;

  if (asyncBoundaries && boundaryHosts)
    assertPendingHostsVisible(declaredBoundaries, boundaryHosts, asyncBoundaries);

  const errorBoundaries = hasErrorBoundaries
    ? readErrorBoundarySelections(input.errorBoundaries)
    : undefined;
  const errorView = hasErrorView ? readErrorView(input.errorView, responseIdentity) : undefined;

  return {
    kind: "boundary-terminal",
    version: 1,
    sequence: asCount(input.sequence),
    responseIdentity,
    boundary: readBoundary(input.boundary),
    outcome,
    declaredBoundaries,
    ...(asyncBoundaries ? { asyncBoundaries } : {}),
    ...(boundaryHosts ? { boundaryHosts } : {}),
    ...(errorBoundaries ? { errorBoundaries } : {}),
    ...(errorView ? { errorView } : {}),
    ...(hasInputAllocations
      ? { inputAllocations: readInputAllocations(input.inputAllocations, responseIdentity) }
      : {}),
    ...(input.graphDelta === undefined ? {} : { graphDelta: readGraphDelta(input.graphDelta) }),
    ...(input.nativeOutputDigest === undefined
      ? {}
      : { nativeOutputDigest: input.nativeOutputDigest as string }),
  };
}

function readComplete(input: Record<string, unknown>): ProgressiveCompleteFrameV1 {
  exact(input, [
    "kind",
    "version",
    "sequence",
    "responseIdentity",
    "registeredCount",
    "terminalCount",
    "objectCount",
    "fulfilledCount",
    "failedCount",
    "cancelledCount",
    "clientDeferredCount",
    "digestAlgorithm",
    "digest",
  ]);

  if (
    input.version !== 1 ||
    input.digestAlgorithm !== PROGRESSIVE_DIGEST_ALGORITHM ||
    typeof input.digest !== "string" ||
    !/^[0-9a-f]{64}$/.test(input.digest)
  )
    return protocolFault("Invalid progressive completion marker");

  return {
    kind: "complete",
    version: 1,
    sequence: asCount(input.sequence),
    responseIdentity: asString(input.responseIdentity),
    registeredCount: asCount(input.registeredCount),
    terminalCount: asCount(input.terminalCount),
    objectCount: asCount(input.objectCount),
    fulfilledCount: asCount(input.fulfilledCount),
    failedCount: asCount(input.failedCount),
    cancelledCount: asCount(input.cancelledCount),
    clientDeferredCount: asCount(input.clientDeferredCount),
    digestAlgorithm: PROGRESSIVE_DIGEST_ALGORITHM,
    digest: input.digest,
  };
}
/** @internal Parse only a bounded canonical frame; no route state is published here. */
export function parseProgressiveFrame(
  canonicalText: string,
  maxFrameBytes: number,
  expectedClosureBindings?: ClosedClosureBindingsV1,
): ProgressiveFrame {
  if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 1)
    return protocolFault("The progressive frame byte limit is invalid");

  const byteLength = utf8Length(canonicalText, maxFrameBytes);

  if (byteLength > maxFrameBytes)
    return protocolFault("A progressive frame exceeded its byte limit");

  let parsed: unknown;

  try {
    parsed = JSON.parse(canonicalText);
  } catch {
    return protocolFault("Invalid progressive frame JSON");
  }

  const input = asRecord(parsed);

  if (input.kind === "shell" && expectedClosureBindings) {
    if (input.version !== 2)
      return closureEvidenceFault(
        "The progressive shell is missing its required closure-bound version",
      );

    const closureBindings = readClosedClosureBindingsV1(input.closureBindings);

    if (!closureBindings || !sameClosedClosureBindings(closureBindings, expectedClosureBindings))
      return closureEvidenceFault(
        "The progressive shell does not match the selected target closure bindings",
      );
  }

  if (canonicalProgressiveFrameText(parsed, maxFrameBytes) !== canonicalText)
    return protocolFault("A progressive frame is not canonical JSON");

  switch (input.kind) {
    case "shell":
      return readShell(input);
    case "boundary-terminal":
      return readTerminal(input);
    case "complete":
      return readComplete(input);
    default:
      return protocolFault("Unknown progressive frame kind");
  }
}

/** @internal Canonical SHA-256 input bytes for one chained frame. */
export function progressiveFrameDigestInput(
  previous: string,
  canonicalText: string,
): Uint8Array<ArrayBuffer> {
  if (!/^[0-9a-f]{64}$/.test(previous))
    return protocolFault("Invalid progressive digest chain state");

  if (typeof TextEncoder === "undefined")
    return protocolFault("This environment cannot encode the progressive SHA-256 chain input");

  return new TextEncoder().encode(PROGRESSIVE_DIGEST_DOMAIN + previous + "\0" + canonicalText);
}

/** @internal Verify one bounded prefix frame with the platform's actual WebCrypto SHA-256. */
export async function progressiveFrameDigest(
  previous: string,
  canonicalText: string,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;

  if (!subtle) return protocolFault("This browser cannot verify the progressive SHA-256 chain");
  const bytes = progressiveFrameDigestInput(previous, canonicalText);
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes));

  return [...digest].map((part) => part.toString(16).padStart(2, "0")).join("");
}

export interface ProgressiveRegionMeasure {
  /** Parsed nodes counted against `maxRegionNodes`. */
  readonly nodeCount: number;
  /** UTF-8 text/comment bytes counted against `maxRegionTextBytes`. */
  readonly textBytes: number;
  /** Bounded in-memory admission weight; this is not the original HTML wire length. */
  readonly estimatedBytes: number;
  /** Compact JSON for the shared canonical native tuple when requested. */
  readonly canonicalText?: string;
}

function utf8Length(value: string, maximum = Number.MAX_SAFE_INTEGER): number {
  let bytes = 0;

  for (let index = 0; index < value.length; index++) {
    const current = value.charCodeAt(index);

    if (current <= 0x7f) bytes++;
    else if (current <= 0x7ff) bytes += 2;
    else if (
      current >= 0xd800 &&
      current <= 0xdbff &&
      index + 1 < value.length &&
      value.charCodeAt(index + 1) >= 0xdc00 &&
      value.charCodeAt(index + 1) <= 0xdfff
    ) {
      bytes += 4;
      index++;
    } else bytes += 3;

    if (bytes > maximum)
      return protocolFault("Progressive native data exceeded its finite byte bound");
  }

  return bytes;
}

function compareStrings(left: string | null, right: string | null): number {
  const a = left ?? "";
  const b = right ?? "";

  return a < b ? -1 : a > b ? 1 : 0;
}

type ProgressiveAttributeSortKey = readonly [
  namespaceURI: string | null,
  prefix: string | null,
  localName: string,
  name: string,
  value: string,
];

/** @internal Bound and optionally canonicalize parsed template content without recursive traversal. */
export function measureProgressiveRegion(
  region: DocumentFragment,
  limits: ProgressiveProtocolLimits,
  includeCanonical = false,
): ProgressiveRegionMeasure {
  let nodeCount = 0;
  let textBytes = 0;
  let estimatedBytes = 0;
  let canonicalUpperBound = 16;
  const addString = (value: string | null): void => {
    if (value === null) return;
    const bytes = utf8Length(value, limits.maxQueuedBytes - estimatedBytes);

    estimatedBytes += bytes;
    canonicalUpperBound += value.length * 6 + 4;

    if (estimatedBytes > limits.maxQueuedBytes || canonicalUpperBound > limits.maxQueuedBytes)
      protocolFault("A progressive native region exceeded its observed memory bound");
  };
  const makeTuple = (
    node: Node,
  ): {
    tuple: unknown[];
    children: NodeListOf<ChildNode> | null;
    templateContent?: DocumentFragment;
  } => {
    nodeCount++;
    estimatedBytes += 32;
    canonicalUpperBound += 64;

    if (
      nodeCount > limits.maxRegionNodes ||
      estimatedBytes > limits.maxQueuedBytes ||
      canonicalUpperBound > limits.maxQueuedBytes
    )
      protocolFault("A progressive template exceeded its finite native-region bounds");

    if (node.nodeType === 11) return { tuple: [11], children: node.childNodes };

    if (node.nodeType === 1) {
      const element = node as Element;
      let templateContent: DocumentFragment | undefined;

      if (
        element.namespaceURI === "http://www.w3.org/1999/xhtml" &&
        element.localName === "template"
      ) {
        templateContent = (element as HTMLTemplateElement).content;
        addString("template.content");
        estimatedBytes += 16;
        canonicalUpperBound += 32;

        if (estimatedBytes > limits.maxQueuedBytes || canonicalUpperBound > limits.maxQueuedBytes)
          protocolFault("A progressive native region exceeded its observed memory bound");
      }

      const name = [element.namespaceURI, element.prefix, element.localName] as const;

      for (const part of name) addString(part);
      const attributes: ProgressiveAttributeSortKey[] = [];

      for (let attributeIndex = 0; attributeIndex < element.attributes.length; attributeIndex++) {
        const attribute = element.attributes.item(attributeIndex)!;
        const item = [
          attribute.namespaceURI,
          attribute.prefix,
          attribute.localName,
          attribute.name,
          attribute.value,
        ] as const;

        for (const part of item) addString(part);
        estimatedBytes += 16;
        canonicalUpperBound += 32;

        if (estimatedBytes > limits.maxQueuedBytes || canonicalUpperBound > limits.maxQueuedBytes)
          protocolFault("A progressive native region exceeded its observed memory bound");

        attributes.push(item);
      }

      attributes.sort(
        (left, right) =>
          compareStrings(left[0], right[0]) ||
          compareStrings(left[1], right[1]) ||
          compareStrings(left[2], right[2]) ||
          compareStrings(left[3], right[3]) ||
          compareStrings(left[4], right[4]),
      );
      return {
        tuple: [1, ...name, attributes],
        children: element.childNodes,
        ...(templateContent ? { templateContent } : {}),
      };
    }

    if (node.nodeType === 3 || node.nodeType === 8) {
      const data = (node as CharacterData).data;
      const bytes = utf8Length(data, limits.maxRegionTextBytes - textBytes);

      textBytes += bytes;
      addString(data);

      if (textBytes > limits.maxRegionTextBytes)
        protocolFault("A progressive template exceeded its text byte limit");

      return { tuple: [node.nodeType, data], children: null };
    }

    return protocolFault("A progressive template contains an unsupported native node type");
  };

  const tree: unknown[] | undefined = includeCanonical ? [] : undefined;
  const pending: { readonly node: Node; readonly parent: unknown[]; readonly index: number }[] = [
    { node: region, parent: tree ?? [], index: 0 },
  ];

  while (pending.length) {
    const current = pending.pop()!;
    const { tuple, children, templateContent } = makeTuple(current.node);

    current.parent[current.index] = tuple;
    const childCount = children?.length ?? 0;
    const templateFragmentCount = templateContent ? 1 : 0;

    if (nodeCount + pending.length + childCount + templateFragmentCount > limits.maxRegionNodes)
      protocolFault("A progressive template exceeded its finite node limit");

    if (children) {
      const childNodes = Array.from(children);
      const childRecords: unknown[] | undefined = includeCanonical ? [] : undefined;

      if (childRecords) childRecords.length = childNodes.length;

      if (childRecords) tuple.push(childRecords);

      for (let index = childNodes.length - 1; index >= 0; index--) {
        if (childRecords) pending.push({ node: childNodes[index]!, parent: childRecords, index });
        else pending.push({ node: childNodes[index]!, parent: [], index: 0 });
      }
    }

    if (templateContent) {
      const edge: unknown[] = ["template.content", []];

      tuple.push(edge);
      pending.push({ node: templateContent, parent: edge, index: 1 });
    }
  }

  return {
    nodeCount,
    textBytes,
    estimatedBytes,
    ...(tree ? { canonicalText: JSON.stringify(tree[0]) } : {}),
  };
}
/** @internal Hash a bounded browser-native template tree using the shared tuple projection. */
export async function progressiveNativeOutputDigest(
  region: DocumentFragment,
  limits: ProgressiveProtocolLimits,
): Promise<string> {
  const measured = measureProgressiveRegion(region, limits, true);

  if (measured.nodeCount > limits.maxRegionNodes || measured.textBytes > limits.maxRegionTextBytes)
    return protocolFault("A progressive template exceeded its finite native-region bounds");

  const subtle = globalThis.crypto?.subtle;

  if (!subtle || typeof TextEncoder === "undefined")
    return protocolFault("This browser cannot verify the progressive native output digest");

  const digest = new Uint8Array(
    await subtle.digest("SHA-256", new TextEncoder().encode(measured.canonicalText!)),
  );

  return [...digest].map((part) => part.toString(16).padStart(2, "0")).join("");
}
function equalRequest(left: RouteResumeRequestV1, right: RouteResumeRequestV1): boolean {
  return canonicalProgressiveFrameText(left) === canonicalProgressiveFrameText(right);
}

function equalBoundaries(
  expected: readonly ProgressiveBoundaryIdentityV1[],
  actual: readonly ProgressiveBoundaryIdentityV1[],
): boolean {
  return (
    expected.length === actual.length &&
    expected.every((value, index) => boundaryIdentity(value) === boundaryIdentity(actual[index]!))
  );
}

function equalBoundaryHosts(
  expected: readonly ProgressiveBoundaryHostV1[],
  actual: readonly ProgressiveBoundaryHostV1[] | undefined,
): boolean {
  const values = actual ?? [];

  return (
    expected.length === values.length &&
    expected.every((value, index) => {
      const candidate = values[index]!;

      return (
        boundaryIdentity(value.boundary) === boundaryIdentity(candidate.boundary) &&
        value.loadingOwnerId === candidate.loadingOwnerId &&
        value.contentOwnerId === candidate.contentOwnerId
      );
    })
  );
}

function equalErrorBoundarySelections(
  expected: readonly ProgressiveErrorBoundarySelectionV1[],
  actual: readonly ProgressiveErrorBoundarySelectionV1[] | undefined,
): boolean {
  const values = actual ?? [];

  return (
    expected.length === values.length &&
    expected.every((value, index) => {
      const candidate = values[index]!;

      if (
        errorBoundaryIdentity(value.boundary) !== errorBoundaryIdentity(candidate.boundary) ||
        value.kind !== candidate.kind
      )
        return false;

      return value.kind === "content"
        ? candidate.kind === "content" && value.contentOwnerId === candidate.contentOwnerId
        : candidate.kind === "error" && value.viewOwnerId === candidate.viewOwnerId;
    })
  );
}

/** @internal Validate and publish one ordered response; any gap invalidates the session. */
export function createProgressiveProtocolSession(
  options: ProgressiveProtocolOptions,
): ProgressiveProtocolSession {
  const expectedClosureBindings = readClosedClosureBindingsV1(options.closureBindings);

  if (!expectedClosureBindings)
    closureEvidenceFault("The selected progressive deployment has invalid closure bindings");

  if (
    !options.responseIdentity ||
    !options.buildIdentity ||
    !options.renderIdentity ||
    !Number.isSafeInteger(options.limits.maxBoundaryCount) ||
    options.limits.maxBoundaryCount < 1 ||
    !Number.isSafeInteger(options.limits.maxBoundaryBytes) ||
    options.limits.maxBoundaryBytes < 1 ||
    !Number.isSafeInteger(options.limits.maxFrameBytes) ||
    options.limits.maxFrameBytes < 1 ||
    !Number.isSafeInteger(options.limits.maxQueuedBytes) ||
    options.limits.maxQueuedBytes < 1 ||
    !Number.isSafeInteger(options.limits.maxQueuedEvents) ||
    options.limits.maxQueuedEvents < 1 ||
    !Number.isSafeInteger(options.limits.maxRegionNodes) ||
    options.limits.maxRegionNodes < 1 ||
    !Number.isSafeInteger(options.limits.maxRegionTextBytes) ||
    options.limits.maxRegionTextBytes < 1
  )
    protocolFault("Invalid progressive response scope or finite limits");

  let registered = new Map<string, ProgressiveBoundaryIdentityV1>();
  let wireOnlyBoundaries = new Set<string>();
  let visibleAsyncBoundaries = new Map<string, AsyncBoundaryHostRecordV1>();
  let registeredErrorBoundaries = new Map<string, ProgressiveErrorBoundarySelectionV1>();
  let outcomes = new Map<string, ProgressiveOutcomeV1>();
  let inputAllocations = new Map<string, ProgressiveRouteMappedInputsAllocationV1>();
  let nextSequence = 0;
  let digest = EMPTY_DIGEST;
  let shellAccepted = false;
  let completed = false;
  let invalid = false;
  let abortTask: Promise<void> | undefined;

  const assertActive = (): void => {
    if (invalid || completed) protocolFault("The progressive response session is not active");
  };

  const invalidate = async (reason: unknown): Promise<void> => {
    if (invalid) {
      await abortTask;
      return;
    }

    invalid = true;
    abortTask = Promise.resolve().then(() => options.hooks.abort(reason));
    await abortTask;
  };

  const verifyResponse = (identity: string): void => {
    if (identity !== options.responseIdentity)
      protocolFault("A progressive frame belongs to another response");
  };

  const assertNewAllocations = (
    allocations: readonly ProgressiveRouteMappedInputsAllocationV1[],
  ): void => {
    for (const allocation of allocations)
      if (inputAllocations.has(allocation.id))
        protocolFault("A progressive response repeats a route input mapping allocation");
  };

  const assertNewAsyncBoundaryHosts = (hosts: readonly AsyncBoundaryHostRecordV1[]): void => {
    if (visibleAsyncBoundaries.size + hosts.length > options.limits.maxBoundaryCount)
      protocolFault("The progressive async host count exceeded its finite limit");

    for (const host of hosts)
      if (visibleAsyncBoundaries.has(boundaryIdentity(host.boundary)))
        protocolFault("A progressive response repeated an admitted async host identity");
  };

  const activatePublished = async (
    activate: ProgressivePreparedAdmission["activate"],
    deliver?: () => void,
  ): Promise<void> => {
    let notificationFailed = false;
    let notificationFailure: unknown;

    try {
      deliver?.();
    } catch (error) {
      notificationFailed = true;
      notificationFailure = error;
    }

    try {
      await activate(assertActive);
    } catch (error) {
      if (notificationFailed)
        throw new AggregateError(
          [notificationFailure, error],
          "Progressive notification and activation failed",
          { cause: notificationFailure },
        );

      throw error;
    }

    if (notificationFailed) throw notificationFailure;
  };

  const admit = async (
    stage: ProgressivePreparedAdmission,
    publishProtocol: () => void,
    expected: readonly ProgressiveBoundaryIdentityV1[],
    parent?: ProgressiveBoundaryIdentityV1,
    errorViewParent?: string,
    expectedHosts: readonly ProgressiveBoundaryHostV1[] = [],
    expectedErrors: readonly ProgressiveErrorBoundarySelectionV1[] = [],
    expectedAsync: readonly AsyncBoundaryHostRecordV1[] = [],
    requireWireOnly = false,
    allowWireOnly = false,
  ): Promise<void> => {
    let committed = false;
    const preparePublication = stage.preparePublication;
    const recheck = stage.recheck;
    const seal = stage.seal;
    const publish = stage.publish;
    const activate = stage.activate;
    const rollback = stage.rollback;
    const requiresNative = stage.requiresNative === true;

    try {
      if (stage.admission === "wire-only" && !allowWireOnly)
        protocolFault("Only an obsolete progressive terminal can use wire-only admission");

      if (requireWireOnly && stage.admission !== "wire-only")
        protocolFault("A revoked progressive wire boundary cannot regain live route authority");

      if (stage.admission === "wire-only") {
        if (
          stage.boundaries.length ||
          stage.asyncBoundaries.length ||
          stage.boundaryHosts?.length ||
          stage.errorBoundaries?.length
        )
          protocolFault("A wire-only progressive terminal cannot carry live route admissions");

        await preparePublication(assertActive);
        assertActive();
        recheck();
        assertActive();
        publish();
        publishProtocol();
        committed = true;
        await activatePublished(activate);

        return;
      }

      if (stage.admission !== "live")
        protocolFault("A progressive frame has no explicit route admission state");

      if (!equalBoundaries(expected, stage.boundaries))
        protocolFault("The progressive frame declarations do not match actual runtime boundaries");

      if (
        !equalBoundaryHosts(expectedHosts, stage.boundaryHosts) ||
        !equalErrorBoundarySelections(expectedErrors, stage.errorBoundaries)
      )
        protocolFault("The progressive frame Owner sidecars do not match actual route authorities");

      if (!equalAsyncBoundaryHosts(expectedAsync, stage.asyncBoundaries))
        protocolFault(
          "The progressive selected async inventory does not match actual route authorities",
        );

      assertNewAsyncBoundaryHosts(expectedAsync);
      const local = new Set<string>();

      for (const boundary of stage.boundaries) {
        const key = boundaryIdentity(boundary);

        if (local.has(key) || registered.has(key))
          protocolFault("A progressive boundary identity was registered more than once");

        local.add(key);

        if (wireOnlyBoundaries.has(key))
          protocolFault("A revoked progressive wire boundary cannot become a live route admission");

        if (parent && !options.hooks.isDescendant(parent, boundary))
          protocolFault("A progressive child boundary has another Owner ancestry");

        if (errorViewParent && !options.hooks.isErrorViewDescendant(errorViewParent, boundary))
          protocolFault("An error-view child boundary has another Owner ancestry");
      }

      if (registered.size + stage.boundaries.length > options.limits.maxBoundaryCount)
        protocolFault("The progressive boundary count exceeded its finite limit");

      await preparePublication(assertActive);
      assertActive();

      if (requiresNative && !seal)
        protocolFault("A required native participant has no actual prepared seal");

      recheck();
      assertActive();

      if (seal) {
        const commit = seal();

        if (!commit)
          protocolFault("Required native adoption refused the pending progressive candidate");

        commit.publish();
        publish();
        publishProtocol();
        committed = true;
        await activatePublished(activate, commit.notifications.deliver);
      } else {
        publish();
        publishProtocol();
        committed = true;
        await activatePublished(activate);
      }
    } catch (error) {
      if (committed) throw error;

      try {
        await rollback(error);
      } catch (rollbackFailure) {
        throw new AggregateError(
          [error, rollbackFailure],
          "Progressive admission and rollback failed",
          {
            cause: error,
          },
        );
      }

      throw error;
    }
  };

  const accept = async (text: string, region?: DocumentFragment): Promise<ProgressiveFrame> => {
    assertActive();
    let frame: ProgressiveFrame;

    try {
      frame = parseProgressiveFrame(text, options.limits.maxFrameBytes, expectedClosureBindings);

      if (frame.sequence !== nextSequence)
        protocolFault("Progressive frame sequence is missing, duplicated, or reordered");

      if (frame.kind === "boundary-terminal") {
        const expectedDigest =
          frame.outcome === "fulfilled"
            ? frame.nativeOutputDigest
            : frame.outcome === "failed"
              ? frame.errorView?.nativeOutputDigest
              : undefined;

        if (expectedDigest !== undefined) {
          if (
            !region ||
            (await progressiveNativeOutputDigest(region, options.limits)) !== expectedDigest
          )
            protocolFault("A progressive template does not match its native output digest");
        } else if (region) {
          protocolFault(
            "A progressive terminal without a selected output cannot carry a native template",
          );
        }
      }

      if (!shellAccepted) {
        if (frame.kind !== "shell")
          protocolFault("The progressive response does not begin with its shell");

        if (
          frame.version !== 2 ||
          !sameClosedClosureBindings(frame.closureBindings, expectedClosureBindings)
        )
          closureEvidenceFault(
            "The progressive shell does not match the selected closure-binding pair",
          );

        if (
          frame.responseIdentity !== options.responseIdentity ||
          frame.buildIdentity !== options.buildIdentity ||
          frame.renderIdentity !== options.renderIdentity ||
          !equalRequest(frame.request, options.request)
        )
          protocolFault("The progressive shell does not match the selected route transaction");

        if (frame.boundaries.length > options.limits.maxBoundaryCount)
          protocolFault("The progressive shell exceeded its boundary limit");

        assertPendingHostsVisible(frame.boundaries, frame.boundaryHosts, frame.asyncBoundaries);
        assertNewAsyncBoundaryHosts(frame.asyncBoundaries);
        assertNewAllocations(frame.inputAllocations);
        const nextDigest = await progressiveFrameDigest(digest, text);

        assertActive();
        const stage = await options.hooks.prepareShell(frame);

        for (const selected of frame.errorBoundaries) {
          const identity = errorBoundaryIdentity(selected.boundary);

          if (registeredErrorBoundaries.has(identity))
            protocolFault("A progressive shell repeats an error-boundary range");
        }

        const nextRegistered = new Map(registered);
        const nextErrors = new Map(registeredErrorBoundaries);
        const nextAsync = new Map(visibleAsyncBoundaries);
        const nextAllocations = new Map(inputAllocations);

        for (const boundary of frame.boundaries)
          nextRegistered.set(boundaryIdentity(boundary), boundary);

        for (const selected of frame.errorBoundaries)
          nextErrors.set(errorBoundaryIdentity(selected.boundary), selected);

        for (const host of frame.asyncBoundaries)
          nextAsync.set(boundaryIdentity(host.boundary), host);

        for (const allocation of frame.inputAllocations)
          nextAllocations.set(allocation.id, allocation);

        const sequence = nextSequence + 1;
        const publishProtocol = (): void => {
          registered = nextRegistered;
          registeredErrorBoundaries = nextErrors;
          visibleAsyncBoundaries = nextAsync;
          inputAllocations = nextAllocations;
          digest = nextDigest;
          shellAccepted = true;
          nextSequence = sequence;
        };

        await admit(
          stage,
          publishProtocol,
          frame.boundaries,
          undefined,
          undefined,
          frame.boundaryHosts,
          frame.errorBoundaries,
          frame.asyncBoundaries,
        );
        return frame;
      }

      verifyResponse(frame.responseIdentity);

      if (frame.kind === "shell")
        protocolFault("A progressive response cannot register a second shell");

      if (frame.kind === "boundary-terminal") {
        const key = boundaryIdentity(frame.boundary);

        if (!registered.has(key) || outcomes.has(key))
          protocolFault("A progressive terminal has no unique pending boundary");

        if (
          frame.outcome === "client-deferred" &&
          !options.hooks.allowsClientDeferred(frame.boundary)
        )
          protocolFault("Client deferral is not authorized for this actual boundary");

        const declared =
          frame.outcome === "fulfilled"
            ? frame.declaredBoundaries
            : (frame.errorView?.declaredBoundaries ?? []);
        const declaredHosts =
          frame.outcome === "fulfilled"
            ? (frame.boundaryHosts ?? [])
            : (frame.errorView?.boundaryHosts ?? []);
        const newErrorBoundaries =
          frame.outcome === "fulfilled"
            ? (frame.errorBoundaries ?? [])
            : (frame.errorView?.errorBoundaries ?? []);
        const selectedAsync =
          frame.outcome === "fulfilled"
            ? (frame.asyncBoundaries ?? [])
            : (frame.errorView?.asyncBoundaries ?? []);

        assertPendingHostsVisible(declared, declaredHosts, selectedAsync);
        assertNewAsyncBoundaryHosts(selectedAsync);

        for (const child of declared) {
          const childKey = boundaryIdentity(child);

          if (registered.has(childKey) || outcomes.has(childKey))
            protocolFault("A progressive child boundary was already registered");
        }

        if (registered.size + declared.length > options.limits.maxBoundaryCount)
          protocolFault("The progressive boundary count exceeded its finite limit");

        for (const selected of newErrorBoundaries) {
          if (registeredErrorBoundaries.has(errorBoundaryIdentity(selected.boundary)))
            protocolFault("A progressive frame repeats an error-boundary range");
        }

        if (frame.errorView) {
          const current = registeredErrorBoundaries.get(
            errorBoundaryIdentity(frame.errorView.boundary),
          );

          if (!current || current.kind !== "content")
            protocolFault("An error view has no admitted content selection at its actual range");
        }

        const allocations =
          frame.outcome === "fulfilled"
            ? (frame.inputAllocations ?? [])
            : (frame.errorView?.inputAllocations ?? []);

        assertNewAllocations(allocations);

        const nextDigest = await progressiveFrameDigest(digest, text);

        assertActive();
        const stage = await options.hooks.prepareBoundary(frame, region!);
        const nextRegistered = new Map(registered);
        const nextWireOnly = new Set(wireOnlyBoundaries);
        const nextErrors = new Map(registeredErrorBoundaries);
        const nextAsync = new Map(visibleAsyncBoundaries);
        const nextAllocations = new Map(inputAllocations);
        const nextOutcomes = new Map(outcomes);
        const isWireOnly = stage.admission === "wire-only";

        for (const boundary of declared) {
          const childKey = boundaryIdentity(boundary);

          nextRegistered.set(childKey, boundary);
          if (isWireOnly) nextWireOnly.add(childKey);
        }

        for (const selected of newErrorBoundaries)
          nextErrors.set(errorBoundaryIdentity(selected.boundary), selected);

        for (const host of selectedAsync) nextAsync.set(boundaryIdentity(host.boundary), host);
        for (const allocation of allocations) nextAllocations.set(allocation.id, allocation);

        if (frame.errorView)
          nextErrors.set(errorBoundaryIdentity(frame.errorView.boundary), {
            boundary: frame.errorView.boundary,
            kind: "error",
            viewOwnerId: frame.errorView.viewOwnerId,
          });

        nextOutcomes.set(key, frame.outcome);
        if (isWireOnly) nextWireOnly.add(key);

        const sequence = nextSequence + 1;
        const publishProtocol = (): void => {
          registered = nextRegistered;
          wireOnlyBoundaries = nextWireOnly;
          registeredErrorBoundaries = nextErrors;
          visibleAsyncBoundaries = nextAsync;
          inputAllocations = nextAllocations;
          outcomes = nextOutcomes;
          digest = nextDigest;
          nextSequence = sequence;
        };

        await admit(
          stage,
          publishProtocol,
          declared,
          frame.outcome === "fulfilled" ? frame.boundary : undefined,
          frame.errorView?.viewOwnerId,
          declaredHosts,
          newErrorBoundaries,
          selectedAsync,
          wireOnlyBoundaries.has(key),
          true,
        );
        return frame;
      }

      if (frame.kind !== "complete") protocolFault("Invalid progressive completion ordering");

      if (frame.sequence !== nextSequence || frame.digest !== digest)
        protocolFault("The progressive completion digest or sequence does not match");

      const counts = { fulfilled: 0, failed: 0, cancelled: 0, "client-deferred": 0 };

      for (const outcome of outcomes.values()) counts[outcome]++;

      if (
        frame.registeredCount !== registered.size ||
        frame.terminalCount !== outcomes.size ||
        frame.terminalCount !== registered.size ||
        frame.objectCount !== options.hooks.graphObjectCount() ||
        frame.fulfilledCount !== counts.fulfilled ||
        frame.failedCount !== counts.failed ||
        frame.cancelledCount !== counts.cancelled ||
        frame.clientDeferredCount !== counts["client-deferred"]
      )
        protocolFault("The progressive completion counts do not close every declared boundary");

      await options.hooks.finish(frame);
      assertActive();
      completed = true;
      nextSequence++;
      return frame;
    } catch (error) {
      if (!invalid) {
        // The document consumer joins the retained abort task to report hook cleanup failures.
        void invalidate(error).catch(() => undefined);
      }

      throw error;
    }
  };

  return {
    accept,
    async eof() {
      if (completed) return;
      const error = new RenderFault(
        "resume-progressive",
        "The progressive response ended before its complete marker",
      );

      if (!invalid) {
        // The document consumer joins the retained abort task to report hook cleanup failures.
        void invalidate(error).catch(() => undefined);
      }

      throw error;
    },
    abort(reason) {
      return invalidate(reason);
    },
    get complete() {
      return completed;
    },
    get digest() {
      return digest;
    },
    get registeredCount() {
      return registered.size;
    },
    get terminalCount() {
      return outcomes.size;
    },
  };
}
