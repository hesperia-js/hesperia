import { Signal } from "aeolia";
import {
  canPublishComponent,
  componentResumeDescriptor,
  bindStructuralRegionOwner,
  defineComponent,
  defineRuntimeComponent,
  instantiateComponent,
  prepareComponent,
  publishComponent,
  sameComponentDefinition,
  readStructuralFactoryPair,
  readStructuralSiteBinding,
  registerStructuralNativeDefinition,
  restoreStructuralComponentInstance,
  type StructuralSiteBinding,
  type CallerProps,
  type Component,
  type ComponentInstance,
  type ComponentProps,
  type PreparedComponent,
  type RuntimeComponent,
} from "./components.ts";
import {
  append,
  registerNativeLayoutRange,
  replaceNativeLayoutRange,
  nativeLayoutHasTable,
  deferNativeTableRangeCompletion,
  deferNativeRangeStructuralReconcile,
  nativeRangeMovementHasFailure,
  withNativeLayoutMoveFrame,
  moveNativeLayoutRange,
  isCreatedListElement,
  nativeLayoutRangeFor,
  publishNativeLayoutRange,
  claimedRangeOutput,
  nativeLayoutContentsForOutput,
  type NativeDOMRange,
  type NativeDOMSegment,
  type Rendered,
} from "./dom.ts";
import {
  recordRenderedComponentSlot,
  recordServerStructuralRegion,
  type ServerStructuralRegionItemInput,
  resumeNodeKey,
  serverChild,
  type ServerNode,
} from "./host.ts";
import type { Accessor } from "../client.ts";
import {
  Owner,
  disposeOwnerSyncPreservingFailure,
  ownerCreationDocument,
  RenderFault,
  type RuntimeContext,
  type RuntimeServices,
} from "./owner.ts";
import { claimComponentOccurrence, claimStructuralRegion, isClaiming } from "./resume.ts";

const itemMarker = Symbol("hesperia.component-item");

type NativeDefinitionKind = "document" | "host";

const nativeDefinitions = new WeakMap<
  Function,
  Map<NativeDefinitionKind, RuntimeComponent<unknown, unknown>>
>();

/** Snapshot fields read by a hoisted native factory, including function-valued fields. */
export type NativeScope<S> = { readonly [K in keyof S]: Accessor<S[K]> };

/** Stable compiler-hoisted factory receiving a native item's current reactive scope. */
export type NativeFactory<S> = (owner: Owner, scope: NativeScope<S>) => Rendered;

/**
 * Describe a native occurrence using a stable hoisted factory and one captured
 * scope snapshot. Reconciliation reuses its owner and updates scope accessors.
 */
export function nativeItem<S extends object>(
  factory: NativeFactory<S>,
  scope: S,
  slot: string,
  key?: unknown,
): ComponentItem<Rendered> {
  return describeNative(factory, scope, slot, key, "document", (run) =>
    defineComponent<{ scope: S }>(run, { props: { scope: { kind: "value", optional: false } } }),
  );
}

/** @internal Describe output owned directly by a host-native generated path. */
export function runtimeNativeItem<S extends object, Output>(
  factory: (owner: Owner<RuntimeServices>, scope: NativeScope<S>) => Output,
  scope: S,
  slot: string,
  key?: unknown,
): ComponentItem<Output> {
  return describeNative(factory, scope, slot, key, "host", (run) =>
    defineRuntimeComponent<{ scope: S }, Output>(run, {
      props: { scope: { kind: "value", optional: false } },
    }),
  );
}

function describeNative<S extends object, Output, Context extends RuntimeServices>(
  factory: (owner: Owner<Context>, scope: NativeScope<S>) => Output,
  scope: S,
  slot: string,
  key: unknown,
  kind: NativeDefinitionKind,
  register: (
    run: (owner: Owner<Context>, props: ComponentProps<{ scope: S }>) => Output,
  ) => RuntimeComponent<{ scope: S }, Output>,
): ComponentItem<Output> {
  const snapshot = Object.freeze(Object.fromEntries(Object.entries(scope))) as S;

  let definitions = nativeDefinitions.get(factory);

  if (!definitions) {
    definitions = new Map();

    nativeDefinitions.set(factory, definitions);
  }

  let definition = definitions.get(kind);

  if (!definition) {
    definition = register((owner, props) => {
      const readScope = props.scope as Accessor<S>;

      const accessors = Object.fromEntries(
        Object.keys(snapshot).map((name) => [name, () => readScope()[name as keyof S]]),
      ) as NativeScope<S>;

      return factory(owner, accessors);
    }) as RuntimeComponent<unknown, unknown>;

    definitions.set(kind, definition);
  }

  return componentItem(
    definition as RuntimeComponent<{ scope: S }, Output>,
    { scope: snapshot },
    slot,
    key,
  );
}

const structuralDefinitions = new WeakMap<object, Map<string, Component<{ scope: object }>>>();
const structuralRegionViews = new WeakMap<object, DocumentFragment>();

