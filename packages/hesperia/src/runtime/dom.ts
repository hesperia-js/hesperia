import { attachElementBinding, type Binding } from "./binding.ts";
import {
  Owner,
  associateTemplateContent,
  disposeOwnerSyncPreservingFailure,
  installTemplateCreationDocument,
  isDocumentOwner,
  ownerCreationDocument,
  readClaimedScalarChild,
  removeNativeTableChild,
  RenderFault,
  runComponentBody,
  runRenderContext,
  reportFault,
  type RuntimeContext,
  type RuntimeServices,
} from "./owner.ts";
import { beginNativeMutation, finishNativeMutation, Scheduler } from "./scheduler.ts";
import { physicalOwnerAdmissionOpen } from "./retirement.ts";
import { asyncBoundaryControlFor } from "./async.ts";
import { errorBoundaryControlFor } from "./error-boundary.ts";
import { installRootProjectPolicy } from "./project-policy.ts";
import {
  bootstrapDataBindingRoot,
  registerDataBindingRoot,
  type DataBindingBootstrap,
} from "../data/environment.ts";
import {
  bindNativeChildSourceOwner,
  dynamic,
  isDynamic,
  invokeDevelopmentOwnerFunction,
  instantiateComponent,
  prepareComponent,
  type CallerProps,
  type Component,
} from "./components.ts";
import {
  internalStyleBindingFor,
  type InternalStyleRuntime,
  type PreparedStyleGroupLease,
  type StyleCompositionId,
  type StyleEntryId,
  type TargetEntryPreparation,
} from "./style.ts";
import { isNonArrayObject, isNonNullObject } from "../utils.ts";
import {
  matchesPageChannelRead,
  readResumeCapture,
  resumeNodeKey,
  serverChild,
  serverElement,
  serverTemplateElement,
  serverText,
  type ComponentResumeRecord,
  type ServerNode,
} from "./host.ts";
import {
  afterClaim,
  claimElement,
  claimNativeOwner,
  claimRange,
  isClaiming,
  pendingScalarActivation,
} from "./resume.ts";
import type { NativeFactory, NativeScope } from "./structure.ts";
import {
  planTableLayout,
  type NativeLayoutPart,
  type NativeTableContext,
  type NativeTableElementClassification,
  type NativeTableGroupToken,
  type NativeTableLayoutPlan,
  type NativeTablePlacement,
  type NativeTableRangeProjection,
} from "./native-layout.ts";
import {
  bindMetadataProjection,
  refreshMetadataProjection,
  resolveMetadataForOwners,
} from "./metadata.ts";
import type { ResolvedMetadata } from "./metadata.ts";

declare const __HESPERIA_DEV__: boolean;

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
const scalarTextContentWriters = new WeakMap<Element, () => void>();

interface DocumentTitleWriter {
  readonly element: HTMLTitleElement;
  write(value: string | undefined): void;
}

const documentTitleWriters = new WeakMap<Document, Set<DocumentTitleWriter>>();
const genericTitleWriters = new WeakMap<Element, () => void>();

interface FallbackDocumentTitleWriter {
  readonly element: HTMLTitleElement;
  readonly baseline: readonly Node[];
  anchor?: Text;
  overridden: boolean;
}

const fallbackDocumentTitleWriters = new WeakMap<Document, FallbackDocumentTitleWriter>();

/** @internal Keep route presentation on the scalar anchor that owns an HTML title. */
export function writeDocumentTitle(document: Document, value: string | undefined): void {
  const title = document.head?.querySelector("title");
  const writer = title
    ? [...(documentTitleWriters.get(document) ?? [])].find((entry) => entry.element === title)
    : undefined;

  if (writer) {
    writer.write(value);

    return;
  }

  if (!title) {
    if (value !== undefined) document.title = value;

    return;
  }

  let fallback = fallbackDocumentTitleWriters.get(document);

  if (value === undefined) {
    if (fallback?.element === title && fallback.overridden) {
      title.replaceChildren(...fallback.baseline);
      fallbackDocumentTitleWriters.delete(document);
    }

    return;
  }

  if (!fallback || fallback.element !== title) {
    fallback = {
      element: title as HTMLTitleElement,
      baseline: Object.freeze(Array.from(title.childNodes)),
      overridden: false,
    };
    fallbackDocumentTitleWriters.set(document, fallback);
  }

  if (!fallback.anchor) fallback.anchor = document.createTextNode(value);
  else fallback.anchor.data = value;

  fallback.overridden = true;
  title.replaceChildren(fallback.anchor);
}

function registerGenericTitleWriter(owner: Owner, title: HTMLTitleElement): void {
  const document = title.ownerDocument;
  let baseline: readonly Node[] | undefined;
  let anchor: Text | undefined;
  let active = true;

  const releaseDocumentWriter = registerDocumentTitleWriter({
    element: title,
    write(value) {
      if (value === undefined) {
        if (baseline) title.replaceChildren(...baseline);

        baseline = undefined;
        anchor = undefined;

        return;
      }

      if (!baseline) baseline = Object.freeze(Array.from(title.childNodes));

      if (!anchor) anchor = document.createTextNode(value);
      else anchor.data = value;

      title.replaceChildren(anchor);
    },
  });

  const release = (): void => {
    if (!active) return;

    active = false;
    if (genericTitleWriters.get(title) === release) genericTitleWriters.delete(title);
    releaseDocumentWriter();
  };

  genericTitleWriters.set(title, release);
  owner.onRelease(release);
}

function releaseGenericTitleWriter(title: Element): void {
  genericTitleWriters.get(title)?.();
}

function registerDocumentTitleWriter(writer: DocumentTitleWriter): () => void {
  const document = writer.element.ownerDocument;
  const writers = documentTitleWriters.get(document) ?? new Set<DocumentTitleWriter>();

  writers.add(writer);
  documentTitleWriters.set(document, writers);

  return () => {
    writers.delete(writer);

    if (writers.size === 0) documentTitleWriters.delete(document);
  };
}

export const METADATA_ROOT_TITLE_OCCURRENCE = "hesperia:metadata-title-root";

interface MetadataHeadNodeHandle {
  readonly owner: Owner;
  readonly occurrence: string;
  readonly tag: "meta" | "link";
  readonly element: Element;
}

const metadataHeadNodes = new WeakMap<Document, Map<Owner, Map<string, MetadataHeadNodeHandle>>>();

type MetadataVisibleOwnerReader = () => readonly Owner[];

interface NativeMetadataOwnerOverride {
  readonly scopeOwner: Owner;
  readonly readVisibleOwners: MetadataVisibleOwnerReader;
}

const metadataOwnerOverrides = new WeakMap<Owner, NativeMetadataOwnerOverride>();

function isOwnerWithin(scopeOwner: Owner, owner: Owner): boolean {
  for (let current: Owner | null = owner; current; current = current.parent) {
    if (current === scopeOwner) return true;
  }

  return false;
}

function recordMetadataHeadNode(
  owner: Owner,
  occurrence: string,
  tag: "meta" | "link",
  element: Element,
): MetadataHeadNodeHandle {
  const document = owner.context.document;
  const owners =
    metadataHeadNodes.get(document) ?? new Map<Owner, Map<string, MetadataHeadNodeHandle>>();
  const handles = owners.get(owner) ?? new Map<string, MetadataHeadNodeHandle>();
  const existing = handles.get(occurrence);

  if (existing) {
    if (existing.element !== element || existing.tag !== tag)
      throw new RenderFault("metadata-head", "A native metadata occurrence has conflicting nodes");

    return existing;
  }

  const handle = Object.freeze({ owner, occurrence, tag, element });

  handles.set(occurrence, handle);
  owners.set(owner, handles);
  metadataHeadNodes.set(document, owners);

  owner.onRelease(() => {
    if (handles.get(occurrence) === handle) handles.delete(occurrence);
    if (handles.size === 0 && owners.get(owner) === handles) owners.delete(owner);

    if (owners.size === 0 && metadataHeadNodes.get(document) === owners)
      metadataHeadNodes.delete(document);
  });

  return handle;
}

function metadataOccurrenceFromResumeKey(owner: Owner, key: string): string | undefined {
  let decoded: unknown;

  try {
    decoded = JSON.parse(decodeURIComponent(key));
  } catch {
    return undefined;
  }

  if (
    !Array.isArray(decoded) ||
    decoded.length !== 3 ||
    typeof decoded[0] !== "string" ||
    decoded[1] !== owner.identity ||
    typeof decoded[2] !== "string"
  )
    return undefined;

  try {
    return resumeNodeKey(owner, decoded[2]) === key ? decoded[2] : undefined;
  } catch {
    return undefined;
  }
}

/** @internal Adopt only the exact keyed head nodes captured for this actual Owner. */
export function restoreMetadataHead(
  owner: Owner<RuntimeServices>,
  record: ComponentResumeRecord,
): void {
  if (
    !isDocumentOwner(owner) ||
    owner.context.target === "server" ||
    record.owner !== owner.identity
  )
    throw new RenderFault(
      "metadata-head-claim",
      "A metadata head capture needs its actual document Owner",
    );

  const capture = record.captures.find((entry) => entry.id === "hesperia:metadata-head");

  if (!capture) return;

  if (capture.kind !== "value")
    throw new RenderFault(
      "metadata-head-claim",
      "A metadata head capture must be an ordinary value",
    );

  const value = readResumeCapture(owner, record, "hesperia:metadata-head");

  if (!Array.isArray(value))
    throw new RenderFault(
      "metadata-head-claim",
      "A metadata head capture must contain native elements",
    );

  const document = owner.context.document;
  const head = document.head;

  if (!head)
    throw new RenderFault("metadata-head-claim", "The claimed document has no native head");

  for (const item of value) {
    if (!isNonArrayObject(item) || item.nodeType !== 1 || item.ownerDocument !== document)
      throw new RenderFault(
        "metadata-head-claim",
        "A metadata head capture needs its actual same-document Element",
      );

    let nativeGetAttribute: unknown;

    for (
      let prototype = Object.getPrototypeOf(item);
      prototype;
      prototype = Object.getPrototypeOf(prototype)
    ) {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, "getAttribute");

      if (!descriptor) continue;

      if ("value" in descriptor && typeof descriptor.value === "function")
        nativeGetAttribute = descriptor.value;

      break;
    }

    if (typeof nativeGetAttribute !== "function")
      throw new RenderFault(
        "metadata-head-claim",
        "A captured metadata Element has no native attribute accessor",
      );

    let key: unknown;

    try {
      key = Reflect.apply(nativeGetAttribute, item, ["data-hesperia-key"]);
    } catch {
      throw new RenderFault(
        "metadata-head-claim",
        "A captured metadata Element has no readable native key",
      );
    }

    if (typeof key !== "string" || key.length === 0)
      throw new RenderFault(
        "metadata-head-claim",
        "A captured metadata Element has no generated native key",
      );

    const element = item as unknown as Element;
    const occurrence = metadataOccurrenceFromResumeKey(owner, key);
    const tag = element.localName;

    if (!occurrence)
      throw new RenderFault("metadata-head-claim", "A captured head key belongs to another Owner");

    if (tag !== "title" && tag !== "meta" && tag !== "link")
      throw new RenderFault(
        "metadata-head-claim",
        "A metadata head capture contains an unsupported Element",
      );

    const node = claimElement(owner, key);

    if (
      node !== element ||
      node.namespaceURI !== HTML_NAMESPACE ||
      node.localName !== tag ||
      node.parentNode !== head
    )
      throw new RenderFault(
        "metadata-head-claim",
        "A captured metadata Element is not the claimed node in the actual head",
      );

    if (tag === "title") {
      if (owner.parent !== null || occurrence !== METADATA_ROOT_TITLE_OCCURRENCE)
        throw new RenderFault(
          "metadata-head-claim",
          "A managed root title has conflicting authority",
        );

      const titleElement = element as HTMLTitleElement;
      let anchor = Array.from(titleElement.childNodes).find(
        (child): child is Text => child.nodeType === 3,
      );

      if (!anchor) {
        anchor = document.createTextNode("");
        titleElement.appendChild(anchor);
      }

      const baseTitle = "";
      const releaseTitleWriter = registerDocumentTitleWriter({
        element: titleElement,
        write(title) {
          anchor!.data = title ?? baseTitle;
        },
      });

      afterClaim(owner, () => owner.nodes.add(anchor!));
      owner.onRelease(releaseTitleWriter);

      continue;
    }

    recordMetadataHeadNode(owner, occurrence, tag, element);
  }
}

function writeMetadataAttributes(
  element: Element,
  attributes: ResolvedMetadata["meta"][number]["attributes"],
): void {
  const names = new Set(attributes.map(([name]) => name.toLowerCase()));

  for (const current of element.getAttributeNames())
    if (current !== "data-hesperia-key" && !names.has(current)) element.removeAttribute(current);

  for (const [name, value] of attributes) {
    if (name.toLowerCase() === "data-hesperia-key")
      throw new RenderFault("metadata-head", "Metadata cannot replace the native resume key");

    if (value === null) element.removeAttribute(name);
    else element.setAttribute(name, value);
  }
}

function writeMetadataTitle(scopeOwner: Owner, title: string | undefined): void {
  const document = scopeOwner.context.document;
  const head = document.head;

  if (!head) throw new RenderFault("metadata-head", "The metadata document has no native head");

  const current = head.querySelector("title");

  if (current) {
    writeDocumentTitle(document, title);

    return;
  }

  if (title === undefined) return;

  if (isClaiming(scopeOwner))
    throw new RenderFault(
      "metadata-head-claim",
      "A claimed metadata title has no captured root node",
    );

  const element = keyedElement(
    scopeOwner,
    METADATA_ROOT_TITLE_OCCURRENCE,
    "title",
    {},
  ) as HTMLTitleElement;
  const anchor = document.createTextNode("");

  scopeOwner.nodes.add(anchor);
  element.appendChild(anchor);
  head.appendChild(element);

  releaseGenericTitleWriter(element);

  const releaseTitleWriter = registerDocumentTitleWriter({
    element,
    write(value) {
      anchor.data = value ?? "";
    },
  });

  scopeOwner.onRelease(releaseTitleWriter);
  writeDocumentTitle(document, title);
}

/** @internal Apply resolved metadata to only its actual Owner-owned native head nodes. */
export function applyMetadataProjection(
  scopeOwner: Owner<RuntimeServices>,
  metadata: ResolvedMetadata,
): void {
  if (!isDocumentOwner(scopeOwner) || scopeOwner.context.target === "server")
    throw new RenderFault(
      "metadata-head",
      "Browser metadata projection needs a native document Owner",
    );

  const document = scopeOwner.context.document;
  const head = document.head;

  if (!head) throw new RenderFault("metadata-head", "The metadata document has no native head");

  const ownerHandles =
    metadataHeadNodes.get(document) ?? new Map<Owner, Map<string, MetadataHeadNodeHandle>>();

  if (!metadataHeadNodes.has(document)) metadataHeadNodes.set(document, ownerHandles);

  const desired = new Set<MetadataHeadNodeHandle>();

  for (const [tag, rows] of [
    ["meta", metadata.meta],
    ["link", metadata.link],
  ] as const) {
    for (const row of rows) {
      const owner = row.owner;

      if (
        !isDocumentOwner(owner) ||
        owner.context !== scopeOwner.context ||
        !isOwnerWithin(scopeOwner, owner)
      )
        throw new RenderFault(
          "metadata-head",
          "A native metadata row belongs to another document Owner",
        );

      const handles = ownerHandles.get(owner);
      let handle = handles?.get(row.occurrence);

      if (handle && handle.tag !== tag)
        throw new RenderFault(
          "metadata-head",
          "A native metadata occurrence changed its element type",
        );

      if (!handle) {
        if (isClaiming(owner))
          throw new RenderFault(
            "metadata-head-claim",
            "A captured native metadata node is missing",
          );

        const element = keyedElement(owner, row.occurrence, tag, {});

        handle = recordMetadataHeadNode(owner, row.occurrence, tag, element);
      }

      desired.add(handle);
      writeMetadataAttributes(handle.element, row.attributes);
      head.appendChild(handle.element);
    }
  }

  for (const [owner, handles] of ownerHandles) {
    if (!isOwnerWithin(scopeOwner, owner)) continue;

    for (const handle of handles.values()) if (!desired.has(handle)) handle.element.remove();
  }

  writeMetadataTitle(scopeOwner, metadata.title);
}

function visibleOwnerMetadataTree(root: Owner): readonly Owner[] {
  const owners: Owner[] = [];
  const seen = new Set<Owner>();

  const visit = (owner: Owner): void => {
    if (
      owner.context !== root.context ||
      owner.state !== "mounted" ||
      owner.commitDeferred ||
      !owner.isDispatchEligible() ||
      seen.has(owner)
    )
      return;

    seen.add(owner);
    owners.push(owner);

    const scoped = metadataOwnerOverrides.get(owner);

    if (scoped) {
      if (scoped.scopeOwner.context !== root.context || !isOwnerWithin(scoped.scopeOwner, owner))
        throw new RenderFault(
          "metadata-head",
          "A scoped native metadata reader is outside its actual root",
        );

      for (const selectedOwner of scoped.readVisibleOwners()) {
        if (selectedOwner.context !== root.context || !isOwnerWithin(owner, selectedOwner))
          throw new RenderFault(
            "metadata-head",
            "A scoped native metadata reader returned a foreign Owner",
          );

        if (
          selectedOwner.state === "mounted" &&
          !selectedOwner.commitDeferred &&
          selectedOwner.isDispatchEligible() &&
          !seen.has(selectedOwner)
        ) {
          seen.add(selectedOwner);
          owners.push(selectedOwner);
        }
      }

      return;
    }

    const asyncControl = asyncBoundaryControlFor(owner);

    if (asyncControl) {
      const selected = asyncControl.captureView();

      if (selected?.isCurrent()) visit(selected.viewOwner);

      return;
    }

    const errorControl = errorBoundaryControlFor(owner);
    const selectedError = errorControl?.captureError();

    if (selectedError) {
      if (selectedError.isCurrent()) visit(selectedError.viewOwner);

      return;
    }

    for (const childOwner of owner.children) visit(childOwner);
  };

  visit(root);

  return Object.freeze(owners);
}

/** @internal Resolve from the same root-wide visible-owner provider used by the native sink. */
export function resolveNativeMetadataProjection(scopeOwner: Owner): ResolvedMetadata {
  if (!isDocumentOwner(scopeOwner) || scopeOwner.context.target === "server")
    throw new RenderFault(
      "metadata-head",
      "Browser metadata resolution needs a native document Owner",
    );

  const sameOwners = (left: readonly Owner[], right: readonly Owner[]): boolean => {
    if (left.length !== right.length) return false;

    const rightSet = new Set(right);

    return left.every((owner) => rightSet.has(owner));
  };

  while (true) {
    const visibleOwners = visibleOwnerMetadataTree(scopeOwner);
    const metadata = resolveMetadataForOwners(scopeOwner, visibleOwners, "browser");
    const currentOwners = visibleOwnerMetadataTree(scopeOwner);

    if (sameOwners(visibleOwners, currentOwners)) return metadata;
  }
}

function bindDefaultNativeMetadataProjection(owner: Owner): void {
  const readVisibleOwners = (): readonly Owner[] => visibleOwnerMetadataTree(owner);
  const dispose = bindMetadataProjection(owner, readVisibleOwners, (metadata) =>
    applyMetadataProjection(owner, metadata),
  );

  owner.onRelease(() => {
    metadataOwnerOverrides.delete(owner);
    dispose();
  });
}

/** @internal Replace one RouteHost subtree in the root reader while preserving its siblings. */
export function bindNativeMetadataOwnerOverride(
  scopeOwner: Owner,
  subtreeOwner: Owner,
  readVisibleOwners: MetadataVisibleOwnerReader,
): () => void {
  if (scopeOwner.context !== subtreeOwner.context || !isOwnerWithin(scopeOwner, subtreeOwner))
    throw new RenderFault(
      "metadata-head",
      "A scoped native metadata reader needs a real descendant Owner",
    );

  if (metadataOwnerOverrides.has(subtreeOwner))
    throw new RenderFault("metadata-head", "A RouteHost already owns a native metadata reader");

  const binding = Object.freeze({ scopeOwner, readVisibleOwners });

  metadataOwnerOverrides.set(subtreeOwner, binding);

  const release = (): void => {
    if (metadataOwnerOverrides.get(subtreeOwner) !== binding) return;

    metadataOwnerOverrides.delete(subtreeOwner);
    if (scopeOwner.isDispatchEligible()) refreshMetadataProjection(scopeOwner);
  };

  subtreeOwner.onRelease(release);

  // Routed startup binds the outlet before installing the shell into an empty Document.
  const awaitingShell =
    scopeOwner.state === "building" &&
    scopeOwner.context.container === scopeOwner.context.document &&
    scopeOwner.context.document.documentElement === null;

  if (!awaitingShell && scopeOwner.isDispatchEligible()) refreshMetadataProjection(scopeOwner);

  return release;
}
const EMBEDDED_DOCUMENT_TAGS = new Set(["iframe", "embed", "object"]);
const EVENT_OPTION_NAMES = new Set(["capture", "once", "passive"]);

