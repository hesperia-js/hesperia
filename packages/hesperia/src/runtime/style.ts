import {
  developmentOwnerRetentionFor,
  RenderFault,
  type Owner,
  type OwnerStyleLifecycle,
} from "./owner.ts";
import {
  beginDevelopmentAttemptAcquisition,
  beginDevelopmentMemberAcquisition,
  beginDevelopmentPhysicalRemovalForAcquisition,
  beginDevelopmentResourceRelease,
  completeDevelopmentPhysicalRemoval,
  completeDevelopmentSynchronousResourceRelease,
  failDevelopmentPhysicalRemoval,
  failDevelopmentSynchronousAcquisition,
  failDevelopmentSynchronousResourceRelease,
  readCurrentDevelopmentOwnerExecutionOrigin,
  recordDevelopmentObservationDebt,
  recordDevelopmentSynchronousAcquisition,
  transferDevelopmentAcquisitionToRootSlot,
  type DevelopmentAcquisition,
  type DevelopmentAttemptRetention,
} from "./development-retention.ts";
import {
  applyCapturedSetter,
  capturedLinkMediaSetter,
  capturedLinkPrototype,
  captureOwnedMedia,
} from "#hesperia-style-link-media";
import type { DevelopmentStyleRevisionPlan } from "./update-protocol.ts";

declare const styleIdBrand: unique symbol;
declare const styleOwnerIdBrand: unique symbol;
declare const styleEntryIdBrand: unique symbol;
declare const styleCompositionIdBrand: unique symbol;

/** Compiler identity for one logical stylesheet root. */
export type StyleId = string & { readonly [styleIdBrand]: true };

/** Compiler identity for one component definition that owns CSS directly. */
export type StyleOwnerId = string & { readonly [styleOwnerIdBrand]: true };

/** Compiler identity for one module's static CSS closure. */
export type StyleEntryId = string & { readonly [styleEntryIdBrand]: true };

/** Compiler identity for one ordered route or Document view. */
export type StyleCompositionId = string & { readonly [styleCompositionIdBrand]: true };

/** One logical stylesheet and its current emitted bytes. */
export interface StyleAsset {
  /** Stable identity across CSS-only revisions. */
  readonly id: StyleId;
  /** Changes when the emitted CSS bytes change. */
  readonly revision: string;
  /** Browser-resolvable URL of the emitted stylesheet. */
  readonly href: string;
  /** Authored native link state retained for imported-markup stylesheet roots. */
  readonly link?: {
    readonly rel: string;
    readonly media?: string;
    readonly disabled?: boolean;
    readonly title?: string;
    readonly requestAttributes?: Readonly<Record<string, string>>;
  };
}

/** Direct styles owned by one compiled component definition. */
export interface OwnerStyleBinding {
  /** Stable definition identity, not an Owner instance. */
  readonly ownerId: StyleOwnerId;
  /** Styles directly owned by this definition. */
  readonly styles: readonly StyleId[];
}

/** Ordered static CSS closure of one compiled module. */
export interface StyleEntry {
  /** Stable compiled module identity. */
  readonly entryId: StyleEntryId;
  /** Full dependency closure in first-source-encounter order. */
  readonly closure: readonly StyleId[];
}

/** Ordered CSS vector for one destination, loading, error, or Document view. */
export interface StyleComposition {
  /** Stable view identity. */
  readonly compositionId: StyleCompositionId;
  /** Referenced modules in source order. */
  readonly entries: readonly StyleEntryId[];
  /** Deduplicated cascade order merged from those entries. */
  readonly styles: readonly StyleId[];
}

type StyleCommitPreparation =
  | { readonly ready: true; readonly commit: () => void }
  | { readonly ready: false; readonly fault: unknown };

type NativeLinkMediaSetter = (this: HTMLLinkElement, value: string) => void;

/** Private compiler/build/runtime handoff for CSS assets and ownership. */
export interface CompiledStylePlan {
  /** Current emitted bytes for every logical style. */
  readonly assets: readonly StyleAsset[];
  /** Direct style references for each compiled definition. */
  readonly owners: readonly OwnerStyleBinding[];
  /** Ordered module closures. */
  readonly entries: readonly StyleEntry[];
  /** Ordered view vectors. */
  readonly compositions: readonly StyleComposition[];
}

/**
 * @internal Map a decoded development style revision to the runtime's nominal plan.
 *
 * The style runtime validates duplicate IDs and references when it prepares the revision.
 *
 * @param plan Style data returned by the existing development-event decoder.
 * @param relativeTo Definitions URL used to resolve relative stylesheet paths.
 * @returns The runtime plan with this module's nominal style identity types.
 */
export function compileDevelopmentStyleRevisionPlan(
  plan: DevelopmentStyleRevisionPlan,
  relativeTo: URL,
): CompiledStylePlan {
  return {
    assets: plan.assets.map(({ id, revision, path, link }) => ({
      id: id as StyleId,
      revision,
      ...(link === undefined ? {} : { link }),
      href: path.startsWith("./") || path.startsWith("../") ? new URL(path, relativeTo).href : path,
    })),
    owners: Object.freeze(
      plan.owners.map((owner) =>
        Object.freeze({
          ownerId: owner.ownerId as StyleOwnerId,
          styles: Object.freeze(owner.styles.map((id) => id as StyleId)),
        }),
      ),
    ),
    entries: Object.freeze(
      plan.entries.map((entry) =>
        Object.freeze({
          entryId: entry.entryId as StyleEntryId,
          closure: Object.freeze(entry.closure.map((id) => id as StyleId)),
        }),
      ),
    ),
    compositions: Object.freeze(
      plan.compositions.map((composition) =>
        Object.freeze({
          compositionId: composition.compositionId as StyleCompositionId,
          entries: Object.freeze(composition.entries.map((id) => id as StyleEntryId)),
          styles: Object.freeze(composition.styles.map((id) => id as StyleId)),
        }),
      ),
    ),
  };
}

/** A retained, inactive module or composition preparation. */
export interface StyleEntryLease {
  /** Release this caller's preparation reference. Idempotent. */
  release(): void;
}

/** A prepared cascade vector that can be selected by one mounted root. */
export interface PreparedStyleGroupLease extends StyleEntryLease {
  /** Select the ready vector for this independent mounted root synchronously. */
  activate(rootOwner: Owner): void;
}

/** A loaded CSS revision staged for synchronous publication. */
export interface PreparedStyleRevision extends StyleEntryLease {
  /** Capture a synchronous commit using the browser-native setter and every retained vector. */
  prepareCommit(): StyleCommitPreparation;

  /** Replace this runtime's current CSS bytes without replacing live DOM. */
  publish(): void;
}

/** Direct target preparation with a synchronous readiness branch. */
export interface TargetEntryPreparation extends PreparedStyleGroupLease {
  /** True only when this exact target-head group is already ready on return. */
  readonly ready: boolean;
  /** Resolve when the target-head links load; reject with the required CSS fault. */
  readonly settled: Promise<void>;
}

type DevelopmentStyleRetentionContext =
  | { readonly kind: "owner"; readonly owner: Owner }
  | { readonly kind: "attempt"; readonly attempt: DevelopmentAttemptRetention };

/** Private generated-module seam for the runtime's stylesheet engine. */
export interface InternalStyleRuntime {
  /** Associate a compiled component function with its entry and optional Document view. */
  bindEntry(
    definition: Function,
    entryId: StyleEntryId,
    documentCompositionId?: StyleCompositionId,
  ): void;

  /** Prepare a complete module closure without activating its sheets. */
  preloadEntry(
    entryId: StyleEntryId,
    head: HTMLHeadElement,
    retention?: DevelopmentStyleRetentionContext,
  ): Promise<PreparedStyleGroupLease>;

  /** Acquire a module closure in a direct mount's actual head. */
  prepareDirectTarget(
    entryId: StyleEntryId,
    head: HTMLHeadElement,
    retention?: DevelopmentStyleRetentionContext,
  ): TargetEntryPreparation;

  /** Prepare an ordered route or Document vector in its installed head. */
  prepareInstalledHead(
    compositionId: StyleCompositionId,
    head: HTMLHeadElement,
    signal?: AbortSignal,
    retention?: DevelopmentStyleRetentionContext,
  ): Promise<PreparedStyleGroupLease>;

  /** Bind a generated component definition's direct styles to its actual Owner. */
  bindStyles(owner: Owner, ownerId: StyleOwnerId): void;

  /** Stage a CSS-only revision for every retained vector in this head. */
  prepareRevision(
    next: CompiledStylePlan,
    head: HTMLHeadElement,
    signal?: AbortSignal,
    requiredStyles?: readonly StyleId[],
    retention?: DevelopmentStyleRetentionContext,
  ): Promise<PreparedStyleRevision>;
}

