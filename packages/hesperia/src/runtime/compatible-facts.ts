import type { PropSchema } from "./components.ts";
import type { CompiledProjectPolicy } from "./project-policy.ts";
import { readResolvedGeneratedAssets, type ResolvedGeneratedAssets } from "./generated-assets.ts";
import type { ResumeGraph, ResumeGraphDeltaV1 } from "./resume.ts";
import type {
  ProgressiveBoundaryTerminalFrameV1,
  ProgressiveCompleteFrameV1,
  ProgressiveShellFrame,
} from "./progressive-protocol.ts";

/** Canonical SHA-256 identity used by compiler-qualified type evidence. */
export type Digest = string;

/** Closed reasons for type locations that the compiler could not qualify. */
export type TypeEvidenceFailure =
  | "checker-error"
  | "unsupported-anchor"
  | "free-instantiation"
  | "inferred-dependency"
  | "incomplete-capture"
  | "capture-changed"
  | "ambiguous-join"
  | "nominal-origin"
  | "symbol-origin"
  | "unsupported-type"
  | "limit";

/** Compiler-qualified proof for one type location. */
export type CompiledTypeEvidence =
  | {
      readonly kind: "structural";
      readonly schema: 1;
      /** Domain of the canonical structural digest; unlike domains are never compared. */
      readonly algorithm: "ts-shape-v1" | "hir-state-primitive-v1";
      /** Complete canonical type shape or retained primitive-state shape for this location. */
      readonly digest: Digest;
    }
  | {
      readonly kind: "unchanged-inputs";
      readonly schema: 1;
      /** Supported query whose compiler inputs may only establish equality when unchanged. */
      readonly algorithm: "closed-type-inputs-v1";
      /** Identity of the exact type query being checked. */
      readonly queryDigest: Digest;
      /** Identity of the complete checked input population for that query. */
      readonly inputsDigest: Digest;
    }
  | { readonly kind: "unproved"; readonly reason: TypeEvidenceFailure };

/**
 * One prop's mapped runtime contract and separate authored type evidence.
 * `authoredType` presence records whether a source annotation was captured;
 * it is not interchangeable with a missing or unproved mapped type.
 */
export interface CompiledPropEvidence {
  readonly name: string;
  readonly category: PropSchema["kind"];
  readonly optional: boolean;
  /** Type produced by the compiler's mapped prop schema for the runtime contract. */
  readonly mappedType: CompiledTypeEvidence;
  /** Source-authored type evidence, present only when that annotation was captured. */
  readonly authoredType?: CompiledTypeEvidence;
}

/** The complete prop population, including a proven absence of a first parameter. */
export type CompiledPropsEvidence =
  | { readonly kind: "none" }
  | { readonly kind: "props"; readonly entries: readonly CompiledPropEvidence[] }
  | { readonly kind: "unproved"; readonly reason: TypeEvidenceFailure };

/** Maximum native contextual sites admitted in one complete compatible-facts value. */
export const MAX_COMPILED_NATIVE_MARKUP_SITES = 16_384 as const;

/** Maximum serialized length of one canonical render-operation occurrence. */
export const MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH = 4_096 as const;

/** One owner-qualified generated native element and its checker-derived props-object context. */
export interface CompiledNativeMarkupSiteEvidence {
  /** Exact render operation occurrence, scoped by component preservation; a mismatch reloads. */
  readonly operation: string;
  /** Contextual type of the generated props-object expression; this proves no per-property type. */
  readonly valueType: CompiledTypeEvidence;
}

/** Complete native-markup context population for one component. */
export type CompiledNativeMarkupEvidence =
  | {
      /** The authenticated component walk found no native markup sites. */
      readonly kind: "none";
    }
  | {
      /** Every site is joined to one exact render operation and its contextual props-object type. */
      readonly kind: "sites";
      readonly entries: readonly CompiledNativeMarkupSiteEvidence[];
    }
  | {
      /** Site, owner, projection or contextual type evidence is incomplete or unsupported. */
      readonly kind: "unproved";
      readonly reason: TypeEvidenceFailure;
    };

/**
 * Complete immutable root policy captured from the normalized project.
 * A resolved value includes `allowUnsafeEmbed`, `sendTimeoutMs`, and
 * `maxPendingSends`, plus the complete generated-asset binding resolved by
 * the host. Binding validation does not prove which bootstrap consumed it.
 * No missing field is filled from a local default here.
 */
export type CompiledRootPolicyEvidence =
  | {
      readonly kind: "resolved";
      /** Complete normalized static project policy. */
      readonly policy: CompiledProjectPolicy;
      /** Actual generated-asset root and coupled module/credentials modes. */
      readonly generatedAssets: ResolvedGeneratedAssets;
    }
  | { readonly kind: "unproved"; readonly reason: "missing-policy" | "policy-join" };

/** Same evidence, a proven difference, or a gap that prevents classification. */
export type TypeComparison =
  | { readonly kind: "same" }
  | { readonly kind: "changed" }
  | { readonly kind: "unproved"; readonly reason: string };

const validDigest = (value: unknown): value is Digest =>
  typeof value === "string" && /^sha256-[0-9a-f]{64}$/.test(value);

const supportedStructuralAlgorithm = (
  value: unknown,
): value is "ts-shape-v1" | "hir-state-primitive-v1" =>
  value === "ts-shape-v1" || value === "hir-state-primitive-v1";

/** Compare two type proofs without treating unsupported or opaque differences as known changes. */
export function compareTypeEvidence(
  before: CompiledTypeEvidence | undefined,
  after: CompiledTypeEvidence | undefined,
): TypeComparison {
  if (!before || !after) return { kind: "unproved", reason: "A type evidence location is missing" };

  if (before.kind === "unproved" || after.kind === "unproved") {
    const reason =
      before.kind === "unproved"
        ? before.reason
        : (after as Extract<CompiledTypeEvidence, { kind: "unproved" }>).reason;

    return { kind: "unproved", reason };
  }

  if (before.kind === "structural" && after.kind === "structural") {
    if (
      before.schema !== 1 ||
      after.schema !== 1 ||
      !supportedStructuralAlgorithm(before.algorithm) ||
      !supportedStructuralAlgorithm(after.algorithm) ||
      !validDigest(before.digest) ||
      !validDigest(after.digest)
    )
      return { kind: "unproved", reason: "Structural type evidence is malformed or unsupported" };

    if (before.algorithm !== after.algorithm)
      return { kind: "unproved", reason: "Structural type algorithms differ" };

    return before.digest === after.digest ? { kind: "same" } : { kind: "changed" };
  }

  if (before.kind === "unchanged-inputs" && after.kind === "unchanged-inputs") {
    if (
      before.schema !== 1 ||
      after.schema !== 1 ||
      before.algorithm !== "closed-type-inputs-v1" ||
      after.algorithm !== "closed-type-inputs-v1" ||
      !validDigest(before.queryDigest) ||
      !validDigest(after.queryDigest) ||
      !validDigest(before.inputsDigest) ||
      !validDigest(after.inputsDigest)
    )
      return {
        kind: "unproved",
        reason: "Unchanged-input type evidence is malformed or unsupported",
      };

    return before.queryDigest === after.queryDigest && before.inputsDigest === after.inputsDigest
      ? { kind: "same" }
      : { kind: "unproved", reason: "Unchanged type inputs differ" };
  }

  return { kind: "unproved", reason: "Type evidence forms differ" };
}