type NativeEventHandler = (this: Element, event: Event) => unknown;

interface NativeEventRegistration {
  readonly handler: NativeEventHandler;
  readonly options: AddEventListenerOptions;
}

function eventOptionsFault(message: string): never {
  throw new RenderFault("event-options", message);
}

function copyEventOptions(value: unknown): AddEventListenerOptions {
  if (!isNonArrayObject(value))
    return eventOptionsFault("A native event listener pair requires a plain options object");

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== null && Object.getPrototypeOf(prototype) !== null)
    return eventOptionsFault("Native event listener options must be a plain object");

  const copied: AddEventListenerOptions = {};

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !EVENT_OPTION_NAMES.has(key))
      return eventOptionsFault(`Unsupported native event listener option ${String(key)}`);

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "boolean")
      return eventOptionsFault(`Native event listener option ${key} must be a boolean value`);

    if (key === "capture") copied.capture = descriptor.value;
    else if (key === "once") copied.once = descriptor.value;
    else copied.passive = descriptor.value;
  }

  return Object.freeze(copied);
}

function normalizeEventRegistration(value: unknown): NativeEventRegistration {
  let handler: unknown = value;
  let options: AddEventListenerOptions = {};

  if (Array.isArray(value)) {
    if (value.length !== 2)
      return eventOptionsFault("A native event listener pair must contain a handler and options");

    const handlerProperty = Object.getOwnPropertyDescriptor(value, "0");
    const optionsProperty = Object.getOwnPropertyDescriptor(value, "1");

    if (
      !handlerProperty ||
      !("value" in handlerProperty) ||
      !optionsProperty ||
      !("value" in optionsProperty)
    )
      return eventOptionsFault("A native event listener pair must contain ordinary tuple values");

    handler = handlerProperty.value;
    options = copyEventOptions(optionsProperty.value);
  }

  if (typeof handler !== "function")
    return eventOptionsFault(
      "A native event listener must be a function or a handler/options pair",
    );

  return { handler: handler as NativeEventHandler, options };
}

function currentEventHandler(value: unknown): NativeEventHandler | undefined {
  if (value === undefined || value === null) return undefined;

  let handler: unknown = value;

  if (Array.isArray(value)) {
    if (value.length !== 2)
      return eventOptionsFault("A native event listener pair must contain a handler and options");

    const handlerProperty = Object.getOwnPropertyDescriptor(value, "0");

    if (!handlerProperty || !("value" in handlerProperty))
      return eventOptionsFault("A native event listener pair must contain ordinary tuple values");

    handler = handlerProperty.value;
  }

  if (typeof handler !== "function")
    return eventOptionsFault(
      "A native event listener must be a function or a handler/options pair",
    );

  return handler as NativeEventHandler;
}

export function attachNativeEventListener(
  owner: Owner,
  node: Element,
  eventName: string,
  initialValue: unknown,
  readCurrent?: () => unknown,
): void {
  const initial =
    initialValue === undefined || initialValue === null
      ? undefined
      : normalizeEventRegistration(initialValue);

  if (!initial && !readCurrent) return;

  const handler: EventListener = (event) => {
    if (owner.state !== "mounted") return;

    try {
      const currentHandler = readCurrent ? currentEventHandler(readCurrent()) : initial?.handler;

      if (currentHandler) invokeDevelopmentOwnerFunction(owner, currentHandler, node, [event]);
    } catch (error) {
      reportFault(owner, error);
    }
  };

  node.addEventListener(eventName, handler, initial?.options);

  owner.onRelease(() =>
    node.removeEventListener(eventName, handler, initial?.options.capture ?? false),
  );
}

interface OwnedObjectURL {
  readonly url: string;
  readonly release: () => void;
}

/** Values accepted by the synchronous browser renderer. */
export type Rendered =
  | Node
  | ServerNode
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly Rendered[];

const claimedRangeOutputs = new WeakMap<Node, readonly [Comment, Comment]>();
const claimedRangeStarts = new WeakMap<
  Comment,
  { readonly end: Comment; readonly output: DocumentFragment }
>();
const claimedSegmentStarts = new WeakMap<
  Comment,
  { readonly end: Comment; readonly output: Node }
>();
const claimedRangeSegmentsByOutput = new WeakMap<object, readonly NativeDOMSegment[]>();
const claimedRangeSegmentsExplicit = new WeakSet<object>();
const claimedNativeOutputs = new WeakMap<Node, DocumentFragment>();
const nativeLayoutRangesByOutput = new WeakMap<object, NativeDOMRange>();
const nativeLayoutRangesBySource = new WeakMap<object, NativeDOMRange>();
const nativeRangeStarts = new WeakMap<
  Comment,
  { readonly range: NativeDOMRange; readonly end: Comment }
>();

interface NativeRangeMoveFrame {
  readonly scheduler: Scheduler;
  readonly range: NativeDOMRange;
  readonly owner: Owner;
  readonly source: object;
  readonly output: Node;
  revision: number;
  segments: readonly NativeDOMSegment[];
  nodes: readonly (readonly Node[])[];
  readonly previous: NativeRangeMoveFrame | undefined;
  readonly pendingStructural: Map<object, () => void>;
  movementFailure?: { readonly value: unknown };
}

const nativeRangeMoveFrames = new WeakMap<NativeDOMRange, NativeRangeMoveFrame>();

export interface NativeDOMSegment {
  readonly ordinal: number;
  readonly parent: Node;
  readonly start: Node;
  readonly end: Node;
}

export interface NativeDOMRange {
  readonly owner: Owner;
  readonly source: object;
  readonly occurrence?: string;
  readonly instance?: object;
  readonly output: Node;
  readonly parts: readonly Rendered[];
  readonly revision: number;
  readonly segments: readonly NativeDOMSegment[];
}

type MutableNativeDOMRange = {
  owner: Owner;
  source: object;
  occurrence?: string;
  instance?: object;
  output: Node;
  parts: readonly Rendered[];
  revision: number;
  segments: readonly NativeDOMSegment[];
};

interface NativeTableSession {
  readonly state: NativeTableLayoutState;
  readonly owner: Owner;
  readonly mutation: object;
}

interface NativeTableLayoutState {
  readonly owner: Owner;
  readonly parent: Element;
  readonly context: NativeTableContext;
  children: readonly Rendered[];
  readonly wrappers: Map<string, Element>;
  dependencies: Set<NativeDOMRange>;
  readonly inflightRanges: Set<NativeDOMRange>;
  claimPending: boolean;
  reconciling: boolean;
  activeSession?: NativeTableSession;
  planRevision: number;
  readonly pendingBoundaryResets: Map<Owner, () => void>;
  readonly pendingRangeCompletions: Set<NativeTableRangeCompletion>;
}

const nativeTableLayoutsByRange = new WeakMap<NativeDOMRange, Set<NativeTableLayoutState>>();
const nativeTableLayoutsByElement = new WeakMap<Element, NativeTableLayoutState>();
const activeNativeTableSessions = new WeakMap<Scheduler, NativeTableLayoutState[]>();

interface NativeTableRangeCompletion {
  readonly range: NativeDOMRange;
  complete(state: NativeTableLayoutState): void;
  abort(reason: "retired" | "failed"): void;
}

/** @internal Wait for all actual in-flight tables owning this range, without a new Promise. */
export function deferNativeTableRangeCompletion(
  range: NativeDOMRange,
  onComplete: () => void,
  onAbort: (reason: "retired" | "failed") => void,
): boolean {
  if (
    nativeLayoutRangesBySource.get(range.source) !== range ||
    nativeLayoutRangesByOutput.get(range.output) !== range
  )
    throw new RenderFault(
      "native-range",
      "A table completion requires its actual current range issuer",
    );

  const currentStates = (): NativeTableLayoutState[] =>
    [...(nativeTableLayoutsByRange.get(range) ?? [])].filter(
      (state) =>
        state.reconciling &&
        state.activeSession !== undefined &&
        state.activeSession.state === state &&
        state.activeSession.owner === state.owner &&
        state.inflightRanges.has(range) &&
        nativeTableLayoutsByElement.get(state.parent) === state,
    );
  const states = currentStates();

  if (!states.length) return false;

  const remaining = new Set(states);
  const completed = new Map<
    NativeTableLayoutState,
    { readonly session: NativeTableSession; readonly revision: number }
  >();
  let finished = false;
  const detach = (): void => {
    for (const state of remaining) state.pendingRangeCompletions.delete(completion);
    remaining.clear();
  };
  const completion: NativeTableRangeCompletion = {
    range,
    complete(state) {
      if (finished || !remaining.delete(state)) return;
      const session = state.activeSession;

      if (!session || session.state !== state || session.owner !== state.owner) {
        completion.abort("retired");
        return;
      }

      completed.set(state, { session, revision: state.planRevision });

      for (const current of currentStates()) {
        const prior = completed.get(current);

        if (
          (prior &&
            prior.session === current.activeSession &&
            prior.revision === current.planRevision) ||
          remaining.has(current)
        )
          continue;

        remaining.add(current);
        current.pendingRangeCompletions.add(completion);
      }

      if (remaining.size) return;

      try {
        if (!range.segments.length)
          throw new RenderFault(
            "native-range",
            "A completed structural table range has no actual segments",
          );

        checkedNativeSegments(range.segments);
      } catch (error) {
        try {
          completion.abort("failed");
        } catch (cleanupFailure) {
          throw new AggregateError(
            [error, cleanupFailure],
            "Native table completion and cleanup failed",
          );
        }

        throw error;
      }

      finished = true;
      onComplete();
    },
    abort(reason) {
      if (finished) return;
      finished = true;
      detach();
      onAbort(reason);
    },
  };

  for (const state of states) state.pendingRangeCompletions.add(completion);
  return true;
}

/** @internal Join one real boundary reset to its enclosing active table mutation. */
export function deferNativeTableBoundaryReset(owner: Owner, resume: () => void): boolean {
  const sessions = activeNativeTableSessions.get(owner.context.scheduler);

  if (!sessions) return false;

  for (const state of sessions) {
    if (
      !state.reconciling ||
      !state.activeSession ||
      state.activeSession.state !== state ||
      state.activeSession.owner !== state.owner ||
      state.owner.context !== owner.context ||
      nativeTableLayoutsByElement.get(state.parent) !== state
    )
      continue;

    for (let current: Owner | null = state.owner; current; current = current.parent) {
      if (current !== owner) continue;
      state.pendingBoundaryResets.set(owner, resume);
      state.planRevision++;
      return true;
    }
  }

  return false;
}

/** @internal Associate an existing native view with all of its actual segments. */
export function claimedRangeOutput(
  start: Comment,
  end: Comment,
  segments?: readonly NativeDOMSegment[],
): DocumentFragment {
  const existing = claimedRangeStarts.get(start);

  if (existing) {
    if (existing.end !== end)
      throw new RenderFault("resume-claim", "A route range has conflicting final endpoints");

    if (segments !== undefined)
      associateClaimedRangeSegments(existing.output, start, end, segments, true);

    return existing.output;
  }

  const fragment = start.ownerDocument.createDocumentFragment();

  claimedRangeOutputs.set(fragment, [start, end]);
  claimedRangeStarts.set(start, { end, output: fragment });

  if (segments !== undefined) associateClaimedRangeSegments(fragment, start, end, segments, true);
  else if (start.parentNode && end.parentNode === start.parentNode)
    associateClaimedRangeSegments(
      fragment,
      start,
      end,
      [{ ordinal: 0, parent: start.parentNode, start, end }],
      false,
    );

  return fragment;
}

function associateClaimedRangeSegments(
  output: DocumentFragment,
  start: Comment,
  end: Comment,
  segments: readonly NativeDOMSegment[],
  explicit: boolean,
): void {
  const checked = checkedNativeSegments(segments);

  if (
    checked.length === 0 ||
    checked[0]!.start !== start ||
    checked[checked.length - 1]!.end !== end
  )
    throw new RenderFault(
      "resume-claim",
      "A native claim view has inconsistent first or final endpoints",
    );

  const prior = claimedRangeSegmentsByOutput.get(output);
  const differs =
    prior &&
    (prior.length !== checked.length ||
      prior.some(
        (segment, index) =>
          segment.parent !== checked[index]!.parent ||
          segment.start !== checked[index]!.start ||
          segment.end !== checked[index]!.end,
      ));

  if (differs && claimedRangeSegmentsExplicit.has(output))
    throw new RenderFault("resume-claim", "A native claim view has conflicting segment handles");

  claimedRangeSegmentsByOutput.set(output, checked);
  if (explicit) claimedRangeSegmentsExplicit.add(output);

  for (const segment of checked)
    claimedSegmentStarts.set(segment.start as Comment, {
      end: segment.end as Comment,
      output,
    });
}

function claimedRangeNodes(range: readonly [Comment, Comment]): Node[] {
  const view =
    claimedSegmentStarts.get(range[0])?.output ?? claimedRangeStarts.get(range[0])?.output;
  const registered = view && nativeLayoutRangeFor(view);
  const segments =
    registered?.segments ?? (view ? claimedRangeSegmentsByOutput.get(view) : undefined);

  if (registered) return nativeLayoutRangeNodes(registered);
  if (segments) return segments.flatMap(nativeSegmentNodes);

  const nodes: Node[] = [];
  let node: Node | null = range[0];

  while (node) {
    nodes.push(node);
    if (node === range[1]) return nodes;
    node = node.nextSibling;
  }

  throw new RenderFault("resume-claim", "A retained route output has lost its paired endpoint");
}

/** @internal Publish prepared actual nodes through the live parent table plan when present. */
export function publishNativeLayoutRange(
  range: NativeDOMRange,
  prepared: Node,
  parts: readonly Rendered[],
  revision: number,
): void {
  range.owner.assertActive();
  const scheduler = range.owner.context.scheduler;
  const mutation = { owner: range.owner, range, prepared };

  beginNativeMutation(scheduler, mutation);

  try {
    if (nativeTableLayoutsByRange.get(range)?.size) {
      replaceNativeLayoutRange(range, range.output, parts, revision, range.segments);
      return;
    }

    const segment = range.segments[0];

    if (!segment || segment.end.parentNode !== segment.parent)
      throw new RenderFault(
        "native-range",
        "A native output range has no live publication endpoint",
      );

    for (const node of nativeLayoutContentsForOutput(range.output))
      node.parentNode?.removeChild(node);

    if (nativeLayoutRangeFor(prepared))
      moveNativeLayoutSegments(prepared, segment.parent, segment.end);
    else {
      const moved = prepared.nodeType === 11 ? [...prepared.childNodes] : [prepared];

      segment.parent.insertBefore(prepared, segment.end);
      rebaseMovedRangeAssociations(moved);
    }

    replaceNativeLayoutRange(range, range.output, parts, revision, range.segments);
  } finally {
    finishNativeMutation(scheduler, mutation);
  }
}

/** @internal Read the complete actual view projection associated with an output fragment. */
export function nativeLayoutSegmentsForOutput(
  output: object,
): readonly NativeDOMSegment[] | undefined {
  const range = nativeLayoutRangeFor(output);

  return range?.segments ?? claimedRangeSegmentsByOutput.get(output);
}

/** @internal Read every actual node between the output range segment endpoints. */
export function nativeLayoutContentsForOutput(output: object): Node[] {
  const range = nativeLayoutRangeFor(output);

  if (range) return nativeRangeProjectionNodes(range).flatMap((nodes) => nodes.slice(1, -1));
  const segments = claimedRangeSegmentsByOutput.get(output);

  return segments ? segments.flatMap((segment) => nativeSegmentNodes(segment).slice(1, -1)) : [];
}

/** @internal Park range interiors while keeping nested issuer-owned ranges intact. */
export function moveNativeLayoutContents(
  output: object,
  fragment: DocumentFragment,
  isCurrent?: () => boolean,
): void {
  if (isCurrent?.() === false) return;
  const segments = nativeLayoutSegmentsForOutput(output);

  if (!segments) return;
  const range = nativeLayoutRangeFor(output);
  const moveContents = (): void => {
    const candidates = nativeLayoutContentsForOutput(output);
    const available = new Set(candidates);
    const moved = new Set<Node>();

    for (const node of candidates) {
      if (moved.has(node)) continue;
      const nestedOutput =
        node.nodeType === 8
          ? (nativeRangeStarts.get(node as Comment)?.range.output ??
            claimedSegmentStarts.get(node as Comment)?.output ??
            claimedRangeStarts.get(node as Comment)?.output)
          : claimedNativeOutputs.get(node);
      const nestedSegments = nestedOutput && nativeLayoutSegmentsForOutput(nestedOutput);

      if (nestedOutput && nestedOutput !== output && nestedSegments?.length) {
        const nestedRange = nativeLayoutRangeFor(nestedOutput);
        const nestedNodes = nestedRange
          ? nativeLayoutRangeNodes(nestedRange)
          : nestedSegments.flatMap(nativeSegmentNodes);

        if (nestedNodes.every((nested) => available.has(nested))) {
          moveNativeLayoutSegments(nestedOutput, fragment, undefined, isCurrent);
          if (isCurrent?.() === false) return;
          for (const nested of nestedNodes) moved.add(nested);
          continue;
        }
      }

      fragment.appendChild(node);
      if (isCurrent?.() === false) return;
      moved.add(node);
    }
  };

  if (range) withNativeRangeMoveFrame(range, moveContents);
  else moveContents();
}

/** @internal Read all actual output nodes, including the issued segment endpoints. */
export function nativeLayoutNodesForOutput(output: object): Node[] {
  const range = nativeLayoutRangeFor(output);

  if (range) return nativeLayoutRangeNodes(range);
  const segments = claimedRangeSegmentsByOutput.get(output);

  return segments ? segments.flatMap(nativeSegmentNodes) : [];
}

/** @internal Insert an actual prepared output before the first live range end. */
export function insertNativeLayoutOutput(output: object, nodes: Node): void {
  const segments = nativeLayoutSegmentsForOutput(output);
  const first = segments?.[0];

  if (!first || first.end.parentNode !== first.parent)
    throw new RenderFault("native-range", "A native output range has no live insertion endpoint");

  if (nativeLayoutRangeFor(nodes)) moveNativeLayoutSegments(nodes, first.parent, first.end);
  else {
    const moved = nodes.nodeType === 11 ? [...nodes.childNodes] : [nodes];

    first.parent.insertBefore(nodes, first.end);
    rebaseMovedRangeAssociations(moved);
  }
}

/** @internal Move the complete native view while preserving every original segment handle. */
export function moveNativeLayoutSegments(
  output: Node,
  parent: Node,
  before?: Node,
  isCurrent?: () => boolean,
): void {
  if (isCurrent?.() === false) return;
  const range = nativeLayoutRangeFor(output);

  if (range) {
    moveNativeLayoutRange(range, parent, before, isCurrent);
    return;
  }

  const segments = claimedRangeSegmentsByOutput.get(output);

  if (!segments) {
    if (isNativeNode(output)) parent.insertBefore(output, before ?? null);
    return;
  }

  if (before !== undefined && before.parentNode !== parent)
    throw new RenderFault(
      "native-range",
      "A native view move requires its actual destination parent",
    );

  const document = parent.nodeType === 9 ? (parent as Document) : parent.ownerDocument;

  if (!document)
    throw new RenderFault("native-range", "A native view destination has no creation document");

  const staging = document.createDocumentFragment();
  const nodes = segments.flatMap(nativeSegmentNodes);

  for (const node of nodes) {
    staging.appendChild(node);
    if (isCurrent?.() === false) return;
  }

  parent.insertBefore(staging, before ?? null);
  if (isCurrent?.() === false) return;
  const moved = segments.map((segment) => ({ ...segment, parent }));

  claimedRangeSegmentsByOutput.set(output, checkedNativeSegments(moved));

  for (const segment of moved)
    claimedSegmentStarts.set(segment.start as Comment, { end: segment.end as Comment, output });

  rebaseMovedRangeAssociations(nodes);
}

function isNativeNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && "nodeType" in value;
}

function nativeSegmentNodes(segment: NativeDOMSegment): Node[] {
  if (
    !isNativeNode(segment.parent) ||
    !isNativeNode(segment.start) ||
    !isNativeNode(segment.end) ||
    segment.start.parentNode !== segment.parent ||
    segment.end.parentNode !== segment.parent
  )
    throw new RenderFault(
      "native-range",
      "A native range segment lost its actual same-parent endpoints",
    );

  const nodes: Node[] = [];
  let node: Node | null = segment.start;

  while (node) {
    nodes.push(node);
    if (node === segment.end) return nodes;
    node = node.nextSibling;
  }

  throw new RenderFault("native-range", "A native range segment has no reachable final endpoint");
}

