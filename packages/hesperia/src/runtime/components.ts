import { captureReactiveConstruction, signal, type WritableSignal } from "aeolia";
import type { Accessor, Effect } from "../client.ts";
import {
  attachComponentBinding,
  isRequiredBinding,
  reassignComponentBinding,
  prepareComponentBinding,
  bindingResumeOrigin,
  type Binding,
  type ComponentBindingAttachmentV1,
  type WritableBinding,
} from "./binding.ts";
import type { Rendered } from "./dom.ts";
import {
  Owner,
  associateDevelopmentOwnerWithDefinitionOrigin,
  commitOwnerDevelopmentOrigins,
  developmentOwnerRetentionFor,
  disposeOwnerSyncPreservingFailure,
  RenderFault,
  rollbackOwnerDevelopmentOrigin,
  reportFault,
  runComponentBody,
  runRenderContext,
  stageOwnerDevelopmentOrigin,
  type OwnerDevelopmentOriginStage,
  type RuntimeContext,
  type RuntimeServices,
} from "./owner.ts";
import {
  readCurrentDevelopmentOriginBinding,
  readCurrentDevelopmentOwnerFunctionCreationContext,
  invokeDevelopmentOwnerComponentFactory,
  invokeDevelopmentOwnerCallbackWithOrigin,
  invokeDevelopmentOwnerRebind,
  recordDevelopmentObservationDebt,
  type DevelopmentOriginBinding,
} from "./development-retention.ts";
import {
  prepareResumeComponentSources,
  type ComponentResumeDescriptor,
  type ComponentResumeRecord,
} from "./host.ts";
import type { CheckedResumeSourceUse } from "./native-owner.ts";
import type { PassiveQueryObservationCohort } from "../data/observation.ts";
import type { InternalStyleRuntime } from "./style.ts";
import type { PreparedEffectReplacement, ScheduledEffect } from "./scheduler.ts";
import type { Base, CodeLease, RootBridge, UpdateDefinitions } from "./update-protocol.ts";

declare const componentPropsType: unique symbol;

/**
 * Body-facing props derived from the author's incoming type `P`.
 *
 * Ordinary values become tracked accessors. A field whose complete type is
 * callable remains directly callable; a callback allowing `undefined` becomes
 * an accessor returning that callback or `undefined`. Optional ordinary fields
 * therefore always have a body accessor, even when the caller omits the value.
 * The reserved `bind` field instead receives a writable attachment endpoint.
 * The private type-only member preserves `P` for compiler checking and emission.
 */
export type ComponentProps<P> = {
  readonly [K in keyof P as K extends "bind" ? never : K]-?: P[K] extends (
    ...args: never[]
  ) => unknown
    ? P[K]
    : Accessor<P[K]>;
} & {
  readonly [K in keyof P as K extends "bind" ? K : never]:
    | WritableBinding<Exclude<P[K], undefined>>
    | (undefined extends P[K] ? undefined : never);
} & { readonly bind?: unknown; readonly [componentPropsType]?: P };

/** Caller binding values become writable publication endpoints only during attachment. */
export type CallerProps<P> = {
  [K in keyof P]: K extends "bind"
    ? Binding<Exclude<P[K], undefined> | undefined> | (undefined extends P[K] ? undefined : never)
    : P[K];
} & { readonly bind?: unknown };

/** Authored component declaration, invoked only through compiled JSX. */
export interface Component<P = Record<string, never>> {
  /** Execute an authored body using its mapped props. */
  (props: ComponentProps<P>): Rendered | Promise<Rendered>;
}

/** @internal Host-neutral compiled component declaration with a generic output value. */
export interface RuntimeComponent<P, Output> {
  /** Execute a compiled body using the same mapped props as a document component. */
  (props: ComponentProps<P>): Output | Promise<Output>;
}

/** @internal Host-neutral component factory invoked through its shared Owner lifetime. */
export type RuntimeComponentFactory<P, Output> = (
  owner: Owner<RuntimeServices>,
  props: ComponentProps<P>,
) => Output;

/** Types for authored component declarations. */
export namespace Component {
  /**
   * Map incoming `P` to body accessors, callable callbacks, and the reserved
   * binding endpoint. Optional callbacks are accessors because their values may
   * be `undefined`; only `?` permits the caller to omit a declared prop.
   */
  export type Props<P = Record<string, never>> = ComponentProps<P>;
}

/** Compiler-produced body with an explicit lifetime capability. */
export type ComponentFactory<P> = (
  owner: Owner,
  props: ComponentProps<P>,
) => Rendered | Promise<Rendered>;

/** One compiler-checked incoming prop slot. */
export interface PropSchema {
  /** Values use signals, callbacks forward calls, bindings attach endpoints, and page inputs may remain plain. */
  readonly kind: "value" | "callback" | "binding" | "plain";
  /** Whether absence is valid for this input. */
  readonly optional: boolean;
}

/**
 * Lens for one lexical binding retained by a live compatible component.
 * Generated environments keep these lenses rather than snapshots of values.
 */
export interface CompatibleCapture {
  /**
   * Read the binding's current value.
   * @returns The value currently held by the captured binding.
   */
  read(): unknown;
  /**
   * Assign a value when the captured binding is mutable.
   * @param value - The value to assign to the captured binding.
   * @returns Nothing.
   */
  write?(value: unknown): void;
}

/**
 * Captured binding lenses keyed by compiler-generated lexical capture identity.
 */
export type CompatibleEnvironment = Readonly<Record<string, CompatibleCapture>>;

/** Replacement callbacks for the slots recorded by a retained component. */
export interface CompatibleBindings {
  /**
   * Replacement readers, keyed by compiler-qualified read slot. The runtime
   * validates these keys against the live slots and activates them while
   * retaining each slot's existing scheduler observation.
   */
  readonly reads: Readonly<Record<string, () => unknown>>;
  /**
   * Replacement handler readers, keyed by compiler-qualified handler slot.
   * The runtime keeps the existing listener and options and changes its current
   * callback through the recorded slot.
   */
  readonly handlers: Readonly<Record<string, () => unknown>>;
  /**
   * Replacement effect bodies, keyed by compiler-qualified effect slot. The
   * runtime updates the existing registration, preserving its lifecycle and
   * cleanup rather than registering a second effect.
   */
  readonly effects: Readonly<Record<string, Effect>>;
}

/** Compiler correspondence and closure rebinding for one component declaration. */
export interface CompatibleComponentDefinition {
  /**
   * Compiler-qualified identity used to match this declaration to a retained
   * live component; it is distinct from a resumption identity or display name.
   */
  readonly preservation: string;
  /**
   * Captures for imports used by the original declaration. Candidate
   * definitions omit these records because the live root retains the original
   * module bindings.
   */
  readonly imports?: Readonly<Record<string, CompatibleCapture>>;
  /**
   * Create callback closures for this declaration in a retained environment.
   * The generated implementation does not invoke the component body or the
   * returned readers, handlers, or effects while creating those closures.
   *
   * @param environment - The live component's captured binding lenses.
   * @returns Replacement callbacks keyed by the declaration's compiled slots.
   * @remarks A thrown error rejects candidate preparation before publication.
   */
  rebind(environment: CompatibleEnvironment): CompatibleBindings;
}

/**
 * Capabilities retained by the live root for compatible candidate definitions.
 * @typeParam Runtime - The original module's runtime namespace type.
 */
export interface CompatibleCapabilities<Runtime extends object = object> {
  /**
   * The exact runtime namespace object imported by the original module. The
   * root retains this object so candidate code uses the same runtime identity.
   */
  readonly runtime: Readonly<Runtime>;
  /**
   * Root-private read-only lenses for original module imports. Candidate code
   * can read registered originals through this proxy but cannot replace them.
   */
  readonly imports: Readonly<Record<string, CompatibleCapture>>;
  /**
   * The original style runtime singleton, when the module has one. Candidate
   * definitions use this same instance rather than a replacement copy.
   */
  readonly styles?: InternalStyleRuntime;
}

/** Candidate compiled declarations supplied to the genuine compatible root. */
export interface CompatibleDefinitions {
  /**
   * Component declarations keyed by compiler-qualified preservation identity.
   * These declarations do not instantiate component bodies when supplied;
   * live declarations are recorded as components are instantiated.
   */
  readonly components: Readonly<Record<string, Component<unknown>>>;
}

/** Compiler-produced contract used before incoming values are published. */
export interface ComponentOptions {
  /** @internal Direct async render results keyed by the generated continuation. */
  readonly asyncSlotFragments?: readonly {
    readonly continuationId: string;
    readonly fragmentOccurrence: string;
    readonly elementOccurrences: readonly string[];
  }[];
  /** @internal Direct rendered-array aliases owned by this generated declaration. */
  readonly renderedArrayAliases?: readonly RenderedArrayAliasManifestEntry[];
  /** @internal Canonical structural sites owned by this exact generated declaration. */
  readonly structuralSites?: readonly StructuralSiteManifestEntry[];
  /** @internal Bind one late native site from this declaration without replaying its return. */
  readonly prepareStructuralSite?: (
    sourceOwner: Owner,
    record: ComponentResumeRecord,
    actualParent: Owner,
    occurrence: string,
    kind: "list" | "conditional",
    nativeScope: Readonly<Record<string, Accessor<unknown>>>,
  ) => StructuralSiteBinding | undefined;
  /** Exact compiler module array retained by the original registered declaration. */
  readonly sourceUses?: readonly CheckedResumeSourceUse[];
  /** Compiler-qualified development rebind; unrelated to resumption identities. */
  readonly compatible?: CompatibleComponentDefinition;
  /** Module-qualified identity emitted for a resumable component. */
  readonly id?: string;
  /** Whether the generated component retains browser behavior. */
  readonly behavior?: boolean;
  /** Construct required native sources once before continuation reads. */
  readonly prepareResume?: (
    owner: Owner,
    record: ComponentResumeRecord,
    observationCohort: PassiveQueryObservationCohort | undefined,
  ) => void;
  /** Prepare the real control for one actual checked async boundary occurrence. */
  readonly prepareResumeStructure?: (
    owner: Owner,
    record: ComponentResumeRecord,
    parent: Owner,
    slot: string,
    readNativeScope?: () => Readonly<Record<string, Accessor<unknown>>>,
  ) => boolean;
  /** Generated continuation entry; never invokes the authored component body. */
  readonly resume?: (owner: Owner, record: ComponentResumeRecord) => Rendered;
  /** Mark a body requiring an enclosing async waiting boundary before it starts. */
  readonly async?: boolean;
  /** Diagnostic component name. */
  readonly name?: string;
  /** Declared slot kinds and presence requirements. */
  readonly props?: Readonly<Record<string, PropSchema>>;
  /** Required names emitted by older compiler helpers without full slot metadata. */
  readonly requiredProps?: readonly string[];
}

type Definition =
  | {
      readonly kind: "document";
      readonly declaration: Component<unknown>;
      readonly factory: ComponentFactory<unknown>;
      readonly options: ComponentOptions;
      readonly sourceUses?: readonly CheckedResumeSourceUse[];
    }
  | {
      readonly kind: "host";
      readonly declaration: RuntimeComponent<unknown, unknown>;
      readonly factory: RuntimeComponentFactory<unknown, unknown>;
      readonly options: ComponentOptions;
      readonly sourceUses?: readonly CheckedResumeSourceUse[];
    };

interface CompatibleReadSlot {
  readonly kind: "reads" | "handlers";
  current: () => unknown;
  readonly refreshers: Set<() => void>;
}

interface CompatibleOwnerRecord {
  readonly preservation: string;
  environment?: CompatibleEnvironment;
  readonly reads: Map<string, CompatibleReadSlot>;
  readonly handlers: Map<string, CompatibleReadSlot>;
  readonly effects: Map<string, ScheduledEffect>;
}

interface NativeImportBinding {
  capture?: CompatibleCapture;
}

interface CompatibleIdentitySlot {
  value?: string;
}

interface FunctionDevelopmentOriginSlot {
  value?: DevelopmentOriginBinding;
  definition?: Definition;
}

interface StagedOwnerDevelopmentOrigin {
  readonly owner: Owner<RuntimeServices>;
  readonly origin: DevelopmentOriginBinding;
  readonly stage: OwnerDevelopmentOriginStage;
}

interface StagedEffectReplacement {
  readonly owner: Owner<RuntimeServices>;
  readonly origin: DevelopmentOriginBinding | undefined;
  readonly replacement: PreparedEffectReplacement;
}

/** Root-owned compatible bindings; installed only on the genuine live runtime context. */
export interface CompatibleRuntimeState {
  readonly owners: Map<Owner<RuntimeServices>, CompatibleOwnerRecord>;
  readonly identities: WeakMap<Function, CompatibleIdentitySlot>;
  imports: Map<string, NativeImportBinding>;
  definitions: ReadonlyMap<string, Definition>;
  epoch: number;
}

interface StagedCompatibleCode<Capabilities extends object> {
  readonly lease: CodeLease;
  readonly base: Base<Capabilities>;
  readonly nextBase: Base<Capabilities>;
  readonly oldInvalidation: AbortController;
  readonly nextInvalidation: AbortController;
  readonly epoch: number;
  readonly declarations: readonly Definition[];
  readonly definitions: ReadonlyMap<string, Definition>;
  readonly imports: Map<string, NativeImportBinding>;
  readonly retiredImportOrigins: ReadonlySet<string>;
  readonly readers: readonly { readonly slot: CompatibleReadSlot; readonly next: () => unknown }[];
  readonly effects: readonly StagedEffectReplacement[];
  readonly ownerOriginStages: readonly StagedOwnerDevelopmentOrigin[];
  readonly signal: AbortSignal;
  readonly unlink: () => void;
  readonly activationBarrier: Promise<void>;
  readonly finishActivation: () => void;
  published: boolean;
  activated: boolean;
}

const definitions = new WeakMap<Function, Definition>();

interface RenderedArrayAliasManifestEntry {
  readonly continuationId: string;
  readonly captureId: string;
  readonly bindingId: string;
  readonly fragmentOccurrence: string;
  readonly elementOccurrences: readonly string[];
}

const asyncSlotManifests = new WeakMap<
  Definition,
  {
    readonly componentId: string;
    readonly resume: NonNullable<ComponentOptions["resume"]>;
    readonly rows: ReadonlyMap<string, readonly string[]>;
  }
>();

function registerAsyncSlotFragments(entry: Definition, options: ComponentOptions): void {
  if (!Object.hasOwn(options, "asyncSlotFragments")) return;

  const source = structuralData(options, "asyncSlotFragments");

  if (
    options.async !== true ||
    !options.id ||
    typeof options.resume !== "function" ||
    !Array.isArray(source) ||
    !source.length
  )
    return structuralFault("Invalid asynchronous slot fragment declaration");

  const rows = new Map<string, readonly string[]>();
  const fragments = new Set<string>();

  for (let i = 0; i < source.length; i++) {
    const row = structuralData(source, String(i));

    if (!row || typeof row !== "object")
      return structuralFault("Invalid asynchronous slot fragment row");

    const id = structuralData(row, "continuationId");
    const fragment = structuralData(row, "fragmentOccurrence");
    const members = structuralData(row, "elementOccurrences");

    if (
      typeof id !== "string" ||
      !id ||
      rows.has(id) ||
      typeof fragment !== "string" ||
      !fragment ||
      fragments.has(fragment) ||
      !Array.isArray(members) ||
      !members.length
    )
      return structuralFault("Invalid asynchronous slot fragment identity");

    const occurrences = new Set<string>();

    for (let j = 0; j < members.length; j++) {
      const key = structuralData(members, String(j));

      if (typeof key !== "string" || !key || key === fragment || occurrences.has(key))
        return structuralFault("Invalid asynchronous slot element occurrence");

      occurrences.add(key);
    }

    fragments.add(fragment);
    rows.set(id, Object.freeze([...occurrences]));
  }

  asyncSlotManifests.set(entry, { componentId: options.id, resume: options.resume, rows });
}

export function asyncSlotFragmentElements(
  descriptor: ComponentResumeDescriptor,
  continuationId: string,
): readonly string[] | undefined {
  const entry = descriptor.definition && definitions.get(descriptor.definition);
  const manifest = entry && asyncSlotManifests.get(entry);

  if (
    !entry ||
    !manifest ||
    !hasAsyncSlotDeclaration(descriptor) ||
    manifest.componentId !== descriptor.componentId ||
    manifest.resume !== descriptor.resume
  )
    return undefined;

  return manifest.rows.get(continuationId);
}

const renderedArrayManifests = new WeakMap<
  Definition,
  {
    readonly componentId: string;
    readonly resume: NonNullable<ComponentOptions["resume"]>;
    readonly rows: readonly RenderedArrayAliasManifestEntry[];
  }
>();

function readRenderedArrayManifest(
  options: ComponentOptions,
): readonly RenderedArrayAliasManifestEntry[] {
  if (options.renderedArrayAliases === undefined) return Object.freeze([]);

  if (
    !Array.isArray(options.renderedArrayAliases) ||
    !options.id ||
    typeof options.resume !== "function"
  )
    throw new RenderFault("resume-component", "Invalid rendered array alias manifest");

  const keys = new Set<string>();

  return Object.freeze(
    options.renderedArrayAliases.map((row) => {
      if (!row || typeof row !== "object")
        throw new RenderFault("resume-component", "Invalid rendered array alias row");

      const continuationId = structuralData(row, "continuationId");
      const captureId = structuralData(row, "captureId");
      const bindingId = structuralData(row, "bindingId");
      const fragmentOccurrence = structuralData(row, "fragmentOccurrence");
      const elementOccurrences = structuralData(row, "elementOccurrences");

      if (
        typeof continuationId !== "string" ||
        !continuationId ||
        typeof captureId !== "string" ||
        !captureId ||
        typeof bindingId !== "string" ||
        !bindingId ||
        typeof fragmentOccurrence !== "string" ||
        !fragmentOccurrence ||
        !Array.isArray(elementOccurrences) ||
        !elementOccurrences.length
      )
        throw new RenderFault("resume-component", "Invalid rendered array alias identity");

      const elements: string[] = [];

      for (let index = 0; index < elementOccurrences.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(elementOccurrences, String(index));

        if (
          !descriptor ||
          !("value" in descriptor) ||
          typeof descriptor.value !== "string" ||
          !descriptor.value
        )
          throw new RenderFault("resume-component", "Invalid rendered array element identity");

        elements.push(descriptor.value);
      }

      if (new Set(elements).size !== elements.length)
        throw new RenderFault("resume-component", "Duplicate rendered array element identity");

      const key = JSON.stringify([continuationId, captureId]);

      if (keys.has(key))
        throw new RenderFault("resume-component", "Duplicate rendered array alias");

      keys.add(key);
      return Object.freeze({
        continuationId,
        captureId,
        bindingId,
        fragmentOccurrence,
        elementOccurrences: Object.freeze(elements),
      });
    }),
  );
}

