import type {
  AdmissionCandidateRow,
  AdmissionCommitPlan,
  AuthorityCommitPlan,
  AuthorityReadProviderResult,
  AuthorityRow,
  AuthorityQuery,
  AuthorityTransitionPlan,
  CommitAttemptRow,
  CommitExclusionPlan,
  CommitExclusionReceipt,
  DoAlarmApplyEffect,
  EffectiveIntentRow,
  ExternalStepRow,
  AppliedSelectorRangeAssociationRow,
  AttemptRow,
  CandidateInitializationRecord,
  CapturedGenerationOverride,
  CapturedPublicationRetryOverride,
  CandidateInitializationClosureRow,
  CloudflareDeploymentObservation,
  CandidateIdentity,
  CandidateIdentityBasis,
  CandidateHistoryLink,
  CanonicalIntent,
  CloudflareStaticAdmissionRequestV3,
  CompleteArtifactSet,
  FreshnessChoice,
  FrozenOutcomeSet,
  GenerationStart,
  InitializationClosureReceipt,
  KeyAddress,
  KeyAssociationRow,
  OperationPhase,
  OperationRow,
  OperationSettlementProjection,
  PageAgeSetting,
  PayloadContentMap,
  PayloadKind,
  PolicyInstant,
  ProducerAssociation,
  ProducerMetadataBytes,
  ProviderActionRequest,
  ProviderHandoffEvidence,
  ProviderObservation,
  ProviderReceipt,
  ReadDigest,
  RegenerationRetryStateRow,
  RegenerationRequestAnchor,
  ResolvedAgeStalePolicy,
  ResolvedGenerationBudget,
  ResolvedInvalidationBudgets,
  ResolvedPublicationRetryBudget,
  RefreshWakeSchedulePlan,
  SealedPayloadRef,
  SemanticSelector,
  SelectorIndexRange,
  SelectorIndexRow,
  SelectorMaterializationProgressRow,
  SelectorManifest,
  StaticGenerationAdmissionRequestV1,
  StaticGenerationAdmissionResultV1,
  StaticSelectedRowPayloadV1,
  StaticRevisionPolicyV1,
  StaticSelectedRowGraphValueV1,
  StaticSelectedRowGraphObjectV1,
  StaticSelectedRowGraphV1,
  SelectedPendingRow,
  SelectedPreCandidateClosureRow,
  TransitionReceipt,
  SharedLiveActivationEvidence,
  ScopeFenceRow,
  StrongAuthorityReadPlan,
  SupersededRevisionRow,
  PublicationRevisionRow,
  VariantGenerationRow,
  VariantPointerRow,
  WakeMembership,
  WakeScheduleRow,
} from "./static-authority-types.ts";

type SelectorMaterializationAuthorityQuery = Extract<
  AuthorityQuery,
  { readonly kind: "selector-materialization-progress" | "applied-selector-ranges" }
>;
const STATIC_ADMISSION_URL_BASE = "https://hesperia.invalid";

const payloadKinds: readonly PayloadKind[] = [
  "canonical-intent",
  "idempotency-key",
  "static-selected-row",
  "static-revision-policy",
  "selected-compatibility",
  "selected-election-proposal",
  "selector-entry",
  "selector-manifest",
  "admission-candidate",
  "queue-delivery-envelope",
  "admission-plan",
  "regeneration-request-anchor",
  "candidate-initialization",
  "wake-envelope",
  "generation-start",
  "document-body",
  "navigation-body",
  "producer-metadata",
  "raw-finalized-tags",
  "producer-association",
  "provider-request",
  "provider-receipt",
  "provider-observation",
  "frozen-outcomes",
  "selector-range",
  "shared-live-activation",
  "authority-commit-plan",
];

type WireValue =
  | readonly ["null"]
  | readonly ["string", string]
  | readonly ["boolean", boolean]
  | readonly ["number", number]
  | readonly ["bytes", readonly number[]]
  | readonly ["array", readonly WireValue[]]
  | readonly ["object", readonly (readonly [string, WireValue])[]];

export interface EncodedPayload {
  readonly bytes: Uint8Array;
  readonly digest: ReadDigest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    value instanceof Uint8Array
  )
    return false;

  const prototype = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}

function ownDataKeys(value: Record<string, unknown>): readonly string[] | null {
  const keys = Reflect.ownKeys(value);

  if (keys.some((key) => typeof key !== "string")) return null;

  const stringKeys = keys as string[];

  for (const key of stringKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor) || descriptor.enumerable !== true) return null;
  }

  return stringKeys;
}

function isDenseArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false;

  const keys = Reflect.ownKeys(value);

  if (keys.some((key) => typeof key === "symbol")) return false;

  const names = keys.filter((key): key is string => typeof key === "string");

  if (names.some((name) => name !== "length" && !/^(0|[1-9][0-9]*)$/.test(name))) return false;

  if (names.length !== value.length + 1) return false;

  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor || !("value" in descriptor) || descriptor.enumerable !== true) return false;
  }

  return true;
}

function hasExactKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): value is Record<string, unknown> {
  if (!isRecord(value)) return false;

  const keys = ownDataKeys(value);

  if (!keys) return false;

  const allowed = new Set([...required, ...optional]);

  if (keys.some((key) => !allowed.has(key))) return false;

  return required.every((key) => keys.includes(key));
}

function safeTree(value: unknown, stack = new WeakSet<object>()): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;

  if (typeof value === "number") return Number.isFinite(value);

  if (value instanceof Uint8Array) return true;

  if (typeof value !== "object") return false;

  if (stack.has(value)) return false;

  stack.add(value);

  let valid: boolean;

  if (Array.isArray(value)) {
    valid = isDenseArray(value) && value.every((item) => safeTree(item, stack));
  } else if (isRecord(value)) {
    const keys = ownDataKeys(value);

    valid = keys !== null && keys.every((key) => safeTree(value[key], stack));
  } else {
    valid = false;
  }

  stack.delete(value);

  return valid;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function nonempty(value: unknown): value is string {
  return isString(value) && value.length > 0;
}

function integer(value: unknown, minimum = 0): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
}

function isDigest(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isInstant(value: unknown): value is PolicyInstant {
  return (
    hasExactKeys(value, ["epochMs", "observationId"]) &&
    integer(value.epochMs) &&
    nonempty(value.observationId)
  );
}

function isFreshness(value: unknown): value is FreshnessChoice {
  if (!isRecord(value) || !safeTree(value)) return false;

  if (value.mode === "revoke") return hasExactKeys(value, ["mode"]);

  return (
    value.mode === "retain-old" &&
    hasExactKeys(value, ["mode", "finiteStaleWindowMs"]) &&
    integer(value.finiteStaleWindowMs, 1)
  );
}

function isPageAgeSetting(value: unknown): value is PageAgeSetting {
  if (!isRecord(value)) return false;

  if (value.mode === "inherit" || value.mode === "disabled") return hasExactKeys(value, ["mode"]);

  return (
    value.mode === "finite" &&
    hasExactKeys(value, ["mode", "intervalMs"]) &&
    integer(value.intervalMs, 1)
  );
}

function isAgePolicy(value: unknown): value is ResolvedAgeStalePolicy {
  if (!isRecord(value) || !safeTree(value)) return false;

  if (value.mode === "disabled") return hasExactKeys(value, ["mode"]);

  return (
    value.mode === "finite" &&
    hasExactKeys(value, ["mode", "intervalMs", "source"]) &&
    integer(value.intervalMs, 1) &&
    isString(value.source) &&
    ["page", "project", "framework"].includes(value.source)
  );
}

function isGenerationBudget(value: unknown): value is ResolvedGenerationBudget {
  return (
    hasExactKeys(value, ["source", "durationMs"]) &&
    ["page", "project", "framework"].includes(String(value.source)) &&
    integer(value.durationMs, 1)
  );
}

function isRetryBudget(value: unknown): value is ResolvedPublicationRetryBudget {
  return (
    hasExactKeys(value, ["source", "additionalAttempts"]) &&
    ["page", "project", "framework"].includes(String(value.source)) &&
    integer(value.additionalAttempts)
  );
}

function isInvalidationBudgets(value: unknown): value is ResolvedInvalidationBudgets {
  return (
    hasExactKeys(value, [
      "initialDeadlineMs",
      "recoveryAttemptMs",
      "recoveryAdmissionRetentionMs",
      "latestLookupGraceMs",
    ]) &&
    integer(value.initialDeadlineMs, 1) &&
    integer(value.recoveryAttemptMs, 1) &&
    integer(value.recoveryAdmissionRetentionMs, 1) &&
    integer(value.latestLookupGraceMs)
  );
}

function isCapturedGenerationOverride(value: unknown): value is CapturedGenerationOverride {
  if (!isRecord(value)) return false;

  if (value.kind === "absent") return hasExactKeys(value, ["kind"]);

  return (
    value.kind === "present" &&
    hasExactKeys(value, ["kind", "durationMs"]) &&
    integer(value.durationMs, 1)
  );
}

function isCapturedPublicationRetryOverride(
  value: unknown,
): value is CapturedPublicationRetryOverride {
  if (!isRecord(value)) return false;
  if (value.kind === "absent") return hasExactKeys(value, ["kind"]);
  return (
    value.kind === "present" &&
    hasExactKeys(value, ["kind", "additionalAttempts"]) &&
    integer(value.additionalAttempts)
  );
}

function isStaticRevisionPolicy(value: unknown): value is StaticRevisionPolicyV1 {
  if (
    !hasExactKeys(
      value,
      [
        "version",
        "scopeKey",
        "applicationId",
        "publicationId",
        "partitionId",
        "revision",
        "buildIdentity",
        "renderIdentity",
        "routeTreeIdentity",
        "rosterDigest",
        "projectFreshness",
        "projectStaleRetentionMs",
        "invalidationBudgets",
        "invalidationFreshness",
        "projectGenerationOverride",
        "projectRetryOverride",
        "routes",
      ],
      ["projectAgeSetting"],
    ) ||
    value.version !== 1 ||
    !nonempty(value.scopeKey) ||
    !nonempty(value.applicationId) ||
    !nonempty(value.publicationId) ||
    !nonempty(value.partitionId) ||
    !nonempty(value.revision) ||
    !nonempty(value.buildIdentity) ||
    !nonempty(value.renderIdentity) ||
    !nonempty(value.routeTreeIdentity) ||
    !isDigest(value.rosterDigest) ||
    (value.projectFreshness !== "revoke" && value.projectFreshness !== "retain") ||
    (value.projectStaleRetentionMs !== null && !integer(value.projectStaleRetentionMs, 1)) ||
    !isInvalidationBudgets(value.invalidationBudgets) ||
    (value.invalidationFreshness !== null && !isFreshness(value.invalidationFreshness)) ||
    !isCapturedGenerationOverride(value.projectGenerationOverride) ||
    !isCapturedPublicationRetryOverride(value.projectRetryOverride) ||
    !isDenseArray(value.routes) ||
    value.routes.length === 0
  )
    return false;

  if (
    value.projectFreshness === "revoke"
      ? !isRecord(value.invalidationFreshness) || value.invalidationFreshness.mode !== "revoke"
      : value.projectStaleRetentionMs === null
        ? value.invalidationFreshness !== null
        : !isRecord(value.invalidationFreshness) ||
          value.invalidationFreshness.mode !== "retain-old" ||
          value.invalidationFreshness.finiteStaleWindowMs !== value.projectStaleRetentionMs
  )
    return false;

  const projectOverride = value.projectGenerationOverride;
  const hasAgeSettings = Object.hasOwn(value, "projectAgeSetting");
  const projectAge = value.projectAgeSetting;

  if (hasAgeSettings && !isPageAgeSetting(projectAge)) return false;
  let previousRouteId: string | undefined;

  for (const route of value.routes) {
    if (
      !hasExactKeys(
        route,
        [
          "routeId",
          "passiveSelectionBytes",
          "freshness",
          "staleRetentionMs",
          "pageOverride",
          "resolved",
          "pageRetryOverride",
          "resolvedRetry",
        ],
        ["pageAgeSetting", "resolvedAgePolicy"],
      ) ||
      !nonempty(route.routeId) ||
      (previousRouteId !== undefined && route.routeId <= previousRouteId) ||
      !(route.passiveSelectionBytes instanceof Uint8Array) ||
      route.passiveSelectionBytes.byteLength === 0 ||
      (route.freshness !== "revoke" && route.freshness !== "retain") ||
      (route.staleRetentionMs !== null && !integer(route.staleRetentionMs, 1)) ||
      !isCapturedGenerationOverride(route.pageOverride) ||
      !isGenerationBudget(route.resolved) ||
      !isCapturedPublicationRetryOverride(route.pageRetryOverride) ||
      !isRetryBudget(route.resolvedRetry)
    )
      return false;

    const expected =
      route.pageOverride.kind === "present"
        ? { source: "page", durationMs: route.pageOverride.durationMs }
        : projectOverride.kind === "present"
          ? { source: "project", durationMs: projectOverride.durationMs }
          : { source: "framework", durationMs: 60_000 };

    if (
      route.resolved.source !== expected.source ||
      route.resolved.durationMs !== expected.durationMs
    )
      return false;

    const expectedRetry =
      route.pageRetryOverride.kind === "present"
        ? { source: "page", additionalAttempts: route.pageRetryOverride.additionalAttempts }
        : value.projectRetryOverride.kind === "present"
          ? { source: "project", additionalAttempts: value.projectRetryOverride.additionalAttempts }
          : { source: "framework", additionalAttempts: 3 };

    if (
      route.resolvedRetry.source !== expectedRetry.source ||
      route.resolvedRetry.additionalAttempts !== expectedRetry.additionalAttempts
    )
      return false;

    if (
      Object.hasOwn(route, "pageAgeSetting") !== hasAgeSettings ||
      Object.hasOwn(route, "resolvedAgePolicy") !== hasAgeSettings
    )
      return false;

    if (hasAgeSettings) {
      const pageAge = route.pageAgeSetting;

      if (
        !isPageAgeSetting(projectAge) ||
        !isPageAgeSetting(pageAge) ||
        !isAgePolicy(route.resolvedAgePolicy)
      )
        return false;

      const expectedAge =
        pageAge.mode === "finite"
          ? { mode: "finite", intervalMs: pageAge.intervalMs, source: "page" }
          : pageAge.mode === "disabled"
            ? { mode: "disabled" }
            : projectAge.mode === "finite"
              ? { mode: "finite", intervalMs: projectAge.intervalMs, source: "project" }
              : { mode: "disabled" };

      if (!sameData(route.resolvedAgePolicy, expectedAge)) return false;
    }

    previousRouteId = route.routeId;
  }

  return true;
}

function isRef(value: unknown, kind: string): value is SealedPayloadRef<PayloadKind> {
  return (
    hasExactKeys(value, ["kind", "objectKey", "digest", "byteLength"]) &&
    value.kind === kind &&
    nonempty(value.objectKey) &&
    isDigest(value.digest) &&
    integer(value.byteLength)
  );
}

function isKeyAddress(value: unknown): value is KeyAddress {
  return (
    hasExactKeys(value, ["scopeKey", "revision", "keyDigest", "keyBytes"]) &&
    nonempty(value.scopeKey) &&
    nonempty(value.revision) &&
    nonempty(value.keyDigest) &&
    isRef(value.keyBytes, "idempotency-key")
  );
}

function isSemanticSelector(value: unknown): value is SemanticSelector {
  if (!isRecord(value) || !safeTree(value)) return false;

  if (value.kind === "tag") return hasExactKeys(value, ["kind", "tagId"]) && nonempty(value.tagId);

  if (value.kind === "page")
    return hasExactKeys(value, ["kind", "pageId"]) && nonempty(value.pageId);

  if (value.kind === "route-branch")
    return (
      hasExactKeys(value, ["kind", "branchRouteNodeId", "routeTreeIdentity"]) &&
      nonempty(value.branchRouteNodeId) &&
      nonempty(value.routeTreeIdentity)
    );

  if (value.kind === "selected-regeneration") return isUnversionedSelectedTarget(value);

  return (
    value.kind === "variant" &&
    hasExactKeys(value, ["kind", "variantId", "pageId", "variantVersion"]) &&
    nonempty(value.variantId) &&
    nonempty(value.pageId) &&
    integer(value.variantVersion)
  );
}

function isSelectorManifest(value: unknown): value is SelectorManifest {
  return (
    hasExactKeys(value, ["selectorSetId", "entries", "count", "canonicalDigest"]) &&
    nonempty(value.selectorSetId) &&
    isDenseArray(value.entries) &&
    value.entries.every((entry) => isRef(entry, "selector-entry")) &&
    integer(value.count) &&
    value.count === value.entries.length &&
    isDigest(value.canonicalDigest)
  );
}

function isStaticSelectedRowGraphValue(value: unknown): value is StaticSelectedRowGraphValueV1 {
  if (!isDenseArray(value) || value.length === 0 || typeof value[0] !== "string") return false;

  switch (value[0]) {
    case "null":
    case "undefined":
      return value.length === 1;
    case "string":
      return value.length === 2 && typeof value[1] === "string";
    case "boolean":
      return value.length === 2 && typeof value[1] === "boolean";
    case "number":
      return (
        value.length === 2 &&
        ((typeof value[1] === "number" && Number.isFinite(value[1])) ||
          (typeof value[1] === "string" &&
            ["NaN", "Infinity", "-Infinity", "-0"].includes(value[1])))
      );
    case "bigint":
      return (
        value.length === 2 && typeof value[1] === "string" && /^(0|-?[1-9][0-9]*)$/.test(value[1])
      );
    case "reference":
      return value.length === 2 && integer(value[1]);
    default:
      return false;
  }
}

function isStaticSelectedRowGraphBase(value: unknown): boolean {
  return (
    isDenseArray(value) &&
    value.length === 2 &&
    isDenseArray(value[0]) &&
    value[0].every(
      (property) =>
        isDenseArray(property) &&
        property.length === 5 &&
        typeof property[0] === "string" &&
        isStaticSelectedRowGraphValue(property[1]) &&
        typeof property[2] === "boolean" &&
        typeof property[3] === "boolean" &&
        typeof property[4] === "boolean",
    ) &&
    typeof value[1] === "boolean"
  );
}

function isStaticSelectedRowGraphObject(value: unknown): value is StaticSelectedRowGraphObjectV1 {
  if (!isDenseArray(value) || typeof value[0] !== "string") return false;

  switch (value[0]) {
    case "array":
      return (
        value.length === 4 &&
        integer(value[1]) &&
        typeof value[2] === "boolean" &&
        isStaticSelectedRowGraphBase(value[3])
      );
    case "date":
      return (
        value.length === 3 &&
        isStaticSelectedRowGraphValue(value[1]) &&
        isStaticSelectedRowGraphBase(value[2])
      );
    case "map":
      return (
        value.length === 3 &&
        isDenseArray(value[1]) &&
        value[1].every(
          (entry) =>
            isDenseArray(entry) &&
            entry.length === 2 &&
            isStaticSelectedRowGraphValue(entry[0]) &&
            isStaticSelectedRowGraphValue(entry[1]),
        ) &&
        isStaticSelectedRowGraphBase(value[2])
      );
    case "set":
      return (
        value.length === 3 &&
        isDenseArray(value[1]) &&
        value[1].every(isStaticSelectedRowGraphValue) &&
        isStaticSelectedRowGraphBase(value[2])
      );
    case "object":
      return (
        value.length === 3 &&
        typeof value[1] === "boolean" &&
        isStaticSelectedRowGraphBase(value[2])
      );
    default:
      return false;
  }
}

function isStaticSelectedRowGraph(value: unknown): value is StaticSelectedRowGraphV1 {
  return (
    isDenseArray(value) &&
    value.length === 2 &&
    isStaticSelectedRowGraphValue(value[0]) &&
    isDenseArray(value[1]) &&
    value[1].every(isStaticSelectedRowGraphObject)
  );
}

function isStaticGenerationAdmissionRequestV1(
  value: unknown,
): value is StaticGenerationAdmissionRequestV1 {
  return (
    hasExactKeys(value, [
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
    ]) &&
    value.version === 1 &&
    nonempty(value.buildIdentity) &&
    nonempty(value.renderIdentity) &&
    nonempty(value.routeTreeIdentity) &&
    nonempty(value.routeId) &&
    nonempty(value.routeNodeId) &&
    isDenseArray(value.routeAncestorIds) &&
    value.routeAncestorIds.every(nonempty) &&
    typeof value.canonicalPathname === "string" &&
    isCanonicalStaticAdmissionPathname(value.canonicalPathname) &&
    nonempty(value.variantId) &&
    isStaticSelectedRowGraph(value.rowGraph) &&
    safeTree(value)
  );
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);

    if (code <= 0x1f || code === 0x7f) return true;
  }

  return false;
}

function isCanonicalStaticAdmissionPathname(pathname: string): boolean {
  if (
    !pathname.startsWith("/") ||
    pathname.startsWith("//") ||
    pathname.includes("?") ||
    pathname.includes("#") ||
    pathname.includes("\\") ||
    /%(?:2f|5c)/i.test(pathname) ||
    hasControlCharacter(pathname)
  )
    return false;

  let parsed: URL;

  try {
    parsed = new URL(pathname, STATIC_ADMISSION_URL_BASE);
  } catch {
    return false;
  }

  if (
    parsed.origin !== STATIC_ADMISSION_URL_BASE ||
    parsed.pathname !== pathname ||
    parsed.search !== "" ||
    parsed.hash !== ""
  )
    return false;

  const segments = pathname.slice(1).split("/");

  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]!;

    if (segment.length === 0 && index !== segments.length - 1) return false;
    let decoded: string;

    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return false;
    }

    if (
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      hasControlCharacter(decoded)
    )
      return false;
  }

  return true;
}

function isStaticSelectedRowPayloadV1(value: unknown): value is StaticSelectedRowPayloadV1 {
  return (
    hasExactKeys(value, [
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
    ]) &&
    isStaticGenerationAdmissionRequestV1({
      version: value.version,
      buildIdentity: value.buildIdentity,
      renderIdentity: value.renderIdentity,
      routeTreeIdentity: value.routeTreeIdentity,
      routeId: value.routeId,
      routeNodeId: value.routeNodeId,
      routeAncestorIds: value.routeAncestorIds,
      canonicalPathname: value.canonicalPathname,
      variantId: value.variantId,
      rowGraph: value.rowGraph,
    }) &&
    isDigest(value.planDigest) &&
    nonempty(value.scopeKey) &&
    nonempty(value.applicationId) &&
    nonempty(value.publicationId) &&
    nonempty(value.partitionId) &&
    nonempty(value.publicationRevision) &&
    safeTree(value)
  );
}

function freezeStaticTree<T>(value: T): T {
  if (typeof value !== "object" || value === null || value instanceof Uint8Array) return value;

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (descriptor && "value" in descriptor) freezeStaticTree(descriptor.value);
  }

  return Object.freeze(value);
}

/** @internal Validate and snapshot the minimal Worker-to-DO selected-row request. */
export function readStaticGenerationAdmissionRequestV1(
  value: unknown,
): StaticGenerationAdmissionRequestV1 | undefined {
  if (!isStaticGenerationAdmissionRequestV1(value)) return undefined;

  try {
    const snapshot: unknown = structuredClone(value);

    if (!isStaticGenerationAdmissionRequestV1(snapshot)) return undefined;
    return freezeStaticTree(snapshot) as StaticGenerationAdmissionRequestV1;
  } catch {
    return undefined;
  }
}

function isCloudflareStaticAdmissionRequestV3(
  value: unknown,
): value is CloudflareStaticAdmissionRequestV3 {
  if (
    !hasExactKeys(value, [
      "version",
      "scopeKey",
      "applicationId",
      "publicationId",
      "partitionId",
      "publicationRevision",
      "selectedRow",
      "originalObservation",
    ]) ||
    value.version !== 3 ||
    !nonempty(value.scopeKey) ||
    !nonempty(value.applicationId) ||
    !nonempty(value.publicationId) ||
    !nonempty(value.partitionId) ||
    !nonempty(value.publicationRevision) ||
    !isInstant(value.originalObservation) ||
    !hasExactKeys(value.selectedRow, ["version", "row", "request", "routePolicy"]) ||
    value.selectedRow.version !== 1 ||
    !isStaticGenerationAdmissionRequestV1(value.selectedRow.row) ||
    !hasExactKeys(value.selectedRow.request, [
      "kind",
      "rawKeyBytes",
      "freshness",
      "requiredPurge",
    ]) ||
    !hasExactKeys(value.selectedRow.routePolicy, [
      "routeId",
      "policy",
      "bindingCommitAttemptId",
      "budget",
    ]) ||
    value.selectedRow.routePolicy.routeId !== value.selectedRow.row.routeId ||
    !isRef(value.selectedRow.routePolicy.policy, "static-revision-policy") ||
    !nonempty(value.selectedRow.routePolicy.bindingCommitAttemptId) ||
    !isGenerationBudget(value.selectedRow.routePolicy.budget)
  )
    return false;

  const request = value.selectedRow.request;

  return (
    (request.kind === "visitor" || request.kind === "explicit") &&
    Array.isArray(request.rawKeyBytes) &&
    request.rawKeyBytes.length <= 1_048_576 &&
    isDenseArray(request.rawKeyBytes) &&
    request.rawKeyBytes.every((byte: unknown): byte is number => integer(byte) && byte <= 255) &&
    isScopedSelectedSubmissionKey(request.rawKeyBytes, value.scopeKey, value.publicationRevision) &&
    isFreshness(request.freshness) &&
    (request.requiredPurge === "required" || request.requiredPurge === "not-required")
  );
}

function isScopedSelectedSubmissionKey(
  bytes: readonly number[],
  scopeKey: string,
  publicationRevision: string,
): boolean {
  if (scopeKey.length > bytes.length || publicationRevision.length > bytes.length) return false;

  const encoder = new TextEncoder();
  const expectedParts = [
    encoder.encode("hesperia:selected-regeneration:submission:v1"),
    encoder.encode(scopeKey),
    encoder.encode(publicationRevision),
  ];
  let offset = 0;

  for (const expected of expectedParts) {
    if (offset + 4 > bytes.length) return false;

    const partLength =
      bytes[offset]! * 0x1000000 +
      bytes[offset + 1]! * 0x10000 +
      bytes[offset + 2]! * 0x100 +
      bytes[offset + 3]!;

    offset += 4;

    if (partLength !== expected.byteLength || offset + partLength > bytes.length) return false;

    for (let index = 0; index < partLength; index++)
      if (bytes[offset + index] !== expected[index]) return false;

    offset += partLength;
  }

  if (offset + 4 > bytes.length) return false;

  const identityLength =
    bytes[offset]! * 0x1000000 +
    bytes[offset + 1]! * 0x10000 +
    bytes[offset + 2]! * 0x100 +
    bytes[offset + 3]!;

  offset += 4;

  return (
    identityLength === 33 && offset + identityLength === bytes.length && bytes[offset] === 0xff
  );
}

function containsNegativeZero(value: unknown): boolean {
  if (typeof value === "number") return Object.is(value, -0);
  if (Array.isArray(value)) return value.some(containsNegativeZero);
  if (isRecord(value)) return Object.values(value).some(containsNegativeZero);
  return false;
}

/** @internal Validate and snapshot transport data, without issuing admission authority. */
export function readCloudflareStaticAdmissionRequestV3(
  value: unknown,
): CloudflareStaticAdmissionRequestV3 | undefined {
  try {
    if (!isCloudflareStaticAdmissionRequestV3(value)) return undefined;
    const snapshot: unknown = structuredClone(value);

    if (!isCloudflareStaticAdmissionRequestV3(snapshot)) return undefined;
    if (containsNegativeZero(snapshot)) return undefined;
    const text = JSON.stringify(snapshot);

    if (new TextEncoder().encode(text).byteLength > 1_048_576) return undefined;
    if (!sameData(snapshot, JSON.parse(text))) return undefined;
    return freezeStaticTree(snapshot);
  } catch {
    return undefined;
  }
}

