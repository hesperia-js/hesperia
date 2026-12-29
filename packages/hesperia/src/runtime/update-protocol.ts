import type { RouteTable } from "../routing/route-table.ts";
import type {
  CompiledCompatibleComponentFacts,
  CompiledCompatibleEffectFacts,
  CompiledCompatiblePlan,
  CompiledNativeMarkupEvidence,
  CompiledCompatibleStateFacts,
  CompiledPropEvidence,
  CompiledPropsEvidence,
  CompiledRootPolicyEvidence,
  CompiledRouteCompositionFacts,
  CompiledRouteRemountProof,
  CompiledTypeEvidence,
  CompiledUpdateComparison,
  CompiledUpdateFacts,
  Digest,
  RetainedRuntimeEntry,
  TypeEvidenceFailure,
  UpdateIncompatibility,
} from "./compatible-facts.ts";
import {
  MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH,
  MAX_COMPILED_NATIVE_MARKUP_SITES,
} from "./compatible-facts.ts";
import type { CompatibleDefinitions } from "./components.ts";
import type { RuntimeRoot } from "./dom.ts";
import type {
  DevelopmentModuleUsePort,
  DevelopmentStartupOrLoaderPermit,
} from "./development-retention.ts";
import { readResolvedGeneratedAssets, type ResolvedGeneratedAssets } from "./generated-assets.ts";

const nativeProtocolJsonParse = JSON.parse;
const nativeProtocolTextDecoder = TextDecoder;

/** Current development offer and control protocol accepted by a compatible browser root. */
export const DEVELOPMENT_UPDATE_PROTOCOL_VERSION = 6 as const;

export const DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION = 5 as const;

/** Private byte caps shared by the V6 Runtime sender and server ingress. */
export const DEVELOPMENT_CONTROL_POST_MAX_BYTES = 16_384 as const;
export const DEVELOPMENT_CONTROL_ACK_MAX_BYTES = 16_384 as const;

const MAX_CONTROL_FIELD_CODE_UNITS = DEVELOPMENT_CONTROL_POST_MAX_BYTES;

/** One authenticated native-import site from the final emitted and served artifact. */
export interface NativeImportSiteRow {
  /** Stable 64-character lowercase hexadecimal site identity. */
  readonly siteId: string;
  /** Exact final native URL resolved by the artifact producer. */
  readonly href: string;
  /** Immutable server asset-attempt origin that serves this URL. */
  readonly assetAttemptId: string;
}

/** Identity of one immutable successful development publication. */
export interface DevPublicationId {
  /** Server publication epoch, kept distinct from the root's lifetime generation. */
  readonly epoch: string;
  /** Monotone sequence within this epoch. */
  readonly sequence: number;
  /** Canonical digest identifying the complete build represented by this publication. */
  readonly buildIdentity: Digest;
}

/**
 * Candidate-only transition bound to one live EventSource connection.
 * `base` is the accepted publication and `candidate` is the exact successful
 * publication whose offer produced the candidate definitions.
 */
export interface DevelopmentPublicationTransition {
  /** Stable root identity reserved for the HTML document. */
  readonly root: string;
  /** Exact offered asset-attempt identity. */
  readonly offer: string;
  /** Opaque identity of the receiving connection; a frame cannot cross connections. */
  readonly connection: string;
  /** Exact publication currently accepted by the root. */
  readonly base: DevPublicationId;
  /** Exact successful publication represented by the candidate frame. */
  readonly candidate: DevPublicationId;
}

/** Strict inert wire data for one development update or resynchronization. */
export type DevelopmentOfferV6 =
  | {
      /** Exact wire protocol version accepted by this decoder. */
      readonly protocolVersion: typeof DEVELOPMENT_UPDATE_PROTOCOL_VERSION;
      /** Stable root identity reserved for the served HTML document. */
      readonly root: string;
      /** Live transport identity that must match the receiving connection. */
      readonly connection: string;
      /** Exact asset-attempt identity that produced this offer. */
      readonly offer: string;
      /** Candidate data is inert until the actual root validates its publication transition. */
      readonly kind: "candidate";
      /** Publication currently accepted by the receiving root. */
      readonly base: DevPublicationId;
      /** Successful server publication that produced these candidate definitions. */
      readonly candidate: DevPublicationId;
      /** Complete candidate facts captured from the compiler's checked build. */
      readonly facts: CompiledUpdateFacts;
      /** Canonical captured definitions asset for this publication. */
      readonly definitionsAsset: string;
      /** Exact final-site identity of the Runtime loader's definitions import expression. */
      readonly definitionsImportSiteId: string;
      /** Complete authentic site map for imports in this emitted candidate. */
      readonly nativeImportSites: readonly NativeImportSiteRow[];
      /** Optional compiler-issued proof for this exact base/candidate graph pair. */
      readonly confinement?: CompiledRouteRemountProof;
    }
  | {
      /** Exact wire protocol version accepted by this decoder. */
      readonly protocolVersion: typeof DEVELOPMENT_UPDATE_PROTOCOL_VERSION;
      /** Stable root identity reserved for the served HTML document. */
      readonly root: string;
      /** Live transport identity that must match the receiving connection. */
      readonly connection: string;
      /** Exact asset-attempt identity that produced this reload-only offer. */
      readonly offer: string;
      /** A valid newer offer that cannot be applied by the compatible controller. */
      readonly kind: "reload-only";
      /** Publication the server assumed was accepted before this offer. */
      readonly base: DevPublicationId;
      /** Successful server publication that requires a full navigation. */
      readonly candidate: DevPublicationId;
      /** Closed producer reason; this classification does not grant reload authority. */
      readonly reason:
        | "unknown-types"
        | "project-policy"
        | "incomplete-evidence"
        | "unsafe-evaluation"
        | "definitions-unavailable";
    }
  | {
      /** Exact wire protocol version accepted by this decoder. */
      readonly protocolVersion: typeof DEVELOPMENT_UPDATE_PROTOCOL_VERSION;
      /** Stable root identity reserved for the served HTML document. */
      readonly root: string;
      /** Live transport identity that must match the receiving connection. */
      readonly connection: string;
      /** A resynchronization hint; the actual root must inspect its current publication. */
      readonly kind: "resynchronize";
      /** Latest successful publication known to the server. */
      readonly current: DevPublicationId;
    }
  | {
      /** Exact wire protocol version accepted by this decoder. */
      readonly protocolVersion: typeof DEVELOPMENT_UPDATE_PROTOCOL_VERSION;
      /** Stable root identity reserved for the served HTML document. */
      readonly root: string;
      /** Live transport identity that must match the receiving connection. */
      readonly connection: string;
      /** Definitive fence for the exact publication offer. */
      readonly kind: "revoke";
      /** Exact asset-attempt identity that produced the revoked offer. */
      readonly offer: string;
      /** Publication currently accepted by the receiving root. */
      readonly base: DevPublicationId;
      /** Successful server publication represented by the revoked offer. */
      readonly candidate: DevPublicationId;
      /** Root-scoped positive safe integer assigned to this fence. */
      readonly fence: number;
    };

/** @deprecated The name remains for the existing Runtime barrel; its value is V6 data. */
export type DevelopmentOfferV5 = DevelopmentOfferV6;

/** Private startup inputs that bind development control to the real application root. */
export type DevelopmentRootInitialization<Capabilities extends object = object> =
  | {
      /** Full compatible update mode backed by actual captured root evidence. */
      readonly kind: "compatible";
      /** Stable root identity reserved for the exact HTML document. */
      readonly root: string;
      /** Original asset-attempt identity for this served HTML document. */
      readonly initialAssetAttemptId: string;
      /** Complete initial final-site population for authentic native imports. */
      readonly nativeImportSites: readonly NativeImportSiteRow[];
      /** Original same-origin EventSource endpoint embedded in this document. */
      readonly eventsURL: string;
      /** Same-origin ordered-observation endpoint for this document root. */
      readonly controlURL: string;
      /** Exact publication represented by the installed initial application. */
      readonly publication: DevPublicationId;
      /** Complete initial compiler facts retained for future comparisons. */
      readonly facts: CompiledUpdateFacts;
      /** Physical runtime import closure already loaded by the initial root. */
      readonly runtimeEntry: RetainedRuntimeEntry;
      /** Original capabilities held by that root; candidate definitions cannot replace them. */
      readonly capabilities: RuntimeCapabilities<Capabilities>;
    }
  | {
      /** Reload-only mode when no compatible facts or root capabilities were captured. */
      readonly kind: "authority-only";
      /** Stable root identity reserved for the exact HTML document. */
      readonly root: string;
      /** Original asset-attempt identity for this served HTML document. */
      readonly initialAssetAttemptId: string;
      /** Complete initial final-site population for authentic native imports. */
      readonly nativeImportSites: readonly NativeImportSiteRow[];
      /** Original same-origin EventSource endpoint embedded in this document. */
      readonly eventsURL: string;
      /** Same-origin ordered-observation endpoint for this document root. */
      readonly controlURL: string;
      /** Exact publication represented by the installed initial application. */
      readonly publication: DevPublicationId;
    };

/** Exact receiver kind accepted by the closed V6 control protocol. */
export type DevelopmentOwnerKind = "owner" | "compatible-controller";

/** One exact initial or offered membership tuple for a genuine Runtime receiver. */
export type DevelopmentMembership =
  | {
      readonly kind: "initial";
      readonly installedPublication: DevPublicationId;
      readonly assetAttemptId: string;
    }
  | {
      readonly kind: "offer";
      readonly offer: string;
      readonly base: DevPublicationId;
      readonly candidate: DevPublicationId;
    };

/** Kind-specific V6 Runtime observation, before root ordering and transport are assigned. */
export type DevelopmentControlObservationPayload =
  | {
      readonly kind: "root-mounted";
      readonly installedPublication: DevPublicationId;
      readonly assetAttemptId: string;
    }
  | {
      readonly kind: "offer-result";
      readonly offer: string;
      readonly base: DevPublicationId;
      readonly candidate: DevPublicationId;
      readonly decision: "installed" | "will-not-install";
      readonly installedPublication: DevPublicationId;
      readonly fence?: number;
    }
  | {
      readonly kind: "import-started";
      readonly assetAttemptId: string;
      readonly importId: number;
      readonly siteId: string;
      readonly href: string;
    }
  | {
      readonly kind: "import-settled";
      readonly assetAttemptId: string;
      readonly importId: number;
      readonly outcome: "fulfilled" | "rejected";
    }
  | {
      readonly kind: "owner-register" | "owner-membership";
      readonly ownerId: number;
      readonly ownerKind: DevelopmentOwnerKind;
      readonly membership: DevelopmentMembership;
    }
  | {
      readonly kind: "cleanup-disposition";
      readonly ownerId: number;
      readonly assetAttemptId: string;
      readonly ownerKind: DevelopmentOwnerKind;
      readonly disposition: "not-started" | "pending" | "settled" | "incomplete";
    }
  | {
      readonly kind: "membership-retired";
      readonly ownerId: number;
      readonly ownerKind: DevelopmentOwnerKind;
      readonly assetAttemptId: string;
    }
  | {
      readonly kind: "root-ended";
      readonly initialAssetAttemptId: string;
      readonly installedPublication: DevPublicationId | null;
    };