function checkedNativeSegments(segments: readonly NativeDOMSegment[]): readonly NativeDOMSegment[] {
  if (!Array.isArray(segments))
    throw new RenderFault(
      "native-range",
      "A native range projection must be an ordered segment array",
    );

  const allNodes = new Set<Node>();
  const sameParentLast = new Map<Node, Node>();
  const result: NativeDOMSegment[] = [];

  for (const [index, segment] of segments.entries()) {
    if (
      typeof segment !== "object" ||
      segment === null ||
      segment.ordinal !== index ||
      !isNativeNode(segment.parent) ||
      !isNativeNode(segment.start) ||
      !isNativeNode(segment.end)
    )
      throw new RenderFault(
        "native-range",
        "A native range segment has an invalid issuer or ordinal",
      );

    const nodes = nativeSegmentNodes(segment);
    const positions = new Map<Node, number>();
    let siblingIndex = 0;
    let sibling = segment.parent.firstChild;

    while (sibling) {
      positions.set(sibling, siblingIndex++);
      sibling = sibling.nextSibling;
    }

    const startPosition = positions.get(segment.start);
    const endPosition = positions.get(segment.end);
    const previousEnd = sameParentLast.get(segment.parent);
    const previousEndPosition = previousEnd ? positions.get(previousEnd) : undefined;

    if (
      startPosition === undefined ||
      endPosition === undefined ||
      endPosition < startPosition ||
      (previousEndPosition !== undefined && startPosition <= previousEndPosition)
    )
      throw new RenderFault("native-range", "Native range segments overlap or appear out of order");

    sameParentLast.set(segment.parent, segment.end);

    for (const node of nodes) {
      if (allNodes.has(node))
        throw new RenderFault("native-range", "Native range segments cannot reuse physical nodes");

      allNodes.add(node);
    }

    result.push({
      ordinal: segment.ordinal,
      parent: segment.parent,
      start: segment.start,
      end: segment.end,
    });
  }

  return Object.freeze(result);
}

function withNativeRangeMoveFrame<T>(range: NativeDOMRange, run: () => T): T {
  return withNativeRangeMoveFrames([range], run);
}

