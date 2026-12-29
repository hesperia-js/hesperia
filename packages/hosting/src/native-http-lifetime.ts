import { channel } from "node:diagnostics_channel";
import type { ApplicationHost, AsyncServerApplicationHost, ServerRequestEntry } from "./index.ts";
import type { TargetedHostResource } from "./targeted-host.ts";
import type { NativeHttpRequestUseV1, NativeModuleRuntimeV1 } from "hesperia/runtime";

type NativeResource = Extract<TargetedHostResource, { readonly kind: "server" }>;
type Outcome =
  | { readonly kind: "completed" }
  | { readonly kind: "failed"; readonly cause: unknown };
type TransportRegistration = {
  readonly original: Promise<void>;
  readonly outcome: Promise<Outcome>;
};
const NativePromise = Promise;
const nativeThen = NativePromise.prototype.then;
const lateEncodingChannel = channel("hesperia.server.late-encoding");
const nativeApply = Reflect.apply;
const nativeArrayIsArray = Array.isArray;
const nativeObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const nativeObjectIsFrozen = Object.isFrozen;
const nativeReflectOwnKeys = Reflect.ownKeys;
// Brand-check Responses without reading an authored `body` or `then` property.
const nativeResponseBodyGetter = Object.getOwnPropertyDescriptor(Response.prototype, "body")?.get;

/** @internal The native server's actual accept fence and transport cleanup operation. */
export interface NativeHttpTransport {
  /** Stop accepting new native requests without replacing an existing cleanup operation. */
  beginClose(): void;
  /** Return the original cached native server cleanup promise, without starting close. */
  drain(): Promise<void>;
}

/**
 * @internal A request-use record issued by the loaded entry's actual Runtime parent.
 * These fixed HTTP slots observe original operations; they do not accept completion receipts.
 */
export type NativeHttpRequestUse = NativeHttpRequestUseV1;

/** @internal The fixed parent-issued operation bound to one admitted Native HTTP request. */
export type NativeRequestImportUseBindingV1 = (use: NativeHttpRequestUse, request: Request) => void;

/** @internal Private parent admission for the actual Host, entry, Runtime and canonical mount. */
export type NativeRequestImportHostAdmissionV1 = (
  host: AsyncServerApplicationHost,
  entry: ServerRequestEntry,
  runtime: NativeModuleRuntimeV1,
  mount: ApplicationHost["mount"],
) => NativeRequestImportUseBindingV1;

type NativeBunFetchUse = ReturnType<NativeHttpRequestUse["reserveNativeBunFetch"]>;
type NativeNodeFetchUse = ReturnType<NativeHttpRequestUse["reserveNativeNodeFetch"]>;

/** @internal The exact raw-pair Node driver operation, bound before Host dispatch. */
export interface NativeNodeFetchDispatch {
  /** Original raw-pair driver operation through final writing and inbound cleanup. */
  readonly originalDelivery: Promise<void>;
  /** Bind the observer issued by the same Runtime use before invoking the Host. */
  bind(use: NativeNodeFetchUse): void;
}

type NativeBunFetchOutcome =
  | { readonly kind: "invoking" }
  | { readonly kind: "response"; readonly response: Response }
  | { readonly kind: "threw"; readonly cause: unknown }
  | { readonly kind: "promise"; readonly original: Promise<Response> }
  | { readonly kind: "settled" };

interface NativeBunFetchInvocation {
  outcome: NativeBunFetchOutcome;
  reserveStarted: boolean;
  closedToUse: boolean;
  originalFetchRegistrationAttempted: boolean;
  use: NativeBunFetchUse | undefined;
}

interface NativeRequest {
  readonly resource: NativeResource;
  readonly transport: NativeHttpTransport;
  bunFetch: NativeBunFetchInvocation | undefined;
}

interface RequestScopeObservation {
  readonly original: Promise<void>;
  drainSettled: (() => void) | undefined;
}

/**
 * @internal Adapter admission from the entry's same staged Runtime view. The generated entry
 * performs the one-use claim; dispatch retains the acquired handle for response and delivery work.
 */