/** Immutable sequenced body retained locally without the current connection envelope. */
export type DevelopmentControlObservationBodyV6 = DevelopmentControlObservationPayload & {
  readonly protocolVersion: typeof DEVELOPMENT_UPDATE_PROTOCOL_VERSION;
  readonly root: string;
  readonly sequence: number;
};

/** Exact ordered observation sent to the registered control endpoint. */
export type DevelopmentControlObservationV6 = DevelopmentControlObservationBodyV6 & {
  readonly connection: string;
};

/** Exact successful response from one V6 control POST. */
export interface DevelopmentControlAckV6 {
  readonly protocolVersion: typeof DEVELOPMENT_UPDATE_PROTOCOL_VERSION;
  readonly root: string;
  readonly connection: string;
  readonly acknowledgedSequence: number;
}

/** Root-bound development transport handle returned by the existing bootstrap path. */
export interface DevelopmentUpdateHandle {
  /** Connect this root to its development offer stream. */
  connect(eventsURL: URL): void;
}

/** Style references carried by the existing development revision event. */
export interface DevelopmentStyleRevisionPlan {
  /** Current emitted bytes and link metadata for each logical stylesheet. */
  readonly assets: readonly {
    readonly id: string;
    readonly revision: string;
    readonly path: string;
    readonly link?: {
      readonly rel: string;
      readonly media?: string;
      readonly disabled?: boolean;
      readonly title?: string;
      readonly requestAttributes?: Readonly<Record<string, string>>;
    };
  }[];
  /** Styles directly owned by each compiled definition. */
  readonly owners: readonly { readonly ownerId: string; readonly styles: readonly string[] }[];
  /** Ordered stylesheet closure for each generated module entry. */
  readonly entries: readonly { readonly entryId: string; readonly closure: readonly string[] }[];
  /** Ordered style vectors selected by each complete route composition. */
  readonly compositions: readonly {
    readonly compositionId: string;
    readonly entries: readonly string[];
    readonly styles: readonly string[];
  }[];
}

/** Existing CSS revision wrapper; its optional hot update uses the protocol-6 decoder. */
export type DevelopmentStyleRevisionEvent = {
  /** Existing style-revision event discriminator. */
  readonly type: "style-revision";
  /** Exact style topology and asset revisions to prepare against the live root. */
  readonly plan: DevelopmentStyleRevisionPlan;
  /** Optional single-decoder protocol-6 update carried with this CSS revision. */
  readonly hotUpdate?: DevelopmentOfferV6;
};

/** Existing route-source removal notice carried by the development stream. */
export interface DevelopmentSourceRemovalEvent {
  readonly type: "source-removal";
  /** Scanner route identities removed by the successful source update. */
  readonly routeIds: readonly string[];
  /** Whether the root must reload even when routeIds is empty. */
  readonly reloadAll: boolean;
}

/** Separate legacy initialization for reload-only browser and SSR authority. */
export interface DevelopmentAuthorityInitializationV5 {
  readonly kind: "authority-only";
  readonly publication: DevPublicationId;
}

/** Rootless V5 messages carry only publication resynchronization or reload authority. */
export type DevelopmentAuthorityUpdateV5 =
  | {
      readonly protocolVersion: typeof DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION;
      readonly connection: string;
      readonly kind: "resynchronize";
      readonly current: DevPublicationId;
    }
  | {
      readonly protocolVersion: typeof DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION;
      readonly connection: string;
      readonly kind: "reload-only";
      readonly base: DevPublicationId;
      readonly candidate: DevPublicationId;
      readonly reason:
        | "unknown-types"
        | "project-policy"
        | "incomplete-evidence"
        | "unsafe-evaluation"
        | "definitions-unavailable";
    };

/** Closed event set accepted by the legacy authority-only application path. */
export type DevelopmentAuthorityEventV5 =
  | DevelopmentAuthorityUpdateV5
  | { readonly type: "diagnostic"; readonly message: string }
  | DevelopmentSourceRemovalEvent
  | { readonly type: "style-revision"; readonly plan: DevelopmentStyleRevisionPlan }
  | "reload";

/** Inert decoded development event consumed by the actual root-bound handle. */
export type DevelopmentUpdateEvent =
  | DevelopmentOfferV6
  | DevelopmentStyleRevisionEvent
  | DevelopmentSourceRemovalEvent
  | "reload";

type WireRecord = Record<string, unknown>;

const typeEvidenceFailures: readonly TypeEvidenceFailure[] = [
  "checker-error",
  "unsupported-anchor",
  "free-instantiation",
  "inferred-dependency",
  "incomplete-capture",
  "capture-changed",
  "ambiguous-join",
  "nominal-origin",
  "symbol-origin",
  "unsupported-type",
  "limit",
];

const propCategories = ["value", "callback", "binding", "plain"] as const;

const incompatibilityCategories: readonly UpdateIncompatibility[] = [
  "route-contract",
  "props-abi",
  "runtime-abi",
  "hydration",
  "progressive-encoding",
  "unknown",
];

const validDigest = (value: unknown): value is Digest =>
  typeof value === "string" && /^sha256-[0-9a-f]{64}$/.test(value);

function exactWireRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): WireRecord | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) return undefined;

  const allowed = new Set([...required, ...optional]);
  const keys = Reflect.ownKeys(value);

  if (keys.some((key) => typeof key !== "string" || !allowed.has(key))) return undefined;

  const result: WireRecord = Object.create(null);

  for (const key of required)
    if (!Object.prototype.hasOwnProperty.call(value, key)) return undefined;

  for (const key of keys) {
    if (typeof key !== "string") return undefined;

    const property = Object.getOwnPropertyDescriptor(value, key);

    if (
      !property ||
      !property.enumerable ||
      !Object.prototype.hasOwnProperty.call(property, "value")
    )
      return undefined;

    result[key] = property.value;
  }

  return result;
}

function wireVariantHeader(
  value: unknown,
  discriminator: string,
  knownFields: readonly string[],
): WireRecord | undefined {
  return exactWireRecord(
    value,
    [discriminator],
    knownFields.filter((field) => field !== discriminator),
  );
}

function wireArray(
  value: unknown,
  maximumLength = Number.MAX_SAFE_INTEGER,
): readonly unknown[] | undefined {
  if (!Array.isArray(value) || !Number.isSafeInteger(maximumLength) || maximumLength < 0)
    return undefined;

  const length = Object.getOwnPropertyDescriptor(value, "length");

  if (
    !length ||
    !Object.prototype.hasOwnProperty.call(length, "value") ||
    !Number.isSafeInteger(length.value) ||
    (length.value as number) < 0 ||
    (length.value as number) > maximumLength
  )
    return undefined;

  const keys = Reflect.ownKeys(value);

  if (keys.length !== (length.value as number) + 1 || !keys.includes("length")) return undefined;

  const result: unknown[] = [];

  for (let index = 0; index < (length.value as number); index++) {
    const property = Object.getOwnPropertyDescriptor(value, String(index));

    if (
      !property ||
      !property.enumerable ||
      !Object.prototype.hasOwnProperty.call(property, "value")
    )
      return undefined;

    result.push(property.value);
  }

  return result;
}

function wireString(value: unknown): value is string {
  return typeof value === "string";
}

function wireNonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function wireControlString(value: unknown, allowEmpty = false): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_CONTROL_FIELD_CODE_UNITS &&
    (allowEmpty || value.length > 0)
  );
}

function decodeControlPublicationId(value: unknown): DevPublicationId | undefined {
  const record = exactWireRecord(value, ["epoch", "sequence", "buildIdentity"]);

  if (!record || !wireControlString(record.epoch)) return undefined;

  return decodePublicationId(record);
}

function wireNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function wireStringArray(value: unknown): readonly string[] | undefined {
  const items = wireArray(value);

  if (!items || items.some((item) => !wireString(item))) return undefined;

  return Object.freeze([...items]) as readonly string[];
}

function decodePublicationId(value: unknown): DevPublicationId | undefined {
  const record = exactWireRecord(value, ["epoch", "sequence", "buildIdentity"]);

  if (
    !record ||
    !wireNonemptyString(record.epoch) ||
    !Number.isSafeInteger(record.sequence) ||
    (record.sequence as number) < 0 ||
    !validDigest(record.buildIdentity)
  )
    return undefined;

  return Object.freeze({
    epoch: record.epoch,
    sequence: record.sequence as number,
    buildIdentity: record.buildIdentity,
  });
}

/** Decode only the original rootless V5 authority initialization fields. */
export function decodeDevelopmentAuthorityInitializationV5(
  value: unknown,
): DevelopmentAuthorityInitializationV5 | undefined {
  const record = exactWireRecord(value, ["kind", "publication"]);
  const publication = record ? decodePublicationId(record.publication) : undefined;

  if (!record || record.kind !== "authority-only" || !publication) return undefined;

  return Object.freeze({ kind: "authority-only", publication });
}

/** Decode a complete native-site manifest without accepting duplicate site IDs. */
export function decodeNativeImportSites(
  value: unknown,
): readonly NativeImportSiteRow[] | undefined {
  const rows = wireArray(value, MAX_COMPILED_NATIVE_MARKUP_SITES);

  if (!rows) return undefined;

  const siteIds = new Set<string>();
  const decoded: NativeImportSiteRow[] = [];

  for (const value of rows) {
    const record = exactWireRecord(value, ["siteId", "href", "assetAttemptId"]);

    if (
      !record ||
      typeof record.siteId !== "string" ||
      !/^[0-9a-f]{64}$/.test(record.siteId) ||
      !wireNonemptyString(record.href) ||
      !wireNonemptyString(record.assetAttemptId) ||
      siteIds.has(record.siteId)
    )
      return undefined;

    siteIds.add(record.siteId);
    decoded.push(
      Object.freeze({
        siteId: record.siteId,
        href: record.href,
        assetAttemptId: record.assetAttemptId,
      }),
    );
  }

  return Object.freeze(decoded);
}

function decodeDevelopmentMembership(value: unknown): DevelopmentMembership | undefined {
  const header = wireVariantHeader(value, "kind", [
    "kind",
    "installedPublication",
    "assetAttemptId",
    "offer",
    "base",
    "candidate",
  ]);

  if (header?.kind === "initial") {
    const record = exactWireRecord(value, ["kind", "installedPublication", "assetAttemptId"]);
    const installedPublication = record
      ? decodeControlPublicationId(record.installedPublication)
      : undefined;

    if (!record || !installedPublication || !wireControlString(record.assetAttemptId))
      return undefined;

    return Object.freeze({
      kind: "initial",
      installedPublication,
      assetAttemptId: record.assetAttemptId,
    });
  }

  if (header?.kind === "offer") {
    const record = exactWireRecord(value, ["kind", "offer", "base", "candidate"]);
    const base = record ? decodeControlPublicationId(record.base) : undefined;
    const candidate = record ? decodeControlPublicationId(record.candidate) : undefined;

    if (!record || !wireControlString(record.offer) || !base || !candidate) return undefined;

    return Object.freeze({ kind: "offer", offer: record.offer, base, candidate });
  }

  return undefined;
}