function isStaticGenerationAdmissionResultV1(
  value: unknown,
): value is StaticGenerationAdmissionResultV1 {
  if (!isRecord(value) || !safeTree(value)) return false;

  if (
    hasExactKeys(value, ["kind"]) &&
    (value.kind === "pending" || value.kind === "unknown" || value.kind === "unavailable")
  )
    return true;

  if (
    !hasExactKeys(value, [
      "kind",
      "scopeKey",
      "publicationRevision",
      "variantId",
      "operationId",
      "candidateId",
      "attemptId",
      "candidateSequence",
      "acceptedAt",
      "fixedDeadline",
      "scopeFence",
      "selectedRow",
      "receipt",
    ]) ||
    value.kind !== "admitted"
  )
    return false;

  const receipt = value.receipt;

  return (
    nonempty(value.scopeKey) &&
    nonempty(value.publicationRevision) &&
    nonempty(value.variantId) &&
    nonempty(value.operationId) &&
    nonempty(value.candidateId) &&
    nonempty(value.attemptId) &&
    integer(value.candidateSequence, 1) &&
    isInstant(value.acceptedAt) &&
    isInstant(value.fixedDeadline) &&
    value.fixedDeadline.epochMs >= value.acceptedAt.epochMs &&
    integer(value.scopeFence, 1) &&
    isRef(value.selectedRow, "static-selected-row") &&
    value.selectedRow.objectKey ===
      derivePayloadObjectKey(value.scopeKey, "static-selected-row", value.selectedRow.digest) &&
    isTransitionReceipt(receipt) &&
    receipt.operationId === value.operationId &&
    receipt.resultingFence === value.scopeFence &&
    receipt.candidateMutation !== null &&
    receipt.candidateMutation.mutationKind === "admit-candidate" &&
    receipt.candidateMutation.candidateId === value.candidateId &&
    receipt.candidateMutation.resultingFence === value.scopeFence
  );
}

/** @internal Validate and snapshot a DO's actual admission outcome. */
export function readStaticGenerationAdmissionResultV1(
  value: unknown,
): StaticGenerationAdmissionResultV1 | undefined {
  if (!isStaticGenerationAdmissionResultV1(value)) return undefined;

  try {
    const snapshot: unknown = structuredClone(value);

    if (!isStaticGenerationAdmissionResultV1(snapshot)) return undefined;
    return freezeStaticTree(snapshot) as StaticGenerationAdmissionResultV1;
  } catch {
    return undefined;
  }
}

function isRegenerationTarget(value: unknown): boolean {
  if (isRecord(value) && value.kind === "selected-regeneration")
    return isUnversionedSelectedTarget(value);

  const base = ["variantId", "pageId", "routeId", "variantVersion"];

  return (
    (hasExactKeys(value, base) || hasExactKeys(value, [...base, "selectedRow"])) &&
    nonempty(value.variantId) &&
    nonempty(value.pageId) &&
    nonempty(value.routeId) &&
    integer(value.variantVersion) &&
    (!Object.hasOwn(value, "selectedRow") || isRef(value.selectedRow, "static-selected-row"))
  );
}

function isUnversionedSelectedTarget(value: unknown): boolean {
  return (
    hasExactKeys(value, ["kind", "version", "selectedRow", "variantId", "pageId", "routeId"]) &&
    value.kind === "selected-regeneration" &&
    value.version === 1 &&
    isRef(value.selectedRow, "static-selected-row") &&
    nonempty(value.variantId) &&
    nonempty(value.pageId) &&
    nonempty(value.routeId)
  );
}

function isCanonicalIntent(value: unknown): value is CanonicalIntent {
  if (!isRecord(value) || !safeTree(value)) return false;

  const common = [
    "applicationId",
    "publicationId",
    "partitionId",
    "publicationRevision",
    "idempotencyKey",
    "selectorManifest",
    "freshness",
    "requiredPurge",
    "operationKind",
    "regenerationTarget",
    "invalidationBudgets",
    "generationBudget",
    "publicationRetryBudget",
  ];

  if (
    !hasExactKeys(value, common) ||
    !nonempty(value.applicationId) ||
    !nonempty(value.publicationId) ||
    !nonempty(value.partitionId) ||
    !nonempty(value.publicationRevision) ||
    !isRef(value.idempotencyKey, "idempotency-key") ||
    !isRef(value.selectorManifest, "selector-manifest") ||
    !isFreshness(value.freshness) ||
    !["required", "not-required"].includes(String(value.requiredPurge))
  )
    return false;

  if (value.operationKind === "invalidate")
    return (
      value.regenerationTarget === null &&
      isInvalidationBudgets(value.invalidationBudgets) &&
      value.generationBudget === null &&
      value.publicationRetryBudget === null
    );

  return (
    value.operationKind === "regenerate" &&
    isRegenerationTarget(value.regenerationTarget) &&
    value.invalidationBudgets === null &&
    isGenerationBudget(value.generationBudget) &&
    isRetryBudget(value.publicationRetryBudget)
  );
}

function isCandidateIdentity(value: unknown): value is CandidateIdentity {
  return (
    hasExactKeys(value, [
      "candidateId",
      "operationId",
      "initialAttemptId",
      "candidateSequence",
      "candidateCreateTransitionId",
      "candidateCreateCommitAttemptId",
      "admissionAttemptSequence",
      "admissionTransitionId",
      "admissionCommitAttemptId",
      "candidateEnvelopeId",
    ]) &&
    nonempty(value.candidateId) &&
    nonempty(value.operationId) &&
    nonempty(value.initialAttemptId) &&
    integer(value.candidateSequence, 1) &&
    nonempty(value.candidateCreateTransitionId) &&
    nonempty(value.candidateCreateCommitAttemptId) &&
    integer(value.admissionAttemptSequence, 1) &&
    nonempty(value.admissionTransitionId) &&
    nonempty(value.admissionCommitAttemptId) &&
    nonempty(value.candidateEnvelopeId)
  );
}

function isCandidateBasis(value: unknown): value is CandidateIdentityBasis {
  return (
    hasExactKeys(value, ["scopeKey", "publicationRevision", "key", "candidateSequence"]) &&
    nonempty(value.scopeKey) &&
    nonempty(value.publicationRevision) &&
    isKeyAddress(value.key) &&
    integer(value.candidateSequence, 1)
  );
}

function isExistingReplacement(value: unknown): boolean {
  if (!isRecord(value) || !safeTree(value)) return false;

  if (value.kind === "empty-key")
    return (
      hasExactKeys(value, [
        "kind",
        "expectedCandidateVersion",
        "expectedKeyAssociationVersion",
        "expectedKeyEpoch",
        "priorCandidate",
      ]) &&
      value.expectedCandidateVersion === null &&
      value.expectedKeyAssociationVersion === null &&
      value.expectedKeyEpoch === null &&
      value.priorCandidate === null
    );

  if (value.kind === "retired-candidate")
    return (
      hasExactKeys(value, [
        "kind",
        "expectedCandidateVersion",
        "expectedState",
        "expectedKeyAssociationVersion",
        "expectedKeyEpoch",
        "wakeRetired",
        "priorCandidate",
      ]) &&
      integer(value.expectedCandidateVersion, 1) &&
      value.expectedState === "excluded" &&
      value.expectedKeyAssociationVersion === null &&
      value.expectedKeyEpoch === null &&
      value.wakeRetired === true &&
      isCandidateHistoryLink(value.priorCandidate)
    );

  if (value.kind === "full-expiry")
    return (
      hasExactKeys(value, [
        "kind",
        "expectedCandidateVersion",
        "expectedState",
        "fullExpiry",
        "wakeRetired",
        "priorCandidate",
      ]) &&
      integer(value.expectedCandidateVersion, 1) &&
      value.expectedState === "accepted" &&
      isFullExpiryCondition(value.fullExpiry) &&
      value.wakeRetired === true &&
      isCandidateAdmissionHistoryLink(value.priorCandidate)
    );

  return false;
}

function isCandidateHistoryLink(value: unknown): value is CandidateHistoryLink {
  return (
    hasExactKeys(value, [
      "candidateId",
      "candidateSequence",
      "candidateRowVersion",
      "candidateCreateCommitAttemptId",
      "lastMutation",
    ]) &&
    nonempty(value.candidateId) &&
    integer(value.candidateSequence, 1) &&
    integer(value.candidateRowVersion, 1) &&
    nonempty(value.candidateCreateCommitAttemptId) &&
    isCandidateMutationLocator(value.lastMutation)
  );
}

function isCandidateAdmissionHistoryLink(value: unknown): boolean {
  return (
    isCandidateHistoryLink(value) &&
    isRecord(value.lastMutation) &&
    value.lastMutation.mutationKind === "admit-candidate"
  );
}

function isCandidateMutationLocator(value: unknown): boolean {
  const kinds = [
    "create-candidate",
    "arm-carrier",
    "reset-carrier-after-preparation",
    "confirm-sqs-carrier",
    "confirm-delivered-sqs-carrier",
    "record-unknown-sqs-carrier",
    "confirm-alarm-carrier",
    "link-preparation",
    "retire-candidate",
    "retire-candidate-wake",
    "admit-candidate",
    "expire-candidate",
  ];

  return (
    hasExactKeys(value, [
      "mutationKind",
      "mutationSequence",
      "priorCandidateVersion",
      "candidateRowVersion",
      "transitionId",
      "commitAttemptId",
    ]) &&
    isString(value.mutationKind) &&
    kinds.includes(value.mutationKind) &&
    integer(value.mutationSequence) &&
    (value.priorCandidateVersion === null || integer(value.priorCandidateVersion, 1)) &&
    integer(value.candidateRowVersion, 1) &&
    nonempty(value.transitionId) &&
    nonempty(value.commitAttemptId)
  );
}

function isFullExpiryCondition(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "key",
      "previousOperationId",
      "expectedKeyEpoch",
      "expectedKeyRowVersion",
      "expectedFence",
      "authoritativeLookupUntil",
    ]) &&
    isKeyAddress(value.key) &&
    nonempty(value.previousOperationId) &&
    nonempty(value.expectedKeyEpoch) &&
    integer(value.expectedKeyRowVersion, 1) &&
    integer(value.expectedFence, 1) &&
    isInstant(value.authoritativeLookupUntil)
  );
}

function isInitializationClosureReceipt(value: unknown): value is InitializationClosureReceipt {
  if (!isRecord(value) || !safeTree(value) || !isRecord(value.row)) return false;

  if (value.row.disposition === "not-created")
    return (
      hasExactKeys(value, ["row", "receipt"]) &&
      hasExactKeys(value.row, [
        "initialization",
        "candidateId",
        "key",
        "expiry",
        "disposition",
        "candidateHistory",
        "terminalCommitAttemptId",
        "rowVersion",
      ]) &&
      isRef(value.row.initialization, "candidate-initialization") &&
      nonempty(value.row.candidateId) &&
      isKeyAddress(value.row.key) &&
      isCandidateExpiryEvidence(value.row.expiry) &&
      value.row.disposition === "not-created" &&
      value.row.candidateHistory === null &&
      nonempty(value.row.terminalCommitAttemptId) &&
      integer(value.row.rowVersion, 1) &&
      isTransitionReceipt(value.receipt)
    );

  return (
    value.row.disposition === "candidate-expired" &&
    hasExactKeys(value, ["row", "receipt"]) &&
    hasExactKeys(value.row, [
      "initialization",
      "candidateId",
      "key",
      "expiry",
      "disposition",
      "candidateHistory",
      "terminalCommitAttemptId",
      "rowVersion",
    ]) &&
    isRef(value.row.initialization, "candidate-initialization") &&
    nonempty(value.row.candidateId) &&
    isKeyAddress(value.row.key) &&
    isCandidateExpiryEvidence(value.row.expiry) &&
    isCandidateHistoryLink(value.row.candidateHistory) &&
    nonempty(value.row.terminalCommitAttemptId) &&
    integer(value.row.rowVersion, 1) &&
    isCandidateMutationReceipt(value.receipt)
  );
}

function isCandidateExpiryEvidence(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "initialization",
      "requestAnchor",
      "operationId",
      "fixedDeadline",
      "observedAt",
      "outcome",
    ]) &&
    isRef(value.initialization, "candidate-initialization") &&
    isRef(value.requestAnchor, "regeneration-request-anchor") &&
    nonempty(value.operationId) &&
    isInstant(value.fixedDeadline) &&
    isInstant(value.observedAt) &&
    value.observedAt.epochMs >= value.fixedDeadline.epochMs &&
    value.outcome === "timed-out-before-admission"
  );
}

function isTransitionReceipt(value: unknown): value is TransitionReceipt {
  return (
    hasExactKeys(value, [
      "transitionId",
      "commitAttemptId",
      "plan",
      "exactPlanDigest",
      "status",
      "resultingFence",
      "rowVersion",
      "operationId",
      "candidateMutation",
    ]) &&
    nonempty(value.transitionId) &&
    nonempty(value.commitAttemptId) &&
    isRef(value.plan, "authority-commit-plan") &&
    isDigest(value.exactPlanDigest) &&
    value.status === "applied" &&
    integer(value.resultingFence, 1) &&
    integer(value.rowVersion, 1) &&
    (value.operationId === null || nonempty(value.operationId)) &&
    (value.candidateMutation === null || isCandidateMutationReceipt(value.candidateMutation))
  );
}

function isCandidateMutationReceipt(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "expiry",
      "transitionId",
      "commitAttemptId",
      "mutationKind",
      "mutationSequence",
      "plan",
      "exactPlanDigest",
      "candidateId",
      "candidateRowVersion",
      "candidateState",
      "resultingFence",
    ]) &&
    (value.expiry === null || isCandidateExpiryEvidence(value.expiry)) &&
    nonempty(value.transitionId) &&
    nonempty(value.commitAttemptId) &&
    isCandidateMutationLocator({
      mutationKind: value.mutationKind,
      mutationSequence: value.mutationSequence,
      priorCandidateVersion: null,
      candidateRowVersion: value.candidateRowVersion,
      transitionId: value.transitionId,
      commitAttemptId: value.commitAttemptId,
    }) &&
    isRef(value.plan, "authority-commit-plan") &&
    isDigest(value.exactPlanDigest) &&
    nonempty(value.candidateId) &&
    integer(value.candidateRowVersion, 1) &&
    isString(value.candidateState) &&
    [
      "prepared",
      "carrier-armed",
      "carrier-unknown",
      "carrier-confirmed",
      "admission-plan-ready",
      "accepted",
      "excluded",
    ].includes(value.candidateState) &&
    integer(value.resultingFence, 1)
  );
}

function isCandidateInitialization(value: unknown): value is CandidateInitializationRecord {
  return (
    hasExactKeys(
      value,
      [
        "identity",
        "basis",
        "canonicalIntent",
        "selectorManifest",
        "replacement",
        "priorInitializationClosure",
        "expectedFence",
        "revisionAuthorityVersion",
        "request",
      ],
      ["selectedDecision"],
    ) &&
    isCandidateIdentity(value.identity) &&
    isCandidateBasis(value.basis) &&
    value.identity.candidateSequence === value.basis.candidateSequence &&
    value.basis.key.scopeKey === value.basis.scopeKey &&
    value.basis.key.revision === value.basis.publicationRevision &&
    isRef(value.canonicalIntent, "canonical-intent") &&
    isRef(value.selectorManifest, "selector-manifest") &&
    ((isExistingReplacement(value.replacement) && !("selectedDecision" in value)) ||
      (isSelectedReservationCondition(value.replacement) &&
        "selectedDecision" in value &&
        isSelectedElectionBinding(value.selectedDecision) &&
        isRecord(value.replacement) &&
        sameData(value.selectedDecision, value.replacement.binding))) &&
    (value.priorInitializationClosure === null ||
      isInitializationClosureReceipt(value.priorInitializationClosure)) &&
    integer(value.expectedFence, 1) &&
    integer(value.revisionAuthorityVersion, 1) &&
    isRecord(value.request) &&
    safeTree(value.request) &&
    ((value.request.kind === "invalidation" &&
      hasExactKeys(value.request, ["kind", "anchor"]) &&
      value.request.anchor === null) ||
      (value.request.kind === "regeneration" &&
        hasExactKeys(value.request, ["kind", "anchor"]) &&
        isRegenerationAnchor(value.request.anchor))) &&
    (!("selectedDecision" in value) ||
      (value.request.kind === "regeneration" &&
        isRecord(value.request.anchor) &&
        value.request.anchor.version === 2 &&
        isRecord(value.selectedDecision) &&
        isRecord(value.selectedDecision.address) &&
        sameData(value.request.anchor.selectedRow, value.selectedDecision.address.selectedRow) &&
        value.request.anchor.operationId === value.identity.operationId &&
        value.request.anchor.candidateId === value.identity.candidateId &&
        value.request.anchor.attemptId === value.identity.initialAttemptId &&
        isRecord(value.replacement) &&
        sameData(value.replacement.key, value.basis.key) &&
        sameData(value.replacement.priorInitializationClosure, value.priorInitializationClosure)))
  );
}

function isRegenerationAnchor(value: unknown): value is RegenerationRequestAnchor {
  const common = [
    "operationId",
    "acceptedRequestAt",
    "resolvedBudget",
    "publicationRetryBudget",
    "fixedDeadline",
  ];
  const legacy = hasExactKeys(value, common);
  const selected = hasExactKeys(value, [
    "version",
    ...common,
    "scopeKey",
    "publicationRevision",
    "candidateId",
    "attemptId",
    "expectedFence",
    "selectedRow",
  ]);

  return (
    (legacy || selected) &&
    (!selected || value.version === 2) &&
    nonempty(value.operationId) &&
    isInstant(value.acceptedRequestAt) &&
    isGenerationBudget(value.resolvedBudget) &&
    isRetryBudget(value.publicationRetryBudget) &&
    isInstant(value.fixedDeadline) &&
    (!selected ||
      (nonempty(value.scopeKey) &&
        nonempty(value.publicationRevision) &&
        nonempty(value.candidateId) &&
        nonempty(value.attemptId) &&
        integer(value.expectedFence, 1) &&
        isRef(value.selectedRow, "static-selected-row")))
  );
}

function isCandidateEnvelope(value: unknown): boolean {
  return (
    hasExactKeys(
      value,
      [
        "initialization",
        "candidateId",
        "operationId",
        "initialAttemptId",
        "candidateSequence",
        "candidateCreateTransitionId",
        "candidateCreateCommitAttemptId",
        "admissionAttemptSequence",
        "admissionTransitionId",
        "admissionCommitAttemptId",
        "key",
        "canonicalIntent",
        "selectorManifest",
        "candidateEnvelopeId",
        "regenerationRequestAnchor",
        "acceptedClock",
        "acceptedDeadline",
      ],
      ["selectedDecision"],
    ) &&
    isRef(value.initialization, "candidate-initialization") &&
    (!("selectedDecision" in value) ||
      (isSelectedElectionBinding(value.selectedDecision) &&
        isRecord(value.selectedDecision) &&
        isRecord(value.selectedDecision.address) &&
        value.selectedDecision.winnerOperationId === value.operationId &&
        isRecord(value.key) &&
        value.key.scopeKey === value.selectedDecision.address.scopeKey &&
        value.key.revision === value.selectedDecision.address.revision &&
        value.regenerationRequestAnchor !== null)) &&
    nonempty(value.candidateId) &&
    nonempty(value.operationId) &&
    nonempty(value.initialAttemptId) &&
    integer(value.candidateSequence, 1) &&
    nonempty(value.candidateCreateTransitionId) &&
    nonempty(value.candidateCreateCommitAttemptId) &&
    integer(value.admissionAttemptSequence, 1) &&
    nonempty(value.admissionTransitionId) &&
    nonempty(value.admissionCommitAttemptId) &&
    isKeyAddress(value.key) &&
    isRef(value.canonicalIntent, "canonical-intent") &&
    isRef(value.selectorManifest, "selector-manifest") &&
    nonempty(value.candidateEnvelopeId) &&
    (value.regenerationRequestAnchor === null ||
      isRef(value.regenerationRequestAnchor, "regeneration-request-anchor")) &&
    value.acceptedClock === null &&
    value.acceptedDeadline === null
  );
}

function isQueueEnvelope(value: unknown): boolean {
  if (
    !hasExactKeys(value, ["deliveryEnvelopeId", "stepId", "carrierSequence", "job"]) ||
    !nonempty(value.deliveryEnvelopeId) ||
    !nonempty(value.stepId) ||
    !integer(value.carrierSequence, 1) ||
    !isRecord(value.job) ||
    !safeTree(value.job)
  )
    return false;

  if (value.job.kind === "candidate")
    return (
      hasExactKeys(value.job, ["kind", "candidate"]) &&
      isRef(value.job.candidate, "admission-candidate")
    );

  return (
    value.job.kind === "accepted-wake" &&
    hasExactKeys(value.job, ["kind", "wake"]) &&
    isRef(value.job.wake, "wake-envelope")
  );
}

function isAdmissionPreparation(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "candidateId",
      "operationId",
      "attemptId",
      "transitionId",
      "commitAttemptId",
      "publicationRevision",
      "revisionAuthorityVersion",
      "handoffEvidence",
      "atomicWake",
      "expectedCandidateVersion",
      "expectedFence",
      "expectedKeyEpoch",
      "expectedKeyRowVersion",
      "replacementOf",
      "replacementLookupUntil",
      "regenerationRequestAnchor",
      "fixedDeadline",
    ]) &&
    nonempty(value.candidateId) &&
    nonempty(value.operationId) &&
    nonempty(value.attemptId) &&
    nonempty(value.transitionId) &&
    nonempty(value.commitAttemptId) &&
    nonempty(value.publicationRevision) &&
    integer(value.revisionAuthorityVersion, 1) &&
    (value.handoffEvidence === null || isProviderHandoffEvidence(value.handoffEvidence)) &&
    (value.atomicWake === null || isWakeMembership(value.atomicWake)) &&
    integer(value.expectedCandidateVersion, 1) &&
    integer(value.expectedFence, 1) &&
    (value.expectedKeyEpoch === null || nonempty(value.expectedKeyEpoch)) &&
    (value.expectedKeyRowVersion === null || integer(value.expectedKeyRowVersion, 1)) &&
    (value.replacementOf === null || nonempty(value.replacementOf)) &&
    (value.replacementLookupUntil === null || isInstant(value.replacementLookupUntil)) &&
    (value.regenerationRequestAnchor === null ||
      isRef(value.regenerationRequestAnchor, "regeneration-request-anchor")) &&
    (value.fixedDeadline === null || isInstant(value.fixedDeadline))
  );
}

function isWakeMembership(value: unknown): value is WakeMembership {
  return (
    hasExactKeys(value, [
      "envelope",
      "dueAt",
      "operationId",
      "attemptId",
      "sequence",
      "rowVersion",
    ]) &&
    isRecord(value.envelope) &&
    ((value.envelope.kind === "admission-candidate" &&
      isRef(value.envelope, "admission-candidate")) ||
      (value.envelope.kind === "wake-envelope" && isRef(value.envelope, "wake-envelope")) ||
      (value.envelope.kind === "queue-delivery-envelope" &&
        isRef(value.envelope, "queue-delivery-envelope"))) &&
    integer(value.dueAt) &&
    nonempty(value.operationId) &&
    nonempty(value.attemptId) &&
    integer(value.sequence, 1) &&
    integer(value.rowVersion, 1)
  );
}

function isGenerationStart(value: unknown): value is GenerationStart {
  const common = [
    "scopeKey",
    "publicationRevision",
    "generationId",
    "generationOrdinal",
    "passId",
    "attemptId",
    "variantId",
    "variantVersion",
    "scopeFenceAtStart",
    "ageStalePolicy",
    "oldOutputFreshness",
    "pageId",
    "routeId",
    "routeNodeId",
    "routeAncestorIds",
    "routeTreeIdentity",
    "buildIdentity",
    "startedAt",
  ];
  const legacy = hasExactKeys(value, common);
  const selected = hasExactKeys(value, [
    ...common,
    "operationId",
    "fixedDeadline",
    "selectedRow",
    "regenerationRequestAnchor",
  ]);

  return (
    (legacy || selected) &&
    nonempty(value.scopeKey) &&
    nonempty(value.publicationRevision) &&
    nonempty(value.generationId) &&
    integer(value.generationOrdinal, 1) &&
    nonempty(value.passId) &&
    nonempty(value.attemptId) &&
    nonempty(value.variantId) &&
    integer(value.variantVersion, 1) &&
    integer(value.scopeFenceAtStart, 1) &&
    isAgePolicy(value.ageStalePolicy) &&
    isFreshness(value.oldOutputFreshness) &&
    nonempty(value.pageId) &&
    nonempty(value.routeId) &&
    nonempty(value.routeNodeId) &&
    isDenseArray(value.routeAncestorIds) &&
    value.routeAncestorIds.every(nonempty) &&
    nonempty(value.routeTreeIdentity) &&
    nonempty(value.buildIdentity) &&
    isInstant(value.startedAt) &&
    (!selected ||
      (nonempty(value.operationId) &&
        isInstant(value.fixedDeadline) &&
        isRef(value.selectedRow, "static-selected-row") &&
        isRef(value.regenerationRequestAnchor, "regeneration-request-anchor")))
  );
}

function isFinalizedTagFacts(value: unknown): boolean {
  return (
    hasExactKeys(value, ["variantId", "pageId", "tags"]) &&
    nonempty(value.variantId) &&
    nonempty(value.pageId) &&
    isDenseArray(value.tags) &&
    value.tags.every(nonempty)
  );
}

function isProducerMetadata(value: unknown): value is ProducerMetadataBytes {
  return (
    safeTree(value) &&
    hasExactKeys(value, [
      "version",
      "bytes",
      "generatedAt",
      "bodyCompletedAt",
      "artifactKind",
      "responseStatus",
      "responseHeaders",
      "terminalResponse",
      "ageStalePolicy",
      "oldOutputFreshness",
      "configuredStaleAt",
      "generationId",
      "generationOrdinal",
      "passId",
      "attemptId",
      "variantId",
      "variantVersion",
      "scopeFenceAtStart",
      "pageId",
      "routeId",
      "routeNodeId",
      "routeAncestorIds",
      "routeTreeIdentity",
      "buildIdentity",
      "publicationRevision",
    ]) &&
    value.version === 1 &&
    value.bytes instanceof Uint8Array &&
    isInstant(value.generatedAt) &&
    isInstant(value.bodyCompletedAt) &&
    (value.artifactKind === "resumable-document" ||
      value.artifactKind === "server-only-document" ||
      value.artifactKind === "terminal-response") &&
    integer(value.responseStatus, 200) &&
    value.responseStatus <= 599 &&
    isDenseArray(value.responseHeaders) &&
    value.responseHeaders.every(
      (entry) => isDenseArray(entry) && entry.length === 2 && entry.every(isString),
    ) &&
    (value.artifactKind === "terminal-response"
      ? hasExactKeys(value.terminalResponse, ["statusText", "body"]) &&
        isString(value.terminalResponse.statusText) &&
        /^[\t\x20-\x7e\x80-\xff]*$/.test(value.terminalResponse.statusText) &&
        (value.terminalResponse.body === "null" || value.terminalResponse.body === "present") &&
        (![204, 205, 304].includes(value.responseStatus) || value.terminalResponse.body === "null")
      : value.terminalResponse === null && ![204, 205, 304].includes(value.responseStatus)) &&
    isAgePolicy(value.ageStalePolicy) &&
    isFreshness(value.oldOutputFreshness) &&
    (value.configuredStaleAt === null || isInstant(value.configuredStaleAt)) &&
    nonempty(value.generationId) &&
    integer(value.generationOrdinal, 1) &&
    nonempty(value.passId) &&
    nonempty(value.attemptId) &&
    nonempty(value.variantId) &&
    integer(value.variantVersion, 1) &&
    integer(value.scopeFenceAtStart, 1) &&
    nonempty(value.pageId) &&
    nonempty(value.routeId) &&
    nonempty(value.routeNodeId) &&
    isDenseArray(value.routeAncestorIds) &&
    value.routeAncestorIds.every(nonempty) &&
    nonempty(value.routeTreeIdentity) &&
    nonempty(value.buildIdentity) &&
    nonempty(value.publicationRevision)
  );
}