function withNativeRangeMoveFrames<T>(ranges: readonly NativeDOMRange[], run: () => T): T {
  const frames: NativeRangeMoveFrame[] = [];
  const held = new Map<NativeDOMRange, NativeRangeMoveFrame>();
  let result: { readonly value: T } | undefined;
  const failures: unknown[] = [];

  try {
    retainNativeRangeMoveFrames(ranges, frames, held);
    result = { value: run() };
  } catch (error) {
    failures.push(error);
    markNativeRangeFrameFailures(frames, error);
  }

  try {
    drainNativeRangeStructuralWork(frames);
  } catch (error) {
    failures.push(error);
  } finally {
    releaseNativeRangeMoveFrames(frames);
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Native range movement and structural handover failed");

  return result!.value;
}

function retainNativeRangeMoveFrames(
  ranges: readonly NativeDOMRange[],
  frames: NativeRangeMoveFrame[],
  held: Map<NativeDOMRange, NativeRangeMoveFrame>,
): void {
  for (const range of new Set(ranges)) {
    const active = nativeRangeMoveFrameFor(range);

    if (active && held.get(range) === active) continue;
    const frame: NativeRangeMoveFrame = {
      scheduler: range.owner.context.scheduler,
      range,
      owner: range.owner,
      source: range.source,
      output: range.output,
      revision: range.revision,
      segments: range.segments,
      nodes: nativeRangeProjectionNodes(range),
      previous: nativeRangeMoveFrames.get(range),
      pendingStructural: new Map(),
    };

    nativeRangeMoveFrames.set(range, frame);
    frames.push(frame);
    beginNativeMutation(frame.scheduler, frame);
    held.set(range, frame);
  }
}

/** @internal Retain the actual boundary and nested issuer handles through a synchronous handover. */
export function withNativeLayoutMoveFrame<T>(output: object, run: () => T): T {
  const range = nativeLayoutRangeFor(output);

  if (!range) return run();

  const ranges: NativeDOMRange[] = [range];

  for (const node of nativeLayoutRangeNodes(range)) {
    if (node.nodeType !== 8) continue;
    const nested = nativeRangeStarts.get(node as Comment)?.range;

    if (nested && nested !== range) ranges.push(nested);
  }

  return withNativeRangeMoveFrames(ranges, run);
}

function releaseNativeRangeMoveFrames(frames: readonly NativeRangeMoveFrame[]): void {
  for (let index = frames.length - 1; index >= 0; index--) {
    const frame = frames[index]!;

    if (nativeRangeMoveFrames.get(frame.range) === frame) {
      if (frame.previous) nativeRangeMoveFrames.set(frame.range, frame.previous);
      else nativeRangeMoveFrames.delete(frame.range);
    }

    finishNativeMutation(frame.scheduler, frame);
  }
}

/** @internal Join a real structural reconciliation to its exact active range frame. */
export function deferNativeRangeStructuralReconcile(
  range: NativeDOMRange,
  source: object,
  run: () => void,
): boolean {
  let frame = nativeRangeMoveFrameFor(range);

  if (!frame) return false;

  while (
    frame.previous &&
    frame.previous.range === range &&
    frame.previous.owner === range.owner &&
    frame.previous.source === range.source &&
    frame.previous.output === range.output &&
    frame.previous.revision === range.revision &&
    frame.previous.segments === range.segments
  )
    frame = frame.previous;

  frame.pendingStructural.set(source, run);

  for (const state of nativeTableLayoutsByRange.get(range) ?? []) {
    if (
      state.reconciling &&
      state.activeSession?.state === state &&
      state.inflightRanges.has(range) &&
      nativeTableLayoutsByElement.get(state.parent) === state
    )
      state.planRevision++;
  }

  return true;
}

function nativeRangeFrameLineage(frames: readonly NativeRangeMoveFrame[]): NativeRangeMoveFrame[] {
  const result = new Set<NativeRangeMoveFrame>();

  for (const retained of frames) {
    for (let frame: NativeRangeMoveFrame | undefined = retained; frame; frame = frame.previous) {
      if (
        frame.range !== retained.range ||
        frame.owner !== retained.owner ||
        frame.source !== retained.source ||
        frame.output !== retained.output
      )
        break;

      result.add(frame);
    }
  }

  return [...result];
}

function markNativeRangeFrameFailures(
  frames: readonly NativeRangeMoveFrame[],
  error: unknown,
): void {
  for (const retained of frames) {
    for (let frame: NativeRangeMoveFrame | undefined = retained; frame; frame = frame.previous) {
      if (
        frame.range !== retained.range ||
        frame.owner !== retained.owner ||
        frame.source !== retained.source ||
        frame.output !== retained.output
      )
        break;

      frame.movementFailure ??= { value: error };
    }
  }
}

/** @internal Check failure custody on the actual in-flight range issuer. */
export function nativeRangeMovementHasFailure(range: NativeDOMRange): boolean {
  for (let frame = nativeRangeMoveFrameFor(range); frame; frame = frame.previous) {
    if (
      frame.range !== range ||
      frame.owner !== range.owner ||
      frame.source !== range.source ||
      frame.output !== range.output
    )
      break;

    if (frame.movementFailure !== undefined) return true;
  }

  return false;
}

function drainNativeRangeStructuralWork(frames: readonly NativeRangeMoveFrame[]): void {
  const failures: unknown[] = [];

  while (frames.some((frame) => frame.pendingStructural.size > 0)) {
    for (let index = frames.length - 1; index >= 0; index--) {
      const frame = frames[index]!;
      const next = frame.pendingStructural.entries().next();

      if (next.done) continue;
      const [source, run] = next.value;

      frame.pendingStructural.delete(source);

      try {
        run();
      } catch (error) {
        failures.push(error);
        markNativeRangeFrameFailures(frames, error);
      }
    }
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Native range structural handover failed");
}

function nativeRangeMoveFrameFor(range: NativeDOMRange): NativeRangeMoveFrame | undefined {
  const frame = nativeRangeMoveFrames.get(range);

  if (
    frame &&
    frame.range === range &&
    frame.owner === range.owner &&
    frame.source === range.source &&
    frame.output === range.output &&
    frame.revision === range.revision &&
    frame.segments === range.segments &&
    nativeLayoutRangesBySource.get(frame.source) === range &&
    nativeLayoutRangesByOutput.get(frame.output) === range
  )
    return frame;

  return undefined;
}

function advanceNativeRangeFrames(range: NativeDOMRange, prior: readonly NativeDOMSegment[]): void {
  if (
    nativeLayoutRangesBySource.get(range.source) !== range ||
    nativeLayoutRangesByOutput.get(range.output) !== range
  )
    return;

  const nodes = range.segments.map(nativeSegmentNodes);

  for (let frame = nativeRangeMoveFrames.get(range); frame; frame = frame.previous) {
    if (
      frame.range !== range ||
      frame.owner !== range.owner ||
      frame.source !== range.source ||
      frame.output !== range.output
    )
      break;

    if (frame.revision !== range.revision || frame.segments !== prior) continue;
    frame.segments = range.segments;
    frame.nodes = nodes;
  }
}

function nativeRangeProjectionNodes(range: NativeDOMRange): readonly (readonly Node[])[] {
  return nativeRangeMoveFrameFor(range)?.nodes ?? range.segments.map(nativeSegmentNodes);
}

function nativeLayoutRangeNodes(range: NativeDOMRange): Node[] {
  return nativeRangeProjectionNodes(range).flatMap((nodes) => [...nodes]);
}

function updateNativeRangeSegmentStarts(
  range: NativeDOMRange,
  segments: readonly NativeDOMSegment[],
  previous: readonly NativeDOMSegment[] = range.segments,
): void {
  for (const prior of previous) {
    const existing = nativeRangeStarts.get(prior.start as Comment);

    if (existing?.range === range) nativeRangeStarts.delete(prior.start as Comment);
  }

  for (const segment of segments) {
    if (segment.start.nodeType !== 8 || segment.end.nodeType !== 8)
      throw new RenderFault("native-range", "A logical native range requires comment endpoints");

    nativeRangeStarts.set(segment.start as Comment, {
      range,
      end: segment.end as Comment,
    });
  }
}

function rebaseMovedRangeAssociations(roots: readonly Node[]): void {
  const visited = new Set<Node>();
  const ranges = new Set<NativeDOMRange>();
  const claimedOutputs = new Set<Node>();

  const visit = (node: Node): void => {
    if (visited.has(node)) return;
    visited.add(node);

    if (node.nodeType === 8) {
      const comment = node as Comment;
      const native = nativeRangeStarts.get(comment);

      if (native) ranges.add(native.range);
      const claimed = claimedSegmentStarts.get(comment) ?? claimedRangeStarts.get(comment);

      if (claimed) claimedOutputs.add(claimed.output);
    }

    const nodeChildrenSnapshot = [...node.childNodes];

    for (const child of nodeChildrenSnapshot) visit(child);
  };

  for (const root of roots) visit(root);

  for (const range of ranges) {
    const prior = range.segments;
    const next = checkedNativeSegments(
      prior.map((segment) => {
        const startParent = segment.start.parentNode;
        const endParent = segment.end.parentNode;

        return startParent && startParent === endParent && startParent !== segment.parent
          ? { ...segment, parent: startParent }
          : segment;
      }),
    );

    if (
      next.some(
        (segment, index) =>
          segment.parent !== prior[index]!.parent ||
          segment.start !== prior[index]!.start ||
          segment.end !== prior[index]!.end,
      )
    ) {
      const mutable = range as MutableNativeDOMRange;

      mutable.segments = next;
      advanceNativeRangeFrames(range, prior);
      updateNativeRangeSegmentStarts(range, next, prior);
      claimedRangeSegmentsByOutput.set(range.output, next);
      claimedRangeSegmentsExplicit.add(range.output);
    }
  }

  for (const output of claimedOutputs) {
    const prior = claimedRangeSegmentsByOutput.get(output);

    if (!prior) continue;
    const next = checkedNativeSegments(
      prior.map((segment) => {
        const startParent = segment.start.parentNode;
        const endParent = segment.end.parentNode;

        return startParent && startParent === endParent && startParent !== segment.parent
          ? { ...segment, parent: startParent }
          : segment;
      }),
    );

    if (
      next.some(
        (segment, index) =>
          segment.parent !== prior[index]!.parent ||
          segment.start !== prior[index]!.start ||
          segment.end !== prior[index]!.end,
      )
    ) {
      claimedRangeSegmentsByOutput.set(output, next);
      claimedRangeSegmentsExplicit.add(output);

      for (const segment of next)
        claimedSegmentStarts.set(segment.start as Comment, {
          end: segment.end as Comment,
          output,
        });
    }
  }
}

/** @internal Register one actual DOM range issuer and its current native projection. */
export function registerNativeLayoutRange(
  owner: Owner,
  source: object,
  output: Node,
  parts: readonly Rendered[],
  occurrence?: string,
  instance?: object,
  segments: readonly NativeDOMSegment[] = [],
): NativeDOMRange {
  owner.assertActive();

  if (owner.context.target === "server")
    throw new RenderFault("native-range", "Native DOM ranges require the active browser Owner");

  if (
    typeof source !== "object" ||
    source === null ||
    typeof output !== "object" ||
    output === null
  )
    throw new RenderFault(
      "native-range",
      "A native DOM range requires actual source and output objects",
    );

  if (!Array.isArray(parts))
    throw new RenderFault("native-range", "A native DOM range requires its actual output parts");

  if (occurrence !== undefined && (typeof occurrence !== "string" || occurrence.length === 0))
    throw new RenderFault(
      "native-range",
      "A native DOM range occurrence must be a nonempty string",
    );

  if (instance !== undefined && (typeof instance !== "object" || instance === null))
    throw new RenderFault("native-range", "A native DOM range instance must be its actual object");

  if (nativeLayoutRangesBySource.has(source))
    throw new RenderFault("native-range", "A native DOM range source can be registered only once");

  if (nativeLayoutRangesByOutput.has(output))
    throw new RenderFault(
      "native-range",
      "A native DOM output is already associated with a live range",
    );

  const range: MutableNativeDOMRange = {
    owner,
    source,
    occurrence,
    instance,
    output,
    parts: [...parts],
    revision: 0,
    segments: checkedNativeSegments(segments),
  };

  nativeLayoutRangesBySource.set(source, range);
  nativeLayoutRangesByOutput.set(output, range);
  updateNativeRangeSegmentStarts(range, range.segments);
  refreshNativeTableLayouts(range);
  owner.onRelease(() => {
    if (nativeLayoutRangesBySource.get(source) === range) nativeLayoutRangesBySource.delete(source);

    if (nativeLayoutRangesByOutput.get(range.output) === range)
      nativeLayoutRangesByOutput.delete(range.output);

    claimedRangeSegmentsByOutput.delete(range.output);

    for (const segment of range.segments) {
      const start = segment.start as Comment;

      nativeRangeStarts.delete(start);

      if (claimedSegmentStarts.get(start)?.output === range.output)
        claimedSegmentStarts.delete(start);
    }

    const firstStart = range.segments[0]?.start as Comment | undefined;

    if (firstStart && claimedRangeStarts.get(firstStart)?.output === range.output)
      claimedRangeStarts.delete(firstStart);

    if (isNativeNode(range.output)) claimedRangeOutputs.delete(range.output);

    for (const state of nativeTableLayoutsByRange.get(range) ?? [])
      state.dependencies.delete(range);

    nativeTableLayoutsByRange.delete(range);
  });

  return range;
}

/** @internal Resolve only the exact current output object registered by its actual producer. */
export function nativeLayoutRangeFor(output: object): NativeDOMRange | undefined {
  const range = nativeLayoutRangesByOutput.get(output);

  return range?.output === output ? range : undefined;
}

interface NativeRangeCheckpoint {
  readonly range: NativeDOMRange;
  readonly owner: Owner;
  readonly context: Owner["context"];
  readonly executionGate: Owner["context"]["executionGate"];
  readonly lineage: readonly {
    readonly owner: Owner;
    readonly parent: Owner | null;
    readonly signal: AbortSignal;
  }[];
  readonly source: object;
  readonly output: Node;
  readonly revision: number;
  readonly segments: readonly NativeDOMSegment[];
}

function captureNativeRangeCheckpoint(range: NativeDOMRange): NativeRangeCheckpoint {
  const owner = range.owner;

  owner.assertActive();

  if (
    nativeLayoutRangesBySource.get(range.source) !== range ||
    nativeLayoutRangesByOutput.get(range.output) !== range
  )
    throw new RenderFault(
      "native-range",
      "A native range checkpoint requires its current actual issuer",
    );

  const lineage: { owner: Owner; parent: Owner | null; signal: AbortSignal }[] = [];

  for (let current: Owner | null = owner; current; current = current.parent)
    lineage.push({ owner: current, parent: current.parent, signal: current.signal });

  return {
    range,
    owner,
    context: owner.context,
    executionGate: owner.context.executionGate,
    lineage,
    source: range.source,
    output: range.output,
    revision: range.revision,
    segments: range.segments,
  };
}

function nativeRangeCheckpointIsCurrent(checkpoint: NativeRangeCheckpoint): boolean {
  const { range, owner, context, executionGate, lineage, source, output, revision, segments } =
    checkpoint;

  return (
    range.owner === owner &&
    owner.context === context &&
    owner.context.executionGate === executionGate &&
    executionGate?.open !== false &&
    physicalOwnerAdmissionOpen(owner) &&
    lineage.every(
      (entry) =>
        entry.owner.context === context &&
        entry.owner.parent === entry.parent &&
        entry.owner.state !== "cleaning" &&
        entry.owner.state !== "destroyed" &&
        !entry.signal.aborted,
    ) &&
    range.source === source &&
    range.output === output &&
    range.revision === revision &&
    range.segments === segments &&
    nativeLayoutRangesBySource.get(source) === range &&
    nativeLayoutRangesByOutput.get(output) === range
  );
}

/** @internal Replace the produced parts after an issuer-owned update advances its revision. */
export function replaceNativeLayoutRange(
  range: NativeDOMRange,
  output: Node,
  parts: readonly Rendered[],
  revision: number,
  segments?: readonly NativeDOMSegment[],
): void {
  range.owner.assertActive();

  if (!Number.isSafeInteger(revision) || revision <= range.revision)
    throw new RenderFault(
      "native-range",
      "A native range update must advance its current revision",
    );

  if (typeof output !== "object" || output === null || !Array.isArray(parts))
    throw new RenderFault(
      "native-range",
      "A native range update requires its actual output and parts",
    );

  const collision = nativeLayoutRangesByOutput.get(output);

  if (collision && collision !== range)
    throw new RenderFault("native-range", "A native output cannot identify two logical ranges");

  const mutable = range as MutableNativeDOMRange;
  const priorOutput = mutable.output;
  const priorRevision = mutable.revision;
  const priorSegments = mutable.segments;
  const physicalFrame = nativeRangeMoveFrameFor(range);
  const nextSegments =
    segments === undefined || (segments === priorSegments && physicalFrame)
      ? priorSegments
      : checkedNativeSegments(segments);

  if (nativeLayoutRangesByOutput.get(priorOutput) === range)
    nativeLayoutRangesByOutput.delete(priorOutput);

  if (priorOutput !== output) claimedRangeSegmentsByOutput.delete(priorOutput);
  mutable.output = output;
  mutable.parts = [...parts];
  mutable.revision = revision;
  mutable.segments = nextSegments;

  if (physicalFrame && priorOutput === output && nextSegments === priorSegments) {
    for (
      let frame: NativeRangeMoveFrame | undefined = physicalFrame;
      frame;
      frame = frame.previous
    ) {
      if (
        frame.range === range &&
        frame.owner === range.owner &&
        frame.source === range.source &&
        frame.output === output &&
        frame.revision === priorRevision &&
        frame.segments === priorSegments
      )
        frame.revision = revision;
    }
  }

  updateNativeRangeSegmentStarts(range, mutable.segments, priorSegments);
  nativeLayoutRangesByOutput.set(output, range);
  claimedRangeSegmentsByOutput.set(output, range.segments);
  claimedRangeSegmentsExplicit.add(output);

  for (const segment of range.segments)
    claimedSegmentStarts.set(segment.start as Comment, { end: segment.end as Comment, output });

  refreshNativeTableLayouts(range);
}

/** @internal Adopt an already installed multi-segment range without initial DOM writes. */
export function adoptNativeLayoutRange(
  range: NativeDOMRange,
  segments: readonly NativeDOMSegment[],
  originatingState?: NativeTableLayoutState,
): void {
  range.owner.assertActive();
  const mutable = range as MutableNativeDOMRange;
  const priorSegments = mutable.segments;

  mutable.segments = checkedNativeSegments(segments);
  advanceNativeRangeFrames(range, priorSegments);
  updateNativeRangeSegmentStarts(range, mutable.segments, priorSegments);
  claimedRangeSegmentsByOutput.set(range.output, range.segments);
  claimedRangeSegmentsExplicit.add(range.output);

  for (const segment of range.segments)
    claimedSegmentStarts.set(segment.start as Comment, {
      end: segment.end as Comment,
      output: range.output,
    });

  refreshNativeTableLayouts(range, originatingState);
}

/** @internal Move the existing physical segments while preserving their node identities. */
export function moveNativeLayoutRange(
  range: NativeDOMRange,
  parent: Node,
  before?: Node,
  isCurrent?: () => boolean,
  keepAdjacent = false,
): void {
  range.owner.assertActive();
  const scheduler = range.owner.context.scheduler;
  const mutation = { owner: range.owner, range, parent, before };

  beginNativeMutation(scheduler, mutation);

  try {
    const checkpoint = captureNativeRangeCheckpoint(range);
    const moveIsCurrent = () =>
      isCurrent?.() !== false && nativeRangeCheckpointIsCurrent(checkpoint);

    if (!moveIsCurrent()) return;

    if (!isNativeNode(parent) || (before !== undefined && before.parentNode !== parent))
      throw new RenderFault(
        "native-range",
        "A native range move requires its actual destination parent",
      );

    const projection = nativeRangeProjectionNodes(range);
    const nodes = projection.flatMap((segment) => [...segment]);

    if (before && nodes.includes(before))
      throw new RenderFault("native-range", "A native range cannot be inserted inside itself");

    const document = parent.nodeType === 9 ? (parent as Document) : parent.ownerDocument;

    if (!document)
      throw new RenderFault("native-range", "A native range destination has no creation document");

    withNativeRangeMoveFrame(range, () => {
      // A held frame can project nodes from an earlier placement. Prove every
      // live edge here, and leave nested range validation and rebasing below.
      const adjacent =
        keepAdjacent &&
        before !== undefined &&
        projection.length === 1 &&
        range.segments.length === 1 &&
        range.occurrence === "structure" &&
        range.segments[0]!.parent === parent &&
        nodes[0] === range.segments[0]!.start &&
        nodes.at(-1) === range.segments[0]!.end &&
        nodes.every(
          (node, index) =>
            node.parentNode === parent && node.nextSibling === (nodes[index + 1] ?? before),
        );

      if (keepAdjacent && !moveIsCurrent()) return;

      const staging = adjacent ? undefined : document.createDocumentFragment();

      for (const node of nodes) {
        if (staging) staging.appendChild(node);
        if (!moveIsCurrent()) return;
      }

      if (staging) parent.insertBefore(staging, before ?? null);
      if (!moveIsCurrent()) return;

      const mutable = range as MutableNativeDOMRange;
      const priorSegments = range.segments;

      mutable.segments = Object.freeze(priorSegments.map((segment) => ({ ...segment, parent })));
      advanceNativeRangeFrames(range, priorSegments);
      updateNativeRangeSegmentStarts(range, mutable.segments, priorSegments);
      claimedRangeSegmentsByOutput.set(range.output, mutable.segments);
      rebaseMovedRangeAssociations(nodes);
    });
  } finally {
    finishNativeMutation(scheduler, mutation);
  }
}

/** @internal Park the existing physical segments in an actual detached fragment. */
export function parkNativeLayoutRange(range: NativeDOMRange, fragment: DocumentFragment): void {
  moveNativeLayoutRange(range, fragment);
}

/** @internal Remove physical segments without disposing their actual Owner or ComponentInstance. */
export function removeNativeLayoutRange(range: NativeDOMRange): void {
  range.owner.assertActive();
  for (const node of nativeLayoutRangeNodes(range)) node.parentNode?.removeChild(node);
  const mutable = range as MutableNativeDOMRange;

  updateNativeRangeSegmentStarts(range, []);
  mutable.segments = Object.freeze([]);
  claimedRangeSegmentsByOutput.set(range.output, mutable.segments);
}

export { defineComponent, dynamic } from "./components.ts";
export type {
  CallerProps,
  Component,
  ComponentFactory,
  ComponentOptions,
  ComponentProps,
  Dynamic,
  PropSchema,
} from "./components.ts";
export { component, componentItem, region } from "./structure.ts";

/** Create a stable text node with synchronously observed contents. */
export function text(owner: Owner, read: () => unknown): Text {
  if (owner.context.target === "server") return serverText(owner, read) as unknown as Text;

  const node = ownerCreationDocument(owner).createTextNode("");

  owner.nodes.add(node);

  owner.context.scheduler.render(owner, () => {
    const value = read();

    if (isNonNullObject(value)) {
      throw new RenderFault(
        "render-value",
        "Read reactive values explicitly; objects are not text children",
      );
    }

    node.data =
      value === null || value === undefined || typeof value === "boolean" ? "" : String(value);
  });

  return node;
}

/**
 * Observe one child expression without converting native nodes to strings.
 * Nested arrays are flattened into the stable comment range. Unchanged native
 * siblings stay installed, and consumed fragments retain their complete ranges.
 */
export function child(owner: Owner, read: () => unknown): DocumentFragment {
  if (owner.context.target === "server")
    return serverChild(owner, read) as unknown as DocumentFragment;

  const document = ownerCreationDocument(owner);
  const fragment = document.createDocumentFragment();
  const start = document.createComment("hesperia");
  const end = document.createComment("/hesperia");

  owner.nodes.add(start);

  owner.nodes.add(end);

  fragment.append(start, end);

  const source = {};
  const nativeRange = registerNativeLayoutRange(owner, source, fragment, [], undefined, undefined, [
    { ordinal: 0, parent: fragment, start, end },
  ]);

  runtimeChild(owner, read, start, end, documentChildHost(owner), undefined, (parts) =>
    publishDocumentChildRange(owner, nativeRange, parts),
  );

  return fragment;
}

function documentChildHost(owner: Owner): ChildHost<Node> {
  const fragments = new WeakMap<Node, ChildPart<Node>>();

  return {
    isHandle: (value): value is Node =>
      typeof value === "object" && value !== null && "nodeType" in value,
    scalar: (value, previous) => {
      const scalar =
        previous && typeof previous.value !== "object"
          ? (previous.nodes[0] as Text)
          : ownerCreationDocument(owner).createTextNode("");

      scalar.data = String(value);
      return { value, nodes: [scalar] };
    },
    describe: (value) => {
      const nativePrior =
        value.nodeType === 8 ? nativeRangeStarts.get(value as Comment) : undefined;
      const claimedPrior =
        value.nodeType === 8
          ? (claimedSegmentStarts.get(value as Comment) ?? claimedRangeStarts.get(value as Comment))
          : undefined;
      const logical =
        nativePrior?.range.output ??
        claimedPrior?.output ??
        claimedNativeOutputs.get(value) ??
        value;
      const nativeRange = nativeLayoutRangeFor(logical);

      if (nativeRange) {
        const segments = nativeRange.segments.map(({ parent, start, end }) => ({
          parent,
          start,
          end,
        }));
        const single =
          segments.length === 1 ? ([segments[0]!.start, segments[0]!.end] as const) : undefined;

        return {
          value: logical,
          nodes: nativeLayoutRangeNodes(nativeRange),
          range: single,
          segments,
          nativeRange,
        };
      }

      const viewSegments = nativeLayoutSegmentsForOutput(logical);

      if (viewSegments) {
        const segments = viewSegments.map(({ parent, start, end }) => ({ parent, start, end }));
        const single =
          segments.length === 1 ? ([segments[0]!.start, segments[0]!.end] as const) : undefined;

        return {
          value: logical,
          nodes: viewSegments.flatMap(nativeSegmentNodes),
          range: single,
          segments,
        };
      }

      const range = claimedRangeOutputs.get(logical);

      if (range) return { value: logical, nodes: claimedRangeNodes(range), range };

      if (value.nodeType !== 11) return { value, nodes: [value] };

      const known = fragments.get(value);

      if (known) return known;

      const document = value.ownerDocument ?? ownerCreationDocument(owner);
      const first = document.createComment("children");
      const last = document.createComment("/children");

      value.insertBefore(first, value.firstChild);

      value.appendChild(last);

      const nativeSegments: readonly NativeDOMSegment[] = [
        { ordinal: 0, parent: value, start: first, end: last },
      ];
      const part: ChildPart<Node> = {
        value,
        nodes: [...value.childNodes],
        range: [first, last],
        segments: [{ parent: value, start: first, end: last }],
      };

      part.nativeRange = registerNativeLayoutRange(
        owner,
        part,
        value,
        part.nodes.slice(1, -1),
        undefined,
        undefined,
        nativeSegments,
      );

      fragments.set(value, part);

      return part;
    },
    parent: (handle) => handle.parentNode ?? undefined,
    nextSibling: (handle) => handle.nextSibling ?? undefined,
    insert: (parent, handle, before) => parent.insertBefore(handle, before ?? null),
    detach: (handle) => {
      handle.parentNode?.removeChild(handle);
    },
    park: (part, nodes) => {
      if (typeof part.value !== "object") return;

      if (part.nativeRange && isNativeNode(part.value) && part.value.nodeType === 11) {
        parkNativeLayoutRange(part.nativeRange, part.value as DocumentFragment);
        return;
      }

      for (const node of nodes) part.value.appendChild(node);
    },
  };
}

/** @internal One retained scalar, native handle, or consumed native fragment range. */
export interface ChildPart<Handle extends object> {
  readonly value: Handle | string | number;
  nodes: Handle[];
  readonly range?: readonly [Handle, Handle];
  segments?: readonly { readonly parent: Handle; readonly start: Handle; readonly end: Handle }[];
  nativeRange?: NativeDOMRange;
}

/** @internal Native operations beneath the existing child-expression reconciliation. */
export interface ChildHost<Handle extends object> {
  isHandle(value: unknown): value is Handle;

  scalar(value: string | number, previous?: ChildPart<Handle>): ChildPart<Handle>;

  describe(handle: Handle): ChildPart<Handle>;

  parent(handle: Handle): Handle | undefined;

  nextSibling(handle: Handle): Handle | undefined;

  insert(parent: Handle, handle: Handle, before?: Handle): void;

  detach(handle: Handle): void;

  park(part: ChildPart<Handle>, nodes: readonly Handle[]): void;
}

function retainedDocumentChildNodes(
  range: NativeDOMRange,
  parts: readonly ChildPart<Node>[],
): Node[] | undefined {
  if (
    parts.length === 0 ||
    parts.length !== range.parts.length ||
    range.segments.length !== 1 ||
    nativeLayoutRangesBySource.get(range.source) !== range ||
    nativeLayoutRangesByOutput.get(range.output) !== range ||
    nativeTableLayoutsByRange.get(range)?.size ||
    nativeRangeMoveFrames.has(range)
  )
    return undefined;

  const segment = range.segments[0]!;

  if (segment.start.parentNode !== segment.parent || segment.end.parentNode !== segment.parent)
    return undefined;

  const nodes: Node[] = [];
  let cursor = segment.start.nextSibling;

  for (const [index, part] of parts.entries()) {
    if (
      !cursor ||
      cursor === segment.end ||
      part.range ||
      part.segments ||
      part.nodes.length !== 1 ||
      part.nodes[0] !== cursor ||
      range.parts[index] !== cursor
    )
      return undefined;

    nodes.push(cursor);
    cursor = cursor.nextSibling;
  }

  return cursor === segment.end ? nodes : undefined;
}

function publishDocumentChildRange(
  owner: Owner,
  range: NativeDOMRange,
  parts: readonly ChildPart<Node>[],
): void {
  const retained = owner === range.owner && retainedDocumentChildNodes(range, parts);

  if (retained) {
    range.owner.assertActive();

    const scheduler = owner.context.scheduler;
    const mutation = { owner, range };

    beginNativeMutation(scheduler, mutation);

    try {
      rebaseMovedRangeAssociations(retained);
      replaceNativeLayoutRange(range, range.output, retained, range.revision + 1, range.segments);
    } finally {
      finishNativeMutation(scheduler, mutation);
    }

    return;
  }

  const prepared = ownerCreationDocument(owner).createDocumentFragment();
  const layoutParts: Rendered[] = [];

  for (const part of parts) {
    if (typeof part.value === "object") {
      append(prepared, part.value, prepared.ownerDocument, owner);
      layoutParts.push(part.value);
    } else {
      for (const node of part.nodes) {
        append(prepared, node, prepared.ownerDocument, owner);
        layoutParts.push(node);
      }
    }
  }

  publishNativeLayoutRange(range, prepared, layoutParts, range.revision + 1);
}

/**
 * @internal Reconcile one expression using target-native output operations.
 * An adoption seed describes installed output without mutating it. Its native
 * cleanup becomes eligible only after the owning claim commits.
 */
export function runtimeChild<Handle extends object>(
  owner: Owner<RuntimeServices>,
  read: () => unknown,
  start: Handle,
  end: Handle,
  host: ChildHost<Handle>,
  adopt?: (values: readonly (Handle | string | number)[]) => readonly ChildPart<Handle>[],
  publish?: (parts: readonly ChildPart<Handle>[]) => void,
): void {
  let installed: ChildPart<Handle>[] = [];

  const nodesOf = (part: ChildPart<Handle>): Handle[] => {
    const segments = part.segments;

    if (segments?.length) {
      const nodes: Handle[] = [];

      for (const segment of segments) {
        if (host.parent(segment.start) !== segment.parent) return part.nodes;
        let node: Handle | undefined = segment.start;

        while (node) {
          nodes.push(node);
          if (node === segment.end) break;
          node = host.nextSibling(node);
        }

        if (nodes.at(-1) !== segment.end) return part.nodes;
      }

      part.nodes = nodes;
      return part.nodes;
    }

    const range = part.range;

    if (range && host.parent(range[0])) {
      const nodes: Handle[] = [];
      let node: Handle | undefined = range[0];

      while (node) {
        nodes.push(node);

        if (node === range[1]) break;

        node = host.nextSibling(node);
      }

      part.nodes = nodes;
    }

    return part.nodes;
  };

  const readValues = (): (Handle | string | number)[] => {
    const values: (Handle | string | number)[] = [];
    const arrays = new Set<unknown>();

    const collect = (value: unknown): void => {
      if (value == null || typeof value === "boolean") return;

      if (Array.isArray(value) && !arrays.has(value)) {
        arrays.add(value);

        for (const nested of value) collect(nested);

        arrays.delete(value);
      } else if (host.isHandle(value)) values.push(value);
      else if (typeof value === "number" || typeof value === "string") values.push(value);
      else
        throw new RenderFault(
          "render-value",
          "A child expression must yield native nodes, primitive values, or arrays of them",
        );
    };

    collect(read());

    return values;
  };
  const reconcile = (): void => {
    const values = readValues();

    const previousParts = installed.map((part) => ({ part, nodes: nodesOf(part) }));
    const next = values.map((value, index) =>
      typeof value === "string" || typeof value === "number"
        ? host.scalar(value, installed[index])
        : host.describe(value),
    );
    const nextNodes = next.flatMap(nodesOf);
    const retained = new Set(nextNodes);

    for (const { part, nodes } of previousParts) {
      if (
        (part.range || part.nativeRange) &&
        typeof part.value === "object" &&
        nodes.every((node) => !retained.has(node))
      ) {
        host.park(part, nodes);
      } else {
        for (const node of nodes) if (!retained.has(node)) host.detach(node);
      }
    }

    if (publish) publish(next);
    else {
      let cursor = host.nextSibling(start);

      for (const node of nextNodes) {
        if (cursor === node) cursor = host.nextSibling(cursor);
        else {
          const parent = host.parent(end);

          if (parent) host.insert(parent, node, cursor ?? end);
        }
      }
    }

    installed = next;
  };
  const activation = adopt && isDocumentOwner(owner) ? pendingScalarActivation(owner) : undefined;
  let committed = !adopt;

  if (adopt) {
    owner.onCommit(() => {
      committed = true;
    });

    owner.context.scheduler.adopt(
      owner,
      () => {
        installed = [...adopt(readValues())];
      },
      reconcile,
      true,
    );
  } else owner.context.scheduler.render(owner, reconcile, true);

  owner.onRelease(() => {
    if (!committed || (activation && !activation.committed)) return;

    for (const node of installed.flatMap(nodesOf)) host.detach(node);
  });
}

/** Assign one native attribute or property from an observed authored expression. */
export function attribute(
  owner: Owner,
  node: Element,
  name: string,
  read: () => unknown,
  adopted = false,
): void {
  if (!usesOwnedSourceAttribute(node, name)) {
    const write = () => setAttribute(node, name, read());

    if (adopted) owner.context.scheduler.adopt(owner, read, write);
    else owner.context.scheduler.render(owner, write);

    return;
  }

  const document = owner.context.document;
  let ownedURLs = new Map<Blob, OwnedObjectURL>();

  const release = (entry: OwnedObjectURL): void => entry.release();

  const write = () => {
    const nextURLs = new Map<Blob, OwnedObjectURL>();
    const created: OwnedObjectURL[] = [];

    const objectURL = (blob: Blob): string => {
      const entry =
        nextURLs.get(blob) ?? ownedURLs.get(blob) ?? createOwnedObjectURL(document, blob);

      if (!nextURLs.has(blob) && !ownedURLs.has(blob)) created.push(entry);

      nextURLs.set(blob, entry);

      return entry.url;
    };

    let value = read();

    try {
      if (name === "src" && isBlob(document, value)) {
        if (node.localName === "script")
          throw new RenderFault(
            "blob-source",
            "A Blob source cannot be assigned to an executable element",
          );

        value = objectURL(value);
      } else if (name === "poster" && node.localName === "video" && isBlob(document, value)) {
        value = objectURL(value);
      } else if (name === "srcset" && Array.isArray(value)) {
        value = value
          .map((candidate) => {
            if (!Array.isArray(candidate) || candidate.length !== 2) {
              throw new RenderFault(
                "srcset-value",
                "Each structured srcset candidate must be a [source, descriptor] pair",
              );
            }

            const source: unknown = candidate[0];
            const descriptor: unknown = candidate[1];

            if (typeof descriptor !== "string") {
              throw new RenderFault("srcset-value", "A srcset descriptor must be a string");
            }

            if (isBlob(document, source)) return `${objectURL(source)} ${descriptor}`;

            if (typeof source === "string") return `${source} ${descriptor}`;

            throw new RenderFault("srcset-value", "A srcset source must be a Blob or URL string");
          })
          .join(", ");
      }

      setAttribute(node, name, value);
    } catch (error) {
      for (const entry of created) {
        try {
          release(entry);
        } catch {
          // Preserve the failed update; the old DOM value and its lease remain current.
        }
      }

      throw error;
    }

    const previousURLs = ownedURLs;

    ownedURLs = nextURLs;

    for (const [blob, entry] of previousURLs) {
      if (!nextURLs.has(blob)) release(entry);
    }
  };

  if (adopted) owner.context.scheduler.adopt(owner, read, write);
  else owner.context.scheduler.render(owner, write);

  owner.onRelease(() => {
    for (const entry of ownedURLs.values()) release(entry);

    ownedURLs.clear();
  });
}

function usesOwnedSourceAttribute(node: Element, name: string): boolean {
  return (
    node.namespaceURI === HTML_NAMESPACE &&
    (name === "src" || name === "srcset" || (name === "poster" && node.localName === "video"))
  );
}

function isBlob(document: Document, value: unknown): value is Blob {
  if (typeof value !== "object" || value === null) return false;

  const BlobConstructor = document.defaultView?.Blob;

  if (typeof BlobConstructor === "function" && value instanceof BlobConstructor) return true;

  const knownConstructors = [
    BlobConstructor,
    typeof globalThis.Blob === "function" ? globalThis.Blob : undefined,
  ];

  for (const constructor of knownConstructors) {
    if (typeof constructor !== "function") continue;

    const size = Object.getOwnPropertyDescriptor(constructor.prototype, "size")?.get;

    if (!size) continue;

    try {
      size.call(value);

      return true;
    } catch {}
  }

  return false;
}

function createOwnedObjectURL(document: Document, blob: Blob): OwnedObjectURL {
  const url = document.defaultView?.URL;

  if (
    !url ||
    typeof url.createObjectURL !== "function" ||
    typeof url.revokeObjectURL !== "function"
  )
    throw new RenderFault("blob-url", "This document cannot create and release Blob object URLs");

  const value = url.createObjectURL(blob);

  return { url: value, release: () => url.revokeObjectURL(value) };
}

function needsOwnedSourceAttribute(node: Element, name: string, value: unknown): boolean {
  if (node.namespaceURI !== HTML_NAMESPACE) return false;

  if (name === "src" && isBlob(node.ownerDocument, value)) return true;

  if (name === "poster" && node.localName === "video" && isBlob(node.ownerDocument, value))
    return true;

  return name === "srcset" && Array.isArray(value);
}

function nativeTextContentValue(value: unknown): string {
  if (value === null || value === undefined) return "";

  return `${value as string | number | bigint | boolean | object}`;
}

function setAttribute(node: Element, name: string, value: unknown): void {
  if (name === "className") name = "class";
  else if (
    node.namespaceURI === HTML_NAMESPACE &&
    name === "htmlFor" &&
    (node.localName === "label" || node.localName === "output")
  )
    name = "for";

  if (name === "textContent") {
    node.textContent = value as string | null;
    scalarTextContentWriters.get(node)?.();

    return;
  }

  const attributeName = node.namespaceURI === HTML_NAMESPACE ? name.toLowerCase() : name;

  if (attributeName.startsWith("aria-")) {
    if (value === null || value === undefined) node.removeAttribute(attributeName);
    else node.setAttribute(attributeName, String(value));

    return;
  }

  if (name === "value" || name === "checked" || name === "selected" || name === "muted") {
    Reflect.set(node, name, value ?? (name === "value" ? "" : false));

    return;
  }

  if (value === null || value === undefined || value === false) node.removeAttribute(name);
  else node.setAttribute(name, value === true ? "" : String(value));
}

// A customized built-in can retain its callbacks after losing both its "is"
// attribute and its prototype. Record only ordinary creation without options.
// This compares against the prototype method present at module initialization.
const listCreator =
  typeof globalThis.Element?.prototype.moveBefore === "function" &&
  typeof globalThis.Element.prototype.getAnimations === "function"
    ? globalThis.Document?.prototype.createElement
    : undefined;
const createdListElements = listCreator ? new WeakSet<Node>() : undefined;

/** @internal Fresh list elements created here, excluding claimed and appended inputs. */
export function isCreatedListElement(node: Node): boolean {
  return createdListElements?.has(node) === true;
}

/**
 * Create the actual native element. Dynamic attributes are explicitly marked;
 * event callbacks remain callbacks and are released with their owner.
 */
export function element<K extends keyof HTMLElementTagNameMap>(
  owner: Owner,
  tag: K,
  props?: Record<string, unknown>,
  children?: readonly Rendered[],
): HTMLElementTagNameMap[K];

/**
 * Create a namespace-qualified native element for compiler-validated foreign content.
 * An omitted namespace uses ordinary element creation; an empty string preserves no namespace.
 */
export function element(
  owner: Owner,
  tag: string,
  props?: Record<string, unknown>,
  children?: readonly Rendered[],
  namespace?: string,
): Element;

export function element(
  owner: Owner,
  tag: string,
  props: Record<string, unknown> = {},
  children: readonly Rendered[] = [],
  namespace?: string,
): Element {
  if (owner.context.target === "server")
    return serverElement(owner, tag, props, children, namespace) as unknown as Element;

  owner.assertActive();

  if (EMBEDDED_DOCUMENT_TAGS.has(tag.toLowerCase()))
    throw new RenderFault(
      "embed-required",
      "Use Hesperia's official Embed component from hesperia/embed instead of creating embedded-document elements directly",
    );

  const document = ownerCreationDocument(owner);
  let node: Element;

  if (namespace !== undefined) {
    node = document.createElementNS(namespace, tag);
  } else if (
    (tag === "ul" || tag === "li" || tag === "em") &&
    listCreator !== undefined &&
    document === globalThis.document
  ) {
    const createElement = document.createElement;

    node = Reflect.apply(createElement, document, [tag]);

    if (createElement === listCreator) createdListElements?.add(node);
  } else {
    node = document.createElement(tag);
  }

  owner.nodes.add(node);

  if (node.namespaceURI === HTML_NAMESPACE && node.localName === "template")
    associateTemplateContent(owner, node as HTMLTemplateElement);

  for (const [name, value] of Object.entries(props)) {
    if (name === "key") continue;

    if (name === "bind") {
      if (value !== undefined) attachElementBinding(value as Binding<Element>, owner, node);
    } else if (name.startsWith("on:")) {
      if (value === undefined || value === null) continue;

      const event = name.slice(3);

      if (isDynamic(value)) attachNativeEventListener(owner, node, event, value.read(), value.read);
      else attachNativeEventListener(owner, node, event, value);
    } else if (isDynamic(value)) attribute(owner, node, name, value.read);
    else if (needsOwnedSourceAttribute(node, name, value))
      attribute(owner, node, name, () => value);
    else setAttribute(node, name, value);
  }

  const target =
    node.namespaceURI === HTML_NAMESPACE && node.localName === "template"
      ? (node as HTMLTemplateElement).content
      : node;

  const tableContext = nativeTableContextForElement(node);

  if (tableContext && children.length)
    materializeNativeTableChildren(owner, node, tableContext, children);
  else for (const child of children) append(target, child, target.ownerDocument ?? document);

  if (node.namespaceURI === HTML_NAMESPACE && node.localName === "title")
    registerGenericTitleWriter(owner, node as HTMLTitleElement);

  return node;
}

/**
 * Construct or claim one generated template before evaluating its literal contents.
 * Its real child Owner inherits runtime services while allocating in the actual
 * content document. The enclosing compiled continuation supplies resume authority.
 * @internal
 * @param parent The actual enclosing component or native-factory Owner.
 * @param slot The compiler's stable component occurrence for this template.
 * @param props Authored template properties evaluated before the content factory.
 * @param factory The deferred native factory for the existing ordered children.
 * @param scope The enclosing factory's live capture accessors.
 * @returns The actual template, or its genuine server-native output operation.
 * @throws The original construction or factory failure, with owned cleanup retained.
 */
export function templateElement<Scope extends object>(
  parent: Owner,
  slot: string,
  props: Record<string, unknown>,
  factory: NativeFactory<Scope>,
  scope: NativeScope<Scope>,
): HTMLTemplateElement {
  parent.assertActive();

  if (!slot.startsWith("component:") || slot.length === "component:".length)
    throw new RenderFault(
      "template-occurrence",
      "A generated template requires its component slot",
    );

  const identity = `${parent.identity}/${slot}/single`;
  const owner = isClaiming(parent)
    ? claimNativeOwner(parent, identity)
    : new Owner(parent.context, parent, identity);
  const occurrence = slot.slice("component:".length);
  const render = (): Rendered =>
    runRenderContext(owner, () => runComponentBody(() => factory(owner, scope)));

  try {
    bindNativeChildSourceOwner(owner, parent, factory);

    if (owner.context.target === "server") {
      const output = serverTemplateElement(owner, occurrence, props, render);

      owner.executingBody = false;

      return output as unknown as HTMLTemplateElement;
    }

    const claiming = isClaiming(owner);
    const template = keyedElement(owner, occurrence, "template", props) as HTMLTemplateElement;

    installTemplateCreationDocument(owner, template);
    const contents = render();

    if (!claiming) append(template.content, contents, template.content.ownerDocument, owner);

    owner.executingBody = false;

    return template;
  } catch (error) {
    owner.executingBody = false;

    disposeOwnerSyncPreservingFailure(owner, error);

    throw error;
  }
}

/** Generated native occurrence with a stable response marker for server resumption. */
export function keyedElement(
  owner: Owner,
  occurrence: string,
  tag: string,
  props: Record<string, unknown> = {},
  children: readonly Rendered[] = [],
  namespace?: string,
): Element {
  if (owner.context.target === "server")
    return serverElement(owner, tag, props, children, namespace, occurrence) as unknown as Element;

  if (!isClaiming(owner)) return element(owner, tag, props, children, namespace);

  owner.assertActive();

  const node = claimElement(owner, resumeNodeKey(owner, occurrence));

  for (const [name, value] of Object.entries(props)) {
    if (name === "key") continue;

    if (name === "bind") {
      if (value !== undefined)
        afterClaim(owner, () => attachElementBinding(value as Binding<Element>, owner, node));
    } else if (name.startsWith("on:")) {
      if (value === undefined || value === null) continue;

      afterClaim(owner, () => {
        if (isDynamic(value))
          attachNativeEventListener(owner, node, name.slice(3), value.read(), value.read);
        else attachNativeEventListener(owner, node, name.slice(3), value);
      });
    } else if (isDynamic(value)) attribute(owner, node, name, value.read, true);
  }

  const context = nativeTableContextForElement(node);

  if (context && children.length) materializeNativeTableChildren(owner, node, context, children);

  if (node.namespaceURI === HTML_NAMESPACE && node.localName === "title")
    registerGenericTitleWriter(owner, node as HTMLTitleElement);

  return node;
}

function nativeTableContextForElement(node: Element): NativeTableContext | undefined {
  if (node.namespaceURI !== HTML_NAMESPACE) return undefined;

  switch (node.localName.toLowerCase()) {
    case "table":
      return "table";
    case "thead":
      return "thead";
    case "tbody":
      return "tbody";
    case "tfoot":
      return "tfoot";
    case "tr":
      return "tr";
    case "colgroup":
      return "colgroup";
    default:
      return undefined;
  }
}

function nativeTableElementClassification(
  node: Element,
): NativeTableElementClassification | undefined {
  const name = node.localName.toLowerCase();

  if (name === "template" || name === "style") return "script-supporting";

  if (name === "script" && node.getAttribute("type")?.trim().toLowerCase() === "application/json")
    return "script-supporting";

  if (name === "input" && node.getAttribute("type")?.trim().toLowerCase() === "hidden")
    return "hidden-input";

  return undefined;
}

function normalizedNativeChildren(owner: Owner, children: readonly Rendered[]): Rendered[] {
  if (!Array.isArray(children))
    throw new RenderFault(
      "render-value",
      "A table-related element requires an ordered children array",
    );

  const result: Rendered[] = [];
  const arrays = new Set<unknown>();

  const collect = (value: unknown): void => {
    if (value == null || typeof value === "boolean") return;

    if (Array.isArray(value)) {
      if (arrays.has(value)) return;
      arrays.add(value);
      for (const nested of value) collect(nested);
      arrays.delete(value);
      return;
    }

    if (typeof value === "string" || typeof value === "number") {
      const node = ownerCreationDocument(owner).createTextNode(String(value));

      owner.nodes.add(node);
      result.push(node);
      return;
    }

    if (isNativeNode(value)) {
      result.push(value);
      return;
    }

    throw new RenderFault("render-value", "A table-related child must be a native node or scalar");
  };

  for (const child of children) collect(child);

  return result;
}

function nativeLayoutPartsFromRendered(
  owner: Owner,
  values: readonly Rendered[],
  sourceNodes: Map<object, Node>,
  sourceRanges: Map<object, NativeDOMRange>,
  activeRanges: Set<object>,
): NativeLayoutPart[] {
  const result: NativeLayoutPart[] = [];
  const skippedRangeNodes = new Set<Node>();

  const visit = (value: unknown): void => {
    if (value == null || typeof value === "boolean") return;
    if (isNativeNode(value) && skippedRangeNodes.has(value)) return;

    if (Array.isArray(value)) {
      for (const nested of value) visit(nested);
      return;
    }

    if (typeof value === "string" || typeof value === "number") {
      const node = ownerCreationDocument(owner).createTextNode(String(value));

      owner.nodes.add(node);
      result.push({ kind: "text", source: node, value: node.data });
      sourceNodes.set(node, node);
      return;
    }

    if (!isNativeNode(value))
      throw new RenderFault(
        "table-layout",
        "A table child has no actual native node classification",
      );

    let logical: object = value;

    if (value.nodeType === 8) {
      const nativePrior = nativeRangeStarts.get(value as Comment);
      const claimedPrior =
        claimedSegmentStarts.get(value as Comment) ?? claimedRangeStarts.get(value as Comment);

      if (nativePrior) logical = nativePrior.range.output;
      else if (claimedPrior) logical = claimedPrior.output;
    }

    if (claimedNativeOutputs.has(value)) logical = claimedNativeOutputs.get(value)!;

    const registered = nativeLayoutRangeFor(logical) ?? nativeLayoutRangeFor(value);

    if (registered) {
      if (activeRanges.has(registered.source))
        throw new RenderFault("native-range", "A logical native output cannot contain itself");

      activeRanges.add(registered.source);
      sourceRanges.set(registered.source, registered);
      const children = nativeLayoutPartsFromRendered(
        registered.owner,
        registered.parts,
        sourceNodes,
        sourceRanges,
        activeRanges,
      );

      activeRanges.delete(registered.source);
      for (const node of nativeLayoutRangeNodes(registered)) skippedRangeNodes.add(node);
      result.push({
        kind: "range",
        source: registered.source,
        revision: registered.revision,
        parts: children,
      });
      return;
    }

    if (value.nodeType === 11) {
      const fragmentChildrenSnapshot = [...value.childNodes];

      for (const child of fragmentChildrenSnapshot) visit(child);
      return;
    }

    if (value.nodeType === 3) {
      const text = value as Text;

      result.push({ kind: "text", source: text, value: text.data });
      sourceNodes.set(text, text);
      return;
    }

    if (value.nodeType === 8) {
      const comment = value as Comment;

      result.push({ kind: "comment", source: comment, value: comment.data });
      sourceNodes.set(comment, comment);
      return;
    }

    if (value.nodeType === 1) {
      const element = value as Element;

      result.push({
        kind: "element",
        source: element,
        name: element.localName,
        namespace: element.namespaceURI,
        classification: nativeTableElementClassification(element),
      });
      sourceNodes.set(element, element);
      return;
    }

    result.push({ kind: "opaque", source: value });
    sourceNodes.set(value, value);
  };

  for (const value of values) visit(value);

  return result;
}

function nativeTableRangesInParts(
  parts: readonly NativeLayoutPart[],
  sourceRanges: ReadonlyMap<object, NativeDOMRange>,
  result = new Set<NativeDOMRange>(),
): Set<NativeDOMRange> {
  for (const part of parts) {
    if (part.kind !== "range") continue;
    const range = sourceRanges.get(part.source);

    if (!range)
      throw new RenderFault("native-range", "A table range has no actual native range issuer");

    result.add(range);
    nativeTableRangesInParts(part.parts, sourceRanges, result);
  }

  return result;
}

function setNativeTableDependencies(
  state: NativeTableLayoutState,
  dependencies: Set<NativeDOMRange>,
): void {
  for (const range of state.dependencies) {
    if (state.inflightRanges.has(range)) continue;
    const layouts = nativeTableLayoutsByRange.get(range);

    layouts?.delete(state);
  }

  state.dependencies = dependencies;

  for (const range of dependencies) {
    let layouts = nativeTableLayoutsByRange.get(range);

    if (!layouts) {
      layouts = new Set();
      nativeTableLayoutsByRange.set(range, layouts);
    }

    layouts.add(state);
  }
}

/** @internal Whether this actual logical range currently participates in a DOM table plan. */
export function nativeLayoutHasTable(range: NativeDOMRange): boolean {
  for (const state of nativeTableLayoutsByRange.get(range) ?? [])
    if (nativeTableLayoutsByElement.get(state.parent) === state) return true;

  return false;
}

function refreshNativeTableLayouts(
  range: NativeDOMRange,
  originatingState?: NativeTableLayoutState,
): void {
  for (const state of nativeTableLayoutsByRange.get(range) ?? []) {
    if (state === originatingState || nativeTableLayoutsByElement.get(state.parent) !== state)
      continue;

    state.planRevision++;
    if (state.reconciling) continue;
    materializeNativeTableLayout(state);
  }
}

function tableLayoutState(
  owner: Owner,
  parent: Element,
  context: NativeTableContext,
  children: readonly Rendered[],
): NativeTableLayoutState {
  const existing = nativeTableLayoutsByElement.get(parent);
  const normalized = normalizedNativeChildren(owner, children);

  if (existing) {
    if (existing.owner !== owner || existing.context !== context)
      throw new RenderFault(
        "table-layout",
        "A native table layout changed its actual Owner or context",
      );

    existing.children = normalized;
    existing.planRevision++;
    return existing;
  }

  const state: NativeTableLayoutState = {
    owner,
    parent,
    context,
    children: normalized,
    wrappers: new Map(),
    dependencies: new Set(),
    inflightRanges: new Set(),
    claimPending: isClaiming(owner),
    reconciling: false,
    planRevision: 0,
    pendingBoundaryResets: new Map(),
    pendingRangeCompletions: new Set(),
  };

  nativeTableLayoutsByElement.set(parent, state);

  if (state.claimPending)
    afterClaim(owner, () => {
      state.claimPending = false;
    });

  owner.onRelease(() => {
    setNativeTableDependencies(state, new Set());

    if (nativeTableLayoutsByElement.get(parent) === state)
      nativeTableLayoutsByElement.delete(parent);
  });
  return state;
}

function managedNativeTree(node: Node, managed: ReadonlySet<Node>): boolean {
  if (managed.has(node)) return true;
  if (node.nodeType !== 1) return false;

  const element = node as Element;

  if (
    element.namespaceURI !== HTML_NAMESPACE ||
    (element.localName !== "tbody" && element.localName !== "colgroup") ||
    element.childNodes.length === 0
  )
    return false;

  return [...element.childNodes].every((child) => managedNativeTree(child, managed));
}

interface NativeTableRangeMarkers {
  readonly pairs: Map<number, { readonly start: Comment; readonly end: Comment }>;
  readonly nodes: Set<Comment>;
}

function rangeMarkerPairs(
  range: NativeDOMRange,
  count: number,
  markers: NativeTableRangeMarkers,
): readonly { readonly start: Comment; readonly end: Comment }[] {
  const existing = range.segments;
  const pairs: { start: Comment; end: Comment }[] = [];
  const document = ownerCreationDocument(range.owner);

  for (const [ordinal, segment] of existing.entries()) {
    if (segment.start.nodeType !== 8 || segment.end.nodeType !== 8)
      throw new RenderFault("native-range", "A logical native range requires comment endpoints");

    const pair = { start: segment.start as Comment, end: segment.end as Comment };

    markers.pairs.set(ordinal, pair);
    markers.nodes.add(pair.start);
    markers.nodes.add(pair.end);
  }

  for (let ordinal = 0; ordinal < count; ordinal++) {
    let pair = markers.pairs.get(ordinal);

    if (!pair) {
      const start = document.createComment("hesperia");
      const end = document.createComment("/hesperia");

      range.owner.nodes.add(start);
      range.owner.nodes.add(end);
      pair = { start, end };
      markers.pairs.set(ordinal, pair);
      markers.nodes.add(start);
      markers.nodes.add(end);
    }

    pairs.push(pair);
  }

  return pairs;
}

/** Resolve a logical empty-range boundary through the actual range issuers. */
function nativeTableEmptyInsertionTarget(
  projection: NativeTableRangeProjection,
  rootContainer: Node,
  groupElements: ReadonlyMap<NativeTableGroupToken, Element>,
  placementBySource: ReadonlyMap<object, NativeTablePlacement>,
  sourceNodes: ReadonlyMap<object, Node>,
  sourceRanges: ReadonlyMap<object, NativeDOMRange>,
  projectionBySource: ReadonlyMap<object, NativeTableRangeProjection>,
  plannedSegments?: ReadonlyMap<NativeDOMRange, readonly NativeDOMSegment[]>,
): { readonly container: Node; readonly before: Node | null } {
  const position = projection.emptyPosition;

  if (!position)
    throw new RenderFault(
      "table-layout",
      "An empty range has no planned native insertion position",
    );

  const group = position.groupToken ? groupElements.get(position.groupToken) : undefined;

  if (position.groupToken && !group)
    throw new RenderFault("table-layout", "An empty range lost its actual implied group");

  const container: Node = group ?? rootContainer;
  const physicalSegment = (
    range: NativeDOMRange,
    ordinal: number,
  ): NativeDOMSegment | undefined => {
    const segments =
      plannedSegments === undefined ? range.segments : (plannedSegments.get(range) ?? []);

    return segments.find((segment) => segment.ordinal === ordinal);
  };
  let before: Node | null = null;

  if (position.before) {
    const placement = placementBySource.get(position.before);

    if (placement) {
      const node = sourceNodes.get(position.before);

      if (!node)
        throw new RenderFault(
          "table-layout",
          "An empty range lost its actual source insertion node",
        );

      if (position.groupToken) {
        if (placement.groupToken !== position.groupToken)
          throw new RenderFault(
            "table-layout",
            "An empty range source crossed its actual group boundary",
          );

        before = node;
      } else if (placement.groupToken) before = groupElements.get(placement.groupToken) ?? null;
      else before = node;
    } else {
      const nextProjection = projectionBySource.get(position.before);
      const nextRange = sourceRanges.get(position.before);

      if (!nextProjection || !nextRange)
        throw new RenderFault("table-layout", "An empty range lost its actual next range source");

      const nextSegment =
        nextProjection.segments.find((segment) => segment.groupToken === position.groupToken) ??
        (position.groupToken === null ? nextProjection.segments[0] : undefined);

      if (!nextSegment)
        throw new RenderFault(
          "table-layout",
          "An empty range has no next segment in its planned group",
        );

      const physical = physicalSegment(nextRange, nextSegment.ordinal);

      if (!physical)
        throw new RenderFault("table-layout", "An empty range lost its next issuer-owned segment");

      if (position.groupToken) {
        if (physical.parent !== container)
          throw new RenderFault(
            "table-layout",
            "An empty range next segment has a different actual group",
          );

        before = physical.start;
      } else if (nextSegment.groupToken) before = groupElements.get(nextSegment.groupToken) ?? null;
      else {
        if (physical.parent !== container)
          throw new RenderFault(
            "table-layout",
            "An empty range next segment has a different actual parent",
          );

        before = physical.start;
      }
    }

    if (before === null)
      throw new RenderFault("table-layout", "An empty range lost its actual insertion boundary");
  } else if (projection.parent) {
    const parentProjection = projectionBySource.get(projection.parent);
    const parentRange = sourceRanges.get(projection.parent);

    if (!parentProjection || !parentRange)
      throw new RenderFault("table-layout", "An empty range lost its actual parent projection");

    const parentSegment = [...parentProjection.segments]
      .reverse()
      .find((segment) => segment.groupToken === position.groupToken);

    if (parentSegment) {
      const physical = physicalSegment(parentRange, parentSegment.ordinal);

      if (!physical)
        throw new RenderFault("table-layout", "An empty range lost its actual parent segment");

      if (physical.parent !== container)
        throw new RenderFault(
          "table-layout",
          "An empty range parent segment has a different actual group",
        );

      before = physical.end;
    } else if (parentProjection.segments.length === 0) {
      const parentTarget = nativeTableEmptyInsertionTarget(
        parentProjection,
        rootContainer,
        groupElements,
        placementBySource,
        sourceNodes,
        sourceRanges,
        projectionBySource,
        plannedSegments,
      );

      if (parentTarget.container !== container)
        throw new RenderFault(
          "table-layout",
          "An empty range parent anchor crossed its actual group",
        );

      before = parentTarget.before;
    } else {
      throw new RenderFault("table-layout", "An empty range has no matching actual parent segment");
    }
  }

  if (before !== null && before.parentNode !== container)
    throw new RenderFault(
      "table-layout",
      "An empty range boundary is outside its actual insertion parent",
    );

  return { container, before };
}
function materializeNativeTableChildren(
  owner: Owner,
  parent: Element,
  context: NativeTableContext,
  children: readonly Rendered[],
): void {
  const state = tableLayoutState(owner, parent, context, children);

  materializeNativeTableLayout(state);
}

function adoptNativeTableLayout(
  state: NativeTableLayoutState,
  plan: NativeTableLayoutPlan,
  sourceNodes: ReadonlyMap<object, Node>,
  sourceRanges: ReadonlyMap<object, NativeDOMRange>,
  dependencies: Set<NativeDOMRange>,
): void {
  function fail(message: string): never {
    throw new RenderFault("table-layout", message);
  }

  if (plan.ranges.length !== dependencies.size)
    fail("A claimed table plan does not cover every actual source range");

  const groupElements = new Map<NativeTableGroupToken, Element>();
  const groupKeys = new Map<NativeTableGroupToken, string>();
  const sequenceByParent = new Map<Node, Node[]>();
  const rootSequence: Node[] = [];

  sequenceByParent.set(state.parent, rootSequence);
  const sequenceFor = (parent: Node): Node[] => {
    let sequence = sequenceByParent.get(parent);

    if (!sequence) {
      sequence = [];
      sequenceByParent.set(parent, sequence);
    }

    return sequence;
  };

  const usedGroups = new Set<Element>();

  for (const group of plan.groups) {
    if (group.placements.length === 0) fail("A claimed table plan contains an empty implied group");
    let actualGroup: Node | undefined;

    for (const placement of group.placements) {
      const node = sourceNodes.get(placement.part.source);
      const actualParent = node?.parentNode;

      if (!node || !actualParent)
        return fail("A planned table group member has no actual parsed parent");

      if (actualGroup && actualGroup !== actualParent)
        return fail("A planned table group is split across actual parents");

      actualGroup = actualParent;
    }

    if (!actualGroup || actualGroup.nodeType !== 1 || actualGroup.parentNode !== state.parent)
      return fail("An implied table group is not an actual direct child of its native parent");

    const element = actualGroup as Element;

    if (
      element.namespaceURI !== HTML_NAMESPACE ||
      element.localName.toLowerCase() !== group.token.kind ||
      element.ownerDocument !== state.parent.ownerDocument ||
      usedGroups.has(element)
    )
      fail("An implied table group does not match its planned native group identity");

    usedGroups.add(element);
    groupElements.set(group.token, element);
    groupKeys.set(group.token, group.token.kind + ":" + group.token.ordinal.toString(36));
    sequenceFor(element);
  }

  const placementBySource = new Map<object, NativeTablePlacement>();
  const seenNodes = new Set<Node>();
  const emittedGroups = new Set<NativeTableGroupToken>();

  for (const placement of plan.placements) {
    if (placementBySource.has(placement.part.source))
      fail("A claimed table plan repeats a native source");

    placementBySource.set(placement.part.source, placement);
    const node = sourceNodes.get(placement.part.source);

    if (!node || seenNodes.has(node))
      return fail("A claimed table plan lost or reused an actual source node");

    seenNodes.add(node);

    if (placement.groupToken) {
      const group = groupElements.get(placement.groupToken);

      if (!group || node.parentNode !== group)
        return fail("A planned table source is outside its actual implied group");

      if (!emittedGroups.has(placement.groupToken)) {
        rootSequence.push(group);
        emittedGroups.add(placement.groupToken);
      }

      sequenceFor(group).push(node);
    } else {
      if (node.parentNode !== state.parent)
        return fail("A planned direct table source is not an actual child of its native parent");

      rootSequence.push(node);
    }
  }

  if (emittedGroups.size !== groupElements.size)
    fail("A claimed table plan omitted an actual implied group");

  const projectionBySource = new Map<object, NativeTableRangeProjection>();
  const markerNodes = new Set<Node>();

  for (const projection of plan.ranges) {
    if (projectionBySource.has(projection.source))
      fail("A claimed table plan repeats a logical range source");

    projectionBySource.set(projection.source, projection);
    const range = sourceRanges.get(projection.source);

    if (!range || range.revision !== projection.revision)
      return fail("A planned table range has no current actual issuer");

    for (const segment of range.segments) {
      if (
        segment.start.nodeType !== 8 ||
        segment.end.nodeType !== 8 ||
        markerNodes.has(segment.start) ||
        markerNodes.has(segment.end) ||
        segment.start === segment.end
      )
        fail("A claimed table range has reused or non-comment segment markers");

      markerNodes.add(segment.start);
      markerNodes.add(segment.end);
    }
  }

  for (const range of dependencies)
    if (!projectionBySource.has(range.source))
      return fail("A claimed table dependency has no planned source range");

  const insertExpected = (container: Node, node: Node, before: Node | null): void => {
    const sequence = sequenceFor(container);
    const index = before === null ? sequence.length : sequence.indexOf(before);

    if (index < 0)
      return fail("A claimed table range insertion point is outside its actual parent");

    sequence.splice(index, 0, node);
  };

  const nonempty = plan.ranges
    .filter((projection) => projection.segments.length > 0)
    .sort((left, right) => left.depth - right.depth || left.order - right.order);

  for (const projection of nonempty) {
    const range = sourceRanges.get(projection.source)!;

    if (range.segments.length !== projection.segments.length)
      fail("A claimed logical range has a different physical segment count than its table plan");

    for (const projected of projection.segments) {
      const segment = range.segments[projected.ordinal];
      const container = projected.groupToken
        ? groupElements.get(projected.groupToken)
        : state.parent;
      const first = sourceNodes.get(projected.first);
      const last = sourceNodes.get(projected.last);

      if (
        !segment ||
        !container ||
        segment.ordinal !== projected.ordinal ||
        segment.parent !== container ||
        segment.start.parentNode !== container ||
        segment.end.parentNode !== container ||
        !first ||
        !last ||
        first.parentNode !== container ||
        last.parentNode !== container
      )
        return fail(
          "A claimed range segment does not match its planned actual parent and endpoints",
        );

      const sequence = sequenceFor(container);
      const firstIndex = sequence.indexOf(first);
      const lastIndex = sequence.indexOf(last);

      if (firstIndex < 0 || lastIndex < firstIndex)
        return fail("A claimed range segment has reordered or missing source endpoints");

      sequence.splice(firstIndex, 0, segment.start);
      const afterLast = sequence.indexOf(last) + 1;

      sequence.splice(afterLast, 0, segment.end);
    }
  }

  interface EmptyInsertion {
    readonly container: Node;
    readonly before: Node | null;
    readonly projection: NativeTableRangeProjection;
  }
  const emptyInsertions: EmptyInsertion[] = [];

  for (const projection of plan.ranges) {
    if (!projection.emptyPosition) {
      if (projection.segments.length === 0)
        fail("A claimed empty range has no planned insertion position");

      continue;
    }

    const range = sourceRanges.get(projection.source)!;
    const segment = range.segments[0];
    const { container, before } = nativeTableEmptyInsertionTarget(
      projection,
      state.parent,
      groupElements,
      placementBySource,
      sourceNodes,
      sourceRanges,
      projectionBySource,
    );

    if (
      range.segments.length !== 1 ||
      !segment ||
      segment.ordinal !== 0 ||
      segment.parent !== container ||
      segment.start.parentNode !== container ||
      segment.end.parentNode !== container ||
      (before !== null && before.parentNode !== container)
    )
      fail("A claimed empty range has a different actual insertion segment than its table plan");

    emptyInsertions.push({ container, before, projection });
  }

  const emittedEmpty = new Set<NativeTableRangeProjection>();

  for (const entry of emptyInsertions) {
    if (emittedEmpty.has(entry.projection)) continue;
    const bucket = emptyInsertions
      .filter(
        (candidate) => candidate.container === entry.container && candidate.before === entry.before,
      )
      .sort((left, right) => left.projection.order - right.projection.order);
    const bySource = new Map(bucket.map((item) => [item.projection.source, item.projection]));
    const children = new Map<object, NativeTableRangeProjection[]>();
    const roots: NativeTableRangeProjection[] = [];

    for (const item of bucket) {
      const parent = item.projection.parent;

      if (parent && bySource.has(parent)) {
        const nested = children.get(parent) ?? [];

        nested.push(item.projection);
        children.set(parent, nested);
      } else roots.push(item.projection);
    }

    const insertTree = (projection: NativeTableRangeProjection): void => {
      const range = sourceRanges.get(projection.source)!;
      const segment = range.segments[0]!;

      insertExpected(entry.container, segment.start, entry.before);
      emittedEmpty.add(projection);

      for (const child of (children.get(projection.source) ?? []).sort(
        (left, right) => left.order - right.order,
      ))
        insertTree(child);

      insertExpected(entry.container, segment.end, entry.before);
    };

    for (const root of roots) insertTree(root);
  }

  if (emittedEmpty.size !== emptyInsertions.length)
    fail("A claimed empty range has invalid nested insertion order");

  for (const [container, expected] of sequenceByParent) {
    const actual = container.childNodes;

    if (actual.length !== expected.length)
      fail("A claimed table parent has a different child count than its complete native plan");

    for (let index = 0; index < expected.length; index++)
      if (actual[index] !== expected[index])
        fail("A claimed table parent has different native order or range nesting than its plan");
  }

  state.wrappers.clear();
  for (const [token, element] of groupElements) state.wrappers.set(groupKeys.get(token)!, element);
  setNativeTableDependencies(state, dependencies);
}

function materializeNativeTableLayout(state: NativeTableLayoutState): void {
  if (state.reconciling) return;
  state.owner.assertActive();
  const owner = state.owner;
  const context = owner.context;
  const gate = context.executionGate;
  const lineage: { owner: Owner; parent: Owner | null; signal: AbortSignal }[] = [];

  for (let current: Owner | null = owner; current; current = current.parent)
    lineage.push({ owner: current, parent: current.parent, signal: current.signal });

  const tableOwnerIsCurrent = (): boolean =>
    state.owner === owner &&
    owner.context === context &&
    context.executionGate === gate &&
    gate?.open !== false &&
    nativeTableLayoutsByElement.get(state.parent) === state &&
    state.activeSession === session &&
    lineage.every(
      (entry) =>
        entry.owner.context === context &&
        entry.owner.parent === entry.parent &&
        entry.owner.state !== "cleaning" &&
        entry.owner.state !== "destroyed" &&
        !entry.signal.aborted &&
        physicalOwnerAdmissionOpen(entry.owner),
    );
  const scheduler = context.scheduler;
  const mutation = { owner, parent: state.parent, state };
  const session: NativeTableSession = { state, owner, mutation };

  beginNativeMutation(scheduler, mutation);
  state.reconciling = true;
  state.activeSession = session;
  let sessions = activeNativeTableSessions.get(scheduler);

  if (!sessions) {
    sessions = [];
    activeNativeTableSessions.set(scheduler, sessions);
  }

  sessions.push(state);
  const frames: NativeRangeMoveFrame[] = [];
  const heldFrames = new Map<NativeDOMRange, NativeRangeMoveFrame>();
  const markerPools = new Map<NativeDOMRange, NativeTableRangeMarkers>();
  const participatingRanges = state.inflightRanges;

  const materializePass = (planRevision: number): void => {
    const tableIsCurrent = (): boolean =>
      tableOwnerIsCurrent() && state.planRevision === planRevision;
    const sourceNodes = new Map<object, Node>();
    const sourceRanges = new Map<object, NativeDOMRange>();
    const parts = nativeLayoutPartsFromRendered(
      state.owner,
      state.children,
      sourceNodes,
      sourceRanges,
      new Set(),
    );

    let plan: NativeTableLayoutPlan;

    try {
      plan = planTableLayout(state.context, parts);
    } catch (error) {
      if (error instanceof RenderFault) throw error;
      throw new RenderFault(
        "table-layout",
        error instanceof Error ? error.message : "A table child has no admitted native layout",
      );
    }

    const dependencies = nativeTableRangesInParts(parts, sourceRanges);

    if (state.claimPending) {
      adoptNativeTableLayout(state, plan, sourceNodes, sourceRanges, dependencies);
      return;
    }

    for (const range of new Set([...state.dependencies, ...dependencies])) {
      let layouts = nativeTableLayoutsByRange.get(range);

      if (!layouts) {
        layouts = new Set();
        nativeTableLayoutsByRange.set(range, layouts);
      }

      layouts.add(state);
      participatingRanges.add(range);
    }

    retainNativeRangeMoveFrames([...state.dependencies, ...dependencies], frames, heldFrames);
    const managed = new Set<Node>(sourceNodes.values());

    for (const markers of markerPools.values())
      for (const marker of markers.nodes) managed.add(marker);

    for (const range of [...state.dependencies, ...dependencies]) {
      for (const node of nativeLayoutRangeNodes(range)) managed.add(node);
    }

    for (const wrapper of state.wrappers.values()) managed.add(wrapper);

    const tableParentChildrenSnapshot = [...state.parent.childNodes];

    for (const child of tableParentChildrenSnapshot) {
      if (managedNativeTree(child, managed)) continue;
      throw new RenderFault(
        "table-layout",
        "The native table contains a child outside its actual logical layout",
      );
    }

    for (const wrapper of state.wrappers.values()) {
      const wrapperChildrenSnapshot = [...wrapper.childNodes];

      for (const child of wrapperChildrenSnapshot) {
        if (!managedNativeTree(child, managed))
          throw new RenderFault("table-layout", "A native table group contains an untracked child");
      }
    }

    const document = ownerCreationDocument(state.owner);
    const staging = document.createDocumentFragment();
    const groupElements = new Map<NativeTableGroupToken, Element>();
    const emittedGroups = new Set<NativeTableGroupToken>();

    for (const group of plan.groups) {
      const key = group.token.kind + ":" + group.token.ordinal.toString(36);
      let element = state.wrappers.get(key);

      if (!element) {
        element = document.createElement(group.token.kind);
        state.owner.nodes.add(element);
        state.wrappers.set(key, element);
      }

      groupElements.set(group.token, element);
    }

    for (const wrapper of state.wrappers.values()) {
      while (wrapper.firstChild) {
        removeNativeTableChild(context, wrapper, wrapper.firstChild);
        if (!tableIsCurrent()) return;
      }
    }

    const placementBySource = new Map<object, NativeTablePlacement>();

    for (const placement of plan.placements)
      placementBySource.set(placement.part.source, placement);

    const projectionBySource = new Map(
      plan.ranges.map((projection) => [projection.source, projection]),
    );

    for (const placement of plan.placements) {
      const node = sourceNodes.get(placement.part.source);

      if (!node)
        throw new RenderFault("table-layout", "A planned table source has no actual native node");

      const group = placement.groupToken ? groupElements.get(placement.groupToken) : undefined;

      if (placement.groupToken && !group)
        throw new RenderFault("table-layout", "A planned table group has no actual native element");

      if (group) {
        if (!emittedGroups.has(placement.groupToken!)) {
          staging.appendChild(group);
          if (!tableIsCurrent()) return;
          emittedGroups.add(placement.groupToken!);
        }

        group.appendChild(node);
      } else staging.appendChild(node);

      if (!tableIsCurrent()) return;
    }

    const pairsByRange = new Map<
      NativeDOMRange,
      readonly { readonly start: Comment; readonly end: Comment }[]
    >();

    for (const projection of plan.ranges) {
      const range = sourceRanges.get(projection.source);

      if (!range)
        throw new RenderFault(
          "native-range",
          "A planned range has no actual issuer-owned projection",
        );

      let markers = markerPools.get(range);

      if (!markers) {
        markers = { pairs: new Map(), nodes: new Set() };
        markerPools.set(range, markers);
      }

      const pairs = rangeMarkerPairs(range, Math.max(1, projection.segments.length), markers);

      pairsByRange.set(range, pairs);
    }

    const segmentsByRange = new Map<NativeDOMRange, NativeDOMSegment[]>();
    const nonempty = plan.ranges
      .filter((projection) => projection.segments.length > 0)
      .sort((left, right) => left.depth - right.depth || left.order - right.order);

    for (const projection of nonempty) {
      const range = sourceRanges.get(projection.source)!;
      const pairs = pairsByRange.get(range)!;
      const actualSegments: NativeDOMSegment[] = [];

      for (const segment of projection.segments) {
        const group = segment.groupToken ? groupElements.get(segment.groupToken) : undefined;
        const container: Node = group ?? staging;
        const first = sourceNodes.get(segment.first);
        const last = sourceNodes.get(segment.last);
        const pair = pairs[segment.ordinal];

        if (!first || !last || !pair)
          throw new RenderFault("native-range", "A planned range segment has no actual endpoints");

        if (first.parentNode !== container || last.parentNode !== container)
          throw new RenderFault(
            "native-range",
            "A planned segment's nodes do not share its parent",
          );

        container.insertBefore(pair.start, first);
        if (!tableIsCurrent()) return;
        container.insertBefore(pair.end, last.nextSibling);
        if (!tableIsCurrent()) return;
        actualSegments.push({
          ordinal: segment.ordinal,
          parent: container,
          start: pair.start,
          end: pair.end,
        });
      }

      segmentsByRange.set(range, actualSegments);
    }

    interface EmptyInsertion {
      readonly container: Node;
      readonly before: Node | null;
      readonly projection: NativeTableRangeProjection;
    }
    const emptyInsertions: EmptyInsertion[] = [];

    for (const projection of plan.ranges) {
      if (!projection.emptyPosition) continue;
      const { container, before } = nativeTableEmptyInsertionTarget(
        projection,
        staging,
        groupElements,
        placementBySource,
        sourceNodes,
        sourceRanges,
        projectionBySource,
        segmentsByRange,
      );

      emptyInsertions.push({ container, before, projection });
    }

    const bucketFor = (entry: EmptyInsertion, list: EmptyInsertion[]): EmptyInsertion[] => {
      const bucket: EmptyInsertion[] = [];

      for (const candidate of list)
        if (candidate.container === entry.container && candidate.before === entry.before)
          bucket.push(candidate);

      return bucket.sort((left, right) => left.projection.order - right.projection.order);
    };
    const emittedEmpty = new Set<NativeTableRangeProjection>();

    for (const entry of emptyInsertions) {
      if (emittedEmpty.has(entry.projection)) continue;
      const bucket = bucketFor(entry, emptyInsertions);
      const bySource = new Map(bucket.map((item) => [item.projection.source, item.projection]));
      const children = new Map<object, NativeTableRangeProjection[]>();
      const roots: NativeTableRangeProjection[] = [];

      for (const item of bucket) {
        const parent = item.projection.parent;

        if (parent && bySource.has(parent)) {
          const nested = children.get(parent) ?? [];

          nested.push(item.projection);
          children.set(parent, nested);
        } else roots.push(item.projection);
      }

      const insertTree = (projection: NativeTableRangeProjection): boolean => {
        const range = sourceRanges.get(projection.source)!;
        const pair = pairsByRange.get(range)![0]!;

        entry.container.insertBefore(pair.start, entry.before);
        if (!tableIsCurrent()) return false;
        emittedEmpty.add(projection);

        for (const child of (children.get(projection.source) ?? []).sort(
          (left, right) => left.order - right.order,
        ))
          if (!insertTree(child)) return false;

        entry.container.insertBefore(pair.end, entry.before);
        if (!tableIsCurrent()) return false;
        segmentsByRange.set(range, [
          {
            ordinal: 0,
            parent: entry.container,
            start: pair.start,
            end: pair.end,
          },
        ]);
        return true;
      };

      for (const root of roots) if (!insertTree(root)) return;
    }

    while (state.parent.firstChild) {
      state.parent.removeChild(state.parent.firstChild);
      if (!tableIsCurrent()) return;
    }

    state.parent.appendChild(staging);
    if (!tableIsCurrent()) return;

    for (const range of dependencies) {
      const segments = (segmentsByRange.get(range) ?? []).map((segment) =>
        segment.parent === staging ? { ...segment, parent: state.parent } : segment,
      );

      adoptNativeLayoutRange(range, segments, state);
      if (!tableIsCurrent()) return;
    }

    for (const [range, markers] of markerPools) {
      if (
        nativeLayoutRangesBySource.get(range.source) !== range ||
        nativeLayoutRangesByOutput.get(range.output) !== range ||
        nativeRangeMoveFrames.get(range) !== heldFrames.get(range)
      )
        continue;

      const current = new Set(range.segments.flatMap((segment) => [segment.start, segment.end]));

      for (const [ordinal, pair] of markers.pairs) {
        if (!current.has(pair.start) && !current.has(pair.end)) markers.pairs.delete(ordinal);
      }

      const reusable = new Set(
        [...markers.pairs.values()].flatMap((pair) => [pair.start, pair.end]),
      );

      for (const marker of markers.nodes) {
        if (current.has(marker) || reusable.has(marker)) continue;
        marker.parentNode?.removeChild(marker);
        if (!tableIsCurrent()) return;
        range.owner.nodes.delete(marker);
        markers.nodes.delete(marker);
      }
    }

    setNativeTableDependencies(state, dependencies);
  };

  const failures: unknown[] = [];

  try {
    while (true) {
      if (tableOwnerIsCurrent()) {
        try {
          drainNativeRangeStructuralWork(nativeRangeFrameLineage(frames));
        } catch (error) {
          failures.push(error);
          markNativeRangeFrameFailures(frames, error);
        }
      }

      if (state.pendingBoundaryResets.size) {
        const pending = [...state.pendingBoundaryResets.values()];

        state.pendingBoundaryResets.clear();

        for (const resume of pending) {
          try {
            resume();
          } catch (error) {
            failures.push(error);
            markNativeRangeFrameFailures(frames, error);
          }
        }
      }

      if (!tableOwnerIsCurrent()) break;
      const planRevision = state.planRevision;

      try {
        materializePass(planRevision);
      } catch (error) {
        failures.push(error);
        markNativeRangeFrameFailures(frames, error);
      }

      if (failures.length) markNativeRangeFrameFailures(frames, failures[0]);

      if (
        state.planRevision !== planRevision ||
        state.pendingBoundaryResets.size ||
        nativeRangeFrameLineage(frames).some((frame) => frame.pendingStructural.size)
      )
        continue;

      if (failures.length) {
        const aborted = [...state.pendingRangeCompletions];

        state.pendingRangeCompletions.clear();

        for (const completion of aborted) {
          try {
            completion.abort("failed");
          } catch (error) {
            failures.push(error);
            markNativeRangeFrameFailures(frames, error);
          }
        }

        if (
          state.planRevision !== planRevision ||
          state.pendingBoundaryResets.size ||
          nativeRangeFrameLineage(frames).some((frame) => frame.pendingStructural.size) ||
          state.pendingRangeCompletions.size
        )
          continue;

        break;
      }

      const completions = [...state.pendingRangeCompletions];

      state.pendingRangeCompletions.clear();

      for (const completion of completions) {
        if (failures.length) {
          try {
            completion.abort("failed");
          } catch (error) {
            failures.push(error);
            markNativeRangeFrameFailures(frames, error);
          }

          continue;
        }

        if (
          !tableOwnerIsCurrent() ||
          state.planRevision !== planRevision ||
          state.pendingBoundaryResets.size ||
          nativeRangeFrameLineage(frames).some((frame) => frame.pendingStructural.size)
        ) {
          state.pendingRangeCompletions.add(completion);
          continue;
        }

        try {
          if (
            nativeLayoutRangesBySource.get(completion.range.source) === completion.range &&
            nativeLayoutRangesByOutput.get(completion.range.output) === completion.range
          )
            completion.complete(state);
          else completion.abort("retired");
        } catch (error) {
          failures.push(error);
          markNativeRangeFrameFailures(frames, error);
        }
      }

      if (
        state.planRevision === planRevision &&
        !state.pendingBoundaryResets.size &&
        !nativeRangeFrameLineage(frames).some((frame) => frame.pendingStructural.size) &&
        !state.pendingRangeCompletions.size
      )
        break;
    }
  } catch (error) {
    failures.push(error);
    markNativeRangeFrameFailures(frames, error);
  } finally {
    state.reconciling = false;
    if (state.activeSession === session) state.activeSession = undefined;
    const index = sessions.lastIndexOf(state);

    if (index >= 0) sessions.splice(index, 1);
    if (!sessions.length) activeNativeTableSessions.delete(scheduler);

    while (state.pendingRangeCompletions.size) {
      const completions = [...state.pendingRangeCompletions];

      state.pendingRangeCompletions.clear();

      for (const completion of completions) {
        try {
          completion.abort(failures.length ? "failed" : "retired");
        } catch (error) {
          failures.push(error);
          markNativeRangeFrameFailures(frames, error);
        }
      }
    }

    try {
      if (failures.length) markNativeRangeFrameFailures(frames, failures[0]);
      drainNativeRangeStructuralWork(nativeRangeFrameLineage(frames));
    } catch (error) {
      failures.push(error);
      markNativeRangeFrameFailures(frames, error);
    }

    for (const range of participatingRanges) {
      if (!state.dependencies.has(range)) nativeTableLayoutsByRange.get(range)?.delete(state);
    }

    participatingRanges.clear();
    releaseNativeRangeMoveFrames(frames);

    try {
      finishNativeMutation(scheduler, mutation);
    } catch (error) {
      failures.push(error);
      markNativeRangeFrameFailures(frames, error);
    }
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Native table mutation and current-plan drain failed");
}

/**
 * Create a table from its complete authored child sequence.
 *
 * @internal
 * @param owner The component lifetime that owns the table and its generated groups.
 * @param props The authored table properties.
 * @param children The actual ordered child outputs, including issuer-owned ranges.
 * @param impliedTbodyRanges Static compiler hints retained for compatibility and validation.
 * @param occurrence The optional table response address used on the server and during claim.
 * @returns The native table element.
 * @throws {RenderFault} When the static hints are malformed or a child is not admitted in table context.
 */
export function tableElement(
  owner: Owner,
  props: Record<string, unknown>,
  children: readonly Rendered[],
  impliedTbodyRanges: readonly { readonly start: number; readonly end: number }[],
  occurrence?: string,
): HTMLTableElement {
  owner.assertActive();

  if (!Array.isArray(children) || !Array.isArray(impliedTbodyRanges))
    throw new RenderFault("render-value", "Generated table children and hints must be arrays");

  let previousEnd = 0;

  for (const range of impliedTbodyRanges) {
    if (typeof range !== "object" || range === null)
      throw new RenderFault("render-value", "A generated table row range must be an object");

    const { start, end } = range;

    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < previousEnd ||
      start < 0 ||
      end <= start ||
      end > children.length
    )
      throw new RenderFault(
        "render-value",
        "Generated table row ranges must be nonempty ordered slices of the actual children",
      );

    previousEnd = end;
  }

  if (owner.context.target === "server")
    return serverElement(
      owner,
      "table",
      props,
      children,
      undefined,
      occurrence,
    ) as unknown as HTMLTableElement;

  return occurrence === undefined
    ? (element(owner, "table", props, children) as HTMLTableElement)
    : (keyedElement(owner, occurrence, "table", props, children) as HTMLTableElement);
}

/**
 * Render scalar children inside a native HTML text-context parent.
 *
 * The scalar reader subscribes before the parent is created. Parent props still
 * run before the scalar text is installed. Claim adopts the existing parent
 * without an initial child write. A later textContent property write replaces
 * and invalidates the current child output without recreating its anchor.
 *
 * @internal
 * @param owner The component lifetime that owns the native element and text.
 * @param tag The HTML element whose children use scalar text parsing.
 * @param props The authored element properties, applied before child text.
 * @param readParts The generated scalar sequence reader. The helper reads
 *   dynamic parts during rendering or claim tracking; nullish and boolean
 *   values are omitted, and strings and numbers become text.
 * @param occurrence The optional response address used to identify server output
 *   and claim the native parent.
 * @returns The native HTML element.
 * @throws {RenderFault} When a scalar part is not a string or number.
 */
export function scalarElement<K extends "title" | "style" | "script" | "textarea">(
  owner: Owner,
  tag: K,
  props: Record<string, unknown>,
  readParts: () => readonly unknown[],
  occurrence?: string,
): HTMLElementTagNameMap[K] {
  let latestContents = "";

  const readText = (): string => {
    const parts = readParts();

    if (!Array.isArray(parts))
      throw new RenderFault("render-value", "A generated scalar element requires a parts sequence");

    let contents = "";

    for (const part of parts) {
      const value = isDynamic(part) ? part.read() : part;

      if (value === null || value === undefined || typeof value === "boolean") continue;

      if (typeof value !== "string" && typeof value !== "number")
        throw new RenderFault(
          "render-value",
          "Generated scalar element children must be scalar text values",
        );

      contents += String(value);
    }

    latestContents = contents;

    return contents;
  };

  let parent: HTMLElementTagNameMap[K] | undefined;
  let anchor: Text | null = null;
  let prefixNode: Text | null = null;
  let prefix = "";
  let sampledPrefix = "";
  let nativeTextContentReplaced = false;
  let titleOverride: string | undefined;
  let hasTitleOverride = false;
  const claiming = occurrence !== undefined && isClaiming(owner);

  const write = (): void => {
    const sourceContents = readText();
    const contents = tag === "title" && hasTitleOverride ? titleOverride! : sourceContents;
    const renderedContents = tag === "title" && hasTitleOverride ? contents : prefix + contents;

    if (!parent) return;

    if (tag === "title" && prefixNode?.parentNode === parent)
      prefixNode.data = hasTitleOverride ? "" : prefix;

    if (nativeTextContentReplaced) {
      if (anchor && anchor.parentNode !== parent) anchor.data = renderedContents;

      return;
    }

    if (anchor) {
      anchor.data = renderedContents;

      return;
    }

    if (renderedContents === "") return;

    if (prefixNode && prefixNode.parentNode === parent) {
      anchor = parent.ownerDocument.createTextNode(renderedContents);
      owner.nodes.add(anchor);
      parent.appendChild(anchor);

      return;
    }

    if (parent.firstChild) {
      nativeTextContentReplaced = true;

      return;
    }

    anchor = parent.ownerDocument.createTextNode(renderedContents);
    owner.nodes.add(anchor);
    parent.appendChild(anchor);
  };

  if (owner.context.target === "server")
    return serverElement(
      owner,
      tag,
      props,
      [serverText(owner, readText)],
      undefined,
      occurrence,
    ) as unknown as HTMLElementTagNameMap[K];

  if (claiming) owner.context.scheduler.adopt(owner, readText, write);
  else owner.context.scheduler.render(owner, write);

  let hasTextContent = false;
  let hasTextContentSample = false;
  const parentProps: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

  for (const [name, value] of Object.entries(props)) {
    if (name === "textContent") {
      hasTextContent = true;

      parentProps[name] = claiming
        ? dynamic(() => {
            const current = isDynamic(value) ? value.read() : value;

            if (!hasTextContentSample) {
              sampledPrefix = nativeTextContentValue(current);
              hasTextContentSample = true;
            }

            return current;
          })
        : value;
    } else parentProps[name] = value;
  }

  parent =
    occurrence === undefined
      ? element(owner, tag, parentProps)
      : (keyedElement(owner, occurrence, tag, parentProps) as HTMLElementTagNameMap[K]);

  releaseGenericTitleWriter(parent);

  if (claiming) {
    prefix = hasTextContent ? sampledPrefix : "";

    for (const child of parent.childNodes) {
      if (child.nodeType !== 3) continue;

      anchor = child as Text;
      const claimedText = anchor;

      afterClaim(owner, () => owner.nodes.add(claimedText));

      break;
    }
  } else {
    if (hasTextContent) {
      for (const child of parent.childNodes) {
        if (child.nodeType === 3) {
          prefixNode = child as Text;

          break;
        }
      }
    }

    if (latestContents !== "") {
      anchor = parent.ownerDocument.createTextNode(latestContents);
      owner.nodes.add(anchor);
      parent.appendChild(anchor);
    }
  }

  const markNativeTextContentReplacement = (): void => {
    nativeTextContentReplaced = true;
  };

  scalarTextContentWriters.set(parent, markNativeTextContentReplacement);

  const releaseTitleWriter =
    tag === "title" && parent.namespaceURI === HTML_NAMESPACE
      ? registerDocumentTitleWriter({
          element: parent as HTMLTitleElement,
          write(value) {
            hasTitleOverride = value !== undefined;
            titleOverride = value;

            if (nativeTextContentReplaced) return;

            if (prefixNode?.parentNode === parent) prefixNode.data = hasTitleOverride ? "" : prefix;

            const contents = hasTitleOverride ? titleOverride! : prefix + latestContents;

            if (anchor) {
              anchor.data = contents;

              return;
            }

            if (contents === "") return;

            anchor = parent!.ownerDocument.createTextNode(contents);
            owner.nodes.add(anchor);
            parent!.appendChild(anchor);
          },
        })
      : undefined;

  owner.onRelease(() => {
    if (scalarTextContentWriters.get(parent!) === markNativeTextContentReplacement)
      scalarTextContentWriters.delete(parent!);

    releaseTitleWriter?.();
  });

  return parent;
}

/**
 * Render document-title scalar text through its stable parent occurrence.
 *
 * @param owner The component lifetime that owns the title.
 * @param occurrence The response address used on the server and during claim.
 * @param props The authored title properties.
 * @param read The title scalar sequence reader.
 * @returns The native document-title element.
 */
export function keyedTitle(
  owner: Owner,
  occurrence: string,
  props: Record<string, unknown>,
  read: () => readonly unknown[],
): HTMLTitleElement {
  return scalarElement(owner, "title", props, read, occurrence);
}

/** Claim a generated text range without rewriting its initial contents. */
export function keyedText(owner: Owner, occurrence: string, read: () => unknown): Rendered {
  if (owner.context.target === "server") return serverText(owner, read, occurrence);

  if (!isClaiming(owner)) return text(owner, read);

  const range = claimRange(owner, "text", resumeNodeKey(owner, occurrence));
  let node = range.start.nextSibling;

  if (node === range.end) node = null;
  else if (node?.nodeType !== 3 || node.nextSibling !== range.end)
    throw new RenderFault("resume-claim", "A keyed text range has no addressable text node");

  owner.context.scheduler.adopt(owner, read, () => {
    const value = read();

    if ((typeof value === "object" && value !== null) || typeof value === "function")
      throw new RenderFault(
        "render-value",
        "Read reactive values explicitly; objects are not text children",
      );

    const contents =
      value === null || value === undefined || typeof value === "boolean" ? "" : String(value);

    if (node) (node as Text).data = contents;
    else {
      node = range.start.ownerDocument.createTextNode(contents);

      owner.nodes.add(node);

      range.end.parentNode?.insertBefore(node, range.end);
    }
  });

  const output = claimedRangeOutput(range.start, range.end);
  const existing = nativeLayoutRangeFor(output);
  const parent = range.start.parentNode;

  if (!existing && parent && range.end.parentNode === parent)
    registerNativeLayoutRange(owner, output, output, node ? [node] : [], occurrence, undefined, [
      { ordinal: 0, parent, start: range.start, end: range.end },
    ]);

  claimedNativeOutputs.set(node ?? range.start, output);

  return node ?? range.start;
}

/** Claim a generated child range before permitting its later reactive replacements. */
export function keyedChild(owner: Owner, occurrence: string, read: () => unknown): Rendered {
  if (owner.context.target === "server") return serverChild(owner, read, occurrence);

  if (!isClaiming(owner)) return child(owner, read);

  const range = claimRange(owner, "child", resumeNodeKey(owner, occurrence));

  adoptClaimedChild(owner, range, read);

  return range.start;
}

/** @internal Observe an already claimed route outlet without claiming or moving its nodes again. */
export function adoptClaimedChild(
  owner: Owner,
  range: {
    readonly start: Comment;
    readonly end: Comment;
    readonly segments?: readonly NativeDOMSegment[];
  },
  read: () => unknown,
): DocumentFragment {
  const output = claimedRangeOutput(range.start, range.end, range.segments);
  const host = documentChildHost(owner);
  const existing = nativeLayoutRangeFor(output);
  const segments = nativeLayoutSegmentsForOutput(output);

  if (!segments?.length)
    throw new RenderFault("resume-claim", "An adopted child range has no actual segment view");

  const installedNodes = segments.flatMap(nativeSegmentNodes);
  const endpoints = new Set(segments.flatMap((segment) => [segment.start, segment.end]));
  const initialParts = installedNodes.filter((node) => !endpoints.has(node));
  const nativeRange =
    existing ??
    registerNativeLayoutRange(owner, output, output, initialParts, undefined, undefined, segments);

  if (nativeRange.owner !== owner)
    throw new RenderFault("resume-claim", "An adopted range belongs to another actual Owner");

  const activation =
    initialParts.length === 1 && initialParts[0]?.nodeType === 3 && segments.length === 1
      ? pendingScalarActivation(owner)
      : undefined;
  let pending = activation?.writes;
  let sampled: (() => boolean | undefined) | undefined;
  let physicalSeed = false;

  runtimeChild(
    owner,
    () => {
      const value = pending
        ? readClaimedScalarChild(
            owner,
            read,
            activation?.query
              ? "query"
              : (target, store) => matchesPageChannelRead(owner, target, store),
            (current) => {
              sampled = current;
            },
          )
        : read();

      physicalSeed = value === output && !existing && nativeRange.revision === 0;

      return value === output ? nativeRange.parts : value;
    },
    range.start,
    range.end,
    host,
    (values) => {
      const installed = nativeRange.segments.flatMap((segment) =>
        nativeSegmentNodes(segment).slice(1, -1),
      );

      const available = new Set(installed);
      const parts = new Map<Node, ChildPart<Node>>();

      for (const value of values) {
        if (typeof value !== "object") continue;

        // The opening marker already claimed this nested range, including its closing marker.
        if (physicalSeed && parts.has(value)) continue;

        if (value.nodeType === 11 && !claimedRangeOutputs.has(value))
          throw new RenderFault("resume-claim", "An adopted fragment has no recorded native range");

        const part = host.describe(value);

        if (part.nodes.some((node) => !available.has(node)))
          throw new RenderFault(
            "resume-claim",
            "An adopted child is outside its claimed parent range",
          );

        for (const node of part.nodes) parts.set(node, part);
      }

      const seeded: ChildPart<Node>[] = [];
      const seen = new Set<ChildPart<Node>>();

      for (const node of installed) {
        const part = parts.get(node) ?? { value: node, nodes: [node] };

        if (seen.has(part)) continue;

        seeded.push(part);
        seen.add(part);
      }

      const layoutParts: Rendered[] = seeded.flatMap((part) =>
        typeof part.value === "object"
          ? [part.value as Rendered]
          : (part.nodes as unknown as Rendered[]),
      );

      replaceNativeLayoutRange(
        nativeRange,
        output,
        layoutParts,
        nativeRange.revision + 1,
        nativeRange.segments,
      );

      const writes = pending;
      const current = sampled;

      pending = undefined;
      sampled = undefined;
      const scalar = values[0];
      const node = installed[0];

      if (
        writes &&
        current &&
        values.length === 1 &&
        (typeof scalar === "number" || typeof scalar === "string") &&
        installed.length === 1 &&
        node?.nodeType === 3 &&
        nativeRange.segments.length === 1
      ) {
        const text = node as Text;
        const original = text.data;
        const next = String(scalar);

        // Adoption copies the array before track returns. Preserve the original
        // node description until this exact Work has accepted the dependency.
        const part: { value: Node | string | number; nodes: Node[] } = {
          value: text,
          nodes: [text],
        };

        seeded[0] = part;
        const checkpoint = captureNativeRangeCheckpoint(nativeRange);
        const segment = checkpoint.segments[0]!;
        const ownsText = () =>
          nativeRangeCheckpointIsCurrent(checkpoint) &&
          segment.start === range.start &&
          segment.end === range.end &&
          owner.nodes.has(segment.start) &&
          owner.nodes.has(segment.end) &&
          owner.nodes.has(text) &&
          text.parentNode === segment.parent &&
          text.previousSibling === segment.start &&
          text.nextSibling === segment.end;
        const verify = (expected: string) => {
          if (
            owner.state !== "building" ||
            !owner.isDispatchEligible() ||
            !ownsText() ||
            text.data !== expected ||
            !current()
          )
            throw new RenderFault("resume-claim", "The selected scalar text became stale");
        };
        let attempted = false;

        writes.push({
          select() {
            if (current() === undefined) return false;
            verify(original);
            part.value = scalar;
            return true;
          },
          publish() {
            verify(original);
            if (original === next) return;
            attempted = true;
            text.data = next;
            verify(next);
          },
          verifyPublished() {
            verify(next);
          },
          undo() {
            if (attempted && ownsText() && text.data === next) text.data = original;
          },
        });
      }

      return seeded;
    },
    (parts) => publishDocumentChildRange(owner, nativeRange, parts),
  );

  return output;
}

export function append(parent: Node, value: Rendered, document: Document, owner?: Owner): void {
  if (value == null || typeof value === "boolean") return;

  if (Array.isArray(value)) {
    for (const child of value) append(parent, child, document, owner);
  } else if (typeof value === "string" || typeof value === "number") {
    const node = (parent.ownerDocument ?? document).createTextNode(String(value));

    owner?.nodes.add(node);

    parent.appendChild(node);
  } else if (typeof value === "object" && "nodeType" in value) {
    const node = value as Node;
    const claimed =
      (node.nodeType === 8 ? nativeRangeStarts.get(node as Comment)?.range.output : undefined) ??
      (node.nodeType === 8
        ? (claimedSegmentStarts.get(node as Comment) ?? claimedRangeStarts.get(node as Comment))
            ?.output
        : undefined) ??
      claimedNativeOutputs.get(node);
    const logical = claimed ?? node;
    const nativeRange = nativeLayoutRangeFor(logical);
    const range = claimedRangeOutputs.get(logical);

    if (nativeRange) moveNativeLayoutSegments(logical, parent);
    else if (range && claimedRangeSegmentsByOutput.has(logical))
      moveNativeLayoutSegments(logical, parent);
    else if (range) {
      for (const member of claimedRangeNodes(range)) parent.appendChild(member);
    } else {
      const moved = node.nodeType === 11 ? [...node.childNodes] : [node];

      parent.appendChild(node);
      rebaseMovedRangeAssociations(moved);
    }
  } else {
    throw new RenderFault(
      "render-value",
      "Only native nodes and primitive child values can be rendered",
    );
  }
}

/** Browser mount configuration. */
export interface MountOptions {
  /** Explicit application/security descriptor installed before component preparation. */
  readonly dataBinding?: DataBindingBootstrap;
  /** Receives unhandled rendering faults; defaults to throwing. */
  readonly onError?: (error: unknown) => void;
  /** Receives development warnings; defaults to console.warn. */
  readonly warn?: (message: string) => void;
  /** Enable unsafe-operation diagnostics; the development command supplies true. */
  readonly development?: boolean;
}

/** Mounted application lifetime and deterministic effect completion barrier. */
export interface MountedApplication {
  /** Revoke synchronously, remove the application, and join returned cleanup Promises. */
  dispose(reason?: unknown): Promise<void>;

  /** Revoke synchronously and report cleanup failures through the Owner error route. */
  disposeSync(reason?: unknown): void;

  /** Resolve when pending DOM and effect passes have settled. */
  settled(): Promise<void>;
}

/** Internal services and root lifetime shared by a prepared render tree. */
export interface RuntimeRoot {
  readonly context: RuntimeContext;
  readonly owner: Owner;
}

/** A synchronously materialized tree waiting for explicit DOM installation. */
export interface PreparedTree {
  readonly owner: Owner;
  readonly fragment: DocumentFragment;

  install(target: Node): void;

  dispose(reason?: unknown): void;
}

function warningsEnabled(development?: boolean): boolean {
  if (development !== undefined && development !== null) return development;

  if (typeof __HESPERIA_DEV__ === "undefined" || __HESPERIA_DEV__) {
    return true;
  }

  return false;
}

/**
 * Create the same document-scoped root services used by {@link mount}.
 *
 * This is an internal source-level seam for route preparation. It is not
 * exported from the runtime or package entrypoints.
 */
export function createRuntimeRoot(
  container: Element | Document,
  options: Omit<MountOptions, "dataBinding"> = {},
): RuntimeRoot {
  const document = container.nodeType === 9 ? (container as Document) : container.ownerDocument!;
  const context = {
    document,
    container,
    onError:
      options.onError ??
      ((error: unknown) => {
        throw error;
      }),
    warn: warningsEnabled(options.development)
      ? (message: string) => {
          console.warn(message);

          options.warn?.(message);

          const window = document.defaultView;

          if (window)
            window.dispatchEvent(new window.CustomEvent("hesperia:warning", { detail: message }));
        }
      : () => undefined,
    nextGeneration: 0,
  } as RuntimeContext;
  const owner = new Owner(context, null, "root");

  context.scheduler = new Scheduler(owner);

  registerDataBindingRoot(owner, "MountOptions.dataBinding or app.config.ts");
  bindDefaultNativeMetadataProjection(owner);

  return { context, owner };
}

/**
 * Materialize one owner tree in a detached fragment until the caller installs
 * or disposes it. The owner is deliberately supplied by the caller so route
 * candidates can remain in the same logical tree without an extra lifetime.
 */
export function prepareTree(owner: Owner, render: () => Rendered): PreparedTree {
  owner.assertActive();

  if (owner.state !== "building")
    throw new RenderFault("render-state", "Prepared trees require a fresh building owner");

  const fragment = ownerCreationDocument(owner).createDocumentFragment();
  let installed = false;

  try {
    append(fragment, render(), fragment.ownerDocument, owner);
  } catch (error) {
    disposeOwnerSyncPreservingFailure(owner, error);

    throw error;
  }

  return {
    owner,
    fragment,

    install(target) {
      if (installed) throw new RenderFault("render-state", "Prepared tree is already installed");

      owner.assertActive();

      try {
        if (target.nodeType === 9) {
          const document = target as Document;
          const html = fragment.firstChild;

          if (
            fragment.childNodes.length !== 1 ||
            html?.nodeType !== 1 ||
            (html as Element).localName !== "html" ||
            (html as Element).namespaceURI !== "http://www.w3.org/1999/xhtml"
          )
            throw new RenderFault(
              "document-shell",
              "A document shell must render exactly one native HTML root",
            );

          if (document.documentElement) document.replaceChild(html, document.documentElement);
          else document.appendChild(html);
        } else append(target, fragment, fragment.ownerDocument, owner);

        installed = true;

        owner.commit();

        owner.context.scheduler.requestEffects();
      } catch (error) {
        disposeOwnerSyncPreservingFailure(owner, error);

        throw error;
      }
    },

    dispose(reason) {
      owner.disposeSync(reason);
    },
  };
}

function mountedHandle(
  owner: Owner,
  context: RuntimeContext,
  startup: Promise<void> = Promise.resolve(),
): MountedApplication {
  void startup.catch(() => undefined);

  return {
    dispose: (reason) => owner.dispose(reason),
    disposeSync: (reason) => owner.disposeSync(reason),
    settled: () => startup.then(() => context.scheduler.settled()),
  };
}

function installHiddenRange(target: Element, fragment: DocumentFragment, owner: Owner): () => void {
  const document = target.ownerDocument;
  const wrapper =
    target.namespaceURI === "http://www.w3.org/2000/svg"
      ? document.createElementNS(target.namespaceURI, "g")
      : document.createElement("div");

  wrapper.setAttribute("data-hesperia-pending", "");

  wrapper.style.setProperty("display", "none", "important");

  wrapper.appendChild(fragment);

  owner.nodes.add(wrapper);

  target.appendChild(wrapper);

  return () => {
    if (wrapper.parentNode !== target)
      throw new RenderFault("style-target", "The pending mount range left its target Element");

    while (wrapper.firstChild) target.insertBefore(wrapper.firstChild, wrapper);

    target.removeChild(wrapper);

    owner.nodes.delete(wrapper);
  };
}

interface DocumentShell {
  readonly html: HTMLElement;
  readonly head: HTMLHeadElement;
  readonly body: HTMLBodyElement;
  readonly bodyBefore: Node | null;
}

function documentShell(fragment: DocumentFragment): DocumentShell {
  const html = fragment.firstChild;

  if (
    fragment.childNodes.length !== 1 ||
    html?.nodeType !== 1 ||
    (html as Element).localName !== "html" ||
    (html as Element).namespaceURI !== HTML_NAMESPACE
  )
    throw new RenderFault(
      "document-shell",
      "A document shell must render exactly one native HTML root",
    );

  const root = html as HTMLElement;
  const heads = Array.from(root.children).filter((child) => child.localName === "head");
  const bodies = Array.from(root.children).filter((child) => child.localName === "body");

  if (
    heads.length !== 1 ||
    bodies.length !== 1 ||
    heads[0]!.namespaceURI !== HTML_NAMESPACE ||
    bodies[0]!.namespaceURI !== HTML_NAMESPACE
  )
    throw new RenderFault("document-shell", "A Document mount requires one native head and body");

  const body = bodies[0] as HTMLBodyElement;

  return { html: root, head: heads[0] as HTMLHeadElement, body, bodyBefore: body.nextSibling };
}

function installHiddenDocument(document: Document, shell: DocumentShell): () => void {
  const hadStyleAttribute = shell.body.hasAttribute("style");
  const oldDisplay = shell.body.style.getPropertyValue("display");
  const oldPriority = shell.body.style.getPropertyPriority("display");

  shell.body.style.setProperty("display", "none", "important");

  shell.html.removeChild(shell.body);

  if (document.documentElement) document.replaceChild(shell.html, document.documentElement);
  else document.appendChild(shell.html);

  shell.html.insertBefore(
    shell.body,
    shell.bodyBefore?.parentNode === shell.html ? shell.bodyBefore : null,
  );

  return () => {
    if (oldDisplay || oldPriority) shell.body.style.setProperty("display", oldDisplay, oldPriority);
    else shell.body.style.removeProperty("display");

    if (!hadStyleAttribute && shell.body.style.length === 0) shell.body.removeAttribute("style");
  };
}

function reportStylesheetFault(owner: Owner, error: unknown): void {
  try {
    reportFault(owner, error);
  } catch {
    // The CSS error remains the settled() result; the existing fault channel was invoked.
  }
}

function pendingStartup(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
} {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });

  void promise.catch(() => undefined);

  return { promise, resolve, reject };
}