function structuralNativeDefinition<S extends object>(
  site: StructuralSiteBinding<S>,
  factorySlot: string,
  slot: string,
): Component<{ scope: S }> {
  const pair = readStructuralFactoryPair(site, factorySlot);
  let definitions = structuralDefinitions.get(site);

  if (!definitions) {
    definitions = new Map();
    structuralDefinitions.set(site, definitions);
  }

  let definition = definitions.get(factorySlot);

  if (!definition) {
    definition = defineComponent<{ scope: object }>(
      (owner, props) => {
        const readScope = props.scope as Accessor<S>;
        const initial = readScope();
        const accessors = Object.fromEntries(
          Object.keys(initial).map((name) => [name, () => readScope()[name as keyof S]]),
        ) as NativeScope<S>;

        return pair.render(owner, accessors);
      },
      { props: { scope: { kind: "value", optional: false } } },
    );
    registerStructuralNativeDefinition(
      site,
      factorySlot,
      definition as RuntimeComponent<unknown, Rendered>,
      slot,
    );
    definitions.set(factorySlot, definition);
  }

  return definition as Component<{ scope: S }>;
}

/** @internal A native item belongs to an actual compiler-issued parent source site. */
export function nativeStructuralItem<S extends object>(
  site: StructuralSiteBinding<S>,
  factorySlot: string,
  scope: S,
  slot: string,
  key?: unknown,
): ComponentItem {
  const snapshot = Object.freeze(Object.fromEntries(Object.entries(scope))) as S;

  return componentItem(
    structuralNativeDefinition(site, factorySlot, slot),
    { scope: snapshot },
    slot,
    key,
  );
}

/** Inert generated component occurrence, validated before a region changes its committed tree. */
export interface ComponentItem<Output = Rendered> {
  /** Marker separating structural descriptions from author values. */
  readonly [itemMarker]: true;
  /** Resolved component or compiler-hoisted native factory. */
  readonly definition: RuntimeComponent<unknown, Output>;
  /** Incoming container, collected once for the candidate update. */
  readonly props: object;
  /** Compiler source slot for diagnostics; conditional arms share the containing region identity. */
  readonly slot: string;
  /** Explicit key value, if supplied separately by generation. */
  readonly key?: unknown;
}

/** Construct a lazy structural description without executing or attaching its component. */
export function componentItem<P, Output = Rendered>(
  definition: RuntimeComponent<P, Output>,
  props: CallerProps<P>,
  slot: string,
  key?: unknown,
): ComponentItem<Output> {
  return {
    [itemMarker]: true,
    definition: definition as RuntimeComponent<unknown, Output>,
    props: props as object,
    slot,
    key,
  };
}

/** Values generated for one conditional or keyed list region. */
export type RegionValue<Output = Rendered> =
  | ComponentItem<Output>
  | null
  | undefined
  | false
  | readonly ComponentItem<Output>[]
  | Iterable<ComponentItem<Output>>;

interface Candidate<Output> {
  readonly id: string;
  readonly prepared: PreparedComponent<Output>;
  readonly item: ComponentItem<Output>;
}

interface Entry<Handle, Output, Context extends RuntimeServices> {
  readonly id: string;
  readonly start: Handle;
  readonly end: Handle;
  readonly instance: ComponentInstance<Output, Context>;
  readonly view: Handle;
  layout?: object;
  adoption?: { readonly source: object; readonly segments: readonly NativeDOMSegment[] };
}

interface RegionAdoption<Handle, Output, Context extends RuntimeServices> {
  readonly entries: readonly Entry<Handle, Output, Context>[];
  readonly start: Handle;
  readonly end: Handle;
  readonly source: object;
  readonly segments: readonly NativeDOMSegment[];
}

function canonicalKey(key: unknown): string {
  if (typeof key === "string") return JSON.stringify(["string", key]);

  if (typeof key === "number" && Number.isFinite(key))
    return JSON.stringify(["number", key === 0 ? 0 : key]);

  throw new RenderFault("key-invalid", "Keys must be strings or finite numbers");
}

function prepareRegion<Output>(value: RegionValue<Output>): Candidate<Output>[] {
  const listed = value != null && value !== false && !(itemMarker in value);
  const items: readonly ComponentItem<Output>[] =
    value == null || value === false
      ? []
      : listed
        ? Array.from(value as Iterable<ComponentItem<Output>>)
        : [value as ComponentItem<Output>];
  const ids = new Set<string>();

  return items.map((item) => {
    if (!item || typeof item !== "object" || !(itemMarker in item)) {
      throw new RenderFault(
        "key-missing",
        "Every rendered list item needs an explicit keyed occurrence",
      );
    }

    const prepared = prepareComponent(item.definition, item.props);

    const key = item.key !== undefined ? item.key : new Map(prepared.entries).get("key");

    if (listed && key === undefined)
      throw new RenderFault("key-missing", "Every rendered list item needs an explicit key");

    const id = key === undefined ? "single" : canonicalKey(key);

    if (ids.has(id))
      throw new RenderFault("key-duplicate", "A candidate list contains duplicate keys");

    ids.add(id);

    return { id, prepared, item };
  });
}