/** Compare complete prop inventories and both mapped and authored type locations. */
export function comparePropsEvidence(
  before: CompiledPropsEvidence | undefined,
  after: CompiledPropsEvidence | undefined,
): TypeComparison {
  if (!before || !after)
    return { kind: "unproved", reason: "A component prop evidence location is missing" };

  if (before.kind === "unproved") return { kind: "unproved", reason: before.reason };
  if (after.kind === "unproved") return { kind: "unproved", reason: after.reason };

  if (
    (before.kind !== "none" && before.kind !== "props") ||
    (after.kind !== "none" && after.kind !== "props")
  )
    return { kind: "unproved", reason: "Component prop evidence has an unsupported form" };

  const beforeEntries = checkedPropEntries(before.kind === "props" ? before.entries : []);
  const afterEntries = checkedPropEntries(after.kind === "props" ? after.entries : []);

  if (beforeEntries.kind === "unproved") return beforeEntries;
  if (afterEntries.kind === "unproved") return afterEntries;

  let changed = before.kind !== after.kind;

  for (const [name, beforeEntry] of beforeEntries.entries) {
    const afterEntry = afterEntries.entries.get(name);

    if (!afterEntry) {
      const mapped = compareStandaloneEvidence(beforeEntry.mappedType);
      const authored = Object.hasOwn(beforeEntry, "authoredType")
        ? compareStandaloneEvidence(beforeEntry.authoredType)
        : undefined;

      if (mapped.kind === "unproved") return mapped;
      if (authored?.kind === "unproved") return authored;

      changed = true;
      continue;
    }

    const mapped = compareTypeEvidence(beforeEntry.mappedType, afterEntry.mappedType);

    if (mapped.kind === "unproved") return mapped;
    if (mapped.kind === "changed") changed = true;

    const beforeHasAuthored = Object.hasOwn(beforeEntry, "authoredType");
    const afterHasAuthored = Object.hasOwn(afterEntry, "authoredType");

    if (beforeHasAuthored && afterHasAuthored) {
      const authored = compareTypeEvidence(beforeEntry.authoredType, afterEntry.authoredType);

      if (authored.kind === "unproved") return authored;
      if (authored.kind === "changed") changed = true;
    } else if (beforeHasAuthored !== afterHasAuthored) {
      const evidence = beforeHasAuthored ? beforeEntry.authoredType : afterEntry.authoredType;
      const authored = compareStandaloneEvidence(evidence);

      if (authored.kind === "unproved") return authored;

      changed = true;
    }

    if (
      beforeEntry.category !== afterEntry.category ||
      beforeEntry.optional !== afterEntry.optional
    )
      changed = true;
  }

  for (const [name, afterEntry] of afterEntries.entries) {
    if (beforeEntries.entries.has(name)) continue;

    const mapped = compareStandaloneEvidence(afterEntry.mappedType);
    const authored = Object.hasOwn(afterEntry, "authoredType")
      ? compareStandaloneEvidence(afterEntry.authoredType)
      : undefined;

    if (mapped.kind === "unproved") return mapped;
    if (authored?.kind === "unproved") return authored;

    changed = true;
  }

  return changed ? { kind: "changed" } : { kind: "same" };
}

/** Compare complete contextual site populations without granting a changed-type remount class. */
export function compareNativeMarkupEvidence(
  before: CompiledNativeMarkupEvidence | undefined,
  after: CompiledNativeMarkupEvidence | undefined,
): TypeComparison {
  const beforeValidity = validateNativeMarkupEvidence(before);
  const afterValidity = validateNativeMarkupEvidence(after);

  if (beforeValidity.kind === "unproved") return beforeValidity;
  if (afterValidity.kind === "unproved") return afterValidity;

  if (!before || !after)
    return { kind: "unproved", reason: "A native-markup context population is missing" };

  if (before.kind === "unproved") return { kind: "unproved", reason: before.reason };
  if (after.kind === "unproved") return { kind: "unproved", reason: after.reason };

  if (before.kind === "none" && after.kind === "none") return { kind: "same" };
  if (before.kind !== "sites" || after.kind !== "sites") return { kind: "changed" };

  if (
    !Array.isArray(before.entries) ||
    !Array.isArray(after.entries) ||
    before.entries.length === 0 ||
    after.entries.length === 0 ||
    before.entries.length > MAX_COMPILED_NATIVE_MARKUP_SITES ||
    after.entries.length > MAX_COMPILED_NATIVE_MARKUP_SITES
  )
    return {
      kind: "unproved",
      reason: "The native-markup context population is incomplete or over its limit",
    };

  let changed = before.entries.length !== after.entries.length;
  let previousBefore: string | undefined;
  let previousAfter: string | undefined;

  for (let index = 0; index < before.entries.length; index++) {
    const entry = before.entries[index];

    if (
      !entry ||
      typeof entry.operation !== "string" ||
      entry.operation.length === 0 ||
      entry.operation.length > MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH ||
      (previousBefore !== undefined && previousBefore >= entry.operation) ||
      !entry.valueType
    )
      return {
        kind: "unproved",
        reason: "A native-markup context site is malformed or duplicated",
      };

    previousBefore = entry.operation;
    const type = compareTypeEvidence(entry.valueType, entry.valueType);

    if (type.kind === "unproved") return type;

    const candidate = after.entries[index];

    if (!candidate) continue;

    if (
      typeof candidate.operation !== "string" ||
      candidate.operation.length === 0 ||
      candidate.operation.length > MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH ||
      (previousAfter !== undefined && previousAfter >= candidate.operation) ||
      !candidate.valueType
    )
      return {
        kind: "unproved",
        reason: "A candidate native-markup context site is malformed or duplicated",
      };

    previousAfter = candidate.operation;
    const candidateType = compareTypeEvidence(candidate.valueType, candidate.valueType);

    if (candidateType.kind === "unproved") return candidateType;

    if (entry.operation !== candidate.operation) changed = true;

    const relation = compareTypeEvidence(entry.valueType, candidate.valueType);

    if (relation.kind === "unproved") return relation;
    if (relation.kind === "changed") changed = true;
  }

  for (let index = before.entries.length; index < after.entries.length; index++) {
    const entry = after.entries[index];

    if (
      !entry ||
      typeof entry.operation !== "string" ||
      entry.operation.length === 0 ||
      entry.operation.length > MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH ||
      (previousAfter !== undefined && previousAfter >= entry.operation) ||
      !entry.valueType
    )
      return {
        kind: "unproved",
        reason: "A candidate native-markup context site is malformed or duplicated",
      };

    previousAfter = entry.operation;
    const type = compareTypeEvidence(entry.valueType, entry.valueType);

    if (type.kind === "unproved") return type;
  }

  return changed ? { kind: "changed" } : { kind: "same" };
}

function validateNativeMarkupEvidence(
  evidence: CompiledNativeMarkupEvidence | undefined,
): TypeComparison {
  if (!evidence || typeof evidence !== "object")
    return { kind: "unproved", reason: "A native-markup context population is missing" };

  if (evidence.kind === "none" || evidence.kind === "unproved")
    return evidence.kind === "none"
      ? { kind: "same" }
      : {
          kind: "unproved",
          reason: typeof evidence.reason === "string" ? evidence.reason : "invalid-reason",
        };

  if (
    evidence.kind !== "sites" ||
    !Array.isArray(evidence.entries) ||
    evidence.entries.length === 0 ||
    evidence.entries.length > MAX_COMPILED_NATIVE_MARKUP_SITES
  )
    return {
      kind: "unproved",
      reason: "The native-markup context population is incomplete or unsupported",
    };

  let previousOperation: string | undefined;

  for (const entry of evidence.entries) {
    if (
      !entry ||
      typeof entry.operation !== "string" ||
      entry.operation.length === 0 ||
      entry.operation.length > MAX_COMPILED_NATIVE_MARKUP_OPERATION_LENGTH ||
      (previousOperation !== undefined && previousOperation >= entry.operation) ||
      !entry.valueType
    )
      return {
        kind: "unproved",
        reason: "A native-markup context site is malformed or duplicated",
      };

    const type = compareTypeEvidence(entry.valueType, entry.valueType);

    if (type.kind === "unproved") return type;

    previousOperation = entry.operation;
  }

  return { kind: "same" };
}