function isProviderHandoffEvidence(value: unknown): value is ProviderHandoffEvidence {
  if (!isRecord(value) || !safeTree(value)) return false;

  if (value.provider === "vercel") {
    return (
      hasExactKeys(value, [
        "provider",
        "source",
        "scopeKey",
        "deploymentId",
        "workflowDefinitionId",
        "workflowRunId",
        "workflowStepId",
        "envelopeId",
        "operationId",
        "attemptId",
        "queueStepId",
        "carrierSequence",
        "nativeMessageId",
        "nativeMessageOutcome",
        "providerReceipt",
        "profileVersion",
        "originalFixedDeadline",
      ]) &&
      isString(value.source) &&
      ["start-response", "actual-callback", "successor-send-response"].includes(value.source) &&
      nonempty(value.scopeKey) &&
      nonempty(value.deploymentId) &&
      nonempty(value.workflowDefinitionId) &&
      nonempty(value.workflowRunId) &&
      (value.workflowStepId === null || nonempty(value.workflowStepId)) &&
      nonempty(value.envelopeId) &&
      nonempty(value.operationId) &&
      nonempty(value.attemptId) &&
      nonempty(value.queueStepId) &&
      integer(value.carrierSequence, 1) &&
      (value.nativeMessageId === null || nonempty(value.nativeMessageId)) &&
      isVercelNativeMessageOutcome(value.nativeMessageOutcome) &&
      (value.nativeMessageOutcome.kind === "returned"
        ? value.nativeMessageId === value.nativeMessageOutcome.messageId
        : value.nativeMessageId === null) &&
      (value.source !== "start-response" || value.nativeMessageOutcome.kind === "unobserved") &&
      (value.source !== "successor-send-response" ||
        value.nativeMessageOutcome.kind === "returned" ||
        value.nativeMessageOutcome.kind === "unobserved") &&
      isRef(value.providerReceipt, "provider-receipt") &&
      integer(value.profileVersion, 1) &&
      (value.originalFixedDeadline === null || isInstant(value.originalFixedDeadline))
    );
  }

  return (
    hasExactKeys(value, [
      "provider",
      "envelopeId",
      "operationId",
      "attemptId",
      "queueStepId",
      "queueUrl",
      "messageId",
      "providerReceipt",
      "queueRetainsUntil",
      "visibilityUntil",
      "redriveMode",
      "queueProfileVersion",
      "scheduleVersion",
    ]) &&
    isString(value.provider) &&
    ["aws", "cloudflare"].includes(value.provider) &&
    nonempty(value.envelopeId) &&
    nonempty(value.operationId) &&
    nonempty(value.attemptId) &&
    (value.queueStepId === null || nonempty(value.queueStepId)) &&
    (value.queueUrl === null || nonempty(value.queueUrl)) &&
    (value.messageId === null || nonempty(value.messageId)) &&
    (value.providerReceipt === null || isRef(value.providerReceipt, "provider-receipt")) &&
    (value.queueRetainsUntil === null || isInstant(value.queueRetainsUntil)) &&
    (value.visibilityUntil === null || isInstant(value.visibilityUntil)) &&
    (value.redriveMode === null ||
      (isString(value.redriveMode) &&
        ["none", "same-protocol-replay"].includes(value.redriveMode))) &&
    (value.queueProfileVersion === null || integer(value.queueProfileVersion, 1)) &&
    (value.scheduleVersion === null || integer(value.scheduleVersion, 1))
  );
}

function isWakeEnvelope(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "envelopeId",
      "operationId",
      "attemptId",
      "attemptKind",
      "acceptedClockBinding",
      "dueAt",
      "continuationSequence",
      "candidate",
      "work",
    ]) &&
    nonempty(value.envelopeId) &&
    nonempty(value.operationId) &&
    nonempty(value.attemptId) &&
    ["initial", "recovery"].includes(String(value.attemptKind)) &&
    isAcceptedClockBindingRef(value.acceptedClockBinding) &&
    integer(value.dueAt) &&
    integer(value.continuationSequence, 1) &&
    (value.candidate === null || isRef(value.candidate, "admission-candidate")) &&
    (value.work === null || isRef(value.work, "provider-request"))
  );
}

function isAcceptedClockBindingRef(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "operationId",
      "attemptId",
      "acceptedAt",
      "fixedDeadline",
      "durableRowVersion",
    ]) &&
    nonempty(value.operationId) &&
    nonempty(value.attemptId) &&
    isInstant(value.acceptedAt) &&
    isInstant(value.fixedDeadline) &&
    integer(value.durableRowVersion, 1)
  );
}

function isProducerAssociation(value: unknown): value is ProducerAssociation {
  return (
    hasExactKeys(value, [
      "start",
      "documentBody",
      "navigationBody",
      "publishedDocument",
      "publishedNavigation",
      "metadata",
      "rawTags",
      "artifactKind",
      "generatedAt",
      "oldOutputFreshness",
      "configuredStaleAt",
      "physicalDeletionEligibleAt",
      "ageStalePolicy",
    ]) &&
    isGenerationStart(value.start) &&
    isRef(value.documentBody, "document-body") &&
    (value.navigationBody === null || isRef(value.navigationBody, "navigation-body")) &&
    isPublishedBody(value.publishedDocument, "document-body") &&
    (value.publishedNavigation === null ||
      isPublishedBody(value.publishedNavigation, "navigation-body")) &&
    isRef(value.metadata, "producer-metadata") &&
    isRef(value.rawTags, "raw-finalized-tags") &&
    ["resumable-document", "server-only-document", "terminal-response"].includes(
      String(value.artifactKind),
    ) &&
    isInstant(value.generatedAt) &&
    isFreshness(value.oldOutputFreshness) &&
    (value.configuredStaleAt === null || isInstant(value.configuredStaleAt)) &&
    value.physicalDeletionEligibleAt === null &&
    isAgePolicy(value.ageStalePolicy)
  );
}

function isPublishedBody(value: unknown, kind: "document-body" | "navigation-body"): boolean {
  return (
    hasExactKeys(value, [
      "source",
      "originKey",
      "digest",
      "byteLength",
      "uploadReceipt",
      "readbackReceipt",
    ]) &&
    isRef(value.source, kind) &&
    nonempty(value.originKey) &&
    isDigest(value.digest) &&
    integer(value.byteLength) &&
    isRef(value.uploadReceipt, "provider-receipt") &&
    isRef(value.readbackReceipt, "provider-receipt")
  );
}

function isProviderActionRequest(value: unknown): value is ProviderActionRequest {
  if (!isRecord(value) || !safeTree(value)) return false;

  switch (value.kind) {
    case "render":
      return (
        hasExactKeys(value, ["kind", "generationStart", "requestDigest"]) &&
        isRef(value.generationStart, "generation-start") &&
        isDigest(value.requestDigest)
      );
    case "queue-send":
      return (
        hasExactKeys(value, [
          "kind",
          "stepId",
          "delivery",
          "carrierSequence",
          "regenerationRequestAnchor",
          "fixedDeadline",
          "requiredDurableUntil",
        ]) &&
        nonempty(value.stepId) &&
        isRef(value.delivery, "queue-delivery-envelope") &&
        integer(value.carrierSequence, 1) &&
        (value.regenerationRequestAnchor === null ||
          isRef(value.regenerationRequestAnchor, "regeneration-request-anchor")) &&
        (value.fixedDeadline === null || isInstant(value.fixedDeadline)) &&
        (value.requiredDurableUntil === null || isInstant(value.requiredDurableUntil))
      );
    case "workflow-start":
      return (
        hasExactKeys(value, [
          "kind",
          "stepId",
          "envelope",
          "deploymentId",
          "workflowDefinitionId",
          "carrierSequence",
          "regenerationRequestAnchor",
          "fixedDeadline",
        ]) &&
        nonempty(value.stepId) &&
        isRef(value.envelope, "queue-delivery-envelope") &&
        nonempty(value.deploymentId) &&
        nonempty(value.workflowDefinitionId) &&
        integer(value.carrierSequence, 1) &&
        (value.regenerationRequestAnchor === null ||
          isRef(value.regenerationRequestAnchor, "regeneration-request-anchor")) &&
        (value.fixedDeadline === null || isInstant(value.fixedDeadline))
      );
    case "artifact-upload":
      return (
        hasExactKeys(value, ["kind", "artifact"]) &&
        isRecord(value.artifact) &&
        ((value.artifact.kind === "document-body" && isRef(value.artifact, "document-body")) ||
          (value.artifact.kind === "navigation-body" && isRef(value.artifact, "navigation-body")) ||
          (value.artifact.kind === "producer-metadata" &&
            isRef(value.artifact, "producer-metadata")))
      );
    case "cdn-purge-aws":
      return (
        hasExactKeys(value, ["kind", "exactTargets", "callerReference", "batchDigest"]) &&
        isDenseArray(value.exactTargets) &&
        value.exactTargets.every(nonempty) &&
        nonempty(value.callerReference) &&
        isDigest(value.batchDigest)
      );
    case "cdn-purge-cloudflare":
      return (
        hasExactKeys(value, ["kind", "exactTargets", "stepId", "batchDigest"]) &&
        isDenseArray(value.exactTargets) &&
        value.exactTargets.every(nonempty) &&
        nonempty(value.stepId) &&
        isDigest(value.batchDigest)
      );
    case "cdn-purge-vercel":
      return (
        hasExactKeys(value, ["kind", "exactTargets", "stepId", "batchDigest"]) &&
        isDenseArray(value.exactTargets) &&
        value.exactTargets.every(nonempty) &&
        nonempty(value.stepId) &&
        isDigest(value.batchDigest)
      );
    case "publish-generation":
      return (
        hasExactKeys(value, ["kind", "generationId", "artifactSet"]) &&
        nonempty(value.generationId) &&
        isCompleteArtifactSet(value.artifactSet)
      );
    default:
      return false;
  }
}

type VercelNativeMessageOutcomeCodecValue =
  | { readonly kind: "unobserved" }
  | { readonly kind: "returned"; readonly messageId: string }
  | { readonly kind: "native-null-message-id" }
  | { readonly kind: "duplicate-original-id-unavailable" };

function isVercelNativeMessageOutcome(
  value: unknown,
): value is VercelNativeMessageOutcomeCodecValue {
  if (!isRecord(value) || !safeTree(value)) return false;

  if (value.kind === "returned")
    return hasExactKeys(value, ["kind", "messageId"]) && nonempty(value.messageId);

  return (
    isString(value.kind) &&
    ["unobserved", "native-null-message-id", "duplicate-original-id-unavailable"].includes(
      value.kind,
    ) &&
    hasExactKeys(value, ["kind"])
  );
}

function isVercelWorkflowDispatchReceiptFields(
  value: unknown,
  includeWorkflowStepId = true,
): value is Record<string, unknown> & {
  readonly nativeMessageOutcome: VercelNativeMessageOutcomeCodecValue;
} {
  const keys = ["deploymentId", "workflowDefinitionId", "workflowRunId"];

  if (includeWorkflowStepId) keys.push("workflowStepId");
  keys.push(
    "envelope",
    "envelopeId",
    "queueStepId",
    "operationId",
    "attemptId",
    "candidateId",
    "candidateSequence",
    "carrierSequence",
    "regenerationRequestAnchor",
    "fixedDeadline",
    "profileVersion",
    "nativeMessageId",
    "nativeMessageOutcome",
  );
  return (
    hasExactKeys(value, keys) &&
    nonempty(value.deploymentId) &&
    nonempty(value.workflowDefinitionId) &&
    nonempty(value.workflowRunId) &&
    (!includeWorkflowStepId || value.workflowStepId === null || nonempty(value.workflowStepId)) &&
    isRef(value.envelope, "queue-delivery-envelope") &&
    nonempty(value.envelopeId) &&
    nonempty(value.queueStepId) &&
    nonempty(value.operationId) &&
    nonempty(value.attemptId) &&
    ((value.candidateId === null && value.candidateSequence === null) ||
      (nonempty(value.candidateId) && integer(value.candidateSequence, 1))) &&
    integer(value.carrierSequence, 1) &&
    (value.regenerationRequestAnchor === null ||
      isRef(value.regenerationRequestAnchor, "regeneration-request-anchor")) &&
    (value.fixedDeadline === null || isInstant(value.fixedDeadline)) &&
    integer(value.profileVersion, 1) &&
    (value.nativeMessageId === null || nonempty(value.nativeMessageId)) &&
    isVercelNativeMessageOutcome(value.nativeMessageOutcome) &&
    (value.nativeMessageOutcome.kind === "returned"
      ? value.nativeMessageId === value.nativeMessageOutcome.messageId
      : value.nativeMessageId === null)
  );
}
function isVercelWorkflowStartReceiptFields(value: unknown): boolean {
  return (
    isVercelWorkflowDispatchReceiptFields(value, false) &&
    value.nativeMessageId === null &&
    value.nativeMessageOutcome.kind === "unobserved"
  );
}
function isVercelWorkflowSuccessorReceiptFields(value: unknown): boolean {
  return (
    isVercelWorkflowDispatchReceiptFields(value, true) &&
    (value.nativeMessageOutcome.kind === "unobserved" ||
      value.nativeMessageOutcome.kind === "returned")
  );
}
function isVercelDeliveryFacts(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "provider",
      "scopeKey",
      "deploymentId",
      "workflowDefinitionId",
      "workflowRunId",
      "workflowStepId",
      "queueName",
      "messageId",
      "deliveryCount",
      "requestId",
      "envelopeId",
      "envelope",
      "queueStepId",
      "operationId",
      "attemptId",
      "candidateId",
      "candidateSequence",
      "carrierSequence",
      "regenerationRequestAnchor",
      "fixedDeadline",
    ]) &&
    value.provider === "vercel" &&
    nonempty(value.scopeKey) &&
    nonempty(value.deploymentId) &&
    nonempty(value.workflowDefinitionId) &&
    nonempty(value.workflowRunId) &&
    (value.workflowStepId === null || nonempty(value.workflowStepId)) &&
    nonempty(value.queueName) &&
    nonempty(value.messageId) &&
    integer(value.deliveryCount, 1) &&
    (value.requestId === null || nonempty(value.requestId)) &&
    nonempty(value.envelopeId) &&
    isRef(value.envelope, "queue-delivery-envelope") &&
    nonempty(value.queueStepId) &&
    nonempty(value.operationId) &&
    nonempty(value.attemptId) &&
    ((value.candidateId === null && value.candidateSequence === null) ||
      (nonempty(value.candidateId) && integer(value.candidateSequence, 1))) &&
    integer(value.carrierSequence, 1) &&
    (value.regenerationRequestAnchor === null ||
      isRef(value.regenerationRequestAnchor, "regeneration-request-anchor")) &&
    (value.fixedDeadline === null || isInstant(value.fixedDeadline))
  );
}
function isVercelWorkflowDeliveryReceiptFields(value: unknown): boolean {
  return (
    hasExactKeys(value, ["facts", "profileVersion"]) &&
    isVercelDeliveryFacts(value.facts) &&
    integer(value.profileVersion, 1)
  );
}
function isProviderReceipt(value: unknown): value is ProviderReceipt {
  if (!isRecord(value) || !safeTree(value)) return false;

  switch (value.kind) {
    case "sqs-send-confirmed":
    case "sqs-receive-confirmed":
      return (
        hasExactKeys(value, ["kind", "queueUrl", "messageId", "envelopeId", "queueStepId"]) &&
        nonempty(value.queueUrl) &&
        nonempty(value.messageId) &&
        nonempty(value.envelopeId) &&
        nonempty(value.queueStepId)
      );
    case "s3-put-confirmed":
      return (
        hasExactKeys(value, ["kind", "bucket", "objectKey", "etag", "digest"]) &&
        nonempty(value.bucket) &&
        nonempty(value.objectKey) &&
        nonempty(value.etag) &&
        isDigest(value.digest)
      );
    case "s3-read-verified":
      return (
        hasExactKeys(value, ["kind", "bucket", "objectKey", "digest", "byteLength"]) &&
        nonempty(value.bucket) &&
        nonempty(value.objectKey) &&
        isDigest(value.digest) &&
        integer(value.byteLength)
      );
    case "r2-put-confirmed":
      return (
        hasExactKeys(value, [
          "kind",
          "bucket",
          "objectKey",
          "etag",
          "version",
          "byteLength",
          "digest",
        ]) &&
        nonempty(value.bucket) &&
        nonempty(value.objectKey) &&
        nonempty(value.etag) &&
        nonempty(value.version) &&
        integer(value.byteLength) &&
        isDigest(value.digest)
      );
    case "r2-read-verified":
      return (
        hasExactKeys(value, ["kind", "bucket", "objectKey", "byteLength", "digest"]) &&
        nonempty(value.bucket) &&
        nonempty(value.objectKey) &&
        integer(value.byteLength) &&
        isDigest(value.digest)
      );
    case "blob-put-confirmed":
      return (
        hasExactKeys(value, [
          "kind",
          "storeId",
          "pathname",
          "digest",
          "byteLength",
          "url",
          "etag",
        ]) &&
        nonempty(value.storeId) &&
        nonempty(value.pathname) &&
        isDigest(value.digest) &&
        integer(value.byteLength) &&
        nonempty(value.url) &&
        nonempty(value.etag)
      );
    case "blob-read-verified":
      return (
        hasExactKeys(value, ["kind", "storeId", "pathname", "digest", "byteLength"]) &&
        nonempty(value.storeId) &&
        nonempty(value.pathname) &&
        isDigest(value.digest) &&
        integer(value.byteLength)
      );
    case "vercel-purge-accepted":
      return (
        hasExactKeys(value, ["kind", "deploymentId", "stepId", "batchDigest"]) &&
        nonempty(value.deploymentId) &&
        nonempty(value.stepId) &&
        isDigest(value.batchDigest)
      );
    case "workflow-start-confirmed":
      return (
        hasExactKeys(value, ["kind", "workflow"]) &&
        isVercelWorkflowStartReceiptFields(value.workflow)
      );
    case "workflow-delivery-confirmed":
      return (
        hasExactKeys(value, ["kind", "workflow"]) &&
        isVercelWorkflowDeliveryReceiptFields(value.workflow)
      );
    case "workflow-successor-confirmed":
      return (
        hasExactKeys(value, ["kind", "workflow"]) &&
        isVercelWorkflowSuccessorReceiptFields(value.workflow)
      );
    case "cdn-invalidation-accepted":
      return (
        hasExactKeys(value, ["kind", "distributionId", "callerReference", "batchDigest"]) &&
        nonempty(value.distributionId) &&
        nonempty(value.callerReference) &&
        isDigest(value.batchDigest)
      );
    case "cdn-invalidation-completed":
      return (
        hasExactKeys(value, ["kind", "distributionId", "callerReference", "completedAt"]) &&
        nonempty(value.distributionId) &&
        nonempty(value.callerReference) &&
        isInstant(value.completedAt)
      );
    case "cloudflare-purge-confirmed":
      return (
        hasExactKeys(value, ["kind", "accountId", "stepId", "batchDigest"]) &&
        nonempty(value.accountId) &&
        nonempty(value.stepId) &&
        isDigest(value.batchDigest)
      );
    case "adapter-publication-confirmed":
      return (
        hasExactKeys(value, ["kind", "generationId", "publishedAt"]) &&
        nonempty(value.generationId) &&
        isInstant(value.publishedAt)
      );
    case "provider-failure":
      return (
        hasExactKeys(value, ["kind", "code", "observedAt"]) &&
        nonempty(value.code) &&
        isInstant(value.observedAt)
      );
    default:
      return false;
  }
}

function isProviderObservation(value: unknown): value is ProviderObservation {
  if (!isRecord(value) || !safeTree(value)) return false;

  switch (value.kind) {
    case "call-entered":
    case "owner-lost-after-arm":
    case "unknown-effect":
      return (
        hasExactKeys(value, ["kind", "stepId", "observedAt"]) &&
        nonempty(value.stepId) &&
        isInstant(value.observedAt)
      );
    case "response-received":
      return (
        hasExactKeys(value, ["kind", "stepId", "observedAt", "receipt"]) &&
        nonempty(value.stepId) &&
        isInstant(value.observedAt) &&
        isRef(value.receipt, "provider-receipt")
      );
    case "deadline-expired-before-handoff":
      return (
        hasExactKeys(value, [
          "kind",
          "stepId",
          "observedAt",
          "deadline",
          "regenerationRequestAnchor",
        ]) &&
        nonempty(value.stepId) &&
        isInstant(value.observedAt) &&
        isInstant(value.deadline) &&
        (value.regenerationRequestAnchor === null ||
          isRef(value.regenerationRequestAnchor, "regeneration-request-anchor"))
      );
    default:
      return false;
  }
}

function isFrozenOutcomeSet(value: unknown): value is FrozenOutcomeSet {
  if (
    !hasExactKeys(value, ["operationId", "attemptId", "outcome", "rows"]) ||
    !nonempty(value.operationId) ||
    !nonempty(value.attemptId) ||
    !isRecord(value.outcome) ||
    !isDenseArray(value.rows)
  )
    return false;

  return (
    hasExactKeys(value.outcome, ["phase", "attemptId", "settledAt", "state", "exactSteps"]) &&
    ["initial", "recovery"].includes(String(value.outcome.phase)) &&
    nonempty(value.outcome.attemptId) &&
    isInstant(value.outcome.settledAt) &&
    ["confirmed-success", "confirmed-failure", "unknown", "timed-out"].includes(
      String(value.outcome.state),
    ) &&
    isDenseArray(value.outcome.exactSteps) &&
    value.outcome.exactSteps.every(nonempty) &&
    value.rows.every(isExternalStepOutcome)
  );
}

function isExternalStepOutcome(value: unknown): boolean {
  return (
    hasExactKeys(value, ["stepId", "state", "exactReceipt", "exactObservation"]) &&
    nonempty(value.stepId) &&
    ["confirmed-success", "confirmed-failure", "unknown", "timed-out"].includes(
      String(value.state),
    ) &&
    (value.exactReceipt === null || isRef(value.exactReceipt, "provider-receipt")) &&
    (value.exactObservation === null || isRef(value.exactObservation, "provider-observation"))
  );
}

function isSelectorIndexRow(value: unknown): value is SelectorIndexRow {
  if (
    !isRecord(value) ||
    !safeTree(value) ||
    !hasExactKeys(value, [
      "sequence",
      "selectorKind",
      "selectorDigest",
      "selectorEntry",
      "operationId",
      "operationKind",
      "freshness",
      "requiredPurge",
      "selectorSetId",
      "manifest",
      "acceptedAt",
      "effectiveAt",
      "cutoffFence",
      "rowVersion",
    ])
  )
    return false;

  if (!integer(value.sequence, 1)) return false;

  const selectorKind = value.selectorKind;

  if (
    !isString(selectorKind) ||
    !["tag", "page", "route-branch", "variant", "selected-regeneration"].includes(selectorKind)
  )
    return false;

  if (
    !isDigest(value.selectorDigest) ||
    !isRef(value.selectorEntry, "selector-entry") ||
    !nonempty(value.operationId)
  )
    return false;

  const operationKind = value.operationKind;

  if (!isString(operationKind) || !["invalidate", "regenerate"].includes(operationKind))
    return false;

  if (!isFreshness(value.freshness)) return false;

  const requiredPurge = value.requiredPurge;

  if (!isString(requiredPurge) || !["required", "not-required"].includes(requiredPurge))
    return false;

  return (
    nonempty(value.selectorSetId) &&
    isRef(value.manifest, "selector-manifest") &&
    isInstant(value.acceptedAt) &&
    isInstant(value.effectiveAt) &&
    integer(value.cutoffFence, 1) &&
    integer(value.rowVersion, 1)
  );
}

function isSelectorMaterializationProgressRow(
  value: unknown,
): value is SelectorMaterializationProgressRow {
  return (
    isRecord(value) &&
    safeTree(value) &&
    hasExactKeys(value, [
      "operationId",
      "selectorSetId",
      "manifestDigest",
      "nextSequence",
      "nextCursor",
      "coveredCount",
      "coverageDigest",
      "progressVersion",
      "fence",
      "rowVersion",
    ]) &&
    nonempty(value.operationId) &&
    nonempty(value.selectorSetId) &&
    isDigest(value.manifestDigest) &&
    integer(value.nextSequence, 1) &&
    (value.nextCursor === null || isString(value.nextCursor)) &&
    integer(value.coveredCount) &&
    isDigest(value.coverageDigest) &&
    integer(value.progressVersion) &&
    integer(value.fence, 1) &&
    integer(value.rowVersion, 1)
  );
}

function isAppliedSelectorRangeAssociationRow(
  value: unknown,
): value is AppliedSelectorRangeAssociationRow {
  return (
    isRecord(value) &&
    safeTree(value) &&
    hasExactKeys(value, [
      "scopeKey",
      "operationId",
      "selectorSetId",
      "manifestDigest",
      "fromSequence",
      "throughSequenceExclusive",
      "commitAttemptId",
      "transitionId",
      "planRef",
      "exactPlanDigest",
      "rangeRef",
      "rangeDigest",
    ]) &&
    nonempty(value.scopeKey) &&
    nonempty(value.operationId) &&
    nonempty(value.selectorSetId) &&
    isDigest(value.manifestDigest) &&
    integer(value.fromSequence, 1) &&
    integer(value.throughSequenceExclusive, 1) &&
    value.throughSequenceExclusive > value.fromSequence &&
    nonempty(value.commitAttemptId) &&
    nonempty(value.transitionId) &&
    isRef(value.planRef, "authority-commit-plan") &&
    isDigest(value.exactPlanDigest) &&
    value.planRef.digest === value.exactPlanDigest &&
    isRef(value.rangeRef, "selector-range") &&
    isDigest(value.rangeDigest)
  );
}

function isSelectorMaterializationAuthorityQuery(
  value: unknown,
): value is SelectorMaterializationAuthorityQuery {
  if (!isRecord(value) || !safeTree(value)) return false;

  if (value.kind === "selector-materialization-progress")
    return (
      hasExactKeys(value, ["kind", "scopeKey", "operationId", "selectorSetId"]) &&
      nonempty(value.scopeKey) &&
      nonempty(value.operationId) &&
      nonempty(value.selectorSetId)
    );

  if (value.kind === "applied-selector-ranges")
    return (
      hasExactKeys(value, ["kind", "scopeKey", "operationId", "selectorSetId"]) &&
      nonempty(value.scopeKey) &&
      nonempty(value.operationId) &&
      nonempty(value.selectorSetId)
    );

  return false;
}

function isSelectorRange(value: unknown): value is SelectorIndexRange {
  if (
    !hasExactKeys(value, [
      "operationId",
      "selectorSetId",
      "fromSequence",
      "throughSequenceExclusive",
      "rows",
      "rangeDigest",
    ])
  )
    return false;

  if (!nonempty(value.operationId) || !nonempty(value.selectorSetId)) return false;

  const fromSequence = value.fromSequence;
  const throughSequenceExclusive = value.throughSequenceExclusive;

  if (
    !integer(fromSequence) ||
    !integer(throughSequenceExclusive) ||
    throughSequenceExclusive < fromSequence
  )
    return false;

  const rows = value.rows;

  return (
    isDenseArray(rows) &&
    rows.length === throughSequenceExclusive - fromSequence &&
    rows.every(
      (row, index) =>
        isSelectorIndexRow(row) &&
        row.sequence === fromSequence + index &&
        row.operationId === value.operationId &&
        row.selectorSetId === value.selectorSetId,
    ) &&
    isDigest(value.rangeDigest)
  );
}

function cloudflareVersionIdentity(value: string): string {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : value;
}

function isCloudflareVersionMembership(value: unknown, issuer: unknown): boolean {
  if (!nonempty(issuer) || !isDenseArray(value) || value.length === 0) return false;
  const seen = new Set<string>();

  for (let index = 0; index < value.length; index++) {
    const item = value[index];
    const previous = value[index - 1];

    if (!nonempty(item) || (index > 0 && (typeof previous !== "string" || previous >= item)))
      return false;

    const identity = cloudflareVersionIdentity(item);

    if (seen.has(identity)) return false;
    seen.add(identity);
  }

  return seen.has(cloudflareVersionIdentity(issuer));
}

function isSharedLiveActivation(value: unknown): value is SharedLiveActivationEvidence {
  return (
    hasExactKeys(
      value,
      [
        "scopeKey",
        "activatedIdentity",
        "previousActivation",
        "sharedAuthorityVersion",
        "sourceEvidenceDigest",
      ],
      ["cloudflareVersionId", "cloudflareVersionIds"],
    ) &&
    (!("cloudflareVersionId" in value) || nonempty(value.cloudflareVersionId)) &&
    (!("cloudflareVersionIds" in value) ||
      isCloudflareVersionMembership(value.cloudflareVersionIds, value.cloudflareVersionId)) &&
    nonempty(value.scopeKey) &&
    nonempty(value.activatedIdentity) &&
    (value.previousActivation === null || nonempty(value.previousActivation)) &&
    integer(value.sharedAuthorityVersion, 1) &&
    isDigest(value.sourceEvidenceDigest)
  );
}