/** @internal Only the original registered declaration can authorize its exact alias row. */
export function hasRegisteredRenderedArrayAlias(
  definition: Function | undefined,
  componentId: string,
  resume: ComponentResumeDescriptor["resume"],
  continuationId: string,
  captureId: string,
  occurrences: readonly string[],
): boolean {
  const entry = definition && definitions.get(definition);
  const manifest = entry && renderedArrayManifests.get(entry);

  if (
    !entry ||
    !manifest ||
    entry.options.id !== manifest.componentId ||
    entry.options.resume !== manifest.resume ||
    manifest.componentId !== componentId ||
    manifest.resume !== resume
  )
    return false;

  const matches = manifest.rows.filter(
    (row) => row.continuationId === continuationId && row.captureId === captureId,
  );

  return (
    matches.length === 1 &&
    matches[0]!.elementOccurrences.length === occurrences.length &&
    matches[0]!.elementOccurrences.every((value, index) => value === occurrences[index])
  );
}

export interface StructuralCaptureLayout {
  readonly bindingId: string;
  readonly name: string;
}

export interface StructuralSiteManifestEntry {
  readonly continuationId: string;
  readonly occurrence: string;
  readonly kind: "list" | "conditional";
  readonly captures: readonly StructuralCaptureLayout[];
  readonly factorySlots: readonly {
    readonly slot: string;
    readonly captures: readonly StructuralCaptureLayout[];
  }[];
}

type StructuralScope<S extends object> = { readonly [K in keyof S]: Accessor<S[K]> };

export interface StructuralFactoryPair<S extends object> {
  readonly render: (owner: Owner, scope: StructuralScope<S>) => Rendered;
  readonly claim?: (owner: Owner, scope: StructuralScope<S>) => Rendered;
}

declare const structuralFrameBrand: unique symbol;
declare const structuralSiteBrand: unique symbol;

export interface StructuralSiteFrame {
  readonly [structuralFrameBrand]: true;
}

export interface StructuralSiteBinding<S extends object = object> {
  readonly [structuralSiteBrand]: S;
}

interface StructuralFrameRecord {
  readonly owner: Owner<RuntimeServices>;
  readonly entry: Definition;
  readonly continuationId?: string;
  readonly sites: Map<Owner<RuntimeServices>, Map<string, StructuralSiteBinding>>;
}

interface BoundStructuralSite {
  readonly frame: StructuralFrameRecord;
  readonly parent: Owner;
  readonly manifest: StructuralSiteManifestEntry;
  readonly candidates: readonly StructuralSiteManifestEntry[];
  readonly factories: Readonly<Record<string, StructuralFactoryPair<object>>>;
  readonly definitions: Map<string, RuntimeComponent<unknown, Rendered>>;
}

const structuralManifests = new WeakMap<Definition, readonly StructuralSiteManifestEntry[]>();
const structuralFrames = new WeakMap<object, StructuralFrameRecord>();
const structuralSitesBySourceOwner = new WeakMap<
  Owner<RuntimeServices>,
  WeakMap<Owner, Map<string, StructuralSiteBinding>>
>();
const structuralSites = new WeakMap<object, BoundStructuralSite>();
const structuralNativeDefinitions = new WeakMap<
  Function,
  {
    readonly site: StructuralSiteBinding;
    readonly factorySlot: string;
    readonly slot: string;
  }
>();
const actualComponentInstances = new WeakSet<object>();
const actualInstancesByOwner = new WeakMap<
  Owner<RuntimeServices>,
  ComponentInstance<unknown, RuntimeServices>
>();

type ServerComponentResult = { readonly output: Rendered; readonly asynchronous: boolean };
const serverComponentResults = new WeakMap<object, { result?: ServerComponentResult }>();

/** @internal Read the settled output of the actual server document component instance. */
export function readServerComponentResult(owner: Owner): ServerComponentResult | undefined {
  owner.assertActive();
  if (owner.context.target !== "server") return undefined;

  const instance = actualInstancesByOwner.get(owner);

  return instance ? serverComponentResults.get(instance)?.result : undefined;
}

const structuralMappedRestorations = new WeakMap<
  Owner<RuntimeServices>,
  WeakMap<
    object,
    { readonly props: Record<string, unknown>; readonly slots: ReadonlyMap<string, PropSlot> }
  >
>();

function retainActualComponentInstance<Output, Context extends RuntimeServices>(
  instance: ComponentInstance<Output, Context>,
): ComponentInstance<Output, Context> {
  const previous = actualInstancesByOwner.get(instance.owner);

  if (previous) {
    if (
      previous.definition !== instance.definition ||
      previous.props !== instance.props ||
      previous.slots !== instance.slots ||
      !Object.is(previous.output, instance.output)
    )
      return structuralFault(
        "An actual component Owner was restored with another instance mapping",
      );

    return previous as ComponentInstance<Output, Context>;
  }

  actualInstancesByOwner.set(instance.owner, instance);
  actualComponentInstances.add(instance);
  return instance;
}
const activeComponentFactories = new WeakMap<Owner<RuntimeServices>, Definition>();
const admittedStructuralRecords = new WeakMap<Owner, ComponentResumeRecord>();
const activeStructuralRecords = new WeakMap<Owner, ComponentResumeRecord>();

type ActualNativeSourceView = {
  readonly definition: Function;
  readonly sourceUses: readonly CheckedResumeSourceUse[];
};
const structuralRegionOwners = new WeakMap<Owner, StructuralSiteBinding>();
const nativeSourceDelegations = new WeakMap<
  Owner<RuntimeServices>,
  {
    readonly sourceOwner: Owner<RuntimeServices>;
    readonly entry: Definition;
    readonly view: ActualNativeSourceView;
    readonly issuer: object;
    readonly callbacks: Set<Function>;
  }
>();

function originalNativeSource(owner: Owner<RuntimeServices>):
  | {
      readonly sourceOwner: Owner<RuntimeServices>;
      readonly entry: Definition;
      readonly view: ActualNativeSourceView;
    }
  | undefined {
  owner.assertActive();
  const own = actualComponentDefinitions.get(owner);

  if (own?.view) return { sourceOwner: owner, entry: own.entry, view: own.view };
  const delegated = nativeSourceDelegations.get(owner);

  if (!delegated) return undefined;
  delegated.sourceOwner.assertActive();
  const actual = actualComponentDefinitions.get(delegated.sourceOwner);

  if (
    delegated.sourceOwner.context !== owner.context ||
    actual?.entry !== delegated.entry ||
    actual.view !== delegated.view
  )
    return structuralFault("A native source delegation lost its original actual declaration");

  return delegated;
}

function installNativeSourceDelegation(
  owner: Owner<RuntimeServices>,
  source: {
    readonly sourceOwner: Owner<RuntimeServices>;
    readonly entry: Definition;
    readonly view: ActualNativeSourceView;
  },
  issuer: object,
  callback: Function,
): void {
  owner.assertActive();
  const prior = nativeSourceDelegations.get(owner);

  if (prior) {
    if (
      prior.sourceOwner !== source.sourceOwner ||
      prior.entry !== source.entry ||
      prior.view !== source.view ||
      prior.issuer !== issuer
    )
      return structuralFault("A native Owner cannot acquire another original source delegation");

    prior.callbacks.add(callback);
    return;
  }

  if (owner.context !== source.sourceOwner.context)
    return structuralFault("A native callback belongs to another source runtime");

  nativeSourceDelegations.set(owner, { ...source, issuer, callbacks: new Set([callback]) });
  owner.onRelease(() => nativeSourceDelegations.delete(owner));
}

/** @internal Record the actual region constructor's use of an issued source site. */
export function bindStructuralRegionOwner(owner: Owner, site: StructuralSiteBinding): void {
  const bound = readBoundStructuralSite(site);

  if (
    owner.parent !== bound.parent ||
    owner.context !== bound.parent.context ||
    owner.identity !==
      bound.parent.identity + "/" + bound.manifest.kind + ":" + bound.manifest.occurrence
  )
    return structuralFault("A structural source scope has another actual region Owner");

  const prior = structuralRegionOwners.get(owner);

  if (prior && prior !== site)
    return structuralFault("An actual region Owner already belongs to another source site");

  structuralRegionOwners.set(owner, site);
  owner.onRelease(() => structuralRegionOwners.delete(owner));
}

/** @internal Native constructors delegate only their actual parent's registered original source. */
export function bindNativeChildSourceOwner(
  owner: Owner<RuntimeServices>,
  parent: Owner<RuntimeServices>,
  callback: Function,
): void {
  owner.assertActive();
  parent.assertActive();

  if (
    owner.parent !== parent ||
    owner.context !== parent.context ||
    !parent.children.includes(owner) ||
    typeof callback !== "function"
  )
    return structuralFault(
      "A native callback has no actual constructor parent and original function",
    );

  const source = originalNativeSource(parent);

  if (source) installNativeSourceDelegation(owner, source, parent, callback);
}

function bindStructuralNativeSourceOwner(owner: Owner, entry: Definition, claim = false): void {
  const native = structuralNativeDefinitions.get(entry.declaration);

  if (!native) return;
  const bound = readBoundStructuralSite(native.site);
  const region = owner.parent;

  if (
    !region ||
    region.parent !== bound.parent ||
    structuralRegionOwners.get(region) !== native.site ||
    bound.definitions.get(native.factorySlot) !== entry.declaration
  )
    return structuralFault("A native wrapper has no actual region/site source issuer");

  const source = originalNativeSource(bound.frame.owner);

  if (!source) return;

  if (source.entry !== bound.frame.entry || source.sourceOwner !== bound.frame.owner)
    return structuralFault(
      "A native wrapper does not belong to its original registered source frame",
    );

  const pair = bound.factories[native.factorySlot];
  const callback = claim ? pair?.claim : pair?.render;

  if (typeof callback !== "function")
    return structuralFault("A native source wrapper has no original phase callback");

  installNativeSourceDelegation(owner, source, native.site, callback);
}

function structuralFault(message: string): never {
  throw new RenderFault("resume-structure", message);
}

function structuralData(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);

  if (!descriptor || !("value" in descriptor))
    return structuralFault("A structural source manifest requires own data fields");

  return descriptor.value;
}

function structuralCaptureLayout(value: unknown): readonly StructuralCaptureLayout[] {
  if (!Array.isArray(value)) return structuralFault("A structural site requires a capture layout");
  const bindings = new Set<string>();
  const names = new Set<string>();

  return Object.freeze(
    value.map((row: unknown) => {
      if (!row || typeof row !== "object") return structuralFault("Invalid structural capture row");
      const bindingId = structuralData(row, "bindingId");
      const name = structuralData(row, "name");

      if (
        typeof bindingId !== "string" ||
        !bindingId ||
        typeof name !== "string" ||
        !name ||
        bindings.has(bindingId) ||
        names.has(name)
      )
        return structuralFault("A structural capture layout has invalid or duplicate identities");

      bindings.add(bindingId);
      names.add(name);
      return Object.freeze({ bindingId, name });
    }),
  );
}

function readStructuralManifest(options: ComponentOptions): readonly StructuralSiteManifestEntry[] {
  if (options.structuralSites === undefined) return Object.freeze([]);

  if (
    !Array.isArray(options.structuralSites) ||
    !options.id ||
    typeof options.resume !== "function"
  )
    return structuralFault("Structural sites require their real registered resume declaration");

  const sites = new Set<string>();

  return Object.freeze(
    options.structuralSites.map((row) => {
      if (!row || typeof row !== "object") return structuralFault("Invalid structural source site");
      const continuationId = structuralData(row, "continuationId");
      const occurrence = structuralData(row, "occurrence");
      const kind = structuralData(row, "kind");
      const factorySlots = structuralData(row, "factorySlots");

      if (
        typeof continuationId !== "string" ||
        !continuationId ||
        typeof occurrence !== "string" ||
        !occurrence ||
        (kind !== "list" && kind !== "conditional") ||
        !Array.isArray(factorySlots)
      )
        return structuralFault("Invalid structural source identity");

      const key = JSON.stringify([continuationId, occurrence]);

      if (sites.has(key)) return structuralFault("Duplicate structural source site");
      sites.add(key);
      const slots = new Set<string>();

      return Object.freeze({
        continuationId,
        occurrence,
        kind,
        captures: structuralCaptureLayout(structuralData(row, "captures")),
        factorySlots: Object.freeze(
          factorySlots.map((factory: unknown) => {
            if (!factory || typeof factory !== "object")
              return structuralFault("Invalid structural factory slot");

            const slot = structuralData(factory, "slot");

            if (
              typeof slot !== "string" ||
              (kind === "list" ? slot !== "body" : slot !== "consequent" && slot !== "alternate") ||
              slots.has(slot)
            )
              return structuralFault("Invalid or duplicate structural factory slot");

            slots.add(slot);
            return Object.freeze({
              slot,
              captures: structuralCaptureLayout(structuralData(factory, "captures")),
            });
          }),
        ),
      });
    }),
  );
}

function sameStructuralManifestEntry(
  left: StructuralSiteManifestEntry,
  right: StructuralSiteManifestEntry,
): boolean {
  if (
    structuralData(right, "continuationId") !== left.continuationId ||
    structuralData(right, "occurrence") !== left.occurrence ||
    structuralData(right, "kind") !== left.kind ||
    JSON.stringify(structuralCaptureLayout(structuralData(right, "captures"))) !==
      JSON.stringify(left.captures)
  )
    return false;

  const rows = structuralData(right, "factorySlots");

  if (!Array.isArray(rows) || rows.length !== left.factorySlots.length) return false;
  return rows.every((row: unknown, index: number) => {
    if (!row || typeof row !== "object") return false;
    return (
      structuralData(row, "slot") === left.factorySlots[index]!.slot &&
      JSON.stringify(structuralCaptureLayout(structuralData(row, "captures"))) ===
        JSON.stringify(left.factorySlots[index]!.captures)
    );
  });
}

function structuralFrame(
  owner: Owner<RuntimeServices>,
  continuationId?: string,
): StructuralSiteFrame {
  owner.assertActive();
  const entry = actualComponentDefinitions.get(owner)?.entry;

  if (!entry || !structuralManifests.get(entry)?.length)
    return structuralFault("A structural frame has no actual registered source declaration");

  const frame = Object.freeze({}) as StructuralSiteFrame;

  structuralFrames.set(frame, {
    owner,
    entry,
    ...(continuationId === undefined ? {} : { continuationId }),
    sites: new Map(),
  });
  return frame;
}

/** @internal Issue the lexical source frame during the actual registered factory call. */
export function bindStructuralSiteFrame(owner: Owner): StructuralSiteFrame {
  const entry = actualComponentDefinitions.get(owner)?.entry;

  if (!entry || activeComponentFactories.get(owner) !== entry)
    return structuralFault("A structural source frame must be issued at its actual factory entry");

  return structuralFrame(owner);
}

/** @internal Resume frames use the exact record admitted by the original declaration. */
export function bindResumeStructuralSiteFrame(
  owner: Owner,
  continuationId: string,
): StructuralSiteFrame {
  const record = activeStructuralRecords.get(owner);

  if (
    !record ||
    admittedStructuralRecords.get(owner) !== record ||
    record.continuationId !== continuationId
  )
    return structuralFault("A structural resume frame has no exact admitted continuation");

  return structuralFrame(owner, continuationId);
}

/** @internal Scope the actual source-admitted callback; issued frames remain explicit across awaits. */
export function runStructuralResumeFrame<T>(
  owner: Owner,
  record: ComponentResumeRecord,
  run: () => T,
): T {
  const prior = activeStructuralRecords.get(owner);

  if (admittedStructuralRecords.get(owner) === record) activeStructuralRecords.set(owner, record);

  try {
    return run();
  } finally {
    if (prior) activeStructuralRecords.set(owner, prior);
    else activeStructuralRecords.delete(owner);
  }
}

function readBoundStructuralSite(site: StructuralSiteBinding): BoundStructuralSite {
  const bound = structuralSites.get(site);

  if (!bound) return structuralFault("A structural site was not issued by its actual source frame");
  bound.frame.owner.assertActive();
  bound.parent.assertActive();

  if (actualComponentDefinitions.get(bound.frame.owner)?.entry !== bound.frame.entry)
    return structuralFault("A structural site's original declaration binding was lost");

  return bound;
}

export function bindStructuralSite<S extends object>(
  frame: StructuralSiteFrame,
  parent: Owner,
  entry: StructuralSiteManifestEntry | readonly StructuralSiteManifestEntry[],
  factories: Readonly<Record<string, StructuralFactoryPair<S>>>,
): StructuralSiteBinding<S> {
  const source = structuralFrames.get(frame);

  if (!source) return structuralFault("A structural frame was not issued by this runtime");
  source.owner.assertActive();
  parent.assertActive();

  if (
    parent.context !== source.owner.context ||
    actualComponentDefinitions.get(source.owner)?.entry !== source.entry
  )
    return structuralFault("A structural site belongs to another source context");

  let current: Owner<RuntimeServices> | null = parent;

  while (current && current !== source.owner) {
    if (!current.parent || !current.parent.children.includes(current))
      return structuralFault("A structural parent has no actual source ancestry");

    const declaration = actualComponentDefinitions.get(current)?.entry;

    if (declaration && declaration !== source.entry) {
      const native = structuralNativeDefinitions.get(declaration.declaration);

      if (!native || readBoundStructuralSite(native.site).frame !== source)
        return structuralFault("A structural site crosses another compiled declaration");
    }

    current = current.parent;
  }

  if (current !== source.owner)
    return structuralFault("A structural parent is outside its source frame");

  const requested = (
    Array.isArray(entry) ? entry : [entry]
  ) as readonly StructuralSiteManifestEntry[];

  if (!requested.length)
    return structuralFault("A structural site has no actual continuation candidates");

  const candidateIds = new Set<string>();
  const candidates = requested.map((request) => {
    const manifest = structuralManifests
      .get(source.entry)
      ?.find(
        (row) =>
          row.continuationId === structuralData(request, "continuationId") &&
          row.occurrence === structuralData(request, "occurrence"),
      );

    if (
      !manifest ||
      candidateIds.has(manifest.continuationId) ||
      (source.continuationId !== undefined && source.continuationId !== manifest.continuationId) ||
      !sameStructuralManifestEntry(manifest, request)
    )
      return structuralFault("A structural site does not match its original source manifest");

    candidateIds.add(manifest.continuationId);
    return manifest;
  });
  const manifest = candidates[0]!;

  if (
    candidates.some(
      (candidate) =>
        candidate.occurrence !== manifest.occurrence ||
        candidate.kind !== manifest.kind ||
        JSON.stringify(candidate.captures) !== JSON.stringify(manifest.captures) ||
        JSON.stringify(candidate.factorySlots) !== JSON.stringify(manifest.factorySlots),
    )
  )
    return structuralFault(
      "Continuation candidates do not describe the same canonical structural source",
    );

  const names = Object.keys(factories);

  if (names.length !== manifest.factorySlots.length)
    return structuralFault("A structural site has a different native factory layout");

  const callbacks: Record<string, StructuralFactoryPair<object>> = Object.create(null) as Record<
    string,
    StructuralFactoryPair<object>
  >;

  for (const row of manifest.factorySlots) {
    const pair = structuralData(factories, row.slot);

    if (!pair || typeof pair !== "object")
      return structuralFault("A structural factory pair is missing");

    const render = structuralData(pair, "render");
    const claim =
      Object.getOwnPropertyDescriptor(pair, "claim") === undefined
        ? undefined
        : structuralData(pair, "claim");

    if (
      typeof render !== "function" ||
      (source.continuationId !== undefined
        ? typeof claim !== "function"
        : claim !== undefined && typeof claim !== "function")
    )
      return structuralFault("A structural site requires the live callbacks for its actual phase");

    callbacks[row.slot] = Object.freeze({
      render,
      ...(claim === undefined ? {} : { claim }),
    }) as unknown as StructuralFactoryPair<object>;
  }

  const parentSites = source.sites.get(parent) ?? new Map<string, StructuralSiteBinding>();
  const identity = JSON.stringify([manifest.kind, manifest.occurrence]);
  let sourceSites = structuralSitesBySourceOwner.get(source.owner);

  if (!sourceSites) {
    sourceSites = new WeakMap();
    structuralSitesBySourceOwner.set(source.owner, sourceSites);
    source.owner.onRelease(() => structuralSitesBySourceOwner.delete(source.owner));
  }

  const issuedParentSites = sourceSites.get(parent) ?? new Map<string, StructuralSiteBinding>();
  const retainedSite = parentSites.get(identity) ?? issuedParentSites.get(identity);

  if (retainedSite) {
    const retained = readBoundStructuralSite(retainedSite);

    if (
      retained.frame.entry !== source.entry ||
      (source.continuationId !== undefined &&
        !retained.candidates.some(
          (candidate) => candidate.continuationId === source.continuationId,
        ))
    )
      return structuralFault(
        "A structural source site cannot be reused under another continuation",
      );

    return retainedSite as StructuralSiteBinding<S>;
  }

  const site = Object.freeze({}) as StructuralSiteBinding<S>;

  structuralSites.set(site, {
    frame: source,
    parent,
    manifest,
    candidates: Object.freeze(candidates),
    factories: Object.freeze(callbacks),
    definitions: new Map(),
  });
  parentSites.set(identity, site as StructuralSiteBinding);
  source.sites.set(parent, parentSites);
  issuedParentSites.set(identity, site as StructuralSiteBinding);
  sourceSites.set(parent, issuedParentSites);
  return site;
}