function appendOutput(parent: Node, output: Rendered, owner: Owner): void {
  if (output == null || typeof output === "boolean") return;

  if (Array.isArray(output)) {
    for (const child of output) appendOutput(parent, child, owner);
  } else if (typeof output === "number" || typeof output === "string") {
    const node = (parent.ownerDocument ?? ownerCreationDocument(owner)).createTextNode(
      String(output),
    );

    owner.nodes.add(node);

    parent.appendChild(node);
  } else if (typeof output === "object" && "nodeType" in output) {
    append(parent, output, ownerCreationDocument(owner), owner);
  } else {
    throw new RenderFault(
      "render-value",
      "Component output must contain native nodes or primitive values",
    );
  }
}

/** @internal Native range operations shared by document and explicit terminal hosts. */
export interface StructureHost<Handle, Output, Context extends RuntimeServices> {
  readonly layout?: {
    register(
      owner: Owner<Context>,
      source: object,
      output: Handle,
      start: Handle,
      end: Handle,
      instance?: ComponentInstance<Output, Context>,
    ): object;
    refresh(range: object, parts: readonly Output[]): boolean;
    deferCompletion?(
      range: object,
      onComplete: () => void,
      onAbort: (reason: "retired" | "failed") => void,
    ): boolean;
    deferReconcile?(range: object, source: object, run: () => void): boolean;
    hasMovementFailure?(range: object): boolean;
    scope?(range: object, run: () => void): void;
    publish(range: object, prepared: Handle, parts: readonly Output[]): void;
    snapshot(fragment: Handle): readonly Output[];
    plainList?(
      parent: Handle,
      region: object,
      entries: readonly Entry<Handle, Output, Context>[],
      requested?: readonly Entry<Handle, Output, Context>[],
    ): boolean;
    move(
      range: object,
      parent: Handle,
      before: Handle,
      isCurrent?: () => boolean,
      keepAdjacent?: boolean,
    ): void;
    first(range: object): Handle;
    last(range: object): Handle;
    adopt(
      owner: Owner<Context>,
      source: object,
      output: Handle,
      parts: readonly Output[],
      instance: ComponentInstance<Output, Context> | undefined,
      segments: readonly NativeDOMSegment[],
    ): object;
  };

  fragment(owner: Owner<Context>): Handle;

  anchor(owner: Owner<Context>, label: string): Handle;

  append(owner: Owner<Context>, parent: Handle, output: Output): void;

  insert(parent: Handle, handle: Handle, before?: Handle): void;

  parent(handle: Handle): Handle | undefined;

  moveRange(parent: Handle, first: Handle, last: Handle, before: Handle): void;

  instantiate(
    owner: Owner<Context>,
    prepared: PreparedComponent<Output>,
  ): ComponentInstance<Output, Context>;
}

function instantiateEntry<Handle, Output, Context extends RuntimeServices>(
  owner: Owner<Context>,
  candidate: Candidate<Output>,
  host: StructureHost<Handle, Output, Context>,
): Entry<Handle, Output, Context> {
  let entry: Entry<Handle, Output, Context> | undefined;
  const itemOwner = new Owner(owner.context, owner, `${owner.identity}/${candidate.id}`);
  const fragment = host.fragment(itemOwner);
  const start = host.anchor(itemOwner, "item");
  const end = host.anchor(itemOwner, "/item");

  host.insert(fragment, start);

  try {
    const instance = Signal.subtle.untrack(() => host.instantiate(itemOwner, candidate.prepared));

    if (instance.output instanceof Promise) {
      host.insert(fragment, end);

      const ready = instance.output.then((output) => {
        itemOwner.assertActive();

        const content = host.fragment(itemOwner);

        host.append(itemOwner, content, output);

        if (entry?.layout && host.layout) {
          host.layout.publish(entry.layout, content, host.layout.snapshot(content));
        } else {
          const parent = host.parent(end);

          if (parent) host.insert(parent, content, end);
        }
      });

      itemOwner.asyncBoundary!.capture(itemOwner, ready);
    } else if (host.layout) {
      // A second fragment transfer would leave nested ranges pointing at the emptied fragment.
      host.append(itemOwner, fragment, instance.output);
      host.insert(fragment, end);
    } else {
      host.insert(fragment, end);

      const content = host.fragment(itemOwner);

      host.append(itemOwner, content, instance.output);

      host.insert(fragment, content, end);
    }

    entry = { id: candidate.id, start, end, instance, view: fragment };

    if (host.layout)
      entry.layout = host.layout.register(itemOwner, entry, fragment, start, end, instance);

    return entry;
  } catch (error) {
    if (itemOwner.context.installation && itemOwner.context.executionGate?.open !== false)
      itemOwner.context.installation.fail(error);

    disposeOwnerSyncPreservingFailure(itemOwner, error);

    throw error;
  }
}

function moveEntry(parent: Node, first: Node, last: Node, before: Node): void {
  if (last.nextSibling === before && first.parentNode === parent) return;

  let current: Node | null = first;

  const nodes: Node[] = [];

  while (current) {
    nodes.push(current);

    if (current === last) break;

    current = current.nextSibling;
  }

  for (const node of nodes) parent.insertBefore(node, before);
}