function isCompleteArtifactSet(value: unknown): value is CompleteArtifactSet {
  if (!isRecord(value) || !safeTree(value)) return false;

  const common = [
    "kind",
    "metadata",
    "association",
    "tags",
    "generatedAt",
    "oldOutputFreshness",
    "configuredStaleAt",
    "physicalDeletionEligibleAt",
    "ageStalePolicy",
  ];

  if (value.kind === "resumable-document")
    return (
      hasExactKeys(value, [...common, "document", "navigation"]) &&
      isPublishedBody(value.document, "document-body") &&
      isPublishedBody(value.navigation, "navigation-body") &&
      isRef(value.metadata, "producer-metadata") &&
      isRef(value.association, "producer-association") &&
      isBoundTags(value.tags) &&
      isInstant(value.generatedAt) &&
      isFreshness(value.oldOutputFreshness) &&
      (value.configuredStaleAt === null || isInstant(value.configuredStaleAt)) &&
      value.physicalDeletionEligibleAt === null &&
      isAgePolicy(value.ageStalePolicy)
    );

  if (value.kind === "server-only-document")
    return (
      hasExactKeys(value, [...common, "document", "navigation"]) &&
      isPublishedBody(value.document, "document-body") &&
      hasExactKeys(value.navigation, ["kind"]) &&
      value.navigation.kind === "not-applicable" &&
      isRef(value.metadata, "producer-metadata") &&
      isRef(value.association, "producer-association") &&
      isBoundTags(value.tags) &&
      isInstant(value.generatedAt) &&
      isFreshness(value.oldOutputFreshness) &&
      (value.configuredStaleAt === null || isInstant(value.configuredStaleAt)) &&
      value.physicalDeletionEligibleAt === null &&
      isAgePolicy(value.ageStalePolicy)
    );

  return (
    value.kind === "terminal-response" &&
    hasExactKeys(value, [...common, "responseBody"]) &&
    isPublishedBody(value.responseBody, "document-body") &&
    isRef(value.metadata, "producer-metadata") &&
    isRef(value.association, "producer-association") &&
    isBoundTags(value.tags) &&
    isInstant(value.generatedAt) &&
    isFreshness(value.oldOutputFreshness) &&
    (value.configuredStaleAt === null || isInstant(value.configuredStaleAt)) &&
    value.physicalDeletionEligibleAt === null &&
    isAgePolicy(value.ageStalePolicy)
  );
}

function isBoundTags(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "association",
      "rawTags",
      "publicationRevision",
      "variantId",
      "pageId",
      "generationId",
      "generationOrdinal",
      "passId",
      "attemptId",
      "variantVersion",
      "scopeFenceAtStart",
    ]) &&
    isRef(value.association, "producer-association") &&
    isRef(value.rawTags, "raw-finalized-tags") &&
    nonempty(value.publicationRevision) &&
    nonempty(value.variantId) &&
    nonempty(value.pageId) &&
    nonempty(value.generationId) &&
    integer(value.generationOrdinal, 1) &&
    nonempty(value.passId) &&
    nonempty(value.attemptId) &&
    integer(value.variantVersion, 1) &&
    integer(value.scopeFenceAtStart, 1)
  );
}

function isCandidateCreateAttemptIdentity(value: unknown): boolean {
  return (
    hasExactKeys(value, ["physicalSequence", "transitionId", "commitAttemptId"]) &&
    integer(value.physicalSequence, 1) &&
    nonempty(value.transitionId) &&
    nonempty(value.commitAttemptId)
  );
}

function isLinkedAdmissionAttemptIdentity(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "candidateId",
      "linkedPreparation",
      "assignedAdmissionTransitionId",
      "assignedAdmissionCommitAttemptId",
      "currentAdmissionCommitAttemptId",
      "historySequence",
      "excludedHistory",
    ]) &&
    nonempty(value.candidateId) &&
    isRef(value.linkedPreparation, "admission-plan") &&
    nonempty(value.assignedAdmissionTransitionId) &&
    nonempty(value.assignedAdmissionCommitAttemptId) &&
    nonempty(value.currentAdmissionCommitAttemptId) &&
    integer(value.historySequence, 1) &&
    isDenseArray(value.excludedHistory) &&
    value.excludedHistory.every(isCommitExclusionReceipt)
  );
}

function isCommitAttemptRow(value: unknown): value is CommitAttemptRow {
  if (
    !isRecord(value) ||
    !safeTree(value) ||
    !hasExactKeys(value, [
      "scopeKey",
      "commitAttemptId",
      "transitionId",
      "plan",
      "exactPlanDigest",
      "expectedConditionsDigest",
      "expectedFence",
      "status",
      "positiveReceipt",
      "negativeReceipt",
      "rowVersion",
    ])
  )
    return false;

  if (
    !nonempty(value.scopeKey) ||
    !nonempty(value.commitAttemptId) ||
    !nonempty(value.transitionId) ||
    !isRef(value.plan, "authority-commit-plan") ||
    !isDigest(value.exactPlanDigest) ||
    !isDigest(value.expectedConditionsDigest) ||
    (value.expectedFence !== null && !integer(value.expectedFence, 0)) ||
    !["prepared", "applied", "excluded"].includes(String(value.status)) ||
    (value.positiveReceipt !== null &&
      !isTransitionReceipt(value.positiveReceipt) &&
      !isCandidateMutationReceipt(value.positiveReceipt) &&
      !isSelectedPendingReceipt(value.positiveReceipt) &&
      !isSelectedBeginReceipt(value.positiveReceipt) &&
      !isSelectedTerminalReceipt(value.positiveReceipt) &&
      !isSelectedPreCandidateClosureReceipt(value.positiveReceipt)) ||
    (value.negativeReceipt !== null && !isCommitExclusionReceipt(value.negativeReceipt)) ||
    !integer(value.rowVersion, 1)
  )
    return false;

  if (value.status === "prepared")
    return value.positiveReceipt === null && value.negativeReceipt === null;

  if (value.status === "applied")
    return (
      value.positiveReceipt !== null &&
      value.negativeReceipt === null &&
      (!isRecord(value.positiveReceipt) ||
        !("receipt" in value.positiveReceipt) ||
        (isTransitionReceipt(value.positiveReceipt.receipt) &&
          value.positiveReceipt.receipt.commitAttemptId === value.commitAttemptId &&
          value.positiveReceipt.receipt.transitionId === value.transitionId &&
          sameData(value.positiveReceipt.receipt.plan, value.plan)))
    );

  return value.positiveReceipt === null && value.negativeReceipt !== null;
}

function isCommitExclusionReceipt(value: unknown): value is CommitExclusionReceipt {
  return (
    hasExactKeys(value, [
      "transitionId",
      "commitAttemptId",
      "plan",
      "exactPlanDigest",
      "status",
      "reason",
      "resultingFence",
      "rowVersion",
      "operationId",
      "resultingKeyEpoch",
    ]) &&
    nonempty(value.transitionId) &&
    nonempty(value.commitAttemptId) &&
    isRef(value.plan, "authority-commit-plan") &&
    isDigest(value.exactPlanDigest) &&
    value.status === "excluded" &&
    value.reason === "conditional-resolution" &&
    integer(value.resultingFence, 1) &&
    integer(value.rowVersion, 1) &&
    (value.operationId === null || nonempty(value.operationId)) &&
    (value.resultingKeyEpoch === null || nonempty(value.resultingKeyEpoch))
  );
}

function isExternalStepAddress(value: unknown): boolean {
  return (
    hasExactKeys(value, ["operationId", "attemptId", "phase", "action", "slot"]) &&
    nonempty(value.operationId) &&
    nonempty(value.attemptId) &&
    isString(value.phase) &&
    ["initial", "recovery"].includes(value.phase) &&
    isString(value.action) &&
    ["queue-send", "render", "artifact-upload", "cdn-purge", "publication"].includes(
      value.action,
    ) &&
    nonempty(value.slot)
  );
}

function isCandidateCarrierPreparationCondition(value: unknown): boolean {
  return (
    hasExactKeys(
      value,
      [
        "initialization",
        "expectedInitializationClosureVersion",
        "candidateId",
        "candidateSequence",
        "candidateEnvelope",
        "expectedCandidateVersion",
        "expectedLastMutation",
        "carrierSequence",
        "requestBudget",
      ],
      ["selectedPending"],
    ) &&
    isRef(value.initialization, "candidate-initialization") &&
    value.expectedInitializationClosureVersion === null &&
    nonempty(value.candidateId) &&
    integer(value.candidateSequence, 1) &&
    isRef(value.candidateEnvelope, "admission-candidate") &&
    integer(value.expectedCandidateVersion, 1) &&
    isCandidateMutationLocator(value.expectedLastMutation) &&
    integer(value.carrierSequence, 1) &&
    isCandidateCarrierRequestBudget(value.requestBudget) &&
    (!("selectedPending" in value) ||
      (isSelectedPendingCondition(value.selectedPending) &&
        isRecord(value.requestBudget) &&
        value.requestBudget.kind === "regeneration"))
  );
}

function isCandidateCarrierRequestBudget(value: unknown): boolean {
  if (!isRecord(value) || !safeTree(value)) return false;

  if (value.kind === "invalidation")
    return (
      hasExactKeys(value, ["kind", "requestAnchor", "fixedDeadline"]) &&
      value.requestAnchor === null &&
      value.fixedDeadline === null
    );

  return (
    value.kind === "regeneration" &&
    hasExactKeys(value, ["kind", "requestAnchor", "fixedDeadline"]) &&
    isRef(value.requestAnchor, "regeneration-request-anchor") &&
    isInstant(value.fixedDeadline)
  );
}

function isExternalStepPreparationLocator(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "transitionId",
      "commitAttemptId",
      "plan",
      "exactPlanDigest",
      "preparationRowVersion",
      "candidateCondition",
    ]) &&
    nonempty(value.transitionId) &&
    nonempty(value.commitAttemptId) &&
    isRef(value.plan, "authority-commit-plan") &&
    isDigest(value.exactPlanDigest) &&
    integer(value.preparationRowVersion, 1) &&
    (value.candidateCondition === null ||
      isCandidateCarrierPreparationCondition(value.candidateCondition))
  );
}

function isCandidateDeliveryConfirmation(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "source",
      "candidateId",
      "candidateSequence",
      "expectedCandidateVersion",
      "carrierSequence",
      "stepId",
      "deliveryEnvelopeId",
      "candidateEnvelope",
      "operationId",
      "attemptId",
      "regenerationRequestAnchor",
      "fixedDeadline",
      "receivedAt",
      "evidence",
    ]) &&
    value.source === "authenticated-sqs-delivery" &&
    nonempty(value.candidateId) &&
    integer(value.candidateSequence, 1) &&
    integer(value.expectedCandidateVersion, 1) &&
    integer(value.carrierSequence, 1) &&
    nonempty(value.stepId) &&
    nonempty(value.deliveryEnvelopeId) &&
    isRef(value.candidateEnvelope, "admission-candidate") &&
    nonempty(value.operationId) &&
    nonempty(value.attemptId) &&
    (value.regenerationRequestAnchor === null ||
      isRef(value.regenerationRequestAnchor, "regeneration-request-anchor")) &&
    (value.fixedDeadline === null || isInstant(value.fixedDeadline)) &&
    isInstant(value.receivedAt) &&
    isProviderHandoffEvidence(value.evidence)
  );
}

function isAdmissionCandidateResetAuthority(value: unknown): boolean {
  if (!isRecord(value) || !safeTree(value)) return false;

  if (value.kind === "no-prepared-marker")
    return (
      hasExactKeys(value, ["kind", "admissionCommitAttemptId", "expectedMarkerVersion"]) &&
      nonempty(value.admissionCommitAttemptId) &&
      value.expectedMarkerVersion === null
    );

  return (
    value.kind === "excluded-marker" &&
    hasExactKeys(value, ["kind", "receipt"]) &&
    isCommitExclusionReceipt(value.receipt)
  );
}

function isCandidateCarrierMutation(value: unknown): boolean {
  if (!isRecord(value) || !safeTree(value)) return false;

  switch (value.phase) {
    case "arm":
      return (
        hasExactKeys(value, [
          "phase",
          "provider",
          "nextSequence",
          "stepId",
          "envelope",
          "exactRequest",
          "preparation",
          "supersedesPreparation",
        ]) &&
        isString(value.provider) &&
        ["aws", "vercel"].includes(value.provider) &&
        integer(value.nextSequence, 1) &&
        nonempty(value.stepId) &&
        isRef(value.envelope, "queue-delivery-envelope") &&
        isRef(value.exactRequest, "provider-request") &&
        isExternalStepPreparationLocator(value.preparation) &&
        value.supersedesPreparation === null
      );
    case "arm-after-preparation":
      return (
        hasExactKeys(value, [
          "phase",
          "provider",
          "nextSequence",
          "stepId",
          "envelope",
          "exactRequest",
          "preparation",
          "supersedesPreparation",
          "resetAuthority",
        ]) &&
        isString(value.provider) &&
        ["aws", "vercel"].includes(value.provider) &&
        integer(value.nextSequence, 1) &&
        nonempty(value.stepId) &&
        isRef(value.envelope, "queue-delivery-envelope") &&
        isRef(value.exactRequest, "provider-request") &&
        isExternalStepPreparationLocator(value.preparation) &&
        isRef(value.supersedesPreparation, "admission-plan") &&
        isAdmissionCandidateResetAuthority(value.resetAuthority)
      );
    case "send-confirmed": {
      if (
        !hasExactKeys(value, ["phase", "provider", "sequence", "stepId", "evidence"]) ||
        !isString(value.provider) ||
        !["aws", "vercel"].includes(value.provider) ||
        !integer(value.sequence, 1) ||
        !nonempty(value.stepId)
      )
        return false;

      const evidence = value.evidence;

      return isProviderHandoffEvidence(evidence) && evidence.provider === value.provider;
    }
    case "delivery-confirmed": {
      if (value.provider === "aws")
        return (
          hasExactKeys(value, ["phase", "provider", "sequence", "stepId", "confirmation"]) &&
          integer(value.sequence, 1) &&
          nonempty(value.stepId) &&
          isCandidateDeliveryConfirmation(value.confirmation)
        );

      if (
        value.provider !== "vercel" ||
        !hasExactKeys(value, ["phase", "provider", "sequence", "stepId", "evidence"]) ||
        !integer(value.sequence, 1) ||
        !nonempty(value.stepId)
      )
        return false;

      const evidence = value.evidence;

      return (
        isProviderHandoffEvidence(evidence) &&
        evidence.provider === "vercel" &&
        evidence.source === "actual-callback"
      );
    }
    case "send-unknown":
      return (
        hasExactKeys(value, ["phase", "provider", "sequence", "stepId", "observation"]) &&
        isString(value.provider) &&
        ["aws", "vercel"].includes(value.provider) &&
        integer(value.sequence, 1) &&
        nonempty(value.stepId) &&
        isRef(value.observation, "provider-observation")
      );
    case "alarm-confirmed": {
      if (
        !hasExactKeys(value, ["phase", "provider", "evidence"]) ||
        value.provider !== "cloudflare"
      )
        return false;

      const evidence = value.evidence;

      return isProviderHandoffEvidence(evidence) && evidence.provider === "cloudflare";
    }
    default:
      return false;
  }
}
function isAdmissionCandidateTransitionBase(value: unknown): boolean {
  return (
    isRecord(value) &&
    isRef(value.initialization, "candidate-initialization") &&
    nonempty(value.transitionId) &&
    nonempty(value.commitAttemptId) &&
    integer(value.mutationSequence) &&
    nonempty(value.candidateId) &&
    isKeyAddress(value.key) &&
    integer(value.expectedCandidateVersion, 1) &&
    (value.regenerationRequestAnchor === null ||
      isRef(value.regenerationRequestAnchor, "regeneration-request-anchor")) &&
    (value.fixedDeadline === null || isInstant(value.fixedDeadline)) &&
    integer(value.expectedFence, 1) &&
    (!("selectedPending" in value) || isSelectedPendingCondition(value.selectedPending))
  );
}

function isAdvanceAdmissionCandidatePlan(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !safeTree(value) ||
    value.kind !== "advance-admission-candidate" ||
    !isAdmissionCandidateTransitionBase(value) ||
    !isRecord(value.mutation) ||
    !isCandidateCarrierMutation(value.mutation)
  )
    return false;

  switch (value.mutation.phase) {
    case "arm":
      return (
        hasExactKeys(
          value,
          [
            "initialization",
            "transitionId",
            "commitAttemptId",
            "mutationSequence",
            "candidateId",
            "key",
            "expectedCandidateVersion",
            "regenerationRequestAnchor",
            "fixedDeadline",
            "expectedFence",
            "kind",
            "expectedState",
            "mutation",
          ],
          ["selectedPending"],
        ) &&
        isString(value.expectedState) &&
        ["prepared", "carrier-unknown", "carrier-confirmed"].includes(value.expectedState)
      );
    case "arm-after-preparation":
      return (
        hasExactKeys(
          value,
          [
            "initialization",
            "transitionId",
            "commitAttemptId",
            "mutationSequence",
            "candidateId",
            "key",
            "expectedCandidateVersion",
            "regenerationRequestAnchor",
            "fixedDeadline",
            "expectedFence",
            "kind",
            "expectedState",
            "mutation",
          ],
          ["selectedPending"],
        ) && value.expectedState === "admission-plan-ready"
      );
    case "send-confirmed":
    case "send-unknown":
      return (
        hasExactKeys(value, [
          "initialization",
          "transitionId",
          "commitAttemptId",
          "mutationSequence",
          "candidateId",
          "key",
          "expectedCandidateVersion",
          "regenerationRequestAnchor",
          "fixedDeadline",
          "expectedFence",
          "kind",
          "expectedState",
          "mutation",
        ]) && value.expectedState === "carrier-armed"
      );
    case "delivery-confirmed":
      return (
        hasExactKeys(value, [
          "initialization",
          "transitionId",
          "commitAttemptId",
          "mutationSequence",
          "candidateId",
          "key",
          "expectedCandidateVersion",
          "regenerationRequestAnchor",
          "fixedDeadline",
          "expectedFence",
          "kind",
          "expectedState",
          "mutation",
        ]) &&
        isString(value.expectedState) &&
        ["carrier-armed", "carrier-unknown"].includes(value.expectedState)
      );
    case "alarm-confirmed":
      return (
        hasExactKeys(value, [
          "initialization",
          "transitionId",
          "commitAttemptId",
          "mutationSequence",
          "candidateId",
          "key",
          "expectedCandidateVersion",
          "regenerationRequestAnchor",
          "fixedDeadline",
          "expectedFence",
          "kind",
          "expectedState",
          "mutation",
        ]) &&
        isString(value.expectedState) &&
        ["prepared", "carrier-unknown"].includes(value.expectedState)
      );
    default:
      return false;
  }
}

function isRetireAdmissionCandidatePlan(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "admissionIdentity",
      "expectedLastMutation",
      "expiry",
      "expectedClosureVersion",
      "kind",
      "transitionId",
      "commitAttemptId",
      "mutationSequence",
      "candidateId",
      "key",
      "expectedCandidateVersion",
      "expectedState",
      "expectedPreparation",
      "expectedAdmissionCommitAttemptId",
      "excludedAttempt",
      "expectedFence",
      "preserveAlarmWake",
    ]) &&
    isLinkedAdmissionAttemptIdentity(value.admissionIdentity) &&
    isCandidateMutationLocator(value.expectedLastMutation) &&
    (value.expiry === null || isCandidateExpiryEvidence(value.expiry)) &&
    value.expectedClosureVersion === null &&
    value.kind === "retire-admission-candidate" &&
    nonempty(value.transitionId) &&
    nonempty(value.commitAttemptId) &&
    integer(value.mutationSequence) &&
    nonempty(value.candidateId) &&
    isKeyAddress(value.key) &&
    integer(value.expectedCandidateVersion, 1) &&
    value.expectedState === "admission-plan-ready" &&
    isRef(value.expectedPreparation, "admission-plan") &&
    nonempty(value.expectedAdmissionCommitAttemptId) &&
    isCommitExclusionReceipt(value.excludedAttempt) &&
    integer(value.expectedFence, 1) &&
    value.preserveAlarmWake === true
  );
}

function isRetireAdmissionCandidateWakePlan(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "kind",
      "transitionId",
      "commitAttemptId",
      "mutationSequence",
      "candidateId",
      "key",
      "expectedCandidateVersion",
      "expectedState",
      "expectedWakeRetired",
      "expectedFence",
      "expectedScheduleVersion",
      "wake",
    ]) &&
    value.kind === "retire-admission-candidate-wake" &&
    nonempty(value.transitionId) &&
    nonempty(value.commitAttemptId) &&
    integer(value.mutationSequence) &&
    nonempty(value.candidateId) &&
    isKeyAddress(value.key) &&
    integer(value.expectedCandidateVersion, 1) &&
    value.expectedState === "excluded" &&
    value.expectedWakeRetired === false &&
    integer(value.expectedFence, 1) &&
    integer(value.expectedScheduleVersion, 1) &&
    isWakeMembership(value.wake)
  );
}

function isLinkAdmissionPreparationPlan(value: unknown): boolean {
  return (
    hasExactKeys(
      value,
      [
        "initialization",
        "expectedInitializationClosureVersion",
        "kind",
        "transitionId",
        "commitAttemptId",
        "mutationSequence",
        "candidateId",
        "key",
        "expectedCandidateVersion",
        "expectedState",
        "expectedFence",
        "expectedCarrier",
        "expectedAdmissionAttemptSequence",
        "nextAdmissionAttemptSequence",
        "admissionTransitionId",
        "admissionCommitAttemptId",
        "preparation",
      ],
      ["selectedPending"],
    ) &&
    isRef(value.initialization, "candidate-initialization") &&
    value.expectedInitializationClosureVersion === null &&
    value.kind === "link-admission-preparation" &&
    nonempty(value.transitionId) &&
    nonempty(value.commitAttemptId) &&
    integer(value.mutationSequence) &&
    nonempty(value.candidateId) &&
    isKeyAddress(value.key) &&
    integer(value.expectedCandidateVersion, 1) &&
    value.expectedState === "carrier-confirmed" &&
    integer(value.expectedFence, 1) &&
    isProviderHandoffEvidence(value.expectedCarrier) &&
    integer(value.expectedAdmissionAttemptSequence, 1) &&
    integer(value.nextAdmissionAttemptSequence, 1) &&
    value.nextAdmissionAttemptSequence === value.expectedAdmissionAttemptSequence + 1 &&
    nonempty(value.admissionTransitionId) &&
    nonempty(value.admissionCommitAttemptId) &&
    isRef(value.preparation, "admission-plan") &&
    (!("selectedPending" in value) || isSelectedPendingCondition(value.selectedPending))
  );
}

function isLinkedPreparationExpiryFence(value: unknown): boolean {
  return (
    hasExactKeys(value, ["kind", "admission", "expectedAdmissionMarkerVersion"]) &&
    value.kind === "admission-marker-absent" &&
    isLinkedAdmissionAttemptIdentity(value.admission) &&
    value.expectedAdmissionMarkerVersion === null
  );
}

function isExpireUnacceptedCandidatePlan(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !safeTree(value) ||
    !isAdmissionCandidateTransitionBase(value) ||
    value.kind !== "expire-unaccepted-candidate" ||
    !isCandidateMutationLocator(value.expectedLastMutation) ||
    value.expectedClosureVersion !== null ||
    !isCandidateExpiryEvidence(value.expiry) ||
    value.preserveAlarmWake !== true
  )
    return false;

  if (
    isString(value.expectedState) &&
    ["prepared", "carrier-armed", "carrier-unknown", "carrier-confirmed"].includes(
      value.expectedState,
    )
  )
    return (
      hasExactKeys(value, [
        "initialization",
        "transitionId",
        "commitAttemptId",
        "mutationSequence",
        "candidateId",
        "key",
        "expectedCandidateVersion",
        "regenerationRequestAnchor",
        "fixedDeadline",
        "expectedFence",
        "kind",
        "expectedLastMutation",
        "expectedClosureVersion",
        "expiry",
        "preserveAlarmWake",
        "expectedState",
        "expectedAdmissionPlan",
        "priorRetirement",
        "admissionFence",
      ]) &&
      value.expectedAdmissionPlan === null &&
      value.priorRetirement === null &&
      value.admissionFence === null
    );

  if (value.expectedState === "excluded")
    return (
      hasExactKeys(value, [
        "initialization",
        "transitionId",
        "commitAttemptId",
        "mutationSequence",
        "candidateId",
        "key",
        "expectedCandidateVersion",
        "regenerationRequestAnchor",
        "fixedDeadline",
        "expectedFence",
        "kind",
        "expectedLastMutation",
        "expectedClosureVersion",
        "expiry",
        "preserveAlarmWake",
        "expectedState",
        "expectedAdmissionPlan",
        "priorRetirement",
        "admissionFence",
      ]) &&
      (value.expectedAdmissionPlan === null ||
        isRef(value.expectedAdmissionPlan, "admission-plan")) &&
      isCandidateMutationReceipt(value.priorRetirement) &&
      value.admissionFence === null
    );

  return (
    value.expectedState === "admission-plan-ready" &&
    hasExactKeys(value, [
      "initialization",
      "transitionId",
      "commitAttemptId",
      "mutationSequence",
      "candidateId",
      "key",
      "expectedCandidateVersion",
      "regenerationRequestAnchor",
      "fixedDeadline",
      "expectedFence",
      "kind",
      "expectedLastMutation",
      "expectedClosureVersion",
      "expiry",
      "preserveAlarmWake",
      "expectedState",
      "expectedAdmissionPlan",
      "priorRetirement",
      "admissionFence",
    ]) &&
    isRef(value.expectedAdmissionPlan, "admission-plan") &&
    value.priorRetirement === null &&
    isLinkedPreparationExpiryFence(value.admissionFence)
  );
}

function isCloseCandidateInitializationPlan(value: unknown): boolean {
  if (
    !hasExactKeys(value, [
      "kind",
      "resolutionSequence",
      "transitionId",
      "commitAttemptId",
      "initialization",
      "expiry",
      "expectedClosureVersion",
      "createAttemptSequence",
      "excludedCreatePrefix",
      "createAttempt",
      "expectedCurrentCandidate",
      "expectedKeyRowVersion",
      "expectedFence",
    ]) ||
    value.kind !== "close-candidate-initialization" ||
    integer(value.resolutionSequence, 1) === false ||
    !nonempty(value.transitionId) ||
    !nonempty(value.commitAttemptId) ||
    !isRef(value.initialization, "candidate-initialization") ||
    !isCandidateExpiryEvidence(value.expiry) ||
    value.expectedClosureVersion !== null ||
    integer(value.createAttemptSequence, 1) === false ||
    !isDenseArray(value.excludedCreatePrefix) ||
    !value.excludedCreatePrefix.every(isCommitExclusionReceipt) ||
    !isRecord(value.createAttempt) ||
    (value.expectedCurrentCandidate !== null &&
      !isCandidateHistoryLink(value.expectedCurrentCandidate)) ||
    (value.expectedKeyRowVersion !== null && integer(value.expectedKeyRowVersion, 1) === false) ||
    integer(value.expectedFence, 1) === false
  )
    return false;

  if (value.createAttempt.kind === "absent")
    return (
      hasExactKeys(value.createAttempt, ["kind", "commitAttemptId", "expectedMarkerVersion"]) &&
      nonempty(value.createAttempt.commitAttemptId) &&
      value.createAttempt.expectedMarkerVersion === null
    );

  if (value.createAttempt.kind === "prepared")
    return (
      hasExactKeys(value.createAttempt, [
        "kind",
        "commitAttemptId",
        "expectedMarkerVersion",
        "plan",
        "exactPlanDigest",
      ]) &&
      nonempty(value.createAttempt.commitAttemptId) &&
      integer(value.createAttempt.expectedMarkerVersion, 1) &&
      isRef(value.createAttempt.plan, "authority-commit-plan") &&
      isDigest(value.createAttempt.exactPlanDigest)
    );

  return (
    value.createAttempt.kind === "excluded" &&
    hasExactKeys(value.createAttempt, ["kind", "receipt"]) &&
    isCommitExclusionReceipt(value.createAttempt.receipt)
  );
}

