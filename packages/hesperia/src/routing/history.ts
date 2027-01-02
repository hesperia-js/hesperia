import { RenderFault } from "../runtime/owner.ts";
import { isNonNullObject } from "../utils.ts";

/** The history operation used by a route transaction. */
export type HistoryDisposition = "push" | "replace" | "none";

/** Internal record stored in a browser history entry. */
export interface HistoryEntry {
  /** Tracker lease identity that created or adopted this record. */
  readonly trackerId: string;
  /** Identity retained by replace and changed by push. */
  readonly id: number;
  /** Logical physical position used to branch pushes after traversal. */
  readonly position: number;
  /** URL associated with the route transaction or physical entry. */
  readonly url: string;
  /** Author-supplied state, after native structured cloning when read back. */
  readonly state: unknown;
  /** Navigation API state, persisted separately from classic History state. */
  readonly navigationState: unknown;
}

/** Shared internal history operations for generated startup and Router. */
export interface HistoryTracker {
  /** Read the metadata and author state of the current physical entry. */
  read(url?: string, state?: unknown): HistoryEntry | undefined;

  /** Prepare metadata for a write without changing the browser history. */
  create(url: string, state: unknown, disposition: HistoryDisposition): HistoryEntry | undefined;

  /** Apply a prepared write after the route has installed successfully. */
  apply(
    entry: HistoryEntry,
    disposition: HistoryDisposition,
    navigationState?: unknown,
  ): HistoryEntry | undefined;

  /** Capture the physical entry before admission for a History-only document handoff. */
  captureDocumentHandoff(): DocumentHistoryHandoff | undefined;

  /** Replace only the Navigation API state on the current physical entry. */
  updateNavigationState(state: unknown): HistoryEntry | undefined;

  /** Observe author calls to the patched native pushState and replaceState methods. */
  observeNativeWrites(
    observer: (entry: HistoryEntry, disposition: "push" | "replace") => void,
  ): () => void;

  /** Release this caller's lease on the native method patch. */
  release(): void;
}

export interface DocumentHistoryHandoff {
  stage(
    url: string,
    disposition: "push" | "replace",
    navigationState: unknown,
    ownsAdmission: () => boolean,
  ): { readonly entry: HistoryEntry; isCurrent(): boolean } | undefined;
}

interface HistoryEnvelope {
  readonly state: unknown;
  readonly __hesperiaHistory: {
    readonly version: 2;
    readonly trackerId: string;
    readonly id: number;
    readonly position: number;
    readonly origin: string;
    readonly url: string;
    readonly navigationState: unknown;
  };
}

interface WindowRecord {
  tracker?: SharedHistoryTracker;
}

type EntryIdentity = Pick<HistoryEntry, "trackerId" | "id" | "position">;

interface Replacement extends EntryIdentity {
  readonly receiver: symbol;
  readonly firstUrl: string;
  readonly previousUrl: string;
  readonly departed: EntryIdentity | undefined;
}

const windows = new WeakMap<Window, WindowRecord>();
const historyStateGetters = new WeakMap<History, () => unknown>();
const projectedHistory = new WeakSet<History>();
const nativePopStateGetters = new WeakMap<() => unknown, () => unknown>();
const popStateReceivers = new WeakMap<Window, symbol>();
const receivePopState = Symbol.for("hesperia.popstate.receive.v2");
const acquireHistory = Symbol.for("hesperia.history.acquire.v2");

interface PendingReplacementRefusal {
  readonly physical: object;
  readonly candidate: EntryIdentity;
  readonly departed: EntryIdentity;
}

// Only the physical object installed by a tracked replacement can attest
// to earlier URLs. Keep two endpoints, never a chain of entries or payloads.
const replacedUrls = new WeakMap<object, Replacement & { url: string }>();

// An earlier listener can move the live URL before delivery. Key the departure
// by the native object alone. A refusal must also survive.
const departureSources = new WeakMap<
  object,
  { receiver: symbol; entry: (EntryIdentity & { url: string }) | undefined }
>();
const popStateDeliveries = new WeakMap<
  PopStateEvent,
  { receiver: symbol | WeakSet<Window>; physical: unknown; state: unknown }
>();