interface NormalizedPlan {
  readonly vectors: WeakSet<readonly StyleId[]>;
  readonly physicalKeys: WeakMap<readonly StyleId[], string>;
  readonly assets: Map<StyleId, StyleAsset>;
  readonly owners: Map<StyleOwnerId, readonly StyleId[]>;
  readonly entries: Map<StyleEntryId, readonly StyleId[]>;
  readonly compositions: Map<StyleCompositionId, StyleComposition>;
}

type GroupStatus = "loading" | "ready" | "failed" | "cancelled";

interface PhysicalLinkState {
  readonly index: number;
  enabled: boolean;
  ordinarySheet: StyleSheet | null;
}

interface PhysicalStyleGroup {
  readonly head: HTMLHeadElement;
  readonly key: string;
  readonly styles: readonly StyleAsset[];
  readonly links: readonly HTMLLinkElement[];
  readonly linkStates: ReadonlyMap<StyleId, PhysicalLinkState>;
  readonly activeRefs: Map<StyleId, number>;
  readonly selectedRoots: Map<Owner, RuntimeState>;
  readonly leases: Set<LeaseRecord>;
  readonly sourceAcquisitions: Set<DevelopmentAcquisition>;
  readonly creationAcquisitions: Set<DevelopmentAcquisition>;
  readonly releasedAcquisitions: Set<DevelopmentAcquisition>;
  ready: Promise<void>;
  status: GroupStatus;
  failure: unknown;
  retained: number;
  retentionRemovalAttempted: boolean;

  resolveReady(): void;

  rejectReady(error: unknown): void;
}

interface LeaseRecord {
  readonly state: RuntimeState;
  readonly role: "preload" | "direct" | "composition" | "revision";
  readonly developmentAcquisition?: DevelopmentAcquisition;
  readonly revisionAttempt?: RevisionAttempt;
  group: PhysicalStyleGroup;
  released: boolean;
}

interface OwnerBindingRecord {
  readonly owner: Owner;
  readonly ownerId: string;
  readonly root: Owner;
  readonly styles: readonly StyleId[];
  active: boolean;
}

interface RootSelection {
  readonly root: Owner;
  readonly refs: Map<StyleId, number>;
  group: PhysicalStyleGroup;
}

interface PlannedRefUpdate {
  readonly style: StyleId;
  readonly count: number | undefined;
}

interface PlannedSelectionShift {
  readonly old: RootSelection;
  readonly next: RootSelection;
  readonly activateRefs: readonly PlannedRefUpdate[];
  deactivateRefs: readonly PlannedRefUpdate[];
}

interface PlannedLeaseShift {
  readonly lease: LeaseRecord;
  readonly old: PhysicalStyleGroup;
  readonly next: PhysicalStyleGroup;
}

type OwnedMedia = ReturnType<NonNullable<typeof captureOwnedMedia>>;

interface PreparedMediaUpdate {
  readonly state: PhysicalLinkState;
  readonly group: PhysicalStyleGroup;
  readonly style: StyleId;
  readonly enabled: boolean;
  readonly media: string;
  readonly target: {
    readonly link: HTMLLinkElement;
    readonly setter: NativeLinkMediaSetter | undefined;
    readonly prepared: ReturnType<OwnedMedia["prepare"]> | undefined;
    readonly ordinary?: ReturnType<typeof captureFallbackMedia>;
  };
}

interface RevisionCommitPlan {
  readonly shiftedSelections: readonly PlannedSelectionShift[];
  readonly shiftedLeases: readonly PlannedLeaseShift[];
  readonly mediaUpdates: readonly PreparedMediaUpdate[];
  readonly retiredGroups: readonly PhysicalStyleGroup[];
}

interface RevisionAttempt {
  readonly id: number;
  readonly state: RuntimeState;
  readonly head: HTMLHeadElement;
  readonly next: NormalizedPlan;
  readonly baseVersion: number;
  readonly staged: Map<string, PhysicalStyleGroup>;
  readonly stagedLeases: LeaseRecord[];
  readonly signal?: AbortSignal;
  abortListener?: () => void;
  readonly cancelled: Promise<never>;

  rejectCancelled(error: unknown): void;

  active: boolean;
  published: boolean;
  cancelReason?: unknown;
  invalidateCommit?: () => void;

  cancel(error: unknown): void;
}

interface RuntimeState extends OwnerStyleLifecycle {
  plan: NormalizedPlan;
  version: number;
  revisionAttemptId: number;
  readonly leases: Set<LeaseRecord>;
  readonly owners: Map<Owner, OwnerBindingRecord>;
  readonly selections: Map<Owner, RootSelection>;
  readonly releaseBoundRoots: WeakSet<Owner>;
  readonly revisions: Set<RevisionAttempt>;
}

interface EntryMountBinding {
  readonly runtime: InternalStyleRuntime;
  readonly entryId: StyleEntryId;
  readonly documentCompositionId?: StyleCompositionId;
}

const physicalGroups = new WeakMap<HTMLHeadElement, Map<string, PhysicalStyleGroup>>();
const physicalHeads = new WeakMap<Document, Set<HTMLHeadElement>>();
const entryMountBindings = new WeakMap<Function, EntryMountBinding>();
const selectedRootRuntimes = new WeakMap<Owner, RuntimeState>();
const recordedStyleAcquisitions = new WeakSet<DevelopmentAcquisition>();

function beginStyleGroupAcquisition(
  retention?: DevelopmentStyleRetentionContext,
): DevelopmentAcquisition | undefined {
  if (!retention) return undefined;

  const actualCall = Object.freeze({});

  if (retention.kind === "attempt")
    return beginDevelopmentAttemptAcquisition(
      retention.attempt,
      "physical-style-group",
      actualCall,
    );

  const ownerRetention = developmentOwnerRetentionFor(retention.owner);

  if (!ownerRetention) return undefined;

  const source = readCurrentDevelopmentOwnerExecutionOrigin(retention.owner);

  if (!source || !ownerRetention.memberships.has(source.assetAttemptId)) {
    recordDevelopmentObservationDebt(
      ownerRetention.member,
      ownerRetention.root,
      undefined,
      actualCall,
      new TypeError("Stylesheet acquisition lacks one exact admitted Owner source membership"),
    );
    return undefined;
  }

  return beginDevelopmentMemberAcquisition(
    ownerRetention.member,
    source.assetAttemptId,
    "physical-style-group",
    actualCall,
  );
}

function attachStyleGroupAcquisition(
  group: PhysicalStyleGroup,
  record: LeaseRecord,
  acquisition: DevelopmentAcquisition | undefined,
): void {
  if (!acquisition) return;

  if (!recordedStyleAcquisitions.has(acquisition)) {
    recordDevelopmentSynchronousAcquisition(acquisition, record);
    recordedStyleAcquisitions.add(acquisition);
  }

  group.sourceAcquisitions.add(acquisition);
}

function failUnrecordedStyleAcquisition(
  acquisition: DevelopmentAcquisition | undefined,
  originalCause: unknown,
): void {
  if (acquisition && !recordedStyleAcquisitions.has(acquisition))
    failDevelopmentSynchronousAcquisition(acquisition, originalCause);
}

function isCurrentHead(head: HTMLHeadElement): boolean {
  return head.ownerDocument.head === head;
}

function findRoot(owner: Owner): Owner {
  let root = owner;

  while (root.parent) root = root.parent;

  return root;
}