function compareStandaloneEvidence(evidence: CompiledTypeEvidence | undefined): TypeComparison {
  if (!evidence || evidence.kind !== "structural")
    return { kind: "unproved", reason: "An opaque type location has no corresponding proof" };

  return compareTypeEvidence(evidence, evidence);
}

function checkedPropEntries(
  entries: readonly CompiledPropEvidence[],
):
  | { readonly kind: "checked"; readonly entries: ReadonlyMap<string, CompiledPropEvidence> }
  | { readonly kind: "unproved"; readonly reason: string } {
  if (!Array.isArray(entries)) return { kind: "unproved", reason: "Prop entries are missing" };

  const result = new Map<string, CompiledPropEvidence>();
  let previousName: string | undefined;

  for (const entry of entries) {
    if (
      !entry ||
      typeof entry.name !== "string" ||
      !entry.name.length ||
      !["value", "callback", "binding", "plain"].includes(entry.category) ||
      typeof entry.optional !== "boolean" ||
      !entry.mappedType
    )
      return { kind: "unproved", reason: "A prop entry is malformed" };

    if (Object.hasOwn(entry, "authoredType") && !entry.authoredType)
      return { kind: "unproved", reason: "An authored prop type location is missing" };

    if (result.has(entry.name)) return { kind: "unproved", reason: "Prop names are duplicated" };

    if (previousName !== undefined && previousName >= entry.name)
      return { kind: "unproved", reason: "Prop names are not in canonical order" };

    result.set(entry.name, entry);
    previousName = entry.name;
  }

  return { kind: "checked", entries: result };
}

/** Compiler-qualified state correspondence, independent of source and revision IDs. */
export interface CompiledCompatibleStateFacts {
  /** Stable compiler preservation identity for this state slot within its component. */
  readonly preservation: string;
  /** Resolved creating owner, lexical origin and capture relationships. */
  readonly originHash: string;
  /** State kind, configuration and dependency correspondence, excluding its initializer. */
  readonly configurationHash: string;
  /** Compiler proof of the retained slot's compatible value and accessor types. */
  readonly valueType: CompiledTypeEvidence;
  /** Initializer semantics; ignored only after the other slot proofs match. */
  readonly initializerHash: string;
}

/** Complete compiler facts for one ordered effect registration. */
export interface CompiledCompatibleEffectFacts {
  /** Stable compiler preservation identity for this registration within its component. */
  readonly preservation: string;
  /** Resolved owner, registration order, capture origins and target relationships. */
  readonly scopeHash: string;
  /** Effect, cleanup and complete transitive executable/capture dependency semantics. */
  readonly transitiveHash: string;
}

/** Proofs for retaining a component lifetime while replacing its generated behavior. */
export interface CompiledCompatibleComponentFacts {
  /** Explicit compiler preservation identity; never inferred from resume IDs or names. */
  readonly preservation: string;
  /** Resolved owner topology, structural slots, boundaries and lifetime relationships. */
  readonly ownerHash: string;
  /** Native topology, bindings and effect-target relationships for retained objects. */
  readonly nativeHash: string;
  /** Complete ordinary capture semantics, origins, aliases and transitive dependencies. */
  readonly captureHash: string;
  /** Generated render/handler semantics to replace without rerunning component setup. */
  readonly rebindHash: string;
  /** Complete authored and mapped prop evidence for this component population entry. */
  readonly props: CompiledPropsEvidence;
  /** Complete owner/site-bound native props-object context, separate from native topology. */
  readonly nativeMarkup: CompiledNativeMarkupEvidence;
  /** State slots in their compiler-proven correspondence order. */
  readonly stateSlots: readonly CompiledCompatibleStateFacts[];
  /** Effect registrations in their compiler-proven execution order. */
  readonly effects: readonly CompiledCompatibleEffectFacts[];
}

/** Trusted compiler facts for one complete affected update closure. */
export interface CompiledCompatibleFacts {
  /** Fact protocol version, independent of application revisions. */
  readonly version: 3;
  /** Immutable candidate identity; never used as preservation evidence. */
  readonly revision: string;
  /** Whether candidate module evaluation is proven safe before live authority changes. */
  readonly evaluationSafe: boolean;
  /** Stylesheets that must be ready before the candidate can commit. */
  readonly requiredCss: readonly string[];
  /** Components in a stable, compiler-qualified closure correspondence order. */
  readonly components: readonly CompiledCompatibleComponentFacts[];
}

/** Compiler classification of an incompatible semantic change. */
export type UpdateIncompatibility =
  | "route-contract"
  | "props-abi"
  | "runtime-abi"
  | "hydration"
  | "progressive-encoding"
  | "unknown";

/** Compiler-qualified route roles and their resolved input and admission contracts. */
export interface CompiledRouteCompositionFacts {
  /** Identity of this complete conventional route composition. */
  readonly identity: string;
  /** Scanner route selected by the ordinary matcher. */
  readonly routeId: string;
  /** Resolved route and mapped-input contract. */
  readonly contractHash: string;
  /** Resolved admission semantics; null denotes missing proof. */
  readonly admissionHash: string | null;
  /** Root-to-leaf layouts followed by one page, not-found, loading or error view. */
  readonly roles: readonly {
    /** Qualified semantic role correspondence. */
    readonly slot: string;
    /** Scanner node contributing this role. */
    readonly nodeId: string;
    /** Qualified component preservation identity. */
    readonly component: string;
  }[];
}

/** Complete per-build update facts; pair-specific confinement is carried separately. */
export interface CompiledUpdateFacts extends CompiledCompatibleFacts {
  /** Update-classification protocol, independent of the rendering fact protocol. */
  readonly updateVersion: 5;
  /** Identity of the complete captured checking and dependency graph. */
  readonly graphHash: string;
  /** Resolved runtime ABI; null denotes missing proof. */
  readonly runtimeAbi: string | null;
  /** Resolved hydration ABI; null denotes missing proof. */
  readonly hydrationAbi: string | null;
  /** Resolved progressive-encoding ABI; null denotes missing proof. */
  readonly progressiveEncodingAbi: string | null;
  /** Compiler-qualified global style topology, independent of asset revisions and URLs; null denotes missing proof. */
  readonly styleTopologyHash: string | null;
  /** Complete normalized policy and resolved generated-asset binding, or a semantic proof gap. */
  readonly projectPolicy: CompiledRootPolicyEvidence;
  /** Complete compiler-qualified route composition inventory. */
  readonly compositions: readonly CompiledRouteCompositionFacts[];
}

/** Semantic contracts that the current Runtime can compare across compatible updates. */
export interface CompiledUpdateSemanticAbi {
  /** Component definition, generated factory, preservation identities and compatible rebinding contract. */
  readonly runtimeAbi: "hesperia-compatible-definition-factory-preservation-rebinding-v1";
  /** Compiler continuation plan, component resume descriptors and ordinary resume graph contract. */
  readonly hydrationAbi: "hesperia-render-continuations-and-resume-graph-v1";
  /** Closure-bound progressive shell, response-scoped graph deltas and terminal/completion chain contract. */
  readonly progressiveEncodingAbi: "hesperia-closure-bound-progressive-response-chain-v1";
}

type SemanticAbiContractAnchor<Actual, Expected extends Actual> = Expected;

const compatibleFactsAbiAnchor: SemanticAbiContractAnchor<CompiledCompatibleFacts["version"], 3> =
  3;