function readEnvelope(
  value: unknown,
  url: string,
  origin: string,
  requireCurrentUrl = true,
): HistoryEntry | undefined {
  if (!isNonNullObject(value)) return undefined;

  if (
    !Object.prototype.hasOwnProperty.call(value, "__hesperiaHistory") ||
    !Object.prototype.hasOwnProperty.call(value, "state") ||
    Object.getOwnPropertyNames(value).length !== 2
  )
    return undefined;

  const metadata = value.__hesperiaHistory;

  if (!isNonNullObject(metadata)) return undefined;

  if (Object.getOwnPropertyNames(metadata).length !== 7) return undefined;

  const version = metadata.version;
  const trackerId = metadata.trackerId;
  const id = metadata.id;
  const position = metadata.position;
  const entryOrigin = metadata.origin;
  const entryUrl = metadata.url;

  if (
    version !== 2 ||
    typeof trackerId !== "string" ||
    !/^hesperia-history-v2:[a-f0-9]{32}$/.test(trackerId) ||
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    typeof position !== "number" ||
    !Number.isSafeInteger(position) ||
    position < 0 ||
    entryOrigin !== origin ||
    typeof entryUrl !== "string"
  )
    return undefined;

  try {
    const normalizedUrl = new URL(entryUrl).href;

    if (new URL(entryUrl).origin !== origin || (requireCurrentUrl && normalizedUrl !== url))
      return undefined;
  } catch {
    return undefined;
  }

  return {
    trackerId,
    id,
    position,
    url,
    state: value.state,
    navigationState: metadata.navigationState,
  };
}

function envelope(entry: HistoryEntry, origin: string, baseUrl: string): HistoryEnvelope {
  let url = entry.url;

  try {
    url = new URL(entry.url, baseUrl).href;
  } catch {
    // The native method remains responsible for reporting an invalid URL.
  }

  return {
    // Keep author state first. Native structured cloning can execute author
    // getters that make a nested history write before metadata is read.
    state: entry.state,
    __hesperiaHistory: {
      version: 2,
      trackerId: entry.trackerId,
      id: entry.id,
      position: entry.position,
      origin,
      url,
      navigationState: entry.navigationState,
    },
  };
}

function nativeGetter(target: object, property: PropertyKey): (() => unknown) | undefined {
  let prototype = Object.getPrototypeOf(target) as object | null;

  while (prototype) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, property);

    if (descriptor?.get) return descriptor.get as () => unknown;

    prototype = Object.getPrototypeOf(prototype) as object | null;
  }

  return undefined;
}