/** Decode one exact kind-specific control payload before root sequencing. */
export function decodeDevelopmentControlPayload(
  value: unknown,
): DevelopmentControlObservationPayload | undefined {
  try {
    const header = wireVariantHeader(value, "kind", [
      "kind",
      "installedPublication",
      "assetAttemptId",
      "offer",
      "base",
      "candidate",
      "decision",
      "fence",
      "importId",
      "siteId",
      "href",
      "outcome",
      "ownerId",
      "ownerKind",
      "membership",
      "disposition",
      "initialAssetAttemptId",
    ]);

    if (header?.kind === "root-mounted") {
      const record = exactWireRecord(value, ["kind", "installedPublication", "assetAttemptId"]);
      const installedPublication = record
        ? decodeControlPublicationId(record.installedPublication)
        : undefined;

      if (!record || !installedPublication || !wireControlString(record.assetAttemptId))
        return undefined;

      return Object.freeze({
        kind: "root-mounted",
        installedPublication,
        assetAttemptId: record.assetAttemptId,
      });
    }

    if (header?.kind === "offer-result") {
      const record = exactWireRecord(
        value,
        ["kind", "offer", "base", "candidate", "decision", "installedPublication"],
        ["fence"],
      );
      const base = record ? decodeControlPublicationId(record.base) : undefined;
      const candidate = record ? decodeControlPublicationId(record.candidate) : undefined;
      const installedPublication = record
        ? decodeControlPublicationId(record.installedPublication)
        : undefined;

      if (
        !record ||
        !wireControlString(record.offer) ||
        !base ||
        !candidate ||
        !installedPublication ||
        (record.decision !== "installed" && record.decision !== "will-not-install") ||
        (Object.prototype.hasOwnProperty.call(record, "fence") &&
          (!Number.isSafeInteger(record.fence) || (record.fence as number) <= 0))
      )
        return undefined;

      return Object.freeze({
        kind: "offer-result",
        offer: record.offer,
        base,
        candidate,
        decision: record.decision,
        installedPublication,
        ...(Object.prototype.hasOwnProperty.call(record, "fence")
          ? { fence: record.fence as number }
          : {}),
      });
    }

    if (header?.kind === "import-started") {
      const record = exactWireRecord(value, [
        "kind",
        "assetAttemptId",
        "importId",
        "siteId",
        "href",
      ]);

      if (
        !record ||
        !wireControlString(record.assetAttemptId) ||
        !Number.isSafeInteger(record.importId) ||
        (record.importId as number) <= 0 ||
        typeof record.siteId !== "string" ||
        !/^[0-9a-f]{64}$/.test(record.siteId) ||
        !wireControlString(record.href)
      )
        return undefined;

      return Object.freeze({
        kind: "import-started",
        assetAttemptId: record.assetAttemptId,
        importId: record.importId as number,
        siteId: record.siteId,
        href: record.href,
      });
    }

    if (header?.kind === "import-settled") {
      const record = exactWireRecord(value, ["kind", "assetAttemptId", "importId", "outcome"]);

      if (
        !record ||
        !wireControlString(record.assetAttemptId) ||
        !Number.isSafeInteger(record.importId) ||
        (record.importId as number) <= 0 ||
        (record.outcome !== "fulfilled" && record.outcome !== "rejected")
      )
        return undefined;

      return Object.freeze({
        kind: "import-settled",
        assetAttemptId: record.assetAttemptId,
        importId: record.importId as number,
        outcome: record.outcome,
      });
    }

    if (header?.kind === "owner-register" || header?.kind === "owner-membership") {
      const record = exactWireRecord(value, ["kind", "ownerId", "ownerKind", "membership"]);
      const membership = record ? decodeDevelopmentMembership(record.membership) : undefined;

      if (
        !record ||
        !Number.isSafeInteger(record.ownerId) ||
        (record.ownerId as number) <= 0 ||
        (record.ownerKind !== "owner" && record.ownerKind !== "compatible-controller") ||
        !membership
      )
        return undefined;

      return Object.freeze({
        kind: header.kind,
        ownerId: record.ownerId as number,
        ownerKind: record.ownerKind,
        membership,
      });
    }

    if (header?.kind === "cleanup-disposition") {
      const record = exactWireRecord(value, [
        "kind",
        "ownerId",
        "assetAttemptId",
        "ownerKind",
        "disposition",
      ]);

      if (
        !record ||
        !Number.isSafeInteger(record.ownerId) ||
        (record.ownerId as number) <= 0 ||
        !wireControlString(record.assetAttemptId) ||
        (record.ownerKind !== "owner" && record.ownerKind !== "compatible-controller") ||
        !["not-started", "pending", "settled", "incomplete"].includes(record.disposition as string)
      )
        return undefined;

      return Object.freeze({
        kind: "cleanup-disposition",
        ownerId: record.ownerId as number,
        assetAttemptId: record.assetAttemptId,
        ownerKind: record.ownerKind,
        disposition: record.disposition as "not-started" | "pending" | "settled" | "incomplete",
      });
    }

    if (header?.kind === "membership-retired") {
      const record = exactWireRecord(value, ["kind", "ownerId", "ownerKind", "assetAttemptId"]);

      if (
        !record ||
        !Number.isSafeInteger(record.ownerId) ||
        (record.ownerId as number) <= 0 ||
        (record.ownerKind !== "owner" && record.ownerKind !== "compatible-controller") ||
        !wireControlString(record.assetAttemptId)
      )
        return undefined;

      return Object.freeze({
        kind: "membership-retired",
        ownerId: record.ownerId as number,
        ownerKind: record.ownerKind,
        assetAttemptId: record.assetAttemptId,
      });
    }

    if (header?.kind === "root-ended") {
      const record = exactWireRecord(value, [
        "kind",
        "initialAssetAttemptId",
        "installedPublication",
      ]);

      if (!record || !wireControlString(record.initialAssetAttemptId)) return undefined;

      if (record.installedPublication === null)
        return Object.freeze({
          kind: "root-ended",
          initialAssetAttemptId: record.initialAssetAttemptId,
          installedPublication: null,
        });

      const installedPublication = decodeControlPublicationId(record.installedPublication);

      if (!installedPublication) return undefined;

      return Object.freeze({
        kind: "root-ended",
        initialAssetAttemptId: record.initialAssetAttemptId,
        installedPublication,
      });
    }

    return undefined;
  } catch {
    return undefined;
  }
}

/** Decode one complete V6 control observation with its exact root sequence and envelope. */
export function decodeDevelopmentControlObservation(
  value: unknown,
): DevelopmentControlObservationV6 | undefined {
  try {
    const header = exactWireRecord(
      value,
      ["protocolVersion", "root", "connection", "sequence", "kind"],
      [
        "installedPublication",
        "assetAttemptId",
        "offer",
        "base",
        "candidate",
        "decision",
        "fence",
        "importId",
        "siteId",
        "href",
        "outcome",
        "ownerId",
        "ownerKind",
        "membership",
        "disposition",
        "initialAssetAttemptId",
      ],
    );

    if (
      !header ||
      header.protocolVersion !== DEVELOPMENT_UPDATE_PROTOCOL_VERSION ||
      !wireControlString(header.root) ||
      !wireControlString(header.connection) ||
      !Number.isSafeInteger(header.sequence) ||
      (header.sequence as number) <= 0
    )
      return undefined;

    const payloadValue = Object.create(null) as WireRecord;

    for (const key of Reflect.ownKeys(header)) {
      if (
        typeof key === "string" &&
        key !== "protocolVersion" &&
        key !== "root" &&
        key !== "connection" &&
        key !== "sequence"
      )
        payloadValue[key] = header[key];
    }

    const payload = decodeDevelopmentControlPayload(payloadValue);

    if (!payload) return undefined;

    return Object.freeze({
      protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
      root: header.root,
      connection: header.connection,
      sequence: header.sequence as number,
      ...payload,
    }) as DevelopmentControlObservationV6;
  } catch {
    return undefined;
  }
}

/** Decode the exact V6 successful control response; the sender checks its active prefix. */
export function decodeDevelopmentControlAck(value: unknown): DevelopmentControlAckV6 | undefined {
  try {
    const record = exactWireRecord(value, [
      "protocolVersion",
      "root",
      "connection",
      "acknowledgedSequence",
    ]);

    if (
      !record ||
      record.protocolVersion !== DEVELOPMENT_UPDATE_PROTOCOL_VERSION ||
      !wireControlString(record.root) ||
      !wireControlString(record.connection) ||
      !Number.isSafeInteger(record.acknowledgedSequence) ||
      (record.acknowledgedSequence as number) < 0
    )
      return undefined;

    return Object.freeze({
      protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
      root: record.root,
      connection: record.connection,
      acknowledgedSequence: record.acknowledgedSequence as number,
    });
  } catch {
    return undefined;
  }
}

function parseDuplicateSafeJson(text: string): unknown | undefined {
  let offset = 0;

  const skipWhitespace = (): void => {
    while (
      text[offset] === " " ||
      text[offset] === "\t" ||
      text[offset] === "\n" ||
      text[offset] === "\r"
    )
      offset++;
  };

  const parseString = (): string | undefined => {
    if (text[offset] !== '"') return undefined;

    const start = offset++;

    while (offset < text.length) {
      const code = text.charCodeAt(offset++);

      if (code === 0x22) {
        try {
          const value: unknown = nativeProtocolJsonParse(text.slice(start, offset));

          return typeof value === "string" ? value : undefined;
        } catch {
          return undefined;
        }
      }

      if (code === 0x5c) offset++;
    }

    return undefined;
  };

  const parseValue = (depth: number): unknown | undefined => {
    skipWhitespace();

    if (text[offset] === '"') return parseString();

    if (text[offset] === "{") {
      offset++;
      skipWhitespace();
      const result = Object.create(null) as Record<string, unknown>;
      const keys = new Set<string>();

      if (text[offset] === "}") {
        offset++;
        return result;
      }

      while (offset < text.length) {
        skipWhitespace();
        const key = parseString();

        if (key === undefined || keys.has(key)) return undefined;
        keys.add(key);
        skipWhitespace();
        if (text[offset++] !== ":") return undefined;

        const value = parseValue(depth + 1);

        if (value === undefined) return undefined;
        result[key] = value;
        skipWhitespace();
        const separator = text[offset++];

        if (separator === "}") return result;
        if (separator !== ",") return undefined;
      }

      return undefined;
    }

    if (text[offset] === "[") {
      offset++;
      skipWhitespace();
      const result: unknown[] = [];

      if (text[offset] === "]") {
        offset++;
        return result;
      }

      while (offset < text.length) {
        const value = parseValue(depth + 1);

        if (value === undefined) return undefined;
        result.push(value);
        skipWhitespace();
        const separator = text[offset++];

        if (separator === "]") return result;
        if (separator !== ",") return undefined;
      }

      return undefined;
    }

    for (const [literal, value] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ] as const) {
      if (text.startsWith(literal, offset)) {
        offset += literal.length;
        return value;
      }
    }

    const number = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(offset));

    if (!number) return undefined;

    offset += number[0].length;
    const value = Number(number[0]);

    return Number.isFinite(value) ? value : undefined;
  };

  const value = parseValue(0);

  if (value === undefined) return undefined;
  skipWhitespace();

  return offset === text.length ? value : undefined;
}