function isAdmissionCandidateMutationPlan(value: unknown): boolean {
  if (!isRecord(value) || !nonempty(value.kind)) return false;

  switch (value.kind) {
    case "create-admission-candidate":
      return (
        hasExactKeys(
          value,
          [
            "physicalAttempt",
            "supersedesCreateCommitAttemptId",
            "initialization",
            "expectedInitializationClosureVersion",
            "kind",
            "transitionId",
            "commitAttemptId",
            "scopeKey",
            "publicationRevision",
            "revisionAuthorityVersion",
            "expectedFence",
            "key",
            "candidate",
            "replacement",
            "initialAlarmWake",
          ],
          ["selectedPending"],
        ) &&
        isCandidateCreateAttemptIdentity(value.physicalAttempt) &&
        (value.supersedesCreateCommitAttemptId === null ||
          nonempty(value.supersedesCreateCommitAttemptId)) &&
        isRef(value.initialization, "candidate-initialization") &&
        value.expectedInitializationClosureVersion === null &&
        nonempty(value.transitionId) &&
        nonempty(value.commitAttemptId) &&
        nonempty(value.scopeKey) &&
        nonempty(value.publicationRevision) &&
        integer(value.revisionAuthorityVersion, 1) &&
        integer(value.expectedFence, 1) &&
        isKeyAddress(value.key) &&
        isAdmissionCandidateRow(value.candidate) &&
        isCandidateReplacementCondition(value.replacement) &&
        ((!("selectedPending" in value) &&
          !value.candidate.selectedDecision &&
          (!isRecord(value.replacement) || value.replacement.kind !== "selected-reservation")) ||
          ("selectedPending" in value &&
            isSelectedPendingCondition(value.selectedPending) &&
            isRecord(value.selectedPending) &&
            isRecord(value.replacement) &&
            value.replacement.kind === "selected-reservation" &&
            sameData(value.selectedPending.binding, value.replacement.binding) &&
            sameData(value.selectedPending.binding, value.candidate.selectedDecision))) &&
        (value.initialAlarmWake === null || isWakeMembership(value.initialAlarmWake))
      );
    case "advance-admission-candidate":
      return isAdvanceAdmissionCandidatePlan(value);
    case "retire-admission-candidate":
      return isRetireAdmissionCandidatePlan(value);
    case "retire-admission-candidate-wake":
      return isRetireAdmissionCandidateWakePlan(value);
    case "link-admission-preparation":
      return isLinkAdmissionPreparationPlan(value);
    case "expire-unaccepted-candidate":
      return isExpireUnacceptedCandidatePlan(value);
    default:
      return false;
  }
}

function isCandidateReplacementCondition(value: unknown): boolean {
  if (isExistingReplacement(value) || isSelectedReservationCondition(value)) return true;

  return (
    hasExactKeys(value, ["kind", "priorInitialization", "base"]) &&
    value.kind === "expired-initialization" &&
    isInitializationClosureReceipt(value.priorInitialization) &&
    isExistingReplacement(value.base)
  );
}

function isAdmissionCandidateRow(value: unknown): value is AdmissionCandidateRow {
  return (
    hasExactKeys(
      value,
      [
        "candidateCreateAttemptSequence",
        "initialization",
        "expiry",
        "candidateId",
        "candidateSequence",
        "key",
        "operationId",
        "initialAttemptId",
        "candidateCreateTransitionId",
        "candidateCreateCommitAttemptId",
        "admissionAttemptSequence",
        "admissionTransitionId",
        "admissionCommitAttemptId",
        "regenerationRequestAnchor",
        "canonicalIntent",
        "selectorManifest",
        "envelope",
        "initialAlarmWake",
        "wakeRetired",
        "queueSendSequence",
        "currentQueueStepId",
        "admissionPlan",
        "state",
        "handoffEvidence",
        "rowVersion",
        "fence",
        "lastMutation",
      ],
      ["selectedDecision"],
    ) &&
    integer(value.candidateCreateAttemptSequence, 1) &&
    isRef(value.initialization, "candidate-initialization") &&
    (!("selectedDecision" in value) ||
      (isSelectedElectionBinding(value.selectedDecision) &&
        isRecord(value.selectedDecision) &&
        isRecord(value.selectedDecision.address) &&
        value.selectedDecision.winnerOperationId === value.operationId &&
        isRecord(value.key) &&
        value.key.scopeKey === value.selectedDecision.address.scopeKey &&
        value.key.revision === value.selectedDecision.address.revision &&
        value.regenerationRequestAnchor !== null)) &&
    (value.expiry === null || isCandidateExpiryEvidence(value.expiry)) &&
    nonempty(value.candidateId) &&
    integer(value.candidateSequence, 1) &&
    isKeyAddress(value.key) &&
    nonempty(value.operationId) &&
    nonempty(value.initialAttemptId) &&
    nonempty(value.candidateCreateTransitionId) &&
    nonempty(value.candidateCreateCommitAttemptId) &&
    integer(value.admissionAttemptSequence, 1) &&
    nonempty(value.admissionTransitionId) &&
    nonempty(value.admissionCommitAttemptId) &&
    (value.regenerationRequestAnchor === null ||
      isRef(value.regenerationRequestAnchor, "regeneration-request-anchor")) &&
    isRef(value.canonicalIntent, "canonical-intent") &&
    isRef(value.selectorManifest, "selector-manifest") &&
    isRef(value.envelope, "admission-candidate") &&
    (value.initialAlarmWake === null || isWakeMembership(value.initialAlarmWake)) &&
    typeof value.wakeRetired === "boolean" &&
    integer(value.queueSendSequence) &&
    (value.currentQueueStepId === null || nonempty(value.currentQueueStepId)) &&
    (value.admissionPlan === null || isRef(value.admissionPlan, "admission-plan")) &&
    isString(value.state) &&
    [
      "prepared",
      "carrier-armed",
      "carrier-unknown",
      "carrier-confirmed",
      "admission-plan-ready",
      "accepted",
      "excluded",
    ].includes(value.state) &&
    (value.handoffEvidence === null || isProviderHandoffEvidence(value.handoffEvidence)) &&
    integer(value.rowVersion, 1) &&
    integer(value.fence, 1) &&
    isCandidateMutationLocator(value.lastMutation)
  );
}

function isLatestOutcomeProjection(value: unknown): boolean {
  if (!hasExactKeys(value, ["source", "attemptId", "result", "settledAt", "rowVersion"]))
    return false;

  const source = value.source;

  return (
    isString(source) &&
    ["initial", "recovery"].includes(source) &&
    nonempty(value.attemptId) &&
    isRef(value.result, "frozen-outcomes") &&
    isInstant(value.settledAt) &&
    integer(value.rowVersion, 1)
  );
}

function isOperationSettlementProjection(value: unknown): value is OperationSettlementProjection {
  if (
    !hasExactKeys(value, ["operation", "attempt"]) ||
    !isRecord(value.operation) ||
    !isRecord(value.attempt) ||
    !hasExactKeys(value.operation, [
      "nextPhase",
      "nextActiveRecoveryAttempt",
      "nextRecoverySequence",
      "nextInitialSettlement",
      "nextLatestOutcome",
      "nextRowVersion",
    ]) ||
    !hasExactKeys(value.attempt, ["nextPhase", "nextRowVersion"])
  )
    return false;

  const phases = [
    "candidate",
    "accepted-initial",
    "initial-working",
    "recovery-working",
    "waiting-external",
    "waiting-wake",
    "index-pending",
    "initial-settled",
    "terminal",
    "revoked",
    "timed-out",
  ];

  const operationPhase = value.operation.nextPhase;

  if (!isString(operationPhase) || !phases.includes(operationPhase)) return false;

  const attemptPhase = value.attempt.nextPhase;

  if (!isString(attemptPhase) || !phases.includes(attemptPhase)) return false;

  return (
    (value.operation.nextActiveRecoveryAttempt === null ||
      nonempty(value.operation.nextActiveRecoveryAttempt)) &&
    integer(value.operation.nextRecoverySequence, 1) &&
    (value.operation.nextInitialSettlement === null ||
      isRef(value.operation.nextInitialSettlement, "frozen-outcomes")) &&
    isLatestOutcomeProjection(value.operation.nextLatestOutcome) &&
    integer(value.operation.nextRowVersion, 2) &&
    integer(value.attempt.nextRowVersion, 2)
  );
}

function isSettlementPlanProjection(
  value: unknown,
  expectedOperationVersion: number,
  expectedAttemptVersion: number,
  initial: boolean,
  timedOut: boolean,
  outcomes: unknown,
  attemptId: unknown,
  settledAt: unknown,
): boolean {
  if (
    !isOperationSettlementProjection(value) ||
    value.operation.nextRowVersion !== expectedOperationVersion + 1 ||
    value.attempt.nextRowVersion !== expectedAttemptVersion + 1 ||
    value.operation.nextLatestOutcome.attemptId !== attemptId ||
    !sameData(value.operation.nextLatestOutcome.result, outcomes) ||
    !sameData(value.operation.nextLatestOutcome.settledAt, settledAt) ||
    value.operation.nextActiveRecoveryAttempt !== null ||
    (timedOut
      ? value.attempt.nextPhase !== "timed-out" && value.attempt.nextPhase !== "revoked"
      : value.attempt.nextPhase !== "terminal" && value.attempt.nextPhase !== "revoked") ||
    (initial
      ? !sameData(value.operation.nextInitialSettlement, outcomes)
      : value.operation.nextInitialSettlement === null)
  )
    return false;

  return value.operation.nextPhase === "initial-settled" || value.operation.nextPhase === "revoked";
}

function isOperationTransitionPlan(value: unknown): boolean {
  if (!isRecord(value) || !safeTree(value) || !nonempty(value.kind)) return false;

  switch (value.kind) {
    case "begin-generation":
      return (
        hasExactKeys(
          value,
          [
            "kind",
            "transitionId",
            "operationId",
            "attemptId",
            "variantId",
            "start",
            "expectedFence",
            "expectedVariantGenerationVersion",
            "nextGenerationOrdinal",
            "expectedAttemptVersion",
            "commitAttemptId",
          ],
          ["selectedPending"],
        ) &&
        nonempty(value.transitionId) &&
        nonempty(value.operationId) &&
        nonempty(value.attemptId) &&
        nonempty(value.variantId) &&
        isRef(value.start, "generation-start") &&
        integer(value.expectedFence, 1) &&
        (value.expectedVariantGenerationVersion === null ||
          integer(value.expectedVariantGenerationVersion, 1)) &&
        integer(value.nextGenerationOrdinal, 1) &&
        integer(value.expectedAttemptVersion, 1) &&
        nonempty(value.commitAttemptId) &&
        (!("selectedPending" in value) || isSelectedStartCondition(value.selectedPending))
      );
    case "admit-recovery":
      return (
        hasExactKeys(value, [
          "kind",
          "transitionId",
          "operationId",
          "attemptId",
          "recoverySequence",
          "expectedNextRecoverySequence",
          "nextRecoverySequence",
          "acceptedClock",
          "wake",
          "expectedFence",
          "expectedOperationVersion",
          "commitAttemptId",
        ]) &&
        nonempty(value.transitionId) &&
        nonempty(value.operationId) &&
        nonempty(value.attemptId) &&
        integer(value.recoverySequence, 1) &&
        value.recoverySequence < Number.MAX_SAFE_INTEGER &&
        value.expectedNextRecoverySequence === value.recoverySequence &&
        integer(value.nextRecoverySequence, 2) &&
        value.nextRecoverySequence === value.recoverySequence + 1 &&
        isAcceptedClockBinding(value.acceptedClock) &&
        isAdmissionWake(value.wake) &&
        integer(value.expectedFence, 1) &&
        integer(value.expectedOperationVersion, 1) &&
        nonempty(value.commitAttemptId)
      );
    case "takeover":
      return (
        hasExactKeys(value, [
          "kind",
          "transitionId",
          "operationId",
          "attemptId",
          "priorOwnerEpoch",
          "nextOwnerEpoch",
          "deliveryEvidence",
          "expectedAttemptVersion",
          "commitAttemptId",
        ]) &&
        nonempty(value.transitionId) &&
        nonempty(value.operationId) &&
        nonempty(value.attemptId) &&
        integer(value.priorOwnerEpoch, 1) &&
        integer(value.nextOwnerEpoch, 1) &&
        value.nextOwnerEpoch === value.priorOwnerEpoch + 1 &&
        isProviderHandoffEvidence(value.deliveryEvidence) &&
        integer(value.expectedAttemptVersion, 1) &&
        nonempty(value.commitAttemptId)
      );
    case "revoke-operation":
      return (
        hasExactKeys(value, [
          "kind",
          "transitionId",
          "operationId",
          "attemptId",
          "reason",
          "expectedOperationVersion",
          "commitAttemptId",
        ]) &&
        nonempty(value.transitionId) &&
        nonempty(value.operationId) &&
        nonempty(value.attemptId) &&
        isString(value.reason) &&
        ["cutoff", "policy"].includes(value.reason) &&
        integer(value.expectedOperationVersion, 1) &&
        nonempty(value.commitAttemptId)
      );
    case "timeout-attempt":
      return (
        hasExactKeys(value, [
          "kind",
          "transitionId",
          "operationId",
          "attemptId",
          "attemptKind",
          "outcomes",
          "observedAt",
          "expectedOperationVersion",
          "expectedAttemptVersion",
          "projection",
          "selectorActivationReceipt",
          "commitAttemptId",
        ]) &&
        nonempty(value.transitionId) &&
        nonempty(value.operationId) &&
        nonempty(value.attemptId) &&
        isString(value.attemptKind) &&
        ["initial", "recovery"].includes(value.attemptKind) &&
        isRef(value.outcomes, "frozen-outcomes") &&
        isInstant(value.observedAt) &&
        integer(value.expectedOperationVersion, 1) &&
        integer(value.expectedAttemptVersion, 1) &&
        isSettlementPlanProjection(
          value.projection,
          value.expectedOperationVersion,
          value.expectedAttemptVersion,
          value.attemptKind === "initial",
          true,
          value.outcomes,
          value.attemptId,
          value.observedAt,
        ) &&
        (value.selectorActivationReceipt === null ||
          isTransitionReceipt(value.selectorActivationReceipt)) &&
        nonempty(value.commitAttemptId)
      );
    case "settle-initial":
    case "settle-recovery":
      return (
        hasExactKeys(value, [
          "kind",
          "transitionId",
          "operationId",
          "attemptId",
          "outcomes",
          "settledAt",
          "expectedOperationVersion",
          "expectedAttemptVersion",
          "projection",
          "selectorActivationReceipt",
          "commitAttemptId",
        ]) &&
        nonempty(value.transitionId) &&
        nonempty(value.operationId) &&
        nonempty(value.attemptId) &&
        isRef(value.outcomes, "frozen-outcomes") &&
        isInstant(value.settledAt) &&
        integer(value.expectedOperationVersion, 1) &&
        integer(value.expectedAttemptVersion, 1) &&
        isSettlementPlanProjection(
          value.projection,
          value.expectedOperationVersion,
          value.expectedAttemptVersion,
          value.kind === "settle-initial",
          false,
          value.outcomes,
          value.attemptId,
          value.settledAt,
        ) &&
        (value.selectorActivationReceipt === null ||
          isTransitionReceipt(value.selectorActivationReceipt)) &&
        nonempty(value.commitAttemptId)
      );
    case "schedule-publication-retry":
      return (
        hasExactKeys(value, [
          "kind",
          "transitionId",
          "operationId",
          "attemptId",
          "expectedRetryRowVersion",
          "expectedOperationVersion",
          "expectedFence",
          "remainingAdditionalAttempts",
          "completedAdditionalAttempts",
          "nextRetryAt",
          "fixedDeadline",
          "reusableOutput",
          "failureObservation",
          "commitAttemptId",
        ]) &&
        nonempty(value.transitionId) &&
        nonempty(value.operationId) &&
        nonempty(value.attemptId) &&
        integer(value.expectedRetryRowVersion, 1) &&
        integer(value.expectedOperationVersion, 1) &&
        integer(value.expectedFence, 1) &&
        integer(value.remainingAdditionalAttempts) &&
        integer(value.completedAdditionalAttempts) &&
        integer(value.nextRetryAt) &&
        isInstant(value.fixedDeadline) &&
        isRef(value.reusableOutput, "producer-association") &&
        isRef(value.failureObservation, "provider-observation") &&
        nonempty(value.commitAttemptId)
      );
    default:
      return false;
  }
}

function isAdmissionWake(value: unknown): boolean {
  if (!isRecord(value) || !safeTree(value)) return false;

  if (value.provider === "aws") {
    if (!hasExactKeys(value, ["provider", "evidence", "atomicWake"])) return false;

    const evidence = value.evidence;

    return (
      isProviderHandoffEvidence(evidence) &&
      evidence.provider === "aws" &&
      value.atomicWake === null
    );
  }

  if (value.provider === "cloudflare") {
    if (!hasExactKeys(value, ["provider", "evidence", "atomicWake"])) return false;

    const evidence = value.evidence;

    return (
      isProviderHandoffEvidence(evidence) &&
      evidence.provider === "cloudflare" &&
      isWakeMembership(value.atomicWake)
    );
  }

  if (value.provider !== "vercel" || !hasExactKeys(value, ["provider", "evidence", "atomicWake"]))
    return false;

  const evidence = value.evidence;

  return (
    isProviderHandoffEvidence(evidence) &&
    evidence.provider === "vercel" &&
    value.atomicWake === null
  );
}
function isAdmissionCandidateAcceptanceEffect(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "initialization",
      "expectedInitializationClosureVersion",
      "candidateId",
      "expectedCandidateVersion",
      "expectedLastMutation",
      "mutationSequence",
      "expectedAdmissionTransitionId",
      "expectedAdmissionCommitAttemptId",
      "nextAdmissionCommitAttemptId",
      "expectedState",
      "expectedPreparation",
      "expectedInitialAlarmWake",
      "nextState",
      "nextWakeRetired",
    ]) &&
    isRef(value.initialization, "candidate-initialization") &&
    value.expectedInitializationClosureVersion === null &&
    nonempty(value.candidateId) &&
    integer(value.expectedCandidateVersion, 1) &&
    isCandidateMutationLocator(value.expectedLastMutation) &&
    integer(value.mutationSequence) &&
    nonempty(value.expectedAdmissionTransitionId) &&
    nonempty(value.expectedAdmissionCommitAttemptId) &&
    nonempty(value.nextAdmissionCommitAttemptId) &&
    value.expectedState === "admission-plan-ready" &&
    isRef(value.expectedPreparation, "admission-plan") &&
    (value.expectedInitialAlarmWake === null || isWakeMembership(value.expectedInitialAlarmWake)) &&
    value.nextState === "accepted" &&
    value.nextWakeRetired === true
  );
}

function isResolvedWakeMembership(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !isWakeMembership(value.membership) ||
    !isRecord(value.plan) ||
    value.plan.kind !== "transition" ||
    !isRecord(value.plan.plan) ||
    value.plan.plan.kind === "refresh-wake-schedule" ||
    !isAuthorityCommitPlan(value.plan) ||
    !isTransitionReceipt(value.receipt)
  )
    return false;

  if (value.kind === "terminal")
    return hasExactKeys(value, ["kind", "membership", "plan", "receipt"]);

  return (
    value.kind === "successor" &&
    hasExactKeys(value, ["kind", "membership", "plan", "receipt", "successorMembership"]) &&
    isWakeMembership(value.successorMembership)
  );
}

function isRefreshWakeSchedulePlan(value: unknown): value is RefreshWakeSchedulePlan {
  if (
    !hasExactKeys(
      value,
      [
        "kind",
        "transitionId",
        "scopeKey",
        "expectedScheduleVersion",
        "expectedScheduleRowVersion",
        "snapshotDigest",
        "expectedFence",
        "effect",
        "commitAttemptId",
      ],
      ["resolutions"],
    )
  )
    return false;

  if (
    value.kind !== "refresh-wake-schedule" ||
    !nonempty(value.transitionId) ||
    !nonempty(value.scopeKey) ||
    !integer(value.expectedScheduleVersion, 1) ||
    !integer(value.expectedScheduleRowVersion, 1) ||
    !isDigest(value.snapshotDigest) ||
    !integer(value.expectedFence, 1)
  )
    return false;

  const effect = value.effect;

  return (
    isDoAlarmEffect(effect) &&
    effect.expectedScheduleVersion === value.expectedScheduleVersion &&
    effect.add.length === 0 &&
    (value.resolutions === undefined
      ? effect.remove.length === 0
      : isDenseArray(value.resolutions) &&
        value.resolutions.length > 0 &&
        value.resolutions.every(isResolvedWakeMembership) &&
        effect.remove.length === value.resolutions.length &&
        new Set(effect.remove).size === effect.remove.length) &&
    nonempty(value.commitAttemptId)
  );
}

function isAuthorityTransitionPlan(value: unknown): value is AuthorityTransitionPlan {
  if (!isRecord(value) || !safeTree(value)) return false;

  const kind = value.kind;

  if (!nonempty(kind)) return false;

  if (kind === "elect-selected-pending" || kind === "join-selected-pending")
    return isSelectedPendingDecisionPlan(value);

  if (value.kind === "refresh-wake-schedule") return isRefreshWakeSchedulePlan(value);

  if (
    [
      "create-admission-candidate",
      "advance-admission-candidate",
      "retire-admission-candidate",
      "retire-admission-candidate-wake",
      "link-admission-preparation",
      "expire-unaccepted-candidate",
    ].includes(kind)
  )
    return isAdmissionCandidateMutationPlan(value);

  if (value.kind === "close-candidate-initialization")
    return isCloseCandidateInitializationPlan(value);

  if (
    [
      "begin-generation",
      "admit-recovery",
      "takeover",
      "revoke-operation",
      "timeout-attempt",
      "settle-initial",
      "settle-recovery",
      "schedule-publication-retry",
    ].includes(kind)
  )
    return isOperationTransitionPlan(value);

  if (value.kind === "record-shared-live-activation")
    return (
      hasExactKeys(value, [
        "kind",
        "transitionId",
        "scopeKey",
        "activatedIdentity",
        "sharedAuthorityVersion",
        "supersededActivation",
        "activationEvidence",
        "expectedRevisionRowVersion",
        "expectedFence",
        "commitAttemptId",
      ]) &&
      nonempty(value.transitionId) &&
      nonempty(value.scopeKey) &&
      nonempty(value.activatedIdentity) &&
      integer(value.sharedAuthorityVersion, 1) &&
      (value.supersededActivation === null || nonempty(value.supersededActivation)) &&
      isRef(value.activationEvidence, "shared-live-activation") &&
      (value.expectedRevisionRowVersion === null || integer(value.expectedRevisionRowVersion, 1)) &&
      (integer(value.expectedFence, 1) ||
        (value.expectedFence === 0 &&
          value.expectedRevisionRowVersion === null &&
          value.supersededActivation === null)) &&
      nonempty(value.commitAttemptId)
    );

  if (value.kind === "bind-static-revision-policy")
    return (
      hasExactKeys(value, [
        "kind",
        "transitionId",
        "scopeKey",
        "revision",
        "activationEvidence",
        "expectedAuthorityVersion",
        "expectedRevisionRowVersion",
        "expectedFence",
        "policy",
        "commitAttemptId",
      ]) &&
      nonempty(value.transitionId) &&
      nonempty(value.scopeKey) &&
      nonempty(value.revision) &&
      isRef(value.activationEvidence, "shared-live-activation") &&
      integer(value.expectedAuthorityVersion, 1) &&
      integer(value.expectedRevisionRowVersion, 1) &&
      integer(value.expectedFence, 1) &&
      isRef(value.policy, "static-revision-policy") &&
      nonempty(value.commitAttemptId)
    );

  if (value.kind === "prepare-external-step")
    return (
      hasExactKeys(value, [
        "kind",
        "stepId",
        "transitionId",
        "address",
        "exactRequest",
        "exactTargetDigest",
        "regenerationRequestAnchor",
        "fixedDeadline",
        "preparedAt",
        "expectedFence",
        "expectedRowVersion",
        "candidateCondition",
        "commitAttemptId",
      ]) &&
      nonempty(value.stepId) &&
      nonempty(value.transitionId) &&
      isExternalStepAddress(value.address) &&
      isRef(value.exactRequest, "provider-request") &&
      isDigest(value.exactTargetDigest) &&
      (value.regenerationRequestAnchor === null ||
        isRef(value.regenerationRequestAnchor, "regeneration-request-anchor")) &&
      (value.fixedDeadline === null || isInstant(value.fixedDeadline)) &&
      isInstant(value.preparedAt) &&
      integer(value.expectedFence, 1) &&
      (value.expectedRowVersion === null || integer(value.expectedRowVersion, 1)) &&
      (value.candidateCondition === null ||
        isCandidateCarrierPreparationCondition(value.candidateCondition)) &&
      nonempty(value.commitAttemptId)
    );

  if (value.kind === "external-step-state")
    return (
      hasExactKeys(value, [
        "kind",
        "transitionId",
        "stepId",
        "expectedRowVersion",
        "expectedFence",
        "nextState",
        "armedAt",
        "handoffObservedAt",
        "receipt",
        "observation",
        "commitAttemptId",
      ]) &&
      nonempty(value.transitionId) &&
      nonempty(value.stepId) &&
      integer(value.expectedRowVersion, 1) &&
      integer(value.expectedFence, 1) &&
      isString(value.nextState) &&
      ["prepared", "armed", "handoff-observed", "unknown", "observed", "excluded"].includes(
        value.nextState,
      ) &&
      (value.armedAt === null || isInstant(value.armedAt)) &&
      (value.handoffObservedAt === null || isInstant(value.handoffObservedAt)) &&
      (value.receipt === null || isRef(value.receipt, "provider-receipt")) &&
      (value.observation === null || isRef(value.observation, "provider-observation")) &&
      nonempty(value.commitAttemptId)
    );

  if (value.kind === "materialize-selector-range")
    return (
      hasExactKeys(value, ["kind", "plan", "rangeContent"]) &&
      isMaterializeSelectorPlan(value.plan) &&
      isSelectorRange(value.rangeContent)
    );

  if (value.kind === "activate-selector")
    return (
      hasExactKeys(value, [
        "kind",
        "transitionId",
        "operationId",
        "selectorSet",
        "verification",
        "expectedProgress",
        "expectedFence",
        "commitAttemptId",
      ]) &&
      nonempty(value.transitionId) &&
      nonempty(value.operationId) &&
      isRef(value.selectorSet, "selector-manifest") &&
      isSelectorVerificationCondition(value.verification) &&
      integer(value.expectedProgress) &&
      integer(value.expectedFence, 1) &&
      nonempty(value.commitAttemptId)
    );

  if (value.kind === "publish-generation") return isPublicationPlan(value);

  if (value.kind === "wake-membership")
    return (
      hasExactKeys(value, [
        "kind",
        "transitionId",
        "operationId",
        "attemptId",
        "envelope",
        "evidence",
        "expectedFence",
        "expectedOperationVersion",
        "commitAttemptId",
      ]) &&
      nonempty(value.transitionId) &&
      nonempty(value.operationId) &&
      nonempty(value.attemptId) &&
      isRef(value.envelope, "wake-envelope") &&
      isProviderHandoffEvidence(value.evidence) &&
      integer(value.expectedFence, 1) &&
      integer(value.expectedOperationVersion, 1) &&
      nonempty(value.commitAttemptId)
    );

  if (value.kind === "finish-delivery")
    return (
      hasExactKeys(value, [
        "kind",
        "transitionId",
        "deliveryId",
        "envelopeId",
        "decision",
        "terminalReceipt",
        "successorWakeEvidence",
      ]) &&
      nonempty(value.transitionId) &&
      nonempty(value.deliveryId) &&
      nonempty(value.envelopeId) &&
      isString(value.decision) &&
      ["ack-after-terminal", "ack-after-successor-wake"].includes(value.decision) &&
      (value.terminalReceipt === null ||
        isTransitionReceipt(value.terminalReceipt) ||
        isCandidateTerminalReceipt(value.terminalReceipt)) &&
      (value.successorWakeEvidence === null ||
        isProviderHandoffEvidence(value.successorWakeEvidence))
    );

  if (value.kind === "retention")
    return (
      hasExactKeys(value, [
        "kind",
        "transitionId",
        "operationId",
        "expectedOperationVersion",
        "lookupUntil",
        "commitAttemptId",
      ]) &&
      nonempty(value.transitionId) &&
      nonempty(value.operationId) &&
      integer(value.expectedOperationVersion, 1) &&
      isInstant(value.lookupUntil) &&
      nonempty(value.commitAttemptId)
    );

  return false;
}