const compiledUpdateAbiAnchor: SemanticAbiContractAnchor<CompiledUpdateFacts["updateVersion"], 5> =
  5;
const compatiblePlanAbiAnchor: SemanticAbiContractAnchor<CompiledCompatiblePlan["version"], 1> = 1;
const resumeGraphAbiAnchor: SemanticAbiContractAnchor<ResumeGraph["version"], 1> = 1;
const resumeGraphDeltaAbiAnchor: SemanticAbiContractAnchor<ResumeGraphDeltaV1["version"], 1> = 1;
const progressiveShellAbiAnchor: SemanticAbiContractAnchor<ProgressiveShellFrame["version"], 2> = 2;
const progressiveTerminalAbiAnchor: SemanticAbiContractAnchor<
  ProgressiveBoundaryTerminalFrameV1["version"],
  1
> = 1;
const progressiveCompleteAbiAnchor: SemanticAbiContractAnchor<
  ProgressiveCompleteFrameV1["version"],
  1
> = 1;
const progressiveDigestAbiAnchor: SemanticAbiContractAnchor<
  ProgressiveCompleteFrameV1["digestAlgorithm"],
  "hesperia-progressive-chain-sha256-v1"
> = "hesperia-progressive-chain-sha256-v1";

const compiledUpdateSemanticAbi: CompiledUpdateSemanticAbi = Object.freeze({
  runtimeAbi: "hesperia-compatible-definition-factory-preservation-rebinding-v1",
  hydrationAbi: "hesperia-render-continuations-and-resume-graph-v1",
  progressiveEncodingAbi: "hesperia-closure-bound-progressive-response-chain-v1",
});

/**
 * Read the Runtime-owned semantic compatibility declaration used by update admission.
 *
 * `runtimeAbi` covers `CompiledCompatibleFacts` v3, `CompiledCompatiblePlan` v1, generated component
 * definitions and factories, and the root's preservation/rebinding behavior for props, native
 * topology, captures, state slots, effects and native-markup context. Change its identity when any
 * of those meanings changes.
 * `hydrationAbi` covers the Compiler's `CompiledRenderPlan` v1 continuations and component exports,
 * Runtime resume descriptors, and the ordinary `ResumeGraph` v1 value transfer. Change it when
 * generated continuation selection, descriptor joining, graph reconstruction or adoption semantics
 * change. `progressiveEncodingAbi` covers the closure-bound progressive shell v2, the response-scoped
 * graph delta v1, terminal/completion frames v1, the v1 progressive raw graph decoder, and the
 * `hesperia-progressive-chain-sha256-v1` digest-chain encoding. Change it when frame fields, ordering,
 * graph identity, closure binding or digest interpretation changes.
 * These are semantic contracts rather than physical Runtime identities, source digests, package
 * versions or development-wire versions. Keep the source anchors below aligned with their actual
 * declarations; a compatible protocol revision need not change an ABI unless its semantics change.
 */
export function readCompiledUpdateSemanticAbi(): CompiledUpdateSemanticAbi {
  void [
    compatibleFactsAbiAnchor,
    compiledUpdateAbiAnchor,
    compatiblePlanAbiAnchor,
    resumeGraphAbiAnchor,
    resumeGraphDeltaAbiAnchor,
    progressiveShellAbiAnchor,
    progressiveTerminalAbiAnchor,
    progressiveCompleteAbiAnchor,
    progressiveDigestAbiAnchor,
  ];
  return compiledUpdateSemanticAbi;
}

/** Physical runtime authority retained by the initial application root. */
export interface RetainedRuntimeEntry {
  /** Canonical immutable entry asset already loaded by the root. */
  readonly asset: string;
  /** Captured complete emitted runtime import/export closure identity. */
  readonly closureHash: string;
}

/**
 * Trusted compiler confinement proof for one exact pair of complete graphs.
 * Hashes identify the issuer's resolved proof; matching text does not derive it.
 */
export interface CompiledRouteRemountProof {
  /** Pair-proof protocol version. */
  readonly version: 2;
  /** Exact accepted build used by the compiler issuer. */
  readonly baseRevision: string;
  /** Exact candidate build used by the compiler issuer. */
  readonly candidateRevision: string;
  /** Complete accepted graph used by the compiler issuer. */
  readonly baseGraphHash: string;
  /** Complete candidate graph used by the compiler issuer. */
  readonly candidateGraphHash: string;
  /** Required physical runtime binding, checked against the live root by its lifecycle. */
  readonly runtimeEntry: RetainedRuntimeEntry;
  /** Exhaustive incompatible semantic changes established by the compiler. */
  readonly changes: readonly {
    /** Qualified semantic subject within the captured graphs. */
    readonly subject: string;
    /** Compiler-established incompatibility category. */
    readonly category: UpdateIncompatibility;
  }[];
  /** Affected compositions and their exact route-owner suffix cuts. */
  readonly affected: readonly {
    /** Composition drawn from the actual accepted build. */
    readonly base: CompiledRouteCompositionFacts;
    /** Corresponding composition drawn from the candidate build. */
    readonly candidate: CompiledRouteCompositionFacts;
    /** Root-to-leaf layout prefix whose actual owners remain live. */
    readonly retainedLayoutCount: number;
    /** Unique accepted definition inventory; shared suffix definitions are listed once across entries. */
    readonly baseComponents: readonly string[];
    /** Unique candidate definition inventory; shared suffix definitions are listed once across entries. */
    readonly candidateComponents: readonly string[];
  }[];
  /** Complete corresponding component remainder outside the remounted suffixes. */
  readonly retained: readonly {
    /** Preservation identity in the actual accepted component population. */
    readonly baseComponent: string;
    /** Preservation identity in the actual candidate component population. */
    readonly candidateComponent: string;
  }[];
  /** Exclusive old import lenses that no retained component may depend on. */
  readonly retiredImportOrigins: readonly string[];
  /** Identity of the compiler's resolved ownership, capture and import-boundary proof. */
  readonly boundaryHash: string;
}

/** A state slot retained within a compiler-corresponding component lifetime. */
export interface CompatibleStateSlot {
  /** Component preservation identity. */
  readonly component: string;
  /** State-slot preservation identity within that component. */
  readonly slot: string;
}

/** An effect registration within a compiler-corresponding component lifetime. */
export interface CompatibleEffect {
  /** Component preservation identity. */
  readonly component: string;
  /** Effect preservation identity within that component. */
  readonly effect: string;
}

/** Proven preservation/rebinding facts; runtime preparation and commit remain separate. */
export interface CompiledCompatiblePlan {
  /** Plan protocol version. */
  readonly version: 1;
  /** Revision against which this comparison was established. */
  readonly baseRevision: string;
  /** Revision whose generated behavior can be prepared. */
  readonly candidateRevision: string;
  /** Candidate stylesheets required before commit. */
  readonly requiredCss: readonly string[];
  /** Component preservation identities whose lifetimes can be retained. */
  readonly retainedComponents: readonly string[];
  /** Components whose complete ordered facts, including initializers, are unchanged. */
  readonly exactlyUnchangedComponents: readonly string[];
  /** Retained components whose generated render/handler behavior changed. */
  readonly rebindComponents: readonly string[];
  /** Slots whose current values survive, including compatible initializer edits. */
  readonly preservedStateSlots: readonly CompatibleStateSlot[];
  /** Registrations whose complete effect and dependency proof is unchanged. */
  readonly preservedEffects: readonly CompatibleEffect[];
  /** Corresponding registrations whose old cleanup and new effect must be scheduled. */
  readonly refreshedEffects: readonly CompatibleEffect[];
}

