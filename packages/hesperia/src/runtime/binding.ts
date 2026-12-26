import { signal, type WritableSignal } from "aeolia";
import {
  isDocumentOwner,
  Owner,
  ownerContainsNode,
  ownerNativeObservationRoots,
  RenderFault,
  reportFault,
  isExecutingBody,
  type RuntimeServices,
} from "./owner.ts";

/** Read-only, callable reference held by the creating component. */
export interface Binding<T> {
  /** Read the current target reactively; invalid required reads throw. */
  (): T;
}

/** Attached component's publication endpoint, valid only for its lifetime. */
export interface WritableBinding<T> extends Binding<T> {
  /** Publish this attached component's explicitly exposed interface. */
  set(value: T): void;
}

interface Attachment {
  readonly owner: Owner<RuntimeServices>;
  readonly target: object;
}

interface BindingRecord {
  readonly creator: Owner<RuntimeServices>;
  readonly optional: boolean;
  readonly value: WritableSignal<unknown>;
  attachment: Attachment | undefined;
  published: boolean;
  removalReported: boolean;
}

interface ElementBindingObserver {
  readonly owner: Owner;
  readonly element: Element;
  readonly record: BindingRecord;
  readonly observer: MutationObserver;

  observe(): void;

  disconnect(): void;

  check(): void;
}

interface HostBindingMembership {
  refresh(): void;

  suspend(): void;
}

interface DetachedDocumentElementBrand {
  readonly prototype: object;
  readonly matches: Element["matches"];
}

const records = new WeakMap<Binding<unknown>, BindingRecord>();
const endpoints = new WeakMap<
  WritableBinding<unknown>,
  { reassign(binding: Binding<unknown>): void }
>();
const elementObservers = new WeakMap<Owner<RuntimeServices>, Set<ElementBindingObserver>>();
const hostMemberships = new WeakMap<Owner<RuntimeServices>, Set<HostBindingMembership>>();
const detachedDocumentElementBrands = new WeakMap<Document, DetachedDocumentElementBrand | null>();

/** @internal Disconnect native binding membership observers while an owner is cached. */
export function suspendBindings(owner: Owner<RuntimeServices>): void {
  for (const binding of elementObservers.get(owner) ?? []) binding.disconnect();

  for (const membership of hostMemberships.get(owner) ?? []) membership.suspend();
}

/** @internal Reconnect native binding observers and report a genuinely missing target. */
export function resumeBindings(owner: Owner<RuntimeServices>): void {
  for (const membership of hostMemberships.get(owner) ?? []) membership.refresh();

  for (const binding of elementObservers.get(owner) ?? []) {
    if (!owner.isCommitted()) continue;

    binding.check();

    if (binding.record.attachment?.target === binding.element) binding.observe();
  }
}

/** @internal Publish a native target only while its exact host handle is installed. */
export function attachHostBinding<T extends object>(
  binding: Binding<T>,
  owner: Owner<RuntimeServices>,
  target: T,
  isInstalled: () => boolean,
): () => void {
  const record = attach(binding, owner, target);
  const attachment = record.attachment;
  const memberships = hostMemberships.get(owner) ?? new Set<HostBindingMembership>();

  const publish = (published: boolean): void => {
    if (record.attachment !== attachment || record.published === published) return;

    record.published = published;

    record.value.set(published ? target : undefined);
  };

  const membership: HostBindingMembership = {
    refresh: () => publish(owner.isDispatchEligible() && isInstalled()),
    suspend: () => publish(false),
  };

  memberships.add(membership);

  hostMemberships.set(owner, memberships);

  owner.onCommit(membership.refresh);

  owner.onRelease(() => {
    membership.suspend();

    memberships.delete(membership);

    if (!memberships.size) hostMemberships.delete(owner);
  });

  return membership.refresh;
}

/** Create an owned reference; optional references permit absence and warn at creation. */
export function createBinding<T>(owner: Owner<RuntimeServices>, optional: false): Binding<T>;

/** Create the unsafe absence-permitting reference form. */
export function createBinding<T>(
  owner: Owner<RuntimeServices>,
  optional: true,
): Binding<T | undefined>;