function includesOwner(owner: Owner, root: Owner): boolean {
  for (let current: Owner | null = owner; current; current = current.parent) {
    if (current === root) return true;
  }

  return false;
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function normalizePlan(plan: CompiledStylePlan): NormalizedPlan {
  const assets = new Map<StyleId, StyleAsset>();

  for (const asset of plan.assets) {
    if (!asset.id || !asset.revision || !asset.href)
      throw new RenderFault("style-plan", "Every stylesheet needs an id, revision, and URL");

    if (assets.has(asset.id))
      throw new RenderFault("style-plan", `Duplicate stylesheet id ${asset.id}`);

    assets.set(asset.id, Object.freeze({ ...asset }));
  }

  const owners = new Map<StyleOwnerId, readonly StyleId[]>();

  for (const binding of plan.owners) {
    if (owners.has(binding.ownerId))
      throw new RenderFault("style-plan", `Duplicate stylesheet owner ${binding.ownerId}`);

    const styles = [...binding.styles];

    if (new Set(styles).size !== styles.length)
      throw new RenderFault("style-plan", `Owner ${binding.ownerId} repeats a stylesheet`);

    for (const id of styles) {
      if (!assets.has(id))
        throw new RenderFault(
          "style-plan",
          `Owner ${binding.ownerId} references unknown style ${id}`,
        );
    }

    owners.set(binding.ownerId, Object.freeze(styles));
  }

  const entries = new Map<StyleEntryId, readonly StyleId[]>();

  for (const entry of plan.entries) {
    if (entries.has(entry.entryId))
      throw new RenderFault("style-plan", `Duplicate stylesheet entry ${entry.entryId}`);

    const closure = [...entry.closure];

    if (new Set(closure).size !== closure.length)
      throw new RenderFault("style-plan", `Entry ${entry.entryId} repeats a stylesheet`);

    for (const id of closure) {
      if (!assets.has(id))
        throw new RenderFault(
          "style-plan",
          `Entry ${entry.entryId} references unknown style ${id}`,
        );
    }

    entries.set(entry.entryId, Object.freeze(closure));
  }

  const compositions = new Map<StyleCompositionId, StyleComposition>();

  for (const composition of plan.compositions) {
    if (compositions.has(composition.compositionId))
      throw new RenderFault(
        "style-plan",
        `Duplicate stylesheet composition ${composition.compositionId}`,
      );

    const merged: StyleId[] = [];
    const seen = new Set<StyleId>();

    for (const entryId of composition.entries) {
      const closure = entries.get(entryId);

      if (!closure)
        throw new RenderFault(
          "style-plan",
          `Composition ${composition.compositionId} references unknown entry ${entryId}`,
        );

      for (const id of closure) {
        if (seen.has(id)) continue;

        seen.add(id);

        merged.push(id);
      }
    }

    if (!sameStringArray(merged, composition.styles))
      throw new RenderFault(
        "style-plan",
        `Composition ${composition.compositionId} does not match its ordered entry closures`,
      );

    compositions.set(
      composition.compositionId,
      Object.freeze({
        compositionId: composition.compositionId,
        entries: Object.freeze([...composition.entries]),
        styles: Object.freeze([...composition.styles]),
      }),
    );
  }

  const vectors = new WeakSet<readonly StyleId[]>();

  for (const closure of entries.values()) vectors.add(closure);
  for (const composition of compositions.values()) vectors.add(composition.styles);

  return { assets, owners, entries, compositions, vectors, physicalKeys: new WeakMap() };
}

function physicalKey(styles: readonly StyleAsset[]): string {
  return JSON.stringify(styles.map(({ id, revision, href, link }) => [id, revision, href, link]));
}

function linkLoad(link: HTMLLinkElement, asset: StyleAsset): Promise<void> {
  return new Promise((resolve, reject) => {
    const clean = (): void => {
      link.removeEventListener("load", loaded);

      link.removeEventListener("error", failed);
    };

    const loaded = (): void => {
      clean();

      if (!link.sheet) {
        reject(
          new RenderFault(
            "stylesheet-load",
            `Stylesheet ${asset.href} loaded without a usable CSSStyleSheet`,
          ),
        );
      } else resolve();
    };

    const failed = (): void => {
      clean();

      reject(new RenderFault("stylesheet-load", `Stylesheet ${asset.href} failed to load`));
    };

    link.addEventListener("load", loaded, { once: true });

    link.addEventListener("error", failed, { once: true });
  });
}

function registryFor(head: HTMLHeadElement): Map<string, PhysicalStyleGroup> {
  let heads = physicalHeads.get(head.ownerDocument);

  if (!heads) {
    heads = new Set();

    physicalHeads.set(head.ownerDocument, heads);
  }

  heads.add(head);

  let groups = physicalGroups.get(head);

  if (!groups) {
    groups = new Map();

    physicalGroups.set(head, groups);
  }

  return groups;
}

function createPhysicalGroup(
  head: HTMLHeadElement,
  styles: readonly StyleAsset[],
  sourceAcquisition?: DevelopmentAcquisition,
): PhysicalStyleGroup {
  const key = physicalKey(styles);

  const registry = registryFor(head);

  const existing = registry.get(key);

  if (existing && existing.status !== "failed" && existing.status !== "cancelled") return existing;

  let resolveReady!: () => void;
  let rejectReady!: (error: unknown) => void;

  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  void ready.catch(() => undefined);

  const links = styles.map(() => head.ownerDocument.createElement("link"));

  const group: PhysicalStyleGroup = {
    head,
    key,
    styles: Object.freeze([...styles]),
    links: Object.freeze(links),
    linkStates: new Map(
      styles.map(({ id }, index) => [id, { index, enabled: false, ordinarySheet: null }]),
    ),
    activeRefs: new Map(),
    selectedRoots: new Map(),
    leases: new Set(),
    sourceAcquisitions: new Set(),
    creationAcquisitions: new Set(),
    releasedAcquisitions: new Set(),
    ready,
    status: styles.length === 0 ? "ready" : "loading",
    failure: undefined,
    retained: 0,
    retentionRemovalAttempted: false,
    resolveReady,
    rejectReady,
  };

  if (sourceAcquisition) {
    recordDevelopmentSynchronousAcquisition(sourceAcquisition, group);
    recordedStyleAcquisitions.add(sourceAcquisition);
    group.sourceAcquisitions.add(sourceAcquisition);
    group.creationAcquisitions.add(sourceAcquisition);
  }

  try {
    registry.set(key, group);
  } catch (error) {
    group.status = "failed";
    group.failure = error;
    group.rejectReady(error);

    try {
      removePhysicalGroup(group);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Stylesheet group registration and cleanup failed",
      );
    }

    throw error;
  }

  if (!styles.length) {
    resolveReady();

    return group;
  }

  try {
    const loads = links.map((link, index) => {
      const asset = styles[index]!;

      link.rel = asset.link?.rel ?? "stylesheet";

      for (const [name, value] of Object.entries(asset.link?.requestAttributes ?? {}))
        link.setAttribute(name, value);

      if (asset.link?.title !== undefined) link.title = asset.link.title;

      link.media = "not all";

      link.setAttribute("data-hesperia-style-id", asset.id);

      link.setAttribute("data-hesperia-style-revision", asset.revision);

      link.href = asset.href;

      const loaded = linkLoad(link, asset);

      head.appendChild(link);

      return loaded;
    });

    void Promise.all(loads).then(
      () => {
        if (group.status !== "loading") return;

        for (const [index, asset] of styles.entries())
          if (asset.link?.disabled) links[index]!.disabled = true;

        group.status = "ready";

        group.resolveReady();
      },
      (error: unknown) => {
        if (group.status !== "loading") return;

        group.status = "failed";
        group.failure = error;

        group.rejectReady(error);

        removePhysicalGroup(group);
      },
    );
  } catch (error) {
    group.status = "failed";
    group.failure = error;
    group.rejectReady(error);

    try {
      removePhysicalGroup(group);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Stylesheet group creation and cleanup failed",
      );
    }

    throw error;
  }

  return group;
}

function removePhysicalGroup(group: PhysicalStyleGroup): void {
  const sourceAcquisitions = [...group.sourceAcquisitions];
  const releaseCall = sourceAcquisitions.length ? Object.freeze({}) : undefined;
  const releases: ReturnType<typeof beginDevelopmentResourceRelease>[] = [];
  const removals: {
    readonly parent: Node;
    readonly node: HTMLLinkElement;
    readonly debts: object[];
  }[] = [];
  const pendingDebts = new Set<object>();

  if (sourceAcquisitions.length) {
    if (group.retentionRemovalAttempted) return;

    group.retentionRemovalAttempted = true;

    try {
      for (const acquisition of sourceAcquisitions)
        releases.push(beginDevelopmentResourceRelease(acquisition, releaseCall!));

      for (const link of group.links) {
        const parent = link.parentNode;

        if (!parent) continue;

        const removal = { parent, node: link, debts: [] as object[] };

        removals.push(removal);

        for (const acquisition of sourceAcquisitions) {
          const debt = beginDevelopmentPhysicalRemovalForAcquisition(acquisition, parent, link);

          removal.debts.push(debt);
          pendingDebts.add(debt);
        }
      }
    } catch (error) {
      for (const debt of pendingDebts) failDevelopmentPhysicalRemoval(debt, error);

      for (const release of releases) failDevelopmentSynchronousResourceRelease(release, error);

      throw error;
    }
  }

  const registry = physicalGroups.get(group.head);

  if (registry?.get(group.key) === group) {
    registry.delete(group.key);

    if (!registry.size) physicalGroups.delete(group.head);
  }

  if (!sourceAcquisitions.length) {
    for (const link of group.links) link.parentNode?.removeChild(link);

    return;
  }

  try {
    for (const removal of removals) {
      removal.parent.removeChild(removal.node);

      for (const debt of removal.debts) {
        completeDevelopmentPhysicalRemoval(debt);
        pendingDebts.delete(debt);
      }
    }
  } catch (error) {
    for (const debt of pendingDebts) failDevelopmentPhysicalRemoval(debt, error);

    for (const release of releases) failDevelopmentSynchronousResourceRelease(release, error);

    throw error;
  }

  for (const release of releases) completeDevelopmentSynchronousResourceRelease(release);

  for (const acquisition of sourceAcquisitions) group.releasedAcquisitions.add(acquisition);

  group.sourceAcquisitions.clear();
}

function maybeCollectGroup(group: PhysicalStyleGroup): void {
  if (group.retained || group.selectedRoots.size) return;

  if ([...group.activeRefs.values()].some((count) => count > 0)) return;

  if (group.status === "loading") {
    group.status = "cancelled";

    group.failure = new RenderFault("stylesheet-cancelled", "Stylesheet preparation was released");

    group.rejectReady(group.failure);
  }

  removePhysicalGroup(group);
}