/** Comparison does not select a remount, reload or other fallback for missing proof. */
export type CompatibleComparison =
  | { readonly kind: "compatible"; readonly plan: CompiledCompatiblePlan }
  | { readonly kind: "unproved"; readonly reasons: readonly string[] };

/** Pure semantic decision; transport validation and runtime staging remain separate. */
export type CompiledUpdateComparison =
  | { readonly kind: "compatible"; readonly plan: CompiledCompatiblePlan }
  | {
      readonly kind: "route-remount";
      readonly proof: CompiledRouteRemountProof;
      readonly remainder: CompiledCompatiblePlan;
    }
  | {
      readonly kind: "reload";
      readonly categories: readonly UpdateIncompatibility[];
      readonly reasons: readonly string[];
    };

/**
 * Compare complete compiler facts without evaluating candidate code or mutating inputs.
 *
 * @param baseFacts Facts for the currently authoritative affected closure.
 * @param nextFacts Facts for the candidate's corresponding closure.
 * @returns A conservative preservation plan, or reasons that proof is incomplete.
 */
export function compareCompatibleFacts(
  baseFacts: CompiledCompatibleFacts,
  nextFacts: CompiledCompatibleFacts,
): CompatibleComparison {
  const reasons: string[] = [];

  inspectFacts(baseFacts, "base", reasons);

  inspectFacts(nextFacts, "candidate", reasons);

  if (reasons.length) return { kind: "unproved", reasons };

  if (baseFacts.components.length !== nextFacts.components.length)
    return { kind: "unproved", reasons: ["Component closure correspondence is not proven"] };

  const retainedComponents: string[] = [];
  const exactlyUnchangedComponents: string[] = [];
  const rebindComponents: string[] = [];
  const preservedStateSlots: CompatibleStateSlot[] = [];
  const preservedEffects: CompatibleEffect[] = [];
  const refreshedEffects: CompatibleEffect[] = [];

  for (const [index, base] of baseFacts.components.entries()) {
    const next = nextFacts.components[index]!;
    const component = next.preservation;

    if (base.preservation !== component) {
      reasons.push(`Component correspondence at position ${index} is not proven`);

      continue;
    }

    const props = comparePropsEvidence(base.props, next.props);
    const nativeMarkup = compareNativeMarkupEvidence(base.nativeMarkup, next.nativeMarkup);

    if (props.kind !== "same")
      reasons.push(`Component ${component} has ${props.kind} prop evidence`);

    if (nativeMarkup.kind !== "same")
      reasons.push(
        `Component ${component} has ${nativeMarkup.kind} native-markup context evidence`,
      );

    for (const proof of ["ownerHash", "nativeHash", "captureHash"] as const)
      if (base[proof] !== next[proof])
        reasons.push(`Component ${component} changed its ${proof} proof`);

    if (base.stateSlots.length !== next.stateSlots.length)
      reasons.push(`Component ${component} changed its state-slot correspondence`);
    else
      for (const [slotIndex, before] of base.stateSlots.entries()) {
        const after = next.stateSlots[slotIndex]!;
        const type = compareTypeEvidence(before.valueType, after.valueType);

        if (
          before.preservation !== after.preservation ||
          before.originHash !== after.originHash ||
          before.configurationHash !== after.configurationHash ||
          type.kind !== "same"
        )
          reasons.push(
            `Component ${component} has unproved state correspondence at position ${slotIndex}`,
          );
        else preservedStateSlots.push({ component, slot: after.preservation });
      }

    if (base.effects.length !== next.effects.length)
      reasons.push(`Component ${component} changed its effect-registration correspondence`);
    else
      for (const [effectIndex, before] of base.effects.entries()) {
        const after = next.effects[effectIndex]!;

        if (before.preservation !== after.preservation || before.scopeHash !== after.scopeHash) {
          reasons.push(
            `Component ${component} has unproved effect correspondence at position ${effectIndex}`,
          );

          continue;
        }

        const effect = { component, effect: after.preservation };

        if (before.transitiveHash === after.transitiveHash) preservedEffects.push(effect);
        else refreshedEffects.push(effect);
      }

    retainedComponents.push(component);

    if (
      base.ownerHash === next.ownerHash &&
      base.nativeHash === next.nativeHash &&
      base.captureHash === next.captureHash &&
      base.rebindHash === next.rebindHash &&
      nativeMarkup.kind === "same" &&
      base.stateSlots.length === next.stateSlots.length &&
      base.stateSlots.every((before, slotIndex) => {
        const after = next.stateSlots[slotIndex]!;

        return (
          before.preservation === after.preservation &&
          before.originHash === after.originHash &&
          before.configurationHash === after.configurationHash &&
          compareTypeEvidence(before.valueType, after.valueType).kind === "same" &&
          before.initializerHash === after.initializerHash
        );
      }) &&
      base.effects.length === next.effects.length &&
      props.kind === "same" &&
      base.effects.every((before, effectIndex) => {
        const after = next.effects[effectIndex]!;

        return (
          before.preservation === after.preservation &&
          before.scopeHash === after.scopeHash &&
          before.transitiveHash === after.transitiveHash
        );
      })
    )
      exactlyUnchangedComponents.push(component);

    if (base.rebindHash !== next.rebindHash) rebindComponents.push(component);
  }

  if (reasons.length) return { kind: "unproved", reasons };

  return {
    kind: "compatible",
    plan: {
      version: 1,
      baseRevision: baseFacts.revision,
      candidateRevision: nextFacts.revision,
      requiredCss: [...nextFacts.requiredCss],
      retainedComponents,
      exactlyUnchangedComponents,
      rebindComponents,
      preservedStateSlots,
      preservedEffects,
      refreshedEffects,
    },
  };
}

/**
 * Classify a validated update envelope against the actual accepted compiler facts.
 *
 * @param accepted Complete facts retained by the live update controller.
 * @param candidate Complete facts from the candidate's captured graph.
 * @param confinement Optional trusted compiler proof for this exact graph pair.
 * @returns Ordinary preservation, a proved route suffix remount, or semantic reload.
 * Transport validation, physical runtime binding and preparation failures belong to callers.
 */