export function createBinding<T>(
  owner: Owner<RuntimeServices>,
  optional: boolean,
): Binding<T | undefined> {
  owner.assertActive();

  if (optional) owner.context.warn("unsafeBind permits missing targets; check absence before use");

  const record: BindingRecord = {
    creator: owner,
    optional,
    value: signal<unknown>(undefined),
    attachment: undefined,
    published: false,
    removalReported: false,
  };
  const read = (() => {
    owner.assertReadable();

    if (owner.context.target === "server")
      throw new RenderFault(
        "binding-server-read",
        "Bindings cannot be read during server rendering",
      );

    if (owner.executingBody || isExecutingBody()) {
      throw new RenderFault("binding-body-read", "Bindings cannot be read in a component body");
    }

    const value = record.value.get();

    if (!record.attachment || !record.published) {
      if (!optional) throw new RenderFault("binding-empty", "Required binding has no live target");

      return undefined;
    }

    return value as T;
  }) as Binding<T | undefined>;

  records.set(read, record);

  if (!optional) {
    owner.publicationChecks.add(() => {
      // External removal already reported this loss. A new attachment must publish again.
      if (record.removalReported) return;

      if (owner.isCommitted() && (!record.attachment || !record.published)) {
        throw new RenderFault(
          "binding-missing",
          "Required binding did not publish by the effect pass",
        );
      }
    });
  }

  return read;
}

function getRecord(binding: Binding<unknown>): BindingRecord {
  const record = records.get(binding);

  if (!record) throw new RenderFault("binding-invalid", "Expected a Hesperia binding");

  return record;
}

/** @internal Identify only recorded creator bindings without invoking their public read. */
export function bindingResumeOrigin(
  value: unknown,
): { readonly owner: Owner; readonly optional: boolean } | undefined {
  if (typeof value !== "function") return undefined;

  const record = records.get(value as Binding<unknown>);

  if (!record || !isDocumentOwner(record.creator)) return undefined;

  return { owner: record.creator, optional: record.optional };
}

/** Validate a generated binding attachment and report whether it guarantees existence. */
export function isRequiredBinding(binding: unknown): boolean {
  if (binding === undefined) return false;

  if (typeof binding !== "function")
    throw new RenderFault("binding-invalid", "Expected a Hesperia binding");

  return !getRecord(binding as Binding<unknown>).optional;
}

function attach(
  binding: Binding<unknown>,
  owner: Owner<RuntimeServices>,
  target: object,
): BindingRecord {
  const record = getRecord(binding);

  record.creator.assertActive();

  owner.assertActive();

  if (record.attachment) {
    throw new RenderFault("binding-duplicate", "A binding cannot attach to multiple live targets");
  }

  const attachment = { owner, target };

  record.attachment = attachment;
  record.removalReported = false;
  record.published = false;

  owner.onRelease(() => {
    if (record.attachment !== attachment) return;

    record.attachment = undefined;
    record.published = false;

    if (record.optional) record.value.set(undefined);
    else if (record.creator.state === "mounted") owner.context.scheduler.requestEffects();
  });

  return record;
}

/** Install the child's publication endpoint without exposing creator write access. */
export function attachComponentBinding<T>(
  binding: Binding<T>,
  owner: Owner<RuntimeServices>,
): WritableBinding<T> {
  const prepared = prepareComponentBinding<T>(owner);

  prepared.attach(binding);

  return prepared.endpoint;
}

/** @internal Exact, idempotent release for one prepared component endpoint. */
export interface ComponentBindingAttachmentV1 {
  detach(): void;
}