// Check the complete list once per placement pass, never per row. Exclude even
// closed shadow hosts by admitting only types that cannot host a shadow tree.
function plainList(
  parent: Node,
  region: object,
  entries: readonly Entry<Node, Rendered, RuntimeContext>[],
  requested = entries,
): boolean {
  if (!isCreatedListElement(parent)) return false;

  const document = parent.ownerDocument;
  const view = document?.defaultView;

  if (
    !view ||
    document !== globalThis.document ||
    view !== globalThis.window ||
    !(parent instanceof view.HTMLUListElement) ||
    parent.localName !== "ul" ||
    parent.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
    Object.getPrototypeOf(parent) !== view.HTMLUListElement.prototype ||
    parent.getRootNode() !== document ||
    typeof parent.moveBefore !== "function" ||
    typeof parent.getAnimations !== "function" ||
    parent.hasAttribute("is") ||
    parent.hasAttribute("popover") ||
    parent.hasAttribute("contenteditable")
  )
    return false;

  const list = region as NativeDOMRange;
  const segment = list.segments[0];

  if (
    !segment ||
    list.segments.length !== 1 ||
    segment.parent !== parent ||
    parent.firstChild !== segment.start ||
    parent.lastChild !== segment.end ||
    list.owner.state !== "mounted" ||
    !list.owner.isDispatchEligible() ||
    list.occurrence !== "structure" ||
    nativeLayoutRangeFor(list.output) !== list ||
    nativeLayoutHasTable(list)
  )
    return false;

  const lift = entries.at(-1) === requested[0];
  let cursor = segment.start.nextSibling;

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;

    if (entry !== requested[lift ? (index + 1) % entries.length : index]) return false;

    const range = nativeLayoutRangeFor(entry.view);
    const part = range?.segments[0];

    if (
      entry.adoption ||
      !range ||
      range !== entry.layout ||
      range.source !== entry ||
      range.instance !== entry.instance ||
      range.occurrence !== "structure" ||
      range.owner !== entry.instance.owner ||
      range.owner.parent !== list.owner ||
      range.owner.state !== "mounted" ||
      !range.owner.isDispatchEligible() ||
      range.segments.length !== 1 ||
      !part ||
      part.parent !== parent ||
      part.start !== cursor ||
      part.start !== entry.start ||
      part.end !== entry.end ||
      nativeLayoutHasTable(range)
    )
      return false;

    // A direct row has one part. A compiled component encloses that row in
    // a region and an item. An unowned marker must not widen either interval.
    if (range.parts.length !== 1 && range.parts.length !== 5) return false;

    cursor = part.start.nextSibling;

    for (const [offset, node] of range.parts.entries()) {
      if (
        !cursor ||
        cursor !== node ||
        (offset === (range.parts.length - 1) / 2
          ? !isCreatedListElement(cursor) || !(cursor instanceof view.HTMLLIElement)
          : cursor.nodeType !== 8)
      )
        return false;

      cursor = cursor.nextSibling;
    }

    if (!cursor || cursor !== part.end) return false;

    cursor = cursor.nextSibling;
  }

  if (
    cursor !== segment.end ||
    parent.isContentEditable ||
    parent.contains(document.activeElement) ||
    document.getSelection()?.rangeCount !== 0
  )
    return false;

  const walker = document.createTreeWalker(parent, view.NodeFilter.SHOW_ELEMENT);

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!isCreatedListElement(node)) return false;

    const element = node as Element;
    const prototype = Object.getPrototypeOf(element);

    if (
      element.namespaceURI !== parent.namespaceURI ||
      element.hasAttribute("is") ||
      element.hasAttribute("popover") ||
      element.hasAttribute("contenteditable") ||
      !(
        (element.localName === "li" && prototype === view.HTMLLIElement.prototype) ||
        (element.localName === "em" && prototype === view.HTMLElement.prototype)
      )
    )
      return false;
  }

  return parent.getAnimations({ subtree: true }).length === 0;
}

