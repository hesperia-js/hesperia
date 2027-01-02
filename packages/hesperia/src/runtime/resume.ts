import { Owner, RenderFault, createOwnerStagingFactory, type RuntimeContext } from "./owner.ts";
import {
  createRuntimeRoot,
  claimedRangeOutput,
  registerNativeLayoutRange,
  type MountOptions,
  type MountedApplication,
  type Rendered,
  type RuntimeRoot,
} from "./dom.ts";
import {
  admitResumeComponentSourceUses,
  componentResumeDescriptor,
  asyncSlotFragmentElements,
  hasAsyncSlotDeclaration,
  hasRegisteredRenderedArrayAlias,
  runStructuralResumeFrame,
  readStructuralSiteBinding,
  restoreStructuralComponentOccurrence,
  prepareRegisteredStructuralSite,
  prepareRegisteredAsyncStructure,
  type StructuralSiteBinding,
  type ComponentInstance,
} from "./components.ts";
import { bootstrapDataBindingRoot } from "../data/environment.ts";
import { hasResumedQueryCalls } from "../data/query.ts";
import {
  createPassiveQueryObservationCohort,
  discardPassiveQueryObservationCohort,
  type PassiveQueryObservationCohort,
} from "../data/observation.ts";
import { installRootProjectPolicy, type CompiledProjectPolicy } from "./project-policy.ts";
import {
  serverRenderReference,
  prepareOrdinaryResumeComponentSources,
  prepareSidecarFreeResumeDescriptor,
  prepareOrdinaryResumeQueryArguments,
  prepareOrdinaryResumeFeedArguments,
  hasPageChannelCalls,
  prepareResumeChannelArguments,
  prepareOrdinaryRequiredResumeAdoption,
  prepareOrdinaryRequiredResumeAdoptionAsync,
  prepareResumeAwaitedQueryAliases,
  readResumeCapture,
  prepareResumeSourcePopulationCheck,
  prepareCandidateLogicalCellPublication,
  assertPreparedSourceCapturesBound,
  withResumeSourceCandidate,
  resumeNodeKey,
  setResumeIdentity,
  type ComponentResumeDescriptor,
  type ComponentResumeRecord,
  type ServerResumeRecord,
  type NativeRangeSegmentReference,
  type StructuralRegionResumeRecord,
  type StructuralItemResumeRecord,
  type NativeLayoutRangeResumeRecord,
  type StructuralSourceAddendum,
} from "./host.ts";
import type { ProgressiveErrorBoundarySelectionV1 } from "./progressive-protocol.ts";

/** A JSON-safe primitive or reference into a Hesperia-owned object table. */
export type ResumeValue =
  | null
  | boolean
  | string
  | number
  | { readonly type: "undefined" }
  | { readonly type: "number"; readonly value: "NaN" | "Infinity" | "-Infinity" | "-0" }
  | { readonly type: "bigint"; readonly value: string }
  | { readonly type: "reference"; readonly value: number };

/** An own data property; accessors and symbols cannot cross a resume boundary. */
export interface ResumeProperty {
  readonly key: string;
  readonly value: ResumeValue;
  readonly enumerable: boolean;
  readonly configurable: boolean;
  readonly writable: boolean;
}

interface ResumeObjectBase {
  readonly properties: readonly ResumeProperty[];
  readonly extensible: boolean;
}

/** An admitted data identity or a provenance-recorded framework output. */
export type ResumeObject =
  | (ResumeObjectBase &
      (
        | { readonly type: "object"; readonly nullPrototype: boolean }
        | { readonly type: "array"; readonly length: number; readonly lengthWritable: boolean }
        | { readonly type: "date"; readonly value: ResumeValue }
        | {
            readonly type: "map";
            readonly entries: readonly (readonly [ResumeValue, ResumeValue])[];
          }
        | { readonly type: "set"; readonly values: readonly ResumeValue[] }
      ))
  | {
      readonly type: "native-reference";
      readonly response: string;
      readonly owner: string;
      readonly kind: "element" | "text" | "child";
      readonly key: string;
      readonly segments?: readonly NativeRangeSegmentReference[];
    }
  | {
      readonly type: "render-reference";
      readonly response: string;
      readonly owner: string;
      readonly slot: string;
      readonly output: ResumeValue;
    };

/** Versioned object graph used by generated capture and resume programs. */
export interface ResumeGraph {
  readonly version: 1;
  readonly root: ResumeValue;
  readonly objects: readonly ResumeObject[];
  /** @internal Real Native image sharing this graph's codec arena. */
  readonly requiredTransfer?: unknown;
}

function transferFault(message: string): never {
  throw new RenderFault("resume-transfer", message);
}

/**
 * Capture required ordinary data without invoking getters or string coercion.
 * References preserve aliases and cycles across the complete supplied root.
 * Unsupported values fail synchronously before a record can be published.
 */
export function encodeResumeGraph(value: unknown): ResumeGraph {
  return encodeGraph(value);
}

/** @internal Keep framework render references inside their actual producing request. */
export function encodeServerResumeGraph(value: unknown, context: RuntimeContext): ResumeGraph {
  return encodeGraph(value, context);
}

/** @internal Share the ordinary codec without admitting recipes through the generic V1 API. */
export function encodeResumeGraphWithRecipes<Recipe extends { readonly type: string }>(
  value: unknown,
  context: RuntimeContext,
  recipe: (value: object) => Recipe | undefined,
): {
  readonly version: 1;
  readonly root: ResumeValue;
  readonly objects: readonly (ResumeObject | Recipe)[];
  /** Native closed image whose encoded fields reference this same object arena. */
  readonly requiredTransfer?: unknown;
} {
  return encodeGraph(value, context, recipe);
}

function encodeGraph<Recipe extends { readonly type: string } = never>(
  value: unknown,
  context?: RuntimeContext,
  recipe?: (value: object) => Recipe | undefined,
): {
  readonly version: 1;
  readonly root: ResumeValue;
  readonly objects: readonly (ResumeObject | Recipe)[];
} {
  const objects: (ResumeObject | Recipe)[] = [];
  const identities = new Map<object, number>();

  const encode = (value: unknown): ResumeValue => {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;

    if (value === undefined) return { type: "undefined" };

    if (typeof value === "number") {
      if (Number.isNaN(value)) return { type: "number", value: "NaN" };

      if (value === Infinity) return { type: "number", value: "Infinity" };

      if (value === -Infinity) return { type: "number", value: "-Infinity" };

      if (Object.is(value, -0)) return { type: "number", value: "-0" };

      return value;
    }

    if (typeof value === "bigint") return { type: "bigint", value: value.toString() };

    if (typeof value !== "object" && !(recipe && typeof value === "function"))
      return transferFault(`Required resume data contains an unsupported ${typeof value} value`);

    const existing = identities.get(value);

    if (existing !== undefined) return { type: "reference", value: existing };

    const custom = recipe?.(value);

    if (custom) {
      const identity = objects.length;

      identities.set(value, identity);
      objects.push(custom);

      return { type: "reference", value: identity };
    }

    if (typeof value === "function")
      return transferFault("Required resume data contains an unsupported function value");

    const rendered = serverRenderReference(value);

    if (rendered) {
      if (context !== undefined && rendered.owner.context !== context)
        return transferFault("A rendered reference belongs to another server response");

      if (rendered.kind === "native" && rendered.key === undefined)
        return transferFault("A native rendered reference requires a generated address");

      const identity = objects.length;

      identities.set(value, identity);

      objects.push(undefined as unknown as ResumeObject);

      objects[identity] =
        rendered.kind === "native"
          ? {
              type: "native-reference",
              response: rendered.response,
              owner: rendered.owner.identity,
              kind: rendered.nativeKind,
              key: rendered.key!,
              ...("segments" in rendered && rendered.segments !== undefined
                ? {
                    segments: readNativeRangeSegments(
                      rendered.segments,
                      rendered.response,
                      rendered.owner.identity,
                      rendered.nativeKind,
                    )!,
                  }
                : {}),
            }
          : {
              type: "render-reference",
              response: rendered.response,
              owner: rendered.owner.identity,
              slot: rendered.slot,
              output: encode(rendered.output),
            };

      return { type: "reference", value: identity };
    }

    const prototype: unknown = Object.getPrototypeOf(value);
    const array = Array.isArray(value) && prototype === Array.prototype;
    const date = prototype === Date.prototype;
    const map = prototype === Map.prototype;
    const set = prototype === Set.prototype;

    if (!array && !date && !map && !set && prototype !== null && prototype !== Object.prototype)
      return transferFault("Required resume data contains an unsupported object prototype");

    const identity = objects.length;

    identities.set(value, identity);

    // Reserve identity before traversing its properties, collection entries or cycles.
    objects.push(undefined as unknown as ResumeObject);

    const properties: ResumeProperty[] = [];

    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string")
        return transferFault("Required resume data contains a symbol property");

      if (array && key === "length") continue;

      const property = Object.getOwnPropertyDescriptor(value, key)!;

      if (!("value" in property))
        return transferFault(`Required resume property ${key} is an accessor`);

      properties.push({
        key,
        value: encode(property.value),
        enumerable: property.enumerable ?? false,
        configurable: property.configurable ?? false,
        writable: property.writable ?? false,
      });
    }

    const base: ResumeObjectBase = { properties, extensible: Object.isExtensible(value) };
    let record: ResumeObject;

    if (array) {
      const length = Object.getOwnPropertyDescriptor(value, "length")!;

      record = {
        ...base,
        type: "array",
        length: length.value as number,
        lengthWritable: length.writable ?? false,
      };
    } else if (date) {
      record = { ...base, type: "date", value: encode(Date.prototype.getTime.call(value)) };
    } else if (map) {
      const entries: (readonly [ResumeValue, ResumeValue])[] = [];

      Map.prototype.forEach.call(value, (entry: unknown, key: unknown) => {
        entries.push([encode(key), encode(entry)]);
      });

      record = { ...base, type: "map", entries };
    } else if (set) {
      const values: ResumeValue[] = [];

      Set.prototype.forEach.call(value, (entry: unknown) => values.push(encode(entry)));

      record = { ...base, type: "set", values };
    } else {
      record = { ...base, type: "object", nullPrototype: prototype === null };
    }

    objects[identity] = record;
    return { type: "reference", value: identity };
  };

  try {
    const root = encode(value);

    return { version: 1, root, objects };
  } catch (error) {
    if (error instanceof RenderFault) throw error;

    return transferFault("Required resume data could not be captured as an admitted object graph");
  }
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return transferFault("Invalid resume record");

  return value as Record<string, unknown>;
}

function array(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) return transferFault("Invalid resume sequence");

  return value;
}

function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") return transferFault("Invalid resume property flags");

  return value;
}

function nonnegativeInteger(value: unknown, maximum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > maximum)
    return transferFault("Invalid resume index or array length");

  return value;
}

/** @internal Validate the physical segments carried by an original logical child range.
 * @param value The serialized optional physical segment list.
 * @param response The expected response identity.
 * @param owner The logical range's original Owner identity.
 * @param kind The native reference kind.
 * @returns The validated immutable segments, or undefined if the wire field is absent.
 * @throws RenderFault for an invalid shape or mismatched address.
 */
export function readNativeRangeSegments(
  value: unknown,
  response: string,
  owner: string,
  kind: string,
): readonly NativeRangeSegmentReference[] | undefined {
  if (value === undefined) return undefined;

  if (kind !== "child")
    return transferFault("Only a logical child range can have physical segments");

  const values = progressiveRawSequence(value);

  if (!values.length)
    return transferFault("A logical range requires its real empty or nonempty segment");

  const keys = new Set<string>();

  return Object.freeze(
    values.map((value, ordinal) => {
      const row = progressiveRawExactRecord(value, ["ordinal", "key", "parentKey"], ["parentPath"]);

      if (
        row.ordinal !== ordinal ||
        typeof row.key !== "string" ||
        !row.key ||
        keys.has(row.key) ||
        !(row.parentKey === null || (typeof row.parentKey === "string" && row.parentKey.length > 0))
      )
        return transferFault("Invalid, duplicate or noncontiguous native range segment");

      let address: unknown;

      try {
        address = JSON.parse(decodeURIComponent(row.key));
      } catch {
        return transferFault("Invalid physical segment address");
      }

      if (
        !Array.isArray(address) ||
        address.length !== 3 ||
        address[0] !== response ||
        address[1] !== owner ||
        typeof address[2] !== "string"
      )
        return transferFault("A physical segment belongs to another response or Owner");

      if (row.parentKey !== null) {
        let parent: unknown;

        try {
          parent = JSON.parse(decodeURIComponent(row.parentKey));
        } catch {
          return transferFault("Invalid physical segment parent address");
        }

        if (
          !Array.isArray(parent) ||
          parent.length !== 3 ||
          parent[0] !== response ||
          typeof parent[1] !== "string" ||
          typeof parent[2] !== "string"
        )
          return transferFault("A physical parent belongs to another response");
      }

      const parentPath =
        row.parentPath === undefined
          ? undefined
          : Object.freeze(
              progressiveRawSequence(row.parentPath).map((step) => {
                if (step === "content") return step;
                return nonnegativeInteger(step, 0xffffffff);
              }),
            );

      keys.add(row.key);
      return Object.freeze({
        ordinal,
        key: row.key,
        parentKey: row.parentKey,
        ...(parentPath === undefined ? {} : { parentPath }),
      });
    }),
  );
}

export interface RenderReferenceResolver {
  native(
    response: string,
    owner: string,
    kind: "element" | "text" | "child",
    key: string,
    segments?: readonly NativeRangeSegmentReference[],
  ): Node;
  component(response: string, owner: string, slot: string, output: unknown): void;
}

/**
 * Validate and restore a generated ordinary-data graph after transport parsing.
 * Each reference resolves to one allocated object, including forward references.
 * Invalid wire values fail synchronously rather than producing partial state.
 */
export function decodeResumeGraph(graph: unknown): unknown {
  return decodeGraph(graph);
}

/** @internal Private callers supply a closed recipe allocator; generic decode still rejects tags. */
export function decodeResumeGraphWithRecipes(
  graph: unknown,
  rendered: RenderReferenceResolver | undefined,
  recipe: (entry: Readonly<Record<string, unknown>>) => unknown,
): unknown {
  return decodeGraph(graph, rendered, recipe);
}

function decodeGraph(
  graph: unknown,
  rendered?: RenderReferenceResolver,
  recipe?: (entry: Readonly<Record<string, unknown>>) => unknown,
  retainDecoder?: (decode: (value: unknown) => unknown) => void,
): unknown {
  const input = record(graph);

  if (input.version !== 1) return transferFault("Unsupported resume graph version");

  const entries = array(input.objects).map(record);
  const objects: unknown[] = entries.map((entry) => {
    switch (entry.type) {
      case "object":
        return Object.create(boolean(entry.nullPrototype) ? null : Object.prototype) as object;
      case "array": {
        const values: unknown[] = [];

        values.length = nonnegativeInteger(entry.length, 0xffffffff);

        return values;
      }
      case "date":
        return new Date(0);
      case "map":
        return new Map<unknown, unknown>();
      case "set":
        return new Set<unknown>();
      case "native-reference":
      case "render-reference":
        if (!rendered)
          return transferFault("Rendered resume data requires an active response claim");

        if (typeof entry.response !== "string" || typeof entry.owner !== "string")
          return transferFault("Invalid rendered reference authority");

        if (entry.type === "render-reference") {
          if (typeof entry.slot !== "string")
            return transferFault("Invalid rendered component slot");

          return undefined;
        }

        if (
          !["element", "text", "child"].includes(entry.kind as string) ||
          typeof entry.key !== "string"
        )
          return transferFault("Invalid native render address");

        return rendered.native(
          entry.response,
          entry.owner,
          entry.kind as "element" | "text" | "child",
          entry.key,
          readNativeRangeSegments(
            entry.segments,
            entry.response,
            entry.owner,
            entry.kind as string,
          ),
        );
      case "route-recipe":
        if (!recipe) return transferFault("Unsupported resume object type");

        return recipe(entry);
      default:
        return transferFault("Unsupported resume object type");
    }
  });

  const decode = (value: unknown): unknown => {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;

    if (typeof value === "number") {
      if (!Number.isFinite(value) || Object.is(value, -0))
        return transferFault("Resume numbers require explicit nonfinite and negative-zero tags");

      return value;
    }

    const tagged = record(value);

    switch (tagged.type) {
      case "undefined":
        return undefined;
      case "reference": {
        const index = nonnegativeInteger(tagged.value, objects.length - 1);

        return resolveObject(index);
      }
      case "number":
        switch (tagged.value) {
          case "NaN":
            return NaN;
          case "Infinity":
            return Infinity;
          case "-Infinity":
            return -Infinity;
          case "-0":
            return -0;
          default:
            return transferFault("Invalid resume number tag");
        }
      case "bigint":
        if (typeof tagged.value !== "string" || !/^(?:0|-?[1-9]\d*)$/.test(tagged.value))
          return transferFault("Invalid resume bigint");

        return BigInt(tagged.value);
      default:
        return transferFault("Unsupported resume value tag");
    }
  };

  const resolving = new Set<number>();
  const resolved = new Set<number>();
  const resolveObject = (index: number): unknown => {
    const entry = entries[index]!;

    if (entry.type !== "render-reference" || resolved.has(index)) return objects[index];

    if (resolving.has(index))
      return transferFault("A rendered reference has no concrete output identity");

    resolving.add(index);

    objects[index] = decode(entry.output);

    resolving.delete(index);

    resolved.add(index);

    return objects[index];
  };

  // Rendering aliases resolve against allocated identities, without running a
  // continuation that could observe an ordinary cycle before its fields exist.
  for (let index = 0; index < entries.length; index++) resolveObject(index);

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;

    if (
      entry.type === "native-reference" ||
      entry.type === "render-reference" ||
      entry.type === "route-recipe"
    )
      continue;

    const object = objects[index] as object;

    if (entry.type === "date") {
      const time = decode(entry.value);

      if (typeof time !== "number") return transferFault("Invalid resume Date value");

      Date.prototype.setTime.call(object, time);

      if (!Object.is(Date.prototype.getTime.call(object), time))
        return transferFault("Invalid resume Date timestamp");
    } else if (entry.type === "map") {
      for (const pair of array(entry.entries)) {
        const values = array(pair);

        if (values.length !== 2) return transferFault("Invalid resume Map entry");

        const key = decode(values[0]);

        if (Map.prototype.has.call(object, key)) return transferFault("Duplicate resume Map key");

        Map.prototype.set.call(object, key, decode(values[1]));
      }
    } else if (entry.type === "set") {
      for (const value of array(entry.values)) {
        const decoded = decode(value);

        if (Set.prototype.has.call(object, decoded))
          return transferFault("Duplicate resume Set value");

        Set.prototype.add.call(object, decoded);
      }
    }

    const keys = new Set<string>();

    for (const value of array(entry.properties)) {
      const property = record(value);

      if (typeof property.key !== "string" || keys.has(property.key))
        return transferFault("Invalid or duplicate resume property");

      if (entry.type === "array") {
        if (property.key === "length") return transferFault("Invalid resume array property");

        const key = Number(property.key);

        if (
          String(key) === property.key &&
          Number.isInteger(key) &&
          key >= 0 &&
          key < 0xffffffff &&
          key >= (entry.length as number)
        )
          return transferFault("Resume array property exceeds its length");
      }

      keys.add(property.key);

      Object.defineProperty(object, property.key, {
        value: decode(property.value),
        enumerable: boolean(property.enumerable),
        configurable: boolean(property.configurable),
        writable: boolean(property.writable),
      });
    }

    if (entry.type === "array") {
      Object.defineProperty(object, "length", { writable: boolean(entry.lengthWritable) });
    }

    if (!boolean(entry.extensible)) Object.preventExtensions(object);
  }

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;

    if (entry.type === "render-reference")
      rendered!.component(
        entry.response as string,
        entry.owner as string,
        entry.slot as string,
        objects[index],
      );
  }

  const result = decode(input.root);

  retainDecoder?.(decode);
  return result;
}

interface ClaimRange {
  readonly start: Comment;
  readonly end: Comment;
  readonly segments?: readonly {
    readonly ordinal: number;
    readonly parent: Node;
    readonly start: Comment;
    readonly end: Comment;
  }[];
}

export interface ClaimedStructuralItem {
  readonly record: StructuralItemResumeRecord;
  readonly owner: Owner;
  readonly range: ClaimRange;
  readonly output: Rendered;
}

export interface ClaimedStructuralRegion {
  readonly record: StructuralRegionResumeRecord;
  readonly owner: Owner;
  readonly range: ClaimRange;
  readonly output: Rendered;
  readonly items: readonly ClaimedStructuralItem[];
  restoreComponent(item: ClaimedStructuralItem): ComponentInstance;
}

interface RegisteredStructuralRegion {
  readonly source: ComponentResumeRecord;
  readonly record: StructuralRegionResumeRecord;
  readonly owner: Owner;
  consumed: boolean;
}

interface ClaimedScalarWrite {
  select(): boolean;
  verifyPublished(): void;
  publish(): void;
  undo(): void;
}

interface ResumeClaim {
  scalarActivation?: { writes: ClaimedScalarWrite[]; committed: boolean; query?: true };
  readonly progressive: boolean;
  readonly asyncBoundariesRequired: boolean;
  readonly errorBoundariesRequired: boolean;
  readonly elements: Map<string, Element>;
  readonly ranges: Map<string, ClaimRange>;
  readonly logicalRanges: Map<string, ClaimRange>;
  readonly nativeRoots: Map<Node, Node>;
  readonly nativeViews: Map<string, Node>;
  readonly structuralRegions: Map<string, RegisteredStructuralRegion>;
  readonly starts: Map<string, Comment>;
  readonly claimed: Set<Node>;
  readonly attachments: (() => void)[];
  readonly asyncBoundaries: Map<string, RegisteredAsyncBoundaryClaimV1>;
  readonly errorBoundaries: Map<string, ErrorBoundaryClaimV1>;
  addTargets(root: Node, skip?: Node): void;
  resume: (identity: string, descriptor?: ComponentResumeDescriptor) => Rendered;
  componentSlot: (owner: Owner, slot: string) => Rendered;
  structuralRegion: (
    parent: Owner,
    slot: string,
    site: StructuralSiteBinding,
  ) => ClaimedStructuralRegion;
  nativeOwner: (parent: Owner, identity: string) => Owner;
}

interface RegisteredAsyncBoundaryClaimV1 {
  readonly entry: AsyncBoundaryClaimV1;
  consumed: boolean;
}

const claims = new WeakMap<RuntimeContext, ResumeClaim>();
const activeAsyncBoundaryClaims = new WeakMap<RuntimeContext, ResumeClaim>();
const activeResumeRecords = new WeakMap<
  Owner,
  {
    readonly claim: ResumeClaim;
    readonly record: ComponentResumeRecord;
    readonly descriptor: ComponentResumeDescriptor;
    readonly registered: ComponentResumeDescriptor | undefined;
  }
>();

function claimFault(message: string): never {
  throw new RenderFault("resume-claim", message);
}

/** @internal Rejoin a captured array only after its exact native elements have been claimed. */
export function rejoinCapturedRenderedArray(
  owner: Owner,
  record: ComponentResumeRecord,
  continuationId: string,
  captureId: string,
  definition: Function,
  captured: unknown,
  reconstructed: readonly Element[],
  occurrences: readonly string[],
): readonly Element[] {
  owner.assertActive();
  const active = activeResumeRecords.get(owner);
  const claim = claims.get(owner.context);

  if (!active || !claim || active.claim !== claim || active.record !== record)
    return claimFault("A rendered array has no exact active capture and continuation");

  // The trusted generated callback closes over its original declaration. Another
  // registration can copy its ID, callback and manifest, but cannot change that binding.
  if (!active.descriptor.definition || !active.registered?.definition)
    return claimFault("A rendered array has no exact active capture and continuation");

  if (
    typeof definition !== "function" ||
    active.descriptor.definition !== definition ||
    active.registered.definition !== definition
  )
    return claimFault("A rendered array belongs to a different compiled declaration");

  const matches = record.captures.filter((capture) => capture.id === captureId);

  if (
    record.owner !== owner.identity ||
    active.descriptor.componentId !== record.componentId ||
    active.registered.componentId !== record.componentId ||
    active.registered.resume !== active.descriptor.resume ||
    record.continuationId !== continuationId ||
    !Array.isArray(occurrences) ||
    !hasRegisteredRenderedArrayAlias(
      active.descriptor.definition,
      active.descriptor.componentId,
      active.descriptor.resume,
      continuationId,
      captureId,
      occurrences,
    ) ||
    matches.length !== 1 ||
    matches[0]!.kind !== "value" ||
    matches[0]!.binding !== undefined ||
    matches[0]!.mappedProps !== undefined ||
    matches[0]!.sourceSlot !== undefined ||
    matches[0]!.sourceUseId !== undefined ||
    matches[0]!.sourceUseAlias !== undefined ||
    !Object.is(readResumeCapture(owner, record, captureId), captured) ||
    !Array.isArray(captured) ||
    !Array.isArray(reconstructed) ||
    !occurrences.length ||
    captured.length !== occurrences.length ||
    reconstructed.length !== occurrences.length ||
    new Set(occurrences).size !== occurrences.length
  )
    return claimFault("A rendered array has no exact active capture and continuation");

  for (let index = 0; index < occurrences.length; index++) {
    const occurrence = occurrences[index];
    const descriptor = Object.getOwnPropertyDescriptor(captured, String(index));
    const node =
      typeof occurrence === "string"
        ? claim.elements.get(resumeNodeKey(owner, occurrence))
        : undefined;

    if (
      !occurrence ||
      !descriptor ||
      !("value" in descriptor) ||
      !node ||
      !claim.claimed.has(node) ||
      reconstructed[index] !== node ||
      descriptor.value !== node
    )
      return claimFault("A rendered array does not contain its exact claimed elements");
  }

  owner.assertActive();

  if (activeResumeRecords.get(owner) !== active || claims.get(owner.context) !== claim)
    return claimFault("A rendered array lost its active claim");

  return captured;
}