export function readStructuralSiteBinding(
  site: StructuralSiteBinding,
  parent?: Owner,
): {
  readonly componentId: string;
  readonly continuationId?: string;
  readonly continuationIds: readonly string[];
  readonly occurrence: string;
  readonly kind: "list" | "conditional";
  readonly parent: Owner;
  readonly sourceOwner: Owner<RuntimeServices>;
  readonly factorySlots: readonly string[];
} {
  const bound = readBoundStructuralSite(site);

  if (parent && bound.parent !== parent)
    return structuralFault("A structural site has another actual parent");

  return Object.freeze({
    componentId: bound.frame.entry.options.id!,
    ...(bound.frame.continuationId === undefined && bound.candidates.length !== 1
      ? {}
      : { continuationId: bound.frame.continuationId ?? bound.candidates[0]!.continuationId }),
    continuationIds: Object.freeze(bound.candidates.map((candidate) => candidate.continuationId)),
    occurrence: bound.manifest.occurrence,
    kind: bound.manifest.kind,
    parent: bound.parent,
    sourceOwner: bound.frame.owner,
    factorySlots: Object.freeze(bound.manifest.factorySlots.map((row) => row.slot)),
  });
}

function readRegisteredNativeScope(
  sourceOwner: Owner,
  record: ComponentResumeRecord,
  parent: Owner,
  entry: Definition,
): Readonly<Record<string, Accessor<unknown>>> {
  sourceOwner.assertActive();
  parent.assertActive();

  if (
    actualComponentDefinitions.get(sourceOwner)?.entry !== entry ||
    admittedStructuralRecords.get(sourceOwner) !== record ||
    entry.options.id !== record.componentId ||
    record.owner !== sourceOwner.identity
  )
    return structuralFault("A native scope has no original admitted source continuation");

  const scopes: Record<string, Accessor<unknown>> = Object.create(null) as Record<
    string,
    Accessor<unknown>
  >;
  let ancestor: Owner<RuntimeServices> | null = parent;

  while (ancestor && ancestor !== sourceOwner) {
    const instance = actualInstancesByOwner.get(ancestor);
    const native = instance && structuralNativeDefinitions.get(instance.definition);

    if (native) {
      const bound = readBoundStructuralSite(native.site);

      if (bound.frame.owner !== sourceOwner || bound.frame.entry !== entry)
        return structuralFault("A late native scope belongs to another original source frame");

      const layout = bound.manifest.factorySlots.find((row) => row.slot === native.factorySlot);
      const slot = instance!.slots.get("scope");
      const mapped = recordedMappedPropsOrigin(instance!.props);

      if (
        !layout ||
        !slot ||
        slot.schema.kind !== "value" ||
        mapped?.mapping.owner !== ancestor ||
        mapped.mapping.slots !== instance!.slots ||
        typeof instance!.props.scope !== "function"
      )
        return structuralFault("A late native alias has no actual live scope slot mapping");

      const readScope = instance!.props.scope as Accessor<Record<string, unknown>>;

      for (const capture of layout.captures)
        if (!Object.prototype.hasOwnProperty.call(scopes, capture.bindingId)) {
          scopes[capture.bindingId] = () => readScope()[capture.name];
        }
    } else if (actualComponentDefinitions.has(ancestor)) {
      return structuralFault(
        "A late structural parent crosses another registered component declaration",
      );
    }

    if (!ancestor.parent || !ancestor.parent.children.includes(ancestor))
      return structuralFault("A late structural parent has no actual source ancestry");

    ancestor = ancestor.parent;
  }

  if (ancestor !== sourceOwner || parent.context !== sourceOwner.context)
    return structuralFault("A late structural parent is outside its actual source Owner");

  return Object.freeze(scopes);
}

/** @internal Retain recovery writers only from the exact admitted original source declaration. */
export function prepareRegisteredAsyncStructure(
  sourceOwner: Owner,
  record: ComponentResumeRecord,
  parent: Owner,
  slot: string,
  prepare: NonNullable<ComponentResumeDescriptor["prepareStructure"]>,
): boolean {
  sourceOwner.assertActive();
  parent.assertActive();
  const entry = actualComponentDefinitions.get(sourceOwner)?.entry;

  if (
    !entry ||
    admittedStructuralRecords.get(sourceOwner) !== record ||
    entry.options.id !== record.componentId ||
    record.owner !== sourceOwner.identity ||
    entry.options.prepareResumeStructure !== prepare
  )
    return structuralFault("An async structural preparer has no exact admitted source declaration");

  return runStructuralResumeFrame(sourceOwner, record, () =>
    prepare(sourceOwner, record, parent, slot, () =>
      readRegisteredNativeScope(sourceOwner, record, parent, entry),
    ),
  );
}

/** @internal Prepare only a registered site's callbacks against an already admitted actual source Owner. */
export function prepareRegisteredStructuralSite(
  sourceOwner: Owner,
  record: ComponentResumeRecord,
  parent: Owner,
  occurrence: string,
  kind: "list" | "conditional",
): StructuralSiteBinding {
  sourceOwner.assertActive();
  parent.assertActive();
  const entry = actualComponentDefinitions.get(sourceOwner)?.entry;

  if (
    !entry ||
    admittedStructuralRecords.get(sourceOwner) !== record ||
    entry.options.id !== record.componentId ||
    record.owner !== sourceOwner.identity ||
    typeof entry.options.prepareStructuralSite !== "function"
  )
    return structuralFault(
      "A late structural site has no exact original source declaration or record",
    );

  const existing = structuralSitesBySourceOwner
    .get(sourceOwner)
    ?.get(parent)
    ?.get(JSON.stringify([kind, occurrence]));

  if (existing) {
    const bound = readBoundStructuralSite(existing);

    if (bound.frame.entry !== entry || bound.frame.continuationId !== record.continuationId)
      return structuralFault(
        "A late structural site differs from the actual admitted continuation",
      );

    return existing;
  }

  const scopes = readRegisteredNativeScope(sourceOwner, record, parent, entry);
  const site = runStructuralResumeFrame(sourceOwner, record, () =>
    entry.options.prepareStructuralSite!(
      sourceOwner,
      record,
      parent,
      occurrence,
      kind,
      Object.freeze(scopes),
    ),
  );

  if (!site)
    return structuralFault(
      "The original source declaration did not prepare the required canonical site",
    );

  const bound = readBoundStructuralSite(site);

  if (
    bound.frame.owner !== sourceOwner ||
    bound.frame.entry !== entry ||
    bound.parent !== parent ||
    bound.frame.continuationId !== record.continuationId ||
    bound.manifest.occurrence !== occurrence ||
    bound.manifest.kind !== kind
  )
    return structuralFault(
      "A prepared site does not belong to the exact original source continuation",
    );

  return site;
}

export function readStructuralFactoryPair<S extends object>(
  site: StructuralSiteBinding<S>,
  factorySlot: string,
): StructuralFactoryPair<S> {
  const bound = readBoundStructuralSite(site as StructuralSiteBinding);
  const pair = bound.factories[factorySlot];

  if (!pair) return structuralFault("A native item has no registered source factory slot");
  return pair as unknown as StructuralFactoryPair<S>;
}

export function registerStructuralNativeDefinition(
  site: StructuralSiteBinding,
  factorySlot: string,
  definition: RuntimeComponent<unknown, Rendered>,
  slot: string,
): void {
  const bound = readBoundStructuralSite(site);
  const entry = definitions.get(definition);

  if (
    !entry ||
    entry.kind !== "document" ||
    !bound.factories[factorySlot] ||
    !slot ||
    entry.options.id !== undefined ||
    entry.options.resume !== undefined ||
    entry.options.props?.scope?.kind !== "value" ||
    entry.options.props.scope.optional
  )
    return structuralFault("A native structural definition is not its genuine scoped wrapper");

  const prior = structuralNativeDefinitions.get(definition);

  if (prior && (prior.site !== site || prior.factorySlot !== factorySlot || prior.slot !== slot))
    return structuralFault("A native wrapper was registered for another source site");

  const existing = bound.definitions.get(factorySlot);

  if (existing && existing !== definition)
    return structuralFault("A native factory slot already has another wrapper");

  bound.definitions.set(factorySlot, definition);
  structuralNativeDefinitions.set(definition, { site, factorySlot, slot });
}

export function readStructuralNativeItem(instance: ComponentInstance):
  | {
      readonly site: StructuralSiteBinding;
      readonly factorySlot: string;
      readonly slot: string;
    }
  | undefined {
  if (!actualComponentInstances.has(instance))
    return structuralFault("A structural item is not an actual component instance");

  const source = structuralNativeDefinitions.get(instance.definition);

  if (!source) return undefined;
  const bound = readBoundStructuralSite(source.site);

  if (
    instance.owner.context !== bound.parent.context ||
    actualComponentDefinitions.get(instance.owner)?.entry !== definitions.get(instance.definition)
  )
    return structuralFault("A native item lost its actual declaration or source context");

  return source;
}

export function readStructuralComponentInputs(
  instance: ComponentInstance,
  site: StructuralSiteBinding,
  factorySlot: string,
): MappedPropsTransfer {
  const source = readStructuralNativeItem(instance);

  if (
    !source ||
    source.site !== site ||
    source.factorySlot !== factorySlot ||
    !instance.slots.has("scope") ||
    instance.slots.get("scope")!.schema.kind !== "value"
  )
    return structuralFault("Native structural inputs have no actual source-backed scope mapping");

  const origin = recordedMappedPropsOrigin(instance.props);

  if (!origin || origin.mapping.owner !== instance.owner || origin.mapping.slots !== instance.slots)
    return structuralFault("Native structural inputs lost their actual mapped slot provenance");

  return {
    type: "container",
    slots: [...instance.slots].map(([name, slot]) => snapshotSlot(name, slot)),
  };
}

export function restoreStructuralComponentInstance(
  owner: Owner,
  site: StructuralSiteBinding,
  factorySlot: string,
  inputs: unknown,
  claim: (scope: StructuralScope<object>) => Rendered,
): ComponentInstance {
  const bound = readBoundStructuralSite(site);
  const definition = bound.definitions.get(factorySlot);

  if (
    !definition ||
    owner.parent?.parent !== bound.parent ||
    owner.context !== bound.parent.context ||
    !inputs ||
    typeof inputs !== "object"
  )
    return structuralFault("A native structural restore has no exact item/site ancestry");

  const transfer = inputs as MappedPropsTransfer;

  if (
    transfer.type !== "container" ||
    !Array.isArray(transfer.slots) ||
    transfer.slots.length !== 1 ||
    transfer.slots[0]?.name !== "scope" ||
    transfer.slots[0].schema.kind !== "value" ||
    transfer.slots[0].schema.optional
  )
    return structuralFault("A native structural restore requires the original scope slot");

  const scopeValue = transfer.slots[0].value;

  if (!scopeValue || typeof scopeValue !== "object")
    return structuralFault("A native structural scope is not a captured object");

  const schemas = new Map(transfer.slots.map((slot) => [slot.name, slot.schema]));
  const values = new Map(transfer.slots.map((slot) => [slot.name, slot.value]));
  const mapped = mapComponentInputs(owner, schemas, values);

  bindActualComponentDefinition(owner, definitions.get(definition)!);
  bindStructuralNativeSourceOwner(owner, definitions.get(definition)!, true);
  const readScope = mapped.props.scope as Accessor<Record<string, unknown>>;
  const scope = Object.fromEntries(
    Object.keys(scopeValue).map((name) => [name, () => readScope()[name]]),
  );
  const output = runRenderContext(owner, () => runComponentBody(() => claim(scope)));

  owner.executingBody = false;
  return retainActualComponentInstance({
    owner,
    definition,
    output,
    props: mapped.props,
    slots: mapped.slots,
  });
}

const actualComponentDefinitions = new WeakMap<
  Owner<RuntimeServices>,
  {
    readonly entry: Definition;
    readonly view:
      | { readonly definition: Function; readonly sourceUses: readonly CheckedResumeSourceUse[] }
      | undefined;
  }
>();
const definitionDevelopmentOrigins = new WeakMap<Function, DevelopmentOriginBinding>();
const functionDevelopmentOrigins = new WeakMap<Function, FunctionDevelopmentOriginSlot>();
const functionCreationManifests = new WeakMap<Definition, readonly string[] | null>();

function bindActualComponentDefinition(owner: Owner<RuntimeServices>, entry: Definition): void {
  owner.assertActive();
  const existing = actualComponentDefinitions.get(owner);

  if (existing) {
    if (existing.entry !== entry)
      throw new RenderFault(
        "resume-source",
        "A component Owner already belongs to another registered declaration",
      );

    return;
  }

  actualComponentDefinitions.set(owner, {
    entry,
    view:
      entry.sourceUses === undefined
        ? undefined
        : Object.freeze({ definition: entry.declaration, sourceUses: entry.sourceUses }),
  });
}

/** @internal Read the creating Owner's actual registered declaration and original module array. */
export function readActualComponentSourceUses(
  owner: Owner<RuntimeServices>,
):
  | { readonly definition: Function; readonly sourceUses: readonly CheckedResumeSourceUse[] }
  | undefined {
  owner.assertActive();

  return originalNativeSource(owner)?.view;
}

/** @internal Admit an exact registered resume declaration before its genuine source constructors. */
export function admitResumeComponentSourceUses(
  owner: Owner,
  record: ComponentResumeRecord,
  descriptor: ComponentResumeDescriptor,
): void {
  const entry = descriptor.definition ? definitions.get(descriptor.definition) : undefined;

  if (
    !entry ||
    record.owner !== owner.identity ||
    record.componentId !== entry.options.id ||
    descriptor.componentId !== record.componentId ||
    descriptor.sourceUses !== entry.sourceUses ||
    descriptor.resume !== entry.options.resume ||
    descriptor.prepare !== entry.options.prepareResume ||
    descriptor.prepareStructure !== entry.options.prepareResumeStructure ||
    descriptor.prepareStructuralSite !== entry.options.prepareStructuralSite
  )
    throw new RenderFault(
      "resume-source",
      "A resume Owner has no exact original registered source definition",
    );

  bindActualComponentDefinition(owner, entry);
  admittedStructuralRecords.set(owner, record);
}

function compatibleIdentitySlot(
  state: CompatibleRuntimeState,
  definition: Function,
): CompatibleIdentitySlot {
  let slot = state.identities.get(definition);

  if (!slot) {
    slot = {};
    state.identities.set(definition, slot);
  }

  return slot;
}

function rememberCompatibleIdentity(
  state: CompatibleRuntimeState,
  definition: Function,
  preservation: string,
): void {
  compatibleIdentitySlot(state, definition).value = preservation;
}

function readCompatibleIdentity(
  state: CompatibleRuntimeState | undefined,
  definition: Function,
): string | undefined {
  return state?.identities.get(definition)?.value;
}

function functionDevelopmentOriginSlot(callable: Function): FunctionDevelopmentOriginSlot {
  let slot = functionDevelopmentOrigins.get(callable);

  if (!slot) {
    slot = {};
    functionDevelopmentOrigins.set(callable, slot);
  }

  return slot;
}

/** @internal Read provenance captured for one actual compiled callback identity. */
export function readDevelopmentFunctionOrigin(
  actualCallable: Function,
): DevelopmentOriginBinding | undefined {
  return functionDevelopmentOrigins.get(actualCallable)?.value;
}

/** @internal Read the exact registered Definition retained by one callable identity. */
export function readDevelopmentFunctionDefinition(actualCallable: Function): object | undefined {
  return functionDevelopmentOrigins.get(actualCallable)?.definition;
}

function isFunctionCreationSiteId(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 64) return false;

  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);

    if (!(code >= 48 && code <= 57) && !(code >= 97 && code <= 102)) return false;
  }

  return true;
}

function readFunctionCreationManifest(
  options: ComponentOptions,
): readonly string[] | null | undefined {
  try {
    const compatibleDescriptor = Object.getOwnPropertyDescriptor(options, "compatible");

    if (!compatibleDescriptor || !("value" in compatibleDescriptor)) return undefined;

    const compatible = compatibleDescriptor.value;

    if (typeof compatible !== "object" || compatible === null) return undefined;

    const manifestDescriptor = Object.getOwnPropertyDescriptor(
      compatible,
      "__hesperiaFunctionCreations",
    );

    if (!manifestDescriptor) return undefined;
    if (!("value" in manifestDescriptor) || !Array.isArray(manifestDescriptor.value)) return null;

    const sourceIds = manifestDescriptor.value as unknown[];
    const lengthDescriptor = Object.getOwnPropertyDescriptor(sourceIds, "length");

    if (
      !lengthDescriptor ||
      !("value" in lengthDescriptor) ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0
    )
      return null;

    const ids: string[] = [];
    const seen = new Set<string>();

    for (let index = 0; index < lengthDescriptor.value; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(sourceIds, String(index));

      if (
        !descriptor ||
        !("value" in descriptor) ||
        !isFunctionCreationSiteId(descriptor.value) ||
        seen.has(descriptor.value)
      )
        return null;

      seen.add(descriptor.value);
      ids.push(descriptor.value);
    }

    return Object.freeze(ids);
  } catch {
    return null;
  }
}

function hasFunctionCreationSite(definition: Definition, siteId: string): boolean {
  const manifest = functionCreationManifests.get(definition);

  if (!manifest) return false;

  for (let index = 0; index < manifest.length; index++) if (manifest[index] === siteId) return true;

  return false;
}