export interface NativeHttpRequestRuntime {
  /** Acquire before dispatch; reject an entry belonging to another module parent. */
  acquireHttpRequestUse(entry: ServerRequestEntry, request: Request): NativeHttpRequestUse;
  /** Acquire real body work for direct calls with explicitly unacknowledged transport delivery. */
  acquireUnacknowledgedHttpRequestUse(
    entry: ServerRequestEntry,
    request: Request,
  ): NativeHttpRequestUse;
}

interface Binding {
  readonly host: NativeHttpHost;
  readonly entry: ServerRequestEntry;
  readonly runtime: NativeHttpRequestRuntime | undefined;
  readonly bindRequestImportUse?: NativeRequestImportUseBindingV1;
  readonly transports: Map<NativeHttpTransport, TransportRegistration>;
  readonly requests: Set<Promise<Outcome>>;
  readonly requestScopes: Set<RequestScopeObservation>;
  readonly failures: unknown[];
  readonly requestScopeFailures: unknown[];
  closing: boolean;
  requestScopeDrain: Promise<void> | undefined;
}

type NativeHttpHost = AsyncServerApplicationHost & {
  handle(request: Request, use: NativeHttpRequestUse): Promise<Response | undefined>;
};

// This is a lookup to the loaded Runtime view, never a second module-parent or body registry.
const bindings = new WeakMap<NativeResource, Binding>();
const nativeRequests = new WeakMap<Request, NativeRequest>();

/**
 * @internal Bind an actual loaded host to its Runtime request-use operations.
 * The loader supplies the original view after validating the bridge and entry association.
 * Missing operations remain unavailable rather than falling back to handler completion.
 */
export function bindNativeHttpHost(
  resource: NativeResource,
  host: AsyncServerApplicationHost,
  entry: ServerRequestEntry,
  runtime: NativeModuleRuntimeV1 | undefined,
  requestImportAdmission?: NativeRequestImportHostAdmissionV1,
  validatedMount?: ApplicationHost["mount"],
): void {
  if (bindings.has(resource)) throw new TypeError("The native HTTP host is already bound");

  let bindRequestImportUse: NativeRequestImportUseBindingV1 | undefined;

  if (requestImportAdmission) {
    if (!runtime)
      throw new TypeError("Native request-import admission requires its original Runtime view");

    const mount = readNativeHostMount(host);

    if (validatedMount !== mount)
      throw new TypeError("The native Host mount changed during resource binding");

    bindRequestImportUse = requestImportAdmission(host, entry, runtime, mount);

    if (typeof bindRequestImportUse !== "function")
      throw new TypeError("Native request-import admission did not bind its actual Host");
  }

  const requestRuntime: NativeHttpRequestRuntime | undefined = runtime;

  bindings.set(resource, {
    host,
    entry,
    runtime: requestRuntime,
    ...(bindRequestImportUse ? { bindRequestImportUse } : {}),
    transports: new Map(),
    requests: new Set(),
    requestScopes: new Set(),
    failures: [],
    requestScopeFailures: [],
    closing: false,
    requestScopeDrain: undefined,
  });
}

/** @internal Attach the actual adapter-created server before it can dispatch a request. */
export function registerNativeHttpTransport(
  resource: NativeResource,
  transport: NativeHttpTransport,
): void {
  const binding = bindingFor(resource);

  if (binding.closing) throw new TypeError("The native HTTP host is closing");

  if (binding.transports.has(transport))
    throw new TypeError("The native HTTP transport is already attached");

  const original = transport.drain();

  binding.transports.set(transport, { original, outcome: observeOriginal(original) });
}

/**
 * @internal Associate a Request at the actual adapter's native request callback.
 * A middleware mounted on another listener cannot borrow this transport's cleanup operation.
 */
export function admitNativeHttpRequest(
  resource: NativeResource,
  request: Request,
  transport: NativeHttpTransport,
): void {
  const binding = bindingFor(resource);

  if (binding.closing) throw new TypeError("The native HTTP host is closing");

  if (!binding.transports.has(transport))
    throw new TypeError("The native request transport is not attached to this resource");

  if (nativeRequests.has(request))
    throw new TypeError("The exact native Request was already admitted by a transport");

  nativeRequests.set(request, { resource, transport, bunFetch: undefined });
}

/**
 * @internal Join the original cleanup of the actual transport that admitted this Request.
 * Fetch publication does not complete this promise, and reading it never starts server close.
 */