function isMaterializeSelectorPlan(value: unknown): boolean {
  if (
    !hasExactKeys(value, [
      "transitionId",
      "operationId",
      "selectorSet",
      "manifestDigest",
      "fromSequence",
      "throughSequenceExclusive",
      "sourceCursor",
      "nextCursor",
      "range",
      "rangeDigest",
      "expectedProgress",
      "expectedProgressRowVersion",
      "expectedCoverageDigest",
      "nextProgress",
      "nextCoverageDigest",
      "expectedFence",
      "physicalAttemptSequence",
      "supersedesCommitAttemptId",
      "supersededExclusion",
      "commitAttemptId",
    ]) ||
    !nonempty(value.transitionId) ||
    !nonempty(value.operationId) ||
    !isRef(value.selectorSet, "selector-manifest") ||
    !isDigest(value.manifestDigest) ||
    !integer(value.fromSequence, 1) ||
    !integer(value.throughSequenceExclusive, 1) ||
    value.throughSequenceExclusive <= value.fromSequence ||
    !(value.sourceCursor === null || isString(value.sourceCursor)) ||
    !(value.nextCursor === null || isString(value.nextCursor)) ||
    !isRef(value.range, "selector-range") ||
    !isDigest(value.rangeDigest) ||
    !integer(value.expectedProgress) ||
    !integer(value.expectedProgressRowVersion, 1) ||
    !isDigest(value.expectedCoverageDigest) ||
    !integer(value.nextProgress) ||
    value.nextProgress !== value.expectedProgress + 1 ||
    !isDigest(value.nextCoverageDigest) ||
    !integer(value.expectedFence, 1) ||
    !integer(value.physicalAttemptSequence, 1) ||
    !(value.supersedesCommitAttemptId === null || nonempty(value.supersedesCommitAttemptId))
  )
    return false;

  const supersededExclusion = value.supersededExclusion;

  return (
    (supersededExclusion === null || isCommitExclusionReceipt(supersededExclusion)) &&
    (value.physicalAttemptSequence === 1
      ? value.supersedesCommitAttemptId === null && supersededExclusion === null
      : value.supersedesCommitAttemptId !== null &&
        supersededExclusion !== null &&
        supersededExclusion.commitAttemptId === value.supersedesCommitAttemptId &&
        supersededExclusion.transitionId === value.transitionId &&
        supersededExclusion.operationId === value.operationId &&
        supersededExclusion.status === "excluded" &&
        supersededExclusion.resultingFence <= value.expectedFence &&
        supersededExclusion.commitAttemptId !== value.commitAttemptId) &&
    nonempty(value.commitAttemptId)
  );
}

function isSelectorVerificationCondition(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "verificationId",
      "operationId",
      "selectorSetId",
      "manifestDigest",
      "expectedCount",
      "observedCount",
      "nextSequence",
      "coverageDigest",
      "indexDigest",
      "progressVersion",
      "fence",
      "rowVersion",
    ]) &&
    nonempty(value.verificationId) &&
    nonempty(value.operationId) &&
    nonempty(value.selectorSetId) &&
    isDigest(value.manifestDigest) &&
    integer(value.expectedCount) &&
    value.observedCount === value.expectedCount &&
    integer(value.nextSequence) &&
    value.nextSequence === value.expectedCount + 1 &&
    isDigest(value.coverageDigest) &&
    isDigest(value.indexDigest) &&
    value.indexDigest === value.coverageDigest &&
    integer(value.progressVersion) &&
    integer(value.fence, 1) &&
    integer(value.rowVersion, 1)
  );
}

function isSealedProducerOutputs(value: unknown): boolean {
  return (
    hasExactKeys(value, ["association", "finalizedTags", "artifactSet", "expectedStart"]) &&
    isRef(value.association, "producer-association") &&
    isBoundTags(value.finalizedTags) &&
    isCompleteArtifactSet(value.artifactSet) &&
    isGenerationStart(value.expectedStart)
  );
}

function isPublicationReadBasis(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "publicationRevision",
      "revisionAuthorityVersion",
      "expectedFence",
      "variantId",
      "generationStart",
      "candidateAssociation",
      "candidateFinalizedTags",
      "candidateArtifactSet",
      "expectedVariantGenerationVersion",
      "expectedPointerRowVersion",
      "matchedIntentRows",
      "matchedSelectorRows",
      "candidateReadDigest",
    ]) &&
    nonempty(value.publicationRevision) &&
    integer(value.revisionAuthorityVersion, 1) &&
    integer(value.expectedFence, 1) &&
    nonempty(value.variantId) &&
    isRef(value.generationStart, "generation-start") &&
    isRef(value.candidateAssociation, "producer-association") &&
    isBoundTags(value.candidateFinalizedTags) &&
    isCompleteArtifactSet(value.candidateArtifactSet) &&
    integer(value.expectedVariantGenerationVersion, 1) &&
    (value.expectedPointerRowVersion === null || integer(value.expectedPointerRowVersion, 1)) &&
    isDenseArray(value.matchedIntentRows) &&
    value.matchedIntentRows.every(isEffectiveIntentRow) &&
    isDenseArray(value.matchedSelectorRows) &&
    value.matchedSelectorRows.every(isSelectorIndexRow) &&
    isDigest(value.candidateReadDigest)
  );
}

function isEffectiveIntentRow(value: unknown): value is EffectiveIntentRow {
  return (
    isRecord(value) &&
    safeTree(value) &&
    hasExactKeys(value, [
      "operationId",
      "operationKind",
      "freshness",
      "requiredPurge",
      "manifest",
      "acceptedAt",
      "effectiveAt",
      "cutoffFence",
      "indexState",
      "rowVersion",
    ]) &&
    nonempty(value.operationId) &&
    ["invalidate", "regenerate"].includes(String(value.operationKind)) &&
    isFreshness(value.freshness) &&
    ["required", "not-required"].includes(String(value.requiredPurge)) &&
    isRef(value.manifest, "selector-manifest") &&
    isInstant(value.acceptedAt) &&
    isInstant(value.effectiveAt) &&
    integer(value.cutoffFence, 1) &&
    ["pending", "active"].includes(String(value.indexState)) &&
    integer(value.rowVersion, 1)
  );
}

function isPublicationPlan(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "kind",
      "transitionId",
      "scopeKey",
      "operationId",
      "generationStart",
      "outputs",
      "readBasis",
      "expectedVariantVersion",
      "expectedRetryStateVersion",
      "attemptIndex",
      "fixedOverallDeadline",
      "commitAttemptId",
    ]) &&
    value.kind === "publish-generation" &&
    nonempty(value.transitionId) &&
    nonempty(value.scopeKey) &&
    nonempty(value.operationId) &&
    isGenerationStart(value.generationStart) &&
    isSealedProducerOutputs(value.outputs) &&
    isPublicationReadBasis(value.readBasis) &&
    integer(value.expectedVariantVersion, 1) &&
    (value.expectedRetryStateVersion === null || integer(value.expectedRetryStateVersion, 1)) &&
    integer(value.attemptIndex) &&
    (value.fixedOverallDeadline === null || isInstant(value.fixedOverallDeadline)) &&
    nonempty(value.commitAttemptId)
  );
}

function isCandidateTerminalReceipt(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "initialization",
      "closure",
      "expiryMutation",
      "wakeRetirement",
      "terminalCandidate",
    ]) &&
    isRef(value.initialization, "candidate-initialization") &&
    isInitializationClosureReceipt(value.closure) &&
    value.closure.row.disposition === "candidate-expired" &&
    isCandidateMutationReceipt(value.expiryMutation) &&
    (value.wakeRetirement === null || isCandidateMutationReceipt(value.wakeRetirement)) &&
    isCandidateHistoryLink(value.terminalCandidate)
  );
}

function transitionPlanIdentityMatches(
  plan: AuthorityTransitionPlan,
  transitionId: string,
  commitAttemptId: string,
): boolean {
  if (plan.kind === "materialize-selector-range")
    return plan.plan.transitionId === transitionId && plan.plan.commitAttemptId === commitAttemptId;

  if (plan.kind === "finish-delivery") return plan.transitionId === transitionId;

  return plan.transitionId === transitionId && plan.commitAttemptId === commitAttemptId;
}

function isAuthorityCommitPlan(value: unknown): value is AuthorityCommitPlan {
  if (!isRecord(value) || !safeTree(value)) return false;

  const common = [
    "kind",
    "scopeKey",
    "commitAttemptId",
    "transitionId",
    "expectedConditionsDigest",
    "plan",
    "exclusion",
    "doAlarmEffect",
  ];

  if (!hasExactKeys(value, common)) return false;

  if (
    !nonempty(value.scopeKey) ||
    !nonempty(value.commitAttemptId) ||
    !nonempty(value.transitionId) ||
    !isDigest(value.expectedConditionsDigest)
  )
    return false;

  const exclusion = value.exclusion;

  if (!isCommitExclusionPlan(exclusion)) return false;
  if (value.doAlarmEffect !== null && !isDoAlarmEffect(value.doAlarmEffect)) return false;

  if (value.kind === "admission") {
    const plan = value.plan;

    if (
      !isAdmissionCommitPlan(plan) ||
      plan.commitAttemptId !== value.commitAttemptId ||
      plan.transitionId !== value.transitionId
    )
      return false;

    if (plan.replacement === null) return exclusion.keyExpiry === null;

    return (
      exclusion.keyExpiry !== null &&
      isFullExpiryKeyEffect(exclusion.keyExpiry) &&
      isFullExpiryCondition(exclusion.keyExpiry.condition) &&
      sameData(exclusion.keyExpiry.condition, plan.replacement)
    );
  }

  if (value.kind !== "transition" || exclusion.keyExpiry !== null) return false;

  const plan = value.plan;

  if (
    isRecord(plan) &&
    plan.kind === "bind-static-revision-policy" &&
    (value.doAlarmEffect !== null || plan.scopeKey !== value.scopeKey)
  )
    return false;

  if (
    isRecord(plan) &&
    (plan.kind === "elect-selected-pending" || plan.kind === "join-selected-pending")
  ) {
    if (
      value.doAlarmEffect !== null ||
      !isRecord(plan.conditions) ||
      !isRecord(plan.conditions.address) ||
      plan.conditions.address.scopeKey !== value.scopeKey
    )
      return false;
  }

  return (
    isAuthorityTransitionPlan(plan) &&
    transitionPlanIdentityMatches(plan, value.transitionId, value.commitAttemptId) &&
    (plan.kind !== "refresh-wake-schedule" ||
      (value.doAlarmEffect !== null && sameData(value.doAlarmEffect, plan.effect)))
  );
}

function isCommitExclusionPlan(value: unknown): value is CommitExclusionPlan {
  return (
    hasExactKeys(value, ["reason", "keyExpiry"]) &&
    value.reason === "conditional-resolution" &&
    (value.keyExpiry === null || isFullExpiryKeyEffect(value.keyExpiry))
  );
}

function sameData(left: unknown, right: unknown): boolean {
  try {
    return JSON.stringify(toWire(left)) === JSON.stringify(toWire(right));
  } catch {
    return false;
  }
}

function isFullExpiryKeyEffect(value: unknown): boolean {
  return (
    hasExactKeys(value, ["condition", "nextKeyEpoch", "nextFence"]) &&
    isFullExpiryCondition(value.condition) &&
    nonempty(value.nextKeyEpoch) &&
    integer(value.nextFence, 1)
  );
}

function isDoAlarmEffect(value: unknown): value is DoAlarmApplyEffect {
  return (
    hasExactKeys(value, ["expectedScheduleVersion", "add", "remove", "nextAlarmAt"]) &&
    integer(value.expectedScheduleVersion, 1) &&
    isDenseArray(value.add) &&
    value.add.every(isWakeMembership) &&
    isDenseArray(value.remove) &&
    value.remove.every(nonempty) &&
    (value.nextAlarmAt === null || integer(value.nextAlarmAt))
  );
}

function isCapturedPurgeGeneration(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "variantId",
      "pointerRowVersion",
      "generationId",
      "generationOrdinal",
      "variantVersion",
      "generationStart",
      "finalizedTags",
      "rawTagFacts",
      "artifacts",
      "matchingSelectorDigests",
    ]) &&
    nonempty(value.variantId) &&
    integer(value.pointerRowVersion, 1) &&
    nonempty(value.generationId) &&
    integer(value.generationOrdinal, 1) &&
    integer(value.variantVersion, 1) &&
    isRef(value.generationStart, "generation-start") &&
    isBoundTags(value.finalizedTags) &&
    isRef(value.rawTagFacts, "raw-finalized-tags") &&
    isCompleteArtifactSet(value.artifacts) &&
    isDenseArray(value.matchingSelectorDigests) &&
    value.matchingSelectorDigests.length > 0 &&
    value.matchingSelectorDigests.every(isDigest) &&
    new Set(value.matchingSelectorDigests).size === value.matchingSelectorDigests.length
  );
}

function isInvalidationPurgeCapture(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "scopeKey",
      "publicationRevision",
      "revisionAuthorityVersion",
      "scopeFence",
      "candidateId",
      "expectedCandidateVersion",
      "linkedPreparation",
      "selectorManifest",
      "manifestDigest",
      "scannedPointerCount",
      "completedPageCount",
      "enumerationDigest",
      "generations",
      "captureDigest",
    ]) &&
    nonempty(value.scopeKey) &&
    nonempty(value.publicationRevision) &&
    integer(value.revisionAuthorityVersion, 1) &&
    integer(value.scopeFence, 1) &&
    nonempty(value.candidateId) &&
    integer(value.expectedCandidateVersion, 1) &&
    isRef(value.linkedPreparation, "admission-plan") &&
    isRef(value.selectorManifest, "selector-manifest") &&
    isDigest(value.manifestDigest) &&
    integer(value.scannedPointerCount) &&
    integer(value.completedPageCount, 1) &&
    isDigest(value.enumerationDigest) &&
    isDenseArray(value.generations) &&
    value.generations.every(isCapturedPurgeGeneration) &&
    isDigest(value.captureDigest)
  );
}
function isAdmissionCommitPlan(value: unknown): value is AdmissionCommitPlan {
  return (
    hasExactKeys(
      value,
      [
        "candidateId",
        "candidateEffect",
        "operationId",
        "initialAttemptId",
        "initialNextRecoverySequence",
        "transitionId",
        "key",
        "publicationRevision",
        "revisionAuthorityVersion",
        "canonicalIntent",
        "selectorManifest",
        "invalidationPurgeCapture",
        "admissionPreparation",
        "regenerationRequestAnchor",
        "regenerationFixedDeadline",
        "initialRetryState",
        "wake",
        "acceptedClockObservation",
        "acceptedClockBinding",
        "expectedFence",
        "expectedRevisionRowVersion",
        "expectedKeyEpoch",
        "nextKeyEpoch",
        "expectedKeyRowVersion",
        "replacementOf",
        "replacement",
        "supersedesCommitAttemptId",
        "commitAttemptId",
      ],
      ["selectedPending", "selectedReservation"],
    ) &&
    nonempty(value.candidateId) &&
    isAdmissionCandidateAcceptanceEffect(value.candidateEffect) &&
    nonempty(value.operationId) &&
    nonempty(value.initialAttemptId) &&
    value.initialNextRecoverySequence === 1 &&
    nonempty(value.transitionId) &&
    isKeyAddress(value.key) &&
    nonempty(value.publicationRevision) &&
    integer(value.revisionAuthorityVersion, 1) &&
    isRef(value.canonicalIntent, "canonical-intent") &&
    isRef(value.selectorManifest, "selector-manifest") &&
    (value.invalidationPurgeCapture === null ||
      isInvalidationPurgeCapture(value.invalidationPurgeCapture)) &&
    isRef(value.admissionPreparation, "admission-plan") &&
    (value.regenerationRequestAnchor === null ||
      isRef(value.regenerationRequestAnchor, "regeneration-request-anchor")) &&
    (value.regenerationFixedDeadline === null || isInstant(value.regenerationFixedDeadline)) &&
    (value.initialRetryState === null || isRegenerationRetryState(value.initialRetryState)) &&
    isAdmissionWake(value.wake) &&
    isClockObservation(value.acceptedClockObservation) &&
    isAcceptedClockBinding(value.acceptedClockBinding) &&
    integer(value.expectedFence, 1) &&
    integer(value.expectedRevisionRowVersion, 1) &&
    (value.expectedKeyEpoch === null || nonempty(value.expectedKeyEpoch)) &&
    nonempty(value.nextKeyEpoch) &&
    (value.expectedKeyRowVersion === null || integer(value.expectedKeyRowVersion, 1)) &&
    (value.replacementOf === null || nonempty(value.replacementOf)) &&
    (value.replacement === null || isFullExpiryCondition(value.replacement)) &&
    (value.supersedesCommitAttemptId === null || nonempty(value.supersedesCommitAttemptId)) &&
    nonempty(value.commitAttemptId) &&
    ((!("selectedPending" in value) && !("selectedReservation" in value)) ||
      ("selectedPending" in value &&
        "selectedReservation" in value &&
        isSelectedPendingCondition(value.selectedPending) &&
        isRecord(value.selectedPending) &&
        isSelectedReservationCondition(value.selectedReservation) &&
        isRecord(value.selectedReservation) &&
        sameData(value.selectedPending.binding, value.selectedReservation.binding) &&
        sameData(value.key, value.selectedReservation.key) &&
        value.expectedKeyEpoch === value.selectedReservation.expectedReservationEpoch &&
        value.nextKeyEpoch === value.selectedReservation.expectedReservationEpoch &&
        value.expectedKeyRowVersion === value.selectedReservation.expectedReservationVersion &&
        value.regenerationRequestAnchor !== null &&
        value.regenerationFixedDeadline !== null))
  );
}

function isRegenerationRetryState(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "scopeKey",
      "operationId",
      "configuredAdditionalAttempts",
      "remainingAdditionalAttempts",
      "nextAttemptIndex",
      "nextRetryAt",
      "originalDeadline",
      "reusableOutput",
      "rowVersion",
    ]) &&
    nonempty(value.scopeKey) &&
    nonempty(value.operationId) &&
    integer(value.configuredAdditionalAttempts) &&
    integer(value.remainingAdditionalAttempts) &&
    value.remainingAdditionalAttempts <= value.configuredAdditionalAttempts &&
    integer(value.nextAttemptIndex) &&
    value.remainingAdditionalAttempts + value.nextAttemptIndex ===
      value.configuredAdditionalAttempts &&
    (value.nextRetryAt === null || integer(value.nextRetryAt)) &&
    isInstant(value.originalDeadline) &&
    (value.reusableOutput === null || isRef(value.reusableOutput, "producer-association")) &&
    integer(value.rowVersion, 1)
  );
}

function isClockObservation(value: unknown): boolean {
  return (
    hasExactKeys(value, ["observedAt", "clockId"]) &&
    integer(value.observedAt) &&
    value.clockId === "trusted-local-policy-clock"
  );
}

function isAcceptedClockBinding(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "operationId",
      "attemptId",
      "acceptedAt",
      "fixedDeadline",
      "initialRetentionEndsAt",
      "recoveryAdmissionEndsAt",
      "latestLookupGraceMs",
      "resolvedBudgetMs",
      "invalidationBudgets",
      "source",
    ]) &&
    nonempty(value.operationId) &&
    nonempty(value.attemptId) &&
    isInstant(value.acceptedAt) &&
    isInstant(value.fixedDeadline) &&
    isInstant(value.initialRetentionEndsAt) &&
    isInstant(value.recoveryAdmissionEndsAt) &&
    integer(value.latestLookupGraceMs) &&
    integer(value.resolvedBudgetMs, 1) &&
    isInvalidationBudgets(value.invalidationBudgets) &&
    isString(value.source) &&
    ["initial-admission", "recovery-admission"].includes(value.source)
  );
}

function isPayloadContent(
  kind: PayloadKind,
  value: unknown,
): value is PayloadContentMap[typeof kind] {
  if (!safeTree(value)) return false;

  switch (kind) {
    case "canonical-intent":
      return isCanonicalIntent(value);
    case "idempotency-key":
    case "document-body":
    case "navigation-body":
      return value instanceof Uint8Array;
    case "static-selected-row":
      return isStaticSelectedRowPayloadV1(value);
    case "static-revision-policy":
      return isStaticRevisionPolicy(value);
    case "selected-compatibility":
      return isSelectedCompatibility(value);
    case "selected-election-proposal":
      return isSelectedElectionProposal(value);
    case "selector-entry":
      return isSemanticSelector(value);
    case "selector-manifest":
      return isSelectorManifest(value);
    case "admission-candidate":
      return isCandidateEnvelope(value);
    case "queue-delivery-envelope":
      return isQueueEnvelope(value);
    case "admission-plan":
      return isAdmissionPreparation(value);
    case "regeneration-request-anchor":
      return isRegenerationAnchor(value);
    case "candidate-initialization":
      return isCandidateInitialization(value);
    case "wake-envelope":
      return isWakeEnvelope(value);
    case "generation-start":
      return isGenerationStart(value);
    case "producer-metadata":
      return isProducerMetadata(value);
    case "raw-finalized-tags":
      return isFinalizedTagFacts(value);
    case "producer-association":
      return isProducerAssociation(value);
    case "provider-request":
      return isProviderActionRequest(value);
    case "provider-receipt":
      return isProviderReceipt(value);
    case "provider-observation":
      return isProviderObservation(value);
    case "frozen-outcomes":
      return isFrozenOutcomeSet(value);
    case "selector-range":
      return isSelectorRange(value);
    case "shared-live-activation":
      return isSharedLiveActivation(value);
    case "authority-commit-plan":
      return isAuthorityCommitPlan(value);
  }
}

function isOperationPhase(value: unknown): value is OperationPhase {
  return (
    isString(value) &&
    [
      "candidate",
      "accepted-initial",
      "initial-working",
      "recovery-working",
      "waiting-external",
      "waiting-wake",
      "index-pending",
      "initial-settled",
      "terminal",
      "revoked",
      "timed-out",
    ].includes(value)
  );
}

function isScopeFenceRow(value: unknown): value is ScopeFenceRow {
  return (
    hasExactKeys(value, ["scopeKey", "fence", "rowVersion"]) &&
    safeTree(value) &&
    nonempty(value.scopeKey) &&
    integer(value.fence, 1) &&
    integer(value.rowVersion, 1)
  );
}

function isPublicationRevisionRow(value: unknown): value is PublicationRevisionRow {
  return (
    hasExactKeys(
      value,
      ["scopeKey", "currentRevision", "authorityVersion", "activationEvidence", "rowVersion"],
      ["staticPolicy"],
    ) &&
    safeTree(value) &&
    nonempty(value.scopeKey) &&
    nonempty(value.currentRevision) &&
    integer(value.authorityVersion, 1) &&
    isRef(value.activationEvidence, "shared-live-activation") &&
    integer(value.rowVersion, 1) &&
    (!Object.hasOwn(value, "staticPolicy") || isStaticRevisionPolicyBinding(value.staticPolicy))
  );
}

function isStaticRevisionPolicyBinding(value: unknown): boolean {
  return (
    hasExactKeys(value, ["version", "policy", "commitAttemptId"]) &&
    value.version === 1 &&
    isRef(value.policy, "static-revision-policy") &&
    nonempty(value.commitAttemptId)
  );
}

function isSupersededRevisionRow(value: unknown): value is SupersededRevisionRow {
  return (
    hasExactKeys(
      value,
      [
        "scopeKey",
        "revision",
        "supersededBy",
        "authorityVersion",
        "activationEvidence",
        "rowVersion",
      ],
      ["staticPolicy"],
    ) &&
    safeTree(value) &&
    nonempty(value.scopeKey) &&
    nonempty(value.revision) &&
    nonempty(value.supersededBy) &&
    integer(value.authorityVersion, 1) &&
    isRef(value.activationEvidence, "shared-live-activation") &&
    integer(value.rowVersion, 1) &&
    (!Object.hasOwn(value, "staticPolicy") || isStaticRevisionPolicyBinding(value.staticPolicy))
  );
}

function isKeyAssociationRow(value: unknown): value is KeyAssociationRow {
  if (
    !hasExactKeys(value, [
      "key",
      "keyEpoch",
      "canonicalIntentDigest",
      "operationId",
      "phase",
      "acceptedClockBinding",
      "initialSettlement",
      "latestOutcome",
      "lookupUntil",
      "rowVersion",
    ]) ||
    !safeTree(value)
  )
    return false;

  const key = value.key;
  const acceptedClockBinding = value.acceptedClockBinding;

  return (
    isKeyAddress(key) &&
    nonempty(value.keyEpoch) &&
    isDigest(value.canonicalIntentDigest) &&
    nonempty(value.operationId) &&
    isOperationPhase(value.phase) &&
    (acceptedClockBinding === null ||
      (isRecord(acceptedClockBinding) &&
        isAcceptedClockBindingRef(acceptedClockBinding) &&
        acceptedClockBinding.operationId === value.operationId)) &&
    (value.initialSettlement === null || isRef(value.initialSettlement, "frozen-outcomes")) &&
    (value.latestOutcome === null || isLatestOutcomeProjection(value.latestOutcome)) &&
    (value.lookupUntil === null || isInstant(value.lookupUntil)) &&
    integer(value.rowVersion, 1)
  );
}

function isOperationRow(value: unknown): value is OperationRow {
  if (
    !hasExactKeys(value, [
      "scopeKey",
      "operationId",
      "key",
      "regenerationRequestAnchor",
      "canonicalIntent",
      "selectorManifest",
      "operationKind",
      "freshness",
      "requiredPurge",
      "invalidationPurgePlan",
      "acceptedClockBinding",
      "phase",
      "initialAttemptId",
      "activeRecoveryAttempt",
      "nextRecoverySequence",
      "initialSettlement",
      "latestOutcome",
      "rowVersion",
    ]) ||
    !safeTree(value)
  )
    return false;

  const scopeKey = value.scopeKey;
  const operationId = value.operationId;
  const key = value.key;
  const initialAttemptId = value.initialAttemptId;
  const acceptedClockBinding = value.acceptedClockBinding;

  return (
    nonempty(scopeKey) &&
    nonempty(operationId) &&
    isKeyAddress(key) &&
    key.scopeKey === scopeKey &&
    (value.regenerationRequestAnchor === null ||
      isRef(value.regenerationRequestAnchor, "regeneration-request-anchor")) &&
    isRef(value.canonicalIntent, "canonical-intent") &&
    isRef(value.selectorManifest, "selector-manifest") &&
    (value.operationKind === "invalidate" || value.operationKind === "regenerate") &&
    isFreshness(value.freshness) &&
    (value.requiredPurge === "required" || value.requiredPurge === "not-required") &&
    isRecord(acceptedClockBinding) &&
    isAcceptedClockBindingRef(acceptedClockBinding) &&
    acceptedClockBinding.operationId === operationId &&
    nonempty(initialAttemptId) &&
    acceptedClockBinding.attemptId === initialAttemptId &&
    isOperationPhase(value.phase) &&
    (value.activeRecoveryAttempt === null || nonempty(value.activeRecoveryAttempt)) &&
    integer(value.nextRecoverySequence) &&
    (value.initialSettlement === null || isRef(value.initialSettlement, "frozen-outcomes")) &&
    (value.latestOutcome === null || isLatestOutcomeProjection(value.latestOutcome)) &&
    (value.invalidationPurgePlan === null ||
      isRef(value.invalidationPurgePlan, "authority-commit-plan")) &&
    integer(value.rowVersion, 1)
  );
}

function isAttemptRow(value: unknown): value is AttemptRow {
  if (
    !hasExactKeys(value, [
      "operationId",
      "attemptId",
      "kind",
      "clock",
      "phase",
      "ownerEpoch",
      "progressVersion",
      "rowVersion",
    ]) ||
    !safeTree(value)
  )
    return false;

  const operationId = value.operationId;
  const attemptId = value.attemptId;
  const clock = value.clock;

  return (
    nonempty(operationId) &&
    nonempty(attemptId) &&
    (value.kind === "initial" || value.kind === "recovery") &&
    isRecord(clock) &&
    isAcceptedClockBindingRef(clock) &&
    clock.operationId === operationId &&
    clock.attemptId === attemptId &&
    isOperationPhase(value.phase) &&
    integer(value.ownerEpoch, 1) &&
    integer(value.progressVersion) &&
    integer(value.rowVersion, 1)
  );
}

function isRegenerationRetryStateRow(value: unknown): value is RegenerationRetryStateRow {
  return safeTree(value) && isRegenerationRetryState(value);
}