function observeHead(document: Document, changed: () => void): MutationObserver | undefined {
  const Observer = document.defaultView?.MutationObserver;

  if (!Observer) return undefined;

  const observer = new Observer(changed);

  observer.observe(document, { childList: true, subtree: true });

  return observer;
}

function startDirectStyles(
  owner: Owner,
  runtime: InternalStyleRuntime,
  entryId: StyleEntryId,
  reveal: () => void,
  initialHead: HTMLHeadElement,
  initial: TargetEntryPreparation,
): Promise<void> {
  const document = owner.context.document;
  const startup = pendingStartup();
  let currentHead: HTMLHeadElement | null = initialHead;
  let current: TargetEntryPreparation | undefined = initial;
  let complete = false;
  let disposed = false;
  let attemptId = 0;
  let observer: MutationObserver | undefined;

  const fail = (error: unknown): void => {
    if (complete || disposed) return;

    complete = true;

    observer?.disconnect();

    current?.release();

    current = undefined;

    reportStylesheetFault(owner, error);

    startup.reject(error);
  };

  const watch = (attempt: TargetEntryPreparation, head: HTMLHeadElement, id: number): void => {
    void attempt.settled.then(
      () => {
        if (disposed || complete || attempt !== current || id !== attemptId) return;

        if (document.head !== head) {
          restart();

          return;
        }

        try {
          attempt.activate(owner);

          reveal();

          owner.commit();

          owner.context.scheduler.requestEffects();

          complete = true;

          observer?.disconnect();

          startup.resolve();
        } catch (error) {
          fail(error);
        }
      },
      (error: unknown) => {
        if (disposed || complete || attempt !== current || id !== attemptId) return;

        if (document.head !== head) {
          restart();

          return;
        }

        fail(error);
      },
    );
  };

  const restart = (): void => {
    if (disposed || complete) return;

    const nextHead = document.head;

    if (!nextHead || nextHead === currentHead) return;

    const previous = current;

    try {
      currentHead = nextHead;
      current = undefined;

      previous?.release();

      const next = runtime.prepareDirectTarget(entryId, nextHead, { kind: "owner", owner });

      current = next;
      const id = ++attemptId;

      watch(next, nextHead, id);
    } catch (error) {
      fail(error);
    }
  };

  observer = observeHead(document, () => {
    if (document.head !== currentHead) restart();
  });

  owner.onRelease(() => {
    disposed = true;
    attemptId++;

    observer?.disconnect();

    current?.release();

    current = undefined;

    if (!complete) startup.resolve();
  });

  watch(initial, initialHead, ++attemptId);

  return startup.promise;
}