function decodeBoundedDuplicateSafeJson(
  bytes: Uint8Array,
  maximumBytes: number,
): unknown | undefined {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > maximumBytes)
    return undefined;

  try {
    const text = new nativeProtocolTextDecoder("utf-8", { fatal: true }).decode(bytes);

    return parseDuplicateSafeJson(text);
  } catch {
    return undefined;
  }
}

/** Decode one native EventSource frame without discarding duplicate JSON object keys. */
export function decodeDevelopmentEventText(text: string): DevelopmentUpdateEvent | undefined {
  if (typeof text !== "string") return undefined;

  let value: unknown;

  try {
    value = parseDuplicateSafeJson(text);
  } catch {
    return undefined;
  }

  return value === undefined ? undefined : decodeDevelopmentEvent(value);
}

/** @internal Read only the current V5 connection's stylesheet transition from its SSE ID. */
export function decodeDevelopmentStyleTransitionV5(
  id: string,
  connection: string,
): { readonly base: DevPublicationId; readonly candidate: DevPublicationId } | undefined {
  if (
    typeof id !== "string" ||
    !id ||
    id.length > 1024 ||
    id.includes("\r") ||
    id.includes("\n") ||
    id.includes("\0")
  )
    return undefined;

  if (
    typeof connection !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(connection)
  )
    return undefined;

  try {
    const record = exactWireRecord(parseDuplicateSafeJson(id), [
      "protocolVersion",
      "connection",
      "base",
      "candidate",
    ]);

    if (
      !record ||
      record.protocolVersion !== DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION ||
      record.connection !== connection
    )
      return undefined;

    const base = decodePublicationId(record.base);
    const candidate = decodePublicationId(record.candidate);

    if (
      !base ||
      !candidate ||
      base.epoch !== candidate.epoch ||
      candidate.sequence !== base.sequence + 1
    )
      return undefined;

    return Object.freeze({ base, candidate });
  } catch {
    return undefined;
  }
}

function decodeDevelopmentAuthorityUpdateV5(
  value: unknown,
): DevelopmentAuthorityUpdateV5 | undefined {
  const header = exactWireRecord(
    value,
    ["protocolVersion", "connection", "kind"],
    ["current", "base", "candidate", "reason"],
  );

  if (
    !header ||
    header.protocolVersion !== DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION ||
    typeof header.connection !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      header.connection,
    )
  )
    return undefined;

  if (header.kind === "resynchronize") {
    const record = exactWireRecord(value, ["protocolVersion", "connection", "kind", "current"]);
    const current = record ? decodePublicationId(record.current) : undefined;

    if (!record || !current) return undefined;

    return Object.freeze({
      protocolVersion: DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION,
      connection: record.connection as string,
      kind: "resynchronize",
      current,
    });
  }

  if (header.kind === "reload-only") {
    const record = exactWireRecord(value, [
      "protocolVersion",
      "connection",
      "kind",
      "base",
      "candidate",
      "reason",
    ]);
    const base = record ? decodePublicationId(record.base) : undefined;
    const candidate = record ? decodePublicationId(record.candidate) : undefined;
    const reasons = [
      "unknown-types",
      "project-policy",
      "incomplete-evidence",
      "unsafe-evaluation",
      "definitions-unavailable",
    ] as const;

    if (
      !record ||
      !base ||
      !candidate ||
      !reasons.includes(record.reason as (typeof reasons)[number])
    )
      return undefined;

    return Object.freeze({
      protocolVersion: DEVELOPMENT_AUTHORITY_PROTOCOL_VERSION,
      connection: record.connection as string,
      kind: "reload-only",
      base,
      candidate,
      reason: record.reason as (typeof reasons)[number],
    });
  }

  return undefined;
}

/** Decode only the rootless V5 authority stream and its existing non-authority events. */
export function decodeDevelopmentAuthorityEventTextV5(
  text: string,
): DevelopmentAuthorityEventV5 | undefined {
  if (typeof text !== "string") return undefined;

  let value: unknown;

  try {
    value = parseDuplicateSafeJson(text);
  } catch {
    return undefined;
  }

  if (value === undefined) return undefined;
  if (value === "reload") return value;

  // A failed build sends a JSON string and leaves the served publication unchanged.
  if (typeof value === "string" && value.length > 0)
    return Object.freeze({ type: "diagnostic", message: value });

  const update = decodeDevelopmentAuthorityUpdateV5(value);

  if (update) return update;

  const event = decodeDevelopmentEvent(value);

  if (!event || typeof event === "string" || !("type" in event)) return undefined;
  if (event.type === "source-removal") return event;

  if (event.type === "style-revision" && !Object.hasOwn(event, "hotUpdate"))
    return Object.freeze({ type: "style-revision", plan: event.plan });

  return undefined;
}

/** Decode bounded raw V6 control bytes while rejecting duplicate keys at every object depth. */
export function decodeDevelopmentControlObservationBytes(
  bytes: Uint8Array,
): DevelopmentControlObservationV6 | undefined {
  const value = decodeBoundedDuplicateSafeJson(bytes, DEVELOPMENT_CONTROL_POST_MAX_BYTES);

  return value === undefined ? undefined : decodeDevelopmentControlObservation(value);
}

/** Decode bounded raw V6 acknowledgement bytes while rejecting duplicate keys at every object depth. */
export function decodeDevelopmentControlAckBytes(
  bytes: Uint8Array,
): DevelopmentControlAckV6 | undefined {
  const value = decodeBoundedDuplicateSafeJson(bytes, DEVELOPMENT_CONTROL_ACK_MAX_BYTES);

  return value === undefined ? undefined : decodeDevelopmentControlAck(value);
}

function decodeTypeEvidence(value: unknown): CompiledTypeEvidence | undefined {
  const header = wireVariantHeader(value, "kind", [
    "kind",
    "schema",
    "algorithm",
    "digest",
    "queryDigest",
    "inputsDigest",
    "reason",
  ]);

  if (!header) return undefined;

  if (header.kind === "structural") {
    const record = exactWireRecord(value, ["kind", "schema", "algorithm", "digest"]);

    if (
      !record ||
      record.schema !== 1 ||
      (record.algorithm !== "ts-shape-v1" && record.algorithm !== "hir-state-primitive-v1") ||
      !validDigest(record.digest)
    )
      return undefined;

    return Object.freeze({
      kind: "structural",
      schema: 1,
      algorithm: record.algorithm,
      digest: record.digest,
    });
  }

  if (header.kind === "unchanged-inputs") {
    const record = exactWireRecord(value, [
      "kind",
      "schema",
      "algorithm",
      "queryDigest",
      "inputsDigest",
    ]);

    if (
      !record ||
      record.schema !== 1 ||
      record.algorithm !== "closed-type-inputs-v1" ||
      !validDigest(record.queryDigest) ||
      !validDigest(record.inputsDigest)
    )
      return undefined;

    return Object.freeze({
      kind: "unchanged-inputs",
      schema: 1,
      algorithm: "closed-type-inputs-v1",
      queryDigest: record.queryDigest,
      inputsDigest: record.inputsDigest,
    });
  }

  if (header.kind === "unproved") {
    const record = exactWireRecord(value, ["kind", "reason"]);

    if (!record || !typeEvidenceFailures.includes(record.reason as TypeEvidenceFailure))
      return undefined;

    return Object.freeze({ kind: "unproved", reason: record.reason as TypeEvidenceFailure });
  }

  return undefined;
}

function decodePropsEvidence(value: unknown): CompiledPropsEvidence | undefined {
  const header = wireVariantHeader(value, "kind", ["kind", "entries", "reason"]);

  if (!header) return undefined;

  if (header.kind === "none")
    return exactWireRecord(value, ["kind"]) ? Object.freeze({ kind: "none" }) : undefined;

  if (header.kind === "unproved") {
    const record = exactWireRecord(value, ["kind", "reason"]);

    if (!record || !typeEvidenceFailures.includes(record.reason as TypeEvidenceFailure))
      return undefined;

    return Object.freeze({ kind: "unproved", reason: record.reason as TypeEvidenceFailure });
  }

  if (header.kind !== "props") return undefined;

  const record = exactWireRecord(value, ["kind", "entries"]);
  const rawEntries = record ? wireArray(record.entries) : undefined;

  if (!record || !rawEntries) return undefined;

  const entries: CompiledPropEvidence[] = [];
  let previousName: string | undefined;

  for (const rawEntry of rawEntries) {
    const entry = exactWireRecord(
      rawEntry,
      ["name", "category", "optional", "mappedType"],
      ["authoredType"],
    );

    if (
      !entry ||
      !wireNonemptyString(entry.name) ||
      !propCategories.includes(entry.category as (typeof propCategories)[number]) ||
      typeof entry.optional !== "boolean" ||
      (previousName !== undefined && previousName >= entry.name)
    )
      return undefined;

    const mappedType = decodeTypeEvidence(entry.mappedType);
    const authoredType = Object.prototype.hasOwnProperty.call(entry, "authoredType")
      ? decodeTypeEvidence(entry.authoredType)
      : undefined;

    if (
      !mappedType ||
      (Object.prototype.hasOwnProperty.call(entry, "authoredType") && !authoredType)
    )
      return undefined;

    entries.push(
      Object.freeze({
        name: entry.name,
        category: entry.category as CompiledPropEvidence["category"],
        optional: entry.optional,
        mappedType,
        ...(authoredType ? { authoredType } : {}),
      }),
    );
    previousName = entry.name;
  }

  return Object.freeze({ kind: "props", entries: Object.freeze(entries) });
}

function decodeNativeMarkupEvidence(
  value: unknown,
  remainingSiteBudget: number,
): CompiledNativeMarkupEvidence | undefined {
  const header = wireVariantHeader(value, "kind", ["kind", "reason", "entries"]);

  if (!header) return undefined;

  if (header.kind === "none")
    return exactWireRecord(value, ["kind"]) ? Object.freeze({ kind: "none" }) : undefined;

  if (header.kind === "unproved") {
    const record = exactWireRecord(value, ["kind", "reason"]);

    if (!record || !typeEvidenceFailures.includes(record.reason as TypeEvidenceFailure))
      return undefined;

    return Object.freeze({ kind: "unproved", reason: record.reason as TypeEvidenceFailure });
  }

  if (header.kind !== "sites") return undefined;

  const record = exactWireRecord(value, ["kind", "entries"]);
  const rawEntries = record
    ? wireArray(record.entries, Math.min(MAX_COMPILED_NATIVE_MARKUP_SITES, remainingSiteBudget))
    : undefined;

  if (
    !record ||
    !rawEntries ||
    rawEntries.length === 0 ||
    rawEntries.length > MAX_COMPILED_NATIVE_MARKUP_SITES
  )
    return undefined;

  const entries: { operation: string; valueType: CompiledTypeEvidence }[] = [];
  let previousOperation: string | undefined;

  for (const rawEntry of rawEntries) {
    const entry = exactWireRecord(rawEntry, ["operation", "valueType"]);
    const valueType = entry ? decodeTypeEvidence(entry.valueType) : undefined;

    if (
      !entry ||
      !wireNonemptyString(entry.operation) ||
      entry.operation.length > MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH ||
      (previousOperation !== undefined && previousOperation >= entry.operation) ||
      !valueType
    )
      return undefined;

    entries.push(Object.freeze({ operation: entry.operation, valueType }));
    previousOperation = entry.operation;
  }

  return Object.freeze({ kind: "sites", entries: Object.freeze(entries) });
}