export function compareUpdateFacts(
  accepted: CompiledUpdateFacts,
  candidate: CompiledUpdateFacts,
  confinement: CompiledRouteRemountProof | undefined,
): CompiledUpdateComparison {
  const reasons: string[] = [];
  const categories = new Set<UpdateIncompatibility>();
  const policy = compareProjectPolicy(accepted.projectPolicy, candidate.projectPolicy);
  const semanticAbi = readCompiledUpdateSemanticAbi();

  for (const [field, category] of [
    ["runtimeAbi", "runtime-abi"],
    ["hydrationAbi", "hydration"],
    ["progressiveEncodingAbi", "progressive-encoding"],
  ] as const) {
    if (accepted[field] !== semanticAbi[field] || candidate[field] !== semanticAbi[field]) {
      categories.add(category);
      reasons.push(`The ${field} does not match the current Runtime semantic contract`);
    }
  }

  if (policy.kind !== "same") {
    categories.add("unknown");
    reasons.push(`The project policy is ${policy.kind === "unproved" ? "unproved" : "changed"}`);

    return reloadComparison(reasons, categories);
  }

  if (
    !nonempty(accepted.styleTopologyHash) ||
    !nonempty(candidate.styleTopologyHash) ||
    accepted.styleTopologyHash !== candidate.styleTopologyHash
  ) {
    categories.add("unknown");
    reasons.push("The styleTopologyHash identity changed or is unproved");
  }

  if (
    confinement &&
    (confinement.baseRevision !== accepted.revision ||
      confinement.candidateRevision !== candidate.revision ||
      confinement.baseGraphHash !== accepted.graphHash ||
      confinement.candidateGraphHash !== candidate.graphHash)
  ) {
    categories.add("unknown");
    reasons.push("The confinement proof does not match the actual accepted and candidate graphs");
  }

  const inspectionStart = reasons.length;

  inspectFacts(accepted, "base", reasons);

  inspectFacts(candidate, "candidate", reasons);

  const baseCompositions = inspectUpdateCompositions(accepted, "base", reasons);
  const nextCompositions = inspectUpdateCompositions(candidate, "candidate", reasons);
  const types = compareUpdateTypeEvidence(
    accepted,
    candidate,
    baseCompositions,
    nextCompositions,
    confinement,
  );

  if (types.unprovedReasons.length) {
    categories.add("unknown");
    reasons.push(...types.unprovedReasons);
  }

  if (types.stateChanged) {
    categories.add("unknown");
    reasons.push("A retained state type changed under the current update protocol");
  }

  if (types.propsChanged) categories.add("props-abi");

  if (reasons.length > inspectionStart) categories.add("unknown");

  if (reasons.length) return reloadComparison(reasons, categories);

  if (
    types.propsChanged &&
    confinement &&
    !confinement.changes.some((change) => change.category === "props-abi")
  ) {
    categories.add("unknown");
    reasons.push("The confinement proof does not classify the typed prop change as props-abi");
  }

  if (
    !types.propsChanged &&
    confinement?.changes.some((change) => change.category === "props-abi")
  ) {
    categories.add("unknown");
    reasons.push("The confinement proof claims props-abi without a typed prop difference");
  }

  if (reasons.length) return reloadComparison(reasons, categories);

  if (confinement) {
    for (const change of confinement.changes) {
      if (change.category !== "route-contract" && change.category !== "props-abi") {
        categories.add(change.category);
        reasons.push(`The compiler classified ${change.subject} as ${change.category}`);
      }
    }
  }

  for (const base of baseCompositions.values()) {
    const corresponding = confinement?.affected.find(
      (entry) => entry.base.identity === base.identity,
    );
    const next = nextCompositions.get(corresponding?.candidate.identity ?? base.identity);

    if (next && base.admissionHash !== next.admissionHash) {
      categories.add("unknown");
      reasons.push(`Composition ${base.identity} changed its admission authority`);
    }
  }

  if (reasons.length) return reloadComparison(reasons, categories);

  const preservation = compareCompatibleFacts(accepted, candidate);
  const sameCompositions =
    baseCompositions.size === nextCompositions.size &&
    [...baseCompositions.values()].every((base) => {
      const next = nextCompositions.get(base.identity);

      return next !== undefined && sameComposition(base, next);
    });

  if (preservation.kind === "compatible" && sameCompositions) return preservation;

  if (!confinement) {
    return reloadComparison(
      [
        ...(preservation.kind === "unproved" ? preservation.reasons : []),
        "No compiler confinement proof covers the incompatible route composition",
      ],
      categories,
    );
  }

  const remainder = inspectConfinement(
    accepted,
    candidate,
    confinement,
    baseCompositions,
    nextCompositions,
    reasons,
  );

  if (!remainder) return reloadComparison(reasons, categories);

  const comparison = compareCompatibleFacts(remainder.base, remainder.candidate);

  if (comparison.kind !== "compatible") return reloadComparison(comparison.reasons, categories);

  return { kind: "route-remount", proof: confinement, remainder: comparison.plan };
}

interface UpdateTypeEvidenceComparison {
  readonly propsChanged: boolean;
  readonly stateChanged: boolean;
  readonly unprovedReasons: readonly string[];
}

function compareUpdateTypeEvidence(
  accepted: CompiledUpdateFacts,
  candidate: CompiledUpdateFacts,
  baseCompositions: ReadonlyMap<string, CompiledRouteCompositionFacts>,
  nextCompositions: ReadonlyMap<string, CompiledRouteCompositionFacts>,
  confinement: CompiledRouteRemountProof | undefined,
): UpdateTypeEvidenceComparison {
  const baseComponents = new Map(
    accepted.components.map((component) => [component.preservation, component]),
  );
  const nextComponents = new Map(
    candidate.components.map((component) => [component.preservation, component]),
  );
  const componentPairs = new Set<string>();
  const comparedBaseComponents = new Set<string>();
  const comparedNextComponents = new Set<string>();
  const comparedBaseSlots = new Set<string>();
  const comparedNextSlots = new Set<string>();
  const unprovedReasons: string[] = [];
  let propsChanged = false;
  let stateChanged = false;

  const compareComponentPair = (baseId: string, nextId: string): void => {
    const pairKey = `${baseId}\u0000${nextId}`;

    if (componentPairs.has(pairKey)) return;

    componentPairs.add(pairKey);

    const before = baseComponents.get(baseId);
    const after = nextComponents.get(nextId);

    if (!before || !after) {
      unprovedReasons.push(
        "A typed component reference does not join the complete component population",
      );

      return;
    }

    comparedBaseComponents.add(baseId);
    comparedNextComponents.add(nextId);

    const props = comparePropsEvidence(before.props, after.props);
    const nativeMarkup = compareNativeMarkupEvidence(before.nativeMarkup, after.nativeMarkup);

    if (props.kind === "unproved")
      unprovedReasons.push(`Component prop evidence is unproved: ${props.reason}`);

    if (props.kind === "changed") propsChanged = true;

    if (nativeMarkup.kind !== "same")
      unprovedReasons.push(`Native-markup context is ${nativeMarkup.kind}`);

    const afterSlots = new Map(after.stateSlots.map((slot) => [slot.preservation, slot]));

    for (const beforeSlot of before.stateSlots) {
      const afterSlot = afterSlots.get(beforeSlot.preservation);

      if (!afterSlot) continue;

      comparedBaseSlots.add(`${baseId}\u0000${beforeSlot.preservation}`);
      comparedNextSlots.add(`${nextId}\u0000${afterSlot.preservation}`);

      const type = compareTypeEvidence(beforeSlot.valueType, afterSlot.valueType);

      if (type.kind === "unproved")
        unprovedReasons.push(`State type evidence is unproved: ${type.reason}`);

      if (type.kind === "changed") stateChanged = true;
    }
  };

  for (const component of accepted.components) {
    if (nextComponents.has(component.preservation))
      compareComponentPair(component.preservation, component.preservation);
  }

  for (const base of baseCompositions.values()) {
    const affected = confinement?.affected.find((entry) => entry.base.identity === base.identity);
    const next = nextCompositions.get(affected?.candidate.identity ?? base.identity);

    if (!next) continue;

    for (const role of base.roles) {
      const corresponding = next.roles.find((candidateRole) => candidateRole.slot === role.slot);

      if (corresponding) compareComponentPair(role.component, corresponding.component);
    }
  }

  for (const component of accepted.components) {
    if (
      !comparedBaseComponents.has(component.preservation) &&
      hasOpaquePropEvidence(component.props)
    )
      unprovedReasons.push("An opaque prop location has no corresponding component or role");

    if (
      !comparedBaseComponents.has(component.preservation) &&
      component.nativeMarkup?.kind === "sites"
    )
      unprovedReasons.push(
        "A native-markup context population has no corresponding component or route role",
      );

    for (const slot of component.stateSlots)
      if (
        !comparedBaseSlots.has(`${component.preservation}\u0000${slot.preservation}`) &&
        slot.valueType.kind === "unchanged-inputs"
      )
        unprovedReasons.push("An opaque state location has no corresponding state slot");
  }

  for (const component of candidate.components) {
    if (
      !comparedNextComponents.has(component.preservation) &&
      hasOpaquePropEvidence(component.props)
    )
      unprovedReasons.push("An opaque prop location has no corresponding component or role");

    if (
      !comparedNextComponents.has(component.preservation) &&
      component.nativeMarkup?.kind === "sites"
    )
      unprovedReasons.push(
        "A candidate native-markup context population has no corresponding component or route role",
      );

    for (const slot of component.stateSlots)
      if (
        !comparedNextSlots.has(`${component.preservation}\u0000${slot.preservation}`) &&
        slot.valueType.kind === "unchanged-inputs"
      )
        unprovedReasons.push("An opaque state location has no corresponding state slot");
  }

  return { propsChanged, stateChanged, unprovedReasons };
}