/** @internal Allocate the actual endpoint before cyclic route inputs are hydrated. */
export function prepareComponentBinding<T>(owner: Owner<RuntimeServices>): {
  readonly endpoint: WritableBinding<T>;
  attach(binding: Binding<T>): ComponentBindingAttachmentV1;
} {
  let current: Binding<T> | undefined;
  let record: BindingRecord | undefined;
  let attachment: Attachment | undefined;
  let published: T | undefined;
  let hasPublished = false;
  let ownerReleaseRegistered = false;
  const assertAttached = (): BindingRecord => {
    if (!current || !record)
      throw new RenderFault(
        "resume-props",
        "A component binding endpoint is not hydrated and attached",
      );

    return record;
  };
  const read = (() => {
    assertAttached();

    return current!();
  }) as WritableBinding<T>;
  const detachRecord = (active: BindingRecord, activeAttachment: Attachment): void => {
    if (active.attachment !== activeAttachment) return;
    active.attachment = undefined;
    active.published = false;

    if (active.optional) active.value.set(undefined);
    else if (active.creator.state === "mounted") owner.context.scheduler.requestEffects();
  };
  const detachCurrent = (): void => {
    const active = record;
    const activeAttachment = attachment;

    if (!active || !activeAttachment) return;
    detachRecord(active, activeAttachment);

    if (record === active && attachment === activeAttachment) {
      current = undefined;
      record = undefined;
      attachment = undefined;
    }
  };

  read.set = (value: T) => {
    owner.assertActive();
    const active = assertAttached();

    if (active.attachment !== attachment) {
      throw new RenderFault("binding-stale", "The binding publication endpoint is stale");
    }

    if (value === undefined) {
      throw new RenderFault("binding-publication", "A component must publish a defined interface");
    }

    published = value;
    hasPublished = true;
    active.published = true;

    active.value.set(exposePublishedValue(value, owner));
  };

  endpoints.set(read, {
    reassign(next) {
      owner.assertActive();
      const active = assertAttached();

      if (next === current) return;

      const nextRecord = getRecord(next);

      nextRecord.creator.assertActive();

      if (nextRecord.attachment)
        throw new RenderFault(
          "binding-duplicate",
          "A binding cannot attach to multiple live targets",
        );

      active.attachment = undefined;
      active.published = false;

      if (active.optional) active.value.set(undefined);
      else if (active.creator.state === "mounted") owner.context.scheduler.requestEffects();

      current = next as Binding<T>;
      record = attach(current, owner, owner);
      attachment = record.attachment;

      if (hasPublished) read.set(published as T);
    },
  });

  return {
    endpoint: read,
    attach(binding) {
      owner.assertActive();

      if (current)
        throw new RenderFault("binding-duplicate", "A component endpoint can attach only once");

      record = attach(binding, owner, owner);
      current = binding;
      const leasedAttachment = record.attachment!;

      attachment = leasedAttachment;
      const leasedRecord = record;
      let active = true;
      const lease = Object.freeze({
        detach() {
          if (!active) return;
          active = false;
          if (record !== leasedRecord || attachment !== leasedAttachment) return;
          detachRecord(leasedRecord, leasedAttachment);

          if (record === leasedRecord && attachment === leasedAttachment) {
            current = undefined;
            record = undefined;
            attachment = undefined;
          }
        },
      });

      if (!ownerReleaseRegistered) {
        owner.onRelease(detachCurrent);
        ownerReleaseRegistered = true;
      }

      return lease;
    },
  };
}

/** Retarget an intact child endpoint while preserving its body and latest publication. */
export function reassignComponentBinding(
  endpoint: WritableBinding<unknown>,
  binding: Binding<unknown>,
): void {
  const state = endpoints.get(endpoint);

  if (!state) throw new RenderFault("binding-invalid", "Expected an attached component endpoint");

  state.reassign(binding);
}

/** Attach the actual native element and observe its continued membership in the rendered tree. */
export function attachElementBinding<T extends Element>(
  binding: Binding<T>,
  owner: Owner,
  element: T,
): void {
  const record = attach(binding, owner, element);

  record.published = true;

  record.value.set(element);

  if (owner.context.target === "server") return;

  const Observer = owner.context.document.defaultView?.MutationObserver;

  if (!Observer) throw new RenderFault("dom-observer", "The document has no MutationObserver");

  let observedRoots: readonly Node[] = [];

  const bindingObserver: ElementBindingObserver = {
    owner,
    element,
    record,
    observer: new Observer(() => {
      if (!owner.isCommitted() || record.attachment?.target !== element) return;

      bindingObserver.observe();

      if (!ownerContainsNode(owner, element)) {
        bindingObserver.check();
      }
    }),

    observe() {
      const roots = ownerNativeObservationRoots(owner, element);

      if (
        roots.length === observedRoots.length &&
        roots.every((root, index) => root === observedRoots[index])
      )
        return;

      bindingObserver.observer.disconnect();

      for (const root of roots)
        bindingObserver.observer.observe(root, { childList: true, subtree: true });

      observedRoots = roots;
    },

    disconnect() {
      bindingObserver.observer.disconnect();
      observedRoots = [];
    },

    check() {
      if (record.attachment?.target !== element || owner.state === "suspended") return;

      if (ownerContainsNode(owner, element)) return;

      bindingObserver.disconnect();

      record.removalReported = true;
      record.attachment = undefined;
      record.published = false;

      if (record.optional) record.value.set(undefined);

      reportFault(
        owner,
        new RenderFault("binding-removed", "A bound element was removed from its rendered tree"),
      );
    },
  };

  bindingObserver.observe();

  owner.onCommit(() => bindingObserver.observe());

  const observers = elementObservers.get(owner) ?? new Set<ElementBindingObserver>();

  observers.add(bindingObserver);

  elementObservers.set(owner, observers);

  owner.onRelease(() => {
    bindingObserver.disconnect();

    observers.delete(bindingObserver);
  });
}