function decodeRootPolicyEvidence(value: unknown): CompiledRootPolicyEvidence | undefined {
  const header = wireVariantHeader(value, "kind", ["kind", "reason", "policy", "generatedAssets"]);

  if (!header) return undefined;

  if (header.kind === "unproved") {
    const record = exactWireRecord(value, ["kind", "reason"]);

    if (!record || (record.reason !== "missing-policy" && record.reason !== "policy-join"))
      return undefined;

    return Object.freeze({ kind: "unproved", reason: record.reason });
  }

  if (header.kind !== "resolved") return undefined;

  const record = exactWireRecord(value, ["kind", "policy", "generatedAssets"]);
  const policy = record
    ? exactWireRecord(record.policy, ["allowUnsafeEmbed", "channelDefaults"])
    : undefined;
  const defaults = policy
    ? exactWireRecord(policy.channelDefaults, ["sendTimeoutMs", "maxPendingSends"])
    : undefined;
  const generatedAssets: ResolvedGeneratedAssets | undefined = record
    ? readResolvedGeneratedAssets(record.generatedAssets)
    : undefined;

  if (
    !policy ||
    typeof policy.allowUnsafeEmbed !== "boolean" ||
    !defaults ||
    typeof defaults.sendTimeoutMs !== "number" ||
    !Number.isFinite(defaults.sendTimeoutMs) ||
    defaults.sendTimeoutMs <= 0 ||
    !Number.isSafeInteger(defaults.maxPendingSends) ||
    (defaults.maxPendingSends as number) <= 0 ||
    !generatedAssets
  )
    return undefined;

  return Object.freeze({
    kind: "resolved",
    policy: Object.freeze({
      allowUnsafeEmbed: policy.allowUnsafeEmbed,
      channelDefaults: Object.freeze({
        sendTimeoutMs: defaults.sendTimeoutMs,
        maxPendingSends: defaults.maxPendingSends as number,
      }),
    }),
    generatedAssets,
  });
}

function decodeCompatibleComponent(
  value: unknown,
  remainingNativeMarkupSiteBudget: number,
): CompiledCompatibleComponentFacts | undefined {
  const record = exactWireRecord(value, [
    "preservation",
    "ownerHash",
    "nativeHash",
    "captureHash",
    "rebindHash",
    "props",
    "nativeMarkup",
    "stateSlots",
    "effects",
  ]);

  if (
    !record ||
    !wireNonemptyString(record.preservation) ||
    !wireNonemptyString(record.ownerHash) ||
    !wireNonemptyString(record.nativeHash) ||
    !wireNonemptyString(record.captureHash) ||
    !wireNonemptyString(record.rebindHash)
  )
    return undefined;

  const props = decodePropsEvidence(record.props);
  const nativeMarkup = decodeNativeMarkupEvidence(
    record.nativeMarkup,
    remainingNativeMarkupSiteBudget,
  );
  const rawSlots = wireArray(record.stateSlots);
  const rawEffects = wireArray(record.effects);

  if (!props || !nativeMarkup || !rawSlots || !rawEffects) return undefined;

  const stateSlots: CompiledCompatibleStateFacts[] = [];

  for (const rawSlot of rawSlots) {
    const slot = exactWireRecord(rawSlot, [
      "preservation",
      "originHash",
      "configurationHash",
      "valueType",
      "initializerHash",
    ]);

    if (
      !slot ||
      !wireNonemptyString(slot.preservation) ||
      !wireNonemptyString(slot.originHash) ||
      !wireNonemptyString(slot.configurationHash) ||
      !wireNonemptyString(slot.initializerHash)
    )
      return undefined;

    const valueType = decodeTypeEvidence(slot.valueType);

    if (!valueType) return undefined;

    stateSlots.push(
      Object.freeze({
        preservation: slot.preservation,
        originHash: slot.originHash,
        configurationHash: slot.configurationHash,
        valueType,
        initializerHash: slot.initializerHash,
      }),
    );
  }

  const effects: CompiledCompatibleEffectFacts[] = [];

  for (const rawEffect of rawEffects) {
    const effect = exactWireRecord(rawEffect, ["preservation", "scopeHash", "transitiveHash"]);

    if (
      !effect ||
      !wireNonemptyString(effect.preservation) ||
      !wireNonemptyString(effect.scopeHash) ||
      !wireNonemptyString(effect.transitiveHash)
    )
      return undefined;

    effects.push(
      Object.freeze({
        preservation: effect.preservation,
        scopeHash: effect.scopeHash,
        transitiveHash: effect.transitiveHash,
      }),
    );
  }

  return Object.freeze({
    preservation: record.preservation,
    ownerHash: record.ownerHash,
    nativeHash: record.nativeHash,
    captureHash: record.captureHash,
    rebindHash: record.rebindHash,
    props,
    nativeMarkup,
    stateSlots: Object.freeze(stateSlots),
    effects: Object.freeze(effects),
  });
}

function decodeComposition(value: unknown): CompiledRouteCompositionFacts | undefined {
  const record = exactWireRecord(value, [
    "identity",
    "routeId",
    "contractHash",
    "admissionHash",
    "roles",
  ]);
  const rawRoles = record ? wireArray(record.roles) : undefined;

  if (
    !record ||
    !wireNonemptyString(record.identity) ||
    !wireNonemptyString(record.routeId) ||
    !wireNonemptyString(record.contractHash) ||
    !wireNullableString(record.admissionHash) ||
    !rawRoles
  )
    return undefined;

  const roles: CompiledRouteCompositionFacts["roles"][number][] = [];

  for (const rawRole of rawRoles) {
    const role = exactWireRecord(rawRole, ["slot", "nodeId", "component"]);

    if (
      !role ||
      !wireNonemptyString(role.slot) ||
      !wireNonemptyString(role.nodeId) ||
      !wireNonemptyString(role.component)
    )
      return undefined;

    roles.push(Object.freeze({ slot: role.slot, nodeId: role.nodeId, component: role.component }));
  }

  return Object.freeze({
    identity: record.identity,
    routeId: record.routeId,
    contractHash: record.contractHash,
    admissionHash: record.admissionHash,
    roles: Object.freeze(roles),
  });
}

function decodeUpdateFacts(value: unknown): CompiledUpdateFacts | undefined {
  const record = exactWireRecord(value, [
    "version",
    "revision",
    "evaluationSafe",
    "requiredCss",
    "components",
    "updateVersion",
    "graphHash",
    "runtimeAbi",
    "hydrationAbi",
    "progressiveEncodingAbi",
    "styleTopologyHash",
    "projectPolicy",
    "compositions",
  ]);
  const rawComponents = record ? wireArray(record.components) : undefined;
  const requiredCss = record ? wireStringArray(record.requiredCss) : undefined;
  const rawCompositions = record ? wireArray(record.compositions) : undefined;

  if (
    !record ||
    record.version !== 3 ||
    record.updateVersion !== 5 ||
    !wireNonemptyString(record.revision) ||
    typeof record.evaluationSafe !== "boolean" ||
    !requiredCss ||
    !wireNonemptyString(record.graphHash) ||
    !wireNullableString(record.runtimeAbi) ||
    !wireNullableString(record.hydrationAbi) ||
    !wireNullableString(record.progressiveEncodingAbi) ||
    !wireNullableString(record.styleTopologyHash) ||
    !rawComponents ||
    !rawCompositions
  )
    return undefined;

  const components: CompiledCompatibleComponentFacts[] = [];
  const componentPreservations = new Set<string>();
  let nativeMarkupSiteCount = 0;

  for (const rawComponent of rawComponents) {
    const component = decodeCompatibleComponent(
      rawComponent,
      MAX_COMPILED_NATIVE_MARKUP_SITES - nativeMarkupSiteCount,
    );

    if (!component || componentPreservations.has(component.preservation)) return undefined;

    componentPreservations.add(component.preservation);

    if (component.nativeMarkup.kind === "sites") {
      nativeMarkupSiteCount += component.nativeMarkup.entries.length;

      if (nativeMarkupSiteCount > MAX_COMPILED_NATIVE_MARKUP_SITES) return undefined;
    }

    components.push(component);
  }

  const compositions: CompiledRouteCompositionFacts[] = [];

  for (const rawComposition of rawCompositions) {
    const composition = decodeComposition(rawComposition);

    if (!composition) return undefined;

    compositions.push(composition);
  }

  const projectPolicy = decodeRootPolicyEvidence(record.projectPolicy);

  if (!projectPolicy) return undefined;

  return Object.freeze({
    version: 3,
    revision: record.revision,
    evaluationSafe: record.evaluationSafe,
    requiredCss,
    components: Object.freeze(components),
    updateVersion: 5,
    graphHash: record.graphHash,
    runtimeAbi: record.runtimeAbi,
    hydrationAbi: record.hydrationAbi,
    progressiveEncodingAbi: record.progressiveEncodingAbi,
    styleTopologyHash: record.styleTopologyHash,
    projectPolicy,
    compositions: Object.freeze(compositions),
  });
}

/** Decode complete protocol facts for initial roots or update offers using the same strict reader. */
export function decodeDevelopmentFacts(value: unknown): CompiledUpdateFacts | undefined {
  try {
    return decodeUpdateFacts(value);
  } catch {
    return undefined;
  }
}

function decodeRuntimeEntry(value: unknown): RetainedRuntimeEntry | undefined {
  const record = exactWireRecord(value, ["asset", "closureHash"]);

  if (!record || !wireNonemptyString(record.asset) || !wireNonemptyString(record.closureHash))
    return undefined;

  return Object.freeze({ asset: record.asset, closureHash: record.closureHash });
}

function decodeLocalRuntimeCapabilities<Capabilities extends object>(
  value: unknown,
): RuntimeCapabilities<Capabilities> | undefined {
  const record = exactWireRecord(value, ["runtime"], ["styles"]);
  const runtime = record?.runtime;
  const styles = record?.styles;

  if (
    !record ||
    runtime === null ||
    (typeof runtime !== "object" && typeof runtime !== "function") ||
    (styles !== undefined &&
      (styles === null || (typeof styles !== "object" && typeof styles !== "function")))
  )
    return undefined;

  return value as RuntimeCapabilities<Capabilities>;
}

function decodeSameOriginInitializationURL(value: unknown, documentURL: URL): string | undefined {
  if (!wireNonemptyString(value)) return undefined;

  const endpoint = new URL(value, documentURL);

  if (documentURL.origin === "null" || endpoint.origin !== documentURL.origin) return undefined;

  return endpoint.href;
}