function indexClaim(
  target: Element,
  progressive = false,
  asyncBoundariesRequired = false,
  errorBoundariesRequired = false,
  basis?: ResumeClaim,
): ResumeClaim {
  const elements = new Map(basis?.elements);
  const ranges = new Map(basis?.ranges);
  const starts = new Map(basis?.starts);
  const claim: ResumeClaim = {
    progressive,
    asyncBoundariesRequired,
    errorBoundariesRequired,
    elements,
    ranges,
    logicalRanges: new Map(basis?.logicalRanges),
    nativeRoots: new Map(basis?.nativeRoots),
    nativeViews: new Map(basis?.nativeViews),
    structuralRegions: new Map(
      [...(basis?.structuralRegions ?? [])].map(([key, value]) => [key, { ...value }]),
    ),
    starts,
    claimed: new Set(basis?.claimed),
    attachments: basis ? [...basis.attachments] : [],
    asyncBoundaries: new Map(
      [...(basis?.asyncBoundaries ?? [])].map(([key, value]) => [key, { ...value }]),
    ),
    errorBoundaries: new Map(basis?.errorBoundaries),
    addTargets(root, skip) {
      const pending = [root];
      const openRanges = new Map<Node, string[]>();

      while (pending.length) {
        const node = pending.pop()!;

        if (node === skip) continue;
        claim.nativeRoots.set(node, root);

        if (node.nodeType === 1) {
          const element = node as Element;
          const key = element.getAttribute("data-hesperia-key");

          if (key !== null) {
            if (elements.has(key)) return claimFault("Duplicate keyed element marker");
            elements.set(key, element);
          }

          if (
            element.namespaceURI === "http://www.w3.org/1999/xhtml" &&
            element.localName === "template"
          )
            pending.push((element as HTMLTemplateElement).content);
        } else if (node.nodeType === 8) {
          const comment = node as Comment;
          const opening = /^hesperia:(text|child):(.+)$/s.exec(comment.data);
          const closing = /^\/hesperia:(text|child):(.+)$/s.exec(comment.data);

          if (opening) {
            const key = `${opening[1]}:${opening[2]}`;

            if (starts.has(key)) return claimFault("Duplicate keyed range marker");
            starts.set(key, comment);
            const parent = comment.parentNode;

            if (!parent) return claimFault("A native range marker has no actual parent");
            const stack = openRanges.get(parent) ?? [];

            stack.push(key);
            openRanges.set(parent, stack);
          } else if (closing) {
            const key = `${closing[1]}:${closing[2]}`;
            const start = starts.get(key);
            const parent = comment.parentNode;

            if (
              !parent ||
              openRanges.get(parent)?.pop() !== key ||
              !start ||
              start.parentNode !== parent ||
              ranges.has(key)
            )
              return claimFault("Invalid keyed range marker");

            ranges.set(key, { start, end: comment });
          }
        }

        for (let index = node.childNodes.length - 1; index >= 0; index--)
          pending.push(node.childNodes.item(index)!);
      }

      if (starts.size !== ranges.size || [...openRanges.values()].some((stack) => stack.length))
        return claimFault("Incomplete or crossing keyed range marker");
    },
    resume: () => claimFault("No generated occurrence dispatch is installed"),
    componentSlot: () => claimFault("No generated component slot dispatch is installed"),
    structuralRegion: () => claimFault("No source-bound structural dispatch is installed"),
    nativeOwner: () => claimFault("No actual native Owner issuer is installed"),
  };

  if (!basis) claim.addTargets(target);
  return claim;
}

function resolveClaimSegments(
  claim: ResumeClaim,
  references: readonly NativeRangeSegmentReference[],
): ClaimRange {
  const segments = references.map((reference) => {
    const range = claim.ranges.get("child:" + reference.key);

    if (!range || !range.start.parentNode || range.start.parentNode !== range.end.parentNode)
      return claimFault("A physical segment has no exact same-parent native range");

    let parentPath = reference.parentPath ?? [];
    let parent: Node | undefined =
      reference.parentKey === null
        ? claim.nativeRoots.get(range.start)
        : claim.elements.get(reference.parentKey);
    const enclosingRange =
      reference.parentKey === null ? undefined : claim.ranges.get("child:" + reference.parentKey);

    if (enclosingRange) {
      const enclosingParent = enclosingRange.start.parentNode;

      if (parent || !enclosingParent || enclosingRange.end.parentNode !== enclosingParent)
        return claimFault("A physical segment has an ambiguous or split parent range");

      const [childIndex, ...remainingPath] = parentPath;

      if (childIndex === undefined) {
        if (
          range.start.parentNode !== enclosingParent ||
          (enclosingRange.start.compareDocumentPosition(range.start) & 4) === 0 ||
          (range.end.compareDocumentPosition(enclosingRange.end) & 4) === 0
        )
          return claimFault("A physical segment exceeds its parent range");

        parent = enclosingParent;
      } else {
        if (childIndex === "content") return claimFault("A parent range has no template content");
        parent = enclosingRange.start.nextSibling ?? undefined;

        for (let index = 0; parent && parent !== enclosingRange.end && index < childIndex; index++)
          parent = parent.nextSibling ?? undefined;

        if (!parent || parent === enclosingRange.end)
          return claimFault("A parent range path exceeds its native content");
      }

      parentPath = remainingPath;
    }

    if (!parent) return claimFault("A physical segment parent is absent from its actual target");

    for (const step of parentPath) {
      if (step === "content") {
        if (
          parent.nodeType !== 1 ||
          (parent as Element).namespaceURI !== "http://www.w3.org/1999/xhtml" ||
          (parent as Element).localName !== "template"
        )
          return claimFault("Invalid template-content parent edge");

        parent = (parent as HTMLTemplateElement).content;
      } else parent = parent.childNodes.item(step) ?? undefined;

      if (!parent) return claimFault("A physical parent path has no actual native target");
    }

    if (range.start.parentNode !== parent || range.end.parentNode !== parent)
      return claimFault("A physical segment differs from its recorded native parent");

    return { ordinal: reference.ordinal, parent, start: range.start, end: range.end };
  });

  for (let index = 1; index < segments.length; index++) {
    const previous = segments[index - 1]!;
    const current = segments[index]!;
    const position = previous.end.compareDocumentPosition(current.start);

    if ((position & 1) !== 0 || (position & 4) === 0)
      return claimFault("A logical range has overlapping or reordered native segments");
  }

  return { start: segments[0]!.start, end: segments[segments.length - 1]!.end, segments };
}

function registerClaimSegmentRange(
  claim: ResumeClaim,
  key: string,
  references: readonly NativeRangeSegmentReference[],
): ClaimRange {
  const range = resolveClaimSegments(claim, references);
  const prior = claim.logicalRanges.get("child:" + key);

  if (prior) {
    if (
      !prior.segments ||
      prior.segments.length !== range.segments!.length ||
      prior.segments.some((segment, index) => {
        const current = range.segments![index]!;

        return (
          segment.start !== current.start ||
          segment.end !== current.end ||
          segment.parent !== current.parent
        );
      })
    )
      return claimFault("A logical native address was rebound to different segments");

    return prior;
  }

  claim.logicalRanges.set("child:" + key, range);
  return range;
}

interface ResumeClaimElementInventoryEntry {
  readonly key: string;
  readonly node: Element;
  readonly path: readonly Node[];
  readonly previousSibling: Node | null;
  readonly nextSibling: Node | null;
}

interface ResumeClaimRangeInventoryEntry {
  readonly key: string;
  readonly start: Comment;
  readonly end: Comment;
  readonly startPath: readonly Node[];
  readonly endPath: readonly Node[];
  readonly previousSibling: Node | null;
  readonly nextSibling: Node | null;
  readonly nodes: readonly Node[];
}

interface ResumeClaimInventory {
  readonly elements: readonly ResumeClaimElementInventoryEntry[];
  readonly starts: readonly { readonly key: string; readonly node: Comment }[];
  readonly ranges: readonly ResumeClaimRangeInventoryEntry[];
}

function claimNodePath(node: Node): readonly Node[] {
  const path: Node[] = [];

  for (let current: Node | null = node; current; current = current.parentNode) path.push(current);
  return Object.freeze(path);
}

function claimRangeNodes(range: ClaimRange): readonly Node[] {
  const nodes: Node[] = [];

  for (let current: Node | null = range.start; current; current = current.nextSibling) {
    nodes.push(current);
    if (current === range.end) return Object.freeze(nodes);
  }

  return claimFault("A claimed native range no longer has an ordered end marker");
}

function snapshotResumeClaimInventory(claim: ResumeClaim): ResumeClaimInventory {
  const elements: ResumeClaimElementInventoryEntry[] = [];

  for (const [key, node] of claim.elements)
    elements.push(
      Object.freeze({
        key,
        node,
        path: claimNodePath(node),
        previousSibling: node.previousSibling,
        nextSibling: node.nextSibling,
      }),
    );

  const starts: { readonly key: string; readonly node: Comment }[] = [];

  for (const [key, node] of claim.starts) starts.push(Object.freeze({ key, node }));
  const ranges: ResumeClaimRangeInventoryEntry[] = [];

  for (const [key, range] of claim.ranges)
    ranges.push(
      Object.freeze({
        key,
        start: range.start,
        end: range.end,
        startPath: claimNodePath(range.start),
        endPath: claimNodePath(range.end),
        previousSibling: range.start.previousSibling,
        nextSibling: range.end.nextSibling,
        nodes: claimRangeNodes(range),
      }),
    );

  return Object.freeze({
    elements: Object.freeze(elements),
    starts: Object.freeze(starts),
    ranges: Object.freeze(ranges),
  });
}

function sameClaimNodePath(node: Node, path: readonly Node[]): boolean {
  let current: Node | null = node;

  for (let index = 0; index < path.length; index++) {
    if (current !== path[index]) return false;
    current = current.parentNode;
  }

  return current === null;
}

function assertResumeClaimInventoryCurrent(
  target: Element,
  claim: ResumeClaim,
  expected: ResumeClaimInventory,
  checkHead: boolean,
  expectedHead: HTMLHeadElement | null,
): void {
  if (checkHead && target.ownerDocument.head !== expectedHead)
    return claimFault("The ordinary resume head target changed during source preparation");

  const current = indexClaim(target);

  if (checkHead && expectedHead && !target.contains(expectedHead))
    current.addTargets(expectedHead, expectedHead.contains(target) ? target : undefined);

  if (
    claim.elements.size !== expected.elements.length ||
    claim.starts.size !== expected.starts.length ||
    claim.ranges.size !== expected.ranges.length ||
    current.elements.size !== expected.elements.length ||
    current.starts.size !== expected.starts.length ||
    current.ranges.size !== expected.ranges.length
  )
    return claimFault("The ordinary native claim inventory changed during source preparation");

  for (let index = 0; index < expected.elements.length; index++) {
    const entry = expected.elements[index]!;
    const node = current.elements.get(entry.key);

    if (
      claim.elements.get(entry.key) !== entry.node ||
      node !== entry.node ||
      !sameClaimNodePath(node, entry.path) ||
      node.previousSibling !== entry.previousSibling ||
      node.nextSibling !== entry.nextSibling
    )
      return claimFault(
        "A claimed native element changed identity or position during source preparation",
      );
  }

  for (let index = 0; index < expected.starts.length; index++) {
    const entry = expected.starts[index]!;

    if (claim.starts.get(entry.key) !== entry.node || current.starts.get(entry.key) !== entry.node)
      return claimFault("A claimed native range start changed identity during source preparation");
  }

  for (let index = 0; index < expected.ranges.length; index++) {
    const entry = expected.ranges[index]!;
    const range = current.ranges.get(entry.key);

    if (
      claim.ranges.get(entry.key)?.start !== entry.start ||
      claim.ranges.get(entry.key)?.end !== entry.end ||
      !range ||
      range.start !== entry.start ||
      range.end !== entry.end ||
      !sameClaimNodePath(entry.start, entry.startPath) ||
      !sameClaimNodePath(entry.end, entry.endPath) ||
      entry.start.previousSibling !== entry.previousSibling ||
      entry.end.nextSibling !== entry.nextSibling
    )
      return claimFault(
        "A claimed native range changed identity or position during source preparation",
      );

    const nodes = claimRangeNodes(range);

    if (nodes.length !== entry.nodes.length)
      return claimFault(
        "A claimed native range changed its ordered nodes during source preparation",
      );

    for (let nodeIndex = 0; nodeIndex < entry.nodes.length; nodeIndex++)
      if (nodes[nodeIndex] !== entry.nodes[nodeIndex])
        return claimFault(
          "A claimed native range changed its ordered nodes during source preparation",
        );
  }
}

/** @internal Whether generated native operations are attaching an existing response. */
export function isClaiming(owner: Owner): boolean {
  return claims.has(owner.context);
}

/** @internal Locate one keyed native element; no tree comparison or native write occurs. */
export function claimElement(owner: Owner, key: string): Element {
  const claim = claims.get(owner.context);
  const node = claim?.elements.get(key);

  if (!claim || !node || claim.claimed.has(node))
    return claimFault("A required keyed element is absent or already claimed");

  claim.claimed.add(node);

  claim.attachments.push(() => owner.nodes.add(node));

  return node;
}

/** @internal Locate a generated text/child range without constructing replacement nodes. */
export function claimRange(owner: Owner, kind: "text" | "child", key: string): ClaimRange {
  const claim = claims.get(owner.context);
  const range = claim?.logicalRanges.get(`${kind}:${key}`) ?? claim?.ranges.get(`${kind}:${key}`);

  if (!claim || !range || claim.claimed.has(range.start))
    return claimFault("A required keyed range is absent or already claimed");

  const segments = range.segments ?? [
    { ordinal: 0, parent: range.start.parentNode!, start: range.start, end: range.end },
  ];

  if (segments.some((segment) => claim.claimed.has(segment.start)))
    return claimFault("A required physical segment is already claimed");

  for (const segment of segments) claim.claimed.add(segment.start);

  claim.attachments.push(() => {
    for (const segment of segments) {
      if (segment.start.parentNode !== segment.end.parentNode || !segment.start.parentNode)
        return claimFault("A claimed physical segment lost its actual parent");

      let node: Node | null = segment.start;

      while (node) {
        owner.nodes.add(node);
        if (node === segment.end) break;
        node = node.nextSibling;
      }

      if (node !== segment.end)
        return claimFault("A claimed physical segment lost its ordered end");
    }
  });

  return range;
}

function registerAsyncBoundaryClaim(
  claim: ResumeClaim,
  owners: ReadonlyMap<string, Owner>,
  entry: AsyncBoundaryClaimV1,
): void {
  const { descriptor, parentOwner, boundaryOwner, loadingOwner, contentOwner, range } = entry;
  const identity = JSON.stringify([parentOwner.identity, descriptor.slot]);
  const claimed =
    claim.logicalRanges.get(`child:${descriptor.key}`) ??
    claim.ranges.get(`child:${descriptor.key}`);

  if (
    !descriptor.ownerId ||
    !descriptor.slot ||
    !descriptor.key ||
    owners.get(parentOwner.identity) !== parentOwner ||
    owners.get(boundaryOwner.identity) !== boundaryOwner ||
    owners.get(loadingOwner.identity) !== loadingOwner ||
    owners.get(contentOwner.identity) !== contentOwner ||
    descriptor.ownerId !== boundaryOwner.identity ||
    boundaryOwner.parent !== parentOwner ||
    boundaryOwner.identity !== `${parentOwner.identity}/${descriptor.slot}` ||
    descriptor.key !== resumeNodeKey(boundaryOwner, descriptor.slot) ||
    loadingOwner.parent !== boundaryOwner ||
    contentOwner.parent !== boundaryOwner ||
    loadingOwner === contentOwner ||
    !claimed ||
    claimed.start !== range.start ||
    claimed.end !== range.end ||
    !claim.claimed.has(range.start) ||
    (entry.selected !== "loading" && entry.selected !== "content") ||
    claim.asyncBoundaries.has(identity)
  )
    return claimFault("An async boundary has conflicting actual Owner or range authority");

  claim.asyncBoundaries.set(identity, { entry, consumed: false });
}

function registerErrorBoundaryClaim(
  claim: ResumeClaim,
  owners: ReadonlyMap<string, Owner>,
  entry: ErrorBoundaryClaimV1,
): void {
  const { descriptor, parentOwner, boundaryOwner, range } = entry;
  const identity = JSON.stringify([parentOwner.identity, descriptor.slot]);
  const claimed =
    claim.logicalRanges.get(`child:${descriptor.key}`) ??
    claim.ranges.get(`child:${descriptor.key}`);
  const selectedOwner = entry.selected === "content" ? entry.contentOwner : entry.errorOwner;

  if (
    !descriptor.ownerId ||
    !descriptor.slot ||
    !descriptor.key ||
    owners.get(parentOwner.identity) !== parentOwner ||
    owners.get(boundaryOwner.identity) !== boundaryOwner ||
    owners.get(selectedOwner.identity) !== selectedOwner ||
    descriptor.ownerId !== boundaryOwner.identity ||
    boundaryOwner.parent !== parentOwner ||
    boundaryOwner.identity !== `${parentOwner.identity}/${descriptor.slot}` ||
    descriptor.key !== resumeNodeKey(boundaryOwner, descriptor.slot) ||
    selectedOwner.parent !== boundaryOwner ||
    selectedOwner.context !== boundaryOwner.context ||
    selectedOwner.identity !==
      `${boundaryOwner.identity}/${entry.selected === "content" ? "content" : "error"}` ||
    !claimed ||
    claimed.start !== range.start ||
    claimed.end !== range.end ||
    !claim.claimed.has(range.start) ||
    claim.errorBoundaries.has(identity) ||
    (entry.selected === "error" && entry.failure.present !== true)
  )
    return claimFault(
      "An error boundary has conflicting actual Owner, failure, or range authority",
    );

  claim.errorBoundaries.set(identity, entry);
}

/** @internal Select a published Channel or an awaited route Query during activation. */
export function pendingScalarActivation(owner: Owner): ResumeClaim["scalarActivation"] {
  const activation = claims.get(owner.context)?.scalarActivation;

  if (!activation) return undefined;

  return (activation.query ? hasResumedQueryCalls(owner) : hasPageChannelCalls(owner))
    ? activation
    : undefined;
}

/** @internal Defer behavior attachment until every required address has been claimed. */
export function afterClaim(owner: Owner, attach: () => void): void {
  const claim = claims.get(owner.context);

  if (!claim) return claimFault("No response claim is active");

  claim.attachments.push(attach);
}

/** @internal Resume an existing child occurrence selected by generated parent output. */
export function claimComponentOccurrence(
  owner: Owner,
  identity: string,
  descriptor: ComponentResumeDescriptor,
): Rendered {
  const claim = claims.get(owner.context);

  if (!claim) return claimFault("No response claim is active");

  return claim.resume(identity, descriptor);
}

/**
 * Claim one recorded component at its canonical parent slot without evaluating
 * its factory, incoming props or authored key expression again.
 */
export function claimComponentSlot(owner: Owner, canonicalSlot: string): Rendered {
  owner.assertActive();

  const claim = claims.get(owner.context);

  if (!claim) return claimFault("No response claim is active");

  return claim.componentSlot(owner, canonicalSlot);
}

/** @internal Consume the actual staged Owner from a generated native constructor. */
export function claimNativeOwner(parent: Owner, identity: string): Owner {
  const claim = claims.get(parent.context);

  if (!claim) return claimFault("No active native constructor claim exists");
  parent.assertActive();
  return claim.nativeOwner(parent, identity);
}

/** @internal Adopt only a region joined to this actual continuation's issued site. */
export function claimStructuralRegion(
  parent: Owner,
  slot: string,
  site: StructuralSiteBinding,
): ClaimedStructuralRegion {
  const claim = claims.get(parent.context);

  if (!claim) return claimFault("No response claim is active for a structural site");
  readStructuralSiteBinding(site, parent);
  return claim.structuralRegion(parent, slot, site);
}

function resumeDescriptorField(value: ComponentResumeDescriptor, name: string): unknown {
  let object: object | null = value;

  while (object) {
    const field = Object.getOwnPropertyDescriptor(object, name);

    if (field) {
      if (!("value" in field)) return claimFault("A resume descriptor requires data fields");

      return field.value;
    }

    object = Object.getPrototypeOf(object) as object | null;
  }

  return undefined;
}

function validateStructuralRecords(
  component: ComponentResumeRecord,
  supplied: readonly StructuralRegionResumeRecord[] | undefined = component.structuralRegions,
): readonly StructuralRegionResumeRecord[] {
  if (supplied === undefined) return [];
  const regions = array(supplied);
  const ids = new Set<string>();

  for (const value of regions) {
    const region = record(value);

    if (
      region.sourceOwnerId !== component.owner ||
      region.continuationId !== component.continuationId ||
      !Array.isArray(region.ancestry) ||
      !region.ancestry.every((identity: unknown) => typeof identity === "string") ||
      typeof region.parentOwnerId !== "string" ||
      typeof region.ownerId !== "string" ||
      typeof region.slot !== "string" ||
      !region.slot ||
      typeof region.occurrence !== "string" ||
      !region.occurrence ||
      (region.kind !== "list" && region.kind !== "conditional") ||
      region.slot !== region.kind + ":" + region.occurrence ||
      region.ownerId !== region.parentOwnerId + "/" + region.slot ||
      ids.has(region.ownerId) ||
      !Number.isSafeInteger(region.revision) ||
      (region.revision as number) < 0
    )
      return claimFault("Invalid source-bound structural region identity");

    ids.add(region.ownerId);
    const items = array(region.items);
    const keys = new Set<string>();
    const itemOwners = new Set<string>();

    for (const value of items) {
      const item = record(value);

      if (
        typeof item.keyId !== "string" ||
        !item.keyId ||
        typeof item.ownerId !== "string" ||
        item.ownerId !== region.ownerId + "/" + item.keyId ||
        keys.has(item.keyId) ||
        itemOwners.has(item.ownerId) ||
        typeof item.slot !== "string" ||
        !item.slot ||
        (item.kind !== "native" && item.kind !== "component") ||
        (item.kind === "native"
          ? typeof item.factorySlot !== "string" || item.componentId !== undefined
          : typeof item.componentId !== "string" || item.factorySlot !== undefined)
      )
        return claimFault("Invalid or duplicate structural item identity");

      if (item.keyId !== "single") {
        let key: unknown;

        try {
          key = JSON.parse(item.keyId);
        } catch {
          return claimFault("Invalid canonical structural key");
        }

        if (
          !Array.isArray(key) ||
          key.length !== 2 ||
          (key[0] === "string"
            ? typeof key[1] !== "string"
            : key[0] !== "number" || typeof key[1] !== "number" || !Number.isFinite(key[1])) ||
          JSON.stringify(key) !== item.keyId
        )
          return claimFault("Invalid canonical structural key");
      } else if (region.kind === "list")
        return claimFault("A list item requires its actual canonical key");

      keys.add(item.keyId);
      itemOwners.add(item.ownerId);
    }

    const segmentKeys = new Set<string>();
    const ordinals = new Map<string, number>();
    let previousOrder = -1;

    for (const value of array(region.segments)) {
      const segment = record(value);

      if (
        typeof segment.key !== "string" ||
        segmentKeys.has(segment.key) ||
        typeof segment.ownerId !== "string" ||
        !(segment.parentKey === null || typeof segment.parentKey === "string") ||
        !Number.isSafeInteger(segment.depth) ||
        (segment.depth as number) < 0 ||
        !Number.isSafeInteger(segment.order) ||
        (segment.order as number) < previousOrder ||
        typeof segment.logicalKey !== "string" ||
        !segment.logicalKey ||
        (segment.kind !== "item" && segment.kind !== "range" && segment.kind !== "empty") ||
        (segment.kind === "empty"
          ? items.length !== 0 || segment.ownerId !== region.ownerId || segment.itemKeyId !== null
          : segment.kind === "item"
            ? typeof segment.itemKeyId !== "string" ||
              !keys.has(segment.itemKeyId) ||
              segment.ownerId !== region.ownerId + "/" + segment.itemKeyId
            : !(
                segment.itemKeyId === null ||
                (typeof segment.itemKeyId === "string" && keys.has(segment.itemKeyId))
              ))
      )
        return claimFault("Invalid structural segment placement");

      const ordinal = ordinals.get(segment.logicalKey) ?? 0;

      if (segment.ordinal !== ordinal)
        return claimFault("Noncontiguous structural segment ordinals");

      ordinals.set(segment.logicalKey, ordinal + 1);
      previousOrder = segment.order as number;
      segmentKeys.add(segment.key);
    }

    if (
      !segmentKeys.size ||
      items.some(
        (value) =>
          !array(region.segments).some((candidate) => {
            const segment = record(candidate);

            return (
              segment.kind === "item" &&
              segment.ownerId === (value as StructuralItemResumeRecord).ownerId
            );
          }),
      )
    )
      return claimFault("A structural region omitted an actual item or empty insertion segment");
  }

  return regions as readonly StructuralRegionResumeRecord[];
}

function componentRecords(value: unknown): readonly ComponentResumeRecord[] {
  const records = array(value);

  for (const input of records) {
    const component = record(input);

    if (
      typeof component.owner !== "string" ||
      !(component.parent === null || typeof component.parent === "string") ||
      typeof component.componentId !== "string" ||
      typeof component.continuationId !== "string" ||
      !Array.isArray(component.ancestry) ||
      !component.ancestry.every((identity: unknown) => typeof identity === "string")
    )
      return claimFault("Invalid component occurrence record");

    validateStructuralRecords(component as unknown as ComponentResumeRecord);
    const captureIds = new Set<string>();

    for (const input of array(component.captures)) {
      const capture = record(input);

      if (
        typeof capture.id !== "string" ||
        captureIds.has(capture.id) ||
        !["value", "state", "props"].includes(capture.kind as string)
      )
        return claimFault("Invalid component capture record");

      captureIds.add(capture.id);
    }

    for (const input of array(component.effects)) {
      const effect = record(input);

      if (
        typeof effect.id !== "string" ||
        typeof effect.owner !== "string" ||
        effect.owner !== component.owner ||
        !Array.isArray(effect.captures)
      )
        return claimFault("Invalid component effect record");
    }
  }

  return records as unknown as readonly ComponentResumeRecord[];
}

/**
 * Synchronous compatibility form of resumeServerTree. Attach generated continuations
 * without calling a component factory; a rejected candidate preserves server DOM.
 */
export function resumeServerTreeSync(
  target: Element,
  snapshot: ServerResumeRecord,
  descriptors: readonly (ComponentResumeDescriptor | Function)[],
  options: MountOptions & {
    /** @internal Complete resolved policy supplied by a generated resume entry. */
    readonly projectPolicy?: CompiledProjectPolicy;
  } = {},
): MountedApplication {
  const prepared = prepareResumeTree(target, snapshot, descriptors, options);

  prepared.activate();

  return {
    dispose: (reason) => prepared.root.owner.dispose(reason),
    disposeSync: (reason) => prepared.root.owner.disposeSync(reason),
    settled: () => prepared.root.context.scheduler.settled(),
  };
}

/**
 * Prepare and activate an ordinary resume asynchronously.
 */
export async function resumeServerTree(
  target: Element,
  snapshot: ServerResumeRecord,
  descriptors: readonly (ComponentResumeDescriptor | Function)[],
  options: MountOptions & {
    /** @internal Complete resolved policy supplied by a generated resume entry. */
    readonly projectPolicy?: CompiledProjectPolicy;
  } = {},
): Promise<MountedApplication> {
  const prepared = await prepareResumeTreeCore(
    target,
    snapshot,
    descriptors,
    options,
    undefined,
    true,
  );

  prepared.activate();
  return {
    dispose: (reason) => prepared.root.owner.dispose(reason),
    disposeSync: (reason) => prepared.root.owner.disposeSync(reason),
    settled: () => prepared.root.context.scheduler.settled(),
  };
}

/** @internal Candidate-only claim shared by generic resume and filesystem adoption. */
export interface NativeResumeOwnerRecord {
  readonly owner: string;
  readonly parent: string | null;
  readonly ancestry: readonly string[];
}

export interface ProgressiveResumeOwnerRecordV1 {
  /** Stable identity of the actual component Owner. */
  readonly owner: string;
  /** Actual parent component identity, if the root is null. */
  readonly parent: string | null;
  /** Ordered actual Owner identities from the runtime root. */
  readonly ancestry: readonly string[];
  /** Compiled component identity proven by the resume descriptor. */
  readonly componentId: string;
}