function groupFor(
  state: RuntimeState,
  head: HTMLHeadElement,
  ids: readonly StyleId[],
  plan = state.plan,
  sourceAcquisition?: DevelopmentAcquisition,
): PhysicalStyleGroup {
  if (!isCurrentHead(head))
    throw new RenderFault(
      "style-head-replaced",
      "Stylesheets require the target Document's current head",
    );

  retireDisconnectedHeads(head.ownerDocument, head);

  const key = plan.vectors.has(ids) ? plan.physicalKeys.get(ids) : undefined;
  const existing = key === undefined ? undefined : physicalGroups.get(head)?.get(key);

  if (existing && existing.status !== "failed" && existing.status !== "cancelled") return existing;

  const styles = ids.map((id) => {
    const asset = plan.assets.get(id);

    if (!asset) throw new RenderFault("style-plan", `Unknown stylesheet ${id}`);

    return asset;
  });

  const group = createPhysicalGroup(head, styles, sourceAcquisition);

  if (
    plan.vectors.has(ids) &&
    styles.every(
      (asset) =>
        asset.link === undefined &&
        typeof asset.id === "string" &&
        typeof asset.href === "string" &&
        typeof asset.revision === "string",
    )
  )
    plan.physicalKeys.set(ids, group.key);

  return group;
}

function retainGroup(
  state: RuntimeState,
  group: PhysicalStyleGroup,
  role: LeaseRecord["role"],
  developmentAcquisition?: DevelopmentAcquisition,
  revisionAttempt?: RevisionAttempt,
): LeaseRecord {
  const record: LeaseRecord = {
    state,
    role,
    group,
    released: false,
    ...(developmentAcquisition ? { developmentAcquisition } : {}),
    ...(revisionAttempt ? { revisionAttempt } : {}),
  };

  attachStyleGroupAcquisition(group, record, developmentAcquisition);

  group.retained++;

  state.leases.add(record);

  group.leases.add(record);

  return record;
}

function acquireStyleGroup(
  state: RuntimeState,
  head: HTMLHeadElement,
  styles: readonly StyleId[],
  role: LeaseRecord["role"],
  retention?: DevelopmentStyleRetentionContext,
  plan = state.plan,
  revisionAttempt?: RevisionAttempt,
): { readonly group: PhysicalStyleGroup; readonly record: LeaseRecord } {
  const acquisition = beginStyleGroupAcquisition(retention);

  try {
    const group = groupFor(state, head, styles, plan, acquisition);
    const record = retainGroup(state, group, role, acquisition, revisionAttempt);

    return { group, record };
  } catch (error) {
    failUnrecordedStyleAcquisition(acquisition, error);

    throw error;
  }
}

function releaseRecord(record: LeaseRecord): void {
  if (record.released) return;

  const { group } = record;
  const willCollect =
    group.retained === 1 &&
    group.selectedRoots.size === 0 &&
    ![...group.activeRefs.values()].some((count) => count > 0);
  const cancelledRevision =
    record.role === "revision" && record.revisionAttempt && !record.revisionAttempt.published;
  const publishedRevision = record.role === "revision" && record.revisionAttempt?.published;
  const selectedGroup =
    group.selectedRoots.size > 0 || [...group.activeRefs.values()].some((count) => count > 0);
  const acquisition = record.developmentAcquisition;
  let sourceRelease: ReturnType<typeof beginDevelopmentResourceRelease> | undefined;

  if (
    acquisition &&
    !group.releasedAcquisitions.has(acquisition) &&
    !group.creationAcquisitions.has(acquisition) &&
    !willCollect &&
    !publishedRevision &&
    (cancelledRevision || !selectedGroup)
  ) {
    sourceRelease = beginDevelopmentResourceRelease(acquisition, Object.freeze({}));
    group.sourceAcquisitions.delete(acquisition);
  }

  record.released = true;

  record.state.leases.delete(record);

  group.leases.delete(record);

  if (group.retained > 0) group.retained--;

  try {
    maybeCollectGroup(group);
  } catch (error) {
    if (sourceRelease) failDevelopmentSynchronousResourceRelease(sourceRelease, error);

    throw error;
  }

  if (sourceRelease) {
    completeDevelopmentSynchronousResourceRelease(sourceRelease);
    group.releasedAcquisitions.add(acquisition!);
  }
}

function captureFallbackMedia(
  link: HTMLLinkElement,
  head: HTMLHeadElement,
  sheet: HTMLLinkElement["sheet"],
) {
  const list = sheet?.media;
  const validate = () => {
    if (link.parentNode !== head || link.sheet !== sheet || sheet?.media !== list)
      throw new RenderFault("stylesheet-readiness", "The prepared stylesheet changed ownership");
  };
  let previous: string | undefined;

  return {
    sheet,
    validate,
    write(media: string) {
      validate();

      if (list) {
        previous = list.mediaText;
        list.mediaText = media;
      } else {
        previous = link.media;
        link.media = media;
      }
    },
    restore() {
      if (previous === undefined) return;

      validate();

      if (list) {
        if (list.mediaText !== previous) list.mediaText = previous;
      } else if (link.media !== previous) link.media = previous;
    },
  };
}

function prepareMediaUpdate(
  group: PhysicalStyleGroup,
  style: StyleId,
  enabled: boolean,
  requireNativeSetter = false,
  ordinary = false,
): PreparedMediaUpdate | undefined {
  const state = group.linkStates.get(style);

  if (!state) throw new RenderFault("style-vector", `Style ${style} is absent from its group`);

  const link = group.links[state.index]!;
  const owned =
    capturedLinkPrototype && Object.getPrototypeOf(link) === capturedLinkPrototype
      ? captureOwnedMedia?.(link, group.head)
      : undefined;
  const sheet = owned ? owned.sheet : link.sheet;
  const asset = group.styles[state.index]!;

  if (
    (!sheet && !asset.link?.disabled) ||
    (!owned && link.parentNode !== group.head) ||
    group.status !== "ready"
  )
    throw new RenderFault(
      "stylesheet-readiness",
      `Stylesheet ${style} is not ready in its target head`,
    );

  const setter = owned ? capturedLinkMediaSetter : undefined;

  if (requireNativeSetter && !setter)
    throw new RenderFault(
      "style-revision-native",
      "A captured browser-native stylesheet setter is unavailable for this target",
    );

  if (state.enabled === enabled) return;

  const media = enabled ? (asset.link?.media ?? "all") : "not all";

  if (typeof media !== "string") {
    if (ordinary)
      throw new RenderFault("style-media", "Authored stylesheet media must be a DOMString");

    throw new RenderFault("style-revision-native", "Stylesheet media must be a captured DOMString");
  }

  return {
    state,
    group,
    style,
    enabled,
    media,
    target: {
      link,
      setter,
      prepared: !ordinary && setter ? owned?.prepare(media, state.ordinarySheet) : undefined,
      ...(ordinary ? { ordinary: owned ?? captureFallbackMedia(link, group.head, sheet) } : {}),
    },
  };
}

function applyMediaUpdate(update: PreparedMediaUpdate): void {
  const prepared = update.target.prepared;

  if (prepared?.listWrite)
    applyCapturedSetter(prepared.listWrite.setter, prepared.listWrite.receiver, [update.media]);
  else if (update.target.setter)
    applyCapturedSetter(update.target.setter, update.target.link, [update.media]);
  else {
    const sheet = update.target.link.sheet;

    if (sheet) sheet.media.mediaText = update.media;
    else update.target.link.media = update.media;
  }

  update.state.enabled = update.enabled;

  if (!prepared?.listWrite) update.state.ordinarySheet = null;
}

function applySelectionMedia(updates: readonly PreparedMediaUpdate[]): void {
  let attempted = 0;

  try {
    for (const update of updates) {
      attempted++;
      update.target.ordinary!.write(update.media);
    }
  } catch (cause) {
    const failures: unknown[] = [cause];

    while (attempted > 0) {
      const update = updates[--attempted]!;

      // Until the batch succeeds, only a completed nested crossing can publish this state.
      if (update.state.enabled === update.enabled) continue;

      try {
        update.target.ordinary!.restore();
      } catch (failure) {
        failures.push(failure);
      }
    }

    if (failures.length > 1)
      throw new AggregateError(failures, "Stylesheet activation and restoration failed");

    throw cause;
  }

  for (const update of updates) {
    update.state.enabled = update.enabled;
    update.state.ordinarySheet = update.target.ordinary!.sheet;
  }
}

function setLinkEnabled(group: PhysicalStyleGroup, style: StyleId, enabled: boolean): void {
  const state = group.linkStates.get(style);

  if (!state) throw new RenderFault("style-vector", `Style ${style} is absent from its group`);

  if (state.enabled === enabled) return;

  const update = prepareMediaUpdate(group, style, enabled, false, true);

  if (update) applySelectionMedia([update]);
}