function domStructureHost(): StructureHost<Node, Rendered, RuntimeContext> {
  return {
    fragment: (owner) => ownerCreationDocument(owner).createDocumentFragment(),
    anchor: (owner, label) => {
      const anchor = ownerCreationDocument(owner).createComment(label);

      owner.nodes.add(anchor);
      return anchor;
    },
    append: (owner, parent, output) => appendOutput(parent, output, owner),
    insert: (parent, handle, before) => parent.insertBefore(handle, before ?? null),
    parent: (handle) => handle.parentNode ?? undefined,
    moveRange: moveEntry,
    instantiate: instantiateComponent,
    layout: {
      register(owner, source, output, start, end, instance) {
        const parts: Node[] = [];
        let current = start.nextSibling;

        while (current && current !== end) {
          parts.push(current);
          current = current.nextSibling;
        }

        if (current !== end || !start.parentNode || start.parentNode !== end.parentNode)
          throw new RenderFault(
            "render-range",
            "A structural range has no actual initial same-parent projection",
          );

        return registerNativeLayoutRange(owner, source, output, parts, "structure", instance, [
          { ordinal: 0, parent: start.parentNode, start, end },
        ]);
      },
      adopt(owner, source, output, parts, instance, segments) {
        const existing = nativeLayoutRangeFor(output);

        if (existing) {
          const sameSegments =
            existing.segments.length === segments.length &&
            existing.segments.every((segment, index) => {
              const expected = segments[index]!;

              return (
                segment.ordinal === expected.ordinal &&
                segment.parent === expected.parent &&
                segment.start === expected.start &&
                segment.end === expected.end
              );
            });

          if (
            existing.owner !== owner ||
            existing.source !== source ||
            existing.owner.context !== owner.context ||
            !sameSegments
          )
            throw new RenderFault(
              "native-range",
              "A structural claim output conflicts with its actual existing range issuer",
            );

          return existing;
        }

        return registerNativeLayoutRange(
          owner,
          source,
          output,
          parts,
          "structure",
          instance,
          segments,
        );
      },
      refresh(value, parts) {
        const range = value as NativeDOMRange;
        const table = nativeLayoutHasTable(range);

        replaceNativeLayoutRange(range, range.output, parts, range.revision + 1, range.segments);
        return table;
      },
      deferCompletion: (range, onComplete, onAbort) =>
        deferNativeTableRangeCompletion(range as NativeDOMRange, onComplete, onAbort),
      deferReconcile: (range, source, run) =>
        deferNativeRangeStructuralReconcile(range as NativeDOMRange, source, run),
      hasMovementFailure: (range) => nativeRangeMovementHasFailure(range as NativeDOMRange),
      scope: (range, run) => withNativeLayoutMoveFrame((range as NativeDOMRange).output, run),
      publish(value, prepared, parts) {
        const range = value as NativeDOMRange;

        publishNativeLayoutRange(range, prepared, parts, range.revision + 1);
      },
      snapshot: (fragment) => [...fragment.childNodes],
      plainList,
      move: (range, parent, before, isCurrent, keepAdjacent) =>
        moveNativeLayoutRange(range as NativeDOMRange, parent, before, isCurrent, keepAdjacent),
      first(value) {
        const segment = (value as NativeDOMRange).segments[0];

        if (!segment)
          throw new RenderFault("render-range", "A structural item lost its first native segment");

        return segment.start;
      },
      last(value) {
        const segments = (value as NativeDOMRange).segments;
        const segment = segments[segments.length - 1];

        if (!segment)
          throw new RenderFault("render-range", "A structural item lost its final native segment");

        return segment.end;
      },
    },
  };
}

/**
 * Observe a structural region, preserving keyed owner ranges on moves and
 * publishing validated props into retained instances. Missing/duplicate keys
 * reject the complete candidate before any existing owner is changed.
 */