function recordFunctionCreationObservationDebt(
  owner: Owner<RuntimeServices>,
  actual: object,
  cause: unknown,
): void {
  const retention = developmentOwnerRetentionFor(owner);

  if (!retention) return;

  try {
    recordDevelopmentObservationDebt(undefined, retention.root, undefined, actual, cause);
  } catch {
    // Preserve the actual function creation when private observation is unavailable.
  }
}

/** @internal Compiler-only witness for one qualified function creation in its exact scope. */
export function captureDevelopmentCallable<Callable extends Function>(
  owner: Owner<RuntimeServices>,
  actualCallable: Callable,
  siteId: string,
): Callable {
  const context = readCurrentDevelopmentOwnerFunctionCreationContext(owner);
  const definition = context?.definition as Definition | undefined;

  if (
    !context ||
    !definition ||
    definitions.get(definition.declaration) !== definition ||
    !context.origin ||
    !isFunctionCreationSiteId(siteId) ||
    !hasFunctionCreationSite(definition, siteId)
  ) {
    recordFunctionCreationObservationDebt(
      owner,
      actualCallable,
      new TypeError(
        "Compiler function-creation witness lacks its exact registered Definition site",
      ),
    );

    return actualCallable;
  }

  const current = functionDevelopmentOrigins.get(actualCallable);

  if (current) {
    if (current.value === context.origin && current.definition === definition)
      return actualCallable;

    recordFunctionCreationObservationDebt(
      owner,
      actualCallable,
      new TypeError("A registered callable identity cannot change its original source Definition"),
    );

    return actualCallable;
  }

  functionDevelopmentOrigins.set(actualCallable, { value: context.origin, definition });

  return actualCallable;
}

/** @internal Invoke one actual callable under the origin retained for that identity. */
export function invokeDevelopmentOwnerFunction<Result>(
  owner: Owner<RuntimeServices>,
  actualCallable: Function,
  actualReceiver: unknown,
  actualArguments: readonly unknown[],
): Result {
  const origin = readDevelopmentFunctionOrigin(actualCallable);
  const definition = readDevelopmentFunctionDefinition(actualCallable);

  return invokeDevelopmentOwnerCallbackWithOrigin(
    owner,
    definition,
    origin,
    actualCallable,
    actualReceiver,
    actualArguments,
  ) as Result;
}

/** Read preservation identity only from a registered compiled declaration. */
export function componentPreservationFor(
  definition: RuntimeComponent<unknown, unknown>,
): string | undefined {
  return definitions.get(definition)?.options.compatible?.preservation;
}

/**
 * @internal Read one compiler-registered plain Page input without reading component props.
 * @param definition The actual registered compiled document declaration.
 * @param name A reserved Page input whose compiled schema must be plain.
 * @returns Whether that exact declaration has the own plain input schema.
 */
export function hasFrameworkPageInput(
  definition: Function,
  name: "params" | "queryParams" | "routeData",
): boolean {
  const entry = definitions.get(definition);

  if (!entry || entry.kind !== "document") return false;

  const propsDescriptor = Object.getOwnPropertyDescriptor(entry.options, "props");
  const props = propsDescriptor && "value" in propsDescriptor ? propsDescriptor.value : undefined;

  if (typeof props !== "object" || props === null) return false;

  const inputDescriptor = Object.getOwnPropertyDescriptor(props, name);
  const input = inputDescriptor && "value" in inputDescriptor ? inputDescriptor.value : undefined;

  if (typeof input !== "object" || input === null) return false;

  const kindDescriptor = Object.getOwnPropertyDescriptor(input, "kind");

  return Boolean(kindDescriptor && "value" in kindDescriptor && kindDescriptor.value === "plain");
}

function isCompatibleCapture(value: unknown): value is CompatibleCapture {
  if (typeof value !== "object" || value === null) return false;

  const read = Object.getOwnPropertyDescriptor(value, "read");
  const write = Object.getOwnPropertyDescriptor(value, "write");

  return Boolean(
    read &&
    "value" in read &&
    typeof read.value === "function" &&
    (!write || ("value" in write && typeof write.value === "function")),
  );
}

function ownCompatibleEntries<T>(
  value: object,
  label: string,
  accepts: (entry: unknown) => boolean,
): Map<string, T> {
  const entries = new Map<string, T>();

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (
      typeof key !== "string" ||
      !descriptor ||
      !("value" in descriptor) ||
      !accepts(descriptor.value)
    )
      throw new RenderFault("compatible-definition", "Invalid " + label + " entry " + String(key));

    entries.set(key, descriptor.value as T);
  }

  return entries;
}

function requireCompatibleKeys<T>(
  recorded: ReadonlyMap<string, unknown>,
  replacement: ReadonlyMap<string, T>,
  label: string,
): void {
  if (
    recorded.size !== replacement.size ||
    [...recorded.keys()].some((key) => !replacement.has(key))
  )
    throw new RenderFault(
      "compatible-slots",
      "The live " + label + " slots do not match the candidate",
    );
}

/** Retain the actual fresh body's lexical bindings for later inert rebinding. */
export function recordCompatibleEnvironment(
  owner: Owner<RuntimeServices>,
  environment: CompatibleEnvironment,
): void {
  const state = owner.context.compatible;
  const record = state?.owners.get(owner);

  if (!state || !record) return;

  if (record.environment)
    throw new RenderFault("compatible-environment", "A component environment was recorded twice");

  ownCompatibleEntries(environment, "lexical binding", isCompatibleCapture);

  record.environment = environment;
  state.epoch++;
}

function compatibleReader(
  owner: Owner<RuntimeServices>,
  slot: string,
  initialRead: () => unknown,
  kind: "reads" | "handlers",
): () => unknown {
  const record = owner.context.compatible?.owners.get(owner);

  if (!record) return initialRead;

  if (record[kind].has(slot))
    throw new RenderFault("compatible-slot", "Duplicate compatible " + kind + " slot " + slot);

  const cell: CompatibleReadSlot = { kind, current: initialRead, refreshers: new Set() };

  record[kind].set(slot, cell);
  owner.context.compatible!.epoch++;

  return () => {
    if (kind === "reads") owner.context.scheduler.observeCompatibleRead(cell.refreshers);

    return invokeDevelopmentOwnerFunction(owner, cell.current, cell, []);
  };
}

/** Record a forwarding reader while retaining its ordinary scheduler work. */
export function compatibleRead<T>(
  owner: Owner<RuntimeServices>,
  slot: string,
  initialRead: () => T,
): () => T {
  return compatibleReader(owner, slot, initialRead, "reads") as () => T;
}

/** Record callback authority without replacing the native listener or options. */
export function compatibleHandler(
  owner: Owner<RuntimeServices>,
  slot: string,
  initialRead: () => unknown,
): Dynamic<unknown> {
  return dynamic(compatibleReader(owner, slot, initialRead, "handlers"));
}

/** Record the actual ordinary effect registration and its cleanup. */
export function compatibleEffect(owner: Owner<RuntimeServices>, slot: string, run: Effect): void {
  const record = owner.context.compatible?.owners.get(owner);

  if (record?.effects.has(slot))
    throw new RenderFault("compatible-effect", "Duplicate compatible effect " + slot);

  const effect = owner.context.scheduler.effect(owner, run);

  if (record && effect) {
    record.effects.set(slot, effect);
    owner.context.compatible!.epoch++;
  }
}

/** Bind one private update bridge to the actual browser root before component execution. */
export function createCompatibleRootBridge<Runtime extends object>(
  root: Owner<RuntimeServices>,
  revision: string,
  runtime: Readonly<Runtime>,
  styles?: InternalStyleRuntime,
): RootBridge<CompatibleCapabilities<Runtime>, UpdateDefinitions> {
  root.assertActive();

  if (root.parent || root.context.compatible)
    throw new RenderFault(
      "compatible-root",
      "A compatible bridge requires one unbound runtime root",
    );

  const state: CompatibleRuntimeState = {
    owners: new Map(),
    identities: new WeakMap(),
    imports: new Map(),
    definitions: new Map(),
    epoch: 0,
  };
  const imports = new Proxy(Object.create(null) as Record<string, CompatibleCapture>, {
    get(_target, origin: string | symbol) {
      if (typeof origin !== "string") return undefined;

      let binding = state.imports.get(origin);

      if (!binding) {
        binding = {};
        state.imports.set(origin, binding);
      }

      const registered = binding;

      return Object.freeze({
        read() {
          root.assertReadable();
          const capture = registered.capture;

          if (!capture)
            throw new RenderFault(
              "compatible-import",
              "The original module has not registered import " + origin,
            );

          return capture.read();
        },
      });
    },
  });
  const runtimeDescriptors = Object.getOwnPropertyDescriptors(runtime);

  for (const descriptor of Object.values(runtimeDescriptors)) {
    if (!("value" in descriptor))
      throw new RenderFault(
        "compatible-capabilities",
        "Runtime capabilities require ordinary module exports",
      );
  }

  const capabilities: CompatibleCapabilities<Runtime> = Object.freeze({
    runtime,
    imports: Object.freeze(imports),
    ...(styles ? { styles } : {}),
  });
  const staged = new Map<CodeLease, StagedCompatibleCode<CompatibleCapabilities<Runtime>>>();
  const deliveredFaults = new Map<unknown, number>();
  let invalidation = new AbortController();
  let base: Base<CompatibleCapabilities<Runtime>> = {
    revision,
    generation: root.generation,
    token: {},
    capabilities,
    invalidationSignal: invalidation.signal,
  };
  let activationBarrier = Promise.resolve();

  root.context.compatible = state;

  root.onRelease(() => {
    state.owners.clear();
    state.imports.clear();
    state.definitions = new Map();

    if (root.context.compatible === state) root.context.compatible = undefined;
  });

  root.signal.addEventListener(
    "abort",
    () => {
      invalidation.abort(root.signal.reason);

      for (const record of staged.values()) {
        record.unlink();

        if (!record.activated) record.finishActivation();

        for (const originStage of record.ownerOriginStages)
          rollbackOwnerDevelopmentOrigin(originStage.stage);
      }

      staged.clear();
    },
    { once: true },
  );

  const isCurrent = (expected: Base<CompatibleCapabilities<Runtime>>): boolean =>
    !root.signal.aborted && expected === base && !expected.invalidationSignal.aborted;

  return {
    readBase: () => (root.signal.aborted ? undefined : base),
    isCurrent,

    async stageCode(expected, candidate, plan, module, signal, remount) {
      await activationBarrier;

      if (!isCurrent(expected) || signal.aborted)
        throw (
          signal.reason ??
          new RenderFault("compatible-base", "The candidate base is no longer active")
        );

      const candidateDeclarations = ownCompatibleEntries<Component<unknown>>(
        module.components,
        "component",
        (value) => typeof value === "function" && definitions.get(value)?.kind === "document",
      );
      const nextDefinitions = new Map(state.definitions);
      const nextImports = new Map(state.imports);
      const declarations: Definition[] = [];

      if (remount) {
        if (
          remount.baseRevision !== expected.revision ||
          remount.candidateRevision !== candidate.facts.revision
        )
          throw new RenderFault(
            "compatible-remount",
            "Retirement requires the classified graph pair",
          );

        for (const affected of remount.affected)
          for (const preservation of affected.baseComponents) nextDefinitions.delete(preservation);

        for (const origin of remount.retiredImportOrigins) nextImports.delete(origin);
      }

      for (const preservation of plan.retainedComponents) {
        const declaration = candidateDeclarations.get(preservation);
        const entry = declaration && definitions.get(declaration);

        if (
          !entry ||
          entry.kind !== "document" ||
          entry.options.compatible?.preservation !== preservation
        )
          throw new RenderFault(
            "compatible-component",
            "Missing qualified candidate component " + preservation,
          );

        nextDefinitions.set(preservation, entry);
        declarations.push(entry);
      }

      const readers: { readonly slot: CompatibleReadSlot; readonly next: () => unknown }[] = [];
      const effects: StagedEffectReplacement[] = [];
      const pendingOwnerOrigins: {
        readonly owner: Owner<RuntimeServices>;
        readonly origin: DevelopmentOriginBinding;
      }[] = [];
      const rebind = new Set(plan.rebindComponents);
      const exactlyUnchanged = new Set(plan.exactlyUnchangedComponents);
      const refreshed = new Set(plan.refreshedEffects.map((effect) => effect.component));

      for (const [owner, record] of state.owners) {
        if (!plan.retainedComponents.includes(record.preservation)) continue;

        if (
          owner.executingBody &&
          !owner.signal.aborted &&
          exactlyUnchanged.has(record.preservation) &&
          !rebind.has(record.preservation) &&
          !refreshed.has(record.preservation)
        )
          continue;

        if (owner.signal.aborted || owner.executingBody || !record.environment)
          throw new RenderFault(
            "compatible-owner",
            "A component environment is not ready for rebinding",
          );

        const entry = nextDefinitions.get(record.preservation)!;
        const entryOrigin = definitionDevelopmentOrigins.get(entry.declaration);
        const compatible = entry.options.compatible!;
        const managedOwner = developmentOwnerRetentionFor(owner) !== undefined;

        if (managedOwner && !entryOrigin)
          throw new RenderFault(
            "compatible-origin",
            "Managed candidate component has no authenticated factory origin",
          );

        const callbacks = managedOwner
          ? (invokeDevelopmentOwnerRebind(
              owner,
              candidate,
              entry,
              entryOrigin!,
              compatible.rebind,
              compatible,
              [record.environment],
            ) as CompatibleBindings)
          : compatible.rebind(record.environment);
        const reads = ownCompatibleEntries<() => unknown>(
          callbacks.reads,
          "read",
          (value) => typeof value === "function",
        );
        const handlers = ownCompatibleEntries<() => unknown>(
          callbacks.handlers,
          "handler",
          (value) => typeof value === "function",
        );
        const replacementEffects = ownCompatibleEntries<Effect>(
          callbacks.effects,
          "effect",
          (value) => typeof value === "function",
        );

        requireCompatibleKeys(record.reads, reads, "read");
        requireCompatibleKeys(record.handlers, handlers, "handler");
        requireCompatibleKeys(record.effects, replacementEffects, "effect");

        for (const slot of plan.preservedStateSlots) {
          if (slot.component !== record.preservation) continue;

          const descriptor = Object.getOwnPropertyDescriptor(record.environment, slot.slot);

          if (!descriptor || !("value" in descriptor) || !isCompatibleCapture(descriptor.value))
            throw new RenderFault("compatible-state", "Missing actual state binding " + slot.slot);
        }

        if (rebind.has(record.preservation)) {
          for (const [slot, cell] of record.reads) {
            const next = reads.get(slot)!;

            readers.push({ slot: cell, next });

            if (managedOwner && next !== cell.current) {
              const source = functionDevelopmentOrigins.get(next);

              if (!source || source.value !== entryOrigin || source.definition !== entry)
                throw new RenderFault(
                  "compatible-origin",
                  "Candidate reader lacks its compiler-qualified function-creation witness",
                );
            }
          }

          for (const [slot, cell] of record.handlers) {
            const next = handlers.get(slot)!;

            readers.push({ slot: cell, next });

            if (managedOwner && next !== cell.current) {
              const source = functionDevelopmentOrigins.get(next);

              if (!source || source.value !== entryOrigin || source.definition !== entry)
                throw new RenderFault(
                  "compatible-origin",
                  "Candidate handler reader lacks its compiler-qualified function-creation witness",
                );
            }
          }
        }

        for (const effect of plan.refreshedEffects) {
          if (effect.component !== record.preservation) continue;

          const registered = record.effects.get(effect.effect);
          const replacement = replacementEffects.get(effect.effect);

          if (!registered || !replacement)
            throw new RenderFault(
              "compatible-effect",
              "Missing actual effect registration " + effect.effect,
            );

          if (managedOwner) {
            const source = functionDevelopmentOrigins.get(replacement);

            if (!source || source.value !== entryOrigin || source.definition !== entry)
              throw new RenderFault(
                "compatible-origin",
                "Candidate effect lacks its compiler-qualified function-creation witness",
              );
          }

          effects.push({
            owner,
            origin: entryOrigin,
            replacement: registered.prepare(replacement, entryOrigin),
          });
        }

        if (rebind.has(record.preservation) || refreshed.has(record.preservation)) {
          if (developmentOwnerRetentionFor(owner)) {
            if (!entryOrigin)
              throw new RenderFault(
                "compatible-origin",
                "Managed candidate component has no authenticated factory origin",
              );

            pendingOwnerOrigins.push({ owner, origin: entryOrigin });
          }
        }
      }

      if (!isCurrent(expected) || signal.aborted)
        throw (
          signal.reason ??
          new RenderFault("compatible-base", "The candidate base changed while binding")
        );

      const lease: CodeLease = {
        baseToken: expected.token,
        baseRevision: expected.revision,
        candidateRevision: candidate.facts.revision,
        rootGeneration: root.generation,
      };
      const nextInvalidation = new AbortController();
      const nextBase: Base<CompatibleCapabilities<Runtime>> = {
        revision: candidate.facts.revision,
        generation: root.generation,
        token: {},
        capabilities,
        invalidationSignal: nextInvalidation.signal,
      };
      let finishActivation!: () => void;
      const barrier = new Promise<void>((resolve) => {
        finishActivation = resolve;
      });
      const onAbort = (): void => {
        const record = staged.get(lease);

        if (!record?.published) {
          if (record)
            for (const originStage of record.ownerOriginStages)
              rollbackOwnerDevelopmentOrigin(originStage.stage);

          staged.delete(lease);
        }
      };

      signal.addEventListener("abort", onAbort, { once: true });

      const ownerOriginStages: StagedOwnerDevelopmentOrigin[] = [];

      try {
        for (const pending of pendingOwnerOrigins) {
          const stage = stageOwnerDevelopmentOrigin(pending.owner, candidate, pending.origin);

          if (!stage)
            throw new RenderFault(
              "compatible-origin",
              "Managed candidate Owner lost its registered source receiver",
            );

          ownerOriginStages.push({ owner: pending.owner, origin: pending.origin, stage });
        }
      } catch (error) {
        signal.removeEventListener("abort", onAbort);

        for (const stage of ownerOriginStages) rollbackOwnerDevelopmentOrigin(stage.stage);

        throw error;
      }

      staged.set(lease, {
        lease,
        base: expected,
        nextBase,
        oldInvalidation: invalidation,
        nextInvalidation,
        epoch: state.epoch,
        declarations,
        definitions: nextDefinitions,
        imports: nextImports,
        retiredImportOrigins: new Set(remount?.retiredImportOrigins ?? []),
        readers,
        effects,
        ownerOriginStages: Object.freeze(ownerOriginStages),
        signal,
        unlink: () => signal.removeEventListener("abort", onAbort),
        activationBarrier: barrier,
        finishActivation,
        published: false,
        activated: false,
      });

      return lease;
    },

    prepareCodeCommit(expected, candidateRevision, plan, lease) {
      const record = staged.get(lease);

      if (
        !record ||
        record.published ||
        record.signal.aborted ||
        !isCurrent(expected) ||
        record.base !== expected ||
        record.epoch !== state.epoch ||
        candidateRevision !== lease.candidateRevision ||
        plan.baseRevision !== expected.revision ||
        plan.candidateRevision !== candidateRevision ||
        record.effects.some((effect) => !effect.replacement.isCurrent())
      )
        return {
          ready: false,
          fault: new RenderFault(
            "compatible-stale",
            "The prepared component graph is no longer current",
          ),
        };

      for (const [origin, binding] of state.imports)
        if (!record.imports.has(origin) && !record.retiredImportOrigins.has(origin))
          record.imports.set(origin, binding);

      const identityValues = new Map<Function, string>();
      const identityPublications: {
        readonly slot: CompatibleIdentitySlot;
        readonly value: string;
      }[] = [];

      for (const entry of record.declarations) {
        const preservation = entry.options.compatible!.preservation;
        const previous = identityValues.get(entry.declaration);

        if (previous !== undefined && previous !== preservation)
          return {
            ready: false,
            fault: new RenderFault(
              "compatible-component",
              "Candidate declaration identity is inconsistent",
            ),
          };

        if (previous === undefined) {
          identityValues.set(entry.declaration, preservation);
          identityPublications.push({
            slot: compatibleIdentitySlot(state, entry.declaration),
            value: preservation,
          });
        }
      }

      const effectPublications: (() => void)[] = [];

      for (const effect of record.effects) {
        const managedOwner = developmentOwnerRetentionFor(effect.owner) !== undefined;
        const hasMatchingOriginStage =
          effect.origin !== undefined &&
          record.ownerOriginStages.some(
            (stage) => stage.owner === effect.owner && stage.origin === effect.origin,
          );

        if (managedOwner && (!effect.origin || !hasMatchingOriginStage))
          return {
            ready: false,
            fault: new RenderFault(
              "compatible-origin",
              "Candidate effect lacks its exact staged Owner origin",
            ),
          };

        const publish = effect.replacement.preparePublication(hasMatchingOriginStage);

        if (!publish)
          return {
            ready: false,
            fault: new RenderFault(
              "compatible-effect",
              "Candidate effect changed before its staged publication",
            ),
          };

        effectPublications.push(publish);
      }

      return {
        ready: true,
        commit() {
          if (record.published) return;

          if (
            record.signal.aborted ||
            !isCurrent(expected) ||
            record.epoch !== state.epoch ||
            record.effects.some((effect) => !effect.replacement.isCurrent())
          )
            throw new RenderFault(
              "compatible-stale",
              "The prepared component graph changed before commit",
            );

          const committed = commitOwnerDevelopmentOrigins(
            record.ownerOriginStages.map((stage) => stage.stage),
            () => {
              for (let index = 0; index < effectPublications.length; index++)
                effectPublications[index]!();

              for (let index = 0; index < record.readers.length; index++) {
                const reader = record.readers[index]!;

                reader.slot.current = reader.next;
              }

              for (let index = 0; index < identityPublications.length; index++) {
                const identity = identityPublications[index]!;

                identity.slot.value = identity.value;
              }

              state.definitions = record.definitions;
              state.imports = record.imports;
              base = record.nextBase;
              invalidation = record.nextInvalidation;
              activationBarrier = record.activationBarrier;

              record.published = true;
            },
          );

          if (!committed)
            throw new RenderFault(
              "compatible-origin",
              "The candidate Owner memberships were refused before publication",
            );
        },
      };
    },

    releaseCode(lease) {
      const record = staged.get(lease);

      if (!record || record.published) return;

      for (const originStage of record.ownerOriginStages)
        rollbackOwnerDevelopmentOrigin(originStage.stage);

      record.unlink();
      record.finishActivation();
      staged.delete(lease);
    },

    async activate(_candidate, _plan, lease, route) {
      const record = staged.get(lease);

      if (!record?.published || record.activated) return [];

      record.activated = true;
      record.unlink();
      const capture = root.context.scheduler.captureCompatibleFaults();
      const releaseEffects = root.context.scheduler.holdEffects();
      const collect = (run: () => void): void => {
        try {
          run();
        } catch (error) {
          capture.faults.push(error);
        }
      };

      try {
        collect(() =>
          record.oldInvalidation.abort(
            new RenderFault("compatible-published", "A new compatible revision was published"),
          ),
        );

        if (route) {
          try {
            if (
              route.lease.baseToken !== record.base.token ||
              route.lease.candidateRevision !== lease.candidateRevision ||
              route.lease.rootGeneration !== lease.rootGeneration
            )
              throw new RenderFault(
                "compatible-remount",
                "Route activation belongs to another publication",
              );

            capture.faults.push(...(await route.lifecycle.installRouteRemount(route.lease)));
          } catch (error) {
            capture.faults.push(error);
          }
        }

        for (const effect of record.effects) collect(() => effect.replacement.activate());

        const refreshers = new Set(
          record.readers.flatMap((reader) =>
            reader.slot.kind === "reads" ? [...reader.slot.refreshers] : [],
          ),
        );

        for (const refresh of refreshers) collect(refresh);

        collect(() => root.context.scheduler.flush());
      } finally {
        releaseEffects();
      }

      try {
        root.context.scheduler.flush();

        await root.context.scheduler.settled();
      } catch (error) {
        capture.faults.push(error);
      } finally {
        capture.release();
        staged.delete(lease);
        record.finishActivation();
      }

      for (const fault of capture.delivered)
        deliveredFaults.set(fault, (deliveredFaults.get(fault) ?? 0) + 1);

      return capture.faults;
    },

    reportFault(error) {
      const count = deliveredFaults.get(error);

      if (count) {
        if (count === 1) deliveredFaults.delete(error);
        else deliveredFaults.set(error, count - 1);

        return;
      }

      reportFault(root, error);
    },
  };
}