function changeActiveRefs(
  group: PhysicalStyleGroup,
  refs: ReadonlyMap<StyleId, number>,
  delta: 1 | -1,
  deferMedia = false,
): void {
  for (const [style, amount] of refs) {
    if (amount === 0) continue;

    if (!group.linkStates.has(style))
      throw new RenderFault(
        "style-vector",
        `Active owner requires style ${style} outside its vector`,
      );

    const before = group.activeRefs.get(style) ?? 0;

    const after = before + delta * amount;

    if (after < 0)
      throw new RenderFault("style-refcount", `Style ${style} reference count became negative`);

    if (after) group.activeRefs.set(style, after);
    else group.activeRefs.delete(style);

    if (!deferMedia && (before === 0) !== (after === 0)) setLinkEnabled(group, style, after > 0);
  }
}

function refsForOwner(styles: readonly StyleId[]): Map<StyleId, number> {
  return new Map(styles.map((id) => [id, 1]));
}

function refsForRoot(
  state: RuntimeState,
  root: Owner,
  group: PhysicalStyleGroup,
): Map<StyleId, number> {
  const refs = new Map<StyleId, number>();

  for (const binding of state.owners.values()) {
    if (!binding.active || !includesOwner(binding.owner, root)) continue;

    for (const id of binding.styles) {
      if (!group.linkStates.has(id)) {
        throw new RenderFault(
          "style-vector",
          `Active Owner ${binding.ownerId} requires ${id}, absent from its prepared vector`,
        );
      }

      refs.set(id, (refs.get(id) ?? 0) + 1);
    }
  }

  return refs;
}

function prepareCrossings(
  group: PhysicalStyleGroup,
  refs: ReadonlyMap<StyleId, number>,
  enabled: boolean,
): () => PreparedMediaUpdate[] {
  const prepared = new Map<StyleId, PreparedMediaUpdate>();
  const crosses = (id: StyleId, count: number) =>
    enabled ? !group.activeRefs.has(id) : group.activeRefs.get(id) === count;

  for (const [id, count] of refs) {
    if (!crosses(id, count)) continue;

    const update = prepareMediaUpdate(group, id, enabled, false, true);

    if (update) prepared.set(id, update);
  }

  // Authored media may have synchronously changed another root's share.
  return () => {
    const updates: PreparedMediaUpdate[] = [];

    for (const [id, count] of refs) {
      if (!crosses(id, count)) continue;

      const update = prepared.get(id);

      if (!update || group.linkStates.get(id)?.enabled === enabled)
        throw new RenderFault("style-selection-stale", "The pending stylesheet transition changed");

      update.target.ordinary?.validate();
      updates.push(update);
    }

    return updates;
  };
}

function enableOwnerStyles(state: RuntimeState, binding: OwnerBindingRecord): void {
  if (binding.active) return;

  if (!binding.styles.length || !state.selections.has(binding.root)) {
    binding.active = true;

    return;
  }

  const refs = refsForOwner(binding.styles);
  let selection = state.selections.get(binding.root);
  const visited = new Set<PhysicalStyleGroup>();

  while (selection) {
    const { group } = selection;

    if (visited.has(group))
      throw new RenderFault(
        "style-selection-stale",
        "The Owner repeatedly changed stylesheet groups",
      );

    visited.add(group);

    const activation = prepareCrossings(group, refs, true);

    if (
      binding.active ||
      state.owners.get(binding.owner) !== binding ||
      binding.owner.state !== "mounted"
    )
      return;

    // A nested switch saw this binding inactive. Only its new vector can gain the refs.
    if (state.selections.get(binding.root) !== selection) {
      selection = state.selections.get(binding.root);
      continue;
    }

    assertGroupReady(group);
    applySelectionMedia(activation());
    changeActiveRefs(group, refs, 1, true);

    for (const id of binding.styles) {
      selection.refs.set(id, (selection.refs.get(id) ?? 0) + 1);
    }

    break;
  }

  binding.active = true;
}

function disableOwnerStyles(state: RuntimeState, binding: OwnerBindingRecord): void {
  const selection = state.selections.get(binding.root);

  if (!selection || !binding.styles.length) return;

  changeActiveRefs(selection.group, refsForOwner(binding.styles), -1);

  for (const id of binding.styles) {
    const count = selection.refs.get(id) ?? 0;

    const next = count - 1;

    if (next < 0) throw new RenderFault("style-refcount", `Owner style ${id} was released twice`);

    if (next) selection.refs.set(id, next);
    else selection.refs.delete(id);
  }
}

function deactivateRoot(state: RuntimeState, root: Owner, deferMedia = false): void {
  const selection = state.selections.get(root);

  if (!selection) return;

  state.selections.delete(root);

  selectedRootRuntimes.delete(root);

  changeActiveRefs(
    selection.group,
    selection.refs,
    -1,
    deferMedia || !isCurrentHead(selection.group.head),
  );

  selection.group.selectedRoots.delete(root);

  maybeCollectGroup(selection.group);
}

function retireDisconnectedHeads(document: Document, currentHead: HTMLHeadElement): void {
  const heads = physicalHeads.get(document);

  if (!heads) return;

  for (const head of heads) {
    if (head === currentHead || isCurrentHead(head)) continue;

    heads.delete(head);

    const registry = physicalGroups.get(head);

    if (!registry) continue;

    const groups = [...registry.values()];
    const attempts = new Set<RevisionAttempt>();

    for (const group of groups) {
      for (const lease of group.leases) {
        for (const attempt of lease.state.revisions) {
          if (attempt.head === head) attempts.add(attempt);
        }
      }
    }

    const reason = new RenderFault(
      "style-head-replaced",
      "A stylesheet head was replaced before its resources were released",
    );

    for (const attempt of attempts) attempt.cancel(reason);

    for (const group of groups) {
      for (const [root, state] of group.selectedRoots) deactivateRoot(state, root, true);

      for (const lease of group.leases) releaseRecord(lease);

      maybeCollectGroup(group);
    }

    physicalGroups.delete(head);
  }

  if (!heads.size) physicalHeads.delete(document);
}

function assertGroupReady(group: PhysicalStyleGroup): void {
  if (group.status !== "ready" || !isCurrentHead(group.head)) {
    throw new RenderFault(
      "stylesheet-readiness",
      "A stylesheet group can be activated only after it is ready in the current head",
    );
  }

  for (let index = 0; index < group.links.length; index++) {
    const link = group.links[index]!;

    if (
      link.parentNode !== group.head ||
      (index > 0 && group.links[index - 1]!.nextSibling !== link)
    ) {
      throw new RenderFault(
        "stylesheet-position",
        "A loaded stylesheet group left its head positions",
      );
    }
  }
}

function activateGroup(record: LeaseRecord, rootOwner: Owner): void {
  const { state, group } = record;

  rootOwner.assertActive();

  if (rootOwner.parent) {
    throw new RenderFault(
      "style-root",
      "A stylesheet group must be selected by a mounted root Owner",
    );
  }

  assertGroupReady(group);

  const selectedRuntime = selectedRootRuntimes.get(rootOwner);

  if (selectedRuntime && selectedRuntime !== state) {
    throw new RenderFault(
      "style-runtime-root",
      "One mounted root cannot select groups from two compiled style plans",
    );
  }

  const refs =
    rootOwner.state === "building" &&
    rootOwner.children.length === 0 &&
    !state.owners.get(rootOwner)?.active
      ? new Map<StyleId, number>()
      : refsForRoot(state, rootOwner, group);

  const current = state.selections.get(rootOwner);

  if (current?.group === group) {
    for (const [id, count] of current.refs) {
      const next = refs.get(id) ?? 0;

      if (count > next) changeActiveRefs(group, new Map([[id, count - next]]), -1);
    }

    for (const [id, count] of refs) {
      const previous = current.refs.get(id) ?? 0;

      if (count > previous) changeActiveRefs(group, new Map([[id, count - previous]]), 1);
    }

    current.refs.clear();

    for (const [id, count] of refs) current.refs.set(id, count);

    return;
  }

  if (!state.releaseBoundRoots.has(rootOwner)) {
    rootOwner.onRelease(() => deactivateRoot(state, rootOwner));

    state.releaseBoundRoots.add(rootOwner);
  }

  const activation = prepareCrossings(group, refs, true);
  const retirement = current && prepareCrossings(current.group, current.refs, false);

  rootOwner.assertActive();
  assertGroupReady(group);

  const fresh = refsForRoot(state, rootOwner, group);

  if (
    record.released ||
    record.group !== group ||
    state.selections.get(rootOwner) !== current ||
    (selectedRootRuntimes.get(rootOwner) ?? state) !== state ||
    fresh.size !== refs.size
  )
    throw new RenderFault(
      "style-selection-stale",
      "The stylesheet selection changed during activation",
    );

  for (const [id, count] of fresh) {
    if (refs.get(id) !== count)
      throw new RenderFault("style-selection-stale", "The active stylesheet owners changed");
  }

  const next: RootSelection = { root: rootOwner, refs, group };

  applySelectionMedia([...activation(), ...(retirement?.() ?? [])]);

  group.selectedRoots.set(rootOwner, state);

  changeActiveRefs(group, refs, 1, true);

  state.selections.set(rootOwner, next);

  selectedRootRuntimes.set(rootOwner, state);

  if (current) {
    changeActiveRefs(current.group, current.refs, -1, true);

    current.group.selectedRoots.delete(rootOwner);

    maybeCollectGroup(current.group);
  }
}