/** Decode one exact managed V6 initializer before Runtime state or authored loaders are created. */
export function decodeDevelopmentRootInitializationV6<Capabilities extends object = object>(
  value: unknown,
  documentURL: string,
): DevelopmentRootInitialization<Capabilities> | undefined {
  try {
    const base = new URL(documentURL);
    const header = exactWireRecord(
      value,
      ["kind"],
      [
        "root",
        "initialAssetAttemptId",
        "nativeImportSites",
        "eventsURL",
        "controlURL",
        "publication",
        "facts",
        "runtimeEntry",
        "capabilities",
      ],
    );

    if (!header) return undefined;

    if (header.kind === "authority-only") {
      const record = exactWireRecord(value, [
        "kind",
        "root",
        "initialAssetAttemptId",
        "nativeImportSites",
        "eventsURL",
        "controlURL",
        "publication",
      ]);
      const nativeImportSites = record
        ? decodeNativeImportSites(record.nativeImportSites)
        : undefined;
      const publication = record ? decodePublicationId(record.publication) : undefined;
      const eventsURL = record
        ? decodeSameOriginInitializationURL(record.eventsURL, base)
        : undefined;
      const controlURL = record
        ? decodeSameOriginInitializationURL(record.controlURL, base)
        : undefined;

      if (
        !record ||
        !wireNonemptyString(record.root) ||
        !wireNonemptyString(record.initialAssetAttemptId) ||
        !nativeImportSites ||
        nativeImportSites.some((site) => site.assetAttemptId !== record.initialAssetAttemptId) ||
        !eventsURL ||
        !controlURL ||
        !publication
      )
        return undefined;

      return Object.freeze({
        kind: "authority-only",
        root: record.root,
        initialAssetAttemptId: record.initialAssetAttemptId,
        nativeImportSites,
        eventsURL,
        controlURL,
        publication,
      });
    }

    if (header.kind !== "compatible") return undefined;

    const record = exactWireRecord(value, [
      "kind",
      "root",
      "initialAssetAttemptId",
      "nativeImportSites",
      "eventsURL",
      "controlURL",
      "publication",
      "facts",
      "runtimeEntry",
      "capabilities",
    ]);
    const nativeImportSites = record
      ? decodeNativeImportSites(record.nativeImportSites)
      : undefined;
    const publication = record ? decodePublicationId(record.publication) : undefined;
    const facts = record ? decodeDevelopmentFacts(record.facts) : undefined;
    const runtimeEntry = record ? decodeRuntimeEntry(record.runtimeEntry) : undefined;
    const capabilities = record
      ? decodeLocalRuntimeCapabilities<Capabilities>(record.capabilities)
      : undefined;
    const eventsURL = record
      ? decodeSameOriginInitializationURL(record.eventsURL, base)
      : undefined;
    const controlURL = record
      ? decodeSameOriginInitializationURL(record.controlURL, base)
      : undefined;

    if (
      !record ||
      !wireNonemptyString(record.root) ||
      !wireNonemptyString(record.initialAssetAttemptId) ||
      !nativeImportSites ||
      nativeImportSites.some((site) => site.assetAttemptId !== record.initialAssetAttemptId) ||
      !eventsURL ||
      !controlURL ||
      !publication ||
      !facts ||
      !runtimeEntry ||
      !capabilities
    )
      return undefined;

    return Object.freeze({
      kind: "compatible",
      root: record.root,
      initialAssetAttemptId: record.initialAssetAttemptId,
      nativeImportSites,
      eventsURL,
      controlURL,
      publication,
      facts,
      runtimeEntry,
      capabilities,
    });
  } catch {
    return undefined;
  }
}

function decodeConfinement(value: unknown): CompiledRouteRemountProof | undefined {
  const record = exactWireRecord(value, [
    "version",
    "baseRevision",
    "candidateRevision",
    "baseGraphHash",
    "candidateGraphHash",
    "runtimeEntry",
    "changes",
    "affected",
    "retained",
    "retiredImportOrigins",
    "boundaryHash",
  ]);
  const runtimeEntry = record ? decodeRuntimeEntry(record.runtimeEntry) : undefined;
  const rawChanges = record ? wireArray(record.changes) : undefined;
  const rawAffected = record ? wireArray(record.affected) : undefined;
  const rawRetained = record ? wireArray(record.retained) : undefined;
  const retiredImportOrigins = record ? wireStringArray(record.retiredImportOrigins) : undefined;

  if (
    !record ||
    record.version !== 2 ||
    !wireNonemptyString(record.baseRevision) ||
    !wireNonemptyString(record.candidateRevision) ||
    !wireNonemptyString(record.baseGraphHash) ||
    !wireNonemptyString(record.candidateGraphHash) ||
    !runtimeEntry ||
    !rawChanges ||
    !rawAffected ||
    !rawRetained ||
    !retiredImportOrigins ||
    !wireNonemptyString(record.boundaryHash)
  )
    return undefined;

  const changes: CompiledRouteRemountProof["changes"][number][] = [];

  for (const rawChange of rawChanges) {
    const change = exactWireRecord(rawChange, ["subject", "category"]);

    if (
      !change ||
      !wireNonemptyString(change.subject) ||
      !incompatibilityCategories.includes(change.category as UpdateIncompatibility)
    )
      return undefined;

    changes.push(
      Object.freeze({
        subject: change.subject,
        category: change.category as UpdateIncompatibility,
      }),
    );
  }

  const affected: CompiledRouteRemountProof["affected"][number][] = [];

  for (const rawEntry of rawAffected) {
    const entry = exactWireRecord(rawEntry, [
      "base",
      "candidate",
      "retainedLayoutCount",
      "baseComponents",
      "candidateComponents",
    ]);
    const base = entry ? decodeComposition(entry.base) : undefined;
    const candidate = entry ? decodeComposition(entry.candidate) : undefined;
    const baseComponents = entry ? wireStringArray(entry.baseComponents) : undefined;
    const candidateComponents = entry ? wireStringArray(entry.candidateComponents) : undefined;

    if (
      !entry ||
      !base ||
      !candidate ||
      !Number.isSafeInteger(entry.retainedLayoutCount) ||
      (entry.retainedLayoutCount as number) < 0 ||
      !baseComponents ||
      !candidateComponents
    )
      return undefined;

    affected.push(
      Object.freeze({
        base,
        candidate,
        retainedLayoutCount: entry.retainedLayoutCount as number,
        baseComponents,
        candidateComponents,
      }),
    );
  }

  const retained: CompiledRouteRemountProof["retained"][number][] = [];

  for (const rawPair of rawRetained) {
    const pair = exactWireRecord(rawPair, ["baseComponent", "candidateComponent"]);

    if (
      !pair ||
      !wireNonemptyString(pair.baseComponent) ||
      !wireNonemptyString(pair.candidateComponent)
    )
      return undefined;

    retained.push(
      Object.freeze({
        baseComponent: pair.baseComponent,
        candidateComponent: pair.candidateComponent,
      }),
    );
  }

  return Object.freeze({
    version: 2,
    baseRevision: record.baseRevision,
    candidateRevision: record.candidateRevision,
    baseGraphHash: record.baseGraphHash,
    candidateGraphHash: record.candidateGraphHash,
    runtimeEntry,
    changes: Object.freeze(changes),
    affected: Object.freeze(affected),
    retained: Object.freeze(retained),
    retiredImportOrigins,
    boundaryHash: record.boundaryHash,
  });
}

function decodeStringRecord(value: unknown): Readonly<Record<string, string>> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;

  const keys = Object.keys(value);
  const record = exactWireRecord(value, [], keys);

  if (!record) return undefined;

  const result: Record<string, string> = Object.create(null);

  for (const key of keys) {
    if (!wireString(record[key])) return undefined;

    result[key] = record[key] as string;
  }

  return Object.freeze(result);
}

function decodeStyleLink(
  value: unknown,
): NonNullable<DevelopmentStyleRevisionPlan["assets"][number]["link"]> | undefined {
  const record = exactWireRecord(
    value,
    ["rel"],
    ["media", "disabled", "title", "requestAttributes"],
  );

  if (!record || !wireString(record.rel)) return undefined;

  const hasMedia = Object.prototype.hasOwnProperty.call(record, "media");
  const hasDisabled = Object.prototype.hasOwnProperty.call(record, "disabled");
  const hasTitle = Object.prototype.hasOwnProperty.call(record, "title");
  const hasAttributes = Object.prototype.hasOwnProperty.call(record, "requestAttributes");
  const media = hasMedia ? record.media : undefined;
  const disabled = hasDisabled ? record.disabled : undefined;
  const title = hasTitle ? record.title : undefined;
  const requestAttributes = hasAttributes
    ? decodeStringRecord(record.requestAttributes)
    : undefined;

  if (
    (hasMedia && !wireString(media)) ||
    (hasDisabled && typeof disabled !== "boolean") ||
    (hasTitle && !wireString(title)) ||
    (hasAttributes && !requestAttributes)
  )
    return undefined;

  return Object.freeze({
    rel: record.rel,
    ...(hasMedia ? { media: media as string } : {}),
    ...(hasDisabled ? { disabled: disabled as boolean } : {}),
    ...(hasTitle ? { title: title as string } : {}),
    ...(requestAttributes ? { requestAttributes } : {}),
  });
}

function decodeStyleRevisionPlan(value: unknown): DevelopmentStyleRevisionPlan | undefined {
  const record = exactWireRecord(value, ["assets", "owners", "entries", "compositions"]);
  const rawAssets = record ? wireArray(record.assets) : undefined;
  const rawOwners = record ? wireArray(record.owners) : undefined;
  const rawEntries = record ? wireArray(record.entries) : undefined;
  const rawCompositions = record ? wireArray(record.compositions) : undefined;

  if (!record || !rawAssets || !rawOwners || !rawEntries || !rawCompositions) return undefined;

  const assets: DevelopmentStyleRevisionPlan["assets"][number][] = [];

  for (const rawAsset of rawAssets) {
    const asset = exactWireRecord(rawAsset, ["id", "revision", "path"], ["link"]);
    const hasLink = Boolean(asset && Object.prototype.hasOwnProperty.call(asset, "link"));
    const link = hasLink && asset ? decodeStyleLink(asset.link) : undefined;

    if (
      !asset ||
      !wireString(asset.id) ||
      !wireString(asset.revision) ||
      !wireString(asset.path) ||
      (hasLink && !link)
    )
      return undefined;

    assets.push(
      Object.freeze({
        id: asset.id,
        revision: asset.revision,
        path: asset.path,
        ...(link ? { link } : {}),
      }),
    );
  }

  const owners: DevelopmentStyleRevisionPlan["owners"][number][] = [];

  for (const rawOwner of rawOwners) {
    const owner = exactWireRecord(rawOwner, ["ownerId", "styles"]);
    const styles = owner ? wireStringArray(owner.styles) : undefined;

    if (!owner || !wireString(owner.ownerId) || !styles) return undefined;

    owners.push(Object.freeze({ ownerId: owner.ownerId, styles }));
  }

  const entries: DevelopmentStyleRevisionPlan["entries"][number][] = [];

  for (const rawEntry of rawEntries) {
    const entry = exactWireRecord(rawEntry, ["entryId", "closure"]);
    const closure = entry ? wireStringArray(entry.closure) : undefined;

    if (!entry || !wireString(entry.entryId) || !closure) return undefined;

    entries.push(Object.freeze({ entryId: entry.entryId, closure }));
  }

  const compositions: DevelopmentStyleRevisionPlan["compositions"][number][] = [];

  for (const rawComposition of rawCompositions) {
    const composition = exactWireRecord(rawComposition, ["compositionId", "entries", "styles"]);
    const entryIds = composition ? wireStringArray(composition.entries) : undefined;
    const styles = composition ? wireStringArray(composition.styles) : undefined;

    if (!composition || !wireString(composition.compositionId) || !entryIds || !styles)
      return undefined;

    compositions.push(
      Object.freeze({ compositionId: composition.compositionId, entries: entryIds, styles }),
    );
  }

  return Object.freeze({
    assets: Object.freeze(assets),
    owners: Object.freeze(owners),
    entries: Object.freeze(entries),
    compositions: Object.freeze(compositions),
  });
}