export function region(
  parent: Owner,
  slot: string,
  read: () => RegionValue,
  onInstance?: (instance: ComponentInstance) => void,
  site?: StructuralSiteBinding,
): DocumentFragment {
  if (site) {
    readStructuralSiteBinding(site, parent);
    const existing = structuralRegionViews.get(site);

    if (existing) return existing;
  }

  if (site && isClaiming(parent)) {
    const claim = claimStructuralRegion(parent, slot, site);

    bindStructuralRegionOwner(claim.owner, site);
    const segmentsFor = (range: typeof claim.range): readonly NativeDOMSegment[] => {
      if (range.segments) return range.segments;
      const rangeParent = range.start.parentNode;

      if (!rangeParent || range.end.parentNode !== rangeParent)
        throw new RenderFault(
          "resume-structure",
          "A claimed structural segment lost its actual parent",
        );

      return [{ ordinal: 0, parent: rangeParent, start: range.start, end: range.end }];
    };
    const host = domStructureHost();
    const entries = claim.items.map((item): Entry<Node, Rendered, RuntimeContext> => {
      const segments = segmentsFor(item.range);
      const first = segments[0];
      const last = segments[segments.length - 1];

      if (!first || !last)
        throw new RenderFault(
          "resume-structure",
          "A claimed structural item has no actual native segments",
        );

      const view = claimedRangeOutput(item.range.start, item.range.end, segments);
      let instance: ComponentInstance<Rendered, RuntimeContext>;

      if (item.record.kind === "native") {
        const factorySlot = item.record.factorySlot;

        if (typeof factorySlot !== "string")
          throw new RenderFault("resume-claim", "Invalid or duplicate structural item identity");

        const pair = readStructuralFactoryPair(site, factorySlot);

        if (!pair.claim)
          throw new RenderFault(
            "resume-structure",
            "A resumed native structural item requires its registered claim factory",
          );

        structuralNativeDefinition(site, factorySlot, item.record.slot);
        instance = restoreStructuralComponentInstance(
          item.owner,
          site,
          factorySlot,
          item.record.inputs,
          (scope) => {
            pair.claim!(item.owner, scope);
            return item.output;
          },
        ) as ComponentInstance<Rendered, RuntimeContext>;
      } else {
        instance = claim.restoreComponent(item) as ComponentInstance<Rendered, RuntimeContext>;
      }

      if (instance.owner !== item.owner)
        throw new RenderFault(
          "resume-structure",
          "A claimed structural instance changed its actual Owner",
        );

      return {
        id: item.record.keyId,
        start: first.start,
        end: last.end,
        instance,
        view,
        adoption: { source: item, segments },
      };
    });
    const regionSegments = segmentsFor(claim.range);
    const first = regionSegments[0];
    const last = regionSegments[regionSegments.length - 1];

    if (!first || !last)
      throw new RenderFault(
        "resume-structure",
        "A claimed structural region has no actual native segments",
      );

    const fragment = claimedRangeOutput(claim.range.start, claim.range.end, regionSegments);

    if (claim.output !== fragment)
      throw new RenderFault(
        "resume-structure",
        "A claimed structural region lost its actual output fragment",
      );

    const adoption: RegionAdoption<Node, Rendered, RuntimeContext> = {
      entries,
      start: first.start,
      end: last.end,
      source: claim,
      segments: regionSegments,
    };

    runtimeRegion(parent, slot, read, host, fragment, claim.owner, onInstance, adoption);
    structuralRegionViews.set(site, fragment);
    return fragment;
  }

  if (isClaiming(parent))
    throw new RenderFault(
      "resume-structure",
      "Structural continuation resumption requires keyed region support",
    );

  const owner = new Owner(parent.context, parent, `${parent.identity}/${slot}`);

  if (site) bindStructuralRegionOwner(owner, site);

  owner.executingBody = false;

  if (parent.context.target === "server") {
    const items: ServerStructuralRegionItemInput[] = [];
    let verifySettlement: ReturnType<typeof recordServerStructuralRegion> | undefined;
    const children = prepareRegion(read()).map((candidate) => {
      const itemOwner = new Owner(owner.context, owner, `${owner.identity}/${candidate.id}`);
      const instance = instantiateComponent(itemOwner, candidate.prepared);

      onInstance?.(instance);

      if (instance.output instanceof Promise) {
        const boundary = itemOwner.asyncBoundary;

        if (!boundary) {
          void instance.output.catch(() => undefined);

          throw new RenderFault(
            "server-async",
            "This server render operation requires an enclosing async boundary",
          );
        }

        boundary.capture(itemOwner, instance.output);
        const itemChildren: Rendered[] = [];
        const itemOutput = serverChild(itemOwner, () => itemChildren, "region-output");
        const ready = instance.output.then((output) => {
          itemOwner.assertActive();
          verifySettlement?.(itemOwner, instance, output);
          itemChildren.push(output);
        });

        boundary.capture(itemOwner, ready);

        items.push({
          keyId: candidate.id,
          owner: itemOwner,
          instance,
          output: itemOutput,
          slot: candidate.item.slot,
        });
        return itemOutput;
      }

      items.push({
        keyId: candidate.id,
        owner: itemOwner,
        instance,
        output: instance.output,
        slot: candidate.item.slot,
      });
      return instance.output;
    });

    const envelope = serverChild(owner, () => children, slot);

    if (!envelope.key || envelope.key !== resumeNodeKey(owner, slot))
      throw new RenderFault(
        "server-async",
        "A native region requires its actual response-scoped child key",
      );

    if (site) {
      verifySettlement = recordServerStructuralRegion(parent, owner, site, slot, items, envelope);
      structuralRegionViews.set(site, envelope as unknown as DocumentFragment);
    }

    return envelope as unknown as DocumentFragment;
  }

  const document = ownerCreationDocument(parent);
  const fragment = document.createDocumentFragment();
  const host = domStructureHost();

  runtimeRegion(parent, slot, read, host, fragment, owner, onInstance);
  if (site) structuralRegionViews.set(site, fragment);

  return fragment;
}