function hasOpaquePropEvidence(props: CompiledPropsEvidence): boolean {
  if (props.kind === "unproved") return true;
  if (props.kind === "none") return false;

  return props.entries.some(
    (entry) =>
      entry.mappedType.kind === "unchanged-inputs" ||
      entry.authoredType?.kind === "unchanged-inputs",
  );
}

function compareProjectPolicy(
  before: CompiledRootPolicyEvidence | undefined,
  after: CompiledRootPolicyEvidence | undefined,
): TypeComparison {
  if (!before || !after)
    return { kind: "unproved", reason: "Root project policy evidence is missing" };

  if (before.kind === "unproved") return { kind: "unproved", reason: before.reason };
  if (after.kind === "unproved") return { kind: "unproved", reason: after.reason };

  if (before.kind !== "resolved" || after.kind !== "resolved")
    return { kind: "unproved", reason: "Root project policy evidence has an unsupported form" };

  const beforePolicy = before.policy;
  const afterPolicy = after.policy;

  if (!validProjectPolicy(beforePolicy) || !validProjectPolicy(afterPolicy))
    return { kind: "unproved", reason: "Root project policy values are malformed" };

  const beforeAssets = readResolvedGeneratedAssets(before.generatedAssets);
  const afterAssets = readResolvedGeneratedAssets(after.generatedAssets);

  if (!beforeAssets || !afterAssets)
    return { kind: "unproved", reason: "Generated-asset root evidence is missing or malformed" };

  const rootsEqual =
    beforeAssets.root.kind === "path"
      ? afterAssets.root.kind === "path" && beforeAssets.root.pathname === afterAssets.root.pathname
      : afterAssets.root.kind === "url" && beforeAssets.root.href === afterAssets.root.href;
  const assetsEqual =
    rootsEqual &&
    beforeAssets.moduleCredentials === afterAssets.moduleCredentials &&
    beforeAssets.credentials === afterAssets.credentials;

  return beforePolicy.allowUnsafeEmbed === afterPolicy.allowUnsafeEmbed &&
    beforePolicy.channelDefaults.sendTimeoutMs === afterPolicy.channelDefaults.sendTimeoutMs &&
    beforePolicy.channelDefaults.maxPendingSends === afterPolicy.channelDefaults.maxPendingSends &&
    assetsEqual
    ? { kind: "same" }
    : { kind: "changed" };
}

function validProjectPolicy(policy: CompiledProjectPolicy): boolean {
  const defaults = policy?.channelDefaults;

  return (
    typeof policy?.allowUnsafeEmbed === "boolean" &&
    typeof defaults?.sendTimeoutMs === "number" &&
    Number.isFinite(defaults.sendTimeoutMs) &&
    defaults.sendTimeoutMs > 0 &&
    Number.isSafeInteger(defaults.maxPendingSends) &&
    defaults.maxPendingSends > 0
  );
}

function reloadComparison(
  reasons: readonly string[],
  categories: ReadonlySet<UpdateIncompatibility> = new Set(),
): Extract<CompiledUpdateComparison, { readonly kind: "reload" }> {
  return {
    kind: "reload",
    categories: categories.size ? [...categories] : ["unknown"],
    reasons: [...reasons],
  };
}

function inspectUpdateCompositions(
  facts: CompiledUpdateFacts,
  label: string,
  reasons: string[],
): Map<string, CompiledRouteCompositionFacts> {
  const compositions = new Map<string, CompiledRouteCompositionFacts>();

  if (facts.updateVersion !== 5 || !nonempty(facts.graphHash))
    reasons.push(`${label} has no supported complete update graph`);

  const componentCounts = new Map<string, number>();

  for (const component of facts.components)
    componentCounts.set(
      component.preservation,
      (componentCounts.get(component.preservation) ?? 0) + 1,
    );

  for (const composition of facts.compositions) {
    if (
      !nonempty(composition.identity) ||
      compositions.has(composition.identity) ||
      !nonempty(composition.routeId) ||
      !nonempty(composition.contractHash) ||
      !composition.roles.length
    )
      reasons.push(`${label} has an incomplete or duplicate route composition`);

    compositions.set(composition.identity, composition);

    if (!nonempty(composition.admissionHash))
      reasons.push(`${label} composition ${composition.identity} has unproved admission authority`);

    const slots = new Set<string>();

    for (const role of composition.roles) {
      if (
        !nonempty(role.slot) ||
        slots.has(role.slot) ||
        !nonempty(role.nodeId) ||
        !nonempty(role.component) ||
        componentCounts.get(role.component) !== 1
      )
        reasons.push(
          `${label} composition ${composition.identity} has incomplete role correspondence`,
        );

      slots.add(role.slot);
    }
  }

  return compositions;
}

function sameComposition(
  base: CompiledRouteCompositionFacts,
  next: CompiledRouteCompositionFacts,
): boolean {
  return (
    base.identity === next.identity &&
    base.routeId === next.routeId &&
    base.contractHash === next.contractHash &&
    base.admissionHash === next.admissionHash &&
    base.roles.length === next.roles.length &&
    base.roles.every((role, index) => {
      const corresponding = next.roles[index]!;

      return (
        role.slot === corresponding.slot &&
        role.nodeId === corresponding.nodeId &&
        role.component === corresponding.component
      );
    })
  );
}