function canonicalAssetPath(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !value.startsWith("/assets/") ||
    value.includes("?") ||
    value.includes("#") ||
    value.includes("\\") ||
    hasControlCharacters(value)
  )
    return false;

  try {
    const segments = value
      .slice(1)
      .split("/")
      .map((segment) => {
        const decoded = decodeURIComponent(segment);

        if (
          !decoded ||
          decoded === "." ||
          decoded === ".." ||
          decoded.includes("/") ||
          decoded.includes("\\") ||
          hasControlCharacters(decoded)
        )
          throw new TypeError("Unsafe asset path segment");

        encodeURIComponent(decoded);

        return decoded.replaceAll("%", "%25");
      });
    const url = new URL("https://hesperia.invalid");

    url.pathname = `/${segments.join("/")}`;

    return url.pathname === value;
  } catch {
    return false;
  }
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0)!;

    if (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)) return true;
  }

  return false;
}

/**
 * Decode one inert protocol-5 update frame with exact keys and complete nested
 * evidence validation. Validity does not authorize reload or mutate a root.
 */
export function decodeDevelopmentUpdate(value: unknown): DevelopmentOfferV6 | undefined {
  try {
    const header = exactWireRecord(
      value,
      ["protocolVersion", "root", "connection", "kind"],
      [
        "offer",
        "base",
        "candidate",
        "facts",
        "definitionsAsset",
        "definitionsImportSiteId",
        "nativeImportSites",
        "confinement",
        "reason",
        "current",
        "fence",
      ],
    );

    if (
      !header ||
      header.protocolVersion !== DEVELOPMENT_UPDATE_PROTOCOL_VERSION ||
      !wireNonemptyString(header.root) ||
      !wireNonemptyString(header.connection)
    )
      return undefined;

    if (header.kind === "candidate") {
      const record = exactWireRecord(
        value,
        [
          "protocolVersion",
          "root",
          "connection",
          "offer",
          "kind",
          "base",
          "candidate",
          "facts",
          "definitionsAsset",
          "definitionsImportSiteId",
          "nativeImportSites",
        ],
        ["confinement"],
      );
      const base = record ? decodePublicationId(record.base) : undefined;
      const candidate = record ? decodePublicationId(record.candidate) : undefined;
      const facts = record ? decodeDevelopmentFacts(record.facts) : undefined;
      const nativeImportSites = record
        ? decodeNativeImportSites(record.nativeImportSites)
        : undefined;
      const definitionsImportSites =
        record && nativeImportSites && typeof record.definitionsImportSiteId === "string"
          ? nativeImportSites.filter((site) => site.siteId === record.definitionsImportSiteId)
          : undefined;
      const confinement =
        record && Object.prototype.hasOwnProperty.call(record, "confinement")
          ? decodeConfinement(record.confinement)
          : undefined;

      if (
        !record ||
        !wireNonemptyString(record.offer) ||
        !base ||
        !candidate ||
        !facts ||
        !nativeImportSites ||
        typeof record.definitionsImportSiteId !== "string" ||
        !/^[0-9a-f]{64}$/.test(record.definitionsImportSiteId) ||
        definitionsImportSites?.length !== 1 ||
        !canonicalAssetPath(record.definitionsAsset) ||
        (Object.prototype.hasOwnProperty.call(record, "confinement") && !confinement)
      )
        return undefined;

      return Object.freeze({
        protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
        root: record.root as string,
        connection: record.connection as string,
        offer: record.offer,
        kind: "candidate",
        base,
        candidate,
        facts,
        definitionsAsset: record.definitionsAsset,
        definitionsImportSiteId: record.definitionsImportSiteId,
        nativeImportSites,
        ...(confinement ? { confinement } : {}),
      });
    }

    if (header.kind === "reload-only") {
      const record = exactWireRecord(value, [
        "protocolVersion",
        "root",
        "connection",
        "offer",
        "kind",
        "base",
        "candidate",
        "reason",
      ]);
      const base = record ? decodePublicationId(record.base) : undefined;
      const candidate = record ? decodePublicationId(record.candidate) : undefined;
      const reasons = [
        "unknown-types",
        "project-policy",
        "incomplete-evidence",
        "unsafe-evaluation",
        "definitions-unavailable",
      ] as const;

      if (
        !record ||
        !wireNonemptyString(record.offer) ||
        !base ||
        !candidate ||
        !reasons.includes(record.reason as (typeof reasons)[number])
      )
        return undefined;

      return Object.freeze({
        protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
        root: record.root as string,
        connection: record.connection as string,
        offer: record.offer,
        kind: "reload-only",
        base,
        candidate,
        reason: record.reason as (typeof reasons)[number],
      });
    }

    if (header.kind === "resynchronize") {
      const record = exactWireRecord(value, [
        "protocolVersion",
        "root",
        "connection",
        "kind",
        "current",
      ]);
      const current = record ? decodePublicationId(record.current) : undefined;

      if (!record || !current) return undefined;

      return Object.freeze({
        protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
        root: record.root as string,
        connection: record.connection as string,
        kind: "resynchronize",
        current,
      });
    }

    if (header.kind === "revoke") {
      const record = exactWireRecord(value, [
        "protocolVersion",
        "root",
        "connection",
        "kind",
        "offer",
        "base",
        "candidate",
        "fence",
      ]);
      const base = record ? decodePublicationId(record.base) : undefined;
      const candidate = record ? decodePublicationId(record.candidate) : undefined;

      if (
        !record ||
        !wireNonemptyString(record.offer) ||
        !base ||
        !candidate ||
        !Number.isSafeInteger(record.fence) ||
        (record.fence as number) <= 0
      )
        return undefined;

      return Object.freeze({
        protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
        root: record.root as string,
        connection: record.connection as string,
        kind: "revoke",
        offer: record.offer,
        base,
        candidate,
        fence: record.fence as number,
      });
    }

    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Decode one existing development SSE event. Style wrappers and legacy control
 * events remain inert data; optional hot updates use the sole protocol decoder.
 */
export function decodeDevelopmentEvent(value: unknown): DevelopmentUpdateEvent | undefined {
  try {
    if (value === "reload") return value;

    const sourceRemoval = exactWireRecord(value, ["type", "routeIds", "reloadAll"]);
    const routeIds = sourceRemoval ? wireStringArray(sourceRemoval.routeIds) : undefined;

    if (sourceRemoval?.type === "source-removal") {
      if (!routeIds || typeof sourceRemoval.reloadAll !== "boolean") return undefined;

      return Object.freeze({
        type: "source-removal",
        routeIds,
        reloadAll: sourceRemoval.reloadAll,
      });
    }

    const header = exactWireRecord(value, ["type"], ["plan", "hotUpdate"]);

    if (header?.type === "style-revision") {
      const record = exactWireRecord(value, ["type", "plan"], ["hotUpdate"]);
      const plan = record ? decodeStyleRevisionPlan(record.plan) : undefined;
      const hasHotUpdate = Boolean(
        record && Object.prototype.hasOwnProperty.call(record, "hotUpdate"),
      );
      const hotUpdate =
        hasHotUpdate && record ? decodeDevelopmentUpdate(record.hotUpdate) : undefined;

      if (!record || !plan || (hasHotUpdate && !hotUpdate)) return undefined;

      return Object.freeze({
        type: "style-revision",
        plan,
        ...(hotUpdate ? { hotUpdate } : {}),
      });
    }

    return decodeDevelopmentUpdate(value);
  } catch {
    return undefined;
  }
}

/** Root-scoped adapter capabilities retained from the live runtime. */
export type RuntimeCapabilities<Handle extends object = object> = Readonly<Handle>;

/** Candidate module definitions loaded through the existing root runtime. */
export type Definition<Module extends object = object> = Module;

/** Exact accepted build and live root against which a candidate is prepared. */
export interface Base<Capabilities extends object = object> {
  /** Currently accepted semantic build identity. */
  readonly revision: string;
  /** Root lifetime generation; publication changes the token, not this value. */
  readonly generation: number;
  /** Runtime-created authority for this accepted build. */
  readonly token: object;
  /** Original root capabilities; candidate modules cannot replace them. */
  readonly capabilities: RuntimeCapabilities<Capabilities>;
  /** Aborted when this exact accepted authority is retired. */
  readonly invalidationSignal: AbortSignal;
}

/** Full compiler facts and inert preparation for one development update. */
export interface Candidate<Capabilities extends object = object, Module extends object = object> {
  /** Complete candidate facts; preservation and revision remain at the top level. */
  readonly facts: CompiledUpdateFacts;
  /** Compiler-issued evidence for this exact accepted/candidate graph pair. */
  readonly confinement?: CompiledRouteRemountProof;
  /** Exact server publication transition that produced this candidate. */
  readonly publication: DevelopmentPublicationTransition;

  /** Bind inert definitions without executing authored bodies, initializers, or lazy imports. */
  loadDefinitions(
    capabilities: RuntimeCapabilities<Capabilities>,
    signal: AbortSignal,
  ): Promise<Definition<Module>>;

  /** Prepare all required CSS; rejection releases partially staged resources. */
  prepareStyles(
    capabilities: RuntimeCapabilities<Capabilities>,
    base: Base<Capabilities>,
    signal: AbortSignal,
  ): Promise<StyleLease>;
}

/** Staged code authority for one base, root generation, and candidate revision. */
export interface CodeLease {
  /** Exact accepted authority used during preparation. */
  readonly baseToken: object;
  /** Accepted semantic build identity. */
  readonly baseRevision: string;
  /** Candidate semantic build identity. */
  readonly candidateRevision: string;
  /** Root lifetime generation used during preparation. */
  readonly rootGeneration: number;
}

/**
 * Same-stack publication captured without mutating live authority. A ready commit
 * cannot throw, invoke user callbacks, or invalidate another prepared authority.
 */
export type PublicationPreparation =
  | {
      /** All captured authority is ready for publication. */
      readonly ready: true;
      /** Publish the captured pointer changes synchronously without throwing. */
      commit(): void;
    }
  | {
      /** Publication did not acquire valid captured authority. */
      readonly ready: false;
      /** Prepublication failure, without any committed pointer changes. */
      readonly fault: unknown;
    };

/** Candidate CSS prepared for synchronous publication and idempotent release. */
export interface StyleLease extends CodeLease {
  /** Capture a same-stack, nonthrowing CSS publication. */
  prepareCommit(): StyleCommitResult;

  /** Release candidate staging or postpublication retired groups idempotently. */
  release(reason?: unknown): void | Promise<void>;
}

/** CSS publication captured by a synchronous readiness preflight. */
export type StyleCommitResult = PublicationPreparation;

/** Root and route authority captured from the actual installed application. */
export interface LiveRouteBase<Capabilities extends object = object> {
  /** Exact accepted root authority containing this route. */
  readonly root: Base<Capabilities>;
  /** Runtime-created navigation, query, history, cache, and owner authority. */
  readonly token: object;
  /** Exact admitted URL and mapped inputs retained by this route. */
  readonly href: string;
  /** Compiler composition corresponding to the actual live route owners. */
  readonly composition: string;
  /** Aborted when navigation, root disposal, or route ownership retires this base. */
  readonly invalidationSignal: AbortSignal;
  /** Original physical runtime closure retained by the mounted root. */
  readonly runtimeEntry: RetainedRuntimeEntry;
}

/** Deferred native module table bound to the root's existing runtime closure. */
export interface InertRouteLoader {
  /** Candidate semantic build identity. */
  readonly revision: string;
  /** Physical runtime closure imported by the deferred candidate assets. */
  readonly runtimeEntry: RetainedRuntimeEntry;
  /** Candidate matcher, role loaders, and captured public-file inventory. */
  readonly table: RouteTable;

  /** Open the native role-loader gate only after publication. */
  activate(): void;

  /** Revoke candidate loaders idempotently; existing native imports are not rolled back. */
  release(reason?: unknown): void;
}

/** Inert retained definitions and optional deferred native route modules. */
export interface UpdateDefinitions extends CompatibleDefinitions {
  /**
   * Present only when the producer supplies a complete deferred route table.
   * The controller owns this loader when definitions resolve: it releases it
   * on rejection or when the comparison does not remount routes. After a
   * published remount installs the suffix, the route lifecycle owns it until
   * that installed route is retired.
   */
  readonly routes?: InertRouteLoader;
}

/** Route staging tied to the exact installed route and root authority. */
export interface RouteRemountLease extends CodeLease {
  /** Exact route token from which this suffix was prepared. */
  readonly routeToken: object;
}

/** Private adapter to the application's actual Router, RouteHost, and route table. */
export interface PrivateRouteLifecycle<Capabilities extends object = object> {
  /** Read a route base only after a real route has committed. */
  readRouteBase(): LiveRouteBase<Capabilities> | undefined;

  /** Check root, navigation, URL/input, cache, and owner authority together. */
  isCurrent(expected: LiveRouteBase<Capabilities>): boolean;

  /**
   * Prepare a suffix without cleanup, body execution, native loading, or table
   * publication. If the update publishes and installs this suffix, the route
   * lifecycle retains its loader until that installed route is retired.
   */
  stageRouteRemount(
    expected: LiveRouteBase<Capabilities>,
    proof: CompiledRouteRemountProof,
    definitions: UpdateDefinitions & { readonly routes: InertRouteLoader },
    signal: AbortSignal,
    moduleUse?: {
      readonly port: DevelopmentModuleUsePort;
      readonly permit: DevelopmentStartupOrLoaderPermit;
    },
  ): Promise<RouteRemountLease>;

  /**
   * Capture a nonthrowing route-authority swap. Its commit detaches old-base
   * preparation listeners before root activation invalidates that base.
   */
  prepareRouteCommit(
    expected: LiveRouteBase<Capabilities>,
    lease: RouteRemountLease,
  ): PublicationPreparation;

  /**
   * Load, clean up, construct, and structurally install the published suffix.
   * Resolve with faults without awaiting effects, scheduler settlement, or the
   * root activation barrier; the root bridge owns those operations. The route
   * lifecycle also owns and later releases the installed route's deferred
   * loader when that route is retired.
   */
  installRouteRemount(lease: RouteRemountLease): Promise<readonly unknown[]>;

  /**
   * Release this candidate's staged route resources idempotently; after
   * publication, route retirement also releases its route-owned loader.
   */
  releaseRouteRemount(lease: RouteRemountLease, reason?: unknown): void | Promise<void>;
}

/** Published route work consumed by the root's single activation operation. */
export interface PublishedRouteActivation<Capabilities extends object = object> {
  /** Actual mounted application's route lifecycle. */
  readonly lifecycle: PrivateRouteLifecycle<Capabilities>;
  /** Route lease already published with the code and stylesheet leases. */
  readonly lease: RouteRemountLease;
}

/** Root-owned staging and authority boundary for one mounted application. */
export interface RootBridge<Capabilities extends object = object, Module extends object = object> {
  /** Read the currently accepted build and its live root generation. */
  readBase(): Base<Capabilities> | undefined;

  /** Confirm that this exact base token remains live and authoritative. */
  isCurrent(base: Base<Capabilities>): boolean;

  /**
   * Stage inert code; rejection releases allocations not returned in a lease.
   * Only a validated route-remount comparison may supply remount retirement
   * authority. Candidate.confinement alone never authorizes retirement.
   */
  stageCode(
    base: Base<Capabilities>,
    candidate: Candidate<Capabilities, Module>,
    plan: CompiledCompatiblePlan,
    definitions: Definition<Module>,
    signal: AbortSignal,
    remount?: CompiledRouteRemountProof,
  ): Promise<CodeLease>;

  /** Capture a nonthrowing pointer/base swap, deferring invalidation until activation. */
  prepareCodeCommit(
    base: Base<Capabilities>,
    candidateRevision: string,
    plan: CompiledCompatiblePlan,
    lease: CodeLease,
  ): PublicationPreparation;

  /** Release only this candidate's unpublished code staging. */
  releaseCode(lease: CodeLease, reason?: unknown): void | Promise<void>;

  /**
   * Activate once after all publication swaps. Hold effects and required checks
   * through structural route installation and retained refresh, then release,
   * flush, settle, and finish the shared activation barrier with collected faults.
   */
  activate(
    candidate: Candidate<Capabilities, Module>,
    plan: CompiledCompatiblePlan,
    lease: CodeLease,
    route?: PublishedRouteActivation<Capabilities>,
  ): void | Promise<readonly unknown[]>;

  /** Report a postpublication fault without attempting rollback. */
  reportFault(error: unknown): void;
}

/** Root-private port that publishes candidate identity with code, route and CSS. */
export interface DevelopmentRootBridge<
  Capabilities extends object = object,
  Module extends object = object,
> extends RootBridge<Capabilities, Module> {
  /**
   * Capture a nonthrowing publication swap for this exact root, connection and
   * accepted publication. The returned commit joins the same stack as code,
   * route and style publication.
   */
  preparePublicationCommit(
    base: Base<Capabilities>,
    transition: DevelopmentPublicationTransition,
  ): PublicationPreparation;
}

/** Existing root bridge with a late-bound private route lifecycle. */
export interface ApplicationUpdateBridge<
  Capabilities extends object = object,
  Module extends object = object,
> extends DevelopmentRootBridge<Capabilities, Module> {
  /** Read the private adapter after the actual Router and RouteHost are attached. */
  readRouteLifecycle(): PrivateRouteLifecycle<Capabilities> | undefined;
}

/** Install root authority before bodies, then bind routes once before initial navigation. */
export type InitializeDevelopmentRoot<Capabilities extends object = object> = (
  runtime: RuntimeRoot,
) => ((routes: PrivateRouteLifecycle<Capabilities>) => void) | undefined;

/** Terminal result of a prepared update; applied faults do not imply rollback. */
export type Receipt =
  | {
      /** Captured authorities were published; later faults do not undo them. */
      readonly outcome: "applied";
      /** Publication preceded activation and terminal settlement. */
      readonly phase: "published";
      /** Accepted revision against which this attempt was prepared. */
      readonly baseRevision: string;
      /** Revision published by this attempt. */
      readonly candidateRevision: string;
      /** Root lifetime generation used by this attempt. */
      readonly rootGeneration: number;
      /** Current revision observed when terminal evidence was captured. */
      readonly actualBaseRevision?: string;
      /** Current root generation observed when terminal evidence was captured. */
      readonly actualRootGeneration?: number;
      /** Activation, cleanup, or settlement faults after publication. */
      readonly postCommitFaults: readonly unknown[];
    }
  | {
      /** The attempt ended before its captured authorities were published. */
      readonly outcome: "rejected";
      /** Preparation boundary at which the attempt ended. */
      readonly phase: "preflight" | "definitions" | "code" | "styles" | "prepared" | "cleanup";
      /** Accepted revision against which this attempt was prepared. */
      readonly baseRevision: string;
      /** Revision whose unpublished staging was released. */
      readonly candidateRevision: string;
      /** Root lifetime generation used by this attempt. */
      readonly rootGeneration: number;
      /** Current revision observed when rejection evidence was captured. */
      readonly actualBaseRevision?: string;
      /** Current root generation observed when rejection evidence was captured. */
      readonly actualRootGeneration?: number;
      /** Original prepublication failure or revocation reason. */
      readonly reason: unknown;
      /** Additional staged-resource release faults, after cleanup has completed. */
      readonly cleanupErrors: readonly unknown[];
    };

/** Attempt handle; commit and revoke are inert after its terminal outcome. */
export interface PreparedCompatibleUpdate {
  /** Publish captured authorities synchronously, then perform one root activation. */
  commit(): void;

  /** Revoke this candidate; terminal settlement waits for staged-resource cleanup. */
  revoke(reason?: unknown): void;

  /** Always-fulfilling receipt settled after activation or rejection cleanup. */
  readonly terminalPromise: Promise<Receipt>;
}

/** Pure reload classification or an attempt whose preparation has completed. */
export type UpdatePreparation =
  | {
      /** One candidate finished inert preparation. */
      readonly kind: "prepared";
      /** Authority to commit or revoke that exact prepared attempt. */
      readonly update: PreparedCompatibleUpdate;
    }
  | {
      /** Compiler evidence requires a document reload without creating an attempt. */
      readonly kind: "reload-required";
      /** Pure semantic categories and reasons, independent of transport/CSS faults. */
      readonly classification: Extract<CompiledUpdateComparison, { readonly kind: "reload" }>;
    };

/** One controller for compatible preservation and compiler-proven route remount. */
export interface CompatibleController<
  Capabilities extends object = object,
  Module extends object = object,
> {
  /** Read the current base only while it matches the controller's accepted facts. */
  readBase(): Base<Capabilities> | undefined;

  /**
   * Stop candidate admission and join actual release tails. An admitted attempt
   * remains pending until its terminalization hook proves it can create no more
   * release obligations; this does not classify unrelated import or use facts.
   */
  close?(reason?: unknown): Promise<void>;

  /** Classify first, then prepare one attempt against the exact expected authority. */
  prepareUpdate(
    expectedBase: Base<Capabilities>,
    candidate: Candidate<Capabilities, Module>,
    signal?: AbortSignal,
  ): Promise<UpdatePreparation>;
}