/** @internal Candidate-only claim shared by generic resume and filesystem adoption. */
export interface PreparedResumeTree {
  readonly root: RuntimeRoot;
  readonly observationCohort: PassiveQueryObservationCohort | undefined;
  readonly owners: ReadonlyMap<string, Owner>;
  readonly outputs: ReadonlyMap<string, Rendered>;
  readonly records: readonly ComponentResumeRecord[];
  /** Candidate-bound native and component reference resolution. */
  readonly references: RenderReferenceResolver;
  /** Claim one actual keyed child range owned by the active candidate. */
  range(owner: Owner, key: string): ClaimRange;
  /** Test for a keyed child range already present in the active native inventory. */
  hasRange(owner: Owner, key: string): boolean;
  /** Fork the real claim bookkeeping while retaining every published native and Owner identity. */
  prepareProgressiveCandidate(): PreparedProgressiveClaimCandidate;
  /** Add only the parsed nodes from a digest-verified fulfilled template. */
  indexProgressiveRegion(region: DocumentFragment): void;
  /** Register an actual async-boundary host before its compiler continuation runs. */
  registerAsyncBoundary(entry: AsyncBoundaryClaimV1): void;
  /** Register real progressive async-boundary hosts after their Owners are created. */
  registerProgressiveAsyncBoundary(entry: AsyncBoundaryClaimV1): void;
  /** Consume one exact registered boundary for filesystem host restoration. */
  takeAsyncBoundary(parent: Owner, slot: string): AsyncBoundaryClaimV1;
  /** Read the exact claim after its one-use continuation or filesystem take consumed it. */
  peekAsyncBoundary(parent: Owner, slot: string): AsyncBoundaryClaimV1;
  /** Reject a route commit while any captured boundary host remains unclaimed. */
  assertNoUnclaimedAsyncBoundaries(): void;
  /** Register one exact error-boundary host before its resumed descendants run. */
  registerErrorBoundary(entry: ErrorBoundaryClaimV1): void;
  /** Register a newly delivered error host under the active progressive claim. */
  registerProgressiveErrorBoundary(entry: ErrorBoundaryClaimV1): void;
  /** Consume one exact registered error-boundary host. */
  takeErrorBoundary(parent: Owner, slot: string): ErrorBoundaryClaimV1;
  /** Reject a route commit while any captured error-boundary host remains unclaimed. */
  assertNoUnclaimedErrorBoundaries(): void;
  /** Stage actual component Owners before decoding recipes that reference them. */
  createProgressiveOwners(records: readonly ProgressiveResumeOwnerRecordV1[]): readonly Owner[];
  stageNativeOwners(records: readonly NativeResumeOwnerRecord[]): readonly Owner[];
  stageNativeLayouts(records: readonly NativeLayoutRangeResumeRecord[]): void;
  registerStructuralSources(sources: readonly StructuralSourceAddendum[]): void;
  setStructuralRestoreContext(
    restore: NonNullable<RouteClaimSetup["restoreStructuralInstance"]>,
  ): void;
  /** Construct all incoming sources without executing their continuation. */
  prepareProgressiveComponents(
    records: readonly ComponentResumeRecord[],
    prepare?: (
      owner: Owner,
      record: ComponentResumeRecord,
      descriptor: ComponentResumeDescriptor,
      observationCohort: PassiveQueryObservationCohort | undefined,
    ) => void,
    input?: ResumePreparedSourceInput,
  ): readonly Owner[] | Promise<readonly Owner[]>;
  /** Prepare genuine async controls from the actual registered claims and generated structure phase. */
  prepareProgressiveStructure(): void;
  /** Resume newly delivered records after their native references have been indexed. */
  resumeProgressiveComponents(
    records: readonly ComponentResumeRecord[],
    prepare?: (
      owner: Owner,
      record: ComponentResumeRecord,
      descriptor: ComponentResumeDescriptor,
      observationCohort: PassiveQueryObservationCohort | undefined,
    ) => void,
  ): readonly Owner[];
  /** Attach only this frame's pending native addresses to its staged Owners. */
  attachProgressive(): void;
  attach(): void;
  activate(): void;
  rollback(reason?: unknown): void;
}

/** A captured server async-boundary host whose browser Owners and range are reconstructed during claim. */
export interface AsyncBoundaryHostRecordV1 {
  /** Exact server-captured boundary identity and keyed child range. */
  readonly boundary: { readonly ownerId: string; readonly slot: string; readonly key: string };
  /** Identity of the actual parent Owner that invokes the compiled boundary. */
  readonly parentOwnerId: string;
  /** Identity of the boundary's actual loading-view Owner. */
  readonly loadingOwnerId: string;
  /** Identity of the boundary's actual content-view Owner. */
  readonly contentOwnerId: string;
  /** View selected by the settled server render. */
  readonly selected: "loading" | "content";
}

/** @internal Authenticated existing range and Owners for one async-boundary host. */
export interface AsyncBoundaryClaimV1 {
  /** Exact server-captured boundary identity and keyed child range. */
  readonly descriptor: AsyncBoundaryHostRecordV1["boundary"];
  /** Actual parent Owner whose compiled continuation invokes the boundary. */
  readonly parentOwner: Owner;
  /** Actual boundary Owner reconstructed for the captured server identity. */
  readonly boundaryOwner: Owner;
  /** Actual loading-view Owner reconstructed for the captured server identity. */
  readonly loadingOwner: Owner;
  /** Actual content-view Owner reconstructed for the captured server identity. */
  readonly contentOwner: Owner;
  /** Exact native start and end markers claimed for this boundary. */
  readonly range: ClaimRange;
  /** View explicitly selected by the captured server render. */
  readonly selected: "loading" | "content";
}

/** Exact server selection carried by complete and progressive route claims. */
export type ErrorBoundaryHostRecordV1 = ProgressiveErrorBoundarySelectionV1;

/** Presence is separate from value because `undefined` is a valid captured failure. */
export interface CapturedBoundaryFailureV1 {
  readonly present: true;
  readonly value: unknown;
}

function captureBoundaryFailure(value: unknown): CapturedBoundaryFailureV1 {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return claimFault("A selected error boundary has no own failure record");

  const prototype = Object.getPrototypeOf(value);
  const keys = Reflect.ownKeys(value);

  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length !== 2 ||
    keys[0] === undefined ||
    keys[1] === undefined ||
    !keys.includes("present") ||
    !keys.includes("value")
  )
    return claimFault("A selected error boundary failure record is not exact");

  const present = Object.getOwnPropertyDescriptor(value, "present");
  const failure = Object.getOwnPropertyDescriptor(value, "value");

  if (
    !present ||
    !("value" in present) ||
    present.value !== true ||
    !failure ||
    !("value" in failure)
  )
    return claimFault("A selected error boundary failure must be present own data");

  return Object.freeze({ present: true, value: failure.value });
}

/** @internal Authenticated existing range and Owners for one error-boundary host. */
export type ErrorBoundaryClaimV1 =
  | {
      /** Exact server-captured boundary identity and keyed child range. */
      readonly descriptor: ErrorBoundaryHostRecordV1["boundary"];
      /** Actual parent Owner whose route/component continuation owns this boundary. */
      readonly parentOwner: Owner;
      /** Actual boundary Owner reconstructed for the captured identity. */
      readonly boundaryOwner: Owner;
      /** Actual content Owner selected by the server. */
      readonly contentOwner: Owner;
      /** Exact native start and end markers claimed for this boundary. */
      readonly range: ClaimRange;
      /** The server retained the ordinary content view. */
      readonly selected: "content";
    }
  | {
      /** Exact server-captured boundary identity and keyed child range. */
      readonly descriptor: ErrorBoundaryHostRecordV1["boundary"];
      /** Actual parent Owner whose route/component continuation owns this boundary. */
      readonly parentOwner: Owner;
      /** Actual boundary Owner reconstructed for the captured identity. */
      readonly boundaryOwner: Owner;
      /** Actual fallback Owner selected by the server. */
      readonly errorOwner: Owner;
      /** Exact decoded mapped failure, including a present `undefined` value. */
      readonly failure: CapturedBoundaryFailureV1;
      /** Exact native start and end markers claimed for this boundary. */
      readonly range: ClaimRange;
      /** The server selected the real fallback view. */
      readonly selected: "error";
    };

/** Values available to a route before any resumed component continuation runs. */
export interface RouteResumeBeforeResumeV1 {
  /** The exact active runtime root for this claim. */
  readonly root: RuntimeRoot;
  /** Actual Owner identities reconstructed from the admitted graph. */
  readonly owners: ReadonlyMap<string, Owner>;
  /** Decoded component records that will be resumed after this callback. */
  readonly records: readonly ComponentResumeRecord[];
  /** Consume one admitted async host before its descendants are resumed. */
  readonly takeAsyncBoundary: (parent: Owner, slot: string) => AsyncBoundaryClaimV1;
  /** Consume one admitted error host before its descendants are resumed. */
  readonly takeErrorBoundary: (parent: Owner, slot: string) => ErrorBoundaryClaimV1;
}

/** @internal Compatibility type name for progressive sidecars. */
export type ProgressiveAsyncBoundaryClaim = AsyncBoundaryClaimV1;

function registeredAsyncBoundary(
  claim: ResumeClaim,
  parent: Owner,
  slot: string,
): RegisteredAsyncBoundaryClaimV1 {
  const identity = JSON.stringify([parent.identity, slot]);
  const registered = claim.asyncBoundaries.get(identity);

  if (!registered) return claimFault("A resumed async boundary has no admitted exact range");
  const { entry } = registered;

  if (
    entry.parentOwner !== parent ||
    entry.descriptor.slot !== slot ||
    entry.boundaryOwner.parent !== parent ||
    entry.boundaryOwner.identity !== `${parent.identity}/${slot}`
  )
    return claimFault("A resumed async boundary has another actual parent or slot");

  return registered;
}

function takeRegisteredAsyncBoundary(
  claim: ResumeClaim,
  parent: Owner,
  slot: string,
): AsyncBoundaryClaimV1 {
  const registered = registeredAsyncBoundary(claim, parent, slot);

  if (registered.consumed) return claimFault("A resumed async boundary claim was already consumed");
  registered.consumed = true;
  return registered.entry;
}

function peekRegisteredAsyncBoundary(
  claim: ResumeClaim,
  parent: Owner,
  slot: string,
): AsyncBoundaryClaimV1 {
  const registered = registeredAsyncBoundary(claim, parent, slot);

  if (!registered.consumed)
    return claimFault("An async boundary claim must be consumed before it can be inspected");

  return registered.entry;
}

function hasUnconsumedAsyncBoundaries(claim: ResumeClaim): boolean {
  for (const registered of claim.asyncBoundaries.values()) if (!registered.consumed) return true;
  return false;
}

function takeRegisteredErrorBoundary(
  claim: ResumeClaim,
  parent: Owner,
  slot: string,
): ErrorBoundaryClaimV1 {
  const identity = JSON.stringify([parent.identity, slot]);
  const entry = claim.errorBoundaries.get(identity);

  if (!entry) return claimFault("A resumed error boundary has no admitted exact range");

  if (
    entry.parentOwner !== parent ||
    entry.descriptor.slot !== slot ||
    entry.boundaryOwner.parent !== parent ||
    entry.boundaryOwner.identity !== `${parent.identity}/${slot}`
  )
    return claimFault("A resumed error boundary has another actual parent or slot");

  claim.errorBoundaries.delete(identity);
  return entry;
}

/** @internal One resume continuation may consume only its exact registered boundary slot. */
export function claimAsyncBoundary(parent: Owner, slot: string): AsyncBoundaryClaimV1 | undefined {
  const claim = activeAsyncBoundaryClaims.get(parent.context);

  if (!claim || (!claim.progressive && !claim.asyncBoundariesRequired)) return undefined;
  return takeRegisteredAsyncBoundary(claim, parent, slot);
}

/** @internal Progressive-only alias retained for existing continuation callsites. */
export function claimProgressiveAsyncBoundary(
  parent: Owner,
  slot: string,
): AsyncBoundaryClaimV1 | undefined {
  const claim = activeAsyncBoundaryClaims.get(parent.context);

  if (!claim || !claim.progressive) return undefined;
  return takeRegisteredAsyncBoundary(claim, parent, slot);
}

/** @internal One exact route preparation candidate shared with its source gate. */
export interface ResumePreparationCandidate {
  readonly kind: "ordinary" | "route";
  readonly identity: object;
  readonly rootOwner: Owner;
  readonly owners: ReadonlyMap<string, Owner>;
  readonly signal: AbortSignal;
  assertCurrent(): void;
  registerDormantMutationReceiver(publish: () => void, discard: (reason: unknown) => void): void;
  enrollRetirement(original: Promise<unknown> | undefined, cleanup: Promise<unknown>): void;
}

/** @internal Source input from the same route graph arena retained by this candidate. */
export interface ResumePreparedSourceInput {
  readonly requiredTransfer: unknown;
  readonly decodeSameArena: (value: unknown) => unknown;
}

/** @internal Optional route-only gate; direct generic resume does not use it. */
export type AwaitPreparedRouteSources = (
  candidate: ResumePreparationCandidate,
  input?: ResumePreparedSourceInput,
) => Promise<void> | undefined;

/** @internal Route setup supplies its root and decodes exactly once before descriptor reads. */
export interface RouteClaimSetup {
  readonly root: RuntimeRoot;
  /** Enable exact frame-scoped async range dispatch for progressive continuations. */
  readonly progressive?: true;
  /** Present for RouteResumeCarrierV2, including an explicit empty list. */
  readonly asyncBoundaries?: readonly AsyncBoundaryHostRecordV1[];
  /** Present for RouteResumeCarrierV2, including an explicit empty list. */
  readonly errorBoundaries?: readonly ErrorBoundaryHostRecordV1[];
  /** Resolve the actual decoded fallback input for an error-selected sidecar. */
  readonly errorFailure?: (
    entry: Extract<ErrorBoundaryHostRecordV1, { readonly kind: "error" }>,
  ) => CapturedBoundaryFailureV1;
  decode(
    rendered: RenderReferenceResolver,
    owners: Map<string, Owner>,
    claimRange: (owner: Owner, key: string) => ClaimRange,
    hasClaimRange: (owner: Owner, key: string) => boolean,
    registerAsyncBoundary: (entry: AsyncBoundaryClaimV1) => void,
    stageNativeLayouts: (ranges: readonly NativeLayoutRangeResumeRecord[]) => void,
  ): readonly ComponentResumeRecord[];
  /** Candidate-specific cancellation from the current filesystem stage. */
  readonly signal?: AbortSignal;
  /** Run only after the exact route candidate constructors have prepared their sources. */
  readonly awaitPreparedSources?: AwaitPreparedRouteSources;
  /** Supply this candidate's same-arena source arguments before descriptor preparation. */
  readonly initialSourceInput?: () => ResumePreparedSourceInput | undefined;
  /** Bind route hosts after graph and Owner reconstruction, before resumed callbacks. */
  readonly beforeResume?: (prepared: RouteResumeBeforeResumeV1) => void;
  /** Finish the same raw record graph after all genuine target constructors exist. */
  readonly afterPrepare?: () => void;
  /** Read the complete route outputs after the same arena finishes materializing. */
  readonly componentOutputs?: () => unknown;
  /** Supply actual candidate input data around the generated constructor phase. */
  readonly structuralSources?: () => readonly StructuralSourceAddendum[];
  readonly prepareComponentSources?: (
    owner: Owner,
    record: ComponentResumeRecord,
    descriptor: ComponentResumeDescriptor,
    observationCohort: PassiveQueryObservationCohort | undefined,
  ) => void;
  nativeRange?(ownerId: string, key: string, range: ClaimRange): Node;
  restoreStructuralInstance?(
    owner: Owner,
    descriptor: ComponentResumeDescriptor,
    inputs: unknown,
    output: Rendered,
  ): ComponentInstance;
  beforeCommit?(): void;
}

interface ResumeTreeState {
  readonly claim: ResumeClaim;
  readonly owners: Map<string, Owner>;
  readonly resumed: Set<string>;
  readonly outputs: Map<string, Rendered>;
  readonly components: Map<string, ComponentResumeRecord>;
  readonly progressiveOwnerComponents: Map<string, string>;
  readonly projectedOutputs: Map<string, Rendered>;
  readonly projectedNative: Set<Node>;
  readonly nativeOrigins: Set<string>;
  readonly projections: {
    readonly owner: string;
    readonly slot: string;
    readonly output: Rendered;
  }[];
  readonly preparedRecords: ReadonlySet<object>;
  readonly afterPrepare: RouteClaimSetup["afterPrepare"];
  readonly attachmentCursor: number;
  readonly projectionCursor: number;
  readonly recheckSourcePopulation: () => void;
  readonly prepareLogicalCellPublication: () => () => void;
  readonly finishSourceCandidate: () => void;
  readonly revokeSourceCandidate: (reason: unknown) => void;
  readonly settleCandidateRetirements: () => Promise<void>;
}
const progressiveClaimSeeds = new WeakMap<RouteClaimSetup, ResumeTreeState>();
const progressiveClaimStates = new WeakMap<PreparedResumeTree, () => ResumeTreeState>();

/** @internal One private native/Owner claim candidate. */
export interface PreparedProgressiveClaimCandidate {
  readonly tree: PreparedResumeTree;
  recheck(): void;
  publish(): void;
  discard(reason: unknown): void | Promise<void>;
}

/** @internal Prepare constructors and real controls; continuations run only during activation. */
export function prepareResumeTree(
  target: Element,
  snapshot: Pick<ServerResumeRecord, "version" | "identity"> & { readonly graph: unknown },
  descriptors: readonly (ComponentResumeDescriptor | Function)[],
  options: MountOptions & {
    /** @internal Complete resolved policy supplied by a generated resume entry. */
    readonly projectPolicy?: CompiledProjectPolicy;
  } = {},
  route?: RouteClaimSetup,
): PreparedResumeTree {
  return prepareResumeTreeCore(
    target,
    snapshot,
    descriptors,
    options,
    route,
    false,
  ) as PreparedResumeTree;
}

/** @internal Async route-only preparation; generic resume remains synchronous. */
export function prepareResumeTreeWithSourceGate(
  target: Element,
  snapshot: Pick<ServerResumeRecord, "version" | "identity"> & { readonly graph: unknown },
  descriptors: readonly (ComponentResumeDescriptor | Function)[],
  options: MountOptions & {
    /** @internal Complete resolved policy supplied by a generated resume entry. */
    readonly projectPolicy?: CompiledProjectPolicy;
  },
  route: RouteClaimSetup & { readonly awaitPreparedSources: AwaitPreparedRouteSources },
): Promise<PreparedResumeTree> {
  const prepared = prepareResumeTreeCore(target, snapshot, descriptors, options, route, true);

  return prepared instanceof Promise ? prepared : Promise.resolve(prepared);
}

function ordinaryAsyncHosts(snapshot: object): readonly AsyncBoundaryHostRecordV1[] | undefined {
  const field = Object.getOwnPropertyDescriptor(snapshot, "asyncBoundaries");

  if (!field) return undefined;
  if (!("value" in field)) return claimFault("An ordinary async host list must be own data");

  const rows = progressiveRawSequence(field.value);

  if (!rows.length) return claimFault("An ordinary async host list cannot be empty");

  return rows.map((value) => {
    const row = progressiveRawExactRecord(value, [
      "boundary",
      "parentOwnerId",
      "loadingOwnerId",
      "contentOwnerId",
      "selected",
    ]);
    const boundary = progressiveRawExactRecord(row.boundary, ["ownerId", "slot", "key"]);
    const { ownerId, slot, key } = boundary;
    const { parentOwnerId, loadingOwnerId, contentOwnerId, selected } = row;

    if (
      typeof ownerId !== "string" ||
      typeof slot !== "string" ||
      typeof key !== "string" ||
      typeof parentOwnerId !== "string" ||
      typeof loadingOwnerId !== "string" ||
      typeof contentOwnerId !== "string" ||
      (selected !== "loading" && selected !== "content")
    )
      return claimFault("An ordinary async host has invalid identities or selection");

    return {
      boundary: { ownerId, slot, key },
      parentOwnerId,
      loadingOwnerId,
      contentOwnerId,
      selected,
    };
  });
}