export async function nativeHttpTransportDrain(
  resource: NativeResource,
  request: Request,
): Promise<void> {
  const binding = bindingFor(resource);
  const registration = requestTransport(binding, resource, request);
  const outcome = await registration.outcome;

  if (outcome.kind === "failed") throw outcome.cause;
}

/**
 * @internal Invoke Bun's fixed Fetch handler once and publish its actual final outcome.
 * The request slot exists before the handler callout, so a Hono middleware can reserve the same
 * Runtime use before Hosting starts its producer.
 *
 * @param resource - Loaded native Hosting resource that owns the request.
 * @param request - Exact Request admitted by the adapter's native callback.
 * @param invoke - Original Bun Fetch handler call.
 * @returns The original synchronous response or a promise for the actual final response.
 */
export function dispatchNativeBunFetch(
  resource: NativeResource,
  request: Request,
  invoke: () => Response | Promise<Response>,
): Response | Promise<Response> {
  const binding = bindingFor(resource);

  if (binding.closing) throw new TypeError("The native HTTP host is closing");

  const native = nativeRequestFor(resource, request);

  if (native.bunFetch)
    throw new TypeError("The exact native Request already has a Bun Fetch invocation");

  const invocation: NativeBunFetchInvocation = {
    outcome: { kind: "invoking" },
    reserveStarted: false,
    closedToUse: false,
    originalFetchRegistrationAttempted: false,
    use: undefined,
  };

  native.bunFetch = invocation;

  let result: Response | Promise<Response>;

  try {
    result = invoke();
  } catch (cause) {
    invocation.outcome = { kind: "threw", cause };

    return publishBunFetchFailure(binding, invocation, cause);
  }

  if (isNativeResponse(result)) {
    invocation.outcome = { kind: "response", response: result };

    return publishBunFetchResponse(invocation, result);
  }

  invocation.outcome = { kind: "promise", original: result };

  let published: Promise<Response>;

  try {
    published = nativeApply(nativeThen, result, [
      (response: Response) => publishBunFetchResponse(invocation, response),
      (cause: unknown) => publishBunFetchFailure(binding, invocation, cause),
    ]) as Promise<Response>;
  } catch (cause) {
    binding.failures.push(cause);
    invocation.closedToUse = true;

    const use = invocation.use;

    if (use && !invocation.originalFetchRegistrationAttempted) {
      invocation.originalFetchRegistrationAttempted = true;

      try {
        use.observeOriginalFetch(result);
      } catch (observationFailure) {
        binding.failures.push(observationFailure);
      }
    }

    if (use) {
      try {
        const cleanup = use.rejectFinalFetch(cause);
        const cleanupOutcome = observeOriginal(cleanup);

        binding.requests.add(cleanupOutcome);

        try {
          nativeApply(nativeThen, cleanupOutcome, [
            (outcome: Outcome) => {
              binding.requests.delete(cleanupOutcome);

              if (outcome.kind === "failed") binding.failures.push(outcome.cause);
            },
          ]);
        } catch (cleanupObserverFailure) {
          binding.failures.push(cleanupObserverFailure);
        }
      } catch (cleanupFailure) {
        binding.failures.push(cleanupFailure);
      }
    }

    throw cause;
  }

  observeOriginalBunFetch(binding, invocation);

  return published;
}

/**
 * @internal Dispatch one native request under its genuine module-use record.
 * Delivery receives that same issued use for body enrollment and cancellation. The optional Bun
 * Fetch use is reserved before Host dispatch only for a Request from Bun's actual callback.
 * The optional Node binding retains the actual raw-pair framework driver before Host dispatch.
 * The returned promise covers HTTP dispatch/delivery. Physical retirement is retained separately
 * by the resource and cannot be inferred from a returned Response or a completed reader.
 */