function createLease(record: LeaseRecord): PreparedStyleGroupLease {
  return {
    activate(rootOwner) {
      if (record.released)
        throw new RenderFault("style-lease", "A released stylesheet lease cannot activate");

      activateGroup(record, rootOwner);
    },

    release() {
      releaseRecord(record);
    },
  };
}

function waitWithSignal(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return promise;

  if (signal.aborted)
    return Promise.reject(signal.reason ?? new RenderFault("cancelled", "Stylesheet wait aborted"));

  return new Promise<void>((resolve, reject) => {
    const aborted = (): void => {
      signal.removeEventListener("abort", aborted);

      reject(signal.reason ?? new RenderFault("cancelled", "Stylesheet wait aborted"));
    };

    signal.addEventListener("abort", aborted, { once: true });

    promise.then(
      () => {
        signal.removeEventListener("abort", aborted);

        resolve();
      },
      (error: unknown) => {
        signal.removeEventListener("abort", aborted);

        reject(error);
      },
    );
  });
}

function sameTopology(left: NormalizedPlan, right: NormalizedPlan): boolean {
  if (left.assets.size !== right.assets.size || left.owners.size !== right.owners.size)
    return false;

  if (
    left.entries.size !== right.entries.size ||
    left.compositions.size !== right.compositions.size
  )
    return false;

  for (const id of left.assets.keys()) if (!right.assets.has(id)) return false;

  for (const [id, binding] of left.owners) {
    const next = right.owners.get(id);

    if (!next || !sameStringArray(binding, next)) return false;
  }

  for (const [id, closure] of left.entries) {
    const next = right.entries.get(id);

    if (!next || !sameStringArray(closure, next)) return false;
  }

  for (const [id, composition] of left.compositions) {
    const next = right.compositions.get(id);

    if (
      !next ||
      !sameStringArray(composition.entries, next.entries) ||
      !sameStringArray(composition.styles, next.styles)
    )
      return false;
  }

  return true;
}

function assertSameTopology(current: NormalizedPlan, next: NormalizedPlan): void {
  if (!sameTopology(current, next)) {
    throw new RenderFault(
      "style-revision-topology",
      "A CSS-only revision cannot change style IDs, owners, module closures, or composition order",
    );
  }
}

function retainedGroups(state: RuntimeState, head: HTMLHeadElement): Set<PhysicalStyleGroup> {
  const groups = new Set<PhysicalStyleGroup>();

  for (const lease of state.leases) {
    if (lease.role !== "revision" && lease.group.head === head) groups.add(lease.group);
  }

  for (const selection of state.selections.values()) {
    if (selection.group.head === head) groups.add(selection.group);
  }

  return groups;
}

function styleVectorKey(group: PhysicalStyleGroup): string {
  return JSON.stringify(group.styles.map(({ id }) => id));
}

function projectRefChange(
  projected: Map<PhysicalStyleGroup, Map<StyleId, number>>,
  group: PhysicalStyleGroup,
  refs: ReadonlyMap<StyleId, number>,
  delta: 1 | -1,
): PlannedRefUpdate[] {
  const nextRefs = projected.get(group) ?? new Map(group.activeRefs);
  const updates: PlannedRefUpdate[] = [];

  for (const [style, amount] of refs) {
    if (amount === 0) continue;

    if (!Number.isSafeInteger(amount) || amount < 0 || !group.linkStates.has(style))
      throw new RenderFault(
        "style-vector",
        `Active owner requires style ${style} outside its vector`,
      );

    const before = nextRefs.get(style) ?? 0;
    const after = before + delta * amount;

    if (!Number.isSafeInteger(before) || before < 0 || !Number.isSafeInteger(after) || after < 0)
      throw new RenderFault("style-refcount", `Style ${style} reference count became invalid`);

    if (after) nextRefs.set(style, after);
    else nextRefs.delete(style);

    updates.push({ style, count: after || undefined });
  }

  projected.set(group, nextRefs);

  return updates;
}

function sameStyleRefs(
  left: ReadonlyMap<StyleId, number>,
  right: ReadonlyMap<StyleId, number>,
): boolean {
  if (left.size !== right.size) return false;

  for (const [id, count] of left) {
    if (right.get(id) !== count) return false;
  }

  return true;
}

function prepareRevisionCommitPlan(
  attempt: RevisionAttempt,
  requireNativeSetter: boolean,
): RevisionCommitPlan {
  const { state, head } = attempt;
  const selected = () => [...state.selections.values()].filter(({ group }) => group.head === head);
  const retained = () =>
    [...state.leases].filter((lease) => lease.role !== "revision" && lease.group.head === head);
  const selections = selected();
  const leases = retained();
  const coveredVectors = new Set(attempt.staged.keys());
  const currentVectors = new Set<string>();

  for (const group of retainedGroups(state, head)) currentVectors.add(styleVectorKey(group));

  for (const vector of currentVectors) {
    if (!coveredVectors.has(vector))
      throw new RenderFault(
        "style-revision-stale",
        "A stylesheet vector was retained after this revision was staged; prepare it again before publishing",
      );
  }

  const projectedRefs = new Map<PhysicalStyleGroup, Map<StyleId, number>>();
  const shiftedSelections: PlannedSelectionShift[] = [];
  const shiftedLeases: PlannedLeaseShift[] = [];
  const touched = new Set<PhysicalStyleGroup>();
  const retiredGroups = new Set<PhysicalStyleGroup>();

  for (const selection of selections) {
    const replacement = attempt.staged.get(styleVectorKey(selection.group));

    if (!replacement)
      throw new RenderFault("style-revision-stale", "A selected stylesheet vector was not staged");

    if (replacement === selection.group) continue;

    if (
      state.selections.get(selection.root) !== selection ||
      selection.group.selectedRoots.get(selection.root) !== state ||
      replacement.selectedRoots.has(selection.root)
    )
      throw new RenderFault(
        "style-revision-stale",
        "A selected stylesheet root changed during preparation",
      );

    const next: RootSelection = {
      root: selection.root,
      refs: new Map(selection.refs),
      group: replacement,
    };
    const shift: PlannedSelectionShift = {
      old: selection,
      next,
      activateRefs: projectRefChange(projectedRefs, replacement, selection.refs, 1),
      deactivateRefs: [],
    };

    shiftedSelections.push(shift);
    touched.add(replacement);
    retiredGroups.add(selection.group);
  }

  for (const lease of leases) {
    const replacement = attempt.staged.get(styleVectorKey(lease.group));

    if (!replacement)
      throw new RenderFault("style-revision-stale", "A retained stylesheet vector was not staged");

    if (replacement === lease.group) continue;

    if (
      lease.released ||
      lease.state !== state ||
      !lease.group.leases.has(lease) ||
      replacement.leases.has(lease) ||
      !Number.isSafeInteger(lease.group.retained) ||
      lease.group.retained < 1 ||
      !Number.isSafeInteger(replacement.retained) ||
      replacement.retained < 0 ||
      replacement.retained === Number.MAX_SAFE_INTEGER
    )
      throw new RenderFault(
        "style-revision-stale",
        "A retained stylesheet lease changed during preparation",
      );

    shiftedLeases.push({ lease, old: lease.group, next: replacement });
    touched.add(replacement);
    retiredGroups.add(lease.group);
  }

  for (const shift of shiftedSelections) {
    shift.deactivateRefs = projectRefChange(projectedRefs, shift.old.group, shift.old.refs, -1);
    touched.add(shift.old.group);
  }

  const initialRefs = new Map([...touched].map((group) => [group, new Map(group.activeRefs)]));
  const mediaUpdates: PreparedMediaUpdate[] = [];

  for (const group of touched) {
    if (group.head !== head || group.status !== "ready")
      throw new RenderFault(
        "stylesheet-readiness",
        "A stylesheet group is no longer ready in its target head",
      );

    for (const [style, count] of group.activeRefs) {
      if (!group.linkStates.has(style) || !Number.isSafeInteger(count) || count < 0)
        throw new RenderFault("style-refcount", `Style ${style} reference count became invalid`);
    }

    const nextRefs = projectedRefs.get(group) ?? group.activeRefs;

    for (const { id } of group.styles) {
      if (!group.linkStates.has(id))
        throw new RenderFault("style-vector", `Style ${id} is absent from its group state`);

      const currentCount = group.activeRefs.get(id) ?? 0;

      if (
        !Number.isSafeInteger(currentCount) ||
        currentCount < 0 ||
        group.linkStates.get(id)?.enabled !== currentCount > 0
      )
        throw new RenderFault(
          "style-revision-stale",
          `Style ${id} changed during revision preparation`,
        );

      const update = prepareMediaUpdate(
        group,
        id,
        (nextRefs.get(id) ?? 0) > 0,
        requireNativeSetter,
      );

      if (update) mediaUpdates.push(update);
    }
  }

  // A media getter can change ordinary ownership without replacing the revision token.
  const liveSelections = selected();
  const liveLeases = retained();

  if (
    liveSelections.length !== selections.length ||
    liveSelections.some((selection, index) => selection !== selections[index]) ||
    liveLeases.length !== leases.length ||
    liveLeases.some((lease, index) => lease !== leases[index]) ||
    shiftedSelections.some(({ old, next }) => !sameStyleRefs(old.refs, next.refs)) ||
    shiftedLeases.some(({ lease, old }) => lease.released || lease.group !== old)
  )
    throw new RenderFault(
      "style-revision-stale",
      "Stylesheet ownership changed during preparation",
    );

  for (const [group, refs] of initialRefs) {
    if (!sameStyleRefs(group.activeRefs, refs))
      throw new RenderFault("style-revision-stale", "The shared stylesheet counts changed");
  }

  return {
    shiftedSelections,
    shiftedLeases,
    mediaUpdates,
    retiredGroups: [...retiredGroups],
  };
}