function prepareResumeTreeCore(
  target: Element,
  snapshot: Pick<ServerResumeRecord, "version" | "identity"> & { readonly graph: unknown },
  descriptors: readonly (ComponentResumeDescriptor | Function)[],
  options: MountOptions & { readonly projectPolicy?: CompiledProjectPolicy },
  route: RouteClaimSetup | undefined,
  awaitSourceGate: boolean,
): PreparedResumeTree | Promise<PreparedResumeTree> {
  if (snapshot.version !== 1 || typeof snapshot.identity !== "string" || !snapshot.identity)
    return claimFault("Invalid server response identity");

  const ordinaryHosts = route ? undefined : ordinaryAsyncHosts(snapshot);
  let ordinaryTransfer: unknown;
  let ordinaryDecode: ((value: unknown) => unknown) | undefined;

  if (!route && typeof snapshot.graph === "object" && snapshot.graph !== null) {
    const field = Object.getOwnPropertyDescriptor(snapshot.graph, "requiredTransfer");

    if (field) {
      if (!("value" in field) || field.value === undefined)
        return claimFault("An ordinary Native image must be own data");

      ordinaryTransfer = field.value;
    }
  }

  if (ordinaryHosts && ordinaryTransfer === undefined)
    return claimFault("An ordinary async host requires a Native image");

  const definitions = new Map<string, ComponentResumeDescriptor>();

  for (const input of descriptors) {
    const source = typeof input === "function" ? componentResumeDescriptor(input) : input;
    const componentId = resumeDescriptorField(source, "componentId");
    const resume = resumeDescriptorField(source, "resume");
    const prepare = resumeDescriptorField(source, "prepare");
    const prepareStructure = resumeDescriptorField(source, "prepareStructure");
    const prepareStructuralSite = resumeDescriptorField(source, "prepareStructuralSite");
    const sourceUses = resumeDescriptorField(source, "sourceUses");
    const definition = resumeDescriptorField(source, "definition");

    if (
      typeof componentId !== "string" ||
      typeof resume !== "function" ||
      (prepare !== undefined && typeof prepare !== "function") ||
      (prepareStructure !== undefined && typeof prepareStructure !== "function") ||
      (prepareStructuralSite !== undefined && typeof prepareStructuralSite !== "function") ||
      (sourceUses !== undefined && !Array.isArray(sourceUses)) ||
      (definition !== undefined && typeof definition !== "function")
    )
      return claimFault("Invalid component resume descriptor");

    const descriptor: ComponentResumeDescriptor = Object.freeze({
      componentId,
      resume: resume as ComponentResumeDescriptor["resume"],
      ...(prepare === undefined
        ? {}
        : { prepare: prepare as NonNullable<ComponentResumeDescriptor["prepare"]> }),
      ...(prepareStructure === undefined
        ? {}
        : {
            prepareStructure: prepareStructure as NonNullable<
              ComponentResumeDescriptor["prepareStructure"]
            >,
          }),
      ...(prepareStructuralSite === undefined
        ? {}
        : {
            prepareStructuralSite: prepareStructuralSite as NonNullable<
              ComponentResumeDescriptor["prepareStructuralSite"]
            >,
          }),
      ...(definition === undefined ? {} : { definition }),
      ...(sourceUses === undefined
        ? {}
        : { sourceUses: sourceUses as NonNullable<ComponentResumeDescriptor["sourceUses"]> }),
    });

    if (definitions.has(descriptor.componentId)) return claimFault("Duplicate resume descriptor");

    definitions.set(descriptor.componentId, descriptor);
  }

  const basis = route ? progressiveClaimSeeds.get(route) : undefined;
  let claim = indexClaim(
    target,
    route?.progressive === true,
    route?.asyncBoundaries !== undefined || ordinaryHosts !== undefined,
    route?.errorBoundaries !== undefined,
    basis?.claim,
  );
  const checkOrdinaryClaim = !route;
  const ordinaryClaimHead =
    checkOrdinaryClaim && ordinaryTransfer !== undefined ? target.ownerDocument.head : null;

  if (
    !route &&
    ordinaryTransfer !== undefined &&
    ordinaryClaimHead &&
    !target.contains(ordinaryClaimHead)
  )
    claim.addTargets(ordinaryClaimHead, ordinaryClaimHead.contains(target) ? target : undefined);

  const ordinaryClaimInventory = checkOrdinaryClaim
    ? snapshotResumeClaimInventory(claim)
    : undefined;
  const assertClaimCurrent = (): void => {
    if (ordinaryClaimInventory)
      assertResumeClaimInventoryCurrent(
        target,
        claim,
        ordinaryClaimInventory,
        ordinaryTransfer !== undefined,
        ordinaryClaimHead,
      );
  };
  let projectedNative = new Set(basis?.projectedNative);
  const componentOutputOrigins = route?.componentOutputs ? new WeakMap<Node, string>() : undefined;
  let nativeOrigins = new Set(basis?.nativeOrigins);
  let projections: {
    readonly owner: string;
    readonly slot: string;
    readonly output: Rendered;
  }[] = basis ? [...basis.projections] : [];
  const assertResponse = (identity: string): void => {
    if (identity !== snapshot.identity)
      return claimFault("A rendered reference belongs to another response");
  };
  const renderedOutput = (
    value: unknown,
    arrays = new Set<unknown>(),
    outputOwner?: Owner,
  ): Rendered => {
    if (
      value === null ||
      value === undefined ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    )
      return value;

    if (Array.isArray(value)) {
      if (arrays.has(value)) return claimFault("A rendered array contains itself");

      arrays.add(value);

      for (const child of value) renderedOutput(child, arrays, outputOwner);

      arrays.delete(value);

      return value as readonly Rendered[];
    }

    if (typeof value === "object" && projectedNative.has(value as Node)) {
      const node = value as Node;

      if (outputOwner) {
        const origin = componentOutputOrigins?.get(node);
        let owner = origin === undefined ? undefined : owners.get(origin);

        while (owner && owner !== outputOwner) owner = owner.parent ?? undefined;
        if (!owner) return claimFault("A component output has another native Owner");
      }

      return node;
    }

    return claimFault("A rendered reference contains data that is not framework output");
  };
  const resolver: RenderReferenceResolver = {
    native(response, owner, kind, key, segments) {
      assertResponse(response);

      let address: unknown;

      try {
        address = JSON.parse(decodeURIComponent(key)) as unknown;
      } catch {
        return claimFault("A rendered native reference has an invalid generated address");
      }

      if (
        !Array.isArray(address) ||
        address.length !== 3 ||
        address[0] !== response ||
        address[1] !== owner ||
        typeof address[2] !== "string"
      )
        return claimFault("A rendered native reference has conflicting owner authority");

      nativeOrigins.add(owner);

      let node: Node | undefined;

      if (kind === "element") node = claim.elements.get(key);
      else {
        const range =
          segments === undefined
            ? (claim.logicalRanges.get(`${kind}:${key}`) ?? claim.ranges.get(`${kind}:${key}`))
            : registerClaimSegmentRange(
                claim,
                key,
                readNativeRangeSegments(segments, response, owner, kind)!,
              );

        if (range) {
          node =
            kind === "child" && route?.nativeRange
              ? route.nativeRange(owner, key, range)
              : kind === "child"
                ? claimedRangeOutput(range.start, range.end, range.segments)
                : range.start;

          if (kind === "text" && range.start.nextSibling !== range.end) {
            const text = range.start.nextSibling;

            if (text?.nodeType !== 3 || text.nextSibling !== range.end)
              return claimFault("A rendered text reference has no addressable text node");

            node = text;
          }
        }
      }

      if (!node) return claimFault("A required rendered native address is missing");
      const viewKey = JSON.stringify([response, owner, kind, key]);
      const priorView = claim.nativeViews.get(viewKey);

      if (priorView) node = priorView;
      else claim.nativeViews.set(viewKey, node);

      projectedNative.add(node);

      if (componentOutputOrigins) {
        const previousOwner = componentOutputOrigins.get(node);

        if (previousOwner !== undefined && previousOwner !== owner)
          return claimFault("A native output has conflicting component Owners");

        componentOutputOrigins.set(node, owner);
      }

      return node;
    },
    component(response, owner, slot, output) {
      assertResponse(response);

      projections.push({ owner, slot, output: renderedOutput(output) });
    },
  };
  const runtime = route?.root ?? createRuntimeRoot(target, options);

  const { owner: root, context } = runtime;
  const constructStagedOwner = createOwnerStagingFactory(root);
  const observationCohort =
    route || (awaitSourceGate && ordinaryTransfer !== undefined)
      ? createPassiveQueryObservationCohort(root)
      : undefined;
  let owners = basis ? new Map(basis.owners) : new Map<string, Owner>([[root.identity, root]]);
  let resumed = new Set<string>(basis?.resumed);
  const resuming = new Set<string>();
  let outputs = new Map<string, Rendered>(basis?.outputs);
  let components = new Map<string, ComponentResumeRecord>(basis?.components);
  let progressiveOwnerComponents = new Map<string, string>(basis?.progressiveOwnerComponents);
  let projectedOutputs = new Map<string, Rendered>(basis?.projectedOutputs);
  let records: readonly ComponentResumeRecord[] = [];
  let activated = Boolean(basis);
  let rolledBack = false;
  let attached = Boolean(basis);
  let attachmentCursor = basis?.attachmentCursor ?? 0;
  let projectionCursor = basis?.projectionCursor ?? 0;
  let claimDispatchInstalled = false;
  let structuralRestore = route?.restoreStructuralInstance;
  const candidateIdentity = {};
  const candidateAbort = new AbortController();
  const candidateRetirements = new Map<
    Promise<unknown>,
    { original: Promise<unknown> | undefined }
  >();
  const dormantMutationReceivers: {
    publish: () => void;
    discard: (reason: unknown) => void;
  }[] = [];
  const dormantMutationCleanupFailures: unknown[] = [];
  let candidateSourcePopulationCheck: (() => void) | undefined;
  let candidateRevoked = false;
  let candidateFinished = false;
  let candidateReason: unknown;
  let hasCandidateReason = false;
  let removeStageAbortListener = (): void => {};
  const revokeSourceCandidate = (reason: unknown): void => {
    if (candidateRevoked) return;

    candidateRevoked = true;
    candidateReason = reason;
    hasCandidateReason = true;
    if (!candidateAbort.signal.aborted) candidateAbort.abort(reason);

    for (const receiver of dormantMutationReceivers.splice(0)) {
      try {
        receiver.discard(reason);
      } catch (failure) {
        dormantMutationCleanupFailures.push(failure);
      }
    }

    removeStageAbortListener();
  };
  const finishSourceCandidate = (): void => {
    candidateFinished = true;

    for (const receiver of dormantMutationReceivers.splice(0)) receiver.publish();
    removeStageAbortListener();
  };
  const settleCandidateRetirements = (): Promise<void> => {
    const retirements = [...candidateRetirements.keys()];
    const failures = dormantMutationCleanupFailures.splice(0);

    return Promise.allSettled(retirements).then((results) => {
      for (const result of results) if (result.status === "rejected") failures.push(result.reason);
      if (failures.length === 1) throw failures[0];

      if (failures.length > 1)
        throw new AggregateError(failures, "Route candidate source cleanup failed");
    });
  };

  if (route?.signal) {
    if (route.signal.aborted) revokeSourceCandidate(route.signal.reason);
    else {
      const onStageAbort = (): void => revokeSourceCandidate(route.signal!.reason);

      route.signal.addEventListener("abort", onStageAbort, { once: true });
      removeStageAbortListener = () => route.signal!.removeEventListener("abort", onStageAbort);
    }
  }

  const sourceCandidate: ResumePreparationCandidate = {
    kind: route ? "route" : "ordinary",
    identity: candidateIdentity,
    get rootOwner() {
      return root;
    },
    get owners() {
      return owners;
    },
    signal: candidateAbort.signal,
    assertCurrent() {
      if (candidateRevoked || candidateAbort.signal.aborted) {
        if (hasCandidateReason) throw candidateReason;
        throw new RenderFault(
          "route-candidate-revoked",
          "A route source candidate is no longer current",
        );
      }

      root.assertActive();
    },
    registerDormantMutationReceiver(publish, discard) {
      if (candidateRevoked || candidateFinished)
        return claimFault("A Mutation receiver requires a pending source candidate");

      dormantMutationReceivers.push({ publish, discard });
    },
    enrollRetirement(original, cleanup) {
      const existing = candidateRetirements.get(cleanup);

      if (existing) {
        if (original !== undefined) {
          if (existing.original !== undefined && existing.original !== original)
            return claimFault(
              "A route candidate cleanup carrier was rebound to another original Promise",
            );

          existing.original = original;
        }

        return;
      }

      if (candidateRevoked || candidateFinished || original !== undefined)
        return claimFault("A route candidate can enroll only a new pre-invocation cleanup carrier");

      candidateRetirements.set(cleanup, { original: undefined });
    },
  };
  const disposeCandidate = (reason: unknown, preserveDOM: boolean): void => {
    revokeSourceCandidate(reason);
    const failures = dormantMutationCleanupFailures.splice(0);

    if (preserveDOM)
      for (const owner of owners.values())
        if (!basis || !basis.owners.has(owner.identity)) owner.nodes.clear();

    if (!route) {
      try {
        if (observationCohort) discardPassiveQueryObservationCohort(observationCohort);
      } catch (error) {
        failures.push(error);
      }

      try {
        root.disposeSync(reason);
      } catch (error) {
        failures.push(error);
      }

      if (failures.length === 1) throw failures[0];

      if (failures.length > 1)
        throw new AggregateError(failures, "Ordinary candidate cleanup failed");

      return;
    }

    try {
      if (observationCohort) discardPassiveQueryObservationCohort(observationCohort);
    } catch (error) {
      failures.push(error);
    }

    if (basis) {
      const additions = [...owners.values()].filter((owner) => !basis.owners.has(owner.identity));
      const added = new Set(additions);

      for (const owner of additions) {
        if (!owner.parent || !added.has(owner.parent))
          failures.push(...owner.disposeWithErrors(reason));
      }
    } else failures.push(...root.disposeWithErrors(reason));

    if (failures.length)
      throw new AggregateError(
        reason === undefined ? failures : [reason, ...failures],
        "Route claim and cleanup failed",
      );
  };

  const createOwners = (ownerRecords: readonly NativeResumeOwnerRecord[]): readonly Owner[] => {
    const created: Owner[] = [];

    for (const record of ownerRecords) {
      let parent: Owner | null = null;

      for (const identity of [...record.ancestry, record.owner]) {
        let owner = owners.get(identity);

        if (!owner) {
          if (!parent) return claimFault("A component occurrence has no root ancestor");
          owner = constructStagedOwner(parent, identity);
          if (activated) owner.commitDeferred = true;
          owners.set(identity, owner);
          created.push(owner);
        } else if (owner.parent !== parent) {
          return claimFault("A component occurrence has conflicting ancestry");
        }

        parent = owner;
      }

      if (parent?.parent?.identity !== (record.parent ?? undefined))
        return claimFault("A component occurrence has conflicting parent authority");
    }

    return created;
  };

  const resolveRecordedOwner = (identity: string, parent: Owner): Owner => {
    let owner = owners.get(identity);

    if (owner) {
      if (owner.parent !== parent || owner.context !== context)
        return claimFault("An async-boundary Owner has conflicting captured ancestry");

      owner.assertActive();
      return owner;
    }

    owner = constructStagedOwner(parent, identity);
    if (activated) owner.commitDeferred = true;
    owners.set(identity, owner);
    return owner;
  };

  const registerCapturedAsyncBoundaries = (
    hostRecords: readonly AsyncBoundaryHostRecordV1[],
  ): void => {
    if (!Array.isArray(hostRecords))
      return claimFault("The captured async-boundary host list is invalid");

    const pending = new Set(hostRecords);

    if (pending.size !== hostRecords.length)
      return claimFault("The captured async-boundary host list contains duplicate records");

    while (pending.size) {
      let progress = false;

      for (const record of pending) {
        const descriptor = record?.boundary;

        if (
          !descriptor ||
          typeof descriptor.ownerId !== "string" ||
          !descriptor.ownerId ||
          typeof descriptor.slot !== "string" ||
          !descriptor.slot ||
          typeof descriptor.key !== "string" ||
          !descriptor.key ||
          typeof record.parentOwnerId !== "string" ||
          !record.parentOwnerId ||
          typeof record.loadingOwnerId !== "string" ||
          !record.loadingOwnerId ||
          typeof record.contentOwnerId !== "string" ||
          !record.contentOwnerId ||
          (record.selected !== "loading" && record.selected !== "content")
        )
          return claimFault("A captured async-boundary host record is invalid");

        const parentOwner = owners.get(record.parentOwnerId);

        if (!parentOwner) continue;
        parentOwner.assertActive();

        if (
          descriptor.ownerId !== `${parentOwner.identity}/${descriptor.slot}` ||
          record.loadingOwnerId !== `${descriptor.ownerId}/loading` ||
          record.contentOwnerId !== `${descriptor.ownerId}/content`
        )
          return claimFault("A captured async-boundary host has conflicting Owner identities");

        const boundaryOwner = resolveRecordedOwner(descriptor.ownerId, parentOwner);
        const loadingOwner = resolveRecordedOwner(record.loadingOwnerId, boundaryOwner);
        const contentOwner = resolveRecordedOwner(record.contentOwnerId, boundaryOwner);
        const range = claimRange(boundaryOwner, "child", descriptor.key);

        registerAsyncBoundaryClaim(claim, owners, {
          descriptor,
          parentOwner,
          boundaryOwner,
          loadingOwner,
          contentOwner,
          range,
          selected: record.selected,
        });
        pending.delete(record);
        progress = true;
      }

      if (!progress)
        return claimFault("A captured async-boundary host has no recorded parent Owner");
    }
  };

  const registerCapturedErrorBoundaries = (
    hostRecords: readonly ErrorBoundaryHostRecordV1[],
  ): void => {
    if (!Array.isArray(hostRecords))
      return claimFault("The captured error-boundary host list is invalid");

    const identities = new Set<string>();
    const pending = new Set(hostRecords);

    if (pending.size !== hostRecords.length)
      return claimFault("The captured error-boundary host list contains duplicate records");

    for (const record of hostRecords) {
      const descriptor = record?.boundary;

      if (
        !descriptor ||
        typeof descriptor.ownerId !== "string" ||
        !descriptor.ownerId ||
        typeof descriptor.slot !== "string" ||
        !descriptor.slot ||
        typeof descriptor.key !== "string" ||
        !descriptor.key ||
        (record.kind !== "content" && record.kind !== "error")
      )
        return claimFault("A captured error-boundary host record is invalid");

      if (
        (record.kind === "content" &&
          (typeof record.contentOwnerId !== "string" || !record.contentOwnerId)) ||
        (record.kind === "error" && (typeof record.viewOwnerId !== "string" || !record.viewOwnerId))
      )
        return claimFault("A captured error-boundary view has no actual Owner identity");

      const identity = JSON.stringify([descriptor.ownerId, descriptor.slot, descriptor.key]);

      if (identities.has(identity))
        return claimFault("The captured error-boundary host list repeats a boundary");

      identities.add(identity);
    }

    while (pending.size) {
      let progress = false;

      for (const record of pending) {
        const descriptor = record.boundary;
        const suffix = `/${descriptor.slot}`;

        if (!descriptor.ownerId.endsWith(suffix))
          return claimFault("A captured error boundary has a conflicting generated Owner identity");

        const parentIdentity = descriptor.ownerId.slice(0, -suffix.length);
        const parentOwner = owners.get(parentIdentity);

        if (!parentOwner) continue;
        parentOwner.assertActive();
        const boundaryOwner = resolveRecordedOwner(descriptor.ownerId, parentOwner);
        const range = claimRange(boundaryOwner, "child", descriptor.key);

        if (record.kind === "content") {
          const contentOwner = resolveRecordedOwner(record.contentOwnerId, boundaryOwner);

          registerErrorBoundaryClaim(claim, owners, {
            descriptor,
            parentOwner,
            boundaryOwner,
            contentOwner,
            range,
            selected: "content",
          });
        } else {
          if (!route?.errorFailure)
            return claimFault("A selected error boundary has no decoded failure resolver");

          const failure = captureBoundaryFailure(route.errorFailure(record));
          const errorOwner = resolveRecordedOwner(record.viewOwnerId, boundaryOwner);

          registerErrorBoundaryClaim(claim, owners, {
            descriptor,
            parentOwner,
            boundaryOwner,
            errorOwner,
            failure,
            range,
            selected: "error",
          });
        }

        pending.delete(record);
        progress = true;
      }

      if (!progress)
        return claimFault("A captured error-boundary host has no recorded parent Owner");
    }
  };

  const stageNativeLayouts = (ranges: readonly NativeLayoutRangeResumeRecord[]): void => {
    if (!Array.isArray(ranges)) return claimFault("Invalid native layout range list");
    const keys = new Set<string>();

    for (const value of ranges) {
      const range = progressiveRawExactRecord(materializePreparedResumeOperand(value), [
        "ownerId",
        "parentOwnerId",
        "ancestry",
        "key",
        "segments",
      ]);

      if (
        typeof range.ownerId !== "string" ||
        typeof range.key !== "string" ||
        !range.key ||
        keys.has(range.key) ||
        !(range.parentOwnerId === null || typeof range.parentOwnerId === "string") ||
        !Array.isArray(range.ancestry) ||
        !range.ancestry.every((identity: unknown) => typeof identity === "string")
      )
        return claimFault("Invalid or duplicate native layout Owner record");

      let address: unknown;

      try {
        address = JSON.parse(decodeURIComponent(range.key));
      } catch {
        return claimFault("Invalid native logical range address");
      }

      if (
        !Array.isArray(address) ||
        address.length !== 3 ||
        address[0] !== snapshot.identity ||
        address[1] !== range.ownerId ||
        typeof address[2] !== "string"
      )
        return claimFault("A native logical range has another actual response/Owner address");

      createOwners([
        {
          owner: range.ownerId,
          parent: range.parentOwnerId,
          ancestry: range.ancestry as readonly string[],
        },
      ]);
      const segments = readNativeRangeSegments(
        range.segments,
        snapshot.identity,
        range.ownerId,
        "child",
      );

      if (!segments) return claimFault("A native layout omitted its physical segments");
      registerClaimSegmentRange(claim, range.key, segments);
      keys.add(range.key);
    }
  };

  const sourceContainsOwner = (source: ComponentResumeRecord, identity: string): boolean => {
    const sourceOwner = owners.get(source.owner);
    let owner = owners.get(identity);

    while (owner && owner !== sourceOwner) {
      if (components.has(owner.identity)) return false;
      owner = owner.parent ?? undefined;
    }

    return owner !== undefined && owner === sourceOwner;
  };

  const registerNativeSourceLayouts = (
    source: ComponentResumeRecord,
    ranges: readonly NativeLayoutRangeResumeRecord[],
  ): void => {
    stageNativeLayouts(ranges);

    for (const range of ranges)
      if (!sourceContainsOwner(source, range.ownerId))
        return claimFault("A native range is outside its actual captured source Owner");
  };

  const registerStructuralRegions = (
    incoming: readonly ComponentResumeRecord[],
    supplied?: ReadonlyMap<ComponentResumeRecord, readonly StructuralRegionResumeRecord[]>,
  ): void => {
    const pending = incoming.flatMap((source) =>
      validateStructuralRecords(source, supplied?.get(source) ?? source.structuralRegions).map(
        (record) => ({ source, record }),
      ),
    );

    createOwners(
      pending.flatMap(({ record }) => [
        { owner: record.ownerId, parent: record.parentOwnerId, ancestry: record.ancestry },
        ...record.items.map((item) => ({
          owner: item.ownerId,
          parent: record.ownerId,
          ancestry: [...record.ancestry, record.ownerId],
        })),
      ]),
    );

    while (pending.length) {
      let progressed = false;

      for (let index = pending.length - 1; index >= 0; index--) {
        const entry = pending[index]!;
        const existing = claim.structuralRegions.get(entry.record.ownerId);

        if (existing) {
          if (existing.source !== entry.source || existing.record !== entry.record)
            return claimFault("A structural region was rebound to another source record");

          pending.splice(index, 1);
          progressed = true;
          continue;
        }

        const sourceOwner = owners.get(entry.source.owner);
        const parent = owners.get(entry.record.parentOwnerId);

        if (!sourceOwner || !parent) continue;
        let ancestor: Owner | null = parent;

        while (ancestor && ancestor !== sourceOwner) ancestor = ancestor.parent;

        if (ancestor !== sourceOwner)
          return claimFault("A structural parent is outside its actual source ancestry");

        const owner = resolveRecordedOwner(entry.record.ownerId, parent);

        owner.executingBody = false;

        for (const item of entry.record.items) {
          const itemOwner = resolveRecordedOwner(item.ownerId, owner);

          if (item.kind === "component") {
            const component = components.get(item.ownerId);

            if (
              !component ||
              component.parent !== owner.identity ||
              component.componentId !== item.componentId
            )
              return claimFault("A structural component has no matching actual component record");
          }

          itemOwner.assertActive();
        }

        claim.structuralRegions.set(entry.record.ownerId, { ...entry, owner, consumed: false });
        pending.splice(index, 1);
        progressed = true;
      }

      if (!progressed) return claimFault("A structural region has no actual recorded parent Owner");
    }
  };

  // A decoded native reference also populates logicalRanges. Only the component's
  // own layout roster proves that the Host selected this slot for the response.
  const bufferedReceipts =
    route?.componentOutputs && !route.progressive ? new Set<string>() : undefined;

  const registerComponents = (incoming: readonly ComponentResumeRecord[]): void => {
    createOwners(incoming);

    for (const component of incoming) {
      const owner = owners.get(component.owner);
      const declaredComponentId = progressiveOwnerComponents.get(component.owner);

      if (
        !owner ||
        owner.parent?.identity !== (component.parent ?? undefined) ||
        components.has(owner.identity) ||
        (declaredComponentId !== undefined && declaredComponentId !== component.componentId)
      )
        return claimFault("Invalid or duplicate component occurrence identity");

      components.set(owner.identity, component);
    }

    registerStructuralRegions(incoming);

    for (const source of incoming) {
      const ranges = source.nativeRanges ?? [];

      registerNativeSourceLayouts(source, ranges);

      if (bufferedReceipts) {
        for (const range of ranges) {
          if (bufferedReceipts.has(range.key))
            return claimFault("A buffered native range has competing component receipts");

          bufferedReceipts.add(range.key);
        }
      }
    }
  };

  const registerStructuralSources = (sources: readonly StructuralSourceAddendum[]): void => {
    if (!Array.isArray(sources)) return claimFault("Invalid structural source addendum list");
    const ids = new Set<string>();

    for (const value of sources) {
      const addendum = progressiveRawExactRecord(value, [
        "sourceOwnerId",
        "componentId",
        "continuationId",
        "structuralRegions",
        "nativeRanges",
      ]);

      if (typeof addendum.sourceOwnerId !== "string" || ids.has(addendum.sourceOwnerId))
        return claimFault("A structural source addendum has duplicate or invalid identity");

      const source = components.get(addendum.sourceOwnerId);
      const sourceOwner = owners.get(addendum.sourceOwnerId);

      if (
        !source ||
        !sourceOwner ||
        source.componentId !== addendum.componentId ||
        source.continuationId !== addendum.continuationId
      )
        return claimFault("A structural addendum has no original captured source continuation");

      sourceOwner.assertActive();
      const regions = array(addendum.structuralRegions) as readonly StructuralRegionResumeRecord[];

      registerStructuralRegions([source], new Map([[source, regions]]));
      registerNativeSourceLayouts(
        source,
        array(addendum.nativeRanges) as readonly NativeLayoutRangeResumeRecord[],
      );
      ids.add(source.owner);
    }
  };

  const slotComponent = (owner: Owner, slot: string): Owner => {
    const region = owner.children.find((child) => child.identity === `${owner.identity}/${slot}`);

    if (!region) return claimFault("A required canonical component slot is missing");
    const candidates = region.children.filter((child) => {
      const component = components.get(child.identity);

      return component?.parent === region.identity && child.parent === region;
    });

    if (candidates.length !== 1)
      return claimFault("A canonical component slot must identify exactly one recorded component");

    return candidates[0]!;
  };

  const bufferedAliases = new Map<Owner, DocumentFragment>();
  const bufferedSlots = new Set<Owner>();
  const bufferedReturns = new Map<object, DocumentFragment>();

  const bufferedSlot = (parent: Owner, slot: string, item: Owner) => {
    const region = item.parent;
    const component = components.get(item.identity);
    const descriptor = component && definitions.get(component.componentId);

    if (
      !region ||
      region.parent !== parent ||
      region.identity !== parent.identity + "/" + slot ||
      item.context !== context ||
      region.context !== context ||
      owners.get(parent.identity) !== parent ||
      owners.get(region.identity) !== region ||
      owners.get(item.identity) !== item ||
      parent.context !== context ||
      !descriptor
    )
      return claimFault("A buffered slot has another recorded Owner");

    parent.assertActive();
    region.assertActive();
    item.assertActive();

    const key = resumeNodeKey(region, slot);
    const outer = claim.logicalRanges.get("child:" + key);

    if (
      !bufferedReceipts?.has(key) ||
      !outer ||
      outer.segments?.length !== 1 ||
      claim.ranges.get("child:" + key)?.start !== outer.start ||
      claim.ranges.get("child:" + key)?.end !== outer.end
    )
      return claimFault("A buffered slot has no exact parsed envelope");

    const innerKey = resumeNodeKey(item, "region-output");
    const inner = claim.logicalRanges.get("child:" + innerKey);
    const physical = claim.ranges.get("child:" + innerKey);

    if (
      hasAsyncSlotDeclaration(descriptor) !== !!inner ||
      !!physical !== !!inner ||
      (inner &&
        (inner.segments?.length !== 1 ||
          !physical ||
          physical.start !== inner.start ||
          physical.end !== inner.end ||
          outer.start.nextSibling !== inner.start ||
          inner.end.nextSibling !== outer.end ||
          inner.start.parentNode !== outer.start.parentNode))
    )
      return claimFault("A buffered item has no matching asynchronous range");

    return { region, key, outer, innerKey, inner };
  };

  const checkBufferedChild = (
    owner: Owner,
    inner: ClaimRange,
    output: Rendered,
    resumedOutput?: { readonly value: Rendered },
  ): void => {
    const component = components.get(owner.identity);
    const descriptor = component && definitions.get(component.componentId);
    const occurrences =
      component && descriptor && asyncSlotFragmentElements(descriptor, component.continuationId);

    if (occurrences) {
      const actual = resumedOutput?.value;

      if (
        !Array.isArray(output) ||
        output.length !== occurrences.length ||
        (resumedOutput && (!Array.isArray(actual) || actual.length !== occurrences.length))
      )
        return claimFault("A buffered fragment has another settled shape");

      let cursor: ChildNode | null = inner.start.nextSibling;

      for (const [index, occurrence] of occurrences.entries()) {
        const node = claim.elements.get(resumeNodeKey(owner, occurrence));
        const field = Object.getOwnPropertyDescriptor(output, String(index));
        const generated = Array.isArray(actual)
          ? Object.getOwnPropertyDescriptor(actual, String(index))
          : undefined;

        if (
          !node ||
          !field ||
          !("value" in field) ||
          field.value !== node ||
          cursor !== node ||
          node.parentNode !== inner.start.parentNode ||
          componentOutputOrigins?.get(node) !== owner.identity ||
          (resumedOutput &&
            (!generated ||
              !("value" in generated) ||
              generated.value !== node ||
              !claim.claimed.has(node)))
        )
          return claimFault("A buffered fragment has another settled element");

        cursor = node.nextSibling;
      }

      if (cursor !== inner.end) return claimFault("A buffered fragment has another settled shape");

      return;
    }

    if (resumedOutput && !Object.is(resumedOutput.value, output))
      return claimFault("A buffered item did not resume its settled child");

    const child = inner.start.nextSibling;

    if (
      !child ||
      child !== output ||
      inner.end.previousSibling !== child ||
      componentOutputOrigins?.get(child) !== owner.identity
    )
      return claimFault("A buffered alias does not contain its exact settled child");
  };

  const applyProjections = (): void => {
    for (; projectionCursor < projections.length; projectionCursor++) {
      const projection = projections[projectionCursor]!;
      const owner = owners.get(projection.owner);

      if (!owner) return claimFault("A rendered reference has no recorded originating owner");
      const component = slotComponent(owner, projection.slot);

      if (bufferedReceipts && projection.slot.startsWith("component:")) {
        const { inner, innerKey } = bufferedSlot(owner, projection.slot, component);

        if (inner) {
          const address = JSON.stringify([
            snapshot.identity,
            component.identity,
            "child",
            innerKey,
          ]);
          const alias = claimedRangeOutput(inner.start, inner.end, inner.segments);

          if (
            bufferedAliases.has(component) ||
            claim.nativeViews.get(address) !== alias ||
            projection.output !== alias ||
            componentOutputOrigins?.get(alias) !== component.identity
          )
            return claimFault("A buffered slot alias has another item range");

          // The alias is the original item range, never the settled component result.
          bufferedAliases.set(component, alias);
          continue;
        }
      }

      if (
        projectedOutputs.has(component.identity) &&
        !Object.is(projectedOutputs.get(component.identity), projection.output)
      )
        return claimFault("A component slot has conflicting rendered output identity");

      projectedOutputs.set(component.identity, projection.output);
    }
  };

  const installDispatch = (): void => {
    if (claimDispatchInstalled) return;
    claim.resume = (identity, supplied) => {
      const owner = owners.get(identity);
      const component = components.get(identity);

      if (!owner || !component) return claimFault("A required child occurrence is missing");

      if (supplied && supplied.componentId !== component.componentId)
        return claimFault("The keyed child occurrence has a different component identity");

      if (resumed.has(identity)) return outputs.get(identity);
      if (resuming.has(identity)) return claimFault("A component resume continuation is recursive");
      const descriptor = supplied ?? definitions.get(component.componentId);

      if (!descriptor) return claimFault("A required component resume descriptor is missing");

      if (bufferedAliases.has(owner)) {
        const registered = definitions.get(component.componentId);

        if (
          !registered ||
          !registered.definition ||
          descriptor.definition !== registered.definition ||
          descriptor.componentId !== registered.componentId ||
          descriptor.resume !== registered.resume
        )
          return claimFault("A buffered item has another resume definition");
      }

      if (
        !route &&
        ordinaryAsyncPlan &&
        !ordinaryPublished &&
        projectedOutputs.has(identity) &&
        component.captures.some((capture) => capture.sourceUseAlias === "awaited")
      ) {
        for (const capture of component.captures)
          if (capture.sourceUseAlias === "awaited") readResumeCapture(owner, component, capture.id);

        return projectedOutputs.get(identity);
      }

      resuming.add(identity);
      const previousActiveRecord = activeResumeRecords.get(owner);

      activeResumeRecords.set(owner, {
        claim,
        record: component,
        descriptor,
        registered: definitions.get(component.componentId),
      });
      let actualOutput: Rendered;

      try {
        actualOutput = runStructuralResumeFrame(owner, component, () =>
          descriptor.resume(owner, component),
        );
      } finally {
        if (previousActiveRecord) activeResumeRecords.set(owner, previousActiveRecord);
        else activeResumeRecords.delete(owner);

        resuming.delete(identity);
      }

      owner.executingBody = false;
      const output = projectedOutputs.has(identity) ? projectedOutputs.get(identity) : actualOutput;

      if (bufferedAliases.has(owner)) {
        const inner = claim.logicalRanges.get("child:" + resumeNodeKey(owner, "region-output"));

        if (!inner) return claimFault("A buffered alias lost its registered item");

        checkBufferedChild(owner, inner, output, { value: actualOutput });
      }

      const returned =
        actualOutput && typeof actualOutput === "object"
          ? bufferedReturns.get(actualOutput)
          : undefined;

      if (returned && output !== returned)
        return claimFault("A buffered component returned another slot envelope");

      resumed.add(identity);
      outputs.set(identity, output);
      return output;
    };

    claim.componentSlot = (owner, slot) => {
      const item = slotComponent(owner, slot);

      if (!bufferedReceipts || !slot.startsWith("component:")) return claim.resume(item.identity);

      const { region, key, outer, innerKey, inner } = bufferedSlot(owner, slot, item);

      if (bufferedSlots.has(region))
        return claimFault("A buffered slot was claimed more than once");

      const range = claimRange(region, "child", key);

      if (range !== outer) return claimFault("A buffered slot changed its range");

      const view = claimedRangeOutput(range.start, range.end, range.segments);
      const output = claim.resume(item.identity);
      let part = output;

      if (inner) {
        const itemRange = claimRange(item, "child", innerKey);

        if (itemRange !== inner) return claimFault("A buffered item changed its range");

        const alias = claimedRangeOutput(inner.start, inner.end, inner.segments);
        const captured = bufferedAliases.get(item);
        const address = JSON.stringify([snapshot.identity, item.identity, "child", innerKey]);

        if (claim.nativeViews.has(address) && captured !== alias)
          return claimFault("A buffered item lost its captured range");

        if (captured) checkBufferedChild(item, inner, output);

        registerNativeLayoutRange(
          item,
          alias,
          alias,
          [output],
          innerKey,
          undefined,
          inner.segments,
        );
        bufferedReturns.set(alias, view);
        part = alias;
      }

      registerNativeLayoutRange(region, view, view, [part], key, undefined, range.segments);
      bufferedSlots.add(region);
      bufferedReturns.set(view, view);
      return view;
    };

    claim.nativeOwner = (parent, identity) => {
      if (
        owners.get(parent.identity) !== parent ||
        parent.context !== context ||
        !identity.startsWith(parent.identity + "/")
      )
        return claimFault("A native constructor has no actual candidate parent Owner");

      const owner = resolveRecordedOwner(identity, parent);

      owner.assertActive();
      return owner;
    };

    claim.structuralRegion = (parent, slot, site) => {
      const source = readStructuralSiteBinding(site, parent);
      const registered = claim.structuralRegions.get(parent.identity + "/" + slot);

      if (
        !registered ||
        registered.consumed ||
        registered.record.slot !== slot ||
        registered.source !== components.get(source.sourceOwner.identity) ||
        source.sourceOwner !== owners.get(registered.source.owner) ||
        registered.source.componentId !== source.componentId ||
        registered.source.continuationId !== source.continuationId ||
        registered.record.occurrence !== source.occurrence ||
        registered.record.kind !== source.kind ||
        registered.owner.parent !== parent ||
        owners.get(parent.identity) !== parent
      )
        return claimFault("A structural claim has no same-source live continuation binding");

      const owner = registered.owner;
      const range = claimRange(owner, "child", resumeNodeKey(owner, slot));
      const items = registered.record.items.map((record): ClaimedStructuralItem => {
        const itemOwner = owners.get(record.ownerId);

        if (!itemOwner || itemOwner.parent !== owner || itemOwner.context !== parent.context)
          return claimFault("A structural item has no exact actual Owner");

        const references = registered.record.segments
          .filter(
            (segment) =>
              segment.kind === "item" &&
              segment.ownerId === record.ownerId &&
              segment.itemKeyId === record.keyId,
          )
          .map((segment) => ({
            ordinal: segment.ordinal,
            key: segment.key,
            parentKey: segment.parentKey,
            ...(segment.parentPath === undefined ? {} : { parentPath: segment.parentPath }),
          }));
        const logicalKey = resumeNodeKey(itemOwner, "structural-item:" + record.slot);

        registerClaimSegmentRange(
          claim,
          logicalKey,
          readNativeRangeSegments(references, snapshot.identity, itemOwner.identity, "child")!,
        );
        const itemRange = claimRange(itemOwner, "child", logicalKey);

        return {
          record,
          owner: itemOwner,
          range: itemRange,
          output: renderedOutput(record.output),
        };
      });

      registered.consumed = true;
      return {
        record: registered.record,
        owner,
        range,
        output: renderedOutput(registered.record.output),
        items,
        restoreComponent(item) {
          if (
            !items.includes(item) ||
            item.record.kind !== "component" ||
            typeof item.record.componentId !== "string"
          )
            return claimFault("An ordinary structural instance is outside this exact claim");

          const descriptor = definitions.get(item.record.componentId);

          if (!descriptor?.definition)
            return claimFault("A structural component has no real registered declaration");

          if (
            projectedOutputs.has(item.owner.identity) &&
            !Object.is(projectedOutputs.get(item.owner.identity), item.output)
          )
            return claimFault("A structural item has conflicting actual rendered output identity");

          projectedOutputs.set(item.owner.identity, item.output);

          if (route && structuralRestore && hasResumedQueryCalls(item.owner)) {
            const component = components.get(item.owner.identity);

            if (owners.get(item.owner.identity) !== item.owner || !component)
              return claimFault("A required child occurrence is missing");

            if (descriptor.componentId !== component.componentId)
              return claimFault("The keyed child occurrence has a different component identity");

            if (resuming.has(item.owner.identity))
              return claimFault("A component resume continuation is recursive");
          } else claim.resume(item.owner.identity, descriptor);

          const output = item.output;

          if (structuralRestore)
            return structuralRestore(item.owner, descriptor, item.record.inputs, output);

          return restoreStructuralComponentOccurrence(
            item.owner,
            site,
            descriptor.definition as import("./components.ts").Component<unknown>,
            item.record.inputs,
            output,
          );
        },
      };
    };

    claimDispatchInstalled = true;
  };

  let preparedRecords = new Set<object>(basis?.preparedRecords);
  const prepareComponents = (
    incoming: readonly ComponentResumeRecord[],
    prepare = route?.prepareComponentSources,
  ): readonly Owner[] => {
    const additions = incoming.filter((component) => !components.has(component.owner));

    if (additions.length) registerComponents(additions);

    for (const component of incoming) {
      if (preparedRecords.has(component)) continue;
      const descriptor = definitions.get(component.componentId);
      const owner = owners.get(component.owner);

      if (!descriptor || !owner)
        return claimFault("A required constructor has no exact component Owner");

      if (prepare)
        withResumeSourceCandidate(owner, sourceCandidate, () =>
          prepare(owner, component, descriptor, observationCohort),
        );
      else {
        if (descriptor.prepare || descriptor.definition)
          admitResumeComponentSourceUses(owner, component, descriptor);

        if (ordinaryTransfer !== undefined)
          withResumeSourceCandidate(owner, sourceCandidate, () =>
            prepareOrdinaryResumeComponentSources(owner, component, descriptor, observationCohort),
          );
        else if (descriptor.prepare)
          prepareSidecarFreeResumeDescriptor(
            owner,
            component,
            descriptor,
            sourceCandidate,
            observationCohort,
          );
      }

      preparedRecords.add(component);
    }

    return incoming.map((component) => owners.get(component.owner)!);
  };

  const prepareStructure = (): void => {
    installDispatch();
    const previousClaim = claims.get(context);
    const previousAsync = activeAsyncBoundaryClaims.get(context);

    claims.set(context, claim);
    activeAsyncBoundaryClaims.set(context, claim);

    try {
      for (const registered of claim.asyncBoundaries.values()) {
        if (registered.consumed) continue;
        const entry = registered.entry;
        let componentOwner: Owner | null = entry.parentOwner;

        while (componentOwner && !components.has(componentOwner.identity))
          componentOwner = componentOwner.parent;

        const component = componentOwner ? components.get(componentOwner.identity) : undefined;
        const descriptor = component ? definitions.get(component.componentId) : undefined;

        if (
          !componentOwner ||
          !component ||
          !descriptor?.prepareStructure ||
          prepareRegisteredAsyncStructure(
            componentOwner,
            component,
            entry.parentOwner,
            entry.descriptor.slot,
            descriptor.prepareStructure,
          ) !== true ||
          !registered.consumed
        )
          return claimFault("An actual async host has no matching checked structural preparation");
      }

      const pendingSites = [...claim.structuralRegions.values()].filter((entry) => !entry.consumed);
      const depth = (owner: Owner): number => {
        let result = 0;

        for (let parent = owner.parent; parent; parent = parent.parent) result++;
        return result;
      };

      pendingSites.sort((left, right) => depth(left.owner) - depth(right.owner));

      for (const entry of pendingSites) {
        if (entry.consumed) continue;
        const sourceOwner = owners.get(entry.source.owner);
        const parent = owners.get(entry.record.parentOwnerId);

        if (!sourceOwner || !parent)
          return claimFault("A late structural site lost its actual source or parent Owner");

        prepareRegisteredStructuralSite(
          sourceOwner,
          entry.source,
          parent,
          entry.record.occurrence,
          entry.record.kind,
        );

        if (!entry.consumed)
          return claimFault("The registered site preparer did not adopt its actual region");
      }
    } finally {
      if (previousClaim) claims.set(context, previousClaim);
      else claims.delete(context);

      if (previousAsync) activeAsyncBoundaryClaims.set(context, previousAsync);
      else activeAsyncBoundaryClaims.delete(context);
    }
  };

  const resumeComponents = (
    incoming: readonly ComponentResumeRecord[],
    prepare = route?.prepareComponentSources,
  ): readonly Owner[] => {
    prepareComponents(incoming, prepare);

    for (const identity of nativeOrigins)
      if (!owners.has(identity))
        return claimFault("A native rendered reference has no recorded originating owner");

    applyProjections();
    installDispatch();
    const wasClaimed = claims.get(context) === claim;
    const priorAsyncBoundaryClaim = activeAsyncBoundaryClaims.get(context);

    claims.set(context, claim);

    if (claim.progressive || claim.asyncBoundariesRequired)
      activeAsyncBoundaryClaims.set(context, claim);
    else activeAsyncBoundaryClaims.delete(context);

    try {
      const resumedOwners = incoming.map((component) => {
        claim.resume(component.owner);
        return owners.get(component.owner)!;
      });

      for (const item of bufferedAliases.keys())
        if (!item.parent || !bufferedSlots.has(item.parent))
          return claimFault("A buffered alias has no claimed component slot");

      if (claim.progressive || claim.asyncBoundariesRequired) {
        if (hasUnconsumedAsyncBoundaries(claim))
          return claimFault("A route claim has unconsumed async-boundary hosts");
      }

      if (claim.progressive || claim.errorBoundariesRequired) {
        if (claim.errorBoundaries.size)
          return claimFault("A route claim has unconsumed error-boundary hosts");
      }

      return resumedOwners;
    } finally {
      if (priorAsyncBoundaryClaim) activeAsyncBoundaryClaims.set(context, priorAsyncBoundaryClaim);
      else activeAsyncBoundaryClaims.delete(context);

      if (attached || !wasClaimed) claims.delete(context);
    }
  };

  let pendingSourcePreparation: Promise<void> | undefined;
  let ordinaryPlan: ReturnType<typeof prepareOrdinaryRequiredResumeAdoption> | undefined;
  let ordinaryAsyncPlan:
    | Awaited<ReturnType<typeof prepareOrdinaryRequiredResumeAdoptionAsync>>
    | undefined;
  let ordinaryPublished = false;

  if (!basis) {
    setResumeIdentity(context, snapshot.identity);

    claims.set(context, claim);

    try {
      records = componentRecords(
        route
          ? route.decode(
              resolver,
              owners,
              (owner, key) => claimRange(owner, "child", key),
              (owner, key) => {
                if (owners.get(owner.identity) !== owner) return false;
                owner.assertActive();
                const range =
                  claim.logicalRanges.get(`child:${key}`) ?? claim.ranges.get(`child:${key}`);

                return Boolean(range && !claim.claimed.has(range.start));
              },
              (entry) => registerAsyncBoundaryClaim(claim, owners, entry),
              stageNativeLayouts,
            )
          : decodeGraph(snapshot.graph, resolver, undefined, (decode) => {
              ordinaryDecode = decode;
            }),
      );
      createOwners(records);

      if (!route) {
        if (ordinaryTransfer !== undefined && !ordinaryDecode)
          return claimFault("An ordinary Query sidecar lost its graph decoder");

        prepareOrdinaryResumeQueryArguments(
          sourceCandidate,
          ordinaryTransfer,
          ordinaryDecode ?? ((value) => value),
          records,
          definitions,
        );
        prepareOrdinaryResumeFeedArguments(
          sourceCandidate,
          ordinaryTransfer,
          ordinaryDecode ?? ((value) => value),
          records,
          definitions,
        );
      }

      const input = route?.initialSourceInput?.();

      prepareResumeChannelArguments(
        sourceCandidate,
        route ? input?.requiredTransfer : ordinaryTransfer,
        input?.decodeSameArena ?? ordinaryDecode ?? ((value) => value),
        records,
        definitions,
      );

      if (route?.asyncBoundaries !== undefined)
        registerCapturedAsyncBoundaries(route.asyncBoundaries);
      else if (ordinaryHosts) {
        registerCapturedAsyncBoundaries(ordinaryHosts);

        for (const { entry } of claim.asyncBoundaries.values()) {
          const hidden = entry.selected === "content" ? entry.loadingOwner : entry.contentOwner;

          for (const component of records) {
            let cursor: Owner | null | undefined = owners.get(component.owner);

            while (cursor) {
              if (cursor === hidden)
                return claimFault("An ordinary component belongs to an unselected async branch");

              cursor = cursor.parent;
            }
          }
        }
      }

      if (route?.errorBoundaries !== undefined)
        registerCapturedErrorBoundaries(route.errorBoundaries);

      route?.beforeResume?.({
        root: runtime,
        owners,
        records,
        takeAsyncBoundary(parent, slot) {
          if (
            owners.get(parent.identity) !== parent ||
            parent.context !== context ||
            (!claim.progressive && !claim.asyncBoundariesRequired)
          )
            return claimFault("An async boundary requires the active route claim");

          parent.assertActive();
          return takeRegisteredAsyncBoundary(claim, parent, slot);
        },
        takeErrorBoundary(parent, slot) {
          if (
            owners.get(parent.identity) !== parent ||
            parent.context !== context ||
            (!claim.progressive && !claim.errorBoundariesRequired)
          )
            return claimFault("An error boundary requires the active route claim");

          parent.assertActive();
          return takeRegisteredErrorBoundary(claim, parent, slot);
        },
      });

      if (!route) {
        const rootComponents = records.filter(
          (component) =>
            component.parent === root.identity ||
            (component.owner === root.identity && component.parent === null),
        );

        if (records.length > 0 && rootComponents.length === 0)
          return claimFault("A direct resume graph has no root component authority");

        let installed = false;

        for (const component of rootComponents) {
          const descriptor = definitions.get(component.componentId);

          if (!descriptor) return claimFault("A root component resume descriptor is missing");

          const definition = descriptor.definition;

          if (definition === undefined) continue;

          const actual = componentResumeDescriptor(definition);

          if (actual.componentId !== component.componentId || descriptor.resume !== actual.resume)
            return claimFault("A resume descriptor does not match its compiled definition");

          installRootProjectPolicy(root, definition, options.projectPolicy);

          installed = true;
        }

        if (!installed) installRootProjectPolicy(root, undefined, options.projectPolicy);

        bootstrapDataBindingRoot(root, options.dataBinding);
      }

      for (const identity of nativeOrigins) {
        if (!owners.has(identity))
          return claimFault("A native rendered reference has no recorded originating owner");
      }

      prepareComponents(records);

      if (!route && ordinaryTransfer !== undefined && !awaitSourceGate) {
        if (!ordinaryDecode) return claimFault("Ordinary Native adoption lost its graph decoder");
        ordinaryPlan = prepareOrdinaryRequiredResumeAdoption(
          sourceCandidate,
          ordinaryTransfer,
          ordinaryDecode,
        );
        ordinaryPlan.recheck();
        assertClaimCurrent();
        const commit = ordinaryPlan.seal();

        if (!commit) return claimFault("Ordinary Native adoption became stale");
        commit.publish();
        ordinaryPublished = true;
        commit.notifications.deliver();
      }

      const finishPreparation = (): void => {
        prepareResumeAwaitedQueryAliases(sourceCandidate, records, snapshot.identity, !!route);
        if (route || ordinaryTransfer !== undefined) assertPreparedSourceCapturesBound(owners);
        route?.afterPrepare?.();
        if (route?.structuralSources) registerStructuralSources(route.structuralSources());
        prepareStructure();
        applyProjections();

        const captured = route?.componentOutputs?.();

        if (captured === undefined && bufferedAliases.size)
          return claimFault("A buffered alias has no settled component output roster");

        if (captured !== undefined) {
          const rows = progressiveRawSequence(captured);

          if (rows.length !== records.length)
            return claimFault("The complete route has incomplete component outputs");

          for (const [index, row] of rows.entries()) {
            const entry = progressiveRawExactRecord(row, ["ownerId", "componentId", "output"]);
            const record = records[index]!;
            const owner = owners.get(record.owner);

            if (
              !owner ||
              entry.ownerId !== record.owner ||
              entry.componentId !== record.componentId
            )
              return claimFault("A complete route output has another component identity");

            const output = renderedOutput(entry.output, new Set(), owner);

            if (bufferedAliases.has(owner)) {
              const key = resumeNodeKey(owner, "region-output");
              const inner = claim.logicalRanges.get("child:" + key);

              if (!inner) return claimFault("A buffered alias lost its item range");

              checkBufferedChild(owner, inner, output);
            }

            if (
              projectedOutputs.has(record.owner) &&
              !Object.is(projectedOutputs.get(record.owner), output)
            )
              return claimFault("A complete route output conflicts with its prepared projection");

            projectedOutputs.set(record.owner, output);
          }
        }

        for (const [identity, output] of projectedOutputs) outputs.set(identity, output);
      };

      if (awaitSourceGate && !route && ordinaryTransfer !== undefined) {
        if (!ordinaryDecode) return claimFault("Ordinary Native adoption lost its graph decoder");
        sourceCandidate.assertCurrent();
        pendingSourcePreparation = prepareOrdinaryRequiredResumeAdoptionAsync(
          sourceCandidate,
          ordinaryTransfer,
          ordinaryDecode,
          observationCohort,
        )
          .then((plan) => {
            ordinaryAsyncPlan = plan;
            sourceCandidate.assertCurrent();
            plan.recheck();
            finishPreparation();
            sourceCandidate.assertCurrent();
            plan.recheck();
            assertClaimCurrent();
            const commit = plan.seal();

            if (!commit) return claimFault("Ordinary Native adoption became stale");
            commit.publish();
            ordinaryPublished = true;
            plan.publishLocal();
            let notificationFailure: unknown;
            let notificationFailed = false;

            try {
              commit.notifications.deliver();
            } catch (error) {
              notificationFailure = error;
              notificationFailed = true;
            }

            let activationFailure: unknown;
            let activationFailed = false;

            try {
              plan.activate();
            } catch (error) {
              activationFailure = error;
              activationFailed = true;
            }

            if (notificationFailed && activationFailed)
              throw new AggregateError(
                [notificationFailure, activationFailure],
                "Ordinary Native notification and source activation failed",
                { cause: notificationFailure },
              );

            if (notificationFailed) throw notificationFailure;
            if (activationFailed) throw activationFailure;
            sourceCandidate.assertCurrent();
          })
          .catch(async (error: unknown) => {
            claims.delete(context);
            const cleanupFailures: unknown[] = [];

            if (ordinaryAsyncPlan && !ordinaryPublished) {
              try {
                ordinaryAsyncPlan.discard();
              } catch (cleanupFailure) {
                cleanupFailures.push(cleanupFailure);
              }
            }

            try {
              disposeCandidate(error, true);
            } catch (cleanupFailure) {
              cleanupFailures.push(cleanupFailure);
            }

            try {
              await root.dispose(error);
            } catch (cleanupFailure) {
              cleanupFailures.push(cleanupFailure);
            }

            try {
              await settleCandidateRetirements();
            } catch (cleanupFailure) {
              cleanupFailures.push(cleanupFailure);
            }

            if (ordinaryAsyncPlan?.retired) {
              try {
                await ordinaryAsyncPlan.retired;
              } catch (cleanupFailure) {
                cleanupFailures.push(cleanupFailure);
              }
            }

            if (cleanupFailures.length)
              throw new AggregateError(
                [error, ...cleanupFailures],
                "Ordinary source preparation and cleanup failed",
                { cause: error },
              );

            throw error;
          });
      } else if (awaitSourceGate && route) {
        if (!route.awaitPreparedSources)
          return claimFault("An async route candidate has no prepared-source gate");

        sourceCandidate.assertCurrent();
        const preparedSources = route.awaitPreparedSources(sourceCandidate);

        if (preparedSources) {
          pendingSourcePreparation = preparedSources
            .then(() => {
              sourceCandidate.assertCurrent();
              finishPreparation();
            })
            .catch(async (error: unknown) => {
              claims.delete(context);

              const cleanupFailures: unknown[] = [];

              try {
                disposeCandidate(error, true);
              } catch (cleanupFailure) {
                cleanupFailures.push(cleanupFailure);
              }

              try {
                await settleCandidateRetirements();
              } catch (cleanupFailure) {
                cleanupFailures.push(cleanupFailure);
              }

              if (cleanupFailures.length)
                throw new AggregateError(
                  [error, ...cleanupFailures],
                  "Route source preparation and cleanup failed",
                  {
                    cause: error,
                  },
                );

              throw error;
            });
        } else finishPreparation();
      } else finishPreparation();
    } catch (error) {
      claims.delete(context);
      const cleanupFailures: unknown[] = [];

      if (ordinaryPlan && !ordinaryPublished) {
        try {
          ordinaryPlan.discard();
        } catch (cleanupFailure) {
          cleanupFailures.push(cleanupFailure);
        }
      }

      try {
        disposeCandidate(error, true);
      } catch (cleanupFailure) {
        cleanupFailures.push(cleanupFailure);
      }

      if (awaitSourceGate && !route) {
        return (async () => {
          try {
            await root.dispose(error);
          } catch (cleanupFailure) {
            cleanupFailures.push(cleanupFailure);
          }

          try {
            await settleCandidateRetirements();
          } catch (cleanupFailure) {
            cleanupFailures.push(cleanupFailure);
          }

          if (cleanupFailures.length)
            throw new AggregateError(
              [error, ...cleanupFailures],
              "Ordinary receiver preparation and cleanup failed",
              { cause: error },
            );

          throw error;
        })();
      }

      if (candidateRetirements.size) {
        return settleCandidateRetirements().then(
          () => {
            if (cleanupFailures.length)
              throw new AggregateError(
                [error, ...cleanupFailures],
                "Route source preparation and cleanup failed",
                {
                  cause: error,
                },
              );

            throw error;
          },
          (retirementFailure: unknown) => {
            throw new AggregateError(
              [error, ...cleanupFailures, retirementFailure],
              "Route source preparation and cleanup failed",
              {
                cause: error,
              },
            );
          },
        );
      }

      if (cleanupFailures.length)
        throw new AggregateError(
          [error, ...cleanupFailures],
          "Route source preparation and cleanup failed",
          {
            cause: error,
          },
        );

      throw error;
    }
  }

  const attachPending = (): void => {
    while (attachmentCursor < claim.attachments.length) {
      const attach = claim.attachments[attachmentCursor]!;

      attach();
      attachmentCursor++;
    }
  };

  const captureState = (): ResumeTreeState => ({
    claim,
    owners,
    resumed,
    outputs,
    components,
    progressiveOwnerComponents,
    projectedOutputs,
    projectedNative,
    nativeOrigins,
    projections,
    preparedRecords,
    afterPrepare: route?.afterPrepare,
    attachmentCursor,
    projectionCursor,
    recheckSourcePopulation: () => candidateSourcePopulationCheck?.(),
    prepareLogicalCellPublication: () => prepareCandidateLogicalCellPublication(sourceCandidate),
    finishSourceCandidate,
    revokeSourceCandidate,
    settleCandidateRetirements,
  });
  let pendingClaim: PreparedProgressiveClaimCandidate | undefined;
  const tree: PreparedResumeTree = {
    root: runtime,
    observationCohort,
    get owners() {
      return owners;
    },
    get outputs() {
      return outputs;
    },
    records,
    references: resolver,
    prepareProgressiveCandidate() {
      if (!route?.progressive || !activated || rolledBack || pendingClaim)
        return claimFault("A progressive claim candidate requires its active published claim");

      const base = captureState();
      const candidateRoute = { ...route };

      progressiveClaimSeeds.set(candidateRoute, base);
      const candidateTree = prepareResumeTree(
        target,
        snapshot,
        descriptors,
        options,
        candidateRoute,
      );
      const candidateState = progressiveClaimStates.get(candidateTree)!();
      const candidateObservationCohort = candidateTree.observationCohort;
      let resolved = false;
      let successor: ResumeTreeState | undefined;
      let publishCandidateCells = (): void => {};
      const candidate: PreparedProgressiveClaimCandidate = {
        tree: candidateTree,
        recheck() {
          if (
            resolved ||
            pendingClaim !== candidate ||
            claim !== base.claim ||
            owners !== base.owners ||
            rolledBack
          )
            return claimFault("A progressive claim candidate lost its published prefix");

          root.assertActive();
          successor = progressiveClaimStates.get(candidateTree)!();
          successor.recheckSourcePopulation();
          publishCandidateCells = successor.prepareLogicalCellPublication();

          for (const [identity, owner] of successor.owners)
            if (!base.owners.has(identity)) owner.assertActive();
        },
        publish() {
          publishCandidateCells();
          candidateState.finishSourceCandidate();
          claim = successor!.claim;
          owners = successor!.owners;
          resumed = successor!.resumed;
          outputs = successor!.outputs;
          components = successor!.components;
          progressiveOwnerComponents = successor!.progressiveOwnerComponents;
          projectedOutputs = successor!.projectedOutputs;
          projectedNative = successor!.projectedNative;
          nativeOrigins = successor!.nativeOrigins;
          projections = successor!.projections;
          preparedRecords = new Set(successor!.preparedRecords);
          attachmentCursor = successor!.attachmentCursor;
          projectionCursor = successor!.projectionCursor;
          pendingClaim = undefined;
          resolved = true;
        },
        discard(reason) {
          if (resolved) return;
          resolved = true;
          pendingClaim = undefined;
          candidateState.revokeSourceCandidate(reason);
          const sourceRetirement = candidateState.settleCandidateRetirements();
          const additions = [...candidateTree.owners.values()].filter(
            (owner) => !base.owners.has(owner.identity),
          );
          const added = new Set(additions);
          const failures: unknown[] = [];

          try {
            if (candidateObservationCohort)
              discardPassiveQueryObservationCohort(candidateObservationCohort);
          } catch (error) {
            failures.push(error);
          }

          for (const owner of additions) {
            if (owner.parent && added.has(owner.parent)) continue;

            try {
              failures.push(...owner.disposeWithErrors(reason));
            } catch (error) {
              failures.push(error);
            }
          }

          if (failures.length) {
            return sourceRetirement.then(
              () => {
                throw new AggregateError(failures, "Progressive claim candidate cleanup failed", {
                  cause: reason,
                });
              },
              (sourceFailure) => {
                throw new AggregateError(
                  [...failures, sourceFailure],
                  "Progressive claim candidate cleanup failed",
                  { cause: reason },
                );
              },
            );
          }

          return sourceRetirement;
        },
      };

      pendingClaim = candidate;

      return candidate;
    },

    stageNativeLayouts,
    registerStructuralSources,
    setStructuralRestoreContext(restore) {
      if (!route || rolledBack || typeof restore !== "function")
        return claimFault("A structural restore context requires its live route candidate");

      structuralRestore = restore;
    },
    stageNativeOwners(records) {
      if (rolledBack) return claimFault("A retired claim cannot stage native Owners");
      return createOwners(records);
    },

    range(owner, key) {
      if (rolledBack || (!route && (attached || activated)) || owners.get(owner.identity) !== owner)
        return claimFault("A route range requires the active candidate owner");

      owner.assertActive();

      return claimRange(owner, "child", key);
    },

    registerProgressiveAsyncBoundary(entry) {
      if (!route || !claim.progressive || !activated || rolledBack)
        return claimFault("Progressive async boundaries require the active route claim");

      registerAsyncBoundaryClaim(claim, owners, entry);
    },

    registerAsyncBoundary(entry) {
      if (!route || rolledBack || (!claim.progressive && activated))
        return claimFault("Async boundaries require the active route preparation");

      registerAsyncBoundaryClaim(claim, owners, entry);
    },

    takeAsyncBoundary(parent, slot) {
      if (
        !route ||
        rolledBack ||
        owners.get(parent.identity) !== parent ||
        (!claim.progressive && !claim.asyncBoundariesRequired)
      )
        return claimFault("An async boundary requires the active route claim");

      parent.assertActive();
      return takeRegisteredAsyncBoundary(claim, parent, slot);
    },

    peekAsyncBoundary(parent, slot) {
      if (
        !route ||
        rolledBack ||
        owners.get(parent.identity) !== parent ||
        (!claim.progressive && !claim.asyncBoundariesRequired)
      )
        return claimFault("An async boundary requires the active route claim");

      return peekRegisteredAsyncBoundary(claim, parent, slot);
    },

    registerErrorBoundary(entry) {
      if (!route || rolledBack || (!claim.progressive && activated))
        return claimFault("Error boundaries require the active route preparation");

      registerErrorBoundaryClaim(claim, owners, entry);
    },

    registerProgressiveErrorBoundary(entry) {
      if (!route || !claim.progressive || !activated || rolledBack)
        return claimFault("Progressive error boundaries require the active route claim");

      registerErrorBoundaryClaim(claim, owners, entry);
    },

    takeErrorBoundary(parent, slot) {
      if (
        !route ||
        rolledBack ||
        owners.get(parent.identity) !== parent ||
        (!claim.progressive && !claim.errorBoundariesRequired)
      )
        return claimFault("An error boundary requires the active route claim");

      parent.assertActive();
      return takeRegisteredErrorBoundary(claim, parent, slot);
    },

    assertNoUnclaimedAsyncBoundaries() {
      if (
        (claim.progressive || claim.asyncBoundariesRequired) &&
        hasUnconsumedAsyncBoundaries(claim)
      )
        return claimFault("A route claim has unconsumed async-boundary hosts");
    },

    assertNoUnclaimedErrorBoundaries() {
      if ((claim.progressive || claim.errorBoundariesRequired) && claim.errorBoundaries.size)
        return claimFault("A route claim has unconsumed error-boundary hosts");
    },

    hasRange(owner, key) {
      if (rolledBack || (!route && (attached || activated)) || owners.get(owner.identity) !== owner)
        return claimFault("A route range requires the active candidate owner");

      owner.assertActive();
      const range = claim.ranges.get(`child:${key}`);

      return Boolean(range && !claim.claimed.has(range.start));
    },

    indexProgressiveRegion(region) {
      if (
        !route ||
        !activated ||
        rolledBack ||
        root.state === "cleaning" ||
        root.state === "destroyed"
      )
        return claimFault("A progressive native region requires the active route claim");

      claim.addTargets(region);
    },

    createProgressiveOwners(ownerRecords) {
      if (!route || !activated || rolledBack)
        return claimFault("Progressive owners require the active route claim");

      const seen = new Set<string>();

      for (const record of ownerRecords) {
        const existing = progressiveOwnerComponents.get(record.owner);

        if (existing !== undefined && existing !== record.componentId)
          return claimFault("A progressive component owner changed its compiled identity");

        if (
          seen.has(record.owner) ||
          components.has(record.owner) ||
          !record.owner ||
          !record.componentId
        )
          return claimFault("A progressive component owner was already resumed or is invalid");

        seen.add(record.owner);
        progressiveOwnerComponents.set(record.owner, record.componentId);
      }

      return createOwners(ownerRecords);
    },

    prepareProgressiveComponents(incoming, prepare, input) {
      if (!route || !activated || rolledBack)
        return claimFault("Progressive source preparation requires the active route claim");

      const frameRecords = componentRecords(incoming);

      if (input)
        prepareResumeChannelArguments(
          sourceCandidate,
          input.requiredTransfer,
          input.decodeSameArena,
          frameRecords,
          definitions,
        );

      const prepared = prepareComponents(frameRecords, prepare);

      if (!input || input.requiredTransfer === undefined) {
        assertPreparedSourceCapturesBound(owners);
        let currentPopulationCheck: (() => void) | undefined;

        candidateSourcePopulationCheck = () => {
          currentPopulationCheck ??= prepareResumeSourcePopulationCheck(sourceCandidate);
          currentPopulationCheck();
        };
        return prepared;
      }

      sourceCandidate.assertCurrent();

      if (!route.awaitPreparedSources)
        return claimFault("A required progressive transfer has no Host source-preparation gate");

      const preparedSources = route.awaitPreparedSources(sourceCandidate, input);

      return preparedSources
        ? preparedSources
            .then(() => {
              sourceCandidate.assertCurrent();
              assertPreparedSourceCapturesBound(owners);
            })
            .then(() => prepared)
        : (assertPreparedSourceCapturesBound(owners), prepared);
    },

    prepareProgressiveStructure() {
      prepareStructure();
      applyProjections();

      for (const [identity, output] of projectedOutputs) outputs.set(identity, output);
    },

    resumeProgressiveComponents(incoming, prepare) {
      if (!route || !activated || rolledBack)
        return claimFault("Progressive continuations require the active route claim");

      return resumeComponents(componentRecords(incoming), prepare);
    },

    attachProgressive() {
      if (!route || !activated || rolledBack)
        return claimFault("Progressive claims require the active route transaction");

      this.assertNoUnclaimedAsyncBoundaries();
      this.assertNoUnclaimedErrorBoundaries();
      attachPending();
    },

    attach() {
      if (attached) return;

      if ((!route && activated) || rolledBack)
        return claimFault("An inactive response claim cannot attach");

      claims.delete(context);

      attachPending();

      attached = true;
    },

    activate() {
      if (activated) return;

      if (rolledBack) return claimFault("A rejected response claim cannot activate");

      const pending: ClaimedScalarWrite[] = [];
      let selected: ClaimedScalarWrite[] = [];
      let armed = 0;

      try {
        if (!route && ordinaryPublished)
          claim.scalarActivation = { writes: pending, committed: false };

        if (route) activated = true;

        route?.beforeCommit?.();

        if (route) {
          prepareCandidateLogicalCellPublication(sourceCandidate, true)();
          claim.scalarActivation = { writes: pending, committed: false, query: true };
        }

        resumeComponents(records);
        this.assertNoUnclaimedAsyncBoundaries();
        this.assertNoUnclaimedErrorBoundaries();
        this.attach();
        selected = pending.filter((write) => write.select());

        for (const write of selected) {
          armed++;
          write.publish();
        }

        // A later setter may invalidate a previously published sibling.
        for (const write of selected) write.verifyPublished();
        root.commit();

        context.scheduler.requestEffects();

        finishSourceCandidate();
        activated = true;

        if (claim.scalarActivation) {
          claim.scalarActivation.committed = true;
          delete claim.scalarActivation;
          pending.length = 0;
        }
      } catch (error) {
        delete claim.scalarActivation;
        pending.length = 0;

        if (armed) {
          const failures = [error];

          while (armed) {
            try {
              selected[--armed]!.undo();
            } catch (cleanup) {
              failures.push(cleanup);
            }
          }

          try {
            this.rollback(error);
          } catch (cleanup) {
            failures.push(cleanup);
          }

          if (failures.length > 1)
            throw new AggregateError(failures, "Claimed scalar rollback failed", { cause: error });

          throw error;
        }

        if (route && activated) disposeCandidate(error, false);
        else this.rollback(error);

        throw error;
      }
    },

    rollback(reason) {
      if (rolledBack) return;

      if (activated) {
        if (route) disposeCandidate(reason, false);

        return;
      }

      rolledBack = true;

      claims.delete(context);

      disposeCandidate(reason, true);
    },
  };

  progressiveClaimStates.set(tree, captureState);

  if (pendingSourcePreparation) return pendingSourcePreparation.then(() => tree);

  return tree;
}