function startDocumentStyles(
  owner: Owner,
  runtime: InternalStyleRuntime,
  compositionId: StyleCompositionId,
  restoreBody: () => void,
): Promise<void> {
  const document = owner.context.document;
  const startup = pendingStartup();
  let currentHead: HTMLHeadElement | null = null;
  let currentLease: PreparedStyleGroupLease | undefined;
  let controller: AbortController | undefined;
  let attemptId = 0;
  let complete = false;
  let disposed = false;
  let observer: MutationObserver | undefined;

  const fail = (error: unknown): void => {
    if (complete || disposed) return;

    complete = true;
    attemptId++;

    controller?.abort(error);

    observer?.disconnect();

    currentLease?.release();

    currentLease = undefined;

    reportStylesheetFault(owner, error);

    startup.reject(error);
  };

  const begin = (head: HTMLHeadElement): void => {
    const id = ++attemptId;
    const nextController = new AbortController();

    controller = nextController;
    currentHead = head;

    void runtime
      .prepareInstalledHead(compositionId, head, nextController.signal, {
        kind: "owner",
        owner,
      })
      .then(
        (lease) => {
          if (disposed || complete || id !== attemptId) {
            lease.release();

            return;
          }

          if (document.head !== head) {
            lease.release();

            restart();

            return;
          }

          currentLease = lease;

          try {
            lease.activate(owner);

            restoreBody();

            owner.commit();

            owner.context.scheduler.requestEffects();

            complete = true;

            observer?.disconnect();

            startup.resolve();
          } catch (error) {
            fail(error);
          }
        },
        (error: unknown) => {
          if (disposed || complete || id !== attemptId) return;

          if (document.head !== head) {
            restart();

            return;
          }

          fail(error);
        },
      );
  };

  const restart = (): void => {
    if (disposed || complete) return;

    const nextHead = document.head;

    if (nextHead === currentHead) return;

    const previousController = controller;
    const previousLease = currentLease;

    controller = undefined;
    currentLease = undefined;

    previousController?.abort(
      new RenderFault("style-composition-superseded", "The installed stylesheet head changed"),
    );

    previousLease?.release();

    currentHead = nextHead;

    if (nextHead) begin(nextHead);
  };

  observer = observeHead(document, restart);

  owner.onRelease(() => {
    disposed = true;
    attemptId++;

    controller?.abort(owner.signal.reason);

    observer?.disconnect();

    currentLease?.release();

    currentLease = undefined;

    if (!complete) startup.resolve();
  });

  const initialHead = document.head;

  if (!initialHead) {
    fail(new RenderFault("style-document-head", "The installed Document shell has no head"));

    return startup.promise;
  }

  begin(initialHead);

  return startup.promise;
}