function applyRefUpdates(group: PhysicalStyleGroup, updates: readonly PlannedRefUpdate[]): void {
  for (const { style, count } of updates) {
    if (count === undefined) group.activeRefs.delete(style);
    else group.activeRefs.set(style, count);
  }
}

function applyRevisionCommit(attempt: RevisionAttempt, plan: RevisionCommitPlan): void {
  for (const update of plan.mediaUpdates) applyMediaUpdate(update);

  const { state } = attempt;

  for (const { next, activateRefs } of plan.shiftedSelections) {
    next.group.selectedRoots.set(next.root, state);
    applyRefUpdates(next.group, activateRefs);
    state.selections.set(next.root, next);
  }

  for (const { lease, old, next } of plan.shiftedLeases) {
    next.retained++;
    old.retained--;
    old.leases.delete(lease);
    next.leases.add(lease);
    lease.group = next;
  }

  for (const { old, deactivateRefs } of plan.shiftedSelections) {
    applyRefUpdates(old.group, deactivateRefs);
    old.group.selectedRoots.delete(old.root);
  }

  state.plan = attempt.next;
  state.version++;
  attempt.published = true;
  attempt.active = false;
  state.revisions.delete(attempt);
}

function makeRevisionHandle(attempt: RevisionAttempt): PreparedStyleRevision {
  let cleanupComplete = false;
  let preparedToken: object | undefined;
  const committedGroups = new Set<PhysicalStyleGroup>();

  const release = (): void => {
    if (cleanupComplete) return;

    attempt.active = false;
    attempt.state.revisions.delete(attempt);
    preparedToken = undefined;

    const failures: unknown[] = [];

    try {
      removeRevisionAbortListener(attempt);
    } catch (error) {
      failures.push(error);
    }

    for (const lease of attempt.stagedLeases) {
      try {
        releaseRecord(lease);
      } catch (error) {
        failures.push(error);
      }
    }

    const groups = new Set(attempt.stagedLeases.map((lease) => lease.group));

    for (const group of committedGroups) groups.add(group);

    for (const group of groups) {
      try {
        maybeCollectGroup(group);
      } catch (error) {
        failures.push(error);
      }
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Stylesheet revision cleanup failed");

    cleanupComplete = true;
  };

  attempt.invalidateCommit = () => {
    preparedToken = undefined;
  };

  const prepareCommit = (requireNativeSetter: boolean): StyleCommitPreparation => {
    preparedToken = undefined;

    if (!attempt.active || attempt.published)
      return {
        ready: false,
        fault: new RenderFault(
          "style-revision-stale",
          "The stylesheet revision is no longer current",
        ),
      };

    if (
      attempt.id !== attempt.state.revisionAttemptId ||
      attempt.baseVersion !== attempt.state.version
    )
      return {
        ready: false,
        fault: new RenderFault(
          "style-revision-stale",
          "A newer stylesheet revision superseded this one",
        ),
      };

    if (attempt.signal?.aborted)
      return {
        ready: false,
        fault:
          attempt.signal.reason ?? new RenderFault("cancelled", "Stylesheet revision was aborted"),
      };

    if (!isCurrentHead(attempt.head))
      return {
        ready: false,
        fault: new RenderFault(
          "style-revision-head",
          "The stylesheet revision target head changed",
        ),
      };

    if (requireNativeSetter && !capturedLinkMediaSetter)
      return {
        ready: false,
        fault: new RenderFault(
          "style-revision-native",
          "A captured browser-native stylesheet setter is unavailable",
        ),
      };

    for (const group of attempt.staged.values()) {
      if (group.status !== "ready" || group.head !== attempt.head)
        return {
          ready: false,
          fault: new RenderFault(
            "stylesheet-readiness",
            "A staged stylesheet group is no longer ready",
          ),
        };
    }

    let plan: RevisionCommitPlan;
    const token = {};

    preparedToken = token;

    try {
      for (const group of attempt.staged.values()) {
        for (const { id } of group.styles) {
          const enabled = group.linkStates.get(id)?.enabled;

          if (typeof enabled !== "boolean")
            throw new RenderFault("style-vector", `Style ${id} is absent from its group state`);

          prepareMediaUpdate(group, id, enabled, requireNativeSetter);
        }
      }

      plan = prepareRevisionCommitPlan(attempt, requireNativeSetter);

      // An authored media getter can release the attempt or detach an earlier target.
      if (
        !isCurrentHead(attempt.head) ||
        attempt.signal?.aborted ||
        preparedToken !== token ||
        !attempt.active ||
        attempt.published ||
        attempt.id !== attempt.state.revisionAttemptId ||
        attempt.baseVersion !== attempt.state.version
      )
        throw new RenderFault(
          "style-revision-stale",
          "The stylesheet revision changed during preparation",
        );

      for (const update of plan.mediaUpdates) update.target.prepared?.validate();
    } catch (fault) {
      return { ready: false, fault };
    }

    const commit = (): void => {
      if (preparedToken !== token || !attempt.active || attempt.published) return;

      preparedToken = undefined;
      applyRevisionCommit(attempt, plan);

      for (const group of plan.retiredGroups) committedGroups.add(group);

      for (const group of attempt.staged.values())
        for (const acquisition of group.sourceAcquisitions) {
          try {
            transferDevelopmentAcquisitionToRootSlot(acquisition, group);
          } catch {
            // Retention bookkeeping records its own debt; a committed style plan stays committed.
          }
        }
    };

    return { ready: true, commit };
  };

  const publish = (): void => {
    const prepared = prepareCommit(false);

    if (!prepared.ready) {
      const failures = [prepared.fault];

      try {
        release();
      } catch (error) {
        failures.push(error);
      }

      if (failures.length === 1) throw failures[0];

      throw new AggregateError(
        failures,
        "Stylesheet revision could not publish and cleanup failed",
      );
    }

    const failures: unknown[] = [];

    try {
      prepared.commit();
    } catch (error) {
      failures.push(error);
    }

    try {
      release();
    } catch (error) {
      failures.push(error);
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Stylesheet revision publication and cleanup failed");
  };

  return { prepareCommit: () => prepareCommit(true), publish, release };
}

function removeRevisionAbortListener(attempt: RevisionAttempt): void {
  const listener = attempt.abortListener;

  if (!listener) return;

  attempt.signal?.removeEventListener("abort", listener);

  attempt.abortListener = undefined;
}

class StyleRuntime implements InternalStyleRuntime {
  private readonly state: RuntimeState;

  constructor(plan: CompiledStylePlan) {
    this.state = {
      plan: normalizePlan(plan),
      version: 0,
      revisionAttemptId: 0,
      leases: new Set(),
      owners: new Map(),
      selections: new Map(),
      releaseBoundRoots: new WeakSet(),
      revisions: new Set(),
      committed: (owner, ownerId) => this.committed(owner, ownerId),
      suspended: (owner, ownerId) => this.suspended(owner, ownerId),
      resumed: (owner, ownerId) => this.resumed(owner, ownerId),
      released: (owner, ownerId) => this.released(owner, ownerId),
    };
  }

  bindEntry(
    definition: Function,
    entryId: StyleEntryId,
    documentCompositionId?: StyleCompositionId,
  ): void {
    const state = this.state;

    if (!state.plan.entries.has(entryId))
      throw new RenderFault("style-entry-binding", `Unknown stylesheet entry ${entryId}`);

    if (documentCompositionId && !state.plan.compositions.has(documentCompositionId))
      throw new RenderFault(
        "style-entry-binding",
        `Unknown Document composition ${documentCompositionId}`,
      );

    const next: EntryMountBinding = {
      runtime: this,
      entryId,
      ...(documentCompositionId ? { documentCompositionId } : {}),
    };

    const current = entryMountBindings.get(definition);

    if (current) {
      if (
        current.runtime === this &&
        current.entryId === entryId &&
        current.documentCompositionId === documentCompositionId
      )
        return;

      throw new RenderFault(
        "style-entry-binding",
        "A compiled component is already bound to a different style runtime or entry",
      );
    }

    entryMountBindings.set(definition, next);
  }

  preloadEntry(
    entryId: StyleEntryId,
    head: HTMLHeadElement,
    retention?: DevelopmentStyleRetentionContext,
  ): Promise<PreparedStyleGroupLease> {
    const closure = this.state.plan.entries.get(entryId);

    if (!closure)
      return Promise.reject(new RenderFault("style-entry", `Unknown stylesheet entry ${entryId}`));

    return this.prepareReadyLease(head, closure, "preload", undefined, retention);
  }

  prepareDirectTarget(
    entryId: StyleEntryId,
    head: HTMLHeadElement,
    retention?: DevelopmentStyleRetentionContext,
  ): TargetEntryPreparation {
    const closure = this.state.plan.entries.get(entryId);

    if (!closure) throw new RenderFault("style-entry", `Unknown stylesheet entry ${entryId}`);

    const { group, record } = acquireStyleGroup(this.state, head, closure, "direct", retention);

    const settled = group.ready.then(() => undefined);

    void settled.catch(() => undefined);

    return {
      ready:
        group.status === "ready" &&
        group.links.every(
          (link, index) => link.sheet !== null || group.styles[index]?.link?.disabled === true,
        ),
      settled,
      activate: (rootOwner) => {
        if (record.released)
          throw new RenderFault("style-lease", "A released stylesheet lease cannot activate");

        activateGroup(record, rootOwner);
      },
      release: () => releaseRecord(record),
    };
  }

  async prepareInstalledHead(
    compositionId: StyleCompositionId,
    head: HTMLHeadElement,
    signal?: AbortSignal,
    retention?: DevelopmentStyleRetentionContext,
  ): Promise<PreparedStyleGroupLease> {
    const composition = this.state.plan.compositions.get(compositionId);

    if (!composition)
      throw new RenderFault("style-composition", `Unknown stylesheet composition ${compositionId}`);

    return this.prepareReadyLease(head, composition.styles, "composition", signal, retention);
  }

  bindStyles(owner: Owner, ownerId: StyleOwnerId): void {
    owner.assertActive();

    const styles = this.state.plan.owners.get(ownerId);

    if (!styles) throw new RenderFault("style-owner", `Unknown stylesheet owner ${ownerId}`);

    const current = this.state.owners.get(owner);

    if (current) {
      if (current.ownerId === ownerId) return;

      throw new RenderFault(
        "style-owner-binding",
        "An Owner is already bound to a different style definition",
      );
    }

    const binding: OwnerBindingRecord = {
      owner,
      ownerId,
      root: findRoot(owner),
      styles,
      active: false,
    };

    owner.bindStyleLifecycle(this.state, ownerId);

    this.state.owners.set(owner, binding);
  }

  committed(owner: Owner, ownerId: string): void {
    const binding = this.requireOwner(owner, ownerId);

    enableOwnerStyles(this.state, binding);
  }

  suspended(owner: Owner, ownerId: string): void {
    const binding = this.requireOwner(owner, ownerId);

    if (!binding.active) return;

    binding.active = false;

    disableOwnerStyles(this.state, binding);
  }

  resumed(owner: Owner, ownerId: string): void {
    const binding = this.requireOwner(owner, ownerId);

    enableOwnerStyles(this.state, binding);
  }

  released(owner: Owner, ownerId: string): void {
    const binding = this.requireOwner(owner, ownerId);

    if (binding.active) {
      binding.active = false;

      disableOwnerStyles(this.state, binding);
    }

    this.state.owners.delete(owner);
  }

  async prepareRevision(
    nextPlan: CompiledStylePlan,
    head: HTMLHeadElement,
    signal?: AbortSignal,
    requiredStyles: readonly StyleId[] = [],
    retention?: DevelopmentStyleRetentionContext,
  ): Promise<PreparedStyleRevision> {
    const state = this.state;

    const next = normalizePlan(nextPlan);

    assertSameTopology(state.plan, next);

    if (
      new Set(requiredStyles).size !== requiredStyles.length ||
      requiredStyles.some((id) => !next.assets.has(id))
    )
      throw new RenderFault(
        "style-plan",
        "Required revision styles must be unique captured style IDs",
      );

    if (signal?.aborted)
      throw signal.reason ?? new RenderFault("cancelled", "Stylesheet revision was aborted");

    for (const prior of state.revisions) {
      prior.cancel(
        new RenderFault(
          "style-revision-superseded",
          "A newer stylesheet revision superseded this one",
        ),
      );
    }

    const id = ++state.revisionAttemptId;

    const staged = new Map<string, PhysicalStyleGroup>();

    const stagedLeases: LeaseRecord[] = [];

    let attempt!: RevisionAttempt;
    let rejectCancelled!: (error: unknown) => void;

    const cancelled = new Promise<never>((_resolve, reject) => {
      rejectCancelled = reject;
    });

    void cancelled.catch(() => undefined);

    const cancel = (error: unknown): void => {
      if (!attempt.active) return;

      attempt.invalidateCommit?.();

      attempt.active = false;

      state.revisions.delete(attempt);

      removeRevisionAbortListener(attempt);

      for (const lease of stagedLeases) releaseRecord(lease);

      attempt.cancelReason = error;

      attempt.rejectCancelled(error);
    };

    const onAbort = (): void =>
      cancel(signal?.reason ?? new RenderFault("cancelled", "Stylesheet revision was aborted"));

    attempt = {
      id,
      state,
      head,
      next,
      baseVersion: state.version,
      staged,
      stagedLeases,
      cancelled,
      rejectCancelled,
      ...(signal ? { signal, abortListener: onAbort } : {}),
      active: true,
      published: false,
      cancel,
      cancelReason: undefined,
    };

    state.revisions.add(attempt);

    signal?.addEventListener("abort", onAbort, { once: true });

    const vectors = new Map<string, readonly StyleId[]>();

    for (const group of retainedGroups(state, head)) {
      const ids = group.styles.map(({ id }) => id);

      vectors.set(JSON.stringify(ids), ids);
    }

    if (requiredStyles.length) vectors.set(JSON.stringify(requiredStyles), requiredStyles);

    try {
      const waits: Promise<void>[] = [];

      for (const [vectorKey, ids] of vectors) {
        const { group, record } = acquireStyleGroup(
          state,
          head,
          ids,
          "revision",
          retention,
          next,
          attempt,
        );

        staged.set(vectorKey, group);

        stagedLeases.push(record);

        waits.push(group.ready);
      }

      await Promise.race([
        waitWithSignal(
          Promise.all(waits).then(() => undefined),
          signal,
        ),
        cancelled,
      ]);

      if (!attempt.active) throw attempt.cancelReason;

      if (!isCurrentHead(head))
        throw new RenderFault("style-revision-head", "The stylesheet revision target head changed");

      return makeRevisionHandle(attempt);
    } catch (error) {
      cancel(error);

      throw error;
    }
  }

  private async prepareReadyLease(
    head: HTMLHeadElement,
    styles: readonly StyleId[],
    role: "preload" | "composition",
    signal?: AbortSignal,
    retention?: DevelopmentStyleRetentionContext,
  ): Promise<PreparedStyleGroupLease> {
    const { group, record } = acquireStyleGroup(this.state, head, styles, role, retention);

    try {
      if (signal) await waitWithSignal(group.ready, signal);
      else await group.ready;

      if (signal?.aborted) throw signal.reason;

      if (record.released)
        throw new RenderFault(
          "style-lease",
          "Stylesheet preparation was released before readiness",
        );

      if (!isCurrentHead(head))
        throw new RenderFault(
          role === "composition" ? "style-composition-head" : "style-head-replaced",
          role === "composition"
            ? "The installed stylesheet head changed during preparation"
            : "The stylesheet head changed during preparation",
        );

      return createLease(record);
    } catch (error) {
      releaseRecord(record);

      throw error;
    }
  }

  private requireOwner(owner: Owner, ownerId: string): OwnerBindingRecord {
    const binding = this.state.owners.get(owner);

    if (!binding || binding.ownerId !== ownerId)
      throw new RenderFault(
        "style-owner",
        "Owner style lifecycle does not match its registered definition",
      );

    return binding;
  }
}

/** Create the plan-scoped runtime used by generated module preludes and factories. */
export function createInternalStyleRuntime(plan: CompiledStylePlan): InternalStyleRuntime {
  return new StyleRuntime(plan);
}

/** Resolve a generated component's private stylesheet entry for public mount(). */
export function internalStyleBindingFor(definition: Function): EntryMountBinding | undefined {
  return entryMountBindings.get(definition);
}