/** @internal A transport chunk in one response-scoped V1 graph identity table. */
export interface ResumeGraphDeltaV1<Recipe extends { readonly type: string } = never> {
  readonly version: 1;
  readonly objectStart: number;
  readonly root: ResumeValue;
  readonly objects: readonly (ResumeObject | Recipe)[];
  /** Closed native image using encoded values in this same response arena. */
  readonly requiredTransfer?: unknown;
}

/** @internal Persistent object identity encoder for a finite progressive response. */
export interface ResumeGraphEncoderSession<Recipe extends { readonly type: string }> {
  prepare(
    value: unknown,
    prepareTransfer?: (encode: (value: unknown) => ResumeValue) => unknown,
  ): {
    readonly delta: ResumeGraphDeltaV1<Recipe>;
    recheck(): void;
    publish(): void;
    commit(): void;
    discard(): void;
  };
  append(value: unknown): ResumeGraphDeltaV1<Recipe>;
  seal(): number;
  readonly objectCount: number;
}

/** @internal Keep identity and reject mutation after an object has crossed an early frame. */
export function createResumeGraphEncoderSessionWithRecipes<
  Recipe extends { readonly type: string },
>(
  context: RuntimeContext,
  recipe: (value: object) => Recipe | undefined,
): ResumeGraphEncoderSession<Recipe> {
  let identities = new Map<object, number>();
  let originals: object[] = [];
  let signatures: (string | undefined)[] = [];
  let definitions: (ResumeObject | Recipe)[] = [];
  let failed = false;
  let sealed = false;
  let generation = 0;
  let pending: ReturnType<ResumeGraphEncoderSession<Recipe>["prepare"]> | undefined;

  const assertOpen = (): void => {
    if (failed || sealed)
      transferFault("The progressive resume graph session is no longer writable");
  };

  const token = (
    value: unknown,
    identityTable: ReadonlyMap<object, number> = identities,
  ): unknown => {
    if (value === null) return ["null"];
    if (value === undefined) return ["undefined"];
    if (typeof value === "string") return ["string", value];
    if (typeof value === "boolean") return ["boolean", value];

    if (typeof value === "number") {
      if (Number.isNaN(value)) return ["number", "NaN"];
      if (value === Infinity) return ["number", "Infinity"];
      if (value === -Infinity) return ["number", "-Infinity"];
      if (Object.is(value, -0)) return ["number", "-0"];
      return ["number", value];
    }

    if (typeof value === "bigint") return ["bigint", value.toString()];

    if ((typeof value === "object" && value !== null) || typeof value === "function") {
      const identity = identityTable.get(value);

      if (identity === undefined)
        return transferFault("A previously transferred object acquired an uncaptured identity");

      return ["reference", identity];
    }

    return transferFault("Required resume data contains an unsupported value");
  };

  const recipeData = (value: unknown, active = new Set<object>()): unknown => {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return value;

    if (typeof value !== "object" || value === null)
      return transferFault("A resume recipe must contain JSON-safe data");

    if (active.has(value)) return transferFault("A resume recipe must be acyclic");
    const prototype = Object.getPrototypeOf(value);

    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null)
      return transferFault("A resume recipe must be a plain data record");

    active.add(value);
    const entries: unknown[] = [];

    for (const key of Reflect.ownKeys(value)) {
      if (key === "length" && Array.isArray(value)) continue;

      if (typeof key !== "string")
        return transferFault("A resume recipe cannot contain symbol keys");

      const descriptor = Object.getOwnPropertyDescriptor(value, key);

      if (!descriptor || !("value" in descriptor))
        return transferFault("A resume recipe cannot contain accessors");

      entries.push([key, descriptor.enumerable ?? false, recipeData(descriptor.value, active)]);
    }

    active.delete(value);
    entries.sort((left, right) => {
      const a = String((left as unknown[])[0]);
      const b = String((right as unknown[])[0]);

      return a < b ? -1 : a > b ? 1 : 0;
    });
    return Array.isArray(value) ? ["array", value.length, entries] : ["record", entries];
  };

  const currentSignature = (
    value: object,
    identityTable: ReadonlyMap<object, number> = identities,
  ): string => {
    const custom = recipe(value);

    if (custom) return JSON.stringify(["recipe", recipeData(custom)]);

    if (typeof value === "function")
      return transferFault("Required resume data contains an unsupported function value");

    const rendered = serverRenderReference(value);

    if (rendered) {
      if (rendered.owner.context !== context)
        return transferFault("A rendered reference belongs to another server response");

      if (rendered.kind === "native") {
        if (rendered.key === undefined)
          return transferFault("A native rendered reference requires a generated address");

        return JSON.stringify([
          "native-reference",
          rendered.response,
          rendered.owner.identity,
          rendered.nativeKind,
          rendered.key,
          "segments" in rendered ? (rendered.segments ?? null) : null,
        ]);
      }

      return JSON.stringify([
        "render-reference",
        rendered.response,
        rendered.owner.identity,
        rendered.slot,
        token(rendered.output, identityTable),
      ]);
    }

    const prototype = Object.getPrototypeOf(value);
    const isArray = Array.isArray(value) && prototype === Array.prototype;
    const isDate = prototype === Date.prototype;
    const isMap = prototype === Map.prototype;
    const isSet = prototype === Set.prototype;

    if (
      !isArray &&
      !isDate &&
      !isMap &&
      !isSet &&
      prototype !== null &&
      prototype !== Object.prototype
    )
      return transferFault("Required resume data contains an unsupported object prototype");

    const properties: unknown[] = [];

    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string")
        return transferFault("Required resume data contains a symbol property");

      if (isArray && key === "length") continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);

      if (!descriptor || !("value" in descriptor))
        return transferFault("Required resume data contains an accessor property");

      properties.push([
        key,
        token(descriptor.value, identityTable),
        descriptor.enumerable ?? false,
        descriptor.configurable ?? false,
        descriptor.writable ?? false,
      ]);
    }

    const base = [properties, Object.isExtensible(value)];

    if (isArray) {
      const length = Object.getOwnPropertyDescriptor(value, "length")!;

      return JSON.stringify(["array", length.value, length.writable ?? false, base]);
    }

    if (isDate)
      return JSON.stringify([
        "date",
        token(Date.prototype.getTime.call(value), identityTable),
        base,
      ]);

    if (isMap) {
      const entries: unknown[] = [];

      Map.prototype.forEach.call(value, (entry: unknown, key: unknown) =>
        entries.push([token(key, identityTable), token(entry, identityTable)]),
      );
      return JSON.stringify(["map", entries, base]);
    }

    if (isSet) {
      const entries: unknown[] = [];

      Set.prototype.forEach.call(value, (entry: unknown) =>
        entries.push(token(entry, identityTable)),
      );
      return JSON.stringify(["set", entries, base]);
    }

    return JSON.stringify(["object", prototype === null, base]);
  };

  const verify = (
    identityTable: ReadonlyMap<object, number> = identities,
    tracked: readonly object[] = originals,
    expectedSignatures: readonly (string | undefined)[] = signatures,
  ): void => {
    try {
      for (let index = 0; index < tracked.length; index++) {
        const expected = expectedSignatures[index];

        if (expected === undefined || currentSignature(tracked[index]!, identityTable) !== expected)
          transferFault("A previously transferred resume object changed after its first frame");
      }
    } catch (error) {
      if (error instanceof RenderFault) throw error;
      transferFault("A previously transferred resume object could not be revalidated");
    }
  };

  const primitive = (value: unknown): ResumeValue => {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (value === undefined) return { type: "undefined" };

    if (typeof value === "number") {
      if (Number.isNaN(value)) return { type: "number", value: "NaN" };
      if (value === Infinity) return { type: "number", value: "Infinity" };
      if (value === -Infinity) return { type: "number", value: "-Infinity" };
      if (Object.is(value, -0)) return { type: "number", value: "-0" };
      return value;
    }

    if (typeof value === "bigint") return { type: "bigint", value: value.toString() };
    return transferFault("Required resume data contains an unsupported value");
  };

  const prepare = (
    value: unknown,
    prepareTransfer?: (encode: (value: unknown) => ResumeValue) => unknown,
  ): {
    readonly delta: ResumeGraphDeltaV1<Recipe>;
    recheck(): void;
    publish(): void;
    commit(): void;
    discard(): void;
  } => {
    assertOpen();
    if (pending) return transferFault("A progressive resume graph candidate is already prepared");

    try {
      verify();
    } catch (error) {
      failed = true;
      throw error;
    }

    const baseGeneration = generation;
    const stagedIdentities = new Map(identities);
    const stagedOriginals = [...originals];
    const stagedSignatures = [...signatures];
    const stagedDefinitions = [...definitions];
    const objectStart = stagedDefinitions.length;
    const stagedToken = (current: unknown): unknown => token(current, stagedIdentities);

    try {
      const delta: (ResumeObject | Recipe)[] = [];
      const encode = (current: unknown): ResumeValue => {
        if (
          current === null ||
          current === undefined ||
          typeof current === "string" ||
          typeof current === "boolean" ||
          typeof current === "number" ||
          typeof current === "bigint"
        )
          return primitive(current);

        if (typeof current !== "object" && typeof current !== "function")
          return transferFault("Required resume data contains an unsupported value");

        const existing = stagedIdentities.get(current);

        if (existing !== undefined) return { type: "reference", value: existing };

        const identity = stagedDefinitions.length;

        stagedIdentities.set(current, identity);
        stagedOriginals.push(current);
        stagedSignatures.push(undefined);
        stagedDefinitions.push(undefined as unknown as ResumeObject);
        delta.push(undefined as unknown as ResumeObject);

        const custom = recipe(current);

        if (custom) {
          stagedDefinitions[identity] = custom;
          delta[identity - objectStart] = custom;
          stagedSignatures[identity] = JSON.stringify(["recipe", recipeData(custom)]);
          return { type: "reference", value: identity };
        }

        if (typeof current === "function")
          return transferFault("Required resume data contains an unsupported function value");

        const rendered = serverRenderReference(current);

        if (rendered) {
          if (rendered.owner.context !== context)
            return transferFault("A rendered reference belongs to another server response");

          if (rendered.kind === "native" && rendered.key === undefined)
            return transferFault("A native rendered reference requires a generated address");

          const record: ResumeObject =
            rendered.kind === "native"
              ? {
                  type: "native-reference",
                  response: rendered.response,
                  owner: rendered.owner.identity,
                  kind: rendered.nativeKind,
                  key: rendered.key!,
                  ...("segments" in rendered && rendered.segments !== undefined
                    ? {
                        segments: readNativeRangeSegments(
                          rendered.segments,
                          rendered.response,
                          rendered.owner.identity,
                          rendered.nativeKind,
                        )!,
                      }
                    : {}),
                }
              : {
                  type: "render-reference",
                  response: rendered.response,
                  owner: rendered.owner.identity,
                  slot: rendered.slot,
                  output: encode(rendered.output),
                };

          stagedDefinitions[identity] = record;
          delta[identity - objectStart] = record;
          stagedSignatures[identity] =
            rendered.kind === "native"
              ? JSON.stringify([
                  "native-reference",
                  rendered.response,
                  rendered.owner.identity,
                  rendered.nativeKind,
                  rendered.key,
                  "segments" in rendered ? (rendered.segments ?? null) : null,
                ])
              : JSON.stringify([
                  "render-reference",
                  rendered.response,
                  rendered.owner.identity,
                  rendered.slot,
                  stagedToken(rendered.output),
                ]);
          return { type: "reference", value: identity };
        }

        const prototype = Object.getPrototypeOf(current);
        const isArray = Array.isArray(current) && prototype === Array.prototype;
        const isDate = prototype === Date.prototype;
        const isMap = prototype === Map.prototype;
        const isSet = prototype === Set.prototype;

        if (
          !isArray &&
          !isDate &&
          !isMap &&
          !isSet &&
          prototype !== null &&
          prototype !== Object.prototype
        )
          return transferFault("Required resume data contains an unsupported object prototype");

        const captured: { key: string; descriptor: PropertyDescriptor }[] = [];

        for (const key of Reflect.ownKeys(current)) {
          if (typeof key !== "string")
            return transferFault("Required resume data contains a symbol property");

          if (isArray && key === "length") continue;
          const descriptor = Object.getOwnPropertyDescriptor(current, key);

          if (!descriptor || !("value" in descriptor))
            return transferFault("Required resume property " + key + " is an accessor");

          captured.push({ key, descriptor });
        }

        const properties: ResumeProperty[] = [];
        const propertyTokens: unknown[] = [];

        for (const { key, descriptor } of captured) {
          properties.push({
            key,
            value: encode(descriptor.value),
            enumerable: descriptor.enumerable ?? false,
            configurable: descriptor.configurable ?? false,
            writable: descriptor.writable ?? false,
          });
          propertyTokens.push([
            key,
            stagedToken(descriptor.value),
            descriptor.enumerable ?? false,
            descriptor.configurable ?? false,
            descriptor.writable ?? false,
          ]);
        }

        const base = { properties, extensible: Object.isExtensible(current) };
        const baseSignature = [propertyTokens, base.extensible];
        let record: ResumeObject;
        let signature: string;

        if (isArray) {
          const length = Object.getOwnPropertyDescriptor(current, "length")!;

          record = {
            ...base,
            type: "array",
            length: length.value as number,
            lengthWritable: length.writable ?? false,
          };
          signature = JSON.stringify([
            "array",
            length.value,
            length.writable ?? false,
            baseSignature,
          ]);
        } else if (isDate) {
          const time = Date.prototype.getTime.call(current);

          record = { ...base, type: "date", value: encode(time) };
          signature = JSON.stringify(["date", stagedToken(time), baseSignature]);
        } else if (isMap) {
          const raw: [unknown, unknown][] = [];

          Map.prototype.forEach.call(current, (entry: unknown, key: unknown) =>
            raw.push([key, entry]),
          );
          const entries: (readonly [ResumeValue, ResumeValue])[] = [];

          for (const [key, entry] of raw) entries.push([encode(key), encode(entry)]);
          record = { ...base, type: "map", entries };
          signature = JSON.stringify([
            "map",
            raw.map(([key, entry]) => [stagedToken(key), stagedToken(entry)]),
            baseSignature,
          ]);
        } else if (isSet) {
          const raw: unknown[] = [];

          Set.prototype.forEach.call(current, (entry: unknown) => raw.push(entry));
          record = { ...base, type: "set", values: raw.map(encode) };
          signature = JSON.stringify(["set", raw.map(stagedToken), baseSignature]);
        } else {
          record = { ...base, type: "object", nullPrototype: prototype === null };
          signature = JSON.stringify(["object", prototype === null, baseSignature]);
        }

        stagedDefinitions[identity] = record;
        delta[identity - objectStart] = record;
        stagedSignatures[identity] = signature;
        return { type: "reference", value: identity };
      };

      const requiredTransfer = prepareTransfer?.(encode);
      const root = encode(value);
      const candidate: ResumeGraphDeltaV1<Recipe> = {
        version: 1,
        objectStart,
        root,
        objects: delta,
        ...(requiredTransfer === undefined ? {} : { requiredTransfer }),
      };

      try {
        verify(stagedIdentities, stagedOriginals, stagedSignatures);
      } catch (error) {
        failed = true;
        throw error;
      }

      const nextGeneration = generation + 1;
      const recheck = (): void => {
        if (pending !== prepared || baseGeneration !== generation || failed || sealed)
          return transferFault("A stale progressive resume graph candidate cannot publish");

        verify(stagedIdentities, stagedOriginals, stagedSignatures);
      };
      const publish = (): void => {
        identities = stagedIdentities;
        originals = stagedOriginals;
        signatures = stagedSignatures;
        definitions = stagedDefinitions;
        generation = nextGeneration;
        pending = undefined;
      };
      const prepared = {
        delta: candidate,
        recheck,
        publish,
        commit() {
          recheck();
          publish();
        },
        discard() {
          if (pending === prepared) pending = undefined;
        },
      };

      pending = prepared;
      return prepared;
    } catch (error) {
      if (error instanceof RenderFault) throw error;
      return transferFault(
        "Progressive resume data could not be captured as an admitted graph delta",
      );
    }
  };

  const append = (value: unknown): ResumeGraphDeltaV1<Recipe> => {
    const prepared = prepare(value);

    prepared.commit();
    return prepared.delta;
  };

  return {
    prepare,
    append,
    seal() {
      assertOpen();

      if (pending)
        return transferFault(
          "A progressive resume graph candidate must commit or discard before sealing",
        );

      try {
        verify();
        sealed = true;
        return definitions.length;
      } catch (error) {
        failed = true;
        throw error;
      }
    },
    get objectCount() {
      return definitions.length;
    },
  };
}