/** Install a styled Document shell and commit its owners only after installed-head readiness. */
export function installStyledDocument(
  prepared: PreparedTree,
  document: Document,
  runtime: InternalStyleRuntime,
  selection: { readonly compositionId: StyleCompositionId } | { readonly entryId: StyleEntryId },
): Promise<void> {
  const shell = documentShell(prepared.fragment);
  const restoreBody = installHiddenDocument(document, shell);

  if ("compositionId" in selection)
    return startDocumentStyles(prepared.owner, runtime, selection.compositionId, restoreBody);

  const preparation = runtime.prepareDirectTarget(selection.entryId, shell.head, {
    kind: "owner",
    owner: prepared.owner,
  });

  return startDirectStyles(
    prepared.owner,
    runtime,
    selection.entryId,
    restoreBody,
    shell.head,
    preparation,
  );
}

/**
 * Install a compiled browser application into an Element or whole Document.
 *
 * A Document target must render one HTML shell with a native head and body.
 * Styled targets wait for the CSS group in the installed head before revealing
 * content or running initial effects.
 */
export function mount<P>(
  container: Element | Document,
  definition: Component<P>,
  props: CallerProps<P>,
  options: MountOptions = {},
): MountedApplication {
  const { context, owner } = createRuntimeRoot(container, options);

  try {
    installRootProjectPolicy(owner, definition as Component<unknown>);

    bootstrapDataBindingRoot(owner, options.dataBinding);

    const styleBinding = internalStyleBindingFor(definition);

    if (container.nodeType === 9 && styleBinding && !styleBinding.documentCompositionId) {
      throw new RenderFault(
        "style-document-composition",
        "A compiled Document mount requires a generated Document stylesheet composition",
      );
    }

    const prepared = prepareTree(owner, () => {
      const result = instantiateComponent(owner, prepareComponent(definition, props)).output;

      if (result instanceof Promise)
        throw new RenderFault(
          "async-boundary",
          "Root async components require an enclosing boundary",
        );

      return result;
    });

    if (!styleBinding) {
      prepared.install(container);

      return mountedHandle(owner, context);
    }

    if (container.nodeType === 9) {
      return mountedHandle(
        owner,
        context,
        installStyledDocument(prepared, container as Document, styleBinding.runtime, {
          compositionId: styleBinding.documentCompositionId!,
        }),
      );
    }

    const document = context.document;
    const head = document.head;

    if (!head) throw new RenderFault("style-target-head", "The mount target Document has no head");

    const preparation = styleBinding.runtime.prepareDirectTarget(styleBinding.entryId, head, {
      kind: "owner",
      owner,
    });

    if (preparation.ready) {
      owner.onRelease(() => preparation.release());

      preparation.activate(owner);

      prepared.install(container);

      return mountedHandle(owner, context);
    }

    const reveal = installHiddenRange(container as Element, prepared.fragment, owner);

    return mountedHandle(
      owner,
      context,
      startDirectStyles(
        owner,
        styleBinding.runtime,
        styleBinding.entryId,
        reveal,
        head,
        preparation,
      ),
    );
  } catch (error) {
    let cleanupFailure: unknown;
    let cleanupFailed = false;

    try {
      owner.disposeSync(error);
    } catch (failure) {
      cleanupFailure = failure;
      cleanupFailed = true;
    }

    let reportFailure: unknown;
    let reportFailed = false;

    try {
      reportFault(owner, error);
    } catch (failure) {
      reportFailure = failure;
      reportFailed = true;
    }

    if (reportFailed && !cleanupFailed && Object.is(reportFailure, error)) throw reportFailure;

    if (cleanupFailed || reportFailed) {
      const failures: unknown[] = [error];

      if (cleanupFailed) failures.push(cleanupFailure);
      if (reportFailed && !Object.is(reportFailure, error)) failures.push(reportFailure);

      throw new AggregateError(failures, "Mount setup and cleanup reporting failed");
    }
  }

  return mountedHandle(owner, context);
}