export async function dispatchNativeHttpRequest(
  resource: NativeResource,
  request: Request,
  deliver: (
    response: Response | undefined,
    use: NativeHttpRequestUse,
    bunFetchUse: NativeBunFetchUse | undefined,
  ) => Promise<void>,
  nodeFetch?: NativeNodeFetchDispatch,
): Promise<void> {
  const binding = bindingFor(resource);

  if (binding.closing) throw new TypeError("The native HTTP host is closing");

  const native = nativeRequestFor(resource, request);
  const registration = requestTransport(binding, resource, request);

  if (!binding.runtime) throw new TypeError("The native Runtime HTTP request owner is unavailable");

  if (
    native.bunFetch &&
    (native.bunFetch.closedToUse || native.bunFetch.reserveStarted || native.bunFetch.use)
  )
    throw new TypeError("The Bun Fetch invocation already has or completed a Runtime use");

  const use = binding.runtime.acquireHttpRequestUse(binding.entry, request);

  try {
    observeRequestUse(binding, use);
  } catch (reason) {
    failNativeDispatch(binding, use, reason);
    throw reason;
  }

  try {
    bindRequestImportUse(binding, use, request);
  } catch (reason) {
    failNativeDispatch(binding, use, reason);
    throw reason;
  }

  let bunFetchUse: NativeBunFetchUse | undefined;

  if (nodeFetch) {
    try {
      if (native.bunFetch)
        throw new TypeError("A Bun callback cannot acquire Node framework delivery ownership");

      nodeFetch.bind(use.reserveNativeNodeFetch(nodeFetch.originalDelivery));
    } catch (reason) {
      failNativeDispatch(binding, use, reason);
      throw reason;
    }
  }

  if (native.bunFetch) {
    try {
      bunFetchUse = reserveNativeBunFetchUse(binding, native.bunFetch, use, registration.original);
    } catch (reason) {
      failNativeDispatch(binding, use, reason);
      throw reason;
    }
  }

  if (binding.closing) {
    const reason = new TypeError("The native HTTP host is closing");

    failNativeDispatch(binding, use, reason);
    throw reason;
  }

  let originalResponse: Promise<Response | undefined>;

  try {
    originalResponse = binding.host.handle(request, use);
    use.observeResponse(originalResponse);
  } catch (reason) {
    failNativeDispatch(binding, use, reason);
    throw reason;
  }

  let response: Response | undefined;

  try {
    response = await originalResponse;
  } catch (reason) {
    if (nodeFetch) use.observeDelivery(undefined, nodeFetch.originalDelivery);

    throw reason;
  }

  let originalDelivery: Promise<void>;

  try {
    originalDelivery = deliver(response, use, bunFetchUse);
    use.observeDelivery(response, originalDelivery);
  } catch (reason) {
    failNativeDispatch(binding, use, reason);
    throw reason;
  }

  response = undefined;

  await originalDelivery;
}

/**
 * @internal Render a direct call with real body ownership and explicitly unknown delivery.
 * Without a loaded Runtime view, preserve ordinary rendering while module retirement stays
 * unproved. This path never borrows a registered listener's delivery operation.
 */
export async function dispatchUnacknowledgedHttpRequest(
  resource: NativeResource,
  request: Request,
): Promise<Response | undefined> {
  const binding = bindingFor(resource);

  if (binding.closing) throw new TypeError("The native HTTP host is closing");

  if (!binding.runtime) return binding.host.handle(request);

  const use = binding.runtime.acquireUnacknowledgedHttpRequestUse(binding.entry, request);

  try {
    observeRequestUse(binding, use);
  } catch (reason) {
    failNativeDispatch(binding, use, reason);
    throw reason;
  }

  try {
    bindRequestImportUse(binding, use, request);
  } catch (reason) {
    failNativeDispatch(binding, use, reason);
    throw reason;
  }

  try {
    const originalResponse = binding.host.handle(request, use);

    use.observeResponse(originalResponse);

    return originalResponse;
  } catch (reason) {
    failNativeDispatch(binding, use, reason);
    throw reason;
  }
}

function bindRequestImportUse(binding: Binding, use: NativeHttpRequestUse, request: Request): void {
  binding.bindRequestImportUse?.(use, request);
}

/**
 * @internal Read the fixed Host's frozen mount through captured intrinsics.
 * @param expectedPathname - Optional canonical path captured before authored entry evaluation.
 * @throws TypeError when the Host or mount is not the fixed frozen own-data shape or its path
 * differs from the captured canonical selection.
 */