/** @internal A route-owned classification for recipe identities derivable from raw descriptors. */
export type ResumeGraphRecipeIdentityV1 =
  | { readonly kind: "alias"; readonly key: string }
  | { readonly kind: "unique" };

/**
 * @internal Validate every raw recipe without resolving it, including unreachable recipes.
 * Return "alias" only when equal keys guarantee the same runtime identity in
 * the response; "unique" means distinct raw object IDs stay distinct.
 */
export interface ResumeGraphRecipeInspectionV1 {
  /** Identity shared by recipes only when the route guarantees the same runtime value. */
  readonly identity: ResumeGraphRecipeIdentityV1;
  /** Exact live Owner dependencies referenced by this recipe. */
  readonly ownerIds: readonly string[];
}

export type ResumeGraphRecipeInspectorV1 = (
  entry: Readonly<Record<string, unknown>>,
  responseIdentity: string,
) => ResumeGraphRecipeInspectionV1;

/**
 * @internal Actual route authorities and value hooks for one authorized materialization.
 * Dependency validators must report missing or changed authorities with
 * RenderFault kind "resume-dependency-unavailable".
 */
export interface ProgressiveResumeGraphMaterializerV1 {
  /** Verify that the current route occurrence is still authorized. */
  assertCurrent(): void;
  /** Return an existing active Owner by identity; this lookup must never create or rebind. */
  ownerFor(ownerId: string): Owner | undefined;
  /** Resolve one reachable generated native reference. */
  native(entry: Readonly<Record<string, unknown>>, owner: Owner): Node;
  /** Register one reachable render output with its actual Owner and slot. */
  component(entry: Readonly<Record<string, unknown>>, owner: Owner, output: unknown): void;
  /** Resolve one reachable route recipe against the active route transaction. */
  recipe(entry: Readonly<Record<string, unknown>>): unknown;
  /** Revalidate a previously resolved native reference without resolving or rebinding it. */
  validateNative(entry: Readonly<Record<string, unknown>>, value: unknown, owner: Owner): void;
  /** Revalidate a previously registered render output without registering it again. */
  validateComponent(entry: Readonly<Record<string, unknown>>, value: unknown, owner: Owner): void;
  /** Revalidate recipe-specific query, mapping, and binding authority without resolving it. */
  validateRecipe(entry: Readonly<Record<string, unknown>>, value: unknown): void;
}

/** @internal Validate a server graph without fabricating browser Nodes. */
export function preflightOrdinaryServerResumeGraph(graph: ResumeGraph, identity: string): void {
  const arena = createProgressiveResumeGraphArenaV1(identity, () =>
    transferFault("Ordinary server graphs cannot contain route recipes"),
  );
  const prepared = arena.prepare({
    version: graph.version,
    objectStart: 0,
    root: graph.root,
    objects: graph.objects,
    ...(graph.requiredTransfer === undefined ? {} : { requiredTransfer: graph.requiredTransfer }),
  });

  try {
    prepared.recheck();
  } finally {
    prepared.discard();
  }
}