function tokenFor(window: Window): string {
  const bytes = new Uint8Array(16);

  try {
    window.crypto.getRandomValues(bytes);
  } catch {
    for (let index = 0; index < bytes.length; index++)
      bytes[index] = Math.floor(Math.random() * 256);
  }

  return `hesperia-history-v2:${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function projectState(value: unknown, origin: string, url: string): unknown {
  if (!isNonNullObject(value)) return value;

  const candidate = value as Record<string, unknown>;
  const metadata = candidate.__hesperiaHistory;

  if (!isNonNullObject(metadata) || typeof metadata.origin !== "string") return value;

  const entry = readEnvelope(value, url, origin);

  return entry ? entry.state : value;
}

// The prototype can be shared across Windows. Keep the native getter and the
// dispatch token separate: neither the prototype nor a retained snapshot owns a tracker.
function installPopStateGetter(prototype: object): void {
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "state");

  if (!descriptor?.get || !descriptor.configurable || nativePopStateGetters.has(descriptor.get))
    return;

  Object.defineProperty(prototype, "state", {
    ...descriptor,
    get: projectedPopStateGetter(descriptor.get),
  });
}

function projectedPopStateGetter(native: () => unknown): () => unknown {
  function get(this: PopStateEvent): unknown {
    const saved = popStateDeliveries.get(this);
    let target = this.currentTarget as Window | null;

    // An earlier listener can stop a traversal before our capture. Only use
    // the persistent target for a trusted event with no delivery snapshot.
    if (!target && !saved && this.isTrusted) target = this.target as Window | null;

    if (
      saved &&
      (!target ||
        (typeof saved.receiver === "symbol"
          ? saved.receiver === popStateReceivers.get(target)
          : saved.receiver.has(target)))
    )
      return saved.state;

    const physical = Reflect.apply(native, this, []);

    // A constructed event has no receiving URL until delivery. A native
    // accessor can be read even by a capture listener registered before ours.
    if (!target || !popStateReceivers.has(target)) return physical;

    return snapshotPopState(this, target, physical);
  }

  // Independently loaded frames have separate registries. On redispatch the
  // creating getter must retain the receiving Window's decision, even on refusal.
  Object.defineProperty(get, receivePopState, {
    value(event: PopStateEvent) {
      if (!event.isTrusted && event.currentTarget)
        snapshotPopState(event, event.currentTarget as Window, Reflect.apply(native, event, []));
    },
  });

  nativePopStateGetters.set(get, native);
  return get;
}

function sameEntry(a: EntryIdentity, b: HistoryEntry): boolean {
  return a.trackerId === b.trackerId && a.id === b.id && a.position === b.position;
}

function replacementSource(target: Window, physical: unknown, entry: HistoryEntry): Replacement {
  const receiver = popStateReceivers.get(target)!;
  const prior = isNonNullObject(physical) && replacedUrls.get(physical);
  const continues =
    prior && prior.receiver === receiver && prior.url === entry.url && sameEntry(prior, entry);

  return {
    receiver,
    trackerId: entry.trackerId,
    id: entry.id,
    position: entry.position,
    firstUrl: continues ? prior.firstUrl : entry.url,
    previousUrl: entry.url,
    departed: continues ? prior.departed : undefined,
  };
}

// An earlier listener can replace the destination before our first read.
// Validate the live entry and the event against their respective URLs.
function replacedDestination(target: Window, physical: unknown): { state: unknown } | undefined {
  const history = target.history;
  const getter = historyStateGetters.get(history);
  const current: unknown = getter && Reflect.apply(getter, history, []);
  const prior = isNonNullObject(current) && replacedUrls.get(current);

  if (!prior || prior.receiver !== popStateReceivers.get(target)) return undefined;

  const { origin, href } = target.location;
  const after = readEnvelope(current, href, origin);

  if (!after || prior.url !== href || !sameEntry(prior, after)) return undefined;

  if (prior.departed) {
    const original = readEnvelope(physical, href, origin, false);

    if (original && sameEntry(prior.departed, original)) return { state: physical };
  }

  const before =
    readEnvelope(physical, prior.previousUrl, origin) ??
    (prior.firstUrl !== prior.previousUrl
      ? readEnvelope(physical, prior.firstUrl, origin)
      : undefined);

  return before && sameEntry(prior, before) ? before : undefined;
}

function deliveryState(event: PopStateEvent, target: Window, physical: unknown): unknown {
  if (event.isTrusted && isNonNullObject(physical)) {
    const source =
      event.currentTarget === target && event.target === target && departureSources.get(physical);

    if (source) {
      const { entry, receiver } = source;

      if (!entry || receiver !== popStateReceivers.get(target)) return physical;

      const before = readEnvelope(physical, entry.url, target.location.origin);

      return before && sameEntry(entry, before) ? before.state : physical;
    }

    const replaced = replacedDestination(target, physical);

    if (replaced) return replaced.state;
  }

  return projectState(physical, target.location.origin, target.location.href);
}

function snapshotPopState(event: PopStateEvent, target: Window, physical: unknown): unknown {
  const state = deliveryState(event, target, physical);

  // A refusal and a projected undefined are both complete snapshots.
  const receiver = popStateReceivers.get(target) ?? new WeakSet([target]);

  popStateDeliveries.set(event, { receiver, physical, state });
  return state;
}

// Window.event is replaceable. Inspect the descriptor without reading the
// property, including when it was shadowed before the tracker started.
function eventAccessor(window: Window): (() => unknown) | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(window, "event");

  if (descriptor) return descriptor.get as (() => unknown) | undefined;

  return nativeGetter(window, "event");
}

function currentEventGetter(window: Window): (() => unknown) | undefined {
  const get = eventAccessor(window);

  if (!get) return undefined;

  // Bound functions and callable proxies can look native but stringify as
  // anonymous functions. Decline ambiguous forms even if their name was copied.
  const source = Function.prototype.toString.call(get);

  if (!/^function (?:get )?event\(\)\s*\{\s*\[native code\]\s*\}$/.test(source)) return undefined;

  const name: unknown = Object.getOwnPropertyDescriptor(get, "name")?.value;

  return name === "get event" || name === "event" ? get : undefined;
}

// Snapshot the live delivery before the write, while its native object or a
// witnessed replacement still binds it to the current entry.
function observeDepartingPopState(window: Window, get: () => unknown, physical: object): void {
  try {
    // Use the captured browser getter with its original Window. Application
    // code can replace the property during dispatch, including with a getter.
    const event = Reflect.apply(get, window, []) as PopStateEvent | undefined;

    if (
      !event?.isTrusted ||
      event.type !== "popstate" ||
      event.currentTarget !== window ||
      event.target !== window ||
      event.eventPhase !== Event.AT_TARGET ||
      popStateDeliveries.has(event)
    )
      return;

    const getter = nativeGetter(event, "state");
    const native = getter && nativePopStateGetters.get(getter);

    if (!native) return;

    const delivered: unknown = Reflect.apply(native, event, []);

    if (delivered === physical || replacedDestination(window, delivered))
      snapshotPopState(event, window, delivered);
  } catch {
    // Observation must not change the result or exception of the History call.
  }
}

function isPopStateAccessor(event: PopStateEvent, getter: () => unknown): boolean {
  let prototype = Object.getPrototypeOf(event) as object | null;

  while (prototype) {
    const state = Object.getOwnPropertyDescriptor(prototype, "state");

    if (state)
      return (
        state.get === getter &&
        Object.getOwnPropertyDescriptor(prototype, Symbol.toStringTag)?.value === "PopStateEvent"
      );

    prototype = Object.getPrototypeOf(prototype) as object | null;
  }

  return false;
}

function capturePopState(event: PopStateEvent): void {
  const target = event.currentTarget as Window;
  const previous = popStateDeliveries.get(event);

  // A trusted traversal can already have been read by an earlier listener.
  // dispatchEvent always clears trust, including for a redispatched real event.
  if (event.isTrusted && previous) return;

  // A synthetic event can be dispatched again. Start from its original
  // input, never the previous delivery's (possibly envelope-shaped) payload.
  const own = Object.getOwnPropertyDescriptor(event, "state");

  if (own && "value" in own) {
    const physical =
      previous && Object.is(previous.state, own.value) ? previous.physical : own.value;
    const state = snapshotPopState(event, target, physical);

    if (own.configurable && !Object.is(state, own.value))
      Object.defineProperty(event, "state", { ...own, value: state });

    return;
  }

  const getter = own?.get ?? nativeGetter(event, "state");

  if (!getter) return;

  const native = nativePopStateGetters.get(getter);

  if (native) {
    snapshotPopState(event, target, Reflect.apply(native, event, []));
    return;
  }

  if (event.isTrusted) return;

  const receive: unknown = Object.getOwnPropertyDescriptor(getter, receivePopState)?.value;

  if (typeof receive === "function") {
    receive(event);
    return;
  }

  // An untracked creator has no projection. Limit the fallback to this event
  // and leave the other Window's prototype alone.
  if (own || !Object.isExtensible(event) || !isPopStateAccessor(event, getter)) return;

  const physical: unknown = Reflect.apply(getter, event, []);

  if (!readEnvelope(physical, target.location.href, target.location.origin, false)) return;

  Object.defineProperty(event, "state", {
    configurable: true,
    enumerable: true,
    get: projectedPopStateGetter(getter),
  });

  snapshotPopState(event, target, physical);
}

interface StopObservation {
  readonly receivers: WeakSet<Window>;
  readonly prior: PropertyDescriptor | undefined;
  readonly stop: Event["stopImmediatePropagation"];
  users: number;
}

const stopObservations = new WeakMap<object, StopObservation>();

// A listener installed before tracking can suppress our capture. Observe only
// a native traversal at its receiving Window while it still has a live lease.
function observeStoppedDelivery(
  event: PopStateEvent,
  receivers: WeakSet<Window>,
  prototype: object,
): void {
  if (!event.isTrusted || event.type !== "popstate" || popStateDeliveries.has(event)) return;

  const target = event.currentTarget as Window | null;

  if (
    !target ||
    event.eventPhase !== Event.AT_TARGET ||
    target !== event.target ||
    !receivers.has(target)
  )
    return;

  const get = Object.getOwnPropertyDescriptor(prototype, "state")?.get;
  const native = get && nativePopStateGetters.get(get);

  if (!native) return;

  // A wrong-URL author record must stay refused even if a later traversal
  // takes us to the URL embedded in the record.
  snapshotPopState(event, target, Reflect.apply(native, event, []));
}

function wrapPopStateStop(prototype: object): StopObservation | undefined {
  const name = "stopImmediatePropagation";
  const prior = Object.getOwnPropertyDescriptor(prototype, name);
  let descriptor = prior;
  let parent = Object.getPrototypeOf(prototype) as object | null;

  while (!descriptor && parent) {
    descriptor = Object.getOwnPropertyDescriptor(parent, name);

    parent = Object.getPrototypeOf(parent) as object | null;
  }

  if (!descriptor || typeof descriptor.value !== "function" || (prior && !prior.configurable))
    return undefined;

  if (!prior && !Object.isExtensible(prototype)) return undefined;

  const native = descriptor.value as (this: Event, ...args: unknown[]) => unknown;
  const receivers = new WeakSet<Window>();
  const { stopImmediatePropagation } = {
    stopImmediatePropagation(this: PopStateEvent, ...args: unknown[]) {
      // Let native receiver validation and suppression happen first.
      const result = Reflect.apply(native, this, args);

      try {
        observeStoppedDelivery(this, receivers, prototype);
      } catch {
        // An unavailable state accessor must not change the native result.
      }

      return result;
    },
  };

  Object.defineProperty(prototype, name, {
    ...descriptor,
    configurable: true,
    value: stopImmediatePropagation,
  });

  return { receivers, prior, stop: stopImmediatePropagation, users: 0 };
}

function retainPopStateStop(window: Window): (() => void) | undefined {
  const constructor = (window as Window & { PopStateEvent?: typeof PopStateEvent }).PopStateEvent;
  const prototype = constructor?.prototype;

  if (!prototype) return undefined;

  const shared = stopObservations.get(prototype) ?? wrapPopStateStop(prototype);

  if (!shared) return undefined;

  stopObservations.set(prototype, shared);

  shared.receivers.add(window);

  shared.users++;

  return () => {
    shared.receivers.delete(window);

    shared.users--;

    if (shared.users !== 0) return;

    stopObservations.delete(prototype);

    const name = "stopImmediatePropagation";

    if (Object.getOwnPropertyDescriptor(prototype, name)?.value !== shared.stop) return;

    if (shared.prior) Object.defineProperty(prototype, name, shared.prior);
    else Reflect.deleteProperty(prototype, name);
  };
}

function installStateProjection(window: Window): () => unknown {
  const history = window.history;
  let getNativeState = historyStateGetters.get(history);

  if (!getNativeState) {
    getNativeState = nativeGetter(history, "state");

    if (!getNativeState)
      throw new RenderFault("history-state-unavailable", "History.state has no native getter");

    historyStateGetters.set(history, getNativeState);
  }

  if (!projectedHistory.has(history)) {
    const get = () => {
      const value = Reflect.apply(getNativeState!, history, []);

      return projectState(value, window.location.origin, window.location.href);
    };

    // A later application can load its own copy of Router. Keep the event
    // projection with the Window that installed it, even between leases.
    Object.defineProperty(get, acquireHistory, {
      value: (target: Window) => (target === window ? leaseHistoryTracker(window) : undefined),
    });

    Object.defineProperty(history, "state", { configurable: true, enumerable: false, get });

    projectedHistory.add(history);
  }

  if (!popStateReceivers.has(window)) {
    const constructor = (window as Window & { PopStateEvent?: typeof PopStateEvent }).PopStateEvent;

    if (constructor?.prototype) installPopStateGetter(constructor.prototype);

    popStateReceivers.set(window, Symbol());

    window.addEventListener("popstate", capturePopState, true);
  }

  return () => Reflect.apply(getNativeState!, history, []);
}

/**
 * Install or join the shared native history tracker for one browser window.
 *
 * The physical entry contains a private envelope, while the History and
 * PopStateEvent state accessors expose only its author payload. Those read
 * projections last for the Window lifetime because older entries cannot be
 * enumerated and unwrapped safely during tracker release. Native write patches
 * and stopped-event observation still end with their final tracker lease.
 */
export function installHistoryTracking(window: Window): HistoryTracker {
  const get = Object.getOwnPropertyDescriptor(window.history, "state")?.get;
  const acquire: unknown = get && Object.getOwnPropertyDescriptor(get, acquireHistory)?.value;

  if (typeof acquire === "function") {
    const lease = acquire(window) as HistoryTracker | undefined;

    if (lease) return lease;
  }

  return leaseHistoryTracker(window);
}

function leaseHistoryTracker(window: Window): HistoryTracker {
  let record = windows.get(window);

  if (!record) {
    record = {};

    windows.set(window, record);
  }

  const tracker = record.tracker ?? new SharedHistoryTracker(window, record);

  record.tracker = tracker;
  return tracker.lease();
}

class SharedHistoryTracker {
  readonly #window: Window;

  readonly #history: History;

  readonly #record: WindowRecord;

  readonly #trackerId: string;

  readonly #getNativeState: () => unknown;
  readonly #cloneDocumentState: Window["structuredClone"] | undefined;

  readonly #pushState: History["pushState"];

  readonly #replaceState: History["replaceState"];

  readonly #pushWrapper: History["pushState"];

  readonly #replaceWrapper: History["replaceState"];

  readonly #pushDescriptor: PropertyDescriptor | undefined;

  readonly #replaceDescriptor: PropertyDescriptor | undefined;

  readonly #releaseStop: (() => void) | undefined;

  readonly #currentEvent: (() => unknown) | undefined;

  #leases = 0;

  #nextEntryId = 0;

  readonly #nativeWriteObservers = new Set<
    (entry: HistoryEntry, disposition: "push" | "replace") => void
  >();

  constructor(window: Window, record: WindowRecord) {
    this.#window = window;
    this.#history = window.history;
    this.#record = record;
    this.#getNativeState = installStateProjection(window);
    this.#currentEvent = currentEventGetter(window);
    this.#pushState = this.#history.pushState;
    this.#replaceState = this.#history.replaceState;
    this.#pushDescriptor = Object.getOwnPropertyDescriptor(this.#history, "pushState");
    this.#replaceDescriptor = Object.getOwnPropertyDescriptor(this.#history, "replaceState");
    this.#cloneDocumentState =
      !Reflect.has(window, "navigation") &&
      !this.#pushDescriptor &&
      !this.#replaceDescriptor &&
      typeof window.structuredClone === "function"
        ? window.structuredClone
        : undefined;
    const physicalState = this.#getNativeState();
    const initial = readEnvelope(
      physicalState,
      this.#window.location.href,
      this.#window.location.origin,
    );

    this.#trackerId = initial?.trackerId ?? tokenFor(this.#window);

    if (initial) {
      this.#nextEntryId = initial.id;
    } else {
      const baseline: HistoryEntry = {
        trackerId: this.#trackerId,
        id: 1,
        position: 0,
        url: this.#window.location.href,
        state: physicalState,
        navigationState: undefined,
      };

      // Stamp the physical entry before application startup. This preserves
      // an arbitrary initial author state while giving later pushes a base.
      Reflect.apply(this.#replaceState, this.#history, [
        envelope(baseline, this.#window.location.origin, this.#window.location.href),
        "",
        this.#window.location.href,
      ]);

      this.#nextEntryId = 1;
    }

    const writeNative = (
      history: History,
      disposition: "push" | "replace",
      args: unknown[],
    ): void => {
      if (history !== this.#history) {
        Reflect.apply(disposition === "push" ? this.#pushState : this.#replaceState, history, args);

        return;
      }

      const nativeArgs = [...args];

      if (nativeArgs.length > 1) nativeArgs[1] = `${nativeArgs[1]}`;

      let url = () => this.#window.location.href;

      if (nativeArgs.length > 2 && nativeArgs[2] !== undefined && nativeArgs[2] !== null) {
        const urlArgument = `${nativeArgs[2]}`;

        nativeArgs[2] = urlArgument;
        let resolvedUrl: string | undefined;

        url = () => {
          if (resolvedUrl !== undefined) return resolvedUrl;

          const baseUrl = this.#window.location.href;

          try {
            resolvedUrl =
              urlArgument === ""
                ? this.#window.document.URL
                : new URL(urlArgument, this.#window.document.baseURI).href;
          } catch {
            resolvedUrl = baseUrl;
          }

          return resolvedUrl;
        };
      }

      const wrapped =
        nativeArgs.length > 0 ? this.#lazyEnvelope(args[0], disposition, url) : undefined;

      if (wrapped) nativeArgs[0] = wrapped.value;

      // Preserve the original argument count so native missing-argument errors
      // remain observable.
      Reflect.apply(
        disposition === "push" ? this.#pushState : this.#replaceState,
        history,
        nativeArgs,
      );

      if (wrapped) this.#notifyNativeWrite(disposition, wrapped.accept());
    };

    this.#pushWrapper = function (this: History, ...args: unknown[]): void {
      return writeNative(this, "push", args);
    } as History["pushState"];
    this.#replaceWrapper = function (this: History, ...args: unknown[]): void {
      return writeNative(this, "replace", args);
    } as History["replaceState"];

    Object.defineProperty(this.#history, "pushState", {
      configurable: true,
      enumerable: this.#pushDescriptor?.enumerable ?? false,
      writable: true,
      value: this.#pushWrapper,
    });

    Object.defineProperty(this.#history, "replaceState", {
      configurable: true,
      enumerable: this.#replaceDescriptor?.enumerable ?? false,
      writable: true,
      value: this.#replaceWrapper,
    });

    this.#releaseStop = retainPopStateStop(window);
  }

  lease(): HistoryTracker {
    this.#leases++;
    let released = false;

    return {
      read: (url, state) => this.read(url, state),
      create: (url, state, disposition) => this.create(url, state, disposition),
      apply: (entry, disposition, navigationState) =>
        this.apply(entry, disposition, navigationState),
      captureDocumentHandoff: () => (released ? undefined : this.captureDocumentHandoff()),
      updateNavigationState: (state) => this.updateNavigationState(state),
      observeNativeWrites: (observer) => this.observeNativeWrites(observer),
      release: () => {
        if (released) return;

        released = true;

        this.release();
      },
    };
  }

  read(url = this.#window.location.href, state = this.#getNativeState()): HistoryEntry | undefined {
    return this.#read(url, state);
  }

  observeNativeWrites(
    observer: (entry: HistoryEntry, disposition: "push" | "replace") => void,
  ): () => void {
    this.#nativeWriteObservers.add(observer);

    return () => this.#nativeWriteObservers.delete(observer);
  }

  create(url: string, state: unknown, disposition: HistoryDisposition): HistoryEntry | undefined {
    const current = this.#read();

    if (disposition === "none") return current ? { ...current, url } : undefined;

    return this.#candidate(current, url, state, disposition);
  }

  apply(
    entry: HistoryEntry,
    disposition: HistoryDisposition,
    navigationState?: unknown,
  ): HistoryEntry | undefined {
    const current = this.#read();

    if (disposition === "none") return current ? { ...current, url: entry.url } : entry;

    // Re-read immediately before the native write. An install hook may have
    // made a direct native write after create() prepared the route.
    const actual = this.#candidate(current, entry.url, entry.state, disposition);
    const wrapped = this.#lazyEnvelope(entry.state, disposition, actual.url, navigationState);

    Reflect.apply(disposition === "push" ? this.#pushState : this.#replaceState, this.#history, [
      wrapped.value,
      "",
      actual.url,
    ]);

    wrapped.accept();

    return this.#read(actual.url) ?? actual;
  }

  captureDocumentHandoff(): DocumentHistoryHandoff | undefined {
    const clone = this.#cloneDocumentState;

    if (!clone) return undefined;

    const { href: originalUrl, origin } = this.#window.location;
    const original = this.#getNativeState();
    const source = readEnvelope(original, originalUrl, origin);

    if (!source) return undefined;

    const isCurrent = (physical: unknown, url: string) =>
      this.#record.tracker === this &&
      this.#window.location.href === url &&
      this.#getNativeState() === physical;
    let consumed = false;

    return {
      stage: (url, disposition, navigationState, ownsAdmission) => {
        if (consumed || !ownsAdmission() || !isCurrent(original, originalUrl)) return undefined;

        consumed = true;
        const state = Reflect.apply(clone, this.#window, [navigationState]);
        const candidate = this.#candidate(source, url, null, disposition);
        const staged = envelope({ ...candidate, navigationState: state }, origin, originalUrl);

        // Cloning can run authored getters. From this fence through readback the
        // browser sees cloned data and a primitive URL, with no Navigation events.
        if (!ownsAdmission() || !isCurrent(original, originalUrl)) return undefined;

        Reflect.apply(
          disposition === "push" ? this.#pushState : this.#replaceState,
          this.#history,
          [staged, "", url],
        );

        const physical = this.#getNativeState();
        const actual = this.#window.location.href;
        const entry = readEnvelope(physical, actual, origin);

        if (
          physical === original ||
          actual !== url ||
          !entry ||
          entry.trackerId !== candidate.trackerId ||
          entry.id !== candidate.id ||
          entry.position !== candidate.position
        )
          return undefined;

        this.#nextEntryId = Math.max(this.#nextEntryId, entry.id);

        // A native write with the same URL and values replaces the deserialized
        // state object, including writes through the unwrapped prototype method.
        return ownsAdmission() ? { entry, isCurrent: () => isCurrent(physical, url) } : undefined;
      },
    };
  }

  updateNavigationState(state: unknown): HistoryEntry | undefined {
    const physical = this.#getNativeState();
    const current = this.#read(this.#window.location.href, physical);

    if (!current) return undefined;

    const replacement = replacementSource(this.#window, physical, current);
    const updated: HistoryEntry = { ...current, navigationState: state };

    Reflect.apply(this.#replaceState, this.#history, [
      envelope(updated, this.#window.location.origin, this.#window.location.href),
      "",
      this.#window.location.href,
    ]);

    this.#accept(this.#window.location.href, replacement);

    return this.#read();
  }

  release(): void {
    if (this.#leases === 0) return;

    this.#leases--;

    if (this.#leases !== 0) return;

    if (this.#record.tracker === this) this.#record.tracker = undefined;

    this.#nativeWriteObservers.clear();

    this.#releaseStop?.();

    if (this.#history.pushState === this.#pushWrapper)
      restore(this.#history, "pushState", this.#pushDescriptor);

    if (this.#history.replaceState === this.#replaceWrapper)
      restore(this.#history, "replaceState", this.#replaceDescriptor);
  }

  #read(
    url = this.#window.location.href,
    physicalState = this.#getNativeState(),
  ): HistoryEntry | undefined {
    return readEnvelope(physicalState, url, this.#window.location.origin);
  }

  #candidate(
    current: HistoryEntry | undefined,
    url: string,
    state: unknown,
    disposition: "push" | "replace",
  ): HistoryEntry {
    const position =
      disposition === "replace" ? (current?.position ?? 0) : (current?.position ?? -1) + 1;
    const id =
      disposition === "replace" && current
        ? current.id
        : Math.max(this.#nextEntryId, current?.id ?? 0) + 1;

    return {
      trackerId: disposition === "replace" && current ? current.trackerId : this.#trackerId,
      id,
      position,
      url,
      state,
      navigationState: undefined,
    };
  }

  #accept(
    expectedUrl: string,
    replacement?: Replacement,
    refused?: PendingReplacementRefusal,
  ): void {
    const currentUrl = this.#window.location.href;
    const physical = this.#getNativeState();
    let actual = readEnvelope(physical, currentUrl, this.#window.location.origin, false);

    if (!actual) return;

    if (
      isNonNullObject(physical) &&
      isNonNullObject(physical.__hesperiaHistory) &&
      physical.__hesperiaHistory.url !== currentUrl &&
      physical.__hesperiaHistory.url !== expectedUrl
    ) {
      actual = { ...actual, url: currentUrl };

      Reflect.apply(this.#replaceState, this.#history, [
        envelope(actual, this.#window.location.origin, this.#window.location.href),
        "",
        currentUrl,
      ]);
    } else if (
      replacement &&
      (replacement.departed ||
        replacement.firstUrl !== currentUrl ||
        replacement.previousUrl !== currentUrl) &&
      replacement.receiver === popStateReceivers.get(this.#window) &&
      sameEntry(replacement, actual) &&
      isNonNullObject(physical) &&
      this.#read(currentUrl, physical)
    ) {
      replacedUrls.set(physical, { ...replacement, url: currentUrl });
    } else if (
      refused &&
      isNonNullObject(physical) &&
      physical !== refused.physical &&
      currentUrl === expectedUrl &&
      sameEntry(refused.candidate, actual) &&
      this.#read(currentUrl, physical)
    ) {
      // Later replacements can move back to the rejected record's URL.
      // Carry its identity only while replacing this same live entry.
      replacedUrls.set(physical, {
        receiver: popStateReceivers.get(this.#window)!,
        trackerId: actual.trackerId,
        id: actual.id,
        position: actual.position,
        url: currentUrl,
        firstUrl: currentUrl,
        previousUrl: currentUrl,
        departed: refused.departed,
      });
    }

    this.#nextEntryId = Math.max(this.#nextEntryId, actual.id);
  }

  #notifyNativeWrite(disposition: "push" | "replace", url: string): void {
    const entry = this.#read(url);

    if (!entry) return;

    for (const observer of this.#nativeWriteObservers) {
      try {
        observer(entry, disposition);
      } catch {
        // A route observer must not change the native History method's result.
      }
    }
  }

  #lazyEnvelope(
    state: unknown,
    disposition: "push" | "replace",
    url: string | (() => string),
    navigationState?: unknown,
  ): { value: HistoryEnvelope; accept(): string } {
    const resolveUrl = typeof url === "string" ? () => url : url;
    let candidate: HistoryEntry | undefined;
    let replacement: Replacement | undefined;
    let refused: PendingReplacementRefusal | undefined;
    let rememberDeparture: (() => void) | undefined;

    const getCandidate = () => {
      if (candidate) return candidate;

      const physical = this.#getNativeState();
      const { href, origin } = this.#window.location;
      const current = this.#read(href, physical);

      if (disposition === "replace" && current)
        replacement = replacementSource(this.#window, physical, current);

      if (isNonNullObject(physical)) {
        if (this.#currentEvent)
          observeDepartingPopState(this.#window, this.#currentEvent, physical);

        const receiver = popStateReceivers.get(this.#window)!;
        const entry = current && {
          url: current.url,
          trackerId: current.trackerId,
          id: current.id,
          position: current.position,
        };

        rememberDeparture = () => {
          departureSources.set(physical, { receiver, entry });
        };
      }

      candidate = this.#candidate(current, resolveUrl(), state, disposition);

      if (disposition === "replace" && !current && isNonNullObject(physical)) {
        const departed = readEnvelope(physical, href, origin, false);

        if (departed) {
          // A reload can resume an older allocation point while a later
          // entry's untouched state still exists at a different URL.
          if (sameEntry(departed, candidate)) candidate = { ...candidate, id: candidate.id + 1 };

          const { trackerId, id, position } = departed;

          refused = { physical, candidate, departed: { trackerId, id, position } };
        }
      }

      return candidate;
    };

    const window = this.#window;
    const metadata: HistoryEnvelope["__hesperiaHistory"] = {
      version: 2,

      get trackerId() {
        return getCandidate().trackerId;
      },

      get id() {
        return getCandidate().id;
      },

      get position() {
        return getCandidate().position;
      },

      origin: this.#window.location.origin,

      get url() {
        try {
          return new URL(getCandidate().url, window.location.href).href;
        } catch {
          return getCandidate().url;
        }
      },

      navigationState,
    };
    const wrapped: HistoryEnvelope = {
      state,
      __hesperiaHistory: metadata,
    };

    return {
      value: wrapped,

      accept: () => {
        const writtenUrl = wrapped.__hesperiaHistory.url;

        rememberDeparture?.();

        this.#accept(writtenUrl, replacement, refused);

        return writtenUrl;
      },
    };
  }
}

function restore(
  history: History,
  name: "pushState" | "replaceState",
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) Object.defineProperty(history, name, descriptor);
  else delete (history as unknown as Record<string, unknown>)[name];
}