export function readNativeHostMount(
  host: AsyncServerApplicationHost,
  expectedPathname?: string,
): ApplicationHost["mount"] {
  if (
    host === null ||
    typeof host !== "object" ||
    nativeArrayIsArray(host) ||
    !nativeObjectIsFrozen(host)
  )
    throw new TypeError("Native request-import admission requires the fixed frozen Host");

  const hostMount = nativeObjectGetOwnPropertyDescriptor(host, "mount");

  if (!hostMount || !("value" in hostMount))
    throw new TypeError("The native Host mount must be an own data property");

  const mount = hostMount.value;

  if (
    mount === null ||
    typeof mount !== "object" ||
    nativeArrayIsArray(mount) ||
    !nativeObjectIsFrozen(mount)
  )
    throw new TypeError("The native Host mount must be frozen data");

  const keys = nativeReflectOwnKeys(mount);

  if (
    keys.length !== 2 ||
    !(
      (keys[0] === "pathname" && keys[1] === "assetPath") ||
      (keys[0] === "assetPath" && keys[1] === "pathname")
    )
  )
    throw new TypeError("The native Host mount must contain its exact own-data fields");

  const pathname = nativeObjectGetOwnPropertyDescriptor(mount, "pathname");
  const assetPath = nativeObjectGetOwnPropertyDescriptor(mount, "assetPath");

  if (
    !pathname ||
    !("value" in pathname) ||
    !pathname.enumerable ||
    pathname.writable ||
    pathname.configurable ||
    !assetPath ||
    !("value" in assetPath) ||
    !assetPath.enumerable ||
    assetPath.writable ||
    assetPath.configurable ||
    typeof pathname.value !== "string" ||
    typeof assetPath.value !== "string"
  )
    throw new TypeError("The native Host mount must contain its exact own-data fields");

  if (expectedPathname !== undefined && pathname.value !== expectedPathname)
    throw new TypeError("The native Host mount differs from its captured canonical pathname");

  const expectedAssetPath = `${pathname.value === "/" ? "" : pathname.value}/_hesperia`;

  if (assetPath.value !== expectedAssetPath)
    throw new TypeError("The native Host mount asset path does not match its pathname");

  return mount as ApplicationHost["mount"];
}

function observeRequestUse(binding: Binding, use: NativeHttpRequestUse): void {
  nativeApply(nativeThen, use.lateEncodingSettled, [
    undefined,
    (error: unknown) => {
      lateEncodingChannel.publish({ error });
    },
  ]);

  let firstFailure: { readonly cause: unknown } | undefined;
  let scope: RequestScopeObservation | undefined;

  try {
    scope = reserveRequestScope(binding, use);
  } catch (cause) {
    binding.requestScopeFailures.push(cause);
    firstFailure ??= { cause };
  }

  try {
    const retired = observeOriginal(use.retired);

    binding.requests.add(retired);

    nativeApply(nativeThen, retired, [
      (outcome: Outcome) => {
        binding.requests.delete(retired);

        if (outcome.kind === "failed") binding.failures.push(outcome.cause);
      },
    ]);
  } catch (cause) {
    binding.failures.push(cause);
    firstFailure ??= { cause };
  }

  if (scope)
    try {
      observeReservedRequestScope(binding, scope);
    } catch (cause) {
      binding.requestScopeFailures.push(cause);
      firstFailure ??= { cause };
    }

  if (binding.closing && !firstFailure)
    firstFailure = { cause: new TypeError("Native HTTP request-scope admission is closed") };

  if (firstFailure) throw firstFailure.cause;
}

function reserveRequestScope(binding: Binding, use: NativeHttpRequestUse): RequestScopeObservation {
  const original = use.requestScopeRetired;

  if (!original) {
    throw new TypeError("The native Runtime request-scope retirement operation is unavailable");
  }

  const observation: RequestScopeObservation = { original, drainSettled: undefined };

  // Retain the exact original before either observer can re-enter close or fail.
  binding.requestScopes.add(observation);

  return observation;
}

function observeReservedRequestScope(binding: Binding, observation: RequestScopeObservation): void {
  // If installation fails, retain the pending original rather than infer completion.
  nativeApply(nativeThen, observation.original, [
    () => {
      binding.requestScopes.delete(observation);
      const drainSettled = observation.drainSettled;

      observation.drainSettled = undefined;
      drainSettled?.();
    },
    (cause: unknown) => {
      binding.requestScopes.delete(observation);
      binding.requestScopeFailures.push(cause);
      const drainSettled = observation.drainSettled;

      observation.drainSettled = undefined;
      drainSettled?.();
    },
  ]);
}