/** @internal Reconcile keyed owners with native range operations supplied by one host. */
export function runtimeRegion<Handle, Output, Context extends RuntimeServices>(
  parent: Owner<Context>,
  slot: string,
  read: () => RegionValue<Output>,
  host: StructureHost<Handle, Output, Context>,
  fragment: Handle,
  owner = new Owner(parent.context, parent, `${parent.identity}/${slot}`),
  onInstance?: (instance: ComponentInstance<Output, Context>) => void,
  adoption?: RegionAdoption<Handle, Output, Context>,
): Handle {
  owner.executingBody = false;

  const start = adoption?.start ?? host.anchor(owner, "region");
  const end = adoption?.end ?? host.anchor(owner, "/region");

  if (!adoption) {
    host.insert(fragment, start);
    host.insert(fragment, end);
  }

  const control = { owner, slot, read };
  let regionLayout: object | undefined;

  if (adoption) {
    const layout = host.layout;

    if (!layout)
      throw new RenderFault(
        "resume-structure",
        "A claimed structural region requires its native range adapter",
      );

    for (const entry of adoption.entries) {
      if (!entry.adoption)
        throw new RenderFault(
          "resume-structure",
          "A claimed structural item lost its actual range segments",
        );

      entry.layout = layout.adopt(
        entry.instance.owner,
        entry.adoption.source,
        entry.view,
        nativeLayoutContentsForOutput(
          entry.view as unknown as object,
        ) as unknown as readonly Output[],
        entry.instance,
        entry.adoption.segments,
      );
    }

    regionLayout = layout.adopt(
      owner,
      adoption.source,
      fragment,
      adoption.entries.map((entry) => entry.view as unknown as Output),
      undefined,
      adoption.segments,
    );
  } else {
    regionLayout = host.layout?.register(owner, control, fragment, start, end);
  }

  type RegionEntry = Entry<Handle, Output, Context>;

  let entries: RegionEntry[] = adoption ? [...adoption.entries] : [];
  let pendingEntries: RegionEntry[] | undefined;
  const activeReconciliations = new Set<readonly RegionEntry[]>();
  let reconciliationRevision = 0;

  const reconcile = () => {
    const revision = ++reconciliationRevision;
    const candidates = prepareRegion(read());

    if (revision !== reconciliationRevision) return;

    const apply = (): void => {
      if (revision !== reconciliationRevision || !owner.isDispatchEligible()) return;

      const workingEntries = pendingEntries ?? entries;
      const activeEntries = [...workingEntries];

      activeReconciliations.add(activeEntries);

      try {
        Signal.subtle.untrack(() =>
          owner.context.scheduler.reconcile(() => {
            const previous = new Map(workingEntries.map((entry) => [entry.id, entry]));

            const next: RegionEntry[] = [];
            const retained = new Set<RegionEntry>();
            const discardNewEntries = (): void => {
              const failures: unknown[] = [];

              for (const entry of next) {
                if (entries.includes(entry) || pendingEntries?.includes(entry)) continue;

                if (
                  [...activeReconciliations].some(
                    (active) => active !== activeEntries && active.includes(entry),
                  )
                )
                  continue;

                if (
                  entry.instance.owner.state === "destroyed" ||
                  entry.instance.owner.state === "cleaning"
                )
                  continue;

                try {
                  entry.instance.owner.disposeSync();
                } catch (error) {
                  failures.push(error);
                }
              }

              if (failures.length)
                throw new AggregateError(
                  failures,
                  "Superseded structural construction cleanup failed",
                );
            };

            for (const candidate of candidates) {
              if (revision !== reconciliationRevision) return;
              const existing = previous.get(candidate.id);

              if (
                !existing ||
                !sameComponentDefinition(
                  owner,
                  existing.instance.definition,
                  candidate.prepared.definition,
                )
              )
                continue;

              if (!canPublishComponent(existing.instance, candidate.prepared)) {
                owner.context.scheduler.requestRecreation(existing.instance.owner);
              } else retained.add(existing);
            }

            const cleanupErrors: unknown[] = [];

            for (const entry of workingEntries) {
              if (revision !== reconciliationRevision) break;
              if (retained.has(entry)) continue;

              try {
                entry.instance.owner.disposeSync();
              } catch (error) {
                cleanupErrors.push(error);
              }
            }

            if (cleanupErrors.length)
              throw new AggregateError(cleanupErrors, "Structural cleanup failed");

            if (revision !== reconciliationRevision) return;

            try {
              for (const candidate of candidates) {
                let entry = previous.get(candidate.id);

                previous.delete(candidate.id);

                if (entry && retained.has(entry)) {
                  publishComponent(entry.instance, candidate.prepared);
                } else {
                  entry = instantiateEntry(owner, candidate, host);
                }

                next.push(entry);

                if (revision !== reconciliationRevision) {
                  discardNewEntries();
                  return;
                }
              }
            } catch (error) {
              if (owner.context.installation && owner.context.executionGate?.open !== false)
                owner.context.installation.fail(error);

              const failures: unknown[] = [error];

              if (revision === reconciliationRevision && pendingEntries === workingEntries)
                pendingEntries = undefined;

              for (const entry of new Set([...next, ...workingEntries])) {
                if (entries.includes(entry) || pendingEntries?.includes(entry)) continue;

                if (
                  [...activeReconciliations].some(
                    (active) => active !== activeEntries && active.includes(entry),
                  )
                )
                  continue;

                if (
                  entry.instance.owner.state === "destroyed" ||
                  entry.instance.owner.state === "cleaning"
                )
                  continue;

                try {
                  entry.instance.owner.disposeSync(error);
                } catch (cleanupFailure) {
                  failures.push(cleanupFailure);
                }
              }

              if (revision === reconciliationRevision)
                entries = entries.filter((entry) => retained.has(entry));

              if (failures.length > 1)
                throw new AggregateError(failures, "Structural construction and cleanup failed");

              throw error;
            }

            let planned: boolean;

            try {
              planned =
                regionLayout && host.layout
                  ? host.layout.refresh(
                      regionLayout,
                      next.map((entry) => entry.view as unknown as Output),
                    )
                  : false;
            } catch (error) {
              try {
                discardNewEntries();
              } catch (cleanupFailure) {
                throw new AggregateError(
                  [error, cleanupFailure],
                  "Structural refresh and cleanup failed",
                );
              }

              throw error;
            }

            if (revision !== reconciliationRevision || (planned && !owner.isDispatchEligible())) {
              discardNewEntries();
              return;
            }

            try {
              if (!planned) {
                const regionEnd =
                  regionLayout && host.layout ? host.layout.last(regionLayout) : end;
                const container = host.parent(regionEnd);

                if (container === undefined)
                  throw new RenderFault(
                    "render-range",
                    "A structural range lost its logical parent",
                  );

                // A last-to-first lift writes every displaced sibling before reaching
                // the lifted row. Recheck the resulting list once at that final turn.
                const lift = workingEntries.at(-1) === next[0];
                const keepAdjacent =
                  !adoption &&
                  pendingEntries === undefined &&
                  regionLayout !== undefined &&
                  next.length >= 3 &&
                  retained.size === next.length &&
                  workingEntries.length === next.length &&
                  (lift || next[0] === workingEntries[0]) &&
                  host.layout?.plainList?.(container, regionLayout, workingEntries, next);

                let before: Handle = regionEnd;

                for (let index = next.length - 1; index >= 0; index--) {
                  const entry = next[index]!;

                  if (entry.layout && host.layout) {
                    host.layout.move(
                      entry.layout,
                      container,
                      before,
                      () => revision === reconciliationRevision && owner.isDispatchEligible(),
                      keepAdjacent &&
                        (!lift ||
                          (index === 0 && host.layout.plainList?.(container, regionLayout!, next))),
                    );

                    if (revision !== reconciliationRevision || !owner.isDispatchEligible()) {
                      discardNewEntries();
                      return;
                    }

                    before = host.layout.first(entry.layout);
                  } else {
                    host.moveRange(container, entry.start, entry.end, before);
                    before = entry.start;
                  }

                  if (revision !== reconciliationRevision) {
                    discardNewEntries();
                    return;
                  }
                }
              }
            } catch (error) {
              try {
                discardNewEntries();
              } catch (cleanupFailure) {
                throw new AggregateError(
                  [error, cleanupFailure],
                  "Structural movement and cleanup failed",
                );
              }

              throw error;
            }

            const abandon = (): void => {
              if (pendingEntries === next) pendingEntries = undefined;
              discardNewEntries();
            };
            const abort = (reason: "retired" | "failed"): void => {
              abandon();

              if (
                reason === "retired" &&
                revision === reconciliationRevision &&
                owner.state !== "cleaning" &&
                owner.state !== "destroyed" &&
                !owner.signal.aborted
              ) {
                if (!regionLayout || !host.layout?.deferReconcile?.(regionLayout, control, run))
                  run();
              }
            };
            const complete = (): void => {
              if (
                revision !== reconciliationRevision ||
                !owner.isDispatchEligible() ||
                (regionLayout !== undefined &&
                  host.layout?.hasMovementFailure?.(regionLayout) === true)
              ) {
                abandon();
                return;
              }

              if (pendingEntries === next) pendingEntries = undefined;
              entries = next;

              owner.children.splice(
                0,
                owner.children.length,
                ...next.map((entry) => entry.instance.owner),
              );

              for (const entry of next) {
                onInstance?.(entry.instance);
                if (revision !== reconciliationRevision) return;
              }

              if (parent.state === "mounted") {
                if (owner.context.installation) {
                  owner.context.scheduler.commit(owner);
                  if (revision !== reconciliationRevision) return;
                } else {
                  owner.state = "mounted";

                  for (const entry of next) {
                    if (entry.instance.owner.state === "building") entry.instance.owner.commit();
                    if (revision !== reconciliationRevision) return;
                  }
                }

                owner.context.scheduler.requestEffects();
              }
            };

            if (planned && regionLayout && host.layout?.deferCompletion) {
              pendingEntries = next;

              try {
                if (host.layout.deferCompletion(regionLayout, complete, abort)) return;
              } catch (error) {
                try {
                  abandon();
                } catch (cleanupFailure) {
                  throw new AggregateError(
                    [error, cleanupFailure],
                    "Structural table admission and cleanup failed",
                  );
                }

                throw error;
              }

              if (pendingEntries === next) pendingEntries = undefined;
            }

            complete();
          }),
        );
      } finally {
        activeReconciliations.delete(activeEntries);
      }
    };

    const run = (): void => {
      if (revision !== reconciliationRevision || !owner.isDispatchEligible()) return;

      if (regionLayout && host.layout?.scope) host.layout.scope(regionLayout, apply);
      else apply();
    };

    if (regionLayout && host.layout?.deferReconcile?.(regionLayout, control, run)) return;
    run();
  };

  if (adoption) {
    for (const entry of entries) onInstance?.(entry.instance);
    owner.context.scheduler.adopt(owner, read, reconcile, true);
  } else {
    owner.context.scheduler.render(owner, reconcile, true);
  }

  return fragment;
}

/** Create a stable single component slot, observing explicitly marked incoming expressions. */
export function component<P>(
  parent: Owner,
  definition: Component<P>,
  props: CallerProps<P>,
  slot?: string,
  onInstance?: (instance: ComponentInstance) => void,
): Rendered {
  if (isClaiming(parent)) {
    const prepared = prepareComponent(definition, props);
    const key = new Map(prepared.entries).get("key");
    const identity = `${parent.identity}/${slot ?? String(parent.children.length)}/${key === undefined ? "single" : canonicalKey(key)}`;

    return claimComponentOccurrence(
      parent,
      identity,
      componentResumeDescriptor(definition as Component<unknown>),
    );
  }

  const canonicalSlot = slot ?? String(parent.children.length);
  const output = region(
    parent,
    canonicalSlot,
    () => componentItem(definition, props, slot ?? "component"),
    onInstance,
  );

  if (parent.context.target === "server") {
    const envelope = output as unknown as Extract<ServerNode, { type: "child" }>;

    recordRenderedComponentSlot(parent, canonicalSlot, envelope, envelope.children[0]);
  }

  return output;
}