function exposePublishedValue<T>(value: T, owner: Owner<RuntimeServices>): T {
  if (!isDocumentOwner(owner)) return guardExposed(value, owner);

  const document = owner.context.document;
  const ElementConstructor = document.defaultView?.Element;

  if (ElementConstructor) {
    if (value instanceof ElementConstructor) return value;
  } else if (isElementInDetachedDocument(value, document)) {
    return value;
  }

  return guardExposed(value, owner);
}

function isElementInDetachedDocument(value: unknown, document: Document): value is Element {
  try {
    if ((typeof value !== "object" || value === null) && typeof value !== "function") return false;

    const brand = detachedDocumentElementBrand(document);

    if (!brand || !hasPrototype(value as object, brand.prototype)) return false;

    Reflect.apply(brand.matches, value, ["*"]);

    return true;
  } catch {
    return false;
  }
}

function detachedDocumentElementBrand(
  document: Document,
): DetachedDocumentElementBrand | undefined {
  const cached = detachedDocumentElementBrands.get(document);

  if (cached !== undefined) return cached ?? undefined;

  try {
    const htmlElement = document.createElement("div");
    const svgElement = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const svgPrototypes = new Set<object>();

    for (
      let prototype = Object.getPrototypeOf(svgElement);
      prototype;
      prototype = Object.getPrototypeOf(prototype)
    )
      svgPrototypes.add(prototype);

    let elementPrototype: object | null = Object.getPrototypeOf(htmlElement);

    while (elementPrototype && !svgPrototypes.has(elementPrototype))
      elementPrototype = Object.getPrototypeOf(elementPrototype);

    if (!elementPrototype) {
      detachedDocumentElementBrands.set(document, null);

      return undefined;
    }

    const brand = { prototype: elementPrototype, matches: htmlElement.matches };

    detachedDocumentElementBrands.set(document, brand);

    return brand;
  } catch {
    detachedDocumentElementBrands.set(document, null);

    return undefined;
  }
}

function hasPrototype(value: object, expected: object): boolean {
  for (
    let prototype = Object.getPrototypeOf(value);
    prototype;
    prototype = Object.getPrototypeOf(prototype)
  )
    if (prototype === expected) return true;

  return false;
}

const ordinaryCallablePrototype: object = Object.getPrototypeOf(guardExposed);

function guardExposed<T>(value: T, owner: Owner<RuntimeServices>): T {
  const cache = new WeakMap<object, object>();

  function wrap<V>(input: V): V {
    if ((typeof input !== "object" || input === null) && typeof input !== "function") return input;

    const object = input as object;
    const existing = cache.get(object);

    if (existing) return existing as V;

    const facade: object =
      typeof input === "function"
        ? function (this: unknown, ...args: unknown[]) {
            owner.assertReadable();

            return Reflect.apply(input, this, args);
          }
        : Object.create(null);

    cache.set(object, facade);

    const properties = new Map<PropertyKey, PropertyDescriptor>();
    let prototype: object | null = object;

    while (prototype && prototype !== Object.prototype && prototype !== ordinaryCallablePrototype) {
      for (const key of Reflect.ownKeys(prototype)) {
        if (!properties.has(key))
          properties.set(key, Object.getOwnPropertyDescriptor(prototype, key)!);
      }

      prototype = Object.getPrototypeOf(prototype);
    }

    for (const [property, descriptor] of properties) {
      const ownDescriptor = Object.getOwnPropertyDescriptor(facade, property);

      if (ownDescriptor && !ownDescriptor.configurable) continue;

      Object.defineProperty(facade, property, {
        enumerable: descriptor.enumerable ?? false,
        configurable: false,

        get() {
          owner.assertReadable();

          const member: unknown = Reflect.get(object, property, object);

          if (typeof member === "function") {
            return (...args: unknown[]) => {
              owner.assertReadable();

              return Reflect.apply(member, object, args);
            };
          }

          return wrap(member);
        },
      });
    }

    return facade as V;
  }

  return wrap(value);
}