/** @internal Fence every attached actual server, retaining failures from all close callouts. */
export function beginNativeHttpClose(resource: NativeResource): void {
  const binding = bindingFor(resource);

  if (binding.closing) return;

  binding.closing = true;

  for (const transport of binding.transports.keys()) {
    try {
      transport.beginClose();
    } catch (reason) {
      binding.failures.push(reason);
    }
  }
}

/** @internal Join actual request retirement and native transport cleanup after the fence. */
export async function drainNativeHttpHost(resource: NativeResource): Promise<void> {
  const binding = bindingFor(resource);

  if (!binding.closing) throw new TypeError("Native HTTP drain requires its admission fence");

  const requests = [...binding.requests];
  const transports = [...binding.transports.values()].map(({ outcome }) => outcome);
  const outcomes = await Promise.all([...requests, ...transports]);
  const failures = [...binding.failures];

  // Request observers retain their failures above; transport outcomes have no separate observer.
  for (const outcome of outcomes.slice(requests.length))
    if (outcome.kind === "failed") failures.push(outcome.cause);

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Native HTTP request or transport retirement failed");
}

/**
 * @internal Join original Runtime request-scope retirement after the Host admission fence.
 * The first fenced call caches the returned Promise; later calls return that same Promise.
 * Pending original operations remain pending. A retained original whose observer could not be
 * installed remains pending; a missing or throwing capability is retained as a failure. A single
 * original rejection is preserved; multiple failures reject with an `AggregateError`.
 * @param resource - The exact resource bound to the loaded native HTTP host.
 * @returns The cached request-scope retirement join.
 * @throws {TypeError} If the resource is foreign or the admission fence has not been set.
 */
export function drainNativeHttpRequestScopes(resource: NativeResource): Promise<void> {
  const binding = bindingFor(resource);

  if (!binding.closing)
    throw new TypeError("Native HTTP request-scope drain requires its admission fence");

  if (binding.requestScopeDrain) return binding.requestScopeDrain;

  let resolveDrain!: () => void;
  let rejectDrain!: (cause: unknown) => void;
  const drain = new NativePromise<void>((resolve, reject) => {
    resolveDrain = resolve;
    rejectDrain = reject;
  });

  // Cache the exact returned Promise before joining any original scope operation.
  binding.requestScopeDrain = drain;
  const scopes = [...binding.requestScopes];
  let remaining = scopes.length;

  const settleDrain = (): void => {
    if (remaining !== 0) return;

    const failures = [...binding.requestScopeFailures];

    if (failures.length === 1) rejectDrain(failures[0]);
    else if (failures.length > 1)
      rejectDrain(new AggregateError(failures, "Native HTTP request-scope retirement failed"));
    else resolveDrain();
  };

  if (remaining === 0) {
    settleDrain();

    return drain;
  }

  for (const scope of scopes)
    scope.drainSettled = () => {
      remaining--;
      settleDrain();
    };

  return drain;
}

function bindingFor(resource: NativeResource): Binding {
  const binding = bindings.get(resource);

  if (!binding) throw new TypeError("The resource is not an actual loaded native HTTP host");

  return binding;
}

function isNativeResponse(value: Response | Promise<Response>): value is Response {
  if (!nativeResponseBodyGetter) return false;

  try {
    nativeApply(nativeResponseBodyGetter, value, []);

    return true;
  } catch {
    return false;
  }
}

function nativeRequestFor(resource: NativeResource, request: Request): NativeRequest {
  const native = nativeRequests.get(request);

  if (!native || native.resource !== resource)
    throw new TypeError("The exact Request has no native transport owned by this resource");

  return native;
}

function requestTransport(
  binding: Binding,
  resource: NativeResource,
  request: Request,
): TransportRegistration {
  const native = nativeRequestFor(resource, request);
  const registration = binding.transports.get(native.transport);

  if (!registration)
    throw new TypeError("The exact Request has no native transport owned by this resource");

  return registration;
}