const dynamicValue = Symbol("hesperia.dynamic");
const componentValueAccessors = new WeakSet<Function>();
// An async route host and its nested Page can retain readers over one shared result Map.
const routeDataRevisions = new WeakMap<Map<string, unknown>, WritableSignal<number>>();
const mappedProps = new WeakMap<object, MappedPropsOrigin>();

function routeDataRevisionFor(value: Map<string, unknown>): WritableSignal<number> {
  let revision = routeDataRevisions.get(value);

  if (!revision) {
    revision = signal(0);
    routeDataRevisions.set(value, revision);
  }

  return revision;
}

const ownerMappings = new WeakMap<Owner<RuntimeServices>, Set<ComponentMapping>>();
const nextMappingIds = new WeakMap<RuntimeServices, number>();

/** @internal Actual native mapped State issued by the original component mapper. */
export interface MappedInputTransferSource {
  readonly owner: Owner<RuntimeServices>;
  readonly ownerId: string;
  readonly mappingId: string;
  readonly componentId: string | undefined;
  readonly slotName: string;
  readonly source: WritableSignal<unknown>;
  readonly construction: ReturnType<typeof captureReactiveConstruction<unknown>>;
}
const mappedInputTransferSources = new WeakMap<object, MappedInputTransferSource>();

/** @internal Resolve only a native source registered by the actual mapped slot constructor. */
export function readMappedInputTransferSource(
  readable: unknown,
): MappedInputTransferSource | undefined {
  if ((typeof readable !== "object" || readable === null) && typeof readable !== "function") return;

  const receipt = mappedInputTransferSources.get(readable);

  if (receipt?.source !== readable) return;

  receipt.owner.assertActive();

  return receipt;
}

export interface MappedSlotTransfer {
  readonly name: string;
  readonly schema: PropSchema;
  readonly value: unknown;
}

export interface MappedPropsTransfer {
  readonly type: "container" | "slot";
  readonly slots: readonly MappedSlotTransfer[];
}

interface ComponentMapping {
  readonly id: string;
  readonly owner: Owner<RuntimeServices>;
  readonly componentId: string | undefined;
  readonly props: Record<string, unknown>;
  readonly slots: ReadonlyMap<string, PropSlot>;
}

/** @internal Provenance is registered by the mapper, never inferred from a captured value. */
export interface MappedPropsOrigin {
  readonly mapping: ComponentMapping;
  readonly projection: "container" | "slot" | "route-data-reader";
  readonly slotName?: string;
  readonly routeNodeId?: string;
}
/** @internal Read the current Map behind one exact mapped routeData accessor object. */
export function currentMappedRouteDataMap(
  value: unknown,
): ReadonlyMap<string, unknown> | undefined {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return;

  const origin = mappedProps.get(value as object);

  if (origin?.projection !== "slot" || origin.slotName !== "routeData") return;

  const current = origin.mapping.slots.get("routeData")?.current;

  return current instanceof Map ? current : undefined;
}

/** @internal One complete response-qualified input mapping. */
export interface RouteMappedInputsRecordV1 {
  readonly id: string;
  readonly responseIdentity: string;
  readonly componentId: string;
  readonly ownerId: string;
  readonly transfer: {
    readonly type: "container";
    readonly slots: readonly (MappedSlotTransfer & { readonly present: boolean })[];
  };
}

/** @internal Schema and presence are read before the shared graph's values are hydrated. */
export interface RouteMappedInputsAllocation {
  readonly id: string;
  readonly responseIdentity: string;
  readonly componentId: string;
  readonly ownerId: string;
  /** Progressive terminal authority that gates this still-unadopted mapping. */
  readonly waitingBoundaryOwnerId?: string;
  readonly slots: readonly {
    readonly name: string;
    readonly schema: PropSchema;
    readonly present: boolean;
    readonly defined: boolean;
  }[];
}

/** @internal Opaque handle issued only for one newly allocated route mapping. */
export type RouteMappedInputsCandidateAllocationV1 = object;

/** @internal Opaque context-issued handle for one exact mapping attachment transition. */
export type RouteMappedInputsAttachmentV1 = object;

/** @internal One canonical mapping per input record for the whole adoption transaction. */
export interface RouteMappedInputsRestoreContext {
  readonly responseIdentity: string;
  /** Build a private view retaining the published accessor and native source identities. */
  prepareCandidate(owners?: ReadonlyMap<string, Owner>): RouteMappedInputsCandidateV1;
  /** Resolve an exact mapped native State without reading it. */
  resolveTransferSource(
    mappingId: string,
    componentId: string,
    ownerId: string,
    slotName: string,
  ): MappedInputTransferSource;
  allocate(
    record: RouteMappedInputsAllocation,
    waitingBoundaryOwner?: Owner,
  ): RouteMappedInputsCandidateAllocationV1;
  hydrate(record: RouteMappedInputsRecordV1): void;
  attach(mappingId: string): RouteMappedInputsAttachmentV1 | undefined;
  /** Release only the exact attachment transition represented by this context-issued handle. */
  rollbackAttachment(attachment: RouteMappedInputsAttachmentV1): void;
  /** Retire only a context-issued allocation while its exact Owner is still uncommitted. */
  retireCandidate(allocation: RouteMappedInputsCandidateAllocationV1): void;
  retireBoundaryMappings(boundaryOwner: Owner): readonly string[];
  /** Retire only exact unattached mappings after their real waiting Owner was revoked by an ancestor. */
  retireRevokedBoundaryMappings(boundaryOwner: Owner): readonly string[];
  /**
   * Mark only the exact revoked content's pending transfers obsolete while retaining hydrated
   * slots for later generations under the same actual boundary.
   */
  obsoleteRevokedPendingTransfers(boundaryOwner: Owner, contentOwner: Owner): readonly string[];
  assertComplete(): void;
  finalize(): void;
  project(mappingId: string, componentId: string, ownerId: string, slotName?: string): unknown;
  /**
   * Resolve one stable per-key reader before hydration. Its route key is checked against the actual Map
   * during hydration.
   */
  routeDataReader(
    mappingId: string,
    componentId: string,
    ownerId: string,
    routeNodeId: string,
  ): () => unknown;
  /** Read retained slots for a later generation under the exact async host; bindings attach to that generation. */
  readPreparedInputs(
    owner: Owner,
    definition: Component<unknown>,
    mappingId: string,
    generationOwner: Owner,
    boundaryOwner: Owner,
  ): PreparedComponent;
  /** Prepare constructors from the actual current occurrence and prospective slot data. */
  prepareResumeSources(
    owner: Owner,
    definition: Component<unknown>,
    mappingId: string,
    record: ComponentResumeRecord,
    descriptor: ComponentResumeDescriptor,
    observationCohort: PassiveQueryObservationCohort | undefined,
  ): void;
  validate(owner: Owner, definition: Component<unknown>, mappingId: string): void;
  instance(
    owner: Owner,
    definition: Component<unknown>,
    output: Rendered,
    mappingId: string,
    allowUnattached?: boolean,
  ): ComponentInstance;
}

/** @internal One pending mapping root and its actual native State participants. */
export interface RouteMappedInputsCandidateV1 {
  readonly view: RouteMappedInputsRestoreContext;
  readonly mappedStateWrites: readonly {
    readonly target: WritableSignal<unknown>;
    readonly construction: ReturnType<typeof captureReactiveConstruction<unknown>>;
    readonly value: unknown;
  }[];
  recheck(): void;
  publish(): void;
  activate(): void;
  discard(): void;
}

/** @internal Retrieve only a mapper-registered projection. */
export function recordedMappedPropsOrigin(value: unknown): MappedPropsOrigin | undefined {
  return (typeof value === "object" && value !== null) || typeof value === "function"
    ? mappedProps.get(value)
    : undefined;
}

/** @internal Snapshot all slots from the actual creating component mapping. */
export function snapshotComponentInputs(
  owner: Owner<RuntimeServices>,
  responseIdentity: string,
): RouteMappedInputsRecordV1 {
  owner.assertActive();

  const mappings = ownerMappings.get(owner);

  if (mappings?.size !== 1)
    throw new RenderFault(
      "resume-props",
      "A represented component requires one actual input mapping",
    );

  const mapping = mappings.values().next().value!;

  if (!mapping.componentId)
    throw new RenderFault(
      "resume-props",
      "A route input mapping requires a compiled component identity",
    );

  if (Reflect.ownKeys(mapping.props).length !== mapping.slots.size)
    throw new RenderFault(
      "resume-props",
      "A damaged input container cannot be captured for route adoption",
    );

  for (const [name, slot] of mapping.slots) {
    const property = Object.getOwnPropertyDescriptor(mapping.props, name);

    if (!property || !("value" in property) || property.value !== slot.bodyValue)
      throw new RenderFault(
        "resume-props",
        "A damaged input slot cannot be captured for route adoption",
      );
  }

  return {
    id: mapping.id,
    responseIdentity,
    componentId: mapping.componentId,
    ownerId: owner.identity,
    transfer: {
      type: "container",
      slots: [...mapping.slots].map(([name, slot]) => ({
        name,
        schema: slot.schema,
        value: slot.current,
        present: slot.present,
      })),
    },
  };
}