function inspectConfinement(
  accepted: CompiledUpdateFacts,
  candidate: CompiledUpdateFacts,
  proof: CompiledRouteRemountProof,
  baseCompositions: ReadonlyMap<string, CompiledRouteCompositionFacts>,
  nextCompositions: ReadonlyMap<string, CompiledRouteCompositionFacts>,
  reasons: string[],
):
  | { readonly base: CompiledCompatibleFacts; readonly candidate: CompiledCompatibleFacts }
  | undefined {
  const baseComponents = new Map(
    accepted.components.map((component) => [component.preservation, component]),
  );
  const nextComponents = new Map(
    candidate.components.map((component) => [component.preservation, component]),
  );
  const baseSuffixComponents = new Set(proof.affected.flatMap((entry) => entry.baseComponents));
  const nextSuffixComponents = new Set(
    proof.affected.flatMap((entry) => entry.candidateComponents),
  );
  const affectedBase = new Set<string>();
  const affectedNext = new Set<string>();
  const affectedBaseRoutes = new Set<string>();
  const affectedNextRoutes = new Set<string>();
  const retained = new Map<string, string>();
  const retainedNext = new Set<string>();
  const changes = new Map<string, Set<UpdateIncompatibility>>();
  const retiredImports = new Set<string>();

  if (
    proof.version !== 2 ||
    !nonempty(proof.boundaryHash) ||
    !nonempty(proof.runtimeEntry.asset) ||
    !nonempty(proof.runtimeEntry.closureHash) ||
    !proof.affected.length ||
    !proof.changes.length
  )
    reasons.push("The compiler confinement proof has incomplete boundary, runtime or change facts");

  for (const change of proof.changes) {
    const categories = changes.get(change.subject) ?? new Set<UpdateIncompatibility>();

    if (!nonempty(change.subject) || categories.has(change.category))
      reasons.push("The confinement change inventory has missing or duplicate semantic subjects");

    categories.add(change.category);
    changes.set(change.subject, categories);
  }

  for (const origin of proof.retiredImportOrigins) {
    if (!nonempty(origin) || retiredImports.has(origin))
      reasons.push("The confinement import retirement inventory has missing or duplicate origins");

    retiredImports.add(origin);
  }

  for (const pair of proof.retained) {
    if (
      !baseComponents.has(pair.baseComponent) ||
      !nextComponents.has(pair.candidateComponent) ||
      retained.has(pair.baseComponent) ||
      retainedNext.has(pair.candidateComponent)
    )
      reasons.push("The retained remainder has missing or duplicate component correspondence");

    retained.set(pair.baseComponent, pair.candidateComponent);
    retainedNext.add(pair.candidateComponent);
  }

  for (const entry of proof.affected) {
    const base = baseCompositions.get(entry.base.identity);
    const next = nextCompositions.get(entry.candidate.identity);

    if (
      !base ||
      !next ||
      !sameComposition(base, entry.base) ||
      !sameComposition(next, entry.candidate) ||
      affectedBaseRoutes.has(entry.base.identity) ||
      affectedNextRoutes.has(entry.candidate.identity)
    )
      reasons.push(
        "The affected composition inventory does not correspond to the actual graph pair",
      );

    affectedBaseRoutes.add(entry.base.identity);
    affectedNextRoutes.add(entry.candidate.identity);

    for (const component of entry.baseComponents) {
      if (!baseComponents.has(component) || affectedBase.has(component) || retained.has(component))
        reasons.push(
          "The accepted affected/remainder inventory is not a disjoint component partition",
        );

      affectedBase.add(component);
    }

    for (const component of entry.candidateComponents) {
      if (
        !nextComponents.has(component) ||
        affectedNext.has(component) ||
        retainedNext.has(component)
      )
        reasons.push(
          "The candidate affected/remainder inventory is not a disjoint component partition",
        );

      affectedNext.add(component);
    }

    if (!base || !next) continue;

    const count = entry.retainedLayoutCount;

    if (
      !Number.isSafeInteger(count) ||
      count < 0 ||
      count >= base.roles.length ||
      count >= next.roles.length
    ) {
      reasons.push(
        "The confinement cut is not an actual layout prefix followed by a terminal view suffix",
      );

      continue;
    }

    for (const [index, role] of base.roles.entries()) {
      const corresponding = next.roles[index];

      if (index < count) {
        if (
          !corresponding ||
          role.slot !== corresponding.slot ||
          role.nodeId !== corresponding.nodeId ||
          role.component !== corresponding.component ||
          retained.get(role.component) !== corresponding.component
        )
          reasons.push(
            "The confinement prefix does not retain the actual corresponding layout roles",
          );
      } else if (!baseSuffixComponents.has(role.component))
        reasons.push(
          "The accepted route suffix contains a component outside its affected inventory",
        );
    }

    for (const role of next.roles.slice(count)) {
      if (!nextSuffixComponents.has(role.component))
        reasons.push(
          "The candidate route suffix contains a component outside its affected inventory",
        );
    }
  }

  if (
    affectedBase.size + retained.size !== baseComponents.size ||
    affectedNext.size + retainedNext.size !== nextComponents.size
  )
    reasons.push("The confinement inventories do not exhaust both complete component populations");

  for (const base of baseCompositions.values()) {
    if (affectedBaseRoutes.has(base.identity)) continue;

    const next = nextCompositions.get(base.identity);

    if (
      !next ||
      affectedNextRoutes.has(next.identity) ||
      !sameComposition(base, next) ||
      base.roles.some((role) => retained.get(role.component) !== role.component)
    )
      reasons.push(`Composition ${base.identity} lies outside the proved compatible remainder`);
  }

  for (const next of nextCompositions.values()) {
    if (
      !affectedNextRoutes.has(next.identity) &&
      (!baseCompositions.has(next.identity) || affectedBaseRoutes.has(next.identity))
    )
      reasons.push(`Candidate composition ${next.identity} has no proved base correspondence`);
  }

  if (reasons.length) return undefined;

  const baseRemainder = accepted.components.filter((component) =>
    retained.has(component.preservation),
  );
  const nextRemainder = baseRemainder.map((component) =>
    nextComponents.get(retained.get(component.preservation)!)!,
  );

  return {
    base: { ...accepted, components: baseRemainder },
    candidate: { ...candidate, components: nextRemainder },
  };
}

function inspectFacts(facts: CompiledCompatibleFacts, label: string, reasons: string[]): void {
  if (facts.version !== 3) reasons.push(`${label} has an unsupported compatible-facts version`);

  if (!nonempty(facts.revision)) reasons.push(`${label} has no immutable revision`);

  if (facts.evaluationSafe !== true) reasons.push(`${label} module evaluation is not proven safe`);

  if (!Array.isArray(facts.requiredCss) || facts.requiredCss.some((css) => !nonempty(css)))
    reasons.push(`${label} has incomplete required-CSS facts`);

  if (!Array.isArray(facts.components)) {
    reasons.push(`${label} has no complete component closure`);

    return;
  }

  const components = new Set<string>();
  let nativeMarkupSiteCount = 0;

  for (const component of facts.components) {
    const key = component.preservation;

    if (!nonempty(key) || components.has(key))
      reasons.push(`${label} has missing or duplicate component preservation identities`);

    components.add(key);

    for (const proof of ["ownerHash", "nativeHash", "captureHash", "rebindHash"] as const)
      if (!nonempty(component[proof]))
        reasons.push(`${label} component ${key} has no ${proof} proof`);

    const props = comparePropsEvidence(component.props, component.props);

    if (props.kind === "unproved")
      reasons.push(`${label} component ${key} has unproved props: ${props.reason}`);

    const nativeMarkup = compareNativeMarkupEvidence(
      component.nativeMarkup,
      component.nativeMarkup,
    );

    if (nativeMarkup.kind === "unproved")
      reasons.push(
        `${label} component ${key} has unproved native-markup context: ${nativeMarkup.reason}`,
      );

    if (component.nativeMarkup?.kind === "sites") {
      nativeMarkupSiteCount += component.nativeMarkup.entries.length;

      if (nativeMarkupSiteCount > MAX_COMPILED_NATIVE_MARKUP_SITES)
        reasons.push(`${label} exceeds the native-markup site limit`);
    }

    if (!Array.isArray(component.stateSlots) || !Array.isArray(component.effects)) {
      reasons.push(`${label} component ${key} has incomplete slot/effect facts`);

      continue;
    }

    const slots = new Set<string>();

    for (const slot of component.stateSlots) {
      if (!nonempty(slot.preservation) || slots.has(slot.preservation))
        reasons.push(
          `${label} component ${key} has missing or duplicate state preservation identities`,
        );

      slots.add(slot.preservation);

      for (const proof of ["originHash", "configurationHash", "initializerHash"] as const)
        if (!nonempty(slot[proof]))
          reasons.push(`${label} component ${key} has an incomplete state ${proof} proof`);

      const valueType = compareTypeEvidence(slot.valueType, slot.valueType);

      if (valueType.kind === "unproved")
        reasons.push(`${label} component ${key} has unproved state type evidence`);
    }

    const effects = new Set<string>();

    for (const effect of component.effects) {
      if (!nonempty(effect.preservation) || effects.has(effect.preservation))
        reasons.push(
          `${label} component ${key} has missing or duplicate effect preservation identities`,
        );

      effects.add(effect.preservation);

      if (!nonempty(effect.scopeHash) || !nonempty(effect.transitiveHash))
        reasons.push(`${label} component ${key} has an incomplete effect scope/dependency proof`);
    }
  }
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