function reserveNativeBunFetchUse(
  binding: Binding,
  invocation: NativeBunFetchInvocation,
  use: NativeHttpRequestUse,
  adapterDrain: Promise<void>,
): NativeBunFetchUse {
  if (invocation.closedToUse || invocation.reserveStarted || invocation.use)
    throw new TypeError("The Bun Fetch invocation cannot accept another Runtime use");

  invocation.reserveStarted = true;

  let bunUse: NativeBunFetchUse;

  try {
    bunUse = use.reserveNativeBunFetch(adapterDrain);
  } catch (cause) {
    invocation.closedToUse = true;
    throw cause;
  }

  invocation.use = bunUse;

  observeNativeBunPayloadCleanup(binding, invocation, bunUse);
  observeOriginalBunFetch(binding, invocation);

  return bunUse;
}

function observeNativeBunPayloadCleanup(
  binding: Binding,
  invocation: NativeBunFetchInvocation,
  use: NativeBunFetchUse,
): void {
  const cleanup = observeOriginal(use.payloadCleanup);

  binding.requests.add(cleanup);

  nativeApply(nativeThen, cleanup, [
    (outcome: Outcome) => {
      binding.requests.delete(cleanup);

      if (outcome.kind === "failed") binding.failures.push(outcome.cause);

      if (invocation.use !== use) return;

      invocation.closedToUse = true;
      invocation.outcome = { kind: "settled" };
      invocation.use = undefined;
    },
  ]);
}

function observeOriginalBunFetch(binding: Binding, invocation: NativeBunFetchInvocation): void {
  const use = invocation.use;
  const outcome = invocation.outcome;

  if (invocation.originalFetchRegistrationAttempted || !use || outcome.kind !== "promise") return;

  invocation.originalFetchRegistrationAttempted = true;

  try {
    use.observeOriginalFetch(outcome.original);
  } catch (cause) {
    binding.failures.push(cause);

    // Runtime registration failed, so retain the actual Fetch promise until its settlement too.
    const original = observeOriginal(outcome.original);

    binding.requests.add(original);

    nativeApply(nativeThen, original, [() => binding.requests.delete(original)]);
  }
}

function publishBunFetchResponse(
  invocation: NativeBunFetchInvocation,
  response: Response,
): Response | Promise<Response> {
  invocation.closedToUse = true;
  invocation.outcome = { kind: "response", response };

  if (!invocation.use) {
    invocation.outcome = { kind: "settled" };

    return response;
  }

  return invocation.use.publishFinalResponse(response);
}

function publishBunFetchFailure(
  binding: Binding,
  invocation: NativeBunFetchInvocation,
  cause: unknown,
): Promise<never> | never {
  invocation.closedToUse = true;
  invocation.outcome = { kind: "threw", cause };

  if (!invocation.use) {
    invocation.outcome = { kind: "settled" };

    throw cause;
  }

  return rejectBunFetchWithOriginalCause(binding, invocation.use, cause);
}

function rejectBunFetchWithOriginalCause(
  binding: Binding,
  use: NativeBunFetchUse,
  cause: unknown,
): Promise<never> {
  let cleanup: Promise<void>;

  try {
    cleanup = use.rejectFinalFetch(cause);
  } catch (cleanupFailure) {
    binding.failures.push(cleanupFailure);

    return new NativePromise((_, reject) => reject(cause));
  }

  return new NativePromise((_, reject) => {
    const rejectOriginal = (): void => reject(cause);

    try {
      nativeApply(nativeThen, cleanup, [rejectOriginal, rejectOriginal]);
    } catch (registrationFailure) {
      binding.failures.push(registrationFailure);
      rejectOriginal();
    }
  });
}

function failNativeDispatch(binding: Binding, use: NativeHttpRequestUse, reason: unknown): void {
  try {
    use.failDispatch(reason);
  } catch (failure) {
    binding.failures.push(reason, failure);
  }
}

function observeOriginal<T>(original: Promise<T>): Promise<Outcome> {
  return new NativePromise<Outcome>((resolve) => {
    try {
      nativeApply(nativeThen, original, [
        () => resolve({ kind: "completed" }),
        (cause: unknown) => resolve({ kind: "failed", cause }),
      ]);
    } catch (cause) {
      resolve({ kind: "failed", cause });
    }
  });
}