/** @internal Retain one mapping and release candidate-only endpoint attachments before publication. */
export function createRouteMappedInputsRestoreContext(
  responseIdentity: string,
  owners: ReadonlyMap<string, Owner>,
): RouteMappedInputsRestoreContext {
  type RestoredMapping = {
    readonly allocation: RouteMappedInputsAllocation;
    readonly owner: Owner;
    readonly waitingBoundaryOwner?: Owner;
    readonly mapped: ReturnType<typeof mapComponentInputs>;
    readonly attachments: (() => ComponentBindingAttachmentV1 | undefined)[];
    hydrated: boolean;
    attached: boolean;
    retired: boolean;
    obsoleteTransfer: boolean;
    currentAttachment?: MappingAttachment;
    setAttached(attached: boolean): void;
  };
  type MappingAttachment = {
    readonly mapping: RestoredMapping;
    readonly releases: readonly (() => void)[];
    active: boolean;
  };
  type MappingView = {
    mappings: Map<string, RestoredMapping>;
    candidateAllocationMappings: WeakMap<object, RestoredMapping>;
    attachmentRecords: WeakMap<object, MappingAttachment>;
    finalized: boolean;
    readonly originals: ReadonlyMap<RestoredMapping, RestoredMapping>;
    readonly pendingAttachments: Set<string>;
    readonly stateWrites: RouteMappedInputsCandidateV1["mappedStateWrites"][number][];
    publication: () => void;
  };
  const initial: MappingView = {
    mappings: new Map(),
    candidateAllocationMappings: new WeakMap(),
    attachmentRecords: new WeakMap(),
    finalized: false,
    originals: new Map(),
    pendingAttachments: new Set(),
    stateWrites: [],
    publication() {},
  };
  let pendingCandidate: RouteMappedInputsCandidateV1 | undefined;
  const makeContext = (
    view: MappingView,
    viewOwners: ReadonlyMap<string, Owner>,
  ): RouteMappedInputsRestoreContext => {
    const find = (id: string, componentId: string, ownerId: string) => {
      const mapping = view.mappings.get(id);

      if (
        !mapping ||
        mapping.retired ||
        mapping.allocation.componentId !== componentId ||
        mapping.owner.identity !== ownerId
      )
        throw new RenderFault(
          "resume-props",
          "A mapped projection has no matching source occurrence",
        );

      mapping.owner.assertActive();

      return mapping;
    };
    const releaseMappingAttachment = (attachment: MappingAttachment): void => {
      if (!attachment.active) return;
      attachment.active = false;
      const { mapping } = attachment;

      if (
        view.mappings.get(mapping.allocation.id) !== mapping ||
        mapping.currentAttachment !== attachment
      )
        return;

      mapping.currentAttachment = undefined;
      mapping.attached = false;
      mapping.setAttached(false);
      const cleanupFaults: unknown[] = [];

      for (let index = attachment.releases.length - 1; index >= 0; index--) {
        try {
          attachment.releases[index]!();
        } catch (error) {
          cleanupFaults.push(error);
        }
      }

      if (cleanupFaults.length)
        throw new AggregateError(cleanupFaults, "Route mapping attachment cleanup failed");
    };
    const context: RouteMappedInputsRestoreContext = {
      responseIdentity,
      prepareCandidate(candidateOwners = viewOwners) {
        return fork(view, candidateOwners);
      },
      resolveTransferSource(mappingId, componentId, ownerId, slotName) {
        const mapping = find(mappingId, componentId, ownerId);
        const slot = mapping.mapped.slots.get(slotName);
        const receipt = slot?.source ? readMappedInputTransferSource(slot.source) : undefined;
        const origin = mappedProps.get(mapping.mapped.props);

        if (
          !receipt ||
          receipt.owner !== mapping.owner ||
          receipt.source !== slot?.source ||
          !origin ||
          origin.mapping.owner !== mapping.owner ||
          receipt.mappingId !== origin.mapping.id ||
          receipt.componentId !== componentId ||
          receipt.slotName !== slotName ||
          receipt.construction !== slot?.construction
        )
          throw new RenderFault(
            "resume-props",
            "A native mapped target has no actual source construction",
          );

        return receipt;
      },

      allocate(record, waitingBoundaryOwner) {
        if (
          view.finalized ||
          record.responseIdentity !== responseIdentity ||
          view.mappings.has(record.id)
        )
          throw new RenderFault("resume-props", "Invalid or duplicate route mapping identity");

        const owner = viewOwners.get(record.ownerId);

        if (!owner || [...view.mappings.values()].some((mapping) => mapping.owner === owner))
          throw new RenderFault(
            "resume-props",
            "A route mapping requires one recorded creating owner",
          );

        if (
          record.waitingBoundaryOwnerId !== undefined &&
          (!waitingBoundaryOwner ||
            waitingBoundaryOwner.context !== owner.context ||
            waitingBoundaryOwner.identity !== record.waitingBoundaryOwnerId ||
            !waitingBoundaryOwner.parent)
        )
          throw new RenderFault(
            "resume-props",
            "A pending mapping has no exact admitted async boundary Owner",
          );

        if (record.waitingBoundaryOwnerId === undefined && waitingBoundaryOwner !== undefined)
          throw new RenderFault(
            "resume-props",
            "An unbounded mapping cannot claim an async boundary Owner",
          );

        const schemas = new Map<string, PropSchema>();
        const values = new Map<string, unknown>();
        const defined = new Set<string>();

        for (const slot of record.slots) {
          if (
            slot.name === "key" ||
            schemas.has(slot.name) ||
            !["value", "plain", "callback", "binding"].includes(slot.schema.kind) ||
            typeof slot.schema.optional !== "boolean" ||
            typeof slot.present !== "boolean" ||
            typeof slot.defined !== "boolean" ||
            (!slot.schema.optional && !slot.present) ||
            (!slot.present && slot.defined)
          )
            throw new RenderFault("resume-props", "Invalid complete route input schema");

          schemas.set(slot.name, slot.schema);

          if (slot.present) values.set(slot.name, undefined);

          if (slot.defined) defined.add(slot.name);
        }

        const attachments: (() => ComponentBindingAttachmentV1 | undefined)[] = [];
        let attached = false;
        const assertHydrated = () => {
          if (!attached)
            throw new RenderFault(
              "resume-props",
              "A route input cannot be read before its mapping is attached",
            );
        };
        const mapped = mapComponentInputs(owner, schemas, values, record.componentId, {
          defined,
          assertHydrated,
          attachments,
        });

        view.mappings.set(record.id, {
          allocation: record,
          owner,
          ...(waitingBoundaryOwner ? { waitingBoundaryOwner } : {}),
          mapped,
          attachments,
          hydrated: false,
          attached: false,
          retired: false,
          obsoleteTransfer: false,
          setAttached(next) {
            attached = next;
          },
        });
        const candidateAllocation = Object.freeze({});

        view.candidateAllocationMappings.set(candidateAllocation, view.mappings.get(record.id)!);
        return candidateAllocation;
      },

      hydrate(record) {
        const mapping = find(record.id, record.componentId, record.ownerId);

        if (
          view.finalized ||
          mapping.retired ||
          mapping.hydrated ||
          record.responseIdentity !== responseIdentity ||
          record.transfer.type !== "container" ||
          record.transfer.slots.length !== mapping.mapped.slots.size
        )
          throw new RenderFault("resume-props", "Invalid route input hydration");

        const seen = new Set<string>();

        for (const entry of record.transfer.slots) {
          const slot = mapping.mapped.slots.get(entry.name);
          const allocation = mapping.allocation.slots.find((slot) => slot.name === entry.name);

          if (
            !slot ||
            !allocation ||
            seen.has(entry.name) ||
            entry.schema.kind !== slot.schema.kind ||
            entry.schema.optional !== slot.schema.optional ||
            entry.present !== allocation.present ||
            (entry.value !== undefined) !== allocation.defined ||
            Object.keys(entry.schema).some((key) => key !== "kind" && key !== "optional")
          )
            throw new RenderFault(
              "resume-props",
              "Route input values do not match their allocated schema",
            );

          if (
            slot.schema.kind === "callback" &&
            entry.value !== undefined &&
            typeof entry.value !== "function"
          )
            throw new RenderFault(
              "resume-props",
              "A callback recipe did not resolve to qualified behavior",
            );

          if (
            slot.schema.kind === "binding" &&
            entry.value !== undefined &&
            !bindingResumeOrigin(entry.value)
          )
            throw new RenderFault(
              "resume-props",
              "A binding recipe did not resolve to an owned binding",
            );

          seen.add(entry.name);
          slot.current = entry.value;
          slot.present = entry.present;

          if (view !== initial && view.originals.has(mapping)) {
            if (slot.source) {
              if (!slot.construction)
                throw new RenderFault(
                  "resume-props",
                  "A mapped State has no original native construction",
                );

              view.stateWrites.push({
                target: slot.source,
                construction: slot.construction,
                value: entry.value,
              });
            }
          } else slot.source?.set(entry.value);

          if (slot.schema.kind === "plain") {
            if (view !== initial && view.originals.has(mapping)) {
              const original = view.originals.get(mapping)!;
              const target = original.mapped.slots.get(entry.name)!;

              if (entry.name === "routeData") {
                if (!target.prepareRouteData)
                  throw new RenderFault(
                    "resume-props",
                    "A pending routeData slot has no private shape preparation",
                  );

                const publishShape = target.prepareRouteData(entry.value, slot.routeDataReaders);
                const prior = view.publication;

                view.publication = () => {
                  prior();
                  publishShape();
                };
                slot.routeDataHydrate = undefined;
              } else {
                const property = Object.getOwnPropertyDescriptor(original.mapped.props, entry.name);

                if (!property || !("value" in property) || !property.writable)
                  throw new RenderFault(
                    "resume-props",
                    "A pending plain mapped slot lost its writable own field",
                  );

                Object.assign(slot, { bodyValue: entry.value });
              }
            } else if (entry.name === "routeData") {
              if (!slot.routeDataHydrate)
                throw new RenderFault(
                  "resume-props",
                  "A routeData mapping has no staged accessor owner",
                );

              slot.routeDataHydrate(entry.value);
              slot.routeDataHydrate = undefined;
            } else {
              Object.assign(slot, { bodyValue: entry.value });

              Object.defineProperty(mapping.mapped.props, entry.name, {
                value: entry.value,
                enumerable: true,
                configurable: true,
                writable: true,
              });
            }
          }
        }

        mapping.hydrated = true;
      },

      attach(mappingId) {
        const mapping = view.mappings.get(mappingId);

        if (!mapping || mapping.retired || mapping.obsoleteTransfer || !mapping.hydrated)
          throw new RenderFault("resume-props", "A route mapping must hydrate before attachment");

        if (mapping.attached) return undefined;

        if (view !== initial) {
          view.pendingAttachments.add(mappingId);

          return undefined;
        }

        const releases: (() => void)[] = [];

        try {
          for (const attach of mapping.attachments) {
            const attachment = attach();

            if (attachment) releases.push(() => attachment.detach());
          }
        } catch (error) {
          const cleanupFaults: unknown[] = [];

          for (let index = releases.length - 1; index >= 0; index--) {
            try {
              releases[index]!();
            } catch (cleanupFault) {
              cleanupFaults.push(cleanupFault);
            }
          }

          mapping.attached = false;
          mapping.setAttached(false);

          if (cleanupFaults.length)
            throw new AggregateError(
              [error, ...cleanupFaults],
              "Route mapping attachment and rollback failed",
              {
                cause: error,
              },
            );

          throw error;
        }

        const handle = Object.freeze({});
        const attachment: MappingAttachment = { mapping, releases, active: true };

        view.attachmentRecords.set(handle, attachment);
        mapping.currentAttachment = attachment;
        mapping.attached = true;
        mapping.setAttached(true);
        return handle;
      },

      rollbackAttachment(handle) {
        const attachment = view.attachmentRecords.get(handle);

        if (!attachment)
          throw new RenderFault(
            "resume-props",
            "A route mapping attachment handle is not owned by this context",
          );

        releaseMappingAttachment(attachment);
      },

      retireCandidate(allocation) {
        const mapping = view.candidateAllocationMappings.get(allocation);

        if (!mapping || view.mappings.get(mapping.allocation.id) !== mapping)
          throw new RenderFault(
            "resume-props",
            "A progressive candidate mapping handle is not owned by this context",
          );

        if (mapping.retired) return;

        if (
          view.finalized ||
          viewOwners.get(mapping.owner.identity) !== mapping.owner ||
          mapping.owner.state !== "building"
        )
          throw new RenderFault(
            "resume-props",
            "A progressive candidate mapping can retire only under its exact uncommitted Owner",
          );

        if (mapping.currentAttachment) {
          try {
            releaseMappingAttachment(mapping.currentAttachment);
          } catch (error) {
            mapping.retired = true;
            throw error;
          }
        }

        mapping.retired = true;
      },

      retireBoundaryMappings(boundaryOwner) {
        if (view.finalized || boundaryOwner.context !== viewOwners.values().next().value?.context)
          throw new RenderFault(
            "resume-props",
            "A mapping retirement requires the active route runtime",
          );

        boundaryOwner.assertActive();
        const retired: string[] = [];

        for (const [id, mapping] of view.mappings) {
          if (mapping.allocation.waitingBoundaryOwnerId !== boundaryOwner.identity) continue;

          if (mapping.waitingBoundaryOwner !== boundaryOwner)
            throw new RenderFault(
              "resume-props",
              "A mapping retirement has another actual boundary authority",
            );

          if (mapping.retired || mapping.attached) continue;
          mapping.retired = true;
          retired.push(id);
        }

        return retired;
      },

      retireRevokedBoundaryMappings(boundaryOwner) {
        if (
          view.finalized ||
          viewOwners.get(boundaryOwner.identity) !== boundaryOwner ||
          boundaryOwner.context !== viewOwners.values().next().value?.context ||
          (boundaryOwner.state !== "destroyed" && boundaryOwner.state !== "cleaning")
        )
          throw new RenderFault(
            "resume-props",
            "A revoked mapping retirement needs its exact destroyed boundary Owner",
          );

        const retired: string[] = [];

        for (const [id, mapping] of view.mappings) {
          if (mapping.allocation.waitingBoundaryOwnerId !== boundaryOwner.identity) continue;

          if (mapping.waitingBoundaryOwner !== boundaryOwner)
            throw new RenderFault(
              "resume-props",
              "A revoked mapping has another actual boundary authority",
            );

          if (mapping.retired || mapping.attached) continue;
          mapping.retired = true;
          retired.push(id);
        }

        return retired;
      },

      obsoleteRevokedPendingTransfers(boundaryOwner, contentOwner) {
        const context = viewOwners.values().next().value?.context;
        const boundaryRevoked =
          boundaryOwner.state === "destroyed" || boundaryOwner.state === "cleaning";

        if (
          view.finalized ||
          !context ||
          boundaryOwner.context !== context ||
          contentOwner.context !== context ||
          viewOwners.get(boundaryOwner.identity) !== boundaryOwner ||
          viewOwners.get(contentOwner.identity) !== contentOwner ||
          contentOwner.parent !== boundaryOwner ||
          (contentOwner.state !== "destroyed" && contentOwner.state !== "cleaning")
        )
          throw new RenderFault(
            "resume-props",
            "An obsolete input transfer requires its exact revoked content Owner and boundary",
          );

        if (!boundaryRevoked) boundaryOwner.assertActive();

        const obsolete: string[] = [];

        for (const [id, mapping] of view.mappings) {
          if (mapping.allocation.waitingBoundaryOwnerId !== boundaryOwner.identity) continue;

          if (mapping.waitingBoundaryOwner !== boundaryOwner)
            throw new RenderFault(
              "resume-props",
              "A pending input snapshot has another actual boundary authority",
            );

          if (mapping.retired || mapping.attached || mapping.obsoleteTransfer) continue;

          if (viewOwners.get(mapping.owner.identity) !== mapping.owner)
            throw new RenderFault(
              "resume-props",
              "A pending input snapshot lost its original mapped Owner",
            );

          let belongsToContent = false;

          for (let current: Owner | null = mapping.owner; current; current = current.parent)
            if (current === contentOwner) {
              belongsToContent = true;
              break;
            }

          if (!belongsToContent)
            throw new RenderFault(
              "resume-props",
              "A pending input snapshot is outside its original content Owner",
            );

          mapping.obsoleteTransfer = true;
          obsolete.push(id);
        }

        return obsolete;
      },

      assertComplete() {
        if (
          [...view.mappings.values()].some(
            (mapping) =>
              !mapping.retired &&
              !mapping.obsoleteTransfer &&
              (!mapping.hydrated || !mapping.attached),
          )
        )
          throw new RenderFault(
            "resume-props",
            "Every route mapping must hydrate and attach before completion",
          );
      },

      finalize() {
        if (view.finalized) return;

        if (
          [...view.mappings.values()].some(
            (mapping) => !mapping.hydrated && !mapping.retired && !mapping.obsoleteTransfer,
          )
        )
          throw new RenderFault(
            "resume-props",
            "Every route mapping must hydrate before attachment",
          );

        for (const mapping of view.mappings.values())
          if (!mapping.retired && !mapping.obsoleteTransfer) context.attach(mapping.allocation.id);

        view.finalized = true;
      },

      project(mappingId, componentId, ownerId, slotName) {
        const mapping = find(mappingId, componentId, ownerId);

        if (slotName === undefined) return mapping.mapped.props;

        const slot = mapping.mapped.slots.get(slotName);

        if (!slot || (slot.schema.kind === "plain" && slotName !== "routeData"))
          throw new RenderFault(
            "resume-props",
            "A route slot projection requires a canonical body handle",
          );

        return slot.bodyValue;
      },

      routeDataReader(mappingId, componentId, ownerId, routeNodeId) {
        const mapping = find(mappingId, componentId, ownerId);
        const slot = mapping.mapped.slots.get("routeData");

        if (mapping.hydrated) {
          const current = slot?.current;

          if (!(current instanceof Map) || !current.has(routeNodeId))
            throw new RenderFault(
              "resume-props",
              "A routeData recipe has no completed loader result",
            );
        }

        const reader =
          slot?.schema.kind === "plain" ? slot.routeDataReader?.(routeNodeId) : undefined;

        if (!reader || !slot?.routeDataReaders)
          throw new RenderFault(
            "resume-props",
            "A routeData reader has no exact mapped slot authority",
          );

        return reader;
      },

      readPreparedInputs(owner, definition, mappingId, generationOwner, boundaryOwner) {
        const declaration = definitions.get(definition);
        const mapping = view.mappings.get(mappingId);

        if (
          !declaration?.options.id ||
          declaration.kind !== "document" ||
          !mapping ||
          mapping.retired ||
          !mapping.hydrated ||
          mapping.owner !== owner ||
          viewOwners.get(owner.identity) !== owner ||
          mapping.allocation.responseIdentity !== responseIdentity ||
          mapping.allocation.ownerId !== owner.identity ||
          mapping.allocation.componentId !== declaration.options.id ||
          viewOwners.get(boundaryOwner.identity) !== boundaryOwner ||
          generationOwner.context !== owner.context ||
          boundaryOwner.context !== owner.context ||
          generationOwner.parent !== boundaryOwner ||
          owner.parent !== boundaryOwner
        )
          throw new RenderFault(
            "resume-props",
            "A later component generation has no exact route-host input authority",
          );

        generationOwner.assertActive();
        boundaryOwner.assertActive();

        if (
          mapping.allocation.waitingBoundaryOwnerId !== undefined &&
          (mapping.allocation.waitingBoundaryOwnerId !== boundaryOwner.identity ||
            mapping.waitingBoundaryOwner !== boundaryOwner)
        )
          throw new RenderFault(
            "resume-props",
            "A deferred input snapshot belongs to another actual waiting boundary",
          );

        if (!mapping.attached && mapping.waitingBoundaryOwner !== boundaryOwner)
          throw new RenderFault(
            "resume-props",
            "An unattached input snapshot has no exact waiting boundary",
          );

        const schema = new Map<string, PropSchema>();
        const entries: (readonly [string, unknown])[] = [];

        for (const [name, slot] of mapping.mapped.slots) {
          schema.set(name, slot.schema);
          if (slot.present) entries.push(Object.freeze([name, slot.current] as const));
        }

        for (const [name, expected] of Object.entries(declaration.options.props ?? {})) {
          const actual = schema.get(name);

          if (!actual || actual.kind !== expected.kind || actual.optional !== expected.optional)
            throw new RenderFault(
              "resume-props",
              "A later component generation disagrees with its compiled input schema",
            );
        }

        for (const name of declaration.options.requiredProps ?? [])
          if (!schema.has(name) || !mapping.mapped.slots.get(name)?.present)
            throw new RenderFault(
              "resume-props",
              "A later component generation omits a compiled required input",
            );

        return { definition, entries: Object.freeze(entries), schema };
      },

      prepareResumeSources(owner, definition, mappingId, record, descriptor, observationCohort) {
        context.validate(owner, definition, mappingId);
        admitResumeComponentSourceUses(owner, record, descriptor);
        const mapping = view.mappings.get(mappingId);

        if (
          !mapping?.hydrated ||
          mapping.owner !== owner ||
          record.owner !== owner.identity ||
          record.componentId !== mapping.allocation.componentId ||
          descriptor.componentId !== record.componentId
        )
          throw new RenderFault(
            "resume-props",
            "A constructor has no exact prepared component mapping",
          );

        const schema = new Map<string, PropSchema>();
        const entries: (readonly [string, unknown])[] = [];

        for (const [name, slot] of mapping.mapped.slots) {
          schema.set(name, slot.schema);
          if (slot.present) entries.push(Object.freeze([name, slot.current] as const));
        }

        prepareResumeComponentSources(
          owner,
          record,
          descriptor,
          { definition, entries: Object.freeze(entries), schema },
          observationCohort,
        );
      },

      validate(owner, definition, mappingId) {
        const entry = definitions.get(definition);

        if (!entry?.options.id || entry.kind !== "document")
          throw new RenderFault(
            "resume-props",
            "A restored instance requires a compiled declaration",
          );

        const mapping = find(mappingId, entry.options.id, owner.identity);

        if (mapping.owner !== owner)
          throw new RenderFault(
            "resume-props",
            "A restored instance belongs to another runtime owner",
          );

        const schema = new Map(Object.entries(entry.options.props ?? {}));

        for (const [name, expected] of schema) {
          const slot = mapping.mapped.slots.get(name);

          if (
            !slot ||
            slot.schema.kind !== expected.kind ||
            slot.schema.optional !== expected.optional
          )
            throw new RenderFault(
              "resume-props",
              "Restored inputs disagree with the compiled schema",
            );
        }

        for (const name of entry.options.requiredProps ?? [])
          if (!mapping.mapped.slots.get(name)?.present)
            throw new RenderFault(
              "resume-props",
              "A restored input omits a compiled required prop",
            );
      },

      instance(owner, definition, output, mappingId, allowUnattached = false) {
        const mapping = view.mappings.get(mappingId);

        if (!mapping?.hydrated || (!allowUnattached && !mapping.attached))
          throw new RenderFault(
            "resume-props",
            "A restored instance requires its hydrated mapping attachment",
          );

        context.validate(owner, definition, mappingId);

        const entry = definitions.get(definition)!;

        bindActualComponentDefinition(owner, entry);

        const instance = {
          owner,
          definition,
          output,
          props: mapping.mapped.props,
          slots: mapping.mapped.slots,
        };

        return retainActualComponentInstance(instance);
      },
    };

    return context;
  };
  const fork = (
    base: MappingView,
    candidateOwners: ReadonlyMap<string, Owner>,
  ): RouteMappedInputsCandidateV1 => {
    if (base !== initial || pendingCandidate)
      throw new RenderFault("resume-props", "A mapping candidate is already pending");

    const originals = new Map<RestoredMapping, RestoredMapping>();
    const baselines = new Map<
      RestoredMapping,
      {
        readonly hydrated: boolean;
        readonly retired: boolean;
        readonly obsoleteTransfer: boolean;
        readonly currentAttachment: MappingAttachment | undefined;
      }
    >();
    const nextMappings = new Map<string, RestoredMapping>();

    for (const [id, original] of base.mappings) {
      const slots = new Map(
        [...original.mapped.slots].map(([name, slot]) => {
          const copy = { ...slot };

          if (slot.routeDataReaders && slot.createRouteDataReader) {
            const readers = new Map(slot.routeDataReaders);
            const create = slot.createRouteDataReader;

            copy.routeDataReaders = readers;
            copy.routeDataReader = (routeNodeId) => {
              const previous = readers.get(routeNodeId);

              if (previous) return previous;

              const read = create(routeNodeId);

              readers.set(routeNodeId, read);

              return read;
            };
          }

          return [name, copy] as const;
        }),
      );
      const mapping: RestoredMapping = {
        ...original,
        mapped: { props: original.mapped.props, slots },
      };

      originals.set(mapping, original);
      baselines.set(mapping, {
        hydrated: original.hydrated,
        retired: original.retired,
        obsoleteTransfer: original.obsoleteTransfer,
        currentAttachment: original.currentAttachment,
      });
      nextMappings.set(id, mapping);
    }

    const view: MappingView = {
      mappings: nextMappings,
      candidateAllocationMappings: new WeakMap(),
      attachmentRecords: base.attachmentRecords,
      finalized: base.finalized,
      originals,
      pendingAttachments: new Set(),
      stateWrites: [],
      publication() {},
    };
    const context = makeContext(view, candidateOwners);
    const baseRoot = base.mappings;
    let published = false;
    let resolved = false;
    let publishFields: () => void = () => {};
    const candidate: RouteMappedInputsCandidateV1 = {
      view: context,
      mappedStateWrites: view.stateWrites,
      recheck() {
        if (resolved || pendingCandidate !== candidate || initial.mappings !== baseRoot)
          throw new RenderFault("resume-props", "A mapping candidate lost its pending root");

        let fields: () => void = view.publication;
        const publicationRoot = new Map(view.mappings);

        for (const [id, mapping] of view.mappings) {
          const original = originals.get(mapping);

          if (!original) {
            if (!mapping.retired && !mapping.obsoleteTransfer) mapping.owner.assertActive();

            continue;
          }

          const baseline = baselines.get(mapping)!;

          if (
            initial.mappings.get(id) !== original ||
            original.hydrated !== baseline.hydrated ||
            original.retired !== baseline.retired ||
            original.obsoleteTransfer !== baseline.obsoleteTransfer ||
            original.currentAttachment !== baseline.currentAttachment
          )
            throw new RenderFault(
              "resume-props",
              "A published mapping changed while its candidate was pending",
            );

          publicationRoot.set(id, original);
          const hydratedNow = !baseline.hydrated && mapping.hydrated;
          const metadataChanged =
            mapping.retired !== baseline.retired ||
            mapping.obsoleteTransfer !== baseline.obsoleteTransfer;
          const aliasesChanged = [...mapping.mapped.slots].some(([name, slot]) => {
            const readers = original.mapped.slots.get(name)?.routeDataReaders;

            return slot.routeDataReaders?.size !== readers?.size;
          });

          if (!hydratedNow && !metadataChanged && !aliasesChanged) continue;
          if (!mapping.retired && !mapping.obsoleteTransfer) mapping.owner.assertActive();

          for (const [name, slot] of mapping.mapped.slots) {
            const target = original.mapped.slots.get(name)!;
            const current = hydratedNow ? slot.current : target.current;
            const present = hydratedNow ? slot.present : target.present;
            const bodyValue = hydratedNow ? slot.bodyValue : target.bodyValue;
            const routeDataHydrate = slot.routeDataHydrate;
            const routeDataReaders = slot.routeDataReaders;
            const routeDataReader = slot.routeDataReader;
            const prior = fields;

            if (hydratedNow && slot.schema.kind === "plain" && name !== "routeData") {
              const property = Object.getOwnPropertyDescriptor(original.mapped.props, name);

              if (!property || !("value" in property) || !property.writable)
                throw new RenderFault(
                  "resume-props",
                  "A pending plain field lost its writable own data slot",
                );

              fields = () => {
                prior();
                target.current = current;
                target.present = present;
                target.bodyValue = bodyValue;
                original.mapped.props[name] = bodyValue;
              };
            } else {
              fields = () => {
                prior();
                target.current = current;
                target.present = present;
                target.routeDataHydrate = routeDataHydrate;
                target.routeDataReaders = routeDataReaders;
                target.routeDataReader = routeDataReader;
              };
            }
          }

          const hydrated = mapping.hydrated;
          const retired = mapping.retired;
          const obsoleteTransfer = mapping.obsoleteTransfer;
          const prior = fields;

          fields = () => {
            prior();
            original.hydrated = hydrated;
            original.retired = retired;
            original.obsoleteTransfer = obsoleteTransfer;
          };
        }

        const publishData = fields;
        const allocations = view.candidateAllocationMappings;
        const finalized = view.finalized;

        publishFields = () => {
          publishData();
          initial.mappings = publicationRoot;
          initial.candidateAllocationMappings = allocations;
          initial.finalized = finalized;
          view.mappings = publicationRoot;
        };
      },
      publish() {
        publishFields();
        published = true;
        resolved = true;
        pendingCandidate = undefined;
      },
      activate() {
        if (!published)
          throw new RenderFault(
            "resume-props",
            "A mapping candidate must publish before attachment",
          );

        for (const id of view.pendingAttachments) publishedContext.attach(id);
      },
      discard() {
        if (resolved) return;
        resolved = true;
        pendingCandidate = undefined;
      },
    };

    pendingCandidate = candidate;

    return candidate;
  };
  const publishedContext = makeContext(initial, owners);

  return publishedContext;
}