/** @internal A validated delta awaiting its one permitted raw-table commit or discard. */
export interface PreparedProgressiveResumeGraphDeltaV1 {
  /** First object ID in this delta. */
  readonly objectStart: number;
  /** Object count after committing this delta. */
  readonly objectEnd: number;
  /** Immutable, validated root token. */
  readonly root: ResumeValue;
  /** Native closed transfer image sharing this candidate object table. */
  readonly requiredTransfer?: unknown;
  /** Read one frozen committed-prefix or pending-candidate definition without materializing it. */
  readDefinition(index: number): ProgressiveRawDefinitionV1;
  /** Read candidate record operands while deferring unresolved source recipes until demanded. */
  readOperands(root: ResumeValue, materializer: ProgressiveResumeGraphMaterializerV1): unknown;
  /** Materialize against this exact pending raw and cache candidate. */
  materializeReachable(
    root: ResumeValue,
    materializer: ProgressiveResumeGraphMaterializerV1,
  ): unknown;
  /** Recheck local ownership before the final native seal. */
  recheck(): void;
  /** Publish prepared roots synchronously after the final seal. */
  publish(): void;
  /** Check and publish an ordinary raw-only append. */
  commit(): void;
  /** Discard this candidate without changing the raw table. */
  discard(): void;
}

/** @internal Contiguous, immutable raw definitions; this table contains no decoded values. */
export interface ProgressiveResumeGraphArenaV1 {
  /** Number of raw object definitions committed so far. */
  readonly objectCount: number;
  /** Read one committed, frozen definition without materializing it. */
  readDefinition(index: number): ProgressiveRawDefinitionV1;
  /** Validate all definitions and prepare a one-use contiguous append. */
  prepare(delta: unknown): PreparedProgressiveResumeGraphDeltaV1;
  /** Materialize only reachable committed IDs after currentness; hooks are retained, never rolled back. */
  materializeReachable(
    root: ResumeValue,
    materializer: ProgressiveResumeGraphMaterializerV1,
  ): unknown;
}

export type ProgressiveRawDefinitionV1 = ResumeObject | Readonly<Record<string, unknown>>;
type ProgressiveRawValueKindV1 =
  | "null"
  | "boolean"
  | "string"
  | "number"
  | "bigint"
  | "undefined"
  | "object";

interface ProgressiveRawIdentityV1 {
  readonly kind: ProgressiveRawValueKindV1;
  readonly key: string;
  readonly numberValue?: number;
}

interface ProgressiveStoredDefinitionV1 {
  readonly definition: ProgressiveRawDefinitionV1;
  readonly identity: ProgressiveRawIdentityV1;
  readonly ownerIds: readonly string[];
}

interface ProgressivePendingDefinitionV1 {
  readonly definition: ProgressiveRawDefinitionV1;
  identity?: ProgressiveRawIdentityV1;
  readonly ownerIds: readonly string[];
}

const preparedOperandMaterializers = new WeakMap<object, () => unknown>();

/** @internal Resolve a qualified constructor data operand in its own pending raw arena. */
export function materializePreparedResumeOperand<T>(value: T): T {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return value;

  const materialize = preparedOperandMaterializers.get(value);

  return materialize ? (materialize() as T) : value;
}

interface ProgressiveMaterializedIdentityV1 {
  state: "building" | "operands" | "ready" | "failed";
  value: unknown;
  /** First raw definition that created this identity; render wrappers keep their own claim authority. */
  readonly provenanceRoots: Set<number>;
  failure?: unknown;
}

function progressiveRawFault(message: string): never {
  return transferFault(message);
}

function progressiveDependencyUnavailable(message: string): never {
  throw new RenderFault("resume-dependency-unavailable", message);
}

function progressiveRawRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return progressiveRawFault("Invalid progressive resume record");

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null)
    return progressiveRawFault("Progressive resume records require plain data objects");

  const copied = Object.create(null) as Record<string, unknown>;

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string")
      return progressiveRawFault("Progressive resume records cannot contain symbol keys");

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      return progressiveRawFault("Progressive resume records cannot contain accessors");

    copied[key] = descriptor.value;
  }

  return copied;
}

function progressiveRawOwnerIds(rawOwnerIds: unknown): readonly string[] {
  const ownerIds: string[] = [];
  const seen = new Set<string>();

  for (const value of progressiveRawSequence(rawOwnerIds)) {
    if (typeof value !== "string" || seen.has(value))
      return progressiveRawFault("Progressive recipe Owner dependencies must be unique strings");

    seen.add(value);
    ownerIds.push(value);
  }

  return Object.freeze(ownerIds);
}

function progressiveRawExactRecord(
  value: unknown,
  fields: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  const copied = progressiveRawRecord(value);
  const keys = Object.keys(copied);

  if (
    keys.some((key) => !fields.includes(key) && !optional.includes(key)) ||
    fields.some((field) => !Object.prototype.hasOwnProperty.call(copied, field))
  )
    return progressiveRawFault("A progressive resume record has an unexpected field set");

  return copied;
}

function progressiveRawSequence(value: unknown): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
    return progressiveRawFault("Progressive resume sequences require ordinary arrays");

  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");

  if (
    !lengthDescriptor ||
    !("value" in lengthDescriptor) ||
    typeof lengthDescriptor.value !== "number" ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0 ||
    lengthDescriptor.value > 0xffffffff
  )
    return progressiveRawFault("Invalid progressive resume sequence length");

  const length = lengthDescriptor.value;
  const keys = Reflect.ownKeys(value);

  if (
    keys.length !== length + 1 ||
    keys.some(
      (key) =>
        key !== "length" &&
        (typeof key !== "string" || !/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= length),
    )
  )
    return progressiveRawFault("Progressive resume sequences cannot have holes or extra fields");

  const copied: unknown[] = [];

  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor || !("value" in descriptor))
      return progressiveRawFault("Progressive resume sequences cannot contain accessors");

    copied.push(descriptor.value);
  }

  return copied;
}

function progressiveRawJsonData(value: unknown, active = new Set<object>()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;

  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0))
      return progressiveRawFault("Progressive recipe data requires finite ordinary numbers");

    return value;
  }

  if (typeof value !== "object" || value === null)
    return progressiveRawFault("Progressive recipe data must contain JSON values");

  if (active.has(value))
    return progressiveRawFault("Progressive recipe data cannot contain cycles");

  active.add(value);
  let copied: unknown;

  if (Array.isArray(value)) {
    copied = Object.freeze(
      progressiveRawSequence(value).map((entry) => progressiveRawJsonData(entry, active)),
    );
  } else {
    const record = progressiveRawRecord(value);
    const result = Object.create(null) as Record<string, unknown>;

    for (const key of Object.keys(record))
      result[key] = progressiveRawJsonData(record[key], active);

    copied = Object.freeze(result);
  }

  active.delete(value);

  return copied;
}

function progressiveRawValue(value: unknown, maximumReference: number): ResumeValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;

  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0))
      return progressiveRawFault(
        "Resume numbers require explicit nonfinite and negative-zero tags",
      );

    return value;
  }

  const tagged = progressiveRawRecord(value);

  if (tagged.type === "undefined") {
    progressiveRawExactRecord(value, ["type"]);
    return Object.freeze({ type: "undefined" });
  }

  progressiveRawExactRecord(value, ["type", "value"]);

  if (tagged.type === "reference") {
    const index = nonnegativeInteger(tagged.value, maximumReference);

    return Object.freeze({ type: "reference", value: index });
  }

  if (tagged.type === "number") {
    if (
      tagged.value !== "NaN" &&
      tagged.value !== "Infinity" &&
      tagged.value !== "-Infinity" &&
      tagged.value !== "-0"
    )
      return progressiveRawFault("Invalid progressive resume number tag");

    return Object.freeze({ type: "number", value: tagged.value });
  }

  if (tagged.type === "bigint") {
    if (typeof tagged.value !== "string" || !/^(?:0|-?[1-9]\d*)$/.test(tagged.value))
      return progressiveRawFault("Invalid progressive resume bigint");

    return Object.freeze({ type: "bigint", value: tagged.value });
  }

  return progressiveRawFault("Unsupported progressive resume value tag");
}

function progressiveRawValueIdentity(
  value: ResumeValue,
  identityAt: (index: number) => ProgressiveRawIdentityV1,
): ProgressiveRawIdentityV1 {
  if (value === null) return { kind: "null", key: JSON.stringify(["null"]) };

  if (typeof value === "boolean")
    return { kind: "boolean", key: JSON.stringify(["boolean", value]) };

  if (typeof value === "string") return { kind: "string", key: JSON.stringify(["string", value]) };

  if (typeof value === "number")
    return { kind: "number", key: JSON.stringify(["number", value]), numberValue: value };

  switch (value.type) {
    case "undefined":
      return { kind: "undefined", key: JSON.stringify(["undefined"]) };
    case "number": {
      const numberValue =
        value.value === "NaN"
          ? NaN
          : value.value === "Infinity"
            ? Infinity
            : value.value === "-Infinity"
              ? -Infinity
              : -0;
      const key =
        value.value === "-0"
          ? JSON.stringify(["number", 0])
          : JSON.stringify(["number", value.value]);

      return { kind: "number", key, numberValue };
    }
    case "bigint":
      return { kind: "bigint", key: JSON.stringify(["bigint", value.value]) };
    case "reference":
      return identityAt(value.value);
  }
}

function progressiveRawEntryType(entry: ProgressiveRawDefinitionV1): string {
  return typeof entry.type === "string"
    ? entry.type
    : progressiveRawFault("A progressive resume object has no type");
}

function progressiveRawDateTimeValid(identity: ProgressiveRawIdentityV1): boolean {
  const value = identity.numberValue;

  return (
    identity.kind === "number" &&
    value !== undefined &&
    (Number.isNaN(value) ||
      (Number.isInteger(value) && !Object.is(value, -0) && Math.abs(value) <= 8640000000000000))
  );
}

/**
 * @internal Create a route-scoped raw arena. The recipe inspector is a pure schema and
 * identity check; it must not resolve owners, mappings, DOM ranges, or values.
 */