function isCandidateInitializationClosureRow(
  value: unknown,
): value is CandidateInitializationClosureRow {
  if (
    !hasExactKeys(value, [
      "initialization",
      "candidateId",
      "key",
      "expiry",
      "disposition",
      "candidateHistory",
      "terminalCommitAttemptId",
      "rowVersion",
    ]) ||
    !safeTree(value)
  )
    return false;

  return (
    isRef(value.initialization, "candidate-initialization") &&
    nonempty(value.candidateId) &&
    isKeyAddress(value.key) &&
    isCandidateExpiryEvidence(value.expiry) &&
    (value.disposition === "not-created" || value.disposition === "candidate-expired") &&
    (value.candidateHistory === null || isCandidateHistoryLink(value.candidateHistory)) &&
    nonempty(value.terminalCommitAttemptId) &&
    integer(value.rowVersion, 1)
  );
}

function isVariantGenerationRow(value: unknown): value is VariantGenerationRow {
  return (
    isRecord(value) &&
    safeTree(value) &&
    hasExactKeys(value, [
      "scopeKey",
      "variantId",
      "pageId",
      "currentGenerationId",
      "currentGenerationOrdinal",
      "currentPassId",
      "currentAttemptId",
      "currentGenerationStart",
      "scopeFenceAtStart",
      "rowVersion",
    ]) &&
    nonempty(value.scopeKey) &&
    nonempty(value.variantId) &&
    nonempty(value.pageId) &&
    nonempty(value.currentGenerationId) &&
    integer(value.currentGenerationOrdinal, 1) &&
    nonempty(value.currentPassId) &&
    nonempty(value.currentAttemptId) &&
    isRef(value.currentGenerationStart, "generation-start") &&
    integer(value.scopeFenceAtStart, 1) &&
    integer(value.rowVersion, 1)
  );
}

function isVariantPointerRow(value: unknown): value is VariantPointerRow {
  return (
    isRecord(value) &&
    safeTree(value) &&
    hasExactKeys(value, [
      "scopeKey",
      "variantId",
      "pageId",
      "generationId",
      "generationStart",
      "generationOrdinal",
      "variantVersion",
      "finalizedTags",
      "artifacts",
      "rowVersion",
    ]) &&
    nonempty(value.scopeKey) &&
    nonempty(value.variantId) &&
    nonempty(value.pageId) &&
    nonempty(value.generationId) &&
    isRef(value.generationStart, "generation-start") &&
    integer(value.generationOrdinal, 1) &&
    integer(value.variantVersion, 1) &&
    isBoundTags(value.finalizedTags) &&
    isCompleteArtifactSet(value.artifacts) &&
    integer(value.rowVersion, 1)
  );
}

function isExternalStepRow(value: unknown): value is ExternalStepRow {
  return (
    isRecord(value) &&
    safeTree(value) &&
    hasExactKeys(value, [
      "stepId",
      "address",
      "exactRequest",
      "exactTargetDigest",
      "fixedDeadline",
      "state",
      "preparation",
      "preparedAt",
      "armedAt",
      "handoffObservedAt",
      "receipt",
      "observation",
      "rowVersion",
    ]) &&
    nonempty(value.stepId) &&
    isExternalStepAddress(value.address) &&
    isRef(value.exactRequest, "provider-request") &&
    isDigest(value.exactTargetDigest) &&
    (value.fixedDeadline === null || isInstant(value.fixedDeadline)) &&
    isString(value.state) &&
    ["prepared", "armed", "handoff-observed", "unknown", "observed", "excluded"].includes(
      value.state,
    ) &&
    isExternalStepPreparationLocator(value.preparation) &&
    isInstant(value.preparedAt) &&
    (value.armedAt === null || isInstant(value.armedAt)) &&
    (value.handoffObservedAt === null || isInstant(value.handoffObservedAt)) &&
    (value.receipt === null || isRef(value.receipt, "provider-receipt")) &&
    (value.observation === null || isRef(value.observation, "provider-observation")) &&
    integer(value.rowVersion, 1)
  );
}

function isWakeScheduleRow(value: unknown): value is WakeScheduleRow {
  return (
    isRecord(value) &&
    safeTree(value) &&
    hasExactKeys(value, ["scopeKey", "earliestDueAt", "scheduleVersion", "rowVersion"]) &&
    nonempty(value.scopeKey) &&
    (value.earliestDueAt === null || integer(value.earliestDueAt)) &&
    integer(value.scheduleVersion) &&
    integer(value.rowVersion)
  );
}

function isCloudflareDeploymentObservation(
  value: unknown,
): value is CloudflareDeploymentObservation {
  return (
    hasExactKeys(value, [
      "scopeKey",
      "expectedFence",
      "previousRevision",
      "activatedIdentity",
      "versionId",
      "versionIds",
      "sourceEvidenceDigest",
    ]) &&
    safeTree(value) &&
    nonempty(value.scopeKey) &&
    integer(value.expectedFence) &&
    (value.previousRevision === null || isPublicationRevisionRow(value.previousRevision)) &&
    nonempty(value.activatedIdentity) &&
    nonempty(value.versionId) &&
    isCloudflareVersionMembership(value.versionIds, value.versionId) &&
    isDigest(value.sourceEvidenceDigest)
  );
}

function isAuthorityRow(value: unknown): value is AuthorityRow {
  return (
    isScopeFenceRow(value) ||
    isSelectedPendingRow(value) ||
    isSelectedPreCandidateClosureRow(value) ||
    isSelectedKeyAssociationRow(value) ||
    isPublicationRevisionRow(value) ||
    isSupersededRevisionRow(value) ||
    isKeyAssociationRow(value) ||
    isOperationRow(value) ||
    isAttemptRow(value) ||
    isRegenerationRetryStateRow(value) ||
    isEffectiveIntentRow(value) ||
    isSelectorIndexRow(value) ||
    isSelectorMaterializationProgressRow(value) ||
    isAppliedSelectorRangeAssociationRow(value) ||
    isWakeScheduleRow(value) ||
    isVariantGenerationRow(value) ||
    isVariantPointerRow(value) ||
    isExternalStepRow(value) ||
    isCommitAttemptRow(value) ||
    isAdmissionCandidateRow(value) ||
    isCandidateInitializationClosureRow(value) ||
    isWakeMembership(value)
  );
}

function isAuthorityReadProviderResult(value: unknown): value is AuthorityReadProviderResult {
  if (!hasExactKeys(value, ["result"]) || !isRecord(value.result) || !safeTree(value)) return false;
  const result = value.result;

  if (result.kind === "unavailable") return hasExactKeys(result, ["kind"]);
  if (!hasExactKeys(result, ["kind", "page"]) || !isRecord(result.page)) return false;
  const page = result.page;

  if (result.kind === "page") {
    return (
      hasExactKeys(
        page,
        ["rows", "nextCursor", "fence", "consistency"],
        ["cloudflareDeploymentObservation"],
      ) &&
      isDenseArray(page.rows) &&
      page.rows.every(isAuthorityRow) &&
      (page.nextCursor === null || isString(page.nextCursor)) &&
      integer(page.fence) &&
      page.consistency === "single-region-strong" &&
      (!("cloudflareDeploymentObservation" in page) ||
        isCloudflareDeploymentObservation(page.cloudflareDeploymentObservation))
    );
  }

  if (result.kind === "wake-membership-page") {
    return (
      hasExactKeys(page, [
        "requestCursor",
        "rows",
        "nextCursor",
        "scheduleVersion",
        "fence",
        "consistency",
      ]) &&
      (page.requestCursor === null || isString(page.requestCursor)) &&
      isDenseArray(page.rows) &&
      page.rows.every(isWakeMembership) &&
      (page.nextCursor === null || isString(page.nextCursor)) &&
      integer(page.scheduleVersion) &&
      integer(page.fence) &&
      page.consistency === "single-region-strong"
    );
  }

  return false;
}

async function decodeAuthorityReadProviderResult(
  value: unknown,
  plan: StrongAuthorityReadPlan,
): Promise<AuthorityReadProviderResult | null> {
  if (!isAuthorityReadProviderResult(value)) return null;
  let snapshot: AuthorityReadProviderResult;

  try {
    snapshot = structuredClone(value);
  } catch {
    return null;
  }

  if (!isAuthorityReadProviderResult(snapshot) || !sameData(value, snapshot)) return null;
  const result = snapshot.result;

  if (result.kind === "unavailable") return snapshot;

  if (
    !hasExactKeys(plan, ["query", "cursor", "limit", "consistentRead"]) ||
    !isRecord(plan.query) ||
    !safeTree(plan)
  )
    return null;

  let stablePlan: StrongAuthorityReadPlan;

  try {
    stablePlan = structuredClone(plan);
  } catch {
    return null;
  }

  if (
    !sameData(plan, stablePlan) ||
    stablePlan.consistentRead !== true ||
    !integer(stablePlan.limit, 1) ||
    !(stablePlan.cursor === null || nonempty(stablePlan.cursor))
  )
    return null;

  plan = stablePlan;
  const query = plan.query;

  if ((query.kind === "key" || query.kind === "candidate-by-key") && !isRecord(query.key))
    return null;

  if (query.kind === "selected-pending" && !isSelectedPendingAddress(query.address)) return null;
  if (query.kind === "selector" && !isSemanticSelector(query.selector)) return null;
  const nextCursor = result.page.nextCursor;

  if (nextCursor !== null && (!nonempty(nextCursor) || nextCursor === plan.cursor)) return null;

  if (result.kind === "wake-membership-page") {
    if (
      query.kind !== "wake-memberships" ||
      query.cursor !== plan.cursor ||
      result.page.requestCursor !== plan.cursor ||
      result.page.rows.length > plan.limit ||
      result.page.rows.some(
        (row, index, rows) =>
          row.dueAt >= query.dueBefore || (index > 0 && rows[index - 1]!.dueAt > row.dueAt),
      )
    )
      return null;

    return snapshot;
  }

  if (query.kind === "wake-memberships" || result.page.rows.length > plan.limit) return null;
  const page = result.page;
  const scopeKey =
    query.kind === "key"
      ? query.key.scopeKey
      : query.kind === "selected-pending"
        ? query.address.scopeKey
        : query.scopeKey;

  if (query.kind === "candidate-by-key" && query.key.scopeKey !== scopeKey) return null;
  const observation = page.cloudflareDeploymentObservation;

  if (
    observation &&
    (query.kind !== "publication-revision" ||
      plan.cursor !== null ||
      page.nextCursor !== null ||
      page.rows.length > 1 ||
      observation.scopeKey !== scopeKey ||
      observation.expectedFence !== page.fence ||
      !sameData(observation.previousRevision, page.rows[0] ?? null))
  )
    return null;

  const exact =
    query.kind === "scope-fence" ||
    query.kind === "selected-pending" ||
    query.kind === "selected-pre-candidate-closure" ||
    query.kind === "publication-revision" ||
    query.kind === "superseded-revision" ||
    query.kind === "key" ||
    query.kind === "operation" ||
    query.kind === "regeneration-retry-state" ||
    query.kind === "initialization-closure" ||
    query.kind === "wake-schedule" ||
    query.kind === "commit-attempt" ||
    query.kind === "external-step" ||
    query.kind === "variant-generation" ||
    query.kind === "selector-materialization-progress";

  if (exact && (plan.cursor !== null || page.rows.length > 1 || page.nextCursor !== null))
    return null;

  if (
    query.kind === "join-live" &&
    (plan.cursor !== null ||
      plan.limit < 2 ||
      page.rows.length > 2 ||
      page.nextCursor !== null ||
      page.rows.filter(isOperationRow).length > 1 ||
      page.rows.filter(isAttemptRow).length > 1)
  )
    return null;

  const selectorKind = query.kind === "selector" ? query.selector.kind : null;
  const selectorDigest =
    query.kind === "selector" ? await digestCanonicalValue(query.selector) : null;
  const matches = page.rows.every((row) => {
    switch (query.kind) {
      case "scope-fence":
        return isScopeFenceRow(row) && row.scopeKey === scopeKey && row.fence === page.fence;
      case "selected-pending":
        return isSelectedPendingRow(row) && sameData(row.address, query.address);
      case "selected-pre-candidate-closure":
        return (
          isSelectedPreCandidateClosureRow(row) &&
          row.scopeKey === scopeKey &&
          row.proposalId === query.proposalId
        );
      case "publication-revision":
        return isPublicationRevisionRow(row) && row.scopeKey === scopeKey;
      case "superseded-revision":
        return (
          isSupersededRevisionRow(row) &&
          row.scopeKey === scopeKey &&
          row.revision === query.revision
        );
      case "key":
        return (
          (isKeyAssociationRow(row) || isSelectedKeyAssociationRow(row)) &&
          "key" in row &&
          sameData(row.key, query.key)
        );
      case "operation":
        return (
          isOperationRow(row) && row.scopeKey === scopeKey && row.operationId === query.operationId
        );
      case "join-live":
        return (
          (isOperationRow(row) &&
            row.scopeKey === scopeKey &&
            row.operationId === query.operationId) ||
          (isAttemptRow(row) &&
            row.operationId === query.operationId &&
            row.attemptId === query.attemptId)
        );
      case "regeneration-retry-state":
        return (
          isRegenerationRetryStateRow(row) &&
          row.scopeKey === scopeKey &&
          row.operationId === query.operationId
        );
      case "candidate-by-key":
        return isAdmissionCandidateRow(row) && sameData(row.key, query.key);
      case "initialization-closure":
        return (
          isCandidateInitializationClosureRow(row) &&
          row.candidateId === query.candidateId &&
          row.key.scopeKey === scopeKey
        );
      case "variant-pointers":
        return isVariantPointerRow(row) && row.scopeKey === scopeKey;
      case "wake-schedule":
        return isWakeScheduleRow(row) && row.scopeKey === scopeKey;
      case "commit-attempt":
        return (
          isCommitAttemptRow(row) &&
          row.scopeKey === scopeKey &&
          row.commitAttemptId === query.commitAttemptId
        );
      case "external-step":
        return isExternalStepRow(row) && row.stepId === query.stepId;
      case "pending-intents":
        return isEffectiveIntentRow(row) && row.indexState === "pending";
      case "active-intents":
        return isEffectiveIntentRow(row) && row.indexState === "active";
      case "variant":
        return (
          isRecord(row) &&
          row.variantId === query.variantId &&
          (!("scopeKey" in row) || row.scopeKey === scopeKey)
        );
      case "variant-generation":
        return (
          isVariantGenerationRow(row) &&
          row.scopeKey === scopeKey &&
          row.variantId === query.variantId
        );
      case "selector":
        return (
          isSelectorIndexRow(row) &&
          row.selectorKind === selectorKind &&
          row.selectorDigest === selectorDigest
        );
      case "selector-materialization-progress":
        return (
          isSelectorMaterializationProgressRow(row) &&
          row.operationId === query.operationId &&
          row.selectorSetId === query.selectorSetId
        );
      case "applied-selector-ranges":
        return (
          isAppliedSelectorRangeAssociationRow(row) &&
          row.scopeKey === scopeKey &&
          row.operationId === query.operationId &&
          row.selectorSetId === query.selectorSetId
        );
      default:
        return false;
    }
  });

  if (!matches) return null;

  if (query.kind === "variant-pointers") {
    const rows = page.rows.filter(isVariantPointerRow);

    if (
      rows.some(
        (row, index) => index > 0 && rows[index - 1]!.variantId.localeCompare(row.variantId) >= 0,
      )
    )
      return null;
  }

  if (query.kind === "applied-selector-ranges") {
    const rows = page.rows.filter(isAppliedSelectorRangeAssociationRow);

    if (rows.some((row, index) => index > 0 && rows[index - 1]!.fromSequence >= row.fromSequence))
      return null;
  }

  return snapshot;
}

function toWire(value: unknown, stack = new WeakSet<object>()): WireValue {
  if (value === null) return ["null"];

  if (typeof value === "string") return ["string", value];

  if (typeof value === "boolean") return ["boolean", value];

  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Payload numbers must be finite");

    return ["number", Object.is(value, -0) ? 0 : value];
  }

  if (value instanceof Uint8Array) return ["bytes", Array.from(value)];

  if (typeof value !== "object") throw new TypeError("Payload contains an unsupported value");

  if (stack.has(value)) throw new TypeError("Payload contains a cycle");

  stack.add(value);

  let wire: WireValue;

  if (Array.isArray(value)) {
    if (!isDenseArray(value)) throw new TypeError("Payload arrays must be dense data arrays");

    wire = ["array", value.map((item) => toWire(item, stack))];
  } else if (isRecord(value)) {
    const keys = ownDataKeys(value);

    if (!keys) throw new TypeError("Payload objects must have only enumerable data properties");

    const entries = [...keys].sort().map((key) => [key, toWire(value[key], stack)] as const);

    wire = ["object", entries];
  } else {
    throw new TypeError("Payload objects must be plain records");
  }

  stack.delete(value);

  return wire;
}

function decodeWire(value: unknown): unknown {
  if (!isDenseArray(value) || typeof value[0] !== "string")
    throw new TypeError("Invalid payload wire node");

  switch (value[0]) {
    case "null":
      if (value.length !== 1) throw new TypeError("Invalid null payload node");

      return null;
    case "string":
      if (value.length !== 2 || typeof value[1] !== "string")
        throw new TypeError("Invalid string payload node");

      return value[1];
    case "boolean":
      if (value.length !== 2 || typeof value[1] !== "boolean")
        throw new TypeError("Invalid boolean payload node");

      return value[1];
    case "number":
      if (value.length !== 2 || typeof value[1] !== "number" || !Number.isFinite(value[1]))
        throw new TypeError("Invalid number payload node");

      return value[1];
    case "bytes": {
      if (
        value.length !== 2 ||
        !isDenseArray(value[1]) ||
        !value[1].every((item) => integer(item, 0) && item <= 255)
      )
        throw new TypeError("Invalid byte payload node");

      return Uint8Array.from(value[1] as number[]);
    }
    case "array":
      if (value.length !== 2 || !isDenseArray(value[1]))
        throw new TypeError("Invalid array payload node");

      return value[1].map(decodeWire);
    case "object": {
      if (value.length !== 2 || !isDenseArray(value[1]))
        throw new TypeError("Invalid object payload node");

      const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      let previousKey: string | undefined;

      for (const pair of value[1]) {
        if (!isDenseArray(pair) || pair.length !== 2 || typeof pair[0] !== "string")
          throw new TypeError("Invalid object payload entry");

        const key = pair[0];

        if (previousKey !== undefined && key <= previousKey)
          throw new TypeError("Payload object keys must be unique and sorted");

        Object.defineProperty(result, key, {
          value: decodeWire(pair[1]),
          enumerable: true,
          configurable: true,
          writable: true,
        });
        previousKey = key;
      }

      return result;
    }
    default:
      throw new TypeError("Unknown payload wire node");
  }
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;

  for (let index = 0; index < left.byteLength; index++)
    if (left[index] !== right[index]) return false;

  return true;
}

async function digest(bytes: Uint8Array): Promise<ReadDigest> {
  const stable = bytes.slice();
  const result = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", stable));
  let hex = "";

  for (const value of result) hex += value.toString(16).padStart(2, "0");

  return "sha256:" + hex;
}

function encodeCanonicalValue(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(toWire(value)));
}

async function digestCanonicalValue(value: unknown): Promise<ReadDigest> {
  return digest(encodeCanonicalValue(value));
}

async function digestStaticRevisionRoster(
  value: Pick<
    StaticRevisionPolicyV1,
    "buildIdentity" | "renderIdentity" | "routeTreeIdentity" | "routes"
  >,
): Promise<ReadDigest> {
  return digestCanonicalValue({
    domain: "hesperia-static-revision-roster/v1",
    version: 1,
    buildIdentity: value.buildIdentity,
    renderIdentity: value.renderIdentity,
    routeTreeIdentity: value.routeTreeIdentity,
    routes: value.routes.map(({ routeId, passiveSelectionBytes }) => ({
      routeId,
      passiveSelectionBytes,
    })),
  });
}

export function derivePayloadObjectKey(
  scopeKey: string,
  kind: PayloadKind,
  contentDigest: ReadDigest,
): string {
  if (!nonempty(scopeKey) || !payloadKinds.includes(kind) || !isDigest(contentDigest))
    throw new TypeError("Payload key inputs are invalid");

  return (
    "hesperia/payload/" +
    encodeURIComponent(scopeKey) +
    "/" +
    kind +
    "/" +
    encodeURIComponent(contentDigest)
  );
}

export async function encodePayload<K extends PayloadKind>(
  kind: K,
  content: PayloadContentMap[K],
): Promise<EncodedPayload> {
  if (!payloadKinds.includes(kind) || !isPayloadContent(kind, content)) {
    if (kind === "producer-metadata")
      throw new TypeError(
        "Producer metadata is invalid or incompatible; use an artifact from the current static format",
      );

    throw new TypeError("Payload content does not match its closed kind");
  }

  if (kind === "idempotency-key" || kind === "document-body" || kind === "navigation-body") {
    const bytes = (content as Uint8Array).slice();

    return { bytes, digest: await digest(bytes) };
  }

  const envelope = {
    format: "hesperia-static-payload",
    kind,
    version: 1,
    content,
  };
  const wire = toWire(envelope);
  const bytes = new TextEncoder().encode(JSON.stringify(wire));

  if (kind === "static-revision-policy") {
    const snapshot = decodeWire(wire);

    if (!isRecord(snapshot)) throw new TypeError("Static revision policy snapshot is invalid");
    const policy = snapshot.content as StaticRevisionPolicyV1;

    if ((await digestStaticRevisionRoster(policy)) !== policy.rosterDigest)
      throw new TypeError("Static revision policy roster digest does not match its routes");
  }

  const contentDigest = await digest(bytes);

  return { bytes: bytes.slice(), digest: contentDigest };
}

export async function decodePayload<K extends PayloadKind>(
  kind: K,
  ref: SealedPayloadRef<K>,
  inputBytes: Uint8Array,
): Promise<PayloadContentMap[K]> {
  if (!payloadKinds.includes(kind) || !isRef(ref, kind) || !(inputBytes instanceof Uint8Array))
    throw new TypeError("Payload reference or bytes do not match the closed kind");

  const exactRef: SealedPayloadRef<K> = {
    kind,
    objectKey: ref.objectKey,
    digest: ref.digest,
    byteLength: ref.byteLength,
  };
  const bytes = inputBytes.slice();

  if (bytes.byteLength !== exactRef.byteLength)
    throw new TypeError("Payload length does not match its immutable reference");

  const actualDigest = await digest(bytes);

  if (actualDigest !== exactRef.digest)
    throw new TypeError("Payload digest does not match its immutable reference");

  if (kind === "idempotency-key" || kind === "document-body" || kind === "navigation-body") {
    if (!isPayloadContent(kind, bytes))
      throw new TypeError("Binary payload content does not match its closed kind");

    return bytes as PayloadContentMap[K];
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new TypeError("Structured payload is not valid UTF-8 canonical data");
  }

  let envelope: unknown;

  try {
    envelope = decodeWire(parsed);
  } catch {
    throw new TypeError("Structured payload has an invalid wire representation");
  }

  if (
    !hasExactKeys(envelope, ["format", "kind", "version", "content"]) ||
    envelope.format !== "hesperia-static-payload" ||
    envelope.kind !== kind ||
    envelope.version !== 1
  )
    throw new TypeError("Structured payload envelope does not match its closed kind");

  const content: unknown = envelope.content;

  if (!isPayloadContent(kind, content)) {
    if (kind === "producer-metadata")
      throw new TypeError(
        "Producer metadata is invalid or incompatible; use an artifact from the current static format",
      );

    throw new TypeError("Structured payload fields do not match their closed type");
  }

  if (
    kind === "static-revision-policy" &&
    (await digestStaticRevisionRoster(content as StaticRevisionPolicyV1)) !==
      (content as StaticRevisionPolicyV1).rosterDigest
  )
    throw new TypeError("Static revision policy roster digest does not match its routes");

  let canonicalBytes: Uint8Array;

  try {
    canonicalBytes = new TextEncoder().encode(JSON.stringify(toWire(envelope)));
  } catch {
    throw new TypeError("Structured payload cannot be represented canonically");
  }

  if (!bytesEqual(bytes, canonicalBytes))
    throw new TypeError("Structured payload bytes are not canonical");

  return content as PayloadContentMap[K];
}

function isSelectedPendingAddress(value: unknown): boolean {
  return (
    hasExactKeys(value, ["scopeKey", "revision", "selectedRow", "compatibilityDigest"]) &&
    nonempty(value.scopeKey) &&
    nonempty(value.revision) &&
    isRef(value.selectedRow, "static-selected-row") &&
    isDigest(value.compatibilityDigest)
  );
}

function isSelectedCompatibility(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "version",
      "selectedRow",
      "pageId",
      "selectedPlanDigest",
      "installedProducerCaptureDigest",
      "installedConfigurationDigest",
      "agePolicy",
      "freshness",
      "requiredPurge",
      "generationBudget",
      "retryBudget",
    ]) &&
    value.version === 1 &&
    isRef(value.selectedRow, "static-selected-row") &&
    nonempty(value.pageId) &&
    isDigest(value.selectedPlanDigest) &&
    isDigest(value.installedProducerCaptureDigest) &&
    isDigest(value.installedConfigurationDigest) &&
    isAgePolicy(value.agePolicy) &&
    isFreshness(value.freshness) &&
    (value.requiredPurge === "required" || value.requiredPurge === "not-required") &&
    isGenerationBudget(value.generationBudget) &&
    isRetryBudget(value.retryBudget)
  );
}

function isSelectedOriginalKeyBasis(value: unknown): boolean {
  if (!isRecord(value)) return false;

  if (value.kind === "original")
    return hasExactKeys(value, ["kind", "base"]) && isExistingReplacement(value.base);

  return (
    value.kind === "closed-selected" &&
    hasExactKeys(value, [
      "kind",
      "key",
      "expectedKeyVersion",
      "expectedKeyEpoch",
      "previousBinding",
      "terminal",
      "previousCandidate",
    ]) &&
    isKeyAddress(value.key) &&
    integer(value.expectedKeyVersion, 1) &&
    nonempty(value.expectedKeyEpoch) &&
    isSelectedElectionBinding(value.previousBinding) &&
    (isSelectedPreCandidateClosureReceipt(value.terminal) ||
      isSelectedTerminalReceipt(value.terminal)) &&
    (value.previousCandidate === null || isCandidateHistoryLink(value.previousCandidate))
  );
}

function isSelectedInitializerTemplate(value: unknown): boolean {
  if (
    !hasExactKeys(value, [
      "identity",
      "basis",
      "canonicalIntent",
      "selectorManifest",
      "priorInitializationClosure",
      "expectedFence",
      "revisionAuthorityVersion",
      "request",
    ]) ||
    !isRecord(value.request)
  )
    return false;

  return (
    isCandidateIdentity(value.identity) &&
    isCandidateBasis(value.basis) &&
    value.identity.candidateSequence === value.basis.candidateSequence &&
    value.basis.key.scopeKey === value.basis.scopeKey &&
    value.basis.key.revision === value.basis.publicationRevision &&
    isRef(value.canonicalIntent, "canonical-intent") &&
    isRef(value.selectorManifest, "selector-manifest") &&
    (value.priorInitializationClosure === null ||
      isInitializationClosureReceipt(value.priorInitializationClosure)) &&
    integer(value.expectedFence, 1) &&
    integer(value.revisionAuthorityVersion, 1) &&
    value.request.kind === "regeneration" &&
    hasExactKeys(value.request, ["kind", "anchor"]) &&
    isRegenerationAnchor(value.request.anchor)
  );
}