/** @internal Install the canonical mapping; the authored component body is never invoked. */
export function restoreComponentInstance(
  owner: Owner,
  definition: Component<unknown>,
  output: Rendered,
  context: RouteMappedInputsRestoreContext,
  mappedInputsId: string,
  allowUnattached = false,
): ComponentInstance {
  return context.instance(owner, definition, output, mappedInputsId, allowUnattached);
}

export function restoreStructuralComponentOccurrence(
  owner: Owner,
  site: StructuralSiteBinding,
  definition: Component<unknown>,
  inputs: unknown,
  output: Rendered,
): ComponentInstance {
  const bound = readBoundStructuralSite(site);
  const entry = definitions.get(definition);

  if (
    !entry ||
    actualComponentDefinitions.get(owner)?.entry !== entry ||
    owner.parent?.parent !== bound.parent ||
    !inputs ||
    typeof inputs !== "object"
  )
    return structuralFault("A structural component has no actual source-admitted instance");

  const transfer = inputs as MappedPropsTransfer;

  if (transfer.type !== "container" || !Array.isArray(transfer.slots))
    return structuralFault("A structural component has no mapped input transfer");

  const names = new Set<string>();

  for (const slot of transfer.slots) {
    if (
      !slot ||
      typeof slot.name !== "string" ||
      names.has(slot.name) ||
      !slot.schema ||
      !["value", "plain", "callback", "binding"].includes(slot.schema.kind) ||
      typeof slot.schema.optional !== "boolean"
    )
      return structuralFault("Invalid structural component input layout");

    const declared = entry.options.props?.[slot.name];

    if (
      declared &&
      (declared.kind !== slot.schema.kind || declared.optional !== slot.schema.optional)
    )
      return structuralFault("A structural input differs from its actual compiled schema");

    names.add(slot.name);
  }

  for (const [name, schema] of Object.entries(entry.options.props ?? {}))
    if (!schema.optional && !names.has(name))
      return structuralFault("A structural input omits a required compiled slot");

  const props = restoreMappedProps(owner, transfer) as Record<string, unknown>;
  const mapping = recordedMappedPropsOrigin(props);

  if (!mapping || mapping.mapping.owner !== owner || mapping.projection !== "container")
    return structuralFault("A structural component input has no real restored mapper");

  return retainActualComponentInstance({
    owner,
    definition,
    output,
    props,
    slots: mapping.mapping.slots,
  });
}

/** @internal Read only compiler-recorded mapped props, preserving each declared slot kind. */
export function snapshotMappedProps(value: unknown): {
  readonly value: unknown;
  readonly mapped: boolean;
} {
  if ((typeof value !== "object" || value === null) && typeof value !== "function")
    return { value, mapped: false };

  const origin = mappedProps.get(value);

  if (!origin) return { value, mapped: false };

  if (origin.projection === "slot") {
    const slot = origin.mapping.slots.get(origin.slotName!);

    if (
      !slot ||
      (slot.schema.kind !== "value" &&
        !(origin.slotName === "routeData" && slot.schema.kind === "plain"))
    )
      return { value, mapped: false };
  }

  const entries =
    origin.projection === "container"
      ? [...origin.mapping.slots]
      : [[origin.slotName!, origin.mapping.slots.get(origin.slotName!)!] as const];

  return {
    value: {
      type: origin.projection,
      slots: entries.map(([name, slot]) => snapshotSlot(name, slot)),
    },
    mapped: true,
  };
}

/** @internal Reconstruct accessors from slot data, rather than serializing their functions. */
export function restoreMappedProps(owner: Owner, value: unknown): unknown {
  if (typeof value !== "object" || value === null || !("type" in value) || !("slots" in value))
    return value;

  const transfer = value as MappedPropsTransfer;

  if ((transfer.type !== "container" && transfer.type !== "slot") || !Array.isArray(transfer.slots))
    throw new RenderFault("resume-props", "Invalid mapped props transfer");

  const restorations =
    structuralMappedRestorations.get(owner) ??
    new WeakMap<
      object,
      { readonly props: Record<string, unknown>; readonly slots: ReadonlyMap<string, PropSlot> }
    >();
  const existing = restorations.get(value);

  if (existing)
    return transfer.type === "container"
      ? existing.props
      : existing.slots.values().next().value?.bodyValue;

  const schema = new Map(transfer.slots.map((slot) => [slot.name, slot.schema]));
  const values = new Map(transfer.slots.map((slot) => [slot.name, slot.value]));
  const mapped = mapComponentInputs(owner, schema, values);

  restorations.set(value, mapped);
  structuralMappedRestorations.set(owner, restorations);
  owner.onRelease(() => restorations.delete(value));
  return transfer.type === "container"
    ? mapped.props
    : mapped.slots.values().next().value?.bodyValue;
}

/** @internal Only the registered asynchronous declaration may project an item range. */
export function hasAsyncSlotDeclaration(descriptor: ComponentResumeDescriptor): boolean {
  const entry = descriptor.definition && definitions.get(descriptor.definition);

  return (
    !!entry &&
    entry.options.id === descriptor.componentId &&
    entry.options.resume === descriptor.resume &&
    entry.options.async === true
  );
}

/** @internal Resolve a generated continuation from an actual compiled declaration. */
export function componentResumeDescriptor(definition: Function): ComponentResumeDescriptor {
  const entry = definitions.get(definition);
  const options = entry?.options;

  if (!options?.id || !options.resume)
    throw new RenderFault(
      "resume-component",
      "A required component has no generated resume continuation",
    );

  return {
    componentId: options.id,
    definition,
    resume: options.resume,
    ...(entry?.sourceUses === undefined ? {} : { sourceUses: entry.sourceUses }),
    ...(options.prepareResume ? { prepare: options.prepareResume } : {}),
    ...(options.prepareResumeStructure ? { prepareStructure: options.prepareResumeStructure } : {}),
    ...(options.prepareStructuralSite
      ? { prepareStructuralSite: options.prepareStructuralSite }
      : {}),
  };
}

/** Explicit generated expression marker, distinct from a callback prop. */
export interface Dynamic<T> {
  /** Evaluate the authored expression in the active Aeolia tracking context. */
  readonly read: () => T;
  /** Runtime marker separating generated expressions from ordinary objects. */
  readonly [dynamicValue]: true;
}

/** Mark an expression that generated code observes explicitly. */
export function dynamic<T>(read: () => T): Dynamic<T> {
  return { [dynamicValue]: true, read };
}

/** Preserve generated component value props when forwarding them to native elements. */
export function forwardComponentProp(value: unknown): unknown {
  return typeof value === "function" && componentValueAccessors.has(value)
    ? dynamic(value as () => unknown)
    : value;
}

/** Test the compiler's explicit expression marker without implicitly reading arbitrary objects. */
export function isDynamic(value: unknown): value is Dynamic<unknown> {
  return typeof value === "object" && value !== null && dynamicValue in value;
}

/** Register a compiled body; ordinary direct invocation fails. */
export function defineComponent<P>(
  factory: ComponentFactory<P>,
  options: ComponentOptions = {},
): Component<P> {
  const definition = (() => {
    throw new RenderFault("component-direct-call", "Components must be reached through JSX");
  }) as Component<P>;
  const developmentOrigin = readCurrentDevelopmentOriginBinding();
  const entry: Definition = {
    kind: "document",
    declaration: definition as Component<unknown>,
    factory: factory as ComponentFactory<unknown>,
    options,
    ...(options.sourceUses === undefined ? {} : { sourceUses: options.sourceUses }),
  };

  definitions.set(definition, entry);
  registerAsyncSlotFragments(entry, options);
  const renderedArrayRows = readRenderedArrayManifest(options);

  if (renderedArrayRows.length && options.id && options.resume)
    renderedArrayManifests.set(
      entry,
      Object.freeze({
        componentId: options.id,
        resume: options.resume,
        rows: renderedArrayRows,
      }),
    );

  structuralManifests.set(entry, readStructuralManifest(options));

  const functionCreationManifest = readFunctionCreationManifest(options);

  if (functionCreationManifest !== undefined)
    functionCreationManifests.set(entry, functionCreationManifest);

  if (developmentOrigin) {
    definitionDevelopmentOrigins.set(definition, developmentOrigin);

    if (!readDevelopmentFunctionOrigin(factory)) {
      const slot = functionDevelopmentOriginSlot(factory);

      slot.value = developmentOrigin;
      slot.definition = entry;
    }
  }

  return definition;
}

/** @internal Register a host-specific body in the ordinary compiled definition registry. */
export function defineRuntimeComponent<P, Output>(
  factory: RuntimeComponentFactory<P, Output>,
  options: ComponentOptions = {},
): RuntimeComponent<P, Output> {
  const definition = (() => {
    throw new RenderFault("component-direct-call", "Components must be reached through JSX");
  }) as RuntimeComponent<P, Output>;
  const developmentOrigin = readCurrentDevelopmentOriginBinding();
  const entry: Definition = {
    kind: "host",
    declaration: definition as RuntimeComponent<unknown, unknown>,
    factory: factory as RuntimeComponentFactory<unknown, unknown>,
    options,
  };

  definitions.set(definition, entry);
  structuralManifests.set(entry, readStructuralManifest(options));

  const functionCreationManifest = readFunctionCreationManifest(options);

  if (functionCreationManifest !== undefined)
    functionCreationManifests.set(entry, functionCreationManifest);

  if (developmentOrigin) {
    definitionDevelopmentOrigins.set(definition, developmentOrigin);

    if (!readDevelopmentFunctionOrigin(factory)) {
      const slot = functionDevelopmentOriginSlot(factory);

      slot.value = developmentOrigin;
      slot.definition = entry;
    }
  }

  return definition;
}

/** Validated incoming values, collected once and reused if reconciliation needs recreation. */
export interface PreparedComponent<Output = Rendered> {
  /** Resolved declaration identity. */
  readonly definition: RuntimeComponent<unknown, Output>;
  /** Frozen sequence of own incoming entries; referenced object values are not copied. */
  readonly entries: readonly (readonly [string, unknown])[];
  /** Validated declared and inferred slot schema. */
  readonly schema: ReadonlyMap<string, PropSchema>;
}

/**
 * Collect one incoming snapshot and validate every required slot before any publication.
 * The internal Page compositor supplies its real reserved inputs separately;
 * undeclared reserved slots remain plain while declared schemas stay unchanged.
 */
export function prepareComponent<P, Output = Rendered>(
  definition: RuntimeComponent<P, Output>,
  incoming: CallerProps<P>,
  implicitPlainInputs?: ReadonlyMap<string, unknown>,
): PreparedComponent<Output> {
  const entry = definitions.get(definition);

  if (!entry)
    throw new RenderFault("component-uncompiled", "Expected a compiled Hesperia component");

  const entries = Object.entries(incoming as object).map(([name, value]) =>
    Object.freeze([
      name,
      implicitPlainInputs?.has(name)
        ? implicitPlainInputs.get(name)
        : isDynamic(value)
          ? value.read()
          : value,
    ] as const),
  );

  for (const [name, value] of implicitPlainInputs ?? []) {
    if (name !== "params" && name !== "queryParams" && name !== "routeData")
      throw new RenderFault(
        "prop-invalid",
        "Only framework Page inputs may have an implicit plain schema",
      );

    const index = entries.findIndex(([current]) => current === name);
    const implicitEntry = Object.freeze([name, value] as const);

    if (index < 0) entries.push(implicitEntry);
    else entries[index] = implicitEntry;
  }

  const values = new Map(entries);
  const schema = new Map(Object.entries(entry.options.props ?? {}));

  for (const name of entry.options.requiredProps ?? []) {
    if (!schema.has(name))
      schema.set(name, { kind: name === "bind" ? "binding" : "value", optional: false });
  }

  if (
    implicitPlainInputs?.has("routeData") &&
    schema.get("routeData") &&
    schema.get("routeData")!.kind !== "plain"
  )
    throw new RenderFault(
      "prop-invalid",
      "The framework routeData input must retain its plain mapped schema",
    );

  for (const [name, value] of entries) {
    if (name === "key" || schema.has(name)) continue;

    schema.set(name, {
      kind: implicitPlainInputs?.has(name)
        ? "plain"
        : name === "bind"
          ? "binding"
          : typeof value === "function"
            ? "callback"
            : "value",
      optional: true,
    });
  }

  for (const [name, slot] of schema) {
    if (!slot.optional && !values.has(name)) {
      throw new RenderFault("prop-missing", `Missing required prop ${name}`);
    }

    const value = values.get(name);

    if (slot.kind === "callback" && value !== undefined && typeof value !== "function") {
      throw new RenderFault("prop-invalid", `Callback prop ${name} must be callable`);
    }

    if (slot.kind === "binding" && value !== undefined && typeof value !== "function") {
      throw new RenderFault("prop-invalid", `Binding prop ${name} must be a Hesperia binding`);
    }
  }

  return {
    definition: definition as RuntimeComponent<unknown, Output>,
    entries: Object.freeze(entries),
    schema,
  };
}

interface PropSlot {
  readonly schema: PropSchema;
  bodyValue: unknown;
  readonly source?: WritableSignal<unknown>;
  readonly construction?: ReturnType<typeof captureReactiveConstruction<unknown>>;
  routeDataHydrate?: (value: unknown) => void;
  prepareRouteData?: (
    value: unknown,
    readers?: Map<string, () => unknown>,
    allowMissingReaders?: boolean,
  ) => () => void;
  createRouteDataReader?: (routeNodeId: string) => () => unknown;
  routeDataReaders?: Map<string, () => unknown>;
  routeDataReader?: (routeNodeId: string) => () => unknown;
  current: unknown;
  present: boolean;
}