export function createProgressiveResumeGraphArenaV1(
  responseIdentity: string,
  inspectRecipe: ResumeGraphRecipeInspectorV1,
): ProgressiveResumeGraphArenaV1 {
  if (
    typeof responseIdentity !== "string" ||
    !responseIdentity ||
    typeof inspectRecipe !== "function"
  )
    return progressiveRawFault(
      "A progressive raw graph requires its response identity and recipe inspector",
    );

  let entries: readonly ProgressiveStoredDefinitionV1[] = [];
  let pending: PreparedProgressiveResumeGraphDeltaV1 | undefined;
  let preparing = false;
  let materialized = new Map<string, ProgressiveMaterializedIdentityV1>();
  let ownerSnapshots = new Map<number, Map<string, Owner>>();
  let completedComponents = new Set<number>();
  let failedComponents = new Map<number, unknown>();
  let claimedNatives = new Set<number>();
  let failedNativeClaims = new Map<number, unknown>();
  let materializing = false;

  type MaterializationState = {
    readonly entries: readonly ProgressiveStoredDefinitionV1[];
    readonly materialized: typeof materialized;
    readonly ownerSnapshots: typeof ownerSnapshots;
    readonly completedComponents: typeof completedComponents;
    readonly failedComponents: typeof failedComponents;
    readonly claimedNatives: typeof claimedNatives;
    readonly failedNativeClaims: typeof failedNativeClaims;
  };

  const readOperands = (
    root: ResumeValue,
    materializer: ProgressiveResumeGraphMaterializerV1,
    state: MaterializationState,
    assertPending: () => void,
  ): unknown => {
    const raw = state.entries;
    const records = state.materialized;
    const reading = new Set<string>();
    const read = (token: ResumeValue): unknown => {
      assertPending();

      if (token === null || typeof token !== "object") return token;

      if (token.type === "undefined") return undefined;
      if (token.type === "bigint") return BigInt(token.value);

      if (token.type === "number")
        return token.value === "NaN"
          ? NaN
          : token.value === "Infinity"
            ? Infinity
            : token.value === "-Infinity"
              ? -Infinity
              : -0;

      const stored = raw[token.value];

      if (!stored)
        return progressiveRawFault(
          "A constructor operand references an unavailable raw definition",
        );

      const previous = records.get(stored.identity.key);

      if (previous) {
        if (previous.state === "failed") throw previous.failure;

        if (previous.state === "building")
          return progressiveRawFault("A constructor operand has an unresolved recipe cycle");

        return previous.value;
      }

      materializer.assertCurrent();
      const definition = stored.definition;
      const type = progressiveRawEntryType(definition);
      const entry = definition as Readonly<Record<string, unknown>>;
      const cached: ProgressiveMaterializedIdentityV1 = {
        state: "building",
        value: undefined,
        provenanceRoots: new Set([token.value]),
      };

      records.set(stored.identity.key, cached);

      try {
        if (type === "route-recipe") {
          cached.value = materializer.recipe(entry);
          cached.state = "ready";

          return cached.value;
        }

        if (type === "native-reference") {
          const owner = materializer.ownerFor(entry.owner as string);

          if (!owner)
            return progressiveDependencyUnavailable(
              "A constructor operand has no actual native Owner",
            );

          cached.value = materializer.native(entry, owner);
          state.claimedNatives.add(token.value);
          cached.state = "ready";

          return cached.value;
        }

        if (type === "render-reference") {
          records.delete(stored.identity.key);

          if (reading.has(stored.identity.key))
            return progressiveRawFault("A constructor operand has a recursive rendered identity");

          reading.add(stored.identity.key);
          const value = read(
            (definition as Extract<ResumeObject, { readonly type: "render-reference" }>).output,
          );

          reading.delete(stored.identity.key);

          return value;
        }

        let value: object;

        if (type === "object")
          value = Object.create(entry.nullPrototype ? null : Object.prototype) as object;
        else if (type === "array") {
          const array: unknown[] = [];

          array.length = entry.length as number;
          value = array;
        } else if (type === "map") value = new Map();
        else if (type === "set") value = new Set();
        else if (type === "date") value = new Date(0);
        else return progressiveRawFault("A constructor operand has an unsupported raw kind");

        cached.value = value;
        cached.state = "operands";
        preparedOperandMaterializers.set(value, () => {
          assertPending();
          return materializeReachable(token, materializer, state);
        });

        for (const property of (definition as ResumeObjectBase).properties) {
          Object.defineProperty(value, property.key, {
            get: () => read(property.value),
            enumerable: property.enumerable,
            configurable: true,
          });
        }

        if (type === "map") {
          for (const [key, item] of (definition as Extract<ResumeObject, { readonly type: "map" }>)
            .entries)
            Map.prototype.set.call(value, read(key), read(item));
        } else if (type === "set") {
          for (const item of (definition as Extract<ResumeObject, { readonly type: "set" }>).values)
            Set.prototype.add.call(value, read(item));
        } else if (type === "date") {
          Date.prototype.setTime.call(
            value,
            read((definition as Extract<ResumeObject, { readonly type: "date" }>).value) as number,
          );
        }

        materializer.assertCurrent();

        return value;
      } catch (failure) {
        cached.state = "failed";
        cached.failure = failure;
        throw failure;
      }
    };

    return read(progressiveRawValue(root, raw.length - 1));
  };

  const materializeReachable = (
    root: ResumeValue,
    materializer: ProgressiveResumeGraphMaterializerV1,
    candidate?: MaterializationState,
  ): unknown => {
    const state = candidate ?? {
      entries,
      materialized,
      ownerSnapshots,
      completedComponents,
      failedComponents,
      claimedNatives,
      failedNativeClaims,
    };
    const {
      entries: rawEntries,
      materialized: values,
      ownerSnapshots: snapshots,
      completedComponents: components,
      failedComponents: componentFailures,
      claimedNatives: natives,
      failedNativeClaims: nativeFailures,
    } = state;

    if (materializing)
      return progressiveRawFault("Progressive graph materialization cannot be reentered");

    if ((pending && !candidate) || preparing)
      return progressiveRawFault(
        "Progressive graph materialization requires its exact pending candidate",
      );

    materializing = true;

    try {
      materializer.assertCurrent();
      const admittedRoot = progressiveRawValue(root, rawEntries.length - 1);
      const referenceIds = (value: ResumeValue): readonly number[] =>
        value && typeof value === "object" && value.type === "reference" ? [value.value] : [];
      const definitionReferences = (definition: ProgressiveRawDefinitionV1): readonly number[] => {
        const references: number[] = [];
        const add = (value: ResumeValue): void => {
          references.push(...referenceIds(value));
        };
        const addProperties = (value: ResumeObjectBase): void => {
          for (const property of value.properties) add(property.value);
        };

        switch (progressiveRawEntryType(definition)) {
          case "object":
          case "array":
            addProperties(definition as ResumeObjectBase);
            break;
          case "date": {
            const value = definition as Extract<ResumeObject, { readonly type: "date" }>;

            addProperties(value);
            add(value.value);
            break;
          }
          case "map": {
            const value = definition as Extract<ResumeObject, { readonly type: "map" }>;

            addProperties(value);

            for (const [key, entry] of value.entries) {
              add(key);
              add(entry);
            }

            break;
          }
          case "set": {
            const value = definition as Extract<ResumeObject, { readonly type: "set" }>;

            addProperties(value);
            for (const entry of value.values) add(entry);
            break;
          }
          case "render-reference":
            add(
              (definition as Extract<ResumeObject, { readonly type: "render-reference" }>).output,
            );
            break;
        }

        return references;
      };
      const reachableIds = new Set<number>();
      const reachableQueue = [...referenceIds(admittedRoot)];

      for (let cursor = 0; cursor < reachableQueue.length; cursor++) {
        const id = reachableQueue[cursor]!;

        if (!Number.isSafeInteger(id) || id < 0 || id >= rawEntries.length)
          return progressiveRawFault(
            "A progressive graph root references an uncommitted definition",
          );

        if (reachableIds.has(id)) continue;
        reachableIds.add(id);
        reachableQueue.push(...definitionReferences(rawEntries[id]!.definition));
      }

      const validationIds = new Set<number>();
      const validationQueue = [...reachableIds];

      for (let cursor = 0; cursor < validationQueue.length; cursor++) {
        const id = validationQueue[cursor]!;

        if (!Number.isSafeInteger(id) || id < 0 || id >= rawEntries.length)
          return progressiveRawFault(
            "A cached progressive graph dependency is outside the raw table",
          );

        if (validationIds.has(id)) continue;
        validationIds.add(id);

        const entry = rawEntries[id]!;
        const cached = values.get(entry.identity.key);

        if (cached?.state === "failed") throw cached.failure;

        if (cached?.state === "building")
          return progressiveRawFault("An earlier progressive graph materialization did not finish");

        if (cached) validationQueue.push(...cached.provenanceRoots);
        validationQueue.push(...definitionReferences(entry.definition));
      }

      const ownerForEntry = (id: number, ownerId: string, pass: Map<string, Owner>): Owner => {
        let owner: Owner | undefined;

        try {
          owner = materializer.ownerFor(ownerId);
        } catch {
          return progressiveDependencyUnavailable(
            "A progressive graph Owner dependency is unavailable",
          );
        }

        if (!owner)
          return progressiveDependencyUnavailable(
            "A progressive graph Owner dependency is unavailable",
          );

        try {
          owner.assertActive();
        } catch {
          return progressiveDependencyUnavailable(
            "A progressive graph Owner dependency is no longer active",
          );
        }

        if (pass.has(ownerId) && pass.get(ownerId) !== owner)
          return progressiveDependencyUnavailable(
            "A progressive graph Owner identity changed during materialization",
          );

        pass.set(ownerId, owner);

        const snapshot = snapshots.get(id);

        if (snapshot?.has(ownerId) && snapshot.get(ownerId) !== owner)
          return progressiveDependencyUnavailable(
            "A progressive graph Owner dependency cannot be rebound",
          );

        return owner;
      };
      const ownersForEntry = (id: number, pass: Map<string, Owner>): void => {
        for (const ownerId of rawEntries[id]!.ownerIds) ownerForEntry(id, ownerId, pass);
      };
      const captureOwnersForEntry = (id: number, pass: Map<string, Owner>): void => {
        let snapshot = snapshots.get(id);

        if (!snapshot) {
          snapshot = new Map();
          snapshots.set(id, snapshot);
        }

        for (const ownerId of rawEntries[id]!.ownerIds) {
          const owner = pass.get(ownerId) ?? ownerForEntry(id, ownerId, pass);

          snapshot.set(ownerId, owner);
        }
      };
      const validateSpecial = (id: number, value: unknown, pass: Map<string, Owner>): void => {
        const stored = rawEntries[id]!;
        const definition = stored.definition as Readonly<Record<string, unknown>>;
        const type = progressiveRawEntryType(stored.definition);

        if (type === "native-reference") {
          materializer.validateNative(
            definition,
            value,
            ownerForEntry(id, definition.owner as string, pass),
          );
        } else if (type === "render-reference") {
          materializer.validateComponent(
            definition,
            value,
            ownerForEntry(id, definition.owner as string, pass),
          );
        } else if (type === "route-recipe") {
          materializer.validateRecipe(definition, value);
        }
      };

      const preflightOwners = new Map<string, Owner>();

      for (const id of validationIds) {
        if (componentFailures.has(id)) throw componentFailures.get(id);
        if (nativeFailures.has(id)) throw nativeFailures.get(id);
        ownersForEntry(id, preflightOwners);
      }

      for (const id of validationIds) {
        const stored = rawEntries[id]!;
        const cached = values.get(stored.identity.key);
        const type = progressiveRawEntryType(stored.definition);

        if (
          cached?.state === "ready" &&
          (type === "route-recipe" ||
            (type === "native-reference" && natives.has(id)) ||
            (type === "render-reference" && components.has(id)))
        ) {
          materializer.assertCurrent();
          validateSpecial(id, cached.value, preflightOwners);
        }
      }

      const groups = new Map<string, number[]>();

      for (const id of reachableIds) {
        const key = rawEntries[id]!.identity.key;
        const group = groups.get(key);

        if (group) group.push(id);
        else groups.set(key, [id]);
      }

      const newRecord = (
        key: string,
        id: number,
        state: ProgressiveMaterializedIdentityV1["state"],
        value: unknown,
        intrinsicProvenance = true,
      ) => {
        const record: ProgressiveMaterializedIdentityV1 = {
          state,
          value,
          provenanceRoots: new Set(intrinsicProvenance ? [id] : []),
        };

        values.set(key, record);
        return record;
      };

      for (const id of reachableIds) {
        const stored = rawEntries[id]!;

        if (progressiveRawEntryType(stored.definition) !== "native-reference" || natives.has(id))
          continue;

        if (nativeFailures.has(id)) throw nativeFailures.get(id);
        const key = stored.identity.key;
        const definition = stored.definition as Readonly<Record<string, unknown>>;
        const owner = ownerForEntry(id, definition.owner as string, preflightOwners);

        materializer.assertCurrent();
        let value: Node;

        captureOwnersForEntry(id, preflightOwners);

        try {
          value = materializer.native(definition, owner);
          natives.add(id);
        } catch (failure) {
          nativeFailures.set(id, failure);
          const failed = values.get(key) ?? newRecord(key, id, "failed", undefined);

          failed.state = "failed";
          failed.failure = failure;
          throw failure;
        }

        let cached = values.get(key);

        if (cached?.state === "failed") throw cached.failure;

        if (cached?.state === "building")
          return progressiveRawFault(
            "A native reference collided with an incomplete progressive graph identity",
          );

        if (cached && !Object.is(cached.value, value)) {
          const failure = new RenderFault(
            "resume-dependency-unavailable",
            "A progressive native reference no longer resolves to its captured Node",
          );

          nativeFailures.set(id, failure);
          cached.state = "failed";
          cached.failure = failure;
          throw failure;
        }

        if (!cached) cached = newRecord(key, id, "ready", value);
        materializer.assertCurrent();
      }

      for (const [key, ids] of groups) {
        const cached = values.get(key);

        if (cached) {
          if (cached.state === "failed") throw cached.failure;

          if (cached.state === "building")
            return progressiveRawFault(
              "A progressive graph identity is only partially materialized",
            );

          continue;
        }

        const id = ids.find(
          (candidate) =>
            progressiveRawEntryType(rawEntries[candidate]!.definition) === "route-recipe",
        );

        if (id === undefined) continue;

        const definition = rawEntries[id]!.definition as Readonly<Record<string, unknown>>;

        materializer.assertCurrent();
        ownersForEntry(id, preflightOwners);
        captureOwnersForEntry(id, preflightOwners);
        const record = newRecord(key, id, "building", undefined);

        try {
          record.value = materializer.recipe(definition);
          record.state = "ready";
        } catch (failure) {
          record.state = "failed";
          record.failure = failure;
          throw failure;
        }

        materializer.assertCurrent();
      }

      const ordinaryTypes = new Set(["object", "array", "date", "map", "set"]);
      const ordinaryKeys = new Set<string>();

      for (const [key, ids] of groups) {
        const existing = values.get(key);

        if (existing?.state === "operands") {
          ordinaryKeys.add(key);
          continue;
        }

        if (existing) continue;
        const id = ids.find((candidate) =>
          ordinaryTypes.has(progressiveRawEntryType(rawEntries[candidate]!.definition)),
        );

        if (id === undefined) continue;
        const definition = rawEntries[id]!.definition as Readonly<Record<string, unknown>>;
        let value: unknown;

        switch (definition.type) {
          case "object":
            value = Object.create(definition.nullPrototype ? null : Object.prototype) as object;
            break;
          case "array": {
            const array: unknown[] = [];

            array.length = definition.length as number;
            value = array;
            break;
          }
          case "date":
            value = new Date(0);
            break;
          case "map":
            value = new Map<unknown, unknown>();
            break;
          case "set":
            value = new Set<unknown>();
            break;
          default:
            return progressiveRawFault("A progressive ordinary definition has no supported shell");
        }

        newRecord(key, id, "building", value);
        ordinaryKeys.add(key);
      }

      function decodeValue(value: ResumeValue, resolving: Set<number>): unknown {
        if (
          value === null ||
          typeof value === "string" ||
          typeof value === "boolean" ||
          typeof value === "number"
        )
          return value;

        switch (value.type) {
          case "undefined":
            return undefined;
          case "number":
            return value.value === "NaN"
              ? NaN
              : value.value === "Infinity"
                ? Infinity
                : value.value === "-Infinity"
                  ? -Infinity
                  : -0;
          case "bigint":
            return BigInt(value.value);
          case "reference": {
            const target = rawEntries[value.value];

            if (!target)
              return progressiveRawFault(
                "A progressive graph reference is outside the committed table",
              );

            let cached = values.get(target.identity.key);

            if (!cached && progressiveRawEntryType(target.definition) === "render-reference") {
              ensureRender(value.value, resolving);
              cached = values.get(target.identity.key);
            }

            if (!cached)
              return progressiveRawFault("A progressive graph reference was not materialized");

            if (cached.state === "failed") throw cached.failure;
            return cached.value;
          }
        }
      }
      function ensureRender(id: number, resolving: Set<number>): unknown {
        const stored = rawEntries[id]!;
        const key = stored.identity.key;
        const cached = values.get(key);

        if (cached) {
          if (cached.state === "failed") throw cached.failure;
          return cached.value;
        }

        if (progressiveRawEntryType(stored.definition) !== "render-reference")
          return progressiveRawFault("A progressive render identity has no output definition");

        if (resolving.has(id))
          return progressiveRawFault(
            "A progressive rendered reference has no concrete output identity",
          );

        resolving.add(id);
        const definition = stored.definition as Extract<
          ResumeObject,
          { readonly type: "render-reference" }
        >;
        const value = decodeValue(definition.output, resolving);

        resolving.delete(id);
        const resolved = values.get(key);

        if (resolved) {
          if (resolved.state === "failed") throw resolved.failure;

          if (!Object.is(resolved.value, value))
            return progressiveRawFault(
              "Progressive rendered references disagree on their output identity",
            );

          return resolved.value;
        }

        return newRecord(key, id, "ready", value, false).value;
      }

      for (const id of reachableIds) {
        if (progressiveRawEntryType(rawEntries[id]!.definition) === "render-reference")
          ensureRender(id, new Set());
      }

      const propertyValues = (definition: ProgressiveRawDefinitionV1): readonly ResumeProperty[] =>
        (definition as ResumeObjectBase).properties;
      const hydrateOrdinary = (id: number): void => {
        const stored = rawEntries[id]!;
        const definition = stored.definition as Readonly<Record<string, unknown>>;
        const value = values.get(stored.identity.key)!.value as object;
        const type = progressiveRawEntryType(stored.definition);

        if (type === "date") {
          const time = decodeValue(
            (stored.definition as Extract<ResumeObject, { readonly type: "date" }>).value,
            new Set(),
          );

          if (typeof time !== "number")
            return progressiveRawFault("Invalid progressive resume Date value");

          Date.prototype.setTime.call(value, time);

          if (!Object.is(Date.prototype.getTime.call(value), time))
            return progressiveRawFault("Invalid progressive resume Date timestamp");
        } else if (type === "map") {
          Map.prototype.clear.call(value);

          for (const [key, entry] of (
            stored.definition as Extract<ResumeObject, { readonly type: "map" }>
          ).entries) {
            const decodedKey = decodeValue(key, new Set());

            if (Map.prototype.has.call(value, decodedKey))
              return progressiveRawFault("Duplicate progressive resume Map key");

            Map.prototype.set.call(value, decodedKey, decodeValue(entry, new Set()));
          }
        } else if (type === "set") {
          Set.prototype.clear.call(value);

          for (const entry of (stored.definition as Extract<ResumeObject, { readonly type: "set" }>)
            .values) {
            const decoded = decodeValue(entry, new Set());

            if (Set.prototype.has.call(value, decoded))
              return progressiveRawFault("Duplicate progressive resume Set value");

            Set.prototype.add.call(value, decoded);
          }
        }

        if (
          type === "object" ||
          type === "array" ||
          type === "date" ||
          type === "map" ||
          type === "set"
        ) {
          for (const property of propertyValues(stored.definition)) {
            Object.defineProperty(value, property.key, {
              value: decodeValue(property.value, new Set()),
              enumerable: property.enumerable,
              configurable: property.configurable,
              writable: property.writable,
            });
          }

          if (
            type === "array" &&
            (stored.definition as Extract<ResumeObject, { readonly type: "array" }>)
              .lengthWritable === false
          )
            Object.defineProperty(value, "length", { writable: false });

          if (definition.extensible === false) Object.preventExtensions(value);
        }
      };

      for (const id of reachableIds) {
        const stored = rawEntries[id]!;

        if (
          !ordinaryKeys.has(stored.identity.key) ||
          !ordinaryTypes.has(progressiveRawEntryType(stored.definition))
        )
          continue;

        const record = values.get(stored.identity.key)!;

        try {
          hydrateOrdinary(id);
          preparedOperandMaterializers.delete(record.value as object);
          record.state = "ready";
          ordinaryKeys.delete(stored.identity.key);
        } catch (failure) {
          record.state = "failed";
          record.failure = failure;
          throw failure;
        }
      }

      if (ordinaryKeys.size)
        return progressiveRawFault("A progressive ordinary identity was not fully hydrated");

      for (const id of reachableIds) {
        const stored = rawEntries[id]!;

        if (progressiveRawEntryType(stored.definition) !== "render-reference") continue;
        if (componentFailures.has(id)) throw componentFailures.get(id);
        if (components.has(id)) continue;
        const definition = stored.definition as Readonly<Record<string, unknown>>;
        const record = values.get(stored.identity.key)!;
        const owner = ownerForEntry(id, definition.owner as string, preflightOwners);

        materializer.assertCurrent();
        captureOwnersForEntry(id, preflightOwners);

        try {
          materializer.component(definition, owner, record.value);
          components.add(id);
        } catch (failure) {
          componentFailures.set(id, failure);
          throw failure;
        }

        materializer.assertCurrent();
      }

      for (const key of groups.keys()) {
        const cached = values.get(key);

        if (!cached || cached.state !== "ready")
          return progressiveRawFault("A progressive graph identity did not finish materializing");
      }

      materializer.assertCurrent();
      const finalOwners = new Map<string, Owner>();

      for (const id of validationIds) {
        const stored = rawEntries[id]!;

        ownersForEntry(id, finalOwners);
        const cached = values.get(stored.identity.key);

        if (!cached || cached.state !== "ready")
          return progressiveRawFault("A progressive cached dependency is not materialized");

        const type = progressiveRawEntryType(stored.definition);

        if (type === "render-reference" && !components.has(id))
          return progressiveRawFault(
            "A cached progressive render dependency has no completed claim hook",
          );

        if (type === "native-reference" && !natives.has(id))
          return progressiveRawFault(
            "A cached progressive native dependency has no captured claim",
          );

        if (type === "native-reference" || type === "render-reference" || type === "route-recipe") {
          materializer.assertCurrent();
          validateSpecial(id, cached.value, finalOwners);
        }
      }

      materializer.assertCurrent();
      for (const id of validationIds) captureOwnersForEntry(id, finalOwners);
      return decodeValue(admittedRoot, new Set());
    } catch (failure) {
      for (const record of values.values()) {
        if (record.state === "building") {
          record.state = "failed";
          record.failure = failure;
        }
      }

      throw failure;
    } finally {
      materializing = false;
    }
  };

  return {
    get objectCount() {
      return entries.length;
    },

    readDefinition(index) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= entries.length)
        return progressiveRawFault("Invalid progressive raw graph definition index");

      return entries[index]!.definition;
    },

    materializeReachable,

    prepare(inputValue) {
      if (pending || preparing || materializing)
        return progressiveRawFault(
          "A progressive raw graph candidate is already preparing, prepared, or materializing",
        );

      preparing = true;

      try {
        const input = progressiveRawExactRecord(
          inputValue,
          ["version", "objectStart", "root", "objects"],
          ["requiredTransfer"],
        );

        if (input.version !== 1)
          return progressiveRawFault("Unsupported progressive raw graph version");

        const objectStart = nonnegativeInteger(input.objectStart, Number.MAX_SAFE_INTEGER);

        if (objectStart !== entries.length)
          return progressiveRawFault("Progressive raw graph identities are not contiguous");

        const rawAdditions = progressiveRawSequence(input.objects);
        const objectEnd = objectStart + rawAdditions.length;

        if (!Number.isSafeInteger(objectEnd) || objectEnd > 0xffffffff)
          return progressiveRawFault("Progressive raw graph object table is too large");

        const root = progressiveRawValue(input.root, objectEnd - 1);
        const additions: ProgressivePendingDefinitionV1[] = [];

        const captureProperties = (
          value: unknown,
          arrayLength?: number,
        ): readonly ResumeProperty[] => {
          const seen = new Set<string>();
          const captured = progressiveRawSequence(value).map((propertyValue): ResumeProperty => {
            const property = progressiveRawExactRecord(propertyValue, [
              "key",
              "value",
              "enumerable",
              "configurable",
              "writable",
            ]);

            if (typeof property.key !== "string" || seen.has(property.key))
              return progressiveRawFault("Invalid or duplicate progressive resume property");

            if (arrayLength !== undefined) {
              if (property.key === "length")
                return progressiveRawFault("Invalid progressive resume array property");

              const index = Number(property.key);

              if (
                String(index) === property.key &&
                Number.isInteger(index) &&
                index >= 0 &&
                index < 0xffffffff &&
                index >= arrayLength
              )
                return progressiveRawFault("Progressive resume array property exceeds its length");
            }

            seen.add(property.key);
            return Object.freeze({
              key: property.key,
              value: progressiveRawValue(property.value, objectEnd - 1),
              enumerable: boolean(property.enumerable),
              configurable: boolean(property.configurable),
              writable: boolean(property.writable),
            });
          });

          return Object.freeze(captured);
        };

        const uniqueObjectIdentity = (index: number): ProgressiveRawIdentityV1 => ({
          kind: "object",
          key: JSON.stringify(["object", index]),
        });

        for (let offset = 0; offset < rawAdditions.length; offset++) {
          const index = objectStart + offset;
          const source = progressiveRawRecord(rawAdditions[offset]);
          const type = source.type;
          let definition: ProgressiveRawDefinitionV1;
          let identity: ProgressiveRawIdentityV1 | undefined;
          let ownerIds: readonly string[] = Object.freeze([]);

          if (
            type === "object" ||
            type === "array" ||
            type === "date" ||
            type === "map" ||
            type === "set"
          ) {
            const extra =
              type === "object"
                ? ["nullPrototype"]
                : type === "array"
                  ? ["length", "lengthWritable"]
                  : type === "date"
                    ? ["value"]
                    : type === "map"
                      ? ["entries"]
                      : ["values"];
            const fields = progressiveRawExactRecord(rawAdditions[offset], [
              "type",
              "properties",
              "extensible",
              ...extra,
            ]);
            const extensible = boolean(fields.extensible);

            if (type === "object") {
              definition = Object.freeze({
                type,
                properties: captureProperties(fields.properties),
                extensible,
                nullPrototype: boolean(fields.nullPrototype),
              });
              identity = uniqueObjectIdentity(index);
            } else if (type === "array") {
              const length = nonnegativeInteger(fields.length, 0xffffffff);

              definition = Object.freeze({
                type,
                properties: captureProperties(fields.properties, length),
                extensible,
                length,
                lengthWritable: boolean(fields.lengthWritable),
              });
              identity = uniqueObjectIdentity(index);
            } else if (type === "date") {
              definition = Object.freeze({
                type,
                properties: captureProperties(fields.properties),
                extensible,
                value: progressiveRawValue(fields.value, objectEnd - 1),
              });
              identity = uniqueObjectIdentity(index);
            } else if (type === "map") {
              const mapEntries = progressiveRawSequence(fields.entries).map((pairValue) => {
                const pair = progressiveRawSequence(pairValue);

                if (pair.length !== 2)
                  return progressiveRawFault("Invalid progressive resume Map entry");

                return Object.freeze([
                  progressiveRawValue(pair[0], objectEnd - 1),
                  progressiveRawValue(pair[1], objectEnd - 1),
                ] as const);
              });

              definition = Object.freeze({
                type,
                properties: captureProperties(fields.properties),
                extensible,
                entries: Object.freeze(mapEntries),
              });
              identity = uniqueObjectIdentity(index);
            } else {
              definition = Object.freeze({
                type,
                properties: captureProperties(fields.properties),
                extensible,
                values: Object.freeze(
                  progressiveRawSequence(fields.values).map((entry) =>
                    progressiveRawValue(entry, objectEnd - 1),
                  ),
                ),
              });
              identity = uniqueObjectIdentity(index);
            }
          } else if (type === "native-reference") {
            const fields = progressiveRawExactRecord(
              rawAdditions[offset],
              ["type", "response", "owner", "kind", "key"],
              ["segments"],
            );
            const response = fields.response;
            const owner = fields.owner;
            const kind = fields.kind;
            const key = fields.key;

            if (
              response !== responseIdentity ||
              typeof owner !== "string" ||
              (kind !== "element" && kind !== "text" && kind !== "child") ||
              typeof key !== "string"
            )
              return progressiveRawFault("Invalid progressive native reference authority");

            let address: unknown;

            try {
              address = JSON.parse(decodeURIComponent(key));
            } catch {
              return progressiveRawFault("Invalid progressive native reference address");
            }

            const addressParts = progressiveRawSequence(address);

            if (
              addressParts.length !== 3 ||
              addressParts[0] !== responseIdentity ||
              addressParts[1] !== owner ||
              typeof addressParts[2] !== "string"
            )
              return progressiveRawFault("Conflicting progressive native reference address");

            const segments = readNativeRangeSegments(
              fields.segments,
              responseIdentity,
              owner,
              kind,
            );

            definition = Object.freeze({
              type,
              response: responseIdentity,
              owner,
              kind,
              key,
              ...(segments === undefined ? {} : { segments }),
            });
            ownerIds = Object.freeze([owner]);
            identity = {
              kind: "object",
              key: JSON.stringify(["native", responseIdentity, owner, kind, key, segments ?? null]),
            };
          } else if (type === "render-reference") {
            const fields = progressiveRawExactRecord(rawAdditions[offset], [
              "type",
              "response",
              "owner",
              "slot",
              "output",
            ]);
            const response = fields.response;
            const owner = fields.owner;
            const slot = fields.slot;

            if (
              response !== responseIdentity ||
              typeof owner !== "string" ||
              typeof slot !== "string"
            )
              return progressiveRawFault("Invalid progressive render reference authority");

            definition = Object.freeze({
              type,
              response: responseIdentity,
              owner,
              slot,
              output: progressiveRawValue(fields.output, objectEnd - 1),
            });
            ownerIds = Object.freeze([owner]);
          } else if (type === "route-recipe") {
            const recipe = progressiveRawJsonData(rawAdditions[offset]);

            if (typeof recipe !== "object" || recipe === null || Array.isArray(recipe))
              return progressiveRawFault("Invalid progressive route recipe definition");

            const recipeRecord = recipe as Readonly<Record<string, unknown>>;
            const inspection = progressiveRawExactRecord(
              inspectRecipe(recipe as Readonly<Record<string, unknown>>, responseIdentity),
              ["identity", "ownerIds"],
            );
            const classified = progressiveRawRecord(inspection.identity);

            ownerIds = progressiveRawOwnerIds(inspection.ownerIds);

            if (classified.kind === "unique") {
              progressiveRawExactRecord(inspection.identity, ["kind"]);
              identity = {
                kind: "object",
                key: JSON.stringify(["route-recipe", index]),
              };
            } else if (classified.kind === "alias") {
              progressiveRawExactRecord(inspection.identity, ["kind", "key"]);

              if (typeof classified.key !== "string" || typeof recipeRecord.recipe !== "string")
                return progressiveRawFault("Invalid progressive route recipe identity");

              identity = {
                kind: "object",
                key: JSON.stringify(["route-recipe", recipeRecord.recipe, classified.key]),
              };
            } else {
              return progressiveRawFault("Unsupported progressive route recipe identity");
            }

            definition = recipe as Readonly<Record<string, unknown>>;
          } else {
            return progressiveRawFault("Unsupported progressive resume object type");
          }

          additions.push({ definition, ownerIds, ...(identity ? { identity } : {}) });
        }

        const identityAt = (index: number): ProgressiveRawIdentityV1 => {
          if (index < 0 || index >= objectEnd)
            return progressiveRawFault("Invalid progressive raw graph reference");

          if (index < objectStart) return entries[index]!.identity;
          const candidate = additions[index - objectStart]!;

          if (candidate.identity) return candidate.identity;

          const visiting = new Set<number>();
          const chain: number[] = [];
          let current = index;
          let identity: ProgressiveRawIdentityV1 | undefined;

          while (!identity) {
            if (current < objectStart) {
              identity = entries[current]!.identity;
              break;
            }

            const currentCandidate = additions[current - objectStart]!;

            if (currentCandidate.identity) {
              identity = currentCandidate.identity;
              break;
            }

            const currentDefinition = currentCandidate.definition;

            if (progressiveRawEntryType(currentDefinition) !== "render-reference")
              return progressiveRawFault("A progressive raw object has no derivable identity");

            if (visiting.has(current))
              return progressiveRawFault("A rendered reference has no concrete output identity");

            visiting.add(current);
            chain.push(current);
            const output = (
              currentDefinition as Extract<ResumeObject, { readonly type: "render-reference" }>
            ).output;

            if (output && typeof output === "object" && output.type === "reference") {
              current = output.value;
            } else {
              identity = progressiveRawValueIdentity(output, identityAt);
            }
          }

          for (const identityIndex of chain)
            additions[identityIndex - objectStart]!.identity = identity;

          return identity;
        };

        for (let offset = 0; offset < additions.length; offset++) {
          const definition = additions[offset]!.definition;

          if (progressiveRawEntryType(definition) === "render-reference")
            identityAt(objectStart + offset);
        }

        const identityForValue = (value: ResumeValue) =>
          progressiveRawValueIdentity(value, identityAt);

        for (let offset = 0; offset < additions.length; offset++) {
          const definition = additions[offset]!.definition;
          const type = progressiveRawEntryType(definition);

          if (type === "date") {
            const time = identityForValue(
              (definition as Extract<ResumeObject, { readonly type: "date" }>).value,
            );

            if (!progressiveRawDateTimeValid(time))
              return progressiveRawFault("Invalid progressive resume Date value");
          } else if (type === "map") {
            const seen = new Set<string>();

            for (const pair of (definition as Extract<ResumeObject, { readonly type: "map" }>)
              .entries) {
              const key = identityForValue(pair[0]).key;

              if (seen.has(key)) return progressiveRawFault("Duplicate progressive resume Map key");

              seen.add(key);
            }
          } else if (type === "set") {
            const seen = new Set<string>();

            for (const value of (definition as Extract<ResumeObject, { readonly type: "set" }>)
              .values) {
              const key = identityForValue(value).key;

              if (seen.has(key))
                return progressiveRawFault("Duplicate progressive resume Set value");

              seen.add(key);
            }
          }
        }

        for (const entry of additions) {
          if (!entry.identity)
            return progressiveRawFault("A progressive raw definition has no stable identity");

          Object.freeze(entry);
        }

        Object.freeze(additions);

        const nextEntries = Object.freeze([
          ...entries,
          ...additions.map((entry) =>
            Object.freeze({
              definition: entry.definition,
              identity: entry.identity!,
              ownerIds: entry.ownerIds,
            }),
          ),
        ]);
        const candidate: MaterializationState = {
          entries: nextEntries,
          materialized: new Map(
            [...materialized].map(([key, value]) => [
              key,
              { ...value, provenanceRoots: new Set(value.provenanceRoots) },
            ]),
          ),
          ownerSnapshots: new Map([...ownerSnapshots].map(([key, value]) => [key, new Map(value)])),
          completedComponents: new Set(completedComponents),
          failedComponents: new Map(failedComponents),
          claimedNatives: new Set(claimedNatives),
          failedNativeClaims: new Map(failedNativeClaims),
        };
        const assertPending = (): void => {
          if (pending !== prepared || entries.length !== objectStart || materializing)
            return progressiveRawFault("A stale progressive raw graph candidate cannot publish");
        };
        const recheck = (): void => {
          assertPending();

          for (const record of candidate.materialized.values())
            if (record.state === "operands" || record.state === "building")
              return progressiveRawFault(
                "A progressive candidate still has unresolved constructor operands",
              );
        };
        const publish = (): void => {
          entries = candidate.entries;
          materialized = candidate.materialized;
          ownerSnapshots = candidate.ownerSnapshots;
          completedComponents = candidate.completedComponents;
          failedComponents = candidate.failedComponents;
          claimedNatives = candidate.claimedNatives;
          failedNativeClaims = candidate.failedNativeClaims;
          pending = undefined;
        };
        const prepared: PreparedProgressiveResumeGraphDeltaV1 = {
          objectStart,
          objectEnd,
          root,
          ...(input.requiredTransfer === undefined
            ? {}
            : { requiredTransfer: progressiveRawJsonData(input.requiredTransfer) }),
          readDefinition(index) {
            if (
              pending !== prepared ||
              entries.length !== objectStart ||
              !Number.isSafeInteger(index) ||
              index < 0 ||
              index >= objectEnd
            )
              return progressiveRawFault(
                "A prepared progressive definition is outside its pending candidate",
              );

            return index < objectStart
              ? entries[index]!.definition
              : additions[index - objectStart]!.definition;
          },
          readOperands(value, materializer) {
            assertPending();

            return readOperands(value, materializer, candidate, assertPending);
          },
          materializeReachable(value, materializer) {
            assertPending();

            return materializeReachable(value, materializer, candidate);
          },
          recheck,
          publish,
          commit() {
            recheck();
            publish();
          },
          discard() {
            if (pending !== prepared)
              return progressiveRawFault(
                "A stale progressive raw graph candidate cannot be discarded",
              );

            for (const record of candidate.materialized.values())
              if (
                record.state === "operands" &&
                typeof record.value === "object" &&
                record.value !== null
              )
                preparedOperandMaterializers.delete(record.value);

            pending = undefined;
          },
        };

        Object.freeze(prepared);
        pending = prepared;
        return prepared;
      } finally {
        preparing = false;
      }
    },
  };
}

/** @internal Persistent graph decoder; each append preserves all earlier object identities. */
export interface ResumeGraphDecoderSession {
  append(delta: unknown): unknown;
  readonly objectCount: number;
}

/** @internal Decode route recipes only through the caller's active response authorities. */
export function createResumeGraphDecoderSessionWithRecipes(
  rendered: RenderReferenceResolver | undefined,
  recipe: (entry: Readonly<Record<string, unknown>>) => unknown,
): ResumeGraphDecoderSession {
  const objects: unknown[] = [];
  const entries: Record<string, unknown>[] = [];
  const resolved = new Set<number>();
  let failed = false;

  return {
    get objectCount() {
      return objects.length;
    },

    append(inputValue: unknown) {
      if (failed) return transferFault("The progressive resume graph decoder is no longer usable");

      try {
        const input = record(inputValue);

        if (input.version !== 1) return transferFault("Unsupported resume graph version");
        const objectStart = nonnegativeInteger(input.objectStart, Number.MAX_SAFE_INTEGER);

        if (objectStart !== objects.length)
          return transferFault("Progressive graph object identities are not contiguous");

        const additions = array(input.objects).map(record);
        const end = objectStart + additions.length;

        if (!Number.isSafeInteger(end))
          return transferFault("Progressive graph object table is too large");

        const rootValue = input.root;
        const allEntries = [...entries, ...additions];

        entries.push(...additions);

        for (const entry of additions) {
          switch (entry.type) {
            case "object":
              objects.push(
                Object.create(boolean(entry.nullPrototype) ? null : Object.prototype) as object,
              );
              break;
            case "array": {
              const values: unknown[] = [];

              values.length = nonnegativeInteger(entry.length, 0xffffffff);
              objects.push(values);
              break;
            }
            case "date":
              objects.push(new Date(0));
              break;
            case "map":
              objects.push(new Map<unknown, unknown>());
              break;
            case "set":
              objects.push(new Set<unknown>());
              break;
            case "native-reference":
            case "render-reference":
              if (!rendered)
                return transferFault("Rendered resume data requires an active response claim");

              if (typeof entry.response !== "string" || typeof entry.owner !== "string")
                return transferFault("Invalid rendered reference authority");

              if (entry.type === "render-reference") {
                if (typeof entry.slot !== "string")
                  return transferFault("Invalid rendered component slot");

                objects.push(undefined);
                break;
              }

              if (
                !["element", "text", "child"].includes(entry.kind as string) ||
                typeof entry.key !== "string"
              )
                return transferFault("Invalid native render address");

              objects.push(
                rendered.native(
                  entry.response,
                  entry.owner,
                  entry.kind as "element" | "text" | "child",
                  entry.key,
                  readNativeRangeSegments(
                    entry.segments,
                    entry.response,
                    entry.owner,
                    entry.kind as string,
                  ),
                ),
              );
              break;
            case "route-recipe":
              objects.push(recipe(entry));
              break;
            default:
              return transferFault("Unsupported resume object type");
          }
        }

        const resolving = new Set<number>();
        const decode = (value: unknown): unknown => {
          if (value === null || typeof value === "string" || typeof value === "boolean")
            return value;

          if (typeof value === "number") {
            if (!Number.isFinite(value) || Object.is(value, -0))
              return transferFault(
                "Resume numbers require explicit nonfinite and negative-zero tags",
              );

            return value;
          }

          const tagged = record(value);

          switch (tagged.type) {
            case "undefined":
              return undefined;
            case "reference": {
              const index = nonnegativeInteger(tagged.value, objects.length - 1);

              return resolveObject(index);
            }
            case "number":
              switch (tagged.value) {
                case "NaN":
                  return NaN;
                case "Infinity":
                  return Infinity;
                case "-Infinity":
                  return -Infinity;
                case "-0":
                  return -0;
                default:
                  return transferFault("Invalid resume number tag");
              }
            case "bigint":
              if (typeof tagged.value !== "string" || !/^(?:0|-?[1-9]\d*)$/.test(tagged.value))
                return transferFault("Invalid resume bigint");

              return BigInt(tagged.value);
            default:
              return transferFault("Unsupported resume value tag");
          }
        };

        const resolveObject = (index: number): unknown => {
          const entry = allEntries[index];

          if (!entry) return transferFault("Invalid resume object reference");
          if (entry.type !== "render-reference" || resolved.has(index)) return objects[index];

          if (resolving.has(index))
            return transferFault("A rendered reference has no concrete output identity");

          resolving.add(index);
          objects[index] = decode(entry.output);
          resolving.delete(index);
          resolved.add(index);
          return objects[index];
        };

        for (let index = objectStart; index < end; index++) resolveObject(index);

        for (let index = objectStart; index < end; index++) {
          const entry = allEntries[index]!;

          if (
            entry.type === "native-reference" ||
            entry.type === "render-reference" ||
            entry.type === "route-recipe"
          )
            continue;

          const object = objects[index] as object;

          if (entry.type === "date") {
            const time = decode(entry.value);

            if (typeof time !== "number") return transferFault("Invalid resume Date value");
            Date.prototype.setTime.call(object, time);

            if (!Object.is(Date.prototype.getTime.call(object), time))
              return transferFault("Invalid resume Date timestamp");
          } else if (entry.type === "map") {
            for (const pair of array(entry.entries)) {
              const values = array(pair);

              if (values.length !== 2) return transferFault("Invalid resume Map entry");
              const key = decode(values[0]);

              if (Map.prototype.has.call(object, key))
                return transferFault("Duplicate resume Map key");

              Map.prototype.set.call(object, key, decode(values[1]));
            }
          } else if (entry.type === "set") {
            for (const value of array(entry.values)) {
              const decoded = decode(value);

              if (Set.prototype.has.call(object, decoded))
                return transferFault("Duplicate resume Set value");

              Set.prototype.add.call(object, decoded);
            }
          }

          const keys = new Set<string>();

          for (const propertyValue of array(entry.properties)) {
            const property = record(propertyValue);
            const key = property.key;

            if (typeof key !== "string" || keys.has(key))
              return transferFault("Invalid or duplicate resume property");

            if (entry.type === "array") {
              if (key === "length") return transferFault("Invalid resume array property");
              const index = Number(key);

              if (
                String(index) === key &&
                Number.isInteger(index) &&
                index >= 0 &&
                index < 0xffffffff &&
                index >= (entry.length as number)
              )
                return transferFault("Resume array property exceeds its length");
            }

            keys.add(key);
            Object.defineProperty(object, key, {
              value: decode(property.value),
              enumerable: boolean(property.enumerable),
              configurable: boolean(property.configurable),
              writable: boolean(property.writable),
            });
          }

          if (entry.extensible === false && Object.isExtensible(object))
            Object.preventExtensions(object);
          else if (entry.extensible !== true)
            return transferFault("Invalid resume extensibility flag");

          if (entry.type === "array" && entry.lengthWritable === false)
            Object.defineProperty(object, "length", { writable: false });
          else if (entry.type === "array" && entry.lengthWritable !== true)
            return transferFault("Invalid resume array length flag");
        }

        for (let index = objectStart; index < end; index++) {
          const entry = allEntries[index]!;

          if (entry.type === "render-reference")
            rendered!.component(
              entry.response as string,
              entry.owner as string,
              entry.slot as string,
              objects[index],
            );
        }

        return decode(rootValue);
      } catch (error) {
        failed = true;
        if (error instanceof RenderFault) throw error;
        return transferFault("Progressive resume graph decoding failed");
      }
    },
  };
}