function isSelectedElectionProposal(value: unknown): boolean {
  if (
    !hasExactKeys(value, [
      "version",
      "address",
      "compatibility",
      "key",
      "intent",
      "manifest",
      "initializerTemplate",
      "originalReplacement",
      "anchor",
      "expectedRevisionVersion",
      "proposedAt",
      "fixedDeadline",
      "proposalId",
      "electionTransitionId",
      "electionCommitAttemptId",
    ])
  )
    return false;

  if (
    !isSelectedPendingAddress(value.address) ||
    !isRecord(value.address) ||
    !isSelectedInitializerTemplate(value.initializerTemplate) ||
    !isRecord(value.initializerTemplate)
  )
    return false;

  return (
    value.version === 1 &&
    isRef(value.compatibility, "selected-compatibility") &&
    value.compatibility.digest === value.address.compatibilityDigest &&
    isKeyAddress(value.key) &&
    value.key.scopeKey === value.address.scopeKey &&
    value.key.revision === value.address.revision &&
    isRef(value.intent, "canonical-intent") &&
    isRef(value.manifest, "selector-manifest") &&
    sameData(value.initializerTemplate.canonicalIntent, value.intent) &&
    sameData(value.initializerTemplate.selectorManifest, value.manifest) &&
    isSelectedOriginalKeyBasis(value.originalReplacement) &&
    isRegenerationAnchor(value.anchor) &&
    "version" in value.anchor &&
    value.anchor.version === 2 &&
    value.anchor.scopeKey === value.address.scopeKey &&
    value.anchor.publicationRevision === value.address.revision &&
    sameData(value.anchor.selectedRow, value.address.selectedRow) &&
    isRecord(value.initializerTemplate.identity) &&
    value.anchor.operationId === value.initializerTemplate.identity.operationId &&
    value.anchor.candidateId === value.initializerTemplate.identity.candidateId &&
    value.anchor.attemptId === value.initializerTemplate.identity.initialAttemptId &&
    isRecord(value.initializerTemplate.basis) &&
    sameData(value.initializerTemplate.basis.key, value.key) &&
    isRecord(value.initializerTemplate.request) &&
    sameData(value.initializerTemplate.request.anchor, value.anchor) &&
    integer(value.expectedRevisionVersion, 1) &&
    isInstant(value.proposedAt) &&
    isInstant(value.fixedDeadline) &&
    sameData(value.anchor.acceptedRequestAt, value.proposedAt) &&
    sameData(value.anchor.fixedDeadline, value.fixedDeadline) &&
    nonempty(value.proposalId) &&
    nonempty(value.electionTransitionId) &&
    nonempty(value.electionCommitAttemptId)
  );
}

function isSelectedElectionBinding(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "address",
      "decisionId",
      "proposal",
      "electionCommitAttemptId",
      "winnerOperationId",
    ]) &&
    isSelectedPendingAddress(value.address) &&
    nonempty(value.decisionId) &&
    isRef(value.proposal, "selected-election-proposal") &&
    nonempty(value.electionCommitAttemptId) &&
    nonempty(value.winnerOperationId)
  );
}

function isSelectedReservationCondition(value: unknown): boolean {
  if (
    !hasExactKeys(value, [
      "kind",
      "binding",
      "electionReceipt",
      "key",
      "expectedReservationVersion",
      "expectedReservationEpoch",
      "originalBase",
      "priorInitializationClosure",
    ]) ||
    value.kind !== "selected-reservation"
  )
    return false;

  if (
    !isSelectedElectionBinding(value.binding) ||
    !isSelectedPendingReceipt(value.electionReceipt) ||
    !isRecord(value.electionReceipt) ||
    value.electionReceipt.kind !== "selected-elect"
  )
    return false;

  return (
    sameData(value.binding, value.electionReceipt.binding) &&
    isKeyAddress(value.key) &&
    sameData(value.key, value.electionReceipt.key) &&
    integer(value.expectedReservationVersion, 1) &&
    value.expectedReservationVersion === value.electionReceipt.keyRowVersion &&
    nonempty(value.expectedReservationEpoch) &&
    value.expectedReservationEpoch === value.electionReceipt.keyEpoch &&
    isSelectedOriginalKeyBasis(value.originalBase) &&
    (value.priorInitializationClosure === null ||
      isInitializationClosureReceipt(value.priorInitializationClosure))
  );
}

function isSelectedPendingReceipt(value: unknown): boolean {
  if (
    !hasExactKeys(value, [
      "kind",
      "receipt",
      "address",
      "binding",
      "pendingRowVersion",
      "key",
      "keyRowVersion",
      "keyEpoch",
      "proposal",
      "submissionObservation",
    ])
  )
    return false;

  return (
    (value.kind === "selected-elect" || value.kind === "selected-join") &&
    isTransitionReceipt(value.receipt) &&
    isSelectedPendingAddress(value.address) &&
    isSelectedElectionBinding(value.binding) &&
    sameData(value.address, (value.binding as { readonly address: unknown }).address) &&
    value.receipt.operationId ===
      (value.binding as { readonly winnerOperationId: string }).winnerOperationId &&
    (value.kind !== "selected-elect" ||
      value.receipt.commitAttemptId ===
        (value.binding as { readonly electionCommitAttemptId: string }).electionCommitAttemptId) &&
    integer(value.pendingRowVersion, 1) &&
    isKeyAddress(value.key) &&
    integer(value.keyRowVersion, 1) &&
    nonempty(value.keyEpoch) &&
    isRef(value.proposal, "selected-election-proposal") &&
    (value.kind === "selected-join" ||
      sameData(value.proposal, (value.binding as { readonly proposal: unknown }).proposal)) &&
    isInstant(value.submissionObservation)
  );
}

function isSelectedBeginReceipt(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "kind",
      "receipt",
      "binding",
      "pendingRowVersion",
      "start",
      "variantVersion",
    ]) &&
    value.kind === "selected-begin" &&
    isTransitionReceipt(value.receipt) &&
    isSelectedElectionBinding(value.binding) &&
    value.receipt.operationId ===
      (value.binding as { readonly winnerOperationId: string }).winnerOperationId &&
    integer(value.pendingRowVersion, 1) &&
    isRef(value.start, "generation-start") &&
    integer(value.variantVersion, 1)
  );
}

/**
 * Checks a selected begin result against the supplied applied marker and exact plan.
 * The caller must obtain these values from the real provider result and strong reads.
 */
async function readSelectedBeginAppliedResult(
  value: unknown,
  marker: unknown,
  planRef: SealedPayloadRef<"authority-commit-plan">,
  plan: AuthorityCommitPlan,
): Promise<import("./static-authority-types.ts").SelectedBeginReceipt | undefined> {
  if (
    !safeTree(value) ||
    !hasExactKeys(value, [
      "kind",
      "scheduleVersion",
      "alarmAt",
      "admission",
      "commit",
      "receipt",
      "wakeEffect",
    ]) ||
    value.kind !== "applied" ||
    !integer(value.scheduleVersion) ||
    !(value.alarmAt === null || integer(value.alarmAt)) ||
    value.admission !== null ||
    value.wakeEffect !== null ||
    !hasExactKeys(value.commit, ["kind", "receipt"]) ||
    value.commit.kind !== "selected-begin-applied" ||
    !isSelectedBeginReceipt(value.commit.receipt) ||
    !isSelectedBeginReceipt(value.receipt) ||
    !sameData(value.commit.receipt, value.receipt)
  )
    return undefined;

  const receipt = await readSelectedBeginTransitionResult(value.commit, marker, planRef, plan);

  return receipt && sameData(receipt, value.receipt) ? receipt : undefined;
}

/** Verify an actual authorityTransition result against a same-marker read and exact plan. */
async function readSelectedBeginTransitionResult(
  value: unknown,
  marker: unknown,
  planRef: SealedPayloadRef<"authority-commit-plan">,
  plan: AuthorityCommitPlan,
): Promise<import("./static-authority-types.ts").SelectedBeginReceipt | undefined> {
  if (
    !safeTree(value) ||
    !hasExactKeys(value, ["kind", "receipt"]) ||
    value.kind !== "selected-begin-applied" ||
    !isSelectedBeginReceipt(value.receipt)
  )
    return undefined;

  const recovered = await readSelectedBeginRecoveredMarker(marker, planRef, plan);

  return recovered && sameData(recovered, value.receipt)
    ? (value.receipt as import("./static-authority-types.ts").SelectedBeginReceipt)
    : undefined;
}

/** Recover only the receipt actually stored in the same applied marker. */
async function readSelectedBeginRecoveredMarker(
  marker: unknown,
  planRef: SealedPayloadRef<"authority-commit-plan">,
  plan: AuthorityCommitPlan,
): Promise<import("./static-authority-types.ts").SelectedBeginReceipt | undefined> {
  if (
    !isCommitAttemptRow(marker) ||
    marker.status !== "applied" ||
    !isSelectedBeginReceipt(marker.positiveReceipt) ||
    !sameData(marker.plan, planRef) ||
    plan.kind !== "transition" ||
    plan.plan.kind !== "begin-generation" ||
    !plan.plan.selectedPending ||
    !isAuthorityCommitPlan(plan) ||
    !isRef(planRef, "authority-commit-plan") ||
    plan.commitAttemptId !== marker.commitAttemptId ||
    plan.transitionId !== marker.transitionId ||
    marker.expectedConditionsDigest !== plan.expectedConditionsDigest ||
    marker.exactPlanDigest !== planRef.digest
  )
    return undefined;

  const receipt =
    marker.positiveReceipt as import("./static-authority-types.ts").SelectedBeginReceipt;
  const startPlan = plan.plan;

  if (
    !startPlan.selectedPending ||
    !sameData(receipt.binding, startPlan.selectedPending.binding) ||
    receipt.pendingRowVersion !== startPlan.selectedPending.expectedRowVersion + 1 ||
    !sameData(receipt.start, startPlan.start) ||
    receipt.variantVersion !==
      (startPlan.expectedVariantGenerationVersion === null
        ? 1
        : startPlan.expectedVariantGenerationVersion + 1) ||
    receipt.receipt.commitAttemptId !== marker.commitAttemptId ||
    receipt.receipt.transitionId !== marker.transitionId ||
    receipt.receipt.exactPlanDigest !== marker.exactPlanDigest ||
    !sameData(receipt.receipt.plan, marker.plan)
  )
    return undefined;

  try {
    const encoded = await encodePayload("authority-commit-plan", plan);

    if (encoded.digest !== planRef.digest || encoded.bytes.byteLength !== planRef.byteLength)
      return undefined;
  } catch {
    return undefined;
  }

  return receipt;
}

function isSelectedDecisionConditions(value: unknown): boolean {
  if (
    !hasExactKeys(value, [
      "address",
      "compatibility",
      "proposal",
      "expectedPendingVersion",
      "expectedRevisionVersion",
      "expectedFence",
      "expectedStaticPolicy",
      "originalKeyBasis",
      "previousSlot",
      "submissionObservation",
      "expectedCallerKeyVersion",
      "expectedCallerKeyEpoch",
      "nextCallerKeyVersion",
      "nextCallerKeyEpoch",
      "nextPendingVersion",
      "expectedCandidate",
      "expectedInitializationClosureVersion",
      "expectedPreCandidateClosureVersion",
      "physicalAttempt",
      "supersedes",
      "predecessor",
    ]) ||
    !isRecord(value.address)
  )
    return false;

  return (
    isSelectedPendingAddress(value.address) &&
    isRef(value.compatibility, "selected-compatibility") &&
    value.compatibility.digest === value.address.compatibilityDigest &&
    isRef(value.proposal, "selected-election-proposal") &&
    (value.expectedPendingVersion === null || integer(value.expectedPendingVersion, 1)) &&
    integer(value.expectedRevisionVersion, 1) &&
    integer(value.expectedFence, 1) &&
    isStaticRevisionPolicyBinding(value.expectedStaticPolicy) &&
    isSelectedOriginalKeyBasis(value.originalKeyBasis) &&
    (value.previousSlot === null || isSelectedSlotPrior(value.previousSlot)) &&
    isInstant(value.submissionObservation) &&
    (value.expectedCallerKeyVersion === null || integer(value.expectedCallerKeyVersion, 1)) &&
    (value.expectedCallerKeyEpoch === null || nonempty(value.expectedCallerKeyEpoch)) &&
    (value.expectedCallerKeyVersion === null) === (value.expectedCallerKeyEpoch === null) &&
    integer(value.nextCallerKeyVersion, 1) &&
    value.nextCallerKeyVersion ===
      (value.expectedCallerKeyVersion === null ? 1 : value.expectedCallerKeyVersion + 1) &&
    nonempty(value.nextCallerKeyEpoch) &&
    integer(value.nextPendingVersion, 1) &&
    value.nextPendingVersion ===
      (value.expectedPendingVersion === null ? 1 : value.expectedPendingVersion + 1) &&
    (value.expectedCandidate === null || isCandidateHistoryLink(value.expectedCandidate)) &&
    value.expectedInitializationClosureVersion === null &&
    value.expectedPreCandidateClosureVersion === null &&
    integer(value.physicalAttempt, 1) &&
    (value.supersedes === null || isCommitExclusionReceipt(value.supersedes)) &&
    isSelectedPredecessor(value.predecessor)
  );
}

function isSelectedPendingDecisionPlan(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !isSelectedDecisionConditions(value.conditions) ||
    !isRecord(value.conditions)
  )
    return false;

  if (!nonempty(value.transitionId) || !nonempty(value.commitAttemptId)) return false;

  if (value.kind === "elect-selected-pending") {
    return (
      hasExactKeys(value, [
        "kind",
        "transitionId",
        "commitAttemptId",
        "conditions",
        "binding",
        "initializerTemplate",
        "originalReplacement",
        "anchor",
      ]) &&
      isSelectedElectionBinding(value.binding) &&
      isRecord(value.binding) &&
      sameData(value.binding.address, value.conditions.address) &&
      sameData(value.binding.proposal, value.conditions.proposal) &&
      value.binding.electionCommitAttemptId === value.commitAttemptId &&
      isSelectedInitializerTemplate(value.initializerTemplate) &&
      isRecord(value.initializerTemplate) &&
      isSelectedOriginalKeyBasis(value.originalReplacement) &&
      sameData(value.originalReplacement, value.conditions.originalKeyBasis) &&
      isRegenerationAnchor(value.anchor) &&
      isRecord(value.initializerTemplate.request) &&
      sameData(value.initializerTemplate.request.anchor, value.anchor) &&
      sameData(value.anchor.acceptedRequestAt, value.conditions.submissionObservation)
    );
  }

  if (value.kind === "join-selected-pending") {
    return (
      hasExactKeys(value, [
        "kind",
        "transitionId",
        "commitAttemptId",
        "conditions",
        "winner",
        "electionReceipt",
        "winnerRowVersion",
        "callerIntent",
        "callerKey",
      ]) &&
      isSelectedElectionBinding(value.winner) &&
      isRecord(value.winner) &&
      sameData(value.winner.address, value.conditions.address) &&
      isSelectedPendingReceipt(value.electionReceipt) &&
      isRecord(value.electionReceipt) &&
      value.electionReceipt.kind === "selected-elect" &&
      sameData(value.electionReceipt.binding, value.winner) &&
      integer(value.winnerRowVersion, 1) &&
      value.winnerRowVersion === value.conditions.expectedPendingVersion &&
      isRef(value.callerIntent, "canonical-intent") &&
      isKeyAddress(value.callerKey) &&
      isRecord(value.conditions.address) &&
      value.callerKey.scopeKey === value.conditions.address.scopeKey &&
      value.callerKey.revision === value.conditions.address.revision
    );
  }

  return false;
}

function isSelectedPredecessor(value: unknown): boolean {
  if (!isRecord(value)) return false;

  if (value.kind === "no-generation")
    return (
      hasExactKeys(value, ["kind", "expectedGenerationVersion"]) &&
      value.expectedGenerationVersion === null
    );

  return (
    value.kind === "generation" &&
    hasExactKeys(value, [
      "kind",
      "start",
      "generationVersion",
      "operationId",
      "attemptId",
      "ownerEpoch",
      "publicationStepId",
      "observedStepVersion",
    ]) &&
    isRef(value.start, "generation-start") &&
    integer(value.generationVersion, 1) &&
    nonempty(value.operationId) &&
    nonempty(value.attemptId) &&
    integer(value.ownerEpoch, 1) &&
    nonempty(value.publicationStepId) &&
    (value.observedStepVersion === null || integer(value.observedStepVersion, 1))
  );
}

function isSelectedStartCondition(value: unknown): boolean {
  if (
    !hasExactKeys(value, [
      "binding",
      "expectedRowVersion",
      "expectedState",
      "expectedPreCandidateClosureVersion",
      "release",
    ]) ||
    !isRecord(value.release)
  )
    return false;

  if (
    !isSelectedElectionBinding(value.binding) ||
    !integer(value.expectedRowVersion, 1) ||
    value.expectedState !== "pending" ||
    value.expectedPreCandidateClosureVersion !== null
  )
    return false;

  const release = value.release;

  if (release.kind === "no-predecessor")
    return (
      hasExactKeys(release, ["kind", "expectedGenerationVersion"]) &&
      release.expectedGenerationVersion === null
    );

  if (release.kind === "no-publication-fenced")
    return hasExactKeys(release, ["kind", "proof"]) && isNoPublicationFenceReceipt(release.proof);

  if (release.kind === "excluded-before-arm")
    return (
      hasExactKeys(release, [
        "kind",
        "predecessorStart",
        "stepId",
        "excludedStepVersion",
        "exclusionReceipt",
      ]) &&
      isRef(release.predecessorStart, "generation-start") &&
      nonempty(release.stepId) &&
      integer(release.excludedStepVersion, 1) &&
      isTransitionReceipt(release.exclusionReceipt)
    );

  if (release.kind === "observed-terminal")
    return (
      hasExactKeys(release, ["kind", "predecessorStart", "stepId", "stepVersion", "observation"]) &&
      isRef(release.predecessorStart, "generation-start") &&
      nonempty(release.stepId) &&
      integer(release.stepVersion, 1) &&
      isRef(release.observation, "provider-observation")
    );

  return (
    release.kind === "provider-safe-takeover" &&
    hasExactKeys(release, ["kind", "predecessorStart", "stepId", "stepVersion", "proof"]) &&
    isRef(release.predecessorStart, "generation-start") &&
    nonempty(release.stepId) &&
    integer(release.stepVersion, 1) &&
    isRef(release.proof, "provider-observation")
  );
}

function isSelectedPendingCondition(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "binding",
      "expectedRowVersion",
      "expectedState",
      "expectedPreCandidateClosureVersion",
    ]) &&
    isSelectedElectionBinding(value.binding) &&
    integer(value.expectedRowVersion, 1) &&
    value.expectedState === "pending" &&
    value.expectedPreCandidateClosureVersion === null
  );
}

function isNoPublicationFenceReceipt(value: unknown): boolean {
  return (
    hasExactKeys(value, [
      "kind",
      "receipt",
      "predecessorStart",
      "operationId",
      "attemptId",
      "publicationStepId",
      "preparationCommitAttemptId",
      "predecessorGenerationVersion",
      "fencedAttemptVersion",
      "priorFence",
      "resultingFence",
    ]) &&
    value.kind === "selected-no-publication-fenced" &&
    isTransitionReceipt(value.receipt) &&
    isRef(value.predecessorStart, "generation-start") &&
    nonempty(value.operationId) &&
    nonempty(value.attemptId) &&
    nonempty(value.publicationStepId) &&
    nonempty(value.preparationCommitAttemptId) &&
    integer(value.predecessorGenerationVersion, 1) &&
    integer(value.fencedAttemptVersion, 1) &&
    integer(value.priorFence, 1) &&
    integer(value.resultingFence, 1) &&
    value.resultingFence === value.priorFence + 1
  );
}

function isSelectedPreCandidateClosureRow(value: unknown): value is SelectedPreCandidateClosureRow {
  return (
    safeTree(value) &&
    hasExactKeys(value, [
      "scopeKey",
      "proposal",
      "proposalId",
      "electionCommitAttemptId",
      "fixedDeadline",
      "observedAt",
      "terminalCommitAttemptId",
      "rowVersion",
    ]) &&
    nonempty(value.scopeKey) &&
    isRef(value.proposal, "selected-election-proposal") &&
    nonempty(value.proposalId) &&
    nonempty(value.electionCommitAttemptId) &&
    isInstant(value.fixedDeadline) &&
    isInstant(value.observedAt) &&
    nonempty(value.terminalCommitAttemptId) &&
    integer(value.rowVersion, 1)
  );
}

function isSelectedKeyAssociationRow(value: unknown): boolean {
  if (!isRecord(value) || !safeTree(value)) return false;
  const common = [
    "kind",
    "key",
    "keyEpoch",
    "canonicalIntent",
    "canonicalIntentDigest",
    "binding",
    "submissionObservation",
    "rowVersion",
  ];
  const keys =
    value.kind === "selected-reserved"
      ? common
      : value.kind === "selected-join"
        ? [...common, "joinCommitAttemptId", "lookupUntil"]
        : value.kind === "selected-closed"
          ? [...common, "terminalCommitAttemptId"]
          : [];

  if (!keys.length || !hasExactKeys(value, keys)) return false;

  if (
    !isKeyAddress(value.key) ||
    !nonempty(value.keyEpoch) ||
    !isRef(value.canonicalIntent, "canonical-intent") ||
    !isDigest(value.canonicalIntentDigest) ||
    value.canonicalIntentDigest !== value.canonicalIntent.digest ||
    !isSelectedElectionBinding(value.binding) ||
    !isRecord(value.binding) ||
    !isRecord(value.binding.address) ||
    value.key.scopeKey !== value.binding.address.scopeKey ||
    value.key.revision !== value.binding.address.revision ||
    !isInstant(value.submissionObservation) ||
    !integer(value.rowVersion, 1)
  )
    return false;

  if (value.kind === "selected-join")
    return (
      nonempty(value.joinCommitAttemptId) &&
      (value.lookupUntil === null || isInstant(value.lookupUntil))
    );

  if (value.kind === "selected-closed") return nonempty(value.terminalCommitAttemptId);
  return true;
}

function isSelectedPreCandidateClosureReceipt(value: unknown): boolean {
  return (
    hasExactKeys(value, ["kind", "row", "receipt"]) &&
    value.kind === "selected-pre-candidate-closed" &&
    isSelectedPreCandidateClosureRow(value.row) &&
    isTransitionReceipt(value.receipt)
  );
}

function isSelectedTerminalEvidence(value: unknown): boolean {
  if (!isRecord(value)) return false;

  if (value.kind === "pre-initialization-expired")
    return (
      hasExactKeys(value, ["kind", "closure"]) &&
      isSelectedPreCandidateClosureReceipt(value.closure)
    );

  if (value.kind === "candidate-expired")
    return hasExactKeys(value, ["kind", "terminal"]) && isCandidateTerminalReceipt(value.terminal);

  return (
    value.kind === "operation-terminal" &&
    hasExactKeys(value, [
      "kind",
      "operationId",
      "attemptId",
      "terminalReceipt",
      "initialSettlement",
      "wakeRetired",
      "wakeReceipt",
    ]) &&
    nonempty(value.operationId) &&
    nonempty(value.attemptId) &&
    isTransitionReceipt(value.terminalReceipt) &&
    isRef(value.initialSettlement, "frozen-outcomes") &&
    typeof value.wakeRetired === "boolean" &&
    (value.wakeReceipt === null ||
      isTransitionReceipt(value.wakeReceipt) ||
      isCandidateMutationReceipt(value.wakeReceipt))
  );
}

function isSelectedTerminalReceipt(value: unknown): boolean {
  if (
    !hasExactKeys(value, [
      "kind",
      "receipt",
      "binding",
      "slotResult",
      "key",
      "keyRowVersion",
      "evidence",
    ]) ||
    value.kind !== "selected-terminal" ||
    !isRecord(value.slotResult)
  )
    return false;

  const slot = value.slotResult;
  const validSlot =
    slot.kind === "closed-current"
      ? hasExactKeys(slot, ["kind", "resultingVersion"]) && integer(slot.resultingVersion, 1)
      : slot.kind === "recorded-superseded" &&
        hasExactKeys(slot, ["kind", "currentBinding", "currentVersion"]) &&
        isSelectedElectionBinding(slot.currentBinding) &&
        integer(slot.currentVersion, 1);

  return (
    validSlot &&
    isTransitionReceipt(value.receipt) &&
    isSelectedElectionBinding(value.binding) &&
    isKeyAddress(value.key) &&
    integer(value.keyRowVersion, 1) &&
    isRecord(value.evidence) &&
    value.evidence.kind !== "pre-initialization-expired" &&
    isSelectedTerminalEvidence(value.evidence)
  );
}

function isSelectedSlotPrior(value: unknown): boolean {
  if (!hasExactKeys(value, ["binding", "decision", "disposition"]) || !isRecord(value.disposition))
    return false;

  const disposition = value.disposition;

  return (
    isSelectedElectionBinding(value.binding) &&
    isSelectedPendingReceipt(value.decision) &&
    isRecord(value.decision) &&
    sameData(value.binding, value.decision.binding) &&
    ((disposition.kind === "started" &&
      hasExactKeys(disposition, ["kind", "start"]) &&
      isTransitionReceipt(disposition.start)) ||
      (disposition.kind === "terminal" &&
        hasExactKeys(disposition, ["kind", "terminal"]) &&
        (isSelectedTerminalReceipt(disposition.terminal) ||
          isSelectedPreCandidateClosureReceipt(disposition.terminal))))
  );
}

function isSelectedPendingRow(value: unknown): value is SelectedPendingRow {
  if (
    !safeTree(value) ||
    !hasExactKeys(value, [
      "address",
      "compatibility",
      "binding",
      "winnerCandidateId",
      "winnerAttemptId",
      "anchor",
      "anchorRef",
      "predecessor",
      "previousSlot",
      "rowVersion",
      "state",
    ]) ||
    !isRecord(value.state)
  )
    return false;

  const state = value.state;
  const validState =
    (state.kind === "pending" && hasExactKeys(state, ["kind"])) ||
    (state.kind === "started" &&
      hasExactKeys(state, ["kind", "start", "beginCommitAttemptId"]) &&
      isRef(state.start, "generation-start") &&
      nonempty(state.beginCommitAttemptId)) ||
    (state.kind === "terminal" &&
      hasExactKeys(state, ["kind", "terminal"]) &&
      isSelectedTerminalEvidence(state.terminal));

  return (
    validState &&
    isSelectedPendingAddress(value.address) &&
    isRef(value.compatibility, "selected-compatibility") &&
    value.compatibility.digest ===
      (value.address as { readonly compatibilityDigest: string }).compatibilityDigest &&
    isSelectedElectionBinding(value.binding) &&
    sameData(value.address, (value.binding as { readonly address: unknown }).address) &&
    nonempty(value.winnerCandidateId) &&
    nonempty(value.winnerAttemptId) &&
    isRegenerationAnchor(value.anchor) &&
    "version" in value.anchor &&
    value.anchor.version === 2 &&
    value.anchor.operationId ===
      (value.binding as { readonly winnerOperationId: string }).winnerOperationId &&
    value.anchor.scopeKey === (value.address as { readonly scopeKey: string }).scopeKey &&
    value.anchor.publicationRevision ===
      (value.address as { readonly revision: string }).revision &&
    value.anchor.candidateId === value.winnerCandidateId &&
    value.anchor.attemptId === value.winnerAttemptId &&
    sameData(
      value.anchor.selectedRow,
      (value.address as { readonly selectedRow: unknown }).selectedRow,
    ) &&
    (value.anchorRef === null || isRef(value.anchorRef, "regeneration-request-anchor")) &&
    isSelectedPredecessor(value.predecessor) &&
    (value.previousSlot === null || isSelectedSlotPrior(value.previousSlot)) &&
    integer(value.rowVersion, 1)
  );
}

export const staticAuthorityPayloadCodec = Object.freeze({
  deriveObjectKey: derivePayloadObjectKey,
  canonicalBytes: encodeCanonicalValue,
  digestValue: digestCanonicalValue,
  readStaticGenerationAdmissionRequestV1,
  readStaticGenerationAdmissionResultV1,
  readCloudflareStaticAdmissionRequestV3,
  isProducerMetadata,
  encode: encodePayload,
  decode: decodePayload,
  decodeAuthorityReadProviderResult,
  isScopeFenceRow,
  isPublicationRevisionRow,
  isSelectedPendingRow,
  isSelectedPendingDecisionPlan,
  isSelectedPendingReceipt,
  isSelectedBeginReceipt,
  readSelectedBeginAppliedResult,
  readSelectedBeginTransitionResult,
  readSelectedBeginRecoveredMarker,
  isSelectedStartCondition,
  isSelectedPendingCondition,
  isSelectedReservationCondition,
  isSelectedPreCandidateClosureRow,
  isSelectedKeyAssociationRow,
  isOperationRow,
  isWakeMembership,
  isInvalidationPurgeCapture,
  isSelectorRange,
  isAdmissionCandidateRow,
  isEffectiveIntentRow,
  isSelectorMaterializationProgressRow,
  isAppliedSelectorRangeAssociationRow,
  isCommitAttemptRow,
  isSelectorMaterializationAuthorityQuery,
});

export { sameData, isRecord };