/** One executed component instance and its plain body-props mapping. */
export interface ComponentInstance<
  Output = Rendered,
  Context extends RuntimeServices = RuntimeContext,
> {
  /** Fresh lifetime for this instance. */
  readonly owner: Owner<Context>;
  /** Resolved component declaration. */
  readonly definition: RuntimeComponent<unknown, Output>;
  /** Actual body result, installed by the owning region. */
  readonly output: Output | Promise<Output>;
  /** Plain container passed to the body; retained to verify accessor mapping integrity. */
  readonly props: Record<string, unknown>;
  /** Recorded slots backing the public props container. */
  readonly slots: ReadonlyMap<string, PropSlot>;
}
/** @internal Detached routeData update for one existing component mapping. */
export interface PreparedRouteDataPublication {
  /** Recheck the original Owner and Map before the route transaction publishes. */
  recheck(): void;
  /** Publish the staged accessor shape and values to the existing readers. */
  publish(): void;
  /** Notify tracked renders after every role Map in the route transaction has published. */
  notify(): void;
  /** Drop an unpublished shape without changing the live mapping. */
  discard(): void;
}

/** @internal Prepare one routeData Map update without changing the active mapping. */
export function prepareRouteDataPublication(
  instance: ComponentInstance<unknown, RuntimeServices>,
  value: ReadonlyMap<string, unknown>,
): PreparedRouteDataPublication | undefined {
  const slot = instance.slots.get("routeData");

  if (!slot) return undefined;

  if (slot.schema.kind !== "plain" || !slot.prepareRouteData)
    throw new RenderFault(
      "route-data",
      "A routeData update requires the original plain mapped slot",
    );

  instance.owner.assertActive();

  const previous = slot.current;

  if (!(previous instanceof Map))
    throw new RenderFault("route-data", "The active routeData slot has no completed result Map");

  const next = new Map(value);
  const publishShape = slot.prepareRouteData(next, new Map(slot.routeDataReaders ?? []), true);
  let status: "staged" | "published" | "discarded" = "staged";

  const recheck = (): void => {
    if (status !== "staged")
      throw new RenderFault("route-data-stale", "The routeData stage is no longer publishable");

    instance.owner.assertActive();

    if (instance.slots.get("routeData") !== slot || slot.current !== previous)
      throw new RenderFault(
        "route-data-stale",
        "The active routeData mapping changed before publication",
      );
  };

  return {
    recheck,

    publish() {
      recheck();
      publishShape();
      previous.clear();

      for (const [routeNodeId, result] of next) previous.set(routeNodeId, result);

      slot.present = true;
      status = "published";
    },

    notify() {
      if (status !== "published")
        throw new RenderFault(
          "route-data-stale",
          "A routeData mapping must publish before its readers are notified",
        );

      routeDataRevisionFor(previous).update((revision) => revision + 1);
    },

    discard() {
      if (status === "staged") status = "discarded";
    },
  };
}

function mapComponentInputs(
  owner: Owner<RuntimeServices>,
  schemas: ReadonlyMap<string, PropSchema>,
  values: ReadonlyMap<string, unknown>,
  componentId?: string,
  staged?: {
    readonly defined: ReadonlySet<string>;
    readonly assertHydrated: () => void;
    readonly attachments: (() => ComponentBindingAttachmentV1 | undefined)[];
  },
): { readonly props: Record<string, unknown>; readonly slots: ReadonlyMap<string, PropSlot> } {
  const props: Record<string, unknown> = {};
  const slots = new Map<string, PropSlot>();
  let componentMapping: ComponentMapping | undefined;

  for (const [name, schema] of schemas) {
    if (name === "key") continue;

    const value = values.get(name);
    let bodyValue: unknown;
    let source: WritableSignal<unknown> | undefined;
    const slot: PropSlot = {
      schema,
      current: value,
      bodyValue: undefined,
      present: values.has(name),
    };
    const defined = staged ? staged.defined.has(name) : value !== undefined;

    if (schema.kind === "plain") {
      if (name === "routeData") {
        let accessorRoot = Object.create(null) as Record<string, () => unknown>;
        const accessors = new Proxy(Object.create(null) as Record<string, () => unknown>, {
          get(_target, key) {
            return Reflect.get(accessorRoot, key);
          },
          has(_target, key) {
            return Reflect.has(accessorRoot, key);
          },
          ownKeys() {
            return Reflect.ownKeys(accessorRoot);
          },
          getOwnPropertyDescriptor(_target, key) {
            const property = Object.getOwnPropertyDescriptor(accessorRoot, key);

            return property ? { ...property, configurable: true } : undefined;
          },
          set() {
            return false;
          },
          defineProperty() {
            return false;
          },
          deleteProperty() {
            return false;
          },
          preventExtensions() {
            return false;
          },
        });
        let readers = new Map<string, () => unknown>();
        const createReader = (routeNodeId: string): (() => unknown) => {
          if (!routeNodeId)
            throw new RenderFault(
              "prop-invalid",
              "A framework routeData key must be a route identity",
            );

          const read = () => {
            owner.assertReadable();
            staged?.assertHydrated();
            const current = slot.current;

            if (!(current instanceof Map) || !current.has(routeNodeId))
              throw new RenderFault(
                "resume-props",
                "A routeData accessor has no completed loader result",
              );

            routeDataRevisionFor(current).get();

            return current.get(routeNodeId);
          };

          componentValueAccessors.add(read);

          if (componentMapping)
            mappedProps.set(read, {
              mapping: componentMapping,
              projection: "route-data-reader",
              slotName: "routeData",
              routeNodeId,
            });

          return read;
        };
        const readFor = (routeNodeId: string): (() => unknown) => {
          const existing = readers.get(routeNodeId);

          if (existing) return existing;

          const read = createReader(routeNodeId);

          readers.set(routeNodeId, read);

          return read;
        };

        slot.createRouteDataReader = createReader;
        const prepare = (
          candidate: unknown,
          preparedReaders = new Map(readers),
          allowMissingReaders = false,
        ): (() => void) => {
          const nextAccessors = Object.create(null) as Record<string, () => unknown>;

          if (!(candidate instanceof Map))
            throw new RenderFault(
              "prop-invalid",
              "The framework routeData input requires a Map of completed loader values",
            );

          for (const routeNodeId of candidate.keys()) {
            if (typeof routeNodeId !== "string" || !routeNodeId)
              throw new RenderFault(
                "prop-invalid",
                "A framework routeData key must be a route identity",
              );
          }

          for (const routeNodeId of preparedReaders.keys()) {
            if (!allowMissingReaders && !candidate.has(routeNodeId))
              throw new RenderFault(
                "resume-props",
                "A routeData recipe has no completed loader result",
              );
          }

          for (const routeNodeId of candidate.keys()) {
            let read = preparedReaders.get(routeNodeId);

            if (!read) {
              read = createReader(routeNodeId);
              preparedReaders.set(routeNodeId, read);
            }

            Object.defineProperty(nextAccessors, routeNodeId, {
              value: read,
              enumerable: true,
            });
          }

          Object.freeze(nextAccessors);

          return () => {
            accessorRoot = nextAccessors;
            readers = preparedReaders;
            slot.routeDataReaders = readers;
            slot.routeDataReader = readFor;
          };
        };

        const install = (candidate: unknown): void => {
          const publish = prepare(candidate);

          publish();
        };

        slot.prepareRouteData = prepare;

        slot.routeDataReaders = readers;
        slot.routeDataReader = readFor;

        if (value instanceof Map) install(value);
        else if (staged && value === undefined) slot.routeDataHydrate = install;
        else
          throw new RenderFault(
            "prop-invalid",
            "The framework routeData input requires a Map of completed loader values",
          );

        bodyValue = accessors;
      } else bodyValue = value;
    } else if (schema.kind === "binding") {
      if (!defined) bodyValue = undefined;
      else if (staged) {
        const prepared = prepareComponentBinding(owner);

        bodyValue = prepared.endpoint;

        staged.attachments.push(() => prepared.attach(slot.current as Binding<unknown>));
      } else bodyValue = attachComponentBinding(value as Binding<unknown>, owner);
    } else if (schema.kind === "callback") {
      bodyValue = !defined
        ? undefined
        : function (this: unknown, ...args: unknown[]) {
            owner.assertReadable();

            staged?.assertHydrated();

            return Reflect.apply(slot.current as Function, this, args);
          };
    } else {
      source = signal(value);
      const readable = source;

      const read = () => {
        owner.assertReadable();

        staged?.assertHydrated();

        return readable.get();
      };

      componentValueAccessors.add(read);

      bodyValue = read;
    }

    Object.assign(slot, {
      bodyValue,
      ...(source ? { source, construction: captureReactiveConstruction(source) } : {}),
    });

    Object.defineProperty(props, name, {
      value: bodyValue,
      enumerable: true,
      configurable: true,
      writable: true,
    });

    slots.set(name, slot);
  }

  const next = (nextMappingIds.get(owner.context) ?? 0) + 1;
  const mapping: ComponentMapping = { id: `mapping:${next}`, owner, componentId, props, slots };

  componentMapping = mapping;

  for (const [slotName, slot] of slots)
    if (slot.source && slot.construction)
      mappedInputTransferSources.set(
        slot.source,
        Object.freeze({
          owner,
          ownerId: owner.identity,
          mappingId: mapping.id,
          componentId,
          slotName,
          source: slot.source,
          construction: slot.construction,
        }),
      );

  const mappings = ownerMappings.get(owner) ?? new Set<ComponentMapping>();

  nextMappingIds.set(owner.context, next);
  mappings.add(mapping);
  ownerMappings.set(owner, mappings);
  mappedProps.set(props, { mapping, projection: "container" });

  for (const [name, slot] of slots) {
    if (typeof slot.bodyValue === "function" && slot.schema.kind !== "plain")
      mappedProps.set(slot.bodyValue, { mapping, projection: "slot", slotName: name });
    else if (
      name === "routeData" &&
      slot.schema.kind === "plain" &&
      typeof slot.bodyValue === "object" &&
      slot.bodyValue !== null
    ) {
      mappedProps.set(slot.bodyValue, { mapping, projection: "slot", slotName: name });

      for (const [routeNodeId, reader] of slot.routeDataReaders ?? []) {
        mappedProps.set(reader, {
          mapping,
          projection: "route-data-reader",
          slotName: name,
          routeNodeId,
        });
      }
    }
  }

  owner.onRelease(() => {
    mappings.delete(mapping);

    if (!mappings.size) ownerMappings.delete(owner);
  });

  return { props, slots };
}

function snapshotSlot(name: string, slot: PropSlot): MappedSlotTransfer {
  if (slot.schema.kind === "callback" && slot.current !== undefined)
    throw new RenderFault(
      "resume-callable-prop",
      "A required callback prop needs a compiler-qualified behavior reference",
    );

  return { name, schema: slot.schema, value: slot.current };
}

/** Execute one fresh body from an already-validated input snapshot. */
export function instantiateComponent(
  owner: Owner,
  prepared: PreparedComponent<Rendered>,
  awaited = false,
): ComponentInstance<Rendered> {
  return instantiateSharedComponent(
    owner,
    prepared,
    (entry, props) => {
      if (entry.kind !== "document")
        throw new RenderFault(
          "component-host",
          "A document root cannot instantiate a private host component",
        );

      return invokeDevelopmentOwnerComponentFactory(
        owner,
        definitionDevelopmentOrigins.get(entry.declaration),
        entry.factory,
        entry,
        [owner, props],
      );
    },
    awaited,
  );
}

/** @internal Instantiate a host-neutral body through the shared props and Owner lifecycle. */
export function instantiateRuntimeComponent<Output>(
  owner: Owner<RuntimeServices>,
  prepared: PreparedComponent<Output>,
  readOutput: (value: unknown) => Output,
): ComponentInstance<Output, RuntimeServices> {
  try {
    return instantiateSharedComponent(owner, prepared, (entry, props) => {
      if (entry.kind !== "host")
        throw new RenderFault(
          "component-host",
          "A private host root requires a host-compiled component",
        );

      return readOutput(
        invokeDevelopmentOwnerComponentFactory(
          owner,
          definitionDevelopmentOrigins.get(entry.declaration),
          entry.factory,
          entry,
          [owner, props],
        ),
      );
    });
  } catch (error) {
    if (owner.context.installation && owner.context.executionGate?.open !== false)
      owner.context.installation.fail(error);

    throw error;
  }
}

function instantiateSharedComponent<Output, Context extends RuntimeServices>(
  owner: Owner<Context>,
  prepared: PreparedComponent<Output>,
  runFactory: (entry: Definition, props: Record<string, unknown>) => Output | Promise<Output>,
  awaited = false,
): ComponentInstance<Output, Context> {
  const original = definitions.get(prepared.definition)!;
  const compatible = owner.context.compatible;
  const preservation = original.options.compatible?.preservation;

  if (compatible && original.options.compatible?.imports) {
    for (const [origin, capture] of ownCompatibleEntries<CompatibleCapture>(
      original.options.compatible.imports,
      "import",
      isCompatibleCapture,
    )) {
      let binding = compatible.imports.get(origin);

      if (!binding) {
        binding = {};
        compatible.imports.set(origin, binding);
      }

      binding.capture ??= capture;
    }
  }

  const entry = (preservation && compatible?.definitions.get(preservation)) || original;

  bindActualComponentDefinition(owner, entry);
  if (entry.kind === "document") bindStructuralNativeSourceOwner(owner as unknown as Owner, entry);
  const entryOrigin = definitionDevelopmentOrigins.get(entry.declaration);

  if (entryOrigin) associateDevelopmentOwnerWithDefinitionOrigin(owner, entryOrigin);

  const values = new Map(prepared.entries);

  if (compatible && preservation) {
    if (!compatible.definitions.has(preservation))
      compatible.definitions = new Map([...compatible.definitions, [preservation, entry]]);

    rememberCompatibleIdentity(compatible, prepared.definition, preservation);
    rememberCompatibleIdentity(compatible, entry.declaration, preservation);
    compatible.owners.set(owner, {
      preservation,
      reads: new Map(),
      handlers: new Map(),
      effects: new Map(),
    });
    compatible.epoch++;

    owner.onRelease(() => {
      compatible.owners.delete(owner);
      compatible.epoch++;
    });
  }

  const checkAsync = () => {
    if (
      !owner.asyncBoundary ||
      owner.asyncBoundary.owner.state === "cleaning" ||
      owner.asyncBoundary.owner.state === "destroyed"
    ) {
      throw new RenderFault(
        "async-boundary",
        "An async component requires an enclosing async boundary",
      );
    }

    if (!awaited && isRequiredBinding(values.get("bind"))) {
      throw new RenderFault(
        "async-binding",
        "A required binding cannot attach to an independently loading async component",
      );
    }
  };

  if (entry.options.async || entry.factory.constructor.name === "AsyncFunction") checkAsync();

  const { props, slots } = mapComponentInputs(owner, prepared.schema, values, entry.options.id);

  try {
    let output: Output | Promise<Output>;
    const serverResult: { result?: ServerComponentResult } | undefined =
      owner.context.target === "server" && entry.kind === "document" ? {} : undefined;

    activeComponentFactories.set(owner, entry);

    try {
      output = runRenderContext(owner, () => runComponentBody(() => runFactory(entry, props)));
    } finally {
      activeComponentFactories.delete(owner);
    }

    if (output && typeof output === "object" && "then" in output) {
      try {
        checkAsync();
      } catch (error) {
        void Promise.resolve(output).catch(() => undefined);

        throw error;
      }

      owner.commitDeferred = true;
      output = Promise.resolve(output).then(
        (value) => {
          owner.assertActive();

          owner.executingBody = false;
          owner.commitDeferred = false;
          if (serverResult) serverResult.result = { output: value as Rendered, asynchronous: true };
          return value;
        },
        (error: unknown) => {
          owner.executingBody = false;
          throw error;
        },
      );
    } else {
      owner.executingBody = false;
      if (serverResult) serverResult.result = { output: output as Rendered, asynchronous: false };
    }

    const instance = { owner, definition: prepared.definition, output, props, slots };
    const actual = retainActualComponentInstance(instance);

    if (serverResult && actual === instance) serverComponentResults.set(actual, serverResult);

    return actual;
  } catch (error) {
    owner.executingBody = false;

    disposeOwnerSyncPreservingFailure(owner, error);

    throw error;
  }
}

/** Match only declarations admitted by the actual root's compatible publication. */
export function sameComponentDefinition(
  owner: Owner<RuntimeServices>,
  left: RuntimeComponent<unknown, unknown>,
  right: RuntimeComponent<unknown, unknown>,
): boolean {
  if (left === right) return true;

  const state = owner.context.compatible;
  const identity = readCompatibleIdentity(state, left);

  return identity !== undefined && identity === readCompatibleIdentity(state, right);
}

/**
 * Determine whether the plain props mapping can still represent valid incoming
 * data. Descriptor checks never invoke a damaged getter or recollect inputs.
 */
export function canPublishComponent(
  instance: ComponentInstance<unknown, RuntimeServices>,
  prepared: PreparedComponent<unknown>,
): boolean {
  return canPublishComponentExcept(instance, prepared, new Set());
}

/**
 * Route hosts retain a layout while replacing its structural children. The
 * children slot is published through the existing signal-backed prop; every
 * other captured prop still has to pass the ordinary publication checks.
 */
export function canPublishComponentExcept(
  instance: ComponentInstance<unknown, RuntimeServices>,
  prepared: PreparedComponent<unknown>,
  ignored: ReadonlySet<string>,
): boolean {
  if (instance.owner.state === "cleaning" || instance.owner.state === "destroyed") {
    return false;
  }

  const next = new Map(prepared.entries);

  for (const [name, schema] of prepared.schema) {
    const slot = instance.slots.get(name);

    if (!slot || slot.schema.kind !== schema.kind) {
      return false;
    }
  }

  for (const [name, slot] of instance.slots) {
    const descriptor = Object.getOwnPropertyDescriptor(instance.props, name);

    if (!descriptor || !("value" in descriptor) || descriptor.value !== slot.bodyValue) {
      return false;
    }

    if (ignored.has(name)) continue;

    const value = next.get(name);

    if (slot.schema.kind === "plain" && !Object.is(value, slot.current)) return false;

    if (slot.schema.kind === "binding" && (value === undefined) !== (slot.current === undefined))
      return false;

    if (slot.schema.kind === "callback" && (value === undefined) !== (slot.current === undefined))
      return false;
  }

  return true;
}

/** Publish the validated values into an intact instance without executing its body again. */
export function publishComponent(
  instance: ComponentInstance<unknown, RuntimeServices>,
  prepared: PreparedComponent<unknown>,
): void {
  const next = new Map(prepared.entries);

  for (const [name, slot] of instance.slots) {
    const value = next.get(name);

    if (slot.schema.kind === "binding" && value !== slot.current && value !== undefined) {
      reassignComponentBinding(
        slot.bodyValue as WritableBinding<unknown>,
        value as Binding<unknown>,
      );
    }

    slot.current = value;
    slot.present = next.has(name);

    slot.source?.set(value);
  }
}
